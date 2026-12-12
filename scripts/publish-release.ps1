param(
    [string]$Tag = "",
    [string]$Notes = "",
    [string]$NotesFile = ""
)

$ErrorActionPreference = "Stop"

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$RepoDir = Split-Path -Parent $ScriptDir
$ManifestPath = Join-Path $RepoDir "android\AndroidManifest.xml"

$manifestText = Get-Content $ManifestPath -Raw -Encoding UTF8
if ($manifestText -match 'android:versionName="([^"]+)"') { $Version = $Matches[1] }
else { throw "android:versionName not found in AndroidManifest.xml" }

if ([string]::IsNullOrWhiteSpace($Tag)) { $Tag = "v$Version" }

# 优先使用单独的 UTF-8 说明文件，避免 Windows PowerShell 5.1 解析中文时的编码问题。
if ([string]::IsNullOrWhiteSpace($NotesFile)) {
    $candidate = Join-Path $ScriptDir "release-notes-$Tag.md"
    if (Test-Path $candidate) { $NotesFile = $candidate }
}
if (-not [string]::IsNullOrWhiteSpace($NotesFile)) {
    if (-not (Test-Path $NotesFile)) { throw "Notes file not found: $NotesFile" }
    $NotesFile = (Resolve-Path $NotesFile).Path
} elseif ([string]::IsNullOrWhiteSpace($Notes)) {
    $Notes = "FocusBox $Version`n`n- Android system notifications for task, check-in, digest, memo and pomodoro reminders`n- Fullscreen memo video player`n- In-app update from GitHub Releases`n`nUpdating keeps local data."
}

$ApkPath = Join-Path $RepoDir "release\focusbox-android-$Version.apk"
$ShaPath = "$ApkPath.sha256"
if (-not (Test-Path $ApkPath)) {
    throw "APK not found: $ApkPath. Run android\build.ps1 first."
}

$DesktopSetupPath = Join-Path $RepoDir "release\focusbox-desktop-setup-$Version.exe"
$DesktopShaPath = "$DesktopSetupPath.sha256"
$Assets = @($ApkPath)
if (Test-Path $ShaPath) { $Assets += $ShaPath }
if (Test-Path $DesktopSetupPath) {
    $Assets += $DesktopSetupPath
    if (Test-Path $DesktopShaPath) { $Assets += $DesktopShaPath }
} else {
    Write-Warning "Desktop installer not found: $DesktopSetupPath. Release will contain Android assets only."
}

$gh = Get-Command gh -ErrorAction SilentlyContinue
if (-not $gh) { throw "GitHub CLI (gh) is required. Install it and run 'gh auth login'." }

Push-Location $RepoDir
try {
    Write-Host "Publishing $Tag ..."
    $existingTags = @(gh release list --limit 100 --json tagName --jq '.[].tagName')
    if ($LASTEXITCODE -ne 0) { throw "gh release list failed" }
    if ($existingTags -contains $Tag) {
        Write-Host "Release $Tag exists, uploading assets with --clobber ..."
        foreach ($asset in $Assets) {
            gh release upload $Tag $asset --clobber
            if ($LASTEXITCODE -ne 0) { throw "gh release upload failed: $asset" }
        }
        if (-not [string]::IsNullOrWhiteSpace($NotesFile)) {
            gh release edit $Tag --notes-file $NotesFile
        } else {
            gh release edit $Tag --notes $Notes
        }
        if ($LASTEXITCODE -ne 0) { throw "gh release edit failed" }
    } else {
        $createArgs = @($Tag) + $Assets + @("--title", "专注盒子 $Version", "--target", "main")
        if (-not [string]::IsNullOrWhiteSpace($NotesFile)) {
            $createArgs += @("--notes-file", $NotesFile)
        } else {
            $createArgs += @("--notes", $Notes)
        }
        gh release create @createArgs
        if ($LASTEXITCODE -ne 0) { throw "gh release create failed" }
    }
    Write-Host "Done: https://github.com/nickkk333/focusbox/releases/tag/$Tag"
} finally {
    Pop-Location
}
