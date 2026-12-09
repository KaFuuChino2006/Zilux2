// 一次性排查：通过 CDP Runtime.queryObjects 拿到页内所有 HTMLAudioElement（含游离节点）。
const targets = await (await fetch('http://127.0.0.1:9333/json/list')).json();
const page = targets.find((t) => t.type === 'page');
if (!page) throw new Error('no page target');
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  ws.onopen = resolve;
  ws.onerror = reject;
});
let id = 0;
const pending = new Map();
ws.onmessage = (event) => {
  const msg = JSON.parse(event.data);
  if (msg.id && pending.has(msg.id)) {
    pending.get(msg.id)(msg);
    pending.delete(msg.id);
  }
};
const send = (method, params = {}) =>
  new Promise((resolve) => {
    const mid = ++id;
    pending.set(mid, resolve);
    ws.send(JSON.stringify({ id: mid, method, params }));
  });

const proto = await send('Runtime.evaluate', {
  expression: 'HTMLAudioElement.prototype',
  objectGroup: 'audios',
  returnByValue: false,
});
const objects = await send('Runtime.queryObjects', {
  prototypeObjectId: proto.result.result.objectId,
  objectGroup: 'audios',
});
const list = await send('Runtime.callFunctionOn', {
  objectId: objects.result.objects.objectId,
  functionDeclaration: `function () {
    return [...this].map((a) => ({
      src: (a.currentSrc || a.src || '').split('/').pop().slice(0, 48),
      rate: a.playbackRate,
      def: a.defaultPlaybackRate,
      paused: a.paused,
      t: Number(a.currentTime.toFixed(2)),
      dur: Number((a.duration || 0).toFixed(1)),
    }));
  }`,
  returnByValue: true,
});
console.log(JSON.stringify(list.result.result.value, null, 2));
await send('Runtime.releaseObjectGroup', { objectGroup: 'audios' });
ws.close();
