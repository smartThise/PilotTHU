import { pilotFetch } from "./diagnostics.ts";
import { formatSemesterLabel, ui as translate } from "../packages/pilot-gui/src/i18n.ts";
import type { AtomManifest, AtomSpec, EntityRef } from "@pilotthu/brain";
import { encodeCloudDirId } from "./manifests.ts";
import { CLASSROOM_FREE } from "./classroomAvailability.ts";
import { cardBalanceLabel, dayLabel, formatGradeText, homeworkHint, scheduleNextLabel, sortHomeworks, type PilotData } from "./pilotData.ts";
import { callBridgeResult, fmtSize, fmtWhen, mapScheduleWindow, rowsOf } from "./realData.ts";
import { agendaDate, campusWeek, registrarExamEvent, scheduleEventRef, scheduleWeekStart, shiftCampusDate, type CampusExam } from "./campusAgenda.ts";
import { campusDeadlineTimestamp } from "./scheduleTime.ts";
import { homeworkStatus } from "./learnSummary.ts";

/** 统一把上游文本里的中点符替换为逗号分隔 */
export function cleanCopy(raw: string): string {
  return raw.replace(/\s*\u00b7\s*/g, ", ");
}

export interface HubDescriptor {
  id: string;
  ref: EntityRef;
  label: string;
  sublabel: string;
  description: string;
  path: string;
  group: "学业" | "校园" | "工具";
  keywords: string[];
  pinyin: string;
  prior: number;
}

export const LEARN_SECTIONS = [
  { kind: "hub", id: "courses", label: "课程" },
  { kind: "hub", id: "homeworks", label: "作业" },
  { kind: "hub", id: "learn_notices", label: "通知" },
  { kind: "hub", id: "learn_files", label: "文件" },
] satisfies EntityRef[];

export const HUB_CATALOG: HubDescriptor[] = [
  {
    id: "all",
    ref: { kind: "hub", id: "all", label: "全部功能" },
    label: "全部功能",
    sublabel: "PilotTHU 全域入口",
    description: "浏览学业、生活、预约、新闻与开发工具",
    path: "PilotTHU › 目录",
    group: "工具",
    keywords: ["服务", "功能", "菜单", "目录", "全部", "more"],
    pinyin: "qbgn",
    prior: 0.34,
  },
  {
    id: "homeworks",
    ref: { kind: "hub", id: "homeworks", label: "作业总览" },
    label: "作业总览",
    sublabel: "待交与已提交",
    description: "按状态与关键词筛选全部网络学堂作业",
    path: "网络学堂 › 作业",
    group: "学业",
    keywords: ["全部作业", "待交", "过期", "ddl", "作业"],
    pinyin: "zyzl",
    prior: 0.48,
  },
  {
    id: "courses",
    ref: { kind: "hub", id: "courses", label: "全部课程" },
    label: "全部课程",
    sublabel: "本学期课程",
    description: "查看每门课的作业、课件、公告与讨论区",
    path: "网络学堂 › 课程",
    group: "学业",
    keywords: ["课程列表", "本学期", "网络学堂", "学堂", "课程"],
    pinyin: "qbkc",
    prior: 0.46,
  },
  {
    id: "learn_notices",
    ref: { kind: "hub", id: "learn_notices", label: "全部通知" },
    label: "全部通知",
    sublabel: "网络学堂课程通知",
    description: "查看本学期课程的全部通知和未读内容",
    path: "网络学堂 › 通知",
    group: "学业",
    keywords: ["通知", "公告", "课程通知", "未读", "learn notices"],
    pinyin: "tz",
    prior: 0.41,
  },
  {
    id: "learn_files",
    ref: { kind: "hub", id: "learn_files", label: "全部文件" },
    label: "全部文件",
    sublabel: "网络学堂课程文件",
    description: "按课名或文件名查找课件并预览和下载",
    path: "网络学堂 › 文件",
    group: "学业",
    keywords: ["文件", "课程文件", "课件", "讲义", "learn files"],
    pinyin: "wj",
    prior: 0.41,
  },
  {
    id: "exthw",
    ref: { kind: "hub", id: "exthw", label: "雨课堂与 OJ 作业" },
    label: "雨课堂与 OJ 作业",
    sublabel: "外部作业源",
    description: "汇总雨课堂、TUOJ 等外部作业与状态",
    path: "学业 › 外部作业",
    group: "学业",
    keywords: ["雨课堂", "yuketang", "tuoj", "oj", "外部作业"],
    pinyin: "ykt",
    prior: 0.38,
  },
  {
    id: "report",
    ref: { kind: "hub", id: "report", label: "成绩单与 GPA" },
    label: "成绩单与 GPA",
    sublabel: "绩点与学分",
    description: "按学期查看成绩记录与加权绩点",
    path: "信息门户 › 成绩单",
    group: "学业",
    keywords: ["成绩", "成绩单", "gpa", "绩点", "学分", "分数"],
    pinyin: "cjd",
    prior: 0.44,
  },
  {
    id: "exams",
    ref: { kind: "hub", id: "exams", label: "考试安排" },
    label: "考试安排",
    sublabel: "时间与考场",
    description: "近期考试倒计时与考场地点",
    path: "信息门户 › 考试",
    group: "学业",
    keywords: ["考试", "期末", "期中", "考场", "exam"],
    pinyin: "ksap",
    prior: 0.43,
  },
  {
    id: "deadlines",
    ref: { kind: "hub", id: "deadlines", label: "重要事项与日历" },
    label: "重要事项与日历",
    sublabel: "校历与聚合日程",
    description: "在同一天查看上课、考试、作业截止和个人日程",
    path: "日程 › 重要事项",
    group: "学业",
    keywords: ["重要事项", "预选", "日历", "日程", "ddl", "calendar"],
    pinyin: "zysx",
    prior: 0.38,
  },
  {
    id: "trace",
    ref: { kind: "hub", id: "trace", label: "寻迹" },
    label: "寻迹",
    sublabel: "日程地图与导航",
    description: "把今日与近期课程、考试投送到校园地图并估算路程",
    path: "日程 › 寻迹地图",
    group: "校园",
    keywords: ["寻迹", "地图", "导航", "路线", "去哪上课", "教学楼位置", "trace", "map", "xj"],
    pinyin: "xj",
    prior: 0.52,
  },
  {
    id: "evaluation",
    ref: { kind: "hub", id: "evaluation", label: "教学评估" },
    label: "教学评估",
    sublabel: "评教任务列表",
    description: "查看当前待评教与已完成评估课程",
    path: "信息门户 › 教学评估",
    group: "学业",
    keywords: ["教学评估", "评教", "评估", "evaluation"],
    pinyin: "jxpg",
    prior: 0.28,
  },
  {
    id: "finance",
    ref: { kind: "hub", id: "finance", label: "财务与票据" },
    label: "财务与票据",
    sublabel: "银行代扣, 发票, 津贴",
    description: "查看银行发放与代扣记录、电子发票与助研津贴",
    path: "生活 › 财务与票据",
    group: "校园",
    keywords: ["财务", "银行", "代扣", "发票", "津贴", "补助", "奖学金", "payroll", "invoice"],
    pinyin: "cw",
    prior: 0.29,
  },
  {
    id: "coursex",
    ref: { kind: "hub", id: "coursex", label: "全校课程检索" },
    label: "全校课程检索",
    sublabel: "历年开课目录",
    description: "按学期和关键词检索全校开课信息",
    path: "学业 › 课程目录",
    group: "学业",
    keywords: ["开课目录", "全校课程", "查课", "搜课", "coursex"],
    pinyin: "kcjs",
    prior: 0.31,
  },
  {
    id: "services",
    ref: { kind: "hub", id: "services", label: "校园服务目录" },
    label: "校园服务目录",
    sublabel: "在线办事检索",
    description: "搜索学校服务，查看待办和办理进度",
    path: "校园 › 服务目录",
    group: "校园",
    keywords: ["校园服务", "在线服务", "办事大厅", "在学证明", "在读证明", "成绩单", "缓考", "请假", "离校", "补助", "thos", "services", "transcript", "enrollment"],
    pinyin: "xyfw",
    prior: 0.3,
  },
  {
    id: "tasks",
    ref: { kind: "hub", id: "tasks", label: "定时任务" },
    label: "定时任务",
    sublabel: "后台任务与收件箱",
    description: "查看当前账号的自动化定时任务与通知收件箱",
    path: "工具 › 定时任务",
    group: "工具",
    keywords: ["定时任务", "任务", "自动", "收件箱", "tasks"],
    pinyin: "dsrw",
    prior: 0.28,
  },
  {
    id: "gateway",
    ref: { kind: "hub", id: "gateway", label: "校园网关" },
    label: "校园网关",
    sublabel: "本机代理与证书状态",
    description: "查看 PilotTHU 校园网关运行状态与端口信息",
    path: "工具 › 校园网关",
    group: "工具",
    keywords: ["网关", "校园网关", "代理", "vpn", "proxy", "gateway"],
    pinyin: "xywg",
    prior: 0.3,
  },
  {
    id: "profile",
    ref: { kind: "hub", id: "profile", label: "学籍信息" },
    label: "学籍信息",
    sublabel: "个人院系与基础信息",
    description: "按需查看当前账号的公开学籍字段",
    path: "账号 › 学籍信息",
    group: "工具",
    keywords: ["学籍", "个人信息", "档案", "院系", "profile"],
    pinyin: "xjxx",
    prior: 0.14,
  },
  {
    id: "settings",
    ref: { kind: "hub", id: "settings", label: "设置" },
    label: "设置",
    sublabel: "账号, 主题, 权限与大脑",
    description: "管理登录状态、外观、云盘、雨课堂/OJ、通知、定位导航与决策大脑",
    path: "系统 › 设置",
    group: "工具",
    keywords: ["设置", "偏好", "权限", "通知权限", "定位权限", "导航", "主题", "深色", "浅色", "存储", "退出", "settings"],
    pinyin: "sz",
    prior: 0.33,
  },
  {
    id: "classrooms",
    ref: { kind: "hub", id: "classrooms", label: "空教室查询" },
    label: "空教室查询",
    sublabel: "教学楼占用表",
    description: "按教学楼与星期查看六大节空教室",
    path: "校园 › 空教室",
    group: "校园",
    keywords: ["空教室", "教室", "自习", "教学楼", "六教", "三教", "四教"],
    pinyin: "kjs",
    prior: 0.4,
  },
  {
    id: "news",
    ref: { kind: "hub", id: "news", label: "校园新闻与公告" },
    label: "校园新闻与公告",
    sublabel: "信息门户通知",
    description: "阅读教务处与各部门最新公告正文",
    path: "信息门户 › 公告",
    group: "校园",
    keywords: ["新闻", "教务处", "公告", "通知", "门户", "news"],
    pinyin: "xyxw",
    prior: 0.36,
  },
  {
    id: "bookings",
    ref: { kind: "hub", id: "bookings", label: "预约记录" },
    label: "预约记录",
    sublabel: "图书馆, 研讨间, 空间, 场馆",
    description: "查看座位、研讨间、公共空间与体育场馆预约",
    path: "校园 › 预约",
    group: "校园",
    keywords: ["图书馆", "座位", "预约", "研讨间", "空间", "体育场馆", "订场", "北馆", "西馆", "library"],
    pinyin: "yyjl",
    prior: 0.37,
  },
  {
    id: "venue",
    ref: { kind: "hub", id: "venue", label: "体育场馆预约" },
    label: "体育场馆预约",
    sublabel: "游泳, 羽毛球, 网球, 健身房",
    description: "按场地和日期查看时段、余量、费用和订场记录",
    path: "校园 › 体育场馆",
    group: "校园",
    keywords: ["体育场馆", "场馆", "订场", "预约", "游泳", "游泳馆", "羽毛球", "乒乓球", "网球", "篮球", "足球", "排球", "健身", "健身房", "气膜馆", "西体", "综体", "北体", "sports", "venue", "swimming", "badminton", "table tennis", "tennis", "basketball", "football", "volleyball", "fitness"],
    pinyin: "tycg",
    prior: 0.38,
  },
  {
    id: "visit",
    ref: { kind: "hub", id: "visit", label: "入校预约" },
    label: "入校预约",
    sublabel: "访客报备与审批记录",
    description: "查看亲友与访客入校预约记录、填写或更新报备草稿",
    path: "校园 › 入校预约",
    group: "校园",
    keywords: ["入校", "访客", "进校", "报备", "预约", "家长", "朋友", "参观", "校友", "visit"],
    pinyin: "rxyy",
    prior: 0.32,
  },
  {
    id: "dorm",
    ref: { kind: "hub", id: "dorm", label: "宿舍电费与卫生" },
    label: "宿舍电费与卫生",
    sublabel: "余电与购电记录",
    description: "查看宿舍电费余额、充值记录与卫生分",
    path: "生活 › 宿舍",
    group: "校园",
    keywords: ["电费", "购电", "电量", "宿舍", "卫生", "dorm"],
    pinyin: "ssdf",
    prior: 0.37,
  },
  {
    id: "washer",
    ref: { kind: "hub", id: "washer", label: "宿舍洗衣机" },
    label: "宿舍洗衣机",
    sublabel: "空闲设备与余时",
    description: "查看宿舍楼洗衣机、烘干机实时空闲状态（公开数据源）",
    path: "生活 › 洗衣机",
    group: "校园",
    keywords: ["洗衣机", "洗衣", "烘干", "洗鞋", "宿舍", "washer", "laundry"],
    pinyin: "xyj",
    prior: 0.39,
  },
  {
    id: "physical",
    ref: { kind: "hub", id: "physical", label: "体测记录" },
    label: "体测记录",
    sublabel: "体质测试数据",
    description: "查看体测各项原始指标与成绩",
    path: "校园 › 体测",
    group: "校园",
    keywords: ["体测", "体育", "体质测试", "长跑", "physical"],
    pinyin: "tcjl",
    prior: 0.3,
  },
  {
    id: "network",
    ref: { kind: "hub", id: "network", label: "校园网" },
    label: "校园网",
    sublabel: "余额与在线设备",
    description: "查看校园网账户余额与已登录终端",
    path: "生活 › 校园网",
    group: "校园",
    keywords: ["校园网", "网费", "流量", "在线设备", "tunet", "network"],
    pinyin: "xyw",
    prior: 0.28,
  },
  {
    id: "xk",
    ref: { kind: "hub", id: "xk", label: "选课结果" },
    label: "选课结果",
    sublabel: "已选课程列表",
    description: "查看当前选课系统里的已选记录",
    path: "学业 › 选课",
    group: "学业",
    keywords: ["选课", "已选", "预选", "zhjwxk", "xk"],
    pinyin: "xkjg",
    prior: 0.31,
  },
  {
    id: "cloud_repos",
    ref: { kind: "hub", id: "cloud_repos", label: "清华云盘" },
    label: "清华云盘",
    sublabel: "资料库与文件",
    description: "浏览清华云盘里的全部资料库与目录",
    path: "清华云盘",
    group: "工具",
    keywords: ["云盘", "资料库", "网盘", "seafile", "cloud"],
    pinyin: "qhyp",
    prior: 0.38,
  },
  {
    id: "gitlab",
    ref: { kind: "hub", id: "gitlab", label: "清华 GitLab" },
    label: "清华 GitLab",
    sublabel: "仓库, Issue, MR",
    description: "浏览参与的代码仓库、目录文件与议题",
    path: "开发 › GitLab",
    group: "工具",
    keywords: ["gitlab", "git", "代码", "仓库", "issue", "mr", "repo"],
    pinyin: "gitlab",
    prior: 0.36,
  },
  {
    id: "vault",
    ref: { kind: "hub", id: "vault", label: "暂存箱" },
    label: "暂存箱",
    sublabel: "PilotTHU 暂存箱",
    description: "查看已保存的暂存箱与条目",
    path: "工具 › 暂存箱",
    group: "工具",
    keywords: ["暂存箱", "vault", "中转站", "箱子"],
    pinyin: "zcx",
    prior: 0.31,
  },
  {
    id: "mail",
    ref: { kind: "hub", id: "mail", label: "清华邮箱" },
    label: "清华邮箱",
    sublabel: "收件箱, 读正文, 发邮件",
    description: "浏览收件箱邮件、点击读取完整正文或撰写发送邮件",
    path: "校园 › 邮箱",
    group: "校园",
    keywords: ["邮箱", "邮件", "收件箱", "发邮件", "mail", "email"],
    pinyin: "qhyx",
    prior: 0.31,
  },
  {
    id: "thubook",
    ref: { kind: "hub", id: "thubook", label: "THUBook" },
    label: "THUBook",
    sublabel: "清华手册",
    description: "浏览清华手册、校园设施、校内生活与新生词典",
    path: "校园 › THUBook",
    group: "校园",
    keywords: ["THUBook", "清华手册", "THU手册", "校园手册", "新生词典", "campus handbook"],
    pinyin: "qhsc",
    prior: 0.36,
  },
  {
    id: "xiaoda",
    ref: { kind: "hub", id: "xiaoda", label: "清小搭" },
    label: "清小搭",
    sublabel: "校内智能体, 余额与对话",
    description: "查看清小搭模型、余额、内置智能体与历史对话，或发起新提问",
    path: "校园 › 清小搭",
    group: "工具",
    keywords: ["清小搭", "xiaoda", "智能体", "agent", "ai", "问答"],
    pinyin: "qxd",
    prior: 0.36,
  },
];

export const DOMAIN_KINDS = new Set([
  "hub",
  "notice",
  "bbs",
  "bbs_thread",
  "classroom",
  "news",
  "gitlab_repo",
  "gitlab_tree",
  "gitlab_file",
  "vault_box",
  "op",
  "hist_course",
  "hist_hw",
  "course_groups",
]);

export interface DomainEntry<T = unknown> {
  status: "ready" | "error";
  data?: T;
}

export type DomainStore = Record<string, DomainEntry>;

export interface DomainUiState {
  filter: (atomId: string) => string;
  pill: (atomId: string, fallback: string) => string;
}

const V = ["compact", "standard", "hero"] as const;
const atom = (
  id: string,
  type: AtomSpec["type"],
  minW: number,
  minH: number,
  props: Record<string, unknown>,
  extra: Partial<AtomSpec> = {},
): AtomSpec => ({
  id,
  type,
  minW,
  minH,
  variants: [...V],
  props: { label: id, ...props },
  ...extra,
});

function loadingManifest(ref: EntityRef, kicker: string, kickerRef?: EntityRef): AtomManifest {
  return {
    entity: ref,
    stateBucket: "active",
    atoms: [
      atom("title", "TextHero", 240, 72, { kicker, ...(kickerRef ? { kickerRef } : {}), title: ref.label }, { essential: true }),
      atom(
        "state",
        "EmptyOrError",
        240,
        90,
        { label: "状态", title: "正在读取……", detail: "按需从 PilotTHU 本地服务拉取实时数据。", fullWidth: true },
        { essential: true },
      ),
    ],
  };
}

function errorManifest(ref: EntityRef, kicker: string, kickerRef?: EntityRef): AtomManifest {
  return {
    entity: ref,
    stateBucket: "active",
    atoms: [
      atom("title", "TextHero", 240, 72, { kicker, ...(kickerRef ? { kickerRef } : {}), title: ref.label }, { essential: true }),
      atom(
        "state",
        "EmptyOrError",
        240,
        110,
        { title: "", actionLabel: "重新读取", action: "retry-domain", fullWidth: true },
        { essential: true },
      ),
    ],
  };
}

function demoOnlyManifest(ref: EntityRef, kicker: string, desc: string): AtomManifest {
  return {
    entity: ref,
    stateBucket: "active",
    atoms: [
      atom("title", "TextHero", 240, 72, { kicker, title: ref.label, subtitle: desc }, { essential: true }),
      atom(
        "state",
        "EmptyOrError",
        240,
        96,
        { label: "离线演示", title: "真机模式可用", detail: "当前是脱敏离线演示数据，打开带 ?real=1 的地址即可实时读取这项校园数据。", fullWidth: true },
        { essential: true },
      ),
    ],
  };
}

export function domainCacheKey(ref: EntityRef, pill?: (atomId: string, fallback: string) => string): string | null {
  if (ref.kind === "schedule") return `hub:agenda:${scheduleWeekStart(pill?.("weekSwitch", "0") ?? "0")}`;
  if (ref.kind === "hub") {
    if (["all", "homeworks", "learn_notices", "learn_files", "cloud_repos", "settings", "bookings", "venue", "services", "visit"].includes(ref.id)) return null;
    if (ref.id === "trace" || ref.id === "deadlines") return `hub:agenda:${campusWeek(agendaDate(ref.meta?.date))}`;
    if (ref.id === "courses") {
      const sem = pill ? pill("sem", "current") : "current";
      return sem === "current" ? "hub:courses:semesters" : `hub:courses:sem:${sem}`;
    }
    return `hub:${ref.id}`;
  }
  if (ref.kind === "bbs") {
    const kind = pill ? pill("kind", "yb") : "yb";
    return `bbs:${ref.id}:${kind}`;
  }
  if (DOMAIN_KINDS.has(ref.kind)) return `${ref.kind}:${ref.id}`;
  return null;
}

async function fetchGatewayStatus(): Promise<{ ok: boolean; value?: unknown }> {
  try {
    const res = await pilotFetch("/__pilot/real/gateway", { headers: { Accept: "application/json" } });
    if (!res.ok) return { ok: false };
    const payload = (await res.json()) as { ok?: boolean; value?: unknown };
    return payload.ok ? { ok: true, value: payload.value } : { ok: false };
  } catch {
    return { ok: false };
  }
}

export async function runDomainSearch(
  hubId: string,
  query: string,
  semester?: string,
): Promise<DomainEntry> {
  const q = query.trim();
  if (!q) return { status: "ready", data: { query: "", rows: [] } };
  if (hubId === "coursex") {
    const args = semester && semester !== "current" ? [q, semester] : [q];
    const r = await callBridgeResult("coursex.search", args);
    return r.ok ? { status: "ready", data: { query: q, rows: rowsOf(r.value) } } : { status: "error" };
  }
  if (hubId === "xk") {
    const [searchRes, reviewRes] = await Promise.all([
      callBridgeResult("xk.search", [{ kcm: q, page: 1 }]),
      callBridgeResult("xk.reviews", [q]),
    ]);
    if (!searchRes.ok && !reviewRes.ok) return { status: "error" };
    return { status: "ready", data: { query: q, rows: rowsOf(searchRes.value), reviews: rowsOf(reviewRes.value) } };
  }
  if (hubId === "news") {
    const r = await callBridgeResult("info.searchNews", [q]);
    return r.ok ? { status: "ready", data: { query: q, rows: rowsOf(r.value) } } : { status: "error" };
  }
  return { status: "error" };
}

export async function fetchDomainSlice(ref: EntityRef, pillValue = "yb"): Promise<DomainEntry> {
  if (ref.kind === "schedule") {
    return fetchDomainSlice({ kind: "hub", id: "deadlines", label: "日历", meta: { date: scheduleWeekStart(pillValue) } });
  }
  if (ref.kind === "hub") {
    switch (ref.id) {
      case "courses": {
        if (pillValue === "current" || pillValue === "yb") {
          const r = await callBridgeResult<string[]>("learn.semesters");
          return r.ok ? { status: "ready", data: { semesters: rowsOf<string>(r.value) } } : { status: "ready", data: { semesters: [] } };
        }
        const [sems, crs] = await Promise.all([
          callBridgeResult<string[]>("learn.semesters"),
          callBridgeResult("learn.courses", [pillValue]),
        ]);
        if (!crs.ok) return { status: "error" };
        return { status: "ready", data: { semesters: rowsOf<string>(sems.value), semesterId: pillValue, courses: rowsOf(crs.value) } };
      }
      case "trace":
      case "deadlines": {
        const first = campusWeek(agendaDate(ref.meta?.date));
        const last = shiftCampusDate(first, 13);
        const [ex, ag, dl, sc] = await Promise.all([
          callBridgeResult("info.exams"), callBridgeResult("cal.agenda", [first, last]), callBridgeResult("info.deadlines"),
          callBridgeResult("info.schedule", [first, last]),
        ]);
        return { status: "ready", data: { exams: rowsOf(ex.value), agenda: rowsOf(ag.value), deadlines: rowsOf(dl.value),
          ...(sc.ok ? { schedule: { first, last, slots: mapScheduleWindow(sc.value, first, last) } } : {}),
          failed: [[ex.ok, "考试"], [ag.ok, "个人日程"], [dl.ok, "校历"], [sc.ok, "课表"]].flatMap(([ok, label]) => ok ? [] : [label]) } };
      }
      case "evaluation": {
        const r = await callBridgeResult("info.assessmentList");
        return r.ok ? { status: "ready", data: rowsOf(r.value) } : { status: "error" };
      }
      case "finance": {
        const now = new Date();
        const yearAgo = new Date(now);
        yearAgo.setFullYear(now.getFullYear() - 1);
        const fmt = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
        const [bank, inv, grad] = await Promise.all([
          callBridgeResult("info.bankPayments"),
          callBridgeResult("info.invoices", [1]),
          callBridgeResult("info.graduateIncome", [fmt(yearAgo), fmt(now)]),
        ]);
        if (!bank.ok && !inv.ok && !grad.ok) return { status: "error" };
        return { status: "ready", data: { bank: rowsOf(bank.value), invoices: rowsOf(inv.value), grad: rowsOf(grad.value) } };
      }
      case "coursex": {
        const r = await callBridgeResult("coursex.semesters");
        return r.ok ? { status: "ready", data: { semesters: rowsOf(r.value) } } : { status: "error" };
      }
      case "tasks": {
        const [list, inbox] = await Promise.all([callBridgeResult("tasks.list"), callBridgeResult("notifications.inbox")]);
        if (!list.ok && !inbox.ok) return { status: "error" };
        return { status: "ready", data: { tasks: rowsOf(list.value), inbox: rowsOf(inbox.value) } };
      }
      case "gateway": {
        const r = await fetchGatewayStatus();
        return r.ok ? { status: "ready", data: r.value } : { status: "error" };
      }
      case "profile": {
        const r = await callBridgeResult("user.info");
        return r.ok && r.value ? { status: "ready", data: r.value } : { status: "error" };
      }
      case "report": {
        const r = await callBridgeResult<unknown[]>("info.report");
        return r.ok ? { status: "ready", data: rowsOf(r.value) } : { status: "error" };
      }
      case "exams": {
        const r = await callBridgeResult<unknown[]>("info.exams");
        return r.ok ? { status: "ready", data: rowsOf(r.value) } : { status: "error" };
      }
      case "exthw": {
        const [snap, ykt] = await Promise.all([callBridgeResult("exthw.snapshot"), callBridgeResult("yuketang.status")]);
        if (!snap.ok && !ykt.ok) return { status: "error" };
        return { status: "ready", data: { snapshot: snap.value ?? null, yuketang: ykt.value ?? null } };
      }
      case "classrooms": {
        const r = await callBridgeResult("info.classroomList");
        return r.ok ? { status: "ready", data: rowsOf(r.value) } : { status: "error" };
      }
      case "news": {
        const [latest, sub] = await Promise.all([callBridgeResult("info.news", [1]), callBridgeResult("info.newsSub")]);
        if (!latest.ok && !sub.ok) return { status: "error" };
        return { status: "ready", data: { latest: rowsOf(latest.value), sub: rowsOf(sub.value) } };
      }
      case "dorm": {
        const [rem, pay, score] = await Promise.all([
          callBridgeResult("dorm.eleRemainder"),
          callBridgeResult("dorm.elePayRecord"),
          callBridgeResult("info.dormScore"),
        ]);
        if (!rem.ok && !pay.ok && !score.ok) return { status: "error" };
        return { status: "ready", data: { remainder: rem.value ?? null, records: rowsOf(pay.value), score: score.value ?? null } };
      }
      case "washer": {
        let qs = "";
        try {
          const raw = localStorage.getItem("pilotthu.life.washerBuilding");
          if (raw) {
            const saved = JSON.parse(raw) as { id?: string; name?: string; provider?: string };
            if (saved?.id) {
              const sp = new URLSearchParams({ id: saved.id });
              if (saved.name) sp.set("name", saved.name);
              if (saved.provider) sp.set("provider", saved.provider);
              qs = `?${sp.toString()}`;
            }
          }
        } catch {
          /* ignore */
        }
        try {
          const res = await pilotFetch(`/__pilot/washer${qs}`, { headers: { Accept: "application/json" } });
          if (!res.ok) return { status: "error" };
          const payload = (await res.json()) as { ok?: boolean; building?: unknown; rooms?: unknown[]; groups?: unknown[] };
          return payload.ok ? { status: "ready", data: payload } : { status: "error" };
        } catch {
          return { status: "error" };
        }
      }
      case "physical": {
        const r = await callBridgeResult("info.physicalExam");
        return r.ok ? { status: "ready", data: rowsOf(r.value) } : { status: "error" };
      }
      case "network": {
        const [bal, info, devs] = await Promise.all([
          callBridgeResult("network.balance"),
          callBridgeResult("network.accountInfo"),
          callBridgeResult("network.devices"),
        ]);
        if (!bal.ok && !info.ok && !devs.ok) return { status: "error" };
        return { status: "ready", data: { balance: bal.value ?? null, info: info.value ?? null, devices: rowsOf(devs.value) } };
      }
      case "xk": {
        const r = await callBridgeResult("xk.selected");
        return r.ok ? { status: "ready", data: rowsOf(r.value) } : { status: "error" };
      }
      case "gitlab": {
        const r = await callBridgeResult("gitlab.projects", [1]);
        return r.ok ? { status: "ready", data: rowsOf(r.value) } : { status: "error" };
      }
      case "vault": {
        const r = await callBridgeResult<{ rows?: unknown[] }>("vault.list");
        return r.ok ? { status: "ready", data: rowsOf(r.value) } : { status: "error" };
      }
      case "mail": {
        const r = await callBridgeResult("mail.list", ["INBOX", 20]);
        return r.ok ? { status: "ready", data: r.value } : { status: "error" };
      }
      default:
        return { status: "error" };
    }
  }
  if (ref.kind === "hist_course") {
    const [hw, fl, nt, gp, bd] = await Promise.all([
      callBridgeResult("learn.homework", [ref.id]),
      callBridgeResult("learn.files", [ref.id]),
      callBridgeResult("learn.notifications", [ref.id]),
      callBridgeResult("learn.groups", [ref.id]),
      callBridgeResult("learn.bbsBoards", [ref.id]),
    ]);
    if (!hw.ok && !fl.ok && !nt.ok && !gp.ok && !bd.ok) return { status: "error" };
    return {
      status: "ready",
      data: {
        homework: rowsOf(hw.value),
        files: rowsOf(fl.value),
        notices: rowsOf(nt.value),
        groups: rowsOf(gp.value),
        boards: rowsOf(bd.value),
      },
    };
  }
  if (ref.kind === "course_groups") {
    const r = await callBridgeResult("learn.groups", [ref.id]);
    return r.ok ? { status: "ready", data: { groups: rowsOf(r.value) } } : { status: "error" };
  }
  if (ref.kind === "hist_hw") {
    const [courseId, hwId, baseId] = ref.id.split("__");
    if (!courseId || !hwId) return { status: "error" };
    const args = baseId ? [courseId, hwId, baseId] : [courseId, hwId];
    const r = await callBridgeResult("learn.homeworkDetail", args);
    return r.ok && r.value ? { status: "ready", data: r.value } : { status: "error" };
  }
  if (ref.kind === "notice") {
    const idx = ref.id.indexOf("__");
    if (idx <= 0) return { status: "error" };
    const r = await callBridgeResult("learn.notificationDetail", [ref.id.slice(0, idx), ref.id.slice(idx + 2)]);
    return r.ok && r.value ? { status: "ready", data: r.value } : { status: "error" };
  }
  if (ref.kind === "bbs") {
    const [boards, threads] = await Promise.all([
      callBridgeResult("learn.bbsBoards", [ref.id]),
      callBridgeResult("learn.bbsThreads", [ref.id, { kind: pillValue, start: 0, length: 30 }]),
    ]);
    if (!boards.ok && !threads.ok) return { status: "error" };
    const tv = threads.value as { threads?: unknown[] } | undefined;
    const threadRows = Array.isArray(tv?.threads) ? tv.threads : rowsOf(tv);
    return { status: "ready", data: { boards: rowsOf(boards.value), threads: threadRows } };
  }
  if (ref.kind === "bbs_thread") {
    const [courseId, bqId, threadId] = ref.id.split("__");
    if (!courseId || !threadId) return { status: "error" };
    const args = bqId ? [courseId, threadId, bqId] : [courseId, threadId];
    const r = await callBridgeResult("learn.bbsThread", args);
    return r.ok && r.value ? { status: "ready", data: r.value } : { status: "error" };
  }
  if (ref.kind === "classroom") {
    const idx = ref.id.lastIndexOf("__");
    if (idx <= 0) return { status: "error" };
    const building = decodeURIComponent(ref.id.slice(0, idx));
    const week = Number(ref.id.slice(idx + 2)) || 1;
    const r = await callBridgeResult("info.classroomState", [building, week]);
    return r.ok && r.value ? { status: "ready", data: r.value } : { status: "error" };
  }
  if (ref.kind === "news") {
    const r = await callBridgeResult("info.newsDetail", [ref.id]);
    return r.ok && r.value ? { status: "ready", data: r.value } : { status: "error" };
  }
  if (ref.kind === "gitlab_repo") {
    const idx = ref.id.indexOf("__");
    const id = Number(idx > 0 ? ref.id.slice(0, idx) : ref.id);
    const branch = idx > 0 ? decodeURIComponent(ref.id.slice(idx + 2)) : "main";
    if (!Number.isFinite(id)) return { status: "error" };
    const [tree, issues, mrs] = await Promise.all([
      callBridgeResult("gitlab.tree", [id, "", branch, 1]),
      callBridgeResult("gitlab.issues", [id, { state: "opened", page: 1 }]),
      callBridgeResult("gitlab.mergeRequests", [id, { state: "opened", page: 1 }]),
    ]);
    if (!tree.ok && !issues.ok && !mrs.ok) return { status: "error" };
    return { status: "ready", data: { id, branch, tree: rowsOf(tree.value), issues: rowsOf(issues.value), mrs: rowsOf(mrs.value) } };
  }
  if (ref.kind === "gitlab_tree") {
    const parts = ref.id.split("__");
    const id = Number(parts[0]);
    const branch = decodeURIComponent(parts[1] ?? "main");
    const path = decodeURIComponent(parts.slice(2).join("__"));
    if (!Number.isFinite(id)) return { status: "error" };
    const r = await callBridgeResult("gitlab.tree", [id, path, branch, 1]);
    return r.ok ? { status: "ready", data: { id, branch, path, tree: rowsOf(r.value) } } : { status: "error" };
  }
  if (ref.kind === "gitlab_file") {
    const parts = ref.id.split("__");
    const id = Number(parts[0]);
    const sha = parts[1] ?? "";
    const name = decodeURIComponent(parts.slice(2).join("__") || ref.label);
    if (!Number.isFinite(id) || !sha) return { status: "error" };
    const r = await callBridgeResult("gitlab.file", [id, sha]);
    return r.ok ? { status: "ready", data: { id, name, content: typeof r.value === "string" ? r.value : JSON.stringify(r.value, null, 2) } } : { status: "error" };
  }
  if (ref.kind === "vault_box") {
    const r = await callBridgeResult("vault.items", [ref.id]);
    return r.ok && r.value ? { status: "ready", data: r.value } : { status: "error" };
  }
  return { status: "error" };
}

/** 根据成绩单计算加权 GPA（自动跳过 P/F、W 等无有效数字绩点的条目） */
export function computeWeightedGpa(rows: Array<{ credit?: unknown; point?: unknown }>): { gpa: string; gradedCredits: number; totalCredits: number } {
  let weighted = 0;
  let gradedCredits = 0;
  let totalCredits = 0;
  for (const r of rows) {
    const c = Number(r.credit);
    if (!Number.isFinite(c) || c <= 0) continue;
    totalCredits += c;
    const p = r.point === null || r.point === undefined || r.point === "" ? Number.NaN : Number(r.point);
    if (Number.isFinite(p) && p >= 0) {
      weighted += c * p;
      gradedCredits += c;
    }
  }
  return {
    gpa: gradedCredits > 0 ? (weighted / gradedCredits).toFixed(3) : "—",
    gradedCredits,
    totalCredits,
  };
}

function hubAllManifest(data: PilotData, ui: DomainUiState): AtomManifest {
  const q = ui.filter("filter").trim().toLowerCase();
  const group = ui.pill("group", "all");
  const coreRows = [
    { id: "core-schedule", title: "课表", sub: scheduleNextLabel(data), meta: "日程", group: "学业", ref: data.schedule.ref },
    { id: "core-card", title: "校园卡", sub: cardBalanceLabel(data.card), meta: "生活", group: "校园", ref: data.card.ref },
  ];
  const hubRows = HUB_CATALOG.filter((h) => h.id !== "all").map((h) => ({
    id: `hub-${h.id}`,
    title: h.label,
    sub: h.description,
    meta: h.group,
    group: h.group,
    keywords: [h.label, h.sublabel, h.description, translate(h.label), translate(h.sublabel), translate(h.description), ...h.keywords, h.pinyin].join(" ").toLowerCase(),
    ref: h.ref,
  }));
  const merged = [
    ...coreRows.map((c) => ({ ...c, keywords: [c.title, translate(c.title), c.sub, c.meta].join(" ").toLowerCase() })),
    ...hubRows,
  ].filter((r) => (group === "all" || r.group === group) && (!q || r.keywords.includes(q)));

  return {
    entity: { kind: "hub", id: "all", label: "全部功能" },
    stateBucket: "active",
    atoms: [
      atom("title", "TextHero", 240, 72, { title: translate("全部功能") }, { essential: true }),
      atom(
        "list",
        "ItemStream",
        280,
        240,
        {
          label: translate("{count} 项", { count: merged.length }),
          limit: 40,
          empty: translate("没有匹配的功能入口"),
          fullWidth: true,
          tabs: {
            atomId: "group",
            value: group,
            options: [
              { id: "all", label: "全部" },
              { id: "学业", label: "学业" },
              { id: "校园", label: "校园" },
              { id: "工具", label: "工具" },
            ].map(option => ({ ...option, label: translate(option.label) })),
          },
          filter: { atomId: "filter", value: ui.filter("filter"), placeholder: translate("按名称或拼音筛选……") },
          items: merged.map(({ id, title, sub, meta, ref }) => ({ id, title: translate(title), sub: translate(sub), meta: translate(meta), ref })),
        },
        { essential: true },
      ),
      atom("desktop-only", "KeyValueGrid", 260, 100, {
        label: "仅桌面端原生提供或已刻意移除",
        fullWidth: true,
        defaultFolded: true,
        rows: [
          { key: "洗衣机 / 访客 / 阳光长跑", value: "洗衣机与入校预约已内置；阳光长跑暂未开放只读接口" },
          { key: "写操作（提交/充值/预约/发信）", value: "浏览器桥严格只读拦截，写入请在桌面端或 CLI 确认执行" },
          { key: "OH / 清小搭助手", value: "已按 PilotTHU 设定移除，由轻量决策系统接管入口与排布" },
        ],
      }),
    ],
  };
}

function hubHomeworksManifest(data: PilotData, ui: DomainUiState): AtomManifest {
  const tab = ui.pill("tab", "todo");
  const q = ui.filter("filter").trim().toLowerCase();
  const sorted = sortHomeworks(data.homeworks);
  const upcoming = sorted.filter(h => homeworkStatus(h) === "todo");
  const overdue = sorted.filter(h => homeworkStatus(h) === "overdue");
  const submitted = sorted.filter(h => homeworkStatus(h) === "submitted");
  const graded = sorted.filter(h => homeworkStatus(h) === "graded");
  const base =
    tab === "todo" ? upcoming : tab === "overdue" ? overdue : tab === "submitted" ? submitted : tab === "graded" ? graded : sorted;
  const visible = q ? base.filter((h) => h.ref.label.toLowerCase().includes(q) || h.course.label.toLowerCase().includes(q)) : base;

  const failed = data.courses.filter(c => c.homeworkError).length;
  return {
    entity: { kind: "hub", id: "homeworks", label: "作业总览" },
    stateBucket: upcoming.some((h) => h.hoursLeft < 24) ? "urgent_todo" : "active",
    atoms: [
      atom("title", "TextHero", 240, 72, { kicker: "网络学堂", title: "全部作业" }, { essential: true }),
      ...(failed ? [learnReadWarning("homeworks")] : []),
      atom(
        "stats",
        "MetricTile",
        280,
        84,
        {
          label: "作业概览",
          fullWidth: true,
          stats: [
            { label: "待交", value: String(upcoming.length), unit: "份" },
            { label: "已过截止", value: String(overdue.length), unit: "份" },
            { label: "已批改", value: String(graded.length), unit: "份" },
          ],
        },
        { essential: true },
      ),
      atom(
        "list",
        "ItemStream",
        280,
        240,
        {
          label: `作业列表 (${visible.length})`,
          limit: 15,
          empty: failed ? "已读到的课程中没有符合条件的作业" : q ? "没有匹配的作业" : "这一档没有作业",
          fullWidth: true,
          tabs: {
            atomId: "tab",
            value: tab,
            options: [
              { id: "todo", label: `待交 ${upcoming.length}` },
              { id: "overdue", label: `过期 ${overdue.length}` },
              { id: "submitted", label: `待批改 ${submitted.length}` },
              { id: "graded", label: `已批改 ${graded.length}` },
              { id: "all", label: `全部 ${sorted.length}` },
            ],
          },
          filter: { atomId: "filter", value: ui.filter("filter"), placeholder: "按作业名或课程名筛选……" },
          items: visible.map((h) => ({
            id: h.ref.id,
            title: h.ref.label,
            sub: h.course.label,
            meta: homeworkHint(h),
            badge: !h.submitted && h.hoursLeft >= 0 && h.hoursLeft < 24 ? "紧急" : h.graded && h.grade ? formatGradeText(h.grade) : undefined,
            badgeTone: !h.submitted && h.hoursLeft >= 0 && h.hoursLeft < 24 ? "danger" : h.graded ? "ok" : "neutral",
            ref: h.ref,
          })),
        },
        { essential: true },
      ),
    ],
  };
}

function learnReadWarning(id: string): AtomSpec {
  return atom(id, "EmptyOrError", 240, 65, {
    title: "",
    action: "retry-learn",
    actionLabel: "重新读取",
    fullWidth: true,
  });
}

function hubLearnItemsManifest(ref: EntityRef, data: PilotData, ui: DomainUiState): AtomManifest {
  type LearnItem = {
    id: string; title: string; sub: string; meta: string; ref?: EntityRef;
    at: number; unread?: boolean; important?: boolean; badge?: string; badgeTone?: string;
  };
  const isNotice = ref.id === "learn_notices";
  const noun = isNotice ? "通知" : "文件";
  const tab = ui.pill("readState", "all");
  const query = ui.filter("filter").trim().toLowerCase();
  const courses = data.courses;
  const failed = courses.filter(course => isNotice ? course.noticesError : course.filesError).length;
  const loading = isNotice && data.source === "real" && courses.some(course => !course.noticesLoaded && !course.noticesError);
  const candidates = courses.flatMap<LearnItem>(course => isNotice
    ? (course.noticeItems ?? []).map(item => ({
        id: `${course.ref.id}:${item.id}`,
        title: item.title,
        sub: [course.ref.label, item.sub].filter(Boolean).join("，"),
        meta: item.meta,
        ref: item.ref,
        at: item.publishedAt ?? 0,
        unread: item.unread,
        important: item.important,
        badge: item.important ? "重要" : item.unread ? "未读" : undefined,
        badgeTone: item.important ? "danger" : "warn",
      }))
    : course.fileItems.map(item => ({
        id: `${course.ref.id}:${item.id}`,
        title: item.title,
        sub: [course.ref.label, item.sub].filter(Boolean).join("，"),
        meta: item.meta,
        ref: item.ref,
        at: item.uploadedAt ?? 0,
        unread: false,
        important: false,
      })));
  const items = candidates.filter(item =>
    (tab === "all" || (tab === "unread" && item.unread) || (tab === "important" && item.important))
    && (!query || `${item.title} ${item.sub}`.toLowerCase().includes(query))
  ).sort((a, b) => b.at - a.at);
  return {
    entity: ref,
    stateBucket: "active",
    atoms: [
      atom("title", "TextHero", 240, 72, { kicker: "网络学堂", title: `全部${noun}`, subtitle: "本学期" }, { essential: true }),
      ...(failed ? [learnReadWarning("readWarning")] : []),
      atom("list", "ItemStream", 260, 200, {
        label: loading ? `正在读取${noun}……` : `${noun} (${items.length})`,
        limit: 18,
        empty: loading ? `正在读取${noun}……` : failed ? `已读到的课程中没有符合条件的${noun}` : `没有匹配的${noun}`,
        fullWidth: true,
        ...(isNotice ? {
          tabs: { atomId: "readState", value: tab, options: [{id: "all", label: "全部"}, {id: "unread", label: "未读"}, {id: "important", label: "重要"}] },
        } : {}),
        filter: { atomId: "filter", value: ui.filter("filter"), placeholder: `按${noun}名称或课程筛选……` },
        items,
      }, { essential: true }),
    ],
  };
}

function hubCoursesManifest(data: PilotData, store: DomainStore, ui: DomainUiState): AtomManifest {
  const q = ui.filter("filter").trim().toLowerCase();
  const semPill = ui.pill("sem", "current");
  const baseSemEntry = store["hub:courses:semesters"]?.data as { semesters?: string[] } | undefined;
  const activeSemEntry = store[`hub:courses:sem:${semPill}`];
  const semesters =
    (activeSemEntry?.data as { semesters?: string[] } | undefined)?.semesters ??
    baseSemEntry?.semesters ??
    [];
  const otherSemesters = semesters.filter((s) => s && s !== data.semesterId);
  const isHistorical = semPill !== "current" && semPill !== data.semesterId;
  const histRows = ((activeSemEntry?.data as { courses?: Array<{ id?: string; wlkcid?: string; courseId?: string; name?: string; englishName?: string; teacherName?: string; timeAndLocation?: string[] }> } | undefined)?.courses ?? []);

  const items = isHistorical
    ? histRows
        .filter((c) => !q || `${c.name ?? ""} ${c.englishName ?? ""} ${c.teacherName ?? ""}`.toLowerCase().includes(q))
        .map((c, i) => {
          const rawId = c.id ?? c.wlkcid ?? c.courseId;
          const cid = typeof rawId === "string" || typeof rawId === "number" ? String(rawId).trim() : "";
          const title = cleanCopy(String(c.name ?? "课程"));
          const englishTitle = typeof c.englishName === "string" ? cleanCopy(c.englishName.trim()) : "";
          const schedule = (c.timeAndLocation ?? []).join(", ");
          return {
            id: cid || `hc-${i}`,
            title,
            englishTitle,
            sub: cleanCopy([c.teacherName, schedule].filter(Boolean).join(", ")),
            meta: formatSemesterLabel(semPill),
            ...(cid
              ? {
                  ref: {
                    kind: "hist_course",
                    id: cid,
                    label: title,
                    meta: { semester: semPill, teacher: c.teacherName ?? "", schedule, englishName: englishTitle },
                  },
                }
              : {}),
          };
        })
    : data.courses
        .filter((c) => !q || c.ref.label.toLowerCase().includes(q) || c.englishName?.toLowerCase().includes(q) || c.teacher.toLowerCase().includes(q))
        .map((c) => {
          const hws = data.homeworks.filter((h) => h.course.id === c.ref.id);
          const upcoming = hws.filter((h) => !h.submitted && (!Number.isFinite(h.hoursLeft) || h.hoursLeft >= 0)).length;
          const sub = [c.teacher, translate("{count} 份作业", { count: hws.length }),
            translate("{count} 个课件", { count: c.files })].filter(Boolean).join(", ");
          return {
            id: c.ref.id,
            title: c.ref.label,
            englishTitle: c.englishName,
            sub,
            meta: c.notices > 0 ? translate("{count} 未读公告", { count: c.notices }) : "",
            badge: upcoming > 0 ? translate("{count} 待交", { count: upcoming }) : undefined,
            badgeTone: upcoming > 0 ? "warn" : "neutral",
            ref: c.ref,
          };
        });

  return {
    entity: { kind: "hub", id: "courses", label: "全部课程" },
    stateBucket: "active",
    atoms: [
      atom(
        "title",
        "TextHero",
        240,
        72,
        {
          kicker: translate("网络学堂"),
          title: translate("全部课程"),
          subtitle: isHistorical
            ? translate("历史学期 {term}, {count} 门课", { term: formatSemesterLabel(semPill), count: histRows.length })
            : data.semesterId
              ? translate("当前学期 {term}, 共 {count} 门课", { term: formatSemesterLabel(data.semesterId), count: data.courses.length })
              : translate("共 {count} 门课", { count: data.courses.length }),
          actions: [{ kind: "hub", id: "exthw", label: "雨课堂与 OJ" }],
        },
        { essential: true },
      ),
      atom(
        "list",
        "ItemStream",
        280,
        240,
        {
          label: translate("课程列表 ({count})", { count: items.length }),
          limit: 20,
          empty: translate(isHistorical && !activeSemEntry ? "正在读取该学期课程……" : "没有匹配的课程"),
          fullWidth: true,
          ...(otherSemesters.length > 0
            ? {
                tabs: {
                  atomId: "sem",
                  value: semPill,
                  options: [
                    { id: "current", label: data.semesterId
                      ? translate("{term} (当前)", { term: formatSemesterLabel(data.semesterId) }) : translate("当前学期") },
                    ...otherSemesters.map(id => ({ id, label: formatSemesterLabel(id) })),
                  ],
                },
              }
            : {}),
          filter: { atomId: "filter", value: ui.filter("filter"), placeholder: translate("按课名或教师筛选……") },
          items,
        },
        { essential: true },
      ),
    ],
  };
}

function hubCloudReposManifest(data: PilotData): AtomManifest {
  const repos = data.cloudRepos && data.cloudRepos.length > 0 ? data.cloudRepos : [];
  const items =
    repos.length > 0
      ? repos.map((r) => ({
          id: r.id,
          title: r.name,
          sub: [fmtSize(r.size), r.mtime ? `更新于 ${fmtWhen(r.mtime)}` : ""].filter(Boolean).join(", "),
          badge: r.course ? r.course.label : undefined,
          ref: r.ref,
        }))
      : data.source === "mock"
        ? [{ id: data.cloud.ref.id, title: data.cloud.ref.label, sub: "示例资料库", meta: `${data.cloud.children.length} 项`, ref: data.cloud.ref }]
        : [];
  return {
    entity: { kind: "hub", id: "cloud_repos", label: "清华云盘" },
    stateBucket: "active",
    atoms: [
      atom("title", "TextHero", 240, 72, { title: "清华云盘", ...(repos.length > 0 ? { subtitle: `${repos.length} 个资料库` } : {}) }, { essential: true }),
      atom(
        "list",
        "ItemStream",
        280,
        200,
        {
          label: "资料库",
          limit: 30,
          empty: data.source === "real" ? "清华云盘正在连接或尚未授权，请在设置中确认后刷新" : "还没有资料库",
          fullWidth: true,
          items,
        },
        { essential: true },
      ),
    ],
  };
}

function reportManifest(ref: EntityRef, entry: DomainEntry, ui: DomainUiState): AtomManifest {
  const rows = (Array.isArray(entry.data) ? entry.data : []) as Array<{
    semester?: string;
    name?: string;
    credit?: number;
    grade?: string;
    point?: number | string | null;
  }>;
  const semesters = [...new Set(rows.map((r) => String(r.semester ?? "").trim()).filter(Boolean))].sort().reverse();
  const selected = ui.pill("sem", "all");
  const q = ui.filter("filter").trim().toLowerCase();
  const scoped = selected === "all" ? rows : rows.filter((r) => String(r.semester ?? "").trim() === selected);
  const visible = q ? scoped.filter((r) => String(r.name ?? "").toLowerCase().includes(q)) : scoped;
  const overall = computeWeightedGpa(rows);
  const current = computeWeightedGpa(scoped);
  return {
    entity: ref,
    stateBucket: "active",
    atoms: [
      atom("title", "TextHero", 240, 72, { kicker: "信息门户", title: "成绩单与 GPA", subtitle: `共 ${rows.length} 门课程记录` }, { essential: true }),
      atom(
        "stats",
        "MetricTile",
        280,
        88,
        {
          label: "绩点概览",
          fullWidth: true,
          stats: [
            { label: selected === "all" ? "总加权 GPA" : `${selected} GPA`, value: current.gpa, hint: selected === "all" ? `计绩点 ${overall.gradedCredits} 学分` : `总 GPA ${overall.gpa}` },
            { label: selected === "all" ? "总学分" : "本学期学分", value: String(current.totalCredits), unit: "学分" },
          ],
        },
        { essential: true },
      ),
      atom(
        "list",
        "ItemStream",
        280,
        240,
        {
          label: `成绩明细 (${visible.length})`,
          limit: 12,
          empty: "没有匹配的成绩记录",
          fullWidth: true,
          ...(semesters.length > 1
            ? { tabs: { atomId: "sem", value: selected, options: [{ id: "all", label: "全部" }, ...semesters.map((s) => ({ id: s, label: s }))] } }
            : {}),
          filter: { atomId: "filter", value: ui.filter("filter"), placeholder: "输入课程名……" },
          items: visible.map((r, i) => {
            const pt = r.point !== null && r.point !== undefined && r.point !== "" ? `绩点 ${r.point}` : "不计绩点";
            return {
              id: `${r.semester ?? ""}-${r.name ?? i}-${i}`,
              title: cleanCopy(String(r.name ?? "未命名课程")),
              sub: [r.semester, r.credit !== undefined ? `${r.credit} 学分` : "", pt].filter(Boolean).join(", "),
              meta: String(r.grade ?? "—"),
            };
          }),
        },
        { essential: true },
      ),
    ],
  };
}

function examsManifest(ref: EntityRef, entry: DomainEntry, data: PilotData): AtomManifest {
  const rows = rowsOf<CampusExam>(entry.data);
  const sorted = rows.map(row => ({ event: registrarExamEvent(row, data), category: row.category, startTime: row.startTime }))
    .sort((a, b) => a.event.date.localeCompare(b.event.date) || a.event.time.localeCompare(b.event.time));
  const courseNames = new Map(data.courses.map(course => [course.ref.id, course.englishName]));
  const now = Date.now();
  const next = sorted.map(({ event, startTime }) => ({ event, at: event.date ? campusDeadlineTimestamp(`${event.date} ${startTime || "00:00"}`) : null }))
    .find(row => row.at !== null && row.at >= now);
  const nextHours = next?.at != null ? (next.at - now) / 3_600_000 : null;
  return {
    entity: ref,
    stateBucket: nextHours !== null && nextHours < 48 ? "urgent_todo" : "active",
    atoms: [
      atom("title", "TextHero", 240, 72, { kicker: "信息门户", title: "考试安排",
        subtitle: sorted.length > 0 ? translate("共 {count} 场考试", { count: sorted.length }) : translate("当前没有已排考试") }, { essential: true }),
      ...(next && nextHours !== null ? [atom("countdown", "Countdown", 160, 56, { label: translate("后考 {title}", { title: cleanCopy(next.event.title) }), hoursLeft: nextHours })] : []),
      atom(
        "list",
        "ItemStream",
        280,
        220,
        {
          label: translate("考试日程"),
          limit: 20,
          empty: translate("暂无考试安排"),
          fullWidth: true,
          items: sorted.map(({ event, category }) => ({
            id: event.id, title: cleanCopy(event.title), englishTitle: event.ref ? courseNames.get(event.ref.id) : undefined,
            sub: event.location ? cleanCopy(event.location) : translate("地点待通知"), meta: [event.date, event.time].filter(Boolean).join(" "),
            badge: category ? translate(category) : undefined, ref: scheduleEventRef(event),
          })),
        },
        { essential: true },
      ),
    ],
  };
}

function exthwManifest(ref: EntityRef, entry: DomainEntry, ui: DomainUiState): AtomManifest {
  const payload = (entry.data ?? {}) as {
    snapshot?: {
      items?: Array<{ source?: string; course?: string; title?: string; deadline?: string; submitted?: boolean; graded?: boolean; score?: number | null }>;
      errors?: Record<string, string>;
    } | null;
    yuketang?: { configured?: boolean; state?: string } | null;
  };
  const items = payload.snapshot?.items ?? [];
  const tab = ui.pill("tab", "todo");
  const q = ui.filter("filter").trim().toLowerCase();
  const todo = items.filter((i) => !i.submitted);
  const done = items.filter((i) => i.submitted);
  const base = tab === "todo" ? todo : tab === "done" ? done : items;
  const visible = q ? base.filter((i) => `${i.title ?? ""} ${i.course ?? ""} ${i.source ?? ""}`.toLowerCase().includes(q)) : base;
  return {
    entity: ref,
    stateBucket: "active",
    atoms: [
      atom("title", "TextHero", 240, 72, { kicker: "学业", title: "雨课堂与 OJ 作业", subtitle: `共 ${items.length} 条记录, 其中 ${todo.length} 条未提交` }, { essential: true }),
      atom("connections", "EmptyOrError", 220, 48, { title: "", actionLabel: "管理雨课堂和 OJ", action: "manage-exthw", fullWidth: true }),
      atom(
        "list",
        "ItemStream",
        280,
        220,
        {
          label: `外部作业 (${visible.length})`,
          limit: 12,
          empty: tab === "todo" ? "没有未提交的外部作业" : "没有匹配的记录",
          fullWidth: true,
          tabs: {
            atomId: "tab",
            value: tab,
            options: [
              { id: "todo", label: `未提交 ${todo.length}` },
              { id: "done", label: `已提交 ${done.length}` },
              { id: "all", label: `全部 ${items.length}` },
            ],
          },
          ...(items.length > 6 ? { filter: { atomId: "filter", value: ui.filter("filter"), placeholder: "按课程、标题或平台筛选……" } } : {}),
          items: visible.map((it, i) => ({
            id: `ext-${i}`,
            title: cleanCopy(String(it.title ?? "作业")),
            sub: cleanCopy([it.course, it.deadline ? `截止 ${it.deadline}` : ""].filter(Boolean).join(", ")),
            meta: it.graded && it.score !== null && it.score !== undefined ? `${it.score} 分` : it.submitted ? "已提交" : "未提交",
            badge: it.source ? String(it.source).toUpperCase() : undefined,
            badgeTone: it.submitted ? "ok" : "warn",
          })),
        },
        { essential: true },
      ),
    ],
  };
}

function classroomsManifest(ref: EntityRef, entry: DomainEntry, ui: DomainUiState): AtomManifest {
  const rows = (Array.isArray(entry.data) ? entry.data : []) as Array<{ name?: string; searchName?: string; weekNumber?: number }>;
  const q = ui.filter("filter").trim().toLowerCase();
  const visible = q ? rows.filter((r) => String(r.name ?? "").toLowerCase().includes(q)) : rows;
  const week = rows[0]?.weekNumber;
  return {
    entity: ref,
    stateBucket: "active",
    atoms: [
      atom("title", "TextHero", 240, 72, { kicker: "校园", title: "空教室查询", subtitle: week ? `第 ${week} 周, 共 ${rows.length} 栋教学楼` : `共 ${rows.length} 栋教学楼` }, { essential: true }),
      atom(
        "list",
        "ItemStream",
        280,
        240,
        {
          label: `教学楼 (${visible.length})`,
          limit: 15,
          empty: "没有匹配的教学楼",
          fullWidth: true,
          filter: { atomId: "filter", value: ui.filter("filter"), placeholder: "输入如 六教、三教、建筑馆……" },
          items: visible.map((b, i) => {
            const name = cleanCopy(String(b.name ?? `楼栋 ${i + 1}`));
            const searchName = String(b.searchName ?? b.name ?? "");
            const wk = b.weekNumber ?? week ?? 1;
            return {
              id: `bldg-${searchName}-${i}`,
              title: name,
              meta: `第 ${wk} 周`,
              ref: { kind: "classroom", id: `${encodeURIComponent(searchName)}__${wk}`, label: name },
            };
          }),
        },
        { essential: true },
      ),
    ],
  };
}

const WEEKDAY_OPTS = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];

function classroomDetailManifest(ref: EntityRef, entry: DomainEntry, ui: DomainUiState): AtomManifest {
  const payload = (entry.data ?? {}) as {
    classroomStates?: Array<{ name?: string; status?: number[] }>;
    currentWeekNumber?: number;
    datesOfCurrentWeek?: string[];
  };
  const todayCol = (new Date(`${agendaDate(undefined)}T12:00:00Z`).getUTCDay() + 6) % 7;
  const dayIdx = Math.min(6, Math.max(0, Number(ui.pill("day", String(todayCol)))));
  const mode = ui.pill("mode", "all");
  const q = ui.filter("filter").trim().toLowerCase();
  const rooms = (payload.classroomStates ?? []).map((r) => {
    const status = Array.isArray(r.status) ? r.status : [];
    const daySlice = status.slice(dayIdx * 6, dayIdx * 6 + 6);
    const taken = Array.from({ length: 6 }, (_, index) => daySlice[index] === undefined ? null : daySlice[index] !== CLASSROOM_FREE);
    return { name: cleanCopy(String(r.name ?? "教室")), taken, freeCount: taken.filter(busy => busy === false).length };
  });
  const filtered = rooms.filter((r) => {
    if (q && !r.name.toLowerCase().includes(q)) return false;
    if (mode === "free-any") return r.freeCount > 0;
    if (mode === "free-all") return r.freeCount === 6;
    return true;
  });
  const dateLabel = payload.datesOfCurrentWeek?.[dayIdx] ?? "";
  return {
    entity: ref,
    stateBucket: "active",
    atoms: [
      atom(
        "title",
        "TextHero",
        240,
        72,
        {
          kicker: "空教室查询",
          kickerRef: { kind: "hub", id: "classrooms", label: "空教室查询" },
          title: ref.label,
          subtitle: [payload.currentWeekNumber ? `第 ${payload.currentWeekNumber} 周` : "", WEEKDAY_OPTS[dayIdx], dateLabel].filter(Boolean).join(", "),
        },
        { essential: true },
      ),
      atom(
        "matrix",
        "SlotMatrix",
        300,
        240,
        {
          label: `六大节占用 (${filtered.length} 间)`,
          rowTitle: "教室",
          cols: ["1", "2", "3", "4", "5", "6"],
          rows: filtered.map((r) => r.name),
          taken: filtered.map((r) => r.taken),
          empty: "没有符合条件的教室",
          fullWidth: true,
          tabs: {
            atomId: "day",
            value: String(dayIdx),
            options: WEEKDAY_OPTS.map((label, i) => ({ id: String(i), label: i === todayCol ? `${label} (今)` : label })),
          },
          subTabs: {
            atomId: "mode",
            value: mode,
            options: [
              { id: "all", label: `全部 ${rooms.length}` },
              { id: "free-any", label: "有空节" },
              { id: "free-all", label: "全天空闲" },
            ],
          },
          ...(rooms.length > 8 ? { filter: { atomId: "filter", value: ui.filter("filter"), placeholder: "按房间号筛选……" } } : {}),
        },
        { essential: true },
      ),
    ],
  };
}

function newsManifest(ref: EntityRef, entry: DomainEntry, store: DomainStore, ui: DomainUiState): AtomManifest {
  const payload = (entry.data ?? {}) as {
    latest?: Array<{ xxid?: string; name?: string; source?: string; date?: string; topped?: boolean }>;
    sub?: Array<{ xxid?: string; name?: string; source?: string; date?: string; topped?: boolean }>;
  };
  const dedupNews = <T extends { xxid?: string; name?: string; source?: string; date?: string }>(arr: T[]): T[] => {
    const seen = new Set<string>();
    return arr.filter((n) => {
      const k = `${String(n.name ?? "").trim()}|${String(n.source ?? "").trim()}|${String(n.date ?? "").trim()}`;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  };
  const latest = dedupNews(Array.isArray(entry.data) ? (entry.data as NonNullable<typeof payload.latest>) : (payload.latest ?? []));
  const sub = dedupNews(payload.sub ?? []);
  const searchData = store["search:news"]?.data as { query?: string; rows?: NonNullable<typeof payload.latest> } | undefined;
  const tab = ui.pill("tab", "latest");
  const q = ui.filter("filter").trim();
  const base = tab === "sub" ? sub : tab === "search" ? (searchData?.rows ?? []) : latest;
  const lower = q.toLowerCase();
  const visible = tab === "search" || !lower ? base : base.filter((r) => `${r.name ?? ""} ${r.source ?? ""}`.toLowerCase().includes(lower));
  return {
    entity: ref,
    stateBucket: "active",
    atoms: [
      atom("title", "TextHero", 240, 72, { title: "校园新闻与公告" }, { essential: true }),
      atom(
        "list",
        "ItemStream",
        280,
        240,
        {
          label: `公告列表 (${visible.length})`,
          limit: 12,
          empty: "没有匹配的公告",
          fullWidth: true,
          tabs: {
            atomId: "tab",
            value: tab,
            options: [
              { id: "latest", label: `最新公告 ${latest.length}` },
              { id: "sub", label: `订阅动态 ${sub.length}` },
              ...(searchData?.query ? [{ id: "search", label: `检索结果 ${searchData.rows?.length ?? 0}` }] : []),
            ],
          },
          filter: {
            atomId: "filter",
            value: q,
            placeholder: "筛选当前列表，或回车全站检索……",
            submitLabel: "全站检索",
            submitAction: "search-domain",
          },
          items: visible.map((n, i) => {
            const title = cleanCopy(String(n.name ?? "通知"));
            return {
              id: String(n.xxid ?? `news-${i}`),
              title,
              sub: cleanCopy(n.source?.trim() || ""),
              meta: fmtWhen(n.date) || String(n.date ?? ""),
              badge: n.topped ? "置顶" : undefined,
              ...(n.xxid ? { ref: { kind: "news", id: String(n.xxid), label: title } } : {}),
            };
          }),
        },
        { essential: true },
      ),
    ],
  };
}

function newsDetailManifest(ref: EntityRef, entry: DomainEntry): AtomManifest {
  const d = (entry.data ?? {}) as { title?: string; html?: string; plain?: string; attachments?: Array<{ name?: string; title?: string; size?: string }> };
  const title = cleanCopy(d.title?.trim() || ref.label);
  const atts = (d.attachments ?? []).filter((a) => a?.name || a?.title).map((a, i) => ({ id: `na-${i}`, name: cleanCopy(String(a.name ?? a.title)), size: a.size ?? "" }));
  return {
    entity: ref,
    stateBucket: "active",
    atoms: [
      atom(
        "title",
        "TextHero",
        240,
        72,
        { kicker: "校园新闻与公告", kickerRef: { kind: "hub", id: "news", label: "校园新闻与公告" }, title },
        { essential: true },
      ),
      d.html
        ? atom("body", "RichDoc", 280, 220, { label: "正文", html: d.html, fullWidth: true }, { essential: true })
        : atom("body", "DocPreviewer", 280, 220, { label: "正文", title, kind: "text", prose: true, body: cleanCopy(d.plain || "（暂无正文）"), fullWidth: true }, { essential: true }),
      ...(atts.length > 0 ? [atom("attachments", "AttachmentRow", 240, 84, { label: `附件 (${atts.length})`, files: atts, fullWidth: true })] : []),
    ],
  };
}

function noticeDetailManifest(ref: EntityRef, entry: DomainEntry, data: PilotData): AtomManifest {
  const d = (entry.data ?? {}) as {
    courseId?: string;
    title?: string;
    contentHtml?: string;
    content?: string;
    publisher?: string;
    publishTime?: string;
    expireTime?: string;
    important?: boolean;
    hasRead?: boolean;
    attachments?: Array<{ resourceId?: string; id?: string; filename?: string; title?: string; name?: string; size?: string }>;
  };
  const courseId = d.courseId ?? ref.id.split("__")[0];
  const course = data.courses.find((c) => c.ref.id === courseId);
  const html = (d.contentHtml ?? d.content ?? "").trim();
  const noticeId = ref.id.includes("__") ? ref.id.split("__").slice(1).join("__") : ref.id;
  const atts = (d.attachments ?? [])
    .filter((a) => a?.filename || a?.title || a?.name)
    .map((a, i) => {
      const id = String(a.resourceId ?? a.id ?? `att-${i}`);
      const name = cleanCopy(String(a.filename ?? a.title ?? a.name));
      return {
        id,
        name,
        size: a.size ?? "",
        ...(courseId
          ? {
              ref: {
                kind: "notice_attachment",
                id: encodeURIComponent(JSON.stringify({ courseId, noticeId, resourceId: id })),
                label: name,
              },
            }
          : {}),
      };
    });
  const rows = [
    ...(d.publisher ? [{ key: "发布人", value: cleanCopy(d.publisher) }] : []),
    ...(d.publishTime ? [{ key: "发布时间", value: d.publishTime }] : []),
    ...(d.expireTime ? [{ key: "有效至", value: d.expireTime }] : []),
  ];
  return {
    entity: ref,
    stateBucket: "active",
    atoms: [
      atom(
        "title",
        "TextHero",
        240,
        72,
        {
          kicker: course?.ref.label ?? "课程公告",
          ...(course ? { kickerRef: course.ref } : {}),
          title: cleanCopy(d.title?.trim() || ref.label),
          subtitle: [d.publisher ? cleanCopy(d.publisher) : "", d.publishTime ? fmtWhen(d.publishTime) : ""].filter(Boolean).join(", "),
        },
        { essential: true },
      ),
      ...(d.important ? [atom("imp", "StatusBadge", 90, 36, { label: "重要公告", tone: "warn" })] : []),
      atom("body", "RichDoc", 280, 200, { label: "公告正文", html: html || "<p>（这条公告没有正文）</p>", fullWidth: true }, { essential: true }),
      ...(atts.length > 0 ? [atom("attachments", "AttachmentRow", 240, 84, { label: `附件 (${atts.length})`, files: atts, fullWidth: true }, { essential: true })] : []),
      ...(rows.length > 0 ? [atom("meta-kv", "KeyValueGrid", 200, 84, { label: "公告信息", rows })] : []),
    ],
  };
}

function bbsManifest(ref: EntityRef, entry: DomainEntry, data: PilotData, ui: DomainUiState): AtomManifest {
  const course = data.courses.find((c) => c.ref.id === ref.id);
  const courseLabel = course?.ref.label ?? String((ref.meta as { courseLabel?: string } | undefined)?.courseLabel ?? "").trim();
  const payload = (entry.data ?? {}) as {
    boards?: Array<{ id?: string; bqid?: string; name?: string; bqmc?: string }>;
    threads?: Array<{ id?: string; bqid?: string; title?: string; author?: string; time?: string; replies?: number; pinned?: boolean; essence?: boolean }>;
  };
  const boards = payload.boards ?? [];
  const boardNames = boards.map((b) => cleanCopy(String(b.name ?? b.bqmc ?? ""))).filter(Boolean);
  const defaultBqid = String(boards[0]?.id ?? boards[0]?.bqid ?? "");
  const threads = payload.threads ?? [];
  const kind = ui.pill("kind", "yb");
  const q = ui.filter("filter").trim().toLowerCase();
  const visible = q ? threads.filter((t) => `${t.title ?? ""} ${t.author ?? ""}`.toLowerCase().includes(q)) : threads;
  return {
    entity: ref,
    stateBucket: "active",
    atoms: [
      atom(
        "title",
        "TextHero",
        240,
        72,
        {
          kicker: courseLabel || "网络学堂",
          ...(course ? { kickerRef: course.ref } : {}),
          title: "课程讨论区",
          subtitle: [`${threads.length} 个话题`, boardNames.length > 0 ? `板块: ${boardNames.join(", ")}` : ""].filter(Boolean).join(", "),
          actions: [
            { kind: "course_groups", id: ref.id, label: "我的分组", ...(courseLabel ? { meta: { courseLabel } } : {}) },
            { kind: "op", id: "learn.post", label: "发新帖", meta: { args: defaultBqid ? [ref.id, defaultBqid] : [ref.id] } },
          ],
        },
        { essential: true },
      ),
      atom(
        "list",
        "ItemStream",
        280,
        220,
        {
          label: `话题列表 (${visible.length})`,
          limit: 12,
          empty: "这个栏目还没有话题",
          fullWidth: true,
          tabs: {
            atomId: "kind",
            value: kind,
            options: [
              { id: "yb", label: "全部话题" },
              { id: "jh", label: "精华" },
              { id: "cy", label: "我参与的" },
            ],
          },
          ...(threads.length > 6 ? { filter: { atomId: "filter", value: ui.filter("filter"), placeholder: "输入标题或作者……" } } : {}),
          items: visible.map((t, i) => {
            const title = cleanCopy(String(t.title ?? "无标题话题"));
            return {
              id: String(t.id ?? `th-${i}`),
              title,
              sub: cleanCopy([t.author, t.time ? fmtWhen(t.time) || t.time : ""].filter(Boolean).join(", ")),
              meta: typeof t.replies === "number" ? `${t.replies} 回复` : "",
              badge: t.pinned ? "置顶" : t.essence ? "精华" : undefined,
              ...(t.id ? { ref: { kind: "bbs_thread", id: `${ref.id}__${t.bqid ?? ""}__${t.id}`, label: title } } : {}),
            };
          }),
        },
        { essential: true },
      ),
    ],
  };
}

function bbsThreadManifest(ref: EntityRef, entry: DomainEntry, data: PilotData): AtomManifest {
  const [courseId = "", , threadId = ""] = ref.id.split("__");
  const course = data.courses.find((c) => c.ref.id === courseId);
  const d = (entry.data ?? {}) as {
    title?: string;
    author?: string;
    time?: string;
    html?: string;
    replyCount?: number;
    posts?: Array<{ author?: string; time?: string; html?: string; children?: Array<{ author?: string; time?: string; html?: string }> }>;
  };
  const strip = (h: string | undefined) => cleanCopy(String(h ?? "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim());
  const replyRows = (d.posts ?? []).flatMap((p, i) => {
    const main = {
      id: `p-${i}`,
      title: strip(p.html) || "（空回复）",
      sub: cleanCopy(p.author || "匿名"),
      meta: p.time ? fmtWhen(p.time) || p.time : "",
    };
    const sub = (p.children ?? []).map((c, j) => ({
      id: `p-${i}-${j}`,
      title: strip(c.html) || "（空回复）",
      sub: cleanCopy(`回复 ${p.author || ""}, ${c.author || ""}`),
      meta: c.time ? fmtWhen(c.time) || c.time : "",
    }));
    return [main, ...sub];
  });
  return {
    entity: ref,
    stateBucket: "active",
    atoms: [
      atom(
        "title",
        "TextHero",
        240,
        72,
        {
          kicker: course ? `${course.ref.label} 讨论区` : "课程讨论区",
          kickerRef: { kind: "bbs", id: courseId, label: "课程讨论区" },
          title: cleanCopy(d.title?.trim() || ref.label),
          subtitle: cleanCopy([d.author, d.time].filter(Boolean).join(", ")),
          ...(courseId && threadId ? { actions: [{ kind: "op", id: "learn.reply", label: "回复话题", meta: { args: [courseId, threadId] } }] } : {}),
        },
        { essential: true },
      ),
      atom("body", "RichDoc", 280, 180, { label: "主帖", html: d.html || "<p>（无正文）</p>", fullWidth: true }, { essential: true }),
      atom(
        "replies",
        "ItemStream",
        280,
        160,
        { label: `回复 (${d.replyCount ?? replyRows.length})`, limit: 15, empty: "还没有回复", fullWidth: true, items: replyRows },
        { essential: true },
      ),
    ],
  };
}

const WASHER_STATUS_LABEL: Record<string, string> = {
  idle: "空闲",
  working: "运行中",
  standby: "待取衣",
  error: "故障",
  offline: "离线",
  unknown: "未知",
};

function washerManifest(ref: EntityRef, entry: DomainEntry): AtomManifest {
  const d = (entry.data ?? {}) as {
    building?: { name?: string } | null;
    rooms?: Array<{ floor?: string; washers?: Array<{ name?: string; type?: string; status?: string; eta?: number }> }>;
  };
  const buildingName = d.building?.name ?? "宿舍楼";
  const rows: Array<{ id: string; title: string; sub?: string; meta: string; badge?: string }> = [];
  let idle = 0;
  let total = 0;
  for (const room of d.rooms ?? []) {
    for (const w of room.washers ?? []) {
      total++;
      const st = w.status ?? "unknown";
      if (st === "idle") idle++;
      rows.push({
        id: `${room.floor ?? ""}:${w.name ?? total}`,
        title: w.name || w.type || `设备 ${total}`,
        sub: [room.floor, w.type].filter(Boolean).join(", "),
        meta: st === "working" && typeof w.eta === "number" && w.eta > 0 ? `约剩 ${w.eta} 分钟` : (WASHER_STATUS_LABEL[st] ?? "未知"),
        badge: st === "idle" ? "空闲" : undefined,
      });
    }
  }
  return {
    entity: ref,
    stateBucket: idle > 0 ? "active" : "waiting",
    atoms: [
      atom("title", "TextHero", 240, 72, { kicker: "生活", title: `${buildingName} 洗衣机` }, { essential: true }),
      atom(
        "stats",
        "MetricTile",
        280,
        92,
        {
          label: "当前余位",
          fullWidth: true,
          stats: [
            { label: "空闲", value: `${idle} 台` },
            { label: "设备总数", value: `${total} 台` },
          ],
        },
        { essential: true },
      ),
      atom("list", "ItemStream", 300, 260, { label: "设备状态", items: rows, empty: "暂未读取到该楼栋洗衣机数据" }, { essential: true }),
    ],
  };
}

function washerDemoManifest(ref: EntityRef): AtomManifest {
  const items = [
    { id: "w1", title: "1 号波轮洗衣机", sub: "一层洗衣房", meta: "随时可用", badge: "空闲" },
    { id: "w2", title: "2 号滚筒洗衣机", sub: "一层洗衣房", meta: "约剩 18 分钟" },
    { id: "w3", title: "3 号滚筒洗衣机", sub: "二层洗衣房", meta: "随时可用", badge: "空闲" },
    { id: "w4", title: "4 号洗烘一体机", sub: "二层洗衣房", meta: "随时可用", badge: "空闲" },
    { id: "w5", title: "5 号烘干机", sub: "一层洗衣房", meta: "约剩 34 分钟" },
  ];
  return {
    entity: ref,
    stateBucket: "active",
    atoms: [
      atom("title", "TextHero", 240, 78, { kicker: "离线演示示例", title: "紫荆 2 号楼 洗衣机", subtitle: "离线演示数据，切到真机后读取公开实时余位" }, { essential: true }),
      atom(
        "stats",
        "MetricTile",
        280,
        92,
        {
          label: "示例余位",
          fullWidth: true,
          stats: [
            { label: "空闲", value: "3 台" },
            { label: "运行中", value: "2 台" },
          ],
        },
        { essential: true },
      ),
      atom("list", "ItemStream", 300, 240, { label: "设备列表", items }, { essential: true }),
    ],
  };
}

function classroomsDemoManifest(ref: EntityRef): AtomManifest {
  const items = [
    { id: "cr1", title: "六教 6A201", sub: "阶梯教室, 约 120 座", meta: "当前大节空闲", badge: "空闲" },
    { id: "cr2", title: "六教 6A314", sub: "多媒体教室, 约 80 座", meta: "当前大节空闲", badge: "空闲" },
    { id: "cr3", title: "三教 2102", sub: "二段二层", meta: "09:50 有课" },
    { id: "cr4", title: "四教 4104", sub: "一层东侧", meta: "当前连空两节", badge: "空闲" },
    { id: "cr5", title: "旧经管报告厅旁 108", sub: "自习室", meta: "当前大节空闲", badge: "空闲" },
  ];
  return {
    entity: ref,
    stateBucket: "active",
    atoms: [
      atom("title", "TextHero", 240, 78, { kicker: "离线演示示例", title: "空教室查询", subtitle: "离线演示数据，切到真机后按教学楼读取实时占用表" }, { essential: true }),
      atom("list", "ItemStream", 300, 250, { label: "近期空闲教室", items }, { essential: true }),
    ],
  };
}

function dormManifest(ref: EntityRef, entry: DomainEntry): AtomManifest {
  const d = (entry.data ?? {}) as {
    remainder?: { remainder?: number; updateTime?: string } | null;
    records?: Array<{ id?: string; channel?: string; status?: string; time?: string; value?: string | number }>;
    score?: Record<string, unknown> | number | string | null;
  };
  const rem = d.remainder?.remainder;
  const records = d.records ?? [];
  const scoreText =
    d.score === null || d.score === undefined
      ? "暂无记录"
      : typeof d.score === "object"
        ? cleanCopy(
            Object.entries(d.score)
              .filter(([, v]) => v !== null && v !== undefined && v !== "")
              .map(([k, v]) => `${k}: ${String(v)}`)
              .join(", ") || "暂无记录",
          )
        : String(d.score);
  return {
    entity: ref,
    stateBucket: typeof rem === "number" && rem < 10 ? "urgent_todo" : "active",
    atoms: [
      atom("title", "TextHero", 240, 72, { kicker: "生活", title: "宿舍电费与卫生" }, { essential: true }),
      ...(scoreText.length <= 16
        ? [
            atom(
              "stats",
              "MetricTile",
              280,
              92,
              {
                label: "宿舍概览",
                fullWidth: true,
                stats: [
                  { label: "剩余电量", value: typeof rem === "number" ? String(rem) : "—", unit: typeof rem === "number" ? "度" : "", hint: d.remainder?.updateTime ? `更新于 ${d.remainder.updateTime}` : "" },
                  { label: "最近卫生评分", value: scoreText },
                ],
              },
              { essential: true },
            ),
          ]
        : [
            atom(
              "balance",
              "MetricTile",
              160,
              92,
              { label: "剩余电量", value: typeof rem === "number" ? String(rem) : "—", unit: typeof rem === "number" ? "度" : "", hint: d.remainder?.updateTime ? `更新于 ${d.remainder.updateTime}` : "", fullWidth: true },
              { essential: true },
            ),
            atom("score", "KeyValueGrid", 180, 72, { label: "宿舍卫生", fullWidth: true, rows: [{ key: "最近评分", value: scoreText }] }),
          ]),
      atom(
        "records",
        "ItemStream",
        260,
        160,
        {
          label: `购电记录 (${records.length})`,
          empty: "暂无购电记录",
          fullWidth: true,
          items: records.map((r, i) => ({
            id: String(r.id ?? `ele-${i}`),
            title: r.channel ? `${cleanCopy(r.channel)}购电` : "购电",
            sub: String(r.time ?? ""),
            meta: r.value !== undefined ? `+${r.value} 元` : "",
            badge: r.status ? cleanCopy(r.status) : undefined,
            badgeTone: r.status && /成功/.test(r.status) ? "ok" : "neutral",
          })),
        },
        { essential: true },
      ),
    ],
  };
}

function physicalManifest(ref: EntityRef, entry: DomainEntry): AtomManifest {
  const rows = (Array.isArray(entry.data) ? entry.data : []) as Array<unknown>;
  const pairs = rows
    .map((r) => {
      if (Array.isArray(r) && r.length >= 2) return { key: cleanCopy(String(r[0] ?? "")), value: cleanCopy(String(r[1] ?? "").trim()) || "—" };
      if (r && typeof r === "object") {
        const o = r as Record<string, unknown>;
        return { key: cleanCopy(String(o.name ?? o.label ?? "项目")), value: cleanCopy(String(o.value ?? o.score ?? "—")) };
      }
      return null;
    })
    .filter((x): x is { key: string; value: string } => !!x && !!x.key);
  return {
    entity: ref,
    stateBucket: "active",
    atoms: [
      atom("title", "TextHero", 240, 72, { kicker: "校园", title: "体测记录", subtitle: `共 ${pairs.length} 项指标` }, { essential: true }),
      atom("kv", "KeyValueGrid", 280, 220, { label: "指标明细", rows: pairs, empty: "暂无体测数据", fullWidth: true }, { essential: true }),
    ],
  };
}

function gitlabManifest(ref: EntityRef, entry: DomainEntry, ui: DomainUiState): AtomManifest {
  const rows = (Array.isArray(entry.data) ? entry.data : []) as Array<{
    id?: number;
    name?: string;
    name_with_namespace?: string;
    description?: string | null;
    default_branch?: string;
    last_activity_at?: string;
  }>;
  const q = ui.filter("filter").trim().toLowerCase();
  const visible = q ? rows.filter((r) => `${r.name_with_namespace ?? r.name ?? ""} ${r.description ?? ""}`.toLowerCase().includes(q)) : rows;
  return {
    entity: ref,
    stateBucket: "active",
    atoms: [
      atom("title", "TextHero", 240, 72, { kicker: "开发", title: "清华 GitLab", subtitle: `${rows.length} 个参与的仓库` }, { essential: true }),
      atom(
        "list",
        "ItemStream",
        280,
        240,
        {
          label: `仓库列表 (${visible.length})`,
          limit: 12,
          empty: "没有匹配的仓库",
          fullWidth: true,
          filter: { atomId: "filter", value: ui.filter("filter"), placeholder: "输入仓库名或简介……" },
          items: visible.map((r, i) => {
            const label = cleanCopy(String(r.name_with_namespace ?? r.name ?? `repo-${i}`));
            const branch = r.default_branch || "main";
            return {
              id: String(r.id ?? i),
              title: label,
              sub: r.description ? cleanCopy(r.description) : `默认分支 ${branch}`,
              meta: r.last_activity_at ? fmtWhen(r.last_activity_at) : "",
              ...(r.id ? { ref: { kind: "gitlab_repo", id: `${r.id}__${encodeURIComponent(branch)}`, label: String(r.name ?? label) } } : {}),
            };
          }),
        },
        { essential: true },
      ),
    ],
  };
}

function gitlabTreeRows(id: number, branch: string, tree: Array<{ id?: string; name?: string; path?: string; type?: string }>) {
  const sorted = [...tree].sort((a, b) => (a.type === "tree" ? 0 : 1) - (b.type === "tree" ? 0 : 1) || String(a.name ?? "").localeCompare(String(b.name ?? "")));
  return sorted.map((t, i) => {
    const isDir = t.type === "tree";
    const name = cleanCopy(String(t.name ?? `item-${i}`));
    const path = String(t.path ?? name);
    return {
      id: `${t.id ?? i}-${name}`,
      title: name,
      meta: isDir ? "目录" : "文件",
      badge: isDir ? "DIR" : undefined,
      ref: isDir
        ? { kind: "gitlab_tree", id: `${id}__${encodeURIComponent(branch)}__${encodeURIComponent(path)}`, label: name }
        : { kind: "gitlab_file", id: `${id}__${t.id ?? ""}__${encodeURIComponent(path)}`, label: name },
    };
  });
}

function gitlabRepoManifest(ref: EntityRef, entry: DomainEntry): AtomManifest {
  const d = (entry.data ?? {}) as {
    id: number;
    branch: string;
    tree?: Array<{ id?: string; name?: string; path?: string; type?: string }>;
    issues?: Array<{ iid?: number; title?: string; updated_at?: string }>;
    mrs?: Array<{ iid?: number; title?: string; updated_at?: string }>;
  };
  const tree = gitlabTreeRows(d.id, d.branch, d.tree ?? []);
  const issues = d.issues ?? [];
  const mrs = d.mrs ?? [];
  return {
    entity: ref,
    stateBucket: "active",
    atoms: [
      atom("title", "TextHero", 240, 72, { kicker: "清华 GitLab", kickerRef: { kind: "hub", id: "gitlab", label: "清华 GitLab" }, title: ref.label, subtitle: `分支 ${d.branch}` }, { essential: true }),
      atom("tree", "ItemStream", 280, 200, { label: `文件目录 (${tree.length})`, limit: 20, empty: "目录为空", fullWidth: true, items: tree }, { essential: true }),
      atom("issues", "ItemStream", 240, 120, {
        label: `进行中 Issue (${issues.length})`,
        empty: "没有未关闭的 Issue",
        items: issues.map((x, i) => ({ id: `iss-${x.iid ?? i}`, title: `#${x.iid ?? ""} ${cleanCopy(String(x.title ?? ""))}`, meta: fmtWhen(x.updated_at) })),
      }),
      atom("mrs", "ItemStream", 240, 120, {
        label: `进行中合并请求 (${mrs.length})`,
        empty: "没有未合入的 MR",
        items: mrs.map((x, i) => ({ id: `mr-${x.iid ?? i}`, title: `!${x.iid ?? ""} ${cleanCopy(String(x.title ?? ""))}`, meta: fmtWhen(x.updated_at) })),
      }),
    ],
  };
}

function gitlabSubtreeManifest(ref: EntityRef, entry: DomainEntry): AtomManifest {
  const d = (entry.data ?? {}) as { id: number; branch: string; path: string; tree?: Array<{ id?: string; name?: string; path?: string; type?: string }> };
  const parts = d.path.split("/").filter(Boolean);
  const parent = parts.slice(0, -1).join("/");
  const parentRef: EntityRef = parent
    ? { kind: "gitlab_tree", id: `${d.id}__${encodeURIComponent(d.branch)}__${encodeURIComponent(parent)}`, label: parts[parts.length - 2] ?? "上一级" }
    : { kind: "gitlab_repo", id: `${d.id}__${encodeURIComponent(d.branch)}`, label: "仓库根目录" };
  return {
    entity: ref,
    stateBucket: "active",
    atoms: [
      atom("title", "TextHero", 240, 72, { kicker: parent || "仓库根目录", kickerRef: parentRef, title: ref.label, subtitle: `${d.branch}, /${d.path}` }, { essential: true }),
      atom("tree", "ItemStream", 280, 220, { label: `目录 (${d.tree?.length ?? 0})`, limit: 30, empty: "目录为空", fullWidth: true, items: gitlabTreeRows(d.id, d.branch, d.tree ?? []) }, { essential: true }),
    ],
  };
}

function gitlabFileManifest(ref: EntityRef, entry: DomainEntry): AtomManifest {
  const d = (entry.data ?? {}) as { name: string; content: string };
  const tooLong = d.content.length > 24_000;
  const body = tooLong ? `${d.content.slice(0, 24_000)}\n\n……（内容较长，仅展示前 24000 字符）` : d.content;
  return {
    entity: ref,
    stateBucket: "active",
    atoms: [
      atom("title", "TextHero", 240, 72, { kicker: "清华 GitLab", kickerRef: { kind: "hub", id: "gitlab", label: "清华 GitLab" }, title: ref.label, subtitle: d.name }, { essential: true }),
      atom("preview", "DocPreviewer", 300, 280, { label: "文件内容", title: d.name, meta: `${d.content.length} 字符`, body, fullWidth: true }, { essential: true }),
    ],
  };
}

function vaultManifest(ref: EntityRef, entry: DomainEntry): AtomManifest {
  const rows = (Array.isArray(entry.data) ? entry.data : []) as Array<{ id?: string; name?: string; count?: number; updatedAt?: number }>;
  return {
    entity: ref,
    stateBucket: "active",
    atoms: [
      atom("title", "TextHero", 240, 72, { kicker: "工具", title: "暂存箱", subtitle: `${rows.length} 个箱子` }, { essential: true }),
      atom(
        "list",
        "ItemStream",
        280,
        200,
        {
          label: "箱子列表",
          empty: "还没有暂存箱",
          fullWidth: true,
          items: rows.map((b, i) => {
            const label = cleanCopy(String(b.name ?? `暂存箱 ${i + 1}`));
            return {
              id: String(b.id ?? i),
              title: label,
              sub: b.updatedAt ? `更新于 ${fmtWhen(b.updatedAt)}` : "",
              meta: typeof b.count === "number" ? `${b.count} 项` : "",
              ...(b.id ? { ref: { kind: "vault_box", id: String(b.id), label } } : {}),
            };
          }),
        },
        { essential: true },
      ),
    ],
  };
}

function vaultBoxManifest(ref: EntityRef, entry: DomainEntry): AtomManifest {
  const d = (entry.data ?? {}) as { name?: string; rows?: Array<{ id?: string; title?: string; type?: string; source?: string; board?: string }> };
  const rows = d.rows ?? [];
  return {
    entity: ref,
    stateBucket: "active",
    atoms: [
      atom("title", "TextHero", 240, 72, { kicker: "暂存箱", kickerRef: { kind: "hub", id: "vault", label: "暂存箱" }, title: cleanCopy(d.name || ref.label), subtitle: `${rows.length} 条记录` }, { essential: true }),
      atom(
        "list",
        "ItemStream",
        280,
        220,
        {
          label: "箱内条目",
          limit: 20,
          empty: "这个箱子是空的",
          fullWidth: true,
          items: rows.map((r, i) => ({
            id: String(r.id ?? i),
            title: cleanCopy(String(r.title ?? "未命名条目")),
            sub: cleanCopy([r.board, r.source].filter(Boolean).join(", ")),
            badge: r.type ? String(r.type) : undefined,
          })),
        },
        { essential: true },
      ),
    ],
  };
}

function evaluationManifest(ref: EntityRef, entry: DomainEntry): AtomManifest {
  const rows = (Array.isArray(entry.data) ? entry.data : []) as Array<Record<string, unknown>>;
  return {
    entity: ref,
    stateBucket: "active",
    atoms: [
      atom("title", "TextHero", 240, 72, { kicker: "信息门户", title: "教学评估", subtitle: rows.length > 0 ? `共 ${rows.length} 门课程` : "当前没有待评教课程" }, { essential: true }),
      atom(
        "list",
        "ItemStream",
        280,
        200,
        {
          label: "评估列表",
          empty: "当前不在评教开放期或已全部完成",
          fullWidth: true,
          items: rows.map((r, i) => ({
            id: `ev-${i}`,
            title: cleanCopy(String(r.courseName ?? r.kcm ?? r.name ?? "课程")),
            sub: cleanCopy(String(r.teacherName ?? r.jsm ?? r.teacher ?? "")),
            badge: r.evaluated || r.done ? "已评" : "待评",
            badgeTone: r.evaluated || r.done ? "ok" : "warn",
          })),
        },
        { essential: true },
      ),
    ],
  };
}

function financeManifest(ref: EntityRef, entry: DomainEntry, ui: DomainUiState): AtomManifest {
  interface RawBankItem {
    department?: string;
    project?: string;
    usage?: string;
    description?: string;
    bank?: string;
    time?: string;
    total?: string | number;
    deduction?: string | number;
    actual?: string | number;
  }
  const d = (entry.data ?? {}) as {
    bank?: Array<{ month?: string; payment?: RawBankItem[] | string | number; summary?: string; amount?: unknown }>;
    invoices?: Array<Record<string, unknown>>;
    grad?: Array<Record<string, unknown>>;
  };
  const bankRows = (d.bank ?? []).flatMap((b, i) => {
    const month = cleanCopy(String(b.month ?? ""));
    if (Array.isArray(b.payment)) {
      return b.payment.map((p, j) => {
        const title = cleanCopy(String(p.usage || p.description || p.project || p.department || month || "银行发放"));
        const sub = cleanCopy([month, p.department, p.bank, p.time].filter(Boolean).join(", "));
        const rawAmt = p.actual ?? p.total ?? "";
        const meta = rawAmt !== "" ? `${rawAmt} 元` : "";
        return { id: `bk-${i}-${j}`, title, sub, meta };
      });
    }
    return [
      {
        id: `bk-${i}`,
        title: cleanCopy(String(b.month ?? b.summary ?? `记录 ${i + 1}`)),
        sub: "",
        meta: b.payment !== undefined && b.payment !== null && typeof b.payment !== "object" ? `${b.payment} 元` : typeof b.amount === "number" || typeof b.amount === "string" ? `${b.amount} 元` : "—",
      },
    ];
  });
  const invoices = d.invoices ?? [];
  const grad = d.grad ?? [];
  const tab = ui.pill("tab", "bank");
  const pickStr = (o: Record<string, unknown>, keys: string[], fallback = ""): string => {
    for (const k of keys) {
      const v = o[k];
      if (typeof v === "string" && v.trim()) return cleanCopy(v.trim());
      if (typeof v === "number" && Number.isFinite(v)) return String(v);
    }
    return fallback;
  };
  const items =
    tab === "bank"
      ? bankRows
      : tab === "invoices"
        ? invoices.map((x, i) => {
            const amt = pickStr(x, ["amount", "total", "je", "money", "price", "fee"]);
            return {
              id: `inv-${i}`,
              title: pickStr(x, ["title", "name", "itemName", "sfxm", "fpmc", "project"], `电子发票 ${i + 1}`),
              sub: [pickStr(x, ["date", "time", "kprq", "createTime"]), pickStr(x, ["code", "fphm", "status"])].filter(Boolean).join(", "),
              meta: amt ? `${amt} 元` : "",
            };
          })
        : grad.map((x, i) => {
            const amt = pickStr(x, ["actual", "amount", "total", "je"]);
            return {
              id: `gr-${i}`,
              title: pickStr(x, ["name", "type", "usage", "summary"], `助研津贴 ${i + 1}`),
              sub: [pickStr(x, ["date", "month", "time"]), pickStr(x, ["department"])].filter(Boolean).join(", "),
              meta: amt ? `${amt} 元` : "",
            };
          });
  return {
    entity: ref,
    stateBucket: "active",
    atoms: [
      atom("title", "TextHero", 240, 72, { title: "财务与票据" }, { essential: true }),
      atom(
        "list",
        "ItemStream",
        280,
        200,
        {
          label: "明细",
          limit: 15,
          empty: "这一栏暂无记录",
          fullWidth: true,
          tabs: {
            atomId: "tab",
            value: tab,
            options: [
              { id: "bank", label: `银行记录 ${bankRows.length}` },
              { id: "invoices", label: `电子发票 ${invoices.length}` },
              { id: "grad", label: `助研津贴 ${grad.length}` },
            ],
          },
          items,
        },
        { essential: true },
      ),
    ],
  };
}

function coursexManifest(ref: EntityRef, entry: DomainEntry, store: DomainStore, ui: DomainUiState): AtomManifest {
  const sems = ((entry.data as { semesters?: Array<{ id?: string; label?: string; current?: boolean }> } | undefined)?.semesters ?? []).slice(0, 8);
  const defaultSem = sems.find((s) => s.current)?.id ?? sems[0]?.id ?? "current";
  const sem = ui.pill("sem", defaultSem);
  const q = ui.filter("filter");
  const res = store["search:coursex"];
  const rows = ((res?.data as { rows?: Array<Record<string, unknown>> } | undefined)?.rows ?? []);
  return {
    entity: ref,
    stateBucket: "active",
    atoms: [
      atom("title", "TextHero", 240, 72, { kicker: translate("学业"), title: translate("全校课程检索"),
        subtitle: translate("覆盖 {count}+ 个学期开课目录", { count: sems.length }) }, { essential: true }),
      atom("list", "ItemStream", 280, 220, {
        label: res ? translate("检索结果 ({count})", { count: rows.length }) : translate("搜索结果"),
        limit: 15,
        empty: !res ? translate("输入关键词后回车或点击「检索」") : res.status === "error" ? "" : translate("没有匹配的课程"),
        fullWidth: true,
        ...(sems.length > 0
          ? { tabs: { atomId: "sem", value: sem, options: sems.map(s => ({ id: String(s.id ?? ""),
            label: formatSemesterLabel(cleanCopy(String(s.label ?? s.id ?? "")), s.id) })) } }
          : {}),
        filter: { atomId: "filter", value: q, placeholder: translate("课程名、课号或教师"), submitLabel: translate("搜索"), submitAction: "search-domain" },
        items: rows.map((r, i) => ({
          id: `cx-${r.id ?? i}`,
          title: cleanCopy(String(r.name ?? r.kcm ?? r.title ?? "课程")),
          englishTitle: typeof r.englishName === "string" ? cleanCopy(r.englishName.trim()) : undefined,
          sub: cleanCopy([r.courseNumber ?? r.kch, r.teacher ?? r.teacherName ?? r.jsm, r.department ?? r.kkxy, r.time ?? r.sksj].filter(Boolean).map(String).join(", ")),
          meta: r.credit ?? r.xf ? translate("{credits} 学分", { credits: String(r.credit ?? r.xf) }) : "",
        })),
      }, { essential: true }),
    ],
  };
}

function tasksManifest(ref: EntityRef, entry: DomainEntry): AtomManifest {
  const d = (entry.data ?? {}) as { tasks?: Array<{ id?: string; name?: string; enabled?: boolean; schedule?: unknown }>; inbox?: Array<{ id?: string; title?: string; summary?: string; time?: string }> };
  const tasks = d.tasks ?? [];
  const inbox = d.inbox ?? [];
  return {
    entity: ref,
    stateBucket: "active",
    atoms: [
      atom("title", "TextHero", 240, 72, { kicker: "工具", title: "定时任务", subtitle: `${tasks.length} 个任务, ${inbox.length} 条通知` }, { essential: true }),
      atom("tasks", "ItemStream", 260, 150, {
        label: `任务列表 (${tasks.length})`,
        empty: "当前没有已授权的定时任务",
        fullWidth: true,
        items: tasks.map((t, i) => ({ id: String(t.id ?? i), title: cleanCopy(t.name ?? "任务"), badge: t.enabled === false ? "已暂停" : "运行中", badgeTone: t.enabled === false ? "neutral" : "ok" })),
      }, { essential: true }),
      atom("inbox", "ItemStream", 260, 150, {
        label: `任务收件箱 (${inbox.length})`,
        empty: "收件箱为空",
        fullWidth: true,
        items: inbox.map((m, i) => ({ id: String(m.id ?? i), title: cleanCopy(m.title ?? "通知"), sub: cleanCopy(m.summary ?? ""), meta: m.time ? fmtWhen(m.time) || m.time : "" })),
      }),
    ],
  };
}

function gatewayManifest(ref: EntityRef, entry: DomainEntry): AtomManifest {
  const d = (entry.data ?? {}) as {
    running?: boolean;
    endpoint?: string | { host?: string; port?: number };
    account?: string | { account?: string; state?: string; authenticated?: boolean };
    systemProxy?: boolean | { enabled?: boolean; proxyEnabled?: boolean; activeServices?: string[] };
    systemTraffic?: string | { requests?: number; clientDiagnostics?: { verifiedConnections?: number; otherConnections?: number; tlsFailures?: number } };
    certificate?: { ready?: boolean; installed?: boolean; trusted?: boolean };
  };
  const running = d.running === true;
  const endpointText =
    typeof d.endpoint === "string"
      ? d.endpoint
      : d.endpoint?.host
        ? `${d.endpoint.host}${d.endpoint.port ? `:${d.endpoint.port}` : ""}`
        : "";
  const accountText =
    typeof d.account === "string"
      ? d.account
      : d.account
        ? [d.account.account, d.account.authenticated || d.account.state === "ready" ? "已认证" : "未就绪"].filter(Boolean).join(", ")
        : "";
  const proxyText =
    typeof d.systemProxy === "boolean"
      ? d.systemProxy
        ? "已接管"
        : "未开启"
      : d.systemProxy
        ? d.systemProxy.proxyEnabled || d.systemProxy.enabled
          ? `已接管${d.systemProxy.activeServices?.length ? ` (${d.systemProxy.activeServices.length} 个网络服务)` : ""}`
          : "未开启"
        : "未知";
  const certText = d.certificate
    ? d.certificate.trusted
      ? "已信任"
      : d.certificate.ready || d.certificate.installed
        ? "已安装, 未信任"
        : "未安装"
    : "";
  const trafficText =
    typeof d.systemTraffic === "string"
      ? d.systemTraffic
      : d.systemTraffic
        ? (() => {
            const reqs = d.systemTraffic.requests ?? 0;
            const diag = d.systemTraffic.clientDiagnostics;
            const conns = (diag?.verifiedConnections ?? 0) + (diag?.otherConnections ?? 0);
            const fails = diag?.tlsFailures ?? 0;
            return `已代理 ${reqs} 次请求, 连接 ${conns}${fails > 0 ? `, 失败 ${fails}` : ""}`;
          })()
        : "";
  return {
    entity: ref,
    stateBucket: "active",
    atoms: [
      atom(
        "title",
        "TextHero",
        240,
        72,
        {
          kicker: "工具",
          title: "校园网关",
          subtitle: "受控校园网代理，可直接打开受控浏览器或启停网关（均需确认）",
          actions: [
            { label: "打开受控浏览器", action: "gateway-open" },
            { label: running ? "停止网关" : "启动网关", action: running ? "gateway-stop" : "gateway-start" },
          ],
        },
        { essential: true },
      ),
      atom("status", "StatusBadge", 100, 36, { label: running ? "运行中" : "未启动", tone: running ? "ok" : "neutral" }),
      atom("kv", "KeyValueGrid", 280, 160, {
        label: "网关详情",
        fullWidth: true,
        rows: [
          { key: "运行状态", value: running ? "正在监听" : "未运行" },
          ...(endpointText ? [{ key: "本地端点", value: endpointText }] : []),
          ...(accountText ? [{ key: "关联账号", value: accountText }] : []),
          { key: "系统代理", value: proxyText },
          ...(certText ? [{ key: "CA 证书", value: certText }] : []),
          ...(trafficText ? [{ key: "代理流量", value: trafficText }] : []),
        ],
      }, { essential: true }),
    ],
  };
}

function profileManifest(ref: EntityRef, entry: DomainEntry): AtomManifest {
  const d = (entry.data ?? {}) as Record<string, unknown>;
  const labels: Record<string, string> = { name: "姓名", studentId: "学号", department: "院系", email: "邮箱", role: "身份", major: "专业", className: "班级" };
  const rows = Object.entries(d)
    .filter(([, v]) => typeof v === "string" || typeof v === "number")
    .filter(([, v]) => String(v).trim().length > 0)
    .map(([k, v]) => ({ key: translate(labels[k] ?? k), value: cleanCopy(String(v)) }));
  return {
    entity: ref,
    stateBucket: "active",
    atoms: [
      atom("title", "TextHero", 240, 72, { kicker: translate("账号"), title: translate("学籍信息") }, { essential: true }),
      atom("kv", "KeyValueGrid", 280, 180, { label: translate("基础信息"), rows, empty: translate("暂无可展示字段"), fullWidth: true }, { essential: true }),
    ],
  };
}

function xkManifest(ref: EntityRef, entry: DomainEntry, store: DomainStore, ui: DomainUiState): AtomManifest {
  const rows = (Array.isArray(entry.data) ? entry.data : []) as Array<Record<string, unknown>>;
  const q = ui.filter("filter");
  const search = store["search:xk"]?.data as { rows?: Array<Record<string, unknown>>; reviews?: Array<Record<string, unknown>> } | undefined;
  return {
    entity: ref,
    stateBucket: "active",
    atoms: [
      atom("title", "TextHero", 240, 72, { kicker: "学业", title: "选课结果与课评", subtitle: rows.length > 0 ? `已选 ${rows.length} 门` : "当前未处于选课窗口，可下方检索课程与课评" }, { essential: true }),
      atom(
        "list",
        "ItemStream",
        280,
        160,
        {
          label: `已选列表 (${rows.length})`,
          limit: 20,
          empty: "没有已选课程记录",
          fullWidth: true,
          items: rows.map((r, i) => ({
            id: `xk-${i}`,
            title: cleanCopy(String(r.kcm ?? r.name ?? r.courseName ?? "课程")),
            sub: cleanCopy([r.jsm ?? r.teacher, r.sksj ?? r.time].filter(Boolean).map(String).join(", ")),
            meta: r.xf ?? r.credit ? `${r.xf ?? r.credit} 学分` : "",
          })),
        },
        { essential: true },
      ),
      atom("reviews", "ItemStream", 280, 180, {
        label: search ? `课评 (${search.reviews?.length ?? 0})` : "检索选课目录或课评",
        limit: 8,
        empty: !search ? "输入课程名后回车或点击「查课评」" : "没有匹配的课评",
        fullWidth: true,
        filter: { atomId: "filter", value: q, placeholder: "输入课程名，例如 数据结构……", submitLabel: "查课评", submitAction: "search-domain" },
        items: (search?.reviews ?? []).map((rv, i) => ({
          id: `rv-${i}`,
          title: cleanCopy(String(rv.course ?? rv.title ?? rv.name ?? "课评")),
          sub: cleanCopy(String(rv.comment ?? rv.content ?? rv.teacher ?? "").slice(0, 120)),
          meta: rv.rating !== undefined ? `${rv.rating}` : "",
        })),
      }),
    ],
  };
}

function networkManifest(ref: EntityRef, entry: DomainEntry): AtomManifest {
  const d = (entry.data ?? {}) as { balance?: unknown; info?: Record<string, unknown> | null; devices?: Array<Record<string, unknown>> };
  const bal = typeof d.balance === "number" ? d.balance.toFixed(2) : typeof (d.balance as { balance?: number } | null)?.balance === "number" ? (d.balance as { balance: number }).balance.toFixed(2) : "—";
  const devs = d.devices ?? [];
  return {
    entity: ref,
    stateBucket: "active",
    atoms: [
      atom("title", "TextHero", 240, 72, { kicker: "生活", title: "校园网" }, { essential: true }),
      atom("bal", "MetricTile", 160, 88, { label: "账户余额", value: bal, unit: bal !== "—" ? "元" : "" }, { essential: true }),
      atom("devs", "ItemStream", 260, 160, {
        label: `在线设备 (${devs.length})`,
        empty: "暂无在线设备",
        fullWidth: true,
        items: devs.map((x, i) => ({ id: `dev-${i}`, title: String(x.ip ?? x.name ?? `设备 ${i + 1}`), sub: String(x.mac ?? x.loginTime ?? "") })),
      }),
    ],
  };
}

function formatCourseGroupItems(groups: Array<Record<string, unknown>>) {
  return groups.map((g, i) => {
    const members = Array.isArray(g.members)
      ? (g.members as Array<{ name?: string; role?: string }>)
          .map((m) => (m?.name ? (m.role ? `${m.name} (${m.role})` : m.name) : ""))
          .filter(Boolean)
      : [];
    const creator = typeof g.creator === "string" && g.creator ? `创建人 ${g.creator}` : "";
    const created = typeof g.createTime === "string" && g.createTime ? fmtWhen(g.createTime) || g.createTime : "";
    return {
      id: String(g.id ?? `grp-${i}`),
      title: cleanCopy(String(g.name ?? `分组 ${i + 1}`)),
      sub: cleanCopy(members.length > 0 ? members.join(", ") : creator || "暂无成员信息"),
      meta: [members.length > 0 ? `${members.length} 人` : "", created].filter(Boolean).join(", "),
    };
  });
}

function courseGroupsManifest(ref: EntityRef, entry: DomainEntry, data: PilotData): AtomManifest {
  const course = data.courses.find((c) => c.ref.id === ref.id);
  const courseLabel = course?.ref.label ?? String((ref.meta as { courseLabel?: string } | undefined)?.courseLabel ?? "").trim();
  const groups = ((entry.data as { groups?: Array<Record<string, unknown>> } | undefined)?.groups ?? []);
  return {
    entity: ref,
    stateBucket: "active",
    atoms: [
      atom(
        "title",
        "TextHero",
        240,
        74,
        {
          kicker: courseLabel || "网络学堂",
          ...(course ? { kickerRef: course.ref } : {}),
          title: "我的分组",
          subtitle: groups.length > 0 ? `已加入 ${groups.length} 个课程分组` : "当前没有读取到已加入的分组",
          actions: [{ kind: "bbs", id: ref.id, label: "讨论区", ...(courseLabel ? { meta: { courseLabel } } : {}) }],
        },
        { essential: true },
      ),
      atom(
        "groups",
        "ItemStream",
        280,
        180,
        {
          label: `分组列表 (${groups.length})`,
          limit: 30,
          fullWidth: true,
          empty: "这门课程暂无我的分组记录",
          items: formatCourseGroupItems(groups),
        },
        { essential: true },
      ),
    ],
  };
}

function histCourseManifest(ref: EntityRef, entry: DomainEntry): AtomManifest {
  const meta = (ref.meta ?? {}) as { semester?: string; teacher?: string; schedule?: string; englishName?: string };
  const d = (entry.data ?? {}) as {
    homework?: Array<Record<string, unknown>>;
    files?: Array<Record<string, unknown>>;
    notices?: Array<Record<string, unknown>>;
    groups?: Array<Record<string, unknown>>;
    boards?: Array<Record<string, unknown>>;
  };
  const hws = d.homework ?? [];
  const files = d.files ?? [];
  const notices = d.notices ?? [];
  const groups = d.groups ?? [];
  const boards = d.boards ?? [];
  return {
    entity: ref,
    stateBucket: "active",
    atoms: [
      atom(
        "title",
        "TextHero",
        240,
        78,
        {
          kicker: meta.semester ? `历史学期, ${meta.semester}` : "历史课程",
          kickerRef: { kind: "hub", id: "courses", label: "全部课程" },
          title: ref.label,
          englishTitle: meta.englishName,
          subtitle: cleanCopy([meta.teacher, meta.schedule].filter(Boolean).join(", ")) || "按需读取的往期网络学堂课程",
          actions: [
            { kind: "bbs", id: ref.id, label: boards.length > 0 ? `讨论区 (${boards.length})` : "讨论区", meta: { courseLabel: ref.label } },
            { kind: "course_groups", id: ref.id, label: groups.length > 0 ? `我的分组 (${groups.length})` : "我的分组", meta: { courseLabel: ref.label } },
          ],
        },
        { essential: true },
      ),
      atom(
        "homework",
        "ItemStream",
        280,
        160,
        {
          label: `作业 (${hws.length})`,
          limit: 20,
          fullWidth: true,
          col: "main",
          empty: "这门往期课程没有作业记录",
          items: hws.map((h, i) => {
            const hid = String(h.id ?? i);
            const baseId = typeof h.baseId === "string" && h.baseId ? h.baseId : "";
            const title = cleanCopy(String(h.title ?? `作业 ${i + 1}`));
            const gradeRaw = h.grade;
            const grade = formatGradeText(gradeRaw == null ? undefined : String(gradeRaw));
            const submitted = h.submitted === true;
            const graded = h.graded === true || Boolean(grade);
            return {
              id: hid,
              title,
              sub: cleanCopy(String(h.deadline ?? "")),
              meta: graded && grade ? grade : submitted ? "已提交" : "未提交",
              badge: graded && grade ? grade : submitted ? "已交" : undefined,
              badgeTone: graded ? "ok" : "neutral",
              ref: {
                kind: "hist_hw",
                id: baseId ? `${ref.id}__${hid}__${baseId}` : `${ref.id}__${hid}`,
                label: title,
                meta: {
                  courseLabel: ref.label,
                  deadline: h.deadline,
                  submitted,
                  grade,
                  comment: h.gradeContent ?? h.comment,
                },
              },
            };
          }),
        },
        { essential: true },
      ),
      atom(
        "files",
        "ItemStream",
        280,
        160,
        {
          label: `课件 (${files.length})`,
          limit: 30,
          fullWidth: true,
          col: "main",
          empty: "这门往期课程没有课件",
          items: files.map((f, i) => {
            const title = cleanCopy(String(f.title ?? f.name ?? `文件 ${i + 1}`));
            const ext = typeof f.fileType === "string" ? f.fileType.trim().replace(/^\./, "") : "";
            const labelWithExt = ext && !title.toLowerCase().endsWith(`.${ext.toLowerCase()}`) ? `${title}.${ext}` : title;
            const fileId = typeof f.id === "string" ? f.id : "";
            return {
              id: fileId || String(i),
              title,
              sub: cleanCopy([ext ? ext.toUpperCase() : "", typeof f.rawSize === "number" ? fmtSize(f.rawSize) : String(f.size ?? "")].filter(Boolean).join(", ")),
              meta: fmtWhen(f.uploadTime ?? f.date) || "",
              ...(fileId ? { ref: { kind: "learn_file", id: `${ref.id}__${fileId}`, label: labelWithExt } } : {}),
            };
          }),
        },
        { essential: true },
      ),
      atom(
        "notices",
        "ItemStream",
        240,
        140,
        {
          label: `公告 (${notices.length})`,
          limit: 20,
          fullWidth: true,
          col: "side",
          empty: "没有课程公告",
          items: notices.map((n, i) => {
            const nid = String(n.id ?? i);
            const title = cleanCopy(String(n.title ?? `公告 ${i + 1}`));
            return {
              id: nid,
              title,
              sub: cleanCopy(String(n.publisher ?? "")),
              meta: fmtWhen(n.publishTime ?? n.date) || "",
              ref: { kind: "notice", id: `${ref.id}__${nid}`, label: title },
            };
          }),
        },
      ),
      atom(
        "groups",
        "ItemStream",
        240,
        120,
        {
          label: `我的分组 (${groups.length})`,
          limit: 20,
          fullWidth: true,
          col: "side",
          empty: "这门往期课程暂无分组记录",
          items: formatCourseGroupItems(groups),
        },
      ),
    ],
  };
}

function histHwManifest(ref: EntityRef, entry: DomainEntry): AtomManifest {
  const m = (ref.meta ?? {}) as { courseLabel?: string; deadline?: string; submitted?: boolean; grade?: string; comment?: string };
  const d = (entry.data ?? {}) as Record<string, unknown>;
  const html = String(d.descriptionHtml ?? d.description ?? d.content ?? "");
  const submittedHtml = String(d.submittedContent ?? "");
  const gradeRaw = d.grade ?? m.grade;
  const grade = formatGradeText(gradeRaw == null ? undefined : String(gradeRaw));
  const comment = cleanCopy(String(d.gradeContent ?? d.comment ?? m.comment ?? ""));
  const atts = rowsOf<Record<string, unknown>>(d.attachment ? [d.attachment] : d.attachments);
  const [courseId, homeworkId, baseId] = ref.id.split("__");
  return {
    entity: ref,
    stateBucket: grade ? "graded" : "submitted",
    atoms: [
      atom(
        "title",
        "TextHero",
        240,
        78,
        {
          kicker: m.courseLabel || "历史作业",
          title: ref.label,
          subtitle: [m.deadline ? `截止 ${m.deadline}` : "", grade ? `成绩 ${grade}` : m.submitted ? "已提交" : ""].filter(Boolean).join(", "),
        },
        { essential: true },
      ),
      atom("doc", "RichDoc", 280, 140, { label: "题面说明", html: html || "<p>该作业没有附带文字题面。</p>", fullWidth: true }, { essential: true }),
      ...(submittedHtml ? [atom("submitted", "RichDoc", 260, 100, { label: "已提交内容", html: submittedHtml, fullWidth: true })] : []),
      ...(comment ? [atom("comment", "RichDoc", 260, 80, { label: "教师评语", text: comment, fullWidth: true })] : []),
      ...(atts.length > 0
        ? [
            atom("atts", "AttachmentRow", 260, 72, {
              label: "附件",
              files: atts.map((a, i) => {
                const aid = String(a.resourceId ?? a.id ?? i);
                const name = cleanCopy(String(a.filename ?? a.name ?? a.title ?? `附件 ${i + 1}`));
                return {
                  id: aid,
                  name,
                  size: typeof a.size === "number" ? fmtSize(a.size) : String(a.size ?? ""),
                  ...(courseId && homeworkId
                    ? {
                        ref: {
                          kind: "hw_attachment",
                          id: encodeURIComponent(JSON.stringify({ courseId, homeworkId, baseId, resourceId: aid })),
                          label: name,
                        },
                      }
                    : {}),
                };
              }),
            }),
          ]
        : []),
    ],
  };
}

function mailManifest(ref: EntityRef, entry: DomainEntry): AtomManifest {
  const rows = rowsOf<Record<string, unknown>>(entry.data);
  return {
    entity: ref,
    stateBucket: "active",
    atoms: [
      atom(
        "title",
        "TextHero",
        240,
        72,
        {
          kicker: "校园",
          title: "清华邮箱",
          subtitle: "点击邮件读取完整正文，或直接撰写发送（发送需二次确认）",
          actions: [
            { kind: "op", id: "mail.send", label: "写邮件" },
            { kind: "op", id: "mail.search", label: "搜索邮件" },
          ],
        },
        { essential: true },
      ),
      atom("list", "ItemStream", 280, 220, {
        label: `最新邮件 (${rows.length})`,
        limit: 20,
        empty: "收件箱为空或尚未配置邮箱连接",
        fullWidth: true,
        items: rows.map((m, i) => {
          const uid = m.uid ?? m.id;
          const subject = cleanCopy(String(m.subject ?? "（无主题）"));
          return {
            id: String(uid ?? i),
            title: subject,
            sub: cleanCopy(String(m.from ?? m.sender ?? "")),
            meta: fmtWhen(m.date ?? m.timestamp) || String(m.date ?? ""),
            badge: m.seen === false || m.unread === true ? "未读" : undefined,
            badgeTone: m.seen === false || m.unread === true ? "warn" : "neutral",
            ...(uid !== undefined && uid !== null
              ? { ref: { kind: "op", id: "mail.read", label: subject, meta: { args: [String(uid), "INBOX"] } } }
              : {}),
          };
        }),
      }, { essential: true }),
    ],
  };
}

export function domainManifest(ref: EntityRef, data: PilotData, store: DomainStore, ui: DomainUiState): AtomManifest | null {
  if (!DOMAIN_KINDS.has(ref.kind)) return null;

  if (ref.kind === "op") {
    return {
      entity: ref,
      stateBucket: "active",
      atoms: [atom("title", "TextHero", 240, 72, { kicker: "权限执行", title: ref.label || ref.id }, { essential: true })],
    };
  }
  if (ref.kind === "hub") {
    const meta = HUB_CATALOG.find((h) => h.id === ref.id);
    if (!meta) return null;
    if (ref.id === "all") return hubAllManifest(data, ui);
    if (ref.id === "homeworks") return hubHomeworksManifest(data, ui);
    if (ref.id === "courses") return hubCoursesManifest(data, store, ui);
    if (ref.id === "learn_files" || ref.id === "learn_notices") return hubLearnItemsManifest(ref, data, ui);
    if (ref.id === "cloud_repos") return hubCloudReposManifest(data);
    if (ref.id === "trace" || ref.id === "deadlines" || ref.id === "settings" || ref.id === "ops" || ["bookings", "venue", "services", "visit", "xiaoda", "thubook"].includes(ref.id) || (ref.id === "washer" && data.source === "real")) {
      return {
        entity: ref,
        stateBucket: "active",
        atoms: [atom("title", "TextHero", 240, 72, { kicker: meta.group, title: meta.label }, { essential: true })],
      };
    }
    if (data.source !== "real") {
      if (ref.id === "washer") return washerDemoManifest(ref);
      if (ref.id === "classrooms") return classroomsDemoManifest(ref);
      return demoOnlyManifest(ref, meta.group, meta.description);
    }
    const key = domainCacheKey(ref, ui.pill);
    const entry = key ? store[key] : undefined;
    if (!entry) return loadingManifest(ref, meta.group);
    if (entry.status === "error") {
      return errorManifest(ref, meta.group);
    }
    if (ref.id === "report") return reportManifest(ref, entry, ui);
    if (ref.id === "exams") return examsManifest(ref, entry, data);
    if (ref.id === "evaluation") return evaluationManifest(ref, entry);
    if (ref.id === "finance") return financeManifest(ref, entry, ui);
    if (ref.id === "coursex") return coursexManifest(ref, entry, store, ui);
    if (ref.id === "tasks") return tasksManifest(ref, entry);
    if (ref.id === "gateway") return gatewayManifest(ref, entry);
    if (ref.id === "profile") return profileManifest(ref, entry);
    if (ref.id === "exthw") return exthwManifest(ref, entry, ui);
    if (ref.id === "classrooms") return classroomsManifest(ref, entry, ui);
    if (ref.id === "news") return newsManifest(ref, entry, store, ui);
    if (ref.id === "dorm") return dormManifest(ref, entry);
    if (ref.id === "washer") return washerManifest(ref, entry);
    if (ref.id === "physical") return physicalManifest(ref, entry);
    if (ref.id === "network") return networkManifest(ref, entry);
    if (ref.id === "xk") return xkManifest(ref, entry, store, ui);
    if (ref.id === "gitlab") return gitlabManifest(ref, entry, ui);
    if (ref.id === "vault") return vaultManifest(ref, entry);
    if (ref.id === "mail") return mailManifest(ref, entry);
    return null;
  }

  /* 离线演示里的课程公告直接读 demo 内置正文 */
  if (ref.kind === "notice" && data.source !== "real") {
    const [cid, nid] = ref.id.split("__");
    const course = data.courses.find((c) => c.ref.id === cid);
    const item = course?.noticeItems?.find((n) => n.id === nid);
    if (!item) return null;
    return noticeDetailManifest(
      ref,
      { status: "ready", data: { courseId: cid, title: item.title, contentHtml: item.contentHtml, publisher: item.publisher, publishTime: item.publishTime } },
      data,
    );
  }
  if (data.source !== "real") return demoOnlyManifest(ref, "离线演示", "该详情视图需要真机数据。");

  const key = domainCacheKey(ref, ui.pill);
  const entry = key ? store[key] : undefined;
  const kicker =
    ref.kind === "hist_course"
      ? "历史课程"
      : ref.kind === "hist_hw"
        ? "历史作业"
        : ref.kind === "course_groups"
          ? "我的分组"
          : ref.kind === "notice"
          ? "课程公告"
          : ref.kind === "bbs" || ref.kind === "bbs_thread"
            ? "课程讨论区"
            : ref.kind === "classroom"
              ? "空教室查询"
              : ref.kind === "news"
                ? "校园新闻与公告"
                : ref.kind === "vault_box"
                  ? "暂存箱"
                  : "清华 GitLab";
  if (!entry) return loadingManifest(ref, kicker);
  if (entry.status === "error") return errorManifest(ref, kicker);

  if (ref.kind === "hist_course") return histCourseManifest(ref, entry);
  if (ref.kind === "hist_hw") return histHwManifest(ref, entry);
  if (ref.kind === "course_groups") return courseGroupsManifest(ref, entry, data);

  if (ref.kind === "notice") return noticeDetailManifest(ref, entry, data);
  if (ref.kind === "bbs") return bbsManifest(ref, entry, data, ui);
  if (ref.kind === "bbs_thread") return bbsThreadManifest(ref, entry, data);
  if (ref.kind === "classroom") return classroomDetailManifest(ref, entry, ui);
  if (ref.kind === "news") return newsDetailManifest(ref, entry);
  if (ref.kind === "gitlab_repo") return gitlabRepoManifest(ref, entry);
  if (ref.kind === "gitlab_tree") return gitlabSubtreeManifest(ref, entry);
  if (ref.kind === "gitlab_file") return gitlabFileManifest(ref, entry);
  if (ref.kind === "vault_box") return vaultBoxManifest(ref, entry);
  return null;
}

export { encodeCloudDirId };
