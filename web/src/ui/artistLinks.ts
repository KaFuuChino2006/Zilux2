/**
 * 歌曲多歌手链接的纯数据层（不碰 DOM，供 node:test 直接加载）。
 *
 * 目标：把各来源形态不一的曲目数据归一化成 `ArtistRef[]`，并给出「原文不变、
 * 每个名字可单独定位」的展示片段。规则：
 *  1) 来源给出歌手数组（netease `ar[]` / `artists[]`、QQ `singer[]` / `singers[]`）时
 *     严格按数组逐个取，绝不再拆分数组里的单个名字；
 *  2) 只有歌手字符串时，按常见分隔符保守切分：` / `、`、`、`feat.` / `ft.` / `featuring`、
 *     `&` / `＆`、`;` / `；`；
 *  3) 单个名字里的 `/`（`AC/DC`）、撇号（`Guns N' Roses`）不拆；常见带 `&` 的乐队名
 *     （`Simon & Garfunkel` 等）走保护名单整体保留；不确定的写法宁可不拆；
 *  4) 展示文案永远保留原文（含原始分隔符与空格），只有无法与原文对齐时才按解析结果重建。
 */

export interface ArtistRef {
  /** 歌手名（已去首尾空白）。 */
  name: string;
  /** 来源提供的歌手 id（没有就不带）。 */
  id?: string;
  /** 数据来源，如 'netease' / 'qq' / 'local'。 */
  source?: string;
  /** 歌手头像（仅当来源显式提供时）。 */
  avatar?: string;
}

export type ArtistTextPart =
  | { type: 'artist'; text: string }
  | { type: 'separator'; text: string };

export type ArtistDisplayPart =
  | { type: 'artist'; text: string; artist: ArtistRef }
  | { type: 'separator'; text: string };

export interface ArtistDisplay {
  /** 解析出的歌手（保持来源顺序，不去重）。 */
  refs: ArtistRef[];
  /** 与原文一一对应的片段：artist 片段带 ArtistRef，separator 片段是静态分隔文本。 */
  parts: ArtistDisplayPart[];
  /** 完整显示文案（等于各 parts[].text 拼接）。 */
  text: string;
  /** true 表示歌手来自来源数组（严格逐个，不做字符串切分）。 */
  structured: boolean;
}

export interface ArtistTrackLike {
  artist?: unknown;
  artistId?: unknown;
  artistAvatar?: unknown;
  source?: unknown;
  artists?: unknown;
  ar?: unknown;
  singer?: unknown;
  singers?: unknown;
}

export type ArtistInput = ArtistTrackLike | string | readonly unknown[] | null | undefined;

/** 这些占位文案不是可跳转的真实歌手。 */
const PLACEHOLDER_NAMES = new Set([
  '未知歌手',
  '未知艺人',
  '未知艺术家',
  '未知',
  'unknown artist',
  'unknown',
  'various artists',
]);

/**
 * 常见「名字里本来就有 &」的单个艺人/组合：整体保留，不把 & 当成分隔符。
 * 仅影响字符串切分；来源提供数组时数组优先，不受此表影响。
 */
const PROTECTED_SINGLE_ARTISTS = new Set([
  'simon & garfunkel',
  'hall & oates',
  'the mamas & the papas',
  'mamas & the papas',
  'crosby, stills & nash',
  'crosby, stills, nash & young',
  'peter, paul & mary',
  'brooks & dunn',
  'big & rich',
  'martha & the vandellas',
  'ike & tina turner',
  'ashford & simpson',
  'kool & the gang',
  'kc & the sunshine band',
  'peaches & herb',
  'captain & tennille',
  'womack & womack',
  'macklemore & ryan lewis',
  'sly & the family stone',
  'sly & robbie',
  'gerry & the pacemakers',
  'huey lewis & the news',
  'katrina & the waves',
  'the b-52\'s',
  'guns n\' roses',
  'ac/dc',
]);

/**
 * 分隔符正则（顺序有意义）：
 *  - ` / ` / ` ／ `：两侧必须有空白，单个名字里的 `/` 不算；
 *  - `、` `;` `；`：中英文顿号与分号；
 *  - ` feat. ` / ` ft. ` / ` featuring `：两侧必须是空白（词边界）；
 *  - `&` / `＆`：可有可无空白（`A&B`、`A & B` 都拆，保护名单除外）。
 */
const SEPARATOR_RE = /\s+\/\s+|\s+／\s+|\s*[;；、]\s*|\s+(?:feat\.?|ft\.?|featuring)\s+|\s*[&＆]\s*|(?<!\S)[/／](?!\S)/gi;

function textOf(value: unknown): string | undefined {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed ? trimmed : undefined;
  }
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return undefined;
}

function isWhitespace(char: string | undefined): boolean {
  return char !== undefined && /\s/.test(char);
}

interface NameRange {
  start: number;
  end: number;
  name: string;
}

/** 原文里受保护的单体名字区间（如 "Simon & Garfunkel" 里的 & 不当分隔符）。 */
function protectedSpans(raw: string): Array<[number, number]> {
  const lower = raw.toLowerCase();
  const spans: Array<[number, number]> = [];
  for (const name of PROTECTED_SINGLE_ARTISTS) {
    let from = 0;
    for (;;) {
      const index = lower.indexOf(name, from);
      if (index < 0) break;
      spans.push([index, index + name.length]);
      from = index + name.length;
    }
  }
  return spans;
}

/** 找出字符串里每个歌手名字的区间（已去首尾空白）。 */
function artistNameRanges(raw: string): NameRange[] {
  const spans = protectedSpans(raw);
  const ranges: NameRange[] = [];
  const pushRange = (from: number, to: number): void => {
    let start = from;
    let end = to;
    while (start < end && isWhitespace(raw[start])) start += 1;
    while (end > start && isWhitespace(raw[end - 1])) end -= 1;
    if (end > start) ranges.push({ start, end, name: raw.slice(start, end) });
  };
  SEPARATOR_RE.lastIndex = 0;
  let cursor = 0;
  let match: RegExpExecArray | null;
  while ((match = SEPARATOR_RE.exec(raw)) !== null) {
    const matched = match[0];
    if (matched.length === 0) {
      SEPARATOR_RE.lastIndex += 1;
      continue;
    }
    const sepStart = match.index;
    const sepEnd = sepStart + matched.length;
    if (spans.some(([from, to]) => sepStart >= from && sepStart < to)) continue;
    pushRange(cursor, sepStart);
    cursor = sepEnd;
  }
  pushRange(cursor, raw.length);
  return ranges;
}

function mergeSeparators(parts: ArtistTextPart[]): ArtistTextPart[] {
  const merged: ArtistTextPart[] = [];
  for (const part of parts) {
    const last = merged[merged.length - 1];
    if (part.type === 'separator' && last && last.type === 'separator') {
      last.text += part.text;
    } else {
      merged.push({ ...part });
    }
  }
  return merged;
}

/**
 * 把歌手字符串切成「歌手片段 + 静态分隔片段」，所有片段首尾相接严格等于原文。
 * 空串/纯空白返回空数组或仅分隔片段（没有 artist 片段）。
 */
export function splitArtistText(raw: unknown): ArtistTextPart[] {
  if (typeof raw !== 'string' || raw.length === 0) return [];
  const ranges = artistNameRanges(raw);
  if (ranges.length === 0) return [{ type: 'separator', text: raw }];
  const parts: ArtistTextPart[] = [];
  let cursor = 0;
  for (const range of ranges) {
    if (range.start > cursor) parts.push({ type: 'separator', text: raw.slice(cursor, range.start) });
    parts.push({ type: 'artist', text: range.name });
    cursor = range.end;
  }
  if (cursor < raw.length) parts.push({ type: 'separator', text: raw.slice(cursor) });
  return mergeSeparators(parts);
}

/** 仅切分名字（不含分隔片段）。 */
export function splitArtistNames(raw: unknown): string[] {
  return splitArtistText(raw).flatMap((part) => (part.type === 'artist' ? [part.text] : []));
}

const STRUCTURED_FIELDS = ['artists', 'ar', 'singer', 'singers'] as const;

function pickId(record: Record<string, unknown>): string | undefined {
  return textOf(record.id) ?? textOf(record.artistId) ?? textOf(record.mid) ?? textOf(record.artistMid);
}

function pickName(record: Record<string, unknown>): string | undefined {
  return (
    textOf(record.name) ??
    textOf(record.artistName) ??
    textOf(record.nickname) ??
    textOf(record.singerName) ??
    textOf(record.title)
  );
}

function pickAvatar(record: Record<string, unknown>): string | undefined {
  return (
    textOf(record.avatar) ??
    textOf(record.picUrl) ??
    textOf(record.cover) ??
    textOf(record.img1v1Url) ??
    textOf(record.artistAvatar)
  );
}

/** 归一化来源数组（字符串或对象均可），空项/无名字项跳过。 */
function normalizeArtistList(list: readonly unknown[], baseSource: string | undefined): ArtistRef[] {
  const refs: ArtistRef[] = [];
  for (const entry of list) {
    if (typeof entry === 'string') {
      const name = entry.trim();
      if (!name) continue;
      const ref: ArtistRef = { name };
      if (baseSource) ref.source = baseSource;
      refs.push(ref);
      continue;
    }
    if (!entry || typeof entry !== 'object') continue;
    const record = entry as Record<string, unknown>;
    const name = pickName(record);
    if (!name) continue;
    const ref: ArtistRef = { name };
    const id = pickId(record);
    const source = textOf(record.source) ?? baseSource;
    const avatar = pickAvatar(record);
    if (id) ref.id = id;
    if (source) ref.source = source;
    if (avatar) ref.avatar = avatar;
    refs.push(ref);
  }
  return refs;
}

/** 优先读取来源数组；没有非空数组时返回 null（表示应回退到字符串切分）。 */
function readStructuredRefs(input: ArtistTrackLike): ArtistRef[] | null {
  const baseSource = textOf(input.source);
  const record = input as Record<string, unknown>;
  for (const field of STRUCTURED_FIELDS) {
    const value = record[field];
    if (!Array.isArray(value)) continue;
    const refs = normalizeArtistList(value, baseSource);
    if (refs.length > 0) return refs;
  }
  return null;
}

function refsFromString(raw: string, extras: { source?: string; id?: string; avatar?: string }): ArtistRef[] {
  const names = splitArtistNames(raw);
  const refs: ArtistRef[] = names.map((name) => {
    const ref: ArtistRef = { name };
    if (extras.source) ref.source = extras.source;
    return ref;
  });
  if (refs.length === 0) return refs;
  // 曲目级 artistId / artistAvatar 只属于首位（主）歌手。
  if (extras.id) refs[0]!.id = extras.id;
  if (extras.avatar) refs[0]!.avatar = extras.avatar;
  return refs;
}

/**
 * 曲目 → 歌手列表。
 *  - 源提供数组：严格逐个（对象取 name + id/picUrl 等，字符串项原样保留）；
 *  - 仅字符串：保守切分（见文件头规则）；
 *  - 数组为空或缺失：回退到 `artist` 字符串。
 */
export function resolveArtistRefs(input: ArtistInput): ArtistRef[] {
  if (input === null || input === undefined) return [];
  if (typeof input === 'string') return refsFromString(input, {});
  if (Array.isArray(input)) return normalizeArtistList(input, undefined);
  if (typeof input !== 'object') return [];
  const track = input as ArtistTrackLike;
  const structured = readStructuredRefs(track);
  if (structured) return structured;
  const raw = typeof track.artist === 'string' ? track.artist : '';
  return refsFromString(raw, {
    source: textOf(track.source),
    id: textOf(track.artistId),
    avatar: textOf(track.artistAvatar),
  });
}

/**
 * 曲目 → 展示片段（保留原文）。`parts` 里所有片段文本拼接恒等于 `text`。
 * 若结构化名字与字符串原文对不上（例如源把多位歌手压成自定义文案），
 * 回退为按解析结果以 ' / ' 拼接，保证每个名字仍可独立点击。
 */
export function resolveArtistDisplay(input: ArtistInput): ArtistDisplay {
  let refs: ArtistRef[];
  let structured = false;
  let raw = '';

  if (input === null || input === undefined) {
    return { refs: [], parts: [], text: '', structured: false };
  }
  if (typeof input === 'string') {
    raw = input;
    refs = refsFromString(raw, {});
  } else if (Array.isArray(input)) {
    refs = normalizeArtistList(input, undefined);
    structured = true;
  } else if (typeof input === 'object') {
    const track = input as ArtistTrackLike;
    // 结构化数组与展示原文可能同时存在（如搜索归一化后的曲目）：
    // 原文用于保留 "、"/"&"/"feat." 等分隔写法，数组只决定可点击的歌手与元数据。
    raw = typeof track.artist === 'string' ? track.artist : '';
    const fromArrays = readStructuredRefs(track);
    if (fromArrays) {
      refs = fromArrays;
      structured = true;
    } else {
      refs = refsFromString(raw, {
        source: textOf(track.source),
        id: textOf(track.artistId),
        avatar: textOf(track.artistAvatar),
      });
    }
  } else {
    return { refs: [], parts: [], text: '', structured: false };
  }

  if (refs.length === 0) {
    const parts: ArtistDisplayPart[] = raw ? [{ type: 'separator', text: raw }] : [];
    return { refs: [], parts, text: raw, structured };
  }

  if (raw.trim().length > 0) {
    const tokens = splitArtistText(raw);
    const names = tokens.flatMap((part) => (part.type === 'artist' ? [part.text] : []));
    if (names.length === refs.length && names.every((name, index) => name === refs[index]!.name)) {
      let artistIndex = 0;
      const parts: ArtistDisplayPart[] = tokens.map((part) => {
        if (part.type === 'separator') return { type: 'separator', text: part.text };
        const artist = refs[artistIndex];
        artistIndex += 1;
        return { type: 'artist', text: part.text, artist: artist! };
      });
      return { refs, parts, text: parts.map((part) => part.text).join(''), structured };
    }
  }

  // 回退：按解析结果重建展示（结构化数组与自定义文案无法逐字对齐时）。
  const parts: ArtistDisplayPart[] = [];
  refs.forEach((artist, index) => {
    if (index > 0) parts.push({ type: 'separator', text: ' / ' });
    parts.push({ type: 'artist', text: artist.name, artist });
  });
  return { refs, parts, text: parts.map((part) => part.text).join(''), structured };
}

/** 是否是可跳转的真实歌手名（过滤「未知歌手」等占位与纯分隔符碎片）。 */
export function isLinkableArtistName(name: unknown): boolean {
  if (typeof name !== 'string') return false;
  const trimmed = name.trim();
  if (!trimmed) return false;
  if (PLACEHOLDER_NAMES.has(trimmed.toLowerCase())) return false;
  if (/^[\s/／、,，&＆;；|]+$/.test(trimmed)) return false;
  return true;
}

/** 稳定的歌手目标 key（用于测试断言与去重缓存）。 */
export function artistRefKey(artist: ArtistRef): string {
  return `${artist.source ?? ''}\u0001${artist.id ?? ''}\u0001${artist.name}`;
}
