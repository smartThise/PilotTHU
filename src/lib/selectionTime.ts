export interface SelectionMeeting {
  day: number;
  start: number;
  end: number;
  weeks: number;
  label: string;
}

export const SELECTION_PERIODS = [
  [480, 575], [590, 735], [810, 905], [920, 1015], [1025, 1120], [1160, 1305],
] as const;
export const SELECTION_DAYS = ["一", "二", "三", "四", "五", "六", "日"];

export function formatSelectionClock(minutes: number) {
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}

function meeting(day: number, start: number, end: number, label: string): SelectionMeeting {
  const ranges = [...label.matchAll(/(\d{1,2})(?:\s*[-~至]\s*(\d{1,2}))?\s*周/g)];
  let weeks = 0;
  for (let week = 1; week <= 30; week++) {
    if (label.includes("单周") && week % 2 === 0 || label.includes("双周") && week % 2 === 1) continue;
    if (ranges.length && !ranges.some(([, from, to]) => week >= Number(from) && week <= Number(to ?? from))) continue;
    weeks |= 1 << (week - 1);
  }
  return { day, start, end, label, weeks };
}

export function selectionMeetings(course: { timeText: string; note?: string }): SelectionMeeting[] {
  const time = course.timeText.replace(/[（]/g, "(").replace(/[）]/g, ")").replace(/[–—－]/g, "-");
  const clockText = [time, course.note ?? ""].join(";").replace(/星期/g, "周").replace(/[–—－]/g, "-")
    .replace(/（/g, "(").replace(/）/g, ")").replace(/；/g, ";");
  const clock: SelectionMeeting[] = [];
  for (const segment of clockText.split(";")) {
    for (const match of segment.matchAll(/((?:周?[一二三四五六日天][、/,，]?)+)\s*(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})(?:\s*\(([^)]*)\))?/g)) {
      const start = Number(match[2]) * 60 + Number(match[3]), end = Number(match[4]) * 60 + Number(match[5]);
      if (Number(match[3]) >= 60 || Number(match[5]) >= 60 || start < 0 || end > 1440 || end <= start) continue;
      const label = match[6] ?? (/单周|双周/.exec(segment)?.[0] ?? "");
      for (const day of [...new Set([...match[1]!.replaceAll("天", "日")])]) {
        const index = SELECTION_DAYS.indexOf(day) + 1;
        if (index > 0) clock.push(meeting(index, start, end, label));
      }
    }
  }
  if (clock.length) {
    return [...new Map(clock.map(item => [`${item.day}:${item.start}:${item.end}:${item.weeks}`, item])).values()];
  }
  const slots: SelectionMeeting[] = [];
  for (const match of time.matchAll(/(?:^|[^\d-])([1-7])\s*-\s*([1-6])(?:\s*\(([^)]*)\)|(?=$|[,，;；\s]))/g)) {
    const [start, end] = SELECTION_PERIODS[Number(match[2]) - 1]!;
    slots.push(meeting(Number(match[1]), start, end, match[3] ?? ""));
  }
  if (!slots.length) for (const match of time.matchAll(/(?:星期|周)([一二三四五六日天])\s*第\s*([1-6])\s*(?:大)?节(?:\s*\(([^)]*)\))?/g)) {
    const day = SELECTION_DAYS.indexOf(match[1] === "天" ? "日" : match[1]!) + 1;
    const [start, end] = SELECTION_PERIODS[Number(match[2]) - 1]!;
    slots.push(meeting(day, start, end, match[3] ?? ""));
  }
  return slots;
}

export function selectionOverlap(a: SelectionMeeting, b: SelectionMeeting) {
  return a.day === b.day && a.start < b.end && b.start < a.end && Boolean(a.weeks & b.weeks);
}

export function selectionBlock(day: number, start: number, end: number) {
  return meeting(day, start, end, "");
}

export function matchingPeriods(range: SelectionMeeting) {
  return SELECTION_PERIODS.flatMap(([start, end], index) => range.start < end && start < range.end
    ? [{ day: range.day, period: index + 1 }] : []);
}
