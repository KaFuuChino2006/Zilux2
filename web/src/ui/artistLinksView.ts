/// <reference types="vite/client" />
/**
 * 歌曲多歌手链接的 DOM 渲染层。
 *
 *  - 每个歌手一个独立的原生 `<button type="button" class="artist-link">`，
 *    分隔符是静态 `<span class="artist-sep" aria-hidden="true">`（只负责原文观感，不响应点击）。
 *  - 点击/键盘 Enter/Space 只打开被点的那个歌手页；click/dblclick/pointerdown 都在按钮层
 *    阻止冒泡，不会触发整行播放、选中或拖选。播放条歌手名保持纯文本，不使用本模块。
 *  - 本地曲目（source === 'local'）的按钮带 `data-artist-local="1"`，由 App 的捕获层接管，
 *    跳本地歌手页；本模块的按钮处理器对本地按钮不再重复打开在线歌手页。
 *  - 页面入口统一走 search-enhance 的 `openArtistPage`：有真实 id 传 id，没有就只传名字兜底。
 */
import { h } from './dom';
import { openArtistPage } from './artistPage';
import {
  isLinkableArtistName,
  resolveArtistDisplay,
  type ArtistInput,
  type ArtistRef,
} from './artistLinks';
import '../styles/artistLinks.css';

export const ARTIST_PLACEHOLDER = '未知歌手';

export interface ArtistLineOptions {
  /** 无歌手时的占位文案；传 '' 表示留空（例如快捷面板尚未播放时）。默认「未知歌手」。 */
  placeholder?: string;
}

const lineSignatures = new WeakMap<HTMLElement, string>();

/** 打开歌手页的统一适配：只把有效字段交给 openArtistPage（缺省 source 由对方按 netease 处理）。 */
export function openArtistTarget(artist: ArtistRef): void {
  const target: { name: string; id?: string; source?: string; avatar?: string } = { name: artist.name };
  if (artist.id) target.id = artist.id;
  if (artist.source) target.source = artist.source;
  if (artist.avatar) target.avatar = artist.avatar;
  try {
    openArtistPage(target);
  } catch (error) {
    console.warn('[artistLinks] openArtistPage failed', error);
  }
}

function artistButton(artist: ArtistRef, ordinal: number): HTMLButtonElement {
  const button = h('button', {
    class: 'artist-link',
    type: 'button',
    title: `查看歌手 ${artist.name}`,
    'data-artist-index': String(ordinal),
    'data-artist-name': artist.name,
    draggable: 'false',
    text: artist.name,
  }) as HTMLButtonElement;
  if (artist.id) button.dataset.artistId = artist.id;
  if (artist.source) button.dataset.artistSource = artist.source;
  if (artist.avatar) button.dataset.artistAvatar = artist.avatar;
  if (artist.source === 'local') button.dataset.artistLocal = '1';

  button.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    // 本地曲目由 App 捕获层打开本地歌手页；这里不重复打开在线页。
    if (artist.source === 'local') return;
    openArtistTarget(artist);
  });
  // 双击歌手名不应触发行的双击播放（upnext）或其它双击手势。
  button.addEventListener('dblclick', (event) => {
    event.preventDefault();
    event.stopPropagation();
  });
  // 行/卡片可能在 pointerdown 上做选中或拖选手势；从歌手按钮按下的指针不参与。
  button.addEventListener('pointerdown', (event) => {
    event.stopPropagation();
  });
  // Enter / Space 由原生 button 合成 click；阻止冒泡避免外层 keydown 抢走按键或触发全局空格播放。
  button.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ' ' || event.key === 'Spacebar' || event.code === 'Space') {
      event.stopPropagation();
    }
  });
  return button;
}

/**
 * 生成歌手行的子节点片段：歌手按钮 + 原样分隔符；无歌手时是占位文本（或空）。
 * 不修改容器本身，方便调用方直接 `append` / `replaceChildren`。
 */
export function buildArtistContent(track: ArtistInput, options: ArtistLineOptions = {}): DocumentFragment {
  const fragment = document.createDocumentFragment();
  const display = resolveArtistDisplay(track);
  if (display.refs.length === 0) {
    const placeholder = options.placeholder ?? ARTIST_PLACEHOLDER;
    if (placeholder) fragment.append(document.createTextNode(placeholder));
    return fragment;
  }
  let ordinal = 0;
  for (const part of display.parts) {
    if (part.type === 'separator') {
      if (part.text) fragment.append(h('span', { class: 'artist-sep', 'aria-hidden': 'true', text: part.text }));
      continue;
    }
    const artist = part.artist;
    if (!isLinkableArtistName(artist.name)) {
      fragment.append(h('span', { class: 'artist-plain', text: part.text }));
      continue;
    }
    fragment.append(artistButton(artist, ordinal));
    ordinal += 1;
  }
  return fragment;
}

/**
 * 创建整行歌手节点：保留原有类名并追加 `artist-line`（供样式把旧的整行 hover/手型覆盖成行内按钮）。
 * 例：`artistLine('div', 'track-artist', track)`。
 */
export function artistLine<K extends 'div' | 'span' | 'p'>(
  tag: K,
  className: string,
  track: ArtistInput,
  options: ArtistLineOptions = {},
): HTMLElementTagNameMap[K] {
  const node = h(tag, { class: `${className} artist-line` });
  node.append(buildArtistContent(track, options));
  return node;
}

function signatureOf(track: ArtistInput, placeholder: string): string {
  const display = resolveArtistDisplay(track);
  if (display.refs.length === 0) return `empty\u0001${placeholder}`;
  return display.parts
    .map((part) => {
      if (part.type === 'separator') return `s:${part.text}`;
      const artist = part.artist;
      return `a:${part.text}\u0004${artist.name}\u0004${artist.id ?? ''}\u0004${artist.source ?? ''}\u0004${artist.avatar ?? ''}`;
    })
    .join('\u0005');
}

/**
 * 给长期存在的容器（快捷面板、下一首卡片等列表）更新歌手行：
 * 内容签名没变就不动 DOM（不会打断 hover / 焦点），变了才重建按钮。
 */
export function paintArtistLine(container: HTMLElement, track: ArtistInput, options: ArtistLineOptions = {}): void {
  const placeholder = options.placeholder ?? ARTIST_PLACEHOLDER;
  const signature = signatureOf(track, placeholder);
  if (lineSignatures.get(container) === signature) return;
  lineSignatures.set(container, signature);
  container.replaceChildren(buildArtistContent(track, { ...options, placeholder }));
}
