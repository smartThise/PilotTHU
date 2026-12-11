import type {
  AtomManifest,
  AtomSpec,
  AtomVariant,
  BspNode,
  BspSplit,
  LayoutGenome,
  LegalizedLayout,
  Rect,
  Viewport,
} from "./types.ts";
import type { Rng } from "./rng.ts";

export const MIN_RATIO = 0.22;
export const MAX_RATIO = 0.78;
/** 折叠胶囊的尺寸：essential 原子折起来也必须看得见、点得到（触控热区 ≥ 44px）。 */
export const FOLD_PILL_W = 168;
export const FOLD_PILL_H = 44;
/** 窄屏阈值：低于它最多两列并排（V 嵌套深度 ≤ 1）。 */
export const NARROW_WIDTH = 540;

const EPS = 0.5;

export interface LegalizeOptions {
  gap?: number;
  pad?: number;
}

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);

/* ───────────────────────── 树的构造与变异 ───────────────────────── */

export function cloneNode(n: BspNode): BspNode {
  return n.kind === "leaf"
    ? { kind: "leaf", slot: n.slot }
    : { kind: "split", dir: n.dir, ratio: n.ratio, a: cloneNode(n.a), b: cloneNode(n.b) };
}

export function cloneGenome(g: LayoutGenome): LayoutGenome {
  return { tree: cloneNode(g.tree), perm: [...g.perm], fold: { ...g.fold }, variant: { ...g.variant } };
}

export function leafCount(n: BspNode): number {
  return n.kind === "leaf" ? 1 : leafCount(n.a) + leafCount(n.b);
}

export function collectSlots(n: BspNode, out: number[] = []): number[] {
  if (n.kind === "leaf") out.push(n.slot);
  else {
    collectSlots(n.a, out);
    collectSlots(n.b, out);
  }
  return out;
}

function collectSplits(n: BspNode, out: BspSplit[] = []): BspSplit[] {
  if (n.kind === "split") {
    out.push(n);
    collectSplits(n.a, out);
    collectSplits(n.b, out);
  }
  return out;
}

function renumber(n: BspNode, counter: { i: number }): BspNode {
  if (n.kind === "leaf") return { kind: "leaf", slot: counter.i++ };
  return { kind: "split", dir: n.dir, ratio: n.ratio, a: renumber(n.a, counter), b: renumber(n.b, counter) };
}

/** k 个叶子的随机满二叉树（叶子按中序编号 0..k-1）。 */
export function randomTree(k: number, rng: Rng): BspNode {
  if (k <= 1) return { kind: "leaf", slot: 0 };
  const left = 1 + rng.int(k - 1);
  const node: BspSplit = {
    kind: "split",
    dir: rng.chance(0.5) ? "V" : "H",
    ratio: MIN_RATIO + rng.next() * (MAX_RATIO - MIN_RATIO),
    a: randomTree(left, rng),
    b: randomTree(k - left, rng),
  };
  return renumber(node, { i: 0 });
}

function pickVariant(spec: AtomSpec, rng: Rng, p: number): AtomVariant {
  const allowed: AtomVariant[] = spec.variants && spec.variants.length > 0 ? spec.variants : ["standard"];
  if (allowed.length === 1) return allowed[0]!;
  if (rng.chance(p)) return rng.pick(allowed);
  return allowed.includes("standard") ? "standard" : allowed[0]!;
}

/** 全新随机基因组：π 自由映射，无任何预设槽位。 */
export function randomGenome(
  specs: AtomSpec[],
  rng: Rng,
  opts: { foldProb?: number; variantProb?: number } = {},
): LayoutGenome {
  const ids = specs.map((s) => s.id);
  const perm = rng.shuffle([...ids]);
  const fold: Record<string, boolean> = {};
  const variant: Record<string, AtomVariant> = {};
  for (const s of specs) {
    fold[s.id] = !s.essential && rng.chance(opts.foldProb ?? 0.18);
    variant[s.id] = pickVariant(s, rng, opts.variantProb ?? 0.35);
  }
  return { tree: randomTree(ids.length, rng), perm, fold, variant };
}

/** 局部变异：交换两叶子 / 翻转一次 H↔V / 扰动 r ± 0.15 / 翻一个非核心 fold / 换密度变体。 */
export function mutateGenome(g: LayoutGenome, specs: AtomSpec[], rng: Rng): LayoutGenome {
  const next = cloneGenome(g);
  const specMap = new Map(specs.map((s) => [s.id, s]));
  const op = rng.pick(["swap", "flip", "ratio", "fold", "variant"] as const);
  if (op === "swap" && next.perm.length > 1) {
    const i = rng.int(next.perm.length);
    let j = rng.int(next.perm.length - 1);
    if (j >= i) j += 1;
    const tmp = next.perm[i]!;
    next.perm[i] = next.perm[j]!;
    next.perm[j] = tmp;
  } else if (op === "flip") {
    const splits = collectSplits(next.tree);
    if (splits.length > 0) {
      const s = rng.pick(splits);
      s.dir = s.dir === "V" ? "H" : "V";
    }
  } else if (op === "ratio") {
    const splits = collectSplits(next.tree);
    if (splits.length > 0) {
      const s = rng.pick(splits);
      s.ratio = clamp(s.ratio + (rng.chance(0.5) ? 0.15 : -0.15), MIN_RATIO, MAX_RATIO);
    }
  } else if (op === "fold") {
    const ids = next.perm.filter((id) => {
      const s = specMap.get(id);
      return !!s && !s.essential;
    });
    if (ids.length > 0) {
      const id = rng.pick(ids);
      next.fold[id] = !next.fold[id];
    }
  } else {
    const ids = next.perm.filter((id) => {
      const s = specMap.get(id);
      return !!s && (!s.variants || s.variants.length > 1);
    });
    if (ids.length > 0) {
      const id = rng.pick(ids);
      next.variant[id] = pickVariant(specMap.get(id)!, rng, 1);
    }
  }
  return next;
}

function insertLeaf(n: BspNode, leaf: BspNode, rng: Rng): BspNode {
  if (n.kind === "leaf") {
    const dir = rng.chance(0.5) ? "V" : "H";
    return rng.chance(0.5)
      ? { kind: "split", dir, ratio: 0.5, a: n, b: leaf }
      : { kind: "split", dir, ratio: 0.5, a: leaf, b: n };
  }
  return rng.chance(0.5)
    ? { ...n, a: insertLeaf(n.a, leaf, rng) }
    : { ...n, b: insertLeaf(n.b, leaf, rng) };
}

/** 补齐缺失原子；基因组本身损坏（重复/未知 id）时直接重新随机。 */
export function ensureCoverage(g: LayoutGenome, specs: AtomSpec[], rng: Rng): LayoutGenome {
  const ids = specs.map((s) => s.id);
  const seen = new Set(g.perm);
  if (g.perm.length !== seen.size || g.perm.some((id) => !ids.includes(id))) return randomGenome(specs, rng);
  const missing = specs.filter((s) => !seen.has(s.id));
  if (missing.length === 0) return g;
  let next = cloneGenome(g);
  for (const spec of missing) {
    const slot = next.perm.length;
    next.perm.push(spec.id);
    next.fold[spec.id] = false;
    next.variant[spec.id] = pickVariant(spec, rng, 0);
    next.tree = insertLeaf(next.tree, { kind: "leaf", slot }, rng);
  }
  return next;
}

/* ───────────────────────── 硬合法化器 ───────────────────────── */

interface SizedNode {
  node: BspNode;
  reqW: number;
  reqH: number;
  left?: SizedNode;
  right?: SizedNode;
}

interface LegalizeCtx {
  genome: LayoutGenome;
  specMap: Map<string, AtomSpec>;
  gap: number;
  maxVDepth: number;
  violations: string[];
  rects: Record<string, Rect>;
}

function sizeTree(node: BspNode, ctx: LegalizeCtx, availW: number, vDepth: number): SizedNode {
  if (node.kind === "leaf") {
    const atomId = ctx.genome.perm[node.slot];
    const spec = atomId ? ctx.specMap.get(atomId) : undefined;
    const folded = atomId ? !!ctx.genome.fold[atomId] : false;
    const rawW = spec ? (folded ? Math.min(FOLD_PILL_W, spec.minW) : spec.minW) : 120;
    const rawH = spec ? (folded ? FOLD_PILL_H : spec.minH) : 48;
    let reqW = rawW;
    if (rawW > availW + EPS) {
      ctx.violations.push(`${atomId ?? "?"} 最小宽 ${rawW}px 超出可用宽 ${Math.round(availW)}px`);
      reqW = Math.max(1, availW);
    }
    return { node, reqW, reqH: Math.max(1, rawH) };
  }
  const childDepth = node.dir === "V" ? vDepth + 1 : vDepth;
  const left = sizeTree(node.a, ctx, availW, childDepth);
  const right = sizeTree(node.b, ctx, availW, childDepth);
  let dir = node.dir;
  if (dir === "V" && (vDepth >= ctx.maxVDepth || left.reqW + ctx.gap + right.reqW > availW + EPS)) dir = "H";
  const ratio = clamp(node.ratio, MIN_RATIO, MAX_RATIO);
  const out: BspNode = { kind: "split", dir, ratio, a: left.node, b: right.node };
  if (dir === "V") {
    return { node: out, reqW: left.reqW + ctx.gap + right.reqW, reqH: Math.max(left.reqH, right.reqH), left, right };
  }
  return { node: out, reqW: Math.max(left.reqW, right.reqW), reqH: left.reqH + ctx.gap + right.reqH, left, right };
}

function assign(
  sized: SizedNode,
  rect: Rect,
  ctx: LegalizeCtx,
  vDepth: number,
  rebuilt = false,
): { usedH: number; node: BspNode } {
  if (!rebuilt && sized.reqW > rect.w + EPS) {
    return assign(sizeTree(sized.node, ctx, rect.w, vDepth), rect, ctx, vDepth, true);
  }
  const node = sized.node;
  if (node.kind === "leaf") {
    const atomId = ctx.genome.perm[node.slot] ?? `slot:${node.slot}`;
    const folded = !!ctx.genome.fold[atomId];
    /* 折叠原子只占胶囊尺寸：富余空间留给兄弟原子，不许把胶囊拉成空框 */
    const w = folded ? Math.min(rect.w, sized.reqW) : rect.w;
    const h = folded ? Math.min(rect.h, sized.reqH) : Math.max(rect.h, sized.reqH);
    ctx.rects[atomId] = { x: rect.x, y: rect.y, w, h };
    return { usedH: h, node };
  }
  const L = sized.left!;
  const R = sized.right!;
  if (node.dir === "V") {
    const free = Math.max(0, rect.w - ctx.gap - L.reqW - R.reqW);
    const aW = L.reqW + free * node.ratio;
    const bW = Math.max(R.reqW, rect.w - ctx.gap - aW);
    const ra = assign(L, { x: rect.x, y: rect.y, w: aW, h: rect.h }, ctx, vDepth + 1);
    const rb = assign(R, { x: rect.x + aW + ctx.gap, y: rect.y, w: bW, h: rect.h }, ctx, vDepth + 1);
    return { usedH: Math.max(ra.usedH, rb.usedH), node: { kind: "split", dir: "V", ratio: node.ratio, a: ra.node, b: rb.node } };
  }
  const avail = rect.h - ctx.gap;
  const extra = Math.max(0, avail - L.reqH - R.reqH);
  const aH = L.reqH + extra * node.ratio;
  const ra = assign(L, { x: rect.x, y: rect.y, w: rect.w, h: aH }, ctx, vDepth);
  const bTarget = Math.max(R.reqH, avail - ra.usedH);
  const rb = assign(R, { x: rect.x, y: rect.y + ra.usedH + ctx.gap, w: rect.w, h: bTarget }, ctx, vDepth);
  return { usedH: ra.usedH + ctx.gap + rb.usedH, node: { kind: "split", dir: "H", ratio: node.ratio, a: ra.node, b: rb.node } };
}

/**
 * 硬合法化：把任意基因组变成「零重叠、零横向越界、满足最小可读尺寸」的矩形分配。
 * 纵轴超出视口时自然向下延展（contentHeight > viewport.height），横轴绝不溢出。
 */
export function legalizeBsp(
  genome: LayoutGenome,
  specs: AtomSpec[],
  viewport: Viewport,
  opts: LegalizeOptions = {},
): LegalizedLayout {
  const gap = opts.gap ?? 14;
  const pad = opts.pad ?? 16;
  const innerW = Math.max(1, viewport.width - pad * 2);
  const innerH = Math.max(1, viewport.height - pad * 2);
  const maxVDepth = viewport.width < NARROW_WIDTH ? 1 : Number.POSITIVE_INFINITY;
  const specMap = new Map(specs.map((s) => [s.id, s]));
  const violations: string[] = [];
  if (new Set(genome.perm).size !== genome.perm.length) violations.push("基因组 perm 含重复原子");
  const ctx: LegalizeCtx = { genome, specMap, gap, maxVDepth, violations, rects: {} };
  const sized = sizeTree(genome.tree, ctx, innerW, 0);
  const out = assign(sized, { x: pad, y: pad, w: innerW, h: Math.max(innerH, sized.reqH) }, ctx, 0);
  return {
    genome: { tree: out.node, perm: [...genome.perm], fold: { ...genome.fold }, variant: { ...genome.variant } },
    rects: ctx.rects,
    contentHeight: out.usedH + pad * 2,
    violations,
  };
}

/** 几何不变量自检（单测与运行时诊断共用）。返回问题列表，空数组 = 全部满足。 */
export function checkInvariants(
  layout: LegalizedLayout,
  specs: AtomSpec[],
  viewport: Viewport,
  opts: LegalizeOptions = {},
): string[] {
  const pad = opts.pad ?? 16;
  const innerW = Math.max(1, viewport.width - pad * 2);
  const problems: string[] = [];
  const specMap = new Map(specs.map((s) => [s.id, s]));
  const placed: Array<{ id: string; r: Rect }> = [];
  for (const s of specs) {
    const r = layout.rects[s.id];
    if (!r) {
      problems.push(`原子 ${s.id} 丢失`);
      continue;
    }
    placed.push({ id: s.id, r });
    if (r.x < -EPS || r.x + r.w > viewport.width + EPS) problems.push(`${s.id} 横向越界`);
    if (r.y < -EPS) problems.push(`${s.id} 纵向起点为负`);
    const folded = !!layout.genome.fold[s.id];
    const minW = folded ? Math.min(FOLD_PILL_W, s.minW) : Math.min(s.minW, innerW);
    const minH = folded ? FOLD_PILL_H : s.minH;
    if (r.w < minW - EPS) problems.push(`${s.id} 宽 ${r.w} < 最小宽 ${minW}`);
    if (r.h < minH - EPS) problems.push(`${s.id} 高 ${r.h} < 最小高 ${minH}`);
  }
  for (let i = 0; i < placed.length; i++) {
    for (let j = i + 1; j < placed.length; j++) {
      const a = placed[i]!.r;
      const b = placed[j]!.r;
      const ox = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
      const oy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
      if (ox > EPS && oy > EPS) problems.push(`${placed[i]!.id} 与 ${placed[j]!.id} 重叠`);
    }
  }
  for (const id of Object.keys(layout.rects)) if (!specMap.has(id)) problems.push(`出现清单外原子 ${id}`);
  return problems;
}

/* ───────────────────────── 距离与特征 ───────────────────────── */

export interface LayoutSnapshot {
  genome: LayoutGenome;
  rects: Record<string, Rect>;
  contentHeight: number;
}

/** 稳定性正则用的布局距离 d_layout（归一化中心 + 面积 + 折叠/变体差异）。 */
export function layoutDistance(a: LayoutSnapshot, b: LayoutSnapshot, specs: AtomSpec[], viewport: Viewport): number {
  const W = Math.max(1, viewport.width);
  let sum = 0;
  let n = 0;
  for (const s of specs) {
    const ra = a.rects[s.id];
    const rb = b.rects[s.id];
    if (!ra || !rb) continue;
    const ha = Math.max(1, a.contentHeight);
    const hb = Math.max(1, b.contentHeight);
    const cax = (ra.x + ra.w / 2) / W;
    const cbx = (rb.x + rb.w / 2) / W;
    const cay = (ra.y + ra.h / 2) / ha;
    const cby = (rb.y + rb.h / 2) / hb;
    const aa = (ra.w * ra.h) / (W * ha);
    const ab = (rb.w * rb.h) / (W * hb);
    sum += Math.abs(cax - cbx) + Math.abs(cay - cby) + 0.5 * Math.abs(aa - ab);
    if (!!a.genome.fold[s.id] !== !!b.genome.fold[s.id]) sum += 0.3;
    if (a.genome.variant[s.id] !== b.genome.variant[s.id]) sum += 0.15;
    n += 1;
  }
  return n > 0 ? sum / n : 0;
}

/** 布局特征 φ(g, c)：每个原子的归一化中心/面积/首屏/折叠 + 成对邻接 + 两个全局量。 */
export function layoutFeatures(
  manifest: AtomManifest,
  genome: LayoutGenome,
  rects: Record<string, Rect>,
  contentHeight: number,
  viewport: Viewport,
): number[] {
  const W = Math.max(1, viewport.width);
  const H = Math.max(1, Math.max(contentHeight, viewport.height));
  const phi: number[] = [];
  for (const s of manifest.atoms) {
    const r = rects[s.id];
    if (!r) {
      phi.push(0, 0, 0, 0, 0);
      continue;
    }
    phi.push(
      (r.x + r.w / 2) / W,
      (r.y + r.h / 2) / H,
      (r.w * r.h) / (W * H),
      r.y + r.h / 2 <= viewport.height ? 1 : 0,
      genome.fold[s.id] ? 1 : 0,
    );
  }
  for (const [p, q] of manifest.pairs ?? []) {
    const rp = rects[p];
    const rq = rects[q];
    if (!rp || !rq) {
      phi.push(0);
      continue;
    }
    const dx = (rp.x + rp.w / 2 - (rq.x + rq.w / 2)) / W;
    const dy = (rp.y + rp.h / 2 - (rq.y + rq.h / 2)) / H;
    phi.push(1 - Math.min(1, Math.hypot(dx, dy)));
  }
  phi.push(Math.min(2, H / Math.max(1, viewport.height)) - 1);
  const wide = manifest.atoms.filter((s) => {
    const r = rects[s.id];
    return !!r && r.w / W > 0.6;
  }).length;
  phi.push(manifest.atoms.length > 0 ? wide / manifest.atoms.length : 0);
  return phi;
}
