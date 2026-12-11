import assert from "node:assert/strict";
import test from "node:test";
import { BehaviorLearner, PilotBrain } from "../src/index.ts";

test("BehaviorLearner classifies quickBounce, calmRead, searchJitter, and atomAttention", () => {
  const b = new BehaviorLearner();
  const t0 = 1_700_000_000_000;

  const vBounce = b.recordVisit(
    {
      entityKey: "course:c1",
      label: "微积分",
      bucketKey: "course:active",
      dwellMs: 1100,
      interacted: false,
      pathPx: 80,
      pointerReversals: 1,
      scrollPx: 0,
      maxScrollDepth: 0.05,
      scrollReversals: 0,
      atomDwells: { notices: 200 },
    },
    t0,
  );
  assert.equal(vBounce.quickBounce, true);
  assert.equal(vBounce.calmRead, false);
  assert.equal(vBounce.searchJitter, false);

  const vCalm = b.recordVisit(
    {
      entityKey: "course:c2",
      label: "数据结构",
      bucketKey: "course:active",
      dwellMs: 8200,
      interacted: true,
      pathPx: 420,
      pointerReversals: 2,
      scrollPx: 360,
      maxScrollDepth: 0.65,
      scrollReversals: 1,
      atomDwells: { files: 4200, homework: 1400 },
    },
    t0 + 10_000,
  );
  assert.equal(vCalm.quickBounce, false);
  assert.equal(vCalm.calmRead, true);
  assert.equal(vCalm.searchJitter, false);
  assert.equal(vCalm.topAtomId, "files");

  const vJitter = b.recordVisit(
    {
      entityKey: "course:c2",
      label: "数据结构",
      bucketKey: "course:active",
      dwellMs: 6000,
      interacted: false,
      pathPx: 1400,
      pointerReversals: 8,
      scrollPx: 900,
      maxScrollDepth: 0.9,
      scrollReversals: 4,
      atomDwells: { files: 1000 },
    },
    t0 + 20_000,
  );
  assert.equal(vJitter.searchJitter, true);
  assert.equal(vJitter.calmRead, false);

  const att = b.atomAttention("course:active");
  assert.equal(att.visits, 3);
  assert.equal(att.weights.files, 1);
  assert.ok(att.weights.homework > 0 && att.weights.homework < 0.5);
  assert.equal(att.weights.notices, undefined);
});

test("BehaviorLearner tracks 1st and 2nd order Markov chains, backtrack penalties, and hover threshold", () => {
  const b = new BehaviorLearner();
  const t0 = 1_700_000_000_000;

  assert.equal(b.recordHover("hub:washer", 300, "宿舍洗衣机", t0), false);
  assert.equal(b.recordHover("hub:washer", 680, "宿舍洗衣机", t0 + 500), true);

  b.recordStep("hub:courses", "course:c2", null, { fromLabel: "课程", toLabel: "数据结构" }, t0 + 1000);
  b.recordStep("course:c2", "homework:h1", "hub:courses", { fromLabel: "数据结构", toLabel: "PA3" }, t0 + 2000);
  b.recordStep("schedule:today", "course:c2", null, { fromLabel: "课表", toLabel: "数据结构" }, t0 + 3000);
  b.recordStep("course:c2", "cloud_node:r1", "schedule:today", { fromLabel: "数据结构", toLabel: "课件库" }, t0 + 4000);

  const fromCourses = b.predictNext("course:c2", "hub:courses", 4, t0 + 5000);
  assert.equal(fromCourses[0]?.id, "homework:h1");
  assert.equal(fromCourses[0]?.order, 2);

  const fromSchedule = b.predictNext("course:c2", "schedule:today", 4, t0 + 5000);
  assert.equal(fromSchedule[0]?.id, "cloud_node:r1");
  assert.equal(fromSchedule[0]?.order, 2);

  b.recordStep("course:c2", "card:card-main", "hub:courses", { fromLabel: "数据结构", toLabel: "校园卡" }, t0 + 6000);
  const before = b.predictNext("course:c2", "hub:courses", 4, t0 + 6500).find((x) => x.id === "card:card-main")?.prob ?? 0;
  b.penalizeBacktrack("course:c2", "card:card-main", "hub:courses", t0 + 7000);
  const after = b.predictNext("course:c2", "hub:courses", 4, t0 + 7100).find((x) => x.id === "card:card-main")?.prob ?? 0;
  assert.ok(after < before, `expected backtrack to reduce prob (${after} < ${before})`);

  const affStep = b.ambientAffinity("homework:h1", "course:c2", "hub:courses", t0 + 7200);
  assert.equal(affStep.fromStep, true);
  assert.ok(affStep.score > 0.2);

  const affHover = b.ambientAffinity("hub:washer", null, null, t0 + 7200);
  assert.equal(affHover.fromStep, false);
  assert.ok(affHover.score > 0);
});

test("PilotBrain integrates recordVisit into layout learning and snapshot/restore round-trip", () => {
  const brain = new PilotBrain();
  const manifest = {
    entity: { kind: "card", id: "card-main", label: "校园卡" },
    stateBucket: "active",
    atoms: [
      { id: "title", type: "TextHero", minW: 200, minH: 60, variants: ["standard"], props: { title: "校园卡" }, essential: true },
      { id: "tx", type: "ItemStream", minW: 240, minH: 140, variants: ["standard"], props: { items: [] } },
    ],
  };
  const ctx = {
    key: "card:active",
    values: new Array(21).fill(0),
    timeBucket: "noon",
    weekday: 5,
    hour: 12,
  };
  const viewport = { width: 1200, height: 800, gap: 16 };
  const resolved = brain.proposeLayout(manifest, ctx, viewport);
  brain.recordStep("start:void", "card:card-main", null, { fromLabel: "开始", toLabel: "校园卡" });
  brain.recordHover("hub:classrooms", 900, "空教室");
  const verdict = brain.recordVisit(manifest, ctx, viewport, resolved.genome, {
    entityKey: "card:card-main",
    label: "校园卡",
    bucketKey: "card:active",
    dwellMs: 6200,
    interacted: true,
    pathPx: 320,
    pointerReversals: 1,
    scrollPx: 210,
    maxScrollDepth: 0.5,
    scrollReversals: 0,
    atomDwells: { tx: 3100 },
  });
  assert.equal(verdict.calmRead, true);

  const snap = brain.snapshot();
  const restored = new PilotBrain();
  restored.restore(snap);
  assert.ok(restored.stats().layoutSteps >= 1);
  const summary = restored.stats().behavior;
  assert.equal(summary.visits, 1);
  assert.equal(summary.calmReads, 1);
  assert.equal(summary.danmakuHovers, 1);
  assert.equal(summary.uniqueStepEdges, 1);
  assert.equal(summary.pathPx, 320);
  assert.equal(summary.topChains[0]?.to, "校园卡");
});
