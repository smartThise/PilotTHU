import type { AtomManifest, AtomSpec, EntityRef } from "@pilotthu/brain";
import { formatCampusDateTime, getUiLocale, ui } from "../packages/pilot-gui/src/i18n.ts";
import { cleanCopy, DOMAIN_KINDS, domainCacheKey, domainManifest, type DomainStore, type DomainUiState } from "./domains.ts";
import type { MockCard, MockCloudChild, MockCloudNode, MockCourse, MockHomework } from "./mockData.ts";
import { dayLabel, formatGradeText, gradeUnit, homeworkHint, pointerCatalog, resolveCourseId, sortHomeworks, type PilotData } from "./pilotData.ts";
import { buildCampusAgenda, calendarRef, campusDate, linkScheduleCourse, scheduledSlotEvent, scheduleEventRef, scheduleWeekStart, shiftCampusDate, traceRef, teachingSemesters, type CampusAgendaData, type TeachingSemester } from "./campusAgenda.ts";
import { campusDeadlineTimestamp, clockMinutes } from "./scheduleTime.ts";
import { ifgoDeadlineLabel } from "./ifgoDeadline.ts";
import { courseLearnSummary, homeworkStatus } from "./learnSummary.ts";

export type CloudDirCache = Record<string, { loaded: boolean; entries: MockCloudChild[] }>;

export interface ManifestViewState {
  cloudDirs?: CloudDirCache;
  cloudFilter?: string;
  cardAmount?: string;
  domainStore?: DomainStore;
  ui?: DomainUiState;
}

const EMPTY_UI: DomainUiState = {
  filter: () => "",
  pill: (_id, fallback) => fallback,
};

export function normalizeCloudPath(p: string): string {
  const cleaned = `/${String(p || "").replace(/\\/g, "/")}`.replace(/\/+/g, "/");
  return cleaned.length > 1 && cleaned.endsWith("/") ? cleaned.slice(0, -1) : cleaned;
}

export function joinCloudPath(baseDir: string, entryPath: string | undefined, name: string): string {
  if (entryPath && entryPath.trim().startsWith("/")) return normalizeCloudPath(entryPath.trim());
  const base = normalizeCloudPath(baseDir);
  const seg = name.replace(/^\/+/, "");
  return normalizeCloudPath(base === "/" ? `/${seg}` : `${base}/${seg}`);
}

export function parentCloudPath(dirPath: string): string {
  const norm = normalizeCloudPath(dirPath);
  if (norm === "/") return "/";
  const idx = norm.lastIndexOf("/");
  return idx <= 0 ? "/" : norm.slice(0, idx);
}

export function encodeCloudDirId(repoId: string, dirPath: string): string {
  const norm = normalizeCloudPath(dirPath);
  return norm === "/" ? `repo-${repoId}` : `cdir:${repoId}:${encodeURIComponent(norm)}`;
}

export function encodeCloudFileId(repoId: string, filePath: string): string {
  return `cfile:${repoId}:${encodeURIComponent(normalizeCloudPath(filePath))}`;
}

export function parseCloudRefId(id: string): { kind: "dir" | "file"; repoId: string; path: string } | null {
  if (id.startsWith("repo-")) {
    const repoId = id.slice(5);
    return repoId ? { kind: "dir", repoId, path: "/" } : null;
  }
  const m = /^(cdir|cfile):([^:]+):(.+)$/.exec(id);
  if (!m) return null;
  try {
    return { kind: m[1] === "cdir" ? "dir" : "file", repoId: m[2]!, path: normalizeCloudPath(decodeURIComponent(m[3]!)) };
  } catch {
    return null;
  }
}

function stripPlainText(raw: string): string {
  return cleanCopy(
    raw
      .replace(/<[^>]*>/g, " ")
      .replace(/&nbsp;/gi, " ")
      .replace(/&[a-z]+;/gi, " ")
      .replace(/\s+/g, " ")
      .trim(),
  );
}

function sameRef(a: EntityRef, b: EntityRef): boolean {
  return a.kind === b.kind && a.id === b.id;
}

/** 仅返回名称真正对应到该课程的云盘资料库，不借用全局默认库充数 */
function courseCloudRepo(courseId: string, data: PilotData): EntityRef | undefined {
  if (data.cloud.course?.id === courseId) return data.cloud.ref;
  return (data.cloudRepos ?? []).find((r) => r.course?.id === courseId)?.ref;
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

/**
 * 作业清单按真实状态组织（未提交 / 已提交待批改 / 已批改）：
 * - 已提交与已批改作业不再显示刺眼的红色「已截止」倒计时；
 * - 未提交作业不再堆砌空的「评分 —」与「还没有评语。」噪声；
 * - 已批改作业把评分、评语、题面、回执标为 essential，不把「上传附件 / 提交」硬塞在成绩前面。
 */
export function homeworkManifest(hw: MockHomework, englishCourseName?: string): AtomManifest {
  const hasDeadline = Number.isFinite(hw.hoursLeft);
  const overdue = !hw.submitted && hasDeadline && hw.hoursLeft <= 0;
  const urgent = !hw.submitted && hasDeadline && hw.hoursLeft > 0 && hw.hoursLeft < 12;
  const html = hw.content.trim();
  const deadlineAt = hw.deadlineAt ?? campusDeadlineTimestamp(hw.deadline);
  const deadline = deadlineAt === null ? hw.deadline : formatCampusDateTime(deadlineAt, true);
  const subtitle = deadline && deadline !== "—" ? ui("{time} 截止", { time: deadline }) : ui("无明确截止时间");
  const submittedAt = hw.submitAt != null ? formatCampusDateTime(hw.submitAt) : hw.submitTime;
  const gradedAt = hw.gradeAt != null ? formatCampusDateTime(hw.gradeAt) : hw.gradeTime;
  const submittedPreview = hw.submittedContent ? stripPlainText(hw.submittedContent).slice(0, 600) : "";
  const receiptRows = [
    { key: ui("状态"), value: ui(hw.graded ? "已批改" : hw.submitted ? "已提交, 待批改" : overdue ? "未提交, 已过截止" : "未提交") },
    { key: ui("截止时间"), value: deadline },
    ...(submittedAt ? [{ key: ui("提交时间"), value: submittedAt }] : []),
    ...(hw.grader ? [{ key: ui("批改人"), value: hw.grader }] : []),
    ...(gradedAt ? [{ key: ui("批改时间"), value: gradedAt }] : []),
    ...(submittedPreview ? [{ key: ui("已交正文"), value: submittedPreview }] : []),
  ];

  const atoms: AtomSpec[] = [
    atom(
      "title",
      "TextHero",
      240,
      76,
      { kicker: hw.course.label, englishKicker: englishCourseName, kickerRef: hw.course, title: hw.ref.label, subtitle },
      { essential: true },
    ),
    atom("status", "StatusBadge", 110, 36, {
      label: ui(hw.graded ? "已批改" : hw.submitted ? "已提交" : overdue ? "已过截止" : "待提交"),
      tone: hw.graded ? "ok" : hw.submitted ? "neutral" : urgent ? "danger" : "warn",
    }),
  ];

  if (!hw.submitted && hasDeadline) {
    atoms.push(
      atom("countdown", "Countdown", 140, 48, {
        label: overdue ? "" : "后截止",
        hoursLeft: hw.hoursLeft,
        tone: urgent ? "danger" : "warn",
      }),
    );
  }

  if (hw.graded) {
    atoms.push(
      atom("grade", "MetricTile", 160, 88, { label: ui("作业评分"), value: ui(hw.grade ?? "已阅"), unit: ui(gradeUnit(hw.grade)) }, { essential: true }),
    );
    if (hw.comment?.trim()) {
      atoms.push(atom("comment", "RichDoc", 240, 100, { label: ui("批改评语"), text: hw.comment.trim() }, { essential: true }));
    }
  }

  const homeworkId = hw.detailRef?.homeworkId ?? (hw.ref.id.includes("__") ? hw.ref.id.split("__").slice(1).join("__") : hw.ref.id);
  const baseId = hw.detailRef?.baseId;
  const attachmentFiles = hw.attachments.map((a) => ({
    ...a,
    ref:
      a.ref ?? {
        kind: "hw_attachment",
        id: encodeURIComponent(
          JSON.stringify({
            courseId: hw.detailRef?.courseId ?? hw.course.id,
            homeworkId,
            ...(baseId ? { baseId } : {}),
            resourceId: a.id,
          }),
        ),
        label: a.name,
      },
  }));
  atoms.push(atom("richdoc", "RichDoc", 260, 160, {
    label: ui("题面"), html, placeholder: ui(hw.detailLoaded === false ? "正在读取题面……" : "（暂无题面）"), fullWidth: true,
  }, { essential: true }));
  if (hw.detailError) {
    atoms.push(atom("detailWarning", "EmptyOrError", 240, 65, {
      title: "", actionLabel: ui("重新读取"), action: "retry-learn", fullWidth: true,
    }, { essential: true }));
  }
  atoms.push(
    atom(
      "attachments",
      "AttachmentRow",
      240,
      76,
      {
        label: attachmentFiles.length > 0 ? ui("附件 ({count})", { count: attachmentFiles.length }) : ui("附件"),
        empty: hw.detailError ? "" : ui(hw.detailLoaded === false ? "正在读取附件……" : "没有附件"),
        files: attachmentFiles,
        fullWidth: true,
        ...(attachmentFiles.length === 0 && hw.detailLoaded !== false ? { defaultFolded: true } : {}),
      },
      { essential: attachmentFiles.length > 0 },
    ),
  );
  atoms.push(
    atom(
      "receipt",
      "KeyValueGrid",
      220,
      88,
      { label: ui("提交记录"), rows: receiptRows, fullWidth: true, ...(!hw.submitted && !hw.graded ? { defaultFolded: true } : {}) },
      { essential: hw.submitted || hw.graded },
    ),
  );

  return {
    entity: hw.ref,
    stateBucket: hw.graded ? "graded" : hw.submitted ? "idle" : urgent ? "urgent_todo" : "normal_todo",
    urgent,
    pairs: hw.graded
      ? [["grade", "comment"], ["richdoc", "receipt"]]
      : [["richdoc", "attachments"]],
    atoms,
  };
}

export function courseManifest(c: MockCourse, data: PilotData, view: DomainUiState = EMPTY_UI): AtomManifest {
  const homeworks = sortHomeworks(data.homeworks.filter(h => h.course.id === c.ref.id));
  const upcoming = homeworks.filter(h => homeworkStatus(h) === "todo" && Number.isFinite(h.hoursLeft)).map(h => h.hoursLeft);
  const homeworkGroups = {
    all: homeworks,
    todo: homeworks.filter(h => homeworkStatus(h) === "todo"),
    overdue: homeworks.filter(h => homeworkStatus(h) === "overdue"),
    submitted: homeworks.filter(h => homeworkStatus(h) === "submitted"),
    graded: homeworks.filter(h => homeworkStatus(h) === "graded"),
  };
  const notices = c.noticeItems ?? [];
  const noticeGroups = {
    all: notices,
    unread: notices.filter(n => n.unread === true),
    read: notices.filter(n => n.unread === false),
    important: notices.filter(n => n.important === true),
  };
  const listFilter = (id: string, placeholder: string) => ({ atomId: id, value: view.filter(id), placeholder: ui(placeholder) });
  const homeworkFilter = listFilter("courseHomeworkQuery", "按作业名筛选");
  const noticeFilter = listFilter("courseNoticeQuery", "按通知标题或发布人筛选");
  const fileFilter = listFilter("fileFilter", "按文件名或格式筛选");
  const matches = (query: string, ...fields: Array<string | undefined>) =>
    fields.some(field => field?.toLowerCase().includes(query.trim().toLowerCase()));
  const homeworkTabs = {
    atomId: "courseHomeworkStatus",
    label: ui("作业状态"),
    value: view.pill("courseHomeworkStatus", "all"),
    options: [
      { id: "all", label: ui("全部 {count}", { count: homeworkGroups.all.length }) },
      { id: "todo", label: ui("待提交 {count}", { count: homeworkGroups.todo.length }) },
      { id: "overdue", label: ui("已过截止 {count}", { count: homeworkGroups.overdue.length }) },
      { id: "submitted", label: ui("待批改 {count}", { count: homeworkGroups.submitted.length }) },
      { id: "graded", label: ui("已批改 {count}", { count: homeworkGroups.graded.length }) },
    ],
  };
  const noticeTabs = {
    atomId: "courseNoticeStatus",
    label: ui("通知状态"),
    value: view.pill("courseNoticeStatus", "all"),
    options: [
      { id: "all", label: ui("全部 {count}", { count: noticeGroups.all.length }) },
      { id: "unread", label: ui("未读 {count}", { count: noticeGroups.unread.length }) },
      { id: "read", label: ui("已读 {count}", { count: noticeGroups.read.length }) },
      { id: "important", label: ui("重要 {count}", { count: noticeGroups.important.length }) },
    ],
  };
  const visibleHomeworks = (homeworkGroups[homeworkTabs.value as keyof typeof homeworkGroups] ?? homeworks)
    .filter(h => matches(homeworkFilter.value, h.ref.label));
  const visibleNotices = (noticeGroups[noticeTabs.value as keyof typeof noticeGroups] ?? notices)
    .filter(n => matches(noticeFilter.value, n.title, n.publisher ?? n.sub));
  const matchedCloud = courseCloudRepo(c.ref.id, data);
  const fileTypes = new Map<string, { type: string; count: number }>();
  const files = c.fileItems.map(file => {
    const type = (file.fileType || /\.([a-z\d]+)$/i.exec(file.ref?.label ?? file.title)?.[1] || "").toLowerCase();
    const id = `format:${type}`;
    fileTypes.set(id, { type, count: (fileTypes.get(id)?.count ?? 0) + 1 });
    return { file, type, id };
  });
  const selectedFileType = view.pill("courseFileType", "all");
  const fileType = fileTypes.has(selectedFileType) ? selectedFileType : "all";
  const visibleFiles = files.filter(({ file, type, id }) =>
    (fileType === "all" || fileType === id) && matches(fileFilter.value, file.title, file.sub, type),
  ).map(({ file }) => file);
  const fileTabs = fileTypes.size > 1 ? {
    atomId: "courseFileType",
    label: ui("文件格式"),
    value: fileType,
    options: [
      { id: "all", label: ui("全部 {count}", { count: files.length }) },
      ...[...fileTypes].sort(([, a], [, b]) => a.type.localeCompare(b.type)).map(([id, { type, count }]) => ({
        id,
        label: type ? `${type.toUpperCase()} ${count}` : ui("其他 {count}", { count }),
      })),
    ],
  } : undefined;
  const tab = view.pill("courseTab", "all");
  const contentSection = (id: string) => tab === "all" || tab === id;
  const warning = (id: string) => atom(id, "EmptyOrError", 240, 65, {
    title: "", actionLabel: "重新读取", action: "retry-learn", fullWidth: true,
  }, { essential: true });

  const noticeItems = c.noticesLoaded
    ? visibleNotices.map((n) => ({
        id: n.id,
        title: n.title,
        ...(n.sub ? { sub: n.sub } : {}),
        meta: n.publishedAt ? formatCampusDateTime(n.publishedAt) : n.meta,
        badge: n.important ? ui("重要") : n.unread ? ui("未读") : undefined,
        badgeTone: n.important ? "danger" : n.unread ? "warn" : "neutral",
        ...(n.ref ? { ref: n.ref } : {}),
      }))
    : c.notices > 0
      ? [{ id: "n-loading", title: ui("{count} 未读公告", { count: c.notices }), meta: ui("正在读取通知……") }]
      : [];

  const today = campusDate();
  const nextClass = buildCampusAgenda(data, {}, today).find(event => event.kind === "course" && event.ref?.id === c.ref.id && event.date >= today);
  const headerActions: EntityRef[] = [
    { kind: "bbs", id: c.ref.id, label: "讨论区", meta: { courseLabel: c.ref.label } },
    { kind: "course_groups", id: c.ref.id, label: "我的分组", meta: { courseLabel: c.ref.label } },
    calendarRef(nextClass?.date),
    ...(nextClass?.location ? [traceRef(nextClass)] : []),
    ...(matchedCloud ? [{ ...matchedCloud, label: "云盘" }] : []),
  ];
  const atoms: AtomSpec[] = [
    atom(
      "title",
      "TextHero",
      240,
      76,
      {
        kicker: "网络学堂",
        kickerRef: { kind: "hub", id: "courses", label: "全部课程" },
        title: c.ref.label,
        englishTitle: c.englishName,
        subtitle: c.credits > 0 ? `${c.teacher}, ${c.credits} 学分` : c.teacher,
        actions: headerActions,
      },
      { essential: true },
    ),
    atom("meta", "MetaStrip", 220, 44, {
      label: "课程信息",
      items: [{ label: "时间地点", value: c.time }, ...(c.location ? [{ label: "地点", value: c.location }] : [])],
    }),
  ];

  /* 仅当存在真正未过期的待交作业时才展示倒计时，彻底消灭 999 小时 = 「41 天」假数据 */
  if (upcoming.length > 0) {
    atoms.push(atom("countdown", "Countdown", 140, 48, { label: "最近作业截止", hoursLeft: Math.min(...upcoming) }));
  }

  atoms.push(atom("courseTab", "OptionPills", 220, 40, {
    value: tab,
    options: [
      { id: "all", label: ui("总览") },
      { id: "homework", label: ui("作业") },
      { id: "notices", label: ui("通知") },
      { id: "files", label: ui("文件") },
    ],
    fullWidth: true,
    col: "top",
  }, { essential: true }));

  if (c.homeworkError && contentSection("homework")) atoms.push(warning("homeworkWarning"));
  if (contentSection("homework"))
  atoms.push(
    atom(
      "homework",
      "ItemStream",
      260,
      140,
      {
        label: ui("作业 ({count})", { count: visibleHomeworks.length }),
        limit: 8,
        empty: c.homeworkError ? "" : ui(homeworks.length ? "没有符合条件的作业" : "这门课没有作业"),
        tabs: homeworkTabs,
        filter: homeworkFilter,
        fullWidth: true,
        col: "main",
        items: visibleHomeworks.map((h) => ({
          id: h.ref.id,
          title: h.ref.label,
          sub: h.submitted || h.graded
            ? (h.submitAt ? ui("交于 {time}", { time: formatCampusDateTime(h.submitAt) }) : h.submitTime ? ui("交于 {time}", { time: h.submitTime }) : "")
            : Number.isFinite(h.hoursLeft) ? dayLabel(h.deadline) : "",
          meta: homeworkHint(h),
          badge: h.graded && h.grade ? formatGradeText(h.grade) : ui(
            h.graded ? "已批改" : h.submitted ? "已提交" : h.hoursLeft < 0 ? "已过截止" : "待提交",
          ),
          badgeTone: h.graded ? "ok" : h.submitted ? "neutral" : h.hoursLeft < 24 && h.hoursLeft >= 0 ? "danger" : "warn",
          ref: h.ref,
        })),
      },
      { essential: true },
    ),
  );

  if (c.filesError && contentSection("files")) atoms.push(warning("filesWarning"));
  if (contentSection("files")) atoms.push(
    atom(
      "files",
      "ItemStream",
      260,
      140,
      {
        label: ui("课件 ({count})", { count: visibleFiles.length }),
        limit: 8,
        empty: c.filesError ? "" : ui(c.fileItems.length ? "没有匹配的课件" : "还没有课件"),
        tabs: fileTabs,
        filter: fileFilter,
        fullWidth: true,
        col: "main",
        items: visibleFiles.map((f) => ({
          id: f.id,
          title: f.title,
          ...(f.sub ? { sub: f.sub } : {}),
          meta: f.uploadedAt ? formatCampusDateTime(f.uploadedAt) : f.meta,
          ...(f.ref ? { ref: f.ref } : {}),
        })),
      },
      { essential: true },
    ),
  );

  if (c.noticesError && contentSection("notices")) atoms.push(warning("noticesWarning"));
  if (contentSection("notices")) atoms.push(
    atom(
      "notices",
      "ItemStream",
      240,
      120,
      {
        label: c.noticesLoaded ? ui("通知 ({count})", { count: visibleNotices.length }) : ui("通知"),
        limit: 6,
        empty: c.noticesError ? "" : ui(!c.noticesLoaded ? "正在读取通知……" : notices.length ? "没有符合条件的通知" : "没有通知"),
        tabs: noticeTabs,
        filter: noticeFilter,
        fullWidth: true,
        col: "side",
        items: noticeItems,
      },
      { essential: true },
    ),
  );

  return {
    entity: c.ref,
    stateBucket: "active",
    pairs: [["homework", "files"], ["files", "notices"]],
    atoms,
  };
}

function cloudBreadcrumbs(node: MockCloudNode): Array<{ value: string; ref?: EntityRef }> {
  const out: Array<{ value: string; ref?: EntityRef }> = [];
  const rootLabel = node.path[0] ?? "清华云盘";
  out.push({
    value: rootLabel,
    ...(rootLabel === "清华云盘" ? { ref: { kind: "hub", id: "cloud_repos", label: "清华云盘" } } : {}),
  });
  if (node.repoId) {
    const repoName = node.path[1] ?? node.ref.label;
    out.push({
      value: repoName,
      ref: { kind: "cloud_node", id: encodeCloudDirId(node.repoId, "/"), label: repoName },
    });
    const rest = node.path.slice(2);
    const dirSegments = node.isFile ? rest.slice(0, -1) : rest;
    let acc = "";
    for (const seg of dirSegments) {
      acc += `/${seg}`;
      out.push({ value: seg, ref: { kind: "cloud_node", id: encodeCloudDirId(node.repoId, acc), label: seg } });
    }
    if (node.isFile && rest.length > 0) out.push({ value: rest[rest.length - 1]! });
    return out;
  }
  for (const seg of node.path.slice(1)) out.push({ value: seg });
  return out;
}

export function cloudManifest(node: MockCloudNode, filterQuery = ""): AtomManifest {
  const q = filterQuery.trim().toLowerCase();
  const visible = q
    ? node.children.filter((c) => c.title.toLowerCase().includes(q) || c.meta.toLowerCase().includes(q))
    : node.children;
  const parentRow =
    !node.isFile && node.repoId && node.dirPath && node.dirPath !== "/" && !q
      ? (() => {
          const parent = parentCloudPath(node.dirPath);
          const parentLabel = parent === "/" ? (node.path[1] ?? "根目录") : (parent.split("/").pop() ?? "上一级");
          return [
            {
              id: "parent-dir",
              title: "返回上一级",
              meta: parent,
              ref: { kind: "cloud_node", id: encodeCloudDirId(node.repoId, parent), label: parentLabel },
            },
          ];
        })()
      : [];
  const kicker = node.path[0] === "网络学堂" ? "网络学堂" : "清华云盘";
  const parentKickerRef: EntityRef =
    node.course ?? (kicker === "清华云盘" ? { kind: "hub", id: "cloud_repos", label: "清华云盘" } : { kind: "hub", id: "courses", label: "全部课程" });
  const cloudActions: EntityRef[] = [
    ...(node.course ? [{ kind: "hub", id: "cloud_repos", label: "清华云盘" }] : []),
  ];
  const showBreadcrumb = node.isFile || Boolean(node.dirPath && node.dirPath !== "/");
  const atoms: AtomSpec[] = [
    atom(
      "title",
      "TextHero",
      240,
      72,
      { kicker, kickerRef: node.course ? node.course : kicker === "清华云盘" && node.repoId ? parentKickerRef : undefined, title: node.ref.label, actions: cloudActions },
      { essential: true },
    ),
    ...(showBreadcrumb
      ? [
          atom(
            "path",
            "MetaStrip",
            240,
            40,
            { label: "路径", breadcrumb: true, inline: false, fullWidth: true, items: cloudBreadcrumbs(node) },
            { essential: true },
          ),
        ]
      : []),
  ];

  if (node.isFile) {
    atoms.push(
      atom(
        "meta",
        "KeyValueGrid",
        240,
        104,
        {
          label: "文件信息",
          fullWidth: true,
          rows: [
            { key: "文件名", value: node.preview.title },
            { key: "类型", value: node.preview.kind.toUpperCase() },
            { key: "大小与时间", value: node.preview.meta || "—" },
            { key: "路径", value: node.path.join(" › ") },
          ],
        },
        { essential: true },
      ),
    );
    if (node.preview.body && !node.preview.body.startsWith("在清华云盘里打开这个文件")) {
      atoms.push(
        atom("preview", "DocPreviewer", 260, 180, {
          label: "内容预览",
          title: node.preview.title,
          kind: node.preview.kind,
          meta: node.preview.meta,
          body: node.preview.body,
          fullWidth: true,
        }, { essential: true }),
      );
    }
    atoms.push(atom("download", "ActionButton", 160, 52, { label: "下载文件", action: "download", tone: "quiet" }));
    if (node.children.length > 1) {
      atoms.push(
        atom("children", "ItemStream", 240, 140, {
          label: `同目录文件 (${node.children.length})`,
          limit: 8,
          fullWidth: true,
          defaultFolded: true,
          items: node.children.map((c) => ({
            id: c.id,
            title: c.title,
            meta: c.meta,
            badge: c.kind === "dir" ? "文件夹" : undefined,
            ref: c.ref,
          })),
        }),
      );
    }
  } else {
    atoms.push(
      atom(
        "children",
        "ItemStream",
        280,
        200,
        {
          label: node.children.length > 0 ? `目录内容 (${visible.length}/${node.children.length})` : "目录内容",
          limit: 15,
          empty: q ? "没有匹配的文件" : node.childrenLoaded === false ? "正在读取目录……" : "这个目录还没有文件",
          fullWidth: true,
          filter: { atomId: "filter", value: filterQuery, placeholder: "筛选当前目录……" },
          items: [
            ...parentRow,
            ...visible.map((c) => ({
              id: c.id,
              title: c.title,
              meta: c.kind === "dir" ? "" : c.meta,
              badge: c.kind === "dir" ? "文件夹" : undefined,
              ref: c.ref,
            })),
          ],
        },
        { essential: true },
      ),
    );
  }

  return {
    entity: node.ref,
    stateBucket: "active",
    pairs: [["path", "children"]],
    atoms,
  };
}

export function cardManifest(card: MockCard, selectedAmount = "50", txFilter = "all"): AtomManifest {
  const amt = /^\d+$/.test(selectedAmount) ? selectedAmount : "50";
  const hasBal = card.loaded !== false && Number.isFinite(card.balance);
  const lowBal = hasBal && card.balance < 30;
  const totalOut = card.transactions.filter((t) => t.amount < 0).reduce((s, t) => s + Math.abs(t.amount), 0);
  const totalIn = card.transactions.filter((t) => t.amount > 0).reduce((s, t) => s + t.amount, 0);
  const visible =
    txFilter === "out"
      ? card.transactions.filter((t) => t.amount < 0)
      : txFilter === "in"
        ? card.transactions.filter((t) => t.amount > 0)
        : card.transactions;

  return {
    entity: card.ref,
    stateBucket: lowBal ? "urgent_todo" : "active",
    urgent: lowBal,
    pairs: [["stats", "trend"], ["tx", "topup"]],
    atoms: [
      atom("title", "TextHero", 240, 72, { title: card.ref.label }, { essential: true }),
      atom(
        "stats",
        "MetricTile",
        280,
        92,
        {
          label: "账面概览",
          fullWidth: true,
          col: "top",
          stats: [
            { label: "当前余额", value: hasBal ? card.balance.toFixed(2) : card.errorCode ? "暂不可用" : "待读取",
              unit: hasBal ? "元" : "", hint: lowBal ? "余额偏低" : "" },
            { label: "近 30 天支出", value: totalOut.toFixed(2), unit: "元" },
            { label: "近 30 天入账", value: totalIn.toFixed(2), unit: "元" },
          ],
        },
        { essential: true },
      ),
      atom(
        "tx",
        "ItemStream",
        280,
        200,
        {
          label: txFilter === "all" ? "流水" : `流水 (${visible.length})`,
          limit: 10,
          empty: "没有符合条件的流水",
          fullWidth: true,
          col: "main",
          tabs: {
            atomId: "txFilter",
            value: txFilter,
            options: [
              { id: "all", label: `全部 ${card.transactions.length}` },
              { id: "out", label: "支出" },
              { id: "in", label: "入账" },
            ],
          },
          items: visible.map((t) => ({
            id: t.id,
            title: t.title,
            ...(t.sub ? { sub: `${t.sub}, ${t.meta}` } : { sub: t.meta }),
            meta: `${t.amount > 0 ? "+" : ""}${t.amount.toFixed(2)} 元`,
          })),
        },
        { essential: true },
      ),
      atom("trend", "Sparkline", 240, 96, { label: `近 ${card.trend.length} 次余额`, points: card.trend, unit: "元", fullWidth: true, col: "side" }),
      atom(
        "topup",
        "ConfirmGate",
        240,
        120,
        {
          heading: "快捷充值",
          label: `充值 ${amt} 元`,
          confirmLabel: "前往下方充值",
          action: "topup-card",
          warning: "支持支付宝、微信扫码或绑定银行卡圈存",
          payload: { amount: Number(amt) },
          fullWidth: true,
          col: "side",
          choices: {
            atomId: "amounts",
            value: amt,
            options: [
              { id: "20", label: "20 元" },
              { id: "50", label: "50 元" },
              { id: "100", label: "100 元" },
              { id: "200", label: "200 元" },
            ],
          },
        },
        { essential: true, mutation: true },
      ),
    ],
  };
}

export function scheduleManifest(
  data: PilotData, weekKey = "0", agenda: CampusAgendaData = {}, semesters: TeachingSemester[] = [],
): AtomManifest {
  const s = data.schedule;
  const today = campusDate();
  const currentWeek = scheduleWeekStart("0", today);
  const weekStart = scheduleWeekStart(weekKey, today);
  const isCurrent = currentWeek === weekStart;
  const weekDays = Array.from({length: 7}, (_, i) => shiftCampusDate(weekStart, i));
  const lastDay = weekDays[6]!;
  const live = agenda.schedule && weekStart >= agenda.schedule.first && lastDay <= agenda.schedule.last;
  const seeded = Object.values(s.weeks ?? {}).find(week => week.weekStart === weekStart)
    ?? (isCurrent ? s.weeks?.["0"] : undefined);
  const weekSlots = live
    ? agenda.schedule!.slots.filter(slot => slot.date && slot.date >= weekStart && slot.date <= lastDay)
    : seeded?.slots ?? (isCurrent ? s.slots : []);
  const byId = new Map(data.courses.map(course => [course.ref.id, course]));
  const homeworkById = new Map(data.homeworks.map(homework => [homework.ref.id, homework]));
  const classSlots = weekSlots.filter(slot => !slot.kind).map(raw => {
    const slot = linkScheduleCourse(raw, data);
    const event = scheduledSlotEvent(slot, shiftCampusDate(weekStart, slot.day));
    const ref = scheduleEventRef(event);
    const course = slot.ref ? byId.get(slot.ref.id) : undefined;
    if (!course) return { ...slot, ref };
    const display = { ...slot, ref, ...(course.englishName ? { englishTitle: course.englishName } : {}) };
    const { due, notices, files } = courseLearnSummary(course, data.homeworks);
    const alertCount = due + notices + files;
    const alertLabel = [
      due ? ui("{count} 个待交作业", { count: due }) : "",
      notices ? ui("{count} 条未读通知", { count: notices }) : "",
      files ? ui("{count} 个新文件", { count: files }) : "",
    ].filter(Boolean).join(getUiLocale() === "en-US" ? ", " : "，");
    return alertCount ? { ...display, alertCount, alertLabel } : display;
  });
  const extraSlots = buildCampusAgenda(data, agenda, today).flatMap(event => {
    if (event.kind === "course") return [];
    const day = weekDays.indexOf(event.date);
    if (day < 0) return [];
    const homework = event.kind === "homework" && event.ref ? homeworkById.get(event.ref.id) : undefined;
    const [startTime] = event.time.split(" - ");
    const course = event.ref?.kind === "course" ? byId.get(event.ref.id) : undefined;
    return [{
      day, allDay: clockMinutes(startTime) === null,
      color: event.kind === "exam" ? "#b15c5b" : "#34826e",
      title: event.kind === "exam" ? ui("考试：{title}", { title: event.title }) : event.title,
      ...(event.kind === "exam" && course?.englishName ? { englishTitle: ui("考试：{title}", { title: course.englishName }) } : {}),
      time: event.time, location: event.location, ref: homework?.ref ?? scheduleEventRef(event),
      ...(homework && { deadline: true, deadlineTone: ifgoDeadlineLabel(homework)?.tone }),
    }];
  });
  const slots = [...classSlots, ...extraSlots];
  const failed = agenda.failed?.includes("课表") === true;
  const loading = data.source === "real" && !live && !agenda.failed;
  return {
    entity: s.ref,
    stateBucket: "active",
    atoms: [
      atom("week", "WeekGrid", 320, 360, {
        label: "",
        days: s.days,
        weekStart,
        currentWeek,
        dates: weekDays.map(date => String(Number(date.slice(-2)))),
        dayCalendars: weekDays.map(calendarRef),
        slots,
        fullWidth: true,
        semesters,
        failed,
        loading,
        calendar: calendarRef(isCurrent ? today : weekStart),
      }, { essential: true }),
    ],
  };
}

export function guessKind(title: string): string {
  const m = /\.([a-z0-9]{1,6})$/i.exec(title);
  return m ? m[1]!.toLowerCase() : "file";
}

export function cloudNodeView(d: PilotData, id: string, dirCache: CloudDirCache = {}): MockCloudNode | null {
  const node = d.cloud;
  if (id === node.ref.id) return { ...node, isFile: false };

  const parsed = parseCloudRefId(id);
  if (parsed) {
    const repo =
      (node.repoId === parsed.repoId
        ? { id: parsed.repoId, name: node.ref.label, ref: node.ref, course: node.course }
        : undefined) ?? (d.cloudRepos ?? []).find((r) => r.id === parsed.repoId);
    if (!repo) return null;
    const segments = parsed.path === "/" ? [] : parsed.path.slice(1).split("/");
    if (parsed.kind === "dir") {
      const cacheKey = `${parsed.repoId}:${parsed.path}`;
      const isInitialRoot = node.repoId === parsed.repoId && parsed.path === "/";
      const cached = dirCache[cacheKey];
      const children = isInitialRoot ? node.children : (cached?.entries ?? []);
      const childrenLoaded = isInitialRoot ? node.childrenLoaded !== false : Boolean(cached?.loaded);
      const label = segments.length > 0 ? segments[segments.length - 1]! : repo.name;
      return {
        ref: { kind: "cloud_node", id, label },
        repoId: repo.id,
        dirPath: parsed.path,
        path: ["清华云盘", repo.name, ...segments],
        children,
        childrenLoaded,
        isFile: false,
        ...(repo.course ? { course: repo.course } : {}),
        preview: { title: label, kind: "dir", meta: `${children.length} 个条目`, body: "" },
      };
    }
    const parent = parentCloudPath(parsed.path);
    const parentEntries =
      node.repoId === parsed.repoId && parent === "/" ? node.children : (dirCache[`${parsed.repoId}:${parent}`]?.entries ?? []);
    const child = parentEntries.find((c) => c.ref.id === id);
    const title = child?.title ?? segments[segments.length - 1] ?? "未命名文件";
    return {
      ref: { kind: "cloud_node", id, label: title },
      repoId: repo.id,
      dirPath: parent,
      path: ["清华云盘", repo.name, ...segments],
      children: parentEntries,
      childrenLoaded: true,
      isFile: true,
      ...(repo.course ? { course: repo.course } : {}),
      preview: { title, kind: guessKind(title), meta: child?.meta ?? "", body: "" },
    };
  }

  const child = node.children.find((c) => c.ref.id === id);
  if (!child) return null;
  const isDemoPreview = d.source === "mock" && child.title === node.preview.title;
  return {
    ...node,
    ref: child.ref,
    isFile: child.kind !== "dir",
    path: [...node.path, child.title],
    preview: {
      title: child.title,
      kind: child.kind === "dir" ? "dir" : guessKind(child.title),
      meta: child.meta,
      body: isDemoPreview ? node.preview.body : "",
    },
  };
}

export function findManifest(ref: EntityRef, data: PilotData, view: ManifestViewState = {}): AtomManifest | null {
  const ui = view.ui ?? EMPTY_UI;
  if (DOMAIN_KINDS.has(ref.kind)) return domainManifest(ref, data, view.domainStore ?? {}, ui);
  if (ref.kind === "homework") {
    const hw = data.homeworks.find((h) => h.ref.id === ref.id);
    return hw ? homeworkManifest(hw, data.courses.find(course => course.ref.id === hw.course.id)?.englishName) : null;
  }
  if (ref.kind === "course") {
    const c = data.courses.find((x) => x.ref.id === ref.id);
    return c ? courseManifest(c, data, ui) : null;
  }
  if (ref.kind === "cloud_node") {
    const node = cloudNodeView(data, ref.id, view.cloudDirs);
    return node ? cloudManifest(node, view.cloudFilter ?? ui.filter("filter")) : null;
  }
  if (ref.kind === "card") return cardManifest(data.card, view.cardAmount ?? ui.pill("amounts", "50"), ui.pill("txFilter", "all"));
  if (ref.kind === "schedule") {
    const key = domainCacheKey(ref, ui.pill);
    const cached = key ? view.domainStore?.[key] : undefined;
    const agenda = cached?.status === "error" ? { failed: ["课表"] } : cached?.data as CampusAgendaData | undefined;
    const semesters = teachingSemesters(view.domainStore?.["schedule:academic-calendar"]?.data);
    return scheduleManifest(data, ui.pill("weekSwitch", "0"), agenda, semesters);
  }
  return null;
}

export interface IfgoOption {
  id: string;
  ref: EntityRef;
  label: string;
  path?: string;
  sublabel?: string;
  prior: number;
}

function disambiguateSublabel(ref: EntityRef, data: PilotData): string | undefined {
  if (ref.kind === "homework") return data.homeworks.find((h) => h.ref.id === ref.id)?.course.label;
  if (ref.kind === "course") {
    const teacher = data.courses.find((c) => c.ref.id === ref.id)?.teacher;
    return teacher && teacher !== "—" ? teacher : undefined;
  }
  if (ref.kind === "cloud_node") {
    if (ref.id === data.cloud.ref.id) return data.cloud.course?.label ?? "清华云盘";
    const repo = (data.cloudRepos ?? []).find((r) => r.ref.id === ref.id);
    return repo?.course?.label ?? "清华云盘";
  }
  return undefined;
}

function finalizeOptions(
  raw: Array<IfgoOption | null | undefined>,
  src: EntityRef,
  data: PilotData,
  dirCache?: CloudDirCache,
  alwaysSublabel = false,
): IfgoOption[] {
  const seen = new Set<string>();
  const out: IfgoOption[] = [];
  for (const item of raw) {
    if (!item) continue;
    if (sameRef(item.ref, src)) continue;
    if (seen.has(item.id)) continue;
    if (!findManifest(item.ref, data, { cloudDirs: dirCache })) continue;
    seen.add(item.id);
    out.push({ ...item });
  }
  const counts = new Map<string, number>();
  for (const item of out) counts.set(item.label, (counts.get(item.label) ?? 0) + 1);
  return out.map((item) => {
    if (item.sublabel) return item;
    if (alwaysSublabel || (counts.get(item.label) ?? 0) > 1) {
      const sublabel = disambiguateSublabel(item.ref, data);
      return sublabel ? { ...item, sublabel } : item;
    }
    return item;
  });
}

const CARD_RE = /校园卡|饭卡|一卡通|圈存|余额|充值|咖啡/;
const SCHEDULE_RE = /课表|课程表|时间表|上课时间|习题课/;
const CLOUD_RE = /清华云盘|云盘|PDF|ZIP/;
const COURSE_MATERIAL_RE = /课件|讲义|大纲|课程主页|骨架代码|评分细则/;
const EXAM_RE = /期末考试|期中考试|考场安排|考场/;
const CLASSROOM_RE = /空教室|自习室|自习|[一二三四五六]教|旧经管|经管新楼|建华|建馆|理学院|伟伦楼|明理楼|FIT\s*楼|李兆基|蒙民伟|主楼|新清华学堂/;
const LOCATION_RE = /[一二三四五六]教|蒙民伟|主楼|新清华学堂|旧经管|经管新楼|建华|建馆|理学院|伟伦楼|明理楼|FIT\s*楼|李兆基|紫荆|南区\s*\d+\s*号楼|双清公寓|新斋|观畴园|清芬园|桃李园|丁香园|听涛园|芝兰园|玉树园|万人食堂|[南北西]馆|李文正馆|人文馆|美术馆|西体|综体|气膜馆/;
const DINING_RE = /观畴园|紫荆食堂|紫荆园|清芬园|桃李园|丁香园|听涛园|芝兰园|玉树园|万人食堂|食堂|咖啡/;
const DORM_LOC_RE = /紫荆(?:公寓)?\s*\d+\s*号楼|南区\s*\d+\s*号楼|双清公寓|新斋/;
const LIBRARY_RE = /图书馆|研讨间|[南北西]馆|李文正馆|人文馆|美术馆/;
const TIME_RE = /^(?:今[天日早晚]|明[天日早晚]|后天|本?周[一二三四五六日天][早中晚]?|\d{1,2}月\d{1,2}日)(?:\s*\d{1,2}:\d{2})?$/;
const WASHER_RE = /洗衣机|烘干机/;
const DORM_RE = /电费|宿舍/;
const REPORT_RE = /成绩单|绩点|\bGPA\b/i;
const XK_RE = /选课|补退选/;
const GITLAB_RE = /\bGitLab\b|仓库/i;
const MAIL_RE = /邮件|邮箱/;
const EXTHW_RE = /雨课堂|\bTUOJ\b/i;
const XIAODA_RE = /清小搭/;
const NETWORK_RE = /校园网/;
const FINANCE_RE = /发票|奖学金|助研津贴/;
const PHYSICAL_RE = /体测|西体|综体|气膜馆|体育场馆/;

/** 纯文字指针：只认具体实体名与单义系统概念，命中不到返回空数组，绝不硬塞第一份作业或第一门课 */
function textOptions(text: string, data: PilotData, src: EntityRef): IfgoOption[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  const lower = trimmed.toLowerCase();
  const srcCourseId = resolveCourseId(data, src);
  const scores = new Map<string, { ref: EntityRef; score: number }>();
  const add = (ref: EntityRef, score: number) => {
    if (sameRef(ref, src) || score <= 0) return;
    const key = `${ref.kind}:${ref.id}`;
    const prev = scores.get(key);
    if (!prev || score > prev.score) scores.set(key, { ref, score });
  };
  const containsName = (name: string | undefined, minLen = 2): boolean => {
    const n = name?.trim() ?? "";
    if (n.length < minLen || n === "—") return false;
    return lower.includes(n.toLowerCase());
  };

  for (const h of data.homeworks) {
    if (containsName(h.ref.label, 2)) {
      const boost = srcCourseId && h.course.id === srcCourseId ? 4 : 0;
      add(h.ref, 10 + h.ref.label.length + boost);
    }
  }
  for (const c of data.courses) {
    if (containsName(c.ref.label, 2)) add(c.ref, 12 + c.ref.label.length);
    else if (containsName(c.teacher, 2)) add(c.ref, 9 + c.teacher.length);
  }
  if (containsName(data.cloud.ref.label, 2)) add(data.cloud.ref, 10 + data.cloud.ref.label.length);
  for (const repo of data.cloudRepos ?? []) {
    const minLen = /^[A-Za-z0-9_\-\s]+$/.test(repo.name.trim()) ? 3 : 2;
    if (containsName(repo.name, minLen)) add(repo.ref, 10 + repo.name.length);
  }
  for (const child of data.cloud.children) {
    const stem = child.title.replace(/\.[a-z0-9]{1,6}$/i, "");
    if (containsName(child.title, 3) || containsName(stem, 3)) add(child.ref, 11 + child.title.length);
  }

  if (LOCATION_RE.test(trimmed)) add({ kind: "hub", id: "trace", label: `寻迹前往 ${trimmed}` }, 9);
  if (DINING_RE.test(trimmed) && (data.card.transactions.length > 0 || data.card.balance > 0)) add(data.card.ref, 7);
  if (DORM_LOC_RE.test(trimmed)) {
    add({ kind: "hub", id: "washer", label: "宿舍洗衣机" }, 7);
    add({ kind: "hub", id: "dorm", label: "宿舍电费与卫生" }, 6);
  }
  if (LIBRARY_RE.test(trimmed)) add({ kind: "hub", id: "bookings", label: "图书馆与研讨间预约", meta: { reservationRecords: false } }, 7);
  if (TIME_RE.test(trimmed)) {
    if (data.schedule.slots.length > 0 || data.schedule.agenda.length > 0) add(data.schedule.ref, 7);
    add({ kind: "hub", id: "deadlines", label: "重要事项与日历" }, 6);
    add({ kind: "op", id: "cal.add", label: "添加到日历" }, 5);
  }
  if (CARD_RE.test(trimmed) && (data.card.transactions.length > 0 || data.card.balance > 0)) add(data.card.ref, 6);
  if (SCHEDULE_RE.test(trimmed) && (data.schedule.slots.length > 0 || data.schedule.agenda.length > 0)) add(data.schedule.ref, 6);
  if (CLOUD_RE.test(trimmed) && (data.cloudConnected || data.cloud.children.length > 0)) add({ kind: "hub", id: "cloud_repos", label: "清华云盘" }, 6);
  if (EXAM_RE.test(trimmed)) add({ kind: "hub", id: "exams", label: "考试安排" }, 6);
  if (CLASSROOM_RE.test(trimmed)) add({ kind: "hub", id: "classrooms", label: "空教室查询" }, 6);
  if (WASHER_RE.test(trimmed)) add({ kind: "hub", id: "washer", label: "宿舍洗衣机" }, 7);
  if (DORM_RE.test(trimmed)) add({ kind: "hub", id: "dorm", label: "宿舍电费与卫生" }, 6);
  if (REPORT_RE.test(trimmed)) add({ kind: "hub", id: "report", label: "成绩单与 GPA" }, 6);
  if (XK_RE.test(trimmed)) add({ kind: "hub", id: "xk", label: "选课结果" }, 6);
  if (GITLAB_RE.test(trimmed)) add({ kind: "hub", id: "gitlab", label: "清华 GitLab" }, 6);
  if (MAIL_RE.test(trimmed)) add({ kind: "hub", id: "mail", label: "清华邮箱" }, 6);
  if (EXTHW_RE.test(trimmed)) add({ kind: "hub", id: "exthw", label: "雨课堂与 OJ 作业" }, 6);
  if (XIAODA_RE.test(trimmed)) add({ kind: "hub", id: "xiaoda", label: "清小搭" }, 6);
  if (NETWORK_RE.test(trimmed)) add({ kind: "hub", id: "network", label: "校园网" }, 6);
  if (FINANCE_RE.test(trimmed)) add({ kind: "hub", id: "finance", label: "财务与票据" }, 6);
  if (PHYSICAL_RE.test(trimmed)) add({ kind: "hub", id: "physical", label: "体测记录" }, 6);
  if (srcCourseId && COURSE_MATERIAL_RE.test(trimmed)) {
    const course = data.courses.find((c) => c.ref.id === srcCourseId);
    if (course) add(course.ref, 8);
  }

  const sorted = [...scores.values()].sort((a, b) => b.score - a.score);
  if (sorted.length === 0) return [];
  const topScore = sorted[0]!.score;
  const tiedTop = sorted.filter((x) => x.score === topScore);
  const picked = tiedTop.length > 4 ? tiedTop.slice(0, 6) : sorted.slice(0, 4);
  return picked.map((x, i) => ({
    id: `${x.ref.kind}:${x.ref.id}`,
    ref: x.ref,
    label: x.ref.label,
    prior: Math.max(0.15, 0.65 - i * 0.12),
  }));
}

function ambigOptions(label: string, data: PilotData, src: EntityRef): IfgoOption[] {
  const srcCourseId = resolveCourseId(data, src);
  const matches = pointerCatalog(data)
    .filter((r) => r.label === label && !sameRef(r, src))
    .sort((a, b) => {
      const sa = srcCourseId && resolveCourseId(data, a) === srcCourseId ? 0 : 1;
      const sb = srcCourseId && resolveCourseId(data, b) === srcCourseId ? 0 : 1;
      return sa - sb;
    });
  return matches.slice(0, 6).map((ref, i) => ({
    id: `${ref.kind}:${ref.id}`,
    ref,
    label: ref.label,
    sublabel: disambiguateSublabel(ref, data),
    prior: Math.max(0.2, 0.6 - i * 0.08),
  }));
}

export function ifgoOptions(src: EntityRef, ref: EntityRef, data: PilotData, dirCache?: CloudDirCache): IfgoOption[] {
  const push = (r: EntityRef | null | undefined, prior: number): IfgoOption | null =>
    r ? { id: `${r.kind}:${r.id}`, ref: r, label: r.label, prior } : null;

  if (ref.kind === "ambig") return finalizeOptions(ambigOptions(ref.label, data, src), src, data, dirCache, true);
  if (ref.kind === "text") return finalizeOptions(textOptions(ref.label, data, src), src, data, dirCache);
  if (ref.kind === "course") {
    const homeworks = data.homeworks
      .filter((h) => h.course.id === ref.id)
      .slice(0, 6)
      .map((h) => push(h.ref, h.submitted ? 0.25 : 0.45));
    return finalizeOptions([...homeworks, push(courseCloudRepo(ref.id, data), 0.35)], src, data, dirCache);
  }
  if (ref.kind === "homework") {
    const hw = data.homeworks.find((h) => h.ref.id === ref.id);
    if (!hw) return [];
    const siblings = data.homeworks
      .filter((h) => h.course.id === hw.course.id && h.ref.id !== hw.ref.id && !h.submitted)
      .slice(0, 3)
      .map((h) => push(h.ref, 0.35));
    const inAgenda = data.schedule.agenda.some((a) => a.ref?.kind === "homework" && a.ref.id === hw.ref.id);
    return finalizeOptions(
      [push(hw.course, 0.6), ...siblings, push(courseCloudRepo(hw.course.id, data), 0.32), inAgenda ? push(data.schedule.ref, 0.25) : null],
      src,
      data,
      dirCache,
    );
  }
  if (ref.kind === "cloud_node") {
    const node = cloudNodeView(data, ref.id, dirCache);
    if (!node) return [];
    const childOpts = node.children.slice(0, 4).map((c, i) => push(c.ref, Math.max(0.2, 0.42 - i * 0.06)));
    return finalizeOptions([push(node.course, 0.55), ...childOpts], src, data, dirCache);
  }
  if (ref.kind === "card") return [];
  if (ref.kind === "schedule") {
    const courseRefs = [
      ...data.schedule.agenda.map((a) => a.ref).filter((r): r is EntityRef => r?.kind === "course"),
      ...data.schedule.slots.map((s) => s.ref).filter((r): r is EntityRef => r?.kind === "course"),
    ];
    const hwRefs = data.schedule.agenda.map((a) => a.ref).filter((r): r is EntityRef => r?.kind === "homework");
    return finalizeOptions(
      [...hwRefs.slice(0, 2).map((r) => push(r, 0.45)), ...courseRefs.slice(0, 4).map((r) => push(r, 0.38))],
      src,
      data,
      dirCache,
    );
  }
  return [];
}
