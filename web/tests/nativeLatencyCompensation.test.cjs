'use strict';
// 原生输出延迟补偿：宿主缓冲延迟回传 + 展示/歌词时钟扣除；以及换歌/恢复位置不被冲掉。
// Run with: node --test web/tests/nativeLatencyCompensation.test.cjs
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

const UI = path.join(__dirname, '..', 'src', 'ui');
const CORE = path.join(__dirname, '..', 'src', 'core');
const HOST = path.join(__dirname, '..', '..', 'src', 'Zilux2');

function loadAudioTap() {
  const file = path.join(CORE, 'audioTap.ts');
  const js = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    fileName: file,
  }).outputText;
  const exports = {};
  const module = { exports };
  // 模块顶层会 createTempo() 建一个节拍器状态，并挂两个真机排查钩子（window.__ziluxDeckTrim/__ziluxAudioTap）。
  const requireStub = (specifier) => {
    if (specifier === './tempo') return { createTempo: () => ({}), feedTempo: () => {}, tempoBeat: () => 0 };
    return {};
  };
  new Function('exports', 'require', 'module', 'window', js)(exports, requireStub, module, {});
  return module.exports;
}

test('原生输出延迟：宿主缓冲深度 + 传输余量，过期/未激活/异常值为 0', () => {
  const mod = loadAudioTap();
  assert.equal(mod.composeNativeOutputLagMs(false, 190, 1000, 1100), 0, '未激活不补偿');
  assert.equal(mod.composeNativeOutputLagMs(true, 0, 1000, 1100), 0, '尚未测到不补偿');
  assert.equal(mod.composeNativeOutputLagMs(true, Number.NaN, 1000, 1100), 0);
  assert.equal(mod.composeNativeOutputLagMs(true, 190, 1000, 5000), 0, '上报过期（旧宿主/链路异常）不补偿');
  assert.equal(mod.composeNativeOutputLagMs(true, 190, 1000, 1100), 202, '190ms 缓冲 + 12ms 传输余量');
  assert.equal(mod.composeNativeOutputLagMs(true, 190, 1000, 1100, 0), 190);
  assert.equal(mod.composeNativeOutputLagMs(true, 99999, 1000, 1100), 2000, '异常大值夹到上限');
  assert.equal(mod.composeNativeOutputLagMs(true, 190, 1000, 1000), 202, '刚上报（差 0ms）仍有效');
});

test('宿主上报值平滑：首帧吸附、小步渐进（抹平 +50ms 水位台阶）、跳变直接吸附', () => {
  const mod = loadAudioTap();
  assert.equal(mod.smoothNativeDelayMs(0, 190), 190);
  assert.ok(Math.abs(mod.smoothNativeDelayMs(190, 240) - (190 + 50 * 0.35)) < 1e-9);
  assert.equal(mod.smoothNativeDelayMs(190, 400), 400, '差 >150ms 视为路由/水位跳变，直接吸附');
  assert.equal(mod.smoothNativeDelayMs(190, -50), 0, '负值夹到 0，差超过吸附阈值直接落到 0');
  assert.equal(mod.smoothNativeDelayMs(100, -50), 100 + (0 - 100) * 0.35, '小幅回落夹到 0 后走平滑');
  assert.equal(mod.smoothNativeDelayMs(100, Number.NaN), 100 + (0 - 100) * 0.35);
});

test('audioTap：轮询宿主延迟、按 tap 门控记录、拆除时清零，并提供 flush', () => {
  const source = fs.readFileSync(path.join(CORE, 'audioTap.ts'), 'utf8');
  assert.match(source, /export function nativeOutputLatencyMs\(\)/, '要导出延迟读取');
  assert.match(source, /export function flushNativeOutput\(\)/, '要导出原生缓冲 flush');
  assert.match(source, /sendNativeMessage\(\{ action: 'latency', tap \}\)/, '页面按 tap 轮询宿主实测缓冲');
  assert.match(source, /payload\.action === 'latency'/, '要处理宿主回传的延迟消息');
  assert.match(source, /noteNativeHostDelay\(/, '按当前 tap 记录延迟');
  assert.match(source, /if \(!nativeActive \|\| !nativeNode \|\| nativeTapId <= 0 \|\| tap !== nativeTapId\) return;/, '只认当前路由的 tap');
  assert.match(source, /startNativeLatencyPolling\(tapId\);/, '建立原生路由后开始轮询');
  assert.match(source, /function teardownNativeRoute\([^)]*\): void \{\s*stopNativeLatencyPolling\(\);/, '拆除/降级时停止轮询并清零');
  assert.match(source, /nativeHostDelayMs = 0;\s*\n\s*nativeHostDelayAt = 0;/, '停止轮询时延迟归零');
  assert.match(source, /sendNativeMessage\(\{ action: 'flush' \}\);/, 'flush 走 nativeAudio 通道');
});

test('player：原生输出时展示/歌词时钟扣除宿主缓冲延迟，引擎时钟保持原始媒体时间', () => {
  const source = fs.readFileSync(path.join(UI, 'player.ts'), 'utf8');
  assert.match(source, /nativeOutputLatencyMs/, 'player 要引入原生输出延迟');
  assert.match(source, /flushNativeOutput/, 'player 要引入原生缓冲 flush');
  assert.match(source, /function audiblePositionMs\(raw: number\): number \{[\s\S]*?raw - lag \* rate/, '展示位置 = 原始位置 - 缓冲延迟（倍速按 rate 折算媒体时间）');
  // tick 里：引擎用原始 deckPos（enforceBarLoop/crossfadeTick），写 state.positionMs 用 audiblePositionMs
  assert.match(source, /const nextPos = keepPosition \? state\.positionMs : audiblePositionMs\(nextRawPos\);/, 'tick 写 state.positionMs 时扣延迟');
  assert.match(source, /enforceBarLoop\(deckPos\);/, '小节循环仍按原始进度判断');
  assert.match(source, /crossfadeTick\(deckPos, deckDur\);/, '过渡引擎仍按原始进度调度');
  // 展示/歌词时钟同源
  assert.match(source, /export function displayPositionMs\(\): number \{\s*return audiblePositionMs\(/, 'displayPositionMs 扣延迟');
  assert.match(source, /positionMs: livePreview \? displayPositionMs\(\) : state\.positionMs,/, '上报宿主的位置也用展示时钟');
  // 起播/恢复/跳转/过渡的下限，防止缓冲期间时钟倒退
  assert.match(source, /displayFloorMs = startPositionMs;/, 'load 设起播下限');
  assert.match(source, /displayFloorMs = target;/, 'seek 设跳转下限');
  assert.match(source, /displayFloorMs = Math\.max\(0, positionMs\(\), state\.positionMs\);/, '恢复播放设续播下限');
  assert.match(source, /displayFloorMs = Math\.max\(0, previewPositionMs\(\)\);/, '手动过渡切页设 B 的起播下限');
  assert.match(source, /displayFloorMs = loopRange\.startMs;/, '小节循环回绕设下限');
  assert.equal((source.match(/flushNativeOutput\(\)/g) || []).length >= 5, true, 'load/seek/stop/恢复/循环回绕都要 flush 原生缓冲');
});

test('player：媒体未就绪时不冲掉已设好的位置；未起播前 seek 会更新恢复位置', () => {
  const source = fs.readFileSync(path.join(UI, 'player.ts'), 'utf8');
  assert.match(source, /const keepPosition = !switchedPreview && audio\.readyState === 0;/, 'readyState 0 期间保持 state 里的目标位置');
  assert.match(source, /const nextPos = keepPosition \? state\.positionMs : audiblePositionMs\(nextRawPos\);/, '未就绪时不用 currentTime=0 覆盖');
  assert.match(source, /const nextDur = keepPosition \? state\.durationMs : nextRawDur;/, '未就绪时不用占位时长覆盖');
  assert.match(source, /if \(!audio\.src\) pendingResumeMs = target;/, '未挂源时 seek 同步首次起播位置');
});

test('歌词页：换歌瞬间同步换文档或撤下旧歌词，不让上一首被新歌时钟高亮', () => {
  const source = fs.readFileSync(path.join(UI, 'lyrics.ts'), 'utf8');
  assert.match(source, /export function peekCachedLyricDoc\(track: OnlineTrack \| null\): LyricDoc \| null/, '提供同步取现成文档');
  assert.match(source, /const cached = peekCachedLyricDoc\(track\);\s*\n\s*if \(cached\) \{/, 'reload 同步采用预取/缓存文档');
  assert.match(source, /this\.docLoading = true;[\s\S]{0,200}this\.doc = \{ lines: \[\], kind: 'none', trackKey: key \};/, '没有现成文档时先撤下旧歌歌词');
  assert.match(source, /this\.layoutDoc\.trackKey !== this\.lastTrackKey\) return;/, 'syncProgress 不拿旧文档配新歌位置');
  assert.match(source, /this\.emptyEl\.style\.display = this\.layoutDoc\.lines\.length === 0 && !this\.docLoading \? '' : 'none';/, '加载中不显示「没有歌词」');
});

test('宿主：测量并回传原生缓冲延迟，支持 flush；环恰好吃满一块不算欠载', () => {
  const renderer = fs.readFileSync(path.join(HOST, 'Audio', 'LocalMonitorRenderer.cs'), 'utf8');
  assert.match(renderer, /private volatile int _lastPadding;/, '记录端点缓冲存量');
  assert.match(renderer, /_lastPadding = padding > int\.MaxValue \? int\.MaxValue : \(int\)padding;/, 'Pump 每轮记录 GetCurrentPadding');
  assert.match(renderer, /public double BufferedMilliseconds/, '暴露缓冲延迟');
  assert.match(renderer, /public void FlushPlayout\(\)/, '提供清环');
  assert.match(renderer, /_playout\?\.Reset\(\);/, 'Flush 同时恢复目标水位');

  const native = fs.readFileSync(path.join(HOST, 'Audio', 'NativeAudioOutput.cs'), 'utf8');
  assert.match(native, /public double BufferedMilliseconds/, 'NativeAudioOutput 透传缓冲延迟');
  assert.match(native, /public void Flush\(\)/, 'NativeAudioOutput 提供 Flush');

  const webview = fs.readFileSync(path.join(HOST, 'WebViewHost.cs'), 'utf8');
  assert.match(webview, /case "latency":/, '宿主处理页面延迟查询');
  assert.match(webview, /\\"action\\":\\"latency\\",\\"ok\\":true,\\"tap\\":/, '回传 action=latency');
  assert.match(webview, /_nativeAudio\.BufferedMilliseconds/, '回传实测缓冲延迟');
  assert.match(webview, /case "flush":\s*\n\s*\/\/[^\n]*\n\s*_nativeAudio\.Flush\(\);/, '宿主处理 flush');

  const playout = fs.readFileSync(path.join(HOST, 'Audio', 'NativePlayout.cs'), 'utf8');
  assert.match(playout, /bool drain = take < frames;/, '只有真的缺帧才算欠载/重预充');
  assert.doesNotMatch(playout, /bool drain = remaining == 0;/, '恰好读满一块不应被当作 drain');
});
