# FocusBox Android 客户端（离线版）

完全离线的 Android 客户端：网页版界面与数据层都打包在 APK 内，安装后直接使用，不需要服务器、不需要填写地址、不需要登录，也不会与其他设备同步。

- 任务、番茄钟、随记、统计、设置与提醒全部可用。
- 随记支持精确到分钟的时间、按月归档日历、完成任务自动随记，以及每日随记提醒（默认 23:00，可在设置中调整）。
- 提醒只保存在应用内的消息铃铛中，不会推送到任何外部服务。
- 随记可添加图片 / 视频，也可直接调用系统相机拍照、录像；图片会自动压缩，视频限制在 50MB 内。
- 媒体二进制保存在 WebView 的 IndexedDB 中，随记文字与本地数据仍在 `localStorage`。
- 备份导出通过系统「保存到」窗口保存为 JSON（包含图片视频的 data URL），导入使用系统文件选择器。
- 卸载应用会删除本机数据，请先导出备份。

## 构建

需要 JDK 17、Android SDK Platform 34 和 Build Tools 34.0.0。仓库的 `.tools/` 目录已可直接使用：

```powershell
powershell -ExecutionPolicy Bypass -File android\build.ps1
```

输出：

```text
release/focusbox-android-1.3.2.apk
release/focusbox-android-1.3.2.apk.sha256
```

脚本会自动使用 `.tools/jdk` 与 `.tools/android-sdk`，也支持通过 `JAVA_HOME`、`ANDROID_SDK_ROOT` 指定。签名沿用仓库内的 `keystore/focusbox.jks`，因此可以覆盖安装旧版本。

构建时会：

1. 把 `public/` 复制为 APK 内的 `assets/app/`。
2. 把 `android/assets/bridge/` 复制为 APK 内的 `assets/bridge/`。
3. 用虚拟源 `https://focusbox.app/` 加载页面，避免 `file://` 下 ES Modules 无法工作。

## 安装与使用

1. 将 APK 传到手机安装，允许「安装未知来源应用」。
2. 打开即进入界面，无需任何配置。
3. 换手机或重装前，在「设置」页导出备份；在新设备上导入即可恢复。

## 说明

- 最低 Android 7.0（API 24），目标 Android 14（API 34）。
- 应用不会请求任何业务接口：`/api/*` 由内置的 `local-api.js` 在 WebView 内直接响应。
- 首页 `index.html` 由原生层注入 `native-bridge.js`，把前端的相对 API 请求转发到本地数据层。
- 导出备份不走网络，原生层收到 JSON 后调用系统「保存到」对话框。
- `android:allowBackup="false"`，系统云备份不会带上本机数据。
