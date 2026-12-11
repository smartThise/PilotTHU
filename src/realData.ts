import { pilotFetch } from "./diagnostics.ts";
import type { EntityRef } from "@pilotthu/brain";
import { useCallback, useEffect, useRef, useState } from "react";
import { cleanCopy } from "./domains.ts";
import { encodeCloudDirId, encodeCloudFileId, guessKind, joinCloudPath, normalizeCloudPath } from "./manifests.ts";
import type {
  CourseNoticeItem,
  MockCard,
  MockCloudChild,
  MockCloudNode,
  MockCloudRepo,
  MockCourse,
  MockHomework,
  MockSchedule,
  MockScheduleSlot,
  ScheduleWeekView,
} from "./mockData.ts";
import { MOCK_DATA, sortHomeworks, type PilotData } from "./pilotData.ts";
import { campusDeadlineTimestamp, CAMPUS_PERIODS, clockMinutes as minutesOf, timetablePeriods } from "./scheduleTime.ts";
import { campusDate, campusWeek, registrarCourseNumber, shiftCampusDate } from "./campusAgenda.ts";

/**
 * 真机数据适配：dev server 侧的 realBridge 用本机 CLI 取数，这里把原始返回映射成
 * PilotTHU 的实体模型（与离线演示同一份形状）。严格只读。
 */

interface RawHomework {
  id?: string;
  baseId?: string;
  courseId?: string;
  title?: string;
  content?: string;
  deadline?: string;
  submitted?: boolean;
  graded?: boolean;
  grade?: string | number;
  graderName?: string;
  gradeContent?: string;
  submitTime?: string;
  gradeTime?: string;
}
interface RawCourse {
  id?: string;
  name?: string;
  englishName?: string;
  courseNumber?: string;
  teacherName?: string;
  timeAndLocation?: string[];
  summary?: { unreadNotices?: number; unreadFiles?: number; pendingHomework?: number };
}
interface RawFile {
  id?: string;
  courseId?: string;
  title?: string;
  fileType?: string;
  size?: string;
  uploadTime?: string;
}
interface RawNotification {
  id?: string;
  title?: string;
  publisher?: string;
  publishTime?: string;
  hasRead?: boolean;
  important?: boolean;
  content?: string;
}
interface RawSchedule {
  courseName?: string;
  category?: string;
  date?: string;
  dayOfWeek?: number;
  startSection?: number;
  endSection?: number;
  location?: string;
  startTime?: string;
  endTime?: string;
  raw?: Record<string, unknown>;
}
interface RawCard {
  balance?: number;
}
interface RawTx {
  id?: string;
  summary?: string;
  name?: string;
  txName?: string;
  timestamp?: string | number;
  amount?: number;
  balance?: number;
}
interface RawRepo {
  id?: string;
  name?: string;
  size?: number;
  mtime?: number;
}
interface RawEntry {
  name?: string;
  path?: string;
  kind?: string;
  type?: string;
  size?: number;
  mtime?: number;
}
interface RawDetail {
  descriptionHtml?: string;
  description?: string;
  content?: string;
  submittedContent?: string;
  attachmentsComplete?: boolean;
  descriptionComplete?: boolean;
  attachments?: Array<{ resourceId?: string; id?: string; title?: string; filename?: string; name?: string; size?: string; attachmentRole?: string; role?: string }>;
}
interface RawSession {
  state?: string;
  account?: string | null;
  authenticated?: boolean;
  warnings?: string[];
}
interface RawSnapshot {
  ok: boolean;
  hasCredentials?: boolean;
  stage?: string;
  code?: string;
  message?: string;
  semester?: { id?: string } | null;
  session?: RawSession | string;
  fetchedAt?: number;
  errors?: Record<string, string>;
  staleLearn?: boolean;
  user?: { name?: string; studentId?: string } | null;
  courses?: RawCourse[];
  homework?: Record<string, RawHomework[]>;
  files?: Record<string, RawFile[]>;
  details?: Record<string, RawDetail>;
  card?: RawCard | null;
  transactions?: RawTx[];
  schedule?: RawSchedule[];
  cloud?: { status?: { configured?: boolean }; repos?: RawRepo[]; listedRepoId?: string | null; entries?: RawEntry[] };
}

const BRIDGE = "/__pilot/real";

async function getJson<T>(path: string, signal?: AbortSignal): Promise<T> {
  const res = await pilotFetch(`${BRIDGE}${path}`, { headers: { Accept: "application/json" }, signal });
  if (!res.ok) throw new Error(`BRIDGE_HTTP_${res.status}`);
  return (await res.json()) as T;
}

export interface BridgeCallResult<T> {
  ok: boolean;
  value?: T;
  message?: string;
}

export async function callBridgeResult<T>(method: string, args: unknown[] = [], confirm = false): Promise<BridgeCallResult<T>> {
  try {
    const res = await pilotFetch(`${BRIDGE}/call`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ method, args, ...(confirm ? { confirm: true } : {}) }),
    }, method);
    const payload = (await res.json()) as { ok?: boolean; value?: T; message?: string };
    return res.ok && payload.ok ? { ok: true, value: payload.value } : { ok: false, message: payload.message };
  } catch {
    return { ok: false };
  }
}

export async function callBridge<T>(method: string, args: unknown[] = []): Promise<T | null> {
  const r = await callBridgeResult<T>(method, args);
  return r.ok ? (r.value ?? null) : null;
}

export function rowsOf<T>(value: unknown): T[] {
  if (Array.isArray(value)) return value as T[];
  if (value && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    for (const key of ["rows", "items", "list", "threads", "data"]) {
      if (Array.isArray(obj[key])) return obj[key] as T[];
    }
  }
  return [];
}

/** 分数显示：与 OneTHU 桌面端 learn/shared.tsx 同源（负数为网络学堂等级码） */
const GRADE_LABELS: Record<string, string> = {
  "-100": "已阅",
  "-99": "A+",
  "-98": "A",
  "-92": "A-",
  "-87": "B+",
  "-85": "良好",
  "-82": "B",
  "-78": "B-",
  "-74": "C+",
  "-71": "C",
  "-68": "C-",
  "-67": "G",
  "-66": "D+",
  "-64": "D",
  "-65": "免修",
  "-63": "通过",
  "-62": "EX",
  "-61": "免课",
  "-60": "通过",
  "-59": "不通过",
  "-55": "W",
  "-51": "I",
  "-50": "不完整",
  "-31": "NA",
  "-30": "F",
};

export function formatLearnGrade(grade: string | number | undefined): string | undefined {
  if (grade === undefined || grade === null || grade === "") return undefined;
  const n = Number(grade);
  if (Number.isNaN(n)) {
    const s = String(grade).trim();
    return s || undefined;
  }
  if (n >= 0) return String(n);
  return GRADE_LABELS[String(n)];
}

const ATTACHMENT_ROLE_LABEL: Record<string, string> = {
  answer: "答案",
  submission: "我的提交",
  grade: "批改附件",
};

export interface HomeworkDetailPatch {
  loaded: true;
  incomplete: boolean;
  content: string;
  submittedContent?: string;
  attachments: MockHomework["attachments"];
}

function extractHomeworkDetail(detail: RawDetail): HomeworkDetailPatch {
  const html = (detail.descriptionHtml ?? detail.description ?? detail.content ?? "").trim();
  const submittedContent = typeof detail.submittedContent === "string" && detail.submittedContent.trim() ? detail.submittedContent.trim() : undefined;
  const attachments = (detail.attachments ?? [])
    .filter((a) => a?.title || a?.filename || a?.name)
    .map((a, i) => {
      const role = a.attachmentRole ?? a.role ?? "";
      const roleTag = ATTACHMENT_ROLE_LABEL[role] ?? "";
      const size = [roleTag, a.size ?? ""].filter(Boolean).join(", ");
      return { id: String(a.resourceId ?? a.id ?? `att-${i}`), name: cleanCopy(String(a.filename ?? a.title ?? a.name)), size, ...(role ? { role } : {}) };
    });
  const incomplete = detail.attachmentsComplete === false || detail.descriptionComplete === false;
  return { loaded: true, incomplete, content: html, ...(submittedContent ? { submittedContent } : {}), attachments };
}

export async function fetchHomeworkDetail(ref: { courseId: string; homeworkId: string; baseId?: string }): Promise<HomeworkDetailPatch> {
  const args = [ref.courseId, ref.homeworkId, ...(ref.baseId ? [ref.baseId] : [])];
  const raw = await callBridge<RawDetail>("learn.homeworkDetail", args);
  if (!raw) throw new Error("LEARN_HOMEWORK_DETAIL_UNAVAILABLE");
  return extractHomeworkDetail(raw);
}

export async function fetchCourseNotices(courseId: string): Promise<CourseNoticeItem[]> {
  const result = await callBridgeResult<unknown>("learn.notifications", [courseId]);
  if (!result.ok) throw new Error("LEARN_NOTICES_UNAVAILABLE");
  const rows = rowsOf<RawNotification>(result.value).sort((a, b) => (tsOf(b.publishTime) ?? 0) - (tsOf(a.publishTime) ?? 0));
  return rows.map((n, i) => {
    const nid = String(n.id ?? `notice-${i}`);
    const title = cleanCopy(String(n.title ?? "未命名公告").trim());
    return {
      id: nid,
      title,
      sub: cleanCopy(n.publisher?.trim() ?? ""),
      meta: fmtWhen(n.publishTime),
      unread: typeof n.hasRead === "boolean" ? !n.hasRead : undefined,
      important: n.important === true,
      publisher: n.publisher?.trim(),
      publishTime: n.publishTime,
      publishedAt: tsOf(n.publishTime) ?? 0,
      contentHtml: n.content,
      ...(n.id ? { ref: { kind: "notice", id: `${courseId}__${nid}`, label: title } } : {}),
    };
  });
}

function mapCloudEntries(repoId: string, baseDir: string, entries: RawEntry[]): MockCloudChild[] {
  const normDir = normalizeCloudPath(baseDir);
  const sorted = [...entries].sort((a, b) => {
    const da = (a.kind ?? a.type) === "dir" ? 0 : 1;
    const db = (b.kind ?? b.type) === "dir" ? 0 : 1;
    if (da !== db) return da - db;
    return String(a.name ?? "").localeCompare(String(b.name ?? ""), "zh-Hans-CN");
  });
  return sorted.map((e, i) => {
    const rawTitle = String(e.name ?? e.path?.split("/").filter(Boolean).pop() ?? `文件 ${i + 1}`);
    const title = cleanCopy(rawTitle);
    const isDir = (e.kind ?? e.type) === "dir";
    const fullPath = joinCloudPath(normDir, e.path, rawTitle);
    const id = isDir ? encodeCloudDirId(repoId, fullPath) : encodeCloudFileId(repoId, fullPath);
    return {
      id,
      title,
      meta: isDir ? "文件夹" : [fmtSize(e.size), fmtWhen(e.mtime)].filter(Boolean).join(", "),
      kind: isDir ? "dir" : "file",
      repoId,
      dirPath: fullPath,
      ref: { kind: "cloud_node", id, label: title },
    };
  });
}

export async function fetchCloudDir(repoId: string, dirPath: string): Promise<MockCloudChild[]> {
  const normDir = normalizeCloudPath(dirPath);
  const raw = await callBridge<unknown>("cloud.list", [repoId, normDir]);
  return mapCloudEntries(repoId, normDir, rowsOf<RawEntry>(raw));
}

export interface RealStatus {
  state: string;
  account: string | null;
}

export async function fetchRealStatus(signal?: AbortSignal): Promise<RealStatus> {
  const raw = await getJson<{ ok: boolean; session?: RawSession | string; code?: string }>("/status", signal);
  if (!raw.ok || raw.session === undefined || raw.session === null) throw new Error(raw.code ?? "BRIDGE_UNAVAILABLE");
  const s = raw.session;
  if (typeof s === "string") return { state: s, account: null };
  return { state: s.state ?? (s.authenticated === true ? "ready" : "logged-out"), account: s.account ?? null };
}

function pad(n: number): string {
  return String(n).padStart(2, "0");
}



export function parseTime(v: unknown): number | null {
  if (typeof v !== "string" || !v.trim()) return null;
  const t = Date.parse(v.trim().replace(/\//g, "-").replace(" ", "T"));
  return Number.isNaN(t) ? null : t;
}

const CAMPUS_DEADLINE_FORMAT = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});

export function fmtSize(bytes: number | undefined): string {
  if (!bytes || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

export function tsOf(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? (v > 1e12 ? v : v * 1000) : null;
  return parseTime(v);
}

export function fmtWhen(v: unknown): string {
  const t = tsOf(v);
  if (t === null) return "";
  const d = new Date(t);
  const now = new Date();
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  if (d.toDateString() === now.toDateString()) return `今天 ${hm}`;
  if (d.toDateString() === yesterday.toDateString()) return `昨天 ${hm}`;
  if (d.getFullYear() !== now.getFullYear()) return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  return `${d.getMonth() + 1}月${d.getDate()}日 ${hm}`;
}

function mapCourses(raw: RawSnapshot): MockCourse[] {
  return (raw.courses ?? [])
    .filter((c) => c?.id && c.name)
    .map((c) => {
      const id = String(c.id);
      const rawFiles = [...(raw.files?.[id] ?? [])].sort((a, b) => (tsOf(b.uploadTime) ?? 0) - (tsOf(a.uploadTime) ?? 0));
      const fileItems = rawFiles.map((f, i) => {
        const fid = String(f.id ?? `${id}-file-${i}`);
        const baseTitle = cleanCopy(String(f.title ?? `文件 ${i + 1}`).trim());
        const ft = (f.fileType ?? "").trim().replace(/^\./, "").toLowerCase();
        const labelWithExt = ft && !baseTitle.toLowerCase().endsWith(`.${ft}`) ? `${baseTitle}.${ft}` : baseTitle;
        return {
          id: fid,
          title: baseTitle,
          fileType: ft || undefined,
          sub: [ft ? ft.toUpperCase() : "", String(f.size ?? "").trim()].filter(Boolean).join(", "),
          meta: fmtWhen(f.uploadTime),
          uploadedAt: tsOf(f.uploadTime) ?? 0,
          ...(f.id ? { ref: { kind: "learn_file", id: `${id}__${fid}`, label: labelWithExt } } : {}),
        };
      });
      return {
        ref: { kind: "course", id, label: cleanCopy(String(c.name).trim()) },
        ...(typeof c.courseNumber === "string" && c.courseNumber.trim() ? { courseNumber: c.courseNumber.trim() } : {}),
        ...(typeof c.englishName === "string" && c.englishName.trim() ? { englishName: cleanCopy(c.englishName.trim()) } : {}),
        teacher: cleanCopy(c.teacherName?.trim() || "—"),
        credits: 0,
        time: cleanCopy((c.timeAndLocation ?? []).filter(Boolean).join(", ") || "时间待查"),
        location: "",
        notices: Number(c.summary?.unreadNotices) || 0,
        files: rawFiles.length,
        unreadFiles: Number(c.summary?.unreadFiles) || 0,
        filesError: Boolean(raw.errors?.[`files:${id}`]),
        homeworkError: Boolean(raw.errors?.[`homework:${id}`]),
        ...(raw.errors?.[`homework:${id}`] && c.summary?.pendingHomework !== undefined
          ? { pendingHomeworkFallback: Number(c.summary.pendingHomework) || 0 }
          : {}),
        fileItems,
        noticesLoaded: false,
      };
    });
}

function mapHomeworks(raw: RawSnapshot, courses: MockCourse[]): MockHomework[] {
  const byId = new Map(courses.map((c) => [c.ref.id, c]));
  const out: MockHomework[] = [];
  for (const [courseId, rows] of Object.entries(raw.homework ?? {})) {
    const course = byId.get(courseId);
    if (!course) continue;
    for (const row of rows) {
      if (!row?.id || !row.title) continue;
      const detail = raw.details?.[`${courseId}:${row.id}`];
      const extracted = detail ? extractHomeworkDetail(detail) : null;
      const html = (extracted?.content || row.content || "").trim();
      const grade = formatLearnGrade(row.grade);
      const deadlineAt = campusDeadlineTimestamp(row.deadline);
      const submitAt = campusDeadlineTimestamp(row.submitTime);
      const gradeAt = campusDeadlineTimestamp(row.gradeTime);
      const submitTime = row.submitTime ? fmtWhen(row.submitTime) : undefined;
      const gradeTime = row.gradeTime ? fmtWhen(row.gradeTime) : undefined;
      out.push({
        ref: { kind: "homework", id: `${courseId}__${row.id}`, label: cleanCopy(row.title.trim()) },
        course: course.ref,
        deadline: deadlineAt === null ? (typeof row.deadline === "string" && row.deadline.trim()) || "—" : CAMPUS_DEADLINE_FORMAT.format(deadlineAt),
        ...(deadlineAt === null ? {} : { deadlineAt }),
        hoursLeft: deadlineAt === null ? Number.NaN : (deadlineAt - Date.now()) / 3_600_000,
        submitted: row.submitted === true,
        graded: row.graded === true,
        ...(grade ? { grade } : {}),
        ...(row.graderName ? { grader: cleanCopy(row.graderName) } : {}),
        ...(row.gradeContent ? { comment: cleanCopy(row.gradeContent) } : {}),
        ...(submitTime ? { submitTime } : {}),
        ...(gradeTime ? { gradeTime } : {}),
        ...(submitAt === null ? {} : { submitAt }),
        ...(gradeAt === null ? {} : { gradeAt }),
        ...(extracted?.submittedContent ? { submittedContent: cleanCopy(extracted.submittedContent) } : {}),
        content: html,
        detailLoaded: Boolean(extracted && !extracted.incomplete),
        detailError: extracted?.incomplete,
        attachments: extracted?.attachments ?? [],
        detailRef: { courseId, homeworkId: String(row.id), ...(row.baseId ? { baseId: String(row.baseId) } : {}) },
      });
    }
  }
  return sortHomeworks(out);
}

export function mapCourseHomeworkRows(course: MockCourse, value: unknown): MockHomework[] {
  return mapHomeworks({ ok: true, homework: { [course.ref.id]: rowsOf<RawHomework>(value) } }, [course]);
}

const APP_REPO_RE = /^(?:oh|onethu|pilotthu)(?:$|[-_\s])/i;
const GENERIC_REPO_RE = /^(?:课程资料|课程文件|课件|资料|资料库|个人资料|私人资料库|我的资料库|测试\s*资料库|test\s*资料库|资源共享)$/i;

function normalizeMatchText(s: string): string {
  return s.toLowerCase().replace(/[\s\-_()（）【】[\]]+/g, "");
}

/** 仅当资料库名称与唯一一门具体课程真实吻合时才返回该课程引用，通用名（如「课程资料」）返回 undefined */
export function matchCourseForRepo(repoName: string, courses: MockCourse[]): EntityRef | undefined {
  const trimmed = repoName.trim();
  if (!trimmed || GENERIC_REPO_RE.test(trimmed)) return undefined;
  const norm = normalizeMatchText(trimmed);
  if (!norm) return undefined;
  const exact = courses.find((c) => normalizeMatchText(c.ref.label) === norm);
  if (exact) return exact.ref;
  const asciiOnly = /^[a-z0-9]+$/i.test(norm);
  if (norm.length < (asciiOnly ? 3 : 2)) return undefined;
  const hits = courses.filter((c) => {
    const cn = normalizeMatchText(c.ref.label);
    return cn.length >= 2 && (cn.includes(norm) || norm.includes(cn));
  });
  return hits.length === 1 ? hits[0]!.ref : undefined;
}

function mapCloud(raw: RawSnapshot, courses: MockCourse[]): { cloud: MockCloudNode; cloudRepos: MockCloudRepo[] } {
  const repos = raw.cloud?.repos ?? [];
  const entries = raw.cloud?.entries ?? [];
  const cloudRepos: MockCloudRepo[] = repos
    .filter((r) => r?.id && !APP_REPO_RE.test(String(r.name ?? "").trim()))
    .map((r) => {
      const id = String(r.id);
      const name = cleanCopy(String(r.name ?? "清华云盘").trim() || "清华云盘");
      const course = matchCourseForRepo(name, courses);
      return {
        id,
        name,
        ref: { kind: "cloud_node", id: encodeCloudDirId(id, "/"), label: name },
        ...(typeof r.size === "number" ? { size: r.size } : {}),
        ...(typeof r.mtime === "number" ? { mtime: r.mtime } : {}),
        ...(course ? { course } : {}),
      };
    });

  const listedId = raw.cloud?.listedRepoId ?? null;
  const repo =
    (listedId ? repos.find((r) => String(r.id) === listedId) : undefined) ??
    repos.find((r) => r?.id && !APP_REPO_RE.test(String(r.name ?? "").trim())) ??
    repos[0];

  if (raw.cloud?.status?.configured && repo?.id) {
    const repoId = String(repo.id);
    const name = cleanCopy(String(repo.name ?? "清华云盘"));
    const matchedCourse = matchCourseForRepo(name, courses);
    const children = mapCloudEntries(repoId, "/", entries);
    return {
      cloudRepos,
      cloud: {
        ref: { kind: "cloud_node", id: encodeCloudDirId(repoId, "/"), label: name },
        repoId,
        dirPath: "/",
        path: ["清华云盘", name],
        children,
        childrenLoaded: true,
        isFile: false,
        ...(matchedCourse ? { course: matchedCourse } : {}),
        preview: { title: name, kind: "dir", meta: `${children.length} 个条目`, body: "" },
      },
    };
  }

  /* 云盘没授权：回落到网络学堂课程文件；仅当全部文件归属同一门课时才标关联课程 */
  const all = Object.entries(raw.files ?? {}).flatMap(([courseId, rows]) => rows.map((f) => ({ courseId, f })));
  const courseIds = new Set(all.map((x) => x.courseId));
  const owner = courseIds.size === 1 ? courses.find((c) => courseIds.has(c.ref.id)) : undefined;
  const courseNameById = new Map(courses.map((c) => [c.ref.id, c.ref.label]));
  const children: MockCloudChild[] = all.map(({ courseId, f }, i) => {
    const title = cleanCopy(String(f.title ?? `文件 ${i + 1}`));
    const ownerLabel = !owner ? courseNameById.get(courseId) : undefined;
    return {
      id: String(f.id ?? i),
      title,
      kind: "file",
      meta: [ownerLabel ?? "", f.size ?? "", fmtWhen(f.uploadTime)].filter(Boolean).join(", "),
      ref: { kind: "cloud_node", id: `file-${f.id ?? i}`, label: title },
    };
  });
  return {
    cloudRepos: [],
    cloud: {
      ref: { kind: "cloud_node", id: "learn-files", label: owner ? `${owner.ref.label}, 课程文件` : "课程文件" },
      path: ["网络学堂", owner ? owner.ref.label : "课程文件"],
      children,
      childrenLoaded: true,
      isFile: false,
      ...(owner ? { course: owner.ref } : {}),
      preview: { title: "课程文件", kind: guessKind(""), meta: `${children.length} 个文件`, body: "" },
    },
  };
}

const INCOME_RE = /充值|圈存|补助|退/;

function mapCard(raw: RawSnapshot): MockCard {
  const loaded = typeof raw.card?.balance === "number" && Number.isFinite(raw.card.balance);
  const balance = loaded ? raw.card!.balance! : 0;
  const rows = (raw.transactions ?? [])
    .filter((t) => t && typeof t.amount === "number")
    .sort((a, b) => (tsOf(b.timestamp) ?? 0) - (tsOf(a.timestamp) ?? 0));
  /* 保留全部真实流水（由 ItemStream 分页展开），不再硬截断为 12 条 */
  const transactions = rows.map((t, i) => {
    const name = cleanCopy(String(t.name ?? "").trim());
    const summary = cleanCopy(String(t.summary ?? t.txName ?? "").trim());
    const income = INCOME_RE.test(`${name} ${summary} ${t.txName ?? ""}`);
    const title = summary || name || "交易";
    return {
      id: String(t.id ?? i),
      title,
      ...(name && name !== title ? { sub: name } : {}),
      meta: fmtWhen(t.timestamp),
      amount: Math.abs(Number(t.amount)) * (income ? 1 : -1),
    };
  });
  const trend = rows
    .filter((t) => typeof t.balance === "number")
    .slice(0, 20)
    .map((t) => Number(t.balance))
    .reverse();
  return {
    ref: { kind: "card", id: "card-main", label: "校园卡" },
    balance,
    loaded,
    errorCode: loaded ? undefined : raw.errors?.card,
    transactions,
    trend: trend.length >= 2 ? trend : loaded ? [balance, balance] : [],
  };
}

/** 清华六大节标准起止时刻（分钟） */
function sectionToBlock(section: number): number {
  if (section <= 2) return 1;
  if (section <= 5) return 2;
  if (section <= 7) return 3;
  if (section <= 9) return 4;
  if (section <= 11) return 5;
  return 6;
}

function timeRangeToBlocks(s: RawSchedule): { start: number; span: number } {
  const timed = timetablePeriods(s.startTime, s.endTime);
  if (timed) return timed;
  const section = s.startSection;
  if (typeof section !== "number" || section < 1) return { start: 1, span: 1 };
  const lastSection = s.endSection ?? section;
  const usesPeriods = section <= 6 && lastSection <= 6;
  const start = usesPeriods ? section : sectionToBlock(section);
  const end = usesPeriods ? lastSection : sectionToBlock(lastSection);
  return { start, span: Math.max(1, end - start + 1) };
}

function scheduleTime(s: RawSchedule, start: number, span: number): string {
  if (s.startTime) return s.endTime ? `${s.startTime} - ${s.endTime}` : s.startTime;
  if (!s.startSection) return "";
  const first = CAMPUS_PERIODS[start - 1];
  const last = CAMPUS_PERIODS[start + span - 2];
  return first && last ? `${first.time} - ${last.end}` : "";
}

function scheduleKind(s: RawSchedule): MockScheduleSlot["kind"] {
  if (s.category?.includes("考试")) return "exam";
  if (s.category?.includes("个人")) return "agenda";
  return undefined;
}

function buildWeekView(
  weekStart: string,
  todayKey: string,
  entries: RawSchedule[],
  byName: Map<string, EntityRef>,
  useWeekdayFallback = false,
): ScheduleWeekView {
  const dayKeys = Array.from({ length: 7 }, (_, offset) => shiftCampusDate(weekStart, offset));
  const dates = dayKeys.map(date => String(Number(date.slice(-2))));
  const todayIndex = dayKeys.indexOf(todayKey);
  const dayIndexByKey = new Map(dayKeys.map((k, i) => [k, i]));
  const seen = new Set<string>();
  const slots: MockScheduleSlot[] = [];
  for (const s of entries) {
    const explicitDate = s.date?.match(/^(\d{4})[-/]?(\d{2})[-/]?(\d{2})/)?.slice(1).join("-");
    const day = explicitDate ? dayIndexByKey.get(explicitDate) : useWeekdayFallback && typeof s.dayOfWeek === "number" ? s.dayOfWeek - 1 : undefined;
    if (day === undefined || !Number.isInteger(day) || day < 0 || day >= 7) continue;
    const { start, span } = timeRangeToBlocks(s);
    const title = cleanCopy(String(s.courseName ?? "").trim());
    if (!title) continue;
    const time = scheduleTime(s, start, span);
    const courseNumber = registrarCourseNumber(s.raw);
    const dedup = `${day}|${time}|${title}|${s.location ?? ""}|${courseNumber ?? ""}`;
    if (seen.has(dedup)) continue;
    seen.add(dedup);
    const ref = byName.get(title);
    slots.push({
      day,
      start,
      span,
      title,
      courseNumber,
      kind: scheduleKind(s),
      ...(s.location ? { location: cleanCopy(s.location.trim()) } : {}),
      ...(time ? { time } : {}),
      date: dayKeys[day],
      ...(ref ? { ref } : {}),
    });
  }
  const rangeLabel = `${weekStart} 至 ${dayKeys[6]}`;
  return { weekStart, rangeLabel, dates, todayIndex, slots };
}

export function mapScheduleWindow(value: unknown, first: string, last: string): MockScheduleSlot[] {
  const entries = rowsOf<RawSchedule>(value).filter(row => row?.courseName);
  const slots: MockScheduleSlot[] = [];
  const today = campusDate();
  for (let week = first; week <= last; week = shiftCampusDate(week, 7)) {
    const view = buildWeekView(week, today, entries, new Map(), first === week);
    slots.push(...view.slots.filter(slot => slot.date && slot.date <= last));
  }
  return slots;
}

function mapSchedule(raw: RawSnapshot, courses: MockCourse[], homeworks: MockHomework[]): MockSchedule {
  const byName = new Map(courses.map(c => [c.ref.label, c.ref]));
  const entries = (raw.schedule ?? []).filter(s => s?.courseName);
  const now = new Date();
  const todayKey = campusDate(now);
  const tomorrowKey = shiftCampusDate(todayKey, 1);
  const monday = campusWeek(todayKey);
  const weeks: Record<string, ScheduleWeekView> = {
    "-1": buildWeekView(shiftCampusDate(monday, -7), todayKey, entries, byName),
    "0": buildWeekView(monday, todayKey, entries, byName, true),
    "1": buildWeekView(shiftCampusDate(monday, 7), todayKey, entries, byName),
  };

  const nowMin = minutesOf(new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Shanghai", hour: "2-digit", minute: "2-digit" }).format(now)) ?? 0;
  const byStart = (a: RawSchedule, b: RawSchedule) => String(a.startTime ?? "").localeCompare(String(b.startTime ?? ""));
  const today = entries.filter((s) => s.date === todayKey).sort(byStart);
  const agenda: MockSchedule["agenda"] = today.map((s, i) => {
    const title = cleanCopy(String(s.courseName ?? "").trim());
    const ref = byName.get(title);
    const time = s.startTime && s.endTime ? `${s.startTime} - ${s.endTime}` : (s.startTime ?? "");
    return {
      id: `today-${i}`,
      title,
      ...(s.location ? { sub: cleanCopy(s.location.trim()) } : {}),
      meta: time,
      badge: "课程",
      ...(ref ? { ref } : {}),
    };
  });
  for (const hw of homeworks.filter((h) => !h.submitted && h.hoursLeft >= 0).slice(0, 4)) {
    agenda.push({
      id: `due-${hw.ref.id}`,
      title: hw.ref.label,
      sub: hw.course.label,
      meta: hw.deadline.slice(5),
      badge: "截止",
      ref: hw.ref,
    });
  }

  const upcoming = today.filter((s) => (minutesOf(s.startTime) ?? 0) >= nowMin);
  const later = entries
    .filter((s) => typeof s.date === "string" && s.date > todayKey)
    .sort((a, b) => String(a.date).localeCompare(String(b.date)) || byStart(a, b));
  const nextClass = upcoming[0] ?? later[0];
  const dayTag = (d: string | undefined) => {
    if (!d || d === todayKey) return undefined;
    if (d === tomorrowKey) return "明天";
    return ["周日", "周一", "周二", "周三", "周四", "周五", "周六"][new Date(`${d}T00:00:00Z`).getUTCDay()];
  };
  const next = nextClass ? {
    day: dayTag(nextClass.date),
    time: nextClass.startTime,
    title: cleanCopy(String(nextClass.courseName ?? "").trim()),
    location: nextClass.location ? cleanCopy(nextClass.location.trim()) : undefined,
    courseNumber: registrarCourseNumber(nextClass.raw),
  } : undefined;
  return {
    ref: { kind: "schedule", id: "today", label: "课表" },
    days: ["一", "二", "三", "四", "五", "六", "日"],
    slots: weeks["0"]!.slots,
    weeks,
    agenda,
    nextClass: next,
    next: next
      ? [[next.day, next.time].filter(Boolean).join(" "), next.title, next.location].filter(Boolean).join(", ")
      : today.length > 0
        ? "今天的课上完了"
        : "近期没有排课",
  };
}

const MISSING_LABEL: Record<string, string> = {
  user: "基本信息",
  semester: "学期",
  courses: "课程",
  homework: "作业",
  files: "课程文件",
  card: "校园卡余额",
  transactions: "校园卡流水",
  schedule: "课表",
  cloud: "云盘授权",
  repos: "云盘资料库",
  cloudList: "云盘文件",
};

function missingOf(raw: RawSnapshot): string[] {
  const out = new Set<string>();
  for (const key of Object.keys(raw.errors ?? {})) {
    const base = key.split(":")[0] ?? key;
    if (base === "detail") continue;
    out.add(MISSING_LABEL[base] ?? base);
  }
  return [...out];
}

export function mapSnapshot(raw: RawSnapshot): PilotData {
  const courses = mapCourses(raw);
  const homeworks = mapHomeworks(raw, courses);
  const { cloud, cloudRepos } = mapCloud(raw, courses);
  const errors = raw.errors ?? {};
  const card = mapCard(raw);
  const schedule = mapSchedule(raw, courses, homeworks);
  const cloudConnected = raw.cloud?.status?.configured === true && (raw.cloud?.repos?.length ?? 0) > 0;
  const hasAnyDomain =
    courses.length > 0 ||
    schedule.slots.length > 0 ||
    card.transactions.length > 0 ||
    card.balance > 0 ||
    cloudConnected;
  return {
    source: "real",
    hasCredentials: raw.hasCredentials !== false,
    semesterId: raw.semester?.id ?? null,
    courses,
    homeworks,
    cloud,
    cloudRepos,
    card,
    schedule,
    /* 会话已 ready 且任一校园域取到了真数据就放行，不在网络学堂单个接口抖动时把整站锁死 */
    sessionOk: !errors.courses || hasAnyDomain || campusSnapshotHasFreshData(raw),
    cloudConnected,
    account: raw.user?.name?.trim() || (typeof raw.session === "object" ? raw.session?.account : null) || null,
    missing: missingOf(raw),
    ...(raw.staleLearn ? { staleLearn: true } : {}),
    fetchedAt: raw.fetchedAt ?? Date.now(),
  };
}

export function campusSnapshotHasFreshData(raw: RawSnapshot): boolean {
  const errors = raw.errors ?? {};
  return raw.ok === true && (!errors.user && !!raw.user ||
    !errors.schedule && Array.isArray(raw.schedule) ||
    !errors.courses && !raw.staleLearn && Array.isArray(raw.courses) ||
    !errors.card && !!raw.card);
}

async function fetchRealData(fresh = false, signal?: AbortSignal) {
  const raw = await getJson<RawSnapshot>(`/snapshot${fresh ? "?fresh=1" : ""}`, signal);
  if (!raw.ok) {
    const err = new Error(raw.code ?? "BRIDGE_SNAPSHOT_FAILED") as Error & { session?: RawSession | string };
    err.session = raw.session;
    throw err;
  }
  return { data: mapSnapshot(raw), campusRead: campusSnapshotHasFreshData(raw) };
}

export type RealState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "ready"; data: PilotData; account: string | null; campusRead: boolean }
  | { status: "auth"; message: string; account: string | null }
  | { status: "error"; message: string };

const MSG = {
  relogin: "请使用清华统一身份认证登录 PilotTHU 独立会话，凭证仅存于本地隔离目录。",
  learn: "学业票据暂未就绪，请重新登录或稍后点「重新读取」。",
  twoFactor: "当前账号需要完成二次验证。",
  bridge: "暂时连接不到 PilotTHU 独立后端服务，请稍候或点「重新读取」。",
  generic: "这次没读到校园数据，请稍后点「重新读取」再试。",
};

export function usePilotData(enabled: boolean): { data: PilotData; state: RealState; reload: () => Promise<RealState> } {
  const [state, setState] = useState<RealState>({ status: "idle" });
  const reading = useRef<AbortController | null>(null);
  const lastLive = useRef<{ data: PilotData; account: string | null } | null>(null);
  const pendingLive = useRef<PilotData | null>(null);
  if (!pendingLive.current) {
    const blank = mapSnapshot({ ok: true, fetchedAt: 0 });
    pendingLive.current = { ...blank, schedule: { ...blank.schedule, loading: true, next: undefined } };
  }

  const load = useCallback(async (fresh: boolean): Promise<RealState> => {
    if (!enabled) return { status: "idle" };
    reading.current?.abort();
    const controller = new AbortController();
    reading.current = controller;
    const timeout = window.setTimeout(() => controller.abort("snapshot-timeout"), 55_000);
    const current = () => reading.current === controller && !controller.signal.aborted;
    const commit = (next: RealState) => {
      if (reading.current !== controller) return { status: "idle" } as const;
      setState(next);
      return next;
    };
    if (!lastLive.current) setState({ status: "loading" });
    try {
      const status = await fetchRealStatus(controller.signal);
      if (!current()) return { status: "idle" };
      if (lastLive.current && lastLive.current.account !== status.account) {
        lastLive.current = null;
        setState({ status: "loading" });
      }
      if (status.state !== "ready") return commit({
        status: "auth", account: status.account, message: status.state === "2fa" ? MSG.twoFactor : MSG.relogin,
      });
      const { data, campusRead } = await fetchRealData(fresh, controller.signal);
      if (!current()) return { status: "idle" };
      if (!data.sessionOk) return commit({ status: "auth", account: status.account, message: MSG.learn });
      lastLive.current = { data, account: status.account };
      return commit({ status: "ready", data, account: status.account, campusRead });
    } catch (error) {
      const err = error as Error & { session?: RawSession | string };
      if (err?.session && reading.current === controller) {
        const account = typeof err.session === "string" ? null : err.session.account ?? null;
        if (lastLive.current?.account !== account) lastLive.current = null;
        return commit({ status: "auth", account, message: MSG.relogin });
      }
      return commit({ status: "error", message: err?.message?.startsWith("BRIDGE_") ? MSG.bridge : MSG.generic });
    } finally {
      window.clearTimeout(timeout);
    }
  }, [enabled]);

  useEffect(() => {
    if (enabled) void load(false);
    else {
      lastLive.current = null;
      setState({ status: "idle" });
    }
    return () => {
      const active = reading.current;
      reading.current = null;
      active?.abort();
    };
  }, [enabled, load]);

  const reload = useCallback(() => load(true), [load]);
  const data = enabled ? lastLive.current?.data ?? pendingLive.current : MOCK_DATA;
  return { data, state, reload };
}
