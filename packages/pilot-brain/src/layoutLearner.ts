import type { AtomManifest, ContextVector, ExploreMode, LayoutGenome, Rect, Viewport } from "./types.ts";
import type { Rng } from "./rng.ts";
import {
  cloneGenome,
  ensureCoverage,
  layoutDistance,
  layoutFeatures,
  legalizeBsp,
  mutateGenome,
  randomGenome,
  type LayoutSnapshot,
} from "./bsp.ts";
import type { LayoutBucketState, LayoutState } from "./state.ts";
import { encodeLayoutCandidate, type NeuralLayoutScorer } from "./neural.ts";

export interface LayoutProposal {
  bucket: string;
  genome: LayoutGenome;
  rects: Record<string, Rect>;
  contentHeight: number;
  violations: string[];
  beta: number;
  lambda: number;
  visits: number;
  candidates: number;
  score: number;
}

export interface LayoutLearnerOptions {
  gap?: number;
  pad?: number;
  candidates?: number;
  eliteSize?: number;
  noise?: number;
}

const NOISE = 0.25;
const PREC_MAX = 60;
const PRIOR_PREC = 1;

/**
 * 退火调度（按同 (entity.kind, stateBucket) 访问次数 N）：
 * N ≤ 5 野生探索；5 < N ≤ 20 成形收敛；N > 20 私有定型。
 * urgent（DDL < 6h）强制 β = 0；「彻底疯狂」锁定 β = 1.6, λ = 0。
 */
export function anneal(visits: number, mode: ExploreMode, urgent: boolean): { beta: number; lambda: number } {
  let beta: number;
  let lambda: number;
  if (visits <= 5) {
    beta = 1.2;
    lambda = 0.05;
  } else if (visits <= 20) {
    beta = 1.2 / Math.sqrt(visits);
    lambda = 0.05 + (0.45 - 0.05) * ((visits - 5) / 15);
  } else {
    beta = 0.08;
    lambda = 0.7;
  }
  if (mode === "calm") {
    beta = Math.min(beta, 0.1);
    lambda = Math.max(lambda, 0.75);
  } else if (mode === "crazy") {
    beta = 1.6;
    lambda = 0;
  }
  if (urgent) beta = 0;
  return { beta, lambda };
}

/**
 * 布局演化：采样 M 个合法 BSP 候选 → 特征 φ → LinTS + 稳定性惩罚选最优。
 * 每次点击/交互的隐式 reward 立即原地更新后验。
 */
export class LayoutLearner {
  private buckets = new Map<string, LayoutBucketState>();
  private opts: LayoutLearnerOptions;

  constructor(opts: LayoutLearnerOptions = {}) {
    this.opts = opts;
  }

  bucketKey(manifest: AtomManifest, ctx: ContextVector): string {
    return `${manifest.entity.kind}:${manifest.stateBucket}:${ctx.viewport}`;
  }

  private bucket(key: string): LayoutBucketState {
    let b = this.buckets.get(key);
    if (!b) {
      b = { mu: [], prec: [], visits: 0, elite: [], last: null };
      this.buckets.set(key, b);
    }
    return b;
  }

  private fit(b: LayoutBucketState, dim: number): void {
    while (b.mu.length < dim) {
      b.mu.push(0);
      b.prec.push(PRIOR_PREC);
    }
    if (b.mu.length > dim) {
      b.mu.length = dim;
      b.prec.length = dim;
    }
  }

  private snapshot(genome: LayoutGenome, manifest: AtomManifest, viewport: Viewport): LayoutSnapshot {
    const lay = legalizeBsp(genome, manifest.atoms, viewport, { gap: this.opts.gap, pad: this.opts.pad });
    return { genome: lay.genome, rects: lay.rects, contentHeight: lay.contentHeight };
  }

  propose(
    manifest: AtomManifest,
    ctx: ContextVector,
    viewport: Viewport,
    rng: Rng,
    mode: ExploreMode = "balanced",
    neuralScorer?: NeuralLayoutScorer,
  ): LayoutProposal {
    const key = this.bucketKey(manifest, ctx);
    const b = this.bucket(key);
    const { beta, lambda } = anneal(b.visits, mode, !!manifest.urgent);
    const total = Math.max(2, this.opts.candidates ?? 64);
    const eliteCount = Math.floor(total / 2);
    const lastSnap = b.last ? this.snapshot(b.last, manifest, viewport) : null;

    const prepared: Array<{ lay: LayoutSnapshot; phi: number[] }> = [];
    for (let i = 0; i < total; i++) {
      let g: LayoutGenome;
      if (i < eliteCount) {
        const base = b.elite.length > 0 ? rng.pick(b.elite).genome : b.last;
        g = base ? mutateGenome(base, manifest.atoms, rng) : randomGenome(manifest.atoms, rng);
      } else {
        g = randomGenome(manifest.atoms, rng);
      }
      const covered = ensureCoverage(g, manifest.atoms, rng);
      const lay = legalizeBsp(covered, manifest.atoms, viewport, { gap: this.opts.gap, pad: this.opts.pad });
      const phi = layoutFeatures(manifest, lay.genome, lay.rects, lay.contentHeight, viewport);
      prepared.push({ lay, phi });
    }

    const dim = prepared[0]?.phi.length ?? 0;
    this.fit(b, dim);
    const theta = new Array<number>(dim);
    for (let d = 0; d < dim; d++) theta[d] = b.mu[d]! + rng.gaussian() / Math.sqrt(Math.max(1e-6, b.prec[d]!));

    const nnGate = neuralScorer ? neuralScorer.gate() : 0;
    let best: { lay: LayoutSnapshot; score: number } | null = null;
    for (const p of prepared) {
      let mean = 0;
      let bonus = 0;
      for (let d = 0; d < dim; d++) {
        const x = p.phi[d] ?? 0;
        mean += theta[d]! * x;
        bonus += (x * x) / Math.max(1e-6, b.prec[d]!);
      }
      const nnBonus =
        neuralScorer && nnGate > 0
          ? 0.45 * nnGate * neuralScorer.score(encodeLayoutCandidate(manifest, p.lay.genome, p.lay.rects, p.lay.contentHeight, viewport, ctx))
          : 0;
      const dist = lastSnap ? layoutDistance(p.lay, lastSnap, manifest.atoms, viewport) : 0;
      const score = mean + nnBonus + beta * Math.sqrt(bonus) - lambda * dist;
      if (!best || score > best.score) best = { lay: p.lay, score };
    }

    const chosen = best ?? { lay: this.snapshot(randomGenome(manifest.atoms, rng), manifest, viewport), score: 0 };
    const violations: string[] = [];
    const legal = legalizeBsp(chosen.lay.genome, manifest.atoms, viewport, { gap: this.opts.gap, pad: this.opts.pad });
    violations.push(...legal.violations);
    b.last = cloneGenome(legal.genome);
    b.visits += 1;
    return {
      bucket: key,
      genome: legal.genome,
      rects: legal.rects,
      contentHeight: legal.contentHeight,
      violations,
      beta,
      lambda,
      visits: b.visits,
      candidates: total,
      score: chosen.score,
    };
  }

  /** 隐式 reward 结算后更新对角贝叶斯线性回归后验与跨页共享神经网络（AdamW Huber 反传）。 */
  reward(
    manifest: AtomManifest,
    ctx: ContextVector,
    viewport: Viewport,
    genome: LayoutGenome,
    r: number,
    neuralScorer?: NeuralLayoutScorer,
    rng?: Rng,
  ): void {
    const b = this.bucket(this.bucketKey(manifest, ctx));
    const lay = legalizeBsp(genome, manifest.atoms, viewport, { gap: this.opts.gap, pad: this.opts.pad });
    const phi = layoutFeatures(manifest, lay.genome, lay.rects, lay.contentHeight, viewport);
    this.fit(b, phi.length);
    const noise = this.opts.noise ?? NOISE;
    for (let d = 0; d < phi.length; d++) {
      const x = phi[d]!;
      const pOld = b.prec[d]!;
      const pNew = Math.min(PREC_MAX, pOld + (x * x) / noise);
      b.mu[d] = (b.mu[d]! * pOld + (x * r) / noise) / pNew;
      b.prec[d] = pNew;
    }
    if (neuralScorer && rng) {
      const x = encodeLayoutCandidate(manifest, lay.genome, lay.rects, lay.contentHeight, viewport, ctx);
      neuralScorer.observeReward(x, r, rng);
    }
    if (r >= 0.2) {
      b.elite.push({ genome: cloneGenome(lay.genome), reward: r });
      b.elite.sort((x, y) => y.reward - x.reward);
      const size = this.opts.eliteSize ?? 8;
      if (b.elite.length > size) b.elite.length = size;
    }
  }

  toJSON(): LayoutState {
    return {
      buckets: Object.fromEntries(
        [...this.buckets.entries()].map(([k, v]) => [
          k,
          { mu: [...v.mu], prec: [...v.prec], visits: v.visits, elite: v.elite.map((e) => ({ genome: cloneGenome(e.genome), reward: e.reward })), last: v.last ? cloneGenome(v.last) : null },
        ]),
      ),
    };
  }

  load(state: LayoutState | undefined): void {
    this.buckets = new Map(
      Object.entries(state?.buckets ?? {}).map(([k, v]) => [
        k,
        { mu: [...v.mu], prec: [...v.prec], visits: v.visits, elite: v.elite.map((e) => ({ genome: cloneGenome(e.genome), reward: e.reward })), last: v.last ? cloneGenome(v.last) : null },
      ]),
    );
  }

  reset(): void {
    this.buckets.clear();
  }
}
