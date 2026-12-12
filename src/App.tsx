import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  CloudDownload,
  Columns2,
  Loader2,
  Maximize2,
  Minimize2,
  Moon,
  PictureInPicture2,
  Search,
  Settings,
  Square,
  Sun,
  Tv,
  Volume2,
  VolumeX,
  X
} from 'lucide-react';
import catalogRaw from './data/channels.json';
import type { AspectRatioMode, CatalogData, Channel, CustomPlaylist, DualLayoutMode, PipCorner } from './types';
import { fetchAndMergeRemoteM3Us, fetchCustomM3UPlaylist } from './utils/streamResolver';
import { adjustNativeSystemVolume, detectDeviceFormFactor } from './utils/device';
import { fetchEpgStore, getChannelEpg, type EpgStore } from './utils/epgService';
import {
  fetchCloudCatalog,
  getAutoSyncOnStartup,
  getSavedCloudCatalogUrl,
  loadCachedCloudChannels,
  saveCachedCloudChannels,
  setAutoSyncOnStartup
} from './utils/cloudCatalog';
import { getPreferNativeExoPlayer, setPreferNativeExoPlayer, stopNativePlayerShared } from './utils/nativePlayer';
import {
  checkAppUpdate,
  downloadAndInstallApk,
  getAutoCheckAppUpdate,
  getUpdateManifestUrl,
  isNativeAndroidUpdaterSupported,
  setAutoCheckAppUpdate,
  type UpdateInfo,
  type UpdateProgressEvent
} from './utils/updateChecker';
import { CATEGORY_ORDER, isAdultChannel, sortChannelsByCategory } from './utils/channelSort';
import { useTouchGestures } from './hooks/useTouchGestures';
import { VideoPlayer } from './components/VideoPlayer';
import { VirtualChannelList, type VirtualChannelListHandle } from './components/VirtualChannelList';
import { CustomPlaylistModal } from './components/CustomPlaylistModal';

const catalog = catalogRaw as CatalogData;

const STORAGE_FAV_KEY = 'vntvonline_favorites_v1';
const STORAGE_ASPECT_KEY = 'vntvonline_aspect_mode_v1';
const STORAGE_LAST_KEY = 'vntvonline_last_channel_v1';
const STORAGE_LAST_SECOND_KEY = 'vntvonline_last_channel_2_v1';
const STORAGE_DUAL_KEY = 'vntvonline_dual_mode_v1';
const STORAGE_DUAL_LAYOUT_KEY = 'vntvonline_dual_layout_v2';
const STORAGE_CUSTOM_PL_KEY = 'vntvonline_custom_playlists_v1';
const STORAGE_PIN_KEY = 'vntvonline_private_pin_v2';
const LEGACY_PIN_KEYS = [
  'vntvonline_private_pin_v2',
  'vntvonline_private_pin_v1',
  'vntvonline_adult_pin_v2',
  'vntvonline_adult_pin_v1',
  'vntvonline_adult_pin',
  'vntvonline_pin'
];
const DEFAULT_ADULT_PIN = '1234';

function sanitizePin(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const digits = String(raw).replace(/\D/g, '');
  return /^\d{4}$/.test(digits) ? digits : null;
}

function loadSavedPin(): string {
  // 1. Prefer native Android SharedPreferences (survives WebView scheme/update migrations)
  try {
    const nativePin = sanitizePin(window.VNTVNative?.getSavedPin?.());
    if (nativePin) return nativePin;
  } catch {}

  // 2. Check current and legacy localStorage keys (stripping stray JSON quotes/whitespace)
  try {
    for (const key of LEGACY_PIN_KEYS) {
      const candidate = sanitizePin(localStorage.getItem(key));
      if (candidate) {
        // Migrate cleanly to both current localStorage key and Android SharedPreferences
        try {
          localStorage.setItem(STORAGE_PIN_KEY, candidate);
          window.VNTVNative?.savePin?.(candidate);
        } catch {}
        return candidate;
      }
    }
  } catch {}

  return DEFAULT_ADULT_PIN;
}

function persistSavedPin(pin: string): void {
  const clean = sanitizePin(pin) || DEFAULT_ADULT_PIN;
  try {
    localStorage.setItem(STORAGE_PIN_KEY, clean);
    // Keep legacy key in sync so downgrades/older reads stay consistent
    localStorage.setItem('vntvonline_private_pin_v1', clean);
  } catch {}
  try {
    window.VNTVNative?.savePin?.(clean);
  } catch {}
}

function findDefaultVtv1(list: Channel[]): Channel | undefined {
  return (
    list.find((c) => c.id.toLowerCase() === 'vtv1') ||
    list.find((c) => /^vtv\s*1\b/i.test(c.title.trim())) ||
    list[0]
  );
}

function findSecondaryDefault(list: Channel[], primaryId: string): Channel | undefined {
  return (
    list.find((c) => c.id !== primaryId && (c.id.toLowerCase() === 'vtv3' || /^vtv\s*3\b/i.test(c.title.trim()))) ||
    list.find((c) => c.id !== primaryId) ||
    list[0]
  );
}

function loadJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

const ASPECT_CYCLE: AspectRatioMode[] = ['fit', 'fill', '16:9', '4:3'];
const ASPECT_OSD_LABELS: Record<AspectRatioMode, string> = {
  fit: 'Vừa màn hình',
  fill: 'Phủ kín (Zoom)',
  '16:9': 'Tỷ lệ 16:9',
  '4:3': 'Tỷ lệ 4:3'
};

const PIP_CORNER_CLASSES: Record<PipCorner, string> = {
  br: 'bottom-4 right-4',
  bl: 'bottom-4 left-4',
  tr: 'top-4 right-4',
  tl: 'top-4 left-4'
};

export function App() {
  const [device] = useState(() => detectDeviceFormFactor());
  const isTv = device === 'tv';
  const isTvOrTablet = isTv || device === 'tablet';

  // Apply TV GPU optimization class (disables expensive backdrop-filter blur on low-RAM Android TV WebViews)
  useEffect(() => {
    if (device === 'tv') {
      document.documentElement.classList.add('device-tv');
    } else {
      document.documentElement.classList.remove('device-tv');
    }
    return () => {
      document.documentElement.classList.remove('device-tv');
    };
  }, [device]);

  // Google TV & Tablet start directly in Fullscreen TV mode with Left Channel Drawer closed
  const [fullscreenTvMode, setFullscreenTvMode] = useState<boolean>(isTvOrTablet);
  const [leftDrawerOpen, setLeftDrawerOpen] = useState<boolean>(false);
  const [hudVisible, setHudVisible] = useState<boolean>(!isTvOrTablet);
  const [hudCommand, setHudCommand] = useState<{ action: 'show' | 'hide' | 'toggle'; seq: number } | null>(null);

  // Base channels: parse & sort ONCE on startup (no triple synchronous re-sorting on Android TV launch!)
  const [baseChannels, setBaseChannels] = useState<Channel[]>(() => {
    const cached = loadCachedCloudChannels();
    return cached && cached.length > 0 ? cached : sortChannelsByCategory(catalog.channels);
  });
  const [customPlaylists, setCustomPlaylists] = useState<CustomPlaylist[]>(() =>
    loadJson<CustomPlaylist[]>(STORAGE_CUSTOM_PL_KEY, [])
  );
  const [privatePin, setPrivatePin] = useState<string>(() => loadSavedPin());
  // Locked by default on app launch — unlocked discreetly inside M3U source config
  const [adultUnlocked, setAdultUnlocked] = useState<boolean>(false);
  const [playlistModalOpen, setPlaylistModalOpen] = useState<boolean>(false);

  const [useExoPlayer, setUseExoPlayer] = useState<boolean>(() => getPreferNativeExoPlayer());
  const [autoSyncOnStartup, setAutoSyncOnStartupState] = useState<boolean>(() => getAutoSyncOnStartup());
  const [autoAppUpdate, setAutoAppUpdateState] = useState<boolean>(() => getAutoCheckAppUpdate());
  const [appUpdateInfo, setAppUpdateInfo] = useState<UpdateInfo | null>(null);
  const [appUpdateProgress, setAppUpdateProgress] = useState<UpdateProgressEvent | null>(null);
  const [updateBannerDismissed, setUpdateBannerDismissed] = useState<boolean>(false);
  const [startupSyncBanner, setStartupSyncBanner] = useState<string>('');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [selectedCategory, setSelectedCategory] = useState<string>('__ALL__');
  const [favorites, setFavorites] = useState<string[]>(() => loadJson<string[]>(STORAGE_FAV_KEY, []));
  const [aspectMode, setAspectMode] = useState<AspectRatioMode>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_ASPECT_KEY) as AspectRatioMode | null;
      return saved && ASPECT_CYCLE.includes(saved) ? saved : 'fit';
    } catch {
      return 'fit';
    }
  });
  const [sleepEndMs, setSleepEndMs] = useState<number | null>(null);
  const [sleepRemainingMin, setSleepRemainingMin] = useState<number | null>(null);
  const [sleepTriggered, setSleepTriggered] = useState<boolean>(false);
  const [quickToast, setQuickToast] = useState<string>('');
  const [inSystemPip, setInSystemPip] = useState<boolean>(false);
  const [syncState, setSyncState] = useState<'idle' | 'syncing' | 'done' | 'error'>('idle');
  const [syncMessage, setSyncMessage] = useState<string>('');

  // Live EPG store (#1)
  const [epgStore, setEpgStore] = useState<EpgStore | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  // Controlled Volume, Brightness (Tablet gesture), Channel OSD & Numeric Zap OSD (#2, #6)
  const [volume, setVolume] = useState<number>(1);
  const [brightness, setBrightness] = useState<number>(1);
  const [volumeOsd, setVolumeOsd] = useState<number | null>(null);
  const [brightnessOsd, setBrightnessOsd] = useState<number | null>(null);
  const [channelOsd, setChannelOsd] = useState<Channel | null>(null);
  const [slotOsd, setSlotOsd] = useState<{ slot: 1 | 2; title: string } | null>(null);
  const [numberBuffer, setNumberBuffer] = useState<string>('');
  const [exitHintVisible, setExitHintVisible] = useState<boolean>(false);

  const volOsdTimerRef = useRef<number | null>(null);
  const brightOsdTimerRef = useRef<number | null>(null);
  const chOsdTimerRef = useRef<number | null>(null);
  const slotOsdTimerRef = useRef<number | null>(null);
  const numTimerRef = useRef<number | null>(null);
  const exitHintTimerRef = useRef<number | null>(null);
  const quickToastTimerRef = useRef<number | null>(null);
  const sleepWarnedRef = useRef<boolean>(false);
  const catBarRef = useRef<HTMLDivElement>(null);

  // Unified single full channel list — baseChannels is already canonically sorted!
  const channels = useMemo(() => {
    const favSet = new Set(favorites);
    const visibleBase = baseChannels.filter((ch) => !isAdultChannel(ch) || adultUnlocked);
    const visibleCustom = customPlaylists
      .filter((pl) => !pl.isPrivate || adultUnlocked)
      .flatMap((pl) => pl.channels)
      .filter((ch) => !isAdultChannel(ch) || adultUnlocked);

    const pinnedBase = visibleBase.filter((ch) => favSet.has(ch.id));
    const pinnedCustom = visibleCustom.filter((ch) => favSet.has(ch.id));
    const regularBase = visibleBase.filter((ch) => !favSet.has(ch.id));
    const regularCustom = visibleCustom.filter((ch) => !favSet.has(ch.id));

    return [...pinnedBase, ...pinnedCustom, ...regularBase, ...regularCustom].map((ch, idx) => ({
      ...ch,
      number: idx + 1
    }));
  }, [baseChannels, customPlaylists, adultUnlocked, favorites]);

  // Primary channel: strictly restore last watched channel, or default to VTV1 (reuses baseChannels without re-parsing JSON)
  const [primaryChannelId, setPrimaryChannelId] = useState<string>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_LAST_KEY);
      if (saved && baseChannels.some((c) => c.id === saved && !isAdultChannel(c))) {
        return saved;
      }
    } catch {}
    return findDefaultVtv1(baseChannels)?.id ?? '';
  });
  const [previousChannelId, setPreviousChannelId] = useState<string>('');
  const [primarySourceIndex, setPrimarySourceIndex] = useState<number>(0);

  // Dual-screen (2 channels simultaneously: Split 50/50 OR PiP corner) (#5)
  const [dualMode, setDualMode] = useState<boolean>(() => {
    try {
      return localStorage.getItem(STORAGE_DUAL_KEY) === 'true';
    } catch {
      return false;
    }
  });
  const [dualLayout, setDualLayout] = useState<DualLayoutMode>(() => {
    try {
      return localStorage.getItem(STORAGE_DUAL_LAYOUT_KEY) === 'pip' ? 'pip' : 'split';
    } catch {
      return 'split';
    }
  });
  const [pipCorner, setPipCorner] = useState<PipCorner>('br');
  const [dualSwapped, setDualSwapped] = useState<boolean>(false);
  const [secondaryChannelId, setSecondaryChannelId] = useState<string>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_LAST_SECOND_KEY);
      if (saved && catalog.channels.some((c) => c.id === saved && !isAdultChannel(c))) return saved;
    } catch {}
    const vtv1Id = findDefaultVtv1(catalog.channels)?.id ?? '';
    return findSecondaryDefault(catalog.channels, vtv1Id)?.id ?? vtv1Id;
  });
  const [secondarySourceIndex, setSecondarySourceIndex] = useState<number>(0);
  const [activeSlot, setActiveSlot] = useState<1 | 2>(1);
  const [audioSlot, setAudioSlot] = useState<1 | 2>(1);

  const searchInputRef = useRef<HTMLInputElement>(null);
  const virtualListRef = useRef<VirtualChannelListHandle>(null);

  const primaryChannel = useMemo(
    () => channels.find((c) => c.id === primaryChannelId) ?? findDefaultVtv1(channels) ?? null,
    [channels, primaryChannelId]
  );

  const secondaryChannel = useMemo(
    () =>
      channels.find((c) => c.id === secondaryChannelId) ??
      findSecondaryDefault(channels, primaryChannel?.id ?? '') ??
      null,
    [channels, secondaryChannelId, primaryChannel?.id]
  );

  // Background EPG loader + 60s clock ticker — completely skipped on Google TV / Android TV to save RAM & CPU
  useEffect(() => {
    if (isTv) return;
    let cancelled = false;
    const loadEpg = async () => {
      try {
        const store = await fetchEpgStore(catalog.epgUrl);
        if (!cancelled) setEpgStore(store);
      } catch {}
    };
    const initialTimer = window.setTimeout(() => {
      if (!cancelled) void loadEpg();
    }, 3000);
    const clock = window.setInterval(() => setNowMs(Date.now()), 60000);
    const refresh = window.setInterval(() => void loadEpg(), 30 * 60 * 1000);
    return () => {
      cancelled = true;
      window.clearTimeout(initialTimer);
      window.clearInterval(clock);
      window.clearInterval(refresh);
    };
  }, [isTv]);

  // Notify native Android TV MainActivity whenever an overlay is open so remote BACK closes it instead of exiting app
  useEffect(() => {
    window.VNTVNative?.setOverlayOpen?.(playlistModalOpen || leftDrawerOpen || hudVisible);
  }, [playlistModalOpen, leftDrawerOpen, hudVisible]);

  // Listen for native Android TV first Back press -> show crisp OSD prompt for Double-Back exit
  useEffect(() => {
    const onExitHint = () => {
      setExitHintVisible(true);
      if (exitHintTimerRef.current) window.clearTimeout(exitHintTimerRef.current);
      exitHintTimerRef.current = window.setTimeout(() => setExitHintVisible(false), 2500);
    };
    window.addEventListener('vntv-back-exit-hint', onExitHint);
    return () => {
      window.removeEventListener('vntv-back-exit-hint', onExitHint);
      if (exitHintTimerRef.current) window.clearTimeout(exitHintTimerRef.current);
    };
  }, []);

  // Automatic background update of the latest channel list from the internet on app startup
  useEffect(() => {
    if (!autoSyncOnStartup) return;
    let cancelled = false;

    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          setSyncState('syncing');
          setStartupSyncBanner('Đang cập nhật danh sách kênh mới nhất...');

          let currentBase = loadCachedCloudChannels() || catalog.channels;

          // 1. Sync custom Cloud Catalog first if configured
          const cloudUrl = getSavedCloudCatalogUrl();
          if (cloudUrl) {
            try {
              const fresh = await fetchCloudCatalog(cloudUrl);
              if (!cancelled && fresh.length > 0) {
                currentBase = fresh;
                setBaseChannels(fresh);
              }
            } catch {}
          }

          // 2. Fetch & merge latest internet M3U channel playlists (including PIN-locked adult sources)
          const urls = catalog.remoteM3uUrls || [catalog.remoteM3uUrl];
          const res = await fetchAndMergeRemoteM3Us(urls, currentBase, catalog.remoteAdultM3uUrls || []);
          if (cancelled) return;

          setBaseChannels(res.channels);
          saveCachedCloudChannels(res.channels);
          setSyncState('done');
          const summary =
            res.addedChannels > 0 || res.addedSources > 0
              ? `Đã cập nhật +${res.addedChannels} kênh, +${res.addedSources} nguồn`
              : `Danh sách ${res.channels.length} kênh đã mới nhất`;
          setSyncMessage(res.addedSources > 0 ? `+${res.addedSources} nguồn` : 'Mới nhất');
          setStartupSyncBanner(summary);

          window.setTimeout(() => {
            if (!cancelled) {
              setSyncState('idle');
              setSyncMessage('');
              setStartupSyncBanner('');
            }
          }, 3600);
        } catch {
          if (!cancelled) {
            setSyncState('idle');
            setStartupSyncBanner('');
          }
        }
      })();
    }, 5000);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
    // Run once on startup (uses initial autoSyncOnStartup preference)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Listen for native Android System PiP mode transitions (Phone & Tablet)
  useEffect(() => {
    const onSystemPip = (ev: Event) => {
      const active = Boolean((ev as CustomEvent<{ active?: boolean }>)?.detail?.active);
      setInSystemPip(active);
      if (active) {
        setLeftDrawerOpen(false);
        setPlaylistModalOpen(false);
        setHudVisible(false);
      }
    };
    window.addEventListener('vntv-system-pip', onSystemPip);
    return () => window.removeEventListener('vntv-system-pip', onSystemPip);
  }, []);

  const showQuickToast = useCallback((msg: string, durationMs = 2200) => {
    setQuickToast(msg);
    if (quickToastTimerRef.current) window.clearTimeout(quickToastTimerRef.current);
    quickToastTimerRef.current = window.setTimeout(() => setQuickToast(''), durationMs);
  }, []);

  const handleSelectAspectMode = useCallback(
    (next: AspectRatioMode) => {
      setAspectMode(next);
      try {
        localStorage.setItem(STORAGE_ASPECT_KEY, next);
      } catch {}
      showQuickToast(`Tỷ lệ khung hình: ${ASPECT_OSD_LABELS[next]}`, 1800);
    },
    [showQuickToast]
  );

  const handleSetSleepMinutes = useCallback(
    (minutes: number) => {
      sleepWarnedRef.current = false;
      setSleepTriggered(false);
      if (minutes <= 0) {
        setSleepEndMs(null);
        setSleepRemainingMin(null);
        showQuickToast('Đã tắt hẹn giờ tắt ứng dụng', 2000);
        return;
      }
      const target = Date.now() + minutes * 60 * 1000;
      setSleepEndMs(target);
      setSleepRemainingMin(minutes);
      showQuickToast(`Hẹn giờ tắt sau ${minutes} phút`, 2200);
    },
    [showQuickToast]
  );

  // Sleep Timer countdown & clean shutdown engine
  useEffect(() => {
    if (sleepEndMs === null) {
      setSleepRemainingMin(null);
      return;
    }
    const check = () => {
      const diffMs = sleepEndMs - Date.now();
      if (diffMs <= 0) {
        setSleepEndMs(null);
        setSleepRemainingMin(null);
        void stopNativePlayerShared();
        document.querySelectorAll('video').forEach((v) => {
          try {
            v.pause();
          } catch {}
        });
        if (window.VNTVNative?.exitApp) {
          window.VNTVNative.exitApp();
        } else {
          setSleepTriggered(true);
        }
        return;
      }
      const minsLeft = Math.max(1, Math.ceil(diffMs / 60000));
      setSleepRemainingMin(minsLeft);
      if (diffMs <= 60_000 && !sleepWarnedRef.current) {
        sleepWarnedRef.current = true;
        showQuickToast('Ứng dụng sẽ tự tắt sau 1 phút', 5000);
      }
    };
    check();
    const id = window.setInterval(check, 15000);
    return () => window.clearInterval(id);
  }, [sleepEndMs, showQuickToast]);

  // Persist last watched non-private channel
  useEffect(() => {
    if (primaryChannel?.id && !primaryChannel.isPrivate) {
      try {
        localStorage.setItem(STORAGE_LAST_KEY, primaryChannel.id);
      } catch {}
    }
  }, [primaryChannel?.id, primaryChannel?.isPrivate]);

  useEffect(() => {
    if (secondaryChannel?.id && !secondaryChannel.isPrivate) {
      try {
        localStorage.setItem(STORAGE_LAST_SECOND_KEY, secondaryChannel.id);
      } catch {}
    }
  }, [secondaryChannel?.id, secondaryChannel?.isPrivate]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_DUAL_KEY, String(dualMode));
      localStorage.setItem(STORAGE_DUAL_LAYOUT_KEY, dualLayout);
    } catch {}
  }, [dualMode, dualLayout]);

  // Dynamic compact category tabs: All, Favorites, plus canonical categories
  const categoryTabs = useMemo(() => {
    const tabs: Array<{ id: string; label: string }> = [{ id: '__ALL__', label: 'Tất cả' }];
    const channelIdSet = new Set(channels.map((c) => c.id));
    if (favorites.some((id) => channelIdSet.has(id))) {
      tabs.push({ id: '__FAV__', label: '★ Yêu thích' });
    }
    const seen = new Set<string>();
    for (const ch of channels) {
      if (ch.category) seen.add(ch.category);
    }
    const orderMap = new Map<string, number>(CATEGORY_ORDER.map((c, i) => [c, i]));
    const orderedCats = Array.from(seen).sort((a, b) => {
      const ia = orderMap.has(a) ? orderMap.get(a)! : a.startsWith('🔒') ? 999 : 500;
      const ib = orderMap.has(b) ? orderMap.get(b)! : b.startsWith('🔒') ? 999 : 500;
      if (ia !== ib) return ia - ib;
      return a.localeCompare(b, 'vi');
    });
    for (const cat of orderedCats) {
      tabs.push({ id: cat, label: cat });
    }
    return tabs;
  }, [channels, favorites]);

  // Reset selectedCategory if it no longer exists (e.g. after locking adult channels)
  useEffect(() => {
    if (selectedCategory !== '__ALL__' && !categoryTabs.some((t) => t.id === selectedCategory)) {
      setSelectedCategory('__ALL__');
    }
  }, [selectedCategory, categoryTabs]);

  // Scroll active category tab into view cleanly
  useEffect(() => {
    const activeChip = catBarRef.current?.querySelector<HTMLElement>(`[data-cat-id="${CSS.escape(selectedCategory)}"]`);
    activeChip?.scrollIntoView({ inline: 'nearest', block: 'nearest' });
  }, [selectedCategory, leftDrawerOpen]);

  // Filtered channel list: search across ALL channels when query is non-empty, otherwise filter by category tab
  const filteredChannels = useMemo(() => {
    const q = searchQuery
      .trim()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase();

    if (q) {
      return channels.filter((ch) => {
        const hay = `${ch.number} ${ch.title} ${ch.category} ${ch.tvgId}`
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '')
          .toLowerCase();
        return hay.includes(q);
      });
    }

    if (selectedCategory === '__ALL__') return channels;
    if (selectedCategory === '__FAV__') {
      const favSet = new Set(favorites);
      return channels.filter((ch) => favSet.has(ch.id));
    }
    return channels.filter((ch) => ch.category === selectedCategory);
  }, [channels, searchQuery, selectedCategory, favorites]);

  const showChannelOsd = useCallback((ch: Channel) => {
    setChannelOsd(ch);
    if (chOsdTimerRef.current) window.clearTimeout(chOsdTimerRef.current);
    chOsdTimerRef.current = window.setTimeout(() => setChannelOsd(null), 2400);
  }, []);

  const showSlotOsd = useCallback((slot: 1 | 2, title: string) => {
    setSlotOsd({ slot, title });
    if (slotOsdTimerRef.current) window.clearTimeout(slotOsdTimerRef.current);
    slotOsdTimerRef.current = window.setTimeout(() => setSlotOsd(null), 2200);
  }, []);

  const applyVolumeDelta = useCallback((delta: number, syncNative = false) => {
    const nativePct = syncNative ? adjustNativeSystemVolume(delta > 0 ? 1 : -1) : null;
    setVolume((prev) => {
      const next = Math.round(Math.max(0, Math.min(1, prev + delta)) * 100) / 100;
      const displayPct = nativePct !== null ? nativePct : Math.round(next * 100);
      setVolumeOsd(displayPct);
      if (volOsdTimerRef.current) window.clearTimeout(volOsdTimerRef.current);
      volOsdTimerRef.current = window.setTimeout(() => setVolumeOsd(null), 1800);
      return next;
    });
  }, []);

  const applyBrightnessDelta = useCallback((delta: number) => {
    setBrightness((prev) => {
      const next = Math.round(Math.max(0.3, Math.min(1, prev + delta)) * 100) / 100;
      setBrightnessOsd(Math.round(next * 100));
      if (brightOsdTimerRef.current) window.clearTimeout(brightOsdTimerRef.current);
      brightOsdTimerRef.current = window.setTimeout(() => setBrightnessOsd(null), 1800);
      return next;
    });
  }, []);

  const selectChannelForSlot = useCallback(
    (ch: Channel, slot: 1 | 2, showOsd = false) => {
      if (isAdultChannel(ch) && !adultUnlocked) {
        setPlaylistModalOpen(true);
        return;
      }
      if (slot === 2 && dualMode) {
        setSecondaryChannelId(ch.id);
        setSecondarySourceIndex(0);
      } else {
        if (primaryChannel?.id && primaryChannel.id !== ch.id) {
          setPreviousChannelId(primaryChannel.id);
        }
        setPrimaryChannelId(ch.id);
        setPrimarySourceIndex(0);
      }
      if (showOsd) showChannelOsd(ch);
    },
    [dualMode, adultUnlocked, showChannelOsd, primaryChannel?.id]
  );

  const handleLastChannelToggle = useCallback(() => {
    if (!previousChannelId) return;
    const target = channels.find((c) => c.id === previousChannelId);
    if (target) {
      selectChannelForSlot(target, 1, true);
    }
  }, [previousChannelId, channels, selectChannelForSlot]);

  const handleSelectChannelFromList = useCallback(
    (ch: Channel) => {
      // Bottom toolbar already displays selected channel title/EPG; avoid redundant overlapping OSD toast
      selectChannelForSlot(ch, dualMode ? activeSlot : 1, false);
      if (fullscreenTvMode) {
        setLeftDrawerOpen(false);
      }
    },
    [dualMode, activeSlot, selectChannelForSlot, fullscreenTvMode]
  );

  const toggleFavorite = useCallback((channelId: string) => {
    setFavorites((prev) => {
      const next = prev.includes(channelId) ? prev.filter((id) => id !== channelId) : [...prev, channelId];
      try {
        localStorage.setItem(STORAGE_FAV_KEY, JSON.stringify(next));
      } catch {}
      return next;
    });
  }, []);

  const stepChannelForSlot = useCallback(
    (slot: 1 | 2, delta: number, showOsd = false) => {
      const pool = filteredChannels.length > 0 ? filteredChannels : channels;
      if (pool.length === 0) return;
      const curId = slot === 2 ? secondaryChannel?.id : primaryChannel?.id;
      const idx = pool.findIndex((c) => c.id === curId);
      const nextIdx = idx === -1 ? 0 : (idx + delta + pool.length) % pool.length;
      selectChannelForSlot(pool[nextIdx], slot, showOsd);
    },
    [filteredChannels, channels, primaryChannel?.id, secondaryChannel?.id, selectChannelForSlot]
  );

  // Numeric channel zap (0-9 on Google TV remote / keyboard) (#2)
  const commitNumberZap = useCallback(
    (digits: string) => {
      const num = parseInt(digits, 10);
      setNumberBuffer('');
      if (!num || Number.isNaN(num)) return;
      const target = channels.find((c) => c.number === num);
      if (target) {
        selectChannelForSlot(target, dualMode ? activeSlot : 1, true);
      }
    },
    [channels, dualMode, activeSlot, selectChannelForSlot]
  );

  const pushNumberDigit = useCallback(
    (digit: string) => {
      if (numTimerRef.current) window.clearTimeout(numTimerRef.current);
      setNumberBuffer((prev) => {
        const next = (prev + digit).slice(-3);
        numTimerRef.current = window.setTimeout(() => commitNumberZap(next), 1150);
        return next;
      });
    },
    [commitNumberZap]
  );

  const selectDualSlot = useCallback(
    (slot: 1 | 2, showToast = false) => {
      setActiveSlot(slot);
      setAudioSlot(slot);
      if (showToast) {
        const ch = slot === 2 ? secondaryChannel : primaryChannel;
        showSlotOsd(slot, ch?.title || `Màn hình ${slot}`);
      }
    },
    [primaryChannel, secondaryChannel, showSlotOsd]
  );

  const closeDualSlot = useCallback(
    (slotToClose: 1 | 2) => {
      if (slotToClose === 1 && secondaryChannel) {
        setPrimaryChannelId(secondaryChannel.id);
        setPrimarySourceIndex(secondarySourceIndex);
      }
      setDualMode(false);
      setDualSwapped(false);
      setActiveSlot(1);
      setAudioSlot(1);
      setHudVisible(false);
      setSlotOsd(null);
    },
    [secondaryChannel, secondarySourceIndex]
  );

  const toggleDualMode = useCallback(() => {
    setDualMode((prev) => {
      const next = !prev;
      setHudVisible(false);
      if (next) {
        // Immediately stop & release Native ExoPlayer + clear transparent root BEFORE Dual-Screen WebView <video> mounts
        document.documentElement.classList.remove('native-exo-active');
        void stopNativePlayerShared();
        setDualSwapped(false);
        setActiveSlot(2);
        setAudioSlot(2);
        if (!secondaryChannelId || secondaryChannelId === primaryChannelId) {
          const fallback = findSecondaryDefault(channels, primaryChannelId);
          if (fallback) {
            setSecondaryChannelId(fallback.id);
            setSecondarySourceIndex(0);
          }
        }
      } else {
        // Keep whichever channel was currently on the Main screen when returning to single-channel mode
        if (dualSwapped && secondaryChannel) {
          setPrimaryChannelId(secondaryChannel.id);
          setPrimarySourceIndex(secondarySourceIndex);
        }
        setDualSwapped(false);
        setActiveSlot(1);
        setAudioSlot(1);
        setSlotOsd(null);
      }
      return next;
    });
  }, [channels, primaryChannelId, secondaryChannelId, dualSwapped, secondaryChannel, secondarySourceIndex]);

  const toggleDualLayout = useCallback(() => {
    setDualLayout((prev) => (prev === 'split' ? 'pip' : 'split'));
  }, []);

  const cyclePipCorner = useCallback(() => {
    const order: PipCorner[] = ['br', 'bl', 'tl', 'tr'];
    setPipCorner((prev) => order[(order.indexOf(prev) + 1) % order.length]);
  }, []);

  // Zero-reload visual swap: keeps both live VideoPlayer instances & decoders mounted so swapping never hangs or rebuffers!
  const swapDualChannels = useCallback(() => {
    setDualSwapped((prev) => {
      const nextSwapped = !prev;
      const promotedSlot: 1 | 2 = nextSwapped ? 2 : 1;
      setActiveSlot(promotedSlot);
      setAudioSlot(promotedSlot);
      return nextSwapped;
    });
  }, []);

  const handleSyncRemote = useCallback(async () => {
    if (syncState === 'syncing') return;
    setSyncState('syncing');
    setSyncMessage('');
    try {
      let currentBase = baseChannels;
      const cloudUrl = getSavedCloudCatalogUrl();
      if (cloudUrl) {
        try {
          const fresh = await fetchCloudCatalog(cloudUrl);
          if (fresh.length > 0) {
            currentBase = fresh;
            setBaseChannels(fresh);
          }
        } catch {}
      }

      const urls = catalog.remoteM3uUrls || [catalog.remoteM3uUrl];
      const res = await fetchAndMergeRemoteM3Us(urls, currentBase, catalog.remoteAdultM3uUrls || []);
      setBaseChannels(res.channels);
      saveCachedCloudChannels(res.channels);
      setSyncState('done');
      setSyncMessage(res.addedSources > 0 ? `+${res.addedSources} nguồn` : 'Mới nhất');
      window.setTimeout(() => {
        setSyncState('idle');
        setSyncMessage('');
      }, 4000);
    } catch {
      setSyncState('error');
      setSyncMessage('Lỗi');
      window.setTimeout(() => {
        setSyncState('idle');
        setSyncMessage('');
      }, 3500);
    }
  }, [syncState, baseChannels]);

  const handleToggleAutoSync = useCallback((enabled: boolean) => {
    setAutoSyncOnStartupState(enabled);
    setAutoSyncOnStartup(enabled);
  }, []);

  const handleToggleAutoAppUpdate = useCallback((enabled: boolean) => {
    setAutoAppUpdateState(enabled);
    setAutoCheckAppUpdate(enabled);
  }, []);

  const startAppUpdateDownload = useCallback(async (info: UpdateInfo) => {
    if (!info.apkUrl) return;
    setAppUpdateInfo(info);
    setUpdateBannerDismissed(false);
    setAppUpdateProgress({ status: 'downloading', progress: 0 });
    try {
      const res = await downloadAndInstallApk(info.apkUrl, (ev) => {
        setAppUpdateProgress(ev);
      });
      if (res.status === 'installing') {
        setAppUpdateProgress({ status: 'installing', progress: 100 });
      }
    } catch (err) {
      setAppUpdateProgress({
        status: 'error',
        progress: 0,
        message: err instanceof Error ? err.message : 'Lỗi tải bản cập nhật APK'
      });
    }
  }, []);

  // Automatic background app update check + auto download & install on Android devices (Phone / Tablet / Google TV)
  useEffect(() => {
    if (!autoAppUpdate || !isNativeAndroidUpdaterSupported()) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const manifestUrl = getUpdateManifestUrl();
          if (!manifestUrl) return;
          const info = await checkAppUpdate(manifestUrl);
          if (cancelled || !info.hasUpdate || !info.apkUrl) return;
          setAppUpdateInfo(info);
          setUpdateBannerDismissed(false);
          await startAppUpdateDownload(info);
        } catch {
          // Silent on startup if offline / unreachable
        }
      })();
    }, 15000);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
    // Run once on app launch
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleAddCustomPlaylist = useCallback(
    async (name: string, url: string, isPrivate: boolean) => {
      const parsedChannels = await fetchCustomM3UPlaylist(url, name, isPrivate, channels.length + 1);
      const newPl: CustomPlaylist = {
        id: `pl-${Date.now().toString(36)}`,
        name,
        url,
        isPrivate,
        channels: parsedChannels,
        updatedAt: new Date().toISOString()
      };
      const next = [...customPlaylists, newPl];
      setCustomPlaylists(next);
      try {
        localStorage.setItem(STORAGE_CUSTOM_PL_KEY, JSON.stringify(next));
      } catch {}
      if (isPrivate) {
        setAdultUnlocked(true);
      }
    },
    [channels.length, customPlaylists]
  );

  const handleDeleteCustomPlaylist = useCallback(
    (id: string) => {
      const next = customPlaylists.filter((pl) => pl.id !== id);
      setCustomPlaylists(next);
      try {
        localStorage.setItem(STORAGE_CUSTOM_PL_KEY, JSON.stringify(next));
      } catch {}
    },
    [customPlaylists]
  );

  const handleSetPin = useCallback((pin: string) => {
    const clean = sanitizePin(pin) || DEFAULT_ADULT_PIN;
    setPrivatePin(clean);
    setAdultUnlocked(true);
    persistSavedPin(clean);
  }, []);

  const handleLockAdult = useCallback(() => {
    setAdultUnlocked(false);
    const vtv1 = findDefaultVtv1(baseChannels);
    if (primaryChannel && isAdultChannel(primaryChannel) && vtv1) {
      setPrimaryChannelId(vtv1.id);
      setPrimarySourceIndex(0);
    }
    if (secondaryChannel && isAdultChannel(secondaryChannel) && vtv1) {
      setSecondaryChannelId(vtv1.id);
      setSecondarySourceIndex(0);
    }
  }, [baseChannels, primaryChannel, secondaryChannel]);

  const handleToggleUnlockFromModal = useCallback(
    (pin: string): boolean => {
      if (pin === '__LOCK__') {
        handleLockAdult();
        return true;
      }
      if (pin === '__RESET_PIN__') {
        setPrivatePin(DEFAULT_ADULT_PIN);
        persistSavedPin(DEFAULT_ADULT_PIN);
        // Clear any stale legacy PIN keys so only the reset default PIN (1234) is active
        try {
          for (const key of LEGACY_PIN_KEYS) {
            if (key !== STORAGE_PIN_KEY && key !== 'vntvonline_private_pin_v1') {
              localStorage.removeItem(key);
            }
          }
        } catch {}
        return true;
      }
      const inputDigits = sanitizePin(pin);
      if (!inputDigits) return false;

      // Always re-read persisted PIN too so Android SharedPreferences / migrated PINs are never stale
      const activePin = sanitizePin(privatePin) || loadSavedPin();
      if (inputDigits === activePin) {
        if (activePin !== privatePin) setPrivatePin(activePin);
        setAdultUnlocked(true);
        return true;
      }

      // Also accept a legacy v1 key if the user upgraded from an older version before v2 key existed
      try {
        for (const key of LEGACY_PIN_KEYS) {
          const legacyPin = sanitizePin(localStorage.getItem(key));
          if (legacyPin && inputDigits === legacyPin) {
            setPrivatePin(legacyPin);
            persistSavedPin(legacyPin);
            setAdultUnlocked(true);
            return true;
          }
        }
      } catch {}

      return false;
    },
    [privatePin, handleLockAdult]
  );

  const handleToggleExoPlayer = useCallback((enabled: boolean) => {
    setUseExoPlayer(enabled);
    setPreferNativeExoPlayer(enabled);
  }, []);

  // Touch Gestures for Tablet & Phone (#6)
  const touchHandlers = useTouchGestures({
    enabled: fullscreenTvMode && !playlistModalOpen,
    drawerOpen: leftDrawerOpen,
    onOpenDrawer: () => setLeftDrawerOpen(true),
    onCloseDrawer: () => setLeftDrawerOpen(false),
    onAdjustVolume: (delta) => applyVolumeDelta(delta, false),
    onAdjustBrightness: applyBrightnessDelta
  });

  // Auto-focus active channel immediately whenever the Left Channel Drawer opens (never steal focus from Search input)
  useEffect(() => {
    if (!leftDrawerOpen) return;
    const raf = window.requestAnimationFrame(() => {
      if (document.activeElement === searchInputRef.current) return;
      const targetId = dualMode && activeSlot === 2 ? secondaryChannel?.id : primaryChannel?.id;
      const idx = filteredChannels.findIndex((c) => c.id === targetId);
      virtualListRef.current?.focusIndex(idx >= 0 ? idx : 0, true);
    });
    return () => window.cancelAnimationFrame(raf);
  }, [leftDrawerOpen, dualMode, activeSlot, primaryChannel?.id, secondaryChannel?.id, filteredChannels]);

  // Unified Google TV Remote, Tablet & Keyboard Controls
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (playlistModalOpen) return;

      const active = document.activeElement as HTMLElement | null;
      const inInput = active?.tagName === 'INPUT' || active?.tagName === 'TEXTAREA';

      // TV Remote MENU button (ContextMenu) or keyboard 'i' -> toggle bottom toolbar & focus it!
      if (!inInput && !leftDrawerOpen && (e.key === 'ContextMenu' || e.key === 'i' || e.key === 'I')) {
        e.preventDefault();
        setHudCommand((prev) => ({ action: 'toggle', seq: (prev?.seq ?? 0) + 1 }));
        return;
      }

      // TV Remote GUIDE / TV button -> toggle Left Channel List Drawer directly
      if (!inInput && fullscreenTvMode && e.key === 'Guide') {
        e.preventDefault();
        setLeftDrawerOpen((v) => !v);
        return;
      }

      if (e.key === '/' && !inInput) {
        e.preventDefault();
        if (fullscreenTvMode && !leftDrawerOpen) setLeftDrawerOpen(true);
        window.setTimeout(() => searchInputRef.current?.focus(), 60);
        return;
      }

      // Numeric keys 0-9 for instant channel number zapping (#2)
      if (!inInput && e.key >= '0' && e.key <= '9') {
        e.preventDefault();
        pushNumberDigit(e.key);
        return;
      }

      if ((e.key === 'd' || e.key === 'D') && !inInput) {
        e.preventDefault();
        toggleDualMode();
        return;
      }

      if ((e.key === 'l' || e.key === 'L' || e.key === 'MediaTrackPrevious') && !inInput) {
        e.preventDefault();
        handleLastChannelToggle();
        return;
      }

      if (e.key === 'ChannelUp' || e.key === 'PageUp') {
        e.preventDefault();
        if (leftDrawerOpen && filteredChannels.length > 0) {
          const curIdx = virtualListRef.current?.getFocusedIndex() ?? 0;
          virtualListRef.current?.focusIndex(Math.max(0, (curIdx >= 0 ? curIdx : 0) - 8));
        } else {
          stepChannelForSlot(dualMode ? activeSlot : 1, 1, true);
        }
        return;
      }
      if (e.key === 'ChannelDown' || e.key === 'PageDown') {
        e.preventDefault();
        if (leftDrawerOpen && filteredChannels.length > 0) {
          const curIdx = virtualListRef.current?.getFocusedIndex() ?? 0;
          virtualListRef.current?.focusIndex(Math.min(filteredChannels.length - 1, (curIdx >= 0 ? curIdx : 0) + 8));
        } else {
          stepChannelForSlot(dualMode ? activeSlot : 1, -1, true);
        }
        return;
      }

      // === FULL-SCREEN TV / TABLET MODE ===
      if (fullscreenTvMode && !leftDrawerOpen) {
        // When bottom toolbar is visible, VideoPlayer handles Up/Down/Left/Right/OK for selecting toolbar functions
        if (hudVisible) return;

        if (e.key === 'Enter' || e.key === ' ' || e.key === 'OK') {
          if (numberBuffer) {
            e.preventDefault();
            if (numTimerRef.current) window.clearTimeout(numTimerRef.current);
            commitNumberZap(numberBuffer);
            return;
          }
          const isVisibleButton = Boolean(
            active && active.tagName === 'BUTTON' && active !== document.body && active.offsetParent !== null
          );
          if (!isVisibleButton) {
            e.preventDefault();
            setLeftDrawerOpen(true);
            return;
          }
        }
        if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
          e.preventDefault();
          if (dualMode) {
            selectDualSlot(activeSlot === 1 ? 2 : 1, true);
          } else {
            setHudCommand((prev) => ({ action: 'show', seq: (prev?.seq ?? 0) + 1 }));
          }
          return;
        }
        if (e.key === 'ArrowRight') {
          e.preventDefault();
          applyVolumeDelta(0.1, true);
          return;
        }
        if (e.key === 'ArrowLeft') {
          e.preventDefault();
          applyVolumeDelta(-0.1, true);
          return;
        }
        return;
      }

      // === LEFT CHANNEL DRAWER OPEN (or Desktop Sidebar) ===
      if (e.key === 'Escape' || (e.key === 'Backspace' && !inInput)) {
        e.preventDefault();
        if (inInput) {
          active?.blur();
        } else if (fullscreenTvMode && leftDrawerOpen) {
          setLeftDrawerOpen(false);
        }
        return;
      }

      // Fast Category Switching with Left / Right D-Pad arrows while browsing channel list!
      if (!inInput && !searchQuery.trim() && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
        if (categoryTabs.length > 1) {
          e.preventDefault();
          const curCatIdx = Math.max(
            0,
            categoryTabs.findIndex((t) => t.id === selectedCategory)
          );
          const delta = e.key === 'ArrowRight' ? 1 : -1;
          const nextTab = categoryTabs[(curCatIdx + delta + categoryTabs.length) % categoryTabs.length];
          if (nextTab) {
            setSelectedCategory(nextTab.id);
            window.requestAnimationFrame(() => {
              virtualListRef.current?.focusIndex(0, true);
            });
          }
          return;
        }
      }

      // Search input inside Left Channel Drawer: ArrowDown returns to channel list, Enter opens IME
      if (inInput && active === searchInputRef.current) {
        if (e.key === 'ArrowDown' && filteredChannels.length > 0) {
          e.preventDefault();
          active.blur();
          window.VNTVNative?.hideSoftKeyboard?.();
          virtualListRef.current?.focusIndex(0, false);
          return;
        }
        if (e.key === 'Enter' && device === 'tv') {
          window.VNTVNative?.showSoftKeyboard?.();
          return;
        }
      }

      // TV Lite virtual-cursor OK / Enter instant channel select (0ms, no DOM focus lookup)
      if (!inInput && isTv && (e.key === 'Enter' || e.key === ' ' || e.key === 'OK')) {
        const isActionButton = Boolean(
          active && active.tagName === 'BUTTON' && active !== document.body && active.offsetParent !== null
        );
        if (!isActionButton && virtualListRef.current?.selectFocused()) {
          e.preventDefault();
          return;
        }
      }

      // 60fps Virtualized D-Pad Up / Down navigation (#7)
      if (!inInput && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
        if (filteredChannels.length === 0) return;
        e.preventDefault();
        const curIdx = virtualListRef.current?.getFocusedIndex() ?? -1;
        if (curIdx !== -1) {
          if (e.key === 'ArrowUp' && curIdx === 0 && searchInputRef.current) {
            virtualListRef.current?.clearHighlight();
            searchInputRef.current.focus();
            return;
          }
          const next =
            e.key === 'ArrowDown'
              ? Math.min(filteredChannels.length - 1, curIdx + 1)
              : Math.max(0, curIdx - 1);
          virtualListRef.current?.focusIndex(next, false);
        } else {
          const targetId = dualMode && activeSlot === 2 ? secondaryChannel?.id : primaryChannel?.id;
          const activeIdx = filteredChannels.findIndex((c) => c.id === targetId);
          virtualListRef.current?.focusIndex(activeIdx >= 0 ? activeIdx : 0, true);
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    playlistModalOpen,
    fullscreenTvMode,
    leftDrawerOpen,
    hudVisible,
    dualMode,
    activeSlot,
    primaryChannel?.id,
    secondaryChannel?.id,
    filteredChannels,
    categoryTabs,
    selectedCategory,
    searchQuery,
    numberBuffer,
    pushNumberDigit,
    commitNumberZap,
    stepChannelForSlot,
    selectDualSlot,
    applyVolumeDelta,
    toggleDualMode,
    handleLastChannelToggle
  ]);

  const activeIds = useMemo(
    () => [primaryChannel?.id, dualMode ? secondaryChannel?.id : undefined].filter(Boolean) as string[],
    [primaryChannel?.id, secondaryChannel?.id, dualMode]
  );

  // Unified Left Channel List Panel (minimalist: search right at top; solid opaque fast panel on Google TV)
  const renderChannelListPanel = (isOverlay: boolean) => (
    <div
      className={`flex flex-col h-full border-r border-white/10 ${
        isTv ? 'bg-[#0a0d14]' : 'bg-[#0a0d14]/94 backdrop-blur-2xl'
      } ${
        isOverlay ? (isTv ? 'w-[86vw] max-w-[380px]' : 'w-[86vw] max-w-[400px] shadow-2xl shadow-black/90') : 'w-full'
      }`}
    >
      {/* Minimal Top Search Bar + Source Update Icon */}
      <div className="shrink-0 px-3 pt-3 pb-2.5 border-b border-white/[0.08] space-y-2">
        <div className="flex items-center gap-2">
          <div className="relative flex-1 min-w-0">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              ref={searchInputRef}
              type="text"
              value={searchQuery}
              onFocus={() => window.VNTVNative?.setTextInputActive?.(true)}
              onBlur={() => window.VNTVNative?.setTextInputActive?.(false)}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={`Tìm trong ${channels.length} kênh...`}
              className="tv-focus w-full h-9 pl-9 pr-8 rounded-xl bg-white/[0.07] border border-white/12 text-sm text-white placeholder:text-slate-400 focus:bg-white/[0.12] focus:border-rose-500/60"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                aria-label="Xóa tìm kiếm"
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={handleSyncRemote}
            disabled={syncState === 'syncing'}
            title="Cập nhật các nguồn phát mới"
            aria-label="Cập nhật các nguồn phát mới"
            className="tv-focus shrink-0 w-9 h-9 rounded-xl bg-white/[0.07] hover:bg-white/[0.15] border border-white/12 flex items-center justify-center transition-colors cursor-pointer disabled:opacity-50"
          >
            {syncState === 'syncing' ? (
              <Loader2 className="w-4 h-4 animate-spin text-rose-400" />
            ) : syncState === 'done' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-400" />
            ) : (
              <CloudDownload className="w-4 h-4 text-amber-400" />
            )}
          </button>
        </div>

        {syncMessage && (
          <p className="text-[11px] text-emerald-300 font-medium px-1">
            Đã cập nhật: {syncMessage}
          </p>
        )}

        {/* Compact Fast Category Bar (← / → D-Pad jumps categories in 1 click on TV!) */}
        {!searchQuery.trim() && categoryTabs.length > 1 && (
          <div className="space-y-1">
            <div
              ref={catBarRef}
              className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5"
            >
              {categoryTabs.map((tab) => {
                const active = tab.id === selectedCategory;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    tabIndex={isTv ? -1 : 0}
                    data-cat-id={tab.id}
                    onClick={() => {
                      setSelectedCategory(tab.id);
                      window.requestAnimationFrame(() => virtualListRef.current?.focusIndex(0, true));
                    }}
                    className={`shrink-0 px-2.5 py-1 rounded-lg text-[11px] font-semibold cursor-pointer border ${
                      active
                        ? 'bg-rose-600 border-rose-400 text-white'
                        : 'bg-white/[0.06] border-white/10 text-slate-300 hover:bg-white/15'
                    }`}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>
            {isTv && (
              <p className="text-[10px] text-slate-400 px-0.5">
                ← → Đổi nhóm · ↑ ↓ Chọn kênh · CH+/- Nhảy nhanh · Back Đóng
              </p>
            )}
          </div>
        )}

        {/* Dual-Screen Active Slot Switcher (shown only when 2-channel mode is active) */}
        {dualMode && (
          <div className="flex items-center justify-between gap-1.5 px-2.5 py-1.5 rounded-xl bg-rose-500/12 border border-rose-500/25">
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => setActiveSlot(dualSwapped ? 2 : 1)}
                className={`tv-focus px-2 py-1 rounded-lg text-[11px] font-bold cursor-pointer ${
                  activeSlot === (dualSwapped ? 2 : 1) ? 'bg-rose-600 text-white' : 'bg-white/10 text-slate-300'
                }`}
              >
                Màn 1
              </button>
              <button
                type="button"
                onClick={() => setActiveSlot(dualSwapped ? 1 : 2)}
                className={`tv-focus px-2 py-1 rounded-lg text-[11px] font-bold cursor-pointer ${
                  activeSlot === (dualSwapped ? 1 : 2) ? 'bg-rose-600 text-white' : 'bg-white/10 text-slate-300'
                }`}
              >
                Màn 2
              </button>
            </div>
            <button
              type="button"
              onClick={toggleDualLayout}
              className="tv-focus inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-white/10 hover:bg-white/20 text-[11px] font-semibold text-amber-200 cursor-pointer"
            >
              <PictureInPicture2 className="w-3 h-3" />
              <span>{dualLayout === 'split' ? 'PiP' : '50/50'}</span>
            </button>
          </div>
        )}
      </div>

      {/* ONE SINGLE VIRTUALIZED FULL CHANNEL LIST (60fps; ultra-light text-only rows without icons/EPG on TV) */}
      <VirtualChannelList
        ref={virtualListRef}
        channels={filteredChannels}
        activeIds={activeIds}
        favorites={favorites}
        epgStore={isTv ? null : epgStore}
        nowMs={nowMs}
        tvLite={isTv}
        onSelect={handleSelectChannelFromList}
        onToggleFavorite={toggleFavorite}
      />
    </div>
  );

  // Shared Video Stage renderer (1 screen OR Dual-Screen 50/50 OR Dual-Screen PiP Corner)
  const renderVideoStage = (fillScreen: boolean) => {
    const primaryEpg = isTv ? null : getChannelEpg(epgStore, primaryChannel, nowMs);
    const secondaryEpg = isTv ? null : getChannelEpg(epgStore, secondaryChannel, nowMs);

    if (dualMode) {
      // Unified Dual-Screen stage (PiP & Split 50/50 share the same DOM tree so swapping screens or toggling 50/50 <-> PiP NEVER reloads or hangs streams!)
      const isPip = dualLayout === 'pip';
      const slot1IsMain = !dualSwapped;
      const slot2IsMain = dualSwapped;
      const pipBoxClass = `absolute ${PIP_CORNER_CLASSES[pipCorner]} z-20 w-[42%] sm:w-[34%] max-w-[420px] aspect-video transition-all duration-200`;

      return (
        <div
          className={
            isPip
              ? `relative w-full ${fillScreen ? 'h-full bg-black' : 'aspect-video'}`
              : `w-full ${
                  fillScreen ? 'h-full grid grid-cols-1 md:grid-cols-2 gap-1 bg-black' : 'grid grid-cols-1 md:grid-cols-2 gap-3'
                }`
          }
        >
          <div
            key="dual-slot-1"
            className={
              isPip
                ? slot1IsMain
                  ? 'absolute inset-0 z-10'
                  : pipBoxClass
                : `${slot1IsMain ? 'order-1' : 'order-2'} min-w-0 min-h-0 ${fillScreen ? 'h-full' : ''}`
            }
          >
            <VideoPlayer
              channel={primaryChannel}
              epg={primaryEpg}
              sourceIndex={primarySourceIndex}
              isFavorite={Boolean(primaryChannel && favorites.includes(primaryChannel.id))}
              onSelectSource={setPrimarySourceIndex}
              onPrevChannel={() => stepChannelForSlot(1, -1, true)}
              onNextChannel={() => stepChannelForSlot(1, 1, true)}
              onLastChannel={slot1IsMain && previousChannelId ? handleLastChannelToggle : undefined}
              onToggleFavorite={toggleFavorite}
              volume={volume}
              onVolumeChange={setVolume}
              fillScreen={isPip ? true : fillScreen}
              hudCommand={activeSlot === 1 ? hudCommand : null}
              onHudVisibilityChange={activeSlot === 1 ? setHudVisible : undefined}
              blockToolbarKeys={leftDrawerOpen || playlistModalOpen}
              onOpenChannelList={fillScreen ? () => setLeftDrawerOpen(true) : undefined}
              onOpenSettings={isPip && slot1IsMain && fillScreen ? () => setPlaylistModalOpen(true) : undefined}
              onToggleDualMode={isPip && slot1IsMain && fillScreen ? toggleDualMode : undefined}
              compact={!isPip || !slot1IsMain}
              isPipOverlay={isPip && !slot1IsMain}
              dualMode
              dualLayout={dualLayout}
              aspectMode={aspectMode}
              inSystemPip={inSystemPip}
              onToggleDualLayout={toggleDualLayout}
              onCyclePipCorner={isPip && !slot1IsMain ? cyclePipCorner : undefined}
              slotLabel={slot1IsMain ? 'Màn hình 1' : isPip ? 'Màn 2' : 'Màn hình 2'}
              isSelectedSlot={activeSlot === 1}
              externalMuted={audioSlot !== 1}
              onSelectSlot={() => selectDualSlot(1, false)}
              onAudioFocus={() => setAudioSlot(1)}
              onSwapSlot={swapDualChannels}
              onCloseSlot={() => closeDualSlot(1)}
            />
          </div>

          <div
            key="dual-slot-2"
            className={
              isPip
                ? slot2IsMain
                  ? 'absolute inset-0 z-10'
                  : pipBoxClass
                : `${slot2IsMain ? 'order-1' : 'order-2'} min-w-0 min-h-0 ${fillScreen ? 'h-full' : ''}`
            }
          >
            <VideoPlayer
              channel={secondaryChannel}
              epg={secondaryEpg}
              sourceIndex={secondarySourceIndex}
              isFavorite={Boolean(secondaryChannel && favorites.includes(secondaryChannel.id))}
              onSelectSource={setSecondarySourceIndex}
              onPrevChannel={() => stepChannelForSlot(2, -1, true)}
              onNextChannel={() => stepChannelForSlot(2, 1, true)}
              onLastChannel={slot2IsMain && previousChannelId ? handleLastChannelToggle : undefined}
              onToggleFavorite={toggleFavorite}
              volume={volume}
              onVolumeChange={setVolume}
              fillScreen={isPip ? true : fillScreen}
              hudCommand={activeSlot === 2 ? hudCommand : null}
              onHudVisibilityChange={activeSlot === 2 ? setHudVisible : undefined}
              blockToolbarKeys={leftDrawerOpen || playlistModalOpen}
              onOpenChannelList={fillScreen ? () => setLeftDrawerOpen(true) : undefined}
              onOpenSettings={isPip && slot2IsMain && fillScreen ? () => setPlaylistModalOpen(true) : undefined}
              onToggleDualMode={isPip && slot2IsMain && fillScreen ? toggleDualMode : undefined}
              compact={!isPip || !slot2IsMain}
              isPipOverlay={isPip && !slot2IsMain}
              dualMode
              dualLayout={dualLayout}
              startupDelayMs={260}
              aspectMode={aspectMode}
              inSystemPip={inSystemPip}
              onToggleDualLayout={toggleDualLayout}
              onCyclePipCorner={isPip && !slot2IsMain ? cyclePipCorner : undefined}
              slotLabel={slot2IsMain ? 'Màn hình 1' : isPip ? 'Màn 2' : 'Màn hình 2'}
              isSelectedSlot={activeSlot === 2}
              externalMuted={audioSlot !== 2}
              onSelectSlot={() => selectDualSlot(2, false)}
              onAudioFocus={() => setAudioSlot(2)}
              onSwapSlot={swapDualChannels}
              onCloseSlot={() => closeDualSlot(2)}
            />
          </div>
        </div>
      );
    }

    return (
      <VideoPlayer
        channel={primaryChannel}
        epg={primaryEpg}
        sourceIndex={primarySourceIndex}
        isFavorite={Boolean(primaryChannel && favorites.includes(primaryChannel.id))}
        onSelectSource={setPrimarySourceIndex}
        onPrevChannel={() => stepChannelForSlot(1, -1, true)}
        onNextChannel={() => stepChannelForSlot(1, 1, true)}
        onLastChannel={previousChannelId ? handleLastChannelToggle : undefined}
        onToggleFavorite={toggleFavorite}
        volume={volume}
        onVolumeChange={setVolume}
        fillScreen={fillScreen}
        useNativeExo={useExoPlayer}
        hudCommand={hudCommand}
        onHudVisibilityChange={setHudVisible}
        blockToolbarKeys={leftDrawerOpen || playlistModalOpen}
        onOpenChannelList={fillScreen ? () => setLeftDrawerOpen(true) : undefined}
        onOpenSettings={fillScreen ? () => setPlaylistModalOpen(true) : undefined}
        onToggleDualMode={fillScreen ? toggleDualMode : undefined}
        aspectMode={aspectMode}
        inSystemPip={inSystemPip}
        dualMode={false}
      />
    );
  };

  const osdEpg = isTv ? null : getChannelEpg(epgStore, channelOsd, nowMs);

  return (
    <div
      className="h-screen w-screen flex flex-col text-slate-100 overflow-hidden relative"
      {...touchHandlers}
    >
      {/* Tablet Brightness Dimming Layer (#6) */}
      {brightness < 0.99 && (
        <div
          className="fixed inset-0 z-35 pointer-events-none bg-black transition-opacity duration-100"
          style={{ opacity: Math.max(0, 1 - brightness) }}
        />
      )}

      {/* === FULL-SCREEN TV, TABLET & ANDROID SYSTEM PIP EXPERIENCE === */}
      {fullscreenTvMode || inSystemPip ? (
        <div className="relative w-full h-full overflow-hidden">
          {renderVideoStage(true)}

          {/* Exit Fullscreen TV Mode button for Desktop users testing TV mode */}
          {!isTvOrTablet && !leftDrawerOpen && !inSystemPip && (
            <button
              type="button"
              onClick={() => setFullscreenTvMode(false)}
              title="Thoát chế độ Toàn màn hình TV"
              className="fixed top-4 right-4 z-20 p-2 rounded-xl bg-black/55 hover:bg-white/20 border border-white/15 text-slate-200 backdrop-blur-md cursor-pointer"
            >
              <Minimize2 className="w-4 h-4" />
            </button>
          )}

          {/* Left Slide-Over Channel Drawer (keep live video background sharp & un-dimmed) */}
          {leftDrawerOpen && (
            <div
              className="fixed inset-0 z-30 flex bg-transparent"
              onClick={() => setLeftDrawerOpen(false)}
            >
              <div className="h-full" onClick={(e) => e.stopPropagation()}>
                {renderChannelListPanel(true)}
              </div>
            </div>
          )}
        </div>
      ) : (
        /* === STANDARD DESKTOP / PHONE LAYOUT === */
        <>
          <header className="relative z-20 shrink-0 h-13 px-3 sm:px-5 border-b border-white/[0.07] bg-[#0c0f16]/90 backdrop-blur-xl flex items-center justify-between gap-2.5">
            <div className="flex items-center gap-2.5 shrink-0">
              <div className="w-8 h-8 rounded-xl bg-gradient-to-br from-rose-600 to-amber-500 flex items-center justify-center shadow-lg shadow-rose-950/50">
                <Tv className="w-4 h-4 text-white" />
              </div>
              <div className="leading-tight flex items-center gap-1.5">
                <h1 className="text-base font-extrabold tracking-tight text-white">
                  VNTV<span className="text-rose-400">Online</span>
                </h1>
                <span className="hidden sm:inline-flex px-1.5 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/30 text-[10px] font-bold text-emerald-300">
                  {channels.length} KÊNH
                </span>
              </div>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => setFullscreenTvMode(true)}
                title="Chế độ Toàn màn hình TV / Máy tính bảng"
                className="tv-focus inline-flex items-center gap-1.5 h-8 px-3 rounded-xl bg-white/[0.06] hover:bg-white/[0.14] border border-white/10 text-xs font-semibold text-slate-100 cursor-pointer"
              >
                <Maximize2 className="w-3.5 h-3.5 text-amber-400" />
                <span className="hidden sm:inline">Chế độ TV / Full</span>
              </button>

              <button
                type="button"
                onClick={toggleDualMode}
                title="Xem 2 kênh cùng lúc (Phím D)"
                className={`tv-focus inline-flex items-center gap-1.5 h-8 px-3 rounded-xl border text-xs font-semibold cursor-pointer ${
                  dualMode
                    ? 'bg-gradient-to-r from-rose-600 to-amber-600 border-rose-400/70 text-white'
                    : 'bg-white/[0.06] hover:bg-white/[0.14] border-white/10 text-slate-200'
                }`}
              >
                {dualMode ? <Square className="w-3.5 h-3.5" /> : <Columns2 className="w-3.5 h-3.5 text-rose-400" />}
                <span>{dualMode ? '1 Kênh' : '2 Kênh'}</span>
              </button>

              {dualMode && (
                <button
                  type="button"
                  onClick={toggleDualLayout}
                  title="Chuyển bố cục 50/50 ↔ PiP góc"
                  className="tv-focus inline-flex items-center gap-1 h-8 px-2.5 rounded-xl bg-white/[0.06] hover:bg-white/[0.14] border border-white/10 text-xs font-semibold text-amber-300 cursor-pointer"
                >
                  <PictureInPicture2 className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">{dualLayout === 'split' ? 'PiP' : '50/50'}</span>
                </button>
              )}

              <button
                type="button"
                onClick={handleSyncRemote}
                disabled={syncState === 'syncing'}
                title="Cập nhật danh sách kênh mới nhất"
                className="tv-focus inline-flex items-center gap-1.5 h-8 px-2.5 rounded-xl bg-white/[0.06] hover:bg-white/[0.14] border border-white/10 text-xs font-medium text-slate-200 cursor-pointer disabled:opacity-50"
              >
                {syncState === 'syncing' ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-rose-400" />
                ) : syncState === 'done' ? (
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                ) : (
                  <CloudDownload className="w-3.5 h-3.5 text-amber-400" />
                )}
                <span className="hidden md:inline">{syncMessage || 'Cập nhật'}</span>
              </button>

              <button
                type="button"
                onClick={() => setPlaylistModalOpen(true)}
                title="Cấu hình nguồn M3U & Hệ thống"
                className="tv-focus inline-flex items-center gap-1.5 h-8 px-2.5 rounded-xl bg-white/[0.06] hover:bg-white/[0.14] border border-white/10 text-xs font-medium text-slate-200 cursor-pointer"
              >
                <Settings className="w-3.5 h-3.5 text-sky-400" />
                <span className="hidden sm:inline">Cấu hình</span>
              </button>
            </div>
          </header>

          <main className="relative z-10 flex-1 min-h-0 flex flex-col-reverse lg:flex-row bg-[#090b10]">
            <aside className="flex-1 lg:flex-none min-h-0 lg:w-[360px] xl:w-[390px]">
              {renderChannelListPanel(false)}
            </aside>

            <section className="shrink-0 lg:flex-1 lg:min-w-0 p-2.5 sm:p-4 lg:p-5 flex flex-col justify-center overflow-y-auto thin-scroll">
              <div className={`w-full mx-auto space-y-3 ${dualMode ? 'max-w-[1550px]' : 'max-w-5xl'}`}>
                {renderVideoStage(false)}
              </div>
            </section>
          </main>
        </>
      )}

      {/* === NUMERIC CHANNEL ZAP OSD (0-9 on Remote / Keyboard) (#2) === */}
      {numberBuffer && (
        <div className="fixed top-6 left-1/2 -translate-x-1/2 z-40 pointer-events-none px-6 py-3 rounded-2xl bg-black/88 border border-rose-500/50 backdrop-blur-xl shadow-2xl text-center">
          <p className="text-[11px] text-slate-400 uppercase tracking-wider font-semibold">Chuyển nhanh kênh</p>
          <p className="text-3xl font-mono font-extrabold tracking-widest text-white mt-0.5">
            {numberBuffer.padEnd(3, '_')}
          </p>
          {(() => {
            const preview = channels.find((c) => c.number === parseInt(numberBuffer, 10));
            return preview ? <p className="text-xs text-amber-300 font-semibold mt-1">{preview.title}</p> : null;
          })()}
        </div>
      )}

      {/* === VOLUME OSD TOAST (← / → or Right-side Touch Drag) === */}
      {volumeOsd !== null && (
        <div className="fixed bottom-12 left-1/2 -translate-x-1/2 z-40 pointer-events-none px-5 py-3 rounded-2xl bg-black/82 border border-white/15 backdrop-blur-xl shadow-2xl flex items-center gap-3.5 min-w-[230px]">
          {volumeOsd === 0 ? (
            <VolumeX className="w-5 h-5 text-rose-400 shrink-0" />
          ) : (
            <Volume2 className="w-5 h-5 text-emerald-400 shrink-0" />
          )}
          <div className="flex-1">
            <div className="flex items-center justify-between text-xs font-bold text-white mb-1">
              <span>Âm lượng</span>
              <span className="font-mono">{volumeOsd}%</span>
            </div>
            <div className="w-full h-2 rounded-full bg-white/15 overflow-hidden">
              <div
                className="h-full rounded-full bg-gradient-to-r from-rose-500 to-amber-400 transition-all duration-150"
                style={{ width: `${volumeOsd}%` }}
              />
            </div>
          </div>
        </div>
      )}

      {/* === BRIGHTNESS OSD TOAST (Left-side Touch Drag on Tablet) (#6) === */}
      {brightnessOsd !== null && (
        <div className="fixed bottom-12 left-1/2 -translate-x-1/2 z-40 pointer-events-none px-5 py-3 rounded-2xl bg-black/82 border border-white/15 backdrop-blur-xl shadow-2xl flex items-center gap-3.5 min-w-[230px]">
          <Sun className="w-5 h-5 text-amber-400 shrink-0" />
          <div className="flex-1">
            <div className="flex items-center justify-between text-xs font-bold text-white mb-1">
              <span>Độ sáng</span>
              <span className="font-mono">{brightnessOsd}%</span>
            </div>
            <div className="w-full h-2 rounded-full bg-white/15 overflow-hidden">
              <div
                className="h-full rounded-full bg-gradient-to-r from-amber-500 to-yellow-300 transition-all duration-150"
                style={{ width: `${brightnessOsd}%` }}
              />
            </div>
          </div>
        </div>
      )}

      {/* === DUAL-SCREEN ACTIVE SLOT OSD (↑ / ↓ switches between Screen 1 & Screen 2) === */}
      {slotOsd && dualMode && (
        <div className="fixed bottom-8 left-1/2 -translate-x-1/2 z-40 pointer-events-none px-5 py-2.5 rounded-2xl bg-black/86 border border-rose-500/45 backdrop-blur-xl shadow-2xl flex items-center gap-3 max-w-md">
          <span className="px-2.5 py-1 rounded-xl bg-rose-600 text-white text-xs font-extrabold uppercase shrink-0">
            Màn hình {slotOsd.slot}
          </span>
          <div className="min-w-0">
            <p className="text-sm font-bold text-white leading-tight truncate">{slotOsd.title}</p>
            <p className="text-[11px] text-slate-300 mt-0.5 truncate">
              OK: Chọn kênh · MENU: Thanh công cụ · ↑↓: Đổi màn
            </p>
          </div>
        </div>
      )}

      {/* === CHANNEL ZAP OSD TOAST (TV CH+/CH-/Numeric zap only — never overlaps visible bottom toolbar or mobile fullscreen) === */}
      {channelOsd && !hudVisible && device !== 'phone' && device !== 'tablet' && (
        <div className="fixed bottom-8 left-1/2 -translate-x-1/2 z-40 pointer-events-none px-5 py-3 rounded-2xl bg-black/86 border border-white/15 backdrop-blur-xl shadow-2xl flex items-center gap-3 max-w-md">
          <span className="px-2.5 py-1 rounded-xl bg-rose-600 text-white font-mono text-sm font-extrabold shrink-0">
            {String(channelOsd.number).padStart(2, '0')}
          </span>
          <div className="min-w-0">
            <p className="text-sm font-bold text-white leading-tight truncate">{channelOsd.title}</p>
            <p className="text-[11px] text-amber-300/90 mt-0.5 truncate">
              {osdEpg?.current ? osdEpg.current.title : `${channelOsd.sources.length} nguồn phát`}
            </p>
          </div>
        </div>
      )}

      {/* === QUICK TOAST OSD (Aspect Ratio, Sleep Timer set/warning) === */}
      {quickToast && !inSystemPip && (
        <div className="fixed top-6 left-1/2 -translate-x-1/2 z-50 pointer-events-none px-4 py-2 rounded-2xl bg-black/88 border border-white/15 shadow-2xl text-xs sm:text-sm font-semibold text-white">
          {quickToast}
        </div>
      )}

      {/* === WEB SLEEP TIMER EXPIRED OVERLAY === */}
      {sleepTriggered && (
        <div className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-[#090b10]/96 p-6 text-center">
          <div className="w-14 h-14 rounded-2xl bg-amber-500/15 border border-amber-400/35 flex items-center justify-center text-amber-300 mb-3">
            <Moon className="w-7 h-7" />
          </div>
          <h2 className="text-lg font-bold text-white mb-1">Đã hết thời gian hẹn giờ tắt</h2>
          <p className="text-xs sm:text-sm text-slate-400 mb-5">
            Phát sóng đã được tạm dừng tự động.
          </p>
          <button
            type="button"
            onClick={() => {
              setSleepTriggered(false);
              document.querySelectorAll('video').forEach((v) => {
                void v.play().catch(() => {});
              });
            }}
            className="tv-focus px-5 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-sm font-bold cursor-pointer"
          >
            Tiếp tục xem
          </button>
        </div>
      )}

      {/* === DOUBLE-BACK EXIT PROMPT OSD (Google TV / Android) === */}
      {exitHintVisible && (
        <div className="fixed bottom-14 left-1/2 -translate-x-1/2 z-50 pointer-events-none px-5 py-2.5 rounded-2xl bg-black/90 border border-rose-500/50 backdrop-blur-xl shadow-2xl text-sm font-semibold text-white">
          Bấm nút <span className="text-rose-400 font-bold">Quay lại (Back)</span> lần nữa để thoát ứng dụng
        </div>
      )}

      {/* === AUTO APP UPDATE PROGRESS BANNER (Android Phone / Tablet / Google TV) === */}
      {appUpdateInfo?.hasUpdate && !updateBannerDismissed && !playlistModalOpen && (
        <div className="fixed top-4 left-1/2 -translate-x-1/2 z-50 w-[92vw] max-w-md px-4 py-3 rounded-2xl bg-[#0e1422]/95 border border-emerald-400/45 backdrop-blur-2xl shadow-2xl space-y-2">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="text-xs sm:text-sm font-bold text-emerald-300 flex items-center gap-1.5">
                {appUpdateProgress?.status === 'downloading' ? (
                  <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                ) : (
                  <CloudDownload className="w-4 h-4 shrink-0" />
                )}
                <span>Phiên bản mới v{appUpdateInfo.latestVersion}</span>
              </p>
              <p className="text-[11px] text-slate-300 mt-0.5 leading-snug">
                {appUpdateProgress?.status === 'downloading'
                  ? `Đang tự động tải bản cập nhật... ${appUpdateProgress.progress > 0 ? `${appUpdateProgress.progress}%` : ''}`
                  : appUpdateProgress?.status === 'installing'
                    ? 'Tải xong! Đang mở trình cài đặt Android...'
                    : appUpdateProgress?.status === 'permission_required'
                      ? appUpdateProgress.message ||
                        'Vui lòng bật quyền "Cài đặt ứng dụng không xác định", app sẽ tự cài khi quay lại.'
                      : appUpdateProgress?.status === 'error'
                        ? appUpdateProgress.message || 'Không thể tải bản cập nhật.'
                        : appUpdateInfo.changelog || 'Đang chuẩn bị cập nhật ứng dụng...'}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setUpdateBannerDismissed(true)}
              aria-label="Đóng thông báo cập nhật"
              className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 cursor-pointer shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {(appUpdateProgress?.status === 'downloading' || appUpdateProgress?.status === 'installing') && (
            <div className="w-full h-1.5 rounded-full bg-white/15 overflow-hidden">
              <div
                className="h-full rounded-full bg-gradient-to-r from-emerald-500 to-teal-300 transition-all duration-200"
                style={{ width: `${Math.max(8, appUpdateProgress.progress || 0)}%` }}
              />
            </div>
          )}

          {appUpdateProgress?.status === 'error' && (
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => void startAppUpdateDownload(appUpdateInfo)}
                className="tv-focus px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold cursor-pointer"
              >
                Thử tải lại
              </button>
            </div>
          )}
        </div>
      )}

      {/* === STARTUP INTERNET CHANNEL SYNC TOAST === */}
      {startupSyncBanner && !playlistModalOpen && !(appUpdateInfo?.hasUpdate && !updateBannerDismissed) && (
        <div className="fixed top-4 left-1/2 -translate-x-1/2 z-40 pointer-events-none px-4 py-2 rounded-full bg-[#101624]/88 border border-white/15 backdrop-blur-xl shadow-xl flex items-center gap-2 text-xs font-semibold text-slate-100">
          {syncState === 'syncing' ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin text-amber-400 shrink-0" />
          ) : (
            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
          )}
          <span>{startupSyncBanner}</span>
        </div>
      )}

      {/* Unified Settings, Custom M3U, PIN Lock, QR Sync & Cloud Update Modal */}
      <CustomPlaylistModal
        open={playlistModalOpen}
        playlists={customPlaylists}
        privateUnlocked={adultUnlocked}
        useExoPlayer={useExoPlayer}
        autoSyncOnStartup={autoSyncOnStartup}
        autoAppUpdate={autoAppUpdate}
        syncState={syncState}
        aspectMode={aspectMode}
        sleepRemainingMin={sleepRemainingMin}
        onSelectAspectMode={handleSelectAspectMode}
        onSetSleepMinutes={handleSetSleepMinutes}
        onToggleExoPlayer={handleToggleExoPlayer}
        onToggleAutoSync={handleToggleAutoSync}
        onToggleAutoAppUpdate={handleToggleAutoAppUpdate}
        onSyncRemoteNow={handleSyncRemote}
        onClose={() => setPlaylistModalOpen(false)}
        onAddPlaylist={handleAddCustomPlaylist}
        onDeletePlaylist={handleDeleteCustomPlaylist}
        onToggleUnlockPrivate={handleToggleUnlockFromModal}
        onUpdatePin={handleSetPin}
      />
    </div>
  );
}

export default App;
