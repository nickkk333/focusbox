# 专注盒子 FocusBox

一个把 **随记**、**番茄钟** 与 **目标清单** 放在一起的 Android 离线效率工具，参考了 [Pomotroid](https://github.com/Splode/pomotroid)、[Memos](https://github.com/usememos/memos) 与 [Super Productivity](https://github.com/super-productivity/super-productivity) 的核心体验。

Android 应用完全离线，不需要服务器、不需要登录，也不会默认上传数据。目标、随记、番茄钟、统计、提醒与设置都保存在本机；需要异地保存时，可以在设置里手动通过 WebDAV 按月份备份到网盘或 NAS。仓库另外附带一个可选的桌面版：在电脑上运行本地 Node 服务，用浏览器打开同一套界面，并通过同一个 WebDAV 目录与手机增量同步。

![专注盒子界面预览](docs/screenshot.png)

> 上图使用示例数据展示，首次启动时只会包含三个默认项目与一条欢迎随记。

## 下载与安装

Android 安装包：

```text
release/focusbox-android-1.9.8.apk
```

Windows 桌面安装包：

```text
release/focusbox-desktop-setup-1.9.8.exe
```

把 APK 传到手机安装，允许「安装未知来源应用」即可。应用最低支持 Android 7.0（API 24）。

安装后可以直接在「设置 → 应用更新」里检查 GitHub Releases 上的新版本，下载后由系统安装器覆盖安装，不需要再手动传 APK。覆盖安装不会清除本机数据。

桌面安装包默认安装到当前用户的 C 盘目录，不需要管理员权限；安装后自动在登录 Windows 时启动，并可从开始菜单打开 `http://localhost:8130`。安装包未做商业代码签名，Windows 可能提示「未知发布者」，选择「仍要运行」即可。

## 功能特点

### 今日工作台
- 今日专注时长、完成番茄数、完成目标数、连续专注天数与逾期目标概览
- 当前日期落在「开始日期～截止日期」区间内的一级目标会显示在今日，可快速勾选完成或直接开始专注
- 快速添加今日目标
- 随手写随记，支持置顶、标签与图片、视频、录音、任意文件附件
- 最近随记预览与置顶标记

### 目标
- 目标与任务已合并为一套：每个项目下可以创建多个一级目标，每个一级目标最多再拆出一级二级目标（最多两层）
- 列表页只显示一级目标，可展开 / 收起二级目标，并用「一级」「二级」标签区分层级；父目标自动汇总二级目标完成进度
- 支持「单次目标」与「每日打卡目标」（每日打卡只能用于一级目标）：单次目标完成后结束，每日打卡目标在开始～结束日期之间每天出现
- 每日打卡目标可在详情日历中查看每天的打卡情况，并随时补看已打卡 / 未打卡日期
- 项目分类（内置「工作 / 生活 / 学习」，可自行增删改）
- 优先级、开始日期、截止日期、预计时长与说明
- 列表页不显示完成圆圈，点进详情后可用小圆圈标记完成
- 目标详情里可以直接查看和发布随记，二级目标也能独立记录进展
- 手动记录投入时间，自动汇总番茄专注时长
- 按状态、项目、优先级筛选，支持关键词搜索（同时匹配二级目标）
- 目标详情自动保存；完成目标或每日打卡仅更新目标状态与统计，不自动写入随记
- 删除一级目标会一并删除其二级目标，关联随记保留并解除关联
- 旧版本的任务、子任务与目标数据会在升级后自动迁移：旧任务作为一级目标，旧子任务与旧目标迁移为二级目标

### 番茄钟
- 专注 / 短休息 / 长休息三种模式
- 自定义专注时长、休息时长与长休息间隔
- 每日专注目标与进度环
- 自动开始休息 / 自动开始下一轮专注
- 完成提示音与系统通知
- 计时状态写入 `localStorage`，刷新页面后可恢复
- 完成或提前结束的专注会记录到本机统计

### 消息提醒
- 应用内消息中心：右上角铃铛显示未读数，支持全部已读与单条删除
- 目标截止提醒、每日打卡提醒、每日待办汇总、每日随记提醒与番茄结束提醒
- 提醒时间与时区均可在「设置 → 消息提醒」中调整
- 提醒通过 Android 系统通知送达，由 `AlarmManager` 在后台定时触发；应用退到后台或关闭后仍会按设定时间弹出
- 首次启动会请求通知权限；Android 13+ 需允许「通知」，部分系统还需要允许自启动才能稳定收到提醒
- 所有提醒计划只保存在这台手机上，不会上传或推送到任何外部服务

### 随记
- Markdown 渲染：标题、加粗、斜体、删除线、高亮、行内代码、代码块、引用、列表、任务列表、链接
- 编辑器内置 Markdown 快捷工具栏：粗体、斜体、标题、列表、待办、引用、代码与链接，手机上不用记语法也能排版
- `#标签` 自动提取与聚合
- 搜索、按标签筛选、置顶、归档、编辑与删除
- 发布或编辑随记时可以关联一级或二级目标，随记卡片与首页最近随记可点击跳回目标
- 支持上传图片、视频、录音和任意类型文件，也可直接调用相机拍照、录像或使用手机麦克风实时录音
- 上传的附件一律保存原始文件，不压缩、不转码；随记支持多选上传，单条最多 12 个附件
- 图片按屏幕宽度铺满展示，视频缩略图使用首帧画面；每条随记的附件只占一行，左右滑动查看
- 随记右上角的相册按钮可查看全部附件，方块缩略图排布，点击即可全屏查看、播放录音或打开文件；文件可另存到手机
- 录音在应用内直接完成，可暂停查看时长；任意文件可交给系统应用打开，或通过系统文件保存器存到手机
- 每条随记显示精确到分钟的日期与时间
- 归档页提供按月日历：有记录的日期带标识，点击日期只看当天
- 当天还没有写随记时，会在设置的提醒时间（默认 23:00）收到提醒

### 统计
- 最近 7 / 30 / 90 天专注趋势与专注热力图
- 目标完成概览、项目时间分布
- 日均专注、最佳一天、活跃天数、新增随记等洞察

### 设置与数据
- 主题：浅色 / 深色 / 跟随系统
- 番茄钟参数、系统通知开关与提醒设置
- WebDAV 网盘备份与按月恢复
- 可选的跨设备自动同步：手机与电脑通过同一个 WebDAV 目录同步全部记录与附件
- 按月删除本机随记及其附件
- 一键恢复初始示例数据

## 电脑浏览器与跨设备同步

Windows 桌面版提供安装包 `focusbox-desktop-setup-1.9.8.exe`。安装到当前用户的 C 盘目录后：

- 浏览器访问 `http://localhost:8130`；
- 开机登录 Windows 后自动启动后台服务，不显示控制台窗口；
- 任务栏通知区域提供「专注盒子」托盘图标，可打开页面、打开数据目录、重启服务或退出；Windows 11 默认把它收进 `^` 隐藏图标区；
- 随记录音使用 Windows 默认麦克风，由本地服务直接录制，不依赖浏览器麦克风授权；
- 自动检查 GitHub Releases，发现新版本后下载、校验 SHA-256、静默覆盖安装并重启；
- 服务只监听 `127.0.0.1`，局域网其他设备默认访问不到；
- 本机数据保存在 `%LOCALAPPDATA%\FocusBox\data`。

第一次使用时：

1. 在「设置 → 网盘备份」填写与手机相同的 WebDAV 地址、账号、密码和备份目录；
2. 点击「测试连接」；
3. 打开「自动同步」，再点击「立即同步」。

开发或调试也可以直接运行 Node 服务（需要 Node 18+）：

```powershell
npm run desktop
# 或
node desktop/server.mjs --port 8130 --host 127.0.0.1
```

开发模式的数据保存在仓库的 `data/` 目录。

手机和电脑会共用 `<备份目录>/sync/`：

```text
<备份目录>/sync/state.json              文本记录、设置、删除标记与设备信息
<备份目录>/sync/media/<原始文件名>      原始附件文件，保留原文件名与后缀，按需上传 / 下载
```

同步规则：

- 按记录 ID 合并，同一条记录以 `updatedAt` 较新的版本为准；删除会在其他设备同步删除。
- 两台设备同时修改同一条记录时采用最后修改时间；时间戳相同则用固定规则决胜，避免反复覆盖。
- 附件只在需要时传输，始终保存原始文件；网盘中的附件保留原始文件名与后缀，可以直接打开查看，重名附件会追加 `(2)`、`(3)` 区分。
- 自动同步会在应用启动、回到前台和本地写入后触发，并每 2 分钟检查一次。手机端不要求常驻。
- 电脑端默认只监听 `127.0.0.1`，不会暴露到局域网。若确实需要从其他电脑访问，可加 `--host 0.0.0.0`，并自行确保网络与访问安全。

## 网盘备份（WebDAV）

月度备份仍然完全手动触发；跨设备同步是独立的可选功能，两者互不影响。

云端目录结构：

```text
<备份目录>/2026-12/records.json
<备份目录>/2026-12/media/<原始文件名>
<备份目录>/2026-11/records.json
<备份目录>/2026-11/media/<原始文件名>
```

- 每次备份当前月份的全部数据，写入该月文件夹；同一个月再次备份会覆盖该月的 `records.json` 与附件文件。
- 备份包含项目、一级与二级目标、每日打卡、投入时间、全部随记（含归档、标签、目标关联、附件元数据与原始时间戳）、专注记录与设置。
- 图片、视频、录音与文件作为独立文件上传到 `media/`，保留原始文件名与后缀，网盘里可以直接点开查看；重名附件会追加 `(2)`、`(3)` 区分。
- 网盘里的旧月份不会被应用删除；需要清理时请自行在网盘侧操作。
- 恢复按月进行，按「记录 ID + 原始时间戳」合并到手机：不会清空手机上的新数据，也不会产生重复记录；附件会一并恢复到本机。
- 随记时间精确到分钟，重复备份、删除后恢复或多次恢复都不会产生重复的时间点记录。
- 「删除本机某月」只删除该月随记和对应附件；目标、项目、专注记录、其他月份和云端备份都不受影响。
- WebDAV 地址、用户名、密码只保存在这台手机的本机存储中，不会写入云端备份文件。

支持任何标准 WebDAV 服务，例如群晖 / 威联通 / TrueNAS 等 NAS、Nextcloud，或提供 WebDAV 入口的网盘与网关服务。若使用 HTTPS，请确保证书有效；也可以使用局域网内的 `http://` 地址。

「备份目录」是相对 WebDAV 地址的路径，并且必须可写。部分 NAS（例如飞牛 fnOS）只把共享目录开放为可写，WebDAV 根目录本身不能新建文件夹：此时把地址填到共享目录（如 `http://nas:5005/Folder`）、目录填 `FocusBox`，或地址填根、目录填 `Folder/FocusBox`。「测试连接」会同时检查备份目录能否创建，失败时会提示如何调整。

## 应用更新（GitHub Releases）

应用内更新读取本仓库的 GitHub Releases：

1. 在「设置 → 应用更新」点击「检查更新」。
2. 发现新版本后点击「下载并安装」，APK 会下载到应用缓存。
3. 系统安装器打开后确认覆盖安装；Android 8+ 需要允许「专注盒子」安装未知应用。
4. 覆盖安装沿用同一个签名，`localStorage` 与 IndexedDB 中的数据会保留。

发布新版本：

```powershell
powershell -ExecutionPolicy Bypass -File android\build.ps1
powershell -ExecutionPolicy Bypass -File scripts\build-desktop.ps1
powershell -ExecutionPolicy Bypass -File scripts\publish-release.ps1
```

发布脚本会读取 `AndroidManifest.xml` 中的版本号，创建 `v1.9.8` 形式的 Release，并上传 APK、Windows 桌面安装包及各自的 SHA-256 校验文件；如果存在 `scripts/release-notes-v1.9.8.md`，会自动作为 Release 说明。请务必使用仓库内的 `android/keystore/focusbox.jks` 签名，否则系统会拒绝覆盖安装。

应用内更新只接受 `https://github.com/...` 的 APK 地址，并在安装前用 `PackageManager` 校验包名与版本号；不会自动静默安装，仍由用户在系统安装器中确认。

## 数据保存位置

- 文字数据与设置（Android）：WebView `localStorage` 中的 `focusbox.local.v2`。
- 图片、视频、录音与文件附件（Android）：WebView IndexedDB 的 `focusbox-media / files`。
- 文字数据与设置（桌面安装版）：`%LOCALAPPDATA%\FocusBox\data\focusbox-desktop-data.json`。
- 文字数据与设置（桌面开发模式）：仓库下的 `data/focusbox-desktop-data.json`。
- 桌面日志：`%LOCALAPPDATA%\FocusBox\data\logs\desktop.log`。
- 桌面浏览器附件：浏览器 IndexedDB 的 `focusbox-media / files`。
- WebDAV 配置：`localStorage` 中的 `focusbox.backup.webdav.v1`；同步开关与上次同步状态也保存在本机。
- 系统提醒计划：原生 `SharedPreferences` 中的 `focusbox.reminders`，只保存未来几天的提醒时间与文案。
- 应用声明 `android:allowBackup="false"`，系统云备份不会带走本机数据。卸载应用会删除全部本地数据，请先备份到网盘。

## 构建

### Android

需要 JDK 17、Android SDK Platform 34 与 Build Tools 34.0.0。仓库的 `.tools/` 目录可直接使用，也可以设置 `JAVA_HOME` / `ANDROID_SDK_ROOT`。

```powershell
powershell -ExecutionPolicy Bypass -File android\build.ps1
```

输出：

```text
release/focusbox-android-1.9.8.apk
release/focusbox-android-1.9.8.apk.sha256
```

### Windows 桌面安装包

需要 Node 18+。首次构建会自动下载 esbuild、postject、rcedit 与 Inno Setup：

```powershell
powershell -ExecutionPolicy Bypass -File scripts\build-desktop.ps1
```

输出：

```text
release/focusbox-desktop-setup-1.9.8.exe
release/focusbox-desktop-setup-1.9.8.exe.sha256
```

安装包会把 Node 服务端打包成 `FocusBoxDesktop.exe`，设置为 Windows GUI 子系统，并写入当前用户的启动项。自动更新从 GitHub Releases 读取同版本号的桌面安装包和 SHA-256 文件。

构建时会：

1. 把 `public/` 复制为 APK 内的 `assets/app/`。
2. 把 `android/assets/bridge/` 复制为 APK 内的 `assets/bridge/`。
3. 用虚拟源 `https://focusbox.app/` 加载页面，避免 `file://` 下 ES Modules 无法工作。
4. 使用仓库内的 `android/keystore/focusbox.jks` 签名，可覆盖安装旧版本。

更多 Android 构建与实现说明见 [`android/README.md`](android/README.md)。

## 目录结构

```text
public/                 APK 与桌面版共用的界面源码
desktop/                电脑浏览器使用的本地 Node 服务
android/                Android 工程、原生桥接与构建脚本
android/assets/bridge/  离线 API（local-api.js）与原生桥接层
docs/                   截图
release/                构建输出（不入库）
```

仓库不再包含服务器与网页部署入口。
