import type { ChoiceResult, ContextVector, DecisionEngine, DecisionOption } from "../types.ts";
import type { Rng } from "../rng.ts";
import type { SearchRanker } from "../search.ts";

/**
 * System 0 引擎：< 1ms 的本地统计实现。
 * noul / score 需要真正的语义判断，Stage 0 只给无信息先验——
 * Stage 1 接入 Jev / LLM2Jev / EmbeddingGemma 时换掉这两个方法即可，接口不变。
 */
export class System0Engine implements DecisionEngine {
  readonly id = "system0";

  private ranker: SearchRanker;
  private rng: Rng;

  constructor(ranker: SearchRanker, rng: Rng) {
    this.ranker = ranker;
    this.rng = rng;
  }

  async choice(ctx: ContextVector, prompt: string, options: DecisionOption[]): Promise<ChoiceResult[]> {
    const ranked = this.ranker.rank(prompt, options, ctx, this.rng);
    const top = ranked[0]?.score ?? 0;
    const exps = ranked.map((r) => Math.exp((r.score - top) * 2));
    const total = exps.reduce((a, b) => a + b, 0) || 1;
    return ranked.map((r, i) => ({ id: r.id, prob: exps[i]! / total }));
  }

  async noul(): Promise<{ probTrue: number }> {
    return { probTrue: 0.5 };
  }

  async score(_ctx: ContextVector, _statement: string, levels: number): Promise<{ expected: number; dist: number[] }> {
    const n = Math.max(1, Math.floor(levels));
    return { expected: (n - 1) / 2, dist: new Array<number>(n).fill(1 / n) };
  }
}
