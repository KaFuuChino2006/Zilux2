// 极简 CDP 客户端：不依赖 Playwright，Node 26 自带 WebSocket + fetch。
// 用法：
//   node tools/perf/cdp.mjs eval "<js表达式>"      结果 JSON 打印
//   node tools/perf/cdp.mjs shot <out.png>        截图
//   node tools/perf/cdp.mjs click <x> <y>          真实鼠标点击
//   node tools/perf/cdp.mjs move <x> <y>           真实鼠标移动（hover）
//   node tools/perf/cdp.mjs json                   目标列表
import { writeFile } from 'node:fs/promises';

const PORT = Number(process.env.CDP_PORT || 9333);

async function listTargets() {
  const res = await fetch(`http://127.0.0.1:${PORT}/json/list`);
  return res.json();
}

async function connect() {
  const targets = await listTargets();
  // 桌面歌词/壁纸会开多个 scene=wallpaper 的 page；主程序是不带 scene 参数的那个。
  const pages = targets.filter((t) => t.type === 'page');
  const page =
    pages.find((t) => !/[?&]scene=/.test(t.url)) ??
    pages.find((t) => t.type === 'page');
  if (!page) throw new Error('no page target');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });
  let id = 0;
  const pending = new Map();
  ws.addEventListener('message', (event) => {
    const msg = JSON.parse(event.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(JSON.stringify(msg.error)));
      else resolve(msg.result);
    }
  });
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const mid = ++id;
      pending.set(mid, { resolve, reject });
      ws.send(JSON.stringify({ id: mid, method, params }));
    });
  return { ws, send, page };
}

const [cmd, ...args] = process.argv.slice(2);
const { ws, send, page } = await connect();

async function evaluate(expression) {
  const result = await send('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: true,
    userGesture: true,
  });
  if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails, null, 2));
  return result.result.value;
}

try {
  if (cmd === 'json') {
    console.log(JSON.stringify(await listTargets(), null, 2));
  } else if (cmd === 'eval') {
    console.log(JSON.stringify(await evaluate(args.join(' ')), null, 2));
  } else if (cmd === 'shot') {
    const { data } = await send('Page.captureScreenshot', { format: 'png' });
    await writeFile(args[0], Buffer.from(data, 'base64'));
    console.log(`saved ${args[0]}`);
  } else if (cmd === 'click') {
    const x = Number(args[0]);
    const y = Number(args[1]);
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
    console.log(`clicked ${x},${y}`);
  } else if (cmd === 'move') {
    const x = Number(args[0]);
    const y = Number(args[1]);
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    console.log(`moved ${x},${y}`);
  } else {
    console.error('unknown command');
    process.exitCode = 2;
  }
} finally {
  ws.close();
}
