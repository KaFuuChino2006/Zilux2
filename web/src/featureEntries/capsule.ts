/**
 * Zilux2 官方功能插件 · 桌面胶囊（desktop.capsule）。
 *
 * 插件拥有「设置 → 桌面胶囊」整页设置 UI（总开关、内容预设、截图可见、悬停控制、歌词、频谱、
 * 系统音量键、全屏避让、停留时长），通过宿主端口 capsule 读写宿主持久化的 osd 设置；
 * 宿主只在提供 desktop.capsule 贡献点且启用的插件存在时才允许胶囊窗口弹出。
 */
import { h, toast } from '../ui/dom';
import { createSwitch, type SwitchControl } from '../ui/switchControl';
import type { PluginContext } from '../core/pluginActivation';

interface CapsuleSettings {
  enabled: boolean;
  hoverControls: boolean;
  showLyrics: boolean;
  showSpectrum: boolean;
  systemVolumeKeys: boolean;
  avoidFullscreen: boolean;
  showInScreenshots: boolean;
  holdMs: number;
}

type CapsuleKey = keyof CapsuleSettings;

const DEFAULTS: CapsuleSettings = {
  enabled: false,
  hoverControls: false,
  showLyrics: false,
  showSpectrum: false,
  systemVolumeKeys: false,
  avoidFullscreen: false,
  showInScreenshots: false,
  holdMs: 1500,
};

interface Preset {
  label: string;
  detail: string;
  patch: Partial<CapsuleSettings>;
  matches: (osd: CapsuleSettings) => boolean;
}

const PRESETS: Preset[] = [
  {
    label: '纯歌词',
    detail: '只保留歌词与歌手信息，不自动展开播放控制或频谱',
    patch: { showLyrics: true, showSpectrum: false, hoverControls: false },
    matches: (osd) => osd.showLyrics && !osd.showSpectrum && !osd.hoverControls,
  },
  {
    label: '歌词 + 播放控制',
    detail: '显示歌词，鼠标悬停时展开上一首、播放/暂停、下一首与进度条',
    patch: { showLyrics: true, showSpectrum: false, hoverControls: true },
    matches: (osd) => osd.showLyrics && !osd.showSpectrum && osd.hoverControls,
  },
  {
    label: '歌词 + 频谱',
    detail: '同时显示当前歌词与系统真实音频频谱律动条（保留悬停播放控制设置）',
    patch: { showLyrics: true, showSpectrum: true },
    matches: (osd) => osd.showLyrics && osd.showSpectrum,
  },
];

function toggleRow(
  label: string, hint: string, onChange: (next: boolean) => void,
): { row: HTMLDivElement; control: SwitchControl } {
  const control = createSwitch({ value: false, onChange });
  control.root.classList.add('set-switch');
  const row = h(
    'div',
    { class: 'field set-row' },
    h(
      'div',
      { class: 'set-row-main' },
      h('div', { class: 'field-label set-row-label', text: label }),
      h('div', { class: 'field-hint set-row-hint', text: hint }),
    ),
    h('div', { class: 'set-row-control' }, control.root),
  );
  return { row, control };
}

function setRowDisabled(row: HTMLElement, disabled: boolean): void {
  row.classList.toggle('is-disabled', disabled);
  row.querySelectorAll<HTMLButtonElement | HTMLInputElement>('button, input').forEach((node) => {
    node.disabled = disabled;
  });
}

function renderCapsuleSettings(ctx: PluginContext): { element: HTMLElement; dispose: () => void } {
  const root = h('div', { class: 'plugin-capsule-settings' });
  let disposed = false;
  let current: CapsuleSettings = { ...DEFAULTS };
  let loaded = false;
  const switches = new Map<CapsuleKey, SwitchControl>();
  const rows = new Map<CapsuleKey, HTMLElement>();
  let presetButtons: Array<{ preset: Preset; button: HTMLButtonElement }> = [];
  let holdCommitTimer = 0;
  let pendingHold: number | null = null;

  const apply = async (patch: Partial<CapsuleSettings>, announce?: string): Promise<void> => {
    try {
      const result = await ctx.host.invoke<{ settings: CapsuleSettings }>('capsule', 'patch', { patch });
      if (disposed) return;
      if (result && result.settings) current = { ...DEFAULTS, ...result.settings };
      loaded = true;
      paint();
      if (announce) toast(announce);
    } catch (error) {
      if (disposed) return;
      paint();
      const message = error instanceof Error ? error.message : String(error);
      toast(message || '桌面胶囊设置没有保存', 'error');
    }
  };

  const addToggle = (
    key: CapsuleKey, label: string, hint: string,
    options: { child?: boolean; announce?: (value: boolean) => string } = {},
  ): void => {
    const { row, control } = toggleRow(label, hint, (value) => {
      void apply({ [key]: value } as Partial<CapsuleSettings>, options.announce?.(value));
    });
    switches.set(key, control);
    rows.set(key, row);
    if (options.child) row.dataset.capsuleChild = '1';
    root.append(row);
  };

  // 总开关
  addToggle(
    'enabled',
    '桌面胶囊（灵动岛）',
    '歌曲切换、系统/应用音量和输出切换时在屏幕顶部显示桌面胶囊；关闭后立即收起并不再弹出，同时恢复 Windows 原生音量键反馈',
    { announce: (value) => (value ? '已开启桌面胶囊' : '已关闭桌面胶囊') },
  );

  // 胶囊内容预设
  const presetRow = h(
    'div',
    { class: 'field is-stacked' },
    h('div', { class: 'field-label', text: '胶囊内容预设' }),
  );
  const presetButtonsHost = h('div', { class: 'playlist-io-actions' });
  presetButtons = PRESETS.map((preset) => {
    const button = h('button', { class: 'btn btn-sm', type: 'button', title: preset.detail, text: preset.label });
    button.addEventListener('click', () => {
      void apply(preset.patch, `桌面胶囊已切换为「${preset.label}」`);
    });
    presetButtonsHost.append(button);
    return { preset, button };
  });
  presetRow.append(presetButtonsHost, h('div', { class: 'field-hint', text: '一键切换歌词、播放控制与频谱的组合，仍可在下方逐项微调。' }));
  root.append(presetRow);

  addToggle(
    'showInScreenshots',
    '在截图和录屏中显示',
    '默认不出现在截图、录屏与直播画面中。开启后会撤掉窗口的捕获屏蔽，改用常驻玻璃底色（不再实时取景桌面）；关闭后恢复磨砂取景与截图隐藏',
    { child: true },
  );
  addToggle(
    'hoverControls',
    '悬停展开播放控制',
    '鼠标移到歌曲胶囊上时展开上一首、播放/暂停、下一首和可拖动进度条；移开后自动收回到简洁歌词胶囊',
    { child: true },
  );
  addToggle(
    'showLyrics',
    '显示当前歌词',
    '收起时第二行显示当前歌词（没有歌词时显示歌手），展开后同时显示歌手与歌词',
    { child: true },
  );
  addToggle(
    'showSpectrum',
    '显示真实音频频谱',
    '从系统输出环回采样绘制实时律动条；捕获不可用或音频设备不支持时自动隐藏，不影响播放',
    { child: true },
  );
  addToggle(
    'systemVolumeKeys',
    '接管系统音量键',
    '按键盘音量/静音键时调节 Windows 系统主音量并显示 Zilux2 HUD；点击 HUD 可打开逐应用混音面板。关闭后使用 Windows 原生音量提示',
    { child: true },
  );
  addToggle(
    'avoidFullscreen',
    '全屏时自动避让',
    '前台应用全屏时暂时隐藏胶囊，音量键仍然生效；退出全屏后下一条提示再恢复显示',
    { child: true },
  );

  // 自动收起前停留（毫秒 → 秒）
  const holdFormat = (value: number): string => `${(value / 1000).toFixed(1)} 秒`;
  const holdValueLabel = h('span', { class: 'field-slider-value', text: holdFormat(DEFAULTS.holdMs) });
  const holdSlider = h('input', {
    class: 'slider', type: 'range', min: '1500', max: '6000', step: '100', value: String(DEFAULTS.holdMs), 'aria-label': '自动收起前停留',
  }) as HTMLInputElement;
  const commitHold = (next: number): void => {
    if (!loaded) return;
    void apply({ holdMs: next });
  };
  holdSlider.addEventListener('input', () => {
    const next = Number(holdSlider.value);
    holdValueLabel.textContent = holdFormat(next);
    if (holdCommitTimer) {
      pendingHold = next;
      return;
    }
    commitHold(next);
    holdCommitTimer = window.setTimeout(() => {
      holdCommitTimer = 0;
      const latest = pendingHold;
      pendingHold = null;
      if (latest !== null) commitHold(latest);
    }, 120);
  });
  const holdRow = h(
    'div',
    { class: 'field field-slider set-row', 'data-capsule-child': '1' },
    h('div', { class: 'set-row-main' }, h('div', { class: 'field-label set-row-label', text: '自动收起前停留' })),
    h('div', { class: 'set-row-control field-slider-control' }, holdValueLabel, holdSlider),
  );
  root.append(holdRow);
  root.append(h('div', {
    class: 'field-hint',
    text: '悬停或操作播放控制时会自动延长停留。磨砂取景不可用时自动退回当前主题的玻璃底色，不会让弹窗消失或卡住。',
  }));

  const paint = (): void => {
    const osd = current;
    for (const [key, control] of switches) {
      control.setValue(osd[key] === true, { silent: true, animate: false });
    }
    for (const [key, row] of rows) {
      if (key === 'enabled') continue;
      if (row.dataset.capsuleChild === '1') setRowDisabled(row, !osd.enabled);
    }
    setRowDisabled(holdRow, !osd.enabled);
    holdSlider.value = String(osd.holdMs);
    holdValueLabel.textContent = holdFormat(osd.holdMs);
    for (const { preset, button } of presetButtons) {
      button.classList.toggle('is-on', preset.matches(osd));
    }
  };

  // 首次读取：以宿主持久化的设置为准（页面设置里的 osd 段与宿主同源）。
  void ctx.host.invoke<{ settings: CapsuleSettings }>('capsule', 'get').then((result) => {
    if (disposed) return;
    if (result && result.settings) current = { ...DEFAULTS, ...result.settings };
    loaded = true;
    paint();
  }).catch((error) => {
    if (disposed) return;
    const message = error instanceof Error ? error.message : String(error);
    toast(message || '读取桌面胶囊设置失败', 'error');
  });

  paint();

  return {
    element: root,
    dispose: () => {
      disposed = true;
      window.clearTimeout(holdCommitTimer);
      for (const control of switches.values()) {
        try { control.destroy(); } catch { /* ignore */ }
      }
      switches.clear();
    },
  };
}

export function activate(ctx: PluginContext): void {
  ctx.settings.page({
    key: 'capsule',
    title: '桌面胶囊（灵动岛）',
    section: '桌面胶囊',
    quick: false,
    hint: '歌曲切换、系统/应用音量和输出切换时在屏幕顶部显示的悬浮胶囊；可单独开关，并设置截图/录屏可见、悬停控制、歌词、频谱与系统音量键接管。',
    fields: [
      {
        kind: 'custom',
        key: 'capsule',
        render: () => renderCapsuleSettings(ctx),
      },
    ],
  });
}
