专注盒子 1.8.2

- 修复 Android 端随记录音无法开始、提示「麦克风被其他程序占用」的问题：补齐 WebView 录音所需的 MODIFY_AUDIO_SETTINGS 权限
- Android 端录音失败时改为提示系统权限设置路径，不再显示浏览器地址栏相关的说明
- 桌面版 1.8.1 的托盘图标与本地麦克风录音修复一并包含在本版本中
- 桌面版随记录音继续使用 Windows 默认麦克风由本地服务录制，不需要浏览器麦克风授权
- 安装包仍安装到 `%LOCALAPPDATA%\Programs\FocusBox`，登录后自动启动，自动检查并安装新版本

桌面版安装包：`focusbox-desktop-setup-1.8.2.exe`
Android 安装包：`focusbox-android-1.8.2.apk`
