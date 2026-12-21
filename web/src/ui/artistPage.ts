/**
 * 在线歌手独立页的统一入口（搜索升级）。
 *
 * 搜索面板、歌曲行里的多歌手链接（artistLinksView）以及其它页面都通过这里打开
 * 同一个歌手页与同一套 hash 历史，不再各自维护浮层。
 */
import type { ArtistTarget } from '../search/searchModel';
import { searchController } from './searchPage';

export type { ArtistTarget };

/**
 * 打开独立歌手页。
 * @param artist 歌手定位信息；至少给 name。有 id/source（网易云或 QQ）时直接拉取官方歌手详情，
 *               缺 id 时会按名字解析，其它来源退化为按名字聚合的歌曲列表。
 * @returns 是否成功进入页面（name 为空时返回 false）。
 */
export function openArtistPage(artist: ArtistTarget | string): boolean {
  try {
    const target: ArtistTarget = typeof artist === 'string' ? { name: artist } : artist;
    return searchController.openArtist(target);
  } catch (error) {
    console.warn('[artistPage] openArtistPage failed', error);
    return false;
  }
}

/** 关闭当前歌手页（只在当前浮层正显示歌手页时生效，返回到真实上一页）。 */
export function closeArtistPage(): void {
  searchController.closeArtistPage();
}
