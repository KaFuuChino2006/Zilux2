'use strict';
// Run with: node --test web/tests/playerbarSettleCurve.test.cjs
// 播放条展开/收起：外壳与内部各段共用同一条缓动曲线，曲线必须单调、不得过冲/回弹。
// 维护者 2026-12-30：「我播放条在进行展开动画结束后，内容会左右微微抖动一会，修复掉」。
// 原因：--pb-settle-curve 是欠阻尼弹簧（峰值 1.0384、回摆 0.99853），且被 !important
// 套在 .playerbar 宽度和内部每一段几何上 —— 展开到 1.0 之后外壳与右侧内容还来回摆 ~430ms。
// 这里锁住契约：曲线值域 [0,1] 且单调不减，端点精确 0/1，外壳与内部同一时长、同一曲线。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const css = fs.readFileSync(path.join(__dirname, '..', 'src', 'styles', 'app.css'), 'utf8');

function parseSettleStops() {
  const match = css.match(/--pb-settle-curve:linear\(([^;]*)\);/);
  assert.ok(match, 'app.css 必须定义 --pb-settle-curve:linear(...)');
  const stops = match[1].split(',').map((part) => {
    const m = part.trim().match(/^(-?[\d.]+)\s+(-?[\d.]+)%$/);
    assert.ok(m, `无法解析 linear() 停靠点: "${part.trim()}"`);
    return { value: Number(m[1]), offset: Number(m[2]) };
  });
  return { stops, source: match[0] };
}

test('展开/收起缓动曲线单调、不过冲也不回摆（内容不会左右抖动）', () => {
  const { stops } = parseSettleStops();
  assert.ok(stops.length >= 20, '停靠点太少会失真');
  assert.equal(stops[0].value, 0, '0% 必须从 0 起步');
  assert.equal(stops[0].offset, 0);
  assert.equal(stops[stops.length - 1].value, 1, '100% 必须精确落到 1');
  assert.equal(stops[stops.length - 1].offset, 100);
  for (const { value, offset } of stops) {
    assert.ok(value >= 0 && value <= 1, `曲线在 ${offset}% 处越界（${value}）：过冲/回弹会把外壳和内容顶过头再甩回来`);
  }
  for (let i = 1; i < stops.length; i++) {
    assert.ok(stops[i].offset > stops[i - 1].offset, '停靠点必须按时间严格递增');
    assert.ok(stops[i].value >= stops[i - 1].value, `曲线在 ${stops[i].offset}% 处回落（${stops[i - 1].value} → ${stops[i].value}）：内容会反方向抖一下`);
  }
});

test('展开速度：前半程已接近到位，后半程只做柔和减速', () => {
  const { stops } = parseSettleStops();
  const at = (offset) => {
    let prev = stops[0];
    for (const stop of stops) {
      if (stop.offset === offset) return stop.value;
      if (stop.offset > offset) {
        const k = (offset - prev.offset) / (stop.offset - prev.offset);
        return prev.value + (stop.value - prev.value) * k;
      }
      prev = stop;
    }
    return 1;
  };
  assert.ok(at(30) >= 0.9, `30% 进度应已达 90% 以上（当前 ${at(30)}），保持原有的利落展开手感`);
  assert.ok(at(30) <= 1);
  assert.ok(at(100) === 1);
});

test('旧的欠阻尼弹簧数值不得回归', () => {
  assert.doesNotMatch(css, /1\.03840/, '过冲峰值的弹簧曲线会重新引入展开完成后的左右回摆');
  assert.doesNotMatch(css, /0\.99853/, '回摆谷值的弹簧曲线会重新引入展开完成后的左右回摆');
});

test('外壳与所有参与收放的内部段共用同一时长与同一曲线', () => {
  const rule = css.match(
    /\.app:not\(\.is-mini\):not\(\.is-mini-entering\):not\(\.is-mini-exiting\) \.playerbar,\s*\.app:not\(\.is-mini\):not\(\.is-mini-entering\):not\(\.is-mini-exiting\) \.playerbar :is\(([^)]*)\)\s*\{([^}]*)\}/,
  );
  assert.ok(rule, '必须存在外壳 + 内部几何共用缓动变量的规则');
  const members = rule[1].split(',').map((s) => s.trim());
  for (const part of ['.pb-cover', '.pb-artist', '.pb-meta', '.pb-progress', '.pb-extra', '.pb-controls .pb-btn', '.pb-actions .pb-btn']) {
    assert.ok(members.includes(part), `内部段 ${part} 必须与外壳同一条曲线`);
  }
  assert.match(rule[2], /transition-duration:\s*var\(--pb-settle-duration\)!important/);
  assert.match(rule[2], /transition-timing-function:\s*var\(--pb-settle-curve\)!important/);
});

test('播放键 scale 的兜底缓动也不得过冲', () => {
  const fallback = css.match(/scale var\(--pb-settle-duration,\s*\.6s\) var\(--pb-settle-curve,\s*cubic-bezier\(([^)]*)\)\)/);
  assert.ok(fallback, '播放键 scale 过渡应引用 --pb-settle-curve 并提供兜底');
  const [x1, y1, x2, y2] = fallback[1].split(',').map((n) => Number(n.trim()));
  assert.ok([x1, y1, x2, y2].every(Number.isFinite), '兜底 cubic-bezier 必须可解析');
  assert.ok(y1 >= 0 && y1 <= 1 && y2 >= 0 && y2 <= 1, `兜底 cubic-bezier 的 y 值必须在 [0,1]（当前 ${y1}, ${y2}）`);
});

test('减少动效时播放条收放不做长动画', () => {
  assert.match(
    css,
    /@media \(prefers-reduced-motion:reduce\)\s*\{\s*\.app \.playerbar \{animation: none!important\}[\s\S]{0,400}?transition-duration: var\(--motion-instant\)!important/,
  );
});

test('「原声」标签落在整数像素偏移上：独立合成层不再被播放条的小数左缘来回归整', () => {
  // 维护者 2026-12-30 追问「还是会有，特别是原声那个字，只是现在小了点幅度」：
  // 单调曲线消掉了整条壳体 26px 的回摆，但 .pb-stem-label 带 translateZ(0) 是独立合成层，
  // 合成器把「条左」和「标签相对条的偏移」分别 round 再相加；播放条宽度收放时左缘是
  // 小数且逐帧在变，居中得到的 631.75 会在相邻帧被归整成 632 / 631 来回跳（实测 ±1px）。
  // 只有标签横坐标是整数（相对条的偏移也是整数）时 round(条左)+round(标签-条左) 恒等于它。
  const defaultRule = css.match(/\.app:not\(\.is-mini,\.is-mini-entering,\.is-mini-exiting\) \.playerbar \.pb-actions \.pb-stem \.pb-stem-label\s*\{([^}]*)\}/);
  assert.ok(defaultRule, '必须有 .pb-stem-label 的默认定位规则');
  assert.match(defaultRule[1], /justify-self:\s*start/, '不能再用居中小数定位（631.75px）');
  const margin = defaultRule[1].match(/margin-left:\s*(\d+(?:\.\d+)?)px/);
  assert.ok(margin, '必须给出贴左的整数像素偏移');
  assert.ok(Number.isInteger(Number(margin[1])), `标签左偏移必须是整数像素（当前 ${margin[1]}px）`);
  assert.ok(Number(margin[1]) >= 8 && Number(margin[1]) <= 16, '偏移要让两字标签在 48px 胶囊里视觉居中');
  const expandedRule = css.match(/html\.is-pb-expanded \.app:not\(\.is-mini,\.is-mini-entering,\.is-mini-exiting\) \.playerbar \.pb-actions \.pb-stem \.pb-stem-label\s*\{([^}]*)\}/);
  assert.ok(expandedRule, '常驻展开态需要单独恢复居中');
  assert.match(expandedRule[1], /justify-self:\s*center/, '常驻展开态（有左右 11px 内边距）恢复居中');
  assert.match(expandedRule[1], /margin-left:\s*0/, '常驻展开态不能叠加左偏移');
  assert.match(css, /\.playerbar :is\(\.pb-stem-label,\.pb-time:first-child\)\s*\{\s*transform: translateZ\(0\);/, '标签仍保留独立栅格化');
});

test('左侧歌名块收放只做普通上下位移：不用弹性曲线，也不靠 max-height 裁字', () => {
  // 维护者 2026-12-30：「左侧歌曲名称不做弹性了，正常上下位移就行」。
  // 收起→展开时歌手行不再用 max-height 从 0 撑开（字被竖向裁切，像被拉伸），也不再套 --pb-settle-curve；
  // 改成歌手行常驻完整行高、整块 .pb-meta 用 relative top 上下平移半个歌手行（9.5px），走常规 ease-out。
  const artistBase = css.match(/html \.app:not\(\.is-mini\):not\(\.is-mini-entering\):not\(\.is-mini-exiting\) \.playerbar \.pb-leading \.pb-artist\s*\{([^}]*)\}/);
  assert.ok(artistBase, '缺少 .pb-artist 的普通位移基础规则');
  assert.match(artistBase[1], /max-height:\s*none/, '歌手行不再靠 max-height 裁切展开');
  assert.match(artistBase[1], /line-height:\s*16px/, '歌手行高固定 16px，位移量才与内容无关');
  assert.match(artistBase[1], /opacity:\s*0/);
  assert.doesNotMatch(artistBase[1], /pb-settle-curve/, '歌手行不套弹性曲线');
  const metaBase = css.match(/html \.app:not\(\.is-mini\):not\(\.is-mini-entering\):not\(\.is-mini-exiting\) \.playerbar \.pb-leading \.pb-meta\s*\{([^}]*)\}/);
  assert.ok(metaBase, '缺少 .pb-meta 的下移规则');
  const topVal = metaBase[1].match(/top:\s*([\d.]+)px/);
  assert.ok(topVal, '收起态要用 relative top 下移');
  assert.equal(Number(topVal[1]), 9.5, '下移量 = (歌手行高 16 + 上边距 3) / 2，歌名才落回正中');
  const trans = metaBase[1].match(/transition:([^!]*)/);
  assert.ok(trans);
  const topPart = trans[1].split(',')[0];
  assert.match(topPart, /top [^,]*var\(--(?:ease|motion-ease)\)/, 'top 位移用常规缓动');
  assert.doesNotMatch(topPart, /pb-settle-curve/, 'top 位移不得套弹性曲线');
  const openMeta = css.match(/html \.app:not\(\.is-mini\):not\(\.is-mini-entering\):not\(\.is-mini-exiting\) \.playerbar:is\(\.is-open,:focus-within\) \.pb-leading \.pb-meta,\s*html\.is-pb-expanded[^{]*\.pb-leading \.pb-meta\s*\{([^}]*)\}/);
  assert.ok(openMeta, '展开态/常驻展开态要单独归零');
  assert.match(openMeta[1], /top:\s*0/);
  const openArtist = css.match(/html \.app:not\(\.is-mini\):not\(\.is-mini-entering\):not\(\.is-mini-exiting\) \.playerbar:is\(\.is-open,:focus-within\) \.pb-leading \.pb-artist,\s*html\.is-pb-expanded[^{]*\.pb-leading \.pb-artist\s*\{([^}]*)\}/);
  assert.ok(openArtist, '展开态要显影歌手行');
  assert.match(openArtist[1], /opacity:\s*1/);
  assert.match(css, /html\.reduce-motion [^{]*\.pb-leading :is\(\.pb-artist,\.pb-meta\) \{[^}]*transition-duration: var\(--motion-instant\)!important/, '减少动效时位移即时完成');
  assert.match(css, /@media \(prefers-reduced-motion:reduce\) \{[\s\S]*?\.pb-leading :is\(\.pb-artist,\.pb-meta\) \{transition-duration: var\(--motion-instant\)!important; transition-delay: 0s!important\}/, '系统减少动效同样即时完成');
});
