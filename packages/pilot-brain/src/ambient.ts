import { Rng } from "./rng.ts";
import type { RankedItem } from "./search.ts";

/**
 * 起始页静止弹幕联合决策引擎（System 0 紧急度与时间节律 + 在线神经网络/Bandit + 本地 LLM 共同评分），
 * 并用中心安全禁区 + 严格 AABB 防重叠水平轨道排布成“悬停弹幕星图”。
 * 全部条目来自实时候选池，绝不写死固定展示列表，也不含课程简称特调。
 */

export type AmbientCategory =
  | "deadline"
  | "route"
  | "class"
  | "balance"
  | "washer"
  | "classroom"
  | "course"
  | "cloud"
  | "exam"
  | "notice"
  | "service";

export type AmbientReason = "紧急" | "模型" | "步骤" | "神经" | "习惯" | "此时";
export type AmbientTier = "near" | "mid" | "far";

export interface AmbientCandidate {
  id: string;
  /** 指向统一实体/能力空间的 ID，点击弹幕时同步回传给 brain.click 完成在线学习 */
  targetId: string;
  category: AmbientCategory;
  /** 静止弹幕主文案（单行简洁，不含中点符） */
  text: string;
  /** 悬停时补充显示的次级短语 */
  detail?: string;
  /** 结构化紧急度（0..1），由截止倒计时、余额水位、即将上课等客观状态算出 */
  urgency: number;
  prior?: number;
  keywords?: string[];
}

export interface AmbientItem extends AmbientCandidate {
  score: number;
  urgencyScore: number;
  neuralScore: number;
  habitScore: number;
  llmScore: number;
  reason: AmbientReason;
  tier: AmbientTier;
  urgentPulse: boolean;
}

export interface AmbientLayoutRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface PlacedAmbientItem extends AmbientItem {
  x: number;
  y: number;
  width: number;
  height: number;
  maxWidth: number;
  delayMs: number;
  lane: number;
}

export interface AmbientViewport {
  width: number;
  height: number;
  /** 真机状态提示条存在时稍微放宽中心上方禁区 */
  hasNote?: boolean;
}

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);

/** 作业 / 任务截止倒计时紧急度曲线（近期临截止最强，陈旧已过期自动衰减避免霸屏） */
export function computeDeadlineUrgency(hoursLeft: number, submitted: boolean): number {
  if (submitted) return 0.02;
  if (!Number.isFinite(hoursLeft)) return 0.28;
  if (hoursLeft < 0) {
    if (hoursLeft >= -48) return 0.78;
    if (hoursLeft >= -168) return 0.42;
    return 0.14;
  }
  if (hoursLeft <= 6) return 0.98;
  if (hoursLeft <= 24) return 0.86;
  if (hoursLeft <= 72) return 0.64;
  if (hoursLeft <= 168) return 0.38;
  return 0.18;
}

/** 校园卡余额水位紧急度曲线 */
export function computeBalanceUrgency(balance: number): number {
  if (!Number.isFinite(balance)) return 0.14;
  if (balance < 15) return 0.94;
  if (balance < 30) return 0.76;
  if (balance < 50) return 0.46;
  if (balance < 100) return 0.22;
  return 0.1;
}

/** 温和的昼夜校园节律偏置（0..0.28），不覆盖用户真实点击习得的偏好 */
export function computeTimeAffinity(category: AmbientCategory, hour: number): number {
  const h = ((hour % 24) + 24) % 24;
  if (h >= 7 && h < 11) {
    if (category === "class") return 0.26;
    if (category === "route") return 0.24;
    if (category === "classroom") return 0.14;
    if (category === "deadline") return 0.12;
  } else if ((h >= 11 && h < 13.5) || (h >= 17 && h < 19.5)) {
    if (category === "balance") return 0.26;
    if (category === "route") return 0.14;
    if (category === "classroom") return 0.12;
    if (category === "washer" && h >= 17) return 0.16;
  } else if (h >= 13.5 && h < 17) {
    if (category === "classroom") return 0.22;
    if (category === "class") return 0.18;
    if (category === "cloud") return 0.16;
    if (category === "deadline") return 0.14;
  } else {
    if (category === "deadline") return 0.22;
    if (category === "washer") return 0.26;
    if (category === "cloud") return 0.14;
    if (category === "classroom" && h < 22.5) return 0.14;
    if (category === "class") return 0.12;
    if (category === "route") return 0.1;
  }
  return 0.04;
}

export function pickAmbientReason(
  urgencyScore: number,
  llmScore: number,
  neuralScore: number,
  habitScore: number,
): AmbientReason {
  if (urgencyScore >= 0.72) return "紧急";
  const weighted: Array<{ reason: AmbientReason; val: number; floor: number }> = [
    { reason: "模型", val: llmScore * 0.46, floor: 0.06 },
    { reason: "神经", val: neuralScore * 0.42, floor: 0.07 },
    { reason: "习惯", val: habitScore * 0.34, floor: 0.14 },
    { reason: "紧急", val: urgencyScore * 0.32, floor: 0.18 },
  ];
  weighted.sort((a, b) => b.val - a.val);
  const top = weighted[0];
  return top && top.val >= top.floor ? top.reason : "此时";
}

export interface RankAmbientOptions {
  limit?: number;
  maxPerCategory?: number;
  /** 用户点击轻换一批时的可复现微扰种子（不影响高紧急度条目） */
  shuffleSeed?: number;
  /** 由 BehaviorLearner 提供的真实微行为亲和分（步骤链续接 + 专注停留 + 弹幕轻停） */
  behaviorScores?: ReadonlyMap<string, { score: number; fromStep: boolean }>;
}

/**
 * 融合四路信号生成起始页静止弹幕排序与景深分层：
 * - urgencyScore: 实时客观紧急度 + 昼夜校园节律
 * - llmScore: 本地/云端类 Jev 决策模型结合注入上下文给出的条件概率
 * - neuralScore: 端侧 6500 参数 MicroMlp 门控后的语义偏好分
 * - habitScore: 上下文线性 Bandit 与历史先验
 */
export function rankAmbientDanmaku(
  candidates: readonly AmbientCandidate[],
  rankedItems: readonly RankedItem[],
  llmScores: ReadonlyMap<string, number>,
  hour: number,
  opts: RankAmbientOptions = {},
): AmbientItem[] {
  if (candidates.length === 0) return [];
  const limit = Math.max(1, opts.limit ?? 16);
  const baseCap = Math.max(1, opts.maxPerCategory ?? 2);
  const seed = opts.shuffleSeed ?? 0;

  const byId = new Map<string, RankedItem>();
  for (const r of rankedItems) byId.set(r.id, r);

  const scored: AmbientItem[] = candidates.map((c) => {
    const r = byId.get(c.targetId);
    const urgencyScore = clamp01(c.urgency + computeTimeAffinity(c.category, hour) * 0.35);
    const neuralScore = clamp01(r?.neural ?? 0);
    const habitRaw = (r?.bandit ?? 0) * 0.72 + (r?.prior ?? c.prior ?? 0.3) * 0.55;
    const habitScore = clamp01(habitRaw);
    const llmScore = clamp01(Math.max(llmScores.get(c.id) ?? 0, llmScores.get(c.targetId) ?? 0));
    const beh = opts.behaviorScores?.get(c.targetId);
    const behScore = clamp01(beh?.score ?? 0);
    const jitter = seed > 0 && urgencyScore < 0.72 ? new Rng(`amb:${seed}:${c.id}`).next() * 0.16 : 0;
    const score = 0.42 * urgencyScore + 0.38 * llmScore + 0.34 * behScore + 0.3 * neuralScore + 0.22 * habitScore + jitter;
    const baseReason = pickAmbientReason(urgencyScore, llmScore, neuralScore, habitScore);
    const reason: AmbientReason =
      urgencyScore >= 0.72
        ? "紧急"
        : beh?.fromStep && behScore >= 0.22 && behScore >= llmScore
          ? "步骤"
          : behScore >= 0.26 && baseReason === "此时"
            ? "习惯"
            : baseReason;
    return {
      ...c,
      score,
      urgencyScore,
      neuralScore,
      habitScore: Math.max(habitScore, behScore),
      llmScore,
      reason,
      tier: "mid",
      urgentPulse: urgencyScore >= 0.74,
    };
  });

  scored.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));

  /* 第一轮按类别配额挑选，让截止、导航、课程、余额、洗衣机、空教室、云盘自然交错浮现 */
  const picked: AmbientItem[] = [];
  const counts = new Map<AmbientCategory, number>();
  const overflow: AmbientItem[] = [];
  for (const item of scored) {
    const cap = item.category === "deadline" || item.category === "class" ? Math.max(baseCap, 3) : baseCap;
    const used = counts.get(item.category) ?? 0;
    if (used < cap && picked.length < limit) {
      counts.set(item.category, used + 1);
      picked.push(item);
    } else {
      overflow.push(item);
    }
  }
  for (const item of overflow) {
    if (picked.length >= limit) break;
    picked.push(item);
  }

  let nearCount = 0;
  return picked.map((item, idx) => {
    let tier: AmbientTier;
    if ((idx < 4 || item.urgentPulse) && nearCount < 5) {
      tier = "near";
      nearCount++;
    } else if (idx < 10) {
      tier = "mid";
    } else {
      tier = "far";
    }
    return { ...item, tier };
  });
}

function estimateTextWidth(text: string, fontSize: number): number {
  let units = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    if (code >= 0x2e80 && code <= 0x9fff) units += 1.02;
    else if (code >= 0xff00 && code <= 0xffef) units += 1.0;
    else if (ch === " ") units += 0.34;
    else if (/[A-Z¥￥]/.test(ch)) units += 0.68;
    else if (/[0-9:]/.test(ch)) units += 0.58;
    else units += 0.56;
  }
  return Math.ceil(units * fontSize);
}

function intersects(a: AmbientLayoutRect, b: AmbientLayoutRect, padX: number, padY: number): boolean {
  return !(
    a.x + a.w + padX <= b.x ||
    b.x + b.w + padX <= a.x ||
    a.y + a.h + padY <= b.y ||
    b.y + b.h + padY <= a.y
  );
}

export interface LayoutAmbientOptions {
  seed?: number;
}

/**
 * 将已评分弹幕排布到无碰撞水平轨道上：
 * 1. 中央 Logo + SearchOrb 周围保留宽敞留白禁区；
 * 2. 右上角「设置」与底缘微弱状态说明同样避让；
 * 3. near 优先贴近中心留白外环，mid / far 向四周舒展，同时平衡左右视觉重心。
 */
export function layoutAmbientDanmaku(
  items: readonly AmbientItem[],
  viewport: AmbientViewport,
  opts: LayoutAmbientOptions = {},
): PlacedAmbientItem[] {
  const W = Math.floor(viewport.width);
  const H = Math.floor(viewport.height);
  if (items.length === 0 || W < 420 || H < 420) return [];

  const marginX = W >= 960 ? 34 : 18;
  const topY = 38;
  const bottomY = H - 62;
  const cx = W / 2;
  /* 匹配 .pilot-void 的 padding-bottom: 14vh 视觉锚点 */
  const cy = (H - H * 0.14) / 2;
  const safeHalfW = Math.min(296, Math.max(210, W * 0.255));
  const safeTop = cy - (viewport.hasNote ? 148 : 134);
  const safeBottom = cy + 128;

  const exclusions: AmbientLayoutRect[] = [
    { x: cx - safeHalfW, y: safeTop, w: safeHalfW * 2, h: safeBottom - safeTop },
    /* 右上角「设置」按钮 */
    { x: W - 122, y: 0, w: 122, h: 60 },
    /* 底缘微弱说明 */
    { x: cx - 220, y: H - 56, w: 440, h: 56 },
  ];

  const laneStep = H >= 720 ? 64 : 56;
  const lanes: number[] = [];
  for (let y = topY; y + 44 <= bottomY; y += laneStep) {
    lanes.push(Math.round(y));
  }
  if (lanes.length === 0) return [];

  const placed: PlacedAmbientItem[] = [];
  const boxes: AmbientLayoutRect[] = [];
  const laneUse = new Map<number, number>();
  let leftCount = 0;
  let rightCount = 0;
  const quadCounts = [0, 0, 0, 0];
  const seedTag = opts.seed ?? 0;

  for (let i = 0; i < items.length; i++) {
    const item = items[i]!;
    const fontSize = item.tier === "near" ? 16.5 : item.tier === "mid" ? 15 : 13.5;
    const height = item.tier === "near" ? 44 : item.tier === "mid" ? 38 : 34;
    const extraW = item.tier === "near" ? (item.urgentPulse ? 104 : 88) : item.tier === "mid" ? 38 : 28;
    const maxWidth = item.tier === "near" ? (W >= 1120 ? 368 : W >= 860 ? 296 : 230) : W >= 1120 ? 320 : W >= 860 ? 264 : 208;
    const width = Math.min(maxWidth, Math.max(112, estimateTextWidth(item.text, fontSize) + extraW));
    const rng = new Rng(`place:${seedTag}:${item.id}`);

    let best: { x: number; y: number; lane: number; cost: number } | null = null;
    const stepX = 22;

    for (let laneIdx = 0; laneIdx < lanes.length; laneIdx++) {
      const baseY = lanes[laneIdx]!;
      const offsetY = Math.round((rng.next() - 0.5) * 10);
      const y = Math.max(topY - 4, Math.min(bottomY - height, baseY + offsetY));
      const inWing = y + height > safeTop + 6 && y < safeBottom - 6;

      /* 计算该行合法的水平区间 */
      const spans: Array<[number, number]> = inWing
        ? [
            [marginX, cx - safeHalfW - 18],
            [cx + safeHalfW + 18, W - marginX],
          ]
        : [[marginX, W - marginX]];

      const usedInLane = laneUse.get(laneIdx) ?? 0;
      for (const [sLeft, sRight] of spans) {
        if (sRight - sLeft < width) continue;
        const startOffset = Math.floor(rng.next() * stepX);
        for (let x = sLeft + startOffset; x + width <= sRight; x += stepX) {
          const rect: AmbientLayoutRect = { x, y, w: width, h: height };
          let blocked = false;
          for (const ex of exclusions) {
            if (intersects(rect, ex, 12, 10)) {
              blocked = true;
              break;
            }
          }
          if (blocked) continue;
          for (const b of boxes) {
            if (intersects(rect, b, 24, 15)) {
              blocked = true;
              break;
            }
          }
          if (blocked) continue;

          const mx = x + width / 2;
          const my = y + height / 2;
          const ndx = (mx - cx) / Math.max(1, W * 0.48);
          const ndy = (my - cy) / Math.max(1, H * 0.48);
          const dist = Math.hypot(ndx, ndy);
          /* near 优先落于中心禁区外环的黄金视野带；mid 舒展在中圈；far 退至四周余光区 */
          const targetDist = item.tier === "near" ? 0.66 : item.tier === "mid" ? 0.88 : 1.08;
          const qIdx = (my >= cy ? 2 : 0) + (mx >= cx ? 1 : 0);
          const minQuad = Math.min(...quadCounts);
          const quadPenalty = (quadCounts[qIdx]! - minQuad) * 0.34;
          const sidePenalty = mx < cx ? Math.max(0, leftCount - rightCount) * 0.18 : Math.max(0, rightCount - leftCount) * 0.18;
          const lanePenalty = usedInLane * (inWing ? 0.9 : 0.28);
          /* 轻微鼓励靠近左右侧翼让画面呈完整环抱弹幕感 */
          const wingBonus = inWing && item.tier !== "far" ? -0.1 : 0;
          const organic = rng.next() * 0.16;
          const cost = Math.abs(dist - targetDist) * 1.45 + quadPenalty + sidePenalty + lanePenalty + wingBonus + organic;

          if (!best || cost < best.cost) {
            best = { x: Math.round(x), y: Math.round(y), lane: laneIdx, cost };
          }
        }
      }
    }

    if (!best) continue;
    const box: AmbientLayoutRect = { x: best.x, y: best.y, w: width, h: height };
    boxes.push(box);
    laneUse.set(best.lane, (laneUse.get(best.lane) ?? 0) + 1);
    if (best.x + width / 2 < cx) leftCount++;
    else rightCount++;
    const placedQuad = (best.y + height / 2 >= cy ? 2 : 0) + (best.x + width / 2 >= cx ? 1 : 0);
    quadCounts[placedQuad] = (quadCounts[placedQuad] ?? 0) + 1;

    const tierDelay = item.tier === "near" ? 40 : item.tier === "mid" ? 130 : 230;
    placed.push({
      ...item,
      x: best.x,
      y: best.y,
      width,
      height,
      maxWidth,
      lane: best.lane,
      delayMs: tierDelay + (i % 6) * 52,
    });
  }

  return placed;
}
