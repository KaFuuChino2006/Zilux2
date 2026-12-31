// Run with: node --test web/tests/remoteControl.test.cjs
// 手机遥控：真实歌词效果舞台（/r/live/）与搜索 / 歌单 / 收藏等遥控能力的契约。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const project = path.resolve(root, '..');
const read = (relative) => fs.readFileSync(path.join(project, relative), 'utf8');

test('remote page embeds the real lyric effect stage and switches effects from the phone', () => {
  const page = read('web/remote/index.html');
  for (const token of [
    "var STAGE_URL = BASE + '/live/'",
    'id="panel-stage"',
    'id="stageFrame"',
    "allow=\"autoplay; fullscreen\"",
    "id=\"stageFull\"",
    "id=\"stageExit\"",
    'stage-fullscreen',
    "get('/effects')",
    "post('/effect?mode='",
    "id=\"effectChips\"",
    'ensureStage()',
  ]) assert.ok(page.includes(token), `remote stage contract missing: ${token}`);
  assert.ok(page.includes("$('tab-stage')") || page.includes("TABS = ['lyrics', 'stage', 'library', 'search', 'queue']"));
  // 旧的壁纸面板在宿主侧没有接口（/api/wallpaper 404）：新页不再保留死标签。
  assert.ok(!page.includes('panel-wall'));
  assert.ok(!page.includes('/wallpaper'));
});

test('remote page exposes search, playlists, hot playlists, recent and likes', () => {
  const page = read('web/remote/index.html');
  for (const token of [
    "get('/library/overview')",
    "get('/playlists/hot?source='",
    "get('/library/recent?limit=60')",
    "'/library/playlist?source='",
    "get('/library/liked?source='",
    "'/library/like?source='",
    "'/library/unlike?source='",
    "postJson('/playtrack'",
    "id=\"panel-library\"",
    "id=\"libTab-mine\"",
    "id=\"libTab-hot\"",
    "id=\"libTab-recent\"",
    "id=\"plPlayAll\"",
    "id=\"plMore\"",
    "id=\"searchSources\"",
    "id=\"searchHistory\"",
    "id=\"likeChip\"",
    'syncLikedFor(',
  ]) {
    assert.ok(page.includes(token), `remote library/search contract missing: ${token}`);
  }
  assert.ok(page.includes('function fmtCount('), 'hot playlists need listen-count formatting');
});

test('remote service serves the stage (index/state/events/plugins/assets) behind the LAN guard', () => {
  const service = read('src/Zilux2/Remote/RemoteService.cs');
  for (const token of [
    'IsPrivateOrLoopback(request.RemoteAddress)',
    'first != "api" && first != "proxy" && first != "live"',
    'route == "/live"',
    'route.StartsWith("/live/", StringComparison.Ordinal)',
    'StageIndex()',
    'StageState()',
    'StageEvents(request)',
    'StagePlugins()',
    'StageAssetAsync(live)',
    'RemoteResponse.Stream("text/event-stream; charset=utf-8", ServeStageEventsAsync)',
    'decoded.StartsWith("assets/", StringComparison.Ordinal)',
    'decoded.StartsWith("fonts/", StringComparison.Ordinal)',
    'decoded.StartsWith("signal-v5/", StringComparison.Ordinal)',
    'full.StartsWith(root + Path.DirectorySeparatorChar',
    'CaptureLiveState(root)',
    'case "liveLyricsState":',
    'RewriteCovers(raw)',
    'ResolveWebRoot(webRoot)',
    'LiveStateMaxChars',
  ]) assert.ok(service.includes(token), `remote stage host contract missing: ${token}`);
});

test('remote service exposes playtrack, library, hot playlist and like APIs', () => {
  const service = read('src/Zilux2/Remote/RemoteService.cs');
  for (const token of [
    '"/api/playtrack" => await PlayTrackAsync(request)',
    '"/api/effects" => await EffectsAsync()',
    '"/api/effect" => await EffectAsync(request)',
    '"/api/sources" => await ProxyOnlineGetAsync("/api/sources")',
    '"/api/library/overview" => await ProxyOnlineGetAsync("/api/library/overview")',
    '"/api/library/playlist" => await LibraryPlaylistAsync(request)',
    '"/api/library/recent" => await RecentAsync(request)',
    '"/api/library/like" => await LibraryLikeAsync(request, true)',
    '"/api/library/unlike" => await LibraryLikeAsync(request, false)',
    '"/api/library/liked" => await LibraryLikedAsync(request)',
    '"/api/playlists/hot" => await HotPlaylistsAsync(request)',
    'RestoreTrackCover(',
    'NormalizeTrack(',
    'HttpLong',
    'RestoreTrackCover(Str(item, "cover"))',
  ]) assert.ok(service.includes(token), `remote API contract missing: ${token}`);
});

test('remote http supports SSE streaming without the 20s request timeout and 302 for /live', () => {
  const http = read('src/Zilux2/Remote/RemoteHttp.cs');
  assert.ok(http.includes('internal Func<Stream, CancellationToken, Task>? StreamWriter'));
  assert.ok(http.includes('if (response.StreamWriter is not null)'));
  assert.ok(http.includes('await response.StreamWriter(stream, cancellationToken)'));
  assert.ok(http.includes('MaxConcurrentConnections = 32'));
  assert.ok(http.includes('Location: '));
  assert.ok(http.includes('302 => "Found"'));
  assert.ok(http.includes('MaxBodyBytes = 256 * 1024'));
});

test('stage pages (OBS + phone) load lyric effect plugin entries from the host snapshot', () => {
  const catalog = read('src/Zilux2/PluginCatalogService.cs');
  assert.ok(catalog.includes('private void AttachRuntimeEntrySource('));
  assert.ok(catalog.includes('AttachRuntimeEntrySource(dependency, plugin);'));
  assert.ok(catalog.includes('AttachRuntimeEntrySource(record, plugin);'));
  const live = read('src/Zilux2/LiveLyricsServer.cs');
  assert.ok(live.includes('Func<string>? pluginSnapshot = null'));
  assert.ok(live.includes('rest[(slash + 1)..] == "plugins"'));
  const runtime = read('web/src/ui/lyricEffectRuntime.ts');
  assert.ok(runtime.includes('initializeLiveLyricEffectPlugins'));
  assert.ok(runtime.includes("new URL('plugins', document.baseURI)"));
  const pluginRuntime = read('web/src/core/pluginRuntime.ts');
  assert.ok(pluginRuntime.includes('ingestPluginRuntimeMessage'));
  const background = read('web/src/ui/backgroundLyrics.ts');
  assert.ok(background.includes("pathname.startsWith('/r/live/')"));
  assert.ok(background.includes("else if (liveBrowser) initializeLiveLyricEffectPlugins();"));
  const publisher = read('web/src/core/liveLyricsOutput.ts');
  assert.ok(publisher.includes("message.event !== 'remoteLive'"));
  assert.ok(publisher.includes('function publishingEnabled()'));
  const host = read('src/Zilux2/Remote/RemoteService.cs');
  assert.ok(host.includes('remoteLive'));
  assert.ok(host.includes('private volatile bool _remoteLivePosted'));
  assert.ok(host.includes('NotifyPageReady()'));
  assert.ok(read('src/Zilux2/WebViewHost.cs').includes('RemoteService.Instance?.NotifyPageReady()'));
  assert.ok(read('src/Zilux2/MainWindow.xaml.cs').includes('LyricEffectPluginsSnapshotJson'));
  assert.ok(read('src/Zilux2/MainWindow.xaml.cs').includes('new LiveLyricsServer(_host.SharedFolderPath ?? AppContext.BaseDirectory, LyricEffectPluginsSnapshotJson)'));
  assert.ok(read('src/Zilux2/App.xaml.cs').includes('window.LyricEffectPluginsSnapshotJson()'));
});

test('phone playtrack command and effect switching are handled by the main page', () => {
  const app = read('web/src/ui/app.ts');
  for (const token of [
    "action === 'playTrack'",
    "action === 'lyricEffect'",
    'normalizeHostTrack(',
    '__ziluxRemote',
    'currentEffect: () => lyricsLumiereMode()',
    'effects: () => availableLumiereModes()',
  ]) assert.ok(app.includes(token), `main page remote command missing: ${token}`);
  const agent = read('src/Zilux2/Remote/RemoteAgent.cs');
  for (const token of [
    'internal const int Version = 2',
    'A.effects = function ()',
    'window.__ziluxRemote',
    'window.__ziluxPlayer',
    'window.__ziluxPlayAt',
    'liked: !!(player && player.liked)',
    'effect: A.effect()',
  ]) assert.ok(agent.includes(token), `remote agent contract missing: ${token}`);
});
