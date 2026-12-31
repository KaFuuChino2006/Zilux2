// @ts-nocheck
/**
 * 沙箱引导脚本：整段函数会被插件沙箱父页面通过 Function.prototype.toString 注入到
 * <iframe sandbox="allow-scripts" srcdoc="..."> 中执行（不透明来源，无 allow-same-origin）。
 *
 * 约束：本函数体内不能引用任何模块级变量/导入（注入时只有函数自身源码可用），
 * 通信只通过 window.parent.postMessage，父页面只接受本函数发出的实例消息并逐项鉴权。
 * 插件代码只能拿到本文件构造的 ctx 与声明式界面树 API，无法直接访问宿主 DOM、
 * localStorage 或 window.chrome.webview。
 */
export function sandboxBootstrap(config) {
  const PARENT = window.parent;
  const instanceId = String(config.instanceId || '');
  const plugin = config.plugin || {};

  const granted = new Set(Array.isArray(plugin.permissions) ? plugin.permissions : []);
  const pluginId = String(plugin.id || '');
  const pluginName = String(plugin.name || pluginId);

  let active = true;
  let activated = false;
  let moduleRef = null;
  let activateFn = null;
  let handlerSeq = 0;
  let rpcSeq = 0;

  /** @type {Map<number, {fn: Function, targetId: string|null}>} */
  const handlers = new Map();
  /** @type {Map<number, {resolve: Function, reject: Function}>} */
  const pending = new Map();
  /** @type {Map<string, any>} */
  const tileDefs = new Map();
  /** @type {Map<string, {view: any, targetId: string}>} */
  const tileViews = new Map();
  /** @type {Map<string, Function>} */
  const fieldDisposers = new Map();
  /** @type {Map<string, any>} */
  const railViews = new Map();
  /** @type {Map<string, any>} */
  const quickTabViews = new Map();
  const cleanups = [];
  const settingListeners = new Set();
  const platformListeners = new Set();
  const availabilityListeners = new Set();
  const authListeners = new Set();
  /** @type {Set<{port: string, fn: Function}>} */
  const hostListeners = new Set();
  // 与 hostPort.ts 的 HOST_PORT_PERMISSIONS 保持一致（引导脚本注入后拿不到模块变量）。
  const HOST_PORT_PERMISSIONS = {
    airplay: 'feature.airplay',
    capsule: 'desktop.capsule',
    remote: 'feature.remote',
  };
  let activeTargetId = null;

  function errorMessage(error) {
    if (error && typeof error === 'object' && typeof error.message === 'string') return error.message;
    return String(error);
  }

  function errorCode(error) {
    return error && typeof error === 'object' && typeof error.code === 'string' ? error.code : undefined;
  }

  function post(message) {
    try {
      PARENT.postMessage({ __ziluxSandbox: 'to-parent', instanceId, ...message }, '*');
    } catch { /* 父页面已关闭时忽略 */ }
  }

  function rpc(method, params) {
    return new Promise((resolve, reject) => {
      if (!active) { reject(new Error('插件已停用')); return; }
      const id = ++rpcSeq;
      pending.set(id, { resolve, reject });
      post({ kind: 'rpc', id, method, params: params || {} });
    });
  }

  function addHandler(fn, targetId) {
    const id = ++handlerSeq;
    handlers.set(id, { fn, targetId: targetId || null });
    return id;
  }

  function clearHandlersForTarget(targetId) {
    if (!targetId) return;
    for (const [id, rec] of [...handlers]) {
      if (rec.targetId === targetId) handlers.delete(id);
    }
  }

  function permissionError(permission, action) {
    const error = new Error(
      `插件「${pluginName}」未声明权限 ${permission}，不能调用 ${action}。请在 plugin.json 的 permissions 中添加 ${permission} 后重新导入插件。`,
    );
    error.name = 'PluginPermissionError';
    error.code = 'permission-denied';
    return error;
  }

  function requirePermission(permission, action) {
    if (!granted.has(permission)) throw permissionError(permission, action);
  }

  function h(tag, attrs, ...children) {
    const out = { tag, attrs: {}, on: {}, children: [] };
    let rest = children;
    if (attrs && typeof attrs === 'object' && !Array.isArray(attrs) && typeof attrs.tag !== 'string') {
      for (const [key, value] of Object.entries(attrs)) {
        if (value === undefined) continue;
        if (key === 'children') continue;
        if (typeof value === 'function' && key.length > 2 && key.slice(0, 2).toLowerCase() === 'on') {
          out.on[key.slice(2).toLowerCase()] = value;
        } else if (key === 'on' && value && typeof value === 'object') {
          for (const [eventName, fn] of Object.entries(value)) {
            if (typeof fn === 'function') out.on[eventName.toLowerCase()] = fn;
          }
        } else if (typeof value !== 'function') {
          out.attrs[key] = value;
        }
      }
    } else if (attrs !== undefined && attrs !== null) {
      rest = [attrs, ...children];
    }
    const append = (item) => {
      if (item === null || item === undefined || typeof item === 'boolean') return;
      if (Array.isArray(item)) { item.forEach(append); return; }
      out.children.push(item);
    };
    rest.forEach(append);
    return out;
  }

  function serializeNode(raw, targetId) {
    if (raw === null || raw === undefined || typeof raw === 'boolean') return null;
    if (typeof raw === 'string' || typeof raw === 'number') return raw;
    if (Array.isArray(raw)) {
      const list = [];
      raw.forEach((item) => {
        const value = serializeNode(item, targetId);
        if (value !== null) list.push(value);
      });
      return list;
    }
    if (typeof raw !== 'object' || typeof raw.tag !== 'string') return null;
    const out = { tag: raw.tag, attrs: {}, on: {}, children: [] };
    const attrs = raw.attrs && typeof raw.attrs === 'object' ? raw.attrs : {};
    for (const [key, value] of Object.entries(attrs)) {
      if (typeof value === 'function' || value === undefined || value === null) continue;
      if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') out.attrs[key] = value;
    }
    const events = raw.on && typeof raw.on === 'object' ? raw.on : {};
    for (const [eventName, fn] of Object.entries(events)) {
      if (typeof fn !== 'function') continue;
      if (!['click', 'change', 'input', 'keydown'].includes(eventName.toLowerCase())) continue;
      out.on[eventName.toLowerCase()] = addHandler(fn, targetId);
    }
    if (Array.isArray(raw.children)) {
      raw.children.forEach((child) => {
        const value = serializeNode(child, targetId);
        if (value !== null) out.children.push(value);
      });
    }
    return out;
  }

  function serializeForTarget(raw, targetId) {
    clearHandlersForTarget(targetId);
    return serializeNode(raw, targetId);
  }

  function sendUiUpdate(targetId, raw) {
    if (!active || !targetId) return;
    try {
      post({ kind: 'uiUpdate', targetId, tree: serializeForTarget(raw, targetId) });
    } catch (error) {
      post({ kind: 'uiError', targetId, message: errorMessage(error) });
    }
  }

  function toPageMeta(spec) {
    const fields = Array.isArray(spec.fields) ? spec.fields.map((field) => {
      if (!field || typeof field !== 'object') return null;
      const meta = {
        kind: field.kind,
        key: field.key,
        label: field.label,
        hint: field.hint,
        order: field.order,
        default: field.default,
        placeholder: field.placeholder,
        min: field.min,
        max: field.max,
        step: field.step,
        unit: field.unit,
        buttonLabel: field.buttonLabel,
        text: field.text,
        options: Array.isArray(field.options)
          ? field.options.map((option) => ({ value: option.value, label: option.label, hint: option.hint }))
          : undefined,
        visible: typeof field.visible === 'function' ? field.visible() !== false : field.visible !== false,
      };
      if (field.kind === 'custom') {
        if (typeof field.render !== 'function') return null;
        meta.renderHandle = addHandler(field.render, null);
      } else if (field.kind === 'button') {
        if (typeof field.onClick !== 'function') return null;
        meta.onClickHandle = addHandler(() => field.onClick(), null);
      } else if (typeof field.onChange === 'function') {
        meta.onChangeHandle = addHandler((payload) => {
          const value = payload && typeof payload === 'object' && 'value' in payload ? payload.value : payload;
          return field.onChange(value);
        }, null);
      }
      return meta;
    }).filter(Boolean) : [];
    return {
      key: spec.key,
      title: spec.title,
      label: spec.label,
      hint: spec.hint,
      order: spec.order,
      quick: spec.quick,
      full: spec.full,
      tab: spec.tab,
      section: spec.section,
      icon: spec.icon,
      visible: typeof spec.visible === 'function' ? spec.visible() !== false : spec.visible !== false,
      fields,
      onChangeHandle: typeof spec.onChange === 'function' ? addHandler((payload) => {
        const key = payload && typeof payload === 'object' ? payload.key : undefined;
        const value = payload && typeof payload === 'object' && 'value' in payload ? payload.value : payload;
        return spec.onChange(key, value);
      }, null) : undefined,
    };
  }

  function toToggleMeta(spec) {
    const meta = {
      key: spec.key,
      label: spec.label,
      hint: spec.hint,
      tab: spec.tab,
      default: typeof spec.default === 'boolean' ? spec.default : undefined,
      order: typeof spec.order === 'number' ? spec.order : undefined,
      visible: typeof spec.visible === 'function' ? spec.visible() !== false : spec.visible !== false,
    };
    if (typeof spec.onChange === 'function') {
      meta.onChangeHandle = addHandler((payload) => {
        const value = payload && typeof payload === 'object' && 'value' in payload ? payload.value : payload;
        return spec.onChange(value);
      }, null);
    }
    return meta;
  }

  function makeFieldHost(targetId, meta) {
    return {
      pluginId,
      pluginName: (meta && typeof meta.pluginName === 'string' && meta.pluginName) || pluginName,
      get: (key, fallback) => rpc('settings.get', { key, fallback }),
      refresh: () => rpc('quick.refresh', {}),
      createSwitch: (options) => {
        const value = !!(options && options.value);
        return h('button', {
          type: 'button',
          class: `zp-switch${value ? ' zp-on' : ''}`,
          'aria-label': (options && options.ariaLabel) || '开关',
          'aria-pressed': String(value),
          onClick: () => (options && typeof options.onChange === 'function' ? options.onChange(!value) : undefined),
        }, value ? '开' : '关');
      },
      createSegmented: (options) => {
        const items = Array.isArray(options && options.items) ? options.items : [];
        const value = options && options.value;
        return h('div', {
          class: 'zp-seg',
          role: 'group',
          'aria-label': (options && options.ariaLabel) || undefined,
        }, items.map((item) => h('button', {
          type: 'button',
          class: `zp-seg-item${item.value === value ? ' zp-on' : ''}`,
          title: item.title,
          'aria-pressed': String(item.value === value),
          onClick: () => (options && typeof options.onChange === 'function' ? options.onChange(item.value) : undefined),
        }, item.label)));
      },
      button: (label, onClick, options) => {
        let extraClass = '';
        if (options && typeof options.className === 'string') {
          extraClass = options.className.split(/\s+/).filter((token) => /^zp-[a-z0-9_-]+$/i.test(token)).join(' ');
        }
        return h('button', {
          type: 'button',
          class: `zp-btn${extraClass ? ` ${extraClass}` : ''}`,
          title: options && options.title,
          onClick,
        }, label);
      },
      qrImage: async (content, size) => {
        const px = typeof size === 'number' && Number.isFinite(size) ? Math.max(64, Math.min(512, Math.round(size))) : 168;
        const result = await rpc('ui.qrImage', { content, size: px });
        return h('img', { class: 'zp-qr', src: result.dataUrl, alt: '二维码', width: px, height: px });
      },
      set: (ui) => sendUiUpdate(targetId, ui),
    };
  }

  function makeTileCtx(ctxId, targetId, tile, size) {
    return {
      tile,
      size,
      getSetting: (key, fallback) => rpc('tile.invoke', { ctxId, action: 'getSetting', key, fallback }),
      setSetting: (key, value) => rpc('tile.invoke', { ctxId, action: 'setSetting', key, value }),
      refresh: () => rpc('tile.invoke', { ctxId, action: 'refresh' }),
      toast: (text, kind) => rpc('tile.invoke', { ctxId, action: 'toast', text, kind }),
      openSettings: (key) => rpc('tile.invoke', { ctxId, action: 'openSettings', key }),
      update: (ui) => sendUiUpdate(targetId, ui),
    };
  }

  function makeRegistrationDisposer(regId) {
    return () => { void rpc('registration.dispose', { regId }).catch(() => undefined); };
  }

  async function registerToggle(method, permission, spec) {
    requirePermission(permission, method === 'quick.toggle' ? 'ctx.quick.toggle()' : 'ctx.settings.toggle()');
    if (!spec || typeof spec !== 'object') throw new Error('toggle() 需要配置对象');
    const result = await rpc(method, { spec: toToggleMeta(spec) });
    return makeRegistrationDisposer(result.regId);
  }

  async function registerPage(method, permission, spec) {
    requirePermission(permission, method === 'quick.page' ? 'ctx.quick.page()' : 'ctx.settings.page()');
    if (!spec || typeof spec !== 'object') throw new Error('page() 需要配置对象');
    const result = await rpc(method, { spec: toPageMeta(spec) });
    return makeRegistrationDisposer(result.regId);
  }

  async function registerRail(spec) {
    requirePermission('ui.rail', 'ctx.ui.rail()');
    if (!spec || typeof spec !== 'object') throw new Error('rail() 需要配置对象');
    const meta = {
      id: spec.id,
      label: spec.label,
      icon: spec.icon,
      order: spec.order,
      kind: spec.kind,
      guide: spec.guide,
      pageName: spec.pageName,
      popoverClass: spec.popoverClass,
      renderHandle: typeof spec.render === 'function' ? addHandler(spec.render, null) : undefined,
      onClickHandle: typeof spec.onClick === 'function' ? addHandler(() => spec.onClick(), null) : undefined,
    };
    const result = await rpc('ui.rail', { spec: meta });
    return makeRegistrationDisposer(result.regId);
  }

  async function registerQuickTab(spec) {
    requirePermission('ui.quick', 'ctx.ui.quickTab()');
    if (!spec || typeof spec !== 'object') throw new Error('quickTab() 需要配置对象');
    const meta = {
      key: spec.key,
      label: spec.label,
      order: spec.order,
      hint: spec.hint,
      renderHandle: typeof spec.render === 'function' ? addHandler(spec.render, null) : undefined,
    };
    const result = await rpc('ui.quickTab', { spec: meta });
    return makeRegistrationDisposer(result.regId);
  }

  function makeSlotHost(targetId, meta) {
    const call = (op, value) => rpc('ui.slotHost', { targetId, op, value });
    return {
      kind: meta.kind,
      key: meta.key,
      pageName: meta.pageName || ('slot:' + pluginId.toLowerCase() + ':' + (meta.key || '').split('::').pop()),
      isOpen: () => !!meta.open,
      open: () => call('open'),
      close: () => call('close'),
      setStreaming: (on) => call('setStreaming', !!on),
      setBadge: (text) => call('setBadge', text === null || text === undefined ? null : String(text)),
      refresh: () => call('refresh'),
    };
  }

  function buildContext() {
    const settings = {
      get(key, fallback) {
        requirePermission('plugin.settings', 'ctx.settings.get()');
        return rpc('settings.get', { key, fallback });
      },
      set(key, value) {
        requirePermission('plugin.settings', 'ctx.settings.set()');
        return rpc('settings.set', { key, value });
      },
      toggle(spec) { return registerToggle('settings.toggle', 'plugin.settings', spec); },
      page(spec) { return registerPage('settings.page', 'plugin.settings', spec); },
      async onChanged(key, listener) {
        requirePermission('plugin.settings', 'ctx.settings.onChanged()');
        if (typeof listener !== 'function') throw new Error('onChanged() 需要回调函数');
        await rpc('settings.subscribe', {});
        const entry = { key: typeof key === 'string' ? key : '', fn: listener };
        settingListeners.add(entry);
        return () => { settingListeners.delete(entry); };
      },
    };

    const quick = {
      toggle(spec) { return registerToggle('quick.toggle', 'plugin.quick', spec); },
      page(spec) { return registerPage('quick.page', 'plugin.quick', spec); },
      refresh() {
        requirePermission('plugin.quick', 'ctx.quick.refresh()');
        return rpc('quick.refresh', {});
      },
    };

    const platform = {
      call(target, api, op, params, options) {
        requirePermission('platform.call', 'ctx.platform.call()');
        return rpc('platform.call', {
          platform: target, api, op, params: params || {}, options: options || {},
        });
      },
      async provide(definition) {
        requirePermission('platform.provide', 'ctx.platform.provide()');
        if (!definition || typeof definition.id !== 'string' || !definition.id) {
          const error = new Error('平台插件需要通过 provide() 声明平台 id');
          error.code = 'bad_request';
          throw error;
        }
        if (typeof definition.name !== 'string' || !definition.name) {
          const error = new Error('平台插件需要声明平台 name');
          error.code = 'bad_request';
          throw error;
        }
        if (typeof definition.handler === 'function') {
          throw new Error('沙箱插件不支持前端函数型平台处理器；平台 API 必须由宿主清单 platform.ops 声明并通过 ctx.platform.call 访问');
        }
        let clone;
        try { clone = JSON.parse(JSON.stringify(definition)); } catch { throw new Error('平台定义必须是可序列化的纯数据'); }
        const result = await rpc('platform.provide', { definition: clone });
        return makeRegistrationDisposer(result.regId);
      },
      platforms() { return rpc('platform.query', { what: 'platforms' }); },
      enabled(target) { return rpc('platform.query', { what: 'enabled', target }); },
      callable(target) { return rpc('platform.query', { what: 'callable', target }); },
      displayName(target) { return rpc('platform.query', { what: 'displayName', target }); },
      async onChanged(listener) {
        if (typeof listener !== 'function') throw new Error('onChanged() 需要回调函数');
        await rpc('platform.onChanged', {});
        platformListeners.add(listener);
        return () => { platformListeners.delete(listener); };
      },
      async subscribeAvailability(listener) {
        if (typeof listener !== 'function') throw new Error('subscribeAvailability() 需要回调函数');
        await rpc('platform.subscribeAvailability', {});
        availabilityListeners.add(listener);
        return () => { availabilityListeners.delete(listener); };
      },
    };

    const home = {
      async registerTile(definition) {
        requirePermission('home.tile', 'ctx.home.registerTile()');
        if (!definition || typeof definition.id !== 'string' || !definition.id) throw new Error('registerTile() 需要磁贴 id');
        if (typeof definition.render !== 'function') throw new Error('registerTile() 需要 render(tileCtx)');
        const key = `${pluginId}::${definition.id}`;
        tileDefs.set(key, definition);
        const meta = {
          id: definition.id,
          title: definition.title,
          subtitle: definition.subtitle,
          icon: definition.icon,
          defaultSpan: definition.defaultSpan,
          minSpan: definition.minSpan,
          themes: definition.themes,
          defaultTheme: definition.defaultTheme,
          autoLayout: definition.autoLayout,
          refreshable: definition.refreshable,
        };
        const result = await rpc('home.registerTile', { meta });
        const registration = makeRegistrationDisposer(result.regId);
        return () => { tileDefs.delete(key); registration(); };
      },
      refreshTiles() {
        requirePermission('home.tile', 'ctx.home.refreshTiles()');
        return rpc('home.refreshTiles', {});
      },
    };

    const actions = {
      playTracks(tracks, index) {
        requirePermission('ui.actions', 'ctx.actions.playTracks()');
        return rpc('actions.playTracks', { tracks, index: typeof index === 'number' ? index : 0 });
      },
      openLogin(source) {
        requirePermission('ui.actions', 'ctx.actions.openLogin()');
        return rpc('actions.openLogin', { source });
      },
      openSettings(key) {
        requirePermission('ui.actions', 'ctx.actions.openSettings()');
        return rpc('actions.openSettings', { key });
      },
      openQuick(tab) {
        requirePermission('ui.actions', 'ctx.actions.openQuick()');
        return rpc('actions.openQuick', { tab });
      },
      focusSearch(query) {
        requirePermission('ui.actions', 'ctx.actions.focusSearch()');
        return rpc('actions.focusSearch', { query });
      },
      toast(text, kind) {
        requirePermission('ui.actions', 'ctx.actions.toast()');
        return rpc('actions.toast', { text, kind });
      },
      async onAuthChange(listener) {
        requirePermission('ui.actions', 'ctx.actions.onAuthChange()');
        if (typeof listener !== 'function') throw new Error('onAuthChange() 需要回调函数');
        await rpc('actions.onAuthChange', {});
        authListeners.add(listener);
        return () => { authListeners.delete(listener); };
      },
    };

    const storage = {
      get(key, fallback) {
        requirePermission('plugin.storage', 'ctx.storage.get()');
        return rpc('storage.get', { key, fallback });
      },
      set(key, value) {
        requirePermission('plugin.storage', 'ctx.storage.set()');
        return rpc('storage.set', { key, value });
      },
      remove(key) {
        requirePermission('plugin.storage', 'ctx.storage.remove()');
        return rpc('storage.remove', { key });
      },
    };

    const host = {
      invoke(port, action, params, options) {
        const permission = HOST_PORT_PERMISSIONS[port];
        if (!permission) return Promise.reject(Object.assign(new Error('未知宿主端口：' + port), { code: 'bad_port' }));
        requirePermission(permission, `ctx.host.invoke('${port}')`);
        return rpc('host.invoke', { port, action, params: params || {}, options: options || {} });
      },
      async on(port, listener) {
        const permission = HOST_PORT_PERMISSIONS[port];
        if (!permission) throw Object.assign(new Error('未知宿主端口：' + port), { code: 'bad_port' });
        requirePermission(permission, `ctx.host.on('${port}')`);
        if (typeof listener !== 'function') throw new Error('host.on() 需要回调函数');
        await rpc('host.subscribe', { port });
        const entry = { port, fn: listener };
        hostListeners.add(entry);
        return () => { hostListeners.delete(entry); };
      },
      available() { return true; },
    };

    return {
      plugin: {
        id: pluginId,
        name: pluginName,
        version: String(plugin.version || ''),
        author: String(plugin.author || ''),
        description: String(plugin.description || ''),
        contributions: Array.isArray(plugin.contributions) ? [...plugin.contributions] : [],
        permissions: Array.isArray(plugin.permissions) ? [...plugin.permissions] : [],
      },
      settings,
      quick,
      platform,
      home,
      actions,
      storage,
      host,
      ui: { h, rail: registerRail, quickTab: registerQuickTab },
      onCleanup(fn) {
        if (typeof fn === 'function') cleanups.push(fn);
      },
      isActive() { return active; },
    };
  }

  async function runCleanup() {
    for (const [ctxId, rec] of [...tileViews]) {
      try { if (rec.view && typeof rec.view.dispose === 'function') await rec.view.dispose(); } catch { /* ignore */ }
      tileViews.delete(ctxId);
    }
    for (const [targetId, fn] of [...fieldDisposers]) {
      try { await fn(); } catch { /* ignore */ }
      fieldDisposers.delete(targetId);
    }
    for (const [, view] of [...railViews]) {
      try { if (view && typeof view.dispose === 'function') await view.dispose(); } catch { /* ignore */ }
    }
    railViews.clear();
    for (const [, view] of [...quickTabViews]) {
      try { if (view && typeof view.dispose === 'function') await view.dispose(); } catch { /* ignore */ }
    }
    quickTabViews.clear();
    for (const fn of [...cleanups].reverse()) {
      try { await fn(); } catch { /* ignore */ }
    }
    cleanups.length = 0;
  }

  async function deactivate() {
    if (!active) return;
    active = false;
    await runCleanup();
  }

  async function handleRequest(msg) {
    let result = null;
    try {
      const p = msg.params || {};
      switch (msg.op) {
        case 'field.render': {
          const rec = handlers.get(p.handle);
          if (!rec || typeof rec.fn !== 'function') throw new Error('未找到自定义设置渲染函数');
          const host = makeFieldHost(p.targetId, p.host || {});
          const prevTarget = activeTargetId;
          activeTargetId = p.targetId;
          let out;
          try {
            out = rec.fn(host);
            if (out && typeof out.then === 'function') out = await out;
          } finally {
            activeTargetId = prevTarget;
          }
          let node = out;
          if (out && typeof out === 'object' && !Array.isArray(out) && 'element' in out) {
            node = out.element;
            if (typeof out.dispose === 'function') fieldDisposers.set(p.targetId, out.dispose);
          }
          result = { tree: serializeForTarget(node, p.targetId) };
          break;
        }
        case 'field.dispose': {
          const fn = fieldDisposers.get(p.targetId);
          fieldDisposers.delete(p.targetId);
          if (typeof fn === 'function') await fn();
          clearHandlersForTarget(p.targetId);
          result = {};
          break;
        }
        case 'rail.render': {
          const rec = handlers.get(p.handle);
          if (!rec || typeof rec.fn !== 'function') throw new Error('未找到导航入口渲染函数');
          const host = makeSlotHost(p.targetId, { kind: p.host && p.host.kind, key: p.host && p.host.key, open: p.host && p.host.open, pageName: p.host && p.host.pageName });
          const prevTarget = activeTargetId;
          activeTargetId = p.targetId;
          let out;
          try {
            out = rec.fn(host);
            if (out && typeof out.then === 'function') out = await out;
          } finally {
            activeTargetId = prevTarget;
          }
          let node = out;
          if (out && typeof out === 'object' && !Array.isArray(out) && 'element' in out) node = out.element;
          railViews.set(p.targetId, out && typeof out === 'object' ? out : { element: out });
          result = { tree: serializeForTarget(node, p.targetId) };
          break;
        }
        case 'rail.activate':
        case 'rail.deactivate':
        case 'rail.dispose': {
          const view = railViews.get(p.targetId);
          const fn = view && (msg.op === 'rail.activate' ? view.activate : msg.op === 'rail.deactivate' ? view.deactivate : view.dispose);
          if (msg.op === 'rail.dispose') {
            railViews.delete(p.targetId);
            clearHandlersForTarget(p.targetId);
          }
          if (typeof fn === 'function') await fn();
          result = {};
          break;
        }
        case 'quickTab.render': {
          const rec = handlers.get(p.handle);
          if (!rec || typeof rec.fn !== 'function') throw new Error('未找到快捷页签渲染函数');
          const host = makeSlotHost(p.targetId, { kind: 'quick', key: p.key });
          const prevTarget = activeTargetId;
          activeTargetId = p.targetId;
          let out;
          try {
            out = rec.fn(host);
            if (out && typeof out.then === 'function') out = await out;
          } finally {
            activeTargetId = prevTarget;
          }
          let node = out;
          if (out && typeof out === 'object' && !Array.isArray(out) && 'element' in out) node = out.element;
          quickTabViews.set(p.targetId, out && typeof out === 'object' ? out : { element: out });
          result = { tree: serializeForTarget(node, p.targetId) };
          break;
        }
        case 'quickTab.activate':
        case 'quickTab.deactivate':
        case 'quickTab.dispose': {
          const view = quickTabViews.get(p.targetId);
          const fn = view && (msg.op === 'quickTab.activate' ? view.activate : msg.op === 'quickTab.deactivate' ? view.deactivate : view.dispose);
          if (msg.op === 'quickTab.dispose') {
            quickTabViews.delete(p.targetId);
            clearHandlersForTarget(p.targetId);
          }
          if (typeof fn === 'function') await fn();
          result = {};
          break;
        }
        case 'tile.render': {
          const def = tileDefs.get(p.key);
          if (!def) throw new Error('未找到磁贴定义');
          const tileCtx = makeTileCtx(p.ctxId, p.targetId, p.tile || {}, p.size || { w: 3, h: 2 });
          let view = def.render(tileCtx);
          if (view && typeof view.then === 'function') view = await view;
          if (!view || typeof view !== 'object' || !('element' in view)) view = { element: view };
          tileViews.set(p.ctxId, { view, targetId: p.targetId });
          result = { tree: serializeForTarget(view.element, p.targetId) };
          break;
        }
        case 'tile.refresh': {
          const rec = tileViews.get(p.ctxId);
          if (rec && rec.view && typeof rec.view.refresh === 'function') {
            const out = await rec.view.refresh();
            if (out !== undefined) sendUiUpdate(rec.targetId, out);
          }
          result = {};
          break;
        }
        case 'tile.resize': {
          const rec = tileViews.get(p.ctxId);
          if (rec && rec.view && typeof rec.view.onResize === 'function') {
            const out = await rec.view.onResize(p.size || { w: 0, h: 0 });
            if (out !== undefined) sendUiUpdate(rec.targetId, out);
          }
          result = {};
          break;
        }
        case 'tile.dispose': {
          const rec = tileViews.get(p.ctxId);
          if (rec) {
            tileViews.delete(p.ctxId);
            clearHandlersForTarget(rec.targetId);
            if (rec.view && typeof rec.view.dispose === 'function') await rec.view.dispose();
          }
          result = {};
          break;
        }
        case 'activate': {
          if (activated) { result = {}; break; }
          if (!activateFn) throw new Error('插件入口缺少 activate(ctx) 导出');
          const ctx = buildContext();
          const returned = await activateFn(ctx);
          if (typeof returned === 'function') cleanups.push(returned);
          const deactivator = moduleRef && (moduleRef.deactivate || (moduleRef.default && moduleRef.default.deactivate));
          if (typeof deactivator === 'function') cleanups.push(deactivator);
          activated = true;
          result = {};
          break;
        }
        default:
          throw new Error(`未知的宿主请求：${msg.op}`);
      }
      post({ kind: 'response', id: msg.id, ok: true, result });
    } catch (error) {
      post({ kind: 'response', id: msg.id, ok: false, error: { message: errorMessage(error), code: errorCode(error) } });
    }
  }

  async function invokeHandler(msg) {
    const rec = handlers.get(msg.handlerId);
    if (!rec || typeof rec.fn !== 'function') return;
    const targetId = msg.targetId || rec.targetId || null;
    const prev = activeTargetId;
    activeTargetId = targetId;
    try {
      let out = rec.fn(msg.payload);
      if (out && typeof out.then === 'function') out = await out;
      if (targetId && out !== undefined && out !== null) {
        post({ kind: 'uiUpdate', targetId, tree: serializeForTarget(out, targetId) });
      }
    } catch (error) {
      post({ kind: 'handlerError', handlerId: msg.handlerId, message: errorMessage(error) });
    } finally {
      activeTargetId = prev;
    }
  }

  function dispatchNotify(msg) {
    const channel = msg.channel;
    try {
      if (channel === 'settingsChanged') {
        for (const entry of [...settingListeners]) {
          if (entry.key && entry.key !== msg.key) continue;
          try { entry.fn(msg.value); } catch { /* ignore */ }
        }
      } else if (channel === 'platformChanged') {
        for (const fn of [...platformListeners]) { try { fn(); } catch { /* ignore */ } }
      } else if (channel === 'availability') {
        for (const fn of [...availabilityListeners]) { try { fn(); } catch { /* ignore */ } }
      } else if (channel === 'authChanged') {
        for (const fn of [...authListeners]) { try { fn(); } catch { /* ignore */ } }
      } else if (channel === 'hostEvent') {
        for (const entry of [...hostListeners]) {
          if (entry.port !== msg.port) continue;
          try { entry.fn(msg.payload); } catch { /* ignore */ }
        }
      }
    } catch { /* ignore */ }
  }

  window.addEventListener('message', (event) => {
    if (event.source !== PARENT) return;
    const msg = event.data;
    if (!msg || msg.__ziluxSandbox !== 'to-plugin' || msg.instanceId !== instanceId) return;
    if (msg.kind === 'reply') {
      const p = pending.get(msg.id);
      if (!p) return;
      pending.delete(msg.id);
      if (msg.ok) { p.resolve(msg.result); return; }
      const error = new Error((msg.error && msg.error.message) || '调用失败');
      if (msg.error && msg.error.code) error.code = msg.error.code;
      p.reject(error);
      return;
    }
    if (msg.kind === 'request') { void handleRequest(msg); return; }
    if (msg.kind === 'invoke') { void invokeHandler(msg); return; }
    if (msg.kind === 'notify') { dispatchNotify(msg); return; }
    if (msg.kind === 'deactivate') { void deactivate(); return; }
  });

  (async () => {
    try {
      if (!config.entrySourceBase64) throw new Error(config.entryError || '缺少入口源码');
      const binary = atob(config.entrySourceBase64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
      const source = new TextDecoder('utf-8').decode(bytes);
      const blobUrl = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
      let mod;
      try {
        mod = await import(blobUrl);
      } finally {
        URL.revokeObjectURL(blobUrl);
      }
      moduleRef = mod;
      activateFn = mod.activate || (mod.default && mod.default.activate);
      if (typeof activateFn !== 'function') throw new Error('插件入口缺少 activate(ctx) 导出');
      post({ kind: 'ready' });
    } catch (error) {
      post({ kind: 'fatal', error: { message: errorMessage(error), code: errorCode(error) } });
    }
  })();
}
