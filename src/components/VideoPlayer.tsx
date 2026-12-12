import { useCallback, useEffect, useRef, useState } from 'react';
import type HlsType from 'hls.js';
import type ShakaType from 'shaka-player';
import {
  AlertCircle,
  ArrowLeftRight,
  ChevronLeft,
  ChevronRight,
  Columns2,
  CornerDownRight,
  History,
  Languages,
  ListVideo,
  Loader2,
  Maximize,
  Minimize,
  Pause,
  PictureInPicture2,
  Play,
  Radio,
  RefreshCw,
  Server,
  Settings,
  ShieldCheck,
  SlidersHorizontal,
  Star,
  Volume2,
  VolumeX,
  X
} from 'lucide-react';
import type {
  AspectRatioMode,
  AudioTrackOption,
  Channel,
  ChannelEpg,
  DualLayoutMode,
  PlayerStatus,
  SubtitleTrackOption,
  VideoQualityLevel
} from '../types';
import { buildProxyUrl, resolveStreamSource } from '../utils/streamResolver';
import { formatTimeHM } from '../utils/epgService';
import {
  ensureNativePlayerStopped,
  markNativePlayerRunning,
  NativePlayer,
  stopNativePlayerShared
} from '../utils/nativePlayer';
import {
  clearSourceUnhealthy,
  formatSourceQualityTag,
  markSourceUnhealthy,
  pickBestSourceIndex,
  recordObservedSourceQuality,
  scoreSourceQuality
} from '../utils/sourceQuality';

// 1x1 transparent GIF prevents Android System WebView from painting its giant grey default play poster
const TRANSPARENT_POSTER = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

function formatLangLabel(lang?: string, name?: string, fallback = 'Mặc định'): string {
  if (name && name.trim()) return name.trim();
  const l = (lang || '').trim().toLowerCase();
  if (!l || l === 'und') return fallback;
  if (l.startsWith('vi')) return 'Tiếng Việt';
  if (l.startsWith('en')) return 'Tiếng Anh';
  if (l.startsWith('ko')) return 'Tiếng Hàn';
  if (l.startsWith('zh')) return 'Tiếng Trung';
  if (l.startsWith('ja')) return 'Tiếng Nhật';
  if (l.startsWith('fr')) return 'Tiếng Pháp';
  if (l.startsWith('th')) return 'Tiếng Thái';
  return l.toUpperCase();
}

interface VideoPlayerProps {
  channel: Channel | null;
  epg?: ChannelEpg | null;
  sourceIndex: number;
  isFavorite: boolean;
  onSelectSource: (idx: number) => void;
  onPrevChannel: () => void;
  onNextChannel: () => void;
  onLastChannel?: () => void;
  onToggleFavorite: (channelId: string) => void;
  volume: number;
  onVolumeChange: (nextVol: number) => void;
  /** Fullscreen edge-to-edge mode for Google TV & Tablet */
  fillScreen?: boolean;
  useNativeExo?: boolean;
  /** Controlled TV remote MENU command & HUD visibility sync */
  hudCommand?: { action: 'show' | 'hide' | 'toggle'; seq: number } | null;
  onHudVisibilityChange?: (visible: boolean) => void;
  blockToolbarKeys?: boolean;
  onOpenChannelList?: () => void;
  onOpenSettings?: () => void;
  onToggleDualMode?: () => void;
  dualMode?: boolean;
  dualLayout?: DualLayoutMode;
  onToggleDualLayout?: () => void;
  onCyclePipCorner?: () => void;
  /** Aspect ratio & System PiP */
  aspectMode?: AspectRatioMode;
  inSystemPip?: boolean;
  /** Dual-screen multi-view props */
  compact?: boolean;
  isPipOverlay?: boolean;
  startupDelayMs?: number;
  slotLabel?: string;
  isSelectedSlot?: boolean;
  externalMuted?: boolean;
  onSelectSlot?: () => void;
  onAudioFocus?: () => void;
  onSwapSlot?: () => void;
  onCloseSlot?: () => void;
}

export function VideoPlayer({
  channel,
  epg,
  sourceIndex,
  isFavorite,
  onSelectSource,
  onPrevChannel,
  onNextChannel,
  onLastChannel,
  onToggleFavorite,
  volume,
  onVolumeChange,
  fillScreen = false,
  useNativeExo = false,
  hudCommand = null,
  onHudVisibilityChange,
  blockToolbarKeys = false,
  onOpenChannelList,
  onOpenSettings,
  onToggleDualMode,
  dualMode = false,
  dualLayout = 'split',
  onToggleDualLayout,
  onCyclePipCorner,
  aspectMode = 'fit',
  inSystemPip = false,
  compact = false,
  isPipOverlay = false,
  startupDelayMs = 0,
  slotLabel,
  isSelectedSlot = false,
  externalMuted,
  onSelectSlot,
  onAudioFocus,
  onSwapSlot,
  onCloseSlot
}: VideoPlayerProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const hlsRef = useRef<HlsType | null>(null);
  const shakaRef = useRef<ShakaType.Player | null>(null);
  const hudTimerRef = useRef<number | null>(null);
  const loadTimerRef = useRef<number | null>(null);

  const [status, setStatus] = useState<PlayerStatus>('idle');
  const [errorMsg, setErrorMsg] = useState<string>('');
  const [statusNote, setStatusNote] = useState<string>('');
  const [isPlaying, setIsPlaying] = useState(false);
  const [isMuted, setIsMuted] = useState(Boolean(externalMuted));
  const [isBrowserFullscreen, setIsBrowserFullscreen] = useState(false);
  const [showHud, setShowHud] = useState(!fillScreen);
  const [toolbarKeyNav, setToolbarKeyNav] = useState(false);
  const [retryToken, setRetryToken] = useState(0);
  const [proxyState, setProxyState] = useState<{ key: string; enabled: boolean }>({ key: '', enabled: false });
  const [nativeActive, setNativeActive] = useState(false);
  const nativeActiveRef = useRef(false);
  const nativeEngineRunningRef = useRef(false);
  const playbackSeqRef = useRef(0);
  const engineCleanupChainRef = useRef<Promise<void>>(Promise.resolve());
  const triedSourcesRef = useRef<Set<number>>(new Set());
  const autoCheckedChannelRef = useRef<string>('');
  const manualSourceChannelRef = useRef<string>('');

  const setNativeActiveState = useCallback((active: boolean) => {
    nativeActiveRef.current = active;
    setNativeActive(active);
  }, []);

  // Quality, Audio/Subtitle Tracks & Sleep Timer menu state
  const [qualities, setQualities] = useState<VideoQualityLevel[]>([]);
  const [selectedQuality, setSelectedQuality] = useState<string>('auto');
  const [audioTracks, setAudioTracks] = useState<AudioTrackOption[]>([]);
  const [selectedAudioId, setSelectedAudioId] = useState<string>('auto');
  const [subtitleTracks, setSubtitleTracks] = useState<SubtitleTrackOption[]>([]);
  const [selectedSubtitleId, setSelectedSubtitleId] = useState<string>('off');
  const [qualityMenuOpen, setQualityMenuOpen] = useState(false);
  const [sourceMenuOpen, setSourceMenuOpen] = useState(false);
  const [trackMenuOpen, setTrackMenuOpen] = useState(false);
  const [reconnectCountdown, setReconnectCountdown] = useState<number | null>(null);
  const reconnectAttemptsRef = useRef(0);
  const [clockText, setClockText] = useState<string>(() => formatTimeHM(Date.now()));

  useEffect(() => {
    const id = window.setInterval(() => setClockText(formatTimeHM(Date.now())), 15000);
    return () => window.clearInterval(id);
  }, []);

  const activeSource = channel?.sources[sourceIndex] ?? channel?.sources[0] ?? null;
  const streamKey = `${channel?.id ?? ''}:${sourceIndex}`;
  const forceProxy = proxyState.enabled && proxyState.key === streamKey;
  const isRadio = channel?.category === 'Radio' || activeSource?.type === 'audio';
  // Native ExoPlayer renders fullscreen behind a transparent WebView, so only activate in fullscreen single-player mode
  const shouldUseNativeExo = Boolean(
    useNativeExo && (fillScreen || isBrowserFullscreen) && !compact && !dualMode && !isRadio
  );

  useEffect(() => {
    triedSourcesRef.current = new Set();
    autoCheckedChannelRef.current = '';
    manualSourceChannelRef.current = '';
  }, [channel?.id]);

  useEffect(() => {
    setQualities([]);
    setSelectedQuality('auto');
    setAudioTracks([]);
    setSelectedAudioId('auto');
    setSubtitleTracks([]);
    setSelectedSubtitleId('off');
    setQualityMenuOpen(false);
    setSourceMenuOpen(false);
    setTrackMenuOpen(false);
    setReconnectCountdown(null);
    reconnectAttemptsRef.current = 0;
  }, [channel?.id, sourceIndex]);

  // Keep native Android System PiP aware of active playback on Phone & Tablet
  useEffect(() => {
    if (dualMode && !isSelectedSlot) return;
    window.VNTVNative?.setPlaybackActive?.(isPlaying && !isRadio);
    return () => {
      if (!dualMode) window.VNTVNative?.setPlaybackActive?.(false);
    };
  }, [isPlaying, isRadio, dualMode, isSelectedSlot]);

  // Sync Aspect Ratio changes immediately to Native ExoPlayer
  useEffect(() => {
    if (nativeActive) {
      void NativePlayer.setAspectRatio({ mode: aspectMode }).catch(() => {});
    }
  }, [aspectMode, nativeActive]);

  // Auto-Reconnect on network recovery ('online' event) and transient stream errors (3 backed-off retries)
  useEffect(() => {
    if (status === 'playing') {
      reconnectAttemptsRef.current = 0;
      setReconnectCountdown(null);
      return;
    }
    if (status !== 'error' || !channel) return;

    const triggerReconnect = () => {
      triedSourcesRef.current = new Set();
      if (activeSource) clearSourceUnhealthy(activeSource);
      setProxyState({ key: streamKey, enabled: false });
      setReconnectCountdown(null);
      setRetryToken((t) => t + 1);
    };

    const onOnline = () => {
      reconnectAttemptsRef.current = 0;
      setStatusNote('Đã có mạng trở lại — đang tự kết nối lại...');
      triggerReconnect();
    };
    window.addEventListener('online', onOnline);

    const delaysSec = [4, 8, 15];
    const attempt = reconnectAttemptsRef.current;
    let tickId: number | null = null;
    if (attempt < delaysSec.length) {
      let remaining = delaysSec[attempt];
      setReconnectCountdown(remaining);
      tickId = window.setInterval(() => {
        remaining -= 1;
        if (remaining <= 0) {
          if (tickId !== null) window.clearInterval(tickId);
          reconnectAttemptsRef.current = attempt + 1;
          triggerReconnect();
        } else {
          setReconnectCountdown(remaining);
        }
      }, 1000);
    }

    return () => {
      window.removeEventListener('online', onOnline);
      if (tickId !== null) window.clearInterval(tickId);
    };
  }, [status, channel, activeSource, streamKey]);

  // Toggle transparent WebView root class when Native ExoPlayer renders behind WebView
  useEffect(() => {
    if (nativeActive) {
      document.documentElement.classList.add('native-exo-active');
    } else {
      document.documentElement.classList.remove('native-exo-active');
    }
    return () => {
      document.documentElement.classList.remove('native-exo-active');
    };
  }, [nativeActive]);

  // Sync controlled volume to HTMLVideoElement OR Native ExoPlayer
  useEffect(() => {
    const clamped = Math.max(0, Math.min(1, volume));
    if (nativeActive) {
      void NativePlayer.setVolume({ volume: externalMuted ? 0 : clamped }).catch(() => {});
      return;
    }
    const video = videoRef.current;
    if (!video) return;
    video.volume = clamped;
    if (externalMuted === undefined) {
      const shouldMute = clamped === 0;
      if (video.muted !== shouldMute) {
        video.muted = shouldMute;
        setIsMuted(shouldMute);
      }
    }
  }, [volume, externalMuted, nativeActive]);

  // Sync external muted state in dual-screen mode
  useEffect(() => {
    if (externalMuted === undefined) return;
    setIsMuted(externalMuted);
    if (videoRef.current) {
      videoRef.current.muted = externalMuted;
    }
  }, [externalMuted]);

  const hideHud = useCallback(() => {
    if (hudTimerRef.current) window.clearTimeout(hudTimerRef.current);
    setShowHud(false);
    setToolbarKeyNav(false);
    setQualityMenuOpen(false);
    setSourceMenuOpen(false);
    setTrackMenuOpen(false);
    if (toolbarRef.current?.contains(document.activeElement)) {
      (document.activeElement as HTMLElement | null)?.blur();
    }
  }, []);

  const revealHud = useCallback(
    (durationMs = 4500, focusFirst = false) => {
      setShowHud(true);
      if (focusFirst) setToolbarKeyNav(true);
      if (hudTimerRef.current) window.clearTimeout(hudTimerRef.current);
      hudTimerRef.current = window.setTimeout(() => {
        setShowHud(false);
        setToolbarKeyNav(false);
        setQualityMenuOpen(false);
        setSourceMenuOpen(false);
        setTrackMenuOpen(false);
        if (toolbarRef.current?.contains(document.activeElement)) {
          (document.activeElement as HTMLElement | null)?.blur();
        }
      }, durationMs);

      if (focusFirst) {
        window.setTimeout(() => {
          const btns = Array.from(
            toolbarRef.current?.querySelectorAll<HTMLElement>('[data-hud-btn="true"]') ?? []
          );
          const playBtn = btns.find((b) => b.dataset.hudDefault === 'true') ?? btns[0];
          playBtn?.focus();
        }, 40);
      }
    },
    []
  );

  // Automatically hide HUD on the inactive screen in Dual-Screen mode
  useEffect(() => {
    if (dualMode && !isSelectedSlot) {
      hideHud();
    }
  }, [dualMode, isSelectedSlot, hideHud]);

  // Sync HUD visibility back to App so TV remote keys switch cleanly between TV-zap/Dual-switch mode and Toolbar-nav mode
  useEffect(() => {
    if (dualMode && !isSelectedSlot) return;
    onHudVisibilityChange?.(showHud);
  }, [showHud, dualMode, isSelectedSlot, onHudVisibilityChange]);

  // Respond to external MENU key toggle command from App
  useEffect(() => {
    if (!hudCommand || (dualMode && !isSelectedSlot)) return;
    if (hudCommand.action === 'show') {
      revealHud(6500, true);
    } else if (hudCommand.action === 'hide') {
      hideHud();
    } else {
      if (showHud && (fillScreen || toolbarKeyNav)) hideHud();
      else revealHud(6500, true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hudCommand?.seq]);

  // Auto-focus first item whenever any toolbar dropdown opens
  useEffect(() => {
    if (!sourceMenuOpen && !qualityMenuOpen && !trackMenuOpen) return;
    const t = window.setTimeout(() => {
      const items = Array.from(
        dropdownRef.current?.querySelectorAll<HTMLElement>('[data-hud-menu-item="true"]') ?? []
      );
      const activeItem = items.find((i) => i.dataset.active === 'true') ?? items[0];
      activeItem?.focus();
    }, 30);
    return () => window.clearTimeout(t);
  }, [sourceMenuOpen, qualityMenuOpen, trackMenuOpen]);

  // TV Remote D-Pad navigation (Up / Down / Left / Right / OK / Back) when Bottom Toolbar is visible!
  useEffect(() => {
    if (!showHud || blockToolbarKeys || (dualMode && !isSelectedSlot)) return;

    const onKeyDown = (e: KeyboardEvent) => {
      const active = document.activeElement as HTMLElement | null;
      const inInput = active?.tagName === 'INPUT' || active?.tagName === 'TEXTAREA';
      if (inInput) return;

      // In Desktop layout (sidebar always open), only take over arrows/Enter when toolbar nav was activated via MENU/I or focused inside toolbar
      if (!fillScreen && !toolbarKeyNav) {
        const focusedInToolbar = Boolean(
          active && (toolbarRef.current?.contains(active) || dropdownRef.current?.contains(active))
        );
        if (!focusedInToolbar) return;
      }

      const isDropdownOpen = sourceMenuOpen || qualityMenuOpen || trackMenuOpen;

      if (e.key === 'Escape' || e.key === 'Backspace') {
        e.preventDefault();
        e.stopPropagation();
        if (isDropdownOpen) {
          setSourceMenuOpen(false);
          setQualityMenuOpen(false);
          setTrackMenuOpen(false);
          revealHud(6500, true);
        } else {
          hideHud();
        }
        return;
      }

      if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Enter', ' '].includes(e.key)) {
        // Keep toolbar visible while actively navigating with remote
        revealHud(6500, false);
      }

      // 1. Navigating inside open Source / Quality dropdown popup
      if (isDropdownOpen) {
        const items = Array.from(
          dropdownRef.current?.querySelectorAll<HTMLElement>('[data-hud-menu-item="true"]') ?? []
        );
        if (items.length === 0) return;

        if (e.key === 'ArrowDown' || e.key === 'ArrowRight') {
          e.preventDefault();
          e.stopPropagation();
          const idx = active ? items.indexOf(active) : -1;
          items[(idx + 1 + items.length) % items.length]?.focus();
          return;
        }
        if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') {
          e.preventDefault();
          e.stopPropagation();
          const idx = active ? items.indexOf(active) : 0;
          items[(idx - 1 + items.length) % items.length]?.focus();
          return;
        }
        if (e.key === 'Enter' || e.key === ' ') {
          if (active && items.includes(active)) {
            e.preventDefault();
            e.stopPropagation();
            active.click();
          }
          return;
        }
      }

      // 2. Navigating across all buttons in the unified bottom toolbar (Left/Right/Up/Down + OK)
      const btns = Array.from(
        toolbarRef.current?.querySelectorAll<HTMLElement>('[data-hud-btn="true"]') ?? []
      ).filter((el) => el.offsetParent !== null);
      if (btns.length === 0) return;

      if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
        e.preventDefault();
        e.stopPropagation();
        const idx = active ? btns.indexOf(active) : -1;
        const nextIdx = idx === -1 ? 0 : (idx + 1) % btns.length;
        btns[nextIdx]?.focus();
        return;
      }

      if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
        e.preventDefault();
        e.stopPropagation();
        const idx = active ? btns.indexOf(active) : -1;
        const prevIdx = idx === -1 ? btns.length - 1 : (idx - 1 + btns.length) % btns.length;
        btns[prevIdx]?.focus();
        return;
      }

      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        e.stopPropagation();
        if (active && btns.includes(active)) {
          active.click();
        } else {
          const def = btns.find((b) => b.dataset.hudDefault === 'true') ?? btns[0];
          def?.focus();
          def?.click();
        }
      }
    };

    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [showHud, fillScreen, toolbarKeyNav, blockToolbarKeys, dualMode, isSelectedSlot, sourceMenuOpen, qualityMenuOpen, trackMenuOpen, revealHud, hideHud]);

  // Strictly serialize hls.js / Shaka teardown so a previous effect's async shaka.destroy() can never wipe a newly attached stream
  const cleanupWebEngines = useCallback((resetVideoElement = true): Promise<void> => {
    if (loadTimerRef.current) {
      window.clearTimeout(loadTimerRef.current);
      loadTimerRef.current = null;
    }
    const prevHls = hlsRef.current;
    hlsRef.current = null;
    const prevShaka = shakaRef.current;
    shakaRef.current = null;

    const run = async () => {
      if (prevHls) {
        try {
          prevHls.destroy();
        } catch {}
      }
      if (prevShaka) {
        try {
          await prevShaka.destroy();
        } catch {}
      }
      if (resetVideoElement && videoRef.current) {
        try {
          videoRef.current.pause();
          videoRef.current.removeAttribute('src');
          videoRef.current.load();
        } catch {}
      }
    };

    const next = engineCleanupChainRef.current.then(run, run);
    engineCleanupChainRef.current = next;
    return next;
  }, []);

  const stopNativePlayer = useCallback(async () => {
    if (!nativeActiveRef.current && !nativeEngineRunningRef.current && !useNativeExo) return;
    nativeEngineRunningRef.current = false;
    setNativeActiveState(false);
    await stopNativePlayerShared();
  }, [useNativeExo, setNativeActiveState]);

  const findNextBestUntriedSource = useCallback(
    (ch: Channel, excludeSet: Set<number>): number => {
      let bestIdx = -1;
      let bestScore = -Infinity;
      for (let i = 0; i < ch.sources.length; i++) {
        if (excludeSet.has(i)) continue;
        const score = scoreSourceQuality(ch.sources[i], { preferNonDrmOnInsecureHttp: true });
        if (score > bestScore) {
          bestScore = score;
          bestIdx = i;
        }
      }
      return bestIdx;
    },
    []
  );

  const tryFallbackOrFail = useCallback(
    (reason: string, allowProxyRetry = false) => {
      if (!channel) return;
      if (
        allowProxyRetry &&
        !nativeActiveRef.current &&
        !forceProxy &&
        activeSource &&
        !activeSource.needsProxy &&
        activeSource.type !== 'audio'
      ) {
        setStatusNote('Đang chuyển qua bộ đệm tương thích CORS...');
        setProxyState({ key: streamKey, enabled: true });
        return;
      }

      if (activeSource) {
        markSourceUnhealthy(activeSource);
      }
      triedSourcesRef.current.add(sourceIndex);
      const nextBestIdx = findNextBestUntriedSource(channel, triedSourcesRef.current);

      if (nextBestIdx >= 0) {
        setStatusNote(`Nguồn S${sourceIndex + 1} lỗi — chuyển sang nguồn chất lượng cao tiếp theo (S${nextBestIdx + 1})...`);
        onSelectSource(nextBestIdx);
      } else {
        setStatus('error');
        setErrorMsg(reason || 'Không thể phát kênh này từ các nguồn hiện có.');
        setStatusNote('');
      }
    },
    [channel, sourceIndex, onSelectSource, forceProxy, streamKey, activeSource, findNextBestUntriedSource]
  );

  const tryFallbackOrFailRef = useRef(tryFallbackOrFail);
  tryFallbackOrFailRef.current = tryFallbackOrFail;
  const channelRef = useRef(channel);
  channelRef.current = channel;
  const activeSourceRef = useRef(activeSource);
  activeSourceRef.current = activeSource;
  const isPipOverlayRef = useRef(isPipOverlay);
  isPipOverlayRef.current = isPipOverlay;
  const aspectModeRef = useRef(aspectMode);
  aspectModeRef.current = aspectMode;

  // Resume native playback cleanly if Google TV stopped ExoPlayer while backgrounded via HOME
  useEffect(() => {
    if (!shouldUseNativeExo) return;
    const onAppResumed = () => {
      nativeEngineRunningRef.current = false;
      setNativeActiveState(false);
      setRetryToken((t) => t + 1);
    };
    window.addEventListener('vntv-app-resumed', onAppResumed);
    return () => window.removeEventListener('vntv-app-resumed', onAppResumed);
  }, [shouldUseNativeExo, setNativeActiveState]);

  // Main stream loader (supports Native Media3 ExoPlayer, dynamic Shaka Player, dynamic hls.js, native audio)
  const activeSourceUrl = activeSource?.url ?? '';
  const activeSourceApiBody = activeSource?.apiBody ?? '';
  useEffect(() => {
    if (!channel || !activeSource) return;

    const mySeq = ++playbackSeqRef.current;
    let cancelled = false;
    const abortCtrl = new AbortController();
    let exoStateSub: { remove: () => Promise<void> } | null = null;
    let exoQualSub: { remove: () => Promise<void> } | null = null;
    let exoTracksSub: { remove: () => Promise<void> } | null = null;

    let stallMonitorId: number | null = null;

    const startPlayback = async () => {
      await cleanupWebEngines(true);
      if (!shouldUseNativeExo) {
        if (nativeActiveRef.current || nativeEngineRunningRef.current) {
          await stopNativePlayer();
        } else {
          // Ensure any previous Single-Screen ExoPlayer session has completely released MediaCodec before Dual WebView starts
          await ensureNativePlayerStopped();
        }
      }
      if (cancelled || playbackSeqRef.current !== mySeq) return;

      // In Dual-Screen mode, stagger Slot 2 slightly so both WebView <video> decoders don't race on MediaCodec/EME init
      if (startupDelayMs > 0 && !shouldUseNativeExo) {
        await new Promise<void>((resolve) => {
          const t = window.setTimeout(resolve, startupDelayMs);
          abortCtrl.signal.addEventListener(
            'abort',
            () => {
              window.clearTimeout(t);
              resolve();
            },
            { once: true }
          );
        });
        if (cancelled || playbackSeqRef.current !== mySeq) return;
      }

      const clearWatchdog = () => {
        if (loadTimerRef.current) {
          window.clearTimeout(loadTimerRef.current);
          loadTimerRef.current = null;
        }
      };

      const hasMoreUntriedSources = () => {
        if (!channel) return false;
        const nextTried = new Set(triedSourcesRef.current);
        nextTried.add(sourceIndex);
        return findNextBestUntriedSource(channel, nextTried) >= 0;
      };

      // Always show visible loading UI immediately (never blank black screen!) and arm watchdog BEFORE probing
      setErrorMsg('');
      setStatus(activeSource.type === 'vieon-api' ? 'resolving' : 'loading');
      revealHud(fillScreen ? 4000 : 4500, false);

      loadTimerRef.current = window.setTimeout(() => {
        if (!cancelled) {
          if ((nativeActiveRef.current || nativeEngineRunningRef.current) && !hasMoreUntriedSources()) {
            void stopNativePlayer();
          }
          tryFallbackOrFailRef.current('Hết thời gian kết nối tới máy chủ phát.', !nativeEngineRunningRef.current);
        }
      }, 15000);

      // Auto-select the highest-quality playable source instantaneously (0ms) using pre-ranked/cached scores;
      // probe any unmeasured manifests asynchronously in the background so channel selection NEVER stalls!
      if (
        channel.sources.length > 1 &&
        !isRadio &&
        autoCheckedChannelRef.current !== channel.id &&
        manualSourceChannelRef.current !== channel.id &&
        triedSourcesRef.current.size === 0
      ) {
        autoCheckedChannelRef.current = channel.id;
        const bestIdx = await pickBestSourceIndex(channel, {
          probeMissing: false,
          signal: abortCtrl.signal
        }).catch(() => sourceIndex);
        if (cancelled || playbackSeqRef.current !== mySeq) return;
        // Silently warm up manifest quality cache in background without delaying playback startup
        void pickBestSourceIndex(channel, {
          probeMissing: true,
          signal: abortCtrl.signal
        }).catch(() => {});
        if (bestIdx !== sourceIndex) {
          clearWatchdog();
          onSelectSource(bestIdx);
          return;
        }
      }

      try {
        const resolved = await resolveStreamSource(activeSource, abortCtrl.signal);
        if (cancelled) return;

        // === PATH A: Native AndroidX Media3 ExoPlayer (Hardware 4K/HEVC/ClearKey on Android & Google TV) ===
        if (shouldUseNativeExo) {
          try {
            const avail = await NativePlayer.isAvailable();
            if (avail?.available && !cancelled) {
              nativeEngineRunningRef.current = true;
              // Keep WebView opaque (#090b10 + loading card) until ExoPlayer actually starts rendering frames!
              exoStateSub = await NativePlayer.addListener('playerState', (ev) => {
                if (cancelled) return;
                if (ev.state === 'playing') {
                  clearWatchdog();
                  clearSourceUnhealthy(activeSource);
                  setNativeActiveState(true);
                  setStatus('playing');
                  setIsPlaying(true);
                  setStatusNote('');
                } else if (ev.state === 'paused') {
                  setStatus('paused');
                  setIsPlaying(false);
                } else if (ev.state === 'loading') {
                  setStatus('loading');
                } else if (ev.state === 'error') {
                  clearWatchdog();
                  // Only stop NativePlayer when all sources are exhausted; otherwise let the next source's play() replace it atomically
                  if (!hasMoreUntriedSources()) {
                    void stopNativePlayer();
                  }
                  tryFallbackOrFailRef.current(ev.message || 'Lỗi ExoPlayer native', false);
                }
              });
              exoQualSub = await NativePlayer.addListener('qualitiesChanged', (ev) => {
                if (!cancelled && Array.isArray(ev.qualities)) {
                  setQualities(ev.qualities);
                  const topQ = ev.qualities[0];
                  if (topQ && topQ.height > 0) {
                    recordObservedSourceQuality(activeSource, topQ.height, topQ.bandwidth || 0);
                  }
                }
              });
              exoTracksSub = await NativePlayer.addListener('tracksChanged', (ev) => {
                if (cancelled) return;
                if (Array.isArray(ev.audioTracks)) {
                  setAudioTracks(ev.audioTracks);
                  const selAudio = ev.audioTracks.find((t) => t.selected);
                  if (selAudio) setSelectedAudioId(selAudio.id);
                }
                if (Array.isArray(ev.subtitleTracks)) {
                  setSubtitleTracks(ev.subtitleTracks);
                  const selSub = ev.subtitleTracks.find((t) => t.selected);
                  setSelectedSubtitleId(selSub ? selSub.id : 'off');
                }
              });

              markNativePlayerRunning(true);
              await NativePlayer.play({
                url: resolved.url,
                type: resolved.type,
                clearKeys: resolved.clearKeys,
                headers: resolved.headers,
                volume: externalMuted ? 0 : volume,
                aspectMode: aspectModeRef.current
              });
              return;
            }
          } catch {
            // Fall through gracefully to WebView Shaka/hls.js if native ExoPlayer is unavailable
            await stopNativePlayer();
          }
        }

        const video = videoRef.current;
        if (cancelled || !video) return;

        video.volume = Math.max(0, Math.min(1, volume));
        video.muted = externalMuted ?? isMuted;
        const useProxy = Boolean(resolved.needsProxy || forceProxy);
        setStatus('loading');

        const attemptAutoPlay = async () => {
          try {
            await video.play();
            if (isRadio || video.readyState >= 3) {
              setStatus('playing');
              setIsPlaying(true);
              setStatusNote('');
              clearWatchdog();
            }
          } catch (err) {
            const domErr = err as DOMException;
            if (domErr?.name === 'NotAllowedError') {
              video.muted = true;
              setIsMuted(true);
              try {
                await video.play();
                if (isRadio || video.readyState >= 3) {
                  setStatus('playing');
                  setIsPlaying(true);
                  clearWatchdog();
                }
                if (!externalMuted) {
                  setStatusNote('Đang phát tắt tiếng — chạm hoặc bấm phím Tới (→) để bật âm thanh');
                }
              } catch {
                setStatus('paused');
                clearWatchdog();
              }
            }
          }
        };

        // Lightweight live-stream stall monitor (recovers 50fps / Dual-Screen PTS gaps that freeze <video> silently)
        if (!isRadio) {
          let lastTime = -1;
          let frozenTicks = 0;
          stallMonitorId = window.setInterval(() => {
            if (cancelled || !video || video.paused) return;
            const cur = video.currentTime;
            if (cur > 0 && cur === lastTime) {
              frozenTicks += 1;
              if (frozenTicks >= 2 && video.buffered.length > 0) {
                frozenTicks = 0;
                const hlsInst = hlsRef.current;
                const bufEnd = video.buffered.end(video.buffered.length - 1);
                const targetTime =
                  hlsInst && typeof hlsInst.liveSyncPosition === 'number' && hlsInst.liveSyncPosition > cur
                    ? hlsInst.liveSyncPosition
                    : Math.max(cur + 0.35, bufEnd - 0.6);
                try {
                  if (Number.isFinite(targetTime) && targetTime > cur) {
                    video.currentTime = targetTime;
                  }
                } catch {}
                // Step down 1 level in dual mode if high-fps decode is struggling
                if (dualMode && hlsInst && hlsInst.currentLevel > 0) {
                  hlsInst.nextLevel = hlsInst.currentLevel - 1;
                }
              }
            } else {
              lastTime = cur;
              frozenTicks = 0;
            }
          }, 4000);
        }

        // === PATH B: Dynamic Shaka Player for DASH + ClearKey DRM ===
        if (resolved.type === 'dash' || resolved.clearKeys) {
          if (resolved.clearKeys && !window.isSecureContext) {
            clearWatchdog();
            tryFallbackOrFailRef.current(
              'Kênh mã hóa ClearKey DRM cần mở qua http://localhost, HTTPS hoặc ứng dụng APK Android/TV.',
              false
            );
            return;
          }

          const shakaMod = await import('shaka-player');
          const shaka = shakaMod.default;
          if (cancelled) return;

          shaka.polyfill.installAll();
          if (!shaka.Player.isBrowserSupported()) {
            throw new Error('Trình duyệt không hỗ trợ phát DASH/DRM');
          }

          const player = new shaka.Player();
          await player.attach(video);
          if (cancelled) {
            await player.destroy();
            return;
          }
          shakaRef.current = player;

          const cfg: Record<string, unknown> = {
            abr: {
              enabled: true,
              defaultBandwidthEstimate: dualMode ? 5_000_000 : 25_000_000,
              bandwidthUpgradeTarget: 0.85,
              bandwidthDowngradeTarget: 0.95,
              switchInterval: dualMode ? 4 : 2,
              restrictToElementSize: dualMode
            },
            streaming: {
              bufferingGoal: dualMode ? 8 : 12,
              rebufferingGoal: dualMode ? 1.5 : 2,
              bufferBehind: dualMode ? 6 : 20,
              stallEnabled: true,
              stallThreshold: 1.5,
              stallSkip: 0.25,
              retryParameters: { maxAttempts: 2, baseDelay: 500, backoffFactor: 1.5, timeout: 8000 }
            },
            manifest: {
              retryParameters: { maxAttempts: 2, baseDelay: 500, backoffFactor: 1.5, timeout: 8000 }
            }
          };

          if (resolved.clearKeys) {
            cfg.drm = {
              clearKeys: resolved.clearKeys,
              preferredKeySystems: ['org.w3.clearkey']
            };
          }
          player.configure(cfg);

          if (useProxy) {
            const netEngine = player.getNetworkingEngine();
            netEngine?.registerRequestFilter((_type, request) => {
              request.uris = request.uris.map((u) => buildProxyUrl(u, resolved.headers));
            });
          }

          player.addEventListener('error', (evt: unknown) => {
            const detail = (evt as { detail?: { code?: number; category?: number } })?.detail;
            if (!cancelled) {
              clearWatchdog();
              const isNetErr = detail?.category === 1;
              tryFallbackOrFailRef.current(`Lỗi phát DASH/DRM (mã ${detail?.code ?? '?'})`, isNetErr);
            }
          });

          await player.load(resolved.url);
          if (!cancelled) {
            clearSourceUnhealthy(activeSource);
            // Collect unique video heights keeping the highest-bitrate variant per height
            const tracks = player.getVariantTracks();
            const byHeight = new Map<number, VideoQualityLevel>();
            let topTrack: (typeof tracks)[number] | null = null;
            for (const tr of tracks) {
              const h = tr.height || 0;
              const bw = tr.bandwidth || 0;
              if (
                !topTrack ||
                h > (topTrack.height || 0) ||
                (h === (topTrack.height || 0) && bw > (topTrack.bandwidth || 0))
              ) {
                topTrack = tr;
              }
              if (h > 0) {
                const prev = byHeight.get(h);
                if (!prev || bw > (prev.bandwidth || 0)) {
                  byHeight.set(h, {
                    id: String(h),
                    label: h >= 2160 ? '4K' : `${h}p`,
                    height: h,
                    bandwidth: bw
                  });
                }
              }
            }
            const sorted = Array.from(byHeight.values()).sort((a, b) => b.height - a.height);
            setQualities(sorted);

            // Collect bilingual audio & subtitle tracks from Shaka Player
            try {
              const langMap = new Map<string, AudioTrackOption>();
              for (const tr of tracks) {
                const lang = (tr.language || '').trim();
                if (!lang || lang === 'und') continue;
                if (!langMap.has(lang)) {
                  langMap.set(lang, {
                    id: lang,
                    label: formatLangLabel(lang, tr.label || undefined, lang.toUpperCase()),
                    language: lang,
                    selected: Boolean(tr.active)
                  });
                } else if (tr.active) {
                  langMap.get(lang)!.selected = true;
                }
              }
              const shakaAudio = Array.from(langMap.values());
              setAudioTracks(shakaAudio);
              const activeAud = shakaAudio.find((t) => t.selected);
              if (activeAud) setSelectedAudioId(activeAud.id);

              const shakaTexts = player.getTextTracks().map((tt, idx) => ({
                id: String(tt.id ?? idx),
                label: formatLangLabel(tt.language, tt.label || undefined, `Phụ đề #${idx + 1}`),
                language: tt.language,
                selected: Boolean(tt.active && player.isTextTrackVisible())
              }));
              setSubtitleTracks(shakaTexts);
              const activeSub = shakaTexts.find((t) => t.selected);
              setSelectedSubtitleId(activeSub ? activeSub.id : 'off');
            } catch {}

            if (topTrack && (topTrack.height || 0) > 0) {
              recordObservedSourceQuality(activeSource, topTrack.height || 0, topTrack.bandwidth || 0);
              if (dualMode) {
                // In Dual-Screen mode, prefer <= 720p (or <= 35fps) if available so two concurrent 50fps streams never choke MediaCodec!
                const dualCapHeight = isPipOverlayRef.current ? 540 : 720;
                const dualSafeTracks = tracks
                  .filter(
                    (tr) =>
                      (tr.height || 0) > 0 &&
                      ((tr.height || 0) <= dualCapHeight || ((tr.frameRate || 0) > 0 && (tr.frameRate || 0) <= 35 && (tr.height || 0) <= 1080))
                  )
                  .sort((a, b) => (b.height || 0) - (a.height || 0) || (b.bandwidth || 0) - (a.bandwidth || 0));
                if (dualSafeTracks.length > 0) {
                  const capH = Math.max(...dualSafeTracks.map((t) => t.height || 0));
                  player.configure({ abr: { restrictions: { maxHeight: capH } } });
                  try {
                    player.selectVariantTrack(dualSafeTracks[0], false);
                  } catch {}
                }
              } else {
                // Single-screen: start immediately on the highest resolution/bitrate variant while keeping ABR enabled
                try {
                  player.selectVariantTrack(topTrack, false);
                } catch {}
              }
            }
            await attemptAutoPlay();
          }
          return;
        }

        // === PATH C: Dynamic hls.js for HLS streams ===
        if (resolved.type === 'hls') {
          const hlsMod = await import('hls.js');
          const Hls = hlsMod.default;
          if (cancelled) return;

          if (Hls.isSupported()) {
            const BaseLoader = Hls.DefaultConfig.loader;
            const ProxiedLoader = class extends BaseLoader {
              load(
                context: Parameters<InstanceType<typeof BaseLoader>['load']>[0],
                config: Parameters<InstanceType<typeof BaseLoader>['load']>[1],
                callbacks: Parameters<InstanceType<typeof BaseLoader>['load']>[2]
              ) {
                const origUrl = context.url;
                if (origUrl && (origUrl.startsWith('http://') || origUrl.startsWith('https://'))) {
                  context.url = buildProxyUrl(origUrl, resolved.headers);
                }
                const origOnSuccess = callbacks.onSuccess;
                const wrappedCallbacks = {
                  ...callbacks,
                  onSuccess: (
                    response: Parameters<typeof origOnSuccess>[0],
                    stats: Parameters<typeof origOnSuccess>[1],
                    ctx: Parameters<typeof origOnSuccess>[2],
                    networkDetails: Parameters<typeof origOnSuccess>[3]
                  ) => {
                    try {
                      const xhr = networkDetails as XMLHttpRequest | undefined;
                      const finalUrl = xhr?.getResponseHeader?.('X-Final-Url');
                      if (finalUrl) {
                        response.url = finalUrl;
                      } else if (origUrl && typeof response.url === 'string' && response.url.includes('/__proxy?')) {
                        response.url = origUrl;
                      }
                    } catch {}
                    origOnSuccess(response, stats, ctx, networkDetails);
                  }
                };
                super.load(context, config, wrappedCallbacks);
              }
            };

            const hls = new Hls({
              enableWorker: true,
              lowLatencyMode: false,
              capLevelToPlayerSize: dualMode,
              abrEwmaDefaultEstimate: dualMode ? 5_000_000 : 25_000_000,
              abrBandWidthFactor: 0.95,
              abrBandWidthUpFactor: 0.85,
              backBufferLength: dualMode ? 6 : 20,
              maxBufferLength: dualMode ? 10 : 20,
              maxMaxBufferLength: dualMode ? 18 : 36,
              maxBufferHole: 1.5,
              nudgeOffset: 0.25,
              nudgeMaxRetry: 10,
              highBufferWatchdogPeriod: 2,
              liveSyncDurationCount: dualMode ? 2 : 3,
              liveMaxLatencyDurationCount: dualMode ? 6 : 10,
              manifestLoadingTimeOut: 12000,
              manifestLoadingMaxRetry: 2,
              levelLoadingTimeOut: 12000,
              levelLoadingMaxRetry: 2,
              fragLoadingTimeOut: 18000,
              fragLoadingMaxRetry: 3,
              ...(useProxy ? { loader: ProxiedLoader } : {})
            });
            hlsRef.current = hls;

            let mediaRecoveryAttempts = 0;
            let bufferStallCount = 0;

            hls.on(Hls.Events.MANIFEST_PARSED, (_evt, data) => {
              if (cancelled) return;
              clearSourceUnhealthy(activeSource);
              const byHeight = new Map<number, VideoQualityLevel>();
              let bestIdx = -1;
              let bestHeight = 0;
              let bestBitrate = 0;

              // In Dual-Screen mode, pick a decode-safe smooth level (<=720p or <=35fps) when multiple variants exist
              // so two concurrent 50fps streams never exhaust WebView MediaCodec/MSE SourceBuffer on Tablets/Phones/TVs!
              const dualCapHeight = isPipOverlayRef.current ? 540 : 720;
              let dualBestIdx = -1;
              let dualBestHeight = 0;
              let dualBestBitrate = 0;

              data.levels.forEach((lvl, idx) => {
                const h = lvl.height || 0;
                const bw = lvl.bitrate || 0;
                const fps = lvl.frameRate || 0;
                const isHevc = /hvc1|hev1/i.test(lvl.videoCodec || lvl.codecSet || '');
                if (h > bestHeight || (h === bestHeight && bw > bestBitrate)) {
                  bestHeight = h;
                  bestBitrate = bw;
                  bestIdx = idx;
                }
                if (dualMode && !isHevc) {
                  const isDualSafe =
                    (h > 0 && h <= dualCapHeight) ||
                    (h <= 1080 && fps > 0 && fps <= 35 && bw <= 4_800_000);
                  if (isDualSafe && (h > dualBestHeight || (h === dualBestHeight && bw > dualBestBitrate))) {
                    dualBestHeight = h;
                    dualBestBitrate = bw;
                    dualBestIdx = idx;
                  }
                }
                if (h > 0) {
                  const prev = byHeight.get(h);
                  if (!prev || bw > (prev.bandwidth || 0)) {
                    byHeight.set(h, {
                      id: String(idx),
                      label: h >= 2160 ? '4K' : `${h}p`,
                      height: h,
                      bandwidth: bw
                    });
                  }
                }
              });

              setQualities(Array.from(byHeight.values()).sort((a, b) => b.height - a.height));
              if (bestHeight > 0) {
                recordObservedSourceQuality(activeSource, bestHeight, bestBitrate);
              }
              if (dualMode && dualBestIdx >= 0 && data.levels.length > 1) {
                hls.autoLevelCapping = dualBestIdx;
                hls.startLevel = dualBestIdx;
                hls.nextLevel = dualBestIdx;
              } else if (bestIdx >= 0) {
                hls.startLevel = bestIdx;
                hls.nextLevel = bestIdx;
              }

              // Sync HLS multi-audio and subtitle tracks if present
              const syncHlsTracks = () => {
                if (cancelled) return;
                if (Array.isArray(hls.audioTracks) && hls.audioTracks.length > 0) {
                  setAudioTracks(
                    hls.audioTracks.map((t, idx) => ({
                      id: String(idx),
                      label: formatLangLabel(t.lang, t.name, `Âm thanh #${idx + 1}`),
                      language: t.lang,
                      selected: idx === hls.audioTrack
                    }))
                  );
                  if (hls.audioTrack >= 0) setSelectedAudioId(String(hls.audioTrack));
                }
                if (Array.isArray(hls.subtitleTracks) && hls.subtitleTracks.length > 0) {
                  setSubtitleTracks(
                    hls.subtitleTracks.map((t, idx) => ({
                      id: String(idx),
                      label: formatLangLabel(t.lang, t.name, `Phụ đề #${idx + 1}`),
                      language: t.lang,
                      selected: idx === hls.subtitleTrack
                    }))
                  );
                  setSelectedSubtitleId(hls.subtitleTrack >= 0 ? String(hls.subtitleTrack) : 'off');
                }
              };
              syncHlsTracks();
              hls.on(Hls.Events.AUDIO_TRACKS_UPDATED, syncHlsTracks);
              hls.on(Hls.Events.SUBTITLE_TRACKS_UPDATED, syncHlsTracks);

              void attemptAutoPlay();
            });

            hls.on(Hls.Events.FRAG_BUFFERED, () => {
              if (cancelled) return;
              bufferStallCount = 0;
              if (video.paused && video.readyState >= 2) {
                void attemptAutoPlay();
              }
            });

            hls.on(Hls.Events.ERROR, (_event, data) => {
              if (cancelled) return;

              // Actively recover NON-FATAL 50fps / Dual-Screen MSE stalls & codec mismatches instead of hanging silently!
              if (!data.fatal) {
                if (data.details === Hls.ErrorDetails.BUFFER_FULL_ERROR) {
                  if (hls.currentLevel > 0) {
                    hls.nextLevel = hls.currentLevel - 1;
                    if (dualMode) hls.autoLevelCapping = hls.currentLevel - 1;
                  }
                  return;
                }
                if (
                  data.details === Hls.ErrorDetails.BUFFER_STALLED_ERROR ||
                  data.details === Hls.ErrorDetails.BUFFER_NUDGE_ON_STALL
                ) {
                  bufferStallCount += 1;
                  if (bufferStallCount >= 2) {
                    // Jump cleanly over 50fps live PTS gap
                    if (video.buffered.length > 0) {
                      const bufEnd = video.buffered.end(video.buffered.length - 1);
                      const jumpTo =
                        typeof hls.liveSyncPosition === 'number' && hls.liveSyncPosition > video.currentTime
                          ? hls.liveSyncPosition
                          : Math.max(video.currentTime + 0.3, bufEnd - 0.5);
                      try {
                        if (Number.isFinite(jumpTo) && jumpTo > video.currentTime) {
                          video.currentTime = jumpTo;
                        }
                      } catch {}
                    }
                    if (hls.currentLevel > 0) {
                      hls.nextLevel = hls.currentLevel - 1;
                      if (dualMode) hls.autoLevelCapping = hls.currentLevel - 1;
                    }
                  }
                  if (bufferStallCount >= 5 && mediaRecoveryAttempts < 2) {
                    bufferStallCount = 0;
                    mediaRecoveryAttempts += 1;
                    hls.recoverMediaError();
                  }
                  return;
                }
                if (
                  data.details === Hls.ErrorDetails.BUFFER_ADD_CODEC_ERROR ||
                  data.details === Hls.ErrorDetails.BUFFER_INCOMPATIBLE_CODECS_ERROR
                ) {
                  // Try stepping to an AVC level if a 50fps HEVC track failed in MSE
                  const avcIdx = hls.levels.findIndex((l) => /avc1/i.test(l.videoCodec || l.codecSet || ''));
                  if (avcIdx >= 0 && avcIdx !== hls.currentLevel) {
                    hls.currentLevel = avcIdx;
                    hls.autoLevelCapping = avcIdx;
                    return;
                  }
                  clearWatchdog();
                  tryFallbackOrFailRef.current(`Codec không tương thích trên trình phát web (${data.details})`, false);
                }
                return;
              }

              if (data.type === Hls.ErrorTypes.MEDIA_ERROR && mediaRecoveryAttempts < 2) {
                mediaRecoveryAttempts += 1;
                hls.recoverMediaError();
              } else {
                clearWatchdog();
                const isNet = data.type === Hls.ErrorTypes.NETWORK_ERROR;
                tryFallbackOrFailRef.current(`Nguồn HLS lỗi (${data.details})`, isNet);
              }
            });

            hls.loadSource(resolved.url);
            hls.attachMedia(video);
            return;
          }

          if (video.canPlayType('application/vnd.apple.mpegurl')) {
            video.src = useProxy ? buildProxyUrl(resolved.url, resolved.headers) : resolved.url;
            video.onloadedmetadata = () => {
              if (!cancelled) void attemptAutoPlay();
            };
            video.onerror = () => {
              if (!cancelled) {
                clearWatchdog();
                tryFallbackOrFailRef.current('Không thể phát nguồn HLS gốc.', true);
              }
            };
            return;
          }
        }

        // === PATH D: Direct audio / stream fallback ===
        video.src = resolved.url;
        video.oncanplay = () => {
          if (!cancelled) void attemptAutoPlay();
        };
        video.onerror = () => {
          if (!cancelled) {
            clearWatchdog();
            tryFallbackOrFailRef.current('Không thể phát luồng trực tiếp.', false);
          }
        };
      } catch (err) {
        if (!cancelled) {
          if (nativeActiveRef.current || nativeEngineRunningRef.current) {
            await stopNativePlayer();
          }
          const msg = err instanceof Error ? err.message : 'Lỗi kết nối luồng phát';
          tryFallbackOrFailRef.current(msg, true);
        }
      }
    };

    void startPlayback();

    return () => {
      cancelled = true;
      abortCtrl.abort();
      if (stallMonitorId !== null) {
        window.clearInterval(stallMonitorId);
        stallMonitorId = null;
      }
      void exoStateSub?.remove();
      void exoQualSub?.remove();
      void exoTracksSub?.remove();
      // Tear down engines synchronously via serialized chain; only reset <video> here if unmounting (not superseded)
      const isSuperseding = playbackSeqRef.current !== mySeq;
      void cleanupWebEngines(!isSuperseding);
      // Only stop Native ExoPlayer if this effect is unmounting / not immediately superseded by a newer playback effect
      queueMicrotask(() => {
        if (playbackSeqRef.current === mySeq && (nativeActiveRef.current || nativeEngineRunningRef.current)) {
          void stopNativePlayer();
        }
      });
    };
  }, [
    channel?.id,
    sourceIndex,
    activeSourceUrl,
    activeSourceApiBody,
    retryToken,
    forceProxy,
    shouldUseNativeExo,
    cleanupWebEngines,
    stopNativePlayer,
    setNativeActiveState,
    revealHud,
    findNextBestUntriedSource,
    onSelectSource,
    isRadio,
    dualMode,
    startupDelayMs
  ]);

  // Apply manual quality selection (#8)
  const applyQuality = useCallback(
    (qId: string, height: number) => {
      setSelectedQuality(qId);
      setQualityMenuOpen(false);
      revealHud();

      if (nativeActive) {
        void NativePlayer.setQuality({ height: qId === 'auto' ? 0 : height }).catch(() => {});
        return;
      }

      if (hlsRef.current) {
        hlsRef.current.autoLevelCapping = -1;
        hlsRef.current.currentLevel = qId === 'auto' ? -1 : Number(qId);
        return;
      }

      if (shakaRef.current) {
        if (qId === 'auto') {
          shakaRef.current.configure({
            abr: {
              enabled: true,
              defaultBandwidthEstimate: dualMode ? 5_000_000 : 25_000_000,
              restrictToElementSize: dualMode,
              restrictions: { maxHeight: Infinity }
            }
          });
        } else {
          shakaRef.current.configure({ abr: { enabled: false, restrictions: { maxHeight: Infinity } } });
          const matches = shakaRef.current
            .getVariantTracks()
            .filter((t) => t.height === height)
            .sort((a, b) => (b.bandwidth || 0) - (a.bandwidth || 0));
          if (matches[0]) shakaRef.current.selectVariantTrack(matches[0], true);
        }
      }
    },
    [nativeActive, revealHud, dualMode]
  );

  const applyAudioTrack = useCallback(
    (trackId: string) => {
      setSelectedAudioId(trackId);
      setTrackMenuOpen(false);
      revealHud();

      if (nativeActive) {
        void NativePlayer.setAudioTrack({ id: trackId }).catch(() => {});
        return;
      }
      if (hlsRef.current) {
        const idx = Number(trackId);
        if (!Number.isNaN(idx)) hlsRef.current.audioTrack = idx;
        return;
      }
      if (shakaRef.current) {
        shakaRef.current.selectAudioLanguage(trackId);
      }
    },
    [nativeActive, revealHud]
  );

  const applySubtitleTrack = useCallback(
    (trackId: string) => {
      setSelectedSubtitleId(trackId);
      setTrackMenuOpen(false);
      revealHud();

      if (nativeActive) {
        void NativePlayer.setSubtitleTrack({ id: trackId }).catch(() => {});
        return;
      }
      if (hlsRef.current) {
        hlsRef.current.subtitleTrack = trackId === 'off' ? -1 : Number(trackId);
        return;
      }
      if (shakaRef.current) {
        if (trackId === 'off') {
          shakaRef.current.setTextTrackVisibility(false);
        } else {
          const match = shakaRef.current.getTextTracks().find((t) => String(t.id) === trackId);
          if (match) {
            shakaRef.current.selectTextTrack(match);
            shakaRef.current.setTextTrackVisibility(true);
          }
        }
      }
    },
    [nativeActive, revealHud]
  );

  // Sync browser fullscreen state
  useEffect(() => {
    const onFsChange = () => {
      setIsBrowserFullscreen(document.fullscreenElement === containerRef.current);
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  const togglePlay = useCallback(() => {
    if (nativeActive) {
      const nextPaused = isPlaying;
      void NativePlayer.setPaused({ paused: nextPaused }).catch(() => {});
      setIsPlaying(!nextPaused);
      setStatus(nextPaused ? 'paused' : 'playing');
      revealHud();
      return;
    }
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) {
      void video.play();
      setIsPlaying(true);
      setStatus('playing');
    } else {
      video.pause();
      setIsPlaying(false);
      setStatus('paused');
    }
    revealHud();
  }, [revealHud, nativeActive, isPlaying]);

  const toggleMute = useCallback(() => {
    if (nativeActive) {
      const nextMuted = !isMuted;
      setIsMuted(nextMuted);
      void NativePlayer.setVolume({ volume: nextMuted ? 0 : Math.max(0.2, volume) }).catch(() => {});
      revealHud();
      return;
    }
    const video = videoRef.current;
    if (!video) return;
    if (onAudioFocus && (externalMuted || video.muted)) {
      onAudioFocus();
      video.muted = false;
      setIsMuted(false);
      if (volume === 0) onVolumeChange(0.8);
      if (statusNote.includes('tắt tiếng')) setStatusNote('');
      revealHud();
      return;
    }
    const nextMuted = !video.muted;
    video.muted = nextMuted;
    setIsMuted(nextMuted);
    if (!nextMuted && volume === 0) onVolumeChange(0.8);
    if (!nextMuted && statusNote.includes('tắt tiếng')) setStatusNote('');
    revealHud();
  }, [revealHud, statusNote, onAudioFocus, externalMuted, volume, onVolumeChange, nativeActive, isMuted]);

  const handleVolumeSlider = (val: number) => {
    onVolumeChange(val);
    if (nativeActive) {
      void NativePlayer.setVolume({ volume: val }).catch(() => {});
      setIsMuted(val === 0);
      return;
    }
    if (videoRef.current) {
      videoRef.current.volume = val;
      videoRef.current.muted = val === 0;
    }
    setIsMuted(val === 0);
    if (val > 0 && onAudioFocus) onAudioFocus();
  };

  const toggleFullscreen = useCallback(async () => {
    const el = containerRef.current;
    if (!el) return;
    try {
      if (document.fullscreenElement === el) {
        await document.exitFullscreen();
      } else {
        await el.requestFullscreen();
      }
    } catch {}
    revealHud();
  }, [revealHud]);

  const canUseAndroidSystemPip =
    typeof window !== 'undefined' && Boolean(window.VNTVNative?.isSystemPipSupported?.());

  const togglePip = useCallback(async () => {
    if (typeof window !== 'undefined' && window.VNTVNative?.isSystemPipSupported?.()) {
      hideHud();
      window.VNTVNative.enterSystemPip?.();
      return;
    }
    const video = videoRef.current;
    if (!video || !document.pictureInPictureEnabled) return;
    try {
      if (document.pictureInPictureElement) {
        await document.exitPictureInPicture();
      } else {
        await video.requestPictureInPicture();
      }
    } catch {}
  }, [hideHud]);

  // Global F / M / MediaPlayPause shortcuts
  useEffect(() => {
    if (dualMode && !isSelectedSlot) return;
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      if (e.key === 'f' || e.key === 'F') {
        e.preventDefault();
        void toggleFullscreen();
      } else if (e.key === 'm' || e.key === 'M') {
        e.preventDefault();
        toggleMute();
      } else if (e.key === 'MediaPlayPause' || e.key === 'MediaPlay' || e.key === 'MediaPause') {
        e.preventDefault();
        togglePlay();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [dualMode, isSelectedSlot, toggleFullscreen, toggleMute, togglePlay]);

  // Ensure toolbar/error controls are immediately navigable via Google TV remote when an error occurs
  useEffect(() => {
    if (status === 'error' && (!dualMode || isSelectedSlot)) {
      revealHud(15000, true);
    }
  }, [status, dualMode, isSelectedSlot, revealHud]);

  const activeQualityLabel =
    selectedQuality === 'auto'
      ? 'Auto'
      : qualities.find((q) => q.id === selectedQuality)?.label || 'Auto';

  return (
    <div
      ref={containerRef}
      onMouseMove={() => revealHud(4500, false)}
      onTouchStart={() => revealHud(4500, false)}
      onClick={() => {
        revealHud(4500, false);
        onSelectSlot?.();
      }}
      className={`relative w-full overflow-hidden select-none group transition-all ${
        nativeActive ? 'bg-transparent' : 'bg-black'
      } ${
        isBrowserFullscreen || fillScreen
          ? compact || dualMode
            ? `h-full ${isPipOverlay ? 'rounded-2xl shadow-2xl shadow-black/90' : 'rounded-none'} border-2 ${
                isSelectedSlot ? 'border-rose-500 ring-2 ring-inset ring-rose-500/40' : 'border-white/15 cursor-pointer'
              }`
            : 'h-full rounded-none border-0'
          : `aspect-video rounded-2xl border-2 shadow-2xl shadow-black/70 ${
              (compact || dualMode) && isSelectedSlot
                ? 'border-rose-500 ring-2 ring-rose-500/35'
                : compact || dualMode
                  ? 'border-white/10 hover:border-white/25 cursor-pointer'
                  : 'border-white/10'
            }`
      }`}
    >
      {/* HTML5 video element (hidden with display:none when Native ExoPlayer renders behind WebView) */}
      <video
        ref={videoRef}
        playsInline
        autoPlay
        poster={TRANSPARENT_POSTER}
        onPlaying={() => {
          if (loadTimerRef.current) {
            window.clearTimeout(loadTimerRef.current);
            loadTimerRef.current = null;
          }
          setIsPlaying(true);
          setStatus('playing');
          setStatusNote('');
        }}
        onPause={() => setIsPlaying(false)}
        onDoubleClick={toggleFullscreen}
        className={`${
          aspectMode === 'fill'
            ? 'w-full h-full object-cover'
            : aspectMode === '16:9'
              ? 'w-full h-full object-fill'
              : aspectMode === '4:3'
                ? 'h-full aspect-[4/3] max-w-full mx-auto object-fill'
                : 'w-full h-full object-contain'
        } ${
          nativeActive
            ? 'hidden pointer-events-none'
            : isRadio
              ? 'opacity-0 pointer-events-none'
              : 'bg-black opacity-100'
        }`}
      />

      {/* Radio Ambient Visualizer Backdrop */}
      {isRadio && channel && (
        <div className="absolute inset-0 flex flex-col items-center justify-center bg-gradient-to-br from-[#16121f] via-[#0e1018] to-[#1a1312] p-4 text-center">
          <div className="relative mb-3">
            <div className="absolute -inset-4 rounded-full bg-amber-500/20 blur-2xl animate-pulse" />
            <div className={`relative ${compact ? 'w-14 h-14 p-2' : 'w-24 h-24 p-3'} rounded-2xl bg-white/95 shadow-2xl flex items-center justify-center`}>
              {channel.logo ? (
                <img
                  src={channel.logo}
                  alt={channel.title}
                  referrerPolicy="no-referrer"
                  className="w-full h-full object-contain"
                />
              ) : (
                <Radio className="w-10 h-10 text-amber-600" />
              )}
            </div>
          </div>
          <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-amber-500/15 border border-amber-400/30 text-amber-300 text-[11px] font-semibold mb-1">
            <Radio className="w-3 h-3" /> ĐÀI PHÁT THANH
          </span>
          <h2 className={`${compact ? 'text-base' : 'text-xl sm:text-2xl'} font-bold text-white`}>{channel.title}</h2>
          {status === 'playing' && (
            <div className="flex items-end gap-1.5 h-6 mt-3">
              <span className="w-1.5 h-full bg-amber-400 rounded-full eq-bar-1" />
              <span className="w-1.5 h-full bg-rose-400 rounded-full eq-bar-2" />
              <span className="w-1.5 h-full bg-amber-300 rounded-full eq-bar-3" />
              <span className="w-1.5 h-full bg-rose-500 rounded-full eq-bar-1" />
              <span className="w-1.5 h-full bg-amber-400 rounded-full eq-bar-2" />
            </div>
          )}
        </div>
      )}

      {/* Loading / Resolving Overlay */}
      {(status === 'loading' || status === 'resolving') && (
        <div className="absolute inset-0 flex flex-col items-center justify-center bg-[#090b10]/85 z-10 pointer-events-none px-4 text-center">
          <Loader2 className={`${compact ? 'w-8 h-8' : 'w-11 h-11'} text-rose-500 animate-spin mb-2`} />
          <p className={`${compact ? 'text-xs' : 'text-sm'} font-medium text-white`}>
            {status === 'resolving' ? 'Đang lấy luồng trực tiếp...' : `Đang tải ${channel?.title}...`}
          </p>
          {activeSource && (
            <p className="text-[11px] text-slate-400 mt-0.5">
              {activeSource.label}
              {formatSourceQualityTag(activeSource) ? ` · ${formatSourceQualityTag(activeSource)}` : ''}
            </p>
          )}
          {fillScreen && !compact && (
            <p className="text-[11px] text-slate-400/90 mt-2.5">
              OK: Danh sách kênh · ↑↓: Chuyển kênh · Quay lại 2 lần / Exit: Thoát
            </p>
          )}
          {statusNote && (
            <p className="text-[11px] text-amber-300 mt-2 px-3 py-1 rounded-full bg-amber-500/15 border border-amber-500/25">
              {statusNote}
            </p>
          )}
        </div>
      )}

      {/* Error Overlay */}
      {status === 'error' && (
        <div className="absolute inset-0 flex flex-col items-center justify-center bg-[#0c0e14]/92 backdrop-blur-sm z-20 p-4 text-center">
          <div className="w-11 h-11 rounded-2xl bg-rose-500/15 border border-rose-500/30 flex items-center justify-center text-rose-400 mb-2">
            <AlertCircle className="w-6 h-6" />
          </div>
          <h3 className="text-sm sm:text-base font-bold text-white mb-1">Không thể kết nối nguồn phát</h3>
          <p className="text-xs text-slate-400 max-w-md mb-2">{errorMsg}</p>
          {reconnectCountdown !== null && (
            <p className="text-xs text-amber-300 font-medium mb-3">
              Đang tự kết nối lại sau {reconnectCountdown}s...
            </p>
          )}
          <div className="flex flex-wrap items-center justify-center gap-2">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                triedSourcesRef.current = new Set();
                if (activeSource) clearSourceUnhealthy(activeSource);
                setProxyState({ key: streamKey, enabled: false });
                setRetryToken((t) => t + 1);
              }}
              className="tv-focus inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs sm:text-sm font-semibold transition-colors cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" /> Thử lại
            </button>
            {channel && channel.sources.length > 1 && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  manualSourceChannelRef.current = channel.id;
                  triedSourcesRef.current = new Set();
                  onSelectSource((sourceIndex + 1) % channel.sources.length);
                }}
                className="tv-focus inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white/10 hover:bg-white/20 text-white text-xs sm:text-sm font-medium transition-colors cursor-pointer"
              >
                Nguồn khác
              </button>
            )}
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onNextChannel();
              }}
              className="tv-focus inline-flex items-center gap-1 px-3.5 py-2 rounded-xl bg-white/10 hover:bg-white/20 text-slate-200 text-xs sm:text-sm font-medium transition-colors cursor-pointer"
            >
              Kênh kế <ChevronRight className="w-3.5 h-3.5" />
            </button>
            {onOpenChannelList && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenChannelList();
                }}
                className="tv-focus inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white/10 hover:bg-white/20 text-white text-xs sm:text-sm font-medium cursor-pointer"
              >
                <ListVideo className="w-4 h-4" /> Danh sách kênh
              </button>
            )}
          </div>
        </div>
      )}

      {/* Subtle status banner */}
      {status === 'playing' && statusNote && !compact && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            toggleMute();
          }}
          className="absolute top-16 left-1/2 -translate-x-1/2 z-20 px-4 py-2 rounded-full bg-black/75 border border-amber-400/40 text-amber-200 text-xs font-medium backdrop-blur-md hover:bg-black/90 cursor-pointer"
        >
          {statusNote}
        </button>
      )}

      {/* Unified Bottom Glassmorphism Cinema HUD (Hidden cleanly when shrunk into Android System PiP) */}
      {channel && !inSystemPip && (
        <div
          className={`absolute inset-0 z-30 flex flex-col justify-end transition-opacity duration-300 pointer-events-none ${
            showHud || !isPlaying || status === 'error' ? 'opacity-100' : 'opacity-0'
          }`}
        >
          <div
            className={`bg-gradient-to-t from-black/80 via-black/30 to-transparent ${
              isPipOverlay
                ? 'p-1.5 pt-3'
                : compact
                  ? 'p-2 pt-6'
                  : fillScreen
                    ? 'px-3 pb-3 pt-12 sm:px-6 sm:pb-5'
                    : 'px-3 pb-3 pt-10 sm:px-4 sm:pb-4'
            } ${showHud || !isPlaying || status === 'error' ? 'pointer-events-auto' : 'pointer-events-none'}`}
          >
            {/* ONE Unified Dark Glass Dock matching the Left Channel List panel (#0a0d14/94) */}
            <div
              ref={toolbarRef}
              className={`w-full bg-[#0a0d14]/94 backdrop-blur-2xl border border-white/10 shadow-2xl shadow-black/85 ${
                isPipOverlay
                  ? 'rounded-xl px-2 py-1.5 overflow-hidden'
                  : compact
                    ? 'rounded-2xl px-2.5 py-2'
                    : 'rounded-2xl px-3 py-2.5 sm:px-4 sm:py-3'
              }`}
            >
              {isPipOverlay ? (
                /* COMPACT 2-ROW PIP DOCK: guarantees zero overflow inside small corner PiP window */
                <div className="flex flex-col items-center gap-1.5 w-full min-w-0">
                  {/* Row 1: Slot badge + Channel title + LIVE + Clock */}
                  <div className="flex items-center justify-center gap-1.5 w-full min-w-0">
                    {slotLabel && (
                      <span
                        className={`px-1.5 py-0.5 rounded text-[9px] font-bold uppercase shrink-0 ${
                          isSelectedSlot ? 'bg-rose-600 text-white' : 'bg-white/15 text-slate-200'
                        }`}
                      >
                        {slotLabel}
                      </span>
                    )}
                    <h2 className="text-[11px] font-bold text-white truncate min-w-0">{channel.title}</h2>
                    <span className="inline-flex items-center gap-0.5 px-1 py-0.5 rounded bg-rose-600/90 text-white text-[8px] font-bold uppercase shrink-0">
                      <span className="w-1 h-1 rounded-full bg-white animate-pulse" />
                      LIVE
                    </span>
                    <span className="text-[10px] font-mono font-semibold text-amber-300 shrink-0">{clockText}</span>
                  </div>

                  {/* Row 2: Compact icon-only toolbar controls that wrap cleanly within PiP bounds */}
                  <div className="flex flex-wrap items-center justify-center gap-1 w-full">
                    {onOpenChannelList && (
                      <button
                        type="button"
                        data-hud-btn="true"
                        onClick={(e) => {
                          e.stopPropagation();
                          hideHud();
                          onOpenChannelList();
                        }}
                        title="Mở danh sách kênh (Phím OK)"
                        className="tv-focus p-1.5 rounded-lg bg-rose-600/90 hover:bg-rose-500 text-white cursor-pointer"
                      >
                        <ListVideo className="w-3.5 h-3.5" />
                      </button>
                    )}

                    <button
                      type="button"
                      data-hud-btn="true"
                      onClick={(e) => {
                        e.stopPropagation();
                        onPrevChannel();
                      }}
                      title="Kênh trước"
                      className="tv-focus p-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-white cursor-pointer"
                    >
                      <ChevronLeft className="w-3.5 h-3.5" />
                    </button>

                    <button
                      type="button"
                      data-hud-btn="true"
                      data-hud-default="true"
                      onClick={(e) => {
                        e.stopPropagation();
                        togglePlay();
                      }}
                      title={isPlaying ? 'Tạm dừng' : 'Phát'}
                      className="tv-focus p-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white cursor-pointer"
                    >
                      {isPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                    </button>

                    <button
                      type="button"
                      data-hud-btn="true"
                      onClick={(e) => {
                        e.stopPropagation();
                        onNextChannel();
                      }}
                      title="Kênh tiếp"
                      className="tv-focus p-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-white cursor-pointer"
                    >
                      <ChevronRight className="w-3.5 h-3.5" />
                    </button>

                    <button
                      type="button"
                      data-hud-btn="true"
                      onClick={(e) => {
                        e.stopPropagation();
                        toggleMute();
                      }}
                      title={isMuted ? 'Bật tiếng' : 'Tắt tiếng'}
                      className={`tv-focus p-1.5 rounded-lg cursor-pointer ${
                        !isMuted
                          ? 'bg-emerald-500/25 border border-emerald-400/40 text-emerald-300'
                          : 'bg-white/10 hover:bg-white/20 text-white'
                      }`}
                    >
                      {isMuted || volume === 0 ? (
                        <VolumeX className="w-3.5 h-3.5 text-rose-400" />
                      ) : (
                        <Volume2 className="w-3.5 h-3.5" />
                      )}
                    </button>

                    {onToggleDualLayout && (
                      <button
                        type="button"
                        data-hud-btn="true"
                        onClick={(e) => {
                          e.stopPropagation();
                          onToggleDualLayout();
                        }}
                        title="Chuyển sang chia đôi 50/50"
                        className="tv-focus p-1.5 rounded-lg bg-white/10 border border-white/15 text-amber-300 hover:bg-white/20 cursor-pointer"
                      >
                        <PictureInPicture2 className="w-3.5 h-3.5" />
                      </button>
                    )}

                    {onCyclePipCorner && (
                      <button
                        type="button"
                        data-hud-btn="true"
                        onClick={(e) => {
                          e.stopPropagation();
                          onCyclePipCorner();
                        }}
                        title="Di chuyển góc khung nhỏ"
                        className="tv-focus p-1.5 rounded-lg bg-white/10 border border-white/15 text-slate-200 hover:bg-white/20 cursor-pointer"
                      >
                        <CornerDownRight className="w-3.5 h-3.5" />
                      </button>
                    )}

                    {onSwapSlot && (
                      <button
                        type="button"
                        data-hud-btn="true"
                        onClick={(e) => {
                          e.stopPropagation();
                          onSwapSlot();
                        }}
                        title="Đổi vị trí 2 màn hình"
                        className="tv-focus p-1.5 rounded-lg bg-white/10 border border-white/15 text-slate-200 hover:bg-white/20 cursor-pointer"
                      >
                        <ArrowLeftRight className="w-3.5 h-3.5" />
                      </button>
                    )}

                    <button
                      type="button"
                      data-hud-btn="true"
                      onClick={(e) => {
                        e.stopPropagation();
                        onToggleFavorite(channel.id);
                      }}
                      title={isFavorite ? 'Bỏ ghim yêu thích' : 'Ghim lên đầu danh sách'}
                      className={`tv-focus p-1.5 rounded-lg border cursor-pointer ${
                        isFavorite
                          ? 'bg-amber-500/20 border-amber-400/40 text-amber-300'
                          : 'bg-white/10 border-white/15 text-slate-200 hover:bg-white/20'
                      }`}
                    >
                      <Star className="w-3.5 h-3.5" fill={isFavorite ? 'currentColor' : 'none'} />
                    </button>

                    <button
                      type="button"
                      data-hud-btn="true"
                      onClick={(e) => {
                        e.stopPropagation();
                        setRetryToken((t) => t + 1);
                      }}
                      title="Tải lại luồng"
                      className="tv-focus p-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-slate-200 cursor-pointer"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                    </button>

                    {onCloseSlot && (
                      <button
                        type="button"
                        data-hud-btn="true"
                        onClick={(e) => {
                          e.stopPropagation();
                          hideHud();
                          onCloseSlot();
                        }}
                        title="Đóng màn hình này (trở lại chế độ 1 màn hình)"
                        aria-label="Đóng màn hình này"
                        className="tv-focus p-1.5 rounded-lg bg-rose-600/30 border border-rose-400/50 text-rose-200 hover:bg-rose-600 hover:text-white cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              ) : (
              <div className={`flex flex-wrap ${compact ? 'xl:flex-nowrap' : 'md:flex-nowrap'} items-center justify-between gap-2 sm:gap-3`}>
                {/* LEFT ZONE: Channel Drawer + Playback & Volume Controls */}
                <div className={`flex items-center gap-1 sm:gap-1.5 shrink-0 order-2 ${compact ? 'xl:order-1' : 'md:order-1'}`}>
                  {onOpenChannelList && (
                    <button
                      type="button"
                      data-hud-btn="true"
                      onClick={(e) => {
                        e.stopPropagation();
                        hideHud();
                        onOpenChannelList();
                      }}
                      title="Mở danh sách kênh bên trái (Phím OK)"
                      className="tv-focus inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 sm:py-2 rounded-xl bg-rose-600/90 hover:bg-rose-500 text-white text-xs font-bold shadow-lg shadow-rose-950/50 cursor-pointer shrink-0"
                    >
                      <ListVideo className="w-4 h-4" />
                      <span className={compact ? 'hidden' : 'hidden lg:inline'}>Kênh</span>
                    </button>
                  )}

                  <button
                    type="button"
                    data-hud-btn="true"
                    onClick={(e) => {
                      e.stopPropagation();
                      onPrevChannel();
                    }}
                    title="Kênh trước"
                    className="tv-focus p-1.5 sm:p-2 rounded-xl bg-white/10 hover:bg-white/20 text-white transition-colors cursor-pointer"
                  >
                    <ChevronLeft className="w-4 h-4 sm:w-5 sm:h-5" />
                  </button>

                  <button
                    type="button"
                    data-hud-btn="true"
                    data-hud-default="true"
                    onClick={(e) => {
                      e.stopPropagation();
                      togglePlay();
                    }}
                    title={isPlaying ? 'Tạm dừng' : 'Phát'}
                    className="tv-focus p-2 sm:p-2.5 rounded-xl bg-rose-600 hover:bg-rose-500 text-white transition-colors cursor-pointer shadow-lg shadow-rose-950/50"
                  >
                    {isPlaying ? <Pause className="w-4 h-4 sm:w-5 sm:h-5" /> : <Play className="w-4 h-4 sm:w-5 sm:h-5" />}
                  </button>

                  <button
                    type="button"
                    data-hud-btn="true"
                    onClick={(e) => {
                      e.stopPropagation();
                      onNextChannel();
                    }}
                    title="Kênh tiếp"
                    className="tv-focus p-1.5 sm:p-2 rounded-xl bg-white/10 hover:bg-white/20 text-white transition-colors cursor-pointer"
                  >
                    <ChevronRight className="w-4 h-4 sm:w-5 sm:h-5" />
                  </button>

                  {onLastChannel && (
                    <button
                      type="button"
                      data-hud-btn="true"
                      onClick={(e) => {
                        e.stopPropagation();
                        onLastChannel();
                      }}
                      title="Quay lại kênh vừa xem (Phím L)"
                      className="tv-focus p-1.5 sm:p-2 rounded-xl bg-white/10 hover:bg-white/20 text-slate-200 transition-colors cursor-pointer"
                    >
                      <History className="w-4 h-4" />
                    </button>
                  )}

                  <button
                    type="button"
                    data-hud-btn="true"
                    onClick={(e) => {
                      e.stopPropagation();
                      toggleMute();
                    }}
                    title={isMuted ? 'Bật tiếng' : 'Tắt tiếng'}
                    className={`tv-focus p-1.5 sm:p-2 rounded-xl transition-colors cursor-pointer ${
                      !isMuted && compact
                        ? 'bg-emerald-500/25 border border-emerald-400/40 text-emerald-300'
                        : 'bg-white/10 hover:bg-white/20 text-white'
                    }`}
                  >
                    {isMuted || volume === 0 ? (
                      <VolumeX className="w-4 h-4 sm:w-5 sm:h-5 text-rose-400" />
                    ) : (
                      <Volume2 className="w-4 h-4 sm:w-5 sm:h-5" />
                    )}
                  </button>

                  {!compact && (
                    <input
                      type="range"
                      min={0}
                      max={1}
                      step={0.05}
                      value={isMuted ? 0 : volume}
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) => handleVolumeSlider(Number(e.target.value))}
                      aria-label="Âm lượng"
                      className="hidden xl:block w-20 accent-rose-500 cursor-pointer"
                    />
                  )}
                </div>

                {/* Subtle Hairline Divider */}
                {!compact && <div className="hidden md:block w-px h-9 bg-white/10 shrink-0 order-2" />}

                {/* CENTER ZONE: Channel Info (no logo), Now Playing Content (EPG) & Time */}
                <div className={`w-full ${compact ? 'xl:w-auto xl:flex-1' : 'md:w-auto md:flex-1'} min-w-0 flex items-center justify-center order-1 ${compact ? 'xl:order-2' : 'md:order-2'}`}>
                  <div className="min-w-0 max-w-full px-1 text-center">
                    {/* Channel number, title, badges & live clock */}
                    <div className="flex items-center justify-center gap-1.5 flex-wrap">
                      {slotLabel && (
                        <span
                          className={`px-1.5 py-0.5 rounded text-[10px] font-bold uppercase shrink-0 ${
                            isSelectedSlot ? 'bg-rose-600 text-white' : 'bg-white/15 text-slate-200'
                          }`}
                        >
                          {slotLabel}
                        </span>
                      )}
                      {!compact && (
                        <span className="text-[11px] font-mono font-bold text-rose-300 shrink-0">
                          {String(channel.number).padStart(2, '0')}
                        </span>
                      )}
                      <h2
                        className={`${
                          compact ? 'text-xs' : 'text-sm sm:text-base'
                        } font-bold text-white truncate max-w-[200px] sm:max-w-[300px]`}
                      >
                        {channel.title}
                      </h2>
                      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-rose-600/90 text-white text-[9px] font-bold tracking-wider uppercase shrink-0">
                        <span className="w-1.5 h-1.5 rounded-full bg-white animate-pulse" />
                        LIVE
                      </span>
                      {nativeActive && !compact && (
                        <span className="px-1.5 py-0.5 rounded bg-sky-500/20 border border-sky-400/30 text-sky-300 text-[9px] font-semibold shrink-0">
                          EXO
                        </span>
                      )}
                      {activeSource?.clearKeys && !compact && (
                        <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-emerald-500/20 border border-emerald-400/30 text-emerald-300 text-[9px] font-semibold shrink-0">
                          <ShieldCheck className="w-2.5 h-2.5" /> DRM
                        </span>
                      )}
                      <span className="text-[11px] font-mono font-semibold text-amber-300 ml-0.5 shrink-0">
                        {clockText}
                      </span>
                    </div>

                    {/* Now Playing EPG Content & Time Range + Progress */}
                    {epg?.current ? (
                      <div className="mt-1 space-y-1 flex flex-col items-center">
                        <div className="flex items-center justify-center gap-2 text-[11px] sm:text-xs text-slate-100">
                          <span className="font-mono text-[10px] sm:text-[11px] text-amber-300 shrink-0">
                            {formatTimeHM(epg.current.startMs)}–{formatTimeHM(epg.current.stopMs)}
                          </span>
                          <span className="truncate font-medium max-w-[220px] sm:max-w-[360px]">
                            {epg.current.title}
                          </span>
                        </div>
                        <div className="flex items-center justify-center gap-2">
                          <div className="w-28 sm:w-36 h-1 rounded-full bg-white/25 overflow-hidden shrink-0">
                            <div
                              className="h-full rounded-full bg-gradient-to-r from-rose-500 to-amber-400"
                              style={{ width: `${epg.progressPct}%` }}
                            />
                          </div>
                          {epg.next && !compact && (
                            <span className="hidden sm:inline text-[10px] text-slate-300 truncate max-w-[200px]">
                              Tiếp: {formatTimeHM(epg.next.startMs)} {epg.next.title}
                            </span>
                          )}
                        </div>
                      </div>
                    ) : (
                      <p className="text-[11px] text-slate-300 truncate mt-0.5">
                        {channel.category} • {activeSource?.label || 'Đang phát trực tiếp'}
                      </p>
                    )}
                  </div>
                </div>

                {/* Subtle Hairline Divider */}
                {!compact && <div className="hidden md:block w-px h-9 bg-white/10 shrink-0 order-3" />}

                {/* RIGHT ZONE: Function Tools (2 Kênh, PiP, Swap, Favorite, Source Selector, Quality Selector, Reload, Settings, Fullscreen) */}
                <div className="flex items-center gap-1 sm:gap-1.5 shrink-0 relative order-3 flex-wrap justify-end">
                  {fillScreen && onToggleDualMode && !compact && (
                    <button
                      type="button"
                      data-hud-btn="true"
                      onClick={(e) => {
                        e.stopPropagation();
                        onToggleDualMode();
                      }}
                      title="Xem 2 kênh cùng lúc (Phím D)"
                      className={`tv-focus inline-flex items-center gap-1 px-2.5 py-1.5 sm:py-2 rounded-xl border text-xs font-semibold cursor-pointer ${
                        dualMode
                          ? 'bg-rose-600 border-rose-400 text-white'
                          : 'bg-white/10 border-white/15 text-slate-100 hover:bg-white/20'
                      }`}
                    >
                      <Columns2 className="w-4 h-4" />
                      <span className="hidden xl:inline">{dualMode ? '1 Kênh' : '2 Kênh'}</span>
                    </button>
                  )}

                  {dualMode && onToggleDualLayout && (
                    <button
                      type="button"
                      data-hud-btn="true"
                      onClick={(e) => {
                        e.stopPropagation();
                        onToggleDualLayout();
                      }}
                      title={dualLayout === 'split' ? 'Chuyển sang PiP (1 lớn + 1 góc)' : 'Chuyển sang chia đôi 50/50'}
                      className="tv-focus p-1.5 sm:p-2 rounded-xl bg-white/10 border border-white/15 text-amber-300 hover:bg-white/20 cursor-pointer"
                    >
                      <PictureInPicture2 className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
                    </button>
                  )}

                  {onSwapSlot && (
                    <button
                      type="button"
                      data-hud-btn="true"
                      onClick={(e) => {
                        e.stopPropagation();
                        onSwapSlot();
                      }}
                      title="Đổi vị trí 2 màn hình"
                      className="tv-focus p-1.5 sm:p-2 rounded-xl bg-white/10 border border-white/15 text-slate-200 hover:bg-white/20 cursor-pointer"
                    >
                      <ArrowLeftRight className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
                    </button>
                  )}

                  <button
                    type="button"
                    data-hud-btn="true"
                    onClick={(e) => {
                      e.stopPropagation();
                      onToggleFavorite(channel.id);
                    }}
                    title={isFavorite ? 'Bỏ ghim yêu thích' : 'Ghim lên đầu danh sách'}
                    className={`tv-focus p-1.5 sm:p-2 rounded-xl border transition-colors cursor-pointer ${
                      isFavorite
                        ? 'bg-amber-500/20 border-amber-400/40 text-amber-300'
                        : 'bg-white/10 border-white/15 text-slate-200 hover:bg-white/20'
                    }`}
                  >
                    <Star className="w-3.5 h-3.5 sm:w-4 sm:h-4" fill={isFavorite ? 'currentColor' : 'none'} />
                  </button>

                  {/* Source Selector Dropdown (right next to Quality Selector!) */}
                  {channel.sources.length > 1 && (
                    <div className="relative">
                      <button
                        type="button"
                        data-hud-btn="true"
                        onClick={(e) => {
                          e.stopPropagation();
                          setQualityMenuOpen(false);
                          setTrackMenuOpen(false);
                          setSourceMenuOpen((v) => !v);
                        }}
                        title="Chọn nguồn phát dự phòng"
                        className="tv-focus inline-flex items-center gap-1 px-2 sm:px-2.5 py-1.5 sm:py-2 rounded-xl bg-white/10 hover:bg-white/20 border border-white/10 text-xs font-bold text-white cursor-pointer"
                      >
                        <Server className="w-3.5 h-3.5 text-sky-300" />
                        <span className="hidden sm:inline">S{sourceIndex + 1}</span>
                      </button>

                      {sourceMenuOpen && (
                        <div
                          ref={dropdownRef}
                          onClick={(e) => e.stopPropagation()}
                          className="absolute bottom-12 right-0 z-30 min-w-[215px] p-1.5 rounded-xl bg-[#10141f]/95 border border-white/15 backdrop-blur-xl shadow-2xl space-y-0.5"
                        >
                          <p className="px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider text-slate-400">
                            Nguồn phát ({channel.sources.length}) · Cao nhất trước
                          </p>
                          {channel.sources.map((src, idx) => {
                            const qTag = formatSourceQualityTag(src);
                            return (
                              <button
                                key={`${src.url}-${idx}`}
                                type="button"
                                data-hud-menu-item="true"
                                data-active={idx === sourceIndex ? 'true' : 'false'}
                                onClick={() => {
                                  manualSourceChannelRef.current = channel.id;
                                  triedSourcesRef.current = new Set();
                                  onSelectSource(idx);
                                  setSourceMenuOpen(false);
                                  revealHud(5000, true);
                                }}
                                className={`tv-focus w-full flex items-center justify-between gap-2 text-left px-2.5 py-1.5 rounded-lg text-xs font-semibold cursor-pointer ${
                                  idx === sourceIndex ? 'bg-rose-600 text-white' : 'text-slate-200 hover:bg-white/10'
                                }`}
                              >
                                <span className="truncate">{src.label}</span>
                                {qTag && (
                                  <span
                                    className={`shrink-0 px-1.5 py-0.5 rounded text-[9px] font-mono font-bold ${
                                      idx === sourceIndex
                                        ? 'bg-white/20 text-white'
                                        : 'bg-emerald-500/15 text-emerald-300 border border-emerald-400/25'
                                    }`}
                                  >
                                    {qTag}
                                  </span>
                                )}
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}

                  {/* Manual Video Quality Selector */}
                  {qualities.length > 0 && (
                    <div className="relative">
                      <button
                        type="button"
                        data-hud-btn="true"
                        onClick={(e) => {
                          e.stopPropagation();
                          setSourceMenuOpen(false);
                          setTrackMenuOpen(false);
                          setQualityMenuOpen((v) => !v);
                        }}
                        title="Chọn độ phân giải video"
                        className="tv-focus inline-flex items-center gap-1 px-2 sm:px-2.5 py-1.5 sm:py-2 rounded-xl bg-white/10 hover:bg-white/20 border border-white/10 text-xs font-bold text-white cursor-pointer"
                      >
                        <SlidersHorizontal className="w-3.5 h-3.5 text-amber-300" />
                        <span className="hidden sm:inline">{activeQualityLabel}</span>
                      </button>

                      {qualityMenuOpen && (
                        <div
                          ref={dropdownRef}
                          onClick={(e) => e.stopPropagation()}
                          className="absolute bottom-12 right-0 z-30 min-w-[120px] p-1.5 rounded-xl bg-[#10141f]/95 border border-white/15 backdrop-blur-xl shadow-2xl space-y-0.5"
                        >
                          <p className="px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider text-slate-400">
                            Độ phân giải
                          </p>
                          <button
                            type="button"
                            data-hud-menu-item="true"
                            data-active={selectedQuality === 'auto' ? 'true' : 'false'}
                            onClick={() => applyQuality('auto', 0)}
                            className={`tv-focus w-full text-left px-2.5 py-1.5 rounded-lg text-xs font-semibold cursor-pointer ${
                              selectedQuality === 'auto' ? 'bg-rose-600 text-white' : 'text-slate-200 hover:bg-white/10'
                            }`}
                          >
                            Cao nhất (Auto)
                          </button>
                          {qualities.map((q) => (
                            <button
                              key={q.id}
                              type="button"
                              data-hud-menu-item="true"
                              data-active={selectedQuality === q.id ? 'true' : 'false'}
                              onClick={() => applyQuality(q.id, q.height)}
                              className={`tv-focus w-full text-left px-2.5 py-1.5 rounded-lg text-xs font-semibold cursor-pointer ${
                                selectedQuality === q.id ? 'bg-rose-600 text-white' : 'text-slate-200 hover:bg-white/10'
                              }`}
                            >
                              {q.label}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  {/* Bilingual Audio Track & Subtitle Selector (shown automatically when stream has multi-audio or subtitles) */}
                  {!isRadio && (audioTracks.length > 1 || subtitleTracks.length > 0) && (
                    <div className="relative">
                      <button
                        type="button"
                        data-hud-btn="true"
                        onClick={(e) => {
                          e.stopPropagation();
                          setSourceMenuOpen(false);
                          setQualityMenuOpen(false);
                          setTrackMenuOpen((v) => !v);
                        }}
                        title="Ngôn ngữ âm thanh & Phụ đề"
                        className="tv-focus inline-flex items-center gap-1 px-2 sm:px-2.5 py-1.5 sm:py-2 rounded-xl bg-white/10 hover:bg-white/20 border border-white/10 text-xs font-bold text-white cursor-pointer"
                      >
                        <Languages className="w-3.5 h-3.5 text-emerald-300" />
                        <span className="hidden xl:inline">Âm/Phụ đề</span>
                      </button>

                      {trackMenuOpen && (
                        <div
                          ref={dropdownRef}
                          onClick={(e) => e.stopPropagation()}
                          className="absolute bottom-12 right-0 z-30 min-w-[180px] p-1.5 rounded-xl bg-[#10141f]/95 border border-white/15 backdrop-blur-xl shadow-2xl space-y-1 max-h-64 overflow-y-auto thin-scroll"
                        >
                          {audioTracks.length > 1 && (
                            <div className="space-y-0.5">
                              <p className="px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider text-slate-400">
                                Âm thanh
                              </p>
                              {audioTracks.map((tr) => (
                                <button
                                  key={`aud-${tr.id}`}
                                  type="button"
                                  data-hud-menu-item="true"
                                  data-active={selectedAudioId === tr.id ? 'true' : 'false'}
                                  onClick={() => applyAudioTrack(tr.id)}
                                  className={`tv-focus w-full text-left px-2.5 py-1.5 rounded-lg text-xs font-semibold cursor-pointer truncate ${
                                    selectedAudioId === tr.id ? 'bg-rose-600 text-white' : 'text-slate-200 hover:bg-white/10'
                                  }`}
                                >
                                  {tr.label}
                                </button>
                              ))}
                            </div>
                          )}
                          {subtitleTracks.length > 0 && (
                            <div className="space-y-0.5 pt-1 border-t border-white/10">
                              <p className="px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider text-slate-400">
                                Phụ đề
                              </p>
                              <button
                                type="button"
                                data-hud-menu-item="true"
                                data-active={selectedSubtitleId === 'off' ? 'true' : 'false'}
                                onClick={() => applySubtitleTrack('off')}
                                className={`tv-focus w-full text-left px-2.5 py-1.5 rounded-lg text-xs font-semibold cursor-pointer ${
                                  selectedSubtitleId === 'off' ? 'bg-rose-600 text-white' : 'text-slate-200 hover:bg-white/10'
                                }`}
                              >
                                Tắt phụ đề
                              </button>
                              {subtitleTracks.map((tr) => (
                                <button
                                  key={`sub-${tr.id}`}
                                  type="button"
                                  data-hud-menu-item="true"
                                  data-active={selectedSubtitleId === tr.id ? 'true' : 'false'}
                                  onClick={() => applySubtitleTrack(tr.id)}
                                  className={`tv-focus w-full text-left px-2.5 py-1.5 rounded-lg text-xs font-semibold cursor-pointer truncate ${
                                    selectedSubtitleId === tr.id ? 'bg-rose-600 text-white' : 'text-slate-200 hover:bg-white/10'
                                  }`}
                                >
                                  {tr.label}
                                </button>
                              ))}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  )}

                  <button
                    type="button"
                    data-hud-btn="true"
                    onClick={(e) => {
                      e.stopPropagation();
                      reconnectAttemptsRef.current = 0;
                      setRetryToken((t) => t + 1);
                    }}
                    title="Tải lại luồng"
                    className="tv-focus p-1.5 sm:p-2 rounded-xl bg-white/10 hover:bg-white/20 text-slate-200 transition-colors cursor-pointer"
                  >
                    <RefreshCw className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
                  </button>

                  {fillScreen && onOpenSettings && !compact && (
                    <button
                      type="button"
                      data-hud-btn="true"
                      onClick={(e) => {
                        e.stopPropagation();
                        hideHud();
                        onOpenSettings();
                      }}
                      title="Cấu hình nguồn M3U & Hệ thống"
                      className="tv-focus p-1.5 sm:p-2 rounded-xl bg-white/10 hover:bg-white/20 text-sky-300 transition-colors cursor-pointer"
                    >
                      <Settings className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
                    </button>
                  )}

                  {!compact &&
                    !isRadio &&
                    (canUseAndroidSystemPip ||
                      (!nativeActive && typeof document !== 'undefined' && document.pictureInPictureEnabled)) && (
                      <button
                        type="button"
                        data-hud-btn="true"
                        onClick={(e) => {
                          e.stopPropagation();
                          void togglePip();
                        }}
                        title={canUseAndroidSystemPip ? 'Cửa sổ nổi (PiP hệ thống)' : 'Hình trong hình trình duyệt'}
                        className={`tv-focus p-1.5 sm:p-2 rounded-xl bg-white/10 hover:bg-white/20 text-slate-200 transition-colors cursor-pointer ${
                          canUseAndroidSystemPip ? 'inline-flex' : 'hidden lg:inline-flex'
                        }`}
                      >
                        <PictureInPicture2 className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
                      </button>
                    )}

                  <button
                    type="button"
                    data-hud-btn="true"
                    onClick={(e) => {
                      e.stopPropagation();
                      void toggleFullscreen();
                    }}
                    title="Toàn màn hình (F)"
                    className="tv-focus p-1.5 sm:p-2 rounded-xl bg-white/10 hover:bg-white/20 text-white transition-colors cursor-pointer"
                  >
                    {isBrowserFullscreen ? <Minimize className="w-4 h-4 sm:w-5 sm:h-5" /> : <Maximize className="w-4 h-4 sm:w-5 sm:h-5" />}
                  </button>

                  {onCloseSlot && (
                    <button
                      type="button"
                      data-hud-btn="true"
                      onClick={(e) => {
                        e.stopPropagation();
                        hideHud();
                        onCloseSlot();
                      }}
                      title="Đóng màn hình này (trở lại chế độ 1 màn hình)"
                      aria-label="Đóng màn hình này"
                      className="tv-focus inline-flex items-center gap-1 px-2 py-1.5 sm:py-2 rounded-xl bg-rose-600/25 border border-rose-400/45 text-rose-200 hover:bg-rose-600 hover:text-white cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
                      <span className="hidden xl:inline text-xs font-bold">Đóng</span>
                    </button>
                  )}
                </div>
              </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
