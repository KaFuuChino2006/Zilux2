/**
 * 「推荐歌单」整页的数据聚合。
 *
 * 四个平台各自取自己的推荐内容，互不阻塞：某个平台未登录、风控或超时，
 * 只把该分区标为读取失败，其他分区照常展示。
 */

import type { LibraryPlaylist } from '../core/library';
import { fetchHotPlaylists } from '../online/client';
import { fetchRecommendedPlaylists } from '../online/discover';
import type { RecommendSource as DiscoverRecommendSource } from '../online/discover';

export type RecommendSource = 'qq' | 'netease' | 'kugou' | 'soda';
export type RecommendFeed = 'hot' | 'recommend';

export interface RecommendSectionSpec {
  source: RecommendSource;
  feed: RecommendFeed;
  /** 分区标题（平台名） */
  label: string;
  /** 分区副标题（取的是该平台的哪一组推荐） */
  hint: string;
  limit: number;
}

export interface RecommendSection extends RecommendSectionSpec {
  items: LibraryPlaylist[];
  failed: boolean;
}

/** 每个平台默认先展示一小组卡片，其余内容可在分区内展开。 */
export const RECOMMEND_PREVIEW_COUNT = 12;

/** 四平台固定顺序：QQ 音乐、网易云、酷狗、汽水。 */
export const RECOMMEND_SECTION_SPECS: readonly RecommendSectionSpec[] = [
  { source: 'qq', feed: 'hot', label: 'QQ 音乐', hint: '音乐馆热门歌单', limit: 40 },
  { source: 'netease', feed: 'hot', label: '网易云音乐', hint: '热门歌单', limit: 40 },
  { source: 'kugou', feed: 'hot', label: '酷狗音乐', hint: '热门歌单', limit: 40 },
  { source: 'soda', feed: 'recommend', label: '汽水音乐', hint: '推荐歌单', limit: 30 },
];

/** 读取一次推荐页的全部平台；任何单平台失败都不会让整个函数 reject。 */
export async function fetchRecommendSections(): Promise<RecommendSection[]> {
  return Promise.all(
    RECOMMEND_SECTION_SPECS.map(async (spec): Promise<RecommendSection> => {
      try {
        if (spec.feed === 'recommend') {
          const page = await fetchRecommendedPlaylists(spec.source as DiscoverRecommendSource, 0, Math.min(spec.limit, 30));
          const items: LibraryPlaylist[] = page.playlists.slice(0, spec.limit).map((item) => ({
            source: 'soda',
            id: item.id,
            title: item.title,
            cover: item.cover || undefined,
            count: Number.isFinite(item.count) ? item.count : 0,
            creator: item.creator || undefined,
          }));
          return { ...spec, items, failed: false };
        }
        const items = await fetchHotPlaylists(spec.source, spec.limit);
        return { ...spec, items: items.slice(0, spec.limit), failed: false };
      } catch (err) {
        console.warn('[recommend] playlist section failed', spec.source, err);
        return { ...spec, items: [], failed: true };
      }
    }),
  );
}
