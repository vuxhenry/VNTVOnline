import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import os from 'node:os';

interface QueuedQrPayload {
  id: string;
  name: string;
  url: string;
  isPrivate: boolean;
  ts: number;
}

const qrInbox: QueuedQrPayload[] = [];

function getLanIp(): string {
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      if (net.family === 'IPv4' && !net.internal) return net.address;
    }
  }
  return '127.0.0.1';
}

const PHONE_SEND_HTML = `<!doctype html>
<html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Gửi nguồn M3U lên VNTVOnline</title>
<style>
  body{margin:0;font-family:system-ui,-apple-system,sans-serif;background:#090b10;color:#f1f5f9;display:flex;align-items:center;justify-content:center;min-height:100vh;padding:16px}
  .card{width:100%;max-width:420px;background:#121622;border:1px solid rgba(255,255,255,.12);border-radius:20px;padding:24px;box-shadow:0 20px 60px rgba(0,0,0,.6)}
  h1{margin:0 0 6px;font-size:20px} p{margin:0 0 18px;color:#94a3b8;font-size:13px}
  label{display:block;font-size:12px;font-weight:600;color:#cbd5e1;margin:12px 0 6px}
  input[type=text],input[type=url]{width:100%;box-sizing:border-box;padding:12px;border-radius:12px;border:1px solid rgba(255,255,255,.15);background:rgba(255,255,255,.06);color:#fff;font-size:14px}
  .chk{display:flex;align-items:center;gap:8px;margin:14px 0;font-size:13px;color:#e2e8f0}
  button{width:100%;padding:13px;border:0;border-radius:12px;background:linear-gradient(90deg,#e11d48,#f97316);color:#fff;font-weight:700;font-size:15px;cursor:pointer}
  #msg{margin-top:12px;font-size:13px;min-height:20px}
</style></head><body><div class="card">
<h1>VNTVOnline · Gửi nguồn M3U</h1>
<p>Dán link danh sách kênh M3U từ điện thoại để đẩy thẳng lên TV / Máy tính bảng.</p>
<form id="f">
  <label>Tên nguồn kênh</label>
  <input id="name" type="text" placeholder="Ví dụ: IPTV Cá nhân, Thể thao..." required>
  <label>Đường dẫn Playlist (.m3u / .m3u8)</label>
  <input id="url" type="url" placeholder="https://example.com/playlist.m3u" required>
  <label class="chk"><input id="priv" type="checkbox"> Khóa nguồn này bằng mã PIN</label>
  <button type="submit">Gửi lên thiết bị ngay</button>
</form>
<div id="msg"></div></div>
<script>
document.getElementById('f').onsubmit = async (e) => {
  e.preventDefault();
  const msg = document.getElementById('msg');
  msg.style.color = '#fbbf24'; msg.textContent = 'Đang gửi...';
  try {
    const r = await fetch('/__qr-sync/push', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: document.getElementById('name').value.trim(),
        url: document.getElementById('url').value.trim(),
        isPrivate: document.getElementById('priv').checked
      })
    });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    msg.style.color = '#34d399';
    msg.textContent = 'Đã gửi thành công! Thiết bị đang tự động nạp danh sách kênh.';
    document.getElementById('url').value = '';
  } catch (err) {
    msg.style.color = '#fb7185';
    msg.textContent = 'Lỗi gửi: ' + err.message;
  }
};
</script></body></html>`;

function qrSyncMiddleware(req: IncomingMessage, res: ServerResponse, next: () => void) {
  if (!req.url || !req.url.startsWith('/__qr-sync')) return next();

  const parsed = new URL(req.url, 'http://localhost');
  if (req.method === 'GET' && (parsed.pathname === '/__qr-sync' || parsed.pathname === '/__qr-sync/')) {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(PHONE_SEND_HTML);
    return;
  }

  if (req.method === 'GET' && parsed.pathname === '/__qr-sync/info') {
    const hostPort = req.headers.host?.split(':')[1] || '5178';
    res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
    res.end(JSON.stringify({ lanUrl: `http://${getLanIp()}:${hostPort}/__qr-sync` }));
    return;
  }

  if (req.method === 'GET' && parsed.pathname === '/__qr-sync/poll') {
    const items = qrInbox.splice(0, qrInbox.length);
    res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
    res.end(JSON.stringify({ items }));
    return;
  }

  if (req.method === 'POST' && parsed.pathname === '/__qr-sync/push') {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      try {
        const data = JSON.parse(body || '{}');
        if (!data.url || !String(data.url).startsWith('http')) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: 'URL không hợp lệ' }));
          return;
        }
        qrInbox.push({
          id: `qr-${Date.now().toString(36)}`,
          name: String(data.name || 'Nguồn từ điện thoại'),
          url: String(data.url),
          isPrivate: Boolean(data.isPrivate),
          ts: Date.now()
        });
        res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
        res.end(JSON.stringify({ ok: true }));
      } catch {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false }));
      }
    });
    return;
  }

  next();
}

function streamProxyMiddleware(req: IncomingMessage, res: ServerResponse, next: () => void) {
  if (!req.url || !req.url.startsWith('/__proxy')) {
    return next();
  }

  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
      'Access-Control-Allow-Headers': '*'
    });
    res.end();
    return;
  }

  (async () => {
    try {
      const parsed = new URL(req.url!, 'http://localhost');
      const target = parsed.searchParams.get('url');
      if (!target || (!target.startsWith('http://') && !target.startsWith('https://'))) {
        res.writeHead(400, { 'Content-Type': 'text/plain', 'Access-Control-Allow-Origin': '*' });
        res.end('Invalid proxy url');
        return;
      }

      const headers: Record<string, string> = {};
      const ua = parsed.searchParams.get('ua');
      const ref = parsed.searchParams.get('ref');
      if (ua) headers['User-Agent'] = ua;
      if (ref) headers['Referer'] = ref;
      if (req.headers.range) headers['Range'] = String(req.headers.range);

      const controller = new AbortController();
      req.on('close', () => {
        if (!res.writableEnded) controller.abort();
      });

      const upstream = await fetch(target, {
        method: req.method === 'HEAD' ? 'HEAD' : 'GET',
        headers,
        redirect: 'follow',
        signal: controller.signal
      });

      const finalUrl = upstream.url || target;
      const respHeaders: Record<string, string> = {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
        'Access-Control-Allow-Headers': '*',
        'Access-Control-Expose-Headers': 'X-Final-Url, Content-Range, Accept-Ranges',
        'X-Final-Url': finalUrl,
        'Cache-Control': 'no-cache'
      };
      const ct = upstream.headers.get('content-type');
      if (ct) respHeaders['Content-Type'] = ct;
      const cr = upstream.headers.get('content-range');
      if (cr) respHeaders['Content-Range'] = cr;
      const ar = upstream.headers.get('accept-ranges');
      if (ar) respHeaders['Accept-Ranges'] = ar;

      const lowerCt = (ct || '').toLowerCase();
      const lowerFinal = finalUrl.toLowerCase();
      const isHls =
        req.method !== 'HEAD' &&
        upstream.ok &&
        (lowerCt.includes('mpegurl') || lowerFinal.includes('.m3u8'));
      const isDash =
        req.method !== 'HEAD' &&
        upstream.ok &&
        (lowerCt.includes('dash+xml') || lowerFinal.includes('.mpd'));

      if (isHls || isDash) {
        const rawText = await upstream.text();
        let rewritten = rawText;
        if (isHls && rawText.includes('#EXTM3U')) {
          rewritten = rawText
            .split(/\r?\n/)
            .map((line) => {
              const trimmed = line.trim();
              if (!trimmed) return line;
              if (trimmed.startsWith('#')) {
                return line.replace(/URI="([^"]+)"/g, (_m, u: string) => {
                  try {
                    return `URI="${new URL(u, finalUrl).toString()}"`;
                  } catch {
                    return `URI="${u}"`;
                  }
                });
              }
              try {
                return new URL(trimmed, finalUrl).toString();
              } catch {
                return trimmed;
              }
            })
            .join('\n');
        } else if (isDash && rawText.includes('<MPD') && !rawText.includes('<BaseURL')) {
          const slashIdx = finalUrl.lastIndexOf('/');
          if (slashIdx > 8) {
            const baseDir = finalUrl
              .slice(0, slashIdx + 1)
              .replace(/&/g, '&amp;')
              .replace(/</g, '&lt;')
              .replace(/>/g, '&gt;');
            const mpdClose = rawText.indexOf('>', rawText.indexOf('<MPD'));
            if (mpdClose > 0) {
              rewritten = `${rawText.slice(0, mpdClose + 1)}\n  <BaseURL>${baseDir}</BaseURL>${rawText.slice(mpdClose + 1)}`;
            }
          }
        }
        const buf = Buffer.from(rewritten, 'utf8');
        respHeaders['Content-Length'] = String(buf.length);
        res.writeHead(upstream.status, respHeaders);
        res.end(buf);
        return;
      }

      const cl = upstream.headers.get('content-length');
      if (cl) respHeaders['Content-Length'] = cl;

      res.writeHead(upstream.status, respHeaders);
      if (upstream.body && req.method !== 'HEAD') {
        const nodeStream = Readable.fromWeb(upstream.body as Parameters<typeof Readable.fromWeb>[0]);
        nodeStream.on('error', () => {
          if (!res.destroyed && !res.writableEnded) res.end();
        });
        res.on('error', () => {
          nodeStream.destroy();
        });
        res.on('close', () => {
          if (!nodeStream.destroyed) nodeStream.destroy();
        });
        nodeStream.pipe(res);
      } else {
        res.end();
      }
    } catch (err) {
      if (res.destroyed || res.writableEnded) return;
      if (!res.headersSent) {
        res.writeHead(502, { 'Content-Type': 'text/plain', 'Access-Control-Allow-Origin': '*' });
      }
      res.end(`Proxy error: ${err instanceof Error ? err.message : 'unknown'}`);
    }
  })();
}

function vntvPlugin(): Plugin {
  return {
    name: 'vntv-middleware',
    configureServer(server) {
      server.middlewares.use(qrSyncMiddleware);
      server.middlewares.use(streamProxyMiddleware);
    },
    configurePreviewServer(server) {
      server.middlewares.use(qrSyncMiddleware);
      server.middlewares.use(streamProxyMiddleware);
    }
  };
}

export default defineConfig({
  base: './',
  plugins: [react(), tailwindcss(), vntvPlugin()],
  server: {
    host: true,
    port: 5178,
    watch: {
      ignored: ['**/android/**', '**/releases/**']
    }
  },
  build: {
    target: 'es2019',
    outDir: 'dist',
    sourcemap: false,
    chunkSizeWarningLimit: 900,
    rollupOptions: {
      output: {
        manualChunks: {
          'react-vendor': ['react', 'react-dom'],
          'icons-vendor': ['lucide-react'],
          'hls-engine': ['hls.js'],
          'shaka-engine': ['shaka-player']
        }
      }
    }
  }
});
