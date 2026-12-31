import { cameraCurve } from '../kineticSettingsPanel';
import { openWorldSheet } from '../worldSettingsPanel';
import { h } from '../dom';
import { defaults, inkflightKey, inkflightSettings, ranges } from './settings';
import { sample } from './demo';


export function openInkflightSettings(): void {
  const draft = inkflightSettings();
  openWorldSheet(
    { id: 'inkflight', draft, sample: sample() }, '浮光手迹',
    () => Object.assign(draft, defaults),
    () => {
      try { localStorage.setItem(inkflightKey, JSON.stringify(draft)); }
      catch { return false; }
      window.dispatchEvent(new CustomEvent(inkflightKey));
      return true;
    },
    (ui) => {
      function slider(box: HTMLElement, label: string, key: keyof typeof defaults,
        step = 5, unit = '%', hint?: string) {
        const [min, max] = ranges[key];
        ui.range(box, label, min, max, step, () => draft[key], v => draft[key] = v,
          v => v + unit, { hint, defaultValue: defaults[key] });
      }
      const lens = ui.group('镜头路线');
      ui.choices(lens, '运镜路线', ['自动组合', '持续推进', '侧向环绕', '螺旋穿行', '升降跟随', '持续后拉', '线条引导'],
        [0, 1, 2, 3, 4, 5, 6], () => draft.route, v => draft.route = v);
      const routeHint = h('div', { class: 'ts-hint' });
      lens.append(routeHint);
      const routeHints = [
        '自动组合：镜头按分镜顺序轮换六种基础运镜。',
        '持续推进：镜头沿阅读方向向前推进。',
        '侧向环绕：镜头绕歌词左右环绕，带入下一句。',
        '螺旋穿行：推进同时带螺旋滚转。',
        '升降跟随：镜头随句子升降并俯仰。',
        '持续后拉：镜头一路向后拉远（默认）。',
        '线条引导：镜头跟着红线线头走——线绕字，镜头就绕着转；线斜切，镜头就跟着甩过去；仍受下方运镜幅度与横移/滚转/推拉滑块控制，需保持「显示红线」。',
      ];
      ui.bindings.push(() => {
        const text = routeHints[draft.route] ?? routeHints[0];
        if (routeHint.textContent !== text) routeHint.textContent = text;
      });
      ui.choices(lens, '随机旋转360°（镜头跟随）', ['关闭', '开启'], [0, 1],
        () => draft.level, v => draft.level = v);
      slider(lens, '随机旋转角度', 'turnAngle', 5, '°', '下一句文字随机旋转的最大角度，范围 0–360°；镜头会跟随旋转并回正。');
      slider(lens, '运镜总幅度', 'motion');
      slider(lens, '横移与升降', 'pan');
      slider(lens, '纵深推拉', 'zoom');
      slider(lens, '前后句纵深', 'sentenceDepth', 5, '%', '增大后，换句时旧句更靠前、新句从更深处推出来。');
      slider(lens, '画面滚转', 'roll');
      slider(lens, '左右转向与俯仰', 'angle');
      slider(lens, '景深虚化', 'depth');
      const curve = ui.group('运镜贝塞尔曲线');
      cameraCurve(ui, curve, draft);
      slider(curve, '换句时长', 'cutMs', 10, ' ms', '短句会自动缩短过渡。');
      slider(curve, '关键帧错位', 'stagger', 1, ' 帧', '正值先推拉再转向，负值反过来，0 为同步。');
      slider(curve, '前后段重叠', 'overlap', 1, '%', '越大越早接入下段镜头，让速度连起来。');
      const look = ui.group('窗格投影');
      ui.choices(look, '场景', ['随段落', '暗夜', '纸白'], [0, 1, 2], () => draft.light, v => draft.light = v);
      ui.choices(look, '跟随封面色', ['关闭', '开启'], [0, 1], () => draft.coverColor, v => draft.coverColor = v);
      ui.choices(look, '窗框', ['', '十字窗', '方格窗', '长条窗'], [1, 2, 3], () => draft.panes, v => draft.panes = v);
      slider(look, '投影浓度', 'shadow');
      slider(look, '边缘柔化', 'softness');
      slider(look, '窗格大小', 'windowSize');
      slider(look, '斜照角度', 'windowTilt', 1, '°');
      slider(look, '随镜头移动', 'parallax', 5, '%', '只做轻微位移；窗影大小和角度保持稳定，不随镜头缩放。');
      const type = ui.group('文字入场');
      ui.choices(type, '入场样式', ['自动混合', '翻页', '书写', '凝聚', '滑入', '弹落', '渐显'],
        [0, 1, 2, 3, 4, 5, 6], () => draft.entry, v => draft.entry = v);
      slider(type, '歌词大小', 'size');
      slider(type, '翻面角度', 'flip');
      slider(type, '入场时长', 'typeTime');
      slider(type, '落字回弹', 'bounce');
      slider(type, '白色柔光', 'shine');
      const details = ui.group('红线与饰物');
      ui.choices(details, '红线与手绘下划线', ['隐藏', '显示'], [0, 1],
        () => draft.thread, v => draft.thread = v);
      slider(details, '线条粗细', 'stroke');
      slider(details, '描线时长', 'drawTime');
      slider(details, '飘落密度', 'dust');
      ui.choices(details, '花枝、星图、光环与纸鹤等', ['隐藏', '显示'], [0, 1],
        () => draft.objects, v => draft.objects = v);
      return [
        { id: 'camera', label: '运镜', titles: ['镜头路线'] },
        { id: 'curve', label: '曲线', titles: ['运镜贝塞尔曲线'] },
        { id: 'light', label: '窗影', titles: ['窗格投影'] },
        { id: 'type', label: '文字与细节', titles: ['文字入场', '红线与饰物'] },
      ];
    },
  );
}
