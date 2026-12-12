import type { EntityRef } from "@pilotthu/brain";
import { buildCampusAgenda, campusWeek, scheduleEventRef, shiftCampusDate, type CampusExam, type PersonalEvent } from "./campusAgenda.ts";
import { parseCampusIntent, validRechargeAmount, type CampusIntent, type SeatVisitPreference } from "./campusIntent.ts";
import { CLASSROOM_FREE, classroomDateMatches, classroomLocation, classroomOnFloor, classroomRoomMatches, resolveClassroomBuilding, type ClassroomAvailability, type ClassroomBuilding } from "./classroomAvailability.ts";
import type { EverydayIntent, ReadKind } from "./everydayIntent.ts";
import type { KnowledgeLookup, KnowledgeResult, PublishedHours } from "./ifgoKnowledgeLookup.ts";
import type { LibraryBooking } from "./libraryAreas.ts";
import type { PilotData } from "./pilotData.ts";
import { mapScheduleWindow } from "./realData.ts";
import { CAMPUS_PERIODS, clockMinutes } from "./scheduleTime.ts";
import { fetchWasherData, washerBuildingMatches, washerFloorMatches, type WasherRoom, type WasherBuilding, type WasherKind } from "./washerData.ts";

const CAPABILITIES = {
  "classrooms": "查教室。input: building, floor(整数), room, date, endDate, period(1–6), capacity(最少人数), from, until(HH:mm)。给房间号可查占用。返回 slots(教务确认空闲的时段数组), date, endDate。",
  "agenda": "查个人日程、课表和考试。input: date, endDate, kinds(可选数组 course/exam/agenda，省略表示全部), topic(课程或事项), period(1–6), from, until(HH:mm)。返回 events(匹配事项), busy(整段范围的冲突时段), date, endDate。",
  "pick": "从真实候选中选时段或事项。input: options(引用 slots 或 events), busy(可选引用冲突时段), conflicts(只有用户明确要求不查个人课表日历才传 false), from, until(HH:mm), duration(分钟), after(可选引用一项，选在该事项结束之后), order(earliest/latest)。返回 slot, date, start, end, location, title。",
  "calendar": "创建日程草稿。input: booking(引用预约回执), slot(已查时段), hours(必须引用 knowledge 的 hours，按开放时间建日程), at(opening/closing，使用 hours 时必填), after(已有事项/列表), occurrence(first/last), delay, duration(用户给出时填写分钟), title, date, start, end, location, allDay。使用 booking/slot/hours 时省略重复时间和地点。",
  "recharge": "准备校园卡充值。input: quote(用户原文中完整、连续的请求片段，含金额和支付方式)。",
  "seat": "准备图书馆座位预约。input: quote(含馆舍楼层日期时间的原文), part(morning/afternoon/evening), from, until(HH:mm，确切时间才写)。返回 booking(确认预约成功后才可用)。",
  "mail": "准备校园邮箱草稿。input: to(必须来自原文), subject, body。只生成草稿。",
  "washers": "查宿舍楼洗衣设备实时状态、空闲和剩余时间。input: building(用户给出的楼栋或简称，保留单元号及东楼、西楼等分区；未指定单元则查整栋), floor(用户指定的楼层整数，区分楼号、单元号和楼层), kind(washer=洗衣机,dryer=烘干机,shoes=洗鞋机,all=全部)。使用现有设备数据源。",
  "read": "查其他信息。input: view(deadlines=作业/homework，files=课件/附件，notices=通知，balance=余额，inbox=邮箱，services=行政办事目录), date, endDate, courseTopic(保留课程或学科名和简称), keyword, upcoming, nextDays。独立查询分步。",
  "knowledge": "从 THUBook 校园手册查公开知识，包括场所开门、关门时间。input: question(只包含此查询的原始问题及具体场所), hoursOn(后续步骤要使用公布时段的日期 YYYY-MM-DD)。returns: hours(与回答范围一致的日期、地点及公布时段，供日程引用)。",
} as const;
type Tool = keyof typeof CAPABILITIES;
class PlanFeedback extends Error {}
export const IFGO_CAPABILITIES = Object.entries(CAPABILITIES).map(([id, description]) => id + " " + description).join("\n");

type Values = Record<string, unknown>;
type Step = { id: string; tool: Tool; input: Values };
export type IfgoPlan = { steps: Step[]; show: string[]; needs: string[] };
type Reference = { step: string; field: string };
const keyRE = /^[a-z][a-z0-9_-]{0,31}$/i;
const record = (value: unknown): Values => value !== null && typeof value === "object" && !Array.isArray(value) ? value as Values : {};
const string = (value: unknown, max = 120) => typeof value === "string" ? value.trim().slice(0, max) : "";
const reference = (value: unknown): Reference | undefined => {
  if (typeof value === "string") {
    const match = /^\$([a-z][a-z0-9_-]{0,31})(?:\.([a-z][a-z0-9_-]{0,31}))?$/i.exec(value);
    return match ? { step: match[1]!, field: match[2] ?? "" } : undefined;
  }
  const ref = record(value);
  return Object.keys(ref).length === 2 && typeof ref.step === "string" && keyRE.test(ref.step) &&
    typeof ref.field === "string" && keyRE.test(ref.field) ? { step: ref.step, field: ref.field } : undefined;
};

export function parseIfgoPlan(value: unknown): IfgoPlan | null {
  const response = record(value);
  const rawSteps = Array.isArray(response.s) ? response.s.map((entry, i) => Array.isArray(entry)
    ? { id: String.fromCharCode(97 + i), tool: entry[0], input: entry[1] } : null) : response.steps;
  if (!Array.isArray(rawSteps) || rawSteps.length > 20) return null;
  const needs = Array.isArray(response.needs) ? response.needs.slice(0, 10).map(value => string(value, 180)).filter(Boolean) : [];
  const ids = new Set<string>();
  const steps = rawSteps.flatMap(raw => {
    const { id, tool, input } = record(raw);
    if (typeof id !== "string" || !keyRE.test(id) || ids.has(id) || typeof tool !== "string" || !Object.hasOwn(CAPABILITIES, tool)) return [];
    ids.add(id);
    return [{ id, tool: tool as Tool, input: record(input) }];
  });
  const byId = new Map(steps.map(step => [step.id, step]));
  for (const step of steps) {
    if (step.tool !== "calendar") continue;
    const ref = reference(step.input.hours) ?? reference(step.input.start);
    if (!ref) continue;
    const earlier = byId.get(ref.step);
    if (earlier?.tool !== "knowledge") continue;
    // Older plans used start/end references. Normalize the tool output before execution.
    if (step.input.hours === undefined && ["start", "open", "opensAt", "close", "closesAt"].includes(ref.field)) {
      const { start: _start, end: _end, ...input } = step.input;
      step.input = { ...input, hours: "$" + earlier.id + ".hours",
        at: ref.field === "close" || ref.field === "closesAt" ? "closing" : "opening" };
    }
    if (step.input.hours !== undefined && !earlier.input.hoursOn && dateValue(step.input.date)) {
      earlier.input = { ...earlier.input, hoursOn: step.input.date };
    }
  }
  const show = Array.isArray(response.show) ? [...new Set(response.show.filter((id): id is string => typeof id === "string" && ids.has(id)))] : [];
  const referenced = new Set(steps.flatMap(step => Object.values(step.input).flatMap(value => reference(value)?.step ?? [])));
  for (const [index, step] of steps.entries()) {
    if (show.includes(step.id) || (referenced.has(step.id) && step.tool !== "knowledge")) continue;
    const following = show.findIndex(id => steps.findIndex(item => item.id === id) > index);
    show.splice(following < 0 ? show.length : following, 0, step.id);
  }
  for (const id of [...show]) {
    const step = steps.find(item => item.id === id);
    const booking = step?.tool === "calendar" ? reference(step.input.booking) : undefined;
    if (booking && steps.some(item => item.id === booking.step && item.tool === "seat") && !show.includes(booking.step)) {
      show.splice(show.indexOf(id), 0, booking.step);
    }
  }
  const bookingSources = new Set(steps.filter(step => step.tool === "calendar").flatMap(step => reference(step.input.booking)?.step ?? []));
  for (const step of steps) if (step.tool === "seat" && bookingSources.has(step.id)) step.input = { ...step.input, needCalendar: true };
  return show.length || needs.length ? { steps, show, needs } : null;
}

export type TimeSlot = { date: string; start: string; end: string; location: string; title?: string; ref?: EntityRef; available?: true };
type ClassroomRow = { name: string; date: string; statuses: Array<number | undefined> };
export type IfgoCard =
  | { kind: "everyday"; intent: EverydayIntent }
  | { kind: "action"; intent: CampusIntent }
  | { kind: "knowledge"; result: KnowledgeResult }
  | { kind: "washers"; building: string; floor?: number; device: WasherKind; sections: Array<{ building: WasherBuilding; rooms: WasherRoom[]; failed?: true }> }
  | { kind: "classrooms"; building: string; floor?: number; room?: string; date: string; endDate: string; periods: number[]; rows: ClassroomRow[] }
  | { kind: "events"; date: string; endDate: string; events: Array<TimeSlot & { title: string }> }
  | { kind: "slot"; slot: TimeSlot };
type StepOutput = { values: Values; card?: IfgoCard };
export type IfgoResult =
  | { status: "ready"; card: IfgoCard }
  | { status: "waiting"; tool: Tool }
  | { status: "error"; tool: Tool; reason: string };
export type IfgoRead = <T>(method: string, args: unknown[], signal: AbortSignal) => Promise<T>;
export type IfgoEnvironment = { query: string; today: string; now: number; data: PilotData; signal: AbortSignal; read: IfgoRead;
  bookings?: Readonly<Record<string, LibraryBooking>>; lookupKnowledge?: KnowledgeLookup; washerBuilding?: WasherBuilding | null;
  readWashers?: typeof fetchWasherData; onError?: (tool: Tool, error: unknown) => void };

const READ_LABELS: Record<Tool, string> = {
  classrooms: "空教室查询", agenda: "日程", pick: "选择时段", calendar: "添加日程",
  recharge: "校园卡充值", seat: "预约图书馆座位", mail: "写邮件", read: "校园信息", knowledge: "THUBook", washers: "宿舍洗衣设备",
};
export const isPublicIfgoTool = (tool: Tool | undefined) => tool === "knowledge" || tool === "washers";
export const ifgoToolLabel = (tool: Tool) => READ_LABELS[tool];
const integer = (value: unknown, min: number, max: number) =>
  typeof value === "number" && Number.isInteger(value) && value >= min && value <= max ? value : undefined;
const dateValue = (value: unknown) => {
  const date = string(value, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return "";
  const iso = new Date(date + "T00:00:00Z");
  return Number.isFinite(iso.getTime()) && iso.toISOString().slice(0, 10) === date ? date : "";
};
const timeValue = (value: unknown) => {
  const time = string(value, 6);
  return /^\d{2}:\d{2}$/.test(time) && clockMinutes(time) !== null ? time : "";
};
const dayOffset = (a: string, b: string) => (Date.parse(a) - Date.parse(b)) / 86_400_000;
function windowOf(input: Values, today: string) {
  const date = dateValue(input.date) || today;
  const endDate = dateValue(input.endDate) || date;
  if (endDate < date || dayOffset(endDate, date) > 31) throw new PlanFeedback("请缩小查询日期范围");
  return { date, endDate };
}

async function classrooms(input: Values, env: IfgoEnvironment): Promise<StepOutput> {
  const { date, endDate } = windowOf(input, env.today);
  const room = string(input.room);
  const buildingHint = string(input.building);
  const floor = integer(input.floor, 0, 30);
  const capacity = integer(input.capacity, 1, 3000);
  const period = integer(input.period, 1, 6);
  const from = timeValue(input.from);
  const until = timeValue(input.until);
  const periods = CAMPUS_PERIODS.filter(slot => (!period || slot.index === period)
    && (!from || slot.end > from) && (!until || slot.time < until));
  const buildings = await env.read<ClassroomBuilding[]>("info.classroomList", [], env.signal);
  const building = resolveClassroomBuilding(buildings, buildingHint, room, buildingHint);
  if (!building) {
    const intent: EverydayIntent = { kind: "read", view: "classrooms", query: buildingHint, building: buildingHint, room, floor, period, date, endDate };
    return { values: { date, endDate, slots: [] }, card: { kind: "everyday", intent } };
  }
  const weeks = [];
  for (let monday = campusWeek(date); monday <= endDate; monday = shiftCampusDate(monday, 7)) {
    const week = building.weekNumber + dayOffset(monday, campusWeek(env.today)) / 7;
    if (week < 1) continue;
    weeks.push({ monday, week });
  }
  const loaded = await Promise.all(weeks.map(async ({ monday, week }) => {
    const value = await env.read<ClassroomAvailability>("info.classroomState", [building.searchName || building.name, week], env.signal);
    return { monday, value };
  }));
  const rows: ClassroomRow[] = [];
  const slots: TimeSlot[] = [];
  let verifiedDays = 0;
  for (const { monday, value } of loaded) {
    for (let index = 0; index < 7; index++) {
      const day = shiftCampusDate(monday, index);
      if (day < date || day > endDate || !classroomDateMatches(value.datesOfCurrentWeek?.[index], day)) continue;
      verifiedDays++;
      for (const item of value.classroomStates) {
        if ((room && !classroomRoomMatches(item.name, room)) || (floor !== undefined && !classroomOnFloor(item.name, floor))) continue;
        if (capacity !== undefined && Number(/[:：]\s*(\d+)/.exec(item.name)?.[1] ?? 0) < capacity) continue;
        const statuses = periods.map(slot => item.status?.[index * CAMPUS_PERIODS.length + slot.index - 1]);
        if (room || statuses.includes(CLASSROOM_FREE)) rows.push({ name: item.name, date: day, statuses });
        for (const [column, slot] of periods.entries()) {
          if (statuses[column] !== CLASSROOM_FREE) continue;
          slots.push({ date: day, start: from && from > slot.time ? from : slot.time,
            end: until && until < slot.end ? until : slot.end, location: classroomLocation(item.name), available: true });
        }
      }
    }
  }
  if (!verifiedDays) throw new PlanFeedback("教务未提供这段日期的教室数据");
  return { values: { slots, date, endDate }, card: { kind: "classrooms", date, endDate, building: building.name, floor, room,
    periods: periods.map(slot => slot.index), rows } };
}

async function agenda(input: Values, env: IfgoEnvironment): Promise<StepOutput> {
  const { date, endDate } = windowOf(input, env.today);
  const kinds = Array.isArray(input.kinds) ? input.kinds.filter(value => ["course", "exam", "agenda"].includes(value)) : ["course", "exam", "agenda"];
  const [schedule, personal, exams] = await Promise.all([
    kinds.includes("course") ? env.read<unknown>("info.schedule", [date, endDate], env.signal) : undefined,
    kinds.includes("agenda") ? env.read<PersonalEvent[]>("cal.agenda", [date, endDate], env.signal) : undefined,
    kinds.includes("exam") ? env.read<CampusExam[]>("info.exams", [], env.signal) : undefined,
  ]);
  const period = integer(input.period, 1, 6);
  const topic = string(input.topic).toLowerCase();
  const from = timeValue(input.from);
  const until = timeValue(input.until);
  const events = buildCampusAgenda(env.data, { schedule: schedule === undefined ? undefined : {
    first: date, last: endDate, slots: mapScheduleWindow(schedule, date, endDate),
  }, agenda: personal, exams }, env.today)
    .filter(event => kinds.includes(event.kind) && event.date >= date && event.date <= endDate)
    .map(event => {
      const [start, end] = event.time.match(/\d{2}:\d{2}/g) ?? [];
      const first = event.periods && CAMPUS_PERIODS[event.periods.start - 1];
      const last = event.periods && CAMPUS_PERIODS[event.periods.start + event.periods.span - 2];
      return { date: event.date, start: start ?? first?.time ?? "00:00", end: end ?? last?.end ?? "24:00",
        title: event.title, location: event.location, ref: scheduleEventRef(event), periods: event.periods };
    });
  const selected = events.filter(event =>
    (!topic || event.title.toLowerCase().includes(topic)) &&
    (!from || event.end > from) && (!until || event.start < until) &&
    (!period || (event.periods && event.periods.start <= period && event.periods.start + event.periods.span > period)));
  return { values: { events: selected, busy: events, date, endDate }, card: { kind: "events", date, endDate, events: selected } };
}

function slotOf(value: unknown): TimeSlot | undefined {
  const { date, start, end, title, location, ref, available } = record(value);
  const day = dateValue(date);
  const first = timeValue(start);
  const last = timeValue(end);
  if (day && first && last > first) return { date: day, start: first, end: last, location: string(location),
    title: string(title) || undefined, ref: ref as EntityRef | undefined, ...(available === true ? { available: true } : {}) };
}

const asClock = (minutes: number) => String(Math.floor(minutes / 60)).padStart(2, "0") + ":" + String(minutes % 60).padStart(2, "0");

async function pick(input: Values, env: IfgoEnvironment): Promise<StepOutput> {
  const options = (Array.isArray(input.options) ? input.options : []).flatMap(value => slotOf(value) ?? []);
  const days = options.filter(slot => slot.available).map(slot => slot.date).sort();
  const busyValues = input.busy ?? (days.length && input.conflicts !== false
    ? (await agenda({ date: days[0], endDate: days.at(-1) }, env)).values.busy : []);
  const busy = (Array.isArray(busyValues) ? busyValues : []).flatMap(value => slotOf(value) ?? []);
  const after = slotOf(input.after);
  const from = timeValue(input.from);
  const until = timeValue(input.until);
  const duration = integer(input.duration, 1, 1440);
  const stamp = (day: string, time: string) => Date.parse(day + "T" + time + ":00+08:00");
  const feasible = options.flatMap(slot => {
    if (after && slot.date < after.date) return [];
    const start = Math.max(clockMinutes(slot.start)!, clockMinutes(from) ?? 0,
      after?.date === slot.date ? clockMinutes(after.end)! : 0);
    const end = Math.min(clockMinutes(slot.end)!, clockMinutes(until) ?? 1440);
    if (end <= start || start + (duration ?? 0) > end) return [];
    const conflicts = busy.filter(item => item.date === slot.date).sort((a, b) => a.start.localeCompare(b.start));
    let candidate = start;
    for (const conflict of conflicts) {
      const length = duration ?? end - candidate;
      if (clockMinutes(conflict.start)! >= candidate + length) break;
      if (clockMinutes(conflict.end)! <= candidate) continue;
      if (!duration) return [];
      candidate = clockMinutes(conflict.end)!;
    }
    if (candidate + (duration ?? 0) > end || candidate >= end || stamp(slot.date, asClock(candidate)) < env.now) return [];
    return [{ ...slot, start: asClock(candidate), end: asClock(duration ? candidate + duration : end) }];
  }).sort((a, b) => (a.date + a.start + a.location).localeCompare(b.date + b.start + b.location));
  const slot = input.order === "latest" ? feasible.at(-1) : feasible[0];
  if (!slot) throw new PlanFeedback("没有找到符合条件的时段");
  return { values: { slot, ...slot }, card: { kind: "slot", slot } };
}

function calendar(input: Values): StepOutput {
  if (input.hours !== undefined) {
    const hours = input.hours as PublishedHours;
    const date = dateValue(hours.date);
    const opening = input.at === "opening";
    const boundary = clockMinutes(timeValue(opening ? hours.opensAt : input.at === "closing" ? hours.closesAt : ""));
    if (!date || !hours.venue || boundary === null || (input.date !== undefined && input.date !== date)) {
      throw new PlanFeedback("暂时无法核对日程要用的开放时间");
    }
    const startMinutes = boundary + (integer(input.delay, 0, 1440) ?? 0);
    const firstEnd = opening ? clockMinutes(hours.firstClosesAt) : null;
    const duration = integer(input.duration, 1, 1440);
    const requestedEnd = startMinutes + (duration ?? 30);
    const endMinutes = Math.min(requestedEnd, firstEnd ?? 1439);
    if (endMinutes <= startMinutes || (duration !== undefined && endMinutes !== requestedEnd)) {
      throw new PlanFeedback(firstEnd !== null ? "日程超出手册公布的时段" : "请确认跨天的日程时间");
    }
    return { values: {}, card: { kind: "everyday", intent: {
      kind: "calendar", title: string(input.title) || hours.venue, date, start: asClock(startMinutes), end: asClock(endMinutes),
      location: hours.venue, allDay: false, publishedHours: true,
    } } };
  }
  const booking = record(input.booking);
  if (input.booking !== undefined) {
    const date = dateValue(booking.date);
    const location = string(booking.location, 260);
    const start = timeValue(booking.start);
    const end = timeValue(booking.end);
    if (!date || !location || !start || end <= start) throw new PlanFeedback("暂时无法核对预约时间");
    return { values: {}, card: { kind: "everyday", intent: { kind: "calendar",
      title: string(input.title) || location, date, start, end, location, allDay: false } } };
  }
  const slot = slotOf(input.slot);
  const candidates = Array.isArray(input.after) ? input.after.flatMap(item => slotOf(item) ?? [])
    .sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start)) : undefined;
  const after = candidates ? (input.occurrence === "last" ? candidates.at(-1)
    : input.occurrence === "first" || candidates.length === 1 ? candidates[0] : undefined) : slotOf(input.after);
  if (input.slot !== undefined && !slot) throw new PlanFeedback("上一步没有可用的日程时间");
  if (input.after !== undefined && !after) throw new PlanFeedback(candidates && candidates.length > 1 ? "需要明确日程跟在哪一项之后" : "上一步没有可用的日程时间");
  const afterStart = after ? clockMinutes(after.end)! + (integer(input.delay, 0, 1440) ?? 0) : undefined;
  const duration = integer(input.duration, 1, 1440);
  if (afterStart !== undefined && (afterStart >= 1440 || afterStart + (duration ?? 0) >= 1440)) throw new PlanFeedback("请确认跨天的日程时间");
  const date = slot?.date || after?.date || dateValue(input.date);
  const start = slot?.start || (afterStart === undefined ? timeValue(input.start) : asClock(afterStart));
  const end = slot?.end || (afterStart === undefined || duration === undefined ? timeValue(input.end) : asClock(afterStart + duration));
  if (slot && (start < slot.start || end > slot.end || end <= start)) throw new PlanFeedback("日程时段超出查询结果");
  const location = slot?.location || string(input.location) || after?.location || "";
  const title = string(input.title) || slot?.title || location;
  return { values: {}, card: { kind: "everyday", intent: {
    kind: "calendar", date, start, end, location, title, allDay: !slot && input.allDay === true,
  } } };
}

function action(input: Values, env: IfgoEnvironment, kind: "recharge" | "seat"): StepOutput {
  const quote = string(input.quote, env.query.length).normalize("NFKC");
  if (!quote || !env.query.normalize("NFKC").includes(quote)) throw new PlanFeedback("请确认该操作的原始请求");
  const intent = parseCampusIntent(quote, env.today);
  if (intent?.kind !== kind || (intent.kind === "recharge" && intent.amount && validRechargeAmount(intent.amount) === undefined))
    throw new PlanFeedback("请确认该操作的必要信息");
  if (intent.kind === "seat") {
    const part: SeatVisitPreference["part"] = input.part === "morning" || input.part === "afternoon" || input.part === "evening" ? input.part : undefined;
    const hasClock = /\d{1,2}:\d{2}|[\d零一二两三四五六七八九十]+\s*[点时]|\b\d{1,2}\s*(?:am|pm)\b/i.test(quote);
    const from = hasClock ? timeValue(input.from) || undefined : undefined;
    const until = hasClock ? timeValue(input.until) || undefined : undefined;
    const visit: SeatVisitPreference | undefined = part || from || until ? { part, from, until } : undefined;
    return { values: {}, card: { kind: "action", intent: { ...intent, visit, autoPick: !intent.seat, needCalendar: input.needCalendar === true } } };
  }
  return { values: {}, card: { kind: "action", intent } };
}

function scopedRead(input: Values): StepOutput {
  const view = input.view as ReadKind;
  if (!["deadlines", "balance", "files", "notices", "inbox", "services"].includes(view)) throw new PlanFeedback("当前查询暂不可用");
  const topic = string(input.courseTopic);
  return { values: {}, card: { kind: "everyday", intent: {
    kind: "read", view, query: topic || string(input.keyword), courseTopic: topic || undefined,
    keyword: string(input.keyword), date: dateValue(input.date) || undefined, endDate: dateValue(input.endDate) || undefined,
    upcoming: input.upcoming === true, nextDays: integer(input.nextDays, 1, 31),
  } } };
}

async function washers(input: Values, env: IfgoEnvironment): Promise<StepOutput> {
  const building = string(input.building);
  const floor = integer(input.floor, -10, 50);
  const device: WasherKind = input.kind === "washer" || input.kind === "dryer" || input.kind === "shoes" ? input.kind : "all";
  const read = env.readWashers ?? fetchWasherData;
  const groups = building ? (await read(null, { catalog: true, signal: env.signal })).groups ?? [] : [];
  const matches = washerBuildingMatches(groups, building, env.washerBuilding);
  const sections = await Promise.all(matches.map(async target => {
    try {
      const { rooms } = await read(target, { signal: env.signal });
      return { building: target, rooms: (rooms ?? []).filter(room => washerFloorMatches(room, floor, target)) };
    } catch {
      env.signal.throwIfAborted();
      return { building: target, rooms: [], failed: true as const };
    }
  }));
  return { values: { sections }, card: { kind: "washers", building, floor, device, sections } };
}

const execute = {
  classrooms, agenda, pick, calendar, washers,
  recharge: (input: Values, env: IfgoEnvironment) => action(input, env, "recharge"),
  seat: (input: Values, env: IfgoEnvironment) => action(input, env, "seat"),
  mail: (input: Values, env: IfgoEnvironment): StepOutput => {
    const to = string(input.to, 254);
    return { values: {}, card: { kind: "everyday", intent: { kind: "mail",
      to: to && to.split(/[,;\s]+/).every(value => env.query.includes(value)) ? to : "",
      subject: string(input.subject), body: string(input.body, 5000),
    } } };
  },
  read: scopedRead,
  knowledge: async (input: Values, env: IfgoEnvironment): Promise<StepOutput> => {
    const result = await env.lookupKnowledge?.(string(input.question, 280) || env.query, dateValue(input.hoursOn) || undefined, env.signal);
    if (!result || result.unavailable) throw new PlanFeedback("暂时无法读取手册");
    return { values: result.hours ? { hours: result.hours } : {}, card: { kind: "knowledge", result } };
  },
};

const requiresLookup: Partial<Record<Tool, string[]>> = { pick: ["options", "busy", "after"], calendar: ["slot", "after", "booking", "hours"] };
class WaitingForConfirmation extends Error {}

export async function runIfgoPlan(plan: IfgoPlan, env: IfgoEnvironment, publish: (id: string, result: IfgoResult) => void) {
  const byId = new Map(plan.steps.map(step => [step.id, step]));
  const running = new Map<string, Promise<StepOutput>>();
  const reads = new Map<string, Promise<unknown>>();
  const scope: IfgoEnvironment = { ...env, read: <T>(method: string, args: unknown[], signal: AbortSignal) => {
    const key = JSON.stringify([method, args]);
    const pending = reads.get(key) as Promise<T> | undefined;
    if (pending) return pending;
    const request = env.read<T>(method, args, signal);
    reads.set(key, request);
    return request;
  } };
  const resolved = (id: string, ancestors: string[] = []): Promise<StepOutput> => {
    if (ancestors.includes(id)) return Promise.reject(new PlanFeedback("任务之间的依赖无法解析"));
    const step = byId.get(id);
    if (!step) return Promise.reject(new PlanFeedback("任务缺少需要的查询结果"));
    const prior = running.get(id);
    if (prior) return prior;
    const result = (async () => {
      const input = Object.fromEntries(await Promise.all(Object.entries(step.input).map(async ([key, value]) => {
        const ref = reference(value);
        if (!ref) {
          if (requiresLookup[step.tool]?.includes(key)) throw new PlanFeedback("该步骤需要实际查询结果");
          return [key, value] as const;
        }
        let output: StepOutput;
        try { output = await resolved(ref.step, [...ancestors, id]); }
        catch (error) {
          if (error instanceof WaitingForConfirmation) throw error;
          throw new PlanFeedback("前一步没有返回可用结果");
        }
        const field = ref.field || key;
        if (step.tool === "calendar" && key === "hours" && (byId.get(ref.step)?.tool !== "knowledge" || field !== "hours")) {
          throw new PlanFeedback("日程需要引用可核对的开放时间");
        }
        if (field === "booking" && output.card?.kind === "action" && output.card.intent.kind === "seat") {
          const booking = env.bookings?.[ref.step];
          if (!booking) throw new WaitingForConfirmation();
          return [key, booking] as const;
        }
        if (!Object.hasOwn(output.values, field)) {
          throw new PlanFeedback(key === "hours" ? "手册里没有能核对的开放时段" : "前一步没有返回所需信息");
        }
        return [key, output.values[field]] as const;
      })));
      env.signal.throwIfAborted();
      return execute[step.tool](input, scope);
    })();
    running.set(id, result);
    return result;
  };
  await Promise.all(plan.show.map(async id => {
    const step = byId.get(id)!;
    try {
      const output = await resolved(id);
      if (!env.signal.aborted && output.card) publish(id, { status: "ready", card: output.card });
    } catch (error) {
      if (env.signal.aborted) return;
      if (error instanceof WaitingForConfirmation) {
        publish(id, { status: "waiting", tool: step.tool });
        return;
      }
      if (!(error instanceof PlanFeedback)) env.onError?.(step.tool, error);
      publish(id, { status: "error", tool: step.tool, reason: error instanceof PlanFeedback ? error.message : "暂时无法读取" });
    }
  }));
}
