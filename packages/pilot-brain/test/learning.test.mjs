import test from "node:test";
import assert from "node:assert/strict";
import {
  MemoryStore,
  PilotBrain,
  anneal,
  buildContext,
  importDna,
  isSinglePeak,
} from "../src/index.ts";

const CTX = buildContext({
  hour: 14,
  weekday: 3,
  deadlineHours: 20,
  viewport: "desktop",
  stateBucket: "normal_todo",
  prevKind: "course",
});
const VP = { width: 1440, height: 900 };

test("authorized device learning improves predictions without echoing another device's contribution", () => {
  const from = { kind: "hub", id: "courses", label: "课程" };
  const to = { kind: "course", id: "x", label: "题目中不应同步的标题" };
  const first = new PilotBrain();
  first.recordStep("hub:courses", "course:old");
  assert.equal(first.learningContribution(), null);
  first.setLearningCollection(true);
  first.recordStep("hub:courses", "course:x");
  first.recordTransition(from, from, "course:x");
  const contribution = first.learningContribution();
  assert.ok(contribution.behavior.steps1["hub:courses"]["course:x"]);
  assert.equal(contribution.behavior.steps1["hub:courses"]["course:old"], undefined);
  assert.equal(JSON.stringify(contribution).includes(to.label), false);

  const second = new PilotBrain();
  second.setLearningCollection(true);
  second.applyRemoteLearning([contribution]);
  assert.equal(second.behavior.predictNext("hub:courses")[0].id, "course:x");
  assert.equal(second.predictTransitions(from, from, [{ id: "course:y", label: "y" }, { id: "course:x", label: "x" }])[0].id, "course:x");
  assert.deepEqual(second.learningContribution().transitions, {});
  second.setLearningCollection(false);
  assert.deepEqual(second.behavior.predictNext("hub:courses"), []);
});

const HOMEWORK = {
  entity: { kind: "homework", id: "hw-1", label: "数据结构 PA3" },
  stateBucket: "normal_todo",
  atoms: [
    { id: "title", type: "TextHero", minW: 200, minH: 56, essential: true, props: {} },
    { id: "status", type: "StatusBadge", minW: 120, minH: 40, props: {} },
    { id: "countdown", type: "Countdown", minW: 140, minH: 48, props: {} },
    { id: "course", type: "EntityChip", minW: 140, minH: 44, props: {} },
    { id: "richdoc", type: "RichDoc", minW: 240, minH: 160, props: {} },
    { id: "attachments", type: "AttachmentRow", minW: 220, minH: 72, props: {} },
    { id: "composer", type: "TextComposer", minW: 240, minH: 140, props: {} },
    { id: "dropzone", type: "FileDropzone", minW: 220, minH: 120, essential: true, mutation: true, props: {} },
    { id: "receipt", type: "KeyValueGrid", minW: 180, minH: 72, props: {} },
    { id: "grade", type: "MetricTile", minW: 160, minH: 72, props: {} },
    { id: "comment", type: "RichDoc", minW: 200, minH: 96, props: {} },
  ],
  pairs: [["richdoc", "dropzone"], ["composer", "dropzone"]],
};

const avg = (a) => a.reduce((x, y) => x + y, 0) / Math.max(1, a.length);

function entropy(list) {
  const counts = new Map();
  for (const s of list) counts.set(s, (counts.get(s) ?? 0) + 1);
  let h = 0;
  for (const c of counts.values()) {
    const p = c / list.length;
    h -= p * Math.log2(p);
  }
  return h;
}

test("搜索：一致点击 20 次后目标排名上升", () => {
  const brain = new PilotBrain({ seed: "search" });
  const items = [
    { id: "hw-submit", label: "提交作业", prior: 0.4 },
    { id: "hw-view", label: "查看作业", prior: 0.6 },
    { id: "hw-grade", label: "修改作业", prior: 0.5 },
    { id: "course-files", label: "课程课件", prior: 0.5 },
  ];
  const ranks = [];
  for (let i = 0; i < 20; i++) {
    const ranked = brain.rank("作业", items, CTX);
    const ids = ranked.map((r) => r.id);
    brain.click("作业", items, CTX, "hw-submit", ids);
    ranks.push(ids.indexOf("hw-submit"));
  }
  const first = avg(ranks.slice(0, 5));
  const last = avg(ranks.slice(-5));
  assert.ok(last < first, `后 5 次平均名次 ${last} 应优于前 5 次 ${first}`);
  assert.ok(last <= 0.4, `收敛后应稳定在前排（实际 ${last}）`);
});

test("IFGO：Top-1 后验上升 + 半衰期衰减", () => {
  const brain = new PilotBrain({ seed: "ifgo" });
  const src = { kind: "homework", id: "hw-1", label: "PA3" };
  const ref = { kind: "course", id: "c-1", label: "数据结构" };
  const options = [
    { id: "files", label: "课件目录", prior: 0.4 },
    { id: "todo", label: "未交作业", prior: 0.3 },
    { id: "notice", label: "最新公告", prior: 0.2 },
    { id: "gitlab", label: "GitLab 仓库", prior: 0.1 },
  ];
  const now = Date.UTC(2026, 11, 10);
  const probs = [];
  for (let i = 0; i < 20; i++) {
    const t = now + i * 3_600_000;
    brain.recordTransition(src, ref, "files", t);
    const res = brain.predictTransitions(src, ref, options, t);
    assert.equal(res[0].id, "files");
    probs.push(res[0].prob);
  }
  assert.ok(avg(probs.slice(-5)) > avg(probs.slice(0, 5)) + 0.1, "后验应显著上升");
  assert.ok(isSinglePeak(brain.predictTransitions(src, ref, options, now + 20 * 3_600_000)), "20 次一致后应满足单峰直达");
  const far = now + 20 * 3_600_000 + 3 * 17 * 86_400_000;
  const decayed = brain.predictTransitions(src, ref, options, far);
  assert.ok(decayed[0].prob < probs[probs.length - 1], "三个半衰期后应回落");
});

test("布局学习：一致偏好 20 次后收敛，首屏命中与展开率上升", () => {
  const brain = new PilotBrain({ seed: "layout" });
  const hits = [];
  const folds = [];
  const sigs = [];
  for (let i = 0; i < 20; i++) {
    const p = brain.proposeLayout(HOMEWORK, CTX, VP);
    const r = p.rects.dropzone;
    const above = r.y + r.h / 2 <= VP.height;
    const gradeFolded = !!p.genome.fold.grade;
    hits.push(above ? 1 : 0);
    folds.push(gradeFolded ? 1 : 0);
    sigs.push(
      Object.keys(p.rects)
        .filter((id) => p.rects[id].y + p.rects[id].h / 2 <= VP.height)
        .sort()
        .join("|"),
    );
    brain.settle(HOMEWORK, CTX, VP, p.genome, {
      completedPrimary: above,
      firstScreenHit: above,
      expandedFolded: gradeFolded ? ["grade"] : [],
      ttfiMs: 1200,
    });
  }
  assert.ok(avg(hits.slice(-5)) >= avg(hits.slice(0, 5)), "首屏命中率不应下降");
  assert.ok(avg(hits.slice(-5)) > 0.4, `收敛后首屏命中应过半（实际 ${avg(hits.slice(-5))}）`);
  assert.ok(avg(folds.slice(-5)) <= avg(folds.slice(0, 5)), "折错惩罚应压低折叠率");
  const e1 = entropy(sigs.slice(0, 10));
  const e2 = entropy(sigs.slice(-10));
  assert.ok(e2 <= e1, `布局分布熵应下降（${e1.toFixed(3)} → ${e2.toFixed(3)}）`);
});

test("退火调度、应急降温与疯狂模式", () => {
  assert.deepEqual(anneal(1, "balanced", false), { beta: 1.2, lambda: 0.05 });
  assert.equal(anneal(10, "balanced", false).beta, 1.2 / Math.sqrt(10));
  assert.deepEqual(anneal(30, "balanced", false), { beta: 0.08, lambda: 0.7 });
  assert.equal(anneal(30, "balanced", true).beta, 0);
  assert.deepEqual(anneal(30, "crazy", false), { beta: 1.6, lambda: 0 });

  const brain = new PilotBrain({ seed: "urgent" });
  const urgent = brain.proposeLayout({ ...HOMEWORK, urgent: true }, CTX, VP);
  assert.equal(urgent.beta, 0, "DDL < 6h 必须强制 β = 0");
  brain.setMode("crazy");
  assert.equal(brain.proposeLayout(HOMEWORK, CTX, VP).beta, 1.6);
});

test("持久化：.pilotdna 导出导入、刷新恢复与重置", async () => {
  const brain = new PilotBrain({ seed: "dna" });
  const items = [
    { id: "a", label: "交作业", prior: 0.5 },
    { id: "b", label: "看云盘", prior: 0.5 },
  ];
  for (let i = 0; i < 6; i++) {
    const ranked = brain.rank("作业", items, CTX);
    brain.click("作业", items, CTX, "a", ranked.map((r) => r.id));
    const p = brain.proposeLayout(HOMEWORK, CTX, VP);
    brain.settle(HOMEWORK, CTX, VP, p.genome, { completedPrimary: true, ttfiMs: 900 + i * 10 });
  }
  const store = new MemoryStore();
  await store.save(brain.snapshot());

  const revived = new PilotBrain({ seed: "dna" });
  revived.restore((await store.load()));
  assert.deepEqual(revived.snapshot(), brain.snapshot(), "刷新后状态应完整恢复");

  const dna = brain.exportDna();
  const imported = new PilotBrain({ seed: "dna" });
  imported.importDna(dna);
  assert.deepEqual(imported.snapshot(), brain.snapshot());

  revived.resetHabits();
  const cleared = revived.snapshot();
  assert.deepEqual(Object.keys(cleared.search.mu), []);
  assert.deepEqual(Object.keys(cleared.layout.buckets), []);
  assert.deepEqual(Object.keys(cleared.transitions.edges), []);
  assert.equal(revived.proposeLayout(HOMEWORK, CTX, VP).visits, 1, "重置后回到野生探索期");

  assert.throws(() => importDna("这不是 JSON"), /pilotdna/);
  assert.throws(() => importDna(JSON.stringify({ state: { version: 2 } })), /学习状态/);
});
