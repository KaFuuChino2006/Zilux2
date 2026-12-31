import { openWorldSheet } from './worldSettingsPanel';
import {
  choices,
  readTossSettings,
  saveTossSettings,
  sliders,
  tossDefaults,
  tossMetals,
} from './tossSettings';
import type { LumiereSongInput } from './lyricStage';

// 示例歌词自带的演示封面：没有正在播放的歌曲时，预览仍能看到封面模糊背景与跟随取色。
const demoCover = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="400" viewBox="0 0 400 400">' +
  '<defs><linearGradient id="sky" x1="0" y1="0" x2="1" y2="1">' +
  '<stop offset="0" stop-color="#182a6b"/><stop offset=".5" stop-color="#7d3fa8"/><stop offset="1" stop-color="#ff8a5c"/>' +
  '</linearGradient><radialGradient id="sun" cx=".5" cy=".5" r=".5">' +
  '<stop offset="0" stop-color="#fff5d6"/><stop offset=".55" stop-color="#ffc46b"/><stop offset="1" stop-color="#ff8a5c" stop-opacity="0"/>' +
  '</radialGradient></defs>' +
  '<rect width="400" height="400" fill="url(#sky)"/>' +
  '<circle cx="290" cy="132" r="96" fill="url(#sun)"/>' +
  '<path d="M-20 320 Q90 180 200 300 T420 280 V420 H-20Z" fill="#1a1745" opacity=".82"/>' +
  '<path d="M-20 360 Q110 250 230 340 T420 330 V420 H-20Z" fill="#0b0c24" opacity=".9"/>' +
  '</svg>',
);

function example(): LumiereSongInput {
  const lyrics = ['让晚风，接住我的梦', '失重', '向银河飞去', '把整座城市都甩在身后', '失重！'];
  const spans = [3600, 1800, 3200, 4200, 2400];
  let clock = 400;
  return {
    title: '抛物线',
    artist: 'Zilux2',
    album: '',
    coverUrl: demoCover,
    trackKey: 'toss-preview',
    durationMs: 400 + spans.reduce((total, span) => total + span, 0),
    lyricOffsetMs: 0,
    lines: lyrics.map((text, i) => {
      const timeMs = clock;
      const durationMs = spans[i];
      const span = durationMs * .82;
      clock += durationMs;
      const chars = Array.from(text);
      return {
        text,
        translation: '',
        timeMs,
        durationMs,
        words: chars.map((ch, j) => ({
          text: ch,
          startMs: timeMs + Math.round((span * j) / chars.length),
          endMs: timeMs + Math.round((span * (j + 1)) / chars.length),
        })),
      };
    }),
  };
}

const styleNotes = [
  '月白珠光：冷白字面在唱到时浮起，暖光随发音掠过笔画。',
  '香槟金：暖金与象牙白交织，琥珀色边缘光适合抒情慢歌。',
  '玫瑰金：粉铜色字面配奶油高光，柔和而不失金属感。',
  '极光虹彩：青绿、紫与粉三色薄膜在字面流动，像极光镀在金属上。',
  '暗夜霓虹：深蓝字面配青紫霓虹边光，像夜色里发光的招牌。',
  '液态铬银：冷调金属反射与青紫虹彩。',
];

export function openTossSettingsSheet() {
  const draft = readTossSettings();
  openWorldSheet(
    { id: 'toss', draft, sample: example() },
    '抛物线',
    () => Object.assign(draft, tossDefaults),
    () => saveTossSettings(draft),
    (ui) => {
      const sections: { id: string; label: string; titles: string[] }[] = [];
      function page(id: string, label: string) {
        sections.push({ id, label, titles: [] });
      }
      function box(name: string) {
        sections.at(-1)!.titles.push(name);
        return ui.group(name);
      }
      function note(group: HTMLElement, text: string) {
        const hint = document.createElement('div');
        hint.className = 'ts-hint';
        hint.textContent = text;
        group.append(hint);
        return hint;
      }
      function choose(key: keyof typeof choices, hidden?: () => boolean) {
        const [label, , names] = choices[key];
        const group = box(label);
        ui.choices(
          group,
          label,
          names,
          names.map((_, i) => i),
          () => draft[key],
          (v) => (draft[key] = v),
          key === 'style' ? tossMetals.map((metal) => metal.swatch) : undefined,
        );
        if (hidden) {
          ui.bindings.push(() => {
            group.style.display = hidden() ? 'none' : '';
          });
        }
        return group;
      }
      function ranges(title: string, keys: (keyof typeof sliders)[], hidden?: () => boolean) {
        const group = box(title);
        for (const key of keys) {
          const [label, , min, max, step, unit] = sliders[key];
          ui.range(
            group,
            label,
            min,
            max,
            step,
            () => draft[key],
            (v) => (draft[key] = v),
            (v) => v + unit,
          );
        }
        if (hidden) {
          ui.bindings.push(() => {
            group.hidden = hidden();
            group.style.display = hidden() ? 'none' : '';
          });
        }
        return group;
      }

      page('picture', '画面');
      note(
        choose('backdrop'),
        '封面模糊：把当前歌曲封面放大、模糊后铺满整个背景，再压一层可调的暗场；关闭后回到「抛物线」的深色底。',
      );
      ranges('背景', ['bgBlur', 'bgBright', 'bgDim'], () => draft.backdrop !== 0);
      const coverHint = note(
        choose('followCover'),
        '跟随封面：字面虹彩与高光点缀混入当前封面的主色，和封面模糊背景一起换色；没有可用封面时保留字面风格自带的颜色。',
      );
      ui.bindings.push(() => {
        coverHint.hidden = !draft.followCover;
      });
      page('face', '字面');
      const style = choose('style');
      const styleHint = note(style, styleNotes[draft.style] ?? styleNotes[0]);
      ui.bindings.push(() => {
        styleHint.textContent = styleNotes[draft.style] ?? styleNotes[0];
      });
      note(choose('trail'), '光点按演唱时间从一个字跃向下一个字，换行时重新起跳。');
      ranges('金属与流动', ['flow', 'flowSpeed', 'shine']);
      ranges('立体与光效', ['relief', 'glow', 'irid']);
      page('layout', '排版');
      note(choose('rows'), '自动按句长、停顿与构图选择单行或双行；也可以强制单行或双行。双行会对齐字号，唱到的行更亮。');
      ranges('字号与间距', ['size', 'spacing']);
      ranges('抛物线', ['float', 'sway']);
      const layoutHint = note(box('说明'), '');
      layoutHint.textContent = '「抛物线高度」改变歌词弧顶的位置；「摆动幅度」控制横向摆动、弧度与倾斜，调到 0 时字的轨迹更直立。';
      page('motion', '互动');
      note(choose('scatterOn'), '开启后，整句唱完时拆开的点、撇、横与偏旁会按各自速度散落；关闭后整句在尾音结束时淡出。');
      ranges('散落', ['scatter'], () => draft.scatterOn === 0);
      note(choose('drag'), '播放时拖住任意一个字可以甩出去；松手时的速度决定飞行轨迹，撞到旁边的字会把它弹开。');
      note(choose('collide', () => draft.drag === 0), '开启后拖甩的字撞到相邻字时会停在接触点并把冲量传给对方；关闭后字只按自己的轨迹运动。');
      ranges('碰撞', ['bounce'], () => draft.drag === 0 || draft.collide === 0);
      return sections;
    },
  );
}
