/**
 * 本地缓存清理。
 *
 * 只清「可重新生成的纯缓存键」（见 LOCAL_CACHE_KEYS / LOCAL_CACHE_PREFIXES），
 * 不碰设置镜像、主题、歌词偏移、搜索历史、用户预设等个人数据。
 *
 * 设置预设的保存 / 加载已拆到 `settingsPresets.ts`；旧的「设置导入导出」按钮组已移除。
 */

export interface LocalCacheKey {
  key: string;
  label: string;
}

/**
 * 默认可清空的纯缓存键（重新生成即可，丢了不心疼）。
 * 注意：不包含 zilux2.settings / theme / accentColor / lyricOffsets / 搜索历史 / 自定义 EQ 预设等用户数据。
 */
export const LOCAL_CACHE_KEYS: readonly LocalCacheKey[] = [
  { key: 'zilux2.appBgImage', label: '自定义背景图片' },
  { key: 'zilux2.analysisDemo', label: '音频分析演示缓存' },
  { key: 'zilux2.qualityBySource', label: '按平台记住的音质缓存' },
  { key: 'zilux2.airplayVolumes', label: 'AirPlay 设备音量缓存' },
  { key: 'zilux2.airplayLatencyMs', label: 'AirPlay 延迟校准缓存' },
  { key: 'zilux2.localFolder', label: '本地音乐文件夹缓存' },
];

/** 默认可清空的前缀（实验性功能缓存）。 */
export const LOCAL_CACHE_PREFIXES: readonly string[] = ['zilux2.experimental.'];

/** 额外可清空的键（设置镜像 / 播放进度等），调用方按需显式传入。 */
export const EXTRA_CACHE_KEYS: readonly LocalCacheKey[] = [
  { key: 'zilux2.lastPlay', label: '上次播放记录' },
  { key: 'zilux2.playMode', label: '播放模式缓存' },
];

export interface ClearLocalCachesOptions {
  /** 显式指定要清的键（默认 LOCAL_CACHE_KEYS）。 */
  keys?: readonly string[];
  /** 显式指定前缀（默认 LOCAL_CACHE_PREFIXES；传 [] 关闭前缀扫描）。 */
  prefixes?: readonly string[];
}

export interface ClearLocalCachesResult {
  /** 实际删掉的键。 */
  cleared: string[];
  /** 本来就不存在的键。 */
  absent: string[];
}

/** 清理指定 localStorage 键 + 前缀匹配键，返回清了哪些。 */
export function clearLocalCaches(options: ClearLocalCachesOptions = {}): ClearLocalCachesResult {
  const keys = options.keys ?? LOCAL_CACHE_KEYS.map((item) => item.key);
  const prefixes = options.prefixes ?? LOCAL_CACHE_PREFIXES;
  const targets = new Set<string>(keys);

  if (prefixes.length > 0) {
    try {
      for (let index = 0; index < window.localStorage.length; index += 1) {
        const key = window.localStorage.key(index);
        if (!key) continue;
        if (prefixes.some((prefix) => key.startsWith(prefix))) targets.add(key);
      }
    } catch (err) {
      console.warn('[settingsIO] 枚举 localStorage 失败', err);
    }
  }

  const cleared: string[] = [];
  const absent: string[] = [];
  for (const key of targets) {
    try {
      if (window.localStorage.getItem(key) === null) {
        absent.push(key);
        continue;
      }
      window.localStorage.removeItem(key);
      cleared.push(key);
    } catch (err) {
      console.warn(`[settingsIO] 清理 ${key} 失败`, err);
      absent.push(key);
    }
  }
  cleared.sort();
  absent.sort();
  return { cleared, absent };
}
