/**
 * Zilux2 官方功能插件 · 手机遥控（feature.remote）。
 *
 * 插件拥有「设置 → 手机遥控」页：开关、局域网控制链接（复制 / 本机预览）、端口与运行状态。
 * 宿主只在提供 feature.remote 贡献点且启用的插件存在时才允许遥控服务监听端口；
 * 插件停用或卸载后监听立即停止，设置页与入口随之消失。
 */
import { h, toast } from '../ui/dom';
import { createSwitch } from '../ui/switchControl';
import type { PluginContext } from '../core/pluginActivation';

interface RemoteStatus {
  enabled: boolean;
  port: number;
  url: string;
  note: string;
  status: string;
  listening: boolean;
}

const EMPTY: RemoteStatus = { enabled: false, port: 0, url: '', note: '', status: '', listening: false };

function renderRemoteSettings(ctx: PluginContext): { element: HTMLElement; dispose: () => void } {
  const root = h('div', { class: 'plugin-remote-settings' });
  let disposed = false;
  let status: RemoteStatus = { ...EMPTY };
  let busy = false;

  const switchRow = (() => {
    const control = createSwitch({
      value: false,
      ariaLabel: '手机遥控开关',
      onChange: (next) => { void op('setEnabled', { enabled: next }); },
    });
    control.root.classList.add('set-switch');
    const row = h(
      'div',
      { class: 'field set-row' },
      h(
        'div',
        { class: 'set-row-main' },
        h('div', { class: 'field-label set-row-label', text: '手机遥控' }),
        h('div', { class: 'field-hint set-row-hint', text: '手机连同一个 Wi-Fi，打开控制链接即可控制播放。默认关闭，开启后只在本机局域网监听，不做公网穿透。' }),
      ),
      h('div', { class: 'set-row-control' }, control.root),
    );
    return { row, control };
  })();

  const linkInput = h('input', {
    class: 'updates-input', type: 'text', readonly: 'readonly', spellcheck: 'false', placeholder: '（未开启）', 'aria-label': '手机遥控链接',
  }) as HTMLInputElement;
  const copyBtn = h('button', { class: 'plugin-btn', type: 'button', text: '复制链接' }) as HTMLButtonElement;
  const openBtn = h('button', { class: 'plugin-btn', type: 'button', text: '本机预览' }) as HTMLButtonElement;
  copyBtn.addEventListener('click', () => {
    const url = status.url;
    if (!url) return;
    const done = (ok: boolean): void => {
      if (ok) toast('控制链接已复制');
      else toast('复制失败，请手动选中链接复制', 'error');
    };
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        void navigator.clipboard.writeText(url).then(() => done(true), () => done(false));
        return;
      }
    } catch { /* fall through */ }
    try {
      linkInput.focus();
      linkInput.select();
      done(document.execCommand('copy'));
    } catch {
      done(false);
    }
  });
  openBtn.addEventListener('click', () => {
    if (!status.url) return;
    void op('openUrl', { url: status.url }).catch(() => undefined);
  });
  const linkRow = h(
    'div',
    { class: 'field set-row is-stacked' },
    h(
      'div',
      { class: 'set-row-main' },
      h('div', { class: 'field-label set-row-label', text: '控制链接' }),
      h('div', { class: 'field-hint set-row-hint', text: '链接里带着一次性令牌，别往外发；手机和电脑要在同一个局域网里。' }),
    ),
    h('div', { class: 'set-row-control plugin-remote-link' }, linkInput, copyBtn, openBtn),
  );

  const portInput = h('input', {
    class: 'updates-input plugin-field-input', type: 'number', min: '0', max: '65535', step: '1', 'aria-label': '手机遥控端口',
  }) as HTMLInputElement;
  const applyPortBtn = h('button', { class: 'plugin-btn', type: 'button', text: '应用端口' }) as HTMLButtonElement;
  applyPortBtn.addEventListener('click', () => {
    const port = Number(portInput.value) || 0;
    void op('setPort', { port: Math.max(0, Math.min(65535, Math.round(port))) });
  });
  const resetBtn = h('button', { class: 'plugin-btn', type: 'button', text: '重置令牌' }) as HTMLButtonElement;
  resetBtn.addEventListener('click', () => { void op('resetToken', {}); });
  const portRow = h(
    'div',
    { class: 'field set-row is-stacked' },
    h(
      'div',
      { class: 'set-row-main' },
      h('div', { class: 'field-label set-row-label', text: '端口' }),
      h('div', { class: 'field-hint set-row-hint', text: '0 表示由宿主自动挑一个空闲端口；固定端口被占用时会自动改用其它端口并在下方提示。' }),
    ),
    h('div', { class: 'set-row-control plugin-remote-port' }, portInput, applyPortBtn, resetBtn),
  );

  const statusLine = h('div', { class: 'field-hint plugin-remote-status', role: 'status', 'aria-live': 'polite' });
  root.append(switchRow.row, linkRow, portRow, statusLine);

  const paint = (): void => {
    switchRow.control.setValue(status.enabled, { silent: true, animate: false });
    linkInput.value = status.url || '';
    linkInput.placeholder = status.enabled ? '（未在监听）' : '（未开启）';
    openBtn.disabled = !status.url;
    copyBtn.disabled = !status.url;
    if (document.activeElement !== portInput) portInput.value = String(status.port || 0);
    const parts = [status.status, status.listening && status.enabled ? `正在监听 ${status.port}` : ''].filter(Boolean);
    statusLine.textContent = parts.join(' · ') || status.note || '';
  };

  const load = async (): Promise<void> => {
    try {
      const next = await ctx.host.invoke<RemoteStatus>('remote', 'status');
      if (disposed) return;
      status = { ...EMPTY, ...(next || {}) };
      paint();
    } catch {
      /* 静默：轮询失败时保留最后一次状态，下次再试 */
    }
  };

  const op = async (action: string, params: Record<string, unknown>): Promise<void> => {
    if (busy) return;
    busy = true;
    try {
      const next = await ctx.host.invoke<RemoteStatus>('remote', action, params);
      if (disposed) return;
      status = { ...EMPTY, ...(next || {}) };
      paint();
    } catch (error) {
      if (disposed) return;
      const message = error instanceof Error ? error.message : String(error);
      toast(message || '手机遥控操作没有完成', 'error');
      await load();
    } finally {
      busy = false;
    }
  };

  paint();
  void load();
  const timer = window.setInterval(() => {
    if (disposed || document.visibilityState === 'hidden') return;
    void load();
  }, 1500);

  return {
    element: root,
    dispose: () => {
      disposed = true;
      window.clearInterval(timer);
      try { switchRow.control.destroy(); } catch { /* ignore */ }
    },
  };
}

export function activate(ctx: PluginContext): void {
  ctx.settings.page({
    key: 'remote',
    title: '手机遥控',
    section: '手机遥控',
    quick: false,
    hint: '用同一局域网里的手机浏览器控制 Zilux2 的播放、队列、搜索与歌词。',
    fields: [
      {
        kind: 'custom',
        key: 'remote',
        render: () => renderRemoteSettings(ctx),
      },
    ],
  });
}
