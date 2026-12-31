/**
 * 生成官方「平台插件」与「首页内容磁贴插件」源码（plugins/zilux2.platform.* / plugins/zilux2.home.*）。
 *
 * 平台插件（登录 + API + 凭据闭环）：
 *  - 清单 platform 段声明自己提供的 api / 登录方式 / 接口表；宿主 PluginPlatformPolicy 按此鉴权，
 *    PluginCredentialVault 按平台插件隔离保存账号凭据，PluginPlatformBroker 不再有硬编码平台白名单；
 *  - 插件 entry.js 自己提供账号登录面板（扫码 / 网页登录 / 校验登录态 / 退出），只通过 ctx.platform.call
 *    调用自己声明的 auth 接口，不再借用宿主全局登录界面；
 *  - 启停由宿主插件管理开关负责（PluginCatalogService.SetEnabled），停用后宿主拒绝该插件的一切平台调用。
 * 内容插件：只通过 ctx.platform.call(platform, api, op, params) 取数，清单中通过 dependencies 声明依赖的平台插件。
 *
 * 每个插件都是自包含的 ESM 文件（activate(ctx) + 内联工具函数），由宿主插件目录读取 entry.js 后
 * 以 Blob URL 动态 import；不要在这里加相对 import。
 *
 * 用法：node scripts/build-official-plugins.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..', '..');
const pluginsRoot = path.join(repoRoot, 'plugins');
// 1.1.0：平台插件改为自带登录面板 + 清单 platform 接口声明 + 凭据按插件隔离；内容插件声明 dependencies。
// 版本号变化同时让 BundledPlugins 在旧版本（1.0.0）已安装的用户机上安装新包并优先选用。
// 1.2.0：前端运行时按 permissions 强制校验 ctx.settings / quick / home / actions / storage /
// platform.call / platform.provide；官方插件补齐自己实际使用的能力声明。
// 1.4.0：平台插件不再在设置界面注册登录面板，只声明平台接口与登录方式；登录统一走宿主登录浮层与「设置 → 账号」。
// 1.5.0：平台登录模块自管——平台插件在定义里提供 login(host) 登录面板（扫码 / 本机 QQ 快捷登录 / 粘贴 Cookie /
// 汽水客户端导入 / 退出），面板 DOM 与流程都在插件 entry.js 里，只通过 ctx.platform.call 调自己声明的 auth 接口；
// 宿主登录浮层只提供外壳（平台列表 + 面板容器 + 账号状态端口）。
const PLATFORM_VERSION = '1.5.0';
// 2.1.0：首页内容插件只保留「原版磁贴」一套主题，删除其余 19 套主题的渲染、样式与描述。
// 2.2.0：新增「简约」主题（左侧导航栏 + 右侧内容的常规磁贴，仿 QQ 音乐 / 网易云音乐排布）。
const CONTENT_VERSION = '2.2.0';
const AUTHOR = 'Zilux2';
const LICENSE = 'AGPL-3.0-only';
const HOME_THEME_RUNTIME = fs.readFileSync(path.join(here, 'officialHomeThemeRuntime.js'), 'utf8');
const HOME_THEME_CSS = fs.readFileSync(path.join(here, 'officialHomeThemeStyles.css'), 'utf8');
const LOGIN_PANEL_KIT = fs.readFileSync(path.join(here, 'platformLoginPanel.js'), 'utf8');

const PLATFORMS = [
  {
    key: 'netease', name: '网易云音乐', shortName: '网易云', order: 21, auth: ['qr', 'web'],
    quickAccount: true,
    loginLabel: '网易云',
    login: {
      mode: 'netease',
      channels: [{ id: 'ptlogin', label: 'QQ 扫码' }, { id: 'netease', label: '网易云 App 扫码' }],
      defaultChannel: 'ptlogin',
      notes: { ptlogin: '使用手机 QQ 扫码登录网易云音乐', app: '使用网易云音乐 App 扫一扫登录' },
      hints: { ptlogin: ['手机 QQ 扫一扫', '在手机上确认登录网易云'], app: ['网易云音乐 App 扫一扫'] },
      quick: true,
    },
    description: '网易云音乐平台插件：声明登录方式与收藏、歌单、每日推荐、最近播放等平台接口，账号凭据由宿主隔离保存。',
    hint: '登录一次，网易云收藏 / 每日推荐 / 歌单等首页磁贴会自动读取内容。',
  },
  {
    key: 'qq', name: 'QQ 音乐', shortName: 'QQ音乐', order: 22, auth: ['qr', 'web'],
    quickAccount: true,
    loginLabel: 'QQ 音乐',
    login: {
      mode: 'qq',
      notes: { default: '支持手机 QQ、微信、QQ 音乐 App 扫码登录' },
      hints: { default: ['手机 QQ 扫码', '微信扫一扫', 'QQ 音乐 App 扫码'] },
      quick: true,
    },
    description: 'QQ 音乐平台插件：声明登录方式与收藏、歌单、每日推荐、猜你喜欢等平台接口，账号凭据由宿主隔离保存。',
    hint: '登录一次，QQ 音乐收藏 / 每日推荐 / 猜你喜欢等首页磁贴会自动读取内容。',
  },
  {
    key: 'kugou', name: '酷狗音乐', shortName: '酷狗', order: 23, auth: ['qr', 'web', 'cookie'],
    quickAccount: true,
    cookieImport: true,
    loginLabel: '酷狗',
    login: {
      mode: 'plain',
      notes: { default: '使用酷狗 App 扫一扫登录' },
      hints: { default: ['酷狗 App 扫一扫'] },
      quick: true,
      cookieImport: { button: '导入 Cookie', prompt: '粘贴浏览器里的酷狗 Cookie（需要 token、userid）', done: '酷狗 Cookie 已导入' },
    },
    description: '酷狗音乐平台插件：声明登录方式与收藏、歌单、每日推荐、最近播放等平台接口，账号凭据由宿主隔离保存。',
    hint: '登录一次，酷狗收藏 / 每日推荐 / 歌单等首页磁贴会自动读取内容。',
  },
  {
    key: 'soda', name: '汽水音乐', shortName: '汽水', order: 24, auth: ['web', 'cookie'],
    cookieImport: true,
    loginLabel: '汽水',
    login: {
      mode: 'plain',
      notes: { default: '用汽水音乐 App 扫一扫；扫码接口被风控时改用下方「从本机客户端导入」' },
      hints: { default: ['汽水音乐 App 扫一扫'] },
      quick: false,
      sodaFallback: true,
    },
    description: '汽水音乐平台插件：声明登录方式与收藏、歌单、每日推荐等平台接口，账号凭据由宿主隔离保存。',
    hint: '登录一次，汽水每日推荐 / 收藏 / 歌单等首页磁贴会自动读取内容。',
  },
  {
    key: 'local', name: '本地曲库', shortName: '本地', order: 25, auth: ['none'], local: true,
    description: '本地曲库平台插件：无需登录，声明本机与各平台合并后的最近播放接口，供首页「最近播放」磁贴调用。',
    hint: '无需登录，安装后首页「最近播放」磁贴即可读取本地与各平台的最近播放。',
  },
];

/** 按平台生成平台接口表：宿主只按插件清单中的声明鉴权，这里输出的就是插件自己声明的接口。 */
function buildPlatformModel(platform) {
  const ops = {};
  const labels = {};
  const add = (key, method, route, auth, label, body) => {
    ops[key] = body ? { method, path: route, auth, body } : { method, path: route, auth };
    labels[key] = label;
  };
  add('auth.status', 'GET', '/api/account', 'session', '查询登录状态');
  if (platform.local) {
    add('library.recentMerged', 'GET', '/api/library/recent/merged', 'session', '跨平台最近播放');
    return { ops, labels, apis: ['auth', 'library'] };
  }
  add('auth.verify', 'GET', '/api/account/verify', 'session', '校验登录态');
  add('auth.logout', 'POST', '/api/account/logout', 'session', '退出登录');
  if (platform.auth.includes('qr')) {
    add('auth.qr', 'POST', '/api/account/login/qr', 'qr', '获取登录二维码');
    add('auth.loginStatus', 'GET', '/api/account/login/status', 'qr', '轮询扫码状态');
  }
  if (platform.quickAccount) {
    add('auth.quickAccount', 'GET', '/api/account/quick-account', 'qr', '检测本机 QQ 账号');
    add('auth.quickLogin', 'POST', '/api/account/login/quick', 'qr', '本机 QQ 快捷登录');
  }
  if (platform.cookieImport) {
    add('auth.import', 'POST', '/api/account/import', 'cookie', '粘贴 Cookie 导入', ['cookie']);
  }
  if (platform.auth.includes('web')) {
    add('auth.web', 'POST', '/api/account/login/web', 'web', '网页登录');
  }
  add('library.overview', 'GET', '/api/library/overview', 'session', '收藏与歌单概览');
  add('library.playlist', 'GET', '/api/library/playlist', 'session', '歌单详情');
  add('library.liked', 'GET', '/api/library/liked', 'session', '收藏状态');
  add('library.like', 'POST', '/api/library/like', 'session', '收藏歌曲');
  add('library.unlike', 'POST', '/api/library/unlike', 'session', '取消收藏');
  add('library.feed', 'GET', '/api/library/feed', 'session', '推荐与最近播放');
  add('library.recent', 'GET', '/api/library/recent', 'session', '最近播放');
  add('library.recentMerged', 'GET', '/api/library/recent/merged', 'session', '跨平台最近播放');
  add('library.refresh', 'GET', '/api/library/refresh', 'session', '刷新平台数据');
  if (platform.key === 'kugou') add('library.kugouPlaylists', 'GET', '/api/kugou/playlists', 'session', '酷狗歌单');
  add('discover.charts', 'GET', '/api/discover/charts', 'session', '排行榜列表');
  add('discover.chart', 'GET', '/api/discover/chart', 'session', '排行榜详情');
  add('discover.cats', 'GET', '/api/discover/cats', 'session', '分类列表');
  add('discover.playlists', 'GET', '/api/discover/playlists', 'session', '分类歌单');
  add('discover.recommendPlaylists', 'GET', '/api/discover/recommend-playlists', 'session', '推荐歌单');
  add('discover.radio', 'GET', '/api/discover/radio', 'session', '电台');
  add('discover.artist', 'GET', '/api/discover/artist', 'session', '歌手信息');
  add('discover.album', 'GET', '/api/discover/album', 'session', '专辑信息');
  add('discover.comments', 'GET', '/api/discover/comments', 'session', '歌曲评论');
  add('discover.podcasts', 'GET', '/api/discover/podcasts', 'session', '播客');
  add('discover.program', 'GET', '/api/discover/program', 'session', '节目详情');
  add('discover.cloud', 'GET', '/api/discover/cloud', 'session', '音乐云盘');
  add('discover.collections', 'GET', '/api/discover/collections', 'session', '收藏合集');
  add('discover.song', 'GET', '/api/discover/song', 'session', '歌曲详情');
  add('discover.hotPlaylists', 'GET', '/api/playlists/hot', 'session', '热门歌单');
  add('discover.search', 'GET', '/api/search', 'session', '搜索');
  add('discover.sodaListen', 'GET', '/api/soda/listen', 'session', '汽水收听记录');
  return { ops, labels, apis: ['auth', 'library', 'discover'] };
}

function buildLocalPlatformEntry(platform, model) {
  return `/**
 * ${platform.name}平台插件（${platform.key}）：无需登录，向内容插件提供跨平台最近播放接口。
 * 接口在清单 platform 段声明，由宿主 PluginPlatformBroker 校验后调用本机只读服务。
 */
const PLATFORM = ${JSON.stringify(platform.key)};
const PLATFORM_NAME = ${JSON.stringify(platform.name)};
const SHORT_NAME = ${JSON.stringify(platform.shortName)};
const OPS = ${JSON.stringify(model.labels, null, 2)};

function createDefinition() {
  return {
    id: PLATFORM,
    name: PLATFORM_NAME,
    shortName: SHORT_NAME,
    description: ${JSON.stringify(platform.description)},
    apis: ${JSON.stringify(model.apis)},
    auth: { methods: ${JSON.stringify(platform.auth)}, supportsQr: false },
    ops: OPS
  };
}

export function activate(ctx) {
  ctx.platform.provide(createDefinition());
}
`;
}

function buildPlatformEntry(platform) {
  const model = buildPlatformModel(platform);
  if (platform.local) return buildLocalPlatformEntry(platform, model);
  const hasQr = platform.auth.includes('qr');
  const login = { id: platform.key, label: platform.loginLabel, ...platform.login };
  return `/**
 * ${platform.name}平台插件（${platform.key}）：声明平台数据接口与登录方式，并自带登录面板（模块自管）。
 *
 * 登录面板的 DOM、二维码、轮询、本机 QQ 快捷登录、粘贴 Cookie / 汽水客户端导入与退出登录都在本插件里；
 * 受控调用只走 ctx.platform.call 调自己声明的 auth 接口（凭据由宿主隔离保存，本插件不接触 Cookie / token）；
 * 宿主登录浮层只提供外壳（平台列表 + 面板容器）与账号状态端口，平台列表里只出现提供了 login 面板的插件。
 */
const PLATFORM = ${JSON.stringify(platform.key)};
const PLATFORM_NAME = ${JSON.stringify(platform.name)};
const SHORT_NAME = ${JSON.stringify(platform.shortName)};
const LOGIN = ${JSON.stringify(login, null, 2)};
const OPS = ${JSON.stringify(model.labels, null, 2)};

${LOGIN_PANEL_KIT}

function createDefinition(ctx) {
  return {
    id: PLATFORM,
    name: PLATFORM_NAME,
    shortName: SHORT_NAME,
    description: ${JSON.stringify(platform.description)},
    apis: ${JSON.stringify(model.apis)},
    auth: { methods: ${JSON.stringify(platform.auth)}, supportsQr: ${hasQr} },
    ops: OPS,
    login: function (host) { return createLoginPanel(ctx, host, LOGIN); }
  };
}

export function activate(ctx) {
  ctx.platform.provide(createDefinition(ctx));
}
`;
}

/* ------------------------------------------------------------------ */
/* 内容磁贴插件                                                         */
/* ------------------------------------------------------------------ */

const TILES = [
  {
    key: 'today', id: 'today', kind: 'today', variant: 'daily', platform: '', title: '今日推荐', subtitle: '每日推荐 · 多平台融合',
    kicker: '每日推荐 · 每天 6:00 更新', icon: '✦', order: 10, w: 12, h: 2, minW: 3, minH: 2,
    description: '独立首页插件：融合已登录平台的每日推荐，点歌即播，自带原版磁贴与简约主题。',
  },
  {
    key: 'radar', id: 'radar', kind: 'radar', variant: 'radar', platform: 'netease', title: '私人雷达', subtitle: '网易云每日雷达',
    kicker: '网易云音乐 · 私人雷达', icon: '◎', order: 20, w: 6, h: 2, minW: 3, minH: 2,
    dependencies: { 'zilux2.platform.netease': '>=1.0.0' },
    description: '独立首页插件：读取网易云私人雷达，点歌即播，自带原版磁贴与简约主题。',
  },
  {
    key: 'liked.netease', id: 'collection:netease', kind: 'liked', variant: 'liked', platform: 'netease', title: '网易云收藏', subtitle: '我喜欢的音乐',
    kicker: '网易云音乐 · 我喜欢的音乐', icon: '♥', order: 30, w: 2, h: 2, minW: 2, minH: 2,
    dependencies: { 'zilux2.platform.netease': '>=1.0.0' },
    description: '独立首页插件：读取网易云「我喜欢的音乐」，支持播放全部，自带原版磁贴与简约主题。',
  },
  {
    key: 'liked.qq', id: 'collection:qq', kind: 'liked', variant: 'liked', platform: 'qq', title: 'QQ 音乐收藏', subtitle: '我喜欢的音乐',
    kicker: 'QQ 音乐 · 我喜欢的音乐', icon: '♥', order: 31, w: 2, h: 2, minW: 2, minH: 2,
    dependencies: { 'zilux2.platform.qq': '>=1.0.0' },
    description: '独立首页插件：读取 QQ 音乐「我喜欢的音乐」，支持播放全部，自带原版磁贴与简约主题。',
  },
  {
    key: 'liked.kugou', id: 'collection:kugou', kind: 'liked', variant: 'liked', platform: 'kugou', title: '酷狗收藏', subtitle: '我喜欢的音乐',
    kicker: '酷狗音乐 · 我喜欢的音乐', icon: '♥', order: 32, w: 2, h: 2, minW: 2, minH: 2,
    dependencies: { 'zilux2.platform.kugou': '>=1.0.0' },
    description: '独立首页插件：读取酷狗音乐「我喜欢的音乐」，支持播放全部，自带原版磁贴与简约主题。',
  },
  {
    key: 'liked.soda', id: 'collection:soda', kind: 'liked', variant: 'liked', platform: 'soda', title: '汽水收藏', subtitle: '我喜欢的音乐',
    kicker: '汽水音乐 · 我喜欢的音乐', icon: '♥', order: 33, w: 2, h: 2, minW: 2, minH: 2,
    dependencies: { 'zilux2.platform.soda': '>=1.0.0' },
    description: '独立首页插件：读取汽水音乐「我喜欢的音乐」，支持播放全部，自带原版磁贴与简约主题。',
  },
  {
    key: 'recent', id: 'recent', kind: 'recent', variant: 'recent', platform: 'local', title: '最近播放', subtitle: '本地与各平台',
    kicker: '最近收听 · 自动合并', icon: '↺', order: 50, w: 4, h: 2, minW: 2, minH: 2,
    dependencies: { 'zilux2.platform.local': '>=1.0.0' },
    description: '独立首页插件：合并本机播放记录与各平台最近播放，自带原版磁贴与简约主题。',
  },
  {
    key: 'soda', id: 'soda', kind: 'soda', variant: 'soda', platform: 'soda', title: '汽水音乐', subtitle: '今日推荐 · 听歌模式 · 无限漫游',
    kicker: '汽水音乐 · 今日推荐', icon: '♪', order: 60, w: 12, h: 2, minW: 3, minH: 2,
    dependencies: { 'zilux2.platform.soda': '>=1.0.0' },
    description: '独立首页插件：汽水今日推荐、听歌场景与无限漫游，三种入口均可直接播放，自带原版磁贴与简约主题。',
  },
  {
    key: 'provider.netease', id: 'provider:netease', kind: 'provider', variant: 'provider', platform: 'netease', title: '网易云推荐', subtitle: '为你推荐 · 官方歌单 · 风格分类',
    kicker: '网易云音乐 · 推荐与歌单', icon: '☁', order: 70, w: 12, h: 4, minW: 4, minH: 3,
    dependencies: { 'zilux2.platform.netease': '>=1.0.0' },
    description: '独立首页插件：读取网易云推荐与热门歌单，点开歌单即可播放，自带原版磁贴与简约主题。',
  },
  {
    key: 'provider.qq', id: 'provider:qq', kind: 'provider', variant: 'provider', platform: 'qq', title: 'QQ 音乐推荐', subtitle: '热门歌单 · 新歌速递 · 榜单推荐',
    kicker: 'QQ 音乐 · 推荐与歌单', icon: '♫', order: 80, w: 12, h: 4, minW: 4, minH: 3,
    dependencies: { 'zilux2.platform.qq': '>=1.0.0' },
    description: '独立首页插件：读取 QQ 音乐推荐与热门歌单，点开歌单即可播放，自带原版磁贴与简约主题。',
  },
  {
    key: 'provider.kugou', id: 'provider:kugou', kind: 'provider', variant: 'provider', platform: 'kugou', title: '酷狗推荐', subtitle: '专属推荐歌单',
    kicker: '酷狗音乐 · 推荐与歌单', icon: '♬', order: 85, w: 12, h: 4, minW: 4, minH: 3,
    dependencies: { 'zilux2.platform.kugou': '>=1.0.0' },
    description: '独立首页插件：读取酷狗推荐与热门歌单，点开歌单即可播放，自带原版磁贴与简约主题。',
  },
  {
    key: 'playlists.recommend', id: 'playlistGroup:recommend', kind: 'playlists', variant: 'recommend', platform: '', title: '每日推荐歌单', subtitle: '网易云 + QQ 音乐 · 每日更新',
    kicker: '每日推荐歌单 · 多平台精选', icon: '☰', order: 90, w: 12, h: 4, minW: 4, minH: 3,
    description: '独立首页插件：聚合多平台每日推荐歌单，点开即可播放，自带原版磁贴与简约主题。',
  },
  {
    key: 'playlists.hot', id: 'playlistGroup:playlists', kind: 'playlists', variant: 'hot', platform: '', title: '热门歌单', subtitle: '全平台热门歌单',
    kicker: '热门歌单 · 多平台聚合', icon: '☰', order: 100, w: 12, h: 4, minW: 4, minH: 3,
    description: '独立首页插件：聚合热门平台歌单，点开即可播放，自带原版磁贴与简约主题。',
  },
  {
    key: 'playlists.netease', id: 'playlistGroup:netease', kind: 'playlists', variant: 'netease', platform: 'netease', title: '网易云热门歌单', subtitle: '网易云音乐 · 热门歌单',
    kicker: '网易云音乐 · 热门歌单', icon: '☰', order: 110, w: 12, h: 4, minW: 4, minH: 3,
    dependencies: { 'zilux2.platform.netease': '>=1.0.0' },
    description: '独立首页插件：读取网易云热门歌单，点开即可播放，自带原版磁贴与简约主题。',
  },
];

const PLATFORM_NAMES = Object.fromEntries(PLATFORMS.map((p) => [p.key, p.name]));

const PRELUDE = `function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

function emptyBox(title, text) {
  const box = el('div', 'tile-empty');
  box.append(el('div', 'tile-empty-title', title));
  if (text) box.append(el('div', 'tile-empty-text', text));
  return box;
}

function actionButton(label, onClick, ghost) {
  const btn = el('button', 'tile-btn' + (ghost ? ' is-ghost' : ''), label);
  btn.type = 'button';
  btn.addEventListener('click', function (event) {
    event.stopPropagation();
    onClick(event);
  });
  return btn;
}

function formatCount(value) {
  const num = Number(value) || 0;
  if (num >= 100000000) return (num / 100000000).toFixed(1).replace(/\\.0$/, '') + ' 亿';
  if (num >= 10000) return (num / 10000).toFixed(1).replace(/\\.0$/, '') + ' 万';
  return String(num);
}

function durationText(ms) {
  const total = Math.max(0, Math.round((Number(ms) || 0) / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return minutes + ':' + (seconds < 10 ? '0' + seconds : String(seconds));
}

function errorMessage(error) {
  if (!error) return '操作失败，请稍后重试。';
  if (typeof error.message === 'string' && error.message) return error.message;
  return String(error);
}

function isLoginError(error) {
  const code = error && typeof error.code === 'string' ? error.code.toLowerCase() : '';
  const message = errorMessage(error);
  if (code.indexOf('login') >= 0 || code.indexOf('unauth') >= 0) return true;
  return message.indexOf('未登录') >= 0 || message.indexOf('请先登录') >= 0;
}

function errorBox(ctx, error, onRetry) {
  const box = emptyBox('内容加载失败', errorMessage(error));
  box.classList.add('is-error');
  box.append(actionButton('重试', function () { if (onRetry) onRetry(); else ctx.home.refreshTiles(); }, true));
  return box;
}

function guardPlatform(ctx) {
  if (ctx.platform.enabled(PLATFORM)) return null;
  const box = emptyBox('平台插件未安装或已停用', '「' + PLATFORM_NAME + '」平台插件未启用。请到「设置 → 插件」启用它；磁贴依赖它提供登录与数据接口。');
  box.append(actionButton('打开插件设置', function () { ctx.actions.openSettings('plugins'); }, true));
  return box;
}

function loginBox(ctx, hint) {
  const box = emptyBox(PLATFORM_NAME + '尚未登录', hint || '登录后这里会自动显示你的内容。');
  box.append(actionButton('打开便捷设置登录', function () { ctx.actions.openQuick('play'); }));
  return box;
}

function coverNode(item, round) {
  const url = item && typeof item.cover === 'string' ? item.cover : '';
  const className = round ? 'tile-cover is-round' : 'tile-cover';
  if (!url) return el('div', className + ' is-fallback', '♪');
  const img = el('img', className);
  img.alt = '';
  img.loading = 'lazy';
  img.decoding = 'async';
  img.src = url;
  img.addEventListener('error', function () {
    img.replaceWith(el('div', className + ' is-fallback', '♪'));
  });
  return img;
}

function normalizeTrack(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = raw.id === undefined || raw.id === null ? '' : String(raw.id);
  if (!id) return null;
  return {
    source: typeof raw.source === 'string' && raw.source ? raw.source : PLATFORM,
    id: id,
    title: typeof raw.title === 'string' && raw.title ? raw.title : '未知歌曲',
    artist: typeof raw.artist === 'string' ? raw.artist : '',
    album: typeof raw.album === 'string' ? raw.album : '',
    durationMs: Number(raw.durationMs) || 0,
    cover: typeof raw.cover === 'string' ? raw.cover : '',
    playable: raw.playable !== false,
    vip: raw.vip === true ? true : undefined,
    mid: typeof raw.mid === 'string' ? raw.mid : undefined,
    artistId: typeof raw.artistId === 'string' ? raw.artistId : undefined,
    albumId: typeof raw.albumId === 'string' ? raw.albumId : undefined
  };
}

function normalizeTracks(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (let i = 0; i < list.length; i++) {
    const track = normalizeTrack(list[i]);
    if (track) out.push(track);
  }
  return out;
}

async function fetchOverview(ctx) {
  const res = await ctx.platform.call(PLATFORM, 'library', 'overview', {}, { timeoutMs: CALL_TIMEOUT_MS });
  const sources = res && Array.isArray(res.sources) ? res.sources : [];
  for (let i = 0; i < sources.length; i++) {
    const state = sources[i];
    if (state && state.source === PLATFORM) return state;
  }
  return null;
}

function playAllButton(ctx, tracks, label) {
  return actionButton(label || '播放全部', function () {
    if (!tracks.length) return;
    ctx.actions.playTracks(tracks, 0);
  });
}

function trackRow(ctx, tracks, track, index) {
  const row = el('button', 'tile-row');
  row.type = 'button';
  row.title = track.title + (track.artist ? ' — ' + track.artist : '');
  row.append(el('span', 'tile-index', index < 9 ? '0' + (index + 1) : String(index + 1)));
  row.append(coverNode(track));
  const main = el('span', 'tile-row-main');
  main.append(el('span', 'tile-row-title', track.title));
  main.append(el('span', 'tile-row-sub', [track.artist || '未知歌手', track.album].filter(Boolean).join(' · ')));
  row.append(main);
  if (track.vip) row.append(el('span', 'tile-row-side', 'VIP'));
  else if (track.durationMs > 0) row.append(el('span', 'tile-row-side', durationText(track.durationMs)));
  row.addEventListener('click', function () {
    ctx.actions.playTracks(tracks, index);
  });
  return row;
}

function trackListView(ctx, tracks, options) {
  const max = options && options.max ? options.max : 60;
  const shown = tracks.slice(0, max);
  const root = el('div', 'tile-view');
  const head = el('div', 'tile-view-head');
  head.append(el('span', 'tile-muted', (options && options.heading) || ('共 ' + shown.length + ' 首')));
  if (shown.length) head.append(playAllButton(ctx, shown, '播放全部'));
  root.append(head);
  const list = el('div', 'tile-list');
  for (let i = 0; i < shown.length; i++) list.append(trackRow(ctx, shown, shown[i], i));
  root.append(list);
  return root;
}

async function playPlaylist(ctx, playlist, button) {
  if (button) { button.disabled = true; button.classList.add('is-busy'); }
  try {
    const detail = await ctx.platform.call(PLATFORM, 'library', 'playlist', { id: String(playlist.id), limit: 200 }, { timeoutMs: CALL_TIMEOUT_MS });
    const tracks = normalizeTracks(detail && detail.tracks);
    if (!tracks.length) {
      ctx.actions.toast('这个歌单暂时没有可播放的歌曲', 'info');
      return;
    }
    ctx.actions.playTracks(tracks, 0);
    ctx.actions.toast('开始播放「' + (playlist.title || detail.title || '歌单') + '」', 'success');
  } catch (error) {
    ctx.actions.toast(errorMessage(error), 'error');
  } finally {
    if (button) { button.disabled = false; button.classList.remove('is-busy'); }
  }
}

function playlistRow(ctx, playlist) {
  const row = el('button', 'tile-row');
  row.type = 'button';
  row.title = playlist.title || '未命名歌单';
  row.append(coverNode(playlist));
  const main = el('span', 'tile-row-main');
  main.append(el('span', 'tile-row-title', playlist.title || '未命名歌单'));
  main.append(el('span', 'tile-row-sub', [formatCount(playlist.count) + ' 首', playlist.creator ? 'by ' + playlist.creator : ''].filter(Boolean).join(' · ')));
  row.append(main);
  row.append(el('span', 'tile-row-side', playlist.special === 'liked' ? '收藏' : '歌单'));
  row.addEventListener('click', function () { playPlaylist(ctx, playlist, row); });
  return row;
}

async function renderFeedTile(ctx, rc) {
  const missing = guardPlatform(ctx);
  if (missing) return missing;
  let res;
  try {
    res = await ctx.platform.call(PLATFORM, 'library', 'feed', { kind: FEED_KIND, limit: MAX_TRACKS }, { timeoutMs: CALL_TIMEOUT_MS });
  } catch (error) {
    if (isLoginError(error)) return loginBox(ctx, '登录后这里会自动显示「' + FEED_LABEL + '」。');
    return errorBox(ctx, error, function () { rc.refresh(); });
  }
  const tracks = normalizeTracks(res && res.tracks);
  if (!tracks.length) return emptyBox('暂无内容', '「' + FEED_LABEL + '」暂时没有可显示的歌曲，稍后刷新试试。');
  return trackListView(ctx, tracks, { heading: FEED_LABEL + ' · ' + tracks.length + ' 首', max: MAX_TRACKS });
}

async function renderLikedTile(ctx, rc) {
  const missing = guardPlatform(ctx);
  if (missing) return missing;
  let overview;
  try {
    overview = await fetchOverview(ctx);
  } catch (error) {
    if (isLoginError(error)) return loginBox(ctx, '登录后这里会自动显示你收藏的歌曲。');
    return errorBox(ctx, error, function () { rc.refresh(); });
  }
  if (!overview) return emptyBox('平台暂无数据', '没有从「' + PLATFORM_NAME + '」读取到收藏信息。');
  if (!overview.loggedIn) return loginBox(ctx, '登录后这里会自动显示你收藏的歌曲。');
  const liked = overview.liked;
  if (!liked || !liked.id) return emptyBox('还没有收藏歌曲', '在' + PLATFORM_NAME + '里喜欢几首歌后会出现在这里。');
  let detail;
  try {
    detail = await ctx.platform.call(PLATFORM, 'library', 'playlist', { id: String(liked.id), limit: 100 }, { timeoutMs: CALL_TIMEOUT_MS });
  } catch (error) {
    if (isLoginError(error)) return loginBox(ctx, '登录状态已过期，请重新登录。');
    return errorBox(ctx, error, function () { rc.refresh(); });
  }
  const tracks = normalizeTracks(detail && detail.tracks);
  if (!tracks.length) return emptyBox('还没有收藏歌曲', '在' + PLATFORM_NAME + '里喜欢几首歌后会出现在这里。');
  const heading = (overview.nickname ? overview.nickname + ' · ' : '') + '我喜欢的音乐 · ' + formatCount(liked.count || tracks.length) + ' 首';
  return trackListView(ctx, tracks, { heading: heading, max: 60 });
}

async function renderPlaylistsTile(ctx, rc) {
  const missing = guardPlatform(ctx);
  if (missing) return missing;
  let overview;
  try {
    overview = await fetchOverview(ctx);
  } catch (error) {
    if (isLoginError(error)) return loginBox(ctx, '登录后这里会自动显示你的歌单。');
    return errorBox(ctx, error, function () { rc.refresh(); });
  }
  if (!overview) return emptyBox('平台暂无数据', '没有从「' + PLATFORM_NAME + '」读取到歌单信息。');
  if (!overview.loggedIn) return loginBox(ctx, '登录后这里会自动显示你的歌单。');
  const raw = Array.isArray(overview.playlists) ? overview.playlists : [];
  const playlists = raw.filter(function (item) { return item && item.id; });
  if (!playlists.length) return emptyBox('还没有歌单', '在' + PLATFORM_NAME + '创建或收藏歌单后会出现在这里。');
  const root = el('div', 'tile-view');
  const head = el('div', 'tile-view-head');
  head.append(el('span', 'tile-muted', (overview.nickname ? overview.nickname + ' · ' : '') + playlists.length + ' 个歌单'));
  head.append(el('span', 'tile-chip', '点击播放'));
  root.append(head);
  const list = el('div', 'tile-list');
  const shown = playlists.slice(0, MAX_PLAYLISTS);
  for (let i = 0; i < shown.length; i++) list.append(playlistRow(ctx, shown[i]));
  root.append(list);
  return root;
}

async function renderRecentMergedTile(ctx, rc) {
  const missing = guardPlatform(ctx);
  if (missing) return missing;
  let res;
  try {
    res = await ctx.platform.call(PLATFORM, 'library', 'recentMerged', { limit: MAX_TRACKS }, { timeoutMs: CALL_TIMEOUT_MS });
  } catch (error) {
    return errorBox(ctx, error, function () { rc.refresh(); });
  }
  const tracks = normalizeTracks(res && res.tracks);
  if (!tracks.length) return emptyBox('暂无最近播放', '在 Zilux2 里播放几首歌，或登录其它平台同步最近播放后，这里就会出现内容。');
  return trackListView(ctx, tracks, { heading: '最近播放 · ' + tracks.length + ' 首', max: MAX_TRACKS });
}
`;

const CARD_DATA_RUNTIME = `
const CARD_TIMEOUT_MS = 26000;
const CARD_SOURCE_LABEL = {
  netease: '网易云',
  qq: 'QQ 音乐',
  kugou: '酷狗',
  soda: '汽水',
  local: '本地'
};

function cardEnabled(ctx, platform) {
  return !!platform && ctx.platform.enabled(platform);
}

async function cardCall(ctx, platform, api, op, params) {
  if (!platform || !ctx.platform.enabled(platform)) {
    const error = new Error('平台插件「' + platform + '」未安装或已停用');
    error.code = 'platform-unavailable';
    throw error;
  }
  return ctx.platform.call(platform, api, op, params || {}, { timeoutMs: CARD_TIMEOUT_MS });
}

function cardNormalizePlaylist(raw, fallbackSource) {
  if (!raw || typeof raw !== 'object') return null;
  const id = raw.id === undefined || raw.id === null ? '' : String(raw.id);
  if (!id) return null;
  return {
    source: typeof raw.source === 'string' && raw.source ? raw.source : (fallbackSource || ''),
    id: id,
    title: typeof raw.title === 'string' && raw.title ? raw.title : '未命名歌单',
    cover: typeof raw.cover === 'string' ? raw.cover : '',
    count: Number(raw.count) || 0,
    creator: typeof raw.creator === 'string' ? raw.creator : ''
  };
}

function cardNormalizePlaylists(list, fallbackSource) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (let i = 0; i < list.length; i++) {
    const item = cardNormalizePlaylist(list[i], fallbackSource);
    if (item) out.push(item);
  }
  return out;
}

function cardInterleave(lists) {
  const out = [];
  const seen = new Set();
  const max = Math.max.apply(null, lists.map(function (list) { return list.length; }).concat([0]));
  for (let index = 0; index < max; index++) {
    for (let listIndex = 0; listIndex < lists.length; listIndex++) {
      const item = lists[listIndex][index];
      if (!item) continue;
      const key = (item.source || '') + ':' + item.id;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(item);
    }
  }
  return out;
}

async function cardLoadToday(ctx) {
  const platforms = ['netease', 'qq', 'kugou', 'soda'];
  const results = await Promise.all(platforms.map(function (platform) {
    if (!ctx.platform.enabled(platform)) return Promise.resolve(null);
    return cardCall(ctx, platform, 'library', 'feed', { kind: 'daily', limit: 36 }).then(function (res) {
      return { tracks: normalizeTracks(res && res.tracks) };
    }).catch(function (error) {
      return { error: error };
    });
  }));
  const lists = results.filter(function (entry) { return entry && entry.tracks && entry.tracks.length; })
    .map(function (entry) { return entry.tracks; });
  const tracks = cardInterleave(lists);
  if (tracks.length) return { tracks: tracks };
  const errors = results.filter(function (entry) { return entry && entry.error; }).map(function (entry) { return entry.error; });
  if (errors.length && errors.some(isLoginError)) return { state: 'login' };
  if (errors.length) return { state: 'error', error: errors[0] };
  return { state: 'empty', emptyTitle: '今天还没有推荐', emptyText: '登录音乐平台后，每日推荐会自动汇合到这里。' };
}

async function cardLoadFeed(ctx) {
  if (!cardEnabled(ctx, CARD_PLATFORM)) return { state: 'platform-missing' };
  try {
    const kind = CARD_VARIANT === 'radar' ? 'radar' : 'daily';
    const res = await cardCall(ctx, CARD_PLATFORM, 'library', 'feed', { kind: kind, limit: 120 });
    const tracks = normalizeTracks(res && res.tracks);
    if (!tracks.length) return { state: 'empty', emptyTitle: '暂时没有内容', emptyText: CARD_TITLE + ' 今天还没有可显示的歌曲。' };
    return { tracks: tracks };
  } catch (error) {
    if (isLoginError(error)) return { state: 'login' };
    return { state: 'error', error: error };
  }
}

async function cardLoadLiked(ctx) {
  if (!cardEnabled(ctx, CARD_PLATFORM)) return { state: 'platform-missing' };
  try {
    const overview = await cardCall(ctx, CARD_PLATFORM, 'library', 'overview', {});
    const sources = overview && Array.isArray(overview.sources) ? overview.sources : [];
    let state = null;
    for (let i = 0; i < sources.length; i++) {
      if (sources[i] && sources[i].source === CARD_PLATFORM) { state = sources[i]; break; }
    }
    if (!state) return { state: 'empty', emptyTitle: '平台暂无数据', emptyText: '没有从「' + CARD_PLATFORM_NAME + '」读取到音乐库信息。' };
    if (!state.loggedIn) return { state: 'login' };
    const liked = state.liked;
    if (!liked || !liked.id) return { state: 'empty', emptyTitle: '还没有收藏歌曲', emptyText: '在' + CARD_PLATFORM_NAME + '里喜欢几首歌后会出现在这里。' };
    const detail = await cardCall(ctx, CARD_PLATFORM, 'library', 'playlist', { id: String(liked.id), offset: 0, limit: 100 });
    const tracks = normalizeTracks(detail && detail.tracks);
    if (!tracks.length) return { state: 'empty', emptyTitle: '还没有收藏歌曲', emptyText: '收藏列表里暂时没有可播放的歌曲。' };
    return { tracks: tracks, count: liked.count || tracks.length, nickname: state.nickname || '' };
  } catch (error) {
    if (isLoginError(error)) return { state: 'login' };
    return { state: 'error', error: error };
  }
}

async function cardLoadRecent(ctx) {
  if (!cardEnabled(ctx, 'local')) return { state: 'platform-missing' };
  try {
    const res = await cardCall(ctx, 'local', 'library', 'recentMerged', { limit: 160 });
    let tracks = normalizeTracks(res && res.tracks);
    if (!tracks.length) {
      const platforms = ['netease', 'qq', 'kugou', 'soda'];
      const lists = await Promise.all(platforms.map(function (platform) {
        if (!ctx.platform.enabled(platform)) return Promise.resolve([]);
        return cardCall(ctx, platform, 'library', 'feed', { kind: 'recent', limit: 60 })
          .then(function (detail) { return normalizeTracks(detail && detail.tracks); })
          .catch(function () { return []; });
      }));
      tracks = cardInterleave(lists);
    }
    if (!tracks.length) return { state: 'empty', emptyTitle: '还没有最近播放', emptyText: '播放任意歌曲后，这里会自动记录。' };
    return { tracks: tracks };
  } catch (error) {
    return { state: 'error', error: error };
  }
}

async function cardLoadSoda(ctx) {
  if (!cardEnabled(ctx, 'soda')) return { state: 'platform-missing' };
  try {
    const scenesRes = await cardCall(ctx, 'soda', 'discover', 'sodaListen', {});
    const dailyRes = await cardCall(ctx, 'soda', 'library', 'feed', { kind: 'daily', limit: 18 }).catch(function () { return null; });
    return {
      scenes: scenesRes && Array.isArray(scenesRes.scenes) ? scenesRes.scenes : [],
      tracks: normalizeTracks(dailyRes && dailyRes.tracks)
    };
  } catch (error) {
    if (isLoginError(error)) return { state: 'login' };
    return { state: 'error', error: error };
  }
}

async function cardLoadProvider(ctx) {
  if (!cardEnabled(ctx, CARD_PLATFORM)) return { state: 'platform-missing' };
  const source = CARD_PLATFORM;
  try {
    const loaded = await Promise.all([
      cardCall(ctx, source, 'discover', 'recommendPlaylists', { source: source, offset: 0, limit: 14 }).catch(function () { return null; }),
      cardCall(ctx, source, 'discover', 'hotPlaylists', { source: source, limit: 14 }).catch(function () { return null; })
    ]);
    const recommend = cardNormalizePlaylists(loaded[0] && loaded[0].playlists, source);
    const hot = cardNormalizePlaylists(loaded[1] && loaded[1].playlists, source);
    const seen = new Set();
    const playlists = [];
    const merged = recommend.concat(hot);
    for (let i = 0; i < merged.length; i++) {
      const key = merged[i].source + ':' + merged[i].id;
      if (seen.has(key)) continue;
      seen.add(key);
      playlists.push(merged[i]);
    }
    if (!playlists.length) return { state: 'empty', emptyTitle: '暂无推荐歌单', emptyText: '登录对应平台后，会显示专属推荐与热门歌单。' };
    return { playlists: playlists };
  } catch (error) {
    if (isLoginError(error)) return { state: 'login' };
    return { state: 'error', error: error };
  }
}

async function cardLoadPlaylistGroup(ctx) {
  if (CARD_VARIANT === 'netease') {
    if (!cardEnabled(ctx, 'netease')) return { state: 'platform-missing' };
    try {
      const res = await cardCall(ctx, 'netease', 'discover', 'hotPlaylists', { source: 'netease', limit: 18 });
      const playlists = cardNormalizePlaylists(res && res.playlists, 'netease');
      if (!playlists.length) return { state: 'empty', emptyTitle: '歌单暂时为空', emptyText: '稍后刷新再看看。' };
      return { playlists: playlists };
    } catch (error) {
      return { state: 'error', error: error };
    }
  }
  const sources = CARD_VARIANT === 'recommend' ? ['netease', 'qq', 'soda'] : ['qq', 'kugou'];
  const results = await Promise.all(sources.map(function (source) {
    if (!ctx.platform.enabled(source)) return Promise.resolve({ playlists: [] });
    if (CARD_VARIANT === 'recommend') {
      return cardCall(ctx, source, 'discover', 'recommendPlaylists', { source: source, offset: 0, limit: 12 }).then(function (res) {
        return { playlists: cardNormalizePlaylists(res && res.playlists, source) };
      }).catch(function (error) { return { error: error, playlists: [] }; });
    }
    return cardCall(ctx, source, 'discover', 'hotPlaylists', { source: source, limit: 12 }).then(function (res) {
      return { playlists: cardNormalizePlaylists(res && res.playlists, source) };
    }).catch(function (error) { return { error: error, playlists: [] }; });
  }));
  const playlists = cardInterleave(results.map(function (entry) { return entry.playlists || []; }));
  if (playlists.length) return { playlists: playlists };
  const errors = results.filter(function (entry) { return entry.error; }).map(function (entry) { return entry.error; });
  if (errors.length) return { state: 'error', error: errors[0] };
  return { state: 'empty', emptyTitle: '歌单暂时为空', emptyText: '稍后刷新或切换其他平台看看。' };
}

async function cardPlayPlaylist(ctx, playlist, trigger) {
  if (trigger) {
    trigger.disabled = true;
    trigger.classList.add('is-busy');
  }
  try {
    const source = playlist.source || CARD_PLATFORM || 'netease';
    const detail = await cardCall(ctx, source, 'library', 'playlist', { id: String(playlist.id), offset: 0, limit: 200 });
    const tracks = normalizeTracks(detail && detail.tracks);
    if (!tracks.length) {
      ctx.actions.toast('这个歌单暂时没有可播放的歌曲', 'info');
      return;
    }
    ctx.actions.playTracks(tracks, 0);
    ctx.actions.toast('开始播放「' + (playlist.title || '歌单') + '」', 'success');
  } catch (error) {
    ctx.actions.toast(errorMessage(error), 'error');
  } finally {
    if (trigger) {
      trigger.disabled = false;
      trigger.classList.remove('is-busy');
    }
  }
}

async function cardPlaySodaRadio(ctx, radio, title, rc) {
  try {
    const res = await cardCall(ctx, 'soda', 'discover', 'sodaListen', { radio: radio, first: '1' });
    const tracks = normalizeTracks(res && res.tracks);
    if (!tracks.length) {
      ctx.actions.toast('汽水暂时没有返回可播放歌曲', 'info');
      return;
    }
    ctx.actions.playTracks(tracks, 0);
    ctx.actions.toast('正在播放汽水 · ' + title, 'success');
  } catch (error) {
    if (isLoginError(error)) {
      ctx.actions.toast('请先登录汽水音乐', 'warn');
      if (rc) rc.refresh();
      return;
    }
    ctx.actions.toast(errorMessage(error), 'error');
  }
}

async function cardLoadData(ctx) {
  if (CARD_KIND === 'today') return cardLoadToday(ctx);
  if (CARD_KIND === 'radar') return cardLoadFeed(ctx);
  if (CARD_KIND === 'liked') return cardLoadLiked(ctx);
  if (CARD_KIND === 'recent') return cardLoadRecent(ctx);
  if (CARD_KIND === 'soda') return cardLoadSoda(ctx);
  if (CARD_KIND === 'provider') return cardLoadProvider(ctx);
  return cardLoadPlaylistGroup(ctx);
}

function cardBuildModel(ctx, rc, data) {
  const state = data && data.state ? data.state : '';
  const base = {
    theme: rc.tile.theme || 'original',
    icon: CARD_ICON,
    family: CARD_KIND === 'soda' ? 'soda' : (CARD_KIND === 'provider' || CARD_KIND === 'playlists' ? 'playlists' : 'tracks'),
    variant: CARD_VARIANT,
    title: CARD_TITLE,
    subtitle: CARD_SUBTITLE,
    kicker: CARD_KICKER,
    platform: CARD_PLATFORM_NAME || 'Zilux2',
    meta: '',
    dateLabel: '',
    items: [],
    hero: null,
    actions: [],
    emptyTitle: '暂时没有内容',
    emptyText: '稍后刷新再看看。',
    emptyAction: null
  };
  if (state) {
    if (state === 'login') {
      base.emptyTitle = (CARD_PLATFORM_NAME || '音乐平台') + '尚未登录';
      base.emptyText = '登录后，这张插件卡片会自动读取你的收藏、推荐或最近播放。';
      base.emptyAction = { label: '打开登录', onClick: function () { ctx.actions.openQuick('play'); } };
    } else if (state === 'platform-missing') {
      base.emptyTitle = '平台插件未启用';
      base.emptyText = '请先在「设置 → 插件」启用这张卡片依赖的平台插件。';
      base.emptyAction = { label: '打开插件设置', onClick: function () { ctx.actions.openSettings('plugins'); } };
    } else if (state === 'error') {
      base.emptyTitle = '内容加载失败';
      base.emptyText = errorMessage(data.error);
      base.emptyAction = { label: '重试', onClick: function () { rc.refresh(); } };
    } else {
      base.emptyTitle = data.emptyTitle || '暂时没有内容';
      base.emptyText = data.emptyText || '稍后刷新再看看。';
      base.emptyAction = { label: '刷新内容', onClick: function () { rc.refresh(); } };
    }
    return base;
  }

  if (CARD_KIND === 'soda') {
    const daily = data.tracks || [];
    const scenes = data.scenes || [];
    const modes = [
      {
        title: '今日推荐', sub: daily.length ? '每天一份专属歌单 · ' + daily.length + ' 首' : '每天一份专属歌单',
        icon: '☀', badge: 'MODE 01',
        onClick: function () {
          if (daily.length) {
            ctx.actions.playTracks(daily, 0);
            ctx.actions.toast('正在播放汽水今日推荐', 'success');
          } else {
            rc.refresh();
          }
        }
      },
      {
        title: '听歌模式', sub: scenes.length ? '按心情和场景选歌 · ' + scenes.length + ' 个' : '按心情和场景选歌',
        icon: '🎧', badge: 'MODE 02',
        onClick: function () {
          if (scenes.length) void cardPlaySodaRadio(ctx, scenes[0].id, scenes[0].title, rc);
          else ctx.actions.toast('汽水听歌场景暂不可用', 'info');
        }
      },
      {
        title: '无限漫游', sub: '随听随续', icon: '∞', badge: 'MODE 03',
        onClick: function () { void cardPlaySodaRadio(ctx, 'mix', '无限漫游', rc); }
      }
    ];
    for (let i = 0; i < scenes.length; i++) {
      (function (scene, index) {
        modes.push({
          title: scene.title || ('场景 ' + (index + 1)),
          sub: '汽水场景电台',
          cover: scene.cover || '',
          side: 'PLAY',
          badge: 'SCENE',
          onClick: function () { void cardPlaySodaRadio(ctx, scene.id, scene.title || '场景电台', rc); }
        });
      })(scenes[i], i);
    }
    base.items = modes;
    base.hero = modes[0];
    base.meta = daily.length ? ('今日推荐 ' + daily.length + ' 首 · ' + scenes.length + ' 个场景 · 无限漫游') : ('今日推荐 · 听歌模式 · 无限漫游');
    base.actions = [
      { label: '播放今日推荐', primary: true, onClick: modes[0].onClick },
      { label: '刷新内容', onClick: function () { rc.refresh(); } }
    ];
    return base;
  }

  if (CARD_KIND === 'provider' || CARD_KIND === 'playlists') {
    const playlists = data.playlists || [];
    const items = playlists.map(function (item) {
      return {
        title: item.title,
        sub: [item.count ? formatCount(item.count) + ' 首' : '', item.creator ? 'by ' + item.creator : ''].filter(Boolean).join(' · '),
        side: CARD_SOURCE_LABEL[item.source] || item.source || '',
        cover: item.cover,
        badge: CARD_SOURCE_LABEL[item.source] || '',
        onClick: function (event) { void cardPlayPlaylist(ctx, item, event && event.currentTarget); }
      };
    });
    base.items = items;
    base.hero = items[0] || null;
    base.meta = playlists.length + ' 个歌单' + (CARD_PLATFORM_NAME ? ' · ' + CARD_PLATFORM_NAME : '');
    base.actions = items.length ? [
      { label: '播放第一张', primary: true, onClick: items[0].onClick },
      { label: '刷新内容', onClick: function () { rc.refresh(); } }
    ] : [];
    return base;
  }

  const tracks = data.tracks || [];
  const items = tracks.map(function (track, index) {
    return {
      title: track.title,
      sub: [track.artist || '未知歌手', track.album].filter(Boolean).join(' · '),
      side: track.vip ? 'VIP' : (track.durationMs > 0 ? durationText(track.durationMs) : ''),
      cover: track.cover,
      badge: CARD_SOURCE_LABEL[track.source] || '',
      onClick: function () { ctx.actions.playTracks(tracks, index); }
    };
  });
  const now = new Date();
  base.items = items;
  base.hero = items[0] || null;
  base.dateLabel = (now.getMonth() + 1) + ' 月 ' + now.getDate() + ' 日';
  if (CARD_KIND === 'today') {
    base.kicker = '每日推荐 · ' + base.dateLabel;
    base.meta = '共 ' + tracks.length + ' 首 · 多平台自动融合';
  } else if (CARD_KIND === 'radar') {
    base.meta = '共 ' + tracks.length + ' 首 · 每天 6:00 更新';
  } else if (CARD_KIND === 'liked') {
    base.meta = (data.nickname ? data.nickname + ' · ' : '') + '共 ' + (data.count || tracks.length) + ' 首 · 自动同步';
  } else if (CARD_KIND === 'recent') {
    base.meta = '按最近收听排序 · 共 ' + tracks.length + ' 首';
  }
  const secondaryLabel = CARD_KIND === 'liked' ? '账号与登录' : '刷新内容';
  base.actions = items.length ? [
    { label: '播放全部', primary: true, onClick: function () { ctx.actions.playTracks(tracks, 0); } },
    {
      label: secondaryLabel,
      onClick: function () {
        if (CARD_KIND === 'liked') ctx.actions.openQuick('play');
        else rc.refresh();
      }
    }
  ] : [];
  return base;
}
`;

function buildContentEntry(tile) {
  const platformName = PLATFORM_NAMES[tile.platform] || (tile.kind === 'today' ? '多平台' : 'Zilux2');
  return `/**
 * ${tile.title}：独立首页内容插件。
 *
 * 插件自带「原版磁贴」与「简约」两套主题，卡片 DOM、CSS 与交互由插件自管；宿主只提供卡片布局。
 * 数据通过平台插件的数据接口读取，不接触任何登录凭据。
 */
const CARD_PLATFORM = ${JSON.stringify(tile.platform || '')};
const CARD_PLATFORM_NAME = ${JSON.stringify(platformName)};
const CARD_KIND = ${JSON.stringify(tile.kind)};
const CARD_VARIANT = ${JSON.stringify(tile.variant)};
const CARD_TITLE = ${JSON.stringify(tile.title)};
const CARD_SUBTITLE = ${JSON.stringify(tile.subtitle)};
const CARD_KICKER = ${JSON.stringify(tile.kicker)};
const CARD_ICON = ${JSON.stringify(tile.icon)};
const THEME_CSS = ${JSON.stringify(HOME_THEME_CSS)};
const PLATFORM = CARD_PLATFORM || 'local';
const PLATFORM_NAME = CARD_PLATFORM_NAME;
const CALL_TIMEOUT_MS = 26000;
const FEED_KIND = '';
const FEED_LABEL = '';
const MAX_TRACKS = 60;
const MAX_PLAYLISTS = 24;

${PRELUDE}

${CARD_DATA_RUNTIME}

${HOME_THEME_RUNTIME}

export function activate(ctx) {
  const style = zlxInstallStyle(ctx.plugin.id, THEME_CSS);
  ctx.onCleanup(function () {
    if (style && style.isConnected) style.remove();
  });
  let lastModel = null;

  ctx.home.registerTile({
    id: ${JSON.stringify(tile.id)},
    title: CARD_TITLE,
    subtitle: CARD_SUBTITLE,
    icon: ${JSON.stringify(tile.icon)},
    order: ${tile.order},
    defaultSpan: { w: ${tile.w}, h: ${tile.h} },
    minSpan: { w: ${tile.minW}, h: ${tile.minH} },
    themes: HOME_THEMES,
    defaultTheme: 'original',
    autoLayout: true,
    refreshable: true,
    preview: function (themeId) {
      if (!lastModel) return null;
      try {
        const element = renderHomeCard(Object.assign({}, lastModel, { theme: themeId }));
        element.classList.add('zlx-preview-instance');
        element.setAttribute('aria-hidden', 'true');
        element.querySelectorAll('button,a,input,select,textarea').forEach(function (node) {
          node.tabIndex = -1;
          node.setAttribute('aria-hidden', 'true');
        });
        return element;
      } catch (error) {
        return null;
      }
    },
    render: async function (rc) {
      const data = await cardLoadData(ctx);
      const model = cardBuildModel(ctx, rc, data);
      lastModel = model;
      const element = renderHomeCard(model);
      return {
        element: element,
        onResize: function () {},
        dispose: function () {}
      };
    }
  });

  // 登录 / 退出、平台插件启停后自动刷新所有内容插件卡片。
  if (typeof ctx.actions.onAuthChange === 'function') {
    ctx.actions.onAuthChange(function () { if (ctx.isActive()) ctx.home.refreshTiles(); });
  }
  if (typeof ctx.platform.onChanged === 'function') {
    ctx.platform.onChanged(function () { if (ctx.isActive()) ctx.home.refreshTiles(); });
  }
}
`;
}

function writeJson(file, data) {
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n', 'utf8');
}

function writePlugin(dirName, manifest, entry) {
  const dir = path.join(pluginsRoot, dirName);
  fs.mkdirSync(dir, { recursive: true });
  writeJson(path.join(dir, 'plugin.json'), manifest);
  fs.writeFileSync(path.join(dir, 'entry.js'), entry, 'utf8');
  return dir;
}

const written = [];
for (const entry of fs.readdirSync(pluginsRoot, { withFileTypes: true })) {
  if (entry.isDirectory() && entry.name.startsWith('zilux2.home.')) {
    fs.rmSync(path.join(pluginsRoot, entry.name), { recursive: true, force: true });
  }
}

for (const platform of PLATFORMS) {
  const id = `zilux2.platform.${platform.key}`;
  const model = buildPlatformModel(platform);
  writePlugin(id, {
    manifestVersion: 1,
    id,
    name: `${platform.name}平台`,
    version: PLATFORM_VERSION,
    author: AUTHOR,
    description: platform.description,
    license: LICENSE,
    apiVersion: 1,
    runtime: 'web',
    entry: 'entry.js',
            // 登录面板由插件自己提供：它要通过 ctx.platform.call 调自己声明的 auth 接口，所以需要 platform.call。
        permissions: platform.local
          ? ['platform.login', 'platform.api', 'platform.provide']
          : ['platform.login', 'platform.api', 'platform.provide', 'platform.call'],
    contributions: [`platform.login.${platform.key}`, `platform.api.${platform.key}`],
    platform: {
      id: platform.key,
      name: platform.name,
      apis: model.apis,
      auth: { methods: platform.auth },
      ops: model.ops,
    },
    tags: ['platform', 'music', platform.key],
  }, buildPlatformEntry(platform));
  written.push(id);
}

for (const tile of TILES) {
  const id = `zilux2.home.${tile.key}`;
  writePlugin(id, {
    manifestVersion: 1,
    id,
    name: tile.title,
    version: CONTENT_VERSION,
    author: AUTHOR,
    description: tile.description,
    license: LICENSE,
    apiVersion: 1,
    runtime: 'web',
    entry: 'entry.js',
    permissions: ['platform.call', 'home.tile', 'ui.actions'],
    contributions: [`home.tile.${tile.id}`],
    ...(tile.dependencies ? { dependencies: tile.dependencies } : {}),
    tags: [...new Set(['home', 'tile', 'original-theme', 'minimal-theme', tile.kind, tile.platform || 'multi'])],
  }, buildContentEntry(tile));
  written.push(id);
}

console.log(`generated ${written.length} official plugins:`);
for (const id of written) console.log(`  plugins/${id}`);
