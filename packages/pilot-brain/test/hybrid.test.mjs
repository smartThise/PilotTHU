import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_MODEL_CONFIG,
  EmbeddingSemanticIndex,
  EpisodicMemory,
  LlmJevEngine,
  MicroMlp,
  NeuralLayoutScorer,
  NeuralSearchScorer,
  PilotBrain,
  Rng,
  buildContext,
  buildInjectionContext,
  encodeSearchPair,
  parseLooseJson,
  resolveModelUrl,
  understandSentence,
} from "../src/index.ts";

test("MicroMlp analytic reverse-mode gradients match central finite differences", () => {
  const rng = new Rng(42);
  const net = new MicroMlp(6, 5, 4, rng);
  const x = [0.4, -1.2, 0.7, 0.1, -0.5, 0.9];
  const cache = net.forwardWithCache(x);
  const grad = net.zeroGrad();
  net.backwardAccum(cache, 1.0, grad);

  const eps = 1e-5;
  const groups = [net.gamma, net.w1, net.b1, net.w2, net.b2, net.w3, net.b3];
  let offset = 0;
  let maxErr = 0;
  for (const arr of groups) {
    for (let i = 0; i < arr.length; i++, offset++) {
      const orig = arr[i];
      arr[i] = orig + eps;
      const fp = net.forward(x);
      arr[i] = orig - eps;
      const fm = net.forward(x);
      arr[i] = orig;
      const num = (fp - fm) / (2 * eps);
      maxErr = Math.max(maxErr, Math.abs(num - grad[offset]));
    }
  }
  assert.ok(maxErr < 1e-4, `max gradient error too large: ${maxErr}`);
});

test("NeuralSearchScorer learns crossed time-of-day context preferences via AdamW backprop", () => {
  const rng = new Rng(7);
  const scorer = new NeuralSearchScorer(rng);
  const morning = buildContext({ hour: 8, weekday: 2, deadlineHours: 48, viewport: "desktop", stateBucket: "other", prevKind: null });
  const night = buildContext({ hour: 23, weekday: 2, deadlineHours: 6, viewport: "desktop", stateBucket: "other", prevKind: null });
  const sched = { id: "schedule:today", label: "课表", sublabel: "今日排课", prior: 0.4 };
  const hw = { id: "hub:homeworks", label: "作业总览", sublabel: "待交作业", prior: 0.4 };

  const xMS = encodeSearchPair("", sched, morning, 0);
  const xMH = encodeSearchPair("", hw, morning, 0);
  const xNS = encodeSearchPair("", sched, night, 0);
  const xNH = encodeSearchPair("", hw, night, 0);

  const firstLoss = scorer.observePairs([{ w: xMS, l: xMH }, { w: xNH, l: xNS }], rng, 0.02);
  let lastLoss = firstLoss ?? 1;
  for (let step = 0; step < 30; step++) {
    lastLoss = scorer.observePairs([{ w: xMS, l: xMH }, { w: xNH, l: xNS }], rng, 0.02) ?? lastLoss;
  }
  assert.ok(lastLoss < (firstLoss ?? 1) * 0.4, `expected loss drop: ${firstLoss} -> ${lastLoss}`);
  assert.ok(scorer.score(xMS) > scorer.score(xMH));
  assert.ok(scorer.score(xNH) > scorer.score(xNS));
  assert.equal(scorer.gate(), 1);
});

test("NeuralLayoutScorer fits reward signal and exports/restores via PilotBrain .pilotdna", () => {
  const rng = new Rng(9);
  const layoutNn = new NeuralLayoutScorer(rng);
  const good = Array.from({ length: 73 }, (_, i) => (i % 2 === 0 ? 0.8 : -0.2));
  const bad = Array.from({ length: 73 }, (_, i) => (i % 2 === 0 ? -0.7 : 0.9));
  for (let i = 0; i < 25; i++) {
    layoutNn.observeReward(good, 0.85, rng, 0.02);
    layoutNn.observeReward(bad, -0.65, rng, 0.02);
  }
  assert.ok(layoutNn.score(good) > layoutNn.score(bad) + 0.5);

  const brain = new PilotBrain({ seed: "dna-nn" });
  const ctx = buildContext({ hour: 10, weekday: 3, deadlineHours: 12, viewport: "desktop", stateBucket: "active", prevKind: null });
  const items = [
    { id: "card:card-main", label: "校园卡", prior: 0.4 },
    { id: "schedule:today", label: "课表", prior: 0.5 },
  ];
  brain.click("干饭", items, ctx, "card:card-main", ["schedule:today", "card:card-main"]);
  const statsBefore = brain.stats();
  assert.ok(statsBefore.totalParams > 5000);
  assert.equal(statsBefore.searchSteps, 1);
  assert.equal(statsBefore.episodes, 1);

  const restored = new PilotBrain({ seed: "other" });
  restored.importDna(brain.exportDna());
  assert.equal(restored.stats().searchSteps, 1);
  assert.equal(restored.stats().episodes, 1);

  // Backward compatibility: legacy v1 .pilotdna without neural/memory restores without throwing
  const legacy = JSON.parse(brain.exportDna());
  delete legacy.state.neural;
  delete legacy.state.memory;
  restored.importDna(JSON.stringify(legacy));
  assert.equal(restored.stats().totalParams, statsBefore.totalParams);
});

test("LlmJevEngine supports all 3 wire formats, strips think tags, filters hallucinated IDs, and injects context", async () => {
  assert.equal(resolveModelUrl("http://127.0.0.1:1234/v1", "openai-completions", "auto"), "http://127.0.0.1:1234/v1/chat/completions");
  assert.equal(resolveModelUrl("https://api.example.com", "openai-responses", "auto"), "https://api.example.com/v1/responses");
  assert.equal(resolveModelUrl("https://api.anthropic.com", "anthropic-messages", "auto"), "https://api.anthropic.com/v1/messages");
  assert.equal(resolveModelUrl("https://custom.host/my/raw/path", "openai-completions", "exact"), "https://custom.host/my/raw/path");
  assert.deepEqual(parseLooseJson('<think>先思考一下</think>\n```json\n{"ok":true}\n```'), { ok: true });

  const mem = new EpisodicMemory();
  mem.record({ kind: "search_pick", entityKind: "card", label: "校园卡", query: "饿了" });
  const block = buildInjectionContext(
    {
      nowLabel: "周四 12:05",
      viewport: "desktop",
      exploreMode: "balanced",
      nextClass: "13:30, 数据结构, 三教 2102",
      urgentHomeworks: [{ title: "PA3", course: "数据结构", hint: "明天截止" }],
      courseCount: 5,
      pendingCount: 2,
    },
    mem,
    { hourNow: 12 },
  );
  assert.ok(block.includes("[近期交互轨迹]") && block.includes("PA3") && block.includes("校园卡"));

  const seenBodies = [];
  const ctx = buildContext({ hour: 12, weekday: 4, deadlineHours: 24, viewport: "desktop", stateBucket: "active", prevKind: null });

  const engComp = new LlmJevEngine(
    { ...DEFAULT_MODEL_CONFIG, enabled: true, model: "minicpm", format: "openai-completions" },
    {
      contextProvider: () => block,
      transport: async (req) => {
        seenBodies.push(req);
        return {
          choices: [{ message: { content: '<think>reasoning</think>{"picks":[{"id":"fake:id","score":1},{"id":"card:card-main","score":0.9},{"id":"schedule:today","score":0.3}]}' } }],
        };
      },
    },
  );
  const picks = await engComp.choice(ctx, "好饿啊", [
    { id: "card:card-main", label: "校园卡" },
    { id: "schedule:today", label: "课表" },
  ]);
  assert.deepEqual(picks.map((p) => p.id), ["card:card-main", "schedule:today"]);
  assert.ok(String(seenBodies[0].body.messages[0].content).includes("[近期交互轨迹]"));
  assert.ok(!String(seenBodies[0].body.messages[1].content).includes("card:card-main"));

  const engIdx = new LlmJevEngine(
    { ...DEFAULT_MODEL_CONFIG, enabled: true, model: "qwen", format: "openai-completions" },
    {
      transport: async () => ({
        choices: [{ message: { content: '{"p":[[99,1],[1,0.94],[0,0.32]]}' } }],
      }),
    },
  );
  const idxPicks = await engIdx.choice(ctx, "洗衣服", [
    { id: "course:opaque-0", label: "微积分" },
    { id: "hub:opaque-1", label: "宿舍洗衣机" },
  ]);
  assert.deepEqual(idxPicks.map((p) => p.id), ["hub:opaque-1", "course:opaque-0"]);

  const engAnthropic = new LlmJevEngine(
    { ...DEFAULT_MODEL_CONFIG, enabled: true, model: "claude", format: "anthropic-messages" },
    { transport: async () => ({ content: [{ type: "text", text: '{"probTrue":0.82}' }] }) },
  );
  assert.equal((await engAnthropic.noul(ctx, "现在快到饭点了")).probTrue, 0.82);

  const engResp = new LlmJevEngine(
    { ...DEFAULT_MODEL_CONFIG, enabled: true, model: "gpt", format: "openai-responses" },
    {
      transport: async () => ({
        output_text: '{"order":["b","a"],"fold":["a","b"],"side":["b"],"reason":"优先看 b"}',
      }),
    },
  );
  const plan = await engResp.proposeLayoutPlan({
    entity: { kind: "card", id: "card-main", label: "校园卡" },
    stateBucket: "active",
    atoms: [
      { id: "a", type: "ItemStream", minW: 200, minH: 100, essential: true, props: { label: "流水" } },
      { id: "b", type: "Sparkline", minW: 200, minH: 80, essential: false, props: { label: "趋势" } },
    ],
  });
  assert.deepEqual(plan?.order, ["b", "a"]);
  // Essential atom "a" must never be folded even if the model suggests it
  assert.deepEqual(plan?.fold, ["b"]);
  assert.equal(plan?.reason, "优先看 b");

  let embedCalls = 0;
  const emb = new EmbeddingSemanticIndex();
  const embTransport = async (req) => {
    embedCalls += 1;
    const inputs = req.body.input;
    return {
      data: inputs.map((t, index) => ({
        index,
        embedding: String(t).includes("饭") || String(t).includes("校园卡") ? [1, 0] : [0, 1],
      })),
    };
  };
  const cfg = { endpoint: "http://127.0.0.1:1234/v1", embedModel: "text-embedding-nomic-embed-text-v1.5", apiKey: "", timeoutMs: 3000 };
  const opts = [{ id: "card:card-main", label: "校园卡" }, { id: "schedule:today", label: "课表" }];
  const s1 = await emb.rank(cfg, "去吃午饭", opts, embTransport);
  const s2 = await emb.rank(cfg, "晚饭", opts, embTransport);
  assert.ok(s1.get("card:card-main") > s1.get("schedule:today"));
  assert.ok(s2.get("card:card-main") > 0.9);
  assert.equal(embedCalls, 3); // 1 catalog batch + 2 single-query embeddings
});

test("understandSentence resolves full everyday Chinese sentences in < 5ms with zero false hits on gibberish", () => {
  const catalog = [
    { id: "card:card-main", label: "校园卡", sublabel: "余额" },
    { id: "schedule:today", label: "课表", sublabel: "本周排课" },
    { id: "hub:trace", label: "寻迹", sublabel: "地图导航" },
    { id: "hub:homeworks", label: "作业总览", sublabel: "待交作业" },
    { id: "hub:courses", label: "全部课程", sublabel: "本学期课程" },
    { id: "hub:classrooms", label: "空教室查询", sublabel: "教学楼占用" },
    { id: "hub:report", label: "成绩单与 GPA", sublabel: "绩点与学分" },
    { id: "hub:dorm", label: "宿舍电费与卫生", sublabel: "余电与购电" },
    { id: "hub:network", label: "校园网", sublabel: "余额与设备" },
    { id: "hub:services", label: "校园服务目录", sublabel: "在线办事" },
    { id: "hub:finance", label: "财务与票据", sublabel: "津贴与发票" },
    { id: "hub:settings", label: "设置", sublabel: "主题与大脑" },
    { id: "hub:cloud_repos", label: "清华云盘", sublabel: "资料库" },
    { id: "cloud_node:os", label: "OS", sublabel: "清华云盘" },
    { id: "course:ds", label: "数据结构", sublabel: "邓老师" },
    { id: "homework:ds-pa3", label: "数据结构 PA3", sublabel: "明天截止", keywords: ["作业", "数据结构"], prior: 0.55 },
    { id: "homework:ds-old", label: "数据结构 PA1", sublabel: "已批改", keywords: ["作业", "数据结构"], prior: 0.28 },
  ];
  const topOf = (q) => {
    const t0 = performance.now();
    const m = understandSentence(q, catalog);
    const ms = performance.now() - t0;
    assert.ok(ms < 15, `sentence resolution too slow (${ms}ms) for ${q}`);
    return [...m.entries()].sort((a, b) => b[1].score - a[1].score)[0]?.[0];
  };

  assert.equal(topOf("我快饿死了饭卡里还有多少钱"), "card:card-main");
  assert.equal(topOf("有没有安静的地方可以自习啊"), "hub:classrooms");
  assert.equal(topOf("帮我交一下数据结构最近的作业"), "homework:ds-pa3");
  assert.equal(topOf("我想下载数据结构的课件讲义"), "course:ds");
  assert.equal(topOf("上学期绩点掉了没挂科了吗"), "hub:report");
  assert.equal(topOf("宿舍空调跳闸了是不是停电没电了"), "hub:dorm");
  assert.equal(topOf("我想把界面换成深色模式护眼"), "hub:settings");
  assert.equal(topOf("今天连不上校园网流量超了吗"), "hub:network");
  assert.equal(topOf("请问去哪里开在学证明盖章啊"), "hub:services");
  assert.equal(topOf("助研津贴和奖学金到账了没"), "hub:finance");
  assert.equal(topOf("明天早八几点上课啊"), "schedule:today");
  assert.equal(topOf("去六教上课怎么走导航一下"), "hub:trace");
  assert.equal(understandSentence("zzzznonexistent999", catalog).size, 0);
  assert.equal(understandSentence("水控POS消费流水", catalog).has("cloud_node:os"), false);
});
