import type { DecisionOption, EntityRef } from "@pilotthu/brain";

/** 离线演示用的脱敏示例数据（全部虚构，不含真实学号/姓名/成绩）。 */

export interface CourseFileItem {
  id: string;
  title: string;
  fileType?: string;
  sub?: string;
  meta: string;
  ref?: EntityRef;
  uploadedAt?: number;
}

export interface CourseNoticeItem {
  id: string;
  title: string;
  sub?: string;
  meta: string;
  unread?: boolean;
  important?: boolean;
  ref?: EntityRef;
  contentHtml?: string;
  publisher?: string;
  publishTime?: string;
  publishedAt?: number;
}

export interface MockCourse {
  ref: EntityRef;
  courseNumber?: string;
  englishName?: string;
  teacher: string;
  credits: number;
  time: string;
  location: string;
  notices: number;
  files: number;
  unreadFiles?: number;
  pendingHomeworkFallback?: number;
  filesError?: boolean;
  homeworkError?: boolean;
  noticesError?: boolean;
  fileItems: CourseFileItem[];
  noticeItems?: CourseNoticeItem[];
  noticesLoaded?: boolean;
}

export interface MockHomework {
  ref: EntityRef;
  course: EntityRef;
  deadline: string;
  deadlineAt?: number;
  hoursLeft: number;
  submitted: boolean;
  graded: boolean;
  grade?: string;
  grader?: string;
  comment?: string;
  submitTime?: string;
  submitAt?: number;
  gradeTime?: string;
  gradeAt?: number;
  submittedContent?: string;
  content: string;
  detailLoaded?: boolean;
  detailError?: boolean;
  attachments: Array<{ id: string; name: string; size: string; role?: string; ref?: EntityRef }>;
  /** 真机数据：题面与附件的详情要按这个回学校取 */
  detailRef?: { courseId: string; homeworkId: string; baseId?: string };
}

export interface MockCloudChild {
  id: string;
  title: string;
  meta: string;
  ref: EntityRef;
  kind?: "dir" | "file";
  repoId?: string;
  dirPath?: string;
}

export interface MockCloudNode {
  ref: EntityRef;
  path: string[];
  children: MockCloudChild[];
  preview: { title: string; kind: string; meta: string; body: string };
  /** 仅当资料库名称与具体课程真正对应时才设置，绝不硬挂第一门课 */
  course?: EntityRef;
  repoId?: string;
  dirPath?: string;
  childrenLoaded?: boolean;
  isFile?: boolean;
}

export interface MockCloudRepo {
  id: string;
  name: string;
  ref: EntityRef;
  size?: number;
  mtime?: number;
  course?: EntityRef;
}

export interface MockCardTransaction {
  id: string;
  title: string;
  sub?: string;
  meta: string;
  amount: number;
}

export interface MockCard {
  ref: EntityRef;
  balance: number;
  loaded?: boolean;
  errorCode?: string;
  transactions: MockCardTransaction[];
  trend: number[];
}

export interface MockScheduleSlot {
  /** 0=周一 .. 6=周日 */
  day: number;
  /** 清华六大节（1 起） */
  start: number;
  span: number;
  title: string;
  courseNumber?: string;
  location?: string;
  time?: string;
  date?: string;
  kind?: "exam" | "agenda";
  ref?: EntityRef;
}

export interface ScheduleWeekView {
  weekStart?: string;
  rangeLabel: string;
  dates: string[];
  todayIndex: number;
  slots: MockScheduleSlot[];
}

export interface MockSchedule {
  ref: EntityRef;
  loading?: boolean;
  days: string[];
  slots: MockScheduleSlot[];
  weeks?: Record<string, ScheduleWeekView>;
  agenda: Array<{ id: string; title: string; sub?: string; meta: string; badge?: string; ref?: EntityRef }>;
  /** 下一节课（没有就写「今天没有课了」） */
  next?: string;
  nextClass?: { day?: string; time?: string; title: string; location?: string; courseNumber?: string };
}

export const COURSES: MockCourse[] = [
  {
    ref: { kind: "course", id: "c-ds", label: "数据结构" },
    teacher: "示例教师 A",
    credits: 4,
    time: "周一第2大节, 周三第2大节",
    location: "三教 2102",
    notices: 2,
    files: 3,
    unreadFiles: 1,
    fileItems: [
      { id: "ds-f1", title: "01 绪论.pdf", sub: "PDF, 2.1 MB", meta: "第 1 周", ref: { kind: "cloud_node", id: "cloud-ds-01", label: "01 绪论.pdf" } },
      { id: "ds-f2", title: "02 线性表.pdf", sub: "PDF, 3.4 MB", meta: "第 2 周", ref: { kind: "cloud_node", id: "cloud-ds-02", label: "02 线性表.pdf" } },
      { id: "ds-f3", title: "PA3 骨架代码.zip", sub: "ZIP, 412 KB", meta: "昨天", ref: { kind: "cloud_node", id: "cloud-ds-pa3", label: "PA3 骨架代码.zip" } },
    ],
    noticeItems: [
      {
        id: "ds-n1",
        title: "PA3 测试样例已更新",
        sub: "示例教师 A",
        meta: "昨天",
        unread: true,
        ref: { kind: "notice", id: "c-ds__ds-n1", label: "PA3 测试样例已更新" },
        contentHtml: "<p>已补充两组大规模区间重叠样例，请重新下载骨架代码验证最坏复杂度。</p>",
        publisher: "示例教师 A",
        publishTime: "2026-12-09 18:20",
      },
      {
        id: "ds-n2",
        title: "本周习题课教室调整说明",
        sub: "助教",
        meta: "3 天前",
        unread: true,
        ref: { kind: "notice", id: "c-ds__ds-n2", label: "本周习题课教室调整说明" },
        contentHtml: "<p>本周五晚习题课临时调整至六教 6A314，时间不变。</p>",
        publisher: "助教",
        publishTime: "2026-12-07 10:00",
      },
    ],
    noticesLoaded: true,
  },
  {
    ref: { kind: "course", id: "c-la", label: "线性代数" },
    teacher: "示例教师 B",
    credits: 3,
    time: "周二第1大节, 周四第1大节",
    location: "四教 1104",
    notices: 1,
    files: 2,
    unreadFiles: 1,
    fileItems: [
      { id: "la-f1", title: "第 5 章 特征值与特征向量.pdf", sub: "PDF, 1.8 MB", meta: "本周" },
      { id: "la-f2", title: "第五次习题参考提示.pdf", sub: "PDF, 240 KB", meta: "昨天" },
    ],
    noticeItems: [
      {
        id: "la-n1",
        title: "第五次作业提交截止时间提醒",
        sub: "示例教师 B",
        meta: "昨天",
        unread: true,
        ref: { kind: "notice", id: "c-la__la-n1", label: "第五次作业提交截止时间提醒" },
        contentHtml: "<p>请于周日 23:59 前上传清晰扫描版 PDF。</p>",
        publisher: "示例教师 B",
        publishTime: "2026-12-09 09:30",
      },
    ],
    noticesLoaded: true,
  },
];

export const HOMEWORKS: MockHomework[] = [
  {
    ref: { kind: "homework", id: "hw-pa3", label: "数据结构 PA3" },
    course: COURSES[0]!.ref,
    deadline: "2026-12-11 23:59",
    hoursLeft: 5.2,
    submitted: false,
    graded: false,
    detailLoaded: true,
    content:
      "<p>实现一个 <code>IntervalTree</code>，支持插入、删除与区间查询。</p><p>要求：单次查询最坏时间复杂度 O(log n + k)，并附上复杂度说明与测试用例。</p>",
    attachments: [
      { id: "att-1", name: "PA3 骨架代码.zip", size: "412 KB", ref: { kind: "cloud_node", id: "cloud-ds-pa3", label: "PA3 骨架代码.zip" } },
      { id: "att-2", name: "评分细则.pdf", size: "128 KB" },
    ],
  },
  {
    ref: { kind: "homework", id: "hw-la5", label: "线性代数 第五次作业" },
    course: COURSES[1]!.ref,
    deadline: "2026-12-13 23:59",
    hoursLeft: 52,
    submitted: false,
    graded: false,
    detailLoaded: true,
    content: "<p>第 5 章习题 1、3、7、12；需要写出完整推导过程。</p>",
    attachments: [],
  },
  {
    ref: { kind: "homework", id: "hw-ds2", label: "数据结构 第二次作业" },
    course: COURSES[0]!.ref,
    deadline: "2026-12-04 23:59",
    hoursLeft: -140,
    submitted: true,
    graded: true,
    grade: "92",
    grader: "示例教师 A",
    submitTime: "12月4日 21:14",
    gradeTime: "12月6日 15:40",
    submitAt: Date.parse("2026-12-04T21:14:00+08:00"),
    gradeAt: Date.parse("2026-12-06T15:40:00+08:00"),
    comment: "复杂度分析清楚，边界情况处理得当；建议补充空区间用例。",
    detailLoaded: true,
    content: "<p>实现单链表反转与环检测。</p>",
    attachments: [],
  },
];

export const CLOUD: MockCloudNode = {
  ref: { kind: "cloud_node", id: "cloud-ds", label: "数据结构资料" },
  path: ["清华云盘", "数据结构资料"],
  course: COURSES[0]!.ref,
  childrenLoaded: true,
  children: [
    { id: "n-1", title: "01 绪论.pdf", meta: "2.1 MB", kind: "file", ref: { kind: "cloud_node", id: "cloud-ds-01", label: "01 绪论.pdf" } },
    { id: "n-2", title: "02 线性表.pdf", meta: "3.4 MB", kind: "file", ref: { kind: "cloud_node", id: "cloud-ds-02", label: "02 线性表.pdf" } },
    { id: "n-3", title: "PA3 骨架代码.zip", meta: "412 KB", kind: "file", ref: { kind: "cloud_node", id: "cloud-ds-pa3", label: "PA3 骨架代码.zip" } },
    { id: "n-4", title: "习题课 03 讲义.md", meta: "18 KB", kind: "file", ref: { kind: "cloud_node", id: "cloud-ds-03", label: "习题课 03 讲义.md" } },
  ],
  preview: {
    title: "02 线性表.pdf",
    kind: "pdf",
    meta: "3.4 MB, 42 页",
    body: "第 2 章 线性表\n\n2.1 顺序表\n2.2 链表\n2.3 静态链表\n2.4 广义表\n\n（离线演示：这里显示的是脱敏占位正文）",
  },
};

export const CARD: MockCard = {
  ref: { kind: "card", id: "card-main", label: "校园卡" },
  balance: 23.5,
  transactions: [
    { id: "t-1", title: "观畴园食堂", sub: "二层自选", meta: "今天 12:31", amount: -14.5 },
    { id: "t-2", title: "图书馆咖啡", sub: "北馆一层", meta: "今天 09:12", amount: -9.0 },
    { id: "t-3", title: "圈存充值", sub: "银行卡转入", meta: "昨天 18:02", amount: 100 },
    { id: "t-4", title: "紫荆食堂", sub: "一层风味", meta: "昨天 12:05", amount: -18.0 },
  ],
  trend: [120, 96, 88, 131, 74, 52, 40, 23.5],
};

const DEMO_SLOTS: MockScheduleSlot[] = [
  { day: 0, start: 2, span: 1, title: "数据结构", location: "三教 2102", time: "09:50 - 11:25", ref: COURSES[0]!.ref },
  { day: 1, start: 1, span: 1, title: "线性代数", location: "四教 1104", time: "08:00 - 09:35", ref: COURSES[1]!.ref },
  { day: 2, start: 2, span: 1, title: "数据结构", location: "三教 2102", time: "09:50 - 11:25", ref: COURSES[0]!.ref },
  { day: 3, start: 1, span: 1, title: "线性代数", location: "四教 1104", time: "08:00 - 09:35", ref: COURSES[1]!.ref },
];

export const SCHEDULE: MockSchedule = {
  ref: { kind: "schedule", id: "today", label: "课表" },
  days: ["一", "二", "三", "四", "五", "六", "日"],
  slots: DEMO_SLOTS,
  weeks: {
    "0": {
      rangeLabel: "12月7日 至 12月13日",
      dates: ["7", "8", "9", "10", "11", "12", "13"],
      todayIndex: 3,
      slots: DEMO_SLOTS,
    },
  },
  agenda: [
    { id: "a-2", title: "数据结构", sub: "三教 2102", meta: "09:50", badge: "课程", ref: COURSES[0]!.ref },
    { id: "a-1", title: "数据结构 PA3", sub: "数据结构", meta: "明天 23:59", badge: "截止", ref: HOMEWORKS[0]!.ref },
    { id: "a-3", title: "线性代数 第五次作业", sub: "线性代数", meta: "周日 23:59", badge: "截止", ref: HOMEWORKS[1]!.ref },
  ],
  next: "09:50, 三教 2102",
  nextClass: { time: "09:50", title: "数据结构", location: "三教 2102" },
};

/** 能力（动作）索引：与实体和 PilotTHU 域入口一起进统一排名。 */
export const CAPABILITIES: DecisionOption[] = [
  { id: "cap-submit", label: "交作业", description: "打开最近要交的作业", keywords: ["提交", "上传", "作业"], pinyin: "jzy", prior: 0.55 },
  { id: "cap-card", label: "充值校园卡", description: "余额、收支统计与流水", keywords: ["饭卡", "余额", "圈存", "流水"], pinyin: "czxyk", prior: 0.4 },
  { id: "cap-cloud", label: "看云盘", description: "清华云盘资料库与目录", keywords: ["资料", "课件", "文件", "网盘"], pinyin: "kyp", prior: 0.45 },
  { id: "cap-next", label: "查课表", description: "本周六大节课表与议程", keywords: ["下节课", "课表", "日程", "教室"], pinyin: "ckb", prior: 0.5 },
];

/** 搜索和推荐可用的校园功能入口。 */
export const INTENT_SEEDS: DecisionOption[] = [
  { id: "cap-submit", label: "交作业", prior: 0.52 },
  { id: "cap-next", label: "查课表", prior: 0.46 },
  { id: "cap-cloud", label: "看云盘", prior: 0.42 },
  { id: "cap-card", label: "充值校园卡", prior: 0.36 },
  { id: "hub:all", label: "全部功能", prior: 0.32 },
];
