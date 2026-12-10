package vn.vntvonline.app;

import android.app.UiModeManager;
import android.content.Context;
import android.content.res.Configuration;
import android.graphics.Color;
import android.net.Uri;
import android.util.Base64;
import android.view.LayoutInflater;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.WebView;
import android.widget.FrameLayout;
import androidx.annotation.OptIn;
import androidx.media3.common.AudioAttributes;
import androidx.media3.common.C;
import androidx.media3.common.Format;
import androidx.media3.common.MediaItem;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.Player;
import androidx.media3.common.TrackSelectionParameters;
import androidx.media3.common.Tracks;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.datasource.DefaultHttpDataSource;
import androidx.media3.datasource.HttpDataSource;
import androidx.media3.exoplayer.DefaultLoadControl;
import androidx.media3.exoplayer.DefaultRenderersFactory;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.exoplayer.dash.DashMediaSource;
import androidx.media3.exoplayer.drm.DefaultDrmSessionManager;
import androidx.media3.exoplayer.drm.FrameworkMediaDrm;
import androidx.media3.exoplayer.drm.LocalMediaDrmCallback;
import androidx.media3.exoplayer.hls.HlsMediaSource;
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory;
import androidx.media3.exoplayer.source.MediaSource;
import androidx.media3.exoplayer.trackselection.AdaptiveTrackSelection;
import androidx.media3.exoplayer.trackselection.DefaultTrackSelector;
import androidx.media3.exoplayer.upstream.DefaultBandwidthMeter;
import androidx.media3.exoplayer.upstream.DefaultLoadErrorHandlingPolicy;
import androidx.media3.exoplayer.upstream.LoadErrorHandlingPolicy;
import androidx.media3.ui.AspectRatioFrameLayout;
import androidx.media3.ui.PlayerView;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.IOException;
import java.lang.ref.WeakReference;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.Iterator;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.atomic.AtomicLong;
import org.json.JSONArray;
import org.json.JSONObject;

@OptIn(markerClass = UnstableApi.class)
@CapacitorPlugin(name = "NativePlayer")
public class NativePlayerPlugin extends Plugin {
    private static WeakReference<NativePlayerPlugin> activeInstance = new WeakReference<>(null);

    private ExoPlayer exoPlayer;
    private PlayerView playerView;
    private boolean wasPlayingBeforeStop = false;
    private final AtomicLong playSeq = new AtomicLong(0);

    @Override
    public void load() {
        super.load();
        activeInstance = new WeakReference<>(this);
    }

    /**
     * Allows MainActivity to immediately stop and release ExoPlayer on Double-Back / Home app exit
     * so audio never lingers in the background on Google TV.
     */
    public static void stopActivePlaybackImmediately() {
        NativePlayerPlugin instance = activeInstance.get();
        if (instance == null || instance.getActivity() == null) return;
        instance.getActivity().runOnUiThread(() -> {
            instance.playSeq.incrementAndGet();
            instance.wasPlayingBeforeStop = false;
            instance.releasePlayerOnly();
            if (instance.playerView != null) {
                instance.playerView.setPlayer(null);
                instance.playerView.setVisibility(View.GONE);
            }
        });
    }

    @PluginMethod
    public void isAvailable(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("available", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void play(PluginCall call) {
        final String url = call.getString("url");
        if (url == null || url.isEmpty()) {
            call.reject("Missing url");
            return;
        }
        final String type = call.getString("type", "hls");
        final JSObject clearKeysObj = call.getObject("clearKeys");
        final JSObject headersObj = call.getObject("headers");
        final float volume = call.getFloat("volume", 1.0f);
        final long mySeq = playSeq.incrementAndGet();

        getActivity().runOnUiThread(() -> {
            if (mySeq != playSeq.get()) {
                call.resolve();
                return;
            }
            try {
                ensurePlayerViews();
                releasePlayerOnly();

                Map<String, String> headers = new HashMap<>();
                String userAgent = "Mozilla/5.0 (Linux; Android 12; Android TV) AppleWebKit/537.36 Chrome/124.0.0.0 Safari/537.36";
                if (headersObj != null) {
                    Iterator<String> it = headersObj.keys();
                    while (it.hasNext()) {
                        String k = it.next();
                        String v = headersObj.optString(k, "");
                        if ("user-agent".equalsIgnoreCase(k) && !v.isEmpty()) {
                            userAgent = v;
                        } else if (!v.isEmpty()) {
                            headers.put(k, v);
                        }
                    }
                }

                DefaultHttpDataSource.Factory dsFactory = new DefaultHttpDataSource.Factory()
                    .setUserAgent(userAgent)
                    .setAllowCrossProtocolRedirects(true)
                    .setConnectTimeoutMs(10000)
                    .setReadTimeoutMs(15000);
                if (!headers.isEmpty()) {
                    dsFactory.setDefaultRequestProperties(headers);
                }

                // Fail fast on HTTP 403/404/410 while allowing 2 retries on slower/throttled live CDNs
                LoadErrorHandlingPolicy fastFailPolicy = new DefaultLoadErrorHandlingPolicy(2) {
                    @Override
                    public long getRetryDelayMsFor(LoadErrorInfo loadErrorInfo) {
                        IOException ex = loadErrorInfo.exception;
                        if (ex instanceof HttpDataSource.InvalidResponseCodeException) {
                            int code = ((HttpDataSource.InvalidResponseCodeException) ex).responseCode;
                            if (code == 403 || code == 404 || code == 410 || code == 451) {
                                return C.TIME_UNSET;
                            }
                        }
                        return super.getRetryDelayMsFor(loadErrorInfo);
                    }
                };

                DefaultRenderersFactory renderersFactory = new DefaultRenderersFactory(getContext())
                    .setEnableDecoderFallback(true);
                DefaultLoadControl loadControl = new DefaultLoadControl.Builder()
                    .setBufferDurationsMs(15_000, 45_000, 1_500, 3_000)
                    .build();
                // Prioritize highest video resolution & bitrate immediately (25 Mbps initial estimate, fast upgrade, no viewport down-cap)
                DefaultBandwidthMeter bandwidthMeter = new DefaultBandwidthMeter.Builder(getContext())
                    .setInitialBitrateEstimate(25_000_000L)
                    .build();
                AdaptiveTrackSelection.Factory adaptiveFactory = new AdaptiveTrackSelection.Factory(
                    2_000,  // minDurationForQualityIncreaseMs: upgrade quickly to 1080p/4K
                    15_000, // maxDurationForQualityDecreaseMs: avoid premature downgrade
                    15_000, // minDurationToRetainAfterDiscardMs
                    0.85f   // bandwidthFraction
                );
                DefaultTrackSelector trackSelector = new DefaultTrackSelector(getContext(), adaptiveFactory);
                trackSelector.setParameters(
                    trackSelector.buildUponParameters()
                        .clearVideoSizeConstraints()
                        .clearViewportSizeConstraints()
                        .setMaxVideoBitrate(Integer.MAX_VALUE)
                        .build()
                );
                AudioAttributes audioAttributes = new AudioAttributes.Builder()
                    .setUsage(C.USAGE_MEDIA)
                    .setContentType(C.AUDIO_CONTENT_TYPE_MOVIE)
                    .build();

                exoPlayer = new ExoPlayer.Builder(getContext(), renderersFactory)
                    .setTrackSelector(trackSelector)
                    .setBandwidthMeter(bandwidthMeter)
                    .setLoadControl(loadControl)
                    .setAudioAttributes(audioAttributes, true)
                    .build();
                exoPlayer.setVolume(Math.max(0f, Math.min(1f, volume)));

                if (playerView != null) {
                    playerView.setVisibility(View.VISIBLE);
                    playerView.setPlayer(exoPlayer);
                    playerView.onResume();
                }

                // Make Capacitor WebView & its parent container transparent and keep remote focus on WebView
                setWebViewTransparent(true);

                final ExoPlayer currentPlayer = exoPlayer;
                exoPlayer.addListener(new Player.Listener() {
                    @Override
                    public void onPlaybackStateChanged(int playbackState) {
                        if (mySeq != playSeq.get() || exoPlayer != currentPlayer) return;
                        JSObject ev = new JSObject();
                        if (playbackState == Player.STATE_BUFFERING) {
                            ev.put("state", "loading");
                            notifyListeners("playerState", ev);
                        } else if (playbackState == Player.STATE_READY) {
                            ev.put("state", currentPlayer.isPlaying() ? "playing" : "paused");
                            notifyListeners("playerState", ev);
                        }
                    }

                    @Override
                    public void onIsPlayingChanged(boolean isPlaying) {
                        if (mySeq != playSeq.get() || exoPlayer != currentPlayer) return;
                        JSObject ev = new JSObject();
                        ev.put("state", isPlaying ? "playing" : "paused");
                        notifyListeners("playerState", ev);
                    }

                    @Override
                    public void onTracksChanged(Tracks tracks) {
                        if (mySeq != playSeq.get() || exoPlayer != currentPlayer) return;
                        emitQualities(tracks);
                    }

                    @Override
                    public void onPlayerError(PlaybackException error) {
                        if (mySeq != playSeq.get() || exoPlayer != currentPlayer) return;
                        JSObject ev = new JSObject();
                        ev.put("state", "error");
                        String detail = error.getCause() != null && error.getCause().getMessage() != null
                            ? " (" + error.getCause().getMessage() + ")"
                            : "";
                        ev.put("message", "ExoPlayer: " + error.getErrorCodeName() + detail);
                        notifyListeners("playerState", ev);
                    }
                });

                MediaItem mediaItem = new MediaItem.Builder().setUri(Uri.parse(url)).build();
                MediaSource mediaSource;

                if ("dash".equalsIgnoreCase(type) || url.toLowerCase().contains(".mpd") || clearKeysObj != null) {
                    DashMediaSource.Factory dashFactory = new DashMediaSource.Factory(dsFactory)
                        .setLoadErrorHandlingPolicy(fastFailPolicy);
                    String clearKeyJson = buildClearKeyJson(clearKeysObj);
                    if (clearKeyJson != null) {
                        LocalMediaDrmCallback drmCallback = new LocalMediaDrmCallback(clearKeyJson.getBytes(StandardCharsets.UTF_8));
                        DefaultDrmSessionManager drmManager = new DefaultDrmSessionManager.Builder()
                            .setUuidAndExoMediaDrmProvider(C.CLEARKEY_UUID, FrameworkMediaDrm.DEFAULT_PROVIDER)
                            .setMultiSession(true)
                            .build(drmCallback);
                        dashFactory.setDrmSessionManagerProvider(unused -> drmManager);
                    }
                    mediaSource = dashFactory.createMediaSource(mediaItem);
                } else if ("hls".equalsIgnoreCase(type) || url.toLowerCase().contains(".m3u8")) {
                    mediaSource = new HlsMediaSource.Factory(dsFactory)
                        .setLoadErrorHandlingPolicy(fastFailPolicy)
                        .setAllowChunklessPreparation(true)
                        .createMediaSource(mediaItem);
                } else {
                    mediaSource = new DefaultMediaSourceFactory(dsFactory)
                        .setLoadErrorHandlingPolicy(fastFailPolicy)
                        .createMediaSource(mediaItem);
                }

                exoPlayer.setMediaSource(mediaSource);
                exoPlayer.prepare();
                exoPlayer.setPlayWhenReady(true);
                call.resolve();
            } catch (Exception e) {
                call.reject("NativePlayer play failed: " + e.getMessage());
            }
        });
    }

    @PluginMethod
    public void stop(PluginCall call) {
        final long stopToken = playSeq.incrementAndGet();
        getActivity().runOnUiThread(() -> {
            if (stopToken != playSeq.get()) {
                call.resolve();
                return;
            }
            wasPlayingBeforeStop = false;
            releasePlayerOnly();
            if (playerView != null) {
                playerView.setPlayer(null);
                playerView.setVisibility(View.GONE);
            }
            setWebViewTransparent(false);
            call.resolve();
        });
    }

    @PluginMethod
    public void setPaused(PluginCall call) {
        final boolean paused = call.getBoolean("paused", false);
        getActivity().runOnUiThread(() -> {
            if (exoPlayer != null) {
                exoPlayer.setPlayWhenReady(!paused);
            }
            call.resolve();
        });
    }

    @PluginMethod
    public void setVolume(PluginCall call) {
        final float vol = call.getFloat("volume", 1.0f);
        getActivity().runOnUiThread(() -> {
            if (exoPlayer != null) {
                exoPlayer.setVolume(Math.max(0f, Math.min(1f, vol)));
            }
            call.resolve();
        });
    }

    @PluginMethod
    public void setQuality(PluginCall call) {
        final int height = call.getInt("height", 0);
        getActivity().runOnUiThread(() -> {
            if (exoPlayer != null) {
                TrackSelectionParameters.Builder builder = exoPlayer.getTrackSelectionParameters().buildUpon();
                if (height <= 0) {
                    builder
                        .clearVideoSizeConstraints()
                        .clearViewportSizeConstraints()
                        .setMaxVideoBitrate(Integer.MAX_VALUE);
                } else {
                    builder
                        .clearViewportSizeConstraints()
                        .setMaxVideoSize(Integer.MAX_VALUE, height)
                        .setMinVideoSize(0, height)
                        .setMaxVideoBitrate(Integer.MAX_VALUE);
                }
                exoPlayer.setTrackSelectionParameters(builder.build());
            }
            call.resolve();
        });
    }

    @PluginMethod
    public void getQualities(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            JSObject ret = new JSObject();
            ret.put("qualities", exoPlayer != null ? collectQualities(exoPlayer.getCurrentTracks()) : new JSArray());
            call.resolve(ret);
        });
    }

    private boolean isTelevisionDevice() {
        try {
            UiModeManager uiModeManager = (UiModeManager) getContext().getSystemService(Context.UI_MODE_SERVICE);
            return uiModeManager != null && uiModeManager.getCurrentModeType() == Configuration.UI_MODE_TYPE_TELEVISION;
        } catch (Exception ignored) {
            return false;
        }
    }

    private void ensurePlayerViews() {
        if (playerView != null) return;
        ViewGroup root = getActivity().findViewById(android.R.id.content);
        if (root == null) return;

        // Google TV: use hardware SurfaceView video plane (zero GPU texture overhead on 2GB TV sticks & full 4K/HEVC).
        // Tablets/Phones (e.g. Samsung Galaxy Tab S10 One UI / DeX / Multi-Window): use TextureView behind WebView.
        if (isTelevisionDevice()) {
            playerView = new PlayerView(getActivity());
        } else {
            try {
                playerView = (PlayerView) LayoutInflater.from(getActivity()).inflate(R.layout.native_player_view, root, false);
            } catch (Exception ignored) {
                playerView = new PlayerView(getActivity());
            }
        }

        playerView.setUseController(false);
        playerView.setResizeMode(AspectRatioFrameLayout.RESIZE_MODE_FIT);
        playerView.setKeepContentOnPlayerReset(false);
        playerView.setBackgroundColor(Color.BLACK);
        // Critical for Google TV: never let PlayerView steal D-Pad focus away from WebView
        playerView.setFocusable(false);
        playerView.setFocusableInTouchMode(false);
        playerView.setClickable(false);
        playerView.setDescendantFocusability(ViewGroup.FOCUS_BLOCK_DESCENDANTS);
        playerView.setLayoutParams(new FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.MATCH_PARENT
        ));
        playerView.setVisibility(View.GONE);
        root.addView(playerView, 0);
    }

    private void setWebViewTransparent(boolean transparent) {
        if (getBridge() == null || getBridge().getWebView() == null) return;
        WebView webView = getBridge().getWebView();
        int bgColor = transparent ? Color.TRANSPARENT : Color.parseColor("#090b10");
        webView.setBackgroundColor(bgColor);
        if (webView.getParent() instanceof View) {
            ((View) webView.getParent()).setBackgroundColor(Color.TRANSPARENT);
        }
        webView.invalidate();
        webView.setFocusable(true);
        webView.setFocusableInTouchMode(true);
        if (!webView.hasFocus()) {
            webView.requestFocus();
        }
    }

    private void releasePlayerOnly() {
        if (exoPlayer != null) {
            try {
                exoPlayer.stop();
                exoPlayer.release();
            } catch (Exception ignored) {}
            exoPlayer = null;
        }
    }

    private void emitQualities(Tracks tracks) {
        JSObject ev = new JSObject();
        ev.put("qualities", collectQualities(tracks));
        notifyListeners("qualitiesChanged", ev);
    }

    private JSArray collectQualities(Tracks tracks) {
        Map<Integer, Integer> heightToBitrate = new HashMap<>();
        for (Tracks.Group group : tracks.getGroups()) {
            if (group.getType() != C.TRACK_TYPE_VIDEO) continue;
            for (int i = 0; i < group.length; i++) {
                Format f = group.getTrackFormat(i);
                if (f.height > 0) {
                    int bw = Math.max(0, f.bitrate);
                    Integer prev = heightToBitrate.get(f.height);
                    if (prev == null || bw > prev) {
                        heightToBitrate.put(f.height, bw);
                    }
                }
            }
        }
        List<Integer> sorted = new ArrayList<>(heightToBitrate.keySet());
        Collections.sort(sorted, Collections.reverseOrder());
        JSArray arr = new JSArray();
        for (int h : sorted) {
            JSObject o = new JSObject();
            o.put("id", String.valueOf(h));
            o.put("label", h >= 2160 ? "4K" : (h + "p"));
            o.put("height", h);
            int bw = heightToBitrate.get(h);
            if (bw > 0) {
                o.put("bandwidth", bw);
            }
            arr.put(o);
        }
        return arr;
    }

    private String buildClearKeyJson(JSObject clearKeysObj) {
        if (clearKeysObj == null) return null;
        try {
            JSONArray keys = new JSONArray();
            Iterator<String> it = clearKeysObj.keys();
            while (it.hasNext()) {
                String kidHex = it.next();
                String keyHex = clearKeysObj.optString(kidHex, "");
                if (kidHex.length() == 32 && keyHex.length() == 32) {
                    JSONObject entry = new JSONObject();
                    entry.put("kty", "oct");
                    entry.put("kid", hexToBase64Url(kidHex));
                    entry.put("k", hexToBase64Url(keyHex));
                    keys.put(entry);
                }
            }
            if (keys.length() == 0) return null;
            JSONObject root = new JSONObject();
            root.put("keys", keys);
            root.put("type", "temporary");
            return root.toString();
        } catch (Exception e) {
            return null;
        }
    }

    private String hexToBase64Url(String hex) {
        byte[] bytes = new byte[hex.length() / 2];
        for (int i = 0; i < bytes.length; i++) {
            bytes[i] = (byte) Integer.parseInt(hex.substring(i * 2, i * 2 + 2), 16);
        }
        return Base64.encodeToString(bytes, Base64.URL_SAFE | Base64.NO_PADDING | Base64.NO_WRAP);
    }

    @Override
    protected void handleOnStart() {
        super.handleOnStart();
        if (getActivity() == null) return;
        getActivity().runOnUiThread(() -> {
            if (playerView != null && playerView.getVisibility() == View.VISIBLE) {
                playerView.onResume();
            }
            if (exoPlayer != null && wasPlayingBeforeStop) {
                wasPlayingBeforeStop = false;
                exoPlayer.setPlayWhenReady(true);
            }
        });
    }

    @Override
    protected void handleOnResume() {
        super.handleOnResume();
        if (getActivity() == null) return;
        getActivity().runOnUiThread(() -> {
            if (playerView != null && playerView.getVisibility() == View.VISIBLE) {
                playerView.onResume();
                setWebViewTransparent(true);
            }
        });
    }

    @Override
    protected void handleOnStop() {
        if (getActivity() != null) {
            getActivity().runOnUiThread(() -> {
                if (exoPlayer != null) {
                    wasPlayingBeforeStop = exoPlayer.getPlayWhenReady();
                    exoPlayer.setPlayWhenReady(false);
                }
                if (playerView != null) {
                    playerView.onPause();
                }
            });
        }
        super.handleOnStop();
    }

    @Override
    protected void handleOnDestroy() {
        playSeq.incrementAndGet();
        wasPlayingBeforeStop = false;
        releasePlayerOnly();
        super.handleOnDestroy();
    }
}
