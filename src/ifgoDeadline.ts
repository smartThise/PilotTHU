import { computeDeadlineUrgency, type EntityRef } from "@pilotthu/brain";
import type { DeadlineLabel } from "@pilotthu/gui";
import type { PilotData } from "./pilotData.ts";
import type { MockHomework } from "./mockData.ts";
import { campusDeadlineTimestamp } from "./scheduleTime.ts";

const URGENT_HOURS = 72;
const HOUR_MS = 3_600_000;
const deadlineFormat = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});

function remainingHours(item: MockHomework, now: number): number {
  const deadline = item.deadlineAt ?? campusDeadlineTimestamp(item.deadline);
  return deadline === null ? item.hoursLeft : (deadline - now) / HOUR_MS;
}

export function ifgoDeadlineLabel(item: MockHomework, now = Date.now()): DeadlineLabel | undefined {
  const deadline = item.deadlineAt ?? campusDeadlineTimestamp(item.deadline);
  if (item.submitted || deadline === null || !Number.isFinite(deadline)) return undefined;
  const hours = (deadline - now) / HOUR_MS;
  const overdue = hours < 0;
  return {
    dateTime: new Date(deadline).toISOString(),
    text: deadlineFormat.format(deadline),
    tone: overdue || hours > 168 ? "gray" : hours <= 48 ? "red" : "yellow",
    overdue,
  };
}

export function ifgoDeadlinePriority(ref: EntityRef, data: PilotData, now = Date.now()): number {
  const isOverview = ref.kind === "hub" && (ref.id === "homeworks" || ref.id === "deadlines");
  if (ref.kind !== "homework" && !isOverview) return 0;
  let urgency = 0;
  for (const item of data.homeworks) {
    if (item.submitted || (!isOverview && item.ref.id !== ref.id)) continue;
    const hours = remainingHours(item, now);
    if (hours >= 0 && hours <= 168) urgency = Math.max(urgency, computeDeadlineUrgency(hours, false));
  }
  return isOverview ? urgency * 0.5 : urgency;
}

export function prioritizeIfgoDeadlines<T extends { option: { ref: EntityRef } }>(
  ranked: T[], data: PilotData, now = Date.now(),
): T[] {
  const urgent = new Map<string, number>();
  for (const homework of data.homeworks) {
    if (homework.submitted) continue;
    const hours = remainingHours(homework, now);
    if (hours >= 0 && hours <= URGENT_HOURS) urgent.set(homework.ref.id, hours);
  }
  if (!urgent.size) return ranked;
  const order = (ref: EntityRef) => ref.kind === "homework" ? urgent.get(ref.id) ?? Infinity : Infinity;
  return [...ranked].sort((a, b) => {
    const left = order(a.option.ref);
    const right = order(b.option.ref);
    return left === right ? 0 : left - right;
  });
}

export function ifgoDeadlineLearningWeight(ref: EntityRef, data: PilotData, now = Date.now()): number {
  if (ref.kind === "homework") {
    const homework = data.homeworks.find(item => item.ref.id === ref.id && !item.submitted);
    if (homework) {
      const hours = remainingHours(homework, now);
      if (hours >= 0 && hours <= URGENT_HOURS) return 1.75 + .5 * (1 - hours / URGENT_HOURS);
    }
  }
  return 1 + .28 * ifgoDeadlinePriority(ref, data, now);
}
