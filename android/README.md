# FocusBox Android（离线版）

完全离线的 Android 客户端：网页界面与本地数据层都打包在 APK 内，安装后直接使用，不需要服务器、不需要填写地址、不需要登录。

- 任务、番茄钟、随记、统计、设置与提醒全部可用。
- 随记支持精确到分钟的时间、按月归档日历，以及每日随记提醒（默认 23:00，可在设置中调整）。
- 提醒通过 Android 系统通知送达，由 `AlarmManager` 排期，应用退到后台或关闭后仍会按时弹出；提醒计划只保存在本机，不会推送到任何外部服务。
- 随记可上传图片、视频、录音和任意类型文件，视频点击后在全屏浮层中播放；也可直接调用系统相机拍照、录像，或使用手机麦克风实时录音。所有附件均保留原始文件，不压缩、不转码，单条随记最多 12 个附件。
- 随记编辑器提供 Markdown 快捷工具栏，支持粗体、斜体、标题、列表、待办、引用、代码与链接。
- 视频缩略图使用首帧画面，图片按屏幕宽度铺满，长图可在全屏中上下拖动；一条随记的附件单行横向滑动，右上角相册按钮可查看该条随记的全部附件。录音可在应用内播放，其他文件可交给系统应用打开或另存到手机。
- 设置中可从 GitHub Releases 检查、下载并覆盖安装新版本，不需要手动传 APK。
- 文字数据保存在 WebView `localStorage`，附件保存在 IndexedDB。录音首次使用时会请求 `RECORD_AUDIO` 权限。
- 通过 WebDAV 手动按月份备份到网盘或 NAS，不再提供 JSON 导出 / 导入界面。
- 可选的跨设备同步：与桌面版共用 `<备份目录>/sync/state.json` 和 `sync/media/`，按记录增量合并，支持删除同步与附件按需传输。开启后不会影响手动月度备份。
- 卸载应用会删除本机数据，请先在设置中备份到网盘。

## 构建

需要 JDK 17、Android SDK Platform 34 和 Build Tools 34.0.0。仓库的 `.tools/` 目录已可直接使用：

```powershell
powershell -ExecutionPolicy Bypass -File android\build.ps1
```

输出：

```text
release/focusbox-android-1.9.3.apk
release/focusbox-android-1.9.3.apk.sha256
```

脚本会自动使用 `.tools/jdk` 与 `.tools/android-sdk`，也支持通过 `JAVA_HOME`、`ANDROID_SDK_ROOT` 指定。签名沿用仓库内的 `keystore/focusbox.jks`，因此可以覆盖安装旧版本。

构建时会：

1. 把 `public/` 复制为 APK 内的 `assets/app/`。
2. 把 `android/assets/bridge/` 复制为 APK 内的 `assets/bridge/`。
3. 用虚拟源 `https://focusbox.app/` 加载页面，避免 `file://` 下 ES Modules 无法工作。

## 安装与使用

1. 将 APK 传到手机安装，允许「安装未知来源应用」。
2. 打开即进入界面，无需任何配置。
3. 换手机、重装或需要留存云端副本时，在「设置 → 网盘备份」填写 WebDAV 地址并手动备份。

## 网盘备份实现

云端结构：

```text
<备份目录>/YYYY-MM/records.json
<备份目录>/YYYY-MM/media/<原始文件名>
```

- 备份当前月份的全部数据；同一月份再次备份会覆盖该月文件。
- 附件保留原始文件名与后缀，网盘里可以直接打开查看；重名附件会追加 `(2)`、`(3)` 区分。
- 云端旧月份不会被应用删除。
- 恢复按记录 ID 与原始时间戳合并，不覆盖手机上更新的数据，也不会重复。
- 「删除本机某月」只删除该月随记与对应附件，任务、项目和统计不受影响。
- WebDAV 账号密码只保存在本机，不会写进备份文件。
- 「备份目录」相对 WebDAV 地址且必须可写；根目录只读的 NAS 需要把地址填到共享目录，或把目录写成 `共享目录/FocusBox`。「测试连接」会一并验证目录是否可用。

## 跨设备同步实现

```text
<备份目录>/sync/state.json
<备份目录>/sync/media/<原始文件名>
```

- `local-api.js` 新增 `GET /api/sync/export` 与 `POST /api/sync/merge`，负责导出本机记录、墓碑和设置时间戳，以及按记录合并远端状态。
- 新记录使用「设备命名空间 + 本机序号」的数字 ID，避免手机和电脑各自自增时产生相同 ID；升级前的旧 ID 保持不变。
- 删除操作会写入墓碑，并保留 180 天，避免删除后又被另一台设备的旧记录恢复。
- 附件复用 WebDAV 原生分块上传与下载，仍按原始文件保存。
- 同步在页面层（`public/js/sync.js`）调度；APK 内通过 `FocusBoxNative.webdavRequest` 访问网盘，不经过桌面代理。

## 原生实现说明

- `assets/bridge/native-bridge.js` 在页面加载前接管 `/api/*` 请求，交给 `local-api.js` 在 WebView 内响应。
- `local-api.js` 负责本地数据、月度快照、合并恢复、按月删除，以及 `/api/notifications/plan` 提醒计划。
- `Reminders` 把提醒计划保存到 `SharedPreferences`，用 `AlarmManager` 排期；`ReminderReceiver` 到点调用 `NotificationManager` 弹出系统通知，`RescheduleReceiver` 在开机、应用更新与时区变化后重建闹钟。
- `MainActivity` 通过原始 Socket 实现 WebDAV 的 `PROPFIND` / `MKCOL` / `PUT` / `GET`，绕过 WebView 的跨域限制；附件上传按分块从 JavaScript 传给原生层，下载先落到缓存目录再交给前端写入 IndexedDB。
- 录音通过 WebView 的 `getUserMedia` + `MediaRecorder` 完成；`WebChromeClient.onPermissionRequest` 负责在首次录音时申请 `RECORD_AUDIO` 权限。
- 任意文件附件可经 `FocusBoxNative.exportFile*` 分块写入缓存文件，再交给系统应用打开，或通过 `ACTION_CREATE_DOCUMENT` 保存到手机。
- `Updater` 读取 GitHub Releases API，下载 APK 到缓存目录并用 `PackageManager` 校验包名 / 版本，再通过只读的 `UpdateFileProvider` 交给系统安装器。
- HTTPS 使用系统证书并校验主机名；使用自签名证书时请改用受信任证书或局域网 `http://` 地址。
- `android:usesCleartextTraffic="true"` 仅用于用户主动配置的局域网 WebDAV 地址。
- `android:allowBackup="false"`，系统云备份不会带上本机数据。
