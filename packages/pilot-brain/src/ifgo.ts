import type { ChoiceResult, DecisionOption } from "./types.ts";
import type { TransitionEdgeState, TransitionState } from "./state.ts";

export interface TransitionOptions {
  /** 计数半衰期（天）：学期交替自然遗忘旧课 */
  halfLifeDays?: number;
  /** Dirichlet 平滑强度 */
  alpha?: number;
}

const SEP = "\u0001";
const DAY_MS = 86_400_000;

/**
 * IFGO 实体转移图：带指数时间衰减的 Dirichlet-Multinomial 计数
 * P(e_next | e_src, e_ref)，与语义先验平滑融合。
 */
export class TransitionGraph {
  private edges = new Map<string, TransitionEdgeState>();
  private halfLifeDays: number;
  private alpha: number;
  private remote: ReadonlyArray<Record<string, TransitionEdgeState>> = [];

  setRemoteLearning(states: ReadonlyArray<Record<string, TransitionEdgeState>>): void {
    this.remote = states;
  }

  constructor(opts: TransitionOptions = {}) {
    this.halfLifeDays = opts.halfLifeDays ?? 17;
    this.alpha = opts.alpha ?? 1.5;
  }

  private key(src: string, ref: string): string {
    return `${src}${SEP}${ref}`;
  }

  private decayed(edge: TransitionEdgeState, now: number): Record<string, number> {
    const days = Math.max(0, (now - edge.updatedAt) / DAY_MS);
    const factor = Math.exp((-Math.LN2 * days) / this.halfLifeDays);
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(edge.counts)) out[k] = v * factor;
    return out;
  }

  record(src: string, ref: string, nextId: string, now: number = Date.now(), weight = 1): void {
    const increment = Number.isFinite(weight) && weight > 0 ? weight : 1;
    const k = this.key(src, ref);
    const edge = this.edges.get(k);
    if (!edge) {
      this.edges.set(k, { counts: { [nextId]: increment }, updatedAt: now });
      return;
    }
    const counts = this.decayed(edge, now);
    counts[nextId] = (counts[nextId] ?? 0) + increment;
    this.edges.set(k, { counts, updatedAt: now });
  }

  predict(src: string, ref: string, options: DecisionOption[], now: number = Date.now()): ChoiceResult[] {
    const key = this.key(src, ref);
    const edge = this.edges.get(key);
    const counts = edge ? this.decayed(edge, now) : {};
    for (const source of this.remote) {
      const synced = source[key];
      if (!synced) continue;
      for (const [id, weight] of Object.entries(this.decayed(synced, now))) counts[id] = (counts[id] ?? 0) + weight;
    }
    let total = 0;
    for (const v of Object.values(counts)) total += v;
    const priors = normalizePriors(options);
    return options
      .map((o) => ({ id: o.id, prob: ((counts[o.id] ?? 0) + this.alpha * priors[o.id]!) / (total + this.alpha) }))
      .sort((a, b) => b.prob - a.prob || a.id.localeCompare(b.id));
  }

  toJSON(): TransitionState {
    return {
      halfLifeDays: this.halfLifeDays,
      alpha: this.alpha,
      edges: Object.fromEntries([...this.edges.entries()].map(([k, v]) => [k, { counts: { ...v.counts }, updatedAt: v.updatedAt }])),
    };
  }

  load(state: TransitionState | undefined): void {
    this.edges = new Map(Object.entries(state?.edges ?? {}).map(([k, v]) => [k, { counts: { ...v.counts }, updatedAt: v.updatedAt }]));
    if (state?.halfLifeDays) this.halfLifeDays = state.halfLifeDays;
    if (state?.alpha) this.alpha = state.alpha;
  }

  reset(): void {
    this.edges.clear();
  }
}

function normalizePriors(options: DecisionOption[]): Record<string, number> {
  const out: Record<string, number> = {};
  let total = 0;
  for (const o of options) {
    const p = o.prior !== undefined && Number.isFinite(o.prior) ? Math.max(0, o.prior) : 1;
    out[o.id] = p;
    total += p;
  }
  if (total <= 0) {
    const u = options.length > 0 ? 1 / options.length : 0;
    for (const o of options) out[o.id] = u;
    return out;
  }
  for (const o of options) out[o.id] = out[o.id]! / total;
  return out;
}

/** 单峰直达判据：p1 > 0.90 且 p1 - p2 > 0.55 时允许短按直达。 */
export function isSinglePeak(results: ChoiceResult[]): boolean {
  const p1 = results[0]?.prob ?? 0;
  const p2 = results[1]?.prob ?? 0;
  return p1 > 0.9 && p1 - p2 > 0.55;
}
