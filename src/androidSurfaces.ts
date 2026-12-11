import { invoke } from "@tauri-apps/api/core";
import { formatCampusLocation, ui, type OrbItem } from "@pilotthu/gui";
import { useEffect, useRef } from "react";
import { buildCampusAgenda, campusDate, type CampusAgendaData } from "./campusAgenda.ts";
import { reportPilotError } from "./diagnostics.ts";
import { cardBalanceLabel, type PilotData } from "./pilotData.ts";
import { CAMPUS_PERIODS, campusDeadlineTimestamp } from "./scheduleTime.ts";

export const ANDROID_CAPSULE_KEY = "pilot.android.capsule";
const HOUR = 3_600_000;
const TARGETS = new Set(["card", "ddl", "ifgo", "messages", "timetable"] as const);
export type AndroidTarget = typeof TARGETS extends Set<infer T> ? T : never;

export function loadCapsuleEnabled() {
  return localStorage.getItem(ANDROID_CAPSULE_KEY) === "1";
}

export function buildHomeSnapshot({ data, agenda, active, demo, capsule, now, suggestion }: {
  data: PilotData;
  agenda: CampusAgendaData;
  active: boolean;
  demo: boolean;
  capsule: boolean;
  now: number;
  suggestion?: OrbItem;
}) {
  if (!active && !demo) return { active, demo, capsule, deadlines: [], events: [] };
  const deadlines = data.homeworks.flatMap(item => {
    const at = item.deadlineAt ?? campusDeadlineTimestamp(item.deadline);
    if (item.submitted || !at || at <= now) return [];
    return [{ title: item.ref.label, detail: item.course.label, at }];
  }).sort((a, b) => a.at - b.at);
  const events = buildCampusAgenda(data, agenda, campusDate(new Date(now))).flatMap(event => {
    if (event.kind === "deadline" || event.kind === "homework" || event.personal?.allDay) return [];
    const [from, to] = event.time.match(/\b\d{1,2}:\d{2}\b/g) ?? [];
    const period = event.periods && CAMPUS_PERIODS[event.periods.start - 1];
    const lastPeriod = event.periods && CAMPUS_PERIODS[event.periods.start + event.periods.span - 2];
    const stamp = (hm?: string) => hm ? campusDeadlineTimestamp(`${event.date} ${hm.padStart(5, "0")}`) : null;
    const start = stamp(from ?? period?.time);
    if (!start || start > now + 48 * HOUR) return [];
    const closing = stamp(to ?? lastPeriod?.end);
    const end = closing && closing > start ? closing : start + (event.kind === "course" ? 95 : 60) * 60_000;
    if (end <= now) return [];
    return [{ title: ui(event.title), detail: formatCampusLocation(event.location), start, end }];
  }).sort((a, b) => a.start - b.start);
  return {
    active, demo, capsule,
    balance: cardBalanceLabel(data.card),
    suggestion: suggestion?.label,
    suggestionHint: suggestion?.hint,
    deadlines, events,
  };
}

type Snapshot = ReturnType<typeof buildHomeSnapshot>;

export function useAndroidSurfaces(snapshot: Snapshot | undefined, canNavigate: boolean, openTarget: (target: AndroidTarget) => void) {
  const targetHandler = useRef(openTarget);
  const pendingTarget = useRef<AndroidTarget | null>(null);
  targetHandler.current = openTarget;
  const active = snapshot !== undefined;
  // Comparing the payload prevents search rerenders from repainting the launcher.
  const serialized = snapshot && JSON.stringify(snapshot);
  useEffect(() => {
    if (!serialized) return;
    const sync = () => {
      if (document.visibilityState !== "visible") return;
      void invoke("pilot_android_sync", { snapshot: JSON.parse(serialized) })
        .catch(error => reportPilotError("android.surfaces", error));
    };
    sync();
    window.addEventListener("focus", sync);
    document.addEventListener("visibilitychange", sync);
    return () => {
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
        if (!target || !TARGETS.has(target)) return;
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
