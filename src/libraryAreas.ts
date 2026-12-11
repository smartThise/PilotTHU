import { getUiLocale, ui } from "@pilotthu/gui";
import type { PickOption } from "./CampusControls.tsx";
import type { SeatVisitPreference } from "./campusIntent.ts";

export type LibraryArea = {
  id: number;
  zhName: string;
  zhNameTrace?: string;
  enName?: string;
  valid: boolean;
  available?: number;
  total?: number;
};

export type LibrarySeat = LibraryArea & {
  type?: string;
  hasPower?: boolean;
  availability?: "usable" | "booked" | "maintain" | "unknown";
};

export type LibraryWindow = { date: string; start: string; end: string };
export type LibraryBooking = { date: string; start?: string; end?: string; location: string };

const VISIT_PARTS = { morning: ["00:00", "12:00"], afternoon: ["12:00", "18:00"], evening: ["18:00", "24:00"] } as const;

export function libraryVisitWindow(official: LibraryWindow, preference?: SeatVisitPreference): LibraryWindow | null {
  const [low, high] = preference?.part ? VISIT_PARTS[preference.part] : ["00:00", "24:00"];
  const from = preference?.from;
  const until = preference?.until;
  if ((from && from < official.start) || (until && until > official.end)) return null;
  const start = [official.start, low, from ?? low].sort()[2]!;
  const end = [official.end, high, until ?? high].sort()[0]!;
  return start < end ? { date: official.date, start, end } : null;
}

export function libraryAreaName(area: LibraryArea) {
  return (getUiLocale() === "en-US" && area.enName) || area.zhName;
}

export function libraryAreaOptions<T extends LibraryArea>(areas: T[]): PickOption[] {
  return areas.map(area => ({
    value: area.id,
    label: typeof area.total === "number"
      ? ui("{name} · {available}/{total} 空闲", { name: libraryAreaName(area), available: Math.max(0, area.available ?? 0), total: area.total })
      : libraryAreaName(area),
    disabled: !area.valid,
  }));
}

export function activeLibraryArea<T extends LibraryArea>(areas: T[], selection: number) {
  return areas.find(area => area.valid && area.id === selection) ?? areas.find(area => area.valid);
}

export function libraryDateLabel(date: string) {
  return new Intl.DateTimeFormat(getUiLocale(), { timeZone: "UTC", month: "short", day: "numeric", weekday: "short" })
    .format(new Date(`${date}T12:00:00Z`));
}

export function libraryAreaArg(area: LibraryArea) {
  return { id: area.id, zhNameTrace: area.zhNameTrace ?? area.zhName };
}

export function librarySeatArgs(seat: LibrarySeat, section: LibraryArea, day: 0 | 1) {
  return [{ id: seat.id, type: seat.type }, section.id, day] as const;
}
