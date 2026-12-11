/**
 * 零预设、纯交互习得的「个人联想蒸馏记忆」：
 * - 用户点击搜索或模型联想结果后，记录 normalized query -> targetId，刷新与 .pilotdna 持久化；
 * - 高置信条目下次 <1ms 本地召回并跳过重复模型请求；
 * - 支持四类负反馈与遗忘：
 *   1. 时间指数衰减（30 天半衰期）+ 超过 14 天未点击的陈旧摩擦；
 *   2. 点击同查询下的其他项时，对被略过条目记负权重；
 *   3. 搜索结果展示 >=1.5s 后未点击即清空/关闭，对曝光条目记放弃降权（首次由模型给出的未点项也会累积抑制）；
 *   4. 点击进入后 <3s 无交互快退，立即大幅削弱该映射防止误点锁死。
 * - 专注阅读（>=4.5s 无抖动）对刚通过搜索进入的映射做温和加固。
 */

export interface QueryTargetStat {
  hits: number;
  ignores: number;
  lastHitAt: number;
  lastIgnoreAt: number;
  fromModel?: boolean;
  label?: string;
}

export interface QueryMemoryTotals {
  distilledPicks: number;
  fastHits: number;
  ignoredSkips: number;
  abandonedQueries: number;
  quickBackPenalties: number;
  calmReinforces: number;
}

export interface QueryMemoryState {
  entries: Record<string, Record<string, QueryTargetStat>>;
  totals: QueryMemoryTotals;
}

export interface QueryMemoryHit {
  id: string;
  confidence: number;
  fastHit: boolean;
  fromModel: boolean;
}

export interface QueryMemorySummary extends QueryMemoryTotals {
  learnedEntries: number;
  suppressedEntries: number;
  pointerLearned: number;
  pointerSuppressed: number;
  topAliases: Array<{ query: string; label: string; confidence: number }>;
}

const DAY_MS = 86_400_000;
const HIT_HALF_LIFE_MS = 30 * DAY_MS;
const IGNORE_HALF_LIFE_MS = 21 * DAY_MS;
const STALE_GRACE_DAYS = 14;
const MAX_QUERIES = 160;
const MAX_TARGETS = 8;
export const QUERY_MEMORY_RECALL_MIN = 0.38;
export const QUERY_MEMORY_FAST_MIN = 0.72;

const PUNCT = /[\s\u3000]+|[，。、；：！？,.;:!?()（）【】[\]"'“”‘’\-—_/\\]+/g;

export function normalizeMemoryQuery(raw: string): string {
  const clean = raw.trim().toLowerCase().replace(PUNCT, " ").replace(/\s+/g, " ").trim();
  return clean.length >= 1 && clean.length <= 48 ? clean : "";
}

function decay(weight: number, ageMs: number, halfLifeMs: number): number {
  if (weight <= 0 || ageMs <= 0) return Math.max(0, weight);
  return weight * Math.pow(0.5, ageMs / halfLifeMs);
}

function emptyTotals(): QueryMemoryTotals {
  return {
    distilledPicks: 0,
    fastHits: 0,
    ignoredSkips: 0,
    abandonedQueries: 0,
    quickBackPenalties: 0,
    calmReinforces: 0,
  };
}

function round3(n: number): number {
  const r = Math.round(n * 1000) / 1000;
  return r === 0 ? 0 : r;
}

function scoreStat(s: QueryTargetStat, now: number): { hits: number; ignores: number; confidence: number } {
  const hits = s.hits > 0 && s.lastHitAt > 0 ? decay(s.hits, now - s.lastHitAt, HIT_HALF_LIFE_MS) : 0;
  const ignores = s.ignores > 0 && s.lastIgnoreAt > 0 ? decay(s.ignores, now - s.lastIgnoreAt, IGNORE_HALF_LIFE_MS) : 0;
  if (hits < 0.08) return { hits: 0, ignores, confidence: 0 };
  const ageDays = Math.max(0, (now - s.lastHitAt) / DAY_MS);
  const stale = Math.max(0, (ageDays - STALE_GRACE_DAYS) / 21) * 0.45;
  const confidence = hits / (hits + 0.32 + ignores * 0.85 + stale);
  return { hits, ignores, confidence };
}

function cleanLabel(label?: string): string | undefined {
  const s = (label ?? "").replace(/\s*\u00b7\s*/g, ", ").trim().slice(0, 28);
  return s || undefined;
}

export class QueryMemory {
  private entries: Record<string, Record<string, QueryTargetStat>> = {};
  private totals: QueryMemoryTotals = emptyTotals();

  private pruneQuery(q: string, now: number): void {
    const row = this.entries[q];
    if (!row) return;
    const scored: Array<[string, number]> = [];
    for (const [id, st] of Object.entries(row)) {
      const { hits, ignores } = scoreStat(st, now);
      if (hits < 0.06 && ignores < 0.12) {
        delete row[id];
      } else {
        scored.push([id, hits * 2 + ignores]);
      }
    }
    if (scored.length === 0) {
      delete this.entries[q];
      return;
    }
    if (scored.length > MAX_TARGETS) {
      scored.sort((a, b) => b[1] - a[1]);
      for (const [id] of scored.slice(MAX_TARGETS)) delete row[id];
    }
  }

  private pruneAll(): void {
    const keys = Object.keys(this.entries);
    if (keys.length <= MAX_QUERIES) return;
    const latest = (q: string) =>
      Math.max(0, ...Object.values(this.entries[q] ?? {}).map((s) => Math.max(s.lastHitAt, s.lastIgnoreAt)));
    keys.sort((a, b) => latest(b) - latest(a));
    for (const k of keys.slice(MAX_QUERIES)) delete this.entries[k];
  }

  private applyIgnore(q: string, targetId: string, weight: number, hitShrink: number, createIfMissing: boolean, now: number): boolean {
    if (!targetId || weight <= 0) return false;
    const existing = this.entries[q]?.[targetId];
    if (!existing && !createIfMissing) return false;
    const row = (this.entries[q] ??= {});
    const cur = row[targetId] ?? { hits: 0, ignores: 0, lastHitAt: 0, lastIgnoreAt: 0 };
    const h = cur.hits > 0 && cur.lastHitAt > 0 ? decay(cur.hits, now - cur.lastHitAt, HIT_HALF_LIFE_MS) * hitShrink : 0;
    const ig = cur.ignores > 0 && cur.lastIgnoreAt > 0 ? decay(cur.ignores, now - cur.lastIgnoreAt, IGNORE_HALF_LIFE_MS) : 0;
    row[targetId] = {
      ...cur,
      hits: round3(h),
      ignores: round3(Math.min(12, ig + weight)),
      lastHitAt: h > 0 ? now : 0,
      lastIgnoreAt: now,
    };
    this.totals.ignoredSkips++;
    return true;
  }

  /** 记录一次真实点击；同时对同次展示中被略过的已记忆/模型联想项做降权。 */
  recordPick(
    rawQuery: string,
    targetId: string,
    shownIds: readonly string[],
    opts: { fromModel?: boolean; label?: string; suppressedIds?: readonly string[] } = {},
    now = Date.now(),
  ): void {
    const q = normalizeMemoryQuery(rawQuery);
    if (!q || !targetId) return;
    const row = (this.entries[q] ??= {});
    const cur = row[targetId];
    const prevHits = cur && cur.hits > 0 && cur.lastHitAt > 0 ? decay(cur.hits, now - cur.lastHitAt, HIT_HALF_LIFE_MS) : 0;
    const prevIg = cur && cur.ignores > 0 && cur.lastIgnoreAt > 0 ? decay(cur.ignores, now - cur.lastIgnoreAt, IGNORE_HALF_LIFE_MS) * 0.45 : 0;
    const label = cleanLabel(opts.label) ?? cur?.label;
    row[targetId] = {
      hits: round3(Math.min(25, prevHits + 1.0)),
      ignores: round3(prevIg),
      lastHitAt: now,
      lastIgnoreAt: prevIg > 0.05 ? now : 0,
      ...(opts.fromModel || cur?.fromModel ? { fromModel: true } : {}),
      ...(label ? { label } : {}),
    };
    if (opts.fromModel) this.totals.distilledPicks++;

    const extraTrack = new Set(opts.suppressedIds ?? []);
    const seen = new Set<string>([targetId]);
    for (const sid of shownIds.slice(0, 6)) {
      if (!sid || seen.has(sid)) continue;
      seen.add(sid);
      const isKnown = Boolean(row[sid]);
      const isModelGuess = extraTrack.has(sid);
      if (isKnown || isModelGuess) {
        this.applyIgnore(q, sid, isKnown ? 0.75 : 0.45, 0.82, isModelGuess, now);
      }
    }
    this.pruneQuery(q, now);
    this.pruneAll();
  }

  /** 用户在目标页无抖动专注停留（>=4.5s）后，温和加固此次搜索蒸馏映射。 */
  reinforce(rawQuery: string, targetId: string, gain = 0.35, now = Date.now()): void {
    const q = normalizeMemoryQuery(rawQuery);
    const cur = q ? this.entries[q]?.[targetId] : undefined;
    if (!cur || cur.hits <= 0) return;
    const h = decay(cur.hits, now - cur.lastHitAt, HIT_HALF_LIFE_MS);
    cur.hits = round3(Math.min(25, h + gain));
    cur.lastHitAt = now;
    this.totals.calmReinforces++;
  }

  /** 点进后 <3s 无交互快退：立刻大幅削弱并加忽略罚分，避免误点锁死秒出快返。 */
  penalizeQuickBack(rawQuery: string, targetId: string, now = Date.now()): void {
    const q = normalizeMemoryQuery(rawQuery);
    if (!q || !targetId) return;
    if (this.applyIgnore(q, targetId, 1.1, 0.25, true, now)) {
      this.totals.quickBackPenalties++;
      this.pruneQuery(q, now);
      this.pruneAll();
    }
  }

  /** 结果展示 >=1.5s 后用户未点任何项即清空/关闭：对曝光项累积略过降权。 */
  recordAbandon(rawQuery: string, shownIds: readonly string[], weight = 0.5, now = Date.now()): number {
    const q = normalizeMemoryQuery(rawQuery);
    if (!q || shownIds.length === 0) return 0;
    const seen = new Set<string>();
    let touched = 0;
    for (const sid of shownIds.slice(0, 5)) {
      if (!sid || seen.has(sid)) continue;
      seen.add(sid);
      if (this.applyIgnore(q, sid, weight, 0.9, true, now)) touched++;
    }
    if (touched > 0) {
      this.totals.abandonedQueries++;
      this.pruneQuery(q, now);
      this.pruneAll();
    }
    return touched;
  }

  /** 查询高置信个人记忆命中（已按时间遗忘、陈旧摩擦与历史略过折扣）。 */
  lookup(rawQuery: string, now = Date.now()): QueryMemoryHit[] {
    const q = normalizeMemoryQuery(rawQuery);
    const row = q ? this.entries[q] : undefined;
    if (!row) return [];
    const hits: QueryMemoryHit[] = [];
    for (const [id, st] of Object.entries(row)) {
      const { confidence } = scoreStat(st, now);
      if (confidence >= QUERY_MEMORY_RECALL_MIN) {
        hits.push({
          id,
          confidence: round3(confidence),
          fastHit: confidence >= QUERY_MEMORY_FAST_MIN,
          fromModel: st.fromModel === true,
        });
      }
    }
    hits.sort((a, b) => b.confidence - a.confidence || a.id.localeCompare(b.id));
    return hits;
  }

  /** 返回某候选在该查询下因「多次展示未点 / 快退」累积的抑制系数（0..0.95）。 */
  suppressionOf(rawQuery: string, targetId: string, now = Date.now()): number {
    const q = normalizeMemoryQuery(rawQuery);
    const st = q ? this.entries[q]?.[targetId] : undefined;
    if (!st || st.ignores <= 0 || st.lastIgnoreAt <= 0) return 0;
    const { hits, ignores } = scoreStat(st, now);
    const excess = Math.max(0, ignores - hits * 0.5);
    if (excess <= 0.05) return 0;
    return round3(Math.min(0.95, excess / (excess + 1.1)));
  }

  recordFastHit(): void {
    this.totals.fastHits++;
  }

  summary(now = Date.now()): QueryMemorySummary {
    let learnedEntries = 0;
    let suppressedEntries = 0;
    let pointerLearned = 0;
    let pointerSuppressed = 0;
    const topAliases: Array<{ query: string; label: string; confidence: number }> = [];
    for (const [q, row] of Object.entries(this.entries)) {
      const isPtr = q.startsWith("pilotptr ");
      for (const [id, st] of Object.entries(row)) {
        const { hits, ignores, confidence } = scoreStat(st, now);
        if (confidence >= QUERY_MEMORY_RECALL_MIN) {
          if (isPtr) {
            pointerLearned++;
          } else {
            learnedEntries++;
            topAliases.push({ query: q, label: st.label ?? id, confidence: round3(confidence) });
          }
        } else if (ignores > hits * 0.5 + 0.25) {
          if (isPtr) pointerSuppressed++;
          else suppressedEntries++;
        }
      }
    }
    topAliases.sort((a, b) => b.confidence - a.confidence);
    return {
      ...this.totals,
      learnedEntries,
      suppressedEntries,
      pointerLearned,
      pointerSuppressed,
      topAliases: topAliases.slice(0, 4),
    };
  }

  toJSON(): QueryMemoryState {
    return {
      entries: structuredClone(this.entries),
      totals: { ...this.totals },
    };
  }

  load(state: QueryMemoryState | undefined): void {
    this.reset();
    if (!state || typeof state !== "object") return;
    if (state.entries && typeof state.entries === "object") {
      this.entries = structuredClone(state.entries);
    }
    if (state.totals && typeof state.totals === "object") {
      this.totals = { ...emptyTotals(), ...state.totals };
    }
  }

  reset(): void {
    this.entries = {};
    this.totals = emptyTotals();
  }
}
