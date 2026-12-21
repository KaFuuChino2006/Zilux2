'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const moduleUrl = pathToFileURL(path.join(__dirname, '..', 'src', 'ui', 'wheelScroll.ts')).href;

function createScroller({ scrollWidth = 1000, clientWidth = 600, scrollLeft = 0 } = {}) {
  const listeners = {};
  return {
    scrollLeft,
    scrollWidth,
    clientWidth,
    addEventListener(type, listener) {
      listeners[type] = listener;
    },
    wheel(deltaY, deltaX = 0) {
      let prevented = false;
      listeners.wheel({
        deltaY,
        deltaX,
        preventDefault() {
          prevented = true;
        },
      });
      return prevented;
    },
    pointerdown() {
      listeners.pointerdown?.();
    },
  };
}

test('横向滚轮滚到最右端时能把最后一张完整滚出来，再滚才交给页面', async () => {
  const frames = [];
  globalThis.window = {
    requestAnimationFrame(fn) {
      frames.push(fn);
      return frames.length;
    },
    cancelAnimationFrame() {},
  };
  try {
    const { enableWheelScroll } = await import(moduleUrl);
    const scroller = createScroller(); // max scrollLeft = 400
    enableWheelScroll(scroller, 1);

    assert.equal(scroller.wheel(350), true);
    // 这一格本身会越过 max：不能提前把事件还给页面，否则目标停在 350，
    // 最后 50px（末尾卡片）永远滚不出来。
    assert.equal(scroller.wheel(100), true);
    while (frames.length) frames.shift()();
    assert.equal(scroller.scrollLeft, 400);

    assert.equal(scroller.wheel(100), false, '到达最右端后的下一格才交还页面');
    assert.equal(scroller.scrollLeft, 400);
  } finally {
    delete globalThis.window;
  }
});

test('从右端往回滚时能完整回到起点，下一格才交给页面', async () => {
  const frames = [];
  globalThis.window = {
    requestAnimationFrame(fn) {
      frames.push(fn);
      return frames.length;
    },
    cancelAnimationFrame() {},
  };
  try {
    const { enableWheelScroll } = await import(moduleUrl);
    const scroller = createScroller({ scrollLeft: 140 });
    enableWheelScroll(scroller, 1);
    scroller.pointerdown();

    assert.equal(scroller.wheel(-100), true);
    assert.equal(scroller.wheel(-100), true);
    while (frames.length) frames.shift()();
    assert.equal(scroller.scrollLeft, 0);
    assert.equal(scroller.wheel(-100), false);
  } finally {
    delete globalThis.window;
  }
});

test('横向滚轮事件原样交给浏览器，不与竖向滚轮的缓动叠加', async () => {
  globalThis.window = { requestAnimationFrame: () => 1, cancelAnimationFrame() {} };
  try {
    const { enableWheelScroll } = await import(moduleUrl);
    const scroller = createScroller();
    enableWheelScroll(scroller, 1);
    assert.equal(scroller.wheel(10, 40), false);
    assert.equal(scroller.scrollLeft, 0);
  } finally {
    delete globalThis.window;
  }
});

test('scrollLeft 被浏览器量化到整数像素时仍会吸附到尽头并停止 rAF', async () => {
  const frames = [];
  globalThis.window = {
    requestAnimationFrame(fn) {
      frames.push(fn);
      return frames.length;
    },
    cancelAnimationFrame() {},
  };
  try {
    const { enableWheelScroll } = await import(moduleUrl);
    let position = 0;
    const scroller = createScroller();
    Object.defineProperty(scroller, 'scrollLeft', {
      get: () => position,
      // Chromium 会丢掉 scrollLeft 的小数部分；这里模拟同样的量化。
      set: (value) => { position = Math.trunc(value); },
    });
    enableWheelScroll(scroller, 1);
    assert.equal(scroller.wheel(350), true);
    assert.equal(scroller.wheel(100), true);

    let steps = 0;
    while (frames.length) {
      frames.shift()();
      if (++steps > 1000) assert.fail('rAF 在距离尽头 2px 处死循环');
    }
    assert.equal(scroller.scrollLeft, 400, '最后一次缓动必须吸附到 max，不能停在 2px 外');
  } finally {
    delete globalThis.window;
  }
});
