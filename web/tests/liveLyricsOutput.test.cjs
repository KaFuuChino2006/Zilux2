// Run with: node --test web/tests/liveLyricsOutput.test.cjs
// OBS 直播歌词现在直接接管真实歌词舞台；这里锁住单渲染器、完整帧和只读回环的契约。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const project = path.resolve(root, '..');
const read = (relative) => fs.readFileSync(path.join(project, relative), 'utf8');

test('OBS output reuses the main app entry and never ships a second lyric skin', () => {
  const main = read('web/src/main.ts');
  assert.ok(main.includes('installLiveLyricsPublisher()'));
  assert.ok(!main.includes('installLiveLyricsStudio'));
  const vite = read('web/vite.config.ts');
  assert.ok(!vite.includes('live-lyrics.html'));
  // 多入口只服务于歌词效果插件分包与独立壁纸场景；OBS 直播仍只复用主入口，不另建直播皮肤。
  assert.ok(!vite.includes('live-lyrics') && !vite.includes('liveLyrics'));
  for (const retired of [
    'web/live-lyrics.html', 'web/src/liveLyrics.ts', 'web/src/ui/liveLyricsStudio.ts',
    'web/src/styles/live-lyrics.css', 'web/src/styles/live-lyrics-studio.css',
  ]) assert.equal(fs.existsSync(path.join(project, retired)), false, `${retired} should stay retired`);
  const server = read('src/Zilux2/LiveLyricsServer.cs');
  assert.ok(server.includes('Path.Combine(_root, "index.html")'));
  assert.ok(!server.includes("live-lyrics.html"), 'loopback source must serve the real app entry');
});

test('publisher sends the complete real lyric document, timing, audio and appearance snapshot', () => {
  const source = read('web/src/core/liveLyricsOutput.ts');
  for (const token of [
    "type: 'liveLyricsState'", 'version: 2', 'const sentAtMs = Date.now()', 'sentAt: sentAtMs', 'positionMs: latest.positionMs',
    'durationMs: latest.durationMs', 'rate: latest.rate', 'queue: latest.queue', 'queueIndex: latest.index',
    'spectrum: spectrum?.bands ?? []', 'level: spectrum?.level ?? 0', 'track, doc, styles: styleSnapshot()',
    'streamInfo: latest.streamInfo ?? null', "streamQuality: latest.streamQuality ?? ''",
    'styles: styleSnapshot()', 'output: { width: config.width, height: config.height',
    'void loadLyricDoc(track!)', 'onSettingsChange(() => schedule(30))',
    'onLyricMatch(() => schedule(20))', 'window.setInterval(', '}, 250)',
    'freshLiveTrack(latest.track)', 'const info = onlineInfo()', 'http://127.0.0.1:${info.port}/api/cover?${query.toString()}',
  ]) assert.ok(source.includes(token), `publisher contract missing: ${token}`);
  assert.ok(!source.includes('lines:'), 'publisher must not strip or rebuild lyric lines');
  for (const key of [
    'zilux2.lumiere', 'zilux2.lyricStyle', 'zilux2.lyricsBg', 'zilux2.candy', 'zilux2.pixel',
    'zilux2.flowSettings', 'zilux2.overlapSettings', 'zilux2.accentColor', 'zilux2.lyricFont',
    'zilux2.lyricFont.mode.', 'zilux2.lyricText.',
  ]) assert.ok(source.includes(`'${key}'`), `appearance key omitted: ${key}`);
  assert.match(source, /value === null[\s\S]*must delete|主窗口已恢复默认/);
});

test('real lyric stage applies live frames, removes reset style keys and clears stale documents', () => {
  const source = read('web/src/ui/backgroundLyrics.ts');
  for (const token of [
    'isLiveLyricsOutputScene()', "document.documentElement.classList.add('is-live-output')",
    'new URL(\'state\', window.location.href)', "cache: 'no-store'", 'initialLiveFrame?.styles',
    'window.localStorage.removeItem(key)', 'initialLiveFrame?.track && initialLiveFrame.doc',
    'if (!frame || frame.version !== 2',
    'if (value === null)', 'window.localStorage.removeItem(key)',
    'reloadSharedLyricSettings()', 'view.refreshSharedStyle()',
    'reloadLyricFont(true)', 'isStyleKey(event.key)',
    'streamInfo: media?.streamInfo ?? null', 'streamInfo: media.streamInfo ?? null',
    'view.applyExternalDoc(null)', "view.root.classList.add('is-live-empty')",
    'view.applyExternalSpectrum(media.spectrum)', 'track: frame.track ?? undefined',
    'const synchronizeExternalClock = (payload:',
    'if (liveClockJumped(next, previous, pushedPositionMs)) pushedPositionMs = next',
    'liveMediaAtArrival(media, frame.sentAt, Date.now())',
    'synchronizeExternalClock(liveMediaAtArrival(media, frame.sentAt, Date.now()))',
    'if (document.hidden && !liveOutput) return',
    'applyLiveLook(frame.output)', "new EventSource(liveEventsUrl)", 'applyFrameText(event.data)', '}, 160)',
  ]) assert.ok(source.includes(token), `live stage contract missing: ${token}`);
  const stage = read('web/src/ui/lyricStage.ts');
  assert.ok(stage.includes('reloadLumiereMode'));
});

test('live output keeps a smooth host clock, survives occlusion and retries slow GPU stages', () => {
  const background = read('web/src/ui/backgroundLyrics.ts');
  const watch = read('web/src/ui/lyricStageWatch.ts');
  const lyrics = read('web/src/ui/lyrics.ts');
  assert.ok(background.indexOf('const clock =') < background.indexOf('const pushClock ='));
  assert.ok(background.includes('liveClockAtArrival(initialMedia, initialLiveFrame?.sentAt, Date.now())'));
  assert.ok(background.includes('let clockAnchored = !liveOutput || Boolean(initialMedia)'));
  assert.ok(background.indexOf('if (!clockAnchored) return;') < background.indexOf('applyExternalPlayback({', background.indexOf('const pushClock =')));
  assert.ok(watch.includes("is-live-output") && watch.includes('paintMs: 20000') && watch.includes('retries: 3'));
  assert.ok(lyrics.includes('newLyricStageWatch(mode)'));
  // 纯字效果的文字设置作用域由 text 效果自己的插件入口登记（onTextSettings 钩子），内核不再写死这个调用。
  const textEntry = read('web/src/pluginEntries/text.ts');
  assert.ok(textEntry.includes("applyTextSettings(settings ?? lyricTextSettingsFor('text'))"), 'live text settings must use the pure-text scope, not defaults');
  assert.ok(!lyrics.includes("lyricTextSettingsFor('text')"), '内核不再按效果名写死文字设置调用');
  for (const file of ['web/src/ui/flow.ts', 'web/src/ui/pixel.ts', 'web/src/ui/candy.ts']) {
    const source = read(file);
    assert.ok(source.includes("is-live-output"), `${file} must detect live output`);
    assert.ok(source.includes('setInterval('), `${file} needs a visible pump when rAF is throttled`);
    assert.ok(source.includes('clearInterval('), `${file} must stop its live pump on deactivate`);
    assert.match(source, /lastFrameAt|lastRafAt/, `${file} must let the normal rAF own timing while visible`);
  }
  const flow = read('web/src/ui/flow.ts');
  assert.ok(flow.includes('const frame=(fromLivePump=false)=>'), 'flow must distinguish rAF frames from pump frames');
  assert.ok(flow.includes('if(!fromLivePump)lastFrameAt=now;'), 'pump frames must not disable the fallback clock');
  assert.ok(flow.includes('frame(true)'), 'the live pump must drive the shared flow frame');
});

test('OBS settings category reuses native controls and keeps preferences separate from playback', () => {
  const ui = read('web/src/ui/liveLyricsOutputSettings.ts');
  for (const token of [
    "message.type !== 'liveLyricsInfo'", "type: 'liveLyricsInfo'", 'setLyricsLumiereMode',
    'setLyricStyle', 'lyricsLumiereMode()', "patchSettings({ liveLyrics: { enabled } })",
    "patchSettings({ liveLyrics: { background: 'solid' } })", 'navigator.clipboard.writeText',
    '自动跟随来源宽高', 'pill-switch set-switch', 'pill-switch-thumb',
  ]) assert.ok(ui.includes(token), `OBS settings contract missing: ${token}`);
  for (const retired of ['画面尺寸', '应用尺寸', '画布预设尺寸', 'obs-live-size-grid', 'obs-live-canvas-controls', 'obs-live-custom-size', 'PRESETS']) {
    assert.ok(!ui.includes(retired), `retired output size control remains in settings UI: ${retired}`);
  }
  const css = read('web/src/styles/live-output-settings.css');
  for (const retired of ['.obs-live-size-chip', '.obs-live-size-grid', '.obs-live-canvas-controls', '.obs-live-custom-size', '.obs-live-num', '.obs-live-apply']) {
    assert.ok(!css.includes(retired), `retired output size style remains: ${retired}`);
  }
  assert.ok(css.includes('.obs-live-effect.is-on'), 'effect button styles must survive size-control cleanup');
  assert.ok(ui.includes("if (url && !sourceError)"), 'an error must not also show the ready/healthy note');
  const app = read('web/src/ui/app.ts');
  assert.ok(app.includes("{ key: 'liveOutput', label: 'OBS录制/直播设置'"));
  assert.ok(!app.includes('.playerbar > .live-lyrics-search-entry'));
});

test('loopback output is read-only, token scoped and confined to packaged assets', () => {
  const server = read('src/Zilux2/LiveLyricsServer.cs');
  for (const token of [
    'new TcpListener(IPAddress.Loopback, FixedPort)', 'internal const int FixedPort = 48620',
    'RandomNumberGenerator.GetBytes(24)', 'CryptographicOperations.FixedTimeEquals',
    'method != "GET" && method != "HEAD"', '405', 'no-store', 'relative.StartsWith("assets/"',
    'relative.StartsWith("fonts/"',
    'full.StartsWith(_root + Path.DirectorySeparatorChar', '16 * 1024 * 1024',
  ]) assert.ok(server.includes(token), `loopback contract missing: ${token}`);
  const host = read('src/Zilux2/MainWindow.xaml.cs');
  assert.ok(host.includes('SendLiveLyricsInfo'));
  assert.ok(server.includes('ServeEventsAsync') && server.includes('text/event-stream'));
});

test('browser source serves packaged lyric fonts and keeps cover pixels CORS-readable', () => {
  const server = read('src/Zilux2/LiveLyricsServer.cs');
  assert.ok(server.includes('relative.StartsWith("fonts/"'), 'built-in lyric fonts must be served under /live/<token>/fonts/');
  const online = read('src/Zilux2/Online/LocalMusicServer.cs');
  assert.ok(online.includes('$"http://127.0.0.1:{LiveLyricsServer.FixedPort}"'));
  assert.ok(online.includes('$"http://localhost:{LiveLyricsServer.FixedPort}"'));
});

test('live output has one browser-source transport and no retired floating-window mode', () => {
  const settings = read('web/src/core/settings.ts');
  const ui = read('web/src/ui/liveLyricsOutputSettings.ts');
  const background = read('web/src/ui/backgroundLyrics.ts');
  const model = read('src/Zilux2/Settings/SettingsModel.cs');
  const host = read('src/Zilux2/MainWindow.xaml.cs');
  for (const retired of ['透明悬浮窗口', '独立窗口捕获', 'liveWindow', 'obs-live-mode-wrap']) {
    assert.ok(!ui.includes(retired), `retired output option remains in settings UI: ${retired}`);
    assert.ok(!background.includes(retired), `retired floating-window runtime remains: ${retired}`);
  }
  assert.ok(!settings.includes("mode: 'window'") && !settings.includes("mode: 'browser'"));
  const liveModel = model.slice(model.indexOf('class LiveLyricsSettings'), model.indexOf('class OsdSettings'));
  assert.ok(liveModel.length > 0, 'LiveLyricsSettings declaration must exist');
  assert.ok(!/ModeWindow|ModeBrowser|public string Mode|public LiveLyricsMode/.test(liveModel));
  assert.ok(!host.includes('LiveLyricsWindow') && !host.includes('CloseLiveLyricsWindow'));
  assert.equal(fs.existsSync(path.join(project, 'src/Zilux2/LiveLyricsWindow.xaml')), false);
  assert.equal(fs.existsSync(path.join(project, 'src/Zilux2/LiveLyricsWindow.xaml.cs')), false);
  assert.ok(ui.includes('onmessage') === false, 'settings section should not implement a second transport');
  assert.ok(background.includes('new EventSource(liveEventsUrl)'), 'browser source receives pushed frames over SSE');
  const server = read('src/Zilux2/LiveLyricsServer.cs');
  assert.ok(server.includes('await ServeEventsAsync(stream, _cts.Token)'), 'long-lived SSE must not inherit the per-request timeout');
  assert.ok(!server.includes('await ServeEventsAsync(stream, timeout.Token)'), 'SSE must outlive the 8 second request timeout');
});

test('loopback browser source may read cover pixels from the native online proxy', () => {
  const online = read('src/Zilux2/Online/LocalMusicServer.cs');
  assert.ok(online.includes('$"http://127.0.0.1:{LiveLyricsServer.FixedPort}"'));
  assert.ok(online.includes('$"http://localhost:{LiveLyricsServer.FixedPort}"'));
  assert.ok(online.includes('response.Headers["Access-Control-Expose-Headers"]'));
});
