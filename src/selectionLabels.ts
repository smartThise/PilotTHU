import { getUiLocale, ui } from "@pilotthu/gui";

export function formatSelectionWeeks(weeks: string): string {
  if (getUiLocale() !== "en-US") return weeks;
  const range = /^(?:weeks?\s+)?(\d+)\s*[-–—~至]\s*(\d+)\s*(?:周)?$/i.exec(weeks.trim());
  if (range) return ui("第 {from}–{to} 周", { from: range[1]!, to: range[2]! });
  const single = /^(\d+)\s*周$/.exec(weeks.trim());
  return single ? ui("第 {week} 周", { week: single[1]! }) : ui(weeks.trim());
}
