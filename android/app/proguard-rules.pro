# Preserve Capacitor plugins and JS bridge methods under R8 minification
-keep class vn.vntvonline.app.MainActivity$VntvNativeBridge { *; }
-keepclassmembers class vn.vntvonline.app.MainActivity$VntvNativeBridge {
    @android.webkit.JavascriptInterface <methods>;
}
-keep @com.getcapacitor.annotation.CapacitorPlugin class * { *; }
-keepclassmembers class * {
    @com.getcapacitor.PluginMethod <methods>;
}
-keep class vn.vntvonline.app.NativePlayerPlugin { *; }
-keep class vn.vntvonline.app.AppUpdaterPlugin { *; }
-keep class vn.vntvonline.app.QrSyncServer { *; }

# Preserve AndroidX Media3 ExoPlayer classes
-keep class androidx.media3.** { *; }
-dontwarn androidx.media3.**
