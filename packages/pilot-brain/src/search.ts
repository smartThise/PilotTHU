import type { ContextVector, DecisionOption } from "./types.ts";
import type { Rng } from "./rng.ts";
import type { SearchState } from "./state.ts";
import { understandSentence } from "./intent.ts";
import { encodeSearchPair, type NeuralSearchScorer } from "./neural.ts";

export interface RankedItem {
  id: string;
  score: number;
  lexical: number;
  intent: number;
  intentReason?: string;
  prior: number;
  bandit: number;
  neural: number;
}

export interface SearchOptions {
  wLex?: number;
  wSem?: number;
  wBandit?: number;
  lr?: number;
  maxItems?: number;
}

const PUNCT = /[\s\u3000]+|[，。、；：！？,.;:!?()（）【】[\]"'“”‘’\-—_/\\]+/g;
const norm = (s: string): string => s.toLowerCase().replace(PUNCT, "");

function bigrams(s: string): string[] {
  const out: string[] = [];
  for (let i = 0; i + 1 < s.length; i++) out.push(s.slice(i, i + 2));
  return out;
}

function isSubsequence(q: string, t: string): boolean {
  let i = 0;
  for (let j = 0; j < t.length && i < q.length; j++) if (t[j] === q[i]) i++;
  return i === q.length;
}

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);

/**
 * 词法召回分（0..1）：精确 > 前缀 > 子串 > 二元重叠 / 子序列。
 * 拼音与别名走数据侧的 keywords / pinyin 字段，System 0 不内置拼音库。
 */
export function lexicalScore(query: string, item: DecisionOption): number {
  const q = norm(query);
  if (!q) return 0;
  const fields: Array<[string, number, boolean, boolean]> = [
    [item.label, 1, true, true],
    [item.sublabel ?? "", 0.8, false, true],
    [item.description ?? "", 0.7, false, true],
    [item.pinyin ?? "", 0.85, true, false],
    ...(item.keywords ?? []).map((k): [string, number, boolean, boolean] => [k, 0.8, false, false]),
  ];
  const isAscii = /^[a-z0-9]+$/i.test(q);
  let best = 0;
  for (const [raw, weight, allowSubseq, allowBigram] of fields) {
    const t = norm(raw);
    if (!t) continue;
    let s = 0;
    if (t === q) s = 1;
    else if (t.startsWith(q)) s = 0.9;
    else if (t.includes(q)) s = 0.75;
    else {
      const qb = allowBigram && !isAscii ? bigrams(q) : [];
      const tb = allowBigram && !isAscii ? bigrams(t) : [];
      const overlap = qb.length >= 2 ? tb.filter((x) => qb.includes(x)).length / qb.length : 0;
      const subseqOk = allowSubseq && q.length >= 2 && t.length <= q.length * 3 && isSubsequence(q, t);
      s = Math.max(overlap >= 0.45 ? overlap * 0.6 : 0, subseqOk ? 0.35 : 0);
    }
    best = Math.max(best, s * weight);
  }
  return best;
}

const dot = (a: number[], b: number[]): number => {
  let s = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) s += a[i]! * b[i]!;
  return s;
};

/** 上下文向量归一化：θ·c 的尺度不随维度数漂移，否则探索噪声会盖过词法分。 */
const unit = (v: number[]): number[] => {
  const n = Math.sqrt(dot(v, v));
  return n > 1e-9 ? v.map((x) => x / n) : v;
};

const PREC_MAX = 25;
/** 先验精度 4（σ = 0.5）：冷启动期既要探索，又不能把明确命中的项挤下去。 */
const PRIOR_PREC = 4;
/** 有明确查询时，bandit 只做同档候选之间的重排，不许盖过词法命中。 */
const QUERY_BANDIT_SCALE = 0.35;

/**
 * 统一实时排名：score = w_lex·词法 + w_sem·语义先验 + θ_item·c_t。
 * θ 维持对角高斯后验，推理时 Thompson Sampling；点击即一步 Plackett-Luce / Pairwise Logistic 更新。
 */
export class SearchRanker {
  private mu = new Map<string, number[]>();
  private prec = new Map<string, number[]>();
  private order: string[] = [];
  private opts: SearchOptions;

  constructor(opts: SearchOptions = {}) {
    this.opts = opts;
  }

  rank(query: string, items: DecisionOption[], ctx: ContextVector, rng?: Rng, neuralScorer?: NeuralSearchScorer): RankedItem[] {
    const wLex = this.opts.wLex ?? 1;
    const wSem = this.opts.wSem ?? 0.35;
    const wBandit = this.opts.wBandit ?? 0.6;
    const hasQuery = norm(query).length > 0;
    const c = unit(ctx.values);
    const wB = hasQuery ? wBandit * QUERY_BANDIT_SCALE : wBandit;
    const intents = hasQuery ? understandSentence(query, items) : null;
    const nnGate = neuralScorer ? neuralScorer.gate() : 0;
    const out: RankedItem[] = items.map((item) => {
      const lexical = hasQuery ? lexicalScore(query, item) : 0;
      const im = intents?.get(item.id);
      const intent = im?.score ?? 0;
      const prior = clamp01(item.prior ?? 0.5);
      const bandit = rng ? dot(this.sample(item.id, ctx, rng), c) : 0;
      const wNn = hasQuery ? 0.55 : 0.7;
      const neural =
        neuralScorer && nnGate > 0
          ? nnGate * neuralScorer.score(encodeSearchPair(query, item, ctx, Math.max(lexical, intent)))
          : 0;
      const match = Math.max(lexical, intent * 1.12);
      const synergy = lexical >= 0.35 && intent >= 0.45 ? 0.14 : 0;
      return {
        id: item.id,
        score: wLex * match + synergy + wSem * prior + wB * bandit + wNn * neural,
        lexical,
        intent,
        ...(im?.reason ? { intentReason: im.reason } : {}),
        prior,
        bandit,
        neural,
      };
    });
    out.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
    return out;
  }

  /** 用户点了第 j 项而跳过 1..j-1：同时更新线性 Bandit 与端侧神经网络（AdamW 成对反传 + 经验回放）。 */
  click(
    query: string,
    items: DecisionOption[],
    ctx: ContextVector,
    clickedId: string,
    rankedIds: string[],
    neuralScorer?: NeuralSearchScorer,
    rng?: Rng,
  ): void {
    const idx = rankedIds.indexOf(clickedId);
    const lr = this.opts.lr ?? 0.15;
    if (idx > 0) {
      for (let i = 0; i < idx; i++) this.pairwise(rankedIds[i]!, clickedId, ctx, lr);
    } else if (idx === 0 && rankedIds.length > 1) {
      /* 命中第 1 名（含模型联想置顶后被用户确认）时，温和拉大相对第 2 名的线性偏好 */
      this.pairwise(rankedIds[1]!, clickedId, ctx, lr * 0.5);
    }
    if (!neuralScorer || !rng || idx < 0) return;
    const byId = new Map(items.map((it) => [it.id, it]));
    const winner = byId.get(clickedId);
    if (!winner) return;
    const hasQuery = norm(query).length > 0;
    const wLex = hasQuery ? lexicalScore(query, winner) : 0;
    const xw = encodeSearchPair(query, winner, ctx, wLex);
    const loserIds = idx > 0 ? rankedIds.slice(0, Math.min(idx, 5)) : rankedIds.slice(1, 3);
    const pairs: Array<{ w: number[]; l: number[] }> = [];
    for (const lid of loserIds) {
      const loser = byId.get(lid);
      if (!loser || loser.id === winner.id) continue;
      const lLex = hasQuery ? lexicalScore(query, loser) : 0;
      pairs.push({ w: xw, l: encodeSearchPair(query, loser, ctx, lLex) });
    }
    if (pairs.length > 0) neuralScorer.observePairs(pairs, rng);
  }

  /** 展示结果较久后用户未点击即放弃：温和拉低靠前曝光项在当前上下文方向的线性偏置 */
  penalizeAbandoned(shownIds: readonly string[], ctx: ContextVector, strength = 0.045): void {
    const c = unit(ctx.values);
    const seen = new Set<string>();
    for (const id of shownIds.slice(0, 3)) {
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const mu = this.vec(this.mu, id, ctx.dim, 0);
      const prec = this.vec(this.prec, id, ctx.dim, PRIOR_PREC);
      for (let d = 0; d < ctx.dim; d++) {
        const x = c[d]!;
        mu[d] = Math.max(-4, mu[d]! - strength * x);
        prec[d] = Math.min(PREC_MAX, prec[d]! + 0.1 * x * x);
      }
    }
  }

  private vec(map: Map<string, number[]>, id: string, dim: number, init: number): number[] {
    let v = map.get(id);
    if (!v) {
      v = new Array<number>(dim).fill(init);
      map.set(id, v);
      this.order.push(id);
      const max = this.opts.maxItems ?? 512;
      while (this.order.length > max) {
        const drop = this.order.shift()!;
        this.mu.delete(drop);
        this.prec.delete(drop);
      }
    } else if (v.length !== dim) {
      while (v.length < dim) v.push(init);
      v.length = dim;
    }
    return v;
  }

  private sample(id: string, ctx: ContextVector, rng: Rng): number[] {
    const mu = this.vec(this.mu, id, ctx.dim, 0);
    const prec = this.vec(this.prec, id, ctx.dim, PRIOR_PREC);
    const out = new Array<number>(ctx.dim);
    for (let d = 0; d < ctx.dim; d++) out[d] = mu[d]! + rng.gaussian() / Math.sqrt(Math.max(1e-6, prec[d]!));
    return out;
  }

  private pairwise(loserId: string, winnerId: string, ctx: ContextVector, lr: number): void {
    const mL = this.vec(this.mu, loserId, ctx.dim, 0);
    const mW = this.vec(this.mu, winnerId, ctx.dim, 0);
    const pL = this.vec(this.prec, loserId, ctx.dim, PRIOR_PREC);
    const pW = this.vec(this.prec, winnerId, ctx.dim, PRIOR_PREC);
    const c = unit(ctx.values);
    const sL = dot(mL, c);
    const sW = dot(mW, c);
    const p = 1 / (1 + Math.exp(-(sW - sL)));
    const g = (1 - p) * lr;
    for (let d = 0; d < ctx.dim; d++) {
      const x = c[d]!;
      mW[d] = mW[d]! + g * x;
      mL[d] = mL[d]! - g * x;
      pW[d] = Math.min(PREC_MAX, pW[d]! + 0.5 * x * x);
      pL[d] = Math.min(PREC_MAX, pL[d]! + 0.5 * x * x);
    }
  }

  toJSON(): SearchState {
    return { mu: Object.fromEntries(this.mu), prec: Object.fromEntries(this.prec), order: [...this.order] };
  }

  load(state: SearchState | undefined): void {
    this.mu = new Map(Object.entries(state?.mu ?? {}));
    this.prec = new Map(Object.entries(state?.prec ?? {}));
    this.order = [...(state?.order ?? [])];
  }

  reset(): void {
    this.mu.clear();
    this.prec.clear();
    this.order = [];
  }
}
