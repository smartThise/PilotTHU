import type { DecisionOption, EntityRef } from "@pilotthu/brain";
import { HUB_CATALOG } from "./domains.ts";
import { formatCampusLocation, formatSemesterLabel, getUiLocale, ui } from "../packages/pilot-gui/src/i18n.ts";
import { findCourseRef } from "./campusAgenda.ts";
import {
  CARD,
  CLOUD,
  COURSES,
  HOMEWORKS,
  SCHEDULE,
  type MockCard,
  type MockCloudNode,
  type MockCloudRepo,
  type MockCourse,
  type MockHomework,
  type MockSchedule,
} from "./mockData.ts";

/**
 * PilotTHU 的数据源形状：离线演示与真机数据都实现这一份。
 * 清单 / 指针 / 排名只认它，不再直接 import Mock 常量。
 */
export interface PilotData {
  source: "mock" | "real";
  hasCredentials?: boolean;
  semesterId?: string | null;
  courses: MockCourse[];
  homeworks: MockHomework[];
  cloud: MockCloudNode;
  /** 真机模式下全部非 App 自用的清华云盘资料库（可供搜索与按需列目录） */
  cloudRepos?: MockCloudRepo[];
  card: MockCard;
  schedule: MockSchedule;
  /** 学业会话是否可用（学期与课程都取到了）。 */
  sessionOk: boolean;
  /** 清华云盘是否已授权并取到资料库 */
  cloudConnected: boolean;
  /** 真机账号显示名（取不到就为 null） */
  account: string | null;
  /** 真机模式下没取到的部分（只读提示，不阻塞壳层） */
  missing: string[];
  /** 网络学堂本次刷新失败，正沿用进程内上次成功拉取的快照 */
  staleLearn?: boolean;
  fetchedAt: number | null;
}

export const MOCK_DATA: PilotData = {
  source: "mock",
  semesterId: "2026-2027-1",
  courses: COURSES,
  homeworks: HOMEWORKS,
  cloud: CLOUD,
  cloudRepos: [],
  card: CARD,
  schedule: SCHEDULE,
  sessionOk: true,
  cloudConnected: false,
  account: null,
  missing: [],
  fetchedAt: null,
};

export function scheduleNextLabel(data: PilotData): string {
  const next = data.schedule.nextClass;
  if (!next || getUiLocale() !== "en-US") {
    return ui(data.schedule.loading ? "正在读取校园日程…" : data.schedule.next ?? "今天没有课了");
  }
  const courseId = findCourseRef(data, next.title, next.courseNumber)?.id;
  const name = data.courses.find(course => course.ref.id === courseId)?.englishName || next.title;
  const time = [next.day && ui(next.day), next.time].filter(Boolean).join(" ");
  return [time, name, next.location && formatCampusLocation(next.location)].filter(Boolean).join(", ");
}

export function cardBalanceLabel(card: MockCard): string {
  return card.loaded === false ? ui(card.errorCode === "CARD_SESSION_REQUIRED" ? "校园卡尚未连接" :
    card.errorCode ? "暂时无法读取余额" : "余额待读取") : ui("余额 {amount} 元", { amount: card.balance.toFixed(2) });
}

/** 全部实体引用（解析选项用） */
export function allRefs(d: PilotData): EntityRef[] {
  const seen = new Set<string>();
  const out: EntityRef[] = [];
  const push = (r: EntityRef) => {
    const k = `${r.kind}:${r.id}`;
    if (seen.has(k)) return;
    seen.add(k);
    out.push(r);
  };
  for (const h of d.homeworks) push(h.ref);
  for (const c of d.courses) {
    push(c.ref);
    for (const item of c.fileItems) if (item.ref) push(item.ref);
    for (const item of c.noticeItems ?? []) if (item.ref) push(item.ref);
  }
  push(d.cloud.ref);
  for (const repo of d.cloudRepos ?? []) push(repo.ref);
  push(d.card.ref);
  push(d.schedule.ref);
  for (const hub of HUB_CATALOG) push(hub.ref);
  return out;
}

/** 指针目录：仅收真正适合从正文中被自动识别的实体（不把 hub 目录词强行塞进正文虚线） */
export function pointerCatalog(d: PilotData): EntityRef[] {
  const seen = new Set<string>();
  const out: EntityRef[] = [];
  const push = (r: EntityRef) => {
    const k = `${r.kind}:${r.id}`;
    if (seen.has(k)) return;
    seen.add(k);
    out.push(r);
  };
  for (const h of d.homeworks) push(h.ref);
  for (const c of d.courses) push(c.ref);
  push(d.cloud.ref);
  for (const repo of d.cloudRepos ?? []) push(repo.ref);
  for (const child of d.cloud.children) push(child.ref);
  push(d.card.ref);
  push(d.schedule.ref);
  return out;
}

/** 解析实体所属的真实课程 ID；不属于任何单一课程时返回 undefined */
export function resolveCourseId(d: PilotData, ref: EntityRef): string | undefined {
  if (ref.kind === "course" || ref.kind === "bbs") return ref.id;
  if (ref.kind === "homework") return d.homeworks.find((h) => h.ref.id === ref.id)?.course.id;
  if (["notice", "learn_file", "hist_hw", "bbs_thread"].includes(ref.kind)) {
    const idx = ref.id.indexOf("__");
    return idx > 0 ? ref.id.slice(0, idx) : undefined;
  }
  if (ref.kind === "cloud_node") {
    if (
      ref.id === d.cloud.ref.id ||
      d.cloud.children.some((c) => c.ref.id === ref.id) ||
      (d.cloud.repoId && (ref.id.startsWith(`cdir:${d.cloud.repoId}:`) || ref.id.startsWith(`cfile:${d.cloud.repoId}:`)))
    ) {
      return d.cloud.course?.id;
    }
    const repo = (d.cloudRepos ?? []).find(
      (r) => r.ref.id === ref.id || ref.id.startsWith(`cdir:${r.id}:`) || ref.id.startsWith(`cfile:${r.id}:`),
    );
    return repo?.course?.id;
  }
  return undefined;
}

/** 仅当分数是纯数字时才带「分」字，等级码（如 A+、已阅）不拼接「分」 */
export function gradeUnit(grade: string | undefined): string {
  return grade && /^-?\d+(?:\.\d+)?$/.test(grade.trim()) ? "分" : "";
}

export function formatGradeText(grade: string | undefined): string {
  if (!grade) return "";
  const unit = gradeUnit(grade);
  return unit ? ui("{grade} 分", { grade }) : ui(grade);
}

/** 作业排序：没过期且待交的排最前（越近越靠前）；已过期的居中（最近错过的靠前）；已提交的最后。 */
export function sortHomeworks(list: MockHomework[]): MockHomework[] {
  const rank = (h: MockHomework) => (h.submitted ? 2 : h.hoursLeft < 0 ? 1 : 0);
  return [...list].sort((a, b) => {
    const ra = rank(a);
    const rb = rank(b);
    if (ra !== rb) return ra - rb;
    return ra === 0 ? a.hoursLeft - b.hoursLeft : b.hoursLeft - a.hoursLeft;
  });
}

export function capTargets(d: PilotData): Record<string, EntityRef | null> {
  const pending = sortHomeworks(d.homeworks.filter((h) => !h.submitted));
  return {
    "cap-submit": pending[0]?.ref ?? { kind: "hub", id: "homeworks", label: "作业总览" },
    "cap-card": d.card.ref,
    "cap-cloud": { kind: "hub", id: "cloud_repos", label: "清华云盘" },
    "cap-next": d.schedule.ref,
  };
}

const WEEKDAYS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

/** "2026-12-11 23:59" → "明天 23:59" / "周三 23:59" / "12-31 23:59" */
export function dayLabel(deadline: string): string {
  const [date, time] = deadline.split(" ");
  if (!date) return deadline;
  const d = new Date(`${date}T00:00:00`);
  if (Number.isNaN(d.getTime())) return deadline;
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const diff = Math.round((d.getTime() - today.getTime()) / 86_400_000);
  if (diff === 0) return `${ui("今天")} ${time ?? ""}`.trim();
  if (diff === 1) return `${ui("明天")} ${time ?? ""}`.trim();
  if (diff > 1 && diff < 7) return `${ui(WEEKDAYS[d.getDay()]!)} ${time ?? ""}`.trim();
  return `${date.slice(5)} ${time ?? ""}`.trim();
}

export function homeworkHint(h: MockHomework): string {
  if (h.graded) return h.grade ? ui("已批改 {grade}", { grade: formatGradeText(h.grade) }) : ui("已批改");
  if (h.submitted) return ui("已提交");
  if (!Number.isFinite(h.hoursLeft)) return ui("无明确截止时间");
  if (h.hoursLeft < 0) return ui("已过截止");
  if (h.hoursLeft < 24) return ui("还剩 {count} 小时", { count: Math.max(1, Math.round(h.hoursLeft)) });
  return ui("{time} 截止", { time: dayLabel(h.deadline) });
}

export function entityOptions(d: PilotData): DecisionOption[] {
  const extraRepos = (d.cloudRepos ?? []).filter((r) => r.ref.id !== d.cloud.ref.id);
  const upcomingCount = d.homeworks.filter((h) => !h.submitted && h.hoursLeft >= 0).length;
  return [
    ...HUB_CATALOG.map((hub) => ({
      id: `hub:${hub.id}`,
      label: hub.label,
      sublabel:
        hub.id === "homeworks"
          ? `${upcomingCount} 个待交, 共 ${d.homeworks.length} 份`
          : hub.id === "courses"
            ? `${d.courses.length} 门课`
            : hub.id === "cloud_repos"
              ? d.cloudConnected
                ? `${(d.cloudRepos ?? []).length} 个资料库`
                : d.source === "mock"
                  ? "示例资料库"
                  : "未连接"
              : hub.sublabel,
      description: hub.description,
      keywords: hub.keywords,
      pinyin: hub.pinyin,
      prior: hub.prior,
    })),
    ...d.homeworks.map((h) => ({
      id: `homework:${h.ref.id}`,
      label: h.ref.label,
      sublabel: homeworkHint(h),
      keywords: ["作业", h.course.label],
      prior: h.submitted ? 0.28 : h.hoursLeft < 0 ? 0.38 : 0.55,
    })),
    ...d.courses.map((c) => ({
      id: `course:${c.ref.id}`,
      label: c.ref.label,
      sublabel: c.teacher,
      keywords: ["课程", "课件", "公告", "讨论区", ...(c.englishName ? [c.englishName] : [])],
      prior: 0.42,
    })),
    ...(d.source === "mock"
      ? [
          {
            id: `cloud_node:${d.cloud.ref.id}`,
            label: d.cloud.ref.label,
            sublabel: d.cloud.children.length > 0 ? `${d.cloud.children.length} 个条目` : "清华云盘",
            keywords: ["资料库"],
            prior: 0.24,
          },
        ]
      : [
          {
            id: `cloud_node:${d.cloud.ref.id}`,
            label: d.cloud.ref.label,
            sublabel: d.cloud.course ? d.cloud.course.label : "资料库",
            keywords: d.cloud.course ? [d.cloud.course.label] : [],
            prior: 0.22,
          },
        ]),
    ...extraRepos.map((r) => ({
      id: `cloud_node:${r.ref.id}`,
      label: r.name,
      sublabel: r.course ? r.course.label : "资料库",
      keywords: r.course ? [r.course.label] : [],
      prior: 0.22,
    })),
    {
      id: `card:${d.card.ref.id}`,
      label: d.card.ref.label,
      sublabel: cardBalanceLabel(d.card),
      keywords: ["余额", "饭卡", "消费", "流水", "一卡通"],
      pinyin: "xyk",
      prior: 0.38,
    },
    {
      id: `schedule:${d.schedule.ref.id}`,
      label: d.schedule.ref.label,
      sublabel: d.schedule.next ?? "今天没有课了",
      keywords: ["课表", "日程", "教室", "下节课"],
      pinyin: "kb",
      prior: 0.44,
    },
  ];
}

export function entityBreadcrumb(d: PilotData, ref: EntityRef): string | undefined {
  if (ref.kind === "hub") {
    if (ref.id === "all") return undefined;
    const hub = HUB_CATALOG.find(entry => entry.id === ref.id);
    const trail = hub?.path.split("›").map(part => part.trim()).filter(Boolean) ?? [];
    return trail.slice(0, -1).map(part => ui(part)).join(" / ") || (hub && ui(hub.group));
  }
  if (["homework", "notice", "learn_file", "hist_hw", "bbs", "bbs_thread", "course_groups"].includes(ref.kind)) {
    const courseId = resolveCourseId(d, ref) ?? (ref.kind === "course_groups" ? ref.id : undefined);
    const course = d.courses.find(c => c.ref.id === courseId);
    const name = (getUiLocale() === "en-US" && course?.englishName) || course?.ref.label ||
      (typeof ref.meta?.courseLabel === "string" ? ref.meta.courseLabel : "");
    return [ui("网络学堂"), name].filter(Boolean).join(" / ");
  }
  if (ref.kind === "course") return `${ui("网络学堂")} / ${ui("课程")}`;
  if (ref.kind === "hist_course") {
    const term = typeof ref.meta?.semester === "string" ? formatSemesterLabel(ref.meta.semester) : ui("历史课程");
    return `${ui("网络学堂")} / ${term}`;
  }
  if (ref.kind === "cloud_node") {
    if (ref.id === "learn-files") return ui("网络学堂");
    if (ref.label === "清华云盘") return undefined;
    const repo = d.cloudRepos?.find(r => ref.id.startsWith(`cfile:${r.id}:`) || ref.id.startsWith(`cdir:${r.id}:`));
    return [ui("清华云盘"), repo?.name].filter(Boolean).join(" / ");
  }
  if (ref.kind === "card") return ui("校园生活");
  if (ref.kind === "schedule") return ui("教务");
  if (ref.kind === "news") return ui("校园新闻与公告");
  if (ref.kind.startsWith("gitlab_")) return ui("清华 GitLab");
  return undefined;
}

export function optionPath(d: PilotData, id: string): string | undefined {
  const ref = resolveOption(d, id);
  return ref ? entityBreadcrumb(d, ref) : undefined;
}

export function resolveOption(d: PilotData, id: string): EntityRef | null {
  if (id.startsWith("cap-")) return capTargets(d)[id] ?? null;
  const idx = id.indexOf(":");
  if (idx < 0) return null;
  const kind = id.slice(0, idx);
  const eid = id.slice(idx + 1);
  return (
    allRefs(d).find((r) => r.kind === kind && r.id === eid) ??
    pointerCatalog(d).find((r) => r.kind === kind && r.id === eid) ??
    null
  );
}
