<p align="center"><img src="public/pilotthu-mark.svg" width="68" height="68" alt=""></p>

<h1 align="center">PilotTHU</h1>

<p align="center"><strong>锐意进取，行为先锋</strong><br>Improing Campus Pilot</p>

<p align="center">Created by OneTHU Founder</p>

<p align="center">脱胎于 OneTHU 的先锋校园服务体验。</p>

![PilotTHU 启动导引](docs/media/pilotthu-welcome.png)

PilotTHU 是一个独立的校园客户端。打开便是课表，从底栏进入 IFGO，用一句话查看课业、查询校园服务，或准备需要你确认的操作。

## 校园日常

- **课表优先**。全幅周课表支持换周、指定日期与自定义显示时段，点击课程可以查看作业、文件、通知、考试和路线。开屏也可以选择网络学堂、校园卡或新闻。
- **IFGO**。例如输入「查明天六教三楼的空教室，挑一节和我的课表不冲突的，写进日程」。IFGO 用教务与个人日历核对时间，拿到具体地点后填好草稿。约座、充值、日程等操作各自等你确认。
- **课程和消息**。查询作业时可用中英文课程名或简称。消息汇总待交作业、新闻和考试，应用角标显示 48 小时内的未提交作业数。
- **本地与授权同步**。校园会话由应用自己的本地运行时维护。雨课堂、清华云盘与学习轨迹同步可在相应界面设置。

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

Windows 和 Linux 对应 `pnpm tauri:build:windows`、`pnpm tauri:build:linux`。Android 与 iOS 目前可运行离线演示，完整校园连接已接入桌面端。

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
