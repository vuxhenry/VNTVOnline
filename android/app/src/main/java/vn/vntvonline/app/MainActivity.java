package vn.vntvonline.app;

import android.app.UiModeManager;
import android.content.Context;
import android.content.res.Configuration;
import android.media.AudioManager;
import android.net.Uri;
import android.os.Bundle;
import android.view.KeyEvent;
import android.view.View;
import android.view.WindowManager;
import android.view.inputmethod.InputMethodManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebViewClient;
import java.io.ByteArrayInputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.HashMap;
import java.util.Map;

public class MainActivity extends BridgeActivity {
    private String deviceFormFactor = "phone";
    private QrSyncServer qrSyncServer;
    private volatile boolean textInputActive = false;
    private volatile boolean overlayOpen = false;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        // Register AndroidX Media3 ExoPlayer native Capacitor plugin
        registerPlugin(NativePlayerPlugin.class);

        super.onCreate(savedInstanceState);

        deviceFormFactor = detectDeviceFormFactor();

        // Start lightweight LAN QR M3U receiver for Phone -> TV sync
        qrSyncServer = new QrSyncServer();
        qrSyncServer.start();

        // Keep TV / tablet / phone screen awake while streaming live TV
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);

        // Enable immersive fullscreen on Google TV and Tablets
        if ("tv".equals(deviceFormFactor) || "tablet".equals(deviceFormFactor)) {
            enableImmersiveFullscreen();
        }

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

            // Native CORS & custom-header stream proxy for /__proxy?url=...
            webView.setWebViewClient(new BridgeWebViewClient(getBridge()) {
                @Override
                public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                    Uri uri = request.getUrl();
                    if (uri != null && "/__proxy".equals(uri.getPath())) {
                        return handleStreamProxy(uri, request);
                    }
                    return super.shouldInterceptRequest(view, request);
                }
            });
        }
    }

    @Override
    public void onDestroy() {
        if (qrSyncServer != null) qrSyncServer.stop();
        super.onDestroy();
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus && ("tv".equals(deviceFormFactor) || "tablet".equals(deviceFormFactor))) {
            enableImmersiveFullscreen();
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
        }

        @JavascriptInterface
        public void showSoftKeyboard() {
            runOnUiThread(() -> {
                if (getBridge() == null || getBridge().getWebView() == null) return;
                WebView webView = getBridge().getWebView();
                webView.requestFocus();
                InputMethodManager imm = (InputMethodManager) getSystemService(Context.INPUT_METHOD_SERVICE);
                if (imm != null) {
                    imm.showSoftInput(webView, InputMethodManager.SHOW_FORCED);
                }
            });
        }

        @JavascriptInterface
        public void hideSoftKeyboard() {
            runOnUiThread(() -> {
                if (getBridge() == null || getBridge().getWebView() == null) return;
                WebView webView = getBridge().getWebView();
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
            getBridge().getWebView().evaluateJavascript(
                "(function(){var t=document.activeElement||document.body;var ev=new KeyboardEvent('keydown',{key:'" + key + "',bubbles:true,cancelable:true});var ok=t.dispatchEvent(ev);if('" + key + "'==='Enter'&&ok&&t&&t!==document.body&&t.tagName!=='INPUT'&&t.tagName!=='TEXTAREA'&&typeof t.click==='function'){t.click();}})();",
                null
            );
        }
    }

    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        if (event.getAction() == KeyEvent.ACTION_DOWN && getBridge() != null && getBridge().getWebView() != null) {
            int code = event.getKeyCode();

            // When typing inside a text/PIN input (e.g. Settings modal on Google TV), let digits & IME keys pass natively
            if (textInputActive && code >= KeyEvent.KEYCODE_0 && code <= KeyEvent.KEYCODE_9) {
                return super.dispatchKeyEvent(event);
            }

            if (code >= KeyEvent.KEYCODE_0 && code <= KeyEvent.KEYCODE_9) {
                dispatchJsKey(String.valueOf(code - KeyEvent.KEYCODE_0));
                return true;
            }
            switch (code) {
                case KeyEvent.KEYCODE_BACK:
                    if (overlayOpen && !textInputActive) {
                        dispatchJsKey("Escape");
                        return true;
                    }
                    break;
                case KeyEvent.KEYCODE_CHANNEL_UP:
                    dispatchJsKey("ChannelUp");
                    return true;
                case KeyEvent.KEYCODE_CHANNEL_DOWN:
                    dispatchJsKey("ChannelDown");
                    return true;
                case KeyEvent.KEYCODE_LAST_CHANNEL:
                    dispatchJsKey("l");
                    return true;
                case KeyEvent.KEYCODE_MENU:
                case KeyEvent.KEYCODE_INFO:
                    dispatchJsKey("ContextMenu");
                    return true;
                case KeyEvent.KEYCODE_DPAD_CENTER:
                case KeyEvent.KEYCODE_NUMPAD_ENTER:
                    dispatchJsKey("Enter");
                    return true;
                default:
                    break;
            }
        }
        return super.dispatchKeyEvent(event);
    }
}
