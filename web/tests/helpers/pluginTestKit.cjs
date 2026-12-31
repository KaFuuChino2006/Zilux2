// 共享测试工具：happy-dom 真实 DOM 环境 + TypeScript 模块加载器（把 src/ui 下的 TS 转成 CommonJS 在 Node 中执行）。
// 仅测试使用，不进入产物。
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const realSetTimeout = setTimeout;
const realClearTimeout = clearTimeout;

function flush(ms = 0) {
  return new Promise((resolve) => realSetTimeout(resolve, ms));
}

function installDom() {
  const { Window } = require('happy-dom');
  const window = new Window({ url: 'http://localhost/', width: 1280, height: 800 });
  const globals = {
    window,
    document: window.document,
    localStorage: window.localStorage,
    sessionStorage: window.sessionStorage,
    CustomEvent: window.CustomEvent,
    Event: window.Event,
    MouseEvent: window.MouseEvent,
    KeyboardEvent: window.KeyboardEvent,
    PointerEvent: window.PointerEvent || window.MouseEvent,
    MutationObserver: window.MutationObserver,
    HTMLInputElement: window.HTMLInputElement,
    HTMLSelectElement: window.HTMLSelectElement,
    HTMLElement: window.HTMLElement,
    HTMLButtonElement: window.HTMLButtonElement,
    HTMLSelectElement: window.HTMLSelectElement,
    HTMLCanvasElement: window.HTMLCanvasElement,
    HTMLMediaElement: window.HTMLMediaElement,
    HTMLVideoElement: window.HTMLVideoElement,
    HTMLImageElement: window.HTMLImageElement,
    Element: window.Element,
    Node: window.Node,
    Document: window.Document,
    DocumentFragment: window.DocumentFragment,
    getComputedStyle: window.getComputedStyle.bind(window),
    requestAnimationFrame: (fn) => realSetTimeout(() => fn(Date.now()), 16),
    cancelAnimationFrame: (id) => realClearTimeout(id),
    matchMedia: window.matchMedia.bind(window),
  };
  const previous = new Map();
  for (const [key, value] of Object.entries(globals)) {
    previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    try { Object.defineProperty(globalThis, key, { value, configurable: true, writable: true }); }
    catch { globalThis[key] = value; }
  }
  // 补齐 happy-dom 未实现的指针捕获 API（真实浏览器里由宿主提供）
  const proto = window.Element.prototype;
  if (typeof proto.setPointerCapture !== 'function') proto.setPointerCapture = function () {};
  if (typeof proto.releasePointerCapture !== 'function') proto.releasePointerCapture = function () {};
  if (typeof proto.hasPointerCapture !== 'function') proto.hasPointerCapture = function () { return false; };
  if (typeof proto.animate !== 'function') proto.animate = function () {
    return { cancel() {}, finish() {}, play() {}, pause() {}, playState: 'finished', finished: Promise.resolve() };
  };
  if (typeof window.ResizeObserver !== 'function') {
    window.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
    globalThis.ResizeObserver = window.ResizeObserver;
  }
  return {
    window,
    document: window.document,
    cleanup() {
      try { window.close(); } catch { /* ignore */ }
      for (const [key, descriptor] of previous) {
        try {
          if (descriptor) Object.defineProperty(globalThis, key, descriptor);
          else delete globalThis[key];
        } catch { /* ignore */ }
      }
    },
  };
}

/** 仓库根固定由本文件位置推导（web/tests/helpers → 上三级），与进程 cwd 无关。 */
const DEFAULT_REPO_ROOT = path.resolve(__dirname, '..', '..', '..');

/**
 * 极简 TS→CJS 加载器：解析相对导入、拦截 CSS 与指定模块的 mock。
 * @param {Record<string, unknown>} mocks 模块 mock，键可为仓库相对路径或绝对路径。
 * @param {{ repoRoot?: string } | string} options 仓库根；缺省用 __dirname 推导。
 */
function createTsLoader(mocks = {}, options = {}) {
  const cache = new Map();
  const absMocks = new Map();
  const repoRoot = path.resolve(typeof options === 'string' ? options : (options.repoRoot || DEFAULT_REPO_ROOT));
  const webRoot = path.join(repoRoot, 'web');

  /** 把 `web/src/x.ts`、`src/x.ts`（web 相对）或绝对路径统一解析到仓库内真实文件。 */
  function resolveModulePath(filePath) {
    if (path.isAbsolute(filePath)) return path.normalize(filePath);
    const fromRepo = path.resolve(repoRoot, filePath);
    if (fs.existsSync(fromRepo)) return fromRepo;
    const fromWeb = path.resolve(webRoot, filePath);
    if (fs.existsSync(fromWeb)) return fromWeb;
    return fromRepo;
  }
  for (const [key, value] of Object.entries(mocks)) absMocks.set(resolveModulePath(key), value);

  function resolveSpec(fromFile, spec) {
    let candidate = path.resolve(path.dirname(fromFile), spec);
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
    for (const ext of ['.ts', '.js', '.json']) {
      if (fs.existsSync(candidate + ext)) return candidate + ext;
    }
    if (fs.existsSync(path.join(candidate, 'index.ts'))) return path.join(candidate, 'index.ts');
    throw new Error(`cannot resolve ${spec} from ${fromFile}`);
  }

  function loadFile(file) {
    if (cache.has(file)) return cache.get(file).exports;
    if (absMocks.has(file)) return absMocks.get(file);
    const module = { exports: {} };
    cache.set(file, module);
    if (file.endsWith('.json')) {
      module.exports = JSON.parse(fs.readFileSync(file, 'utf8'));
      return module.exports;
    }
    let code;
    if (file.endsWith('.ts')) {
      code = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
        compilerOptions: {
          module: ts.ModuleKind.CommonJS,
          target: ts.ScriptTarget.ES2022,
          esModuleInterop: true,
          useDefineForClassFields: false,
        },
        fileName: file,
      }).outputText;
    } else {
      code = fs.readFileSync(file, 'utf8');
    }
    const wrapper = vm.runInThisContext(
      `(function (exports, require, module, __filename, __dirname) { ${code}\n})`,
      { filename: file },
    );
    const localRequire = (spec) => {
      if (spec.endsWith('.css') || spec.endsWith('.svg') || spec.endsWith('.png')) return {};
      if (spec.startsWith('.')) {
        const resolved = resolveSpec(file, spec);
        if (absMocks.has(resolved)) return absMocks.get(resolved);
        return loadFile(resolved);
      }
      return require(spec);
    };
    wrapper(module.exports, localRequire, module, file, path.dirname(file));
    return module.exports;
  }

  return {
    repoRoot,
    load(relativePath) { return loadFile(resolveModulePath(relativePath)); },
    mock(file, value) { absMocks.set(resolveModulePath(file), value); },
  };
}

module.exports = { installDom, createTsLoader, flush, realSetTimeout, realClearTimeout };
