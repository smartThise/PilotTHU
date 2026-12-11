import { useSyncExternalStore } from "react";

export const UI_LOCALES = { "zh-CN": "简体中文", "en-US": "English" } as const;
export type UiLocale = keyof typeof UI_LOCALES;
const LOCALE_KEY = "pilotthu.locale";
const listeners = new Set<() => void>();
let english: Readonly<Record<string, string>> = {};
let current: UiLocale = "zh-CN";

try { if (globalThis.localStorage?.getItem(LOCALE_KEY) === "en-US") current = "en-US"; }
catch { /* Private storage can be unavailable. */ }

export function registerUiEnglish(messages: Readonly<Record<string, string>>) { english = messages; }
export function getUiLocale() { return current; }
export function setUiLocale(locale: UiLocale) {
  if (locale === current || !Object.hasOwn(UI_LOCALES, locale)) return;
  current = locale;
  if (typeof document !== "undefined") document.documentElement.lang = locale;
  try { localStorage.setItem(LOCALE_KEY, locale); } catch { /* Use it for the current window. */ }
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useUiLocale() { return useSyncExternalStore(subscribe, getUiLocale, () => "zh-CN"); }

export function ui(label: string, values?: Readonly<Record<string, string | number>>) {
  const text = current === "en-US" && Object.hasOwn(english, label) ? english[label]! : label;
  return values ? text.replace(/\{(\w+)\}/g, (token, key: string) => String(values[key] ?? token)) : text;
}

export function formatCampusDateTime(timestamp: number, withWeekday = false): string {
  return new Intl.DateTimeFormat(current, {
    timeZone: "Asia/Shanghai", year: "numeric", month: "short", day: "numeric",
    ...(withWeekday ? { weekday: "short" } : {}), hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).format(timestamp);
}

export function formatSemesterLabel(label: string, id = label): string {
  if (current !== "en-US") return label;
  const named = /^(?:(\d{4})\s*[-–—至]\s*(\d{4})\s*(?:学年)?\s*)?([秋春夏])(?:季)?(?:学期)?$/.exec(label.trim());
  const code = /^(\d{4})-(\d{4})-([123])$/.exec(id);
  const season = named?.[3] ?? (code ? ["", "秋", "春", "夏"][Number(code[3])] : undefined);
  if (!season) return label;
  const name = { "秋": "Fall", "春": "Spring", "夏": "Summer" }[season as "秋" | "春" | "夏"];
  const first = named?.[1] ?? code?.[1];
  const last = named?.[2] ?? code?.[2];
  return first && last ? `${name} ${first}–${last}` : name;
}

export function formatCampusLocation(location: string): string {
  if (current !== "en-US" || !location) return location;
  const places = /^(?:清华大学)?(?:第([一二三四五六七八九])教学楼|([一二三四五六七八九])教)\s*(.*)$/.exec(location.trim());
  if (places) {
    const building = "一二三四五六七八九".indexOf(places[1] ?? places[2]!) + 1;
    return [`Teaching Building ${building}`, places[3]].filter(Boolean).join(" · ");
  }
  if (/^(?:清华大学)?(?:蒙民伟楼|蒙楼)\s*(?:[（(]\s*艺教\s*[）)]\s*)?多功能厅$/.test(location.trim())) {
    return "Mong Man Wai Building · Multi-function Hall";
  }
  return ui(location);
}
