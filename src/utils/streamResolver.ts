import { Capacitor, CapacitorHttp } from '@capacitor/core';
import type { Channel, StreamSource } from '../types';
import { isAdultChannel, normalizeChannelCategory, sortChannelsByCategory } from './channelSort';
import { rankChannelSources } from './sourceQuality';

export interface ResolvedStream {
  url: string;
  type: 'hls' | 'dash' | 'audio' | 'direct';
  clearKeys?: Record<string, string>;
  headers?: Record<string, string>;
  needsProxy?: boolean;
}

/**
 * Wraps an upstream media URL through our built-in CORS & header proxy (/ __proxy).
 * Works both on Vite dev/preview server (Web) and Capacitor MainActivity WebViewClient (Android / Android TV).
 */
export function buildProxyUrl(targetUrl: string, headers?: Record<string, string>): string {
  if (!targetUrl || targetUrl.includes('/__proxy?')) return targetUrl;
  const params = new URLSearchParams();
  params.set('url', targetUrl);
  if (headers?.['User-Agent']) params.set('ua', headers['User-Agent']);
  if (headers?.['Referer']) params.set('ref', headers['Referer']);
  return `${window.location.origin}/__proxy?${params.toString()}`;
}

/**
 * Resolves a StreamSource into a directly playable media URL.
 * Handles dynamic VieON API sources transparently on both Web and Android (Capacitor).
 */
export async function resolveStreamSource(source: StreamSource, signal?: AbortSignal): Promise<ResolvedStream> {
  if (source.type !== 'vieon-api') {
    return {
      url: source.url,
      type: source.type,
      clearKeys: source.clearKeys,
      headers: source.headers,
      needsProxy: source.needsProxy
    };
  }

  const body = source.apiBody || '';
  let json: Record<string, unknown> | null = null;

  if (Capacitor.isNativePlatform()) {
    const res = await CapacitorHttp.post({
      url: source.url,
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded'
      },
      data: body,
      connectTimeout: 8000,
      readTimeout: 10000
    });
    json = typeof res.data === 'string' ? JSON.parse(res.data) : res.data;
  } else {
    const res = await fetch(source.url, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded'
      },
      body,
      signal
    });
    if (!res.ok) throw new Error(`VieON API HTTP ${res.status}`);
    json = await res.json();
  }

  const linkPlay = json?.link_play;
  let streamUrl = '';
  if (typeof linkPlay === 'string') {
    streamUrl = linkPlay;
  } else if (linkPlay && typeof linkPlay === 'object') {
    const lp = linkPlay as Record<string, unknown>;
    streamUrl = String(lp.hls_link_play || lp.dash_link_play || '');
  }

  if (!streamUrl) {
    throw new Error('Không lấy được link phát từ VieON');
  }

  // VieON HLS CDN does not send Access-Control-Allow-Origin, so route via /__proxy
  return {
    url: streamUrl,
    type: streamUrl.includes('.mpd') ? 'dash' : 'hls',
    needsProxy: true
  };
}

function base64UrlToHex(b64: string): string {
  const norm = b64.replace(/-/g, '+').replace(/_/g, '/');
  const pad = norm.length % 4 === 0 ? '' : '='.repeat(4 - (norm.length % 4));
  const binary = atob(norm + pad);
  let hex = '';
  for (let i = 0; i < binary.length; i++) {
    hex += binary.charCodeAt(i).toString(16).padStart(2, '0');
  }
  return hex.toLowerCase();
}

export function parseClearKey(rawKey: string): Record<string, string> | undefined {
  const trimmed = decodeURIComponent(rawKey.trim());
  const map: Record<string, string> = {};
  if (trimmed.startsWith('{')) {
    try {
      const jwk = JSON.parse(trimmed) as { keys?: Array<{ kid?: string; k?: string }> };
      for (const entry of jwk.keys || []) {
        if (entry.kid && entry.k) {
          map[base64UrlToHex(entry.kid)] = base64UrlToHex(entry.k);
        }
      }
    } catch {
      return undefined;
    }
  } else {
    for (const pair of trimmed.split(',')) {
      const [kid, key] = pair.split(':').map((s) => s.trim());
      if (kid && key) {
        const kidHex = /^[0-9a-fA-F]{32}$/.test(kid) ? kid.toLowerCase() : base64UrlToHex(kid);
        const keyHex = /^[0-9a-fA-F]{32}$/.test(key) ? key.toLowerCase() : base64UrlToHex(key);
        if (/^[0-9a-f]{32}$/.test(kidHex) && /^[0-9a-f]{32}$/.test(keyHex)) {
          map[kidHex] = keyHex;
        }
      }
    }
  }
  return Object.keys(map).length > 0 ? map : undefined;
}

function normalizeTitleKey(title: string, tvgId?: string): string {
  const ascii = title
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase();

  const vtvMatch = ascii.match(/^vtv\s*(\d+)(?:\s*(tay nam bo|tay nguyen|can tho))?/);
  if (vtvMatch) return `vtv${vtvMatch[1]}${(vtvMatch[2] || '').replace(/\s+/g, '')}`;
  const htvMatch = ascii.match(/^htv\s*(\d+|the thao|key)/);
  if (htvMatch) return `htv${htvMatch[1].replace(/[^a-z0-9]/g, '')}`;
  const sctvMatch = ascii.match(/^sctv\s*(\d+|phim)/);
  if (sctvMatch) return `sctv${sctvMatch[1]}`;

  if (tvgId) {
    const cleanTvg = tvgId.toLowerCase().replace(/\.vn$/, '').replace(/hd$/, '').replace(/[^a-z0-9]+/g, '');
    if (cleanTvg.length >= 3) return cleanTvg;
  }
  return ascii
    .replace(/\b(hd|fhd|sd|4k|vn|kenh)\b/g, '')
    .replace(/[^a-z0-9]+/g, '')
    .trim();
}

function normalizeRemoteCategory(group: string, title: string, fallbackCategory?: string): string {
  if (fallbackCategory) return fallbackCategory;
  return normalizeChannelCategory(group, title);
}

async function fetchTextResilient(url: string): Promise<string> {
  if (Capacitor.isNativePlatform()) {
    const res = await CapacitorHttp.get({ url, connectTimeout: 8000, readTimeout: 10000 });
    return typeof res.data === 'string' ? res.data : String(res.data || '');
  }
  try {
    const res = await fetch(url);
    if (res.ok) return await res.text();
  } catch {}
  // Fallback through /__proxy if remote M3U lacks CORS headers
  const proxied = await fetch(buildProxyUrl(url));
  if (!proxied.ok) throw new Error(`HTTP ${proxied.status}`);
  return await proxied.text();
}

export function parseM3UTextToChannels(
  text: string,
  options: {
    prefixId?: string;
    categoryOverride?: string;
    isPrivate?: boolean;
    startNumber?: number;
  } = {}
): Channel[] {
  const lines = text.split(/\r?\n/);
  const result: Channel[] = [];
  let pending: {
    title: string;
    tvgId: string;
    logo: string;
    group: string;
    headers: Record<string, string>;
    clearKeys?: Record<string, string>;
    manifestType?: string;
  } | null = null;

  let num = options.startNumber ?? 1;

  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;

    if (line.startsWith('#EXTINF:')) {
      const commaIdx = line.lastIndexOf(',');
      const meta = commaIdx >= 0 ? line.slice(0, commaIdx) : line;
      const title = (commaIdx >= 0 ? line.slice(commaIdx + 1) : '').replace(/^:+/, '').trim();
      const tvgId = (meta.match(/tvg-id="([^"]*)"/) || [])[1] || '';
      const logo = (meta.match(/tvg-logo="?([^"\s,]+)"?/) || [])[1] || '';
      const group = (meta.match(/group-title="?([^",]+)"?/) || [])[1] || 'Tùy chỉnh';
      pending = { title, tvgId, logo, group, headers: {} };
    } else if (line.startsWith('#EXTVLCOPT:http-user-agent=') && pending) {
      pending.headers['User-Agent'] = line.slice('#EXTVLCOPT:http-user-agent='.length).trim();
    } else if (line.startsWith('#EXTVLCOPT:http-referrer=') && pending) {
      pending.headers['Referer'] = line.slice('#EXTVLCOPT:http-referrer='.length).trim();
    } else if (line.startsWith('#KODIPROP:inputstream.adaptive.manifest_type=') && pending) {
      pending.manifestType = line.slice('#KODIPROP:inputstream.adaptive.manifest_type='.length).trim().toLowerCase();
    } else if (line.startsWith('#KODIPROP:inputstream.adaptive.license_key=') && pending) {
      pending.clearKeys = parseClearKey(line.slice('#KODIPROP:inputstream.adaptive.license_key='.length));
    } else if ((line.startsWith('http://') || line.startsWith('https://')) && pending) {
      if (pending.title && !pending.group.includes('LIVE EVENTS')) {
        const isDash = pending.manifestType === 'mpd' || line.toLowerCase().includes('.mpd') || Boolean(pending.clearKeys);
        const isAudio = line.includes('zeno.fm') || line.includes('musicradio.com') || line.endsWith('.aac') || line.endsWith('.mp3');
        const key = normalizeTitleKey(pending.title, pending.tvgId) || `ch${num}`;
        const hasCustomHeaders = Object.keys(pending.headers).length > 0;

        const isPrivateChannel = Boolean(
          options.isPrivate ||
            isAdultChannel({
              id: key,
              title: pending.title,
              category: pending.group,
              tvgId: pending.tvgId,
              sources: [{ url: line, type: isDash ? 'dash' : isAudio ? 'audio' : 'hls', label: '' }]
            })
        );

        result.push({
          number: num++,
          id: `${options.prefixId || 'm3u'}-${key}-${num}`,
          title: pending.title,
          tvgId: pending.tvgId,
          logo: pending.logo,
          category: isPrivateChannel
            ? options.categoryOverride || '🔒 Adult 18+'
            : normalizeRemoteCategory(pending.group, pending.title, options.categoryOverride),
          isPrivate: isPrivateChannel,
          sources: [
            {
              url: line,
              type: isDash ? 'dash' : isAudio ? 'audio' : 'hls',
              label: isDash ? (pending.clearKeys ? 'S1 · DASH DRM' : 'S1 · DASH') : isAudio ? 'S1 · Radio' : 'S1 · HLS',
              ...(pending.clearKeys ? { clearKeys: pending.clearKeys } : {}),
              ...(hasCustomHeaders ? { headers: pending.headers, needsProxy: true } : {})
            }
          ]
        });
      }
      pending = null;
    }
  }

  return result;
}

/**
 * Imports a user-provided custom M3U URL (including personal or PIN-locked 18+ playlists).
 */
export async function fetchCustomM3UPlaylist(
  url: string,
  playlistName: string,
  isPrivate: boolean,
  startNumber: number
): Promise<Channel[]> {
  const text = await fetchTextResilient(url);
  if (!text.includes('#EXTINF') && !text.includes('http')) {
    throw new Error('Nội dung không phải định dạng danh sách kênh M3U hợp lệ.');
  }
  const rawChannels = parseM3UTextToChannels(text, {
    prefixId: `custom-${Date.now().toString(36)}`,
    categoryOverride: isPrivate ? `🔒 ${playlistName}` : playlistName,
    isPrivate,
    startNumber
  });
  if (rawChannels.length === 0) {
    throw new Error('Không tìm thấy kênh hợp lệ trong đường dẫn M3U này.');
  }
  // Merge duplicate channel names inside the same custom M3U and rank their sources highest-quality first
  const deduped: Channel[] = [];
  const byKey = new Map<string, Channel>();
  for (const ch of rawChannels) {
    const k = normalizeTitleKey(ch.title, ch.tvgId);
    const existing = k ? byKey.get(k) : undefined;
    if (existing) {
      for (const s of ch.sources) {
        if (!existing.sources.some((x) => x.url === s.url)) {
          existing.sources.push(s);
        }
      }
      if (!existing.logo && ch.logo) existing.logo = ch.logo;
    } else {
      const cloned: Channel = { ...ch, sources: [...ch.sources] };
      deduped.push(cloned);
      if (k) byKey.set(k, cloned);
    }
  }
  return deduped.map((ch, idx) => ({
    ...ch,
    number: startNumber + idx,
    sources: rankChannelSources(ch.sources)
  }));
}

/**
 * Fetches live remote M3U sources (including optional PIN-locked adult M3U sources) and merges new/updated links cleanly.
 */
export async function fetchAndMergeRemoteM3Us(
  remoteUrls: string[],
  baseChannels: Channel[],
  adultRemoteUrls: string[] = []
): Promise<{ channels: Channel[]; addedSources: number; addedChannels: number }> {
  const merged = baseChannels.map((ch) => ({
    ...ch,
    sources: [...ch.sources]
  }));

  const byKey = new Map<string, Channel>();
  for (const ch of merged) {
    byKey.set(normalizeTitleKey(ch.title, ch.tvgId), ch);
    byKey.set(normalizeTitleKey(ch.title), ch);
  }

  let addedSources = 0;
  let addedChannels = 0;

  const jobs: Array<{ url: string; forcePrivate: boolean }> = [
    ...remoteUrls.map((url) => ({ url, forcePrivate: false })),
    ...adultRemoteUrls.map((url) => ({ url, forcePrivate: true }))
  ];

  for (const job of jobs) {
    let text = '';
    try {
      text = await fetchTextResilient(job.url);
    } catch {
      continue;
    }

    const parsed = parseM3UTextToChannels(text, {
      prefixId: job.forcePrivate ? 'adult' : 'live',
      categoryOverride: job.forcePrivate ? '🔒 Adult 18+' : undefined,
      isPrivate: job.forcePrivate,
      startNumber: merged.length + 1
    });
    for (const item of parsed) {
      const src = item.sources[0];
      if (!src) continue;
      // Upgrade known HTTPS-capable adult stream hosts to avoid mixed-content blocks on web
      const normalizedUrl = src.url.replace(
        /^http:\/\/(live\.mycamtv\.com|cdn\.adultiptv\.net|play\.iptvxxx\.net|fasterwebtv\.com)\//i,
        'https://$1/'
      );
      const normalizedSrc = { ...src, url: normalizedUrl };
      const key = normalizeTitleKey(item.title, item.tvgId);
      const existing = byKey.get(key) || byKey.get(normalizeTitleKey(item.title));

      if (existing) {
        if (job.forcePrivate) {
          existing.isPrivate = true;
          existing.category = '🔒 Adult 18+';
        }
        if (!existing.sources.some((s) => s.url === normalizedSrc.url)) {
          existing.sources.push({
            ...normalizedSrc,
            label: `S${existing.sources.length + 1} · Cập nhật`
          });
          addedSources++;
        }
        if (!existing.logo && item.logo) existing.logo = item.logo;
      } else {
        const newCh: Channel = {
          ...item,
          ...(job.forcePrivate ? { isPrivate: true, category: '🔒 Adult 18+' } : {}),
          number: merged.length + 1,
          sources: [{ ...normalizedSrc, label: 'S1 · Cập nhật' }]
        };
        merged.push(newCh);
        byKey.set(key, newCh);
        addedChannels++;
        addedSources++;
      }
    }
  }

  return { channels: sortChannelsByCategory(merged), addedSources, addedChannels };
}
