import type { ExploreMode } from "./types.ts";

/**
 * 脱敏情景记忆与上下文注入器（ICL）。
 * 严禁采集或拼接学号、姓名、邮箱、余额、绩点、交易金额或邮件正文；
 * 仅保留时间节奏、课程/作业标题、近期交互轨迹与布局反馈信号。
 */

export type EpisodeKind = "search_pick" | "open" | "ifgo_pick" | "layout_feedback";

export interface Episode {
  kind: EpisodeKind;
  ts: number;
  hour: number;
  weekday: number;
  entityKind: string;
  label: string;
  query?: string;
  fromLabel?: string;
  signal?: string;
  reward?: number;
}

export interface MemoryState {
  episodes: Episode[];
}

export interface CampusContextSummary {
  nowLabel: string;
  viewport: "desktop" | "mobile";
  exploreMode?: ExploreMode;
  currentEntity?: { kind: string; label: string } | null;
  nextClass?: string | null;
  urgentHomeworks: Array<{ title: string; course: string; hint: string }>;
  courseCount: number;
  pendingCount: number;
}

const MAX_EPISODES = 64;
const WEEKDAYS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

export class EpisodicMemory {
  private episodes: Episode[] = [];

  record(ep: Omit<Episode, "ts" | "hour" | "weekday"> & { ts?: number }): void {
    const ts = ep.ts ?? Date.now();
    const d = new Date(ts);
    const entry: Episode = {
      kind: ep.kind,
      ts,
      hour: d.getHours(),
      weekday: d.getDay(),
      entityKind: ep.entityKind,
      label: ep.label.slice(0, 60),
      ...(ep.query ? { query: ep.query.slice(0, 48) } : {}),
      ...(ep.fromLabel ? { fromLabel: ep.fromLabel.slice(0, 48) } : {}),
      ...(ep.signal ? { signal: ep.signal.slice(0, 48) } : {}),
      ...(typeof ep.reward === "number" && Number.isFinite(ep.reward) ? { reward: Math.round(ep.reward * 100) / 100 } : {}),
    };
    this.episodes.push(entry);
    if (this.episodes.length > MAX_EPISODES) this.episodes.shift();
  }

  recent(limit = 12): Episode[] {
    return this.episodes.slice(-limit);
  }

  size(): number {
    return this.episodes.length;
  }

  reset(): void {
    this.episodes = [];
  }

  toJSON(): MemoryState {
    return { episodes: this.episodes.map((e) => ({ ...e })) };
  }

  load(state: MemoryState | undefined): void {
    if (!Array.isArray(state?.episodes)) return;
    this.episodes = state.episodes
      .filter((e) => e && typeof e.kind === "string" && typeof e.label === "string" && typeof e.ts === "number")
      .slice(-MAX_EPISODES);
  }
}

/** 统计用户在相似时段高频访问的实体（给小模型直接注入强个人先验） */
function frequentAtWindow(episodes: Episode[], hourNow: number, limit = 5): string[] {
  const counts = new Map<string, number>();
  for (const e of episodes) {
    if (e.kind !== "search_pick" && e.kind !== "open") continue;
    const dist = Math.min(Math.abs(e.hour - hourNow), 24 - Math.abs(e.hour - hourNow));
    const weight = dist <= 3 ? 2 : 0.7;
    counts.set(e.label, (counts.get(e.label) ?? 0) + weight);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([label]) => label);
}

function summarizeEpisode(e: Episode): string {
  const wd = WEEKDAYS[e.weekday] ?? "";
  const hh = `${String(e.hour).padStart(2, "0")}时`;
  if (e.kind === "search_pick") return `${wd}${hh} 搜「${e.query || "空"}」-> 点「${e.label}」`;
  if (e.kind === "ifgo_pick") return `${wd}${hh} 从「${e.fromLabel ?? ""}」跃迁 ->「${e.label}」`;
  if (e.kind === "layout_feedback") return `${wd}${hh} 在「${e.label}」布局反馈 ${e.signal ?? ""} (r=${e.reward ?? 0})`;
  return `${wd}${hh} 打开「${e.label}」`;
}

/** 生成紧凑的脱敏上下文注入块（约 150-320 token，适配 2B-9B 本地高速决策模型与云端 API）。 */
export function buildInjectionContext(
  summary: CampusContextSummary,
  memory?: EpisodicMemory,
  opts: { hourNow?: number; recentLimit?: number } = {},
): string {
  const hourNow = opts.hourNow ?? new Date().getHours();
  const recent = memory?.recent(opts.recentLimit ?? 10) ?? [];
  const episodes = memory?.recent(MAX_EPISODES) ?? [];
  const habits = frequentAtWindow(episodes, hourNow);
  const layoutNotes = episodes
    .filter((e) => e.kind === "layout_feedback")
    .slice(-5)
    .map(summarizeEpisode);

  const lines: string[] = [
    "[当前状态]",
    `时间: ${summary.nowLabel}, 视口: ${summary.viewport}${summary.exploreMode ? `, 探索性格: ${summary.exploreMode}` : ""}`,
    `课程数: ${summary.courseCount}, 待交作业: ${summary.pendingCount}`,
  ];
  if (summary.currentEntity) {
    lines.push(`当前停留: ${summary.currentEntity.label} (${summary.currentEntity.kind})`);
  }
  if (summary.nextClass) {
    lines.push(`下一节: ${summary.nextClass}`);
  }
  if (summary.urgentHomeworks.length > 0) {
    lines.push("[近期未交作业]");
    for (const h of summary.urgentHomeworks.slice(0, 5)) {
      lines.push(`- ${h.title} (${h.course}, ${h.hint})`);
    }
  }
  if (habits.length > 0) {
    lines.push(`[此时段常去] ${habits.join(" / ")}`);
  }
  if (recent.length > 0) {
    lines.push("[近期交互轨迹]");
    for (const e of recent) lines.push(`- ${summarizeEpisode(e)}`);
  }
  if (layoutNotes.length > 0) {
    lines.push("[近期布局偏好反馈]");
    for (const n of layoutNotes) lines.push(`- ${n}`);
  }
  return lines.join("\n");
}
