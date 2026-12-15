import { openWorldSheet } from './worldSettingsPanel';
import type { LumiereSongInput } from './lyricStage';
import { controls, defaults, readGalaxySettings, saveGalaxySettings, spectra } from './zhaixingSettings';

const sample = ['我从银河摘下一颗星', '让它沿着夜色飞向你', '千万光年以外的回声', '银河在你眼里亮了一瞬'];

function galaxySample(): LumiereSongInput {
  const lead = 2000,
    interval = 4800;
  // 短音、停顿、长音与最后一拍的星尘回收。
  const beats = [0, 390, 750, 1240, 1980, 2380, 2840, 3170, 3670, 4020];
  return {
    title: '摘星',
    artist: '',
    album: '',
    trackKey: 'galaxy-demo',
    lyricOffsetMs: 0,
    durationMs: lead + sample.length * interval,
    lines: [...sample, sample[0]].map((text, i) => {
      const timeMs = lead + i * interval;
      return {
        text,
        translation: '',
        timeMs,
        durationMs: interval,
        words: Array.from(text).map((ch, j) => ({
          text: ch,
          startMs: timeMs + beats[j],
          endMs: timeMs + (j === text.length - 1 ? interval : beats[j + 1]),
        })),
      };
    }),
  };
}

export function openZhaixingSettingsSheet() {
  const draft = readGalaxySettings();
  openWorldSheet(
    { id: 'zhaixing', draft, sample: galaxySample() },
    '摘星',
    () => Object.assign(draft, defaults),
    () => saveGalaxySettings(draft),
    (ui) => {
      const colors = Object.keys(spectra) as (keyof typeof spectra)[];
      const toggle = (key: 'followCover' | 'next' | 'emphasis', label: string, names = ['关闭', '开启']) => {
        ui.choices(
          ui.group(label),
          label,
          names,
          [0, 1],
          () => Number(draft[key]),
          (i) => (draft[key] = !!i),
        );
      };
      toggle('followCover', '配色方式', ['固定配色', '跟随封面']);
      const palette = ui.group('银河配色');
      ui.choices(
        palette,
        '银河配色',
        colors.map((id) => spectra[id].name),
        colors.map((_, i) => i),
        () => (draft.followCover ? -1 : colors.indexOf(draft.spectrum)),
        (i) => {
          draft.spectrum = colors[i];
          draft.followCover = false;
        },
        colors.map((id) => {
          const { gas, rim, heart } = spectra[id];
          return 'linear-gradient(130deg,' + gas + ',' + rim + ',' + heart + ')';
        }),
      );
      const hint = document.createElement('div');
      hint.className = 'ts-hint';
      ui.bindings.push(() => {
        hint.hidden = !draft.followCover;
        hint.textContent = '无可用封面时使用「' + spectra[draft.spectrum].name + '」。选择色板可固定配色。';
      });
      palette.append(hint);
      const galaxy = ui.group('银盘与星云'),
        lyric = ui.group('星尘聚字');
      for (const [key, label, min, max, step, unit] of controls) {
        const box = key === 'gather' || key === 'reveal' || key === 'scale' ? lyric : galaxy;
        ui.range(
          box,
          label,
          min,
          max,
          step,
          () => draft[key],
          (v) => (draft[key] = v),
          (v) => v + unit,
        );
      }
      toggle('emphasis', '重点词');
      toggle('next', '下一句');
      return [
        { id: 'galaxy', label: '银河', titles: ['配色方式', '银河配色', '银盘与星云'] },
        { id: 'lyrics', label: '歌词', titles: ['星尘聚字', '重点词', '下一句'] },
      ];
    },
  );
}
