import { openWorldSheet } from '../worldSettingsPanel';
import { sample } from './score';
import { chalk, defaults, settings, settingsKey } from './settings';
import { classroomScene } from './scene';

export function openClassroomSettings() {
  const draft = settings();
  openWorldSheet({
    id: 'classroom', sample: sample(),
    create(canvas) {
      const scene = classroomScene(canvas);
      return {
        ...scene,
        draw(song, ms, _dt, _cover, quiet) { scene.draw(song, ms, draft, quiet); },
      };
    },
  }, '放学以后', () => Object.assign(draft, defaults), () => {
    try { localStorage.setItem(settingsKey, JSON.stringify(draft)); }
    catch { return false; }
    window.dispatchEvent(new CustomEvent(settingsKey));
    return true;
  }, ui => {
    const board = ui.group('黑板');
    ui.choices(board, '落笔方式', ['汉字笔顺', '歌词字体'], [0, 1], () => draft.writing, v => draft.writing = v);
    ui.choices(board, '粉笔颜色', ['米白', '鹅黄', '樱粉', '薄荷'], [0, 1, 2, 3], () => draft.ink, v => draft.ink = v, chalk);
    function percent(box: HTMLElement, title: string, key: 'size' | 'guide' | 'wind' | 'zoom', lo: number, hi: number) {
      ui.range(box, title, lo, hi, 1, () => draft[key], v => draft[key] = v, v => v + '%', { defaultValue: defaults[key] });
    }
    percent(board, '字号', 'size', 65, 135);
    percent(board, '未唱字迹', 'guide', 0, 75);
    ui.choices(board, '黑板涂鸦', ['隐藏', '显示'], [0, 1], () => draft.doodles, v => draft.doodles = v);
    const room = ui.group('三维教室');
    ui.choices(room, '机位', ['后排望窗', '正对黑板', '靠窗座位'], [0, 1, 2], () => draft.angle, v => draft.angle = v);
    ui.choices(room, '光线', ['晴空', '夕照', '暮蓝'], [0, 1, 2], () => draft.light, v => draft.light = v);
    percent(room, '风铃与落樱', 'wind', 0, 150);
    percent(room, '拉近黑板', 'zoom', 0, 52);
    ui.choices(room, '镜头', ['固定', '缓慢推移'], [0, 1], () => draft.motion, v => draft.motion = v);
    ui.choices(room, '画质', ['流畅', '高清景深'], [0, 1], () => draft.quality, v => draft.quality = v);
  });
}
