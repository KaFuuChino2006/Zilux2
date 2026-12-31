/*
 * 官方平台插件的「登录面板」内核（模块自管）。
 *
 * 这个文件不是模块，由 build-official-plugins.mjs 原样嵌进每个平台插件的 entry.js：
 * 面板的 DOM、二维码、轮询、本机 QQ 快捷登录、粘贴 Cookie / 汽水客户端导入与退出登录
 * 全部在插件里实现；内核登录浮层只提供外壳（平台列表 + 面板容器）与 host 端口。
 * 受控调用只走 ctx.platform.call(平台, 'auth', op, params) 调用本插件自己声明的接口。
 */

function loginEl(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

function createLoginPanel(ctx, host, LOGIN) {
  const NAME = LOGIN.label;
  let disposed = false;
  const cleanups = [];
  const call = function (op, params, timeoutMs) {
    return ctx.platform.call(LOGIN.id, 'auth', op, params || {}, { timeoutMs: timeoutMs || 30000 });
  };

  function dispose() {
    if (disposed) return;
    disposed = true;
    for (const fn of cleanups.splice(0)) {
      try { fn(); } catch (error) { console.warn('[login-panel] cleanup failed', error); }
    }
  }

  const account = host.account();
  if (account && account.loggedIn) return mountLoggedIn(account);
  return mountQr();

  function mountLoggedIn(info) {
    const logoutBtn = loginEl('button', 'btn', '退出登录');
    logoutBtn.type = 'button';
    logoutBtn.addEventListener('click', async function () {
      if (logoutBtn.disabled || disposed) return;
      logoutBtn.disabled = true;
      try {
        await call('logout', {}, 20000);
        host.toast(`${NAME} 已退出`);
        await host.refreshAccounts();
      } catch (error) {
        logoutBtn.disabled = false;
        host.toast((error && error.message) || '退出登录失败', 'error');
      }
    });
    const root = loginEl('div', 'login-panel login-success');
    root.append(
      loginEl('div', 'login-success-mark', '✓'),
      loginEl('div', 'login-success-title', `${NAME} 已登录`),
      loginEl('div', 'login-success-sub', info.nickname || info.userId || '登录成功'),
      loginEl('div', 'login-success-hint', '登录成功，即将进入 Zilux2；点一下本页可留下继续登录其他平台。'),
      logoutBtn,
    );
    return { root: root, dispose: dispose };
  }

  function mountQr() {
    const root = loginEl('div', 'login-panel');
    const qrHost = loginEl('div', 'qr-shell is-loading');
    qrHost.append(loginEl('div', 'qr-spinner'));
    const note = loginEl('div', 'qr-note', '');
    const action = loginEl('button', 'btn is-primary', '刷新二维码');
    action.type = 'button';
    const hints = loginEl('div', 'login-scan-hints');
    const channels = loginEl('div', 'login-qr-channels');
    channels.setAttribute('role', 'group');
    channels.setAttribute('aria-label', '扫码方式');
    const channelButtons = [];
    const channelSpecs = LOGIN.channels || [];
    let channel = LOGIN.defaultChannel || '';
    let session = null;
    let timer = 0;
    let busy = false;
    let quickBusy = false;
    let polling = false;
    let appearTimer = 0;
    let sparkTimer = 0;
    let autoTimer = 0;

    function stopPoll() {
      if (timer) window.clearInterval(timer);
      timer = 0;
    }
    cleanups.push(function () {
      stopPoll();
      if (appearTimer) window.clearTimeout(appearTimer);
      if (sparkTimer) window.clearTimeout(sparkTimer);
      if (autoTimer) window.clearTimeout(autoTimer);
    });

    function isChannelled() { return channelSpecs.length > 0; }
    function noteFor(ch) {
      const notes = LOGIN.notes || {};
      if (isChannelled()) return ch === 'ptlogin' ? (notes.ptlogin || '') : (notes.app || '');
      return notes.default || '';
    }
    function hintsFor(ch) {
      const map = LOGIN.hints || {};
      if (isChannelled()) return (ch === 'ptlogin' ? map.ptlogin : map.app) || [];
      return map.default || [];
    }
    function syncChannels() {
      for (let index = 0; index < channelButtons.length; index += 1) {
        const button = channelButtons[index];
        button.disabled = busy || quickBusy;
        if (channelSpecs[index] && channelSpecs[index].id === channel) button.classList.add('is-on');
        else button.classList.remove('is-on');
      }
      hints.textContent = '';
      for (const label of hintsFor(channel)) hints.append(loginEl('span', 'login-scan-hint', label));
    }

    function showQr() {
      qrHost.textContent = '';
      if (!session) return;
      if (session.mode === 'image' && session.imageDataUrl) {
        const img = document.createElement('img');
        img.src = session.imageDataUrl;
        img.alt = '二维码';
        qrHost.append(img);
      } else {
        const canvas = document.createElement('canvas');
        qrHost.append(canvas);
        host.drawQr(canvas, session.content || '');
      }
      qrHost.classList.remove('is-loading', 'is-refreshing');
      qrHost.classList.add('is-appearing');
      if (appearTimer) window.clearTimeout(appearTimer);
      appearTimer = window.setTimeout(function () { qrHost.classList.remove('is-appearing'); }, 660);
    }

    function requestQr(ch) {
      const params = {};
      if (LOGIN.mode === 'netease') { if (ch === 'ptlogin') params.channel = 'ptlogin'; }
      else if (LOGIN.mode === 'qq') { params.channel = ch || 'qqmusic'; }
      return call('qr', params, 45000);
    }

    async function poll() {
      if (!session || disposed || quickBusy || polling) return;
      polling = true;
      const current = session;
      try {
        const status = await call('loginStatus', { key: current.key }, 30000);
        if (disposed || quickBusy || session !== current) return;
        if (status.state === 'waiting') note.textContent = status.message || '等待扫码…';
        else if (status.state === 'scanned') note.textContent = status.message || '已扫码，请在手机上确认';
        else if (status.state === 'authorized') {
          stopPoll();
          note.textContent = '登录成功';
          host.toast(`${NAME} 已登录`);
          await host.refreshAccounts();
        } else if (status.state === 'expired' || status.state === 'refused' || status.state === 'error') {
          stopPoll();
          note.textContent = status.message || (status.state === 'expired' ? '二维码已过期，请点刷新' : '登录失败');
          action.textContent = '刷新二维码';
        }
      } catch (error) {
        console.warn('[login-panel] poll login failed', error);
      } finally {
        polling = false;
      }
    }

    function start(force) {
      if (busy || disposed || quickBusy) return;
      if (session && !force) return;
      busy = true;
      stopPoll();
      session = null;
      qrHost.classList.remove('is-appearing', 'is-refreshing');
      qrHost.classList.add('is-loading');
      qrHost.textContent = '';
      qrHost.append(loginEl('div', 'qr-spinner'));
      note.textContent = '正在获取二维码…';
      action.textContent = '刷新二维码';
      action.disabled = true;
      syncChannels();
      const requested = LOGIN.mode === 'qq' ? 'qqmusic' : LOGIN.mode === 'netease' ? channel : '';
      requestQr(requested).then(function (next) {
        if (disposed) return;
        session = next;
        showQr();
        if (!quickBusy) note.textContent = noteFor(channel);
        timer = window.setInterval(function () { void poll(); }, 2000);
      }).catch(async function (error) {
        if (disposed) return;
        if (LOGIN.mode === 'qq' && requested === 'qqmusic') {
          try {
            const fallback = await requestQr('ptlogin');
            if (disposed) return;
            session = fallback;
            showQr();
            if (!quickBusy) note.textContent = '已切回手机 QQ 扫码';
            timer = window.setInterval(function () { void poll(); }, 2000);
            return;
          } catch (fallbackError) {
            console.warn('[login-panel] fallback qr failed', fallbackError);
          }
        }
        console.warn('[login-panel] request qr failed', error);
        qrHost.classList.remove('is-loading');
        const reason = (error && error.message) || '';
        qrHost.textContent = '';
        const fallbackBox = loginEl('div', 'qr-fallback');
        fallbackBox.append(loginEl('div', 'qr-fallback-title', '暂时取不到二维码'));
        fallbackBox.append(loginEl('div', 'qr-fallback-text', reason || '点下面的按钮重试'));
        if (LOGIN.sodaFallback) fallbackBox.append(loginEl('div', 'qr-fallback-text', '可以先退出汽水音乐客户端，用下面的「从本机客户端导入」登录'));
        qrHost.append(fallbackBox);
        if (!quickBusy) {
          note.textContent = LOGIN.sodaFallback && reason
            ? `扫码接口暂不可用（${reason}），请改用下方「从本机客户端导入」或「粘贴 Cookie」`
            : '获取二维码失败，点刷新重试';
        }
        action.textContent = '重新生成';
      }).finally(function () {
        busy = false;
        action.disabled = quickBusy;
        syncChannels();
      });
    }

    action.addEventListener('click', function () {
      qrHost.classList.add('is-refreshing');
      if (sparkTimer) window.clearTimeout(sparkTimer);
      sparkTimer = window.setTimeout(function () { start(true); }, 170);
    });

    for (const spec of channelSpecs) {
      const button = loginEl('button', 'login-qr-channel', spec.label);
      button.type = 'button';
      button.addEventListener('click', function () {
        if (busy || quickBusy || disposed || channel === spec.id) return;
        channel = spec.id;
        syncChannels();
        start(true);
      });
      channelButtons.push(button);
      channels.append(button);
    }

    let quickRow = null;
    let detectQuickAccounts = null;
    if (LOGIN.quick) {
      quickRow = loginEl('div', 'login-quick');
      quickRow.append(loginEl('div', 'login-quick-title', '本机 QQ 快捷登录'));
      const quickStatus = loginEl('div', 'login-quick-hint', '正在查找本机 QQ…');
      quickStatus.setAttribute('role', 'status');
      const quickAccounts = loginEl('div', 'login-quick-accounts');
      const quickRefresh = loginEl('button', 'login-quick-refresh', '重新检测');
      quickRefresh.type = 'button';
      quickRow.append(quickStatus, quickAccounts, quickRefresh);
      quickRow.hidden = true;
      let detecting = false;
      detectQuickAccounts = async function () {
        if (disposed || quickBusy || detecting) return;
        detecting = true;
        quickRefresh.disabled = true;
        quickStatus.textContent = '正在查找本机 QQ…';
        let info = { available: false, accounts: [] };
        try { info = await call('quickAccount', {}, 45000); } catch (error) { info = { available: false, accounts: [] }; }
        detecting = false;
        if (disposed) return;
        quickRefresh.disabled = false;
        quickAccounts.textContent = '';
        const accounts = (info && info.accounts) || [];
        const hasQuickAccounts = !!(info && info.available && accounts.length > 0);
        quickRow.hidden = !hasQuickAccounts;
        quickStatus.textContent = hasQuickAccounts ? '选择头像直接登录' : '未检测到可用 QQ，请扫码登录';
        for (const item of accounts) {
          const avatar = document.createElement('img');
          avatar.className = 'login-quick-avatar';
          avatar.src = item.avatarUrl || '';
          avatar.alt = item.nickname || '';
          avatar.setAttribute('referrerpolicy', 'no-referrer');
          const button = loginEl('button', 'login-quick-btn');
          button.type = 'button';
          button.title = '用本机 QQ 直接登录';
          const text = loginEl('div', 'login-quick-text');
          text.append(loginEl('div', 'login-quick-name', item.nickname || '本机 QQ'), loginEl('div', 'login-quick-hint', '点击直接登录'));
          button.append(avatar, text);
          button.addEventListener('click', async function () {
            if (quickBusy || disposed) return;
            quickBusy = true;
            syncChannels();
            stopPoll();
            action.disabled = true;
            quickRefresh.disabled = true;
            quickAccounts.querySelectorAll('button').forEach(function (node) { node.disabled = true; });
            button.classList.add('is-loading');
            note.textContent = '正在用本机 QQ 登录…';
            try {
              await call('quickLogin', { accountId: item.id }, 130000);
              note.textContent = '登录成功';
              host.toast(`${NAME} 已登录`);
              await host.refreshAccounts();
            } catch (error) {
              if (disposed) return;
              note.textContent = (error && error.message) || '快捷登录未完成，请重试或扫码登录';
              if (session && !timer) timer = window.setInterval(function () { void poll(); }, 2000);
            } finally {
              quickBusy = false;
              syncChannels();
              action.disabled = busy;
              quickRefresh.disabled = false;
              button.classList.remove('is-loading');
              quickAccounts.querySelectorAll('button').forEach(function (node) { node.disabled = false; });
            }
          });
          quickAccounts.append(button);
        }
      };
      quickRefresh.addEventListener('click', function () { void detectQuickAccounts(); });
    }

    let cookieBtn = null;
    if (LOGIN.cookieImport) {
      cookieBtn = loginEl('button', 'login-quick-refresh', LOGIN.cookieImport.button);
      cookieBtn.type = 'button';
      cookieBtn.addEventListener('click', function () {
        const cookie = window.prompt(LOGIN.cookieImport.prompt, '');
        if (!cookie || !cookie.trim()) return;
        call('import', { cookie: cookie.trim() }, 30000)
          .then(function () { return host.refreshAccounts(); })
          .then(function () { host.toast(LOGIN.cookieImport.done); })
          .catch(function (error) { host.toast(`导入失败：${(error && error.message) || String(error)}`, 'error'); });
      });
    }

    let sodaImportBtn = null;
    let sodaCookieBtn = null;
    let sodaForceBtn = null;
    if (LOGIN.sodaFallback) {
      sodaImportBtn = loginEl('button', 'login-quick-refresh', '从本机客户端导入');
      sodaImportBtn.type = 'button';
      sodaImportBtn.addEventListener('click', function () {
        if (sodaImportBtn.disabled) return;
        sodaImportBtn.disabled = true;
        note.textContent = '正在读取本机汽水登录态（需要先退出汽水音乐客户端）…';
        call('web', {}, 660000).then(function () { return host.refreshAccounts(); }).then(function () {
          if (disposed) return;
          host.toast('已导入汽水音乐登录态');
        }).catch(function (error) {
          if (disposed) return;
          note.textContent = `导入失败：${(error && error.message) || String(error)}`;
        }).finally(function () { sodaImportBtn.disabled = false; });
      });
      sodaCookieBtn = loginEl('button', 'login-quick-refresh', '粘贴 Cookie');
      sodaCookieBtn.type = 'button';
      sodaCookieBtn.addEventListener('click', function () {
        const cookie = window.prompt('粘贴 api.qishui.com 的 Cookie（至少包含 sessionid）', '');
        if (!cookie || !cookie.trim()) return;
        call('import', { cookie: cookie.trim() }, 30000)
          .then(function () { return host.refreshAccounts(); })
          .then(function () {
            if (disposed) return;
            host.toast('汽水音乐 Cookie 已导入');
          })
          .catch(function (error) { host.toast(`导入失败：${(error && error.message) || String(error)}`, 'error'); });
      });
      sodaForceBtn = loginEl('button', 'login-quick-refresh', '关闭汽水音乐并导入');
      sodaForceBtn.type = 'button';
      sodaForceBtn.addEventListener('click', function () {
        if (sodaForceBtn.disabled) return;
        if (typeof window.confirm === 'function' && !window.confirm('会先关闭正在运行的汽水音乐客户端，再导入它的登录态。继续？')) return;
        sodaForceBtn.disabled = true;
        if (sodaImportBtn) sodaImportBtn.disabled = true;
        note.textContent = '正在关闭汽水音乐并读取登录态…';
        call('web', { close: '1' }, 660000).then(function () { return host.refreshAccounts(); }).then(function () {
          if (disposed) return;
          host.toast('已导入汽水音乐登录态');
        }).catch(function (error) {
          if (disposed) return;
          note.textContent = `导入失败：${(error && error.message) || String(error)}`;
        }).finally(function () {
          sodaForceBtn.disabled = false;
          if (sodaImportBtn) sodaImportBtn.disabled = false;
        });
      });
    }

    if (isChannelled()) root.append(channels);
    if (cookieBtn) root.append(cookieBtn);
    if (LOGIN.sodaFallback) {
      const sodaActions = loginEl('div', 'login-qr-channels');
      sodaActions.setAttribute('role', 'group');
      sodaActions.setAttribute('aria-label', '汽水登录兜底');
      sodaActions.append(sodaImportBtn, sodaCookieBtn, sodaForceBtn);
      root.append(sodaActions);
    }
    const qrRow = loginEl('div', 'login-qr-row');
    qrRow.append(qrHost);
    if (quickRow) qrRow.append(quickRow);
    root.append(qrRow, note, action, hints);
    syncChannels();
    note.textContent = noteFor(channel);
    if (detectQuickAccounts) void detectQuickAccounts();
    autoTimer = window.setTimeout(function () { start(false); }, 160);
    return { root: root, dispose: dispose };
  }
}
