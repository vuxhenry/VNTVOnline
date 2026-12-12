package vn.vntvonline.app;

import android.app.PictureInPictureParams;
import android.app.UiModeManager;
import android.content.Context;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.graphics.Color;
import android.media.AudioManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.SystemClock;
import android.util.Rational;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.view.inputmethod.InputMethodManager;
import android.webkit.JavascriptInterface;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;
import androidx.activity.OnBackPressedCallback;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebViewClient;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

public class MainActivity extends BridgeActivity {
    private static final long DOUBLE_BACK_EXIT_WINDOW_MS = 2500L;
    private static final long RAPID_BACK_ESCAPE_WINDOW_MS = 1100L;
    private static final long RENDER_CRASH_COOLDOWN_MS = 30_000L;
    // Cap runaway key-repeat floods (<38ms) while preserving Android TV's native 50ms (~20Hz) smooth hold cadence
    private static final long DPAD_REPEAT_MIN_INTERVAL_MS = 38L;

    // Guard against infinite recreate() black-screen crash loops on low-RAM Google TV sticks
    private static long lastRenderCrashMs = 0L;
    private static int renderCrashCount = 0;

    private String deviceFormFactor = "phone";
    private volatile boolean textInputActive = false;
    private volatile boolean overlayOpen = false;
    private volatile boolean playbackActive = false;
    private long lastBackPressMs = 0L;
    private long lastAnyBackPressMs = 0L;
    private long lastOverlayEscapeMs = 0L;
    private long lastDpadRepeatMs = 0L;
    private Toast exitToast;
    private volatile boolean isExiting = false;
    private volatile boolean suppressUserLeaveExitOnce = false;
    private volatile boolean webViewCrashed = false;
    private volatile boolean stoppedInBackground = false;

    public void suppressNextUserLeaveExit() {
        suppressUserLeaveExitOnce = true;
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        deviceFormFactor = detectDeviceFormFactor();

        // Bypass SplashScreen theme completely on Google TV / Android TV for instant launch
        if ("tv".equals(deviceFormFactor)) {
            setTheme(R.style.AppTheme_NoActionBar);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                try {
                    getSplashScreen().setOnExitAnimationListener(splashScreenView -> splashScreenView.remove());
                } catch (Exception ignored) {}
            }
        }

        // Register native Capacitor plugins (Media3 ExoPlayer & In-App OTA Updater)
        registerPlugin(NativePlayerPlugin.class);
        registerPlugin(AppUpdaterPlugin.class);

        super.onCreate(savedInstanceState);

        // Keep TV / tablet / phone screen awake while streaming live TV
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);

        // NOTE: Do NOT call getWindow().setFormat(PixelFormat.TRANSLUCENT) or deprecated
        // SYSTEM_UI_FLAG_IMMERSIVE_STICKY on Google TV — TextureView composites directly inside
        // the normal hardware-accelerated view tree without SurfaceFlinger Z-order deadlocks.
        if ("tablet".equals(deviceFormFactor)) {
            enableTabletImmersiveMode();
        }

        // Intercept Android 13+ / targetSdk 35 Predictive Back & system back presses uniformly
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                handleBackNavigation();
            }
        });

        if (getBridge() != null && getBridge().getWebView() != null) {
            WebView webView = getBridge().getWebView();
            webView.setBackgroundColor(Color.parseColor("#090b10"));
            WebSettings settings = webView.getSettings();
            settings.setMediaPlaybackRequiresUserGesture(false);
            settings.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
            settings.setDomStorageEnabled(true);
            settings.setDatabaseEnabled(true);

            String baseUa = settings.getUserAgentString();
            if (baseUa != null && !baseUa.contains("VNTVDevice/")) {
                settings.setUserAgentString(baseUa + " VNTVDevice/" + deviceFormFactor);
            }

            webView.addJavascriptInterface(new VntvNativeBridge(), "VNTVNative");

            // Keep WebView focusable & focused so Google TV D-Pad remote keys never get dropped
            webView.setFocusable(true);
            webView.setFocusableInTouchMode(true);
            webView.requestFocus();

            // Native CORS & custom-header stream proxy for /__proxy?url=... + safe renderer crash recovery
            webView.setWebViewClient(new BridgeWebViewClient(getBridge()) {
                @Override
                public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                    Uri uri = request.getUrl();
                    if (uri != null && "/__proxy".equals(uri.getPath())) {
                        return handleStreamProxy(uri, request);
                    }
                    return super.shouldInterceptRequest(view, request);
                }

                @Override
                public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                    NativePlayerPlugin.stopActivePlaybackImmediately();
                    if (isFinishing() || isExiting) {
                        return true;
                    }
                    long now = SystemClock.elapsedRealtime();
                    if (now - lastRenderCrashMs > RENDER_CRASH_COOLDOWN_MS) {
                        renderCrashCount = 0;
                    }
                    lastRenderCrashMs = now;
                    renderCrashCount++;

                    if (renderCrashCount <= 1) {
                        recreate();
                    } else {
                        // Never loop infinitely on a low-RAM TV: show a native D-Pad fallback screen so user can retry or exit
                        webViewCrashed = true;
                        showNativeRecoveryScreen();
                    }
                    return true;
                }
            });
        }
    }

    private void showNativeRecoveryScreen() {
        runOnUiThread(() -> {
            try {
                LinearLayout layout = new LinearLayout(this);
                layout.setOrientation(LinearLayout.VERTICAL);
                layout.setGravity(Gravity.CENTER);
                layout.setBackgroundColor(Color.parseColor("#090b10"));
                int pad = (int) (32 * getResources().getDisplayMetrics().density);
                layout.setPadding(pad, pad, pad, pad);

                TextView title = new TextView(this);
                title.setText("VNTVOnline gặp sự cố bộ nhớ trên TV");
                title.setTextColor(Color.WHITE);
                title.setTextSize(22f);
                title.setGravity(Gravity.CENTER);
                layout.addView(title);

                TextView desc = new TextView(this);
                desc.setText("Bấm nút bên dưới để tải lại hoặc thoát ứng dụng an toàn.");
                desc.setTextColor(Color.parseColor("#94a3b8"));
                desc.setTextSize(15f);
                desc.setGravity(Gravity.CENTER);
                LinearLayout.LayoutParams descLp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.WRAP_CONTENT,
                    ViewGroup.LayoutParams.WRAP_CONTENT
                );
                descLp.topMargin = pad / 2;
                descLp.bottomMargin = pad;
                layout.addView(desc, descLp);

                LinearLayout row = new LinearLayout(this);
                row.setOrientation(LinearLayout.HORIZONTAL);
                row.setGravity(Gravity.CENTER);

                Button retryBtn = new Button(this);
                retryBtn.setText("Tải lại");
                retryBtn.setFocusable(true);
                retryBtn.setOnClickListener(v -> {
                    renderCrashCount = 0;
                    webViewCrashed = false;
                    recreate();
                });

                Button exitBtn = new Button(this);
                exitBtn.setText("Thoát ứng dụng");
                exitBtn.setFocusable(true);
                exitBtn.setOnClickListener(v -> exitAppCleanly());

                row.addView(retryBtn);
                LinearLayout.LayoutParams exitLp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.WRAP_CONTENT,
                    ViewGroup.LayoutParams.WRAP_CONTENT
                );
                exitLp.leftMargin = pad / 2;
                row.addView(exitBtn, exitLp);

                layout.addView(row);
                setContentView(layout);
                exitBtn.requestFocus();
            } catch (Exception ignored) {
                exitAppCleanly();
            }
        });
    }

    @Override
    public void onResume() {
        super.onResume();
        if (!webViewCrashed && getBridge() != null && getBridge().getWebView() != null) {
            WebView webView = getBridge().getWebView();
            webView.requestFocus();
            if (stoppedInBackground) {
                stoppedInBackground = false;
                try {
                    webView.evaluateJavascript("window.dispatchEvent(new CustomEvent('vntv-app-resumed'));", null);
                } catch (Exception ignored) {}
            }
        }
    }

    private boolean isSystemPipEligible() {
        if ("tv".equals(deviceFormFactor) || webViewCrashed || isExiting) return false;
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return false;
        try {
            return getPackageManager().hasSystemFeature(PackageManager.FEATURE_PICTURE_IN_PICTURE);
        } catch (Exception ignored) {
            return false;
        }
    }

    private boolean enterSystemPipInternal() {
        if (!isSystemPipEligible()) return false;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            try {
                PictureInPictureParams params = new PictureInPictureParams.Builder()
                    .setAspectRatio(new Rational(16, 9))
                    .build();
                return enterPictureInPictureMode(params);
            } catch (Exception ignored) {
                return false;
            }
        }
        return false;
    }

    @Override
    protected void onUserLeaveHint() {
        super.onUserLeaveHint();
        if (suppressUserLeaveExitOnce) {
            suppressUserLeaveExitOnce = false;
            return;
        }
        // On Phone & Tablet (Android 8+), smoothly shrink playing TV stream into Android floating System PiP on Home/App-Switch!
        if (isSystemPipEligible() && (playbackActive || NativePlayerPlugin.isActivelyPlaying())) {
            if (enterSystemPipInternal()) {
                return;
            }
        }
        // On Google TV (or when nothing is playing): silence & pause playback in <1ms so HOME works instantaneously!
        NativePlayerPlugin.pauseActivePlaybackImmediately();
    }

    @Override
    public void onPictureInPictureModeChanged(boolean isInPictureInPictureMode, Configuration newConfig) {
        super.onPictureInPictureModeChanged(isInPictureInPictureMode, newConfig);
        if (!webViewCrashed && getBridge() != null && getBridge().getWebView() != null) {
            try {
                getBridge().getWebView().evaluateJavascript(
                    "window.dispatchEvent(new CustomEvent('vntv-system-pip',{detail:{active:"
                        + (isInPictureInPictureMode ? "true" : "false")
                        + "}}));",
                    null
                );
            } catch (Exception ignored) {}
        }
    }

    @Override
    public void onPause() {
        if ("tv".equals(deviceFormFactor) && !suppressUserLeaveExitOnce) {
            NativePlayerPlugin.pauseActivePlaybackImmediately();
        }
        super.onPause();
    }

    @Override
    public void onStop() {
        if ("tv".equals(deviceFormFactor) && !suppressUserLeaveExitOnce && !isExiting) {
            // Release hardware MediaCodec/ExoPlayer once backgrounded so TV audio & decoders are 100% freed
            stoppedInBackground = true;
            NativePlayerPlugin.stopActivePlaybackImmediately();
        }
        super.onStop();
    }

    @Override
    public void onDestroy() {
        NativePlayerPlugin.stopActivePlaybackImmediately();
        super.onDestroy();
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) {
            if ("tablet".equals(deviceFormFactor)) {
                enableTabletImmersiveMode();
            }
            if (!webViewCrashed && getBridge() != null && getBridge().getWebView() != null) {
                getBridge().getWebView().requestFocus();
            }
        }
    }

    private void exitAppCleanly() {
        if (isExiting) return;
        isExiting = true;
        if (exitToast != null) {
            exitToast.cancel();
            exitToast = null;
        }
        NativePlayerPlugin.stopActivePlaybackImmediately();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            finishAndRemoveTask();
        } else {
            finish();
        }
    }

    private void hideSoftKeyboardInternal() {
        if (webViewCrashed || getBridge() == null || getBridge().getWebView() == null) return;
        WebView webView = getBridge().getWebView();
        try {
            new WindowInsetsControllerCompat(getWindow(), webView).hide(WindowInsetsCompat.Type.ime());
        } catch (Exception ignored) {}
        InputMethodManager imm = (InputMethodManager) getSystemService(Context.INPUT_METHOD_SERVICE);
        if (imm != null) {
            imm.hideSoftInputFromWindow(webView.getWindowToken(), 0);
        }
    }

    private void handleBackNavigation() {
        if (webViewCrashed) {
            exitAppCleanly();
            return;
        }

        long now = SystemClock.elapsedRealtime();

        // Escape hatch #1: rapid double-Back (<= 1.1s) ALWAYS exits even if a JS overlay is open or WebView is unresponsive!
        boolean rapidDoubleBack = lastAnyBackPressMs > 0L && (now - lastAnyBackPressMs) <= RAPID_BACK_ESCAPE_WINDOW_MS;
        lastAnyBackPressMs = now;

        if (textInputActive && !rapidDoubleBack) {
            textInputActive = false;
            hideSoftKeyboardInternal();
            dispatchJsKey("Escape");
            lastBackPressMs = 0L;
            return;
        }

        if (overlayOpen && !rapidDoubleBack) {
            // Escape hatch #2: if we already asked JS to close the overlay recently and it did NOT clear overlayOpen,
            // fall through to exit logic so the user is NEVER trapped by a stuck or frozen WebView!
            if (lastOverlayEscapeMs == 0L || (now - lastOverlayEscapeMs) > 1500L) {
                lastOverlayEscapeMs = now;
                hideSoftKeyboardInternal();
                dispatchJsKey("Escape");
                lastBackPressMs = now;
                return;
            }
            overlayOpen = false;
        }

        if (rapidDoubleBack || (lastBackPressMs > 0L && (now - lastBackPressMs) <= DOUBLE_BACK_EXIT_WINDOW_MS)) {
            exitAppCleanly();
            return;
        }

        lastBackPressMs = now;
        if (exitToast != null) exitToast.cancel();
        exitToast = Toast.makeText(this, "Bấm nút Quay lại lần nữa để thoát ứng dụng", Toast.LENGTH_SHORT);
        exitToast.show();

        // Also notify web layer so a large Google TV OSD toast appears on screen
        if (getBridge() != null && getBridge().getWebView() != null) {
            try {
                getBridge().getWebView().evaluateJavascript(
                    "window.dispatchEvent(new CustomEvent('vntv-back-exit-hint'));",
                    null
                );
            } catch (Exception ignored) {}
        }
    }

    private String detectDeviceFormFactor() {
        UiModeManager uiModeManager = (UiModeManager) getSystemService(Context.UI_MODE_SERVICE);
        if (uiModeManager != null && uiModeManager.getCurrentModeType() == Configuration.UI_MODE_TYPE_TELEVISION) {
            return "tv";
        }
        Configuration cfg = getResources().getConfiguration();
        if (cfg.smallestScreenWidthDp >= 600) {
            return "tablet";
        }
        return "phone";
    }

    private void enableTabletImmersiveMode() {
        try {
            WindowInsetsControllerCompat controller = new WindowInsetsControllerCompat(getWindow(), getWindow().getDecorView());
            controller.setSystemBarsBehavior(WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
            controller.hide(WindowInsetsCompat.Type.systemBars());
        } catch (Exception ignored) {}
    }

    private class VntvNativeBridge {
        @JavascriptInterface
        public String getDeviceType() {
            return deviceFormFactor;
        }

        @JavascriptInterface
        public int adjustSystemVolume(int direction) {
            AudioManager am = (AudioManager) getSystemService(Context.AUDIO_SERVICE);
            if (am == null) return -1;
            int adj = direction > 0 ? AudioManager.ADJUST_RAISE : AudioManager.ADJUST_LOWER;
            am.adjustStreamVolume(AudioManager.STREAM_MUSIC, adj, 0);
            int cur = am.getStreamVolume(AudioManager.STREAM_MUSIC);
            int max = Math.max(1, am.getStreamMaxVolume(AudioManager.STREAM_MUSIC));
            return Math.round((cur * 100f) / max);
        }

        @JavascriptInterface
        public String getQrSyncUrl() {
            return "";
        }

        @JavascriptInterface
        public String pollQrSyncItems() {
            return "[]";
        }

        @JavascriptInterface
        public String getSavedPin() {
            try {
                return getSharedPreferences("vntvonline_prefs", Context.MODE_PRIVATE).getString("private_pin", "");
            } catch (Exception ignored) {
                return "";
            }
        }

        @JavascriptInterface
        public void savePin(String pin) {
            try {
                getSharedPreferences("vntvonline_prefs", Context.MODE_PRIVATE)
                    .edit()
                    .putString("private_pin", pin != null ? pin : "")
                    .apply();
            } catch (Exception ignored) {}
        }

        @JavascriptInterface
        public void setTextInputActive(boolean active) {
            textInputActive = active;
        }

        @JavascriptInterface
        public void setOverlayOpen(boolean open) {
            overlayOpen = open;
            if (!open) {
                lastOverlayEscapeMs = 0L;
            }
        }

        @JavascriptInterface
        public void setPlaybackActive(boolean active) {
            playbackActive = active;
        }

        @JavascriptInterface
        public boolean isSystemPipSupported() {
            return isSystemPipEligible();
        }

        @JavascriptInterface
        public boolean enterSystemPip() {
            if (!isSystemPipEligible()) return false;
            runOnUiThread(() -> enterSystemPipInternal());
            return true;
        }

        @JavascriptInterface
        public void exitApp() {
            runOnUiThread(() -> exitAppCleanly());
        }

        @JavascriptInterface
        public void showSoftKeyboard() {
            runOnUiThread(() -> {
                if (webViewCrashed || getBridge() == null || getBridge().getWebView() == null) return;
                WebView webView = getBridge().getWebView();
                webView.requestFocus();
                try {
                    new WindowInsetsControllerCompat(getWindow(), webView).show(WindowInsetsCompat.Type.ime());
                } catch (Exception ignored) {}
                InputMethodManager imm = (InputMethodManager) getSystemService(Context.INPUT_METHOD_SERVICE);
                if (imm != null) {
                    imm.showSoftInput(webView, InputMethodManager.SHOW_IMPLICIT);
                }
            });
        }

        @JavascriptInterface
        public void showSoftKeyboardAt(float cssX, float cssY) {
            showSoftKeyboard();
        }

        @JavascriptInterface
        public void hideSoftKeyboard() {
            runOnUiThread(() -> hideSoftKeyboardInternal());
        }
    }

    private WebResourceResponse handleStreamProxy(Uri uri, WebResourceRequest request) {
        Map<String, String> corsHeaders = new HashMap<>();
        corsHeaders.put("Access-Control-Allow-Origin", "*");
        corsHeaders.put("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS");
        corsHeaders.put("Access-Control-Allow-Headers", "*");

        if ("OPTIONS".equalsIgnoreCase(request.getMethod())) {
            return new WebResourceResponse("text/plain", "UTF-8", 204, "No Content", corsHeaders, new ByteArrayInputStream(new byte[0]));
        }

        String targetUrl = uri.getQueryParameter("url");
        if (targetUrl == null || (!targetUrl.startsWith("http://") && !targetUrl.startsWith("https://"))) {
            return new WebResourceResponse("text/plain", "UTF-8", 400, "Bad Request", corsHeaders, new ByteArrayInputStream("Invalid URL".getBytes()));
        }

        try {
            String ua = uri.getQueryParameter("ua");
            String ref = uri.getQueryParameter("ref");
            String range = request.getRequestHeaders() != null ? request.getRequestHeaders().get("Range") : null;

            HttpURLConnection conn = openWithRedirects(targetUrl, ua, ref, range, 5);
            int code = conn.getResponseCode();
            String reason = conn.getResponseMessage() != null ? conn.getResponseMessage() : "OK";
            String contentType = conn.getContentType();
            String mimeType = "application/octet-stream";
            String encoding = null;
            if (contentType != null) {
                String[] parts = contentType.split(";");
                mimeType = parts[0].trim();
                for (int i = 1; i < parts.length; i++) {
                    String p = parts[i].trim().toLowerCase();
                    if (p.startsWith("charset=")) {
                        encoding = parts[i].trim().substring(8).replace("\"", "");
                    }
                }
            }

            String finalUrl = conn.getURL() != null ? conn.getURL().toString() : targetUrl;
            corsHeaders.put("X-Final-Url", finalUrl);
            corsHeaders.put("Access-Control-Expose-Headers", "X-Final-Url, Content-Range, Accept-Ranges");

            if (conn.getHeaderField("Content-Range") != null) {
                corsHeaders.put("Content-Range", conn.getHeaderField("Content-Range"));
            }
            if (conn.getHeaderField("Accept-Ranges") != null) {
                corsHeaders.put("Accept-Ranges", conn.getHeaderField("Accept-Ranges"));
            }
            corsHeaders.put("Cache-Control", "no-cache");

            InputStream stream = code >= 400 ? conn.getErrorStream() : conn.getInputStream();
            if (stream == null) stream = new ByteArrayInputStream(new byte[0]);

            // Rewrite relative URLs inside HLS (.m3u8) and DASH (.mpd) manifests against the final redirected URL
            // so WebView hls.js/Shaka in Dual-Screen mode never resolves relative chunks against http://localhost/!
            String lowerMime = mimeType.toLowerCase();
            String lowerFinal = finalUrl.toLowerCase();
            boolean isHlsManifest =
                code >= 200 && code < 300 &&
                (lowerMime.contains("mpegurl") || lowerFinal.contains(".m3u8"));
            boolean isDashManifest =
                code >= 200 && code < 300 &&
                (lowerMime.contains("dash+xml") || lowerFinal.contains(".mpd"));

            if (isHlsManifest || isDashManifest) {
                byte[] rawBytes = readStreamCapped(stream, 1024 * 1024);
                try { stream.close(); } catch (Exception ignored) {}
                String body = new String(rawBytes, StandardCharsets.UTF_8);
                String rewritten = isHlsManifest
                    ? rewriteHlsPlaylistUrls(body, finalUrl)
                    : rewriteDashManifestBaseUrl(body, finalUrl);
                byte[] outBytes = rewritten.getBytes(StandardCharsets.UTF_8);
                return new WebResourceResponse(mimeType, "UTF-8", code, reason, corsHeaders, new ByteArrayInputStream(outBytes));
            }

            return new WebResourceResponse(mimeType, encoding, code, reason, corsHeaders, stream);
        } catch (Exception e) {
            return new WebResourceResponse("text/plain", "UTF-8", 502, "Bad Gateway", corsHeaders, new ByteArrayInputStream(("Proxy error: " + e.getMessage()).getBytes()));
        }
    }

    private byte[] readStreamCapped(InputStream in, int maxBytes) throws Exception {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        int total = 0;
        int n;
        while ((n = in.read(buf)) != -1) {
            int toWrite = Math.min(n, maxBytes - total);
            if (toWrite > 0) {
                out.write(buf, 0, toWrite);
                total += toWrite;
            }
            if (total >= maxBytes) break;
        }
        return out.toByteArray();
    }

    private static final Pattern HLS_URI_ATTR_PATTERN = Pattern.compile("URI=\"([^\"]+)\"");

    private String rewriteHlsPlaylistUrls(String playlist, String baseUrlStr) {
        if (playlist == null || !playlist.contains("#EXTM3U")) return playlist != null ? playlist : "";
        try {
            URL baseUrl = new URL(baseUrlStr);
            String[] lines = playlist.split("\\r?\\n");
            StringBuilder sb = new StringBuilder(playlist.length() + 512);
            for (int i = 0; i < lines.length; i++) {
                String line = lines[i];
                String trimmed = line.trim();
                if (trimmed.isEmpty()) {
                    sb.append('\n');
                    continue;
                }
                if (trimmed.startsWith("#")) {
                    if (trimmed.contains("URI=\"")) {
                        Matcher m = HLS_URI_ATTR_PATTERN.matcher(line);
                        StringBuffer rep = new StringBuffer();
                        while (m.find()) {
                            String rawUri = m.group(1);
                            String absUri = resolveUrlSafe(baseUrl, rawUri);
                            m.appendReplacement(rep, Matcher.quoteReplacement("URI=\"" + absUri + "\""));
                        }
                        m.appendTail(rep);
                        sb.append(rep);
                    } else {
                        sb.append(line);
                    }
                } else {
                    sb.append(resolveUrlSafe(baseUrl, trimmed));
                }
                if (i < lines.length - 1) sb.append('\n');
            }
            return sb.toString();
        } catch (Exception ignored) {
            return playlist;
        }
    }

    private String rewriteDashManifestBaseUrl(String mpd, String baseUrlStr) {
        if (mpd == null || !mpd.contains("<MPD") || mpd.contains("<BaseURL")) return mpd != null ? mpd : "";
        try {
            int slashIdx = baseUrlStr.lastIndexOf('/');
            if (slashIdx <= 8) return mpd;
            String baseDir = baseUrlStr.substring(0, slashIdx + 1)
                .replace("&", "&amp;")
                .replace("<", "&lt;")
                .replace(">", "&gt;");
            int mpdClose = mpd.indexOf('>', mpd.indexOf("<MPD"));
            if (mpdClose > 0) {
                return mpd.substring(0, mpdClose + 1) + "\n  <BaseURL>" + baseDir + "</BaseURL>" + mpd.substring(mpdClose + 1);
            }
        } catch (Exception ignored) {}
        return mpd;
    }

    private String resolveUrlSafe(URL baseUrl, String raw) {
        if (raw == null || raw.isEmpty()) return "";
        if (raw.startsWith("http://") || raw.startsWith("https://") || raw.startsWith("data:")) return raw;
        try {
            return new URL(baseUrl, raw).toString();
        } catch (Exception ignored) {
            return raw;
        }
    }

    private HttpURLConnection openWithRedirects(String urlStr, String ua, String ref, String range, int maxRedirects) throws Exception {
        String current = urlStr;
        for (int i = 0; i <= maxRedirects; i++) {
            HttpURLConnection conn = (HttpURLConnection) new URL(current).openConnection();
            conn.setInstanceFollowRedirects(false);
            conn.setConnectTimeout(8000);
            conn.setReadTimeout(12000);
            conn.setRequestMethod("GET");
            if (ua != null && !ua.isEmpty()) conn.setRequestProperty("User-Agent", ua);
            else conn.setRequestProperty("User-Agent", "Mozilla/5.0 (Linux; Android 12) AppleWebKit/537.36 Chrome/124.0.0.0 Safari/537.36");
            if (ref != null && !ref.isEmpty()) conn.setRequestProperty("Referer", ref);
            if (range != null && !range.isEmpty()) conn.setRequestProperty("Range", range);

            int code = conn.getResponseCode();
            if (code == 301 || code == 302 || code == 303 || code == 307 || code == 308) {
                String loc = conn.getHeaderField("Location");
                conn.disconnect();
                if (loc == null) return conn;
                current = new URL(new URL(current), loc).toString();
                continue;
            }
            return conn;
        }
        throw new Exception("Too many redirects");
    }

    private void dispatchJsKey(String key) {
        if (webViewCrashed || isExiting || getBridge() == null || getBridge().getWebView() == null) return;
        try {
            WebView webView = getBridge().getWebView();
            // Minimal payload for lowest IPC/V8 overhead on rapid D-Pad navigation
            webView.evaluateJavascript("window.__vntvKey&&window.__vntvKey('" + key + "')", null);
        } catch (Exception ignored) {}
    }

    private boolean allowDpadEvent(KeyEvent event) {
        if (event.getRepeatCount() == 0) {
            lastDpadRepeatMs = SystemClock.elapsedRealtime();
            return true;
        }
        long now = SystemClock.elapsedRealtime();
        if (now - lastDpadRepeatMs < DPAD_REPEAT_MIN_INTERVAL_MS) {
            return false;
        }
        lastDpadRepeatMs = now;
        return true;
    }

    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        final int action = event.getAction();
        final int code = event.getKeyCode();

        // NEVER intercept system / TV hardware keys (HOME, POWER, VOLUME, INPUT, ASSISTANT, APP_SWITCH)
        switch (code) {
            case KeyEvent.KEYCODE_HOME:
            case KeyEvent.KEYCODE_POWER:
            case KeyEvent.KEYCODE_TV_POWER:
            case KeyEvent.KEYCODE_STB_POWER:
            case KeyEvent.KEYCODE_AVR_POWER:
            case KeyEvent.KEYCODE_SLEEP:
            case KeyEvent.KEYCODE_WAKEUP:
            case KeyEvent.KEYCODE_TV_INPUT:
            case KeyEvent.KEYCODE_VOLUME_UP:
            case KeyEvent.KEYCODE_VOLUME_DOWN:
            case KeyEvent.KEYCODE_VOLUME_MUTE:
            case KeyEvent.KEYCODE_ASSIST:
            case KeyEvent.KEYCODE_VOICE_ASSIST:
            case KeyEvent.KEYCODE_APP_SWITCH:
                return super.dispatchKeyEvent(event);
            default:
                break;
        }

        // If native recovery UI is active, let Android handle native button focus & clicks directly
        if (webViewCrashed) {
            if ((code == KeyEvent.KEYCODE_BACK || code == KeyEvent.KEYCODE_ESCAPE) && action == KeyEvent.ACTION_DOWN) {
                exitAppCleanly();
                return true;
            }
            return super.dispatchKeyEvent(event);
        }

        if (getBridge() == null || getBridge().getWebView() == null) {
            return super.dispatchKeyEvent(event);
        }

        // Dedicated remote EXIT button (KEYCODE_ESCAPE when not editing text) -> exit immediately on TV!
        if (code == KeyEvent.KEYCODE_ESCAPE && !textInputActive && "tv".equals(deviceFormFactor)) {
            if (action == KeyEvent.ACTION_DOWN && event.getRepeatCount() == 0) {
                exitAppCleanly();
            }
            return true;
        }

        // BACK / ESCAPE: handle BOTH ACTION_DOWN and ACTION_UP; long-press BACK (>= 4 repeats) exits immediately!
        if (code == KeyEvent.KEYCODE_BACK || code == KeyEvent.KEYCODE_ESCAPE) {
            if (action == KeyEvent.ACTION_DOWN) {
                if (event.getRepeatCount() >= 4) {
                    exitAppCleanly();
                } else if (event.getRepeatCount() == 0) {
                    handleBackNavigation();
                }
            }
            return true;
        }

        // While actively typing in an input box (IME keyboard open), pass D-Pad/Enter/digits natively to IME
        if (textInputActive) {
            return super.dispatchKeyEvent(event);
        }

        // Numeric channel zapping (0-9 and Numpad 0-9)
        if (code >= KeyEvent.KEYCODE_0 && code <= KeyEvent.KEYCODE_9) {
            if (action == KeyEvent.ACTION_DOWN && event.getRepeatCount() == 0) {
                dispatchJsKey(String.valueOf(code - KeyEvent.KEYCODE_0));
            }
            return true;
        }
        if (code >= KeyEvent.KEYCODE_NUMPAD_0 && code <= KeyEvent.KEYCODE_NUMPAD_9) {
            if (action == KeyEvent.ACTION_DOWN && event.getRepeatCount() == 0) {
                dispatchJsKey(String.valueOf(code - KeyEvent.KEYCODE_NUMPAD_0));
            }
            return true;
        }

        // Full Google TV D-Pad & Remote Control routing directly to JS (consume both DOWN and UP)
        switch (code) {
            case KeyEvent.KEYCODE_DPAD_UP:
                if (action == KeyEvent.ACTION_DOWN && allowDpadEvent(event)) dispatchJsKey("ArrowUp");
                return true;
            case KeyEvent.KEYCODE_DPAD_DOWN:
                if (action == KeyEvent.ACTION_DOWN && allowDpadEvent(event)) dispatchJsKey("ArrowDown");
                return true;
            case KeyEvent.KEYCODE_DPAD_LEFT:
                if (action == KeyEvent.ACTION_DOWN && allowDpadEvent(event)) dispatchJsKey("ArrowLeft");
                return true;
            case KeyEvent.KEYCODE_DPAD_RIGHT:
                if (action == KeyEvent.ACTION_DOWN && allowDpadEvent(event)) dispatchJsKey("ArrowRight");
                return true;
            case KeyEvent.KEYCODE_DPAD_CENTER:
            case KeyEvent.KEYCODE_ENTER:
            case KeyEvent.KEYCODE_NUMPAD_ENTER:
                if (action == KeyEvent.ACTION_DOWN && event.getRepeatCount() == 0) {
                    dispatchJsKey("Enter");
                }
                return true;
            case KeyEvent.KEYCODE_CHANNEL_UP:
            case KeyEvent.KEYCODE_PAGE_UP:
            case KeyEvent.KEYCODE_MEDIA_NEXT:
                if (action == KeyEvent.ACTION_DOWN) dispatchJsKey("ChannelUp");
                return true;
            case KeyEvent.KEYCODE_CHANNEL_DOWN:
            case KeyEvent.KEYCODE_PAGE_DOWN:
            case KeyEvent.KEYCODE_MEDIA_PREVIOUS:
                if (action == KeyEvent.ACTION_DOWN) dispatchJsKey("ChannelDown");
                return true;
            case KeyEvent.KEYCODE_LAST_CHANNEL:
                if (action == KeyEvent.ACTION_DOWN && event.getRepeatCount() == 0) {
                    dispatchJsKey("l");
                }
                return true;
            case KeyEvent.KEYCODE_MENU:
            case KeyEvent.KEYCODE_INFO:
            case KeyEvent.KEYCODE_SETTINGS:
                if (action == KeyEvent.ACTION_DOWN && event.getRepeatCount() == 0) {
                    dispatchJsKey("ContextMenu");
                }
                return true;
            case KeyEvent.KEYCODE_GUIDE:
            case KeyEvent.KEYCODE_TV:
            case KeyEvent.KEYCODE_BOOKMARK:
                if (action == KeyEvent.ACTION_DOWN && event.getRepeatCount() == 0) {
                    dispatchJsKey("Guide");
                }
                return true;
            case KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE:
            case KeyEvent.KEYCODE_MEDIA_PLAY:
            case KeyEvent.KEYCODE_MEDIA_PAUSE:
                if (action == KeyEvent.ACTION_DOWN && event.getRepeatCount() == 0) {
                    dispatchJsKey("MediaPlayPause");
                }
                return true;
            default:
                return super.dispatchKeyEvent(event);
        }
    }
}
