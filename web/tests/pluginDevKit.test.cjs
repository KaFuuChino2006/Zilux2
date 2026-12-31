// Run with: node --test web/tests/pluginDevKit.test.cjs
// 第三方开发套件回归：独立校验器（模板、官方插件、无效样例、依赖成环）、打包为 .zplug 并回读校验、
// 以及模板入口在真实插件运行时（pluginRuntime + pluginActivation + pluginSettingsRegistry + tileRegistry）中激活并交互。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { spawnSync } = require('node:child_process');
const ts = require('typescript');

const REPO_ROOT = path.resolve(__dirname, '../..');
const VALIDATOR = path.join(REPO_ROOT, 'scripts', 'validate-plugin.mjs');
const PACKER = path.join(REPO_ROOT, 'scripts', 'pack-plugin.mjs');
const TEMPLATE = path.join(REPO_ROOT, 'templates', 'zilux2-plugin-starter');

function runNode(args) {
  return spawnSync(process.execPath, args, { cwd: REPO_ROOT, encoding: 'utf8', windowsHide: true, maxBuffer: 32 * 1024 * 1024 });
}
function validateJson(targets) {
  const result = runNode([VALIDATOR, '--json', ...targets]);
  let payload = null;
  try { payload = JSON.parse(result.stdout); } catch { /* 断言中展示原始输出 */ }
  return { status: result.status, payload, stdout: result.stdout, stderr: result.stderr };
}
function makeTemp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}
function makeManifest(overrides = {}) {
  return {
    manifestVersion: 1, id: 'test.sample.plugin', name: '校验样例', version: '1.0.0', author: 'Test',
    description: 'validator fixture', apiVersion: 1, runtime: 'web', entry: 'entry.js',
    permissions: ['home.tile'], contributions: ['home.tile.sample'], tags: [],
    ...overrides,
  };
}
function writePlugin(rootDir, manifest, entry = 'export function activate(ctx) {}\n') {
  fs.mkdirSync(rootDir, { recursive: true });
  fs.writeFileSync(path.join(rootDir, 'plugin.json'), typeof manifest === 'string' ? manifest : JSON.stringify(manifest, null, 2), 'utf8');
  if (entry !== null) fs.writeFileSync(path.join(rootDir, 'entry.js'), entry, 'utf8');
  return rootDir;
}

test('devkit: starter template and all bundled official plugins pass the standalone validator', () => {
  const templateResult = validateJson([TEMPLATE]);
  assert.equal(templateResult.status, 0, templateResult.stdout + templateResult.stderr);
  assert.equal(templateResult.payload.ok, true);
  assert.equal(templateResult.payload.results.length, 1);
  assert.equal(templateResult.payload.results[0].id, 'com.example.hello');
  assert.equal(templateResult.payload.results[0].version, '1.0.0');
  assert.deepEqual(templateResult.payload.results[0].errors, []);

  // 无参数默认入口：模板 + plugins/zilux2.* 开发目录 + dist/plugins 中的歌词/壁纸成品包。
  const defaults = runNode([VALIDATOR, '--json']);
  const defaultsPayload = JSON.parse(defaults.stdout);
  assert.equal(defaults.status, 0, defaults.stdout.slice(-2000) + defaults.stderr);
  assert.equal(defaultsPayload.ok, true);
  const ids = defaultsPayload.results.map((item) => item.id);
  assert.ok(ids.includes('com.example.hello'));
  assert.ok(ids.includes('zilux2.platform.netease') && ids.includes('zilux2.platform.qq') && ids.includes('zilux2.platform.kugou'));
  assert.ok(ids.includes('zilux2.home.today') && ids.includes('zilux2.home.liked.netease') && ids.includes('zilux2.desktop.capsule'));
  assert.ok(ids.filter((id) => id.startsWith('zilux2.lyric.effect.')).length >= 17, '歌词效果成品包应全部通过校验');
  // 功能插件：投送 / 手机遥控 / 动态壁纸（旧版独立桌面壁纸插件 zilux2.wallpaper.desktop 已并入 zilux2.wallpaper）。
  assert.ok(ids.includes('zilux2.airplay') && ids.includes('zilux2.remote') && ids.includes('zilux2.wallpaper'));
  assert.ok(!ids.includes('zilux2.wallpaper.desktop'), '旧版独立桌面壁纸插件已并入动态壁纸插件');
  assert.ok(!ids.includes('studio.rhine.terminal'), '默认集合只包含模板与官方插件，不校验第三方目录');
  assert.equal(new Set(defaultsPayload.results.map((item) => item.id.toLowerCase())).size, defaultsPayload.results.length, '默认集合内不应有重复 id');
  assert.ok(defaultsPayload.results.every((item) => item.ok));

  // 人类可读输出 + npm 脚本入口
  const human = runNode([VALIDATOR, TEMPLATE]);
  assert.equal(human.status, 0, human.stdout + human.stderr);
  assert.match(human.stdout, /校验通过：1 个插件包全部有效/);
  const help = runNode([VALIDATOR, '--help']);
  assert.equal(help.status, 0);
  assert.match(help.stdout, /插件校验器/);
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'web', 'package.json'), 'utf8'));
  assert.equal(pkg.scripts['plugin:validate'], 'node ../scripts/validate-plugin.mjs');
  assert.equal(pkg.scripts['plugin:pack'], 'node ../scripts/pack-plugin.mjs');
});

test('devkit: validator rejects malformed manifests, permission gaps, invalid platform declarations and cycles', () => {
  const root = makeTemp('zilux2-validator-invalid-');
  try {
    const cases = [];
    const add = (name, manifest, entry, pattern) => {
      const dir = writePlugin(path.join(root, name), manifest, entry);
      cases.push({ name, dir, pattern });
    };
    add('bad-json', '{ "id": ', undefined, /不是合法 JSON/);
    add('missing-permission', makeManifest(), 'export function activate(ctx) {}\n', null);
    // 上一条缺 permissions 的情形用 contribution + 空权限覆盖
    fs.writeFileSync(path.join(root, 'missing-permission', 'plugin.json'), JSON.stringify(makeManifest({ permissions: [], contributions: ['home.tile.sample'] })), 'utf8');
    cases[cases.length - 1].pattern = /home\.tile/;
    add('missing-entry', makeManifest(), null, /找不到入口文件/);
    add('bad-syntax', makeManifest(), 'export function activate(ctx) { const = ; }\n', /语法检查失败/);
    add('bare-import', makeManifest(), 'import x from "some-package";\nexport function activate(ctx) { return x; }\n', /裸模块名/);
    add('undeclared-storage', makeManifest(), "export function activate(ctx) { ctx.storage.set('k', 1); }\n", /未声明 plugin\.storage/);
    add('undeclared-actions', makeManifest(), "export function activate(ctx) { ctx.actions.toast('hi'); }\n", /未声明 ui\.actions/);
    // 贡献点必须配套权限（与宿主 PluginContributions.PermissionRules 同一张表）：原生能力尤其不能只写贡献名。
    add('capsule-without-permission', makeManifest({ id: 'test.native.capsule', permissions: ['plugin.quick'], contributions: ['desktop.capsule'] }), undefined, /contribution「desktop\.capsule」需要 permissions 中包含 desktop\.capsule/);
    add('wallpaper-without-permission', makeManifest({ id: 'test.native.wallpaper', permissions: ['ui.actions'], contributions: ['wallpaper.desktop'] }), undefined, /contribution「wallpaper\.desktop」需要 permissions 中包含 desktop\.wallpaper/);
    add('platform-login-without-permission', makeManifest({ id: 'test.generic.login', permissions: ['ui.actions'], contributions: ['platform.login.demo'] }), undefined, /contribution「platform\.login\.demo」需要 permissions 中包含 platform\.login/);
    add('platform-api-without-permission', makeManifest({ id: 'test.generic.api', permissions: ['platform.provide'], contributions: ['platform.api.demo'] }), undefined, /contribution「platform\.api\.demo」需要 permissions 中包含 platform\.api/);
    add('lyric-contribution-without-permission', makeManifest({ id: 'test.generic.lyric', permissions: [], contributions: ['lyric.effect.demo'] }), undefined, /contribution「lyric\.effect\.demo」需要 permissions 中包含 lyric\.effect/);
    add('bad-dependency', makeManifest({ dependencies: { 'zilux2.platform.netease': '>= 1.0.0' } }), undefined, /版本约束无效/);
    add('self-dependency', makeManifest({ id: 'test.self', dependencies: { 'test.self': '>=1.0.0' } }), undefined, /不能依赖自身/);
    add('bad-version', makeManifest({ version: '1.0.0-beta' }), undefined, /version 无效/);
    add('unsafe-entry', makeManifest({ entry: '../escape.js' }), undefined, /不能包含 \. 或 \.\./);
    add('bad-platform', makeManifest({
      id: 'test.platform.demo',
      permissions: ['platform.provide', 'platform.login', 'platform.api'],
      contributions: ['platform.login.demo', 'platform.api.demo'],
      dependencies: undefined,
      platform: {
        id: 'demo', name: 'Demo', apis: ['auth', 'library'], auth: { methods: ['qr'] },
        ops: {
          'auth.qr': { method: 'POST', path: '/api/account/login/qr', auth: 'web' },
          'auth.status': { method: 'GET', path: '/api/account', auth: 'session' },
          'library.list': { method: 'POST', path: '/api/evil/list', auth: 'session' },
          'library.query': { method: 'GET', path: '/api/library/list?x=1', auth: 'session' },
        },
      },
    }), 'export function activate(ctx) {}\n', null);
    const platformDir = path.join(root, 'bad-platform', 'plugin.json');
    const platformManifest = JSON.parse(fs.readFileSync(platformDir, 'utf8'));
    delete platformManifest.dependencies;
    fs.writeFileSync(platformDir, JSON.stringify(platformManifest), 'utf8');
    cases[cases.length - 1].patterns = [/未在 platform\.auth\.methods 中声明/, /不在宿主允许的接口前缀/, /不能带查询串/];

    for (const item of cases) {
      const result = validateJson([item.dir]);
      assert.equal(result.status, 1, `${item.name} 应校验失败：${result.stdout}`);
      assert.ok(result.payload && result.payload.ok === false, `${item.name} 应返回 ok=false`);
      const errors = result.payload.results.flatMap((entry) => entry.errors).join('\n');
      const patterns = item.patterns || [item.pattern];
      for (const pattern of patterns) {
        if (pattern) assert.match(errors, pattern, `${item.name} 的错误信息应匹配 ${pattern}；实际：${errors}`);
      }
      assert.ok(errors.length > 0, `${item.name} 应有错误信息`);
    }

    // 请求本身可被宿主接受但配置成环的两个包：一起校验时必须报环。
    const cycleRoot = path.join(root, 'cycle');
    writePlugin(path.join(cycleRoot, 'a'), makeManifest({ id: 'test.cycle.a', permissions: [], contributions: [], dependencies: { 'test.cycle.b': '>=1.0.0' } }));
    writePlugin(path.join(cycleRoot, 'b'), makeManifest({ id: 'test.cycle.b', permissions: [], contributions: [], dependencies: { 'test.cycle.a': '>=1.0.0' } }));
    const cyclic = validateJson([path.join(cycleRoot, 'a'), path.join(cycleRoot, 'b')]);
    assert.equal(cyclic.status, 1);
    assert.ok(cyclic.payload.results.some((entry) => entry.errors.some((message) => /成环/.test(message))), '应报告依赖成环');

    // 重复 id 的两个包不能同时安装。
    const dupA = writePlugin(path.join(root, 'dup-a'), makeManifest({ id: 'test.dup.same', permissions: [], contributions: [] }));
    const dupB = writePlugin(path.join(root, 'dup-b'), makeManifest({ id: 'test.dup.same', permissions: [], contributions: [] }));
    const dup = validateJson([dupA, dupB]);
    assert.equal(dup.status, 1);
    assert.match(dup.payload.results.flatMap((entry) => entry.errors).join('\n'), /重复/);

    // 集合目录中的多个插件同样被展开校验；不存在的路径给出工具级错误结果。
    const collection = validateJson([cycleRoot]);
    assert.equal(collection.status, 1);
    assert.equal(collection.payload.results.length, 2);
    const missing = validateJson([path.join(root, 'does-not-exist')]);
    assert.equal(missing.status, 1);
    assert.match(missing.payload.results[0].errors[0], /路径不存在/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('devkit: pack-plugin validates before packing, produces an installable .zplug archive that validates back', () => {
  const out = makeTemp('zilux2-pack-out-');
  try {
    const packed = runNode([PACKER, TEMPLATE, '--out', out, '--json']);
    assert.equal(packed.status, 0, packed.stdout + packed.stderr);
    const info = JSON.parse(packed.stdout);
    assert.equal(info.ok, true);
    assert.equal(info.id, 'com.example.hello');
    assert.ok(fs.existsSync(info.file), '应生成 .zplug 文件');
    assert.ok(info.file.endsWith('com.example.hello-1.0.0.zplug'));
    assert.ok(info.files.includes('plugin.json') && info.files.includes('entry.js'));
    assert.ok(info.bytes > 100);

    const listed = spawnSync(process.platform === 'win32' ? 'tar' : 'unzip', process.platform === 'win32' ? ['-tf', info.file] : ['-l', info.file], { encoding: 'utf8' });
    assert.equal(listed.status, 0, listed.stderr);
    assert.match(listed.stdout, /plugin\.json/);
    assert.match(listed.stdout, /entry\.js/);

    const validated = validateJson([info.file]);
    assert.equal(validated.status, 0, validated.stdout + validated.stderr);
    assert.equal(validated.payload.ok, true);
    assert.equal(validated.payload.results[0].id, 'com.example.hello');
    assert.equal(validated.payload.results[0].input, path.resolve(info.file));

    // 无效插件拒绝打包，且不产生产物。
    const invalidRoot = makeTemp('zilux2-pack-invalid-');
    try {
      const invalidDir = writePlugin(path.join(invalidRoot, 'bad'), makeManifest({ id: 'test.bad.pack', permissions: [], contributions: ['home.tile.sample'] }));
      const refused = runNode([PACKER, invalidDir, '--out', path.join(invalidRoot, 'out'), '--json']);
      assert.equal(refused.status, 1);
      assert.equal(JSON.parse(refused.stdout).ok, false);
      assert.equal(fs.existsSync(path.join(invalidRoot, 'out')), false);
    } finally { fs.rmSync(invalidRoot, { recursive: true, force: true }); }
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }
});

function findTag(node, tag) {
  if (!node || typeof node !== 'object') return null;
  if (node.tag === tag) return node;
  for (const child of Array.isArray(node.children) ? node.children : []) {
    const found = findTag(child, tag);
    if (found) return found;
  }
  return null;
}
function treeText(node) {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (!node || typeof node !== 'object' || !Array.isArray(node.children)) return '';
  return node.children.map(treeText).join('');
}

test('devkit: starter entry uses the third-party sandbox async SDK (no host DOM/globals) and drives toggle, custom field and tile', async () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(TEMPLATE, 'plugin.json'), 'utf8'));
  const entrySource = fs.readFileSync(path.join(TEMPLATE, 'entry.js'), 'utf8');
  const codeOnly = entrySource.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  // 第三方模板只能使用沙箱 ctx 与声明式 UI，不得直接依赖宿主 DOM / 全局对象。
  for (const forbidden of ['document.', 'localStorage', 'window.chrome', 'innerHTML', 'customElements']) {
    assert.ok(!codeOnly.includes(forbidden), `模板入口不应直接使用 ${forbidden}`);
  }
  for (const required of ['ctx.ui.h', 'await ctx.storage.get', 'await ctx.home.registerTile', 'kind: \'custom\'']) {
    assert.ok(entrySource.includes(required), `模板入口应演示沙箱写法 ${required}`);
  }
  const cjs = ts.transpileModule(entrySource, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    fileName: 'com.example.hello.entry.js',
  }).outputText;
  const module = { exports: {} };
  const wrapper = vm.runInThisContext(`(function (exports, module) {\n${cjs}\n})`, { filename: 'com.example.hello.entry.js' });
  wrapper(module.exports, module);
  assert.equal(typeof module.exports.activate, 'function');

  // 最小沙箱 ctx 模拟：真实环境里这些能力由 sandboxBootstrap 经 RPC 转发给宿主。
  const storage = new Map();
  const settings = new Map();
  const settingListeners = new Map();
  const toggles = [];
  const pages = [];
  const tiles = [];
  const toasts = [];
  let refreshes = 0;
  let cleanups = 0;
  const emitSetting = (key, value) => {
    for (const fn of settingListeners.get(key) || []) fn(value);
  };
  const h = (tag, attrs, ...children) => {
    const out = { tag, attrs: {}, on: {}, children: [] };
    const rest = children;
    if (attrs && typeof attrs === 'object') {
      for (const [key, value] of Object.entries(attrs)) {
        if (value === undefined) continue;
        if (key.length > 2 && key.slice(0, 2).toLowerCase() === 'on' && typeof value === 'function') out.on[key.slice(2).toLowerCase()] = value;
        else if (typeof value !== 'function') out.attrs[key] = value;
      }
    }
    const append = (item) => {
      if (item === null || item === undefined || typeof item === 'boolean') return;
      if (Array.isArray(item)) { item.forEach(append); return; }
      out.children.push(item);
    };
    rest.forEach(append);
    return out;
  };
  const ctx = {
    plugin: {
      id: manifest.id, name: manifest.name, version: manifest.version, author: manifest.author,
      description: manifest.description, contributions: manifest.contributions, permissions: manifest.permissions,
    },
    ui: { h },
    storage: {
      async get(key, fallback) { return storage.has(key) ? storage.get(key) : fallback; },
      async set(key, value) { storage.set(key, value); },
      async remove(key) { storage.delete(key); },
    },
    settings: {
      async get(key, fallback) { return settings.has(key) ? settings.get(key) : fallback; },
      async set(key, value) { settings.set(key, value); emitSetting(key, value); },
      async toggle(spec) { toggles.push(spec); return () => {}; },
      async page(spec) { pages.push(spec); return () => {}; },
      async onChanged(key, listener) {
        if (!settingListeners.has(key)) settingListeners.set(key, new Set());
        settingListeners.get(key).add(listener);
        return () => settingListeners.get(key).delete(listener);
      },
    },
    quick: {
      async toggle(spec) { toggles.push(spec); return () => {}; },
      async page(spec) { pages.push(spec); return () => {}; },
      async refresh() {},
    },
    home: {
      async registerTile(definition) { tiles.push(definition); return () => {}; },
      refreshTiles() { refreshes += 1; },
    },
    actions: {
      async playTracks() { return true; }, async openLogin() { return true; }, async openSettings() { return true; },
      async openQuick() { return true; }, async focusSearch() { return true; },
      async toast(text, kind) { toasts.push({ text, kind }); return true; },
      async onAuthChange() { return () => {}; },
    },
    onCleanup(fn) { assert.equal(typeof fn, 'function'); cleanups += 1; },
    isActive: () => true,
  };

  const cleanup = await module.exports.activate(ctx);
  assert.equal(typeof cleanup, 'function');

  // ① 开关与页面注册走沙箱异步 API。
  assert.equal(toggles.length, 1);
  assert.equal(toggles[0].key, 'enabled');
  assert.equal(toggles[0].tab, 'play');
  assert.equal(typeof toggles[0].onChange, 'function');
  assert.equal(pages.length, 1);
  assert.equal(pages[0].key, 'hello-panel');
  const pingField = pages[0].fields.find((field) => field.key === 'ping');
  assert.equal(pingField.kind, 'button');
  const customField = pages[0].fields.find((field) => field.key === 'hello-preview');
  assert.equal(customField.kind, 'custom');
  assert.equal(typeof customField.render, 'function');

  // ② 磁贴注册。
  assert.equal(tiles.length, 1);
  const tileDef = tiles[0];
  assert.equal(tileDef.id, 'hello');
  assert.equal(tileDef.defaultTheme, 'original');
  assert.deepEqual(tileDef.themes.map((theme) => theme.id), ['original', 'minimal', 'terminal']);
  assert.deepEqual(tileDef.defaultSpan, { w: 4, h: 2 });

  // ③ 渲染磁贴（声明式树）并点击按钮：异步写存储、刷新磁贴、发 toast，并通过 tile.update 局部重绘。
  let latest = null;
  const tileCtx = {
    tile: { id: 'hello', key: `${manifest.id}::hello`, pluginId: manifest.id, pluginName: manifest.name, title: tileDef.title, theme: 'original' },
    size: { w: 4, h: 2 },
    update(ui) { latest = ui; },
    async getSetting(key, fallback) { return settings.has(key) ? settings.get(key) : fallback; },
    async setSetting(key, value) { settings.set(key, value); emitSetting(key, value); },
    refresh() {}, toast() {}, openSettings() {},
  };
  const view = await tileDef.render(tileCtx);
  assert.equal(typeof view.refresh, 'function');
  assert.equal(typeof view.onResize, 'function');
  assert.equal(typeof view.dispose, 'function');
  let button = findTag(view.element, 'button');
  assert.ok(button, '磁贴声明式树内应有 button');
  assert.equal(button.attrs.disabled, false);
  await button.on.click();
  assert.equal(storage.get('clicks'), 1, '点击后应写入插件存储 clicks');
  assert.equal(refreshes, 1, '点击后应请求刷新磁贴板');
  assert.equal(toasts.length, 1);
  assert.match(toasts[0].text, /已点击 1 次/);
  assert.ok(latest, '点击后应通过 tile.update 提交新界面树');
  assert.match(treeText(latest), /已点击 1 次/);

  // ④ 设置页按钮同样累加计数；custom 字段的 render(host) 得到声明式开关并更新设置。
  await pingField.onClick();
  assert.equal(storage.get('clicks'), 2);
  assert.equal(toasts.length, 2);
  const fieldUpdates = [];
  const host = {
    async get(key, fallback) { return settings.has(key) ? settings.get(key) : fallback; },
    async set(key, value) { settings.set(key, value); emitSetting(key, value); },
    set(ui) { fieldUpdates.push(ui); },
    createSwitch(options) {
      return h('button', {
        type: 'button',
        class: `zp-switch${options.value ? ' zp-on' : ''}`,
        'aria-label': options.ariaLabel,
        'aria-pressed': String(!!options.value),
        onClick: () => options.onChange(!options.value),
      }, options.value ? '开' : '关');
    },
  };
  const rendered = await customField.render(host);
  assert.ok(rendered && rendered.tag === 'div', 'custom 字段应返回声明式节点');
  assert.match(treeText(rendered), /当前点击：2 次/);
  assert.ok(fieldUpdates.length >= 1, 'custom 字段应调用 host.set 局部刷新');
  const switchNode = findTag(rendered, 'button');
  assert.ok(switchNode);
  assert.match(switchNode.attrs.class, /zp-switch zp-on/);
  await switchNode.on.click();
  assert.equal(settings.get('enabled'), false, '自绘开关变更应写回插件设置');
  assert.equal(toggles[0].default, true);

  // ⑤ 关闭后 refresh 重绘磁贴：按钮禁用并显示「已关闭」；重新打开后恢复。
  view.refresh();
  latest = null;
  await view.refresh();
  assert.ok(latest);
  button = findTag(latest, 'button');
  assert.equal(button.attrs.disabled, true);
  assert.match(treeText(latest), /已关闭/);
  await toggles[0].onChange(true);
  await view.refresh();
  button = findTag(latest, 'button');
  assert.equal(button.attrs.disabled, false);
  assert.match(treeText(latest), /已点击 2 次/);

  await cleanup();
  assert.equal(cleanups, 1);
});
