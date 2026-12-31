/**
 * 歌词效果设置面板里的统一「透明背景」开关。
 *
 * 17 个效果面板的壳子各不相同（世界系用 openWorldSheet，其它各自拼 .ts-panel），但都沿用
 * .ts-left > .ts-groups > .ts-group / .ts-row 这套统一设置样式。这里在面板打开后，把同一块
 * 「背景透明模式」分组插到参数列表最上面：样式、开关内核（createSwitch / .pill-switch）与
 * 其它设置项完全一致，17 个面板无需各写一套 UI。
 */
import '../styles/lyricTransparency.css';
import { h } from './dom';
import { createSwitch } from './switchControl';
import {
  isLyricEffectTransparent,
  onLyricEffectTransparency,
  setLyricEffectTransparent,
} from './lyricTransparency';

function findEffectPanel(): HTMLElement | null {
  const panels = Array.from(document.querySelectorAll<HTMLElement>('.ts-panel'));
  for (let i = panels.length - 1; i >= 0; i--) {
    const panel = panels[i];
    if (!panel.isConnected) continue;
    if (panel.querySelector('.lyric-transparency-group')) return panel;
    if (panel.querySelector('.ts-left .ts-groups')) return panel;
  }
  return null;
}

/**
 * 在刚打开的效果设置面板顶部加入「透明背景」开关。面板可能异步挂载，找不到时按帧重试。
 * 同一个面板只插入一次（按 .lyric-transparency-group 去重）。
 */
export function installEffectTransparencyToggle(effectId: string, attempt = 0): void {
  const panel = findEffectPanel();
  if (!panel) {
    if (attempt < 60) requestAnimationFrame(() => installEffectTransparencyToggle(effectId, attempt + 1));
    return;
  }
  if (panel.querySelector('.lyric-transparency-group')) return;
  const groups = panel.querySelector<HTMLElement>('.ts-left .ts-groups');
  if (!groups) {
    if (attempt < 60) requestAnimationFrame(() => installEffectTransparencyToggle(effectId, attempt + 1));
    return;
  }

  const control = createSwitch({
    value: isLyricEffectTransparent(effectId),
    labels: ['关', '开'],
    titles: ['保留这个效果自带的背景', '隐藏效果自绘的背景，透出页面背景'],
    ariaLabel: '透明背景',
    className: 'lyric-transparency-switch',
    onChange: (on) => setLyricEffectTransparent(effectId, on),
  });
  const row = h(
    'div',
    { class: 'ts-row lyric-transparency-row' },
    h(
      'div',
      { class: 'ts-row-head lyric-transparency-head' },
      h('span', { class: 'ts-label', text: '透明背景' }),
      control.root,
    ),
    h('div', {
      class: 'ts-hint lyric-transparency-hint',
      text: '开启后不再绘制这个效果自带的背景，壁纸、封面或主题底色会直接透出来；效果原有的背景选项保持不变，关掉即可恢复。',
    }),
  );
  const group = h(
    'div',
    { class: 'ts-group lyric-transparency-group', 'data-effect': effectId },
    h('div', { class: 'ts-group-title', text: '背景透明模式' }),
    row,
  );
  groups.prepend(group);

  const off = onLyricEffectTransparency((id, on) => {
    if (id === effectId && panel.isConnected) control.setValue(on, { animate: true, silent: true });
  });
  let observer: MutationObserver | null = null;
  const cleanup = () => {
    if (panel.isConnected) return;
    off();
    observer?.disconnect();
    observer = null;
  };
  const host = panel.parentElement ?? panel.parentNode;
  if (host) {
    observer = new MutationObserver(cleanup);
    observer.observe(host, { childList: true });
  }
}
