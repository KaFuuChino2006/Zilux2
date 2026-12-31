// 可从仓库根或 web 目录运行：node --test web/tests/accountVerifyChange.test.cjs
// 真实加载 account.ts：/api/account/verify 返回与本地缓存一致时不通知订阅者（回到前台不再触发全首页刷新），
// 失效/原因变化/恢复登录时才通知一次，失效状态没有变化时不重复记 issue。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { installDom, createTsLoader } = require('./helpers/pluginTestKit.cjs');

class OnlineError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

test('account verify only notifies subscribers when login state really changes', async () => {
  const dom = installDom();
  let verifyPayload = { sources: [] };
  const requests = [];
  // 账号操作走平台插件网关（accountGateway.callAccountOp）；这里用桩替掉宿主 Broker。
  const loader = createTsLoader({
    'web/src/online/client.ts': {
      OnlineError,
      isMockOnline: () => false,
      onlineInfo: () => ({ port: 12345, token: 'test-token', ready: true }),
      onlineReady: () => true,
      onOnlineChange: () => () => {},
    },
    'web/src/online/sources.ts': { accountSourceIds: () => ['netease', 'qq'], sourceLoginMode: () => 'qr' },
    'web/src/core/accountGateway.ts': {
      accountGatewayReady: async () => true,
      hasAccountProvider: () => true,
      callAccountOp: async (_source, op) => {
        requests.push(op === 'verify' ? '/api/account/verify' : '/api/account');
        if (op === 'verify') return verifyPayload;
        return { sources: [{ source: 'netease', loggedIn: true, nickname: '夜航星', userId: '42' }, { source: 'qq', loggedIn: false }] };
      },
    },
  });
  let account;
  try {
    account = loader.load('web/src/core/account.ts');
    const notified = [];
    const issues = [];
    account.onAccountChange((changed) => notified.push(changed));
    account.onAccountIssue((issue) => issues.push(issue));

    await account.refreshAccounts();
    assert.deepEqual(notified, [null], 'initial refresh broadcasts once');
    assert.equal(account.accountOf('netease').loggedIn, true);
    assert.equal(account.accountOf('netease').nickname, '夜航星');

    // 1) 有效且缓存已是有效登录：不通知、不记 issue
    verifyPayload = { sources: [{ source: 'netease', loggedIn: true, status: 'valid' }, { source: 'qq', loggedIn: false, status: 'none' }] };
    let found = await account.verifyAccounts();
    assert.deepEqual(found, []);
    assert.equal(notified.length, 1, 'unchanged valid verify must not broadcast');
    assert.equal(issues.length, 0);

    // 2) 首次失效：通知一次、记一条 issue，并保留昵称/头像等资料
    verifyPayload = { sources: [{ source: 'netease', loggedIn: false, status: 'expired', reason: 'cookie 已过期' }] };
    found = await account.verifyAccounts();
    assert.equal(notified.length, 2, 'real expiry broadcasts once');
    assert.equal(issues.length, 1);
    assert.equal(issues[0].reason, 'cookie 已过期');
    assert.equal(found.length, 1);
    const expired = account.accountOf('netease');
    assert.equal(expired.loggedIn, false);
    assert.equal(expired.expired, true);
    assert.equal(expired.nickname, '夜航星', 'verification keeps merged profile fields');

    // 3) 连续两次检测到同一失效：不重复通知、不重复记 issue
    found = await account.verifyAccounts();
    assert.equal(notified.length, 2, 'same expired result must not broadcast again');
    assert.equal(issues.length, 1);
    assert.equal(found.length, 1);
    assert.equal(found[0], issues[0]);
    await account.verifyAccounts();
    assert.equal(notified.length, 2);
    assert.equal(issues.length, 1);

    // 4) 失效原因变化：通知并记新 issue
    verifyPayload = { sources: [{ source: 'netease', loggedIn: false, status: 'expired', reason: 'cookie 被平台风控' }] };
    await account.verifyAccounts();
    assert.equal(notified.length, 3);
    assert.equal(issues.length, 2);
    assert.equal(account.recentAccountIssues()[0].reason, 'cookie 被平台风控');

    // 5) 恢复有效：只通知一次并清除 issue，重复验证安静
    verifyPayload = { sources: [{ source: 'netease', loggedIn: true, status: 'valid' }] };
    found = await account.verifyAccounts();
    assert.deepEqual(found, []);
    assert.equal(notified.length, 4);
    assert.equal(issues.length, 2, 'clearing an issue is not a new issue event');
    assert.deepEqual(account.recentAccountIssues(), []);
    const recovered = account.accountOf('netease');
    assert.equal(recovered.loggedIn, true);
    assert.equal(recovered.expired, undefined);
    assert.equal(recovered.nickname, '夜航星');
    await account.verifyAccounts();
    assert.equal(notified.length, 4, 'unchanged valid verify after recovery stays silent');
    assert.ok(requests.includes('/api/account/verify'));
  } finally {
    dom.cleanup();
  }
});
