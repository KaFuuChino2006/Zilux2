/**
 * 六轨过渡可视化台（开发者选项专用，正常界面不显示）。
 *
 * 只读：所有数值来自 crossfadeV3LabSnapshot() —— 实际编译计划 + AudioParam 当前值。
 * 不参与任何音频调度，关闭即停止 rAF。
 */
import {
  crossfadeV3LabSnapshot,
  resetV3LabLane,
  resetV3LabRecipe,
  updateV3LabLane,
  updateV3LabOverrides,
  updateV3LabRecipe,
  type V3LabDeckSnapshot,
  type V3LabSnapshot,
} from './crossfadeDeck';
import type { CompiledAutomation, CompiledEvent } from '../audio/v3/plan';
import { SIX_STEMS, type SixStem, type V3LabOverrides, type V3LaneOverride, type V3Param } from '../audio/v3/types';
import { V3_DAILY_RECIPES } from '../audio/v3/index';
import '../styles/v3mixlab.css';

const STEM_LABEL: Record<SixStem, string> = {
  drums: '鼓组',
  bass: '低音',
  other: '器乐',
  vocals: '人声',
  guitar: '吉他',
  piano: '钢琴',
};

const STEM_COLOR: Record<SixStem, string> = {
  drums: '#ff6b6b',
  bass: '#ffd166',
  other: '#63e6a8',
  vocals: '#ff8fc7',
  guitar: '#58c7ff',
  piano: '#c792ea',
};

type Series = {
  key: string;
  label: string;
  color: string;
  dashed: boolean;
  alpha?: number;
  points: Array<{ t: number; v: number }>;
};

type ChartSpec = {
  key: string;
  title: string;
  hint: string;
  min: number;
  max: number;
  log?: boolean;
  fmt: (v: number) => string;
  show60?: boolean;
  param: V3Param;
};

const CHARTS: ChartSpec[] = [
  { key: 'gain', title: 'GAIN · 六轨交换', hint: 'A 虚线 / B 实线，每色对应一条轨', min: 0, max: 1, fmt: (v) => `${Math.round(v * 100)}%`, param: 'gain' },
  { key: 'lp', title: 'LOW-PASS · 高频让位', hint: '60% 前只压 16k 以上空气，90% 已全开', min: 100, max: 20_000, log: true, fmt: fmtHz, show60: true, param: 'lp' },
  { key: 'hp', title: 'HIGH-PASS · 出曲低切', hint: 'A 收尾时抬 hp，让低频先让位，避免鼓/贝斯对撞', min: 20, max: 1_000, log: true, fmt: fmtHz, param: 'hp' },
  { key: 'echo', title: 'ECHO SEND · 延迟送出', hint: '混响前的声音混淆量，0–100%', min: 0, max: 1, fmt: (v) => `${Math.round(v * 100)}%`, param: 'echo' },
  { key: 'reverb', title: 'REVERB SEND · 混响送出', hint: '轨间音色不同时提高，掩盖硬换', min: 0, max: 1, fmt: (v) => `${Math.round(v * 100)}%`, param: 'reverb' },
  { key: 'pan', title: 'PAN · 声像', hint: '-100 左 / +100 右', min: -1, max: 1, fmt: (v) => (Math.abs(v) < 0.01 ? 'C' : `${v < 0 ? 'L' : 'R'}${Math.round(Math.abs(v) * 100)}`), param: 'pan' },
  { key: 'width', title: 'WIDTH · 立体声宽度', hint: '自适应原型的宽度修正，0.55–1.05', min: 0.55, max: 1.05, fmt: (v) => `${Math.round(v * 100)}%`, param: 'width' },
  { key: 'air', title: 'AIR · 空气感', hint: 'B 总线 7kHz 高架，最多 +12dB', min: 0, max: 12, fmt: (v) => `${v.toFixed(1)} dB`, param: 'air' },
];

let root: HTMLElement | null = null;
let visible = false;
let raf = 0;
let lastPaint = 0;
let lastRecipeKey = '';
let lastEventKey = '';
let laneDeck: 'a' | 'b' = 'a';
let lanePaintLock = false;
let laneSignature = '';
let recipeOptionsBuilt = false;
let strips: Array<{ deck: 'a' | 'b'; stem: SixStem; el: HTMLElement; fill: HTMLElement; gain: HTMLElement; hp: HTMLElement; lp: HTMLElement; pan: HTMLElement; echo: HTMLElement; reverb: HTMLElement }> = [];

function fmtHz(v: number): string {
  if (!Number.isFinite(v)) return '—';
  if (v >= 10_000) return `${(v / 1000).toFixed(1)}k`;
  if (v >= 1000) return `${(v / 1000).toFixed(2)}k`;
  return `${Math.round(v)}`;
}

function fmtPct(v: number): string {
  return `${Math.round(v * 100)}%`;
}

function fmtPan(v: number): string {
  if (Math.abs(v) < 0.01) return 'C';
  return `${v < 0 ? 'L' : 'R'}${Math.round(Math.abs(v) * 100)}`;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

const PANEL_POS_KEY = 'zilux2.v3mix.rect.v1';
const PANEL_MARGIN = 8;

type PanelRect = { left: number; top: number; width: number; height: number };

function clampPanelRect(left: number, top: number, width: number, height: number): PanelRect {
  const maxW = Math.max(360, window.innerWidth - PANEL_MARGIN * 2);
  const maxH = Math.max(260, window.innerHeight - PANEL_MARGIN * 2);
  const w = Math.min(Math.max(360, width), maxW);
  const h = Math.min(Math.max(260, height), maxH);
  const maxLeft = Math.max(PANEL_MARGIN, window.innerWidth - w - PANEL_MARGIN);
  const maxTop = Math.max(PANEL_MARGIN, window.innerHeight - h - PANEL_MARGIN);
  return {
    left: Math.min(Math.max(PANEL_MARGIN, left), maxLeft),
    top: Math.min(Math.max(PANEL_MARGIN, top), maxTop),
    width: w,
    height: h,
  };
}

function applyPanelRect(shell: HTMLElement, rect: PanelRect): void {
  shell.style.left = `${Math.round(rect.left)}px`;
  shell.style.top = `${Math.round(rect.top)}px`;
  shell.style.width = `${Math.round(rect.width)}px`;
  shell.style.height = `${Math.round(rect.height)}px`;
  shell.style.right = 'auto';
  shell.style.bottom = 'auto';
}

function restorePanelRect(shell: HTMLElement): void {
  try {
    const raw = localStorage.getItem(PANEL_POS_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as Partial<PanelRect>;
    if (![parsed.left, parsed.top, parsed.width, parsed.height].every((v) => typeof v === 'number' && Number.isFinite(v))) return;
    applyPanelRect(shell, clampPanelRect(parsed.left!, parsed.top!, parsed.width!, parsed.height!));
  } catch {
    /* 位置损坏时用默认停靠 */
  }
}

function savePanelRect(shell: HTMLElement): void {
  const r = shell.getBoundingClientRect();
  try {
    localStorage.setItem(PANEL_POS_KEY, JSON.stringify({ left: r.left, top: r.top, width: r.width, height: r.height }));
  } catch {
    /* 无 storage 时仅本次生效 */
  }
}

function resetPanelRect(shell: HTMLElement): void {
  for (const key of ['left', 'top', 'width', 'height', 'right', 'bottom'] as const) {
    shell.style[key] = '';
  }
  try { localStorage.removeItem(PANEL_POS_KEY); } catch { /* ignore */ }
}

function installPanelDrag(shell: HTMLElement): void {
  const head = shell.querySelector<HTMLElement>('.v3mix-head')!;
  head.title = '拖动此栏移动窗口，双击复位到右侧';
  const skip = (target: EventTarget | null): boolean => {
    const node = target as HTMLElement | null;
    return !!node?.closest('button, input, select, textarea, a');
  };

  head.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || skip(event.target)) return;
    const r = shell.getBoundingClientRect();
    const start = { x: event.clientX, y: event.clientY, left: r.left, top: r.top, width: r.width, height: r.height };
    applyPanelRect(shell, clampPanelRect(start.left, start.top, start.width, start.height));
    shell.classList.add('is-dragging');
    try { head.setPointerCapture?.(event.pointerId); } catch { /* synthetic pointer or capture denied */ }
    event.preventDefault();

    const move = (e: PointerEvent): void => {
      applyPanelRect(shell, clampPanelRect(
        start.left + e.clientX - start.x,
        start.top + e.clientY - start.y,
        start.width,
        start.height,
      ));
    };
    const end = (): void => {
      shell.classList.remove('is-dragging');
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      savePanelRect(shell);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end, { once: true });
    window.addEventListener('pointercancel', end, { once: true });
  });

  head.addEventListener('dblclick', (event) => {
    if (skip(event.target)) return;
    resetPanelRect(shell);
  });

  window.addEventListener('resize', () => {
    if (!shell.style.left) return;
    const r = shell.getBoundingClientRect();
    applyPanelRect(shell, clampPanelRect(r.left, r.top, r.width, r.height));
  });
}

function ensureRoot(): HTMLElement {
  if (root) return root;
  const shell = el('div', 'v3mix');
  shell.hidden = true;
  shell.innerHTML = `
    <header class="v3mix-head">
      <div class="v3mix-brand">
        <span class="v3mix-grip" aria-hidden="true">⠿</span>
        <span class="v3mix-dot"></span>
        <b>V3 六轨过渡台</b>
        <span class="v3mix-dev">DEVELOPER</span>
      </div>
      <div class="v3mix-meta" data-el="meta"></div>
      <div class="v3mix-progress-wrap">
        <div class="v3mix-progress"><i data-el="progress"></i></div>
        <span class="v3mix-progress-num" data-el="progress-num">0%</span>
      </div>
      <button class="v3mix-close" type="button" data-el="close" title="关闭（Esc）">×</button>
    </header>
    <main class="v3mix-main">
      <section class="v3mix-stage">
        <div class="v3mix-decks" data-el="decks"></div>
        <div class="v3mix-empty" data-el="empty" hidden>当前没有 V3 过渡计划。选一首即将接歌的曲目，等 prepare 出现后再打开。</div>
        <div class="v3mix-charts" data-el="charts"></div>
      </section>
      <aside class="v3mix-side">
        <div class="v3mix-side-block">
          <h3>本次手法 <small>点选即换，不重新分离</small></h3>
          <div class="v3mix-recipe-pick">
            <select data-el="recipe-select" aria-label="直接选择过渡手法"></select>
          </div>
          <div class="v3mix-recipe" data-el="recipe"></div>
          <div class="v3mix-reasons" data-el="reasons"></div>
        </div>
        <div class="v3mix-side-block">
          <h3>音色匹配度 <small>六轨 RMS/低频/中频/高频</small></h3>
          <div class="v3mix-fit" data-el="fit"></div>
        </div>
        <div class="v3mix-side-block">
          <h3>交换时序</h3>
          <div class="v3mix-order" data-el="order"></div>
        </div>
        <div class="v3mix-side-block v3mix-edit-block">
          <h3>手动调整 <small data-el="edit-state">改动即写入该手法默认</small></h3>
          <div class="v3mix-edit" data-el="edit"></div>
          <div class="v3mix-edit-curve">
            <span>主交换曲线</span>
            <select data-el="curve" aria-label="主交换曲线">
              <option value="linear">线性</option>
              <option value="exp">指数</option>
            </select>
          </div>
          <div class="v3mix-edit-actions">
            <button class="v3mix-edit-save" type="button" data-el="edit-save">保存当前为默认</button>
            <button class="v3mix-edit-reset" type="button" data-el="edit-reset">恢复手法出厂</button>
          </div>
        </div>
        <div class="v3mix-side-block v3mix-lanes-block">
          <h3>12 轨微调 <small data-el="lanes-state">逐轨覆盖，写入该手法默认</small></h3>
          <div class="v3mix-lane-tabs">
            <button type="button" data-lane-deck="a">A 当前曲</button>
            <button type="button" data-lane-deck="b">B 下一首</button>
          </div>
          <div class="v3mix-lanes" data-el="lanes"></div>
        </div>
        <div class="v3mix-side-block v3mix-events-block">
          <h3>计划事件 <small data-el="event-count"></small></h3>
          <div class="v3mix-events" data-el="events"></div>
        </div>
      </aside>
    </main>
  `;
  document.body.append(shell);
  root = shell;
  installPanelDrag(shell);

  const deckHost = shell.querySelector<HTMLElement>('[data-el="decks"]')!;
  for (const deck of ['a', 'b'] as const) {
    const panel = el('article', 'v3mix-deck');
    panel.dataset.deck = deck;
    panel.innerHTML = `
      <header class="v3mix-deck-head">
        <div class="v3mix-deck-title"><b>${deck.toUpperCase()}</b><span data-el="title-${deck}">—</span></div>
        <div class="v3mix-deck-stats" data-el="stats-${deck}"></div>
      </header>
      <div class="v3mix-strips" data-el="strips-${deck}"></div>
    `;
    deckHost.append(panel);
    const host = panel.querySelector<HTMLElement>(`[data-el="strips-${deck}"]`)!;
    for (const stem of SIX_STEMS) {
      const strip = el('div', 'v3mix-strip');
      strip.dataset.stem = stem;
      strip.style.setProperty('--stem', STEM_COLOR[stem]);
      strip.innerHTML = `
        <div class="v3mix-strip-name"><i></i><b>${STEM_LABEL[stem]}</b><span data-el="gain">0%</span></div>
        <div class="v3mix-fader"><i data-el="fill"></i><span class="v3mix-fader-cap" data-el="cap"></span></div>
        <div class="v3mix-nums">
          <span><em>HP</em><b data-el="hp">20</b></span>
          <span><em>LP</em><b data-el="lp">20k</b></span>
          <span><em>PAN</em><b data-el="pan">C</b></span>
          <span><em>ECH</em><b data-el="echo">0%</b></span>
          <span><em>REV</em><b data-el="reverb">0%</b></span>
        </div>
      `;
      host.append(strip);
      strips.push({
        deck,
        stem,
        el: strip,
        fill: strip.querySelector<HTMLElement>('[data-el="fill"]')!,
        gain: strip.querySelector<HTMLElement>('[data-el="gain"]')!,
        hp: strip.querySelector<HTMLElement>('[data-el="hp"]')!,
        lp: strip.querySelector<HTMLElement>('[data-el="lp"]')!,
        pan: strip.querySelector<HTMLElement>('[data-el="pan"]')!,
        echo: strip.querySelector<HTMLElement>('[data-el="echo"]')!,
        reverb: strip.querySelector<HTMLElement>('[data-el="reverb"]')!,
      });
    }
  }

  const chartHost = shell.querySelector<HTMLElement>('[data-el="charts"]')!;
  const waveCard = el('article', 'v3mix-chart v3mix-wave');
  waveCard.dataset.chart = 'wave';
  waveCard.innerHTML = `
    <div class="v3mix-chart-head">
      <div><b>WAVEFORM · 波形 / 剔除 / 接曲</b><span>A 上：当前曲尾段与母带渐隐；B 下：下一首接曲段。红线=剔除点，绿线=B 起播，虚线=人声首句</span></div>
      <div class="v3mix-legend"><i class="a"></i>A<i class="b"></i>B</div>
    </div>
    <canvas></canvas>
  `;
  chartHost.append(waveCard);
  for (const spec of CHARTS) {
    const card = el('div', 'v3mix-chart');
    card.dataset.chart = spec.key;
    card.innerHTML = `
      <div class="v3mix-chart-head">
        <div><b>${spec.title}</b><span>${spec.hint}</span></div>
        <div class="v3mix-legend"><i class="a"></i>A<i class="b"></i>B</div>
      </div>
      <canvas></canvas>
    `;
    chartHost.append(card);
  }

  shell.querySelector<HTMLElement>('[data-el="close"]')!.addEventListener('click', () => closeV3MixLab());
  const onKey = (event: KeyboardEvent): void => {
    if (event.key === 'Escape' && visible) closeV3MixLab();
  };
  window.addEventListener('keydown', onKey);
  return shell;
}

export function isV3MixLabOpen(): boolean {
  return visible;
}

export function openV3MixLab(): void {
  const shell = ensureRoot();
  shell.hidden = false;
  visible = true;
  restorePanelRect(shell);
  lastRecipeKey = '';
  lastEventKey = '';
  document.body.classList.add('v3mix-live');
  raf = requestAnimationFrame(tick);
}

export function closeV3MixLab(): void {
  visible = false;
  if (root) root.hidden = true;
  document.body.classList.remove('v3mix-live');
  cancelAnimationFrame(raf);
  raf = 0;
}

export function toggleV3MixLab(): void {
  if (visible) closeV3MixLab();
  else openV3MixLab();
}

function tick(now: number): void {
  if (!visible) return;
  if (now - lastPaint >= 80) {
    lastPaint = now;
    const snapshot = crossfadeV3LabSnapshot();
    paint(snapshot);
  }
  raf = requestAnimationFrame(tick);
}

function paint(snapshot: V3LabSnapshot | null): void {
  if (!root) return;
  const empty = root.querySelector<HTMLElement>('[data-el="empty"]')!;
  const decks = root.querySelector<HTMLElement>('[data-el="decks"]')!;
  const charts = root.querySelector<HTMLElement>('[data-el="charts"]')!;
  empty.hidden = !!snapshot;
  decks.style.opacity = snapshot ? '1' : '0.25';
  charts.style.opacity = snapshot ? '1' : '0.25';
  if (!snapshot) {
    paintProgress(0);
    paintEdit(null);
    paintLanes(null);
    return;
  }

  paintHeader(snapshot);
  paintStrips(snapshot);
  paintRecipe(snapshot);
  paintFit(snapshot);
  paintOrder(snapshot);
  paintEdit(snapshot);
  paintLanes(snapshot);
  paintEvents(snapshot);
  paintProgress(snapshot.phase === 'prepared' ? 0 : snapshot.progress);
  const waveCanvas = root.querySelector<HTMLCanvasElement>('[data-chart="wave"] canvas');
  if (waveCanvas) drawWave(waveCanvas, snapshot);
  for (const spec of CHARTS) {
    const card = root.querySelector<HTMLElement>(`[data-chart="${spec.key}"]`);
    const canvas = card?.querySelector<HTMLCanvasElement>('canvas');
    if (canvas) drawChart(canvas, spec, seriesFor(snapshot, spec.param), snapshot);
  }
}

function paintHeader(snapshot: V3LabSnapshot): void {
  if (!root) return;
  const meta = root.querySelector<HTMLElement>('[data-el="meta"]')!;
  const recipe = snapshot.recipe;
  const key = `${recipe.id}|${snapshot.titles.a}|${snapshot.titles.b}|${recipe.durationSec}|${snapshot.phase}`;
  if (key !== lastRecipeKey) {
    lastRecipeKey = key;
    meta.innerHTML = '';
    const chips: Array<[string, string]> = [
      ['手', `${recipe.name} / ${recipe.id}`],
      ['族', recipe.family],
      ['风格', `${recipe.style} · ${recipe.relation}`],
      ['BPM', `${recipe.bpmA} → ${recipe.bpmB}`],
      ['调', `${recipe.keyA} → ${recipe.keyB}`],
      ['长', `${recipe.durationSec.toFixed(2)}s / ${recipe.bars} 小节`],
      ['相', `${snapshot.phase === 'prepared' && snapshot.progress > 0 ? 'fading' : snapshot.phase}${snapshot.phase === 'fading' ? ` ${snapshot.elapsedMs}ms` : ''}`],
    ];
    for (const [k, v] of chips) {
      const chip = el('span', 'v3mix-chip');
      chip.innerHTML = `<em>${k}</em>${escapeHtml(v)}`;
      meta.append(chip);
    }
  }
}

function paintProgress(progress: number): void {
  if (!root) return;
  const bar = root.querySelector<HTMLElement>('[data-el="progress"]')!;
  const num = root.querySelector<HTMLElement>('[data-el="progress-num"]')!;
  const pct = Math.max(0, Math.min(1, progress));
  bar.style.width = `${(pct * 100).toFixed(1)}%`;
  num.textContent = `${Math.round(pct * 100)}%`;
}

function paintStrips(snapshot: V3LabSnapshot): void {
  if (!root) return;
  for (const deck of ['a', 'b'] as const) {
    const snap: V3LabDeckSnapshot | null = snapshot.decks[deck];
    const stats = root.querySelector<HTMLElement>(`[data-el="stats-${deck}"]`)!;
    const title = root.querySelector<HTMLElement>(`[data-el="title-${deck}"]`)!;
    title.textContent = snapshot.titles[deck] || '—';
    title.title = title.textContent;
    stats.textContent = snap
      ? (snap.running
        ? `WIDTH ${fmtPct(snap.width)} · RATE ${snap.rate.toFixed(3)} · T ${snap.planTimeSec.toFixed(2)}s`
        : `PREPARED · ${snapshot.recipe.durationSec.toFixed(2)}s · RATE ${snap.rate.toFixed(3)}`)
      : '未启动';
    for (const strip of strips) {
      if (strip.deck !== deck) continue;
      const lane = snap?.lanes[strip.stem];
      const gain = lane ? lane.gain : 0;
      strip.el.style.setProperty('--gain', String(gain));
      strip.fill.style.height = `${Math.max(0, Math.min(1, gain)) * 100}%`;
      strip.gain.textContent = fmtPct(gain);
      strip.hp.textContent = lane ? fmtHz(lane.hp) : '—';
      strip.lp.textContent = lane ? fmtHz(lane.lp) : '—';
      strip.pan.textContent = lane ? fmtPan(lane.pan) : '—';
      strip.echo.textContent = lane ? fmtPct(lane.echo) : '—';
      strip.reverb.textContent = lane ? fmtPct(lane.reverb) : '—';
      strip.el.classList.toggle('is-hot', gain > 0.75);
    }
  }
}

function paintRecipe(snapshot: V3LabSnapshot): void {
  if (!root) return;
  const recipe = snapshot.recipe;
  const host = root.querySelector<HTMLElement>('[data-el="recipe"]')!;
  host.innerHTML = `
    <div class="v3mix-recipe-name">${escapeHtml(recipe.name)} <code>${escapeHtml(recipe.id)}</code></div>
    <div class="v3mix-recipe-sub">${escapeHtml(recipe.blurb || '')}</div>
    <div class="v3mix-recipe-grid">
      <span><em>族</em>${escapeHtml(recipe.family)}</span>
      <span><em>风格</em>${escapeHtml(recipe.style)}</span>
      <span><em>BPM</em>${escapeHtml(recipe.relation)}</span>
      <span><em>时长</em>${recipe.durationSec.toFixed(2)}s</span>
      <span><em>小节</em>${recipe.bars}</span>
      <span><em>相位</em>${escapeHtml(snapshot.phase)}</span>
      <span><em>A 起点</em>${snapshot.aStartSec.toFixed(2)}s</span>
      <span><em>B 起点</em>${snapshot.bStartSec.toFixed(2)}s</span>
      <span><em>速率</em>${snapshot.tempoRate.toFixed(3)}×</span>
      <span><em>前奏托举</em>${snapshot.introLiftDb > 0 ? `+${snapshot.introLiftDb}dB / ${snapshot.introLiftHoldSec.toFixed(1)}s` : '—'}</span>
      <span><em>分轨托举</em>${snapshot.stemIntroLiftDb > 0 ? `非人声 +${snapshot.stemIntroLiftDb}dB / ${snapshot.stemIntroLiftHoldSec.toFixed(1)}s` : '—'}</span>
      ${snapshot.adaptive ? `<span class="v3mix-adapt"><em>自适应</em>${escapeHtml(snapshot.adaptive.prototype)} ${Math.round(snapshot.adaptive.confidence * 100)}% · apple#${snapshot.adaptive.appleStyle ?? '?'} ${snapshot.adaptive.appleBars ?? '?'}bars · wet+${snapshot.adaptive.wetAdd.toFixed(2)} · air+${snapshot.adaptive.airDb.toFixed(1)}dB · match${snapshot.matchDb >= 0 ? '+' : ''}${snapshot.matchDb.toFixed(1)}dB (cap ${snapshot.matchCapDb})</span>` : ''}
    </div>
  `;
  const reasons = root.querySelector<HTMLElement>('[data-el="reasons"]')!;
  reasons.innerHTML = '';
  for (const reason of recipe.reasons.slice(0, 8)) {
    reasons.append(el('div', 'v3mix-reason', reason));
  }
  const select = root.querySelector<HTMLSelectElement>('[data-el="recipe-select"]')!;
  if (!recipeOptionsBuilt) {
    recipeOptionsBuilt = true;
    const groups = new Map<string, HTMLOptGroupElement>();
    for (const item of V3_DAILY_RECIPES) {
      let group = groups.get(item.family);
      if (!group) {
        group = document.createElement('optgroup');
        group.label = item.family;
        groups.set(item.family, group);
        select.append(group);
      }
      const option = document.createElement('option');
      option.value = item.id;
      option.textContent = `${item.name} / ${item.id}`;
      group.append(option);
    }
    select.addEventListener('change', () => {
      if (select.disabled) return;
      const next = updateV3LabRecipe(select.value);
      if (next) paint(next);
    });
  }
  if (select.value !== recipe.id) select.value = recipe.id;
  select.disabled = snapshot.phase === 'fading';
}

function paintFit(snapshot: V3LabSnapshot): void {
  if (!root) return;
  const host = root.querySelector<HTMLElement>('[data-el="fit"]')!;
  host.innerHTML = '';
  for (const stem of SIX_STEMS) {
    const value = snapshot.fit?.[stem];
    const row = el('div', 'v3mix-fit-row');
    const bar = el('i');
    bar.style.width = value === undefined ? '0%' : `${Math.round(Math.max(0, Math.min(1, value)) * 100)}%`;
    bar.style.background = STEM_COLOR[stem];
    row.innerHTML = `<b>${STEM_LABEL[stem]}</b>`;
    row.append(bar, el('span', '', value === undefined ? '—' : `${Math.round(value * 100)}%`));
    host.append(row);
  }
}

function paintOrder(snapshot: V3LabSnapshot): void {
  if (!root) return;
  const host = root.querySelector<HTMLElement>('[data-el="order"]')!;
  host.innerHTML = '';
  const gainFor = (deck: 'a' | 'b', stem: SixStem): CompiledAutomation | undefined => {
    const exact = snapshot.automations.find((x) => x.deck === deck && x.stem === stem && x.param === 'gain');
    return exact ?? snapshot.automations.find((x) => x.deck === deck && x.stem === '*' && x.param === 'gain');
  };
  const stopFor = (stem: SixStem): number | null => {
    const hits = snapshot.events
      .filter((e) => e.kind === 'stop' && e.deck === 'a' && (e.stem === stem || !e.stem))
      .map((e) => e.at);
    return hits.length ? Math.min(...hits) : null;
  };
  for (const stem of SIX_STEMS) {
    const a = gainFor('a', stem);
    const b = gainFor('b', stem);
    const aOut = a ? firstCross(a, 0.5, 'down') : stopFor(stem);
    const bIn = b ? firstCross(b, 0.5, 'up') : 0;
    const row = el('div', 'v3mix-order-row');
    row.innerHTML = `<b style="color:${STEM_COLOR[stem]}">${STEM_LABEL[stem]}</b>
      <span class="out">A↓ ${aOut === null ? '—' : `${aOut.toFixed(2)}s`}</span>
      <span class="in">B↑ ${bIn === null ? '—' : `${bIn.toFixed(2)}s`}</span>`;
    host.append(row);
  }
}

function firstCross(
  automation: CompiledAutomation | undefined,
  threshold: number,
  direction: 'up' | 'down',
): number | null {
  if (!automation || automation.points.length === 0) return null;
  const points = automation.points;
  if (direction === 'down' && points[0].v <= threshold) return points[0].t;
  if (direction === 'up' && points[0].v >= threshold) return points[0].t;
  for (let i = 1; i < points.length; i++) {
    const prev = points[i - 1];
    const point = points[i];
    const crossed = direction === 'up'
      ? point.v >= threshold && prev.v < threshold
      : point.v <= threshold && prev.v > threshold;
    if (!crossed) continue;
    const span = point.t - prev.t;
    if (span <= 0) return point.t;
    const ratio = (threshold - prev.v) / Math.max(1e-6, Math.abs(point.v - prev.v));
    return prev.t + span * Math.max(0, Math.min(1, ratio));
  }
  return null;
}

type LabKey = keyof V3LabOverrides;

const LAB_CONTROLS: ReadonlyArray<{
  key: LabKey;
  label: string;
  min: number;
  max: number;
  step: number;
  fallback: number;
  fmt: (v: number) => string;
}> = [
  { key: 'aHoldPct', label: 'A 保持到', min: 0, max: 100, step: 0.5, fallback: 0.64, fmt: (v) => `${v.toFixed(1)}%` },
  { key: 'aGonePct', label: 'A 收完', min: 0, max: 100, step: 0.5, fallback: 0.74, fmt: (v) => `${v.toFixed(1)}%` },
  { key: 'bEntryLevel', label: 'B 进场电平', min: 0, max: 400, step: 1, fallback: 0.08, fmt: (v) => `${v.toFixed(0)}%` },
  { key: 'bFullPct', label: 'B 接管完成', min: 0, max: 100, step: 0.5, fallback: 0.74, fmt: (v) => `${v.toFixed(1)}%` },
  { key: 'highLiftStartPct', label: '高频开启', min: 0, max: 100, step: 0.5, fallback: 0.6, fmt: (v) => `${v.toFixed(1)}%` },
  { key: 'reverbScale', label: '混响倍率', min: 0, max: 400, step: 5, fallback: 1, fmt: (v) => `${v.toFixed(0)}%` },
  { key: 'echoScale', label: '延迟倍率', min: 0, max: 400, step: 5, fallback: 1, fmt: (v) => `${v.toFixed(0)}%` },
];

function paintEdit(snapshot: V3LabSnapshot | null): void {
  if (!root) return;
  const host = root.querySelector<HTMLElement>('[data-el="edit"]')!;
  const locked = !snapshot || snapshot.phase === 'fading' || snapshot.phase === 'done';
  if (!host.dataset.built) {
    host.dataset.built = '1';
    for (const control of LAB_CONTROLS) {
      const row = el('label', 'v3mix-edit-row');
      row.innerHTML = `<span>${control.label}<small>${control.min}–${control.max}%</small></span><input type="range" min="${control.min}" max="${control.max}" step="${control.step}" data-key="${control.key}"><b data-val="${control.key}"></b>`;
      host.append(row);
      const input = row.querySelector('input')!;
      input.addEventListener('input', () => {
        if (!input.disabled) applyEdit({ [control.key]: Number(input.value) / 100 } as Partial<V3LabOverrides>);
      });
    }
    const reset = root.querySelector<HTMLButtonElement>('[data-el="edit-reset"]')!;
    reset.addEventListener('click', () => {
      if (reset.disabled) return;
      const next = resetV3LabRecipe();
      if (next) paint(next);
    });
    const save = root.querySelector<HTMLButtonElement>('[data-el="edit-save"]')!;
    save.addEventListener('click', () => {
      if (save.disabled) return;
      const next = saveV3LabCurrent();
      if (next) paint(next);
    });
    const curve = root.querySelector<HTMLSelectElement>('[data-el="curve"]')!;
    curve.addEventListener('change', () => {
      if (!curve.disabled) applyEdit({ curve: curve.value === 'exp' ? 'exp' : 'linear' });
    });
  }
  for (const control of LAB_CONTROLS) {
    const input = host.querySelector<HTMLInputElement>(`input[data-key="${control.key}"]`)!;
    const out = host.querySelector<HTMLElement>(`b[data-val="${control.key}"]`)!;
    const raw = snapshot?.lab?.[control.key];
    const value = typeof raw === 'number' ? raw * 100 : control.fallback * 100;
    if (document.activeElement !== input) input.value = String(Math.round(value));
    input.disabled = locked;
    out.textContent = control.fmt(value);
  }
  const state = root.querySelector<HTMLElement>('[data-el="edit-state"]');
  if (state) {
    const saved = Boolean(snapshot && Object.keys(snapshot.lab ?? {}).length > 0);
    state.textContent = !snapshot ? '等待计划' : locked ? '过渡中锁定' : saved ? '已保存为该手法默认' : '改动即写入该手法默认';
  }
  const reset = root.querySelector<HTMLButtonElement>('[data-el="edit-reset"]')!;
  reset.disabled = locked || !snapshot || Object.keys(snapshot.lab ?? {}).length === 0;
  const save = root.querySelector<HTMLButtonElement>('[data-el="edit-save"]')!;
  save.disabled = locked || !snapshot;
  const curve = root.querySelector<HTMLSelectElement>('[data-el="curve"]')!;
  curve.value = snapshot?.lab?.curve === 'exp' ? 'exp' : 'linear';
  curve.disabled = locked;
}

/**
 * 把当前面板看到的 12 轨数值固化到该手法的默认覆盖。
 *
 * 这里刻意快照「当前显示值」而不是只保存用户拖过的字段：面板上的 A/B 12 轨
 * 多数来自编译后的基线，用户看到的就是他要的默认；只保存 lab 会让换歌后
 * 又回到自适应基线。保存后该手法固定用这份曲线，恢复出厂可一键清掉。
 */
function saveV3LabCurrent(): V3LabSnapshot | null {
  const snapshot = crossfadeV3LabSnapshot();
  if (!snapshot) return null;
  const lab: V3LabOverrides = { ...(snapshot.lab ?? {}) };
  // 宏观数值：已写入 lab 的保持；没写过的就是当前 fallback，不额外固化。
  const lanes: NonNullable<V3LabOverrides['lanes']> = {};
  for (const deck of ['a', 'b'] as const) {
    lanes[deck] = {};
    for (const stem of SIX_STEMS) {
      lanes[deck]![stem] = { ...laneDefaults(snapshot, deck, stem) };
    }
  }
  lab.lanes = lanes;
  return updateV3LabOverrides(lab);
}

function applyEdit(patch: Partial<V3LabOverrides>): void {
  const next = updateV3LabOverrides(patch);
  if (next) paint(next);
}


type LaneKey = keyof V3LaneOverride;

function laneGain(snapshot: V3LabSnapshot, deck: 'a' | 'b', stem: SixStem): CompiledAutomation | undefined {
  return snapshot.automations.find((a) => a.deck === deck && a.stem === stem && a.param === 'gain')
    ?? snapshot.automations.find((a) => a.deck === deck && a.stem === '*' && a.param === 'gain');
}

function laneAutoValue(
  snapshot: V3LabSnapshot,
  deck: 'a' | 'b',
  stem: SixStem,
  param: V3Param,
  fallback: number,
): number {
  const exact = snapshot.automations.find((a) => a.deck === deck && a.stem === stem && a.param === param);
  const auto = exact ?? snapshot.automations.find((a) => a.deck === deck && a.stem === '*' && a.param === param);
  return auto?.points[0]?.v ?? fallback;
}

function laneDefaults(snapshot: V3LabSnapshot, deck: 'a' | 'b', stem: SixStem): {
  enterPct: number; level: number; fadePct: number; hp: number; lp: number; pan: number; echo: number; reverb: number;
} {
  const duration = Math.max(0.01, snapshot.recipe.durationSec);
  const auto = laneGain(snapshot, deck, stem);
  const p = auto?.points ?? [];
  let enterPct = deck === 'b' ? 0.06 : 0.6;
  let level = deck === 'b' ? 0.08 : 1;
  let fadePct = deck === 'b' ? 0.74 : 0.32;
  if (deck === 'a') {
    if (p[1]) enterPct = p[1].t / duration;
    if (p[1]) level = p[1].v;
    if (p[1] && p[2]) fadePct = (p[2].t - p[1].t) / duration;
  } else {
    if (p[1]) enterPct = p[1].t / duration;
    if (p[2]) level = p[2].v;
    if (p[2] && p[3]) fadePct = (p[3].t - p[2].t) / duration;
    else if (p[1] && p[3]) fadePct = (p[3].t - p[1].t) / duration;
  }
  return {
    enterPct: Math.max(0, Math.min(1, enterPct)),
    level: Math.max(0, level),
    fadePct: Math.max(0, Math.min(1, fadePct)),
    hp: laneAutoValue(snapshot, deck, stem, 'hp', 20),
    lp: laneAutoValue(snapshot, deck, stem, 'lp', 20_000),
    pan: laneAutoValue(snapshot, deck, stem, 'pan', 0),
    echo: laneAutoValue(snapshot, deck, stem, 'echo', 0),
    reverb: laneAutoValue(snapshot, deck, stem, 'reverb', 0),
  };
}

function paintLanes(snapshot: V3LabSnapshot | null): void {
  if (!root) return;
  const host = root.querySelector<HTMLElement>('[data-el="lanes"]')!;
  const state = root.querySelector<HTMLElement>('[data-el="lanes-state"]')!;
  const locked = !snapshot || snapshot.phase === 'fading' || snapshot.phase === 'done';
  state.textContent = !snapshot ? '等待计划' : locked ? '过渡中锁定' : '逐轨覆盖，改完直接生效';
  for (const button of root.querySelectorAll<HTMLButtonElement>('[data-lane-deck]')) {
    button.classList.toggle('is-active', button.dataset.laneDeck === laneDeck);
    button.disabled = !snapshot;
    if (!button.dataset.bound) {
      button.dataset.bound = '1';
      button.addEventListener('click', () => {
        const next = button.dataset.laneDeck === 'b' ? 'b' : 'a';
        if (next === laneDeck) return;
        laneDeck = next;
        laneSignature = '';
        paintLanes(crossfadeV3LabSnapshot());
      });
    }
  }
  if (!snapshot) {
    host.innerHTML = '';
    laneSignature = '';
    return;
  }
  const signature = `${laneDeck}|${snapshot.recipe.id}|${snapshot.recipe.durationSec}|${snapshot.recipe.bars}`;
  if (signature !== laneSignature) {
    laneSignature = signature;
    host.innerHTML = '';
    for (const stem of SIX_STEMS) {
      const row = el('div', 'v3mix-lane');
      row.dataset.stem = stem;
      row.style.setProperty('--stem', STEM_COLOR[stem]);
      row.innerHTML = `
        <div class="v3mix-lane-head"><b>${STEM_LABEL[stem]}</b><button type="button" data-lane-reset>复位</button></div>
        <label class="v3mix-lane-slider" title="0–100% 窗口位置">
          <span>${laneDeck === 'b' ? '入场时间' : '退出时间'} <small>0–100%</small></span>
          <input type="range" data-k="enterPct" min="0" max="100" step="0.5">
          <b data-v="enterPct"></b>
        </label>
        <label class="v3mix-lane-slider" title="0–400%">
          <span>${laneDeck === 'b' ? '入场电平' : '保持电平'} <small>0–400%</small></span>
          <input type="range" data-k="level" min="0" max="400" step="1">
          <b data-v="level"></b>
        </label>
        <label class="v3mix-lane-slider" title="0–100%">
          <span>${laneDeck === 'b' ? '接管淡变' : '退出淡变'} <small>0–100%</small></span>
          <input type="range" data-k="fadePct" min="0" max="100" step="0.5">
          <b data-v="fadePct"></b>
        </label>
        <details class="v3mix-lane-adv">
          <summary>音色 / 空间 <small data-v="adv">HP 20 · LP 20k · PAN C · ECH 0% · REV 0%</small></summary>
          <div class="v3mix-lane-grid">
            <label>HP <input type="number" data-k="hp" min="20" max="20000" step="10"><em>Hz</em></label>
            <label>LP <input type="number" data-k="lp" min="20" max="20000" step="10"><em>Hz</em></label>
            <label>PAN <input type="range" data-k="pan" min="-1" max="1" step="0.01"><em data-v="pan"></em></label>
            <label>ECH <input type="range" data-k="echo" min="0" max="400" step="1"><em data-v="echo"></em></label>
            <label>REV <input type="range" data-k="reverb" min="0" max="400" step="1"><em data-v="reverb"></em></label>
          </div>
        </details>
      `;
      host.append(row);
      const commit = (event: Event): void => {
        if (locked || lanePaintLock || !event.isTrusted) return;
        const input = event.target as HTMLInputElement | null;
        const key = input?.dataset.k as keyof V3LaneOverride | undefined;
        if (!key || !input) return;
        // 只写用户动过的那一个字段。以前这里把整条轨 12 个值一起写进覆盖，
        // 会把编译期的 B 高频让位（lp 16k→20k）冻成静态值，听感就是整段发闷。
        const raw = Number(input.value);
        if (!Number.isFinite(raw)) return;
        const value = key === 'enterPct' || key === 'level' || key === 'fadePct' || key === 'echo' || key === 'reverb'
          ? raw / 100
          : raw;
        const patch: Partial<V3LaneOverride> = { [key]: value };
        const next = updateV3LabLane(laneDeck, stem, patch);
        if (next) paint(next);
      };
      for (const input of row.querySelectorAll<HTMLInputElement>('input')) {
        input.addEventListener('input', commit);
        input.addEventListener('change', commit);
      }
      row.querySelector<HTMLButtonElement>('[data-lane-reset]')?.addEventListener('click', () => {
        const next = resetV3LabLane(laneDeck, stem);
        laneSignature = '';
        if (next) paint(next);
      });
    }
  }
  const duration = Math.max(0.01, snapshot.recipe.durationSec);
  lanePaintLock = true;
  for (const row of host.querySelectorAll<HTMLElement>('.v3mix-lane')) {
    const stem = row.dataset.stem as SixStem;
    const defaults = laneDefaults(snapshot, laneDeck, stem);
    const override = snapshot.lab.lanes?.[laneDeck]?.[stem];
    const valueOf = (key: LaneKey, fallback: number): number => {
      const raw = override?.[key];
      return typeof raw === 'number' ? raw : fallback;
    };
    const set = (key: string, value: number): void => {
      const input = row.querySelector<HTMLInputElement>(`[data-k="${key}"]`);
      if (input && document.activeElement !== input) input.value = String(value);
      input?.toggleAttribute('disabled', locked);
    };
    const enter = valueOf('enterPct', defaults.enterPct);
    const level = valueOf('level', defaults.level);
    const fade = valueOf('fadePct', defaults.fadePct);
    set('enterPct', enter * 100);
    set('level', level * 100);
    set('fadePct', fade * 100);
    set('hp', valueOf('hp', defaults.hp));
    set('lp', valueOf('lp', defaults.lp));
    set('pan', valueOf('pan', defaults.pan));
    set('echo', valueOf('echo', defaults.echo) * 100);
    set('reverb', valueOf('reverb', defaults.reverb) * 100);
    const text = (key: string, value: string): void => {
      const out = row.querySelector<HTMLElement>(`[data-v="${key}"]`);
      if (out) out.textContent = value;
    };
    text('enterPct', `${Math.round(enter * 100)}% · ${(enter * duration).toFixed(1)}s`);
    text('level', `${Math.round(level * 100)}%`);
    text('fadePct', `${Math.round(fade * 100)}% · ${(fade * duration).toFixed(1)}s`);
    text('pan', `${Math.round(valueOf('pan', defaults.pan) * 100)}`);
    const echoVal = valueOf('echo', defaults.echo);
    const reverbVal = valueOf('reverb', defaults.reverb);
    text('echo', `${Math.round(echoVal * 100)}%`);
    text('reverb', `${Math.round(reverbVal * 100)}%`);
    text('adv', `HP ${fmtHz(valueOf('hp', defaults.hp))} · LP ${fmtHz(valueOf('lp', defaults.lp))} · PAN ${fmtPan(valueOf('pan', defaults.pan))} · ECH ${Math.round(echoVal * 100)}% · REV ${Math.round(reverbVal * 100)}%`);
    row.querySelector<HTMLButtonElement>('[data-lane-reset]')?.toggleAttribute('disabled', locked);
  }
  lanePaintLock = false;
}

function paintEvents(snapshot: V3LabSnapshot): void {
  if (!root) return;
  const host = root.querySelector<HTMLElement>('[data-el="events"]')!;
  const count = root.querySelector<HTMLElement>('[data-el="event-count"]')!;
  count.textContent = `${snapshot.events.length} 条`;
  const key = `${snapshot.recipe.id}|${snapshot.events.length}|${snapshot.events.at(-1)?.at ?? 0}|${snapshot.phase}`;
  if (key === lastEventKey) return;
  lastEventKey = key;
  host.innerHTML = '';
  const sorted = [...snapshot.events].sort((a, b) => b.at - a.at).slice(0, 18);
  for (const event of sorted) {
    const row = el('div', `v3mix-event is-${event.kind}`);
    row.innerHTML = `<time>${event.at.toFixed(2)}s</time>${eventLabel(event)}`;
    host.append(row);
  }
}

function eventLabel(event: CompiledEvent): string {
  if (event.kind === 'slice') return `SLICE ${event.deck.toUpperCase()}·${event.stem} ${event.duration.toFixed(2)}s`;
  if (event.kind === 'stop') return `STOP ${event.deck.toUpperCase()}${event.stem ? `·${event.stem}` : '·ALL'}`;
  return `SYNTH ${event.voice} ${event.duration.toFixed(2)}s`;
}

function seriesFor(snapshot: V3LabSnapshot, param: V3Param): Series[] {
  const out: Series[] = [];
  const duration = snapshot.recipe.durationSec;
  for (const deck of ['a', 'b'] as const) {
    const automations = snapshot.automations.filter((x) => x.deck === deck && x.param === param);
    const seen = new Set<string>();
    for (const automation of automations) {
      const stems = automation.stem === '*' ? SIX_STEMS : [automation.stem];
      for (const stem of stems) {
        seen.add(stem);
        out.push({
          key: `${deck}:${automation.key}:${stem}`,
          label: `${deck.toUpperCase()}·${STEM_LABEL[stem]}`,
          color: STEM_COLOR[stem],
          dashed: deck === 'a',
          points: automation.points.map((p) => ({ t: p.t, v: p.v })),
        });
      }
    }
    if (param === 'gain') {
      for (const stem of SIX_STEMS) {
        if (seen.has(stem)) continue;
        out.push({
          key: `${deck}:${stem}:default-gain`,
          label: `${deck.toUpperCase()}·${STEM_LABEL[stem]} · 默认`,
          color: STEM_COLOR[stem],
          dashed: deck === 'a',
          alpha: deck === 'a' ? 0.14 : 0.2,
          points: [{ t: 0, v: 1 }, { t: duration, v: 1 }],
        });
      }
      // 把每条轨的 REV send 叠加到同一张 GAIN 图上（细虚线、低透明度），
      // 这样不用切到 REVERB 图表也能看到“哪条轨在什么时候被送进混响”。
      for (const stem of SIX_STEMS) {
        const rev = snapshot.automations.find((x) => x.deck === deck && x.stem === stem && x.param === 'reverb');
        const laneRev = snapshot.decks?.[deck]?.lanes?.[stem]?.reverb;
        const points = rev
          ? rev.points.map((p) => ({ t: p.t, v: p.v }))
          : typeof laneRev === 'number'
            ? [{ t: 0, v: laneRev }, { t: duration, v: laneRev }]
            : null;
        if (!points) continue;
        out.push({
          key: `${deck}:${stem}:reverb-overlay`,
          label: `${deck.toUpperCase()}·${STEM_LABEL[stem]} · REV`,
          color: STEM_COLOR[stem],
          dashed: true,
          alpha: 0.20,
          points,
        });
      }
    }
  }
  return out;
}


function drawWave(canvas: HTMLCanvasElement, snapshot: V3LabSnapshot): void {
  const width = Math.max(320, canvas.clientWidth || 480);
  const height = 176;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);

  const left = 42;
  const right = 10;
  const top = 18;
  const bottom = 20;
  const plotW = Math.max(1, width - left - right);
  const plotH = height - top - bottom;
  const aFrom = snapshot.waveform?.a?.fromSec ?? snapshot.aStartSec;
  const aTo = snapshot.waveform?.a?.toSec ?? (snapshot.aStartSec + snapshot.recipe.durationSec);
  const bFrom = snapshot.waveform?.b?.fromSec ?? snapshot.bStartSec;
  const bTo = snapshot.waveform?.b?.toSec ?? (snapshot.bStartSec + snapshot.recipe.durationSec);
  const xOf = (t: number, from: number, to: number): number =>
    left + ((Math.max(from, Math.min(to, t)) - from) / Math.max(0.001, to - from)) * plotW;
  const aMid = top + plotH * 0.28;
  const bMid = top + plotH * 0.76;
  const amp = plotH * 0.22;

  ctx.font = '10px ui-monospace, SFMono-Regular, Consolas, monospace';
  ctx.textBaseline = 'middle';
  ctx.strokeStyle = 'rgba(255,255,255,.08)';
  ctx.lineWidth = 1;
  for (const y of [aMid, bMid]) {
    ctx.beginPath();
    ctx.moveTo(left, y + 0.5);
    ctx.lineTo(width - right, y + 0.5);
    ctx.stroke();
  }
  ctx.fillStyle = 'rgba(255,255,255,.38)';
  ctx.textAlign = 'right';
  ctx.fillText('A', left - 10, aMid);
  ctx.fillText('B', left - 10, bMid);

  const wave = snapshot.waveform;
  if (!wave) {
    ctx.textAlign = 'center';
    ctx.fillStyle = 'rgba(255,255,255,.35)';
    ctx.fillText('六轨波形准备中 · 等 A/B 分离完成', left + plotW / 2, top + plotH / 2);
    return;
  }
  const markers = wave.markers;
  const shade = (from: number, to: number, color: string): void => {
    const x1 = xOf(from, aFrom, aTo);
    const x2 = xOf(to, aFrom, aTo);
    ctx.fillStyle = color;
    ctx.fillRect(Math.min(x1, x2), top, Math.max(1, Math.abs(x2 - x1)), plotH);
  };
  // 过渡窗口 + 母带渐隐段：A 轴上同时标出来。
  shade(markers.fadeStartSec, markers.fadeEndSec, 'rgba(105,217,255,.055)');
  if (markers.tailStartSec !== null && markers.tailEndSec !== null) {
    shade(markers.tailStartSec, markers.tailEndSec, 'rgba(255,82,108,.13)');
  }

  const drawPeaks = (peaks: number[], from: number, to: number, mid: number, color: string): void => {
    if (!peaks.length) return;
    const step = plotW / peaks.length;
    ctx.fillStyle = color;
    for (let i = 0; i < peaks.length; i += 1) {
      const x = left + i * step;
      const h = Math.max(0.5, peaks[i]! * amp);
      ctx.fillRect(x, mid - h, Math.max(1, step * 0.82), h * 2);
    }
    ctx.fillStyle = 'rgba(255,255,255,.3)';
    ctx.textAlign = 'left';
    ctx.fillText(`${from.toFixed(1)}s`, left, height - 8);
    ctx.textAlign = 'right';
    ctx.fillText(`${to.toFixed(1)}s`, width - right, height - 8);
  };
  drawPeaks(wave.a?.peaks ?? [], aFrom, aTo, aMid, 'rgba(105,217,255,.58)');
  drawPeaks(wave.b?.peaks ?? [], bFrom, bTo, bMid, 'rgba(255,168,98,.58)');

  const vline = (t: number, from: number, to: number, color: string, dash: number[], label: string, labelY: number): void => {
    const x = xOf(t, from, to);
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.4;
    ctx.setLineDash(dash);
    ctx.beginPath();
    ctx.moveTo(x + 0.5, top);
    ctx.lineTo(x + 0.5, top + plotH);
    ctx.stroke();
    ctx.restore();
    ctx.fillStyle = color;
    ctx.font = '10px ui-monospace, SFMono-Regular, Consolas, monospace';
    ctx.textAlign = x > width * 0.7 ? 'right' : 'left';
    ctx.fillText(label, x + (x > width * 0.7 ? -4 : 4), labelY);
  };
  vline(markers.fadeStartSec, aFrom, aTo, 'rgba(105,217,255,.75)', [3, 3], '过渡起', top + 10);
  vline(markers.aStopSec, aFrom, aTo, 'rgba(255,82,108,.95)', [], `剔除 ${markers.aStopSec.toFixed(1)}s`, top + 24);
  vline(markers.bStartSec, bFrom, bTo, 'rgba(92,224,160,.95)', [], `B 入 ${markers.bStartSec.toFixed(1)}s`, top + plotH - 8);
  if (markers.bVocalSec !== null && Number.isFinite(markers.bVocalSec) && markers.bVocalSec >= bFrom && markers.bVocalSec <= bTo) {
    vline(markers.bVocalSec, bFrom, bTo, 'rgba(255,214,102,.9)', [2, 3], 'B 人声', top + plotH - 22);
  }
  if (markers.tailStartSec !== null) {
    const x = xOf(markers.tailStartSec, aFrom, aTo);
    ctx.fillStyle = 'rgba(255,120,138,.9)';
    ctx.textAlign = 'left';
    ctx.fillText(`母带渐隐 ${markers.tailDropDb ?? 0}dB`, x + 4, top + 38);
  }

  // 播放头：prepared 停在过渡起点，fading 按进度走。
  const playT = markers.fadeStartSec + (snapshot.phase === 'fading' ? snapshot.progress : 0) * snapshot.recipe.durationSec;
  const px = xOf(playT, aFrom, aTo);
  ctx.strokeStyle = 'rgba(255,255,255,.92)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(px + 0.5, top);
  ctx.lineTo(px + 0.5, top + plotH);
  ctx.stroke();
  ctx.fillStyle = 'rgba(255,255,255,.92)';
  ctx.beginPath();
  ctx.moveTo(px - 3, top);
  ctx.lineTo(px + 3, top);
  ctx.lineTo(px, top + 5);
  ctx.closePath();
  ctx.fill();
}

function drawChart(canvas: HTMLCanvasElement, spec: ChartSpec, series: Series[], snapshot: V3LabSnapshot): void {
  const width = Math.max(320, canvas.clientWidth || 480);
  const height = 132;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);

  const left = 42;
  const right = 10;
  const top = 10;
  const bottom = 20;
  const plotW = Math.max(1, width - left - right);
  const plotH = height - top - bottom;
  const duration = Math.max(0.1, snapshot.recipe.durationSec);
  const yOf = (v: number): number => {
    if (spec.log) {
      const lo = Math.log(spec.min);
      const hi = Math.log(spec.max);
      const x = Math.max(lo, Math.min(hi, Math.log(Math.max(spec.min, v))));
      return top + plotH - ((x - lo) / (hi - lo)) * plotH;
    }
    return top + plotH - ((Math.max(spec.min, Math.min(spec.max, v)) - spec.min) / (spec.max - spec.min)) * plotH;
  };
  const xOf = (t: number): number => left + (Math.max(0, Math.min(duration, t)) / duration) * plotW;

  ctx.strokeStyle = 'rgba(255,255,255,.08)';
  ctx.lineWidth = 1;
  ctx.font = '10px ui-monospace, SFMono-Regular, Consolas, monospace';
  ctx.fillStyle = 'rgba(255,255,255,.35)';
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  for (let i = 0; i <= 4; i += 1) {
    const value = spec.log
      ? Math.exp(Math.log(spec.min) + (Math.log(spec.max) - Math.log(spec.min)) * (i / 4))
      : spec.min + (spec.max - spec.min) * (i / 4);
    const y = yOf(value);
    ctx.beginPath();
    ctx.moveTo(left, y + 0.5);
    ctx.lineTo(width - right, y + 0.5);
    ctx.stroke();
    ctx.fillText(spec.fmt(value), left - 6, y);
  }

  if (spec.show60) {
    const x = xOf(duration * 0.6);
    ctx.save();
    ctx.strokeStyle = 'rgba(105,217,255,.42)';
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(x, top);
    ctx.lineTo(x, top + plotH);
    ctx.stroke();
    ctx.restore();
    ctx.fillStyle = 'rgba(105,217,255,.6)';
    ctx.textAlign = 'left';
    ctx.fillText('60%', x + 4, top + 8);
  }

  const ticks = snapshot.events.filter((e) => e.kind !== 'stop');
  for (const event of ticks) {
    const x = xOf(event.at);
    ctx.strokeStyle = event.kind === 'synth' ? 'rgba(255,143,199,.28)' : 'rgba(255,209,102,.22)';
    ctx.beginPath();
    ctx.moveTo(x, top + plotH - 5);
    ctx.lineTo(x, top + plotH);
    ctx.stroke();
  }

  if (series.length === 0) {
    ctx.fillStyle = 'rgba(255,255,255,.22)';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = '11px ui-monospace, Consolas, monospace';
    ctx.fillText('本手法没有这一项自动化', left + plotW / 2, top + plotH / 2);
  }
  series.forEach((item, seriesIndex) => {
    if (item.points.length === 0) return;
    const wobble = spec.key === 'lp'
      ? (seriesIndex - (series.length - 1) / 2) * 0.9
      : spec.key === 'gain'
        ? (seriesIndex - (series.length - 1) / 2) * 1.1
        : 0;
    ctx.save();
    ctx.strokeStyle = item.color;
    ctx.globalAlpha = item.alpha ?? (item.dashed ? 0.42 : 0.92);
    ctx.lineWidth = item.dashed ? 1.2 : 1.7;
    ctx.setLineDash(item.dashed ? [4, 4] : []);
    ctx.beginPath();
    item.points.forEach((point, index) => {
      const x = xOf(point.t);
      const y = yOf(point.v) + wobble;
      if (index === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
    ctx.restore();
  });

  const playX = xOf(duration * snapshot.progress);
  ctx.strokeStyle = 'rgba(255,255,255,.72)';
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.moveTo(playX, top);
  ctx.lineTo(playX, top + plotH);
  ctx.stroke();

  ctx.fillStyle = 'rgba(255,255,255,.5)';
  ctx.textAlign = 'right';
  ctx.textBaseline = 'top';
  ctx.fillText(`${duration.toFixed(1)}s`, width - right, height - 14);
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch] ?? ch));
}
