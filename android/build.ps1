$ErrorActionPreference = "Stop"

function Invoke-Native {
    if ($args.Count -lt 1) { throw "Invoke-Native: no command specified" }
    $file = [string]$args[0]
    $rest = @()
    if ($args.Count -gt 1) { $rest = $args[1..($args.Count - 1)] }
    & $file @rest
    if ($LASTEXITCODE -ne 0) { throw "Command failed ($LASTEXITCODE): $file $($rest -join ' ')" }
}

$ProjectDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$RepoDir = Split-Path -Parent $ProjectDir
Set-Location $ProjectDir

$Sdk = $env:ANDROID_SDK_ROOT
if ([string]::IsNullOrWhiteSpace($Sdk)) { $Sdk = $env:ANDROID_HOME }
if ([string]::IsNullOrWhiteSpace($Sdk)) { $Sdk = Join-Path $RepoDir ".tools\android-sdk" }
if (-not (Test-Path (Join-Path $Sdk "platforms\android-34\android.jar"))) {
    throw "Android SDK 34 not found at $Sdk. Set ANDROID_SDK_ROOT."
}

$JavaHome = $env:JAVA_HOME
if ([string]::IsNullOrWhiteSpace($JavaHome) -or -not (Test-Path (Join-Path $JavaHome "bin\javac.exe"))) {
    $candidates = @()
    $localJdk = Join-Path $RepoDir ".tools\jdk"
    if (Test-Path $localJdk) {
        $candidates = @(Get-ChildItem $localJdk -Directory |
            Where-Object { Test-Path (Join-Path $_.FullName "bin\javac.exe") } |
            Sort-Object Name -Descending)
    }
    if ($candidates.Count -gt 0) { $JavaHome = $candidates[0].FullName }
}
if ([string]::IsNullOrWhiteSpace($JavaHome) -or -not (Test-Path (Join-Path $JavaHome "bin\javac.exe"))) {
    throw "JDK 17 not found. Set JAVA_HOME."
}

$BuildToolsVersion = "34.0.0"
if ($env:ANDROID_BUILD_TOOLS_VERSION) { $BuildToolsVersion = $env:ANDROID_BUILD_TOOLS_VERSION }
$BuildTools = Join-Path $Sdk "build-tools\$BuildToolsVersion"
$aapt2 = Join-Path $BuildTools "aapt2.exe"
$d8 = Join-Path $BuildTools "d8.bat"
$zipalign = Join-Path $BuildTools "zipalign.exe"
$apksigner = Join-Path $BuildTools "apksigner.bat"
$androidJar = Join-Path $Sdk "platforms\android-34\android.jar"

foreach ($tool in @($aapt2, $d8, $zipalign, $apksigner, $androidJar)) {
    if (-not (Test-Path $tool)) { throw "Build tool not found: $tool" }
}

$env:JAVA_HOME = $JavaHome
$env:PATH = (Join-Path $JavaHome "bin") + ";" + $env:PATH

$manifestPath = Join-Path $ProjectDir "AndroidManifest.xml"
$manifestText = Get-Content $manifestPath -Raw -Encoding UTF8
if ($manifestText -match 'android:versionName="([^"]+)"') { $Version = $Matches[1] }
else { throw "android:versionName not found in AndroidManifest.xml" }
if ($manifestText -match 'android:versionCode="([^"]+)"') { $VersionCode = [int]$Matches[1] }
else { throw "android:versionCode not found in AndroidManifest.xml" }

$BuildDir = Join-Path $ProjectDir "build"
$DistDir = Join-Path $RepoDir "release"
$Keystore = Join-Path $ProjectDir "keystore\focusbox.jks"
$ApkName = "focusbox-android-$Version.apk"
$ApkPath = Join-Path $DistDir $ApkName

if (Test-Path $BuildDir) { Remove-Item $BuildDir -Recurse -Force }
New-Item -ItemType Directory -Force -Path $BuildDir | Out-Null
New-Item -ItemType Directory -Force -Path $DistDir | Out-Null
New-Item -ItemType Directory -Force -Path (Split-Path -Parent $Keystore) | Out-Null

Write-Host "Staging bundled web app..."
$assetsDir = Join-Path $BuildDir "assets"
$appAssets = Join-Path $assetsDir "app"
$bridgeAssets = Join-Path $assetsDir "bridge"
New-Item -ItemType Directory -Force -Path $appAssets | Out-Null
New-Item -ItemType Directory -Force -Path $bridgeAssets | Out-Null
Copy-Item (Join-Path $RepoDir "public\*") $appAssets -Recurse -Force
Copy-Item (Join-Path $ProjectDir "assets\bridge\*") $bridgeAssets -Recurse -Force
if (-not (Test-Path (Join-Path $appAssets "index.html"))) {
    throw "Bundled app assets are incomplete: public/index.html not found."
}
if (-not (Test-Path (Join-Path $bridgeAssets "local-api.js"))) {
    throw "Bundled bridge is incomplete: assets/bridge/local-api.js not found."
}

if (-not (Test-Path $Keystore)) {
    Write-Host "Generating self-signed update keystore..."
    Invoke-Native (Join-Path $JavaHome "bin\keytool.exe") -genkeypair -v `
        -keystore $Keystore -storetype JKS -alias focusbox `
        -keyalg RSA -keysize 2048 -validity 10000 `
        -storepass focusbox -keypass focusbox `
        -dname "CN=FocusBox, OU=FocusBox, O=FocusBox, L=Local, ST=Local, C=CN"
}

Write-Host "Compiling resources..."
$resZip = Join-Path $BuildDir "res.zip"
Invoke-Native $aapt2 compile --dir (Join-Path $ProjectDir "res") -o $resZip

Write-Host "Linking manifest and resources..."
$genDir = Join-Path $BuildDir "gen"
New-Item -ItemType Directory -Force -Path $genDir | Out-Null
$baseApk = Join-Path $BuildDir "base.apk"
Invoke-Native $aapt2 link -o $baseApk `
    -I $androidJar `
    --manifest $manifestPath `
    $resZip `
    --java $genDir `
    --auto-add-overlay

Write-Host "Compiling Java..."
$classesDir = Join-Path $BuildDir "classes"
New-Item -ItemType Directory -Force -Path $classesDir | Out-Null
$javaSources = @(
    Get-ChildItem (Join-Path $ProjectDir "src") -Recurse -Filter "*.java" |
        ForEach-Object { $_.FullName }
    Get-ChildItem $genDir -Recurse -Filter "*.java" |
        ForEach-Object { $_.FullName }
)
Invoke-Native (Join-Path $JavaHome "bin\javac.exe") -encoding UTF-8 -source 17 -target 17 `
    -classpath $androidJar -d $classesDir @javaSources

$classesJar = Join-Path $BuildDir "classes.jar"
Invoke-Native (Join-Path $JavaHome "bin\jar.exe") --create --file $classesJar -C $classesDir .

Write-Host "Dexing..."
$dexDir = Join-Path $BuildDir "dex"
New-Item -ItemType Directory -Force -Path $dexDir | Out-Null
Invoke-Native $d8 --lib $androidJar --min-api 24 --output $dexDir $classesJar

$unsignedApk = Join-Path $BuildDir "app-unsigned.apk"
Copy-Item $baseApk $unsignedApk -Force
$dexFile = Join-Path $dexDir "classes.dex"
if (-not (Test-Path $dexFile)) { throw "classes.dex was not generated." }
Invoke-Native (Join-Path $JavaHome "bin\jar.exe") --update --file $unsignedApk -C $dexDir classes.dex

# aapt2 -A stores Windows backslashes in the APK on some build tools, which
# breaks AssetManager lookups. Add the web assets with jar instead, so entry
# names always use forward slashes.
Write-Host "Adding bundled assets..."
Invoke-Native (Join-Path $JavaHome "bin\jar.exe") --update --file $unsignedApk -C $BuildDir assets

$alignedApk = Join-Path $BuildDir "app-aligned.apk"
Write-Host "Aligning..."
Invoke-Native $zipalign -f -p 4 $unsignedApk $alignedApk

Write-Host "Signing..."
Invoke-Native $apksigner sign `
    --ks $Keystore --ks-key-alias focusbox `
    --ks-pass pass:focusbox --key-pass pass:focusbox `
    --out $ApkPath $alignedApk

Write-Host "Verifying..."
Invoke-Native $apksigner verify --verbose --print-certs $ApkPath

$hash = (Get-FileHash -Algorithm SHA256 $ApkPath).Hash.ToLowerInvariant()
"$hash  $ApkName" | Set-Content -Path "$ApkPath.sha256" -Encoding ASCII

$apk = Get-Item $ApkPath
Write-Host ""
Write-Host "APK: $($apk.FullName)"
Write-Host ("Size: {0:N1} KB" -f ($apk.Length / 1KB))
Write-Host "Version: $Version ($VersionCode)"
