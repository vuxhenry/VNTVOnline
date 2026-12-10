package vn.vntvonline.app;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.NetworkInterface;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.Queue;
import java.util.concurrent.ConcurrentLinkedQueue;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Lightweight zero-dependency LAN HTTP server on port 8787 so users on Google TV / Tablet
 * can scan a QR code from their phone to push M3U playlist URLs straight into VNTVOnline.
 */
public class QrSyncServer {
    public static final int PORT = 8787;
    private volatile boolean running = false;
    private ServerSocket serverSocket;
    private final Queue<JSONObject> inbox = new ConcurrentLinkedQueue<>();

    private static final String SEND_PAGE_HTML =
        "<!doctype html><html lang='vi'><head><meta charset='utf-8'><meta name='viewport' content='width=device-width,initial-scale=1'>"
        + "<title>Gửi nguồn M3U lên VNTVOnline</title>"
        + "<style>body{margin:0;font-family:system-ui,sans-serif;background:#090b10;color:#f1f5f9;display:flex;align-items:center;justify-content:center;min-height:100vh;padding:16px}"
        + ".card{width:100%;max-width:420px;background:#121622;border:1px solid rgba(255,255,255,.12);border-radius:20px;padding:24px}"
        + "h1{margin:0 0 6px;font-size:20px}p{margin:0 0 18px;color:#94a3b8;font-size:13px}"
        + "label{display:block;font-size:12px;font-weight:600;color:#cbd5e1;margin:12px 0 6px}"
        + "input[type=text],input[type=url]{width:100%;box-sizing:border-box;padding:12px;border-radius:12px;border:1px solid rgba(255,255,255,.15);background:rgba(255,255,255,.06);color:#fff;font-size:14px}"
        + ".chk{display:flex;align-items:center;gap:8px;margin:14px 0;font-size:13px;color:#e2e8f0}"
        + "button{width:100%;padding:13px;border:0;border-radius:12px;background:#e11d48;color:#fff;font-weight:700;font-size:15px;cursor:pointer}"
        + "#msg{margin-top:12px;font-size:13px;min-height:20px}</style></head><body><div class='card'>"
        + "<h1>VNTVOnline · Gửi nguồn M3U</h1><p>Dán link M3U từ điện thoại để đẩy ngay lên Google TV / Máy tính bảng.</p>"
        + "<form id='f'><label>Tên nguồn kênh</label><input id='n' type='text' placeholder='IPTV Cá nhân...' required>"
        + "<label>Đường dẫn Playlist (.m3u / .m3u8)</label><input id='u' type='url' placeholder='https://...' required>"
        + "<label class='chk'><input id='p' type='checkbox'> Khóa nguồn này bằng mã PIN</label>"
        + "<button type='submit'>Gửi lên TV ngay</button></form><div id='msg'></div></div>"
        + "<script>document.getElementById('f').onsubmit=async e=>{e.preventDefault();const m=document.getElementById('msg');m.textContent='Đang gửi...';"
        + "try{const r=await fetch('/push',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:n.value.trim(),url:u.value.trim(),isPrivate:p.checked})});"
        + "if(!r.ok)throw new Error(r.status);m.style.color='#34d399';m.textContent='Đã gửi thành công! TV đang tự nạp kênh.';u.value='';}"
        + "catch(err){m.style.color='#fb7185';m.textContent='Lỗi gửi: '+err;}};</script></body></html>";

    public void start() {
        if (running) return;
        running = true;
        Thread t = new Thread(() -> {
            try {
                serverSocket = new ServerSocket(PORT);
                while (running) {
                    Socket client = serverSocket.accept();
                    new Thread(() -> handleClient(client)).start();
                }
            } catch (Exception ignored) {}
        }, "VNTV-QrSync");
        t.setDaemon(true);
        t.start();
    }

    public void stop() {
        running = false;
        try {
            if (serverSocket != null) serverSocket.close();
        } catch (Exception ignored) {}
    }

    public String getSyncUrl() {
        return "http://" + getLocalIpv4() + ":" + PORT + "/send-m3u";
    }

    public String pollItemsJson() {
        JSONArray arr = new JSONArray();
        JSONObject item;
        while ((item = inbox.poll()) != null) {
            arr.put(item);
        }
        return arr.toString();
    }

    private void handleClient(Socket socket) {
        try (Socket s = socket) {
            s.setSoTimeout(5000);
            BufferedReader reader = new BufferedReader(new InputStreamReader(s.getInputStream(), StandardCharsets.UTF_8));
            String reqLine = reader.readLine();
            if (reqLine == null) return;
            String[] parts = reqLine.split(" ");
            String method = parts.length > 0 ? parts[0] : "GET";
            String path = parts.length > 1 ? parts[1] : "/";

            int contentLength = 0;
            String line;
            while ((line = reader.readLine()) != null && !line.isEmpty()) {
                if (line.toLowerCase().startsWith("content-length:")) {
                    try { contentLength = Integer.parseInt(line.substring(15).trim()); } catch (Exception ignored) {}
                }
            }

            OutputStream out = s.getOutputStream();
            if ("POST".equalsIgnoreCase(method) && path.startsWith("/push")) {
                char[] buf = new char[Math.min(contentLength, 16384)];
                int read = 0;
                while (read < buf.length) {
                    int n = reader.read(buf, read, buf.length - read);
                    if (n < 0) break;
                    read += n;
                }
                JSONObject json = new JSONObject(new String(buf, 0, read));
                String url = json.optString("url", "");
                if (url.startsWith("http://") || url.startsWith("https://")) {
                    inbox.add(json);
                    writeResponse(out, 200, "application/json", "{\"ok\":true}");
                } else {
                    writeResponse(out, 400, "application/json", "{\"ok\":false}");
                }
            } else {
                writeResponse(out, 200, "text/html; charset=utf-8", SEND_PAGE_HTML);
            }
        } catch (Exception ignored) {}
    }

    private void writeResponse(OutputStream out, int status, String ct, String body) throws Exception {
        byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
        String head = "HTTP/1.1 " + status + " OK\r\nContent-Type: " + ct
            + "\r\nAccess-Control-Allow-Origin: *\r\nContent-Length: " + bytes.length
            + "\r\nConnection: close\r\n\r\n";
        out.write(head.getBytes(StandardCharsets.UTF_8));
        out.write(bytes);
        out.flush();
    }

    private String getLocalIpv4() {
        try {
            for (NetworkInterface nif : Collections.list(NetworkInterface.getNetworkInterfaces())) {
                if (!nif.isUp() || nif.isLoopback()) continue;
                for (InetAddress addr : Collections.list(nif.getInetAddresses())) {
                    if (addr instanceof Inet4Address && !addr.isLoopbackAddress()) {
                        return addr.getHostAddress();
                    }
                }
            }
        } catch (Exception ignored) {}
        return "127.0.0.1";
    }
}
