// Zilux2 第三方插件模板（自包含 ESM，不要 import 裸模块名）。
//
// 用户安装的第三方插件运行在宿主提供的隔离沙箱 iframe 中（不透明来源、无 allow-same-origin）：
//   - 不能直接访问宿主 document / localStorage / Cookie / window.chrome.webview；
//   - 只能使用 activate(ctx) 提供的 ctx 能力（异步、按 plugin.json permissions 逐项鉴权）；
//   - 界面不用手写 DOM，而是用 ctx.ui.h(tag, attrs?, ...children) 生成声明式界面树，
//     由宿主按白名单标签/属性/事件安全渲染；交互更新通过 tile.update(ui) / host.set(ui) 提交。
//
// 权限与贡献必须与 plugin.json 一致：
//   home.tile       → ctx.home.registerTile / refreshTiles（贡献：home.tile.hello）
//   plugin.quick    → ctx.quick.page / toggle / refresh
//   plugin.settings → ctx.settings.toggle / page / get / set / onChanged
//   plugin.storage  → ctx.storage.get / set / remove（每个插件独立命名空间）
//   ui.actions      → ctx.actions.toast / openSettings / openQuick / ...
const STORE_CLICKS = 'clicks';

export async function activate(ctx) {
  const { h } = ctx.ui;
  const plugin = ctx.plugin;

  let clicks = Math.max(0, Math.trunc(Number(await ctx.storage.get(STORE_CLICKS, 0)) || 0));
  let enabled = (await ctx.settings.get('enabled', true)) !== false;

  const setEnabledState = async (value) => {
    enabled = value !== false;
    ctx.home.refreshTiles();
  };

  // ① 便捷设置里的开关：值是异步读写的；onChanged 会在开关变动时通知插件（磁贴随之刷新）。
  await ctx.settings.toggle({
    key: 'enabled',
    label: '你好，Zilux2',
    hint: '第三方插件模板：关闭后磁贴仍在，但会显示为已关闭状态。',
    tab: 'play',
    default: true,
    onChange: (value) => setEnabledState(value),
  });

  // ② 便捷设置里的插件页：按钮演示 ctx.storage + ctx.actions.toast；
  //    custom 字段演示在沙箱内用声明式界面自绘区域（开关 + 文案），通过 host.set 局部刷新。
  const bump = async () => {
    clicks += 1;
    await ctx.storage.set(STORE_CLICKS, clicks);
    ctx.home.refreshTiles();
    await ctx.actions.toast(`你好！已点击 ${clicks} 次`, 'success');
  };

  await ctx.quick.page({
    key: 'hello-panel',
    title: '你好，Zilux2',
    label: '你好',
    hint: '这是模板自带的插件设置页，所有控件都沿用 Zilux2 统一样式。',
    icon: 'Hi',
    tab: 'play',
    order: 80,
    fields: [
      {
        kind: 'button',
        key: 'ping',
        label: '向磁贴问好',
        hint: '每点一次，磁贴上的问候计数 +1（保存在插件自己的存储里）。',
        buttonLabel: '点我 +1',
        onClick: bump,
      },
      {
        kind: 'custom',
        key: 'hello-preview',
        label: '沙箱自绘区域',
        hint: '声明式 UI：只允许白名单标签与 zp-* 样式类，不能注入任意 HTML 或自定义脚本。',
        render: async (host) => {
          const current = Number(await ctx.storage.get(STORE_CLICKS, 0)) || 0;
          const preview = h('div', { class: 'zp-col' },
            h('div', { class: 'zp-row' },
              host.createSwitch({
                value: enabled,
                ariaLabel: '启用「你好」磁贴按钮',
                onChange: async (value) => { await ctx.settings.set('enabled', enabled = value !== false); ctx.home.refreshTiles(); },
              }),
              h('span', { class: 'zp-muted' }, enabled ? '磁贴按钮已启用' : '磁贴按钮已关闭'),
            ),
            h('span', { class: 'zp-muted' }, `当前点击：${current} 次`),
          );
          host.set(preview);
          return preview;
        },
      },
    ],
  });

  // ③ 首页磁贴：插件自己声明主题清单与含义，宿主只负责布局和切换。
  //    themes 的每一项都会出现在主题下拉框里；render 根据 tile.tile.theme 画对应界面。
  //    render 可以是异步函数；返回的 view 可提供 refresh / onResize / dispose。
  await ctx.home.registerTile({
    id: 'hello',
    title: '你好，Zilux2',
    subtitle: '第三方沙箱插件模板',
    icon: 'Hi',
    defaultSpan: { w: 4, h: 2 },
    minSpan: { w: 2, h: 1 },
    themes: [
      { id: 'original', name: '原版磁贴', hint: '保持原版卡片骨架，只用宿主排版', chrome: 'card' },
      { id: 'minimal', name: '极简留言', hint: '只留下一个超大问候和一个按钮', chrome: 'bare' },
      { id: 'terminal', name: '终端窗口', hint: '把点击次数显示成命令行日志', chrome: 'bare' },
    ],
    defaultTheme: 'original',
    refreshable: true,
    render: async (tile) => {
      const draw = () => {
        const theme = tile.tile.theme;
        const label = clicks > 0 ? `再打个招呼 (+${clicks + 1})` : '打个招呼 +1';
        if (theme === 'minimal') {
          return h('div', { class: 'zp-ui zp-col' },
            h('div', { class: 'zp-title' }, `${clicks} 次问候`),
            h('button', {
              type: 'button', class: 'zp-btn', disabled: !enabled,
              onClick: async () => { if (!enabled) return; await bump(); tile.update(draw()); },
            }, label),
          );
        }
        if (theme === 'terminal') {
          return h('div', { class: 'zp-ui zp-col' },
            h('div', { class: 'zp-muted' }, `> hello --count ${clicks}`),
            h('button', {
              type: 'button', class: 'zp-btn', disabled: !enabled,
              onClick: async () => { if (!enabled) return; await bump(); tile.update(draw()); },
            }, '执行 +1'),
          );
        }
        return h('div', { class: 'zp-ui zp-col' },
          h('div', { class: 'zp-title' }, plugin.name),
          h('div', { class: 'zp-muted' }, enabled
            ? `主题：${theme} · 已点击 ${clicks} 次`
            : '插件当前已关闭，可在「便捷设置 → 播放」重新打开。'),
          h('button', {
            type: 'button', class: 'zp-btn', disabled: !enabled,
            onClick: async () => { if (!enabled) return; await bump(); tile.update(draw()); },
          }, label),
        );
      };
      return {
        element: draw(),
        refresh: async () => {
          clicks = Math.max(0, Math.trunc(Number(await ctx.storage.get(STORE_CLICKS, 0)) || 0));
          tile.update(draw());
        },
        onResize: () => { /* 需要按尺寸重排时在这里响应；新界面用返回的声明式树或 tile.update(...) 提交 */ },
        dispose: () => { /* 清理插件自己创建的定时器/订阅；ctx 注册的资源由宿主统一回收 */ },
      };
    },
  });

  // 停用/卸载时宿主会先让 ctx.isActive() 变为 false，再逆序调用返回的清理函数与 onCleanup 注册的回调。
  ctx.onCleanup(() => { /* 额外清理写在这里 */ });
  return async () => { /* activate 返回的清理函数（可选） */ };
}
