专注盒子 1.8.0

- 新增 Windows 桌面安装版：下载 `focusbox-desktop-setup-1.8.0.exe`，双击安装后浏览器访问 `http://localhost:8130`
- 默认安装到当前用户的 C 盘目录 `%LOCALAPPDATA%\Programs\FocusBox`，不需要管理员权限
- 安装后自动创建开始菜单快捷方式，并在登录 Windows 时自动启动后台服务；服务无控制台窗口
- 桌面版自动检查 GitHub Releases：发现新版本后下载安装包、校验 SHA-256、静默覆盖安装并重启
- 服务只监听 `127.0.0.1`，同一时间只运行一个实例；重复打开会直接打开浏览器
- 本机数据保存在 `%LOCALAPPDATA%\FocusBox\data`，日志位于 `data\logs\desktop.log`；卸载不会删除本机数据
- 桌面版继续支持与手机通过同一个 WebDAV 目录增量同步，附件按原始文件传输
- Android 端保持 1.8.0 同步更新；原有随记、番茄钟、任务、提醒、录音、附件、Markdown 与全屏视频功能不变

第一次使用桌面版：安装后打开页面，在「设置 → 网盘备份」填写 WebDAV 配置，测试连接后启用「跨设备同步」并点击「立即同步」。
