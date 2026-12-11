import { campusDate, campusWeek, shiftCampusDate } from "./campusAgenda.ts";
import { classroomCode } from "./classroomAvailability.ts";
import { parseCampusIntent, type CampusIntent } from "./campusIntent.ts";
import { CAMPUS_PERIODS } from "./scheduleTime.ts";
import type { MockCourse } from "./mockData.ts";

export type ReadKind = "deadlines" | "schedule" | "exams" | "balance" | "files" | "notices" | "inbox" | "services" | "classrooms";
const READ_SERVICES = new Set<ReadKind>(["deadlines", "schedule", "exams", "balance", "files", "notices", "inbox", "services", "classrooms"]);
type CalendarFollowUp = { kind: "calendar"; title?: string };
export type EverydayIntent =
  | { kind: "read"; view: ReadKind; query: string; date?: string; endDate?: string; next?: boolean; keyword?: string;
      nextDays?: number; period?: number; classesOnly?: boolean; upcoming?: boolean; courseTopic?: string;
      building?: string; room?: string; floor?: number; after?: CalendarFollowUp; actions?: CampusIntent[] }
  | { kind: "calendar"; title: string; date: string; start: string; end: string; location: string; allDay: boolean; publishedHours?: boolean }
  | { kind: "mail"; to: string; subject: string; body: string }
  | { kind: "navigate"; view: "rooms" | "spaces" | "sports" | "visit" | "cloud" | "xk"; date?: string; query: string };

const PREFIX = /^(?:ifgo\s*[:：]?\s*|我想(?:要)?\s*|请(?:帮我)?\s*|帮我\s*)/i;
const NO = /别|不要|不想|不需要|(?:don't|do not)\b/i;
const UNCERTAIN_WRITE = /怎么|如何|能不能|能否|可以吗|可不可以|how to|how do|或者|还是/i;
const ASK = /看|查|还有|什么时候|几点|多久|哪些|有啥|有课|多少|是啥|是什么|哪天|有没有|\b(?:show|check|find|list|my|what|when)\b/i;
const NAV = /预约|约(?:个|一下|明天|今天)|预定|预订|订场|订一个|选个|打开|有没有|查|\b(?:reserve|book|open|find)\b/i;
const INBOX = /邮箱|收件箱|邮件|inbox|email/i;
const XIAODA_NAMES = /^(?:清小搭(?:智能体)?|清华(?:大学)?智能体(?:平台)?|xiaoda|tsinghua (?:ai )?agents?)$/i;
const TIME = /(?<!\d)([01]?\d|2[0-3]):([0-5]\d)(?!\d)/g;
const DATE = /(?<!\d)(?:(\d{4})[年/-])?(\d{1,2})[月/-](\d{1,2})(?:[日号])?(?!\d)/;
const TIME_ZH = /(上午|早上|凌晨|中午|下午|晚上|晚间)?\s*([一二两三四五六七八九十]{1,3}|\d{1,2})点(?:(半|一刻|三刻)|(?:([0-5]?\d)分))?/g;
const HOUR_DIGITS = "零一二三四五六七八九";
function hourNumber(value: string) {
  const text = value.replace("两", "二");
  if (/^\d+$/.test(text)) return Number(text);
  if (!text.includes("十")) return HOUR_DIGITS.indexOf(text);
  const [head, tail] = text.split("十");
  return (head ? HOUR_DIGITS.indexOf(head) : 1) * 10 + (tail ? HOUR_DIGITS.indexOf(tail) : 0);
}

const DATE_WORD = /今天|明天|明日|后天|昨日|昨天|today|tomorrow|yesterday/i;
const RECENT = /最近|近期|接下来|快到期|upcoming|latest|due soon/i;
const HOMEWORK = /作业|截止|ddl|deadlines?|assignments?|homework/i;
const CLASSROOM_AVAILABILITY = /空(?:闲|余)?教室|(?:empty|available|free) classroom/i;
const CALENDAR_REQUEST = /(?:加|建|安排|记入|写进|放进).{0,14}(?:日程|日历)|\b(?:add|create|put|schedule)\b.{0,30}\b(?:calendar|event)\b/i;

export function parseXiaodaEntry(raw: string): { kind: "browse" } | { kind: "ask"; question: string } | null {
  const text = raw.trim().replace(/^ifgo(?:\s+|\s*[:：]\s*)/i, "").replace(/^我想(?:要)?\s*/, "");
  const ask = /^(?:问\s*清小搭|ask\s+xiaoda\b)[\s:：，,]*(.*)$/is.exec(text);
  if (ask) return { kind: "ask", question: ask[1]! };
  const target = text.normalize("NFKC").replace(/^(?:去\s*)?(?:看看|看一下|查看|打开|进入|浏览|了解(?:一下)?|(?:open|show(?: me)?|browse)\s+)\s*/i, "")
    .replace(/[.?!。]+$/, "").trim().replace(/\s+/g, " ");
  return XIAODA_NAMES.test(target) ? { kind: "browse" } : null;
}

function normalizeCourseTopic(value: string): string {
  return value.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
}

export function coursesByTopic(courses: MockCourse[], topic: string): MockCourse[] {
  const term = normalizeCourseTopic(topic);
  if (!term) return [];
  return courses.filter(course => [course.ref.label, course.englishName, course.courseNumber].some(value =>
    value && normalizeCourseTopic(value) === term));
}

function homeworkCourseTopic(text: string): string | undefined {
  const phrase = /^(.+?)(?:作业|homework|assignments?)(?:\s*(?:有哪些|是什么|什么时候截止|[？?。]))?$/i.exec(text)?.[1];
  if (!phrase || /第\s*[一二两三四五六七八九十0-9]+\s*(?:次|份|个)?\s*$/.test(phrase)) return undefined;
  const cleaned = phrase.replace(/^(?:(?:(?:去\s*)?(?:查看|查找|查一?下|查一?查|看一?下|看一?看|找一下|查|看|找)|列出|我(?:的)?|最近|近期|接下来|快到期|未提交|待交|还有|哪些|有|的|upcoming\b|latest\b|show\b|check\b|find\b|my\b)\s*|[一二两三四五六七1-7]\s*天(?:内|以内)\s*)+/i, "")
    .replace(/(?:\s*(?:课|课程|的))+\s*$/u, "").trim();
  return cleaned && cleaned.length <= 60 && !/(?:有啥|还有|哪些|什么时候|怎么|为什么|怎么办|到期|不想|在内|是否|期间|没交|未交)/.test(cleaned) ? cleaned : undefined;
}

export function isDirectHomeworkRequest(raw: string, intent: EverydayIntent | null) {
  return intent?.kind === "read" && intent.view === "deadlines" && Boolean(intent.courseTopic) &&
    !/[，,；;、\n]|然后|顺便|同时|另外|再(?:查|看|帮)|\b(?:also|and then)\b/i.test(raw);
}

function requestedPeriod(text: string) {
  const ordinal = /第\s*([一二两三四五六七八九十0-9]{1,3})\s*(?:大\s*)?节/.exec(text)?.[1];
  if (ordinal) {
    const period = hourNumber(ordinal);
    return period >= 1 && period <= CAMPUS_PERIODS.length ? period : undefined;
  }
  const words = ["first", "second", "third", "fourth", "fifth", "sixth"];
  const english = /\b(first|second|third|fourth|fifth|sixth)\s+(?:class|period)\b/i.exec(text)?.[1];
  return english ? words.indexOf(english.toLowerCase()) + 1 : undefined;
}

function explicitDate(text: string, today: string) {
  const exact = DATE.exec(text);
  if (exact) {
    const value = `${exact[1] ?? today.slice(0, 4)}-${exact[2]!.padStart(2, "0")}-${exact[3]!.padStart(2, "0")}`;
    const day = Date.parse(`${value}T12:00:00Z`);
    if (Number.isFinite(day) && new Date(day).toISOString().slice(0, 10) === value) return value;
    return undefined;
  }
  if (/后天/i.test(text)) return shiftCampusDate(today, 2);
  if (/明天|明日|tomorrow/i.test(text)) return shiftCampusDate(today, 1);
  if (/昨天|昨日|yesterday/i.test(text)) return shiftCampusDate(today, -1);
  if (/今天|today/i.test(text)) return today;
  const weekday = /(?:(下|上|本|这)\s*)?(?:周|星期|礼拜)([一二三四五六日天])/.exec(text);
  if (weekday) {
    const slot = "一二三四五六日".indexOf(weekday[2] === "天" ? "日" : weekday[2]!);
    const current = (new Date(`${today}T12:00:00Z`).getUTCDay() + 6) % 7;
    let offset = slot - current + (weekday[1] === "下" ? 7 : weekday[1] === "上" ? -7 : 0);
    if (!weekday[1] && offset < 0) offset += 7;
    return shiftCampusDate(today, offset);
  }
  const english = /\b(?:(next|this|last)\s+)?(monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/i.exec(text.toLowerCase());
  if (english) {
    const days = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];
    const offset = days.indexOf(english[2]!) + (english[1] === "next" ? 7 : english[1] === "last" ? -7 : 0);
    return shiftCampusDate(campusWeek(today), offset);
  }
}

function calendarDate(value: unknown): string | undefined {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return undefined;
  const date = new Date(value + "T12:00:00Z");
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value ? value : undefined;
}

function requestedWeek(text: string, today: string) {
  const offset = /下周|下星期|下个礼拜|\bnext week\b/i.test(text) ? 7
    : /本周|这周|这星期|这个礼拜|\bthis week\b/i.test(text) ? 0
      : /上周|上星期|上个礼拜|\blast week\b/i.test(text) ? -7 : undefined;
  return offset === undefined ? undefined : shiftCampusDate(campusWeek(today), offset);
}

function requestedFloor(text: string) {
  const floor = /(?:第\s*)?([一二两三四五六七八九十]{1,3}|\d{1,2})\s*(?:楼(?!栋)|层)|\bfloor\s*(\d{1,2})\b|(?<![A-Z0-9])(\d{1,2})F\b/i.exec(text);
  if (!floor) return undefined;
  const number = hourNumber(floor[1] ?? floor[2] ?? floor[3]!);
  return number >= 0 && number <= 30 ? number : undefined;
}

export function independentCampusActions(query: string, today: string, planned?: unknown) {
  const source = query.normalize("NFKC");
  const clauses = source.split(/(?<!\d),|,(?!\d)|[。;\n]|然后|顺便|同时|另外|\b(?:and then|then|also)\b/i);
  const actions = new Map<CampusIntent["kind"], CampusIntent>();
  const add = (clause: string, kind?: unknown) => {
    const intent = parseCampusIntent(clause, today);
    if (intent && (kind === undefined || kind === intent.kind) && !actions.has(intent.kind)) actions.set(intent.kind, intent);
  };
  if (clauses.length > 1) for (const clause of clauses) add(clause);
  if (Array.isArray(planned)) for (const step of planned.slice(0, 4)) {
    if (!step || typeof step.quote !== "string" || typeof step.kind !== "string") continue;
    const quote = step.quote.normalize("NFKC").trim();
    // Use the full clause so a quoted fragment cannot drop a negation or the requested payment channel.
    const clause = quote && clauses.find(part => part.includes(quote));
    if (clause) add(clause, step.kind);
  }
  return actions.size ? [...actions.values()] : undefined;
}

export function applyCampusReadPlan(query: string, value: unknown, today = campusDate()): EverydayIntent | null {
  if (!value || typeof value !== "object") return null;
  const plan = value as { view?: ReadKind; date?: unknown; endDate?: unknown; period?: unknown; keyword?: unknown;
    courseTopic?: unknown; next?: unknown; classesOnly?: unknown; upcoming?: unknown; building?: unknown; room?: unknown;
    floor?: unknown; after?: { kind?: unknown; title?: unknown }; actions?: unknown };
  if (!plan.view || !READ_SERVICES.has(plan.view)) return null;
  const explicit = explicitDate(query, today);
  const week = !explicit ? requestedWeek(query, today) : undefined;
  const date = explicit ?? week ?? calendarDate(plan.date);
  const end = week ? shiftCampusDate(week, 6) : calendarDate(plan.endDate);
  const endDate = date && end && end > date && end <= shiftCampusDate(date, 31) ? end : undefined;
  const period = requestedPeriod(query) ?? (typeof plan.period === "number" && Number.isInteger(plan.period) &&
    plan.period >= 1 && plan.period <= CAMPUS_PERIODS.length ? plan.period : undefined);
  const stringField = (field: unknown) => typeof field === "string" ? field.trim().slice(0, 60) || undefined : undefined;
  const room = plan.view === "classrooms" ? classroomCode(query) ?? stringField(plan.room) : undefined;
  const floor = requestedFloor(query) ?? (typeof plan.floor === "number" && Number.isInteger(plan.floor) && plan.floor >= 0 && plan.floor <= 30 ? plan.floor : undefined);
  const after: CalendarFollowUp | undefined = plan.view === "classrooms" && !NO.test(query) &&
    (plan.after?.kind === "calendar" || CALENDAR_REQUEST.test(query)) ? { kind: "calendar", title: stringField(plan.after?.title) } : undefined;
  return { kind: "read", view: plan.view, query, date, endDate, actions: independentCampusActions(query, today, plan.actions),
    ...(plan.view === "classrooms" ? { building: stringField(plan.building), room, floor, after } : {}),
    period: plan.view === "schedule" || plan.view === "classrooms" ? period : undefined,
    next: plan.view === "schedule" && !date && period === undefined && plan.next === true,
    classesOnly: plan.view === "schedule" && (period !== undefined || plan.classesOnly !== false),
    courseTopic: stringField(plan.courseTopic), keyword: stringField(plan.keyword), upcoming: plan.upcoming === true };
}

function scheduleText(text: string, today: string): Extract<EverydayIntent, { kind: "calendar" }> {
  let period = "";
  const chinese = [...text.matchAll(TIME_ZH)].map(match => {
    period = match[1] || period;
    let hour = hourNumber(match[2]!);
    if (/下午|晚上|晚间|中午/.test(period) && hour < 12) hour += 12;
    if (/凌晨|早上/.test(period) && hour === 12) hour = 0;
    const minute = match[3] === "半" ? "30" : match[3] === "一刻" ? "15" : match[3] === "三刻" ? "45" : (match[4] ?? "0").padStart(2, "0");
    return { at: match.index, time: hour < 0 || hour > 23 ? "" : `${String(hour).padStart(2, "0")}:${minute}` };
  });
  const clocks = [...[...text.matchAll(TIME)].map(match => ({ at: match.index, time: `${match[1]!.padStart(2, "0")}:${match[2]}` })),
    ...chinese].sort((left, right) => left.at - right.at).map(value => value.time);
  const subject = /(?:标题|主题|事项)\s*[:：]\s*(.+?)(?=\s*(?:地点|备注)\s*[:：]|$)/i.exec(text)?.[1] ??
    /[“「"]([^”」"]+)[”」"]/.exec(text)?.[1];
  const location = /(?:地点|location)\s*[:：]\s*([^，,。；;]+)/i.exec(text)?.[1]?.trim() ?? "";
  const title = subject ?? text
    .replace(/(?:地点|location)\s*[:：].*/i, "").replace(DATE_WORD, "").replace(DATE, "").replace(TIME, "").replace(TIME_ZH, "")
    .replace(/(?:(?:下|上|本|这)?(?:周|星期|礼拜)[一二三四五六日天])|创建|新建|添加|增加|记个|记一下|安排|日程|日历|全天|schedule|add|calendar|all.day/gi, "")
    .replace(/^[\s至到\-–—~，,:：]+|[\s至到\-–—~，,:：]+$/g, "").trim();
  return { kind: "calendar", title, date: explicitDate(text, today) ?? "", start: clocks[0] ?? "", end: clocks[1] ?? "",
    location, allDay: /全天|all.day/i.test(text) };
}

export function parseEverydayIntent(raw: string, today = campusDate()): EverydayIntent | null {
  const input = raw.normalize("NFKC").trim();
  const text = input.replace(PREFIX, "").trim();
  if (!text || NO.test(text)) return null;
  const date = explicitDate(text, today);
  const weekStart = requestedWeek(text, today);
  const period = requestedPeriod(text);
  const recentHomework = RECENT.test(text) && HOMEWORK.test(text);
  const courseTopic = homeworkCourseTopic(text);
  const requesting = PREFIX.test(input) || ASK.test(text) || recentHomework || Boolean(courseTopic) ||
    (Boolean(date) && (period !== undefined || /课|课表|考试|日程|class|timetable|exam|agenda/i.test(text)));
  const asksAvailability = CLASSROOM_AVAILABILITY.test(text);
  const room = classroomCode(text);
  const chainedCalendar = !UNCERTAIN_WRITE.test(text) && CALENDAR_REQUEST.test(text) && (asksAvailability || (room && ASK.test(text)));
  if (!chainedCalendar && !UNCERTAIN_WRITE.test(text) && !/取消|删除|改到|改成|reschedule|cancel|delete/i.test(text)) {
    if (/(?:加|添加|增加|新建|创建|记个|记一下|安排|add).*(?:日程|日历|calendar)|(?:新日程|new event)/i.test(text) ||
      (Boolean(date) && /安排|安排个|schedule\b/i.test(text))) return scheduleText(text, today);
    if (/(?:写|发|发送)(?:封|一封|一份|个)?邮件|(?:发送|发给).*邮件|(?:send|write|compose).*(?:email|mail)/i.test(text)) {
      const envelope = text.split(/(?:主题|标题|subject|正文|内容|body)\s*[:：]/i, 1)[0] ?? "";
      const to = envelope.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi)?.join(", ") ?? "";
      const subject = /(?:主题|标题|subject)\s*[:：]\s*([\s\S]*?)(?=[，,。；;\s]*(?:正文|内容|body)\s*[:：]|$)/i.exec(text)?.[1]?.trim() ?? "";
      const body = /(?:正文|内容|body)\s*[:：]\s*([\s\S]+)/i.exec(text)?.[1]?.trim() ?? "";
      return { kind: "mail", to, subject, body };
    }
  }

  if (requesting || date || /气膜馆|六教|西体|综体|北体/.test(text)) {
    if (/研讨间|讨论室|seminar room/i.test(text) && NAV.test(text)) return { kind: "navigate", view: "rooms", date, query: text };
    if (/公共空间|活动室|shared space/i.test(text) && NAV.test(text)) return { kind: "navigate", view: "spaces", date, query: text };
    if (/羽毛球|游泳|体育场馆|网球|篮球|健身房|badminton|swimming|venue|tennis/i.test(text) && NAV.test(text)) return { kind: "navigate", view: "sports", date, query: text };
    if (/入校|访客|来访|报备|visitor/i.test(text) && NAV.test(text)) return { kind: "navigate", view: "visit", date, query: text };
    if (/云盘|cloud drive/i.test(text) && !/上传|删除|分享|upload|delete|share/i.test(text)) return { kind: "navigate", view: "cloud", date, query: text };
    if (/选课|选体育|enrol|course selection/i.test(text) && !/结果|已选|selected/i.test(text)) return { kind: "navigate", view: "xk", date, query: text };
  }

  if (chainedCalendar || (!/预约|预订|租借|取消|删除|\b(?:reserve|book|cancel|add|create|delete)\b/i.test(text) &&
      ((room && !HOMEWORK.test(text) && (requesting || date || weekStart || text.toUpperCase() === room)) || asksAvailability))) {
    return { kind: "read", view: "classrooms", query: text, room, period, floor: requestedFloor(text), actions: independentCampusActions(text, today),
      after: chainedCalendar ? { kind: "calendar" } : undefined, date: date ?? weekStart,
      endDate: !date && weekStart ? shiftCampusDate(weekStart, 6) : undefined };
  }
  if (!requesting || /删除|撤销|退订|上传|发送|取消|提交|改到|delete|send|upload|cancel|submit/i.test(text)) return null;
  const horizon = /([一二两三四五六七1-7])\s*天(?:内|以内)|next\s+([1-7])\s+days/i.exec(text);
  const nextDays = horizon?.[2] ? Number(horizon[2]) : horizon?.[1]
    ? Number(horizon[1]) || "零一二三四五六七".indexOf(horizon[1].replace("两", "二")) : undefined;
  const read = (view: ReadKind, extra?: Partial<Pick<Extract<EverydayIntent, { kind: "read" }>,
    "next" | "keyword" | "period" | "classesOnly" | "upcoming" | "courseTopic">>): EverydayIntent =>
    ({ kind: "read", view, query: text, date: date ?? weekStart,
      endDate: !date && weekStart ? shiftCampusDate(weekStart, 6) : undefined, nextDays, actions: independentCampusActions(text, today), ...extra });
  if (/校园卡|饭卡|campus card/i.test(text) && /余额|剩|还有多少钱|balance/i.test(text) && !/充值|top.up|recharge/i.test(text)) return read("balance");
  if (/考试|几时考|考试周|exams?\b/i.test(text) && !/缓考|延期|defer/i.test(text)) return read("exams");
  if (/作业附件|assignment attachments?/i.test(text)) return read("files");
  if (HOMEWORK.test(text)) return read("deadlines", { upcoming: recentHomework || /待交|未提交|pending|unsubmitted/i.test(text), courseTopic });
  if (period !== undefined || /课表|下节课|上课|有课|日程|agenda|timetable|next class|classes/i.test(text) ||
      (date && /(?:什么|哪|啥)课|节课|class/i.test(text))) {
    return read("schedule", { next: period === undefined && /下节|下一节|next class/i.test(text), period,
      classesOnly: period !== undefined || !/日程|agenda/i.test(text) });
  }
  if (INBOX.test(text)) {
    const keyword = /[“「"]([^”」"]+)[”」"]/.exec(text)?.[1] ?? "";
    return read("inbox", { keyword });
  }
  if (/服务|办事|证明|缓考|成绩单|transcript|certificate/i.test(text)) {
    const keyword = /在学证明|在读证明|成绩单|缓考|离校|补助|transcript|enrolment|enrollment/i.exec(text)?.[0];
    return read("services", { keyword });
  }
  if (/课件|讲义|课程文件|作业附件|course files|lecture notes/i.test(text)) return read("files");
  if (/通知|公告|announcements?/i.test(text) && !/校园新闻|教务公告|campus news/i.test(text)) return read("notices");
  return null;
}
