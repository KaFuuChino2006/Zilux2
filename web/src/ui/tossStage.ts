import { lyricFontStack } from './lyricFont';
import { isLyricEffectTransparent, onLyricEffectTransparency } from './lyricTransparency';
import { TossFace, mixTossColor, type TossLook } from './tossFace';
import { readTossSettings, tossEvent, tossKey, tossMetal, type TossSettings } from './tossSettings';
export type TossLine = {
  songCard?: boolean;
  text: string;
  timeMs: number;
  durationMs: number;
  words: readonly { text: string; startMs: number; endMs: number; spaceBefore?: boolean; synthetic?: boolean }[];
};

type Pose = { x: number; y: number; angle: number };
type Flight = Pose & { time: number; vx: number; vy: number; spin: number };
type Sample = { x: number; y: number; time: number };
type Token = { text: string; start: number; end: number; gap: boolean };
type Arc = { from: number; to: number; spin: number; tilt: number; jitter: number; launch: number; land: number };
type Glyph = Token & {
  el: HTMLSpanElement;
  pose: Pose;
  flight?: Flight;
  last?: Sample;
  kick?: Omit<Flight, 'angle' | 'spin'>;
  face?: TossFace;
  paintedAt?: number;
  width: number;
  x: number;
  top: number;
  rowOffset: number;
  arc: Arc;
  size: number;
  scale: number;
  row: number;
  spreadX: number;
  lean: number;
};
const fallWindow = 740;
type Timing = { start: number; end: number; spread: number };
type Phrase = Timing & {
  glyphs: Glyph[];
  groupPeak?: number;
  exchange: number;
  sustained?: [number, number];
};
type Grab = { glyph: Glyph; id: number; dx: number; dy: number; history: Sample[] };
const clamp = (x: number, min: number, max: number) => Math.max(min, Math.min(max, x));
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const asian = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

// 中文按字，拉丁字母保留完整单词。逐词时间可能把一个英文单词拆成多个音节。
export function tossTokens(line: TossLine, end: number): Token[] {
  const tokens: Token[] = [];
  const timed = line.words.some(w => !w.synthetic && w.endMs > w.startMs);
  const words = timed ? line.words : [{ text: line.text, startMs: line.timeMs, endMs: end }];
  let gap = false;
  for (const word of words) {
    const parts = Array.from(graphemes.segment(word.text), part => part.segment);
    const length = parts.filter(ch => ch.trim()).length;
    const step = (word.endMs - word.startMs) / Math.max(1, length);
    let start = word.startMs;
    gap ||= !!word.spaceBefore;
    for (const ch of parts) {
      if (!ch.trim()) { gap = true; continue; }
      const prev = tokens[tokens.length - 1];
      if (prev && !gap && ((!asian.test(ch) && !asian.test(prev.text)) || /^[，。、！？：；,.!?…]$/u.test(ch))) {
        prev.text += ch;
        prev.end = start + step;
      } else {
        tokens.push({ text: ch, start, end: start + step, gap });
      }
      start += step;
      gap = false;
    }
  }
  return tokens;
}

// 同一句在暂停、跳转和窗口重排后保留原来的动作。四种节奏按组洗牌，避免连续重复。
const sessionSeed = Math.floor(Math.random() * 2147483646);
const moves = ['wave', 'fan', 'duet', 'lift'] as const;
export function tossPlan(text: string, start: number, index: number, count: number, seed = sessionSeed) {
  let state = seed + Math.round(start) + index * 1013;
  for (const ch of text) state = (state * 31 + ch.codePointAt(0)!) % 2147483647;
  state = Math.abs(state) || 1;
  const random = () => (state = state * 48271 % 2147483647) / 2147483647;
  const side = random() < .5 ? -1 : 1;
  const slot = (index + seed) % 4;
  const swap = ((Math.floor((index + seed) / 4) * 16807 + seed) % 13) < 6;
  const style = moves[swap ? slot ^ 2 : slot];
  const crest = (style === 'lift' ? .25 : style === 'duet' ? .37 : .31) + random() * .065;
  const sweep = side * (.056 + .052 * random());
  const arcs = Array.from({ length: count }, (_, i) => {
    const u = count <= 1 ? .5 : i / (count - 1);
    const jitter = .05 * (random() - .5);
    const tilt = (random() - .5) * .034;
    const spin = style === 'fan' ? (u - .5) * .32 : side * (.075 + .07 * random());
    return { jitter, tilt, spin, from: 0, to: 0, launch: 0, land: 0 };
  });
  return { style, crest, side, sweep, arcs };
}

// 底边的每个位置都有自己的起抛时刻。
export function handoff(plan: ReturnType<typeof tossPlan>, x: number) {
  const u = clamp(x, 0, 1) - .5;
  switch (plan.style) {
    case 'wave': return u * plan.side;
    case 'fan': return Math.abs(u) * 1.65 - .38;
    case 'duet': return -.29;
    case 'lift': return .095 * Math.sin(u * 2 * Math.PI) * plan.side;
  }
}

// 把较长的演唱时间留在弧顶。上下两段的速度在衔接处连续，在顶点仅一瞬为零。
// 每个字从视口外以最大速度向上穿过底边，离场继续重力下落，不缩放、不淡入。
export function tossPose(x: number, top: number, bottom: number, arc: Arc, phase: number, edgeSpan = 1): Pose {
  const p = Math.abs(phase);
  const edge = Math.max(0, 1 + (p - 1) / edgeSpan);
  const drop = .27 * p * p + .73 * edge * edge;
  const target = phase < 0 ? arc.from : arc.to;
  return {
    x: x + (target - x) * p * p,
    y: top + (bottom - top) * drop,
    angle: arc.tilt + arc.spin * phase,
  };
}

export function releasedPose(flight: Flight, time: number, height: number): Pose {
  const dt = Math.max(0, time - flight.time) / 1000;
  return {
    x: flight.x + flight.vx * dt,
    y: flight.y + flight.vy * dt + height * 1.25 * dt * dt,
    angle: flight.angle + flight.spin * dt,
  };
}

function timing(line: TossLine): Timing {
  const start = line.timeMs;
  const last = line.words[line.words.length - 1];
  const span = Math.max(200, line.durationMs);
  // 有逐字时间时以尾音为准，纯行歌词用这一行的完整显示时长。
  const duration = !line.songCard && last && !last.synthetic && last.endMs > start
    ? Math.max(200, last.endMs - start) : span;
  const spread = clamp(duration * .25, 240, 540);
  return { start, end: start + duration, spread };
}

type Layout = 'impact' | 'answer' | 'solo' | 'ribbon' | 'stairs' | 'echo';
type Cue = { kind: Layout; held: number; repeated: boolean };

// 先看歌词结构，再选构图。只在换歌词时做一次，跳播不用重演之前的句子。
export function arrangeToss(lines: readonly TossLine[], seed = sessionSeed): Cue[] {
  const heard = new Set<string>();
  const score: Cue[] = [];
  for (const [i, line] of lines.entries()) {
    const text = line.text.trim();
    const key = text.toLowerCase().replace(/[\s\p{P}]/gu, '');
    const repeated = !!key && heard.has(key);
    heard.add(key);
    const n = text.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]|[\p{Script=Latin}\p{N}’']+/gu)?.length || 1;
    const span = timing(line).end - line.timeMs;
    let held = -1, duration = Math.max(610, span / n * 1.62);
    for (const word of line.words) {
      if (!word.synthetic && word.endMs - word.startMs > duration) {
        held = word.startMs;
        duration = word.endMs - word.startMs;
      }
    }
    const short = n <= 3 && key.length <= 13;
    const previous = score[i - 1]?.kind;
    const earlier = score[i - 2]?.kind;
    const choices: Layout[] = [];
    if (repeated) choices.push('echo');
    if (held !== -1 && !short) choices.push('solo');
    if (short || span < 1200) choices.push('impact', 'echo');
    if (n >= 10 || (n >= 6 && span / n < 190)) choices.push('stairs', 'answer');
    if (/[，,。！？!?、]/u.test(text.slice(1, -1))) choices.push('answer');
    if (span > 3600 && !short) choices.push('ribbon');
    // 同样长的连续歌词也要有大小、疏密和方向的变化。
    const pool: Layout[] = ['answer', 'ribbon', 'solo', 'stairs', 'impact'];
    const offset = (seed + i * 3 + key.length) % pool.length;
    choices.push(...pool.slice(offset), ...pool.slice(0, offset));
    const kind = choices.find(k => k !== previous && k !== earlier && (k !== 'stairs' || n >= 6)
      && (k !== 'solo' || n >= 3) && (k !== 'answer' || n >= 4)) ?? 'ribbon';
    score.push({ kind, held, repeated });
  }
  return score;
}

// 在换气、标点、词间优先断开，兼顾每行的实测宽度。
function splitRows(glyphs: Glyph[], parts: number, ratio = 1 / parts): Glyph[][] {
  if (parts < 2 || glyphs.length < parts) return [glyphs];
  const total = glyphs.reduce((sum, g) => sum + g.width, 0);
  let split = 1, best = Infinity, left = 0;
  for (let i = 1; i <= glyphs.length - parts + 1; i++) {
    const a = glyphs[i-1], b = glyphs[i];
    left += a.width;
    const breath = /[，、,。？！!?…]$/u.test(a.text) || b.start - a.end > 170;
    const cost = Math.abs(left / total - ratio) - (breath ? .21 : b.gap ? .05 : 0);
    if (cost < best) { split = i; best = cost; }
  }
  return [glyphs.slice(0, split), ...splitRows(glyphs.slice(split), parts - 1)];
}

const smooth = (x: number) => {
  const u = clamp(x, 0, 1);
  return u * u * (3 - 2 * u);
};

type Body = {
  g: Glyph; held: boolean; zoom: number; turn: number; phase: number; singing: number; fall: number;
  rx: number; ry: number; c: number; s: number; ox: number; oy: number; invMass: number;
  originX: number; originY: number;
};

// 受力后的偏移随歌曲时间衰减，原来的播放轨迹和字形尺寸都不变。
function recoil(g: Glyph, time: number) {
  if (!g.kick) return;
  const dt = Math.max(0, time - g.kick.time) / 1000;
  if (dt >= .85) { g.kick = undefined; return; }
  const k = Math.exp(-9 * dt);
  g.pose.x += k * (g.kick.x * (1 + 9*dt) + dt * g.kick.vx);
  g.pose.y += k * (g.kick.y * (1 + 9*dt) + dt * g.kick.vy);
}

function transfer(b: Body, time: number, height: number, vx: number, vy: number) {
  const { g } = b;
  if (b.held) return;
  const f = g.flight;
  if (f) {
    const dt = (time - f.time) / 1000;
    g.flight = { ...g.pose, time, vx: f.vx + vx, vy: f.vy + 2.5 * height * dt + vy,
      spin: clamp(f.spin + vx / height, -5, 5) };
  } else {
    const k = Math.min(1, g.size * 9 / Math.max(1, Math.hypot(vx, vy)));
    g.kick = { time, x: g.pose.x - b.originX, y: g.pose.y - b.originY, vx: vx*k, vy: vy*k };
  }
}

// 两个随字面转动的矩形在各自两条轴上的投影都相交才接触。
// 手势额外计算两帧之间第一次接触的时刻，避免快速甩动穿过邻字。
function contact(a: Body, b: Body, time: number, height: number, sweep: boolean, bounce = 1) {
  const A = a.g, B = b.g, p = A.pose, q = B.pose;
  const dx = q.x - p.x + b.ox - a.ox, dy = q.y - p.y + b.oy - a.oy;
  const prevA = A.last, prevB = B.last;
  const dt = prevA && prevB && prevA.time === prevB.time ? (time-prevA.time)/1000 : 0;
  const moving = a.held || b.held || A.flight || B.flight || A.kick || B.kick;
  const trace = sweep && moving && dt > 0 && dt < .14;
  const reach = a.rx + a.ry + b.rx + b.ry;
  if (!trace && (Math.abs(dx) > reach || Math.abs(dy) > reach)) return;
  const mx = trace ? (q.x-prevB!.x) - (p.x-prevA!.x) : 0;
  const my = trace ? (q.y-prevB!.y) - (p.y-prevA!.y) : 0;
  let enter = 0, leave = 1, nx = 0, ny = 0, depth = Infinity;
  for (let i = 0; i < 4; i++) {
    const box = i < 2 ? a : b;
    const x = i%2 ? -box.s : box.c, y = i%2 ? box.c : box.s;
    const r = a.rx*Math.abs(x*a.c+y*a.s) + a.ry*Math.abs(y*a.c-x*a.s)
            + b.rx*Math.abs(x*b.c+y*b.s) + b.ry*Math.abs(y*b.c-x*b.s);
    const d = dx*x + dy*y, v = mx*x + my*y;
    const overlap = r - Math.abs(d);
    if (trace && Math.abs(v) > .0001) {
      const sign = v < 0 ? 1 : -1;
      const first = 1 + (sign*r-d)/v;
      leave = Math.min(leave, 1 + (-sign*r-d)/v);
      if (first > enter) {
        enter = first; nx = x*sign; ny = y*sign;
        depth = r - d*sign;
      }
      if (enter > leave) return;
    } else if (overlap <= 0) return;
    if (enter === 0 && overlap < depth) {
      const sign = d < 0 ? -1 : 1;
      nx = x*sign; ny = y*sign; depth = overlap;
    }
  }
  if (depth <= 0) return;
  const share = a.invMass / (a.invMass + b.invMass);
  p.x -= nx*depth*share; p.y -= ny*depth*share;
  q.x += nx*depth*(1-share); q.y += ny*depth*(1-share);
  if (!trace) return;
  const speed = -(mx*nx + my*ny)/dt;
  const impulse = speed > .35*Math.min(A.size,B.size) ? speed*1.44*bounce : 0;
  if (!impulse && !a.held && !b.held && !A.flight && !B.flight) return;
  transfer(a,time,height,-nx*impulse*share,-ny*impulse*share);
  transfer(b,time,height,nx*impulse*(1-share),ny*impulse*(1-share));
}

function interact(bodies: Body[], time: number, height: number, bounce = 1) {
  // 解散后各笔画已独立运动，原字框不再挡住下一句。
  const solid = bodies.filter(b => b.fall === 0);
  if (!solid.some(b => b.held || b.g.flight || b.g.kick)) return;
  for (let pass = 0; pass < 4; pass++) {
    for (let i = 0; i < solid.length; i++) {
      for (let j = i + 1; j < solid.length; j++) {
        contact(solid[i], solid[j], time, height, pass === 0, bounce);
      }
    }
  }
}

export class TossStage {
  private score: Cue[] = [];
  private coverTint = '';
  private coverUrl = '';
  private fontsChanged = false;
  private readonly onFontsLoaded = () => { this.fontsChanged = true; };
  private readonly settings: TossSettings;
  private readonly liveSettings: boolean;
  private settingsKey = '';
  private layoutKey = '';
  private metal = tossMetal(0);
  private readonly backdrop = document.createElement('div');
  private readonly shade = document.createElement('div');
  private readonly trail = document.createElement('canvas');
  private readonly reduced = matchMedia('(prefers-reduced-motion: reduce)');
  private readonly backdropLayers: HTMLDivElement[] = [];
  private backdropIndex = 0;
  private readonly onSettings = () => this.reloadSettings();
  private readonly offTransparency: () => void;
  private readonly onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === tossKey) this.reloadSettings();
  };
  readonly root = document.createElement('div');
  private lines?: readonly TossLine[];
  private phrases = new Map<number, Phrase>();
  private grab?: Grab;
  private width = 0;
  private height = 0;
  private time = NaN;
  private playing = false;
  private revision = 0;
  private first = 0;

  constructor(draft?: TossSettings) {
    this.settings = draft ?? readTossSettings();
    this.liveSettings = !draft;
    this.root.className = 'lyrics-stage is-toss';
    this.backdrop.className = 'toss-backdrop';
    this.backdrop.setAttribute('aria-hidden', 'true');
    this.shade.className = 'toss-shade';
    this.shade.setAttribute('aria-hidden', 'true');
    for (let i = 0; i < 2; i++) {
      const layer = document.createElement('div');
      layer.className = 'toss-backdrop-layer';
      this.backdrop.append(layer);
      this.backdropLayers.push(layer);
    }
    this.trail.className = 'toss-trail';
    this.trail.setAttribute('aria-hidden', 'true');
    this.root.append(this.backdrop, this.shade, this.trail);
    this.root.addEventListener('pointerdown', e => this.pick(e));
    this.root.addEventListener('pointermove', e => this.move(e));
    for (const name of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) {
      this.root.addEventListener(name, e => {
        if (this.grab?.id !== e.pointerId) return;
        if (name === 'pointerup') this.move(e);
        this.release(name === 'pointerup');
      });
    }
    document.fonts.addEventListener('loadingdone', this.onFontsLoaded);
    if (!draft) {
      window.addEventListener(tossEvent, this.onSettings);
      window.addEventListener('storage', this.onStorage);
    }
    this.syncSettings();
    this.syncTransparency();
    this.offTransparency = onLyricEffectTransparency((id) => {
      if (id === 'toss') this.syncTransparency();
    });
  }

  /**
   * 透明背景模式：独立覆盖类，只隐藏效果自绘的 .toss-backdrop / .toss-shade，
   * 不修改用户的 backdrop/滤镜设置，也不挂 is-bg-off（那个类会连带隐藏页面壁纸层）。
   */
  private syncTransparency(): boolean {
    const on = isLyricEffectTransparent('toss');
    this.root.classList.toggle('is-lyric-transparent', on);
    const host = this.root.parentElement;
    if (host?.classList.contains('ts-preview-stage')) host.classList.toggle('is-lyric-transparent', on);
    return on;
  }

  activate() {
    this.root.classList.add('is-on');
    this.syncTransparency();
  }

  deactivate() {
    if (!this.root.classList.contains('is-on')) return;
    this.root.classList.remove('is-on', 'is-ready', 'is-painted', 'is-content', 'is-playing');
    this.lines = undefined;
    this.score = [];
    this.refreshFont();
  }

  dispose() {
    this.deactivate();
    document.fonts.removeEventListener('loadingdone', this.onFontsLoaded);
    window.removeEventListener(tossEvent, this.onSettings);
    window.removeEventListener('storage', this.onStorage);
    this.offTransparency();
    const host = this.root.parentElement;
    if (host?.classList.contains('ts-preview-stage')) host.classList.remove('is-lyric-transparent');
    this.root.classList.remove('is-lyric-transparent');
    this.root.remove();
  }

  /** 同文档改写共享设置（如直播输出转发主窗参数）不会触发 storage 事件：由宿主通知重读。 */
  refreshSharedStyle(): void {
    if (this.liveSettings) this.reloadSettings();
  }

  private reloadSettings() {
    Object.assign(this.settings, readTossSettings());
  }

  private syncSettings(): boolean {
    const s = this.settings;
    const key = [
      s.backdrop, s.style, s.followCover, s.rows, s.scatterOn, s.drag, s.collide, s.trail,
      s.size, s.spacing, s.float, s.sway, s.scatter, s.bounce,
      s.flow, s.flowSpeed, s.shine, s.relief, s.glow, s.irid,
      s.bgBlur, s.bgBright, s.bgDim,
    ].join('|');
    if (key === this.settingsKey) return false;
    this.settingsKey = key;
    this.applySettings();
    return true;
  }

  private applySettings() {
    const s = this.settings;
    this.metal = tossMetal(s.style);
    this.root.style.setProperty('--toss-bg-blur', `${s.bgBlur}px`);
    this.root.style.setProperty('--toss-bg-bright', String(s.bgBright / 100));
    this.root.style.setProperty('--toss-bg-dim', String(s.bgDim / 100));
    this.root.classList.toggle('is-bg-off', s.backdrop !== 0);
    this.root.classList.toggle('is-drag-off', s.drag === 0);
    const layout = `${s.style}|${s.size}|${s.spacing}|${s.rows}`;
    if (layout === this.layoutKey) return;
    const relayout = this.layoutKey !== '';
    this.layoutKey = layout;
    if (relayout) this.refreshFont();
  }

  private buildLook(): TossLook {
    const s = this.settings;
    const metal = this.metal;
    const accent = s.followCover && this.coverTint
      ? mixTossColor(metal.accent, mixTossColor('#ffffff', this.coverTint, .62), .82)
      : metal.accent;
    return {
      flow: s.flow / 100,
      flowSpeed: s.flowSpeed / 100,
      shine: s.shine / 100,
      relief: s.relief / 100,
      glow: s.glow / 100,
      irid: s.irid / 100,
      accent,
      scatter: s.scatter / 100,
    };
  }

  private setBackdrop(url: string) {
    if (url === this.coverUrl) return;
    this.coverUrl = url;
    const layers = this.backdropLayers;
    if (!url) {
      for (const layer of layers) {
        layer.classList.remove('is-on');
        layer.style.backgroundImage = 'none';
      }
      this.backdropIndex = 0;
      return;
    }
    const next = layers[1 - this.backdropIndex];
    next.style.backgroundImage = `url("${url.replace(/"/g, '%22')}")`;
    next.classList.add('is-on');
    layers[this.backdropIndex].classList.remove('is-on');
    this.backdropIndex = 1 - this.backdropIndex;
  }

  refreshFont = () => {
    this.fontsChanged = false;
    this.release(false);
    this.phrases.clear();
    this.root.replaceChildren(this.backdrop, this.shade, this.trail);
    this.trail.width = 1;
    this.trail.height = 1;
    this.time = NaN;
  };

  private layout(line: TossLine, index: number, cue: Timing): Phrase {
    const tokens = tossTokens(line, cue.end);
    const plan = tossPlan(line.text, line.timeMs, index, tokens.length);
    const { kind, held, repeated } = this.score[index];
    const W = this.width, H = this.height;
    const duration = cue.end - cue.start;
    const font = lyricFontStack('"Segoe UI Variable Display", "Segoe UI", "Source Han Sans CN Medium", "PingFang SC", "Microsoft YaHei UI", "Zilux2 Sans SC", sans-serif', line.text, 'toss');
    const settings = this.settings;
    const base = Math.min(H * .16, W * .19) * (settings.size / 100);
    const spacingScale = settings.spacing / 100;
    const glyphs: Glyph[] = tokens.map((token, i) => {
      const el = document.createElement('span');
      el.className = 'toss-word';
      el.style.fontFamily = font;
      el.style.fontSize = base + 'px';
      el.style.fontWeight = repeated || kind === 'impact' ? '700' : '600';
      el.textContent = token.text;
      return { ...token, el, arc: plan.arcs[i], width: 0, x: 0, top: 0,
        rowOffset: 0, size: 0, scale: 0, spreadX: 0, row: 0, lean: 0,
        pose: { x: 0, y: 0, angle: 0 } };
    });
    this.root.append(...glyphs.map(g => g.el));
    for (const g of glyphs) g.width = Math.max(1, g.el.offsetWidth);
    const length = glyphs.reduce((sum, g) => sum + g.width / base, 0);
    const compact = length <= 4.3;
    const breath = glyphs.some((g, i) => i > 0 &&
      (g.start - glyphs[i - 1].end >= 180 || /[，、,。？！!?…]$/u.test(glyphs[i - 1].text)));
    // 优先保留语义单元。只在有停顿或行宽不足时分行，字面大小按整行确定。
    const autoTwo = glyphs.length >= 3 && (length > Math.max(5, W / H * 6.65) ||
      (duration > 1600 && !compact && length > 7 && breath));
    const two = settings.rows === 2 ? glyphs.length >= 2 : settings.rows === 1 ? false : autoTwo;
    const rows = splitRows(glyphs, two ? 2 : 1, .5);
    const second = rows[1]?.[0];
    const exchange = second ? clamp(second.start, cue.start + .28 * duration, cue.start + .73 * duration) : 0;
    const spans = rows.map(row => {
      const spacing = (compact ? .10 : kind === 'ribbon' ? .086 : .064) * spacingScale;
      const gap = (g: Glyph) => base * (g.gap ? .275 * spacingScale : spacing);
      const raw = row.reduce((n, g, i) => n + g.width + (i ? gap(g) : 0), 0);
      const maxHeight = compact ? .175 : two ? .107 : repeated ? .135 : .12;
      const scale = Math.min(H * maxHeight * settings.size / 100 / base, W * (two ? .74 : .80) / Math.max(1, raw));
      return { gap, scale, width: raw * scale };
    });
    if (two) {
      const shared = Math.min(...spans.map(s => s.scale));
      for (const span of spans) {
        span.width *= shared / span.scale;
        span.scale = shared;
      }
    }

    rows.forEach((row, r) => {
      const { gap, scale, width } = spans[r];
      const direction = plan.side * (r ? -1 : 1);
      const align = two ? (r ? .53 : .47) : .5;
      const left = (W - width) * align;
      const center = left + width / 2;
      const wind = clamp(W * Math.abs(plan.sweep) * direction, -(W - left - width) * .75, left * .75);
      const baseline = two ? (r ? .539 : .354) : .441 + (plan.crest - .34) * .17;
      const stagger = r ? Math.min(240, (exchange - cue.start) * .4) : 0;
      let x = left;
      row.forEach((g, i) => {
        if (i) x += gap(g) * scale;
        g.scale = scale;
        g.size = base * scale;
        const margin = g.width * scale / 2;
        g.x = x + margin;
        x += margin * 2;
        const u = (g.x - center) / Math.max(1, width);
        g.row = r;
        g.lean = direction * (.32 + .2 * u);
        // 拖音、复唱时，整行以中心为轴舒展。句尾收拢，原有阅读顺序不变。
        const opening = compact ? .12 : repeated ? .065 : .038;
        g.spreadX = u * Math.min(width * opening, W * .055);
        const arc = g.arc;
        const aspect = Math.max(1, g.width / base);
        g.top = H * baseline + g.size * (two ? .24 : .48) * u*u;
        arc.from = clamp(g.x - wind - width * u * .045, margin, W - margin);
        arc.to = clamp(g.x + wind, margin, W - margin);
        arc.tilt = 0;
        arc.spin *= .34 / aspect;
        // 两行各自从底边抛起，唱完前保持完整，不因下一句的起抛而提前退场。
        const launch = clamp(.78 - .36 * handoff(plan, arc.from / W) - arc.jitter, .58, 1);
        arc.launch = cue.start - Math.max(cue.spread * .42, cue.spread * launch - stagger);
        arc.land = cue.end;
      });
    });
    const note = held < 0 ? undefined : line.words.find(word => word.startMs === held);
    const phrase: Phrase = { ...cue, glyphs, exchange, sustained: note && [note.startMs, note.endMs] };
    if (two) {
      const fall = Math.max(...glyphs.map(g => H + g.size * .9 - g.top));
      for (const g of glyphs) {
        g.rowOffset = fall + g.top - H - g.size * .9;
      }
      phrase.groupPeak = cue.start + duration * .48;
    }
    for (const [i, g] of glyphs.entries()) {
      try {
        g.face = new TossFace(g.el, g.text, base, g.size, g.width, index * .73 + i * 1.45, this.metal);
      } catch {
        // 画布资源不足或超长单词时沿用排版好的原字。
        g.el.classList.remove('has-face');
      }
    }
    return phrase;
  }

  update(time: number, playing: boolean, lines: readonly TossLine[] | undefined, index: number, first: number,
         revision: number, coverTint = '', coverUrl = '') {
    this.syncTransparency();
    const w = this.root.clientWidth, h = this.root.clientHeight;
    if (!w || !h) return;
    let lookChanged = this.syncSettings();
    if (coverTint !== this.coverTint) {
      this.coverTint = coverTint;
      lookChanged = true;
    }
    if (coverUrl !== this.coverUrl) {
      this.setBackdrop(coverUrl);
      lookChanged = true;
    }
    if (lines !== this.lines) this.score = lines ? arrangeToss(lines) : [];
    if (lines !== this.lines || w !== this.width || h !== this.height || first !== this.first ||
        (this.fontsChanged && !this.grab && !Array.from(this.phrases.values()).some(p => p.glyphs.some(g => g.flight)))) {
      this.lines = lines;
      this.width = w;
      this.height = h;
      this.first = first;
      this.refreshFont();
    }
    if (revision !== this.revision || time < this.time - 80 || time > this.time + 450) {
      this.revision = revision;
      this.release(false);
      for (const phrase of this.phrases.values()) for (const g of phrase.glyphs) {
        g.flight = undefined;
        g.kick = undefined;
        g.last = undefined;
        g.paintedAt = undefined;
      }
    } else if (!lookChanged && this.time === time && playing === this.playing) return;
    this.time = time;
    this.playing = playing;
    this.root.classList.toggle('is-playing', playing);
    if (!playing && this.grab) this.release(false);
    if (!lines?.length) {
      this.root.classList.remove('is-content', 'is-painted');
      return;
    }
    const settings = this.settings;
    const look = this.buildLook();
    if (lookChanged || !this.root.style.getPropertyValue('--toss-accent'))
      this.root.style.setProperty('--toss-accent', look.accent);
    const quiet = this.reduced.matches;
    const scatterOn = !quiet && settings.scatterOn !== 0;
    const sway = quiet ? 0 : settings.sway / 100;
    const lift = (settings.float / 100 - 1) * h * .16;
    if (settings.drag === 0 && this.grab) this.release(false);
    // 二分定位由歌词页完成，仅挂载周围仍有可能入镜的句子。
    for (let i = Math.max(first, index - 3); i <= Math.min(index + 3, lines.length - 1); i++) {
      const line = lines[i];
      if (this.phrases.has(i) || !line.text.trim()) continue;
      const cue = timing(line);
      const next = lines[i+1]?.timeMs;
      if (next > cue.start + 120) cue.end = Math.min(cue.end, next);
      if (time >= cue.start - cue.spread && time <= cue.end + (scatterOn ? fallWindow : 280)) {
        this.phrases.set(i, this.layout(line, i, cue));
      }
    }
    const bodies: Body[] = [];
    for (const [i, phrase] of this.phrases) {
      const { start, end, glyphs, exchange, sustained } = phrase;
      const post = Math.max(0, time - end);
      const tail = scatterOn ? fallWindow : 280;
      const outside = time < start - phrase.spread || time > end + tail;
      const clock = Math.min(time, end);
      const fade = scatterOn ? 1 - smooth((post - 36) / 418) : 1 - smooth(post / 280);
      const cross = exchange ? smooth((clock - exchange + 340) / 720) : 0;
      const hold = sustained ? smooth((clock - sustained[0]) / 360) * smooth((sustained[1] + 130 - clock) / 360) : 0;
      let keep = !outside;
      for (const g of glyphs) {
        const held = this.grab?.glyph === g;
        const free = held || !!g.flight;
        const fall = free || !scatterOn ? 0 : post / 1000;
        const peak = phrase.groupPeak ?? start + (end - start) * .44;
        const approach = clamp((start - clock) / Math.max(1, start - g.arc.launch), 0, 1.2);
        const rising = clock < peak;
        const flightHalf = Math.max(1, rising ? peak - start : end - peak);
        const phase = quiet ? 0 : clock < start ? -.32 - .68 * approach :
          (clock - peak) / flightHalf * (rising ? .32 : .36);
        const { size, scale } = g;
        const edgeSpan = .68;
        const floor = h + size * .9 + g.rowOffset;
        const travel = smooth((1 - Math.abs(phase)) * 2.5);
        const enter = smooth((clock - g.start + 115) / 155);
        const singing = enter * smooth((g.end + 155 - clock) / 200);
        const front = exchange ? (g.row === 0 ? 1 - cross : cross) : 1;
        const sustainedWord = sustained && g.start >= sustained[0] && g.start < sustained[1];
        if (held) keep = true;
        else if (g.flight) {
          g.pose = releasedPose(g.flight, time, h);
          if (g.pose.y < h + size && time < g.flight.time + 3000) keep = true;
        } else {
          const arc = sway === 1 ? g.arc : {
            ...g.arc,
            from: g.x + (g.arc.from - g.x) * sway,
            to: g.x + (g.arc.to - g.x) * sway,
          };
          g.pose = tossPose(g.x, g.top - lift, floor, arc, phase, edgeSpan);
          // 从字间让出空间，气口处两行交换远近。弧顶仍保留横向速度。
          const open = smooth((phase + .88) / 1.65);
          g.pose.x += travel * (g.spreadX * sway * (open + .32 * hold) + w * g.lean * sway * phase * .115);
          if (!quiet) g.pose.y += travel * size * ((g.row ? .08 : -.08) * (1 - front) - .085 * singing);
        }
        const originX = g.pose.x, originY = g.pose.y;
        // 从尾音位置继续下落。每个字有自己的横向初速和角速度，重力相同。
        if (fall > 0) {
          const seed = g.arc.jitter * 160;
          g.pose.x += (.34 * (g.arc.to - g.x) + size * .75 * Math.sin(seed)) * fall * look.scatter;
          g.pose.y += h * fall * (.12 + .07 * Math.cos(seed) + 1.88 * fall);
          g.pose.angle += Math.sin(seed * 1.45) * fall * .88 * look.scatter;
        }
        if (!free) recoil(g, time);
        const visible = g.pose.y < h + size && g.pose.y > -size && (!outside || held || !!g.flight);
        g.el.style.visibility = visible ? 'visible' : 'hidden';
        if (!visible) { g.last = undefined; continue; }
        const hot = time >= g.start && time < g.end;
        const depth = free ? 0 : travel * (1 - front);
        const turn = free ? 0 : g.lean * sway * clamp(phase, -1, 1) ** 3;
        const zoom = scale * (1 - .045 * depth + (quiet || free ? 0 : .046 * singing));
        const intensity = (free || sustainedWord) ? 1 : 1 - .36 * hold;
        const dim = fall > 0 && lines[i + 1] && time >= lines[i + 1].timeMs
          ? 1 - .54 * smooth((time - Math.max(end, lines[i + 1].timeMs)) / 230) : 1;
        const reveal = quiet ? smooth((clock-start+110)/110) : smooth((clock-g.arc.launch)/Math.max(60,(start-g.arc.launch)*.72));
        const nextLine = lines[i+1]?.timeMs;
        const outgoing = nextLine > start && nextLine - end < 270 ? 1 - .85 * smooth((time-nextLine+158)/224) : 1;
        g.el.style.pointerEvents = post > 0 && !held ? 'none' : '';
        g.el.style.opacity = String(free ? 1 : (.53 + .29 * enter + .18 * singing) * (1 - .34 * depth) * intensity * dim * fade * reveal * outgoing);
        g.el.style.zIndex = held ? '5' : g.flight ? '4' : fall ? '0' : hot ? '3' : front > .5 ? '2' : '1';
        const box = g.face?.bounds;
        const unit = size * zoom / scale;
        const c = Math.cos(g.pose.angle), s = Math.sin(g.pose.angle);
        const rx = Math.max(1, box ? box.width*unit/2 : g.width*zoom*.47);
        const ry = Math.max(1, (box ? box.height*unit/2 : unit*.47) * Math.cos(turn));
        const ox = box ? (box.x*c - box.y*s)*unit : 0;
        const oy = box ? (box.y*c + box.x*s)*unit : 0;
        const invMass = held ? 0 : 1 / Math.max(rx*ry, unit*unit*.065);
        bodies.push({ g, zoom, turn, held, phase: clamp(phase, -1, 1), singing, fall, rx, ry, c, s,
          ox, oy, invMass, originX, originY });
      }
      if (!keep) {
        for (const g of glyphs) g.el.remove();
        this.phrases.delete(i);
      }
    }
    if (settings.collide !== 0) interact(bodies, time, h, settings.bounce / 100);
    this.drawTrail(this.phrases.get(index), time, look.accent, !quiet && !!settings.trail);
    for (const body of bodies) {
      const { g, held, phase, singing, turn, zoom, fall } = body;
      const { x, y, angle } = g.pose;
      g.last = { x, y, time };
      g.el.style.transform = `translate3d(${x}px,${y}px,0) translate(-50%,-50%) perspective(${g.size * 7}px) rotateX(${turn}rad) rotateZ(${angle}rad) scale(${zoom})`;
      const face = g.face;
      if (!face) continue;
      const scatter = fall > 0;
      const repaint = lookChanged || g.paintedAt === undefined || face.scattered !== scatter ||
        (!scatter && (Math.abs(g.paintedAt-time) >= 30 || held));
      if (repaint) {
        const arc = held ? 0 : g.flight ? clamp((g.flight.vy + 2.5*h*(time-g.flight.time)/1000)/h, -1, 1) : phase;
        const frameTime = scatter ? g.arc.land : time;
        const progress = clamp((frameTime - g.start) / Math.max(1, g.end - g.start), 0, 1);
        face.paint(frameTime, arc, singing, progress, scatter, look);
        g.paintedAt = time;
      }
      if (scatter) face.fall(fall, look.scatter);
    }
    this.root.classList.add('is-ready', 'is-content', 'is-painted');
  }

  // Sample the short luminous tail from the same clock as the syllables.
  // No particle history survives a seek or points across a line break.
  private drawTrail(phrase: Phrase | undefined, time: number, accent: string, enabled: boolean) {
    const canvas = this.trail;
    if (!enabled || !phrase || time < phrase.start || time >= phrase.end || this.grab) {
      canvas.hidden = true;
      return;
    }
    const { glyphs, end } = phrase;
    let i = glyphs.length - 1;
    while (i >= 0 && glyphs[i].start > time) i--;
    const a = glyphs[i], b = glyphs[i+1];
    if (!a || a.flight || time > a.end + 130) { canvas.hidden = true; return; }
    const jump = b && b.row === a.row && !b.flight && b.start - a.end < 130;
    const stop = jump ? b.start : Math.min(end, a.end);
    const duration = Math.max(1,stop - a.start);
    const t = clamp((time-a.start)/duration,0,1);
    const size = a.size;
    const radius = clamp(size*.032,1.6,5);
    const span = Math.min(size*1.25,a.width*a.scale*.66);
    const x0 = a.pose.x - span*.5, y0 = a.pose.y + size*.76;
    const x1 = jump ? b.pose.x - Math.min(b.size*1.25,b.width*b.scale*.66)*.5 : x0+span;
    const y1 = jump ? b.pose.y + b.size*.76 : y0;
    const arc = Math.min(size*.19,Math.abs(x1-x0)*.18);
    const x = (u: number) => x0+(x1-x0)*u;
    const y = (u: number) => y0+(y1-y0)*u-4*arc*u*(1-u);
    const pad = radius*8;
    const left = Math.min(x0,x1)-pad, top = Math.min(y0,y1)-pad-arc;
    const dpr = Math.min(2,window.devicePixelRatio || 1);
    const w = Math.ceil((Math.abs(x1-x0)+pad*2)*dpr/64)*64;
    const h = Math.ceil((Math.abs(y1-y0)+pad*2+arc)*dpr/64)*64;
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width=w; canvas.height=h;
      canvas.style.width=w/dpr+'px'; canvas.style.height=h/dpr+'px';
    }
    canvas.hidden = false;
    canvas.style.transform = 'translate3d('+left+'px,'+top+'px,0)';
    const g = canvas.getContext('2d');
    if (!g) return;
    g.setTransform(dpr,0,0,dpr,-left*dpr,-top*dpr);
    g.clearRect(left,top,w/dpr,h/dpr);
    const fade = smooth((time-phrase.start)/80)*(jump ? 1 : smooth((stop-time)/110));
    const tint = mixTossColor('#ffe5b4',accent,.36);
    g.lineCap='round';
    g.strokeStyle=tint;
    const trail = Math.min(t,155/duration,.78);
    for (let j=0;j<18;j++) {
      const f=j/18, u=t-(1-f)*trail;
      g.globalAlpha=fade*f*f*.88;
      g.lineWidth=radius*(.16+f*.62);
      g.beginPath();
      g.moveTo(x(u),y(u));
      g.lineTo(x(u+trail/18),y(u+trail/18));
      g.stroke();
    }
    g.globalAlpha=fade;
    const halo=g.createRadialGradient(x(t),y(t),0,x(t),y(t),pad);
    halo.addColorStop(0,'#ffffff');
    halo.addColorStop(.12,tint);
    halo.addColorStop(.24,tint+'69');
    halo.addColorStop(1,tint+'00');
    g.fillStyle=halo;
    g.fillRect(x(t)-pad,y(t)-pad,2*pad,2*pad);
  }

  private local(e: PointerEvent) {
    const box = this.root.getBoundingClientRect();
    return { x: e.clientX - box.left, y: e.clientY - box.top };
  }

  private pick(e: PointerEvent) {
    if (!this.playing || this.grab || e.button !== 0 || this.settings.drag === 0) return;
    for (const phrase of this.phrases.values()) {
      const glyph = phrase.glyphs.find(g => g.el === e.target);
      if (!glyph) continue;
      e.preventDefault();
      e.stopPropagation();
      this.root.setPointerCapture(e.pointerId);
      this.root.classList.add('is-dragging');
      glyph.flight = undefined;
      glyph.kick = undefined;
      const at = this.local(e);
      this.grab = { glyph, id: e.pointerId, dx: glyph.pose.x - at.x, dy: glyph.pose.y - at.y, history: [] };
      this.move(e);
      return;
    }
  }

  private move(e: PointerEvent) {
    const d = this.grab;
    if (!d || e.pointerId !== d.id || !this.playing) return;
    const at = this.local(e);
    const x = clamp(at.x + d.dx, 0, this.width);
    const y = clamp(at.y + d.dy, 0, this.height);
    d.glyph.pose = { x, y, angle: d.glyph.pose.angle };
    d.history.push({ x, y, time: e.timeStamp });
    while (d.history.length > 1 && d.history[0].time < e.timeStamp - 110) d.history.shift();
  }

  private release(fling: boolean) {
    const d = this.grab;
    if (!d) return;
    this.grab = undefined;
    this.root.classList.remove('is-dragging');
    if (this.root.hasPointerCapture(d.id)) this.root.releasePointerCapture(d.id);
    const a = d.history[0], b = d.history[d.history.length - 1];
    const dt = Math.max(16, b.time - a.time) / 1000;
    const vx = fling ? clamp((b.x-a.x)/dt, -this.width*1.4, this.width*1.4) : 0;
    const vy = fling ? clamp((b.y-a.y)/dt, -Math.sqrt(5*this.height*b.y), this.height*2) : 0;
    d.glyph.flight = { ...d.glyph.pose, vx, vy, spin: vx / this.width * 3, time: this.time };
  }
}
