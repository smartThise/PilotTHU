import assert from "node:assert/strict";
import test from "node:test";
import {
  PilotBrain,
  buildContext,
  computeBalanceUrgency,
  computeDeadlineUrgency,
  layoutAmbientDanmaku,
  rankAmbientDanmaku,
} from "../src/index.ts";

const SAMPLE = [
  { id: "a-hw1", targetId: "homework:h1", category: "deadline", text: "数据结构 PA3 剩 5 小时截止", urgency: computeDeadlineUrgency(5, false), prior: 0.5 },
  { id: "a-hw2", targetId: "homework:h2", category: "deadline", text: "线性代数 第五次作业 2 天后截止", urgency: computeDeadlineUrgency(52, false), prior: 0.45 },
  { id: "a-route", targetId: "hub:trace", category: "route", text: "前往 三教 2102", urgency: 0.72, prior: 0.48 },
  { id: "a-cls", targetId: "course:c1", category: "class", text: "数据结构 今天 09:50 三教 2102", urgency: 0.75, prior: 0.5 },
  { id: "a-card", targetId: "card:main", category: "balance", text: "校园卡余额 ¥18.50", urgency: computeBalanceUrgency(18.5), prior: 0.44 },
  { id: "a-wash", targetId: "hub:washer", category: "washer", text: "紫荆 2 号楼 3 台洗衣机空闲", urgency: 0.4, prior: 0.4 },
  { id: "a-room", targetId: "hub:classrooms", category: "classroom", text: "六教 6A201 等空教室空闲", urgency: 0.36, prior: 0.4 },
  { id: "a-cloud", targetId: "cloud_node:f1", category: "cloud", text: "02 线性表.pdf", urgency: 0.22, prior: 0.32 },
  { id: "a-book", targetId: "hub:bookings", category: "service", text: "图书馆座位与研讨间预约", urgency: 0.24, prior: 0.34 },
  { id: "a-exam", targetId: "hub:exams", category: "exam", text: "考试安排与考场倒计时", urgency: 0.26, prior: 0.34 },
  { id: "a-gpa", targetId: "hub:report", category: "service", text: "成绩单与 GPA", urgency: 0.14, prior: 0.26 },
  { id: "a-news", targetId: "hub:news", category: "notice", text: "校园新闻与教务公告", urgency: 0.14, prior: 0.24 },
];

test("ambient ranking fuses urgency, neural/bandit learning, and LLM probability", () => {
  const brain = new PilotBrain({ seed: "ambient-test" });
  const ctx = buildContext({ hour: 21, weekday: 4, deadlineHours: 5, viewport: "desktop", stateBucket: "other", prevKind: null });
  const opts = SAMPLE.map((c) => ({ id: c.targetId, label: c.text, prior: c.prior }));

  const cold = rankAmbientDanmaku(SAMPLE, brain.rank("", opts, ctx), new Map(), 21, { limit: 12 });
  assert.equal(cold[0]?.id, "a-hw1", "imminent 5h deadline should rank first on cold start");
  assert.equal(cold[0]?.tier, "near");
  assert.equal(cold[0]?.urgentPulse, true);

  const washBefore = cold.find((x) => x.id === "a-wash").score;
  /* 反复点击洗衣机弹幕驱动真实 MicroMlp 反传 + Bandit 更新 */
  for (let i = 0; i < 12; i++) {
    brain.click("", opts, ctx, "hub:washer", cold.map((x) => x.targetId));
  }
  const learned = rankAmbientDanmaku(SAMPLE, brain.rank("", opts, ctx), new Map(), 21, { limit: 12 });
  const washAfterLearn = learned.find((x) => x.id === "a-wash").score;
  assert.ok(washAfterLearn > washBefore, `expected learned washer score (${washAfterLearn}) > cold (${washBefore})`);

  /* 本地模型进一步抬升空教室显著度 */
  const withLlm = rankAmbientDanmaku(SAMPLE, brain.rank("", opts, ctx), new Map([["a-room", 0.95]]), 21, { limit: 12 });
  const roomBefore = learned.find((x) => x.id === "a-room");
  const roomAfter = withLlm.find((x) => x.id === "a-room");
  assert.ok(roomAfter.score > roomBefore.score + 0.3);
  assert.equal(roomAfter.reason, "模型");
});

test("ambient stationary layout stays inside viewport with zero overlaps and clear center sanctuary", () => {
  const ranked = rankAmbientDanmaku(SAMPLE, [], new Map(), 20, { limit: 12 });
  const W = 1240;
  const H = 820;
  const placed = layoutAmbientDanmaku(ranked, { width: W, height: H });
  assert.ok(placed.length >= 10, `expected >=10 placed items on 1240x820, got ${placed.length}`);

  const cx = W / 2;
  const cy = (H - H * 0.14) / 2;
  const sanctuary = { x: cx - 296, y: cy - 134, w: 592, h: 262 };

  for (let i = 0; i < placed.length; i++) {
    const a = placed[i];
    assert.ok(a.x >= 0 && a.y >= 0 && a.x + a.width <= W && a.y + a.height <= H, `out of bounds: ${a.id}`);
    const hitsCenter = !(
      a.x + a.width <= sanctuary.x ||
      sanctuary.x + sanctuary.w <= a.x ||
      a.y + a.height <= sanctuary.y ||
      sanctuary.y + sanctuary.h <= a.y
    );
    assert.equal(hitsCenter, false, `${a.id} intersects center sanctuary`);
    for (let j = i + 1; j < placed.length; j++) {
      const b = placed[j];
      const overlap = !(
        a.x + a.width <= b.x ||
        b.x + b.width <= a.x ||
        a.y + a.height <= b.y ||
        b.y + b.height <= a.y
      );
      assert.equal(overlap, false, `${a.id} overlaps ${b.id}`);
    }
  }
});

test("deadline urgency curve decays stale overdue items", () => {
  assert.ok(computeDeadlineUrgency(3, false) > computeDeadlineUrgency(36, false));
  assert.ok(computeDeadlineUrgency(36, false) > computeDeadlineUrgency(-240, false));
  assert.ok(computeDeadlineUrgency(10, true) < 0.05);
});
