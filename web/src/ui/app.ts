/// <reference types="vite/client" />
/**
 * 应用外壳：顶栏 / 左 rail / 墙面 / 播放条 / 弹层（搜索、设置、账号、登录）。
 * 新前端只有这一个"页面"，各视图在 stage 内切换。
 */

import '../styles/shortcut-settings.css';
import '../styles/local-library.css';
import '../styles/polish-tools.css';
import '../styles/settings-layout.css';
import '../styles/source-probe.css';
import '../styles/ui-template.css';
import '../styles/responsive-layout.css';
import '../styles/nav-guide.css';
import '../styles/dev-tools.css';
import '../styles/gpu-guard.css';
import '../styles/recommend.css';
import '../styles/stats-page.css';
import { applyGlassBaseOpacity, applyGlassFrost, createGlassFrostField, installLiquidGlass } from './liquidGlass';
import QRCode from 'qrcode';

/** 迷你播放器状态记忆键：刷新/崩溃恢复后用来向宿主复核窗口态。 */
const MINI_MODE_KEY = 'zilux2.miniMode';

/**
 * 海报封面兜底：只有「缺封面」的海报才去联网补图，而且等它真正滚进视口附近再查。
 * 喜欢墙一次能挂几百张海报，逐张触发 searchOnline 会瞬间打出几百个搜索请求。
 */
const posterCoverTargets = new WeakMap<Element, { img: HTMLImageElement; track: OnlineTrack }>();
let posterCoverObserver: IntersectionObserver | null = null;

async function resolvePosterCover(img: HTMLImageElement, track: OnlineTrack): Promise<void> {
  if (track.cover) return;
  const found = await lookupCover(track);
  if (!found || !img.isConnected) return;
  track.cover = found;
  img.src = onlineArtwork(track, 300);
}

function observePosterCover(img: HTMLImageElement, track: OnlineTrack): void {
  if (typeof IntersectionObserver === 'undefined') {
    void resolvePosterCover(img, track);
    return;
  }
  if (!posterCoverObserver) {
    posterCoverObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const target = posterCoverTargets.get(entry.target);
          posterCoverObserver?.unobserve(entry.target);
          posterCoverTargets.delete(entry.target);
          if (target) void resolvePosterCover(target.img, target.track);
        }
      },
      { rootMargin: '600px 0px' },
    );
  }
  posterCoverTargets.set(img, { img, track });
  posterCoverObserver.observe(img);
}
import {
  accountOf,
  accountSnapshotLoaded,
  getAccounts,
  importCookie,
  logout,
  onAccountChange,
  onAccountIssue,
  recentAccountIssues,
  refreshAccounts,
  verifyAccounts,
  type AccountSource,
} from '../core/account';
import {
  platformLoginProviders,
  type PlatformLoginHandle,
  type PlatformLoginHost,
} from '../core/pluginPlatform';
import { fetchLibraryOverview, fetchPlaylist, refreshLibrary } from '../core/library';
import type { LibraryPlaylist } from '../core/library';
import {
  COLOR_MODE_LABELS,
  EQ_BAND_FREQS,
  EQ_GAIN_MAX,
  EQ_GAIN_MIN,
  EQ_PRESET_IDS,
  EQ_PRESET_LABELS,
  EQ_PRESETS,
  DEFAULT_SETTINGS,
  FADE_CURVES,
  FADE_IN_MS,
  FADE_OUT_MS,
  FADE_VOCAL_TAIL_MS,
  formatShortcutForDisplay,
  getSettings,
  MINI_SIZE_DIMS,
  MINI_SIZE_LABELS,
  normalizeShortcutBinding,
  onSettingsChange,
  patchSettings,
  resetSettings,
  SHORTCUT_ACTIONS,
  SHORTCUT_DEFAULTS,
  SHORTCUT_LABELS,
  SLEEP_FADE_SECONDS_CHOICES,
  SLEEP_TIMER_ACTIONS,
  shortcutBindingFromEvent,
  type CloseAction,
  type DesktopLyricsStyle,
  type DesktopLyricsWeight,
  type EqPreset,
  type FadeCurve,
  type SettingsChangeMeta,
  type SettingsPatch,
  type ShortcutAction,
  type SleepTimerAction,
} from '../core/settings';
import {
  formatClockMinutes,
  formatScheduleCountdown,
  nextColorScheduleTransition,
  parseClockMinutes,
  resolveColorScheduleTheme,
} from '../core/colorSchedule';
import {
  chooseSunLocation,
  getSunScheduleState,
  onSunScheduleState,
  refreshSunTimes,
  searchSunLocations,
  useAutomaticSunLocation,
} from '../core/sunSchedule';
import type { SunPlace } from '../core/sunTimes';
import { addLikedTrack, api, checkLikedMany, clearMvmp3Cache, fetchFeed, fetchHotPlaylists, fetchMvmp3Cache, fetchRecentMerged, onlineEndpoint, onlineReady, qualityForSource, removeLikedTrack, searchOnline, setQualityForSource, setStreamQuality } from '../online/client';
import type { FeedKind } from '../online/client';
import { lyricAlignEnabled, lyricAlignMode, lyricAlignTrustEnabled, setLyricAlignEnabled, setLyricAlignTrustEnabled } from '../online/lyricAlign';
import type { OnlineSource, OnlineTrack, StreamQuality } from '../online/types';
import { SOURCE_LABEL } from '../online/types';
import {
  appendPluginQuickTabContributions,
  buildPluginFullSettingsPage,
  onPluginQuickSettingsChanged,
  pluginFullPages,
  pluginQuickPageByTabKey,
  pluginQuickPages,
  pluginQuickTabNote,
  renderPluginQuickTabPage,
} from './pluginSettingsRegistry';

/** 单首分析的等待上限：宿主取流+解码+STFT 再慢也不该超过这个数，超时按失败处理。 */
const ANALYSIS_TIMEOUT_MS = 25_000;
import {
  accountSourceIds,
  sourceDescriptors,
  sourceHasDaily30,
  sourceIds,
  sourceLoginMode,
  sourceMeta,
  sourceQualities,
  sourceSupportsLikedWrite,
} from '../online/sources';
import { coverAtWidth, onlineArtwork } from '../online/artwork';
import { analysisKey, analyzeTrack, cachedAnalysis, ensureEnhancedAnalysis } from '../online/analysis';
import type { AnalysisResult } from '../online/analysis';
import { resolveMixSources, saveMixSources, type MixKind } from './mixSources';
import { fetchRecommendSections, RECOMMEND_PREVIEW_COUNT, RECOMMEND_SECTION_SPECS, type RecommendSection } from './recommend';
import { buildAnalysisSection } from './analysisSection';
import { buildStemsModelsSection } from './stemsModelsSection';
import { createSourceProbePanel } from './sourceProbePanel';
import { autoPlaySettings, listAutoPlayPlaylists, onAutoPlayChange, saveAutoPlaySettings, type AutoPlayPlaylistGroup, type AutoPlaySource } from './autoPlay';
import {
  buildCrossfadeSection,
  bpmOverrideOf,
  CROSSFADE_BAR_CHOICES,
  CROSSFADE_BEAT_CHOICES,
  CROSSFADE_LENGTH_CHOICES,
  captureCrossfadeOverride,
  effectiveCrossfadeSettings,
  overrideKeyOfTrack,
  playlistOverrideOf,
  readCrossfadeDebug,
  setPlaylistOverride,
  setTrackOverride,
  trackOverrideOf,
  readCrossfadeSettings,
  setBpmOverride,
  writeCrossfadeSettings,
  subscribeCrossfadeDebug,
  suppressNextCrossfade,
  crossfadeLiveSnapshot,
  crossfadeV3LabSnapshot,
  crossfadeIsFading, onStemModelStatus
} from './crossfadeDeck';
import { createMixHud, type MixHudHandle } from './mixHud';
import { openV3MixLab } from './v3MixLab';
import { confirmDialog } from './confirmDialog';
import { installAdvancedHandoff } from '../audio/installAdvancedHandoff';
import { createEqCurve } from './eqCurve';
import { localArtists, localTracks, type LocalArtist } from './localArtists';
import {
  EXPERIMENTAL_SOURCES,
  experimentalSourceEnabled,
  hasExperimentalSources,
  setExperimentalSourceEnabled,
} from '../online/experimental';
import { lookupCover } from '../online/coverLookup';
import { h, icon, toast, fmtTime, Disposers } from './dom';
import {
  buildGuideSettingsPanel,
  dismissGuidePageTip,
  guidePageEntered,
  guideSettingsPaneEntered,
  guideUnseenCount,
  onGuideChange,
  openGuideHub,
} from './guide';
import { createFxDailyStage, type FxDailyStage } from './fxDailyStage';
import { createAppOutputControl, createSystemAudioPanel } from './audioOutputControls';
import { createMicMixPanel } from './micMixPanel';
import { buildLiveLyricsSettingsSection } from './liveLyricsOutputSettings';
import { buildPluginSettingsSection } from './pluginSettingsSection';
import { createShortcutRows } from './shortcutRow';
import { audioTapState, disposeAudioTap, nativeOutputHealth } from '../core/audioTap';
import { exportPlaylistJson, exportPlaylistM3u, mergePlaylist, parsePlaylist, playlistQuery, type ParsedPlaylist } from './playlistIO';
import { disposeMetronome } from '../core/metronome';
import {
  addLocalFolder,
  deleteLocalTracks,
  initLocalLibrary,
  localFolders,
  localLibrary,
  onLocalLibraryChange,
  onLocalResult,
  openLocalFolder,
  pickAdditionalLocalFolder,
  pickLocalFolder,
  rememberedFolder,
  relOf,
  removeLocalFolder,
  revealLocalTrack,
  trackOf,
  writeLocalTags,
} from './local';
import { isLocalLiked, likedLocalKeys, subscribe as subscribeLocalLikes, toggleLocalLike } from './localLikes';
import {
  addTracks as addTracksToPlaylist,
  createPlaylist,
  deletePlaylist,
  getPlaylist,
  listPlaylists,
  renamePlaylist,
  subscribe as subscribeLocalPlaylists,
  trackKeyOfTrack,
  tracksOfKeys,
} from './localPlaylists';
import {
  createSmartPlaylist,
  deleteSmartPlaylist,
  listSmartPlaylists,
  subscribeSmartPlaylists,
} from './smartPlaylists';
import {
  readListeningStats,
  recordListenStart,
  recordListenTime,
  resetListeningStats,
} from './listeningStats';
import { createStatsPageView } from './statsPage';
import { openTagEditor } from './tagEditor';
import { buildEqPresetManager } from './eqPresets';
import { buildSearchHistoryPanel, recordSearch, type SearchHistoryPanelHandle } from './searchHistory';
import { openTrackMenu, type TrackMenuItem } from './trackMenu';
import { clearLocalCaches } from './settingsIO';
import { buildSettingsPresetPanel } from './settingsPresets';
import {
  CACHE_LIMIT_MAX_MB,
  CACHE_LIMIT_MIN_MB,
  CACHE_LIMIT_STEP_MB,
  enforceCacheLimit,
  measureLocalCache,
  readCacheLimitMb,
  writeCacheLimitMb,
} from './cacheSettings';
import { buildSleepTimerPanel, completeSleepTimer, getSleepTimerState, subscribeSleepTimer } from './sleepTimer';
import { bgLyricsCoverStyle, lumiereEffectOn, setBgLyricsCoverStyle, type BgLyricsCoverStyle } from './bgLyricsCover';
import { fetchOptions, pageImmersiveEnabled, pageWallpaperSwitch, patchOptions, setPageWallpaper } from '../wallpaper/client';
import { hasPluginContribution } from '../core/pluginRuntime';
import {
  onPluginSlotsChanged, pluginQuickTabSlot, pluginQuickTabSlots, pluginRailSlot, pluginRailSlots,
  type PluginQuickTabHandle, type PluginRailHandle, type PluginRailHost, type RegisteredPluginQuickTab, type RegisteredPluginRail,
} from '../core/pluginSlots';
import {
  BG_BRIGHTNESS_MAX,
  BG_BRIGHTNESS_MIN,
  bgLyricsBlurLevel,
  bgLyricsBrightness,
  bgLyricsFillMode,
  bgLyricsWallDim,
  setBgLyricsBlurLevel,
  setBgLyricsBrightness,
  setBgLyricsFillMode,
  setBgLyricsWallDim,
  type BgLyricsBlurLevel,
  type BgLyricsFillMode,
} from './bgLyricsCover';
import { currentLyricDisplay, currentLyricSource, lyricGrowMode, lyricMatchMinScore, lyricOffsetOf, LYRIC_UNSUNG_PRESETS, lyricsBackgroundMode, lyricSolidColor, lyricTranslationEnabled, setLyricSolidColor, setLyricTranslationEnabled, lyricsLumiereMode, lyricUnsungColor, LyricsView, primeLyrics, setLyricGrowMode, setLyricsBackgroundMode, setLyricsLumiereMode, setLyricMatchMinScore, setLyricOffset, setLyricUnsungColor, updateCurrentLyricLine, lyricMatchText, applyLyricAlignToggle, applyLyricAlignMode, refreshLyricAlign } from './lyrics';
import { sakuraOptions, sakuraOption, setSakuraOption, type SakuraOption } from './sakura';
import { availableLumiereModes, isLyricEffectInstalled, lyricEffectInfo, onLyricEffectsChanged } from './lyricEffectRegistry';
import { onLyricMatch } from './lyrics';
import { OnlineError, onOnlineChange } from '../online/client';
import {
  CHORUS_PREVIEW_MAX_CHOICES,
  CHORUS_PREVIEW_START_CHOICES,
  chorusPreviewDelayChoices,
  readChorusPreviewSettings,
  registerPreviewTrack,
  stopChorusPreview,
  takePreviewElement,
  writeChorusPreviewSettings,
} from './chorusPreview';
import { loudnessEnabled, nightModeEnabled, setLoudnessEnabled, setNightModeEnabled } from './loudness';
import { createSceneBoardView, type SceneBoardHandle } from './sceneBoard';
import { orderUpcomingByMix } from './automix';
import { installStagePulse } from './stagePulse';
import { setVisiblePages } from './pageLifecycle';
import { LYRIC_STYLES, lyricStyle, setLyricStyle } from './lyricStyle';
import { mountVisualizerPanel } from './lyricsVisualizer';
import { LYRIC_FONT_LANGS, lyricFontFamily, lyricFontOverrides, lyricFontStackOf, modeFont, modeFontFamily, onLyricFont, setLyricFontFamily, setModeFontFamily, type LyricFontLang } from './lyricFont';
import {
  analysisForTrack,
  clearHotCue,
  cycleMode,
  getBarLoop,
  getHotCues,
  getPlaybackSpeed,
  moveQueueItem,
  next,
  onPlayer,
  playAt,
  playAtHard,
  playQueue,
  playerState,
  peekUpcoming,
  prev,
  queueAppend,
  queueNext,
  removeQueueItem,
  refreshCurrentLiked,
  refreshLoudness,
  adoptPlayingElement,
  replaceQueue,
  seek,
  setPlaybackSpeed,
  setQueueRefill,
  setVolume,
  subscribeQueueSwitch,
  toggle,
  toggleBarLoop,
  toggleHotCue,
  toggleLiked,
  type PlayerState,
  onTrackEnded,
  setPauseAtTrackEnd,
  activeAudioElement,
} from './player';
import { host, hostAvailable, postMessage, getSystemFonts, getWindowState, getShortcutsState, onMiniMode, onMiniCover, onFullscreen, onShortcutsState, onSystemFonts, onWindowState, onScreens, reportAppVolume, updateDesktopLyrics, type HostScreen, type UpdateSnapshot } from '../core/bridge';
import { BlockEntrance, MAX_TARGETS } from './blockEntrance';

/*
 * 桌面背景歌词的多选屏。
 * 宿主在页面 ready 时就推一次 screens 事件（见 WebViewHost.PostScreens），这里只缓存 + 重绘，
 * 打开设置面板不会再向宿主「读显示屏」；万一没收到，3 秒内最多补问一次。
 */
let hostScreens: HostScreen[] = [];
let hostScreensBound = false;
let hostScreensRequestedAt = 0;
interface ScreenPickerEntry {
  el: HTMLElement;
  paint: () => void;
}
const screenPickers = new Set<ScreenPickerEntry>();
let screenSettingsBound = false;

function bindHostScreens(): void {
  if (hostScreensBound) return;
  hostScreensBound = true;
  onScreens((list) => {
    hostScreens = list;
    for (const entry of Array.from(screenPickers)) {
      if (!entry.el.isConnected) {
        screenPickers.delete(entry);
        continue;
      }
      entry.paint();
    }
  });
  // 设置变化（在另一处改了勾选）时，已挂载的选择器跟着回读。
  if (!screenSettingsBound) {
    screenSettingsBound = true;
    onSettingsChange(({ general }, { previous }) => {
      if (general.backgroundLyricsScreens.join('\n') === previous.general.backgroundLyricsScreens.join('\n')) return;
      for (const entry of Array.from(screenPickers)) {
        if (entry.el.isConnected) entry.paint();
      }
    });
  }
}

function requestScreensSoon(): void {
  if (hostScreens.length > 0) return;
  const now = Date.now();
  if (now - hostScreensRequestedAt < 3000) return;
  hostScreensRequestedAt = now;
  host.requestScreens();
}

/** 屏幕多选框：设置页与便捷设置共用同一份宿主缓存。 */
function createScreenPicker(scope: Disposers | null): { el: HTMLElement; setVisible: (visible: boolean) => void } {
  // 旧面板整体重建后，它留下的注册已经脱离文档：这里顺手清掉，注册表不会越切越多。
  for (const entry of Array.from(screenPickers)) {
    if (!entry.el.isConnected) screenPickers.delete(entry);
  }
  const el = document.createElement('div');
  el.className = 'bg-lyrics-screens';
  const paint = (): void => {
    el.replaceChildren();
    if (hostScreens.length === 0) {
      const loading = document.createElement('div');
      loading.className = 'field-hint';
      loading.textContent = '未取到显示器信息';
      el.append(loading);
      return;
    }
    const picked = getSettings().general.backgroundLyricsScreens;
    for (const screen of hostScreens) {
      const row = document.createElement('label');
      row.className = 'bg-lyrics-screen';
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.className = 'bg-lyrics-screen-input';
      box.dataset.screenKey = screen.key;
      box.checked = picked.length === 0 ? screen.primary : picked.includes(screen.key);
      box.addEventListener('change', () => {
        const keys = Array.from(el.querySelectorAll<HTMLInputElement>('input[data-screen-key]'))
          .filter((input) => input.checked)
          .map((input) => input.dataset.screenKey ?? '')
          .filter((key) => key.length > 0);
        patchSettings({ general: { backgroundLyricsScreens: keys } });
        toast(keys.length === 0 ? '背景歌词：回到主屏' : `背景歌词：已选择 ${keys.length} 块屏`);
      });
      // 版式对齐系统「显示」设置：左侧勾选框，中间两行（显示器 N / 分辨率），右侧「主显示器」标记。
      const body = document.createElement('span');
      body.className = 'bg-lyrics-screen-body';
      const title = document.createElement('span');
      title.className = 'bg-lyrics-screen-title';
      title.textContent = `显示器 ${screen.index}`;
      const meta = document.createElement('span');
      meta.className = 'bg-lyrics-screen-meta';
      meta.textContent = screen.width > 0 && screen.height > 0
        ? `${screen.width} × ${screen.height}`
        : '分辨率未知';
      body.append(title, meta);
      // 勾选框：真实 input 隐藏，视觉层用矢量勾（CSS 描边勾容易歪，改成 SVG 路径）。
      const check = document.createElement('span');
      check.className = 'bg-lyrics-check';
      check.setAttribute('aria-hidden', 'true');
      check.innerHTML = '<svg viewBox="0 0 16 16" focusable="false"><path d="M3.8 8.5 6.7 11.4 12.2 4.9" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
      row.append(box, check, body);
      if (screen.primary) {
        const tag = document.createElement('span');
        tag.className = 'bg-lyrics-screen-tag';
        tag.textContent = '主显示器';
        row.append(tag);
      }
      row.title = `${screen.key}${screen.primary ? '（主显示器）' : ''}`;
      el.append(row);
    }
  };
  const entry = { el, paint };
  screenPickers.add(entry);
  scope?.add(() => screenPickers.delete(entry));
  bindHostScreens();
  paint();
  requestScreensSoon();
  return {
    el,
    setVisible(visible: boolean): void {
      el.hidden = !visible;
      if (visible) requestScreensSoon();
    },
  };
}
import { navDockGuidePending, showNavDockGuide } from './navDockGuide';
import { ClassicHomeEditor } from './classicHomeEditor';
import { setPluginActionHandlers } from '../core/pluginActivation';
import { DiscoverView } from './discover';
import type { DiscoverNavState } from './discover';
import { fetchRadio, fetchRecommendedPlaylists } from '../online/discover';
import { clearDiskCache, fetchDiskCache, setDiskCacheLimit, setStemCacheLimit } from '../online/storage';
import type { DiskCacheUsage } from '../online/storage';
import { heartRadioActive, startHeartRadio, stopHeartRadio } from './heartRadio';
import { openSongInfo, setSongInfoView, songInfoView } from './songInfo';
import { createUpNextToast, type UpNextToastHandle } from './upNextToast';
import { MOTION, cancel as cancelMotion, enter as enterMotion, leave as leaveMotion, prefersReducedMotion } from './motion';
import {
  LOCAL_WALL_ITEMS,
  captureLocalThumbOrigin,
  encodeLocalThumbOrigin,
  forgetLocalWallScroll,
  readLocalWallScroll,
  rememberLocalWallScroll,
  restoreLocalWallScroll,
  shouldKeepLocalScroll,
  type LocalSwitchPlan,
} from './localViewMotion';
import { createSegmented, createSwitch, installSwitchControls, refreshSwitchControls, type SegmentedControl, type SwitchHub } from './switchControl';
import { startStemMode, prefetchStemWindows, onStemWindowProgress, type StemModeHandle, type StemPlaybackMode } from '../core/stemsDeck';
import { readMixTransitionMode, wantsStemSwap } from '../core/mixTransitionMode';
import { ensureStemModel, type StemModelStatus } from '../core/stemsClient';
import { styleLabel } from '../core/automix/styleKit';
import { ProgressDock, formatMib } from './progressDock';
import {
  beginQueueDownload,
  closeDownloadPanel,
  createDownloadEntryButton,
  createDownloadQueueView,
  disposeDownloadQueue,
  initDownloadQueue,
  isDownloadPanelOpen,
  openDownloadPanel,
  type DownloadQueueView,
} from './downloadQueue';
import { closeQualityPicker, openDownloadMenu, openQualityPicker } from './downloadPicker';
import { HomeView, type PlayScope } from './home';
import type { HomeCallbacks, HomeCollection, HomeData, HomeSpecial, HomeSpecialKind } from './home';
import { AccountGate, OverlayAutoClose, gainedLoginSources, type AccountGateMode } from './accountGate';
import { openLyricPicker } from './lyricPicker';
import { readPosterLayout, writePosterLayout, type PosterLayout } from './posterLayout';
import { buildCommentsPanel } from './comments';
import { ACCENT_PRESETS, applyAccentColor, readAccentColor, ui, writeAccentColor, readFollowTrackTheme, writeFollowTrackTheme } from './theme';
import { initTrackAccent, refreshTrackAccent, restoreManualAccent } from './trackAccent';
import { openArtistPage, closeArtistPage, isArtistPageOpen, backFromArtist } from './artist-page';
import { artistLine, paintArtistLine } from './artistLinksView';
import { searchController, openSearchPage as openSearchOverlay } from './searchPage';
import { APP_BG_BLUR, APP_BG_MODE_EVENT, APP_BG_POSITIONS, applyAppBgStyle, pickBackgroundImageFile, readAppBgBlur, readAppBgImage, readAppBgMode, readAppBgPosition, writeAppBgBlur, writeAppBgImage, writeAppBgMode, writeAppBgPosition, type AppBgMode } from './appBackground';
import {
  UPDATE_STATE_TEXT,
  cancelUpdate,
  checkForUpdate,
  downloadUpdate,
  formatBytes,
  installUpdate,
  onUpdateChange,
  openReleasePage,
  updateProgress,
  updateSnapshot,
} from './updates';
import { clearUpdateReminders, updateReminderState } from './updateReminders';
import { installEffectTransparencyToggle } from './lyricTransparencySheet';

type WallKind = 'liked' | 'local' | 'search' | 'feed' | 'playlist' | 'recent' | 'playlists' | 'recommend' | 'moods' | 'mood' | 'smart' | 'stats';

interface WallData {
  kind: WallKind;
  title: string;
  subtitle: string;
  tracks: OnlineTrack[];
  /** 每次搜索独立保存分页结果，返回历史搜索时继续用同一批数据。 */
  search?: { pool: OnlineTrack[]; pending: boolean };
  /** 本地歌单墙关联的歌单 id（用于「添加歌曲」）。 */
  playlistId?: string;
  /** 歌单级过渡记忆的键（`local:<id>` / `online:<source>:<id>`）。 */
  playlistKey?: string;
  /** 智能歌单墙关联的歌单 id（动态保存的场景/推荐快照）。 */
  smartPlaylistId?: string;
  /**
   * 这一面墙是哪个平台的哪种流（只有推荐流才有）：
   * `roam` 要在滚动到底时自动续一批、播放到底时由播放器续接；
   * `similar` 要在顶栏给一个「换一首基准」。
   */
  feedSource?: OnlineSource;
  feedKind?: FeedKind;
  /** 相似歌曲当前的基准曲目（顶栏副标题里要显示它的名字）。 */
  feedSeedTitle?: string;
  /** 基准曲目的 id：换基准时要避开当前这首，否则点了像没反应。 */
  feedSeedId?: string;
}

interface WallPagerEntry {
  source: OnlineSource;
  id: string;
  special: 'liked' | null;
  offset: number;
}

interface WallPager {
  entries: WallPagerEntry[];
  pageSize: number;
}

/** 旧版兜底歌手浮层的启动参数：前进恢复时按原参数重新打开。 */
interface LegacyArtistLaunch {
  source: string;
  name: string;
  id: string | null;
}

/** 前进/后退用的界面快照：只记足以重建当前页面的状态，不缓存 DOM。 */
interface NavSnapshot {
  homeVisible: boolean;
  /** 今日推荐整页（独立于 home/wall 的第三种舞台内容）。 */
  dailyVisible: boolean;
  wallVisible: boolean;
  /** 当前所在的插件整页舞台层（ctx.ui.rail({ kind: 'page' }) 的 slot key），没有为 null。 */
  pluginStage: string | null;
  wall: WallData;
  wallPager: WallPager | null;
  railActive: string | null;
  discover: boolean;
  settingsPane: string | null;
  /** 设置打开前底层的 rail 高亮：前进重新打开设置弹窗时用它恢复底层页。 */
  settingsRail: string | null;
  lyrics: boolean;
  /** 发现页内部状态（标签、筛选、下钻层叠栈）。 */
  discoverState: DiscoverNavState | null;
  /** 今日推荐整页当前是哪一个（daily=今日推荐，radar=私人雷达）。 */
  flowKind: 'daily' | 'radar' | null;
  /** 整页数据是否还在加载：恢复时要重新拉取，并保持“加载中”的加载态。 */
  flowLoading: boolean;
  /** 墙页面数据是否还在加载；恢复时通过 reload 重新发起同一批数据。 */
  wallLoading: boolean;
  reload: (() => void) | null;
  /** 影响墙/发现页显示内容的页内状态。 */
  likedMode: 'all' | OnlineSource;
  localMode: 'songs' | 'artists';
  localQuery: string;
  localArtistFilter: string | null;
  feedRailKey: string | null;
  /** 旧版兜底歌手浮层（打开时记下参数，前进可重新打开）。 */
  legacyArtist: LegacyArtistLaunch | null;
}

interface SheetHandle {
  root: HTMLDivElement;
  body: HTMLDivElement;
  close(): void;
}


/** 无缝过渡倒计时弹窗停留时长（毫秒）：弹出后几秒自动消失，同一轮准备只弹一次。 */
/** 无缝过渡倒计时：准备就绪后常驻显示到开始淡化，不再几秒后自动消失。 */

/** 过渡时长文案：整秒省略小数，否则保留一位小数（如 6.9 秒 / 2 分 12 秒以上只会出现在倒计时里）。 */
function formatFadeSeconds(ms: number): string {
  const seconds = Math.max(0, ms / 1000);
  if (Math.abs(seconds - Math.round(seconds)) < 0.05) return `${Math.round(seconds)} 秒`;
  return `${seconds.toFixed(1)} 秒`;
}

/** 倒计时文案：秒 / 分+秒（用于「将在 X 分 Y 秒后过渡至…」）。 */
function crossfadeSummary(settings: ReturnType<typeof readCrossfadeSettings>): string {
  const style =
    settings.style === 'auto'
      ? '自动风格'
      : settings.style === 'am'
        ? '交融'
        : settings.style === 'equal'
          ? '等功率'
          : '快速切入';
  const length =
    settings.lengthMode === 'auto'
      ? '自适应长度'
      : settings.lengthMode === 'seconds'
        ? `${settings.lengthValue} 秒`
        : settings.lengthMode === 'beats'
          ? `${settings.lengthValue} 拍`
          : settings.lengthMode === 'bars'
            ? `${settings.lengthValue} 小节`
            : '1 乐句';
  const cue =
    settings.cueMode === 'auto'
      ? '自动入场'
      : settings.cueMode === 'drop'
        ? '进 drop'
        : settings.cueMode === 'chorus'
          ? '进副歌'
          : 'intro 后';
  return `${style} · ${length} · ${cue}`;
}

function formatCountdownSpan(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  if (total < 60) return `${total} 秒`;
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return seconds > 0 ? `${minutes} 分 ${seconds} 秒` : `${minutes} 分`;
}

/** 热门歌单播放次数展示。 */
function formatPlays(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '';
  if (value >= 100_000_000) return `${(value / 100_000_000).toFixed(1)} 亿次播放`;
  if (value >= 10_000) return `${(value / 10_000).toFixed(1)} 万次播放`;
  return `${Math.round(value)} 次播放`;
}

const WINDOW_ICON = { minimize: 'minimize', maximize: 'maximize', close: 'close' } as const;

/* ------------------------------------------------------------------ */
/* 设置页：主选项（左侧）/ 子选项（右上）两级导航                      */
/* ------------------------------------------------------------------ */

interface SettingsSubGroupSpec {
  key: string;
  label: string;
  /** 按 `.field-label` 文本精确匹配。 */
  labels?: string[];
  /** 直接子节点自带这些 class 时归入本组。 */
  classes?: string[];
  /** 直接子节点内部出现这些选择器时归入本组（列表 / 曲线 / 操作行等）。 */
  contains?: string[];
  /** 这个 section 标题之后的所有子节点都归入本组（实验功能这类动态字段）。 */
  afterTitle?: string;
  /** 没有命中任何规则时的兜底组。 */
  fallback?: boolean;
}

interface SettingsSubnav {
  bar: HTMLDivElement;
  activeKey(): string;
  activate(key: string, animate?: boolean): void;
  remeasure(): void;
  dispose(): void;
}

/** 设置每个主分类顶部的一句功能说明：先讲这一页管什么，再说关键取舍。 */
const SETTINGS_PANE_NOTES: Record<string, string> = {
  general: '全局偏好：启动画面与窗口行为、关闭/托盘方式、开机自启、语言与桌面歌词。这里的选择会影响到软件启动和退出时的表现。',
  guide: '操作说明与提示：重看任意一段导览、开关“进入新页面时显示提示”、重置全部进度。',
  appearance: '外观与个性化：主题、配色、字体、界面密度、圆角与动效强度；改动会即时套到所有页面。',
  playback: '播放：播放模式、音量与输出设备、淡入淡出、无缝衔接、音质与睡眠定时。这里只影响播放链路。',
  systemAudio: '系统音频：切换 Windows 的默认播放设备，并可把 Zilux2 自己的输出立即送往指定设备；两个快捷键用途不同，这里不录制或调节系统声音。',
  micMix: '麦克风混音：把 Zilux2 的音乐与麦克风输入混成一路，送往 VB-CABLE 虚拟输入，供直播或游戏语音使用；可分别调音乐、麦克风与总增益并测试线路，不改变物理麦克风在系统里的正常收音。',
  sound: '音效：渐变（播放/暂停淡入淡出、暂停时保留人声）与响度动态（音频反应、响度均衡、夜间模式），以及宿主提供的输出处理项；这些听感处理不负责切歌过渡。',
  preview: '试听：控制列表悬停预听的等待时间、起点、音量、最长时长与点击接管；关闭悬停试听后不再自动预听，也不改动正式播放的音量。',
  transition: '自动过渡：混音过渡引擎、自动衔接、手动切歌、过渡预告、时长与风格，以及拍点、速度和响度对齐；不同引擎按需要显示各自的参数。',
  analysis: '分析：查看并触发当前歌曲或下一首的节拍、拍号、拍点与人声段落估算，还可按缓存结果开启节拍器；手动跟拍只用于过渡对齐，不会改写这里的分析。',
  shortcuts: '快捷键：全局媒体键与软件内快捷键的绑定、冲突提示和恢复默认。',
  eq: '均衡器：10 段增益、预设与曲线拖动；改动即时作用于当前输出，可另存预设。',
  downloads: '下载：保存目录、并发数、音质、文件命名与队列行为；队列本身在快捷设置的「下载」页。',
  liveOutput: 'OBS录制/直播设置：把主界面真实的歌词效果输出到直播。通过本机固定地址的浏览器源接入 OBS，可调背景与播放效果，画面自动跟随来源尺寸。',
  plugins: '从 GitHub 插件市场下载、安装和更新，或导入本地 .zplug / .zip 包。查看权限、依赖与启用状态。',
  updates: '更新：自动检查、更新通道、当前版本与更新日志；安装前会保留回滚备份。',
  account: '账号：网易云/QQ 登录状态、同步范围、退出登录与账号切换。',
  data: '存储：缓存占用、备份/恢复、导入导出与迁移；清理前会提示会影响哪些数据。',
  developer: '开发者：实验开关、调试日志、性能面板与危险操作；日常使用不需要改这里。',
};

/** 每个主分类的子选项分组。字段标签必须与构建代码里的字符串完全一致。 */
const SETTINGS_SUBNAV: Record<string, SettingsSubGroupSpec[]> = {
  general: [
    { key: 'startup', label: '启动', labels: ['启动欢迎页', '欢迎称呼', '欢迎副标题', '启动时最大化', '开机自启', '自启动时不显示窗口', '关闭按钮'] },
    {
      key: 'desktop',
      label: '桌面歌词',
      labels: [
        '桌面歌词',
        '桌面歌词样式', '悬浮行数', '悬浮卡片宽度',
        '桌面歌词字号', '桌面歌词粗细', '桌面歌词底色', '桌面歌词锁定', '桌面歌词置顶',
        '桌面背景歌词',
      ],
    },
    // 兜底：以后在这个分类里加字段忘了登记，也不会「切到哪都显示」。
    { key: 'system', label: '系统', labels: ['监控本地文件夹', '系统媒体控制'], fallback: true },
  ],
  appearance: [
    {
      key: 'ui',
      label: '界面',
      labels: ['液态玻璃', '歌曲信息样式', '歌词字号', '播放条常驻展开', '系统字体', '主题配色'],
    },
    { key: 'mini', label: '迷你播放器', labels: ['迷你播放器尺寸', '迷你播放器置顶'] },
    { key: 'background', label: '页面背景', labels: ['页面背景'] },
  ],
  playback: [
    { key: 'play', label: '播放', labels: ['默认平台', '音量', '播放速度', '在线音质偏好', '搜索结果条数'] },
    { key: 'autoplay', label: '自动播放', labels: ['打开软件直接播放', '自动播放来源', '自动播放歌单'] },
    { key: 'sleep', label: '睡眠', labels: ['睡眠定时', '到时渐弱', '到点后'] },
  ],
  sound: [
    {
      key: 'fade',
      label: '渐变',
      labels: ['播放/暂停渐变', '暂停淡出时长', '开始播放淡入时长', '渐变曲线', '人声保留淡出', '人声尾音'],
    },
    { key: 'dynamics', label: '响度与动态', labels: ['音频反应', '响度均衡', '夜间模式'] },
    // 输出选择本来没有归属组，导致「扬声器输出 / 输出切换快捷键」切到哪都常驻。
    { key: 'output', label: '输出', labels: ['扬声器输出', '输出切换快捷键'], fallback: true },
  ],
  shortcuts: [
    { key: 'global', label: '全局快捷键', labels: ['启用全局快捷键', '媒体键始终控制 Zilux2'] },
    { key: 'bindings', label: '组合键', labels: ['恢复默认组合'], contains: ['.shortcut-list', '.shortcut-tip'] },
  ],
  eq: [
    { key: 'basic', label: '基础', labels: ['启用均衡器', '预设', '自定义预设'] },
    { key: 'curve', label: '频段与曲线', contains: ['.eq-curve-card', '.eq-bands'], fallback: true },
  ],
  downloads: [
    { key: 'target', label: '位置与音质', labels: ['下载目录', '下载音质'] },
    { key: 'files', label: '文件与并发', labels: ['下载并发', '文件名模板', '下载完成后打开文件夹'], contains: ['.field-hint'] },
  ],
  updates: [
    { key: 'release', label: '版本与更新', labels: ['当前版本', '更新状态', '更新日志', '下载进度'], contains: ['.updates-actions'] },
    { key: 'auto', label: '自动更新', labels: ['自动检查更新', '更新方式', '更新源', '直连 GitHub'], contains: ['.field-hint'] },
  ],
  data: [
    { key: 'cache', label: '缓存', labels: ['缓存占用', '缓存上限', '缓存位置'] },
    { key: 'library', label: '数据', labels: ['重新同步收藏与歌单', '本地歌曲文件夹', '设置导入导出'] },
    { key: 'experimental', label: '实验功能', afterTitle: '实验功能' },
  ],
};

/**
 * 把已构建好的设置分类整理成「子选项组」：直接子节点按标签/class 搬进
 * `.settings-subpane`，分类标题留在原处（旧 CSS 会隐藏它），子选项条插在标题下面。
 * 返回 null 表示这个分类不需要子选项（不显示 tab 行）。
 */
function decorateSettingsSubnav(
  root: HTMLElement,
  specs: SettingsSubGroupSpec[],
  initialKey: string,
  onSelect: (key: string) => void,
): SettingsSubnav | null {
  if (specs.length < 2) return null;

  const subpanes = new Map<string, HTMLDivElement>();
  for (const spec of specs) {
    const pane = h('div', { class: 'settings-subpane', role: 'tabpanel', 'data-subnav': spec.key });
    pane.hidden = true;
    subpanes.set(spec.key, pane);
  }

  let boundary: SettingsSubGroupSpec | null = null;
  let moved = 0;
  for (const child of Array.from(root.children) as HTMLElement[]) {
    if (child.classList.contains('section-title')) {
      boundary = specs.find((spec) => spec.afterTitle === (child.textContent ?? '').trim()) ?? null;
      continue;
    }
    const label = child.classList.contains('field')
      ? (child.querySelector('.field-label')?.textContent ?? '').trim()
      : '';
    // 先按标签精确归类（字段内部的 .field-hint 等不能把整行抢走），再按内部结构兜底。
    const spec: SettingsSubGroupSpec | null =
      boundary ??
      (label ? specs.find((candidate) => candidate.labels?.includes(label)) : undefined) ??
      specs.find(
        (candidate) =>
          Boolean(candidate.classes?.some((name) => child.classList.contains(name))) ||
          Boolean(candidate.contains?.some((selector) => child.matches(selector) || Boolean(child.querySelector(selector)))),
      ) ??
      specs.find((candidate) => candidate.fallback) ??
      null;
    // 兜底：没登记归属的节点也塞进第一组，否则它会留在 root 里、切到任何子标签都显示
    // （「桌面歌词样式 / 悬浮行数 / 扬声器输出」就是这么漏在外面的）。
    const target = spec ?? specs[0];
    subpanes.get(target.key)?.append(child);
    moved += 1;
  }
  if (moved === 0) return null;

  const bar = h('div', { class: 'settings-subtabs' });
  const track = h('div', { class: 'settings-subtabs-track', role: 'tablist', 'aria-label': '设置子选项' });
  // 滑块与键盘 / ARIA / 宽度补位统一由 switchControl.ts 接管（这里保留滑块占位供内核认领）。
  track.append(h('div', { class: 'settings-subtabs-thumb' }));
  bar.append(track);

  const buttons = new Map<string, HTMLButtonElement>();
  const initial = specs.some((spec) => spec.key === initialKey) ? initialKey : specs[0].key;
  let current = initial;

  const activate = (key: string, animate = true): void => {
    const next = buttons.has(key) ? key : initial;
    current = next;
    buttons.forEach((button, name) => {
      const on = name === next;
      button.classList.toggle('is-on', on);
      button.setAttribute('aria-selected', on ? 'true' : 'false');
      button.tabIndex = on ? 0 : -1;
    });
    for (const spec of specs) {
      const pane = subpanes.get(spec.key);
      if (pane) pane.hidden = spec.key !== next;
    }
    refreshSwitchControls(track, animate);
    onSelect(next);
  };

  specs.forEach((spec) => {
    const button = h('button', {
      class: 'settings-subtab',
      type: 'button',
      role: 'tab',
      'aria-selected': 'false',
      text: spec.label,
    });
    button.addEventListener('click', () => activate(spec.key));
    buttons.set(spec.key, button);
    track.append(button);
  });

  for (const spec of specs) {
    const pane = subpanes.get(spec.key);
    if (pane) root.append(pane);
  }
  root.insertBefore(bar, root.children[1] ?? null);
  activate(initial, false);

  const remeasure = (): void => {
    if (!bar.isConnected) return;
    // 面板刚切显示 / 字体变化 / 容器尺寸变化：内核 ResizeObserver 也会跟随，这里供外部主动触发。
    refreshSwitchControls(track, false);
  };

  return {
    bar,
    activeKey: () => current,
    activate,
    remeasure,
    dispose: () => {
      bar.remove();
    },
  };
}

/** 开发者选项的本机开关（宿主 settings schema 固定，这类调试偏好只存本地）。 */
const DEV_FPS_KEY = 'zilux2.dev.fps';
/** 开发者选项：混音实时浮层（本机偏好，存 localStorage）。 */
const DEV_MIXHUD_KEY = 'zilux2.dev.mixhud';
const DEV_LAYOUT_KEY = 'zilux2.dev.layout';

/** 首页缓存多久算过期：期内切回来直接用，不再「先铺旧内容、等网络回来再整体重排」。 */
const HOME_DATA_TTL = 120_000;

/** 首页推荐行里每条内容在整页歌单里的标题。 */
const SPECIAL_LABEL: Record<HomeSpecialKind, string> = {
  netNew: '云村新歌榜',
  roam: '私人漫游',
  similar: '相似歌曲',
  guess: '猜你喜欢',
  million: '百万收藏',
  newsong: '新歌推荐',
};

/** 每条内容属于哪个平台（取数与登录校验都按它走）。 */
const SPECIAL_SOURCE: Record<HomeSpecialKind, OnlineSource> = {
  netNew: 'netease',
  roam: 'netease',
  similar: 'netease',
  guess: 'qq',
  million: 'qq',
  newsong: 'qq',
};

/** 每条内容拉多少首：漫游 / 猜你喜欢是流式的，少取一批即可。 */
const SPECIAL_LIMIT: Record<HomeSpecialKind, number> = {
  netNew: 100,
  roam: 30,
  similar: 50,
  guess: 15,
  million: 100,
  newsong: 100,
};
/**
 * 歌曲墙 / 发现页的逐块运动目标（两个页面共用同一个宿主，所以选择器要一起列）：
 * 墙头、区块标题、歌单封面、海报、搜索行、本地歌单行、场景卡、统计卡。
 */
const WALL_ITEMS =
  '.poster, .ui-tile, .track-row, .row, .stats-card, .disc-track, .disc-tabs, .disc-bar, .disc-sub-title, .wall-daily-layout, .library-imprint, .library-display, .library-mark, .library-folio, ' + LOCAL_WALL_ITEMS;
/** 标题只走轻量款，别让一行字翻 58°。 */
const WALL_HEADS = '.wall-head, .section-title, .disc-sub-title';
/** 页面顶部的黑色大字：容器淡入 + 逐字上浮显影（见 ui/titleEntrance.ts）。 */
const WALL_TITLES = '.wall-title, .disc-sub-title, .library-display';

/**
 * 首页内容指纹：只有曲目/歌单的 id、标题、数量、来源这类结构字段参与，
 * 封面 URL、播放进度这些不影响布局的不算。指纹一样就不再重建 DOM。
 */
function homeSignatureOf(data: HomeData): string {
  // 三块 QQ 专属内容也进签名：换了歌就要重建卡片（封面要跟着换）。
  const tracks = (list: OnlineTrack[]): string =>
    list.map((item) => `${item.source}:${item.id}`).join(',');
  const lists = (list: LibraryPlaylist[]): string =>
    list.map((item) => `${item.source}:${item.id}:${item.title}:${item.count ?? ''}`).join(',');
  const collections = data.collections
    .map((item) => `${item.source}:${item.count}:${item.loggedIn ? 1 : 0}:${tracks(item.tracks)}`)
    .join('|');
  return [
    data.loggedIn ? 1 : 0,
    data.localCount,
    data.dailySource,
    data.dailyDate,
    data.radarAvailable ? 1 : 0,
    data.radarLoading ? 1 : 0,
    data.dailyLoading ? 1 : 0,
    collections,
    tracks(data.daily),
    tracks(data.radar),
    tracks(data.recent),
    lists(data.playlists),
    lists(data.neteasePlaylists),
    lists(data.recommendPlaylists),
    data.specials.map((item) => `${item.source}:${item.kind}:${tracks(item.tracks)}`).join('|'),
  ].join('#');
}

const ARTIST_LINK_SELECTOR = [
  '.track-artist',
  '.poster-artist',
  '.quick-track-artist',
  '.search-list .row-artist',
  '.upnext-artist',
  '.recent-artist',
  '.sd-artist-name',
  '.lp-item-artist',
  '.dlqp-track-artist',
].join(',');

/**
 * 歌手名在列表里是块级元素，盒子会撑满整行，点行尾空白也会命中。
 * 这里按「文字自身的 client rect」判定命中，只有真的点到字上才算数。
 */
function isPointOnText(element: HTMLElement, x: number, y: number): boolean {
  const range = document.createRange();
  range.selectNodeContents(element);
  const rects = range.getClientRects();
  let hit = false;
  for (let index = 0; index < rects.length; index += 1) {
    const rect = rects[index];
    if (rect.width <= 0 || rect.height <= 0) continue;
    if (x >= rect.left - 1 && x <= rect.right + 1 && y >= rect.top - 1 && y <= rect.bottom + 1) {
      hit = true;
      break;
    }
  }
  range.detach?.();
  return hit;
}

/** 插件 rail 浮层运行时：壳负责浮层外壳、定位、外部点击与 Esc，插件只渲染内容。 */
interface PluginPopoverRuntime {
  slot: RegisteredPluginRail;
  button: HTMLButtonElement;
  pop: HTMLDivElement;
  handle: PluginRailHandle | null;
  open: boolean;
}

/** 插件整页舞台层运行时（ctx.ui.rail({ kind: 'page' })）：整页接管 stage。 */
interface PluginStageRuntime {
  slot: RegisteredPluginRail;
  host: HTMLDivElement;
  handle: PluginRailHandle;
  pageName: string;
  mountPromise: Promise<void> | null;
}

/** 手机遥控点歌：宿主转发的 playTrack 指令里只有曲目字段，这里按 OnlineTrack 严格收窄后再交给播放器。 */
function normalizeHostTrack(raw: unknown): OnlineTrack | null {
  if (!raw || typeof raw !== 'object') return null;
  const item = raw as Record<string, unknown>;
  const source = typeof item.source === 'string' ? item.source.trim().toLowerCase() : '';
  const id = typeof item.id === 'string' ? item.id.trim() : '';
  const title = typeof item.title === 'string' ? item.title.trim() : '';
  if (!source || !id || !title) return null;
  const track: OnlineTrack = {
    source: source as OnlineTrack['source'],
    id,
    title,
    artist: typeof item.artist === 'string' ? item.artist : '',
    album: typeof item.album === 'string' ? item.album : '',
    durationMs: typeof item.durationMs === 'number' && Number.isFinite(item.durationMs) ? Math.max(0, Math.round(item.durationMs)) : 0,
    cover: typeof item.cover === 'string' ? item.cover : '',
    playable: item.playable !== false,
  };
  if (item.vip === true || item.vip === false) track.vip = item.vip;
  if (typeof item.artistId === 'string' && item.artistId) track.artistId = item.artistId;
  return track;
}

export class App {
  readonly root: HTMLDivElement;

  private stage: HTMLDivElement;
  private homeHost!: HTMLDivElement;
  /** GitHub 原版经典首页（整页流式布局，始终是唯一的首页页面）。 */
  private classicHome: HomeView | null = null;
  /** 原版首页就地排版 / 主题编辑器：只叠加工具栏与主题层，不重建原版页面。 */
  private homeEditor: ClassicHomeEditor | null = null;
  /** 原版首页右上角的「排版」入口。 */
  private homeLayoutFab: HTMLElement | null = null;
  private syncHomeLayerFlags?: () => void;
  /** 档案终端（3D 玻璃场景，首次切换时才创建）。 */
  /** 当前首页模式：经典 / 档案终端。 */
  private homeData: HomeData | null = null;
  /** 首页数据是什么时候取回来的（配合 HOME_DATA_TTL 决定切回来要不要重新拉）。 */
  private homeDataAt = 0;
  /** 首页内容指纹：算出来一样就说明没变化，不重建 DOM、不重放动画。 */
  private homeSignature = '';
  /** 首页登录门卫：未登录引导页 / 登录后加载账号的等待页。 */
  private accountGate: AccountGate | null = null;
  /** 门卫当前状态（null = 不显示，首页内容可见）。 */
  private gateMode: AccountGateMode | null = null;
  /** 最近一次看到的「有没有平台已登录」：登录 / 退出切换时复位门卫。 */
  private loggedInLast = false;
  /** 已登录平台集合（逗号拼接）：识别「刚登录成功 / 又登录了一个平台」，用于自动收起登录浮层。 */
  private loggedInSig = '';
  /** 当前首页数据是否已按最新登录态渲染完成（门卫据此把「正在加载…」收起来）。 */
  private homeAccountReady = false;
  /** 在线服务超时仍未就绪 / 账号快照取不到：门卫按未登录引导展示，不再一直转圈。 */
  private accountSnapshotTimedOut = false;
  /** 首页数据加载的代次：被更新的一轮取代的旧结果直接丢弃。 */
  private homeLoadToken = 0;
  /** 同一账号组合在飞的首页加载（多条刷新路径并发时合并成一轮）。 */
  private homeLoadTask: Promise<void> | null = null;
  private homeLoadTaskKey: string | null = null;
  /** 登录成功后自动收起登录浮层的计时器（用户一碰浮层就取消）。 */
  private readonly loginAutoClose = new OverlayAutoClose(1150);
  private feedRailKey: string | null = null;
  private wallHost: HTMLDivElement;
  /** 歌曲墙 / 发现页的逐块入场（同一宿主，整页换内容时共用一套运动）。 */
  private wallEntrance: BlockEntrance | null = null;
  /** 墙面同层换页的序号：只有最新一次渲染允许落地（打断旧那一次）。 */
  private wallSwapToken = 0;
  /** 标准界面的「今日推荐」整页：复用原来 FX 那套（大封面 + 竖条 + 卡片网格 + 横条列表）。 */
  private dailyView!: HTMLDivElement;
  private dailyFx!: FxDailyStage;
  /** 插件 rail 入口（ctx.ui.rail）：按钮、浮层、整页舞台层都由壳按注册表动态增删。 */
  private railEl: HTMLElement | null = null;
  private pluginRailButtons = new Map<string, { slot: RegisteredPluginRail; button: HTMLButtonElement }>();
  private pluginPopovers = new Map<string, PluginPopoverRuntime>();
  private pluginStages = new Map<string, PluginStageRuntime>();
  private pluginStageOpening = false;
  private pluginPopoverListenersBound = false;
  /** 舞台层可见性镜像（has-home-visible / has-wall-visible / has-wallpaper-visible）：由 MutationObserver 驱动。 */
  private syncStageVisibleFlags: () => void = () => {};
  private stageFlagsObserver: MutationObserver | null = null;
  /** 歌曲墙右下角悬浮操作：返回顶部 / 定位当前播放。 */
  private wallShortcuts!: HTMLDivElement;
  private wallToTopBtn!: HTMLButtonElement;
  private wallLocateBtn!: HTMLButtonElement;
  private wallLocateTimer = 0;
  /** 上一次歌曲墙滚动位置：用来判断方向，控制整行标题/控件收起。 */

  /** 「发现」页（懒创建，渲染在 wallHost 里）。 */
  private discover: DiscoverView | null = null;
  private wallPager: WallPager | null = null;
  private wallLoadingMore: WallPager | null = null;
  private readonly pendingPosters = new WeakMap<HTMLElement, { animateFrom: number }>();
  private readonly pendingLists = new WeakSet<HTMLElement>();
  /** 漫游墙正在拉下一批（避免滚动时重复请求）。 */
  private wallStreamLoading = false;
  private railButtons = new Map<string, HTMLButtonElement>();
  /** rail 选中态的滑块：一个元素滑到当前项，而不是每项各亮一块底色。 */
  private railThumb: HTMLSpanElement | null = null;
  /** 悬浮导航的自动隐藏：5 秒没用就收起来，靠近或右键再从左往右展开。 */
  private dockMuteTimer = 0;
  private dockMuted = false;
  private dockEnterAnim: Animation | null = null;
  /** 收起动画单独存一份：展开时要能打断它，否则它的 finish 回调会把刚展开的又收回去。 */
  private dockExitAnim: Animation | null = null;
  /** 整页视图（今日推荐/私人雷达）时导航条常驻，不自动收起。 */
  private dockPinned = false;
  private dockSetPinned: ((on: boolean) => void) | null = null;
  /**
   * 歌词页整页覆盖时把导航条彻底停掉：连悬停也不许出来。
   * 维护者 2026-11-24：「打开歌词页面后在默认歌词页面的时候上方导航栏应该是不显示的，
   * 即使鼠标移动上去」——歌词页铺满整窗，上面没有导航条的位置。
   */
  private dockSuspended = false;
  private dockSuspend: ((on: boolean) => void) | null = null;
  /** 当前是不是停在首页：首页导航条要一直常驻，只有右键能让它暂时退场。 */
  private homeView = true;
  /** 每次右键召唤领一个序号：异步收尾回来发现序号变了就作废（连点几下只有最后一次落地）。 */
  private dockSummonSeq = 0;
  /** 解除常驻后短暂禁止「靠近就展开」，否则按钮还压在指针下会立刻弹回来。 */
  private dockSuppressUntil = 0;
  /** 指针离开导航条后的收起延时：留一点缓冲，扫过边缘不会立刻闪掉。 */
  private dockHideTimer = 0;
  /** 插件快捷页签（ctx.ui.quickTab）：句柄在首次切到该页签时创建，切走 deactivate，注销时释放。 */
  private pluginQuickTabHandles = new Map<string, PluginQuickTabHandle>();
  private pluginQuickTabKeys = new Set<string>();
  private pluginQuickTabActiveKey: string | null = null;
  /** 统一切换控件内核：分段 / 开关 / 页签的滑块、键盘、ARIA 都由它接管。 */
  private switchHub: SwitchHub | null = null;
  private playerbar!: HTMLDivElement;
  /** 非默认歌词效果下，播放条空闲自动隐藏；鼠标一动就恢复。 */
  private playerbarAutoHideTimer = 0;
  /** 顶部「即将播放下一首」预告条。 */
  private upNextToast: UpNextToastHandle | null = null;
  private accountBtn!: HTMLButtonElement;
  private accountWrap!: HTMLDivElement;
  private accountPanel!: HTMLDivElement;
  private accountPanelOpen = false;
  private searchInput!: HTMLInputElement;
  private searchDock!: HTMLDivElement;
  private searchPop!: HTMLDivElement;
  private searchTabs!: HTMLDivElement;
  private searchList!: HTMLDivElement;
  private searchNote!: HTMLDivElement;
  private searchDockOpen = false;
  /** 搜索结果收藏状态：key = source:id */
  private searchLiked = new Map<string, boolean>();
  private searchLikeBusy = new Set<string>();
  private searchSource: OnlineSource | 'all' = 'all';
  private searchSeq = 0;
  private searchTimer = 0;
  private readonly searchPageSize = 30;
  /** 搜索历史面板（顶部搜索弹层里）。 */
  private searchHistory: SearchHistoryPanelHandle | null = null;
  /** 快捷键静音前的音量（M 键切换用）。 */
  private muteRestore = 0.4;

  /** 当前墙面 */
  private wall: WallData = { kind: 'liked', title: '我喜欢的音乐', subtitle: '', tracks: [] };
  private likedCache = new Map<OnlineSource, { tracks: OnlineTrack[]; id: string; hasMore: boolean }>();
  /** 我喜欢的音乐显示模式：融合（多平台）或单个平台 */
  private likedMode: 'all' | OnlineSource = 'all';
  /** 融合来源选择浮层（今日推荐 / 我喜欢共用）。 */
  private mixPicker: HTMLDivElement | null = null;
  private mixPickerCleanup: (() => void) | null = null;
  /** 封面显示方式：网格卡片 / 横条列表（与首页热门歌单共用偏好） */
  private wallDaily: FxDailyStage | null = null;
  /** 「场景」页四列歌单板（由真实听歌历史驱动）；离开该页时在 paintWall 里释放。 */
  private sceneBoard: SceneBoardHandle | null = null;
  private wallLayout: PosterLayout = readPosterLayout();
  private localQuery = '';
  /** 本地曲库视图：歌曲列表 / 歌手（艺术家）网格。 */
  private localMode: 'songs' | 'artists' = 'songs';
  /** 一次本地「歌曲 / 歌手」切换的目标屏滚动位置与旧滑块起点；仅当次 keepScroll 铺场消费。 */
  private localSwitchPlan: LocalSwitchPlan | null = null;
  /** 当前打开的本地艺术家名；null 表示本地曲库总览。 */
  private localArtistFilter: string | null = null;
  private lyrics: LyricsView | null = null;
  /** 歌词页打开时拦住键盘焦点进入后台舞台（替代对整个 .stage 切换 inert：
   *  后者会让舞台里 5 万+ 卡片逐个重算样式，开/关各卡 200ms+）。 */
  private lyricsFocusGuard: ((event: FocusEvent) => void) | null = null;
  /** 歌词页右上角收起按钮的液态玻璃清理器，按歌词视图单独回收。 */
  private readonly lyricsGlassCleanups = new WeakMap<LyricsView, () => void>();
  /** 桌面背景歌词开着时，歌词条第一次点击的时间（连续第二次才切回软件内歌词）。 */
  private backgroundLyricsClickAt = 0;
  private sheet: SheetHandle | null = null;
  /** 设置弹窗内的订阅集合（换面板 / 关闭弹窗时统一清理）。 */
  private sheetScope: Disposers | null = null;
  /** 设置弹窗当前页签；导入设置后按此页签重建面板。 */
  private settingsPaneKey = 'general';
  /** 启动引导结束前不弹页面提示，避免和导航条引导抢同一块画面。 */
  private guideReady = false;
  /** 当前设置弹窗的根节点（用来判断「设置页」是否开着）；其它弹窗不算页面。 */
  private settingsSheetRoot: HTMLElement | null = null;
  /** 打开设置弹窗前的 rail 高亮（换页签重建时沿用第一次的值，关闭时恢复）。 */
  private settingsRailBefore: string | null = null;
  /** 设置弹窗正在被新面板替换：旧面板的关闭回调此时不能恢复 rail。 */
  private settingsReplacing = false;
  /** 当前 rail 高亮项（恢复历史时直接重绘，不重新推导）。 */
  private railActiveKey: string | null = null;
  /** 前进/后退：页面级动作前把当前界面快照压栈。 */
  private navBackStack: NavSnapshot[] = [];
  private navForwardStack: NavSnapshot[] = [];
  private navApplying = false;
  /** 墙页面加载令牌：每次换页/恢复自增，迟到的异步结果不得覆写新页面。 */
  private pageToken = 0;
  private pageLoading = false;
  private pageReload: (() => void) | null = null;
  /** 整页（今日推荐 / 私人雷达）加载令牌与当前视图种类。 */
  private flowViewToken = 0;
  private flowKind: 'daily' | 'radar' | null = null;
  private flowLoading = false;
  /** 旧版兜底歌手浮层打开时记下的参数（关闭后清空）。 */
  private legacyArtistLaunch: LegacyArtistLaunch | null = null;
  /** 每个主分类上次停留的子选项（重开弹窗时恢复）。 */
  private settingsSubKeys: Record<string, string> = {};
  /** 开发者选项：FPS 浮层 / 布局描边（本机偏好，存 localStorage）。 */
  private devFpsOn = false;
  /** 混音实时浮层：把一次过渡里所有会动的量实时显示出来。 */
  private devMixHudOn = false;
  private devMixHud: MixHudHandle | null = null;
  private devLayoutOn = false;
  private devHud: HTMLDivElement | null = null;
  private devHudFps: HTMLSpanElement | null = null;
  private devHudInfo: HTMLSpanElement | null = null;
  private devFpsRaf = 0;
  private devFpsFrames = 0;
  private devFpsSince = 0;
  /** 缓存占用相关的刷新器（清理后重算）。 */
  private cacheMeterRefresh: (() => void) | null = null;
  /** 快捷设置里常驻开关的刷新器：宿主/托盘/导入改了设置后同步回控件。 */
  private quickSwitchRefreshers: Array<() => void> = [];
  /** 设置弹窗里联动控件的刷新器：本地互斥/回读后同步显示。 */
  private settingsPaneRefreshers: Array<() => void> = [];
  /** 常驻定时器 id，destroy 时统一清理。 */
  private intervalIds: number[] = [];
  /** 「推荐」整页的四平台分区缓存（重渲染时同步使用）。 */
  private recommendSections: RecommendSection[] = [];
  private recommendLoading = false;
  /** 递增请求号：离开页面或重新加载后，旧的异步结果不能再覆写页面。 */
  private recommendRequest = 0;
  /** 「我的歌单」整页里本地歌单的订阅（离开页面时清理）。 */
  private playlistsScope: Disposers | null = null;
  private loginOverlay: HTMLDivElement | null = null;
  private loginPaneDispose: (() => void) | null = null;
  private playerDispose: (() => void) | null = null;
  /** 人声分离播放模式：原声 / 纯伴奏 / 纯人声（跨曲目保持，存 localStorage）。 */
  private stemMode: 'off' | StemPlaybackMode = 'off';
  private stemBusy = false;
  private modelDlBytes = -1;
  private modelDlAt = 0;
  private modelDlSpeed = 0;
  /** 是否真的在下载过：就绪时据此决定「收卡」还是「留在原地」。 */
  private modelDlActive = false;
  private stemHandle: StemModeHandle | null = null;
  /** 每个「曲目|起始窗」上次排分离队列的时间，用来抑制 90 s 内的重复排队（见 warmStemOnce）。 */
  private readonly stemWarmAt = new Map<string, number>();

  /** 左下角的常驻进度卡：模型下载 / 人声分离 / 切歌过渡共用一张（首次需要时创建）。 */
  private stemDock: ProgressDock | null = null;
  /** 模型下载网速的平滑状态（两次采样差分 + 指数平滑）。 */
  /** 当前正在算的分离窗口：窗口号、开始时间、已就绪窗数。 */
  private stemProgressWindow = -1;
  private stemProgressAt = 0;
  private stemProgressDone = 0;
  private stemProgressTimer = 0;
  /** 正在播的这一次切歌过渡（false→true 的那一下才出一张手法卡）。 */
  private transitionLive = false;
  /** 上一次已提示过的六轨失败时间戳；同一次失败只弹一次。 */
  private v3FailureAt = 0;

  /** 上一拍 V3 准备是否在跑：用来抓「刚好做完」那一拍，好在卡片上收尾成「已就绪」。 */
  private v3WasPreparing = false;

  /** 「已就绪」卡片的停留截止时间（performance.now 基准）；0 表示不显示。 */
  private v3ReadyUntil = 0;
  /** 分轨预分析卡是否正在显示（完成时只收一次）。 */
  private transitionLabel = '';

  /**
   * 手动切歌（点上一首/下一首、点队列、外部命令）时把「本次切歌」手法卡压掉的时间窗口。
   * 手动切歌是用户的主动操作，弹一张解释「怎么过渡」的卡片属于噪音，只有自动过渡才需要。
   */
  private transitionMuteUntil = 0;
  /** 手法卡的收卡定时器（显示 2.4 秒，不等淡化结束）。 */
  private dockPoll = 0;
  private stemPoll = 0;
  private pbStemBtn: HTMLButtonElement | null = null;
  private localDispose: (() => void) | null = null;
  private accountDispose: (() => void) | null = null;
  private accountIssueDispose: (() => void) | null = null;
  private settingsDispose: (() => void) | null = null;
  private windowStateDispose: (() => void) | null = null;
  private fontDispose: (() => void) | null = null;
  private readonly quickScope = new Disposers();
  /** 桌面背景歌词开启时被自动关掉的软件内歌词页；关闭开关后恢复。 */
  private backgroundLyricsSuppressedLyrics = false;
  /** 睡眠定时渐弱：当前渐弱到的音量（null 表示没有进行中的渐弱）。 */
  private sleepFadeVolume: number | null = null;
  /** 渐弱令牌：取消/重新触发时自增，用于中止上一次循环。 */
  private sleepFadeToken = 0;

  private pbCover!: HTMLImageElement;
  private pbCoverWrap!: HTMLDivElement;
  private pbMeta!: HTMLDivElement;
  private pbSource!: HTMLSpanElement;
  private pbTrackKey = '';
  /** 收听统计的跨状态游标：曲目键 + 上次同步的墙上时间。 */
  private listenKey = '';
  private listenAt = 0;
  private pbTitle!: HTMLDivElement;
  private pbArtist!: HTMLDivElement;
  private pbPlayBtn!: HTMLButtonElement;
  private pbLikeBtn!: HTMLButtonElement;
  private pbCommentBtn!: HTMLButtonElement;
  private pbModeBtn!: HTMLButtonElement;
  private smartMixActive = false;
  private smartMixPrevMode: PlayerState['mode'] = 'list';
  private pbQueueBtn!: HTMLButtonElement;
  private pbFill!: HTMLDivElement;
  private pbMarks!: HTMLDivElement;
  private pbMergeMark!: HTMLDivElement;
  private pbClimaxBand!: HTMLDivElement;
  private pbClimaxMark!: HTMLDivElement;
  private pbLoopBand!: HTMLDivElement;
  private pbCueMarks!: HTMLDivElement[];
  /** 进度条高潮标记对应的曲目（换歌后旧分析结果不再画到新曲上）。 */
  private pbClimaxKey = '';
  private pbClimaxRange: { from: number; to: number } | null = null;
  private pbCur!: HTMLSpanElement;
  private pbDur!: HTMLSpanElement;
  /** 时间文本缓存：逐帧 setState 时同一秒内不重写 textContent，避免整页反复排版。 */
  private pbCurText = '';
  private pbDurText = '';
  /** 进度条标记签名：位置/区间没变就不逐帧写 style。 */
  private pbMarksKey = '';
  /** 进度条上「已加载」的底色（网络/缓冲进度），在播放进度下面一层。 */
  private pbLoaded!: HTMLDivElement;
  private pbTrackEl!: HTMLDivElement;
  private pbLoadedPct = -1;
  private pbProgressRaf = 0;
  private pbProgressAnchorMs = 0;
  private pbProgressAnchorAt = 0;
  private pbProgressDurationMs = 0;
  private pbProgressRate = 1;
  private pbProgressPlaying = false;
  private pbLoadedRatio = -1;
  private pbModeKey = '';
  private upNextKey = '';
  /** 迷你态第三行：进度时间 + 下一首（普通窗口隐藏）。 */
  private pbMiniTime!: HTMLSpanElement;
  private pbMiniNext!: HTMLSpanElement;
  private pbMiniLine!: HTMLDivElement;
  private volumeInput!: HTMLInputElement;
  private volumeFill!: HTMLSpanElement;
  private volumeIcon!: HTMLSpanElement;
  private volumeValue!: HTMLSpanElement;
  /** 最近一次真正画到播放条上的音量百分比：首次同步/外部同步也要刷新数字与填充。 */
  private volumeShownPct = -1;

  private playerbarWrap!: HTMLDivElement;
  private upnextRoot!: HTMLDivElement;
  private upnextSummary!: HTMLElement;
  private upnextKicker!: HTMLDivElement;
  private upnextCover!: HTMLImageElement;
  private upnextTitle!: HTMLDivElement;
  private upnextArtist!: HTMLDivElement;
  private upnextPanel!: HTMLDivElement;
  private upnextList!: HTMLUListElement;
  private upnextOpen = false;
  private upnextListKey = '';
  /** 待播行的「BPM · 调性」标签缓存：analysisKey → 文本，避免每轮重算。 */
  private upnextTempo = new Map<string, string>();
  /** 后台批量分析的排队长（按队列顺序，串行执行，绝不并发解码）。 */
  private tempoQueue: OnlineTrack[] = [];
  /** 已经在队列里或正在分析中的键，避免重复入队。 */
  private tempoPending = new Set<string>();
  /** 正在分析的那一首的键（用于把占位文案从「排队中…」换成「分析中…」）。 */
  private tempoCurrentKey = '';
  /** 每个键对应到当前 DOM 里的标签节点（重绘后旧节点会被 isConnected 过滤掉）。 */
  private tempoEls = new Map<string, Set<HTMLElement>>();
  /** 分析失败过的歌（不可播放 / 平台拒绝）：本次会话不再重试，避免反复拉流。 */
  private tempoFailed = new Set<string>();
  /** AutoMix 点击后正在补分析（按钮显示「分析 k/n」），期间不接受重复点击。 */
  private mixPreparing = false;
  /** 待播队列拖拽排序：正在拖动的队列下标（-1 = 未拖动）。 */
  private upnextDragFrom = -1;
  private quickRoot!: HTMLDivElement;
  private quickPanelEl!: HTMLDivElement;
  private quickCloseCleanup: (() => void) | null = null;
  private quickHeightTimer = 0;
  private quickWidthBusyTimer = 0;
  private quickBodySyncRaf = 0;
  private quickBodySyncPending = false;
  private quickResizeObserver: ResizeObserver | null = null;
  private quickPanelOpen = false;
  private quickModeBtn!: HTMLButtonElement;
  private quickTabBtns: Record<string, HTMLButtonElement> = {};
  private quickTab: string = 'cover';
  private quickTabsBar: HTMLElement | null = null;
  private quickBody!: HTMLDivElement;
  private quickBodyInner!: HTMLDivElement;
  private quickRenderKey = '';
  private quickLikeBtn: HTMLButtonElement | null = null;
  /** 快捷设置顶部常驻的「正在播放」：封面 + 歌名，切 tab 时在大小两档之间等比缩放。 */
  private quickNow: HTMLDivElement | null = null;
  private quickNowCover: HTMLImageElement | null = null;
  private quickNowTitle: HTMLDivElement | null = null;
  private quickNowArtist: HTMLDivElement | null = null;
  private quickNowNote: HTMLDivElement | null = null;
  /** 封面在「大图/小卡」之间切换的补间；切太快时先取消上一段，避免两段动画叠加。 */
  private quickCoverAnim: Animation | null = null;
  private lastQualityKey = '';
  private downloadQuickView: DownloadQueueView | null = null;
  private hostCommandBound = false;
  /** D-31：宿主下载根变化 notice 去重（同一句只提示一次，见 LocalMusicService._libraryNotice）。 */
  private downloadNoticeSeen = new Set<string>();
  /** 迷你播放器（紧凑置顶小窗）：状态以宿主回推的 window/miniMode 事件为准。 */
  private miniMode = false;
  private miniToggleAt = 0;
  private miniIdleTimer = 0;
  private lastMiniWidth = 0;
  /** 当前界面模板：standard=完整界面；fx=新样板（只留底部播放条）。 */
  private miniBtn!: HTMLButtonElement;
  /** 迷你态切换过渡：宿主补间窗口期间页面先切「悬浮小卡」，等 window/miniMode 回推再落最终布局。 */
  private miniTransition: 'idle' | 'entering' | 'exiting' = 'idle';
  private miniFallbackTimer = 0;
  /** 退出迷你后 200ms 的界面淡入定时器（抹平「纯色幕布 → 整页」的硬切）。 */
  private miniRestoreTimer = 0;
  /** 无缝衔接准备就绪后，播放条上方短暂弹出的「将在 X 分 Y 秒后过渡至 xxx」提示。 */
  private seamlessHint!: HTMLDivElement;
  /** 过渡提示：本次计划第一次出现的时刻与计划指纹（用于「先弹几秒、到跟前再常驻」）。 */
  private hintShownAt = 0;
  private hintShownKey = '';
  /** 过渡试放台：覆盖层 / 关闭回调 / 模拟播放的停止函数。 */
  private crossfadeLab: HTMLDivElement | null = null;
  private crossfadeLabDispose: (() => void) | null = null;
  private crossfadeLabStop: (() => void) | null = null;
  /** 待播队列小卡里的「过渡」行：说明这次怎么过渡，准备后显示实际秒数与起点。 */
  private upnextTransition!: HTMLDivElement;
  private upnextMixBtn!: HTMLButtonElement;
  /** 上一次渲染的过渡说明，避免每次状态同步都重写 DOM。 */
  private pbTransitionKey = '';
  private appBgMode: AppBgMode = readAppBgMode();
  private appBgImage = readAppBgImage();
  private appBgEl!: HTMLDivElement;
  private appBgLayers: HTMLDivElement[] = [];
  private appBgLayer = 0;
  private appBgKey = '';
  private appBgHideTimer = 0;

  private readonly disposers = new Disposers();

  constructor() {
    // 歌词效果由插件提供：即装即用、即卸即走，已打开的快捷设置也要同步增删选项。
    this.disposers.add(onLyricEffectsChanged(() => {
      if (!isLyricEffectInstalled(lyricsLumiereMode())) setLyricsLumiereMode('off');
      if (this.quickPanelOpen) this.renderQuickBody();
    }));
    // V3 六轨模型下载时左下角也要显示进度：这里把宿主的下载状态接到同一张卡上。
    this.disposers.add(onStemModelStatus((status) => this.updateModelDownload(status)));
    // 控制色是整站主题的一部分：先按本机保存的颜色覆盖语义令牌，再建界面。
    applyAccentColor(readAccentColor());
    // 背景模糊度/取景位置也走 CSS 变量，先写入再挂载，避免首帧跳变。
    applyAppBgStyle();
    applyGlassFrost();
    applyGlassBaseOpacity();
    this.root = h('div', { class: 'app' });
    // 歌曲行/卡片/播放条里的歌手名统一走这里：捕获阶段拦下，避免同时触发播放行。
    this.root.addEventListener('click', this.onArtistLinkClick, true);
    this.disposers.add(() => {
      this.root.removeEventListener('click', this.onArtistLinkClick, true);
      closeArtistPage();
    });
    // 别处（壁零散「应用到软件内」）会把背景模式改成 none 让壁纸露出来，
    // 这里跟着换，不然用户在壁零散点了应用、回到主界面还是封面背景，看不到刚选的壁纸。
    window.addEventListener(APP_BG_MODE_EVENT, (event) => {
      this.setBackgroundMode((event as CustomEvent<AppBgMode>).detail);
    });
    this.appBgEl = h('div', { class: 'app-bg' });
    // 每层写成「淡入淡出壳 + 固定模糊图片」：透明度动画在外层、模糊在内层，
    // 这样过渡期间模糊层不做重采样，结束时不会突然变糊。
    this.appBgLayers = [0, 1].map(() => {
      const fade = h('div', { class: 'app-bg-fade' });
      fade.append(h('div', { class: 'app-bg-layer' }));
      return fade;
    });
    this.appBgEl.append(...this.appBgLayers);
    this.root.append(this.appBgEl);
    installStagePulse(this.root);
    this.stage = h('div', { class: 'stage' });
    // 所有内容页共用一套「滚到顶 / 顶栏随滚动隐退」状态：以前只有首页自己加类，
    // 墙面、歌单、全部歌曲这些页面滚起来顶栏一直杵着，内容也被挡在下面。
    this.installContentScrollState();
    this.installScrollMotionBlur();
    this.installMouseSideNav();
    this.wallHost = h('div', { class: 'wall' });
    this.buildWallShortcuts();
    this.wallHost.addEventListener(
      'wheel',
      (event) => {
        const head = this.wallHost.querySelector<HTMLElement>('.wall-head');
        if (!head) return;
        if (event.deltaY < 0) head.classList.remove('is-scrolled-away');
        else if (this.wallHost.scrollTop > 64) head.classList.add('is-scrolled-away');
      },
      { passive: true },
    );
    this.wallHost.addEventListener(
      'scroll',
      () => {
        this.maybeLoadMoreWall();
        this.maybeGrowRoamWall();
        this.refreshWallTopState();
      },
      { passive: true },
    );
    this.buildTopbar();
    this.buildMain();
    this.buildPlayerBar();
    this.buildUpNext();
    this.upNextToast = createUpNextToast(() => next());
    this.root.append(this.upNextToast.element);
    this.disposers.add(installLiquidGlass(this.root));
    // 自定义图片背景不依赖正在播放的歌曲，构造完成即可铺上。
    if (this.appBgMode === 'image') this.paintAppBg(null);
    // 本机调试开关（FPS / 布局描边）与缓存上限属于前端偏好：启动时按 localStorage 恢复。
    this.applyDevPrefs();
    enforceCacheLimit();
    // 进阶过渡的四轨交接工厂（T4-3）：不装的话 crossfadeDeck 里的进阶分支永远是死代码。
    // 安装是幂等的；模式为「标准」时 requestHandoff 直接返回 null，连工厂都不会调用。
    installAdvancedHandoff();
    const onStemTrim = (): void => {
      // 四轨滑杆一动手，就说明用户要听分离支路：先把模式从「原声」切出来。
      if (this.stemMode === 'off') {
        this.stemMode = 'instrumental';
        try { localStorage.setItem('zilux2.stemMode', 'instrumental'); } catch {}
      }
      void this.refreshStemPlayback(true);
    };
    window.addEventListener('zilux:stem-trim', onStemTrim);
    this.disposers.add(() => window.removeEventListener('zilux:stem-trim', onStemTrim));
    this.intervalIds.push(window.setInterval(() => this.warmAdvancedStems(), 12_000));
    // 6 秒预热只跑一次，但卸载后不该再叫醒模型：句柄要能取消。
    const warmTimer = window.setTimeout(() => this.warmAdvancedStems(), 6_000);
    this.disposers.add(() => window.clearTimeout(warmTimer));
  }

  /* ------------------------------------------------------------------ */
  /* 挂载与启动                                                          */
  /* ------------------------------------------------------------------ */

  mount(container: HTMLElement): void {
    container.append(this.root);
    // 墙面歌曲行（.track-row）统一走右键菜单：行上带 data-track-key，曲目从当前 wall 里回查。
    this.root.addEventListener('contextmenu', (event) => this.onWallTrackContextMenu(event));
    document.addEventListener('zilux:track-menu', this.onArtistTrackMenu as EventListener);
    this.disposers.add(() => document.removeEventListener('zilux:track-menu', this.onArtistTrackMenu as EventListener));
    this.watchSegments();
    this.bindChoiceDrag();
    // 调试/自动化用：暴露只读播放状态与当前发声元素，便于真机验证。
    (window as unknown as { __ziluxPlayer?: typeof playerState }).__ziluxPlayer = playerState;
    (window as unknown as { __ziluxAudio?: typeof activeAudioElement }).__ziluxAudio = activeAudioElement;
    (window as unknown as { __ziluxV3Lab?: typeof crossfadeV3LabSnapshot }).__ziluxV3Lab = crossfadeV3LabSnapshot;
    (window as unknown as { __ziluxV3Open?: typeof openV3MixLab }).__ziluxV3Open = openV3MixLab;
    (window as unknown as { __ziluxPlayAt?: typeof playAt }).__ziluxPlayAt = playAt;
    // 手机遥控：播放效果清单与当前档位（只在页面内读取，宿主经 __zxr.effects 采样）。
    (window as unknown as { __ziluxRemote?: { effects: () => Array<{ id: string; label: string; hint: string }>; currentEffect: () => string } }).__ziluxRemote = {
      effects: () => availableLumiereModes().map((mode) => ({ id: mode.id, label: mode.label, hint: mode.hint })),
      currentEffect: () => lyricsLumiereMode(),
    };
    initDownloadQueue();
    this.bindHostCommands();
    // 提前绑定快捷键回执：宿主可能在用户打开设置页之前就推送注册结果。
    this.disposers.add(onShortcutsState(() => {}));
    // 迷你播放器：宿主回推窗口状态（含用户在系统层还原窗口的情况）。页面刷新后宿主会把当前
    // 迷你态重新推一次，所以这里不需要再用 localStorage 抢先请求（会和宿主的回推抢时序）。
    this.disposers.add(onMiniMode((enabled) => this.applyMiniMode(enabled)));
    this.disposers.add(onMiniCover((expanded) => this.applyMiniCover(expanded)));
    // 启动首帧先按上次状态预置迷你布局，避免「先画完整模式再被宿主纠正」的跳变。
    //   宿主事件随后到达会覆盖这里的结果（宿主始终是权威）。
    if (this.restoreMiniModeSeed()) this.applyMiniMode(true);
    const onMiniKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !this.miniMode || this.miniTransition !== 'idle') return;
      event.preventDefault();
      this.toggleMiniMode();
    };
    window.addEventListener('keydown', onMiniKey);
    this.disposers.add(() => window.removeEventListener('keydown', onMiniKey));
    this.disposers.add(() => this.clearMiniFallback());
    this.playerDispose = onPlayer((state) => {
      this.syncPlayer(state);
      this.pushDesktopLyrics();
      void this.refreshStemPlayback();
      // FX 今日推荐：封面跟着当前曲目走（没在播时回到自动轮换）。
    });
    // 跟随当前歌曲封面取色：订阅播放器，切歌时把整站控制色 1.1s 插值过去。
    this.disposers.add(initTrackAccent());
    this.disposers.add(
      onOnlineChange(() => {
        this.pushDesktopLyrics();
        // 在线源刚就绪时补拉一次今日推荐（页面起来早于宿主推 online 的常见时序）。
        this.dailyFx?.reload();
        if (onlineReady()) {
          this.refreshCurrentTrackMedia();
          // 在线服务晚到（启动等待超时、门卫已按未登录引导展示之后才就绪）：补一次账号刷新，
          // 再按当前页面刷新（在首页就重取首页数据让门卫落定，在别的页面不把人拽回首页）。
          if (this.accountSnapshotTimedOut) {
            this.accountSnapshotTimedOut = false;
            void (async () => {
              await refreshAccounts();
              this.syncAccount();
              this.refreshAccountDependentViews();
            })();
          }
        }
      }),
    );
    this.disposers.add(
      onLyricMatch(() => {
        this.pushDesktopLyrics();
        // 手动选源 / 自定义歌词改动后，快捷面板里的歌词来源与匹配说明要跟着刷新。
        this.syncQuickBody();
      }),
    );
    // 人声分离模式：恢复上次选择，并定时复核（过渡开始/暂停/seek 时平滑停用或接续）。
    try {
      const stored = localStorage.getItem('zilux2.stemMode');
      this.stemMode = stored === 'vocals' || stored === 'instrumental' ? stored : 'off';
    } catch {
      this.stemMode = 'off';
    }
    this.stemPoll = window.setInterval(() => {
      if (this.stemMode !== 'off') void this.refreshStemPlayback();
    }, 1200);
    this.disposers.add(() => {
      if (this.stemPoll) window.clearInterval(this.stemPoll);
      this.stemPoll = 0;
      this.stopStemPlayback(40);
    });
    // 分离进度：宿主按窗口算（一窗约 7 s），这里把「正在算第几窗 / 已就绪几窗」接到左下角进度卡。
    this.disposers.add(onStemWindowProgress((phase, window) => this.onStemWindowEvent(phase, window)));
    // 进度卡统一刷新节拍（120 ms 足够顺，且只有值变化才写 DOM）。
    this.dockPoll = window.setInterval(() => this.syncProgressDock(), 120);
    this.disposers.add(() => {
      if (this.dockPoll) window.clearInterval(this.dockPoll);
      this.dockPoll = 0;
      this.stemDock?.dispose();
      this.stemDock = null;
    });
    // 过渡计划变化（准备完成/取消）不一定伴随播放器状态变化（分析慢、暂停时），
    // 这里主动重绘进度条上的渐变与高潮标记，避免显示上一份计划的旧位置。
    this.disposers.add(
      subscribeCrossfadeDebug(() => {
        this.paintProgressMarks(playerState());
        this.syncUpNextTransition(playerState());
      }),
    );
    // 过渡设置变更（开启预告/改风格等）不一定伴随播放器状态变化，立即同步一次预告卡。
    const onCrossfadeSettings = (): void => this.syncUpNextTransition(playerState());
    window.addEventListener('zilux:crossfade', onCrossfadeSettings);
    this.disposers.add(() => window.removeEventListener('zilux:crossfade', onCrossfadeSettings));
    // 播放器跳过「取不到流」的歌（下架 / 版权失效）时给一句提示，否则用户只看到切歌失败。
    const onTrackSkipped = (event: Event): void => {
      const detail = (event as CustomEvent<{ title?: string }>).detail;
      toast(`「${detail?.title ?? '这首歌'}」暂时无法播放，已自动跳过`, 'info');
    };
    window.addEventListener('zilux:track-skipped', onTrackSkipped);
    this.disposers.add(() => window.removeEventListener('zilux:track-skipped', onTrackSkipped));
    // 原生音频输出（Worker/宿主渲染器）故障时播放器会自动降级回 WebView2 输出。
    const onNativeOutputFallback = (): void => {
      toast('原生音频输出异常，已自动切回系统输出', 'error');
    };
    window.addEventListener('zilux:native-output-fallback', onNativeOutputFallback);
    this.disposers.add(() => window.removeEventListener('zilux:native-output-fallback', onNativeOutputFallback));
    this.localDispose = onLocalLibraryChange(() => {
      if (this.wall.kind === 'local' && this.stageLayer === this.wallHost) {
        if (localLibrary()) this.showLocal(true);
        else this.renderWall(true, true);
      }
      this.updateRailBadges();
      this.pushDesktopLyrics();
    });
    // 本地收藏变化：如果正停在「我喜欢的音乐」墙，就地刷新（融合墙要重新拼本地收藏）。
    this.disposers.add(
      subscribeLocalLikes(() => {
        if (this.wall.kind === 'liked' && this.stageLayer === this.wallHost) void this.showLiked(undefined, true);
      }),
    );
    onLocalResult((result) => {
      if (result.action === 'pickAdded') {
        if (result.ok && result.message) {
          addLocalFolder(result.message);
          toast('已添加文件夹，正在扫描曲库…');
        } else {
          toast('已取消添加文件夹');
        }

        return;
      }

      toast(result.message, result.ok ? 'info' : 'error');
    });
    this.accountDispose = onAccountChange(() => this.handleAccountChange());
    // 回到窗口时补一次登录检测（宿主每 5 分钟一次，切回来时不想等）。
    const onFocusVerify = (): void => {
      if (document.visibilityState !== 'visible') return;
      void verifyAccounts();
    };
    window.addEventListener('focus', onFocusVerify);
    document.addEventListener('visibilitychange', onFocusVerify);
    this.disposers.add(() => {
      window.removeEventListener('focus', onFocusVerify);
      document.removeEventListener('visibilitychange', onFocusVerify);
    });
    // 登录状态检测（第四十六轮）：宿主后台发现掉登录时推 account 事件，这里弹提醒并刷新账号 UI。
    this.accountIssueDispose = onAccountIssue((issue) => {
      const label = SOURCE_LABEL[issue.source] ?? issue.source;
      // 同一平台只留一条：宿主重复推送会叠出好几条，挡住彼此还会让点击落到旧节点上。
      document.querySelectorAll('.toast.is-account-issue').forEach((node) => node.remove());
      // 常驻提示：一闪而过的 toast 会让人以为「没提示」，这里留一个可直接重新登录的按钮。
      toast(
        `${label} 登录已失效`,
        'error',
        {
          label: '重新登录',
          run: () => {
            this.openLogin(issue.source);
            // 兜底：登录浮层万一没挂上（例如该平台只能导入 Cookie），至少要进账号面板。
            window.setTimeout(() => {
              if (!document.querySelector('.login')) this.openAccountPanel();
            }, 260);
          },
        },
        { className: 'is-account-issue' },
      );
      this.syncAccount();
    });
    this.settingsDispose = onSettingsChange((_next, meta) => {
      // 界面模板可能来自设置页、单曲右键或宿主回推，统一在这里落类（幂等）。
      this.syncSettingsUi(meta.previous);
      this.refreshOpenSettingsFromSettings(meta);
    });
    // 睡眠定时：模块触发时先渐弱、再暂停，最后按设置收尾（不依赖设置弹窗是否还开着）。
    const onSleepFired = () => {
      void this.handleSleepTimerFired();
    };
    window.addEventListener('zilux:sleep-timer-fired', onSleepFired);
    this.disposers.add(() => window.removeEventListener('zilux:sleep-timer-fired', onSleepFired));
    // 用户在渐弱过程中取消了定时：立刻恢复音量并停下渐弱。
    this.disposers.add(
      subscribeSleepTimer((timer) => {
        // 「播完当前曲」交给播放器真实 ended 事件；这里只同步武装状态（P1-2）。
        setPauseAtTrackEnd(timer.active && timer.mode === 'track-end');
        if (timer.active || this.sleepFadeVolume === null) return;
        this.sleepFadeToken += 1;
        setVolume(this.sleepFadeVolume);
        this.sleepFadeVolume = null;
      }),
    );
    // AutoMix是临时模式：换了整套队列或手动点歌后，恢复点击前的模式图标。
    this.disposers.add(subscribeQueueSwitch(() => this.exitSmartMix('queue')));
    // 「播完当前曲」：由播放器在自然 ended 时报告，不再轮询预览态/曲末 300ms（P1-2）。
    this.disposers.add(
      onTrackEnded((detail) => {
        if (detail.reason !== 'natural') return;
        const timer = getSleepTimerState();
        if (timer.active && timer.mode === 'track-end') completeSleepTimer();
      }),
    );
    // 定时器取消/到点后撤销武装，恢复无缝衔接。
    const initialSleepTimer = getSleepTimerState();
    setPauseAtTrackEnd(initialSleepTimer.active && initialSleepTimer.mode === 'track-end');
    // 收听统计：按秒采样累计（onPlayer 只在播放状态变化时触发，不能靠它计时）。
    this.intervalIds.push(window.setInterval(() => this.accumulateListening(playerState()), 1000));
    // 播放中的换句跟随 onPlayer 进度；暂停后启用歌词或异步译文到达也及时补齐。
    this.intervalIds.push(window.setInterval(() => this.pushDesktopLyrics(), 250));
    initLocalLibrary();
    void this.bootData();
  }

  private async bootData(): Promise<void> {
    this.syncAccount();
    // 启动/在线就绪后的首页刷新不是用户导航：不压栈、不清前进栈。
    await this.showHome({ inPlace: true });
  }

  /**
   * 宿主托盘菜单 / 全局热键会通过页面消息下发播放指令：
   * {v:1,type:'command',action:'togglePlay'|'prev'|'next'}。
   * 这里只监听这一种消息，其它消息（host/mediaControl 等）仍由各自模块处理。
   */
  private bindHostCommands(): void {
    if (this.hostCommandBound) return;
    this.hostCommandBound = true;
    host.onMessage((message) => {
      if (message.type === 'host' && message.event === 'localLibrary') {
        // D-31：宿主切下载根后会在 localLibrary.notice 里带一句提示；只提示一次且不打断交互。
        const payload = message.payload as { notice?: unknown } | undefined;
        const notice = typeof payload?.notice === 'string' ? payload.notice.trim() : '';
        if (notice && !this.downloadNoticeSeen.has(notice)) {
          if (this.downloadNoticeSeen.size >= 64) this.downloadNoticeSeen.clear();
          this.downloadNoticeSeen.add(notice);
          toast(notice);
        }
        return;
      }
      if (message.type !== 'command') return;
      const action = typeof message.action === 'string' ? message.action : '';
      if (action === 'togglePlay') toggle();
      else if (action === 'prev') {
        this.muteTransitionCard();
        prev();
      } else if (action === 'next') {
        this.muteTransitionCard();
        next();
      }
      else if (action === 'playIndex') {
        const index = typeof message.index === 'number' ? message.index : NaN;
        if (Number.isFinite(index)) {
          this.muteTransitionCard();
          playAtHard(index);
        }
      }
      else if (action === 'playTrack') {
        // 手机遥控点歌：带着来源与歌单队列的完整曲目，直接走播放器自己的 playQueue（不再借道搜索框）。
        const track = normalizeHostTrack(message.track);
        if (track) {
          const queue = (Array.isArray(message.queue) ? message.queue : [])
            .map(normalizeHostTrack)
            .filter((item): item is OnlineTrack => item !== null);
          const wanted = typeof message.index === 'number' && Number.isFinite(message.index) ? Math.trunc(message.index) : 0;
          const safe = Math.max(0, Math.min(wanted, queue.length - 1));
          const queued = queue[safe];
          this.muteTransitionCard();
          if (queued && queued.source === track.source && queued.id === track.id) playQueue(queue, safe, true);
          else playQueue([track], 0, true);
        }
      }
      else if (action === 'lyricEffect') {
        // 手机遥控切换歌词效果：与快捷设置里点选同一入口，直播帧下一拍就会带上新的效果档位。
        const mode = typeof message.mode === 'string' ? message.mode : '';
        if (mode === 'off' || availableLumiereModes().some((item) => item.id === mode)) {
          setLyricsLumiereMode(mode);
          this.syncPlayerbarAutoHide();
        }
      }
      else if (action === 'seek') {
        const positionMs = typeof message.positionMs === 'number' ? message.positionMs : NaN;
        if (Number.isFinite(positionMs)) seek(positionMs);
      }
      else if (action === 'volume') {
        // 桌面背景歌词的 AM 音量条：把 0..1 音量写回真实播放器、设置与系统音量提示。
        const volume = typeof message.volume === 'number' && Number.isFinite(message.volume) ? message.volume : NaN;
        if (Number.isFinite(volume)) this.applyVolumeValue(Math.round(Math.max(0, Math.min(1, volume)) * 100));
      }
      else if (action === 'openQuickSettings') this.openQuick();
      else if (action === 'volumeUp' || action === 'volumeDown') {
        const delta = action === 'volumeUp' ? 0.05 : -0.05;
        const next = Math.max(0, Math.min(1, playerState().volume + delta));
        setVolume(next);
        patchSettings({ playback: { volume: next } });
        reportAppVolume(next * 100, next === 0);
      } else if (action === 'mute') this.toggleMute();
      else if (action === 'like') {
        void toggleLiked().then((result) => {
          if (result === 'error') {
            toast('收藏失败：请检查登录状态或平台限制', 'error');
            return;
          }
          toast(result === 'liked' ? '已加入「我喜欢的音乐」' : '已取消收藏');
          this.afterLikedChange(result === 'liked');
          this.paintQuickLike(result === 'liked');
        });
      } else if (action === 'mode') {
        if (this.smartMixActive) this.exitSmartMix('mode');
        const mode = cycleMode();
        this.paintModeBtn(mode);
        this.paintQuickMode(mode);
        toast(this.modeLabel(mode));
      } else if (action === 'mini') this.toggleMiniMode();
      else if (action === 'desktopLyrics') {
        const next = !getSettings().general.desktopLyrics;
        patchSettings({ general: { desktopLyrics: next } });
        toast(next ? '桌面歌词已开启' : '桌面歌词已关闭');
      } else if (action === 'crossfade') {
        const next = !readCrossfadeSettings().enabled;
        writeCrossfadeSettings({ enabled: next });
        toast(next ? '已开启无缝衔接' : '已关闭无缝衔接');
      } else if (action === 'appOutput') {
        // 本软件输出：跟随系统 ↔ 设备里记住的那一台。
        const playback = getSettings().playback;
        if (playback.appOutputMode === 'device') {
          patchSettings({ playback: { appOutputMode: 'system' } });
          toast('Zilux2 输出：跟随系统');
        } else if (playback.appOutputDeviceId) {
          patchSettings({ playback: { appOutputMode: 'device' } });
          toast('Zilux2 输出：已固定到所选设备');
        } else {
          toast('还没有选定的播放设备：到设置 → 播放里选一台');
        }
      } else if (action === 'navBack') {
        this.navigateBack();
      } else if (action === 'navForward') {
        this.navigateForward();
      } else if (action === 'stop') {
        // 系统媒体「停止」：暂停并回到当前曲开头；不清队列（player.stop 会清空当前曲）。
        if (playerState().playing) toggle();
        if (playerState().track) seek(0);
        toast('已停止播放');
      } else if (action === 'openSettings') {
        // P3-08：托盘「设置…」。宿主在发送前把主窗口恢复到前台；这里只负责打开设置页。
        this.openSettingsSheet();
      } else return;
      host.log('info', `command ${action}`);
    });
  }

  /* ------------------------------------------------------------------ */
  /* 顶栏                                                                */
  /* ------------------------------------------------------------------ */

  private buildTopbar(): void {
    const brand = h('div', { class: 'brand' }, h('div', { class: 'brand-name', text: 'ZILUX' }));
    brand.title = '回到首页';
    brand.style.cursor = 'pointer';
    brand.addEventListener('click', () => void this.showHome());

    this.searchInput = h('input', {
      class: 'search-dock-input',
      type: 'text',
      placeholder: '搜索歌曲、歌手、歌单…',
      spellcheck: 'false',
      autocomplete: 'off',
    });
    this.searchInput.addEventListener('input', () => this.scheduleSearchPreview());
    this.searchInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        void this.commitSearch();
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        this.closeSearchDock();
      }
    });
    // 分类搜索/详情页只使用顶栏这一个搜索框：浮层通过自定义事件请求展开、聚焦与回填查询。
    const onGlobalSearchFocus = (event: Event): void => {
      const detail = (event as CustomEvent<{ select?: boolean; focus?: boolean }>).detail;
      this.openSearchDock({ select: detail?.select === true, focus: detail?.focus !== false });
    };
    const onSearchQuerySync = (event: Event): void => {
      const detail = (event as CustomEvent<{ query?: unknown }>).detail;
      if (typeof detail?.query === 'string' && this.searchInput.value !== detail.query) {
        this.searchInput.value = detail.query;
      }
    };
    document.addEventListener('zilux:focus-global-search', onGlobalSearchFocus);
    document.addEventListener('zilux:search-query-sync', onSearchQuerySync);
    this.disposers.add(() => {
      document.removeEventListener('zilux:focus-global-search', onGlobalSearchFocus);
      document.removeEventListener('zilux:search-query-sync', onSearchQuerySync);
    });
    if (searchController.getRouteKind() === 'search') this.searchInput.value = searchController.getQuery();

    this.searchDock = h('div', { class: 'search-dock', 'data-open': 'false' });
    const dockIcon = h('span', { class: 'search-dock-icon' }, icon('search', 17));
    const dockHint = h('span', { class: 'search-dock-hint', text: '搜索' });
    const dockClear = h('button', { class: 'search-dock-close', title: '收起搜索' }, icon('close', 14));
    this.searchDock.append(dockIcon, dockHint, this.searchInput, dockClear);

    this.searchTabs = h('div', { class: 'search-tabs' });
    this.searchList = h('div', { class: 'search-list' });
    this.searchNote = h('div', { class: 'search-note', text: '输入关键词，边打边搜歌曲' });
    const searchAllBtn = h('button', { class: 'pill search-all', title: '进入分类搜索（歌曲 / 歌手 / 歌单，Enter）' }, icon('search', 15), h('span', { text: '分类搜索' }));
    this.searchHistory = buildSearchHistoryPanel({
      onPick: (query: string) => {
        this.searchInput.value = query;
        this.openSearchDock();
        void this.commitSearch();
      },
    });
    this.searchPop = h(
      'div',
      { class: 'search-pop' },
      this.searchHistory.element,
      this.searchTabs,
      this.searchList,
      h('div', { class: 'search-foot' }, this.searchNote, searchAllBtn),
    );
    searchAllBtn.addEventListener('click', () => void this.commitSearch());
    const searchWrap = h('div', { class: 'search-wrap' }, this.searchDock, this.searchPop);
    this.searchDock.addEventListener('click', () => this.openSearchDock());
    dockClear.addEventListener('click', (event) => {
      event.stopPropagation();
      window.clearTimeout(this.searchTimer);
      this.searchSeq += 1;
      if (searchController.isOverlayOpen()) {
        // 搜索/详情页上清空即回到未输入状态，保留当前分类，顶栏输入框仍是唯一输入入口。
        this.searchInput.value = '';
        searchController.submitSearch('');
        this.openSearchDock({ select: true });
        return;
      }
      this.searchInput.value = '';
      this.closeSearchDock();
    });
    const onSearchDockOutside = (event: PointerEvent): void => {
      if (!this.searchDockOpen || searchController.isOverlayOpen()) return;
      const target = event.target;
      if (target instanceof Node && searchWrap.contains(target)) return;
      this.closeSearchDock();
    };
    document.addEventListener('pointerdown', onSearchDockOutside);
    this.disposers.add(() => document.removeEventListener('pointerdown', onSearchDockOutside));
    // 分类搜索浮层 / 独立歌手页 / 歌单页接管导航时，同步收起速览搜索并复位其状态与焦点。
    const onSearchOverlayTakeover = (): void => this.closeSearchDock();
    document.addEventListener('zilux:close-search-dock', onSearchOverlayTakeover);
    this.disposers.add(() => document.removeEventListener('zilux:close-search-dock', onSearchOverlayTakeover));
    // 搜索页的「回主页」：退出搜索层后直接回到主内容并恢复导航栏。
    const onSearchGoHome = (): void => {
      void this.showHome();
    };
    document.addEventListener('zilux:search-go-home', onSearchGoHome);
    this.disposers.add(() => document.removeEventListener('zilux:search-go-home', onSearchGoHome));

    this.accountBtn = h('button', { class: 'account-btn account-stack', title: '账号', type: 'button' });
    this.accountBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      if (this.accountPanelOpen) this.closeAccountPanel();
      else this.openAccountPanel();
    });
    this.accountPanel = h('div', { class: 'account-panel' });
    this.accountWrap = h('div', { class: 'account-wrap' }, this.accountBtn, this.accountPanel);
    const onAccountOutside = (event: PointerEvent): void => {
      if (!this.accountPanelOpen) return;
      const target = event.target;
      if (target instanceof Node && this.accountWrap.contains(target)) return;
      this.closeAccountPanel();
    };
    document.addEventListener('pointerdown', onAccountOutside);
    this.disposers.add(() => document.removeEventListener('pointerdown', onAccountOutside));

    let maximizeBtn: HTMLButtonElement | null = null;
    let fullscreenBtn: HTMLButtonElement | null = null;
    const toggleFullscreen = (): void => {
      if (hostAvailable()) {
        host.toggleFullscreen();
        return;
      }
      if (document.fullscreenElement) void document.exitFullscreen();
      else void document.documentElement.requestFullscreen();
    };
    const paintFullscreenBtn = (enabled: boolean): void => {
      this.root.classList.toggle('is-fullscreen', enabled);
      if (!fullscreenBtn) return;
      fullscreenBtn.title = enabled ? '退出全屏' : '全屏';
      fullscreenBtn.dataset.state = enabled ? 'fullscreen' : 'normal';
      fullscreenBtn.setAttribute('aria-label', fullscreenBtn.title);
      fullscreenBtn.replaceChildren(icon(enabled ? 'fullscreenExit' : 'fullscreen', 14));
    };
    const winBtns = h(
      'div',
      { class: 'win-btns' },
      ...(['fullscreen', 'minimize', 'maximize', 'close'] as const).map((kind) => {
        const title = kind === 'fullscreen' ? '全屏' : kind === 'minimize' ? '最小化' : kind === 'maximize' ? '最大化' : '关闭';
        const btn = h('button', {
          class: `win-btn${kind === 'close' ? ' is-close' : ''}${kind === 'fullscreen' ? ' is-fullscreen' : ''}`,
          title,
        });
        btn.append(icon(kind === 'fullscreen' ? 'fullscreen' : WINDOW_ICON[kind], 14));
        btn.addEventListener('click', () => {
          if (kind === 'fullscreen') toggleFullscreen();
          else if (kind === 'minimize') host.minimize();
          else if (kind === 'maximize') host.toggleMaximize();
          else host.close();
        });
        if (kind === 'fullscreen') fullscreenBtn = btn;
        else if (kind === 'maximize') maximizeBtn = btn;
        return btn;
      }),
    );
    // 最大化后按钮语义变成「还原」；状态由宿主 windowState/ready 推送，bridge 同时写 data-maximized。
    const paintMaximizeBtn = (maximized: boolean): void => {
      // 布局钩子：最大化时去掉窗口外缘的圆角/留白；具体数值由 CSS 变量决定。
      this.root.classList.toggle('is-maximized', maximized);
      if (!maximizeBtn) return;
      maximizeBtn.title = maximized ? '还原' : '最大化';
      maximizeBtn.dataset.state = maximized ? 'maximized' : 'normal';
      maximizeBtn.setAttribute('aria-label', maximizeBtn.title);
    };
    paintMaximizeBtn(getWindowState() === true);
    this.windowStateDispose?.();
    this.windowStateDispose = onWindowState(paintMaximizeBtn);
    this.disposers.add(() => {
      this.windowStateDispose?.();
      this.windowStateDispose = null;
    });
    paintFullscreenBtn(false);
    const fullscreenDispose = onFullscreen(paintFullscreenBtn);
    const onBrowserFullscreen = (): void => {
      if (!hostAvailable()) paintFullscreenBtn(Boolean(document.fullscreenElement));
    };
    const onFullscreenKey = (event: KeyboardEvent): void => {
      if (event.key === 'F11' && !event.ctrlKey && !event.altKey && !event.metaKey) {
        event.preventDefault();
        toggleFullscreen();
      }
    };
    document.addEventListener('fullscreenchange', onBrowserFullscreen);
    window.addEventListener('keydown', onFullscreenKey);
    this.disposers.add(() => {
      fullscreenDispose();
      document.removeEventListener('fullscreenchange', onBrowserFullscreen);
      window.removeEventListener('keydown', onFullscreenKey);
    });

    const topbar = h(
      'header',
      { class: 'topbar' },
      h('div', { class: 'topbar-left' }, brand),
      h('div', { class: 'topbar-center' }, searchWrap),
      h('div', { class: 'topbar-right' }),
    );

    // 账号 + 窗口按钮：平时收在屏幕上方，鼠标靠近顶部时从顶部滑下一整条通栏（账号/窗口在右）。
    const peekBar = h(
      'div',
      { class: 'topbar-peekbar' },
      h('div', { class: 'peek-glass', 'aria-hidden': 'true' }),
      h('span', { class: 'peek-brand', text: 'ZILUX' }),
      h('div', { class: 'peek-right' }, this.accountWrap, winBtns),
    );
    const peek = h('div', { class: 'top-peek' });
    const showPeek = (): void => {
      topbar.classList.add('is-peek');
      this.root.classList.add('is-topbar-peek');
    };
    // 指针离开后留 200 ms 再收起：手从热区往下滑到按钮时不会「刚露头就缩回去」，
    // 又不会拖成一段可见的等待。收之前再复核一次落点/悬浮面板/输入焦点。
    let peekHideTimer = 0;
    const hidePeekNow = (): void => {
      window.clearTimeout(peekHideTimer);
      peekHideTimer = 0;
      topbar.classList.remove('is-peek');
      this.root.classList.remove('is-topbar-peek');
      const active = document.activeElement;
      if (active instanceof HTMLElement && peekBar.contains(active)) active.blur();
    };
    const shouldKeepPeek = (): boolean => {
      if (this.accountPanelOpen) return true;
      if (peekBar.matches(':hover') || peek.matches(':hover')) return true;
      const active = document.activeElement;
      return Boolean(active instanceof HTMLElement && peekBar.contains(active) && active.matches('input, textarea, select'));
    };
    const schedulePeekHide = (): void => {
      window.clearTimeout(peekHideTimer);
      peekHideTimer = window.setTimeout(() => {
        peekHideTimer = 0;
        if (shouldKeepPeek()) return;
        hidePeekNow();
      }, 200);
    };
    this.disposers.add(() => window.clearTimeout(peekHideTimer));
    const hidePeek = (event: PointerEvent): void => {
      const next = event.relatedTarget;
      if (next instanceof Node && (peekBar.contains(next) || peek.contains(next))) return;
      schedulePeekHide();
    };
    peek.addEventListener('pointerenter', showPeek);
    peek.addEventListener('pointerleave', hidePeek);
    peekBar.addEventListener('pointerenter', showPeek);
    peekBar.addEventListener('pointerleave', hidePeek);
    // 兜底：指针从窗口边缘快速划出、或者从通栏与内容之间的缝隙溜走时，pointerleave 可能不触发；
    // 只要指针已经明显离开顶部（纵向超过通栏高度），就强制收起，避免通栏一直挂在上面。
    const onPeekWatch = (event: PointerEvent): void => {
      if (!this.root.classList.contains('is-topbar-peek')) return;
      if (this.accountPanelOpen) return;
      if (event.clientY <= 44) return;
      const target = event.target;
      if (target instanceof Node && (peekBar.contains(target) || peek.contains(target))) return;
      schedulePeekHide();
    };
    document.addEventListener('pointermove', onPeekWatch, { passive: true });
    this.disposers.add(() => document.removeEventListener('pointermove', onPeekWatch));

    // 迷你方形态：鼠标一动就把控件唤回来，静止 2.2 秒再淡出。
    const onMiniAwake = (): void => {
      if (!this.root.classList.contains('is-mini') || !this.root.classList.contains('is-mini-cover')) return;
      this.wakeMiniChrome();
    };
    document.addEventListener('pointermove', onMiniAwake, { passive: true });
    this.disposers.add(() => document.removeEventListener('pointermove', onMiniAwake));
    this.root.append(peek);
    this.root.append(peekBar);

    // 拖动窗口：透明顶栏后改由根节点统一接管顶部这条空白带，
    // 从窗口最上沿到搜索框之间任意空白处都能拖，不影响下方内容与控件。
    this.root.addEventListener('pointerdown', (event) => {
      const target = event.target;
      if (!(target instanceof HTMLElement)) return;
      if (event.button !== 0) return;
      // FX 样板没有顶栏，整窗空白处都能拖；标准界面仍只吃顶部那条 84px 带。
      if (!this.root.classList.contains('is-fx') && event.clientY > 84) return;
      if (
        target.closest(
          'button, input, textarea, select, .win-btns, .pill, .rail, .sheet, .lyrics-view, .playerbar, .upnext, .quick, .account-wrap, .search-wrap, .search-dock, .search-pop',
        )
      ) {
        return;
      }
      host.drag();
    });

    // 顶部空白带双击 = 最大化/还原（拖动逻辑会吞掉 click，所以单独监听 dblclick）。
    this.root.addEventListener('dblclick', (event) => {
      const target = event.target;
      if (!(target instanceof HTMLElement)) return;
      if (event.clientY > 84) return;
      if (
        target.closest(
          'button, input, textarea, select, .win-btns, .pill, .rail, .sheet, .lyrics-view, .playerbar, .upnext, .quick, .account-wrap, .search-wrap, .search-dock, .search-pop, .edge-resize',
        )
      ) {
        return;
      }
      host.toggleMaximize();
    });

    this.root.append(topbar);

    // 无边框窗口的边缘缩放：WebView2 铺满后系统收不到 WM_NCHITTEST，
    // 所以由页面在 6px 边缘热区拦下 pointerdown，让宿主把指针交回系统缩放循环。
    const edges: Array<['left' | 'right' | 'top' | 'bottom', string]> = [
      ['top', 'nwse-resize'],
      ['bottom', 'nwse-resize'],
      ['left', 'ew-resize'],
      ['right', 'ew-resize'],
    ];
    for (const [edge, cursor] of edges) {
      const zone = h('div', { class: `edge-resize is-${edge}` });
      zone.style.cursor = cursor;
      zone.addEventListener('pointerdown', (event) => {
        if (event.button !== 0) return;
        event.preventDefault();
        host.resize(edge);
      });
      this.root.append(zone);
    }

    // 投送（AirPlay）不再是壳的内置功能：由「投送」功能插件在 ctx.ui.rail / ctx.ui.quickTab 里
    // 注册入口与面板，并通过 ctx.host 的 airplay 端口驱动宿主；插件停用/卸载后入口与浮层随之消失。
  }

  /* ------------------------------------------------------------------ */
  /* 主体：rail + stage                                                  */
  /* ------------------------------------------------------------------ */

  private buildMain(): void {
    const rail = h('nav', { class: 'rail' });
    let railCloseTimer = 0;
    const openRail = (): void => {
      window.clearTimeout(railCloseTimer);
      rail.classList.add('is-open');
    };
    const closeRail = (): void => {
      window.clearTimeout(railCloseTimer);
      railCloseTimer = window.setTimeout(() => {
        if (!rail.matches(':focus-within')) rail.classList.remove('is-open');
      }, 90);
    };
    rail.addEventListener('pointerenter', openRail);
    rail.addEventListener('pointerleave', closeRail);
    rail.addEventListener('focusin', openRail);
    rail.addEventListener('focusout', closeRail);
    const items: Array<{ key: string; label: string; iconName: string; weight: number; onClick: () => void }> = [
      { key: 'home', label: '首页', iconName: 'home', weight: 10, onClick: () => void this.showHome() },
      { key: 'liked', label: '我喜欢的音乐', iconName: 'heart', weight: 15, onClick: () => void this.showLiked() },
      { key: 'recent', label: '最近播放', iconName: 'clock', weight: 20, onClick: () => void this.showRecentWall() },
      { key: 'recommend', label: '推荐', iconName: 'sparkle', weight: 25, onClick: () => void this.openRecommendPage() },
      { key: 'moods', label: '场景', iconName: 'mood', weight: 30, onClick: () => void this.openMoodsPage() },
      { key: 'discover', label: '发现', iconName: 'compass', weight: 35, onClick: () => void this.showDiscover() },
      { key: 'playlists', label: '我的歌单', iconName: 'list', weight: 40, onClick: () => this.openPlaylistsPage() },
      { key: 'local', label: '本地曲库', iconName: 'folder', weight: 45, onClick: () => this.showLocal() },
    ];
    this.railEl = rail;
    this.railThumb = h('span', { class: 'rail-thumb', 'aria-hidden': 'true' });
    rail.prepend(this.railThumb);
    for (const item of items) {
      const btn = h(
        'button',
        { class: 'rail-btn', title: item.label, 'aria-label': item.label },
        h('span', { class: 'rail-icon' }, icon(item.iconName, 20)),
        h('span', { class: 'rail-label', text: item.label }),
      );
      btn.dataset.guide = `nav-${item.key}`;
      btn.dataset.railWeight = String(item.weight);
      btn.addEventListener('click', () => {
        // 快捷设置是播放条旁的一次性浮层；一旦去别的页面，就把它收掉，
        // 避免新页面上还压着一块“上一页的设置”。
        if (this.quickPanelOpen) this.closeQuick();
        closeArtistPage();
        item.onClick();
      });
      // 「我喜欢的音乐」与「最近播放」支持双击直接开播：单击仍然只是进入页面。
      if (item.key === 'liked' || item.key === 'recent') {
        btn.title = `${item.label}（双击直接播放）`;
        btn.addEventListener('dblclick', () => void this.playRailList(item.key as 'liked' | 'recent'));
      }
      this.railButtons.set(item.key, btn);
      rail.append(btn);
    }
    rail.append(h('div', { class: 'rail-spacer' }));
    const guideBtn = h(
      'button',
      { class: 'rail-btn', title: '操作说明', 'aria-label': '操作说明', 'data-guide': 'nav-guide' },
      h('span', { class: 'rail-icon' }, icon('info', 20)),
      h('span', { class: 'rail-label', text: '操作说明' }),
    );
    const guideDot = h('span', { class: 'guide-unread-dot', 'aria-hidden': 'true' });
    const paintGuideDot = (): void => {
      guideDot.hidden = guideUnseenCount() === 0;
    };
    paintGuideDot();
    guideBtn.append(guideDot);
    guideBtn.addEventListener('click', () => {
      if (this.quickPanelOpen) this.closeQuick();
      openGuideHub();
    });
    this.disposers.add(onGuideChange(paintGuideDot));
    rail.append(guideBtn);
    const settingsBtn = h(
      'button',
      { class: 'rail-btn', title: '设置', 'aria-label': '设置', 'data-guide': 'nav-settings' },
      h('span', { class: 'rail-icon' }, icon('sliders', 20)),
      h('span', { class: 'rail-label', text: '设置' }),
    );
    settingsBtn.addEventListener('click', () => {
      if (this.quickPanelOpen) this.closeQuick();
      this.openSettingsSheet();
    });
    this.railButtons.set('settings', settingsBtn);
    rail.append(settingsBtn);

    this.homeHost = h('div', { class: 'home-host' });
    const homeCallbacks: HomeCallbacks = {
      onLogin: () => this.openLogin(),
      onLiked: (source) => void this.showLiked(source),
      onPlayLiked: (source) => void this.playLikedAll(source),
      onHeartbeat: (source) => void this.playHeartbeat(source),
      onRecent: () => void this.showRecentWall(),
      onRecommend: () => this.openRecommendPage(),
      onDaily: () => void this.showDailyWall(),
      onChart: (source, id) => void this.showDiscover({ kind: 'chart', source, id }),
      onArtistSearch: (name) => void this.runDiscoverSearch(name),
      onDailyFilter: (anchor) => this.openMixPicker(anchor, 'daily'),
      onDaily30: () => void this.showDailyWall(true),
      onRadar: () => void this.showRadarWall(),
      onSpecial: (kind) => void this.showSpecialWall(kind),
      onSearch: () => this.focusSearch(),
      onPlay: (tracks, index, scope, specialKind) => this.playFromHome(tracks, index, scope, specialKind),
      onPlaylist: (item) => void this.showPlaylist(item),
    };
    // 首页始终是 GitHub 原版经典首页（整页流式布局、原始尺寸与间距）。
    this.classicHome = new HomeView(homeCallbacks);
    this.homeHost.append(this.classicHome.root);
    // 排版 / 主题编辑器：只叠加悬浮工具栏、选中框与主题层，原版页面 DOM 不重建、不位移。
    this.homeEditor = new ClassicHomeEditor({
      page: this.classicHome.root,
      host: this.homeHost,
      onToast: (text, kind) => toast(text, kind === 'error' ? 'error' : 'info'),
      onOpenSettings: (key) => this.openSettingsSheet(key ?? 'general'),
      onEditChange: (editing) => {
        this.root.classList.toggle('is-home-tiles', editing);
        this.homeLayoutFab?.classList.toggle('is-hidden', editing);
        this.syncHomeLayerFlags?.();
      },
    });
    // 原版首页右上角的「排版」入口。
    const layoutFab = h('div', { class: 'home-layout-fab tile-board-actions' },
      h('button', {
        class: 'tile-board-btn tile-edit-toggle',
        type: 'button',
        text: '排版',
        title: '进入排版模式：在原版首页上自由拖动、缩放卡片并切换插件主题',
      }),
    );
    layoutFab.querySelector('button')?.addEventListener('click', () => this.homeEditor?.enter());
    this.homeLayoutFab = layoutFab;
    this.homeHost.append(layoutFab);
    // 首页账号门卫：未登录时盖住首页内容、展示登录引导页；登录后加载账号数据时显示「正在加载…」。
    this.accountGate = new AccountGate({
      onLogin: (source) => this.openLogin(source as AccountSource | undefined),
      onLocal: () => this.showLocal(),
    });
    this.homeHost.append(this.accountGate.root);
    // 插件通过 ctx.actions.* 调用的宿主能力：播放队列、登录、设置、便捷设置、搜索、提示。
    setPluginActionHandlers({
      playTracks: (tracks, index = 0) => this.playFromHome(tracks as unknown as OnlineTrack[], index, 'special'),
      openLogin: (source) => this.openLogin(source as AccountSource | undefined),
      openSettings: (key) => this.openSettingsSheet(key ?? 'general'),
      openQuick: (tab) => this.openQuickFromPlugin(tab),
      focusSearch: (query) => this.focusSearchFromPlugin(query),
      toast: (text, kind) => toast(text, kind === 'error' ? 'error' : 'info'),
    });
    // `.app:has(.home-host…)` 这类祖先级 :has() 会让 .app 成为任意子树变动时的
    // 整树失效边界：喜欢墙 5 万节点在场时，光是把歌词页 append 到 .app 就要重算
    // 200~300ms。这里把首页状态镜像成 .app 上的普通 class，CSS 只做低成本选择。
    const syncHomeLayerFlags = (): void => {
      // 门卫盖着首页时不算「首页层」：首页之前滚到一半的 home-scrolled / home-search-away
      // 不能继续把顶栏的品牌与搜索框藏起来（门卫页的顶栏要完整露着）。
      const show = !isArtistPageOpen()
        && !this.homeHost.classList.contains('is-hidden')
        && !this.homeHost.classList.contains('is-account-gate');
      const page = this.classicHome!.root;
      this.root.classList.toggle('is-home-layer', show);
      this.root.classList.toggle('is-home-scrolled', show && page.classList.contains('home-scrolled'));
      this.root.classList.toggle('is-home-search-away', show && page.classList.contains('home-search-away'));
    };
    this.syncHomeLayerFlags = syncHomeLayerFlags;
    const homeFlagsObserver = new MutationObserver(syncHomeLayerFlags);
    homeFlagsObserver.observe(this.stage, { childList: true });
    homeFlagsObserver.observe(this.homeHost, { attributes: true, attributeFilter: ['class'] });
    syncHomeLayerFlags();
    const homePage = this.classicHome.root;
    let lastHomeTop = homePage.scrollTop;
    homeFlagsObserver.observe(homePage, { attributes: true, attributeFilter: ['class'] });
    homePage.addEventListener('scroll', () => {
      const top = Math.max(0, homePage.scrollTop);
      if (top === lastHomeTop) return;
      homePage.classList.toggle('home-scrolled', top > 0);
      homePage.classList.toggle('home-search-away', top > 0 && top > lastHomeTop);
      lastHomeTop = top;
      syncHomeLayerFlags();
    }, { passive: true });
    homePage.addEventListener('wheel', event => {
      if (Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
      if (event.deltaY < 0) homePage.classList.remove('home-search-away');
      else if (homePage.scrollTop > 0) homePage.classList.add('home-search-away');
    }, { passive: true, capture: true });
    const main = h('div', { class: 'main' }, this.stage);
    this.dailyView = h('div', { class: 'daily-view is-hidden' });
    this.dailyFx = createFxDailyStage({
      // 私人雷达只在右侧网格内部滚动，今日推荐保留封面带收起动效。
      collapseOnScroll: () => this.flowKind === 'daily',
      load: () => this.loadFxDailyTracks(),
      play: (list, index) => this.playWithPreviewHandoff(list, index),
    });
    this.dailyView.append(this.dailyFx.root);
    this.stage.append(this.homeHost, this.wallHost, this.dailyView);
    // 舞台层的可见性镜像到 .stage 上的类（取代 `.stage:has(> .wall:not(.is-hidden))` 这类选择器）：
    // :has() 会在舞台子树每次增删节点（例如展开列虚拟滚动复用行节点）时把锚点的后代整批标脏，
    // 每滚一帧就整页重算一遍样式。改观察内置层与插件整页舞台层的 class 变化同步 has-*-visible。
    const syncStageVisibleFlags = (): void => {
      this.stage.classList.toggle('has-home-visible', !this.homeHost.classList.contains('is-hidden'));
      this.stage.classList.toggle('has-wall-visible', !this.wallHost.classList.contains('is-hidden'));
      this.stage.classList.toggle('has-wallpaper-visible', this.pluginStageVisible());
    };
    this.syncStageVisibleFlags = syncStageVisibleFlags;
    const stageFlagsObserver = new MutationObserver(syncStageVisibleFlags);
    stageFlagsObserver.observe(this.homeHost, { attributes: true, attributeFilter: ['class'] });
    stageFlagsObserver.observe(this.wallHost, { attributes: true, attributeFilter: ['class'] });
    this.stageFlagsObserver = stageFlagsObserver;
    this.disposers.add(() => {
      stageFlagsObserver.disconnect();
      this.stageFlagsObserver = null;
      this.syncStageVisibleFlags = () => {};
    });
    syncStageVisibleFlags();
    this.root.append(main);
    // 左侧栏退役：这套导航改成一块可拖动的悬浮 dock，位置由用户自己摆。
    rail.classList.add('nav-dock');
    this.root.append(rail);
    this.installNavDockDrag(rail);
    // 插件槽位（ctx.ui.rail / ctx.ui.quickTab）：随注册表增删实时同步导航入口与快捷页签。
    this.syncPluginRailSlots();
    this.disposers.add(onPluginSlotsChanged(() => {
      this.syncPluginRailSlots();
      this.syncPluginQuickTabs();
    }));
    // 窗口级动画（最大/还原/最小/关闭）走系统原生补间：宿主补回 WS_CAPTION，页面这边不参与。
    window.requestAnimationFrame(() => this.moveRailThumb(false));
    window.setTimeout(() => this.moveRailThumb(false), 160);
    this.scheduleNavDockGuide(rail);
  }

  /** 插件 ctx.actions.openQuick(tab)：内置页签、插件独立页签（plugin:<id>）或设置页签。 */
  private openQuickFromPlugin(tab?: string): void {
    if (!tab) {
      this.openQuick();
      return;
    }
    const builtin = ['cover', 'lyrics', 'visualizer', 'bgLyrics', 'play', 'sound', 'preview', 'transition', 'download'];
    let target: string | null = null;
    if (tab.startsWith('plugin:')) {
      const page = pluginQuickPageByTabKey(tab);
      if (page) target = `plugin:${page.pluginId}::${page.spec.key}`;
    } else if (builtin.includes(tab) || pluginQuickTabSlot(tab)) {
      target = tab;
    } else {
      const page = pluginQuickPageByTabKey(`plugin:${tab}`);
      if (page) target = `plugin:${page.pluginId}::${page.spec.key}`;
    }
    if (!target) {
      this.openSettingsSheet(tab);
      return;
    }
    if (this.quickPanelOpen) {
      this.setQuickTab(target);
    } else {
      this.quickTab = target;
      this.openQuick();
    }
  }

  private focusSearchFromPlugin(query?: string): void {
    this.focusSearch();
    if (!query) return;
    window.setTimeout(() => {
      if (!this.searchDockOpen) return;
      this.searchInput.value = query;
      this.searchInput.dispatchEvent(new Event('input', { bubbles: true }));
    }, 120);
  }

  /**
   * 新版悬浮导航条第一次露脸时讲一次用法。
   * 「第一次使用」和「本版更新后第一次启动」是同一个条件：本地没记过这条引导版本就弹。
   * 延后一点：启动时的逐块入场 / 登录浮层还在跑，太早弹会被盖住。
   */
  private scheduleNavDockGuide(dock: HTMLElement): void {
    if (!navDockGuidePending()) {
      window.setTimeout(() => {
        this.guideReady = true;
        guidePageEntered(this.railActiveKey ?? 'home');
      }, 1800);
      return;
    }
    const startedAt = performance.now();
    const attempt = (): void => {
      if (!dock.isConnected) return;
      // 登录浮层 / 启动画面还盖着就先等：引导指着导航条，可它这一会儿整层被挡住、根本看不见。
      // 最多等 90 秒，之后照弹（用户一直不登录也得知道有这条）。
      if (document.querySelector('.login, .splash:not(.is-done)') && performance.now() - startedAt < 90_000) {
        window.setTimeout(attempt, 800);
        return;
      }
      // 引导期间按住导航条：它可能刚好回到闲置态被收起（离开首页 5 秒），
      // 引导正指着那一块，收走就变成指空气。
      dock.classList.add('is-guide-hold');
      void showNavDockGuide(this.root, dock).then(() => {
        dock.classList.remove('is-guide-hold');
        this.guideReady = true;
        guidePageEntered(this.railActiveKey ?? 'home');
      });
    };
    window.setTimeout(attempt, 1600);
  }


  /** 所有内容页共用「滚到顶 / 顶栏随滚动隐退」状态。
   *  scroll 不冒泡，所以在 .stage 上走捕获阶段统一收：任何内容容器滚过 0 就收起品牌，
   *  正在向下滚就收起搜索框（向上滚立刻放回来），规则与首页原先那套完全一致。
   *  首页仍只走自己的 home-* 类，这里直接跳过它 —— 两套规则叠在一起会互相覆盖，
   *  而且首页的像素不能被这套推广改动。
   *  搜索框还多一条兜底：滚动一停就自己放回来（holdSearch 的 900ms 定时），
   *  否则用户滚到一半停在内容里，搜索框一直是隐的、点哪都点不到，看着就是「被内容压住」。 */
  /** 鼠标侧键前进/后退只在页面内处理。宿主不再装 WH_MOUSE_LL：
   *  低层钩子会让整机鼠标输入都经过本进程，页面重时会拖死系统光标。 */
  private installMouseSideNav(): void {
    const swallow = (event: MouseEvent): void => {
      if (event.button === 3 || event.button === 4) event.preventDefault();
    };
    window.addEventListener('mousedown', swallow, { capture: true });
    window.addEventListener('auxclick', (event) => {
      if (event.button !== 3 && event.button !== 4) return;
      event.preventDefault();
      if (event.button === 3) this.navigateBack();
      else this.navigateForward();
    }, { capture: true });
  }

  private installContentScrollState(): void {
    let source: HTMLElement | null = null;
    let lastTop = 0;
    let restTimer = 0;
    // 首页内容与首页门卫（登录引导 / 正在加载）各有自己的显隐规则，不走内容页的顶栏隐退逻辑。
    const onHome = (el: HTMLElement): boolean => el.closest('.ui-page.home, .account-gate') !== null;
    const releaseSearch = (): void => {
      window.clearTimeout(restTimer);
      restTimer = 0;
      this.root.classList.remove('is-search-away');
    };
    const holdSearch = (): void => {
      this.root.classList.add('is-search-away');
      window.clearTimeout(restTimer);
      restTimer = window.setTimeout(() => {
        restTimer = 0;
        this.root.classList.remove('is-search-away');
      }, 900);
    };
    this.stage.addEventListener('scroll', (event) => {
      const target = event.target;
      if (!(target instanceof HTMLElement) || target.closest('.is-hidden')) return;
      if (onHome(target)) return;
      const top = Math.max(0, target.scrollTop);
      // 换了一个滚动容器（真实切换页面，或 smooth 滚动只有一次事件）：
      // 把上一次的基线归零，否则第一次事件会被「top === lastTop」吞掉，
      // 品牌就一直收不起来 —— 实测过。
      if (target !== source) {
        source = target;
        lastTop = 0;
      }
      if (top === lastTop) return;
      this.root.classList.toggle('is-content-scrolled', top > 0);
      if (top <= 0 || top < lastTop) releaseSearch();
      else holdSearch();
      lastTop = top;
    }, { capture: true, passive: true });
    this.stage.addEventListener('wheel', (event) => {
      if (Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
      const target = event.target;
      if (!(target instanceof HTMLElement) || target.closest('.is-hidden')) return;
      if (onHome(target)) return;
      // 往上滚：搜索框立刻回来（不等 scroll 事件，和首页的手感一致）。
      if (event.deltaY < 0) {
        releaseSearch();
        return;
      }
      // wheel 的 target 往往是卡片/文字，沿父链找真正在滚的容器。
      let el: HTMLElement | null = target;
      while (el && el !== this.stage) {
        if (el.scrollTop > 0) {
          holdSearch();
          return;
        }
        el = el.parentElement;
      }
    }, { capture: true, passive: true });
  }

  /** 内容滚动时的速度驱动运动模糊。只动 .stage，顶栏/导航/播放条保持清晰。 */
  private installScrollMotionBlur(): void {
    let frame = 0;
    let current = 0;
    let target = 0;
    let source: HTMLElement | null = null;
    let lastTop = 0;
    let lastAt = 0;
    const clear = (): void => {
      target = 0;
      current = 0;
      this.stage.classList.remove('is-scroll-motion');
      this.stage.style.removeProperty('--scroll-blur');
    };
    const tick = (): void => {
      frame = 0;
      const settings = getSettings();
      const strength = Math.max(0, Math.min(12, settings.appearance.motionBlur));
      if (strength <= 0 || settings.appearance.reduceMotion || prefersReducedMotion()) {
        clear();
        return;
      }
      // 滚动停下后目标快速衰减，模糊随即收回；不做残留。
      target *= 0.86;
      current += (target - current) * 0.42;
      if (current < 0.08 && target < 0.08) {
        clear();
        return;
      }
      this.stage.style.setProperty('--scroll-blur', `${current.toFixed(2)}px`);
      this.stage.classList.add('is-scroll-motion');
      frame = requestAnimationFrame(tick);
    };
    const onScroll = (event: Event): void => {
      const el = event.target;
      if (!(el instanceof HTMLElement) || el.closest('.is-hidden')) return;
      if (el.scrollHeight <= el.clientHeight + 1) return;
      const top = Math.max(0, el.scrollTop);
      const now = performance.now();
      if (el !== source) {
        source = el;
        lastTop = top;
        lastAt = now;
        return;
      }
      const dt = Math.max(8, now - lastAt);
      const dy = Math.abs(top - lastTop);
      lastTop = top;
      lastAt = now;
      if (dy < 1) return;
      const settings = getSettings();
      const strength = Math.max(0, Math.min(12, settings.appearance.motionBlur));
      if (strength <= 0 || settings.appearance.reduceMotion || prefersReducedMotion()) return;
      const velocity = dy / dt;
      target = Math.min(strength, Math.max(target, velocity * 1.35));
      if (!frame) frame = requestAnimationFrame(tick);
    };
    this.stage.addEventListener('scroll', onScroll, { capture: true, passive: true });
    this.disposers.add(() => {
      this.stage.removeEventListener('scroll', onScroll, { capture: true });
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
      clear();
    });
  }

  /** 悬浮导航 dock：按住任意位置拖动即可搬走，位置存 localStorage。
   *  注意：不能在 dock 上 setPointerCapture —— 那会把后续 pointer 事件都改成 dock 自己收，
   *  按钮拿不到 up，click 就不会触发。这里用 window 级监听，拖动超过阈值后才接管。 */
  private installNavDockDrag(dock: HTMLElement): void {
    const STORE = 'zilux2.navDock';
    const MIN_SCALE = 0.82;
    const MAX_SCALE = 1.85;
    const clamp = (value: number, min: number, max: number): number => Math.min(Math.max(value, min), max);

    /** 闲置时归位的固定位置（与双击复位的落点一致）。 */
    /** 默认落点：窗口水平居中、落在顶部搜索框下方（和首页常驻点一致）。 */
    const DEFAULT_Y = 86;
    const restPlace = (): void => {
      // 用实际渲染宽度（offsetWidth 和 rect 差 6px，居中会偏）。
      const w = dock.getBoundingClientRect().width || dock.offsetWidth || 320;
      place(Math.round((window.innerWidth - w) / 2), DEFAULT_Y);
    };

    let scale = 1;

    const applyScale = (next: number, persist = true): void => {
      scale = clamp(next, MIN_SCALE, MAX_SCALE);
      dock.style.setProperty('--dock-scale', String(scale));
      // 缩放后按钮几何变了，滑块要重新量：先一帧后量，再补一帧兜住样式落定的时序。
      const remeasure = (): void => {
        this.moveRailThumb(false);
      };
      window.requestAnimationFrame(() => {
        remeasure();
        window.setTimeout(remeasure, 90);
      });
      if (persist) save();
    };

    const place = (x: number, y: number): void => {
      const w = dock.getBoundingClientRect().width || 320;
      const h = dock.offsetHeight || 40;
      dock.style.left = `${clamp(x, 8, window.innerWidth - w - 8)}px`;
      dock.style.top = `${clamp(y, 8, window.innerHeight - h - 8)}px`;
    };

    const save = (): void => {
      const rect = dock.getBoundingClientRect();
      localStorage.setItem(STORE, JSON.stringify({ x: Math.round(rect.left), y: Math.round(rect.top), scale }));
    };

    // 恢复位置与大小
    try {
      const saved = JSON.parse(localStorage.getItem(STORE) ?? 'null') as { x: number; y: number; scale?: number } | null;
      if (saved) {
        if (typeof saved.scale === 'number' && Number.isFinite(saved.scale)) applyScale(saved.scale, false);
        if (Number.isFinite(saved.x) && Number.isFinite(saved.y)) place(saved.x, saved.y);
      }
    } catch {
      /* 读不到就用默认位置 */
    }

    // 右下角拖动改大小
    const grip = h('span', { class: 'rail-resize', 'aria-hidden': 'true' });
    dock.append(grip);

    let drag: { startX: number; startY: number; originX: number; originY: number; moved: boolean } | null = null;
    let resize: { startX: number; startY: number; base: number } | null = null;
    let swallowClick = false;

    const onMove = (event: PointerEvent): void => {
      if (resize) {
        const delta = (event.clientX - resize.startX + (event.clientY - resize.startY)) / 150;
        applyScale(resize.base + delta, false);
        return;
      }
      if (!drag) return;
      const dx = event.clientX - drag.startX;
      const dy = event.clientY - drag.startY;
      if (!drag.moved && Math.hypot(dx, dy) < 5) return;
      drag.moved = true;
      dock.classList.add('is-dragging');
      place(drag.originX + dx, drag.originY + dy);
    };

    const onUp = (): void => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      if (resize) {
        resize = null;
        dock.classList.remove('is-resizing');
        save();
        return;
      }
      if (!drag) return;
      const moved = drag.moved;
      drag = null;
      dock.classList.remove('is-dragging');
      if (!moved) return;
      save();
      // 拖动收尾的那一下 click 要吞掉，避免顺手切页面。
      swallowClick = true;
      window.setTimeout(() => {
        swallowClick = false;
      }, 0);
    };

    dock.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) return;
      const target = event.target as HTMLElement;
      const rect = dock.getBoundingClientRect();
      if (target.closest('.rail-resize')) {
        resize = { startX: event.clientX, startY: event.clientY, base: scale };
        dock.classList.add('is-resizing');
        event.preventDefault();
      } else {
        drag = { startX: event.clientX, startY: event.clientY, originX: rect.left, originY: rect.top, moved: false };
      }
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
    });

    dock.addEventListener(
      'click',
      (event) => {
        if (!swallowClick) return;
        event.stopPropagation();
        event.preventDefault();
      },
      true,
    );

    window.addEventListener('resize', () => {
      const rect = dock.getBoundingClientRect();
      place(rect.left, rect.top);
      this.moveRailThumb(false);
    });
    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(() => {
        this.moveRailThumb(false);
        // 常驻态下宽度变了（按钮是异步补进来的）就重新居中，否则会停在中途量到的旧宽度上。
        if (this.dockPinned) restPlace();
      });
      // 宽高没变但内部按钮增删的情况，也要重新居中。
      new MutationObserver(() => {
        this.moveRailThumb(false);
        if (this.dockPinned) restPlace();
      }).observe(dock, { childList: true });
      observer.observe(dock);
    }

    // 双击空白处复位到左上默认位置与默认大小（双击图标仍是正常点击，不触发复位）。
    dock.addEventListener('dblclick', (event) => {
      if ((event.target as HTMLElement).closest('.rail-btn')) return;
      applyScale(1, false);
      requestAnimationFrame(() => {
        restPlace();
        save();
      });
    });

    /* ---------------- 显隐状态机：常驻 / 召唤 / 悬停 ----------------
     * 只有三个状态：pinned（首页常驻居中）、summoned（右键召到光标）、idle（悬停展开、移开收起）。
     * 三条硬规矩，之前「位置错乱 / 动画抽搐 / 闪一下就没了」全是这几条没守住：
     *  1) 位置只在收着的状态改；露在外面时谁都不许再 place()，否则就是一跳一跳地抽。
     *  2) 每次召唤领一个序号（dockSummonSeq），异步收尾回来发现序号变了就直接作废。
     *  3) 收场等动画真的 finished，不用 setTimeout 猜时长——猜早了会在半截里换位置。
     */
    type DockMode = 'pinned' | 'summoned' | 'idle';
    let mode: DockMode = 'pinned';
    let pointerNear = false;
    let pointerX = -1;
    let pointerY = -1;

    // 裁剪框比本体大一圈（左/右 -30px、下 -48px），把 0 10px 26px 的投影一起包进去，
    // 否则动画收尾那一帧阴影会「啪」地出现。
    const ENTER_FROM = {
      clipPath: 'inset(-30px 100% -48px -30px round 999px)',
      opacity: 0,
      transform: 'translate3d(-8px, 0, 0)',
    };
    const ENTER_TO = { clipPath: 'inset(-30px -30px -48px -30px round 999px)', opacity: 1, transform: 'translate3d(0, 0, 0)' };
    const EXIT_FROM = { clipPath: 'inset(-30px -30px -48px -30px round 999px)', opacity: 1, transform: 'translate3d(0, 0, 0)' };
    const EXIT_TO = {
      clipPath: 'inset(-30px 100% -48px -30px round 999px)',
      opacity: 0,
      transform: 'translate3d(6px, 0, 0)',
    };

    const cancelAnims = (): void => {
      this.dockEnterAnim?.cancel();
      this.dockEnterAnim = null;
      this.dockExitAnim?.cancel();
      this.dockExitAnim = null;
    };

    const clearTimers = (): void => {
      window.clearTimeout(this.dockMuteTimer);
      this.dockMuteTimer = 0;
      window.clearTimeout(this.dockHideTimer);
      this.dockHideTimer = 0;
    };

    /** 收着的状态（`is-dock-muted` 已加）。 */
    const isHidden = (): boolean => this.dockMuted;

    /** 某点是否落在导航条热区里：条只有 44px 高，上下留够才不会稍微偏一点就判成离开。 */
    const nearPoint = (x: number, y: number): boolean => {
      if (x < 0 || y < 0) return false;
      const box = dock.getBoundingClientRect();
      return x >= box.left - 28 && x <= box.right + 28 && y >= box.top - 40 && y <= box.bottom + 40;
    };

    /** 把导航条摆到某个点（居中于该点）。只允许在收着的状态下调用。 */
    const placeAt = (centerX: number, centerY: number): void => {
      const box = dock.getBoundingClientRect();
      const w = box.width || dock.offsetWidth || 320;
      const h = box.height || dock.offsetHeight || 44;
      const left = clamp(centerX - w / 2, 8, Math.max(8, window.innerWidth - w - 8));
      const top = clamp(centerY - h / 2, 8, Math.max(8, window.innerHeight - h - 8));
      dock.style.left = `${Math.round(left)}px`;
      dock.style.top = `${Math.round(top)}px`;
      this.moveRailThumb(false);
    };

    /** 闲置兜底：非常驻态 5 秒没动静就收起来；指针还停在条上就重新计时。 */
    const scheduleIdle = (): void => {
      window.clearTimeout(this.dockMuteTimer);
      this.dockMuteTimer = 0;
      if (this.dockSuspended) return;
      if (mode === 'pinned') return;
      this.dockMuteTimer = window.setTimeout(() => {
        this.dockMuteTimer = 0;
        if (mode === 'pinned' || isHidden()) return;
        // 搜索面板开着时先不收：它此刻已经由 CSS 藏起来了，再真收一次的话，
        // 搜完一关面板，导航条会停在「已收」状态，看起来像凭空消失。
        // 这里只是把计时续上，面板关掉之后照常 5 秒收起。
        if (this.root.classList.contains('is-search-open')) {
          scheduleIdle();
          return;
        }
        if (pointerNear || nearPoint(pointerX, pointerY)) {
          scheduleIdle();
          return;
        }
        void hideDock();
      }, 5000);
    };

    /** 展开：只在收着的状态下真正开动画；已经露着就只刷新计时，不重播。 */
    const showDock = (): void => {
      if (!isHidden()) {
        scheduleIdle();
        return;
      }
      cancelAnims();
      this.dockMuted = false;
      dock.classList.remove('is-dock-muted');
      const anim = dock.animate([ENTER_FROM, ENTER_TO], {
        duration: MOTION.base,
        easing: MOTION.ease,
        fill: 'both',
      });
      this.dockEnterAnim = anim;
      anim.addEventListener('finish', () => {
        if (this.dockEnterAnim !== anim) return;
        anim.cancel();
        this.dockEnterAnim = null;
      });
      scheduleIdle();
    };

    /** 收起：等动画真的落地才加 `is-dock-muted`；中途被打断就直接作废。 */
    const hideDock = (animate = true): Promise<void> => {
      clearTimers();
      if (isHidden()) return Promise.resolve();
      this.dockMuted = true;
      cancelAnims();
      if (!animate) {
        dock.classList.add('is-dock-muted');
        // 收干净了才归位：隐藏态里改坐标，眼睛看不到跳；下一次出现就是窗口正中那一位。
        if (mode !== 'pinned') restPlace();
        return Promise.resolve();
      }
      const anim = dock.animate([EXIT_FROM, EXIT_TO], {
        // 出场用后段加速的缓动，否则前 60% 就几乎看不见、读起来像硬切。
        duration: MOTION.base,
        easing: 'cubic-bezier(.4, 0, .2, 1)',
        fill: 'both',
      });
      this.dockExitAnim = anim;
      return anim.finished
        .then(
          () => undefined,
          () => undefined,
        )
        .then(() => {
          if (this.dockExitAnim !== anim) return;
          this.dockExitAnim = null;
          anim.cancel();
          // 期间已经又被展开/召唤了：这次收场作废，别把刚出来的又盖回去。
          if (!this.dockMuted) return;
          dock.classList.add('is-dock-muted');
          // 召唤出来用完了要回到原位：收干净之后（已经不可见）才搬回窗口正中，
          // 下一悬停/下一次召唤进来之前它就在中间，不会停在光标那儿。
          if (mode !== 'pinned') restPlace();
        });
    };

    /**
     * 右键召唤：先把条按出场轨迹收掉（等它真的跑完），再从光标那一点展开。
     * 收尾是异步的，所以领一个序号：这中间又点了别处 / 换了页面，这次召唤直接作废。
     */
    const summon = async (centerX: number, centerY: number): Promise<void> => {
      if (this.dockSuspended) return;
      const token = ++this.dockSummonSeq;
      mode = 'summoned';
      this.dockPinned = false;
      dock.classList.remove('is-pinned');
      clearTimers();
      await hideDock();
      if (token !== this.dockSummonSeq) return;
      placeAt(centerX, centerY);
      pointerNear = true;
      pointerX = centerX;
      pointerY = centerY;
      showDock();
    };

    /**
     * 常驻（首页）：一直露着、居中、不收；离开常驻就立刻收。
     * `on` 由 `showHome()` / `applyNavSnapshot()` 这类导航动作决定，别在别处乱调。
     */
    this.dockSetPinned = (on: boolean): void => {
      // 歌词页：谁来都按收着处理，出歌词页时 dockSuspend(false) 会按当时页面重算。
      if (this.dockSuspended) {
        this.dockPinned = false;
        dock.classList.remove('is-pinned');
        mode = 'idle';
        void hideDock(false);
        return;
      }
      this.dockPinned = on;
      dock.classList.toggle('is-pinned', on);
      clearTimers();
      // 常驻会接手位置：把没跑完的召唤作废，免得它的异步收尾再挪一次。
      this.dockSummonSeq += 1;
      if (on) {
        mode = 'pinned';
        restPlace();
        window.requestAnimationFrame(() => {
          restPlace();
          window.requestAnimationFrame(restPlace);
        });
        // 按钮/图标/字体是异步补进来的：只在几个关键时间点校一次，
        // 之后交给已有的 ResizeObserver / MutationObserver（它们在常驻态会重新居中）。
        // 不再每帧 restPlace —— 那会在 200Hz 下每秒做 200 次强制布局。
        window.setTimeout(() => { if (mode === 'pinned') restPlace(); }, 120);
        window.setTimeout(() => { if (mode === 'pinned') restPlace(); }, 420);
        void document.fonts?.ready.then(() => {
          if (mode === 'pinned') restPlace();
        });
        showDock();
      } else {
        mode = 'idle';
        // 离开首页：立刻收，并短暂屏蔽「靠近就展开」，否则按钮还压在指针下会马上弹回来。
        this.dockSuppressUntil = performance.now() + 520;
        void hideDock();
      }
    };

    /**
     * 歌词页开合时整体停用 / 恢复导航条。
     *
     * 歌词页是铺满整窗的覆盖层，导航条压在上面既挡视线又抢指针，所以进去就彻底关掉：
     * `is-dock-suspended` 让它连悬停判定都不参与（指针事件与可见性一起关掉），
     * 这里再把状态机按「收着」处理，出歌词页时按当时的页面重新落位（首页恢复常驻）。
     */
    this.dockSuspend = (on: boolean): void => {
      this.dockSuspended = on;
      dock.classList.toggle('is-dock-suspended', on);
      clearTimers();
      // 没跑完的召唤作废，免得它的异步收尾在歌词页里把条又搬出来。
      this.dockSummonSeq += 1;
      if (on) {
        this.dockPinned = false;
        dock.classList.remove('is-pinned');
        mode = 'idle';
        void hideDock(false);
        return;
      }
      this.dockSetPinned?.(this.homeView && !isArtistPageOpen());
    };

    // 非首页：指针靠近就展开，离开就收；召唤出来的条不跟指针（移开也留着，直到点别处 / 5 秒闲置 / 换页）。
    window.addEventListener('pointermove', (event) => {
      if (drag || resize) return;
      pointerX = event.clientX;
      pointerY = event.clientY;
      if (this.dockSuspended) return;
      // 搜索面板开着：导航条由 CSS 收着，不跟指针走（否则会一边藏着一边跑展开动画）。
      // 坐标照常更新，面板一关，下一次指针移动的判断才是对的。
      if (this.root.classList.contains('is-search-open')) return;
      // 常驻态不跟指针：先返回再量 nearPoint。此前是无条件 getBoundingClientRect，
      // 200Hz 鼠标等于每秒 200 次强制布局。
      if (mode === 'pinned') return;
      const near = nearPoint(event.clientX, event.clientY);
      pointerNear = near;
      if (near) {
        window.clearTimeout(this.dockHideTimer);
        this.dockHideTimer = 0;
        if (performance.now() < this.dockSuppressUntil) return;
        if (isHidden()) showDock();
        else scheduleIdle();
        return;
      }
      if (mode !== 'idle' || isHidden() || this.dockHideTimer) return;
      // 远离只在「持续停在外面」时才收：给 240ms 缓冲，斜着划过去不会被判成离开。
      this.dockHideTimer = window.setTimeout(() => {
        this.dockHideTimer = 0;
        if (mode !== 'idle' || isHidden()) return;
        if (nearPoint(pointerX, pointerY)) return;
        void hideDock();
      }, 240);
    });

    // 点到导航条以外的任何地方：召唤出来的那条立刻收掉（捕获阶段，避免被页面里的 stopPropagation 挡掉）。
    window.addEventListener(
      'pointerdown',
      (event) => {
        const target = event.target as HTMLElement | null;
        if (target?.closest('.rail.nav-dock')) return;
        if (mode !== 'summoned') return;
        mode = 'idle';
        this.dockSummonSeq += 1;
        void hideDock();
      },
      { capture: true },
    );

    // Esc 也能把召唤出来的条收掉。
    window.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      if (mode !== 'summoned' || isHidden()) return;
      mode = 'idle';
      this.dockSummonSeq += 1;
      void hideDock();
    });

    // 右键：任意位置都把导航条召到光标处，并从光标那一点展开。
    this.root.addEventListener('contextmenu', (event) => {
      const target = event.target as HTMLElement;
      // 浮层、控件、以及自带右键菜单的卡片/行不抢（那些菜单比召唤导航条更要紧）。
      if (
        target.closest(
          '.rail.nav-dock, .sheet, .login, .lyrics-view, .playerbar, .upnext, .quick, input, textarea, .poster, .fx-card, .wall-daily-layout .fx-hero-cover, .track-row',
        )
      ) {
        return;
      }
      event.preventDefault();
      void summon(event.clientX, event.clientY);
    });
  }

  /* ------------------------------------------------------------------ */
  /* 插件界面槽位：rail 入口 / 浮层 / 整页舞台层 / 快捷页签                  */
  /* ------------------------------------------------------------------ */

  /** 同步插件 rail 入口（ctx.ui.rail）：按注册表增删按钮；插件下线时收起它的浮层与整页。 */
  private syncPluginRailSlots(): void {
    const rail = this.railEl;
    if (!rail) return;
    const slots = pluginRailSlots();
    const wanted = new Set(slots.map((slot) => slot.key));
    for (const [key, entry] of [...this.pluginRailButtons]) {
      if (wanted.has(key)) continue;
      this.disposePluginPopover(key);
      this.disposePluginStage(key);
      entry.button.remove();
      this.pluginRailButtons.delete(key);
      this.railButtons.delete(key);
      if (this.railActiveKey === key) this.railActiveKey = null;
    }
    for (const slot of slots) {
      if (this.pluginRailButtons.has(slot.key)) continue;
      const button = h(
        'button',
        { class: 'rail-btn', title: slot.spec.label, 'aria-label': slot.spec.label },
        h('span', { class: 'rail-icon' }, icon(slot.spec.icon || 'layers', 20)),
        h('span', { class: 'rail-label', text: slot.spec.label }),
      );
      button.dataset.guide = slot.spec.guide || `nav-${slot.spec.id}`;
      button.dataset.railWeight = String(slot.spec.order ?? 60);
      button.dataset.pluginId = slot.pluginId;
      button.addEventListener('click', () => this.onPluginRailClick(slot.key));
      this.insertRailButton(button, slot.spec.order ?? 60);
      this.pluginRailButtons.set(slot.key, { slot, button });
      this.railButtons.set(slot.key, button);
    }
    this.moveRailThumb(false);
  }

  /** 按权重把插件入口插进导航条（内置入口占 10–45；spacer 之后是说明 / 设置）。 */
  private insertRailButton(button: HTMLButtonElement, weight: number): void {
    const rail = this.railEl;
    if (!rail) return;
    const spacer = rail.querySelector('.rail-spacer');
    for (const child of Array.from(rail.children)) {
      if (!(child instanceof HTMLElement)) continue;
      const w = Number(child.dataset.railWeight ?? NaN);
      if (Number.isFinite(w) && w > weight) {
        rail.insertBefore(button, child);
        return;
      }
    }
    if (spacer) rail.insertBefore(button, spacer);
    else rail.append(button);
  }

  private onPluginRailClick(key: string): void {
    const slot = pluginRailSlot(key);
    if (!slot) return;
    if (this.quickPanelOpen) this.closeQuick();
    closeArtistPage();
    const kind = slot.spec.kind ?? 'popover';
    if (kind === 'page') {
      void this.openPluginStage(key);
      return;
    }
    if (kind === 'action') {
      slot.spec.onClick?.();
      return;
    }
    this.togglePluginPopover(key);
  }

  private pluginStagePageName(slot: RegisteredPluginRail): string {
    return slot.spec.pageName || `slot:${slot.pluginId.toLowerCase()}:${slot.spec.id}`;
  }

  /** 交给插件 render() 的宿主句柄：壳控制浮层/舞台层的开关与按钮状态类。 */
  private pluginRailHost(slot: RegisteredPluginRail, button: HTMLButtonElement): PluginRailHost {
    const kind = slot.spec.kind ?? 'popover';
    return {
      kind,
      key: slot.key,
      pageName: this.pluginStagePageName(slot),
      isOpen: () => (kind === 'popover' ? this.pluginPopovers.get(slot.key)?.open === true : true),
      open: () => this.openPluginPopover(slot.key),
      close: () => this.closePluginPopover(slot.key),
      setStreaming: (on: boolean) => { button.classList.toggle('is-streaming', !!on); },
      setBadge: (text: string | null) => {
        let badge = button.querySelector<HTMLElement>('.rail-badge');
        if (!text) {
          badge?.remove();
          return;
        }
        if (!badge) {
          badge = h('span', { class: 'rail-badge', 'aria-hidden': 'true' });
          button.append(badge);
        }
        badge.textContent = text.slice(0, 6);
      },
    };
  }

  private togglePluginPopover(key: string): void {
    const runtime = this.pluginPopovers.get(key);
    if (runtime?.open) this.closePluginPopover(key);
    else this.openPluginPopover(key);
  }

  private ensurePluginPopoverRuntime(slot: RegisteredPluginRail): PluginPopoverRuntime | null {
    const existing = this.pluginPopovers.get(slot.key);
    if (existing) return existing;
    const entry = this.pluginRailButtons.get(slot.key);
    if (!entry) return null;
    const pop = h('div', { class: `plugin-pop${slot.spec.popoverClass ? ` ${slot.spec.popoverClass}` : ''}` }) as HTMLDivElement;
    pop.hidden = true;
    pop.dataset.pluginId = slot.pluginId;
    const runtime: PluginPopoverRuntime = { slot, button: entry.button, pop, handle: null, open: false };
    this.pluginPopovers.set(slot.key, runtime);
    this.bindPluginPopoverListeners();
    return runtime;
  }

  private bindPluginPopoverListeners(): void {
    if (this.pluginPopoverListenersBound) return;
    this.pluginPopoverListenersBound = true;
    const onOutside = (event: PointerEvent): void => {
      const target = event.target as Node | null;
      if (!target) return;
      for (const runtime of [...this.pluginPopovers.values()]) {
        if (!runtime.open) continue;
        if (runtime.pop.contains(target) || runtime.button.contains(target)) continue;
        this.closePluginPopover(runtime.slot.key);
      }
    };
    const onEscape = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      for (const runtime of [...this.pluginPopovers.values()]) {
        if (runtime.open) this.closePluginPopover(runtime.slot.key);
      }
    };
    const onResize = (): void => {
      for (const runtime of this.pluginPopovers.values()) {
        if (runtime.open) this.positionPluginPopover(runtime);
      }
    };
    document.addEventListener('pointerdown', onOutside);
    document.addEventListener('keydown', onEscape);
    window.addEventListener('resize', onResize);
    this.disposers.add(() => {
      document.removeEventListener('pointerdown', onOutside);
      document.removeEventListener('keydown', onEscape);
      window.removeEventListener('resize', onResize);
      this.pluginPopoverListenersBound = false;
    });
  }

  /** 插件浮层贴着对应 rail 按钮右侧弹出，并夹在窗口内。 */
  private positionPluginPopover(runtime: PluginPopoverRuntime): void {
    const { pop, button } = runtime;
    const rect = button.getBoundingClientRect();
    const height = pop.offsetHeight || 420;
    const top = Math.min(Math.max(12, rect.top - 6), Math.max(12, window.innerHeight - height - 12));
    pop.style.top = `${Math.round(top)}px`;
    pop.style.left = `${Math.round(rect.right + 14)}px`;
  }

  private openPluginPopover(key: string): void {
    let runtime: PluginPopoverRuntime | null | undefined = this.pluginPopovers.get(key);
    if (!runtime) {
      const slot = pluginRailSlot(key);
      runtime = slot ? this.ensurePluginPopoverRuntime(slot) : null;
    }
    if (!runtime || runtime.open) return;
    for (const other of [...this.pluginPopovers.values()]) {
      if (other !== runtime && other.open) this.closePluginPopover(other.slot.key);
    }
    if (!runtime.handle) {
      // 首次打开才渲染：避免没用到时白跑插件的面板代码。
      const host = this.pluginRailHost(runtime.slot, runtime.button);
      let rendered: PluginRailHandle | HTMLElement | void;
      try {
        rendered = runtime.slot.spec.render?.(host);
      } catch (error) {
        console.warn(`[plugin-slots] ${runtime.slot.pluginId} 的浮层渲染失败`, error);
        rendered = undefined;
      }
      const handle = rendered instanceof HTMLElement ? { element: rendered } : (rendered ?? null);
      if (!handle) return;
      runtime.handle = handle;
      runtime.pop.append(handle.element);
    }
    if (!runtime.pop.isConnected) document.body.append(runtime.pop);
    runtime.pop.hidden = false;
    runtime.open = true;
    this.positionPluginPopover(runtime);
    try { runtime.handle?.activate?.(); } catch (error) { console.warn('[plugin-slots] 浮层 activate 失败', error); }
    runtime.button.classList.add('is-on');
  }

  private closePluginPopover(key: string): void {
    const runtime = this.pluginPopovers.get(key);
    if (!runtime || !runtime.open) return;
    runtime.open = false;
    try { runtime.handle?.deactivate?.(); } catch (error) { console.warn('[plugin-slots] 浮层 deactivate 失败', error); }
    runtime.pop.hidden = true;
    runtime.button.classList.remove('is-on');
  }

  /** 提供浮层的插件下线：收起浮层、释放内容、移除外套（重新启用会重新渲染）。 */
  private disposePluginPopover(key: string): void {
    const runtime = this.pluginPopovers.get(key);
    if (!runtime) return;
    try { this.closePluginPopover(key); } catch { /* 清理失败不阻塞 */ }
    try { runtime.handle?.dispose?.(); } catch (error) { console.warn('[plugin-slots] 浮层 dispose 失败', error); }
    runtime.pop.remove();
    this.pluginPopovers.delete(key);
  }

  /** 打开插件整页舞台层（ctx.ui.rail({ kind: 'page' })）：整页接管 stage。 */
  private async openPluginStage(key: string): Promise<void> {
    if (this.pluginStageOpening) return;
    const slot = pluginRailSlot(key);
    if (!slot || (slot.spec.kind ?? 'popover') !== 'page') {
      // 提供这一页的插件已经不在了（历史恢复 / 卸载竞态）：安全回到首页。
      if (this.navApplying) void this.showHome({ inPlace: true });
      return;
    }
    let runtime = this.pluginStages.get(key);
    if (!runtime) {
      const entry = this.pluginRailButtons.get(key);
      const button = entry?.button ?? h('button', { class: 'rail-btn' });
      const host = h('div', { class: 'wallpaper-host plugin-stage-host is-hidden' });
      const hostApi = this.pluginRailHost(slot, button);
      let rendered: PluginRailHandle | HTMLElement | void;
      try {
        rendered = slot.spec.render?.(hostApi);
      } catch (error) {
        console.warn(`[plugin-slots] ${slot.pluginId} 的页面渲染失败`, error);
        rendered = undefined;
      }
      const handle = rendered instanceof HTMLElement ? { element: rendered } : (rendered ?? null);
      if (!handle) return;
      host.append(handle.element);
      this.stage.append(host);
      this.stageFlagsObserver?.observe(host, { attributes: true, attributeFilter: ['class'] });
      runtime = { slot, host, handle, pageName: this.pluginStagePageName(slot), mountPromise: null };
      this.pluginStages.set(key, runtime);
      this.syncStageVisibleFlags();
    }
    this.pluginStageOpening = true;
    const stage = runtime;
    try {
      closeArtistPage();
      this.legacyArtistLaunch = null;
      this.navBefore();
      this.pageToken += 1;
      this.flowViewToken += 1;
      this.pageLoading = false;
      this.pageReload = null;
      this.flowLoading = false;
      this.flowPending = false;
      // 进整页插件也是一次整页导航：导航条必须先退出常驻态，
      // 否则它会一直按「首页常驻」处理（右键只退场、不随光标召唤）。
      this.homeView = false;
      this.dockSetPinned?.(false);
      // 歌词页（整窗覆盖层）先退出，否则插件页会被它挡在下面。
      this.closeLyrics();
      this.wallShortcuts?.classList.remove('is-visible');
      this.setRailActive(key);
      // mount() 的同步前缀先把骨架画出来，数据在后台回来；
      // 先把层亮出来（上一页同时沿自己的轨迹退场），数据落定时再补逐块入场。
      if (!stage.mountPromise) {
        try {
          stage.mountPromise = Promise.resolve(stage.handle.mount?.());
        } catch (error) {
          stage.mountPromise = Promise.reject(error);
        }
      }
      const mounting = stage.mountPromise;
      await this.switchStageLayer(stage.host);
      await mounting;
    } finally {
      this.pluginStageOpening = false;
    }
  }

  /** 当前是否有任一插件整页舞台层露着（对应 .stage.has-wallpaper-visible）。 */
  private pluginStageVisible(): boolean {
    for (const runtime of this.pluginStages.values()) {
      if (!runtime.host.classList.contains('is-hidden')) return true;
    }
    return false;
  }

  /** 舞台元素 → 插件整页运行时（内置层返回 null）。 */
  private pluginStageForLayer(layer: HTMLElement | null): PluginStageRuntime | null {
    if (!layer) return null;
    for (const runtime of this.pluginStages.values()) {
      if (runtime.host === layer) return runtime;
    }
    return null;
  }

  /** 舞台上所有可切换的层：内置三层 + 每个插件整页舞台层。 */
  private allStageLayers(): HTMLElement[] {
    const layers: HTMLElement[] = [];
    if (this.homeHost) layers.push(this.homeHost);
    if (this.wallHost) layers.push(this.wallHost);
    if (this.dailyView) layers.push(this.dailyView);
    for (const runtime of this.pluginStages.values()) layers.push(runtime.host);
    return layers;
  }

  /** 提供整页的插件下线：正在看这一页就安全退回首页，然后释放页面与宿主层。 */
  private disposePluginStage(key: string): void {
    const runtime = this.pluginStages.get(key);
    if (!runtime) return;
    this.pluginStages.delete(key);
    const active = this.stageLayer === runtime.host;
    try { runtime.handle.dispose?.(); } catch (error) { console.warn('[plugin-slots] 舞台 dispose 失败', error); }
    if (active) {
      // 这一页已经不可用：不压栈，直接回首页；等切换动画收尾后再摘掉旧层。
      runtime.host.classList.add('is-hidden');
      this.stageLayer = null;
      this.syncStageVisibleFlags();
      void this.showHome({ inPlace: true }).finally(() => {
        runtime.host.remove();
        this.syncStageVisibleFlags();
      });
    } else {
      runtime.host.remove();
      this.syncStageVisibleFlags();
    }
  }

  /** 懒创建插件快捷页签的内容（ctx.ui.quickTab）：句柄缓存到页签注销为止。 */
  private ensurePluginQuickTabHandle(slot: RegisteredPluginQuickTab): PluginQuickTabHandle {
    const existing = this.pluginQuickTabHandles.get(slot.key);
    if (existing) return existing;
    let handle: PluginQuickTabHandle | null = null;
    try {
      const rendered = slot.spec.render({ refresh: () => { if (this.quickPanelOpen) this.renderQuickBody(); } });
      handle = rendered instanceof HTMLElement ? { element: rendered } : rendered;
    } catch (error) {
      console.warn(`[plugin-slots] ${slot.pluginId} 的快捷页签渲染失败`, error);
    }
    if (!handle || !(handle.element instanceof HTMLElement)) {
      const fallback = h(
        'div',
        { class: 'quick-grid' },
        h(
          'div',
          { class: 'quick-cell is-wide is-disabled' },
          h('div', { class: 'quick-cell-title', text: '插件页签不可用' }),
          h('div', { class: 'quick-cell-hint', text: '提供这一页的插件渲染失败或已停用。' }),
        ),
      );
      handle = { element: fallback };
    }
    this.pluginQuickTabHandles.set(slot.key, handle);
    return handle;
  }

  /** 离开插件快捷页签：通知插件停掉后台刷新 / 设备扫描；句柄保留，切回来复用。 */
  private deactivatePluginQuickTab(): void {
    const key = this.pluginQuickTabActiveKey;
    if (!key) return;
    this.pluginQuickTabActiveKey = null;
    try { this.pluginQuickTabHandles.get(key)?.deactivate?.(); } catch (error) { console.warn('[plugin-slots] 快捷页签 deactivate 失败', error); }
  }

  private disposePluginQuickTab(key: string): void {
    const handle = this.pluginQuickTabHandles.get(key);
    this.pluginQuickTabHandles.delete(key);
    if (this.pluginQuickTabActiveKey === key) this.pluginQuickTabActiveKey = null;
    try { handle?.dispose?.(); } catch (error) { console.warn('[plugin-slots] 快捷页签 dispose 失败', error); }
  }

  /** 当前停留的快捷页签由已下线插件提供：释放并回退到内置「页面」页签。 */
  private fallbackQuickTab(): void {
    const key = this.quickTab;
    if (key !== 'cover') this.disposePluginQuickTab(key);
    this.quickTab = 'cover';
    this.quickRoot?.classList.remove('is-airplay', 'is-download');
    if (this.quickPanelOpen) this.renderQuickBody();
  }

  private setRailActive(kind: string | null): void {
    const activeKey: string | null =
      kind === 'playlist'
        ? 'playlists'
        : kind === 'feed'
          ? this.feedRailKey
          : kind === 'daily'
            ? null
            : kind;
    this.railActiveKey = activeKey;
    this.paintRailActive();
    if (this.guideReady && activeKey) guidePageEntered(activeKey);
    // 壁纸层的显隐只在 switchStageLayer 里改：从这里直接 toggle 会把它瞬间掐掉，
    // 表现为「一切页面，壁零散连同退场动画一起消失，只剩背景色」。
  }

  private paintRailActive(): void {
    this.railButtons.forEach((btn, key) => {
      const active = key === this.railActiveKey;
      btn.classList.toggle('is-active', active);
      if (active) btn.setAttribute('aria-current', 'page');
      else btn.removeAttribute('aria-current');
    });
    this.moveRailThumb();
  }

  /** 把滑块挪到当前选中项：只改 transform/height，时长走运动令牌。 */
  private moveRailThumb(animate = true): void {
    const thumb = this.railThumb;
    if (!thumb) return;
    const btn = this.railActiveKey ? this.railButtons.get(this.railActiveKey) : null;
    if (!btn) {
      thumb.style.opacity = '0';
      return;
    }
    if (!animate) thumb.style.transition = 'none';
    thumb.style.opacity = '1';
    // 尺寸与位置全部跟着「那一颗按钮」走，而不是撑满侧栏两边——
    // 侧栏 hover 展开时宽度会变，撑满就会变成一大块压在图标上。
    // 滑块尺寸固定成按钮大小，只动 transform：
    // 之前同时过渡 left/width，切换时会看到一块「正在变形」的胶囊掠过两个图标，看起来就是错位。
    const dock = thumb.offsetParent as HTMLElement | null;
    const dockRect = dock ? dock.getBoundingClientRect() : null;
    const btnRect = btn.getBoundingClientRect();
    // 滑块比按钮小一圈、居中落在按钮上：贴着 3px 的按钮间距也不会蹭到相邻图标。
    // 尺寸跟着按钮实际宽度走（dock 可缩放），比按钮小 4px 才不会蹭到相邻图标。
    const size = Math.max(20, Math.round(btnRect.width - 4));
    thumb.style.left = '0';
    thumb.style.width = `${size}px`;
    thumb.style.height = `${size}px`;
    if (dockRect) {
      const dockStyle = window.getComputedStyle(dock as HTMLElement);
      const borderLeft = Number.parseFloat(dockStyle.borderLeftWidth) || 0;
      const borderTop = Number.parseFloat(dockStyle.borderTopWidth) || 0;
      // 以「图标本体」的中心为基准，而不是按钮盒：按钮内图标若因 padding/行高偏几像素，
      // 套在按钮上的环就会看着歪。没有 svg 时退回按钮盒中心。
      const icon = btn.querySelector('svg');
      const iconRect = icon ? icon.getBoundingClientRect() : btnRect;
      const cx = iconRect.left + iconRect.width / 2;
      const cy = iconRect.top + iconRect.height / 2;
      const dx = cx - dockRect.left - borderLeft - size / 2;
      const dy = cy - dockRect.top - borderTop - size / 2;
      thumb.style.transform = `translate3d(${dx}px, ${dy}px, 0)`;
    } else {
      thumb.style.transform = `translate3d(${btn.offsetLeft}px, ${btn.offsetTop}px, 0)`;
    }
    if (!animate) {
      window.requestAnimationFrame(() => {
        thumb.style.transition = '';
      });
    }
  }


  /* ------------------------------------------------------------------ */
  /* 前进 / 后退（鼠标侧键、navBack / navForward 命令）                   */
  /* ------------------------------------------------------------------ */

  private captureNavSnapshot(): NavSnapshot {
    const wall = this.wall;
    const pager = this.wallPager;
    return {
      // 以「当前舞台层」为准，不看 is-hidden：交叉淡入期间上一层还亮着，
      // 用 DOM 状态会把那一层也记成可见，返回时就多出一层空页面盖在上面。
      homeVisible: this.stageLayer === this.homeHost,
      dailyVisible: this.stageLayer === this.dailyView,
      wallVisible: this.stageLayer === this.wallHost,
      pluginStage: this.pluginStageForLayer(this.stageLayer)?.slot.key ?? null,
      // 冻结页面数据：离开后后台加载/收藏同步可能改写 this.wall，不能让历史快照跟着变。
      wall: {
        ...wall,
        tracks: wall.tracks.slice(),
        search: wall.search ? { pool: wall.search.pool.slice(), pending: wall.search.pending } : undefined,
      },
      wallPager: pager ? { pageSize: pager.pageSize, entries: pager.entries.map((entry) => ({ ...entry })) } : null,
      railActive: this.railActiveKey,
      discover: this.railActiveKey === 'discover',
      settingsPane:
        this.sheet && this.settingsSheetRoot && this.sheet.root === this.settingsSheetRoot
          ? this.settingsPaneKey
          : null,
      settingsRail: this.settingsRailBefore,
      lyrics: this.lyrics !== null,
      discoverState: this.discover && this.discoverStateRelevant() ? this.discover.captureNavState() : null,
      flowKind: this.flowKind,
      flowLoading: this.flowLoading,
      wallLoading: this.pageLoading,
      reload: this.pageReload,
      likedMode: this.likedMode,
      localMode: this.localMode,
      localQuery: this.localQuery,
      localArtistFilter: this.localArtistFilter,
      feedRailKey: this.feedRailKey,
      legacyArtist: isArtistPageOpen() && this.legacyArtistLaunch ? { ...this.legacyArtistLaunch } : null,
    };
  }

  private discoverStateRelevant(): boolean {
    return this.stageLayer === this.wallHost && this.railActiveKey === 'discover';
  }

  private navSignature(snapshot: NavSnapshot): string {
    const wall = snapshot.wall;
    const wallKey = [
      wall.kind,
      wall.title,
      wall.playlistKey ?? '',
      wall.playlistId ?? '',
      wall.smartPlaylistId ?? '',
      wall.feedSource ?? '',
      wall.feedKind ?? '',
      wall.feedSeedId ?? '',
    ].join(':');
    const discoverKey = snapshot.discover && snapshot.discoverState && this.discover
      ? this.discover.navStateSignature(snapshot.discoverState)
      : '';
    return [
      snapshot.homeVisible ? 'home' : '',
      snapshot.dailyVisible ? 'daily' : '',
      snapshot.wallVisible ? 'wall' : '',
      snapshot.pluginStage ? `stage:${snapshot.pluginStage}` : '',
      snapshot.wallVisible && !snapshot.discover ? wallKey : '',
      snapshot.railActive ?? '',
      snapshot.discover ? `discover:${discoverKey}` : '',
      snapshot.dailyVisible ? `flow:${snapshot.flowKind ?? ''}` : '',
      snapshot.settingsPane ? `settings:${snapshot.settingsPane}` : '',
      snapshot.lyrics ? 'lyrics' : '',
      snapshot.legacyArtist ? 'artist' : '',
      snapshot.wallVisible && !snapshot.discover
        ? `state:${snapshot.likedMode}|${snapshot.localMode}|${snapshot.localQuery}|${snapshot.localArtistFilter ?? ''}|${snapshot.feedRailKey ?? ''}`
        : '',
    ].join('|');
  }

  /** 页面级导航前调用：把「离开前」的界面压入后退栈，并清空前进栈。 */
  private navBefore(): void {
    if (this.navApplying) return;
    // 任何一次真正的导航都先离开首页常驻态；首页会在 showHome() 里重新钉住。
    this.dockSetPinned?.(false);
    const snapshot = this.captureNavSnapshot();
    // 每次导航动作都把「出发前」的界面压栈：后退回到某页后再从该页出发，也要能再退回它。
    // （去重由返回/前进时的同签名跳过处理；若在这里按上次签名吞掉压栈，后退后就丢了一页。）
    this.navBackStack.push(snapshot);
    if (this.navBackStack.length > 80) this.navBackStack.shift();
    this.navForwardStack.length = 0;
  }

  private flowLoaderFor(kind: 'daily' | 'radar'): () => Promise<OnlineTrack[]> {
    return kind === 'radar'
      ? async () => (await fetchFeed('netease', 'radar', 120)).tracks
      : () => this.loadFxDailyTracks();
  }

  private ensureDiscover(): DiscoverView {
    if (!this.discover) {
      this.discover = new DiscoverView(this.wallHost, {
        play: (tracks, index) => playQueue(tracks, index, true),
        playRadio: (tracks) => this.playRadio(tracks),
        openPlaylist: (item) => void this.showPlaylist(item),
        openSheet: (title, build) => this.openSheet(title, build),
        search: (query) => void this.runDiscoverSearch(query),
        onRendered: () => this.wallMotion().play(),
        onBeforeNavigate: () => this.navBefore(),
        onBack: () => this.navigateBack(),
      });
    }
    return this.discover;
  }

  /** 作废仍在飞的页面加载（换页 / 原地刷新都会调用）。 */
  private resetPageRequests(): void {
    this.pageToken += 1;
    this.flowViewToken += 1;
    this.pageLoading = false;
    this.pageReload = null;
    this.flowLoading = false;
    this.flowPending = false;
  }

  /** 原地刷新当前墙（数据/账号变化触发）：不计入历史，只作废旧请求并复用当前页。 */
  private quietWallRefresh(): number {
    this.resetPageRequests();
    return this.pageToken;
  }

  /** 进入海报墙类页面前的统一收尾：关旧歌手浮层 → 压栈 → 作废旧页仍在飞的加载。返回本次墙加载令牌。 */
  private beginWallPage(): number {
    closeArtistPage();
    this.legacyArtistLaunch = null;
    this.navBefore();
    this.resetPageRequests();
    return this.pageToken;
  }

  private openLegacyArtist(launch: LegacyArtistLaunch): void {
    closeArtistPage();
    this.legacyArtistLaunch = { ...launch };
    void openArtistPage(
      this.stage,
      () => {
        this.root.classList.toggle('is-content-scrolled', (this.stageLayer?.scrollTop ?? 0) > 0);
        this.root.classList.remove('is-search-away');
        this.dockSetPinned?.(this.homeView && !this.lyrics);
        this.syncVisiblePages();
        this.refreshWallShortcuts();
        if (!isArtistPageOpen() && !this.navApplying) this.legacyArtistLaunch = null;
      },
      launch.source,
      launch.name,
      launch.id,
    );
    this.syncVisiblePages();
    this.refreshWallShortcuts();
  }

  private applyNavSnapshot(target: NavSnapshot): void {
    this.navApplying = true;
    // 侧键返回是直接改 is-hidden，不经过 switchStageLayer：先把每层的行内 pointer-events 清掉，
    // 否则上一轮当过「退场方」的那层回来以后仍然点不动（表现就是整个界面只有播放条能点）。
    for (const layer of this.allStageLayers()) {
      layer?.style.removeProperty('pointer-events');
    }
    try {
      // 当前开着的旧版歌手浮层先关掉；若目标也在歌手浮层里，底层页面恢复完后再按参数重开。
      if (isArtistPageOpen()) closeArtistPage();
      this.legacyArtistLaunch = null;
      const settingsOpen = this.sheet !== null
        && this.settingsSheetRoot !== null
        && this.sheet.root === this.settingsSheetRoot;
      if (settingsOpen && !target.settingsPane) this.sheet?.close();
      if (this.lyrics && !target.lyrics) this.closeLyrics();
      // 作废上一页仍在飞的所有加载。
      this.pageToken += 1;
      this.flowViewToken += 1;
      this.pageLoading = false;
      this.pageReload = null;
      this.flowLoading = false;
      this.flowPending = false;

      if (target.pluginStage) {
        void this.openPluginStage(target.pluginStage);
      } else if (target.discover) {
        this.ensureDiscover();
        this.wallPager = null;
        this.flowPending = false;
        this.hideDailyView();
        this.wallShortcuts?.classList.remove('is-visible');
        if (target.discoverState) this.discover?.restoreNavState(target.discoverState);
        else void this.discover?.show();
        void this.switchStageLayer(this.wallHost);
        this.railActiveKey = target.railActive ?? 'discover';
        this.paintRailActive();
      } else if (target.dailyVisible) {
        const kind = target.flowKind ?? 'daily';
        if (target.flowLoading || this.flowKind !== kind) {
          void this.showFlowView(
            kind === 'radar' ? '私人雷达' : '今日推荐',
            this.flowLoaderFor(kind),
            target.railActive === 'daily30' ? 'daily30' : 'daily',
            kind,
          );
        } else {
          // 回到「今日推荐」这一层：先让整页可量（FX 需要尺寸），换层本身仍然交给 switchStageLayer——
          // 侧键返回和点击导航必须是同一套动画，这里不许自己动 home/wall 的显隐。
          this.dailyView.classList.remove('is-hidden');
          this.dailyFx.show('daily');
          this.dailyFx.syncCurrent(playerState().track, !playerState().playing);
          void this.switchStageLayer(this.dailyView);
        }
        this.railActiveKey = target.railActive;
        this.paintRailActive();
      } else if (target.wallVisible) {
        this.flowPending = false;
        this.hideDailyView();
        // 先还原影响墙面显示内容的页内状态，再铺内容。
        this.likedMode = target.likedMode;
        this.localMode = target.localMode;
        this.localQuery = target.localQuery;
        this.localArtistFilter = target.localArtistFilter;
        this.feedRailKey = target.feedRailKey;
        this.wall = target.wall;
        this.wallPager = target.wallPager;
        if (target.wallLoading && target.reload) {
          // 离开时页面数据还在加载：重走该页面的加载入口，恢复“同步中…”态并继续取数。
          this.pageLoading = false;
          this.pageReload = null;
          target.reload();
        } else {
          this.renderWall();
        }
        this.railActiveKey = target.railActive;
        this.paintRailActive();
      } else {
        this.flowPending = false;
        this.hideDailyView();
        this.wallShortcuts?.classList.remove('is-visible');
        void this.switchStageLayer(this.homeHost);
        this.railActiveKey = target.railActive;
        this.paintRailActive();
        // 返回/前进回到首页走同一套门卫判定；登录后还没为这个账号取过首页数据的，立刻补一轮。
        this.refreshAccountGate();
        if (this.loggedInNow() && !this.homeAccountReady) void this.loadHomeData({ animate: false });
      }
      // 覆盖层在底层页面恢复之后重新打开，避免被 renderWall/切层过程顺手关掉。
      if (target.legacyArtist) this.openLegacyArtist(target.legacyArtist);
      if (target.settingsPane) {
        const nowSettingsOpen = this.sheet !== null
          && this.settingsSheetRoot !== null
          && this.sheet.root === this.settingsSheetRoot;
        if (!nowSettingsOpen || this.settingsPaneKey !== target.settingsPane) {
          this.settingsRailBefore = target.settingsRail ?? target.railActive;
          this.openSettingsSheet(target.settingsPane);
        }
        this.railActiveKey = target.railActive;
        this.paintRailActive();
      }
      if (target.lyrics && !this.lyrics) this.openLyrics();
      // 返回/前进恢复到首页时，导航条也要回到首页的常驻态（其余页面保持隐藏待悬停）。
      this.homeView = !target.dailyVisible && !target.wallVisible && !target.pluginStage && !target.discover;
      this.dockSetPinned?.(this.homeView);
    } finally {
      this.navApplying = false;
    }
  }

  private navigateBack(): void {
    // 搜索/歌手/歌单浮层自管 history：在栈内时交给它后退，退到底后再由这里接管后续页面。
    // typeof：本类的方法单测会脱离模块独立编译，此时没有注入 searchController。
    if (typeof searchController !== 'undefined' && searchController.navigateBack()) return;
    if (this.searchDockOpen) {
      this.closeSearchDock();
      return;
    }
    // 浮层优先：登录 / 设置 / 歌词都是盖在页面上的临时层。侧键返回先关它们，
    // 否则用户按下返回看到画面没变化，会以为「返回不了」。
    // 只认「还挂在文档里」的浮层：登录层可能在别处被移除但字段没清，
    // 那样每次返回都会去关一个已经不存在的东西，表现就是按了没反应。
    if (this.loginOverlay?.isConnected) {
      this.closeLogin();
      return;
    }
    if (this.loginOverlay) this.loginOverlay = null;
    if (this.sheet?.root.isConnected) {
      const isSettings = this.settingsSheetRoot !== null && this.sheet.root === this.settingsSheetRoot;
      if (!isSettings) {
        // 普通弹层（歌曲操作 / 评论等）不属于页面历史：返回只收起它，不记历史。
        this.sheet.close();
        return;
      }
      // 设置是历史里的一层（打开设置时已把底层页面压栈）：走下面的通用返回，
      // 把“设置开着”的快照存进前进栈，再恢复它下面那一页。
    } else if (this.sheet) {
      this.sheet = null;
    }
    // 旧版歌手浮层里的专辑页是浮层内部的一级：返回先退到歌手页本身，但不把它丢掉。
    // 栈里可能积着「视觉上跟当前一模一样」的快照（同一页面被重复压栈），
    // 以前直接 pop 一条会让侧键看起来没反应，连按几次就「返回不了」。
    // 这里跳过与当前界面同签名的条目；整栈都跳过完就退回首页兜底。
    // 歌词 / 设置 / 旧歌手浮层同样作为历史中的一层：打开时底层页面已经入栈，
    // 返回时自然弹回底层；刚才是“浮层开着”的快照进入前进栈，前进可原样重开。
    if (isArtistPageOpen() && this.stage.querySelector('.artist-page--album')) {
      backFromArtist();
      return;
    }
    const current = this.navSignature(this.captureNavSnapshot());
    let target = this.navBackStack.pop();
    let hops = 0;
    while (target && this.navSignature(target) === current && hops < 80) {
      hops += 1;
      target = this.navBackStack.pop();
    }
    if (!target) {
      // 已经在首页且没有更早历史：无效方向必须原地不动。
      const homeSnapshot: NavSnapshot = {
        ...this.captureNavSnapshot(),
        homeVisible: true,
        dailyVisible: false,
        wallVisible: false,
        pluginStage: null,
        railActive: 'home',
        discover: false,
        discoverState: null,
        flowKind: null,
        flowLoading: false,
        wallLoading: false,
        reload: null,
        settingsPane: null,
        settingsRail: null,
        lyrics: false,
        legacyArtist: null,
      };
      if (current === this.navSignature(homeSnapshot)) return;
      // 无历史可退时静默兜底回首页：不能触发 navBefore 把当前页又压回后退栈。
      this.navApplying = true;
      try {
        void this.showHome();
      } finally {
        this.navApplying = false;
      }
      return;
    }
    this.navForwardStack.push(this.captureNavSnapshot());
    this.applyNavSnapshot(target);
  }

  private navigateForward(): void {
    if (typeof searchController !== 'undefined' && searchController.navigateForward()) return;
    const current = this.navSignature(this.captureNavSnapshot());
    let target = this.navForwardStack.pop();
    let hops = 0;
    while (target && this.navSignature(target) === current && hops < 80) {
      hops += 1;
      target = this.navForwardStack.pop();
    }
    if (!target) return;
    this.navBackStack.push(this.captureNavSnapshot());
    if (this.navBackStack.length > 80) this.navBackStack.shift();
    this.applyNavSnapshot(target);
  }

  private updateRailBadges(): void {
    const localBtn = this.railButtons.get('local');
    if (!localBtn) return;
    const lib = localLibrary();
    localBtn.title = lib ? `本地曲库 · ${lib.entries.length} 首` : '本地曲库';
  }

  /* ------------------------------------------------------------------ */
  /* 首页                                                                */
  /* ------------------------------------------------------------------ */

  private preferredSource(): OnlineSource | null {
    const logged = getAccounts().filter((item) => item.loggedIn);
    const chosen = logged.find((item) => item.source === 'netease') ?? logged[0];
    return (chosen?.source as OnlineSource | undefined) ?? null;
  }

  /** 舞台上当前露着的那一层（home / wall / daily / wallpaper 之一）。 */
  private stageLayer: HTMLElement | null = null;
  private stageMotion: Animation | null = null;
  /** 正在进入「今日推荐 / 私人雷达」整页：期间别的渲染不要把它收起来。 */
  private flowPending = false;

  /**
   * 换舞台层：新层淡入、旧层同时淡出并留在原位，视觉上像同一张画布上换内容。
   * 打断：重复调用时先把旧动画 cancel 掉，立刻按最新目标重新发，不排队、不叠加。
   */
  /** 歌曲墙 / 发现页共用的逐块运动实例（按需创建，root 就是宿主本身）。 */
  private wallMotion(): BlockEntrance {
    if (!this.wallEntrance) {
      // 顶部大字（`.wall-title` / 发现页小节）走逐字上浮显影；区块标题仍只做轻量款。
      this.wallEntrance = new BlockEntrance(this.wallHost, {
        items: WALL_ITEMS,
        heads: WALL_HEADS,
        titles: WALL_TITLES,
        // 海报墙会连续追加几千张卡：逐张入场结束后必须撤掉合成层。
        // 若像普通卡片一样留 `.is-block-settled`（will-change: transform），
        // 每张海报都会常驻一个合成层，滚动时整个 WebView（含歌词）一起掉帧。
        retainLayer: (el) => !el.matches('.wall-grid .poster'),
      });
    }
    return this.wallEntrance;
  }

  /** 舞台层元素 → 可见性注册表里的页面名；认不出来的当首页（首屏本来就是首页）。 */
  private pageNameOf(layer: HTMLElement | null): string {
    if (!layer || layer === this.homeHost) return 'home';
    if (layer === this.wallHost) return 'wall';
    if (layer === this.dailyView) return 'daily';
    const stage = this.pluginStageForLayer(layer);
    if (stage) return stage.pageName;
    return 'home';
  }

  private syncVisiblePages(): void {
    if (this.lyrics) setVisiblePages(['lyrics']);
    else if (isArtistPageOpen()) setVisiblePages([]);
    else setVisiblePages([this.pageNameOf(this.stageLayer)]);
  }

  private async switchStageLayer(next: HTMLElement | null): Promise<void> {
    // 换页时先把「内容页滚过顶」的表现复位：新页面还没滚，顶栏得完整露出来。
    // （同一层内部换内容会在这里早退，所以放在早退之前。）
    this.root.classList.remove('is-content-scrolled', 'is-search-away');
    // 舞台目标不是整页时，说明用户已经离开那一页：解除进门标记，
    // 否则 hideDailyView() 会被守卫挡住，整页留在上面盖住首页。
    if (next !== this.dailyView) this.flowPending = false;
    // 先恢复可点：早期实现里「已经在这个层」会直接 return，
    // 但那一层可能刚当过退场方（被写成 pointer-events:none），于是界面点不动。
    next?.style.removeProperty('pointer-events');
    if (this.stageLayer === next) return;
    const prev = this.stageLayer;
    if (prev === this.wallHost) this.wallDaily?.hide();
    if (next === this.wallHost) this.wallDaily?.show('daily');
    this.stageLayer = next;
    // 舞台层切换是「当前在哪一页」的唯一收口：在这里告诉可见性注册表，
    // 台下的页面才有机会把自己的 rAF / 定时器 / 视频解码停下来。
    // 交叉淡入期间只报「新上台的那一层」——旧层正在 260ms 内退场，
    // 它的内容在退场途中不该被冻住（会看出卡顿），交给它自己的 is-hidden 处理。
    this.syncVisiblePages();
    // 其余层直接收起来，只留「正在退场」和「正在进场」两层同场。
    for (const layer of this.allStageLayers()) {
      if (layer && layer !== next && layer !== prev) layer.classList.add('is-hidden');
    }
    this.stageMotion?.cancel();
    this.stageMotion = null;
    if (prefersReducedMotion()) {
      if (prev) prev.classList.add('is-hidden');
      if (next) {
        next.classList.remove('is-hidden');
        next.style.pointerEvents = '';
      }
      return;
    }
    // 直接打断上一段动画，避免切页时为了重启 CSS 动画强制布局整棵舞台。
    const { motionBlur, reduceMotion } = getSettings().appearance;
    if (motionBlur > 0 && !reduceMotion) {
      const easing = 'cubic-bezier(.2,.7,.2,1)';
      this.stageMotion = this.stage.animate([
        { filter: 'blur(0)', easing },
        { filter: `blur(${motionBlur}px)`, offset: 0.18, easing },
        { filter: `blur(${motionBlur * 0.58}px)`, offset: 0.62, easing },
        { filter: 'blur(0)' },
      ], 460);
    }
    // 交叉：新层立刻显形并开始入场，旧层同时退场——两段动画重叠，看起来是一层里的内容在换，而不是两个页面。
    const jobs: Promise<void>[] = [];
    if (next) {
      next.classList.remove('is-hidden');
      next.style.pointerEvents = '';
      if (next === this.wallHost) this.wallEntrance?.reveal();
      else {
        const stage = this.pluginStageForLayer(next);
        if (stage?.handle.reveal) {
          try { stage.handle.reveal(); } catch (error) { console.warn('[plugin-slots] 舞台 reveal 失败', error); }
        } else {
      // 整层视图是成百上千节点的整屏表面：带 filter blur 的关键帧会逐帧把整层重新栅格化（实测单帧 80–240ms）。
      // 只保留淡入 + 上移（合成层属性），观感仍是「同一层里浮上来」，但不再拖垮每一切换。
          jobs.push(enterMotion(next, { duration: MOTION.base, blur: 0 }));
        }
      }
    }
    if (prev) {
      prev.style.pointerEvents = 'none';
      const stagePrev = this.pluginStageForLayer(prev);
      let leaving: Promise<void>;
      if (prev === this.wallHost && this.wallEntrance) {
        leaving = this.wallEntrance.leave();
      } else if (stagePrev?.handle.leave) {
        const run = stagePrev.handle.leave.bind(stagePrev.handle);
        leaving = Promise.resolve().then(() => run()).catch(() => undefined);
      } else {
        leaving = leaveMotion(prev, { duration: MOTION.fast, rise: 8, blur: 0 });
      }
      jobs.push(
        leaving.then(() => {
          if (this.stageLayer !== prev) prev.classList.add('is-hidden');
        }),
      );
    }
    await Promise.all(jobs);
  }

  /** 收起「今日推荐」整页（任何其它导航都先调这个）。 */
  private hideDailyView(): void {
    // 进入整页的过程里，其它视图的渲染（例如首页数据回来后的 renderWall）会顺带调用这里，
    // 直接把整页收掉就会留下空白舞台。以 flowPending 为准，进门期间谁都不许收。
    if (this.flowPending) return;
    if (!this.dailyView) return;
    // 离开整页后恢复普通裁切，避免别的视图也跟着溢出。
    this.root.classList.remove('is-flow-view');
    this.dailyView.classList.add('is-hidden');
    this.dailyFx.hide();
  }

  /** 通用整页：标题四个字 + 数据来源都由调用方给（今日推荐 / 私人雷达 …）。 */
  private async showFlowView(
    word: string,
    load: () => Promise<OnlineTrack[]>,
    railKey: "daily" | "daily30",
    kind: 'daily' | 'radar' = word === '私人雷达' ? 'radar' : 'daily',
  ): Promise<void> {
    const token = ++this.flowViewToken;
    this.flowKind = kind;
    this.flowLoading = true;
    // 整页视图要让封面带越过顶栏顶到窗口沿：放行 .main/.stage 的裁剪。
    this.root.classList.add('is-flow-view');
    this.homeView = false;
    this.dockSetPinned?.(false);
    this.flowPending = true;
    this.closeLyrics();
    // 先自己把容器亮出来：switchStageLayer 里「同目标早退」的分支不会再动 is-hidden，
    // 只靠它就可能在重复进入时留下一个隐藏的整页（表现为整块舞台空白、只剩播放条能点）。
    this.dailyView.classList.remove('is-hidden');
    this.dailyView.style.removeProperty('pointer-events');
    void this.switchStageLayer(this.dailyView);
    this.wallShortcuts?.classList.remove('is-visible');
    this.feedRailKey = '';
    this.setRailActive(railKey);
    this.dailyFx.setWord(word);
    this.dailyFx.setLoader(load);
    try {
      await load();
    } catch (err) {
      if (token !== this.flowViewToken) return;
      console.warn('[app] flow view load failed', err);
      toast('内容读取失败，稍后重试', 'error');
    }
    // 迟到的整页结果不得盖住后来切到的页面。
    if (token !== this.flowViewToken || this.stageLayer !== this.dailyView || !this.root.classList.contains('is-flow-view')) return;
    this.dailyFx.show('daily');
    this.dailyFx.syncCurrent(playerState().track, !playerState().playing);
    this.flowPending = false;
    this.flowLoading = false;
  }

  /** rail「今日推荐」：大封面 + 卡片网格的整页。 */
  private async showDailyView(): Promise<void> {
    await this.showFlowView('今日推荐', this.flowLoaderFor('daily'), 'daily', 'daily');
  }

  /** 私人雷达：同一套整页，换成雷达数据。 */
  private async showRadarView(): Promise<void> {
    await this.showFlowView('私人雷达', this.flowLoaderFor('radar'), 'daily', 'radar');
  }

  /**
   * 回首页。
   * 默认走缓存（2 分钟内切回来直接显示，不重排）；
   * `force: true` 用于「登录状态变了 / 网络刚就绪」这类必须重新取数的时机。
   */
  private async showHome(options: { force?: boolean; inPlace?: boolean } = {}): Promise<void> {
    if (!options.inPlace) {
      closeArtistPage();
      this.legacyArtistLaunch = null;
      this.navBefore();
    }
    this.homeView = true;
    this.resetPageRequests();
    this.wallPager = null;
    this.hideDailyView();
    this.closeLyrics();
    void this.switchStageLayer(this.homeHost);
    this.wallShortcuts?.classList.remove('is-visible');
    this.setRailActive('home');
    this.dockSetPinned?.(true);
    // 有缓存且没过期就直接用：切回来当场就是完整内容（入场由 HomeView.reveal() 立播），
    // 不再「先正常铺着、等网络回来再整屏重置一次」。
    const loggedIn = this.loggedInNow();
    const stale =
      options.force === true ||
      !this.homeData ||
      this.homeData.loggedIn !== loggedIn ||
      !this.homeAccountReady ||
      Date.now() - this.homeDataAt > HOME_DATA_TTL;
    if (!loggedIn) {
      // 未登录时首页内容被登录引导页盖着：不拉推荐 / 歌单，门卫就位即可。
      this.homeAccountReady = false;
    } else if (stale) {
      // 强制刷新（登录/联网就绪）时内容通常会变多，这时重放一次入场是「内容真的来了」；
      // 普通切回来不重放，避免整屏重置。
      await this.loadHomeData({ animate: options.force === true || !this.homeData });
    }
    this.dockSetPinned?.(true);
    // 需求：只有首页导航条常驻（放在 hideDailyView 之后，否则会被它的解除覆盖）。
    this.dockSetPinned?.(true);
    this.refreshAccountGate();
  }

  /* ------------------------------------------------------------------ */
  /* 发现                                                                */
  /* ------------------------------------------------------------------ */

  /** rail「发现」：在 wallHost 里渲染发现页（排行榜 / 歌单广场 / 漫游 / 播客 / 收藏）。 */
  private async showDiscover(chart?: { kind: 'chart'; source: string; id: string }): Promise<void> {
    closeArtistPage();
    this.legacyArtistLaunch = null;
    this.homeView = false;
    this.dockSetPinned?.(false);
    this.navBefore();
    this.pageToken += 1;
    this.flowViewToken += 1;
    this.pageLoading = false;
    this.pageReload = null;
    this.flowLoading = false;
    this.flowPending = false;
    this.wallPager = null;
    this.hideDailyView();
    this.closeLyrics();
    this.wallShortcuts?.classList.remove('is-visible');
    this.setRailActive('discover');
    const discover = this.ensureDiscover();
    // 同一宿主里从别的一屏（海报墙 / 歌单详情）切进发现：先把旧内容收回去，再换发现页。
    // 直接换就是「啪」一下整屏置换，前面那屏连退场都没有。
    const sameHost =
      this.stageLayer === this.wallHost && !this.wallHost.classList.contains('is-hidden');
    if (sameHost && this.wallEntrance?.hasTargets() && !prefersReducedMotion()) {
      await this.wallMotion().leave();
    }
    // 顺序：先让发现页把骨架铺进（此时墙还是藏着的），再亮层。
    // 反过来会让 reveal() 先对着上一屏旧节点开一遍入场，紧接着又被换掉。
    const rendering = discover.show(chart);
    await this.switchStageLayer(this.wallHost);
    await rendering;
  }

  /** 发现页里点播客：把节目名填进搜索框，展开成搜索墙。 */
  private async runDiscoverSearch(query: string): Promise<void> {
    const keyword = query.trim();
    if (!keyword) return;
    this.searchInput.value = keyword;
    await this.commitSearch();
  }

  /**
   * 拉首页数据。
   * `options.animate === false`：静默刷新（页面已经亮着、内容也还在），拿到新数据只换内容不重放动画。
   */
  /**
   * 拉首页数据。
   * `options.animate === false`：静默刷新（页面已经亮着、内容也还在），拿到新数据只换内容不重放动画。
   */
  private loadHomeData(options: { animate?: boolean } = {}): Promise<void> {
    const loggedIn = getAccounts().some((item) => item.loggedIn);
    // 同一账号组合的一轮还在飞：直接等它，不重复发请求（登录后多条路径会同时要求刷新首页）；
    // 平台组合变了（又登录了一个平台）就不算同一轮：另起一轮，旧结果按代次作废。
    const key = `${loggedIn ? 1 : 0}:${this.loggedInKey()}`;
    if (this.homeLoadTask && this.homeLoadTaskKey === key) return this.homeLoadTask;
    const token = ++this.homeLoadToken;
    const task = this.fetchHomeData(options, loggedIn, token).finally(() => {
      if (this.homeLoadTask === task) {
        this.homeLoadTask = null;
        this.homeLoadTaskKey = null;
      }
    });
    this.homeLoadTask = task;
    this.homeLoadTaskKey = key;
    return task;
  }

  /** 真正取数的一轮：落地前先核对代次，被更新的一轮取代的旧结果直接丢弃。 */
  private async fetchHomeData(
    _options: { animate?: boolean },
    loggedIn: boolean,
    token: number,
  ): Promise<void> {
    const preferred = this.preferredSource();
    const collections: HomeCollection[] = [];
    const playlists: LibraryPlaylist[] = [];
    const neteasePlaylists: LibraryPlaylist[] = [];
    const recommendPlaylists: LibraryPlaylist[] = [];
    let recent: OnlineTrack[] = [];
    let daily: OnlineTrack[] = [];
    let dailyLabel = preferred ? SOURCE_LABEL[preferred] : '';
    let radar: OnlineTrack[] = [];
    let radarAvailable = false;
    const specials: HomeSpecial[] = [];

    // 首页各个区块彼此不依赖：全部并行拉取、各自兜错，最后仍按原来的顺序拼装，
    // 数据和界面完全不变，只是不再一个接一个排队等网络。
    const loadCollections = async (): Promise<void> => {
      if (!loggedIn) return;
      try {
        const overview = await fetchLibraryOverview();
        const states = new Map(overview.sources.map((state) => [state.source, state] as const));
        const likedSources = getAccounts()
          .filter((account) => account.loggedIn && sourceSupportsLikedWrite(account.source))
          .map((account) => account.source as OnlineSource);
        const loaded = await Promise.all(
          likedSources.map(async (source) => {
            const state = states.get(source);
            if (!state?.loggedIn || state.error) return null;
            const liked = state.liked;
            const meta = sourceMeta(source);
            const base: HomeCollection = {
              source,
              label: `${SOURCE_LABEL[source] ?? meta.label}收藏`,
              kicker: '我喜欢的音乐',
              loggedIn: true,
              count: liked?.count ?? 0,
              tracks: [],
            };
            if (liked) {
              try {
                const detail = await fetchPlaylist(source, liked.id, 0, 5, 'liked');
                base.tracks = detail.tracks.slice(0, 5);
              } catch (err) {
                console.warn('[app] home collection tracks failed', source, err);
              }
            }
            return base;
          }),
        );
        for (const item of loaded) if (item) collections.push(item);
      } catch (err) {
        console.warn('[app] home overview failed', err);
      }
    };

    const loadHotMixed = async (): Promise<void> => {
      const toCards = (hot: LibraryPlaylist[]): LibraryPlaylist[] =>
        hot.map((item) => ({
          source: item.source,
          id: item.id,
          title: item.title,
          cover: item.cover,
          count: item.count,
          creator: item.creator,
        }));
      const [qqHot, kugouHot] = await Promise.all([
        fetchHotPlaylists('qq', 8).catch((err): LibraryPlaylist[] | null => {
          console.warn('[app] hot playlists failed', err);
          return null;
        }),
        fetchHotPlaylists('kugou', 8).catch((err): LibraryPlaylist[] | null => {
          console.warn('[app] kugou hot playlists failed', err);
          return null;
        }),
      ]);
      const hotSections: LibraryPlaylist[][] = [];
      if (qqHot) hotSections.push(toCards(qqHot));
      if (kugouHot) hotSections.push(toCards(kugouHot));
      const hotLongest = Math.max(0, ...hotSections.map((items) => items.length));
      for (let index = 0; index < hotLongest; index += 1) {
        for (const items of hotSections) {
          const item = items[index];
          if (item) playlists.push(item);
        }
      }
    };

    const loadHotNetease = async (): Promise<void> => {
      try {
        const hotNetease = await fetchHotPlaylists('netease', 14);
        neteasePlaylists.push(
          ...hotNetease.map((item) => ({
            source: item.source,
            id: item.id,
            title: item.title,
            cover: item.cover,
            count: item.count,
            creator: item.creator,
          })),
        );
      } catch (err) {
        console.warn('[app] netease hot playlists failed', err);
      }
    };

    const loadRecommend = async (): Promise<void> => {
      // 每日推荐歌单：三个来源各取一页，按顺序交错合并（汽水未登录时返回空，不影响另外两家）。
      try {
        const [neteaseRecommend, qqRecommend, sodaRecommend] = await Promise.all([
          fetchRecommendedPlaylists('netease', 0, 10).catch(() => null),
          fetchRecommendedPlaylists('qq', 0, 10).catch(() => null),
          fetchRecommendedPlaylists('soda', 0, 10).catch(() => null),
        ]);
        const recommendLists = [neteaseRecommend, qqRecommend, sodaRecommend];
        const max = Math.max(...recommendLists.map((list) => list?.playlists.length ?? 0));
        for (let index = 0; index < max; index += 1) {
          for (const list of recommendLists) {
            const item = list?.playlists[index];
            if (!item) continue;
            recommendPlaylists.push({
              source: item.source as OnlineSource,
              id: item.id,
              title: item.title,
              cover: item.cover,
              count: item.count,
              creator: item.creator,
            });
          }
        }
      } catch (err) {
        console.warn('[app] recommend playlists failed', err);
      }
    };

    const loadRecent = async (): Promise<void> => {
      try {
        recent = (await fetchRecentMerged(160)).slice(0, 160);
      } catch (err) {
        console.warn('[app] home recent failed', err);
      }
      if (recent.length === 0 && preferred) {
        try {
          recent = (await fetchFeed(preferred, 'recent', 14)).tracks;
        } catch (err) {
          console.warn('[app] home recent fallback failed', err);
        }
      }
    };

    const loadDaily = async (): Promise<void> => {
      try {
        const merged = await this.fetchDailyMerged(60);
        if (merged.tracks.length > 0) {
          daily = merged.tracks;
          dailyLabel = merged.label;
        }
      } catch (err) {
        console.warn('[app] home daily failed', err);
      }
    };

    const loadRadar = async (): Promise<void> => {
      try {
        radarAvailable =
          getAccounts().some((item) => item.loggedIn && item.source === 'netease') &&
          (sourceMeta('netease')?.feedKinds ?? []).includes('radar');
      } catch {
        radarAvailable = false;
      }
      if (radarAvailable) {
        try {
          radar = (await fetchFeed('netease', 'radar', 120)).tracks;
        } catch (err) {
          console.warn('[app] private radar failed', err);
        }
      }
    };

    const loadSpecials = async (): Promise<void> => {
      // 推荐行：网易云（私人漫游 / 相似歌曲）+ QQ 音乐（猜你喜欢 / 百万收藏 / 新歌推荐）。
      // 哪个平台登录了就取哪个，任何一块失败都不影响其它块。
      const accounts = getAccounts();
      const wanted: Array<{ kind: HomeSpecialKind; label: string; kicker: string; note: string }> = [
        { kind: 'roam', label: '私人漫游', kicker: '网易云音乐 · 私人漫游', note: '按你的口味随便逛逛' },
        { kind: 'similar', label: '相似歌曲', kicker: '网易云音乐 · 相似歌曲', note: '从你最近听的那首出发' },
        { kind: 'netNew', label: '云村新歌榜', kicker: '网易云音乐 · 云村新歌', note: '发现更多新鲜音乐' },
        { kind: 'guess', label: '猜你喜欢', kicker: 'QQ 音乐 · 私人 FM', note: '按你的口味每次换一批' },
        { kind: 'million', label: '百万收藏', kicker: 'QQ 音乐 · 官方歌单', note: '大家都在收藏的热门单曲' },
        { kind: 'newsong', label: '新歌推荐', kicker: 'QQ 音乐 · 官方歌单', note: '每天更新的新歌' },
      ];
      const available = wanted.filter(
        (entry) => accounts.some((item) => item.loggedIn && item.source === SPECIAL_SOURCE[entry.kind]),
      );
      if (available.length === 0) return;
      const loaded = await Promise.all(
        available.map(async (entry) => {
          try {
            const feed = entry.kind === 'netNew'
              ? await fetchPlaylist('netease', '3779629', 0, SPECIAL_LIMIT.netNew)
              : await fetchFeed(SPECIAL_SOURCE[entry.kind], entry.kind, SPECIAL_LIMIT[entry.kind]);
            if (feed.tracks.length === 0) return null;
            const home: HomeSpecial = {
              kind: entry.kind,
              source: SPECIAL_SOURCE[entry.kind],
              label: entry.label,
              kicker: entry.kicker,
              meta: `${entry.note} · 共 ${feed.tracks.length} 首`,
              tracks: feed.tracks,
            };
            return home;
          } catch (err) {
            console.warn('[app] special failed', entry.kind, err);
            return null;
          }
        }),
      );
      for (const item of loaded) if (item) specials.push(item);
    };

    await Promise.all([
      loadCollections(),
      loadHotMixed(),
      loadHotNetease(),
      loadRecommend(),
      loadRecent(),
      loadDaily(),
      loadRadar(),
      loadSpecials(),
    ]);

    // 加载期间账号态又变了 / 有更新的一轮在跑：这轮结果已经过时，不落地。
    if (token !== this.homeLoadToken) return;

    const local = localLibrary();
    const now = new Date();
    const dailyDate = `${now.getMonth() + 1} 月 ${now.getDate()} 日 · 每天 6:00 更新`;
    const data: HomeData = {
      loggedIn,
      collections,
      localCount: local?.entries.length ?? 0,
      dailySource: dailyLabel,
      dailyDate,
      dailyLoading: false,
      daily,
      radarAvailable,
      radarLoading: false,
      radar,
      recent,
      playlists: playlists.slice(0, 21),
      neteasePlaylists: neteasePlaylists.slice(0, 14),
      recommendPlaylists: recommendPlaylists.slice(0, 14),
      specials,
    };
    this.homeData = data;
    // 原版首页重建后，把用户为各卡片选择过的插件主题重新挂回对应占位。
    this.classicHome?.update(data);
    this.homeEditor?.sync();
    // 空壳（一块歌单、一条最近播放都没有）多半是网络没就绪时取的：
    // 不当成有效缓存，下次回首页还会再试一次。
    const hollow =
      data.collections.length === 0 &&
      data.recent.length === 0 &&
      data.playlists.length === 0 &&
      data.neteasePlaylists.length === 0 &&
      data.recommendPlaylists.length === 0 &&
      data.daily.length === 0;
    this.homeDataAt = hollow ? 0 : Date.now();
    // 内容没变就不重建：重建会重挂封面、重置时间线，看起来跟「页面自己刷新了一次」一样。
    const signature = homeSignatureOf(data);
    if (signature !== this.homeSignature) {
      this.homeSignature = signature;
      window.dispatchEvent(new Event('zilux:home-tiles-refresh'));
    }
    // 已登录的首页数据落定：撤下门卫的「正在加载…」，首页内容登场。
    this.homeAccountReady = loggedIn && this.loggedInNow();
    this.refreshAccountGate();
  }

  /** 首页「最近播放」即时更新：刚播的歌放到最前（回到首页时再以宿主记录为准）。 */
  private noteRecentPlay(track: OnlineTrack): void {
    const data = this.homeData;
    if (!data) return;
    const key = `${track.source}:${track.id}`;
    const recent = [track, ...data.recent.filter((item) => `${item.source}:${item.id}` !== key)].slice(0, 160);
    const next: HomeData = { ...data, recent };
    this.homeData = next;
    // 不在这里整页重建首页：HomeView.update() 会重建所有卡片并重新拉封面，
    // 切歌时看起来像「推荐/雷达/收藏都在刷新」。最近播放回到首页时再以宿主记录为准。
  }

  /** 播放「我喜欢的音乐」整列（经典首页收藏卡片的播放按钮）。 */
  async playLikedAll(preferred?: OnlineSource): Promise<void> {
    const modes = preferred
      ? sourceSupportsLikedWrite(preferred)
        ? [preferred]
        : []
      : this.likedMode === 'all'
        ? this.likedMixSources()
        : [this.likedMode];
    let tracks: OnlineTrack[] = [];
    for (const source of modes) {
      const list = await this.fetchLikedTracks(source);
      if (list && list.length > 0) tracks = tracks.concat(list.filter((track) => track.playable));
    }
    if (tracks.length === 0) tracks = this.homeData?.collections.flatMap((item) => item.tracks).filter((track) => track.playable).slice(0, 30) ?? [];
    if (tracks.length === 0) {
      toast('收藏列表还没有歌曲', 'error');
      return;
    }
    playQueue(tracks, 0);
  }

  /**
   * 网易云「心动模式」：以「我喜欢的音乐」+ 当前歌曲为种子，请求宿主原生 eapi 的智能续播队列。
   * 首次回 30 首左右；开启后由 heartRadio 记录歌单/种子，队列快播完时自动再取一批
   * （不打断播放、按曲目去重、空批次 60 秒冷却）。再次点击即退出心动模式。
   */
  async playHeartbeat(source: OnlineSource = 'netease'): Promise<void> {
    if (source !== 'netease') {
      toast('心动模式目前只支持网易云音乐', 'error');
      return;
    }
    if (heartRadioActive()) {
      stopHeartRadio();
      toast('心动模式已关闭，当前队列继续播放', 'info');
      return;
    }
    try {
      const overview = await fetchLibraryOverview();
      const netease = overview.sources.find((item) => item.source === 'netease');
      const likedId = netease?.liked?.id ?? '';
      if (!netease?.loggedIn || likedId.length === 0) {
        toast('心动模式需要先登录网易云账号并同步收藏', 'error');
        return;
      }

      const likes = await this.fetchLikedTracks('netease');
      const current = playerState().track;
      const seed = current && current.source === 'netease' && current.id
        ? current.id
        : likes?.[0]?.id ?? '';
      if (!seed) {
        toast('收藏列表还没有歌曲，心动模式暂时用不了', 'error');
        return;
      }

      toast('正在生成心动模式…');
      const response = await api<{ tracks: OnlineTrack[] }>(
        '/api/netease/intelligence',
        { playlist: likedId, songId: seed, count: '30' },
        20000,
        'GET',
      );
      const tracks = (response.tracks ?? []).filter((track) => track.id.length > 0);
      if (tracks.length === 0) {
        toast('心动模式暂时没有返回歌曲，稍后再试', 'error');
        return;
      }

      playQueue(tracks, 0);
      // 必须在 playQueue 之后注册：换队列会先清掉旧的续接器。
      startHeartRadio(likedId, seed);
      toast(`心动模式已开始 · ${tracks.length} 首（快播完时自动续排）`, 'info');
    } catch (error) {
      toast(`心动模式加载失败：${error instanceof Error ? error.message : '请确认网易云已登录'}`, 'error');
    }
  }

  /** 把多个平台的今日推荐按轮次交错合并（同一平台不会连续刷屏）。 */
  private interleaveDaily(lists: OnlineTrack[][]): OnlineTrack[] {
    const merged: OnlineTrack[] = [];
    const seen = new Set<string>();
    const longest = Math.max(0, ...lists.map((list) => list.length));
    for (let index = 0; index < longest; index += 1) {
      for (const list of lists) {
        const item = list[index];
        if (!item) continue;
        const key = `${item.source}:${item.id}`;
        if (seen.has(key)) continue;
        seen.add(key);
        merged.push(item);
      }
    }
    return merged;
  }

  /** 取所有已登录平台的今日推荐并合并；返回轨道 + 展示用的平台名。 */
  private async fetchDailyMerged(limitPerSource: number): Promise<{ tracks: OnlineTrack[]; label: string; sources: string[] }> {
    const sources = this.dailyMixSources();
    if (sources.length === 0) return { tracks: [], label: '', sources: [] };
    const lists = await Promise.all(
      sources.map(async (source) => {
        try {
          return (await fetchFeed(source, 'daily', limitPerSource)).tracks;
        } catch (err) {
          console.warn('[app] daily source failed', source, err);
          return [] as OnlineTrack[];
        }
      }),
    );
    const labels = sources
      .filter((_source, index) => lists[index].length > 0)
      .map((source) => sourceMeta(source)?.label ?? SOURCE_LABEL[source] ?? source);
    return {
      tracks: this.interleaveDaily(lists),
      label: labels.length > 0 ? labels.join(' + ') : '',
      sources: sources.filter((_source, index) => lists[index].length > 0),
    };
  }

  /**
   * FX「今日推荐」网格的数据：先走双平台合并的今日推荐；
   * 没有登录态（或今天没推荐）就回落到单平台 feed，再不行就交空数组给内容视图显示提示。
   *
   * 关键点：页面刚起来时宿主可能还没把 online（baseUrl + token）推过来，
   * 这时候 api() 会抛 not-ready。等一会儿再试，别把空当成「今天没内容」。
   */
  private async loadFxDailyTracks(): Promise<OnlineTrack[]> {
    for (let attempt = 0; attempt < 6; attempt += 1) {
      if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, 900));
      try {
        const merged = await this.fetchDailyMerged(30);
        if (merged.tracks.length > 0) return merged.tracks;
      } catch (err) {
        if ((err as OnlineError).code === 'not-ready') continue;
        console.warn('[app] fx daily merged failed', err);
        break;
      }
      break;
    }
    const source = this.preferredSource() ?? 'netease';
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        const feed = await fetchFeed(source, 'daily', 30);
        return feed.tracks;
      } catch (err) {
        if ((err as OnlineError).code === 'not-ready') {
          await new Promise((resolve) => setTimeout(resolve, 900));
          continue;
        }
        console.warn('[app] fx daily feed failed', source, err);
        return [];
      }
    }
    return [];
  }

  private async showRecentWall(inPlace = false): Promise<void> {
    const token = inPlace ? this.quietWallRefresh() : this.beginWallPage();
    this.wallPager = null;
    this.setRailActive('recent');
    this.wall = { kind: 'recent', title: '最近播放', subtitle: '多平台融合 · 同步中…', tracks: [] };
    this.renderWall();
    this.pageLoading = true;
    this.pageReload = () => void this.showRecentWall();
    try {
      const merged = await fetchRecentMerged(300);
      if (token !== this.pageToken) return;
      if (merged.length > 0) {
        this.wall = {
          kind: 'recent',
          title: '最近播放',
          subtitle: `多平台融合 · ${merged.length} 首`,
          tracks: merged,
        };
        this.pageLoading = false;
        this.pageReload = null;
        this.renderWall();
        return;
      }
      const source = this.preferredSource();
      if (!source) {
        this.pageLoading = false;
        this.pageReload = null;
        toast('登录后才有最近播放');
        this.openLogin();
        return;
      }
      const feed = await fetchFeed(source, 'recent', 100);
      if (token !== this.pageToken) return;
      this.wall = {
        kind: 'recent',
        title: '最近播放',
        subtitle: `${SOURCE_LABEL[source]} · ${feed.tracks.length} 首`,
        tracks: feed.tracks,
      };
      this.pageLoading = false;
      this.pageReload = null;
      this.renderWall();
    } catch (err) {
      if (token !== this.pageToken) return;
      this.pageLoading = false;
      this.pageReload = null;
      console.warn('[app] recent wall failed', err);
      toast('最近播放读取失败', 'error');
    }
  }

  /** 切换今日推荐融合平台后，只刷新首页今日推荐卡，或当前今日推荐墙。 */
  private async refreshDailyMix(): Promise<void> {
    if (this.wall.kind === 'feed' && this.wall.title === '今日推荐') {
      void this.showDailyWall();
      return;
    }

    const data = this.homeData;
    if (!data) return;
    const merged = await this.fetchDailyMerged(60);
    const next: HomeData = {
      ...data,
      daily: merged.tracks,
      dailySource: merged.label,
      dailyLoading: false,
    };
    this.homeData = next;
    this.classicHome?.update(next);
    this.homeEditor?.sync();
    window.dispatchEvent(new Event('zilux:home-tiles-refresh'));
  }

  /** 今日推荐 / 我喜欢「融合」的平台选择浮层。 */
  private openMixPicker(anchor: HTMLElement, kind: MixKind): void {
    this.closeMixPicker();
    const available = (kind === 'daily' ? this.dailyAllSources() : this.likedAllSources()).filter((source) =>
      kind === 'daily'
        ? (sourceMeta(source)?.feedKinds ?? []).includes('daily')
        : sourceSupportsLikedWrite(source),
    );
    if (available.length === 0) {
      toast(kind === 'daily' ? '登录后才可以选择今日推荐的平台' : '登录后才可以选择喜欢的平台');
      return;
    }

    const selected = new Set(resolveMixSources(kind, available));
    const picker = h('div', {
      class: 'mix-picker',
      role: 'dialog',
      'aria-label': kind === 'daily' ? '选择今日推荐使用的平台' : '选择我喜欢的音乐使用的平台',
    });
    const title = kind === 'daily' ? '今日推荐 · 选择平台' : '我喜欢的音乐 · 选择平台';
    const closeBtn = h('button', { class: 'mix-picker-close', type: 'button', title: '关闭' }, icon('close', 15));
    closeBtn.addEventListener('click', () => this.closeMixPicker());
    const head = h(
      'div',
      { class: 'mix-picker-head' },
      h('div', { class: 'mix-picker-title', text: title }),
      closeBtn,
    );
    const list = h('div', { class: 'mix-picker-list' });
    const note = h('div', { class: 'mix-picker-note', text: '勾选参与融合的平台；全部取消时融合列表会为空。' });

    const apply = (): void => {
      saveMixSources(kind, available, [...selected]);
      if (kind === 'daily') void this.refreshDailyMix();
      else if (this.wall.kind === 'liked' && this.likedMode === 'all') void this.showLiked('all');
    };

    const renderRows = (): void => {
      list.textContent = '';
      for (const source of available) {
        const on = selected.has(source);
        const meta = sourceMeta(source);
        const row = h(
          'button',
          {
            class: `mix-picker-row${on ? ' is-on' : ''}`,
            type: 'button',
            role: 'checkbox',
            'aria-checked': on ? 'true' : 'false',
          },
          h('span', { class: 'mix-picker-check', text: on ? '✓' : '' }),
          h('span', { class: `source-dot ${source}`, text: meta.short }),
          h('span', { class: 'mix-picker-name', text: meta.label }),
          h('span', { class: 'mix-picker-state', text: on ? '参与融合' : '已隐藏' }),
        );
        row.addEventListener('click', () => {
          if (selected.has(source)) selected.delete(source);
          else selected.add(source);
          renderRows();
          apply();
        });
        list.append(row);
      }
    };
    renderRows();

    const selectAll = h('button', { class: 'mix-picker-link', type: 'button', text: '全选' });
    selectAll.addEventListener('click', () => {
      available.forEach((source) => selected.add(source));
      renderRows();
      apply();
    });
    const clear = h('button', { class: 'mix-picker-link', type: 'button', text: '清空' });
    clear.addEventListener('click', () => {
      selected.clear();
      renderRows();
      apply();
    });
    const foot = h('div', { class: 'mix-picker-foot' }, selectAll, clear);

    picker.append(head, list, foot, note);
    document.body.append(picker);
    this.mixPicker = picker;
    const rect = anchor.getBoundingClientRect();
    const width = 252;
    const left = Math.min(Math.max(12, rect.right - width), Math.max(12, window.innerWidth - width - 12));
    const top = Math.min(Math.max(12, rect.bottom + 8), Math.max(12, window.innerHeight - 320));
    picker.style.left = `${Math.round(left)}px`;
    picker.style.top = `${Math.round(top)}px`;

    const onPointerDown = (event: PointerEvent): void => {
      if (!(event.target instanceof Node)) return;
      if (picker.contains(event.target) || anchor.contains(event.target)) return;
      this.closeMixPicker();
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') this.closeMixPicker();
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown, true);
    this.mixPickerCleanup = () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }

  private closeMixPicker(): void {
    this.mixPickerCleanup?.();
    this.mixPickerCleanup = null;
    this.mixPicker?.remove();
    this.mixPicker = null;
  }

  private async showDailyWall(qqDaily = false): Promise<void> {
    this.flowPending = false;
    const title = qqDaily ? '每日 30 首' : '今日推荐';

    if (qqDaily) {
      const source: OnlineSource = ((sourceIds() as OnlineSource[]).find((item) => sourceHasDaily30(item)) ??
        this.preferredSource() ??
        'qq') as OnlineSource;
      if (!getAccounts().some((item) => item.loggedIn && item.source === source)) {
        toast(`登录${SOURCE_LABEL[source]}后才能看`);
        this.openLogin(source as AccountSource);
        return;
      }
      const token = this.beginWallPage();
      this.wallPager = null;
      this.feedRailKey = 'daily30';
      this.setRailActive('daily30');
      this.wall = { kind: 'feed', title, subtitle: `${SOURCE_LABEL[source]} · 同步中…`, tracks: [] };
      this.renderWall();
      this.pageLoading = true;
      this.pageReload = () => void this.showDailyWall(true);
      try {
        const feed = await fetchFeed(source, 'daily', 30);
        if (token !== this.pageToken) return;
        this.wall = { kind: 'feed', title, subtitle: `${SOURCE_LABEL[source]} · ${feed.tracks.length} 首`, tracks: feed.tracks };
        this.pageLoading = false;
        this.pageReload = null;
        this.renderWall();
      } catch (err) {
        if (token !== this.pageToken) return;
        this.pageLoading = false;
        this.pageReload = null;
        console.warn('[app] daily failed', err);
        toast('每日推荐读取失败', 'error');
      }
      return;
    }

    // 多平台合并的今日推荐
    const allSources = this.dailyAllSources();
    if (allSources.length === 0) {
      toast('登录后才有今日推荐');
      this.openLogin();
      return;
    }

    // 今日推荐现在是独立整页（大封面 + 卡片网格），不再走海报墙。
    this.beginWallPage();
    this.wallPager = null;
    this.feedRailKey = '';
    this.setRailActive('daily');
    await this.showDailyView();
  }

  /** 推荐行的每一条（网易云私人漫游 / 相似歌曲、QQ 猜你喜欢 / 百万收藏 / 新歌推荐）→ 整页歌单。 */
  private async showSpecialWall(kind: HomeSpecialKind): Promise<void> {
    if (kind === 'netNew') {
      await this.showPlaylist({ source: 'netease', id: '3779629', title: SPECIAL_LABEL.netNew, count: SPECIAL_LIMIT.netNew });
      return;
    }
    // 相似歌曲的基准要跟着「正在播的那首」走，单独一条路。
    if (kind === 'similar') {
      await this.showSimilarWall();
      return;
    }
    this.flowPending = false;
    const label = SPECIAL_LABEL[kind];
    const source = SPECIAL_SOURCE[kind];
    const platform = source === 'netease' ? '网易云音乐' : source === 'qq' ? 'QQ 音乐' : '酷狗音乐';
    if (!getAccounts().some((item) => item.loggedIn && item.source === source)) {
      toast(`登录${platform}后才能看${label}`);
      this.openLogin(source as AccountSource);
      return;
    }
    const token = this.beginWallPage();
    this.wallPager = null;
    this.feedRailKey = '';
    this.setRailActive(null);
    this.wall = { kind: 'feed', title: label, subtitle: `${platform} · 同步中…`, tracks: [], feedSource: source, feedKind: kind };
    this.renderWall();
    this.pageLoading = true;
    this.pageReload = () => void this.showSpecialWall(kind);
    try {
      const feed = await fetchFeed(source, kind, SPECIAL_LIMIT[kind]);
      if (token !== this.pageToken) return;
      this.wall = {
        kind: 'feed',
        title: label,
        subtitle: feed.tracks.length > 0 ? `${platform} · ${feed.tracks.length} 首` : `${platform} · 暂时没有内容`,
        tracks: feed.tracks,
        feedSource: source,
        feedKind: kind,
      };
      this.pageLoading = false;
      this.pageReload = null;
      this.renderWall();
    } catch (err) {
      if (token !== this.pageToken) return;
      this.pageLoading = false;
      this.pageReload = null;
      console.warn('[app] special wall failed', kind, err);
      toast(`${label}读取失败`, 'error');
    }
  }

  /**
   * 相似歌曲：以某一首为基准找相似。
   * 不传 seedId 时用「正在播的那首」（网易云的）或本机最近播放里最新的一首网易云歌，
   * 和宿主侧的兜底口径一致 —— 顶栏的「换一首基准」就是走这条。
   */
  private async showSimilarWall(seedId?: string, seedTitle?: string): Promise<void> {
    this.flowPending = false;
    if (!getAccounts().some((item) => item.loggedIn && item.source === 'netease')) {
      toast('登录网易云后才能看相似歌曲');
      this.openLogin('netease' as AccountSource);
      return;
    }
    const token = this.beginWallPage();
    this.wallPager = null;
    this.feedRailKey = '';
    this.setRailActive(null);
    let seed = seedId ?? '';
    let seedName = seedTitle ?? '';
    if (seed.length === 0) {
      const playing = playerState().track;
      if (playing && playing.source === 'netease') {
        seed = playing.id;
        seedName = playing.title;
      }
    }
    const base = seedName ? `网易云音乐 · 以「${seedName}」为基准` : '网易云音乐 · 从你最近听的歌出发';
    this.wall = {
      kind: 'feed',
      title: '相似歌曲',
      subtitle: `${base} · 同步中…`,
      tracks: [],
      feedSource: 'netease',
      feedKind: 'similar',
      feedSeedTitle: seedName,
      feedSeedId: seed,
    };
    this.renderWall();
    this.pageLoading = true;
    this.pageReload = () => void this.showSimilarWall(seed, seedName);
    try {
      const feed = await fetchFeed('netease', 'similar', SPECIAL_LIMIT.similar, seed || undefined);
      if (token !== this.pageToken) return;
      this.wall = {
        kind: 'feed',
        title: '相似歌曲',
        subtitle: feed.tracks.length > 0 ? `${base} · ${feed.tracks.length} 首` : `${base} · 暂时没有内容`,
        tracks: feed.tracks,
        feedSource: 'netease',
        feedKind: 'similar',
        feedSeedTitle: seedName,
        feedSeedId: seed,
      };
      this.pageLoading = false;
      this.pageReload = null;
      this.renderWall();
    } catch (err) {
      if (token !== this.pageToken) return;
      this.pageLoading = false;
      this.pageReload = null;
      console.warn('[app] similar wall failed', err);
      toast('相似歌曲读取失败', 'error');
    }
  }

  /** 顶栏「换一首基准」：优先当前正在播的网易云歌，否则随机换一首最近听过的。 */
  private async rerollSimilarSeed(): Promise<void> {
    const current = this.wall.feedSeedId ?? '';
    const playing = playerState().track;
    // 正在播的歌只要不是**当前这个基准**，就直接拿它换（这是最符合直觉的「以我在听的为中心」）。
    if (playing && playing.source === 'netease' && playing.id !== current) {
      await this.showSimilarWall(playing.id, playing.title);
      return;
    }
    // 否则（没在播 / 在播的就是当前基准）从最近听过的里面随机挑一首**不是当前基准**的。
    try {
      const recent = (await fetchRecentMerged(60)).filter((track) => track.source === 'netease' && track.id !== current);
      const pick = recent[Math.floor(Math.random() * Math.max(1, recent.length))];
      if (pick) {
        await this.showSimilarWall(pick.id, pick.title);
        return;
      }
      if (playing && playing.source === 'netease') {
        // 实在只有这一首：重开一次，至少给出「换过了」的反馈。
        await this.showSimilarWall(playing.id, playing.title);
        toast('最近听过的网易云歌只有这一首，先多听几首再换');
        return;
      }
      toast('先随便播一首网易云的歌，再来换基准');
    } catch (err) {
      console.warn('[app] reroll similar seed failed', err);
      toast('暂时找不到别的基准歌', 'error');
    }
  }

  /**
   * 私人漫游的续接器本体：播到队列最后一首时再拉一批（12 首）接着播。
   * 任何显式 playQueue / replaceQueue 都会把续接器清掉，所以每次开播都要重新挂。
   */
  private armRoamRefill(): void {
    setQueueRefill(async () => (await fetchFeed('netease', 'roam', 12)).tracks);
  }

  /**
   * 推荐流（私人漫游）的续接器：只有当前这一面墙是 roam 时才挂。
   */
  private armStreamRefill(): void {
    if (this.wall.kind !== 'feed' || this.wall.feedKind !== 'roam' || this.wall.feedSource !== 'netease') return;
    this.armRoamRefill();
  }

  /**
   * 私人漫游墙的「无限流」：滚到接近底部就再拉一批，追加到现有海报后面。
   * 追加的这批同样逐张入场（`appendPosters` 走的是统一引擎），不重铺整页。
   */
  private async growRoamWall(): Promise<void> {
    if (this.wall.kind !== 'feed' || this.wall.feedKind !== 'roam') return;
    if (this.wallStreamLoading) return;
    this.wallStreamLoading = true;
    const wall = this.wall;
    try {
      const feed = await fetchFeed('netease', 'roam', 12);
      if (wall !== this.wall) return;
      const known = new Set(this.wall.tracks.map((track) => `${track.source}:${track.id}`));
      const fresh = feed.tracks.filter((track) => {
        const key = `${track.source}:${track.id}`;
        if (known.has(key)) return false;
        known.add(key);
        return true;
      });
      if (fresh.length === 0) return;
      const start = this.wall.tracks.length;
      this.wall.tracks.push(...fresh);
      const grid = this.wallHost.querySelector('.wall-grid');
      if (grid) this.appendPosters(grid as HTMLElement, fresh, start, this.wall.tracks, 0);
      const list = this.wallHost.querySelector<HTMLElement>('.track-list');
      if (list) this.appendTrackRows(list, this.wall.tracks);
      const sub = this.wallHost.querySelector('.wall-sub');
      if (sub && /\d+\s*首/.test(sub.textContent ?? '')) {
        sub.textContent = (sub.textContent ?? '').replace(/\d+\s*首/, `${this.wall.tracks.length} 首`);
      }
    } catch (err) {
      console.warn('[app] roam grow failed', err);
    } finally {
      this.wallStreamLoading = false;
    }
  }

  /** 滚到底部附近时是否该给漫游墙补一批（离底 900px 内就开始拉）。 */
  private maybeGrowRoamWall(): void {
    if (this.wall.kind !== 'feed' || this.wall.feedKind !== 'roam') return;
    const host = this.wallHost;
    if (host.scrollTop + host.clientHeight < host.scrollHeight - 900) return;
    void this.growRoamWall();
  }

  async showRadarWall(): Promise<void> {
    // 私人雷达也走「大封面 + 卡片网格」那套整页；没登录网易云时先要登录。
    if (!getAccounts().some((item) => item.loggedIn && item.source === 'netease')) {
      toast('登录网易云后才有私人雷达');
      this.openLogin('netease' as AccountSource);
      return;
    }
    this.beginWallPage();
    this.wallPager = null;
    await this.showRadarView();
  }

  /** 「推荐」整页：QQ 音乐、网易云、酷狗的热门歌单与汽水推荐歌单，分区展示。 */
  private async openRecommendPage(): Promise<void> {
    const token = this.beginWallPage();
    this.wallPager = null;
    this.setRailActive('recommend');
    const request = ++this.recommendRequest;
    this.recommendSections = RECOMMEND_SECTION_SPECS.map((spec) => ({ ...spec, items: [], failed: false }));
    this.recommendLoading = true;
    this.wall = { kind: 'recommend', title: '推荐歌单', subtitle: 'QQ、网易云、酷狗、汽水 · 加载中…', tracks: [] };
    // 换层交给 renderWall：它先铺内容再切层，不会出现「旧一屏先亮出来又被抹掉」的双段。
    this.renderWall();
    this.pageLoading = true;
    this.pageReload = () => void this.openRecommendPage();
    const sections = await fetchRecommendSections();
    if (request !== this.recommendRequest || token !== this.pageToken || this.wall.kind !== 'recommend') return;
    this.pageLoading = false;
    this.pageReload = null;
    this.recommendSections = sections;
    this.recommendLoading = false;
    const failedCount = sections.filter((section) => section.failed).length;
    const total = sections.reduce((sum, section) => sum + (section.failed ? 0 : section.items.length), 0);
    const summary = ['QQ、网易云、酷狗、汽水'];
    if (total > 0) summary.push(`${total} 个歌单`);
    else if (failedCount === 0) summary.push('暂时没有可显示的歌单');
    if (failedCount > 0) summary.push(`${failedCount} 个平台读取失败`);
    this.wall = {
      kind: 'recommend',
      title: '推荐歌单',
      subtitle: summary.join(' · '),
      tracks: [],
    };
    this.renderWall(true);
    // 首屏是「加载中」的空壳，真实歌单是 skipEnter 补进来的：这里补一次逐块入场。
    this.wallMotion().play();
  }

  private buildRecommendGrid(): HTMLElement {
    const page = h('div', { class: 'recommend-page' });
    this.recommendSections.forEach((section, index) => {
      page.append(this.buildRecommendSection(section, index));
    });
    return page;
  }

  private buildRecommendState(
    kind: 'error' | 'login' | 'empty',
    text: string,
    action: { label: string; iconName: string; onClick: () => void },
  ): HTMLElement {
    const button = h(
      'button',
      { class: 'pill recommend-state-action', type: 'button' },
      icon(action.iconName, 14),
      h('span', { text: action.label }),
    );
    button.addEventListener('click', action.onClick);
    return h(
      'div',
      { class: `recommend-state is-${kind}`, role: kind === 'error' ? 'status' : undefined },
      h('span', { class: 'recommend-state-copy', text }),
      button,
    );
  }

  private buildRecommendSection(section: RecommendSection, index: number): HTMLElement {
    const loading = this.recommendLoading;
    const countText = loading
      ? '读取中…'
      : section.failed
        ? '读取失败'
        : `${section.items.length} 个歌单`;
    const aside = h(
      'div',
      { class: 'recommend-section-aside' },
      h('span', { class: `recommend-section-count${section.failed ? ' is-error' : ''}`, text: countText }),
    );
    const root = h(
      'section',
      {
        class: 'recommend-section',
        'data-source': section.source,
        'aria-label': `${section.label} · ${section.hint}`,
        style: `--recommend-index:${index}`,
      },
      h(
        'div',
        { class: 'recommend-section-head' },
        h(
          'div',
          { class: 'recommend-section-title' },
          h('span', { class: `source-dot ${section.source}`, 'aria-hidden': 'true', text: sourceMeta(section.source).short }),
          h(
            'div',
            { class: 'recommend-section-copy' },
            h('h2', { class: 'recommend-section-name', text: section.label }),
            h('span', { class: 'recommend-section-hint', text: section.hint }),
          ),
        ),
        aside,
      ),
    );
    if (loading) {
      root.append(
        h(
          'div',
          { class: 'recommend-state is-loading', role: 'status' },
          h('span', { class: 'recommend-spinner', 'aria-hidden': 'true' }),
          h('span', { class: 'recommend-state-copy', text: '正在读取推荐歌单…' }),
        ),
      );
      return root;
    }
    if (section.failed) {
      root.append(
        this.buildRecommendState('error', '暂时没能读取这个平台的歌单，请稍后重试。', {
          label: '重试',
          iconName: 'refresh',
          onClick: () => void this.openRecommendPage(),
        }),
      );
      return root;
    }
    if (section.items.length === 0) {
      const needsKugouLogin =
        section.source === 'kugou' && !getAccounts().some((account) => account.loggedIn && account.source === 'kugou');
      if (needsKugouLogin) {
        root.append(
          this.buildRecommendState('login', '酷狗热门歌单需要登录后查看。', {
            label: '登录酷狗',
            iconName: 'user',
            onClick: () => this.openLogin('kugou' as AccountSource),
          }),
        );
      } else {
        root.append(
          this.buildRecommendState(
            'empty',
            section.source === 'soda' ? '汽水暂时没有返回推荐歌单，请稍后再试。' : '这个平台暂时没有返回歌单，请稍后再试。',
            { label: '重新加载', iconName: 'refresh', onClick: () => void this.openRecommendPage() },
          ),
        );
      }
      return root;
    }
    const grid = h('div', { class: 'recommend-grid' });
    section.items.forEach((item, cardIndex) => {
      const fallbackCover = onlineArtwork(
        { id: item.id, title: item.title, artist: item.creator ?? '', album: '', cover: '' },
        300,
      );
      const cover = item.cover ? coverAtWidth(item.cover, 300) : fallbackCover;
      const img = h('img', { src: cover, loading: 'lazy', alt: '' });
      if (item.cover) img.addEventListener('error', () => { img.src = fallbackCover; }, { once: true });
      const metaParts = [SOURCE_LABEL[item.source] ?? section.label];
      if (item.count > 0) metaParts.push(formatPlays(item.count));
      else if (item.creator) metaParts.push(item.creator);
      const tile = h(
        'button',
        {
          class: `${ui.tile()} recommend-tile${cardIndex >= RECOMMEND_PREVIEW_COUNT ? ' is-extra' : ''}`,
          type: 'button',
          title: item.title,
        },
        h('span', { class: ui.tileCover() }, img),
        h('span', { class: ui.tileName(), text: item.title }),
        h('span', { class: ui.tileMeta(), text: metaParts.join(' · ') }),
      );
      tile.addEventListener('click', () => void this.showPlaylist(item));
      grid.append(tile);
    });
    root.append(grid);
    if (section.items.length > RECOMMEND_PREVIEW_COUNT) {
      const toggle = h(
        'button',
        {
          class: 'recommend-toggle',
          type: 'button',
          'aria-expanded': 'false',
          title: `展开全部 ${section.items.length} 个歌单`,
        },
        h('span', { text: `展开全部 ${section.items.length} 个` }),
        icon('chevronDown', 14),
      );
      toggle.addEventListener('click', () => {
        const expanded = !root.classList.contains('is-expanded');
        root.classList.toggle('is-expanded', expanded);
        toggle.setAttribute('aria-expanded', String(expanded));
        toggle.title = expanded ? '收起' : `展开全部 ${section.items.length} 个歌单`;
        const label = toggle.querySelector('span');
        if (label) label.textContent = expanded ? '收起' : `展开全部 ${section.items.length} 个`;
      });
      aside.append(toggle);
    }
    return root;
  }

  /* ------------------------------------------------------------------ */
  /* 歌曲墙右下角快捷操作                                                */
  /* ------------------------------------------------------------------ */

  private buildWallShortcuts(): void {
    this.wallToTopBtn = h('button', {
      class: 'wall-shortcut',
      type: 'button',
      title: '快速返回顶部',
      'aria-label': '快速返回顶部',
    }) as HTMLButtonElement;
    this.wallToTopBtn.append(icon('chevronUp', 18));
    this.wallToTopBtn.addEventListener('click', () => {
      // 推荐式排版滚动的是 dailyView 里的 .fx-cards，不是 wallHost。
      this.wallScrollHost().scrollTo({ top: 0, behavior: 'smooth' });
      const head = this.wallHost.querySelector<HTMLElement>('.wall-head');
      head?.classList.remove('is-scrolled-away');
      this.wallToTopBtn.classList.add('is-idle');
    });

    this.wallLocateBtn = h('button', {
      class: 'wall-shortcut',
      type: 'button',
      title: '定位到当前播放歌曲',
      'aria-label': '定位到当前播放歌曲',
    }) as HTMLButtonElement;
    this.wallLocateBtn.append(icon('target', 18));
    this.wallLocateBtn.addEventListener('click', () => {
      const current = playerState().track;
      if (!current) {
        toast('先播放一首歌再定位', 'info');
        return;
      }
      const needle = (current.title ?? '').trim();
      const host = this.wallScrollHost();

      // 1) 优先定位卡片本身：推荐式里点击/播放都不再把歌换到左侧大封面，
      //    正在播放的那首歌始终留在原来的卡片位置（真实 key 在 data-key）。
      const wantKey = `${current.source}:${current.id}`;
      const scope: ParentNode = host;
      let nodes = Array.from(
        scope.querySelectorAll<HTMLElement>('.poster[data-track-key],.track-row[data-track-key],.fx-card'),
      ).filter((node) => (node.dataset.trackKey ?? node.dataset.key) === wantKey);
      if (!nodes.length && needle) {
        nodes = Array.from(scope.querySelectorAll<HTMLElement>('.fx-card,.poster,.track-row'))
          .filter((node) => (node.textContent ?? '').includes(needle));
      }
      if (!nodes.length) {
        // 2) 兜底：虚拟化的长列表还没渲染出那张卡时，若当前播放的正是左侧大封面
        //    显示的歌（固定为歌单第一首），就定位到大封面。
        const hero = this.wallHost.querySelector<HTMLElement>('.fx-hero-cover');
        if (hero && needle && (hero.title ?? '').startsWith(needle)) {
          window.clearTimeout(this.wallLocateTimer);
          host.scrollTo({ top: 0, behavior: 'smooth' });
          this.wallToTopBtn.classList.add('is-idle');
          hero.classList.remove('is-located');
          void hero.offsetWidth;
          hero.classList.add('is-located');
          this.wallLocateTimer = window.setTimeout(() => hero.classList.remove('is-located'), 3500);
          toast(`已定位到当前播放：${needle}`, 'info');
          return;
        }
        toast('当前播放歌曲不在这个列表里', 'info');
        return;
      }
      const node = nodes[0];
      window.clearTimeout(this.wallLocateTimer);
      nodes.forEach((item) => item.classList.remove('is-located'));
      // 重新触发 CSS 动画只需要目标节点一次强制布局；原来对每个命中节点都读一次
      // offsetWidth，命中多时会在点击帧里叠出多次同步布局。
      void node.offsetWidth;
      node.classList.add('is-located');
      const hostRect = host.getBoundingClientRect();
      const nodeRect = node.getBoundingClientRect();
      const centered =
        host.scrollTop + nodeRect.top - hostRect.top - (host.clientHeight - nodeRect.height) / 2;
      host.scrollTo({ top: Math.max(0, centered), behavior: 'smooth' });
      this.wallLocateTimer = window.setTimeout(
        () => nodes.forEach((item) => item.classList.remove('is-located')),
        3500,
      );
    });

    this.wallShortcuts = h('div', { class: 'wall-shortcuts', 'aria-hidden': 'true' }, this.wallToTopBtn, this.wallLocateBtn);
    this.root.append(this.wallShortcuts);
  }

  /** 当前播放歌曲在当前墙体 DOM 里的节点；不在这个列表时就返回 null。 */
  private currentWallTrackNode(): HTMLElement | null {
    const current = playerState().track;
    if (!current) return null;
    const key = `${current.source}:${current.id}`;
    const scope = this.stageLayer === this.dailyView ? this.dailyView : this.wallHost;
    // 推荐式的卡片是 data-key（data-track-key 里存的是预览 id），大封面只有 title。
    const nodes = scope.querySelectorAll<HTMLElement>('.poster[data-track-key],.track-row[data-track-key],.fx-card');
    for (const node of Array.from(nodes)) {
      if ((node.dataset.trackKey ?? node.dataset.key) === key) return node;
    }
    const hero = this.wallHost.querySelector<HTMLElement>('.fx-hero-cover');
    const needle = (current.title ?? '').trim();
    if (hero && needle && (hero.title ?? '').startsWith(needle)) return hero;
    return null;
  }

  /**
   * 「推荐式」排版铺在 wallHost 里的 .wall-daily-layout 上，真正滚的是里面的 .fx-cards；
   * 今日推荐整页（dailyView）同理。两种都要认，否则回到顶部/定位会滚错容器。
   */
  private wallScrollHost(): HTMLElement {
    const grid = this.wallHost.querySelector<HTMLElement>('.wall-daily-layout .fx-cards');
    if (grid) return grid;
    if (this.stageLayer === this.dailyView) {
      const dailyGrid = this.dailyView.querySelector<HTMLElement>('.fx-cards');
      if (dailyGrid) return dailyGrid;
    }
    return this.wallHost;
  }

  /** 滚动时只更新「回到顶部」的暗显状态，避免每帧遍历整面歌曲墙。 */
  private refreshWallTopState(): void {
    this.wallToTopBtn?.classList.toggle('is-idle', this.wallScrollHost().scrollTop < 8);
  }

  /** 同步右下角两个按钮的可见/可用状态；滚动、换歌、换墙、开歌词都会调用。 */
  private refreshWallShortcuts(): void {
    if (!this.wallShortcuts) return;
    if (isArtistPageOpen() || this.lyrics) {
      this.wallShortcuts.classList.remove('is-visible');
      this.wallShortcuts.setAttribute('aria-hidden', 'true');
      return;
    }
    const dailyOn = this.stageLayer === this.dailyView && !this.dailyView.classList.contains('is-hidden');
    const hasWall = dailyOn || !this.wallHost.classList.contains('is-hidden');
    const hasTracks = this.wall.tracks.length > 0 && !['recommend', 'moods', 'stats', 'playlists'].includes(this.wall.kind);
    const visible = hasWall && hasTracks;
    this.wallShortcuts.classList.toggle('is-visible', visible);
    this.wallShortcuts.setAttribute('aria-hidden', visible ? 'false' : 'true');
    this.wallToTopBtn.classList.toggle('is-idle', this.wallScrollHost().scrollTop < 8);
    const canLocate = !!this.currentWallTrackNode();
    this.wallLocateBtn.disabled = false;
    this.wallLocateBtn.classList.toggle('is-unavailable', !canLocate);
    this.wallLocateBtn.title = canLocate
      ? '定位到当前播放歌曲'
      : playerState().track
        ? '当前播放歌曲不在这个列表里'
        : '当前没有播放歌曲';
  }

  /* ------------------------------------------------------------------ */
  /* 墙面                                                                */
  /* ------------------------------------------------------------------ */

  /**
   * 墙面换页入口。
   *
   * 同一层里换内容（推荐歌单 → 我的歌单 → 我喜欢的音乐 → 最近播放 …）时，
   * 先把旧的一屏沿各自那条轨迹收回去，收完再铺新的一屏：
   * 不这么做就是「旧内容瞬间消失、新内容各自动画」——中间空一拍，看起来像闪了一下。
   * 从别的页面切过来（墙还藏着）、后台刷新、流式搜索的追加渲染都直接画，不空等。
   * 打断：每次渲染领一个号，只有最新那次允许落地，连着点几个 rail 不会排队播出好几段。
   */
  private renderWall(skipEnter = false, showStage = true, keepScroll = false): void {
    // 本地「歌曲 / 歌手」同层切换：离场开始前已按旧屏保存滚动位置，这里只消费目标屏的位置与
    // 旧滑块起点；其它任何重铺都忘掉这份计划，免得后台刷新/从别页返回误用上一次切换。
    const sameLayer = this.stageLayer === this.wallHost;
    const localPlan = keepScroll && sameLayer ? this.localSwitchPlan : null;
    this.localSwitchPlan = null;
    if (!keepScroll) forgetLocalWallScroll(this.wallHost);
    const restoreTop = keepScroll && sameLayer ? localPlan?.scrollTop ?? 0 : null;
    const segOrigin = localPlan?.mode === this.localMode ? localPlan.segOrigin : null;
    const swapping =
      !skipEnter
      && this.stageLayer === this.wallHost
      && !this.wallHost.classList.contains('is-hidden')
      && this.wallEntrance !== null
      && this.wallEntrance.hasTargets()
      && !prefersReducedMotion();
    if (!swapping) {
      this.paintWall(skipEnter, showStage, undefined, restoreTop, segOrigin);
      return;
    }
    const token = ++this.wallSwapToken;
    void this.wallMotion().leave().then(() => {
      if (token === this.wallSwapToken) this.paintWall(skipEnter, showStage, undefined, restoreTop, segOrigin);
    });
  }

  /** 真正铺内容的那一半：显隐、清场、按 wall.kind 建节点、发逐块入场。 */
  private paintWall(
    skipEnter = false,
    showStage = true,
    animateFrom?: number,
    restoreScrollTop: number | null = null,
    localSegOrigin: LocalSwitchPlan['segOrigin'] = null,
  ): void {
    // 任何一次真正铺内容都作废「还在等旧内容出场」的那一次：
    // 否则「推荐歌单」这类先铺空壳、再等接口的页面会被两次铺场叠在一起——
    // 空壳那一次排在 leave 之后，等接口把内容铺完它才落地，看起来就是「内容全出来后过零点几秒又重新入场」。
    this.wallSwapToken += 1;
    const paintToken = this.wallSwapToken;
    let wallPosterGrid: HTMLElement | null = null;
    // 静默重铺（续页 / 后台刷新）一张都不许入场：整页重播就是这个「过了零点几秒又动一次」的来源。
    // 只有明确传了 animateFrom 的调用方（合并本地收藏）能指定「从第几首开始落地」。
    const revealFrom = animateFrom ?? (skipEnter ? Number.POSITIVE_INFINITY : 0);
    // 后台刷新只能更新列表，不能关闭用户刚打开的歌词或抢走当前页面。
    if (showStage) {
      this.hideDailyView();
      this.closeLyrics();
    }
    // 先把上一屏清掉再切层：切层时宿主里还留着旧 DOM，reveal() 会先在那批旧节点上开一遍入场，
    // 紧接着又被抹掉重开——看起来就是「亮一下、抖一下、再重来」。
    if (!skipEnter) this.wallHost.scrollTop = 0;
    this.wallDaily?.dispose();
    this.wallDaily = null;
    this.sceneBoard?.dispose();
    this.sceneBoard = null;
    this.wallHost.textContent = '';
    if (restoreScrollTop !== null) {
      restoreLocalWallScroll(this.wallHost, restoreScrollTop, {
        token: paintToken,
        currentToken: () => this.wallSwapToken,
        isVisible: () => this.stageLayer === this.wallHost,
        isPending: () => wallPosterGrid !== null && this.pendingPosters.has(wallPosterGrid),
      });
    }
    // 后台刷新（本地曲库/收藏变化）也会走这里；那种情况绝不能把海报墙抢到台上，
    // 否则用户明明在首页，导航栈里却会记下「喜欢墙」，侧键返回就跳回「我喜欢的音乐」。
    if (showStage) void this.switchStageLayer(this.wallHost);
    // 逐块入场放到微任务里：renderWall 有多处提前 return（推荐 / 场景 / 统计 / 我的歌单），
    // 等这一个同步流程把内容全挂完再统一发车，各块才有东西可动。
    // 流式搜索每批 renderWall(true) 不再重放，免得边打字边整页乱翻。
    if (!skipEnter) {
      queueMicrotask(() => {
        const motion = this.wallMotion();
        // 后台刷新（本地库/收藏变化）也会走 renderWall：宿主没露着就不播，进页面时 reveal() 会补上。
        if (motion.isVisible()) motion.play();
      });
    }
    if (this.wall.kind !== 'playlists') {
      this.playlistsScope?.dispose();
      this.playlistsScope = null;
    }
    // 本地收藏跟在线收藏一起铺，一次成型；否则同步完成后为了补这几首会整页重铺，
    // 把刚播到一半的入场全部抹掉（「我喜欢的音乐」看着就是直接出现、没有进退场）。
    if (!skipEnter && this.wall.kind === 'liked') this.mergeLocalLikesIntoTracks();
    const { title, subtitle } = this.wall;
    let tracks = this.wall.tracks;
    if (this.wall.kind === 'local' && this.localMode === 'songs' && this.localQuery.trim().length > 0) {
      const needle = this.localQuery.trim().toLowerCase();
      tracks = tracks.filter((track) => track.title.toLowerCase().includes(needle) || (track.artist ?? '').toLowerCase().includes(needle));
    }
    this.refreshWallShortcuts();
    queueMicrotask(() => this.refreshWallShortcuts());
    const dailyEligible = this.wall.kind === 'liked' || this.wall.kind === 'recent';
    const layoutKey = 'zilux2.dailyLayout.' + this.wall.kind;
    const dailySelected = dailyEligible && localStorage.getItem(layoutKey) === '1';
    const actions: HTMLElement[] = [];
    if (this.wall.kind !== 'search' && tracks.length > 0 && !this.isLocalArtistGrid()) {
      const seg = h('div', { class: 'seg seg-sm layout-modes' });
      const modes: Array<[PosterLayout | 'daily', string]> = [['grid', '网格'], ['list', '横条']];
      if (dailyEligible) modes.push(['daily', '推荐式']);
      let layoutChangePending = false;
      modes.forEach(([id, label]) => {
        const btn = h('button', {
          class: `seg-btn${(dailySelected ? 'daily' : this.wallLayout) === id ? ' is-on' : ''}`,
          text: label,
          title: id === 'daily' ? '今日推荐排版' : id === 'grid' ? '封面网格' : '横条列表（同搜索结果）',
        });
        btn.addEventListener('click', () => {
          const selected = dailyEligible && localStorage.getItem(layoutKey) === '1' ? 'daily' : this.wallLayout;
          if (selected === id) return;
          if (dailyEligible) localStorage.setItem(layoutKey,id === 'daily' ? '1' : '0');
          if (id !== 'daily') {
            this.wallLayout = id;
            writePosterLayout(id);
          }
          if (dailyEligible) {
            // During exit the controls still belong to the old layout. Paint the
            // latest selection once, when the shared wall transition completes.
            if (!layoutChangePending) {
              layoutChangePending = true;
              this.renderWall();
            }
            return;
          }
          // skipEnter：网格不再自己播入场动画，只靠下面的 is-swap 过渡，否则会看起来刷新两次。
          this.renderWall(true);
          // 视图切换的过渡：重新挂动画类，触发淡入/上浮
          this.wallHost.classList.remove('is-swap');
          void this.wallHost.offsetWidth;
          this.wallHost.classList.add('is-swap');
          window.setTimeout(() => this.wallHost.classList.remove('is-swap'), 520);
        });
        seg.append(btn);
      });
      actions.push(seg);
    }
    if (this.wall.kind === 'feed' && this.wall.title === '今日推荐' && this.dailyAllSources().length > 1) {
      const filter = h(
        'button',
        { class: 'pill mix-filter-btn', type: 'button', title: '选择今日推荐融合哪些平台' },
        icon('sliders', 15),
        h('span', { text: '平台' }),
      );
      filter.addEventListener('click', () => this.openMixPicker(filter, 'daily'));
      actions.push(filter);
    }
    if (this.wall.kind === 'liked') {
      const modes: Array<{ id: 'all' | OnlineSource; label: string }> = [{ id: 'all', label: '融合' }];
      for (const account of getAccounts()) {
        if (!account.loggedIn) continue;
        // 只有真正能读写「我喜欢的音乐」的平台参与喜欢墙的平台切换。
        if (!sourceSupportsLikedWrite(account.source)) continue;
        modes.push({ id: account.source as OnlineSource, label: sourceMeta(account.source).short });
      }
      if (modes.length > 1) {
        const seg = h('div', { class: 'seg seg-sm liked-modes' });
        modes.forEach((mode) => {
          const btn = h('button', {
            class: `seg-btn${this.likedMode === mode.id ? ' is-on' : ''}`,
            text: mode.label,
            title: mode.id === 'all' ? '多平台融合显示' : `${sourceMeta(mode.id).label} 的喜欢`,
          });
          btn.addEventListener('click', () => {
            if (this.likedMode === mode.id) return;
            void this.showLiked(mode.id);
          });
          seg.append(btn);
        });
        actions.push(seg);
      }
      if (this.likedMode === 'all' && modes.length > 2) {
        const filter = h(
          'button',
          { class: 'pill mix-filter-btn', type: 'button', title: '选择融合哪些平台的喜欢' },
          icon('sliders', 15),
          h('span', { text: '平台' }),
        );
        filter.addEventListener('click', () => this.openMixPicker(filter, 'liked'));
        actions.push(filter);
      }
    }
    if (this.wall.kind === 'local') {
      if (this.localArtistFilter !== null) {
        const back = h('button', { class: 'pill', title: '返回本地曲库' }, icon('prev', 15), h('span', { text: '返回' }));
        back.addEventListener('click', () => {
          this.localArtistFilter = null;
          this.showLocal();
        });
        actions.push(back);
      } else {
        const modes = h('div', { class: 'seg seg-sm local-modes' });
        const paintedMode = this.localMode;
        ([['songs', '歌曲'], ['artists', '歌手']] as Array<['songs' | 'artists', string]>).forEach(([id, label]) => {
          const btn = h('button', {
            class: `seg-btn${this.localMode === id ? ' is-on' : ''}`,
            text: label,
            title: id === 'songs' ? '按歌曲浏览本地曲库' : '按歌手浏览本地曲库',
          });
          btn.addEventListener('click', () => {
            if (this.localMode === id) return;
            if (paintedMode === id) {
              // 离场还在演、新屏尚未铺出时点回当前仍可见的模式：撤回换场，不重播、不动滚动。
              this.wallSwapToken += 1;
              this.localMode = id;
              this.localSwitchPlan = null;
              this.wallMotion().finishNow();
              return;
            }
            // 老一屏还留在台上等离场，滚动位置必须记在「当前可见」的模式名下。
            rememberLocalWallScroll(this.wallHost, paintedMode, this.wallHost.scrollTop);
            const keepScroll = shouldKeepLocalScroll(paintedMode, id);
            const segOrigin = captureLocalThumbOrigin(modes);
            this.localMode = id;
            this.localSwitchPlan = {
              mode: id,
              scrollTop: readLocalWallScroll(this.wallHost, id),
              segOrigin,
            };
            this.renderWall(false, true, keepScroll);
          });
          modes.append(btn);
        });
        if (localSegOrigin) encodeLocalThumbOrigin(modes, localSegOrigin);
        actions.push(modes);
      }
      const folder = h('button', { class: 'pill', title: '在资源管理器中打开当前本地歌曲文件夹' }, icon('folder', 16), h('span', { text: '打开文件夹' }));
      folder.addEventListener('click', () => openLocalFolder());
      actions.push(folder);
      const refresh = h('button', { class: 'pill', title: '重新扫描本地/下载目录' }, icon('refresh', 16), h('span', { text: '刷新' }));
      refresh.addEventListener('click', () => {
        host.rescanLocalMusic();
        toast('正在重新扫描本地曲库…');
      });
      actions.push(refresh);
      const foldersBtn = h('button', { class: 'pill', title: '管理本地曲库的多个文件夹' }, icon('list', 16), h('span', { text: '文件夹' }));
      foldersBtn.addEventListener('click', () => this.openLocalFolderSheet());
      actions.push(foldersBtn);
    }
    if (this.wall.kind === 'playlist' && this.wall.playlistId) {
      const addBtn = h('button', { class: 'pill', title: '从本地曲库挑选歌曲加入这个歌单' }, icon('plus', 16), h('span', { text: '添加歌曲' }));
      addBtn.addEventListener('click', () => this.openPlaylistAddSheet(this.wall.playlistId as string));
      actions.push(addBtn);
    }
    if (this.wall.kind === 'playlist' && this.wall.playlistKey) {
      const key = this.wall.playlistKey;
      const saved = playlistOverrideOf(key) !== null;
      const memoryBtn = h(
        'button',
        { class: 'pill', title: saved ? '这个歌单已记住一套过渡设置；点开可更新或清除' : '把这个歌单的过渡设置记下来，播到这些歌时自动套用' },
        icon('clock', 16),
        h('span', { text: saved ? '过渡已记忆' : '记住过渡' }),
      );
      memoryBtn.addEventListener('click', (event) => {
        const items: TrackMenuItem[] = [
          {
            label: saved ? '更新这个歌单的过渡记忆' : '记住这个歌单的过渡',
            hint: '使用当前设置',
            run: () => {
              setPlaylistOverride(key, captureCrossfadeOverride(), this.wall.tracks.map(overrideKeyOfTrack));
              toast(`已记住这个歌单的过渡：${crossfadeSummary(readCrossfadeSettings())}`);
              this.renderWall(true);
            },
          },
          {
            label: '清除这个歌单的过渡记忆',
            disabled: !saved,
            run: () => {
              setPlaylistOverride(key, null);
              toast('已清除这个歌单的过渡记忆');
              this.renderWall(true);
            },
          },
        ];
        openTrackMenu({ x: event.clientX, y: event.clientY, items });
      });
      actions.push(memoryBtn);
    }
    if (tracks.length > 0 && this.wall.kind !== 'playlist') {
      const saveBtn = h(
        'button',
        { class: 'pill', title: '把当前列表里的歌曲存成一个本地歌单' },
        icon('plus', 16),
        h('span', { text: '存为歌单' }),
      );
      saveBtn.addEventListener('click', () => this.saveWallAsPlaylist());
      actions.push(saveBtn);
    }
    // 相似歌曲：顶栏给一个换基准的入口（优先正在播的那首，否则换一首最近听过的）。
    if (this.wall.kind === 'feed' && this.wall.feedKind === 'similar') {
      const seedBtn = h(
        'button',
        { class: 'pill', title: '换一首歌做基准，重新找相似的' },
        icon('refresh', 16),
        h('span', { text: '换一首基准' }),
      );
      seedBtn.addEventListener('click', () => void this.rerollSimilarSeed());
      actions.push(seedBtn);
    }
    if (tracks.length > 0) {
      const btn = h('button', { class: 'pill', title: '播放全部' }, icon('play', 16), h('span', { text: '播放全部' }));
      btn.addEventListener('click', () => {
        playQueue(tracks, 0, true);
        // 私人漫游：播完这一批自动续下一批，不绕回第一首。
        this.armStreamRefill();
      });
      actions.push(btn);
    }
    const head = h(
      'div',
      { class: 'wall-head' },
      h(
        'div',
        {},
        h('h1', { class: 'wall-title', text: title, style: tracks.length === 0 && /(?:同步中|加载中|搜索中)[…。.]*$/.test(subtitle ?? '') ? 'visibility:hidden' : '' }),
        subtitle ? h('div', { class: 'wall-sub', text: subtitle }) : null,
      ),
      actions.length > 0 ? h('div', { class: 'wall-head-actions' }, ...actions) : null,
    );
    this.wallHost.append(head);

    if (this.wall.kind === 'local' && this.localMode === 'songs' && !this.isLocalArtistGrid()) {
      const input = h('input', {
        class: 'wall-search-input',
        type: 'search',
        placeholder: '在本地曲库里搜索歌曲或歌手',
        value: this.localQuery,
      }) as HTMLInputElement;
      let timer = 0;
      input.addEventListener('input', () => {
        window.clearTimeout(timer);
        timer = window.setTimeout(() => {
          this.localQuery = input.value;
          this.renderWall(true);
          const next = this.wallHost.querySelector<HTMLInputElement>('.wall-search-input');
          if (next) {
            next.focus();
            const end = next.value.length;
            next.setSelectionRange(end, end);
          }
        }, 140);
      });
      input.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') {
          this.localQuery = '';
          this.renderWall(true);
        }
      });
      const count = this.localQuery.trim() ? '匹配 ' + tracks.length + ' 首' : '';
      this.wallHost.append(h('div', { class: 'wall-search' }, h('span', { class: 'wall-search-icon' }, icon('search', 15)), input, h('span', { class: 'wall-search-count', text: count })));
    }

    // 「推荐」整页：热门歌单卡片网格。
    if (this.wall.kind === 'recommend') {
      this.wallHost.append(this.buildRecommendGrid());
      return;
    }

    // 「场景」整页：按本机真实听歌历史排序的四列实用歌单板（常听 / 最近常听 / 久未重听 / 最爱的歌手）。
    if (this.wall.kind === 'moods') {
      this.sceneBoard = createSceneBoardView({
        readRows: () => Object.values(readListeningStats().tracks),
        play: (queue, index) => this.playWithPreviewHandoff(queue, index),
        openLibrary: () => this.showLocal(),
        openStats: () => this.openStatsPage(),
        openMenu: (x, y, track, queue, index) => this.openTrackContextMenu(x, y, track, queue, index),
      });
      this.wallHost.append(this.sceneBoard.root);
      return;
    }

    // 「收听统计」整页：不渲染歌曲网格。
    if (this.wall.kind === 'stats') {
      this.wallHost.append(this.buildStatsPage());
      return;
    }

    // 「我的歌单」整页：本地歌单 + 各平台在线歌单。
    if (this.wall.kind === 'playlists') {
      const wrap = h('div', { class: 'playlists-page' });
      const localHost = h('div', { class: 'local-playlist-host' });
      const smartHost = h('div', { class: 'smart-playlist-host' });
      const onlineHost = h('div', { class: 'online-playlist-host' });
      wrap.append(localHost, smartHost, onlineHost);
      this.wallHost.append(wrap);
      this.playlistsScope?.dispose();
      const scope = new Disposers();
      this.playlistsScope = scope;
      scope.add(
        subscribeLocalPlaylists(() => {
          this.renderLocalPlaylists(localHost);
        }),
      );
      this.renderLocalPlaylists(localHost);
      this.renderSmartPlaylists(smartHost);
      scope.add(subscribeSmartPlaylists(() => this.renderSmartPlaylists(smartHost)));
      void this.renderOnlinePlaylists(onlineHost);
      return;
    }

    // 本地曲库「歌手」视图：圆形头像网格，点进去看该歌手的本地歌曲。
    if (this.wall.kind === 'local' && this.isLocalArtistGrid()) {
      this.wallHost.append(this.buildLocalArtistGrid());
      return;
    }
    // 本地艺术家详情页：顶部头像 + 简介式信息，下面照常渲染歌曲。
    if (this.wall.kind === 'local' && this.localArtistFilter !== null) {
      const artist = localArtists().find((item) => item.name === this.localArtistFilter);
      if (artist) this.wallHost.append(this.buildLocalArtistHero(artist));
    }

    // 搜索结果：一行一首（封面/歌名/作者/VIP/平台/收藏），不再用大海报网格。
    if (this.wall.kind === 'search') {
      const pool = this.wall.search?.pool ?? tracks;
      this.wallHost.append(
        tracks.length === 0
          ? h('div', { class: 'search-empty', text: this.wall.search?.pending ? '正在搜索…' : '没有找到相关歌曲' })
          : this.buildSearchList(tracks),
      );
      if (tracks.length > 0 && pool.length > tracks.length) {
        this.wallHost.append(h('div', { class: 'search-end', text: `继续下滑加载更多 · 已显示 ${tracks.length}/${pool.length} 首` }));
      } else if (tracks.length > 0 && pool.length === tracks.length && tracks.length > this.searchPageSize) {
        this.wallHost.append(h('div', { class: 'search-end', text: `已显示全部 ${tracks.length} 首` }));
      }
      if (tracks.length > 0) void this.prefetchSearchLiked(tracks);
      return;
    }

    if (tracks.length === 0) {
      const hint =
        this.wall.kind === 'local'
          ? '选择本地歌曲文件夹后，会在这里生成海报墙'
          : this.wall.kind === 'liked'
            ? '还没有同步到「我喜欢的音乐」\n登录在线平台后会自动填充'
            : '没有结果';
      this.wallHost.append(h('div', { class: 'wall-empty', text: hint }));
      return;
    }

    if (dailySelected) {
      const recent = this.wall.kind === 'recent';
      const host = h('div', {class: 'wall-daily-layout library-lyric-layout'});
      const stage = createFxDailyStage({
        registerTrack: registerPreviewTrack,
        load: async () => tracks.slice(),
        loadMore: () => { if (this.wallDaily === stage) void this.loadMoreWall(); },
        play: (list,index) => this.playWithPreviewHandoff(list,index),
      });
      this.wallDaily = stage;
      stage.setWord(recent ? '最近播放' : '我的喜欢');
      host.append(stage.root);
      this.wallHost.append(host);
      if (skipEnter && this.wallMotion().isVisible()) {
        this.wallMotion().playOn([host]);
      }
      stage.show('daily');
      stage.syncCurrent(playerState().track,!playerState().playing);
      const grid = stage.root.querySelector('.fx-cards');
      grid?.addEventListener('scroll', () => {
        // 滚动发生在 .fx-cards 里，wallHost 不滚 —— 右下角两个按钮的状态得自己刷。
        this.refreshWallTopState();
      },{passive:true});
      return;
    }

    if (this.wallLayout === 'list') {
      this.wallHost.append(this.buildSearchList(tracks));
      if (this.wall.kind !== 'liked') void this.prefetchSearchLiked(tracks);
      return;
    }

    // 不再给网格挂 is-reveal：那是「整块淡入」，会把每张封面自己的入场盖平。
    // 逐张入场统一由 BlockEntrance 发（见 appendPosters），这里只负责把容器铺好。
    const grid = h('div', { class: 'wall-grid' });
    if (this.wall.kind === 'liked') grid.classList.add('is-liked-wall');
    this.wallHost.append(grid);
    wallPosterGrid = grid;
    this.appendPosters(grid, tracks, 0, tracks, revealFrom);
  }

  /** 生成一张封面海报（首次渲染与分页追加共用）。 */
  private posterNode(track: OnlineTrack, index: number, queue: OnlineTrack[], current: OnlineTrack | null): HTMLElement {
    registerPreviewTrack(track);
    // 首屏封面立刻加载，其余交给浏览器懒加载：喜欢墙/本地库动辄几百张封面，
    // 全部 eager 会在滚到底时一次性解码几百张图，主线程直接被拖死。
    const eagerCover = index < 18;
    const coverImg = h('img', {
      src: onlineArtwork(track, 300),
      loading: eagerCover ? 'eager' : 'lazy',
      decoding: 'async',
      draggable: 'false',
    });
    if (!track.cover) observePosterCover(coverImg, track);
    const poster = h(
      'div',
      {
        class: `poster${current && current.source === track.source && current.id === track.id ? ' is-playing' : ''}`,
        title: `${track.title} — ${track.artist}`,
        'data-track-key': `${track.source}:${track.id}`,
      },
      coverImg,
      h('div', { class: 'poster-badge', text: String(index + 1).padStart(2, '0') }),
      this.wall.kind === 'search' || (this.wall.kind === 'liked' && this.likedMode === 'all')
        ? h('div', {
            class: 'poster-src',
            style: `--src-accent:${sourceMeta(track.source).accent}`,
            text: sourceMeta(track.source).short,
          })
        : null,
      h('div', { class: 'poster-foot' }, h('div', { class: 'poster-name', text: track.title }), artistLine('div', 'poster-artist', track)),
    );
    const playBtn = h('button', { class: 'poster-play', title: '播放' }, icon('play', 18));
    playBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      this.playWithPreviewHandoff(queue, index);
    });
    poster.append(playBtn);
    if (this.wall.kind === 'local' || track.source === 'local') {
      const actions = h('div', { class: 'poster-actions' });
      const reveal = h('button', { class: 'poster-action', type: 'button', title: '在文件夹中显示' });
      reveal.append(icon('folder', 15));
      reveal.addEventListener('click', (event) => {
        event.stopPropagation();
        revealLocalTrack(track);
      });
      const more = h('button', { class: 'poster-action', type: 'button', title: '更多操作' });
      more.append(icon('more', 15));
      more.addEventListener('click', (event) => {
        event.stopPropagation();
        this.openLocalTrackActions(track);
      });
      const del = h('button', { class: 'poster-action is-danger', type: 'button', title: '删除到回收站' });
      del.append(icon('trash', 15));
      del.addEventListener('click', (event) => {
        event.stopPropagation();
        this.confirmDeleteLocal([track]);
      });
      actions.append(reveal, more, del);
      poster.append(actions);
    }
    poster.addEventListener('click', () => {
      this.playWithPreviewHandoff(queue, index);
      // 私人漫游墙点任意一首开播：同样要把「播完续下一批」接上。
      this.armStreamRefill();
    });
    poster.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      event.stopPropagation();
      this.openTrackContextMenu(event.clientX, event.clientY, track, queue, index);
    });
    return poster;
  }

  /**
   * 分帧追加海报。`animateFrom` 是「从第几首开始才入场」：
   * 整页换内容时是 0（全部入场）；静默重铺（续页、合并本地收藏、后台刷新）传一个下标，
   * 已经见过的那些一张都不动，只有新并进来的才落地——否则每次重铺都会把整页重播一遍。
   */
  private appendPosters(
    grid: HTMLElement,
    tracks: OnlineTrack[],
    startIndex: number,
    queue: OnlineTrack[],
    animateFrom = 0,
  ): void {
    // 分帧追加：一次 loadMore 会带回来 200 首，整批同步建节点会卡出一个长任务；
    // 按帧切成小批，滚动时分摊到多帧里完成。
    // 同一个网格只保留一个写入任务。新页已经追加到 queue，继续从实际挂载的下标铺到队尾。
    if (!tracks.length) return;
    const pending = this.pendingPosters.get(grid);
    if (pending) {
      pending.animateFrom = Math.min(pending.animateFrom, startIndex + animateFrom);
      return;
    }
    const task = { animateFrom: startIndex + animateFrom };
    this.pendingPosters.set(grid, task);
    let cursor = grid.childElementCount;
    const step = (): void => {
      if (!grid.isConnected) {
        this.pendingPosters.delete(grid);
        return;
      }
      animateFrom = task.animateFrom;
      const current = playerState().track;
      const end = Math.min(queue.length, cursor + 24);
      const fragment = document.createDocumentFragment();
      const fresh: HTMLElement[] = [];
      for (; cursor < end; cursor += 1) {
        const track = queue[cursor]!;
        let node: HTMLElement;
        try {
          node = this.posterNode(track, cursor, queue, current);
        } catch (error) {
          // 封面或来源数据异常时仍保留位置和播放入口，不丢掉同批的其他歌曲。
          console.warn('[wall] poster failed', cursor, error);
          const index = cursor;
          node = h('button', { class: 'poster', type: 'button', text: track?.title || `第 ${index + 1} 首` });
          if (track) node.addEventListener('click', () => this.playWithPreviewHandoff(queue, index));
        }
        // 逐张错帧：这里只写序号，布局切换（.wall.is-swap）那条过渡还靠它。
        node.style.setProperty('--poster-i', String(cursor % 24 + Math.floor(cursor / 24) * 5));
        fragment.append(node);
        if (cursor >= animateFrom) fresh.push(node);
      }
      grid.append(fragment);
      // 逐张入场交给统一引擎：每帧这一批自己挑款、自己随机时间落地，几百张也是一条一条下来。
      // 不能用 enterMotion（WAAPI 元素动画）：它的优先级高于 CSS 动画，会把 .is-block-in 整片盖掉，
      // 表现就是「又变回同款整片上浮」——这正是「我喜欢 / 最近播放」看起来没换效果的原因。
      const motion = this.wallMotion();
      if (fresh.length > 0 && motion.isVisible()) motion.playOn(fresh);
      if (cursor < queue.length) requestAnimationFrame(step);
      else this.pendingPosters.delete(grid);
    };
    step();
  }

  /** 搜索结果只先渲染前 30 条；滚到底继续追加，不重新请求、不重建已铺的行。 */
  private loadMoreSearch(): void {
    if (this.wall.kind !== 'search') return;
    const pool = this.wall.search?.pool;
    const offset = this.wall.tracks.length;
    if (!pool || offset >= pool.length) return;
    const next = pool.slice(offset, offset + this.searchPageSize);
    this.wall.tracks.push(...next);
    const list = this.wallHost.querySelector<HTMLElement>('.track-list');
    const end = this.wallHost.querySelector<HTMLElement>('.search-end');
    if (list) this.appendTrackRows(list, this.wall.tracks);
    const shown = this.wall.tracks.length;
    this.wall.subtitle = shown < pool.length
      ? this.wall.subtitle.replace(/已显示 \d+\/\d+ 首/, `已显示 ${shown}/${pool.length} 首`)
      : this.wall.subtitle.replace(/已显示 \d+\/\d+ 首/, `${pool.length} 首`);
    const sub = this.wallHost.querySelector<HTMLElement>('.wall-sub');
    if (sub) sub.textContent = this.wall.subtitle;
    if (end) {
      end.textContent = shown < pool.length
        ? `继续下滑加载更多 · 已显示 ${shown}/${pool.length} 首`
        : `已显示全部 ${shown} 首`;
    }
    void this.prefetchSearchLiked(next);
  }

  /** 墙面滚动接近底部时自动拉下一页。 */
  private maybeLoadMoreWall(): void {
    if (this.wall.kind === 'search') {
      const host = this.wallHost;
      if (host.scrollTop + host.clientHeight < host.scrollHeight - 700) return;
      this.loadMoreSearch();
      return;
    }
    const pager = this.wallPager;
    if (!pager?.entries.length || this.wallLoadingMore === pager) return;
    const host = this.wallHost;
    if (host.scrollTop + host.clientHeight < host.scrollHeight - 700) return;
    void this.loadMoreWall();
  }

  /** 每个平台用自己的首屏长度续页，合并后的总数还可能包含本地收藏。 */
  private primeLikedPager(sources: OnlineSource[]): void {
    const entries: WallPagerEntry[] = [];
    for (const source of sources) {
      const page = this.likedCache.get(source);
      if (page?.hasMore) entries.push({ source, id: page.id, special: 'liked', offset: page.tracks.length });
    }
    this.wallPager = entries.length ? { entries, pageSize: 200 } : null;
  }

  private async loadMoreWall(): Promise<void> {
    const pager = this.wallPager;
    if (!pager?.entries.length || this.wallLoadingMore === pager) return;
    const entries = pager.entries.filter((entry) => entry.id.length > 0);
    if (entries.length === 0) return;
    this.wallLoadingMore = pager;
    try {
      const pages = await Promise.all(
        entries.map(async (entry) => {
          try {
            return await fetchPlaylist(entry.source, entry.id, entry.offset, pager.pageSize, entry.special === 'liked' ? 'liked' : undefined);
          } catch (err) {
            console.warn('[app] load more failed', entry.source, err);
            return null;
          }
        }),
      );
      if (this.wallPager !== pager) return;
      const known = new Set(this.wall.tracks.map((item) => `${item.source}:${item.id}`));
      const fresh: OnlineTrack[] = [];
      const push = (track: OnlineTrack | undefined): void => {
        if (!track) return;
        const key = `${track.source}:${track.id}`;
        if (known.has(key)) return;
        known.add(key);
        fresh.push(track);
      };
      if (pages.length === 1) {
        for (const track of pages[0]?.tracks ?? []) push(track);
      } else {
        const longest = Math.max(0, ...pages.map((page) => page?.tracks.length ?? 0));
        for (let index = 0; index < longest; index += 1) {
          for (const page of pages) push(page?.tracks[index]);
        }
      }
      pager.entries = entries.filter((entry, index) => {
        const page = pages[index];
        if (!page) return true; // 失败的平台保留原位置，下次滚动重试。
        entry.offset += page.tracks.length;
        return page.tracks.length > 0 && (page.hasMore || entry.offset < page.count);
      });
      if (fresh.length === 0) return;
      this.wall.tracks.push(...fresh);
      if (this.wallDaily) {
        // 只追加新卡，不重建整面墙：滚动位置、已解码封面和合成层都保住。
        this.wallDaily.appendTracks(fresh);
        const count = this.wallHost.querySelector('.library-track-count');
        if (count) count.textContent = this.wall.tracks.length + ' TRACKS';
      }
      else if (this.wallLayout === 'list') {
        const list = this.wallHost.querySelector<HTMLElement>('.track-list');
        if (list) this.appendTrackRows(list, this.wall.tracks);
        else this.wallHost.append(this.buildSearchList(this.wall.tracks));
        if (this.wall.kind !== 'liked') void this.prefetchSearchLiked(fresh);
      } else {
        const grid = this.wallHost.querySelector('.wall-grid');
        if (grid) this.appendPosters(grid as HTMLElement, fresh, this.wall.tracks.length - fresh.length, this.wall.tracks);
      }
      const sub = this.wallHost.querySelector('.wall-sub');
      if (sub) {
        const text = sub.textContent ?? '';
        const count = this.wall.tracks.length;
        sub.textContent = /\d+\s*首/.test(text) ? text.replace(/\d+\s*首/, `${count} 首`) : `${text} · ${count} 首`;
      }
    } finally {
      if (this.wallLoadingMore === pager) this.wallLoadingMore = null;
    }
  }

  private likedAllSources(): OnlineSource[] {
    return getAccounts()
      .filter((item) => item.loggedIn && sourceSupportsLikedWrite(item.source))
      .map((item) => item.source as OnlineSource);
  }

  private likedMixSources(): OnlineSource[] {
    return resolveMixSources('liked', this.likedAllSources()) as OnlineSource[];
  }

  private dailyAllSources(): OnlineSource[] {
    return getAccounts()
      .filter((item) => item.loggedIn && (sourceMeta(item.source)?.feedKinds ?? []).includes('daily'))
      .map((item) => item.source as OnlineSource);
  }

  private dailyMixSources(): OnlineSource[] {
    return resolveMixSources('daily', this.dailyAllSources()) as OnlineSource[];
  }

  private async showLiked(mode?: 'all' | OnlineSource, inPlace = false): Promise<void> {
    const token = inPlace ? this.quietWallRefresh() : this.beginWallPage();
    this.wallPager = null;
    if (mode) this.likedMode = mode;
    this.setRailActive('liked');
    const label = this.likedMode === 'all' ? '多平台融合' : SOURCE_LABEL[this.likedMode];
    // 没登录任何平台时也把本地收藏显示出来（本地收藏独立存在 localStorage）。
    const anyOnline = getAccounts().some((account) => account.loggedIn);
    const localKeys = likedLocalKeys();
    // 点完立刻把这一页铺上台（空壳或本地收藏都行）。
    // 以前是先 switchStageLayer 再 await 网络：旧歌单墙会原样挂在台上零点几秒，
    // 数据回来才整页换一遍——读起来就是「内容全展示后又重新入场」。
    // 现在旧内容在点击那一刻就退场；等网络回来时这一步已经没有可重播的东西了。
    this.wall = {
      kind: 'liked',
      title: '我喜欢的音乐',
      subtitle: anyOnline
        ? `${label} · 同步中…`
        : localKeys.length > 0
          ? `本地收藏 · ${localKeys.length} 首 · 登录后可同步在线平台`
          : '尚未登录在线平台',
      tracks: anyOnline ? [] : tracksOfKeys(localKeys),
    };
    // 在线同步期间先在后台铺空壳，不把舞台切走：否则首页先退场，墙上却还是空的，
    // 等接口回来内容才突然出现，看起来就是「直接进来」。数据到了再让整页一起进退场。
    // 离线时本地收藏就是最终内容，照常入场。
    this.renderWall(anyOnline, !anyOnline);
    if (!anyOnline) return;
    this.pageLoading = true;
    this.pageReload = () => void this.showLiked(this.likedMode);
    if (this.likedMode === 'all') await this.loadLikedMerged(token);
    else await this.loadLiked(this.likedMode, token);
    if (token !== this.pageToken) return;
    this.pageLoading = false;
    this.pageReload = null;
  }

  /** 把本地收藏并进当前「我喜欢的音乐」墙，只改数据，不重铺 DOM。 */
  private mergeLocalLikesIntoTracks(): void {
    if (this.wall.kind !== 'liked') return;
    const localTracks = tracksOfKeys(likedLocalKeys());
    if (localTracks.length === 0) return;
    const seen = new Set(this.wall.tracks.map((track) => `${track.source}:${track.id}`));
    const added: OnlineTrack[] = [];
    for (const track of localTracks) {
      const key = `${track.source}:${track.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      added.push(track);
    }
    if (added.length === 0) return;
    // 在线数据每次重铺都会重新生成 wall，这个后缀只保留一份。
    const baseSubtitle = this.wall.subtitle.replace(/ · 含本地收藏 \d+ 首$/, '');
    this.wall = {
      ...this.wall,
      subtitle: `${baseSubtitle} · 含本地收藏 ${added.length} 首`,
      tracks: this.wall.tracks.concat(added),
    };
  }

  /** rail 双击快捷播放：先进入对应列表页，再从第一首开始整列表播放（单击仍然只进页面）。 */
  private async playRailList(kind: 'liked' | 'recent'): Promise<void> {
    if (kind === 'liked') {
      await this.showLiked();
      const playable = this.wall.kind === 'liked' ? this.wall.tracks.filter((track) => track.playable) : [];
      if (playable.length > 0) playQueue(playable, 0, true);
      else toast('收藏列表还没有可播放的歌曲', 'error');
      return;
    }
    await this.showRecentWall();
    const playable = this.wall.kind === 'recent' ? this.wall.tracks.filter((track) => track.playable) : [];
    if (playable.length > 0) playQueue(playable, 0, true);
    else toast('最近播放还没有可播放的歌曲', 'error');
  }

  private async fetchLikedTracks(source: OnlineSource): Promise<OnlineTrack[] | null> {
    const cached = this.likedCache.get(source);
    if (cached?.tracks.length) return cached.tracks;
    try {
      const overview = await fetchLibraryOverview();
      const state = overview.sources.find((item) => item.source === source);
      if (!state?.loggedIn || !state.liked) return null;
      const detail = await fetchPlaylist(source, state.liked.id, 0, 200, 'liked');
      this.likedCache.set(source, {
        tracks: detail.tracks, id: state.liked.id, hasMore: detail.hasMore || detail.count > detail.tracks.length,
      });
      return detail.tracks;
    } catch (err) {
      console.warn('[app] fetch liked failed', source, err);
      return null;
    }
  }

  /** 融合显示：各登录平台轮流取一首，按平台交错排列。 */
  private async loadLikedMerged(token: number): Promise<void> {
    const allSources = this.likedAllSources();
    const sources = resolveMixSources('liked', allSources) as OnlineSource[];
    if (allSources.length === 0) {
      this.wall = { kind: 'liked', title: '我喜欢的音乐', subtitle: '登录在线平台后自动同步', tracks: [] };
      this.renderWall();
      return;
    }

    if (sources.length === 0) {
      this.wall = {
        kind: 'liked',
        title: '我喜欢的音乐',
        subtitle: '未选择融合平台 · 点右上角「平台」选择',
        tracks: [],
      };
      this.renderWall();
      return;
    }

    const lists = await Promise.all(sources.map((source) => this.fetchLikedTracks(source)));
    if (token !== this.pageToken) return;
    const available = sources
      .map((source, index) => ({ source, tracks: lists[index] ?? [] }))
      .filter((item) => item.tracks.length > 0);
    if (available.length === 0) {
      this.wall = { kind: 'liked', title: '我喜欢的音乐', subtitle: '还没有同步到喜欢的歌曲', tracks: [] };
      this.renderWall();
      return;
    }
    const merged: OnlineTrack[] = [];
    const longest = Math.max(...available.map((item) => item.tracks.length));
    for (let index = 0; index < longest; index += 1) {
      for (const item of available) {
        const track = item.tracks[index];
        if (track) merged.push(track);
      }
    }
    const label = available.map((item) => SOURCE_LABEL[item.source]).join(' + ');
    this.wall = {
      kind: 'liked',
      title: '我喜欢的音乐',
      subtitle: `${label} · 融合 · ${merged.length} 首`,
      tracks: merged,
    };
    this.primeLikedPager(available.map((item) => item.source));
    this.renderWall();
  }

  private async loadLiked(source: OnlineSource, token: number): Promise<void> {
    const cached = this.likedCache.get(source);
    if (cached?.tracks.length) {
      this.primeLikedPager([source]);
      this.wall = {
        kind: 'liked',
        title: '我喜欢的音乐',
        subtitle: `${SOURCE_LABEL[source]} · ${cached.tracks.length} 首`,
        tracks: cached.tracks.slice(),
      };
      this.renderWall();
      return;
    }
    try {
      const overview = await fetchLibraryOverview();
      if (token !== this.pageToken) return;
      const state = overview.sources.find((item) => item.source === source);
      if (!state?.loggedIn || !state.liked) {
        this.wall = {
          kind: 'liked',
          title: '我喜欢的音乐',
          subtitle: state?.error ?? (state?.loggedIn ? '这个平台还没有喜欢的歌曲' : `${SOURCE_LABEL[source]} 未登录`),
          tracks: [],
        };
        this.renderWall();
        return;
      }
      const detail = await fetchPlaylist(source, state.liked.id, 0, 200, 'liked');
      if (token !== this.pageToken) return;
      this.likedCache.set(source, {
        tracks: detail.tracks, id: state.liked.id, hasMore: detail.hasMore || detail.count > detail.tracks.length,
      });
      this.primeLikedPager([source]);
      this.wall = {
        kind: 'liked',
        title: '我喜欢的音乐',
        subtitle: `${SOURCE_LABEL[source]} · ${detail.tracks.length} 首`,
        tracks: detail.tracks.slice(),
      };
      this.renderWall();
    } catch (err) {
      if (token !== this.pageToken) return;
      console.warn('[app] load liked failed', err);
      this.wall = {
        kind: 'liked',
        title: '我喜欢的音乐',
        subtitle: '同步失败，稍后可在设置里刷新',
        tracks: [],
      };
      this.renderWall();
    }
  }

  private showLocal(inPlace = false): void {
    if (inPlace) this.quietWallRefresh();
    else this.beginWallPage();
    this.wallPager = null;
    this.localArtistFilter = null;
    this.setRailActive('local');
    const lib = localLibrary();
    if (!lib) {
      if (rememberedFolder()) {
        this.wall = {
          kind: 'local',
          title: '本地曲库',
          subtitle: '正在载入上次的文件夹…',
          tracks: [],
        };
        this.renderWall();
        window.setTimeout(() => {
          if (!localLibrary() && this.wall.kind === 'local') pickLocalFolder();
        }, 2500);
        return;
      }
      pickLocalFolder();
      this.wall = {
        kind: 'local',
        title: '本地曲库',
        subtitle: '已打开文件夹选择器…',
        tracks: [],
      };
      this.renderWall();
      return;
    }
    const tracks = lib.entries.map((entry) => trackOf(entry));
    this.wall = {
      kind: 'local',
      title: lib.name || '本地曲库',
      subtitle: `本地 · ${tracks.length} 首`,
      tracks,
    };
    this.renderWall();
  }

  /** 本地曲库：管理多个曲库根目录（添加 / 移除，第一个为主目录）。 */
  private openLocalFolderSheet(): void {
    this.openSheet('本地音乐文件夹', (body) => {
      const hint = h('div', {
        class: 'field-hint',
        text: '曲库会合并这里列出的所有目录。第一个是主目录；其余目录在后台用 @libN 前缀区分，播放、封面、歌词和标签编辑都照常工作。',
      });
      const list = h('div', { class: 'list' });
      const add = h('button', { class: 'pill', type: 'button', title: '再选一个目录加入曲库' }, icon('plus', 16), h('span', { text: '添加文件夹' }));
      const render = (): void => {
        list.textContent = '';
        const folders = localFolders();
        if (folders.length === 0) {
          list.append(h('div', { class: 'empty', text: '还没有添加任何文件夹' }));
          return;
        }

        folders.forEach((folder, index) => {
          const row = h(
            'div',
            { class: 'row', title: folder },
            h('div', { class: 'row-cover' }, icon('folder', 20)),
            h(
              'div',
              { class: 'row-meta' },
              h('div', { class: 'row-name', text: folder }),
              h('div', { class: 'row-artist', text: index === 0 ? '主目录' : '附加目录' }),
            ),
          );
          const remove = h(
            'button',
            { class: 'icon-btn', type: 'button', title: '从这个曲库移除' },
            icon('close', 15),
          );
          remove.addEventListener('click', (event) => {
            event.stopPropagation();
            removeLocalFolder(folder);
            toast('已移除这个文件夹，正在重新扫描…');
            render();
          });
          row.append(remove);
          list.append(row);
        });
      };

      add.addEventListener('click', () => pickAdditionalLocalFolder());
      render();
      body.append(hint, list, h('div', { class: 'field' }, add));
    });
  }

  /** 本地曲库当前是否展示「歌手」网格（总览态）。 */
  private isLocalArtistGrid(): boolean {
    return this.wall.kind === 'local' && this.localMode === 'artists' && this.localArtistFilter === null;
  }

  /** 打开某位本地艺术家的页面（该歌手的本地歌曲列表）。 */
  private openLocalArtist(name: string): void {
    const normalized = (name || '').trim() || '未知歌手';
    const artist = localArtists().find((item) => item.name === normalized);
    if (!artist) {
      toast('本地曲库中找不到这位歌手');
      return;
    }
    // 进入某位本地歌手是列表页内的一次下钻，算一步历史，侧键可退回歌手网格。
    this.navBefore();
    this.localArtistFilter = normalized;
    this.wall = {
      kind: 'local',
      title: artist.name,
      subtitle: `本地 · ${artist.tracks.length} 首`,
      tracks: artist.tracks,
    };
    this.renderWall();
  }

  /** 本地艺术家圆形头像：有内嵌封面用封面，否则用首字母渐变占位。 */
  private localArtistAvatar(artist: LocalArtist, size: 'sm' | 'md' | 'lg' = 'md'): HTMLElement {
    const placeholder = (): HTMLElement => {
      const initial = (artist.name.trim()[0] ?? '♪').toUpperCase();
      return h('div', { class: `local-avatar is-${size}`, 'data-initial': initial }, h('span', { text: initial }));
    };
    // 头像来源：歌曲内嵌封面优先；没有时用在线歌手图（按名字搜网易云歌手）兜底。
    const onlineAllowed = artist.name.trim().length > 0 && artist.name !== '未知歌手';
    const sources = [artist.cover, onlineAllowed ? onlineEndpoint('/api/artist/image', { name: artist.name }) : ''].filter(
      (src): src is string => Boolean(src),
    );
    if (sources.length === 0) return placeholder();

    const holder = h('div', { class: `local-avatar is-photo is-${size}` });
    let attempt = 0;
    const image = h('img', { src: sources[0], alt: '', loading: 'lazy', decoding: 'async' });
    image.addEventListener('error', () => {
      attempt += 1;
      if (attempt < sources.length) {
        image.src = sources[attempt]!;
        return;
      }
      holder.replaceWith(placeholder());
    });
    holder.append(image);
    return holder;
  }

  /** 本地曲库「歌手」网格。 */
  private buildLocalArtistGrid(): HTMLElement {
    const artists = localArtists();
    const grid = h('div', { class: 'artist-grid' });
    if (artists.length === 0) {
      grid.append(h('div', { class: 'wall-empty', text: '本地曲库还没有歌曲，先选择文件夹或下载歌曲' }));
      return grid;
    }
    artists.forEach((artist) => {
      const card = h(
        'button',
        { class: 'artist-card', type: 'button', title: `查看 ${artist.name} 的本地歌曲` },
        this.localArtistAvatar(artist, 'lg'),
        h('div', { class: 'artist-card-name', text: artist.name }),
        h('div', { class: 'artist-card-meta', text: `${artist.tracks.length} 首歌曲` }),
      );
      card.addEventListener('click', () => this.openLocalArtist(artist.name));
      grid.append(card);
    });
    return grid;
  }

  /** 本地艺术家详情页顶部：大头像 + 名字 + 歌曲数 + 播放全部。 */
  private buildLocalArtistHero(artist: LocalArtist): HTMLElement {
    const playAll = h('button', { class: 'pill pill-primary', title: `播放 ${artist.name} 的全部本地歌曲` }, icon('play', 16), h('span', { text: '播放全部' }));
    playAll.addEventListener('click', () => playQueue(artist.tracks, 0, true));
    return h(
      'div',
      { class: 'artist-hero' },
      this.localArtistAvatar(artist, 'lg'),
      h(
        'div',
        { class: 'artist-hero-info' },
        h('div', { class: 'artist-hero-kicker', text: '本地歌手' }),
        h('h2', { class: 'artist-hero-name', text: artist.name }),
        h('div', { class: 'artist-hero-meta', text: `${artist.tracks.length} 首歌曲 · 来自本地曲库` }),
      ),
      playAll,
    );
  }

  /* ------------------------------------------------------------------ */
  /* 歌单                                                                */
  /* ------------------------------------------------------------------ */

  /** 「我的歌单」整页：本地歌单（新建 / 重命名 / 删除）+ 各平台在线歌单。 */
  private openPlaylistsPage(inPlace = false): void {
    if (inPlace) this.quietWallRefresh();
    else this.beginWallPage();
    this.wallPager = null;
    this.setRailActive('playlists');
    // 换层交给 renderWall：它先把内容铺好再切层，不会出现「旧一屏先亮出来又被抹掉」。
    this.wall = {
      kind: 'playlists',
      title: '我的歌单',
      subtitle: '本地歌单与各平台收藏 · 点开即可查看',
      tracks: [],
    };
    this.renderWall();
  }

  /** 我的歌单页里的「智能歌单」区块（保存下来的场景 / 推荐快照）。 */
  private renderSmartPlaylists(host: HTMLElement): void {
    host.textContent = '';
    const playlists = listSmartPlaylists();
    host.append(h('h3', { class: 'section-title', text: `智能歌单 · ${playlists.length} 个` }));
    if (playlists.length === 0) {
      host.append(
        h('div', {
          class: 'empty',
          text: '在场景 / 每日推荐 / 喜欢 / 最近播放页点「存为歌单」，就会把当次列表完整存到这里。',
        }),
      );
      return;
    }
    const list = h('div', { class: 'list' });
    playlists.forEach((playlist) => {
      const first = playlist.tracks[0];
      const row = h(
        'div',
        { class: 'row', title: playlist.name },
        h(
          'div',
          { class: 'row-cover local-playlist-cover' },
          first ? h('img', { src: onlineArtwork(first), loading: 'lazy' }) : icon('list', 20),
        ),
        h(
          'div',
          { class: 'row-meta' },
          h('div', { class: 'row-name', text: playlist.name }),
          h('div', { class: 'row-artist', text: `${playlist.tracks.length} 首 · 智能歌单` }),
        ),
      );
      row.addEventListener('click', () => {
        this.sheet?.close();
        this.openSmartPlaylistWall(playlist.id);
      });
      const actions = h('div', { class: 'local-playlist-actions' });
      const playBtn = h('button', { class: 'icon-btn', type: 'button', title: '播放这个歌单' }, icon('play', 16));
      playBtn.addEventListener('click', (event) => {
        event.stopPropagation();
        if (playlist.tracks.length === 0) {
          toast('歌单还是空的');
          return;
        }
        playQueue(playlist.tracks, 0, true);
      });
      const delBtn = h('button', { class: 'icon-btn', type: 'button', title: '删除这个智能歌单' }, icon('trash', 16));
      delBtn.addEventListener('click', (event) => {
        event.stopPropagation();
        if (!deleteSmartPlaylist(playlist.id)) {
          toast('删除失败', 'error');
          return;
        }
        toast(`已删除「${playlist.name}」`);
      });
      actions.append(playBtn, delBtn);
      row.append(actions);
      list.append(row);
    });
    host.append(list);
  }

  /** 打开智能歌单墙。 */
  private openSmartPlaylistWall(id: string): void {
    const playlist = listSmartPlaylists().find((item) => item.id === id);
    if (!playlist) {
      toast('这个智能歌单已不存在');
      return;
    }
    this.beginWallPage();
    this.wallPager = null;
    this.wall = {
      kind: 'smart',
      smartPlaylistId: playlist.id,
      title: playlist.name,
      subtitle: `${playlist.tracks.length} 首 · 智能歌单 · 存于 ${new Date(playlist.createdAt).toLocaleDateString('zh-CN')}`,
      tracks: playlist.tracks,
    };
    this.renderWall(true);
  }

  /** 我的歌单弹层里的「本地歌单」区块（新建 / 播放 / 重命名 / 删除）。 */
  private renderLocalPlaylists(host: HTMLElement): void {
    host.textContent = '';
    const playlists = listPlaylists();
    host.append(h('h3', { class: 'section-title', text: `本地歌单 · ${playlists.length} 个` }));
    const input = h('input', {
      class: 'search-input local-playlist-name',
      type: 'text',
      placeholder: '新歌单名称',
      maxlength: '60',
    });
    const createBtn = h('button', { class: 'btn is-primary', type: 'button', text: '新建歌单' });
    createBtn.addEventListener('click', () => {
      const name = input.value.trim();
      if (!name) {
        toast('先输入歌单名称');
        return;
      }
      try {
        const playlist = createPlaylist(name);
        toast(`已创建「${playlist.name}」`);
        this.renderLocalPlaylists(host);
      } catch (err) {
        toast(err instanceof Error ? err.message : '创建歌单失败', 'error');
      }
    });
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        createBtn.click();
      }
    });
    host.append(h('div', { class: 'local-playlist-create' }, input, createBtn));
    if (playlists.length === 0) {
      host.append(h('div', { class: 'empty', text: '还没有本地歌单。新建后可在本地曲目「更多操作」里把歌加进来。' }));
      return;
    }
    const list = h('div', { class: 'list' });
    playlists.forEach((playlist) => {
      const tracks = tracksOfKeys(playlist.trackKeys);
      const nameEl = h('div', { class: 'row-name', text: playlist.name });
      const row = h(
        'div',
        { class: 'row', title: playlist.name },
        h(
          'div',
          { class: 'row-cover local-playlist-cover' },
          tracks[0] ? h('img', { src: onlineArtwork(tracks[0]), loading: 'lazy' }) : icon('list', 20),
        ),
        h('div', { class: 'row-meta' }, nameEl, h('div', { class: 'row-artist', text: `${tracks.length} 首 · 本地` })),
      );
      row.addEventListener('click', () => {
        this.sheet?.close();
        this.openLocalPlaylistWall(playlist.id);
      });
      const actions = h('div', { class: 'local-playlist-actions' });
      const playBtn = h('button', { class: 'icon-btn', type: 'button', title: '播放歌单' }, icon('play', 16));
      playBtn.addEventListener('click', (event) => {
        event.stopPropagation();
        if (tracks.length === 0) {
          toast('歌单还是空的');
          return;
        }
        this.sheet?.close();
        playQueue(tracks, 0, true);
      });
      const renameBtn = h('button', { class: 'icon-btn', type: 'button', title: '重命名' }, icon('music', 16));
      renameBtn.addEventListener('click', (event) => {
        event.stopPropagation();
        const edit = h('input', {
          class: 'search-input local-playlist-rename',
          type: 'text',
          value: playlist.name,
          maxlength: '60',
        });
        const commit = (): void => {
          const next = edit.value.trim();
          if (!next || next === playlist.name) {
            if (edit.isConnected) edit.replaceWith(nameEl);
            return;
          }
          try {
            renamePlaylist(playlist.id, next);
            toast('歌单已重命名');
            this.renderLocalPlaylists(host);
          } catch (err) {
            toast(err instanceof Error ? err.message : '重命名失败', 'error');
            if (edit.isConnected) edit.replaceWith(nameEl);
          }
        };
        edit.addEventListener('keydown', (inner) => {
          if (inner.key === 'Enter') {
            inner.preventDefault();
            commit();
          }
          if (inner.key === 'Escape') {
            inner.stopPropagation();
            if (edit.isConnected) edit.replaceWith(nameEl);
          }
        });
        edit.addEventListener('blur', commit);
        nameEl.replaceWith(edit);
        edit.focus();
        edit.select();
      });
      const deleteBtn = h('button', { class: 'icon-btn', type: 'button', title: '删除歌单' }, icon('trash', 16));
      deleteBtn.addEventListener('click', (event) => {
        event.stopPropagation();
        void confirmDialog({
          title: '删除本地歌单',
          message: `删除本地歌单「${playlist.name}」？`,
          detail: '只删除歌单本身，不会删除任何本地歌曲文件。',
          confirmText: '删除歌单',
          tone: 'danger',
        }).then((ok) => {
          if (!ok) return;
          deletePlaylist(playlist.id);
          toast('歌单已删除');
          this.renderLocalPlaylists(host);
        });
      });
      const addBtn = h('button', { class: 'icon-btn', type: 'button', title: '添加歌曲' }, icon('plus', 16));
      addBtn.addEventListener('click', (event) => {
        event.stopPropagation();
        this.sheet?.close();
        this.openPlaylistAddSheet(playlist.id);
      });
      actions.append(addBtn, playBtn, renameBtn, deleteBtn);
      row.append(actions);
      list.append(row);
    });
    host.append(list);
  }

  /** 我的歌单弹层里的「在线歌单」区块（未登录时给出登录入口）。 */
  private async renderOnlinePlaylists(host: HTMLElement): Promise<void> {
    host.textContent = '';
    if (!getAccounts().some((account) => account.loggedIn)) {
      const loginBtn = h('button', { class: 'btn', type: 'button', text: '去登录' });
      loginBtn.addEventListener('click', () => {
        this.sheet?.close();
        this.openLogin();
      });
      host.append(
        h('h3', { class: 'section-title', text: '在线歌单' }),
        h('div', { class: 'empty', text: '登录在线平台后，这里会显示在线歌单' }),
        h('div', { class: 'local-playlist-login' }, loginBtn),
      );
      return;
    }
    host.append(h('h3', { class: 'section-title', text: '在线歌单' }), h('div', { class: 'empty', text: '加载歌单…' }));
    try {
      const overview = await fetchLibraryOverview();
      if (!host.isConnected) return;
      host.textContent = '';
      const jump = h('div', { class: 'online-playlist-jump' });
      host.append(jump);
      let any = false;
      for (const state of overview.sources) {
        if (!state.loggedIn) continue;
        const items: LibraryPlaylist[] = [];
        if (state.liked) items.push(state.liked);
        items.push(...state.playlists);
        if (items.length === 0) continue;
        any = true;
        const heading = h('h3', { class: 'section-title', text: `${SOURCE_LABEL[state.source]} · ${items.length} 个歌单` });
        const jumpBtn = h('button', {
          class: 'online-playlist-jump-btn',
          type: 'button',
          text: `${SOURCE_LABEL[state.source]} ${items.length}`,
        });
        jumpBtn.addEventListener('click', () => {
          heading.scrollIntoView({ behavior: 'smooth', block: 'start' });
        });
        jump.append(jumpBtn);
        host.append(heading);
        const grid = h('div', { class: 'disc-grid' });
        items.forEach((item) => {
          const cover = item.cover
            ? coverAtWidth(item.cover, 300)
            : onlineArtwork({
                id: item.id,
                title: item.title,
                artist: item.creator ?? '',
                album: '',
                cover: '',
              }, 300);
          const meta =
            item.special === 'liked'
              ? `喜欢 · ${item.count} 首`
              : `${item.creator ? item.creator + ' · ' : ''}${item.count} 首`;
          const tile = h(
            'button',
            { class: ui.tile(), title: item.title },
            h('span', { class: ui.tileCover() }, h('img', { src: cover, loading: 'lazy', alt: '' })),
            h('span', { class: ui.tileName(), text: item.title }),
            h('span', { class: ui.tileMeta(), text: meta }),
          );
          tile.addEventListener('click', () => void this.showPlaylist(item));
          grid.append(tile);
        });
        host.append(grid);
      }
      jump.hidden = !any || jump.childElementCount < 2;
      if (!any) host.append(h('div', { class: 'empty', text: '这些平台暂时没有歌单' }));
      // 在线歌单是等接口回来才补进来的：整页入场早跑完了，这里给新挂的区块补一次逐块入场，
      // 否则本地歌单在动、平台歌单凭空冒出来（2026-11-22 维护者报「我的歌单页面的歌单动效有问题」）。
      const fresh = Array.from(host.querySelectorAll<HTMLElement>('.section-title, .ui-tile'));
      const motion = this.wallMotion();
      if (fresh.length > 0 && motion.isVisible()) motion.playOn(fresh);
    } catch (err) {
      console.warn('[app] playlists failed', err);
      if (!host.isConnected) return;
      host.textContent = '';
      host.append(h('h3', { class: 'section-title', text: '在线歌单' }), h('div', { class: 'empty', text: '歌单读取失败，检查登录状态或稍后重试' }));
    }
  }

  private async showPlaylist(item: LibraryPlaylist): Promise<void> {
    const token = this.beginWallPage();
    this.wallPager = null;
    this.setRailActive('playlist');
    this.wall = {
      kind: 'playlist',
      title: item.title,
      subtitle: `${SOURCE_LABEL[item.source]} · ${item.count} 首`,
      tracks: [],
      playlistKey: `online:${item.source}:${item.id}`,
    };
    this.renderWall();
    this.pageLoading = true;
    this.pageReload = () => void this.showPlaylist(item);
    const special = item.special === 'liked' ? 'liked' : undefined;
    try {
      const detail = await fetchPlaylist(item.source, item.id, 0, 200, special);
      if (token !== this.pageToken) return;
      this.pageLoading = false;
      this.pageReload = null;
      this.wallPager = { entries: [{ source: item.source as OnlineSource, id: item.id, special: special ?? null, offset: detail.tracks.length }], pageSize: 200 };
      if (!detail.hasMore && detail.count <= detail.tracks.length) this.wallPager = null;
      this.wall = {
        ...this.wall,
        title: detail.title || item.title,
        subtitle: `${SOURCE_LABEL[item.source]} · ${detail.tracks.length} 首`,
        tracks: detail.tracks,
      };
      this.renderWall();
    } catch (err) {
      if (token !== this.pageToken) return;
      this.pageLoading = false;
      this.pageReload = null;
      console.warn('[app] playlist failed', err);
      toast('歌单加载失败', 'error');
    }
  }

  private trackRow(
    track: OnlineTrack,
    queue: OnlineTrack[],
    index: number,
    options?: { badge?: boolean; onPlay?: () => void },
  ): HTMLDivElement {
    registerPreviewTrack(track);
    const coverImg = h('img', { src: onlineArtwork(track, 120), loading: 'lazy', decoding: 'async' });
    // D-46：列表可能一次挂几百行，只有滚到视口附近才联网补图。
    if (!track.cover) observePosterCover(coverImg, track);
    const row = h(
      'div',
      {
        class: 'row',
        title: `${track.title} — ${track.artist}`,
        'data-track-key': `${track.source}:${track.id}`,
        ...(track.artistId ? { 'data-artist-id': track.artistId } : {}),
      },
      h('div', { class: 'row-cover' }, coverImg),
      h(
        'div',
        { class: 'row-meta' },
        h('div', { class: 'row-name', text: track.title }),
        artistLine('div', 'row-artist', track),
      ),
      options?.badge ? this.sourceTag(track.source) : null,
      h('div', { class: 'row-dur', text: track.durationMs > 0 ? fmtTime(track.durationMs) : '--:--' }),
    );
    row.addEventListener('click', () => {
      playQueue(queue, index, true);
      if (options?.onPlay) options.onPlay();
      else this.sheet?.close();
    });
    row.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      event.stopPropagation();
      this.openTrackContextMenu(event.clientX, event.clientY, track, queue, index);
    });
    return row;
  }

  /** 平台角标（搜索/混合列表里标出来源）。 */
  private sourceTag(source: string): HTMLSpanElement {
    const meta = sourceMeta(source);
    return h('span', {
      class: 'source-tag',
      style: `--src-accent:${meta.accent}`,
      text: meta.short || meta.label,
    });
  }

  /* ------------------------------------------------------------------ */
  /* 歌曲右键菜单                                                        */
  /* ------------------------------------------------------------------ */

  /** 墙面 .track-row 的右键入口：从 data-track-key 回查当前 wall 的曲目对象。 */
  private onWallTrackContextMenu(event: MouseEvent): void {
    const target = event.target instanceof Element ? event.target : null;
    const row = target?.closest('.track-row, .wall-daily-layout [data-track-key]');
    if (!(row instanceof HTMLElement)) return;
    const key = row.dataset.trackKey ?? '';
    if (!key) return;
    const tracks = this.wall.tracks;
    const index = tracks.findIndex((item) => `${item.source}:${item.id}` === key);
    if (index < 0) return;
    event.preventDefault();
    event.stopPropagation();
    this.openTrackContextMenu(event.clientX, event.clientY, tracks[index]!, tracks, index);
  }

  /** 歌曲通用操作菜单：播放、下一首播放、加入队列、收藏、复制信息。 */
  private onArtistTrackMenu = (event: Event): void => {
    const detail = (event as CustomEvent<{ track?: OnlineTrack; queue?: OnlineTrack[]; index?: number; x?: number; y?: number }>).detail;
    if (!detail?.track) return;
    const queue = detail.queue && detail.queue.length > 0 ? detail.queue : [detail.track];
    const index = Math.max(0, Math.min(detail.index ?? 0, queue.length - 1));
    this.openTrackContextMenu(detail.x ?? 0, detail.y ?? 0, detail.track, queue, index);
  };

  private openTrackContextMenu(
    x: number,
    y: number,
    track: OnlineTrack,
    queue: OnlineTrack[],
    index: number,
  ): void {
    const current = playerState().track;
    const isCurrent = !!current && current.source === track.source && current.id === track.id;
    const isLocal = track.source === 'local';
    const liked = isLocal ? isLocalLiked(track) : this.searchLiked.get(`${track.source}:${track.id}`) === true;
    const items: TrackMenuItem[] = [
      {
        label: '立即播放',
        hint: 'Enter',
        run: () => {
          const list = queue.length > 0 ? queue : [track];
          playQueue(list, queue.length > 0 ? Math.max(0, Math.min(index, list.length - 1)) : 0, true);
        },
      },
      {
        label: '下一首播放',
        disabled: isCurrent,
        run: () => {
          queueNext(track);
          toast(`已设为下一首播放：${track.title}`);
        },
      },
      {
        label: '加入播放队列',
        run: () => {
          toast(queueAppend(track) ? '已加入播放队列' : '已在播放队列中');
        },
      },
      // 网易云的歌可以当「相似歌曲」的基准：以它为中心再找一批。
      ...(!isLocal && track.source === 'netease'
        ? [
            {
              label: '以这首歌为基准找相似',
              hint: '相似歌曲',
              run: () => void this.showSimilarWall(track.id, track.title),
            },
          ]
        : []),
      {
        label: trackOverrideOf(track) ? '更新这首歌的过渡记忆' : '记住这首歌的过渡',
        hint: '过渡',
        run: () => {
          setTrackOverride(track, captureCrossfadeOverride());
          toast(`已记住这首歌的过渡：${crossfadeSummary(effectiveCrossfadeSettings(track))}`);
        },
      },
      {
        label: '清除这首歌的过渡记忆',
        disabled: !trackOverrideOf(track),
        run: () => {
          setTrackOverride(track, null);
          toast('已清除这首歌的过渡记忆');
        },
      },
      ...(isLocal && relOf(track)
        ? [
            {
              label: '编辑标签…',
              run: () => this.openTagEditor(track),
            },
          ]
        : []),
      {
        label: isLocal
          ? liked
            ? '取消本地收藏'
            : '收藏到本地「我喜欢的音乐」'
          : liked
            ? '取消收藏'
            : '收藏到「我喜欢的音乐」',
        run: () => {
          void this.applyTrackLiked(track, !liked);
        },
      },
      ...(!isLocal
        ? [
            {
              label: '查看评论',
              run: () => this.openTrackComments(track),
            },
          ]
        : []),
      {
        label: '复制歌曲信息',
        run: () => this.copyTrackInfo(track),
      },
    ];
    openTrackMenu({ x, y, items });
  }

  /** 打开当前曲目 / 指定曲目的评论 Sheet（播放条、右键菜单共用）。 */
  private openTrackComments(track: OnlineTrack | null | undefined): void {
    if (!track) {
      toast('当前没有播放歌曲', 'error');
      return;
    }
    if (track.source === 'local') {
      toast('本地歌曲没有在线评论', 'error');
      return;
    }
    this.openSheet(`评论 · ${track.title}`, (body) => buildCommentsPanel(body, track.source, track.id));
  }

  /** 本地曲目：编辑标签（只把用户填写的字段交给宿主，留空表示不改）。 */
  private openTagEditor(track: OnlineTrack): void {
    const fields: Array<{ key: string; label: string; value: string; placeholder: string; numeric?: boolean }> = [
      { key: 'title', label: '标题', value: track.title, placeholder: '歌曲标题' },
      { key: 'artist', label: '歌手', value: track.artist, placeholder: '歌手' },
      { key: 'album', label: '专辑', value: '', placeholder: '留空不改' },
      { key: 'albumArtist', label: '专辑歌手', value: '', placeholder: '留空不改' },
      { key: 'track', label: '音轨号', value: '', placeholder: '留空不改', numeric: true },
      { key: 'year', label: '年份', value: '', placeholder: '留空不改', numeric: true },
    ];
    const backdrop = h('div', { class: 'ui-confirm-backdrop tag-editor-backdrop' });
    const card = h('div', { class: 'tag-editor' });
    const head = h('div', { class: 'tag-editor-head' });
    head.append(h('div', { class: 'tag-editor-title', text: '编辑标签' }));
    head.append(h('div', { class: 'tag-editor-sub', text: track.title }));
    const close = h('button', { class: 'tag-editor-close', type: 'button', 'aria-label': '关闭' });
    close.append(icon('close', 16));
    head.append(close);
    card.append(head);

    const inputs = new Map<string, HTMLInputElement>();
    const body = h('div', { class: 'tag-editor-body' });
    for (const field of fields) {
      const input = h('input', {
        class: 'tag-editor-input',
        type: field.numeric ? 'number' : 'text',
        placeholder: field.placeholder,
        ...(field.numeric ? { min: '1', max: '9999' } : {}),
      });
      input.value = field.value;
      inputs.set(field.key, input);
      const row = h('label', { class: 'tag-editor-row' });
      row.append(h('span', { class: 'tag-editor-label', text: field.label }));
      row.append(input);
      body.append(row);
    }
    card.append(body);

    const hint = h('div', {
      class: 'tag-editor-hint',
      text: '留空的字段不会写入；写标签受文件格式支持情况影响（MP3/FLAC/M4A 通常可写）。',
    });
    card.append(hint);

    const footer = h('div', { class: 'tag-editor-actions' });
    const cancelBtn = h('button', { class: 'ui-confirm-btn', type: 'button', text: '取消' });
    const saveBtn = h('button', { class: 'ui-confirm-btn is-primary', type: 'button', text: '保存标签' });
    footer.append(cancelBtn, saveBtn);
    card.append(footer);
    backdrop.append(card);
    document.body.append(backdrop);
    requestAnimationFrame(() => backdrop.classList.add('is-in'));

    let settled = false;
    const finish = (): void => {
      if (settled) {
        return;
      }
      settled = true;
      document.removeEventListener('keydown', onKey, true);
      backdrop.classList.add('is-closing');
      window.setTimeout(() => backdrop.remove(), 170);
    };
    const save = (): void => {
      const payload: Record<string, string | number | null> = {};
      for (const [key, input] of inputs) {
        const raw = input.value.trim();
        if (key === 'track' || key === 'year') {
          if (!raw) {
            continue;
          }
          const number = Number.parseInt(raw, 10);
          if (Number.isFinite(number) && number > 0) {
            payload[key] = number;
          }
          continue;
        }
        const original = fields.find((field) => field.key === key)?.value ?? '';
        if (!raw && !original) {
          continue;
        }
        if (key === 'title' || key === 'artist') {
          if (!raw) {
            continue;
          }
          if (raw !== original) {
            payload[key] = raw;
          }
          continue;
        }
        payload[key] = raw;
      }
      if (Object.keys(payload).length === 0) {
        toast('没有要写入的标签');
        return;
      }
      if (!writeLocalTags(track, payload)) {
        toast('找不到这首歌的本地文件', 'error');
        return;
      }
      toast('正在写入标签…');
      finish();
    };
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        finish();
      }
    };
    close.addEventListener('click', finish);
    cancelBtn.addEventListener('click', finish);
    saveBtn.addEventListener('click', save);
    backdrop.addEventListener('pointerdown', (event) => {
      if (event.target === backdrop) {
        finish();
      }
    });
    document.addEventListener('keydown', onKey, true);
    inputs.get('title')?.focus({ preventScroll: true });
  }

  /** 右键菜单里的收藏动作：本地走 localStorage，在线走平台接口（乐观提示，失败回滚提示）。 */
  private async applyTrackLiked(track: OnlineTrack, liked: boolean): Promise<void> {
    if (track.source === 'local') {
      const now = toggleLocalLike(track);
      toast(now ? '已收藏到本地「我喜欢的音乐」' : '已取消本地收藏');
      return;
    }
    try {
      if (liked) await addLikedTrack(track.source, track.id, { title: track.title, artist: track.artist });
      else await removeLikedTrack(track.source, track.id);
      this.searchLiked.set(`${track.source}:${track.id}`, liked);
      this.likedCache.clear();
      toast(liked ? '已收藏到「我喜欢的音乐」' : '已取消收藏');
      // 正停在喜欢墙且取消收藏：就地移除这一行，避免还留在列表里。
      if (!liked && this.wall.kind === 'liked' && !this.wallHost.classList.contains('is-hidden')) {
        const tracks = this.wall.tracks.filter((item) => !(item.source === track.source && item.id === track.id));
        this.wall = {
          ...this.wall,
          tracks,
          subtitle: this.wall.subtitle.replace(/\d[\d,]* 首/, `${tracks.length} 首`),
        };
        this.renderWall(true);
      }
    } catch (err) {
      console.warn('[app] track menu like failed', err);
      toast(err instanceof Error ? err.message : '收藏状态更新失败', 'error');
    }
  }

  /** 复制「歌名 - 歌手」，方便贴到别处。 */
  private copyTrackInfo(track: OnlineTrack): void {
    const text = track.artist ? `${track.title} - ${track.artist}` : track.title;
    if (!navigator.clipboard?.writeText) {
      toast('当前环境不支持剪贴板', 'error');
      return;
    }
    void navigator.clipboard
      .writeText(text)
      .then(() => toast('已复制歌曲信息'))
      .catch(() => toast('复制失败', 'error'));
  }

  /* ------------------------------------------------------------------ */
  /* 弹层                                                                */
  /* ------------------------------------------------------------------ */

  /** 任意曲目行的「歌曲信息」：按设置走整页详情 / 列表内展开（数据走 /api/discover/song）。 */
  private openTrackInfo(track: OnlineTrack, row: HTMLElement): void {
    openSongInfo(
      {
        source: track.source,
        id: track.id,
        title: track.title,
        artist: track.artist,
        album: track.album,
        cover: track.cover,
      },
      { row, host: this.wallHost },
    );
  }

  /** 下一次 openSheet 是否走「居中弹窗」形态（由设置页使用；一次生效后自动复位）。 */
  private centerNextSheet = false;

  private openSheet(
    title: string,
    build: (body: HTMLDivElement) => void,
    onClose?: () => void,
  ): void {
    // 弹层打开时先收起搜索：搜索框只属于顶栏，不该盖在弹层/歌词层上
    this.closeSearchDock();
    // 换面板时先走 close()：它会摘掉 Esc 监听并 dispose 上层面板的 scope。
    // 直接 root.remove() 会把 document 上的捕获 keydown 留在那里，越开越多。
    const previousSheet = this.sheet;
    if (previousSheet) {
      previousSheet.close();
      // close() 会把 this.sheet 置空，先从局部引用拿 root，避免空引用。
      previousSheet.root.remove();
    }
    this.sheet = null;
    this.sheetScope?.dispose();
    this.sheetScope = new Disposers();
    const centered = this.centerNextSheet;
    this.centerNextSheet = false;
    const body = h('div', { class: 'sheet-body' });
    const closeBtn = h('button', { class: 'icon-btn', title: '关闭' }, icon('close', 16));
    const panel = h(
      'div',
      { class: 'sheet-panel' },
      h('div', { class: 'sheet-head' }, h('div', { class: 'sheet-title', text: title }), closeBtn),
      body,
    );
    const root = h('div', { class: `sheet${centered ? ' is-center' : ''}` }, panel);
    let escCleanup: (() => void) | null = null;
    const close = (): void => {
      escCleanup?.();
      escCleanup = null;
      if (this.sheet?.root === root) {
        this.sheet = null;
        this.sheetScope?.dispose();
        this.sheetScope = null;
      }
      if (root.classList.contains('is-leaving')) return;
      onClose?.();
      // 弹层退场也交给运动系统：反向同轨迹、可被打断，CSS 的 is-leaving 只当兜底。
      root.classList.add('is-leaving');
      root.style.pointerEvents = 'none';
      cancelMotion(root);
      const panel = root.querySelector<HTMLElement>('.sheet-panel');
  // 大面板 / 整层遮罩退场不带 blur：带 filter 的 WAAPI 动画每帧整块重栅格化，关窗会比开窗还卡。
  if (panel) void leaveMotion(panel, { duration: MOTION.fast, rise: MOTION.riseOut + 8, blur: 0 });
  void leaveMotion(root, { duration: MOTION.fast, rise: 0, blur: 0 }).then(() => root.remove());
    };
    closeBtn.addEventListener('click', close);
    root.addEventListener('pointerdown', (event) => {
      if (event.target === root) close();
    });
    document.body.append(root);
    {
      const panel = root.querySelector<HTMLElement>('.sheet-panel');
  // 面板开场同理不带 blur：先 append 再 build 的高节点面板在 420ms 内逐帧重绘 blur 是「点开设置卡一下」的主因。
  if (panel) void enterMotion(panel, { duration: MOTION.base, rise: MOTION.riseIn + 10, blur: 0 });
    }
    this.sheet = { root, body, close };
    build(body);
    // 弹层统一支持 Esc 关闭；确认框打开时交给 confirmDialog 处理。
    const onSheetKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      if (!root.isConnected) {
        document.removeEventListener('keydown', onSheetKey, true);
        return;
      }
      if (document.querySelector('.ui-confirm-backdrop')) return;
      const target = event.target instanceof Element ? event.target : null;
      if (target && target.closest('input, textarea, select, [contenteditable="true"]')) return;
      event.preventDefault();
      event.stopPropagation();
      document.removeEventListener('keydown', onSheetKey, true);
      close();
    };
    document.addEventListener('keydown', onSheetKey, true);
    escCleanup = () => document.removeEventListener('keydown', onSheetKey, true);
  }

  /* ------------------------ 搜索：药丸展开 + 边打边搜 + 展开成墙 ------------------------ */

  private openSearchDock(options: { select?: boolean; focus?: boolean } = {}): void {
    const overlayOpen = searchController.isOverlayOpen();
    if (!this.searchDockOpen) {
      if (this.quickPanelOpen) this.closeQuick();
      this.searchDockOpen = true;
      this.searchDock.dataset.open = 'true';
      if (!overlayOpen) {
        this.root.classList.add('is-search-open');
        this.searchPop.classList.add('is-open');
        this.renderSearchTabs();
        if (!this.searchInput.value.trim()) {
          this.searchList.textContent = '';
          this.searchNote.textContent = '输入关键词，边打边搜（前 10 首）';
        }
      }
    }
    if (overlayOpen) {
      // 搜索页内不弹速览浮层：顶栏保持展开，只保留搜索框与关闭按钮。
      this.root.classList.add('is-search-open');
      this.root.classList.remove('is-search-away');
      this.searchPop.classList.remove('is-open');
    }
    if (options.focus === false) return;
    window.setTimeout(() => {
      if (!this.searchDockOpen) return;
      this.searchInput.focus();
      if (options.select === true) this.searchInput.select();
    }, 60);
  }

  private closeSearchDock(): void {
    // 搜索/歌手/歌单层占用主内容区时，全局搜索条必须保持展开可用；
    // 播放歌曲等壳层流程会请求收起速览面板，此时只收起速览，不折叠全局搜索。
    if (searchController.isOverlayOpen()) {
      this.root.classList.add('is-search-open');
      this.searchPop.classList.remove('is-open');
      return;
    }
    this.searchDockOpen = false;
    this.searchDock.dataset.open = 'false';
    this.root.classList.remove('is-search-open');
    this.searchPop.classList.remove('is-open');
    this.searchInput.blur();
  }

  /** 平台分段：融合搜索 + 各平台单选。 */
  private renderSearchTabs(): void {
    this.searchTabs.textContent = '';
    const all = h('button', {
      class: `search-tab${this.searchSource === 'all' ? ' is-on' : ''}`,
      text: '融合搜索',
    });
    all.addEventListener('click', () => {
      this.searchSource = 'all';
      this.renderSearchTabs();
      if (typeof searchController !== 'undefined' && searchController.isOverlayOpen()) searchController.setSource('all');
      else void this.runSearchPreview();
    });
    this.searchTabs.append(all);
    sourceDescriptors()
      .filter((item) => item.hidden !== true && (item.experimental !== true || experimentalSourceEnabled(item.id)))
      .forEach((item) => {
      const tab = h('button', {
        class: `search-tab${this.searchSource === item.id ? ' is-on' : ''}`,
        style: `--src-accent:${item.accent}`,
        text: item.label,
      });
      tab.addEventListener('click', () => {
        this.searchSource = item.id as OnlineSource;
        this.renderSearchTabs();
        if (typeof searchController !== 'undefined' && searchController.isOverlayOpen()) searchController.setSource(item.id);
        else void this.runSearchPreview();
      });
      this.searchTabs.append(tab);
    });
  }

  private scheduleSearchPreview(): void {
    this.searchSeq += 1;
    window.clearTimeout(this.searchTimer);
    const keyword = this.searchInput.value.trim();
    if (searchController.isOverlayOpen()) {
      // 搜索页/详情页打开时，顶栏是唯一输入框：停顿后直接在当前分类更新结果，不弹速览浮层。
      this.searchTimer = window.setTimeout(() => {
        if (!searchController.isOverlayOpen()) return;
        if (this.searchInput.value.trim() !== keyword) return;
        searchController.submitSearch(keyword);
      }, 220);
      return;
    }
    if (!keyword) {
      this.searchList.textContent = '';
      this.searchNote.textContent = '输入关键词，边打边搜（前 10 首）';
      return;
    }
    this.searchNote.textContent = '搜索中…';
    this.searchTimer = window.setTimeout(() => void this.runSearchPreview(), 220);
  }

  private searchTargets(): OnlineSource[] {
    return this.searchSource === 'all'
      ? (sourceIds() as OnlineSource[])
      : [this.searchSource as OnlineSource];
  }

  /** 融合搜索：各平台结果按轮次交错，保证优先级均衡。 */
  private mergeByPriority(lists: OnlineTrack[][]): OnlineTrack[] {
    const merged: OnlineTrack[] = [];
    let index = 0;
    while (lists.some((list) => index < list.length)) {
      lists.forEach((list) => {
        if (index < list.length) merged.push(list[index]);
      });
      index += 1;
    }
    return merged;
  }

  /**
   * 分平台并发搜索，谁先回来就先渲染谁；onUpdate 带上已合并结果与仍在等待的平台数。
   * 单平台模式直接返回该平台结果。
   */
  private searchStream(
    keyword: string,
    perSource: number,
    onUpdate: (merged: OnlineTrack[], pending: number) => void,
  ): Promise<OnlineTrack[]> {
    const targets = this.searchTargets();
    const lists: OnlineTrack[][] = targets.map(() => []);
    if (targets.length === 0) return Promise.resolve([]);
    const mergedNow = (): OnlineTrack[] =>
      targets.length > 1 ? this.mergeByPriority(lists) : (lists[0] ?? []);
    return new Promise<OnlineTrack[]>((resolve) => {
      let done = 0;
      let settled = false;
      const finish = (): void => {
        if (settled) return;
        settled = true;
        resolve(mergedNow());
      };
      // 某个平台卡住时最多等 4.5 秒，先把已回来的结果给出去
      const timer = window.setTimeout(() => {
        if (settled) return;
        finish();
      }, 4500);
      targets.forEach((source, index) => {
        void searchOnline(source, keyword, perSource)
          .then((result) => {
            lists[index] = result.tracks;
          })
          .catch((err) => {
            console.warn('[app] search failed', source, err);
          })
          .finally(() => {
            done += 1;
            if (settled) return;
            if (done < targets.length) onUpdate(mergedNow(), targets.length - done);
            if (done === targets.length) {
              window.clearTimeout(timer);
              finish();
            }
          });
      });
    });
  }

  /** 边打边搜：无需确认，按优先级展示前 10 首。 */
  private async runSearchPreview(): Promise<void> {
    if (searchController.isOverlayOpen()) return;
    const keyword = this.searchInput.value.trim();
    if (!keyword) return;
    const seq = ++this.searchSeq;
    this.searchNote.textContent = '搜索中…';
    this.searchList.textContent = '';
    const merged = await this.searchStream(keyword, 10, (partial, pending) => {
      if (seq !== this.searchSeq) return;
      this.renderSearchPreview(partial.slice(0, 10), pending);
    });
    if (seq !== this.searchSeq) return;
    this.renderSearchPreview(merged.slice(0, 10), 0);
  }

  /** 渐进渲染搜索预览：哪个平台先回来就先显示哪一批，不再等全部平台。 */
  private renderSearchPreview(preview: OnlineTrack[], pending: number): void {
    this.searchList.textContent = '';
    if (preview.length === 0) {
      this.searchNote.textContent = pending > 0 ? '搜索中…' : '歌曲速览为空 · 按 Enter 分类搜索';
      if (pending === 0) this.searchList.append(h('div', { class: 'search-empty', text: '换关键词，或按 Enter 搜索歌手与歌单' }));
      return;
    }
    this.searchNote.textContent =
      pending > 0
        ? `已显示 ${preview.length} 首 · 其余平台加载中…`
        : `歌曲速览前 ${preview.length} 首 · Enter 分类搜索`;
    preview.forEach((track, index) => {
      this.searchList.append(
        this.trackRow(track, preview, index, {
          badge: true,
          onPlay: () => this.closeSearchDock(),
        }),
      );
    });
  }

  /** 确认（Enter / 分类搜索）：打开可自由切换歌曲 / 歌手 / 歌单的搜索页。 */
  private async commitSearch(): Promise<void> {
    const keyword = this.searchInput.value.trim();
    if (!keyword) {
      toast('先输入要搜索的歌曲、歌手或歌单');
      return;
    }
    window.clearTimeout(this.searchTimer);
    this.searchSeq += 1;
    recordSearch(keyword);
    if (typeof searchController !== 'undefined' && searchController.isOverlayOpen()) {
      // 搜索页或详情页已打开：就地更新当前分类，保留用户所在 tab。
      searchController.setSource(this.searchSource);
      searchController.submitSearch(keyword);
    } else {
      // 独立单测会脱离模块编译此方法，此时没有注入 searchController，保留旧的速览开合契约。
      if (typeof searchController === 'undefined') this.closeSearchDock();
      openSearchOverlay(keyword, 'songs', this.searchSource);
    }
    // 浮层接管时保持顶栏搜索框展开并聚焦；页面内不再绘制第二个搜索框。
    if (typeof searchController !== 'undefined') this.openSearchDock();
  }

  /** 搜索结果收藏状态预取（各平台合并成一次批量请求）。 */
  private async prefetchSearchLiked(tracks: OnlineTrack[]): Promise<void> {
    const groups = new Map<string, string[]>();
    tracks.forEach((track) => {
      if (track.source === 'local') return;
      const list = groups.get(track.source) ?? [];
      list.push(track.id);
      groups.set(track.source, list);
    });
    if (groups.size === 0) return;
    let changed = false;
    await Promise.all(
      Array.from(groups.entries()).map(async ([source, ids]) => {
        try {
          const result = await checkLikedMany(source as OnlineSource, ids.slice(0, 60));
          Object.entries(result).forEach(([id, liked]) => {
            this.searchLiked.set(`${source}:${id}`, liked);
            changed = true;
          });
        } catch (err) {
          console.warn('[app] checkLikedMany failed', source, err);
        }
      }),
    );
    if (changed && !this.wallHost.classList.contains('is-hidden')) this.syncSearchLiked();
  }

  /**
   * 下载一首在线歌曲：先弹音质选择浮层（标准 / 高品质 / 无损），选完再统一走下载队列。
   * anchor 是触发按钮，用它的位置摆放浮层；本轮选择只对这一次生效，不改设置。
   */
  private beginDownload(track: OnlineTrack, anchor?: HTMLElement): void {
    if (track.source === 'local') {
      toast('本地歌曲不需要下载');
      return;
    }
    const defaultQuality = getSettings().downloads?.quality ?? 'high';
    openQualityPicker({
      anchor: anchor ?? null,
      title: track.title,
      artist: track.artist,
      defaultQuality,
      onPick: (quality) => {
        if (anchor && anchor.isConnected) {
          anchor.classList.add('is-busy');
          window.setTimeout(() => anchor.classList.remove('is-busy'), 1600);
        }
        void beginQueueDownload(track, quality);
      },
    });
  }

  /**
   * 播放条下载按钮：先弹小菜单，提供「下载当前歌曲」（继续走音质选择）与「打开下载队列」。
   * 没有正在播放的歌曲时，菜单里下载项置灰，仍可打开队列。
   */
  private openPlaybarDownloadMenu(anchor: HTMLElement): void {
    const track = playerState().track;
    openDownloadMenu({
      anchor,
      track: track ? { title: track.title, artist: track.artist, local: track.source === 'local' } : null,
      onDownloadTrack: () => {
        const current = playerState().track;
        if (!current || current.source === 'local') return;
        this.beginDownload(current, anchor);
      },
      onOpenQueue: () => openDownloadPanel(),
    });
  }

  /** 搜索结果行：封面 + 歌名/作者 + VIP + 平台角标 + 下载 + 收藏。 */
  private buildSearchList(tracks: OnlineTrack[]): HTMLDivElement {
    const list = h('div', { class: 'track-list' });
    if (tracks.length === 0) {
      list.append(h('div', { class: 'wall-empty', text: '没有找到相关歌曲' }));
      return list;
    }
    // 保留统一入场引擎会用到的全部目标，超出的行和后续分页分帧追加。
    this.appendTrackRows(list, tracks, MAX_TARGETS);
    return list;
  }

  private appendTrackRows(list: HTMLElement, tracks: OnlineTrack[], firstBatch = 32): void {
    // 点击始终按完整队列的绝对下标播放。分页到达时沿用同一条追加任务，避免交错。
    if (this.pendingLists.has(list)) return;
    let cursor = list.childElementCount;
    const append = (limit: number): void => {
      const end = Math.min(tracks.length, cursor + limit);
      const state = playerState();
      const fragment = document.createDocumentFragment();
      for (; cursor < end; cursor++) {
        fragment.append(this.buildTrackRow(tracks, cursor, state));
      }
      list.append(fragment);
      if (cursor < tracks.length) {
        this.pendingLists.add(list);
        requestAnimationFrame(() => {
          if (list.isConnected) append(32);
          else this.pendingLists.delete(list);
        });
      } else {
        this.pendingLists.delete(list);
      }
    };
    append(firstBatch);
  }

  private buildTrackRow(tracks: OnlineTrack[], index: number, state: PlayerState): HTMLDivElement {
    const current = state.track;
    const track = tracks[index]!;
    const key = `${track.source}:${track.id}`;
    const isLocalTrack = track.source === 'local';
    const isCurrent = !!current && current.id === track.id && current.source === track.source;
    if (isCurrent && !isLocalTrack) this.searchLiked.set(key, state.liked);
    // 本地收藏独立存在 localStorage；在线收藏看 searchLiked 缓存。
    const liked = isLocalTrack
      ? isLocalLiked(track)
      : this.wall.kind === 'liked'
        ? this.searchLiked.get(key) !== false
        : this.searchLiked.get(key) === true;
    const likeBtn = h('button', {
      class: `track-like${liked ? ' is-liked' : ''}`,
      title: liked ? '取消收藏' : '收藏到「我喜欢的音乐」',
      'data-track-key': key,
    });
    likeBtn.append(icon(liked ? 'heartFill' : 'heart', 17));
    if (isLocalTrack) {
      likeBtn.title = liked ? '取消本地收藏' : '收藏到本地「我喜欢的音乐」';
      likeBtn.addEventListener('click', (event) => {
        event.stopPropagation();
        const now = toggleLocalLike(track);
        likeBtn.classList.toggle('is-liked', now);
        likeBtn.title = now ? '取消本地收藏' : '收藏到本地「我喜欢的音乐」';
        likeBtn.replaceChildren(icon(now ? 'heartFill' : 'heart', 17));
        toast(now ? '已收藏到本地「我喜欢的音乐」' : '已取消本地收藏');
      });
    } else {
      likeBtn.addEventListener('click', (event) => {
        event.stopPropagation();
        void this.toggleSearchLiked(track, likeBtn);
      });
    }
    const localRow = this.wall.kind === 'local' || isLocalTrack;
    const action = h('button', {
      class: localRow ? 'track-more' : 'track-download',
      type: 'button',
      title: localRow ? '更多操作' : '下载到本地',
      'data-track-key': key,
    });
    action.append(icon(localRow ? 'more' : 'download', 17));
    action.addEventListener('click', (event) => {
      event.stopPropagation();
      if (localRow) this.openLocalTrackActions(track);
      else this.beginDownload(track, action);
    });
    const infoBtn = h('button', {
      class: 'track-info',
      type: 'button',
      title: '歌曲信息',
      'data-track-key': key,
    });
    infoBtn.append(icon('info', 17));
    infoBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      this.openTrackInfo(track, row);
    });

    // 封面：与海报网格同一套补图逻辑——没有内嵌封面时先去线上找一张，
    // 找到后再回填，避免横条视图停在程序化渐变占位图上（网格会补、横条不补的 bug）。
    const coverImg = h('img', { src: onlineArtwork(track, 120), loading: 'lazy', decoding: 'async' });
    // D-46：曲库/下载混合列表同样按可见行补图，避免扫描完整目录后一次性请求全部封面。
    if (!track.cover) observePosterCover(coverImg, track);

    const row = h(
      'div',
      {
        class: `track-row${isCurrent ? ' is-current' : ''}`,
        title: `${track.title} — ${track.artist}`,
        'data-track-key': key,
        ...(track.artistId ? { 'data-artist-id': track.artistId } : {}),
      },
      h('div', { class: 'track-index', text: String(index + 1).padStart(2, '0') }),
      h('div', { class: 'track-cover' }, coverImg),
      h(
        'div',
        { class: 'track-body' },
        h(
          'div',
          { class: 'track-title-line' },
          h('span', { class: 'track-title', text: track.title }),
          track.vip === true ? h('span', { class: 'track-vip', text: 'VIP' }) : null,
          track.vip !== true && track.playable === false
            ? h('span', { class: 'track-vip is-muted', text: '暂不可播' })
            : null,
        ),
        artistLine('div', 'track-artist', track),
      ),
      this.sourceTag(track.source),
      h('div', { class: 'track-dur', text: track.durationMs > 0 ? fmtTime(track.durationMs) : '--:--' }),
      infoBtn,
      localRow ? likeBtn : action,
      localRow ? action : likeBtn,
    );
    row.addEventListener('click', () => this.playWithPreviewHandoff(tracks, index));
    return row;
  }

  /** 把一首/多首本地曲目移到回收站（带二次确认）。 */
  private confirmDeleteLocal(tracks: OnlineTrack[]): void {
    const rels = tracks.map((track) => relOf(track)).filter((rel): rel is string => Boolean(rel));
    if (rels.length === 0) {
      toast('找不到要删除的文件', 'error');
      return;
    }
    const label = tracks.length === 1 ? `「${tracks[0].title}」` : `${tracks.length} 首歌曲`;
    void confirmDialog({
      title: '移到回收站',
      message: `把${label}移到回收站？`,
      detail: '文件会连同同名歌词与封面信息一起移入 Windows 回收站，可以随时还原。',
      confirmText: '移到回收站',
      tone: 'danger',
    }).then((ok) => {
      if (ok) deleteLocalTracks(rels);
    });
  }

  /** 本地曲目「更多操作」面板：标签 / 歌单 / 文件夹 / 回收站。 */
  private openLocalTrackActions(track: OnlineTrack): void {
    const key = trackKeyOfTrack(track);
    this.openSheet('歌曲操作', (body) => {
      body.append(
        h(
          'div',
          { class: 'local-sheet-meta' },
          h('div', { class: 'row-name', text: track.title }),
          h('div', { class: 'row-artist', text: track.artist || '未知歌手' }),
        ),
      );
      const list = h('div', { class: 'list local-sheet-actions' });
      const action = (label: string, iconName: string, hint: string, onClick: () => void): HTMLElement => {
        const row = h(
          'button',
          { class: 'row local-sheet-action', type: 'button' },
          h('div', { class: 'row-cover local-sheet-icon' }, icon(iconName, 18)),
          h(
            'div',
            { class: 'row-meta' },
            h('div', { class: 'row-name', text: label }),
            h('div', { class: 'row-artist', text: hint }),
          ),
        );
        row.addEventListener('click', () => {
          this.sheet?.close();
          onClick();
        });
        return row;
      };
      const liked = isLocalLiked(track);
      list.append(
        action(liked ? '取消本地收藏' : '收藏到本地「我喜欢的音乐」', liked ? 'heartFill' : 'heart', '只保存在本机，不写入账号', () => {
          const now = toggleLocalLike(track);
          this.syncLocalLikeButtons(track, now);
          toast(now ? '已收藏到本地「我喜欢的音乐」' : '已取消本地收藏');
        }),
        action('编辑歌曲标签', 'music', '标题 / 歌手 / 专辑 / 年份，写入文件', () => {
          openTagEditor(track, () => {
            void initLocalLibrary();
          });
        }),
        action('添加到歌单', 'list', '加入本地歌单，可拖动排序', () => {
          if (!key) {
            toast('找不到本地文件', 'error');
            return;
          }
          this.openLocalPlaylistPicker(track);
        }),
        action('在文件夹中显示', 'folder', '打开文件所在目录', () => revealLocalTrack(track)),
        action('移到回收站', 'trash', '可随时从回收站还原', () => this.confirmDeleteLocal([track])),
      );
      body.append(list);
    });
  }

  /** 本地收藏状态变化后，同步当前页面上这首歌的所有红心按钮。 */
  private syncLocalLikeButtons(track: OnlineTrack, liked: boolean): void {
    const key = trackKeyOfTrack(track);
    if (!key) return;
    this.root.querySelectorAll<HTMLButtonElement>('.track-like[data-track-key]').forEach((button) => {
      if (button.dataset.trackKey !== key) return;
      button.classList.toggle('is-liked', liked);
      button.title = liked ? '取消本地收藏' : '收藏到本地「我喜欢的音乐」';
      button.replaceChildren(icon(liked ? 'heartFill' : 'heart', 17));
    });
  }

  /** 把本地曲目加入某个本地歌单（或现场新建一个）。 */
  private openLocalPlaylistPicker(track: OnlineTrack): void {
    const key = trackKeyOfTrack(track);
    if (!key) {
      toast('找不到本地文件', 'error');
      return;
    }
    this.openSheet('添加到歌单', (body) => {
      const render = (): void => {
        body.textContent = '';
        const playlists = listPlaylists();
        const list = h('div', { class: 'list' });
        playlists.forEach((playlist) => {
          const has = playlist.trackKeys.includes(key);
          const row = h(
            'button',
            { class: 'row', type: 'button', title: playlist.name },
            h('div', { class: 'row-cover local-sheet-icon' }, icon('list', 18)),
            h(
              'div',
              { class: 'row-meta' },
              h('div', { class: 'row-name', text: playlist.name }),
              h('div', { class: 'row-artist', text: `${playlist.trackKeys.length} 首 · 本地` }),
            ),
            h('div', { class: 'row-dur', text: has ? '已在' : '' }),
          );
          row.addEventListener('click', () => {
            if (has) {
              toast('这首歌已经在歌单里');
              return;
            }
            addTracksToPlaylist(playlist.id, [key]);
            toast(`已添加到「${playlist.name}」`);
            render();
          });
          list.append(row);
        });
        if (playlists.length === 0) {
          body.append(h('div', { class: 'empty', text: '还没有本地歌单，在下面新建一个' }));
        }
        body.append(list);
        const input = h('input', {
          class: 'search-input local-playlist-name',
          type: 'text',
          placeholder: '新歌单名称',
          maxlength: '60',
        });
        const createBtn = h('button', { class: 'btn is-primary', type: 'button', text: '新建并添加' });
        const create = (): void => {
          const name = input.value.trim();
          if (!name) {
            toast('先输入歌单名称');
            return;
          }
          try {
            const playlist = createPlaylist(name, [key]);
            toast(`已创建「${playlist.name}」并加入 1 首`);
            render();
          } catch (err) {
            toast(err instanceof Error ? err.message : '创建歌单失败', 'error');
          }
        };
        createBtn.addEventListener('click', create);
        input.addEventListener('keydown', (event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            create();
          }
        });
        body.append(h('div', { class: 'local-playlist-create' }, input, createBtn));
      };
      render();
    });
  }

  /** 打开本地歌单墙（曲库页的播放列表视图，复用本地行样式与更多操作）。 */
  private openLocalPlaylistWall(id: string): void {
    const playlist = listPlaylists().find((item) => item.id === id);
    if (!playlist) {
      toast('歌单不存在', 'error');
      return;
    }
    this.beginWallPage();
    const tracks = tracksOfKeys(playlist.trackKeys);
    this.setRailActive('playlist');
    this.localArtistFilter = null;
    this.wallPager = null;
    this.wall = {
      kind: 'playlist',
      title: playlist.name,
      subtitle: `本地歌单 · ${tracks.length} 首 · 拖动可排序`,
      tracks,
      playlistId: id,
      playlistKey: `local:${id}`,
    };
    this.renderWall();
    if (tracks.length === 0) {
      // 空歌单直接打开「添加歌曲」，避免新歌单页面一片空白、不知道怎么加歌。
      this.openPlaylistAddSheet(id);
    }
  }

  /** 从本地曲库挑选歌曲加入指定本地歌单（歌单墙「添加歌曲」入口）。 */
  private openPlaylistAddSheet(playlistId: string): void {
    const initial = getPlaylist(playlistId);
    if (!initial) {
      toast('歌单不存在', 'error');
      return;
    }
    this.openSheet(`添加歌曲到「${initial.name}」`, (body) => {
      const search = h('input', { class: 'search-input', type: 'text', placeholder: '搜索本地歌曲（歌名 / 歌手）' });
      const hint = h('div', { class: 'field-hint', text: '点击歌曲即可加入，可连续添加；已在歌单里的歌曲不会重复出现。' });
      const list = h('div', { class: 'list' });
      const render = (): void => {
        const playlist = getPlaylist(playlistId);
        if (!playlist) return;
        const query = search.value.trim().toLowerCase();
        const inPlaylist = new Set(playlist.trackKeys);
        const all = localTracks();
        const matches = all.filter((track) => {
          const key = trackKeyOfTrack(track);
          if (!key || inPlaylist.has(key)) return false;
          if (!query) return true;
          return `${track.title} ${track.artist}`.toLowerCase().includes(query);
        });
        list.textContent = '';
        if (matches.length === 0) {
          list.append(
            h('div', {
              class: 'empty',
              text:
                all.length === 0
                  ? '本地曲库还没有歌曲，先去「本地曲库」选择音乐文件夹'
                  : '没有可添加的歌曲（都已在歌单里，或与搜索词不匹配）',
            }),
          );
        }
        matches.forEach((track) => {
          const key = trackKeyOfTrack(track);
          const row = h(
            'button',
            { class: 'row', type: 'button', title: `把「${track.title}」加入歌单` },
            h('div', { class: 'row-cover' }, h('img', { src: onlineArtwork(track, 120), loading: 'lazy' })),
            h(
              'div',
              { class: 'row-meta' },
              h('div', { class: 'row-name', text: track.title }),
              h('div', { class: 'row-artist', text: track.artist }),
            ),
            h('div', { class: 'row-dur' }, icon('plus', 16)),
          );
          row.addEventListener('click', () => {
            if (!key) return;
            try {
              const added = addTracksToPlaylist(playlistId, [key]);
              toast(added > 0 ? `已加入「${playlist.name}」` : '这首歌已经在歌单里');
            } catch (err) {
              toast(err instanceof Error ? err.message : '添加失败', 'error');
            }
            this.refreshLocalPlaylistWall(playlistId);
            render();
          });
          list.append(row);
        });
      };
      search.addEventListener('input', render);
      body.append(search, hint, list);
      render();
    });
  }

  /** 歌单内容变化后刷新歌单墙（仅当当前页面就是这个歌单）。 */
  private refreshLocalPlaylistWall(playlistId: string): void {
    if (this.wall.kind !== 'playlist' || this.wall.playlistId !== playlistId) return;
    const playlist = getPlaylist(playlistId);
    if (!playlist) return;
    const tracks = tracksOfKeys(playlist.trackKeys);
    this.wall = { ...this.wall, title: playlist.name, subtitle: `本地歌单 · ${tracks.length} 首 · 拖动可排序`, tracks };
    this.renderWall(true);
  }

  /** 收藏 / 取消收藏（乐观更新，失败回滚）。 */
  private async toggleSearchLiked(track: OnlineTrack, button: HTMLButtonElement): Promise<void> {
    const key = `${track.source}:${track.id}`;
    if (this.searchLikeBusy.has(key)) return;
    const wasLiked = this.searchLiked.get(key) === true;
    const next = !wasLiked;
    this.searchLikeBusy.add(key);
    this.applyLikeVisual(track, next, button);
    try {
      if (next) await addLikedTrack(track.source, track.id, { title: track.title, artist: track.artist });
      else await removeLikedTrack(track.source, track.id);
      this.searchLiked.set(key, next);
      this.likedCache.clear();
      toast(next ? '已收藏到「我喜欢的音乐」' : '已取消收藏');
    } catch (err) {
      console.warn('[app] toggle like failed', err);
      this.applyLikeVisual(track, wasLiked, button);
      toast(err instanceof Error ? err.message : '收藏状态更新失败', 'error');
    } finally {
      this.searchLikeBusy.delete(key);
    }
  }

  /** 收藏状态变化后：同步搜索列表红心、清喜欢缓存、刷新喜欢墙面。 */
  private afterLikedChange(liked: boolean): void {
    const track = playerState().track;
    if (!track) return;
    const key = `${track.source}:${track.id}`;
    if (this.searchLiked.has(key)) this.searchLiked.set(key, liked);
    this.likedCache.clear();
    if (this.wall.kind === 'search') this.syncSearchLiked();
    // 只有「此刻正停在喜欢墙」时才刷新它；否则像首页/歌单里点红心会自动跳页（反馈的 bug）。
    const wallVisible = !this.wallHost.classList.contains('is-hidden');
    if (this.wall.kind === 'liked' && wallVisible) {
      // 就地增删这一首即可——重新 showLiked() 会先渲染「同步中」再渲染结果，看起来像刷新两次。
      const tracks = this.wall.tracks.slice();
      const index = tracks.findIndex((item) => item.source === track.source && item.id === track.id);
      if (liked && index < 0) tracks.unshift(track);
      if (!liked && index >= 0) tracks.splice(index, 1);
      const label = this.likedMode === 'all' ? '多平台融合' : SOURCE_LABEL[this.likedMode];
      const countText = this.likedMode === 'all' ? `${label} · 融合 · ${tracks.length} 首` : `${label} · ${tracks.length} 首`;
      this.wall = { kind: 'liked', title: '我喜欢的音乐', subtitle: countText, tracks };
      this.renderWall(true);
    }
  }

  private applyLikeVisual(track: OnlineTrack, liked: boolean, button: HTMLButtonElement): void {
    const key = `${track.source}:${track.id}`;
    this.searchLiked.set(key, liked);
    if (button.classList.contains('is-liked') === liked) return;
    button.classList.toggle('is-liked', liked);
    button.title = liked ? '取消收藏' : '收藏到「我喜欢的音乐」';
    button.textContent = '';
    button.append(icon(liked ? 'heartFill' : 'heart', 17));
  }

  /** 收藏状态到位后刷新已渲染的收藏按钮。 */
  private syncSearchLiked(): void {
    this.wallHost.querySelectorAll<HTMLButtonElement>('.track-like').forEach((button) => {
      const key = button.dataset.trackKey ?? '';
      if (key.startsWith('local:')) return;
      const liked =
        this.wall.kind === 'liked'
          ? this.searchLiked.get(key) !== false
          : this.searchLiked.get(key) === true;
      if (button.classList.contains('is-liked') === liked) return;
      button.classList.toggle('is-liked', liked);
      button.title = liked ? '取消收藏' : '收藏到「我喜欢的音乐」';
      button.textContent = '';
      button.append(icon(liked ? 'heartFill' : 'heart', 17));
    });
  }

  /** 统一开关控件：白底金色双段胶囊（关 / 开），与快捷设置 tab 的选中样式一致。 */
  private pillSwitch(
    value: boolean,
    onChange: (next: boolean) => void,
  ): { root: HTMLDivElement; setValue: (next: boolean) => void } {
    // 统一开关内核（switchControl.ts）：结构仍是 .pill-switch + 两枚 .pill-switch-btn + 滑块，
    // 滑块动画 / aria-pressed / 禁用 / 键盘全部交给共享实现。
    const control = createSwitch({ value, onChange });
    // 旧签名里的 setValue 只负责回显状态、不触发 onChange（避免程序化同步时又写一次设置）。
    return { root: control.root, setValue: (next: boolean) => control.setValue(next, { silent: true }) };
  }

  /* ------------------------------------------------------------------ */
  /* 开发者选项                                                          */
  /* ------------------------------------------------------------------ */

  private readDevFlag(key: string): boolean {
    try {
      return window.localStorage.getItem(key) === '1';
    } catch {
      return false;
    }
  }

  private writeDevFlag(key: string, on: boolean): void {
    try {
      if (on) window.localStorage.setItem(key, '1');
      else window.localStorage.removeItem(key);
    } catch {
      // 浏览器隐私模式 / 配额异常时静默降级：只在本次会话生效。
    }
  }

  /** 读取本机调试开关并同步 HUD / 描边。构造时调用一次，设置页里改开关时立即调用。 */
  private applyDevPrefs(): void {
    this.devFpsOn = this.readDevFlag(DEV_FPS_KEY);
    this.devLayoutOn = this.readDevFlag(DEV_LAYOUT_KEY);
    this.devMixHudOn = this.readDevFlag(DEV_MIXHUD_KEY);
    this.root.classList.toggle('is-debug-layout', this.devLayoutOn);
    this.syncDevHud();
    this.syncMixHud();
  }

  /**
   * 混音实时浮层：把 `crossfadeLiveSnapshot()` 的每个量画成条。
   *
   * 与 FPS 浮层分开的原因是两者的生命周期语义不同：FPS 是「一直开着看」，
   * 这个只在排查过渡时开几首，且要能拖动/收起 —— 单独一个模块（`mixHud.ts`）比
   * 塞进 app.ts 更省心，也让快照读取与渲染各自可测。
   */
  private syncMixHud(): void {
    if (!this.devMixHudOn) {
      // 关浮层就整块销毁：只 stop() 会让 stemLive 的 33 ms 轮询与静音状态留在后台。
      this.devMixHud?.stop();
      this.devMixHud?.dispose();
      this.devMixHud = null;
      return;
    }
    if (!this.devMixHud) {
      this.devMixHud = createMixHud();
      this.root.append(this.devMixHud.root);
    }
    this.devMixHud.start();
  }

  /** FPS 浮层：rAF 计数，每 500ms 刷新一次；关闭时停止循环并隐藏节点。 */
  private syncDevHud(): void {
    if (!this.devFpsOn) {
      if (this.devFpsRaf) {
        window.cancelAnimationFrame(this.devFpsRaf);
        this.devFpsRaf = 0;
      }
      if (this.devHud) this.devHud.hidden = true;
      return;
    }
    if (!this.devHud) {
      this.devHudFps = h('span', { class: 'dev-hud-fps', text: '-- FPS' });
      this.devHudInfo = h('span', { class: 'dev-hud-item' });
      this.devHud = h(
        'div',
        { class: 'dev-hud', 'aria-hidden': 'true' },
        this.devHudFps,
        h('span', { class: 'dev-hud-sep' }),
        this.devHudInfo,
      );
      this.root.append(this.devHud);
    }
    this.devHud.hidden = false;
    if (this.devFpsRaf) return;
    this.devFpsFrames = 0;
    this.devFpsSince = performance.now();
    const tick = (now: number): void => {
      this.devFpsFrames += 1;
      const elapsed = now - this.devFpsSince;
      if (elapsed >= 500) {
        const fps = Math.round((this.devFpsFrames * 1000) / elapsed);
        if (this.devHudFps) {
          this.devHudFps.textContent = `${fps} FPS`;
          this.devHudFps.classList.toggle('is-low', fps < 45);
        }
        if (this.devHudInfo) {
          this.devHudInfo.textContent = `${window.innerWidth}×${window.innerHeight} · DPR ${window.devicePixelRatio} · 缓存 ${formatBytes(measureLocalCache().bytes)}`;
        }
        this.devFpsFrames = 0;
        this.devFpsSince = now;
      }
      this.devFpsRaf = window.requestAnimationFrame(tick);
    };
    this.devFpsRaf = window.requestAnimationFrame(tick);
  }

  /** destroy 时停掉 HUD 循环并移除节点。 */
  private stopDevHud(): void {
    if (this.devFpsRaf) {
      window.cancelAnimationFrame(this.devFpsRaf);
      this.devFpsRaf = 0;
    }
    this.devHud?.remove();
    this.devHud = null;
    this.devHudFps = null;
    this.devHudInfo = null;
    this.devMixHud?.dispose();
    this.devMixHud = null;
  }

  private writeHostLog(): void {
    const usage = measureLocalCache();
    const line = [
      `[web] 诊断 ${new Date().toISOString()}`,
      `version=${updateSnapshot().currentVersion || 'unknown'}`,
      `window=${window.innerWidth}x${window.innerHeight}@${window.devicePixelRatio}`,
      `host=${hostAvailable() ? 'connected' : 'browser'}`,
      `mini=${this.miniMode ? 'on' : 'off'}`,
      `cache=${formatBytes(usage.bytes)}/${readCacheLimitMb()}MB`,
      `fps=${this.devFpsOn ? 'on' : 'off'} layout=${this.devLayoutOn ? 'on' : 'off'} mixhud=${this.devMixHudOn ? 'on' : 'off'}`,
      `ua=${navigator.userAgent}`,
    ].join(' · ');
    host.log('info', line);
    toast('已写入宿主日志');
  }

  /** 宿主目录能力：设置页「存储 → 缓存位置」「开发者选项」共用（/api/host/*）。 */
  private async openHostFolder(target: 'data' | 'logs' | 'cache'): Promise<void> {
    try {
      await api<{ ok: boolean }>('/api/host/reveal', {}, 8000, 'POST', { target });
    } catch (error) {
      toast(error instanceof Error ? error.message : '宿主未提供该目录接口');
    }
  }

  private async openHostDevTools(): Promise<void> {
    try {
      await api<{ ok: boolean }>('/api/host/devtools', {}, 8000, 'POST');
      toast('已打开 DevTools（关闭窗口后恢复原状）');
    } catch (error) {
      toast(error instanceof Error ? error.message : '宿主未提供 DevTools 接口');
    }
  }

  private async fillHostPaths(target: HTMLElement): Promise<void> {
    try {
      const paths = await api<{ dataDir: string; logsDir: string; cacheDir: string }>('/api/host/paths', {}, 8000);
      const dir = paths.dataDir || '';
      target.textContent = dir || '宿主未返回路径';
      target.dataset.dataDir = dir;
      target.dataset.logsDir = paths.logsDir || '';
      target.dataset.cacheDir = paths.cacheDir || '';
    } catch {
      target.textContent = '宿主未提供路径接口';
      delete target.dataset.dataDir;
    }
  }

  private diagnosticsPayload(): Record<string, unknown> {
    const usage = measureLocalCache();
    const playback = playerState();
    return {
      app: 'Zilux2',
      kind: 'zilux2-diagnostics',
      version: 1,
      exportedAt: new Date().toISOString(),
      build: { version: updateSnapshot().currentVersion, mode: import.meta.env.MODE },
      window: {
        width: window.innerWidth,
        height: window.innerHeight,
        dpr: window.devicePixelRatio,
        screenWidth: window.screen.width,
        screenHeight: window.screen.height,
      },
      navigator: { userAgent: navigator.userAgent, language: navigator.language, platform: navigator.platform },
      hostAvailable: hostAvailable(),
      miniMode: this.miniMode,
      settings: getSettings(),
      cache: {
        limitMb: readCacheLimitMb(),
        bytes: usage.bytes,
        available: usage.available,
        entries: usage.entries,
      },
      player: {
        playing: playback.playing,
        loading: playback.loading,
        positionMs: Math.round(playback.positionMs),
        loadedMs: Math.round(playback.loadedMs),
        durationMs: Math.round(playback.durationMs),
        rate: playback.rate,
        mode: playback.mode,
        transitioning: playback.transitioning,
        transitionProgress: Number(playback.transitionProgress.toFixed(3)),
        queueLength: playback.queue.length,
        index: playback.index,
        streamQuality: playback.streamQuality,
        track: playback.track ? `${playback.track.source}/${playback.track.id}` : '',
      },
      audio: {
        tap: audioTapState(),
        native: nativeOutputHealth(),
      },
      perf: (window as unknown as { __zilux2Perf?: unknown }).__zilux2Perf ?? null,
      developer: { fps: this.devFpsOn, layoutOutline: this.devLayoutOn },
    };
  }

  private diagnosticsSummary(): string {
    const data = this.diagnosticsPayload() as {
      build: { version: string; mode: string };
      window: { width: number; height: number; dpr: number };
      hostAvailable: boolean;
      miniMode: boolean;
      player: Record<string, unknown>;
      audio: { tap: Record<string, unknown>; native: Record<string, unknown> };
      cache: { bytes: number; entries: number; limitMb: number };
      perf: unknown;
    };
    return [
      `Zilux2 ${data.build.version} (${data.build.mode})`,
      `window ${data.window.width}x${data.window.height} @${data.window.dpr}x | host=${data.hostAvailable} mini=${data.miniMode}`,
      `player ${JSON.stringify(data.player)}`,
      `audioTap ${JSON.stringify(data.audio.tap)}`,
      `native ${JSON.stringify(data.audio.native)}`,
      `cache ${data.cache.bytes}B / ${data.cache.limitMb}MB entries=${data.cache.entries}`,
      `perf ${JSON.stringify(data.perf)}`,
    ].join('\n');
  }

  private exportDiagnostics(): void {
    const payload = this.diagnosticsPayload();
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const link = h('a', { href: url, download: `zilux2-diagnostics-${stamp}.json` });
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
    toast('诊断信息已导出');
  }

  /** 设置页「开发者选项」：只放纯前端已能实现的调试能力；需要宿主接口的在末尾注明。 */
  private buildDeveloperSection(
    section: (title: string, ...children: HTMLElement[]) => HTMLElement,
  ): HTMLElement {
    const devToggle = (
      label: string,
      hint: string,
      value: boolean,
      onChange: (next: boolean) => void,
    ): HTMLDivElement => {
      const sw = this.pillSwitch(value, onChange);
      sw.root.classList.add('set-switch');
      return h(
        'div',
        { class: 'field set-row' },
        h(
          'div',
          { class: 'set-row-main' },
          h('div', { class: 'field-label set-row-label', text: label }),
          h('div', { class: 'field-hint set-row-hint', text: hint }),
        ),
        h('div', { class: 'set-row-control' }, sw.root),
      );
    };

    const runtime = h('div', { class: 'set-kv-list' });
    const paintRuntime = (): void => {
      runtime.textContent = '';
      const rows: Array<[string, string]> = [
        ['版本', updateSnapshot().currentVersion || '未知'],
        ['窗口', `${window.innerWidth} × ${window.innerHeight} @ ${window.devicePixelRatio}x`],
        ['宿主', hostAvailable() ? '已连接' : '浏览器预览'],
        ['缓存', formatBytes(measureLocalCache().bytes)],
      ];
      for (const [key, value] of rows) {
        runtime.append(
          h(
            'div',
            { class: 'set-kv' },
            h('span', { class: 'set-kv-key', text: key }),
            h('span', { class: 'set-kv-value', text: value, title: value }),
          ),
        );
      }
    };
    paintRuntime();
    const onResize = (): void => paintRuntime();
    window.addEventListener('resize', onResize);
    this.sheetScope?.add(() => window.removeEventListener('resize', onResize));

    const fpsRow = devToggle(
      '显示 FPS 浮层',
      '右下角显示实时帧率、窗口尺寸与缓存占用，用于排查动画掉帧。',
      this.devFpsOn,
      (next) => {
        this.devFpsOn = next;
        this.writeDevFlag(DEV_FPS_KEY, next);
        this.syncDevHud();
        toast(next ? '已显示 FPS 浮层' : '已隐藏 FPS 浮层');
      },
    );
    const layoutRow = devToggle(
      '布局描边',
      '给顶栏、首页卡片、播放条与设置面板加描边，直观看到网格留白与溢出问题。',
      this.devLayoutOn,
      (next) => {
        this.devLayoutOn = next;
        this.writeDevFlag(DEV_LAYOUT_KEY, next);
        this.root.classList.toggle('is-debug-layout', next);
        toast(next ? '已开启布局描边' : '已关闭布局描边');
      },
    );

    const mixHudRow = devToggle(
      '混音实时浮层',
      '播放时开一个可拖动的透明面板：A/B 两侧的 BPM、调性、小节、拍相，人声/鼓/低音活动度，'
        + '低频增益、分频点、扫频位置、人声让位深度、B 的播放速率与 PLL 拍相差，'
        + '以及本次的形态、低频换手窗口、结构桥接、质量门四项指标。只是读，不改任何音频参数。',
      this.devMixHudOn,
      (next) => {
        this.devMixHudOn = next;
        this.writeDevFlag(DEV_MIXHUD_KEY, next);
        this.syncMixHud();
        toast(next ? '已显示混音实时浮层' : '已隐藏混音实时浮层');
      },
    );

    const v3LabBtn = h('button', { class: 'btn btn-sm', type: 'button', text: '打开 V3 过渡台' });
    v3LabBtn.addEventListener('click', () => openV3MixLab());
    const v3LabRow = h(
      'div',
      { class: 'field set-row' },
      h(
        'div',
        { class: 'set-row-main' },
        h('div', { class: 'field-label set-row-label', text: 'V3 过渡可视化' }),
        h('div', {
          class: 'field-hint set-row-hint',
          text: '实时查看 A/B 两侧分轨的增益、滤波、声像、延迟/混响送出、音色匹配与手法曲线。'
            + '只读，不参与音频调度；默认不显示，只在过渡准备期间有数据。',
        }),
      ),
      h('div', { class: 'set-row-control' }, v3LabBtn),
    );

    const reloadBtn = h('button', { class: 'btn btn-sm', type: 'button', text: '强制重载页面' });
    reloadBtn.addEventListener('click', () => {
      void confirmDialog({
        title: '强制重载页面',
        message: '重新载入 Web 界面？',
        detail: '正在播放的歌曲会中断；本地库、设置与下载队列不受影响。',
        confirmText: '重载',
        tone: 'default',
        iconName: 'refresh',
      }).then((ok) => {
        if (ok) window.location.reload();
      });
    });
    const exportBtn = h('button', { class: 'btn btn-sm', type: 'button', text: '导出诊断信息' });
    exportBtn.addEventListener('click', () => this.exportDiagnostics());
    const logBtn = h('button', { class: 'btn btn-sm', type: 'button', text: '写入宿主日志' });
    logBtn.addEventListener('click', () => this.writeHostLog());

    const devtoolsBtn = h('button', { class: 'btn btn-sm', type: 'button', text: '打开 DevTools' });
    devtoolsBtn.addEventListener('click', () => void this.openHostDevTools());
    const logsBtn = h('button', { class: 'btn btn-sm', type: 'button', text: '打开日志目录' });
    logsBtn.addEventListener('click', () => void this.openHostFolder('logs'));
    const cacheDirBtn = h('button', { class: 'btn btn-sm', type: 'button', text: '打开缓存目录' });
    cacheDirBtn.addEventListener('click', () => void this.openHostFolder('cache'));

    const note = h(
      'div',
      { class: 'set-note' },
      h('div', { text: '以下入口由宿主 C# 侧提供；DevTools 只在点击时临时启用，关闭窗口后恢复。' }),
      h('div', { class: 'set-actions' }, devtoolsBtn, logsBtn, cacheDirBtn),
    );

    const copyContact = (text: string, label: string): void => {
      const legacyCopy = (value: string): boolean => {
        const area = document.createElement('textarea');
        area.value = value;
        area.setAttribute('readonly', '');
        area.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
        document.body.append(area);
        area.select();
        area.setSelectionRange(0, value.length);
        let ok = false;
        try {
          ok = document.execCommand('copy');
        } catch {
          ok = false;
        }
        area.remove();
        return ok;
      };
      const done = (): void => toast(`已复制${label}`);
      const fallback = (): void => {
        if (legacyCopy(text)) {
          done();
          return;
        }
        toast('复制失败', 'error');
      };
      const clipboard = navigator.clipboard;
      if (!clipboard?.writeText) {
        fallback();
        return;
      }
      void clipboard.writeText(text).then(done).catch(fallback);
    };
    const copyDiagBtn = h('button', { class: 'btn btn-sm', type: 'button', text: '复制诊断摘要' });
    copyDiagBtn.addEventListener('click', () => copyContact(this.diagnosticsSummary(), '诊断摘要'));
    const contactRow = (label: string, value: string, copyLabel: string): HTMLElement => {
      const copyBtn = h('button', { class: 'btn btn-sm', type: 'button', text: '复制' });
      copyBtn.addEventListener('click', () => copyContact(value, copyLabel));
      return h(
        'div',
        { class: 'set-contact-row' },
        h('span', { class: 'set-contact-label', text: label }),
        h('span', { class: 'set-contact-value', text: value, title: value }),
        h('div', { class: 'set-contact-actions' }, copyBtn),
      );
    };
    const feedbackTemplate = [
      '【Zilux2 使用反馈】',
      `版本：${updateSnapshot().currentVersion || '未知'}`,
      '反馈类型：Bug / 新功能建议',
      '遇到的情况：',
      '复现步骤（如果方便的话）：',
      '期望的效果：',
      '联系方式（可选）：',
      '不用写得很正式，按上面的内容简单说清楚就好，谢谢。',
    ].join('\n');
    const feedbackBtn = h('button', { class: 'btn btn-sm', type: 'button', text: '复制反馈模板' });
    feedbackBtn.addEventListener('click', () => copyContact(feedbackTemplate, '反馈模板'));
    const contact = h(
      'div',
      { class: 'field is-stacked set-contact' },
      h('div', { class: 'field-label set-row-label', text: '反馈与联系' }),
      h('div', {
        class: 'field-hint set-row-hint',
        text: '遇到 Bug 或有想要的功能，欢迎告诉我；如果方便，带上版本号、复现步骤和截图，会更容易定位。',
      }),
      h(
        'div',
        { class: 'set-contact-list' },
        contactRow('QQ', '1332977057', 'QQ'),
        contactRow('邮箱', '1332977057@qq.com', '邮箱'),
      ),
      h('div', { class: 'set-contact-foot' }, feedbackBtn),
      h('div', {
        class: 'field-hint set-row-hint',
        text: '不用写得很正式，按模板简单说清楚就好。',
      }),
    );

    return section(
      '开发者选项',
      h(
        'div',
        { class: 'field is-stacked' },
        h('div', { class: 'field-label set-row-label', text: '运行信息' }),
        h('div', { class: 'field-hint set-row-hint', text: '当前构建与运行环境，随设置页打开实时读取。' }),
        runtime,
      ),
      fpsRow,
      layoutRow,
      mixHudRow,
      v3LabRow,
      createSourceProbePanel(this.sheetScope),
      h(
        'div',
        { class: 'field is-stacked set-row' },
        h(
          'div',
          { class: 'set-row-main' },
          h('div', { class: 'field-label set-row-label', text: '调试操作' }),
          h('div', { class: 'field-hint set-row-hint', text: '诊断信息导出为本地 JSON，可随问题反馈一起提供。' }),
        ),
      h('div', { class: 'set-row-control set-actions' }, reloadBtn, exportBtn, copyDiagBtn, logBtn),
      ),
      contact,
      note,
    );
  }

  /** 设置页「存储」里的缓存三项：占用 / 上限 / 位置（位置只读，目录选择需宿主支持）。 */
  private buildCacheFields(): HTMLElement[] {
    const usageValue = h('span', { class: 'set-value' });
    const usageHint = h('div', { class: 'field-hint set-row-hint' });
    const meterFill = h('div', { class: 'set-meter-fill' });
    const meter = h('div', { class: 'set-meter' }, meterFill);
    const list = h('div', { class: 'set-cache-list' });
    let host: DiskCacheUsage | null = null;
    let refreshing = false;

    const limitRange = h('input', {
      class: 'slider',
      type: 'range',
      min: String(CACHE_LIMIT_MIN_MB),
      max: String(CACHE_LIMIT_MAX_MB),
      step: String(CACHE_LIMIT_STEP_MB),
      value: String(readCacheLimitMb()),
      'aria-label': '缓存上限',
    });
    const limitNumber = h('input', {
      class: 'set-number',
      type: 'number',
      min: String(CACHE_LIMIT_MIN_MB),
      max: String(CACHE_LIMIT_MAX_MB),
      step: String(CACHE_LIMIT_STEP_MB),
      value: String(readCacheLimitMb()),
      'aria-label': '缓存上限（MB）',
    });

    const syncLimit = (mb: number): void => {
      writeCacheLimitMb(mb);
      if (limitRange.value !== String(mb)) limitRange.value = String(mb);
      if (limitNumber.value !== String(mb)) limitNumber.value = String(mb);
    };

    const paint = (): void => {
      const local = measureLocalCache();
      const total = (host?.totalBytes ?? 0) + (local.available ? local.bytes : 0);
      const currentLimit = host?.limitMb ?? readCacheLimitMb();
      usageValue.textContent = host || local.available ? formatBytes(total) : '不可用';
      usageHint.textContent = host
        ? `磁盘缓存 ${formatBytes(host.totalBytes)} + 浏览器本地存储 ${formatBytes(local.bytes)} · 上限 ${currentLimit} MB`
        : local.available
          ? `浏览器本地存储 ${formatBytes(local.bytes)} · 上限 ${currentLimit} MB`
          : '缓存统计不可用';
      const ratio = currentLimit > 0 ? Math.min(1, total / (currentLimit * 1024 * 1024)) : 0;
      meterFill.style.width = `${Math.round(ratio * 100)}%`;
      meter.classList.toggle('is-over', total > currentLimit * 1024 * 1024);

      list.textContent = '';
      for (const item of host?.items ?? []) {
        const action = item.clearable
          ? h('button', { class: 'btn btn-xs', type: 'button', text: '清理' })
          : h('span', { class: 'set-value is-muted', text: item.note ?? '需重启' });
        if (item.clearable) {
          action.addEventListener('click', () => {
            void clearDiskCache(item.id).then((result) => {
              toast(result.freedBytes > 0 ? `已清理${item.label} ${formatBytes(result.freedBytes)}` : `${item.label}没有可清理的文件`);
              void refresh();
            });
          });
        }
        list.append(
          h(
            'div',
            { class: 'set-cache-row' },
            h('span', { class: 'set-cache-name', text: item.label }),
            h('span', { class: 'set-value is-muted', text: item.files > 0 ? `${formatBytes(item.bytes)} · ${item.files} 个文件` : '空' }),
            action,
          ),
        );
      }
    };

    const refresh = async (): Promise<void> => {
      if (refreshing) return;
      refreshing = true;
      try {
        host = await fetchDiskCache();
        limitRange.min = String(host.minMb);
        limitRange.max = String(host.maxMb);
        limitNumber.min = String(host.minMb);
        limitNumber.max = String(host.maxMb);
        syncLimit(host.limitMb);
        if (host.maxStemCacheMb !== undefined && stemLimitNumber.value !== String(host.maxStemCacheMb)) {
          stemLimitNumber.value = String(host.maxStemCacheMb);
        }
      } catch {
        host = null;
      } finally {
        refreshing = false;
        paint();
      }
    };

    paint();
    void refresh();
    const refreshTick = (): void => void refresh();
    this.cacheMeterRefresh = refreshTick;
    this.sheetScope?.add(() => {
      if (this.cacheMeterRefresh === refreshTick) this.cacheMeterRefresh = null;
    });

    let limitTimer = 0;
    const applyLimit = (raw: number, commit: boolean): void => {
      const next = writeCacheLimitMb(raw);
      if (limitRange.value !== String(next)) limitRange.value = String(next);
      if (limitNumber.value !== String(next)) limitNumber.value = String(next);
      window.clearTimeout(limitTimer);
      limitTimer = window.setTimeout(() => {
        void setDiskCacheLimit(next)
          .then((result) => {
            enforceCacheLimit(next);
            if (result.removed > 0) toast(`已按上限清理 ${formatBytes(result.freedBytes)} 缓存`);
            void refresh();
          })
          .catch(() => {
            enforceCacheLimit(next);
            paint();
          });
      }, commit ? 0 : 260);
    };
    limitRange.addEventListener('input', () => applyLimit(Number(limitRange.value), false));
    limitRange.addEventListener('change', () => applyLimit(Number(limitRange.value), true));
    limitNumber.addEventListener('change', () => applyLimit(Number(limitNumber.value), true));

    // 人声分离（四轨）缓存是独立预算：0 = 不自动清理。宿主的整体预算管不到它，
    // 四轨单窗约 5.29 MB，一批歌跑完很容易把磁盘吃满，所以单独给一行。
    const stemLimitNumber = h('input', {
      class: 'set-number',
      type: 'number',
      min: '0',
      max: '16384',
      step: '1',
      value: '2048',
      'aria-label': '分离缓存上限（MB）',
    });
    let stemTimer = 0;
    const applyStemLimit = (raw: number, commit: boolean): void => {
      const finite = Number.isFinite(raw) ? Math.round(raw) : 2048;
      const next = finite <= 0 ? 0 : Math.min(16384, Math.max(128, finite));
      if (stemLimitNumber.value !== String(next)) stemLimitNumber.value = String(next);
      window.clearTimeout(stemTimer);
      stemTimer = window.setTimeout(() => {
        void setStemCacheLimit(next)
          .then((result) => {
            if (result.removedStemDirs && result.removedStemDirs > 0) {
              toast(`已按分离上限清理 ${result.removedStemDirs} 个分轨窗口`);
            }
            void refresh();
          })
          .catch(() => toast('分离缓存上限保存失败，请稍后再试'));
      }, commit ? 0 : 260);
    };
    stemLimitNumber.addEventListener('change', () => applyStemLimit(Number(stemLimitNumber.value), true));

    const clearBtn = h('button', { class: 'btn btn-sm', type: 'button', text: '清理全部缓存' });
    clearBtn.addEventListener('click', () => {
      void confirmDialog({
        title: '清理全部缓存',
        message: '清理人声分离、曲目分析、转码临时文件、MV、日志、更新包与浏览器缓存？',
        detail: '这些都是可重建数据：账号、设置、收藏、歌单、本地曲库索引与自定义背景不会被删除。浏览器缓存会在重启后清空。',
        confirmText: '全部清理',
        tone: 'danger',
        iconName: 'trash',
      }).then((ok) => {
        if (!ok) return;
        void clearDiskCache()
          .then((result) => {
            const before = measureLocalCache().bytes;
            clearLocalCaches();
            const freedLocal = Math.max(0, before - measureLocalCache().bytes);
            toast(
              `已清理 ${formatBytes(result.freedBytes + freedLocal)}${result.needsRestart ? '，浏览器缓存将在重启后清空' : ''}`,
            );
            void refresh();
          })
          .catch(() => toast('清理失败，请稍后再试'));
      });
    });

    const hostPathsValue = h('div', { class: 'set-value is-muted', text: '读取中…' });
    const openDataBtn = h('button', { class: 'btn btn-sm', type: 'button', text: '打开数据目录' });
    openDataBtn.addEventListener('click', () => void this.openHostFolder('data'));
    const openCacheBtn = h('button', { class: 'btn btn-sm', type: 'button', text: '打开缓存目录' });
    openCacheBtn.addEventListener('click', () => void this.openHostFolder('cache'));
    const copyPathBtn = h('button', { class: 'btn btn-sm', type: 'button', text: '复制路径' });
    copyPathBtn.addEventListener('click', () => {
      const value = hostPathsValue.dataset.dataDir ?? '';
      if (!value) {
        toast('宿主还没返回路径');
        return;
      }
      const write = navigator.clipboard?.writeText(value);
      if (!write) {
        toast('当前环境不支持复制');
        return;
      }
      void write.then(
        () => toast('已复制数据目录'),
        () => toast('复制失败'),
      );
    });
    void this.fillHostPaths(hostPathsValue);

    return [
      h(
        'div',
        { class: 'field is-stacked set-row' },
        h('div', { class: 'set-row-main' }, h('div', { class: 'field-label set-row-label', text: '缓存占用' }), usageHint),
        h('div', { class: 'set-row-control' }, meter, usageValue, clearBtn),
        list,
      ),
      h(
        'div',
        { class: 'field set-row' },
        h(
          'div',
          { class: 'set-row-main' },
          h('div', { class: 'field-label set-row-label', text: '缓存上限' }),
          h('div', {
            class: 'field-hint set-row-hint',
            text: '超过上限时自动清理最旧的可重建缓存；自定义背景与本地曲库索引不会被自动删除。',
          }),
        ),
        h('div', { class: 'set-row-control' }, limitRange, limitNumber, h('span', { class: 'set-value is-muted', text: 'MB' })),
      ),
      h(
        'div',
        { class: 'field set-row' },
        h(
          'div',
          { class: 'set-row-main' },
          h('div', { class: 'field-label set-row-label', text: '分离缓存上限' }),
          h('div', {
            class: 'field-hint set-row-hint',
            text: '人声分离（四轨）结果单独占空间，一个窗口约 5 MB；0 = 不自动清理。',
          }),
        ),
        h('div', { class: 'set-row-control' }, stemLimitNumber, h('span', { class: 'set-value is-muted', text: 'MB' })),
      ),
      h(
        'div',
        { class: 'field is-stacked set-row' },
        h(
          'div',
          { class: 'set-row-main' },
          h('div', { class: 'field-label set-row-label', text: '缓存位置' }),
          h('div', {
            class: 'field-hint set-row-hint',
            text: '应用数据目录由 Zilux2 宿主管理；Web 端只读，不直接操作磁盘。',
          }),
        ),
        h(
          'div',
          { class: 'set-note' },
          h('div', { text: '应用数据目录（宿主返回）：' }),
          hostPathsValue,
          h('div', { class: 'set-actions' }, openDataBtn, openCacheBtn, copyPathBtn),
          h('div', { text: '目录选择需要宿主提供文件夹选择接口；下载目录可在「下载」页管理。' }),
        ),
      ),
    ];
  }

  private openSettingsSheet(paneKey = 'general'): void {
    // 设置已开着时只是换页签/宿主推送重建面板：属于同一层内部变化，不能再压历史。
    const settingsAlreadyOpen = this.sheet !== null
      && this.settingsSheetRoot !== null
      && this.sheet.root === this.settingsSheetRoot;
    if (!settingsAlreadyOpen) {
      this.navBefore();
      // 记住进来之前停在哪 —— 关掉设置要回到那一页，而不是留在「设置」这个空 rail 上。
      if (this.railActiveKey !== 'settings') this.settingsRailBefore = this.railActiveKey;
    }
    const railBefore = this.settingsRailBefore;
    // 旧面板在 openSheet 里被关掉时，别让它把 rail 提前恢复到设置前的页面。
    if (settingsAlreadyOpen) this.settingsReplacing = true;
    this.setRailActive('settings');
    // 设置改用居中大弹窗（和效果设置一致的观感），其他 sheet 仍是右侧滑出。
    this.centerNextSheet = true;
    const restoreRail = (): void => {
      if (this.settingsReplacing) return;
      this.settingsRailBefore = null;
      dismissGuidePageTip();
      if (railBefore && this.pluginRailButtons.has(railBefore)) {
        const stage = this.pluginStages.get(railBefore);
        if (stage) {
          this.setRailActive(railBefore);
          stage.host.classList.remove('is-hidden');
          void stage.handle.refresh?.();
          return;
        }
        // 设置还开着时提供这一页的插件下线了：回首页，而不是停在一个已经不存在的 rail 上。
        this.setRailActive('home');
        return;
      }
      // rail 之前停在插件整页上、但设置期间插件被停用 / 卸载（按钮与页面都已销毁）：回首页。
      if (railBefore && railBefore.startsWith('plugin:')) {
        this.setRailActive('home');
        return;
      }
      this.setRailActive((railBefore ?? 'home') as Parameters<typeof this.setRailActive>[0]);
    };
    this.openSheet('设置', (body) => {
      this.settingsPaneRefreshers = [];
      const settings = getSettings();
      const section = (title: string, ...children: HTMLElement[]): HTMLDivElement => {
        const wrap = h('div', { class: 'section' }, h('h3', { class: 'section-title', text: title }));
        children.forEach((child) => wrap.append(child));
        return wrap;
      };
      const toggleField = (label: string, hint: string, value: boolean, onChange: (next: boolean) => void): HTMLDivElement => {
        const sw = this.pillSwitch(value, onChange);
        sw.root.classList.add('set-switch');
        return h(
          'div',
          { class: 'field set-row' },
          h(
            'div',
            { class: 'set-row-main' },
            h('div', { class: 'field-label set-row-label', text: label }),
            h('div', { class: 'field-hint set-row-hint', text: hint }),
          ),
          h('div', { class: 'set-row-control' }, sw.root),
        );
      };
      const textField = (
        label: string,
        hint: string,
        value: string,
        onSave: (next: string) => void,
      ): HTMLDivElement => {
        const input = h('input', {
          class: 'updates-input',
          type: 'text',
          maxlength: '48',
          spellcheck: 'false',
        });
        input.value = value;
        const save = (): void => {
          const next = input.value.trim();
          if (next === value) return;
          onSave(next);
        };
        input.addEventListener('change', save);
        input.addEventListener('keydown', (event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            save();
            input.blur();
          }
        });
        return h(
          'div',
          { class: 'field set-row' },
          h(
            'div',
            { class: 'set-row-main' },
            h('div', { class: 'field-label set-row-label', text: label }),
            h('div', { class: 'field-hint set-row-hint', text: hint }),
          ),
          h('div', { class: 'set-row-control' }, input),
        );
      };
      const segField = <T extends string>(label: string, options: Array<{ value: T; label: string }>, value: T, onChange: (next: T) => void, hint?: string): HTMLDivElement => {
        const seg = h('div', { class: 'seg set-seg', role: 'group', 'aria-label': label });
        options.forEach((option) => {
          const btn = h('button', {
            class: `seg-btn${option.value === value ? ' is-on' : ''}`,
            'aria-pressed': option.value === value ? 'true' : 'false',
            text: option.label,
          });
          btn.addEventListener('click', () => {
            seg.querySelectorAll('.seg-btn').forEach((node) => {
              node.classList.toggle('is-on', node === btn);
              node.setAttribute('aria-pressed', node === btn ? 'true' : 'false');
            });
            onChange(option.value);
          });
          seg.append(btn);
        });
        const field = h(
          'div',
          { class: `field set-row${hint ? ' is-stacked' : ''}` },
          h('div', { class: 'set-row-main' }, h('div', { class: 'field-label set-row-label', text: label })),
          h('div', { class: 'set-row-control' }, seg),
        );
        if (hint) field.append(h('div', { class: 'field-hint set-row-hint', text: hint }));
        return field;
      };
      /** 自动定时：两个本地时间输入 + 当前时段/下次切换提示；模式不在此项时整行收起。 */
      const scheduleField = (): HTMLDivElement => {
        const initial = getSettings().appearance;
        const dayInput = h('input', {
          class: 'schedule-time-input',
          type: 'time',
          step: '60',
          value: initial.dayStartTime,
          'aria-label': '浅色开始时间',
          title: '从这个本地时间开始使用浅色',
        });
        const nightInput = h('input', {
          class: 'schedule-time-input',
          type: 'time',
          step: '60',
          value: initial.nightStartTime,
          'aria-label': '深色开始时间',
          title: '从这个本地时间开始使用深色',
        });
        const dayLabel = h('label', { class: 'schedule-time' }, h('span', { class: 'schedule-time-label', text: '浅色开始' }), dayInput);
        const nightLabel = h('label', { class: 'schedule-time' }, h('span', { class: 'schedule-time-label', text: '深色开始' }), nightInput);
        const times = h('div', { class: 'schedule-times' }, dayLabel, nightLabel);
        // 倒计时每 15 秒刷新，不能放进 live region 反复打断读屏；读屏用户主动浏览时仍可读到。
        const status = h('div', { class: 'schedule-status', role: 'group', 'aria-label': '自动定时状态' });
        const errorLive = h('div', { class: 'schedule-live', 'aria-live': 'polite', 'aria-atomic': 'true' });
        let feedbackError = '';

        const paintSchedule = (): void => {
          const appearance = getSettings().appearance;
          const active = appearance.colorMode === 'schedule';
          const day = appearance.dayStartTime;
          const night = appearance.nightStartTime;
          // 正在输入的控件不争夺焦点；其余时候跟着持久化/宿主回读同步。
          if (document.activeElement !== dayInput) dayInput.value = day;
          if (document.activeElement !== nightInput) nightInput.value = night;
          scheduleFieldNode.classList.toggle('is-hidden', !active);
          times.classList.toggle('is-disabled', !active);
          dayInput.disabled = !active;
          nightInput.disabled = !active;
          status.classList.toggle('is-error', feedbackError !== '');
          errorLive.textContent = feedbackError;
          if (feedbackError) {
            status.textContent = feedbackError;
            return;
          }
          if (!active) {
            status.textContent = '';
            return;
          }
          const now = new Date();
          const current = resolveColorScheduleTheme(now, day, night);
          const next = nextColorScheduleTransition(now, day, night);
          const when = `${next.at.getDate() === now.getDate() ? '今天' : '明天'} ${formatClockMinutes(next.at.getHours() * 60 + next.at.getMinutes())}`;
          const wait = formatScheduleCountdown(next.at.getTime() - now.getTime());
          status.textContent = `当前为${current === 'light' ? '浅色' : '深色'}时段，将在${when} 切换为${next.theme === 'light' ? '浅色' : '深色'}（还有 ${wait}）。`;
        };
        const scheduleFieldNode = h(
          'div',
          { class: 'field set-row is-stacked schedule-field' },
          h(
            'div',
            { class: 'set-row-main' },
            h('div', { class: 'field-label set-row-label', text: '自动定时时段' }),
            times,
          ),
          status,
          errorLive,
          h('div', {
            class: 'field-hint set-row-hint',
            text: '按本机本地时间计算：到「浅色开始」切到浅色，到「深色开始」切到深色；浅色开始晚于深色开始时自动按跨午夜时段处理。切换时整页柔和过渡；开启「减少动效」或 Windows 要求减少动态效果时直接切换。',
          }),
        );

        const commitTime = (which: 'day' | 'night'): void => {
          const appearance = getSettings().appearance;
          const savedDay = appearance.dayStartTime;
          const savedNight = appearance.nightStartTime;
          const input = which === 'day' ? dayInput : nightInput;
          const parsed = parseClockMinutes(input.value);
          if (parsed === null) {
            input.value = which === 'day' ? savedDay : savedNight;
            feedbackError = '时间格式应为 24 小时制的 HH:mm，已保留原时段。';
            paintSchedule();
            return;
          }
          const next = formatClockMinutes(parsed);
          const other = which === 'day' ? savedNight : savedDay;
          if (next === other) {
            input.value = which === 'day' ? savedDay : savedNight;
            feedbackError = '浅色开始与深色开始不能是同一时刻，请留出至少一分钟的时段，已保留原时段。';
            paintSchedule();
            return;
          }
          feedbackError = '';
          if (next !== (which === 'day' ? savedDay : savedNight)) {
            patchSettings({ appearance: which === 'day' ? { dayStartTime: next } : { nightStartTime: next } });
          }
          paintSchedule();
        };
        dayInput.addEventListener('change', () => commitTime('day'));
        nightInput.addEventListener('change', () => commitTime('night'));
        // 键盘/读屏输入可能只触发 input；仅在值完整时实时应用，不完整时等 change 再校验。
        const livePreview = (which: 'day' | 'night') => (): void => {
          const input = which === 'day' ? dayInput : nightInput;
          if (parseClockMinutes(input.value) === null) return;
          const appearance = getSettings().appearance;
          const next = formatClockMinutes(parseClockMinutes(input.value)!);
          const other = which === 'day' ? appearance.nightStartTime : appearance.dayStartTime;
          if (next === other) return;
          feedbackError = '';
          const saved = which === 'day' ? appearance.dayStartTime : appearance.nightStartTime;
          if (next !== saved) patchSettings({ appearance: which === 'day' ? { dayStartTime: next } : { nightStartTime: next } });
        };
        dayInput.addEventListener('input', livePreview('day'));
        nightInput.addEventListener('input', livePreview('night'));
        paintSchedule();
        this.sheetScope?.add(onSettingsChange((next, { previous }) => {
          if (next.appearance !== previous.appearance) paintSchedule();
        }));
        const scheduleTicker = window.setInterval(paintSchedule, 15_000);
        this.sheetScope?.add(() => window.clearInterval(scheduleTicker));
        return scheduleFieldNode;
      };
      /**
       * 跟随日出日落：显示缓存的地点/日出/日落与下一次切换倒计时，支持重新定位、刷新与城市搜索。
       * 联网在 core/sunSchedule.ts；这里只呈现状态并在预报更新后随设置同步重绘。
       */
      const sunField = (): HTMLDivElement => {
        const riseValue = h('span', { class: 'sun-time-value', text: '--:--' });
        const setValue = h('span', { class: 'sun-time-value', text: '--:--' });
        const times = h(
          'div',
          { class: 'schedule-times sun-times', role: 'group', 'aria-label': '日出日落时刻' },
          h('span', { class: 'schedule-time sun-time' }, h('span', { class: 'schedule-time-label', text: '日出 · 浅色' }), riseValue),
          h('span', { class: 'schedule-time sun-time' }, h('span', { class: 'schedule-time-label', text: '日落 · 深色' }), setValue),
        );
        const locationName = h('span', { class: 'sun-location-name', text: '尚未定位' });
        const locationTag = h('span', { class: 'sun-location-tag', text: '自动定位' });
        const locationUpdated = h('span', { class: 'sun-updated', text: '' });
        const locationRow = h(
          'div',
          { class: 'sun-location' },
          h('span', { class: 'sun-location-dot', 'aria-hidden': 'true' }),
          locationName,
          locationTag,
          locationUpdated,
        );
        const status = h('div', { class: 'schedule-status', role: 'group', 'aria-label': '日出日落切换状态' });
        const errorLive = h('div', { class: 'schedule-live', 'aria-live': 'polite', 'aria-atomic': 'true' });

        const refreshBtn = h('button', {
          class: 'sun-action-btn',
          type: 'button',
          text: '重新获取',
          title: '重新定位并向 Open-Meteo 获取最新的日出日落预报',
        });
        const autoBtn = h('button', {
          class: 'sun-action-btn',
          type: 'button',
          text: '使用当前位置',
          title: '按当前网络出口城市自动定位',
        });
        const actions = h('div', { class: 'sun-actions' }, refreshBtn, autoBtn);

        const queryInput = h('input', {
          class: 'sun-search-input',
          type: 'search',
          placeholder: '搜索城市，例如：上海、Tokyo',
          maxlength: '64',
          spellcheck: 'false',
          autocomplete: 'off',
          'aria-label': '搜索城市以设置日出日落地点',
        });
        const searchBtn = h('button', { class: 'sun-search-btn', type: 'button', text: '搜索' });
        const searchRow = h('div', { class: 'sun-search' }, queryInput, searchBtn);
        const results = h('div', { class: 'sun-results', role: 'group', 'aria-label': '城市搜索结果' });
        const searchFeedback = h('div', { class: 'sun-search-feedback', role: 'status', 'aria-live': 'polite' });
        const searchBox = h('div', { class: 'sun-search-box' }, searchRow, results, searchFeedback);

        const sunFieldNode = h(
          'div',
          { class: 'field set-row is-stacked schedule-field sun-field' },
          h(
            'div',
            { class: 'set-row-main' },
            h(
              'div',
              { class: 'sun-heading' },
              h('div', { class: 'field-label set-row-label', text: '日出日落时段' }),
              locationRow,
            ),
            times,
          ),
          actions,
          searchBox,
          status,
          errorLive,
          h('div', {
            class: 'field-hint set-row-hint',
            text: '按所在地的现实日出/日落自动切换：日出后使用浅色，日落后使用深色；跨时区时自动换算为本机时钟。预报来自免费的 Open-Meteo（无需 API 密钥），自动定位仅使用网络出口的城市级位置；也可搜索城市手动指定。获取失败时保留上次缓存，无缓存时暂按 07:00 / 19:00 并在上方说明。切换时沿用整页柔和过渡，开启「减少动效」或 Windows 要求减少动态效果时直接切换。',
          }),
        );

        let searching = false;
        let searchSeq = 0;
        let pendingSelection = false;

        const renderResults = (places: SunPlace[]): void => {
          results.replaceChildren();
          for (const place of places) {
            const button = h('button', {
              class: 'sun-result-btn',
              type: 'button',
              text: place.label,
              title: `设为 ${place.label} 并重新获取日出日落`,
            });
            button.addEventListener('click', () => {
              if (!button.isConnected) return;
              pendingSelection = true;
              chooseSunLocation(place);
              results.replaceChildren();
              searchFeedback.textContent = `已选择 ${place.label}，正在获取当地日出日落…`;
              searchFeedback.classList.remove('is-error');
            });
            results.append(button);
          }
        };

        const runSearch = async (): Promise<void> => {
          if (searching) return;
          if (getSettings().appearance.colorMode !== 'sun') return;
          const text = queryInput.value.trim();
          if (!text) {
            results.replaceChildren();
            searchFeedback.textContent = '请输入城市名，例如：上海、Tokyo。';
            searchFeedback.classList.add('is-error');
            queryInput.focus();
            return;
          }
          const seq = ++searchSeq;
          searching = true;
          results.replaceChildren();
          searchFeedback.classList.remove('is-error');
          searchFeedback.textContent = `正在搜索「${text}」…`;
          paintSun();
          try {
            const places = await searchSunLocations(text);
            if (seq !== searchSeq || !sunFieldNode.isConnected) return;
            searching = false;
            renderResults(places);
            searchFeedback.classList.toggle('is-error', places.length === 0);
            searchFeedback.textContent = places.length
              ? '选择一个地点后，将立即获取当地日出日落并换算为本机时钟。'
              : '未找到匹配的城市，请尝试更完整的名称或英文拼写。';
          } catch (error) {
            if (seq !== searchSeq || !sunFieldNode.isConnected) return;
            searching = false;
            const reason = error instanceof Error && error.message ? error.message : '网络不可用';
            searchFeedback.classList.add('is-error');
            searchFeedback.textContent = `城市搜索失败（${reason}），请稍后重试。`;
          }
          if (sunFieldNode.isConnected) paintSun();
        };

        const describeCountdown = (appearance: ReturnType<typeof getSettings>['appearance'], now: Date): string => {
          const day = appearance.sunriseTime;
          const night = appearance.sunsetTime;
          const current = resolveColorScheduleTheme(now, day, night);
          const next = nextColorScheduleTransition(now, day, night);
          const sameDay = next.at.getFullYear() === now.getFullYear()
            && next.at.getMonth() === now.getMonth()
            && next.at.getDate() === now.getDate();
          const when = `${sameDay ? '今天' : '明天'} ${formatClockMinutes(next.at.getHours() * 60 + next.at.getMinutes())}`;
          const wait = formatScheduleCountdown(next.at.getTime() - now.getTime());
          const event = next.theme === 'dark' ? '日落' : '日出';
          return `当前为${current === 'light' ? '白天（浅色）' : '夜间（深色）'}，将在${when} ${event}时切换为${next.theme === 'light' ? '浅色' : '深色'}（还有 ${wait}）。`;
        };

        function paintSun(): void {
          const appearance = getSettings().appearance;
          const active = appearance.colorMode === 'sun';
          const remote = getSunScheduleState();
          const loading = remote.status === 'loading';
          const hasCache = Boolean(appearance.sunriseTime && appearance.sunsetTime);
          sunFieldNode.classList.toggle('is-hidden', !active);
          riseValue.textContent = appearance.sunriseTime || '--:--';
          setValue.textContent = appearance.sunsetTime || '--:--';
          riseValue.classList.toggle('is-empty', !appearance.sunriseTime);
          setValue.classList.toggle('is-empty', !appearance.sunsetTime);

          locationName.textContent = appearance.sunLocation
            || (appearance.sunLocationSource === 'auto' ? (loading ? '正在自动定位…' : '等待自动定位') : '未选择地点');
          locationTag.textContent = appearance.sunLocationSource === 'auto' ? '自动定位' : '手动地点';
          const updated = appearance.sunUpdatedAt ? new Date(appearance.sunUpdatedAt) : null;
          locationUpdated.textContent = updated && Number.isFinite(updated.getTime())
            ? `${updated.getMonth() + 1}/${updated.getDate()} ${String(updated.getHours()).padStart(2, '0')}:${String(updated.getMinutes()).padStart(2, '0')} 更新`
            : '';
          locationUpdated.title = appearance.sunUpdatedAt ? `预报缓存时间：${appearance.sunUpdatedAt}` : '';

          refreshBtn.disabled = !active || loading;
          refreshBtn.textContent = loading ? '获取中…' : '重新获取';
          autoBtn.disabled = !active || loading || appearance.sunLocationSource === 'auto';
          queryInput.disabled = !active || searching;
          searchBtn.disabled = !active || searching;
          searchBtn.textContent = searching ? '搜索中…' : '搜索';
          results.querySelectorAll('button').forEach((button) => { button.disabled = !active || loading; });

          errorLive.textContent = active && remote.status === 'error' ? remote.error : '';
          status.classList.toggle('is-error', active && remote.status === 'error');
          if (pendingSelection && !loading) {
            pendingSelection = false;
            if (remote.status === 'error') {
              searchFeedback.classList.add('is-error');
              searchFeedback.textContent = '未能获取所选地点的日出日落，请检查网络或稍后点击「重新获取」。';
            } else if (hasCache) {
              searchFeedback.classList.remove('is-error');
              searchFeedback.textContent = `已更新 ${locationName.textContent} 的日出日落。`;
            }
          }
          if (!active) {
            status.textContent = '';
            return;
          }
          const now = new Date();
          const detail = hasCache ? describeCountdown(appearance, now) : '';
          if (remote.status === 'error') {
            const tail = hasCache
              ? `继续使用上次缓存：${detail}`
              : '当前暂按默认时段 07:00 / 19:00 运行；可点击「重新获取」，或在下方搜索城市手动指定。';
            status.textContent = `${remote.error}。${tail}`;
          } else if (loading) {
            status.textContent = hasCache
              ? `正在更新日出日落预报，暂按缓存时段：${detail}`
              : '正在定位并获取所在地的日出日落预报…';
          } else if (hasCache) {
            status.textContent = detail;
          } else {
            status.textContent = '尚未取得日出日落预报，当前暂按默认时段 07:00 / 19:00 运行。';
          }
        }

        refreshBtn.addEventListener('click', () => { if (!refreshBtn.disabled) void refreshSunTimes(true); });
        autoBtn.addEventListener('click', () => { if (!autoBtn.disabled) useAutomaticSunLocation(); });
        searchBtn.addEventListener('click', () => { void runSearch(); });
        queryInput.addEventListener('keydown', (event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            void runSearch();
          }
        });
        paintSun();
        this.sheetScope?.add(onSettingsChange((next, { previous }) => {
          if (next.appearance !== previous.appearance) paintSun();
        }));
        this.sheetScope?.add(onSunScheduleState(paintSun));
        this.sheetScope?.add(() => { searchSeq += 1; });
        const sunTicker = window.setInterval(paintSun, 15_000);
        this.sheetScope?.add(() => window.clearInterval(sunTicker));
        return sunFieldNode;
      };
      const sliderField = (
        label: string,
        min: number,
        max: number,
        step: number,
        value: number,
        onChange: (next: number) => void,
        format: (next: number) => string = (next) => String(next),
      ): HTMLDivElement => {
        const valueLabel = h('span', { class: 'field-slider-value', text: format(value) });
        const input = h('input', { class: 'slider', type: 'range', min: String(min), max: String(max), step: String(step), value: String(value) });
        // 拖动时 label 立即跟随；写入设置做 120 ms 尾随节流，避免一帧一条宿主 patch。
        let commitTimer = 0;
        let pendingValue: number | null = null;
        const commit = (next: number): void => {
          if (!input.isConnected) return;
          onChange(next);
        };
        input.addEventListener('input', () => {
          const next = Number(input.value);
          valueLabel.textContent = format(next);
          if (commitTimer) {
            pendingValue = next;
            return;
          }
          commit(next);
          commitTimer = window.setTimeout(() => {
            commitTimer = 0;
            const latest = pendingValue;
            pendingValue = null;
            if (latest !== null) commit(latest);
          }, 120);
        });
        return h(
          'div',
          { class: 'field field-slider set-row' },
          h('div', { class: 'set-row-main' }, h('div', { class: 'field-label set-row-label', text: label })),
          h('div', { class: 'set-row-control field-slider-control' }, valueLabel, input),
        );
      };
      // 条件子项禁用：父开关关闭时整行变灰并真正 disabled，避免「看起来能点、点了不生效」。
      const setControlDisabled = (field: HTMLElement, disabled: boolean): void => {
        field.classList.toggle('is-disabled', disabled);
        field.querySelectorAll<HTMLButtonElement | HTMLInputElement>('button, input').forEach((node) => {
          node.disabled = disabled;
        });
      };
      const fieldByLabel = (root: HTMLElement, label: string): HTMLDivElement | null => {
        for (const field of Array.from(root.querySelectorAll<HTMLDivElement>('.field'))) {
          if (field.querySelector('.field-label')?.textContent === label) return field;
        }
        return null;
      };

      // 桌面歌词 / 桌面背景歌词互斥，两个开关都要能被设置回读刷新。
      let desktopLyricsSwitch: { root: HTMLDivElement; setValue: (next: boolean) => void } | null = null;
      let backgroundLyricsSwitch: { root: HTMLDivElement; setValue: (next: boolean) => void } | null = null;

      const welcomeField = toggleField('启动欢迎页', '打开软件时按本地时间问候你', settings.general.splash, (value) => {
        patchSettings({ general: { splash: value } });
      });
      if (window.ziluxNativeSplash) {
        const preview = h('button', { class: 'btn btn-sm', type: 'button', text: '预览欢迎页' });
        preview.addEventListener('click', () => postMessage({ v: 1, type: 'previewSplash' }));
        welcomeField.querySelector('.set-row-control')?.prepend(preview);
      }

      // 通用
      const general = section(
        '通用',
        welcomeField,
        textField('欢迎称呼', '显示在问候语后，留空或使用 ZILUX2 时只显示问候语', settings.general.splashTitle, (value) => {
          patchSettings({ general: { splashTitle: value } });
        }),
        textField('欢迎副标题', '问候语下方的小字，留空则隐藏', settings.general.splashSubtitle, (value) => {
          patchSettings({ general: { splashSubtitle: value } });
        }),
        toggleField('启动时最大化', '下次启动直接铺满屏幕', settings.general.startMaximized, (value) => {
          patchSettings({ general: { startMaximized: value } });
        }),
        segField<CloseAction>(
          '关闭按钮',
          [
            { value: 'tray', label: '缩小到后台' },
            { value: 'exit', label: '直接退出' },
          ],
          settings.general.closeAction,
          (value) => patchSettings({ general: { closeAction: value } }),
          '右上角 × 的行为：缩小到后台会继续播放并驻留托盘；直接退出会结束进程（托盘菜单「退出」始终是直接退出）。',
        ),
        toggleField(
          '开机自启',
          '登录 Windows 后自动启动 Zilux2（也会出现在任务管理器的「启动」页，可在那里关闭）',
          settings.general.autoLaunch,
          (value) => {
            patchSettings({ general: { autoLaunch: value } });
            toast(value ? '已开启开机自启' : '已关闭开机自启');
          },
        ),
        toggleField(
          '自启动时不显示窗口',
          '开机自启后只驻留托盘，不弹出主界面；手动打开仍正常显示',
          settings.general.autoStartHidden,
          (value) => {
            patchSettings({ general: { autoStartHidden: value } });
            toast(value ? '自启动后将静默驻留托盘' : '自启动后将显示主界面');
          },
        ),
        toggleField(
          '监控本地文件夹',
          '本地曲库文件夹里的新增/删除歌曲会实时同步；关闭后需要手动重新扫描',
          settings.general.watchLocalFolder,
          (value) => {
            patchSettings({ general: { watchLocalFolder: value } });
            toast(value ? '已开启本地文件夹监控' : '已暂停本地文件夹监控');
          },
        ),
        toggleField(
          '系统媒体控制',
          '在任务栏媒体弹窗、音量键旁显示当前歌曲与播放按钮，并支持系统媒体键；关闭后这些入口不再出现（应用内播放不受影响）',
          settings.general.mediaSession,
          (value) => {
            patchSettings({ general: { mediaSession: value } });
            toast(value ? '已开启系统媒体控制' : '已关闭系统媒体控制');
          },
        ),
        (() => {
          const sw = this.pillSwitch(settings.general.desktopLyrics, (value) => {
            // 与「桌面背景歌词」互斥：两个窗口都铺在桌面层，同时开只会打架。
            patchSettings({ general: { desktopLyrics: value, ...(value ? { backgroundLyrics: false } : {}) } });
            toast(value ? '已打开桌面歌词' : '已关闭桌面歌词');
          });
          desktopLyricsSwitch = sw;
          return h(
            'div',
            { class: 'field' },
            h(
              'div',
              {},
              h('div', { class: 'field-label', text: '桌面歌词' }),
              h('div', {
                class: 'field-hint',
                text: '在桌面上放一个无边框歌词窗口；样式可选经典三行或悬浮扇形，窗口上右键可以调字号、锁定（鼠标穿透）、置顶或关闭',
              }),
            ),
            sw.root,
          );
        })(),
        segField(
          '桌面歌词样式',
          [
            { value: 'classic', label: '经典三行' },
            { value: 'fan', label: '悬浮扇形' },
          ],
          settings.general.desktopLyricsStyle,
          (value) => patchSettings({ general: { desktopLyricsStyle: value as DesktopLyricsStyle } }),
        ),
        (() => {
          const current = String(settings.general.desktopLyricsFanLines);
          const options = [
            { value: '5', label: '5 行' },
            { value: '9', label: '9 行' },
            { value: '13', label: '13 行' },
          ];
          // 归一化允许 5..15 任意值，非预设值时补一档当前值，避免三段全灭。
          if (!options.some((option) => option.value === current)) {
            options.push({ value: current, label: `${current} 行` });
          }
          return segField(
            '悬浮行数',
            options,
            current,
            (value) => patchSettings({ general: { desktopLyricsFanLines: Number(value) } }),
          );
        })(),
        (() => {
          const current = String(settings.general.desktopLyricsFanWidth);
          const options = [
            { value: '200', label: '窄' },
            { value: '240', label: '标准' },
            { value: '300', label: '宽' },
          ];
          // 归一化允许 180..360 任意值，非预设值时补一档当前值，避免三段全灭。
          if (!options.some((option) => option.value === current)) {
            options.push({ value: current, label: `${current} px` });
          }
          return segField(
            '悬浮卡片宽度',
            options,
            current,
            (value) => patchSettings({ general: { desktopLyricsFanWidth: Number(value) } }),
          );
        })(),
        (() => {
          const current = String(settings.general.desktopLyricsFontSize);
          const options = [
            { value: '28', label: '小' },
            { value: '40', label: '中' },
            { value: '52', label: '大' },
          ];
          // 宿主右键菜单可以 ±4 调字号，非预设值时补一档当前值，避免三段全灭。
          if (!options.some((option) => option.value === current)) {
            options.push({ value: current, label: `${current} px` });
          }
          return segField(
            '桌面歌词字号',
            options,
            current,
            (value) => patchSettings({ general: { desktopLyricsFontSize: Number(value) } }),
          );
        })(),
        segField(
          '桌面歌词粗细',
          [
            { value: 'normal', label: '常规' },
            { value: 'semibold', label: '中粗' },
            { value: 'bold', label: '加粗' },
          ],
          settings.general.desktopLyricsWeight,
          (value) => patchSettings({ general: { desktopLyricsWeight: value as DesktopLyricsWeight } }),
        ),
        (() => {
          const current = String(settings.general.desktopLyricsBackdropOpacity);
          const options = [
            { value: '30', label: '浅' },
            { value: '40', label: '标准' },
            { value: '55', label: '深' },
            { value: '70', label: '更实' },
          ];
          if (!options.some((option) => option.value === current)) {
            options.push({ value: current, label: `${current}%` });
          }
          return segField(
            '桌面歌词底色',
            options,
            current,
            (value) => patchSettings({ general: { desktopLyricsBackdropOpacity: Number(value) } }),
          );
        })(),
        toggleField(
          '桌面歌词锁定',
          '锁定后歌词窗口不再响应鼠标（点击穿透到下面的窗口），避免挡住桌面操作；从托盘菜单「解锁桌面歌词」或设置页关掉这一项都能解锁',
          settings.general.desktopLyricsLocked,
          (value) => {
            patchSettings({ general: { desktopLyricsLocked: value } });
            toast(value ? '桌面歌词已锁定（鼠标穿透）' : '桌面歌词已解锁');
          },
        ),
        toggleField(
          '桌面歌词置顶',
          '让歌词窗口始终显示在其他窗口之上',
          settings.general.desktopLyricsTopmost,
          (value) => patchSettings({ general: { desktopLyricsTopmost: value } }),
        ),
        (() => {
          const picker = createScreenPicker(this.sheetScope);
          const sw = this.pillSwitch(settings.general.backgroundLyrics, (value) => {
            patchSettings({ general: { backgroundLyrics: value, ...(value ? { desktopLyrics: false } : {}) } });
            toast(value ? '已开启桌面背景歌词：歌词效果显示在壁纸层' : '已关闭桌面背景歌词：软件内歌词恢复');
            picker.setVisible(value);
          });
          backgroundLyricsSwitch = sw;
          picker.setVisible(settings.general.backgroundLyrics);
          return h(
            'div',
            { class: 'field' },
            h(
              'div',
              {},
              h('div', { class: 'field-label', text: '桌面背景歌词' }),
              h('div', {
                class: 'field-hint',
                text: '把歌词效果铺到桌面壁纸层；与「桌面歌词」互斥，开启时会关闭桌面歌词窗口。样式在快捷设置的「背景」页调整',
              }),
            ),
            sw.root,
            picker.el,
          );
        })(),
      );
      if (desktopLyricsSwitch && backgroundLyricsSwitch) {
        const desktop = desktopLyricsSwitch;
        const background = backgroundLyricsSwitch;
        this.settingsPaneRefreshers.push(() => {
          desktop.setValue(getSettings().general.desktopLyrics);
          background.setValue(getSettings().general.backgroundLyrics);
        });
      }

      // 外观
      const glassFrost = createGlassFrostField();
      this.sheetScope?.add(glassFrost.dispose);
      const appearance = section(
        '外观',
        segField(
          '明暗外观',
          COLOR_MODE_LABELS.map(([value, label]) => ({ value, label })),
          settings.appearance.colorMode,
          (value) => patchSettings({ appearance: { colorMode: value } }),
          '跟随系统随 Windows 的“应用使用深色模式”实时切换；自动定时按本机时间在浅色与深色时段间自动切换；跟随日出日落按所在地现实日出/日落自动切换；也可固定为浅色或深色。此处只切换明暗与对比度，不改版式、壁纸设置或歌词效果；若已开启“跟随歌曲封面”控制色或壁纸的深浅外观联动，它们会按各自设置响应明暗变化。',
        ),
        scheduleField(),
        sunField(),
        glassFrost.field,
        segField(
          '歌曲信息样式',
          [
            { value: 'page', label: '整页详情' },
            { value: 'inline', label: '列表内展开' },
          ],
          songInfoView(),
          (value) => setSongInfoView(value),
        ),
        segField(
          '歌词字号',
          [
            { value: 'small', label: '小' },
            { value: 'medium', label: '中' },
            { value: 'large', label: '大' },
          ],
          settings.appearance.lyricsSize,
          (value) => patchSettings({ appearance: { lyricsSize: value } }),
        ),
        toggleField(
          '过滤制作信息',
          '隐藏歌词里开头的「作词：」「作曲：」「编曲：」这类制作信息与版权声明；关掉后按原文显示（AM 样式与默认样式同时生效）。',
          settings.appearance.hideCredits,
          (value) => patchSettings({ appearance: { hideCredits: value } }),
        ),
        toggleField(
          '播放条常驻展开',
          '打开后底部播放条不再依赖鼠标悬停，始终保持展开形态（显示进度、音量与完整控制）。',
          settings.appearance.playerBarExpanded,
          (value) => patchSettings({ appearance: { playerBarExpanded: value } }),
        ),
        toggleField(
          '界面辉光',
          '只控制界面背景的氛围光与占位封面的光斑；歌词发光、AM 长音辉光、壁纸节拍微动不受影响，也不改布局与配色。',
          settings.appearance.glow,
          (value) => patchSettings({ appearance: { glow: value } }),
        ),
        sliderField(
          '运动模糊强度',
          0,
          12,
          1,
          settings.appearance.motionBlur,
          (value) => patchSettings({ appearance: { motionBlur: value } }),
          (value) => (value === 0 ? '关闭' : `${value}px`),
        ),
        segField(
          '迷你播放器尺寸',
          MINI_SIZE_LABELS.map(([value, label]) => ({ value, label })),
          settings.appearance.miniSize,
          (value) => patchSettings({ appearance: { miniSize: value } }),
          '小 360×100、标准 420×120、宽 520×150；下次进迷你时生效，过渡动画会直接补间到对应大小。',
        ),
        toggleField(
          '迷你播放器置顶',
          '打开后迷你小窗始终浮在其它窗口上面；关闭则和普通窗口一样会被盖住（下次进迷你时生效）。',
          settings.appearance.miniAlwaysOnTop,
          (value) => patchSettings({ appearance: { miniAlwaysOnTop: value } }),
        ),
        (() => {
          // B13：宿主枚举的系统字体供歌词/房间/唱片等设置面板使用；这里提供入口并回读结果。
          const fontHint = h('div', { class: 'field-hint' });
          const paintFonts = (families: string[]): void => {
            fontHint.textContent = families.length > 0
              ? `已检测到 ${families.length} 款系统字体，可在歌词、房间、唱片设置里选择。`
              : '尚未读取到系统字体；可点「重新检测」，或等宿主就绪后再试。';
          };
          paintFonts(getSystemFonts());
          this.fontDispose?.();
          this.fontDispose = onSystemFonts(paintFonts);
          this.sheetScope?.add(() => {
            this.fontDispose?.();
            this.fontDispose = null;
          });
          const scan = h('button', { class: 'btn', type: 'button', text: '重新检测' });
          scan.addEventListener('click', () => {
            host.requestFonts();
            paintFonts(getSystemFonts());
            toast('正在重新读取系统字体');
          });
          return h(
            'div',
            { class: 'field' },
            h(
              'div',
              {},
              h('div', { class: 'field-label', text: '系统字体' }),
              fontHint,
            ),
            scan,
          );
        })(),
        this.buildAccentField(),
        this.buildPageBackgroundField(),
      );

      // 启动自动播放（第六十四轮）：「打开软件直接播放」+ 来源 + 指定歌单
      const autoPlayFields = (): HTMLElement[] => {
        const auto = autoPlaySettings();
        const enabledField = toggleField(
          '打开软件直接播放',
          '启动完成后自动开始播放下面选择的来源；未登录或来源为空时跳过，不影响正常进入软件。',
          auto.enabled,
          (value) => {
            saveAutoPlaySettings({ enabled: value });
            toast(value ? '已开启：启动后自动播放' : '已关闭：启动后不自动播放');
          },
        );
        const playlistValue = h('div', { class: 'field-hint' });
        const paintPlaylist = (): void => {
          const cfg = autoPlaySettings();
          playlistValue.textContent = cfg.playlistTitle
            ? `${SOURCE_LABEL[cfg.playlistSource] ?? cfg.playlistSource} · ${cfg.playlistTitle}`
            : '尚未选择歌单';
        };
        paintPlaylist();
        const pickBtn = h('button', { class: 'btn', title: '选择自动播放的歌单' }, icon('list', 16), h('span', { text: '选择歌单' }));
        pickBtn.addEventListener('click', () => this.openAutoPlayPlaylistPicker());
        const playlistField = h(
          'div',
          { class: 'field' },
          h('div', {}, h('div', { class: 'field-label', text: '自动播放歌单' }), playlistValue),
          pickBtn,
        );
        const sourceField = segField<AutoPlaySource>(
          '自动播放来源',
          [
            { value: 'daily', label: '今日推荐' },
            { value: 'liked', label: '我喜欢的音乐' },
            { value: 'playlist', label: '指定歌单' },
          ],
          auto.source,
          (value) => {
            const saved = saveAutoPlaySettings({ source: value });
            playlistField.hidden = saved.source !== 'playlist';
            if (saved.source === 'playlist' && !saved.playlistId) toast('请选择要自动播放的歌单');
          },
          '今日推荐与我喜欢的音乐都会合并所有已登录平台；指定歌单在下方选择。',
        );
        playlistField.hidden = auto.source !== 'playlist';
        this.sheetScope?.add(
          onAutoPlayChange((cfg) => {
            paintPlaylist();
            playlistField.hidden = cfg.source !== 'playlist';
          }),
        );
        return [enabledField, sourceField, playlistField];
      };

      // 播放（基础）
      const playback = () => section(
        '播放',
        segField(
          '默认平台',
          [
            ...sourceIds().map((id) => ({ value: id, label: sourceMeta(id).label })),
          ],
          getSettings().playback.defaultSource,
          (value) => patchSettings({ playback: { defaultSource: value } }),
        ),
        sliderField('音量', 0, 100, 1, Math.round(getSettings().playback.volume * 100), (value) => {
          setVolume(value / 100);
          patchSettings({ playback: { volume: value / 100 } });
        }, (value) => `${value}%`),
        (() => {
          const control = createAppOutputControl();
          this.sheetScope?.add(control.dispose);
          return h(
            'div',
            { class: 'field is-stacked' },
            h('div', { class: 'field-label', text: '扬声器输出' }),
            control.root,
          );
        })(),
        toggleField(
          '原生音频输出',
          '开启后由 Zilux2.exe 直接输出声音，OBS、录音等采集软件即可在应用程序列表里选择「Zilux2」；关闭时仍走 WebView2 默认输出。音量、均衡器、淡入淡出与歌词舞台效果保持一致。',
          getSettings().playback.appOutputNative,
          (value) => patchSettings({ playback: { appOutputNative: value } }),
        ),
        (() => {
          const rows = createShortcutRows(['appOutput']);
          this.sheetScope?.add(() => rows.destroy());
          return h(
            'div',
            { class: 'field is-stacked' },
            h('div', { class: 'field-label', text: '输出切换快捷键' }),
            h('div', { class: 'field-hint', text: '在这里直接录制，和「快捷键」页是同一份设置。' }),
            rows.root,
          );
        })(),
        segField(
          '播放速度',
          [
            { value: '0.75', label: '0.75×' },
            { value: '1', label: '1.0×' },
            { value: '1.25', label: '1.25×' },
            { value: '1.5', label: '1.5×' },
            { value: '2', label: '2.0×' },
          ],
          getPlaybackSpeed() === 1 ? '1' : String(getPlaybackSpeed()),
          (value) => {
            setPlaybackSpeed(Number(value));
          },
          '变速不变调（Web Audio preservesPitch）；无缝过渡的变速会与此倍速相乘。',
        ),
        segField<StreamQuality>(
          '在线音质偏好',
          [
            { value: 'standard', label: '标准' },
            { value: 'high', label: '高品质' },
            { value: 'lossless', label: '无损' },
          ],
          getSettings().playback.quality,
          (value) => {
            setStreamQuality(value);
            patchSettings({ playback: { quality: value } });
          },
          '没有单独在快捷设置里选过音质的平台都用这个；平台/账号不支持时宿主自动降级。',
        ),
        ...autoPlayFields(),
        sliderField('搜索结果条数', 10, 30, 10, getSettings().playback.searchLimit, (value) => {
          patchSettings({ playback: { searchLimit: value } });
        }, (value) => `${value} 条`),
        (() => {
          const panel = buildSleepTimerPanel();
          this.sheetScope?.add(() => panel.dispose());
          return h(
            'div',
            { class: 'field is-stacked' },
            h('div', { class: 'field-label', text: '睡眠定时' }),
            h('div', { class: 'field-hint', text: '到点按所选动作处理（暂停 / 暂停并最小化 / 退出应用）；「播完当前曲」会在当前歌曲结束后执行。' }),
            panel.element,
          );
        })(),
        segField<string>(
          '到时渐弱',
          SLEEP_FADE_SECONDS_CHOICES.map((seconds) => ({
            value: String(seconds),
            label: seconds === 0 ? '不渐弱' : `${seconds} 秒`,
          })),
          String(getSettings().playback.sleepFadeSeconds ?? 15),
          (value) => {
            patchSettings({ playback: { sleepFadeSeconds: Number(value) } });
          },
          '到点前把音量慢慢降下来，不会突然安静。',
        ),
        segField<SleepTimerAction>(
          '到点后',
          SLEEP_TIMER_ACTIONS.map((item) => ({ value: item.value, label: item.label })),
          getSettings().playback.sleepAction ?? 'pause',
          (value) => {
            patchSettings({ playback: { sleepAction: value } });
          },
        ),
      );

      // 系统音频：切换 Windows 默认播放设备（只在设置页出现，快捷设置里没有）。
      const systemAudio = () => section(
        '系统音频',
        (() => {
          const panel = createSystemAudioPanel();
          this.sheetScope?.add(() => panel.dispose());
          return panel.root;
        })(),
        (() => {
          const rows = createShortcutRows(['appOutput', 'systemOutput']);
          this.sheetScope?.add(() => rows.destroy());
          return h(
            'div',
            { class: 'field is-stacked' },
            h('div', { class: 'field-label', text: '切换快捷键' }),
            h('div', { class: 'field-hint', text: '和「快捷键」页同步：在这里录制后立刻生效，不用来回切页签。' }),
            rows.root,
          );
        })(),
      );

      // 麦克风混音：把本软件音乐 + 物理麦克风送到虚拟音频线，语音软件选 CABLE Output。
      const micMix = () => section(
        '麦克风混音',
        (() => {
          const panel = createMicMixPanel();
          this.sheetScope?.add(() => panel.dispose());
          return panel.root;
        })(),
      );

      // 音效（渐变 / 响度）
      const sound = section(
        '音效',
        toggleField('播放/暂停渐变', '开启后暂停淡出、播放淡入；关闭则瞬时切换', settings.playback.fadeEnabled, (value) => {
          patchSettings({ playback: { fadeEnabled: value } });
        }),
        toggleField(
          '音频反应',
          '采集播放音频做实时分析，驱动背景歌词与可视化；关闭后不再采集，效果会停在静态值。',
          settings.playback.audioReactive,
          (value) => {
            patchSettings({ playback: { audioReactive: value } });
          },
        ),
        sliderField('暂停淡出时长', FADE_OUT_MS.min, FADE_OUT_MS.max, FADE_OUT_MS.step, settings.playback.fadeOutMs, (value) => {
          patchSettings({ playback: { fadeOutMs: value } });
        }, (value) => `${value} ms`),
        sliderField('开始播放淡入时长', FADE_IN_MS.min, FADE_IN_MS.max, FADE_IN_MS.step, settings.playback.fadeInMs, (value) => {
          patchSettings({ playback: { fadeInMs: value } });
        }, (value) => `${value} ms`),
        segField(
          '渐变曲线',
          FADE_CURVES.map((item) => ({ value: item.value, label: item.label })),
          settings.playback.fadeCurve,
          (value) => patchSettings({ playback: { fadeCurve: value as FadeCurve } }),
          '平滑：两端缓；线性：匀速；指数：越到后面下降越快（更晚才没声）。',
        ),
        toggleField(
          '人声保留淡出',
          '暂停时先压低低频与高频（鼓/贝斯/镲片），让人声所在的频段多留一会儿',
          settings.playback.fadeVocal,
          (value) => patchSettings({ playback: { fadeVocal: value } }),
        ),
        sliderField(
          '人声尾音',
          FADE_VOCAL_TAIL_MS.min,
          FADE_VOCAL_TAIL_MS.max,
          FADE_VOCAL_TAIL_MS.step,
          settings.playback.fadeVocalTailMs,
          (value) => patchSettings({ playback: { fadeVocalTailMs: value } }),
          (value) => (value === 0 ? '关闭' : `${value} ms`),
        ),
        toggleField(
          '响度均衡',
          '按每首歌的整体响度自动补偿音量（目标约 -14 LUFS），QQ / 网易云 / 本地混播不再忽大忽小；需要该曲已分析。',
          loudnessEnabled(),
          (value) => {
            setLoudnessEnabled(value);
            this.applyLoudnessNow();
          },
        ),
        toggleField(
          '夜间模式',
          '压低峰值、抬高低处，小音量下更耐听；依赖响度均衡的分析数据。',
          nightModeEnabled(),
          (value) => {
            setNightModeEnabled(value);
            this.applyLoudnessNow();
          },
        ),
      );

      // 试听（悬停试听 / 预听）
      const preview = section(
        '试听',
        segField(
          '悬停试听延迟',
          chorusPreviewDelayChoices(),
          String(readChorusPreviewSettings().delayMs),
          (value) => {
            writeChorusPreviewSettings({ delayMs: Number(value) });
          },
          '鼠标在封面或歌曲行上停留多久开始试听；关闭后不再自动试听。试听中点击这首歌会从试听位置接着播。',
        ),
        segField<'intro' | 'chorus'>(
          '预听起点',
          CHORUS_PREVIEW_START_CHOICES,
          readChorusPreviewSettings().startAt,
          (value) => {
            writeChorusPreviewSettings({ startAt: value });
          },
          '从曲首开始更接近「先听个开头」；从高潮开始会直接进副歌。点击播放都会从预听听到的位置继续。',
        ),
        sliderField(
          '试听音量',
          10,
          100,
          5,
          Math.round(readChorusPreviewSettings().volume * 100),
          (value) => {
            writeChorusPreviewSettings({ volume: value / 100 });
          },
          (value) => `${value}%（相对正常播放）`,
        ),
        segField(
          '最长试听时长',
          CHORUS_PREVIEW_MAX_CHOICES,
          String(readChorusPreviewSettings().maxMs),
          (value) => {
            writeChorusPreviewSettings({ maxMs: Number(value) });
          },
          '到点自动停止；移开鼠标或点别处会更早停。',
        ),
        toggleField(
          '点击接管续播',
          '开启时，点击正在试听的歌会从试听位置无缝接着播；关闭时点击只当普通播放，试听先停、从曲首开始。',
          readChorusPreviewSettings().takeover,
          (value) => {
            writeChorusPreviewSettings({ takeover: value });
          },
        ),
      );

      const buildTransition = (): HTMLElement => {
        const transitionSection = buildCrossfadeSection(this.sheetScope);
        const labButton = h('button', { class: 'btn', text: '打开试放台' });
        labButton.addEventListener('click', () => this.openCrossfadeLab());
        const labRow = h(
          'div',
          { class: 'field is-stacked' },
          h(
            'div',
            {},
            h('div', { class: 'field-label', text: '过渡试放台' }),
            h('div', {
              class: 'field-hint',
              text: '把当前曲与下一首这次的过渡画成时间轴和两条增益曲线，并按真实时长模拟播放一遍（不出声），用来检查接点、时长与低频交接。',
            }),
          ),
          labButton,
        );
        const transitionPage = h('div', { class: 'crossfade-page' }, transitionSection, labRow);
        return transitionPage;
      };

      const analysisSection = () => buildAnalysisSection(this.sheetScope);
      const stemsModelsSection = () => buildStemsModelsSection(this.sheetScope);


      // 账号
      const accountSection = h('div', { class: 'section' }, h('h3', { class: 'section-title', text: '账号' }));
      for (const source of accountSourceIds() as AccountSource[]) {
        const info = accountOf(source);
        const issue = recentAccountIssues().find((item) => item.source === source);
        const expired = info.expired === true || (!info.loggedIn && issue !== undefined);
        const cookieLogin = sourceLoginMode(source) === 'cookie';
        const action = h('button', {
          class: 'btn',
          text: info.loggedIn ? '退出' : expired ? '重新登录' : cookieLogin ? '导入 Cookie' : '登录',
        });
        action.addEventListener('click', () => {
          if (info.loggedIn) {
            void logout(source).then(() => {
              toast(`已退出${SOURCE_LABEL[source]}`);
              this.sheet?.close();
              this.refreshAccountDependentViews();
            }).catch((error: unknown) => toast(`退出失败：${error instanceof Error ? error.message : String(error)}`, 'error'));
            return;
          }
          if (!cookieLogin) {
            this.sheet?.close();
            this.openLogin(source);
            return;
          }
          const label = SOURCE_LABEL[source] ?? source;
          const cookie = window.prompt(`粘贴浏览器里的${label} Cookie（需要 token、userid、dfid、mid）`, '');
          if (!cookie || !cookie.trim()) return;
          void this.importCookieFor(source, cookie.trim())
            .then(() => {
              toast(`${label} Cookie 已导入`);
              this.sheet?.close();
            })
            .catch((error: unknown) => {
              toast(`导入失败：${error instanceof Error ? error.message : String(error)}`, 'error');
            });
        });
        accountSection.append(
          h(
            'div',
            { class: 'field account-setting-row' },
            h(
              'div',
              { class: 'account-setting-id' },
              info.avatarDataUrl
                ? h('img', { class: 'account-row-avatar', src: info.avatarDataUrl, alt: '' })
                : h('span', { class: 'account-row-avatar account-dot', text: sourceMeta(source).short }),
              h('div', {
                class: 'field-label',
                text: `${SOURCE_LABEL[source]}${
                  info.loggedIn
                    ? ` · ${info.nickname ?? ''}`
                    : expired
                      ? ' · 登录已失效'
                      : ' · 未登录'
                }`,
              }),
            ),
            action,
          ),
        );
      }
      const verifyBtn = h(
        'button',
        { class: 'btn', title: '立即检查两个平台的登录状态' },
        icon('refresh', 16),
        h('span', { text: '检查登录状态' }),
      );
      verifyBtn.addEventListener('click', () => {
        verifyBtn.disabled = true;
        void verifyAccounts()
          .then((found) => {
            toast(
              found.length > 0 ? `发现 ${found.length} 个平台登录已失效` : '登录状态正常',
              found.length > 0 ? 'error' : 'info',
            );
          })
          .finally(() => {
            verifyBtn.disabled = false;
          });
      });
      accountSection.append(
        h(
          'div',
          { class: 'field' },
          h('div', { class: 'field-label', text: '登录检测' }),
          verifyBtn,
        ),
        h('div', {
          class: 'field-hint',
          text: '启动后与每 5 分钟自动检查一次；掉登录会在界面右下角提醒，窗口在托盘时会弹系统气泡。',
        }),
      );

      // 刷新与本地库
      const buildStorage = (): HTMLElement => {
        const tools = section(
          '存储',
          (() => {
            const btn = h('button', { class: 'btn', title: '刷新个人库' }, icon('refresh', 16), h('span', { text: '刷新个人库' }));
            btn.addEventListener('click', () => {
              void refreshLibrary().then(() => {
                this.likedCache.clear();
                toast('个人库已刷新');
                this.sheet?.close();
                void this.showLiked();
              });
            });
            return h('div', { class: 'field' }, h('div', { class: 'field-label', text: '重新同步收藏与歌单' }), btn);
          })(),
          (() => {
            const btn = h('button', { class: 'btn' }, icon('folder', 16), h('span', { text: '选择文件夹' }));
            btn.addEventListener('click', () => {
              this.sheet?.close();
              pickLocalFolder();
            });
            return h('div', { class: 'field' }, h('div', { class: 'field-label', text: '本地歌曲文件夹' }), btn);
          })(),
          (() => {
            const presets = buildSettingsPresetPanel({
              getSettings,
              getAppVersion: () => updateSnapshot().currentVersion || '未知',
            });
            this.sheetScope?.add(() => presets.dispose());
            return h(
              'div',
              { class: 'field is-stacked' },
              h('div', { class: 'field-label', text: '设置预设' }),
              h('div', {
                class: 'field-hint',
                text: '保存当前全部设置、歌词与文字效果；可导出、导入，也能加载以前版本保存的预设。',
              }),
              presets.element,
            );
          })(),
          (() => {
            const fileInput = h('input', {
              class: 'playlist-io-file',
              type: 'file',
              accept: '.json,.m3u,.m3u8,application/json,audio/x-mpegurl,audio/mpegurl',
            });
            const downloadText = (fileName: string, content: string, mime: string): void => {
              const url = URL.createObjectURL(new Blob([content], { type: mime }));
              const link = h('a', { href: url, download: fileName });
              document.body.append(link);
              link.click();
              link.remove();
              window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
            };
            const exportJsonBtn = h('button', { class: 'btn', type: 'button' }, icon('download', 16), h('span', { text: '导出队列 JSON' }));
            exportJsonBtn.addEventListener('click', () => {
              const state = playerState();
              if (state.queue.length === 0) {
                toast('当前播放队列为空', 'info');
                return;
              }
              const name = state.track?.title ? `${state.track.title} 队列` : 'Zilux2 播放队列';
              const safe = name.replace(/[\\/:*?"<>|]+/g, ' ').trim();
              downloadText(`${safe}.zilux2-playlist.json`, exportPlaylistJson(name, state.queue), 'application/json');
              toast(`已导出 ${state.queue.length} 首歌的队列`);
            });
            const exportM3uBtn = h('button', { class: 'btn', type: 'button' }, icon('download', 16), h('span', { text: '导出 M3U' }));
            exportM3uBtn.addEventListener('click', () => {
              const state = playerState();
              if (state.queue.length === 0) {
                toast('当前播放队列为空', 'info');
                return;
              }
              const name = state.track?.title ? `${state.track.title} 队列` : 'Zilux2 播放队列';
              const safe = name.replace(/[\\/:*?"<>|]+/g, ' ').trim();
              downloadText(`${safe}.m3u8`, exportPlaylistM3u(name, state.queue), 'audio/x-mpegurl');
              toast(`已导出 ${state.queue.length} 首歌的 M3U 歌单`);
            });
            const importBtn = h('button', { class: 'btn', type: 'button' }, icon('folder', 16), h('span', { text: '导入歌单' }));
            importBtn.addEventListener('click', () => {
              fileInput.value = '';
              fileInput.click();
            });
            fileInput.addEventListener('change', () => {
              const file = fileInput.files && fileInput.files.length > 0 ? fileInput.files[0] : null;
              if (!file) return;
              void (async () => {
                importBtn.disabled = true;
                try {
                  const parsed: ParsedPlaylist = parsePlaylist(await file.text(), file.name);
                  const resolved: OnlineTrack[] = [];
                  let unresolved = 0;
                  for (const entry of parsed.entries) {
                    if ('track' in entry) {
                      resolved.push(entry.track);
                      continue;
                    }
                    const query = playlistQuery(entry);
                    if (!query) {
                      unresolved += 1;
                      continue;
                    }
                    const key = (value: string): string => value.toLowerCase().replace(/[\s\-_·・'’()（）[\]【】]/g, '');
                    const wantTitle = key(entry.query.title);
                    const wantArtist = key(entry.query.artist);
                    const sources = sourceIds().filter((source) => source !== 'local');
                    if (sources.length === 0) sources.push('netease', 'qq', 'kugou');
                    let found: OnlineTrack | null = null;
                    for (const source of sources) {
                      try {
                        const result = await searchOnline(source as OnlineSource, query, 5);
                        found =
                          result.tracks.find((track) => {
                            const title = key(track.title);
                            const artist = key(track.artist);
                            const titleOk = title === wantTitle || title.includes(wantTitle) || wantTitle.includes(title);
                            const artistOk = !wantArtist || artist.includes(wantArtist) || wantArtist.includes(artist);
                            return titleOk && artistOk;
                          }) ?? null;
                      } catch {
                        /* 单个平台搜索失败时继续尝试下一个平台 */
                      }
                      if (found) break;
                    }
                    if (found) resolved.push(found);
                    else unresolved += 1;
                  }
                  const state = playerState();
                  const merged = mergePlaylist(state.queue, resolved);
                  if (merged.added === 0) {
                    toast(
                      `没有新增歌曲：${merged.duplicates} 首已在队列中${unresolved > 0 ? `，${unresolved} 首未找到匹配` : ''}`,
                      'info',
                    );
                    return;
                  }
                  if (state.queue.length === 0 || !state.track) {
                    replaceQueue(merged.tracks);
                  } else {
                    for (const track of merged.tracks.slice(state.queue.length)) queueAppend(track);
                  }
                  const missingNote = unresolved > 0 ? `，${unresolved} 首未找到匹配` : '';
                  toast(`已导入「${parsed.name}」：新增 ${merged.added} 首，跳过 ${merged.duplicates} 首重复${missingNote}`);
                } catch (error) {
                  toast(error instanceof Error ? error.message : '歌单导入失败', 'error');
                } finally {
                  importBtn.disabled = false;
                  fileInput.value = '';
                }
              })();
            });
            return h(
              'div',
              { class: 'field is-stacked' },
              h('div', { class: 'field-label', text: '歌单导入导出' }),
              h('div', {
                class: 'field-hint',
                text: '导出当前播放队列为 Zilux2 JSON 或通用 M3U；导入时按平台 ID 与歌名歌手跨平台去重，普通 M3U 会自动搜索匹配并追加到当前队列。',
              }),
              h('div', { class: 'playlist-io-actions' }, exportJsonBtn, exportM3uBtn, importBtn, fileInput),
            );
          })(),
        );

        // 缓存三项（占用 / 上限 / 位置）跟在「数据」字段后面，实验功能再往后。
        tools.append(...this.buildCacheFields());

        // 实验功能：实验来源默认关闭，只有在这里显式开启后，搜索等页面才会出现。
        const experimental = section('实验功能');
        for (const info of Object.values(EXPERIMENTAL_SOURCES)) {
          const on = experimentalSourceEnabled(info.id);
          const apply = (next: boolean): void => {
            sw.setValue(next);
            setExperimentalSourceEnabled(info.id, next);
            if (!next && this.searchSource === (info.id as OnlineSource)) this.searchSource = 'all';
            this.renderSearchTabs();
            toast(next ? `已开启实验来源「${info.label}」，搜索页可见` : `已关闭实验来源「${info.label}」`);
          };
          // 确认弹窗放在 pillSwitch 的 onChange 内：避免"自带 handler + 额外 click"两条路径各改一次状态。
          const sw = this.pillSwitch(on, (next) => {
            if (!next) {
              apply(false);
              return;
            }
            if (experimentalSourceEnabled(info.id)) return;
            void confirmDialog({
              title: `启用「${info.label}」`,
              message: '这是一个来自第三方站点的实验来源，接口可能随时失效、改动或被封禁。',
              detail: info.confirm,
              confirmText: '我已了解，开启',
              tone: 'default',
            }).then((ok) => {
              if (!ok) sw.setValue(false);
              else apply(true);
            });
          });
          const head = h(
            'div',
            { class: 'field' },
            h(
              'div',
              {},
              h('div', { class: 'field-label', text: `${info.label}（实验来源）` }),
              h('div', { class: 'field-hint', text: info.summary }),
            ),
            sw.root,
          );
          const risk = h(
            'div',
            { class: 'experimental-risk' },
            h('div', { class: 'experimental-risk-title', text: '风险说明：开启即视为你已知悉，并自行承担相应后果' }),
            ...info.risks.map((line) => h('div', { class: 'experimental-risk-line', text: '· ' + line })),
          );
          experimental.append(head, risk);
          if (info.id === 'mvmp3') {
            // 本地缓存：播放过的实验来源歌曲会自动落盘，二次播放/断网直接读本地文件。
            const cacheHint = h('div', { class: 'field-hint', text: on ? '正在读取本地缓存…' : '开启后播放过的歌会自动存到本机。' });
            const fmtBytes = (bytes: number): string => {
              if (bytes >= 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
              if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
              return `${Math.max(0, Math.round(bytes / 1024))} KB`;
            };
            const applyStat = (stat: { count: number; bytes: number }): void => {
              cacheHint.textContent =
                stat.count > 0
                  ? `已缓存 ${stat.count} 首（${fmtBytes(stat.bytes)}），再次播放会直接读本地文件。`
                  : '还没有缓存。搜索并播放过的歌会自动存到本机。';
            };
            const clearBtn = h('button', { class: 'btn', title: '清空本地缓存' }, icon('refresh', 16), h('span', { text: '清空' }));
            clearBtn.addEventListener('click', () => {
              void confirmDialog({
                title: '清空本地缓存',
                message: '清空实验来源的本地缓存？',
                detail: '已经下载到下载目录的实验来源歌曲也会被删除，且无法还原。',
                confirmText: '清空缓存',
                tone: 'danger',
                iconName: 'refresh',
              }).then((ok) => {
                if (!ok) return;
                void clearMvmp3Cache()
                  .then((stat) => {
                    applyStat(stat);
                    toast('实验来源缓存已清空');
                  })
                  .catch((error: unknown) => {
                    toast(`清空失败：${error instanceof Error ? error.message : String(error)}`, 'error');
                  });
              });
            });
            if (on) {
              void fetchMvmp3Cache().then(applyStat).catch(() => {
                cacheHint.textContent = '缓存统计暂时不可用。';
              });
            }
            experimental.append(
              h('div', { class: 'field' }, h('div', {}, h('div', { class: 'field-label', text: '本地缓存' }), cacheHint), clearBtn),
            );
          }
        }

        // 「数据」和「实验功能」合并成一页「存储」：实验来源的开关/风险说明并进同一页，
        // 少一个左侧导航项，也避免用户在两处找缓存与导入导出。
        if (hasExperimentalSources()) {
          tools.append(h('h3', { class: 'section-title', text: '实验功能' }));
          for (const child of Array.from(experimental.children)) {
            if (!child.classList.contains('section-title')) tools.append(child);
          }
        }
        return tools;
      };

      // 均衡器：10 段增益（-12..12dB），预设按钮与滑块双向同步。
      const buildEq = (): HTMLElement => {
        const settings = getSettings();
        const eqGains = [...settings.playback.eqGains];
        let eqEnabled = settings.playback.eqEnabled;
        const eqValueLabels: HTMLDivElement[] = [];
        const eqSliders: HTMLInputElement[] = [];
        const eqBands = h('div', { class: 'eq-bands' });
        const presetSeg = h('div', { class: 'seg eq-presets' });
        const eqCurve = createEqCurve({
          height: 150,
          interactive: true,
          onChange: (nextGains) => {
            nextGains.forEach((gain, index) => {
              eqGains[index] = gain;
              paintEqGain(index);
            });
            presetSeg.querySelectorAll('.seg-btn').forEach((node) => node.classList.remove('is-on'));
            if (!eqEnabled) {
              eqEnabled = true;
              paintEqEnabled();
            }
          },
          onCommit: (nextGains) => {
            patchSettings({ playback: { eqEnabled: true, eqGains: [...nextGains] } });
          },
        });
        this.sheetScope?.add(() => eqCurve.destroy());
        eqCurve.setGains(eqGains);
        const eqSwitch = this.pillSwitch(eqEnabled, (next) => {
          eqEnabled = next;
          paintEqEnabled();
          patchSettings({ playback: { eqEnabled } });
        });
        const paintEqEnabled = (): void => {
          eqSwitch.setValue(eqEnabled);
          eqBands.classList.toggle('is-disabled', !eqEnabled);
          eqCurve.setEnabled(eqEnabled);
        };
        const paintEqGain = (index: number): void => {
          const gain = eqGains[index] ?? 0;
          eqValueLabels[index].textContent = gain > 0 ? `+${gain}` : String(gain);
          if (eqSliders[index].value !== String(gain)) eqSliders[index].value = String(gain);
        };
        // 拖动 EQ 滑块时先立即应用一次，之后 150 ms 合并写入；关闭面板前把尾随值补发。
        let eqPatchTimer = 0;
        let eqPatchPending = false;
        const commitEqPatch = (): void => {
          eqPatchPending = false;
          patchSettings({ playback: { eqEnabled: true, eqGains: [...eqGains] } });
        };
        const scheduleEqPatch = (): void => {
          eqPatchPending = true;
          if (eqPatchTimer) return;
          commitEqPatch();
          eqPatchTimer = window.setTimeout(() => {
            eqPatchTimer = 0;
            if (eqPatchPending) commitEqPatch();
          }, 150);
        };
        this.sheetScope?.add(() => {
          if (!eqPatchTimer) return;
          window.clearTimeout(eqPatchTimer);
          eqPatchTimer = 0;
          if (eqPatchPending) commitEqPatch();
        });
        EQ_BAND_FREQS.forEach((freq, index) => {
          const initialGain = eqGains[index] ?? 0;
          const valueLabel = h('div', { class: 'eq-band-value', text: initialGain > 0 ? `+${initialGain}` : String(initialGain) });
          const slider = h('input', {
            class: 'slider eq-slider',
            type: 'range',
            min: String(EQ_GAIN_MIN),
            max: String(EQ_GAIN_MAX),
            step: '1',
            value: String(eqGains[index] ?? 0),
          }) as HTMLInputElement;
          slider.addEventListener('input', () => {
            eqGains[index] = Number(slider.value);
            paintEqGain(index);
            eqCurve.setGains(eqGains);
            presetSeg.querySelectorAll('.seg-btn').forEach((node) => node.classList.remove('is-on'));
            if (!eqEnabled) {
              eqEnabled = true;
              paintEqEnabled();
            }
            scheduleEqPatch();
          });
          eqValueLabels.push(valueLabel);
          eqSliders.push(slider);
          eqBands.append(
            h(
              'div',
              { class: 'eq-band' },
              valueLabel,
              slider,
              h('div', { class: 'eq-band-freq', text: freq >= 1000 ? `${freq / 1000}k` : String(freq) }),
            ),
          );
        });
        const applyEqPreset = (preset: EqPreset): void => {
          const gains = EQ_PRESETS[preset];
          gains.forEach((gain, index) => {
            eqGains[index] = gain;
          });
          eqSliders.forEach((_slider, index) => paintEqGain(index));
          eqCurve.setGains(eqGains);
          presetSeg.querySelectorAll('.seg-btn').forEach((node) => {
            node.classList.toggle('is-on', node.getAttribute('data-preset') === preset);
          });
          eqEnabled = true;
          paintEqEnabled();
          patchSettings({ playback: { eqEnabled: true, eqPreset: preset, eqGains: [...eqGains] } });
        };
        EQ_PRESET_IDS.forEach((preset) => {
          const btn = h('button', { class: `seg-btn${settings.playback.eqPreset === preset ? ' is-on' : ''}`, text: EQ_PRESET_LABELS[preset] });
          btn.setAttribute('data-preset', preset);
          btn.addEventListener('click', () => applyEqPreset(preset));
          presetSeg.append(btn);
        });
        const eqReset = h('button', { class: 'btn', text: '恢复默认' });
        eqReset.addEventListener('click', () => {
          EQ_PRESETS.flat.forEach((gain, index) => {
            eqGains[index] = gain;
          });
          eqSliders.forEach((_slider, index) => paintEqGain(index));
          eqCurve.setGains(eqGains);
          presetSeg.querySelectorAll('.seg-btn').forEach((node) => {
            node.classList.toggle('is-on', node.getAttribute('data-preset') === 'flat');
          });
          if (!eqEnabled) {
            eqEnabled = true;
            paintEqEnabled();
          }
          patchSettings({ playback: { eqEnabled: true, eqPreset: 'flat', eqGains: [...eqGains] } });
        });
        paintEqEnabled();
        const eqSection = section(
          '均衡器',
          h(
            'div',
            { class: 'field' },
            h(
              'div',
              {},
              h('div', { class: 'field-label', text: '启用均衡器' }),
              h('div', { class: 'field-hint', text: '10 段音频增益；关闭时声音直通。手动调节会自动开启。' }),
            ),
            eqSwitch.root,
          ),
          h('div', { class: 'field is-stacked' }, h('div', { class: 'field-label', text: '预设' }), presetSeg),
          (() => {
            const manager = buildEqPresetManager({
              getGains: () => [...eqGains],
              onApply: (gains) => {
                gains.forEach((gain, index) => {
                  eqGains[index] = gain;
                });
                eqSliders.forEach((_slider, index) => paintEqGain(index));
                eqCurve.setGains(eqGains);
                presetSeg.querySelectorAll('.seg-btn').forEach((node) => node.classList.remove('is-on'));
                if (!eqEnabled) {
                  eqEnabled = true;
                  paintEqEnabled();
                }
                patchSettings({ playback: { eqEnabled: true, eqGains: [...eqGains] } });
                toast('已应用自定义 EQ 预设');
              },
              confirmDelete: (preset) =>
                confirmDialog({
                  title: '删除自定义预设',
                  message: `删除「${preset.name}」？`,
                  detail: '只删除预设记录，不影响当前正在使用的增益。',
                  confirmText: '删除',
                  tone: 'danger',
                  iconName: 'trash',
                }),
            });
            this.sheetScope?.add(() => manager.dispose());
            return h(
              'div',
              { class: 'field is-stacked' },
              h('div', { class: 'field-label', text: '自定义预设' }),
              h('div', { class: 'field-hint', text: '保存当前 10 段增益为预设，下次一键还原。' }),
              manager.element,
            );
          })(),
          h(
            'div',
            { class: 'eq-curve-card' },
            eqCurve.canvas,
            h('div', { class: 'eq-curve-hint', text: '拖动曲线上的节点即可调节对应频段，滑块与曲线双向同步。' }),
          ),
          eqBands,
          h(
            'div',
            { class: 'field' },
            h('div', {}, h('div', { class: 'field-hint', text: '低频（左）→ 高频（右），单位 dB。' })),
            eqReset,
          ),
        );
        return eqSection;
      };

      const downloadsSection = () => this.buildDownloadsSection(section, segField, toggleField);
      const shortcutsSection = () => this.buildShortcutsSection(section);
      const updatesSection = this.buildUpdatesSection(section, toggleField, segField);
      const developer = () => this.buildDeveloperSection(section);

      // 父开关 → 子项禁用：通用自启子项、桌面歌词 8 项、渐变 5 项、更新方式。
      const syncConditionalFields = (): void => {
        const state = getSettings();
        const hideOnLaunch = fieldByLabel(general, '自启动时不显示窗口');
        if (hideOnLaunch) setControlDisabled(hideOnLaunch, !state.general.autoLaunch);
        for (const label of [
          '桌面歌词样式', '悬浮行数', '悬浮卡片宽度',
          '桌面歌词字号', '桌面歌词粗细', '桌面歌词底色', '桌面歌词锁定', '桌面歌词置顶',
        ]) {
          const field = fieldByLabel(general, label);
          if (field) setControlDisabled(field, !state.general.desktopLyrics);
        }
        for (const label of ['暂停淡出时长', '开始播放淡入时长', '渐变曲线', '人声保留淡出']) {
          const field = fieldByLabel(sound, label);
          if (field) setControlDisabled(field, !state.playback.fadeEnabled);
        }
        const vocalTail = fieldByLabel(sound, '人声尾音');
        if (vocalTail) setControlDisabled(vocalTail, !state.playback.fadeEnabled || !state.playback.fadeVocal);
        const updateMode = fieldByLabel(updatesSection, '更新方式');
        if (updateMode) setControlDisabled(updateMode, !state.updates.autoCheck);
      };
      syncConditionalFields();
      const unsubscribeConditional = onSettingsChange((next, { previous }) => {
        if (previous.general.autoLaunch !== next.general.autoLaunch ||
            previous.general.desktopLyrics !== next.general.desktopLyrics ||
            previous.playback.fadeEnabled !== next.playback.fadeEnabled ||
            previous.playback.fadeVocal !== next.playback.fadeVocal ||
            previous.updates.autoCheck !== next.updates.autoCheck) syncConditionalFields();
      });
      this.sheetScope?.add(unsubscribeConditional);

      // 两级设置：左侧主选项，右上子选项（分类没有子项时不出子选项条）。
      type SettingsEntry = { key: string; label: string; node: HTMLElement | (() => HTMLElement); sub?: boolean; heading?: boolean };
      this.sheetScope?.add(() => {
        this.settingsPaneRefreshers = [];
        this.settingsSheetRoot = null;
      });
      const guidePane = () => buildGuideSettingsPanel(() => this.sheet?.close());
      const liveOutputPane = (): HTMLElement => {
        const panel = buildLiveLyricsSettingsSection();
        this.sheetScope?.add(panel.dispose);
        return panel.element;
      };
      const pluginPages = pluginFullPages();
      const pluginsPane = (): HTMLElement => {
        const panel = buildPluginSettingsSection(id => pluginPages.filter(page => page.pluginId === id).map(page => ({
          title: page.spec.title,
          open: () => activate(`plugin:${id}::${page.spec.key}`),
        })));
        this.sheetScope?.add(panel.dispose);
        return panel.element;
      };
      const entries: SettingsEntry[] = [
        { key: 'general', label: '通用', node: general },
        { key: 'guide', label: '操作说明', node: guidePane },
        { key: 'appearance', label: '外观', node: appearance },
        { key: 'playback', label: '播放', node: playback },
        { key: 'systemAudio', label: '系统音频', node: systemAudio },
        { key: 'micMix', label: '麦克风混音', node: micMix },
        { key: 'sound', label: '音效', node: sound },
        { key: 'preview', label: '试听', node: preview },
        { key: 'transition', label: '过渡', node: buildTransition },
        { key: 'analysis', label: '分析', node: analysisSection },
        { key: 'models', label: '模型', node: stemsModelsSection },
        { key: 'shortcuts', label: '快捷键', node: shortcutsSection },
        { key: 'eq', label: '均衡器', node: buildEq },
        { key: 'downloads', label: '下载', node: downloadsSection },
        { key: 'liveOutput', label: 'OBS录制/直播设置', node: liveOutputPane },
        { key: 'plugins', label: '插件', node: pluginsPane },
        { key: 'updates', label: '更新', node: updatesSection },
        { key: 'account', label: '账号', node: accountSection },
        { key: 'data', label: '存储', node: buildStorage },
        { key: 'developer', label: '开发者', node: developer },
      ];
      // 插件通过 ctx.settings.page / ctx.quick.page 注册的完整设置页：自动挂进左侧导航，
      // 点击时按需构建，样式沿用现有 .section/.field.set-row 体系。
      for (const page of pluginPages) {
        const pageKey = `plugin:${page.pluginId}::${page.spec.key}`;
        if (entries.some((entry) => entry.key === pageKey)) continue;
        entries.push({
          key: pageKey,
          label: page.spec.section || page.spec.title,
          node: () => buildPluginFullSettingsPage(pageKey, this.sheetScope ?? undefined),
        });
      }
      // 插件设置页随插件启停实时增删：设置弹窗开着时（例如正在「插件」页里停用 / 卸载一个功能插件），
      // 左侧导航立刻跟着增删；正停在被撤掉的那一页时退回「插件」页，而不是留一个「插件已停用」的空壳。
      const pluginPagesSignature = (list: ReturnType<typeof pluginFullPages>): string => list
        .map((item) => `plugin:${item.pluginId}::${item.spec.key}:${item.spec.section || item.spec.title}`)
        .join('|');
      let lastPluginPagesSignature = pluginPagesSignature(pluginPages);
      this.sheetScope?.add(onPluginQuickSettingsChanged(() => {
        const nextPages = pluginFullPages();
        const nextSignature = pluginPagesSignature(nextPages);
        if (nextSignature === lastPluginPagesSignature) return;
        lastPluginPagesSignature = nextSignature;
        const has = (key: string): boolean => entries.some((entry) => entry.key === key && !key.startsWith('plugin:'))
          || nextPages.some((page) => `plugin:${page.pluginId}::${page.spec.key}` === key);
        const current = this.settingsPaneKey;
        const target = has(current) ? current : current.startsWith('plugin:') ? 'plugins' : 'general';
        queueMicrotask(() => {
          if (this.sheet?.root !== this.settingsSheetRoot) return;
          this.openSettingsSheet(target);
        });
      }));
      const nav = h('div', {
        class: 'settings-nav',
        role: 'tablist',
        'aria-label': '设置分类',
        'aria-orientation': 'vertical',
      });
      const navShell = h('div', { class: 'settings-nav-shell' });
      const navThumb = h('div', { class: 'settings-nav-thumb' });
      nav.append(navThumb);
      navShell.append(nav);
      const content = h('div', { class: 'settings-content' });
      const panes = new Map<string, HTMLElement>();
      const navBtns = new Map<string, HTMLButtonElement>();
      const subnavs = new Map<string, SettingsSubnav>();
      let refreshResetBtn: () => void = () => {};
      // 滑块定位 / 动画 / 键盘 / ARIA / 滚动跟随统一由 switchControl.ts 接管（navThumb 占位供内核认领）。
      const syncNavScroll = (): void => {
        const top = nav.scrollTop;
        const maxScroll = Math.max(0, nav.scrollHeight - nav.clientHeight);
        navShell.classList.toggle('is-scrollable-up', top > 1);
        navShell.classList.toggle('is-scrollable-down', top < maxScroll - 1);
      };
      nav.addEventListener('scroll', syncNavScroll, { passive: true });
      const navResizeObserver = new ResizeObserver(() => {
        syncNavScroll();
        refreshSwitchControls(nav, false);
      });
      navResizeObserver.observe(nav);
      // 自定义字体就绪可能改变带标题分组的行高：只重测一次滑块位置，不重建任何节点。
      void document.fonts?.ready?.then(() => {
        if (!nav.isConnected) return;
        refreshSwitchControls(nav, false);
        syncNavScroll();
      });
      const initialKey = entries.some((entry) => entry.key === paneKey) ? paneKey : entries[0]?.key ?? 'general';
      // Keep the navigation stable. Expensive panes acquire devices, canvases
      // and subscriptions only on first visit (or when indexing a field search).
      const ensurePane = (entry: SettingsEntry): HTMLElement => {
        const pane = panes.get(entry.key)!;
        if (pane.firstElementChild) return pane.firstElementChild as HTMLElement;
        const node = typeof entry.node === 'function' ? entry.node() : entry.node;
        const subnav = decorateSettingsSubnav(
          node,
          SETTINGS_SUBNAV[entry.key] ?? [],
          this.settingsSubKeys[entry.key] ?? '',
          (subKey) => {
            this.settingsSubKeys[entry.key] = subKey;
          },
        );
        if (subnav) subnavs.set(entry.key, subnav);
        // 壁纸这页没有 section-title，decorate 会把子选项条插在第一个子面板之后；
        // 它的位置应该是整页最上面，所以挪到第一个子节点。
        const paneNote = SETTINGS_PANE_NOTES[entry.key];
        if (paneNote && entry.key !== 'plugins') {
          node.prepend(h('div', { class: 'settings-pane-note', text: paneNote }));
        }
        pane.append(node);
        return node;
      };
      let activeKey = initialKey;
      this.settingsPaneKey = initialKey;
      const activate = (key: string, animate = true): void => {
        const entry = entries.find(item => item.key === key);
        if (!entry) return;
        ensurePane(entry);
        if (key !== activeKey) {
          for (const name of [activeKey, key]) {
            const on = name === key;
            const btn = navBtns.get(name)!;
            btn.classList.toggle('is-on', on);
            btn.setAttribute('aria-selected', String(on));
            btn.tabIndex = on ? 0 : -1;
            panes.get(name)!.hidden = !on;
          }
          this.settingsPaneKey = activeKey = key;
          refreshResetBtn();
        }
        // 同步交给共享内核落位：首次（或 animate=false）即时落位，用户切换走弹簧过渡。
        refreshSwitchControls(nav, animate);
        window.requestAnimationFrame(() => {
          if (!body.isConnected || activeKey !== key) return;
          refreshSwitchControls(nav, false);
          subnavs.get(key)?.remeasure();
        });
        if (this.settingsSheetRoot) guideSettingsPaneEntered(key);
      };
      entries.forEach((entry) => {
        if (entry.heading) {
          nav.append(h('div', { class: 'settings-nav-heading', text: entry.label }));
          return;
        }
        const paneNote = SETTINGS_PANE_NOTES[entry.key];
        const pane = h('div', { class: 'settings-pane', role: 'tabpanel' });
        pane.hidden = entry.key !== initialKey;
        panes.set(entry.key, pane);
        content.append(pane);
        if (!pane.hidden || typeof entry.node !== 'function') ensurePane(entry);
        const btn = h('button', {
          class: `settings-nav-btn${entry.sub ? ' is-sub' : ''}${entry.key === initialKey ? ' is-on' : ''}`,
          type: 'button',
          role: 'tab',
          'aria-selected': entry.key === initialKey ? 'true' : 'false',
          text: entry.label,
        });
        btn.tabIndex = entry.key === initialKey ? 0 : -1;
        btn.dataset.guide = entry.key === 'guide' ? 'settings-guide' : `settings-${entry.key}`;
        if (paneNote) btn.title = paneNote;
        btn.addEventListener('click', () => activate(entry.key));
        navBtns.set(entry.key, btn);
        nav.append(btn);
      });

      // 设置搜索：按分类、子选项、字段标签和页面说明匹配；点击命中项后直接切页并滚到字段。
      type SettingsSearchHit = {
        key: string;
        sub: string;
        label: string;
        place: string;
        el: HTMLElement | null;
      };
      const searchIndex: SettingsSearchHit[] = [];
      const indexForSearch = (): void => {
        if (searchIndex.length) return;
        for (const entry of entries) {
          if (entry.heading) continue;
          const specs = SETTINGS_SUBNAV[entry.key] ?? [];
          searchIndex.push({ key: entry.key, sub: '', label: entry.label, place: entry.label, el: null });
          for (const spec of specs) {
            searchIndex.push({
              key: entry.key,
              sub: spec.key,
              label: spec.label,
              place: `${entry.label} · ${spec.label}`,
              el: null,
            });
          }
          const seenLabels = new Set<string>();
          ensurePane(entry).querySelectorAll<HTMLElement>('.field-label, .settings-pane-note').forEach((el) => {
            const label = (el.textContent ?? '').replace(/\s+/g, ' ').trim();
            if (!label || label.length > 64) return;
            const sub = el.closest<HTMLElement>('.settings-subpane')?.dataset.subnav ?? '';
            const dedupe = `${entry.key}\u0000${sub}\u0000${label}`;
            if (seenLabels.has(dedupe)) return;
            seenLabels.add(dedupe);
            const subLabel = specs.find((spec) => spec.key === sub)?.label ?? sub;
            const place = subLabel ? `${entry.label} · ${subLabel}` : entry.label;
            searchIndex.push({ key: entry.key, sub, label, place, el });
          });
        }
      };
      const searchInput = h('input', {
        class: 'settings-search-input',
        type: 'search',
        placeholder: '搜索设置项…',
        'aria-label': '搜索设置项',
        autocomplete: 'off',
        spellcheck: 'false',
        role: 'combobox',
        'aria-expanded': 'false',
        'aria-controls': 'settings-search-results',
      });
      const searchResults = h('div', {
        class: 'settings-search-results',
        id: 'settings-search-results',
        role: 'listbox',
        hidden: true,
      });
      const searchEmpty = h('div', {
        class: 'settings-search-empty',
        hidden: true,
        text: '没有匹配的设置项，试试“音频”“歌词”或“桌面胶囊”。',
      });
      const searchWrap = h(
        'div',
        { class: 'settings-search' },
        h('span', { class: 'settings-search-icon', 'aria-hidden': 'true' }, icon('search', 15)),
        searchInput,
        searchResults,
        searchEmpty,
      );
      let searchMatches: SettingsSearchHit[] = [];
      let searchCursor = -1;
      const closeSearchResults = (): void => {
        searchResults.hidden = true;
        searchInput.setAttribute('aria-expanded', 'false');
      };
      const jumpToSearchHit = (hit: SettingsSearchHit): void => {
        closeSearchResults();
        searchCursor = -1;
        activate(hit.key, false);
        if (hit.sub) subnavs.get(hit.key)?.activate(hit.sub, false);
        window.requestAnimationFrame(() => {
          const el = hit.el;
          if (!el?.isConnected) return;
          const contentTop = content.getBoundingClientRect().top;
          const offset = el.getBoundingClientRect().top - contentTop + content.scrollTop;
          content.scrollTo({ top: Math.max(0, offset - Math.max(80, content.clientHeight * 0.32)), behavior: 'smooth' });
          el.classList.remove('settings-search-hit');
          void el.offsetWidth;
          el.classList.add('settings-search-hit');
          window.setTimeout(() => el.classList.remove('settings-search-hit'), 1800);
        });
      };
      const renderSearchResults = (): void => {
        const raw = searchInput.value.trim().toLowerCase();
        searchCursor = -1;
        if (!raw) {
          searchMatches = [];
          searchResults.replaceChildren();
          searchResults.hidden = true;
          searchEmpty.hidden = true;
          searchInput.setAttribute('aria-expanded', 'false');
          return;
        }
        const terms = raw.split(/\s+/).filter(Boolean);
        indexForSearch();
        searchMatches = searchIndex
          .filter((hit) => {
            const hay = `${hit.label} ${hit.place} ${SETTINGS_PANE_NOTES[hit.key] ?? ''}`.toLowerCase();
            return terms.every((term) => hay.includes(term));
          })
          .sort((a, b) => {
            const rank = (hit: SettingsSearchHit): number =>
              hit.label.toLowerCase() === raw ? 0 : hit.label.toLowerCase().startsWith(raw) ? 1 : 2;
            return rank(a) - rank(b) || a.label.length - b.label.length;
          })
          .slice(0, 14);
        searchResults.replaceChildren();
        searchEmpty.hidden = searchMatches.length > 0;
        searchResults.hidden = searchMatches.length === 0;
        searchInput.setAttribute('aria-expanded', String(searchMatches.length > 0));
        searchMatches.forEach((hit) => {
          const item = h(
            'button',
            {
              class: 'settings-search-item',
              type: 'button',
              role: 'option',
              title: `${hit.place} · ${hit.label}`,
            },
            h('span', { class: 'settings-search-label', text: hit.label }),
            h('span', { class: 'settings-search-place', text: hit.place }),
          );
          item.addEventListener('mousedown', (event) => event.preventDefault());
          item.addEventListener('click', () => jumpToSearchHit(hit));
          searchResults.append(item);
        });
      };
      searchInput.addEventListener('input', renderSearchResults);
      searchInput.addEventListener('focus', () => {
        if (searchInput.value.trim()) renderSearchResults();
      });
      searchWrap.addEventListener('focusout', () => {
        window.setTimeout(() => {
          if (!searchWrap.matches(':focus-within')) closeSearchResults();
        }, 90);
      });
      searchInput.addEventListener('keydown', (event: KeyboardEvent) => {
        if (event.key === 'Escape') {
          searchInput.value = '';
          renderSearchResults();
          searchInput.blur();
          return;
        }
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          if (searchMatches.length === 0) return;
          event.preventDefault();
          const step = event.key === 'ArrowDown' ? 1 : -1;
          searchCursor = (searchCursor + step + searchMatches.length) % searchMatches.length;
          Array.from(searchResults.children).forEach((child, index) => {
            child.classList.toggle('is-active', index === searchCursor);
          });
          (searchResults.children[searchCursor] as HTMLElement | undefined)?.scrollIntoView({ block: 'nearest' });
          return;
        }
        if (event.key === 'Enter') {
          const hit = searchMatches[searchCursor >= 0 ? searchCursor : 0];
          if (!hit) return;
          event.preventDefault();
          jumpToSearchHit(hit);
        }
      });
      const settingsSide = h('div', { class: 'settings-side' }, searchWrap, navShell);

      // 主选项方向键 / Home / End / 滚动跟随：与子选项共用 switchControl.ts 的同一套实现。
      this.sheetScope?.add(() => {
        subnavs.forEach((subnav) => subnav.dispose());
        subnavs.clear();
        nav.removeEventListener('scroll', syncNavScroll);
        navResizeObserver.disconnect();
      });
      body.append(h('div', { class: 'settings-layout' }, settingsSide, content));
      const dp = DEFAULT_SETTINGS.playback;
      const pageResetSpecs: Record<string, { label: string; patch: () => SettingsPatch }> = {
        general: { label: '通用', patch: () => ({ general: { ...DEFAULT_SETTINGS.general } }) },
        appearance: { label: '外观', patch: () => ({ appearance: { ...DEFAULT_SETTINGS.appearance } }) },
        playback: { label: '播放', patch: () => ({ playback: { ...DEFAULT_SETTINGS.playback, eqGains: [...dp.eqGains] } }) },
        shortcuts: { label: '快捷键', patch: () => ({ shortcuts: { ...DEFAULT_SETTINGS.shortcuts } }) },
        downloads: { label: '下载', patch: () => ({ downloads: { ...DEFAULT_SETTINGS.downloads } }) },
        updates: { label: '更新', patch: () => ({ updates: { ...DEFAULT_SETTINGS.updates } }) },
        liveOutput: { label: 'OBS 直播', patch: () => ({ liveLyrics: { ...DEFAULT_SETTINGS.liveLyrics } }) },
        systemAudio: {
          label: '系统音频',
          patch: () => ({
            playback: { appOutputMode: dp.appOutputMode, appOutputDeviceId: dp.appOutputDeviceId },
          }),
        },
        sound: {
          label: '音效',
          patch: () => ({
            playback: {
              eqEnabled: dp.eqEnabled,
              eqPreset: dp.eqPreset,
              eqGains: [...dp.eqGains],
              fadeEnabled: dp.fadeEnabled,
              fadeMs: dp.fadeMs,
              fadeOutMs: dp.fadeOutMs,
              fadeInMs: dp.fadeInMs,
              fadeCurve: dp.fadeCurve,
              fadeVocal: dp.fadeVocal,
              fadeVocalTailMs: dp.fadeVocalTailMs,
              audioReactive: dp.audioReactive,
            },
          }),
        },
      };
      const resetPage = h('button', { class: 'btn', type: 'button', text: '恢复本页默认' });
      refreshResetBtn = (): void => {
        const spec = pageResetSpecs[this.settingsPaneKey];
        resetPage.hidden = !spec;
        if (spec) resetPage.title = `只把「${spec.label}」页的设置恢复为默认值`;
      };
      resetPage.addEventListener('click', () => {
        const spec = pageResetSpecs[this.settingsPaneKey];
        if (!spec) return;
        void confirmDialog({
          title: '恢复本页默认设置？',
          message: `「${spec.label}」页的设置会回到默认值。`,
          detail: '只重置这一页的设置；收藏、歌单、账号、下载文件、缓存和其它页面不受影响。',
          confirmText: '恢复本页',
          tone: 'default',
          iconName: 'refresh',
        }).then((ok) => {
          if (!ok) return;
          if (spec === pageResetSpecs.appearance) glassFrost.reset();
          patchSettings(spec.patch());
          toast(`已恢复「${spec.label}」页默认设置`);
        });
      });
      refreshResetBtn();
      const resetAll = h('button', { class: 'btn is-danger', type: 'button', text: '恢复全部默认设置' });
      resetAll.addEventListener('click', () => {
        void confirmDialog({
          title: '恢复全部默认设置？',
          message: '所有设置会回到出厂默认值。',
          detail: '本地曲库、已下载文件、歌单与账号不受影响；桌面歌词等窗口会按默认值重新应用。',
          confirmText: '恢复默认',
          tone: 'danger',
        }).then((ok) => {
          if (!ok) return;
          glassFrost.reset();
          resetSettings();
          toast('已恢复全部默认设置');
          // 重开面板由 resetSettings 的 'reset' 广播统一处理（保留当前页签）。
        });
      });
      body.append(h('div', { class: 'settings-footer' }, resetPage, resetAll));
      window.requestAnimationFrame(() => {
        refreshSwitchControls(nav, false);
        syncNavScroll();
        subnavs.get(initialKey)?.remeasure();
      });
      guideSettingsPaneEntered(initialKey);
    }, restoreRail);
    this.settingsReplacing = false;
    this.settingsSheetRoot = this.sheet?.root ?? null;
  }

  /**
   * 「打开软件直接播放 → 指定歌单」选择器：列出两平台个人歌单，选中后写回设置并回到「播放」页。
   */
  private openAutoPlayPlaylistPicker(): void {
    this.openSheet('选择自动播放歌单', (body) => {
      const status = h('div', { class: 'field-hint', text: '正在读取个人歌单…' });
      const list = h('div', { class: 'autoplay-playlists' });
      body.append(status, list);
      void listAutoPlayPlaylists()
        .then((groups: AutoPlayPlaylistGroup[]) => {
          status.remove();
          const usable = groups.filter((group) => group.loggedIn && group.playlists.length > 0);
          if (usable.length === 0) {
            list.append(h('div', { class: 'field-hint', text: '没有可选的个人歌单：先登录在线平台，让个人库同步后再来。' }));
            return;
          }
          usable.forEach((group) => {
            list.append(h('div', { class: 'autoplay-group-title', text: `${group.label} · ${group.playlists.length} 个歌单` }));
            group.playlists.forEach((playlist) => {
              const cover = playlist.cover
                ? h('span', { class: 'autoplay-playlist-cover', style: `background-image:url("${playlist.cover}")` })
                : h('span', { class: 'autoplay-playlist-cover' });
              const row = h(
                'button',
                { class: 'autoplay-playlist', type: 'button', title: playlist.title },
                cover,
                h(
                  'span',
                  { class: 'autoplay-playlist-main' },
                  h('span', { class: 'autoplay-playlist-title', text: playlist.title }),
                  h('span', { class: 'autoplay-playlist-meta', text: `${SOURCE_LABEL[group.source] ?? group.source} · ${playlist.count} 首` }),
                ),
                icon('chevron', 15),
              );
              row.addEventListener('click', () => {
                saveAutoPlaySettings({
                  source: 'playlist',
                  playlistSource: group.source,
                  playlistId: playlist.id,
                  playlistTitle: playlist.title,
                  playlistCover: playlist.cover ?? '',
                });
                toast(`启动自动播放歌单：${playlist.title}`);
                this.openSettingsSheet('playback');
              });
              list.append(row);
            });
          });
        })
        .catch((err: unknown) => {
          status.textContent = '歌单读取失败，请稍后再试';
          console.warn('[app] autoplay playlist picker failed', err);
        });
    });
  }

  /** 设置页「下载」：目录展示 + 更改 + 打开文件夹 + 音质选择。 */

  private buildDownloadsSection(
    section: (title: string, ...children: HTMLElement[]) => HTMLElement,
    segField: <T extends string>(
      label: string,
      options: Array<{ value: T; label: string }>,
      value: T,
      onChange: (next: T) => void,
      hint?: string,
    ) => HTMLDivElement,
    toggleField: (label: string, hint: string, value: boolean, onChange: (next: boolean) => void) => HTMLDivElement,
  ): HTMLElement {
    const settings = getSettings();
    const directory = settings.downloads?.directory ?? '';
    const quality = settings.downloads?.quality ?? 'high';
    const qualityLabels: Record<string, string> = { lossless: '无损', high: '高品质', standard: '标准' };
    const qualityField = segField<'standard' | 'high' | 'lossless'>(
      '下载音质',
      [
        { value: 'lossless', label: '无损' },
        { value: 'high', label: '高品质' },
        { value: 'standard', label: '标准' },
      ],
      quality,
      (next) => {
        patchSettings({ downloads: { quality: next } });
        toast(`下载音质：${qualityLabels[next]}`);
      },
      '无损优先用 FLAC；平台/会员不支持时会自动降级到 320k，再不行降到 128k。只影响下载，不影响在线试听。',
    );
    const shown = directory || '系统音乐目录（默认）';
    const value = h('div', { class: 'field-hint', text: shown });
    const changeBtn = h('button', { class: 'btn', title: '选择下载目录' }, icon('folder', 16), h('span', { text: '更改' }));
    changeBtn.addEventListener('click', () => {
      const next = window.prompt('下载目录（留空表示使用 Windows 音乐目录）', directory);
      if (next === null) return;
      const trimmed = next.trim();
      try {
        const patch = { downloads: { directory: trimmed } };
        patchSettings(patch);
        value.textContent = trimmed || '系统音乐目录（默认）';
        toast(trimmed ? '下载目录已更新' : '已改回系统音乐目录');
      } catch (error) {
        toast(`保存失败：${error instanceof Error ? error.message : String(error)}`, 'error');
      }
    });
    const openBtn = h('button', { class: 'btn', title: '打开下载目录' }, icon('folder', 16), h('span', { text: '打开' }));
    openBtn.addEventListener('click', () => host.openDownloadFolder(getSettings().downloads?.directory ?? ''));
    const hint = h(
      'div',
      { class: 'field-hint', text: '在线播放源会整首保存成音频文件；下载完成后会出现在「本地曲库」里。' },
    );
    const concurrency = Math.round(settings.downloads?.maxConcurrent ?? 2);
    const concurrencyField = segField<string>(
      '下载并发',
      [
        { value: '1', label: '1 个' },
        { value: '2', label: '2 个' },
        { value: '3', label: '3 个' },
        { value: '4', label: '4 个' },
      ],
      String(Math.min(4, Math.max(1, concurrency))),
      (next) => {
        patchSettings({ downloads: { maxConcurrent: Number(next) } });
        toast(`同时下载：${next} 个`);
      },
      '同时进行的下载任务数，多出来的会排队。网络不稳时建议 1–2 个，避免几个任务互相抢带宽。',
    );

    // 文件名模板：失焦或回车保存；不合法（空/超长/不含占位符）时回退并提示。
    const templateInput = h('input', {
      class: 'updates-input',
      type: 'text',
      spellcheck: 'false',
      placeholder: '{artist} - {title}',
    });
    templateInput.value = settings.downloads?.fileNameTemplate ?? '{artist} - {title}';
    const saveTemplate = (): void => {
      const next = templateInput.value.trim();
      const saved = getSettings().downloads.fileNameTemplate;
      if (next === saved) return;
      if (next.length === 0 || next.length > 120 || !/\{(artist|title|id|quality)\}/.test(next)) {
        templateInput.value = saved;
        toast('模板不能为空，且要包含 {artist}、{title}、{id}、{quality} 中的至少一个', 'error');
        return;
      }
      patchSettings({ downloads: { fileNameTemplate: next } });
      toast('文件名模板已更新');
    };
    templateInput.addEventListener('change', saveTemplate);
    templateInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        saveTemplate();
        templateInput.blur();
      }
    });
    const templateField = h(
      'div',
      { class: 'field is-stacked' },
      h('div', {}, h('div', { class: 'field-label', text: '文件名模板' }), templateInput),
      h('div', {
        class: 'field-hint',
        text: '支持 {artist}、{title}、{id}、{quality}；保存时会把非法字符替换成空格。留空不允许。',
      }),
    );
    const openFolderField = toggleField(
      '下载完成后打开文件夹',
      '每首下完都在资源管理器里选中文件。批量下载时可能连续弹窗，建议只在偶尔下载时打开。',
      settings.downloads?.openFolderWhenDone ?? false,
      (value) => patchSettings({ downloads: { openFolderWhenDone: value } }),
    );
    return section(
      '下载',
      h('div', { class: 'field' }, h('div', {}, h('div', { class: 'field-label', text: '下载目录' }), value), changeBtn, openBtn),
      qualityField,
      concurrencyField,
      templateField,
      openFolderField,
      hint,
    );
  }

  /**
   * 设置页「快捷键」：全局开关 + 四条录制行 + 恢复默认。
   *
   * 录制只改本地设置（立即 patchSettings），宿主注册结果由 shortcuts 事件回执，
   * 状态文案据此显示「已生效 / 已回落到 X / 组合被占用」。
   */
  private buildShortcutsSection(
    section: (title: string, ...children: HTMLElement[]) => HTMLElement,
  ): HTMLElement {
    type ShortcutRow = {
      row: HTMLDivElement;
      key: HTMLSpanElement;
      record: HTMLButtonElement;
      status: HTMLDivElement;
    };
    const rows = new Map<ShortcutAction, ShortcutRow>();
    const list = h('div', { class: 'shortcut-list' });
    let recording: ShortcutAction | null = null;
    let recordHint = '';

    function applyEnabled(value: boolean): void {
      if (!value) stopRecording();
      patchSettings({ shortcuts: { enabled: value } });
      toast(value ? '已启用全局快捷键' : '已关闭全局快捷键');
      paint();
    }

    function applyMediaKeys(value: boolean): void {
      patchSettings({ shortcuts: { alwaysHandleMediaKeys: value } });
      toast(value ? '媒体键将始终控制 Zilux2' : '媒体键已改回跟随系统当前播放器');
      paint();
    }

    const toggles = this.pillSwitch(getSettings().shortcuts.enabled, applyEnabled);
    const enabledField = h(
      'div',
      { class: 'field', 'data-qa': 'shortcuts-enabled' },
      h(
        'div',
        {},
        h('div', { class: 'field-label', text: '启用全局快捷键' }),
        h('div', { class: 'field-hint', text: '关闭后宿主会注销全部组合、交还系统媒体键；应用在后台或最小化到托盘时同样生效。' }),
      ),
      toggles.root,
    );
    // 整行也可点：点开关自身时交给 pill-switch 的按钮处理，避免重复切换。
    enabledField.addEventListener('click', (event) => {
      const target = event.target;
      if (target instanceof Element && target.closest('.pill-switch')) return;
      applyEnabled(!getSettings().shortcuts.enabled);
    });

    const mediaKeyToggles = this.pillSwitch(getSettings().shortcuts.alwaysHandleMediaKeys, applyMediaKeys);
    const mediaKeysField = h(
      'div',
      { class: 'field', 'data-qa': 'shortcuts-media-keys' },
      h(
        'div',
        {},
        h('div', { class: 'field-label', text: '媒体键始终控制 Zilux2' }),
        h('div', {
          class: 'field-hint',
          text: '键盘上的播放/暂停、上一首、下一首（以及键盘驱动映射成这些媒体键的自定义键）始终切 Zilux2 的歌，即使正在用别的窗口或别的播放器；关闭后跟随系统当前播放器。',
        }),
      ),
      mediaKeyToggles.root,
    );
    mediaKeysField.addEventListener('click', (event) => {
      const target = event.target;
      if (target instanceof Element && target.closest('.pill-switch')) return;
      applyMediaKeys(!getSettings().shortcuts.alwaysHandleMediaKeys);
    });

    function patchShortcut(action: ShortcutAction, binding: string): void {
      // 每个动作写自己那一格；以前只处理前三个，后加的动作会错误地写进 toggleWindow。
      patchSettings({ shortcuts: { [action]: binding } as Partial<Record<ShortcutAction, string>> });
    }

    /** 宿主回执里的 action 可能是 play_pause 之类写法，统一成小写字母再比较。 */
    function sameAction(left: string, right: ShortcutAction): boolean {
      const normalize = (value: string): string => value.replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
      return normalize(left) === normalize(right);
    }

    function statusOf(action: ShortcutAction): { text: string; kind: string; title: string } {
      const current = getSettings();
      if (!current.shortcuts.enabled) return { text: '未启用', kind: 'muted', title: '' };
      if (!current.shortcuts[action]) return { text: '未设置', kind: 'muted', title: '' };
      const hostState = getShortcutsState();
      // 还没收到宿主回执时先按「已生效」显示（宿主会在注册完成后推送真实结果）。
      if (!hostState) return { text: '已生效', kind: 'ok', title: '' };
      if (!hostState.enabled) return { text: '未启用', kind: 'muted', title: '' };
      const item = hostState.items.find((entry) => sameAction(entry.action, action));
      if (!item) return { text: '已生效', kind: 'ok', title: '' };
      const title = item.error ?? (item.fallback && item.applied ? '原组合被其他程序占用，已自动改用替代组合' : '');
      if (item.fallback && item.applied) {
        return { text: `已回落到 ${formatShortcutForDisplay(item.applied)}`, kind: 'warn', title };
      }
      if (item.ok) return { text: '已生效', kind: 'ok', title };
      return { text: '组合被占用，可换一个', kind: 'warn', title };
    }

    function paint(): void {
      const current = getSettings();
      toggles.setValue(current.shortcuts.enabled);
      enabledField.dataset.enabled = String(current.shortcuts.enabled);
      mediaKeyToggles.setValue(current.shortcuts.alwaysHandleMediaKeys);
      mediaKeysField.dataset.enabled = String(current.shortcuts.alwaysHandleMediaKeys);
      for (const [action, refs] of rows) {
        const display = formatShortcutForDisplay(current.shortcuts[action]);
        refs.key.textContent = display || '未设置';
        refs.key.classList.toggle('is-empty', !display);
        refs.row.classList.toggle('is-recording', recording === action);
        refs.row.classList.toggle('is-disabled', !current.shortcuts.enabled);
        refs.record.disabled = !current.shortcuts.enabled;
        refs.record.textContent = recording === action ? '按下单键或组合…（Esc 取消）' : '重新录制';
        if (recording === action) {
          refs.status.textContent = recordHint || '按下单个按键或组合；Backspace / Delete 清除，Esc 取消';
          refs.status.dataset.kind = 'recording';
          refs.status.title = '';
          continue;
        }
        const info = statusOf(action);
        refs.status.textContent = info.text;
        refs.status.dataset.kind = info.kind;
        refs.status.title = info.title;
      }
    }

    function isModifierKey(key: string): boolean {
      return key === 'Control' || key === 'Shift' || key === 'Alt' || key === 'Meta' || key === 'AltGraph';
    }

    function onRecordKey(event: KeyboardEvent): void {
      const action = recording;
      if (!action) return;
      event.preventDefault();
      event.stopPropagation();
      if (isModifierKey(event.key)) return;
      if (event.key === 'Escape') {
        stopRecording();
        return;
      }
      const noModifier = !event.ctrlKey && !event.altKey && !event.shiftKey && !event.metaKey;
      if (noModifier && (event.key === 'Backspace' || event.key === 'Delete')) {
        patchShortcut(action, '');
        stopRecording();
        toast(`已清除「${SHORTCUT_LABELS[action].label}」快捷键`);
        return;
      }
      const combo = shortcutBindingFromEvent(event);
      const normalized = combo ? normalizeShortcutBinding(combo, '') : '';
      if (!combo || !normalized) {
        recordHint = '这个按键不支持，请换一个';
        paint();
        return;
      }
      const label = SHORTCUT_LABELS[action].label;
      patchShortcut(action, normalized);
      stopRecording();
      const single = !normalized.includes('+');
      toast(
        single
          ? `快捷键已更新：${label} → ${formatShortcutForDisplay(normalized)}（单键全局生效，输入文字时也会触发）`
          : `快捷键已更新：${label} → ${formatShortcutForDisplay(normalized)}`,
      );
    }

    function startRecording(action: ShortcutAction): void {
      stopRecording();
      recording = action;
      recordHint = '';
      window.addEventListener('keydown', onRecordKey, true);
      paint();
    }

    function stopRecording(): void {
      if (!recording) return;
      const previous = rows.get(recording);
      previous?.row.classList.remove('is-recording');
      recording = null;
      recordHint = '';
      window.removeEventListener('keydown', onRecordKey, true);
      paint();
    }

    for (const action of SHORTCUT_ACTIONS) {
      const meta = SHORTCUT_LABELS[action];
      const key = h('span', { class: 'shortcut-key is-empty', 'data-qa': 'shortcut-key', text: '未设置' });
      const record = h('button', {
        class: 'btn shortcut-record',
        type: 'button',
        'data-qa': 'shortcut-record',
        text: '重新录制',
      });
      const status = h('div', { class: 'shortcut-status', 'data-qa': 'shortcut-status' });
      const row = h(
        'div',
        { class: 'shortcut-row', 'data-qa': 'shortcut-row', 'data-action': action },
        h(
          'div',
          { class: 'shortcut-main' },
          h('div', { class: 'shortcut-label', text: meta.label }),
          h('div', { class: 'shortcut-hint', text: meta.hint }),
          status,
        ),
        h('div', { class: 'shortcut-side' }, key, record),
      );
      record.addEventListener('click', () => {
        if (recording === action) stopRecording();
        else startRecording(action);
      });
      rows.set(action, { row, key, record, status });
      list.append(row);
    }

    const reset = h('button', {
      class: 'btn',
      type: 'button',
      'data-qa': 'shortcut-reset',
      text: '恢复默认',
    });
    reset.addEventListener('click', () => {
      stopRecording();
      patchSettings({ shortcuts: { ...SHORTCUT_DEFAULTS } });
      toast('已恢复默认快捷键');
    });

    const unsubscribeSettings = onSettingsChange((next, { previous }) => {
      if (next.shortcuts !== previous.shortcuts) paint();
    });
    const unsubscribeShortcuts = onShortcutsState(() => paint());
    this.sheetScope?.add(unsubscribeSettings);
    this.sheetScope?.add(unsubscribeShortcuts);
    this.sheetScope?.add(() => stopRecording());
    paint();

    const wrapper = section(
      '快捷键',
      enabledField,
      mediaKeysField,
      list,
      h(
        'div',
        { class: 'field' },
        h(
          'div',
          {},
          h('div', { class: 'field-label', text: '恢复默认组合' }),
          h('div', { class: 'field-hint', text: '四条都改回 Ctrl + Alt + … 的组合，并重新启用全局快捷键。' }),
        ),
        reset,
      ),
      h(
        'div',
        { class: 'field' },
        h('div', {
          class: 'shortcut-tip',
          text: '全局快捷键在应用后台 / 最小化到托盘时也会生效；支持单个按键（如 F5、A、Space）或任意组合。单键会全局触发，输入文字时也会响应，建议优先用 F1–F24 或搭配 Ctrl / Alt / Shift / Win；组合被系统或其它程序占用时，宿主会回落到默认组合或在行内提示占用；修改后立即生效，仅保存在本机设置里。',
        }),
      ),
      h(
        'div',
        { class: 'field' },
        h('div', {
          class: 'shortcut-tip',
          text: '系统媒体键（键盘上的播放 / 暂停、上一首、下一首）：默认始终由 Zilux2 接管——键盘驱动把自定义键映射成这些媒体键时，切到别的窗口也照样切歌；关闭上面的开关后，媒体键交还给系统当前播放器，保持原生「媒体键跟着当前播放器走」的习惯。',
        }),
      ),
      h(
        'div',
        { class: 'field' },
        h('div', {
          class: 'shortcut-tip',
          text: '窗口内快捷操作：空格播放 / 暂停，M 静音，Shift + ← / → 后退 / 前进 5 秒，Alt + ← / → 上一首 / 下一首，数字 1–4 记 / 跳热 cue（Shift + 数字清除），L 循环当前 4 小节，/ 或 Ctrl + F 打开搜索，Esc 关闭当前面板。',
        }),
      ),
    );
    wrapper.setAttribute('data-qa', 'shortcuts-section');
    return wrapper;
  }

  /**
   * 设置页「更新」：版本 / 状态 / 更新日志 / 下载进度 / 操作按钮 / 自动检查 / 更新方式 / 更新源。
   * 状态与进度都来自宿主推送，页面只做订阅，不轮询。
   */
  private buildUpdatesSection(
    section: (title: string, ...children: HTMLElement[]) => HTMLElement,
    toggleField: (label: string, hint: string, value: boolean, onChange: (next: boolean) => void) => HTMLDivElement,
    segField: <T extends string>(
      label: string,
      options: Array<{ value: T; label: string }>,
      value: T,
      onChange: (next: T) => void,
      hint?: string,
    ) => HTMLDivElement,
  ): HTMLElement {
    const settings = getSettings();
    const hasHost = hostAvailable();

    // 版本 / 状态 / 更新日志 / 进度：随宿主推送局部刷新。
    const versionValue = h('div', { class: 'updates-version', text: '—' });
    const statusValue = h('div', { class: 'updates-status', text: UPDATE_STATE_TEXT.idle });
    const statusDetail = h('div', { class: 'field-hint' });
    const notesValue = h('div', { class: 'updates-notes' });
    const notesField = h(
      'div',
      { class: 'field is-stacked' },
      h('div', { class: 'field-label', text: '更新日志' }),
      notesValue,
    );
    notesField.hidden = true;
    const progressFill = h('div', { class: 'updates-progress-fill' });
    const progressText = h('div', { class: 'field-hint' });
    const progressField = h(
      'div',
      { class: 'field is-stacked' },
      h('div', { class: 'field-label', text: '下载进度' }),
      h('div', { class: 'updates-progress-track' }, progressFill),
      progressText,
    );
    progressField.hidden = true;

    // 操作按钮：检查 / 下载 / 取消 / 安装 / 打开 Release 页。
    const checkBtn = h('button', { class: 'btn', title: '立即检查更新' }, icon('refresh', 16), h('span', { text: '检查更新' }));
    const downloadBtn = h('button', { class: 'btn', title: '下载新版本' }, icon('download', 16), h('span', { text: '下载更新' }));
    const cancelBtn = h('button', { class: 'btn', title: '取消下载' }, h('span', { text: '取消下载' }));
    const installBtn = h(
      'button',
      { class: 'btn is-primary', title: '安装并重启' },
      icon('download', 16),
      h('span', { text: '立即安装并重启' }),
    );
    const releaseBtn = h(
      'button',
      { class: 'btn', title: '在浏览器中打开 Release 页面' },
      icon('info', 16),
      h('span', { text: '打开 Release 页' }),
    );
    checkBtn.addEventListener('click', () => checkForUpdate());
    downloadBtn.addEventListener('click', () => downloadUpdate());
    cancelBtn.addEventListener('click', () => cancelUpdate());
    installBtn.addEventListener('click', () => {
      const current = updateSnapshot();
      const label = current.latestVersion ? `v${current.latestVersion}` : '新版本';
      void confirmDialog({
        title: '安装更新',
        message: `立即安装 ${label} 并重启 Zilux2？`,
        detail: '安装期间播放会中断，已打开的窗口会被关闭。',
        confirmText: '立即安装并重启',
        cancelText: '稍后',
      }).then((ok) => {
        if (ok) installUpdate();
      });
    });
    releaseBtn.addEventListener('click', () => openReleasePage());
    const actions = h('div', { class: 'updates-actions' }, checkBtn, downloadBtn, cancelBtn, installBtn, releaseBtn);

    // 更新源：空字符串表示使用内置默认源，失焦或回车时保存并触发一次检查。
    const repoInput = h('input', {
      class: 'updates-input',
      type: 'text',
      placeholder: 'owner/repo',
      spellcheck: 'false',
      value: settings.updates.repo,
    });
    repoInput.value = settings.updates.repo;
    const saveRepo = (): void => {
      const next = repoInput.value.trim();
      const saved = getSettings().updates.repo;
      if (next === saved) return;
      if (next !== '' && !/^[\w.-]+\/[\w.-]+$/.test(next)) {
        repoInput.value = saved;
        toast('更新源格式应为 owner/repo', 'error');
        return;
      }
      try {
        patchSettings({ updates: { repo: next } });
        if (hasHost) {
          toast(next ? `更新源已切换到 ${next}` : '已改回内置默认更新源');
          checkForUpdate();
        }
      } catch (error) {
        toast(`保存失败：${error instanceof Error ? error.message : String(error)}`, 'error');
      }
    };
    repoInput.addEventListener('blur', saveRepo);
    repoInput.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      saveRepo();
      repoInput.blur();
    });
    const repoField = h(
      'div',
      { class: 'field is-stacked' },
      h('div', { class: 'field-label', text: '更新源' }),
      repoInput,
      h('div', { class: 'field-hint', text: '留空使用内置默认更新源；修改后会立即检查一次。' }),
    );

    const browserNote = h('div', { class: 'field-hint', text: '当前在浏览器中预览，更新操作不可用。' });
    browserNote.hidden = hasHost;

    const render = (current: UpdateSnapshot): void => {
      const stateText = UPDATE_STATE_TEXT[current.state];
      versionValue.textContent = current.currentVersion ? `v${current.currentVersion}` : '未知';
      const latest = current.latestVersion ? `v${current.latestVersion}` : '';
      const showLatest = latest !== '' && (current.state === 'available' || current.state === 'downloading' || current.state === 'downloaded' || current.state === 'installing');
      statusValue.textContent = showLatest ? `${stateText} · ${latest}` : stateText;
      const detail = current.error || current.notice || (current.state === 'unavailable' ? '宿主未启用更新通道。' : '');
      statusDetail.textContent = detail;
      statusDetail.hidden = detail === '';

      const notes = current.notes.trim();
      notesValue.textContent = notes;
      notesField.hidden = notes === '';

      const showProgress =
        (current.state === 'downloading' || current.state === 'downloaded') && (current.total > 0 || current.downloaded > 0);
      progressField.hidden = !showProgress;
      if (showProgress) {
        const percent = updateProgress(current);
        progressFill.style.width = `${percent}%`;
        progressText.textContent =
          current.total > 0
            ? `${formatBytes(current.downloaded)} / ${formatBytes(current.total)}（${percent}%）`
            : `已下载 ${formatBytes(current.downloaded)}`;
      }

      const busy = current.state === 'downloading' || current.state === 'installing';
      checkBtn.disabled = !hasHost || busy || current.state === 'checking';
      downloadBtn.disabled = !hasHost || busy;
      downloadBtn.hidden = !(current.state === 'available' || (current.state === 'error' && current.latestVersion !== ''));
      cancelBtn.disabled = !hasHost;
      cancelBtn.hidden = current.state !== 'downloading';
      installBtn.disabled = !hasHost;
      installBtn.hidden = current.state !== 'downloaded';
      releaseBtn.disabled = !hasHost || current.pageUrl === '';
      releaseBtn.hidden = current.pageUrl === '';
    };

    const root = section(
      '更新',
      h('div', { class: 'field' }, h('div', { class: 'field-label', text: '当前版本' }), versionValue),
      h('div', { class: 'field' }, h('div', {}, h('div', { class: 'field-label', text: '更新状态' }), statusDetail), statusValue),
      notesField,
      progressField,
      actions,
      toggleField('自动检查更新', '启动后自动检查一次，之后每 4 小时检查一次；关闭后只能手动检查。', settings.updates.autoCheck, (value) => {
        patchSettings({ updates: { autoCheck: value } });
      }),
      segField(
        '更新方式',
        [
          { value: 'auto', label: '自动安装' },
          { value: 'notify', label: '仅提示' },
        ],
        settings.updates.mode,
        (value) => {
          patchSettings({ updates: { mode: value } });
        },
        '自动安装：发现新版本后后台下载，重启时提示安装；仅提示：只提醒新版本，由你决定何时下载。',
      ),
      repoField,
      toggleField(
        '直连 GitHub',
        '不经过系统代理检查更新/下载安装包。系统代理的出口 IP 被 GitHub 限流（403 rate limit）时打开；国内网络直连失败时再关掉。',
        settings.updates.directConnection,
        (value) => {
          patchSettings({ updates: { directConnection: value } });
        },
      ),
      (() => {
        const status = h('div', { class: 'field-hint' });
        const refreshStatus = (): void => {
          const state = updateReminderState();
          const parts: string[] = [];
          if (state.ignoredVersion) parts.push(`已忽略 v${state.ignoredVersion}`);
          if (state.snoozeUntil > Date.now()) {
            const days = Math.ceil((state.snoozeUntil - Date.now()) / 86400000);
            parts.push(`约 ${days} 天内不再弹更新提示`);
          }
          status.textContent = parts.length ? parts.join('；') : '没有「不再提示」的记录，发现新版本会正常弹出更新内容。';
        };
        const remindBtn = h('button', { class: 'btn', type: 'button', text: '恢复更新提示' });
        remindBtn.addEventListener('click', () => {
          clearUpdateReminders();
          refreshStatus();
          toast('已恢复更新提示');
        });
        refreshStatus();
        return h(
          'div',
          { class: 'field' },
          h('div', {}, h('div', { class: 'field-label', text: '更新提示' }), status),
          remindBtn,
        );
      })(),
      browserNote,
    );

    render(updateSnapshot());
    this.sheetScope?.add(onUpdateChange(render));
    return root;
  }

  /* ------------------------------------------------------------------ */
  /* 账号 / 登录                                                         */
  /* ------------------------------------------------------------------ */

  private syncAccount(): void {
    const accounts = getAccounts().filter((item) => item.loggedIn);
    this.accountBtn.textContent = '';
    if (accounts.length === 0) {
      this.accountBtn.append(icon('user', 18));
      this.accountBtn.title = '账号';
    } else {
      for (const account of accounts) {
        this.accountBtn.append(
          account.avatarDataUrl
            ? h('img', { src: account.avatarDataUrl, alt: SOURCE_LABEL[account.source] ?? account.source })
            : h('span', { class: `account-dot source-${account.source}`, text: sourceMeta(account.source).short }),
        );
      }
      this.accountBtn.title = accounts.map((item) => `${SOURCE_LABEL[item.source]} · ${item.nickname ?? '已登录'}`).join('\n');
    }
    if (this.accountPanelOpen) this.renderAccountPanel();
  }

  /** 当前是否已有任一平台登录。 */
  private loggedInNow(): boolean {
    return getAccounts().some((item) => item.loggedIn);
  }

  /** 已登录平台集合的签名（如 'netease,qq'）：平台组合变了，首页数据就算旧了。 */
  private loggedInKey(): string {
    return getAccounts()
      .filter((item) => item.loggedIn)
      .map((item) => item.source)
      .join(',');
  }

  /**
   * 账号态变化（登录 / 退出 / 失效）：顶栏头像与首页门卫一起对齐。
   * 登录态真的切换时复位首页就绪状态；退出时清掉上一个账号的首页数据，
   * 让登录引导页重新出现。重新取首页数据由登录/退出路径调用
   * refreshAccountDependentViews()（或之后回到首页时按登录态失配重取）完成。
   */
  private handleAccountChange(): void {
    this.syncAccount();
    const loggedIn = this.loggedInNow();
    const sources = getAccounts().filter((item) => item.loggedIn).map((item) => item.source);
    const sig = sources.join(',');
    const gained = gainedLoginSources(this.loggedInSig, sources).length > 0;
    this.loggedInSig = sig;
    if (loggedIn !== this.loggedInLast) {
      this.loggedInLast = loggedIn;
      this.homeAccountReady = false;
      this.likedCache.clear();
      if (!loggedIn) {
        // 退出登录：作废在飞的旧账号取数，清掉上一个账号的首页数据。
        this.cancelLoginOverlayAutoClose();
        this.homeLoadToken += 1;
        this.homeLoadTask = null;
        this.homeLoadTaskKey = null;
        this.homeData = null;
        this.homeSignature = '';
        this.homeDataAt = 0;
      }
    }
    if (gained) {
      // 刚登录成功（含再登录一个平台）：账号组合变了，已渲染的首页数据就算旧了——
      // 复位门卫就绪态（首页露着时显示「正在加载…」；在别的页面时，回首页会按失配重取）。
      this.homeAccountReady = false;
      // 登录浮层稍作停留后自动收起，把首页门卫的「正在加载…」露出来。
      this.scheduleLoginOverlayAutoClose();
      // 不依赖登录面板的回调是否还活着（浮层可能被提前关掉，或宿主校验恢复了登录态）：
      // 首页正露着就自己补一次首页重取，否则门卫会一直停在「正在加载…」。
      if (!this.homeHost.classList.contains('is-hidden')) void this.showHome({ force: true, inPlace: true });
    }
    this.refreshAccountGate();
  }

  /* ------------------------------------------------------------------ */
  /* 首页登录门卫（未登录引导页 / 登录后加载账号的等待页）               */
  /* ------------------------------------------------------------------ */

  /**
   * 按当前登录态与首页数据是否就绪决定门卫状态：
   *  - 未登录：账号快照还没拿到 → 「正在加载…」；拿到了 → 登录引导页；
   *  - 已登录：首页数据还没按这个账号加载落定 → 「正在加载…」；落定 → 收起门卫，露出首页内容。
   */
  private refreshAccountGate(): void {
    if (!this.accountGate) return;
    const loggedIn = this.loggedInNow();
    let mode: AccountGateMode | null;
    if (!loggedIn) {
      const known = accountSnapshotLoaded() || this.accountSnapshotTimedOut;
      mode = known ? 'login' : 'loading';
    } else {
      mode = this.homeAccountReady ? null : 'loading';
    }
    this.applyAccountGate(mode);
  }

  private applyAccountGate(mode: AccountGateMode | null): void {
    this.accountGate?.setMode(mode);
    const prev = this.gateMode;
    if (mode === prev) return;
    this.gateMode = mode;
    this.homeHost.classList.toggle('is-account-gate', mode !== null);
    if (mode !== null) {
      this.homeEditor?.exit();
      // 门卫接手时顶栏完整露出来：清掉内容页滚动留下的隐退类（首页自身的 home-scrolled 由层标志处理）。
      this.root.classList.remove('is-content-scrolled', 'is-search-away');
    }
    if (prev !== null && mode === null) {
      // 门卫退场：首页内容登场，补一遍逐块入场（加载期间它一直被门卫盖着）。
      this.classicHome?.reveal();
    }
  }

  /** 登录成功后让登录浮层稍作停留再自动收起：用户看到门卫的「正在加载…」，数据回来切到首页。 */
  private scheduleLoginOverlayAutoClose(): void {
    const overlay = this.loginOverlay;
    if (!overlay) return;
    // 用户还在浮层里操作（切平台、退出登录……）就不替他关：OverlayAutoClose 监听浮层上的
    // pointerdown / keydown 捕获，一有动静就取消。
    this.loginAutoClose.schedule(overlay, () => {
      if (this.loginOverlay === overlay) this.closeLogin();
    });
  }

  private cancelLoginOverlayAutoClose(): void {
    this.loginAutoClose.cancel();
  }

  /**
   * 登录/退出之后把当前页面依赖账号的数据重新拉一遍：
   * 「我喜欢的音乐」「最近播放」「我的歌单」都会立刻反映新的登录状态，而不是停在旧数据上。
   */
  private refreshAccountDependentViews(): void {
    this.likedCache.clear();
    this.syncAccount();
    if (this.accountPanelOpen) this.renderAccountPanel();

    if (this.wallHost.classList.contains('is-hidden')) {
      // 首页的推荐/歌单会随账号变化，登录或退出后重新拉一次。
      if (!this.homeHost.classList.contains('is-hidden')) {
        void this.showHome({ force: true, inPlace: true });
      }
      return;
    }

    if (this.wall.kind === 'liked') {
      void this.showLiked(undefined, true);
    } else if (this.wall.kind === 'recent') {
      void this.showRecentWall(true);
    } else if (this.wall.kind === 'playlists') {
      this.openPlaylistsPage(true);
    }
  }

  private openAccountPanel(): void {
    this.renderAccountPanel();
    this.accountPanel.classList.add('is-open');
    this.accountPanelOpen = true;
    // 打开面板顺带做一次登录检测（in-flight 复用；发现失效会走 onAccountIssue 弹提醒）。
    void verifyAccounts().then((found) => {
      if (found.length > 0) this.syncAccount();
    });
  }

  private closeAccountPanel(): void {
    this.accountPanel.classList.remove('is-open');
    this.accountPanelOpen = false;
  }

  /** 账号小窗内容：一个平台一行，头像/昵称/会员 + 登录或退出。 */
  private renderAccountPanel(): void {
    const panel = this.accountPanel;
    panel.textContent = '';
    const accounts = getAccounts().filter((item) => item.loggedIn);
    if (accounts.length === 0) {
      panel.append(h('div', { class: 'account-empty', text: '还没有登录任何平台\n登录后可同步我喜欢的音乐与歌单' }));
    }
    for (const source of accountSourceIds() as AccountSource[]) {
      const info = accountOf(source);
      const issue = recentAccountIssues().find((item) => item.source === source);
      const expired = info.expired === true || (!info.loggedIn && issue !== undefined);
      const action = h('button', {
        class: `btn${info.loggedIn || expired ? '' : ' is-primary'}`,
        type: 'button',
        text: info.loggedIn ? '退出' : expired ? '重新登录' : '登录',
      });
      action.addEventListener('click', (event) => {
        event.stopPropagation();
        if (info.loggedIn) {
          void logout(source).then(() => {
            toast('已退出');
            this.syncAccount();
          }).catch((error: unknown) => toast(`退出失败：${error instanceof Error ? error.message : String(error)}`, 'error'));
        } else {
          this.closeAccountPanel();
          this.openLogin(source);
        }
      });
      panel.append(
        h(
          'div',
          { class: `account-row${expired ? ' is-expired' : ''}` },
          info.avatarDataUrl
            ? h('img', { class: 'account-row-avatar', src: info.avatarDataUrl, alt: '' })
            : h('span', { class: 'account-row-avatar account-dot', text: sourceMeta(source).short }),
          h(
            'div',
            { class: 'account-row-main' },
            h('div', {
              class: 'account-row-name',
              text: expired
                ? `${SOURCE_LABEL[source]} 登录已失效`
                : info.loggedIn
                  ? info.nickname ?? '已登录'
                  : `${SOURCE_LABEL[source]} 未登录`,
            }),
            h('div', {
              class: 'account-row-sub',
              text: expired
                ? issue?.reason ?? '登录已失效，请重新登录'
                : info.loggedIn
                  ? `${SOURCE_LABEL[source]}${info.vip === true ? ' · 会员' : ''}`
                  : '点击登录同步歌单',
            }),
          ),
          action,
        ),
      );
    }
  }

  /** 登录浮层：外壳只列平台并挂载当前平台插件自己渲染的登录面板（平台登录模块自管）。 */
  private openLogin(only?: AccountSource): void {
    this.closeLogin();
    const providers = platformLoginProviders();
    const bySource = new Map(providers.map((provider) => [provider.source, provider]));
    const sources = (accountSourceIds() as AccountSource[]).filter((id) => bySource.has(id));
    if (only && !bySource.has(only)) {
      if (sourceLoginMode(only) === 'cookie') toast('这个平台需要导入 Cookie，请在设置 → 账号里操作');
      else toast(`${SOURCE_LABEL[only] ?? only} 的登录插件未启用，可在 设置 → 插件 中重新启用`);
      return;
    }
    if (!sources.length) {
      toast('没有已启用的平台登录插件，可在 设置 → 插件 中启用');
      return;
    }
    // 左竖排选平台，右侧是该平台插件自己渲染的登录面板；登录成功后不退出，方便接着登另一个平台。
    let active: AccountSource = only && sources.includes(only) ? only : sources[0];
    const nav = h('div', { class: 'login-nav', role: 'tablist', 'aria-label': '登录平台' });
    const pane = h('div', { class: 'login-pane' });
    let disposePane: (() => void) | null = null;
    let disposeOverlay: (() => void) | null = null;
    let closed = false;

    const renderNav = (): void => {
      nav.textContent = '';
      for (const source of sources) {
        const info = accountOf(source);
        const item = h(
          'button',
          {
            class: `login-nav-item${source === active ? ' is-on' : ''}`,
            type: 'button',
            role: 'tab',
            'aria-selected': source === active ? 'true' : 'false',
          },
          h('div', { class: `source-dot ${source}`, text: sourceMeta(source).short }),
          h(
            'div',
            { class: 'login-nav-text' },
            h('div', { class: 'login-nav-name', text: SOURCE_LABEL[source] }),
            h('div', {
              class: `login-nav-status${info.loggedIn ? ' is-on' : ''}`,
              text: info.loggedIn ? (info.nickname || info.userId || '已登录') : '未登录',
            }),
          ),
        );
        item.addEventListener('click', () => {
          if (active === source) return;
          active = source;
          renderNav();
          renderPane();
        });
        nav.append(item);
      }
    };

    const hostFor = (source: AccountSource): PlatformLoginHost => {
      const provider = bySource.get(source)!;
      const meta = sourceMeta(source);
      return {
        source,
        pluginId: provider.pluginId,
        name: meta.label,
        shortName: meta.short,
        account: () => accountOf(source),
        refreshAccounts: async () => {
          await refreshAccounts();
          this.likedCache.clear();
          this.syncAccount();
          this.refreshAccountDependentViews();
        },
        onAccountChanged: (listener) => onAccountChange((changed) => {
          if (closed) return;
          if (changed === null || changed === source) listener();
        }),
        drawQr: (canvas, content) =>
          QRCode.toCanvas(canvas, content, { width: 152, margin: 1, color: { dark: '#101114', light: '#ffffff' } }),
        toast: (text, kind) => toast(text, kind === 'error' ? 'error' : 'info'),
        close: () => this.closeLogin(),
      };
    };

    const renderPane = (): void => {
      disposePane?.();
      disposePane = null;
      pane.textContent = '';
      const provider = bySource.get(active);
      if (!provider) return;
      let handle: PlatformLoginHandle | null | undefined;
      try {
        handle = provider.panel(hostFor(active));
      } catch (error) {
        console.warn('[app] 平台登录面板挂载失败', error);
      }
      if (!handle || !handle.root) {
        pane.append(
          h('div', { class: 'login-panel' },
            h('div', { class: 'qr-note', text: `${SOURCE_LABEL[active] ?? active} 的登录面板暂时不可用` })),
        );
        return;
      }
      pane.append(handle.root);
      const dispose = handle.dispose;
      disposePane = () => {
        try { dispose?.(); } catch (error) { console.warn('[app] 平台登录面板释放失败', error); }
      };
    };

    const closeBtn = h('button', { class: 'icon-btn', title: '关闭' }, icon('close', 18));
    const enterBtn = h('button', { class: 'btn is-primary', text: '进入 Zilux2' });
    const skipBtn = h('button', { class: 'btn', text: '暂不登录' });
    const overlay = h(
      'div',
      { class: 'login' },
      h(
        'div',
        { class: 'login-card is-wide' },
        h(
          'div',
          { style: 'display:flex;align-items:flex-start;justify-content:space-between' },
          h(
            'div',
            {},
            h('h1', { class: 'login-title', text: '登录音乐平台' }),
            h('p', { class: 'login-sub', text: '选择平台后扫码登录；每个平台的登录界面与流程由该平台插件自己提供。' }),
          ),
          closeBtn,
        ),
        h('div', { class: 'login-body' }, nav, pane),
        h(
          'div',
          { class: 'login-actions' },
          h('span', { class: 'login-sub', style: 'margin:0', text: '登录信息只保存在本机' }),
          skipBtn,
          enterBtn,
        ),
      ),
    );
    closeBtn.addEventListener('click', () => this.closeLogin());
    skipBtn.addEventListener('click', () => this.closeLogin());
    enterBtn.addEventListener('click', () => this.closeLogin());
    // 账号态变化（登录成功 / 退出 / 失效）：重绘平台列表状态与当前面板（面板据 host.account() 呈现已登录或未登录）。
    const offAccount = onAccountChange(() => {
      if (closed || this.loginOverlay !== overlay) return;
      renderNav();
      renderPane();
    });
    disposeOverlay = () => {
      closed = true;
      offAccount();
    };
    this.loginOverlay = overlay;
    this.loginPaneDispose = () => {
      disposePane?.();
      disposePane = null;
      disposeOverlay?.();
      disposeOverlay = null;
    };
    document.body.append(overlay);
    renderNav();
    renderPane();
  }

  private closeLogin(): void {
    this.cancelLoginOverlayAutoClose();
    this.loginPaneDispose?.();
    this.loginPaneDispose = null;
    if (!this.loginOverlay) return;
    this.loginOverlay.remove();
    this.loginOverlay = null;
  }

  /* ------------------------------------------------------------------ */
  /* 播放条                                                              */
  /* ------------------------------------------------------------------ */

  private buildPlayerBar(): void {
    this.pbCover = h('img', { class: 'pb-cover-img', draggable: 'false' });
    this.pbTitle = h('div', { class: 'pb-title', text: '未在播放' });
    this.pbArtist = h('div', { class: 'pb-artist', text: '' });
    this.pbSource = h('span', { class: 'pb-source', text: '' });
    this.pbMiniTime = h('span', { class: 'pb-mini-time', text: '0:00 / 0:00' });
    this.pbMiniNext = h('span', { class: 'pb-mini-next is-empty', text: '' });
    this.pbMiniLine = h('div', { class: 'pb-mini-line' }, this.pbMiniTime, this.pbMiniNext);

    this.pbCoverWrap = h(
      'div',
      { class: 'pb-cover is-clickable', role: 'button', tabindex: '0', title: '查看歌词' },
      this.pbCover,
    );
    // 播放条封面：迷你窗里点它就是「展开方形封面」，其余情况是在歌词页之间来回切。
    // 迷你窗整条都可以拖动，所以这里按「按下-抬起位移很小」判成点击，避免拖窗时误切。
    const openLyricsFromCover = () => {
      if (this.root.classList.contains('is-mini')) return;
      this.toggleLyricsPage();
    };
    // click 只在「没有拖动」时才会派发，用它判定最稳；pointerdown 的坐标只用来兜底。
    this.pbCoverWrap.addEventListener('click', () => {
      if (!this.root.classList.contains('is-mini') || this.miniTransition !== 'idle') return;
      this.toggleMiniCover();
    });
    this.pbCoverWrap.addEventListener('click', openLyricsFromCover);
    // 小窗：鼠标在窗内常亮，移开 1.6 秒后收起信息层（只剩封面）。
    // 挂在 root 上：这里 this.playerbar 还没创建，之前那两行是空操作。
    this.root.addEventListener('mouseenter', () => this.wakeMiniChrome());
    this.root.addEventListener('mouseleave', () => this.scheduleMiniIdle());
    this.pbCoverWrap.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        openLyricsFromCover();
      }
    });
    this.pbMeta = h(
      'div',
      { class: 'pb-meta is-clickable', role: 'button', tabindex: '0', title: '查看歌词' },
      h('div', { class: 'pb-title-line' }, this.pbTitle, this.pbSource),
      this.pbArtist,
      this.pbMiniLine,
    );
    // 歌名/歌手这一块也能进出歌词；用 pointerdown 避免播放条展开位移吞掉 click
    this.pbMeta.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (this.miniMode) {
        this.toggleMiniMode();
        return;
      }
      this.toggleLyricsPage();
    });
    this.pbMeta.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      if (this.miniMode) {
        this.toggleMiniMode();
        return;
      }
      this.toggleLyricsPage();
    });

    const prevBtn = h('button', { class: 'pb-btn pb-prev', title: '上一首', 'data-guide': 'pb-prev' }, icon('prev'));
    // 悬停展开的 0.98s 里按钮仍在位移，用 pointerdown 保证按下即生效
    prevBtn.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      event.stopPropagation();
      this.muteTransitionCard();
      prev();
    });
    this.pbPlayBtn = h('button', { class: 'pb-btn is-main', title: '播放/暂停', 'data-guide': 'pb-play' }, icon('playMain', 20));
    this.pbPlayBtn.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      event.stopPropagation();
      toggle();
    });
    const nextBtn = h('button', { class: 'pb-btn pb-next', title: '下一首', 'data-guide': 'pb-next' }, icon('next'));
    nextBtn.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      event.stopPropagation();
      this.muteTransitionCard();
      next();
    });

    this.pbCur = h('span', { class: 'pb-time', text: '0:00' });
    this.pbDur = h('span', { class: 'pb-time', text: '0:00' });
    this.pbLoaded = h('div', { class: 'track-loaded' });
    this.pbFill = h('div', { class: 'track-fill' });
    const rail = h('div', { class: 'track-rail' }, this.pbLoaded, this.pbFill);
    // 进度条上的标记：暖色带 = 无缝过渡区间，淡带 + 短竖线 = 能量最高的高潮段；
    // 虚线带 = 小节循环区间，数字刻度 = 热 cue（1–4）。
    this.pbMergeMark = h('div', { class: 'track-mark track-mark-merge is-off' });
    this.pbClimaxBand = h('div', { class: 'track-mark track-mark-climax-band is-off' });
    this.pbClimaxMark = h('div', { class: 'track-mark track-mark-climax is-off' });
    this.pbLoopBand = h('div', { class: 'track-mark track-mark-loop is-off' });
    this.pbCueMarks = [0, 1, 2, 3].map((slot) =>
      h('div', { class: `track-mark track-mark-cue is-off track-mark-cue-${slot + 1}` }),
    );
    this.pbMarks = h(
      'div',
      { class: 'track-marks' },
      this.pbLoopBand,
      this.pbClimaxBand,
      this.pbMergeMark,
      this.pbClimaxMark,
      ...this.pbCueMarks,
    );
    const track = h('div', { class: 'track', title: '点击或拖动跳转', 'data-guide': 'pb-progress' }, rail, this.pbMarks);
    this.pbTrackEl = track;
    const seekTo = (clientX: number): void => {
      const rect = track.getBoundingClientRect();
      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      const state = playerState();
      seek(ratio * state.durationMs);
    };
    track.addEventListener('pointerdown', (event) => {
      track.setPointerCapture(event.pointerId);
      seekTo(event.clientX);
    });
    track.addEventListener('pointermove', (event) => {
      if (!track.hasPointerCapture(event.pointerId)) return;
      seekTo(event.clientX);
    });

    this.pbModeBtn = h('button', { class: 'pb-btn pb-mode', title: '播放模式' }, icon('repeat'));
    // 用 pointerdown：播放条悬停展开的 0.66s 里按钮还在位移，click 的 mouseup 容易落到别的元素上
    this.pbModeBtn.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (this.smartMixActive) this.exitSmartMix('manual');
      const mode = cycleMode();
      this.paintModeBtn(mode);
      toast(mode === 'list' ? '列表循环' : mode === 'single' ? '单曲循环' : '随机播放');
    });

    this.pbLikeBtn = h('button', { class: 'pb-btn pb-like', title: '收藏' }, icon('heart'));
    this.pbCommentBtn = h('button', { class: 'pb-btn pb-comment', title: '查看评论' }, icon('comment'));
    this.pbCommentBtn.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      event.stopPropagation();
      this.openTrackComments(playerState().track);
    });
    this.pbLikeBtn.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      event.stopPropagation();
      const current = playerState().track;
      void toggleLiked().then((result) => {
        if (result === 'error') {
          toast(current?.source === 'local' ? '本地歌曲不支持收藏' : '收藏失败：请检查登录状态或平台限制', 'error');
          return;
        }
        toast(result === 'liked' ? '已加入「我喜欢的音乐」' : '已取消收藏');
        this.afterLikedChange(result === 'liked');
      });
    });

    const lyricsBtn = h(
      'button',
      { class: 'pb-btn pb-btn-lyrics', title: '歌词', 'data-guide': 'pb-lyrics' },
      h('span', { class: 'pb-glyph', text: '词' }),
    );
    lyricsBtn.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      event.stopPropagation();
      // 「词」按钮和封面一样：已经打开歌词就退出
      this.toggleLyricsPage();
    });

    // 外观与播放条进度轨道同款：细轨 + 主题渐变填充，不再使用浏览器原生白色圆钮。
    // 真实 input 透明覆盖在轨道上：点击、拖动、方向键、焦点展开播放条等行为全部保留。
    this.volumeInput = h('input', {
      class: 'volume-range',
      type: 'range',
      min: '0',
      max: '100',
      step: '1',
      value: String(Math.round(getSettings().playback.volume * 100)),
      'aria-label': '音量',
    });
    this.volumeInput.addEventListener('input', () => {
      this.applyVolumeValue(Number(this.volumeInput.value));
    });
    this.volumeFill = h('span', { class: 'volume-fill' });
    this.volumeIcon = h('span', { class: 'volume-icon' }, icon('volume', 16));
    this.volumeValue = h('span', { class: 'volume-value', text: `${Math.round(getSettings().playback.volume * 100)}%` });
    const volumeTrack = h(
      'div',
      { class: 'volume-track' },
      h('span', { class: 'volume-rail' }, this.volumeFill),
      this.volumeInput,
    );
    const volumeWrap = h('div', { class: 'volume-wrap', title: '滚轮调节音量' }, this.volumeIcon, volumeTrack, this.volumeValue);
    // 在音量条区域直接滚滚轮调音量（上下 4%）
    volumeWrap.addEventListener(
      'wheel',
      (event) => {
        event.preventDefault();
        const step = event.deltaY < 0 ? 4 : -4;
        this.applyVolumeValue(Number(this.volumeInput.value) + step);
      },
      { passive: false },
    );

    const downloadBtn = createDownloadEntryButton((anchor) => this.openPlaybarDownloadMenu(anchor));
    // 人声分离：原声 → 伴奏 → 人声 循环；状态跨曲目保持。显示文字而不是图标。
    this.pbStemBtn = h(
      'button',
      { class: 'pb-btn pb-stem', title: '人声分离：原声（点击切换）', 'data-qa': 'stem-toggle' },
      h('span', { class: 'pb-stem-label', text: '原声' }),
    );
    this.pbStemBtn.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      event.stopPropagation();
      this.cycleStemMode();
    });
    this.updateStemButton();
    // 待播队列入口：迷你小窗放不下队列面板，先退出迷你、等窗口长回去再展开。
    this.pbQueueBtn = h(
      'button',
      { class: 'pb-btn pb-queue', title: '待播队列', 'data-qa': 'queue-toggle', 'data-guide': 'pb-queue' },
      icon('list', 15),
    );
    this.pbQueueBtn.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      event.stopPropagation();
      this.openQueueFromPlaybar();
    });
    // 迷你播放器入口：只发指令，窗口切换由宿主完成并回推事件。
    this.miniBtn = h(
      'button',
      { class: 'pb-btn pb-mini', title: '迷你播放器（置顶小窗）', 'data-qa': 'mini-toggle' },
      icon('minimize', 15),
    );
    this.miniBtn.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      event.stopPropagation();
      this.toggleMiniMode();
    });
    const bar = h(
      'div',
      { class: 'playerbar', 'data-guide': 'playerbar' },
      h('div', { class: 'pb-leading', 'data-guide': 'pb-leading' },
        this.pbCoverWrap, this.pbMeta,
        h('div', { class: 'pb-actions', 'data-guide': 'pb-actions' }, this.pbModeBtn, this.pbLikeBtn, this.pbCommentBtn, downloadBtn, this.pbStemBtn, this.pbQueueBtn),
      ),
      h('div', { class: 'pb-controls', 'data-guide': 'pb-controls' }, prevBtn, this.pbPlayBtn, nextBtn),
      h('div', { class: 'pb-trailing' },
        h('div', { class: 'pb-progress', 'data-guide': 'pb-progress' }, this.pbCur, track, this.pbDur),
        h('div', { class: 'pb-extra', 'data-guide': 'pb-extra' }, lyricsBtn, volumeWrap, this.miniBtn),
      ),
    );

    this.seamlessHint = h('div', { class: 'pb-seamless-hint', 'aria-live': 'polite' });
    const wrap = h('div', { class: 'playerbar-wrap' }, bar, this.seamlessHint);
    this.root.append(wrap);
    this.playerbar = bar;
    this.playerbarWrap = wrap;
    // 非默认歌词效果下，播放条不该长期占着画面：空闲一会儿就收起，鼠标一动立刻回来。
    this.playerbar.addEventListener('pointerenter', () => this.revealPlayerbar());
    this.playerbar.addEventListener('pointerleave', () => this.schedulePlayerbarAutoHide());
    const onPlayerbarPointerMove = (event: PointerEvent): void => {
      if (event.pointerType === 'touch') return;
      if (!this.lyrics || lyricsLumiereMode() === 'off' || !playerState().track) return;
      this.revealPlayerbar();
      this.schedulePlayerbarAutoHide();
    };
    document.addEventListener('pointermove', onPlayerbarPointerMove, { passive: true });
    this.disposers.add(() => document.removeEventListener('pointermove', onPlayerbarPointerMove));
    // Use the actual toolbar width as the animation endpoint. A 500px cap
    // leaves a long interval with no visible movement while collapsing.
    const extra = bar.querySelector<HTMLElement>('.pb-extra')!;
    const measureExtra = () => {
      if (this.miniMode) return;
      const children = Array.from(extra.children) as HTMLElement[];
      const gap = parseFloat(getComputedStyle(extra).columnGap) || 0;
      const width = children.reduce((sum, child) => sum + child.getBoundingClientRect().width, 0)
        + gap * Math.max(0, children.length - 1);
      if (width > 0 && Math.abs(width - lastExtraWidth) > 1) {
        lastExtraWidth = width;
        bar.style.setProperty('--pb-extra-width', `${width}px`);
      }
    };
    let lastExtraWidth = 0;
    let measureRaf = 0;
    const scheduleMeasure = () => {
      if (measureRaf) return;
      measureRaf = window.requestAnimationFrame(() => { measureRaf = 0; measureExtra(); });
    };
    const extraObserver = new ResizeObserver(scheduleMeasure);
    for (const child of extra.children) extraObserver.observe(child);
    scheduleMeasure();

    // 展开/收起由状态位驱动，不再交给 CSS :hover。
    // :hover 方式下，宽度动画本身会改变元素边界：指针落在边缘时会被动画「甩出去」，
    // 一旦移出就收起、收起后指针又落回条内、于是再次展开——看上去就是疯狂抽搐。
    // 这里只在指针真正进入时打开；离开后延迟 90ms 再确认一次，指针还在条内就不收起。
    let barCloseTimer = 0;
    let barResizeTimer = 0;
    // 宽度过渡期间关掉 backdrop-filter：否则模糊采样矩形每帧变一次，
    // 整条播放条每帧重新模糊（200Hz 下最贵的一项）。
    const markBarResizing = () => {
      bar.classList.add('is-resizing');
      window.clearTimeout(barResizeTimer);
      barResizeTimer = window.setTimeout(() => bar.classList.remove('is-resizing'), 320);
    };
    bar.addEventListener('pointerenter', () => {
      window.clearTimeout(barCloseTimer);
      markBarResizing();
      bar.classList.add('is-open');
    });
    bar.addEventListener('pointerleave', () => {
      window.clearTimeout(barCloseTimer);
      barCloseTimer = window.setTimeout(() => {
        if (bar.matches(':hover') || bar.matches(':focus-within')) return;
        markBarResizing();
        bar.classList.remove('is-open');
      }, 90);
    });
    bar.addEventListener('pointercancel', () => {
      window.clearTimeout(barCloseTimer);
      bar.classList.remove('is-open');
    });
    const onBarWindowBlur = (): void => {
      window.clearTimeout(barCloseTimer);
      bar.classList.remove('is-open');
    };
    window.addEventListener('blur', onBarWindowBlur);
    this.disposers.add(() => window.removeEventListener('blur', onBarWindowBlur));
    // 迷你态整条播放条即拖动区（控件/进度条除外）；双击空白处退出迷你。
    bar.addEventListener('pointerdown', (event) => {
      if (!this.miniMode || this.miniTransition !== 'idle' || event.button !== 0) return;
      const target = event.target as HTMLElement | null;
      if (target && target.closest('button, input, a, .slider, .pb-progress')) return;
      host.drag();
    });
    // 双击退出和小窗里「点封面切方形态」会互相打架：连点两下第二下就变成退出。
    // 退出只留 Esc 与标题栏按钮，避免误触。
  }

  /** 迷你播放器按钮：只向宿主发请求，实际状态以 window/miniMode 回推为准。 */
  private toggleMiniMode(): void {
    if (this.miniTransition !== 'idle') return;
    // 同一次点击可能同时来自 click 与 pointerup，重复调用会让窗口刚进迷你又立刻退出。
    const stamp = performance.now();
    if (stamp - this.miniToggleAt < 700) return;
    this.miniToggleAt = stamp;
    const enabled = !this.miniMode;
    const dims = MINI_SIZE_DIMS[getSettings().appearance.miniSize] ?? MINI_SIZE_DIMS.standard;
    this.beginMiniTransition(enabled);
    host.setMiniMode(enabled, enabled ? dims.width : undefined, enabled ? dims.height : undefined);
  }

  /** 宿主确认方形态：只切排版，不再回头请求窗口尺寸。 */
  private applyMiniCover(expanded: boolean): void {
    if (!this.root.classList.contains('is-mini')) return;
    this.root.classList.toggle('is-mini-cover', expanded);
    document.body.classList.toggle('is-mini-cover', expanded);
    if (expanded) this.wakeMiniChrome();
    else this.root.classList.remove('is-mini-idle');
  }

  /** 迷你小窗两态：只发请求，排版等宿主回推 window/miniCover，避免窗口与排版脱节。 */
  private toggleMiniCover(): void {
    const next = !this.root.classList.contains('is-mini-cover');
    host.setMiniCover(next);
  }

  /** 鼠标进了小窗就把信息层点亮。 */
  private wakeMiniChrome(): void {
    if (!this.miniMode) return;
    this.root.classList.remove('is-mini-idle');
    this.applyMiniChromeAlpha('1');
    if (this.miniIdleTimer) {
      window.clearTimeout(this.miniIdleTimer);
      this.miniIdleTimer = 0;
    }
  }

  /** 鼠标离开后把标题、进度、控制收起来，只留封面。 */
  private scheduleMiniIdle(): void {
    if (!this.miniMode) return;
    if (this.miniIdleTimer) window.clearTimeout(this.miniIdleTimer);
    this.miniIdleTimer = window.setTimeout(() => {
      this.miniIdleTimer = 0;
      if (!this.miniMode) return;
      this.root.classList.add('is-mini-idle');
      this.applyMiniChromeAlpha('0');
    }, 1600);
  }

  /** 信息层透明度内联写死：样式表里有 opacity:1 !important，靠类名压不住。 */
  private applyMiniChromeAlpha(value: '0' | '1'): void {
    const targets: Array<Element | null> = [
      this.pbMeta,
      this.playerbar?.querySelector('.pb-progress') ?? null,
      this.playerbar?.querySelector('.pb-mini-line') ?? null,
      this.playerbar?.querySelector('.pb-controls') ?? null,
      ...Array.from(this.playerbar?.querySelectorAll('.pb-controls .pb-btn') ?? []),
    ];
    for (const node of targets) {
      const el = node as HTMLElement | null;
      if (!el?.style) continue;
      if (value === '0') el.style.setProperty('opacity', '0', 'important');
      else el.style.removeProperty('opacity');
    }
  }

  /**
   * 过渡试放台：把「当前曲 → 下一首」的过渡计划画成时间轴和两条增益曲线，并可按真实时长
   * 模拟播放一遍（只跑视觉，不出声），用来检查接点、时长与低频交接是否合理。
   */
  private openCrossfadeLab(): void {
    this.closeCrossfadeLab();
    const state = playerState();
    const debug = readCrossfadeDebug();
    const next = state.queue[state.index + 1] ?? null;
    const current = state.track;

    const overlay = h('div', { class: 'lab-overlay', role: 'dialog', 'aria-label': '过渡试放台' });
    const closeBtn = h('button', { class: 'lab-close', title: '关闭', text: '×' });
    const close = (): void => this.closeCrossfadeLab();
    closeBtn.addEventListener('click', close);
    overlay.addEventListener('pointerdown', (event) => {
      if (event.target === overlay) close();
    });

    const titleRow = h(
      'div',
      { class: 'lab-head' },
      h('div', { class: 'lab-kicker', text: '过渡试放台' }),
      closeBtn,
    );
    const titles = h(
      'div',
      { class: 'lab-titles' },
      h('div', { class: 'lab-title', text: current ? current.title : '未在播放' }),
      h('div', { class: 'lab-arrow', text: '→' }),
      h('div', { class: 'lab-title', text: next ? next.title : '没有下一首' }),
    );

    const body: HTMLElement[] = [titleRow, titles];

    if (!current || !next) {
      body.push(
        h('div', {
          class: 'lab-empty',
          text: current ? '队列里没有下一首，先有下一首才能试放过渡。' : '还没有在播放的歌曲。',
        }),
      );
    } else if (debug.fadeMs <= 0 || debug.phase !== 'prepared') {
      body.push(
        h('div', {
          class: 'lab-empty',
          text: '过渡计划还没准备好：先让这首歌播一会儿（或等下一首分析完成），再打开试放台。',
        }),
      );
    } else {
      const fadeMs = debug.fadeMs;
      const startMs = debug.fadeStartPosMs;
      const width = 640;
      const height = 150;
      const padX = 8;
      const topY = 34;
      const bottomY = height - 26;
      const spanX = width - padX * 2;
      const x = (ratio: number): number => padX + spanX * Math.max(0, Math.min(1, ratio));
      const style =
        debug.styleResolved === 'cut' ? 'cut' : debug.styleResolved === 'equal' ? 'equal' : 'am';
      const gainA = (t: number): number => (style === 'cut' ? (t < 0.02 ? 1 : 0) : style === 'equal' ? 1 - t : Math.cos((t * Math.PI) / 2));
      const gainB = (t: number): number => (style === 'cut' ? (t < 0.02 ? 0 : 1) : style === 'equal' ? t : Math.sin((t * Math.PI) / 2));
      const pathFor = (gain: (t: number) => number): string => {
        const points: string[] = [];
        for (let i = 0; i <= 40; i += 1) {
          const t = i / 40;
          points.push(`${i === 0 ? 'M' : 'L'}${x(t).toFixed(1)},${(bottomY - gain(t) * (bottomY - topY)).toFixed(1)}`);
        }
        return points.join(' ');
      };
      const svgNs = 'http://www.w3.org/2000/svg';
      const svg = document.createElementNS(svgNs, 'svg');
      svg.setAttribute('class', 'lab-curve');
      svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
      svg.setAttribute('preserveAspectRatio', 'none');
      const add = (tag: string, attrs: Record<string, string>, textNode?: string): SVGElement => {
        const node = document.createElementNS(svgNs, tag);
        for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
        if (textNode !== undefined) node.textContent = textNode;
        svg.appendChild(node);
        return node;
      };
      add('line', { x1: `${padX}`, y1: `${bottomY}`, x2: `${width - padX}`, y2: `${bottomY}`, class: 'lab-axis' });
      add('line', { x1: `${padX}`, y1: `${topY}`, x2: `${padX}`, y2: `${bottomY}`, class: 'lab-axis' });
      add('rect', {
        x: `${x(0)}`,
        y: `${topY}`,
        width: `${x(1) - x(0)}`,
        height: `${bottomY - topY}`,
        class: 'lab-overlap',
      });
      add('path', { d: pathFor(gainA), class: 'lab-gain lab-gain-a' });
      add('path', { d: pathFor(gainB), class: 'lab-gain lab-gain-b' });
      const bassT = Math.max(0, Math.min(1, debug.bassHandoffP));
      if (bassT > 0) {
        let bassX = x(bassT);
        let bassLabelX = bassX;
        add('line', { x1: `${bassX}`, y1: `${topY}`, x2: `${bassX}`, y2: `${bottomY}`, class: 'lab-bass' });
        const bassText = add('text', { x: `${bassLabelX}`, y: '18', class: 'lab-note' }, '低频交接');
        const bbox = (bassText as unknown as { getBBox?: () => { width: number } }).getBBox?.();
        const bassW = bbox?.width ?? 52;
        bassLabelX = Math.min(width - padX - bassW, Math.max(padX, bassX - bassW / 2));
        bassText.setAttribute('x', `${bassLabelX}`);
      }
      const playhead = add('line', {
        x1: `${padX}`,
        y1: `${topY - 8}`,
        x2: `${padX}`,
        y2: `${bottomY + 8}`,
        class: 'lab-playhead',
      });
      add('text', { x: `${padX}`, y: `${height - 6}`, class: 'lab-note' }, `${fmtTime(startMs)}`);
      add('text', { x: `${width - padX}`, y: `${height - 6}`, 'text-anchor': 'end', class: 'lab-note' }, `${fmtTime(startMs + fadeMs)}`);

      const stats = h(
        'div',
        { class: 'lab-stats' },
        h('div', { class: 'lab-stat' }, h('span', { class: 'lab-stat-label', text: '风格' }), h('span', { class: 'lab-stat-value', text: debug.styleResolved === 'am' ? '交融' : debug.styleResolved === 'equal' ? '等功率' : '快速切入' })),
        h('div', { class: 'lab-stat' }, h('span', { class: 'lab-stat-label', text: '淡化时长' }), h('span', { class: 'lab-stat-value', text: formatFadeSeconds(fadeMs) })),
        h('div', { class: 'lab-stat' }, h('span', { class: 'lab-stat-label', text: 'A 起点' }), h('span', { class: 'lab-stat-value', text: fmtTime(startMs) })),
        h('div', { class: 'lab-stat' }, h('span', { class: 'lab-stat-label', text: 'B 起播' }), h('span', { class: 'lab-stat-value', text: fmtTime(debug.bStartFileMs) })),
        h('div', { class: 'lab-stat' }, h('span', { class: 'lab-stat-label', text: '变速比' }), h('span', { class: 'lab-stat-value', text: debug.tempoMatched ? `×${debug.tempoRate.toFixed(3)}` : '不变速' })),
        h('div', { class: 'lab-stat' }, h('span', { class: 'lab-stat-label', text: '低频交接' }), h('span', { class: 'lab-stat-value', text: debug.bassHandoffP > 0 ? `第 ${Math.max(1, Math.round(debug.bassHandoffP * (debug.phraseBars || 2)))} 小节附近` : '不交接' })),
        h('div', { class: 'lab-stat' }, h('span', { class: 'lab-stat-label', text: '响度补偿' }), h('span', { class: 'lab-stat-value', text: `${debug.gainTrimDb >= 0 ? '+' : ''}${debug.gainTrimDb.toFixed(1)} dB` })),
        h('div', { class: 'lab-stat' }, h('span', { class: 'lab-stat-label', text: '混音方式' }), h('span', { class: 'lab-stat-value', text: debug.structureActive ? `结构混音 · ${debug.phraseBars} 小节` : debug.handoffActive ? '歌词衔接' : '普通淡化' })),
      );

      const playBtn = h('button', { class: 'btn', text: '模拟播放' });
      const progressText = h('span', { class: 'lab-progress', text: `0.0 / ${formatFadeSeconds(fadeMs)}` });
      let raf = 0;
      let startAt = 0;
      const stop = (): void => {
        window.cancelAnimationFrame(raf);
        raf = 0;
        playBtn.textContent = '模拟播放';
        playhead.setAttribute('x1', `${x(0)}`);
        playhead.setAttribute('x2', `${x(0)}`);
        progressText.textContent = `0.0 / ${formatFadeSeconds(fadeMs)}`;
      };
      const tick = (now: number): void => {
        if (!startAt) startAt = now;
        const elapsed = now - startAt;
        const ratio = Math.min(1, elapsed / fadeMs);
        const px = x(ratio);
        playhead.setAttribute('x1', `${px}`);
        playhead.setAttribute('x2', `${px}`);
        progressText.textContent = `${(ratio * fadeMs / 1000).toFixed(1)} / ${formatFadeSeconds(fadeMs)}  ${ratio >= 1 ? '· 完成' : ''}`;
        if (ratio < 1) raf = window.requestAnimationFrame(tick);
        else {
          raf = 0;
          playBtn.textContent = '再看一遍';
        }
      };
      playBtn.addEventListener('click', () => {
        if (raf) {
          stop();
          return;
        }
        startAt = 0;
        playBtn.textContent = '停止';
        raf = window.requestAnimationFrame(tick);
      });
      this.crossfadeLabStop = stop;
      body.push(h('div', { class: 'lab-stage' }, svg), stats, h('div', { class: 'lab-actions' }, playBtn, progressText));
    }

    // ---- 分轨换手预案（T5-2）：把 debug.advancedPreview 画成四条泳道 ----
    const preview = debug.advancedPreview;
    const modeText = preview
      ? preview.mode === 'standard'
        ? '标准（不换手）'
        : preview.mode === 'advancedSafe'
          ? '进阶 · 稳妥'
          : '进阶'
      : '';
    const planParts: HTMLElement[] = [
      h('div', {
        class: 'lab-plan-title',
        text: preview ? `分轨换手预案 · ${modeText}${preview.template ? ` · ${preview.template}` : ''}` : '分轨换手预案',
      }),
    ];
    if (!preview) {
      planParts.push(h('div', { class: 'lab-plan-empty', text: '还没准备过过渡，先点「准备」再看预案。' }));
    } else {
      for (const line of preview.summary) planParts.push(h('div', { class: 'lab-plan-line', text: line }));
      if (preview.blocks.length) {
        const barMs = Math.max(1, preview.barMs);
        const bars = Math.max(1, Math.min(64, Math.round(preview.totalMs / barMs)));
        const lanes: Array<[string, string]> = [
          ['drums', '鼓'],
          ['bass', '低音'],
          ['other', '旋律'],
          ['vocals', '人声'],
        ];
        for (const [stem, label] of lanes) {
          const row = h('div', {
            class: 'lab-plan-lane',
            style: 'display:flex;align-items:center;gap:6px;margin:2px 0;',
          });
          row.append(h('span', { class: 'lab-plan-lane-name', style: 'width:38px;flex:0 0 38px;font-size:11px;color:#9aa4b2;', text: label }));
          const track = h('div', {
            class: 'lab-plan-track',
            style: 'position:relative;flex:1 1 auto;height:16px;background:#151515;border:1px solid #2a2a2a;border-radius:3px;overflow:hidden;',
          });
          for (const block of preview.blocks) {
            if (block.stem !== stem) continue;
            const color = block.kind === 'echo' ? '#a855f7' : block.kind === 'duck' ? '#64748b' : block.deck === 'A' ? '#3b82f6' : '#f97316';
            const height = block.kind === 'duck' ? '6px' : '14px';
            const top = block.kind === 'duck' ? '0px' : '1px';
            const piece = h('div', {
              class: 'lab-plan-block',
              title: block.label,
              style:
                `position:absolute;left:${(block.x * 100).toFixed(2)}%;` +
                `width:${Math.max(block.width * 100, 0.8).toFixed(2)}%;top:${top};height:${height};` +
                `background:${color};opacity:${block.kind === 'echo' ? '0.55' : '0.9'};border-radius:2px;`,
            });
            track.append(piece);
          }
          row.append(track);
          planParts.push(row);
        }
        // 小节刻度：首尾各标一次，中间按密度抽样，避免 32 小节挤成一团。
        const ticks: string[] = [];
        const step = bars <= 8 ? 1 : bars <= 16 ? 2 : 4;
        for (let bar = 1; bar <= bars; bar += step) ticks.push(`${bar}`);
        ticks.push(`${bars}`);
        planParts.push(
          h('div', {
            class: 'lab-plan-axis',
            style: 'padding-left:44px;font-size:10px;color:#6b7280;',
            text: `小节 ${ticks.join(' · ')}（共 ${bars} 小节 / ${(preview.totalMs / 1000).toFixed(1)} s）`,
          }),
        );
      } else if (preview.emptyReason) {
        planParts.push(h('div', { class: 'lab-plan-empty', text: preview.emptyReason }));
      }
    }
    body.push(h('div', { class: 'lab-plan', style: 'margin-top:10px;' }, ...planParts));

    const hint = h('div', {
      class: 'lab-hint',
      text: '这里只画计划与曲线、按真实时长走一遍播放头，不出声；实际听感以播放时的过渡为准。',
    });
    const card = h('div', { class: 'lab-card' }, ...body, hint);
    overlay.append(card);
    this.crossfadeLab = overlay;
    // 挂到 body 上，避免被设置面板的层叠上下文压住。
    document.body.append(overlay);
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        close();
      }
    };
    window.addEventListener('keydown', onKey);
    this.crossfadeLabDispose = () => window.removeEventListener('keydown', onKey);
  }

  private closeCrossfadeLab(): void {
    this.crossfadeLabStop?.();
    this.crossfadeLabStop = null;
    this.crossfadeLabDispose?.();
    this.crossfadeLabDispose = null;
    this.crossfadeLab?.remove();
    this.crossfadeLab = null;
  }

  /** 播放条「待播队列」：迷你态先退出迷你，等窗口长回去再展开队列。 */
  private openQueueFromPlaybar(): void {
    if (this.miniMode && this.miniTransition === 'idle') {
      this.toggleMiniMode();
      window.setTimeout(() => {
        if (!this.miniMode && !this.upnextOpen) this.openUpNext();
      }, 480);
      return;
    }
    if (this.upnextOpen) this.closeUpNext();
    else this.openUpNext();
  }

  /**
   * 进入过渡态：宿主会把窗口从当前大小平滑补间到迷你尺寸（320/380ms），
   * 页面先切到「只有一张悬浮小卡」的过渡布局，窗口边缘围着卡片运动；
   * 宿主动画结束回推 window/miniMode 后再落到最终布局（事件丢失时 900ms 兜底）。
   */
  private beginMiniTransition(enabled: boolean): void {
    this.clearMiniFallback();
    this.miniTransition = enabled ? 'entering' : 'exiting';
    const cls = enabled ? 'is-mini-entering' : 'is-mini-exiting';
    this.root.classList.add(cls);
    document.body.classList.add(cls);
    this.miniFallbackTimer = window.setTimeout(() => {
      this.miniFallbackTimer = 0;
      this.applyMiniMode(enabled);
    }, 900);
  }

  private clearMiniFallback(): void {
    if (!this.miniFallbackTimer) return;
    window.clearTimeout(this.miniFallbackTimer);
    this.miniFallbackTimer = 0;
  }

  private endMiniTransition(): void {
    this.clearMiniFallback();
    this.miniTransition = 'idle';
    this.root.classList.remove('is-mini-entering', 'is-mini-exiting');
    document.body.classList.remove('is-mini-entering', 'is-mini-exiting');
  }

  /**
   * 读回上次的迷你态（只用于启动首帧预置布局）。
   *
   * 之前这个键只写不读：重启时页面先按「完整模式」画一帧，宿主再推 miniMode 事件，
   * 迷你窗里会看到一次明显的布局跳变。宿主事件到达后仍以宿主为准。
   */
  private restoreMiniModeSeed(): boolean {
    try {
      return window.localStorage.getItem(MINI_MODE_KEY) === '1';
    } catch {
      return false;
    }
  }

  /** 应用迷你态：只改页面布局；窗口尺寸/置顶由宿主负责。 */
  private applyMiniMode(enabled: boolean): void {
    const wasMini = this.miniMode;
    this.endMiniTransition();
    this.miniMode = enabled;
    this.root.classList.toggle('is-mini', enabled);
    document.body.classList.toggle('is-mini', enabled);
    try {
      window.localStorage.setItem(MINI_MODE_KEY, enabled ? '1' : '0');
    } catch {
      /* 忽略：localStorage 不可用不影响布局。 */
    }
    if (enabled) {
      this.closeUpNext();
      this.closeSearchDock();
      if (this.lyrics) this.closeLyrics();
      closeDownloadPanel();
    } else if (wasMini) {
      this.beginMiniRestore();
    }
    this.paintMiniBtn();
    if (enabled && !wasMini) {
      // 只在刚进迷你时量一次宽度；宿主回推的重复事件不再触发测量，避免自喂循环。
      window.requestAnimationFrame(() => this.syncMiniWidth());
    } else if (!enabled) {
      this.miniIdleTimer = window.clearTimeout(this.miniIdleTimer) as unknown as number;
      this.root.classList.remove('is-mini-cover', 'is-mini-idle');
      document.body.classList.remove('is-mini-cover', 'is-mini-idle');
      host.setMiniCover(false);
    }
  }

  /**
   * 迷你态：按播放条内容实际宽度请求宿主微调窗口宽度（保持右边缘不动），
   * 让宽条不再留一大片空白。内容宽度用一次 max-content 测量拿到。
   */
  private syncMiniWidth(): void {
    // 关闭自适应测宽：宿主与页面会互相改窗口宽度，来回摆。迷你宽度固定由 MINI_SIZE 决定。
    return;
    if (!this.miniMode || !this.playerbar || this.miniTransition !== 'idle') return;
    if (this.root.classList.contains('is-mini-cover')) return;
    const el = this.playerbar;
    const prev = el.style.width;
    el.style.width = 'max-content';
    const measured = el.getBoundingClientRect().width;
    el.style.width = prev;
    if (!Number.isFinite(measured) || measured < 120) return;
    const dims = MINI_SIZE_DIMS[getSettings().appearance.miniSize] ?? MINI_SIZE_DIMS.standard;
    const width = Math.min(900, Math.max(360, Math.ceil(measured)));
    // 同一宽度不再重发：宿主改窗口 → 页面重排 → 再测宽，很容易自己喂自己形成死循环。
    if (Math.abs(width - this.lastMiniWidth) < 6) return;
    this.lastMiniWidth = width;
    // 宿主每次收到 miniMode 都会回推 window/miniMode 并触发一次 resize；
    // 内容宽度没变时再发同尺寸消息，会和 resize 回调互相触发，形成每帧几十次的死循环。
    if (Math.abs(window.innerWidth - width) <= 1) return;
    host.setMiniMode(true, width, dims.height);
  }

  /**
   * 退出迷你的收尾：窗口已经长回原尺寸，过渡期被隐藏的界面此时一次性出现，
   * 给顶层节点补一段很短的淡入，避免「纯色幕布 → 整页」的硬切。
   */
  private beginMiniRestore(): void {
    if (this.miniRestoreTimer) window.clearTimeout(this.miniRestoreTimer);
    this.root.classList.remove('is-mini-restored');
    void this.root.offsetWidth;
    this.root.classList.add('is-mini-restored');
    this.miniRestoreTimer = window.setTimeout(() => {
      this.miniRestoreTimer = 0;
      this.root.classList.remove('is-mini-restored');
    }, 280);
  }

  private paintMiniBtn(): void {
    if (!this.miniBtn) return;
    this.miniBtn.title = this.miniMode ? '退出迷你播放器（恢复完整窗口）' : '迷你播放器（置顶小窗）';
    this.miniBtn.replaceChildren(icon(this.miniMode ? 'maximize' : 'minimize', 15));
  }

  /* ------------------------------------------------------------------ */
  /* 待播队列                                                            */
  /* ------------------------------------------------------------------ */

  private buildUpNext(): void {
    const kicker = h('div', { class: 'upnext-kicker', text: '下一首' });
    this.upnextKicker = kicker;
    this.upnextCover = h('img', { class: 'upnext-cover', alt: '' });
    this.upnextTitle = h('div', { class: 'upnext-title', text: '' });
    this.upnextArtist = h('div', { class: 'upnext-artist artist-line', text: '' });
    this.upnextTransition = h('div', { class: 'upnext-transition', 'data-qa': 'upnext-transition', text: '' });
    // 外层用 div[role=button]：里面的歌手名是独立的行内 <button class="artist-link">，不能嵌套 button。
    this.upnextSummary = h(
      'div',
      { class: 'upnext-summary', role: 'button', tabindex: '0', title: '待播队列（点击展开）' },
      kicker,
      this.upnextCover,
      h('div', { class: 'upnext-meta' }, this.upnextTitle, this.upnextArtist, this.upnextTransition),
      icon('chevron', 16),
    );
    const toggleUpNext = (): void => {
      if (this.upnextOpen) this.closeUpNext();
      else this.openUpNext();
    };
    this.upnextSummary.addEventListener('click', toggleUpNext);
    this.upnextSummary.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ' && event.key !== 'Spacebar') return;
      event.preventDefault();
      event.stopPropagation();
      toggleUpNext();
    });

    const skip = h('button', { class: 'upnext-pill upnext-skip', title: '切换到下一首（当前这首不再播放）', text: '跳过这首' });
    skip.addEventListener('click', () => {
      this.muteTransitionCard();
      next();
      this.closeUpNext();
    });
    this.upnextList = h('ul', { class: 'upnext-list' });
    // 拖拽排序：行内 handler 见 renderUpNextList；列表空白区域接住拖拽 → 插到队尾。
    this.upnextList.addEventListener('dragover', (event) => {
      if (this.upnextDragFrom < 0) return;
      event.preventDefault();
      this.clearUpnextDropMarks();
      this.upnextList.classList.add('is-drop-tail');
    });
    this.upnextList.addEventListener('dragleave', () => {
      this.upnextList.classList.remove('is-drop-tail');
    });
    this.upnextList.addEventListener('drop', (event) => {
      if (this.upnextDragFrom < 0) return;
      event.preventDefault();
      this.commitUpnextDrop(playerState().queue.length);
    });
    const mixBtn = h('button', {
      class: 'upnext-pill upnext-mix',
      'data-qa': 'upnext-mix',
      title: 'AutoMix：按调性（Camelot）与 BPM 重排待播队列',
      text: 'AutoMix',
    });
    this.upnextMixBtn = mixBtn as HTMLButtonElement;
    mixBtn.addEventListener('click', () => {
      void this.runAutoMix();
    });
    this.upnextPanel = h(
      'div',
      { class: 'upnext-panel' },
      h(
        'div',
        { class: 'upnext-head' },
        h('div', { class: 'upnext-head-title', text: '待播队列' }),
        h('div', { class: 'upnext-head-actions' }, mixBtn, skip),
      ),
      this.upnextList,
      h('div', { class: 'upnext-hint', text: '拖动或 ↑↓ 调整顺序 · 双击播放 · 垃圾桶移出队列' }),
    );
    this.upnextRoot = h('div', { class: 'upnext is-hidden' }, this.upnextPanel, this.upnextSummary);
    // 待播与快捷设置都是挂在播放条右侧的独立胶囊
    this.playerbarWrap.append(this.upnextRoot);
    this.buildQuickSettings();
    const onUpNextOutside = (event: PointerEvent): void => {
      if (!this.upnextOpen) return;
      const target = event.target as Node | null;
      if (target && this.upnextRoot.contains(target)) return;
      this.closeUpNext();
    };
    document.addEventListener('pointerdown', onUpNextOutside);
    this.disposers.add(() => document.removeEventListener('pointerdown', onUpNextOutside));
  }

  private buildQuickSettings(): void {
    this.quickModeBtn = h('button', { class: 'quick-mode', title: '播放模式' }, icon('repeat', 15), h('span', { text: '列表循环' }));
    this.quickModeBtn.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      event.stopPropagation();
      const mode = cycleMode();
      this.paintQuickMode(mode);
    });

    // 底部五个选项只在快捷设置这个小窗口内切换内容，不再从侧边打开整页
    // 内置页签权重占 10–90；ctx.ui.quickTab 注册的页签按自己的 order 插入（缺省 100，排在最后）。
    const tab = (key: string, label: string, weight: number): HTMLButtonElement => {
      const button = h('button', { class: 'quick-tab', type: 'button', text: label });
      button.dataset.guide = `quick-tab-${key}`;
      button.dataset.tabWeight = String(weight);
      this.quickTabBtns[key] = button;
      button.addEventListener('click', () => {
        this.setQuickTab(key);
      });
      return button;
    };
    const tabs = h(
      'div',
      { class: 'quick-tabs' },
      tab('cover', '页面', 10),
      tab('lyrics', '歌词', 20),
      tab('visualizer', '可视化', 30),
      tab('bgLyrics', '词幕', 40),
      tab('play', '播放', 50),
      tab('sound', '音效', 60),
      tab('preview', '试听', 70),
      tab('transition', '过渡', 80),
      tab('download', '下载', 90),
    );
    this.quickTabsBar = tabs;
    // 分页栏的白色胶囊（.quick-thumb）与宽度跟随由 switchControl.ts 统一注入、观察、补位。

    this.quickBodyInner = h('div', { class: 'quick-body-inner' });
    this.quickBody = h('div', { class: 'quick-body', 'data-guide': 'quick-body' }, this.quickBodyInner);
    // 顶部常驻「正在播放」：封面页放大成整张封面，其它页缩成一行小卡；
    // 位置固定在最上方（设置内容之上），切 tab 时只做等比缩放，不再整块消失。
    this.quickNow = this.buildQuickNow();
    this.quickNow.dataset.guide = 'quick-now';
    tabs.dataset.guide = 'quick-tabs';
    // 插件注册/撤销便捷设置页签时，同步底部页签条；面板开着就原地重建内容。
    this.syncPluginQuickTabs();
    this.disposers.add(onPluginQuickSettingsChanged(() => {
      this.syncPluginQuickTabs();
      if (this.quickPanelOpen) this.renderQuickBody();
    }));
    const onPluginQuickRefresh = (): void => {
      if (this.quickPanelOpen) this.renderQuickBody();
    };
    window.addEventListener('zilux:plugin-quick-refresh', onPluginQuickRefresh);
    this.disposers.add(() => window.removeEventListener('zilux:plugin-quick-refresh', onPluginQuickRefresh));
    const settingsLink = h(
      'button',
      {
        class: 'icon-btn quick-settings-link',
        type: 'button',
        title: '在设置中打开当前页的完整选项',
        'aria-label': '在设置中打开当前页的完整选项',
        'data-guide': 'quick-settings-link',
      },
      icon('settings', 14),
    );
    settingsLink.addEventListener('click', () => this.openQuickSettings());
    const closeLink = h(
      'button',
      {
        class: 'icon-btn quick-close',
        type: 'button',
        title: '关闭快捷设置',
        'aria-label': '关闭快捷设置',
      },
      icon('close', 14),
    );
    closeLink.addEventListener('click', () => this.closeQuick());
    const panel = h(
      'div',
      { class: 'quick-panel', 'data-guide': 'quick-panel' },
      h(
        'div',
        { class: 'quick-head' },
        h('span', { text: '快捷设置' }),
        h('div', { class: 'quick-head-actions' }, settingsLink, closeLink),
      ),
      this.quickNow,
      this.quickBody,
      tabs,
    );
    const trigger = h('button', { class: 'pb-quick', title: '快捷设置', 'aria-label': '快捷设置', 'data-guide': 'quick-trigger' }, icon('equalizer', 17));
    trigger.addEventListener('click', () => {
      if (this.quickPanelOpen) this.closeQuick();
      else this.openQuick();
    });
    const onQuickEscape = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || !this.quickPanelOpen) return;
      // 上层还有设置/效果面板或搜索时，Esc 先交给它们处理；
      // 只有快捷设置是当前最上层浮层时才收起，避免一次 Esc 连关两层。
      if (document.querySelector('.sheet, #animation-settings')) return;
      if (this.searchPop?.classList.contains('is-open')) return;
      event.preventDefault();
      this.closeQuick();
    };
    document.addEventListener('keydown', onQuickEscape, true);
    this.disposers.add(() => document.removeEventListener('keydown', onQuickEscape, true));

    this.quickRoot = h('div', { class: 'quick' }, panel, trigger);
    this.quickPanelEl = panel;
    this.playerbarWrap.append(this.quickRoot);
    // 下载列表/投送设备等异步内容会在面板打开后撑高内容区，这里观察一下，
    // 有变化就用高度动画平滑接住，避免内容加载完的瞬间面板跳一截。
    if (typeof ResizeObserver !== 'undefined') {
      this.quickResizeObserver = new ResizeObserver(() => {
        // 内容区宽度会随面板宽度过渡变化：分段滑块要跟着重排，否则会停在旧位置。
        this.repaintQuickSegThumbs();
        this.scheduleQuickBodySync();
      });
      this.quickResizeObserver.observe(this.quickBodyInner);
    }
    this.paintQuickMode(playerState().mode);

    const onQuickOutside = (event: PointerEvent): void => {
      if (!this.quickPanelOpen) return;
      const target = event.target as Node | null;
      if (target && this.quickRoot.contains(target)) return;
      this.closeQuick();
    };
    document.addEventListener('pointerdown', onQuickOutside);
    this.disposers.add(() => document.removeEventListener('pointerdown', onQuickOutside));
  }

  /** 音质档位的显示文案（快捷面板/封面注释共用）。 */
  private qualityText(value: 'standard' | 'high' | 'lossless'): string {
    return value === 'lossless' ? '无损' : value === 'standard' ? '标准 128k' : '高 320k';
  }

  /** −/+ 双按键调节器：代替拖动滑条；返回 setValue 供复位用。 */
  private quickStepper(options: {
    value: number;
    min: number;
    max: number;
    step: number;
    /** 拖动时的步长（默认同 step）：按钮粗调、拖动细调。 */
    dragStep?: number;
    format: (value: number) => string;
    onInput: (value: number) => void;
  }): { root: HTMLElement; setValue: (value: number) => void } {
    let current = options.value;
    const label = h('span', { class: 'quick-stepper-value', text: options.format(current) });
    const apply = (next: number): void => {
      const clamped = Math.max(options.min, Math.min(options.max, next));
      if (clamped === current) return;
      current = clamped;
      label.textContent = options.format(current);
      options.onInput(current);
    };
    const button = (text: string, delta: number, title: string): HTMLButtonElement => {
      const node = h('button', { class: 'quick-stepper-btn', title, 'aria-label': title, text });
      node.addEventListener('pointerdown', (event) => {
        event.preventDefault();
        event.stopPropagation();
      });
      node.addEventListener('click', () => apply(current + delta));
      return node;
    };
    const root = h(
      'div',
      { class: 'quick-stepper' },
      button('−', -options.step, '减小'),
      label,
      button('＋', options.step, '增大'),
    );    // 数值框本身也能左右拖动调整（不用点 +/- 按钮）
    let dragging = false;
    let dragPointer = -1;
    let dragStartX = 0;
    let dragStartValue = 0;
    const span = Math.max(1, options.max - options.min);
    const dragStep = options.dragStep ?? options.step;
    const quantize = (value: number): number => {
      const stepped = Math.round((value - options.min) / dragStep) * dragStep + options.min;
      return Math.max(options.min, Math.min(options.max, stepped));
    };
    root.addEventListener('pointerdown', (event) => {
      if ((event.target as HTMLElement).closest('.quick-stepper-btn')) return;
      event.preventDefault();
      event.stopPropagation();
      dragging = true;
      dragPointer = event.pointerId;
      dragStartX = event.clientX;
      dragStartValue = current;
      root.classList.add('is-dragging');
      try {
        root.setPointerCapture(event.pointerId);
      } catch {
        /* 忽略 */
      }
    });
    root.addEventListener('pointermove', (event) => {
      if (!dragging || event.pointerId !== dragPointer) return;
      event.preventDefault();
      const dx = event.clientX - dragStartX;
      apply(quantize(dragStartValue + (dx / 180) * span));
    });
    const endDrag = (event: PointerEvent): void => {
      if (!dragging || event.pointerId !== dragPointer) return;
      dragging = false;
      dragPointer = -1;
      root.classList.remove('is-dragging');
      try {
        root.releasePointerCapture(event.pointerId);
      } catch {
        /* 忽略 */
      }
    };
    root.addEventListener('pointerup', endDrag);
    root.addEventListener('pointercancel', endDrag);

    return {
      root,
      setValue: (value: number) => {
        current = Math.max(options.min, Math.min(options.max, value));
        label.textContent = options.format(current);
      },
    };
  }

  /** 快捷设置顶部常驻的「正在播放」：封面 + 歌名，始终在设置内容上方。 */
  private buildQuickNow(): HTMLDivElement {
    const cover = h('img', { class: 'quick-cover', alt: '' }) as HTMLImageElement;
    // 没有歌曲时不能把空 src 的 <img> 留在界面上，否则会露出浏览器的破图图标。
    cover.hidden = true;
    const title = h('div', { class: 'quick-track-title', text: '未在播放' }) as HTMLDivElement;
    const artist = h('div', { class: 'quick-track-artist artist-line', text: '' }) as HTMLDivElement;
    const note = h('div', { class: 'quick-track-note', text: '' }) as HTMLDivElement;
    const like = h('button', { class: 'quick-like', title: '收藏', 'aria-label': '收藏' }, icon('heart', 16)) as HTMLButtonElement;
    like.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      event.stopPropagation();
    });
    like.addEventListener('click', () => {
      const current = playerState().track;
      void toggleLiked().then((result) => {
        if (result === 'error') {
          toast(current?.source === 'local' ? '本地歌曲不支持收藏' : '收藏失败：请检查登录状态或平台限制', 'error');
          return;
        }
        toast(result === 'liked' ? '已加入「我喜欢的音乐」' : '已取消收藏');
        this.afterLikedChange(result === 'liked');
        this.paintQuickLike(result === 'liked');
      });
    });
    this.quickLikeBtn = like;
    this.quickNowCover = cover;
    this.quickNowTitle = title;
    this.quickNowArtist = artist;
    this.quickNowNote = note;
    return h(
      'div',
      { class: 'quick-now is-big' },
      cover,
      h('div', { class: 'quick-now-meta' }, h('div', { class: 'quick-track' }, title, artist, note), like),
    ) as HTMLDivElement;
  }

  /** 刷新顶部「正在播放」：封面/歌名/歌手/音质说明/收藏态（切歌、切 tab、打开面板时调用）。 */
  private paintQuickNow(force = false): void {
    const track = playerState().track;
    const key = track ? `${track.source}:${track.id}` : '';
    const title = track?.title ?? '未在播放';
    const note = this.qualityNoteOf();
    if (this.quickNowTitle && this.quickNowTitle.textContent !== title) this.quickNowTitle.textContent = title;
    if (this.quickNowArtist) paintArtistLine(this.quickNowArtist, track, { placeholder: '' });
    if (this.quickNowNote && this.quickNowNote.textContent !== note) this.quickNowNote.textContent = note;
    const cover = this.quickNowCover;
    if (cover && (force || cover.dataset.trackKey !== key)) {
      cover.dataset.trackKey = key;
      cover.hidden = !track;
      cover.src = track ? onlineArtwork(track, 300) : '';
      if (track && !track.cover) {
        void lookupCover(track).then((found) => {
          if (!found) return;
          track.cover = found;
          if (this.quickNowCover && playerState().track === track) {
            this.quickNowCover.src = onlineArtwork(track, 300);
          }
        });
      }
    }
    this.paintQuickLike(playerState().liked);
  }

  /** 快捷设置每个页签的一句话说明：先讲这一页解决什么问题，再讲关键控件。 */
  private quickPageNote(): string {
    if (this.quickTab.startsWith('plugin:')) return pluginQuickTabNote(this.quickTab);
    const slotTab = pluginQuickTabSlot(this.quickTab);
    if (slotTab) return slotTab.spec.hint || `${slotTab.pluginName} · ${slotTab.spec.label}`;
    switch (this.quickTab) {
      case 'cover':
        return '页面背景：关闭 / 随歌曲封面 / 自定义图片 / 动态壁纸，四选一；壁纸会盖住前三种底图。';
      case 'lyrics':
        return '歌词总控：播放效果、颜色、样式、字体、译文都在这里；每个画布效果都有自己的「效果设置」面板。';
      case 'visualizer':
        return '音频可视化：固定贴在软件最底部、从左到右铺满；频谱、波形、粒子都只占底部一条带子，播放条会盖在它上面。';
      case 'bgLyrics':
        return '背景歌词：纯壁纸、封面在左或动态壁纸；封面在左只对默认效果生效，画布效果开启时会自动收起。';
      case 'play':
        return '播放行为：播放模式、音量、输出设备、淡入淡出与睡眠定时；改完立即作用于当前播放。';
      case 'sound':
        return '听感处理：均衡器、响度、低音与空间感；这里的增益会叠加到自动混音的过渡补偿上。';
      case 'preview':
        return '试听：控制列表悬停/点击试听的长度、淡入淡出与主播放的让位方式。';
      case 'transition':
        return '自动过渡：混音开关、时长、风格、BPM 对齐与和声兼容；关闭后只做普通淡入淡出。';
      case 'download':
        return '下载队列：查看进度、暂停/重试、打开目录；与设置里的下载分类共用同一份队列。';
      default:
        return '快捷设置：只放当前最常用的开关，完整说明在设置 → 操作说明。';
    }
  }

  /** 面板内容按底部选项切换：封面放大预览 / 当前歌词 / 音量与模式 / 投送 / 下载。 */
  private renderQuickBody(): void {
    if (!this.quickBody) return;
    // 快捷面板每次整块重建，旧节点上的回读闭包一并丢弃，避免数组随切页无限增长。
    this.quickSwitchRefreshers = [];
    this.quickScope.dispose();
    const current = playerState().track;
    this.quickRenderKey = `${this.quickTab}:${current ? `${current.source}:${current.id}` : ''}`;
    // 「下载」页需要把快捷面板加宽（见 download-queue-embed.css）。
    this.quickRoot.classList.toggle('is-download', this.quickTab === 'download');
    if (this.quickTab !== 'download') this.downloadQuickView?.deactivate();
    // 离开投送页就停掉设备扫描；面板 DOM 保留，切回来再 activate。
    this.deactivatePluginQuickTab();
    const body = this.quickBodyInner ?? this.quickBody;
    body.textContent = '';
    body.append(h('div', { class: 'quick-page-note', text: this.quickPageNote() }));
    if (this.quickTab.startsWith('plugin:')) {
      // 插件独立页签（ctx.quick.page / ctx.settings.page({ quick: true }) 注册）：沿用统一卡片样式。
      renderPluginQuickTabPage(body, this.quickScope, this.quickTab);
      return;
    }
    if (this.quickTab === 'download') {
      // 第 5 页：复用下载队列的可嵌入视图（同一份状态与轮询，不另起一套逻辑）。
      const view = this.quickDownloadView();
      body.append(view.element);
      view.activate();
      return this.finishQuickTab(body);
    }
    const slotTab = pluginQuickTabSlot(this.quickTab);
    if (slotTab) {
      const handle = this.ensurePluginQuickTabHandle(slotTab);
      body.append(handle.element);
      this.pluginQuickTabActiveKey = slotTab.key;
      try { handle.activate?.(); } catch (error) { console.warn('[plugin-slots] 快捷页签 activate 失败', error); }
      return this.finishQuickTab(body);
    }
    if (this.quickTab === 'cover') {
      // 封面与歌名已经常驻在面板顶部（.quick-now），这里只放「页面背景」设置。
      this.paintQuickNow();
      let bgSeg!: SegmentedControl<number>;
      const bgHint = h('div', { class: 'quick-cell-hint', text: '' });
      const paintBg = (): void => {
        // 四段：关闭 / 随歌曲封面 / 自定义图片 / 动态壁纸。
        // 前三段是页面自己的底图（appBgMode），第四段是宿主壁纸层（pageNormal），
        // 两者互斥——壁纸层一旦铺上，页面底图必须让位，否则会把壁纸盖住。
        const motion = hasPluginContribution('feature.wallpaper') && pageWallpaperSwitch('normal');
        const index = motion ? 3 : this.appBgMode === 'image' ? 2 : this.appBgMode === 'cover' ? 1 : 0;
        bgSeg.setValue(index, { silent: true, animate: true });
        bgHint.textContent = motion
          ? '动态壁纸铺满常规页面；与「随歌曲封面 / 自定义图片」互斥。'
          : this.appBgMode === 'image'
            ? '已选择自定义图片；再点一次「自定义」可以更换。'
            : this.appBgImage
              ? '已保存自定义图片，点「自定义」即可切到它。'
              : '自定义图片会压缩到 1600px 内保存到本机。';
      };
      /**
       * 选页面底图前先把壁纸层彻底让开：常规页开关、沉浸（歌词页）开关、以及软件内背景层。
       * 只关 pageNormal 是不够的——「动态壁纸」那一下会顺手把软件内背景层打开，
       * 之后选封面/自定义时壁纸仍然盖在最上面，看起来就是「切不回纯背景」。
       * 这几个选项本来就是互斥的（面板提示也这么写），所以这里直接关掉软件内背景层。
       */
      const dropMotion = async (): Promise<void> => {
        if (!hasPluginContribution('feature.wallpaper')) return;
        if (pageWallpaperSwitch('normal')) await setPageWallpaper('normal', false);
        if (pageImmersiveEnabled()) await setPageWallpaper('immersive', false);
        const current = await fetchOptions().catch(() => null);
        if (current?.options.inAppEnabled) await patchOptions({ inAppEnabled: false }).catch(() => null);
      };
      /**
       * 一次点击后的完整流程（统一由 createSegmented 的 onPick 派发）：
       * 0 关闭 / 1 随歌曲封面 / 2 自定义图片（含选图）/ 3 动态壁纸。
       */
      const pickBg = (index: number): void => {
        void (async () => {
          if (index === 2) {
            await dropMotion();
            // 没图或已经在用自定义图：打开文件选择器（选完自动切到自定义图片并重新上色）；
            // 已有图但当前没在用：直接切过去，不再弹选择器。
            if (!this.appBgImage || this.appBgMode === 'image') {
              await this.pickBackgroundImage();
              paintBg();
              return;
            }
            this.setBackgroundMode('image');
            paintBg();
            return;
          }
          if (index === 3) {
            // 壁纸接管页面背景：关掉封面/自定义底图，打开常规页面的壁纸开关。
            this.setAppBg(false);
            const current = await fetchOptions().catch(() => null);
            // 如果软件还没启用动态壁纸（总开关关着 / 软件内背景层关着），这一下顺手打开：
            // 用户点「动态壁纸」的意思是「我现在就要看壁纸」，不该再让他去壁纸页里找开关。
            const patch: Record<string, boolean> = {};
            if (current && !current.options.enabled) patch.enabled = true;
            if (current && !current.options.inAppEnabled) patch.inAppEnabled = true;
            if (!pageWallpaperSwitch('normal')) patch.pageNormal = true;
            // 歌词页（沉浸播放页）也铺：重合/纯字这些画布是透明的，壁纸就从纸缝里透出来；
            // 不打开的话切到歌词页会退回纯色背景，看起来像「选了没生效」。
            if (!pageImmersiveEnabled()) patch.pageImmersive = true;
            if (Object.keys(patch).length) await patchOptions(patch).catch(() => null);
            paintBg();
            return;
          }
          await dropMotion();
          this.setAppBg(index === 1);
          paintBg();
        })();
      };
      // 选中态等异步流程落定后由 paintBg 按实际状态写回（selectOnClick:false），不提前跳动。
      bgSeg = createSegmented<number>({
        className: 'quick-seg-slider quick-bg-seg',
        ariaLabel: '页面背景',
        selectOnClick: false,
        items: [
          { value: 0, label: '关闭' },
          { value: 1, label: '随歌曲封面' },
          { value: 2, label: '自定义' },
          // 动态壁纸是功能插件：没装 / 停用时这一段整体不出现，其余三种页面底图照常可用。
          ...(hasPluginContribution('feature.wallpaper') ? [{ value: 3, label: '动态壁纸' }] : []),
        ],
        onPick: pickBg,
      });
      body.append(
        h(
          'div',
          { class: 'quick-cell is-wide' },
          h('div', { class: 'quick-cell-title', text: '页面背景' }),
          bgSeg.root,
          bgHint,
        ),
      );
      window.requestAnimationFrame(paintBg);
      return this.finishQuickTab(body);
    }
    if (this.quickTab === 'bgLyrics') {
      const cell = (title: string, wide: boolean, ...children: HTMLElement[]): HTMLElement =>
        h(
          'div',
          { class: `quick-cell${wide ? ' is-wide' : ''}` },
          h('div', { class: 'quick-cell-title', text: title }),
          ...children,
        );
      // 「背景歌词样式」：播放效果=关闭 时歌词页的底图来源
      //（纯壁纸 / 封面在左半边渐隐 / 动态壁纸——第三段直接切设置里的「沉浸播放页显示壁纸」）。
      const bgCoverOptions: { id: BgLyricsCoverStyle | 'motion'; label: string }[] = [
        { id: 'wallpaper', label: '纯壁纸' },
        { id: 'cover', label: '封面在左' },
        { id: 'motion', label: '动态壁纸' },
      ];
      let bgCoverControl!: SegmentedControl<BgLyricsCoverStyle | 'motion'>;
      const pickBgCover = (picked: BgLyricsCoverStyle | 'motion'): void => {
        void (async () => {
          if (picked === 'motion') {
            // 动态壁纸接管歌词页背景：打开沉浸页开关，壁纸层会立刻搬进歌词页。
            // 顺带把总开关/软件内背景层补上，否则开关打开了也没有东西可铺。
            const current = await fetchOptions().catch(() => null);
            const patch: Record<string, boolean> = {};
            if (current && !current.options.enabled) patch.enabled = true;
            if (current && !current.options.inAppEnabled) patch.inAppEnabled = true;
            if (!pageImmersiveEnabled()) patch.pageImmersive = true;
            if (Object.keys(patch).length) await patchOptions(patch).catch(() => null);
          } else {
            // 先等开关落库再画：否则 paint 读到的还是旧的 pageImmersive，段位会停在「动态壁纸」。
            if (pageImmersiveEnabled()) await setPageWallpaper('immersive', false);
            // 「动态壁纸」那一下会顺手补开壁纸总开关与软件内背景层（点它的意思就是
            // 「我现在要看壁纸」，见上面的 motion 分支）。选回「纯壁纸 / 封面在左」时必须
            // 把这两项一起还回去：只要壁纸层还在铺，桌面背景歌词窗（它强制显示壁纸层，
            // 否则整块窗是黑的）与歌词页就会继续是动态壁纸画面 —— 表现正是「切回纯壁纸了
            // 还是动态壁纸画面」，而用户在壁纸设置里根本没开桌面层。
            // 只在「没有任何页面在用壁纸」时收，避免把常规页/房间页的壁纸一起关掉。
            const current = await fetchOptions().catch(() => null);
            const live = current?.options;
            if (live) {
              const unusedEverywhere = !live.pageNormal && !live.pageImmersive
                && !live.pageRoom && !live.pageLogin;
              if (unusedEverywhere && (live.enabled || live.inAppEnabled)) {
                await patchOptions({ enabled: false, inAppEnabled: false }).catch(() => null);
              }
            }
            setBgLyricsCoverStyle(picked);
          }
          paintBgCover();
        })();
      };
      bgCoverControl = createSegmented<BgLyricsCoverStyle | 'motion'>({
        guardPointer: true,
        selectOnClick: false,
        items: bgCoverOptions.map((option) => ({ value: option.id, label: option.label })),
        onPick: pickBgCover,
      });
      // 封面模糊/封面之后只对「默认效果 + 封面在左」生效：其余情况下收起来，免得多出两格调了没反应的按钮。
      let refreshCoverCells: () => void = () => undefined;
      const paintBgCover = (): void => {
        // 动态壁纸开着时第三段常亮；关掉后回到「纯壁纸 / 封面在左」的实际值。
        const motion = pageImmersiveEnabled();
        // 播放效果（纯字/房间/唱片/拼合）开着时，歌词由画布绘制，「封面在左」按设计不生效
        //（effectiveBgLyricsCoverStyle 会回落纯壁纸）。以前这里照样允许点，点完画面不变，
        // 看起来就是「按钮切了但没反应」——现在直接置灰并说明原因。
        const coverLocked = lumiereEffectOn();
        const index = motion
          ? bgCoverOptions.length - 1
          : Math.max(0, bgCoverOptions.findIndex((item) => item.id === bgLyricsCoverStyle()));
        bgCoverControl.buttons.forEach(({ button: btn }, i) => {
          const locked = coverLocked && bgCoverOptions[i]?.id === 'cover';
          btn.classList.toggle('is-disabled', locked);
          btn.disabled = locked;
          btn.title = locked ? '播放效果开启时「封面在左」不生效，先把播放效果切回「默认」' : '';
        });
        bgCoverControl.setValue(bgCoverControl.buttons[lockedIndex(index)]?.value ?? bgCoverOptions[index]!.id, { silent: true, animate: true });
        if (bgCoverHint) {
          bgCoverHint.textContent = coverLocked
            ? '播放效果开启时歌词由画布绘制，「封面在左」不生效；切回「默认」后这个选择会恢复。'
            : motion
              ? '动态壁纸接管歌词页背景；再点「纯壁纸 / 封面在左」会关掉它。'
              : '';
        }
        refreshCoverCells();
      };
      /** 锁定态下滑块停在实际生效的段位上（点了也不该跳到被禁用的那一段）。 */
      const lockedIndex = (index: number): number =>
        lumiereEffectOn() && bgCoverOptions[index]?.id === 'cover' ? 0 : index;
      const bgCoverHint = h('div', { class: 'quick-cell-hint', text: '' });
      paintBgCover();
      window.requestAnimationFrame(() => paintBgCover());
      // 封面右侧模糊强度 / 背景是否一起模糊（播放效果=关闭 + 封面在左时生效）。
      const makeChoiceSeg = <T extends string>(
        options: { id: T; label: string }[],
        current: () => T,
        pick: (id: T) => void,
      ): HTMLElement => {
        // 统一分段：点击后先按回读值对齐（与旧行为一致），动画/滑块/键盘/ARIA 由共享内核负责。
        const control = createSegmented<T>({
          guardPointer: true,
          value: current(),
          items: options.map((option) => ({ value: option.id, label: option.label })),
          onChange: (id) => {
            pick(id);
            control.setValue(current(), { silent: true, animate: true });
          },
        });
        window.requestAnimationFrame(() => control.refresh(false));
        return control.root;
      };
      const bgBlurControl = makeChoiceSeg<BgLyricsBlurLevel>(
        [
          { id: 'off', label: '不模糊' },
          { id: 'soft', label: '轻' },
          { id: 'medium', label: '中' },
          { id: 'strong', label: '重' },
        ],
        bgLyricsBlurLevel,
        setBgLyricsBlurLevel,
      );
      const bgFillControl = makeChoiceSeg<BgLyricsFillMode>(
        [
          { id: 'edge', label: '渐隐到壁纸' },
          { id: 'fill', label: '模糊铺满' },
        ],
        bgLyricsFillMode,
        setBgLyricsFillMode,
      );
      // 桌面壁纸的「壁纸模糊」做不了：背景窗贴在图标层下面，窗口后面是系统/别的壁纸软件
      // 画的动态壁纸，复制图片再模糊会把动画冻住。这里退一步做压暗，动画照旧，细节被压掉。
      const bgWallDimControl = makeChoiceSeg<BgLyricsBlurLevel>(
        [
          { id: 'off', label: '不压暗' },
          { id: 'soft', label: '轻' },
          { id: 'medium', label: '中' },
          { id: 'strong', label: '重' },
        ],
        bgLyricsWallDim,
        setBgLyricsWallDim,
      );
      const quickScreenPicker = createScreenPicker(this.quickScope);
      const backgroundLyricsSwitch = this.pillSwitch(
        getSettings().general.backgroundLyrics,
        (next) => {
          patchSettings({ general: { backgroundLyrics: next, ...(next ? { desktopLyrics: false } : {}) } });
          toast(next ? '桌面背景歌词已开启：歌词效果显示在桌面壁纸层' : '桌面背景歌词已关闭：软件内歌词恢复显示');
          quickScreenPicker.setVisible(next);
          refreshCoverCells();
        },
      );
      quickScreenPicker.setVisible(getSettings().general.backgroundLyrics);
      const bgStyleCell = cell(
        '背景歌词样式',
        true,
        bgCoverControl.root,
        bgCoverHint,
      );
      const bgWallDimCell = cell(
        '壁纸压暗',
        true,
        bgWallDimControl,
        h('div', { class: 'quick-hint', text: '只压暗歌词背后的桌面壁纸；不复制、不截图，动态壁纸照常播放' }),
      );
      const bgBlurCell = cell('封面模糊', true, bgBlurControl);
      const bgFillCell = cell(
        '封面之后',
        true,
        bgFillControl,
        h('div', { class: 'quick-hint', text: '模糊铺满：右侧不再露出壁纸，整屏都是封面的模糊延伸' }),
      );
      // 生效条件：播放效果为「默认」且背景歌词样式是「封面在左」；纯壁纸/动态壁纸下没有封面可模糊。
      refreshCoverCells = (): void => {
        const inner = this.quickBodyInner;
        const before = this.quickPanelOpen && inner ? inner.offsetHeight : 0;
        const motion = pageImmersiveEnabled();
        const style = bgLyricsCoverStyle();
        const showWall = !motion && style === 'wallpaper' && getSettings().general.backgroundLyrics;
        const show = !lumiereEffectOn() && !motion && style === 'cover';
        for (const [el, visible] of [[bgWallDimCell, showWall], [bgBlurCell, show], [bgFillCell, show]] as const) {
          el.classList.toggle('is-hidden', !visible);
          if (visible) {
            el.classList.remove('is-reveal');
            void el.offsetWidth;
            el.classList.add('is-reveal');
          }
        }
        if (before && inner) this.animateQuickBodyHeight(before, inner.offsetHeight);
      };
      refreshCoverCells();
      // 亮度独立于「桌面背景歌词」开关：软件内歌词页的关闭效果也直接用它。
      const brightnessValue = h('span', {
        class: 'quick-value',
        text: `${Math.round(bgLyricsBrightness())}%`,
      });
      const brightnessInput = h('input', {
        class: 'slider quick-slider',
        type: 'range',
        min: String(BG_BRIGHTNESS_MIN),
        max: String(BG_BRIGHTNESS_MAX),
        step: '1',
        value: String(Math.round(bgLyricsBrightness())),
      });
      brightnessInput.addEventListener('input', () => {
        const next = Number(brightnessInput.value);
        brightnessValue.textContent = `${next}%`;
        setBgLyricsBrightness(next);
      });
      const brightnessCell = cell(
        '歌词背景亮度',
        true,
        h('div', { class: 'quick-slider-row' }, brightnessInput, brightnessValue),
        h('div', { class: 'quick-hint', text: '播放效果为「默认」时生效；只调节背景图案，不影响歌词文字' }),
      );
      // 这三项不再按「播放效果」置灰：用户随时可以调，切到「默认」时立刻生效，
      // 在纯字/房间/唱片/拼合下先存着，回到默认就按这份值走。
      body.append(
        h(
          'div',
          { class: 'quick-grid' },
          cell(
            '桌面背景歌词',
            true,
            backgroundLyricsSwitch.root,
            h('div', { class: 'quick-hint', text: '开启后歌词效果显示在桌面壁纸层，软件内歌词页暂时关闭' }),
          ),
          cell(
            '显示在哪几块屏',
            true,
            quickScreenPicker.el,
            h('div', { class: 'quick-hint', text: '可多选；不勾选时只用主屏，拔掉的屏会自动跳过' }),
          ),
          bgStyleCell,
          bgWallDimCell,
          bgBlurCell,
          bgFillCell,
          brightnessCell,
        ),
      );
      return this.finishQuickTab(body);
    }
    if (this.quickTab === 'visualizer') {
      // 可视化独立成页：导演台（实时预览 + 场景 + 色彩情绪 + 声场调校）。
      // 具体 DOM 由声景模块负责；app.ts 只交出本次重建的 body 容器。
      this.quickScope.add(mountVisualizerPanel(body));
      return this.finishQuickTab(body);
    }
    if (this.quickTab === 'lyrics') {
      const track = playerState().track;
      const trackKey = track ? `${track.source}:${track.id}` : '';
      primeLyrics(track);
      const sourceValue = h('button', {
        class: 'quick-value quick-source-btn',
        type: 'button',
        text: currentLyricSource() || '读取中…',
        title: '点击选择歌词来源',
      });
      sourceValue.dataset.role = 'lyric-source';
      // 面板里的歌词状态会异步刷新（「读取中…」→ 实际来源），整块 body 可能在这期间重建，
      // 重建后原来那个按钮在 pointerup 前就被摘掉，click 不会派发，于是第一次点击像没反应。
      // 和其它播放条按钮一样，用 pointerdown 直接打开。
      sourceValue.addEventListener('pointerdown', (event) => {
        event.preventDefault();
        event.stopPropagation();
        openLyricPicker(playerState().track);
      });
      const matchValue = h('span', { class: 'quick-value', text: lyricMatchText() });
      matchValue.dataset.role = 'lyric-match';
      const offsetStepper = this.quickStepper({
        value: lyricOffsetOf(trackKey),
        min: -6000,
        max: 6000,
        step: 100,
        format: (value) => this.formatOffset(value),
        onInput: (value) => {
          setLyricOffset(value, trackKey);
          updateCurrentLyricLine();
        },
      });
      const thresholdStepper = this.quickStepper({
        value: Math.round(lyricMatchMinScore() * 100),
        min: 30,
        max: 95,
        step: 5,
        format: (value) => `${value}%`,
        onInput: (value) => {
          setLyricMatchMinScore(value / 100);
          window.setTimeout(() => {
            const node = this.quickBody.querySelector<HTMLElement>('[data-role="lyric-match"]');
            if (node) node.textContent = lyricMatchText();
          }, 450);
        },
      });
      const reset = h('button', { class: 'quick-reset', text: '复位' });
      reset.addEventListener('pointerdown', (event) => {
        event.preventDefault();
        event.stopPropagation();
      });
      reset.addEventListener('click', () => {
        setLyricOffset(0, trackKey);
        offsetStepper.setValue(0);
        updateCurrentLyricLine();
      });
      let alignExtraRows: HTMLElement | null = null;
      const autoAlignSwitch = this.pillSwitch(lyricAlignEnabled(), (next) => {
        setLyricAlignEnabled(next);
        applyLyricAlignToggle(playerState().track, next);
        alignExtraRows?.classList.toggle('is-hidden', !next);
      });
      autoAlignSwitch.root.classList.add('quick-switch');
      // 模型使用方式：无逐字时兜底 / 仅用模型。只在自动逐词开关打开时显示。
      const alignModeItems: Array<{ id: ReturnType<typeof lyricAlignMode>; label: string; title: string }> = [
        {
          id: 'fallback',
          label: '无逐字时兜底',
          title: '平台自带或跨平台匹配找到逐字歌词时优先使用它们，没有逐字歌词时才用本机模型拆词',
        },
        {
          id: 'only',
          label: '仅用模型',
          title: '忽略平台自带的逐字歌词与跨平台逐字匹配，始终由本机模型拆词',
        },
      ];
      let alignModeControl!: SegmentedControl<ReturnType<typeof lyricAlignMode>>;
      alignModeControl = createSegmented({
        guardPointer: true,
        value: lyricAlignMode(),
        items: alignModeItems.map((mode) => ({ value: mode.id, label: mode.label, title: mode.title })),
        onChange: (mode) => {
          applyLyricAlignMode(playerState().track, mode);
          alignModeControl.setValue(lyricAlignMode(), { silent: true, animate: true });
        },
      });
      // 置信度过滤：开启时只采用达到可信阈值的行；关闭时不设阈值，对齐到的所有行都写入（宿主 ignoreTrust）。
      const trustSwitch = this.pillSwitch(lyricAlignTrustEnabled(), (next) => {
        setLyricAlignTrustEnabled(next);
        refreshLyricAlign(playerState().track, true);
      });
      trustSwitch.root.classList.add('quick-switch');
      const bgModes: Array<{ id: 'solid' | 'cover' | 'gradient'; label: string }> = [
        { id: 'solid', label: '纯色' },
        { id: 'cover', label: '封面色' },
        { id: 'gradient', label: '自动渐变' },
      ];
      let bgControl!: SegmentedControl<ReturnType<typeof lyricsBackgroundMode>>;
      bgControl = createSegmented({
        guardPointer: true,
        value: lyricsBackgroundMode(),
        items: bgModes.map((mode) => ({ value: mode.id, label: mode.label })),
        onChange: (mode) => {
          setLyricsBackgroundMode(mode);
          // 与旧行为一致：写回后按实际生效值对齐段位，再按模式显隐颜色区。
          bgControl.setValue(lyricsBackgroundMode(), { silent: true, animate: true });
          paintSolidVisibility();
        },
      });
      // 「纯色」档下的自定义颜色：预设色块 + 取色器；其他档位置灰隐藏。
      const solidPresets = [
        { label: '暖金', color: '#c9a068' },
        { label: '雾蓝', color: '#5d6f83' },
        { label: '青瓷', color: '#4f7d70' },
        { label: '绛紫', color: '#7a6484' },
        { label: '玫瑰', color: '#b3576b' },
        { label: '月白', color: '#e8e2d6' },
      ];
      const solidSwatches = h('div', { class: 'theme-swatches quick-unsung' });
      const solidCustom = h('input', {
        class: 'theme-color-input',
        type: 'color',
        value: lyricSolidColor() || '#c9a068',
        title: '自定义纯色',
      });
      const solidCustomLabel = h(
        'label',
        { class: 'theme-swatch is-custom', title: '自定义纯色' },
        solidCustom,
        h('span', { class: 'theme-swatch-plus', text: '+' }),
      );
      const paintSolid = (): void => {
        const saved = lyricSolidColor();
        solidSwatches.querySelectorAll<HTMLButtonElement>('.theme-swatch').forEach((button) => {
          button.classList.toggle('is-on', (button.dataset.color ?? '') === saved);
        });
        solidCustom.value = saved || '#c9a068';
        solidCustomLabel.classList.toggle('is-on', saved !== '');
      };
      for (const preset of solidPresets) {
        const button = h('button', { class: 'theme-swatch', type: 'button', title: preset.label });
        button.dataset.color = preset.color;
        button.style.setProperty('--swatch', preset.color);
        button.addEventListener('click', () => {
          setLyricSolidColor(preset.color);
          paintSolid();
        });
        solidSwatches.append(button);
      }
      solidCustom.addEventListener('input', () => {
        setLyricSolidColor(solidCustom.value);
        paintSolid();
      });
      solidSwatches.append(solidCustomLabel);
      paintSolid();
      window.requestAnimationFrame(() => bgControl.refresh(false));
      // 歌词动效：和「歌词颜色」同一套白色滑块分段样式
      const growModes: Array<{ id: 'off' | 'soft' | 'bounce' | 'wild'; label: string }> = [
        { id: 'off', label: '关闭' },
        { id: 'soft', label: '柔和' },
        { id: 'bounce', label: '弹跳' },
        { id: 'wild', label: '强烈' },
      ];
      let growControl!: SegmentedControl<ReturnType<typeof lyricGrowMode>>;
      growControl = createSegmented({
        guardPointer: true,
        value: lyricGrowMode(),
        items: growModes.map((mode) => ({ value: mode.id, label: mode.label })),
        onChange: (mode) => {
          setLyricGrowMode(mode);
          growControl.setValue(lyricGrowMode(), { silent: true, animate: true });
        },
      });
      window.requestAnimationFrame(() => growControl.refresh(false));
      const cell = (title: string, wide: boolean, ...children: HTMLElement[]): HTMLElement =>
        h(
          'div',
          { class: `quick-cell${wide ? ' is-wide' : ''}` },
          h('div', { class: 'quick-cell-title', text: title }),
          ...children,
        );
      const solidCell = cell(
        '纯色颜色',
        true,
        solidSwatches,
        h('div', { class: 'quick-hint', text: '只在「纯色」档生效；不选时跟随主题色' }),
      );
      // 颜色区三格（歌词颜色 / 纯色颜色 / 未播放颜色）是否显示由当前播放效果决定，
      // 具体规则在 refreshColorCells 里；这里先留钩子，等三格都建好再赋值。
      let refreshColorCells: () => void = () => undefined;
      const paintSolidVisibility = (): void => {
        refreshColorCells();
      };
      paintSolidVisibility();

      /** 分组标题：把歌词页签里的设置分块，避免一屏堆太多参数。 */
      const section = (title: string): HTMLElement =>
        h('div', { class: 'quick-section' }, h('span', { class: 'quick-section-title', text: title }));
      // 自动逐词卡片：总开关、模型使用方式、置信度过滤共用一套两列网格（标签在左、控件在右，
      // 开关右缘与分段控件右缘对齐），开关关闭时只隐藏附属两行。
      alignExtraRows = h(
        'div',
        { class: 'quick-align-rows' },
        h(
          'div',
          { class: 'quick-align-row' },
          h('span', { class: 'quick-align-label', text: '模型使用方式' }),
          alignModeControl.root,
        ),
        h(
          'div',
          { class: 'quick-align-row' },
          h('span', { class: 'quick-align-label', text: '置信度过滤' }),
          trustSwitch.root,
        ),
      );
      alignExtraRows.classList.toggle('is-hidden', !lyricAlignEnabled());
      window.requestAnimationFrame(() => alignModeControl.refresh(false));
      const autoAlignCell = h(
        'div',
        { class: 'quick-cell is-wide quick-align-card' },
        h(
          'div',
          { class: 'quick-align-grid' },
          h('span', { class: 'quick-align-label quick-align-title', text: '自动逐词歌词' }),
          autoAlignSwitch.root,
          alignExtraRows,
          h('div', {
            class: 'quick-hint quick-align-hint',
            text: '开启后由本机离线模型为歌词补上逐词时间。「模型使用方式」：无逐字时兜底（平台/跨平台有逐字歌词就用它，没有才用模型）/ 仅用模型（忽略平台逐字，始终由模型拆词）；「置信度过滤」：开启时只写入达到可信阈值的行，其余行保留原有逐词显示，关闭则不设阈值、对齐到的所有行都写入（可能不准，建议仅测试用）。关闭总开关恢复原来的逐字歌词；自定义歌词不受影响（编辑器里用「模型逐词 / 强制逐词」）。',
          }),
        ),
      );
      // 歌词样式：经典 / 上浮 / 波浪 / 摇曳 / 打字机 / 旋入（只对「关闭」档的 DOM 歌词生效，画布效果下没有意义）。
      // 这些样式只改「播放动画」（字的进出场与律动），颜色仍归上面的「歌词颜色」管；新增样式的制作模板见 lyricStyle.ts 顶部注释。
      let styleControl!: SegmentedControl<ReturnType<typeof lyricStyle>>;
      styleControl = createSegmented({
        guardPointer: true,
        value: lyricStyle(),
        items: LYRIC_STYLES.map((item) => ({ value: item.id, label: item.label, title: item.hint })),
        onChange: (id) => {
          setLyricStyle(id);
          styleControl.setValue(lyricStyle(), { silent: true, animate: true });
        },
        className: 'quick-seg-slider quick-lyric-style-seg',
      });
      window.requestAnimationFrame(() => styleControl.refresh(false));
      // 动效（逐字生长）+ 歌词样式：只对「关闭」档的 DOM 歌词生效，画布效果（纯字/房间）下没有意义，因此仅关闭档显示。
      const growCell = cell('动效', true, growControl.root);
      const styleCell = cell('歌词样式', true, styleControl.root);
      // 歌词字体：自绘选择面板 —— 字体名按自身字面渲染，悬停实时预览到面板与歌词页，点击才落盘。
      const FONT_FALLBACK = '"Zilux2 Sans SC", "Segoe UI", "Microsoft YaHei UI", system-ui, sans-serif';
      const fontFaceCss = (family: string): string => lyricFontStackOf(family, FONT_FALLBACK);
      const fontSample = (lang: LyricFontLang | ''): string => {
        if (lang === 'ja') return 'あの日のまま、風の歌';
        if (lang === 'ko') return '가득한 밤, 너의 목소리';
        if (lang === 'en') return 'Shower you with all my attention';
        return '晚风轻轻吹过，夜色正好';
      };
      let restorePreviewVar: (() => void) | null = null;
      let closeFontPicker: () => void = () => undefined;
      /** 悬停时先把字体临时写到根节点变量上，让背后真正的歌词页跟着变；关闭/选择后还原。 */
      const previewOnPage = (family: string, lang: LyricFontLang | ''): void => {
        restorePreviewVar?.();
        restorePreviewVar = null;
        const prop = lang ? `--lyric-font-${lang}` : '--lyric-font';
        const rootStyle = document.documentElement.style;
        const previous = rootStyle.getPropertyValue(prop);
        const had = previous !== '';
        if (family) rootStyle.setProperty(prop, fontFaceCss(family));
        else rootStyle.removeProperty(prop);
        restorePreviewVar = () => {
          if (had) rootStyle.setProperty(prop, previous);
          else rootStyle.removeProperty(prop);
        };
      };

      const fontMainName = h('span', { class: 'qf-main-name' });
      const fontMainSample = h('span', { class: 'qf-main-sample', text: 'Aa 永 あ 가' });
      const fontMainButton = h(
        'button',
        { class: 'qf-main', type: 'button', 'aria-label': '选择歌词主字体' },
        h('span', { class: 'qf-main-copy' }, h('span', { class: 'qf-main-kicker', text: '主字体' }), fontMainName),
        fontMainSample,
        h('span', { class: 'qf-main-edit', text: '选择字体' }),
      ) as HTMLButtonElement;
      const fontLangButtons = LYRIC_FONT_LANGS.map(({ id, label }) => {
        const value = h('span', { class: 'qf-lang-value' });
        const button = h(
          'button',
          { class: 'qf-lang', type: 'button', 'aria-label': `选择${label}歌词字体` },
          h('span', { class: 'qf-lang-label', text: label }),
          value,
        ) as HTMLButtonElement;
        return { id, label, button, value };
      });

      const openFontPicker = (lang: LyricFontLang | '', anchor: HTMLElement): void => {
        closeFontPicker();
        // 面板收起时按钮仍在 DOM 里但没有尺寸，此时不该弹出一个无锚点的浮层。
        const anchorRect = anchor.getBoundingClientRect();
        if (anchorRect.width <= 0) return;
        const families = getSystemFonts();
        const saved = lang ? (lyricFontOverrides()[lang] ?? '') : lyricFontFamily();
        const title = lang ? `${LYRIC_FONT_LANGS.find((item) => item.id === lang)?.label ?? ''}歌词字体` : '歌词主字体';
        const search = h('input', {
          class: 'qf-search',
          type: 'search',
          placeholder: `搜索 ${families.length} 款系统字体`,
          spellcheck: 'false',
        }) as HTMLInputElement;
        const previewLine = h('div', { class: 'qf-preview-line' });
        const previewMeta = h('div', { class: 'qf-preview-meta' });
        const list = h('div', { class: 'qf-list' });
        const pop = h(
          'div',
          { class: 'qf-pop', role: 'dialog', 'aria-label': title },
          h(
            'div',
            { class: 'qf-head' },
            h('div', { class: 'qf-titles' }, h('div', { class: 'qf-title', text: title }), h('div', { class: 'qf-subtitle', text: '悬停预览 · 点击应用' })),
            (() => {
              const close = h('button', { class: 'qf-close', type: 'button', 'aria-label': '关闭' }, '×') as HTMLButtonElement;
              close.addEventListener('click', () => closeNow());
              return close;
            })(),
          ),
          h('div', { class: 'qf-preview' }, previewLine, previewMeta),
          h('div', { class: 'qf-search-wrap' }, h('span', { class: 'qf-search-icon', text: '⌕' }), search),
          list,
        );

        function closeNow(): void {
          document.removeEventListener('pointerdown', onOutside, true);
          document.removeEventListener('keydown', onKey, true);
          pop.remove();
          restorePreviewVar?.();
          restorePreviewVar = null;
          closeFontPicker = () => undefined;
        }
        const onOutside = (event: PointerEvent): void => {
          const target = event.target as Node;
          if (!pop.contains(target) && !anchor.contains(target)) closeNow();
        };
        const onKey = (event: KeyboardEvent): void => {
          if (event.key === 'Escape') closeNow();
        };

        const setPreview = (family: string): void => {
          previewLine.textContent = fontSample(lang);
          previewLine.style.fontFamily = fontFaceCss(family);
          previewMeta.textContent = family || (lang ? '跟随主字体' : '默认（跟随效果）');
          previewOnPage(family, lang);
        };

        let hoverArmed = false;
        const makeRow = (family: string, label: string, isCurrent: boolean): HTMLButtonElement => {
          const name = h('span', { class: 'qf-row-name', text: label });
          if (family) name.style.fontFamily = fontFaceCss(family);
          const row = h(
            'button',
            { class: `qf-row${isCurrent ? ' is-current' : ''}`, type: 'button' },
            name,
            h('span', { class: 'qf-row-check', text: isCurrent ? '✓' : '' }),
          ) as HTMLButtonElement;
          row.addEventListener('pointerenter', () => { if (hoverArmed) setPreview(family); });
          row.addEventListener('focus', () => setPreview(family));
          row.addEventListener('click', () => {
            restorePreviewVar?.();
            restorePreviewVar = null;
            const scope = fontScopeNow();
            if (scope === 'default') setLyricFontFamily(family, lang || undefined);
            else setModeFontFamily(scope, family, lang || '');
            toast(family ? `${title}已切换：${family}` : lang ? `${title}恢复为跟随主字体` : '歌词字体已恢复默认');
            closeNow();
          });
          return row;
        };

        const renderRows = (): void => {
          const query = search.value.trim().toLowerCase();
          const matched = query ? families.filter((family) => family.toLowerCase().includes(query)) : families;
          list.replaceChildren(makeRow('', lang ? '跟随主字体' : '默认（跟随效果）', saved === ''));
          for (const family of matched) list.append(makeRow(family, family, family === saved));
          if (!matched.length) list.append(h('div', { class: 'qf-empty', text: '没有匹配的字体' }));
          else list.append(h('div', { class: 'qf-empty', text: `共 ${matched.length} 款` }));
        };

        search.addEventListener('input', renderRows);
        renderRows();
        setPreview(saved);
        document.body.append(pop);
        // 浮层可能正好落在静止的鼠标指针下；先等一次真实移动，避免刚打开就预览到随机一行。
        pop.addEventListener('pointermove', () => { hoverArmed = true; }, { once: true });
        const rect = anchorRect;
        const width = Math.min(340, window.innerWidth - 24);
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        pop.style.width = `${width}px`;
        const height = pop.offsetHeight;
        const gap = 24;
        let left: number;
        let top: number;
        if (rect.left - width - gap >= 12) {
          // 优先贴在快捷面板左侧，竖向以触发按钮为中心，避免盖住面板本身。
          left = rect.left - width - gap;
          top = Math.min(Math.max(12, rect.top + rect.height / 2 - height / 2), Math.max(12, vh - height - 12));
        } else {
          left = Math.max(12, Math.min(rect.left + rect.width - width, vw - width - 12));
          const below = rect.bottom + gap;
          top = below + height <= vh - 12 ? below : Math.max(12, rect.top - height - gap);
        }
        pop.style.left = `${left}px`;
        pop.style.top = `${top}px`;
        closeFontPicker = closeNow;
        document.addEventListener('pointerdown', onOutside, true);
        document.addEventListener('keydown', onKey, true);
        search.focus({ preventScroll: true });
      };

      // 字体按效果分开存：改哪一份由「当前播放效果」决定，不需要在这里再选一次。
      // 播放效果是「默认」（off，DOM 歌词）时改的是公共那份；否则改的就是这个效果自己的。
      const fontScopeNow = (): string => {
        const mode = lyricsLumiereMode();
        return mode === 'off' ? 'default' : mode;
      };
      const paintFontField = (): void => {
        const scope = fontScopeNow();
        const family = scope === 'default' ? lyricFontFamily() : modeFontFamily(scope);
        fontMainName.textContent = family || '默认（跟随效果）';
        fontMainName.style.fontFamily = family ? fontFaceCss(family) : '';
        fontMainSample.style.fontFamily = fontFaceCss(family);
        fontMainButton.classList.toggle('is-custom', !!family);
        const saved = scope === 'default' ? lyricFontOverrides() : modeFont(scope).overrides;
        for (const item of fontLangButtons) {
          const value = saved[item.id] ?? '';
          item.value.textContent = value || '跟随主字体';
          item.value.style.fontFamily = value ? fontFaceCss(value) : '';
          item.button.classList.toggle('is-custom', !!value);
        }
      };
      paintFontField();
      fontMainButton.addEventListener('click', () => openFontPicker('', fontMainButton));
      for (const item of fontLangButtons) item.button.addEventListener('click', () => openFontPicker(item.id, item.button));
      const fontDispose = onLyricFont(() => paintFontField());
      this.quickScope.add(() => {
        fontDispose();
        closeFontPicker();
      });
      const fontControl = h(
        'div',
        { class: 'qf-field' },
        fontMainButton,
        h('div', { class: 'qf-langs' }, ...fontLangButtons.map((item) => item.button)),
      );
      const fontCell = cell(
        '歌词字体',
        true,
        fontControl,
        h('div', {
          class: 'quick-hint',
          text: '这一份只属于当前播放效果；换成别的效果就是改那一份的字体。播放效果为「默认」时改的是公共字体。可按语言单独覆盖，未指定时跟随主字体。',
        }),
      );
      const translationSwitch = this.pillSwitch(lyricTranslationEnabled(), (next) => {
        setLyricTranslationEnabled(next);
      });
      translationSwitch.root.classList.add('quick-switch');
      const translationCell = cell(
        '歌词翻译',
        true,
        translationSwitch.root,
        h('div', { class: 'quick-hint', text: '对所有歌词效果生效：有底部译文条的效果会一起收起译文条，歌词本体的译文也关闭；没有底部译文条的页面，这个开关就是歌词译文的开关。' }),
      );
      const lyricDomCells = [styleCell, growCell];
      const syncGrowCell = (): void => {
        const hidden = lyricsLumiereMode() !== 'off';
        if (lyricDomCells.every((el) => el.classList.contains('is-hidden') === hidden)) return;
        const inner = this.quickBodyInner;
        const before = this.quickPanelOpen && inner ? inner.offsetHeight : 0;
        for (const el of lyricDomCells) {
          el.classList.toggle('is-hidden', hidden);
          el.classList.remove('is-reveal');
          if (!hidden) {
            void el.offsetWidth;
            el.classList.add('is-reveal');
          }
        }
        if (before && inner) this.animateQuickBodyHeight(before, inner.offsetHeight);
      };
      syncGrowCell();

      // 效果设置：动作文案、提示与打开的面板都由当前播放效果自己的插件入口登记（模块自管）；
      // 内核这里只读注册表并调用 settings.open()，不再逐个效果分发。
      //   「关闭」档或没有设置入口的效果，整行收起（用高度动画平滑过渡，见 syncEffectSettingsCell）。
      const effectSettingsBtn = h('button', {
        class: 'quick-value quick-text-settings-btn',
        type: 'button',
        text: '打开调节…',
      }) as HTMLButtonElement;
      effectSettingsBtn.addEventListener('pointerdown', (event) => {
        event.preventDefault();
        event.stopPropagation();
      });
      effectSettingsBtn.addEventListener('click', () => {
        const mode = lyricsLumiereMode();
        if (mode === 'off') return;
        const info = lyricEffectInfo(mode);
        if (!info?.settings) return;
        // 面板由效果自己的插件入口提供（模块自管）；动画工作台会铺满整窗，面板自己会收起快捷面板，
        // 其余效果是居中弹层，让快捷面板留在下面，关掉弹层就回到刚才那一页。
        // 所有歌词效果设置面板统一在顶部提供「透明背景」独立开关（内核统一加，立即生效并记住）。
        void Promise.resolve()
          .then(() => info.settings!.open())
          .catch((error) => console.warn('[app] 打开效果设置失败', error))
          .finally(() => installEffectTransparencyToggle(mode));
      });
      const effectSettingsHint = h('span', { class: 'quick-cell-hint', text: '' });
      const effectSettingsCell = h(
        'div',
        { class: 'quick-cell is-wide' },
        h(
          'div',
          { class: 'quick-cell-head' },
          h('div', { class: 'quick-cell-title', text: '效果设置' }),
          effectSettingsBtn,
        ),
        effectSettingsHint,
      );
      effectSettingsCell.dataset.guide = 'quick-effect-settings';
      const paintEffectSettingsCell = (): void => {
        const meta = lyricEffectInfo(lyricsLumiereMode())?.settings;
        effectSettingsBtn.textContent = meta ? meta.action : '打开调节…';
        effectSettingsBtn.title = meta ? meta.hint : '当前播放效果没有可调项';
        effectSettingsHint.textContent = meta ? meta.hint : '';
      };
      let effectCellHideTimer = 0;
      const syncEffectSettingsCell = (): void => {
        if (effectCellHideTimer) {
          window.clearTimeout(effectCellHideTimer);
          effectCellHideTimer = 0;
          effectSettingsCell.classList.remove('is-collapsing');
        }
        const hidden = !lyricEffectInfo(lyricsLumiereMode())?.settings;
        const wasHidden = effectSettingsCell.classList.contains('is-hidden');
        paintEffectSettingsCell();
        if (wasHidden === hidden) return;
        const inner = this.quickBodyInner;
        const canAnimate = this.quickPanelOpen && !!inner && inner.offsetHeight > 0;
        if (!canAnimate) {
          effectSettingsCell.classList.toggle('is-hidden', hidden);
          return;
        }
        const before = inner.offsetHeight;
        if (hidden) {
          // 隐藏方向：先让整行淡出上浮，再把高度收掉——和展开时的动画对称
          effectSettingsCell.classList.remove('is-reveal');
          effectSettingsCell.classList.add('is-collapsing');
          effectCellHideTimer = window.setTimeout(() => {
            effectCellHideTimer = 0;
            effectSettingsCell.classList.remove('is-collapsing');
            effectSettingsCell.classList.add('is-hidden');
            this.animateQuickBodyHeight(before, inner.offsetHeight);
          }, 130);
          return;
        }
        effectSettingsCell.classList.toggle('is-hidden', false);
        effectSettingsCell.classList.remove('is-reveal');
        // 重新触发一次入场动画（显示时轻微上浮淡入）
        void effectSettingsCell.offsetWidth;
        effectSettingsCell.classList.add('is-reveal');
        this.animateQuickBodyHeight(before, inner.offsetHeight);
      };
      // 播放效果（纯字）：folia 绘光的文字特效，和上面两个控件同一套白色滑块样式
      let effectControl!: SegmentedControl<ReturnType<typeof lyricsLumiereMode>>;
      effectControl = createSegmented({
        guardPointer: true,
        value: lyricsLumiereMode(),
        items: availableLumiereModes().map((mode) => ({ value: mode.id, label: mode.label, title: mode.hint })),
        className: 'quick-seg-slider quick-effect-seg',
        rootAttrs: { 'data-guide': 'quick-effect-modes' },
        onChange: (mode) => {
          setLyricsLumiereMode(mode);
          this.syncPlayerbarAutoHide();
          paintEffectMode();
          syncGrowCell();
          syncEffectSettingsCell();
          // 字色相关的三格跟着效果走：不被这个效果读取的直接收起，免得点了没反应。
          refreshColorCells();
          // 字体那一栏跟着当前效果走：切了效果就立刻换成它自己那份字体重画。
          paintFontField();
        },
      });
      const sakuraControls: Array<{ control: SegmentedControl<number> }> = [];
      const sakuraCells = (Object.keys(sakuraOptions) as SakuraOption[]).map(key => {
        const [title, ...choices] = sakuraOptions[key];
        // 和「播放效果」那一排一样带滑动块：由统一内核负责弹簧跟随、读数与 aria-pressed。
        const control = createSegmented<number>({
          guardPointer: true,
          value: sakuraOption(key),
          items: choices.map((text, index) => ({ value: index, label: text })),
          className: 'quick-seg-slider quick-sakura',
          ariaKind: 'pressed',
          selectOnClick: false,
          onPick: (index) => {
            setSakuraOption(key, index);
            control.setValue(sakuraOption(key), { silent: true, animate: true });
          },
        });
        sakuraControls.push({ control });
        const row = cell(title, true, control.root);
        if (key === 'view') row.append(h('span', {
          class: 'quick-cell-hint', text: '拖动旋转，中键拖动平移，滚轮缩放，双击复位。',
        }));
        return row;
      });
      const paintEffectMode = (): void => {
        const current = lyricsLumiereMode();
        sakuraCells.forEach(el => el.classList.toggle('is-hidden', current !== 'sakura'));
        // 面板刚显示时行宽才是最终值，滑动块要等这一帧之后再量一次。
        if (current === 'sakura') window.requestAnimationFrame(() => sakuraControls.forEach(({ control }) => control.refresh(false)));
        effectControl.setValue(current, { silent: true, animate: true });
      };
      paintEffectMode();
      syncEffectSettingsCell();
      window.requestAnimationFrame(() => effectControl.refresh(false));
      // 「关闭」效果下未播放歌词的颜色：跟随主题 / 预设 / 自定义取色器。
      const unsungSwatches = h('div', { class: 'theme-swatches quick-unsung' });
      const unsungCustom = h('input', {
        class: 'theme-color-input',
        type: 'color',
        value: lyricUnsungColor() || '#5d6f83',
        title: '自定义未播放歌词颜色',
      });
      const unsungCustomLabel = h(
        'label',
        { class: 'theme-swatch is-custom', title: '自定义未播放歌词颜色' },
        unsungCustom,
        h('span', { class: 'theme-swatch-plus', text: '+' }),
      );
      const paintUnsung = (): void => {
        const saved = lyricUnsungColor();
        unsungSwatches.querySelectorAll<HTMLButtonElement>('.theme-swatch').forEach((button) => {
          button.classList.toggle('is-on', (button.dataset.color ?? '') === saved);
        });
        unsungCustom.value = saved || '#5d6f83';
        unsungCustomLabel.classList.toggle('is-on', saved !== '');
      };
      for (const preset of LYRIC_UNSUNG_PRESETS) {
        const button = h('button', { class: 'theme-swatch', type: 'button', title: preset.label });
        button.dataset.color = preset.color;
        button.style.setProperty('--swatch', preset.color || '#24262b');
        button.addEventListener('click', () => {
          setLyricUnsungColor(preset.color);
          paintUnsung();
        });
        unsungSwatches.append(button);
      }
      unsungCustom.addEventListener('input', () => {
        setLyricUnsungColor(unsungCustom.value);
        paintUnsung();
      });
      unsungSwatches.append(unsungCustomLabel);
      paintUnsung();
      // 歌词颜色三格的显示规则（按当前播放效果）：
      //   「歌词颜色」——DOM 默认页，以及吃 lumiereThemeForCover 的画布效果（纯字/话语/零散/拼合/文闪/重合）会读；
      //   「纯色颜色」「未播放颜色」——只有 DOM 默认页读，画布效果自己算字色。
      // 房间/唱片/AM 不读这些设置，直接收起，避免调了没反应。
      const colorCell = cell('歌词颜色', true, bgControl.root);
      const unsungCell = cell('未播放颜色', true, unsungSwatches);
      const COVER_TONE_MODES = new Set<string>(['off', 'text', 'huayu', 'zhiye', 'flow', 'wenflash', 'overlap']);
      refreshColorCells = (): void => {
        const mode = lyricsLumiereMode();
        const showCoverTone = COVER_TONE_MODES.has(mode);
        const domOnly = mode === 'off';
        const inner = this.quickBodyInner;
        const before = this.quickPanelOpen && inner ? inner.offsetHeight : 0;
        colorCell.classList.toggle('is-hidden', !showCoverTone);
        solidCell.classList.toggle('is-hidden', !(domOnly && lyricsBackgroundMode() === 'solid'));
        unsungCell.classList.toggle('is-hidden', !domOnly);
        if (before && inner) this.animateQuickBodyHeight(before, inner.offsetHeight);
      };
      refreshColorCells();
      body.append(
        h(
          'div',
          { class: 'quick-grid' },
          // 播放效果是整页歌词的入口：放在最上面，切完再往下调内容与外观。
          section('歌词播放效果'),
        cell('播放效果', true, effectControl.root),
          // 各效果自己的调节入口紧跟在效果栏下面：先选效果，第一件事就是能进它的设置。
          effectSettingsCell,
          ...sakuraCells,
          section('歌词内容'),
          cell('歌词来源', true, sourceValue),
          cell('跨平台匹配', true, matchValue),
          cell('匹配度阈值', false, thresholdStepper.root),
          cell('时间轴偏移', false, offsetStepper.root, reset),
          autoAlignCell,
          section('歌词外观'),
          colorCell,
          solidCell,
          unsungCell,
          fontCell,
          translationCell,
          styleCell,
          growCell,
        ),
      );
      return this.finishQuickTab(body);
    }
    // 只创建当前页。设备订阅、EQ 画布和各分段滑块随页签一起释放。
    const grid = h('div', { class: 'quick-grid' });
    body.append(grid);
    const cell = (title: string, wide: boolean, ...children: HTMLElement[]): HTMLElement =>
      h(
        'div',
        { class: `quick-cell${wide ? ' is-wide' : ''}` },
        h('div', { class: 'quick-cell-title', text: title }),
        ...children,
      );
    if (this.quickTab === 'play') {
      const volumeStepper = this.quickStepper({
        value: Math.round(playerState().volume * 100),
        min: 0,
        max: 100,
        step: 5,
        format: (value) => `${value}%`,
        onInput: (value) => {
          setVolume(value / 100);
          patchSettings({ playback: { volume: value / 100 } });
        },
      });
      // 主设置里常用、但没必要为此开整页的开关：直接放进快捷设置。
      // 播放速度复用音量的调节器（按钮粗调 0.05×、拖动细调 0.01×），不再用五档分段。
      const speedStepper = this.quickStepper({
        value: Math.round(getPlaybackSpeed() * 100),
        min: 50,
        max: 200,
        step: 5,
        dragStep: 1,
        format: (percent) => `${(percent / 100).toFixed(2).replace(/0+$/, '').replace(/\.$/, '')}×`,
        onInput: (percent) => {
          setPlaybackSpeed(percent / 100);
        },
      });
      // 播放速度：一个小的复位入口，回到 1.00×（和拖动/加减共用同一个调节器）。
      const speedReset = h('button', { class: 'quick-reset', text: '复位', title: '恢复 1.00×' });
      speedReset.addEventListener('pointerdown', (event) => {
        event.preventDefault();
        event.stopPropagation();
      });
      speedReset.addEventListener('click', () => {
        setPlaybackSpeed(1);
        speedStepper.setValue(100);
      });
      const quickDesktopLyricsSwitch = this.pillSwitch(getSettings().general.desktopLyrics, (next) => {
        // 与主设置页一致：桌面歌词窗和桌面背景歌词互斥，开启一个时关掉另一个。
        patchSettings({ general: { desktopLyrics: next, ...(next ? { backgroundLyrics: false } : {}) } });
        toast(next ? '已打开桌面歌词' : '已关闭桌面歌词');
      });
      this.quickSwitchRefreshers.push(() => quickDesktopLyricsSwitch.setValue(getSettings().general.desktopLyrics));
      const quickMediaSessionSwitch = this.pillSwitch(getSettings().general.mediaSession, (next) => {
        patchSettings({ general: { mediaSession: next } });
      });
      this.quickSwitchRefreshers.push(() => quickMediaSessionSwitch.setValue(getSettings().general.mediaSession));
      const quickNativeAudioSwitch = this.pillSwitch(getSettings().playback.appOutputNative, (next) => {
        patchSettings({ playback: { appOutputNative: next } });
        toast(next ? '已开启原生音频输出：采集软件可选择 Zilux2' : '已关闭原生音频输出');
      });
      this.quickSwitchRefreshers.push(() =>
        quickNativeAudioSwitch.setValue(getSettings().playback.appOutputNative),
      );
      // 播放页新增：自动播放与媒体键
      const quickAutoPlaySwitch = this.pillSwitch(autoPlaySettings().enabled, (next) => {
        saveAutoPlaySettings({ enabled: next });
        toast(next ? '已开启：启动后自动播放' : '已关闭：启动后不自动播放');
      });
      const quickMediaKeysSwitch = this.pillSwitch(getSettings().shortcuts.alwaysHandleMediaKeys, (next) => {
        patchSettings({ shortcuts: { alwaysHandleMediaKeys: next } });
      });
      const output = createAppOutputControl();
      this.quickScope.add(output.dispose);
      grid.append(
        cell('音量', false, volumeStepper.root),
        cell('扬声器输出', true, output.root),
        cell('原生音频输出', false, quickNativeAudioSwitch.root),
        cell('播放模式', false, this.quickModeBtn),
        cell('播放速度', false, speedStepper.root, speedReset),
        cell('自动播放', false, quickAutoPlaySwitch.root),
        cell('媒体键始终控制', false, quickMediaKeysSwitch.root),
        cell('桌面歌词', false, quickDesktopLyricsSwitch.root),
        cell('系统媒体控制', false, quickMediaSessionSwitch.root),
      );
      return this.finishQuickTab(body);
    }
    if (this.quickTab === 'sound') {
      // 音质按当前播放平台动态渲染：网易云/QQ 各自的档位名称不同，酷狗只有平台默认
      const qualityTrack = playerState().track;
      const qualitySource = qualityTrack?.source ?? sourceIds()[0] ?? 'netease';
      const qualityOptions = sourceQualities(qualitySource);
      const qualitySelected = qualityForSource(qualitySource);
      const qualityText = (value: string): string => {
        const option = qualityOptions.find((item) => item.id === value);
        return option ? `${option.label} · ${option.detail}` : value;
      };
      const qualityValue = h('span', { class: 'quick-value', text: qualityText(qualitySelected) });
      // 和歌词颜色/背景保持同一套白色滑块分段样式
      let qualityControl!: SegmentedControl<string>;
      qualityControl = createSegmented<string>({
        guardPointer: true,
        // 平台档位表里没有当前值时落到第一档（与旧版滑块落在首个按钮上一致）。
        value: qualityOptions.some((o) => o.id === qualitySelected) ? qualitySelected : (qualityOptions[0]?.id ?? qualitySelected),
        items: qualityOptions.map((option) => ({ value: option.id, label: option.label, title: option.detail })),
        onChange: (id) => {
          qualityValue.textContent = qualityText(id);
          setQualityForSource(qualitySource, id as StreamQuality);
          patchSettings({ playback: { quality: id as StreamQuality } });
        },
      });
      const qualitySeg = qualityControl.root;
      window.requestAnimationFrame(() => qualityControl.refresh(false));
      // 音频效果：可视化 EQ 曲线（可拖拽节点）+ 预设 + 播放渐变开关。
      const quickEqSwitch = this.pillSwitch(getSettings().playback.eqEnabled, (next) => {
        patchSettings({ playback: { eqEnabled: next } });
        quickEqCurve.setEnabled(next);
      });
      this.quickSwitchRefreshers.push(() => {
        const enabled = getSettings().playback.eqEnabled;
        quickEqSwitch.setValue(enabled);
        quickEqCurve.setEnabled(enabled);
      });
      const quickPresetSeg = h('div', { class: 'quick-seg-slider quick-eq-presets' });
      const quickPresetBtns: HTMLButtonElement[] = [];
      const quickEqCurve = createEqCurve({
        height: 104,
        interactive: true,
        onChange: () => {
          quickPresetBtns.forEach((node) => node.classList.remove('is-on'));
          quickEqSwitch.setValue(true);
        },
        onCommit: (nextGains) => {
          patchSettings({ playback: { eqEnabled: true, eqGains: [...nextGains] } });
        },
      });
      this.quickScope.add(() => quickEqCurve.destroy());
      quickEqCurve.setGains(getSettings().playback.eqGains);
      quickEqCurve.setEnabled(getSettings().playback.eqEnabled);
      EQ_PRESET_IDS.forEach((preset) => {
        const btn = h('button', {
          class: `quick-seg-btn${getSettings().playback.eqPreset === preset ? ' is-on' : ''}`,
          type: 'button',
          text: EQ_PRESET_LABELS[preset],
        });
        btn.addEventListener('pointerdown', (event) => {
          event.preventDefault();
          event.stopPropagation();
        });
        btn.addEventListener('click', () => {
          quickPresetBtns.forEach((node) => node.classList.toggle('is-on', node === btn));
          quickEqSwitch.setValue(true);
          quickEqCurve.setGains(EQ_PRESETS[preset]);
          patchSettings({ playback: { eqEnabled: true, eqPreset: preset, eqGains: [...EQ_PRESETS[preset]] } });
        });
        quickPresetBtns.push(btn);
        quickPresetSeg.append(btn);
      });
      const quickFadeSwitch = this.pillSwitch(getSettings().playback.fadeEnabled, (next) => {
        patchSettings({ playback: { fadeEnabled: next } });
      });
      this.quickSwitchRefreshers.push(() => quickFadeSwitch.setValue(getSettings().playback.fadeEnabled));
      const quickVocalSwitch = this.pillSwitch(getSettings().playback.fadeVocal, (next) => {
        patchSettings({ playback: { fadeVocal: next } });
      });
      this.quickSwitchRefreshers.push(() => quickVocalSwitch.setValue(getSettings().playback.fadeVocal));
      const quickLoudnessSwitch = this.pillSwitch(loudnessEnabled(), (next) => {
        setLoudnessEnabled(next);
        this.applyLoudnessNow();
      });
      this.quickSwitchRefreshers.push(() => quickLoudnessSwitch.setValue(loudnessEnabled()));
      const quickNightSwitch = this.pillSwitch(nightModeEnabled(), (next) => {
        setNightModeEnabled(next);
        this.applyLoudnessNow();
      });
      this.quickSwitchRefreshers.push(() => quickNightSwitch.setValue(nightModeEnabled()));
      grid.append(
        cell('音质', true, qualitySeg),
        cell(
          '均衡器',
          true,
          h('div', { class: 'quick-cell-head' }, h('span', { class: 'quick-cell-hint', text: '拖动曲线节点 · 10 段实时调节' }), quickEqSwitch.root),
          h('div', { class: 'quick-eq-curve' }, quickEqCurve.canvas),
          quickPresetSeg,
        ),
        cell('播放/暂停渐变', false, quickFadeSwitch.root),
        cell('人声保留淡出', false, quickVocalSwitch.root),
        cell('响度均衡', false, quickLoudnessSwitch.root),
        cell('夜间模式', false, quickNightSwitch.root),
      );
      body.append(
        h('div', {
          class: 'quick-hint',
          text: `${sourceMeta(qualitySource).label} · ${
            qualityOptions.length > 1 ? '音质以账号权限为准，不可用时自动降级' : '该平台暂不支持切换音质，跟随账号权限'
          }`,
        }),
      );
      return this.finishQuickTab(body);
    }

    // 主设置里常用的分段控件：统一用快捷设置的白色滑块分段。
    const quickSeg = <T extends string>(
      choices: { value: T; label: string }[],
      current: T,
      onPick: (value: T) => void,
    ): HTMLElement => {
      const control = createSegmented<T>({
        guardPointer: true,
        // 设置值不在候选里时落到第一档（与旧版滑块落在首个按钮上一致）。
        value: choices.some((choice) => choice.value === current) ? current : (choices[0]?.value ?? current),
        items: choices.map((choice) => ({ value: choice.value, label: choice.label })),
        onChange: (next) => onPick(next),
      });
      window.requestAnimationFrame(() => control.refresh(false));
      return control.root;
    };
    if (this.quickTab === 'preview') {
      // 试听
      const chorus = readChorusPreviewSettings();
      const previewDelaySeg = quickSeg(chorusPreviewDelayChoices(), String(chorus.delayMs), (value) => {
        writeChorusPreviewSettings({ delayMs: Number(value) });
      });
      const previewStartSeg = quickSeg(CHORUS_PREVIEW_START_CHOICES, chorus.startAt, (value) => {
        writeChorusPreviewSettings({ startAt: value });
      });
      const previewVolumeStepper = this.quickStepper({
        value: Math.round(chorus.volume * 100),
        min: 10,
        max: 100,
        step: 5,
        format: (value) => `${value}%`,
        onInput: (value) => {
          writeChorusPreviewSettings({ volume: value / 100 });
        },
      });
      const previewMaxSeg = quickSeg(CHORUS_PREVIEW_MAX_CHOICES, String(chorus.maxMs), (value) => {
        writeChorusPreviewSettings({ maxMs: Number(value) });
      });
      const previewTakeoverSwitch = this.pillSwitch(chorus.takeover, (next) => {
        writeChorusPreviewSettings({ takeover: next });
      });
      grid.append(
        cell('悬停试听延迟', true, previewDelaySeg),
        cell('预听起点', true, previewStartSeg),
        cell('最长试听时长', true, previewMaxSeg),
        cell('试听音量', false, previewVolumeStepper.root),
        cell('点击接管续播', false, previewTakeoverSwitch.root),
      );
      return this.finishQuickTab(body);
    }

    // 过渡
    const cross = readCrossfadeSettings();
    const crossEnabledSwitch = this.pillSwitch(cross.enabled, (next) => {
      writeCrossfadeSettings({ enabled: next });
      toast(next ? '已开启无缝衔接' : '已关闭无缝衔接');
    });
    const crossManualSwitch = this.pillSwitch(cross.manualTransition, (next) => {
      writeCrossfadeSettings({ manualTransition: next });
      toast(next ? '手动切歌也走过渡' : '手动切歌改为直接切换');
    });
    const crossLengthModeSeg = quickSeg(
      [
        { value: 'auto', label: '自动' },
        { value: 'seconds', label: '秒' },
        { value: 'beats', label: '拍' },
        { value: 'bars', label: '小节' },
        { value: 'phrase', label: '乐句' },
      ],
      cross.lengthMode,
      (value) => {
        writeCrossfadeSettings({ lengthMode: value });
        window.requestAnimationFrame(() => this.renderQuickBody());
      },
    );
    const crossLengthValueHost = h('div', {});
    {
      const mode = cross.lengthMode;
      if (mode === 'auto' || mode === 'phrase') {
        crossLengthValueHost.append(
          h('div', {
            class: 'quick-cell-hint',
            text: mode === 'auto' ? '自动：按拍点 / 小节 / 前奏尾奏空间自适应' : '1 乐句 = 4 小节（小节太短时按 8 小节）',
          }),
        );
      } else {
        const choices =
          mode === 'seconds'
            ? CROSSFADE_LENGTH_CHOICES.map((value) => ({ value: String(value), label: `${value} 秒` }))
            : mode === 'beats'
              ? CROSSFADE_BEAT_CHOICES.map((value) => ({ value: String(value), label: `${value} 拍` }))
              : CROSSFADE_BAR_CHOICES.map((value) => ({ value: String(value), label: `${value} 小节` }));
        crossLengthValueHost.append(
          quickSeg(choices, String(cross.lengthValue), (value) => {
            writeCrossfadeSettings({ lengthValue: Number(value) });
          }),
        );
      }
    }
    const crossStyleSeg = quickSeg(
      [
        { value: 'auto', label: '自动' },
        { value: 'am', label: '交融' },
        { value: 'equal', label: '等功率' },
        { value: 'cut', label: '快速切入' },
      ],
      cross.style,
      (value) => {
        writeCrossfadeSettings({ style: value });
      },
    );
    const crossHandoffSwitch = this.pillSwitch(cross.handoff, (next) => {
      writeCrossfadeSettings({ handoff: next });
      const enabled = readMixTransitionMode() === 'v3'
        ? '歌词衔接已开启，V3 会在下一首的前三句中寻找合适的接唱点'
        : '歌词衔接已开启，优先在唱句之间过渡';
      toast(next ? enabled : '歌词衔接已关闭，按小节和拍点过渡');
    });
    grid.append(
      cell('过渡时长模式', true, crossLengthModeSeg),
      cell('过渡时长数值', true, crossLengthValueHost),
      cell('过渡风格', true, crossStyleSeg),
      cell('无缝衔接', false, crossEnabledSwitch.root),
      cell('手动切歌过渡', false, crossManualSwitch.root),
      cell(
        '歌词衔接',
        false,
        crossHandoffSwitch.root,
        ...(cross.lengthMode === 'auto'
          ? []
          : [h('div', { class: 'quick-cell-hint', text: '仅「过渡时长模式 = 自动」时生效' })]),
      ),
    );
    this.finishQuickTab(body);
  }

  /** 快捷设置「下载」页的视图单例：首次进页面时创建，切走只 deactivate（不重建 DOM）。 */
  private quickDownloadView(): DownloadQueueView {
    if (!this.downloadQuickView) this.downloadQuickView = createDownloadQueueView();
    return this.downloadQuickView;
  }

  /**
   * 量出正文「不受内联高度约束」时的自然高度。
   * 关键：`.quick-body` 是竖向 flex 且 overflow:hidden，内联 height 会把 `.quick-body-inner`
   * 按 flex-shrink 压扁，此时读 inner.offsetHeight 得到的是被压扁的高度而不是内容高度。
   * 切 tab（尤其是封面页 ↔ 其它页）时内联高度还在，直接量就会把目标高度量小一截，
   * 动画结束清掉内联高度时面板再「弹高」。这里先临时撤掉约束、关掉过渡，量完原样恢复。
   */
  private naturalQuickBodyHeight(): number {
    const body = this.quickBody;
    const inner = this.quickBodyInner ?? this.quickBody;
    if (!body || !inner) return 0;
    if (!body.style.height && !body.style.overflow) return inner.offsetHeight;
    const prevHeight = body.style.height;
    const prevOverflow = body.style.overflow;
    const prevTransition = body.style.transition;
    body.style.transition = 'none';
    body.style.height = 'auto';
    body.style.overflow = '';
    const natural = inner.offsetHeight;
    body.style.height = prevHeight;
    body.style.overflow = prevOverflow;
    void body.offsetHeight;
    body.style.transition = prevTransition;
    return natural;
  }

  /** 快捷设置内容区高度变化时做一次平滑过渡（内容显隐/切 tab 都用它，避免面板跳一下）。 */
  private animateQuickBodyHeight(from: number, to: number): void {
    const body = this.quickBody;
    if (!body || from <= 0) return;
    if (this.quickHeightTimer) window.clearTimeout(this.quickHeightTimer);
    // 目标高度优先用调用方按「目标宽度」量好的值；没有再退回到自然高度。
    // 不能读 body.getBoundingClientRect()：height 带 .32s 过渡，读到的是飞行中的中间值。
    const max = this.quickBodyMaxHeight();
    const fromH = Math.min(from, max);
    const measured = to > 0 ? to : this.naturalQuickBodyHeight();
    const toH = Math.min(measured > 0 ? measured : fromH, max);
    // 动画期间保持 overflow:auto，让 scrollbar-gutter:stable 一直预留滚动条槽位；
    // 若改成 clip 就不再是滚动容器、槽位不保留，动画结束恢复滚动时整块内容会窄 10px，开关看起来会挪一下。
    body.style.height = `${fromH}px`;
    void body.offsetHeight;
    body.style.height = `${toH}px`;
    this.quickHeightTimer = window.setTimeout(() => {
      this.quickHeightTimer = 0;
      if (!this.quickBody) return;
      // 宽度过渡后内容可能又长/缩了一截（下载列表、投送设备这类异步内容，或换行变化）。
      // 这时直接清掉内联高度会「啪」地跳到自然高度（用户看到的抽搐）；再补一小段动画贴合，
      // 让第二次变化也是平滑的；差值很小就直接收掉，不留尾巴。
      const natural = this.naturalQuickBodyHeight();
      const rendered = this.quickBody.getBoundingClientRect().height;
      if (natural > 0 && natural <= max && Math.abs(natural - rendered) > 2) {
        this.quickBody.style.height = `${rendered}px`;
        void this.quickBody.offsetHeight;
        this.quickBody.style.height = `${natural}px`;
        this.quickHeightTimer = window.setTimeout(() => {
          this.quickHeightTimer = 0;
          if (!this.quickBody) return;
          this.quickBody.style.height = '';
          this.quickBody.style.overflow = '';
        }, 340);
        return;
      }
      this.quickBody.style.height = '';
      this.quickBody.style.overflow = '';
    }, 340);
  }

  /**
   * 切 tab 时先按「目标宽度」量一次内容自然高度。
   * 面板宽度在不同 tab 间不同（封面/歌词/设置 348px、投送 384px、下载 508px），
   * 若按旧宽度测量，宽度过渡结束时内容会重排、高度再跳一截；这里临时关掉宽度过渡，
   * 让布局按 tab 类名对应的目标宽度落下来拿到真实高度，再把宽度退回旧值交给 CSS 过渡。
   */
  private measureQuickBodyHeightAtTargetWidth(fromWidth: number): number {
    const inner = this.quickBodyInner ?? this.quickBody;
    const panel = this.quickPanelEl;
    if (!inner || !panel) return 0;
    if (!this.quickPanelOpen || fromWidth <= 0) return inner.offsetHeight;
    panel.classList.add('is-resizing');
    panel.style.width = '';
    const width = panel.getBoundingClientRect().width;
    const height = this.naturalQuickBodyHeight();
    try {
      panel.style.width = `${fromWidth}px`;
      void panel.offsetWidth;
    } finally {
      panel.classList.remove('is-resizing');
      panel.style.width = '';
    }
    // 宽度确实在变：记一个「宽度过渡中」的窗口，这期间内容重排导致的高度变化先攒着，
    // 等宽度落定后再用一段短动画补上（下载列表/投送设备这类异步内容也能平滑到位）。
    if (Math.abs(width - fromWidth) > 0.5) {
      // 过渡期间禁止内容滑块做补间，改由 ResizeObserver 每帧即时贴合，避免视觉滞后。
      panel.classList.add('is-width-animating');
      if (this.quickWidthBusyTimer) window.clearTimeout(this.quickWidthBusyTimer);
      this.quickWidthBusyTimer = window.setTimeout(() => {
        this.quickWidthBusyTimer = 0;
        panel.classList.remove('is-width-animating');
        this.repaintQuickSegThumbs();
        if (this.quickBodySyncPending) {
          this.quickBodySyncPending = false;
          this.syncQuickBodyHeight();
        }
      }, 380);
    }
    return height;
  }

  /** 内容因异步加载/宽度过渡重排而变高变矮时，补一段高度动画，避免到位瞬间跳一下。 */
  private scheduleQuickBodySync(): void {
    if (!this.quickPanelOpen) return;
    if (this.quickWidthBusyTimer) {
      this.quickBodySyncPending = true;
      return;
    }
    if (this.quickBodySyncRaf) return;
    this.quickBodySyncRaf = window.requestAnimationFrame(() => {
      this.quickBodySyncRaf = 0;
      this.syncQuickBodyHeight();
    });
  }

  /** 快捷设置正文在小窗口里可用的最大高度（给标题、页签栏与内边距留出空间）。 */
  private quickBodyMaxHeight(): number {
    return Math.max(160, window.innerHeight - 300);
  }

  private syncQuickBodyHeight(): void {
    if (!this.quickPanelOpen || this.quickHeightTimer) return;
    const inner = this.quickBodyInner ?? this.quickBody;
    const body = this.quickBody;
    if (!inner || !body) return;
    const natural = inner.offsetHeight;
    const current = body.getBoundingClientRect().height;
    const max = this.quickBodyMaxHeight();
    if (natural > max) {
      // 内容超过可用高度：正文进入滚动模式，内联高度会让滚动条与观察器互相触发，清掉即可。
      if (body.style.height || body.style.overflow) {
        body.style.height = '';
        body.style.overflow = '';
      }
      return;
    }
    const target = Math.min(natural, max);
    if (natural <= 0 || Math.abs(target - current) < 4) return;
    this.animateQuickBodyHeight(current, target);
  }

  /**
   * 快捷设置内容里的分段滑块（背景/歌词模式/音质…）在面板宽度变化时按当前布局重新贴合。
   * 这些控件由各自页面在渲染时定位滑块，宽度过渡期间若不再重排，就会停在旧位置/旧宽度，
   * 表现为「开关的白色背景错位或变形」；统一在这里按选中项重排可覆盖所有分段控件。
   */
  private repaintQuickSegThumbs(): void {
    const body = this.quickBody;
    if (!body) return;
    // 统一入口：内核按当前选中项即时贴合（宽度补间中不播过渡，避免滑块错位或拉变形）。
    refreshSwitchControls(body, false);
  }

  private setQuickTab(key: App['quickTab'], opening = false): void {
    if (!opening && this.quickTab === key && this.quickPanelOpen) return;
    const body = this.quickBody;
    // Opening already has its own entrance. Only measure the old page on a live tab switch.
    const before = !opening && body ? body.offsetHeight : 0;
    const widthChanges = this.quickWidthBusyTimer || this.quickTab === 'download' || this.quickTab === 'airplay'
      || key === 'download' || key === 'airplay';
    const beforeWidth = before && widthChanges ? this.quickPanelEl.offsetWidth : 0;
    const cover = this.quickNowCover;
    const coverFrom = before && cover && (this.quickTab === 'cover' || key === 'cover') ? cover.offsetWidth : 0;
    if (this.pluginQuickTabActiveKey && this.pluginQuickTabActiveKey !== key) this.deactivatePluginQuickTab();
    this.quickTab = key;
    this.quickRoot.classList.toggle('is-airplay', key === 'airplay');
    if (key === 'lyrics') primeLyrics(playerState().track);
    // 顶部「正在播放」只切大小两档：封面页放大，其余页缩成一行小卡，始终留在设置上方。
    // 尺寸不能靠 CSS 过渡：从 100%（列布局里是 auto 宽度）切到 44px 时不是可插值长度，
    // 浏览器会直接跳到终值，看起来就像「啪」地缩没；这里按像素量出前后值再补一段动画。
    this.quickNow?.classList.toggle('is-big', key === 'cover');
    if (cover && coverFrom > 0) {
      this.quickCoverAnim?.cancel();
      this.quickCoverAnim = null;
      const coverTo = cover.offsetWidth;
      if (Math.abs(coverTo - coverFrom) > 1) {
        const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        if (!reduce) {
          this.quickCoverAnim = cover.animate(
            [
              { width: `${coverFrom}px`, height: `${coverFrom}px`, borderRadius: key === 'cover' ? '10px' : '12px' },
              { width: `${coverTo}px`, height: `${coverTo}px`, borderRadius: key === 'cover' ? '12px' : '10px' },
            ],
            { duration: 320, easing: 'cubic-bezier(.22,1,.36,1)' },
          );
          this.quickCoverAnim.onfinish = () => {
            this.quickCoverAnim = null;
          };
        }
      }
    }
    this.renderQuickBody();
    this.paintQuickNow();
    if (body) body.scrollTop = 0;
    // 内容高度变化用动画过渡，避免面板一下子跳大/跳小；
    // 目标高度按切完之后的「目标宽度」量，否则宽度过渡结束时内容重排、高度会再跳一下。
    if (body && before > 0) {
      const height = beforeWidth ? this.measureQuickBodyHeightAtTargetWidth(beforeWidth) : this.naturalQuickBodyHeight();
      this.animateQuickBodyHeight(before, height);
    }
    Object.entries(this.quickTabBtns).forEach(([name, element]) => {
      element.classList.toggle('is-on', name === key);
    });
    // 选中态变化由共享内核的观察器接住：与其它分段同一套弹簧过渡（reduced-motion 时直接落位）。
  }

  /** 面板打开时跟随播放状态刷新：封面/歌词只在切歌或切 tab 时重建，避免图片反复重载闪烁。 */
  private paintAppBg(track: OnlineTrack | null): void {
    const mode = this.appBgMode;
    if (mode === 'none') {
      // 关闭动画进行中先别摘 is-app-bg：歌词页「有封面时透明 / 没封面时不透明」
      // 就是挂在这个类上的，提前摘掉会让那层不透明底在一帧内拍上来，
      // 把还在淡出的封面整个盖死（表现为「先瞬间变白一点点，再开始淡」）。
      // 类名留到淡出走完，由 setBackgroundMode 的定时器统一摘。
      if (this.root.classList.contains('is-app-bg-out')) return;
      this.root.classList.remove('is-app-bg');
      return;
    }
    // 跟随封面时必须先有正在播放的歌；自定义图片则随时可以铺。
    const source = mode === 'image' ? this.appBgImage : track ? onlineArtwork(track, 300) : '';
    if (!source) {
      this.root.classList.remove('is-app-bg');
      return;
    }
    this.appBgEl.style.display = '';
    const bgKey =
      mode === 'image'
        ? `image:${source.length}:${source.slice(-28)}`
        : `cover:${source}`;
    if (bgKey !== this.appBgKey) {
      // 双层交替：新图先铺到隐藏层，再交叉淡入淡出，避免切歌时背景硬切
      const next = this.appBgLayers[1 - this.appBgLayer];
      const prev = this.appBgLayers[this.appBgLayer];
      const image = next.firstElementChild;
      if (image instanceof HTMLElement) {
        image.style.backgroundImage = `url("${source}")`;
      }
      next.classList.add('is-on');
      prev.classList.remove('is-on');
      this.appBgLayer = 1 - this.appBgLayer;
      this.appBgKey = bgKey;
    }
    this.root.classList.add('is-app-bg');
  }

  /**
   * 在线服务就绪（端口/token 已更新）后，把启动时恢复的当前曲重新同步到所有媒体 UI。
   * syncPlayer 的封面/背景/歌词原来只在 trackKey 变化时刷新，恢复出来的同一首不会再触发；
   * 这里用重绑后的封面地址统一补画，曲目/进度状态本身保持不动。
   */
  private refreshCurrentTrackMedia(): void {
    this.pushDesktopLyrics();
    const state = playerState();
    const track = state.track;
    if (!track) return;
    const trackKey = `${track.source}:${track.id}`;
    // 播放器状态可能尚未到达这个视图（例如在线消息早于恢复）；交给 syncPlayer 首帧处理。
    if (this.pbTrackKey !== trackKey) return;
    const coverUrl = onlineArtwork(track, 300);
    if (this.pbCover.getAttribute('src') !== coverUrl) {
      for (const key of ['coverFallback', 'coverRetrying', 'coverRebased', 'coverSrc']) {
        delete this.pbCover.dataset[key];
      }
      this.pbCover.src = coverUrl;
    }
    this.paintAppBg(track);
    refreshTrackAccent({ animate: false });
    void primeLyrics(track);
    if (this.quickPanelOpen) {
      if (this.quickNowCover) {
        for (const key of ['coverFallback', 'coverRetrying', 'coverRebased', 'coverSrc']) {
          delete this.quickNowCover.dataset[key];
        }
      }
      this.paintQuickNow(true);
    }
    this.syncUpNext(state);
  }

  /**
   * 设置整站背景模式（关闭 / 跟随封面 / 自定义图片）。
   * 图片模式没有图片时会自动回落到跟随封面，避免设置里写着"自定义图片"却什么都没有。
   */
  private setBackgroundMode(mode: AppBgMode): void {
    this.appBgMode = mode;
    writeAppBgMode(mode);
    if (mode !== 'none') {
      window.clearTimeout(this.appBgHideTimer);
      this.root.classList.remove('is-app-bg-out');
      this.appBgEl.style.display = '';
    } else {
      // 关闭这一下要「看得见地」淡出去：先挂 is-app-bg-out 把目标值钉成 0，
      // 再让 paintAppBg 撤 .is-app-bg —— 只靠撤类名会退回 .app-bg 自带的
      // 强 ease-out（0.7s 里前 150ms 就走掉九成），观感就是硬切。
      this.root.classList.add('is-app-bg-out');
    }
    this.paintAppBg(playerState().track);
    if (mode === 'none') {
      // 等淡出动画走完再真正摘掉背景层，保证关闭时也有过渡
      window.clearTimeout(this.appBgHideTimer);
      this.appBgHideTimer = window.setTimeout(() => {
        if (this.appBgMode !== 'none') return;
        // 淡出（0.9s）走完才同时摘掉这两个类：先摘 out 再摘 bg 会有一帧
        // 退回 is-app-bg 的满亮状态，反过来则会让歌词页的底板提前变不透明。
        this.root.classList.remove('is-app-bg-out');
        this.root.classList.remove('is-app-bg');
        this.appBgEl.style.display = 'none';
      }, 960);
    }
  }

  /** 打开文件选择器更换自定义背景图片；成功后切到图片模式。 */
  private async pickBackgroundImage(): Promise<void> {
    try {
      const dataUrl = await pickBackgroundImageFile();
      if (!dataUrl) return;
      this.appBgImage = dataUrl;
      writeAppBgImage(dataUrl);
      this.setBackgroundMode('image');
      this.appBgKey = '';
      this.paintAppBg(playerState().track);
      toast('背景图片已更新', 'info');
    } catch (err) {
      toast(err instanceof Error ? err.message : '背景图片读取失败', 'error');
    }
  }

  /** 移除自定义背景图片；图片模式会回落到跟随封面。 */
  private async clearBackgroundImage(): Promise<void> {
    this.appBgImage = '';
    writeAppBgImage('');
    if (this.appBgMode === 'image') this.setBackgroundMode('cover');
    this.paintAppBg(playerState().track);
    toast('已移除自定义背景图片', 'info');
  }

  /** 快捷设置里的「背景」两段开关：关闭 / 跟随当前歌曲封面。 */
  private setAppBg(on: boolean): void {
    this.setBackgroundMode(on ? 'cover' : 'none');
  }

  /** 设置 → 外观：整站控制色（一个颜色统一驱动按钮/高亮/底色）。 */
  private buildAccentField(): HTMLDivElement {
    const swatches = h('div', { class: 'theme-swatches' });
    const custom = h('input', { class: 'theme-color-input', type: 'color', value: readAccentColor() || '#a9803f' });
    const customLabel = h('label', { class: 'theme-swatch is-custom', title: '自定义控制色' }, custom, h('span', { class: 'theme-swatch-plus', text: '+' }));
    let followSwitch: { root: HTMLDivElement; setValue: (next: boolean) => void } | null = null;
    const followHint = h('div', {
      class: 'field-hint set-row-hint',
      text: '开启后每次切歌按封面主色平滑换色；手动选色会自动关闭。',
    });
    const paint = (): void => {
      const saved = readAccentColor();
      swatches.querySelectorAll<HTMLButtonElement>('.theme-swatch').forEach((button) => {
        button.classList.toggle('is-on', (button.dataset.color ?? '') === saved);
      });
      custom.value = saved || '#a9803f';
      customLabel.classList.toggle('is-on', saved !== '');
    };
    const chooseManual = (): void => {
      writeFollowTrackTheme(false);
      followSwitch?.setValue(false);
      followHint.textContent = '手动控制色已启用；打开「跟随歌曲」会改用封面取色。';
    };
    for (const preset of ACCENT_PRESETS) {
      const button = h('button', { class: 'theme-swatch', type: 'button', title: preset.label });
      button.dataset.color = preset.color;
      button.style.setProperty('--swatch', preset.color || '#a9803f');
      button.addEventListener('click', () => {
        chooseManual();
        writeAccentColor(preset.color);
        applyAccentColor(preset.color, { animate: true });
        paint();
      });
      swatches.append(button);
    }
    custom.addEventListener('input', () => {
      chooseManual();
      writeAccentColor(custom.value);
      applyAccentColor(custom.value, { animate: true });
      paint();
    });
    swatches.append(customLabel);
    paint();
    const follow = this.pillSwitch(readFollowTrackTheme(), (next) => {
      writeFollowTrackTheme(next);
      followHint.textContent = next
        ? '已跟随当前歌曲：切歌时控制色与底色会一起平滑过渡。'
        : '已关闭跟随；使用你手动选定的控制色。';
      if (next) refreshTrackAccent();
      else restoreManualAccent();
    });
    followSwitch = follow;
    follow.root.classList.add('set-switch');
    return h(
      'div',
      { class: 'field is-stacked' },
      h(
        'div',
        { class: 'field set-row' },
        h(
          'div',
          { class: 'set-row-main' },
          h('div', { class: 'field-label set-row-label', text: '跟随当前歌曲封面' }),
          followHint,
        ),
        follow.root,
      ),
      h('div', { class: 'field-label', text: '主题配色' }),
      swatches,
      h('div', { class: 'field-hint', text: '一个控制色统一驱动按钮、高亮、进度条与页面底色；默认金 = 跟随主题内置配色。' }),
    );
  }

  /** 设置 → 外观：整站背景（关闭 / 跟随封面 / 自定义图片）。 */
  private buildPageBackgroundField(): HTMLDivElement {
    const seg = h('div', { class: 'seg' });
    const status = h('span', { class: 'bg-image-status', text: '' });
    const buttons: HTMLButtonElement[] = [];
    const options: ReadonlyArray<{ value: AppBgMode; label: string }> = [
      { value: 'none', label: '关闭' },
      { value: 'cover', label: '跟随封面' },
      { value: 'image', label: '自定义图片' },
    ];
    const refresh = (): void => {
      const active = readAppBgMode();
      buttons.forEach((button, index) => button.classList.toggle('is-on', options[index].value === active));
      status.textContent = readAppBgImage() ? '已选择自定义图片' : '未选择图片';
    };
    for (const option of options) {
      const button = h('button', { class: 'seg-btn', type: 'button', text: option.label });
      button.addEventListener('click', () => {
        if (option.value === 'image') {
          if (readAppBgImage()) this.setBackgroundMode('image');
          else void this.pickBackgroundImage().then(refresh);
        } else {
          this.setBackgroundMode(option.value);
        }
        refresh();
      });
      buttons.push(button);
      seg.append(button);
    }
    const pick = h('button', { class: 'btn btn-sm', type: 'button', text: '选择图片…' });
    pick.addEventListener('click', () => {
      void this.pickBackgroundImage().then(refresh);
    });
    const clear = h('button', { class: 'btn btn-sm', type: 'button', text: '移除' });
    clear.addEventListener('click', () => {
      void this.clearBackgroundImage().then(refresh);
    });
    // 模糊度：0–140px，默认 64px；改完立即写回 :root 的 CSS 变量。
    const blurValue = readAppBgBlur();
    const blurLabel = h('span', { class: 'field-slider-value', text: `${blurValue}px` });
    const blurInput = h('input', {
      class: 'slider',
      type: 'range',
      min: String(APP_BG_BLUR.min),
      max: String(APP_BG_BLUR.max),
      step: String(APP_BG_BLUR.step),
      value: String(blurValue),
    });
    blurInput.addEventListener('input', () => {
      const value = Number(blurInput.value);
      blurLabel.textContent = `${value}px`;
      writeAppBgBlur(value);
      applyAppBgStyle();
    });
    const blurField = h(
      'div',
      { class: 'field field-slider' },
      h('div', { class: 'field-label', text: '背景模糊度' }),
      h('div', { class: 'field-slider-control' }, blurLabel, blurInput),
    );
    // 壁纸取景位置：居中/顶部/底部/左侧/右侧。
    const posSeg = h('div', { class: 'seg' });
    const posButtons: HTMLButtonElement[] = [];
    const paintPos = (): void => {
      const active = readAppBgPosition();
      posButtons.forEach((button, index) => button.classList.toggle('is-on', APP_BG_POSITIONS[index].value === active));
    };
    for (const item of APP_BG_POSITIONS) {
      const button = h('button', { class: 'seg-btn', type: 'button', text: item.label });
      button.addEventListener('click', () => {
        writeAppBgPosition(item.value);
        applyAppBgStyle();
        paintPos();
      });
      posButtons.push(button);
      posSeg.append(button);
    }
    paintPos();
    refresh();
    return h(
      'div',
      { class: 'field is-stacked' },
      h('div', { class: 'field-label', text: '页面背景' }),
      seg,
      h('div', { class: 'bg-image-row' }, pick, clear, status),
      blurField,
      h('div', { class: 'field-label', text: '壁纸位置' }),
      posSeg,
      h('div', { class: 'field-hint', text: '关闭 = 纯页面底色；跟随封面 = 随当前歌曲封面模糊变化；自定义图片会压缩到 1600px 内保存到本机。模糊度与取景位置对封面/自定义图都生效。' }),
    );
  }


  /**
   * 收起态宽度按歌曲名长度自适应：短名保持 452，长名加宽到能放下全文（最多 700）。
   * 收起/展开的 width 过渡由 CSS 的 --pb-collapsed-width 驱动。
   */
  private syncPlayerbarCollapsedWidth(): void {
    if (!this.playerbar || !this.pbTitle || !this.pbMeta) return;
    // 展开态宽度由 .is-open / :focus-within 接管，收起后再量，避免把展开宽度当成基准。
    if (this.playerbar.classList.contains('is-open') || this.playerbar.matches(':focus-within')) return;
    const barWidth = this.playerbar.getBoundingClientRect().width;
    const metaWidth = this.pbMeta.getBoundingClientRect().width;
    const chrome = Math.max(0, barWidth - metaWidth);
    const sourceWidth = this.pbSource?.offsetWidth ?? 0;
    const needed = chrome + Math.max(0, this.pbTitle.scrollWidth) + sourceWidth + 12;
    // 展开宽是 min(1020px, 88vw)。折叠宽一旦超过展开宽，hover 会让胶囊「变窄」，
    // 指针被挤出边界 → 收起变宽 → 又进入 → 逐帧来回（抽搐）。所以折叠宽必须留 24px 余量。
    const expandWidth = Math.floor(Math.min(1020, window.innerWidth * 0.88));
    const ceiling = Math.max(320, Math.min(700, expandWidth - 24));
    const width = Math.min(ceiling, Math.max(452, Math.ceil(needed)));
    this.playerbar.style.setProperty('--pb-collapsed-width', `${width}px`);
  }
  /** 内置页签渲染完成后，追加插件并入该页签的开关 / 设置页（统一卡片样式）。 */
  private finishQuickTab(body: HTMLElement): void {
    appendPluginQuickTabContributions(body, this.quickScope, this.quickTab);
  }

  /** 同步底部页签条里的插件独立页签（.quick-tab.is-plugin-tab）。 */
  /** 同步底部页签条里的插件页签：设置页签（.quick-tab.is-plugin-tab）与槽位页签（.quick-tab.is-slot-tab）。 */
  private syncPluginQuickTabs(): void {
    const bar = this.quickTabsBar;
    if (!bar) return;
    bar.querySelectorAll<HTMLButtonElement>('.quick-tab.is-plugin-tab, .quick-tab.is-slot-tab').forEach((el) => el.remove());
    for (const key of Object.keys(this.quickTabBtns)) {
      if (key.startsWith('plugin:') || this.pluginQuickTabKeys.has(key)) delete this.quickTabBtns[key];
    }
    for (const page of pluginQuickPages()) {
      const key = `plugin:${page.pluginId}::${page.spec.key}`;
      const label = page.spec.label || page.spec.title;
      const button = h('button', { class: 'quick-tab is-plugin-tab', type: 'button', text: label });
      button.dataset.guide = `quick-tab-${key}`;
      button.title = `${page.pluginName} · ${page.spec.title}`;
      this.quickTabBtns[key] = button;
      button.addEventListener('click', () => this.setQuickTab(key));
      bar.append(button);
    }
    // ctx.ui.quickTab 注册的页签：按 order 插入（内置页签占 10–90，缺省 100）。
    const slots = pluginQuickTabSlots();
    this.pluginQuickTabKeys = new Set(slots.map((slot) => slot.key));
    for (const key of [...this.pluginQuickTabHandles.keys()]) {
      if (!this.pluginQuickTabKeys.has(key)) this.disposePluginQuickTab(key);
    }
    for (const slot of slots) {
      const button = h('button', { class: 'quick-tab is-slot-tab', type: 'button', text: slot.spec.label });
      button.dataset.guide = `quick-tab-${slot.key}`;
      button.title = slot.spec.hint || `${slot.pluginName} · ${slot.spec.label}`;
      const weight = slot.spec.order ?? 100;
      button.dataset.tabWeight = String(weight);
      this.quickTabBtns[slot.key] = button;
      button.addEventListener('click', () => this.setQuickTab(slot.key));
      let inserted = false;
      for (const child of Array.from(bar.querySelectorAll<HTMLElement>('.quick-tab'))) {
        const w = Number(child.dataset.tabWeight ?? NaN);
        if (Number.isFinite(w) && w > weight) {
          bar.insertBefore(button, child);
          inserted = true;
          break;
        }
      }
      if (!inserted) bar.append(button);
    }
    // 插件被卸载/禁用后，当前停留的插件页签回退到「页面」。
    if (this.quickTab.startsWith('plugin:')) {
      if (!pluginQuickPageByTabKey(this.quickTab)) this.fallbackQuickTab();
    } else if (!this.quickTabBtns[this.quickTab]) {
      this.fallbackQuickTab();
    }
    for (const [name, element] of Object.entries(this.quickTabBtns)) {
      element.classList.toggle('is-on', name === this.quickTab);
    }
  }

  private syncQuickBody(): void {
    if (!this.quickPanelOpen) return;
    const track = playerState().track;
    const key = `${this.quickTab}:${track ? `${track.source}:${track.id}` : ''}`;
    if (key !== this.quickRenderKey) {
      this.renderQuickBody();
      this.paintQuickNow();
      return;
    }
    // 顶部「正在播放」独立于当前 tab，任何页都要跟着收藏态/音质说明刷新。
    this.paintQuickNow();
    if (this.quickTab === 'lyrics') {
      const source = this.quickBody.querySelector<HTMLElement>('[data-role="lyric-source"]');
      const sourceText = currentLyricSource() || '读取中…';
      if (source && source.textContent !== sourceText) source.textContent = sourceText;
      const match = this.quickBody.querySelector<HTMLElement>('[data-role="lyric-match"]');
      const matchText = lyricMatchText();
      if (match && match.textContent !== matchText) match.textContent = matchText;
    }
  }

  /** 把毫秒偏移显示成「+1.2 秒 / -0.4 秒」。 */
  private formatOffset(ms: number): string {
    if (ms === 0) return '0.0 秒';
    return `${ms > 0 ? '+' : '-'}${(Math.abs(ms) / 1000).toFixed(1)} 秒`;
  }

  /** 当前实际音质的展示文案：优先用宿主回传的真实值，拿不到再退回设置里的档位。 */
  private qualityNoteOf(): string {
    const track = playerState().track;
    if (!track) return '';
    const actual = playerState().streamQuality;
    const label = actual || this.qualityText(getSettings().playback.quality);
    return [SOURCE_LABEL[track.source] ?? track.source, label].filter(Boolean).join(' · ');
  }

  /** 切歌/拿到实际音质后刷新注释与播放条提示；选了无损但被降级时提示一次。 */
  private paintStreamQuality(): void {
    const track = playerState().track;
    if (!track) return;
    const actual = playerState().streamQuality;
    const note = this.qualityNoteOf();
    const el = this.quickBody?.querySelector<HTMLElement>('.quick-track-note');
    if (el && el.textContent !== note) el.textContent = note;
    const title = actual ? `${track.title} · ${actual}` : track.title;
    if (this.pbCoverWrap && this.pbCoverWrap.title !== title) this.pbCoverWrap.title = title;
    if (!actual) return;
    const key = `${track.source}:${track.id}:${actual}`;
    if (key === this.lastQualityKey) return;
    this.lastQualityKey = key;
    if (qualityForSource(track.source) === 'lossless' && !actual.includes('无损')) {
      toast(`无损不可用，已自动降级为${actual.split(' · ')[0]}`, 'info');
    }
  }

  /** 快捷面板封面页的收藏按钮状态。 */
  private paintQuickLike(liked: boolean): void {
    const button = this.quickLikeBtn;
    if (!button) return;
    if (button.classList.contains('is-liked') === liked && button.title === (liked ? '取消收藏' : '收藏') && button.firstChild) return;
    button.classList.toggle('is-liked', liked);
    button.title = liked ? '取消收藏' : '收藏';
    button.textContent = '';
    button.append(icon(liked ? 'heartFill' : 'heart', 16));
  }

  /** 快捷设置是常用项的快捷入口，完整选项仍在设置弹窗；给出稳定的“去完整设置”路径。 */
  private quickSettingsPane(): string {
    if (this.quickTab.startsWith('plugin:')) return this.quickTab;
    const slotTab = pluginQuickTabSlot(this.quickTab);
    if (slotTab) {
      const page = pluginFullPages().find((item) => item.pluginId === slotTab.pluginId);
      return page ? `plugin:${page.pluginId}::${page.spec.key}` : 'plugins';
    }
    switch (this.quickTab) {
      case 'play':
        return 'playback';
      case 'sound':
        return 'sound';
      case 'preview':
        return 'preview';
      case 'transition':
        return 'transition';
      case 'download':
        return 'downloads';
      case 'cover':
      case 'bgLyrics': {
        // 这两页一个管页面背景、一个管歌词页背景，完整选项都在「动态壁纸」功能插件里；
        // 壁纸插件没装 / 停用时落到外观设置（页面主题与背景色）。
        const page = pluginFullPages().find((item) => item.pluginId === 'zilux2.wallpaper');
        return page ? `plugin:${page.pluginId}::${page.spec.key}` : 'appearance';
      }
      case 'lyrics':
      default:
        return 'appearance';
    }
  }

  private openQuickSettings(): void {
    const pane = this.quickSettingsPane();
    // 设置弹层在快捷面板之上；不关快捷面板，关掉设置就回到刚才那一页，
    // 和「效果设置」保持同一条返回路径。
    this.openSettingsSheet(pane);
  }

  private openQuick(): void {
    if (this.quickPanelOpen) return;
    this.quickPanelOpen = true;
    document.querySelector('.page-tip')?.remove();
    primeLyrics(playerState().track);
    this.paintQuickMode(playerState().mode);
    // 收起动画还没播完就又被点开：先取消收尾逻辑，再重新播展开动画
    this.quickCloseCleanup?.();
    this.quickRoot.classList.remove('is-closing');
    this.quickRoot.classList.add('is-open');
    this.setQuickTab(this.quickTab, true);
  }

  private cancelQuickLayout(): void {
    window.clearTimeout(this.quickHeightTimer);
    window.clearTimeout(this.quickWidthBusyTimer);
    if (this.quickBodySyncRaf) window.cancelAnimationFrame(this.quickBodySyncRaf);
    this.quickHeightTimer = this.quickWidthBusyTimer = this.quickBodySyncRaf = 0;
    this.quickBodySyncPending = false;
    this.quickCoverAnim?.cancel();
    this.quickCoverAnim = null;
    this.quickPanelEl.classList.remove('is-width-animating');
    this.quickBody.style.height = '';
    this.quickBody.style.overflow = '';
  }

  private closeQuick(): void {
    if (!this.quickPanelOpen) return;
    this.quickPanelOpen = false;
    this.quickScope.dispose();
    this.quickSwitchRefreshers = [];
    // 收起时立刻停止「下载」页与「投送」页的后台刷新/扫描。
    this.downloadQuickView?.deactivate();
    this.deactivatePluginQuickTab();
    const panel = this.quickPanelEl;
    const root = this.quickRoot;
    let timer = 0;
    const onEnd = (event: AnimationEvent): void => {
      if (event.target !== panel) return;
      finish();
    };
    const finish = (): void => {
      window.clearTimeout(timer);
      panel.removeEventListener('animationend', onEnd);
      if (this.quickCloseCleanup === finish) this.quickCloseCleanup = null;
      root.classList.remove('is-open', 'is-closing');
      this.cancelQuickLayout();
      this.quickBodyInner.replaceChildren();
    };
    // 播放「收起」动画（比展开快一截），播完再把面板收进 display:none
    this.quickCloseCleanup = finish;
    panel.addEventListener('animationend', onEnd);
    timer = window.setTimeout(finish, 240);
    root.classList.add('is-closing');
    this.deactivatePluginQuickTab();
  }

  private paintQuickMode(mode: PlayerState['mode']): void {
    this.quickModeBtn.textContent = '';
    this.quickModeBtn.append(
      icon(mode === 'single' ? 'repeatOne' : mode === 'shuffle' ? 'shuffle' : 'repeat', 15),
      h('span', { text: mode === 'single' ? '单曲循环' : mode === 'shuffle' ? '随机播放' : '列表循环' }),
    );
  }

  private openUpNext(): void {
    if (this.upnextOpen) return;
    this.upnextOpen = true;
    this.upnextRoot.classList.add('is-open');
    this.renderUpNextList(true);
  }

  private closeUpNext(): void {
    if (!this.upnextOpen) return;
    this.upnextOpen = false;
    this.upnextRoot.classList.remove('is-open');
  }

  /**
   * 待播行的「BPM · 调性」标签。已分析过的歌同步就有（节拍器/接歌分析共享同一份缓存）；
   * 没分析过的进后台队列逐首补 —— 串行、只在下拉面板打开时入队、失败本会话不再重试。
   */
  private tempoLabel(track: OnlineTrack): string {
    const hit = cachedAnalysis(track);
    if (hit) return this.formatTempo(hit);
    return this.upnextTempo.get(analysisKey(track)) ?? '';
  }

  private formatTempo(result: AnalysisResult): string {
    const bpm = Math.round(result.analysis?.bpm ?? 0);
    const camelot = (result.analysis?.camelot ?? '').trim();
    const mode = (result.analysis?.keyMode ?? '').trim();
    const parts: string[] = [];
    if (bpm > 0) parts.push(`${bpm} BPM`);
    if (camelot) parts.push(camelot);
    else if (mode) parts.push(mode);
    return parts.join(' · ');
  }

  /** 把某一行登记到键上：标签算完后统一回填（不依赖创建顺序）。 */
  private registerTempoRow(track: OnlineTrack, el: HTMLElement): void {
    const key = analysisKey(track);
    let set = this.tempoEls.get(key);
    if (!set) {
      set = new Set();
      this.tempoEls.set(key, set);
    }
    set.add(el);
  }

  private paintTempo(key: string): void {
    const set = this.tempoEls.get(key);
    if (!set) return;
    const label = this.upnextTempo.get(key) ?? '';
    for (const el of set) {
      if (!el.isConnected) {
        set.delete(el);
        continue;
      }
      if (!el.textContent || el.textContent !== label) el.textContent = label;
    }
  }

  /**
   * 队列里还没分析过的歌全部入队。跑在后台：一次只分析一首（宿主取流 + 解码 + STFT），
   * 结果落进 `upnextTempo` 后只更新对应那几行文字，不重绘列表、不打断播放。
   */
  private queueTempoAnalysis(tracks: OnlineTrack[]): void {
    for (const track of tracks) {
      const key = analysisKey(track);
      if (this.upnextTempo.has(key) || cachedAnalysis(track)) continue;
      if (this.tempoFailed.has(key) || this.tempoPending.has(key)) continue;
      this.tempoPending.add(key);
      this.tempoQueue.push(track);
    }
    void this.pumpTempoQueue();
  }

  /**
   * 分析是宿主侧的重活，但请求本身可能卡住（上游流不结束、解码器退化）。
   * 给它一个上限，超时就当这首失败 —— 绝不能让 AutoMix 或队列补齐永久停在「分析中…」。
   */
  private withTimeout<T>(task: Promise<T>, ms: number): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const timer = window.setTimeout(() => reject(new Error('analysis-timeout')), ms);
      task.then(
        (value) => {
          window.clearTimeout(timer);
          resolve(value);
        },
        (error: unknown) => {
          window.clearTimeout(timer);
          reject(error);
        },
      );
    });
  }

  /**
   * 过渡进行中不要开新的分析：宿主解码与取流会和正在响的两路抢 CPU/带宽，
   * 表现就是「换歌那一下卡」。等它结束（最多等 10 s，超时就不等了，别把人卡死）。
   */
  private async waitCrossfadeIdle(): Promise<void> {
    const deadline = Date.now() + 10_000;
    while (crossfadeLiveSnapshot().phase === 'fading' && Date.now() < deadline) {
      await new Promise<void>((resolve) => window.setTimeout(resolve, 300));
    }
  }

  private async pumpTempoQueue(): Promise<void> {
    if (this.tempoCurrentKey) return;
    // AutoMix 点击后会自己串行补分析，这里让路，避免两路同时解码。
    if (this.mixPreparing) return;
    let track = this.tempoQueue.shift();
    while (track) {
      const key = analysisKey(track);
      const cached = cachedAnalysis(track);
      if (cached) {
        this.upnextTempo.set(key, this.formatTempo(cached));
        this.tempoPending.delete(key);
        this.paintTempo(key);
        track = this.tempoQueue.shift();
        continue;
      }
      if (this.tempoFailed.has(key) || this.upnextTempo.has(key)) {
        this.tempoPending.delete(key);
        track = this.tempoQueue.shift();
        continue;
      }
      await this.waitCrossfadeIdle();
      this.tempoCurrentKey = key;
      this.paintTempo(key);
      try {
        const result = await this.withTimeout(analyzeTrack(track), ANALYSIS_TIMEOUT_MS);
        const label = this.formatTempo(result);
        if (label) this.upnextTempo.set(key, label);
        else this.tempoFailed.add(key);
        if (localStorage.getItem('zilux2.dev.queuedebug') === '1') {
          console.info(`[upnext] analyze ${key} -> "${label}"`);
        }
      } catch (error) {
        // 不可播放 / 平台拒绝 / 解码失败：本会话不再重试，撤掉占位。
        this.tempoFailed.add(key);
        if (localStorage.getItem('zilux2.dev.queuedebug') === '1') {
          console.info(`[upnext] analyze ${key} failed: ${(error as Error)?.message ?? error}`);
        }
      } finally {
        this.tempoCurrentKey = '';
        this.tempoPending.delete(key);
        this.paintTempo(key);
      }
      track = this.tempoQueue.shift();
    }
  }

  /** 占位文案：正在分析的那首写「分析中…」，其余排队中的写「排队中…」。 */
  private tempoPlaceholder(track: OnlineTrack): string {
    const key = analysisKey(track);
    if (this.tempoFailed.has(key)) return '';
    if (this.tempoCurrentKey === key) return '分析中…';
    if (this.tempoPending.has(key)) return '排队中…';
    return '';
  }

  private renderUpNextList(force = false): void {
    const state = playerState();
    // 随机播放没有固定顺序：从「真正会播的下一首」开始轮转展示，列表第一行永远等于小卡上的下一首。
    const planned = state.mode === 'single' ? null : peekUpcoming();
    const entries: Array<{ index: number; track: OnlineTrack }> = [];
    if (state.mode === 'shuffle' && planned && state.queue.length > 1) {
      const total = state.queue.length;
      for (let step = 0; step < total; step += 1) {
        const index = (planned.index + step) % total;
        if (index === state.index) continue;
        const track = state.queue[index];
        if (track) entries.push({ index, track });
      }
    } else {
      state.queue.slice(state.index + 1).forEach((track, offset) => entries.push({ index: state.index + 1 + offset, track }));
    }
    const listKey = `${state.index}|${state.mode}|${planned?.index ?? -1}|${entries.map((item) => `${item.track.source}:${item.track.id}`).join(',')}`;
    if (!force && listKey === this.upnextListKey) return;
    this.upnextListKey = listKey;
    this.upnextList.textContent = '';
    if (state.mode === 'single') {
      this.upnextList.append(h('li', { class: 'upnext-empty upnext-single', text: '单曲循环中 · 下一首仍是当前曲目' }));
    }
    if (entries.length === 0) {
      if (state.mode !== 'single') {
        this.upnextList.append(h('li', { class: 'upnext-empty', text: '队列里没有下一首了' }));
      }
      return;
    }
    entries.forEach(({ index, track }, offset) => {
      // 待播行的操作：上移 / 下移 / 移出队列（跳过）。点击不会触发行的选中与双击播放。
      const upBtn = h('button', { class: 'upnext-act', title: '上移', 'aria-label': '上移' }, icon('chevronUp', 14));
      const downBtn = h('button', { class: 'upnext-act', title: '下移', 'aria-label': '下移' }, icon('chevronDown', 14));
      const removeBtn = h('button', { class: 'upnext-act is-remove', title: '跳过这首（移出队列）', 'aria-label': '跳过这首' }, icon('trash', 14));
      (upBtn as HTMLButtonElement).disabled = offset === 0;
      (downBtn as HTMLButtonElement).disabled = offset === entries.length - 1;
      for (const btn of [upBtn, downBtn, removeBtn]) {
        btn.addEventListener('pointerdown', (event) => event.stopPropagation());
        btn.addEventListener('click', (event) => {
          event.stopPropagation();
        });
      }
      upBtn.addEventListener('click', () => moveQueueItem(index, index - 1));
      downBtn.addEventListener('click', () => moveQueueItem(index, index + 1));
      removeBtn.addEventListener('click', () => removeQueueItem(index));
      const facts = h('div', {
        class: 'upnext-facts',
        'data-qa': 'upnext-facts',
        // 有缓存直接显示；没有的等后台分析，先给「排队中…/分析中…」占位。
        text: this.tempoLabel(track) || this.tempoPlaceholder(track),
      });
      this.registerTempoRow(track, facts);
      const row = h(
        'li',
        { class: 'upnext-row' },
        h('img', { class: 'upnext-cover', src: onlineArtwork(track, 120), alt: '' }),
        h(
          'div',
          { class: 'upnext-row-meta' },
          h('div', { class: 'upnext-title', text: track.title }),
          artistLine('div', 'upnext-artist', track),
        ),
        // BPM / 调性放在行右侧的空白处（歌名与序号之间），不挤压两行标题。
        facts,
        h('div', { class: 'upnext-actions' }, upBtn, downBtn, removeBtn),
        h('span', { class: 'upnext-index', text: String(offset + 1) }),
      );
      // 分析队列在整轮渲染结束后统一入队（见下方 queueTempoAnalysis），避免每行各起一条链。
      // 拖拽排序：整行可拖，按指针落在目标行上半/下半决定插到其前/后。
      row.draggable = true;
      row.dataset.queueIndex = String(index);
      row.addEventListener('dragstart', (event) => {
        this.upnextDragFrom = index;
        row.classList.add('is-dragging');
        if (event.dataTransfer) {
          event.dataTransfer.setData('text/plain', String(index));
          event.dataTransfer.effectAllowed = 'move';
        }
      });
      row.addEventListener('dragend', () => {
        this.upnextDragFrom = -1;
        row.classList.remove('is-dragging');
        this.clearUpnextDropMarks();
      });
      row.addEventListener('dragover', (event) => {
        if (this.upnextDragFrom < 0) return;
        event.preventDefault();
        if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
        const rect = row.getBoundingClientRect();
        const after = event.clientY > rect.top + rect.height / 2;
        this.clearUpnextDropMarks();
        row.classList.add(after ? 'is-drop-after' : 'is-drop-before');
      });
      row.addEventListener('drop', (event) => {
        if (this.upnextDragFrom < 0) return;
        event.preventDefault();
        event.stopPropagation();
        const rect = row.getBoundingClientRect();
        const after = event.clientY > rect.top + rect.height / 2;
        this.commitUpnextDrop(after ? index + 1 : index);
      });
      row.addEventListener('click', () => {
        for (const item of Array.from(this.upnextList.children)) item.classList.remove('is-selected');
        row.classList.add('is-selected');
      });      row.addEventListener('dblclick', () => {
        playAt(index);
        this.closeUpNext();
      });
      this.upnextList.append(row);
    });
    this.queueTempoAnalysis(entries.map((item) => item.track));
  }

  /** 清掉待播队列的拖拽落点提示（行上的前/后标记 + 列表尾标记）。 */
  private clearUpnextDropMarks(): void {
    this.upnextList.classList.remove('is-drop-tail');
    for (const row of Array.from(this.upnextList.children)) {
      row.classList.remove('is-drop-before', 'is-drop-after');
    }
  }

  /**
   * 结束一次待播队列拖拽。insertion 是「移除前坐标」中的插入点（0..queue.length），
   * 换算成 moveQueueItem(from, to) 的 to（移除后坐标）后交给播放器执行。
   */
  private commitUpnextDrop(insertion: number): void {
    const from = this.upnextDragFrom;
    this.upnextDragFrom = -1;
    this.clearUpnextDropMarks();
    if (from < 0) return;
    const queue = playerState().queue;
    let to = Math.max(0, Math.min(insertion, queue.length));
    if (from < to) to -= 1;
    to = Math.max(0, Math.min(to, queue.length - 1));
    if (to === from) return;
    moveQueueItem(from, to);
  }

  private syncUpNext(state: PlayerState): void {
    // 下一首以「真正会播放的那一首」为准：shuffle 的随机结果在准备阶段固定，
    // 不能再用 queue[index + 1]（那只是队列里的下一行，随机播放时和实际下一首不一致）。
    // 单曲循环时没有“下一首”，但不该把待播队列收掉：卡片改成显示当前曲目，
    // 队列里的过渡行显示「单曲循环中」，这样用户切循环模式不会突然丢面板。
    const single = state.mode === 'single';
    const planned = single ? null : peekUpcoming();
    const upcoming = single ? state.track : planned?.track ?? null;
    const visible = state.track !== null && upcoming !== null;
    this.upnextRoot.classList.toggle('is-hidden', !visible);
    if (this.upnextKicker) this.upnextKicker.textContent = single ? '单曲循环' : '下一首';
    if (!visible || upcoming === null) {
      this.upNextKey = '';
      this.closeUpNext();
      this.syncUpNextTransition(state);
      return;
    }
    // 同一首下一曲不要在每次 player tick 都重设封面/文字：src 重设会重新解码，
    // textContent 重设会重建文本节点，卡片页上每次都是一次样式失效。
    const nextKey = `${upcoming.source}:${upcoming.id}|${upcoming.title}|${upcoming.artist || ''}|${onlineArtwork(upcoming, 120)}`;
    if (nextKey !== this.upNextKey) {
      this.upNextKey = nextKey;
      this.upnextCover.src = onlineArtwork(upcoming, 120);
      this.upnextTitle.textContent = upcoming.title;
      paintArtistLine(this.upnextArtist, upcoming);
    }
    this.syncUpNextTransition(state);
    if (this.upnextOpen) this.renderUpNextList();
  }

  /** 按播放模式刷新循环按钮的图标、标题与激活态。 */
  /** 统一设置音量：滑条 / 滚轮 / 快捷面板都走这里。 */
  private applyVolumeValue(raw: number): void {
    const percent = Math.min(100, Math.max(0, Math.round(raw)));
    this.volumeInput.value = String(percent);
    const value = percent / 100;
    setVolume(value);
    patchSettings({ playback: { volume: value } });
    this.paintVolumeIcon(percent);
    reportAppVolume(percent, percent === 0);
  }

  /**
   * 睡眠定时到点：先按设置做音量渐弱（不写入设置，结束恢复原音量），
   * 再暂停，最后执行「暂停 / 最小化 / 退出」。
   */
  private async handleSleepTimerFired(): Promise<void> {
    const settings = getSettings().playback;
    const fadeSeconds = Math.max(0, Math.min(60, Math.round(settings.sleepFadeSeconds ?? 15)));
    const action = settings.sleepAction ?? 'pause';
    const wasPlaying = playerState().playing;
    if (wasPlaying && fadeSeconds > 0) {
      const from = playerState().volume;
      this.sleepFadeVolume = from;
      const token = ++this.sleepFadeToken;
      const steps = Math.max(1, Math.round(fadeSeconds * 10));
      for (let step = 1; step <= steps; step += 1) {
        if (token !== this.sleepFadeToken) return;
        setVolume(from * (1 - step / steps));
        await new Promise((resolve) => window.setTimeout(resolve, (fadeSeconds * 1000) / steps));
      }
      if (token !== this.sleepFadeToken) return;
    }
    if (playerState().playing) toggle();
    // 暂停完成后再恢复原音量：先恢复再暂停会在渐弱末尾出现一瞬间满音量的突跳。
    if (this.sleepFadeVolume !== null) {
      const restore = this.sleepFadeVolume;
      this.sleepFadeVolume = null;
      setVolume(restore);
    }
    if (action === 'minimize') {
      host.minimize();
      toast('睡眠定时已到，已暂停并最小化');
    } else if (action === 'exit') {
      toast('睡眠定时已到，正在退出');
      window.setTimeout(() => host.close(), 400);
    } else {
      toast('睡眠定时已到，已暂停播放');
    }
  }

  private paintVolumeIcon(percent: number): void {
    if (!this.volumeIcon) return;
    const muted = percent <= 0;
    this.volumeShownPct = Math.round(percent);
    if (this.volumeFill) {
      this.volumeFill.style.transform = `scaleX(${(Math.min(100, Math.max(0, percent)) / 100).toFixed(3)})`;
    }
    if (this.volumeValue) this.volumeValue.textContent = `${Math.round(percent)}%`;
    this.volumeIcon.textContent = '';
    this.volumeIcon.append(icon(muted ? 'volumeMuted' : 'volume', 16));
    this.volumeIcon.classList.toggle('is-muted', muted);
    const wrap = this.volumeIcon.parentElement;
    if (wrap) wrap.title = muted ? '已静音 · 滚轮调节音量' : `音量 ${percent}% · 滚轮调节`;
  }

  private modeLabel(mode: PlayerState['mode']): string {
    return mode === 'list' ? '列表循环' : mode === 'single' ? '单曲循环' : '随机播放';
  }

  private paintModeBtn(mode: PlayerState['mode']): void {
    // syncPlayer 每帧都会调到这里；模式没变时不要重建 SVG 和 class。
    const modeKey = `${mode}:${this.smartMixActive}`;
    if (modeKey === this.pbModeKey) return;
    this.pbModeKey = modeKey;
    this.pbModeBtn.textContent = '';
    if (this.smartMixActive) {
      this.pbModeBtn.append(icon('smartmix', 17));
      this.pbModeBtn.title = `AutoMix（临时）· 播放其他歌单或手动选歌后恢复${this.modeLabel(this.smartMixPrevMode)}`;
      this.pbModeBtn.classList.add('is-active', 'is-smart');
      this.pbModeBtn.dataset.mode = 'smartmix';
      return;
    }
    this.pbModeBtn.classList.remove('is-smart');
    this.pbModeBtn.append(icon(mode === 'single' ? 'repeatOne' : mode === 'shuffle' ? 'shuffle' : 'repeat', 17));
    this.pbModeBtn.title =
      mode === 'list' ? '列表循环（点击切换）' : mode === 'single' ? '单曲循环（点击切换）' : '随机播放（点击切换）';
    this.pbModeBtn.classList.toggle('is-active', mode !== 'list');
    this.pbModeBtn.dataset.mode = mode;
  }

  private cycleStemMode(): void {
    const order: Array<'off' | 'instrumental' | 'vocals'> = ['off', 'instrumental', 'vocals'];
    const next = order[(order.indexOf(this.stemMode) + 1) % order.length];
    this.setStemMode(next, true);
  }

  /** 懒建进度卡：模型下载失败时点「重试」会重新走一次分离流程。 */
  private progressDock(): ProgressDock {
    if (!this.stemDock) {
      this.stemDock = new ProgressDock({
        onRetry: (id) => {
          if (id === 'model' || id === 'stem') void this.refreshStemPlayback(true);
        },
      });
    }
    return this.stemDock;
  }

  /** 模型下载状态 → 进度卡（网速做 0.35 权重的指数平滑，数字不至于乱跳）。 */

  private onStemWindowEvent(phase: 'start' | 'done' | 'fail', windowIndex: number): void {
    window.clearTimeout(this.stemProgressTimer);
    if (phase === 'start') {
      this.stemProgressWindow = windowIndex;
      this.stemProgressAt = performance.now();
      return;
    }
    if (phase === 'done') this.stemProgressDone += 1;
    // 一窗算完/失败后稍等一下：宿主是串行的，下一窗通常紧接着开始；没有就收卡。
    this.stemProgressTimer = window.setTimeout(() => {
      this.stemProgressWindow = -1;
      this.progressDock().clearTask('stem');
    }, 900);
  }

  /**
   * 把这一次过渡实际用的东西翻成人话。
   *
   * 以前只报「进阶形态 + 低频换手 + 人声对齐」三档，实际调度里还有：styleKit 选中的具体手法
   * （16 种）、变速/反向对齐、A 尾或 B 前奏的循环桥接、回声尾巴、混响收尾、尾段渐隐补回、
   * 质量兜底。这些字段都在 `crossfadeLiveSnapshot()` 里，这里按「手法 → 长度 → 速度 →
   * 低频 → 人声 → 尾巴」挑最多 6 项拼成一到两行，卡片放不下会自然截断。
   */
  private mixMoveLabel(): string {
    const live = crossfadeLiveSnapshot();
    const formText: Record<string, string> = {
      cut: '直接切',
      fade: '等功率交叉',
      warp: '速度对齐',
      loopBridge: '循环桥接',
      doubleDrop: '双段落点',
    };
    const parts: string[] = [];
    if (live.technique?.id) {
      // 手法卡要的是短名；`technique.label` 是整段 why，留着做 tooltip 用。
      parts.push(styleLabel(live.technique.id));
    } else if (live.style === 'am' && live.form) {
      parts.push(`进阶混音 · ${formText[live.form] ?? live.form}`);
    } else {
      parts.push(live.style === 'cut' ? '硬切' : '等功率交叠');
    }

    if (live.bridge) {
      const unit = live.bridge.unitBars > 0 ? ` ${live.bridge.unitBars} 小节` : '';
      parts.push(`${live.bridgeKind === 'intro' ? 'B 前奏循环' : 'A 尾循环'}${unit}`);
    }

    const tempo = live.tempo;
    if (tempo) {
      if (tempo.sameTempo) parts.push('同速');
      else {
        const rate = tempo.startRate || tempo.liveRate || 1;
        const pct = Math.abs(rate - 1) * 100;
        if (pct >= 0.3) parts.push(`${rate > 1 ? '提速' : '降速'} ${pct.toFixed(1)}%`);
        if (tempo.inverted) parts.push('反向对齐');
      }
    }

    if (live.style === 'cut') parts.push('无重叠');
    else parts.push(live.handoff ? '低频换手' : '低频交叠');

    const anchor = live.vocalAnchor?.kind;
    if (live.vocalAligned || anchor === 'vocal') parts.push('人声对齐');
    else if (anchor === 'instrumental') parts.push('器乐接缝');
    else if (anchor === 'structure') parts.push('结构接缝');

    // 链路细节：双扫 / 人声避让 / 节拍咬合，这几个是听感上最容易被听出来的动作。
    const sweepA = live.a?.chain?.sweepLpHz;
    const sweepB = live.b?.chain?.sweepHpHz;
    if ((sweepA != null && sweepA < 19_000) || (sweepB != null && sweepB > 24)) parts.push('滤波双扫');
    if (live.duckActive && live.duckEvents > 0) parts.push('人声避让');
    if (live.pllActive) parts.push('节拍咬合');
    if (live.swap && live.swap.introMs >= 900) parts.push(`B 前奏补 ${Math.round(live.swap.introMs / 100) / 10} 秒`);

    // 调性 / BPM 差：不是「手法」，但决定为什么选这个手法。
    const camelotA = live.a?.camelot;
    const camelotB = live.b?.camelot;
    if (camelotA && camelotB && camelotA !== camelotB) parts.push(`调性 ${camelotA}→${camelotB}`);
    if (live.bpmDeltaPct != null && Math.abs(live.bpmDeltaPct) >= 1) {
      parts.push(`BPM 差 ${Math.abs(live.bpmDeltaPct).toFixed(1)}%`);
    }

    if (live.echoLive) {
      const div = live.echoLive.divBeats;
      parts.push(div && div < 1 ? `回声 1/${Math.round(1 / div)} 拍` : '回声尾巴');
    } else if (live.reverb) parts.push('混响收尾');
    else if (live.tailFade) parts.push(`尾段补 ${live.tailFade.maxLiftDb.toFixed(1)} dB`);

    if (live.instSeam) parts.push('结构接缝');
    if (live.aUnfadeDb > 0.5) parts.push(`A 尾补 ${live.aUnfadeDb.toFixed(1)} dB`);
    if (live.quality && !live.quality.pass) parts.push('质量兜底');

    // 选型理由只取第一条、且要短：16 种手法的 why 都在 styleKit 里，这里只解释「为什么是它」。
    const why = live.technique?.reasons?.[0];
    if (why && why.length <= 22) parts.push(why);

    const unique: string[] = [];
    for (const part of parts) {
      if (part && !unique.some((kept) => kept === part || kept.includes(part) || part.includes(kept))) {
        unique.push(part);
      }
    }
    return unique.slice(0, 6).join(' · ');
  }

  /** 手法卡的右侧补充：过渡一共多长（小节优先，算不出给秒）。 */
  private mixMoveMeta(): string {
    const live = crossfadeLiveSnapshot();
    const bars = Math.round(live.totalBars || 0);
    if (bars > 0) return `${bars} 小节`;
    const ms = live.fadeMs || 0;
    return ms > 0 ? `${(ms / 1000).toFixed(1)} 秒` : '';
  }

  /**
   * 手动切歌前调用：不弹「本次切歌」手法卡（4 秒窗口，避免误吞自动过渡）；
   * 设置里关掉「手动切歌过渡」时，再顺手压掉这一次的交叉淡化 → 直接硬切。
   */
  private muteTransitionCard(): void {
    this.transitionMuteUntil = performance.now() + 4000;
  }

  /** 120 ms tick：分离进度 + 切歌过渡（手法 / 剩余秒数 / 进度）都写进同一张卡。 */
  private syncProgressDock(): void {
    const live = crossfadeLiveSnapshot();
    // 六轨准备重新占用左侧卡片：窗口请求/解码要几秒到十几秒，用户需要看见在做什么。
    // 失败时下面另有失败卡；开始下一次准备时清掉上一张失败卡。
    if (live.v3?.prepare?.active && this.v3FailureAt) {
      this.v3FailureAt = 0;
      this.stemDock?.clearTask('v3');
    }
    const v3Prepare = live.v3?.prepare ?? null;
    let v3CardShown = false;
    if (v3Prepare?.active) {
      const model = v3Prepare.model;
      const modelBusy = !!model && (model.state === 'downloading' || model.state === 'verifying');
      const ratio = Math.max(0, Math.min(1, modelBusy && model ? model.ratio : v3Prepare.ratio));
      this.progressDock().setTask({
        id: 'v3',
        title: 'AutoMix分析中',
        stage: modelBusy && model
          ? model.state === 'verifying'
            ? 'AutoMix 模型校验中'
            : 'AutoMix 模型下载中'
          : v3Prepare.stage === 'b'
            ? '准备下一首'
            : v3Prepare.stage === 'a'
              ? '准备本曲'
              : '收尾',
        meta: modelBusy && model && model.total > 0 ? `${formatMib(model.bytes)} / ${formatMib(model.total)}` : '',
        detail: `${Math.round(ratio * 100)}%`,
        ratio,
      });
      v3CardShown = true;
    }
    // 准备刚好做完的那一拍：卡片不要直接消失，先停成「已就绪 · 等待切入」约 1.8 秒。
    const v3Finished = this.v3WasPreparing && !v3Prepare?.active;
    this.v3WasPreparing = !!v3Prepare?.active;
    if (v3Finished && !live.v3Failure) {
      this.v3ReadyUntil = performance.now() + 1800;
    }
    if (!v3CardShown && this.v3ReadyUntil > 0 && performance.now() < this.v3ReadyUntil) {
      this.progressDock().setTask({
        id: 'v3',
        title: 'AutoMix分析中',
        stage: '分析完成 · 等待切入',
        detail: '100%',
        ratio: 1,
      });
      v3CardShown = true;
    } else if (this.v3ReadyUntil > 0 && performance.now() >= this.v3ReadyUntil) {
      this.v3ReadyUntil = 0;
    }

    const v3Failure = live.v3Failure;
    if (v3Failure && v3Failure.at !== this.v3FailureAt) {
      this.v3FailureAt = v3Failure.at;
      this.progressDock().setTask({
        id: 'v3',
        title: 'AutoMix分析中',
        stage: '未就绪 · 已回落标准过渡',
        detail: v3Failure.text,
        ratio: null,
        failed: true,
        retry: false,
      });
      // 失败卡不是常驻提示：6 秒后自己收回，避免一直挡在左下角。
      window.setTimeout(() => this.stemDock?.clearTask('v3'), 6000);
      v3CardShown = true;
    }
    // 既没有进行中的准备、也没有失败：把上一次的六轨卡收掉，别让它停在那里。
    if (!v3CardShown) this.stemDock?.clearTask('v3');
    if (this.stemMode === 'off' && this.stemProgressWindow < 0) {
      this.stemDock?.clearTask('stem');
    }
    if (this.stemProgressWindow >= 0) {
      const elapsed = performance.now() - this.stemProgressAt;
      const dock = this.progressDock();
      dock.setTask({
        id: 'stem',
        title: '人声分离',
        stage: `正在分离第 ${this.stemProgressWindow + 1} 窗`,
        meta: elapsed < 7000 ? `约 ${Math.max(1, Math.ceil((7000 - elapsed) / 1000))} 秒` : '收尾中',
        detail: this.stemProgressDone > 0 ? `已就绪 ${this.stemProgressDone} 窗` : '',
        ratio: Math.min(0.94, elapsed / 7000),
      });
    }
    // 切歌手法卡：从开始淡化一直挂到过渡完成，完成后停 FINISH_HOLD_MS 再收；
    // 手法在开始那一下记下来，途中形态变化不跟着跳字。
    if (crossfadeIsFading()) {
      if (!this.transitionLive) {
        this.transitionLive = true;
        this.transitionLabel = this.mixMoveLabel();
        if (performance.now() < this.transitionMuteUntil) {
          // 手动切歌：不弹手法卡，把窗口用掉，别让它挡住后面的自动过渡。
          this.transitionMuteUntil = 0;
        } else {
          this.progressDock().setTask({
            id: 'transition',
            title: '本次切歌',
            stage: this.transitionLabel,
            meta: this.mixMoveMeta(),
            ratio: 1,
            plain: true,
          });
        }
      }
    } else if (this.transitionLive) {
      this.transitionLive = false;
      this.progressDock().finish('transition', '已完成');
    }
  }

  private setStemMode(mode: 'off' | 'instrumental' | 'vocals', announce: boolean): void {
    if (this.stemMode === mode) return;
    this.stemMode = mode;
    try {
      localStorage.setItem('zilux2.stemMode', mode);
    } catch {
      /* 忽略 */
    }
    this.updateStemButton();
    if (mode === 'off') {
      this.stopStemPlayback(160);
      if (announce) toast('已切回原声');
      return;
    }
    // 等待与进度统一走左下角的进度卡，不再用 toast 报「约需 N 秒」。
    void this.refreshStemPlayback(true);
  }

  private updateModelDownload(status: StemModelStatus): void {
    const dock = this.progressDock();
    const total = status.total ?? 0;
    const bytes = status.bytes ?? 0;
    const now = performance.now();
    if (status.state === 'downloading' && this.modelDlBytes >= 0 && now - this.modelDlAt >= 120 && total > 0) {
      const instant = Math.max(0, ((bytes - this.modelDlBytes) * 1000) / (now - this.modelDlAt));
      this.modelDlSpeed = this.modelDlSpeed > 0 ? this.modelDlSpeed * 0.65 + instant * 0.35 : instant;
    }
    if (status.state !== 'downloading') this.modelDlSpeed = 0;
    this.modelDlBytes = bytes;
    this.modelDlAt = now;

    if (status.state === 'downloading' || status.state === 'verifying') this.modelDlActive = true;
    if (status.state === 'failed') {
      this.modelDlActive = false;
      dock.fail('model', '下载失败');
      return;
    }
    if (status.state === 'ready') {
      // 下载完成后自己收卡：之前这里只改标题，卡片会一直挂在左下角。
      if (this.modelDlActive) {
        this.modelDlActive = false;
        dock.finish('model', '模型已就绪');
        return;
      }
      // 没有下载过就不要为「本来就是 ready」留一张常驻卡。
      dock.clearTask('model');
      return;
    }
    // ready 已在上面处理并收卡，这里只剩 idle / downloading / verifying。
    const ratio = total > 0 ? Math.min(1, bytes / total) : null;
    dock.setTask({
      id: 'model',
      title: '分离模型',
      stage:
        status.state === 'verifying'
          ? '校验中'
          : status.state === 'downloading'
            ? total > 0
              ? `下载中 · ${formatMib(total)}`
              : '下载中'
            : '准备中',
      meta: status.state === 'downloading' && this.modelDlSpeed > 0 ? `${formatMib(this.modelDlSpeed)}/s` : '',
      detail: total > 0 ? `${formatMib(bytes)} / ${formatMib(total)}` : '',
      ratio,
    });
  }

  private updateStemButton(): void {
    const btn = this.pbStemBtn;
    if (!btn) return;
    const active = this.stemMode !== 'off';
    btn.classList.toggle('is-on', active);
    btn.dataset.mode = this.stemMode;
    const label = this.stemMode === 'off' ? '原声' : this.stemMode === 'vocals' ? '人声' : '伴奏';
    const text = btn.querySelector('.pb-stem-label');
    if (text) text.textContent = label;
    btn.title = `人声分离：${label}（点击切换）`;
  }

  private stopStemPlayback(fadeMs = 160): void {
    const handle = this.stemHandle;
    this.stemHandle = null;
    if (!handle) return;
    try {
      handle.stop(fadeMs);
    } catch {
      /* 忽略 */
    }
  }

  /** 按当前播放状态与 stemMode 维持分离播放：暂停/换曲/seek 后自动接续或停用。 */

  /**
   * 提前预热：进阶过渡一旦开始才去分离就晚了（一窗约 7 s）。
   *
   * 2026-12-07 维护者反馈「进推荐式界面用一会，整机鼠标开始拖」。实测本方法每 12 s
   * 就把「当前曲 + 后 3 窗 + 下一首 2 窗」共 5 条 /api/stems 排进宿主队列，宿主在
   * 老调度策略下用 12 条 ABOVE_NORMAL 热线程连续分离，系统 CPU 常驻 55%、输入被挤住。
   *
   * 改成「只在真的要换手之前预热」：
   *   - 只剩 ≤ 45 s 才开始（进阶过渡在曲尾 8~12 s 才起，5 条窗口有这个时间算完）；
   *   - 页面不可见时不预热（后台/最小化时没有换手可看）；
   *   - 正在播放才预热（暂停时把队列塞满纯属白烧 CPU）；
   *   - 同一窗 90 s 内只排一次：宿主单 worker，第一次还在算的时候再排只会拿到 503
   *     （日志里 150 s 内 14 次 /api/stems、一半是 busy），排队重试除了加压什么都不加。
   */
  private warmAdvancedStems(): void {
    try {
      // 只有旧的分轨路径需要预热；v2 零分轨，切到 v2 时不该再花 CPU 去分离。
      if (!wantsStemSwap(readMixTransitionMode())) return;
      if (document.visibilityState !== 'visible') return;
      const state = playerState();
      if (!state.playing) return;
      const element = activeAudioElement();
      const track = state.track;
      if (!track) return;
      const duration = state.durationMs;
      const remainingMs = duration > 0 ? duration - state.positionMs : 0;
      if (duration > 0 && remainingMs > 45_000) return;
      const positionSec = element ? element.currentTime : state.positionMs / 1000;
      this.warmStemOnce(track, positionSec, 2);
      const next = state.queue[state.index + 1];
      if (next && next.id !== track.id) this.warmStemOnce(next, 0, 1);
    } catch {
      // 预热是尽力而为：失败不能影响播放。
    }
  }

  /** 同一 (曲目, 起始窗) 在 90 s 内只让宿主排一次队；跨越到下一个 30 s 窗才算新窗口。 */
  private warmStemOnce(track: OnlineTrack, positionSec: number, ahead: number): void {
    const now = Date.now();
    const base = Math.floor((Number.isFinite(positionSec) ? positionSec : 0) / 30);
    const key = `${track.id}|${base}`;
    const last = this.stemWarmAt.get(key) ?? 0;
    if (now - last < 90_000) return;
    // 顺手清掉过期条目，避免长时间播放后这张表无限长大。
    if (this.stemWarmAt.size > 64) {
      for (const [k, at] of this.stemWarmAt) {
        if (now - at > 600_000) this.stemWarmAt.delete(k);
      }
    }
    this.stemWarmAt.set(key, now);
    prefetchStemWindows(track, positionSec, ahead);
  }

  private async refreshStemPlayback(force = false): Promise<void> {
    if (this.stemMode === 'off') {
      this.stopStemPlayback();
      return;
    }
    if (this.stemBusy) return;
    const state = playerState();
    const track = state.track;
    if (!track || !state.playing) {
      this.stopStemPlayback();
      return;
    }
    if (this.stemHandle?.active) {
      this.stemHandle.setMode(this.stemMode);
      return;
    }
    this.stopStemPlayback(0);
    const element = activeAudioElement();
    if (!element || !Number.isFinite(element.currentTime)) return;
    this.stemBusy = true;
    let attached: StemModeHandle | null = null;
    try {
      // 安装包不带分离模型：首次切换时请宿主按需下载（约 130 MB），下载期间保持原声。
      // 进度走左下角的常驻卡片（网速/进度/已下载量），不用 toast 刷屏。
      const ready = await ensureStemModel((status) => this.updateModelDownload(status));
      if (!ready) {
        this.progressDock().fail('model', '下载失败');
        return;
      }
      this.progressDock().finish('model', '模型已就绪');
      // 先把当前窗与下一窗排进宿主队列，跨窗时才不用干等一整窗。
      prefetchStemWindows(track, element.currentTime, 2);
      const handle = await startStemMode({
        element,
        track,
        positionSec: element.currentTime,
        mode: this.stemMode,
        onDetached: (reason) => {
          if (attached && this.stemHandle === attached) this.stemHandle = null;
          if (reason === 'seek' || reason === 'error') {
            window.setTimeout(() => {
              void this.refreshStemPlayback();
            }, reason === 'seek' ? 320 : 1200);
          }
        },
      });
      if (!handle) {
        if (force) toast('人声分离暂不可用，已保持原声');
        return;
      }
      attached = handle;
      const modeNow = this.stemMode as 'off' | StemPlaybackMode;
      if (modeNow === 'off') {
        handle.stop(0);
        return;
      }
      this.stemHandle = handle;
      handle.setMode(modeNow);
    } catch {
      if (force) toast('人声分离失败，已保持原声');
    } finally {
      this.stemBusy = false;
    }
  }

  private setLyricsChromeHidden(hidden: boolean): void {
    this.lyrics?.root.classList.toggle('is-chrome-hidden', hidden);
  }

  /** 立刻显示整组底部控件（播放条、下一首卡、队列按钮），并清掉空闲隐藏计时。 */
  private revealPlayerbar(): void {
    if (!this.playerbarWrap) return;
    if (this.playerbarAutoHideTimer) {
      window.clearTimeout(this.playerbarAutoHideTimer);
      this.playerbarAutoHideTimer = 0;
    }
    this.playerbarWrap.classList.remove('is-auto-hidden');
    this.setLyricsChromeHidden(false);
    // 兼容旧版本留下的单条隐藏类，避免更新后播放条仍停在屏外。
    this.playerbar.classList.remove('is-hidden');
  }

  /** 只在「歌词页开着 + 非默认歌词效果 + 有歌」时安排整组底部控件空闲隐藏。 */
  private schedulePlayerbarAutoHide(): void {
    if (!this.playerbarWrap) return;
    // 导览正指着播放条时别把它收走。
    if (document.querySelector('.guide-layer')) return;
    if (this.playerbarAutoHideTimer) {
      window.clearTimeout(this.playerbarAutoHideTimer);
      this.playerbarAutoHideTimer = 0;
    }
    const active = !!this.lyrics && lyricsLumiereMode() !== 'off' && !!playerState().track;
    if (!active) {
      this.playerbarWrap.classList.remove('is-auto-hidden');
      this.setLyricsChromeHidden(false);
      return;
    }
    this.playerbarAutoHideTimer = window.setTimeout(() => {
      this.playerbarAutoHideTimer = 0;
      if (!this.lyrics || lyricsLumiereMode() === 'off' || !playerState().track) {
        this.playerbarWrap.classList.remove('is-auto-hidden');
        this.setLyricsChromeHidden(false);
        return;
      }
      // 指针停在整组任意控件（含下一首卡、队列按钮）上，或键盘焦点还在里面时先不收。
      const hovered = [this.playerbar, this.upnextRoot, this.quickRoot]
        .some((el) => !!el && el.matches(':hover'));
      const focused = this.playerbarWrap.contains(document.activeElement);
      if (hovered || focused) return;
      this.playerbarWrap.classList.add('is-auto-hidden');
      this.setLyricsChromeHidden(true);
    }, 2400);
  }

  /** 效果档位或歌词页状态变化后，重新判断自动隐藏。 */
  private syncPlayerbarAutoHide(): void {
    this.revealPlayerbar();
    this.schedulePlayerbarAutoHide();
  }

  private syncPlayer(state: PlayerState): void {
    // 音量显示跟随播放器真实状态（启动、恢复会话、静音、外部同步），
    // 不再只在用户拖动滑条或滚轮之后才刷新填充条和百分比数字。
    const shownVolumePct = Math.round(Math.max(0, Math.min(1, Number.isFinite(state.volume) ? state.volume : 0)) * 100);
    if (shownVolumePct !== this.volumeShownPct && this.volumeInput && this.volumeIcon) {
      this.volumeInput.value = String(shownVolumePct);
      this.paintVolumeIcon(shownVolumePct);
    }
    const track = state.track;
    if (!track) {
      this.pbProgressPlaying = false;
      if (this.pbProgressRaf) cancelAnimationFrame(this.pbProgressRaf);
      this.pbProgressRaf = 0;
      this.root.classList.remove('is-app-bg');
      this.revealPlayerbar();
      this.playerbar.classList.add('is-idle');
      this.pbTrackKey = '';
      this.pbTitle.textContent = '未在播放';
      this.syncPlayerbarCollapsedWidth();
      this.pbArtist.textContent = '点一首歌开始播放';
      this.pbSource.textContent = '';
      this.pbPlayBtn.textContent = '';
      this.pbPlayBtn.append(icon('playMain', 20));
      this.pbFill.style.transform = 'scaleX(0)';
      this.pbLoaded.style.transform = 'scaleX(0)';
      this.pbLoadedRatio = 0;
      this.pbLoadedPct = -1;
      this.pbTrackEl.title = '点击或拖动跳转';
      this.pbCurText = '00:00';
      this.pbDurText = '00:00';
      this.pbCur.textContent = this.pbCurText;
      this.pbDur.textContent = this.pbDurText;
      this.pbMiniTime.textContent = '0:00 / 0:00';
      this.pbMiniNext.textContent = '';
      this.pbMiniNext.classList.add('is-empty');
      this.pbClimaxKey = '';
      this.pbClimaxRange = null;
      this.pbMarksKey = '';
      this.paintProgressMarks(null);
      this.pbLikeBtn.textContent = '';
      this.pbLikeBtn.append(icon('heart'));
      this.pbLikeBtn.classList.remove('is-liked');
      this.paintModeBtn(state.mode);
    this.syncQuickBody();
      this.upnextRoot.classList.add('is-hidden');
      this.syncSeamlessHint(state);
      return;
    }
    this.playerbar.classList.remove('is-idle');
    const platform = sourceMeta(track.source)?.short ?? track.source;
    if (this.pbSource.textContent !== platform) this.pbSource.textContent = platform;
    if (this.pbSource.dataset.source !== track.source) this.pbSource.dataset.source = track.source;
    this.paintStreamQuality();
    const trackKey = `${track.source}:${track.id}`;
    const trackChanged = trackKey !== this.pbTrackKey;
    if (trackChanged) {
      if (this.pbTrackKey !== '') this.captureTrackGhosts();
      this.pbTrackKey = trackKey;
      // 换歌立刻把这首歌置顶到首页的「最近播放」，不等重新加载首页
      if (state.playing) this.noteRecentPlay(track);
      // 只在换歌时改封面，并清掉上一首的兜底/重试标记。
      // 若每次状态同步都重设 src，失败的封面会不断重试、表现为疯狂闪烁。
      delete this.pbCover.dataset.coverFallback;
      this.pbCover.src = onlineArtwork(track, 300);
      this.paintAppBg(track);
      if (!track.cover) {
        // 本地曲目常没有内嵌封面：去线上按歌名/歌手找一张
        void lookupCover(track).then((found) => {
          if (!found) return;
          track.cover = found;
          const now = playerState().track;
          if (!now || `${now.source}:${now.id}` !== trackKey) return;
          this.pbCover.src = onlineArtwork(track, 300);
          if (this.appBgMode !== 'none') this.paintAppBg(track);
          if (this.upnextCover && this.upnextTitle && this.upnextTitle.textContent) {
            const next = playerState().queue[playerState().index + 1];
            if (next && `${next.source}:${next.id}` === trackKey) this.upnextCover.src = onlineArtwork(next, 120);
          }
          if (this.quickPanelOpen) this.paintQuickNow();
        });
      }
      // 换歌即预载当前平台歌词，并在后台匹配其它平台的逐字歌词。
      void primeLyrics(track);
      this.loadClimax(track);
      refreshLoudness(track);
    }
    if (trackChanged || this.pbTitle.textContent !== track.title) {
      this.pbTitle.textContent = track.title;
      this.syncPlayerbarCollapsedWidth();
    }
    this.pbArtist.textContent = track.artist || '未知歌手';
    if (trackChanged) this.syncMiniWidth();
    if (trackChanged) this.playTrackEnter();
    if (trackChanged) this.refreshWallShortcuts();
    if (trackChanged || this.pbPlayBtn.dataset.playing !== String(state.playing)) {
      this.pbPlayBtn.dataset.playing = String(state.playing);
      this.pbPlayBtn.replaceChildren(icon(state.playing ? 'pauseMain' : 'playMain', 20));
    }
    this.syncPlaybackProgress(state);
    // 加载底色：已缓冲到的位置；比播放进度短就说明网络/读取跟不上。
    const loadedRatio =
      state.durationMs > 0 ? Math.min(1, Math.max(0, state.loadedMs / state.durationMs)) : 0;
    const loadedFill = Math.round(loadedRatio * 1000) / 1000;
    if (loadedFill !== this.pbLoadedRatio) {
      this.pbLoadedRatio = loadedFill;
      this.pbLoaded.style.transform = `scaleX(${loadedFill})`;
    }
    const loadedPct = Math.round(loadedRatio * 100);
    if (loadedPct !== this.pbLoadedPct) {
      this.pbLoadedPct = loadedPct;
      this.pbTrackEl.title = `点击或拖动跳转 · 已加载 ${loadedPct}%`;
    }
    this.paintProgressMarks(state);
    const curText = fmtTime(state.positionMs);
    if (curText !== this.pbCurText) {
      this.pbCurText = curText;
      this.pbCur.textContent = curText;
    }
    const durText = fmtTime(state.durationMs);
    if (durText !== this.pbDurText) {
      this.pbDurText = durText;
      this.pbDur.textContent = durText;
    }
    this.paintMiniMeta(state);
    const likedChanged = this.pbLikeBtn.classList.contains('is-liked') !== state.liked;
    if (trackChanged || likedChanged) {
      this.pbLikeBtn.replaceChildren(icon(state.liked ? 'heartFill' : 'heart'));
    }
    this.pbLikeBtn.classList.toggle('is-liked', state.liked);
    this.paintModeBtn(state.mode);
    this.syncQuickBody();
    // 新节点在创建时读播放状态，进度推送无需扫描整面墙。
    if (trackChanged || likedChanged) this.syncWallPlayer(track, state.liked);
    this.syncUpNext(state);
    this.upNextToast?.update(state);
    this.syncSeamlessHint(state);
    this.syncUpNextTransition(state);
  }

  private syncWallPlayer(track: OnlineTrack, liked: boolean): void {
    // 墙面高亮当前曲。
    // 不能用「节点下标 → this.wall.tracks 下标」：搜索/筛选激活时渲染的是子集，
    // 下标会错位，结果是高亮和心形落到别的歌上（搜过一轮再播放最明显）。
    // 每个节点都带 data-track-key（`source:id`），直接按它比对。
    const currentKey = `${track.source}:${track.id}`;
    const posters = this.wallHost.querySelectorAll<HTMLElement>('.poster[data-track-key]');
    posters.forEach((poster) => {
      poster.classList.toggle('is-playing', poster.dataset.trackKey === currentKey);
    });
    // 搜索结果行：高亮当前曲 + 同步收藏状态（切歌/收藏后即时刷新）
    const rows = this.wallHost.querySelectorAll<HTMLElement>('.track-row[data-track-key]');
    rows.forEach((row) => {
      const same = row.dataset.trackKey === currentKey;
      row.classList.toggle('is-current', same);
      if (!same) return;
      if (track.source === 'local') return;
      const button = row.querySelector<HTMLButtonElement>('.track-like');
      if (button) this.applyLikeVisual(track, liked, button);
    });
  }

  /** 播放状态仍由播放器定时器维护；用帧循环补足两次状态同步之间的进度。 */
  private syncPlaybackProgress(state: PlayerState): void {
    this.pbProgressAnchorMs = Math.max(0, state.positionMs);
    this.pbProgressAnchorAt = performance.now();
    this.pbProgressDurationMs = Math.max(0, state.durationMs);
    this.pbProgressRate = Number.isFinite(state.rate) && state.rate > 0 ? state.rate : 1;
    this.pbProgressPlaying = state.playing && this.pbProgressDurationMs > 0;

    if (!this.pbProgressPlaying) {
      if (this.pbProgressRaf) cancelAnimationFrame(this.pbProgressRaf);
      this.pbProgressRaf = 0;
      this.paintPlaybackProgress(this.pbProgressAnchorMs);
      return;
    }
    if (!this.pbProgressRaf) this.pbProgressRaf = requestAnimationFrame(this.paintPlaybackProgressFrame);
  }

  private paintPlaybackProgress(positionMs: number): void {
    const ratio = this.pbProgressDurationMs > 0
      ? Math.min(1, Math.max(0, positionMs / this.pbProgressDurationMs))
      : 0;
    // 填充条按 1/4000 量化再写：进度条最宽也就 400px 上下，1/4000 之一步长 ≈ 0.1px，
    // 肉眼完全看不出来，但原来 toFixed(6) 在 200Hz rAF 下每一帧都会变——一秒钟要写 190 次
    // 内联样式，而播放条是 backdrop-filter 元素，每写一次就要重算一次全条模糊。
    // 量化后正常情况下约 20 次/秒，跟手程度不变。
    const quantized = Math.round(ratio * 4000) / 4000;
    const transform = `scaleX(${quantized.toFixed(4)})`;
    if (this.pbFill.style.transform !== transform) this.pbFill.style.transform = transform;
  }

  private paintPlaybackProgressFrame = (now: number): void => {
    this.pbProgressRaf = 0;
    if (!this.pbProgressPlaying) return;
    const elapsed = Math.max(0, now - this.pbProgressAnchorAt) * this.pbProgressRate;
    const position = Math.min(this.pbProgressDurationMs, this.pbProgressAnchorMs + elapsed);
    this.paintPlaybackProgress(position);
    if (position < this.pbProgressDurationMs) {
      this.pbProgressRaf = requestAnimationFrame(this.paintPlaybackProgressFrame);
    }
  };

  /**
   * 迷你态第三行（时间 / 下一首）：只在文本真的变化时写 DOM，避免播放器每秒同步时反复触发布局。
   * 普通窗口里这一行由 `.pb-mini-line{display:none}` 隐藏。
   */
  private paintMiniMeta(state: PlayerState): void {
    if (!this.pbMiniTime || !this.pbMiniNext) return;
    const time = `${fmtTime(state.positionMs)} / ${fmtTime(state.durationMs)}`;
    if (this.pbMiniTime.textContent !== time) this.pbMiniTime.textContent = time;
    const upcoming = state.queue[state.index + 1];
    const label = upcoming
      ? `下一首 · ${upcoming.title}`
      : state.queue.length > 1
        ? '已是队列最后一首'
        : '';
    if (this.pbMiniNext.textContent !== label) this.pbMiniNext.textContent = label;
    this.pbMiniNext.classList.toggle('is-empty', label === '');
    this.pbMiniNext.title = upcoming
      ? `${upcoming.title}${upcoming.artist ? ` · ${upcoming.artist}` : ''}`
      : '';
  }

  /**
   * 无缝衔接准备完成后，在播放条下方提示距离曲内淡化起点还剩多久。
   * 依赖 crossfadeDeck 的调试快照：phase = prepared、fadeStartPosMs = A 曲内的淡化起点。
   */
  private syncSeamlessHint(state: PlayerState): void {
    const hint = this.seamlessHint;
    if (!hint) return;
    const debug = readCrossfadeDebug();
    const remainingMs = debug.fadeStartPosMs - state.positionMs;
    const ready = Boolean(
      state.track &&
        state.playing &&
        debug.enabled &&
        debug.phase === 'prepared' &&
        debug.nextPrepared &&
        remainingMs > 1000 &&
        !this.miniMode &&
        this.miniTransition === 'idle',
    );
    if (!ready) {
      this.hideSeamlessHint();
      return;
    }
    // 计划第一次出现时先弹 6 秒让人看到，然后就收起；等真正进入最后 10 秒再常驻倒数。
    const planKey = `${debug.currentTitle}->${debug.nextTitle}:${debug.fadeStartPosMs}`;
    if (planKey !== this.hintShownKey) {
      this.hintShownKey = planKey;
      this.hintShownAt = Date.now();
    }
    const HINT_FRESH_MS = 6000;
    const HINT_NEAR_MS = 10000;
    const fresh = Date.now() - this.hintShownAt <= HINT_FRESH_MS;
    if (remainingMs > HINT_NEAR_MS && !fresh) {
      this.hideSeamlessHint();
      return;
    }
    const next = debug.nextTitle || '下一首';
    const fadeText = debug.fadeMs > 0 ? `（过渡约 ${formatFadeSeconds(debug.fadeMs)}）` : '';
    const text = `将在 ${formatCountdownSpan(remainingMs)}后过渡至「${next}」${fadeText}`;
    if (hint.textContent !== text) hint.textContent = text;
    hint.classList.add('is-visible');
  }

  private hideSeamlessHint(): void {
    if (this.seamlessHint) this.seamlessHint.classList.remove('is-visible');
  }

  /**
   * 播放条上方的「下一首过渡预告」：说明下一首是谁、这次怎么过渡；进入准备阶段后
   * 改成实际淡化时长与起点（来自 crossfadeDeck 的调试快照）。可在过渡设置里关闭。
   */
  /**
   * 待播队列小卡里的「过渡」行：说明下一次过渡会怎么接；进入准备阶段后改成
   * 实际淡化时长与起点（来自 crossfadeDeck 的调试快照）。可在过渡设置里关闭。
   */
  private syncUpNextTransition(state: PlayerState): void {
    const el = this.upnextTransition;
    if (!el) return;
    // 单曲循环不是“下一次过渡”，但队列还开着时要明确告诉用户现在在循环当前曲，
    // 不能留空，也不能因为 showPreview 关掉而隐藏。
    if (state.mode === 'single') {
      const text = '单曲循环中 · 当前曲目将重复播放';
      if (this.pbTransitionKey !== text) {
        this.pbTransitionKey = text;
        el.textContent = text;
      }
      el.classList.remove('is-hidden');
      return;
    }
    // 这里反映「这首歌记忆的过渡」，而不是全局设置。
    const settings = effectiveCrossfadeSettings(state.track);
    // 续接/垫底用的是「这首歌自己的尾段」：当前曲一进播放就排队；下一首也提前排，
    // 这样它轮到自己时片段已经算好，而不是等换手前才开工。
    const next = state.queue[state.index + 1] ?? null;
    if (!next || !settings.enabled || !settings.showPreview) {
      if (!el.classList.contains('is-hidden')) {
        el.classList.add('is-hidden');
        this.pbTransitionKey = '';
      }
      return;
    }
    const debug = readCrossfadeDebug();
    const prepared = debug.phase === 'prepared' && debug.fadeMs > 0 && debug.nextTitle !== '';
    const text = prepared
      ? `过渡 ${formatFadeSeconds(debug.fadeMs)} · 从 ${fmtTime(debug.fadeStartPosMs)} 起`
      : crossfadeSummary(settings);
    if (text === this.pbTransitionKey) {
      el.classList.remove('is-hidden');
      return;
    }
    this.pbTransitionKey = text;
    el.textContent = text;
    el.classList.remove('is-hidden');
  }


  /**
   * 取当前曲目的高潮段，只用于进度条标记：优先用宿主 p0-7 给出的 8 小节窗口
   * （climaxStartMs/climaxEndMs），旧宿主/旧缓存回退到 label === 'climax' 的 section。
   * 分析失败/没有高潮段时静默不画；换歌后旧结果按 pbClimaxKey 丢弃。
   */
  /** 「场景」页：按本机真实听歌历史排序的四列实用歌单板（列表本身由 sceneBoard.ts 渲染）。 */
  private openMoodsPage(): void {
    this.beginWallPage();
    this.wallPager = null;
    this.setRailActive('moods');
    void this.switchStageLayer(this.wallHost);
    this.wall = {
      kind: 'moods',
      title: '场景歌单',
      subtitle: '按本机真实听歌记录排序 · 常听、最近常听、久未重听与最爱的歌手',
      tracks: [],
    };
    this.renderWall();
  }

  /** 把当前墙里的歌曲存成一个本地歌单（场景 / 每日推荐 / 喜欢 / 最近播放都能用）。 */
  private saveWallAsPlaylist(): void {
    const tracks = this.wall.tracks;
    if (tracks.length === 0) {
      toast('这个列表里还没有歌曲');
      return;
    }
    const base = this.wall.title.replace(/^场景 · /, '').replace(/^[「」]/g, '').trim() || '智能歌单';
    const stamp = new Date().toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' });
    const playlist = createSmartPlaylist(`${base} · ${stamp}`, tracks);
    toast(`已存为智能歌单「${playlist.name}」· ${playlist.tracks.length} 首`);
  }

  /** 按「实际经过的墙上时间」累计收听时长；换歌时记一次开播。 */
  private accumulateListening(state: PlayerState): void {
    const track = state.track;
    if (!track) {
      this.listenKey = '';
      this.listenAt = 0;
      return;
    }
    const key = `${track.source}:${track.id}`;
    const now = Date.now();
    if (key !== this.listenKey) {
      this.listenKey = key;
      this.listenAt = now;
      recordListenStart(track);
      return;
    }
    if (!state.playing || !this.listenAt) {
      this.listenAt = now;
      return;
    }
    const delta = now - this.listenAt;
    // 大于 5s 视作暂停/休眠期间，不计入；避免开着页面不播还算时长。
    if (delta > 0 && delta < 5000) recordListenTime(track, delta);
    this.listenAt = now;
  }

  private desktopLyricNow: string | null = null;
  private desktopLyricTranslation: string | null = null;
  private desktopLyricPrevious: string | null = null;
  private desktopLyricNext: string | null = null;
  private desktopLyricActiveWord = -2;
  private desktopLyricWordsKey = '';
  private desktopLyricKey = '';
  /** 上一轮的上下文窗口指纹（含切歌 key/index/窗口首尾文本），只有变化时才把 lines 推给宿主。 */
  private desktopLyricContextKey = '';
  /** 播放态 + 位置分桶指纹：悬浮扇形桌面歌词靠 ~250ms 一帧的位置在本地外推擦亮。 */
  private desktopLyricStateKey = '';

  /** 桌面歌词：把当前句推给宿主窗口（换歌或句/翻译变化时才发送）。 */
  private pushDesktopLyrics(): void {
    const settings = getSettings();
    if (!settings.general.desktopLyrics) {
      this.desktopLyricNow = null;
      this.desktopLyricTranslation = null;
      this.desktopLyricPrevious = null;
      this.desktopLyricNext = null;
      this.desktopLyricActiveWord = -2;
      this.desktopLyricWordsKey = '';
      this.desktopLyricKey = '';
      this.desktopLyricContextKey = '';
      return;
    }
    const state = playerState();
    const track = state.track;
    if (!track) return;
    const key = `${track.source}:${track.id}`;
    if (key !== this.desktopLyricKey) {
      this.desktopLyricKey = key;
      this.desktopLyricNow = null;
      this.desktopLyricTranslation = null;
      this.desktopLyricPrevious = null;
      this.desktopLyricNext = null;
      this.desktopLyricActiveWord = -2;
      this.desktopLyricWordsKey = '';
    }
    // 桌面歌词要在没打开歌词页时也能用：先把歌词拉下来（内部去重）。
    primeLyrics(track);
    const { previous, now, next, translation, words, activeWord, positionMs, playing, index, lines, linesStart } = currentLyricDisplay();
    // 逐字内容指纹：250 ms 一次、每句几十个词，`JSON.stringify(数组映射)` 会
    // 每次分配一堆临时数组与字符串（GC 抖动直接进音频回调的时间片）。改成一次遍历拼串。
    let wordsKey = `${words.length}`;
    for (const word of words) {
      wordsKey += `|${word.startMs}:${word.endMs}:${word.spaceBefore ? 1 : 0}:${word.text}`;
    }
    const previousContextKey = this.desktopLyricContextKey;
    const contextKey = `${key}#${index}#${lines.length}#${lines[0]?.text ?? ''}#${lines[lines.length - 1]?.text ?? ''}`;
    // 位置（200ms 一档）与播放态也要进指纹：宿主悬浮扇形桌面歌词只在收到帧时重新锚定、
    // 两次之间按「最多 3 秒」本地外推——只按句/词去重会让长句的擦亮 3 秒后卡住，暂停/恢复也推不过去。
    const stateKey = `${playing ? 1 : 0}:${playing ? Math.floor(positionMs / 200) : -1}`;
    if (now === this.desktopLyricNow && translation === this.desktopLyricTranslation &&
        previous === this.desktopLyricPrevious && next === this.desktopLyricNext &&
        activeWord === this.desktopLyricActiveWord && wordsKey === this.desktopLyricWordsKey &&
        contextKey === this.desktopLyricContextKey && stateKey === this.desktopLyricStateKey) return;
    this.desktopLyricStateKey = stateKey;
    this.desktopLyricNow = now;
    this.desktopLyricTranslation = translation;
    this.desktopLyricPrevious = previous;
    this.desktopLyricNext = next;
    this.desktopLyricActiveWord = activeWord;
    this.desktopLyricWordsKey = wordsKey;
    this.desktopLyricContextKey = contextKey;
    // 没有歌词的曲目也给一个占位，别让窗口一直停在初始文案。
    updateDesktopLyrics(now || '♪', translation, previous, next, words, activeWord, {
      positionMs, playing, currentIndex: index, linesStart,
      ...(contextKey !== previousContextKey ? { lines } : {}),
    });
  }

  /** 收听统计整页：私人收听档案（独立 statsPage 模块渲染真实本机数据）。 */
  private buildStatsPage(): HTMLElement {
    return createStatsPageView({
      stats: readListeningStats(),
      onPlay: (queue, index) => {
        if (!queue.length) return;
        this.closeSearchDock();
        if (this.quickPanelOpen) this.closeQuick();
        if (this.upnextOpen) this.closeUpNext();
        this.closeLyrics();
        this.playWithPreviewHandoff(queue, Math.max(0, index));
      },
      onOpenArtist: (name, source) => {
        if (!name) return;
        this.closeSearchDock();
        if (this.quickPanelOpen) this.closeQuick();
        if (this.upnextOpen) this.closeUpNext();
        this.closeLyrics();
        closeArtistPage();
        this.dockSetPinned?.(false);
        this.root.classList.remove('is-content-scrolled', 'is-search-away');
        void openArtistPage(this.stage, () => {
          this.root.classList.toggle('is-content-scrolled', (this.stageLayer?.scrollTop ?? 0) > 0);
          this.root.classList.remove('is-search-away');
          this.dockSetPinned?.(this.homeView && !this.lyrics);
          this.syncVisiblePages();
          this.refreshWallShortcuts();
        }, source, name, null);
        this.syncVisiblePages();
        this.refreshWallShortcuts();
      },
      onClear: () => {
        void confirmDialog({
          title: '清除收听统计',
          message: '清空这台设备上的收听统计？',
          detail: '只会删除本地统计，不会影响歌单、收藏或云上数据。',
          confirmText: '清除',
          tone: 'danger',
          iconName: 'trash',
        }).then((ok) => {
          if (!ok) return;
          resetListeningStats();
          toast('已清除收听统计');
          this.renderWall(true);
        });
      },
    });
  }

  /** 收听统计页：私人收听档案。 */
  private openStatsPage(): void {
    this.beginWallPage();
    this.wallPager = null;
    // 收听统计只从「场景歌单」进入，是场景页的子页面：导航高亮留在场景上。
    this.setRailActive('moods');
    this.wall = { kind: 'stats', title: '收听统计', subtitle: '只统计这台设备上的实际播放时长', tracks: [] };
    this.renderWall();
  }

  /** AutoMix：按调性与 BPM 重排待播队列（AutoMix），并进入临时图标模式。 */
  private async runAutoMix(): Promise<void> {
    if (this.mixPreparing) return;
    const before = playerState();
    const beforeNext = before.queue[before.index + 1];
    // 分析期间用户换歌/改队列就作废：这类操作本来就会重建计划，硬排下去等于覆盖用户意图。
    const signature = (snapshot: ReturnType<typeof playerState>): string =>
      `${snapshot.index}|${snapshot.track?.source ?? ''}:${snapshot.track?.id ?? ''}|${snapshot.queue
        .map((track) => `${track.source}:${track.id}`)
        .join(',')}`;
    const beforeSignature = signature(before);
    // 排序要真数据：先把待播队列（含当前曲）里没分析过的补齐，否则只有分析过的那几首在参与排序。
    const scope = [before.track, ...before.queue.slice(before.index + 1, before.index + 41)].filter(
      (track): track is OnlineTrack => Boolean(track),
    );
    const pending = scope.filter((track) => !cachedAnalysis(track) && !this.tempoFailed.has(analysisKey(track)));
    let analyzedNow = 0;
    let failedNow = 0;
    const btn = this.upnextMixBtn;
    const prevLabel = btn?.textContent ?? 'AutoMix';
    if (pending.length > 0) {
      this.mixPreparing = true;
      if (btn) {
        btn.disabled = true;
        btn.textContent = `分析 0/${pending.length}`;
      }
      try {
        for (const track of pending) {
          if (signature(playerState()) !== beforeSignature) {
            toast('AutoMix 已取消：分析期间你换了歌或改了队列');
            return;
          }
          const key = analysisKey(track);
          await this.waitCrossfadeIdle();
          try {
            const analysis = await this.withTimeout(analyzeTrack(track), ANALYSIS_TIMEOUT_MS);
            // 规划前给增强特征一个短窗口：分轨曲线/SSM 结构一到就替换 DSP 结果。
            await ensureEnhancedAnalysis(track, 2500).catch(() => null);
            // 生成式延长是「提前算」：只有开发者开关打开时才排队，生成完再合并回来。
            const label = this.formatTempo(analysis);
            if (label) this.upnextTempo.set(key, label);
            analyzedNow += 1;
          } catch {
            this.tempoFailed.add(key);
            failedNow += 1;
          }
          this.paintTempo(key);
          if (btn) btn.textContent = `分析 ${analyzedNow + failedNow}/${pending.length}`;
        }
      } finally {
        this.mixPreparing = false;
        if (btn) {
          btn.disabled = false;
          btn.textContent = prevLabel;
        }
        void this.pumpTempoQueue();
      }
      if (signature(playerState()) !== beforeSignature) {
        toast('AutoMix 已取消：分析期间你换了歌或改了队列');
        return;
      }
    }
    const result = await orderUpcomingByMix();
    if (!result) {
      toast('待播队列不足，先加几首歌再试');
      return;
    }
    this.enterSmartMix();
    this.renderUpNextList(true);
    const after = playerState();
    const afterNext = after.queue[after.index + 1];
    const sameNext =
      !!beforeNext &&
      !!afterNext &&
      beforeNext.source === afterNext.source &&
      beforeNext.id === afterNext.id;
    const coverage =
      failedNow > 0
        ? `；${failedNow} 首分析失败（平台不可播放），这几首按原有顺序排在后面`
        : analyzedNow > 0
          ? `；本次补分析了 ${analyzedNow} 首`
          : result.analyzed >= 8
            ? ''
            : '；可分析曲目不足 8 首，排序参考偏少';
    const nextNote = afterNext
      ? sameNext
        ? `；下一首仍是「${afterNext.title}」${result.analyzed < 8 ? '（分析数据不足时排序可能不变）' : ''}`
        : `；下一首换成「${afterNext.title}」`
      : '';
    toast(`AutoMix：已按调性 / BPM 重排 ${result.total} 首${coverage}${nextNote}`);
    // 重排后计划会重建；这里补一次重绘，暂停状态下也能立刻看到新的渐变位置。
    this.paintProgressMarks(playerState());
  }

  /** 进入AutoMix的临时图标状态（不改播放模式本身，只换按钮图标）。 */
  private paintMixBtn(): void {
    const btn = this.upnextMixBtn;
    if (!btn) return;
    btn.classList.toggle('is-active', this.smartMixActive);
    btn.setAttribute('aria-pressed', this.smartMixActive ? 'true' : 'false');
    btn.title = this.smartMixActive
      ? 'AutoMix 已启用（点击重新按调性 / BPM 排序）'
      : 'AutoMix：按调性（Camelot）与 BPM 重排待播队列';
  }

  private enterSmartMix(): void {
    if (!this.smartMixActive) this.smartMixPrevMode = playerState().mode;
    this.smartMixActive = true;
    this.paintModeBtn(playerState().mode);
    this.paintMixBtn();
  }

  /** 退出临时图标状态，恢复点击前的播放模式图标。 */
  private exitSmartMix(_reason: 'queue' | 'manual' | 'mode'): void {
    if (!this.smartMixActive) return;
    this.smartMixActive = false;
    this.paintModeBtn(playerState().mode);
    this.paintMixBtn();
  }

  /** 设置页改了响度均衡 / 夜间模式后立即对当前曲目重算补偿。 */
  private applyLoudnessNow(): void {
    refreshLoudness(playerState().track);
  }

  private loadClimax(track: OnlineTrack): void {
    const key = `${track.source}:${track.id}`;
    this.pbClimaxKey = key;
    this.pbClimaxRange = null;
    void analysisForTrack(track).then(
      (result) => {
        if (this.pbClimaxKey !== key) return;
        const analysis = result.analysis;
        const windowStart = analysis?.climaxStartMs ?? 0;
        const windowEnd = analysis?.climaxEndMs ?? 0;
        if (windowStart > 0 && windowEnd > windowStart) {
          this.pbClimaxRange = { from: windowStart, to: windowEnd };
        } else {
          const section = analysis?.sections?.find((item) => item.label === 'climax');
          if (!section || section.endMs <= section.startMs) return;
          this.pbClimaxRange = { from: section.startMs, to: section.endMs };
        }
        this.paintProgressMarks(playerState());
      },
      () => {
        /* 分析失败只是少一个标记，不影响播放 */
      },
    );
  }

  /** 进度条标记：暖色带 = 无缝过渡区间，淡带 + 短竖线 = 能量最高的高潮段。 */
  private paintProgressMarks(state: PlayerState | null): void {
    if (!this.pbMarks) return;
    const duration = state?.durationMs ?? 0;
    const ready = Boolean(state?.track) && duration > 0;
    const debug = readCrossfadeDebug();
    const mergeable =
      ready &&
      debug.enabled &&
      debug.phase === 'prepared' &&
      debug.fadeStartPosMs > 0 &&
      debug.fadeMs > 0 &&
      debug.fadeStartPosMs < duration;
    const climax = ready ? this.pbClimaxRange : null;
    const loop = ready ? getBarLoop() : null;
    const cues = ready ? getHotCues() : [];
    // 这些标记只随「曲目/分析/循环/热 cue」变，不随播放位置变；逐帧重写 style
    // 会让整个播放条反复失效，卡片页几百张图时就是鼠标延迟的来源。
    const marksKey = [
      ready, duration,
      mergeable, debug.fadeStartPosMs, debug.fadeMs,
      climax?.from ?? -1, climax?.to ?? -1,
      loop?.startMs ?? -1, loop?.endMs ?? -1,
      ...cues,
    ].join('|');
    if (marksKey === this.pbMarksKey) return;
    this.pbMarksKey = marksKey;
    this.pbMergeMark.classList.toggle('is-off', !mergeable);
    if (mergeable) {
      const from = debug.fadeStartPosMs / duration;
      const to = Math.min(1, (debug.fadeStartPosMs + debug.fadeMs) / duration);
      this.pbMergeMark.style.left = `${(from * 100).toFixed(2)}%`;
      this.pbMergeMark.style.width = `${Math.max(0.5, (to - from) * 100).toFixed(2)}%`;
    }
    const showClimax = Boolean(climax) && climax!.from >= 0 && climax!.from < duration;
    this.pbClimaxBand.classList.toggle('is-off', !showClimax);
    this.pbClimaxMark.classList.toggle('is-off', !showClimax);
    if (showClimax && climax) {
      const from = climax.from / duration;
      const to = Math.min(1, climax.to / duration);
      this.pbClimaxBand.style.left = `${(from * 100).toFixed(2)}%`;
      this.pbClimaxBand.style.width = `${Math.max(0.6, (to - from) * 100).toFixed(2)}%`;
      this.pbClimaxMark.style.left = `${(from * 100).toFixed(2)}%`;
    }
    const showLoop = Boolean(loop) && loop!.endMs > loop!.startMs;
    this.pbLoopBand.classList.toggle('is-off', !showLoop);
    if (showLoop && loop) {
      const from = loop.startMs / duration;
      const to = Math.min(1, loop.endMs / duration);
      this.pbLoopBand.style.left = `${(from * 100).toFixed(2)}%`;
      this.pbLoopBand.style.width = `${Math.max(0.6, (to - from) * 100).toFixed(2)}%`;
    }
    this.pbCueMarks.forEach((mark, slot) => {
      const ms = cues[slot] ?? -1;
      const show = ready && ms >= 0 && ms < duration;
      mark.classList.toggle('is-off', !show);
      if (show) mark.style.left = `${Math.max(0, Math.min(99.8, (ms / duration) * 100)).toFixed(2)}%`;
    });
  }

  /** 切歌前把当前封面/文字复制一份留着做「滑出」动画。 */
  private captureTrackGhosts(): void {
    const ghost = this.pbCover.cloneNode() as HTMLImageElement;
    ghost.className = 'pb-cover-img is-ghost';
    ghost.src = this.pbCover.getAttribute('src') ?? '';
    this.pbCoverWrap.append(ghost);
    window.setTimeout(() => ghost.remove(), 620);

    const ghostMeta = this.pbMeta.cloneNode(true) as HTMLDivElement;
    ghostMeta.classList.add('pb-meta-ghost');
    ghostMeta.classList.remove('is-incoming');
    this.pbMeta.append(ghostMeta);
    window.setTimeout(() => ghostMeta.remove(), 620);
  }

  /** 新封面从右侧推入、新歌名从下方淡入。 */
  private playTrackEnter(): void {
    for (const element of [this.pbCover, this.pbMeta]) {
      element.classList.remove('is-incoming');
      void (element as HTMLElement).offsetWidth;
      element.classList.add('is-incoming');
      window.setTimeout(() => element.classList.remove('is-incoming'), 620);
    }
  }

  private syncSettingsUi(previous: SettingsChangeMeta['previous']): void {
    const settings = getSettings();
    if (!settings.appearance.motionBlur || settings.appearance.reduceMotion) this.stageMotion?.cancel();
    // 设置页 / 宿主推送把「减少动效」刚打开时，墙面可能正要离场或刚落一半：
    // 立刻收干净并放行等待方，别让残留的 is-block-out 继续吞点击或空等定时器。
    if (settings.appearance.reduceMotion && !previous.appearance.reduceMotion) this.wallEntrance?.finishNow();
    if (previous.playback.volume !== settings.playback.volume) {
      this.volumeInput.value = String(Math.round(settings.playback.volume * 100));
      this.paintVolumeIcon(Math.round(settings.playback.volume * 100));
    }
    // 只在面板真实打开时回读，避免向已卸载的旧节点写值。
    if (this.quickPanelOpen && (settings.general !== previous.general || settings.playback !== previous.playback)) {
      for (const refresh of this.quickSwitchRefreshers) refresh();
    }
    if (settings.general === previous.general) return;
    if (this.settingsSheetRoot) {
      for (const refresh of this.settingsPaneRefreshers) refresh();
    }
    // 桌面背景歌词开启后，软件内歌词页让位；关闭开关时若此前是被它顶掉的，自动恢复。
    if (settings.general.backgroundLyrics) {
      if (this.lyrics) {
        this.closeLyrics();
        this.backgroundLyricsSuppressedLyrics = true;
      }
    } else if (this.backgroundLyricsSuppressedLyrics) {
      this.backgroundLyricsSuppressedLyrics = false;
      this.openLyrics();
    }
  }

  /**
   * 宿主回推 / 托盘 / 桌面歌词右键菜单等外部来源改了设置时，打开着的设置页与快捷面板
   * 需要按新值重建，否则控件会停留在打开时的快照上。本地点击由控件自己反映，不重建。
   */
  private refreshOpenSettingsFromSettings(meta: SettingsChangeMeta): void {
    if (meta.origin !== 'host' && meta.origin !== 'reset') return;
    if (this.quickPanelOpen) {
      const top = this.quickBody.scrollTop;
      this.renderQuickBody();
      this.quickBody.scrollTop = top;
    }
    const body = this.sheet?.body;
    if (!body || !body.querySelector('.settings-layout')) return;
    const content = body.querySelector<HTMLElement>('.settings-content');
    const top = content?.scrollTop ?? 0;
    this.openSettingsSheet(this.settingsPaneKey);
    const nextContent = this.sheet?.body.querySelector<HTMLElement>('.settings-content');
    if (nextContent) nextContent.scrollTop = top;
  }

  /* ------------------------------------------------------------------ */
  /* 歌词                                                                */
  /* ------------------------------------------------------------------ */

  /**
   * 歌词条（封面 / 歌名 / 「词」按钮）的开关逻辑。
   *
   * 桌面背景歌词开着时软件内歌词页让位：第一次点击只提示、不打断背景歌词；
   * 连续再点一次（2.5 秒内）才关闭「桌面背景歌词」并切回软件内歌词页。
   */
  private toggleLyricsPage(): void {
    if (this.lyrics) {
      this.closeLyrics();
      return;
    }
    if (getSettings().general.backgroundLyrics) {
      const now = performance.now();
      if (now - this.backgroundLyricsClickAt <= 2500) {
        this.backgroundLyricsClickAt = 0;
        patchSettings({ general: { backgroundLyrics: false } });
        this.openLyrics();
        return;
      }
      this.backgroundLyricsClickAt = now;
      toast('歌词正在桌面背景显示：再点一次切回软件内歌词');
      return;
    }
    this.openLyrics();
  }

  private openLyrics(): void {
    this.closeUpNext();
    if (this.quickPanelOpen) this.closeQuick();
    this.closeSearchDock();
    if (this.lyrics) return;
    if (getSettings().general.backgroundLyrics) {
      toast('歌词正在桌面背景显示：再点一次切回软件内歌词');
      return;
    }
    // 歌手和专辑保留在原位，开关歌词不应把它们下面的列表再次压入历史。
    if (!isArtistPageOpen()) this.navBefore();
    const view = new LyricsView(() => this.closeLyrics());
    this.lyrics = view;
    // 挂到根节点：歌词页要整窗覆盖（含左侧栏区域），背景是整屏模糊封面
    this.root.append(view.root);
    // 歌词页右上角收起按钮与播放条、导航等控件共用同一套液态玻璃。
    this.lyricsGlassCleanups.set(view, installLiquidGlass(view.root));
    // 歌词页走统一运动系统：入场、出场、打断都用同一套档位（CSS 关键帧只当兜底）。
    cancelMotion(view.root);
    view.root.classList.remove('is-leaving');
    view.root.style.removeProperty('pointer-events');
    void enterMotion(view.root, { duration: MOTION.slow, rise: MOTION.riseIn + 6 });
    // 不给整个 .stage 设 inert（会重算舞台整棵 5 万节点）。aria-hidden 只改一个属性，
    // 键盘 Tab 由轻量 focusin 守卫挡回歌词页；鼠标命中则由覆盖层 z-index 保证。
    this.stage.setAttribute('aria-hidden', 'true');
    if (!this.lyricsFocusGuard) {
      this.lyricsFocusGuard = (event: FocusEvent): void => {
        const target = event.target;
        if (!(target instanceof Element) || !this.root.classList.contains('is-lyrics-open')) return;
        if (!this.stage.contains(target) || target.closest('.lyrics-view')) return;
        const first = this.lyrics?.root.querySelector<HTMLElement>('button:not([disabled])');
        first?.focus({ preventScroll: true });
      };
      document.addEventListener('focusin', this.lyricsFocusGuard, true);
    }
    // 只给需要变样/隐退的直属层挂标记，不给整个 .app 祖先挂带后代选择器的状态类：
    // 5 万节点的喜欢墙在首次开歌词时会整棵重算样式（约 400ms）。这里逐个目标切换
    // 无后代组合器的类，每次只重算目标元素自身；.app 上的 is-lyrics-open 仅保留给 JS 查询。
    this.setLyricsSurfaceState(true);
    this.root.classList.add('is-lyrics-open');
    // 歌词页是整窗不透明覆盖层：底下的舞台层此刻起真的看不见了（app.css 给它们加了
    // visibility:hidden），注册表里就只留歌词页。
    setVisiblePages(['lyrics']);
    this.syncPlayerbarAutoHide();
    // 歌词页铺满整窗：导航条彻底停用，连悬停也不许出来（维护者 2026-11-24）。
    this.dockSuspend?.(true);
    this.wallShortcuts?.classList.remove('is-visible');
    view.bindSeek();
    window.setTimeout(() => guidePageEntered('lyrics'), 900);
  }

  private closeLyrics(): void {
    const view = this.lyrics;
    if (!view) return;
    // 关闭歌词只是一层退出：历史由“打开歌词时压栈 / 侧键返回时记前进栈”管理，
    // 这里再压栈会把歌词页本身记成上一页并清空前进历史，导致返回后又弹出歌词。
    this.lyrics = null;
    this.root.classList.remove('is-lyrics-open');
    this.setLyricsSurfaceState(false);
    // 歌词页退场后底下的舞台层重新上台：把「当前舞台层」还给注册表。
    this.syncVisiblePages();
    this.syncPlayerbarAutoHide();
    // 退场也交给运动系统：反向同轨迹，期间点不到；同一层再打开会先 cancel。
    view.root.style.pointerEvents = 'none';
    cancelMotion(view.root);
    void leaveMotion(view.root, { duration: MOTION.fast, rise: MOTION.riseOut + 4 }).then(() => {
      // 期间又被打开（this.lyrics 换了新的）就别拆掉新的那个。
      if (this.lyrics === view) return;
      this.lyricsGlassCleanups.get(view)?.();
      this.lyricsGlassCleanups.delete(view);
      view.dispose();
      if (!this.lyrics && !this.root.querySelector('.lyrics-view')) {
        this.stage.removeAttribute('aria-hidden');
        if (this.lyricsFocusGuard) {
          document.removeEventListener('focusin', this.lyricsFocusGuard, true);
          this.lyricsFocusGuard = null;
        }
        // 出歌词页：导航条按当时所在页面重新落位（首页恢复常驻，其它页面回到「靠近才出来」）。
        this.dockSuspend?.(false);
      }
      this.refreshWallShortcuts();
    });
  }

  /** 切换歌词页覆盖时各直接图层的标记，避免祖先类失效重算喜欢墙的 5 万节点。 */
  private setLyricsSurfaceState(open: boolean): void {
    const targets = this.root.querySelectorAll(
      '.home-host,.daily-view,.wallpaper-host,.wall,.playerbar-wrap,.rail,.top-peek,.main,.search-wrap,.search-pop,.app-bg-layer',
    );
    for (const el of targets) el.classList.toggle('is-under-lyrics', open);
  }

  /**
   * 切换界面模板（设置 → 通用 → 界面 → 界面模板）。
   *
   * 两套模板是同一个 App 实例上的两套外壳：这里只改 .app 上的 is-fx 类，播放器、
   * 过渡、队列、分离全部原样保留，所以来回切换不会中断播放，也不会重载音频。
   * FX 首版只保留底部播放条，标准界面的整窗浮层（歌词页）要顺手收掉，
   * 否则会留下一个没有容器的半屏歌词层。
   */
  private bindChoiceDrag(): void {
    const OPTION = '.seg-btn,.quick-seg-btn,.ts-seg-btn,.settings-nav-btn,.quick-tab,.settings-subtab,.search-tab,.disc-tab,.lp-tab,.theme-swatch,.room-preset-chip,[role="radio"],[role="tab"]';
    const GROUP = '.seg,.quick-seg-slider,.ts-seg,.settings-nav,.quick-tabs,.settings-subtabs,.search-tabs,.disc-tabs,.lp-tabs,.theme-swatches,.room-preset-chips,[role="radiogroup"],[role="tablist"]';
    let group: HTMLElement | null = null;
    let groupClass = '';
    let groupRect: DOMRect | null = null;
    let lastOption: HTMLElement | null = null;
    let armed = false;
    let moved = false;
    const optionAt = (target: EventTarget | null): HTMLElement | null => {
      if (!(target instanceof Element)) return null;
      const option = target.closest<HTMLElement>(OPTION);
      if (!option || option.classList.contains('is-custom') || option.closest('.is-disabled,[disabled]')) return null;
      const owner = option.closest<HTMLElement>(GROUP);
      if (!owner || owner.querySelectorAll(OPTION).length < 2) return null;
      return option;
    };
    const sameGroup = (owner: HTMLElement): boolean => {
      if (owner === group) return true;
      if (!groupRect || owner.className !== groupClass) return false;
      const rect = owner.getBoundingClientRect();
      return Math.abs(rect.top - groupRect.top) < 24
        && Math.abs(rect.left - groupRect.left) < 24
        && Math.abs(rect.width - groupRect.width) < 24;
    };
    const removeClass = (): void => document.documentElement.classList.remove('is-choice-dragging');
    const suppressNextClick = (): void => {
      const stop = (event: MouseEvent): void => {
        event.preventDefault();
        event.stopPropagation();
        document.removeEventListener('click', stop, true);
      };
      document.addEventListener('click', stop, true);
      window.setTimeout(() => document.removeEventListener('click', stop, true), 80);
    };
    const end = (): void => {
      if (!armed) return;
      armed = false;
      removeClass();
      if (moved) suppressNextClick();
      group = null;
      groupRect = null;
      lastOption = null;
      moved = false;
    };
    const down = (event: PointerEvent): void => {
      if (event.button !== 0) return;
      const option = optionAt(event.target);
      if (!option) return;
      group = option.closest<HTMLElement>(GROUP);
      if (!group) return;
      groupClass = group.className;
      groupRect = group.getBoundingClientRect();
      lastOption = option;
      armed = true;
      moved = false;
      document.documentElement.classList.add('is-choice-dragging');
    };
    const move = (event: PointerEvent): void => {
      if (!armed || !group) return;
      const option = optionAt(document.elementFromPoint(event.clientX, event.clientY));
      if (!option || option === lastOption) return;
      const owner = option.closest<HTMLElement>(GROUP);
      if (!owner || !sameGroup(owner)) return;
      moved = true;
      lastOption = option;
      group = owner;
      groupRect = owner.getBoundingClientRect();
      option.click();
      event.preventDefault();
    };
    document.addEventListener('pointerdown', down, true);
    document.addEventListener('pointermove', move, true);
    document.addEventListener('pointerup', end, true);
    document.addEventListener('pointercancel', end, true);
    window.addEventListener('blur', end);
    this.disposers.add(() => {
      document.removeEventListener('pointerdown', down, true);
      document.removeEventListener('pointermove', move, true);
      document.removeEventListener('pointerup', end, true);
      document.removeEventListener('pointercancel', end, true);
      window.removeEventListener('blur', end);
      removeClass();
    });
  }

  /**
   * 统一接管全应用的切换控件（分段、页签、开关、设置导航与子选项）：
   * 滑块 / 弹簧过渡 / 键盘 / ARIA / 禁用 / reduced-motion 全由 switchControl.ts 提供，
   * 观察整个 body 以覆盖设置、歌词、投送等挂在 body 上的弹层与所有动态创建的控件。
   */
  private watchSegments(): void {
    this.switchHub = installSwitchControls({ observeRoot: document.body });
  }

  /**
   * 歌手名点击：行/卡片/播放条共用。只拦歌手文字本身，不拦播放按钮。
   * 有 artistId 时走平台歌手详情；没有时 openArtistPage 会按名字跨平台聚合。
   */
  private onArtistLinkClick = (event: MouseEvent): void => {
    const target = event.target as Element | null;
    // 逐个歌手按钮（artistLinksView）：在线歌手由按钮自己调用 openArtistPage；这里只处理本地曲库和收起浮层。
    const linkEl = target?.closest<HTMLElement>('.artist-link');
    if (linkEl) {
      if (linkEl.dataset.artistLocal === '1') {
        event.preventDefault();
        event.stopPropagation();
        this.closeSearchDock();
        if (this.quickPanelOpen) this.closeQuick();
        if (this.upnextOpen) this.closeUpNext();
        this.closeLyrics();
        closeArtistPage();
        this.dockSetPinned?.(false);
        this.root.classList.remove('is-content-scrolled', 'is-search-away');
        this.openLocalArtist(linkEl.dataset.artistName || '');
        this.syncVisiblePages();
        this.refreshWallShortcuts();
      } else if (this.upnextOpen) {
        // 别让待播队列的 summary 把这次点击当成展开/收起；不拦传播，交给按钮自己的 openArtistPage。
        this.closeUpNext();
      } else if (this.quickPanelOpen) {
        this.closeQuick();
      }
      return;
    }
    const artistEl = target?.closest<HTMLElement>(ARTIST_LINK_SELECTOR);
    if (!artistEl || artistEl.classList.contains('is-linkable')) return;
    // detail === 0 是脚本触发的 click（没有坐标），那种直接放行。
    if (event.detail !== 0 && !isPointOnText(artistEl, event.clientX, event.clientY)) return;
    const name = (artistEl.textContent ?? '').trim();
    if (!name || name === '未知歌手') return;
    const holder = artistEl.closest<HTMLElement>('[data-track-key]');
    let source = '';
    let artistId: string | null = null;
    if (holder?.dataset.trackKey) {
      const key = holder.dataset.trackKey;
      const colon = key.indexOf(':');
      source = colon > 0 ? key.slice(0, colon) : '';
      artistId = holder.dataset.artistId || this.wall.tracks.find((item) => `${item.source}:${item.id}` === key)?.artistId || null;
    }
    event.preventDefault();
    event.stopPropagation();
    this.closeSearchDock();
    if (this.quickPanelOpen) this.closeQuick();
    if (this.upnextOpen) this.closeUpNext();
    this.closeLyrics();
    closeArtistPage();
    this.legacyArtistLaunch = null;
    this.navBefore();
    this.dockSetPinned?.(false);
    this.root.classList.remove('is-content-scrolled', 'is-search-away');
    this.openLegacyArtist({ source, name, id: artistId });
  };

  destroy(): void {
    this.stopDevHud();
    this.cacheMeterRefresh = null;
    this.stageMotion?.cancel();
    this.switchHub?.destroy();
    this.switchHub = null;
    for (const id of this.intervalIds) window.clearInterval(id);
    this.intervalIds = [];
    this.quickResizeObserver?.disconnect();
    this.quickResizeObserver = null;
    this.quickCloseCleanup?.();
    this.cancelQuickLayout();
    this.upNextToast?.dispose();
    this.upNextToast = null;
    this.playerDispose?.();
    disposeAudioTap();
    this.windowStateDispose?.();
    this.windowStateDispose = null;
    this.fontDispose?.();
    this.fontDispose = null;
    this.quickScope.dispose();
    this.localDispose?.();
    this.accountDispose?.();
    this.accountIssueDispose?.();
    this.settingsDispose?.();
    this.downloadQuickView?.dispose();
    this.downloadQuickView = null;
    closeQualityPicker();
    disposeDownloadQueue();
    disposeMetronome();
    this.disposers.dispose();
    this.sheetScope?.dispose();
    this.sheetScope = null;
    this.closeLyrics();
    this.sheet?.close();
    this.closeLogin();
    this.accountGate?.dispose();
    this.accountGate = null;
    this.homeEditor?.dispose();
    this.homeEditor = null;
    this.classicHome?.dispose();
    this.classicHome = null;
    this.wallEntrance?.dispose();
    for (const runtime of this.pluginPopovers.values()) {
      try { runtime.handle?.dispose?.(); } catch { /* ignore */ }
      runtime.pop.remove();
    }
    this.pluginPopovers.clear();
    for (const runtime of this.pluginStages.values()) {
      try { runtime.handle.dispose?.(); } catch { /* ignore */ }
      runtime.host.remove();
    }
    this.pluginStages.clear();
    this.root.remove();
  }

  /* ------------------------------------------------------------------ */
  /* 供 main.ts 使用                                                     */
  /* ------------------------------------------------------------------ */

  /** 启动后首次进入：展示首页（未登录时首页自带登录入口）。 */
  async enter(): Promise<void> {
    // 在线服务超时仍未就绪：拿不到账号快照，门卫别再一直转圈，按未登录引导展示；
    // 之后在线服务才就绪时由 onOnlineChange 里补一次账号刷新与首页重取。
    if (!onlineReady()) this.accountSnapshotTimedOut = true;
    await this.showHome({ inPlace: true });
  }

  /** 在线就绪后刷新账号并决定是否弹登录。 */
  /** 在线就绪后刷新账号并进入首页（已登录的首页取数由账号变化触发，这里按需合并 / 重取）。 */
  async afterOnlineReady(): Promise<void> {
    if (!onlineReady()) return;
    await refreshAccounts();
    this.syncAccount();
    refreshCurrentLiked();
    // 不带 force：已登录时 handleAccountChange 那轮取数正在跑（会合并）或已落定，
    // 硬刷只会重复发一轮请求、让首页入场播两遍；未就绪 / 旧数据仍会按 stale 判定重取。
    await this.showHome({ inPlace: true });
  }

  /** 手动导入 cookie（保留能力，暂不暴露 UI）。 */
  async importCookieFor(source: AccountSource, cookie: string): Promise<void> {
    await importCookie(source, cookie);
    await refreshAccounts();
    this.syncAccount();
    await this.showLiked(source as OnlineSource);
  }

  /** 顶栏输入框聚焦（Ctrl+F）。 */
  focusSearch(): void {
    this.openSearchDock();
    window.setTimeout(() => {
      if (!this.searchDockOpen) return;
      this.searchInput.focus();
      this.searchInput.select();
    }, 90);
  }

  /** 当前是否已登录（供 main 决定首屏）。 */
  hasAccount(): boolean {
    return getAccounts().some((item) => item.loggedIn);
  }

  /**
   * 私人漫游：先播当前这一批（网易云一次只回 3 首左右），再注册续接器；
   * 播到最后一首时由播放器自动拉下一批追加进队列，不再循环回这一批的第一首。
   */
  private playRadio(tracks: OnlineTrack[]): void {
    if (tracks.length === 0) return;
    playQueue(tracks, 0, true);
    setQueueRefill(async () => fetchRadio(12));
  }

  /**
   * 首页点播放：先用卡片里的预览列表立即开播，再异步补全整张列表，
   * 避免列表循环很快绕回第一首。
   */
  /**
   * 列表/海报点击播放：如果这首歌正在悬停试听，就把试听元素直接交给播放器继续放，
   * 不重载、不 seek、不打断声音；否则按正常流程播放。
   */
  private playWithPreviewHandoff(queue: OnlineTrack[], index: number): void {
    const track = queue[index];
    // 「接管续播」关掉时，试听只作为试听：点击后停掉试听、从头正常播放。
    const takeover = readChorusPreviewSettings().takeover;
    if (!takeover) stopChorusPreview();
    const element = takeover && track ? takePreviewElement(track) : null;
    if (element && track) {
      if (adoptPlayingElement(element, track, queue, index)) return;
      try {
        element.pause();
        element.removeAttribute('src');
        element.load();
      } catch {
        /* 元素已失效 */
      }
    }
    playQueue(queue, index);
  }

  private playFromHome(tracks: OnlineTrack[], index: number, scope: PlayScope, specialKind?: HomeSpecialKind): void {
    const safeIndex = Math.max(0, Math.min(index, Math.max(0, tracks.length - 1)));
    const start = tracks[safeIndex];
    playQueue(tracks, safeIndex);
    if (!start) return;
    // 猜你喜欢 / 百万收藏 / 新歌推荐：拿到的就是整张列表，不再去别处扩队列。
    if (scope === 'special') {
      // 私人漫游是无限流：播完这一批继续拉下一批，而不是绕回第一首。
      if (specialKind === 'roam') this.armRoamRefill();
      return;
    }
    void (async () => {
      let full: OnlineTrack[] | null = null;
      try {
        if (scope === 'liked') {
          full = await this.fetchLikedTracks(this.preferredSource() ?? start.source);
        } else if (scope === 'recent') {
          full = await fetchRecentMerged(300);
        } else if (scope === 'radar') {
          full = (await fetchFeed('netease', 'radar', 120)).tracks;
        } else {
          full = (await this.fetchDailyMerged(80)).tracks;
        }
      } catch (err) {
        console.warn('[app] expand queue failed', err);
      }
      if (full && full.length > tracks.length) replaceQueue(full);
    })();
  }

  /** 立即播放指定曲目（供快捷键）。 */
  playCurrent(): void {
    const state = playerState();
    if (state.track) toggle();
    else playAt(0);
  }

  /** Esc：按从上层到下层顺序关掉当前浮层。 */
  escapeTopLayer(): void {
    // 搜索 / 歌手 / 歌单浮层最上层：Esc 先沿它自己的历史退一步（页面监听也用同一入口）。
    if (typeof searchController !== 'undefined' && searchController.navigateBack()) return;
    if (this.searchDockOpen) {
      this.closeSearchDock();
      return;
    }
    if (this.accountPanelOpen) {
      this.closeAccountPanel();
      return;
    }
    if (this.quickPanelOpen) {
      this.closeQuick();
      return;
    }
    if (this.upnextOpen) {
      this.closeUpNext();
      return;
    }
    if (isDownloadPanelOpen()) {
      closeDownloadPanel();
      return;
    }
    if (this.loginOverlay) {
      this.closeLogin();
      return;
    }
    if (this.sheet) {
      this.sheet.close();
      return;
    }
    if (this.lyrics) this.closeLyrics();
    else backFromArtist();
  }

  nextTrack(): void {
    this.muteTransitionCard();
    next();
  }

  /** M：静音 / 恢复音量。只改本次会话音量，不回写设置，重启后仍是设置里的音量。 */
  toggleMute(): void {
    const state = playerState();
    if (state.volume > 0) {
      this.muteRestore = state.volume;
      setVolume(0);
      this.volumeInput.value = '0';
      this.paintVolumeIcon(0);
      reportAppVolume(0, true);
      toast('已静音 · 再按 M 恢复');
      return;
    }
    const restore = this.muteRestore > 0 ? this.muteRestore : 0.4;
    setVolume(restore);
    const percent = Math.round(restore * 100);
    this.volumeInput.value = String(percent);
    this.paintVolumeIcon(percent);
    reportAppVolume(percent, false);
    toast('已恢复音量');
  }

  /** Shift + ←/→：快退 / 快进 5 秒。 */
  seekBy(deltaMs: number): void {
    const state = playerState();
    if (!state.track || state.durationMs <= 0) return;
    seek(Math.max(0, Math.min(state.durationMs, state.positionMs + deltaMs)));
  }

  /** 数字键 1–4：空位记热 cue，已记过就跳过去。 */
  hotCue(slot: number): void {
    // 对外用 1–4 编号，内部存储与进度条刻度用 0–3 下标。
    const result = toggleHotCue(slot - 1);
    if (result.action === 'none') {
      toast('先播放一首歌，再按数字键记热 cue');
      return;
    }
    const label = this.cueLabel(result.ms);
    toast(result.action === 'set' ? `已记下热 cue ${slot} · ${label}` : `跳到热 cue ${slot} · ${label}`);
  }

  /** Shift + 数字键：清除热 cue。 */
  clearHotCue(slot: number): void {
    toast(clearHotCue(slot - 1) ? `已清除热 cue ${slot}` : `热 cue ${slot} 本来就是空的`);
  }

  /** T：跟拍校速（至少 4 下），覆盖当前曲目用于过渡的小节对齐。 */
  private tempoTaps: number[] = [];

  tapTempo(): void {
    const state = playerState();
    const track = state.track;
    if (!track) {
      toast('先播放一首歌，再按 T 跟拍');
      return;
    }

    const now = performance.now();
    this.tempoTaps = this.tempoTaps.filter((value) => now - value <= 2_500);
    this.tempoTaps.push(now);
    if (this.tempoTaps.length < 4) {
      toast(`跟拍：再按 ${4 - this.tempoTaps.length} 下`, 'info');
      return;
    }

    const intervals: number[] = [];
    for (let index = 1; index < this.tempoTaps.length; index += 1) {
      intervals.push(this.tempoTaps[index] - this.tempoTaps[index - 1]);
    }
    intervals.sort((a, b) => a - b);
    const median = intervals[Math.floor(intervals.length / 2)];
    this.tempoTaps = [];
    if (!(median > 0)) {
      toast('跟拍节奏太乱，再试一次', 'error');
      return;
    }

    let bpm = 60_000 / median;
    while (bpm < 60) bpm *= 2;
    while (bpm > 200) bpm /= 2;
    bpm = Math.round(bpm * 10) / 10;
    setBpmOverride(track, bpm);
    toast(`已跟拍 ${bpm} BPM，本曲过渡按这个速度对齐小节`);
  }

  /** Shift + T：清除当前曲目的跟拍速度。 */
  clearTempoOverride(): void {
    const track = playerState().track;
    if (!track) {
      toast('先播放一首歌', 'error');
      return;
    }
    const current = bpmOverrideOf(track);
    if (current === null) {
      toast('当前曲目没有跟拍速度');
      return;
    }
    setBpmOverride(track, null);
    toast(`已清除跟拍速度（${current} BPM）`);
  }

  /** Shift + X：本次切歌跳过无缝过渡（只影响下一次，不改设置）。 */
  suppressCrossfadeOnce(): void {
    suppressNextCrossfade();
    toast('本次切歌不使用无缝过渡');
  }

  /** L：按当前小节循环（4 小节），再按取消。 */
  toggleLoop(): void {
    const result = toggleBarLoop(4);
    if (!result.ok) {
      toast('还没分析出小节，先播放一下再试');
      return;
    }
    if (!result.loop) {
      toast('小节循环已关闭');
      return;
    }
    toast(`4 小节循环 · ${this.cueLabel(result.loop.startMs)} – ${this.cueLabel(result.loop.endMs)}`);
  }

  private cueLabel(ms: number): string {
    const total = Math.max(0, Math.round(ms / 1000));
    return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
  }

  prevTrack(): void {
    this.muteTransitionCard();
    prev();
  }
}

export type { App as ZiluxApp };
