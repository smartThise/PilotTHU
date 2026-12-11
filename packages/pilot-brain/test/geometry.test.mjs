import test from "node:test";
import assert from "node:assert/strict";
import {
  ATOM_TYPES,
  Rng,
  checkInvariants,
  ensureCoverage,
  legalizeBsp,
  mutateGenome,
  randomGenome,
  cloneGenome,
} from "../src/index.ts";

const VIEWPORTS = [
  { width: 1440, height: 900 },
  { width: 1024, height: 768 },
  { width: 390, height: 844 },
];
const OPTS = { gap: 14, pad: 16 };

function makeSpecs(k, rng) {
  const specs = [];
  for (let i = 0; i < k; i++) {
    specs.push({
      id: `atom-${i}`,
      type: ATOM_TYPES[i % ATOM_TYPES.length],
      minW: 120 + rng.int(8) * 20, // 120..260
      minH: 44 + rng.int(6) * 16, // 44..124
      essential: i % 4 === 0,
      mutation: i % 5 === 0,
      variants: ["compact", "standard", "hero"],
      props: {},
    });
  }
  return specs;
}

test("几何不变量：3 视口 × k=1..12 × 200 棵随机树全部合法", () => {
  const rng = new Rng("geometry");
  let checked = 0;
  for (const vp of VIEWPORTS) {
    for (let k = 1; k <= 12; k++) {
      const specs = makeSpecs(k, rng);
      for (let i = 0; i < 200; i++) {
        const genome = randomGenome(specs, rng);
        const layout = legalizeBsp(genome, specs, vp, OPTS);
        const problems = checkInvariants(layout, specs, vp, OPTS);
        assert.deepEqual(problems, [], `${vp.width}x${vp.height} k=${k} i=${i}: ${problems.join("; ")}`);
        assert.deepEqual(layout.violations, [], `${vp.width}x${vp.height} k=${k} i=${i} 出现最小尺寸违约`);
        checked += 1;
      }
    }
  }
  assert.equal(checked, 3 * 12 * 200);
});

test("窄屏最多两列并排（V 嵌套深度 ≤ 1）", () => {
  const rng = new Rng("narrow");
  const specs = makeSpecs(12, rng);
  const vp = { width: 390, height: 844 };
  for (let i = 0; i < 200; i++) {
    const layout = legalizeBsp(randomGenome(specs, rng), specs, vp, OPTS);
    const rects = Object.values(layout.rects);
    // 任一水平带上最多 2 个矩形 = 任何时刻最多两列并排
    const bands = new Set();
    for (const r of rects) {
      bands.add(r.y);
      bands.add(r.y + r.h);
    }
    for (const y of bands) {
      const covering = rects.filter((r) => r.y < y && r.y + r.h > y).length;
      assert.ok(covering <= 2, `y=${y} 上并排 ${covering} 个矩形（超过两列）`);
    }
    const left = Math.min(...rects.map((r) => r.x));
    const right = Math.max(...rects.map((r) => r.x + r.w));
    assert.ok(left >= 0 && right <= 390 + 0.5, "横向零溢出");
  }
});

test("纵轴超出视口时向下延展，横轴始终零溢出", () => {
  const rng = new Rng("tall");
  const specs = makeSpecs(12, rng);
  const layout = legalizeBsp(randomGenome(specs, rng), specs, { width: 1024, height: 300 }, OPTS);
  assert.ok(layout.contentHeight >= 300, "内容高度至少等于视口高度");
  for (const r of Object.values(layout.rects)) {
    assert.ok(r.x >= 0 && r.x + r.w <= 1024 + 0.5);
    assert.ok(r.y + r.h <= layout.contentHeight + 0.5);
  }
});

test("变异与补齐：原子集合不丢不重", () => {
  const rng = new Rng("mutate");
  const specs = makeSpecs(9, rng);
  const base = randomGenome(specs, rng);
  for (let i = 0; i < 200; i++) {
    const m = mutateGenome(base, specs, rng);
    const covered = ensureCoverage(m, specs, rng);
    assert.equal(new Set(covered.perm).size, covered.perm.length);
    assert.deepEqual([...covered.perm].sort(), specs.map((s) => s.id).sort());
  }
  // 故意丢掉一个原子：ensureCoverage 必须补回来
  const broken = cloneGenome(base);
  broken.perm = broken.perm.slice(1);
  const fixed = ensureCoverage(broken, specs, rng);
  assert.deepEqual([...fixed.perm].sort(), specs.map((s) => s.id).sort());
});

test("同种子可复现", () => {
  const specs = makeSpecs(7, new Rng("spec"));
  const a = legalizeBsp(randomGenome(specs, new Rng(42)), specs, VIEWPORTS[0], OPTS);
  const b = legalizeBsp(randomGenome(specs, new Rng(42)), specs, VIEWPORTS[0], OPTS);
  assert.deepEqual(a.rects, b.rects);
});
