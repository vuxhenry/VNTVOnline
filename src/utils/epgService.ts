import { Capacitor } from '@capacitor/core';
import type { Channel, ChannelEpg, EpgProgram } from '../types';
import { buildProxyUrl } from './streamResolver';

export type EpgStore = Map<string, EpgProgram[]>;

const MAX_EPG_XML_CHARS = 12_000_000; // Guard against OOM on 1.5GB-2GB RAM Google TV sticks
const EPG_FETCH_TIMEOUT_MS = 12_000;

function normalizeEpgKey(raw: string): string {
  return raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .replace(/\.vn$/, '')
    .replace(/@(hd|sd|fhd)$/, '')
    .replace(/(hd|fhd|sd)$/, '')
    .replace(/[^a-z0-9]+/g, '')
    .trim();
}

/**
 * Parses XMLTV timestamp format: "20261210140000 +0700" -> epoch ms
 */
function parseXmltvTime(str: string): number {
  const m = str.trim().match(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})\s*([+-]\d{4})?/);
  if (!m) return 0;
  const [, y, mo, d, h, mi, s, tz] = m;
  const isoTz = tz ? `${tz.slice(0, 3)}:${tz.slice(3)}` : '+07:00';
  const ms = Date.parse(`${y}-${mo}-${d}T${h}:${mi}:${s}${isoTz}`);
  return Number.isNaN(ms) ? 0 : ms;
}

function decodeXmlEntities(str: string): string {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'");
}

async function gunzipToString(buffer: ArrayBuffer): Promise<string> {
  if (typeof DecompressionStream !== 'undefined') {
    const ds = new DecompressionStream('gzip');
    const stream = new Blob([buffer]).stream().pipeThrough(ds);
    return await new Response(stream).text();
  }
  return new TextDecoder('utf-8').decode(buffer);
}

async function fetchWithTimeout(url: string, timeoutMs: number): Promise<Response> {
  const ctrl = new AbortController();
  const timer = window.setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { signal: ctrl.signal });
  } finally {
    window.clearTimeout(timer);
  }
}

function yieldToMainThread(): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, 0));
}

/**
 * Loads and parses XMLTV EPG (gzipped or plain XML), keeping only programs within [-2h, +8h] of now.
 * Uses chunked async yielding so the main thread and Google TV remote D-Pad never freeze.
 */
export async function fetchEpgStore(epgUrl: string): Promise<EpgStore> {
  let xmlText = '';
  const isGz = epgUrl.toLowerCase().endsWith('.gz');

  if (Capacitor.isNativePlatform()) {
    const res = await fetchWithTimeout(buildProxyUrl(epgUrl), EPG_FETCH_TIMEOUT_MS);
    if (!res.ok) throw new Error(`EPG HTTP ${res.status}`);
    const buf = await res.arrayBuffer();
    if (buf.byteLength > 8_000_000) {
      throw new Error('EPG payload too large for low-RAM TV');
    }
    const bytes = new Uint8Array(buf);
    const looksGzip = bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
    xmlText = looksGzip || isGz ? await gunzipToString(buf) : new TextDecoder('utf-8').decode(buf);
  } else {
    let res: Response;
    try {
      res = await fetchWithTimeout(epgUrl, EPG_FETCH_TIMEOUT_MS);
      if (!res.ok) throw new Error('direct failed');
    } catch {
      res = await fetchWithTimeout(buildProxyUrl(epgUrl), EPG_FETCH_TIMEOUT_MS);
    }
    if (!res.ok) throw new Error(`EPG HTTP ${res.status}`);
    const buf = await res.arrayBuffer();
    const bytes = new Uint8Array(buf);
    const looksGzip = bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
    xmlText = looksGzip ? await gunzipToString(buf) : new TextDecoder('utf-8').decode(buf);
  }

  if (xmlText.length > MAX_EPG_XML_CHARS) {
    xmlText = xmlText.slice(0, MAX_EPG_XML_CHARS);
  }

  const store: EpgStore = new Map();
  const now = Date.now();
  const minTime = now - 2 * 3600 * 1000;
  const maxTime = now + 8 * 3600 * 1000;

  // Non-blocking chunked regex scan over <programme ...> blocks
  const progRe = /<programme\s+([^>]+)>([\s\S]*?)<\/programme>/g;
  let match: RegExpExecArray | null;
  let iter = 0;

  while ((match = progRe.exec(xmlText)) !== null) {
    if (++iter % 350 === 0) {
      await yieldToMainThread();
    }

    const attrs = match[1];
    const inner = match[2];

    const startM = attrs.match(/start="([^"]+)"/);
    const stopM = attrs.match(/stop="([^"]+)"/);
    const chM = attrs.match(/channel="([^"]+)"/);
    if (!startM || !stopM || !chM) continue;

    const startMs = parseXmltvTime(startM[1]);
    const stopMs = parseXmltvTime(stopM[1]);
    if (!startMs || !stopMs || stopMs < minTime || startMs > maxTime) continue;

    const titleM = inner.match(/<title[^>]*>([\s\S]*?)<\/title>/);
    if (!titleM) continue;

    const key = normalizeEpgKey(chM[1]);
    if (!key) continue;

    const prog: EpgProgram = {
      title: decodeXmlEntities(titleM[1].trim()),
      startMs,
      stopMs
    };

    let list = store.get(key);
    if (!list) {
      list = [];
      store.set(key, list);
    }
    list.push(prog);
  }

  for (const list of store.values()) {
    list.sort((a, b) => a.startMs - b.startMs);
  }

  return store;
}

export function getChannelEpg(store: EpgStore | null, channel: Channel | null, nowMs: number): ChannelEpg | null {
  if (!store || !channel || store.size === 0) return null;

  const keysToTry = [
    channel.tvgId ? normalizeEpgKey(channel.tvgId) : '',
    normalizeEpgKey(channel.id),
    normalizeEpgKey(channel.title)
  ].filter(Boolean);

  let programs: EpgProgram[] | undefined;
  for (const k of keysToTry) {
    programs = store.get(k);
    if (programs && programs.length > 0) break;
  }
  if (!programs || programs.length === 0) return null;

  let current: EpgProgram | undefined;
  let next: EpgProgram | undefined;

  for (let i = 0; i < programs.length; i++) {
    const p = programs[i];
    if (p.startMs <= nowMs && nowMs < p.stopMs) {
      current = p;
      next = programs[i + 1];
      break;
    }
    if (p.startMs > nowMs) {
      next = p;
      break;
    }
  }

  if (!current && !next) return null;

  const progressPct = current
    ? Math.max(0, Math.min(100, Math.round(((nowMs - current.startMs) / Math.max(1, current.stopMs - current.startMs)) * 100)))
    : 0;

  return { current, next, progressPct };
}

export function formatTimeHM(ms: number): string {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}
