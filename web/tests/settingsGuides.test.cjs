// Run with: node --test web/tests/settingsGuides.test.cjs
// 设置详解目录：每个设置分类都要有可用的导览、有效图标与非空的逐步说明。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const root = path.resolve(__dirname, '..');

function loadTours() {
  const source = fs.readFileSync(path.join(root, 'src/ui/settings-tours.ts'), 'utf8');
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const module = { exports: {} };
  vm.runInNewContext(js, { module, exports: module.exports });
  return module.exports.SETTINGS_DETAIL_TOURS;
}

function availableIcons() {
  const source = fs.readFileSync(path.join(root, 'src/ui/dom.ts'), 'utf8');
  const block = source.slice(source.indexOf('const ICONS'), source.indexOf('export function icon'));
  return new Set([...block.matchAll(/^\s{2}([a-zA-Z]\w*):/gm)].map((match) => match[1]));
}

function loadGuideHelpers() {
  const source = fs.readFileSync(path.join(root, 'src/ui/guide.ts'), 'utf8');
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const module = { exports: {} };
  const requireStub = (id) => {
    if (id === './settings-tours') return { SETTINGS_DETAIL_TOURS: [] };
    if (id === './dom') return { h: () => ({}), icon: () => ({}) };
    throw new Error(`unexpected guide import: ${id}`);
  };
  vm.runInNewContext(js, { module, exports: module.exports, require: requireStub });
  return module.exports;
}

test('every settings category has a detailed, well-formed tour', () => {
  const tours = loadTours();
  assert.equal(tours.length, 19);
  assert.equal(tours.reduce((total, tour) => total + tour.steps.length, 0), 106);
  assert.equal(new Set(tours.map((tour) => tour.id)).size, tours.length);
  for (const tour of tours) {
    assert.match(tour.id, /^settings-[a-z-]+$/, tour.id);
    assert.ok(tour.title.length >= 4, `${tour.id}: missing title`);
    assert.ok(tour.subtitle.length >= 6, `${tour.id}: missing subtitle`);
    assert.ok(tour.steps.length >= 3, `${tour.id}: too few steps`);
    for (const [index, step] of tour.steps.entries()) {
      assert.ok(step.title.trim().length >= 4, `${tour.id}#${index + 1}: missing title`);
      assert.ok(step.body.trim().length >= 30, `${tour.id}#${index + 1}: body is not detailed`);
      assert.ok(
        typeof step.target === 'function' || (typeof step.target === 'string' && step.target.trim().length > 0),
        `${tour.id}#${index + 1}: missing target`,
      );
      assert.equal(typeof step.before, 'function', `${tour.id}#${index + 1}: missing enter action`);
    }
  }
});

test('settings tour icons exist in the shared icon set', () => {
  const icons = availableIcons();
  for (const tour of loadTours()) {
    assert.ok(icons.has(tour.icon), `${tour.id}: icon "${tour.icon}" is not defined`);
  }
});

test('idempotent tour navigation replays on previous-step and dot renders', () => {
  const { shouldPrepareGuideStep } = loadGuideHelpers();
  const enter = () => {};
  const always = { before: enter, always: true };
  const onDemand = { before: enter };
  // 新设置导览在前后退、圆点跳转时都必须重新切回该步的页签。
  assert.equal(shouldPrepareGuideStep(always, false, false), true);
  assert.equal(shouldPrepareGuideStep(always, false, true), true);
  assert.equal(shouldPrepareGuideStep(always, true, true), true);
  assert.equal(shouldPrepareGuideStep(always, true, false), true);
  // 原有按需打开的步骤保留回退语义。
  assert.equal(shouldPrepareGuideStep(onDemand, false, false), true);
  assert.equal(shouldPrepareGuideStep(onDemand, false, true), false);
  assert.equal(shouldPrepareGuideStep(onDemand, true, false), false);
  assert.equal(shouldPrepareGuideStep({ always: true }, false, false), false);
});

test('settings guidance does not promise taps rewrite analysis or invent engine-specific controls', () => {
  const tours = loadTours();
  const byId = new Map(tours.map((tour) => [tour.id, tour]));
  const copyOf = (tour) => [tour.title, tour.subtitle, ...tour.steps.flatMap((step) => [step.title, step.body])].join('\n');

  const analysis = copyOf(byId.get('settings-analysis'));
  for (const unsafe of ['跟拍校准', '可以手动跟拍修正', '节拍器校准', '会改用你的速度']) {
    assert.ok(!analysis.includes(unsafe), `analysis guide still contains: ${unsafe}`);
  }
  assert.match(analysis, /只影响过渡规划/);
  assert.match(analysis, /不会改写分析结果/);
  assert.match(analysis, /不会改变这里的分析图或节拍器/);

  const transition = byId.get('settings-transition');
  const styleStep = transition.steps.find((step) => step.title.includes('过渡风格'));
  assert.ok(styleStep?.body.includes('正常隐藏'));
  assert.ok(styleStep.body.includes('标准（整轨等功率）'));
  assert.ok(!styleStep.body.includes('六轨 V3'), 'v3 uses the v2 family controls in the current UI');
  assert.ok(styleStep.waitMs <= 200, 'optional hidden row should fail fast into centered copy');

  const systemAudio = copyOf(byId.get('settings-system-audio'));
  assert.ok(!systemAudio.includes('下方顺序就是切换次序'));
  assert.match(systemAudio, /按勾选的先后顺序/);
  const downloads = copyOf(byId.get('settings-downloads'));
  assert.ok(!downloads.includes('可选择其它文件夹'));
  assert.ok(downloads.includes('输入框') && downloads.includes('留空'));

  const micMix = copyOf(byId.get('settings-mic-mix'));
  assert.ok(!micMix.includes('听提示音'), 'the test tone goes to the virtual cable, not the local speakers');
  assert.match(micMix, /提示音只送往虚拟线/);
  assert.match(micMix, /默认不会从本机耳机或扬声器响起/);
  assert.match(micMix, /CABLE Output 麦克风测试/);

  const liveOutput = copyOf(byId.get('settings-live-output'));
  for (const phrase of [
    '主界面正在使用的歌词舞台',
    '复制地址并添加到 OBS',
    '封面、配色与歌词效果同样取自当前播放',
    '只绑定本机回环并带随机令牌',
    '画面尺寸由 OBS 浏览器源自身决定',
    '同一项设置',
    '默认歌词页 · 文字动画',
    '并不是设置丢了',
    '暂停时停在当前句',
  ]) assert.ok(liveOutput.includes(phrase), `live output guide missing: ${phrase}`);

  // 导览和控件提示都应匹配 transitionLoudness.ts 的 ±3 dB 限幅。
  const transitionSource = fs.readFileSync(path.join(root, 'src/ui/crossfadeDeck.ts'), 'utf8');
  assert.ok(!transitionSource.includes('±6 dB'), 'stale loudness-match limit in transition UI');
  assert.ok(transitionSource.includes('（±3 dB 内）'));
  assert.ok(transitionSource.includes('B 按 LUFS 预调 ±3 dB'));
});

test('settings pane notes describe the current audio, transition and analysis controls', () => {
  const source = fs.readFileSync(path.join(root, 'src/ui/app.ts'), 'utf8');
  const block = source.slice(source.indexOf('const SETTINGS_PANE_NOTES'), source.indexOf('/** 每个主分类的子选项分组'));
  for (const note of [
    /systemAudio:[^\n]*默认播放设备[^\n]*不录制或调节系统声音/,
    /micMix:[^\n]*VB-CABLE[^\n]*不改变物理麦克风/,
    /sound:[^\n]*不负责切歌过渡/,
    /preview:[^\n]*点击接管[^\n]*不改动正式播放的音量/,
    /transition:[^\n]*混音过渡引擎[^\n]*不同引擎按需要显示各自的参数/,
    /analysis:[^\n]*不会改写这里的分析/,
  ]) assert.match(block, note);
  for (const stale of ['捕获系统声音并单独调音量', '监听与降噪', '可重新分析单曲或清空分析缓存']) {
    assert.ok(!block.includes(stale), `stale settings note still present: ${stale}`);
  }
});

test('every settings category has a first-visit tip linked to its own detailed tour', () => {
  const { SETTINGS_PANE_TIPS } = loadGuideHelpers();
  const tours = loadTours();
  const ids = new Set(tours.map((tour) => tour.id));
  const keys = [
    'general', 'appearance', 'wallpaper', 'data', 'playback', 'systemAudio', 'micMix',
    'sound', 'eq', 'preview', 'transition', 'analysis', 'models', 'shortcuts',
    'downloads', 'liveOutput', 'updates', 'account', 'developer',
  ];
  assert.deepEqual(Object.keys(SETTINGS_PANE_TIPS).sort(), [...keys].sort());
  for (const key of keys) {
    const tip = SETTINGS_PANE_TIPS[key];
    assert.ok(ids.has(tip.tour), `${key}: tip points to a missing tour`);
    assert.ok(tip.text.trim().length >= 12, `${key}: tip text is too short`);
    assert.ok(tip.text.includes('步'), `${key}: tip should say how many steps the tour takes`);
    assert.ok(!/[·]/.test(tip.text), `${key}: compact tip should not fall back to a generic description`);
  }
  const app = fs.readFileSync(path.join(root, 'src/ui/app.ts'), 'utf8');
  assert.match(app, /if \(this\.settingsSheetRoot\) guideSettingsPaneEntered\(key\);/);
  assert.match(app, /guideSettingsPaneEntered\(initialKey\);/);
});
