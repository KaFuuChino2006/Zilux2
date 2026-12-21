import { openWorldSheet } from './worldSettingsPanel';
import { choices, defaults, palettes, read, save, sandEntry, sliders } from './sandglint/settings';
import type { LumiereSongInput } from './lyricStage';

function example(): LumiereSongInput {
  const lyrics = [
    '微光漫过掌心',
    '写下你的名字',
    '潮水缓缓带走每一粒沙',
    'Into the starlight',
    '我们在光里相遇',
    '又化成漫天星屑',
  ];
  return {
    title: '流麻闪粉',
    artist: 'Zilux2',
    album: '',
    trackKey: 'sandglint-preview',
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

export function openSandglintSettingsSheet() {
  const draft = read();
  let refresh = () => {};
  openWorldSheet(
    { id: 'sandglint', draft, sample: example(), cameraChanged: () => refresh() },
    '流麻闪粉',
    () => Object.assign(draft, defaults),
    () => save(draft),
    (ui) => {
      refresh = ui.refresh;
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
        const ids = names.map((_, i) => i);
        ui.choices(
          group,
          label,
          names,
          key === 'entry' ? [...ids.slice(sandEntry), ...ids.slice(0, sandEntry)] : ids,
          () => draft[key],
          (v) => (draft[key] = v),
          key === 'palette'
            ? palettes.map(([, ...colors]) => 'linear-gradient(115deg,' + colors.join(',') + ')')
            : undefined,
        );
        if (names.length === 4 || names.length === 8 || names.length === 12)
          group.querySelector('.world-choices')?.classList.add('is-pair');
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
      function note(group: HTMLElement, text: string) {
        const hint = document.createElement('div');
        hint.className = 'ts-hint';
        hint.textContent = text;
        group.append(hint);
      }
      page('entry', '动效');
      const entry = choose('entry');
      const detail = document.createElement('div');
      detail.className = 'ts-hint';
      entry.append(detail);
      ui.bindings.push(() => {
        detail.textContent =
          [
            '每个字独立取用重合的七种字形动作：盖印、侧滑、上浮、弹出、折展、摆入、旋入。',
            '盖印：从上方压下，先放大再压回原位。',
            '侧滑：从左右一侧滑入并横向收窄。',
            '上浮：从字行下方浮起，纵向拉长后落定。',
            '弹出：从小放大到原位，带一点回弹。',
            '折展：纵向压扁、横向展开，再折回字形。',
            '摆入：从侧下方摆动入位，像钟摆一样收住。',
            '旋入：从侧下方绕回原位，途中旋转并缩放。',
            '每句从三种轨迹中选一种，闪粉提前聚拢，落在即将唱到的笔画上。',
            '细小的闪粉随波涌起，从笔画底部向上凝成字。',
            '一圈星屑沿弧线向内收拢，从字心向外点亮。',
            '两股细流从相反方向掠过，交织成完整字形。',
          ][draft.entry] ?? '';
      });
      ranges('闪粉聚字', ['gather', 'grains', 'motion'], () => draft.entry < sandEntry);
      ranges('逐字入场', ['motion', 'fade', 'stretch'], () => draft.entry >= sandEntry);
      ranges('落定弹性', ['elastic', 'elasticSoft'], () => draft.entry >= sandEntry);
      choose('sentence');
      ranges('整句入场', ['sentenceTilt', 'sentenceTime'], () => !draft.sentence);
      choose('release');
      ranges('逐词停留', ['hold'], () => !!draft.release);
      ranges('唱完后融入背景', ['dissolve', 'fresh', 'swirl']);
      page('text', '排版');
      choose('showLyrics');
      choose('finish');
      ranges('笔画质感', ['luster', 'foil'], () => draft.finish === 0);
      note(choose('font'), '已设置的全局或流麻闪粉歌词字体优先。');
      choose('placement');
      ranges('字形', ['size', 'weight', 'tracking', 'spacing']);
      ranges('行与位置', ['width', 'rows', 'height']);
      ranges('笔画光影', ['shadow', 'bevel', 'tint']);
      page('palette', '配色');
      note(choose('followCover'), '跟随封面时，歌词和流动的颜料一起换色。没有封面时使用固定色板。');
      choose('palette', () => !!draft.followCover);
      ranges('场景颜色', ['sceneTint'], () => !draft.followCover && !draft.palette);
      ranges('光线', ['light', 'bloom', 'grain']);
      page('dust', '闪粉');
      choose('quality');
      choose('flow');
      ranges('流动颜料', ['speed', 'persistence', 'ink']);
      ranges('闪粉微片', ['flakes', 'sparkle']);
      page('camera', '镜头');
      note(
        choose('cameraMode'),
        '「原有视角」保留原来的 2D 屏幕歌词，以及拖拽、滚轮与双击复位；「跟随运镜」让歌词落在沙面上，由 3D 相机带着一起平移、推拉、环绕轻摆，句内推近、间奏拉远，换句时轻撞一下。跟随运镜时也可拖拽 / 滚轮临时接管 3D 镜头，松手约 2.6 秒后平滑回到自动运镜，双击立即回到跟随。随时切回「原有视角」即恢复原来的样式。',
      );
      note(choose('free', () => !draft.cameraMode), '跟随运镜中拖动 / 滚轮可临时接管 3D 镜头，松手约 2.6 秒后自动回到跟随；双击播放画面立即恢复自动运镜。');
      note(choose('free', () => !!draft.cameraMode), '拖动预览可保存视角。双击预览恢复初始视角，双击播放画面回到已保存的视角。');
      ranges('操作', ['sensitivity'], () => !draft.free || !!draft.cameraMode);
      ranges('观察角度', ['yaw', 'tilt', 'zoom']);
      ranges('移动中心', ['panX', 'panY'], () => !!draft.cameraMode);
      ranges('跟随与呼吸', ['camFollow', 'camSwell', 'camRelax', 'camSoft'], () => !draft.cameraMode);
      ranges('环绕与倾斜', ['camSwing', 'camNod', 'camRoll'], () => !draft.cameraMode);
      ranges('换句与手持', ['camOverlap', 'camKick', 'camHandheld'], () => !draft.cameraMode);
      ranges('焦点与景深', ['focus', 'aperture']);
      return sections;
    },
  );
}
