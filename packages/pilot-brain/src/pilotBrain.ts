import type {
  AtomManifest,
  ChoiceResult,
  ContextVector,
  DecisionOption,
  EntityRef,
  ExploreMode,
  LayoutGenome,
  Viewport,
} from "./types.ts";
import { Rng } from "./rng.ts";
import { SearchRanker, type RankedItem } from "./search.ts";
import { TransitionGraph } from "./ifgo.ts";
import { LayoutLearner, type LayoutProposal } from "./layoutLearner.ts";
import { RewardSettler, type RewardSignals } from "./reward.ts";
import { exportDna, importDna } from "./storage.ts";
import type { PilotState } from "./state.ts";
import { NeuralLayoutScorer, NeuralSearchScorer, type NeuralStats } from "./neural.ts";
import { buildInjectionContext, EpisodicMemory, type CampusContextSummary, type Episode } from "./contextInjector.ts";
import { BehaviorLearner, type BehaviorSummary, type VisitSample, type VisitVerdict } from "./behavior.ts";
import { QueryMemory, type QueryMemoryHit, type QueryMemorySummary } from "./queryMemory.ts";
import { sanitizeLearningContribution, type LearningContribution } from "./learningSync.ts";

export interface BrainStats extends NeuralStats {
  episodes: number;
  behavior: BehaviorSummary;
  queryMemory: QueryMemorySummary;
}

export interface PilotBrainOptions {
  seed?: number | string;
  mode?: ExploreMode;
  gap?: number;
  pad?: number;
  candidates?: number;
}

/**
 * pilot-brain 门面：召回、排序、数据绑定、编排画布几何。
 * 写操作永远不在这里——它只负责「摆哪儿、谁更可能」，不负责「替用户点」。
 */
export class PilotBrain {
  readonly rng: Rng;
  readonly search: SearchRanker;
  readonly transitions: TransitionGraph;
  readonly layout: LayoutLearner;
  readonly reward: RewardSettler;
  readonly neuralSearch: NeuralSearchScorer;
  readonly neuralLayout: NeuralLayoutScorer;
  readonly memory: EpisodicMemory;
  readonly behavior: BehaviorLearner;
  readonly queryMemory: QueryMemory;
  private learningCollectors = new Map<"cloud" | "debug", { behavior: BehaviorLearner; transitions: TransitionGraph }>();
  mode: ExploreMode;

  constructor(opts: PilotBrainOptions = {}) {
    this.rng = new Rng(opts.seed ?? 20261210);
    this.mode = opts.mode ?? "balanced";
    this.search = new SearchRanker();
    this.transitions = new TransitionGraph();
    this.layout = new LayoutLearner({ gap: opts.gap, pad: opts.pad, candidates: opts.candidates });
    this.reward = new RewardSettler();
    this.neuralSearch = new NeuralSearchScorer(this.rng);
    this.neuralLayout = new NeuralLayoutScorer(this.rng);
    this.memory = new EpisodicMemory();
    this.behavior = new BehaviorLearner();
    this.queryMemory = new QueryMemory();
  }

  /** 搜索 / 「我想…」/ 虚线预测共用的统一实时排名（词法 + 完整句意图 + 线性 Bandit + 端侧 MLP）。 */
  rank(query: string, items: DecisionOption[], ctx: ContextVector): RankedItem[] {
    return this.search.rank(query, items, ctx, this.rng, this.neuralSearch);
  }

  click(
    query: string,
    items: DecisionOption[],
    ctx: ContextVector,
    clickedId: string,
    rankedIds: string[],
    meta?: { fromModel?: boolean; label?: string; suppressedIds?: readonly string[] },
  ): void {
    this.search.click(query, items, ctx, clickedId, rankedIds, this.neuralSearch, this.rng);
    const picked = items.find((i) => i.id === clickedId);
    if (query.trim()) {
      this.queryMemory.recordPick(query, clickedId, rankedIds, {
        fromModel: meta?.fromModel,
        label: meta?.label ?? picked?.label,
        suppressedIds: meta?.suppressedIds,
      });
    }
    if (picked) {
      const kind = clickedId.includes(":") ? clickedId.slice(0, clickedId.indexOf(":")) : "item";
      this.memory.record({ kind: "search_pick", entityKind: kind, label: picked.label, ...(query.trim() ? { query: query.trim() } : {}) });
    }
  }

  lookupQueryMemory(query: string, now?: number): QueryMemoryHit[] {
    return this.queryMemory.lookup(query, now);
  }

  querySuppression(query: string, targetId: string, now?: number): number {
    return this.queryMemory.suppressionOf(query, targetId, now);
  }

  recordQueryFastHit(): void {
    this.queryMemory.recordFastHit();
  }

  reinforceSearchPick(query: string, targetId: string): void {
    this.queryMemory.reinforce(query, targetId);
  }

  penalizeSearchPick(query: string, targetId: string): void {
    this.queryMemory.penalizeQuickBack(query, targetId);
  }

  abandonSearch(query: string, shownIds: readonly string[], ctx: ContextVector): number {
    if (shownIds.length === 0) return 0;
    this.search.penalizeAbandoned(shownIds, ctx);
    return this.queryMemory.recordAbandon(query, shownIds);
  }

  recordAmbientNeglect(shownIds: readonly string[], engagedIds: ReadonlySet<string>, weight = 0.28): number {
    return this.behavior.recordAmbientExposure(shownIds, engagedIds, weight);
  }

  ghosts(items: DecisionOption[], ctx: ContextVector, max = 4): RankedItem[] {
    return this.rank("", items, ctx).slice(0, max);
  }

  predictTransitions(src: EntityRef, ref: EntityRef, options: DecisionOption[], now?: number): ChoiceResult[] {
    return this.transitions.predict(`${src.kind}:${src.id}`, `${ref.kind}:${ref.id}`, options, now);
  }

  recordTransition(src: EntityRef, ref: EntityRef, nextId: string, now?: number, nextLabel?: string, weight = 1): void {
    this.transitions.record(`${src.kind}:${src.id}`, `${ref.kind}:${ref.id}`, nextId, now, weight);
    for (const { transitions } of this.learningCollectors.values()) {
      transitions.record(`${src.kind}:${src.id}`, `${ref.kind}:${ref.id}`, nextId, now, weight);
    }
    this.memory.record({
      kind: "ifgo_pick",
      entityKind: ref.kind,
      fromLabel: src.label,
      label: nextLabel ?? nextId,
      ...(now !== undefined ? { ts: now } : {}),
    });
  }

  recordEpisode(ep: Omit<Episode, "ts" | "hour" | "weekday"> & { ts?: number }): void {
    this.memory.record(ep);
  }

  buildContextBlock(summary: CampusContextSummary): string {
    const base = buildInjectionContext(summary, this.memory);
    const b = this.behavior.summary();
    const lines: string[] = [];
    if (b.visits > 0 || b.danmakuHovers > 0) {
      const avgSec = b.visits > 0 ? (b.totalDwellMs / b.visits / 1000).toFixed(1) : "0";
      lines.push(
        `微行为信号：访问 ${b.visits} 次（均值 ${avgSec}s, 专注 ${b.calmReads}, 快退 ${b.quickBounces}, 抖动 ${b.jitterEvents}）, 轨迹 ${(b.pathPx / 1000).toFixed(1)}k px, 滚动 ${(b.scrollPx / 1000).toFixed(1)}k px, 弹幕轻停 ${b.danmakuHovers} 次`,
      );
    }
    if (b.topChains.length > 0) {
      lines.push(`高频步骤链：${b.topChains.map((c) => `${c.from} -> ${c.to} (${c.weight})`).join(" ; ")}`);
    }
    return lines.length > 0 ? `${base}\n${lines.join("\n")}` : base;
  }

  /** 离开或切换页面时结算停留时间、指针/触控轨迹、滚动折返与原子注视，并驱动 layoutLearner + MicroMlp 反传 */
  recordVisit(
    manifest: AtomManifest,
    ctx: ContextVector,
    viewport: Viewport,
    genome: LayoutGenome,
    sample: VisitSample,
  ): VisitVerdict {
    const verdict = this.behavior.recordVisit(sample);
    for (const { behavior } of this.learningCollectors.values()) behavior.recordVisit(sample);
    if (verdict.quickBounce || verdict.calmRead || verdict.searchJitter) {
      const out = this.settle(manifest, ctx, viewport, genome, {
        quickBounce: verdict.quickBounce,
        calmRead: verdict.calmRead,
        searchJitter: verdict.searchJitter,
      });
      const tag = verdict.quickBounce
        ? `quick_bounce_${Math.round(sample.dwellMs)}ms`
        : verdict.searchJitter
          ? `jitter_s${sample.scrollReversals}_p${sample.pointerReversals}`
          : `calm_read_${Math.round(sample.dwellMs / 1000)}s`;
      this.memory.record({
        kind: "layout_feedback",
        entityKind: manifest.entity.kind,
        label: manifest.entity.label,
        signal: tag,
        reward: out.reward,
      });
    }
    return verdict;
  }

  recordStep(fromKey: string, toKey: string, prev2Key?: string | null, meta?: { fromLabel?: string; toLabel?: string }): void {
    this.behavior.recordStep(fromKey, toKey, prev2Key, meta);
    for (const { behavior } of this.learningCollectors.values()) behavior.recordStep(fromKey, toKey, prev2Key);
  }

  penalizeBacktrack(fromKey: string, toKey: string, prev2Key?: string | null): void {
    this.behavior.penalizeBacktrack(fromKey, toKey, prev2Key);
    for (const { behavior } of this.learningCollectors.values()) behavior.penalizeBacktrack(fromKey, toKey, prev2Key);
  }

  recordHover(targetId: string, dwellMs: number, label?: string): boolean {
    return this.behavior.recordHover(targetId, dwellMs, label);
  }

  stats(): BrainStats {
    const searchParams = this.neuralSearch.net.paramCount;
    const layoutParams = this.neuralLayout.net.paramCount;
    return {
      searchParams,
      layoutParams,
      totalParams: searchParams + layoutParams,
      searchSteps: this.neuralSearch.net.step,
      layoutSteps: this.neuralLayout.net.step,
      searchLoss: this.neuralSearch.net.emaLoss,
      layoutLoss: this.neuralLayout.net.emaLoss,
      searchReplay: this.neuralSearch.replaySize(),
      layoutReplay: this.neuralLayout.replaySize(),
      searchGate: this.neuralSearch.gate(),
      layoutGate: this.neuralLayout.gate(),
      episodes: this.memory.size(),
      behavior: this.behavior.summary(),
      queryMemory: this.queryMemory.summary(),
    };
  }

  proposeLayout(manifest: AtomManifest, ctx: ContextVector, viewport: Viewport): LayoutProposal {
    return this.layout.propose(manifest, ctx, viewport, this.rng, this.mode, this.neuralLayout);
  }

  settle(
    manifest: AtomManifest,
    ctx: ContextVector,
    viewport: Viewport,
    genome: LayoutGenome,
    signals: RewardSignals,
  ): { reward: number; parts: Record<string, number> } {
    const out = this.reward.settle(manifest.entity.kind, signals);
    this.layout.reward(manifest, ctx, viewport, genome, out.reward, this.neuralLayout, this.rng);
    const sigTag = signals.locked
      ? "locked"
      : signals.reshuffle
        ? "reshuffle"
        : signals.expandedFolded && signals.expandedFolded.length > 0
          ? `expanded:${signals.expandedFolded[0]}`
          : signals.firstScreenHit
            ? "first_screen_hit"
            : "";
    if (sigTag) {
      this.memory.record({
        kind: "layout_feedback",
        entityKind: manifest.entity.kind,
        label: manifest.entity.label,
        signal: sigTag,
        reward: out.reward,
      });
    }
    return out;
  }

  setMode(mode: ExploreMode): void {
    this.mode = mode;
  }

  /** 「重置已学习惯」：全部统计后验、神经网络权重、回放缓冲与情景记忆一并清零。 */
  resetHabits(): void {
    this.search.reset();
    this.transitions.reset();
    this.layout.reset();
    this.reward.reset();
    this.neuralSearch.reset(this.rng);
    this.neuralLayout.reset(this.rng);
    this.memory.reset();
    this.behavior.reset();
    this.queryMemory.reset();
    for (const { behavior, transitions } of this.learningCollectors.values()) {
      behavior.reset();
      transitions.reset();
    }
  }

  setLearningCollection(enabled: boolean, saved?: unknown, channel: "cloud" | "debug" = "cloud"): void {
    if (!enabled) {
      this.learningCollectors.delete(channel);
      if (channel === "cloud") this.applyRemoteLearning([]);
      return;
    }
    const behavior = new BehaviorLearner();
    const transitions = new TransitionGraph();
    const safe = sanitizeLearningContribution(saved);
    if (safe) {
      behavior.load({ ...behavior.toJSON(), ...safe.behavior });
      transitions.load({ ...transitions.toJSON(), edges: safe.transitions });
    }
    this.learningCollectors.set(channel, { behavior, transitions });
  }

  learningContribution(channel: "cloud" | "debug" = "cloud"): LearningContribution | null {
    const collector = this.learningCollectors.get(channel);
    if (!collector) return null;
    return sanitizeLearningContribution({
      version: 1,
      behavior: collector.behavior.toJSON(),
      transitions: collector.transitions.toJSON().edges,
    });
  }

  applyRemoteLearning(snapshots: readonly unknown[]): void {
    const states = snapshots.map(sanitizeLearningContribution).filter(state => state !== null);
    this.behavior.setRemoteLearning(states.map(state => state.behavior));
    this.transitions.setRemoteLearning(states.map(state => state.transitions));
  }

  snapshot(): PilotState {
    return {
      version: 1,
      mode: this.mode,
      search: this.search.toJSON(),
      transitions: this.transitions.toJSON(),
      layout: this.layout.toJSON(),
      reward: this.reward.toJSON(),
      neural: {
        search: this.neuralSearch.toJSON(),
        layout: this.neuralLayout.toJSON(),
      },
      memory: this.memory.toJSON(),
      behavior: this.behavior.toJSON(),
      queryMemory: this.queryMemory.toJSON(),
    };
  }

  restore(state: PilotState): void {
    this.mode = state.mode;
    this.search.load(state.search);
    this.transitions.load(state.transitions);
    this.layout.load(state.layout);
    this.reward.load(state.reward);
    this.neuralSearch.load(state.neural?.search);
    this.neuralLayout.load(state.neural?.layout);
    this.memory.load(state.memory);
    this.behavior.load(state.behavior);
    this.queryMemory.load(state.queryMemory);
  }

  exportDna(): string {
    return exportDna(this.snapshot());
  }

  importDna(text: string): void {
    this.restore(importDna(text));
  }
}
