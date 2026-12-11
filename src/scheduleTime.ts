// Campus teaching periods used by the registrar's timetable.
export const CAMPUS_PERIODS = [
  { index: 1, time: "08:00", end: "09:35" },
  { index: 2, time: "09:50", end: "12:15" },
  { index: 3, time: "13:30", end: "15:05" },
  { index: 4, time: "15:20", end: "16:55" },
  { index: 5, time: "17:05", end: "18:40" },
  { index: 6, time: "19:20", end: "21:45" },
] as const;

export const CAMPUS_DEADLINE_FORMAT = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});

export function clockMinutes(time: string | undefined): number | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(time?.trim() ?? "");
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  return hours <= 24 && minutes < 60 ? hours * 60 + minutes : null;
}

export function campusDeadlineTimestamp(value: unknown): number | null {
  if (typeof value !== "string" || !value.trim()) return null;
  const normalized = value.trim().replace(/\//g, "-").replace(" ", "T");
  const localDateTime = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/.test(normalized);
  const timestamp = Date.parse(localDateTime ? `${normalized}+08:00` : normalized);
  return Number.isFinite(timestamp) ? timestamp : null;
}

export function timetablePeriods(startTime?: string, endTime?: string): { start: number; span: number } | null {
  const first = clockMinutes(startTime);
  if (first === null) return null;
  const last = clockMinutes(endTime) ?? first;
  let start = 1;
  let end = 1;
  for (const period of CAMPUS_PERIODS) {
    const minutes = clockMinutes(period.time)!;
    if (first >= minutes) start = period.index;
    if (last > minutes) end = period.index;
  }
  return { start, span: Math.max(1, end - start + 1) };
}
