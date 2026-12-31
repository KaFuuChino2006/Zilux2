namespace Zilux2.Remote;

/// <summary>
/// 注入到播放器页面里的探针脚本（`window.__zxr`）。
///
/// 为什么需要它：宿主只给了页面一条命令白名单（togglePlay/prev/next/volumeUp/…），
/// 没有「播放第 N 首搜索结果」「跳到队列第 K 首」「把音量设成 42%」这类入口。页面自己
/// 的实现（trackRow 的 click → playQueue、upnext 行的 dblclick → playAt、播放条上的音量
/// 滑条 → setVolume）已经是最完整的状态机，所以这里只做**读取 DOM 状态 + 触发同一批控件**，
/// 不复制任何播放逻辑，也就不存在两套状态机打架的问题。
///
/// 与宿主的通道：`window.chrome.webview.postMessage({v:1,type:'remote',...})`（设置卡片用），
/// 反向的调用走 `CoreWebView2.ExecuteScriptAsync`（`__zxr.*` 同步返回 JSON 字符串），
/// 因此轮询不会在 host.log 里留下「unknown message type」噪音。
/// </summary>
internal static class RemoteAgent
{
    /// <summary>脚本版本：页面重载后 RemoteBridge 会重新注入，版本号只用于日志。</summary>
    internal const int Version = 2;

    internal const string Script = """
(function () {
  var VERSION = 2;
  var existing = window.__zxr;
  if (existing && existing.v === VERSION) { return 'kept'; }

  var q1 = function (sel, root) { return (root || document).querySelector(sel); };
  var qa = function (sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); };
  var txt = function (el) { return el ? (el.textContent || '').trim() : ''; };
  var clamp = function (n, lo, hi) { return Math.max(lo, Math.min(hi, n)); };
  var post = function (payload) {
    try {
      if (window.chrome && window.chrome.webview) { window.chrome.webview.postMessage(payload); }
    } catch (err) { /* 浏览器预览里没有宿主通道 */ }
  };

  var A = { v: VERSION };

  function modeButton() {
    return q1('.playerbar .pb-mode[data-mode]') || q1('.pb-mode[data-mode]');
  }

  function volumeInput() {
    return q1('.volume-wrap input.slider[type=range]') || q1('.playerbar input.slider[type=range]');
  }

  function upnextRoot() {
    return q1('.upnext');
  }

  function searchInput() {
    return q1('.search-dock-input') || q1('input.search-dock-input');
  }

  function searchRows() {
    return qa('.search-list .row');
  }

  function rowInfo(row, index) {
    var img = q1('.row-cover img', row) || q1('img', row);
    return {
      i: index,
      title: txt(q1('.row-name', row)) || txt(row),
      artist: txt(q1('.row-artist', row)),
      source: txt(q1('.source-tag', row)),
      dur: txt(q1('.row-dur', row)),
      cover: img ? (img.getAttribute('src') || '') : ''
    };
  }

  function upnextRows() {
    var root = upnextRoot();
    if (!root) { return []; }
    return qa('.upnext-row', root).map(function (row) {
      return {
        i: Number(row.getAttribute('data-queue-index') || '-1'),
        title: txt(q1('.upnext-title', row)),
        artist: txt(q1('.upnext-artist', row))
      };
    });
  }

  // 优先读播放器真实状态（队列完整、与主界面一致）；没有全局状态时才退回抓待播面板 DOM。
  // 播放条上的待播面板是懒渲染的：关着的时候 .upnext-row 不刷新。点一下摘要行（页面监听的是
  // click）让页面自己走 openUpNext() → renderUpNextList(true)，然后同步读回来。
  A.queue = function () {
    if (typeof window.__ziluxPlayer === 'function') {
      try {
        var st = window.__ziluxPlayer();
        if (st && Array.isArray(st.queue)) {
          return {
            available: st.queue.length > 0,
            current: typeof st.index === 'number' ? st.index : 0,
            items: st.queue.map(function (t, i) {
              return {
                i: i,
                title: (t && t.title) || '',
                artist: (t && t.artist) || '',
                source: (t && t.source) || '',
                current: i === st.index
              };
            })
          };
        }
      } catch (err) { /* 退回 DOM 采样 */ }
    }
    var root = upnextRoot();
    if (!root) { return { available: false, reason: 'no-player' }; }
    var items = upnextRows();
    if (!items.length) {
      var summary = q1('.upnext-summary', root);
      if (summary) {
        try {
          summary.click();
        } catch (err) { /* 面板不存在时忽略 */ }
        items = upnextRows();
      }
    }
    return { available: items.length > 0, items: items };
  };

  A.effect = function () {
    try {
      if (window.__ziluxRemote && typeof window.__ziluxRemote.currentEffect === 'function') {
        return window.__ziluxRemote.currentEffect() || 'off';
      }
    } catch (err) { /* 退回存储读取 */ }
    try { return localStorage.getItem('zilux2.lumiere') || 'off'; } catch (err) { return 'off'; }
  };

  A.effects = function () {
    var items = [];
    try {
      var remote = window.__ziluxRemote;
      var list = remote && typeof remote.effects === 'function' ? remote.effects() : [];
      for (var i = 0; i < list.length; i += 1) {
        var item = list[i];
        if (item && item.id) {
          items.push({ id: String(item.id), label: String(item.label || item.id), hint: String(item.hint || '') });
        }
      }
    } catch (err) { /* 插件列表读不到时只留默认档 */ }
    var hasDefault = false;
    for (var j = 0; j < items.length; j += 1) { if (items[j].id === 'off') { hasDefault = true; break; } }
    if (!hasDefault) { items.unshift({ id: 'off', label: '默认', hint: '基础歌词页，不启用插件效果' }); }
    return { current: A.effect(), items: items };
  };

  A.state = function () {
    var btn = modeButton();
    var vol = volumeInput();
    var muted = !!q1('.volume-icon.is-muted') || !!q1('.volume-wrap .is-muted');
    var player = null;
    try { player = typeof window.__ziluxPlayer === 'function' ? window.__ziluxPlayer() : null; } catch (err) { player = null; }
    var track = player && player.track ? { source: player.track.source || '', id: player.track.id || '' } : null;
    return {
      v: VERSION,
      hasPlayer: !!q1('.playerbar'),
      mode: btn ? (btn.getAttribute('data-mode') || '') : '',
      modeTitle: btn ? (btn.getAttribute('title') || '') : '',
      volume: vol ? clamp(Number(vol.value) || 0, 0, 100) : null,
      muted: muted,
      liked: !!(player && player.liked),
      effect: A.effect(),
      track: track
    };
  };

  A.volume = function (percent) {
    var vol = volumeInput();
    if (!vol) { return { ok: false, reason: 'no-slider' }; }
    var value = String(clamp(Math.round(Number(percent) || 0), 0, 100));
    vol.value = value;
    vol.dispatchEvent(new Event('input', { bubbles: true }));
    vol.dispatchEvent(new Event('change', { bubbles: true }));
    return { ok: true, volume: Number(value), muted: !!q1('.volume-icon.is-muted') };
  };

  // 播放模式只有「点一下切下一个」这一条路：按 pointerdown（页面就是监听这个事件），
  // 最多绕一圈，绕不回来就如实报告当前模式。
  A.mode = function (target) {
    var btn = modeButton();
    if (!btn) { return { ok: false, reason: 'no-button' }; }
    var current = btn.getAttribute('data-mode') || '';
    for (var attempt = 0; attempt < 4 && current !== target; attempt += 1) {
      try {
        btn.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerType: 'mouse' }));
      } catch (err) {
        btn.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
      }
      current = btn.getAttribute('data-mode') || '';
    }
    return { ok: current === target, mode: current };
  };

  A.jump = function (queueIndex) {
    var target = Number(queueIndex);
    if (typeof window.__ziluxPlayAt === 'function') {
      try { window.__ziluxPlayAt(target); return { ok: true }; } catch (err) { /* 退回 DOM 双击 */ }
    }
    var root = upnextRoot();
    if (!root) { return { ok: false, reason: 'no-player' }; }
    var items = upnextRows();
    if (!items.length) {
      // 行是懒渲染的：先让面板展开一次，再按 data-queue-index 找。
      A.queue();
      items = upnextRows();
    }
    if (!items.length) { return { ok: false, reason: 'no-queue' }; }
    var index = Number(queueIndex);
    var row = q1('.upnext-row[data-queue-index="' + index + '"]', root);
    if (!row) { return { ok: false, reason: 'row-missing' }; }
    row.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, view: window }));
    return { ok: true };
  };

  // 边打边搜：写进搜索框 + 触发 input，页面自己的防抖/并发搜索会把结果渲染到 .search-list。
  // 这里只负责采样「结果是否稳定」，判定交给宿主轮询。
  A._search = { q: '', startedAt: 0, lastCount: -1, lastChangeAt: 0 };
  A.searchStart = function (text) {
    var input = searchInput();
    if (!input) { return { ok: false, reason: 'no-input' }; }
    var value = String(text || '').slice(0, 100);
    if (!value) { return { ok: false, reason: 'empty' }; }
    input.focus();
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    A._search = { q: value, startedAt: Date.now(), lastCount: -1, lastChangeAt: Date.now() };
    return { ok: true, q: value };
  };

  A.searchPoll = function () {
    var s = A._search;
    if (!s || !s.q) { return { state: 'idle', rows: [] }; }
    var rows = searchRows().map(rowInfo);
    var note = txt(q1('.search-list .search-note') || q1('.search-note'));
    var now = Date.now();
    if (rows.length !== s.lastCount) {
      s.lastCount = rows.length;
      s.lastChangeAt = now;
    }
    var quiet = now - s.lastChangeAt > 550;
    var busy = note.indexOf('搜索中') >= 0 || note.indexOf('加载中') >= 0;
    var state = rows.length > 0 && quiet && !busy ? 'done' : 'pending';
    if (state === 'pending' && now - s.startedAt > 9000) { state = 'timeout'; }
    if (state === 'pending' && rows.length === 0 && quiet && now - s.startedAt > 3000) { state = 'empty'; }
    return { state: state, q: s.q, note: note, rows: rows };
  };

  // 点一首搜索结果：按歌名+歌手找回当前列表里的那一行（列表可能已经重渲染，索引不可靠），
  // 然后触发页面自己的 click → playQueue(queue, index, true)。
  A.play = function (title, artist) {
    var rows = searchRows();
    if (!rows.length) { return { ok: false, reason: 'no-results' }; }
    var wantTitle = String(title || '').trim();
    var wantArtist = String(artist || '').trim();
    var pick = null;
    for (var i = 0; i < rows.length; i += 1) {
      var info = rowInfo(rows[i], i);
      if (info.title === wantTitle && (!wantArtist || info.artist === wantArtist)) { pick = rows[i]; break; }
    }
    if (!pick && wantTitle) {
      for (var j = 0; j < rows.length; j += 1) {
        var loose = rowInfo(rows[j], j);
        if (loose.title === wantTitle) { pick = rows[j]; break; }
      }
    }
    if (!pick) { return { ok: false, reason: 'row-missing' }; }
    pick.click();
    return { ok: true };
  };

  window.__zxr = A;  window.__zxr = A;
  return 'installed';
})()
""";
}
