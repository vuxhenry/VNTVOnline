$ErrorActionPreference = "Stop"

# Use JDK 21 (required by Gradle 8.11 / AGP 8.7)
$jdk21 = "$env:USERPROFILE\.jdks\jdk-21.0.13.1+2"
if (Test-Path $jdk21) {
    $env:JAVA_HOME = $jdk21
    $env:PATH = "$env:JAVA_HOME\bin;$env:PATH"
}
$env:ANDROID_HOME = "$env:LOCALAPPDATA\Android\Sdk"

Set-Location $PSScriptRoot
npm run build
npx cap sync android

Set-Location "$PSScriptRoot\android"
.\gradlew.bat assembleRelease --no-daemon

$apkRelease = "$PSScriptRoot\android\app\build\outputs\apk\release\app-release.apk"
$relDir = "$PSScriptRoot\releases"
New-Item -ItemType Directory -Force -Path $relDir | Out-Null
Copy-Item -Force $apkRelease "$relDir\VNTVOnline-release.apk"
Copy-Item -Force $apkRelease "$relDir\VNTVOnline.apk"
Write-Host "Signed Release APK complete: $relDir\VNTVOnline-release.apk" -ForegroundColor Green
