import type { Rng } from "./rng.ts";
import type { AtomManifest, ContextVector, DecisionOption, LayoutGenome, Rect, Viewport } from "./types.ts";
import { layoutFeatures } from "./bsp.ts";

/**
 * 端侧轻量多层神经网络（纯 TypeScript, 零依赖, 浏览器 / Node 即时运行）。
 * 结构：RMSNorm(in) -> Linear(in, h1) -> SiLU -> Linear(h1, h2) -> SiLU -> Linear(h2, 1)。
 * 训练：解析反向传播 + 梯度范数裁剪 + AdamW + 环形经验回放缓冲，权重完整序列化进 IndexedDB / .pilotdna。
 */

export interface MlpState {
  dIn: number;
  h1: number;
  h2: number;
  gamma: number[];
  w1: number[];
  b1: number[];
  w2: number[];
  b2: number[];
  w3: number[];
  b3: number[];
  m: number[];
  v: number[];
  step: number;
  emaLoss: number | null;
}

export interface NeuralSearchState {
  net: MlpState;
  replay: Array<{ w: number[]; l: number[] }>;
}

export interface NeuralLayoutState {
  net: MlpState;
  replay: Array<{ x: number[]; r: number }>;
}

export interface NeuralState {
  search: NeuralSearchState;
  layout: NeuralLayoutState;
}

export interface NeuralStats {
  searchParams: number;
  layoutParams: number;
  totalParams: number;
  searchSteps: number;
  layoutSteps: number;
  searchLoss: number | null;
  layoutLoss: number | null;
  searchReplay: number;
  layoutReplay: number;
  searchGate: number;
  layoutGate: number;
}

const RMS_EPS = 1e-5;
const ADAM_B1 = 0.9;
const ADAM_B2 = 0.999;
const ADAM_EPS = 1e-8;
const GRAD_CLIP = 1.0;

function sigmoid(z: number): number {
  if (z >= 0) {
    const e = Math.exp(-z);
    return 1 / (1 + e);
  }
  const e = Math.exp(z);
  return e / (1 + e);
}

function silu(z: number): { y: number; dy: number } {
  const s = sigmoid(z);
  return { y: z * s, dy: s * (1 + z * (1 - s)) };
}

interface ForwardCache {
  x: number[];
  invRms: number;
  xn: number[];
  xHat: number[];
  z1: number[];
  a1: number[];
  da1: number[];
  z2: number[];
  a2: number[];
  da2: number[];
  out: number;
}

export class MicroMlp {
  readonly dIn: number;
  readonly h1: number;
  readonly h2: number;
  readonly paramCount: number;
  gamma: number[];
  w1: number[];
  b1: number[];
  w2: number[];
  b2: number[];
  w3: number[];
  b3: number[];
  m: number[];
  v: number[];
  step = 0;
  emaLoss: number | null = null;

  constructor(dIn: number, h1: number, h2: number, rng: Rng) {
    this.dIn = dIn;
    this.h1 = h1;
    this.h2 = h2;
    this.gamma = new Array<number>(dIn).fill(1);
    const s1 = Math.sqrt(2 / (dIn + h1));
    const s2 = Math.sqrt(2 / (h1 + h2));
    const s3 = Math.sqrt(1 / (h2 + 1)) * 0.5;
    this.w1 = Array.from({ length: h1 * dIn }, () => rng.gaussian() * s1);
    this.b1 = new Array<number>(h1).fill(0);
    this.w2 = Array.from({ length: h2 * h1 }, () => rng.gaussian() * s2);
    this.b2 = new Array<number>(h2).fill(0);
    this.w3 = Array.from({ length: h2 }, () => rng.gaussian() * s3);
    this.b3 = [0];
    this.paramCount = dIn + h1 * dIn + h1 + h2 * h1 + h2 + h2 + 1;
    this.m = new Array<number>(this.paramCount).fill(0);
    this.v = new Array<number>(this.paramCount).fill(0);
  }

  private fitInput(raw: number[]): number[] {
    if (raw.length === this.dIn) return raw;
    const out = new Array<number>(this.dIn).fill(0);
    const n = Math.min(raw.length, this.dIn);
    for (let i = 0; i < n; i++) out[i] = raw[i] ?? 0;
    return out;
  }

  forwardWithCache(raw: number[]): ForwardCache {
    const x = this.fitInput(raw);
    const { dIn, h1, h2 } = this;
    let sq = 0;
    for (let i = 0; i < dIn; i++) sq += x[i]! * x[i]!;
    const invRms = 1 / Math.sqrt(sq / dIn + RMS_EPS);
    const xn = new Array<number>(dIn);
    const xHat = new Array<number>(dIn);
    for (let i = 0; i < dIn; i++) {
      const ni = x[i]! * invRms;
      xn[i] = ni;
      xHat[i] = ni * this.gamma[i]!;
    }
    const z1 = new Array<number>(h1);
    const a1 = new Array<number>(h1);
    const da1 = new Array<number>(h1);
    for (let j = 0; j < h1; j++) {
      let sum = this.b1[j]!;
      const row = j * dIn;
      for (let i = 0; i < dIn; i++) sum += this.w1[row + i]! * xHat[i]!;
      z1[j] = sum;
      const act = silu(sum);
      a1[j] = act.y;
      da1[j] = act.dy;
    }
    const z2 = new Array<number>(h2);
    const a2 = new Array<number>(h2);
    const da2 = new Array<number>(h2);
    for (let k = 0; k < h2; k++) {
      let sum = this.b2[k]!;
      const row = k * h1;
      for (let j = 0; j < h1; j++) sum += this.w2[row + j]! * a1[j]!;
      z2[k] = sum;
      const act = silu(sum);
      a2[k] = act.y;
      da2[k] = act.dy;
    }
    let out = this.b3[0]!;
    for (let k = 0; k < h2; k++) out += this.w3[k]! * a2[k]!;
    return { x, invRms, xn, xHat, z1, a1, da1, z2, a2, da2, out };
  }

  forward(raw: number[]): number {
    return this.forwardWithCache(raw).out;
  }

  zeroGrad(): number[] {
    return new Array<number>(this.paramCount).fill(0);
  }

  /** 将 dLoss/dOut 经解析反向传播累加到扁平梯度缓冲 g。 */
  backwardAccum(c: ForwardCache, dOut: number, g: number[]): void {
    const { dIn, h1, h2 } = this;
    const oGamma = 0;
    const oW1 = oGamma + dIn;
    const oB1 = oW1 + h1 * dIn;
    const oW2 = oB1 + h1;
    const oB2 = oW2 + h2 * h1;
    const oW3 = oB2 + h2;
    const oB3 = oW3 + h2;

    g[oB3] = g[oB3]! + dOut;
    const dZ2 = new Array<number>(h2);
    for (let k = 0; k < h2; k++) {
      g[oW3 + k] = g[oW3 + k]! + dOut * c.a2[k]!;
      dZ2[k] = dOut * this.w3[k]! * c.da2[k]!;
    }
    const dA1 = new Array<number>(h1).fill(0);
    for (let k = 0; k < h2; k++) {
      const g2 = dZ2[k]!;
      g[oB2 + k] = g[oB2 + k]! + g2;
      const row = k * h1;
      for (let j = 0; j < h1; j++) {
        g[oW2 + row + j] = g[oW2 + row + j]! + g2 * c.a1[j]!;
        dA1[j] = dA1[j]! + g2 * this.w2[row + j]!;
      }
    }
    const dXHat = new Array<number>(dIn).fill(0);
    for (let j = 0; j < h1; j++) {
      const g1 = dA1[j]! * c.da1[j]!;
      g[oB1 + j] = g[oB1 + j]! + g1;
      const row = j * dIn;
      for (let i = 0; i < dIn; i++) {
        g[oW1 + row + i] = g[oW1 + row + i]! + g1 * c.xHat[i]!;
        dXHat[i] = dXHat[i]! + g1 * this.w1[row + i]!;
      }
    }
    for (let i = 0; i < dIn; i++) {
      g[oGamma + i] = g[oGamma + i]! + dXHat[i]! * c.xn[i]!;
    }
  }

  /** 按全局梯度范数裁剪并执行一步 AdamW 参数更新（仅权重矩阵施加 weight decay）。 */
  stepAdamW(g: number[], lr = 0.008, weightDecay = 0.001, loss?: number): void {
    let normSq = 0;
    for (let i = 0; i < g.length; i++) normSq += g[i]! * g[i]!;
    if (!Number.isFinite(normSq)) return;
    const norm = Math.sqrt(normSq);
    const scale = norm > GRAD_CLIP ? GRAD_CLIP / norm : 1;

    this.step += 1;
    const bc1 = 1 - Math.pow(ADAM_B1, this.step);
    const bc2 = 1 - Math.pow(ADAM_B2, this.step);
    let offset = 0;
    const apply = (arr: number[], decay: boolean) => {
      for (let i = 0; i < arr.length; i++, offset++) {
        const gi = g[offset]! * scale;
        const mi = ADAM_B1 * this.m[offset]! + (1 - ADAM_B1) * gi;
        const vi = ADAM_B2 * this.v[offset]! + (1 - ADAM_B2) * gi * gi;
        this.m[offset] = mi;
        this.v[offset] = vi;
        const mHat = mi / bc1;
        const vHat = vi / bc2;
        const p = decay ? arr[i]! * (1 - lr * weightDecay) : arr[i]!;
        const next = p - (lr * mHat) / (Math.sqrt(vHat) + ADAM_EPS);
        arr[i] = Number.isFinite(next) ? Math.max(-12, Math.min(12, next)) : arr[i]!;
      }
    };
    apply(this.gamma, false);
    apply(this.w1, true);
    apply(this.b1, false);
    apply(this.w2, true);
    apply(this.b2, false);
    apply(this.w3, true);
    apply(this.b3, false);

    if (typeof loss === "number" && Number.isFinite(loss) && loss >= 0) {
      const clampedLoss = Math.min(50, loss);
      const prev = this.emaLoss !== null && Number.isFinite(this.emaLoss) && this.emaLoss <= 50 ? this.emaLoss : clampedLoss;
      this.emaLoss = this.emaLoss === null ? clampedLoss : prev * 0.85 + clampedLoss * 0.15;
    }
  }

  reset(rng: Rng): void {
    const fresh = new MicroMlp(this.dIn, this.h1, this.h2, rng);
    this.gamma = fresh.gamma;
    this.w1 = fresh.w1;
    this.b1 = fresh.b1;
    this.w2 = fresh.w2;
    this.b2 = fresh.b2;
    this.w3 = fresh.w3;
    this.b3 = fresh.b3;
    this.m = fresh.m;
    this.v = fresh.v;
    this.step = 0;
    this.emaLoss = null;
  }

  toJSON(): MlpState {
    const round = (xs: number[]) =>
      xs.map((x) => {
        const r = Math.round(x * 1e5) / 1e5;
        return r === 0 ? 0 : r;
      });
    return {
      dIn: this.dIn,
      h1: this.h1,
      h2: this.h2,
      gamma: round(this.gamma),
      w1: round(this.w1),
      b1: round(this.b1),
      w2: round(this.w2),
      b2: round(this.b2),
      w3: round(this.w3),
      b3: round(this.b3),
      m: round(this.m),
      v: round(this.v),
      step: this.step,
      emaLoss: this.emaLoss,
    };
  }

  load(s: MlpState | undefined): boolean {
    if (!s || s.dIn !== this.dIn || s.h1 !== this.h1 || s.h2 !== this.h2) return false;
    const validArr = (xs: unknown, len: number, maxAbs: number): xs is number[] =>
      Array.isArray(xs) && xs.length === len && xs.every((v) => typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= maxAbs);
    if (
      !validArr(s.gamma, this.gamma.length, 25) ||
      !validArr(s.w1, this.w1.length, 25) ||
      !validArr(s.b1, this.b1.length, 25) ||
      !validArr(s.w2, this.w2.length, 25) ||
      !validArr(s.b2, this.b2.length, 25) ||
      !validArr(s.w3, this.w3.length, 25) ||
      !validArr(s.b3, this.b3.length, 25) ||
      (s.emaLoss !== null && s.emaLoss !== undefined && (typeof s.emaLoss !== "number" || !Number.isFinite(s.emaLoss) || s.emaLoss < 0 || s.emaLoss > 50))
    ) {
      return false;
    }
    this.gamma = [...s.gamma];
    this.w1 = [...s.w1];
    this.b1 = [...s.b1];
    this.w2 = [...s.w2];
    this.b2 = [...s.b2];
    this.w3 = [...s.w3];
    this.b3 = [...s.b3];
    this.m = validArr(s.m, this.paramCount, 1e4) ? [...s.m] : new Array<number>(this.paramCount).fill(0);
    this.v = validArr(s.v, this.paramCount, 1e6) ? [...s.v] : new Array<number>(this.paramCount).fill(0);
    this.step = typeof s.step === "number" && Number.isFinite(s.step) && s.step >= 0 ? s.step : 0;
    this.emaLoss = typeof s.emaLoss === "number" && Number.isFinite(s.emaLoss) ? s.emaLoss : null;
    return true;
  }
}

/* ── 无词表有符号字符 N-gram 特征哈希（支持中英文混合子词） ── */

function fnv1a(s: string, seed = 2166136261): number {
  let h = seed >>> 0;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h;
}

const CLEAN_RE = /[\s\u3000,.;:!?()（）【】[\]"'“”‘’\-—_/\\，。、；：！？]+/g;

export function hashTextEmbed(text: string, dim = 32): number[] {
  const vec = new Array<number>(dim).fill(0);
  const norm = text.toLowerCase().replace(CLEAN_RE, " ").trim();
  if (!norm) return vec;
  const compact = norm.replace(/\s+/g, "");
  const add = (tok: string, weight: number) => {
    const h = fnv1a(tok);
    const idx = h % dim;
    const sign = (fnv1a(tok, 0x9e3779b9) & 1) === 0 ? 1 : -1;
    vec[idx] = vec[idx]! + sign * weight;
  };
  for (let i = 0; i < compact.length; i++) {
    const ch = compact[i]!;
    if (ch.charCodeAt(0) >= 0x4e00) add(ch, 0.7);
    if (i + 1 < compact.length) add(compact.slice(i, i + 2), 1.0);
    if (i + 2 < compact.length && compact.charCodeAt(i) < 128) add(compact.slice(i, i + 3), 0.9);
  }
  for (const word of norm.split(" ")) {
    if (word.length >= 2) add(`#${word}#`, 1.2);
  }
  let sq = 0;
  for (let i = 0; i < dim; i++) sq += vec[i]! * vec[i]!;
  if (sq > 1e-9) {
    const inv = 1 / Math.sqrt(sq);
    for (let i = 0; i < dim; i++) vec[i] = vec[i]! * inv;
  }
  return vec;
}

function dot(a: number[], b: number[]): number {
  let s = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) s += a[i]! * b[i]!;
  return s;
}

function hashProject(values: number[], outDim: number): number[] {
  const out = new Array<number>(outDim).fill(0);
  for (let i = 0; i < values.length; i++) {
    const v = values[i] ?? 0;
    if (v === 0) continue;
    const h = fnv1a(`f:${i}`);
    const idx = h % outDim;
    const sign = (fnv1a(`s:${i}`, 0x85ebca6b) & 1) === 0 ? 1 : -1;
    out[idx] = out[idx]! + sign * v;
  }
  return out;
}

/* ── 1. 神经搜索重排器（89 -> 32 -> 16 -> 1，BPR 成对逻辑损失反传） ── */

const CTX_SLOTS = 21;
const TEXT_DIM = 32;
export const SEARCH_NN_DIM = CTX_SLOTS + TEXT_DIM + TEXT_DIM + 4;
const MAX_SEARCH_REPLAY = 192;

export function encodeSearchPair(
  query: string,
  item: DecisionOption,
  ctx: ContextVector,
  lexical: number,
): number[] {
  const out = new Array<number>(SEARCH_NN_DIM).fill(0);
  const cn = Math.min(CTX_SLOTS, ctx.values.length);
  for (let i = 0; i < cn; i++) out[i] = ctx.values[i] ?? 0;
  const qv = hashTextEmbed(query, TEXT_DIM);
  const itemText = `${item.id} ${item.label} ${item.sublabel ?? ""} ${item.pinyin ?? ""} ${(item.keywords ?? []).join(" ")}`;
  const iv = hashTextEmbed(itemText, TEXT_DIM);
  for (let i = 0; i < TEXT_DIM; i++) {
    out[CTX_SLOTS + i] = qv[i]!;
    out[CTX_SLOTS + TEXT_DIM + i] = iv[i]!;
  }
  const base = CTX_SLOTS + TEXT_DIM * 2;
  out[base] = dot(qv, iv);
  out[base + 1] = lexical;
  out[base + 2] = Math.max(0, Math.min(1, item.prior ?? 0.5));
  out[base + 3] = query.trim().length > 0 ? 1 : 0;
  return out;
}

export class NeuralSearchScorer {
  readonly net: MicroMlp;
  private replay: Array<{ w: number[]; l: number[] }> = [];

  constructor(rng: Rng) {
    this.net = new MicroMlp(SEARCH_NN_DIM, 32, 16, rng);
  }

  /** 冷启动平滑门控：随真实反传步数从 0 渐变到 1，防止未训练随机权重扰乱首次排序 */
  gate(): number {
    return Math.min(1, this.net.step / 10);
  }

  score(x: number[]): number {
    return Math.tanh(this.net.forward(x)) * 1.4;
  }

  /** 收到用户点击后做 BPR pairwise logistic 反向传播 + 小批量经验回放 */
  observePairs(pairs: Array<{ w: number[]; l: number[] }>, rng: Rng, lr = 0.01): number | null {
    if (pairs.length === 0) return null;
    for (const p of pairs) {
      this.replay.push({ w: [...p.w], l: [...p.l] });
      if (this.replay.length > MAX_SEARCH_REPLAY) this.replay.shift();
    }
    const batch = [...pairs];
    const extra = Math.min(6, this.replay.length);
    for (let i = 0; i < extra; i++) batch.push(rng.pick(this.replay));

    const grad = this.net.zeroGrad();
    let totalLoss = 0;
    const invN = 1 / batch.length;
    for (const pair of batch) {
      const cw = this.net.forwardWithCache(pair.w);
      const cl = this.net.forwardWithCache(pair.l);
      const diff = cw.out - cl.out;
      const prob = sigmoid(diff);
      totalLoss += diff > 0 ? Math.log1p(Math.exp(-diff)) : -diff + Math.log1p(Math.exp(diff));
      const d = (prob - 1) * invN;
      this.net.backwardAccum(cw, d, grad);
      this.net.backwardAccum(cl, -d, grad);
    }
    const avgLoss = totalLoss * invN;
    this.net.stepAdamW(grad, lr, 0.001, avgLoss);
    return avgLoss;
  }

  replaySize(): number {
    return this.replay.length;
  }

  reset(rng: Rng): void {
    this.net.reset(rng);
    this.replay = [];
  }

  toJSON(): NeuralSearchState {
    return {
      net: this.net.toJSON(),
      replay: this.replay.slice(-96),
    };
  }

  load(s: NeuralSearchState | undefined): void {
    if (!s) return;
    if (this.net.load(s.net) && Array.isArray(s.replay)) {
      this.replay = s.replay
        .filter((p) => Array.isArray(p?.w) && Array.isArray(p?.l) && p.w.length === SEARCH_NN_DIM && p.l.length === SEARCH_NN_DIM)
        .slice(-MAX_SEARCH_REPLAY);
    }
  }
}

/* ── 2. 神经布局评分器（73 -> 32 -> 16 -> 1，跨实体共享表征 + Huber 损失反传） ── */

const LAYOUT_PROJ_DIM = 48;
export const LAYOUT_NN_DIM = LAYOUT_PROJ_DIM + CTX_SLOTS + 4;
const MAX_LAYOUT_REPLAY = 128;

export function encodeLayoutCandidate(
  manifest: AtomManifest,
  genome: LayoutGenome,
  rects: Record<string, Rect>,
  contentHeight: number,
  viewport: Viewport,
  ctx: ContextVector,
): number[] {
  const phi = layoutFeatures(manifest, genome, rects, contentHeight, viewport);
  const proj = hashProject(phi, LAYOUT_PROJ_DIM);
  const out = new Array<number>(LAYOUT_NN_DIM).fill(0);
  for (let i = 0; i < LAYOUT_PROJ_DIM; i++) out[i] = proj[i]!;
  const cn = Math.min(CTX_SLOTS, ctx.values.length);
  for (let i = 0; i < cn; i++) out[LAYOUT_PROJ_DIM + i] = ctx.values[i] ?? 0;
  const base = LAYOUT_PROJ_DIM + CTX_SLOTS;
  const total = Math.max(1, manifest.atoms.length);
  const folded = manifest.atoms.filter((a) => genome.fold[a.id]).length;
  out[base] = total / 12;
  out[base + 1] = folded / total;
  out[base + 2] = Math.min(2, contentHeight / Math.max(1, viewport.height)) - 1;
  out[base + 3] = manifest.urgent ? 1 : 0;
  return out;
}

function huberGrad(pred: number, target: number, delta = 0.5): { loss: number; dPred: number } {
  const err = pred - target;
  const abs = Math.abs(err);
  if (abs <= delta) return { loss: 0.5 * err * err, dPred: err };
  return { loss: delta * (abs - 0.5 * delta), dPred: err > 0 ? delta : -delta };
}

export class NeuralLayoutScorer {
  readonly net: MicroMlp;
  private replay: Array<{ x: number[]; r: number }> = [];

  constructor(rng: Rng) {
    this.net = new MicroMlp(LAYOUT_NN_DIM, 32, 16, rng);
  }

  gate(): number {
    return Math.min(1, this.net.step / 6);
  }

  score(x: number[]): number {
    return Math.tanh(this.net.forward(x));
  }

  observeReward(x: number[], reward: number, rng: Rng, lr = 0.008): number {
    this.replay.push({ x: [...x], r: reward });
    if (this.replay.length > MAX_LAYOUT_REPLAY) this.replay.shift();
    const batch = [{ x, r: reward }];
    const extra = Math.min(5, this.replay.length);
    for (let i = 0; i < extra; i++) batch.push(rng.pick(this.replay));

    const grad = this.net.zeroGrad();
    let totalLoss = 0;
    const invN = 1 / batch.length;
    for (const sample of batch) {
      const c = this.net.forwardWithCache(sample.x);
      const pred = Math.tanh(c.out);
      const { loss, dPred } = huberGrad(pred, sample.r);
      totalLoss += loss;
      const dOut = dPred * (1 - pred * pred) * invN;
      this.net.backwardAccum(c, dOut, grad);
    }
    const avgLoss = totalLoss * invN;
    this.net.stepAdamW(grad, lr, 0.001, avgLoss);
    return avgLoss;
  }

  replaySize(): number {
    return this.replay.length;
  }

  reset(rng: Rng): void {
    this.net.reset(rng);
    this.replay = [];
  }

  toJSON(): NeuralLayoutState {
    return {
      net: this.net.toJSON(),
      replay: this.replay.slice(-64),
    };
  }

  load(s: NeuralLayoutState | undefined): void {
    if (!s) return;
    if (this.net.load(s.net) && Array.isArray(s.replay)) {
      this.replay = s.replay
        .filter((p) => Array.isArray(p?.x) && p.x.length === LAYOUT_NN_DIM && typeof p.r === "number")
        .slice(-MAX_LAYOUT_REPLAY);
    }
  }
}
