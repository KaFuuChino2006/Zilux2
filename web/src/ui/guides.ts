/**
 * 全应用引导提示（「这是干什么的」）。
 *
 * 和 tooltip.ts 的分工：
 *  - tooltip.ts 只是把元素上已有的 title 显示出来（短标签）；
 *  - 这里给同一个控件补一句「点了会发生什么 / 影响哪里 / 什么时候该关掉」，
 *    用固定的选择器注册表命中，**不改 app.ts 里的元素创建代码**。
 *
 * 命中后的元素会被写上：
 *  - `data-guide-key`  会话内去重用的稳定键
 *  - `data-guide-label` 气泡标题
 *  - `data-guide-hint`  气泡正文
 *
 * 交互约定：hover 400ms 出现，键盘 focus 260ms 出现，同一条同一会话只弹一次；
 * 同一元素再次悬停时回落到 title 原生提示（所以这里不长期设置 data-no-tooltip，
 * 只在气泡待命/显示期间临时压住旧 tooltip，避免两个气泡叠在一起）。
 * 关闭开关存 localStorage：`zilux2.guide.hints` = '0'。
 */

import '../styles/guides.css';

export interface GuideText {
  label: string;
  hint?: string;
}

interface GuideRule {
  /** CSS 选择器；命中第一个匹配的规则即停。 */
  selector: string;
  /** 只在最近的这个祖先内命中（同一 class 在多处复用时用来限定范围）。 */
  within?: string;
  /** 固定去重键；不写就用 label 生成。 */
  key?: string;
  label?: string;
  hint?: string;
  /** 结构相同、文案不同的批量项（设置行、AM 滑杆等）从这里取。 */
  read?: (el: HTMLElement) => GuideText | null;
  /**
   * 类名通配规则（同一个 class 到处复用，只能给通用说明）。
   * 优先级低于精确选择器；元素自带 title 时也由作者的 title 覆盖。
   */
  wildcard?: boolean;
  /** 手工指定优先级；不写就按 wildcard / title-fallback 推导。 */
  tier?: number;
}

const STORAGE_KEY = 'zilux2.guide.hints';
const HOVER_DELAY = 400;
const FOCUS_DELAY = 260;

const textOf = (node: Element | null | undefined): string =>
  (node?.textContent ?? '').replace(/\s+/g, ' ').trim();

const attr = (el: Element, name: string): string => (el.getAttribute(name) ?? '').trim();

/** 从 closest 的结构里读「标题 + 说明」，设置项和 AM 面板共用。 */
function readRow(el: HTMLElement, labelSel: string, hintSel: string): GuideText | null {
  const row = el.closest('.field, .set-row, .ts-row, .settings-pane');
  if (!row) return null;
  const label = textOf(row.querySelector(labelSel));
  if (!label) return null;
  const own = textOf(row.querySelector(hintSel));
  const hint = own || undefined;
  return { label, hint };
}

// ───────────────────────────────────────────────────────────────────────────
// 文案表：按界面分组，顺序 = 优先级（越具体的越靠前）
// ───────────────────────────────────────────────────────────────────────────

/** 左侧 dock 的 13 个入口。 */
const RAIL_GUIDES: Array<[string, string, string]> = [
  ['nav-home', '首页', '回到推荐首页；正在播放的歌不会被打断。'],
  ['nav-liked', '我喜欢的音乐', '打开喜欢的歌墙，点封面才开始播放；这里不会自动放歌。'],
  ['nav-recent', '最近播放', '按时间倒序的播放历史；清空历史在 设置 · 存储。'],
  ['nav-recommend', '推荐歌单', '按平台拉取音乐馆推荐；换平台点右上角「平台」。'],
  ['nav-moods', '音乐心情', '按情绪和场景筛歌单，点进去可以整张播放。'],
  ['nav-discover', '发现', '榜单、新歌速递等发现入口，内容来自已登录的平台。'],
  ['nav-playlists', '我的歌单', '本地歌单和平台收藏都在这；卡片上的按钮可改名、删除、播放。'],
  ['nav-local', '本地曲库', '扫描本机文件夹并播放本地文件；可以同时挂多个文件夹。'],
  ['nav-wallpapers', '动态壁纸', '打开壁纸库：扫描本地视频，铺到桌面或主窗口最底层。'],
  ['nav-stats', '收听统计', '本机播放次数与时长统计；不含别的设备。'],
  ['nav-airplay', '投送', '把当前播放投到局域网设备；设备和电脑要在同一网络。'],
  ['nav-guide', '操作说明', '快捷键表和页面导览都在这；忘了入口就来这里找。'],
  ['nav-settings', '设置', '打开设置弹层（18 个分类）；改动即时生效，不需要保存。'],
];

/** 设置左栏 18 个分类的补充说明（标签本身从 DOM 读）。 */
/** AM 样式的 20 个滑杆：每项写清「调大 / 调小分别怎样」「什么时候归零或关掉」。 */
const AM_SLIDER_HINTS: Record<string, string> = {
  抬升延后: '下一句比当前句晚多久开始抬起，范围 0~800ms，默认 100ms。调小更连贯（快歌适用），调大台阶感强；歌词闪得慌就加大，觉得卡着不跟就减小。',
  抬升时长: '整块歌词挪一次用多久，范围 200~1400ms，默认 660ms。调大更柔、慢歌有余韵；调小更利落，但太短会一格一格跳。',
  唱词高度: '当前这句停在窗口的哪个高度，范围 15%~50%，默认 26%。调小靠上（下方留出后文），调大居中；压到封面就往上调。',
  整句抬升: '当前句比其它句多抬多少。调大重点更突出，过大会顶到上一句；画面挤就减到 0.1 左右。',
  逐词抬升: '每个词唱到时抬起多少。调大逐字跳动明显，调小接近整句平移；嫌歌词抖就调小。',
  字号缩放: '歌词整体字号。长句换行太多或小屏就调到 0.9 以下，投屏/大屏可加到 1.2；超过 1.3 容易一行装不下。',
  行距: '行与行的距离。调大更透气但同屏句数变少；觉得挤就加，觉得散就减。',
  未唱亮度: '还没唱到的字有多亮。调低聚焦当前句，调高整段更易读；后面看不清就往大调。',
  辉光强度: '长音字的发光强度。0 = 完全不发光（低配机最省），默认 1.6，超过 1.8 容易糊成一片。',
  滚轮跟随: '手动滚轮 / 拖拽的跟手程度。调小跟手（数字小=更紧），调大黏手；觉得拖不动就往小调。',
  背景模糊: '封面铺底的模糊半径，范围 40~140px，默认 72px。调大更干净但吃 GPU；掉帧时先降这一项，40 最省。',
  背景饱和: '背景颜色浓度。调低接近灰、调高更艳；封面本身很花时降到 1.2 以下，纯色封面可加。',
  背景暗角: '四周压暗程度。调高歌词更突出，0 = 不压暗；暗色封面保持 0.2 左右就够。',
  背景旋转: '背景转一圈的秒数。0 = 停止旋转（省电、画面最稳），数字越小转得越快；看静态封面时归零。',
  上一句亮度: '刚唱完那句留多亮。调低更聚焦当前句，调高方便回看；想只留一句就把「退场时长」也调短。',
  上一句模糊: '上一句留场时糊多少。0 = 保持清晰，调大更退后；和「上一句亮度」一起决定残影强弱。',
  退场时长: '上一句从亮到暗用多久，范围 120~800ms，默认 260ms。调短干脆、调长有余韵；残影拖太久就往 200ms 以下减。',
  长音辉光: '长音词金色辉光的强度。0 = 不发光（只留金色字），过高会糊；封面很亮时降到 0.5 更克制。',
  手动停留: '手滚歌词后暂停自动跟随多久。调长方便慢慢看词，调短更快回到跟唱；演出时别调太长。',
  封面放大: '播放时封面放大多少，范围 1~1.08，默认 1.045。1 = 不放大；1.04 左右有轻微呼吸感，越大越容易裁掉封面边。',
};

const SETTINGS_TAB_HINTS: Record<string, string> = {
  general: '启动、桌面歌词、系统集成等基础开关；这里的改动下次启动也可能生效。',
  guide: '页面导览与操作说明的开关，和「引导提示」不是同一套。',
  wallpaper: '壁纸素材库、转场、声音、轮换、桌面层和性能；项目多，改完可直接看右下角预览。',
  appearance: '主题色、字体、界面密度等外观项；只影响观感，不动播放。',
  playback: '播放行为、自动播放、睡眠定时；会影响「什么时候自动开始/停止」。',
  systemAudio: '系统声音采集相关；抓取系统音频时才需要开。',
  micMix: '麦克风混音：把麦克风叠进输出，用于跟唱或录音。',
  sound: '响度、动态范围与音效处理；增益类改动会直接改变听感。',
  preview: '试听片段长度与淡入淡出；只影响列表里的试听，不影响整曲播放。',
  transition: '切歌过渡、淡入淡出与过渡可视化。',
  analysis: '音频分析与频谱相关选项；关闭后相关可视化会退化。',
  shortcuts: '全局快捷键与组合键；和系统里别的软件冲突时会显示未生效。',
  eq: '均衡器频段与曲线；预设改动会立刻作用到输出。',
  downloads: '下载目录、文件名模板、并发与完成后行为。',
  updates: '版本检查、更新源与缓存；改更新源后建议点一次「检查更新」。',
  account: '登录状态与平台账号；退出登录只影响账号，不删本地文件。',
  data: '本地缓存、回收站与存储占用；清理类操作不可撤销（回收站可恢复）。',
  developer: '开发者工具与调试开关；日常使用保持关闭。',
};

const POSTER_ACTION_HINTS: Record<string, string> = {
  在文件夹中显示: '打开资源管理器并选中这首歌的文件；只对本地歌曲有效。',
  更多操作: '打开这首歌的菜单：加入队列、查看信息、复制链接等。',
  删除到回收站: '把文件移到回收站而不是直接删；可在 设置 · 存储 里恢复。',
};

const WALLPAPER_ACTION_HINTS: Record<string, string> = {
  扫描: '重新扫描已配置的壁纸目录；不会删除已有条目。',
  添加: '把新的视频文件或文件夹加入壁纸库。',
  接管桌面: '把当前壁纸铺到 Windows 桌面层；关掉后桌面恢复原样。',
  铺在主窗口最底层: '只铺在 Zilux2 主窗口最底层，离开软件就看不到。',
  铺到当前屏: '只铺到鼠标所在的那块屏，其它屏不变。',
  铺到所有屏: '铺到所有显示器，每块屏各自裁切。',
  暂停: '暂停壁纸播放以省电；再点恢复，不会换片。',
  继续: '从暂停处接着播这张壁纸；不会换成别的片。',
  释放桌面: '把桌面还给 Windows，壁纸停止绘制；软件内的预览不受影响，想再铺要重新接管。',
  换一张: '随机换到库里的下一张壁纸。',
  画布设置: '打开画布面板：位置、缩放、多屏分配都在这里调。',
  移出库: '把这张从壁纸库移除，不会删除磁盘上的源文件。',
  清理缓存: '删掉壁纸的缩略图与转码缓存；下次打开会重新生成。',
  壁纸设置: '跳到 设置 · 壁纸，改轮换、转场和性能。',
  切换网格密度: '在疏松/密集网格之间切换，只影响浏览密度。',
  选中: '加入多选，用于批量删除或批量铺屏。',
  应用到软件内: '把这张铺在 Zilux2 主窗口最底层，只在软件里看得见，不碰 Windows 桌面；想撤回就换一张。',
  应用到桌面层: '铺到当前选中的那块屏，未接管会自动接管桌面；桌面图标仍浮在上面，退出软件前记得「释放」。',
  应用到所有屏幕: '给所有已接管的屏幕都铺同一张；只想铺一块，先在顶部选屏再点它。',
  收藏: '给选中的素材打收藏标记，只影响筛选和排序，不复制文件，也不影响播放。',
  取消收藏: '取消选中项的收藏标记；素材还留在壁纸库里。',
  清空: '只清掉这次的多选（不动素材、不删文件）；真要删库要点「移出库」。',
  转本地副本: '把工坊在线素材下载成本地文件，断网也能用；会占磁盘，删掉要回壁纸库。',
  关闭: '关掉抽屉，正在铺的壁纸不受影响。',
  水平镜像: '左右翻转画面，只改这张壁纸的显示，不动源文件。',
  垂直镜像: '上下翻转画面，只改这张壁纸的显示，不动源文件。',
  '0°': '不旋转，按原方向显示。',
  '90°': '顺时针转 90°，竖图铺横屏时用。',
  '180°': '转 180°，画面上下颠倒。',
  '270°': '顺时针转 270°，相当于逆时针 90°。',
};

/** 设置弹层里原本 hint 为空的字段（`app.ts` 的 segField / sliderField 没传 hint）。key = 分区标题/标签。 */
const SETTINGS_FIELD_HINTS: Record<string, string> = {
  '通用/桌面歌词样式':
    '经典三行 = 一条横贯屏幕的长条，当前行大、上下各带一行；悬浮扇形 = 卡片式叠放并随歌曲滚动。改完立刻作用到已经开着的桌面歌词窗口。',
  '通用/悬浮行数': '扇形样式一次显示几行：5 行最紧凑不挡桌面，9 行平衡，13 行适合大屏副屏。只对扇形样式有效。',
  '通用/悬浮卡片宽度': '扇形卡片有多宽：窄 200px 贴边放，标准 240px，宽 300px 长句子不容易折行。只对扇形样式有效。',
  '通用/桌面歌词字号':
    '当前行文字多大：小 28px 适合副屏角落，大 52px 适合离得远看。在桌面歌词窗口上右键还能 ±4 微调，调完这里会跟着变。',
  '通用/桌面歌词粗细': '字重：常规最省眼，中粗在深色壁纸上更清楚，加粗适合投影或大屏远看。',
  '通用/桌面歌词底色': '歌词底板有多浓：浅 30% 几乎透明，更实 70% 在花壁纸或亮壁纸上也读得清。只影响扇形卡片的底色。',
  '外观/歌曲信息样式':
    '整页详情 = 点歌曲信息直接打开一整页（简介、专辑、相关内容）；列表内展开 = 就在当前列表里铺开一行，不跳页、不打断播放。',
  '外观/歌词字号': '歌词页正文字号，只影响歌词页本身，不动桌面歌词和播放条上的字。',
  '外观/运动模糊强度':
    '封面、背景快速移动时拖出的模糊长度：0 = 关闭（最清晰），4~6px 自然，12px 会明显发糊。低配机或看字为主时建议 0。',
  '播放/默认平台': '新开的搜索、首页推荐默认查这个平台；已经放着的歌不会被强制换源。没有单独选过音质的平台也用这里的偏好。',
  '播放/音量': '软件主音量，和拖播放条上的音量是同一个值。100% 是软件自己的上限，还想更响要动系统音量。',
  '播放/搜索结果条数': '一次搜索返回多少条：10 条出得快、省流量；30 条更全，但加载和滚动都更慢。',
  '播放/到点后':
    '睡眠定时到点时做什么：暂停 = 停在当前这首；暂停并最小化 = 收起窗口但进程还在；退出应用 = 直接关掉软件（后台播放也会停）。选「播完当前曲」时，动作在歌曲结束时才执行。',
  '音效/暂停淡出时长':
    '按暂停后声音用多久降到 0：100ms 干脆利落，450ms 最自然，3000ms 像慢慢收尾。拖太长会觉得「按了没反应」。',
  '音效/开始播放淡入时长': '开始或恢复播放时声音用多久升到正常：100ms 立刻出声，800ms 以上适合夜里戴耳机不吓一跳。',
  '音效/人声尾音': '配合上面的「人声保留淡出」：暂停时人声频段多留多久。0 = 关闭，600ms 自然，3000ms 会明显拖尾。',
  '试听/试听音量': '鼠标悬停试听用的音量，和主音量分开算：10% 只当提示音，100% 和正常播放一样响。试听中点击这首歌会从当前位置接着播。',
};

/** 设置 · 壁纸页的字段（`wallpaperSettings.ts` 的 GROUPS，行上带 data-group）。key = 分组/标签。 */
const WALLPAPER_FIELD_HINTS: Record<string, string> = {
  'transition/模式':
    '随机预设 = 每次换壁纸从下面的池子里随机挑一个；固定一种 = 永远用「固定转场」里选的那个。看腻了想换花样选随机，想稳定选固定。',
  'transition/固定转场': '只在「模式 = 固定一种」时生效；选哪个，之后每次换壁纸都用它，随机池不起作用。',
  'transition/时长':
    '转场动画多久走完。0 = 直接硬切（最省、最干脆）；300~500ms 最自然；超过 1.2s 会显得拖，还会挡住壁纸本身。',
  'transition/随机时排除': '勾掉不想看到的转场，随机池里就不会出现；只对「随机预设」有效，固定一种时这一项无效。',
  'audio/播放壁纸音轨':
    '放壁纸视频自带的声音，默认关。优先级永远是「音乐 > 壁纸」：一放歌壁纸就自动静音，不会两路声音打架。',
  'audio/壁纸音量': '壁纸音轨的音量（0~100%）。0 = 静音但保留开关；开了「跟随系统音量」时这一项不生效。',
  'audio/每块屏的音量': '同一张壁纸铺多块屏时只有一块出声，避免回声和重复解码；不同壁纸可以各自调。',
  'audio/跟随系统音量': '开着跟随系统音量键；关掉就用上面那个固定音量，适合想让壁纸声更小的情况。',
};

const QUICK_TAB_HINTS: Record<string, string> = {
  背景歌词: '把歌词铺到桌面背景；开启后主界面歌词页的入口会先提示一次。',
  过渡: '调整切歌过渡的时长与曲线；只影响换歌瞬间。',
  下载: '下载队列与音质选择；不会自动下载当前这首。',
  声音: '音量、输出设备与音效；和播放条右侧是同一套值。',
  可视化: '频谱/波形等可视化样式。',
};

// ───────────────────────────────────────────────────────────────────────────
// 注册表
// ───────────────────────────────────────────────────────────────────────────

const RULES: GuideRule[] = [
  // ── 播放条 ──────────────────────────────────────────────────────────────
  { selector: '.pb-prev', key: 'pb-prev', label: '上一首', hint: '切到队列里的上一首；单曲循环只管「播完之后」，不会阻止手动切歌。' },
  // 播放键在 app.ts 里只有 class="pb-btn is-main" + data-guide="pb-play"，没有 pb-play 类名。
  { selector: '[data-guide="pb-play"], .pb-btn.is-main', key: 'pb-play', label: '播放 / 暂停', hint: '暂停时再点从当前位置继续；空格键同效。切歌或重启后状态会保留。' },
  { selector: '.pb-next', key: 'pb-next', label: '下一首', hint: '跳过当前这首；随机模式下「下一首」也是随机挑，不会按列表顺序。' },
  { selector: '.playerbar .track', key: 'pb-progress', label: '播放进度', hint: '点或拖到任意位置跳转；悬停时进度条上会出现时间气泡，松手才真正 seek。' },
  { selector: '.pb-mode', key: 'pb-mode', label: '播放模式', hint: '依次切换 列表循环 → 单曲循环 → 随机；只影响「这一首播完之后」，不会立刻换歌。' },
  { selector: '.pb-like', key: 'pb-like', label: '收藏', hint: '加入「我喜欢的音乐」，登录平台后会同步；再点一次取消收藏。' },
  { selector: '.pb-comment', key: 'pb-comment', label: '评论', hint: '展开当前歌曲的评论；没联网时只显示本地已有的缓存。' },
  { selector: '.pb-download', key: 'pb-download', label: '下载队列', hint: '查看下载进度；点它不会立刻下载当前这首，需要先在歌单里点单曲下载。' },
  { selector: '.pb-stem', key: 'pb-stem', label: '人声分离', hint: '在原声 / 伴奏 / 人声之间切换；选回「原声」就完全关闭分离，省 CPU。' },
  { selector: '.pb-queue', key: 'pb-queue', label: '待播队列', hint: '从右侧抽出待播队列；再点一次或按 Esc 收起，播放不中断。' },
  { selector: '.pb-btn-lyrics', key: 'pb-lyrics', label: '歌词', hint: '进入歌词页。桌面背景歌词开着时第一次点只提示，2.5 秒内再点一次才会切回软件内歌词。' },
  { selector: '.pb-mini', key: 'pb-mini', label: '迷你播放器', hint: '切到置顶小窗并隐藏主窗口；再点一次（或小窗上的还原）回到这里，播放不中断。' },
  { selector: '.volume-wrap', key: 'pb-volume', label: '音量', hint: '滚轮调音量，点喇叭图标静音 / 恢复；只改本软件音量，不动系统音量。' },
  { selector: '.pb-cover', key: 'pb-cover', label: '查看歌词', hint: '点封面进入歌词页；和右侧「歌词」按钮是同一个入口。' },
  { selector: '.pb-meta', key: 'pb-meta', label: '查看歌词', hint: '点歌名/歌手进入歌词页；正在播放的那一行会高亮。' },
  { selector: '.pb-quick', key: 'quick-trigger', label: '快捷设置', hint: '在播放条上方打开快捷设置：封面、歌词、可视化、背景歌词、播放、声音、试听、过渡、下载。' },

  // ── 左侧 dock ───────────────────────────────────────────────────────────
  ...RAIL_GUIDES.map(([key, label, hint]): GuideRule => ({
    selector: `[data-guide="${key}"]`,
    key,
    label,
    hint,
  })),
  { selector: '.account-btn', key: 'account', label: '账号', hint: '打开账号面板：登录 / 切换平台、查看会员状态；退出登录不会删本地文件。' },

  // ── 顶栏与搜索 ──────────────────────────────────────────────────────────
  { selector: '.search-dock-close', key: 'search-close', label: '收起搜索', hint: '关掉搜索框并清空输入，不删除搜索历史。' },
  { selector: '.sh-clear', key: 'search-clear', label: '清空输入', hint: '只清空当前输入并退出搜索态，已选中的结果不会丢。' },
  {
    selector: '.sh-pick',
    key: 'search-history-pick',
    read: (el) => ({
      label: '历史搜索',
      hint: `把「${(el.getAttribute('data-query') ?? '').trim() || '这条'}」填回搜索框并立刻搜一次；只填不搜的点法在别的软件里，这里点了就直接出结果。`,
    }),
  },
  {
    selector: '.sh-remove',
    key: 'search-history-remove',
    label: '删这条历史',
    hint: '只删这一条搜索历史，收藏、播放记录和已下载的内容都不受影响。',
  },
  { selector: '.search-all', key: 'search-all', label: '查看全部结果', hint: '进入搜索结果页看完整列表（Enter 同效）；范围是已登录平台 + 本地曲库。' },

  // ── 首页 ────────────────────────────────────────────────────────────────
  { selector: '.daily-play', key: 'home-daily-play', label: '播放这张卡片', hint: '直接播放这张卡片对应的歌单，不先进详情页；当前队列不会被清空。' },
  { selector: '.ui-btn--primary', key: 'home-primary', wildcard: true, label: '主操作', hint: '这一栏的主按钮，通常是「播放全部」：把整个列表放进队列并从第一首开始。' },
  { selector: '.ui-btn--ghost', key: 'home-ghost', wildcard: true, label: '次要操作', hint: '切换平台、筛选或查看全部；只换显示内容，不会打断正在播放的歌。' },
  { selector: '.ui-section-more', key: 'home-more', label: '查看全部', hint: '进入这个栏目的完整列表；首页只展示前几项。' },
  { selector: '.home-provider-tab', key: 'home-provider', label: '内容来源', hint: '切换这一栏的平台或分类；只重拉这一栏的列表，不影响播放。' },
  { selector: '.ui-tile', key: 'home-tile', label: '打开详情', hint: '打开这个歌单 / 专辑的详情；右下角的播放键可以直接开播。' },
  { selector: '.recent-item', key: 'home-recent', label: '播放这首', hint: '点一下立刻播放这首；右键可加入队列或查看歌曲信息。' },
  { selector: '.poster-play', key: 'poster-play', label: '播放', hint: '播放这张海报对应的歌单 / 专辑，从第一首开始。' },
  {
    selector: '.poster-action',
    key: 'poster-action',
    read: (el) => {
      const label = attr(el, 'title') || textOf(el);
      if (!label) return null;
      return { label, hint: POSTER_ACTION_HINTS[label] ?? '封面上的快捷操作，只作用于这一张。' };
    },
  },
  { selector: '.scroll-top', key: 'scroll-top', label: '回到顶部', hint: '滚回列表顶部；不改变播放，也不会退出当前页面。' },
  { selector: '.locate-current', key: 'locate-current', label: '定位当前歌曲', hint: '滚到正在播放的那一首并高亮；不会切换歌曲。' },

  // ── 设置弹层（外壳） ────────────────────────────────────────────────────
  { selector: '.sheet .icon-btn[title="关闭"]', key: 'sheet-close', label: '关闭', hint: '关掉这个弹层；即时生效的改动会保留，草稿式面板（如 AM 样式）关掉等于取消。' },
  {
    selector: '.settings-nav-btn',
    key: 'settings-tab',
    read: (el) => {
      const label = textOf(el);
      if (!label) return null;
      const key = attr(el, 'data-guide').replace(/^settings-/, '');
      return { label, hint: SETTINGS_TAB_HINTS[key] ?? '切换设置分类；左边的选中条会跟着走。' };
    },
  },
  { selector: '.settings-subtab', key: 'settings-subtab', wildcard: true, label: '子分类', hint: '切换这一页的子选项；只换显示内容，不改任何设置。' },
  {
    selector: '.field:not(.account-setting-row)',
    key: 'settings-field',
    read: (el) => {
      const base = readRow(el, '.field-label', '.field-hint');
      if (!base) return null;
      const control = el.querySelector('.pill-switch, .set-switch');
      const fallback = control
        ? '开 / 关会立即写入本机配置，不用点保存；不确定就先关，随时能再打开。'
        : '改动立即生效并写入本机配置；调不准就拖回默认值附近。';
      // 壁纸设置按 data-group 分组，同名（模式 / 时长）不会串到别的 tab。
      const group = (el.closest('[data-group]') as HTMLElement | null)?.dataset.group ?? '';
      const section = (el.closest('.section')?.querySelector('.section-title')?.textContent ?? '').trim();
      const exact = group
        ? WALLPAPER_FIELD_HINTS[`${group}/${base.label}`]
        : SETTINGS_FIELD_HINTS[`${section}/${base.label}`];
      return { label: base.label, hint: exact ?? base.hint ?? fallback };
    },
  },
  {
    // 注意：设置里 7 个「自定义行」全都写成 class="field set-row"，已被上面的 `.field`
    // 规则完整覆盖；这里再挂一条 `.set-row` 只会给自己制造 100+ 条假冲突（同一行命中两次），
    // 所以只兜真正不是 .field 的 set-row，目前一个都没有。
    selector: '.set-row:not(.field)',
    key: 'settings-row',
    read: (el) => {
      const base = readRow(el, '.set-row-label, .field-label', '.set-row-hint, .field-hint');
      if (!base) return null;
      return { label: base.label, hint: base.hint ?? '整行都可以点；改动立即写入本机配置。' };
    },
  },
  // 账号面板：每行一个平台，右侧按钮按状态变（登录 / 重新登录 / 导入 Cookie / 退出）
  {
    selector: '.account-setting-row',
    key: 'account-row',
    read: (el) => {
      const raw = textOf(el.querySelector('.field-label') ?? undefined);
      const name = raw.split('·')[0]?.trim();
      if (!name) return null;
      const hint = raw.includes('已失效')
        ? `${name} 的登录凭据过期了：点右侧「重新登录」扫一次码就恢复，本地缓存的歌单不会丢。`
        : raw.includes('未登录')
          ? `${name} 还没登录：点右侧按钮登录后才会同步歌单、收藏与播放记录。`
          : `${name} 已登录（后面是昵称）：点右侧「退出」只清这个平台的登录态，不删已下载的文件。`;
      return { label: name, hint };
    },
  },
  // 账号行的按钮与「检查登录状态」不再单独立规则：它们都在 .settings-pane .btn 的匹配范围内，
  // 立两条会和通用规则同元素双命中（conflicts 会涨 5 条），所以并进下面这条通用按钮规则的 read 里分支。
  // 设置页脚「恢复全部默认设置」（app.ts:9135-9150）：破坏面大，文案要说清什么不受影响。
  {
    selector: '.settings-footer > .btn.is-danger',
    key: 'settings-reset-all',
    label: '恢复全部默认设置',
    hint: '所有设置回到出厂默认值，会先弹窗确认，不确认不会动；本地曲库、已下载文件、歌单和账号不受影响，桌面歌词等窗口会按默认值重新应用。',
  },
  // 均衡器「自定义预设」行尾的删除按钮：只有图标 + title，通用规则读不出文字。
  {
    selector: '.set-preset-actions .btn',
    key: 'eq-preset-delete',
    label: '删除这个预设',
    hint: '只删这条保存下来的预设；当前 10 段增益不会变，想回到出厂曲线要点上面的「恢复默认」。',
  },
  {
    selector: '.settings-pane .btn:not(.set-preset-actions .btn)',
    key: 'settings-btn',
    read: (el) => {
      const label = textOf(el);
      if (!label) return null;
      // 账号面板：登录 / 重新登录 / 导入 Cookie / 退出 —— 四种状态后果差别很大，单独写。
      if (el.closest('.account-setting-row')) {
        const hints: Record<string, string> = {
          退出: '退出这个平台：只清登录态与同步，本地文件、下载和歌单缓存都保留；下次启动也不会再自动尝试登录这个平台。',
          重新登录: '凭据过期了，重新扫码登录；成功后自动续上同步，不用重启软件，已下载的歌不受影响。',
          '导入 Cookie': '这个平台不支持扫码：从浏览器复制整段 Cookie 粘进来，需要含 token、userid、dfid、mid 这几项；只存在本机。',
          登录: '打开扫码登录窗口；二维码约 2 分钟过期，过期点「刷新二维码」，窗口关掉就等于取消。',
        };
        return { label, hint: hints[label] ?? '执行这个账号操作。' };
      }
      if (attr(el, 'title') === '立即检查两个平台的登录状态') {
        return { label: '检查登录状态', hint: '马上向平台各查一次，掉线会提示哪几个失效；平时启动后和每 5 分钟也会自动查。' };
      }
      const title = attr(el, 'title');
      return { label, hint: title || '执行这个操作；有副作用的会先弹确认框，确认前不会改动。' };
    },
  },

  // ── 快捷设置浮层 ────────────────────────────────────────────────────────
  {
    selector: '.quick-tab',
    key: 'quick-tab',
    read: (el) => {
      const label = textOf(el);
      if (!label) return null;
      return { label, hint: QUICK_TAB_HINTS[label] ?? `切到「${label}」这一组快捷设置；改动即时生效，不打断播放。` };
    },
  },
  { selector: '.quick-settings-link', key: 'quick-settings-link', label: '完整设置', hint: '跳到设置弹层里对应分类；浮层里改的值会带过去。' },
  { selector: '.quick-like', key: 'quick-like', label: '收藏', hint: '和播放条上的收藏是同一个状态；再点一次取消。' },
  { selector: '.quick-mode', key: 'quick-mode', label: '播放模式', hint: '和播放条上的模式按钮联动；改完立即作用于下一首。' },
  { selector: '.quick-reset', key: 'quick-reset', label: '复位', hint: '把这一组参数恢复默认值；只影响当前这一组，不重置全部设置。' },

  // ── 待播队列 ────────────────────────────────────────────────────────────
  { selector: '.upnext-summary', key: 'upnext-summary', label: '待播队列', hint: '展开或收起右侧队列；收起只是隐藏，歌和顺序都保留，播放照常往下走。单曲循环时卡片显示的是当前曲目，不是下一首。' },
  { selector: '.upnext-mix', key: 'upnext-mix', label: 'AutoMix', hint: '按调性（Camelot）和 BPM 把后面待播的歌重排一遍，让衔接更顺；只重排队列顺序，不换掉正在播放的这首，也不删歌。再点一次会重新算一遍，不是开关。' },
  { selector: '.upnext-skip', key: 'upnext-skip', label: '跳过这首', hint: '立刻切到下一首：当前这首停止播放但还留在队列里（再点它也能回来），不会把文件或歌单条目删掉。' },
  {
    selector: '.upnext-act',
    key: 'upnext-act',
    read: (el) => {
      const label = attr(el, 'title') || attr(el, 'aria-label') || textOf(el);
      if (!label) return null;
      if (label.includes('上移')) return { label: '上移', hint: '和上面一首换位置，会更早播到；只改队列顺序，不播放、不打断当前这首。已在最前时按钮是灰的。' };
      if (label.includes('下移')) return { label: '下移', hint: '和下面一首换位置，会更晚播到；只改队列顺序，不播放。已在最后时按钮是灰的。' };
      if (label.includes('跳过') || label.includes('移出')) return { label: '移出队列', hint: '把这一首从待播队列里删掉，后面直接接上；正在播放的这首不在列表里，所以不会误删当前曲目，磁盘文件和歌单也不受影响。' };
      return { label, hint: '调整这首在队列里的位置，只改顺序、不播放。' };
    },
  },
  {
    selector: '.upnext-row',
    key: 'upnext-row',
    label: '待播的一首',
    hint: '单击只是选中并高亮，不会打断当前播放；双击才立刻跳到这首（队列从它继续）并收起队列。按住整行上下拖可改顺序，落点在目标行上半就插到前面、下半就插到后面，拖动过程中不会开播。AM 页面右侧那份队列不一样，是单击直接播。',
  },

  // ── 歌词页 ──────────────────────────────────────────────────────────────
  {
    selector: '.lyrics-lines',
    key: 'lyrics-lines',
    label: '歌词区',
    hint: '滚轮可以往上/往下翻着看，松手后约 3 秒恢复跟随当前句（这一页固定 3.2 秒，没有单独开关；AM 页面右侧的「手动停留」是另一套，默认 2 秒、可调 2~15 秒）；点任意一句直接跳到那句。翻看和跳转都不改播放模式，也不影响桌面背景歌词。',
  },
  { selector: '.lyrics-close', key: 'lyrics-close', label: '收起歌词', hint: '回到主界面，播放不中断；桌面背景歌词状态不受影响。' },
  {
    selector: '.lyric-line',
    key: 'lyric-line',
    read: (el) => ({
      label: '跳这句',
      hint: el.classList.contains('is-meta')
        ? '这是「作词 / 作曲」这类制作信息行，点它同样会跳到这一行对应的时间点，容易误点。'
        : '点这句会立刻跳到它开始的位置播放（按你设的歌词偏移换算），原来那一句的播放进度就丢掉了；跳完自动恢复跟随，不用再手动对齐。',
    }),
  },
  {
    selector: '.am-line',
    key: 'am-line',
    label: '跳这句',
    hint: '点某一句从那里开始播；上下拖动是手动翻歌词，不会改播放进度。',
  },
  {
    selector: '.win-btn[title="最小化"]',
    key: 'win-min',
    label: '最小化',
    hint: '收进任务栏，音乐和壁纸都继续跑；不是退出，点任务栏图标就回来。',
  },
  {
    selector: '.win-btn[title="最大化"]',
    key: 'win-max',
    label: '最大化 / 还原',
    hint: '铺满屏幕或还原成窗口；最大化后按钮语义会变成「还原」，行为跟着窗口状态走。',
  },
  {
    selector: '.win-btn[title="关闭"]',
    key: 'win-close',
    label: '关闭',
    hint: '行为取决于 设置 · 通用 的「关闭按钮」：缩小到后台会继续播放并驻留托盘，直接退出会结束进程。',
  },

  // ── AM 舞台 ─────────────────────────────────────────────────────────────
  { selector: '.am-word-btn', key: 'am-word', label: '词', hint: '显示 / 隐藏右侧歌词列；关掉后封面和曲目信息会在舞台居中，适合当纯封面壁纸。' },
  { selector: '.am-head-actions .am-round[title="收藏"]', key: 'am-like', label: '收藏', hint: '和播放条收藏同一个状态；再点一次取消。' },
  { selector: '.am-head-actions .am-round[title="更多"]', key: 'am-more', label: '更多', hint: '打开和主界面同一套快捷设置；桌面背景歌词场景下会请主窗口代为打开。' },
  { selector: '.am-progress', key: 'am-progress', label: '播放进度', hint: '点或拖到任意位置；拖动时歌词会跟着预览，松手才真正跳转。' },
  { selector: '.am-ctl[title="待播队列"]', key: 'am-queue-toggle', label: '待播队列', hint: '展开 / 收起右侧队列；展开时舞台左列会收窄，播放不中断。' },
  { selector: '.am-ctl[title="上一首"]', key: 'am-prev', label: '上一首', hint: '切到队列里的上一首；单曲循环不会阻止手动切歌。' },
  { selector: '.am-ctl[title="播放/暂停"]', key: 'am-play', label: '播放 / 暂停', hint: '暂停后再点从当前位置继续；空格键同效。' },
  { selector: '.am-ctl[title="下一首"]', key: 'am-next', label: '下一首', hint: '跳过当前这首；随机模式下会随机挑下一首。' },
  { selector: '.am-ctl[title="循环模式"]', key: 'am-mode', label: '循环模式', hint: '列表循环 → 单曲循环 → 随机；只管播完之后，不会立刻换歌。' },
  { selector: '.am-volume-bar', key: 'am-volume', label: '音量', hint: '点或拖调节，和播放条是同一个音量；只改本软件，不动系统音量。' },
  { selector: '.am-queue-close', key: 'am-queue-close', label: '收起队列', hint: '收起右侧队列，舞台回到双列布局；队列里的歌不丢。' },
  { selector: '.am-queue-pill[title^="AutoMix"]', key: 'am-queue-mix', label: 'AutoMix', hint: '按调性和 BPM 重排待播队列；只动后面要播的歌。' },
  { selector: '.am-queue-pill[title="直接切到下一首"]', key: 'am-queue-skip', label: '跳过这首', hint: '立刻切到下一首，不再播放当前这首。' },
  {
    selector: '.am-queue-del',
    key: 'am-queue-del',
    label: '移出队列',
    hint: '按下去立刻删（不用等松手），并且不会误播这一行；只删队列条目，磁盘文件和歌单都不动，删错了要回原歌单重新加。',
  },
  {
    selector: '.am-queue-row',
    key: 'am-queue-row',
    label: '播放这首',
    hint: '按一下松手就播这首（移动超过 6px 算拖动，不会切歌）；按住上下拖只改顺序。行尾的 ✕ 只把它移出队列，不删文件。主界面底部那份待播队列不一样，要双击才播、单击只是选中。',
  },
  {
    selector: '.am-stage',
    key: 'am-stage',
    label: '舞台空白处',
    hint: '空白处上下拖动可以手动翻歌词，松手后播到下一句会回到当前行；点空白不切歌，双击也不会全屏。',
  },

  // ── AM 样式设置面板 ─────────────────────────────────────────────────────
  {
    selector: '.ts-range',
    key: 'am-range',
    read: (el) => {
      const base = readRow(el, '.ts-label', '.shijian-row-hint');
      if (!base) return null;
      return {
        label: base.label,
        hint: AM_SLIDER_HINTS[base.label] ?? `${base.hint ?? '拖动改数值。'} 左侧预览会立刻变；点「保存」后播放页即时套用，不用重进歌词页，也不会打断播放，「取消」等于还原。`,
      };
    },
  },
  {
    selector: '.ts-seg',
    key: 'am-seg',
    read: (el) => {
      const base = readRow(el, '.ts-label', '.shijian-row-hint');
      if (!base) return null;
      const setting = attr(el, 'data-setting');
      const extra: Record<string, string> = {
        showTrans: '只控制译文行显不显示，歌词本身不受影响。',
        showDots: '句首三个白点是「准备起唱」的引导动画，关掉更干净。',
        hotGold: '长音词用金色还是普通字色；关掉更克制，适合浅色封面。',
        duetMode: '自动=只有带「名字：」前缀才分层；按句交替=每句换边；关闭=单列。',
      };
      return { label: base.label, hint: `${extra[setting] ?? '切换这一项。'} 点「保存」才写入，取消等于还原。` };
    },
  },
  {
    selector: '.ts-btn',
    key: 'am-btn',
    read: (el) => {
      const label = textOf(el);
      if (!label) return null;
      const hints: Record<string, string> = {
        恢复默认: '将预览中的参数恢复为默认值，点「保存」后应用到播放页。',
        暂停预览: '暂停预览，歌曲继续正常播放。',
        继续预览: '从暂停的位置继续预览。',
        重播: '从头预览，不改变歌曲进度。',
        取消: '关掉面板并丢弃这次的改动；已保存的设置保持不变。',
        保存: '把当前草稿写入本机配置，正在播的歌词页立刻套用新样式，不用重进或重启，也不会打断当前播放。',
      };
      return { label, hint: hints[label] ?? '仅调整本次预览，保存后生效。' };
    },
  },

  // ── 动态壁纸页 ──────────────────────────────────────────────────────────
  { selector: '.wp-search', key: 'wp-search', label: '搜索壁纸', hint: '按标题和标签过滤当前库；只筛列表，不会重新扫描磁盘。' },
  { selector: '.wp-select', key: 'wp-select', label: '筛选', hint: '按排序方式 / 清晰度 / 时长 / 大小筛；只影响网格显示。' },
  {
    selector: '.wp-icon-btn',
    key: 'wp-icon',
    read: (el) => {
      const label = attr(el, 'title') || textOf(el);
      if (!label) return null;
      return { label, hint: WALLPAPER_ACTION_HINTS[label] ?? '壁纸页的工具栏操作，只影响壁纸库。' };
    },
  },
  {
    selector: '.wp-btn',
    key: 'wp-btn',
    read: (el) => {
      const title = attr(el, 'title');
      const label = textOf(el) || title;
      if (!label) return null;
      return {
        label,
        hint: title || WALLPAPER_ACTION_HINTS[label] || '对当前选中的壁纸生效；没有选中时会提示先选一张。',
      };
    },
  },
  { selector: '.wp-card-check', key: 'wp-card-check', label: '选中', hint: '加入多选，用于批量删除或批量铺屏；不会直接替换桌面。' },
  {
    selector: '.wp-adj-range',
    key: 'wp-adj',
    read: (el) => {
      const label = textOf(el.closest('.wp-adj')?.querySelector('.wp-adj-label'));
      if (!label) return null;
      const map: Record<string, string> = {
        左: '从左往右裁掉多少（0~45%）；竖图铺横屏时用它去掉两边。',
        右: '从右往左裁掉多少；和「左」一起调可以让主体居中。',
        上: '从顶部往下裁掉多少；人脸被切就加这一项。',
        下: '从底部往上裁掉多少；字幕被切就加这一项。',
        缩放: '画面大小。小于 1 缩进去留边，大于 1 放大并裁切；铺满又不变形就靠它。',
        模糊: '给这张壁纸加模糊（0 = 清晰）；当桌面太花看不清图标时加 4~8px。',
      };
      return { label, hint: map[label] ?? '只改当前这张壁纸的画面，源文件不动；拖动即时预览。' };
    },
  },
  { selector: '.wp-card', key: 'wp-card', label: '查看这张', hint: '点一下选中并在右侧抽屉预览；双击会直接铺到软件内（等同抽屉里的「应用到软件内」），不会改桌面。' },
  { selector: '.wp-chip', key: 'wp-chip', label: '标签筛选', hint: '按标签筛当前库；再点一次取消这个标签。' },

  // ── 投送面板 airplayPanel.ts（全部走 data-airplay-* 稳定属性，不看类名顺序） ──
  { selector: '[data-airplay-refresh]', key: 'airplay-refresh', label: '扫描附近设备', hint: '重新找同一 Wi-Fi 下能收投送的 Mac / 音箱；列表空着先确认两边在同一网络，再看 Windows 防火墙有没有拦这个软件（投送走 7000/7001 端口）。' },
  { selector: '[data-airplay-close]', key: 'airplay-close', label: '收起投送面板', hint: '只关这个浮层，投送不会停；真要断声音点「全部停止」。' },
  {
    selector: '.airplay-device',
    key: 'airplay-device',
    read: (el) => {
      const name = textOf(el.querySelector('.airplay-device-main strong'));
      if (!name) return null;
      if (el.classList.contains('is-active')) return { label: name, hint: '正在投送到这台设备；再点一次就断开，声音回到本机扬声器。' };
      if (el.classList.contains('is-connecting')) return { label: name, hint: '正在连接，别重复点；超过十几秒没动静就点「扫描」重来。' };
      return { label: name, hint: '点一下把当前播放的声音送到这台设备；需要密码或配对码时会在上方出现输入框。' };
    },
  },
  {
    selector: '.airplay-source-btn',
    key: 'airplay-source',
    read: (el) => {
      const mode = el.dataset.airplaySource ?? '';
      const map: Record<string, string> = {
        app: '只把 Zilux2 里正在播的声音送出去，系统其他声音（视频、游戏）仍走本机扬声器。',
        system: '把整台电脑的扬声器输出全部投送出去，本机扬声器会静音 —— 看视频、玩游戏时用这个。',
        mirror: '本机扬声器和接收端同时出声，本机这一路按投送延迟自动对齐，所以不会听到回声。',
      };
      const label = mode === 'system' ? '投送整台电脑' : mode === 'mirror' ? '本机 + 投送同时出声' : '只投送本软件';
      return { label, hint: map[mode] ?? '切换投送声音的来源；切换时会短暂断一下再恢复。' };
    },
  },
  {
    selector: '.airplay-latency-step',
    key: 'airplay-latency-step',
    read: (el) => {
      const label = attr(el, 'aria-label');
      if (!label) return null;
      const map: Record<string, string> = {
        减少延迟: '投送延迟减一档：声音更跟手，但太小会断断续续；画面和声音对不上时先调这里。',
        增加延迟: '投送延迟加一档：更稳、不容易断，代价是声音比画面慢一点。',
        减少本机缓冲: '本机缓冲减一档：本机声音更早出来，调太小会卡顿。',
        增加本机缓冲: '本机缓冲加一档：抗网络抖动，代价是本机声音更晚。',
        本机音更早: '「本机 + 投送」模式下把本机声音往前挪，调到两边听起来是一声而不是两声。',
        本机音更晚: '「本机 + 投送」模式下把本机声音往后挪，调到两边听起来是一声而不是两声。',
      };
      return { label, hint: map[label] ?? '微调投送延迟，改完立即生效。' };
    },
  },
  { selector: '[data-airplay-auto]', key: 'airplay-auto', label: '自动缓冲', hint: '开 = 按实测欠载自动调本机缓冲（网络一抖自己扛）；关 = 固定用下面手调的毫秒数，适合你已经调好不想被改。' },
  { selector: '[data-airplay-volume]', key: 'airplay-volume', label: '投送音量', hint: '只改接收端（Mac / 音箱）的音量，本机音量不变；每台设备还能在列表里单独调。' },
  { selector: '[data-airplay-disconnect]', key: 'airplay-disconnect', label: '全部停止投送', hint: '断开所有接收端并把声音切回本机扬声器；关窗口不一定会停投送，收尾用这个。' },
  { selector: '[data-airplay-device-volume]', key: 'airplay-device-volume', label: '这台设备的音量', hint: '只改这一台接收端的音量，多台同时投送时可以分别调。' },
  { selector: '[data-airplay-password-input]', key: 'airplay-password', label: '设备密码', hint: '接收端（一般是 Mac）弹了密码框就把它显示的密码填这里，只用于这一次连接。' },
  { selector: '[data-airplay-pin-input]', key: 'airplay-pin', label: 'Mac 配对码', hint: 'Mac 屏幕上出现的 4 位数字，填进去才能建立投送；码会过期，超时就重新点设备。' },
  { selector: '.airplay-diag summary', key: 'airplay-diag', label: '投送诊断数据', hint: '只读统计：判断卡顿是网络（欠载、抖动、重连）还是编码（编码失败）用的，平时不用展开。' },
  { selector: '[data-airplay-connect]', key: 'airplay-connect', label: '连接这台设备', hint: '向这台接收端发起投送；第一次连 Mac 会弹配对码，连着时按钮显示「连接中…」，别连点。' },
  { selector: '[data-airplay-stop]', key: 'airplay-stop-one', label: '停止投送到这台', hint: '只断开这一台，其它接收端继续出声；想全部停要走底部的「全部停止投送」。' },
  { selector: '[data-airplay-password-ok]', key: 'airplay-password-ok', label: '连接', hint: '拿上面填的密码去连；密码错会原地提示，不会把设备拉黑，改完再点一次。' },
  { selector: '[data-airplay-password-cancel]', key: 'airplay-password-cancel', label: '取消', hint: '关掉密码框、不连这台；已经连着的设备不受影响。' },
  { selector: '[data-airplay-pin-ok]', key: 'airplay-pin-ok', label: '提交配对码', hint: '把 Mac 屏幕上的 4 位数字填进来再点；码会过期，超时就得在 Mac 上重新触发一次。' },
  { selector: '[data-airplay-pin-cancel]', key: 'airplay-pin-cancel', label: '取消配对', hint: '放弃这次配对；Mac 那边会显示已取消，可以重新点设备再来。' },

  // ── 登录浮层（app.ts openLogin） ──
  {
    selector: '.login-nav-item',
    key: 'login-nav',
    read: (el) => {
      const name = textOf(el.querySelector('.login-nav-name')) || textOf(el);
      const on = el.classList.contains('is-on');
      return { label: name, hint: on ? '当前正在看的平台；两个平台可以同时登录，切换不会把已登录的踢掉。' : '切换到这个平台的登录页；已登录的平台会直接显示账号状态和退出按钮。' };
    },
  },
  { selector: '.login-qr-channel', key: 'login-qr-channel', label: '换一种扫码方式', hint: '同一平台可换扫码入口（手机 QQ / 微信 / 各家 App）；换完旧二维码作废，用新出现的这张扫。' },
  {
    selector: '.login-actions .btn',
    key: 'login-action',
    read: (el) => {
      const label = textOf(el);
      if (label.includes('暂不')) return { label: '暂不登录', hint: '关掉登录浮层先试用；在线搜索、歌单同步这些要登录才有，之后可在 设置 → 账号 里再登。' };
      return { label: label || '进入 Zilux2', hint: '关掉浮层进入主界面；登录状态已经保存在本机，不用再点一次。' };
    },
  },
  { selector: '.login-success .btn', key: 'login-logout', label: '退出登录', hint: '清掉这个平台在本机保存的登录信息；退出后私人歌单、每日推荐会立刻不可用，重新扫码才能恢复。' },
  {
    selector: '.login-panel > .btn.is-primary',
    key: 'login-refresh-qr',
    label: '刷新二维码',
    hint: '重新要一张二维码，旧的立刻作废；「已过期，请点刷新」和换手机重扫都点这里。登录轮询会自己停，不会在后台反复请求。',
  },
  {
    // 这个 class 同时用于「重新检测」和酷狗的「导入 Cookie」，按文字分工。
    selector: '.login-quick-refresh',
    key: 'login-quick-refresh',
    read: (el) => {
      if (textOf(el).includes('Cookie')) {
        return { label: '导入 Cookie', hint: '酷狗不支持扫码，要把浏览器里已登录的 Cookie（含 token、userid）粘进来；粘完整串、别只粘一半，导入后在账号面板能看到状态。' };
      }
      return { label: '重新检测本机 QQ', hint: '重新找本机已登录的 QQ 号；刚登录或刚切换 QQ 才需要点，平时列表会自己刷新。' };
    },
  },
  {
    selector: '.login-quick-btn',
    key: 'login-quick',
    read: (el) => {
      const name = textOf(el.querySelector('.login-quick-name'));
      return { label: name ? `用 ${name} 登录` : '本机 QQ 快捷登录', hint: '拿本机 QQ 的登录态直接登录，不用扫码；用的是这台电脑上 QQ 已经登录的那个号，换号要先在 QQ 里切。' };
    },
  },

  // ── 首页 / 通用分段控件（app.ts、lyricPicker.ts 复用同一批 class） ────────
  { selector: '.brand', key: 'brand-home', label: '回到首页', hint: '点左上角 ZILUX 标志回推荐首页；正在播放的歌继续放，不会打断。' },
  {
    selector: '.seg-btn:not(.home-provider-tab), .ts-seg-btn',
    key: 'seg-btn',
    read: (el) => {
      const label = textOf(el) || '选项';
      if (el.closest('.world-sheet')) {
        if (el.closest('.ts-section-nav')) return { label, hint: '切换设置分类，保留尚未保存的调整。' };
        if (el.closest('.ts-preview-head')) return { label, hint: '切换预览歌词，不改变当前播放的歌曲。' };
        return { label, hint: '在左侧预览效果，点「保存」后应用到播放页。' };
      }
      // 设置里的分段选项（窄/标准/宽、浅/标准/深、标准/高品质/无损）都挂在一行 .field 里：
      // 直接读行标题与行内说明，比「点完立即生效」具体得多。
      const row = el.closest('.field, .set-row');
      const rowLabel = textOf(row?.querySelector('.field-label') ?? null);
      if (rowLabel) {
        const rowHint = textOf(row?.querySelector('.field-hint') ?? null);
        const suffix = el.classList.contains('is-on') ? '（当前就是这个）' : '';
        const what = rowHint ? `「${rowLabel}」：${rowHint}` : `改「${rowLabel}」这一项。`;
        return { label, hint: `${what}点完立即生效并记住，下次打开还是它${suffix}。` };
      }
      return {
        label,
        hint: el.classList.contains('is-on') ? '当前选中的就是这个；再点一次不会取消，只能换到别的项。' : '切换成这一项，点完立即生效并记住，下次打开还是它。',
      };
    },
  },
  { selector: '.search-tab', key: 'search-tab', read: (el) => ({ label: textOf(el) || '来源', hint: '按来源筛搜索结果（全部 / 各平台）；只改列表，不会重新发一次搜索。' }) },
  { selector: '.lp-tab', key: 'lp-tab', read: (el) => ({ label: textOf(el) || '候选源', hint: '切换歌词候选来源（本地 / 在线）；选中哪个就用哪个的时间轴，不合适的再换回来。' }) },
  { selector: '.disc-tab', key: 'disc-tab', read: (el) => ({ label: textOf(el) || '分碟', hint: '在多碟专辑里切换碟片；只换下面显示的曲目，不影响播放队列。' }) },
  { selector: '.theme-swatch', key: 'theme-swatch', read: (el) => ({ label: attr(el, 'title') || '配色样本', hint: '点一下立刻套用这个颜色，界面即时预览；这套颜色只作用于当前主题对应的色位。' }) },
  { selector: '.room-preset-chip', key: 'room-preset', read: (el) => ({ label: textOf(el) || '预设', hint: '套用这个预设的一组参数（一次改多项），换之前的值不会自动记下来。' }) },

  // ── 下载面板 downloadQueue.ts（每个按钮 titles 都在，但原生 title 不解释后果） ──
  {
    selector: '.dlq-act, .dlq-icon-btn, .dlq-foot-btn',
    key: 'dlq-action',
    read: (el) => {
      const label = attr(el, 'title') || attr(el, 'aria-label') || textOf(el);
      if (!label) return null;
      const map: Record<string, string> = {
        在文件夹中显示: '在资源管理器里定位这个文件；还没下完时没有这个按钮。',
        重新下载: '把这一首重新排进队列，会覆盖之前下了一半的文件；已完成的不会重下。',
        暂停下载: '暂停这一首并保留已下部分；想继续要点同一行的继续按钮，不会自动恢复。',
        继续下载: '从断点接着下，不从头开始；网络不好时优先用这个而不是重新下载。',
        取消下载: '取消这一首并丢掉临时文件；已经下完的歌不受影响，想再要得重新加队列。',
        刷新下载列表: '重新读一次磁盘上的下载记录；正在下的任务不会中断。',
        '关闭下载面板（Esc）': '收起面板，下载继续在后台跑；下次打开还在。',
        '在资源管理器中打开下载目录': '打开下载文件所在的文件夹；只开窗口，不改文件。',
        '清空已完成/失败记录（不删除磁盘文件）': '只清掉列表里的记录，磁盘上的音频文件不会被删；想连文件一起删要去文件夹手动删。',
      };
      return { label: label.replace(/（.*?）$/, ''), hint: map[label] ?? '对这条下载任务生效，不影响其他任务。' };
    },
  },

  // ── 壁纸页右下角快捷操作（wall-shortcut，靠 title 区分两枚） ──────────────
  {
    selector: '.wall-shortcut',
    key: 'wall-shortcut',
    read: (el) => {
      const label = attr(el, 'title') || textOf(el);
      if (!label) return null;
      const hint = label.includes('顶部')
        ? '一键滚回壁纸墙最上面；只改滚动位置，不改筛选条件。'
        : '滚到当前正在播放的那张壁纸；没在播放壁纸时这枚是灰的。';
      return { label, hint };
    },
  },
  { selector: '.quick-close', key: 'quick-close', label: '关闭快捷设置', hint: '收起这个浮层，刚才的改动已经生效；再点播放条上的「快捷设置」可以重新打开。' },

  // ── 兜底：所有标题里带中文的按钮（只在没有更具体规则时命中） ─────────────
  {
    selector: '[title]',
    key: 'title-fallback',
    read: (el) => {
      if (!(el instanceof HTMLElement)) return null;
      if (!el.matches('button, [role="button"], a, input[type="range"], select')) return null;
      const label = attr(el, 'title');
      if (!label || label.length > 24) return null;
      // 兜底只给标签，不编通用废话：具体说明留给注册表逐条补。
      return { label };
    },
  },
];

// ───────────────────────────────────────────────────────────────────────────
// 挂载器
// ───────────────────────────────────────────────────────────────────────────

interface TipElements {
  root: HTMLDivElement;
  label: HTMLDivElement;
  hint: HTMLDivElement;
}

let installed = false;
let observer: MutationObserver | null = null;
let scanTimer = 0;
/** 待扫的新增子树，攒到下一次 flush 一起处理。 */
let pendingRoots: Element[] = [];
/** 有待做全量重扫（data-guide 属性变动 = 导航/整页被重建）。 */
let pendingWhole = false;
/** 上一次真正执行扫描的时刻，用来算下一次最早何时可扫。 */
let lastFlush = 0;
let tip: TipElements | null = null;
let tipTarget: HTMLElement | null = null;
let showTimer = 0;
let hideTimer = 0;
let pointerTarget: HTMLElement | null = null;
const seen = new Set<string>();
/** 同一元素被多条规则命中时记下落选的选择器，供清单核对（不参与运行逻辑）。 */
const conflicts = new Map<string, string[]>();
let enabled = true;
let switchObserver: MutationObserver | null = null;

function readEnabled(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) !== '0';
  } catch {
    return true;
  }
}

function writeEnabled(value: boolean): void {
  try {
    if (value) localStorage.removeItem(STORAGE_KEY);
    else localStorage.setItem(STORAGE_KEY, '0');
  } catch {
    /* 存储不可写时只在本次页面内生效 */
  }
}

function slug(input: string): string {
  return input.replace(/[\s/·、，,。.「」"']+/g, '-').slice(0, 48);
}

function resolveKey(rule: GuideRule, label: string): string {
  if (rule.key === 'settings-field' || rule.key === 'settings-row') return `set:${label}`;
  if (rule.key === 'am-range' || rule.key === 'am-seg') return `am-set:${label}`;
  if (rule.key === 'title-fallback') return `title:${label}`;
  // 同一条规则会命中多个不同控件（设置分类、壁纸按钮、队列操作），键里必须带标签，
  // 否则第一个弹过之后其余全被「本会话已弹过」压掉。
  if (rule.read) return `${rule.key ?? slug(rule.selector)}:${label}`;
  return rule.key ?? slug(label);
}

/**
 * 优先级：作者 title（只在通配规则上生效） > 精确选择器 > 类名通配 > [title] 兜底。
 * 具体排序见 tierOf；同档按 RULES 里的声明顺序，越靠前越具体。
 */
function tierOf(rule: GuideRule): number {
  if (rule.tier !== undefined) return rule.tier;
  if (rule.key === 'title-fallback') return 0;
  return rule.wildcard ? 1 : 2;
}

interface GuideMatch {
  rule: GuideRule;
  text: GuideText;
  tier: number;
  index: number;
}

/** 给一个元素找规则并写入 data-guide-*；返回是否新标记。 */
function mark(el: HTMLElement): boolean {
  if (el.hasAttribute('data-guide-key')) return false;
  if (el.dataset.guideOwn === 'true') return false;
  const matches: GuideMatch[] = [];
  RULES.forEach((candidate, index) => {
    if (candidate.within && !el.closest(candidate.within)) return;
    if (!el.matches(candidate.selector)) return;
    // 已经被更外层（如设置行）接管时，不再用 title 兜底插一条更短的提示。
    if (candidate.key === 'title-fallback' && el.closest('[data-guide-key]')) return;
    let text: GuideText | null = null;
    if (candidate.read) {
      const value = candidate.read(el);
      if (value && value.label.trim()) text = { label: value.label.trim(), hint: value.hint?.trim() };
    } else if (candidate.label) {
      text = { label: candidate.label, hint: candidate.hint };
    }
    if (!text) return;
    matches.push({ rule: candidate, text, tier: tierOf(candidate), index });
  });
  if (matches.length === 0) return false;
  matches.sort((a, b) => b.tier - a.tier || a.index - b.index);
  const best = matches[0];
  const title = attr(el, 'title');
  if (best.tier <= 1 && title && title !== best.text.hint) {
    best.text = { label: title.length <= 16 ? title : best.text.label, hint: title };
  }
  const key = resolveKey(best.rule, best.text.label);
  // [title] 是刻意做的兜底，每个带 title 的控件都会命中，不算冲突，免得把表刷满。
  const losers = matches
    .slice(1)
    .filter((m) => m.rule.key !== 'title-fallback')
    .map((m) => m.rule.selector);
  if (losers.length > 0) {
    if (!conflicts.has(key)) conflicts.set(key, losers);
    el.dataset.guideFrom = best.rule.selector;
    el.dataset.guideAlso = losers.join(' | ');
  }
  el.dataset.guideKey = key;
  el.dataset.guideLabel = best.text.label;
  if (best.text.hint) el.dataset.guideHint = best.text.hint;
  else delete el.dataset.guideHint;
  return true;
}

/** 首次全量 + 每次 DOM 变动只扫新增子树，避免整棵树反复 querySelectorAll。 */
function scan(root: ParentNode = document): number {
  let count = 0;
  for (const rule of RULES) {
    const nodes = root.querySelectorAll<HTMLElement>(rule.selector);
    nodes.forEach((node) => {
      if (rule.within && !node.closest(rule.within)) return;
      if (mark(node)) count += 1;
    });
  }
  return count;
}

function ensureTip(): TipElements {
  if (tip) return tip;
  const root = document.createElement('div');
  root.className = 'sg-tip';
  root.setAttribute('role', 'tooltip');
  root.setAttribute('aria-hidden', 'true');
  const arrow = document.createElement('div');
  arrow.className = 'sg-tip-arrow';
  const label = document.createElement('div');
  label.className = 'sg-tip-label';
  const hint = document.createElement('div');
  hint.className = 'sg-tip-hint';
  root.append(arrow, label, hint);
  document.body.append(root);
  tip = { root, label, hint };
  return tip;
}

function clearTimers(): void {
  if (showTimer) window.clearTimeout(showTimer);
  if (hideTimer) window.clearTimeout(hideTimer);
  showTimer = 0;
  hideTimer = 0;
}

function hideTip(immediate = false): void {
  const current = tip;
  tipTarget = null;
  if (!current || current.root.getAttribute('aria-hidden') === 'true') return;
  current.root.classList.add('is-out');
  current.root.classList.remove('is-in');
  current.root.setAttribute('aria-hidden', 'true');
  // 立刻撤掉 data-no-tooltip：让原生 title 重新可用，之后的悬停回落到短提示。
  document.querySelectorAll('[data-guide-sup]').forEach((node) => {
    node.removeAttribute('data-no-tooltip');
    node.removeAttribute('data-guide-sup');
  });
  const delay = immediate ? 0 : 140;
  if (hideTimer) window.clearTimeout(hideTimer);
  hideTimer = window.setTimeout(() => {
    hideTimer = 0;
    if (current.root.getAttribute('aria-hidden') === 'true') current.root.classList.remove('is-out');
  }, delay);
}

function placeTip(target: HTMLElement): void {
  const current = ensureTip();
  const rect = target.getBoundingClientRect();
  const box = current.root.getBoundingClientRect();
  const margin = 10;
  const gap = 9;
  const width = box.width || 240;
  const height = box.height || 48;
  const above = rect.top - margin - height - gap >= 8;
  const left = Math.min(
    Math.max(8, rect.left + rect.width / 2 - width / 2),
    Math.max(8, window.innerWidth - width - 8),
  );
  const anchorX = Math.min(Math.max(12, rect.left + rect.width / 2 - left), Math.max(12, width - 12));
  current.root.style.left = `${Math.round(left)}px`;
  current.root.style.top = `${Math.round(above ? rect.top - height - gap : rect.bottom + gap)}px`;
  current.root.style.setProperty('--sg-arrow-x', `${Math.round(anchorX)}px`);
  current.root.classList.toggle('is-above', above);
}

function reveal(target: HTMLElement): void {
  const key = target.dataset.guideKey ?? '';
  const label = target.dataset.guideLabel ?? '';
  if (!key || !label) return;
  const current = ensureTip();
  current.label.textContent = label;
  current.hint.textContent = target.dataset.guideHint ?? '';
  current.hint.hidden = !target.dataset.guideHint;
  current.root.setAttribute('aria-hidden', 'false');
  current.root.classList.remove('is-out');
  placeTip(target);
  // 先量再定位：内容长度决定气泡高度，所以放到下一帧再校正一次。
  window.requestAnimationFrame(() => {
    if (tipTarget === target) placeTip(target);
  });
  current.root.classList.remove('is-in');
  void current.root.offsetWidth; // 重排一次，保证连点两个控件时入场动画会重新播
  current.root.classList.add('is-in');
  seen.add(key);
  tipTarget = target;
}

function arm(target: HTMLElement, delay: number): void {
  clearTimers();
  const key = target.dataset.guideKey ?? '';
  if (!key || !enabled) return;
  // 已在本次会话弹过：不再重复，交给 title 原生提示（更短但一直可用）。
  if (seen.has(key)) return;
  target.setAttribute('data-no-tooltip', '');
  target.setAttribute('data-guide-sup', '');
  showTimer = window.setTimeout(() => {
    showTimer = 0;
    if (pointerTarget === target || document.activeElement === target || target.contains(document.activeElement)) {
      reveal(target);
    }
  }, delay);
}

function targetFrom(node: EventTarget | null): HTMLElement | null {
  if (!(node instanceof Element)) return null;
  const el = node.closest<HTMLElement>('[data-guide-key]');
  if (!el) return null;
  return el;
}

function onPointerOver(event: PointerEvent): void {
  if (!enabled) return;
  if (event.pointerType === 'touch') return;
  const target = targetFrom(event.target);
  if (!target || target === pointerTarget) return;
  pointerTarget = target;
  if (tipTarget === target) return; // 同一元素内部移动，不重播
  arm(target, HOVER_DELAY);
}

function onPointerOut(event: PointerEvent): void {
  const target = pointerTarget;
  if (!target) return;
  const next = event.relatedTarget;
  if (next instanceof Node && target.contains(next)) return;
  pointerTarget = null;
  clearTimers();
  if (target.hasAttribute('data-guide-sup') && tipTarget !== target) {
    target.removeAttribute('data-no-tooltip');
    target.removeAttribute('data-guide-sup');
  }
  if (tipTarget === target) hideTip();
}

function onFocusIn(event: FocusEvent): void {
  if (!enabled) return;
  const target = targetFrom(event.target);
  if (!target) return;
  pointerTarget = target;
  if (tipTarget === target) return;
  arm(target, FOCUS_DELAY);
}

function onFocusOut(event: FocusEvent): void {
  const target = targetFrom(event.target);
  if (!target) return;
  const next = event.relatedTarget;
  clearTimers();
  if (tipTarget === target && !(next instanceof Node && target.contains(next))) hideTip();
  if (target.hasAttribute('data-guide-sup') && tipTarget !== target) {
    target.removeAttribute('data-no-tooltip');
    target.removeAttribute('data-guide-sup');
  }
}

function onScroll(): void {
  if (tipTarget) hideTip(true);
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape' && tipTarget) hideTip();
}

/** 两次自动扫描之间的最小间隔（ms）。再密就是白烧 CPU，再疏就会出现「点了没提示」。 */
const SCAN_INTERVAL = 160;

/** 执行攒下来的扫描：全量优先，否则只扫新增子树。 */
function flushScan(): void {
  scanTimer = 0;
  lastFlush = performance.now();
  const whole = pendingWhole;
  const roots = pendingRoots;
  pendingWhole = false;
  pendingRoots = [];
  if (whole) {
    scan();
    mountToggle();
    return;
  }
  roots.forEach((root) => {
    if (!root.isConnected) return;
    if (root instanceof HTMLElement) mark(root);
    scan(root);
  });
  mountToggle();
}

function bind(): void {
  document.addEventListener('pointerover', onPointerOver, true);
  document.addEventListener('pointerout', onPointerOut, true);
  document.addEventListener('focusin', onFocusIn, true);
  document.addEventListener('focusout', onFocusOut, true);
  document.addEventListener('pointerdown', () => { if (tipTarget) hideTip(true); }, true);
  window.addEventListener('scroll', onScroll, true);
  window.addEventListener('resize', onScroll, true);
  document.addEventListener('keydown', onKeydown);
  observer = new MutationObserver((records) => {
    for (const record of records) {
      if (record.type === 'attributes') {
        pendingWhole = true;
        continue;
      }
      record.addedNodes.forEach((node) => {
        if (node.nodeType === Node.ELEMENT_NODE) pendingRoots.push(node as Element);
      });
    }
    if (pendingRoots.length > 400) {
      // 一次性插入上千个节点（整页重建）时，逐个扫子树不如整树扫一遍。
      pendingWhole = true;
      pendingRoots.length = 0;
    }
    if (!pendingWhole && pendingRoots.length === 0) return;
    // 固定 120ms 的 debounce 会被高频局部刷新（歌词滚动、进度条、海报轮播每秒几十次
    // childList）无限推迟，定时器永远等不到 120ms 的静默期 —— 设置面板之所以一条都
    // 标不上，就是这个原因。改成「合并 + 节流」：定时器只排一次，到点必扫。
    if (scanTimer) return;
    const now = performance.now();
    const gap = now - lastFlush;
    scanTimer = window.setTimeout(flushScan, gap < SCAN_INTERVAL ? SCAN_INTERVAL - gap : 0);
  });
  observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-guide'] });
}

/** 设置弹层右上角的「引导 开 / 关」开关：只在设置打开时挂一次。 */
function mountToggle(): void {
  const sheet = document.querySelector<HTMLElement>('.sheet.is-center .settings-layout');
  if (!sheet) return;
  const head = sheet.closest('.sheet')?.querySelector<HTMLElement>('.sheet-head');
  if (!head || head.querySelector('.guide-switch')) return;
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'guide-switch';
  button.dataset.guideOwn = 'true';
  head.insertBefore(button, head.lastElementChild ?? null);
  const paint = (): void => {
    button.textContent = enabled ? '引导 开' : '引导 关';
    button.classList.toggle('is-off', !enabled);
    button.setAttribute('aria-pressed', enabled ? 'true' : 'false');
    button.title = enabled ? '关闭引导提示（当前已开启）' : '重新开启引导提示（当前已关闭）';
  };
  button.addEventListener('click', () => {
    setGuidesEnabled(!enabled);
    paint();
  });
  paint();
  if (switchObserver) switchObserver.disconnect();
  switchObserver = new MutationObserver(() => {
    if (!document.contains(head) || !head.querySelector('.guide-switch')) {
      mountToggle();
    }
  });
  switchObserver.observe(document.body, { childList: true, subtree: true });
}

export function guidesEnabled(): boolean {
  return enabled;
}

export function setGuidesEnabled(value: boolean): void {
  enabled = value;
  writeEnabled(value);
  document.documentElement.dataset.guides = value ? 'on' : 'off';
  if (!value) hideTip(true);
}

/** 调试/验收用：列出注册表与当前 DOM 的覆盖情况。 */
export function guideStats(): { rules: number; marked: number; sessionsSeen: number; conflicts: number } {
  return {
    rules: RULES.length,
    marked: document.querySelectorAll('[data-guide-key]').length,
    sessionsSeen: seen.size,
    conflicts: conflicts.size,
  };
}

/**
 * 挂上引导提示。返回卸载函数（热重载 / 单测用）。
 * Lead 只需在 app.ts 里 `import { installGuides } from './guides';` 并调用一次。
 */
export function installGuides(): () => void {
  if (installed) return () => { /* 已安装，卸载交给首个返回值 */ };
  installed = true;
  enabled = readEnabled();
  document.documentElement.dataset.guides = enabled ? 'on' : 'off';
  scan();
  bind();
  mountToggle();
  const api = {
    enabled: () => enabled,
    set: setGuidesEnabled,
    stats: guideStats,
    /** 只读 dump：CDP 里可一次拿到全部已标记项，不用逐个点击。 */
    dump: () => Array.from(document.querySelectorAll<HTMLElement>('[data-guide-key]')).map((el) => ({
      key: el.dataset.guideKey,
      label: el.dataset.guideLabel,
      hint: el.dataset.guideHint ?? '',
      tag: el.tagName.toLowerCase(),
      cls: el.className,
      from: el.dataset.guideFrom ?? '',
      also: el.dataset.guideAlso ?? '',
    })),
    /** 优先级冲突：键 → 落选规则的选择器。清单里已列已知项，这里给运行时实测。 */
    conflicts: () => Array.from(conflicts, ([key, rules]) => ({ key, rules })),
    rescan: () => scan(),
  };
  (window as Window & { __zilux2Guides?: typeof api }).__zilux2Guides = api;
  return () => {
    installed = false;
    if (scanTimer) window.clearTimeout(scanTimer);
    clearTimers();
    observer?.disconnect();
    observer = null;
    switchObserver?.disconnect();
    switchObserver = null;
    document.removeEventListener('pointerover', onPointerOver, true);
    document.removeEventListener('pointerout', onPointerOut, true);
    document.removeEventListener('focusin', onFocusIn, true);
    document.removeEventListener('focusout', onFocusOut, true);
    window.removeEventListener('scroll', onScroll, true);
    window.removeEventListener('resize', onScroll, true);
    document.removeEventListener('keydown', onKeydown);
    hideTip(true);
    tip?.root.remove();
    tip = null;
  };
}
