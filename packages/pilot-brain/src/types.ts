/**
 * PilotTHU 决策大脑的公共契约。
 *
 * 这里只放「数据形状」，不含任何 React / DOM 依赖，方便 node:test 全覆盖，
 * 也方便 Stage 1 换上端侧模型（System 1/2）时只换实现、不换契约。
 */

/** 画布/跃迁页里一切可点击语义元素的统一封装。 */
export interface EntityRef {
  kind: string;
  id: string;
  label: string;
  sublabel?: string;
  meta?: Record<string, unknown>;
}

/** 排序/召回的候选项。prior 是数据侧给的语义先验（0..1）。 */
export interface DecisionOption {
  id: string;
  label: string;
  description?: string;
  sublabel?: string;
  prior?: number;
  /** 额外召回词（别名、拼音首字母等，由数据侧预生成，System 0 不内置拼音库）。 */
  keywords?: string[];
  pinyin?: string;
}

export interface ChoiceResult {
  id: string;
  prob: number;
}

/** 上下文信号的原始形态（可读字段）。 */
export interface RawContext {
  /** 0..23.99 */
  hour: number;
  /** 0=周日 … 6=周六 */
  weekday: number;
  /** 距最近未交 DDL 的小时数；无则 null */
  deadlineHours: number | null;
  viewport: "desktop" | "mobile";
  stateBucket: string;
  prevKind: string | null;
}

/** 展平后的上下文向量（16–24 维，见 context.ts）。 */
export interface ContextVector extends RawContext {
  values: number[];
  dim: number;
}

/**
 * 决策引擎唯一抽象：System 0（本地统计）与 Stage 1 的
 * TypeSafe Jev / OpenJev / LLM2Jev / EmbeddingGemma 都实现同一接口。
 */
export interface DecisionEngine {
  readonly id: string;
  choice(ctx: ContextVector, prompt: string, options: DecisionOption[]): Promise<ChoiceResult[]>;
  noul(ctx: ContextVector, statement: string): Promise<{ probTrue: number }>;
  score(ctx: ContextVector, statement: string, levels: number): Promise<{ expected: number; dist: number[] }>;
}

/** 封闭的 22 个 Atom 原语（§4.2）。渲染层只认这 22 个，不许新增。 */
export type AtomType =
  | "TextHero"
  | "MetaStrip"
  | "StatusBadge"
  | "Countdown"
  | "RichDoc"
  | "MetricTile"
  | "Sparkline"
  | "EntityChip"
  | "ItemStream"
  | "KeyValueGrid"
  | "AttachmentRow"
  | "EmptyOrError"
  | "TextComposer"
  | "FileDropzone"
  | "OptionPills"
  | "QuickFilterInput"
  | "ActionButton"
  | "ConfirmGate"
  | "DocPreviewer"
  | "WeekGrid"
  | "ProbMatrix"
  | "SlotMatrix";

export const ATOM_TYPES: readonly AtomType[] = [
  "TextHero",
  "MetaStrip",
  "StatusBadge",
  "Countdown",
  "RichDoc",
  "MetricTile",
  "Sparkline",
  "EntityChip",
  "ItemStream",
  "KeyValueGrid",
  "AttachmentRow",
  "EmptyOrError",
  "TextComposer",
  "FileDropzone",
  "OptionPills",
  "QuickFilterInput",
  "ActionButton",
  "ConfirmGate",
  "DocPreviewer",
  "WeekGrid",
  "ProbMatrix",
  "SlotMatrix",
];

export type AtomVariant = "compact" | "standard" | "hero";

/** 实体只声明「有哪些原子」，不声明顺序、不声明坐标。 */
export interface AtomSpec {
  /** 同一 entityType 内稳定，供学习权重复用。 */
  id: string;
  type: AtomType;
  /** 硬性最小可读宽（px） */
  minW: number;
  /** 硬性最小可读高（px） */
  minH: number;
  /** true = 不可静默隐藏（写操作最多折成显眼胶囊） */
  essential?: boolean;
  /** true = 写操作，只能由用户显式交互触发，绝不自动调用 */
  mutation?: boolean;
  variants?: AtomVariant[];
  props: Record<string, unknown>;
}

export interface AtomManifest {
  entity: EntityRef;
  /** 如 homework 的 urgent_todo / normal_todo / graded */
  stateBucket: string;
  /** DDL < 6h：触发应急降温 beta = 0 */
  urgent?: boolean;
  atoms: AtomSpec[];
  /** 高频成对原子（题面↔上传窗、目录↔预览框…），用于邻接特征 */
  pairs?: Array<[string, string]>;
}

export type SplitDir = "H" | "V";

export interface BspLeaf {
  kind: "leaf";
  /** 指向 LayoutGenome.perm 的下标 */
  slot: number;
}

export interface BspSplit {
  kind: "split";
  /** V = 并排两列；H = 纵向堆叠 */
  dir: SplitDir;
  ratio: number;
  a: BspNode;
  b: BspNode;
}

export type BspNode = BspLeaf | BspSplit;

/**
 * 布局基因组 g = (T, o, r, π, f, v)：
 * T = 满二叉树；o/r = 内部节点方向与比例；π = perm（叶子槽位 → atomId）；
 * f = fold（次要原子折叠）；v = variant（密度变体）。
 */
export interface LayoutGenome {
  tree: BspNode;
  perm: string[];
  fold: Record<string, boolean>;
  variant: Record<string, AtomVariant>;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Viewport {
  width: number;
  height: number;
}

export interface LegalizedLayout {
  /** 合法化后的基因组（比例夹紧、方向翻转都已落到树上） */
  genome: LayoutGenome;
  rects: Record<string, Rect>;
  contentHeight: number;
  /** 最小可读尺寸无法满足时的说明；正常清单恒为空 */
  violations: string[];
}

export type ExploreMode = "calm" | "balanced" | "crazy";
