/**
 * 真实微行为与多步步骤链学习器（全部由 DOM 真实事件喂入，零造假数据，随 .pilotdna 持久化）：
 * 1. 有效停留区分：快速跳出（<2.2s 无交互）记负反馈；无抖动专注阅读（>=4.5s）记正反馈；
 * 2. 指针/触控轨迹：累计滑动距离、方向折返次数（判搜寻抖动 searchJitter）、原子注视/悬停耗时；
 * 3. 滚动轨迹：累计滚动距离、最大滚深、短时往返滚动折返次数；
 * 4. 弹幕轻停兴趣：鼠标/手指在起始页静止弹幕上停顿 >=420ms 即记温和正向注意力；
 * 5. 一阶 + 二阶 Markov 步骤链：自动学习 A -> B 与 A -> B -> C 转移概率，快退回跳（<3s）削弱误点边。
 */

export interface EntityDwellEntry {
  visits: number;
  emaMs: number;
  totalMs: number;
  bounces: number;
  calmReads: number;
  lastAt: number;
}

export interface StepWeight {
  w: number;
  at: number;
}

export interface BehaviorTotals {
  visits: number;
  totalDwellMs: number;
  quickBounces: number;
  calmReads: number;
  jitterEvents: number;
  pathPx: number;
  pointerReversals: number;
  scrollPx: number;
  maxScrollDepthSum: number;
  scrollReversals: number;
  stepEdgesRecorded: number;
  backtracks: number;
  danmakuHovers: number;
  atomFocusSamples: number;
  ambientNeglects?: number;
}

export interface BehaviorState {
  entityDwell: Record<string, EntityDwellEntry>;
  atomDwell: Record<string, Record<string, number>>;
  bucketVisits: Record<string, number>;
  hoverInterest: Record<string, { w: number; at: number }>;
  ambientNeglect?: Record<string, { w: number; at: number }>;
  steps1: Record<string, Record<string, StepWeight>>;
  steps2: Record<string, Record<string, StepWeight>>;
  labels: Record<string, string>;
  totals: BehaviorTotals;
}

export interface VisitSample {
  entityKey: string;
  label: string;
  bucketKey: string;
  dwellMs: number;
  interacted: boolean;
  pathPx: number;
  pointerReversals: number;
  scrollPx: number;
  maxScrollDepth: number;
  scrollReversals: number;
  atomDwells: Record<string, number>;
}

export interface VisitVerdict {
  quickBounce: boolean;
  calmRead: boolean;
  searchJitter: boolean;
  topAtomId: string | null;
}

export interface BehaviorSummary extends BehaviorTotals {
  avgScrollDepth: number;
  uniqueStepEdges: number;
  trackedAtoms: number;
  topChains: Array<{ from: string; to: string; weight: number }>;
}

const HALF_LIFE_MS = 14 * 86_400_000;
const HOVER_HALF_LIFE_MS = 3 * 86_400_000;
const NEGLECT_HALF_LIFE_MS = 10 * 86_400_000;
const MAX_KEYS = 96;
const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);

function decay(weight: number, ageMs: number, halfLife = HALF_LIFE_MS): number {
  if (ageMs <= 0) return weight;
  return weight * Math.pow(0.5, ageMs / halfLife);
}

function emptyTotals(): BehaviorTotals {
  return {
    visits: 0,
    totalDwellMs: 0,
    quickBounces: 0,
    calmReads: 0,
    jitterEvents: 0,
    pathPx: 0,
    pointerReversals: 0,
    scrollPx: 0,
    maxScrollDepthSum: 0,
    scrollReversals: 0,
    stepEdgesRecorded: 0,
    backtracks: 0,
    danmakuHovers: 0,
    atomFocusSamples: 0,
    ambientNeglects: 0,
  };
}

function pruneMap<T>(rec: Record<string, T>, max: number, rank: (v: T) => number): void {
  const keys = Object.keys(rec);
  if (keys.length <= max) return;
  keys.sort((a, b) => rank(rec[b]!) - rank(rec[a]!));
  for (const k of keys.slice(max)) delete rec[k];
}

export class BehaviorLearner {
  private entityDwell: Record<string, EntityDwellEntry> = {};
  private atomDwell: Record<string, Record<string, number>> = {};
  private bucketVisits: Record<string, number> = {};
  private hoverInterest: Record<string, { w: number; at: number }> = {};
  private ambientNeglect: Record<string, { w: number; at: number }> = {};
  private steps1: Record<string, Record<string, StepWeight>> = {};
  private steps2: Record<string, Record<string, StepWeight>> = {};
  private labels: Record<string, string> = {};
  private totals: BehaviorTotals = emptyTotals();
  private remote: ReadonlyArray<Pick<BehaviorState, "entityDwell" | "steps1" | "steps2">> = [];

  setRemoteLearning(states: ReadonlyArray<Pick<BehaviorState, "entityDwell" | "steps1" | "steps2">>): void {
    this.remote = states;
  }

  private setLabel(key: string, label?: string): void {
    const clean = (label ?? "").replace(/\s*\u00b7\s*/g, ", ").trim().slice(0, 32);
    if (!key || !clean) return;
    this.labels[key] = clean;
    const keys = Object.keys(this.labels);
    if (keys.length > MAX_KEYS + 16) delete this.labels[keys[0]!];
  }

  recordVisit(sample: VisitSample, now = Date.now()): VisitVerdict {
    const dwellMs = Math.max(0, Math.min(30 * 60_000, Math.round(sample.dwellMs)));
    const pathPx = Math.max(0, Math.round(sample.pathPx));
    const scrollPx = Math.max(0, Math.round(sample.scrollPx));
    const depth = clamp(Number(sample.maxScrollDepth) || 0, 0, 1);
    const pRev = Math.max(0, Math.floor(sample.pointerReversals));
    const sRev = Math.max(0, Math.floor(sample.scrollReversals));

    const searchJitter = sRev >= 3 || (pRev >= 6 && pathPx >= 900);
    const quickBounce = dwellMs < 2200 && !sample.interacted && depth < 0.25;
    const calmRead = dwellMs >= 4500 && !searchJitter;

    this.setLabel(sample.entityKey, sample.label);
    if (!quickBounce && this.ambientNeglect[sample.entityKey]) {
      const prevN = decay(this.ambientNeglect[sample.entityKey]!.w, now - this.ambientNeglect[sample.entityKey]!.at, NEGLECT_HALF_LIFE_MS) * 0.4;
      if (prevN < 0.08) delete this.ambientNeglect[sample.entityKey];
      else this.ambientNeglect[sample.entityKey] = { w: Number(prevN.toFixed(3)), at: now };
    }

    const prev = this.entityDwell[sample.entityKey];
    this.entityDwell[sample.entityKey] = {
      visits: (prev?.visits ?? 0) + 1,
      emaMs: prev ? Math.round(prev.emaMs * 0.65 + dwellMs * 0.35) : dwellMs,
      totalMs: (prev?.totalMs ?? 0) + dwellMs,
      bounces: (prev?.bounces ?? 0) + (quickBounce ? 1 : 0),
      calmReads: (prev?.calmReads ?? 0) + (calmRead ? 1 : 0),
      lastAt: now,
    };
    pruneMap(this.entityDwell, MAX_KEYS, (e) => e.lastAt);

    this.bucketVisits[sample.bucketKey] = (this.bucketVisits[sample.bucketKey] ?? 0) + 1;

    let topAtomId: string | null = null;
    let topAtomMs = 0;
    const entries = Object.entries(sample.atomDwells ?? {}).filter(([, ms]) => Number.isFinite(ms) && ms >= 350);
    if (entries.length > 0) {
      const bucket = (this.atomDwell[sample.bucketKey] ??= {});
      for (const k of Object.keys(bucket)) bucket[k] = Math.round(bucket[k]! * 0.92);
      for (const [atomId, ms] of entries) {
        const clamped = Math.min(60_000, Math.round(ms));
        bucket[atomId] = (bucket[atomId] ?? 0) + clamped;
        this.totals.atomFocusSamples++;
        if (clamped > topAtomMs) {
          topAtomMs = clamped;
          topAtomId = atomId;
        }
      }
      pruneMap(bucket, 24, (v) => v);
    }

    this.totals.visits++;
    this.totals.totalDwellMs += dwellMs;
    if (quickBounce) this.totals.quickBounces++;
    if (calmRead) this.totals.calmReads++;
    if (searchJitter) this.totals.jitterEvents++;
    this.totals.pathPx += pathPx;
    this.totals.pointerReversals += pRev;
    this.totals.scrollPx += scrollPx;
    this.totals.maxScrollDepthSum += depth;
    this.totals.scrollReversals += sRev;

    return { quickBounce, calmRead, searchJitter, topAtomId };
  }

  /** 记录一次真实页面跳转步骤（一阶 A -> B 与二阶 prev2|A -> B） */
  recordStep(
    fromKey: string,
    toKey: string,
    prev2Key?: string | null,
    meta?: { fromLabel?: string; toLabel?: string },
    now = Date.now(),
  ): void {
    if (!fromKey || !toKey || fromKey === toKey) return;
    this.setLabel(fromKey, meta?.fromLabel);
    this.setLabel(toKey, meta?.toLabel);
    const bump = (table: Record<string, Record<string, StepWeight>>, src: string, dst: string, delta: number) => {
      const row = (table[src] ??= {});
      const cur = row[dst];
      const base = cur ? decay(cur.w, now - cur.at) : 0;
      row[dst] = { w: Math.min(40, Number((base + delta).toFixed(3))), at: now };
      pruneMap(row, 16, (e) => e.w);
      pruneMap(table, MAX_KEYS, (r) => Math.max(0, ...Object.values(r).map((x) => x.at)));
    };
    bump(this.steps1, fromKey, toKey, 1);
    if (prev2Key && prev2Key !== fromKey) {
      bump(this.steps2, `${prev2Key}=>${fromKey}`, toKey, 1.35);
    }
    this.totals.stepEdgesRecorded++;
  }

  /** 短时快退回跳（A -> B 后 <3s 无交互返回 A）削弱误点边 */
  penalizeBacktrack(fromKey: string, toKey: string, prev2Key?: string | null, now = Date.now()): void {
    if (!fromKey || !toKey || fromKey === toKey) return;
    const shrink = (table: Record<string, Record<string, StepWeight>>, src: string, dst: string) => {
      const entry = table[src]?.[dst];
      if (!entry) return;
      const w = decay(entry.w, now - entry.at) * 0.4;
      if (w < 0.08) delete table[src]![dst];
      else table[src]![dst] = { w: Number(w.toFixed(3)), at: now };
    };
    shrink(this.steps1, fromKey, toKey);
    if (prev2Key && prev2Key !== fromKey) shrink(this.steps2, `${prev2Key}=>${fromKey}`, toKey);
    this.totals.backtracks++;
  }

  /** 鼠标/手指悬停在弹幕或提示项上 >=420ms 时写入温和注意力信号 */
  recordHover(targetId: string, dwellMs: number, label?: string, now = Date.now()): boolean {
    if (!targetId || dwellMs < 420) return false;
    this.setLabel(targetId, label);
    const prev = this.hoverInterest[targetId];
    const base = prev ? decay(prev.w, now - prev.at, HOVER_HALF_LIFE_MS) : 0;
    const gain = clamp(dwellMs / 2400, 0.12, 0.65);
    this.hoverInterest[targetId] = { w: Math.min(5, Number((base + gain).toFixed(3))), at: now };
    pruneMap(this.hoverInterest, MAX_KEYS, (e) => e.at);
    if (this.ambientNeglect[targetId]) {
      const prevN = decay(this.ambientNeglect[targetId]!.w, now - this.ambientNeglect[targetId]!.at, NEGLECT_HALF_LIFE_MS) * 0.5;
      if (prevN < 0.08) delete this.ambientNeglect[targetId];
      else this.ambientNeglect[targetId] = { w: Number(prevN.toFixed(3)), at: now };
    }
    this.totals.danmakuHovers++;
    return true;
  }

  /** 起始页静止弹幕展示较久仍未被悬停/点击（或主动点「换一批」）时记温和冷落扣分，让久未点条目逐步退让 */
  recordAmbientExposure(shownIds: readonly string[], engagedIds: ReadonlySet<string>, weight = 0.28, now = Date.now()): number {
    if (shownIds.length === 0 || weight <= 0) return 0;
    const seen = new Set<string>();
    let count = 0;
    for (const id of shownIds) {
      if (!id || seen.has(id) || engagedIds.has(id)) continue;
      seen.add(id);
      const prev = this.ambientNeglect[id];
      const base = prev ? decay(prev.w, now - prev.at, NEGLECT_HALF_LIFE_MS) : 0;
      this.ambientNeglect[id] = { w: Math.min(8, Number((base + weight).toFixed(3))), at: now };
      count++;
    }
    if (count > 0) {
      pruneMap(this.ambientNeglect, MAX_KEYS, (e) => e.at);
      this.totals.ambientNeglects = (this.totals.ambientNeglects ?? 0) + count;
    }
    return count;
  }

  /** 结合二阶与一阶 Markov 步骤链预测下一步最可能打开的实体 */
  predictNext(
    currentKey: string | null | undefined,
    prevKey?: string | null,
    limit = 6,
    now = Date.now(),
  ): Array<{ id: string; prob: number; order: 1 | 2 }> {
    if (!currentKey) return [];
    const scores = new Map<string, { score: number; order: 1 | 2 }>();
    const addRows = (rows: Array<Record<string, StepWeight> | undefined>, weight: number, order: 1 | 2) => {
      const decayed = new Map<string, number>();
      for (const row of rows) {
        for (const [dst, item] of Object.entries(row ?? {})) {
          const w = decay(item.w, now - item.at);
          if (w >= 0.08) decayed.set(dst, (decayed.get(dst) ?? 0) + w);
        }
      }
      const sum = [...decayed.values()].reduce((total, value) => total + value, 0);
      if (sum <= 0) return;
      for (const [dst, w] of decayed) {
        const prev = scores.get(dst);
        const add = (w / sum) * weight;
        scores.set(dst, {
          score: (prev?.score ?? 0) + add,
          order: order === 2 || prev?.order === 2 ? 2 : 1,
        });
      }
    };
    const row1 = [this.steps1[currentKey], ...this.remote.map(source => source.steps1[currentKey])];
    const secondKey = prevKey ? `${prevKey}=>${currentKey}` : null;
    const row2 = secondKey ? [this.steps2[secondKey], ...this.remote.map(source => source.steps2[secondKey])] : [];
    if (row2.some(row => row && Object.keys(row).length > 0)) {
      addRows(row2, 0.62, 2);
      addRows(row1, 0.38, 1);
    } else {
      addRows(row1, 1.0, 1);
    }
    const list = [...scores.entries()]
      .sort((a, b) => b[1].score - a[1].score || a[0].localeCompare(b[0]))
      .slice(0, limit);
    const total = list.reduce((s, [, v]) => s + v.score, 0) || 1;
    return list.map(([id, v]) => ({ id, prob: v.score / total, order: v.order }));
  }

  /** 输出某候选在起始页静止弹幕中的综合行为亲和分（步骤链续接 + 专注停留 + 悬停注视 - 快退惩罚） */
  ambientAffinity(targetId: string, lastKey: string | null, prev2Key: string | null, now = Date.now()): { score: number; fromStep: boolean } {
    const nexts = this.predictNext(lastKey, prev2Key, 8, now);
    const stepHit = nexts.find((n) => n.id === targetId);
    const stepScore = stepHit ? stepHit.prob : 0;

    const dwell = [this.entityDwell[targetId], ...this.remote.map(state => state.entityDwell[targetId])].filter(entry => entry !== undefined);
    let dwellScore = 0;
    for (const d of dwell) {
      if (!d.visits) continue;
      const recency = decay(1, now - d.lastAt);
      const calmRatio = (d.calmReads + 0.3 * Math.min(d.visits, 5)) / (d.visits + 1.5);
      const bouncePenalty = (d.bounces / (d.visits + 1)) * 0.45;
      const durBonus = clamp(d.emaMs / 25_000, 0, 0.45);
      dwellScore = Math.max(dwellScore, clamp((calmRatio * 0.55 + durBonus - bouncePenalty) * recency, 0, 1));
    }

    const h = this.hoverInterest[targetId];
    const hoverScore = h ? clamp(decay(h.w, now - h.at, HOVER_HALF_LIFE_MS) / 2.2, 0, 1) : 0;

    const n = this.ambientNeglect[targetId];
    const neglectPenalty = n ? clamp(decay(n.w, now - n.at, NEGLECT_HALF_LIFE_MS) / 3.2, 0, 0.55) : 0;

    const score = clamp(stepScore * 0.52 + dwellScore * 0.28 + hoverScore * 0.32 - neglectPenalty, 0, 1);
    return { score, fromStep: stepScore >= 0.22 && neglectPenalty < 0.35 };
  }

  /** 返回某页面桶内各原子归一化注视权重（0..1）与累计访问次数，驱动真实自适应排序 */
  atomAttention(bucketKey: string): { visits: number; weights: Record<string, number> } {
    const visits = this.bucketVisits[bucketKey] ?? 0;
    const raw = this.atomDwell[bucketKey] ?? {};
    const max = Math.max(0, ...Object.values(raw));
    const weights: Record<string, number> = {};
    if (max > 0) {
      for (const [k, v] of Object.entries(raw)) weights[k] = Number((v / max).toFixed(3));
    }
    return { visits, weights };
  }

  summary(now = Date.now()): BehaviorSummary {
    const chains: Array<{ from: string; to: string; weight: number }> = [];
    let uniqueStepEdges = 0;
    for (const [src, row] of Object.entries(this.steps1)) {
      for (const [dst, sw] of Object.entries(row)) {
        const w = decay(sw.w, now - sw.at);
        if (w < 0.08) continue;
        uniqueStepEdges++;
        chains.push({ from: this.labels[src] ?? src, to: this.labels[dst] ?? dst, weight: Number(w.toFixed(2)) });
      }
    }
    chains.sort((a, b) => b.weight - a.weight);
    const trackedAtoms = Object.values(this.atomDwell).reduce((s, b) => s + Object.keys(b).length, 0);
    return {
      ...this.totals,
      avgScrollDepth: this.totals.visits > 0 ? Number((this.totals.maxScrollDepthSum / this.totals.visits).toFixed(2)) : 0,
      uniqueStepEdges,
      trackedAtoms,
      topChains: chains.slice(0, 4),
    };
  }

  toJSON(): BehaviorState {
    return {
      entityDwell: structuredClone(this.entityDwell),
      atomDwell: structuredClone(this.atomDwell),
      bucketVisits: { ...this.bucketVisits },
      hoverInterest: structuredClone(this.hoverInterest),
      ambientNeglect: structuredClone(this.ambientNeglect),
      steps1: structuredClone(this.steps1),
      steps2: structuredClone(this.steps2),
      labels: { ...this.labels },
      totals: { ...this.totals },
    };
  }

  load(state: BehaviorState | undefined): void {
    this.reset();
    if (!state || typeof state !== "object") return;
    if (state.entityDwell && typeof state.entityDwell === "object") this.entityDwell = structuredClone(state.entityDwell);
    if (state.atomDwell && typeof state.atomDwell === "object") this.atomDwell = structuredClone(state.atomDwell);
    if (state.bucketVisits && typeof state.bucketVisits === "object") this.bucketVisits = { ...state.bucketVisits };
    if (state.hoverInterest && typeof state.hoverInterest === "object") this.hoverInterest = structuredClone(state.hoverInterest);
    if (state.ambientNeglect && typeof state.ambientNeglect === "object") this.ambientNeglect = structuredClone(state.ambientNeglect);
    if (state.steps1 && typeof state.steps1 === "object") this.steps1 = structuredClone(state.steps1);
    if (state.steps2 && typeof state.steps2 === "object") this.steps2 = structuredClone(state.steps2);
    if (state.labels && typeof state.labels === "object") this.labels = { ...state.labels };
    if (state.totals && typeof state.totals === "object") this.totals = { ...emptyTotals(), ...state.totals };
  }

  reset(): void {
    this.entityDwell = {};
    this.atomDwell = {};
    this.bucketVisits = {};
    this.hoverInterest = {};
    this.ambientNeglect = {};
    this.steps1 = {};
    this.steps2 = {};
    this.labels = {};
    this.totals = emptyTotals();
  }
}
