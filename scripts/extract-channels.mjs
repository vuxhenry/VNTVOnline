import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');
const sourceRoot = path.resolve(projectRoot, '..');

function evpKdf(password, salt) {
  let derived = Buffer.alloc(0);
  let block = Buffer.alloc(0);
  while (derived.length < 48) {
    const h = crypto.createHash('md5');
    if (block.length) h.update(block);
    h.update(password);
    h.update(salt);
    block = h.digest();
    derived = Buffer.concat([derived, block]);
  }
  return { key: derived.subarray(0, 32), iv: derived.subarray(32, 48) };
}

function decryptCryptoJS(b64, pass) {
  const raw = Buffer.from(b64.replace(/\s+/g, ''), 'base64');
  if (raw.subarray(0, 8).toString('utf8') !== 'Salted__') {
    throw new Error('Invalid OpenSSL Salted__ ciphertext');
  }
  const salt = raw.subarray(8, 16);
  const ct = raw.subarray(16);
  const { key, iv } = evpKdf(Buffer.from(pass, 'utf8'), salt);
  const dec = crypto.createDecipheriv('aes-256-cbc', key, iv);
  return Buffer.concat([dec.update(ct), dec.final()]).toString('utf8');
}

function base64UrlToHex(b64) {
  const norm = b64.replace(/-/g, '+').replace(/_/g, '/');
  const pad = norm.length % 4 === 0 ? '' : '='.repeat(4 - (norm.length % 4));
  return Buffer.from(norm + pad, 'base64').toString('hex').toLowerCase();
}

function parseClearKey(rawKey) {
  if (!rawKey) return undefined;
  const trimmed = decodeURIComponent(rawKey.trim());
  const map = {};
  if (trimmed.startsWith('{')) {
    try {
      const jwk = JSON.parse(trimmed);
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

function normalizeCategory(rawGroups, title) {
  const joined = (Array.isArray(rawGroups) ? rawGroups.join(' ') : String(rawGroups || '')).toLowerCase();
  const t = title.toLowerCase();

  if (joined.includes('radio') || t.startsWith('vov') || t.startsWith('voh ')) return 'Radio';
  if (/^vtv\s*[1-9]\b|^vtv10\b|^vtv\s*cần thơ|^vtv\s*can tho|^vietnam today/.test(t)) return 'VTV';
  if (joined.includes('vtvcab') || t.startsWith('on ') || t.includes('vtvcab')) return 'VTVcab';
  if (joined.includes('sctv') || t.startsWith('sctv')) return 'SCTV';
  if (joined.includes('htv') || t.startsWith('htv')) return 'HTV & HTVC';
  if (joined.includes('thvl') || t.startsWith('thvl') || t.startsWith('vinh long') || joined.includes('địa phương') || joined.includes('thiết yếu') || t.startsWith('antv') || t.startsWith('qpvn') || t.startsWith('hanoi') || t.startsWith('hà nội')) {
    return 'Địa phương';
  }
  if (joined.includes('thể thao') || joined.includes('fifa') || joined.includes('sự kiện') || joined.includes('sport') || t.includes('sport') || t.includes('tv360+') || t.includes('vtvprime') || t.includes('red bull') || t.includes('beinsport') || t.includes('espn') || t.includes('fifa')) {
    return 'Thể thao & Sự kiện';
  }
  if (joined.includes('thiếu nhi') || joined.includes('kids') || joined.includes('animation') || t.includes('cartoon') || t.includes('bibi') || t.includes('kids') || t.includes('cbeebies') || t.includes('babytv') || t.includes('dreamworks') || t.includes('disney') || t.includes('nick')) {
    return 'Thiếu nhi';
  }
  if (joined.includes('phim') || joined.includes('movies') || joined.includes('cinema') || joined.includes('in the box') || joined.includes('tvb') || joined.includes('rạp phim') || t.includes('hbo') || t.includes('cinemax') || t.includes('box movie') || t.includes('hollywood') || t.includes('warner') || t.includes('movie') || t.includes('film') || t.includes('rakuten') || t.includes('pluto')) {
    return 'Phim & Giải trí';
  }
  if (joined.includes('music') || joined.includes('âm nhạc') || t.includes('mtv') || t.includes('trace ') || t.includes('stingray') || t.includes('vevo') || t.includes('music')) {
    return 'Phim & Giải trí';
  }
  if (joined.includes('quốc tế') || joined.includes('documentary') || joined.includes('hàn quốc') || joined.includes('trung quốc') || joined.includes('thái lan') || joined.includes('israel') || joined.includes('campuchia') || joined.includes('news') || joined.includes('korea') || joined.includes('china') || joined.includes('free-tv')) {
    return 'Quốc tế';
  }
  return 'Địa phương';
}

function canonicalKey(title, tvgId) {
  // Normalize common Vietnamese channel names so duplicates from different playlists merge cleanly
  const ascii = title
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase();

  // Explicit canonical rules for core VN networks
  const vtvMatch = ascii.match(/^vtv\s*(\d+)(?:\s*(tay nam bo|tay nguyen|can tho))?/);
  if (vtvMatch) {
    const suffix = vtvMatch[2] ? vtvMatch[2].replace(/\s+/g, '') : '';
    return `vtv${vtvMatch[1]}${suffix}`;
  }
  const htvMatch = ascii.match(/^htv\s*(\d+|the thao|key|co\.op)/);
  if (htvMatch) return `htv${htvMatch[1].replace(/[^a-z0-9]/g, '')}`;
  const sctvMatch = ascii.match(/^sctv\s*(\d+|phim)/);
  if (sctvMatch) return `sctv${sctvMatch[1]}`;
  const thvlMatch = ascii.match(/^(?:thvl|vinh long(?: tv)?)\s*(\d+)/);
  if (thvlMatch) return `thvl${thvlMatch[1]}`;

  if (tvgId) {
    const cleanTvg = tvgId
      .toLowerCase()
      .replace(/\.vn$/, '')
      .replace(/@(hd|sd|fhd)$/, '')
      .replace(/hd$/, '')
      .replace(/[^a-z0-9]+/g, '');
    if (cleanTvg.length >= 3 && !cleanTvg.startsWith('http')) return cleanTvg;
  }

  return ascii
    .replace(/\((?:480p|720p|1080p|4k|not 24\/7|geo-blocked|sv\d+)\)/g, '')
    .replace(/\[.*?\]/g, '')
    .replace(/\b(hd|fhd|sd|4k|vn|viet nam|kenh|dai ptth.*|bao va ptth.*|th .*)\b/g, '')
    .replace(/[^a-z0-9]+/g, '')
    .trim();
}

function parseM3U(text, sourceTag) {
  const items = [];
  const lines = text.split(/\r?\n/);
  let pending = null;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    if (line.startsWith('#EXTINF:')) {
      const commaIdx = line.lastIndexOf(',');
      const metaPart = commaIdx >= 0 ? line.slice(0, commaIdx) : line;
      const title = (commaIdx >= 0 ? line.slice(commaIdx + 1) : '')
        .replace(/^:+/, '')
        .replace(/\s*\((?:480p|720p|1080p|576p|360p)\)\s*/gi, ' ')
        .replace(/\s*\[Not 24\/7\]\s*/gi, '')
        .trim();
      const tvgId = (metaPart.match(/tvg-id="([^"]*)"/) || [])[1] || '';
      const logo = (metaPart.match(/tvg-logo="?([^"\s,]+)"?/) || [])[1] || '';
      const group = (metaPart.match(/group-title="?([^",]+)"?/) || [])[1] || 'Khác';

      pending = { title, tvgId, logo, group, headers: {}, clearKeys: undefined, manifestType: '' };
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
        items.push({ ...pending, url: line, sourceTag });
      }
      pending = null;
    }
  }
  return items;
}

// Step 1: Collect candidate channels & sources from local APK + 4 fresh public playlists
const channelMap = new Map();

const BLOCKED_PREFIX_RE = /^(?:blv|sự\s*kiện|su\s*kien|cctv|tv360)(?:$|[\s+\-_.:0-9])/i;

function addCandidate({ key, id, title, tvgId, logo, category, order, candidate }) {
  if (!key || !title || !candidate?.url) return;
  if (BLOCKED_PREFIX_RE.test(title.trim())) return;
  let ch = channelMap.get(key);
  if (!ch) {
    ch = {
      id: id || key,
      title: title.trim(),
      tvgId: tvgId || '',
      logo: logo || '',
      category,
      order: order ?? 9999,
      candidates: []
    };
    channelMap.set(key, ch);
  } else {
    if (!ch.logo && logo) ch.logo = logo;
    if (!ch.tvgId && tvgId) ch.tvgId = tvgId;
    if (order !== undefined && order < ch.order) {
      ch.order = order;
      // Prefer cleaner official title from decrypt.dat
      if (order < 500) ch.title = title.trim();
    }
  }
  const sig = `${candidate.url}|${candidate.apiBody || ''}`;
  if (!ch.candidates.some((c) => `${c.url}|${c.apiBody || ''}` === sig)) {
    ch.candidates.push(candidate);
  }
}

// 1A. Decrypt local APK decrypt.dat (if present locally; on GitHub Actions seed from existing channels.json)
const jsDatPath = path.join(sourceRoot, 'assets/js.dat');
const decryptDatPath = path.join(sourceRoot, 'assets/decrypt.dat');
if (fs.existsSync(jsDatPath) && fs.existsSync(decryptDatPath)) {
  const jsDat = fs.readFileSync(jsDatPath, 'utf8');
  if (!decryptCryptoJS(jsDat, 'Get Out').includes('ddhls012')) {
    throw new Error('Failed to decrypt assets/js.dat');
  }
  const decryptJson = JSON.parse(
    decryptCryptoJS(fs.readFileSync(decryptDatPath, 'utf8'), 'sHqvxUbI3HRHqHNdluQ5thFw5e8DCglJ')
  );

  for (const ch of decryptJson.channels || []) {
    const title = (ch.title || '').trim();
    if (!title) continue;
    const category = normalizeCategory(ch.group, title);
    const key = canonicalKey(title, ch.tvgId);
    const logo = ch.thumbnail && !ch.thumbnail.includes('freem3u.xyz') ? ch.thumbnail : '';

    for (const u of ch.urls || []) {
      const provider = u.provider || u['[provider'] || 'direct';
      if (!u.url) continue;

      if (provider === 'webview' && u.url.includes('shaka.html')) {
        try {
          const parsed = new URL(u.url);
          const videoUrl = parsed.searchParams.get('videoUrl');
          const audioUrl = parsed.searchParams.get('audioUrl');
          const keysParam = parsed.searchParams.get('keys');
          const keyId = parsed.searchParams.get('keyId');
          const keyVal = parsed.searchParams.get('key');
          const combinedKeys = keysParam || (keyId && keyVal ? `${keyId}:${keyVal}` : undefined);
          if (videoUrl) {
            addCandidate({
              key, id: ch.id, title, tvgId: ch.tvgId, logo, category, order: ch.channelIndex,
              candidate: {
                url: videoUrl,
                type: videoUrl.toLowerCase().includes('.m3u8') ? 'hls' : 'dash',
                clearKeys: parseClearKey(combinedKeys),
                headers: u.headers || u.httpConfig?.headers,
                sourceTag: 'GetOut-DRM'
              }
            });
          } else if (audioUrl) {
            addCandidate({
              key, id: ch.id, title, tvgId: ch.tvgId, logo, category, order: ch.channelIndex,
              candidate: {
                url: audioUrl,
                type: audioUrl.toLowerCase().includes('.m3u8') ? 'hls' : 'audio',
                headers: u.headers || u.httpConfig?.headers,
                sourceTag: 'GetOut-Radio'
              }
            });
          }
        } catch {}
      } else if (provider === 'json' && u.url.includes('api.vieon.vn') && u.httpConfig?.body) {
        addCandidate({
          key, id: ch.id, title, tvgId: ch.tvgId, logo, category, order: ch.channelIndex,
          candidate: {
            url: u.url,
            type: 'vieon-api',
            apiBody: u.httpConfig.body,
            sourceTag: 'VieON HD'
          }
        });
      } else if (provider === 'direct') {
        const lower = u.url.toLowerCase();
        const type = lower.includes('.mpd') ? 'dash' : lower.includes('zeno.fm') || lower.includes('musicradio') ? 'audio' : 'hls';
        addCandidate({
          key, id: ch.id, title, tvgId: ch.tvgId, logo, category, order: ch.channelIndex,
          candidate: {
            url: u.url,
            type,
            headers: u.headers || u.httpConfig?.headers,
            sourceTag: 'APK'
          }
        });
      }
    }
  }
} else {
  const existingCatalogPath = path.join(projectRoot, 'src/data/channels.json');
  if (fs.existsSync(existingCatalogPath)) {
    const existingCatalog = JSON.parse(fs.readFileSync(existingCatalogPath, 'utf8'));
    for (const ch of existingCatalog.channels || []) {
      const key = canonicalKey(ch.title, ch.tvgId);
      for (const s of ch.sources || []) {
        addCandidate({
          key, id: ch.id, title: ch.title, tvgId: ch.tvgId, logo: ch.logo, category: ch.category, order: ch.number ?? 1000,
          candidate: {
            url: s.url,
            type: s.type,
            clearKeys: s.clearKeys,
            headers: s.headers,
            apiBody: s.apiBody,
            sourceTag: 'Existing'
          }
        });
      }
    }
  }
}

// 1B. Parse local assets/m3u.txt (if present)
const localM3uPath = path.join(sourceRoot, 'assets/m3u.txt');
if (fs.existsSync(localM3uPath)) {
  const localM3u = parseM3U(fs.readFileSync(localM3uPath, 'utf8'), 'M3U');
  for (const item of localM3u) {
    const key = canonicalKey(item.title, item.tvgId);
    const category = normalizeCategory(item.group, item.title);
    const isDash = item.manifestType === 'mpd' || item.url.toLowerCase().includes('.mpd') || Boolean(item.clearKeys);
    const isAudio = item.url.includes('zeno.fm') || item.url.includes('musicradio.com') || item.url.endsWith('.aac');
    addCandidate({
      key, id: key, title: item.title, tvgId: item.tvgId, logo: item.logo, category, order: 2000,
      candidate: {
        url: item.url,
        type: isDash ? 'dash' : isAudio ? 'audio' : 'hls',
        clearKeys: item.clearKeys,
        headers: Object.keys(item.headers).length ? item.headers : undefined,
        sourceTag: 'M3U'
      }
    });
  }
}

// 1C. Fetch & merge high-quality Vietnamese IPTV playlists (excluding Free-TV, iptv-org, GiangNam)
const remotePlaylists = [
  { tag: 'VMTTV', url: 'https://raw.githubusercontent.com/vuminhthanh12/vuminhthanh12/main/vmttv', orderBase: 3000, limit: 2000 },
  { tag: 'VMT-TV', url: 'https://raw.githubusercontent.com/vuminhthanh12/vuminhthanh12/main/tv.m3u', orderBase: 3100, limit: 2000 },
  { tag: 'VMT-Viettel', url: 'https://raw.githubusercontent.com/vuminhthanh12/vuminhthanh12/main/iptv_vittttttellll.m3u', orderBase: 3200, limit: 1000 },
  { tag: 'VMT-KhacManh', url: 'https://raw.githubusercontent.com/vuminhthanh12/vuminhthanh12/main/khacmanh', orderBase: 3300, limit: 500 },
  { tag: 'VMT-TV360', url: 'https://raw.githubusercontent.com/vuminhthanh12/vuminhthanh12/main/tv360', orderBase: 3350, limit: 500 },
  { tag: 'AllInOne', url: 'https://raw.githubusercontent.com/khanh71/All-In-One-IPTV/main/http-iptv.m3u', orderBase: 3400, limit: 2000 },
  { tag: 'TVPub-VN', url: 'https://raw.githubusercontent.com/quanlehong539/TVPub/patch-3/TVPub%20IPTV', orderBase: 3500, limit: 2000 },
  { tag: 'CoBan66-VN', url: 'https://dl.dropboxusercontent.com/s/o5vygit34v9ryly71gam4/coban66.m3u?rlkey=auyoon54hfubajt16nc7u7dbn&st=70gyvtcu&dl=0', orderBase: 3600, limit: 2000 },
];

for (const pl of remotePlaylists) {
  try {
    const r = await fetch(pl.url);
    if (!r.ok) { console.log(`[SKIP] ${pl.tag} HTTP ${r.status}`); continue; }
    const txt = await r.text();
    const parsed = parseM3U(txt, pl.tag);
    let added = 0;
    for (const item of parsed) {
      if (added >= pl.limit) break;
      const key = canonicalKey(item.title, item.tvgId);
      const category = normalizeCategory(item.group, item.title);
      const isDash = item.manifestType === 'mpd' || item.url.toLowerCase().includes('.mpd') || Boolean(item.clearKeys);
      const isAudio = item.url.includes('zeno.fm') || item.url.includes('musicradio.com') || item.url.endsWith('.aac');
      addCandidate({
        key, id: key, title: item.title, tvgId: item.tvgId, logo: item.logo, category, order: pl.orderBase + added,
        candidate: {
          url: item.url,
          type: isDash ? 'dash' : isAudio ? 'audio' : 'hls',
          clearKeys: item.clearKeys,
          headers: Object.keys(item.headers).length ? item.headers : undefined,
          sourceTag: pl.tag
        }
      });
      added++;
    }
    console.log(`[FETCHED] ${pl.tag}: ${parsed.length} parsed -> ${added} queued`);
  } catch (e) {
    console.log(`[ERR] ${pl.tag}: ${e.message}`);
  }
}

// Step 2: Live-verify EVERY unique candidate stream URL (deep check: manifest + variant / MPD / VieON)
const uniqueChecks = new Map();
for (const ch of channelMap.values()) {
  for (const c of ch.candidates) {
    const sig = `${c.url}|${c.apiBody || ''}`;
    if (!uniqueChecks.has(sig)) uniqueChecks.set(sig, c);
  }
}

console.log(`Verifying ${uniqueChecks.size} unique stream URLs across ${channelMap.size} candidate channels...`);

// Known dead hosts to fast-skip without wasting timeout
const knownDeadHosts = new Set([
  'toiyeuvietnam.dpdns.org',
  'live.fptplay53.net',
  'vips-livecdn.fptplay.net',
  'live-a.fptplay53.net',
  'tpninosaga.duckdns.org',
  'sgclient.duckdns.org',
  'vpsttt.vietanhtv.top',
  'hoiquan.dpdns.org',
  'line.watchtivo-8k.com',
  'globalgnet.live',
  'line.ciao-ott.net',
  'dethich.pw',
  'antm.dynu.net',
  'live05.msdht.app',
  'live05.miekgo.app',
  'live05.meung.app',
  'live2.zktsva.app',
  'luong.phaohoa.live',
  'live.khoga.space',
  'playback.livetl004.com',
  'playback.livetl006.com',
  'playback.livetl002.com',
  'mag.1da.tv',
  'jxcbn.ws-cdn.gitv.tv',
  '42.1.99.192',
]);

async function verifyCandidate(c) {
  let host = '';
  try { host = new URL(c.url).hostname.toLowerCase(); } catch { return { ok: false }; }
  if (knownDeadHosts.has(host)) return { ok: false };

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 5000);
  try {
    if (c.type === 'vieon-api') {
      const r = await fetch(c.url, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: c.apiBody || '',
        signal: ctrl.signal
      });
      if (!r.ok) return { ok: false };
      const j = await r.json();
      const lp = typeof j?.link_play === 'string' ? j.link_play : j?.link_play?.hls_link_play;
      if (!lp) return { ok: false };
      // Check returned HLS is reachable
      const r2 = await fetch(lp, { signal: ctrl.signal });
      if (!r2.ok) return { ok: false };
      const cors = r2.headers.get('access-control-allow-origin');
      return { ok: true, cors: Boolean(cors), needsProxy: !cors, detectedType: 'vieon-api', encrypted: false };
    }

    const r = await fetch(c.url, {
      method: 'GET',
      headers: c.headers || {},
      signal: ctrl.signal,
      redirect: 'follow'
    });
    if (!r.ok) return { ok: false };
    const corsHeader = r.headers.get('access-control-allow-origin');
    const hasCors = Boolean(corsHeader && (corsHeader === '*' || corsHeader.includes('http')));
    const ct = (r.headers.get('content-type') || '').toLowerCase();

    // Audio streaming endpoints (zeno.fm, musicradio, aac/mp3) don't return finite text
    if (c.type === 'audio' || ct.includes('audio/') || ct.includes('octet-stream')) {
      ctrl.abort();
      return { ok: true, cors: hasCors, needsProxy: false, detectedType: 'audio', encrypted: false };
    }

    const text = await r.text();
    if (text.includes('<MPD')) {
      const hasDrm = text.includes('ContentProtection');
      if (hasDrm && !c.clearKeys) {
        // Encrypted MPD without ClearKey cannot be decrypted!
        return { ok: false };
      }
      return {
        ok: true,
        cors: hasCors,
        needsProxy: !hasCors || Boolean(c.headers && Object.keys(c.headers).length > 0 && host.includes('vietanhtv')),
        detectedType: 'dash',
        encrypted: hasDrm
      };
    }

    if (text.includes('#EXTM3U')) {
      if (text.includes('#EXT-X-STREAM-INF')) {
        const variant = text.split(/\r?\n/).find((l) => l.trim() && !l.startsWith('#'));
        if (variant) {
          const vUrl = new URL(variant.trim(), r.url).href;
          const vr = await fetch(vUrl, { headers: c.headers || {}, signal: ctrl.signal });
          if (!vr.ok) return { ok: false };
          const vCors = Boolean(vr.headers.get('access-control-allow-origin'));
          return {
            ok: true,
            cors: hasCors && vCors,
            needsProxy: !(hasCors && vCors),
            detectedType: 'hls',
            encrypted: false
          };
        }
      }
      if (text.includes('#EXTINF:')) {
        return {
          ok: true,
          cors: hasCors,
          needsProxy: !hasCors,
          detectedType: 'hls',
          encrypted: text.includes('#EXT-X-KEY')
        };
      }
    }

    return { ok: false };
  } catch {
    return { ok: false };
  } finally {
    clearTimeout(timer);
  }
}

const sigEntries = [...uniqueChecks.entries()];
const checkResults = new Map();
const BATCH = 35;

for (let i = 0; i < sigEntries.length; i += BATCH) {
  const slice = sigEntries.slice(i, i + BATCH);
  const res = await Promise.all(slice.map(([, c]) => verifyCandidate(c)));
  slice.forEach(([sig], idx) => checkResults.set(sig, res[idx]));
}

// Step 3: Build final clean, verified channel catalog
const categoryOrder = [
  'VTV',
  'VTVcab',
  'HTV & HTVC',
  'Phim & Giải trí',
  'Thể thao & Sự kiện',
  'Quốc tế',
  'Địa phương',
  'SCTV',
  'Thiếu nhi',
  'Radio'
];

function computePriority(c, ver) {
  // Best: Unencrypted HLS/DASH with CORS=* (plays everywhere: Web, LAN HTTP, Android, Android TV!)
  if (ver.cors && !ver.encrypted && ver.detectedType === 'hls') return 10;
  if (ver.cors && !ver.encrypted && ver.detectedType === 'dash') return 12;
  if (ver.detectedType === 'audio') return 14;
  // Next: ClearKey DASH with CORS=* (plays on localhost/HTTPS Web + Android/Android TV WebView!)
  if (ver.cors && ver.encrypted && ver.detectedType === 'dash') return 20;
  // Next: VieON HD Live (works via built-in CORS proxy on Web + native WebView proxy on Android/TV!)
  if (ver.detectedType === 'vieon-api') return 25;
  // Next: Non-CORS verified HLS/DASH (works via built-in CORS proxy!)
  if (!ver.cors && !ver.encrypted) return 30;
  return 40;
}

function buildLabel(c, ver) {
  let host = '';
  try { host = new URL(c.url).hostname.toLowerCase(); } catch {}
  if (ver.detectedType === 'vieon-api') return 'VieON HD';
  if (ver.detectedType === 'audio') return 'Radio';
  if (host.includes('vtvdigital.vn')) return 'VTVgo HLS';
  if (host.includes('onsports.vn')) return 'OnSports DASH';
  if (host.includes('vtvprime.vn')) return ver.encrypted ? 'VTVPrime DRM' : 'VTVPrime DASH';
  if (host.includes('seenow.vn')) return 'SeeNow DRM';
  if (host.includes('mytvnet.vn')) return 'MyTV DRM';
  if (host.includes('freem3u.xyz')) return 'HLS HD';
  if (host.includes('vmttv.dpdns.org')) return ver.encrypted ? 'TV360 DRM' : 'TV360 HD';
  if (host.includes('truyenhinhso.vn')) return 'TruyềnHìnhSố';
  return ver.detectedType === 'dash' ? (ver.encrypted ? 'DASH DRM' : 'DASH HD') : 'HLS HD';
}

const verifiedChannels = [];
let totalLiveSources = 0;

for (const ch of channelMap.values()) {
  const liveSources = [];
  for (const c of ch.candidates) {
    const sig = `${c.url}|${c.apiBody || ''}`;
    const ver = checkResults.get(sig);
    if (!ver || !ver.ok) continue;
    const priority = computePriority(c, ver);
    const baseLabel = buildLabel(c, ver);
    liveSources.push({
      url: c.url,
      type: ver.detectedType,
      label: baseLabel,
      priority,
      ...(c.clearKeys && ver.encrypted ? { clearKeys: c.clearKeys } : {}),
      ...(c.headers ? { headers: c.headers } : {}),
      ...(c.apiBody ? { apiBody: c.apiBody } : {}),
      ...(ver.needsProxy ? { needsProxy: true } : {})
    });
  }

  if (liveSources.length === 0) continue;

  liveSources.sort((a, b) => a.priority - b.priority);
  const formattedSources = liveSources.slice(0, 6).map(({ priority, ...rest }, idx) => ({
    ...rest,
    label: `S${idx + 1} · ${rest.label}`
  }));

  totalLiveSources += formattedSources.length;
  verifiedChannels.push({
    id: ch.id,
    title: ch.title,
    tvgId: ch.tvgId,
    logo: ch.logo,
    category: ch.category,
    order: ch.order,
    sources: formattedSources
  });
}

// Sort channels: VTV1 strictly first, then canonical category order, then natural Vietnamese numeric order
const viCollator = new Intl.Collator('vi', { numeric: true, sensitivity: 'base' });
verifiedChannels.sort((a, b) => {
  if (a.id === 'vtv1') return -1;
  if (b.id === 'vtv1') return 1;
  const ca = categoryOrder.indexOf(a.category);
  const cb = categoryOrder.indexOf(b.category);
  if (ca !== cb) return (ca === -1 ? 99 : ca) - (cb === -1 ? 99 : cb);
  const numA = a.title.match(/^(?:vtv|vtvcab|htv|sctv)\s*(\d+)/i);
  const numB = b.title.match(/^(?:vtv|vtvcab|htv|sctv)\s*(\d+)/i);
  if (numA && numB) {
    const diff = parseInt(numA[1], 10) - parseInt(numB[1], 10);
    if (diff !== 0) return diff;
  } else if (numA && !numB) return -1;
  else if (!numA && numB) return 1;
  return viCollator.compare(a.title, b.title);
});

const finalChannels = verifiedChannels.map(({ order, ...ch }, idx) => ({
  number: idx + 1,
  ...ch
}));

const outDir = path.join(projectRoot, 'src/data');
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(
  path.join(outDir, 'channels.json'),
  JSON.stringify(
    {
      generatedAt: new Date().toISOString(),
      remoteM3uUrls: [
        'https://raw.githubusercontent.com/vuminhthanh12/vuminhthanh12/main/vmttv',
        'https://raw.githubusercontent.com/vuminhthanh12/vuminhthanh12/main/tv.m3u',
        'https://raw.githubusercontent.com/khanh71/All-In-One-IPTV/main/http-iptv.m3u',
        'https://raw.githubusercontent.com/quanlehong539/TVPub/patch-3/TVPub%20IPTV'
      ],
      remoteM3uUrl: 'https://raw.githubusercontent.com/vuminhthanh12/vuminhthanh12/main/vmttv',
      epgUrl: 'https://epg.io.vn/epg.xml.gz',
      categories: categoryOrder.filter((c) => finalChannels.some((ch) => ch.category === c)),
      channels: finalChannels
    },
    null,
    2
  )
);

const byCat = {};
for (const ch of finalChannels) byCat[ch.category] = (byCat[ch.category] || 0) + 1;
console.log(`\n=== VERIFIED CATALOG COMPLETE ===`);
console.log(`Live verified channels: ${finalChannels.length} (${totalLiveSources} verified stream sources)`);
console.log('By category:', byCat);
console.log('\nTop 12 channels:');
for (const c of finalChannels.slice(0, 12)) {
  console.log(`  #${c.number} [${c.category}] ${c.title} (${c.sources.length} live) -> ${c.sources[0].label}${c.sources[0].needsProxy ? ' [PROXY]' : ''}${c.sources[0].clearKeys ? ' [DRM]' : ''}`);
}
