import type { RewardState } from "./state.ts";

/** 隐式微行为信号。严禁用总停留时长（读题慢 vs 迷路分不清）。 */
export interface RewardSignals {
  /** 完成主动作（提交/下载/充值） */
  completedPrimary?: boolean;
  /** 首次渲染到首次有效交互的毫秒数 */
  ttfiMs?: number | null;
  /** 首屏零滚动命中目标原子 */
  firstScreenHit?: boolean;
  /** 展开了被默认折叠的原子（折错惩罚） */
  expandedFolded?: string[];
  /** 无抖动的专注阅读（停留 >=4.5s 且未反复往返搜寻） */
  calmRead?: boolean;
  /** 搜寻抖动（短时往返滚动 ≥3 次或大幅光标折返） */
  searchJitter?: boolean;
  /** 快速跳出（<2s 无交互即离开） */
  quickBounce?: boolean;
  /** 显式点「换一种摆法」 */
  reshuffle?: boolean;
  /** 显式点「锁定此形态」 */
  locked?: boolean;
  /** 手动拖拽调整 */
  manualDrag?: boolean;
}

export const REWARD_WEIGHTS = {
  completedPrimary: 0.6,
  ttfi: 0.25,
  firstScreenHit: 0.2,
  calmRead: 0.22,
  expandedFolded: -0.35,
  searchJitter: -0.25,
  quickBounce: -0.45,
  reshuffle: -0.45,
  locked: 0.8,
  manualDrag: 0.8,
} as const;

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);

/** 隐式 reward 结算：r ∈ [-1, +1]。 */
export class RewardSettler {
  private windows = new Map<string, number[]>();
  private opts: { window?: number };

  constructor(opts: { window?: number } = {}) {
    this.opts = opts;
  }

  settle(kind: string, s: RewardSignals): { reward: number; parts: Record<string, number> } {
    const parts: Record<string, number> = {};
    if (s.completedPrimary) parts.completedPrimary = REWARD_WEIGHTS.completedPrimary;
    if (s.firstScreenHit) parts.firstScreenHit = REWARD_WEIGHTS.firstScreenHit;
    if (s.calmRead) parts.calmRead = REWARD_WEIGHTS.calmRead;
    if (s.expandedFolded && s.expandedFolded.length > 0) parts.expandedFolded = REWARD_WEIGHTS.expandedFolded;
    if (s.searchJitter) parts.searchJitter = REWARD_WEIGHTS.searchJitter;
    if (s.quickBounce) parts.quickBounce = REWARD_WEIGHTS.quickBounce;
    if (s.reshuffle) parts.reshuffle = REWARD_WEIGHTS.reshuffle;
    if (s.locked) parts.locked = REWARD_WEIGHTS.locked;
    if (s.manualDrag) parts.manualDrag = REWARD_WEIGHTS.manualDrag;
    if (typeof s.ttfiMs === "number" && Number.isFinite(s.ttfiMs)) {
      const z = this.zScore(kind, s.ttfiMs);
      if (z !== null) parts.ttfi = clamp(-z, -1, 1) * REWARD_WEIGHTS.ttfi;
    }
    const reward = clamp(
      Object.values(parts).reduce((a, b) => a + b, 0),
      -1,
      1,
    );
    return { reward, parts };
  }

  /** 按 entity.kind 的滚动分位数归一化 TTFI；样本不足时不给分（只积累样本）。 */
  private zScore(kind: string, v: number): number | null {
    const w = this.windows.get(kind) ?? [];
    let z: number | null = null;
    if (w.length >= 5) {
      const sorted = [...w].sort((a, b) => a - b);
      const q = (p: number): number => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))]!;
      const median = q(0.5);
      const iqr = Math.max(50, q(0.75) - q(0.25));
      z = (v - median) / iqr;
    }
    w.push(v);
    const max = this.opts.window ?? 64;
    while (w.length > max) w.shift();
    this.windows.set(kind, w);
    return z;
  }

  toJSON(): RewardState {
    return { windows: Object.fromEntries([...this.windows.entries()].map(([k, v]) => [k, [...v]])) };
  }

  load(state: RewardState | undefined): void {
    this.windows = new Map(Object.entries(state?.windows ?? {}).map(([k, v]) => [k, [...v]]));
  }

  reset(): void {
    this.windows.clear();
  }
}
