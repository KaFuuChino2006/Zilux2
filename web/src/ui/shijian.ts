import { lyricClockPositionMs, lyricClockRate, onPlayer, playerState } from './player';
import type { LumiereSongInput, LumiereStage } from './lyricStage';
import type { StageTheme as Theme } from './lyricStage';
import { SHIJIAN_SETTINGS_EVENT, shijianSettings, type ShijianSettings } from './shijianSettings';
import { lyricFontStack } from './lyricFont';

const TEARDOWN_MS = 700;
const ROMAN = ['I','II','III','IV','V','VI','VII','VIII','IX','X','XI','XII'];
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const easeOut = (v: number) => 1 - (1 - clamp01(v)) ** 3;
function drawSparkle(c: CanvasRenderingContext2D, r: number, color: string, width: number): void {
  const inner = r * 0.22;
  c.beginPath();
  c.moveTo(0, -r);
  c.quadraticCurveTo(inner * 0.5, -inner * 0.5, r, 0);
  c.quadraticCurveTo(inner * 0.5, inner * 0.5, 0, r);
  c.quadraticCurveTo(-inner * 0.5, inner * 0.5, -r, 0);
  c.quadraticCurveTo(-inner * 0.5, -inner * 0.5, 0, -r);
  c.closePath();
  c.strokeStyle = color;
  c.lineWidth = width;
  c.stroke();
}

// Unit-radius engraving shared by every camera shot.
function engraveDial(): Path2D {
  const path = new Path2D();
  const point = (angle: number, radius: number) =>
    [Math.sin(angle) * radius, -Math.cos(angle) * radius] as const;
  const circle = (radius: number) => {
    path.moveTo(radius, 0);
    path.arc(0, 0, radius, 0, 2 * Math.PI);
  };
  for (const r of [1, .995, .978, .945, .935, .837, .83, .78, .776, .62, .615]) circle(r);
  for (let i = 0; i < 240; i++) {
    const angle = i * Math.PI / 120;
    path.moveTo(...point(angle, .978));
    path.lineTo(...point(angle, i % 20 === 0 ? .936 : i % 4 === 0 ? .949 : .967));
  }
  // Interlaced engine-turning between the numeral band and the inner chapter ring.
  for (let strand = 0; strand < 2; strand++) {
    for (let i = 0; i <= 1440; i++) {
      const a = i * Math.PI / 720;
      const p = point(a, .803 + .021 * Math.sin(48 * a + strand * Math.PI));
      if (i === 0) path.moveTo(...p);
      else path.lineTo(...p);
    }
  }
  for (let i = 0; i < 24; i++) {
    const a = i * Math.PI / 12;
    path.moveTo(...point(a, .627));
    path.bezierCurveTo(...point(a - .102, .704), ...point(a - .048, .742), ...point(a, .771));
    path.bezierCurveTo(...point(a + .048, .742), ...point(a + .102, .704), ...point(a, .627));
    path.moveTo(...point(a, .65));
    path.lineTo(...point(a, .75));
  }
  return path;
}
// One hundred design units from pivot to tip. Open teardrops expose the dial beneath.
const handOutline = new Path2D(
  'M0 -100 Q1 -94 3.8 -88 Q1.4 -85 1 -80 L1.1 -69 ' +
  'C1.8 -66 6 -64 6 -59 C6 -53 2.1 -51 1.25 -45 L1.45 -7 ' +
  'Q3 -3 2.2 4 L1.4 10 Q5 13 3 17 L0 21 L-3 17 Q-5 13 -1.4 10 ' +
  'L-2.2 4 Q-3 -3 -1.45 -7 L-1.25 -45 C-2.1 -51 -6 -53 -6 -59 ' +
  'C-6 -64 -1.8 -66 -1.1 -69 L-1 -80 Q-1.4 -85 -3.8 -88 Q-1 -94 0 -100 Z ' +
  'M0 -65 C4.9 -61 4.2 -57 0 -52 C-4.2 -57 -4.9 -61 0 -65 Z ' +
  'M0 -93 L1.8 -88 L0 -85 L-1.8 -88 Z M0 12 Q4 15 0 18 Q-4 15 0 12 Z');
const handScroll = new Path2D(
  'M.8 -78 C1 -71 7 -72 7 -67 C7 -63 2.8 -64 4 -67 C4.6 -68 6 -67.6 5.6 -66.7 ' +
  'M.9 -43 C1.4 -50 8 -50 8 -55 C8 -58 5.4 -58.2 5.6 -56 ' +
  'M.9 -32 Q4 -37 2.3 -43');
const handVeins = new Path2D(
  'M0 -100 L0 -94 M0 -84 L0 -69 M0 -65 Q-2.7 -60 0 -54 Q2.7 -60 0 -65 ' +
  'M0 -51 L0 -46 M0 -44 C-1.5 -40 1.5 -38 0 -34 S-1.4 -28 0 -25 ' +
  'S1.3 -19 0 -16 S-1 -10 0 -7 M0 -44 C1.5 -40 -1.5 -38 0 -34 ' +
  'S1.4 -28 0 -25 S-1.3 -19 0 -16 S1 -10 0 -7 M0 5 L0 10');
const handFeathers = new Path2D(
  'M.9 -79 Q3.4 -83 5 -82 Q5 -78 1 -75 M2 -77 L4 -81 ' +
  'M1 -74 Q5.7 -78 7 -76 Q6 -72 1 -71 M2.3 -72 L5.8 -75 ' +
  'M1.1 -38 C2 -43 6.3 -46 7 -44 Q7.8 -41 4.5 -38 Q2 -36 1.1 -32 ' +
  'M2 -36 Q5 -39 6 -42 M1 -29 Q5 -34 5.6 -31 Q6 -28 1 -25 ' +
  'M1 -19 Q4 -22 4 -20 Q4 -17 1 -15');
const handCounterweight = new Path2D(
  'M0 9 C-3 9 -6 12 -6 15 C-6 18 -3 20 0 23 C3 20 6 18 6 15 C6 12 3 9 0 9 Z ' +
  'M0 11 L3.4 15.5 L0 20 L-3.4 15.5 Z M-2.8 -6 L2.8 -6 M-2.6 -5 L2.6 -5');
function drawHand(c: CanvasRenderingContext2D, angle: number, length: number, color: string) {
  c.save();
  c.rotate(angle);
  c.scale(length / 100, length / 100);
  // Keep the engraving hairline at every reach, including the two small registers.
  c.scale(.64, 1);
  c.lineJoin = 'round';
  c.strokeStyle = color;
  c.lineWidth = Math.max(.15, 90 / length);
  c.stroke(handOutline);
  c.stroke(handCounterweight);
  c.stroke(handScroll);
  c.stroke(handFeathers);
  c.save();
  c.scale(-1, 1);
  c.stroke(handScroll);
  c.stroke(handFeathers);
  c.restore();
  c.strokeStyle = '#ac8152';
  c.lineWidth = Math.max(.105, 62 / length);
  c.stroke(handVeins);
  c.fillStyle = '#854f40';
  c.beginPath();
  c.ellipse(0, -59, .7, 1.8, 0, 0, 2 * Math.PI);
  c.fill();
  c.restore();
}

function drawRegister(c: CanvasRenderingContext2D, x: number, y: number, r: number, angle: number) {
  c.save();
  c.translate(x, y);
  c.strokeStyle = '#98744f';
  c.lineWidth = 1;
  c.beginPath();
  for (const radius of [r, r * .94, r * .7]) {
    c.moveTo(radius, 0);
    c.arc(0, 0, radius, 0, Math.PI * 2);
  }
  for (let i = 0; i < 30; i++) {
    const a = i * Math.PI / 15;
    const inner = r * (i % 5 ? .86 : .75);
    c.moveTo(r * .94 * Math.sin(a), -r * .94 * Math.cos(a));
    c.lineTo(inner * Math.sin(a), -inner * Math.cos(a));
  }
  c.stroke();
  drawHand(c, angle, r * .86, '#765137');
  c.restore();
}
const TRACK_COUNT = 8;
const trackRatio = (i: number) => .49 + i * .092;

// Tangential tiles. Each strip has its own silhouette and cadence; the central
// portion of each lyric lane is reserved for type.
const friezes = [
  // Laurel with incised leaf veins.
  'M-24 0 Q0 4 24 0 M-17 1 Q-14 -8 -4 -8 Q-7 -1 -17 1 M-13 0 L-7 -6 M-2 2 Q3 10 14 8 Q8 1 -2 2 M2 3 L10 7',
  // Two ribbons crossing around a pearl.
  'M-24 0 C-15 -11 -7 -11 0 0 S15 11 24 0 M-24 0 C-15 11 -7 11 0 0 S15 -11 24 0 M10 0 a2 2 0 1 0 4 0 a2 2 0 1 0 -4 0',
  // Graduated architectural lancets.
  'M-23 7 Q-18 1 -14 -5 Q-10 1 -6 7 M-10 7 Q-4 0 0 -10 Q4 0 10 7 M-4 6 L0 -3 L4 6 M6 7 Q10 1 14 -5 Q18 1 23 7',
  // Constellation chain with engraved starbursts.
  'M-24 1 L-14 -4 L-5 1 M5 1 L15 5 L24 -1 M0 -9 Q1 -1 6 0 Q1 1 0 9 Q-1 1 -6 0 Q-1 -1 0 -9 Z M-15 -4 a1.4 1.4 0 1 0 2.8 0 a1.4 1.4 0 1 0 -2.8 0',
  // Paired acanthus scrolls.
  'M-24 4 C-12 8 -15 -9 -4 -8 C5 -7 1 2 -3 0 C-6 -1 -4 -5 -2 -4 M24 -4 C12 -8 15 9 4 8 C-5 7 -1 -2 3 0 C6 1 4 5 2 4',
  // Faceted lozenges alternating with tiny links.
  'M-18 0 L0 -8 L18 0 L0 8 Z M-13 0 L0 -4.7 L13 0 L0 4.7 Z M-18 0 L-24 0 M18 0 L24 0',
  // Fan of shell ribs.
  'M-20 -3 Q-18 -11 -12 -7 Q-6 -13 0 -8 Q6 -13 12 -7 Q18 -11 20 -3 L0 8 Z M-12 -7 L0 8 L12 -7 M-5 -9 L0 8 L5 -9',
  // Fleur-de-lis crown.
  'M-23 4 Q-15 8 -8 4 M8 4 Q15 8 23 4 M0 9 Q0 2 -7 -1 Q-15 -3 -11 -7 Q-6 -10 -2 -1 Q-5 -6 0 -11 Q5 -6 2 -1 Q6 -10 11 -7 Q15 -3 7 -1 Q0 2 0 9 Z M-5 4 L5 4',
];function engraveTracks() {
  const path = new Path2D();
  const gilt = new Path2D();
  for (let i = 0; i < TRACK_COUNT; i++) {
    const rail = trackRatio(i);
    for (const r of [rail - .043, rail - .039]) {
      path.moveTo(r, 0);
      path.arc(0, 0, r, 0, Math.PI * 2);
    }
    const tile = new Path2D(friezes[i]);
    const count = 48 + 6 * i;
    const border = rail - .043;
    for (let j = 0; j < count; j++) {
      const degrees = 360 * j / count;
      const matrix = new DOMMatrix().rotate(degrees).translate(0, -border)
        .scale(2 * Math.PI * border / (count * 48), .00112);
      gilt.addPath(tile, matrix);
    }
  }
  const rim = trackRatio(TRACK_COUNT - 1) + .046;
  path.moveTo(rim, 0);
  path.arc(0, 0, rim, 0, Math.PI * 2);
  return { path, gilt };
}

function engraveScales() {
  const lines = new Path2D();
  for (const [r, count, division] of [[1.17, 300, 25], [.91, 120, 10], [.64, 96, 4]]) {
    for (let i = 0; i < count; i++) {
      const a = i * Math.PI * 2 / count;
      const length = i % division === 0 ? .054 : i % 5 === 0 ? .023 : .009;
      lines.moveTo(r * Math.sin(a), -r * Math.cos(a));
      lines.lineTo((r - length) * Math.sin(a), -(r - length) * Math.cos(a));
    }
  }
  // Split hour chapters: an open arch and a diamond finial at every hour.
  for (let i = 0; i < 12; i++) {
    const a = i * Math.PI / 6 - Math.PI / 2;
    for (const r of [1.025, 1.085]) {
      lines.moveTo(r * Math.cos(a - .16), r * Math.sin(a - .16));
      lines.arc(0, 0, r, a - .16, a + .16);
    }
    const finial = new Path2D('M0 -1.018 L.009 -1.005 L0 -.992 L-.009 -1.005 Z M0 -.992 L0 -.958');
    lines.addPath(finial, new DOMMatrix().rotate(i * 30));
  }
  return lines;
}

function drawChapterNumbers(c: CanvasRenderingContext2D) {
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  for (let i = 0; i < 24; i++) {
    c.save();
    c.rotate(i * Math.PI / 12);
    c.fillStyle = '#93754f';
    c.font = '.024px Georgia,serif';
    c.fillText(String(i || 24), 0, -.606);
    if (i % 2 === 0) {
      c.font = '.077px Georgia,serif';
      c.fillStyle = '#816044';
      c.fillText(ROMAN[(i / 2 + 11) % 12], 0, -1.055);
      c.font = '.037px Georgia,serif';
      c.fillText(String(i * 2.5).padStart(2, '0'), 0, -.866);
    }
    c.restore();
  }
}
function hashLine(key: string) {
  let hash = 2166136261;
  for (const ch of key) hash = Math.imul(hash ^ ch.charCodeAt(0), 16777619);
  return (hash ^ (hash >>> 16)) >>> 0;
}
export interface ShijianPreviewOptions {
  /** 预览每帧现读 draft，拖动滑杆立即生效。 */
  settings: () => ShijianSettings;
  /** 预览时钟（毫秒）；返回 0–duration 的循环位置。 */
  clock: (now: number) => number;
}

export interface ShijianStageOptions {
  preview?: ShijianPreviewOptions;
}

export function createShijianStage(options: ShijianStageOptions = {}): LumiereStage {
  const preview = options.preview;
  const root = document.createElement('div');
  root.className = 'lyrics-stage is-shijian';
  const canvas = document.createElement('canvas');
  canvas.className = 'shijian-canvas';
  root.append(canvas);
  const ctx = canvas.getContext('2d');

  let disposed = false;
  let active = false;
  let song: LumiereSongInput | null = null;
  let raf = 0;
  let teardownTimer = 0;
  let painted = false;
  let settings: ShijianSettings = preview ? preview.settings() : shijianSettings();

  let width = 1;
  let height = 1;
  let dpr = 1;
  const engraving = engraveDial();
  const tracks = engraveTracks();
  const scales = engraveScales();
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

  /* ── 弹簧镜头与指针：所有目标值先过阻尼，避免逐字跳变直接甩镜头 ── */
  let lastFrameAt = 0;
  let lastMs = -1;
  let camReady = false;
  let pointerSmooth = 0;
  let pointerVelocity = 0;
  let camAngle = 0;
  let camAngleVelocity = 0;
  let camRail = 0;
  let camRailVelocity = 0;
  let camScale = 1;
  let camScaleVelocity = 0;
  let camBank = 0;
  let camBankVelocity = 0;
  let dialSpin = 0;
  let letterSmooth = 0;
  let letterIndex = -1;

  /* ── 播放时钟：锚在 onPlayer 给的位置上，帧内用 performance.now 补齐 ── */
  let anchorMs = 0;
  let anchorAt = 0;
  let playing = false;
  let playbackRate = 1;
  const syncPlayer = (): void => {
    if (preview) {
      anchorMs = 0;
      anchorAt = 0;
      playing = true;
      playbackRate = 1;
      return;
    }
    const state = playerState();
    anchorMs = lyricClockPositionMs();
    anchorAt = performance.now();
    playing = state.playing;
    playbackRate = lyricClockRate();
  };
  const unsubscribe = preview ? () => {} : onPlayer(syncPlayer);

  const clockAt = (now: number): number => (preview
    ? preview.clock(now)
    : (playing ? anchorMs + (now - anchorAt) * playbackRate : anchorMs));

  const indexAt = (ms: number): number => {
    const lines = song?.lines ?? [];
    let index = -1;
    for (let i = 0; i < lines.length; i += 1) {
      if (ms >= lines[i].timeMs) index = i;
      else break;
    }
    return index;
  };

  // Slot zero is the title clock. Keep measured geometry for deterministic seeks.
  const lanes: Array<{rail: number; chars: string[]; font: string; size: number;
    widths: number[]; fit: number; cursor: number; endAngle: number}> = [];
  const resize = (): void => {
    lanes.length = 0;
    // 用 clientWidth/clientHeight 而不是 getBoundingClientRect：面板入场是 transform 缩放，
    // rect 会把缩放算进来，画布就会比舞台小一圈，右侧留黑边。
    width = Math.max(1, root.clientWidth || window.innerWidth);
    height = Math.max(1, root.clientHeight || window.innerHeight);
    dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.max(1, Math.round(width * dpr));
    canvas.height = Math.max(1, Math.round(height * dpr));
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
  };
  const sizeObserver = new ResizeObserver(() => {
    resize();
    if (active) draw(performance.now());
  });
  sizeObserver.observe(root);

  /* ── 静态钟盘缓存：线稿、轨道、刻度、罗马数字每帧重描会吃掉大量帧时间 ── */
  const DIAL_EXTENT = 1.18;
  const dialCache = document.createElement('canvas');
  let dialCacheRadius = 0;

  const paintDial = (c: CanvasRenderingContext2D, radius: number): void => {
    c.save();
    c.globalAlpha = 1;
    c.lineWidth = .55 / radius;
    c.strokeStyle = '#92714c';
    c.stroke(tracks.path);
    c.strokeStyle = '#997245';
    c.lineWidth = .78 / radius;
    c.stroke(tracks.gilt);
    c.lineWidth = .9 / radius;
    c.strokeStyle = '#96724f';
    c.stroke(scales);
    drawChapterNumbers(c);
    const rim = trackRatio(TRACK_COUNT - 1) + .066;
    for (let sector = 0; sector < 24; sector++) {
      c.save();
      c.rotate(sector * Math.PI / 12);
      c.translate(0, -rim);
      drawSparkle(c, sector % 3 ? .008 : .017, '#845934', .65 / radius);
      if (sector % 3 === 0) {
        c.beginPath();
        c.ellipse(0, 0, .029, .014, 0, 0, 2 * Math.PI);
        c.stroke();
      }
      c.restore();
    }
    c.scale(.42, .42);
    c.lineWidth = 1 / (radius * .42);
    c.stroke(engraving);
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.font = '.072px Georgia,serif';
    c.fillStyle = '#6a4930';
    for (let i = 0; i < 12; i++) {
      c.fillText(ROMAN[(i + 11) % 12], 0, -.884);
      c.save();
      c.rotate(Math.PI / 12);
      c.translate(0, -.882);
      drawSparkle(c, .018, '#87623f', 1 / radius);
      c.restore();
      c.rotate(Math.PI / 6);
    }
    c.restore();
  };

  const ensureDialCache = (radius: number): void => {
    const size = Math.max(768, Math.min(2560, Math.round(radius * 2.4 * dpr)));
    if (dialCache.width === size && Math.abs(dialCacheRadius - radius) < .5) return;
    dialCache.width = size;
    dialCache.height = size;
    dialCacheRadius = radius;
    const c = dialCache.getContext('2d');
    if (!c) return;
    const scale = size / (DIAL_EXTENT * 2);
    c.setTransform(scale, 0, 0, scale, size / 2, size / 2);
    c.clearRect(-DIAL_EXTENT, -DIAL_EXTENT, DIAL_EXTENT * 2, DIAL_EXTENT * 2);
    paintDial(c, radius);
  };

  const draw = (now: number): void => {
    if (!ctx) { root.classList.add('is-failed'); return; }
    if (preview) settings = preview.settings();
    const ms = clockAt(now) - (song?.lyricOffsetMs || 0);
    const index = indexAt(ms);
    const line = song?.lines[index];
    const next = song?.lines[index + 1];
    const start = line?.timeMs ?? -(song?.lyricOffsetMs || 0);
    const end = next?.timeMs ?? Math.max(start + 1000, song?.durationMs || 60000);
    const edge = Math.min(950, Math.max(1, (end - start) * 0.26));
    
    const motion = reducedMotion.matches ? 0 : settings.movementSpeed;
    const short = Math.min(width, height);
    const radius = short * .96 * settings.clockScale;
    const exitWindow = next && motion ? edge * .34 : edge;
    const handoff = edge - exitWindow;
    const blend = next && handoff > 0 ? clamp01((ms - end + handoff) / handoff) : 0;
    const travel = blend * blend * (3 - 2 * blend);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const wash = ctx.createLinearGradient(0, 0, width, height);
    wash.addColorStop(0, '#fcf7eb');
    wash.addColorStop(0.64, '#ece2ce');
    wash.addColorStop(1, '#d6c5a9');
    ctx.fillStyle = wash;
    ctx.fillRect(0, 0, width, height);
    const targetScale = 1 - Math.sin(Math.PI * travel) ** 2 * .085;
    const layout = (n: number, sampleMs = ms) => {
      while (lanes.length <= n + 1) {
        const id = lanes.length - 1;
        const seed = hashLine((song?.trackKey ?? '') + '/' + id);
        const rail = radius * trackRatio(seed % TRACK_COUNT);
        const chars = Array.from(song?.lines[id]?.text.trim() || song?.title || '时之狭间');
        const font = lyricFontStack(' "Songti SC","SimSun",Georgia,serif', '', 'shijian');
        let size = short * .065 * settings.sizeScale;
        ctx.font = size + 'px' + font;
        const widths = chars.map(ch => ctx.measureText(ch).width + size * .055);
        const natural = widths.reduce((sum, w) => sum + w, 0);
        const fit = Math.min(1, radius * .077 / size, rail * 4.9 / Math.max(1, natural));
        size *= fit;

        const arc = natural * fit / rail;
        // Leave room for the two sliding envelopes (at most .32 rad each).
        const previous = lanes[lanes.length - 1];
        const cursor = previous ? previous.endAngle + .70 : -.5 * arc;
        lanes.push({rail, chars, font, size, widths, fit, cursor, endAngle: cursor + arc});
      }
      const {rail, chars, font, size, widths, fit, cursor} = lanes[n + 1];
      const entry = song?.lines[n];
      const age = entry ? ms - entry.timeMs : ms - start;
      const localPhase = n < index ? 1 : n > index ? 0 : clamp01((sampleMs - start) / Math.max(1, end - start));
      let letter = localPhase * chars.length;
      if (entry?.words.length) {
        // Locate each timed word in the displayed line, preserving spaces and punctuation.
        let pos = 0;
        letter = 0;
        const text = chars.join('');
        for (const cue of entry.words) {
          const at = text.indexOf(cue.text, pos);
          if (at < 0) continue;
          if (sampleMs < cue.startMs) break;
          const fraction = clamp01((sampleMs - cue.startMs) / Math.max(1, cue.endMs - cue.startMs));
          letter = Array.from(text.slice(0, at)).length + Array.from(cue.text).length * fraction;
          pos = at + cue.text.length;
        }
      }
      let pointer = cursor;
      for (let i = 0; i < widths.length; i++) {
        pointer += widths[i] * fit / rail * clamp01(letter - i);
      }
      return { rail, age, localPhase, chars, letter, font, size, widths, fit, cursor, pointer };
    };
    const current = layout(index, handoff > 0 ? Math.min(ms, end - handoff) : ms);
    const upcoming = next && travel > 0 ? layout(index + 1) : current;
    const interpolate = (from: number, to: number) => from + (to - from) * travel;
    const smooth = (t: number) => t * t * (3 - 2 * t);
    const enter = smooth(clamp01(current.age / edge));
    const leave = smooth(clamp01((ms - end + edge) / exitWindow));
    const slideAngle = (rail: number) => Math.min(.32, short * .16 / rail) * Math.min(1, motion);
    const slide = slideAngle(current.rail) * (enter - 1 + leave);
    const landing = upcoming.cursor - slideAngle(upcoming.rail);
    const departure = current.pointer + slide;
    const targetPointer = interpolate(departure, landing);
    const targetRail = interpolate(current.rail, upcoming.rail);
    const cameraLead = -interpolate(slide, -slideAngle(upcoming.rail)) * .5;

    /* 逐帧弹簧积分：dt 夹在 1/120–1/30，掉帧时不会把镜头甩出去。 */
    const dt = Math.min(1 / 30, Math.max(1 / 120, lastFrameAt ? (now - lastFrameAt) / 1000 : 1 / 60));
    lastFrameAt = now;
    dialSpin += dt * .06 * motion * (playing ? 1 : 0);
    const bob = Math.min(1.5, motion * Math.min(1.5, Math.max(0, settings.cameraDrift)));
    const cameraElasticity = Math.min(2, Math.max(.2, settings.cameraElasticity));
    const cameraDamping = Math.min(2, Math.max(.5, settings.cameraDamping));
    const pointerElasticity = Math.min(2, Math.max(.3, settings.pointerElasticity));
    const seeking = lastMs >= 0 && (ms < lastMs - 250 || ms > lastMs + 600);
    if (!camReady || seeking) {
      pointerSmooth = targetPointer;
      pointerVelocity = 0;
      camAngle = targetPointer + dialSpin + cameraLead;
      camAngleVelocity = 0;
      camRail = targetRail;
      camRailVelocity = 0;
      camScale = targetScale;
      camScaleVelocity = 0;
      camBank = .065 * Math.sin(camAngle) * bob;
      camBankVelocity = 0;
      camReady = true;
    } else {
      pointerVelocity += (13 * pointerElasticity * (targetPointer - pointerSmooth) - .86 * pointerVelocity) * dt;
      pointerSmooth += pointerVelocity * dt;
      const angleTarget = pointerSmooth + dialSpin + cameraLead;
      camAngleVelocity += (5.2 * cameraElasticity * (angleTarget - camAngle) - .9 * cameraDamping * camAngleVelocity) * dt;
      camAngle += camAngleVelocity * dt;
      camRailVelocity += (4.2 * cameraElasticity * (targetRail - camRail) - .92 * cameraDamping * camRailVelocity) * dt;
      camRail += camRailVelocity * dt;
      camScaleVelocity += (5.5 * cameraElasticity * (targetScale - camScale) - .9 * cameraDamping * camScaleVelocity) * dt;
      camScale += camScaleVelocity * dt;
      const bankTarget = .065 * Math.sin(camAngle) * bob;
      camBankVelocity += (3 * cameraElasticity * (bankTarget - camBank) - .85 * cameraDamping * camBankVelocity) * dt;
      camBank += camBankVelocity * dt;
    }
    lastMs = ms;

    const pointer = pointerSmooth;
    const rail = targetRail;
    const cameraX = camRail * Math.sin(camAngle);
    const cameraY = -camRail * Math.cos(camAngle);
    ctx.save();
    // Roll with the tangent; a small bounded bank and lateral drift keep
    // the tracked word legible while revealing different parts of the dial.
    ctx.translate(width * (.5 + .045 * Math.sin(camAngle) * bob), height * .44);
    ctx.scale(camScale, camScale);
    ctx.rotate(camBank - camAngle);
    ctx.translate(-cameraX, -cameraY);
    ctx.rotate(dialSpin);
    const {localPhase, chars, letter, font, size, widths, fit} = current;
    if (letterIndex !== index || seeking) {
      letterSmooth = letter;
      letterIndex = index;
    } else {
      // 逐字点亮也做短平滑，避免整词在 cue 起点一起“啪”地变色。
      letterSmooth += (letter - letterSmooth) * (1 - Math.exp(-dt * 18));
    }
    let cursor = current.cursor + slide;
    ctx.save();
    ctx.scale(radius, radius);
    ensureDialCache(radius);
    ctx.globalAlpha = settings.lineAlpha;
    ctx.drawImage(dialCache, -DIAL_EXTENT, -DIAL_EXTENT, DIAL_EXTENT * 2, DIAL_EXTENT * 2);
    ctx.restore();
    const seconds = Math.max(0, ms) / 1000;
    drawRegister(ctx, -radius * .12, radius * .05, radius * .097, seconds * Math.PI / 30);
    drawRegister(ctx, radius * .097, -radius * .105, radius * .08, localPhase * Math.PI * 2);
    drawHand(ctx, pointer + 2.5, radius * .48, '#836744');
    drawHand(ctx, pointer, rail - interpolate(size, upcoming.size) * .53, '#563723');
    ctx.beginPath();
    ctx.arc(0, 0, radius * .044, 0, 2 * Math.PI);
    ctx.fillStyle = '#eee3cc';
    ctx.fill();
    ctx.strokeStyle = '#563723';
    ctx.stroke();
    for (const r of [.034, .025, .014]) {
      ctx.beginPath();
      ctx.arc(0, 0, radius * r, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.font = size + 'px' + font;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    const stagger = .48;
    chars.forEach((ch, i) => {
      const step = widths[i] * fit / current.rail;
      const order = i / Math.max(1, chars.length - 1);
      const inAlpha = smooth(clamp01((enter - order * stagger) / (1 - stagger)));
      const outAlpha = smooth(clamp01((leave - order * stagger) / (1 - stagger)));
      const lit = clamp01(letterSmooth - i);
      const litEase = smooth(lit);
      const inOffset = (1 - inAlpha) * size * .55;
      const outOffset = outAlpha * size * .30;
      const charScale = .92 + .08 * inAlpha - .03 * outAlpha + .035 * litEase;
      ctx.save();
      ctx.globalAlpha = inAlpha * (1 - outAlpha);
      ctx.rotate(cursor + step / 2);
      ctx.translate(0, -current.rail + outOffset - inOffset);
      ctx.scale(charScale, charScale);
      // 只给正在点亮的那个字加柔光，整行发光会拖帧。
      if (lit > .001 && lit < .999) {
        ctx.shadowColor = 'rgba(122,78,42,.38)';
        ctx.shadowBlur = size * .22;
      }
      const r = Math.round(119 + (44 - 119) * litEase);
      const g = Math.round(105 + (29 - 105) * litEase);
      const b = Math.round(90 + (18 - 90) * litEase);
      ctx.fillStyle = `rgb(${r} ${g} ${b})`;
      ctx.fillText(ch, 0, 0);
      ctx.restore();
      cursor += step;
    });
    ctx.restore();
    const caption = line ? line.translation : song?.artist;
    if (caption && settings.showTranslation) {
      ctx.save();
      ctx.globalAlpha = easeOut(Math.min((ms - start) / edge, (end - ms) / edge));
      ctx.textAlign = 'center';
      ctx.font = Math.max(13, short * .028) + 'px "Songti SC","SimSun",serif';
      ctx.fillStyle = '#675343';
      ctx.fillText(caption, width / 2, height * .965, width * .76);
      ctx.restore();
    }
    if (!painted) {
      painted = true;
      root.classList.add('is-ready', 'is-painted', 'is-content');
    }
  };

  const loop = (): void => {
    if (disposed || !active) return;
    draw(performance.now());
    raf = window.requestAnimationFrame(loop);
  };

  const start = (): void => {
    if (raf) return;
    syncPlayer();
    resize();
    lastFrameAt = 0;
    lastMs = -1;
    camReady = false;
    letterIndex = -1;
    raf = window.requestAnimationFrame(loop);
  };
  const stop = (): void => {
    if (raf) {
      window.cancelAnimationFrame(raf);
      raf = 0;
    }
  };

  const onSettings = (): void => {
    if (preview) return;
    settings = shijianSettings();
    resize();
    if (active) draw(performance.now());
  };
  if (!preview) window.addEventListener(SHIJIAN_SETTINGS_EVENT, onSettings);

  const teardown = (): void => {
    teardownTimer = 0;
    if (active) return;
    painted = false;
    root.classList.remove('is-ready', 'is-painted', 'is-content');
    if (ctx) {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    }
  };

  resize();

  return {
    root,
    setMode() {},
    setSong(next: LumiereSongInput | null) {
      lanes.length = 0;
      song = next;
      lastMs = -1;
      camReady = false;
      dialSpin = 0;
      letterIndex = -1;
      letterSmooth = 0;
      if (active) draw(performance.now());
    },
    activate() {
      if (disposed) return;
      active = true;
      root.classList.add('is-on');
      if (teardownTimer) {
        window.clearTimeout(teardownTimer);
        teardownTimer = 0;
      }
      start();
    },
    deactivate() {
      active = false;
      stop();
      root.classList.remove('is-on');
      if (!teardownTimer) teardownTimer = window.setTimeout(teardown, TEARDOWN_MS);
    },
    pulse() {},
    applyTextSettings() {},
    setTheme(_theme: Theme | null) {
      // 复刻图是单色线稿，不跟主题色走。
    },
    dispose() {
      disposed = true;
      active = false;
      stop();
      if (teardownTimer) window.clearTimeout(teardownTimer);
      teardownTimer = 0;
      window.removeEventListener(SHIJIAN_SETTINGS_EVENT, onSettings);
      unsubscribe();
      sizeObserver.disconnect();
      root.remove();
    },
  };
}
