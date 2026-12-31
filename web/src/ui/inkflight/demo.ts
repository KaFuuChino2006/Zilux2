import type { LumiereSongInput } from '../lyricStage';

/**
 * 设置面板实时预览用的示例歌词：15 行、约 22 秒。带逗号的长句会被
 * scoreInkflight 拆成两个镜头，最后一句是 4.6 秒的收尾长句。
 * 保持纯数据模块，单测可直接加载它验证示例曲覆盖到的分镜。
 */
export function sample(): LumiereSongInput {
  const lines = [
    '星光和纸鹤', '藏进了信封', '等风经过窗台', '寄向远方',
    '你听见了吗', '夜里的回音', '越过这座城市，穿过云层', '捎来一束微光', '在你的掌心',
    '清晨的空气', '把一束微光，藏进梦里', 'Across the sky', '再见面时', '花正盛开',
    '我们穿过夜色，奔向那束光',
  ];
  const spans = [1050, 1030, 1130, 910, 1000, 975, 2120, 970, 925, 1040, 1950, 1840, 1240, 1250, 4600];
  let time = 0;
  return {
    trackKey: 'inkflight-demo', title: '纸鹤', artist: 'Zilux2', album: '',
    lyricOffsetMs: 0, durationMs: spans.reduce((a, b) => a + b, 0),
    lines: lines.map((text, i) => {
      const timeMs = time, durationMs = spans[i];
      time += durationMs;
      const step = .79 * durationMs / text.length;
      return {
        timeMs, durationMs, text, translation: i === 11 ? '穿过天际' : '',
        words: Array.from(text, (ch, j) => ({
          text: ch, startMs: timeMs + j * step, endMs: timeMs + (j + 1) * step,
        })),
      };
    }),
  };
}
