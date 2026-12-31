import { h, icon } from './dom';
import { SETTINGS_DETAIL_TOURS } from './settings-tours';

/**
 * 全软件操作说明与提示联动。
 *
 * 和 `navDockGuide` 的一次性小卡片不同，这里是可复用的导览引擎：
 *  - 每段导览是一串步骤，步骤可以指向任意真实控件（聚光 + 气泡），
 *    也可以在进入这一步前先点开对应页面/面板，做到“讲到哪、带到哪”。
 *  - 步骤目标暂时不在 DOM 里时会等页面挂载，最多等 6 秒，不会指空气。
 *  - 进入新页面时弹一条一次性提示，点“看说明”直接进入该页导览。
 *  - 设置里的各分类也沿用同一套一次性提示；每个分类只在真正打开时记一次。
 *  - 设置里和导航条上都有“操作说明”入口，随时可以重看。
 *
 * 规矩沿用全站：入场 + 反向出场 + 打断先收尾；存储不可用时按已看过处理。
 */

export const GUIDE_VERSION = 1;
const TOUR_KEY = (id: string): string => `zilux2.guide.tour.${id}`;
const PAGE_KEY = 'zilux2.guide.pages';
const TIPS_ENABLED_KEY = 'zilux2.guide.pageTips';
const GUIDE_CHANGE_EVENT = 'zilux2:guide-change';

type Placement = 'auto' | 'top' | 'bottom' | 'left' | 'right' | 'center';
type Target = string | (() => HTMLElement | null);

export interface GuideStep {
  /** CSS 选择器，或返回元素的函数。找不到时会等页面挂载。 */
  target?: Target;
  title: string;
  body: string;
  placement?: Placement;
  /** 进入这一步前执行；目标还不在 DOM 里时执行，避免前进时重复点开。 */
  before?: () => void;
  /** 目标一直在 DOM 里、但需要切换它所在的页签时置 true，前进、后退与圆点跳转都执行 before。 */
  always?: boolean;
  /** 点“上一步”离开这一步时执行，把页签/面板恢复到上一步的状态。 */
  back?: () => void;
  /** 目标周围留白，默认 8px。 */
  padding?: number;
  /** 等待目标出现的上限，默认 2500ms。 */
  waitMs?: number;
}

export interface GuideTour {
  id: string;
  group: string;
  title: string;
  subtitle: string;
  icon: string;
  steps: GuideStep[];
}

/** 是否需要执行这一步的页签准备动作。always 步骤的导航是幂等的，前后退和圆点跳转都要重放。 */
export function shouldPrepareGuideStep(
  step: Pick<GuideStep, 'before' | 'always'>,
  backward: boolean,
  targetPresent: boolean,
): boolean {
  return Boolean(step.before && (step.always || (!backward && !targetPresent)));
}

const click = (selector: string): void => {
  document.querySelector<HTMLElement>(selector)?.click();
};

/** 播放条只在 hover 时展开；引导里主动送一次 pointerenter，避免聚光落在收起的条上。 */
const revealPlayerbar = (): void => {
  document.querySelector('.playerbar')?.dispatchEvent(new PointerEvent('pointerenter'));
};

/** 有些按钮只听 pointerdown（歌词入口、播放条控件），单发 click 不会生效。 */
const tap = (selector: string): void => {
  const el = document.querySelector<HTMLElement>(selector);
  if (!el) return;
  const opts = { bubbles: true, cancelable: true, button: 0, pointerId: 1 } as PointerEventInit;
  el.dispatchEvent(new PointerEvent('pointerdown', opts));
  el.dispatchEvent(new PointerEvent('pointerup', opts));
  el.click();
};

/** 桌面背景歌词开着时，第一次点只提示、第二次才切回软件内；引导里补一次点击。 */
const openLyricsFromGuide = (): void => {
  if (document.querySelector('.lyrics-view')) return;
  tap('[data-guide="pb-lyrics"]');
  window.setTimeout(() => {
    if (!document.querySelector('.lyrics-view')) tap('[data-guide="pb-lyrics"]');
  }, 140);
};

const closeQuickFromGuide = (): void => {
  if (document.querySelector('.quick.is-open')) click('.pb-quick');
};

const openQuickLyricsFromGuide = (): void => {
  if (!document.querySelector('.quick.is-open')) click('.pb-quick');
  click('[data-guide="quick-tab-lyrics"]');
};

const closeSearchFromGuide = (): void => {
  if (document.querySelector('.search-pop.is-open')) click('.search-dock');
};

const closeSettingsFromGuide = (): void => {
  document.querySelector<HTMLElement>('.sheet-head .icon-btn')?.click();
};

const BASE_TOURS: GuideTour[] = [
  {
    id: 'start',
    group: '入门',
    title: '第一次用 Zilux2',
    subtitle: '导航、搜索、首页、播放条与设置',
    icon: 'compass',
    steps: [
      {
        target: '.rail.nav-dock',
        title: '导航条会自己让位',
        body: '首页一直停在顶部；其它页面鼠标靠近才出来，停 5 秒自动收起。右键可以随时召唤，拖动条身能换位置。',
        placement: 'bottom',
        padding: 12,
      },
      {
        target: '.search-dock',
        title: '一处搜索，多个平台',
        body: '点搜索框展开，边打边搜；Enter 看全部结果，Esc 收起。搜索会按你勾选的平台一起找。',
        placement: 'bottom',
        before: () => click('.search-dock'),
        always: true,
        back: closeSearchFromGuide,
      },
      {
        target: '.home-host',
        title: '首页是总入口',
        body: '今日推荐、平台收藏、最近播放和榜单都在这一页。点卡片进去，返回时位置会保留。',
        placement: 'bottom',
      },
      {
        target: '.playerbar',
        title: '播放条',
        body: '鼠标移到底部会展开。封面和「词」进歌词页；进度条上的暖色带是自动过渡区间，浅色底是已缓冲。',
        placement: 'top',
        before: revealPlayerbar,
        always: true,
      },
      {
        target: '[data-guide="nav-settings"]',
        title: '需要时再进设置',
        body: '所有开关即时生效。设置里的「操作说明」可以重看任意一段导览。',
        placement: 'bottom',
      },
    ],
  },
  {
    id: 'library',
    group: '页面',
    title: '曲库与收藏',
    subtitle: '喜欢的音乐、最近播放、推荐、歌单与本地',
    icon: 'heart',
    steps: [
      {
        target: '[data-guide="nav-liked"]',
        title: '我喜欢的音乐',
        body: '各平台收藏与本地收藏合在这里，标题旁可以切换来源；双击导航图标会直接从第一首开播。',
        placement: 'bottom',
      },
      {
        target: '[data-guide="nav-recent"]',
        title: '最近播放',
        body: '按时间倒序记录听过的歌；点封面或行进入播放，双击导航图标直接播。',
        placement: 'bottom',
      },
      {
        target: '[data-guide="nav-recommend"]',
        title: '推荐与场景',
        body: '「推荐」放每日推荐和猜你喜欢；旁边「场景」按心情挑歌单，不知道听什么时从这里开始。',
        placement: 'bottom',
      },
      {
        target: '[data-guide="nav-playlists"]',
        title: '歌单与本地曲库',
        body: '自建歌单在「我的歌单」；本地文件在「本地曲库」，可在设置里管理监视文件夹。',
        placement: 'bottom',
      },
      {
        target: '[data-guide="nav-discover"]',
        title: '发现',
        body: '榜单、播客、新歌和更多歌单都在这里；顶部搜索可以跨平台找歌。',
        placement: 'bottom',
      },
    ],
  },
  {
    id: 'player',
    group: '播放与歌词',
    title: '播放条与控制',
    subtitle: '切歌、跳转、收藏、音质、队列与迷你窗',
    icon: 'play',
    steps: [
      {
        target: '.playerbar',
        title: '播放条会自动展开',
        body: '平时收在底部，鼠标移上去展开；移开后自己收回去，不挡内容。',
        placement: 'top',
        padding: 10,
        before: revealPlayerbar,
        always: true,
      },
      {
        target: '.pb-controls',
        title: '上一首 / 播放 / 下一首',
        body: '空格播放或暂停，Alt + ← / → 切歌。悬停展开时用 pointerdown 触发，按下去就生效。',
        placement: 'top',
      },
      {
        target: '.pb-progress',
        title: '进度条',
        body: '点击或拖动跳转；暖色带是自动过渡区间，浅色底是已缓冲，底停在原地说明网络或读取卡住了。',
        placement: 'top',
      },
      {
        target: '.pb-actions',
        title: '收藏、评论、下载与人声分离',
        body: '红心收藏当前曲；评论看热评；人声分离在原声 / 伴奏 / 人声之间循环；这里还有待播队列。',
        placement: 'top',
      },
      {
        target: '.pb-extra',
        title: '歌词、音量与迷你窗',
        body: '「词」进整窗歌词；音量条支持滚轮；最右边的迷你按钮把播放器变成置顶小窗。',
        placement: 'top',
      },
    ],
  },
  {
    id: 'lyrics',
    group: '播放与歌词',
    title: '歌词页',
    subtitle: '整窗歌词、效果切换与退出方式',
    icon: 'lyrics',
    steps: [
      {
        target: () => document.querySelector('.lyrics-view') ?? document.querySelector('[data-guide="pb-lyrics"]'),
        title: '从这里进歌词',
        body: '点封面或「词」进入整窗歌词；如果桌面背景歌词开着，连续点两次会切回软件内歌词。已经打开时，这一步会直接指向歌词页。',
        placement: 'top',
      },
      {
        target: '.lyrics-view',
        title: '整窗歌词',
        body: '歌词页盖住整个窗口，背景是模糊封面；按 Esc 或点封面退出。',
        placement: 'center',
        before: openLyricsFromGuide,
        always: true,
      },
      {
        target: '.lyrics-view',
        title: '效果是按需加载的',
        body: '每种歌词效果只创建自己需要的舞台，切效果不会把整页重开；换效果后第一句会重新对齐。',
        placement: 'center',
      },
    ],
  },
  {
    id: 'wallpaper',
    group: '页面',
    title: '动态壁纸',
    subtitle: '素材库、当前壁纸与桌面接管',
    icon: 'picture',
    steps: [
      {
        target: '[data-guide="nav-wallpapers"]',
        title: '动态壁纸入口',
        body: '视频、图片和工坊素材都在这里；选中后由桌面壁纸插件铺到电脑桌面，不占用软件页面。',
        placement: 'bottom',
      },
      {
        target: '.wallpaper-page .wp-toolbar',
        title: '搜索、筛选与导入',
        body: '顶部可以搜索、按标签筛选、导入本地文件或重新扫描；网格密度也能在这里切。',
        placement: 'bottom',
        before: () => click('[data-guide="nav-wallpapers"]'),
      },
      {
        target: '.wp-current',
        title: '当前壁纸',
        body: '这里显示正在用的壁纸，可以直接暂停、换一张、改画布设置或接管桌面。',
        placement: 'bottom',
      },
      {
        target: '.wp-grid',
        title: '素材库',
        body: '点卡片打开素材详情，Ctrl + 点击多选；选中后底部会出现收藏、移出库等批量操作。',
        placement: 'top',
      },
    ],
  },
  {
    id: 'settings',
    group: '设置',
    title: '设置与个性化',
    subtitle: '分类、即时生效与操作说明入口',
    icon: 'sliders',
    steps: [
      {
        target: '[data-guide="nav-settings"]',
        title: '设置入口',
        body: '导航条最下面的滑杆按钮；所有设置都在一个居中大弹窗里，改完立刻生效。',
        placement: 'bottom',
      },
      {
        target: '.settings-layout',
        title: '左侧分类，右侧内容',
        body: '左边按用途分组；右边是当前分类的开关。方向键可以在分类之间移动。',
        placement: 'center',
        before: () => {
          click('[data-guide="nav-settings"]');
          click('[data-guide="settings-general"]');
        },
        back: closeSettingsFromGuide,
      },
      {
        target: '.settings-pane-note',
        title: '每类都有功能说明',
        body: '每个分类顶部会写清这一页管什么；左侧分类悬停也能看到同一句。具体开关旁边还有细说明，不需要逐个试。',
        placement: 'bottom',
      },
      {
        target: '[data-guide="settings-guide"]',
        title: '操作说明',
        body: '这里可以重看任意一段导览，也可以关掉“进入新页面时显示提示”。',
        placement: 'bottom',
        before: () => click('[data-guide="settings-guide"]'),
        always: true,
        back: () => click('[data-guide="settings-general"]'),
      },
    ],
  },
  {
    id: 'quick',
    group: '快捷设置',
    title: '快捷设置八个页签',
    subtitle: '从播放条右下角一次调完常用项',
    icon: 'equalizer',
    steps: [
      {
        target: '.pb-quick',
        title: '快捷设置入口',
        body: '播放条右侧的滑杆按钮；不打断当前播放，改完立刻生效。',
        placement: 'top',
      },
      {
        target: '.quick-panel',
        title: '一块面板，八个页签',
        body: '页面、歌词、词幕、播放、音效、试听、过渡、下载；「页面」管页面背景，「词幕」管背景歌词。文字动效工作台放在「歌词」页的效果设置里，投送设备在导航条「投送」里，都不再单独占页签。',
        placement: 'center',
        before: () => { if (!document.querySelector('.quick.is-open')) click('.pb-quick'); },
        always: true,
        back: closeQuickFromGuide,
      },
      {
        target: '.quick-now',
        title: '正在播放',
        body: '封面、歌名、歌手、音质与收藏都在顶部常驻；切页签时只缩小，不会消失。',
        placement: 'bottom',
        back: () => click('[data-guide="quick-tab-cover"]'),
      },
      {
        target: '.quick-tabs',
        title: '页签栏',
        body: '每个页签只放同类功能：歌词效果在「歌词」，混音与音量在「音效」，自动过渡在「过渡」。',
        placement: 'top',
      },
      {
        target: '[data-guide="quick-settings-link"]',
        title: '完整设置在这里',
        body: '快捷页只放常用项；右上角齿轮会打开当前页对应的完整设置分类，关掉设置就回到这一页。',
        placement: 'left',
        before: () => { if (!document.querySelector('.quick.is-open')) click('.pb-quick'); },
        always: true,
      },
      {
        target: '[data-guide="quick-tab-lyrics"]',
        title: '歌词页',
        body: '播放效果、歌词颜色、歌词样式、字体、译文与效果设置都在这里；切到画布效果后，DOM 样式会自动收起。',
        placement: 'top',
        before: openQuickLyricsFromGuide,
        always: true,
      },
    ],
  },
  {
    id: 'effects',
    group: '歌词效果',
    title: '画面效果与自定义',
    subtitle: '九种歌词画面，各自的参数面板',
    icon: 'sparkle',
    steps: [
      {
        target: '.pb-quick',
        title: '从快捷设置进',
        body: '歌词效果的所有入口都在快捷设置里，不需要先打开歌词页。',
        placement: 'top',
      },
      {
        target: '[data-guide="quick-tab-lyrics"]',
        title: '先选歌词页',
        body: '打开「歌词」页签，最上面就是播放效果档位。',
        placement: 'top',
        before: () => { if (!document.querySelector('.quick.is-open')) click('.pb-quick'); },
        always: true,
        back: closeQuickFromGuide,
      },
      {
        target: '.quick-effect-seg',
        title: '播放效果档位',
        body: '默认、纯字、房间、唱片、拼合、文闪、重合、话语；每个档位是独立的画面引擎。',
        placement: 'top',
        before: openQuickLyricsFromGuide,
        always: true,
        back: () => click('[data-guide="quick-tab-cover"]'),
      },
      {
        target: '[data-guide="quick-effect-settings"]',
        title: '效果设置',
        body: '按钮会变成当前效果的「文字设置 / 房间设置 / 唱片设置…」；点开就是该效果自己的参数面板，改完即时保存。',
        placement: 'top',
        before: openQuickLyricsFromGuide,
        always: true,
        back: () => {
          closeSettingsFromGuide();
          openQuickLyricsFromGuide();
        },
      },
      {
        target: '.quick-body',
        title: '公共项仍可调',
        body: '歌词颜色、纯色色板、歌词样式、动效强度、字体与底部翻译对多数效果通用；画布效果不吃的项会自动收起。',
        placement: 'center',
        before: openQuickLyricsFromGuide,
        always: true,
        back: openQuickLyricsFromGuide,
      },
    ],
  },
  {
    id: 'discover',
    group: '页面',
    title: '搜索与发现',
    subtitle: '跨平台搜索、榜单与播客',
    icon: 'search',
    steps: [
      {
        target: '.search-dock',
        title: '先从这里搜',
        body: '点一下展开，输入歌名或歌手；结果会边打边出，Enter 进入完整结果页。',
        placement: 'bottom',
        before: () => click('.search-dock'),
      },
      {
        target: '[data-guide="nav-discover"]',
        title: '发现页',
        body: '榜单、播客、新歌和推荐歌单都在这里；卡片会按当前平台和地区更新。',
        placement: 'bottom',
      },
      {
        target: '.wall-head',
        title: '结果页的头部',
        body: '标题下面是来源和数量；右边的按钮可以播放全部、收藏或换一批。',
        placement: 'bottom',
        before: () => click('[data-guide="nav-discover"]'),
        always: true,
      },
      {
        target: '.wall-grid',
        title: '结果网格',
        body: '点封面进入歌单或播放；右上角的平台角标能看出这首歌来自哪里。',
        placement: 'top',
      },
    ],
  },
];

/** 原有跨页面导览之后紧接设置各分类的逐项详解，让「设置」不再只有一页概览。 */
const TOURS: GuideTour[] = BASE_TOURS.flatMap((tour) => (
  tour.id === 'settings' ? [tour, ...SETTINGS_DETAIL_TOURS] : [tour]
));

const PAGE_TIPS: Record<string, { tour: string; text: string }> = {
  home: { tour: 'start', text: '第一次用？花 40 秒认识导航、搜索、首页和播放条。' },
  liked: { tour: 'library', text: '这里合并各平台收藏与本地收藏；标题旁可以切换来源。' },
  recent: { tour: 'library', text: '最近播放按时间倒序；点封面或行直接进入播放。' },
  recommend: { tour: 'library', text: '推荐页放每日推荐和猜你喜欢；旁边「场景」按你在这台电脑上的真实听歌记录整理歌单。' },
  moods: { tour: 'library', text: '场景页按本机听歌记录分成常听、最近常听、久未重听和最爱的歌手四列，每列都能整列播放或存为智能歌单。' },
  discover: { tour: 'discover', text: '发现页有榜单、播客和新歌；顶部搜索可以跨平台找歌。' },
  playlists: { tour: 'library', text: '自建歌单集中在这里；点歌单进入详情，拖拽可以排序。' },
  local: { tour: 'library', text: '本地曲库读取你选择的文件夹；监视目录在设置里管理。' },
  wallpapers: { tour: 'wallpaper', text: '动态壁纸支持视频和图片；选中后由插件铺到电脑桌面，不再占用软件页面。' },
  stats: { tour: 'library', text: '收听统计来自本机播放历史；可以按时间和平台查看。' },
  airplay: { tour: 'player', text: '投送把当前播放送到局域网设备；没有宿主时按钮会禁用。' },
  lyrics: { tour: 'lyrics', text: '歌词页整窗覆盖；Esc 或点封面退出，播放条会自动隐藏。' },
};

/**
 * 设置左侧分类（app.ts 里的面板 key）各自对应的首次提示。
 * key 与 tour id 分开写：面板 key 有 systemAudio、micMix 等驼峰命名，导览 id 使用短横线。
 * 提示只在对应分类真正打开且没有其他导览/弹层打断时展示，并沿用 PAGE_KEY 记录已读。
 */
export const SETTINGS_PANE_TIPS: Record<string, { tour: string; text: string }> = {
  general: {
    tour: 'settings-general',
    text: '第一次来「通用」？用 8 步看看启动画面、关闭行为和桌面歌词。',
  },
  appearance: {
    tour: 'settings-appearance',
    text: '界面、明暗、迷你窗和页面背景怎么调？用 9 步看清这套外观设置。',
  },
  wallpaper: {
    tour: 'settings-wallpaper',
    text: '动态壁纸还能调桌面层、转场和性能？用 10 步把这一页用明白。',
  },
  data: {
    tour: 'settings-data',
    text: '清理缓存怕误删？用 6 步分清设置预设、缓存、个人库和本地文件夹。',
  },
  playback: {
    tour: 'settings-playback',
    text: '从音源、输出到定时停止，用 6 步了解播放、自动播放和睡眠。',
  },
  systemAudio: {
    tour: 'settings-system-audio',
    text: '系统声音和软件音量有什么区别？3 步分清 Windows 默认设备切换。',
  },
  micMix: {
    tour: 'settings-mic-mix',
    text: '想把音乐和说话声一起送进直播？4 步了解虚拟线、音量与试音。',
  },
  sound: {
    tour: 'settings-sound',
    text: '淡入淡出、人声保留、响度和夜间模式，5 步调出喜欢的听感。',
  },
  eq: {
    tour: 'settings-eq',
    text: '不懂频段也能调音：5 步认识快速预设、十段均衡和自定义曲线。',
  },
  preview: {
    tour: 'settings-preview',
    text: '浏览时想先听一小段？4 步读懂试听起点、延迟与点击接管。',
  },
  transition: {
    tour: 'settings-transition',
    text: '自动放下一首怎么接得更顺？7 步认识时长、风格、对齐与试放。',
  },
  analysis: {
    tour: 'settings-analysis',
    text: '节拍、拍号和人声段落怎么看？3 步读懂分析，以及跟拍怎样只影响过渡。',
  },
  models: {
    tour: 'settings-models',
    text: '六轨分离需要哪些模型？3 步看懂模型状态、运行后端和 CPU／GPU 选择。',
  },
  shortcuts: {
    tour: 'settings-shortcuts',
    text: '想用键盘控制播放？6 步了解全局组合、系统媒体键和窗口内按键。',
  },
  downloads: {
    tour: 'settings-downloads',
    text: '下载的文件去了哪里？6 步看懂保存位置、音质、并发与完成后动作。',
  },
  liveOutput: {
    tour: 'settings-live-output',
    text: '想把歌词效果送进 OBS？5 步看懂浏览器源、画布与播放效果。',
  },
  updates: {
    tour: 'settings-updates',
    text: '新版怎么查、怎样装？6 步了解检查频率、安装方式和可信更新源。',
  },
  account: {
    tour: 'settings-account',
    text: '多个音乐平台怎么分别登录？3 步查看各平台账号状态和掉线提醒。',
  },
  developer: {
    tour: 'settings-developer',
    text: '遇到问题先看哪里？6 步了解运行信息、性能浮层、混音观测和反馈模板。',
  },
};

/* ------------------------------------------------------------------ */
/* 存储                                                                */
/* ------------------------------------------------------------------ */

function readNumber(key: string): number {
  try {
    const value = Number(localStorage.getItem(key) ?? 0);
    return Number.isFinite(value) ? value : 0;
  } catch {
    return 0;
  }
}

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function writeJson(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* 存不了就只在本次会话里生效 */
  }
}

export function guideTourSeen(id: string): boolean {
  return readNumber(TOUR_KEY(id)) >= GUIDE_VERSION;
}

function markTourSeen(id: string): void {
  try {
    localStorage.setItem(TOUR_KEY(id), String(GUIDE_VERSION));
  } catch {
    /* 忽略 */
  }
  notifyChange();
}

export function guideTipsEnabled(): boolean {
  try {
    return localStorage.getItem(TIPS_ENABLED_KEY) !== '0';
  } catch {
    return true;
  }
}

function setTipsEnabled(enabled: boolean): void {
  try {
    localStorage.setItem(TIPS_ENABLED_KEY, enabled ? '1' : '0');
  } catch {
    /* 忽略 */
  }
  if (!enabled) dismissGuidePageTip();
  notifyChange();
}

function pageSeen(key: string): boolean {
  return (readJson<Record<string, number>>(PAGE_KEY, {})[key] ?? 0) >= GUIDE_VERSION;
}

function markPageSeen(key: string): void {
  const map = readJson<Record<string, number>>(PAGE_KEY, {});
  map[key] = GUIDE_VERSION;
  writeJson(PAGE_KEY, map);
}

export function resetGuideProgress(): void {
  try {
    for (const tour of TOURS) localStorage.removeItem(TOUR_KEY(tour.id));
    localStorage.removeItem(PAGE_KEY);
  } catch {
    /* 忽略 */
  }
  notifyChange();
}

function notifyChange(): void {
  window.dispatchEvent(new CustomEvent(GUIDE_CHANGE_EVENT));
}

export function onGuideChange(listener: () => void): () => void {
  window.addEventListener(GUIDE_CHANGE_EVENT, listener);
  return () => window.removeEventListener(GUIDE_CHANGE_EVENT, listener);
}

export function guideUnseenCount(): number {
  return TOURS.filter((tour) => !guideTourSeen(tour.id)).length;
}

/* ------------------------------------------------------------------ */
/* 导览引擎                                                            */
/* ------------------------------------------------------------------ */

interface ActiveTour {
  close: (completed: boolean) => void;
}

let activeTour: ActiveTour | null = null;

export function isGuideTourOpen(): boolean {
  return activeTour !== null;
}

function resolveTarget(target: Target | undefined): HTMLElement | null {
  if (!target) return null;
  const el = typeof target === 'function' ? target() : document.querySelector<HTMLElement>(target);
  if (!el || !el.isConnected) return null;
  // hidden 可能被作者的 display 规则覆盖，不能只靠尺寸判断是否真的展示给用户。
  if (el.closest('[hidden]')) return null;
  const style = window.getComputedStyle(el);
  if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') return null;
  const rect = el.getBoundingClientRect();
  if (rect.width < 1 && rect.height < 1) return null;
  return el;
}

async function waitForTarget(target: Target | undefined, timeout: number): Promise<HTMLElement | null> {
  const started = performance.now();
  let el = resolveTarget(target);
  while (!el && performance.now() - started < timeout) {
    await new Promise((resolve) => window.setTimeout(resolve, 120));
    el = resolveTarget(target);
  }
  return el;
}

const clamp = (value: number, min: number, max: number): number => Math.min(Math.max(value, min), Math.max(min, max));

export function showGuideTour(id: string): Promise<boolean> {
  if (activeTour) {
    activeTour.close(false);
    activeTour = null;
  }
  const tour = TOURS.find((item) => item.id === id);
  if (!tour) return Promise.resolve(false);

  let index = 0;
  let closed = false;
  let closeTimer = 0;
  let placeTimer = 0;
  let resizeObserver: ResizeObserver | null = null;

  const layer = h('div', { class: 'guide-layer', role: 'dialog', 'aria-modal': 'true', 'aria-label': tour.title });
  layer.dataset.tour = id;
  layer.dataset.steps = String(tour.steps?.length ?? -1);
  const spot = h('div', { class: 'guide-spot', 'aria-hidden': 'true' });
  const kicker = h('span', { class: 'guide-kicker', text: tour.group });
  const count = h('span', { class: 'guide-count', text: '' });
  const closeBtn = h('button', { class: 'guide-close', type: 'button', title: '关闭', 'aria-label': '关闭' }, icon('close', 15));
  const title = h('h3', { class: 'guide-title', 'aria-live': 'polite', 'aria-atomic': 'true' });
  const body = h('p', { class: 'guide-body', 'aria-live': 'polite', 'aria-atomic': 'true' });
  const dots = h('div', { class: 'guide-dots', role: 'group', 'aria-label': '步骤' });
  const prevBtn = h('button', { class: 'guide-btn', type: 'button', text: '上一步' });
  const nextBtn = h('button', { class: 'guide-btn is-primary', type: 'button', text: '下一步' });
  const skipBtn = h('button', { class: 'guide-btn is-ghost', type: 'button', text: '跳过' });
  const card = h(
    'div',
    { class: 'guide-card' },
    h('div', { class: 'guide-card-head' }, kicker, count, closeBtn),
    title,
    body,
    dots,
    h('div', { class: 'guide-card-actions' }, skipBtn, h('div', { class: 'guide-card-nav' }, prevBtn, nextBtn)),
  );
  layer.append(spot, card);
  document.body.append(layer);
  // 引导期间点卡片不能当成“点了面板外面”：快捷设置/搜索/账号等都有 document pointerdown
  // 的收起逻辑，不拦住会在翻到下一步的瞬间把刚展开的面板收回去。
  card.addEventListener('pointerdown', (event) => event.stopPropagation());
  card.addEventListener('click', (event) => event.stopPropagation());
  document.querySelector('.app')?.classList.add('is-guide-tour');
  card.style.left = `${Math.round((window.innerWidth - 400) / 2)}px`;
  card.style.top = `${Math.round((window.innerHeight - 220) / 2)}px`;
  requestAnimationFrame(() => {
    layer.classList.add('is-in');
    card.classList.add('is-in');
  });

  const done = new Promise<boolean>((resolve) => {
    const finish = (completed: boolean): void => {
      if (closed) return;
      closed = true;
      markTourSeen(tour.id);
      window.clearTimeout(closeTimer);
      window.clearInterval(placeTimer);
      window.removeEventListener('resize', place);
      document.removeEventListener('keydown', onKey, true);
      resizeObserver?.disconnect();
      resizeObserver = null;
      layer.classList.add('is-out');
      closeTimer = window.setTimeout(() => {
        layer.remove();
        if (activeTour?.close === close) activeTour = null;
        if (!activeTour) document.querySelector('.app')?.classList.remove('is-guide-tour');
        resolve(completed);
      }, 220);
    };

    const close = (completed: boolean): void => finish(completed);
    activeTour = { close };

    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        close(false);
      } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        void go(1);
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault();
        void go(-1);
      }
    };

    const go = async (delta: number): Promise<void> => {
      if (closed) return;
      const next = index + delta;
      if (next < 0) return;
      if (next >= tour.steps.length) {
        close(true);
        return;
      }
      if (delta < 0) {
        try {
          tour.steps[index]?.back?.();
        } catch {
          /* 回退动作失败就按静止状态处理 */
        }
      }
      index = next;
      await render(delta < 0);
    };

    const place = (): void => {
      if (closed) return;
      const step = tour.steps[index];
      const el = resolveTarget(step.target);
      const width = card.offsetWidth || 348;
      const height = card.offsetHeight || 220;
      if (!el) {
        spot.style.display = 'none';
        layer.classList.add('is-center');
        card.style.left = `${Math.round((window.innerWidth - width) / 2)}px`;
        card.style.top = `${Math.round((window.innerHeight - height) / 2)}px`;
        return;
      }
      layer.classList.remove('is-center');
      const pad = step.padding ?? 8;
      const rect = el.getBoundingClientRect();
      const spotLeft = clamp(rect.left - pad, 4, window.innerWidth - 8);
      const spotTop = clamp(rect.top - pad, 4, window.innerHeight - 8);
      const spotWidth = Math.max(8, rect.width + pad * 2);
      const spotHeight = Math.max(8, rect.height + pad * 2);
      spot.style.display = '';
      spot.style.left = `${Math.round(spotLeft)}px`;
      spot.style.top = `${Math.round(spotTop)}px`;
      spot.style.width = `${Math.round(spotWidth)}px`;
      spot.style.height = `${Math.round(spotHeight)}px`;

      const gap = 14;
      const placement = step.placement ?? 'auto';
      let left = rect.left + rect.width / 2 - width / 2;
      let top = rect.bottom + pad + gap;
      if (placement === 'top') top = rect.top - pad - gap - height;
      else if (placement === 'bottom') top = rect.bottom + pad + gap;
      else if (placement === 'left') {
        left = rect.left - pad - gap - width;
        top = rect.top + rect.height / 2 - height / 2;
      } else if (placement === 'right') {
        left = rect.right + pad + gap;
        top = rect.top + rect.height / 2 - height / 2;
      } else if (placement === 'center') {
        left = (window.innerWidth - width) / 2;
        top = (window.innerHeight - height) / 2;
      } else if (top + height > window.innerHeight - 12 && rect.top - pad - gap - height > 12) {
        top = rect.top - pad - gap - height;
      }
      left = clamp(left, 12, window.innerWidth - width - 12);
      top = clamp(top, 12, window.innerHeight - height - 12);
      card.style.left = `${Math.round(left)}px`;
      card.style.top = `${Math.round(top)}px`;
    };

    const render = async (backward = false): Promise<void> => {
      const step = tour.steps[index];
      card.classList.add('is-swapping');
      // always 表示导航是幂等的：前进、后退和圆点跳转都要重新切到该步所在的页。
      // 普通步骤仍只在前进且目标还没出现时执行，保留原有的回退语义。
      if (shouldPrepareGuideStep(step, backward, Boolean(resolveTarget(step.target)))) {
        try {
          step.before?.();
        } catch {
          /* 页面没接住就按找不到目标处理 */
        }
      }
      // 先把这一步讲清楚，再去找目标；目标暂时不在或收起时也不会空着卡 6 秒。
      kicker.textContent = tour.group;
      count.textContent = `${index + 1} / ${tour.steps.length}`;
      title.textContent = step.title;
      body.textContent = step.body;
      dots.replaceChildren();
      tour.steps.forEach((item, dotIndex) => {
        const dot = h('button', {
          class: `guide-dot${dotIndex === index ? ' is-on' : ''}`,
          type: 'button',
          title: item.title,
          'aria-label': `第 ${dotIndex + 1} 步：${item.title}`,
          'aria-current': dotIndex === index ? 'step' : undefined,
        });
        dot.addEventListener('click', () => {
          if (closed || dotIndex === index) return;
          index = dotIndex;
          void render();
        });
        dots.append(dot);
      });
      prevBtn.disabled = index === 0;
      nextBtn.textContent = index === tour.steps.length - 1 ? '完成' : '下一步';
      requestAnimationFrame(() => {
        card.classList.remove('is-swapping');
        place();
      });

      const el = await waitForTarget(step.target, step.waitMs ?? 2500);
      if (closed) return;
      if (el) el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      resizeObserver?.disconnect();
      resizeObserver = el ? new ResizeObserver(place) : null;
      if (el && resizeObserver) resizeObserver.observe(el);
      place();
    };

    const onNext = (): void => void go(1);
    const onPrev = (): void => void go(-1);
    const onSkip = (): void => close(false);
    const onClose = (): void => close(false);
    nextBtn.addEventListener('click', onNext);
    prevBtn.addEventListener('click', onPrev);
    skipBtn.addEventListener('click', onSkip);
    closeBtn.addEventListener('click', onClose);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', place);
    placeTimer = window.setInterval(place, 300);

    if (tour.steps.length === 0) {
      finish(true);
    } else {
      void render().catch((err) => {
        layer.dataset.error = String(err);
        console.error('[guide] render failed', err);
      });
    }
  });

  return done;
}

/* ------------------------------------------------------------------ */
/* 操作说明中心                                                        */
/* ------------------------------------------------------------------ */

let hub: HTMLElement | null = null;

function buildTourRow(tour: GuideTour, onStart: () => void): HTMLElement {
  const seen = guideTourSeen(tour.id);
  const button = h('button', {
    class: `guide-row-btn${seen ? '' : ' is-new'}`,
    type: 'button',
    text: seen ? '重看' : '开始',
  });
  button.addEventListener('click', onStart);
  return h(
    'div',
    { class: 'guide-row' },
    h('span', { class: 'guide-row-icon' }, icon(tour.icon, 18)),
    h(
      'div',
      { class: 'guide-row-main' },
      h('div', { class: 'guide-row-title', text: tour.title }),
      h('div', { class: 'guide-row-sub', text: `${tour.subtitle} · ${tour.steps.length} 步` }),
    ),
    h('span', { class: `guide-row-state${seen ? '' : ' is-new'}`, text: seen ? '已看过' : '未读' }),
    button,
  );
}

function buildGuideSwitch(initial: boolean, onChange: (next: boolean) => void): HTMLButtonElement {
  const sw = h('button', {
    class: `guide-toggle${initial ? ' is-on' : ''}`,
    type: 'button',
    role: 'switch',
    'aria-checked': initial ? 'true' : 'false',
    'aria-label': '进入新页面时显示操作提示',
  }, h('span', { class: 'guide-toggle-knob' }));
  sw.addEventListener('click', () => {
    const next = !sw.classList.contains('is-on');
    sw.classList.toggle('is-on', next);
    sw.setAttribute('aria-checked', next ? 'true' : 'false');
    onChange(next);
  });
  return sw;
}

export function openGuideHub(): void {
  if (hub) return;
  const layer = h('div', { class: 'guide-hub-layer', role: 'dialog', 'aria-modal': 'true', 'aria-label': '操作说明' });
  const list = h('div', { class: 'guide-hub-list' });
  const panel = h('div', { class: 'guide-hub', 'data-guide': 'guide-hub' });
  let closing = false;

  const close = (): void => {
    if (closing) return;
    closing = true;
    layer.classList.add('is-out');
    document.removeEventListener('keydown', onKey, true);
    window.setTimeout(() => {
      layer.remove();
      hub = null;
    }, 200);
  };

  const onKey = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    close();
  };

  const renderList = (): void => {
    list.replaceChildren();
    const groups = new Map<string, GuideTour[]>();
    for (const tour of TOURS) {
      const bucket = groups.get(tour.group);
      if (bucket) bucket.push(tour);
      else groups.set(tour.group, [tour]);
    }
    for (const [group, tours] of groups) {
      list.append(h('div', { class: 'guide-hub-group', text: group }));
      for (const tour of tours) {
        list.append(buildTourRow(tour, () => {
          close();
          window.setTimeout(() => void showGuideTour(tour.id), 200);
        }));
      }
    }
  };

  const tipsSwitch = buildGuideSwitch(guideTipsEnabled(), (next) => setTipsEnabled(next));
  const resetBtn = h('button', { class: 'guide-text-btn', type: 'button', text: '重新显示所有提示' });
  resetBtn.addEventListener('click', () => {
    resetGuideProgress();
    renderList();
  });
  const closeBtn = h('button', { class: 'guide-close', type: 'button', title: '关闭', 'aria-label': '关闭' }, icon('close', 15));
  closeBtn.addEventListener('click', close);

  const startBtn = h('button', { class: 'guide-btn is-primary', type: 'button', text: '开始入门导览' });
  startBtn.addEventListener('click', () => {
    close();
    window.setTimeout(() => void showGuideTour('start'), 200);
  });
  panel.append(
    h('div', { class: 'guide-hub-head' },
      h('div', { class: 'guide-hub-mark' }, icon('info', 20)),
      h('div', { class: 'guide-hub-title-wrap' },
        h('h2', { class: 'guide-hub-title', text: '操作说明与提示' }),
        h('p', { class: 'guide-hub-sub', text: '全局导览讲流程，设置详解逐项讲怎么操作；讲到哪就带到哪，随时可以重看。' }),
      ),
      closeBtn,
    ),
    h('div', { class: 'guide-hub-tools' },
      h('span', { class: 'guide-hub-tool-label', text: '进入新页面时显示提示' }),
      tipsSwitch,
      h('span', { class: 'guide-hub-tool-sep' }),
      resetBtn,
    ),
    list,
    h('div', { class: 'guide-hub-foot' },
      h('span', { text: '新加的设置详解默认标为「未读」；提示开关与重看互不影响，关掉提示也不会影响功能。' }),
      startBtn,
    ),
  );
  layer.append(panel);
  layer.addEventListener('pointerdown', (event) => {
    if (event.target === layer) close();
  });
  document.body.append(layer);
  document.addEventListener('keydown', onKey, true);
  hub = layer;
  renderList();
  requestAnimationFrame(() => layer.classList.add('is-in'));
}

/* ------------------------------------------------------------------ */
/* 设置里的操作说明页                                                  */
/* ------------------------------------------------------------------ */

export function buildGuideSettingsPanel(onStart?: () => void): HTMLElement {
  const root = h('div', { class: 'section guide-settings' });
  root.append(
    h('h3', { class: 'section-title', text: '操作说明' }),
    h('p', { class: 'guide-settings-intro', text: '把全软件的常用操作串成短导览：讲到哪，就带你到那个页面和按钮。' }),
  );
  const switchRow = h('div', { class: 'guide-settings-row' });
  const switchHost = h('span', { class: 'guide-settings-switch' });
  switchRow.append(
    h('div', { class: 'guide-settings-main' },
      h('div', { class: 'field-label', text: '进入新页面时显示提示' }),
      h('div', { class: 'field-hint', text: '每个页面只提示一次；关掉后仍可从下面或导航条重看。' }),
    ),
    switchHost,
  );
  root.append(switchRow);

  const rows = h('div', { class: 'guide-settings-rows' });
  const openHub = h('button', { class: 'btn', type: 'button', text: '打开操作说明中心' });
  openHub.addEventListener('click', () => {
    onStart?.();
    window.setTimeout(() => openGuideHub(), 220);
  });
  const reset = h('button', { class: 'guide-text-btn', type: 'button', text: '重新显示所有提示' });
  reset.addEventListener('click', () => {
    resetGuideProgress();
    render();
  });
  root.append(h('div', { class: 'guide-settings-actions' }, openHub, reset), rows);

  const render = (): void => {
    switchHost.replaceChildren(buildGuideSwitch(guideTipsEnabled(), (next) => setTipsEnabled(next)));
    rows.replaceChildren();
    for (const tour of TOURS) {
      rows.append(buildTourRow(tour, () => {
        onStart?.();
        window.setTimeout(() => void showGuideTour(tour.id), 220);
      }));
    }
  };
  render();
  return root;
}

/* ------------------------------------------------------------------ */
/* 页面提示                                                            */
/* ------------------------------------------------------------------ */

let tipEl: HTMLElement | null = null;

function closePageTip(): void {
  if (!tipEl) return;
  const el = tipEl;
  tipEl = null;
  el.classList.add('is-out');
  window.setTimeout(() => el.remove(), 190);
}

/** 离开当前页面或收起点时，把还没到时间的设置页提示一起撤掉。 */
export function dismissGuidePageTip(): void {
  if (settingsTipTimer) {
    window.clearTimeout(settingsTipTimer);
    settingsTipTimer = 0;
  }
  closePageTip();
}

function showPageTip(key: string, text: string, tour: string): void {
  closePageTip();
  const card = h('div', { class: 'page-tip', role: 'status', 'data-page': key });
  const openBtn = h('button', { class: 'page-tip-open', type: 'button', text: '看说明' });
  const closeBtn = h('button', { class: 'page-tip-close', type: 'button', title: '关闭', 'aria-label': '关闭' }, icon('close', 13));
  card.append(
    h('div', { class: 'page-tip-main' },
      h('div', { class: 'page-tip-kicker', text: '操作提示' }),
      h('div', { class: 'page-tip-text', text }),
    ),
    h('div', { class: 'page-tip-actions' }, openBtn, closeBtn),
  );
  openBtn.addEventListener('click', () => {
    closePageTip();
    void showGuideTour(tour);
  });
  closeBtn.addEventListener('click', closePageTip);
  document.body.append(card);
  tipEl = card;

  let hideTimer = 0;
  const arm = (): void => {
    window.clearTimeout(hideTimer);
    hideTimer = window.setTimeout(closePageTip, 9000);
  };
  card.addEventListener('pointerenter', () => window.clearTimeout(hideTimer));
  card.addEventListener('pointerleave', arm);
  arm();
  requestAnimationFrame(() => card.classList.add('is-in'));
}

const pageAttempts = new Map<string, number>();
let settingsTipTimer = 0;

/** 当前显示的设置提示必须属于真正打开着的设置分类，避免关闭弹层或切走后还提示旧页面。 */
function settingsPaneIsActive(key: string): boolean {
  const layout = document.querySelector<HTMLElement>('.sheet:not(.is-leaving) .settings-layout');
  if (!layout) return false;
  return layout.querySelector<HTMLElement>('.settings-nav-btn.is-on')?.dataset.guide === `settings-${key}`;
}

/**
 * 打开某个设置分类时调用（包括从按钮直接打开指定分类）。
 * 与普通页面提示的区别：设置分类本身位于设置弹层内，所以要确认选中的分类仍是它，不能套用
 * 「有 .sheet 就等待」的规则；切走或关闭时取消，不算已读，下次再进仍会提醒。
 */
export function guideSettingsPaneEntered(key: string): void {
  const seenKey = `settings:${key}`;
  // 重复点击当前已选中的分类也会走到这里；已经显示的同一条提示不要被自己关掉。
  if (tipEl?.dataset.page === seenKey && guideTipsEnabled() && !isGuideTourOpen()) return;
  if (settingsTipTimer) {
    window.clearTimeout(settingsTipTimer);
    settingsTipTimer = 0;
  }
  if (tipEl?.dataset.page?.startsWith('settings:')) closePageTip();
  const tip = SETTINGS_PANE_TIPS[key];
  if (!tip || !guideTipsEnabled()) return;
  if (pageSeen(seenKey) || isGuideTourOpen()) return;
  if (document.querySelector('.guide-hub-layer')) return;
  const reveal = (attempt: number): void => {
    settingsTipTimer = 0;
    if (!guideTipsEnabled() || pageSeen(seenKey) || isGuideTourOpen()) return;
    if (!settingsPaneIsActive(key)) return;
    if (document.querySelector('.guide-hub-layer')) return;
    if (document.querySelector('.nav-guide, .quick.is-open, .login')) {
      // 首次打开时可能正好弹出导航条说明；等它收好再看用户是否还停在这个分类。
      if (attempt < 4) settingsTipTimer = window.setTimeout(() => reveal(attempt + 1), 650);
      return;
    }
    markPageSeen(seenKey);
    showPageTip(seenKey, tip.text, tip.tour);
    // 设置提示在弹层右下方出现时若用户又去点别的分类，下一次进入会及时替换。
  };
  settingsTipTimer = window.setTimeout(() => reveal(0), 550);
}

export function guidePageEntered(key: string): void {
  const tip = PAGE_TIPS[key];
  if (!tip || !guideTipsEnabled()) return;
  if (pageSeen(key) || isGuideTourOpen() || document.querySelector('.guide-hub-layer, .nav-guide')) return;
  if (document.querySelector('.sheet, .quick.is-open, .login, .splash:not(.is-done)')) {
    const tries = pageAttempts.get(key) ?? 0;
    if (tries >= 4) return;
    pageAttempts.set(key, tries + 1);
    window.setTimeout(() => guidePageEntered(key), 1800);
    return;
  }
  pageAttempts.delete(key);
  window.setTimeout(() => {
    if (isGuideTourOpen() || document.querySelector('.guide-hub-layer, .nav-guide, .sheet, .quick.is-open, .login, .splash:not(.is-done)')) {
      const tries = pageAttempts.get(key) ?? 0;
      if (tries < 4) {
        pageAttempts.set(key, tries + 1);
        window.setTimeout(() => guidePageEntered(key), 1200);
      }
      return;
    }
    markPageSeen(key);
    showPageTip(key, tip.text, tip.tour);
  }, 700);
}
