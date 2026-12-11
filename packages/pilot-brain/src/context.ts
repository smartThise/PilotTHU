import type { ContextVector, RawContext } from "./types.ts";

/** 状态桶词表（one-hot 用；未知桶落到 other）。 */
export const STATE_BUCKETS = ["urgent_todo", "normal_todo", "graded", "active", "idle", "other"] as const;
/** 上一跳实体种类词表。 */
export const ENTITY_KINDS = ["homework", "course", "cloud_node", "card", "schedule", "capability"] as const;

/** 2+2+1+1+1+2+6+6 = 21 维 */
export const CONTEXT_DIM = 9 + STATE_BUCKETS.length + ENTITY_KINDS.length;

export function buildContext(raw: RawContext): ContextVector {
  const hour = ((raw.hour % 24) + 24) % 24;
  const weekday = ((raw.weekday % 7) + 7) % 7;
  const values: number[] = [];
  values.push(Math.sin((hour / 24) * 2 * Math.PI), Math.cos((hour / 24) * 2 * Math.PI));
  values.push(Math.sin((weekday / 7) * 2 * Math.PI), Math.cos((weekday / 7) * 2 * Math.PI));
  values.push(weekday === 0 || weekday === 6 ? 1 : 0);
  const hasDeadline = raw.deadlineHours !== null && Number.isFinite(raw.deadlineHours);
  values.push(hasDeadline ? Math.log1p(Math.max(0, raw.deadlineHours as number)) / Math.log1p(168) : 0);
  values.push(hasDeadline ? 1 : 0);
  values.push(raw.viewport === "mobile" ? 1 : 0, raw.viewport === "desktop" ? 1 : 0);
  const bucketIdx = (STATE_BUCKETS as readonly string[]).indexOf(raw.stateBucket);
  for (let i = 0; i < STATE_BUCKETS.length; i++) values.push(i === bucketIdx ? 1 : 0);
  const kindIdx = raw.prevKind ? (ENTITY_KINDS as readonly string[]).indexOf(raw.prevKind) : -1;
  for (let i = 0; i < ENTITY_KINDS.length; i++) values.push(i === kindIdx ? 1 : 0);
  return { ...raw, hour, weekday, values, dim: values.length };
}

/** 空闲态/无历史时的冷启动上下文。 */
export function defaultContext(partial: Partial<RawContext> = {}): ContextVector {
  const now = new Date();
  return buildContext({
    hour: now.getHours() + now.getMinutes() / 60,
    weekday: now.getDay(),
    deadlineHours: null,
    viewport: "desktop",
    stateBucket: "other",
    prevKind: null,
    ...partial,
  });
}
