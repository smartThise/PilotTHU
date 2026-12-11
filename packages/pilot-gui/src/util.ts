import type { EntityRef } from "@pilotthu/brain";
import { getUiLocale, ui } from "./i18n.ts";

export const cx = (...parts: Array<string | false | null | undefined>): string =>
  parts.filter((p): p is string => typeof p === "string" && p.length > 0).join(" ");

// WebKit can report isComposing=false on the key that commits an IME candidate.
export function isImeKey(event: KeyboardEvent): boolean {
  return event.isComposing || event.keyCode === 229;
}

export const str = (v: unknown, fallback = ""): string => (typeof v === "string" ? v : fallback);

export const num = (v: unknown, fallback = 0): number =>
  typeof v === "number" && Number.isFinite(v) ? v : fallback;

export const bool = (v: unknown): boolean => v === true;

export const list = <T,>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);

export const numList = (v: unknown): number[] =>
  Array.isArray(v) ? v.filter((x): x is number => typeof x === "number" && Number.isFinite(x)) : [];

export const strList = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];

export const asRef = (v: unknown): EntityRef | null => {
  if (!v || typeof v !== "object") return null;
  const r = v as Partial<EntityRef>;
  return typeof r.kind === "string" && typeof r.id === "string" && typeof r.label === "string"
    ? (r as EntityRef)
    : null;
};

export type Tone = "neutral" | "ok" | "warn" | "danger";
export const tone = (v: unknown): Tone =>
  v === "ok" || v === "warn" || v === "danger" ? v : "neutral";

/** 剩余小时数 → 人读文本（区分未来剩余与已过期时长） */
export function humanCountdown(hours: number): string {
  const magnitude = Math.abs(hours);
  if (hours <= 0 && magnitude < 1) return ui("刚刚截止");
  const unit = magnitude < 1 ? "minute" : magnitude < 48 ? "hour" : "day";
  const count = unit === "minute" ? Math.max(1, Math.round(magnitude * 60)) : Math.floor(magnitude / (unit === "hour" ? 1 : 24));
  const duration = new Intl.NumberFormat(getUiLocale(), { style: "unit", unit, unitDisplay: "long" }).format(count);
  return hours > 0 ? duration : ui("已过 {duration}", { duration });
}
