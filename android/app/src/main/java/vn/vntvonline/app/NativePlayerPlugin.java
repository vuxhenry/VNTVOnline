package vn.vntvonline.app;

import android.app.UiModeManager;
import android.content.Context;
import android.content.res.Configuration;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.util.Base64;
import android.util.DisplayMetrics;
import android.view.Gravity;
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
import androidx.media3.common.TrackSelectionOverride;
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
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.atomic.AtomicLong;
import org.json.JSONArray;
import org.json.JSONObject;

@OptIn(markerClass = UnstableApi.class)
@CapacitorPlugin(name = "NativePlayer")
public class NativePlayerPlugin extends Plugin {
    private static WeakReference<NativePlayerPlugin> activeInstance = new WeakReference<>(null);

    private ExoPlayer exoPlayer;
    private DefaultTrackSelector activeTrackSelector;
    private PlayerView playerView;
    private boolean wasPlayingBeforeStop = false;
    private boolean firstFrameRendered = false;
    private String currentAspectMode = "fit";
    private final AtomicLong playSeq = new AtomicLong(0);

    public static boolean isActivelyPlaying() {
        NativePlayerPlugin instance = activeInstance.get();
        if (instance == null || instance.exoPlayer == null) return false;
        try {
            return instance.exoPlayer.getPlayWhenReady();
        } catch (Exception ignored) {
            return false;
        }
    }

    @Override
    public void load() {
        super.load();
        activeInstance = new WeakReference<>(this);
    }

    /**
     * Ultra-fast (<1ms, non-blocking) mute & pause called on onUserLeaveHint / onPause
     * so pressing HOME on Google TV responds instantaneously with zero UI-thread stall.
     */
    public static void pauseActivePlaybackImmediately() {
        NativePlayerPlugin instance = activeInstance.get();
        if (instance == null || instance.getActivity() == null) return;
        instance.getActivity().runOnUiThread(() -> {
            if (instance.exoPlayer != null) {
                try {
                    instance.wasPlayingBeforeStop = instance.exoPlayer.getPlayWhenReady();
                    instance.exoPlayer.setVolume(0f);
                    instance.exoPlayer.setPlayWhenReady(false);
                } catch (Exception ignored) {}
            }
        });
    }

    /**
     * Stops and releases ExoPlayer cleanly (bounded by 300ms release timeout) on app exit / onStop
     * so audio and hardware MediaCodec decoders never linger in the background on Google TV.
     */
    public static void stopActivePlaybackImmediately() {
        NativePlayerPlugin instance = activeInstance.get();
        if (instance == null || instance.getActivity() == null) return;
        instance.getActivity().runOnUiThread(() -> {
            instance.playSeq.incrementAndGet();
            instance.wasPlayingBeforeStop = false;
            instance.firstFrameRendered = false;
            if (instance.playerView != null) {
                try {
                    instance.playerView.setPlayer(null);
                    instance.playerView.setVisibility(View.GONE);
                } catch (Exception ignored) {}
            }
            instance.releasePlayerOnly();
            instance.setWebViewTransparent(false);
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
        final String aspectMode = call.getString("aspectMode", currentAspectMode);
        if (aspectMode != null && !aspectMode.isEmpty()) {
            currentAspectMode = aspectMode;
        }
        final long mySeq = playSeq.incrementAndGet();

        getActivity().runOnUiThread(() -> {
            if (mySeq != playSeq.get() || getActivity() == null || getActivity().isFinishing()) {
                call.resolve();
                return;
            }
            try {
                ensurePlayerViews();
                releasePlayerOnly();
                firstFrameRendered = false;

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
                    .setConnectTimeoutMs(8000)
                    .setReadTimeoutMs(10000);
                if (!headers.isEmpty()) {
                    dsFactory.setDefaultRequestProperties(headers);
                }

                // Fail fast on HTTP 403/404/410/451 while allowing 2 retries on slower/throttled live CDNs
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

                boolean isTv = isTelevisionDevice();
                DefaultRenderersFactory renderersFactory = new DefaultRenderersFactory(getContext())
                    .setEnableDecoderFallback(true);

                // TV-safe buffer sizes to prevent OOM on 1.5GB-2GB RAM Google TV sticks
                DefaultLoadControl loadControl = new DefaultLoadControl.Builder()
                    .setBufferDurationsMs(
                        isTv ? 10_000 : 15_000,
                        isTv ? 25_000 : 40_000,
                        1_500,
                        2_500
                    )
                    .build();

                // Cap max video size safely to the device's real display resolution (min 1080p, up to 4K on 4K TVs)
                // so 1080p Android TVs never choke trying to feed unsupported 4K/HEVC tracks into MediaCodec!
                int[] maxDims = getSafeMaxVideoSize(isTv);
                DefaultBandwidthMeter bandwidthMeter = new DefaultBandwidthMeter.Builder(getContext())
                    .setInitialBitrateEstimate(isTv ? 8_000_000L : 16_000_000L)
                    .build();
                AdaptiveTrackSelection.Factory adaptiveFactory = new AdaptiveTrackSelection.Factory(
                    2_500,
                    15_000,
                    15_000,
                    0.82f
                );
                DefaultTrackSelector trackSelector = new DefaultTrackSelector(getContext(), adaptiveFactory);
                trackSelector.setParameters(
                    trackSelector.buildUponParameters()
                        .setMaxVideoSize(maxDims[0], maxDims[1])
                        .setMaxVideoBitrate(Integer.MAX_VALUE)
                        .setExceedVideoConstraintsIfNecessary(false)
                        .setExceedRendererCapabilitiesIfNecessary(false)
                        .build()
                );
                activeTrackSelector = trackSelector;

                AudioAttributes audioAttributes = new AudioAttributes.Builder()
                    .setUsage(C.USAGE_MEDIA)
                    .setContentType(C.AUDIO_CONTENT_TYPE_MOVIE)
                    .build();

                exoPlayer = new ExoPlayer.Builder(getContext(), renderersFactory)
                    .setTrackSelector(trackSelector)
                    .setBandwidthMeter(bandwidthMeter)
                    .setLoadControl(loadControl)
                    .setAudioAttributes(audioAttributes, true)
                    .setReleaseTimeoutMs(300)
                    .setDetachSurfaceTimeoutMs(300)
                    .build();
                exoPlayer.setVolume(Math.max(0f, Math.min(1f, volume)));

                // Attach TextureView behind WebView (VISIBLE so SurfaceTexture initializes cleanly),
                // but keep WebView opaque (#090b10 + loading UI) until first video frame renders!
                if (playerView != null) {
                    playerView.setVisibility(View.VISIBLE);
                    applyAspectRatioToView(currentAspectMode);
                    playerView.setPlayer(exoPlayer);
                    playerView.onResume();
                }

                final ExoPlayer currentPlayer = exoPlayer;
                exoPlayer.addListener(new Player.Listener() {
                    @Override
                    public void onRenderedFirstFrame() {
                        if (mySeq != playSeq.get() || exoPlayer != currentPlayer) return;
                        firstFrameRendered = true;
                        setWebViewTransparent(true);
                        JSObject ev = new JSObject();
                        ev.put("state", "playing");
                        ev.put("firstFrame", true);
                        notifyListeners("playerState", ev);
                    }

                    @Override
                    public void onPlaybackStateChanged(int playbackState) {
                        if (mySeq != playSeq.get() || exoPlayer != currentPlayer) return;
                        JSObject ev = new JSObject();
                        if (playbackState == Player.STATE_BUFFERING) {
                            ev.put("state", "loading");
                            notifyListeners("playerState", ev);
                        } else if (playbackState == Player.STATE_READY) {
                            if (currentPlayer.isPlaying()) {
                                setWebViewTransparent(true);
                            }
                            ev.put("state", currentPlayer.isPlaying() ? "playing" : "paused");
                            notifyListeners("playerState", ev);
                        }
                    }

                    @Override
                    public void onIsPlayingChanged(boolean isPlaying) {
                        if (mySeq != playSeq.get() || exoPlayer != currentPlayer) return;
                        if (isPlaying) {
                            setWebViewTransparent(true);
                        }
                        JSObject ev = new JSObject();
                        ev.put("state", isPlaying ? "playing" : "paused");
                        notifyListeners("playerState", ev);
                    }

                    @Override
                    public void onTracksChanged(Tracks tracks) {
                        if (mySeq != playSeq.get() || exoPlayer != currentPlayer) return;
                        emitQualities(tracks);
                        emitAudioAndSubtitleTracks(tracks);
                    }

                    @Override
                    public void onPlayerError(PlaybackException error) {
                        if (mySeq != playSeq.get() || exoPlayer != currentPlayer) return;
                        if (!firstFrameRendered) {
                            setWebViewTransparent(false);
                        }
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
                setWebViewTransparent(false);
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
            firstFrameRendered = false;
            if (playerView != null) {
                try {
                    playerView.setPlayer(null);
                    playerView.setVisibility(View.GONE);
                } catch (Exception ignored) {}
            }
            releasePlayerOnly();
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
            if (exoPlayer != null && activeTrackSelector != null) {
                DefaultTrackSelector.Parameters.Builder builder = activeTrackSelector.buildUponParameters();
                if (height <= 0) {
                    int[] maxDims = getSafeMaxVideoSize(isTelevisionDevice());
                    builder
                        .setMaxVideoSize(maxDims[0], maxDims[1])
                        .setMinVideoSize(0, 0)
                        .setMaxVideoBitrate(Integer.MAX_VALUE)
                        .setExceedVideoConstraintsIfNecessary(false)
                        .setExceedRendererCapabilitiesIfNecessary(false);
                } else {
                    builder
                        .clearViewportSizeConstraints()
                        .setMaxVideoSize(Integer.MAX_VALUE, height)
                        .setMinVideoSize(0, height)
                        .setMaxVideoBitrate(Integer.MAX_VALUE)
                        .setExceedRendererCapabilitiesIfNecessary(false);
                }
                activeTrackSelector.setParameters(builder.build());
            } else if (exoPlayer != null) {
                TrackSelectionParameters.Builder builder = exoPlayer.getTrackSelectionParameters().buildUpon();
                if (height <= 0) {
                    int[] maxDims = getSafeMaxVideoSize(isTelevisionDevice());
                    builder
                        .setMaxVideoSize(maxDims[0], maxDims[1])
                        .setMinVideoSize(0, 0)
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
    public void setAspectRatio(PluginCall call) {
        final String mode = call.getString("mode", "fit");
        currentAspectMode = mode != null ? mode : "fit";
        getActivity().runOnUiThread(() -> {
            applyAspectRatioToView(currentAspectMode);
            call.resolve();
        });
    }

    @PluginMethod
    public void setAudioTrack(PluginCall call) {
        final String id = call.getString("id", "auto");
        getActivity().runOnUiThread(() -> {
            if (exoPlayer != null) {
                TrackSelectionParameters.Builder builder = exoPlayer.getTrackSelectionParameters().buildUpon();
                builder.clearOverridesOfType(C.TRACK_TYPE_AUDIO);
                if (id != null && id.contains(":")) {
                    try {
                        String[] parts = id.split(":");
                        int gIdx = Integer.parseInt(parts[0]);
                        int tIdx = Integer.parseInt(parts[1]);
                        List<Tracks.Group> groups = exoPlayer.getCurrentTracks().getGroups();
                        if (gIdx >= 0 && gIdx < groups.size()) {
                            Tracks.Group g = groups.get(gIdx);
                            if (g.getType() == C.TRACK_TYPE_AUDIO && tIdx >= 0 && tIdx < g.length) {
                                builder.addOverride(new TrackSelectionOverride(g.getMediaTrackGroup(), tIdx));
                            }
                        }
                    } catch (Exception ignored) {}
                }
                exoPlayer.setTrackSelectionParameters(builder.build());
            }
            call.resolve();
        });
    }

    @PluginMethod
    public void setSubtitleTrack(PluginCall call) {
        final String id = call.getString("id", "off");
        getActivity().runOnUiThread(() -> {
            if (exoPlayer != null) {
                TrackSelectionParameters.Builder builder = exoPlayer.getTrackSelectionParameters().buildUpon();
                builder.clearOverridesOfType(C.TRACK_TYPE_TEXT);
                if (id == null || "off".equalsIgnoreCase(id)) {
                    builder.setTrackTypeDisabled(C.TRACK_TYPE_TEXT, true);
                } else {
                    builder.setTrackTypeDisabled(C.TRACK_TYPE_TEXT, false);
                    if (id.contains(":")) {
                        try {
                            String[] parts = id.split(":");
                            int gIdx = Integer.parseInt(parts[0]);
                            int tIdx = Integer.parseInt(parts[1]);
                            List<Tracks.Group> groups = exoPlayer.getCurrentTracks().getGroups();
                            if (gIdx >= 0 && gIdx < groups.size()) {
                                Tracks.Group g = groups.get(gIdx);
                                if (g.getType() == C.TRACK_TYPE_TEXT && tIdx >= 0 && tIdx < g.length) {
                                    builder.addOverride(new TrackSelectionOverride(g.getMediaTrackGroup(), tIdx));
                                }
                            }
                        } catch (Exception ignored) {}
                    }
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

    private int[] getSafeMaxVideoSize(boolean isTv) {
        try {
            DisplayMetrics dm = getContext().getResources().getDisplayMetrics();
            int longSide = Math.max(dm.widthPixels, dm.heightPixels);
            int shortSide = Math.min(dm.widthPixels, dm.heightPixels);
            // Allow up to 4K on 4K TVs/displays, or cap cleanly at 1080p on 720p/1080p displays
            if (longSide >= 3000 || shortSide >= 1800) {
                return new int[] { 3840, 2160 };
            }
            if (!isTv && (longSide >= 2200 || shortSide >= 1200)) {
                return new int[] { 2560, 1440 };
            }
        } catch (Exception ignored) {}
        return new int[] { 1920, 1080 };
    }

    private void ensurePlayerViews() {
        if (playerView != null) return;
        ViewGroup root = getActivity().findViewById(android.R.id.content);
        if (root == null) return;

        // ALWAYS use TextureView (R.layout.native_player_view) across Google TV, Android TV, Tablets & Phones.
        // Hardware MediaCodec still decodes 100% on GPU directly into SurfaceTexture while compositing cleanly
        // behind the WebView without SurfaceFlinger Z-order punch-through deadlocks or black-screen freezes!
        try {
            playerView = (PlayerView) LayoutInflater.from(getActivity()).inflate(R.layout.native_player_view, root, false);
        } catch (Exception ignored) {
            playerView = new PlayerView(getActivity());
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
            ((View) webView.getParent()).setBackgroundColor(transparent ? Color.TRANSPARENT : Color.parseColor("#090b10"));
        }
        webView.invalidate();
        webView.setFocusable(true);
        webView.setFocusableInTouchMode(true);
        if (!webView.hasFocus()) {
            webView.requestFocus();
        }
    }

    private void releasePlayerOnly() {
        activeTrackSelector = null;
        if (exoPlayer != null) {
            ExoPlayer old = exoPlayer;
            exoPlayer = null;
            try {
                old.setVolume(0f);
                old.setPlayWhenReady(false);
                old.stop();
                old.release();
            } catch (Exception ignored) {}
        }
    }

    private void applyAspectRatioToView(String mode) {
        if (playerView == null) return;
        String m = mode != null ? mode : "fit";
        FrameLayout.LayoutParams lp = new FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.MATCH_PARENT,
            Gravity.CENTER
        );
        if ("fill".equals(m)) {
            playerView.setResizeMode(AspectRatioFrameLayout.RESIZE_MODE_ZOOM);
        } else if ("16:9".equals(m)) {
            playerView.setResizeMode(AspectRatioFrameLayout.RESIZE_MODE_FILL);
        } else if ("4:3".equals(m)) {
            playerView.setResizeMode(AspectRatioFrameLayout.RESIZE_MODE_FILL);
            try {
                DisplayMetrics dm = getContext().getResources().getDisplayMetrics();
                int targetW = Math.min(dm.widthPixels, Math.round(dm.heightPixels * 4f / 3f));
                lp = new FrameLayout.LayoutParams(targetW, ViewGroup.LayoutParams.MATCH_PARENT, Gravity.CENTER);
            } catch (Exception ignored) {}
        } else {
            playerView.setResizeMode(AspectRatioFrameLayout.RESIZE_MODE_FIT);
        }
        playerView.setLayoutParams(lp);
        playerView.requestLayout();
    }

    private String formatLanguageLabel(String lang, String rawLabel, int fallbackNum, String prefix) {
        if (rawLabel != null && !rawLabel.trim().isEmpty()) {
            return rawLabel.trim();
        }
        if (lang != null && !lang.trim().isEmpty() && !"und".equalsIgnoreCase(lang.trim())) {
            String lc = lang.trim().toLowerCase(Locale.ROOT);
            if (lc.startsWith("vi")) return "Tiếng Việt";
            if (lc.startsWith("en")) return "Tiếng Anh";
            if (lc.startsWith("ko")) return "Tiếng Hàn";
            if (lc.startsWith("zh")) return "Tiếng Trung";
            if (lc.startsWith("ja")) return "Tiếng Nhật";
            if (lc.startsWith("fr")) return "Tiếng Pháp";
            if (lc.startsWith("th")) return "Tiếng Thái";
            try {
                Locale loc = Locale.forLanguageTag(lang.trim());
                String disp = loc.getDisplayLanguage(new Locale("vi"));
                if (disp != null && !disp.isEmpty()) return disp;
            } catch (Exception ignored) {}
            return lang.toUpperCase(Locale.ROOT);
        }
        return prefix + " #" + fallbackNum;
    }

    private void emitAudioAndSubtitleTracks(Tracks tracks) {
        JSArray audioArr = new JSArray();
        JSArray subArr = new JSArray();
        List<Tracks.Group> groups = tracks.getGroups();
        int audioCount = 0;
        int subCount = 0;
        for (int gIdx = 0; gIdx < groups.size(); gIdx++) {
            Tracks.Group group = groups.get(gIdx);
            int type = group.getType();
            if (type != C.TRACK_TYPE_AUDIO && type != C.TRACK_TYPE_TEXT) continue;
            for (int tIdx = 0; tIdx < group.length; tIdx++) {
                if (!group.isTrackSupported(tIdx)) continue;
                Format f = group.getTrackFormat(tIdx);
                JSObject o = new JSObject();
                o.put("id", gIdx + ":" + tIdx);
                if (f.language != null) o.put("language", f.language);
                o.put("selected", group.isTrackSelected(tIdx));
                if (type == C.TRACK_TYPE_AUDIO) {
                    audioCount++;
                    o.put("label", formatLanguageLabel(f.language, f.label, audioCount, "Âm thanh"));
                    audioArr.put(o);
                } else {
                    subCount++;
                    o.put("label", formatLanguageLabel(f.language, f.label, subCount, "Phụ đề"));
                    subArr.put(o);
                }
            }
        }
        JSObject ev = new JSObject();
        ev.put("audioTracks", audioArr);
        ev.put("subtitleTracks", subArr);
        notifyListeners("tracksChanged", ev);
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
                if (firstFrameRendered) {
                    setWebViewTransparent(true);
                }
            }
        });
    }

    @Override
    protected void handleOnStop() {
        if (getActivity() != null) {
            boolean inPip = Build.VERSION.SDK_INT >= Build.VERSION_CODES.N && getActivity().isInPictureInPictureMode();
            if (!inPip) {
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
        }
        super.handleOnStop();
    }

    @Override
    protected void handleOnDestroy() {
        playSeq.incrementAndGet();
        wasPlayingBeforeStop = false;
        firstFrameRendered = false;
        releasePlayerOnly();
        super.handleOnDestroy();
    }
}
