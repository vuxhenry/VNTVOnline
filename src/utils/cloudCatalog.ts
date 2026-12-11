import { Capacitor, CapacitorHttp } from '@capacitor/core';
import type { CatalogData, Channel } from '../types';
import { buildProxyUrl } from './streamResolver';
import { sortChannelsByCategory } from './channelSort';

const CLOUD_CATALOG_URL_KEY = 'vntvonline_cloud_catalog_url_v2';
const CLOUD_CATALOG_CACHE_KEY = 'vntvonline_cloud_catalog_cache_v3_4';
const AUTO_SYNC_STARTUP_KEY = 'vntvonline_auto_sync_startup_v1';

export const DEFAULT_CLOUD_CATALOG_URL =
  'https://raw.githubusercontent.com/vuxhenry/VNTVOnline/main/public/channels.json';

export function getAutoSyncOnStartup(): boolean {
  try {
    const raw = localStorage.getItem(AUTO_SYNC_STARTUP_KEY);
    return raw === null ? true : raw === 'true';
  } catch {
    return true;
  }
}

export function setAutoSyncOnStartup(enabled: boolean): void {
  try {
    localStorage.setItem(AUTO_SYNC_STARTUP_KEY, String(enabled));
  } catch {}
}

export function saveCachedCloudChannels(channels: Channel[]): void {
  if (!Array.isArray(channels) || channels.length === 0) return;
  try {
    localStorage.setItem(
      CLOUD_CATALOG_CACHE_KEY,
      JSON.stringify({ channels, updatedAt: Date.now() })
    );
  } catch {}
}

export function getSavedCloudCatalogUrl(): string {
  try {
    const saved = localStorage.getItem(CLOUD_CATALOG_URL_KEY);
    if (saved !== null) return saved;
  } catch {}
  return DEFAULT_CLOUD_CATALOG_URL;
}

export function saveCloudCatalogUrl(url: string): void {
  try {
    if (url.trim()) localStorage.setItem(CLOUD_CATALOG_URL_KEY, url.trim());
    else localStorage.removeItem(CLOUD_CATALOG_URL_KEY);
  } catch {}
}

export function loadCachedCloudChannels(): Channel[] | null {
  try {
    const raw = localStorage.getItem(CLOUD_CATALOG_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { channels?: Channel[]; updatedAt?: number };
    if (Array.isArray(parsed.channels) && parsed.channels.length > 0) {
      return sortChannelsByCategory(parsed.channels);
    }
  } catch {}
  return null;
}

export async function fetchCloudCatalog(url: string): Promise<Channel[]> {
  if (!url || !url.startsWith('http')) {
    throw new Error('URL Cloud Catalog không hợp lệ');
  }

  let data: CatalogData | null = null;
  if (Capacitor.isNativePlatform()) {
    const res = await CapacitorHttp.get({ url, connectTimeout: 8000, readTimeout: 10000 });
    data = typeof res.data === 'string' ? (JSON.parse(res.data) as CatalogData) : (res.data as CatalogData);
  } else {
    let res: Response;
    try {
      res = await fetch(url, { cache: 'no-cache' });
      if (!res.ok) throw new Error('direct fail');
    } catch {
      res = await fetch(buildProxyUrl(url));
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    data = (await res.json()) as CatalogData;
  }

  if (!data || !Array.isArray(data.channels) || data.channels.length === 0) {
    throw new Error('Tệp Cloud Catalog không chứa danh sách kênh hợp lệ.');
  }

  const sorted = sortChannelsByCategory(data.channels);
  saveCachedCloudChannels(sorted);

  return sorted;
}
