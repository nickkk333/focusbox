param(
    [string]$Tag = "",
    [string]$Notes = ""
)

$ErrorActionPreference = "Stop"

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$RepoDir = Split-Path -Parent $ScriptDir
$ManifestPath = Join-Path $RepoDir "android\AndroidManifest.xml"

$manifestText = Get-Content $ManifestPath -Raw -Encoding UTF8
if ($manifestText -match 'android:versionName="([^"]+)"') { $Version = $Matches[1] }
else { throw "android:versionName not found in AndroidManifest.xml" }

if ([string]::IsNullOrWhiteSpace($Tag)) { $Tag = "v$Version" }
if ([string]::IsNullOrWhiteSpace($Notes)) {
    $Notes = @"
专注盒子 $Version

- Android 系统通知：任务截止、每日打卡、每日汇总、随记与番茄结束提醒，关闭应用后也会按时弹出
- 随记视频改为全屏浮层播放
- 设置中可直接从 GitHub 检查、下载并覆盖安装新版本

覆盖安装不会清除本机数据。
"@
}

$ApkPath = Join-Path $RepoDir "release\focusbox-android-$Version.apk"
$ShaPath = "$ApkPath.sha256"
if (-not (Test-Path $ApkPath)) {
    throw "APK not found: $ApkPath. Run android\build.ps1 first."
}

$gh = Get-Command gh -ErrorAction SilentlyContinue
if (-not $gh) { throw "GitHub CLI (gh) is required. Install it and run 'gh auth login'." }

Push-Location $RepoDir
try {
    Write-Host "Publishing $Tag ..."
    gh release view $Tag --json tagName 2>$null | Out-Null
    if ($LASTEXITCODE -eq 0) {
        Write-Host "Release $Tag exists, uploading assets with --clobber ..."
        gh release upload $Tag $ApkPath --clobber
        if ($LASTEXITCODE -ne 0) { throw "gh release upload failed" }
        if (Test-Path $ShaPath) {
            gh release upload $Tag $ShaPath --clobber
            if ($LASTEXITCODE -ne 0) { throw "gh release upload (sha256) failed" }
        }
        gh release edit $Tag --notes $Notes
    } else {
        $assets = @($ApkPath)
        if (Test-Path $ShaPath) { $assets += $ShaPath }
        gh release create $Tag @assets --title "专注盒子 $Version" --notes $Notes --target main
        if ($LASTEXITCODE -ne 0) { throw "gh release create failed" }
    }
    Write-Host "Done: https://github.com/nickkk333/focusbox/releases/tag/$Tag"
} finally {
    Pop-Location
}
