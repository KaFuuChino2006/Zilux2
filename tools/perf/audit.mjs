// 性能审计驱动：CDP 真实鼠标事件 + rAF 帧间隔采样。
// 用法：node tools/perf/audit.mjs nav|settings|player|lyrics|full
import { writeFile, mkdir } from 'node:fs/promises';

const PORT = Number(process.env.CDP_PORT || 9333);
const targets = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
const pages = targets.filter((t) => t.type === 'page');
const page = pages.find((t) => !/[?&]scene=/.test(t.url)) ?? pages[0];
if (!page) throw new Error('no page');
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((res, rej) => {
  ws.addEventListener('open', res, { once: true });
  ws.addEventListener('error', rej, { once: true });
});
let seq = 0;
const pending = new Map();
ws.addEventListener('message', (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) {
    const p = pending.get(m.id);
    pending.delete(m.id);
    m.error ? p.rej(new Error(JSON.stringify(m.error))) : p.res(m.result);
  }
});
const send = (method, params = {}) =>
  new Promise((res, rej) => {
    const id = ++seq;
    pending.set(id, { res, rej });
    ws.send(JSON.stringify({ id, method, params }));
  });

async function evaluate(expression) {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true });
  if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails, null, 2));
  return r.result.value;
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const INSTALL = `(() => {
  const p = window.__perf || { gaps: [], long: [], frames: 0, t0: 0, last: 0 };
  window.__perf = p;
  p.installed = true; p.on = true;
  p.reset = () => { p.gaps = []; p.long = []; p.frames = 0; p.t0 = performance.now(); p.last = performance.now(); };
  p.stats = () => {
    const dur = performance.now() - p.t0;
    const ds = p.gaps.map(g => g.d).sort((a, b) => a - b);
    const pick = (q) => ds.length ? ds[Math.min(ds.length - 1, Math.floor(ds.length * q))] : 0;
    const over20 = ds.filter(d => d > 20).length;
    const over33 = ds.filter(d => d > 33).length;
    const over50 = ds.filter(d => d > 50).length;
    const max = ds.length ? ds[ds.length - 1] : 0;
    const sum = ds.reduce((s, d) => s + Math.max(0, d - 5), 0);
    return { dur: Math.round(dur), frames: p.frames, fps: +(p.frames / (dur / 1000)).toFixed(1),
      p50: +pick(0.5).toFixed(1), p95: +pick(0.95).toFixed(1), p99: +pick(0.99).toFixed(1),
      gaps20: over20, gaps33: over33, gaps50: over50, maxGap: +max.toFixed(1),
      jankMs: Math.round(sum), longTasks: p.long.slice(), worst: ds.slice(-12) };
  };
  const tick = (now) => {
    if (p.on) {
      if (p.last) { const d = now - p.last; p.frames++; p.gaps.push({ d: Math.round(d * 10) / 10, t: Math.round(now) }); }
      p.last = now;
    }
    requestAnimationFrame(tick);
  };
  if (!p.looping) { p.looping = true; requestAnimationFrame(tick); }
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) p.long.push({ d: Math.round(e.duration), t: Math.round(e.startTime) });
    }).observe({ entryTypes: ['longtask'] });
  } catch {}
  return 'ok';
})()`;

async function clickSelector(selector) {
  // 播放条 / 悬浮 dock 是 hover 才展开的：先把鼠标移到容器上等它露出来，再点目标。
  const owner = await evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return null;
    const bar = el.closest('.playerbar');
    const rail = el.closest('.rail');
    const host = bar || rail;
    if (!host) return null;
    const b = host.getBoundingClientRect();
    return { x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height / 2), tag: bar ? 'bar' : 'rail' };
  })()`);
  if (owner) {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: owner.x, y: owner.y });
    await wait(550);
  }
  const rect = await evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return null;
    const b = el.getBoundingClientRect();
    if (b.width < 2 || b.height < 2) { el.click(); return { via: 'js' }; }
    return { x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height / 2) };
  })()`);
  if (!rect) return { error: 'not-found' };
  if (rect.via === 'js') return rect;
  const { x, y } = rect;
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  await wait(90);
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
  return { x, y };
}

async function measure(label, action, settle = 900) {
  await evaluate('window.__perf?.reset?.()');
  const started = Date.now();
  const act = await action();
  await wait(settle);
  const s = await evaluate('window.__perf?.stats?.() ?? {note:"no-probe"}');
  return { label, wall: Date.now() - started, ...act, ...s };
}

const mode = process.argv[2] || 'nav';
const outDir = `tools/perf/out/${new Date().toISOString().replace(/[:.]/g, '-')}`;
await mkdir(outDir, { recursive: true });

await evaluate(INSTALL);
const results = [];

if (mode === 'sel') {
  const selector = process.argv[3];
  const settle = Number(process.argv[4] || 1200);
  const r = await measure(selector, () => clickSelector(selector), settle);
  results.push(r);
  console.log(JSON.stringify(r, null, 2));
} else if (mode === 'nav') {  const keys = await evaluate(`[...document.querySelectorAll('.rail-btn')].map(b => b.dataset.guide)`);
  for (const key of keys) {
    if (!key) continue;
    // 首页按钮在已经是首页时也点：测的是「无变化时是否还有开销」
    const r = await measure(key, () => clickSelector(`[data-guide="${key}"]`), 900);
    results.push(r);
    console.error(`${key}: fps=${r.fps} >33=${r.gaps33} max=${r.maxGap} long=${r.longTasks.length}`);
  }
} else if (mode === 'settings') {
  await evaluate(`document.querySelector('.sheet .sheet-head .icon-btn')?.click()`);
  await wait(600);
  results.push(await measure('settings:open', () => clickSelector('[data-guide="nav-settings"]'), 1400));
  const tabs = await evaluate(`[...document.querySelectorAll('.settings-nav-btn')].map((t,i)=>({i,text:(t.textContent||'').trim()}))`);
  console.error(`tabs found: ${tabs.length}`);
  for (const t of tabs) {
    const r = await measure(`settings:${t.text}`, () => clickSelector(`.settings-nav-btn:nth-of-type(${t.i + 1})`), 900);
    results.push(r);
    console.error(`settings ${t.text}: fps=${r.fps} p95=${r.p95} >20=${r.gaps20} >33=${r.gaps33} max=${r.maxGap} long=${r.longTasks.length}`);
  }
  results.push(await measure('settings:close', () => evaluate(`document.querySelector('.sheet .sheet-head .icon-btn')?.click()`), 800));
} else if (mode === 'player') {
  const buttons = await evaluate(`[...document.querySelectorAll('.playerbar button')].map((b,i)=>({i,cls:b.className,g:b.dataset.guide||'',w:Math.round(b.getBoundingClientRect().width)}))`);
  for (const b of buttons) {
    if (b.w < 2) continue;
    const sel = b.g ? `[data-guide="${b.g}"]` : `.playerbar button:nth-of-type(${b.i + 1})`;
    const r = await measure(`pb:${b.cls}`, () => clickSelector(sel), 700);
    results.push(r);
    console.error(`${b.cls}: fps=${r.fps} >33=${r.gaps33} max=${r.maxGap}`);
  }
} else if (mode === 'lyrics') {
  await clickSelector('[data-guide="pb-lyrics"]');
  await wait(1400);
  const btns = await evaluate(`[...document.querySelectorAll('.lyrics-view button')].map((b,i)=>({i,cls:b.className,t:(b.textContent||'').trim().slice(0,10),w:Math.round(b.getBoundingClientRect().width)}))`);
  for (const b of btns) {
    if (b.w < 2) continue;
    const r = await measure(`lyr:${b.t || b.cls}`, () => clickSelector(`.lyrics-view button:nth-of-type(${b.i + 1})`), 600);
    results.push(r);
    console.error(`lyr ${b.t || b.cls}: fps=${r.fps} >33=${r.gaps33} max=${r.maxGap}`);
  }
} else if (mode === 'idle') {
  const keys = await evaluate(`[...document.querySelectorAll('.rail-btn')].map(b=>b.dataset.guide).filter(Boolean)`);
  for (const key of keys) {
    await clickSelector(`[data-guide="${key}"]`);
    await wait(1600);
    const r = await measure(`${key}:idle`, async () => ({ via: 'wait' }), 2000);
    results.push(r);
    console.error(`${key} idle: fps=${r.fps} p95=${r.p95} >20=${r.gaps20} max=${r.maxGap}`);
  }
} else if (mode === 'sweep') {
  const DANGER = /删除|退出|卸载|清空|重置|移除|登出|注销|关闭|最大化|还原|最小化|全屏|选择|浏览|导入|取消收藏|取消喜欢|断开|停用/;
  await evaluate(`document.querySelector('.lyrics-close')?.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,pointerType:'mouse'}))`);
  await wait(1200);
  const keysAll = await evaluate(`[...document.querySelectorAll('.rail-btn')].map(b=>b.dataset.guide).filter(Boolean)`);
  const keys = process.argv[3] ? [process.argv[3]] : keysAll;
  for (const key of keys) {
    await clickSelector(`[data-guide="${key}"]`);
    await wait(900);
    const viewName = key;
    const btns = await evaluate(`(() => {
      const out = [];
      const seen = new Set();
      for (const b of document.querySelectorAll('button, [role="button"]')) {
        if (b.closest('.rail') || b.closest('.playerbar')) continue;
        if (b.closest('[aria-hidden="true"]')) continue;
        const r = b.getBoundingClientRect();
        if (r.width < 16 || r.height < 16) continue;
        const cs = getComputedStyle(b);
        if (cs.visibility === 'hidden' || cs.display === 'none' || Number(cs.opacity) < 0.05 || cs.pointerEvents === 'none') continue;
        // 被别的元素盖住（比如固定在右下角的快捷按钮被弹层遮住）也算点不到。
        const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
        if (hit && hit !== b && !b.contains(hit) && !hit.contains(b)) continue;
        const t = ((b.textContent || '').trim() + ' ' + (b.title || '')).trim().slice(0, 40);
        if (!t) continue;
        const sig = t + '|' + Math.round(r.x) + ',' + Math.round(r.y);
        if (seen.has(sig)) continue;
        seen.add(sig);
        out.push({ i: out.length, t, x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) });
        if (out.length >= 24) break;
      }
      return out;
    })()`);
    for (const b of btns) {
      if (DANGER.test(b.t)) continue;
      const label = `${viewName}|${b.t}`;
      await evaluate('window.__perf?.reset?.()');
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: b.x, y: b.y });
      await wait(60);
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: b.x, y: b.y, button: 'left', clickCount: 1 });
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: b.x, y: b.y, button: 'left', clickCount: 1 });
      await wait(750);
      const s = await evaluate('window.__perf?.stats?.() ?? {note:"no-probe"}');
      results.push({ label, ...s });
      if (Number(s.gaps33||0) > 0 || Number(s.maxGap||0) > 40) console.error(`HIT ${label}: p95=${s.p95} >33=${s.gaps33} max=${s.maxGap} long=${s.longTasks.length}`);
      // 点完可能跳走：回到原页面继续
      const hadSheet = await evaluate(`!!document.querySelector('.sheet')`);
      if (hadSheet) {
        await evaluate(`document.querySelector('.sheet .sheet-head .icon-btn')?.click()`);
        await wait(600);
      }
      const now = await evaluate(`document.querySelector('.rail-btn.is-on')?.dataset.guide || ''`);
      if (hadSheet || now !== viewName) {
        await clickSelector(`[data-guide="${viewName}"]`);
        await wait(800);
      }
    }
    console.error(`view ${viewName} done`);
  }
} else if (mode === 'full') {
  for (const key of await evaluate(`[...document.querySelectorAll('.rail-btn')].map(b=>b.dataset.guide).filter(Boolean)`)) {
    results.push(await measure(key, () => clickSelector(`[data-guide="${key}"]`), 850));
  }
}

await writeFile(`${outDir}/${mode}.json`, JSON.stringify(results, null, 2));
console.log(JSON.stringify({ out: `${outDir}/${mode}.json`, rows: results.length }, null, 2));
ws.close();
