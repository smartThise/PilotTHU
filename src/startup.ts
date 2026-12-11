import type { EntityRef } from "@pilotthu/brain";
import type { PilotData } from "./pilotData.ts";

export const STARTUP_PAGES = {
  schedule: "课表",
  learn: "网络学堂",
  card: "校园卡",
  news: "新闻",
} as const;

export type StartupPage = keyof typeof STARTUP_PAGES;
const STARTUP_KEY = "pilotthu.startupPage";

export function loadStartupPage(): StartupPage {
  try {
    const saved = localStorage.getItem(STARTUP_KEY);
    if (saved && Object.hasOwn(STARTUP_PAGES, saved)) return saved as StartupPage;
  } catch {
    // The preference is optional when local storage is unavailable.
  }
  return "schedule";
}

export function saveStartupPage(page: StartupPage): void {
  try {
    localStorage.setItem(STARTUP_KEY, page);
  } catch {
    // The current window still uses the selected page.
  }
}

export function startupEntity(page: StartupPage, data: PilotData): EntityRef {
  switch (page) {
    case "schedule": return data.schedule.ref;
    case "learn": return { kind: "hub", id: "courses", label: STARTUP_PAGES.learn };
    case "card": return data.card.ref;
    case "news": return { kind: "hub", id: "news", label: "校园新闻与公告" };
  }
}
