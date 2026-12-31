import { accountOf } from '../core/account';
import { api, fetchFeed } from '../online/client';
import type { OnlineTrack } from '../online/types';
import { ui } from './theme';
import { h, icon, toast } from './dom';
import { playQueue, playerState, setLookaheadRefill, subscribeQueueSwitch } from './player';
import '../styles/soda-listen.css';

type Scene = { id: string; title: string; cover: string };
let request = 0;
const owner = () => {
  const account = accountOf('soda');
  return account.loggedIn ? account.userId ?? '' : null;
};

async function batch(radio: string, first: boolean) {
  const { tracks } = await api<{tracks: OnlineTrack[]}>('/api/soda/listen',
    { radio, first: first ? '1' : '0' }, 15000);
  const key = (t: OnlineTrack) => t.id.split('|')[0];
  const seen = new Set(first ? [] : playerState().queue.map(key));
  return tracks.filter(t => {
    if (!t.playable || seen.has(key(t))) return false;
    seen.add(key(t));
    return true;
  });
}

async function startRadio(radio: string, name: string, user: string) {
  const ticket = ++request;
  const off = subscribeQueueSwitch(() => { if (ticket === request) request++; });
  const active = () => ticket === request && owner() === user;
  try {
    toast('正在连接汽水 · ' + name);
    const tracks = await batch(radio, true);
    if (!active()) return;
    if (!tracks.length) return toast('暂时没有可播放的歌曲');
    off();
    playQueue(tracks);
    setLookaheadRefill({ remaining: 3, load: async () => {
      for (let i = 0; i < 2 && owner() === user; i++) {
        const next = await batch(radio, false);
        if (owner() !== user) return [];
        if (next.length) return next;
      }
      return [];
    } });
  } catch {
    if (active()) toast('汽水连接失败，请稍后重试');
  } finally { off(); }
}

function button(label: string, action: () => void, detail?: string, cover?: string) {
  const el = h('button', { type: 'button', title: label },
    cover ? h('img', { src: cover, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer' }) : null,
    h('span', {}, h('strong', {text: label}), detail ? h('small', {text: detail}) : null));
  el.onclick = action;
  return el;
}

type SwapPanel = (body: HTMLElement, next: HTMLElement) => void;
let cached: { swap: SwapPanel; user: string; day: string; root: HTMLElement } | undefined;
export function sodaListen(swap: SwapPanel) {
  const user = owner();
  if (user === null) { cached = undefined; return null; }
  const day = new Date().toDateString();
  if (cached?.swap === swap && cached.user === user && cached.day === day) return cached.root;
  const root = h('section', {class: ui.section('soda-listen')});
  root.dataset.tileId = 'soda';
  cached = {swap, user, day, root};
  const body = h('div', {class: 'home-provider-body', 'aria-live': 'polite'});
  const daily = button('今日推荐', () => show(daily), '每天一份专属歌单');
  const scenes = button('听歌模式', () => show(scenes), '按心情和场景选歌');
  const mix = button('无限漫游', () => startRadio('mix', '无限漫游', user), '随听随续');
  mix.append(icon('play', 18));
  root.append(h('div', { class: ui.sectionHead() }, h('h2', { class: ui.sectionTitle(), text: '汽水音乐' })), h('div', {class:'soda-modes'}, daily, scenes, mix), body);
  let current: HTMLButtonElement | null = null;
  let revision = 0;
  async function show(tab: HTMLButtonElement, retry = false) {
    if (user === null || owner() !== user) return;
    const id = ++revision;
    current = current === tab && !retry ? null : tab;
    for (const entry of [daily, scenes]) entry.setAttribute('aria-expanded', String(current === entry));
    const panel = h('div', { class: 'home-provider-panel soda-options' });
    swap(body, panel);
    if (!current) return;
    panel.textContent = '正在加载…';
    try {
      let items: HTMLElement[];
      if (tab === daily) {
        const { tracks } = await fetchFeed('soda', 'daily', 18);
        const songs = tracks.filter(t => t.playable);
        items = songs.map((t,i) => button(t.title, () => playQueue(songs,i), t.artist,t.cover));
        if (items.length) items.unshift(button('播放全部', () => playQueue(songs), songs.length + ' 首'));
      } else {
        const data = await api<{scenes: Scene[]}>('/api/soda/listen', {}, 15000);
        items = data.scenes.map(s => button(s.title, () => startRadio(s.id,s.title,user), undefined,s.cover));
      }
      if (revision !== id || owner() !== user) return;
      if (items.length) { swap(body, h('div', { class: panel.className }, ...items)); return; }
    } catch { /* Show an inline retry action below. */ }
    if (revision === id) swap(body, h('div', { class: panel.className }, button('暂时没有内容，点击重试', () => show(tab,true))));
  }
  return root;
}

