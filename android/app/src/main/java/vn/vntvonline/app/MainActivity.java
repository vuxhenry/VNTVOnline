package vn.vntvonline.app;

import android.app.UiModeManager;
import android.content.Context;
import android.content.res.Configuration;
import android.graphics.PixelFormat;
import android.media.AudioManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.SystemClock;
import android.view.KeyEvent;
import android.view.MotionEvent;
import android.view.View;
import android.view.WindowManager;
import android.view.inputmethod.InputMethodManager;
import android.webkit.JavascriptInterface;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.widget.Toast;
import androidx.activity.OnBackPressedCallback;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebViewClient;
import java.io.ByteArrayInputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.HashMap;
import java.util.Map;

public class MainActivity extends BridgeActivity {
    private static final long DOUBLE_BACK_EXIT_WINDOW_MS = 2500L;

    private String deviceFormFactor = "phone";
    private QrSyncServer qrSyncServer;
    private volatile boolean textInputActive = false;
    private volatile boolean overlayOpen = false;
    private long lastBackPressMs = 0L;
    private Toast exitToast;
    private boolean isExiting = false;
    private volatile boolean suppressUserLeaveExitOnce = false;

    public void suppressNextUserLeaveExit() {
        suppressUserLeaveExitOnce = true;
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        // Register native Capacitor plugins (Media3 ExoPlayer & In-App OTA Updater)
        registerPlugin(NativePlayerPlugin.class);
        registerPlugin(AppUpdaterPlugin.class);

        super.onCreate(savedInstanceState);

        deviceFormFactor = detectDeviceFormFactor();

        // Ensure window supports translucent compositing for SurfaceView behind transparent WebView on Google TV
        getWindow().setFormat(PixelFormat.TRANSLUCENT);

        // Start lightweight LAN QR M3U receiver for Phone -> TV sync
        qrSyncServer = new QrSyncServer();
        qrSyncServer.start();

        // Keep TV / tablet / phone screen awake while streaming live TV
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);

        // Enable immersive fullscreen on Google TV and Tablets
        if ("tv".equals(deviceFormFactor) || "tablet".equals(deviceFormFactor)) {
            enableImmersiveFullscreen();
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

            // Native CORS & custom-header stream proxy for /__proxy?url=... + renderer crash recovery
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
                    boolean handled = super.onRenderProcessGone(view, detail);
                    if (!handled && !isFinishing() && !isExiting) {
                        recreate();
                        return true;
                    }
                    return handled;
                }
            });
        }
    }

    @Override
    public void onResume() {
        super.onResume();
        if (getBridge() != null && getBridge().getWebView() != null) {
            WebView webView = getBridge().getWebView();
            webView.requestFocus();
        }
    }

    @Override
    protected void onUserLeaveHint() {
        super.onUserLeaveHint();
        if (suppressUserLeaveExitOnce) {
            suppressUserLeaveExitOnce = false;
            return;
        }
        // On Google TV, pressing the remote HOME button immediately stops playback and closes the app cleanly
        if ("tv".equals(deviceFormFactor) && !isExiting) {
            exitAppCleanly();
        }
    }

    @Override
    public void onDestroy() {
        NativePlayerPlugin.stopActivePlaybackImmediately();
        if (qrSyncServer != null) qrSyncServer.stop();
        super.onDestroy();
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) {
            if ("tv".equals(deviceFormFactor) || "tablet".equals(deviceFormFactor)) {
                enableImmersiveFullscreen();
            }
            if (getBridge() != null && getBridge().getWebView() != null) {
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
        if (qrSyncServer != null) {
            qrSyncServer.stop();
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            finishAndRemoveTask();
        } else {
            finish();
        }
    }

    private void handleBackNavigation() {
        if (textInputActive) {
            dispatchJsKey("Escape");
            lastBackPressMs = 0L;
            return;
        }
        if (overlayOpen) {
            dispatchJsKey("Escape");
            lastBackPressMs = 0L;
            return;
        }

        long now = SystemClock.elapsedRealtime();
        if (lastBackPressMs > 0L && (now - lastBackPressMs) <= DOUBLE_BACK_EXIT_WINDOW_MS) {
            exitAppCleanly();
            return;
        }

        lastBackPressMs = now;
        if (exitToast != null) exitToast.cancel();
        exitToast = Toast.makeText(this, "Bấm nút Quay lại lần nữa để thoát ứng dụng", Toast.LENGTH_SHORT);
        exitToast.show();

        // Also notify web layer so a large Google TV OSD toast appears on screen
        if (getBridge() != null && getBridge().getWebView() != null) {
            getBridge().getWebView().evaluateJavascript(
                "window.dispatchEvent(new CustomEvent('vntv-back-exit-hint'));",
                null
            );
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

    @SuppressWarnings("deprecation")
    private void enableImmersiveFullscreen() {
        View decor = getWindow().getDecorView();
        decor.setSystemUiVisibility(
            View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                | View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                | View.SYSTEM_UI_FLAG_FULLSCREEN
        );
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
            return qrSyncServer != null ? qrSyncServer.getSyncUrl() : "";
        }

        @JavascriptInterface
        public String pollQrSyncItems() {
            return qrSyncServer != null ? qrSyncServer.pollItemsJson() : "[]";
        }

        @JavascriptInterface
        public void setTextInputActive(boolean active) {
            textInputActive = active;
        }

        @JavascriptInterface
        public void setOverlayOpen(boolean open) {
            overlayOpen = open;
            if (open) {
                lastBackPressMs = 0L;
            }
        }

        @JavascriptInterface
        public void exitApp() {
            runOnUiThread(() -> exitAppCleanly());
        }

        @JavascriptInterface
        public void showSoftKeyboard() {
            showSoftKeyboardAt(-1f, -1f);
        }

        @JavascriptInterface
        public void showSoftKeyboardAt(float cssX, float cssY) {
            runOnUiThread(() -> {
                if (getBridge() == null || getBridge().getWebView() == null) return;
                WebView webView = getBridge().getWebView();
                webView.setFocusable(true);
                webView.setFocusableInTouchMode(true);
                webView.requestFocus();

                // Simulate a real tap at the input coordinates so Chromium WebView opens its native InputConnection on Google TV
                if (cssX >= 0f && cssY >= 0f) {
                    float density = getResources().getDisplayMetrics().density;
                    float px = cssX * density;
                    float py = cssY * density;
                    long now = SystemClock.uptimeMillis();
                    MotionEvent down = MotionEvent.obtain(now, now, MotionEvent.ACTION_DOWN, px, py, 0);
                    MotionEvent up = MotionEvent.obtain(now, now + 25, MotionEvent.ACTION_UP, px, py, 0);
                    webView.dispatchTouchEvent(down);
                    webView.dispatchTouchEvent(up);
                    down.recycle();
                    up.recycle();
                }

                webView.postDelayed(() -> {
                    if (isFinishing() || isExiting) return;
                    webView.requestFocus();
                    try {
                        new WindowInsetsControllerCompat(getWindow(), webView).show(WindowInsetsCompat.Type.ime());
                    } catch (Exception ignored) {}
                    InputMethodManager imm = (InputMethodManager) getSystemService(Context.INPUT_METHOD_SERVICE);
                    if (imm != null) {
                        imm.showSoftInput(webView, InputMethodManager.SHOW_IMPLICIT);
                    }
                }, 90L);
            });
        }

        @JavascriptInterface
        public void hideSoftKeyboard() {
            runOnUiThread(() -> {
                if (getBridge() == null || getBridge().getWebView() == null) return;
                WebView webView = getBridge().getWebView();
                try {
                    new WindowInsetsControllerCompat(getWindow(), webView).hide(WindowInsetsCompat.Type.ime());
                } catch (Exception ignored) {}
                InputMethodManager imm = (InputMethodManager) getSystemService(Context.INPUT_METHOD_SERVICE);
                if (imm != null) {
                    imm.hideSoftInputFromWindow(webView.getWindowToken(), 0);
                }
            });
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

            if (conn.getHeaderField("Content-Range") != null) {
                corsHeaders.put("Content-Range", conn.getHeaderField("Content-Range"));
            }
            if (conn.getHeaderField("Accept-Ranges") != null) {
                corsHeaders.put("Accept-Ranges", conn.getHeaderField("Accept-Ranges"));
            }
            corsHeaders.put("Cache-Control", "no-cache");

            InputStream stream = code >= 400 ? conn.getErrorStream() : conn.getInputStream();
            if (stream == null) stream = new ByteArrayInputStream(new byte[0]);
            return new WebResourceResponse(mimeType, encoding, code, reason, corsHeaders, stream);
        } catch (Exception e) {
            return new WebResourceResponse("text/plain", "UTF-8", 502, "Bad Gateway", corsHeaders, new ByteArrayInputStream(("Proxy error: " + e.getMessage()).getBytes()));
        }
    }

    private HttpURLConnection openWithRedirects(String urlStr, String ua, String ref, String range, int maxRedirects) throws Exception {
        String current = urlStr;
        for (int i = 0; i <= maxRedirects; i++) {
            HttpURLConnection conn = (HttpURLConnection) new URL(current).openConnection();
            conn.setInstanceFollowRedirects(false);
            conn.setConnectTimeout(10000);
            conn.setReadTimeout(15000);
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
        if (getBridge() != null && getBridge().getWebView() != null) {
            WebView webView = getBridge().getWebView();
            if (!webView.hasFocus()) {
                webView.requestFocus();
            }
            webView.evaluateJavascript(
                "(function(){var t=document.activeElement&&document.activeElement!==document.body?document.activeElement:document.body;var ev=new KeyboardEvent('keydown',{key:'"
                    + key
                    + "',bubbles:true,cancelable:true});var ok=t.dispatchEvent(ev);if('"
                    + key
                    + "'==='Enter'&&ok&&t&&t!==document.body&&t.tagName!=='INPUT'&&t.tagName!=='TEXTAREA'&&typeof t.click==='function'){t.click();}})();",
                null
            );
        }
    }

    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        if (getBridge() == null || getBridge().getWebView() == null) {
            return super.dispatchKeyEvent(event);
        }

        final int action = event.getAction();
        final int code = event.getKeyCode();

        // Hardware HOME button (if forwarded by launcher/remote) -> close app cleanly on Google TV
        if (code == KeyEvent.KEYCODE_HOME) {
            if (action == KeyEvent.ACTION_DOWN) {
                exitAppCleanly();
            }
            return true;
        }

        // BACK / ESCAPE: handle BOTH ACTION_DOWN and ACTION_UP so Android 13-15 never leaks ACTION_UP
        if (code == KeyEvent.KEYCODE_BACK || code == KeyEvent.KEYCODE_ESCAPE) {
            if (action == KeyEvent.ACTION_DOWN && event.getRepeatCount() == 0) {
                handleBackNavigation();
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

        // Full Google TV D-Pad & Remote Control routing directly to JS (consume both DOWN and UP!)
        switch (code) {
            case KeyEvent.KEYCODE_DPAD_UP:
                if (action == KeyEvent.ACTION_DOWN) dispatchJsKey("ArrowUp");
                return true;
            case KeyEvent.KEYCODE_DPAD_DOWN:
                if (action == KeyEvent.ACTION_DOWN) dispatchJsKey("ArrowDown");
                return true;
            case KeyEvent.KEYCODE_DPAD_LEFT:
                if (action == KeyEvent.ACTION_DOWN) dispatchJsKey("ArrowLeft");
                return true;
            case KeyEvent.KEYCODE_DPAD_RIGHT:
                if (action == KeyEvent.ACTION_DOWN) dispatchJsKey("ArrowRight");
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
