// 由 scripts/generate-lyric-effect-plugins.mjs 生成。
import { SakuraStage } from '../ui/sakura';
import { openSakuraSettingsSheet } from '../ui/sakuraSettingsPanel';
import { activeIndexOf } from '../ui/lyrics';
import { onlineArtwork } from '../online/artwork';
import { audioSpectrum, playbackAnalyser, playbackPulse, playbackTempo } from '../core/audioTap';
import { registerLyricEffect } from '../ui/lyricEffectRegistry';
import type { LumiereMode } from '../ui/lyricStage';

registerLyricEffect({
  id: 'sakura' as LumiereMode,
  label: "樱川放映局",
  hint: "让歌词亮在樱川旧町的招牌上。可切换影院、河岸和书屋，调节镜头远近与昼夜光影。",
  order: 9,
  settings: {
    action: "运镜设置…",
    hint: "运镜缓动曲线（拖控制点）、缓动时长；版位、景别、时光、帧率与微晃在上面的快捷面板里",
    open: () => openSakuraSettingsSheet(),
  },
  hooks: {
    transparency: true,
    timed: true,
    onFont: (stage) => (stage as any).refreshFont(),
    onFrame: (stage, f) => {
      const s = stage as any;
      const position = f.statePositionMs + f.offsetMs;
      const line = f.timedLines?.[activeIndexOf(f.timedLines, position)]?.text.trim();
      s.update(line || f.title.trim() || '樱川放映局');
      if (f.hasState) {
        s.covers(f.queue.slice(f.queueIndex + 1, f.queueIndex + 4).map((track: any) => ({ url: onlineArtwork(track, 320), title: track.title ?? '' })));
      }
      const light = s.lightState();
      if (!light.reactive || !f.playing) { s.pulse(0); return; }
      if (light.mode === 'bpm') { const tempo = playbackTempo(); s.pulse(tempo ? tempo.beat : 0); return; }
      const pulse = playbackPulse();
      if (pulse) { s.pulse(pulse.level); return; }
      let spectrum = audioSpectrum();
      if (!spectrum && playbackAnalyser()) spectrum = audioSpectrum();
      if (spectrum) { s.pulse(spectrum.bands[0] * 0.72 + spectrum.bands[1] * 0.28); return; }
      const bands = f.externalSpectrum;
      s.pulse(bands && bands.length > 1 ? bands[0] * 0.72 + bands[1] * 0.28 : 0);
    },
  },
  create: () => new SakuraStage() as any,
});
