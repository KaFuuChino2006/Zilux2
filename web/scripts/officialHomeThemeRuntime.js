const HOME_THEMES = [
  { id: 'original', name: '原版磁贴', hint: '复现原版首页卡片的外观、层次与操作方式', chrome: 'bare' },
  { id: 'minimal', name: '简约', hint: '左侧导航栏 + 右侧内容的常规磁贴，仿 QQ 音乐 / 网易云音乐的简约排布', chrome: 'bare' },
];


function zlxInstallStyle(pluginId, css) {
  if (typeof document === 'undefined' || !document.head) return null;
  const existing = Array.from(document.querySelectorAll('style[data-zlx-home-theme]'))
    .find((node) => node.getAttribute('data-zlx-home-theme') === pluginId);
  if (existing) return existing;
  const style = document.createElement('style');
  style.setAttribute('data-zlx-home-theme', pluginId);
  style.textContent = css;
  document.head.append(style);
  return style;
}

function zlxEl(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

function zlxBtn(label, className, onClick, title) {
  const button = zlxEl('button', className, label);
  button.type = 'button';
  if (title) button.title = title;
  button.addEventListener('click', function (event) {
    event.stopPropagation();
    if (typeof onClick === 'function') onClick(event);
  });
  return button;
}

function zlxCover(item, className) {
  const url = item && typeof item.cover === 'string' ? item.cover : '';
  const fallback = item && item.icon ? String(item.icon).slice(0, 2) : '♪';
  if (!url) return zlxEl('span', (className || 'zlx-cover') + ' is-fallback', fallback);
  const img = zlxEl('img', className || 'zlx-cover');
  img.alt = '';
  img.loading = 'lazy';
  img.decoding = 'async';
  img.referrerPolicy = 'no-referrer';
  img.src = url;
  img.addEventListener('error', function () {
    if (img.isConnected) img.replaceWith(zlxEl('span', (className || 'zlx-cover') + ' is-fallback', fallback));
  }, { once: true });
  return img;
}

function zlxItem(item, index, className) {
  const row = zlxEl('button', 'zlx-row ' + (className || ''));
  row.type = 'button';
  row.title = item.title || '';
  row.append(zlxEl('span', 'zlx-row-index', String(index + 1).padStart(2, '0')));
  row.append(zlxCover(item, 'zlx-row-cover'));
  const main = zlxEl('span', 'zlx-row-main');
  main.append(zlxEl('span', 'zlx-row-title', item.title || '未命名'));
  if (item.sub) main.append(zlxEl('span', 'zlx-row-sub', item.sub));
  row.append(main);
  if (item.side) row.append(zlxEl('span', 'zlx-row-side', item.side));
  if (item.badge) row.append(zlxEl('span', 'zlx-row-badge', item.badge));
  row.addEventListener('click', function (event) {
    event.stopPropagation();
    if (typeof item.onClick === 'function') item.onClick(event);
  });
  return row;
}

function zlxActionButton(model, primary, className) {
  const action = primary
    ? (model.actions || []).find(function (entry) { return entry.primary; }) || (model.actions || [])[0]
    : (model.actions || []).find(function (entry) { return !entry.primary; });
  if (!action) return null;
  return zlxBtn(action.label, className || (primary ? 'zlx-primary' : 'zlx-ghost'), action.onClick, action.title);
}


function zlxEmpty(model) {
  const empty = zlxEl('div', 'zlx-empty');
  empty.append(zlxEl('div', 'zlx-empty-mark', model.emptyIcon || '✦'));
  empty.append(zlxEl('div', 'zlx-empty-title', model.emptyTitle || '暂时没有内容'));
  if (model.emptyText) empty.append(zlxEl('div', 'zlx-empty-text', model.emptyText));
  if (model.emptyAction) {
    empty.append(zlxBtn(model.emptyAction.label || '去看看', 'zlx-primary', model.emptyAction.onClick));
  }
  return empty;
}

function zlxProviderOriginal(model) {
  const card = zlxEl('article', 'zlx-card zlx-orig zlx-orig-playlists');
  const head = zlxEl('div', 'zlx-orig-section-head');
  head.append(zlxEl('h2', 'zlx-orig-section-title', model.title || '推荐歌单'));
  if (model.actions && model.actions.length) {
    const more = zlxActionButton(model, false, 'zlx-orig-more');
    if (more) head.append(more);
  }
  card.append(head);
  if (model.variant === 'provider' || model.variant === 'recommend' || model.variant === 'hot' || model.variant === 'netease') {
    const tabs = zlxEl('div', 'zlx-orig-tabs');
    const labels = model.variant === 'provider'
      ? ['为你推荐', '官方歌单', '精品歌单', '风格分类']
      : model.variant === 'recommend'
        ? ['每日推荐歌单', '多平台精选']
        : [model.subtitle || '热门歌单', '正在流行'];
    labels.forEach(function (label, index) {
      tabs.append(zlxEl('span', 'zlx-orig-tab' + (index === 0 ? ' is-on' : ''), label));
    });
    card.append(tabs);
  }
  const shelf = zlxEl('div', 'zlx-orig-shelf');
  (model.items || []).slice(0, 14).forEach(function (item) {
    const tile = zlxEl('button', 'zlx-orig-tile');
    tile.type = 'button';
    tile.title = item.title || '';
    tile.append(zlxCover(item, 'zlx-orig-tile-cover'));
    tile.append(zlxEl('span', 'zlx-orig-tile-name', item.title || '未命名歌单'));
    tile.append(zlxEl('span', 'zlx-orig-tile-meta', item.sub || item.badge || '歌单'));
    tile.addEventListener('click', function (event) {
      event.stopPropagation();
      if (typeof item.onClick === 'function') item.onClick(event);
    });
    shelf.append(tile);
  });
  card.append(shelf);
  return card;
}

function zlxSodaOriginal(model) {
  const card = zlxEl('article', 'zlx-card zlx-orig zlx-orig-soda');
  const head = zlxEl('div', 'zlx-orig-section-head');
  head.append(zlxEl('h2', 'zlx-orig-section-title', model.title || '汽水音乐'));
  card.append(head);
  const modes = zlxEl('div', 'zlx-soda-modes');
  const all = model.items || [];
  all.slice(0, 3).forEach(function (item, index) {
    const button = zlxEl('button', 'zlx-soda-mode');
    button.type = 'button';
    const left = zlxEl('span', 'zlx-soda-mode-main');
    left.append(zlxEl('strong', '', item.title || ''));
    if (item.sub) left.append(zlxEl('small', '', item.sub));
    button.append(left);
    if (item.cover) button.append(zlxCover(item, 'zlx-soda-mode-cover'));
    else button.append(zlxEl('span', 'zlx-soda-mode-glyph', item.icon || (index === 0 ? '☀' : index === 1 ? '🎧' : '∞')));
    button.addEventListener('click', function (event) {
      event.stopPropagation();
      if (typeof item.onClick === 'function') item.onClick(event);
    });
    modes.append(button);
  });
  card.append(modes);
  if (all.length > 3) {
    const scenes = zlxEl('div', 'zlx-soda-scenes');
    all.slice(3, 9).forEach(function (item) {
      const chip = zlxEl('button', 'zlx-soda-scene');
      chip.type = 'button';
      chip.append(zlxCover(item, 'zlx-soda-scene-cover'));
      chip.append(zlxEl('span', '', item.title || ''));
      chip.addEventListener('click', function (event) {
        event.stopPropagation();
        if (typeof item.onClick === 'function') item.onClick(event);
      });
      scenes.append(chip);
    });
    card.append(scenes);
  }
  return card;
}

function zlxOriginal(model) {
  if (model.family === 'soda') return zlxSodaOriginal(model);
  if (model.family === 'playlists' || model.family === 'provider') return zlxProviderOriginal(model);
  if (model.variant === 'recent') {
    const card = zlxEl('article', 'zlx-card zlx-orig zlx-orig-recent');
    const head = zlxEl('div', 'zlx-orig-section-head');
    head.append(zlxEl('h2', 'zlx-orig-section-title', model.title || '最近播放'));
    const more = zlxActionButton(model, false, 'zlx-orig-more');
    if (more) head.append(more);
    card.append(head);
    const strip = zlxEl('div', 'zlx-orig-recent-strip');
    (model.items || []).slice(0, 18).forEach(function (item, index) {
      strip.append(zlxItem(item, index, 'zlx-orig-recent-row'));
    });
    card.append(strip);
    return card;
  }
  const isLiked = model.variant === 'liked';
  const card = zlxEl('article', 'zlx-card zlx-orig ' + (isLiked ? 'zlx-orig-liked' : 'zlx-orig-daily'));
  const hero = model.hero || {};
  const deck = zlxEl('div', 'zlx-orig-deck');
  const covers = (model.items || []).slice(0, isLiked ? 5 : 3);
  covers.map(function (item, index) { return { item: item, index: index }; }).reverse().forEach(function (entry) {
    const layer = zlxEl('div', 'zlx-orig-layer zlx-orig-layer-' + entry.index);
    layer.append(zlxCover(entry.item, 'zlx-orig-cover'));
    if (entry.index === 0) {
      const play = zlxBtn('▶', 'zlx-orig-play', hero.onClick || model.playAll, '播放全部');
      layer.append(play);
      layer.addEventListener('click', function (event) {
        if (event.target === play) return;
        if (typeof hero.onClick === 'function') hero.onClick(event);
      });
    }
    deck.append(layer);
  });
  if (!covers.length) deck.append(zlxCover({ icon: isLiked ? '♥' : '♪' }, 'zlx-orig-cover'));
  const body = zlxEl('div', 'zlx-orig-body');
  body.append(zlxEl('div', 'zlx-orig-kicker', model.kicker || ''));
  body.append(zlxEl('h2', 'zlx-orig-title', model.title || ''));
  body.append(zlxEl('div', 'zlx-orig-meta', model.meta || ''));
  const actions = zlxEl('div', 'zlx-orig-actions');
  const primary = zlxActionButton(model, true, 'zlx-orig-btn is-primary');
  if (primary) actions.append(primary);
  const secondary = zlxActionButton(model, false, 'zlx-orig-btn');
  if (secondary) actions.append(secondary);
  body.append(actions);
  card.append(deck, body);
  return card;
}

/* ── 简约主题（zlx-clean）：左侧导航栏 + 右侧内容的常规磁贴 ────────────────
 * 仿 QQ 音乐 / 网易云音乐 PC 端的常规内容页：左边是一列侧导航（标识 + 标题信息 +
 * 分类/模式导航 + 主次操作），右边是内容区（曲目表格 / 歌单封面网格 / 汽水场景卡）。
 * 造型随卡片尺寸通过容器查询自动折叠/展开；全部交互仍走 model 里的 onClick。 */

function zlxCleanActionIcon(action) {
  const label = action && action.label ? String(action.label) : '';
  if (label.indexOf('播放') >= 0) return '▶';
  if (label.indexOf('刷新') >= 0 || label.indexOf('重试') >= 0 || label.indexOf('重新') >= 0) return '↻';
  if (label.indexOf('登录') >= 0 || label.indexOf('账号') >= 0) return '◎';
  if (label.indexOf('设置') >= 0) return '⚙';
  if (label.indexOf('全部') >= 0 || label.indexOf('查看') >= 0) return '›';
  return '›';
}

function zlxCleanActionPair(model) {
  const acts = (model && model.actions) || [];
  const primary = acts.find(function (entry) { return entry && entry.primary; }) || acts[0] || null;
  const secondary = acts.find(function (entry) { return entry && entry !== primary; }) || null;
  return { primary: primary, secondary: secondary };
}

function zlxCleanButton(action, primary) {
  const label = (action && action.label) || '去看看';
  const button = zlxEl('button', 'zlx-clean-btn' + (primary ? ' is-primary' : ''));
  button.type = 'button';
  button.title = (action && action.title) || label;
  button.setAttribute('aria-label', label);
  if (primary) {
    const ico = zlxEl('span', 'zlx-clean-btn-ico', zlxCleanActionIcon(action));
    ico.setAttribute('aria-hidden', 'true');
    button.append(ico);
  }
  button.append(zlxEl('span', 'zlx-clean-btn-label', label));
  button.addEventListener('click', function (event) {
    event.stopPropagation();
    if (action && typeof action.onClick === 'function') action.onClick(event);
  });
  return button;
}

function zlxCleanMark(model) {
  // 今日推荐用网易云式的日历牌（30 / 12 月），其余卡片用插件声明的图标。
  const dateMatch = model.variant === 'daily' ? /(\d+)\s*月\s*(\d+)\s*日/.exec(String(model.kicker || '')) : null;
  if (dateMatch) {
    const mark = zlxEl('span', 'zlx-clean-mark is-date');
    mark.setAttribute('aria-hidden', 'true');
    mark.append(zlxEl('span', 'zlx-clean-mark-day', dateMatch[2]));
    mark.append(zlxEl('span', 'zlx-clean-mark-month', dateMatch[1] + ' 月'));
    mark.title = dateMatch[1] + ' 月 ' + dateMatch[2] + ' 日';
    return mark;
  }
  const mark = zlxEl('span', 'zlx-clean-mark', String(model.icon || '♪').slice(0, 2));
  mark.setAttribute('aria-hidden', 'true');
  return mark;
}

function zlxCleanHead(model) {
  const head = zlxEl('div', 'zlx-clean-head');
  const copy = zlxEl('div', 'zlx-clean-copy');
  if (model.kicker) {
    const kicker = zlxEl('span', 'zlx-clean-kicker', model.kicker);
    kicker.title = model.kicker;
    copy.append(kicker);
  }
  const title = zlxEl('h2', 'zlx-clean-title', model.title || '');
  if (model.title) title.title = model.title;
  copy.append(title);
  head.append(zlxCleanMark(model), copy);
  return head;
}

function zlxCleanCategories(model) {
  const variant = model.variant || '';
  const labels = variant === 'provider'
    ? ['为你推荐', '官方歌单', '精品歌单', '风格分类']
    : variant === 'recommend'
      ? ['每日推荐歌单', '多平台精选']
      : [model.subtitle || '热门歌单', '正在流行'];
  const icons = variant === 'provider'
    ? ['♪', '✦', '★', '▦']
    : variant === 'recommend'
      ? ['☀', '☰']
      : ['☰', '↑'];
  const nav = zlxEl('nav', 'zlx-clean-nav zlx-clean-cats');
  nav.setAttribute('aria-hidden', 'true');
  labels.forEach(function (label, index) {
    const item = zlxEl('span', 'zlx-clean-cat' + (index === 0 ? ' is-on' : ''));
    const ico = zlxEl('span', 'zlx-clean-cat-ico', icons[index] || '·');
    ico.setAttribute('aria-hidden', 'true');
    item.append(ico, zlxEl('span', 'zlx-clean-cat-text', label));
    item.title = label;
    nav.append(item);
  });
  return nav;
}

function zlxCleanSide(model, options) {
  const opts = options || {};
  const side = zlxEl('aside', 'zlx-clean-side');
  side.append(zlxCleanHead(model));
  if (model.meta) {
    const meta = zlxEl('span', 'zlx-clean-meta', model.meta);
    meta.title = model.meta;
    side.append(meta);
  }
  if (opts.categories) side.append(zlxCleanCategories(model));
  if (opts.nav) side.append(opts.nav);
  if (opts.actions && (opts.actions.primary || opts.actions.secondary)) {
    const actions = zlxEl('div', 'zlx-clean-actions');
    if (opts.actions.primary) actions.append(zlxCleanButton(opts.actions.primary, true));
    if (opts.actions.secondary) actions.append(zlxCleanButton(opts.actions.secondary, false));
    side.append(actions);
  }
  return side;
}

function zlxCleanShell(side, main) {
  const shell = zlxEl('div', 'zlx-clean-shell');
  shell.append(side, main);
  return shell;
}

function zlxCleanTrackRow(item, index) {
  const row = zlxEl('button', 'zlx-clean-row');
  row.type = 'button';
  row.title = (item.title || '未命名') + (item.sub ? ' — ' + item.sub : '');
  row.append(zlxEl('span', 'zlx-clean-row-idx', String(index + 1).padStart(2, '0')));
  const art = zlxEl('span', 'zlx-clean-row-art');
  art.append(zlxCover(item, 'zlx-cover zlx-clean-thumb'));
  row.append(art);
  row.append(zlxEl('span', 'zlx-clean-row-name', item.title || '未命名'));
  row.append(zlxEl('span', 'zlx-clean-row-sub', item.sub || ''));
  row.append(zlxEl('span', 'zlx-clean-row-src', item.badge || ''));
  row.append(zlxEl('span', 'zlx-clean-row-dur' + (item.side === 'VIP' ? ' is-vip' : ''), item.side || ''));
  row.addEventListener('click', function (event) {
    event.stopPropagation();
    if (typeof item.onClick === 'function') item.onClick(event);
  });
  return row;
}

function zlxCleanTracks(model) {
  const card = zlxEl('article', 'zlx-card zlx-clean zlx-clean-tracks');
  const side = zlxCleanSide(model, { actions: zlxCleanActionPair(model) });
  const main = zlxEl('section', 'zlx-clean-main');
  const colhead = zlxEl('div', 'zlx-clean-colhead');
  colhead.setAttribute('aria-hidden', 'true');
  [['idx', '#'], ['art', ''], ['name', '歌曲'], ['sub', '歌手 / 专辑'], ['src', '来源'], ['dur', '时长']]
    .forEach(function (pair) { colhead.append(zlxEl('span', 'zlx-clean-col-' + pair[0], pair[1])); });
  main.append(colhead);
  const list = zlxEl('div', 'zlx-clean-list');
  (model.items || []).forEach(function (item, index) { list.append(zlxCleanTrackRow(item, index)); });
  main.append(list);
  card.append(zlxCleanShell(side, main));
  return card;
}

function zlxCleanPlaylistTile(item) {
  const tile = zlxEl('button', 'zlx-clean-pl');
  tile.type = 'button';
  tile.title = item.title || '未命名歌单';
  const art = zlxEl('span', 'zlx-clean-pl-art');
  art.append(zlxCover(item, 'zlx-cover zlx-clean-pl-cover'));
  if (item.badge) art.append(zlxEl('span', 'zlx-clean-pl-badge', item.badge));
  const play = zlxEl('span', 'zlx-clean-pl-play', '▶');
  play.setAttribute('aria-hidden', 'true');
  art.append(play);
  tile.append(art);
  tile.append(zlxEl('span', 'zlx-clean-pl-name', item.title || '未命名歌单'));
  if (item.sub) tile.append(zlxEl('span', 'zlx-clean-pl-meta', item.sub));
  tile.addEventListener('click', function (event) {
    event.stopPropagation();
    if (typeof item.onClick === 'function') item.onClick(event);
  });
  return tile;
}

function zlxCleanPlaylists(model) {
  const card = zlxEl('article', 'zlx-card zlx-clean zlx-clean-playlists');
  const side = zlxCleanSide(model, { categories: true, actions: zlxCleanActionPair(model) });
  const main = zlxEl('section', 'zlx-clean-main');
  const grid = zlxEl('div', 'zlx-clean-grid');
  (model.items || []).forEach(function (item) { grid.append(zlxCleanPlaylistTile(item)); });
  main.append(grid);
  card.append(zlxCleanShell(side, main));
  return card;
}

function zlxCleanScene(item) {
  const button = zlxEl('button', 'zlx-clean-scene');
  button.type = 'button';
  button.title = item.title || '';
  const art = zlxEl('span', 'zlx-clean-scene-art');
  art.append(zlxCover(item, 'zlx-cover zlx-clean-scene-cover'));
  button.append(art);
  const text = zlxEl('span', 'zlx-clean-scene-text');
  text.append(zlxEl('span', 'zlx-clean-scene-name', item.title || ''));
  if (item.sub) text.append(zlxEl('span', 'zlx-clean-scene-sub', item.sub));
  button.append(text);
  button.addEventListener('click', function (event) {
    event.stopPropagation();
    if (typeof item.onClick === 'function') item.onClick(event);
  });
  return button;
}

function zlxCleanSoda(model) {
  const card = zlxEl('article', 'zlx-card zlx-clean zlx-clean-soda');
  const all = model.items || [];
  const modes = all.slice(0, 3);
  const scenes = all.slice(3, 9);
  const nav = zlxEl('nav', 'zlx-clean-nav zlx-clean-modes');
  nav.setAttribute('aria-label', (model.title || '汽水音乐') + ' 模式');
  modes.forEach(function (item, index) {
    const button = zlxEl('button', 'zlx-clean-mode' + (index === 0 ? ' is-on' : ''));
    button.type = 'button';
    button.title = item.sub ? (item.title || '') + ' · ' + item.sub : (item.title || '');
    const ico = zlxEl('span', 'zlx-clean-mode-ico', item.icon || (index === 0 ? '☀' : index === 1 ? '🎧' : '∞'));
    ico.setAttribute('aria-hidden', 'true');
    const text = zlxEl('span', 'zlx-clean-mode-text');
    text.append(zlxEl('span', 'zlx-clean-mode-name', item.title || ''));
    if (item.sub) text.append(zlxEl('span', 'zlx-clean-mode-sub', item.sub));
    button.append(ico, text);
    button.addEventListener('click', function (event) {
      event.stopPropagation();
      nav.querySelectorAll('.zlx-clean-mode.is-on').forEach(function (node) { node.classList.remove('is-on'); });
      button.classList.add('is-on');
      if (typeof item.onClick === 'function') item.onClick(event);
    });
    nav.append(button);
  });
  const side = zlxCleanSide(model, { nav: nav });
  const main = zlxEl('section', 'zlx-clean-main');
  const actions = zlxCleanActionPair(model);
  const bodyHead = zlxEl('div', 'zlx-clean-bodyhead');
  bodyHead.append(zlxEl('span', 'zlx-clean-bodyhead-title', scenes.length ? '场景电台' : ''));
  if (actions.secondary) bodyHead.append(zlxCleanButton(actions.secondary, false));
  main.append(bodyHead);
  if (scenes.length) {
    const grid = zlxEl('div', 'zlx-clean-scenes');
    scenes.forEach(function (item) { grid.append(zlxCleanScene(item)); });
    main.append(grid);
  } else {
    main.append(zlxEl('div', 'zlx-clean-note', '暂无场景电台 · 从左侧选择模式即可开始播放'));
  }
  card.append(zlxCleanShell(side, main));
  return card;
}

function zlxCleanEmpty(model) {
  const card = zlxEl('article', 'zlx-card zlx-clean zlx-clean-empty');
  const side = zlxEl('aside', 'zlx-clean-side');
  side.append(zlxCleanHead(model));
  const main = zlxEl('section', 'zlx-clean-main zlx-clean-main-blank');
  const blank = zlxEl('div', 'zlx-clean-blank');
  const mark = zlxEl('span', 'zlx-clean-blank-mark', String(model.emptyIcon || model.icon || '✦').slice(0, 2));
  mark.setAttribute('aria-hidden', 'true');
  blank.append(mark);
  blank.append(zlxEl('strong', 'zlx-clean-blank-title', model.emptyTitle || '暂时没有内容'));
  if (model.emptyText) blank.append(zlxEl('span', 'zlx-clean-blank-text', model.emptyText));
  if (model.emptyAction) blank.append(zlxCleanButton(model.emptyAction, true));
  main.append(blank);
  card.append(zlxCleanShell(side, main));
  return card;
}

function zlxClean(model) {
  if (model.family === 'soda') return zlxCleanSoda(model);
  if (model.family === 'playlists' || model.family === 'provider') return zlxCleanPlaylists(model);
  return zlxCleanTracks(model);
}

function renderHomeCard(model) {
  const id = model && model.theme === 'minimal' ? 'minimal' : 'original';
  if (!model.items || model.items.length === 0) {
    const card = id === 'minimal'
      ? zlxCleanEmpty(model)
      : zlxEl('article', 'zlx-card zlx-empty-theme zlx-theme-' + id);
    if (id !== 'minimal') card.append(zlxEmpty(model));
    card.dataset.theme = id;
    card.dataset.kind = model.family || 'tracks';
    if (id === 'minimal') card.dataset.variant = model.variant || '';
    card.classList.add('zlx-theme-' + id);
    return card;
  }
  const card = id === 'minimal' ? zlxClean(model) : zlxOriginal(model);
  card.dataset.theme = id;
  card.dataset.kind = model.family || 'tracks';
  card.dataset.variant = model.variant || '';
  card.classList.add('zlx-theme-' + id);
  return card;
}
