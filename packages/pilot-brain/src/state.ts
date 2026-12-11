import type { ExploreMode, LayoutGenome } from "./types.ts";
import type { NeuralState } from "./neural.ts";
import type { MemoryState } from "./contextInjector.ts";
import type { BehaviorState } from "./behavior.ts";
import type { QueryMemoryState } from "./queryMemory.ts";

export interface SearchState {
  mu: Record<string, number[]>;
  prec: Record<string, number[]>;
  order: string[];
}

export interface TransitionEdgeState {
  counts: Record<string, number>;
  updatedAt: number;
}

export interface TransitionState {
  halfLifeDays: number;
  alpha: number;
  edges: Record<string, TransitionEdgeState>;
}

export interface LayoutBucketState {
  mu: number[];
  prec: number[];
  visits: number;
  elite: Array<{ genome: LayoutGenome; reward: number }>;
  last: LayoutGenome | null;
}

export interface LayoutState {
  buckets: Record<string, LayoutBucketState>;
}

export interface RewardState {
  windows: Record<string, number[]>;
}

/** .pilotdna 的内容：全部学习状态，可导出/导入/清零。 */
export interface PilotState {
  version: 1;
  mode: ExploreMode;
  search: SearchState;
  transitions: TransitionState;
  layout: LayoutState;
  reward: RewardState;
  /** 端侧微型神经网络（MLP + AdamW 优化器状态 + 回放缓冲），兼容旧版 .pilotdna */
  neural?: NeuralState;
  /** 脱敏情景记忆轨迹（上下文注入用），兼容旧版 .pilotdna */
  memory?: MemoryState;
  /** 真实微行为（停留、指针/触控轨迹、滚动、一/二阶步骤链），兼容旧版 .pilotdna */
  behavior?: BehaviorState;
  /** 零预设个人查询联想蒸馏记忆（含时间遗忘与略过/放弃衰减），兼容旧版 .pilotdna */
  queryMemory?: QueryMemoryState;
}
