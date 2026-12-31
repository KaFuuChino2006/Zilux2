import {
  clearPluginNotice, getPluginRuntimeState, importPluginPackage, openPluginDirectory, pluginRuntimeAvailable,
  listBundledPlugins, refreshPlugins, restoreBundledPlugin, revealPlugin, setPluginEnabled,
  subscribePluginRuntime, uninstallPlugin, type InstalledPlugin,
} from '../core/pluginRuntime';
import {
  cancelMarket, dismissMarketNotice, hasUpdate, isOfficialMarketPlugin, market, requestMarket, subscribeMarket, type MarketPlugin,
} from '../core/pluginMarket';
import { cascadeDisableIds, dependenciesReady, dependencyProblem, isPluginActive } from '../core/pluginDependencies';
import { pluginActivationErrors, whenPluginActivationsReady } from '../core/pluginActivation';
import { h, icon } from './dom';
import '../styles/plugin-settings.css';

const tabs = ['已安装', '插件市场', '可更新'] as const;
type Tab = typeof tabs[number];
type Plugin = InstalledPlugin | MarketPlugin;
type Row = { item: Plugin; local?: InstalledPlugin; remote?: MarketPlugin };
type SettingsPage = { title: string; open: () => void };
const categories = {
  '歌词效果': 'lyrics', '首页卡片': 'home', '音乐平台': 'headphones',
  '功能插件': 'sparkle', '桌面扩展': 'picture', '界面与设置': 'sliders', '其他': 'layers',
};
function category(item: Plugin): keyof typeof categories {
  const has = (prefix: string) => item.contributions.some(key => key.startsWith(prefix));
  if (has('lyric.effect.')) return '歌词效果';
  if (has('home.tile.')) return '首页卡片';
  if (has('platform.')) return '音乐平台';
  // 功能插件（ctx.ui.rail / ctx.ui.quickTab / feature.* / 宿主端口）：投送、手机遥控、动态壁纸等
  if (has('feature.') || has('ui.rail.') || has('ui.quick.')) return '功能插件';
  if (has('desktop.') || has('wallpaper.')) return '桌面扩展';
  if (has('panel') || has('shell.') || has('settings') || has('plugin.') || has('page')) return '界面与设置';
  return '其他';
}

function button(label: string, click: () => void, glyph = '', style = '', disabled = false): HTMLButtonElement {
  const el = h('button', { type: 'button', class: 'pm-btn ' + style, title: label, 'aria-label': label },
    glyph && icon(glyph, 16), !style.includes('pm-icon') && h('span', { text: label }));
  el.disabled = disabled;
  el.addEventListener('click', click);
  return el;
}

function select(label: string, options: string[], change: () => void): HTMLSelectElement {
  const el = h('select', { 'aria-label': label, title: label }, ...options.map(text => h('option', { text })));
  el.addEventListener('change', change);
  return el;
}

function date(text: string): string {
  const value = new Date(text);
  return Number.isNaN(+value) ? '' : value.toLocaleDateString('zh-CN');
}

function bytes(size?: number): string {
  if (!size) return '大小未知';
  if (size < 1024) return size + ' B';
  return size >= 1048576 ? (size / 1048576).toFixed(1) + ' MB' : (size / 1024).toFixed(1) + ' KB';
}

function field(label: string, value: string | string[]): HTMLElement {
  return h('div', { class: 'pm-field' }, h('span', { text: label }),
    h('div', {}, ...(Array.isArray(value) ? value.map(text => h('code', { text })) : [value])));
}

function panelWarning(item: Plugin): string {
  if (!item.contributions.includes('panel') || ('entrySource' in item && item.entrySource)) return '';
  return '当前客户端暂不支持旧版 HTML 面板，安装后无法在这里打开面板。';
}

function dependencyIssue(item: InstalledPlugin, all: InstalledPlugin[]): string {
  if (dependenciesReady(item, all)) return '';
  const missing = dependencyProblem(item, all);
  if (missing) return missing;
  const ids = Object.keys(item.dependencies).map(id => id.toLowerCase());
  const unavailable = all.filter(p => ids.includes(p.id.toLowerCase()) && !isPluginActive(p, all));
  return '请先启用或修复前置插件「' + unavailable.map(p => p.name).join('、') + '」。';
}

const preferenceKey = 'zilux2.pluginManager.v1';
function preferences() {
  try {
    const raw = JSON.parse(localStorage.getItem(preferenceKey) || '{}');
    return { compact: !!raw.compact, auto: raw.auto !== false,
      favorites: new Set<string>(Array.isArray(raw.favorites) ? raw.favorites : []) };
  } catch { return { compact: false, auto: true, favorites: new Set<string>() }; }
}

export function buildPluginSettingsSection(settingsFor: (id: string) => SettingsPage[] = () => []) {
  const root = h('div', { class: 'plugin-settings' });
  const available = pluginRuntimeAvailable();
  const prefs = preferences();
  const save = () => {
    try { localStorage.setItem(preferenceKey, JSON.stringify({ ...prefs, favorites: [...prefs.favorites] })); }
    catch { /* 存储不可用时仍保留本次会话的选项。 */ }
  };
  let state = getPluginRuntimeState();
  let tab: Tab = '已安装';
  let group = '全部';
  let disposed = false;
  let errors: Record<string, string> = {};
  const expanded = new Set<string>();
  const summary = h('div', { class: 'pm-summary' });
  const toolbar = h('div', { class: 'pm-actions' });
  const navigation = h('div', { class: 'pm-tabs', role: 'group', 'aria-label': '插件视图' });
  const filterBar = h('div', { class: 'pm-filters' });
  const groups = h('div', { class: 'pm-groups' });
  const meta = h('div', { class: 'pm-meta' });
  const notices = h('div', { class: 'pm-notices', 'aria-live': 'polite' });
  const list = h('div', { class: 'pm-list' });
  const recovery = h('details', { class: 'pm-recovery' });
  const preferencesPanel = h('div', { class: 'pm-preferences', hidden: true });
  const dialog = h('dialog', { class: 'pm-dialog', 'aria-label': '确认插件操作' });
  const search = h('input', { type: 'search', placeholder: '搜索插件、作者、标签或权限', 'aria-label': '搜索插件' });
  search.addEventListener('input', paintList);
  const status = select('筛选状态', ['所有状态', '已启用', '已停用', '待处理', '未安装', '有更新', '已收藏', '内置插件', '沙箱插件'], paintList);
  const sort = select('排序方式', ['默认排序', '名称排序', '最近安装', '权限最多', '收藏优先'], paintList);
  const density = button('切换紧凑视图', () => { prefs.compact = !prefs.compact; save(); paintList(); }, 'list', 'pm-icon');
  const auto = h('input', { type: 'checkbox' });
  auto.checked = prefs.auto;
  auto.addEventListener('change', () => {
    prefs.auto = auto.checked;
    save();
    if (auto.checked) sync();
  });
  filterBar.append(h('label', { class: 'pm-search' }, icon('search', 17), search), status, sort, density);
  const options = button('插件中心选项', () => {
    preferencesPanel.hidden = !preferencesPanel.hidden;
    options.setAttribute('aria-expanded', String(!preferencesPanel.hidden));
  }, 'sliders', 'pm-icon');
  options.setAttribute('aria-expanded', 'false');
  preferencesPanel.append(h('label', {}, auto, '打开插件中心时检查更新（5 分钟内复用上次结果）'),
    h('span', { text: 'GitHub · KaFuuChino2006/zilux2-plugins' }),
    h('span', { text: '安装前会核对 SHA-256 和清单。离线时仍可导入本地 .zplug 或 .zip 包。' }));
  root.append(
    h('header', { class: 'pm-head' },
      h('div', { class: 'pm-brand' }, h('div', { class: 'pm-symbol' }, icon('layers', 26)),
        h('div', {}, h('h2', { text: '插件中心' }), summary)), toolbar),
    preferencesPanel, navigation, filterBar, groups, notices, recovery, meta, list, dialog,
  );

  const busy = () => !!(state.importing || state.removing || state.toggling || market.item);
  function sync() {
    if (!market.action && available) requestMarket('marketList');
  }

  function reset(target: Tab, query = '') {
    tab = target;
    search.value = query;
    group = '全部';
    status.selectedIndex = 0;
    if (tab !== '已安装' && !market.checkedAt) sync();
    paint();
  }

  function confirm(title: string, content: HTMLElement[], label: string, act: () => void, danger = false) {
    const cancel = button('取消', () => dialog.close());
    const ok = button(label, () => { dialog.close(); if (!busy()) act(); }, '', danger ? 'pm-danger' : 'pm-primary');
    dialog.replaceChildren(h('h3', { text: title }), ...content, h('div', { class: 'pm-actions' }, cancel, ok));
    dialog.showModal();
    cancel.focus();
  }

  function install(item: MarketPlugin, local?: InstalledPlugin) {
    const added = item.permissions.filter(p => !local?.permissions.includes(p));
    const version = local ? 'v' + local.version + ' → v' + item.version : 'v' + item.version;
    const official = isOfficialMarketPlugin(item);
    confirm((local ? '更新' : '安装') + '「' + item.name + '」', [
      field('发布信息', [item.author, version, bytes(item.size)]),
      field('下载地址', item.download), field('SHA-256', item.sha256),
      field('声明权限', item.permissions.length ? item.permissions : '无'),
      ...(local && added.length ? [field('新增权限', added)] : []),
      field('提供功能', item.contributions.length ? item.contributions : '未声明'),
      h('p', { text: official
        ? '官方插件将由宿主校验下载摘要、清单与官方仓库地址，安装后按受信任的官方运行时加载。'
        : '将校验下载摘要及插件清单，安装后按沙箱规则加载。请只安装你信任的插件。' }),
      ...(panelWarning(item) ? [h('p', { class: 'pm-warning', text: panelWarning(item) })] : []),
    ], local ? '确认更新' : '下载并安装', () => {
      clearPluginNotice();
      requestMarket('marketInstall', item);
    });
  }

  function dependents(item: InstalledPlugin) {
    const ids = new Set(cascadeDisableIds(item.id, state.plugins));
    return state.plugins.filter(p => ids.has(p.id));
  }

  function toggle(item: InstalledPlugin) {
    const affected = dependents(item).filter(p => p.enabled);
    if (!item.enabled || !affected.length) { setPluginEnabled(item, !item.enabled); return; }
    confirm('停用「' + item.name + '」？', [
      h('p', { text: '以下插件也会停用。重新启用前置插件后，需要手动启用它们。' }),
      field('同时停用', affected.map(p => p.name)),
    ], '一起停用', () => setPluginEnabled(item, false), true);
  }

  function remove(item: InstalledPlugin) {
    confirm('卸载「' + item.name + '」？', [
      field('已安装版本', [item.id, 'v' + item.version]),
      h('p', { text: '将删除这个已安装版本并清理它的专属数据和账号凭据。原始插件包会保留。其他已安装版本可能重新生效。' }),
      ...(!item.sandboxed ? [h('p', { text: '内置插件卸载后不会自动装回，可在「已安装」顶部恢复随程序分发的版本。' })] : []),
    ], '确认卸载', () => uninstallPlugin(item), true);
  }

  function issue(item?: InstalledPlugin): string {
    if (!item) return '';
    return item.entryError || dependencyIssue(item, state.plugins) || panelWarning(item)
      || (item.enabled && item.entrySource && Object.hasOwn(errors, item.id) ? errors[item.id] : '');
  }

  function details({ item, local, remote }: Row) {
    const block = h('div', { class: 'pm-details' }, field('插件 ID', item.id),
      field('运行环境', ['API ' + item.apiVersion,
        ...(local ? [local.runtime, local.sandboxed ? '沙箱' : '内置'] : remote && isOfficialMarketPlugin(remote) ? ['官方受信任'] : [])]),
      field('声明权限', item.permissions.length ? item.permissions : '无'),
      field('提供功能', item.contributions.length ? item.contributions : '未声明'));
    if (item.tags.length) block.append(field('标签', item.tags));
    if (local) {
      if (local.updatedAt) block.append(field('本地更新', date(local.updatedAt)));
      if (local.platform) block.append(field('平台接口', local.platform.ops), field('登录方式', local.platform.authMethods));
      const deps = Object.entries(local.dependencies);
      const users = dependents(local);
      for (const [id, range] of deps) {
        const dep = state.plugins.find(p => p.id.toLowerCase() === id.toLowerCase());
        const label = (dep?.name || id) + ' ' + range + (dep ? (dep.enabled ? ' · 已启用' : ' · 已停用') : ' · 查找安装');
        block.append(h('div', { class: 'pm-field' }, h('span', { text: '前置插件' }),
          button(label, () => reset(dep ? '已安装' : '插件市场', id), 'search')));
      }
      if (users.length) block.append(field('依赖此插件', users.map(p => p.name)));
      if (local !== item) block.append(field('本地权限', local.permissions.length ? local.permissions : '无'));
    }
    if (remote) {
      block.append(field('市场版本', ['v' + remote.version, bytes(remote.size), remote.license || '未注明许可']),
        field('下载地址', remote.download), field('SHA-256', remote.sha256));
      if (remote.homepage) block.append(field('项目主页', remote.homepage));
    }
    const actions = h('div', { class: 'pm-actions' });
    if (local) {
      const blocked = dependents(local).length > 0;
      actions.append(button('打开位置', () => revealPlugin(local), 'folder'),
        button('卸载', () => remove(local), 'trash', 'pm-danger', busy() || blocked));
      if (blocked) actions.append(h('span', { text: '卸载前需先移除依赖它的插件。' }));
    }
    if (remote) actions.append(button('仅下载 .zplug', () => {
      clearPluginNotice();
      requestMarket('marketSave', remote);
    }, 'download', '', busy() || !!market.action));
    block.append(actions);
    return block;
  }
  function card(row: Row) {
    const { item, local, remote } = row;
    const kind = category(item);
    const favorite = prefs.favorites.has(item.id);
    const update = hasUpdate(local, remote);
    const open = expanded.has(item.id);
    const problem = issue(local) || (remote && !remote.canInstall ? '此 API 或版本格式暂不支持安装。' : panelWarning(item));
    const star = button(favorite ? '取消收藏' : '收藏', () => {
      if (favorite) prefs.favorites.delete(item.id);
      else prefs.favorites.add(item.id);
      save();
      paintList();
    }, favorite ? 'starFill' : 'star', 'pm-icon pm-star' + (favorite ? ' is-on' : ''));
    const title = h('div', { class: 'pm-title' }, h('h3', { text: item.name }),
      h('span', { text: 'v' + item.version }), star);
    const subtitle = [kind, item.author, local ? (local.sandboxed ? '沙箱' : '内置') : bytes(remote?.size)];
    if (local && local !== item) subtitle.push('已安装 v' + local.version);
    const actions = h('div', { class: 'pm-actions' });
    if (remote && (!local || update)) {
      actions.append(button(update ? '更新至 ' + remote.version : '安装', () => install(remote, local), 'download',
        'pm-primary', busy() || !!market.action || !remote.canInstall || !state.loaded || !!state.error));
    }
    if (local) {
      if (local.enabled) {
        for (const page of settingsFor(local.id)) actions.append(button(page.title, page.open, 'settings'));
      }
      const switching = state.toggling === local.id + '@' + local.version;
      const toggleButton = button(switching ? '处理中' : local.enabled ? '已启用' : '已停用',
        () => toggle(local), '', 'pm-toggle', busy() || (!local.enabled && !!dependencyIssue(local, state.plugins)));
      toggleButton.setAttribute('role', 'switch');
      toggleButton.setAttribute('aria-checked', String(local.enabled));
      toggleButton.title = local.enabled ? '停用 ' + item.name : '启用 ' + item.name;
      toggleButton.setAttribute('aria-label', toggleButton.title);
      actions.append(toggleButton);
    }
    const more = button(open ? '收起' : '详情', () => {
      if (open) expanded.delete(item.id);
      else expanded.add(item.id);
      paintList();
    }, open ? 'chevronUp' : 'chevronDown', 'pm-more');
    more.setAttribute('aria-expanded', String(open));
    actions.append(more);
    const content = h('div', { class: 'pm-copy' }, title, h('div', { class: 'pm-byline', text: subtitle.filter(Boolean).join('  ·  ') }),
      item.description && h('p', { class: 'pm-description', text: item.description }),
      problem && h('div', { class: 'pm-warning', text: problem }));
    return h('article', { class: 'pm-card' + (open ? ' is-open' : ''), 'data-id': item.id },
      h('div', { class: 'pm-row' },
        h('div', { class: 'pm-mark', 'data-kind': kind }, icon(categories[kind], 21)), content, actions),
      open && details(row));
  }

  function paintList() {
    const localMap = new Map(state.plugins.map(p => [p.id.toLowerCase(), p]));
    const missing = state.bundles.filter(p => !localMap.has(p.id.toLowerCase()));
    recovery.hidden = tab !== '已安装' || !state.loaded || !!state.error || !missing.length;
    recovery.replaceChildren(h('summary', { text: '恢复内置插件 · ' + missing.length + ' 个未安装' }),
      ...missing.map(p => h('div', {}, h('span', { text: p.name + '  v' + p.version }),
        button('恢复', () => confirm('恢复「' + p.name + '」？', [
          field('内置版本', [p.id, 'v' + p.version]),
          h('p', { text: '从程序目录重新安装。已删除的插件数据和凭据无法恢复。' }),
        ], '确认恢复', () => restoreBundledPlugin(p.id, p.version)), 'refresh', '', busy()))));
    const remoteMap = new Map(market.plugins.map(p => [p.id, p]));
    const updates = market.plugins.filter(p => hasUpdate(localMap.get(p.id), p));
    const rows: Row[] = tab === '已安装'
      ? state.plugins.map(item => ({ item, local: item, remote: remoteMap.get(item.id.toLowerCase()) }))
      : (tab === '可更新' ? updates : market.plugins).map(item => ({ item, local: localMap.get(item.id), remote: item }));
    const counts = [state.loaded ? state.plugins.length : null, market.checkedAt ? market.plugins.length : null,
      state.loaded && market.checkedAt ? updates.length : null];
    navigation.replaceChildren(...tabs.map((name, i) => {
      const control = button(name, () => reset(name), '', 'pm-tab');
      control.setAttribute('aria-pressed', String(name === tab));
      if (counts[i] != null) control.append(h('b', { text: String(counts[i]) }));
      return control;
    }));
    const query = search.value.trim().toLowerCase().split(/\s+/);
    const filtered = rows.filter(({ item, local, remote }) => {
      switch (status.value) {
        case '已启用': if (!local?.enabled) return false; break;
        case '已停用': if (local?.enabled !== false) return false; break;
        case '待处理': if (!(issue(local) || panelWarning(item) || (remote && !remote.canInstall))) return false; break;
        case '未安装': if (local) return false; break;
        case '有更新': if (!hasUpdate(local, remote)) return false; break;
        case '已收藏': if (!prefs.favorites.has(item.id)) return false; break;
        case '内置插件': if (local?.sandboxed !== false) return false; break;
        case '沙箱插件': if (!local?.sandboxed) return false; break;
      }
      const haystack = [item.id, item.name, item.author, item.description, category(item), ...item.tags,
        ...item.contributions, ...item.permissions].join(' ').toLowerCase();
      return query.every(part => haystack.includes(part));
    });
    const kinds = ['全部', ...Object.keys(categories).filter(name => name === group || rows.some(r => category(r.item) === name))];
    groups.replaceChildren(...kinds.map(name => {
      const count = name === '全部' ? filtered.length : filtered.filter(row => category(row.item) === name).length;
      const control = button(name, () => { group = name; paintList(); }, '', 'pm-group');
      control.setAttribute('aria-pressed', String(group === name));
      control.append(h('span', { text: String(count) }));
      return control;
    }));
    const visible = filtered.filter(row => group === '全部' || category(row.item) === group);
    visible.sort((a, b) => {
      switch (sort.value) {
        case '名称排序': return a.item.name.localeCompare(b.item.name, 'zh-CN');
        case '最近安装': return (b.local?.updatedAt || '').localeCompare(a.local?.updatedAt || '');
        case '权限最多': return b.item.permissions.length - a.item.permissions.length;
        case '收藏优先': return Number(prefs.favorites.has(b.item.id)) - Number(prefs.favorites.has(a.item.id));
        default: return 0;
      }
    });
    root.classList.toggle('is-compact', prefs.compact);
    density.setAttribute('aria-pressed', String(prefs.compact));
    const online = tab !== '已安装';
    const info = online
      ? ['GitHub / zilux2-plugins', market.updatedAt && '索引更新于 ' + date(market.updatedAt),
        market.skipped && '已跳过 ' + market.skipped + ' 条不支持的记录'].filter(Boolean).join(' · ')
      : state.directory;
    meta.replaceChildren(h('span', { text: info, title: info }), h('strong', { text: visible.length + ' 项' }));
    list.replaceChildren();
    if (visible.length && available && !(state.error && !online)) {
      list.append(...visible.map(card));
      return;
    }
    let message = '没有匹配的插件';
    let action: HTMLElement | null = button('清除筛选', () => reset(tab));
    if (!available) { message = '请在 Zilux2 桌面客户端中管理插件'; action = null; }
    else if (state.error && !online) { message = '无法读取插件目录'; action = button('重试', refreshPlugins); }
    else if (online && !market.checkedAt) {
      message = market.action ? '正在连接 GitHub…' : '尚未获取市场索引';
      action = market.action ? null : button('重新获取', sync);
    } else if (!state.loaded && !online) { message = '正在读取已安装插件…'; action = null; }
    else if (!rows.length && tab === '已安装') { message = '还没有安装插件'; action = button('浏览插件市场', () => reset('插件市场')); }
    else if (!rows.length && tab === '可更新') {
      message = state.error || !state.loaded ? '等待本地插件目录' : '当前市场索引中没有可用更新';
      action = button('检查更新', sync, 'refresh', '', !!market.action);
    } else if (!rows.length) { message = '市场暂未收录插件'; action = null; }
    list.append(h('div', { class: 'pm-empty' }, icon(online ? 'download' : 'layers', 28), h('strong', { text: message }), action));
  }

  function paintNotices() {
    notices.replaceChildren();
    function show(text: string, error: boolean, close?: () => void) {
      if (text) notices.append(h('div', { class: 'pm-notice' + (error ? ' pm-warning' : ''), role: error ? 'alert' : 'status' },
        icon('info', 16), h('span', { text }), close && button('关闭', close, 'close', 'pm-icon')));
    }
    show(state.error, true);
    show(state.notice, state.noticeKind === 'error', clearPluginNotice);
    show(market.error || market.notice, !!market.error, dismissMarketNotice);
    if (market.action) {
      const progress = h('progress', { max: market.total || 1, 'aria-label': '下载进度' });
      if (market.total) progress.value = market.received;
      const label = !market.item ? '正在同步 GitHub 市场…' : market.committing
        ? (market.action === 'marketInstall' ? '正在安装…' : '正在保存…')
        : '下载 ' + market.item.name + (market.total ? ' · ' + Math.floor(market.received / market.total * 100) + '%' : '');
      notices.append(h('div', { class: 'pm-notice' }, h('span', { text: label }), progress,
        !market.committing && button('取消', cancelMarket)));
    }
  }

  function paint() {
    const enabled = state.plugins.filter(p => p.enabled).length;
    summary.textContent = state.loaded ? enabled + ' 个启用 · ' + (state.plugins.length - enabled) + ' 个停用' : '管理插件与更新';
    toolbar.replaceChildren(
      button(state.importing ? '导入中…' : '本地导入', importPluginPackage, 'download', '', !available || busy()),
      button('打开目录', openPluginDirectory, 'folder', 'pm-icon', !available),
      button('刷新本地与市场', () => { refreshPlugins(); listBundledPlugins(); sync(); }, 'refresh', 'pm-icon',
        !available || busy() || state.loading || !!market.action), options);
    paintNotices();
    paintList();
  }

  let previousAction = market.action;
  const offMarket = subscribeMarket(() => {
    if (market.action && market.action === previousAction) paintNotices();
    else paint();
    previousAction = market.action;
  });
  const offRuntime = subscribePluginRuntime(snapshot => {
    state = snapshot;
    paint();
    void whenPluginActivationsReady().then(() => {
      if (disposed) return;
      const next = pluginActivationErrors();
      if (JSON.stringify(errors) !== JSON.stringify(next)) { errors = next; paintList(); }
    });
  });
  paint();
  // The global settings search also constructs hidden panes. Don't fetch until visible.
  function onOpen() {
    if (!state.loading && !busy()) refreshPlugins();
    listBundledPlugins();
    if (prefs.auto && Date.now() - market.checkedAt > 300000) sync();
  }
  const observer = available && typeof IntersectionObserver !== 'undefined' ? new IntersectionObserver(entries => {
    if (!entries.some(entry => entry.isIntersecting)) return;
    observer?.disconnect();
    onOpen();
  }) : null;
  observer?.observe(root);
  if (available && !observer) onOpen();
  return {
    element: root,
    dispose() {
      disposed = true;
      observer?.disconnect();
      offMarket();
      offRuntime();
      if (dialog.open) dialog.close();
    },
  };
}
