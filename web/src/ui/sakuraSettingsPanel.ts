/**
 * 「樱川放映局」设置面板。
 *
 * 和「零散」「文闪」那几个效果的设置面板同一套壳子（.sheet + .ts-panel + ts-groups），
 * 曲线用的也是同一块画布画法：横轴是本句演唱进度，纵轴是镜头走的进度，
 * 两个控制点直接用鼠标拖，不留几个写死的档位。
 *
 * 改了就即时生效：草稿通过 setSakuraCamera 写进活设置，正在播的桌面背景也读同一份；
 * 取消则把打开面板时的原始曲线写回去。
 */
import { h, icon, toast } from './dom';
import { audioSpectrum, playbackAnalyser, playbackPulse, playbackTempo } from '../core/audioTap';
import {
  SAKURA_CAMERA_DEFAULTS,
  SAKURA_CAMERA_DUR_MAX,
  SAKURA_CAMERA_DUR_MIN,
  SAKURA_CAMERA_PRESETS,
  SAKURA_LIGHT_DEFAULTS,
  SAKURA_LIGHT_RANGE,
  SAKURA_SHAKE_MAX,
  SakuraStage,
  onSakuraChange,
  sakuraCamera,
  sakuraLight,
  sakuraOption,
  sakuraOptions,
  setSakuraCamera,
  setSakuraLight,
  setSakuraOption,
  type SakuraCamera,
  type SakuraCameraCurve,
  type SakuraLight,
  type SakuraOption,
} from './sakura';

let opened: HTMLElement | null = null;

/** 预览循环的四句：用真实句长，能看出换牌时镜头怎么走。 */
const PREVIEW_LINES = ['沿着小河慢慢走', '夜色落在旧影院', '河岸的风把名字吹散', '森川書房的灯还亮着'];
const PREVIEW_LINE_MS = 2600;

const curveText = (curve: SakuraCameraCurve): string =>
  curve.map(value => value.toFixed(2)).join(', ');

export function openSakuraSettingsSheet(): void {
  if (opened) return;
  const previousFocus = document.activeElement as HTMLElement | null;
  const initial: SakuraCamera = sakuraCamera();
  let draft: SakuraCamera = {
    curve: [...initial.curve],
    dur: initial.dur,
    shakeAmp: initial.shakeAmp,
    shakeRoll: initial.shakeRoll,
  };
  let disposed = false;
  const initialLight: SakuraLight = sakuraLight();
  let lightDraft: SakuraLight = { ...initialLight };

  const apply = (next: SakuraCamera): void => {
    draft = next;
    setSakuraCamera({
      curve: next.curve,
      dur: next.dur,
      shakeAmp: next.shakeAmp,
      shakeRoll: next.shakeRoll,
    });
    paintPresets();
    // 预览里没有歌词页那种每帧循环，改完立刻推一次，肉眼马上能看到晃动与节奏的差别。
    previewStage?.pushSettings();
  };

  /* ── 曲线编辑器 ── */
  const canvas = h('canvas', {
    class: 'zhiye-curve sakura-curve',
    width: '640',
    height: '328',
    style: 'display:block;width:100%;height:auto;touch-action:none;cursor:crosshair',
    'aria-label': '运镜缓动曲线',
  }) as HTMLCanvasElement;
  const readout = h('div', { class: 'ts-curve-hint', text: curveText(draft.curve) });

  const draw = (): void => {
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const style = getComputedStyle(canvas);
    // 主题变量在个别皮肤下取不到（自定义属性会算成无效值），所以底色直接用文字色 + 透明度，
    // 强调色取 --accent，取不到就退回品牌薄荷绿。
    const ink = style.color || 'rgb(40, 48, 58)';
    const accent = (style.getPropertyValue('--accent') || '').trim() || '#3fae9c';
    const inset = 24;
    const w = canvas.width - inset * 2;
    const hgt = canvas.height - inset * 2;
    const px = (x: number): number => inset + x * w;
    const py = (y: number): number => inset + ((1 - y) * hgt);
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    // 八宫格：横竖各 8 格的参考线。
    ctx.save();
    ctx.globalAlpha = 0.13;
    ctx.strokeStyle = ink;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    for (let i = 0; i <= 8; i += 1) {
      const gx = inset + (i * w) / 8;
      const gy = inset + (i * hgt) / 8;
      ctx.moveTo(gx, inset);
      ctx.lineTo(gx, inset + hgt);
      ctx.moveTo(inset, gy);
      ctx.lineTo(inset + w, gy);
    }
    ctx.stroke();
    ctx.restore();

    // 对角参考线：曲线贴着它走 = 匀速。
    ctx.save();
    ctx.globalAlpha = 0.32;
    ctx.strokeStyle = ink;
    ctx.lineWidth = 2;
    ctx.setLineDash([8, 8]);
    ctx.beginPath();
    ctx.moveTo(px(0), py(0));
    ctx.lineTo(px(1), py(1));
    ctx.stroke();
    ctx.restore();

    // 两端刻度：画在绘图区外面，不压住曲线。
    ctx.save();
    ctx.fillStyle = ink;
    ctx.globalAlpha = 0.55;
    ctx.font = '20px system-ui';
    ctx.textBaseline = 'alphabetic';
    ctx.textAlign = 'left';
    ctx.fillText('100%', inset - 2, inset - 8);
    ctx.textBaseline = 'top';
    ctx.fillText('0%', inset - 2, inset + hgt + 7);
    ctx.globalAlpha = 0.4;
    ctx.textAlign = 'right';
    ctx.fillText('时间 →', inset + w, inset + hgt + 7);
    ctx.restore();

    const [x1, y1, x2, y2] = draft.curve;

    // 两条力臂：控制点到两端的那根杆，拖的时候能看清自己抓的是哪一头。
    ctx.save();
    ctx.globalAlpha = 0.55;
    ctx.strokeStyle = ink;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(px(0), py(0));
    ctx.lineTo(px(x1), py(y1));
    ctx.moveTo(px(1), py(1));
    ctx.lineTo(px(x2), py(y2));
    ctx.stroke();
    ctx.restore();

    ctx.save();
    ctx.strokeStyle = accent;
    ctx.fillStyle = accent;
    ctx.lineWidth = 5;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(px(0), py(0));
    ctx.bezierCurveTo(px(x1), py(y1), px(x2), py(y2), px(1), py(1));
    ctx.stroke();

    const dots: Array<[number, number, number, boolean]> = [
      [0, 0, 5, false], [x1, y1, 12, true], [x2, y2, 12, true], [1, 1, 5, false],
    ];
    for (const [x, y, r, handle] of dots) {
      ctx.beginPath();
      ctx.arc(px(x), py(y), r, 0, Math.PI * 2);
      ctx.fill();
      // 可拖的点留一圈白边，和不可拖的两端区分开。
      if (!handle) continue;
      ctx.strokeStyle = 'rgba(255,255,255,.9)';
      ctx.lineWidth = 3;
      ctx.stroke();
    }
    ctx.restore();

    readout.textContent = `${curveText(draft.curve)} · ${draft.dur.toFixed(2)} 秒`;
  };

  /**
   * 抓点：按下时谁近抓谁（不用先选中、也不用正好点中圆点），
   * 之后指针一动就把该点投影到画布坐标 —— 和零散那块手感和算法一致。
   */
  let handle = -1;
  const pick = (event: PointerEvent): number => {
    const box = canvas.getBoundingClientRect();
    const inset = 24;
    const w = canvas.width - inset * 2;
    const hgt = canvas.height - inset * 2;
    const cx = ((event.clientX - box.left) / box.width) * canvas.width;
    const cy = ((event.clientY - box.top) / box.height) * canvas.height;
    const [x1, y1, x2, y2] = draft.curve;
    const points: Array<[number, number]> = [[x1, y1], [x2, y2]];
    let best = 40;
    let chosen = -1;
    points.forEach(([x, y], index) => {
      const distance = Math.hypot(inset + x * w - cx, inset + (1 - y) * hgt - cy);
      if (distance <= best) {
        best = distance;
        chosen = index;
      }
    });
    return chosen;
  };

  const moveHandle = (event: PointerEvent): void => {
    if (handle < 0 || !canvas.hasPointerCapture(event.pointerId)) return;
    const box = canvas.getBoundingClientRect();
    const inset = 24;
    const w = canvas.width - inset * 2;
    const hgt = canvas.height - inset * 2;
    const cx = ((event.clientX - box.left) / box.width) * canvas.width;
    const cy = ((event.clientY - box.top) / box.height) * canvas.height;
    const next: SakuraCameraCurve = [...draft.curve];
    // x 必须留在 0..1（拖出格子外会把进度折回去），y 允许一点过冲。
    next[handle * 2] = Math.max(0, Math.min(1, (cx - inset) / w));
    next[handle * 2 + 1] = Math.max(-0.4, Math.min(1.4, 1 - (cy - inset) / hgt));
    apply({ ...draft, curve: next });
    draw();
  };

  canvas.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    const chosen = pick(event);
    if (chosen < 0) return;
    event.preventDefault();
    handle = chosen;
    canvas.setPointerCapture(event.pointerId);
    moveHandle(event);
  });
  canvas.addEventListener('pointermove', moveHandle);
  const release = (event: PointerEvent): void => {
    handle = -1;
    if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
  };
  canvas.addEventListener('pointerup', release);
  canvas.addEventListener('pointercancel', release);

  /* ── 时长滑杆 ── */
  const durValue = h('span', { class: 'ts-value', text: `${draft.dur.toFixed(2)} s` });
  const durInput = h('input', {
    class: 'ts-range',
    type: 'range',
    min: String(SAKURA_CAMERA_DUR_MIN),
    max: String(SAKURA_CAMERA_DUR_MAX),
    step: '0.05',
    value: String(draft.dur),
    'aria-label': '缓动时长',
    title: '一次换牌 / 换景别走完的时间；越长越慢，越短越跟手',
  }) as HTMLInputElement;
  durInput.oninput = () => {
    const next = Number(durInput.value);
    durValue.textContent = `${next.toFixed(2)} s`;
    apply({ ...draft, dur: next });
    draw();
  };

  /* ── 光影：曝光 / 环境光 / 暖灯 / 冷暖 / 律动强度，以及随音乐律动的总开关 ── */
  const lightRows: Array<{ sync: () => void }> = [];
  const applyLight = (patch: Partial<SakuraLight>): void => {
    lightDraft = { ...lightDraft, ...patch };
    setSakuraLight(patch);
    previewStage?.pushSettings();
  };
  const pct = (value: number): string => Math.round(value * 100) + '%';
  const makeLightRow = (
    key: 'exp' | 'amb' | 'glow' | 'tint' | 'gain',
    label: string,
    hint: string,
  ): HTMLElement => {
    const range = SAKURA_LIGHT_RANGE[key];
    const show = (value: number): string => (key === 'tint' && value > 0 ? '+' : '') + pct(value);
    const value = h('span', { class: 'ts-value', text: show(lightDraft[key]) });
    const input = h('input', {
      class: 'ts-range',
      type: 'range',
      min: String(range.min),
      max: String(range.max),
      step: String(range.step),
      value: String(lightDraft[key]),
      'aria-label': label,
      title: hint,
    }) as HTMLInputElement;
    const sync = (): void => {
      input.value = String(lightDraft[key]);
      value.textContent = show(lightDraft[key]);
    };
    input.oninput = () => {
      const next = Number(input.value);
      value.textContent = show(next);
      applyLight({ [key]: next } as Partial<SakuraLight>);
    };
    lightRows.push({ sync });
    return h('div', { class: 'ts-row' },
      h('div', { class: 'ts-row-head' }, h('span', { class: 'ts-label', text: label }), value),
      input);
  };

  const reactiveValue = h('span', { class: 'ts-value', text: lightDraft.reactive ? '开启' : '关闭' });
  const reactiveButtons = ['开启', '关闭'].map((text, index) => {
    const button = h('button', { class: 'ts-seg-btn', type: 'button', text }) as HTMLButtonElement;
    button.addEventListener('pointerdown', event => event.stopPropagation());
    button.addEventListener('click', () => {
      const reactive = index === 0;
      reactiveValue.textContent = reactive ? '开启' : '关闭';
      applyLight({ reactive });
      paintReactive();
    paintMode();
    });
    return button;
  });
  const paintReactive = (): void => {
    reactiveButtons.forEach((button, index) => {
      const on = (index === 0) === !!lightDraft.reactive;
      button.classList.toggle('is-on', on);
      button.setAttribute('aria-pressed', String(on));
    });
    reactiveValue.textContent = lightDraft.reactive ? '开启' : '关闭';
  };
  paintReactive();
  const reactiveRow = h('div', { class: 'ts-row' },
    h('div', { class: 'ts-row-head' }, h('span', { class: 'ts-label', text: '随音乐律动' }), reactiveValue),
    h('div', { class: 'ts-seg' }, ...reactiveButtons));

  /* 律动方式：跟低频能量，还是跟估计出来的 BPM 节拍 */
  const modeValue = h('span', { class: 'ts-value', text: lightDraft.mode === 'bpm' ? 'BPM 节拍' : '音频律动' });
  const modeButtons = ['音频律动', 'BPM 节拍'].map((text, index) => {
    const button = h('button', { class: 'ts-seg-btn', type: 'button', text }) as HTMLButtonElement;
    button.addEventListener('pointerdown', event => event.stopPropagation());
    button.addEventListener('click', () => {
      applyLight({ mode: index === 1 ? 'bpm' : 'audio' });
      paintMode();
    });
    return button;
  });
  const paintMode = (): void => {
    modeButtons.forEach((button, index) => {
      const on = (index === 1 ? 'bpm' : 'audio') === lightDraft.mode;
      button.classList.toggle('is-on', on);
      button.setAttribute('aria-pressed', String(on));
    });
    modeValue.textContent = lightDraft.mode === 'bpm' ? 'BPM 节拍' : '音频律动';
  };
  paintMode();
  const modeRow = h('div', { class: 'ts-row' },
    h('div', { class: 'ts-row-head' }, h('span', { class: 'ts-label', text: '律动方式' }), modeValue),
    h('div', { class: 'ts-seg' }, ...modeButtons));

  /* ── 手持微晃：整体幅度 + Roll 轴幅度 ── */
  const shakeRows: Array<{ row: HTMLElement; sync: () => void }> = [];
  const makeShakeRow = (
    key: 'shakeAmp' | 'shakeRoll',
    label: string,
    hint: string,
  ): HTMLElement => {
    const value = h('span', { class: 'ts-value', text: `${Math.round(draft[key] * 100)}%` });
    const input = h('input', {
      class: 'ts-range',
      type: 'range',
      min: '0',
      max: String(SAKURA_SHAKE_MAX),
      step: '0.05',
      value: String(draft[key]),
      'aria-label': label,
      title: hint,
    }) as HTMLInputElement;
    const sync = (): void => {
      input.value = String(draft[key]);
      value.textContent = `${Math.round(draft[key] * 100)}%`;
    };
    input.oninput = () => {
      const next = Number(input.value);
      value.textContent = `${Math.round(next * 100)}%`;
      apply({ ...draft, [key]: next });
    };
    const row = h('div', { class: 'ts-row' },
      h('div', { class: 'ts-row-head' }, h('span', { class: 'ts-label', text: label }), value),
      input);
    shakeRows.push({ row, sync });
    return row;
  };

  /* ── 预设 ── */
  const presetRow = h('div', { class: 'ts-seg shijian-presets' });
  const presetButtons: HTMLButtonElement[] = [];
  const paintPresets = (): void => {
    // 只比控制点：时长是独立的一根滑杆，调时长不该让预设高亮全灭。
    const key = draft.curve.map(v => v.toFixed(2)).join(',');
    presetButtons.forEach((button) => {
      const preset = SAKURA_CAMERA_PRESETS.find(item => item.id === button.dataset.preset);
      if (!preset) return;
      const own = preset.curve.map(v => v.toFixed(2)).join(',');
      button.classList.toggle('is-on', own === key);
    });
  };
  for (const preset of SAKURA_CAMERA_PRESETS) {
    const button = h('button', {
      class: 'ts-seg-btn',
      type: 'button',
      text: preset.label,
      title: preset.hint,
      'data-preset': preset.id,
      style: 'flex:1 1 0;min-width:0',
    }) as HTMLButtonElement;
    button.onclick = () => {
      apply({ ...draft, curve: [...preset.curve], dur: preset.dur });
      durInput.value = String(preset.dur);
      durValue.textContent = `${preset.dur.toFixed(2)} s`;
      draw();
    };
    presetButtons.push(button);
    presetRow.append(button);
  }

  /* ── 实时预览：真的跑一个樱川舞台，四句歌词循环，拖曲线立刻能看见镜头怎么走 ── */
  const previewRoot = h('div', { class: 'ts-preview-stage sakura-preview-stage' });
  const previewStage = new SakuraStage();
  previewRoot.append(previewStage.root);
  let previewIndex = 0;
  let previewTimer = 0;
  let previewPulse = 0;
  const previewCol = h('div', { class: 'ts-preview-col shijian-preview-col' },
    h('div', { class: 'ts-preview-head' },
      h('div', { class: 'ts-preview-label', text: '实时预览' }),
      h('div', { class: 'shijian-preview-tag', text: '四句循环' })),
    previewRoot,
    presetRow,
    h('div', { class: 'ts-preview-hint', text: '这里用的是当前版位、景别与时光；改曲线或时长会立刻作用在预览上，也会同步到正在播的歌词。' }));

  const groupsHost = h('div', { class: 'ts-groups' });

  /* ── 版位 / 景别 / 时光 / 帧率 / 微晃开关：和快捷面板一样的分段行，搬进面板里 ── */
  const optionPaints: Array<() => void> = [];
  const optionRow = (key: SakuraOption): HTMLElement => {
    const [title, ...choices] = sakuraOptions[key];
    const buttons = choices.map((text, index) => {
      const button = h('button', { class: 'quick-seg-btn', type: 'button', text }) as HTMLButtonElement;
      button.addEventListener('pointerdown', event => event.stopPropagation());
      button.addEventListener('click', () => {
        setSakuraOption(key, index);
        paint();
        // 版位 / 景别 / 时光改了，预览这一句立刻按新取景重演，不用等下一句。
        previewStage.update(PREVIEW_LINES[previewIndex]);
      });
      return button;
    });
    const thumb = h('div', { class: 'quick-seg-thumb' });
    const paint = (): void => {
      const value = sakuraOption(key);
      buttons.forEach((button, i) => {
        const selected = value === i;
        button.classList.toggle('is-on', selected);
        button.setAttribute('aria-pressed', String(selected));
      });
      const active = buttons[value] ?? buttons[0];
      if (!active) return;
      thumb.style.width = `${active.offsetWidth}px`;
      thumb.style.transform = `translateX(${active.offsetLeft}px)`;
    };
    paint();
    optionPaints.push(paint);
    return h('div', { class: 'ts-row' },
      h('div', { class: 'ts-row-head' }, h('span', { class: 'ts-label', text: title })),
      h('div', { class: 'quick-seg-slider quick-sakura' }, thumb, ...buttons));
  };
  const curveCard = h('div', { class: 'ts-curve-card' },
    h('div', { class: 'ts-curve-title', text: '运镜缓动曲线' }),
    canvas,
    h('div', { class: 'ts-curve-hint', text: '横轴是本句演唱进度，纵轴是镜头走的进度。两端越平，起手和停下就越轻；拖两个控制点即时生效。' }),
    readout);
  const durRow = h('div', { class: 'ts-row' },
    h('div', { class: 'ts-row-head' }, h('span', { class: 'ts-label', text: '缓动时长' }), durValue),
    durInput,
    h('div', { class: 'shijian-row-hint', text: '一次换牌 / 换景别走完的时间。换牌子前的提前移镜会按这个时长稍短一点走完。' }));
  const shakeGroup = h('div', { class: 'ts-group' },
    h('div', { class: 'ts-group-title', text: '手持微晃' }),
    optionRow('shake'),
    makeShakeRow('shakeAmp', '晃动幅度', '整台相机的呼吸感；0% 就是完全定住不动'),
    makeShakeRow('shakeRoll', 'Roll 轴幅度', '绕视线方向轻转的幅度；0% 只保留位移晃动，不摇镜头'),
    h('div', { class: 'shijian-group-hint', text: '位移晃、俯仰与 Roll 都按同一组慢速正弦走；总开关、幅度和 Roll 都在这里调。' }));
  groupsHost.append(
    h('div', { class: 'ts-group' },
      h('div', { class: 'ts-group-title', text: '场景' }),
      optionRow('board'),
      optionRow('view'),
      optionRow('hour'),
      h('div', { class: 'shijian-group-hint', text: '版位决定歌词上哪块牌子，景别决定镜头拉开多远，时光换光照。桌面背景只负责播放，不接管鼠标。' })),
    h('div', { class: 'ts-group' },
      h('div', { class: 'ts-group-title', text: '光影' }),
      makeLightRow('exp', '曝光', '整体亮度；夜里抬高能把街景细节拉出来'),
      makeLightRow('amb', '环境光', '天光与街灯的底噪；这一项不跟着律动起伏'),
      makeLightRow('glow', '暖灯', '窗格与街灯灯笼的光晕强度；律动开启时从 0 跟着鼓点亮起'),
      makeLightRow('tint', '色彩冷暖', '负值是冷调偏青，正值偏暖黄'),
      reactiveRow,
      modeRow,
      makeLightRow('gain', '律动强度', '律动只推暖灯、色彩冷暖与曝光三项，这里是它们的幅度'),
      h('div', { class: 'shijian-group-hint', text: '低频能量按低音与次低音合成，律动只推暖灯（窗格与灯笼光晕）、色彩冷暖与曝光三项；桌面背景窗没有音频引擎时用主窗口转发的频谱。' })),
    h('div', { class: 'ts-group' },
      h('div', { class: 'ts-group-title', text: '运镜' }),
      curveCard,
      durRow,
      h('div', { class: 'shijian-group-hint', text: '曲线决定「怎么走」：上凸是起手快、收得慢，下凹是起手轻、后面快；时长决定「走多久」。' })),
    shakeGroup,
    h('div', { class: 'ts-group' },
      h('div', { class: 'ts-group-title', text: '性能' }),
      optionRow('fps'),
      h('div', { class: 'shijian-group-hint', text: '60 / 120 帧是硬上限，适合省电或压住风扇；跟随屏幕按显示器刷新率跑。' })));

  /* ── 壳子 ── */
  const root = h('div', { class: 'sheet text-sheet shijian-sheet', id: 'sakura-settings' });
  let stopWatch: (() => void) | null = null;
  const close = (): void => {
    if (disposed) return;
    disposed = true;
    document.removeEventListener('keydown', key, true);
    window.clearInterval(previewTimer);
    previewTimer = 0;
    if (previewPulse) window.cancelAnimationFrame(previewPulse);
    previewPulse = 0;
    previewStage.dispose();
    stopWatch?.();
    stopWatch = null;
    root.remove();
    opened = null;
    previousFocus?.focus();
  };
  const key = (e: KeyboardEvent): void => {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    restore();
    close();
  };
  const restore = (): void => {
    setSakuraCamera({
      curve: initial.curve,
      dur: initial.dur,
      shakeAmp: initial.shakeAmp,
      shakeRoll: initial.shakeRoll,
    });
    lightDraft = { ...initialLight };
    setSakuraLight({ ...initialLight });
    lightRows.forEach(row => row.sync());
    paintReactive();
    paintMode();
  };
  const reset = h('button', { class: 'ts-btn is-quiet', text: '恢复默认' });
  reset.onclick = () => {
    apply({
      curve: [...SAKURA_CAMERA_DEFAULTS.curve],
      dur: SAKURA_CAMERA_DEFAULTS.dur,
      shakeAmp: SAKURA_CAMERA_DEFAULTS.shakeAmp,
      shakeRoll: SAKURA_CAMERA_DEFAULTS.shakeRoll,
    });
    shakeRows.forEach(row => row.sync());
    applyLight({ ...SAKURA_LIGHT_DEFAULTS });
    lightRows.forEach(row => row.sync());
    paintReactive();
    paintMode();
    durInput.value = String(SAKURA_CAMERA_DEFAULTS.dur);
    durValue.textContent = `${SAKURA_CAMERA_DEFAULTS.dur.toFixed(2)} s`;
    draw();
  };
  const cancel = h('button', { class: 'ts-btn', text: '取消' });
  cancel.onclick = () => { restore(); close(); };
  const save = h('button', { class: 'ts-btn is-primary', text: '保存' });
  save.onclick = () => { toast('樱川放映局运镜设置已保存'); close(); };
  const exit = h('button', { class: 'icon-btn', title: '关闭' }, icon('close', 16));
  exit.onclick = () => { restore(); close(); };

  root.append(
    h('div', { class: 'ts-panel', role: 'dialog', 'aria-modal': 'true', 'aria-label': '樱川放映局设置' },
      h('div', { class: 'sheet-head lp-head ts-head' },
        h('div', { class: 'lp-head-text' },
          h('div', { class: 'sheet-title', text: '樱川放映局' }),
          h('div', { class: 'lp-head-song', text: '播放效果 · 歌词上墙与镜头运镜' })),
        exit),
      h('div', { class: 'ts-body' }, previewCol, h('div', { class: 'ts-left' }, groupsHost)),
      h('div', { class: 'ts-foot' },
        h('div', { class: 'ts-foot-status', text: '改动即时生效；取消会回到打开面板时的曲线' }),
        h('div', { class: 'ts-foot-actions' }, reset, cancel, save))),
  );
  root.onpointerdown = (e) => { if (e.target === root) { restore(); close(); } };

  // 别的窗口（桌面背景）改了曲线 / 版位时把面板同步过来，不然两处显示不一致。
  stopWatch = onSakuraChange(() => {
    if (disposed) return;
    optionPaints.forEach(paint => paint());
    lightDraft = sakuraLight();
    lightRows.forEach(row => row.sync());
    paintReactive();
    paintMode();
    const live = sakuraCamera();
    const same = live.curve.join(',') === draft.curve.join(',')
      && live.dur === draft.dur
      && live.shakeAmp === draft.shakeAmp
      && live.shakeRoll === draft.shakeRoll;
    if (same) return;
    draft = live;
    durInput.value = String(live.dur);
    durValue.textContent = `${live.dur.toFixed(2)} s`;
    shakeRows.forEach(row => row.sync());
    draw();
    paintPresets();
  });

  draw();
  paintPresets();
  document.body.append(root);
  opened = root;
  // 分段行的滑块要等面板量到真实宽度才能定位。
  window.requestAnimationFrame(() => optionPaints.forEach(paint => paint()));
  // 画布要等面板排版完才有尺寸，先挂上再起舞台：首帧等 three 初始化完才出来。
  previewStage.activate();
  previewStage.update(PREVIEW_LINES[previewIndex]);
  previewTimer = window.setInterval(() => {
    previewIndex = (previewIndex + 1) % PREVIEW_LINES.length;
    previewStage.update(PREVIEW_LINES[previewIndex]);
  }, PREVIEW_LINE_MS);
  // 律动预览：面板自己跑一条 rAF，把当前低频能量推给预览场景，关面板就停。
  const pulseStep = (): void => {
    if (disposed) return;
    let level = 0;
    if (lightDraft.reactive) {
      if (lightDraft.mode === 'bpm') {
        const tempo = playbackTempo();
        level = tempo ? tempo.beat : 0;
        // 没在放歌时用 125 BPM 的演示节拍，方便一边调一边看闪烁。
        if (level < 0.02) {
          const phase = (performance.now() % 480) / 480;
          level = Math.max(0, 1 - phase * 3.2) * 0.9;
        }
      } else {
        const pulse = playbackPulse();
        if (pulse) {
          level = pulse.level;
        } else {
          let spectrum = audioSpectrum();
          if (!spectrum && playbackAnalyser()) spectrum = audioSpectrum();
          if (spectrum) level = spectrum.bands[0] * 0.72 + spectrum.bands[1] * 0.28;
        }
        // 没在放歌时给预览一段演示节拍：否则暖灯按「从 0 起跳」的规则会一直是黑的，
        // 调滑杆时看不到律动效果。只作用于预览场景，不影响正在播放的歌词。
        if (level < 0.04) {
          const beat = (performance.now() / 1000) % 1.1;
          level = beat < 0.16 ? 0.95 - beat * 3 : 0.06;
        }
      }
    }
    previewStage.pulse(level);
    previewPulse = window.requestAnimationFrame(pulseStep);
  };
  previewPulse = window.requestAnimationFrame(pulseStep);
  document.addEventListener('keydown', key, true);
  exit.focus();
}
