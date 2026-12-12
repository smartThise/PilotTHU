import { SelectionVolunteers } from "./SelectionVolunteers.tsx";
import { formatCampusLocation, formatSemesterLabel, getUiLocale, ui, useUiLocale } from "@pilotthu/gui";
import "./selection.css";
import { useFogPresence } from "./fogPresence.ts";
import { campusFailureText, needsCampusSignIn, pilotFetch, reportPilotError } from "./diagnostics.ts";
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { solveStageCombinations, type StageComboObjective, type StageComboResult } from "./lib/selectionCombinations.ts";
import { estimateSelection, allowedSelectionFlags, externalSelectionCampus, isSportsSelectionCourse, selectionFlag, selectionPreferenceLimit, type SelectionFlag, type VolunteerCounts } from "./lib/selectionRules.ts";
import { formatSelectionClock, selectionBlock, selectionMeetings, selectionOverlap, matchingPeriods, SELECTION_PERIODS } from "./lib/selectionTime.ts";
import { SelectionWeek, type SelectionWeekItem } from "./SelectionWeek.tsx";
import { SelectionRating, SelectionStats } from "./SelectionStats.tsx";
import { formatSelectionWeeks } from "./selectionLabels.ts";
import { SMART_SELECTION_MODEL, smartSelectionMessages, validateSmartSelection } from "./lib/smartSelection.ts";

interface XkCourseRow {
  code: string;
  seq: string;
  name: string;
  englishName?: string;
  teacher: string;
  teacherId?: string;
  credit: number;
  timeText: string;
  englishTime?: string;
  dept?: string;
  englishDepartment?: string;
  category?: string;
  capacity?: number;
  remaining?: number;
  note?: string;
  englishNote?: string;
  room?: string;
  englishRoom?: string;
  origin?: string;
  feature?: string;
  englishFeature?: string;
  zy?: number;
  priorityVolunteer?: boolean;
  withdrawLocked?: boolean;
  generalGroup?: string;
  isQueue?: boolean;
  queuePosition?: number;
  queueTotal?: number;
  flag?: SelectionFlag;
  baseFlag?: SelectionFlag;
}

interface QueueCell {
  qCapacity: number;
  qRemaining: number;
  qQueue: number;
}

interface TrainingCourse { code: string; name: string; englishName?: string; attr: string; credits: number; group: string }
interface CourseSearchReply {
  ok?: boolean;
  value?: { rows?: Record<string, unknown>[]; page?: number; hasMore?: boolean; totalPages?: number; totalRows?: number; pageKind?: string };
}
interface SelectionResponse {
  ok?: boolean;
  code?: string;
  semester?: string;
  semesters?: string[];
  selected?: Record<string, unknown>[];
  candidates?: Record<string, unknown>[];
  levelTypes?: Record<string, string>;
  trainingPlan?: TrainingCourse[];
  missing?: string[];
}

class SelectionFeedback extends Error {}

const selectionMessage = (error: unknown, fallback: string) =>
  error instanceof SelectionFeedback ? error.message : ui(campusFailureText(error, fallback));

interface ReviewItem {
  rating?: number | string;
  comment?: string;
  semester?: string;
  user_name?: string;
  author?: string;
  score?: string;
  created_at?: string;
}
interface ReviewSummary { id?: string; name: string; teacher: string; count: number; avg: number; courseOnly?: boolean }
interface ReviewDetails {
  course?: string; teacher?: string; avg?: number; count?: number;
  source?: string; writeUrl?: string; reviews?: ReviewItem[];
  candidates?: Array<{ id?: string; course: string; teacher: string; count: number; avg?: number }>;
}
type ReviewQuery = { name: string; englishName?: string; teacher?: string; id?: string };
type SmartMode = "search" | "schedule";
type SmartResult = { courses: Array<{ course: XkCourseRow; reason: string }>; summary: string; suggestions: string[]; draft?: Draft };

const PLAN_KEY = "pilotthu.xk.plan.v1";
const STAGES_KEY = "pilotthu.xk.stages.v2";
const DRAFT_KEY = "pilotthu.xk.drafts.v1";
const FAVORITES_KEY = "pilotthu.xk.favorites.v1";
const BLOCK_KEY = "pilotthu.xk.blocked.v1";
type Draft = { id: string; title: string; semester: string; courses: XkCourseRow[] };
type OccupiedSlot = { semester: string; day: number; start: number; end: number; label: string };
type Browse = "training" | "catalog" | "available" | "required" | "elective" | "sports" | "selected" | "queue" | "reviews";
type Deck = "volunteers" | "preview" | "stage" | "solver" | "drafts" | "smart";
const FLAGS: Array<{ id: "bx" | "xx" | "rx" | "ty"; label: string }> = [
  { id: "bx", label: "必修" },
  { id: "xx", label: "限选" },
  { id: "rx", label: "任选" },
  { id: "ty", label: "体育" },
];
const DAYS = ["一", "二", "三", "四", "五", "六", "日"];
const PERIODS = [1, 2, 3, 4, 5, 6];
const GENERAL_GROUPS = [["TS1", "人文课组"], ["TS2", "社科课组"], ["TS3", "艺术课组"], ["TS4", "科学课组"]] as const;
const FEATURES = ["专题研讨课", "全外文授课", "外文授课比例≥50%", "外文教材", "实践课", "实验课", "挑战性学习",
  "文化素质核心课", "文化素质课", "新生研讨课", "混合式教学", "精品课", "认证外文课", "通识荣誉课", "通识选修课", "语言类", "通识英语", "公共英语"];
const EMPTY_PLAN: XkCourseRow[] = [];
const flagLabel = (flag: SelectionFlag) => FLAGS.find(item => item.id === flag)!.label;

function courseTitle(course: { name: string; englishName?: string }): string {
  return (getUiLocale() === "en-US" && course.englishName) || course.name;
}

function classTime(course: XkCourseRow): string {
  const english = getUiLocale() === "en-US";
  const timeText = (english && course.englishTime) || course.timeText;
  const room = (english && course.englishRoom) || course.room;
  if (!english) return [timeText, room && !timeText.endsWith(room) ? room : ""].filter(Boolean).join(" · ");
  const source = room && timeText.endsWith(room) ? timeText.slice(0, -room.length).trim() : timeText;
  const time = source.split(/[;；]/).map(entry => {
    const text = entry.trim();
    const code = /^([1-7])\s*[-–—]\s*([1-6])/.exec(text);
    const named = /^(?:周|星期)([一二三四五六日天])\s*第\s*([1-6])\s*大?节/.exec(text);
    const match = code ?? named;
    const day = code ? DAYS[Number(code[1]) - 1] : named?.[1] === "天" ? "日" : named?.[1];
    const prefix = match ? `${ui(`周${day}`)} · ${ui("第 {period} 大节", { period: match[2]! })}` : "";
    const suffix = text.slice(match?.[0].length ?? 0).trim().replace(/^[（(]([^）)]+)[）)]/,
      (_, weeks: string) => `(${formatSelectionWeeks(weeks)}) `).trim();
    return [prefix, suffix].filter(Boolean).join(suffix.startsWith("(") ? " " : " · ");
  }).filter(Boolean).join(" / ");
  return [time, room && formatCampusLocation(room)].filter(Boolean).join(" · ");
}

function courseFeatures(course: XkCourseRow): string {
  if (getUiLocale() !== "en-US") return course.feature ?? "";
  const tags = course.englishFeature?.split(/[;；]/).map(tag => tag.trim()).filter(Boolean) ?? [];
  return (tags.length ? tags : course.feature?.split(/[;；]/).map(tag => ui(tag.trim())).filter(Boolean) ?? []).join(" · ");
}

function courseDepartment(course: XkCourseRow): string {
  return (getUiLocale() === "en-US" && course.englishDepartment) || ui(course.dept ?? "");
}

function courseNote(course: XkCourseRow): string {
  return (getUiLocale() === "en-US" && course.englishNote) || course.note || "";
}

function courseCredits(credits: number): string {
  return credits === 1 ? ui("1 学分") : ui("{credits} 学分", { credits });
}

async function searchCourses(params: Record<string, unknown>, signal?: AbortSignal): Promise<CourseSearchReply> {
  try {
    const response = await pilotFetch("/__pilot/xk/search", {
      method: "POST", headers: { "Content-Type": "application/json" }, signal,
      body: JSON.stringify({ ...params, displayLocale: getUiLocale() }),
    });
    const reply = (await response.json()) as CourseSearchReply;
    if (reply.value?.pageKind === "unknown") reportPilotError("xk.search", "XK_RESPONSE_UNRECOGNIZED");
    return reply;
  } catch { return { ok: false }; }
}

function normalizeCourse(raw: Record<string, unknown>, idx: number): XkCourseRow {
  const code = String(raw.code ?? raw.kch ?? `c-${idx}`).trim();
  const seq = String(raw.seq ?? raw.kxh ?? "").trim();
  const name = String(raw.name ?? raw.kcm ?? raw.courseName ?? "未命名课程").trim();
  const englishName = [raw.englishName, raw.ywkcm, raw.kcywmc, raw.courseNameEn].find(
    value => typeof value === "string" && value.trim(),
  ) as string | undefined;
  const teacher = String(raw.teacher ?? raw.jsm ?? raw.zjjsxm ?? "").trim();
  const teacherId = raw.teacherId ?? raw.jsgh ?? raw.zjjsh ? String(raw.teacherId ?? raw.jsgh ?? raw.zjjsh) : undefined;
  const credit = Number(raw.credits ?? raw.credit ?? raw.xf ?? 0) || 0;
  const timeText = Array.isArray(raw.times)
    ? (raw.times as string[]).join("; ")
    : String(raw.time ?? raw.sksj ?? raw.timeText ?? "").trim();
  const dept = raw.dept ?? raw.kkdw ?? raw.department ? String(raw.dept ?? raw.kkdw ?? raw.department) : undefined;
  const category = String(raw.category || raw.attr || raw.typeLabel || raw.kcfl || raw.type || raw.typeCode || "") || undefined;
  const capacity = raw.cap ?? raw.krl ?? raw.capacity;
  const remaining = raw.rem ?? raw.kyl ?? raw.remaining;
  const zy = Number(raw.zy ?? String(raw.zyStr ?? "").match(/[123]/)?.[0] ?? 0);
  const flag = FLAGS.find(item => item.id === raw.flag || item.id === raw.typeCode)?.id ??
    ({ "006": "bx", "008": "xx", "007": "rx" } as const)[String(raw.typeCode ?? "") as "006" | "008" | "007"] ??
    (/必修|限选|任选|体育/.test(String(raw.typeLabel ?? "")) ? selectionFlag(String(raw.typeLabel), name) : undefined);
  const baseFlag = FLAGS.find(item => item.id === raw.baseFlag)?.id;
  return {
    code,
    seq,
    name,
    englishName: englishName?.trim(),
    teacher,
    teacherId,
    credit,
    timeText,
    englishTime: typeof raw.englishTime === "string" ? raw.englishTime.trim() : undefined,
    dept,
    englishDepartment: typeof raw.englishDepartment === "string" ? raw.englishDepartment.trim() : undefined,
    category,
    capacity: capacity !== undefined && capacity !== "" ? Number(capacity) : undefined,
    remaining: remaining !== undefined && remaining !== "" ? Number(remaining) : undefined,
    note: raw.note ?? raw.xkxzsm ? String(raw.note ?? raw.xkxzsm) : undefined,
    englishNote: typeof raw.englishNote === "string" ? raw.englishNote.trim() : undefined,
    room: typeof raw.room === "string" ? raw.room : undefined,
    englishRoom: typeof raw.englishRoom === "string" ? raw.englishRoom.trim() : undefined,
    origin: externalSelectionCampus(code),
    feature: typeof (raw.feature ?? raw.courseFeature) === "string" ? String(raw.feature ?? raw.courseFeature) : undefined,
    englishFeature: typeof raw.englishFeature === "string" ? raw.englishFeature.trim() : undefined,
    zy: zy >= 1 && zy <= 3 ? zy : undefined,
    priorityVolunteer: raw.priorityVolunteer === true,
    withdrawLocked: raw.withdrawLocked === true,
    generalGroup: GENERAL_GROUPS.find(([id, label]) => String(raw.tongshiGroup ?? raw.generalGroup ?? raw.rxklxm ?? "")
      .includes(label) || String(raw.tongshiGroup ?? raw.generalGroup ?? raw.rxklxm ?? "").toUpperCase() === id)?.[0],
    isQueue: raw.isQueue === true || raw.queue === true,
    queuePosition: typeof raw.myPos === "number" && raw.myPos > 0 ? raw.myPos : undefined,
    queueTotal: typeof raw.queueTotal === "number" && raw.queueTotal > 0 ? raw.queueTotal : undefined,
    flag,
    baseFlag,
  };
}

function courseKey(c: Pick<XkCourseRow, "code" | "seq">): string {
  return `${c.code}-${c.seq}`;
}

function sectionKey(c: Pick<XkCourseRow, "code" | "seq">): string {
  return courseKey({ code: c.code, seq: normalizeSequence(c.seq) });
}

function normalizeSequence(seq: string): string {
  return (seq || "0").replace(/^0+(?=\d)/, "");
}

function normalizeQueueMap(map: Record<string, QueueCell>) {
  return Object.fromEntries(Object.entries(map).map(([key, value]) => [
    key.replace(/[_-](\d+)$/, (_, seq: string) => "_" + normalizeSequence(seq)), value,
  ]));
}

function loadPlans(): Record<string, XkCourseRow[]> {
  try {
    const stored = localStorage.getItem(STAGES_KEY);
    if (stored) {
      const value = JSON.parse(stored);
      if (value && typeof value === "object" && !Array.isArray(value)) return value;
    }
    const raw = localStorage.getItem(PLAN_KEY);
    const arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr) && arr.length ? { legacy: arr } : {};
  } catch {
    return {};
  }
}

function loadDrafts(): Draft[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(DRAFT_KEY) ?? "[]");
    return Array.isArray(value) ? value.filter((x): x is Draft => x && typeof x.id === "string" && typeof x.title === "string" && typeof x.semester === "string" && Array.isArray(x.courses)) : [];
  } catch { return []; }
}

function loadOccupied(): OccupiedSlot[] {
  try {
    const data: unknown = JSON.parse(localStorage.getItem(BLOCK_KEY) ?? "[]");
    return Array.isArray(data) ? data.flatMap(slot => {
      if (typeof slot?.semester !== "string" || slot.day < 1 || slot.day > 7 || typeof slot.label !== "string") return [];
      const [start, end] = Number.isInteger(slot.start) && Number.isInteger(slot.end) ? [slot.start, slot.end] :
        SELECTION_PERIODS[Number(slot.period) - 1] ?? [];
      return start >= 0 && end <= 1440 && end > start ? [{ semester: slot.semester, day: slot.day, start, end, label: slot.label }] : [];
    }) : [];
  } catch { return []; }
}

function TrainingOfferings({ courses, semester, covered, staged, planRatings, renderStats, onOffers, onReview, onDetails, onStage, onSearch }: {
  courses: TrainingCourse[];
  semester: string;
  covered: ReadonlySet<string>;
  staged: ReadonlySet<string>;
  planRatings: Record<string, ReviewSummary>;
  renderStats: (course: XkCourseRow) => React.ReactNode;
  onOffers: (code: string, courses: XkCourseRow[]) => void;
  onReview: (query: ReviewQuery) => void;
  onDetails: (course: XkCourseRow) => void;
  onStage: (courses: XkCourseRow[]) => void;
  onSearch: (code: string) => void;
}) {
  const [filter, setFilter] = useState("all");
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [offers, setOffers] = useState<Record<string, XkCourseRow[]>>({});
  const [loading, setLoading] = useState<Record<string, boolean>>({});
  const [checked, setChecked] = useState<Record<string, XkCourseRow>>({});
  const selectedOffers = Object.values(checked).filter(course => !staged.has(courseKey(course)));
  const relevant = courses.filter(course => filter === "required" ? /必修/.test(course.attr) :
    filter === "open" ? !covered.has(course.code) : filter === "covered" ? covered.has(course.code) : true);
  const groupNames = [...new Set(relevant.map(course => course.group))];
  const credits = (items: TrainingCourse[]) => items.reduce((sum, c) => sum + c.credits, 0);
  const coveredCourses = courses.filter(course => covered.has(course.code));
  const filterOptions = [
    ["all", "全部", courses.length], ["open", "待选", courses.length - coveredCourses.length],
    ["required", "仅必修", courses.filter(c => /必修/.test(c.attr)).length], ["covered", "已覆盖", coveredCourses.length],
  ] as const;
  const load = async (code: string) => {
    if (loading[code]) return;
    setLoading(prev => ({ ...prev, [code]: true }));
    const result = await searchCourses({ semester, page: 1, kch: code });
    setLoading(prev => ({ ...prev, [code]: false }));
    if (result.ok && result.value && result.value.pageKind !== "unknown") {
      const rows = (result.value.rows ?? []).map(normalizeCourse);
      setOffers(prev => ({ ...prev, [code]: rows }));
      onOffers(code, rows);
    }
  };
  return <div className="pilot-xk-training">
    <div className="xk-training-progress xk-surface">
      <header><strong>{ui("培养方案覆盖 {covered}/{total} 学分", { covered: credits(coveredCourses), total: credits(courses) })}
        {" · "}{coveredCourses.length}/{courses.length} {ui("门课")}</strong>
        <b>{Math.round(100 * credits(coveredCourses) / (credits(courses) || 1))}%</b></header>
      <progress aria-label={ui("培养方案覆盖情况")} max={credits(courses) || 1} value={credits(coveredCourses)} />
      <div className="xk-plan-filter">{filterOptions.map(([id, label, count]) => <button type="button"
        key={id} aria-pressed={filter === id} onClick={() => setFilter(id)}>{ui(label)} · {count}</button>)}</div>
    </div>
    {selectedOffers.length > 0 && <div className="pv-row pilot-xk-batch">
      <button type="button" className="pt-btn" onClick={() => { onStage(selectedOffers); setChecked({}); }}>{ui("加入暂存箱（{count} 个班次）", { count: selectedOffers.length })}</button>
      <button type="button" className="pilot-tool" onClick={() => setChecked({})}>{ui("清除勾选")}</button>
    </div>}
    <div className="xk-plan-groups">
      {groupNames.map(group => {
        const grouped = courses.filter(course => course.group === group);
        return <section key={group} className="xk-training-group">
        <h3>{group ? ui(group) : ui("其他课程")} <small>{credits(grouped.filter(course => covered.has(course.code)))}/{credits(grouped)} {ui("学分")}</small></h3>
        <div className="xk-plan-group-list xk-surface">
        {relevant.filter(course => course.group === group).map((course, index) => {
        const open = Boolean(expanded[course.code]);
        const rows = offers[course.code];
        const title = courseTitle({ ...course, englishName: rows?.find(row => row.englishName)?.englishName ?? course.englishName });
        const rating = planRatings[`plan-${course.code}`];
        const stagedCount = [...staged].filter(id => id.startsWith(course.code + "-")).length;
        return <div key={`${course.code}:${course.group}:${index}`} className="pilot-xk-training-course">
          <div className="xk-plan-row">
            <span aria-hidden="true" className="xk-plan-mark" data-covered={covered.has(course.code)}>{covered.has(course.code) ? "✓" : "○"}</span>
            <div>
              <strong>{title}</strong>
              <div className="xk-plan-row-meta">
                <span className="xk-code">{course.code}</span><span className="xk-tag">{ui(course.attr)}</span>
                <span>{ui("{credits} 学分", { credits: course.credits })}</span>
                {covered.has(course.code) && <span className="xk-tag" data-tone="green">{ui("已覆盖")}</span>}
                {stagedCount > 0 && <span className="xk-tag" data-tone="blue">{ui("已暂存 {count} 班", { count: stagedCount })}</span>}
              </div>
            </div>
            <div className="xk-row-tools">
              {rating && <SelectionRating avg={rating.avg} count={rating.count} onClick={() => onReview({ name: course.name, id: rating.id })} />}
              <button className="xk-small" type="button" aria-expanded={open} aria-label={`${title} ${open ? ui("收起") : ui("查班次")}`} onClick={() => {
                setExpanded(previous => ({ ...previous, [course.code]: !open }));
                if (!open && !rows) void load(course.code);
              }}>{open ? ui("收起") : ui("查班次")}</button>
            </div>
          </div>
          {open && <div className="pilot-xk-offerings">
            {loading[course.code] ? <p className="pv-empty">{ui("正在读取班次…")}</p> : rows ? (
              rows.length ? rows.map(row => {
                const key = courseKey(row);
                const inPlan = staged.has(key);
                const sectionRating = planRatings[key];
                return <div className="xk-offer-row" key={key}>
                  <div className="pv-toolbar">
                  <label className="pilot-check">
                    <input type="checkbox" disabled={inPlan} checked={inPlan || !!checked[key]} onChange={e => {
                      const checkedNow = e.target.checked;
                      setChecked(previous => {
                        const next = { ...previous };
                        if (checkedNow) next[key] = row;
                        else delete next[key];
                        return next;
                      });
                    }} />
                    <span>{[row.seq, row.teacher, classTime(row)].filter(Boolean).join(" · ")}</span>
                  </label>
                  {sectionRating && <SelectionRating avg={sectionRating.avg} count={sectionRating.count} onClick={() =>
                    onReview({ name: row.name, teacher: row.teacher, id: sectionRating.id })} />}
                  <button type="button" className="xk-small" onClick={() => onDetails(row)}>{ui("简介")}</button>
                  </div>
                  {renderStats(row)}
                </div>;
              }) : <p className="pv-empty">{ui("本学期暂无班次")}</p>
            ) : <button className="pilot-tool" type="button" onClick={() => void load(course.code)}>{ui("刷新班次")}</button>}
            <button type="button" className="pilot-tool" onClick={() => onSearch(course.code)}>{ui("在开课查询打开")}</button>
          </div>}
        </div>;
        })}
        </div>
        </section>;
      })}
    </div>
  </div>;
}

export function PilotXkView({
  isReal,
  refreshKey,
  onNeedLogin,
  onToast,
}: {
  isReal: boolean;
  refreshKey?: number;
  onNeedLogin?: () => void;
  onToast: (msg: string) => void;
}) {
  const locale = useUiLocale();
  const [browse, setBrowse] = useState<Browse>("training");
  const [weekdaysOnly, setWeekdaysOnly] = useState(() => localStorage.getItem("pilotthu.xk.weekdaysOnly") === "1");
  const [onlyFavorites, setOnlyFavorites] = useState(false);
  const [favorites, setFavorites] = useState<Record<string, XkCourseRow[]>>(() => {
    try { return JSON.parse(localStorage.getItem(FAVORITES_KEY) ?? "{}") as Record<string, XkCourseRow[]>; }
    catch { return {}; }
  });
  const [minReviews, setMinReviews] = useState("");
  const [minRating, setMinRating] = useState("");
  const [volunteerFeedback, setVolunteerFeedback] = useState("");
  useEffect(() => { localStorage.setItem(FAVORITES_KEY, JSON.stringify(favorites)); }, [favorites]);
  useEffect(() => { localStorage.setItem("pilotthu.xk.weekdaysOnly", weekdaysOnly ? "1" : "0"); }, [weekdaysOnly]);
  const [deck, setDeck] = useState<Deck>("preview");
  const [split, setSplit] = useState(() => {
    try { return Math.min(56, Math.max(32, Number(localStorage.getItem("pilotthu.xk.split") ?? 42) || 42)); }
    catch { return 42; }
  });
  const [mobilePane, setMobilePane] = useState<"browse" | "manage">("browse");
  const [previewMode, setPreviewMode] = useState<"selected" | "stage" | "custom">("selected");
  const [previewLabel, setPreviewLabel] = useState("");
  const [semester, setSemester] = useState("");
  const semesterRef = useRef(semester);
  semesterRef.current = semester;
  const [semesters, setSemesters] = useState<string[]>([]);
  const [selected, setSelected] = useState<XkCourseRow[]>([]);
  const [trainingPlan, setTrainingPlan] = useState<TrainingCourse[]>([]);
  const [searched, setSearched] = useState(false);
  const [levelTypes, setLevelTypes] = useState<Record<string, string>>({});
  const [stages, setStages] = useState(loadPlans);
  const plan = stages[semester || "legacy"] ?? EMPTY_PLAN;
  const setPlan = useCallback((update: XkCourseRow[] | ((previous: XkCourseRow[]) => XkCourseRow[])) => {
    const key = semester || "legacy";
    setStages(previous => ({ ...previous, [key]: typeof update === "function" ? update(previous[key] ?? EMPTY_PLAN) : update }));
  }, [semester]);
  const [drafts, setDrafts] = useState<Draft[]>(loadDrafts);
  const [draftName, setDraftName] = useState("");
  const [required, setRequired] = useState<string[]>([]);
  const [minCredits, setMinCredits] = useState(0);
  const [maxCredits, setMaxCredits] = useState(0);
  const [avoidEarly, setAvoidEarly] = useState(false);
  const [avoidLate, setAvoidLate] = useState(false);
  const [onlyFeasible, setOnlyFeasible] = useState(false);
  const [freeWeekdays, setFreeWeekdays] = useState<number[]>([]);
  const [objective, setObjective] = useState<StageComboObjective>("balanced");
  const [occupied, setOccupied] = useState<OccupiedSlot[]>(loadOccupied);
  const [blockDay, setBlockDay] = useState(1);
  const [blockStart, setBlockStart] = useState("08:00");
  const [blockEnd, setBlockEnd] = useState("09:35");
  const [blockLabel, setBlockLabel] = useState("");
  const [combinations, setCombinations] = useState<StageComboResult | null>(null);
  const [preview, setPreview] = useState<XkCourseRow[] | null>(null);

  const [query, setQuery] = useState("");
  const [queryField, setQueryField] = useState<"name" | "teacher" | "code">("name");
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [focusKey, setFocusKey] = useState("");
  const [choices, setChoices] = useState<Record<string, { flag: SelectionFlag; zy: number }>>({});
  const [reviewSummaries, setReviewSummaries] = useState<Record<string, ReviewSummary>>({});
  const [trainingOffers, setTrainingOffers] = useState<Record<string, XkCourseRow[]>>({});
  const [reviewTarget, setReviewTarget] = useState<ReviewQuery | null>(null);
  const [reviewDetails, setReviewDetails] = useState<ReviewDetails | null>(null);
  const reviewPresence = useFogPresence(reviewTarget);
  const [smartQuery, setSmartQuery] = useState("");
  const [smartPreference, setSmartPreference] = useState(() => {
    try { return localStorage.getItem("pilotthu.xk.preference") ?? ""; } catch { return ""; }
  });
  const [smartBusy, setSmartBusy] = useState<SmartMode | null>(null);
  const [smartResult, setSmartResult] = useState<SmartResult | null>(null);
  const [smartDone, setSmartDone] = useState(false);
  const [suggestions, setSuggestions] = useState<ReviewSummary[]>([]);
  const [kcm, setKcm] = useState("");
  const [teacher, setTeacher] = useState("");
  const [kch, setKch] = useState("");
  const [weekdays, setWeekdays] = useState<number[]>([]);
  const [excludeDays, setExcludeDays] = useState(false);
  const weekday = !excludeDays && weekdays.length === 1 ? String(weekdays[0]) : "";
  const [section, setSection] = useState("");
  const [onlyAvailable, setOnlyAvailable] = useState(false);
  const [gradAvail, setGradAvail] = useState(false);
  const [department, setDepartment] = useState("");
  const [grade, setGrade] = useState("");
  const [generalGroup, setGeneralGroup] = useState("");
  const [feature, setFeature] = useState("");
  const [creditFilter, setCreditFilter] = useState("");
  const [conflictFilter, setConflictFilter] = useState("");
  const [sortBy, setSortBy] = useState("");
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState<number | undefined>(undefined);
  const [totalRows, setTotalRows] = useState<number | undefined>(undefined);
  const [hasMore, setHasMore] = useState(false);
  const [rows, setRows] = useState<XkCourseRow[]>([]);
  const [queueMap, setQueueMap] = useState<Record<string, QueueCell>>({});
  const [queuePhase, setQueuePhase] = useState<boolean | null>(null);
  const [volunteers, setVolunteers] = useState<Record<string, VolunteerCounts>>({});
  const [enrolledBusy, setEnrolledBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const [queueBusy, setQueueBusy] = useState(false);
  const [readError, setReadError] = useState<{ text: string; signIn?: boolean } | null>(null);

  const [activeCourse, setActiveCourse] = useState<XkCourseRow | null>(null);
  const coursePresence = useFogPresence(activeCourse);
  const displayCourse = coursePresence.content;
  const [detailText, setDetailText] = useState<string>("");
  const [courseReviews, setCourseReviews] = useState<{ avg?: unknown; count?: number; reviews: ReviewItem[] } | null>(null);
  const [pickFlag, setPickFlag] = useState<"bx" | "xx" | "rx" | "ty">("rx");
  const [pickZy, setPickZy] = useState(1);
  const [actionBusy, setActionBusy] = useState(false);
  const actionInFlight = useRef(false);
  const [submissionStatus, setSubmissionStatus] = useState("");

  const [reviewQuery, setReviewQuery] = useState("");
  const [reviewTeacher, setReviewTeacher] = useState("");
  const [reviewResult, setReviewResult] = useState<{ course?: string; teacher?: string; avg?: unknown; count?: number; reviews?: ReviewItem[]; candidates?: Array<{ course: string; teacher: string; count: number }> } | null>(null);
  const flagOf = useCallback((course: XkCourseRow): SelectionFlag => {
    const rawSection = `${course.code}_${course.seq || "0"}`;
    const exact = levelTypes[rawSection] ?? levelTypes[`${course.code}_${normalizeSequence(course.seq)}`] ?? levelTypes[course.code];
    const planned = trainingPlan.find(item => item.code === course.code)?.attr;
    if (isSportsSelectionCourse(course.name, course.dept, exact, planned, course.category, course.flag, course.baseFlag)) return "ty";
    return course.baseFlag && course.baseFlag !== "ty" ? course.baseFlag :
      selectionFlag(planned || exact || course.category || course.flag, course.name);
  }, [levelTypes, trainingPlan]);
  const importRef = useRef<HTMLInputElement>(null);
  const selectionLoad = useRef(0);
  const searchLoad = useRef(0);
  const detailLoad = useRef(0);
  const searchController = useRef<AbortController | null>(null);
  const resultsRef = useRef<HTMLDivElement>(null);
  const workspaceRef = useRef<HTMLDivElement>(null);
  const smartController = useRef<AbortController | null>(null);

  useEffect(() => {
    try {
      localStorage.setItem(STAGES_KEY, JSON.stringify(stages));
    } catch {
      /* ignore */
    }
  }, [stages]);
  useEffect(() => {
    try { localStorage.setItem(DRAFT_KEY, JSON.stringify(drafts)); } catch { /* private storage unavailable */ }
  }, [drafts]);
  useEffect(() => {
    try { localStorage.setItem(BLOCK_KEY, JSON.stringify(occupied)); } catch { /* private storage unavailable */ }
  }, [occupied]);
  useEffect(() => { setCombinations(null); }, [plan, selected, required, minCredits, maxCredits, avoidEarly, avoidLate, onlyFeasible, freeWeekdays, objective, occupied]);

  const bootstrap = useCallback(async (targetSem?: string) => {
    if (!isReal) {
      setReadError({ text: ui("离线演示模式仅支持本地备选课表") });
      return;
    }
    const generation = ++selectionLoad.current;
    ++searchLoad.current;
    searchController.current?.abort();
    setLoading(false);
    setEnrolledBusy(true);
    setReadError(null);
    const qs = new URLSearchParams({ ...(targetSem ? { semester: targetSem } : {}), ...(locale === "en-US" ? { locale } : {}) });
    const res = await pilotFetch(`/__pilot/xk/bootstrap${qs.size ? `?${qs}` : ""}`)
      .then((x) => x.json() as Promise<SelectionResponse>)
      .catch(() => ({ ok: false as const }));
    if (generation !== selectionLoad.current) return;
    setEnrolledBusy(false);
    if (!res.ok) {
      setReadError({ text: ui(campusFailureText(res, "选课服务暂不可用")), signIn: needsCampusSignIn(res) });
      return;
    }
    if (res.semester) {
      const resolved = res.semester;
      setSemester(resolved);
      if (!targetSem) setStages(previous => {
        if (!previous.legacy?.length) return previous;
        const { legacy, ...terms } = previous;
        return { ...terms, [resolved]: [...new Map([...(terms[resolved] ?? []), ...legacy].map(course => [courseKey(course), course])).values()] };
      });
      void pilotFetch("/__pilot/xk/queue", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ semester: resolved, codes: [] }),
      }).then(response => response.json()).then(reply => {
        if (generation !== selectionLoad.current || !reply.ok) return;
        if (typeof reply.value?.phase === "boolean") setQueuePhase(reply.value.phase);
        if (reply.value?.map) setQueueMap(previous => ({ ...previous, ...normalizeQueueMap(reply.value.map) }));
      }).catch(() => undefined);
    }
    if (Array.isArray(res.semesters)) setSemesters(res.semesters);
    setSelected([...(res.selected ?? []), ...(res.candidates ?? []).map(row => ({ ...row, isQueue: true }))].map(normalizeCourse));
    setTrainingPlan(res.trainingPlan ?? []);
    setLevelTypes(res.levelTypes ?? {});
  }, [isReal, locale]);

  useEffect(() => {
    void bootstrap(semesterRef.current || undefined);
  }, [bootstrap, refreshKey]);

  const readSelectedSnapshot = async (term: string, strict = false) => {
    const generation = selectionLoad.current;
    const qs = new URLSearchParams({ semester: term, scope: "selected", locale });
    const response = await pilotFetch(`/__pilot/xk/bootstrap?${qs}`);
    const reply = await response.json() as SelectionResponse;
    if (!reply.ok) throw new SelectionFeedback(ui(campusFailureText(reply, "无法刷新已选课程")));
    if (semesterRef.current !== term || generation !== selectionLoad.current) {
      if (strict) throw new SelectionFeedback(ui("学期已切换，提交已暂停。"));
      return [];
    }
    const snapshot = [...(reply.selected ?? []), ...(reply.candidates ?? []).map(row => ({ ...row, isQueue: true }))].map(normalizeCourse);
    setSelected(snapshot);
    return snapshot;
  };

  const runSearch = useCallback(async (targetPage = 1, courseCode?: string, scanReviews = false) => {
    if (!isReal || !semester) return;
    const generation = ++searchLoad.current;
    searchController.current?.abort();
    const controller = new AbortController();
    searchController.current = controller;
    setLoading(true);
    setReadError(null);
    const text = query.trim();
    const codeLike = /^(?=.*\d)[\w-]{5,}$/i.test(text);
    const inferredCode = codeLike ? text.replace(/[-–]\d+$/, "") : "";
    const params = {
      semester: semester || undefined,
      page: targetPage,
      ...(courseCode ? { kch: courseCode } : {
        kcm: kcm.trim() || (!codeLike && queryField === "name" ? text : ""),
        teacher: teacher.trim() || (queryField === "teacher" ? text : ""),
        kch: kch.trim() || (queryField === "code" ? text : inferredCode), weekday, section,
        onlyAvailable: onlyAvailable || browse === "available", gradAvail,
        department: department.trim() || (browse === "sports" ? "072" : ""), grade, rxklxm: generalGroup, kctsm: feature,
      }),
    };
    let res = await searchCourses(params, controller.signal);
    if (!controller.signal.aborted && targetPage === 1 && !courseCode && text && !codeLike && queryField === "name" &&
      !kcm.trim() && !teacher.trim() && res.ok && res.value?.pageKind !== "unknown" && !res.value?.rows?.length) {
      res = await searchCourses({ ...params, kcm: "", teacher: text }, controller.signal);
    }
    let matchedPage = targetPage;
    if (scanReviews) {
      for (let attempt = 0; attempt < 5 && res.ok && res.value?.pageKind !== "unknown" && res.value?.rows?.length; attempt++) {
        const courses = res.value.rows.map(normalizeCourse);
        const summary = await pilotFetch("/__pilot/xk/review-summaries", {
          method: "POST", headers: { "Content-Type": "application/json" }, signal: controller.signal,
          body: JSON.stringify({ courses: courses.map(item => ({ id: courseKey(item), name: item.name, teacher: item.teacher })) }),
        }).then(response => response.json()).catch(() => null) as { ok?: boolean; value?: { matches?: Record<string, ReviewSummary> } } | null;
        if (generation !== searchLoad.current || controller.signal.aborted) return;
        if (!summary?.ok) break;
        const matches = summary.value?.matches ?? {};
        setReviewSummaries(previous => ({ ...previous, ...matches }));
        if (courses.some(course => {
          const rating = matches[courseKey(course)];
          return (!minReviews || (rating?.count ?? 0) >= Number(minReviews)) && (!minRating || (rating?.avg ?? 0) >= Number(minRating));
        })) break;
        if (attempt === 4 || !(res.value.totalPages ? matchedPage < res.value.totalPages : res.value.hasMore)) break;
        const next = await searchCourses({ ...params, page: matchedPage + 1 }, controller.signal);
        if (!next.ok || next.value?.pageKind === "unknown" || !next.value?.rows?.length) break;
        matchedPage++;
        res = next;
      }
    }
    if (generation !== searchLoad.current || controller.signal.aborted) return;
    setLoading(false);
    if (!res.ok || !res.value || res.value.pageKind === "unknown" || (targetPage > 1 && !res.value.rows?.length)) {
      setReadError({ text: ui(targetPage > 1 ? "此页未能加载，已保留原页。" : "课程检索失败，请重试。") });
      return;
    }
    setRows((res.value.rows ?? []).map(normalizeCourse));
    setSearched(true);
    setPage(res.value.page ?? matchedPage);
    setHasMore(res.value.totalPages ? matchedPage < res.value.totalPages : Boolean(res.value.hasMore));
    setTotalPages(res.value.totalPages);
    setTotalRows(res.value.totalRows);
  }, [isReal, semester, query, queryField, kcm, teacher, kch, weekday, section, onlyAvailable, gradAvail, department, grade, generalGroup, feature, browse, minReviews, minRating]);

  const termFavorites = favorites[semester] ?? EMPTY_PLAN;
  const isFavorite = (course: XkCourseRow) => termFavorites.some(item => sectionKey(item) === sectionKey(course));
  const toggleFavorite = (course: XkCourseRow) => {
    if (!semester) return;
    setFavorites(previous => {
      const current = previous[semester] ?? [];
      return { ...previous, [semester]: current.some(item => sectionKey(item) === sectionKey(course))
        ? current.filter(item => sectionKey(item) !== sectionKey(course)) : [...current, course] };
    });
  };
  const browsingCatalog = !["training", "selected", "queue", "reviews"].includes(browse) || browse === "training" && !trainingPlan.length;
  useEffect(() => {
    if (!browsingCatalog || !semester || enrolledBusy) return;
    const timer = window.setTimeout(() => { void runSearch(); }, 400);
    return () => { window.clearTimeout(timer); searchController.current?.abort(); };
  }, [browsingCatalog, semester, enrolledBusy, runSearch, weekdays, excludeDays]);

  const readReviewSummaries = useCallback(async (
    items: Array<{ id: string; name: string; teacher?: string; courseOnly?: boolean }>, keywords = "", signal?: AbortSignal,
  ) => {
    try {
      const response = await pilotFetch("/__pilot/xk/review-summaries", {
        method: "POST", headers: { "Content-Type": "application/json" }, signal,
        body: JSON.stringify({ query: keywords, courses: items.slice(0, 60) }),
      });
      const reply = await response.json() as { ok?: boolean; value?: { matches?: Record<string, ReviewSummary>; suggestions?: ReviewSummary[] } };
      if (reply.ok && !signal?.aborted) return reply.value;
    } catch { /* Selection remains available with the public review site offline. */ }
  }, []);
  useEffect(() => {
    if (!semester || !trainingPlan.length) return;
    const controller = new AbortController();
    const items = trainingPlan.map(course => ({ id: `plan-${course.code}`, name: course.name, courseOnly: true }));
    void (async () => {
      for (let start = 0; start < items.length && !controller.signal.aborted; start += 60) {
        const result = await readReviewSummaries(items.slice(start, start + 60), "", controller.signal);
        if (result?.matches && !controller.signal.aborted) setReviewSummaries(previous => ({ ...previous, ...result.matches }));
      }
    })();
    return () => controller.abort();
  }, [semester, trainingPlan, readReviewSummaries]);
  useEffect(() => {
    if (!semester) return;
    const controller = new AbortController();
    const pool = [...(browsingCatalog ? rows : []), ...Object.values(trainingOffers).flat(), ...selected, ...plan];
    const unique = [...new Map(pool.map(course => [courseKey(course), course])).values()];
    const timer = window.setTimeout(() => {
      void readReviewSummaries(unique.map(course => ({ id: courseKey(course), name: course.name, teacher: course.teacher })),
        browsingCatalog ? query : "", controller.signal).then(result => {
        if (!result || controller.signal.aborted) return;
        if (result.matches) setReviewSummaries(previous => ({ ...previous, ...result.matches }));
        setSuggestions(result.suggestions ?? []);
      });
    }, 180);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [browsingCatalog, semester, rows, trainingOffers, selected, plan, query, readReviewSummaries]);

  useEffect(() => {
    try { localStorage.setItem("pilotthu.xk.preference", smartPreference); } catch { /* Private storage unavailable. */ }
  }, [smartPreference]);
  useEffect(() => () => { smartController.current?.abort(); }, [semester]);

  useEffect(() => {
    if (!reviewTarget) return;
    const controller = new AbortController();
    setReviewDetails(null);
    const query = new URLSearchParams({ course: reviewTarget.name, teacher: reviewTarget.teacher ?? "" });
    if (reviewTarget.id) query.set("id", reviewTarget.id);
    void pilotFetch(`/__pilot/xk/reviews?${query}`, { signal: controller.signal }).then(res => res.json()).then(reply => {
      if (!controller.signal.aborted) setReviewDetails(reply.ok ? reply.value ?? { reviews: [] } : { reviews: [] });
    }).catch(() => { if (!controller.signal.aborted) setReviewDetails({ reviews: [] }); });
    return () => controller.abort();
  }, [reviewTarget]);

  useEffect(() => {
    try { localStorage.setItem("pilotthu.xk.split", String(split)); } catch { /* Private storage unavailable. */ }
  }, [split]);

  useEffect(() => {
    if (!focusKey || !resultsRef.current) return;
    const row = Array.from(resultsRef.current.querySelectorAll<HTMLElement>("[data-course-key]")).find(item => item.dataset.courseKey === focusKey);
    row?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [rows, focusKey, browse, mobilePane]);

  const refreshQueue = useCallback(async (targets: XkCourseRow[], showToast = true) => {
    const codes = [...new Set(targets.map((c) => c.code).filter(Boolean))].slice(0, 40);
    if (codes.length === 0) return;
    setQueueBusy(true);
    const generation = selectionLoad.current;
    const res = await pilotFetch("/__pilot/xk/queue", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ semester: semester || undefined, codes }),
    })
      .then((x) => x.json() as Promise<{ ok?: boolean; value?: { phase?: boolean; map?: Record<string, QueueCell> }; message?: string }>)
      .catch(() => ({ ok: false as const, message: "队列查询失败" }));
    setQueueBusy(false);
    if (generation !== selectionLoad.current) return;
    if (res.ok && res.value?.map) {
      setQueueMap((prev) => ({ ...prev, ...normalizeQueueMap(res.value!.map!) }));
      if (typeof res.value.phase === "boolean") setQueuePhase(res.value.phase);
      if (showToast) onToast("已更新实时余量与排队人数");
    }
  }, [semester, onToast]);

  useEffect(() => {
    if (queuePhase !== true || !semester || enrolledBusy) return;
    const targets = [...(browsingCatalog ? rows : []), ...Object.values(trainingOffers).reverse().flat(), ...selected, ...plan];
    if (!targets.length) return;
    const timer = window.setTimeout(() => void refreshQueue(targets, false), 120);
    return () => window.clearTimeout(timer);
  }, [queuePhase, semester, enrolledBusy, browsingCatalog, rows, trainingOffers, selected, plan, refreshQueue]);

  const readVolunteer = useCallback(async (targets: XkCourseRow[], force = false) => {
    if (!semester || queuePhase !== false) return;
    const unique = [...new Map(targets.map(course => [courseKey(course), course])).values()].slice(0, 40);
    if (!unique.length) return;
    const generation = selectionLoad.current;
    try {
      const res = await pilotFetch("/__pilot/xk/volunteer", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ semester, force, courses: unique.map(c => ({
          code: c.code, seq: c.seq, dept: c.dept, sports: flagOf(c) === "ty",
        })) }),
      });
      const reply = (await res.json()) as { ok?: boolean; value?: Record<string, VolunteerCounts> };
      if (generation === selectionLoad.current && reply.ok && reply.value) {
        setVolunteers(previous => ({ ...previous, ...reply.value }));
        return reply.value;
      }
    } catch { /* Diagnostics records request failures. */ }
  }, [semester, queuePhase, flagOf]);
  useEffect(() => {
    void readVolunteer([...(browsingCatalog ? rows : []), ...Object.values(trainingOffers).reverse().flat(), ...selected, ...plan]);
  }, [browsingCatalog, trainingOffers, rows, plan, selected, readVolunteer]);
  const stageCourse = (course: XkCourseRow, preference?: { flag: SelectionFlag; zy: number }): XkCourseRow => {
    const baseFlag = flagOf(course);
    const flag = preference?.flag ?? course.flag ?? baseFlag;
    return { ...course, baseFlag, flag: allowedSelectionFlags(baseFlag).includes(flag) ? flag : baseFlag,
      zy: preference?.zy ?? course.zy ?? 3 };
  };
  const canAdjust = (course: XkCourseRow, zy: number) => {
    if (course.isQueue || course.priorityVolunteer || !course.zy || course.zy === zy || ![1, 2, 3].includes(zy)) return false;
    const flag = course.flag ?? flagOf(course);
    return selected.filter(row => !row.isQueue && !row.priorityVolunteer && sectionKey(row) !== sectionKey(course) &&
      row.zy === zy && (row.flag ?? flagOf(row)) === flag).length < selectionPreferenceLimit(flag, zy);
  };

  const openCourse = async (course: XkCourseRow) => {
    const generation = ++detailLoad.current;
    setActiveCourse(course);
    setDetailText(courseNote(course) || ui("正在读取课程详情……"));
    setCourseReviews(null);
    const staged = plan.find(row => courseKey(row) === courseKey(course));
    const choice = staged ? stageCourse(staged) : stageCourse(course, choices[courseKey(course)]);
    setPickFlag(choice.flag!);
    setPickZy(choice.zy!);
    void readVolunteer([course]);

    if (course.teacherId) {
      void pilotFetch(`/__pilot/xk/detail?teacherId=${encodeURIComponent(course.teacherId)}&code=${encodeURIComponent(course.code)}`)
        .then((x) => x.json() as Promise<{ ok?: boolean; value?: unknown }>)
        .then((r) => {
          if (generation !== detailLoad.current) return;
          if (!r.ok || !r.value) setDetailText(courseNote(course) || ui("暂无补充教学大纲"));
          else if (typeof r.value === "string") setDetailText(r.value);
          else {
            const record = r.value as Record<string, unknown>;
            const fields = record.fields && typeof record.fields === "object" ? record.fields : record;
            const entries = Object.entries(fields)
              .filter(([, v]) => v !== null && v !== undefined && String(v).trim() !== "")
              .map(([k, v]) => `${ui(k)}: ${ui(String(v))}`);
            setDetailText(entries.join("\n") || courseNote(course) || ui("暂无补充说明"));
          }
        })
        .catch(() => { if (generation === detailLoad.current) setDetailText(courseNote(course) || ui("暂无补充说明")); });
    } else {
      setDetailText(courseNote(course) || ui("暂无补充说明"));
    }

    void pilotFetch(`/__pilot/xk/reviews?course=${encodeURIComponent(course.name)}&teacher=${encodeURIComponent(course.teacher)}`)
      .then((x) => x.json() as Promise<{ ok?: boolean; value?: { avg?: unknown; count?: number; reviews?: ReviewItem[] } }>)
      .then((r) => {
        if (generation === detailLoad.current && r.ok && r.value && Array.isArray(r.value.reviews)) {
          setCourseReviews({ avg: r.value.avg, count: r.value.count, reviews: r.value.reviews });
        }
      })
      .catch(() => undefined);
  };

  const togglePlan = (c: XkCourseRow, preference?: { flag: SelectionFlag; zy: number }) => {
    const key = courseKey(c);
    const removing = plan.some(x => courseKey(x) === key);
    setPlan(previous => removing ? previous.filter(row => courseKey(row) !== key) :
      [...previous.filter(row => courseKey(row) !== key), stageCourse(c, preference)]);
    if (!removing) { setPreviewMode("stage"); setDeck("preview"); }
  };

  const sendCourseWrite = async (action: "submit" | "drop" | "change", c: XkCourseRow, options = {}) => {
    const response = await pilotFetch(`/__pilot/xk/${action}`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ semester, code: c.code, seq: c.seq, confirm: true, ...options }),
    });
    const result = await response.json() as { ok?: boolean; code?: string; value?: { where?: "selected" | "queue" | "none" } };
    if (!result.ok) throw new SelectionFeedback(ui(campusFailureText(result, "教务未确认此操作")));
    return result;
  };
  const refreshAfterWrite = async () => {
    try {
      const snapshot = await readSelectedSnapshot(semester);
      if (semesterRef.current === semester) {
        if (queuePhase === false) await readVolunteer([...snapshot, ...rows, ...plan], true);
        else if (queuePhase === true) await refreshQueue([...snapshot, ...rows, ...plan], false);
      }
    } catch (error) { onToast(selectionMessage(error, "无法刷新已选课程")); }
  };
  const runCourseWrite = async (operation: () => Promise<string>) => {
    if (actionInFlight.current) return;
    actionInFlight.current = true;
    setActionBusy(true);
    try { onToast(await operation()); }
    catch (error) { onToast(selectionMessage(error, "教务未确认此操作")); }
    finally {
      try { await refreshAfterWrite(); }
      finally { actionInFlight.current = false; setActionBusy(false); }
    }
  };

  const submitSelect = async (c: XkCourseRow, preference?: { flag: SelectionFlag; zy: number }) => {
    if (actionInFlight.current || enrolledBusy || !c.seq || !semester || externalSelectionCampus(c.code) || selected.some(row => row.code === c.code)) return;
    const choice = stageCourse(c, preference);
    const flag = choice.flag!, zy = choice.zy!;
    if (!window.confirm(ui("确认向教务提交 {course}？\n{flag}，第 {choice} 志愿，{term}", {
      course: `${c.name} (${courseKey(c)})`, flag: ui(flagLabel(flag)), choice: zy, term: semester,
    }))) return;
    await runCourseWrite(async () => {
      const result = await sendCourseWrite("submit", c, { flag, zy });
      return ui(result.value?.where === "queue" ? "已加入候补队列" : "选课已确认");
    });
  };

  const submitDrop = async (c: XkCourseRow) => {
    if (actionInFlight.current || enrolledBusy || !c.seq || !semester || c.withdrawLocked) return;
    if (!window.confirm(ui(c.isQueue ? "确认退出 {course} 的候补队列？" : "确认退选 {course}？", {
      course: `${courseTitle(c)} (${courseKey(c)})`,
    }))) return;
    await runCourseWrite(async () => {
      await sendCourseWrite("drop", c, { isQueue: c.isQueue === true });
      return ui(c.isQueue ? "已退出候补队列" : "已退选");
    });
  };

  const submitChangeZy = async (c: XkCourseRow, nextZy: number) => {
    const official = selectedByKey.get(sectionKey(c));
    if (actionInFlight.current || enrolledBusy || !official?.seq || !semester || official.zy !== c.zy || !canAdjust(official, nextZy)) return;
    if (!window.confirm(ui("确认将 {course} 调整为第 {choice} 志愿？", { course: courseTitle(official), choice: nextZy }))) return;
    const generation = selectionLoad.current;
    setVolunteerFeedback(ui("正在向教务提交志愿…"));
    await runCourseWrite(async () => {
      try {
        await sendCourseWrite("change", official, { zy: nextZy });
        if (semesterRef.current !== semester || selectionLoad.current !== generation) return "";
        const message = ui("教务已确认 {course} 的第 {choice} 志愿", { course: courseTitle(official), choice: nextZy });
        setVolunteerFeedback(message);
        return message;
      } catch (error) {
        if (semesterRef.current !== semester || selectionLoad.current !== generation) return "";
        setVolunteerFeedback(selectionMessage(error, "教务未确认此操作"));
        throw error;
      }
    });
  };

  const renderOfficialVolunteer = (course: XkCourseRow | undefined, compact = false) => {
    if (!course || course.isQueue || (!course.zy && !course.priorityVolunteer)) return null;
    const text = course.priorityVolunteer ? ui("任选优先志愿") : ui("第 {choice} 志愿", { choice: course.zy! });
    const targets = course.priorityVolunteer ? [] : [course.zy! - 1, course.zy! + 1].filter(rank => rank >= 1 && rank <= 3);
    return <span className="xk-official-volunteer" title={text}>
      {!compact && <strong>{text}</strong>}
      {targets.map(rank => <button type="button" key={rank} className="xk-small" aria-label={ui("第 {choice} 志愿", { choice: rank })}
        disabled={actionBusy || enrolledBusy || !canAdjust(course, rank)} onClick={() => void submitChangeZy(course, rank)}>
        {rank < course.zy! ? "▲" : "▼"}
      </button>)}
    </span>;
  };

  const searchReviews = async (courseName = reviewQuery, teacherName = reviewTeacher) => {
    if (!courseName.trim()) return;
    setLoading(true);
    const res = await pilotFetch(`/__pilot/xk/reviews?course=${encodeURIComponent(courseName.trim())}&teacher=${encodeURIComponent(teacherName.trim())}`)
      .then((x) => x.json() as Promise<{ ok?: boolean; value?: typeof reviewResult }>)
      .catch(() => ({ ok: false, value: null }));
    setLoading(false);
    setReviewResult(res.ok ? (res.value ?? { reviews: [] }) : { reviews: [] });
  };

  const selectedCourses = selected.filter(c => !c.isQueue);
  const waitlist = selected.filter(c => c.isQueue);
  const blocks = occupied.filter(slot => slot.semester === semester);
  const termDrafts = drafts.filter(draft => draft.semester === semester);
  const staged = new Set(plan.map(courseKey));
  const allPlanned = [...selectedCourses, ...plan, ...termDrafts.flatMap(draft => draft.courses)];
  const covered = new Set(allPlanned.map(course => course.code));
  const sportsPlanned = allPlanned.some(course => flagOf(course) === "ty");
  const language = allPlanned.map(course => course.name);
  for (const course of trainingPlan) {
    if (sportsPlanned && /体育/.test(course.name + course.attr + course.group) ||
      /英语[（(]3[）)]/.test(course.name) && language.some(name => /进阶读写|第二外国语|二外/.test(name)) ||
      /英语[（(][12][）)]/.test(course.name) && language.some(name => /阅读写作|听说交流/.test(name))) covered.add(course.code);
  }
  const selectedByKey = new Map(selected.map(row => [sectionKey(row), row]));
  const atCapacity = (c: XkCourseRow) => queueMap[`${c.code}_${normalizeSequence(c.seq)}`];
  const queueTextOf = (c: XkCourseRow) => {
    if (c.isQueue && c.queuePosition) return ui("候补第 {place} 位 / {total} 人", { place: c.queuePosition, total: c.queueTotal ?? "—" });
    const q = atCapacity(c);
    if (q) return ui("余 {remaining}/{capacity}，候补 {queue} 人", {
      remaining: q.qRemaining ?? "—", capacity: q.qCapacity ?? "—", queue: q.qQueue ?? "—",
    });
    if (c.capacity === undefined && c.remaining === undefined) return "";
    return ui("余 {remaining}/{capacity}", { remaining: c.remaining ?? "—", capacity: c.capacity ?? "—" });
  };
  const previewCourses = previewMode === "selected" ? selected : previewMode === "custom" ? preview ?? EMPTY_PLAN :
    plan;
  const blockedMeetings = blocks.map(block => selectionBlock(block.day, block.start, block.end));
  const previewMeetings = previewCourses.map(course => ({ course, meetings: selectionMeetings(course) }));
  const courseConflicts = (course: XkCourseRow) => {
    const meetings = selectionMeetings(course);
    const hits = previewMeetings.filter(other => courseKey(other.course) !== courseKey(course) &&
      other.meetings.some(right => meetings.some(left => selectionOverlap(left, right)))).map(other => courseTitle(other.course));
    for (const block of blocks) if (meetings.some(left => selectionOverlap(left, selectionBlock(block.day, block.start, block.end)))) hits.push(block.label);
    return [...new Set(hits)];
  };
  const visibleRows = (onlyFavorites ? termFavorites : rows).filter(course => {
    const rating = reviewSummaries[courseKey(course)];
    const reviewMatches = (!minReviews || (rating?.count ?? 0) >= Number(minReviews)) &&
      (!minRating || (rating?.avg ?? 0) >= Number(minRating));
    const creditMatches = !creditFilter || (creditFilter === "5+" ? course.credit >= 5 : course.credit === Number(creditFilter));
    const typeMatches = browse === "required" ? flagOf(course) === "bx" : browse === "elective" ? flagOf(course) === "xx" :
      browse === "sports" ? flagOf(course) === "ty" : true;
    const shortlisted = !conflictFilter || Boolean(courseConflicts(course).length) === (conflictFilter === "conflict");
    const meetings = selectionMeetings(course);
    const scheduleMatches = (!weekdays.length && !section) || (
      (!excludeDays || meetings.every(meeting => !weekdays.includes(meeting.day))) &&
      meetings.some(meeting => (excludeDays || !weekdays.length || weekdays.includes(meeting.day))
        && (!section || matchingPeriods(meeting).some(slot => slot.period === Number(section))))
    );
    return courseKey(course) === focusKey || (creditMatches && typeMatches && shortlisted && scheduleMatches && reviewMatches);
  });
  if (sortBy === "credits") visibleRows.sort((a, b) => b.credit - a.credit);
  if (sortBy === "available") visibleRows.sort((a, b) => (atCapacity(b)?.qRemaining ?? b.remaining ?? -1) - (atCapacity(a)?.qRemaining ?? a.remaining ?? -1));
  const totalSelectedCredits = selectedCourses.reduce((sum, course) => sum + course.credit, 0);
  const groupedStage = [...new Set(plan.map(course => course.code))].map(code => plan.filter(course => course.code === code));
  const probabilityOf = (course: XkCourseRow, flag = course.flag ?? flagOf(course), zy = course.zy ?? 3) =>
    queuePhase === false ? estimateSelection(volunteers[courseKey(course)], flag, zy) : null;
  const officialProbability = (actual: XkCourseRow, displayed = actual) => {
    if (actual.isQueue || queuePhase !== false) return null;
    const vol = volunteers[courseKey(displayed)] ?? volunteers[courseKey(actual)];
    const officialFlag = vol?.volSports || flagOf(displayed) === "ty" ? "ty" : actual.flag ?? flagOf(actual);
    const currentRank = actual.priorityVolunteer ? 0 : actual.zy;
    return currentRank === undefined ? null : estimateSelection(vol, actual.priorityVolunteer ? "rx" : officialFlag, currentRank, currentRank);
  };
  const renderClassStats = (course: XkCourseRow, flag?: SelectionFlag, zy?: number,
    onChoice?: (flag: SelectionFlag, zy: number) => void) => {
    const live = atCapacity(course);
    const enrolled = selectedByKey.get(sectionKey(course));
    const validChoices = allowedSelectionFlags(flagOf(course));
    return <SelectionStats phase={enrolled?.isQueue || course.isQueue ? true : queuePhase} sports={flagOf(course) === "ty"}
      volunteer={volunteers[courseKey(course)]}
      capacity={live?.qCapacity ?? course.capacity} remaining={live?.qRemaining ?? course.remaining} queue={live?.qQueue}
      position={enrolled?.queuePosition ?? course.queuePosition} total={enrolled?.queueTotal ?? course.queueTotal}
      flag={enrolled?.priorityVolunteer ? "rx" : enrolled?.flag ?? flag} zy={enrolled?.priorityVolunteer ? 0 : enrolled?.zy ?? zy} onChoice={onChoice ? (type, rank) => { if (validChoices.includes(type)) onChoice(type, rank); } : undefined} />;
  };
  const reviewOf = (course: XkCourseRow) => ({
    name: course.name, englishName: course.englishName, teacher: course.teacher, id: reviewSummaries[courseKey(course)]?.id,
  });
  const timetableItems: SelectionWeekItem[] = [
    ...previewMeetings.map(({ course, meetings }): SelectionWeekItem => {
      const key = courseKey(course);
      const actual = selectedByKey.get(sectionKey(course));
      const choice = previewMode === "selected" && actual ? officialProbability(actual, course) : probabilityOf(course);
      const live = atCapacity(course);
      const remaining = live?.qRemaining ?? course.remaining;
      let status = ui("无数据");
      let tone: SelectionWeekItem["tone"] = "amber";
      if (actual?.isQueue) {
        status = actual.queuePosition ? ui("候补第 {place} 位", { place: actual.queuePosition }) : ui("候补");
      } else if (queuePhase === false && choice) {
        status = `${Math.round(choice.chance * 100)}%`;
        tone = choice.chance >= .8 ? "green" : choice.chance >= .5 ? "amber" : "red";
      } else if (queuePhase !== false && actual) {
        status = ui("已选");
        tone = "green";
      } else if (queuePhase === true && typeof remaining === "number" && remaining > 0) {
        status = ui("余 {remaining}", { remaining });
        tone = "green";
      } else if (queuePhase === true && live && live.qQueue > 0) {
        status = ui("候补 {count} 人", { count: live.qQueue });
      } else if (queuePhase === true && remaining === 0) {
        status = ui("已满");
        tone = "red";
      }
      return { id: key, title: courseTitle(course), subtitle: course.teacher, status, tone,
        kind: actual ? actual.isQueue ? "queue" : "selected" : "stage", meetings };
    }),
    ...blocks.map((block, index): SelectionWeekItem => ({ id: `occupied-${index}`, title: block.label, kind: "occupied",
      meetings: [selectionBlock(block.day, block.start, block.end)] })),
  ];
  const jumpToCourse = (course: Pick<XkCourseRow, "code" | "seq">) => {
    setMobilePane("browse"); setBrowse("catalog"); setFocusKey(course.seq ? courseKey(course) : "");
    setQuery(course.code); setQueryField("code"); setKcm(""); setTeacher(""); setKch("");
    setWeekdays([]); setSection(""); setOnlyAvailable(false); setGradAvail(false); setDepartment(""); setGrade("");
    setGeneralGroup(""); setFeature(""); setCreditFilter(""); setConflictFilter("");
  };
  const setSplitRatio = (value: number) => setSplit(Math.max(32, Math.min(56, value)));
  const runSmart = async (kind: SmartMode) => {
    if (smartBusy || !semester || kind === "search" && !smartQuery.trim()) return;
    const controller = new AbortController();
    smartController.current = controller;
    setSmartBusy(kind);
    setSmartResult(null);
    setSmartDone(false);
    try {
      const prepared = [...plan, ...visibleRows, ...Object.values(trainingOffers).flat()];
      if (kind === "schedule") {
        const loaded = new Set(prepared.map(course => course.code));
        const shortlist = trainingPlan.filter(course => !covered.has(course.code) && !loaded.has(course.code))
          .filter(course => /必修|体育/.test(course.attr + course.group)).slice(0, 9);
        for (let i = 0; i < shortlist.length && !controller.signal.aborted; i += 3) {
          const batch = await Promise.all(shortlist.slice(i, i + 3).map(course =>
            searchCourses({ semester, page: 1, kch: course.code }, controller.signal)));
          prepared.push(...batch.flatMap(result => (result.ok && result.value?.rows || []).map(normalizeCourse)));
        }
      } else if (!visibleRows.length && !controller.signal.aborted) {
        const result = await searchCourses({ semester, page: 1, onlyAvailable: true }, controller.signal);
        prepared.push(...(result.ok && result.value?.rows || []).map(normalizeCourse));
      }
      if (controller.signal.aborted) return;
      const locked = kind === "search" ? [...new Map([...selectedCourses, ...previewCourses.filter(course => !course.isQueue)]
        .map(course => [courseKey(course), course])).values()] : selectedCourses;
      const occupied = [...locked.flatMap(selectionMeetings), ...blockedMeetings];
      const occupiedCodes = new Set([...locked, ...waitlist].map(course => course.code));
      const pool = [...new Map(prepared.filter(course => course.seq && !occupiedCodes.has(course.code))
        .map(course => [courseKey(course), course])).values()].map(course => ({
        course, id: courseKey(course), code: course.code, meetings: selectionMeetings(course),
      })).filter(item => item.meetings.length && !item.meetings.some(left => occupied.some(right => selectionOverlap(left, right)))).slice(0, 54);
      if (!pool.length) return;
      const agendaRow = (course: XkCourseRow) => ({ name: course.name, id: courseKey(course), credits: course.credit,
        time: course.timeText || selectionMeetings(course).map(meeting => [meeting.day, formatSelectionClock(meeting.start), formatSelectionClock(meeting.end), meeting.label]) });
      const [volumes, ratings] = await Promise.all([
        readVolunteer(pool.map(item => item.course)),
        readReviewSummaries(pool.map(item => ({ id: item.id, name: item.course.name, teacher: item.course.teacher })), "", controller.signal),
      ]);
      if (controller.signal.aborted) return;
      const context = {
        semester,
        grade: grade || undefined,
        selected: selectedCourses.map(agendaRow),
        blocked: occupied.map(({ day, start, end, label }) => [day, formatSelectionClock(start), formatSelectionClock(end), label]),
        drafts: termDrafts.slice(0, 5).map(draft => ({ name: draft.title, courses: draft.courses.slice(0, 18).map(courseKey) })),
        candidates: pool.map(({ course, id }) => {
          const rating = ratings?.matches?.[id] ?? reviewSummaries[id];
          const live = atCapacity(course);
          return { ...agendaRow(course), teacher: course.teacher, origin: course.origin, feat: course.feature,
            type: flagOf(course), department: course.dept, capacity: live?.qCapacity ?? course.capacity,
            remaining: live?.qRemaining ?? course.remaining, waitlisted: live?.qQueue,
            volunteer: volumes?.[id] ?? volunteers[id], rating: rating && { avg: rating.avg, count: rating.count } };
        }),
      };
      const preferences = [smartPreference.trim(), kind === "search" ? smartQuery.trim() : ""].filter(Boolean).join("\n");
      const response = await pilotFetch("/__pilot/madmodel/chat", {
        method: "POST", signal: controller.signal, headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model: SMART_SELECTION_MODEL, messages: smartSelectionMessages(kind, preferences, context),
          temperature: 0.2, max_tokens: 1700, enable_thinking: false, timeoutMs: 30_000 }),
      });
      const reply = await response.json() as { ok?: boolean; value?: { content?: string } };
      if (!reply.ok || typeof reply.value?.content !== "string" || controller.signal.aborted) return;
      const checked = validateSmartSelection(reply.value.content, pool, occupied, kind);
      if (!checked) { reportPilotError("xk.smart", "XK_SMART_INVALID_JSON"); return; }
      const candidates = checked.courses.map(({ course: item, flag, zy, reason }) => ({
        course: stageCourse(item.course, { flag: flag === "bx" || flag === "xx" || flag === "rx" || flag === "ty" ? flag : flagOf(item.course), zy: zy ?? 3 }),
        reason,
      }));
      const draft = kind === "schedule" && candidates.length ? {
        id: crypto.randomUUID(), title: ui("智能选课 · {time}", { time: new Date().toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" }) }),
        semester, courses: [...selectedCourses, ...candidates.map(item => item.course)],
      } : undefined;
      if (draft) setDrafts(previous => [draft, ...previous]);
      setSmartResult({ courses: candidates, summary: checked.summary, suggestions: checked.suggestions, draft });
    } catch { /* Campus/model failures are recorded in Settings. */ }
    finally {
      if (smartController.current === controller) {
        smartController.current = null;
        setSmartBusy(null);
        if (!controller.signal.aborted) setSmartDone(true);
      }
    }
  };

  const solve = () => {
    if (maxCredits && maxCredits < minCredits) { onToast("最大学分需要大于或等于最小学分"); return; }
    const lockedMeetings = [...selectedCourses.flatMap(selectionMeetings), ...blockedMeetings];
    const locked = lockedMeetings.flatMap(matchingPeriods).map(({ day, period }) => ({ day, slot: period }));
    const occupiedCodes = new Set(selectedCourses.map(course => course.code));
    const result = solveStageCombinations(plan.filter(course => !occupiedCodes.has(course.code)).map(c => ({
      code: c.code, seq: c.seq, name: c.name, teacher: c.teacher,
      time: c.timeText, meetings: selectionMeetings(c),
      note: c.note ?? "", credits: c.credit, flag: c.flag ?? "rx", zy: c.zy,
      remaining: atCapacity(c)?.qRemaining ?? c.remaining ?? 0, capacity: atCapacity(c)?.qCapacity ?? c.capacity ?? 0,
      prob: probabilityOf(c)?.chance ?? -1, available: (atCapacity(c)?.qRemaining ?? c.remaining ?? 1) > 0,
    })), locked, {
      requiredCodes: required.filter(code => plan.some(c => c.code === code)),
      minAddCredits: minCredits, maxAddCredits: maxCredits, avoidEarly, avoidEvening: avoidLate,
      onlyAvailable: onlyFeasible, freeWeekdays, objective, lockedMeetings,
    });
    setCombinations(result);
    setPreview(null);
  };

  const saveDraft = () => {
    const title = draftName.trim();
    const courses = preview ?? plan;
    if (!title || !semester || !courses.length) return;
    if (drafts.some(draft => draft.title === title && draft.semester === semester) && !window.confirm(`替换当前学期的草稿「${title}」？`)) return;
    setDrafts(previous => [{ id: crypto.randomUUID(), title, semester, courses }, ...previous.filter(draft => draft.title !== title || draft.semester !== semester)]);
    setDraftName("");
    onToast("已保存选课草稿");
  };

  const exportPlan = (draft?: Draft) => {
    const blob = new Blob([JSON.stringify(draft ? { name: draft.title, semester: draft.semester, courses: draft.courses } : { version: 1, semester, plan }, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `pilotthu-xk-${semester || "plan"}.json`;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  };

  const importPlan = async (file: File) => {
    try {
      const parsed = JSON.parse(await file.text()) as { name?: string; semester?: string; plan?: Record<string, unknown>[]; courses?: Record<string, unknown>[] };
      const input = Array.isArray(parsed) ? parsed : Array.isArray(parsed.plan) ? parsed.plan : Array.isArray(parsed.courses) ? parsed.courses : [];
      const list = (input as Record<string, unknown>[]).filter(row => row && typeof row === "object" &&
        typeof (row.code ?? row.kch) === "string" && typeof (row.name ?? row.kcm) === "string");
      if (list.length === 0) {
        reportPilotError("xk.import", "XK_IMPORT_NO_COURSES");
        return;
      }
      const courses = [...new Map(list.map(normalizeCourse).map(course => [courseKey(course), stageCourse(course)])).values()];
      if (typeof parsed.name === "string" && (parsed.semester || semester)) {
        const term = /^\d{4}-\d{4}-[123]$/.test(parsed.semester ?? "") ? parsed.semester! : semester;
        setDrafts(previous => [{ id: crypto.randomUUID(), title: parsed.name!.trim().slice(0, 80) || ui("导入的草稿"),
          semester: term, courses }, ...previous]);
      } else {
        setPlan(previous => [...new Map([...previous, ...courses].map(course => [courseKey(course), course])).values()]);
        setDeck("stage");
      }
      onToast(ui("已导入 {count} 个班次", { count: courses.length }));
    } catch {
      reportPilotError("xk.import", "XK_IMPORT_INVALID");
    } finally {
      if (importRef.current) importRef.current.value = "";
    }
  };

  const reviewSource = "https://thubook.help/thucourse/";
  const updateStage = (c: XkCourseRow, choice: { flag: SelectionFlag; zy: number }) =>
    setPlan(current => current.map(row => courseKey(row) === courseKey(c) ? stageCourse(row, choice) : row));
  const previewDraft = (courses: XkCourseRow[], label: string) => {
    setPreview(courses); setPreviewLabel(label); setPreviewMode("custom"); setDeck("preview");
  };
  const updateDraftPreference = (draft: Draft, course: XkCourseRow, zy: number) => {
    if (actionInFlight.current || ![1, 2, 3].includes(zy)) return;
    const courses = draft.courses.map(item => sectionKey(item) === sectionKey(course) ? { ...item, zy } : item);
    setDrafts(previous => previous.map(item => item.id === draft.id ? { ...item, courses } : item));
    if (preview === draft.courses) setPreview(courses);
  };
  const submitDraft = async (draft: Draft) => {
    if (actionInFlight.current || enrolledBusy || !semester || draft.semester !== semester) return;
    actionInFlight.current = true;
    setActionBusy(true);
    setSubmissionStatus("");
    let added = 0, queued = 0, dropped = 0, adjusted = 0, exited = 0, started = false;
    const assertSemester = () => {
      if (semesterRef.current !== semester) throw new SelectionFeedback(ui("学期已切换，提交已暂停。"));
    };
    const lineFor = (course: XkCourseRow) => `${courseTitle(course)} (${courseKey(course)})`;
    const summary = () => ui("选入 {added} 门，调整志愿 {adjusted} 门，退选 {dropped} 门，退出候补 {exited} 门，加入候补 {queued} 门。", { added, adjusted, dropped, exited, queued });
    try {
      const snapshot = await readSelectedSnapshot(semester, true);
      assertSemester();
      const official = new Map([...snapshot].sort((a, b) => Number(Boolean(b.isQueue)) - Number(Boolean(a.isQueue)))
        .map(course => [sectionKey(course), course]));
      const requested = new Map(draft.courses.map(course => [sectionKey(course), course]));
      const additions = [...requested.values()].filter(course => !official.has(sectionKey(course)));
      const removals = [...official.values()].filter(course => !course.withdrawLocked && !requested.has(sectionKey(course)));
      const adjustments = [...requested].flatMap(([id, course]) => {
        const current = official.get(id);
        const to = course.zy ?? 3;
        return current && !current.isQueue && !current.priorityVolunteer && current.zy &&
          [1, 2, 3].includes(to) && current.zy !== to ? [{ current, to }] : [];
      }).sort((a, b) => b.to - a.to);
      const lockedCodes = new Set([...official.values()].filter(course => course.withdrawLocked).map(course => course.code));
      const repeats = new Set(draft.courses.map(course => course.code));
      if (repeats.size !== requested.size || additions.some(course => !course.seq || course.origin || lockedCodes.has(course.code))) {
        setSubmissionStatus(ui("草稿中含外校课、同课不同班或未定班次，请先处理这些课程。"));
        return;
      }
      if (!additions.length && !removals.length && !adjustments.length) {
        setSubmissionStatus(ui("草稿与当前选课状态一致。"));
        return;
      }
      if (!window.confirm([
        ui("应用草稿 {name}（{term}）？", { name: draft.title, term: semester }),
        ...adjustments.map(({ current, to }) => ui("{course}：第 {from} 志愿 → 第 {to} 志愿", { course: lineFor(current), from: current.zy!, to })),
        ...removals.map(course => ui(course.isQueue ? "拟退出候补 {course}" : "拟退选 {course}", { course: lineFor(course) })),
        ...additions.map(course => ui("拟选入 {course}", { course: lineFor(course) })),
      ].join("\n"))) return;
      for (const course of removals) {
        if (!window.confirm(ui(course.isQueue ? "确认退出 {course} 的候补队列？" : "确认退选 {course}？", { course: lineFor(course) }))) return;
      }
      assertSemester();
      started = true;
      for (const course of removals) {
        assertSemester();
        await sendCourseWrite("drop", course, { isQueue: course.isQueue === true });
        if (course.isQueue) exited++;
        else dropped++;
      }
      for (const { current, to } of adjustments) {
        assertSemester();
        await sendCourseWrite("change", current, { zy: to });
        adjusted++;
      }
      for (const [index, course] of additions.entries()) {
        assertSemester();
        const { flag, zy } = stageCourse(course);
        const result = await sendCourseWrite("submit", course, { flag, zy });
        if (result.value?.where === "queue") queued++;
        else added++;
        if (index + 1 < additions.length) await new Promise(resolve => window.setTimeout(resolve, 1000));
      }
      setSubmissionStatus(summary());
    } catch (error) {
      setSubmissionStatus(`${ui("已暂停")} · ${selectionMessage(error, "教务未确认此操作")}${started ? " " + summary() : ""}`);
    } finally {
      try { if (started) await refreshAfterWrite(); }
      finally { actionInFlight.current = false; setActionBusy(false); }
    }
  };

  return (
    <div className="pv-shell pilot-xk-shell">
      <header className="xk-heading xk-surface">
        <h1 className="pv-title">{ui("选课工作台")}</h1>
        <div className="xk-term">
          {queuePhase !== null && <span className="xk-stage-label">{ui(queuePhase ? "余量与候补" : "志愿统计")}</span>}
          {semesters.length > 0 && <select className="pv-select" aria-label={ui("学期")} value={semester} disabled={actionBusy} onChange={e => {
            const next = e.target.value;
            semesterRef.current = next; setSemester(next); setVolunteerFeedback(""); setSelected([]); setTrainingPlan([]); setRows([]); setQueueMap({}); setQueuePhase(null);
            setVolunteers({}); setChoices({}); setSuggestions([]); setReviewSummaries({}); setTrainingOffers({}); setReviewTarget(null);
            setSearched(false); setActiveCourse(null); ++detailLoad.current;
            smartController.current?.abort(); setSmartResult(null); setSmartDone(false);
            setPreview(null); setPreviewMode("selected"); setRequired([]); setSubmissionStatus(""); setFocusKey("");
            void bootstrap(next);
          }}>
            {semesters.map(term => <option key={term} value={term}>{formatSemesterLabel(term)}</option>)}
          </select>}
          <button type="button" className="pilot-tool" disabled={enrolledBusy || actionBusy} onClick={() => void bootstrap(semester || undefined)}>{ui("刷新")}</button>
          {readError?.signIn && onNeedLogin && <button type="button" className="pilot-tool" onClick={onNeedLogin}>{ui("重新登录")}</button>}
        </div>
      </header>
      {readError && <p className="pv-note" role="status">{readError.text}</p>}
      <div className="xk-summary">
        <button type="button" onClick={() => { setBrowse("selected"); setMobilePane("browse"); }}>
          {ui("已选 {count} 门 · {credits} 学分", { count: selectedCourses.length, credits: totalSelectedCredits })}
        </button>
        {trainingPlan.length > 0 && <button type="button" onClick={() => { setBrowse("training"); setMobilePane("browse"); }}>
          {ui("培养方案 {credits}/{total} 学分", { credits: trainingPlan.filter(c => covered.has(c.code)).reduce((sum, c) => sum + c.credits, 0),
            total: trainingPlan.reduce((sum, c) => sum + c.credits, 0) })}
        </button>}
        <button type="button" className="is-accent" onClick={() => { setDeck("stage"); setMobilePane("manage"); }}>
          {ui("暂存 {stage} 班 · 草稿 {drafts} 份", { stage: plan.length, drafts: termDrafts.length })}
        </button>
        <button type="button" onClick={() => { setBrowse("queue"); setMobilePane("browse"); }}>
          {ui("候补 {count} 门", { count: waitlist.length })}
        </button>
      </div>
      <div className="xk-mobile-switch" role="group" aria-label={ui("选课工作台")}>
        <button type="button" aria-pressed={mobilePane === "browse"} onClick={() => setMobilePane("browse")}>{ui("查找课程")}</button>
        <button type="button" aria-pressed={mobilePane === "manage"} onClick={() => setMobilePane("manage")}>
          {ui("课表与暂存")}{plan.length > 0 && <small>{plan.length}</small>}
        </button>
      </div>

      <div className="pilot-xk-workspace" data-mobile-pane={mobilePane} ref={workspaceRef}
        style={{ "--xk-split": `${split}%` } as CSSProperties}>
        <section className="pilot-xk-pane xk-browse" aria-label={ui("查找课程")}>
          <div className="xk-browse-controls xk-surface">
            <form className="xk-catalog-search" onSubmit={event => {
              event.preventDefault();
              if (!browsingCatalog) setBrowse("catalog");
              else void runSearch();
            }}>
              <div className="xk-catalog-input">
                <input className="pv-input" type="search" aria-label={ui("查找课程")} placeholder={ui("课程名、课号或教师")}
                  value={query} onChange={event => {
                    if (focusKey || !event.target.value) setQueryField("name");
                    setQuery(event.target.value); setFocusKey("");
                    setSuggestions([]);
                    if (!browsingCatalog) setBrowse("catalog");
                  }} />
                {query && <button className="xk-search-clear" type="button" aria-label={ui("清空搜索")} onClick={() => {
                  searchController.current?.abort();
                  setQuery(""); setQueryField("name"); setFocusKey(""); setSuggestions([]);
                }}>×</button>}
              </div>
              <button type="button" className="xk-small xk-filter-toggle" aria-expanded={filtersOpen}
                onClick={() => {
                  if (!filtersOpen && !browsingCatalog) setBrowse("catalog");
                  setFiltersOpen(!filtersOpen);
                }}>{ui("更多筛选")}</button>
            </form>
            {browsingCatalog && query.trim().length > 1 && suggestions.length > 0 && !suggestions.some(entry => entry.name === query.trim()) &&
              <div className="xk-search-suggestions" aria-label={ui("课程联想")}>
                {suggestions.map((entry, index) => <button type="button" className="pilot-tool" key={index} onClick={() => {
                  setQuery(entry.name); setQueryField("name"); setSuggestions([]); setTeacher(entry.teacher);
                }}>{entry.name} <small>{entry.teacher} · ★ {entry.avg.toFixed(1)}</small></button>)}
              </div>}
            <div className="xk-browse-tabs" aria-label={ui("课程范围")}>
              {([
                ["training", "培养方案"], ["catalog", "全部"], ["available", "可选"], ["required", "必修"],
                ["elective", "限选"], ["sports", "体育"], ["selected", "已选"], ["queue", "我的队列"], ["reviews", "课评"],
              ] as const).map(([id, label]) => <button key={id} type="button" aria-pressed={browse === id}
                onClick={() => { setBrowse(id); setFocusKey(""); }}>{ui(label)}</button>)}
            </div>
            {browsingCatalog && <>
              {filtersOpen && <div className="pilot-xk-advanced">
                <fieldset className="xk-weekday-filter">
                  <legend>{ui("上课星期")}</legend>
                  <div className="xk-weekday-options">
                    {DAYS.map((day, index) => <button type="button" key={day} className="xk-small" aria-pressed={weekdays.includes(index + 1)}
                      onClick={() => setWeekdays(previous => previous.includes(index + 1) ? previous.filter(value => value !== index + 1) : [...previous, index + 1])}>{ui(`周${day}`)}</button>)}
                  </div>
                  <div className="xk-weekday-mode">
                    <select className="pv-select" aria-label={ui("星期筛选方式")} value={excludeDays ? "exclude" : "include"} onChange={event => setExcludeDays(event.target.value === "exclude")}>
                      <option value="include">{ui("包含所选星期")}</option>
                      <option value="exclude">{ui("排除所选星期")}</option>
                    </select>
                    <button type="button" className="xk-small" disabled={!weekdays.length} onClick={() => setWeekdays([])}>{ui("清空星期")}</button>
                  </div>
                </fieldset>
                <div className="pilot-xk-filter-grid">
                  <select className="pv-select" aria-label={ui("节次")} value={section} onChange={e => setSection(e.target.value)}>
                    <option value="">{ui("不限节次")}</option>
                    {PERIODS.map(period => <option key={period} value={period}>{ui("第 {period} 大节", { period })}</option>)}
                  </select>
                  <input className="pv-input" aria-label={ui("开课院系")} placeholder={ui("开课院系")} value={department} onChange={e => setDepartment(e.target.value)} />
                  <select aria-label={ui("面向年级")} className="pv-select" value={grade} onChange={e => setGrade(e.target.value)}>
                    <option value="">{ui("不限年级")}</option>
                    {Array.from({ length: 8 }, (_, index) => Number(semester.slice(0, 4) || new Date().getFullYear()) - index)
                      .map(year => <option key={year} value={year}>{ui("{year} 级", { year })}</option>)}
                  </select>
                  <select aria-label={ui("通识课组")} className="pv-select" value={generalGroup} onChange={e => setGeneralGroup(e.target.value)}>
                    <option value="">{ui("不限通识课组")}</option>{GENERAL_GROUPS.map(([key, label]) => <option key={key} value={key}>{ui(label)}</option>)}
                  </select>
                  <select aria-label={ui("课程特色")} className="pv-select" value={feature} onChange={e => setFeature(e.target.value)}>
                    <option value="">{ui("不限课程特色")}</option>{FEATURES.map(item => <option key={item} value={item}>{ui(item)}</option>)}
                  </select>
                  <select aria-label={ui("学分")} className="pv-select" value={creditFilter} onChange={e => setCreditFilter(e.target.value)}>
                    <option value="">{ui("不限学分")}</option>{["1", "2", "3", "4", "5+"].map(item => <option key={item} value={item}>{item} {ui("学分")}</option>)}
                  </select>
                  <select aria-label={ui("课表冲突")} className="pv-select" value={conflictFilter} onChange={e => setConflictFilter(e.target.value)}>
                    <option value="">{ui("不限冲突")}</option><option value="free">{ui("与预览课表无冲突")}</option><option value="conflict">{ui("仅与预览课表冲突")}</option>
                  </select>
                  <button type="button" className="pilot-tool" aria-pressed={onlyFavorites} onClick={() => setOnlyFavorites(!onlyFavorites)}>{ui("只看收藏")}</button>
                  <select className="pv-select" aria-label={ui("评价条数")} value={minReviews} onChange={e => setMinReviews(e.target.value)}>
                    <option value="">{ui("不限评价条数")}</option>{[1, 5, 10].map(value => <option key={value} value={value}>{value}+</option>)}
                  </select>
                  <select className="pv-select" aria-label={ui("最低评分")} value={minRating} onChange={e => setMinRating(e.target.value)}>
                    <option value="">{ui("不限评分")}</option>{[3, 4, 4.5].map(value => <option key={value} value={value}>★ ≥ {value}</option>)}
                  </select>
                  <select aria-label={ui("排序")} className="pv-select" value={sortBy} onChange={e => setSortBy(e.target.value)}>
                    <option value="">{ui("本页排序")}</option><option value="available">{ui("余量从多到少")}</option><option value="credits">{ui("学分从高到低")}</option>
                  </select>
                </div>
                <div className="xk-seat-filters">
                  <label className="pilot-check"><input type="checkbox" checked={onlyAvailable} onChange={e => setOnlyAvailable(e.target.checked)} />{ui("本科有余量")}</label>
                  <label className="pilot-check"><input type="checkbox" checked={gradAvail} onChange={e => setGradAvail(e.target.checked)} />{ui("研究生有余量")}</label>
                </div>
                <details className="xk-combined-search">
                  <summary>{ui("组合检索")}</summary>
                  <div className="pilot-xk-filter-grid">
                    <select className="pv-select" aria-label={ui("查询字段")} value={queryField} onChange={event => setQueryField(event.target.value as typeof queryField)}>
                      <option value="name">{ui("课程名")}</option><option value="teacher">{ui("任课教师")}</option><option value="code">{ui("课程号")}</option>
                    </select>
                    <input className="pv-input" aria-label={ui("课程名")} placeholder={ui("课程名")} value={kcm} onChange={e => setKcm(e.target.value)} />
                    <input className="pv-input" aria-label={ui("课程号")} placeholder={ui("课程号")} value={kch} onChange={e => setKch(e.target.value)} />
                    <input className="pv-input" aria-label={ui("任课教师")} placeholder={ui("任课教师")} value={teacher} onChange={e => setTeacher(e.target.value)} />
                  </div>
                </details>
              </div>}
              <div className="xk-result-meta">
                <span>{loading ? ui("检索中……") : searched ? ui("本页 {shown} 个班次", { shown: visibleRows.length }) : ""}</span>
                {visibleRows.length > 0 && (queuePhase === false
                  ? <button type="button" className="pilot-tool" onClick={() => void readVolunteer(visibleRows, true)}>{ui("刷新志愿")}</button>
                  : <button type="button" className="pilot-tool" disabled={queueBusy} onClick={() => void refreshQueue(visibleRows)}>{ui("刷新余量")}</button>)}
              </div>
            </>}
          </div>

          <div className="xk-browse-results" ref={resultsRef}>
            {trainingPlan.length > 0 && <div className="xk-training-pane" hidden={browse !== "training"}><TrainingOfferings key={semester} courses={trainingPlan}
              semester={semester} staged={staged} covered={covered} planRatings={reviewSummaries}
              renderStats={course => <>
                {renderOfficialVolunteer(selectedByKey.get(sectionKey(course)))}
                {renderClassStats(course)}
              </>}
              onOffers={(code, items) => setTrainingOffers(previous => ({ ...previous, [code]: items }))}
              onReview={setReviewTarget} onDetails={course => void openCourse(course)}
              onStage={courses => {
                setPlan(previous => [...new Map([...previous, ...courses.map(course => stageCourse(course))].map(course => [courseKey(course), course])).values()]);
                setPreviewMode("stage"); setDeck("preview");
              }} onSearch={code => jumpToCourse({ code, seq: "" })} /></div>}

            {browsingCatalog && <>
              {searched && !loading && visibleRows.length === 0 && <p className="pv-empty">{ui("当前页没有匹配的班次。")}</p>}
              {visibleRows.map(course => {
                const key = courseKey(course);
                const current = selectedByKey.get(sectionKey(course));
                const conflicts = courseConflicts(course);
                const choice = stageCourse(current ?? plan.find(item => courseKey(item) === key) ?? course, choices[key]);
                const probability = current ? officialProbability(current, course) : probabilityOf(choice);
                const rating = reviewSummaries[key];
                const hasSeats = (atCapacity(course)?.qRemaining ?? course.remaining ?? 1) > 0;
                const setChoice = (flag: SelectionFlag, zy: number) => setChoices(previous => ({ ...previous, [key]: { flag, zy } }));
                return <article className="xk-course-card xk-surface" key={key} data-course-key={key} data-highlight={focusKey === key} data-selected={!!current && !current.isQueue}>
                  <button type="button" className="xk-small xk-favorite" aria-pressed={isFavorite(course)}
                    aria-label={ui(isFavorite(course) ? "取消收藏教学班" : "收藏教学班")} onClick={() => toggleFavorite(course)}>{isFavorite(course) ? "★" : "☆"}</button>

                  <header className="xk-card-top">
                    <div className="xk-card-title">
                      {course.origin && <span className="xk-tag" data-tone="blue">{ui(course.origin)}</span>}
                      <strong>{courseTitle(course)}</strong><span className="xk-tag">{courseCredits(course.credit)}</span>
                      <span className="xk-code">{key}</span>
                    </div>
                    <div className="xk-row-tools">
                      {queueTextOf(course) && <span className="xk-tag" data-tone={hasSeats ? "green" : "amber"}>{queueTextOf(course)}</span>}
                      <span className="xk-tag" data-tone={current?.isQueue || !hasSeats ? "amber" : "green"}>
                        {ui(current ? current.isQueue ? "候补" : "已选" : hasSeats ? "可选" : "已满")}
                      </span>
                    </div>
                  </header>
                  <div className="xk-card-facts">
                    <b>{course.teacher}</b>
                    <span className="xk-tag" data-tone="blue">{classTime(course) || ui("时间待定")}</span>
                    <small>{courseDepartment(course)}</small>
                    <span className="xk-tag">{ui(flagLabel(flagOf(course)))}</span>
                    {courseFeatures(course) && <span className="xk-tag" data-tone="violet">{courseFeatures(course)}</span>}
                  </div>
                  {conflicts.length > 0 && <div className="xk-conflict" title={conflicts.join("、")}>{ui("冲突：{courses}", { courses: conflicts.join("、") })}</div>}
                  <div className="xk-card-middle">
                    <div className="xk-class-description">
                      <div className="xk-row-tools">
                        <button type="button" className="xk-small" onClick={() => void openCourse(course)}>{ui("简介")}</button>
                        {rating ? <SelectionRating avg={rating.avg} count={rating.count} onClick={() => setReviewTarget(reviewOf(course))} /> :
                          <button type="button" className="xk-small" onClick={() => setReviewTarget(reviewOf(course))}>{ui("课评")}</button>}
                      </div>
                      {courseNote(course) && <p title={courseNote(course)}>{courseNote(course)}</p>}
                    </div>
                    {renderClassStats(course, choice.flag, choice.zy, current ? undefined : setChoice)}
                  </div>
                  <div className="xk-card-actions xk-card-footer">
                    <div className="xk-choice-pair">
                      {!current && !course.origin && course.seq && <>
                        <select className="pv-select" aria-label={ui("选课类别")} value={choice.flag} onChange={event => setChoice(event.target.value as SelectionFlag, choice.zy!)}>
                          {allowedSelectionFlags(flagOf(course)).map(flag => <option key={flag} value={flag}>{ui(flagLabel(flag))}</option>)}
                        </select>
                        <select className="pv-select" aria-label={ui("志愿")} value={choice.zy} onChange={event => setChoice(choice.flag!, Number(event.target.value))}>
                          {[3, 2, 1].map(rank => <option key={rank} value={rank}>{ui("{rank} 志愿", { rank })}</option>)}
                        </select>
                      </>}
                      {course.generalGroup && <span className="xk-tag" data-tone="violet">{ui(GENERAL_GROUPS.find(([code]) => code === course.generalGroup)?.[1] ?? course.generalGroup)}</span>}
                  {renderOfficialVolunteer(current)}
                      {probability && <small className="xk-inline-prob">{Math.round(probability.chance * 100)}%</small>}
                    </div>
                    <div className="xk-row-tools">
                      <button type="button" className="xk-small" disabled={!course.seq || actionBusy} onClick={() => togglePlan(course, { flag: choice.flag!, zy: choice.zy! })}>
                        {staged.has(key) ? ui("已暂存") : ui("暂存")}
                      </button>
                      {current && !course.origin ? <button type="button" className="xk-small xk-danger" disabled={!current.seq || enrolledBusy || actionBusy}
                        aria-disabled={current.withdrawLocked || undefined} onClick={() => void submitDrop(current)}>{ui(current.withdrawLocked ? "不可退选" : current.isQueue ? "退队" : "退课")}</button> :
                        !course.origin && <button type="button" className="xk-small xk-primary" disabled={!course.seq || actionBusy ||
                          enrolledBusy || selected.some(item => item.code === course.code)} onClick={() => void submitSelect(course, { flag: choice.flag!, zy: choice.zy! })}>
                          {ui(hasSeats ? "选课" : "排队选课")}
                        </button>}
                      {course.origin && <a className="xk-small" href="https://zhjwxk.cic.tsinghua.edu.cn/" target="_blank" rel="noreferrer">{ui("通过原教务系统选课")}</a>}
                    </div>
                  </div>
                </article>;
              })}
              {searched && (rows.length > 0 || page > 1) && <div className="xk-pagination">
                <button type="button" className="pilot-tool" disabled={page <= 1 || loading} onClick={() => void runSearch(page - 1)}>{ui("上一页")}</button>
                <span>{page}{totalPages ? ` / ${totalPages}` : ""}{totalRows === undefined ? "" : ` · ${totalRows}`}</span>
                <button type="button" className="pilot-tool" disabled={!hasMore || loading} onClick={() => void runSearch(page + 1)}>{ui("下一页")}</button>
                {!onlyFavorites && (minReviews || minRating) && hasMore && <button type="button" className="pilot-tool" disabled={loading}
                  onClick={() => void runSearch(page + 1, undefined, true)}>{ui("跨页查找评价")}</button>}
              </div>}
            </>}

            {(browse === "selected" || browse === "queue") && <div className="pv-list">
              <div className="pv-toolbar">
                <strong>{ui(browse === "queue" ? "我的队列" : "已选课程")}</strong>
                {browse === "queue" && <button type="button" className="pilot-tool" disabled={enrolledBusy || actionBusy} onClick={() => void bootstrap(semester)}>{ui("刷新队列")}</button>}
                {browse === "selected" && selectedCourses.length > 0 && <button type="button" className="pilot-tool" onClick={() => {
                  setDeck("drafts"); setMobilePane("manage"); setPreview(selectedCourses); setPreviewLabel(ui("当前已选")); setPreviewMode("custom");
                }}>{ui("另存已选为草稿")}</button>}
              </div>
              {(browse === "selected" ? selectedCourses : waitlist).map(course => <article className="xk-course-card" key={courseKey(course)}>
                <button type="button" className="xk-course-open" onClick={() => void openCourse(course)}>
                  <strong>{courseTitle(course)}</strong><span>{[courseKey(course), course.teacher, classTime(course)].filter(Boolean).join(" · ")}</span>
                </button>
                <div className="xk-card-middle">
                  <div className="xk-row-tools">
                    {reviewSummaries[courseKey(course)] ? <SelectionRating avg={reviewSummaries[courseKey(course)]!.avg}
                      count={reviewSummaries[courseKey(course)]!.count} onClick={() => setReviewTarget(reviewOf(course))} /> :
                      <button type="button" className="xk-small" onClick={() => setReviewTarget(reviewOf(course))}>{ui("课评")}</button>}
                  </div>
                  {renderClassStats(course, course.flag ?? flagOf(course), course.zy)}
                </div>
                <div className="xk-card-actions">
                  {course.isQueue && <span className="pv-muted">{queueTextOf(course) || ui("候补")}</span>}
                  {renderOfficialVolunteer(course)}
                  <button type="button" className="pilot-tool" disabled={enrolledBusy || actionBusy || !course.seq || Boolean(course.origin) || course.withdrawLocked}
                    onClick={() => void submitDrop(course)}>{ui(course.withdrawLocked ? "不可退选" : course.isQueue ? "退队" : "退课")}</button>
                </div>
              </article>)}
              {!enrolledBusy && (browse === "selected" ? !selectedCourses.length : !waitlist.length) &&
                <p className="pv-empty">{ui(browse === "queue" ? "暂无候补课程" : "暂无已选课程")}</p>}
            </div>}
            {browse === "reviews" && <>
              <a className="pilot-tool" href={reviewSource} target="_blank" rel="noreferrer">{ui("THU选课社区")}</a>
          <div className="pv-searchbar">
            <input className="pv-input" placeholder={ui("输入完整课程名……")} value={reviewQuery} onChange={(e) => setReviewQuery(e.target.value)} onKeyDown={(e) => e.key === "Enter" && void searchReviews()} />
            <input className="pv-input" style={{ maxWidth: 160 }} placeholder={ui("教师（可选）")} value={reviewTeacher} onChange={(e) => setReviewTeacher(e.target.value)} onKeyDown={(e) => e.key === "Enter" && void searchReviews()} />
            <button type="button" className="pt-btn" onClick={() => void searchReviews()}>
              {ui("查课评")}
            </button>
          </div>
          {reviewResult?.candidates && (
            <div className="pv-list">
              {reviewResult.candidates.map((cand, i) => (
                <button key={i} type="button" className="pv-item" onClick={() => { setReviewQuery(cand.course); setReviewTeacher(cand.teacher); void searchReviews(cand.course, cand.teacher); }}>
                  <div className="pv-item-main">
                    <div className="pv-item-title">{cand.course}</div>
                    <div className="pv-item-sub">{cand.teacher}</div>
                  </div>
                  <div className="pv-item-meta">{ui("{count} 条评价", { count: cand.count })}</div>
                </button>
              ))}
            </div>
          )}
          {reviewResult?.reviews && (
            <div className="pv-list">
              {reviewResult.course && (
                <div className="pv-muted">
                  {reviewResult.course} {reviewResult.teacher ?? ""}, 均分 {String(reviewResult.avg ?? "—")}, 共 {reviewResult.count ?? reviewResult.reviews.length} 条
                </div>
              )}
              {reviewResult.reviews.length === 0 && <div className="pv-empty">{ui("暂无匹配的课程评价")}</div>}
              {reviewResult.reviews.map((rv, i) => (
                <div key={i} className="pv-panel">
                  <div className="pv-panel-head">
                    <span>{ui("评分")} {String(rv.rating ?? "—")}</span>
                    <span className="pv-muted">{formatSemesterLabel(rv.semester || "")}</span>
                  </div>
                  <pre className="pv-plain">{rv.comment || ""}</pre>
                </div>
              ))}
            </div>
          )}

            </>}
          </div>
        </section>

        <div className="xk-divider" role="separator" aria-orientation="vertical" aria-label={ui("调整查课和课表宽度")}
          aria-valuemin={32} aria-valuemax={56} aria-valuenow={Math.round(split)} tabIndex={0}
          onKeyDown={event => {
            if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
            event.preventDefault(); setSplitRatio(split + (event.key === "ArrowLeft" ? -2 : 2));
          }}
          onPointerDown={event => { event.currentTarget.setPointerCapture(event.pointerId); }}
          onPointerMove={event => {
            if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
            const bounds = workspaceRef.current?.getBoundingClientRect();
            if (bounds) setSplitRatio((event.clientX - bounds.left) / bounds.width * 100);
          }} />

        <section className="pilot-xk-pane xk-deck" aria-label={ui("排课方案")}>
          <nav className="xk-deck-tabs" aria-label={ui("排课方案")}>
            {([["preview", "课表预览"], ["volunteers", "志愿调整"], ["stage", "暂存箱"], ["drafts", "草稿"], ["smart", "智能选课"]] as const).map(([id, label]) => {
              const count = id === "stage" ? plan.length : id === "drafts" ? termDrafts.length : 0;
              return <button key={id} type="button" aria-pressed={deck === id || deck === "solver" && id === "stage"} onClick={() => setDeck(id)}>{ui(label)}{count > 0 && <small>{count}</small>}</button>;
            })}
          </nav>
          <div className="xk-deck-body">
            {deck === "volunteers" && <SelectionVolunteers loading={enrolledBusy} disabled={actionBusy || enrolledBusy}
              rows={selectedCourses.map(course => ({ id: courseKey(course), title: courseTitle(course), subtitle: course.teacher,
                flag: course.priorityVolunteer ? "rx" : course.flag ?? flagOf(course), rank: course.priorityVolunteer ? 0 : course.zy }))}
              flagName={flagLabel} feedback={volunteerFeedback}
              estimate={(id, rank) => {
                const course = selectedCourses.find(item => courseKey(item) === id);
                if (!course || queuePhase !== false) return null;
                const current = course.priorityVolunteer ? 0 : course.zy;
                return estimateSelection(volunteers[id], course.priorityVolunteer ? "rx" : course.flag ?? flagOf(course), rank, current)?.chance ?? null;
              }}
              change={(id, rank) => { const course = selectedCourses.find(item => courseKey(item) === id); if (course) void submitChangeZy(course, rank); }}
              open={id => { const course = selectedCourses.find(item => courseKey(item) === id); if (course) void openCourse(course); }} />}
            {deck === "preview" && <div className="xk-preview-card xk-surface">
              <div className="xk-preview-heading">
                <strong>{ui("课表预览")}</strong>
                <span>{ui("{count} 门 · {credits} 学分", { count: previewCourses.length, credits: previewCourses.filter(c => !c.isQueue).reduce((sum, c) => sum + c.credit, 0) })}</span>
              </div>
              <div className="xk-preview-toolbar">
                <div className="xk-preview-modes">
                  <button type="button" aria-pressed={previewMode === "selected"} onClick={() => { setPreviewMode("selected"); setPreview(null); }}>{ui("当前已选")}</button>
                  <button type="button" aria-pressed={previewMode === "stage"} onClick={() => { setPreviewMode("stage"); setPreview(null); }}>{ui("预览暂存")}</button>
                  {preview && <button type="button" aria-pressed={previewMode === "custom"} onClick={() => setPreviewMode("custom")}>{previewLabel}</button>}
                </div>
                <button type="button" className="pilot-tool" aria-pressed={weekdaysOnly} onClick={() => setWeekdaysOnly(!weekdaysOnly)}>
                  {ui(weekdaysOnly ? "显示周末" : "隐藏周末")}
                </button>
                <details className="xk-block-editor">
                  <summary>{ui("添加占用")}</summary>
                  <form className="pv-row" onSubmit={event => {
                    event.preventDefault();
                    const toMinutes = (value: string) => { const [hour, minute] = value.split(":").map(Number); return 60 * hour! + minute!; };
                    const label = blockLabel.trim(), start = toMinutes(blockStart), end = toMinutes(blockEnd);
                    if (!label || !semester || !Number.isInteger(start) || !Number.isInteger(end) || end <= start) return;
                    setOccupied(previous => [...previous, { semester, day: blockDay, start, end, label }]); setBlockLabel("");
                  }}>
                    <input className="pv-input" aria-label={ui("占用名称")} placeholder={ui("占用名称")} value={blockLabel} onChange={e => setBlockLabel(e.target.value)} required />
                    <select className="pv-select" aria-label={ui("占用星期")} value={blockDay} onChange={e => setBlockDay(Number(e.target.value))}>
                      {DAYS.map((day, index) => <option key={day} value={index + 1}>{ui(`周${day}`)}</option>)}
                    </select>
                    <label>{ui("开始时间")} <input className="pv-select" type="time" value={blockStart} onChange={e => setBlockStart(e.target.value)} required /></label>
                    <label>{ui("结束时间")} <input className="pv-select" type="time" value={blockEnd} onChange={e => setBlockEnd(e.target.value)} required /></label>
                    <button type="submit" className="pilot-tool" disabled={!semester || !blockLabel.trim()}>{ui("保存占用")}</button>
                  </form>
                  {blocks.map((block, index) => <div className="pv-toolbar" key={index}>
                    <span>{block.label} · {ui(`周${DAYS[block.day - 1]}`)} {formatSelectionClock(block.start)}–{formatSelectionClock(block.end)}</span>
                    <button type="button" className="pilot-tool" onClick={() => setOccupied(previous => previous.filter(item => item !== block))}>{ui("移除")}</button>
                  </div>)}
                </details>
              </div>
              <SelectionWeek items={timetableItems} weekdaysOnly={weekdaysOnly} renderActions={id => {
                const course = previewCourses.find(item => courseKey(item) === id);
                return course ? renderOfficialVolunteer(selectedByKey.get(sectionKey(course)), true) : null;
              }} onJump={id => {
                const course = previewCourses.find(item => courseKey(item) === id);
                if (course) jumpToCourse(course);
              }} />
            </div>}

            {deck === "stage" && <div className="xk-stage-list xk-surface">
              <header className="xk-panel-title"><strong>{ui("暂存箱")}</strong>
                <button type="button" className="xk-small" onClick={() => setDeck("solver")}>{ui("约束组合")}</button></header>
              {!plan.length && <p className="pv-empty">{ui("查到合适的班次后，可先加入暂存箱。")}</p>}
              {groupedStage.map(group => <section key={group[0]!.code} className="xk-stage-group">
                <header>
                  <button type="button" className="xk-course-open" onClick={() => jumpToCourse(group[0]!)}><strong>{courseTitle(group[0]!)}</strong></button>
                  <label className="pilot-check"><input type="checkbox" checked={required.includes(group[0]!.code)} onChange={e =>
                    setRequired(previous => e.target.checked ? [...previous, group[0]!.code] : previous.filter(code => code !== group[0]!.code))} />{ui("组合必选")}</label>
                </header>
                {group.map(course => {
                  const choice = stageCourse(course);
                  const probability = probabilityOf(choice);
                  return <article className="xk-course-card" key={courseKey(course)}>
                    <button type="button" className="xk-course-open" onClick={() => void openCourse(course)}>
                      <strong>{[course.seq, course.teacher].filter(Boolean).join(" · ")}</strong>
                      <span>{classTime(course) || ui("时间待定")}</span>
                    </button>
                    <div className="xk-stage-details">
                      {reviewSummaries[courseKey(course)] && <SelectionRating avg={reviewSummaries[courseKey(course)]!.avg}
                        count={reviewSummaries[courseKey(course)]!.count} onClick={() => setReviewTarget(reviewOf(course))} />}
                      {renderClassStats(course, choice.flag, choice.zy)}
                    </div>
                    <div className="xk-card-actions">
                      <select className="pv-select" aria-label={ui("选课类别")} value={choice.flag} onChange={e => updateStage(course, { flag: e.target.value as SelectionFlag, zy: choice.zy! })}>
                        {allowedSelectionFlags(flagOf(course)).map(flag => <option key={flag} value={flag}>{ui(flagLabel(flag))}</option>)}
                      </select>
                      <select className="pv-select" aria-label={ui("志愿")} value={choice.zy} onChange={e => updateStage(course, { flag: choice.flag!, zy: Number(e.target.value) })}>
                        {[1, 2, 3].map(preference => <option key={preference} value={preference}>{ui("第 {choice} 志愿", { choice: preference })}</option>)}
                      </select>
                      <small className="pv-muted">{probability ? ui("预估 {percent}%", { percent: Math.round(probability.chance * 100) }) : queueTextOf(course)}</small>
                      <button type="button" className="pilot-tool" onClick={() => togglePlan(course)}>{ui("移除")}</button>
                    </div>
                  </article>;
                })}
              </section>)}
            </div>}

            {deck === "solver" && <div className="xk-solver xk-surface">
              <header className="xk-panel-title"><strong>{ui("约束组合")}</strong><button type="button" className="xk-small" onClick={() => setDeck("stage")}>{ui("暂存箱")}</button></header>
                          <p className="pv-note">{ui("按已选课表排除冲突，同一门课最多选一个班次。遇到待定时间的课程需另行核对。")}</p>
            <div className="pv-row">
              <label>{ui("最小学分")} <input className="pv-input" type="number" min={0} max={40} value={minCredits} onChange={e => setMinCredits(Math.max(0, Number(e.target.value)))} /></label>
              <label>{ui("最大学分")} <input className="pv-input" type="number" min={0} max={40} value={maxCredits} onChange={e => setMaxCredits(Math.max(0, Number(e.target.value)))} /></label>
              <label className="pilot-check"><input type="checkbox" checked={avoidEarly} onChange={e => setAvoidEarly(e.target.checked)} />{ui("避开早八")}</label>
              <label className="pilot-check"><input type="checkbox" checked={avoidLate} onChange={e => setAvoidLate(e.target.checked)} />{ui("避开晚课")}</label>
              <label className="pilot-check"><input type="checkbox" checked={onlyFeasible} onChange={e => setOnlyFeasible(e.target.checked)} />{ui("仅组合有余量班次")}</label>
              <label>{ui("组合目标")} <select className="pv-select" value={objective} onChange={e => setObjective(e.target.value as StageComboObjective)}>
                <option value="balanced">{ui("均衡")}</option><option value="safe">{ui("余量优先")}</option><option value="no_early">{ui("晚开始")}</option>
                <option value="compact">{ui("集中排课")}</option><option value="max_credits">{ui("学分最多")}</option>
              </select></label>
              <button type="button" className="pt-btn" disabled={!plan.length} onClick={solve}>{ui("生成组合")}</button>
            </div>
            <div className="pv-row" role="group" aria-label={ui("全天留空")}>
              <span>{ui("全天留空")}</span>
              {DAYS.slice(0, 5).map((day, index) => <button key={day} type="button" className="pt-pill pt-pill--sm"
                aria-pressed={freeWeekdays.includes(index + 1)} onClick={() => setFreeWeekdays(current =>
                  current.includes(index + 1) ? current.filter(value => value !== index + 1) : [...current, index + 1])}>{ui(`周${day}`)}</button>)}
            </div>
            {combinations && (combinations.solutions.length ? <div className="pv-list">{combinations.solutions.map(solution => (
              <button key={solution.id} type="button" className="pv-item" onClick={() => previewDraft([...selectedCourses, ...solution.courses.flatMap(course => plan.filter(item => courseKey(item) === courseKey(course)))], ui("方案 {index}", { index: solution.rank }))}>
                <span className="pv-item-main"><strong>{ui("方案 {index}，新增 {credits} 学分", { index: solution.rank, credits: solution.addedCredits })}</strong><small className="pv-item-sub">{solution.courses.map(c => c.name).join("、")}</small></span>
                <span className="pv-muted">{ui("预览课表")}</span>
              </button>
            ))}</div> : <p className="pv-note" role="status">{ui("当前暂存课和条件无法组成可排课的方案。")}</p>)}

            </div>}

            {deck === "smart" && <div className="xk-smart">
              <section className="xk-surface xk-smart-card">
                <h2>{ui("我的选课偏好")}</h2>
                <textarea className="pv-input" aria-label={ui("我的选课偏好")} value={smartPreference} maxLength={1500}
                  onChange={event => setSmartPreference(event.target.value)}
                  placeholder={ui("例如周五下午留空，优先评价高的老师")} />
              </section>
              <section className="xk-surface xk-smart-card">
                <h2>{ui("课程搜索")}</h2>
                <p>{ui("结合当前筛选和课表，从不冲突的班次中推荐。")}</p>
                <textarea className="pv-input" aria-label={ui("想找什么课")} value={smartQuery} maxLength={1000}
                  onChange={event => setSmartQuery(event.target.value)} placeholder={ui("例如周四下午有空，想找一门有趣的任选课")} />
                <button type="button" className="xk-small xk-primary" disabled={!!smartBusy || !smartQuery.trim() || !semester}
                  onClick={() => void runSmart("search")}>{ui(smartBusy === "search" ? "正在查找…" : "搜索推荐")}</button>
              </section>
              <section className="xk-surface xk-smart-card">
                <h2>{ui("智能排课")}</h2>
                <p>{ui("结合培养方案、备选课程与偏好生成课表，方案存入本学期草稿。")}</p>
                <button type="button" className="xk-small xk-primary" disabled={!!smartBusy || !semester || enrolledBusy}
                  onClick={() => void runSmart("schedule")}>{ui(smartBusy === "schedule" ? "正在生成…" : "生成课表")}</button>
              </section>
              {smartResult && <section className="xk-surface xk-smart-card" aria-label={ui("推荐结果")}>
                <h2>{ui("推荐结果")}</h2>
                {smartResult.summary && <p>{smartResult.summary}</p>}
                {smartResult.draft && <button type="button" className="xk-small" onClick={() => previewDraft(smartResult.draft!.courses, smartResult.draft!.title)}>
                  {ui("预览已保存草稿")}
                </button>}
                {smartResult.courses.map(({ course, reason }) => <div className="xk-smart-recommendation" key={courseKey(course)}>
                  <div><strong>{courseTitle(course)}</strong><small>{[courseKey(course), course.teacher, classTime(course)].filter(Boolean).join(" · ")}</small>
                    {reason && <p>{reason}</p>}</div>
                  {!smartResult.draft && <button type="button" className="xk-small" onClick={() => togglePlan(course)}>{ui(staged.has(courseKey(course)) ? "已暂存" : "暂存")}</button>}
                </div>)}
                {smartResult.suggestions.length > 0 && <ul>{smartResult.suggestions.map((suggestion, index) => <li key={index}>{suggestion}</li>)}</ul>}
              </section>}
              {smartDone && !smartResult?.courses.length && <p className="pv-empty" role="status">{ui("暂无符合条件的班次方案")}</p>}
            </div>}
            {deck === "drafts" && <div className="xk-drafts xk-surface">
              <div className="xk-draft-actions">
                <input className="pv-input" aria-label={ui("草稿名称")} placeholder={ui("草稿名称")} value={draftName} onChange={e => setDraftName(e.target.value)} />
                <button type="button" className="pt-btn" onClick={saveDraft} disabled={!draftName.trim() || !semester || !(preview ?? plan).length}>{ui("保存草稿")}</button>
                <input ref={importRef} type="file" accept=".json" hidden onChange={e => e.target.files?.[0] && void importPlan(e.target.files[0])} />
                <button type="button" className="pilot-tool" onClick={() => importRef.current?.click()}>{ui("导入 JSON")}</button>
                <button type="button" className="pilot-tool" onClick={() => exportPlan()}>{ui("导出 JSON")}</button>
              </div>
              {submissionStatus && <p className="pv-note" role="status">{submissionStatus}</p>}
              {termDrafts.length === 0 && <p className="pv-empty">{ui("当前学期暂无草稿。")}</p>}
              {termDrafts.map(draft => <article className="xk-draft-card" key={draft.id}>
                <details>
                  <summary>{draft.title}<small>{draft.courses.length} {ui("门课")}</small></summary>
                  {draft.courses.map(course => <div className="pv-toolbar" key={courseKey(course)}>
                    <button type="button" className="pilot-tool" onClick={() => jumpToCourse(course)}>{courseTitle(course)}</button>
                    <small>{[course.seq, course.teacher, classTime(course)].filter(Boolean).join(" · ")}</small>
                    {selectedByKey.get(sectionKey(course))?.priorityVolunteer ? <small>{ui("任选优先志愿")}</small> :
                      <select className="pv-select" aria-label={ui("草稿志愿")} value={course.zy ?? 3} disabled={actionBusy}
                        onChange={event => updateDraftPreference(draft, course, Number(event.target.value))}>
                        {[1, 2, 3].map(choice => <option key={choice} value={choice}>{ui("第 {choice} 志愿", { choice })}</option>)}
                      </select>}
                  </div>)}
                </details>
                <div className="xk-card-actions">
                  <button type="button" className="pilot-tool" onClick={() => previewDraft(draft.courses, draft.title)}>{ui("预览")}</button>
                  <button type="button" className="pilot-tool" onClick={() => {
                    if (plan.length && !window.confirm(ui("用此草稿替换暂存课程？"))) return;
                    setPlan(draft.courses); setDeck("stage");
                  }}>{ui("载入暂存")}</button>
                  <button type="button" className="pilot-tool" onClick={() => exportPlan(draft)}>{ui("导出")}</button>
                  <button type="button" className="pilot-tool" onClick={() => {
                    if (window.confirm(ui("删除草稿 {name}？", { name: draft.title }))) setDrafts(previous => previous.filter(item => item.id !== draft.id));
                  }}>{ui("删除")}</button>
                  <button type="button" className="pt-pill pt-pill--sm" disabled={actionBusy || enrolledBusy || !draft.courses.length}
                    onClick={() => void submitDraft(draft)}>{ui(actionBusy ? "提交中……" : "应用草稿")}</button>
                </div>
              </article>)}
            </div>}
          </div>
        </section>
      </div>
      {reviewPresence.content && <div className={reviewPresence.leaving ? "pfp-layer is-leaving" : "pfp-layer"}
        role="dialog" aria-modal={!reviewPresence.leaving || undefined} aria-label={ui("课程评价")} inert={reviewPresence.leaving || undefined}>
        <button type="button" className="pfp-backdrop" aria-label={ui("关闭")} onClick={() => setReviewTarget(null)} />
        <section className="pfp-card xk-review-dialog" onKeyDown={event => { if (event.key === "Escape") setReviewTarget(null); }}>
          <header className="pfp-head">
            <div className="pfp-title-wrap"><h2 className="pfp-title">{courseTitle(reviewPresence.content)}</h2>
              <div className="pfp-sub">{[reviewDetails?.teacher ?? reviewPresence.content.teacher, ui("THU选课社区")].filter(Boolean).join(" · ")}</div>
            </div>
            <button type="button" className="pilot-icon-btn" aria-label={ui("关闭课评")} onClick={() => setReviewTarget(null)}>×</button>
          </header>
          <div className="pfp-body xk-review-body">
            {reviewDetails?.avg !== undefined && <div className="xk-review-summary">
              <strong>★ {Number(reviewDetails.avg).toFixed(1)}</strong>
              <small>{ui("{count} 条评价", { count: reviewDetails.count ?? reviewDetails.reviews?.length ?? 0 })}</small>
            </div>}
            <div className="xk-row-tools">
              <a className="xk-small" href={reviewDetails?.source ?? reviewSource} target="_blank" rel="noreferrer">{ui("打开社区原页")}</a>
              {reviewDetails?.writeUrl && <a className="xk-small" href={reviewDetails.writeUrl} target="_blank" rel="noreferrer">{ui("去写点评")}</a>}
            </div>
            {!reviewDetails && <p className="pv-empty">{ui("正在读取点评…")}</p>}
            {reviewDetails?.candidates?.map((candidate, index) => <button className="xk-review-option xk-surface"
              type="button" key={candidate.id ?? index} onClick={() => setReviewTarget({ name: candidate.course, teacher: candidate.teacher, id: candidate.id })}>
              <strong>{candidate.teacher || candidate.course}</strong>
              <span>{candidate.avg === undefined ? "" : `★ ${Number(candidate.avg).toFixed(1)} · `}{ui("{count} 条评价", { count: candidate.count })}</span>
            </button>)}
            {reviewDetails?.reviews?.map((review, index) => <article className="xk-review-entry" key={index}>
              <div><strong>★ {String(review.rating ?? "—")}</strong>
                <span>{[review.score, review.author ?? review.user_name, formatSemesterLabel(review.semester ?? ""), review.created_at?.slice(0, 10)].filter(Boolean).join(" · ")}</span>
              </div><p>{review.comment}</p>
            </article>)}
            {reviewDetails?.reviews?.length === 0 && <p className="pv-empty">{ui("暂无匹配的课程评价")}</p>}
          </div>
        </section>
      </div>}
      {displayCourse && (
        <div className={coursePresence.leaving ? "pfp-layer is-leaving" : "pfp-layer"} role="dialog" aria-modal={coursePresence.leaving ? undefined : true}
          aria-label={courseTitle(displayCourse)} inert={coursePresence.leaving || undefined} aria-hidden={coursePresence.leaving || undefined}>
          <button type="button" className="pfp-backdrop" aria-label={ui("关闭详情")} onClick={() => setActiveCourse(null)} />
          <div className="pfp-card" style={{ maxWidth: 680 }}>
            <div className="pfp-head">
              <div className="pfp-title-wrap">
                <div className="pfp-title">{courseTitle(displayCourse)}</div>
                <div className="pfp-sub">
                  {[courseKey(displayCourse), displayCourse.teacher, courseCredits(displayCourse.credit), classTime(displayCourse)].filter(Boolean).join(", ")}
                </div>
              </div>
              <button type="button" className="pilot-icon-btn" onClick={() => setActiveCourse(null)} aria-label={ui("关闭")}>
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                  <path d="M6 6l12 12M18 6L6 18" />
                </svg>
              </button>
            </div>
            <div className="pfp-body" style={{ padding: 20, display: "flex", flexDirection: "column", gap: 14 }}>
              {renderOfficialVolunteer(selectedByKey.get(sectionKey(displayCourse)))}
              <div className="pv-row">
                <select className="pv-select" aria-label={ui("选课类别")} value={pickFlag} onChange={(e) => setPickFlag(e.target.value as SelectionFlag)}>
                  {allowedSelectionFlags(flagOf(displayCourse)).map(flag => <option key={flag} value={flag}>{ui(flagLabel(flag))}</option>)}
                </select>
                <select className="pv-select" aria-label={ui("志愿")} value={pickZy} onChange={(e) => setPickZy(Number(e.target.value))}>
                  {[1, 2, 3].map((z) => (
                    <option key={z} value={z}>
                      {ui("第 {choice} 志愿", { choice: z })}
                    </option>
                  ))}
                </select>
                <button type="button" className="pt-btn" disabled={actionBusy || enrolledBusy || !displayCourse.seq || Boolean(displayCourse.origin) || selected.some(row => row.code === displayCourse.code)} onClick={() => void submitSelect(displayCourse, { flag: pickFlag, zy: pickZy })}>
                  {actionBusy ? ui("提交中……") : ui("提交选课")}
                </button>
                <button type="button" className="pt-pill pt-pill--sm" onClick={() => togglePlan(displayCourse, { flag: pickFlag, zy: pickZy })}>
                  {plan.some((x) => courseKey(x) === courseKey(displayCourse)) ? ui("移出备选") : ui("加入备选")}
                </button>
              </div>
              {(queuePhase === true || flagOf(displayCourse) === "ty") && renderClassStats(displayCourse, pickFlag, pickZy, (flag, zy) => {
                setPickFlag(flag);
                setPickZy(zy);
              })}
              {queuePhase === false && flagOf(displayCourse) !== "ty" && volunteers[courseKey(displayCourse)] && <div className="pv-table-wrap">
                <table className="xk-probabilities" aria-label={ui("志愿统计")}>
                  <thead><tr><th>{ui("选课类别")}</th>{[1, 2, 3].map(choice => <th key={choice}>{ui("第 {choice} 志愿", { choice })}</th>)}</tr></thead>
                  <tbody>{allowedSelectionFlags(flagOf(displayCourse)).map(flag => <tr key={flag}><th>{ui(flagLabel(flag))}</th>
                    {[1, 2, 3].map(choice => {
                      const p = probabilityOf(displayCourse, flag, choice);
                      return <td key={choice}>{p ? <button type="button" className="pilot-tool" onClick={() => { setPickFlag(flag); setPickZy(choice); }}>
                        {Math.round(p.chance * 100)}% <small>{p.applicants}/{p.seats}</small>
                      </button> : "—"}</td>;
                    })}</tr>)}</tbody>
                </table>
              </div>}
              <pre className="pv-plain">{detailText}</pre>
              {courseReviews && courseReviews.reviews.length > 0 && (
                <div className="pv-list">
                  <div className="pv-muted">
                    <a href={reviewSource} target="_blank" rel="noreferrer">{ui("THU选课社区")}</a>
                    {" · "}{ui("均分 {average}，{count} 条评价", { average: String(courseReviews.avg ?? "—"), count: courseReviews.count ?? courseReviews.reviews.length })}
                  </div>
                  {courseReviews.reviews.slice(0, 6).map((rv, i) => (
                    <div key={i} className="pv-panel">
                      <div className="pv-panel-head">
                        <span>{ui("评分")} {String(rv.rating ?? "—")}</span>
                        <span className="pv-muted">{[rv.user_name ?? rv.author, rv.semester].filter(Boolean).join(" · ")}</span>
                      </div>
                      <pre className="pv-plain">{rv.comment || ""}</pre>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
