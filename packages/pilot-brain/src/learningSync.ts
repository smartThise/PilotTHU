import type { BehaviorState, EntityDwellEntry, StepWeight } from "./behavior.ts";
import type { TransitionEdgeState } from "./state.ts";

export interface LearningContribution {
  version: 1;
  behavior: Pick<BehaviorState, "entityDwell" | "steps1" | "steps2">;
  transitions: Record<string, TransitionEdgeState>;
}

const ENTITY = /^(?:hub|course|homework|schedule|card):[\w-]{1,128}$/;
const validEntity = (id: string) => ENTITY.test(id);
const bounded = (v: unknown, limit = 1_000_000_000) =>
  typeof v === "number" && Number.isFinite(v) ? Math.max(0, Math.min(limit, v)) : 0;
const timestamp = (v: unknown) => bounded(v, Date.now() + 60_000);
function entries(input: unknown) {
  return input && typeof input === "object" && !Array.isArray(input) ? Object.entries(input) : [];
}
const joined = (value: string, separator: string) => {
  const ids = value.split(separator);
  return ids.length === 2 && ids.every(validEntity);
};

export function sanitizeLearningContribution(value: unknown): LearningContribution | null {
  if (!value || typeof value !== "object" || (value as { version?: unknown }).version !== 1) return null;
  const raw = value as Partial<LearningContribution>;
  const dwell = Object.fromEntries(entries(raw.behavior?.entityDwell).filter(([key]) => validEntity(key)).slice(0, 120).flatMap(([key, item]) => {
    if (!item || typeof item !== "object") return [];
    const safe: EntityDwellEntry = {
      visits: bounded(item.visits), emaMs: bounded(item.emaMs, 30 * 60_000), totalMs: bounded(item.totalMs),
      bounces: bounded(item.bounces), calmReads: bounded(item.calmReads), lastAt: timestamp(item.lastAt),
    };
    return safe.visits ? [[key, safe]] : [];
  }));
  const steps = (source: unknown, secondOrder = false): Record<string, Record<string, StepWeight>> =>
    Object.fromEntries(entries(source).filter(([key]) => secondOrder ? joined(key, "=>") : validEntity(key)).slice(0, 120)
      .map(([key, row]) => [key, Object.fromEntries(entries(row).filter(([id, entry]) => validEntity(id) && entry && typeof entry === "object").slice(0, 16)
        .map(([id, entry]) => [id, { w: bounded(entry.w, 10_000), at: timestamp(entry.at) }]))]));
  const transitions = Object.fromEntries(entries(raw.transitions).filter(([key, edge]) => joined(key, "\u0001") && edge && typeof edge === "object").slice(0, 120)
    .map(([key, edge]) => [key, {
      updatedAt: timestamp(edge.updatedAt),
      counts: Object.fromEntries(entries(edge.counts).filter(([id]) => validEntity(id)).slice(0, 16).map(([id, count]) => [id, bounded(count, 10_000)])),
    }]));
  return { version: 1, behavior: { entityDwell: dwell, steps1: steps(raw.behavior?.steps1), steps2: steps(raw.behavior?.steps2, true) }, transitions };
}
