package vn.vntvonline.app;

import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import androidx.core.content.FileProvider;
import androidx.core.content.pm.PackageInfoCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.concurrent.atomic.AtomicBoolean;

@CapacitorPlugin(name = "AppUpdater")
public class AppUpdaterPlugin extends Plugin {
    private final AtomicBoolean downloading = new AtomicBoolean(false);
    private volatile File pendingInstallApk = null;

    @PluginMethod
    public void getAppVersion(PluginCall call) {
        try {
            Context ctx = getContext();
            PackageInfo pInfo = ctx.getPackageManager().getPackageInfo(ctx.getPackageName(), 0);
            long versionCode = PackageInfoCompat.getLongVersionCode(pInfo);
            String versionName = pInfo.versionName != null ? pInfo.versionName : "1.0.0";
            JSObject ret = new JSObject();
            ret.put("versionName", versionName);
            ret.put("versionCode", versionCode);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("Unable to read app version: " + e.getMessage());
        }
    }

    @PluginMethod
    public void canRequestPackageInstalls(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("allowed", canInstallPackages());
        call.resolve(ret);
    }

    @PluginMethod
    public void openInstallPermissionSettings(PluginCall call) {
        openUnknownAppSourcesSettings();
        call.resolve();
    }

    @PluginMethod
    public void downloadAndInstall(PluginCall call) {
        final String apkUrl = call.getString("url");
        if (apkUrl == null || (!apkUrl.startsWith("http://") && !apkUrl.startsWith("https://"))) {
            call.reject("URL tải APK không hợp lệ");
            return;
        }

        if (!downloading.compareAndSet(false, true)) {
            call.reject("Đang tải bản cập nhật...");
            return;
        }

        emitProgress("downloading", 0, 0, -1, null);

        new Thread(() -> {
            HttpURLConnection conn = null;
            try {
                File updatesDir = new File(getContext().getCacheDir(), "updates");
                if (!updatesDir.exists() && !updatesDir.mkdirs()) {
                    throw new Exception("Không thể tạo thư mục lưu bản cập nhật");
                }
                File tempFile = new File(updatesDir, "VNTVOnline-update.apk.part");
                File targetFile = new File(updatesDir, "VNTVOnline-update.apk");
                if (tempFile.exists()) tempFile.delete();

                conn = openWithRedirects(apkUrl, 6);
                int status = conn.getResponseCode();
                if (status < 200 || status >= 300) {
                    throw new Exception("Máy chủ tải APK trả về HTTP " + status);
                }

                long totalBytes = conn.getContentLengthLong();
                long downloaded = 0;
                int lastPct = -1;

                try (InputStream in = conn.getInputStream(); FileOutputStream out = new FileOutputStream(tempFile)) {
                    byte[] buffer = new byte[16384];
                    int read;
                    while ((read = in.read(buffer)) != -1) {
                        out.write(buffer, 0, read);
                        downloaded += read;
                        if (totalBytes > 0) {
                            int pct = (int) Math.min(99, (downloaded * 100L) / totalBytes);
                            if (pct != lastPct) {
                                lastPct = pct;
                                emitProgress("downloading", pct, downloaded, totalBytes, null);
                            }
                        } else if (downloaded % (256 * 1024) < 16384) {
                            emitProgress("downloading", 0, downloaded, -1, null);
                        }
                    }
                    out.flush();
                }

                if (downloaded < 100_000) {
                    tempFile.delete();
                    throw new Exception("Tệp APK tải về không hợp lệ (dung lượng quá nhỏ)");
                }

                if (targetFile.exists()) targetFile.delete();
                if (!tempFile.renameTo(targetFile)) {
                    throw new Exception("Không thể lưu tệp APK cập nhật");
                }

                downloading.set(false);
                triggerInstallOnUiThread(targetFile, call);
            } catch (Exception e) {
                downloading.set(false);
                String msg = e.getMessage() != null ? e.getMessage() : "Lỗi tải bản cập nhật";
                emitProgress("error", 0, 0, -1, msg);
                call.reject(msg);
            } finally {
                if (conn != null) conn.disconnect();
            }
        }, "VNTV-ApkUpdater").start();
    }

    private void triggerInstallOnUiThread(File apkFile, PluginCall call) {
        if (getActivity() == null) {
            if (call != null) call.reject("Activity unavailable");
            return;
        }
        getActivity().runOnUiThread(() -> {
            try {
                if (!canInstallPackages()) {
                    pendingInstallApk = apkFile;
                    emitProgress(
                        "permission_required",
                        100,
                        apkFile.length(),
                        apkFile.length(),
                        "Cần cấp quyền 'Cài đặt ứng dụng không xác định' cho VNTVOnline, sau đó quay lại để tự động cài đặt."
                    );
                    openUnknownAppSourcesSettings();
                    if (call != null) {
                        JSObject ret = new JSObject();
                        ret.put("status", "permission_required");
                        call.resolve(ret);
                    }
                    return;
                }

                pendingInstallApk = null;
                emitProgress("installing", 100, apkFile.length(), apkFile.length(), null);
                launchPackageInstaller(apkFile);

                if (call != null) {
                    JSObject ret = new JSObject();
                    ret.put("status", "installing");
                    call.resolve(ret);
                }
            } catch (Exception e) {
                String msg = "Không mở được trình cài đặt APK: " + e.getMessage();
                emitProgress("error", 100, apkFile.length(), apkFile.length(), msg);
                if (call != null) call.reject(msg);
            }
        });
    }

    private boolean canInstallPackages() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            return getContext().getPackageManager().canRequestPackageInstalls();
        }
        return true;
    }

    private void openUnknownAppSourcesSettings() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O || getActivity() == null) return;
        suppressMainActivityLeaveExit();
        try {
            Intent intent = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES);
            intent.setData(Uri.parse("package:" + getContext().getPackageName()));
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getActivity().startActivity(intent);
        } catch (Exception ignored) {
            // Fallback to app details settings on TV ROMs without dedicated unknown-sources screen
            try {
                Intent fallback = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
                fallback.setData(Uri.parse("package:" + getContext().getPackageName()));
                fallback.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                getActivity().startActivity(fallback);
            } catch (Exception ignored2) {}
        }
    }

    private void launchPackageInstaller(File apkFile) {
        Context ctx = getContext();
        Uri apkUri = FileProvider.getUriForFile(ctx, ctx.getPackageName() + ".fileprovider", apkFile);
        Intent intent = new Intent(Intent.ACTION_VIEW);
        intent.setDataAndType(apkUri, "application/vnd.android.package-archive");
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);

        // Stop active video playback and prevent Google TV onUserLeaveHint from closing before installer opens
        NativePlayerPlugin.stopActivePlaybackImmediately();
        suppressMainActivityLeaveExit();

        getActivity().startActivity(intent);
    }

    private void suppressMainActivityLeaveExit() {
        if (getActivity() instanceof MainActivity) {
            ((MainActivity) getActivity()).suppressNextUserLeaveExit();
        }
    }

    private HttpURLConnection openWithRedirects(String urlStr, int maxRedirects) throws Exception {
        String current = urlStr;
        for (int i = 0; i <= maxRedirects; i++) {
            HttpURLConnection conn = (HttpURLConnection) new URL(current).openConnection();
            conn.setInstanceFollowRedirects(false);
            conn.setConnectTimeout(15000);
            conn.setReadTimeout(30000);
            conn.setRequestMethod("GET");
            conn.setRequestProperty("User-Agent", "VNTVOnline-Updater/3.0");
            int code = conn.getResponseCode();
            if (code == 301 || code == 302 || code == 303 || code == 307 || code == 308) {
                String loc = conn.getHeaderField("Location");
                conn.disconnect();
                if (loc == null) return conn;
                current = new URL(new URL(current), loc).toString();
                continue;
            }
            return conn;
        }
        throw new Exception("Quá nhiều lần chuyển hướng khi tải APK");
    }

    private void emitProgress(String status, int progress, long downloadedBytes, long totalBytes, String message) {
        JSObject ev = new JSObject();
        ev.put("status", status);
        ev.put("progress", progress);
        ev.put("downloadedBytes", downloadedBytes);
        ev.put("totalBytes", totalBytes);
        if (message != null) ev.put("message", message);
        notifyListeners("updateProgress", ev);
    }

    @Override
    protected void handleOnResume() {
        super.handleOnResume();
        File pending = pendingInstallApk;
        if (pending != null && pending.exists() && canInstallPackages()) {
            pendingInstallApk = null;
            triggerInstallOnUiThread(pending, null);
        }
    }
}
