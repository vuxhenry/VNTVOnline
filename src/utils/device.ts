export type DeviceFormFactor = 'tv' | 'tablet' | 'desktop' | 'phone';

declare global {
  interface Window {
    VNTVNative?: {
      getDeviceType?: () => string;
      adjustSystemVolume?: (direction: number) => number;
      getQrSyncUrl?: () => string;
      pollQrSyncItems?: () => string;
      getSavedPin?: () => string;
      savePin?: (pin: string) => void;
      showSoftKeyboard?: () => void;
      showSoftKeyboardAt?: (cssX: number, cssY: number) => void;
      hideSoftKeyboard?: () => void;
      setTextInputActive?: (active: boolean) => void;
      setOverlayOpen?: (open: boolean) => void;
      setPlaybackActive?: (active: boolean) => void;
      isSystemPipSupported?: () => boolean;
      enterSystemPip?: () => boolean;
      exitApp?: () => void;
    };
  }
}

export function detectDeviceFormFactor(): DeviceFormFactor {
  if (typeof window === 'undefined') return 'desktop';

  // 1. Native Android / Google TV bridge from MainActivity
  const nativeType = window.VNTVNative?.getDeviceType?.();
  if (nativeType === 'tv' || nativeType === 'tablet' || nativeType === 'phone') {
    return nativeType;
  }

  const ua = navigator.userAgent || '';

  // 2. Native UA marker injected by MainActivity
  const uaMarker = ua.match(/VNTVDevice\/(tv|tablet|phone)/i);
  if (uaMarker) {
    return uaMarker[1].toLowerCase() as DeviceFormFactor;
  }

  // 3. Google TV / Android TV / Smart TV detection
  if (/Android TV|GoogleTV|BRAVIA|AFT[A-Z0-9]|SMART-TV|SmartTV|Tizen|Web0S|MIBOX|SHIELD|Leanback|CrKey/i.test(ua)) {
    return 'tv';
  }

  const minDim = Math.min(window.innerWidth, window.innerHeight);
  const maxDim = Math.max(window.innerWidth, window.innerHeight);
  const hasTouch = navigator.maxTouchPoints > 0 || 'ontouchstart' in window;

  // 4. Tablet detection (iPad, Android Tablet without "Mobile", or coarse-pointer >= 600px)
  const isIpad = /iPad/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isAndroidTablet = /Android/i.test(ua) && !/Mobile/i.test(ua);
  const isTouchTabletViewport = hasTouch && minDim >= 600 && maxDim >= 800;
  if (isIpad || isAndroidTablet || /Tablet|PlayBook|Silk/i.test(ua) || isTouchTabletViewport) {
    return 'tablet';
  }

  // 5. Phone vs Desktop
  if (/Mobile|iPhone|iPod|Android/i.test(ua) || (hasTouch && maxDim < 800)) {
    return 'phone';
  }

  return 'desktop';
}

export function adjustNativeSystemVolume(direction: 1 | -1): number | null {
  try {
    const pct = window.VNTVNative?.adjustSystemVolume?.(direction);
    if (typeof pct === 'number' && pct >= 0) return pct;
  } catch {}
  return null;
}
