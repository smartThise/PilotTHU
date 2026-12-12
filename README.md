<p align="center"><img src="public/pilotthu-mark.svg" width="68" height="68" alt=""></p>

<h1 align="center">PilotTHU</h1>

<p align="center"><strong>锐意进取，行为先锋</strong></p>

<p align="center">Created by OneTHU Founder</p>

<p align="center">脱胎于 OneTHU 的先锋校园服务体验。</p>

<p align="center"><a href="https://github.com/smartThise/PilotTHU/releases/tag/v0.0.2">下载 v0.0.2 预发行版</a> · <a href="docs/release-0.0.2.md">更新说明</a> · <a href="https://github.com/smartThise/OneTHU">OneTHU</a></p>

## 核心特色

- **原生开放端口**。桌面应用启动自己的本地服务，默认监听 `127.0.0.1:17421`。外部工具和 Agent 可通过本机 `pilotthu` 命令使用同一套校园能力，写入需要明确确认。
- **PilotTHU GUI**。砍去侧栏、工作区和传统首页。打开就是课表或你选定的常用页面，底栏搜索把你带到想看的内容或想办的事。
- **实时学习的 PilotTHU Brain**。你选过什么建议、经常从哪里去哪里，会即时更新本地学习状态。Brain 结合这些习惯、当前课表和截止时间调整建议顺序。学习轨迹可在授权后通过清华云盘同步。
- **承载 Brain 的 IFGO**。在底栏输入「我想……」，IFGO 在同一层雾状界面里呈现建议、真实查询结果和待确认草稿。一句话有多件事时，独立事项并行处理，依赖上一步的事项等到结果再填好。

![PilotTHU 启动导引](docs/media/pilotthu-welcome.png)

## 校园日常

- **课表优先**。全幅周课表支持换周、指定日期与自定义显示时段，点击课程可以查看作业、文件、通知、考试和路线。开屏也可以选择网络学堂、校园卡或新闻。
- **IFGO**。例如输入「查明天六教三楼的空教室，挑一节和我的课表不冲突的，写进日程」。IFGO 用教务与个人日历核对时间，拿到具体地点后填好草稿。约座、充值、日程等操作各自等你确认。
- **课程和消息**。查询作业时可用中英文课程名或简称。消息汇总待交作业、新闻和考试，应用角标显示 48 小时内的未提交作业数。
- **THUBook**。在底栏搜 THUBook 可打开原生手册和分组目录。问校园用语、设施位置或常规开放时间时，IFGO 汇总检索到的手册正文，点击来源即可跳到对应章节。
- **本地与授权同步**。校园会话由应用自己的本地运行时维护。雨课堂、清华云盘与学习轨迹同步可在相应界面设置。
- **Android 桌面小组件与实时通知**。可在启动器添加下一节课、作业截止、校园卡和 IFGO 小组件。点击下一节课或作业可返回对应页面。临近的课程和截止时间可显示在实时通知里，具体呈现取决于通知权限与系统支持。

## 运行

桌面开发需要 Node.js 22、pnpm 10、Rust 和对应平台的 Tauri 构建依赖。源码包含打包好的校园运行时，日常开发无需另外检出上游项目。

```sh
pnpm install --frozen-lockfile
pnpm tauri dev
```

验证与构建：

```sh
pnpm typecheck
pnpm test
pnpm build:web
pnpm tauri:build:macos
```

Windows 和 Linux 对应 `pnpm tauri:build:windows`、`pnpm tauri:build:linux`。

Android ARM64 在系统 WebView 运行校园 SDK，通过原生网络层访问校园服务。在设置的「命令兼容」里开启终端与 Agent 访问后，可携带令牌调用应用显示的本机端口，写操作仍需确认。iOS 当前提供离线开发预览。

## 项目结构

| 目录 | 负责 |
| --- | --- |
| `src/` | 课表、校园服务、IFGO 界面与任务执行 |
| `packages/pilot-brain/` | 模型编排、搜索与建议 |
| `packages/pilot-gui/` | 通用组件、雾层与视觉样式 |
| `packages/pilot-sdk/`、`server/` | 校园运行时、回环服务与命令接口 |
| `src-tauri/` | 桌面与移动应用外壳 |

## 来源

PilotTHU 是独立品牌、独立仓库。校园运行时复用 [OneTHU](https://github.com/smartThise/OneTHU) 及其上游 [THU Info](https://github.com/thu-info-community/thu-info-app) 的部分成果。各组件的许可与署名见 [来源与许可](NOTICE.md)。
