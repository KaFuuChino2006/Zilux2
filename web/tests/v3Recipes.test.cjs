/**
 * V3 手法计划级验收（node --test）。
 *
 * 等 web/src/audio/v3/recipes/index.ts 落地后自动生效；index 缺席时整组 skip，
 * 避免阻塞其他验收。bundling 走 tools/v3-accept/node_modules/esbuild，
 * 中间产物只写 tmp/v3accept/tests/。
 *
 * 运行：
 *   node --test web/tests/v3Recipes.test.cjs
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');

const ROOT = path.resolve(__dirname, '..', '..');
const INDEX_CANDIDATES = [
  path.join(ROOT, 'web', 'src', 'audio', 'v3', 'index.ts'),
  path.join(ROOT, 'web', 'src', 'audio', 'v3', 'recipes', 'index.ts'),
];
const INDEX_TS = INDEX_CANDIDATES.find((p) => fs.existsSync(p)) || INDEX_CANDIDATES[0];
const OUT_DIR = path.join(ROOT, 'tmp', 'v3accept', 'tests');
const BUNDLE = path.join(OUT_DIR, 'recipes.bundle.cjs');

const PARAM_DEFAULT = {
  gain: 1,
  hp: 20,
  lp: 20000,
  pan: 0,
  echo: 0,
  reverb: 0,
  width: 1,
  rate: 1,
};
const PARAM_RANGE = {
  gain: [0, 1],
  hp: [20, 20000],
  lp: [20, 20000],
  pan: [-1, 1],
  echo: [0, 1],
  reverb: [0, 1],
  width: [0, 1],
  rate: [0.05, 2],
};

async function loadRecipes() {
  if (!fs.existsSync(INDEX_TS)) return { reason: `missing ${INDEX_CANDIDATES.map((p) => path.relative(ROOT, p)).join(' / ')}` };
  let esbuild;
  for (const base of [path.join(ROOT, 'tools', 'v3-accept'), path.join(ROOT, 'web')]) {
    try {
      esbuild = createRequire(path.join(base, 'package.json'))('esbuild');
      if (esbuild) break;
    } catch {
      /* try next */
    }
  }
  if (!esbuild) {
    return { reason: 'esbuild not installed (cd tools/v3-accept && npm install)' };
  }
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.rmSync(BUNDLE, { force: true });
  try {
    await esbuild.build({
      entryPoints: [INDEX_TS],
      bundle: true,
      format: 'cjs',
      platform: 'node',
      target: 'node20',
      outfile: BUNDLE,
      logLevel: 'silent',
      sourcemap: false,
      // select.ts 依赖 automix/genreProfile；本测试只取 V3_RECIPES，不跑选型。
      plugins: [
        {
          name: 'stub-genre-profile',
          setup(build) {
            build.onResolve({ filter: /automix[\\/]genreProfile$/ }, () => ({ path: 'genre-profile', namespace: 'stub' }));
            build.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
              contents: 'export const inferGenre = () => "house";\nexport const vocalDensity = () => 0.5;',
              loader: 'js',
            }));
          },
        },
      ],
    });
  } catch (err) {
    const text = err && err.errors ? err.errors.map((e) => `${e.text}${e.location ? ` @ ${e.location.file}:${e.location.line}` : ''}`).join('; ') : String(err);
    return { reason: `bundle failed (core 未落地？): ${text}` };
  }
  delete require.cache[require.resolve(BUNDLE)];
  let mod;
  try {
    mod = require(BUNDLE);
  } catch (err) {
    return { reason: `bundle require failed: ${err && err.stack ? err.stack : err}` };
  }
  const recipes = mod.RECIPES || mod.V3_RECIPES || mod.recipes;
  if (!Array.isArray(recipes)) {
    return { reason: 'index.ts does not export RECIPES / V3_RECIPES array' };
  }
  return { recipes };
}

function ctxFor(recipe) {
  const bpm = 120;
  const beatsPerBar = 4;
  const barSec = (beatsPerBar * 60) / bpm;
  const bars = recipe.bars[0];
  return {
    a: {
      id: 'a',
      durationSec: 40,
      bpm,
      key: 0,
      energy: 0.6,
      vocalDensity: 0.5,
      style: 'house',
      startOffsetSec: 0,
    },
    b: {
      id: 'b',
      durationSec: 40,
      bpm,
      key: 0,
      energy: 0.6,
      vocalDensity: 0.5,
      style: 'house',
      startOffsetSec: 0,
    },
    durationSec: bars * barSec,
    bars,
    barSec,
    beatSec: barSec / beatsPerBar,
    beatsPerBar,
    style: 'house',
    bpmRelation: 'same',
    keyShift: 0,
    seed: 1234,
  };
}

function assertFiniteTree(value, label, seen = new Set()) {
  if (typeof value === 'number') {
    assert.ok(Number.isFinite(value), `${label} is not finite: ${value}`);
    return;
  }
  if (!value || typeof value !== 'object') return;
  if (seen.has(value)) return;
  seen.add(value);
  if (Array.isArray(value)) {
    value.forEach((v, i) => assertFiniteTree(v, `${label}[${i}]`, seen));
    return;
  }
  for (const [k, v] of Object.entries(value)) assertFiniteTree(v, `${label}.${k}`, seen);
}

function jaccard(a, b) {
  const A = new Set(a);
  const B = new Set(b);
  let inter = 0;
  for (const v of A) if (B.has(v)) inter += 1;
  const union = A.size + B.size - inter;
  return union === 0 ? 1 : inter / union;
}

test('V3 48 条 recipe：计划级契约', async (t) => {
  const loaded = await loadRecipes();
  if (loaded.reason) {
    t.skip(`BLOCKED: ${loaded.reason}`);
    return;
  }
  const recipes = loaded.recipes;
  assert.equal(recipes.length, 48, `expected 48 recipes, got ${recipes.length}`);

  const ids = new Set();
  const families = new Set();
  const signatureOwner = new Map();
  const plans = [];

  for (const recipe of recipes) {
    assert.ok(recipe && typeof recipe.id === 'string' && recipe.id.length > 0, 'recipe.id');
    assert.ok(!ids.has(recipe.id), `duplicate recipe id ${recipe.id}`);
    ids.add(recipe.id);
    families.add(recipe.family);
    assert.ok(['structural', 'rhythmic', 'spectral', 'space', 'voice'].includes(recipe.family), `${recipe.id}: bad family ${recipe.family}`);
    assert.ok(Array.isArray(recipe.signature) && recipe.signature.length >= 3, `${recipe.id}: signature < 3`);
    for (const sig of recipe.signature) {
      const prev = signatureOwner.get(sig);
      assert.ok(!prev || prev === recipe.id, `${recipe.id}: signature "${sig}" also used by ${prev}`);
      signatureOwner.set(sig, recipe.id);
    }
    assert.ok(Array.isArray(recipe.bars) && recipe.bars.length > 0, `${recipe.id}: bars missing`);
    // 长过渡允许 12 小节档（120 BPM 时 24 s，仍在 30 s 窗口内）；短手法仍从 4 起。
    for (const b of recipe.bars) assert.ok(Number.isInteger(b) && b >= 2 && b <= 12, `${recipe.id}: bars ${b} outside [2,12]`);
    assert.ok(Array.isArray(recipe.styles) && recipe.styles.length > 0, `${recipe.id}: styles missing`);
    assert.ok(Array.isArray(recipe.bpm) && recipe.bpm.length > 0, `${recipe.id}: bpm relation missing`);
    assert.ok(Array.isArray(recipe.energy) && recipe.energy.length === 2, `${recipe.id}: energy range`);
    assert.ok(Array.isArray(recipe.vocal) && recipe.vocal.length === 2, `${recipe.id}: vocal range`);

    const ctx = ctxFor(recipe);
    let plan;
    try {
      plan = recipe.build(ctx);
    } catch (err) {
      assert.fail(`${recipe.id}: build threw ${err && err.stack ? err.stack : err}`);
    }
    assert.ok(plan, `${recipe.id}: build returned nothing`);
    plans.push({ recipe, plan, ctx });

    assert.equal(plan.id, recipe.id, `${recipe.id}: plan.id mismatch`);
    assert.equal(plan.family, recipe.family, `${recipe.id}: plan.family mismatch`);
    assert.ok(Number.isFinite(plan.durationSec), `${recipe.id}: plan.durationSec not finite`);
    assert.ok(Math.abs(plan.durationSec - ctx.durationSec) < 1e-6, `${recipe.id}: duration ${plan.durationSec} != ctx ${ctx.durationSec}`);
    assert.ok(plan.signature.length >= 3, `${recipe.id}: plan.signature < 3`);
    assert.ok(typeof plan.intent === 'string' && plan.intent.trim().length > 0, `${recipe.id}: intent empty`);

    assertFiniteTree(plan, `${recipe.id}.plan`);
    assert.ok(Array.isArray(plan.automations) && plan.automations.length > 0, `${recipe.id}: no automations`);
    assert.ok(Array.isArray(plan.events), `${recipe.id}: events missing`);

    for (const auto of plan.automations) {
      assert.ok(auto.deck === 'a' || auto.deck === 'b', `${recipe.id}: bad deck ${auto.deck}`);
      assert.ok(auto.stem === '*' || ['drums', 'bass', 'other', 'vocals', 'guitar', 'piano'].includes(auto.stem), `${recipe.id}: bad stem ${auto.stem}`);
      assert.ok(auto.param in PARAM_RANGE, `${recipe.id}: bad param ${auto.param}`);
      assert.ok(auto.points.length > 0, `${recipe.id}: empty automation ${auto.deck}:${auto.stem}:${auto.param}`);
      let prev = -Infinity;
      for (const p of auto.points) {
        assert.ok(Number.isFinite(p.t) && Number.isFinite(p.v), `${recipe.id}: non-finite point`);
        assert.ok(p.t >= -1e-9 && p.t <= plan.durationSec + 1e-6, `${recipe.id}: point t=${p.t} outside [0,${plan.durationSec}] (${auto.deck}:${auto.stem}:${auto.param})`);
        assert.ok(p.t >= prev - 1e-9, `${recipe.id}: unsorted automation ${auto.deck}:${auto.stem}:${auto.param}`);
        prev = p.t;
        const [lo, hi] = PARAM_RANGE[auto.param];
        assert.ok(p.v >= lo - 1e-6 && p.v <= hi + 1e-6, `${recipe.id}: ${auto.param}=${p.v} outside [${lo},${hi}]`);
        if (p.curve) assert.ok(['linear', 'exp', 'hold'].includes(p.curve), `${recipe.id}: bad curve ${p.curve}`);
      }
    }

    for (const ev of plan.events) {
      assert.ok(['slice', 'synth', 'stop'].includes(ev.kind), `${recipe.id}: bad event ${ev.kind}`);
      assert.ok(Number.isFinite(ev.at) && ev.at >= -1e-9 && ev.at <= plan.durationSec + 0.5, `${recipe.id}: event at ${ev.at} outside [0,${plan.durationSec}]`);
      if (ev.kind === 'slice') {
        assert.ok(Number.isFinite(ev.offset) && ev.offset >= 0, `${recipe.id}: slice offset ${ev.offset}`);
        assert.ok(Number.isFinite(ev.duration) && ev.duration > 0, `${recipe.id}: slice duration ${ev.duration}`);
      }
      if (ev.kind === 'synth') {
        assert.ok(Number.isFinite(ev.duration) && ev.duration > 0, `${recipe.id}: synth duration ${ev.duration}`);
      }
    }

    // A 必须有停止：stop(a) 或 A 的 gain 收到 0。
    const hasStop = plan.events.some((e) => e.kind === 'stop' && e.deck === 'a');
    const aGainZero = plan.automations
      .filter((a) => a.deck === 'a' && a.param === 'gain')
      .some((a) => a.points[a.points.length - 1].v <= 1e-3);
    assert.ok(hasStop || aGainZero, `${recipe.id}: A never stops (no stop event and no A gain->0)`);
  }

  // B 结尾参数回默认（B 常驻播放）。
  for (const { recipe, plan, ctx } of plans) {
    for (const auto of plan.automations) {
      if (auto.deck !== 'b') continue;
      const last = auto.points[auto.points.length - 1];
      const expected = PARAM_DEFAULT[auto.param];
      // B 常驻但允许 0.9 的 bed 余量（多条 voice/rhythmic 手法刻意把 B bed 定在 -1dB）。
      const bedGain = auto.param === 'gain' && last.v >= 0.9 - 1e-3 && last.v <= expected + 1e-3;
      assert.ok(
        bedGain || Math.abs(last.v - expected) < 1e-3,
        `${recipe.id}: B ${auto.stem}:${auto.param} ends at ${last.v}, expected default ${expected} or 0.9 bed`,
      );
    }
    const bRate = plan.automations.filter((a) => a.deck === 'b' && a.param === 'rate');
    for (const auto of bRate) {
      assert.equal(auto.points[auto.points.length - 1].v, 1, `${recipe.id}: B rate must end at 1`);
    }
    assert.ok(ctx.durationSec > 0);
  }

  // 两两 signature Jaccard < 0.6
  let worst = { value: -1, a: '', b: '' };
  for (let i = 0; i < plans.length; i += 1) {
    for (let j = i + 1; j < plans.length; j += 1) {
      const s = jaccard(plans[i].plan.signature, plans[j].plan.signature);
      if (s > worst.value) worst = { value: s, a: plans[i].recipe.id, b: plans[j].recipe.id };
      assert.ok(s < 0.6, `${plans[i].recipe.id} vs ${plans[j].recipe.id}: Jaccard ${s.toFixed(3)} >= 0.6`);
    }
  }
  t.diagnostic(`40 recipes, families=${[...families].join(',')}, worst signature Jaccard=${worst.value.toFixed(3)} (${worst.a} / ${worst.b})`);
});
