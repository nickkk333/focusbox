# FocusBox 桌面版

在 Windows 电脑上安装后在浏览器访问 `http://localhost:8130`，界面与 Android APK 相同，并通过 WebDAV 与手机增量同步。

## 安装版

从 GitHub Releases 下载：

```text
focusbox-desktop-setup-1.9.2.exe
```

双击安装即可。安装包未做商业代码签名，Windows 可能提示「未知发布者」，选择「仍要运行」即可。默认安装到：

```text
C:\Users\<用户名>\AppData\Local\Programs\FocusBox
```

安装过程不需要管理员权限。安装完成后：

- 浏览器会自动打开 `http://localhost:8130`；
- 开始菜单会出现「FocusBox Desktop」；
- 登录 Windows 后会自动启动后台服务，不弹控制台窗口；
- 任务栏通知区域会出现「专注盒子」图标，双击打开页面，右键可以打开数据目录、重启服务或退出。Windows 11 默认把新图标收进 `^` 隐藏图标区，可以把它拖到任务栏上固定显示；
- 随记录音使用 Windows 默认麦克风，由本地服务直接录制，不需要浏览器麦克风授权；
- 程序每 6 小时检查一次 GitHub Releases，也可以在启动 45 秒后自动检查；发现新版本会下载安装包、校验 SHA-256、静默覆盖安装并重启服务。

本机数据保存在：

```text
C:\Users\<用户名>\AppData\Local\FocusBox\data
```

日志：

```text
C:\Users\<用户名>\AppData\Local\FocusBox\data\logs\desktop.log
```

卸载程序会停止后台服务并删除安装目录，但**不会删除本机数据**，方便以后重装后继续使用。需要彻底清理时，手动删除上面的 `FocusBox` 数据目录。

## 第一次同步

1. 在手机和电脑上打开「设置 → 网盘备份」，填写同一个 WebDAV 地址、账号、密码和备份目录。
2. 两边都点击「测试连接」。
3. 在电脑端打开「自动同步」并点击「立即同步」；手机会在下次打开应用或写入数据后自动同步。
4. 首次同步会把一端已有的数据合并到另一端；之后按记录增量同步。

## 开发模式

需要 Node 18 或更高版本，不需要安装任何 npm 依赖：

```powershell
npm run desktop
# 或
node desktop/server.mjs --port 8130 --host 127.0.0.1
```

开发模式的数据保存在仓库的 `data/` 目录，不会使用安装版的数据目录。

## 构建安装包

需要 Node 18+。首次构建会自动下载 esbuild / postject / rcedit 和 Inno Setup：

```powershell
powershell -ExecutionPolicy Bypass -File scripts\build-desktop.ps1
```

输出：

```text
release/focusbox-desktop-setup-1.9.2.exe
release/focusbox-desktop-setup-1.9.2.exe.sha256
```

安装包使用 Node SEA 把服务端打包成 `FocusBoxDesktop.exe`，并设置为 Windows GUI 子系统，因此开机自启时不会出现黑色控制台窗口。

## 同步规则

- 同一条记录以 `updatedAt` 较新的版本为准，删除使用墓碑同步到其他设备。
- 两台设备同时修改同一条记录时采用最后修改时间；时间戳相同则用固定规则决胜。
- 记录和附件都保存原始内容，不压缩、不转码。
- 月度备份仍然是独立的手动功能，不会被自动同步修改或删除。

## 安全说明

- 桌面服务只监听 `127.0.0.1`，局域网内其他设备默认访问不到。
- WebDAV 账号密码保存在浏览器 `localStorage`，不会写入 `data/` 或云端同步文件。
- 自动更新只从本仓库的 GitHub Releases 下载安装包，并校验 SHA-256。
- 如果手动使用 `--host 0.0.0.0` 暴露到局域网，任何能访问该端口的人都能打开界面并读取本地数据；请只在可信网络中使用。
