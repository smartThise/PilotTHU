import { invoke } from "@tauri-apps/api/core";
import type { OrbItem } from "@pilotthu/gui";
import { useEffect, useRef } from "react";
import { formatCampusLocation, ui } from "../packages/pilot-gui/src/i18n.ts";
import { buildCampusAgenda, campusDate, type CampusAgendaData } from "./campusAgenda.ts";
import { reportPilotError } from "./diagnostics.ts";
import { cardBalanceLabel, type PilotData } from "./pilotData.ts";
import { CAMPUS_PERIODS, campusDeadlineTimestamp } from "./scheduleTime.ts";

export const ANDROID_CAPSULE_KEY = "pilot.android.capsule";
const HOUR = 3_600_000;
const TARGETS = new Set(["card", "ddl", "ifgo", "messages", "timetable"] as const);
type AndroidShortcut = typeof TARGETS extends Set<infer T> ? T : never;
export type AndroidTarget = AndroidShortcut | `homework:${string}` | `calendar:${string}`;
const HOMEWORK_TARGET = /^homework:[A-Za-z0-9._:-]{1,160}$/;
const CALENDAR_TARGET = /^calendar:\d{4}-\d{2}-\d{2}$/;

export function loadCapsuleEnabled() {
  return localStorage.getItem(ANDROID_CAPSULE_KEY) === "1";
}

export function buildHomeSnapshot({ data, agenda, active, demo, capsule, now, suggestions }: {
  data: PilotData;
  agenda: CampusAgendaData;
  active: boolean;
  demo: boolean;
  capsule: boolean;
  now: number;
  suggestions?: OrbItem[];
}) {
  if (!active && !demo) return { active, demo, capsule, deadlines: [], events: [] };
  const deadlines = data.homeworks.flatMap(item => {
    const at = item.deadlineAt ?? campusDeadlineTimestamp(item.deadline);
    if (item.submitted || !at || at <= now) return [];
    const target = `homework:${item.ref.id}`;
    return [{ title: item.ref.label, detail: item.course.label, at, target: HOMEWORK_TARGET.test(target) ? target : "ddl" }];
  }).sort((a, b) => a.at - b.at);
  const events = buildCampusAgenda(data, agenda, campusDate(new Date(now))).flatMap(event => {
    if (event.kind === "deadline" || event.kind === "homework" || event.personal?.allDay) return [];
    const [from, to] = event.time.match(/\b\d{1,2}:\d{2}\b/g) ?? [];
    const period = event.periods && CAMPUS_PERIODS[event.periods.start - 1];
    const lastPeriod = event.periods && CAMPUS_PERIODS[event.periods.start + event.periods.span - 2];
    const stamp = (hm?: string) => hm ? campusDeadlineTimestamp(`${event.date} ${hm.padStart(5, "0")}`) : null;
    const start = stamp(from ?? period?.time);
    const horizon = (event.kind === "course" ? 7 * 24 : 48) * HOUR;
    if (!start || start > now + horizon) return [];
    const closing = stamp(to ?? lastPeriod?.end);
    const end = closing && closing > start ? closing : start + (event.kind === "course" ? 95 : 60) * 60_000;
    if (end <= now) return [];
    return [{ title: ui(event.title), detail: formatCampusLocation(event.location), date: event.date, kind: event.kind, start, end }];
  }).sort((a, b) => a.start - b.start);
  return {
    active, demo, capsule,
    balance: cardBalanceLabel(data.card),
    balanceReady: data.card.loaded !== false,
    lastTransaction: data.card.loaded === false ? undefined : data.card.transactions[0]?.amount,
    fetchedAt: data.fetchedAt,
    staleLearn: data.staleLearn,
    suggestions: suggestions?.slice(0, 2).map(item => ({ title: item.label, detail: item.hint })),
    deadlines, events,
  };
}

type Snapshot = ReturnType<typeof buildHomeSnapshot>;

export function useAndroidSurfaces(snapshot: Snapshot | undefined, canNavigate: boolean, openTarget: (target: AndroidTarget) => void) {
  const targetHandler = useRef(openTarget);
  const pendingTarget = useRef<AndroidTarget | null>(null);
  const syncQueue = useRef(Promise.resolve());
  targetHandler.current = openTarget;
  const active = snapshot !== undefined;
  // Comparing the payload prevents search rerenders from repainting the launcher.
  const serialized = snapshot && JSON.stringify(snapshot);
  useEffect(() => {
    if (!serialized) return;
    const payload = JSON.parse(serialized) as Snapshot;
    let current = true;
    const sync = () => {
      if (document.visibilityState !== "visible" && (payload.active || payload.demo)) return;
      syncQueue.current = syncQueue.current.then(async () => {
        if (current) await invoke("pilot_android_sync", { snapshot: payload });
      })
        .catch(error => reportPilotError("android.surfaces", error));
    };
    sync();
    window.addEventListener("focus", sync);
    document.addEventListener("visibilitychange", sync);
    return () => {
      current = false;
      window.removeEventListener("focus", sync);
      document.removeEventListener("visibilitychange", sync);
    };
  }, [serialized]);

  useEffect(() => {
    if (!active || !canNavigate) return;
    let cancelled = false;
    let reading = false;
    const open = async () => {
      if (reading || document.visibilityState !== "visible") return;
      reading = true;
      try {
        const target = pendingTarget.current ?? await invoke<AndroidTarget | null>("pilot_android_take_target");
        if (!target || (!TARGETS.has(target as AndroidShortcut) && !HOMEWORK_TARGET.test(target) && !CALENDAR_TARGET.test(target))) return;
        pendingTarget.current = cancelled ? target : null;
        if (!cancelled) targetHandler.current(target);
      } catch (error) {
        reportPilotError("android.target", error);
      } finally {
        reading = false;
      }
    };
    void open();
    const timer = window.setInterval(() => void open(), 1_500);
    window.addEventListener("focus", open);
    document.addEventListener("visibilitychange", open);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.removeEventListener("focus", open);
      document.removeEventListener("visibilitychange", open);
    };
  }, [active, canNavigate]);
}
