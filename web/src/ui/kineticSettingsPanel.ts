import { designs, entries, exits, idles, lettering } from './kineticDesigns';
import { cameraRoutes, type CameraRoute } from './kineticRoutes';
import { routeControlSpecs, routePanels, type RouteUnit } from './kineticRouteSettings';
import { h } from './dom';
import { openWorldSheet, type Controls } from './worldSettingsPanel';
import {
  cutHandle,
  handleStrength,
  kineticDefaults,
  kineticKey,
  kineticRanges,
  kineticSettings,
  kineticNumber,
  type KineticControl,
  type KineticMenu,
  type KineticSettings,
} from './kineticSettings';
import type { LumiereSongInput } from './lyricStage';

function sample(): LumiereSongInput {
  const lines = [
    '向左转半圈',
    '跟着光的方向',
    '在圆心相遇',
    '把这一秒拉长',
    '零点开始倒数',
    '出发',
    '跳过每一道缝隙',
    '下一帧再见',
  ];
  const spans = [3300, 2850, 3100, 2950, 2300, 1350, 3200, 3200];
  let time = 0;
  return {
    trackKey: 'kinetic-preview',
    title: '跃格',
    artist: 'Zilux2',
    album: '',
    lyricOffsetMs: 0,
    durationMs: spans.reduce((a, b) => a + b, 0),
    lines: lines.map((text, i) => {
      const timeMs = time,
        durationMs = spans[i];
      time += durationMs;
      const step = (durationMs * 0.79) / text.length;
      return {
        text,
        timeMs,
        durationMs,
        translation: '',
        words: Array.from(text, (ch, j) => ({
          text: ch,
          startMs: timeMs + j * step,
          endMs: timeMs + (j + 1) * step,
        })),
      };
    }),
  };
}

export function cameraCurve(ui: Controls, box: HTMLElement, draft: Pick<KineticSettings, 'focus' | 'brakeFocus'>) {
  const presets = [12.5, 100, 250];
  ui.choices(box, '换镜曲线预设', ['柔和', '慢快慢', '快速拉镜'], [0, 1, 2],
    () => draft.focus === draft.brakeFocus ? presets.indexOf(draft.focus) : -1,
    (id) => { draft.focus = draft.brakeFocus = presets[id]; },
  );

  const graph = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  graph.setAttribute('viewBox', '0 0 360 136');
  graph.setAttribute('role', 'img');
  graph.setAttribute('aria-label', '横轴为换镜时间，纵轴为镜头移动进度');
  graph.style.cssText = 'display:block;width:100%;height:auto;touch-action:none;user-select:none';
  graph.innerHTML = `
    <g fill="none" stroke="currentColor" opacity=".14">
      <path d="M16 16H344V120H16Z M98 16V120 M180 16V120 M262 16V120 M16 42H344 M16 68H344 M16 94H344"/>
      <path d="M16 120L344 16" stroke-dasharray="4 4"/>
    </g>
    <path class="handles" fill="none" stroke="currentColor" opacity=".55" stroke-width="1.6"/>
    <g fill="var(--accent)">
      <path class="curve" stroke="var(--accent)" fill="none" stroke-width="3.4" stroke-linecap="round"/>
      <circle cx="16" cy="120" r="3.5"/><circle cx="344" cy="16" r="3.5"/>
      <circle class="start" cy="120" r="7" style="cursor:ew-resize"/>
      <circle class="end" cy="16" r="7" style="cursor:ew-resize"/>
    </g>`;
  const handles = graph.querySelector('.handles')!, curve = graph.querySelector('.curve')!;
  const start = graph.querySelector('.start')!, end = graph.querySelector('.end')!;
  const readout = h('div', { class: 'ts-bcurve-readout', style: 'text-align:center' });
  ui.bindings.push(() => {
    const x1 = cutHandle(draft.focus), x2 = 1 - cutHandle(draft.brakeFocus);
    const a = 16 + 328 * x1, b = 16 + 328 * x2;
    handles.setAttribute('d', 'M16 120H' + a + ' M344 16H' + b);
    curve.setAttribute('d', 'M16 120C' + a + ' 120 ' + b + ' 16 344 16');
    start.setAttribute('cx', String(a));
    end.setAttribute('cx', String(b));
    const value = 'cubic-bezier(' + x1.toFixed(3) + ', 0, ' + x2.toFixed(3) + ', 1)';
    if (readout.textContent !== value) readout.textContent = value;
  });
  let handle: 'focus' | 'brakeFocus' = 'focus';
  function drag(e: PointerEvent) {
    if (!graph.hasPointerCapture(e.pointerId)) return;
    const rect = graph.getBoundingClientRect();
    const x = ((e.clientX - rect.left) * 360 / rect.width - 16) / 328;
    draft[handle] = handleStrength(handle === 'focus' ? x : 1 - x);
    ui.refresh();
  }
  graph.onpointerdown = (e) => {
    if (!e.isPrimary || e.button !== 0) return;
    const rect = graph.getBoundingClientRect();
    handle = e.clientY - rect.top > rect.height / 2 ? 'focus' : 'brakeFocus';
    graph.setPointerCapture(e.pointerId);
    drag(e);
  };
  graph.onpointermove = drag;
  box.append(h('div', { class: 'ts-curve-card' }, graph, readout,
    h('div', { class: 'ts-hint', text: '下方圆点往右拖，起步更慢。上方圆点往左拖，收尾更缓。' })));
}

function lensLabel(value: number) {
  return value === 0 ? '平面' : (value > 0 ? '凹入 ' : '凸出 ') + Math.abs(value).toFixed(2);
}

export function openKineticSettings() {
  const draft = kineticSettings();
  openWorldSheet(
    { id: 'kinetic', draft, sample: sample() },
    '跃格',
    () => Object.assign(draft, kineticDefaults),
    () => {
      try {
        localStorage.setItem(kineticKey, JSON.stringify(draft));
      } catch {
        return false;
      }
      window.dispatchEvent(new CustomEvent(kineticKey));
      return true;
    },
    (ui) => {
      function choose(title: string, key: KineticMenu, names: string[]) {
        const box = ui.group(title);
        ui.choices(
          box,
          title,
          names,
          names.map((_, i) => i),
          () => draft[key],
          (v) => (draft[key] = v),
        );
        return box;
      }
      const layout = ui.group('几何排版');
      const ids = designs.map((_, i) => i + 1);
      // The series is its own preference, not a reserved numeric layout slot.
      const seriesId = designs.length + 1;
      ui.choices(layout, '几何排版', ['按句排版', ...designs.map((d) => d.name), '海报轮换'],
        [0, seriesId, ...ids.slice(30), ...ids.slice(22, 30), ...ids.slice(0, 22)],
        () => !draft.layout && draft.posterSeries ? seriesId : draft.layout,
        (id) => {
          draft.posterSeries = Number(id === seriesId);
          draft.layout = id === seriesId ? 0 : id;
        });
      layout.append(h('div', { class: 'ts-hint', text: '按句排版会根据句长搭配棱角版式。字阶标本、节拍字谱、切片字带、轴测字梁、回字回廊、模数切格、挤出活字、齐边字墙分别改变字号层级、阅读路径、字形结构与网格组织，已加入按句排版与海报轮换，也可在列表单独固定。' }));
      choose('配色', 'palette', [
        '自动换色',
        '莓红',
        '薄荷',
        '金橙',
        '紫罗兰',
        '奶油',
        '汽水蓝',
        '蜜桃',
        '青柠',
        '跟随封面',
      ]);
      const routes = ui.group('运动路线');
      ui.choices(routes, '运动路线', cameraRoutes.map((r) => r[1]), cameraRoutes.map((_, i) => i),
        () => draft.route, (i) => { draft.route = i; draft.routeMix = 0; });
      const routeHint = h('div', { class: 'ts-hint' });
      routes.append(routeHint);
      ui.bindings.push(() => {
        const hint = cameraRoutes[draft.route][2];
        if (routeHint.textContent !== hint) routeHint.textContent = hint;
      });
      const mixChoices = cameraRoutes.slice(1).map(([key, label, hint], index) => ({
        key, label, hint, bit: 1 << index,
      }));
      const defaultMixMask = mixChoices
        .filter((item) => ['up', 'down', 'left', 'right'].includes(item.key))
        .reduce((mask, item) => mask | item.bit, 0);
      const mixValue = h('span', { class: 'ts-value' });
      const mixHead = h(
        'div',
        { class: 'ts-row-head' },
        h('span', { class: 'ts-label', text: '多选运镜' }),
        mixValue,
      );
      const mixToggle = h('div', { class: 'ts-seg world-choices is-pair', role: 'group', 'aria-label': '多选运镜' });
      for (const [value, label] of [[0, '关闭'], [1, '开启']] as const) {
        const btn = h('button', { type: 'button', class: 'ts-seg-btn', text: label });
        ui.bindings.push(() => {
          const on = draft.routeMix === value;
          btn.classList.toggle('is-on', on);
          btn.setAttribute('aria-pressed', String(on));
        });
        btn.onclick = () => {
          draft.routeMix = value;
          if (value && !draft.routeMixMask) draft.routeMixMask = defaultMixMask;
          ui.refresh();
        };
        mixToggle.append(btn);
      }
      const mixHint = h('div', { class: 'ts-hint' });
      const mixPool = h('div', { class: 'ts-seg world-choices is-wrap', role: 'group', 'aria-label': '多选运镜组合' });
      for (const item of mixChoices) {
        const btn = h('button', { type: 'button', class: 'ts-seg-btn', text: item.label, title: item.hint });
        ui.bindings.push(() => {
          const on = (Math.floor(draft.routeMixMask) & item.bit) !== 0;
          btn.classList.toggle('is-on', on);
          btn.setAttribute('aria-pressed', String(on));
        });
        btn.onclick = () => {
          draft.routeMixMask = ((Math.floor(draft.routeMixMask) | 0) ^ item.bit) >>> 0;
          ui.refresh();
        };
        mixPool.append(btn);
      }
      ui.bindings.push(() => {
        const count = mixChoices.reduce(
          (total, item) => total + ((Math.floor(draft.routeMixMask) & item.bit) ? 1 : 0),
          0,
        );
        const status = draft.routeMix ? `已选 ${count} 条` : '关闭';
        if (mixValue.textContent !== status) mixValue.textContent = status;
        const hint = draft.routeMix
          ? (count
            ? '换镜会从下方勾选的运镜中按镜头、排版和最近使用情况自由组合。'
            : '尚未勾选运镜，当前沿用上方的单条路线。')
          : '开启后可在下方自由勾选想组合的运镜，默认预选上、下、左、右。';
        if (mixHint.textContent !== hint) mixHint.textContent = hint;
      });
      routes.append(mixHead, mixToggle, mixHint, mixPool);
      choose('入场动画', 'entry', entries);
      const exitBox = choose('退场动画', 'exit', exits);
      const idleBox = choose('空档创意', 'idle', idles);
      const idleHint = h('div', { class: 'ts-hint' });
      idleBox.append(idleHint);
      const idleHints = [
        '根据版式轮换四种跟读装饰。',
        '进度标记沿字面移动，唱过的位置留下几何节点。',
        '每唱到一个字，就在字旁弹出一枚小印章。',
        '当前唱到的字轻轻弹动，棱角排版用直角角标标出位置。',
        '每唱到一个字，词牌就点亮一格。',
        '关闭跟读装饰，保留入场和退场动画。',
      ];
      ui.bindings.push(() => {
        const text = idleHints[draft.idle] ?? idleHints[0];
        if (idleHint.textContent !== text) idleHint.textContent = text;
      });
      choose('逐字动作', 'lettering', lettering);
      choose('文字印刷', 'finish', ['跟随排版', '套色描边', '实色粗体', '叠层厚影', '空心填色']);
      function slider(
        box: HTMLElement,
        key: KineticControl,
        label: string,
        hint?: string,
        unitOverride?: RouteUnit | '帧' | '字' | '词',
        format?: (value: number) => string,
        step?: number,
      ) {
        const [min, max] = kineticRanges[key];
        const unit: RouteUnit | '帧' | '字' | '词' = unitOverride ?? (key === 'stagger' ? '帧' : key === 'bounceEvery' ? '字' : '%');
        const shown = h('span', { class: 'ts-value' });
        const range = h('input', { type: 'range', step: step === undefined ? 'any' : String(step), class: 'ts-range', 'aria-label': label });
        range.dataset.fxDefault = String(kineticDefaults[key]);
        if (step === undefined) range.dataset.fxExpand = min < 0 ? 'signed' : min === 0 ? 'nonnegative' : 'positive';
        if (!format) range.dataset.fxUnit = unit === '%' ? '%' : ' ' + unit;
        const sync = () => {
          const v = kineticNumber(key, draft[key]);
          if (draft[key] !== v) draft[key] = v;
          range.min = String(Math.min(min, Math.floor(v)));
          range.max = String(Math.max(max, Math.ceil(v)));
          range.value = String(v);
          const number = Number.isInteger(v) ? String(v) : String(Number(v.toFixed(2)));
          const text = format ? format(v) : number + (unit === '%' ? '%' : ' ' + unit);
          if (shown.textContent !== text) shown.textContent = text;
          range.setAttribute('aria-valuetext', text);
        };
        ui.bindings.push(sync);
        range.oninput = () => {
          draft[key] = kineticNumber(key, range.valueAsNumber);
          if (key === 'focus' || key === 'brakeFocus') return ui.refresh();
          sync();
          ui.update();
        };
        box.append(
          h(
            'div',
            { class: 'ts-row' },
            h('div', { class: 'ts-row-head' }, h('span', { class: 'ts-label', text: label }), shown),
            range,
            hint ? h('div', { class: 'ts-hint', text: hint }) : null,
          ),
        );
      }
      {
        slider(exitBox, 'exitTime', '退场时长', '调高后更早开始退场，短句会自动缩短。0 为关闭。');
        slider(exitBox, 'exitTravel', '退场幅度', '控制文字和图形离开时的位移、折叠和缩放。');
        slider(exitBox, 'exitStagger', '退场错位', '让角标、底图和字组先后退出。0 为同步退场。');
      }
      {
        const box = ui.group('文字排版');
        slider(box, 'size', '文字大小');
        slider(box, 'spacing', '字间距');
        slider(box, 'leading', '行间距');
        slider(box, 'slant', '倾斜');
        slider(box, 'outline', '描边厚度');
        slider(box, 'offset', '套色偏移');
      }
      {
        const box = ui.group('自动拆词');
        ui.choices(box, '拆词方式', ['逐字排版', '自动拆词'], [0, 1],
          () => draft.wordSplit, (id) => { draft.wordSplit = id; });
        box.append(h('div', {
          class: 'ts-hint',
          text: '开启后，每句歌词会按当前句的语言自动分词，再按「每镜词数」合并成若干个词镜头。每个词镜头分别拥有自己的排版、配色、背景、入场、退场、弹性和运镜。关闭后每句恢复为一个镜头。',
        }));
        slider(box, 'wordGroup', '每镜词数', '每个镜头大约合并几个词。数值越大，切镜越少、每镜内容越完整；1 为一个词一个镜头。', '词');
        slider(box, 'wordChunk', '长词上限', '主要作用于中文超长词：超过字数的词会先拆成更小的词块，再参与镜头分组。韩语、日语、英语等按整词保留。', '字');
      }
      {
        const box = ui.group('几何细节');
        slider(box, 'density', '图案密度', '点击数字可输入小数，也可以超出拖动范围。');
        slider(box, 'pattern', '图形尺寸');
        slider(box, 'scatter', '边角装饰');
        slider(box, 'halftone', '网点');
        slider(box, 'echo', '文字叠印');
      }
      {
        const box = ui.group('图形入场');
        slider(box, 'flow', '入场幅度', '控制图形的旋转、缩放与滑动幅度。0 为不动，负值反向。');
        slider(box, 'rush', '冲入速度', '提高起步后的速度峰值，保留末段的缓停。文字和图形一起调整。');
        slider(box, 'settle', '缓停时长', '每句只做一次入场。短句会自动缩短动作，0 为直接落位。');
        slider(box, 'braking', '减速程度', '数值越大，越早减速，最后一段滑行越慢。');
        slider(box, 'layerStagger', '分层错位', '依次错开色块、网点、纹样和边角装饰，0 为同时入场。');
        slider(box, 'sequence', '细节错位', '控制同一排色块、刻度和线条展开的先后间隔。0 为一起展开。');
      }
      {
        const box = ui.group('字形软弹');
        slider(box, 'travel', '文字移动距离', '控制字块和单字从多远的位置进入，负值反向。');
        slider(box, 'typeTime', '逐字动作时长', '单独调节每个字的入场时间，0 为直接显现。');
        slider(box, 'spring', '回弹力度');
        slider(box, 'softness', '柔软度', '数值越大，字形入场时舒展和回落越慢。');
        slider(box, 'damping', '衰减');
        slider(box, 'squash', '挤压拉伸');
        slider(box, 'landing', '落位过冲', '歌词移到目标位置后越过一点再缓慢回正。0 为准确停住，数值越大过冲越明显；非重点字按这个比例回弹，重点字使用完整弹性。');
        slider(box, 'bounceEvery', '回弹间隔', '每隔几个字（拆词后按词块）出现一次弹性回弹。0 只保留入场位移，1 为每个单元都回弹，数值越大回弹越稀疏。');
        slider(box, 'bob', '跳动高度');
        slider(box, 'wave', '入场起伏', '相邻字进场时依次起伏，落位后保持静止。');
        slider(box, 'spread', '随机入场跨度', '改变出场间隔，有逐字时间时会在唱到前入场。');
      }
      {
        const box = ui.group('换镜贝塞尔曲线');
        cameraCurve(ui, box, draft);
        slider(box, 'focus', '起步缓入强度');
        slider(box, 'brakeFocus', '收尾缓出强度');
        slider(box, 'cutSpan', '换镜时长', '短句会自动缩短换镜时间。0 为直接切换。');
      }
      {
        const box = ui.group('全句运镜');
        slider(box, 'lineDistance', '句间距离', '控制相邻两句整组文字和图形的中心间距。总幅度为 100% 时，横移 100% 为一屏宽，纵移 100% 为一屏高。');
        slider(box, 'motion', '运镜总幅度', '镜头覆盖整句。填 0 可固定机位。');
        slider(box, 'spin', '旋转');
        slider(box, 'stagger', '关键帧错位', '按每秒 60 帧错开推拉、横移和旋转。输入负数反转先后。');
        slider(box, 'zoom', '纵深推拉');
        slider(box, 'sweep', '句内横纵移动', '只调整镜头在一句内的移动幅度，负值反向。');
        slider(box, 'follow', '首词聚焦', '开头靠近首个词组，随着文字入场逐渐拉开。');
        slider(box, 'track', '文字跟随', '镜头随唱词平移并轻微推近。0 不跟随，负值反向。');
        slider(box, 'trackSmooth', '跟随平滑度', '调高可把密集的字连成一次滑动，调低更贴近每个字的起唱时间。');
        slider(box, 'parallax', '图层视差');
        slider(box, 'overlap', '前后句交叠', '数值越大，下一句的首词和图形越早接入。');
        slider(box, 'pace', '句内跟读速度', '镜头从第一个词组移向末尾。0 停止跟读，负值反向。');
      }
      {
        const box = ui.group('路线专属参数');
        const autoHint = h('div', {
          class: 'ts-hint',
          text: '自动搭配会按排版逐句轮换全部路线。选中上方任意一种路线后，这里会显示它的专属参数；点击数值可直接输入，支持超出拖动范围或输入负数。',
        });
        box.append(autoHint);
        const panels = new Map<number, HTMLElement>();
        for (let i = 1; i < cameraRoutes.length; i++) {
          const route = cameraRoutes[i][0] as CameraRoute;
          const panel = h('div', { class: 'ts-route-panel' });
          panel.append(h('div', { class: 'ts-hint', text: cameraRoutes[i][1] + ' · ' + cameraRoutes[i][2] }));
          for (const control of routePanels[route]) {
            const spec = routeControlSpecs[control];
            slider(panel, control, spec.label, spec.hint, spec.unit);
          }
          box.append(panel);
          panels.set(i, panel);
        }
        ui.bindings.push(() => {
          autoHint.style.display = draft.route === 0 ? '' : 'none';
          for (const [index, panel] of panels) panel.style.display = draft.route === index ? '' : 'none';
        });
      }
      {
        const box = ui.group('印刷与画质');
        slider(box, 'lensDistortion', '镜头畸变', '向左凸出，向右凹入，居中关闭畸变。', undefined, lensLabel, 0.05);
        slider(box, 'rgbShift', '色版偏移', '红蓝分开一点点，像套印没对准。', undefined, (v) => v.toFixed(2), 0.05);
        slider(box, 'grain', '纸面颗粒', '纸纤维的细颗粒，0 关闭。', undefined, (v) => v.toFixed(2), 0.05);
        slider(box, 'contrast', '对比度', undefined, undefined, (v) => v.toFixed(2), 0.05);
        slider(box, 'vignette', '暗角', '四角压暗，让字更聚光。', undefined, (v) => v.toFixed(2), 0.05);
        box.append(h('div', { class: 'ts-hint', text: '作用在整幅成片上的印刷与画质：畸变、色版、颗粒、对比度和暗角都会随镜头一起保留。' }));
      }
      return [
        { id: 'layout', label: '排版', titles: ['几何排版', '配色', '自动拆词', '文字排版'] },
        { id: 'detail', label: '图形', titles: ['几何细节'] },
        { id: 'entry', label: '进退场', titles: ['入场动画', '退场动画', '空档创意', '图形入场'] },
        { id: 'bounce', label: '文字', titles: ['逐字动作', '文字印刷', '字形软弹'] },
        { id: 'camera', label: '运镜', titles: ['运动路线', '路线专属参数', '换镜贝塞尔曲线', '全句运镜', '印刷与画质'] },
      ];
    },
  );
}
