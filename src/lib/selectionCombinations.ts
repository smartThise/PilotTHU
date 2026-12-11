/* Course combination solver adapted from the open-source OneTHU. */
import { matchingPeriods, selectionOverlap, SELECTION_PERIODS, type SelectionMeeting } from "./selectionTime.ts";
type XkFlag = "bx" | "xx" | "rx" | "ty";
interface TimeSlot { day: number; slot: number }

/** 零依赖大节槽位解析（与 lib/xklogic.ts parseTimeSlots 语义 1:1 对齐，便于 Node 单测直接导入） */
export function parsePlanTimeSlots(time: string): TimeSlot[] {
  if (!time) return [];
  const out: TimeSlot[] = [];
  const re = /(\d+)\s*[-–—]\s*(\d+)\s*\([^)]*\)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(time)) !== null) {
    const day = parseInt(m[1]!, 10);
    const slot = parseInt(m[2]!, 10);
    if (day >= 1 && day <= 7 && slot >= 1 && slot <= 6) out.push({ day, slot });
  }
  return out;
}

export interface PlanComboOffering {
  code: string;
  seq: string;
  name: string;
  teacher: string;
  time: string;
  note: string;
  meetings?: readonly SelectionMeeting[];
  credits: number;
  flag: XkFlag;
  zy?: number;
  remaining: number;
  capacity: number;
  /** 0..1 命中概率；未知时为 -1 */
  prob: number;
  available: boolean;
  /** 可选社区评分 0..5 */
  reviewAvg?: number;
}

export type StageComboObjective = "balanced" | "safe" | "no_early" | "compact" | "max_credits";

export interface StageComboConstraints {
  /** 用户标记为「必选」的课程号（结果中必须每门恰选 1 个班次） */
  requiredCodes?: string[];
  /** 新增学分下限（默认 0） */
  minAddCredits?: number;
  /** 新增学分上限（0 表示不限） */
  maxAddCredits?: number;
  /** 禁止第 1 大节（早八 08:00） */
  avoidEarly?: boolean;
  /** 禁止第 6 大节（晚课 19:20） */
  avoidEvening?: boolean;
  /** 仅保留可选/有余量班次 */
  onlyAvailable?: boolean;
  /** 必须全天空闲的工作日（1=周一 .. 5=周五） */
  freeWeekdays?: number[];
  lockedMeetings?: readonly SelectionMeeting[];
  /** 评分排序目标 */
  objective?: StageComboObjective;
  /** 最多返回多少套互异的零冲突组合（默认 5） */
  topK?: number;
  /** 分支定界最大访问节点（默认 12000，确保 < 20ms） */
  maxNodes?: number;
}

export interface StageComboSolution {
  id: string;
  rank: number;
  objective: StageComboObjective;
  courses: PlanComboOffering[];
  addedCredits: number;
  requiredSatisfied: number;
  avgProb: number | null;
  earlySessions: number;
  eveningSessions: number;
  activeDays: number;
  freeWeekdays: number[];
  slotGrid: Array<Array<0 | 1 | 2>>;
  score: number;
}

export interface StageComboDiagnostic {
  reason: "empty_stage" | "pinned_filtered" | "pinned_conflict" | "no_feasible_combo";
  codes: string[];
  names: string[];
}

export interface StageComboResult {
  solutions: StageComboSolution[];
  diagnostics: StageComboDiagnostic[];
  totalCourses: number;
  survivingCourses: number;
  filteredSections: number;
}

/** 将 (day 1..7, slot 1..6) 映射到 0..41 位索引 */
function slotBit(day: number, slot: number): bigint {
  return 1n << BigInt((day - 1) * 6 + (slot - 1));
}

function slotsMask(slots: readonly TimeSlot[]): bigint {
  let mask = 0n;
  for (const s of slots) {
    if (s.day >= 1 && s.day <= 7 && s.slot >= 1 && s.slot <= 6) {
      mask |= slotBit(s.day, s.slot);
    }
  }
  return mask;
}

function dayMaskFromSlotMask(mask: bigint): number {
  let days = 0;
  for (let d = 0; d < 7; d++) {
    const slice = (mask >> BigInt(d * 6)) & 0x3fn;
    if (slice !== 0n) days |= 1 << d;
  }
  return days;
}

function popcount7(bits: number): number {
  let n = 0;
  for (let i = 0; i < 7; i++) if (bits & (1 << i)) n += 1;
  return n;
}

function offeringSafetyScore(o: PlanComboOffering): number {
  if (o.prob >= 0) return o.prob;
  if (o.capacity > 0) {
    if (o.remaining <= 0) return 0.08;
    return Math.min(0.95, 0.45 + 0.5 * (o.remaining / o.capacity));
  }
  return o.available ? 0.65 : 0.2;
}

interface PreparedSection {
  offering: PlanComboOffering;
  slots: TimeSlot[];
  mask: bigint;
  earlyCount: number;
  eveningCount: number;
  safety: number;
  dayBits: number;
}

function prepareSection(offering: PlanComboOffering): PreparedSection {
  const meetings = offering.meetings;
  const slots = meetings ? meetings.flatMap(matchingPeriods).map(({ day, period }) => ({ day, slot: period })) : parsePlanTimeSlots(offering.time);
  const mask = slotsMask(slots);
  let earlyCount = 0;
  let eveningCount = 0;
  for (const s of slots) {
    if (s.slot === 1) earlyCount += 1;
    if (s.slot === 6) eveningCount += 1;
  }
  return {
    offering,
    slots,
    mask,
    earlyCount,
    eveningCount,
    safety: offeringSafetyScore(offering),
    dayBits: meetings ? meetings.reduce((days, range) => days | 1 << (range.day - 1), 0) : dayMaskFromSlotMask(mask),
  };
}

function buildGrid(lockedMask: bigint, addedMask: bigint): Array<Array<0 | 1 | 2>> {
  const grid: Array<Array<0 | 1 | 2>> = [];
  for (let day = 1; day <= 7; day++) {
    const row: Array<0 | 1 | 2> = [];
    for (let slot = 1; slot <= 6; slot++) {
      const bit = slotBit(day, slot);
      if ((addedMask & bit) !== 0n) row.push(2);
      else if ((lockedMask & bit) !== 0n) row.push(1);
      else row.push(0);
    }
    grid.push(row);
  }
  return grid;
}

function freeWeekdaysOf(dayBits: number): number[] {
  const free: number[] = [];
  for (let d = 1; d <= 5; d++) {
    if ((dayBits & (1 << (d - 1))) === 0) free.push(d);
  }
  return free;
}

function comboSignature(picked: readonly PreparedSection[]): string {
  return [...picked]
    .map((p) => `${p.offering.code}:${p.offering.seq || "0"}`)
    .sort()
    .join("|");
}

/* ══════════ 暂存箱多约束机械组合求解器 ══════════ */

function scoreStageSection(sec: PreparedSection, objective: StageComboObjective, lockedDayBits: number): number {
  const reviewBonus = sec.offering.reviewAvg ? (sec.offering.reviewAvg - 3.5) * 0.2 : 0;
  const availBonus = sec.offering.available ? 0.5 : -0.8;
  if (objective === "safe") {
    return sec.safety * 4.5 + availBonus + reviewBonus - sec.earlyCount * 0.1;
  }
  if (objective === "no_early") {
    return -sec.earlyCount * 4.0 - sec.eveningCount * 1.2 + sec.safety * 1.4 + availBonus + reviewBonus;
  }
  if (objective === "compact") {
    const newDays = popcount7(sec.dayBits & ~lockedDayBits);
    return -newDays * 3.2 + sec.safety * 1.2 + availBonus + reviewBonus;
  }
  if (objective === "max_credits") {
    return sec.offering.credits * 2.0 + sec.safety * 1.2 + availBonus + reviewBonus;
  }
  return sec.safety * 2.2 + availBonus + reviewBonus - sec.earlyCount * 0.35 - sec.eveningCount * 0.15;
}

interface StageGroup {
  code: string;
  name: string;
  credits: number;
  pinned: boolean;
  sections: PreparedSection[];
}

export function solveStageCombinations(
  candidates: readonly PlanComboOffering[],
  lockedSlots: readonly TimeSlot[],
  constraints: StageComboConstraints = {},
): StageComboResult {
  if (!candidates.length) {
    return {
      solutions: [],
      diagnostics: [{ reason: "empty_stage", codes: [], names: [] }],
      totalCourses: 0,
      survivingCourses: 0,
      filteredSections: 0,
    };
  }

  const requiredSet = new Set(constraints.requiredCodes ?? []);
  const minAddCredits = Math.max(0, constraints.minAddCredits ?? 0);
  const maxAddCredits = Math.max(0, constraints.maxAddCredits ?? 0);
  const avoidEarly = Boolean(constraints.avoidEarly);
  const avoidEvening = Boolean(constraints.avoidEvening);
  const onlyAvailable = Boolean(constraints.onlyAvailable);
  const forbiddenDays = new Set((constraints.freeWeekdays ?? []).filter((d) => d >= 1 && d <= 7));
  const objective: StageComboObjective = constraints.objective ?? "balanced";
  const topK = Math.max(1, Math.min(8, constraints.topK ?? 5));
  const maxNodes = Math.max(500, constraints.maxNodes ?? 12000);

  const lockedMask = slotsMask(lockedSlots);
  const lockedDayBits = dayMaskFromSlotMask(lockedMask) |
    (constraints.lockedMeetings?.reduce((days, range) => days | 1 << (range.day - 1), 0) ?? 0);
  const asMeetings = (section: PreparedSection) => section.offering.meetings ?? section.slots.map(({ day, slot }) => ({
    day, start: SELECTION_PERIODS[slot - 1]![0], end: SELECTION_PERIODS[slot - 1]![1], weeks: 0x3fffffff, label: "",
  }));
  const overlaps = (left: readonly SelectionMeeting[], right: readonly SelectionMeeting[]) =>
    left.some(range => right.some(other => selectionOverlap(range, other)));

  // 按课号分组（同课号多班次天然互斥：每门课至多选 1 个班次）
  const rawGroups = new Map<string, { name: string; credits: number; items: PlanComboOffering[] }>();
  for (const c of candidates) {
    if (!c.code) continue;
    const g = rawGroups.get(c.code) ?? { name: c.name, credits: c.credits, items: [] };
    if (!g.items.some((x) => (x.seq || "0") === (c.seq || "0"))) {
      g.items.push(c);
      if (!g.credits && c.credits) g.credits = c.credits;
    }
    rawGroups.set(c.code, g);
  }

  let filteredSections = 0;
  const groups: StageGroup[] = [];
  const blockedPinnedCodes: string[] = [];
  const blockedPinnedNames: string[] = [];

  for (const [code, g] of rawGroups.entries()) {
    const pinned = requiredSet.has(code);
    const surviving: PreparedSection[] = [];
    for (const off of g.items) {
      const sec = prepareSection(off);
      // 硬约束检查：与已选/占用冲突、早八、晚课、留空日、余量
      if (constraints.lockedMeetings ? overlaps(asMeetings(sec), constraints.lockedMeetings)
        : sec.mask !== 0n && (sec.mask & lockedMask) !== 0n) {
        filteredSections += 1;
        continue;
      }
      if (avoidEarly && sec.earlyCount > 0) {
        filteredSections += 1;
        continue;
      }
      if (avoidEvening && sec.eveningCount > 0) {
        filteredSections += 1;
        continue;
      }
      if (onlyAvailable && (!off.available || (off.capacity > 0 && off.remaining <= 0))) {
        filteredSections += 1;
        continue;
      }
      if (forbiddenDays.size > 0 && sec.slots.some((s) => forbiddenDays.has(s.day))) {
        filteredSections += 1;
        continue;
      }
      surviving.push(sec);
    }

    if (!surviving.length) {
      if (pinned) {
        blockedPinnedCodes.push(code);
        blockedPinnedNames.push(g.name);
      }
      continue;
    }

    surviving.sort(
      (a, b) =>
        scoreStageSection(b, objective, lockedDayBits) - scoreStageSection(a, objective, lockedDayBits) ||
        (a.offering.seq || "0").localeCompare(b.offering.seq || "0"),
    );

    groups.push({
      code,
      name: g.name,
      credits: g.credits || surviving[0]!.offering.credits || 0,
      pinned,
      sections: surviving.slice(0, 8),
    });
  }

  if (blockedPinnedCodes.length > 0) {
    return {
      solutions: [],
      diagnostics: [{ reason: "pinned_filtered", codes: blockedPinnedCodes, names: blockedPinnedNames }],
      totalCourses: rawGroups.size,
      survivingCourses: groups.length,
      filteredSections,
    };
  }

  if (!groups.length) {
    return {
      solutions: [],
      diagnostics: [{ reason: "no_feasible_combo", codes: [], names: [] }],
      totalCourses: rawGroups.size,
      survivingCourses: 0,
      filteredSections,
    };
  }

  // 变量顺序：必选课优先 -> 班次最少（MRV）-> 学分高 -> 课号稳定排序
  groups.sort(
    (a, b) =>
      Number(b.pinned) - Number(a.pinned) ||
      a.sections.length - b.sections.length ||
      b.credits - a.credits ||
      a.code.localeCompare(b.code),
  );

  // 预计算后缀最大可选学分，用于快速剪枝（无法凑够 minAddCredits 时直接回溯）
  const suffixMaxCredits = new Array<number>(groups.length + 1).fill(0);
  for (let i = groups.length - 1; i >= 0; i--) {
    suffixMaxCredits[i] = suffixMaxCredits[i + 1]! + groups[i]!.credits;
  }

  const evaluateSolution = (picked: readonly PreparedSection[], addedMask: bigint): number => {
    if (!picked.length) return -1e9;
    let credits = 0;
    let safetySum = 0;
    let earlySum = 0;
    let eveningSum = 0;
    let reviewSum = 0;
    let availSum = 0;
    for (const sec of picked) {
      credits += sec.offering.credits;
      safetySum += sec.safety;
      earlySum += sec.earlyCount;
      eveningSum += sec.eveningCount;
      if (sec.offering.available) availSum += 1;
      if (sec.offering.reviewAvg) reviewSum += sec.offering.reviewAvg - 3.5;
    }
    const avgSafety = safetySum / picked.length;
    const totalDayBits = dayMaskFromSlotMask(lockedMask | addedMask);
    const activeDays = popcount7(totalDayBits);
    const freeCount = freeWeekdaysOf(totalDayBits).length;

    if (objective === "safe") {
      return picked.length * 42 + credits * 7 + avgSafety * 95 + availSum * 14 + reviewSum * 4 - earlySum * 3;
    }
    if (objective === "no_early") {
      return picked.length * 40 + credits * 7 - earlySum * 38 - eveningSum * 14 + freeCount * 16 + avgSafety * 35;
    }
    if (objective === "compact") {
      return picked.length * 40 + credits * 7 + freeCount * 36 - activeDays * 22 + avgSafety * 30 - earlySum * 4;
    }
    if (objective === "max_credits") {
      return credits * 28 + picked.length * 24 + avgSafety * 26 + availSum * 8 - earlySum * 2;
    }
    // balanced
    return picked.length * 45 + credits * 11 + avgSafety * 50 + availSum * 10 + freeCount * 10 + reviewSum * 5 - earlySum * 8 - eveningSum * 3;
  };

  const bestMap = new Map<string, { score: number; picked: PreparedSection[]; mask: bigint }>();
  let minKeptScore = -Infinity;
  const maxPool = topK * 4;
  let nodes = 0;
  let pinnedAnySatisfied = false;
  const pinnedGroupsCount = groups.filter((g) => g.pinned).length;

  const recordCandidate = (picked: PreparedSection[], mask: bigint, credits: number): void => {
    if (!picked.length) return;
    if (minAddCredits > 0 && credits < minAddCredits) return;
    const score = evaluateSolution(picked, mask);
    if (bestMap.size >= maxPool && score <= minKeptScore) return;
    const sig = comboSignature(picked);
    const prev = bestMap.get(sig);
    if (!prev || score > prev.score) {
      bestMap.set(sig, { score, picked: [...picked], mask });
      if (bestMap.size > maxPool) {
        let worstKey = "";
        let worstVal = Infinity;
        for (const [k, v] of bestMap.entries()) {
          if (v.score < worstVal) {
            worstVal = v.score;
            worstKey = k;
          }
        }
        if (worstKey) bestMap.delete(worstKey);
        minKeptScore = Infinity;
        for (const v of bestMap.values()) if (v.score < minKeptScore) minKeptScore = v.score;
      }
    }
  };

  const current: PreparedSection[] = [];

  const dfs = (idx: number, usedMask: bigint, curCredits: number): void => {
    if (nodes >= maxNodes) return;
    nodes += 1;

    if (idx === pinnedGroupsCount) {
      pinnedAnySatisfied = true;
    }

    if (idx === groups.length) {
      recordCandidate(current, usedMask, curCredits);
      return;
    }

    if (minAddCredits > 0 && curCredits + suffixMaxCredits[idx]! < minAddCredits) {
      return;
    }

    const g = groups[idx]!;
    // 尝试该门课的每一个无冲突班次
    for (const sec of g.sections) {
      if (sec.offering.meetings || current.some(item => item.offering.meetings)) {
        if (current.some(item => overlaps(asMeetings(sec), asMeetings(item)))) continue;
      } else if (sec.mask !== 0n && (usedMask & sec.mask) !== 0n) continue;
      const nextCredits = curCredits + sec.offering.credits;
      if (maxAddCredits > 0 && nextCredits > maxAddCredits) continue;
      current.push(sec);
      dfs(idx + 1, usedMask | sec.mask, nextCredits);
      current.pop();
    }

    // 非必选课可跳过，从而探索其他互斥组合
    if (!g.pinned) {
      dfs(idx + 1, usedMask, curCredits);
    }
  };

  dfs(0, 0n, 0);

  if (bestMap.size === 0) {
    const pinnedList = groups.filter((g) => g.pinned);
    if (pinnedList.length > 0 && !pinnedAnySatisfied) {
      return {
        solutions: [],
        diagnostics: [{
          reason: "pinned_conflict",
          codes: pinnedList.map((g) => g.code),
          names: pinnedList.map((g) => g.name),
        }],
        totalCourses: rawGroups.size,
        survivingCourses: groups.length,
        filteredSections,
      };
    }
    return {
      solutions: [],
      diagnostics: [{ reason: "no_feasible_combo", codes: [], names: [] }],
      totalCourses: rawGroups.size,
      survivingCourses: groups.length,
      filteredSections,
    };
  }

  // 过滤掉严格子集（除非子集因早八/空闲日目标得分更高，否则优先多样性且高价值方案）
  const ranked = [...bestMap.values()].sort((a, b) => b.score - a.score);
  const chosen: Array<{ score: number; picked: PreparedSection[]; mask: bigint }> = [];
  for (const item of ranked) {
    if (chosen.length >= topK) break;
    // 保证每套方案与已入选方案至少有 1 门课或 1 个班次差异（signature 已去重）
    chosen.push(item);
  }

  const solutions: StageComboSolution[] = chosen.map((entry, idx) => {
    const addedMask = entry.mask;
    const totalDayBits = dayMaskFromSlotMask(lockedMask | addedMask);
    const knownProbs = entry.picked.map((s) => s.offering.prob).filter((p) => p >= 0);
    const avgProb = knownProbs.length ? knownProbs.reduce((a, b) => a + b, 0) / knownProbs.length : null;
    const sortedCourses = [...entry.picked]
      .sort((a, b) => Number(requiredSet.has(b.offering.code)) - Number(requiredSet.has(a.offering.code)) || b.offering.credits - a.offering.credits || a.offering.code.localeCompare(b.offering.code))
      .map((s) => s.offering);
    return {
      id: `${objective}-${idx + 1}`,
      rank: idx + 1,
      objective,
      courses: sortedCourses,
      addedCredits: entry.picked.reduce((a, s) => a + s.offering.credits, 0),
      requiredSatisfied: entry.picked.filter((s) => requiredSet.has(s.offering.code)).length,
      avgProb,
      earlySessions: entry.picked.reduce((a, s) => a + s.earlyCount, 0),
      eveningSessions: entry.picked.reduce((a, s) => a + s.eveningCount, 0),
      activeDays: popcount7(totalDayBits),
      freeWeekdays: freeWeekdaysOf(totalDayBits),
      slotGrid: buildGrid(lockedMask, addedMask),
      score: Math.round(entry.score),
    };
  });

  return {
    solutions,
    diagnostics: [],
    totalCourses: rawGroups.size,
    survivingCourses: groups.length,
    filteredSections,
  };
}
