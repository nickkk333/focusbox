# 专注盒子 FocusBox

一个把 **随记**、**番茄钟** 与 **任务清单** 放在一起的中文自托管效率工具。它参考了 [Pomotroid](https://github.com/Splode/pomotroid)、[Memos](https://github.com/usememos/memos) 与 [Super Productivity](https://github.com/super-productivity/super-productivity) 的核心体验，适合部署在自己的电脑、NAS 或家庭服务器上。

所有数据保存在本地 SQLite 数据库中，不依赖外部服务、CDN 或云账号。界面与提示语均为简体中文。

![专注盒子界面预览](docs/screenshot.png)

> 上图使用示例数据展示，首次启动时只会包含三个默认项目与一条欢迎随记。

## 功能特性

### 今日工作台
- 今日专注时长、完成番茄数、完成任务数、连续专注天数与逾期任务概览
- 当前日期落在「开始日期～截止日期」区间内的任务会显示在今日，可快速勾选完成或直接开始专注
- 快速添加今日任务
- 随手写随记，支持 `Ctrl + Enter` 快捷保存
- 最近随记预览与置顶标记

### 任务清单
- 支持「单次任务」与「每日打卡任务」：单次任务完成后结束，每日打卡任务在开始～结束日期之间每天出现
- 每日打卡任务可在详情日历中查看每天的打卡情况，并随时补看已打卡 / 未打卡日期
- 项目分类（内置「工作 / 生活 / 学习」，可自行增删改）
- 优先级、开始日期（默认创建当天）、截止日期、预计时长、备注
- 子任务拆分、勾选与标题修改保存
- 手动记录投入时间，自动汇总番茄专注时长
- 按状态、项目、优先级筛选，支持关键词搜索
- 任务详情抽屉内编辑自动保存（600ms 防抖），也可点击「保存修改」立即保存；子任务标题改完点击行内保存按钮

### 番茄钟
- 专注 / 短休息 / 长休息三种模式
- 自定义专注时长、休息时长与长休息间隔
- 每日专注目标与进度环
- 自动开始休息 / 自动开始下一轮专注
- 完成提示音与桌面通知
- 计时状态写入 `localStorage`，刷新页面后可恢复
- 完成或提前结束的专注会记录到服务端，并同步到任务与统计

### 消息提醒
- 应用内消息中心：右上角铃铛显示未读数，支持全部已读与单条删除
- 任务截止提醒：每天汇总今天到期与已逾期的任务
- 每日打卡提醒：提醒当天尚未打卡的每日任务
- 每日待办汇总：晚间汇总待办数量、完成数与专注时长
- 番茄结束提醒：计时结束时推送；页面关闭后由服务端按结束时间补发
- 外部推送：Bark、ntfy、Server酱、企业微信群机器人、钉钉群机器人、飞书群机器人、自定义 Webhook
- 提醒时间、时区与推送渠道均可在「设置 → 消息提醒」中调整

### 随记
- Markdown 渲染：标题、加粗、斜体、删除线、高亮、行内代码、代码块、引用、列表、任务列表、链接
- `#标签` 自动提取与聚合
- 搜索、按标签筛选、置顶、归档、编辑与删除
- 支持添加图片 / 视频，或直接调用相机拍照、录像；图片自动压缩，媒体保存在本机
- 每条随记显示精确到分钟的日期与时间
- 归档页提供按月日历：有记录的日期右上角带标识，默认按日期倒序展示全部随记，点击日期只看当天
- 完成任务时自动写入当天随记，记录任务名称与该任务的专注时长
- 当天 23:00 前没有写随记时，应用会在 23:00 发出提醒
- 首页最近随记直达编辑

### 统计
- 最近 7 / 30 / 90 天专注趋势
- 专注热力图
- 任务完成概览
- 项目时间分布
- 日均专注、最佳一天、活跃天数、新增随记等洞察

### 设置与数据
- 主题：浅色 / 深色 / 跟随系统
- 番茄钟参数与浏览器桌面通知开关
- 消息提醒：任务截止、每日打卡、每日汇总、番茄结束，以及 Bark / ntfy / Server酱 / 企业微信 / 钉钉 / 飞书 / 自定义 Webhook 推送
- JSON 全量导出 / 导入（备份格式 v2，包含任务类型、每日打卡记录与随记图片视频；旧版备份可直接导入）
- 一键恢复初始示例数据
- 数据持久化到本机 SQLite 文件
- 可选登录 / 退出登录：设置 `FOCUSBOX_USERNAME` / `FOCUSBOX_PASSWORD` 后启用；浏览器登录页只需用户名和密码，退出登录后可更换账号

## 安卓客户端

`release/focusbox-android-1.3.1.apk` 是 Android 7.0+ 的**完全离线**客户端。安装后直接使用，不需要服务器地址、不需要登录，也不会与其他设备同步；任务、番茄钟、随记、统计、提醒与设置都可用，数据只保存在这台手机上。随记支持图片视频与直接拍照 / 录像，归档日历、完成任务自动随记与 23:00 随记提醒均在本地生效。换机前请在「设置」页导出备份（会包含图片视频），再用系统文件选择器导入。

构建方式与使用说明见 [`android/README.md`](android/README.md)。

## 技术栈

| 层次 | 技术 |
| --- | --- |
| 运行时 | Node.js 24+ |
| Web 框架 | Express 4 |
| 数据库 | Node.js 内置 `node:sqlite`（SQLite） |
| 前端 | 原生 ES Modules + 手写 CSS，无构建步骤、无 CDN |
| 运行 | 本地 Node.js（`npm start`） |

## 快速开始

要求 Node.js **24 或更高版本**（使用内置 `node:sqlite`）。

```bash
npm ci
npm start
```

开发模式（文件变更自动重启）：

```bash
npm run dev
```

默认地址：<http://localhost:3000>。本地数据写入项目下的 `data/focusbox.db`。

## 安卓 APK 构建

本项目只发布 Android APK，不再提供 Docker 镜像与 fnOS fpk。APK 的构建、签名与安装说明见 [`android/README.md`](android/README.md)：

```powershell
powershell -ExecutionPolicy Bypass -File android\build.ps1
```

产物位于 `release/focusbox-android-<版本>.apk`。

## 配置项

| 环境变量 | 默认值 | 说明 |
| --- | --- | --- |
| `PORT` | `3000` | HTTP 监听端口 |
| `HOST` | `0.0.0.0` | HTTP 监听地址 |
| `DATA_DIR` | 项目下 `data/` | 数据目录 |
| `DB_FILE` | `$DATA_DIR/focusbox.db` | 可单独指定 SQLite 文件路径 |
| `FOCUSBOX_USERNAME` | 空 | 可选。设置后与密码一起启用登录页与退出登录 |
| `FOCUSBOX_PASSWORD` | 空 | 可选。设置后与用户名一起启用登录页与退出登录 |
| `FOCUSBOX_FRAME_ANCESTORS` | `'self'` | 允许嵌入页面的来源 |
| `TZ` | 系统时区 | 进程时区，例如 `Asia/Shanghai` |

## 数据持久化与备份

### 本机数据

服务端默认把数据写入项目下的 `data/focusbox.db`；Android APK 则把数据保存在本机 WebView 的 `localStorage` 中。两者都不会上传到任何服务器。

### 应用内备份

进入「设置 → 数据管理」：

- **导出**：下载包含项目、任务、子任务、时间记录、随记、番茄记录与设置的 JSON 文件
- **导入**：覆盖现有数据并从备份恢复
- **清空数据**：删除全部数据并恢复初始示例内容

也可以直接访问 `GET /api/data/export` 下载备份。

## 目录结构

```text
.
├── android/                  # 离线 APK 工程与构建脚本
│   ├── AndroidManifest.xml
│   ├── build.ps1             # 构建、打包与签名脚本
│   ├── assets/bridge/        # 内置离线数据层与原生桥接
│   └── keystore/             # 签名密钥
├── LICENSE
├── README.md
├── package.json
├── package-lock.json
├── server/
│   ├── index.js              # Express 入口、静态资源与错误处理
│   ├── db.js                 # SQLite 表结构、设置与事务
│   ├── seed.js               # 首次启动示例数据
│   ├── utils.js              # 参数校验与数据映射
│   ├── notify.js             # 应用内消息与外部 Webhook 推送
│   ├── reminders.js          # 定时提醒调度与番茄结束提醒
│   └── routes/
│       ├── projects.js       # 项目
│       ├── tasks.js          # 任务、子任务、时间记录
│       ├── memos.js          # 随记与标签
│       ├── sessions.js       # 番茄记录、统计、徽标
│       ├── settings.js       # 设置
│       ├── notifications.js  # 消息列表、已读与测试推送
│       └── data.js           # 导入、导出、重置
└── public/
    ├── index.html
    ├── favicon.svg
    ├── css/
    │   ├── base.css          # 设计变量与通用组件
    │   ├── layout.css        # 应用外壳、消息面板与响应式布局
    │   └── views.css         # 各业务视图
    └── js/
        ├── app.js            # 外壳、导航、主题、徽标
        ├── router.js         # Hash 路由
        ├── timer.js          # 番茄计时状态机
        ├── notifications.js  # 消息铃铛与未读轮询
        ├── markdown.js       # 安全的 Markdown 渲染
        ├── components.js     # 弹窗、抽屉、Toast 等
        ├── api.js
        ├── utils.js
        └── views/            # 今日、任务、番茄钟、随记、统计、设置
```

## API 概览

所有接口均返回 JSON，错误格式为 `{ "error": "中文错误信息" }`。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/health` | 健康检查（匿名） |
| GET | `/api/auth/status` | 当前登录状态（匿名） |
| POST | `/api/auth/login` | 用户名密码登录，签发会话 Cookie（匿名） |
| POST | `/api/auth/logout` | 退出登录并撤销会话（匿名） |
| GET / POST | `/api/projects` | 项目列表 / 新建项目 |
| PATCH / DELETE | `/api/projects/:id` | 更新 / 删除项目 |
| GET | `/api/tasks` | 任务列表，支持 `status`、`projectId`、`priority`、`due`、`search`、`date`；`due=today` 表示当天落在开始日期～截止日期区间内 |
| POST | `/api/tasks` | 新建任务，未传 `startDate` 时默认为创建当天 |
| GET / PATCH / DELETE | `/api/tasks/:id` | 任务详情 / 更新 / 删除，支持 `startDate` |
| POST | `/api/tasks/:id/toggle` | 切换完成状态 |
| POST | `/api/tasks/:id/subtasks` | 新建子任务 |
| PATCH / DELETE | `/api/tasks/subtasks/:id` | 修改标题或完成状态 / 删除子任务 |
| POST | `/api/tasks/:id/time` | 手动记录投入时间 |
| DELETE | `/api/tasks/time/:id` | 删除时间记录 |
| GET / POST | `/api/memos` | 随记列表 / 新建随记 |
| GET | `/api/memos/tags` | 标签聚合 |
| PATCH / DELETE | `/api/memos/:id` | 更新 / 删除随记 |
| GET / POST | `/api/sessions` | 番茄记录列表 / 新建记录 |
| DELETE | `/api/sessions/:id` | 删除番茄记录 |
| GET | `/api/stats` | 统计，支持 `days`、`date`、`tzOffset` |
| GET | `/api/badges` | 侧栏徽标与今日专注摘要 |
| GET | `/api/notifications` | 提醒列表与未读数，支持 `limit`、`unread=1` |
| GET | `/api/notifications/unread-count` | 未读提醒数 |
| POST | `/api/notifications/:id/read` | 标记单条提醒已读 |
| POST | `/api/notifications/read-all` | 全部标记已读 |
| DELETE | `/api/notifications/:id` | 删除单条提醒 |
| DELETE | `/api/notifications` | 清空提醒 |
| POST | `/api/notifications/test` | 发送测试提醒（应用内 + 外部渠道） |
| POST / DELETE | `/api/notifications/pomodoro/sync` | 同步 / 取消番茄结束提醒 |
| POST | `/api/notifications/pomodoro/fire` | 立即触发番茄结束提醒 |
| GET / PATCH | `/api/settings` | 读取 / 更新设置 |
| GET | `/api/data/export` | 导出 JSON 备份 |
| POST | `/api/data/import` | 导入 JSON 备份 |
| POST | `/api/data/reset` | 清空并恢复示例数据 |

## 设计说明

- **单用户、默认无登录**：这是面向个人自托管的工具，默认不包含账号体系。设置 `FOCUSBOX_USERNAME` 与 `FOCUSBOX_PASSWORD` 后会启用登录：浏览器登录页只需填写用户名和密码，退出登录后回到登录页即可更换账号。登录使用服务端会话（HttpOnly Cookie，30 天有效），登出会立即撤销会话；同时保留 HTTP Basic 校验以兼容旧版客户端与自动化脚本。请勿把未加保护的服务直接暴露到公网；如需远程访问，建议再放在带 HTTPS 的反向代理（如 Nginx、Caddy、Authelia）之后。
- **计时在浏览器端运行**：刷新页面后通过 `localStorage` 恢复；关闭所有页面后计时不会在后台继续。专注完成后由浏览器向服务端写入记录。
- **服务端提醒**：`reminders.js` 每 20 秒检查一次，按「设置 → 消息提醒」中的时区判断是否到达提醒时间；同一提醒通过 `dedupe_key` 去重，应用内最多保留最近 500 条。
- **番茄结束提醒**：浏览器启动计时后把结束时间同步到服务端，暂停、重置或切换模式会取消；页面关闭时服务端仍会在结束时间推送。
- **应用内通知与外部推送**：提醒保存在应用内铃铛中，并可通过 Bark、ntfy、Server酱、企业微信、钉钉、飞书或自定义 Webhook 推送到手机。
- **时区**：统计接口接收浏览器传入的 `tzOffset`，按本地日期聚合数据，避免跨时区导致「今天」错位；服务端提醒使用设置中的 `reminderTimezone`，默认 `Asia/Shanghai`。
- **静态资源缓存**：服务端对静态文件使用 `no-cache` + ETag 协商缓存，重新启动服务后刷新页面即可拿到新版本。

## 常见问题

**Q：页面一直停在启动画面？**  
打开浏览器开发者工具查看控制台。若提示无法连接服务器，请确认 `npm start` 仍在运行，并检查端口是否被占用。

**Q：启动时报 `unable to open database file`？**  
请确认 `data/` 目录（或 `DATA_DIR` / `DB_FILE` 指定的路径）存在且当前用户可写。

**Q：桌面通知没有出现？**  
浏览器通知通常要求 HTTPS 或 `localhost` 环境，并且需要用户授权。首次开启时请允许通知权限。

**Q：收不到任务到期、打卡或每日汇总提醒？**
先确认「设置 → 消息提醒」中已启用对应开关，并检查提醒时间与提醒时区是否正确。服务端每 20 秒检查一次，提醒最多延迟约 20 秒。外部推送需要在同一页面填写 Webhook 地址并点击「发送测试提醒」验证。

**Q：为什么系统通知里没有提醒？**
浏览器通知需要用户授权，部分浏览器还要求 HTTPS 或 `localhost`。FocusBox 同时把提醒保存在应用内消息铃铛中，并可转发到 Bark、ntfy、Server酱、企业微信、钉钉、飞书或自定义 Webhook。

**Q：如何升级？**
更新代码后重新执行 `npm start`（开发时用 `npm run dev`）。本机 `data/` 中的数据不会受影响。

**Q：如何修改时区？**
设置 `TZ` 环境变量，例如 `Asia/Shanghai`，然后重新启动服务。

**Q：可以在 ARM 设备（如树莓派、部分 NAS）上运行吗？**
可以。Node.js 24 支持 ARM，直接在该设备上执行 `npm start` 即可。

## 参考项目

- [Pomotroid](https://github.com/Splode/pomotroid)：简洁的番茄钟体验与计时交互
- [Memos](https://github.com/usememos/memos)：轻量、自托管的碎片化笔记
- [Super Productivity](https://github.com/super-productivity/super-productivity)：任务、时间盒与工作流整合

本项目为学习与自用目的独立实现，未复制上述项目的源代码。

## 许可证

[MIT](./LICENSE)
