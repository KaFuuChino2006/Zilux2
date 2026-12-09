// 全站视图截图：用于改动前后像素级对照。
// 用法：node tools/perf/shots.mjs <tag>
import { writeFile, mkdir } from 'node:fs/promises';

const PORT = Number(process.env.CDP_PORT || 9333);
const tag = process.argv[2] || 'run';
const VIEWS = [
  'nav-home', 'nav-liked', 'nav-recent', 'nav-recommend', 'nav-moods',
  'nav-discover', 'nav-playlists', 'nav-local', 'nav-wallpapers',
  'nav-stats', 'nav-airplay', 'nav-guide', 'nav-settings',
];

const targets = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
const pages = targets.filter((t) => t.type === 'page');
const page = pages.find((t) => !/[?&]scene=/.test(t.url)) ?? pages[0];
if (!page) throw new Error('no page target');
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
const evaluate = async (expression) => {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true });
  if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails));
  return r.result.value;
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const outDir = `tools/perf/shots/${tag}`;
await mkdir(outDir, { recursive: true });

for (const key of VIEWS) {
  const ok = await evaluate(`(() => { const b = document.querySelector('[data-guide="${key}"]'); if (!b) return false; b.click(); return true; })()`);
  if (!ok) { console.log(`SKIP ${key}`); continue; }
  await wait(1100);
  const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  await writeFile(`${outDir}/${key}.png`, Buffer.from(shot.data, 'base64'));
  console.log(`OK ${key}`);
}
ws.close();
console.log(outDir);
