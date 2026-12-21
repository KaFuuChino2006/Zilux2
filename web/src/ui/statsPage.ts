/**
 * 「收听统计」整页视图：本机收听数据概览。
 * 纯展示与交互层：数字全部来自 statsModel 对真实 ListeningStats 的派生；
 * 播放、歌手页跳转、清除确认仍由 app.ts 注入回调处理。
 */
import { h, icon, type Child } from './dom';
import { coverAtWidth, onlineArtwork } from '../online/artwork';
import { isMockOnline, onOnlineChange, onlineEndpoint } from '../online/client';
import { SOURCE_LABEL } from '../online/sources';
import type { OnlineTrack } from '../online/types';
import type { ListeningStats, TrackListening } from './listeningStats';
import {
  buildArchiveStats,
  formatHeroTime,
  formatMonthDay,
  formatMonthDayWeekday,
  formatSlashDate,
  formatStatCompact,
  formatStatDuration,
  formatStatPercent,
  parseDayKey,
  summarizeRange,
  STATS_RANGES,
  type ArchiveStats,
  type DayActivity,
  type HourAnalysis,
  type ListeningTrend,
  type RangeSummary,
  type SourceStat,
  type StatsRange,
  type TrackSort,
  type TrackStat,
} from './statsModel';

export interface StatsPageOptions {
  stats: ListeningStats;
  now?: Date | number;
  /** 播放榜单中的第 index 首；queue 已按当前榜单顺序排好。 */
  onPlay?: (queue: OnlineTrack[], index: number) => void;
  /** 点击歌手名。source 为代表曲目的平台，用于优先请求对应平台的歌手页。 */
  onOpenArtist?: (name: string, source: string) => void;
  /** 点击低调的“清除收听统计”，确认/toast/重绘由外层负责。 */
  onClear?: () => void;
}

const SVG_NS = 'http://www.w3.org/2000/svg';
const ARROW = '↗';

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function trackIdOf(row: TrackListening): string {
  if (row.source) {
    const prefix = `${row.source}:`;
    if (row.key.startsWith(prefix)) return row.key.slice(prefix.length);
  }
  const colon = row.key.indexOf(':');
  return colon >= 0 ? row.key.slice(colon + 1) : row.key;
}

function toOnlineTrack(row: TrackListening): OnlineTrack {
  return {
    source: row.source || 'local',
    id: trackIdOf(row),
    title: row.title || '未知歌曲',
    artist: row.artist || '未知歌手',
    album: '',
    durationMs: 0,
    cover: row.cover || '',
    playable: true,
  };
}

export function artistLookupNames(rawName: string): string[] {
  const name = rawName.trim();
  if (!name || /^(未知歌手?|unknown|匿名|佚名|n\/a|-+)$/i.test(name)) return [];
  // 「A / B」「A、B」「A feat. B」等联合署名按主到次查成员名，最后再查完整原名；
  // 两侧带空格的斜杠才拆，避免误伤 AC/DC 这类本身含斜杠的乐队名。
  const parts = name
    .split(/\s*(?:\s+[/／]\s+|、|,|，|&|＆|×|·|•|\bfeat\.?|\bft\.?)\s*/i)
    .map((part) => part.trim())
    .filter((part) => part.length >= 2);
  if (parts.length < 2) return [name];
  const names: string[] = [];
  for (const part of parts) {
    if (part !== name && !names.includes(part)) names.push(part);
  }
  if (!names.includes(name)) names.push(name);
  return names.slice(0, 6);
}

type OnlineStarter = () => boolean;

/**
 * 封面与歌手头像的加载器：本机数据里的封面可能来自旧端口、旧 token，
 * 也可能缺少协议前缀；统一用当前回环端点重建。在线源晚到就绪时，
 * 先显示确定的占位图，待就绪后再替换为真实图片，失败则保留占位图。
 */
class StatsMedia {
  private readonly queue: OnlineStarter[] = [];
  private hydrated = false;
  private unsubscribe: (() => void) | null = null;

  constructor() {
    if (isMockOnline() || this.isReady()) {
      this.hydrated = true;
      return;
    }
    this.unsubscribe = onOnlineChange(() => this.hydrate());
  }

  private isReady(): boolean {
    return !isMockOnline() && onlineEndpoint('/api/artist/image', { name: '_' }) !== '';
  }

  hydrate(): void {
    if (this.hydrated || !this.isReady()) return;
    this.hydrated = true;
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.queue.splice(0).forEach((start) => start());
  }

  private whenOnline(start: OnlineStarter): void {
    if (this.hydrated) {
      start();
      return;
    }
    if (this.isReady()) {
      this.hydrate();
      start();
      return;
    }
    this.queue.push(start);
  }

  cover(row: TrackListening, width: number, className: string, lazy = true): HTMLImageElement {
    const base = {
      id: trackIdOf(row),
      title: row.title || '未知歌曲',
      artist: row.artist || '未知歌手',
      album: '',
      cover: '',
    };
    const fallback = onlineArtwork(base, width);
    const img = h('img', {
      class: className,
      alt: '',
      src: fallback,
      loading: lazy ? 'lazy' : 'eager',
      decoding: 'async',
      draggable: 'false',
    });
    img.dataset.coverState = 'fallback';
    const raw = (row.cover || '').trim();
    img.dataset.coverSrc = raw;
    if (!raw) return img;

    let request = 0;
    const proxyParams = (parsed: URL): Record<string, string> => {
      const params: Record<string, string> = {};
      parsed.searchParams.forEach((value, key) => {
        if (key !== 'token' && key !== 'width') params[key] = value;
      });
      return params;
    };
    const load = (url: string): void => {
      if (!url || url === fallback) {
        img.dataset.coverState = 'fallback';
        return;
      }
      const id = ++request;
      img.dataset.coverState = 'loading';
      img.onload = () => {
        if (id !== request) return;
        img.classList.add('is-loaded');
        img.dataset.coverState = 'photo';
      };
      img.onerror = () => {
        if (id !== request) return;
        request += 1;
        img.classList.remove('is-loaded');
        img.onload = null;
        img.onerror = null;
        img.src = fallback;
        img.dataset.coverState = 'fallback';
      };
      img.src = url;
    };
    const resolve = (): string => {
      if (raw.startsWith('/api/cover')) {
        if (!this.isReady()) return '';
        try {
          const endpoint = onlineEndpoint('/api/cover', proxyParams(new URL(raw, 'http://localhost')));
          return endpoint ? coverAtWidth(endpoint, width) : '';
        } catch {
          return '';
        }
      }
      if (/^https?:\/\//i.test(raw)) {
        try {
          const parsed = new URL(raw);
          const loopback = parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost';
          if (loopback && parsed.pathname === '/api/cover') {
            if (!this.isReady()) return '';
            const endpoint = onlineEndpoint('/api/cover', proxyParams(parsed));
            return endpoint ? coverAtWidth(endpoint, width) : '';
          }
          // 外部图床可能校验 Referer：在线源就绪时交给本机代理，失败再回退占位图。
          if (!loopback && this.isReady() && ['netease', 'qq', 'kugou', 'mvmp3'].includes(row.source)) {
            const endpoint = onlineEndpoint('/api/cover', { source: row.source, key: raw });
            if (endpoint) return coverAtWidth(endpoint, width);
          }
          return coverAtWidth(raw, width);
        } catch {
          return '';
        }
      }
      return coverAtWidth(raw, width);
    };
    const attempt = (): boolean => {
      const url = resolve();
      if (!url) return false;
      load(url);
      return true;
    };
    if (!attempt()) this.whenOnline(attempt);
    return img;
  }

  avatar(name: string, rank: number): HTMLElement {
    const glyph = Array.from(name.trim())[0] ?? '♪';
    const seal = h(
      'span',
      { class: 'lx-artist-seal', 'data-tone': String((rank - 1) % 5), 'data-state': 'loading', 'aria-hidden': 'true' },
      h('span', { class: 'lx-artist-monogram' }, glyph),
    );
    const candidates = artistLookupNames(name);
    if (!candidates.length || isMockOnline()) {
      seal.dataset.state = 'fallback';
      return seal;
    }
    const img = h('img', {
      class: 'lx-artist-photo',
      alt: '',
      loading: 'lazy',
      decoding: 'async',
      draggable: 'false',
    });
    seal.appendChild(img);
    let index = 0;
    let request = 0;
    let started = false;
    const tryNext = (): void => {
      if (index >= candidates.length) {
        seal.dataset.state = 'fallback';
        img.removeAttribute('src');
        return;
      }
      const url = onlineEndpoint('/api/artist/image', { name: candidates[index] });
      if (!url) {
        seal.dataset.state = 'fallback';
        return;
      }
      const id = ++request;
      seal.dataset.state = 'loading';
      img.onload = () => {
        if (id !== request) return;
        if (img.naturalWidth > 0) {
          seal.dataset.state = 'photo';
        } else {
          index += 1;
          tryNext();
        }
      };
      img.onerror = () => {
        if (id !== request) return;
        index += 1;
        tryNext();
      };
      img.src = url;
    };
    const start = (): boolean => {
      if (started) return true;
      if (!onlineEndpoint('/api/artist/image', { name: candidates[0] })) return false;
      started = true;
      tryNext();
      return true;
    };
    this.whenOnline(start);
    return seal;
  }
}

function sourceLabel(source: string): string {
  if (!source) return '未知来源';
  return SOURCE_LABEL[source] ?? source;
}

function dottedFullDate(day: string): string {
  const parsed = parseDayKey(day);
  if (!parsed) return day;
  return `${parsed.year}.${pad2(parsed.month)}.${pad2(parsed.day)}`;
}

function formatUpdatedAt(timestamp: number): string {
  if (!timestamp || !Number.isFinite(timestamp)) return '';
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return '';
  return `${date.getMonth() + 1} 月 ${date.getDate()} 日 ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

function formatAxisTick(ms: number, scaleMax: number): string {
  if (ms <= 0 || scaleMax <= 0) return '0';
  if (scaleMax >= 3_600_000) {
    const hours = ms / 3_600_000;
    // 长时段统一用整小时刻度，避免 7.7h、3.8h 这类零碎读数；短时段保留一位小数。
    return `${scaleMax / 3_600_000 >= 5 ? Math.round(hours) : Number(hours.toFixed(1))}h`;
  }
  if (scaleMax >= 60_000) return `${Math.round(ms / 60_000)}m`;
  return `${Math.round(ms / 1000)}s`;
}

function trendNote(trend: ListeningTrend): string {
  if (trend.direction === 'new') return '前 7 天无播放记录';
  if (trend.direction === 'flat') return trend.recent7Ms > 0 ? '与前 7 天持平' : '近 14 天无播放记录';
  const abs = Math.abs(trend.pct ?? 0);
  const text = abs >= 10 ? String(Math.round(abs)) : String(Number(abs.toFixed(1)));
  return `较前 7 天 ${trend.direction === 'up' ? '+' : '−'}${text}%`;
}

function slashMark(className = 'lx-slashmark'): HTMLElement {
  return h('span', { class: className, 'aria-hidden': 'true' }, h('i'), h('i'), h('i'));
}

function createSvgElement(tag: string, attrs: Record<string, string | number>): SVGElement {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
  return node;
}

function buildTonearmSvg(): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 340 340');
  svg.setAttribute('class', 'lx-tonearm-svg');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  svg.innerHTML = [
    '<defs>',
    '<linearGradient id="lx-arm-metal" x1="0" y1="0" x2="1" y2="1">',
    '<stop offset="0" style="stop-color:var(--lx-arm-hi)"/>',
    '<stop offset=".5" style="stop-color:var(--lx-arm-mid)"/>',
    '<stop offset="1" style="stop-color:var(--lx-arm-lo)"/>',
    '</linearGradient>',
    '</defs>',
    '<ellipse cx="287" cy="80" rx="30" ry="9" fill="rgba(0,0,0,.16)"/>',
    '<circle cx="294" cy="52" r="27" fill="var(--lx-paper)" stroke="var(--lx-line-strong)" stroke-width="1.2"/>',
    '<circle cx="294" cy="52" r="18" fill="url(#lx-arm-metal)" stroke="rgba(40,28,32,.28)" stroke-width="1"/>',
    '<circle cx="294" cy="52" r="5" fill="var(--lx-ink)" opacity=".5"/>',
    '<path d="M294 58 L259 232" fill="none" stroke="url(#lx-arm-metal)" stroke-width="6.4" stroke-linecap="round"/>',
    '<path d="M291 58 L256 231" fill="none" stroke="rgba(255,255,255,.55)" stroke-width="1.2" stroke-linecap="round"/>',
    '<g transform="translate(257 238) rotate(20)">',
    '<rect x="-25" y="-12" width="50" height="24" rx="8" fill="var(--lx-rose)" stroke="rgba(255,255,255,.28)" stroke-width="1"/>',
    '<rect x="-14" y="-6.5" width="29" height="13" rx="3.5" fill="var(--lx-teal)" opacity=".92"/>',
    '<circle cx="-1" cy="0" r="2.2" fill="#fff" opacity=".92"/>',
    '</g>',
  ].join('');
  return svg;
}

interface HourClockBuild {
  svg: SVGSVGElement;
  spokes: SVGLineElement[];
}

function buildHourClockSvg(hours: HourAnalysis, activeHour: number): HourClockBuild {
  const svg = createSvgElement('svg', {
    viewBox: '0 0 240 240',
    class: 'lx-clock',
    'aria-hidden': 'true',
    focusable: 'false',
  }) as SVGSVGElement;
  svg.append(
    createSvgElement('circle', { cx: 120, cy: 120, r: 103, class: 'lx-clock-orbit' }),
    createSvgElement('circle', { cx: 120, cy: 120, r: 91, class: 'lx-clock-orbit-soft' }),
    createSvgElement('circle', { cx: 120, cy: 120, r: 47, class: 'lx-clock-inner' }),
  );
  const peakMs = hours.peak?.ms ?? 0;
  const spokes: SVGLineElement[] = [];
  for (let hour = 0; hour < 24; hour += 1) {
    const angle = ((hour * 15 - 90) * Math.PI) / 180;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const slot = hours.slots[hour];
    const ratio = peakMs > 0 && slot.ms > 0 ? Math.max(0.025, slot.ms / peakMs) : 0;
    const inner = 52;
    const outer = inner + ratio * 43 + (ratio > 0 ? 0 : 0.4);
    const line = createSvgElement('line', {
      x1: (120 + cos * inner).toFixed(2),
      y1: (120 + sin * inner).toFixed(2),
      x2: (120 + cos * outer).toFixed(2),
      y2: (120 + sin * outer).toFixed(2),
      class: `lx-hour-spoke${slot.ms <= 0 ? ' is-zero' : ''}${hour === activeHour ? ' is-active' : ''}`,
      'data-hour': hour,
    }) as SVGLineElement;
    svg.appendChild(line);
    spokes.push(line);
  }
  if (hours.available) {
    for (let hour = 0; hour < 24; hour += 1) {
      const angle = ((hour * 15 - 90) * Math.PI) / 180;
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);
      svg.appendChild(
        createSvgElement('line', {
          x1: (120 + cos * 50).toFixed(2),
          y1: (120 + sin * 50).toFixed(2),
          x2: (120 + cos * 101).toFixed(2),
          y2: (120 + sin * 101).toFixed(2),
          class: 'lx-hour-hit',
          'data-hour': hour,
        }),
      );
    }
  }
  for (let hour = 0; hour < 24; hour += 1) {
    const angle = ((hour * 15 - 90) * Math.PI) / 180;
    svg.appendChild(
      createSvgElement('circle', {
        cx: (120 + Math.cos(angle) * 103).toFixed(2),
        cy: (120 + Math.sin(angle) * 103).toFixed(2),
        r: 0.95,
        class: 'lx-clock-dot',
      }),
    );
  }
  for (const hour of [0, 6, 12, 18]) {
    const angle = ((hour * 15 - 90) * Math.PI) / 180;
    const label = createSvgElement('text', {
      x: (120 + Math.cos(angle) * 113).toFixed(2),
      y: (120 + Math.sin(angle) * 113).toFixed(2),
      class: 'lx-clock-ticklabel',
      'text-anchor': 'middle',
      'dominant-baseline': 'central',
    });
    label.textContent = pad2(hour);
    svg.appendChild(label);
  }
  return { svg, spokes };
}

class StatsPageView {
  readonly root: HTMLElement;
  private readonly options: StatsPageOptions;
  private readonly archive: ArchiveStats;
  private readonly media: StatsMedia;
  private currentRange: StatsRange = 14;
  private pinnedDayIndex = 0;
  private trackSort: TrackSort = 'time';
  private activeHour = 0;
  private pinnedHour = 0;
  private trendBody: HTMLElement | null = null;
  private tracksBody: HTMLElement | null = null;

  constructor(options: StatsPageOptions) {
    this.options = options;
    this.media = new StatsMedia();
    this.archive = buildArchiveStats(options.stats, { now: options.now });
    this.root = h('div', {
      class: `lx-archive${this.archive.isEmpty ? ' is-empty' : ''}`,
    });
    if (this.archive.isEmpty) {
      this.root.appendChild(this.buildEmptyState());
      this.media.hydrate();
      return;
    }
    this.pinnedDayIndex = this.currentRange - 1;
    this.pinnedHour = this.archive.hours.peak?.hour ?? 0;
    this.activeHour = this.pinnedHour;
    this.root.append(
      this.buildHero(),
      this.buildTrendSection(),
      this.buildTimeSection(),
      this.buildTracksSection(),
      this.buildPeopleSection(),
      this.buildFooter(true),
    );
    this.media.hydrate();
  }

  /* ----------------------------- 封面 Hero ----------------------------- */

  private buildMasthead(date: Date, empty: boolean): HTMLElement {
    return h(
      'header',
      { class: 'lx-mast' },
      h(
        'div',
        { class: 'lx-mast-brand' },
        h('span', { class: 'lx-mast-logo', 'aria-hidden': 'true' }, 'Z2'),
        h('span', { class: 'lx-mast-name' }, 'ZILUX2'),
        h('span', { class: 'lx-mast-slash', 'aria-hidden': 'true' }),
        h('span', { class: 'lx-mast-series' }, 'LISTENING STATS'),
      ),
      h(
        'div',
        { class: 'lx-mast-meta' },
        h('span', { class: 'lx-mast-edition' }, empty ? 'LOCAL DATA · 暂无记录' : 'LOCAL DATA · 仅存本机'),
        h('span', { class: 'lx-mast-date' }, `${date.getFullYear()} / ${pad2(date.getMonth() + 1)} / ${pad2(date.getDate())}`),
        h('span', { class: 'lx-barcode', 'aria-hidden': 'true' }),
      ),
    );
  }

  private buildArt(empty: boolean): HTMLElement {
    const top = empty ? null : (this.archive.topTracksByTime[0] ?? null);
    const wrap = h('div', { class: 'lx-vinyl-wrap' });
    const label = h('div', { class: `lx-vinyl-label${top ? '' : ' is-blank'}` });
    if (top) {
      label.append(
        this.media.cover(top, 420, 'lx-vinyl-label-img', false),
        h('span', { class: 'lx-vinyl-label-top' }, 'ZILUX2'),
        h('strong', { class: 'lx-vinyl-label-title' }, top.title || '未知歌曲'),
        h('span', { class: 'lx-vinyl-label-meta' }, 'SIDE A · 33 RPM'),
      );
    } else {
      label.append(
        h('span', { class: 'lx-vinyl-label-top' }, 'ZILUX2'),
        h('strong', { class: 'lx-vinyl-label-title' }, '暂无记录'),
        h('span', { class: 'lx-vinyl-label-meta' }, 'NO DATA'),
      );
    }
    const vinyl = h('div', { class: 'lx-vinyl' }, h('span', { class: 'lx-vinyl-sheen' }), label);
    wrap.append(vinyl, buildTonearmSvg());
    const art = h(
      'div',
      { class: 'lx-hero-art', 'aria-hidden': 'true' },
      h('div', { class: 'lx-art-aura' }),
      h('span', { class: 'lx-art-vertical' }, 'LOCAL PLAYBACK LOG · SIDE A · 33 RPM'),
      wrap,
      h(
        'div',
        { class: 'lx-art-ticket' },
        h('span', { class: 'lx-ticket-status' }, empty ? 'STATUS' : '最近播放'),
        h('strong', { class: 'lx-ticket-title' }, top ? top.title || '未知歌曲' : '暂无播放记录'),
      ),
    );
    return art;
  }

  private buildHero(): HTMLElement {
    const a = this.archive;
    const date = new Date(a.generatedAt);
    const metaItems: HTMLElement[] = [
      h('span', { class: 'lx-hero-meta-item' }, h('i', { class: 'lx-meta-dot', 'aria-hidden': 'true' }), '数据仅保存在这台设备'),
    ];
    if (a.firstDay) {
      metaItems.push(h('span', { class: 'lx-hero-meta-item' }, `最早记录 ${dottedFullDate(a.firstDay)}`));
    }
    const updated = formatUpdatedAt(a.lastUpdatedAt);
    if (updated) metaItems.push(h('span', { class: 'lx-hero-meta-item' }, `最近播放 ${updated}`));

    const hero = h(
      'section',
      { class: 'lx-hero', 'aria-labelledby': 'lx-archive-title' },
      this.buildMasthead(date, false),
      h(
        'div',
        { class: 'lx-hero-main' },
        h(
          'div',
          { class: 'lx-hero-copy' },
          h(
            'div',
            { class: 'lx-hero-kicker' },
            slashMark(),
            h('span', null, `${date.getFullYear()} 年度收听概览`),
            h('span', { class: 'lx-kicker-en' }, 'LISTENING STATISTICS'),
          ),
          h('h1', { class: 'lx-hero-title', id: 'lx-archive-title' }, '收听统计', h('span', { class: 'lx-title-dot', 'aria-hidden': 'true' })),
          h(
            'p',
            { class: 'lx-hero-deck' },
            '按本机播放记录汇总的收听时长、收听时段与内容偏好。',
            h('span', null, '仅统计实际播放的时间，暂停或未播放的时段不计入。'),
          ),
          h('div', { class: 'lx-hero-meta' }, ...metaItems),
        ),
        this.buildArt(false),
      ),
      this.buildLedger(),
    );
    return hero;
  }

  private buildLedger(): HTMLElement {
    const a = this.archive;
    const hero = formatHeroTime(a.totalMs);
    const hasRest = hero.rest !== '' && Number(hero.rest.replace(/,/g, '')) !== 0;
    const totalParts: Child[] = [
      h('strong', { class: 'lx-total-value' }, hero.value),
      h('span', { class: 'lx-total-unit' }, hero.unit),
    ];
    if (hasRest) totalParts.push(h('span', { class: 'lx-total-rest' }, `/ ${hero.rest} ${hero.restUnit}`));
    const facts: Array<{ label: string; value: string; unit?: string; note: string }> = [
      {
        label: '播放次数',
        value: a.plays.toLocaleString('en-US'),
        unit: '次',
        note: a.plays > 0 ? `平均每次 ${formatStatCompact(a.avgMsPerPlay)}` : '暂无播放记录',
      },
      {
        label: '曲目数量',
        value: String(a.trackCount),
        unit: '首',
        note: `${a.artistCount} 位歌手或署名`,
      },
      {
        label: '连续收听',
        value: String(a.streak.current),
        unit: '天',
        note: `最长连续 ${a.streak.longest} 天`,
      },
      {
        label: '近 7 天收听',
        value: formatStatCompact(a.recent7Ms),
        note: trendNote(a.trend),
      },
    ];
    const noteParts: Child[] = [];
    if (a.firstDay) noteParts.push(`最早记录 ${dottedFullDate(a.firstDay)}`);
    noteParts.push(`有记录日均 ${formatStatCompact(a.avgActiveDayMs)}`);

    return h(
      'div',
      { class: 'lx-ledger' },
      h(
        'div',
        { class: 'lx-ledger-total' },
        h('span', { class: 'lx-micro' }, '累计收听时长 ', h('small', null, 'ALL-TIME')),
        h('div', { class: 'lx-total' }, ...totalParts),
        h('p', { class: 'lx-ledger-note' }, ...noteParts.flatMap((part, index) => (index === 0 ? [part] : [' · ', part]))),
      ),
      h(
        'dl',
        { class: 'lx-facts' },
        ...facts.map((fact) =>
          h(
            'div',
            { class: `lx-fact${fact.unit ? '' : ' lx-fact--text'}` },
            h('dt', { class: 'lx-fact-label' }, fact.label),
            h('dd', { class: 'lx-fact-value' }, fact.value, fact.unit ? h('small', null, fact.unit) : null),
            h('dd', { class: 'lx-fact-note' }, fact.note),
          ),
        ),
      ),
    );
  }

  private buildEmptyState(): HTMLElement {
    const date = new Date(this.archive.generatedAt);
    const steps = [
      ['01', '开始播放', '在线或本地歌曲均可'],
      ['02', '累计时长', '仅统计实际播放的时间'],
      ['03', '查看统计', '播放后返回本页即可查看记录'],
    ];
    const hero = h(
      'section',
      { class: 'lx-hero lx-hero--empty', 'aria-labelledby': 'lx-archive-title' },
      this.buildMasthead(date, true),
      h(
        'div',
        { class: 'lx-hero-main' },
        h(
          'div',
          { class: 'lx-hero-copy' },
          h(
            'div',
            { class: 'lx-hero-kicker' },
            slashMark(),
            h('span', null, `${date.getFullYear()} 年度收听概览`),
            h('span', { class: 'lx-kicker-en' }, 'LISTENING STATISTICS'),
          ),
          h('h1', { class: 'lx-hero-title', id: 'lx-archive-title' }, '收听统计', h('span', { class: 'lx-title-dot', 'aria-hidden': 'true' })),
          h(
            'p',
            { class: 'lx-hero-deck' },
            '暂无收听记录。播放歌曲后，统计会自动开始累计。',
            h('span', null, '仅统计实际播放时长，数据只保存在这台设备，不会上传。'),
          ),
          h(
            'div',
            { class: 'lx-empty-steps' },
            ...steps.map(([index, title, copy]) =>
              h(
                'div',
                { class: 'lx-empty-step' },
                h('span', { class: 'lx-empty-step-index' }, index),
                h('p', null, h('strong', null, title), h('small', null, copy)),
              ),
            ),
          ),
        ),
        this.buildArt(true),
      ),
    );
    return h('div', { class: 'lx-empty-wrap' }, hero, this.buildFooter(false));
  }

  /* ----------------------------- 01 每日节奏 ----------------------------- */

  private sectionHead(
    index: string,
    eyebrow: string,
    titleId: string,
    title: string,
    desc: string,
    controls?: HTMLElement | null,
  ): HTMLElement {
    return h(
      'header',
      { class: 'lx-sec-head' },
      h(
        'div',
        { class: 'lx-sec-lead' },
        h('span', { class: 'lx-sec-num', 'aria-hidden': 'true' }, index),
        h(
          'div',
          { class: 'lx-sec-copy' },
          h('span', { class: 'lx-eyebrow' }, eyebrow),
          h('h2', { class: 'lx-sec-title', id: titleId }, title),
          h('p', { class: 'lx-sec-desc' }, desc),
        ),
      ),
      controls ?? null,
    );
  }

  private buildYearStrip(): HTMLElement {
    const year = this.archive.year;
    return h(
      'div',
      { class: 'lx-year-strip' },
      h('span', { class: 'lx-year-stamp' }, slashMark('lx-slashmark lx-slashmark--mini'), `${year.year} 年度汇总`),
      h('span', { class: 'lx-year-item' }, '本年记录 ', h('strong', null, formatStatCompact(year.ms))),
      h('span', { class: 'lx-year-item' }, h('strong', null, String(year.activeDays)), ' 天有播放记录'),
      h(
        'span',
        { class: 'lx-year-item lx-year-item--peak' },
        '年度单日峰值 ',
        h('strong', null, year.peak ? formatStatCompact(year.peak.ms) : '—'),
        year.peak ? h('small', null, ` · ${formatMonthDay(year.peak.day)}`) : null,
      ),
      h('span', { class: 'lx-year-note' }, '日明细保留最近 90 天'),
    );
  }

  private buildTrendSection(): HTMLElement {
    const tabs = h('div', { class: 'lx-tabs', role: 'tablist', 'aria-label': '每日趋势时间范围' });
    for (const value of STATS_RANGES) {
      const button = h(
        'button',
        {
          type: 'button',
          class: `lx-tab${value === this.currentRange ? ' is-on' : ''}`,
          role: 'tab',
          'data-range': String(value),
          'aria-selected': value === this.currentRange ? 'true' : 'false',
        },
        `${value} 天`,
      );
      button.addEventListener('click', () => this.setRange(value));
      tabs.appendChild(button);
    }
    const head = this.sectionHead(
      '01',
      'DAILY · 每日趋势',
      'lx-trend-title',
      '每日收听时长',
      '每日实际收听时长。悬停或使用 ← → 逐日查看，点击可将某天固定在读数区。',
      tabs,
    );
    this.trendBody = h('div', { class: 'lx-trend-body' });
    const section = h(
      'section',
      { class: 'lx-section lx-trend-section', 'aria-labelledby': 'lx-trend-title' },
      head,
      this.buildYearStrip(),
      this.trendBody,
    );
    this.renderTrendBody();
    return section;
  }

  private setRange(next: StatsRange): void {
    if (next === this.currentRange) return;
    const previous = this.archive.days.slice(-this.currentRange);
    const pinnedDay = previous[this.pinnedDayIndex]?.day;
    this.currentRange = next;
    const series = this.archive.days.slice(-next);
    const found = pinnedDay ? series.findIndex((day) => day.day === pinnedDay) : -1;
    this.pinnedDayIndex = found >= 0 ? found : series.length - 1;
    this.root.querySelectorAll<HTMLButtonElement>('.lx-tab').forEach((button) => {
      const on = button.getAttribute('data-range') === String(next);
      button.classList.toggle('is-on', on);
      button.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    this.renderTrendBody();
  }

  private renderTrendBody(): void {
    if (!this.trendBody) return;
    const series = this.archive.days.slice(-this.currentRange);
    this.trendBody.replaceChildren(this.buildTrendPanel(series, summarizeRange(series)));
    const scroller = this.trendBody.querySelector<HTMLElement>('.lx-plot-scroll');
    if (scroller) {
      // 窄屏下图区可横向滑动：默认从「今天」一侧打开，再向过去回看。
      const revealLatest = (): void => {
        scroller.scrollLeft = scroller.scrollWidth;
      };
      revealLatest();
      requestAnimationFrame(revealLatest);
    }
  }

  private buildTrendPanel(series: DayActivity[], summary: RangeSummary): HTMLElement {
    const count = series.length;
    const maxMs = summary.peak?.ms ?? 0;
    const flat = maxMs <= 0;
    const dateEl = h('span', { class: 'lx-readout-date' });
    const chipToday = h('em', { class: 'lx-chip lx-chip--today' }, '今天');
    const chipPinned = h('em', { class: 'lx-chip lx-chip--pin' }, '已固定');
    const valueEl = h('div', { class: 'lx-readout-value' });
    const noteEl = h('div', { class: 'lx-readout-note' });
    const readout = h(
      'div',
      { class: 'lx-readout', 'aria-live': 'polite' },
      h('div', { class: 'lx-readout-top' }, dateEl, chipToday, chipPinned),
      valueEl,
      noteEl,
    );
    const fact = (label: string, value: Child, extra?: string): HTMLElement =>
      h(
        'div',
        { class: 'lx-trend-fact' },
        h('dt', null, label),
        h('dd', null, value, extra ? h('small', null, extra) : null),
      );
    const facts = h(
      'dl',
      { class: 'lx-trend-facts' },
      fact('区间合计', formatStatCompact(summary.totalMs)),
      fact('有记录天数', String(summary.activeDays), ` / ${summary.days} 天`),
      fact('单日峰值', summary.peak ? formatStatCompact(summary.peak.ms) : '—', summary.peak ? ` · ${formatMonthDay(summary.peak.day)}` : ''),
    );

    const grid = h('div', { class: 'lx-grid', 'aria-hidden': 'true' });
    const yAxis = h('div', { class: 'lx-yaxis', 'aria-hidden': 'true' });
    for (const fraction of [1, 0.75, 0.5, 0.25, 0]) {
      grid.appendChild(h('i', { style: `bottom:${fraction * 100}%` }));
      yAxis.appendChild(
        h('span', { style: `bottom:${fraction * 100}%` }, formatAxisTick(maxMs * fraction, maxMs)),
      );
    }

    const columns: HTMLElement[] = [];
    series.forEach((day, index) => {
      const pct = maxMs > 0 && day.ms > 0 ? Math.max(3, (day.ms / maxMs) * 100) : 0;
      columns.push(
        h(
          'div',
          {
            class: `lx-bar-col${day.ms > 0 ? '' : ' is-zero'}${day.isToday ? ' is-today' : ''}`,
            'data-index': String(index),
            style: `--i:${index}`,
          },
          h('span', { class: 'lx-bar-fill', style: `height:${pct.toFixed(2)}%` }),
        ),
      );
    });
    const bars = h('div', { class: 'lx-bars' }, ...columns);

    let avgLine: HTMLElement | null = null;
    if (!flat && summary.avgMs > 0) {
      const avgPct = clamp((summary.avgMs / maxMs) * 100, 0, 100);
      avgLine = h(
        'div',
        { class: 'lx-avg-line', style: `bottom:${avgPct.toFixed(2)}%`, 'aria-hidden': 'true' },
        h('span', null, `日均 ${formatStatCompact(summary.avgMs)}`),
      );
    }

    const tipDate = h('span', { class: 'lx-tip-date' });
    const tipValue = h('strong', { class: 'lx-tip-value' });
    const tip = h('div', { class: 'lx-tip', 'aria-hidden': 'true' }, tipDate, tipValue);
    const plotMainChildren: Child[] = [grid, avgLine, tip, bars];
    if (flat) {
      plotMainChildren.push(
        h(
          'div',
          { class: 'lx-plot-empty' },
          h('strong', null, '所选区间暂无播放记录'),
          h('span', null, '可切换时间范围，或播放歌曲后再查看。'),
        ),
      );
    }
    const plotMain = h('div', { class: 'lx-plot-main' }, ...plotMainChildren);
    const axis = h('div', { class: 'lx-axis', 'aria-hidden': 'true' });
    const tickIndexes: number[] = [];
    const step = count <= 14 ? 2 : count <= 30 ? 4 : 15;
    for (let index = 0; index < count - 1; index += step) tickIndexes.push(index);
    if (tickIndexes.length && count - 1 - tickIndexes[tickIndexes.length - 1] < step * 0.6) tickIndexes.pop();
    tickIndexes.push(count - 1);
    for (const index of tickIndexes) {
      axis.appendChild(
        h(
          'span',
          {
            class: series[index].isToday ? 'is-today' : undefined,
            style: `left:${(((index + 0.5) / count) * 100).toFixed(3)}%`,
          },
          series[index].isToday ? '今天' : formatSlashDate(series[index].day),
        ),
      );
    }
    const plot = h(
      'div',
      {
        class: `lx-plot dense-${this.currentRange}${flat ? ' is-flat' : ''}`,
        tabindex: '0',
        role: 'group',
        'aria-label': `最近 ${count} 天每日收听时长柱状图。按左右方向键逐日查看，Home 和 End 跳到首尾。`,
      },
      yAxis,
      plotMain,
      axis,
    );
    plot.style.setProperty('--n', String(count));

    let activeIndex = clamp(this.pinnedDayIndex, 0, count - 1);
    const updateReadout = (index: number): void => {
      const day = series[index];
      dateEl.textContent = formatMonthDayWeekday(day.day);
      chipToday.style.display = day.isToday ? '' : 'none';
      chipPinned.style.display = index === this.pinnedDayIndex && !day.isToday ? '' : 'none';
      valueEl.textContent = formatStatDuration(day.ms);
      if (day.ms <= 0) {
        noteEl.textContent = day.isToday ? '今天暂无播放记录。' : '当日暂无播放记录。';
        return;
      }
      let comparison = '';
      if (summary.avgMs > 0) {
        const diff = ((day.ms - summary.avgMs) / summary.avgMs) * 100;
        comparison =
          Math.abs(diff) < 0.5
            ? '与区间日均持平'
            : diff > 0
              ? `高于区间日均 ${Math.round(diff)}%`
              : `低于区间日均 ${Math.round(Math.abs(diff))}%`;
      }
      const share = summary.totalMs > 0 ? formatStatPercent(day.ms / summary.totalMs, 0) : '0%';
      noteEl.textContent = `${comparison} · 占区间 ${share}${day.isToday ? ' · 今日数据仍在累计' : ''}`;
    };
    const updateActive = (index: number, pin: boolean): void => {
      activeIndex = clamp(index, 0, count - 1);
      if (pin) this.pinnedDayIndex = activeIndex;
      columns.forEach((column, columnIndex) => column.classList.toggle('is-active', columnIndex === activeIndex));
      const day = series[activeIndex];
      tip.style.setProperty('--tip-x', `${(((activeIndex + 0.5) / count) * 100).toFixed(3)}%`);
      tipDate.textContent = formatMonthDayWeekday(day.day);
      tipValue.textContent = formatStatDuration(day.ms);
      tip.classList.toggle('is-zero', day.ms <= 0);
      updateReadout(activeIndex);
    };
    plot.addEventListener('pointermove', (event) => {
      plot.classList.add('is-hovering');
      const column = (event.target as Element | null)?.closest?.('.lx-bar-col');
      if (!column || !plot.contains(column)) return;
      const index = Number(column.getAttribute('data-index'));
      if (Number.isInteger(index) && index !== activeIndex) updateActive(index, false);
    });
    plot.addEventListener('pointerleave', () => {
      if (plot.dataset.hold !== '1') plot.classList.remove('is-hovering');
      updateActive(this.pinnedDayIndex, false);
    });
    plot.addEventListener('focus', () => plot.classList.add('is-hovering'));
    plot.addEventListener('blur', () => {
      delete plot.dataset.hold;
      plot.classList.remove('is-hovering');
    });
    plot.addEventListener('click', (event) => {
      const column = (event.target as Element | null)?.closest?.('.lx-bar-col');
      if (!column || !plot.contains(column)) return;
      const index = Number(column.getAttribute('data-index'));
      if (Number.isInteger(index)) {
        plot.dataset.hold = '1';
        plot.classList.add('is-hovering');
        updateActive(index, true);
        plot.focus({ preventScroll: true });
      }
    });
    plot.addEventListener('keydown', (event) => {
      let next: number | null = null;
      if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') next = activeIndex - 1;
      else if (event.key === 'ArrowRight' || event.key === 'ArrowDown') next = activeIndex + 1;
      else if (event.key === 'Home') next = 0;
      else if (event.key === 'End') next = count - 1;
      if (next === null) return;
      event.preventDefault();
      plot.dataset.hold = '1';
      plot.classList.add('is-hovering');
      updateActive(next, true);
    });
    updateActive(activeIndex, false);

    return h(
      'div',
      { class: 'lx-panel lx-trend-panel' },
      h('div', { class: 'lx-trend-head' }, readout, facts),
      h('div', { class: 'lx-plot-scroll' }, plot),
    );
  }

  /* ----------------------------- 02 时间习惯 ----------------------------- */

  private buildTimeSection(): HTMLElement {
    return h(
      'section',
      { class: 'lx-section lx-time-section', 'aria-labelledby': 'lx-time-title' },
      this.sectionHead(
        '02',
        'TIME · 时间分布',
        'lx-time-title',
        '收听时段分布',
        '星期分布按每日记录汇总；24 小时分布自本版本起累计，历史记录不补算。',
      ),
      h('div', { class: 'lx-time-grid' }, this.buildWeekCard(), this.buildHourCard()),
    );
  }

  private buildWeekCard(): HTMLElement {
    const weekday = this.archive.weekday;
    const card = h('article', { class: 'lx-card lx-week-card' });
    card.appendChild(
      h(
        'header',
        { class: 'lx-card-head' },
        h(
          'div',
          { class: 'lx-card-title-wrap' },
          h('span', { class: 'lx-card-kicker' }, 'WEEKLY · 星期分布'),
          h('h3', { class: 'lx-card-title' }, '星期收听分布'),
        ),
        h('span', { class: 'lx-badge' }, '按日明细汇总'),
      ),
    );
    if (weekday.totalMs <= 0) {
      card.appendChild(
        h('div', { class: 'lx-inline-empty' }, h('strong', null, '暂无星期分布数据'), h('span', null, '播放歌曲并产生收听时长后，这里会按星期汇总。')),
      );
      return card;
    }
    const maxWeekday = weekday.peak?.ms ?? 0;
    const list = h('div', { class: 'lx-week-list', role: 'list', 'aria-label': '星期收听时长分布' });
    for (const slot of weekday.slots) {
      const isPeak = weekday.peak?.weekday === slot.weekday;
      const width = maxWeekday > 0 && slot.ms > 0 ? Math.max(4, (slot.ms / maxWeekday) * 100) : 0;
      list.appendChild(
        h(
          'div',
          { class: `lx-week-row${isPeak ? ' is-peak' : ''}${slot.ms <= 0 ? ' is-zero' : ''}`, role: 'listitem' },
          h('span', { class: 'lx-week-name' }, slot.label, isPeak ? h('em', { class: 'lx-week-peak-tag' }, '峰值') : null),
          h('div', { class: 'lx-week-track', 'aria-hidden': 'true' }, h('i', { style: `width:${width.toFixed(2)}%` })),
          h('span', { class: 'lx-week-val' }, slot.ms > 0 ? formatStatCompact(slot.ms) : '—'),
        ),
      );
    }
    const weekendShare = weekday.totalMs > 0 ? weekday.weekendMs / weekday.totalMs : 0;
    card.appendChild(list);
    card.appendChild(
      h(
        'footer',
        { class: 'lx-week-foot' },
        h('span', null, '工作日 ', h('strong', null, formatStatCompact(weekday.weekdayMs))),
        h('span', null, '周末 ', h('strong', null, formatStatCompact(weekday.weekendMs))),
        h('span', { class: 'lx-week-foot-share' }, `周末占 ${formatStatPercent(weekendShare, 0)}`),
      ),
    );
    return card;
  }

  private buildHourCard(): HTMLElement {
    const hours = this.archive.hours;
    const card = h('article', { class: 'lx-card lx-hour-card' });
    card.appendChild(
      h(
        'header',
        { class: 'lx-card-head' },
        h(
          'div',
          { class: 'lx-card-title-wrap' },
          h('span', { class: 'lx-card-kicker' }, 'HOURLY · 24 小时分布'),
          h('h3', { class: 'lx-card-title' }, '24 小时收听分布'),
        ),
        h('span', { class: `lx-badge${hours.available ? '' : ' is-pending'}` }, hours.available ? '已累计采样' : '尚未采样'),
      ),
    );

    const clockStage = h('div', { class: 'lx-clock-stage' });
    const centerLabel = h('span', { class: 'lx-clock-center-label' });
    const centerValue = h('strong', { class: 'lx-clock-center-value' });
    const centerMeta = h('small', { class: 'lx-clock-center-meta' });
    const center = h('div', { class: 'lx-clock-center' }, centerLabel, centerValue, centerMeta);

    if (!hours.available) {
      const built = buildHourClockSvg(hours, -1);
      clockStage.append(built.svg, center);
      centerLabel.textContent = '24 小时';
      centerValue.textContent = '暂无数据';
      centerMeta.textContent = '播放后自动记录';
      const aside = h(
        'div',
        { class: 'lx-hour-aside lx-hour-aside--empty' },
        h('span', { class: 'lx-card-kicker' }, '时段分布'),
        h('h4', { class: 'lx-hour-heading' }, '尚未采样，', h('br'), '播放后开始记录。'),
        h('p', { class: 'lx-hour-copy' }, '旧记录只包含日期，没有具体时段。无需设置：从下一次播放起，本机会自动累计 24 小时收听分布。'),
        h(
          'div',
          { class: 'lx-empty-hour-chips' },
          h('span', null, '自动记录'),
          h('span', null, '仅存本机'),
          h('span', null, '不补算历史数据'),
        ),
      );
      card.appendChild(
        h(
          'div',
          { class: 'lx-hour-content' },
          h('div', { class: 'lx-clock-wrap is-pending', role: 'img', 'aria-label': '24 小时钟面：尚未采样，下一次播放开始自动记录' }, clockStage),
          aside,
        ),
      );
      return card;
    }

    const built = buildHourClockSvg(hours, this.activeHour);
    clockStage.append(built.svg, center);
    const wrap = h(
      'div',
      {
        class: 'lx-clock-wrap',
        tabindex: '0',
        role: 'group',
        'aria-label': '24 小时收听分布钟面。按左右方向键逐小时查看。',
      },
      clockStage,
    );
    const spokes = built.spokes;
    let active = clamp(this.activeHour, 0, 23);
    const paintCenter = (hour: number): void => {
      const slot = hours.slots[hour];
      centerLabel.textContent = slot.rangeLabel;
      centerValue.textContent = formatStatCompact(slot.ms);
      centerMeta.textContent = slot.ms > 0 ? `${formatStatPercent(slot.share, 1)} 采样占比` : '该时段暂无采样';
    };
    const applyHour = (hour: number, pin: boolean): void => {
      active = clamp(hour, 0, 23);
      this.activeHour = active;
      if (pin) this.pinnedHour = active;
      spokes.forEach((spoke, index) => spoke.classList.toggle('is-active', index === active));
      paintCenter(active);
      wrap.setAttribute('aria-label', `24 小时收听分布钟面：${hours.slots[active].rangeLabel}，${formatStatDuration(hours.slots[active].ms)}。按左右方向键逐小时查看。`);
    };
    wrap.addEventListener('pointermove', (event) => {
      const hit = (event.target as Element | null)?.closest?.('.lx-hour-hit');
      if (!hit || !wrap.contains(hit)) return;
      const hour = Number(hit.getAttribute('data-hour'));
      if (Number.isInteger(hour) && hour !== active) applyHour(hour, false);
    });
    wrap.addEventListener('pointerleave', () => applyHour(this.pinnedHour, false));
    wrap.addEventListener('click', (event) => {
      const hit = (event.target as Element | null)?.closest?.('.lx-hour-hit');
      if (!hit || !wrap.contains(hit)) return;
      const hour = Number(hit.getAttribute('data-hour'));
      if (Number.isInteger(hour)) {
        applyHour(hour, true);
        wrap.focus({ preventScroll: true });
      }
    });
    wrap.addEventListener('keydown', (event) => {
      let next: number | null = null;
      if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') next = active - 1;
      else if (event.key === 'ArrowRight' || event.key === 'ArrowDown') next = active + 1;
      else if (event.key === 'Home') next = 0;
      else if (event.key === 'End') next = 23;
      if (next === null) return;
      event.preventDefault();
      applyHour((next + 24) % 24, true);
    });
    applyHour(active, false);

    const peak = hours.peak;
    const topList = h('ol', { class: 'lx-hour-top', 'aria-label': '采样最多的三个时段' });
    if (peak) {
      hours.top.forEach((slot, index) => {
        const width = peak.ms > 0 ? Math.max(4, (slot.ms / peak.ms) * 100) : 0;
        topList.appendChild(
          h(
            'li',
            { class: 'lx-hour-top-row' },
            h('span', { class: 'lx-hour-top-rank' }, `0${index + 1}`),
            h('span', { class: 'lx-hour-top-time' }, slot.rangeLabel),
            h('div', { class: 'lx-hour-top-track', 'aria-hidden': 'true' }, h('i', { style: `width:${width.toFixed(1)}%` })),
            h('span', { class: 'lx-hour-top-val' }, formatStatPercent(slot.share, 1)),
          ),
        );
      });
    }
    const aside = h(
      'div',
      { class: 'lx-hour-aside' },
      h('span', { class: 'lx-card-kicker' }, '时段分布'),
      h('h4', { class: 'lx-hour-heading' }, hours.periodLabel),
      peak
        ? h(
            'p',
            { class: 'lx-hour-copy' },
            h('strong', null, `${pad2(peak.hour)}:00 – ${peak.hour === 23 ? '24' : pad2(peak.hour + 1)}:00`),
            ' 是播放最集中的时段，占已采样时长的 ',
            h('strong', null, formatStatPercent(peak.share, 0)),
            '。',
          )
        : null,
      topList,
      h('p', { class: 'lx-fineprint' }, `时段采样累计 ${formatStatDuration(hours.totalMs)}；可悬停查看，点击或使用方向键逐小时浏览。`),
    );
    card.appendChild(h('div', { class: 'lx-hour-content' }, wrap, aside));
    return card;
  }

  /* ----------------------------- 03 TOP 歌曲 ----------------------------- */

  private currentTracks(): TrackStat[] {
    return this.trackSort === 'time' ? this.archive.topTracksByTime : this.archive.topTracksByPlays;
  }

  private playTrackAt(index: number): void {
    if (!this.options.onPlay) return;
    const rows = this.currentTracks();
    if (index < 0 || index >= rows.length) return;
    this.options.onPlay(rows.map(toOnlineTrack), index);
  }

  private artistButton(name: string, source: string, className: string): HTMLButtonElement {
    const button = h(
      'button',
      { type: 'button', class: className, title: `查看歌手页：${name}` },
      h('span', null, name),
      h('span', { class: 'lx-arrow', 'aria-hidden': 'true' }, ARROW),
    );
    button.addEventListener('click', () => this.options.onOpenArtist?.(name, source));
    return button;
  }

  private buildTracksSection(): HTMLElement {
    const tabs = h('div', { class: 'lx-tabs lx-tabs--text', role: 'tablist', 'aria-label': 'Top 歌曲排序方式' });
    const options: Array<[TrackSort, string]> = [
      ['time', '按收听时长'],
      ['plays', '按播放次数'],
    ];
    for (const [sort, label] of options) {
      const button = h(
        'button',
        {
          type: 'button',
          class: `lx-tab${sort === this.trackSort ? ' is-on' : ''}`,
          role: 'tab',
          'data-track-sort': sort,
          'aria-selected': sort === this.trackSort ? 'true' : 'false',
        },
        label,
      );
      button.addEventListener('click', () => this.setTrackSort(sort));
      tabs.appendChild(button);
    }
    const head = this.sectionHead(
      '03',
      'TOP TRACKS · 曲目排行',
      'lx-tracks-title',
      '收听最多的歌曲',
      '按已记录的曲目数据排序。点击歌名或播放按钮，即可从这首歌开始播放。',
      tabs,
    );
    this.tracksBody = h('div', { class: 'lx-tracks-body' });
    const section = h(
      'section',
      { class: 'lx-section lx-tracks-section', 'aria-labelledby': 'lx-tracks-title' },
      head,
      this.tracksBody,
    );
    this.renderTracksBody();
    return section;
  }

  private setTrackSort(sort: TrackSort): void {
    if (sort === this.trackSort) return;
    this.trackSort = sort;
    this.root.querySelectorAll<HTMLButtonElement>('[data-track-sort]').forEach((button) => {
      const on = button.getAttribute('data-track-sort') === sort;
      button.classList.toggle('is-on', on);
      button.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    this.renderTracksBody();
  }

  private renderTracksBody(): void {
    if (!this.tracksBody) return;
    const sort = this.trackSort;
    const tracks = this.currentTracks();
    if (!tracks.length) {
      this.tracksBody.replaceChildren(
        h(
          'div',
          { class: 'lx-panel lx-inline-empty lx-inline-empty--panel' },
          h('strong', null, '暂无可排行的曲目'),
          h('span', null, '产生实际收听时长后，歌曲会按所选维度显示在这里。'),
        ),
      );
      return;
    }
    const featured = tracks[0];
    const rest = tracks.slice(1);
    const primaryValue = (row: TrackStat): string => (sort === 'time' ? formatStatCompact(row.ms) : `${row.plays} 次`);
    const secondaryValue = (row: TrackStat): string => (sort === 'time' ? `${row.plays} 次播放` : formatStatCompact(row.ms));
    const metric = (row: TrackStat): number => (sort === 'time' ? row.ms : row.plays);
    const maxMetric = Math.max(1, metric(featured));

    const featureArtist = featured.artist
      ? this.artistButton(featured.artist, featured.source, 'lx-artist-link lx-feature-artist')
      : h('span', { class: 'lx-feature-artist lx-feature-artist--unknown' }, '未知歌手');
    const featurePlay = h(
      'button',
      {
        type: 'button',
        class: 'lx-play-btn',
        'data-play-index': '0',
        'aria-label': `播放 ${featured.title || '未知歌曲'}`,
      },
      icon('play', 17),
      h('span', null, '播放这首'),
    );
    featurePlay.addEventListener('click', () => this.playTrackAt(0));
    const featureInfo = h(
      'div',
      { class: 'lx-feature-info' },
      h('span', { class: 'lx-card-kicker' }, 'TOP TRACK · 第 1 位'),
      h('h3', { class: 'lx-feature-title', title: featured.title || '未知歌曲' }, featured.title || '未知歌曲'),
      featureArtist,
      h(
        'dl',
        { class: 'lx-feature-stats' },
        h(
          'div',
          null,
          h('dt', null, sort === 'time' ? '收听时长' : '播放次数'),
          h('dd', null, primaryValue(featured)),
        ),
        h(
          'div',
          null,
          h('dt', null, sort === 'time' ? '播放次数' : '收听时长'),
          h('dd', null, sort === 'time' ? `${featured.plays} 次` : formatStatCompact(featured.ms)),
        ),
        h(
          'div',
          null,
          h('dt', null, '占累计时长'),
          h('dd', null, formatStatPercent(featured.share, 1)),
        ),
      ),
      h(
        'div',
        { class: 'lx-feature-foot' },
        featurePlay,
        h('span', { class: 'lx-source-tag' }, h('i', { class: 'lx-source-dot', 'aria-hidden': 'true' }), sourceLabel(featured.source)),
      ),
    );
    const feature = h(
      'article',
      { class: 'lx-feature' },
      h(
        'div',
        { class: 'lx-feature-art' },
        h('div', { class: 'lx-feature-disc', 'aria-hidden': 'true' }),
        h('div', { class: 'lx-feature-cover' }, this.media.cover(featured, 520, 'lx-feature-cover-img', false)),
        h('span', { class: 'lx-feature-stamp' }, 'NO.1'),
        h('span', { class: 'lx-feature-caption' }, '按所选维度排名第 1 位'),
      ),
      featureInfo,
    );

    const list = h('ol', { class: 'lx-track-list', 'aria-label': '歌曲排行' });
    rest.forEach((row, offset) => {
      const index = offset + 1;
      const width = Math.max(4, (metric(row) / maxMetric) * 100);
      const titleButton = h(
        'button',
        { type: 'button', class: 'lx-track-title-btn', title: `播放 ${row.title || '未知歌曲'}` },
        row.title || '未知歌曲',
      );
      titleButton.addEventListener('click', () => this.playTrackAt(index));
      const sub = h('div', { class: 'lx-track-sub' });
      if (row.artist) sub.appendChild(this.artistButton(row.artist, row.source, 'lx-artist-link lx-track-artist'));
      else sub.appendChild(h('span', { class: 'lx-track-artist lx-track-artist--unknown' }, '未知歌手'));
      sub.appendChild(h('span', { class: 'lx-track-source' }, `· ${sourceLabel(row.source)}`));
      const playButton = h(
        'button',
        { type: 'button', class: 'lx-row-play', 'aria-label': `播放 ${row.title || '未知歌曲'}` },
        icon('play', 16),
      );
      playButton.addEventListener('click', () => this.playTrackAt(index));
      list.appendChild(
        h(
          'li',
          { class: 'lx-track-row' },
          h('span', { class: 'lx-track-rank', 'aria-hidden': 'true' }, pad2(row.rank)),
          h('div', { class: 'lx-track-cover' }, this.media.cover(row, 160, 'lx-track-cover-img')),
          h(
            'div',
            { class: 'lx-track-main' },
            titleButton,
            sub,
            h('div', { class: 'lx-track-bar', 'aria-hidden': 'true' }, h('i', { style: `width:${width.toFixed(2)}%` })),
          ),
          h(
            'div',
            { class: 'lx-track-value' },
            h('strong', null, primaryValue(row)),
            h('small', null, secondaryValue(row)),
          ),
          playButton,
        ),
      );
    });
    const note = h(
      'p',
      { class: 'lx-tracks-note' },
      sort === 'time'
        ? '统计口径：按实际收听时长排序；播放次数在每次开始播放时累计。'
        : '统计口径：按播放次数排序；仅开始播放、尚未产生收听时长的曲目也包含在内。',
    );
    const stage = h('div', { class: `lx-tracks-stage${rest.length ? '' : ' is-solo'}` }, feature, rest.length ? list : null);
    this.tracksBody.replaceChildren(stage, note);
  }

  /* ----------------------------- 04 歌手与来源 ----------------------------- */

  private buildPeopleSection(): HTMLElement {
    const artists = this.archive.topArtists;
    const artistCard = h('article', { class: 'lx-card lx-artists-card' });
    artistCard.appendChild(
      h(
        'header',
        { class: 'lx-card-head' },
        h(
          'div',
          { class: 'lx-card-title-wrap' },
          h('span', { class: 'lx-card-kicker' }, 'ARTISTS · 常听歌手'),
          h('h3', { class: 'lx-card-title' }, '常听歌手'),
        ),
        h('span', { class: 'lx-badge' }, `前 ${Math.max(artists.length, 1)} 位`),
      ),
    );
    if (artists.length) {
      const maxMs = artists[0].ms;
      const list = h('ol', { class: 'lx-artist-list' });
      artists.forEach((artist) => {
        const width = maxMs > 0 ? Math.max(4, (artist.ms / maxMs) * 100) : 0;
        const nameButton = h(
          'button',
          { type: 'button', class: 'lx-artist-name', title: `查看歌手页：${artist.name}` },
          h('span', null, artist.name),
          h('span', { class: 'lx-arrow', 'aria-hidden': 'true' }, ARROW),
        );
        nameButton.addEventListener('click', () => this.options.onOpenArtist?.(artist.name, artist.source));
        list.appendChild(
          h(
            'li',
            { class: 'lx-artist-row' },
            h('span', { class: 'lx-artist-rank', 'aria-hidden': 'true' }, pad2(artist.rank)),
            this.media.avatar(artist.name, artist.rank),
            h(
              'div',
              { class: 'lx-artist-body' },
              nameButton,
              h('div', { class: 'lx-artist-bar', 'aria-hidden': 'true' }, h('i', { style: `width:${width.toFixed(2)}%` })),
              h(
                'div',
                { class: 'lx-artist-meta' },
                h('span', null, `${artist.trackCount} 首曲目`),
                h('span', { class: 'lx-artist-top-track', title: artist.topTrack.title || '' }, `代表曲目：《${artist.topTrack.title || '未知歌曲'}》`),
              ),
            ),
            h(
              'div',
              { class: 'lx-artist-value' },
              h('strong', null, formatStatCompact(artist.ms)),
              h('small', null, `${formatStatPercent(artist.share, 1)} · ${artist.plays} 次播放`),
            ),
          ),
        );
      });
      artistCard.appendChild(list);
    } else {
      artistCard.appendChild(
        h('div', { class: 'lx-inline-empty' }, h('strong', null, '暂无歌手数据'), h('span', null, '有署名的歌曲产生收听时长后，会显示在这里。')),
      );
    }

    const sourceCard = this.buildSourceCard();
    const section = h(
      'section',
      { class: 'lx-section lx-people-section', 'aria-labelledby': 'lx-people-title' },
      this.sectionHead(
        '04',
        'ARTISTS & PLATFORMS · 歌手与平台',
        'lx-people-title',
        '常听歌手与平台分布',
        '歌手按原始署名合并统计，点击名字可打开歌手页；平台占比按曲目累计收听时长计算。',
      ),
      h('div', { class: 'lx-people-grid' }, artistCard, sourceCard),
    );
    return section;
  }

  private buildSourceCard(): HTMLElement {
    const sources = this.archive.sources;
    const card = h('article', { class: 'lx-card lx-sources-card' });
    card.appendChild(
      h(
        'header',
        { class: 'lx-card-head' },
        h(
          'div',
          { class: 'lx-card-title-wrap' },
          h('span', { class: 'lx-card-kicker' }, 'PLATFORMS · 平台分布'),
          h('h3', { class: 'lx-card-title' }, '播放来源分布'),
        ),
        h('span', { class: 'lx-badge' }, '按收听时长计算'),
      ),
    );
    if (!sources.length) {
      card.appendChild(
        h('div', { class: 'lx-inline-empty' }, h('strong', null, '暂无平台来源数据'), h('span', null, '产生实际收听时长后，这里会按平台汇总。')),
      );
      return card;
    }
    const maxLegend = 5;
    interface GroupedSource extends SourceStat {
      label: string;
      tone: number;
    }
    let grouped: GroupedSource[];
    if (sources.length <= maxLegend) {
      grouped = sources.map((source, index) => ({
        ...source,
        label: sourceLabel(source.source),
        tone: Math.min(index, 4),
      }));
    } else {
      const head = sources.slice(0, maxLegend - 1).map((source, index) => ({
        ...source,
        label: sourceLabel(source.source),
        tone: index,
      }));
      const tail = sources.slice(maxLegend - 1);
      const tailMs = tail.reduce((sum, source) => sum + source.ms, 0);
      const tailPlays = tail.reduce((sum, source) => sum + source.plays, 0);
      const tailTracks = tail.reduce((sum, source) => sum + source.trackCount, 0);
      head.push({
        source: '__other__',
        label: '其他平台',
        tone: 4,
        ms: tailMs,
        plays: tailPlays,
        trackCount: tailTracks,
        share: tail.reduce((sum, source) => sum + source.share, 0),
      });
      grouped = head;
    }
    const totalShare = grouped.reduce((sum, item) => sum + item.share, 0) || 1;
    const stack = h('div', {
      class: 'lx-source-stack',
      role: 'img',
      'aria-label': `平台分布：${grouped.map((item) => `${item.label} ${formatStatPercent(item.share, 1)}`).join('，')}`,
    });
    for (const item of grouped) {
      const widthPct = (item.share / totalShare) * 100;
      stack.appendChild(
        h(
          'span',
          {
            class: 'lx-source-seg',
            'data-tone': String(item.tone),
            style: `width:${widthPct.toFixed(3)}%`,
            title: `${item.label} · ${formatStatPercent(item.share, 1)}`,
          },
          widthPct >= 13 ? h('em', null, formatStatPercent(item.share, 0)) : null,
        ),
      );
    }
    const legend = h('ul', { class: 'lx-source-legend' });
    for (const item of grouped) {
      legend.appendChild(
        h(
          'li',
          { class: 'lx-source-row' },
          h('span', { class: 'lx-source-swatch', 'data-tone': String(item.tone), 'aria-hidden': 'true' }),
          h(
            'div',
            { class: 'lx-source-main' },
            h('strong', null, item.label),
            h('small', null, `${item.trackCount} 首曲目 · ${item.plays} 次播放`),
          ),
          h('span', { class: 'lx-source-value' }, h('strong', null, formatStatPercent(item.share, 1)), h('small', null, formatStatCompact(item.ms))),
        ),
      );
    }
    card.appendChild(
      h(
        'div',
        { class: 'lx-source-content' },
        stack,
        legend,
        h('p', { class: 'lx-fineprint' }, '平台占比按有收听时长的曲目汇总；仅开始播放、尚未产生时长的曲目不参与计算。'),
      ),
    );
    return card;
  }

  /* ----------------------------- 页脚 ----------------------------- */

  private buildFooter(showClear: boolean): HTMLElement {
    const footer = h(
      'footer',
      { class: 'lx-footer' },
      h(
        'div',
        { class: 'lx-footer-note' },
        h('span', { class: 'lx-footer-mark' }, h('i', { class: 'lx-footer-dot', 'aria-hidden': 'true' }), 'LOCAL DATA · 仅存本机'),
        h(
          'p',
          null,
          '以上数据来自本机实际播放记录：暂停或未播放的时间不计入，数据仅保存在这台设备，不会上传。每日明细保留最近 90 天，曲目记录保留最近 2000 首；24 小时分布自本版本起累计，历史记录不补算。',
        ),
      ),
      showClear
        ? (() => {
            const button = h(
              'button',
              { type: 'button', class: 'lx-clear-btn', title: '清除全部本机收听统计' },
              icon('trash', 15),
              h('span', null, '清除收听统计'),
            );
            button.addEventListener('click', () => this.options.onClear?.());
            return button;
          })()
        : null,
    );
    return footer;
  }
}

/** 构建完整收听统计视图。每次进入页面用最新快照构建一次。 */
export function createStatsPageView(options: StatsPageOptions): HTMLElement {
  return new StatsPageView(options).root;
}
