import { Capacitor, CapacitorHttp } from '@capacitor/core';
import type { Channel, StreamSource } from '../types';

export interface SourceQualityInfo {
  maxHeight: number;
  maxBitrate: number;
  reachable: boolean;
  checkedAt: number;
}

const STORAGE_QUALITY_CACHE_KEY = 'vntvonline_source_quality_v1';
const CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours
const UNHEALTHY_TTL_MS = 15 * 60 * 1000; // 15 minutes

const memoryQualityCache = new Map<string, SourceQualityInfo>();
const unhealthyUntilMap = new Map<string, number>();
let cacheLoaded = false;

function ensureCacheLoaded(): void {
  if (cacheLoaded) return;
  cacheLoaded = true;
  if (typeof localStorage === 'undefined') return;
  try {
    const raw = localStorage.getItem(STORAGE_QUALITY_CACHE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as Record<string, SourceQualityInfo>;
    const now = Date.now();
    for (const [k, v] of Object.entries(parsed)) {
      if (v && typeof v.checkedAt === 'number' && now - v.checkedAt < CACHE_TTL_MS) {
        memoryQualityCache.set(k, v);
      }
    }
  } catch {}
}

function persistCache(): void {
  if (typeof localStorage === 'undefined') return;
  try {
    const now = Date.now();
    const out: Record<string, SourceQualityInfo> = {};
    let count = 0;
    for (const [k, v] of memoryQualityCache.entries()) {
      if (now - v.checkedAt < CACHE_TTL_MS && count < 600) {
        out[k] = v;
        count++;
      }
    }
    localStorage.setItem(STORAGE_QUALITY_CACHE_KEY, JSON.stringify(out));
  } catch {}
}

export function getSourceCacheKey(source: Pick<StreamSource, 'url' | 'apiBody'>): string {
  return source.apiBody ? `${source.url}::${source.apiBody}` : source.url;
}

export function inferHeightHint(source: Pick<StreamSource, 'url' | 'label'>): number {
  const hay = `${source.url || ''} ${source.label || ''}`;
  if (/(?:^|[^0-9a-z])(4k|uhd|2160p?)(?:$|[^0-9a-z])/i.test(hay)) return 2160;
  if (/(?:^|[^0-9a-z])(1440p?)(?:$|[^0-9a-z])/i.test(hay)) return 1440;
  if (/(?:^|[^0-9a-z])(1080p?|fhd|full\s*hd)(?:$|[^0-9a-z])/i.test(hay)) return 1080;
  if (/(?:^|[^0-9a-z])(720p?)(?:$|[^0-9a-z])/i.test(hay)) return 720;
  if (/(?:^|[^0-9a-z])(540p?)(?:$|[^0-9a-z])/i.test(hay)) return 540;
  if (/(?:^|[^0-9a-z])(480p?|sd)(?:$|[^0-9a-z])/i.test(hay)) return 480;
  if (/(?:^|[^0-9a-z])(360p?)(?:$|[^0-9a-z])/i.test(hay)) return 360;
  return 0;
}

function isSourceTemporarilyUnhealthy(source: StreamSource): boolean {
  const until = unhealthyUntilMap.get(getSourceCacheKey(source));
  if (!until) return false;
  if (Date.now() > until) {
    unhealthyUntilMap.delete(getSourceCacheKey(source));
    return false;
  }
  return true;
}

export function markSourceUnhealthy(source: StreamSource): void {
  const key = getSourceCacheKey(source);
  unhealthyUntilMap.set(key, Date.now() + UNHEALTHY_TTL_MS);
}

export function clearSourceUnhealthy(source: StreamSource): void {
  unhealthyUntilMap.delete(getSourceCacheKey(source));
}

export function recordObservedSourceQuality(
  source: StreamSource,
  maxHeight: number,
  maxBitrate = 0
): void {
  if (!source?.url) return;
  ensureCacheLoaded();
  clearSourceUnhealthy(source);
  const key = getSourceCacheKey(source);
  const prev = memoryQualityCache.get(key);
  const nextHeight = Math.max(maxHeight || 0, source.maxHeight || 0);
  const nextBitrate =
    maxHeight > 0
      ? maxBitrate > 0
        ? maxBitrate
        : prev?.maxHeight === maxHeight
          ? prev.maxBitrate
          : source.maxBitrate || 0
      : Math.max(maxBitrate || 0, prev?.maxBitrate || 0, source.maxBitrate || 0);

  memoryQualityCache.set(key, {
    maxHeight: nextHeight,
    maxBitrate: nextBitrate,
    reachable: true,
    checkedAt: Date.now()
  });
  persistCache();
}

export function getEffectiveSourceQuality(source: StreamSource): {
  maxHeight: number;
  maxBitrate: number;
  reachable: boolean;
  hasMeasuredData: boolean;
} {
  ensureCacheLoaded();
  const key = getSourceCacheKey(source);
  const cached = memoryQualityCache.get(key);
  const unhealthy = isSourceTemporarilyUnhealthy(source);

  const measuredHeight = cached?.maxHeight || source.maxHeight || 0;
  const measuredBitrate = cached?.maxBitrate || source.maxBitrate || 0;
  const hasMeasuredData = Boolean(cached || (source.maxHeight && source.maxHeight > 0));
  const reachable = !unhealthy && (cached ? cached.reachable : true);

  return {
    maxHeight: measuredHeight,
    maxBitrate: measuredBitrate,
    reachable,
    hasMeasuredData
  };
}

/**
 * Deterministic highest-quality scoring function:
 * 1. Healthy & playable sources always outrank dead/unreachable sources.
 * 2. Video resolution (maxHeight: 2160p > 1440p > 1080p > 720p > 540p > 480p > 360p) dominates.
 * 3. Within the same resolution, higher bitrate (e.g. 6.2 Mbps > 4.8 Mbps > 2.8 Mbps) wins.
 * 4. When resolution is unknown (e.g. newly added M3U), reliable high-bitrate adaptive CDNs rank higher.
 */
export function scoreSourceQuality(
  source: StreamSource,
  options: { preferNonDrmOnInsecureHttp?: boolean } = {}
): number {
  const eff = getEffectiveSourceQuality(source);
  let score = 0;

  // Tier 1: Playability / reachability
  if (!eff.reachable) {
    score -= 10_000_000_000;
  }

  // Browser ClearKey EME requires secure context (HTTPS/localhost/Capacitor Android); deprioritize DRM on plain HTTP web
  if (
    options.preferNonDrmOnInsecureHttp &&
    Boolean(source.clearKeys) &&
    typeof window !== 'undefined' &&
    !window.isSecureContext
  ) {
    score -= 5_000_000_000;
  }

  // Tier 2: Video resolution (dominates everything: 2160p > 1440p > 1080p > 720p > 540p > 480p > 360p)
  if (eff.maxHeight > 0) {
    score += eff.maxHeight * 1_000_000;
  } else {
    const hint = inferHeightHint(source);
    if (hint > 0) {
      // Slightly below verified measured resolution of the same tier
      score += hint * 900_000;
    }
  }

  // Tier 3: Measured bitrate in bps (differentiates same-resolution sources cleanly without overriding resolution)
  if (eff.maxBitrate > 0) {
    score += Math.min(50_000_000, eff.maxBitrate);
  }

  // Tier 4: Tie-breaker / CDN quality heuristics when height & bitrate are equal or unmeasured (max ~100k)
  const url = (source.url || '').toLowerCase();
  if (source.type === 'vieon-api') score += 45_000;
  else if (source.type === 'dash') score += 35_000;
  else if (source.type === 'hls') score += 20_000;

  if (url.includes('tv360.vn') || url.includes('freem3u.xyz')) score += 18_000;
  else if (url.includes('vieon.vn')) score += 16_000;
  else if (url.includes('mytvnet.vn')) score += 15_000;
  else if (url.includes('onsports.vn') || url.includes('vtvprime.vn')) score += 13_000;
  else if (url.includes('seenow.vn')) score += 11_000;
  else if (url.includes('vtvdigital.vn') || url.includes('akamaized.net')) score += 9_000;
  else if (url.includes('luuchieu.truyenhinhso.vn')) score += 2_000;

  if (url.startsWith('https://')) score += 1_000;
  if (url.includes('master.m3u8') || url.includes('manifest.mpd')) score += 500;

  return score;
}

export function stripSourcePrefix(label: string): string {
  return (label || '').replace(/^S\d+\s*·\s*/i, '').trim() || 'Nguồn phát';
}

/**
 * Sorts a channel's sources strictly from highest quality to lowest quality and re-numbers S1, S2, ...
 */
export function rankChannelSources(
  sources: StreamSource[],
  options: { preferNonDrmOnInsecureHttp?: boolean } = {}
): StreamSource[] {
  if (!Array.isArray(sources) || sources.length <= 1) return sources || [];

  const decorated = sources.map((src, index) => ({
    src,
    index,
    score: scoreSourceQuality(src, options)
  }));

  decorated.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.index - b.index;
  });

  return decorated.map((item, idx) => ({
    ...item.src,
    label: `S${idx + 1} · ${stripSourcePrefix(item.src.label)}`
  }));
}

/**
 * Returns a short, human-readable quality badge for a source (e.g. "4K", "1080p · 6.2M", "720p").
 */
export function formatSourceQualityTag(source: StreamSource): string | null {
  const eff = getEffectiveSourceQuality(source);
  const h = eff.maxHeight || inferHeightHint(source);
  if (h <= 0) return null;
  const resLabel = h >= 2160 ? '4K' : `${h}p`;
  if (eff.maxBitrate >= 300_000) {
    const mbps = (eff.maxBitrate / 1_000_000).toFixed(1);
    return `${resLabel} · ${mbps}M`;
  }
  return resLabel;
}

function parseManifestQuality(
  text: string,
  sourceType: StreamSource['type'],
  url: string
): { maxHeight: number; maxBitrate: number; playable: boolean } {
  let maxHeight = 0;
  let maxBitrate = 0;
  const isMpd = sourceType === 'dash' || text.includes('<MPD');
  const isM3u = text.includes('#EXTM3U');

  if (isMpd) {
    for (const m of text.matchAll(/<Representation\b[^>]*>/gi)) {
      const tag = m[0];
      if (/mimeType="audio/i.test(tag) || /codecs="mp4a/i.test(tag)) continue;
      const h = Number((tag.match(/height="(\d+)"/i) || [])[1] || 0);
      const bw = Number((tag.match(/bandwidth="(\d+)"/i) || [])[1] || 0);
      if (h > maxHeight || (h === maxHeight && bw > maxBitrate)) {
        maxHeight = h;
        maxBitrate = bw;
      } else if (maxHeight === 0 && bw > maxBitrate) {
        maxBitrate = bw;
      }
    }
    if (maxHeight === 0) {
      for (const m of text.matchAll(/<AdaptationSet\b[^>]*>/gi)) {
        const tag = m[0];
        const h = Number((tag.match(/(?:maxHeight|height)="(\d+)"/i) || [])[1] || 0);
        if (h > maxHeight) maxHeight = h;
      }
    }
  } else if (isM3u) {
    for (const m of text.matchAll(/#EXT-X-STREAM-INF:([^\r\n]+)/gi)) {
      const attrs = m[1];
      const resM = attrs.match(/RESOLUTION=\d+x(\d+)/i);
      const bwM = attrs.match(/BANDWIDTH=(\d+)/i);
      const h = resM ? Number(resM[1]) : 0;
      const bw = bwM ? Number(bwM[1]) : 0;
      if (h > maxHeight || (h === maxHeight && bw > maxBitrate)) {
        maxHeight = h;
        maxBitrate = bw;
      } else if (maxHeight === 0 && bw > maxBitrate) {
        maxBitrate = bw;
      }
    }
  }

  if (maxHeight === 0) {
    maxHeight = inferHeightHint({ url, label: '' });
  }

  return {
    maxHeight,
    maxBitrate,
    playable: isMpd || isM3u || sourceType === 'audio'
  };
}

function buildProbeProxyUrl(targetUrl: string, headers?: Record<string, string>): string {
  if (!targetUrl || targetUrl.includes('/__proxy?') || typeof window === 'undefined') return targetUrl;
  const params = new URLSearchParams();
  params.set('url', targetUrl);
  if (headers?.['User-Agent']) params.set('ua', headers['User-Agent']);
  if (headers?.['Referer']) params.set('ref', headers['Referer']);
  return `${window.location.origin}/__proxy?${params.toString()}`;
}

async function fetchManifestTextFast(
  url: string,
  headers: Record<string, string> | undefined,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<string> {
  if (Capacitor.isNativePlatform()) {
    // Hard JS timeout guard because native DNS/TLS handshakes can ignore connectTimeout on slow TV networks
    const res = await new Promise<{ status: number; data: unknown }>((resolve, reject) => {
      let settled = false;
      const onAbort = () => {
        if (!settled) {
          settled = true;
          reject(new Error('Aborted'));
        }
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      const timer = window.setTimeout(() => {
        if (!settled) {
          settled = true;
          signal?.removeEventListener('abort', onAbort);
          reject(new Error('Probe timeout'));
        }
      }, timeoutMs + 350);

      CapacitorHttp.get({
        url,
        headers: headers || {},
        connectTimeout: timeoutMs,
        readTimeout: timeoutMs
      }).then(
        (r) => {
          if (!settled) {
            settled = true;
            window.clearTimeout(timer);
            signal?.removeEventListener('abort', onAbort);
            resolve(r);
          }
        },
        (err) => {
          if (!settled) {
            settled = true;
            window.clearTimeout(timer);
            signal?.removeEventListener('abort', onAbort);
            reject(err);
          }
        }
      );
    });
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`HTTP ${res.status}`);
    }
    return typeof res.data === 'string' ? res.data : String(res.data || '');
  }

  const ctrl = new AbortController();
  const onAbort = () => ctrl.abort();
  signal?.addEventListener('abort', onAbort, { once: true });
  const timer = window.setTimeout(() => ctrl.abort(), timeoutMs);

  try {
    const tryFetch = async (u: string) => {
      const r = await fetch(u, { signal: ctrl.signal });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return await r.text();
    };
    try {
      return await tryFetch(url);
    } catch {
      return await tryFetch(buildProbeProxyUrl(url, headers));
    }
  } finally {
    window.clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

/**
 * Probes a single source's manifest to measure its real resolution & bitrate, storing the result in cache.
 */
export async function probeSourceManifest(
  source: StreamSource,
  timeoutMs = 2200,
  signal?: AbortSignal
): Promise<SourceQualityInfo> {
  ensureCacheLoaded();
  const key = getSourceCacheKey(source);

  // Skip probing radio/audio or VieON dynamic API (VieON requires extra POST round-trip and is already 1080p)
  if (source.type === 'audio' || source.type === 'vieon-api') {
    const info: SourceQualityInfo = {
      maxHeight: source.maxHeight || (source.type === 'vieon-api' ? 1080 : 0),
      maxBitrate: source.maxBitrate || (source.type === 'vieon-api' ? 4_800_000 : 0),
      reachable: true,
      checkedAt: Date.now()
    };
    memoryQualityCache.set(key, info);
    return info;
  }

  try {
    const text = await fetchManifestTextFast(source.url, source.headers, timeoutMs, signal);
    const parsed = parseManifestQuality(text, source.type, source.url);
    const info: SourceQualityInfo = {
      maxHeight: parsed.maxHeight || source.maxHeight || 0,
      maxBitrate: parsed.maxBitrate || source.maxBitrate || 0,
      reachable: parsed.playable,
      checkedAt: Date.now()
    };
    memoryQualityCache.set(key, info);
    persistCache();
    return info;
  } catch {
    const info: SourceQualityInfo = {
      maxHeight: source.maxHeight || 0,
      maxBitrate: source.maxBitrate || 0,
      reachable: false,
      checkedAt: Date.now()
    };
    memoryQualityCache.set(key, info);
    return info;
  }
}

/**
 * Returns the index of the highest-quality playable source in `channel.sources`.
 * - Resolves in 0 ms when sources already have pre-measured or cached quality data.
 * - For newly added / unmeasured multi-source channels, probes unmeasured manifests in parallel (<= 2s).
 */
export async function pickBestSourceIndex(
  channel: Channel,
  options: { probeMissing?: boolean; signal?: AbortSignal; excludeIndices?: Set<number> } = {}
): Promise<number> {
  const sources = channel.sources || [];
  if (sources.length <= 1) return 0;

  const isRadio = channel.category === 'Radio' || sources.every((s) => s.type === 'audio');
  if (options.probeMissing && !isRadio) {
    const unmeasured = sources.filter((s, idx) => {
      if (options.excludeIndices?.has(idx)) return false;
      const eff = getEffectiveSourceQuality(s);
      return !eff.hasMeasuredData && s.type !== 'audio' && s.type !== 'vieon-api';
    });
    if (unmeasured.length > 0) {
      await Promise.allSettled(unmeasured.map((s) => probeSourceManifest(s, 2000, options.signal)));
    }
  }

  let bestIdx = -1;
  let bestScore = -Infinity;
  for (let i = 0; i < sources.length; i++) {
    if (options.excludeIndices?.has(i)) continue;
    const score = scoreSourceQuality(sources[i], { preferNonDrmOnInsecureHttp: true });
    if (score > bestScore) {
      bestScore = score;
      bestIdx = i;
    }
  }

  return bestIdx >= 0 ? bestIdx : 0;
}
