import { host, hostAvailable, postMessage } from '../core/bridge';
import { getSettings, onSettingsChange, patchSettings } from '../core/settings';
import { h, toast } from './dom';
import { LYRIC_STYLES, lyricStyle, onLyricStyle, setLyricStyle, type LyricStyle } from './lyricStyle';
import { availableLumiereModes } from './lyricEffectRegistry';
import { lyricsLumiereMode, setLyricsLumiereMode } from './lyrics';
import '../styles/live-output-settings.css';

interface LiveInfo {
  enabled?: boolean;
  url?: string;
  stateUrl?: string;
  error?: string;
}

let bridgeInstalled = false;
let info: LiveInfo = {};
const infoListeners = new Set<() => void>();

/** 接收宿主报告的 OBS 输出状态；面板和宿主共用这一份最新结果。 */
export function installLiveLyricsInfoBridge(): void {
  if (bridgeInstalled) return;
  bridgeInstalled = true;
  host.onMessage((message) => {
    if (message.type !== 'liveLyricsInfo') return;
    info = (message.info ?? {}) as LiveInfo;
    for (const listener of infoListeners) listener();
  });
}

async function copyText(text: string, ok: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    toast(ok);
    return;
  } catch { /* WebView2 的本地页面可能拒绝异步剪贴板，退回选区复制。 */ }
  const area = h('textarea', { style: 'position:fixed;left:-9999px;top:0' });
  area.value = text;
  document.body.append(area);
  area.select();
  try {
    if (document.execCommand('copy')) toast(ok);
    else toast('复制没有成功，请手动选中地址复制');
  } catch {
    toast('复制没有成功，请手动选中地址复制');
  }
  area.remove();
}

/**
 * “设置 → OBS录制/直播设置”。只沿用设置页的原生设置行（.field.set-row /
 * .set-row-* / .seg / .pill-switch / .set-note），不另做宣传卡片：
 * 输出状态是总开关行里的 .set-value 文本，其余每一项都是一行标准设置。
 * 输出内容由真实的歌词舞台负责，这里只管理开关、传输、背景与效果选择。
 */
export function buildLiveLyricsSettingsSection(): { element: HTMLElement; dispose: () => void } {
  installLiveLyricsInfoBridge();
  const root = h('div', { class: 'live-obs-settings' });
  const disposers: Array<() => void> = [];

  const requestInfo = (): void => {
    if (hostAvailable()) postMessage({ v: 1, type: 'liveLyricsInfo' });
  };

  const segButton = (label: string, active: boolean, onClick: () => void, title = ''): HTMLButtonElement => {
    const button = h('button', {
      class: `seg-btn${active ? ' is-on' : ''}`,
      type: 'button',
      text: label,
      title: title || undefined,
      'aria-pressed': String(active),
    });
    button.addEventListener('click', onClick);
    return button;
  };

  const paint = (): void => {
    const live = getSettings().liveLyrics;
    const available = hostAvailable();
    const running = live.enabled && available && !info.error && info.enabled === true && Boolean(info.url);
    // 状态用原生 .set-value 文本贴在总开关左侧：运行中跟随强调色，其余保持次要文字。
    const statusText = !live.enabled ? '已关闭' : !available ? '仅限桌面程序' : running ? '正在输出' : '正在准备';
    const status = h('span', {
      class: `set-value obs-live-status${running ? ' is-running' : !live.enabled || !available ? ' is-muted' : ''}`,
      role: 'status',
      'aria-live': 'polite',
      text: statusText,
    });

    const setEnabled = (enabled: boolean): void => {
      if (getSettings().liveLyrics.enabled === enabled) return;
      patchSettings({ liveLyrics: { enabled } });
      requestInfo();
    };
    const offButton = h('button', {
      class: `pill-switch-btn${live.enabled ? '' : ' is-on'}`,
      type: 'button',
      text: '关',
      'aria-pressed': String(!live.enabled),
      'aria-label': '关闭直播歌词输出',
    });
    const onButton = h('button', {
      class: `pill-switch-btn${live.enabled ? ' is-on' : ''}`,
      type: 'button',
      text: '开',
      'aria-pressed': String(live.enabled),
      'aria-label': '开启直播歌词输出',
    });
    offButton.addEventListener('click', () => setEnabled(false));
    onButton.addEventListener('click', () => setEnabled(true));
    const enableSwitch = h('div', {
      class: `pill-switch set-switch${live.enabled ? ' is-on' : ''}`,
      role: 'group',
      'aria-label': '直播歌词输出开关',
    }, h('div', { class: 'pill-switch-thumb' }), offButton, onButton);
    const masterHint = live.enabled
      ? '已开启；在 OBS 中添加浏览器源并粘贴下方地址即可。可以只开着主界面正常听歌，也可在 OBS、直播姬或其他采集工具里单独显示歌词画面。'
      : '默认关闭；开启后立即启动本机浏览器源。可以只开着主界面正常听歌，也可在 OBS、直播姬或其他采集工具里单独显示歌词画面。';
    const masterRow = h('div', { class: 'field set-row' },
      h('div', { class: 'set-row-main' },
        h('div', { class: 'field-label set-row-label', text: '启用输出' }),
        h('div', { class: 'field-hint set-row-hint', text: masterHint }),
      ),
      h('div', { class: 'set-row-control' }, status, enableSwitch),
    );

    const sourceHint = '本地浏览器源：在 OBS 添加「浏览器源」，粘贴下方地址，画面会跟随来源尺寸自动铺满。地址只在本机可访问，主程序退出后停止响应。';
    const sourceField = h('div', { class: 'field set-row is-stacked obs-live-source' },
      h('div', { class: 'set-row-main' },
        h('div', { class: 'field-label set-row-label', text: '浏览器源' }),
      ),
    );

    {
      const url = info.url ?? '';
      const input = h('input', {
        class: 'updates-input obs-live-url-input',
        type: 'text',
        readonly: '',
        spellcheck: 'false',
        'aria-label': 'OBS 浏览器源固定地址',
        placeholder: !live.enabled ? '开启直播歌词输出后生成固定地址' : available ? '正在启动本地画面服务…' : '请在桌面程序中开启并复制地址',
      }) as HTMLInputElement;
      input.value = url;
      const copy = h('button', {
        class: 'btn obs-live-copy',
        type: 'button',
        text: '复制地址',
        disabled: !url,
      }) as HTMLButtonElement;
      copy.addEventListener('click', () => { if (url) void copyText(url, '已复制 OBS 浏览器源地址'); });
      const sourceError = available && info.error ? info.error : '';
      const sourceNote = sourceError
        ? sourceError
        : url
          ? '地址由本机固定端口和此设备的随机访问令牌组成；令牌保存在本机，仅重装或删除用户数据后会变化。不要把地址发给别人。'
          : available
            ? '开启后宿主会在本机回环地址启动只读歌词画面，默认端口 48620；不开放局域网访问，也不提供远程控制。'
            : '当前是浏览器预览，可先保存输出偏好；固定地址由桌面程序生成。';
      const sourceHintBlock = h('div', { class: 'field-hint set-row-hint obs-live-source-hint' },
        h('p', { text: sourceHint }),
        h('p', { class: `obs-live-source-note${sourceError ? ' is-error' : ''}`, role: sourceError ? 'alert' : 'status', text: sourceNote }),
      );
      sourceField.append(
        h('div', { class: 'set-row-control' }, h('div', { class: 'obs-live-url-row' }, input, copy)),
        sourceHintBlock,
      );
      if (url && !sourceError) sourceHintBlock.append(h('p', { class: 'obs-live-url-ok' }, h('i', { 'aria-hidden': 'true' }), h('span', { text: '固定地址已就绪，重启 Zilux2 后仍可继续使用。' })));
    }

    // 背景：透明 / 纯色 / 绿幕。
    const bgSeg = h('div', { class: 'seg set-seg obs-live-background', role: 'group', 'aria-label': '输出背景' },
      segButton('透明', live.background === 'transparent', () => { patchSettings({ liveLyrics: { background: 'transparent' } }); requestInfo(); }),
      segButton('纯色', live.background === 'solid', () => { patchSettings({ liveLyrics: { background: 'solid' } }); requestInfo(); }),
      segButton('绿幕 #00FF00', live.background === 'green', () => { patchSettings({ liveLyrics: { background: 'green' } }); requestInfo(); }),
    );
    const bgControl = h('div', { class: 'obs-live-bg-control' }, bgSeg);
    if (live.background === 'solid') {
      const color = h('input', {
        class: 'obs-live-color-input',
        type: 'color',
        value: live.solidColor,
        'aria-label': '直播歌词纯色背景颜色',
      }) as HTMLInputElement;
      color.addEventListener('change', () => { patchSettings({ liveLyrics: { solidColor: color.value } }); requestInfo(); });
      bgControl.append(h('div', { class: 'obs-live-color-row' },
        h('span', { text: '选择纯色背景' }), color, h('code', { text: live.solidColor.toUpperCase() }),
      ));
    }
    const backgroundField = h('div', { class: 'field set-row is-stacked obs-live-background-row' },
      h('div', { class: 'set-row-main' },
        h('div', { class: 'field-label set-row-label', text: '背景' }),
      ),
      h('div', { class: 'set-row-control' }, bgControl),
      h('div', { class: 'field-hint set-row-hint', text: '透明、纯色、绿幕三选一；画面会随 OBS 浏览器源尺寸自动铺满。透明输出只含歌词舞台与光效；支持色度键的采集工具也可用绿幕，纯色可避免与歌词配色冲突。' }),
    );

    // 效果：直接读写主程序的播放效果与默认文字动画，不维护第二套样式。
    const currentMode = lyricsLumiereMode();
    const modes = availableLumiereModes();
    const activeInfo = modes.find((item) => item.id === currentMode) ?? modes.find((item) => item.id === 'off')!;
    const effectGrid = h('div', { class: 'obs-live-effect-grid', role: 'group', 'aria-label': '歌词播放效果' });
    for (const item of modes) {
      const active = item.id === currentMode;
      const button = h('button', {
        class: `obs-live-effect${active ? ' is-on' : ''}`,
        type: 'button',
        'aria-pressed': String(active),
        title: item.hint,
      }, h('span', { text: item.label }), h('i', { 'aria-hidden': 'true' }));
      button.addEventListener('click', () => { setLyricsLumiereMode(item.id); paint(); });
      effectGrid.append(button);
    }
    const effectField = h('div', { class: 'field set-row is-stacked obs-live-effect-row' },
      h('div', { class: 'set-row-main' },
        h('div', { class: 'field-label set-row-label', text: `播放效果 · ${activeInfo.label}` }),
      ),
      h('div', { class: 'set-row-control' }, effectGrid),
      h('div', { class: 'field-hint set-row-hint', text: `${/[。！？.!?]$/.test(activeInfo.hint) ? activeInfo.hint : `${activeInfo.hint}。`}与主界面「快捷设置 → 歌词 → 播放效果」是同一项设置；切换后主窗口与直播输出同步更新。更细的配色、字体、镜头和动画参数，可到主界面快捷设置里对应的「效果设置」调整。` }),
    );

    let animationField: HTMLElement | null = null;
    if (currentMode === 'off') {
      // 只有“默认”播放效果使用文字动画；开启了画布/像素等效果时，由各自效果接管排字。
      const styleGrid = h('div', { class: 'obs-live-effect-grid obs-live-style-grid', role: 'group', 'aria-label': '默认歌词页文字动画' });
      for (const item of LYRIC_STYLES) {
        const active = item.id === lyricStyle();
        const button = h('button', {
          class: `obs-live-effect obs-live-style${active ? ' is-on' : ''}`,
          type: 'button',
          'aria-pressed': String(active),
          title: item.hint,
        }, h('span', { text: item.label }), h('i', { 'aria-hidden': 'true' }));
        button.addEventListener('click', () => { setLyricStyle(item.id as LyricStyle); paint(); });
        styleGrid.append(button);
      }
      animationField = h('div', { class: 'field set-row is-stacked obs-live-animation' },
        h('div', { class: 'set-row-main' },
          h('div', { class: 'field-label set-row-label', text: '默认歌词页 · 文字动画' }),
        ),
        h('div', { class: 'set-row-control' }, styleGrid),
        h('div', { class: 'field-hint set-row-hint', text: '播放效果为「默认」时生效；选了其他播放效果后，由对应效果负责字形与动画。' }),
      );
    }

    // 接入说明沿用设置页通用的 .set-note 提示块，不再自拟大圆角卡片。
    const help = h('section', { class: 'set-note obs-live-help' },
      h('h3', { class: 'obs-live-help-title', text: '怎么接到 OBS？' }),
      h('ol', null,
        h('li', null, h('b', { text: '开启并复制地址。' }), '打开上方开关，复制生成的本机固定地址。'),
        h('li', null, h('b', { text: '在 OBS 添加浏览器源：' }), '在 OBS 添加「浏览器源」并粘贴地址；画面会自动跟随来源宽高铺满。'),
        h('li', null, h('b', { text: '按需选背景：' }), '采集工具保留透明度时用「透明」；只支持色度键时用「绿幕 #00FF00」并加色度键；也可用纯色。'),
      ),
      h('p', { text: '直接输出主界面正在使用的歌词效果、动画、字体与配色，不带导航栏、播放条和软件外壳。' }),
      h('p', { text: '输出只反映主播放器正在播放的歌词和当前外观；暂停时停在当前句，切歌、切换播放效果、颜色或动画会实时跟上。音频、音量与主界面显示不受影响。' }),
    );

    // app.ts 会把本页的 settings-pane-note 放到根节点最前面；重绘时原样保留它，避免一改开关说明就消失。
    const paneNote = root.querySelector<HTMLElement>(':scope > .settings-pane-note');
    root.replaceChildren(...(paneNote ? [paneNote] : []), masterRow, sourceField, backgroundField, effectField);
    if (animationField) root.append(animationField);
    root.append(help);
  };

  disposers.push(onSettingsChange((next, { previous }) => {
    if (next.liveLyrics !== previous.liveLyrics) paint();
  }));
  disposers.push(onLyricStyle(() => paint()));
  disposers.push((() => {
    const listener = (): void => paint();
    infoListeners.add(listener);
    return () => infoListeners.delete(listener);
  })());

  paint();
  requestInfo();
  return { element: root, dispose: () => { for (const dispose of disposers) dispose(); root.remove(); } };
}
