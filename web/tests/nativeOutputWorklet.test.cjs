const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

test('原生输出跨量子分包保留 Float32 样本、双声道顺序和单声道复制', () => {
  const source = fs.readFileSync(path.resolve(__dirname, '../src/core/audioTap.ts'), 'utf8');
  const worklet = source.split('const NATIVE_WORKLET_SOURCE = `')[1].split('`;')[0];
  const frames = Number(source.match(/const NATIVE_BLOCK_FRAMES = (\d+)/)[1]);
  const packets = [];
  let Processor;
  vm.runInNewContext(worklet.replace('${NATIVE_BLOCK_FRAMES}', String(frames)), {
    AudioWorkletProcessor: class {
      port = { postMessage(data, transfer) { packets.push(structuredClone(data, { transfer }).pcm); } };
    },
    registerProcessor(name, ctor) { Processor = ctor; },
  });
  const processor = new Processor();
  // 300 帧与 128 帧量子不整除，可覆盖一次 process 同时写两包的边界。
  processor.port.onmessage({ data: { block: 300 } });
  const expected = [];
  for (let n = 0; n < 75; n++) {
    const left = Float32Array.from({ length: 128 }, (_, i) => (128*n+i)/4096);
    const right = n % 2 ? left.map(x => -x) : left;
    for (let i = 0; i < left.length; i++) expected.push(left[i], right[i]);
    assert.equal(processor.process([n % 2 ? [left,right] : [left]]), true);
  }
  assert.equal(packets.length, 32);
  assert.deepEqual(packets.flatMap(packet => [...packet]), expected);
  processor.port.onmessage({ data: { stop: true } });
  assert.equal(processor.process([]), false);
});
