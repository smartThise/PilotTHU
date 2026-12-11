import type { EntityRef } from "@pilotthu/brain";
import type { MockScheduleSlot } from "./mockData.ts";
import type { PilotData } from "./pilotData.ts";
import { CAMPUS_DEADLINE_FORMAT, campusDeadlineTimestamp } from "./scheduleTime.ts";

export interface PersonalEvent {
  uid: string;
  title: string;
  date: string;
  start: string;
  end: string;
  location?: string;
  note?: string;
  allDay?: boolean;
  source?: string;
}

export interface CampusAgendaData {
  schedule?: { first: string; last: string; slots: MockScheduleSlot[] };
  exams?: CampusExam[];
  agenda?: PersonalEvent[];
  deadlines?: Array<{ title?: string; begin?: string; end?: string }>;
  failed?: string[];
}

export interface CampusExam {
  courseName?: string;
  date?: string;
  startTime?: string;
  endTime?: string;
  location?: string;
  category?: string;
  raw?: Record<string, unknown>;
}

export interface CampusEvent {
  id: string;
  title: string;
  date: string;
  time: string;
  location: string;
  kind: "course" | "exam" | "agenda" | "homework" | "deadline";
  courseNumber?: string;
  homeworkCourse?: EntityRef;
  periods?: { start: number; span: number };
  ref?: EntityRef;
  personal?: PersonalEvent;
}

export interface TeachingSemester {
  id: string;
  label: string;
  firstDay: string;
  weekCount: number;
}

export function teachingSemesters(value: unknown): TeachingSemester[] {
  const root = value as { nextSemesterList?: unknown[] } | null | undefined;
  const semesters = new Map<string, TeachingSemester>();
  for (const raw of [root, ...(Array.isArray(root?.nextSemesterList) ? root.nextSemesterList : [])]) {
    if (!raw || typeof raw !== "object") continue;
    const { semesterId, semesterName, firstDay, weekCount } = raw as Record<string, unknown>;
    if (typeof semesterId !== "string" || typeof firstDay !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(firstDay)
      || Number.isNaN(Date.parse(firstDay)) || typeof weekCount !== "number" || !Number.isInteger(weekCount) || weekCount < 1 || weekCount > 60) continue;
    semesters.set(semesterId, { id: semesterId, label: typeof semesterName === "string" && semesterName ? semesterName : semesterId, firstDay: campusWeek(firstDay), weekCount });
  }
  return [...semesters.values()];
}

export function campusDate(now = new Date()): string {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

export function shiftCampusDate(date: string, days: number): string {
  const value = new Date(`${date}T12:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

export function campusWeek(date: string): string {
  return shiftCampusDate(date, -((new Date(`${date}T12:00:00Z`).getUTCDay() + 6) % 7));
}

export function agendaDate(value: unknown): string {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value)) ? value : campusDate();
}

export function calendarRef(date?: string): EntityRef {
  return { kind: "hub", id: "deadlines", label: "日历", ...(date ? { meta: { date } } : {}) };
}

export function traceRef(event?: Pick<CampusEvent, "id" | "date">): EntityRef {
  return { kind: "hub", id: "trace", label: "寻迹", ...(event ? { meta: { date: event.date, stopId: event.id } } : {}) };
}

const range = (start?: string, end?: string) => [start, end].filter(Boolean).join(" - ");
const datePart = (value?: string) => value?.match(/^(?:(\d{4})[-/](\d{1,2})[-/](\d{1,2})|(\d{4})(\d{2})(\d{2}))/)
  ?.slice(1).filter(Boolean).map(part => part.padStart(2, "0")).join("-") ?? "";

export function registrarCourseNumber(raw?: Record<string, unknown>): string | undefined {
  const number = raw?.kch ?? raw?.KCH;
  return typeof number === "string" || typeof number === "number" ? String(number).trim() || undefined : undefined;
}

const courseTitle = (title: string) => title.normalize("NFKC").replace(/·/g, ",").replace(/\s+/g, "");
const examId = (date: string, time: string, title: string, number?: string) =>
  `exam:${date}:${time}:${courseTitle(title)}${number ? `:${number}` : ""}`;

export function findCourseRef(data: PilotData, title: string, number?: string): EntityRef | undefined {
  const byNumber = number ? data.courses.filter(course => course.courseNumber === number) : [];
  if (byNumber.length === 1) return byNumber[0]?.ref;
  const byTitle = data.courses.filter(course => (!number || !course.courseNumber || course.courseNumber === number) &&
    courseTitle(course.ref.label) === courseTitle(title));
  return byTitle.length === 1 ? byTitle[0]?.ref : undefined;
}

export function examsForCourse(course: CampusEvent, exams: CampusEvent[]): CampusEvent[] {
  if (course.kind !== "course") return [];
  return exams.filter(exam => {
    if (exam.kind !== "exam") return false;
    if (course.courseNumber && exam.courseNumber) return course.courseNumber === exam.courseNumber;
    if (course.ref?.kind === "course" && exam.ref?.kind === "course") return course.ref.id === exam.ref.id;
    return courseTitle(course.title) === courseTitle(exam.title);
  });
}

export function scheduleWeekStart(key: string, today = campusDate()): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(key) && !Number.isNaN(Date.parse(key))) return campusWeek(key);
  return shiftCampusDate(campusWeek(today), key === "-1" ? -7 : key === "1" ? 7 : 0);
}

export function scheduledSlotEvent(slot: MockScheduleSlot, fallbackDate: string): CampusEvent {
  const date = datePart(slot.date) || fallbackDate;
  const location = slot.location ?? "";
  const kind = slot.kind ?? "course";
  const time = slot.time ?? (kind === "course" ? `第 ${slot.start} 大节` : "");
  const id = kind === "exam" ? examId(date, time, slot.title, slot.courseNumber) : `${kind}:${date}:${time}:${slot.title}:${location}`;
  return { id, title: slot.title, date, time, location, kind, ref: slot.ref, courseNumber: slot.courseNumber,
    ...(kind === "course" && { periods: { start: slot.start, span: slot.span } }) };
}

export function scheduleEventRef(event: CampusEvent): EntityRef {
  return { kind: "schedule_event", id: event.id, label: event.title, meta: { event } };
}

export function registrarExamEvent(exam: CampusExam, data: PilotData): CampusEvent {
  const date = datePart(exam.date);
  const title = exam.courseName?.trim() || "考试";
  const time = range(exam.startTime, exam.endTime);
  const courseNumber = registrarCourseNumber(exam.raw);
  return { id: examId(date, time, title, courseNumber), kind: "exam", date, time, title,
    location: exam.location?.trim() || "", courseNumber, ref: findCourseRef(data, title, courseNumber) };
}

export function linkScheduleCourse(slot: MockScheduleSlot, data: PilotData): MockScheduleSlot {
  if (slot.kind === "agenda" || (slot.ref && !slot.courseNumber)) return slot;
  const ref = findCourseRef(data, slot.title, slot.courseNumber);
  return ref === slot.ref ? slot : { ...slot, ref };
}

export function buildCampusAgenda(data: PilotData, sources: CampusAgendaData, today = campusDate()): CampusEvent[] {
  const entries = new Map<string, CampusEvent>();
  const add = (event: CampusEvent) => { if (event.date && !entries.has(event.id)) entries.set(event.id, event); };
  const weeks = Object.values(data.schedule.weeks ?? {});
  const slots = weeks.length ? weeks.flatMap(week => week.slots) : data.schedule.slots;
  const weekStart = campusWeek(today);
  for (const slot of slots) {
    const event = scheduledSlotEvent(linkScheduleCourse(slot, data), shiftCampusDate(weekStart, slot.day));
    if (!sources.schedule || event.date < sources.schedule.first || event.date > sources.schedule.last) add(event);
  }
  for (const slot of sources.schedule?.slots ?? []) add(scheduledSlotEvent(linkScheduleCourse(slot, data), shiftCampusDate(weekStart, slot.day)));
  for (const exam of sources.exams ?? []) {
    const event = registrarExamEvent(exam, data);
    if (!event.date) continue;
    const baseId = examId(event.date, event.time, event.title);
    const existing = entries.get(event.id) ?? entries.get(baseId);
    if (event.id !== baseId) entries.delete(baseId);
    entries.set(event.id, { ...event, location: event.location || existing?.location || "",
      courseNumber: event.courseNumber ?? existing?.courseNumber, ref: event.ref ?? existing?.ref });
  }
  for (const personal of sources.agenda ?? []) {
    const date = datePart(personal.date);
    const time = personal.allDay || personal.start === "all-day" ? "全天" : range(personal.start, personal.end);
    add({ id: `agenda:${personal.uid}:${date}:${time}`, title: personal.title, date, time, location: personal.location ?? "", kind: "agenda", personal });
  }
  for (const homework of data.homeworks) {
    if (homework.submitted) continue;
    const due = homework.deadlineAt ?? campusDeadlineTimestamp(homework.deadline);
    if (due === null || !Number.isFinite(due)) continue;
    const [date = "", time = ""] = CAMPUS_DEADLINE_FORMAT.format(due).split(/\s+/);
    add({ id: `homework:${homework.ref.id}`, title: homework.ref.label, date, time, location: "",
      kind: "homework", ref: homework.ref, homeworkCourse: homework.course });
  }
  for (const item of sources.deadlines ?? []) {
    const date = datePart(item.end || item.begin);
    const title = item.title || "学校重要事项";
    add({ id: `deadline:${date}:${title}`, title, date, time: "", location: "", kind: "deadline" });
  }
  return [...entries.values()].sort((a, b) => a.date.localeCompare(b.date) || a.time.localeCompare(b.time));
}
