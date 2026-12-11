import assert from "node:assert/strict";
import test from "node:test";
import { BehaviorLearner, PilotBrain, QueryMemory, buildContext } from "../src/index.ts";

const DAY_MS = 86_400_000;

test("QueryMemory distills clicked pick for instant recall and decays when unclicked or abandoned", () => {
  const qm = new QueryMemory();
  const t0 = 1_700_000_000_000;

  qm.recordPick("DSA", "course:opaque-1", ["course:opaque-1", "hub:all"], { fromModel: true, label: "数据结构" }, t0);
  const immediate = qm.lookup("dsa", t0 + 1000);
  assert.equal(immediate[0]?.id, "course:opaque-1");
  assert.equal(immediate[0]?.fastHit, true);

  // Abandoning after seeing results demotes fastHit right away, and repeated ignores forget it
  qm.recordAbandon("DSA", ["course:opaque-1", "hub:all"], 0.5, t0 + 5000);
  const afterOneAbandon = qm.lookup("DSA", t0 + 6000);
  assert.equal(afterOneAbandon[0]?.fastHit, false);

  qm.recordAbandon("DSA", ["course:opaque-1"], 0.5, t0 + 10_000);
  qm.recordAbandon("DSA", ["course:opaque-1"], 0.5, t0 + 15_000);
  assert.equal(qm.lookup("DSA", t0 + 16_000).length, 0);
  assert.ok(qm.suppressionOf("DSA", "hub:all", t0 + 16_000) > 0.2);

  // Long-term inactivity (30d / 45d) fades fastHit and eventually forgets
  qm.recordPick("OS", "course:opaque-2", ["course:opaque-2"], { fromModel: true, label: "操作系统" }, t0);
  assert.equal(qm.lookup("OS", t0 + 1000)[0]?.fastHit, true);
  assert.equal(qm.lookup("OS", t0 + 30 * DAY_MS)[0]?.fastHit, false);
  assert.equal(qm.lookup("OS", t0 + 45 * DAY_MS).length, 0);
});

test("QueryMemory quick-back unlearns misclicks immediately while calm-read reinforces", () => {
  const qm = new QueryMemory();
  const t0 = 1_700_000_000_000;

  qm.recordPick("mail", "hub:mail", ["hub:mail"], { fromModel: true, label: "清华邮箱" }, t0);
  const c0 = qm.lookup("mail", t0 + 500)[0].confidence;
  qm.reinforce("mail", "hub:mail", 0.35, t0 + 6000);
  const c1 = qm.lookup("mail", t0 + 6500)[0].confidence;
  assert.ok(c1 > c0);

  qm.recordPick("oops", "hub:dorm", ["hub:dorm"], { fromModel: true, label: "宿舍电费" }, t0);
  assert.equal(qm.lookup("oops", t0 + 100)[0]?.fastHit, true);
  qm.penalizeQuickBack("oops", "hub:dorm", t0 + 1500);
  assert.equal(qm.lookup("oops", t0 + 2000).length, 0);
});

test("BehaviorLearner ambient neglect reduces affinity and hover warms it back up", () => {
  const b = new BehaviorLearner();
  const t0 = 1_700_000_000_000;
  b.recordHover("hub:washer", 1200, "宿舍洗衣机", t0);
  const before = b.ambientAffinity("hub:washer", null, null, t0 + 1000).score;
  const engaged = new Set(["hub:card"]);
  b.recordAmbientExposure(["hub:washer", "hub:card"], engaged, 0.9, t0 + 2000);
  const after = b.ambientAffinity("hub:washer", null, null, t0 + 3000).score;
  assert.ok(after < before, `expected neglect to lower ambient score (${after} < ${before})`);
});

test("PilotBrain snapshots QueryMemory and heals poisoned overflowing neural weights on restore", () => {
  const brain = new PilotBrain();
  const ctx = buildContext({ hour: 10, weekday: 3, deadlineHours: 24, viewport: "desktop", stateBucket: "other", prevKind: null });
  const items = [
    { id: "course:a", label: "数据结构" },
    { id: "hub:b", label: "空教室查询" },
  ];
  brain.click("自定义别名", items, ctx, "course:a", ["course:a", "hub:b"], { fromModel: true, label: "数据结构" });
  const snap = brain.snapshot();
  // Inject corrupted overflowing neural loss / weight simulating legacy broken localStorage
  snap.neural.search.net.emaLoss = 77313852495511.188;
  snap.neural.search.net.w3[0] = 9999;

  const restored = new PilotBrain();
  restored.restore(snap);
  assert.equal(restored.stats().searchLoss, null);
  assert.equal(restored.lookupQueryMemory("自定义别名")[0]?.id, "course:a");
  assert.equal(restored.lookupQueryMemory("自定义别名")[0]?.fastHit, true);

  restored.queryMemory.recordPick("pilotptr card", "text:loc-1", ["text:loc-1", "text:loc-2"], { label: "观畴园食堂" });
  const sum = restored.stats().queryMemory;
  assert.equal(sum.pointerLearned, 1);
  assert.equal(sum.topAliases.some((a) => a.query.startsWith("pilotptr")), false);
});
