import { Capacitor, CapacitorHttp, registerPlugin, type PluginListenerHandle } from '@capacitor/core';

export const APP_VERSION = '3.0.1';
export const APP_VERSION_CODE = 4;

const UPDATE_URL_KEY = 'vntvonline_update_manifest_url_v2';
const AUTO_UPDATE_KEY = 'vntvonline_auto_app_update_v1';

export const DEFAULT_UPDATE_MANIFEST_URL =
  'https://raw.githubusercontent.com/vuxhenry/VNTVOnline/main/public/version.json';

export type UpdateDownloadStatus = 'idle' | 'downloading' | 'installing' | 'permission_required' | 'error';

export interface UpdateProgressEvent {
  status: UpdateDownloadStatus;
  progress: number;
  downloadedBytes?: number;
  totalBytes?: number;
  message?: string;
}

export interface AppUpdaterPlugin {
  getAppVersion(): Promise<{ versionName: string; versionCode: number }>;
  canRequestPackageInstalls(): Promise<{ allowed: boolean }>;
  openInstallPermissionSettings(): Promise<void>;
  downloadAndInstall(options: { url: string }): Promise<{ status: UpdateDownloadStatus }>;
  addListener(
    eventName: 'updateProgress',
    listenerFunc: (data: UpdateProgressEvent) => void
  ): Promise<PluginListenerHandle>;
}

export const AppUpdater = registerPlugin<AppUpdaterPlugin>('AppUpdater');

export interface UpdateInfo {
  hasUpdate: boolean;
  currentVersion: string;
  currentVersionCode: number;
  latestVersion: string;
  latestVersionCode: number;
  apkUrl?: string;
  changelog?: string;
}

export function isNativeAndroidUpdaterSupported(): boolean {
  return Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';
}

export function getUpdateManifestUrl(): string {
  try {
    const saved = localStorage.getItem(UPDATE_URL_KEY);
    if (saved !== null) return saved;
  } catch {}
  return DEFAULT_UPDATE_MANIFEST_URL;
}

export function saveUpdateManifestUrl(url: string): void {
  try {
    if (url.trim()) localStorage.setItem(UPDATE_URL_KEY, url.trim());
    else localStorage.removeItem(UPDATE_URL_KEY);
  } catch {}
}

export function getAutoCheckAppUpdate(): boolean {
  if (!isNativeAndroidUpdaterSupported()) return false;
  try {
    const val = localStorage.getItem(AUTO_UPDATE_KEY);
    return val === null ? true : val === 'true';
  } catch {
    return true;
  }
}

export function setAutoCheckAppUpdate(enabled: boolean): void {
  try {
    localStorage.setItem(AUTO_UPDATE_KEY, String(enabled));
  } catch {}
}

export async function getInstalledAppVersion(): Promise<{ versionName: string; versionCode: number }> {
  if (isNativeAndroidUpdaterSupported()) {
    try {
      const info = await AppUpdater.getAppVersion();
      if (info?.versionName && typeof info.versionCode === 'number') {
        return info;
      }
    } catch {}
  }
  return { versionName: APP_VERSION, versionCode: APP_VERSION_CODE };
}

function compareSemver(a: string, b: string): number {
  const pa = a.replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = b.replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  }
  return 0;
}

function withCacheBuster(url: string): string {
  const sep = url.includes('?') ? '&' : '?';
  return `${url}${sep}t=${Date.now()}`;
}

export async function checkAppUpdate(manifestUrl: string): Promise<UpdateInfo> {
  const installed = await getInstalledAppVersion();

  if (!manifestUrl || !manifestUrl.startsWith('http')) {
    return {
      hasUpdate: false,
      currentVersion: installed.versionName,
      currentVersionCode: installed.versionCode,
      latestVersion: installed.versionName,
      latestVersionCode: installed.versionCode
    };
  }

  const fetchUrl = withCacheBuster(manifestUrl);
  let payload: Record<string, unknown> = {};
  if (Capacitor.isNativePlatform()) {
    const res = await CapacitorHttp.get({
      url: fetchUrl,
      headers: { 'Cache-Control': 'no-cache' }
    });
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`HTTP ${res.status}`);
    }
    payload = typeof res.data === 'string' ? JSON.parse(res.data) : (res.data as Record<string, unknown>);
  } else {
    const res = await fetch(fetchUrl, { cache: 'no-cache' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    payload = (await res.json()) as Record<string, unknown>;
  }

  const latestVersion = String(payload.version || installed.versionName);
  const latestVersionCode = Number(payload.versionCode || installed.versionCode);
  const hasUpdate =
    latestVersionCode > installed.versionCode || compareSemver(latestVersion, installed.versionName) > 0;

  return {
    hasUpdate,
    currentVersion: installed.versionName,
    currentVersionCode: installed.versionCode,
    latestVersion,
    latestVersionCode,
    apkUrl: payload.apkUrl ? String(payload.apkUrl) : undefined,
    changelog: payload.changelog ? String(payload.changelog) : undefined
  };
}

export async function downloadAndInstallApk(
  apkUrl: string,
  onProgress?: (ev: UpdateProgressEvent) => void
): Promise<{ status: UpdateDownloadStatus }> {
  if (!isNativeAndroidUpdaterSupported()) {
    window.open(apkUrl, '_blank', 'noopener,noreferrer');
    return { status: 'installing' };
  }

  let handle: PluginListenerHandle | null = null;
  if (onProgress) {
    handle = await AppUpdater.addListener('updateProgress', (ev) => {
      onProgress(ev);
    });
  }

  try {
    const res = await AppUpdater.downloadAndInstall({ url: withCacheBuster(apkUrl) });
    return { status: res?.status || 'installing' };
  } finally {
    // Keep listener briefly if waiting for unknown-sources permission return; remove otherwise
    if (handle) {
      const h = handle;
      window.setTimeout(() => {
        void h.remove();
      }, 15000);
    }
  }
}
