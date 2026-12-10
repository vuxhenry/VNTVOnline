import { Capacitor, CapacitorHttp } from '@capacitor/core';

export const APP_VERSION = '3.0.0';
export const APP_VERSION_CODE = 3;

const UPDATE_URL_KEY = 'vntvonline_update_manifest_url_v2';

export const DEFAULT_UPDATE_MANIFEST_URL =
  'https://raw.githubusercontent.com/vuxhenry/VNTVOnline/main/public/version.json';

export interface UpdateInfo {
  hasUpdate: boolean;
  currentVersion: string;
  latestVersion: string;
  latestVersionCode: number;
  apkUrl?: string;
  changelog?: string;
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

function compareSemver(a: string, b: string): number {
  const pa = a.replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = b.replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  }
  return 0;
}

export async function checkAppUpdate(manifestUrl: string): Promise<UpdateInfo> {
  if (!manifestUrl || !manifestUrl.startsWith('http')) {
    return {
      hasUpdate: false,
      currentVersion: APP_VERSION,
      latestVersion: APP_VERSION,
      latestVersionCode: APP_VERSION_CODE
    };
  }

  let payload: Record<string, unknown> = {};
  if (Capacitor.isNativePlatform()) {
    const res = await CapacitorHttp.get({ url: manifestUrl });
    payload = typeof res.data === 'string' ? JSON.parse(res.data) : (res.data as Record<string, unknown>);
  } else {
    const res = await fetch(manifestUrl, { cache: 'no-cache' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    payload = (await res.json()) as Record<string, unknown>;
  }

  const latestVersion = String(payload.version || APP_VERSION);
  const latestVersionCode = Number(payload.versionCode || APP_VERSION_CODE);
  const hasUpdate = latestVersionCode > APP_VERSION_CODE || compareSemver(latestVersion, APP_VERSION) > 0;

  return {
    hasUpdate,
    currentVersion: APP_VERSION,
    latestVersion,
    latestVersionCode,
    apkUrl: payload.apkUrl ? String(payload.apkUrl) : undefined,
    changelog: payload.changelog ? String(payload.changelog) : undefined
  };
}
