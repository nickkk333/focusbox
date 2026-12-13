param(
    [switch]$SkipInstaller
)

$ErrorActionPreference = "Stop"

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$RepoDir = Split-Path -Parent $ScriptDir
$PackageJson = Join-Path $RepoDir "package.json"
$Version = (Get-Content $PackageJson -Raw -Encoding UTF8 | ConvertFrom-Json).version
$ServerPath = Join-Path $RepoDir "desktop\server.mjs"
$ServerText = Get-Content $ServerPath -Raw -Encoding UTF8
if ($ServerText -notmatch "const APP_VERSION = '([^']+)'") {
    throw "desktop\server.mjs 中找不到 APP_VERSION"
}
if ($Matches[1] -ne $Version) {
    throw "版本不一致：package.json=$Version，desktop/server.mjs=$($Matches[1])"
}

$BuildRoot = Join-Path $RepoDir ".build\desktop"
$BuildDir = Join-Path $BuildRoot "build"
$StageDir = Join-Path $BuildRoot "package"
$ReleaseDir = Join-Path $RepoDir "release"
$BundlePath = Join-Path $BuildDir "server.cjs"
$SeaConfigPath = Join-Path $BuildDir "sea-config.json"
$BlobPath = Join-Path $BuildDir "sea-prep.blob"
$ExePath = Join-Path $BuildDir "FocusBoxDesktop.exe"
$IconPath = Join-Path $RepoDir "desktop\icon.ico"
$IssPath = Join-Path $RepoDir "desktop\installer.iss"

$NodeModules = Join-Path $RepoDir ".tools\desktop-build\node_modules"
$BuildToolsDir = Join-Path $RepoDir ".tools\desktop-build"
$Esbuild = Join-Path $NodeModules ".bin\esbuild.cmd"
$PostjectCli = Join-Path $NodeModules "postject\dist\cli.js"
$Rcedit = Join-Path $NodeModules "rcedit\bin\rcedit-x64.exe"
$Iscc = Join-Path $RepoDir ".tools\innosetup\app\ISCC.exe"

function Ensure-BuildTools {
    $missing = @()
    if (-not (Test-Path $Esbuild)) { $missing += "esbuild" }
    if (-not (Test-Path $PostjectCli)) { $missing += "postject" }
    if (-not (Test-Path $Rcedit)) { $missing += "rcedit" }
    if ($missing.Count -eq 0) { return }

    New-Item -ItemType Directory -Force -Path $BuildToolsDir | Out-Null
    $pkgPath = Join-Path $BuildToolsDir "package.json"
    if (-not (Test-Path $pkgPath)) {
        [IO.File]::WriteAllText(
            $pkgPath,
            '{"name":"focusbox-desktop-build","private":true}',
            (New-Object System.Text.UTF8Encoding($false))
        )
    }
    Write-Host "Installing desktop build tools: $($missing -join ', ')"
    Push-Location $BuildToolsDir
    try {
        npm install --no-package-lock --no-save esbuild postject rcedit
        if ($LASTEXITCODE -ne 0) { throw "npm install failed" }
    } finally {
        Pop-Location
    }
}

function Ensure-InnoSetup {
    if (Test-Path $Iscc) { return }
    $innoDir = Join-Path $RepoDir ".tools\innosetup"
    New-Item -ItemType Directory -Force -Path $innoDir | Out-Null
    $setup = Join-Path $innoDir "innosetup.exe"
    if (-not (Test-Path $setup)) {
        Write-Host "Downloading Inno Setup..."
        Invoke-WebRequest `
            -Uri "https://github.com/jrsoftware/issrc/releases/download/is-6_7_3/innosetup-6.7.3.exe" `
            -OutFile $setup
    }
    $appDir = Join-Path $innoDir "app"
    $process = Start-Process -FilePath $setup -ArgumentList @(
        "/VERYSILENT",
        "/SUPPRESSMSGBOXES",
        "/NORESTART",
        "/SP-",
        "/DIR=$appDir",
        "/NOICONS",
        "/CURRENTUSER"
    ) -PassThru -Wait
    if ($process.ExitCode -ne 0 -or -not (Test-Path $Iscc)) {
        throw "Inno Setup 安装失败"
    }
}

Ensure-BuildTools
Ensure-InnoSetup

if (Test-Path $BuildRoot) { Remove-Item $BuildRoot -Recurse -Force }
New-Item -ItemType Directory -Force -Path $BuildDir | Out-Null
New-Item -ItemType Directory -Force -Path $StageDir | Out-Null
New-Item -ItemType Directory -Force -Path $ReleaseDir | Out-Null

Write-Host "Bundling desktop server..."
& $Esbuild $ServerPath --bundle --platform=node --format=cjs --target=node22 --outfile=$BundlePath --log-level=warning
if ($LASTEXITCODE -ne 0 -or -not (Test-Path $BundlePath)) { throw "esbuild failed" }

# SEA 配置中的路径统一使用正斜杠，避免 JSON 反斜杠转义问题。
$seaConfig = [ordered]@{
    main = ($BundlePath -replace '\\', '/')
    output = ($BlobPath -replace '\\', '/')
    disableExperimentalSEAWarning = $true
}
$seaJson = $seaConfig | ConvertTo-Json -Compress
[IO.File]::WriteAllText(
    $SeaConfigPath,
    $seaJson,
    (New-Object System.Text.UTF8Encoding($false))
)

Write-Host "Creating Node SEA blob..."
& node --experimental-sea-config $SeaConfigPath
if ($LASTEXITCODE -ne 0 -or -not (Test-Path $BlobPath)) { throw "node --experimental-sea-config failed" }

$NodeExe = (& node -p "process.execPath").Trim()
Copy-Item $NodeExe $ExePath -Force

# rcedit 在 postject 注入 SEA 资源后会卡住，因此必须先写图标和版本信息，
# 再注入 SEA blob；postject 会保留已有的图标与版本资源。
Write-Host "Applying icon and version info..."
& $Rcedit $ExePath `
    --set-icon $IconPath `
    --set-file-version $Version `
    --set-product-version $Version `
    --set-version-string FileDescription "FocusBox Desktop" `
    --set-version-string ProductName "FocusBox Desktop" `
    --set-version-string CompanyName "FocusBox" `
    --set-version-string LegalCopyright "MIT License" `
    --set-version-string OriginalFilename "FocusBoxDesktop.exe"
if ($LASTEXITCODE -ne 0) { throw "rcedit failed" }

Write-Host "Injecting SEA blob..."
& node $PostjectCli $ExePath NODE_SEA_BLOB $BlobPath --sentinel-fuse NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2
if ($LASTEXITCODE -ne 0) { throw "postject failed" }

Write-Host "Setting Windows GUI subsystem..."
& node (Join-Path $ScriptDir "patch-pe-subsystem.cjs") $ExePath
if ($LASTEXITCODE -ne 0) { throw "patch-pe-subsystem failed" }

Write-Host "Building tray and native audio helper..."
$Csc = Join-Path $env:WINDIR "Microsoft.NET\Framework64\v4.0.30319\csc.exe"
if (-not (Test-Path $Csc)) {
    $Csc = Join-Path $env:WINDIR "Microsoft.NET\Framework\v4.0.30319\csc.exe"
}
if (-not (Test-Path $Csc)) { throw "找不到 .NET Framework csc.exe，无法编译托盘程序" }
$TrayExe = Join-Path $BuildDir "FocusBoxTray.exe"
& $Csc /nologo /target:winexe /optimize+ /win32icon:$IconPath /out:$TrayExe `
    /reference:System.dll /reference:System.Core.dll /reference:System.Drawing.dll `
    /reference:System.Windows.Forms.dll /reference:System.Net.Http.dll `
    (Join-Path $RepoDir "desktop\tray.cs")
if ($LASTEXITCODE -ne 0 -or -not (Test-Path $TrayExe)) { throw "FocusBoxTray.exe 编译失败" }

Write-Host "Staging installation files..."
Copy-Item $ExePath (Join-Path $StageDir "FocusBoxDesktop.exe") -Force
Copy-Item $TrayExe (Join-Path $StageDir "FocusBoxTray.exe") -Force
Copy-Item (Join-Path $RepoDir "LICENSE") (Join-Path $StageDir "LICENSE") -Force
$publicStage = Join-Path $StageDir "public"
New-Item -ItemType Directory -Force -Path $publicStage | Out-Null
Copy-Item (Join-Path $RepoDir "public\*") $publicStage -Recurse -Force

$readme = @"
FocusBox Desktop $Version

访问地址：http://localhost:8130

第一次使用：
1. 打开浏览器访问 http://localhost:8130
2. 在「设置 -> 网盘备份」填写 WebDAV 地址、账号、密码和备份目录
3. 打开「自动同步」并点击「立即同步」，即可与手机交换数据

本机数据目录：
%LOCALAPPDATA%\FocusBox\data

日志：
%LOCALAPPDATA%\FocusBox\data\logs\desktop.log

程序会在登录 Windows 后自动启动，并在任务栏通知区域显示「专注盒子」图标。
Windows 11 默认把新图标收进 ^ 隐藏图标区，可以拖到任务栏上固定显示。
随记录音使用 Windows 默认麦克风，由本地服务录制，不需要浏览器麦克风授权。

卸载程序不会删除本机数据。
"@
[IO.File]::WriteAllText(
    (Join-Path $StageDir "README.txt"),
    $readme,
    (New-Object System.Text.UTF8Encoding($true))
)

if ($SkipInstaller) {
    Write-Host "SkipInstaller specified; executable is at $ExePath"
    return
}

Write-Host "Building installer..."
& $Iscc `
    "/DMyAppVersion=$Version" `
    "/DStageDir=$StageDir" `
    "/DIconFile=$IconPath" `
    "/O$ReleaseDir" `
    $IssPath
if ($LASTEXITCODE -ne 0) { throw "Inno Setup compile failed" }

$SetupPath = Join-Path $ReleaseDir "focusbox-desktop-setup-$Version.exe"
if (-not (Test-Path $SetupPath)) { throw "安装包未生成：$SetupPath" }
$ShaPath = "$SetupPath.sha256"
$hash = (Get-FileHash $SetupPath -Algorithm SHA256).Hash.ToLower()
[IO.File]::WriteAllText(
    $ShaPath,
    "$hash  $(Split-Path $SetupPath -Leaf)`r`n",
    (New-Object System.Text.UTF8Encoding($false))
)

$sizeMb = [Math]::Round((Get-Item $SetupPath).Length / 1MB, 1)
Write-Host ""
Write-Host "Desktop installer: $SetupPath"
Write-Host "Size: $sizeMb MB"
Write-Host "SHA-256: $hash"
Write-Host "SHA file: $ShaPath"
