import { openWorldSheet } from './worldSettingsPanel';
import {
  choices,
  defaults,
  palettes,
  readMoonfallSettings,
  saveMoonfallSettings,
  sliders,
} from './moonfallSettings';
import type { LumiereSongInput } from './lyricStage';

function example(): LumiereSongInput {
  const lyrics = [
    '月光沿着阶梯落下',
    '沿一圈星轨',
    '听见风的声音',
    '星河就在脚下',
    '一颗星缓缓亮起',
    '陪你走过漫长的夜',
  ];
  return {
    title: '月落星阶',
    artist: 'Zilux2',
    album: '',
    trackKey: 'moonfall-preview',
    durationMs: lyrics.length * 4100,
    lyricOffsetMs: 0,
    lines: lyrics.map((text, i) => ({
      text,
      translation: '',
      timeMs: i * 4100,
      durationMs: 4100,
      words: Array.from(text).map((ch, n) => ({
        text: ch,
        startMs: i * 4100 + (n * 3300) / text.length,
        endMs: i * 4100 + ((n + 1) * 3300) / text.length,
      })),
    })),
  };
}

export function openMoonfallSettingsSheet() {
  const draft = readMoonfallSettings();
  openWorldSheet(
    { id: 'moonfall', draft, sample: example() },
    '月落星阶',
    () => Object.assign(draft, defaults),
    () => saveMoonfallSettings(draft),
    (ui) => {
      const sections: { id: string; label: string; titles: string[] }[] = [];
      function page(id: string, label: string) {
        sections.push({ id, label, titles: [] });
      }
      function box(name: string) {
        sections.at(-1)!.titles.push(name);
        return ui.group(name);
      }
      function choose(key: keyof typeof choices, hidden?: () => boolean) {
        const [label, , names] = choices[key],
          group = box(label);
        ui.choices(
          group,
          label,
          names,
          names.map((_, i) => i),
          () => draft[key],
          (v) => (draft[key] = v),
          key === 'palette'
            ? palettes.map(([, gold, , sky]) => 'linear-gradient(125deg,' + sky + ',rgb(' + gold + '))')
            : undefined,
        );
        if (hidden)
          ui.bindings.push(() => {
            group.style.display = hidden() ? 'none' : '';
          });
        return group;
      }
      function ranges(title: string, keys: (keyof typeof sliders)[], disabled?: () => boolean) {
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
        if (disabled)
          ui.bindings.push(() => {
            group.hidden = disabled();
            group.style.display = disabled() ? 'none' : '';
          });
      }
      page('camera', '镜头');
      choose('quality');
      const hint = document.createElement('div');
      hint.className = 'ts-hint';
      choose('camera').append(hint);
      ui.bindings.push(() => {
        hint.textContent = [
          draft.travelDirection
            ? '沿中轴后退，近处的阶梯和歌词逐渐缩小，向中心远去。'
            : '沿中轴匀速向前，关闭摇摆和侧倾。容易晕动时可选固定镜头。',
          '镜头保持静止。要让阶梯也停止转动，请将阶梯旋转调到 0。',
          '可独立调节绕轴、摇摆与推拉。将幅度调到 0 即可关闭对应动作。',
        ][draft.camera];
      });
      choose('travelDirection', () => draft.camera === 1);
      ranges('视角', ['zoom', 'tilt']);
      ranges('沿轴移动', ['descent', 'roll'], () => draft.camera === 1);
      choose('intro', () => draft.camera === 1);
      ranges('自由运镜', ['eccentricity', 'sweep', 'sway', 'bank', 'breath'], () => draft.camera !== 2);
      page('lyrics', '歌词');
      choose('showLyrics');
      choose('arcSide');
      const fontHint = document.createElement('div');
      fontHint.className = 'ts-hint';
      fontHint.textContent = '优先使用「歌词字体」中为月落星阶或全局设置的字体，按每句的主要语言匹配。';
      choose('font').append(fontHint);
      choose('lyricColor', () => !!draft.followCover);
      ranges('沿弧排字', ['fontSize', 'letterGap', 'inset', 'arc']);
      ranges('沿环换句', ['slide', 'entrance', 'exit']);
      choose('lyricWave');
      ranges('文字光影', ['highlight', 'contrast']);
      page('steps', '阶梯');
      ranges('螺旋阶梯', ['spin', 'rise', 'width', 'base']);
      choose('waveDirection');
      ranges('光浪', ['strength', 'speed', 'breadth', 'spacing']);
      choose('rail');
      ranges('线条', ['line', 'threads', 'runners', 'runnerSpeed']);
      page('moon', '月相');
      choose('mainMoon');
      choose('satellites', () => !draft.mainMoon);
      ranges(
        '主月亮光影',
        ['moonSize', 'moonPhase', 'lunarSpeed', 'orbitRadius', 'moonOrbit', 'moonHalo'],
        () => !draft.mainMoon,
      );
      choose('smallMoons');
      ranges('外圈月相', ['smallSize', 'smallSpeed'], () => !draft.smallMoons);
      page('sky', '星空');
      const coverHint = document.createElement('div');
      coverHint.className = 'ts-hint';
      coverHint.textContent = '星空、阶梯、月相和歌词随歌曲封面一起换色。没有可用封面时使用固定配色。';
      choose('followCover').append(coverHint);
      ui.bindings.push(() => {
        coverHint.hidden = !draft.followCover;
      });
      choose('palette', () => !!draft.followCover);
      choose('decor');
      choose('constellation');
      ranges('夜空与辉光', ['stars', 'dust', 'bloom', 'sky']);
      page('ocean', '星海');
      choose('ocean');
      choose('showEcho', () => !draft.ocean);
      choose('showAstrolabe', () => !draft.ocean);
      ranges('换句涟漪', ['echo'], () => !draft.ocean || !draft.showEcho);
      ranges('深空星盘', ['astrolabe'], () => !draft.ocean || !draft.showAstrolabe);
      ranges('极光与律动', ['aurora', 'sparks', 'bass'], () => !draft.ocean);
      return sections;
    },
  );
}
