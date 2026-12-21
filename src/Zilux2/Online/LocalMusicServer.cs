using System.Buffers;
using System.Collections.Concurrent;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Net.Sockets;
using System.Net.WebSockets;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using Zilux2.Analysis;
using Zilux2.Local;
using Zilux2.Lyrics;
using Zilux2.Online.Account;
using Zilux2.Online.Discover;
using Zilux2.Online.Library;
using Zilux2.Online.Soda;
using Zilux2.Storage;
using Zilux2.Stems;
using Zilux2.Settings;

namespace Zilux2.Online;

// Loopback-only HTTP surface from docs/zilux2-online-music.md §5. Bound to 127.0.0.1 on a
// dynamic port; the page receives port+token through the "online" host message.
internal sealed partial class LocalMusicServer : IDisposable
{
    private static readonly TimeSpan SearchTimeout = TimeSpan.FromSeconds(10);
    private static readonly TimeSpan LyricTimeout = TimeSpan.FromSeconds(10);

    /// <summary>
    /// AMLL TTML DB 只是逐字兜底（GitHub 裸文件，偶发很慢）。它必须有自己的小预算：
    /// 原来和平台请求共用一个 10 s CTS，AMLL 挂住会把**已经拿到的平台 LRC 一起丢掉**，
    /// 结果是「平台明明有词，这首歌却永远没歌词」。超预算就当没兜底，返回平台那份。
    /// </summary>
    private static readonly TimeSpan AmllTimeout = TimeSpan.FromSeconds(3);
    private static readonly TimeSpan ResolveTimeout = TimeSpan.FromSeconds(8);
    private static readonly TimeSpan StreamConnectTimeout = TimeSpan.FromSeconds(15);
    // 汽水音乐第一次播放要「整曲下载 + CENC 解密 + 落盘」，给足时间（之后都是本地 Range）。
    private static readonly TimeSpan SodaBuildTimeout = TimeSpan.FromMinutes(3);

    /// <summary>
    /// 单次读取的停滞上限。上游把连接挂着不给字节时，<c>ReadAsync</c> 会永远不返回，
    /// 这一条 HTTP 处理线程就永久占着（连 `_shutdown` 都没法把它叫醒），表现为
    /// 「这首歌卡住之后整个流的队列都僵了」。20 s 是「比最慢的正常分片还宽松、
    /// 又能在一首歌的长度内自愈」的折中；写完就 Dispose 上游，底层的读也随之作废。
    /// </summary>
    private static readonly TimeSpan StreamStallTimeout = TimeSpan.FromSeconds(20);
    private static readonly TimeSpan CoverTimeout = TimeSpan.FromSeconds(10);
    private static readonly TimeSpan AccountQrTimeout = TimeSpan.FromSeconds(15);
    // 登录状态检测（第四十六轮）：一次 verify 最多问两个平台各一个接口，留足上游抖动余量。
    private static readonly TimeSpan AccountVerifyTimeout = TimeSpan.FromSeconds(20);
    private static readonly TimeSpan CoverCacheLifetime = TimeSpan.FromHours(1);
    /// <summary>磁盘二级缓存的保鲜期：超过就回源刷新（上游换图能跟上）。</summary>
    private static readonly TimeSpan CoverDiskLifetime = TimeSpan.FromDays(7);
    private const int CoverCacheLimit = 200;

    // 封面按字节预算淘汰，不是只按条数：单张原图实测 5.2 MB、2.8 MB，
    // 200 条 × 5 MB = 1 GB 常驻内存（老实现只有条数上限，长会话必涨）。
    private const long CoverCacheBudgetBytes = 64L * 1024 * 1024;

    // 超过这个尺寸的封面不进缓存（照样发给页面，只是不留在内存里）。
    private const long CoverCacheMaxEntryBytes = 8L * 1024 * 1024;
    private const int StreamBufferSize = 32 * 1024;
    private const int MaxAccountImportBodyBytes = 16 * 1024;

    /// <summary>
    /// 动态壁纸 v2 的门面（<c>/api/wallpaper/v2/*</c> 端点用）。由 MainWindow 在壁纸宿主建好后
    /// 赋值；为空时所有壁纸端点返回 503，宿主退到托盘等场景也能安全响应。
    /// </summary>
    internal Zilux2.Wallpaper.WallpaperHost? Wallpaper { get; set; }

    /// <summary>设置服务（壁纸 v2 的 /options 读写走这里；为空时 /options 返回 503）。</summary>
    internal SettingsService? Settings { get; set; }

    private readonly IReadOnlyDictionary<string, IOnlineMusicProvider> _providers;
    private readonly IReadOnlyList<string> _sources;
    private readonly AccountService? _accounts;
    private readonly LibraryService? _library;
    private readonly DiscoverService _discover;
    private readonly DownloadService? _download;
    private readonly TrackAnalysisService? _analysis;
    private readonly StemSeparationService? _stems;
    private readonly LyricAlignService? _lyricAlign;
    private readonly byte[] _tokenBytes;
    private readonly string _token;
    private readonly CancellationTokenSource _shutdown = new();
    private readonly ConcurrentDictionary<string, CoverCacheEntry> _coverCache = new(StringComparer.Ordinal);
    private readonly RecentPlayStore _recent = new();
    private HttpListener? _listener;
    private Task? _acceptLoop;
    private int _disposed;

    public LocalMusicServer(
        IReadOnlyDictionary<string, IOnlineMusicProvider> providers,
        IReadOnlyList<string> sources,
        string token,
        AccountService? accounts = null,
        LibraryService? library = null,
        DownloadService? download = null,
        TrackAnalysisService? analysis = null,
        StemSeparationService? stems = null,
        LyricAlignService? lyricAlign = null)
    {
        _providers = providers;
        _sources = sources;
        _token = token;
        _tokenBytes = Encoding.ASCII.GetBytes(token);
        _accounts = accounts;
        _library = library;
        _download = download;
        _analysis = analysis;
        _stems = stems;
        _lyricAlign = lyricAlign;
        // 发现页服务只读上游；封面回环地址在请求时生成（Start() 之后 Port 才有值）。
        _discover = new DiscoverService(accounts, BuildCoverUrl);
    }

    public int Port { get; private set; }

    /// <summary>本地曲目相对路径 → 绝对路径（由 OnlineMusicService 接到 LocalMusicService.ResolveTrackPath）。</summary>
    internal Func<string?, string?>? LocalPathResolver { get; set; }

    /// <summary>本地文件被宿主改写后的刷新回调（/api/local/tag 写成功时触发）。</summary>
    internal Action<string>? LocalFileChanged { get; set; }

    /// <summary>
    /// 打开 WebView2 DevTools（/api/host/devtools）。由 WebViewHost 接到 CoreWebView2.OpenDevToolsWindow；
    /// 不存在时该接口返回 501，页面据此隐藏/禁用入口。
    /// </summary>
    internal Action? OpenDevTools { get; set; }

    /// <summary>
    /// 页面音频 Worker 通过 <c>/api/native-audio</c> WebSocket 送来的 PCM 块（tapId、float 帧、帧数）。
    /// 由 WebViewHost 接到 NativeAudioOutput.Push；回调来自 WebSocket 接收循环线程。
    /// </summary>
    internal Action<int, float[], int>? NativeAudioPush { get; set; }

    /// <summary>桌面层是否可用（本机 26H2 为 false）。</summary>
    internal Func<bool>? DesktopSupported { get; set; }

    public int Start()
    {
        for (var attempt = 0; attempt < 5; attempt++)
        {
            var port = FindFreeLoopbackPort();
            var listener = new HttpListener();
            listener.Prefixes.Add($"http://127.0.0.1:{port}/");
            try
            {
                listener.Start();
            }
            catch (HttpListenerException exception)
            {
                listener.Close();
                OnlineHttp.Warn($"bind 127.0.0.1:{port} failed (attempt {attempt + 1}): {exception.Message}");
                continue;
            }

            Port = port;
            _listener = listener;
            _acceptLoop = Task.Run(() => AcceptLoopAsync(listener));
            OnlineHttp.Info($"listening on 127.0.0.1:{port} sources={string.Join(",", _sources)}");
            // 只记指纹：token 是 /api/ 的全部权限，写进明文日志等于把它交给了任何能读日志的进程。
            // 排查时需要的是「这一次和页面上那一串是不是同一个」，前 8 位足够。
            OnlineHttp.Info($"online token fp={_token[..Math.Min(8, _token.Length)]}… len={_token.Length}");
            return port;
        }

        throw new InvalidOperationException("could not bind a loopback port for the online music service");
    }

    public void Dispose()
    {
        if (Interlocked.Exchange(ref _disposed, 1) == 1)
        {
            return;
        }

        try
        {
            _shutdown.Cancel();
        }
        catch (ObjectDisposedException)
        {
            // Already torn down.
        }

        try
        {
            _listener?.Stop();
            _listener?.Close();
        }
        catch (Exception exception)
        {
            OnlineHttp.Warn($"listener close failed: {exception.Message}");
        }

        try
        {
            _acceptLoop?.Wait(TimeSpan.FromSeconds(2));
        }
        catch (AggregateException)
        {
            // The loop is allowed to die with the listener; nothing left to wait for.
        }

        _coverCache.Clear();
        OnlineHttp.Info("server stopped");
    }

    private static int FindFreeLoopbackPort()
    {
        using var probe = new TcpListener(IPAddress.Loopback, 0);
        probe.Start();
        var port = ((IPEndPoint)probe.LocalEndpoint).Port;
        probe.Stop();
        return port;
    }

    private async Task AcceptLoopAsync(HttpListener listener)
    {
        while (!_shutdown.IsCancellationRequested)
        {
            HttpListenerContext context;
            try
            {
                context = await listener.GetContextAsync().ConfigureAwait(false);
            }
            catch (HttpListenerException)
            {
                break;
            }
            catch (ObjectDisposedException)
            {
                break;
            }
            catch (InvalidOperationException)
            {
                break;
            }

            // Never await request handling here: a long audio stream must not block the accept loop.
            _ = Task.Run(() => HandleAsync(context), CancellationToken.None);
        }
    }

    private async Task HandleAsync(HttpListenerContext context)
    {
        var request = context.Request;
        var method = request.HttpMethod;
        var path = request.Url?.AbsolutePath ?? "/";
        var stopwatch = Stopwatch.StartNew();
        var status = 0;
        try
        {
            ApplyCors(context);

            if (string.Equals(method, "OPTIONS", StringComparison.OrdinalIgnoreCase))
            {
                status = 204;
                context.Response.StatusCode = 204;
                return;
            }

            var isGet = string.Equals(method, "GET", StringComparison.OrdinalIgnoreCase);
            var isPost = string.Equals(method, "POST", StringComparison.OrdinalIgnoreCase);
            var isPut = string.Equals(method, "PUT", StringComparison.OrdinalIgnoreCase);
            var isDelete = string.Equals(method, "DELETE", StringComparison.OrdinalIgnoreCase);
            // 壁纸 v2 是 REST 风格（编辑素材用 PUT、删素材用 DELETE）；其余端点维持 GET/POST。
            var isWallpaperPath = path.StartsWith("/api/wallpaper/v2/", StringComparison.OrdinalIgnoreCase);
            if (!isGet && !isPost && !(isWallpaperPath && (isPut || isDelete)))
            {
                // 壁纸 v2 走 REST（PUT/DELETE），这里的分支只会在方法确实不支持时命中，
                // 提示语要按路径区分，否则排查时会误以为 PUT 没被支持。
                status = WriteError(context, 405, "bad-request",
                    isWallpaperPath ? "壁纸接口只支持 GET/POST/PUT/DELETE" : "只支持 GET/POST 请求");
                return;
            }

            if (!Authorize(context, path))
            {
                status = 401;
                return;
            }

            // 动态壁纸 v2 走前缀匹配（路径里有 {id}），逐条列进 switch 会把表撑爆。
            if (isWallpaperPath)
            {
                status = await HandleWallpaperV2Async(context, path, method).ConfigureAwait(false);
                return;
            }

            // 原生音频输出：页面音频 Worker 把 PCM 直接经本机 WebSocket 送来，不再绕主线程。
            if (path == "/api/native-audio" && isGet)
            {
                status = await HandleNativeAudioSocketAsync(context).ConfigureAwait(false);
                return;
            }

            status = path switch
            {
                "/api/health" => isGet ? WriteHealth(context) : MethodNotAllowed(context),
                "/api/sources" => isGet ? WriteSources(context) : MethodNotAllowed(context),
                "/api/sources/probe" => isGet ? await HandleSourceProbeAsync(context).ConfigureAwait(false) : MethodNotAllowed(context),
                "/api/search" => isGet ? await HandleSearchAsync(context).ConfigureAwait(false) : MethodNotAllowed(context),
                "/api/lyric" => isGet ? await HandleLyricAsync(context).ConfigureAwait(false) : MethodNotAllowed(context),
                "/api/stream" => isGet ? await HandleStreamAsync(context).ConfigureAwait(false) : MethodNotAllowed(context),
                // 实验来源「无名音乐」的本地缓存：GET 看统计、POST 清空（设置页用）。
                "/api/mvmp3/cache" => isGet
                    ? WriteMvmp3CacheStat(context)
                    : isPost
                        ? ClearMvmp3Cache(context)
                        : MethodNotAllowed(context),
                "/api/cover" => isGet ? await HandleCoverAsync(context).ConfigureAwait(false) : MethodNotAllowed(context),
                "/api/cover/colors" => isGet ? await HandleCoverColorsAsync(context).ConfigureAwait(false) : MethodNotAllowed(context),
                "/api/artist/image" => isGet ? await HandleArtistImageAsync(context).ConfigureAwait(false) : MethodNotAllowed(context),
                "/api/playlists/hot" => isGet ? await HandleHotPlaylistsAsync(context).ConfigureAwait(false) : MethodNotAllowed(context),
                // 网易云「心动模式」：我喜欢的音乐 + 当前歌曲 → 智能续播队列（需登录）。
                "/api/netease/intelligence" => isGet
                    ? await HandleNeteaseIntelligenceAsync(context).ConfigureAwait(false)
                    : MethodNotAllowed(context),
                "/api/stream/info" => isGet ? await HandleStreamInfoAsync(context).ConfigureAwait(false) : MethodNotAllowed(context),
                // 宿主能力（设置页「存储 → 缓存位置」「开发者选项」）：目录路径 / 打开目录 / 打开 DevTools。
                "/api/host/paths" => isGet ? WriteHostPaths(context) : MethodNotAllowed(context),
                "/api/storage/cache" => isGet ? WriteCacheUsage(context) : MethodNotAllowed(context),
                "/api/storage/cache/clear" => isPost
                    ? await HandleCacheClearAsync(context).ConfigureAwait(false)
                    : MethodNotAllowed(context),
                "/api/storage/cache/limit" => isPost
                    ? await HandleCacheLimitAsync(context).ConfigureAwait(false)
                    : MethodNotAllowed(context),
                "/api/host/reveal" => isPost ? await HandleHostRevealAsync(context).ConfigureAwait(false) : MethodNotAllowed(context),
                "/api/host/devtools" => isPost ? HandleHostDevTools(context) : MethodNotAllowed(context),
                // 离线节拍分析（契约 docs/zilux2-beat-analysis-contract.md；本地 rel / 在线 id 共用）。
                "/api/analysis" => isGet ? await HandleAnalysisAsync(context).ConfigureAwait(false) : MethodNotAllowed(context),
                "/api/analysis/features" => isGet ? HandleAnalysisFeatures(context) : MethodNotAllowed(context),
                // 自动逐词歌词（tools/lyric-align 自研模型）：POST 提交歌词行，宿主本地听歌对齐。
                "/api/lyric-align" => isPost ? await HandleLyricAlignAsync(context).ConfigureAwait(false) : MethodNotAllowed(context),
                "/api/lyric-align/status" => isGet ? HandleLyricAlignStatus(context) : MethodNotAllowed(context),
                "/api/lyric-align/verify" => isPost ? HandleLyricAlignVerify(context) : MethodNotAllowed(context),
                "/api/lyric-align/reveal" => isPost ? HandleLyricAlignReveal(context) : MethodNotAllowed(context),
                // 离线人声分离（契约 docs/zilux2-stems-contract.md）：算窗口 / 取窗口 WAV。
                // stems=2/4 走旧缓存布局，stems=6 走 htdemucs_6s 的 six\ 缓存。
                "/api/stems" => isGet ? await HandleStemsAsync(context).ConfigureAwait(false) : MethodNotAllowed(context),
                // 按需下载分离模型（发布包默认已带）：GET 查进度，POST 开始/复用下载。
                "/api/stems/model" => isGet
                    ? HandleStemsModelStatus(context)
                    : isPost
                        ? HandleStemsModelStart(context)
                        : MethodNotAllowed(context),
                "/api/stems/audio" => isGet
                    ? await HandleStemsAudioAsync(context).ConfigureAwait(false)
                    : MethodNotAllowed(context),
                // 设置→模型：两个模型的下载/校验 + 推理后端切换（契约 docs/zilux2-stems-contract.md）。
                "/api/stems/models" => isGet
                    ? HandleStemModelsStatus(context)
                    : isPost
                        ? HandleStemModelsAction(context)
                        : MethodNotAllowed(context),
                // 在线歌曲下载（网易云 / QQ / 酷狗 / 无名音乐统一走这里）。
                "/api/downloads" => isGet ? WriteDownloads(context) : MethodNotAllowed(context),
                "/api/download" => isPost ? await HandleDownloadStartAsync(context).ConfigureAwait(false) : MethodNotAllowed(context),
                "/api/download/reveal" => isPost ? await HandleDownloadRevealAsync(context).ConfigureAwait(false) : MethodNotAllowed(context),
                // 下载队列控制（内存队列）：暂停 / 继续 / 取消单任务 / 清空已完成。
                "/api/download/pause" => isPost ? await HandleDownloadJobControlAsync(context, "pause").ConfigureAwait(false) : MethodNotAllowed(context),
                "/api/download/resume" => isPost ? await HandleDownloadJobControlAsync(context, "resume").ConfigureAwait(false) : MethodNotAllowed(context),
                "/api/download/cancel" => isPost ? await HandleDownloadJobControlAsync(context, "cancel").ConfigureAwait(false) : MethodNotAllowed(context),
                "/api/download/clear" => isPost ? HandleDownloadClear(context) : MethodNotAllowed(context),
                // 本地曲目标签写入（Windows Property System，契约 docs/zilux2-host-contract.md §16）。
                "/api/local/tag" => isPost ? await HandleLocalTagAsync(context).ConfigureAwait(false) : MethodNotAllowed(context),
                "/api/account" => isGet ? WriteAccount(context) : MethodNotAllowed(context),
                "/api/account/login/qr" => isPost ? await HandleAccountLoginQrAsync(context).ConfigureAwait(false) : MethodNotAllowed(context),
                "/api/account/login/web" => isPost ? await HandleAccountLoginWebAsync(context).ConfigureAwait(false) : MethodNotAllowed(context),
                "/api/account/quick-account" => isGet ? await HandleAccountQuickAccountAsync(context).ConfigureAwait(false) : MethodNotAllowed(context),
                "/api/kugou/playlists" => isGet ? await HandleKugouPlaylistsAsync(context).ConfigureAwait(false) : MethodNotAllowed(context),
                "/api/account/login/quick" => isPost ? await HandleAccountQuickLoginAsync(context).ConfigureAwait(false) : MethodNotAllowed(context),
                "/api/account/login/status" => isGet ? await HandleAccountLoginStatusAsync(context).ConfigureAwait(false) : MethodNotAllowed(context),
                "/api/account/logout" => isPost ? HandleAccountLogout(context) : MethodNotAllowed(context),
                "/api/account/import" => isPost ? await HandleAccountImportAsync(context).ConfigureAwait(false) : MethodNotAllowed(context),
                // 登录状态检测（第四十六轮）：页面启动/打开账号面板时主动验证一次。
                "/api/account/verify" => isGet ? await HandleAccountVerifyAsync(context).ConfigureAwait(false) : MethodNotAllowed(context),
                "/api/library/overview" => isGet ? await HandleLibraryOverviewAsync(context).ConfigureAwait(false) : MethodNotAllowed(context),
                "/api/library/playlist" => isGet ? await HandleLibraryPlaylistAsync(context).ConfigureAwait(false) : MethodNotAllowed(context),
                "/api/soda/listen" => isGet ? await HandleSodaListenAsync(context).ConfigureAwait(false) : MethodNotAllowed(context),
                "/api/library/feed" => isGet ? await HandleLibraryFeedAsync(context, _shutdown.Token).ConfigureAwait(false) : MethodNotAllowed(context),
                "/api/library/recent/merged" => isGet ? await HandleRecentMergedAsync(context).ConfigureAwait(false) : MethodNotAllowed(context),
                "/api/library/recent" => isGet
                    ? HandleRecentList(context)
                    : isPost
                        ? await HandleRecentRecordAsync(context).ConfigureAwait(false)
                        : MethodNotAllowed(context),
                "/api/library/refresh" => isGet ? HandleLibraryRefresh(context) : MethodNotAllowed(context),
                "/api/library/liked" => isGet ? await HandleLibraryLikedAsync(context, _shutdown.Token).ConfigureAwait(false) : MethodNotAllowed(context),
                "/api/library/like" => isPost ? await HandleLibraryLikeAsync(context).ConfigureAwait(false) : MethodNotAllowed(context),
                "/api/library/unlike" => isPost ? await HandleLibraryUnlikeAsync(context).ConfigureAwait(false) : MethodNotAllowed(context),
                // Discover API v1 (research/discover-api.md).
                "/api/discover/charts" => isGet ? await HandleDiscoverChartsAsync(context).ConfigureAwait(false) : MethodNotAllowed(context),
                "/api/discover/chart" => isGet ? await HandleDiscoverChartAsync(context).ConfigureAwait(false) : MethodNotAllowed(context),
                "/api/discover/cats" => isGet ? await HandleDiscoverCatsAsync(context).ConfigureAwait(false) : MethodNotAllowed(context),
                "/api/discover/playlists" => isGet ? await HandleDiscoverPlaylistsAsync(context).ConfigureAwait(false) : MethodNotAllowed(context),
                "/api/discover/recommend-playlists" => isGet ? await HandleDiscoverRecommendPlaylistsAsync(context).ConfigureAwait(false) : MethodNotAllowed(context),
                "/api/discover/radio" => isGet ? await HandleDiscoverRadioAsync(context).ConfigureAwait(false) : MethodNotAllowed(context),
                "/api/discover/artist" => isGet ? await HandleDiscoverArtistAsync(context).ConfigureAwait(false) : MethodNotAllowed(context),
                "/api/discover/album" => isGet ? await HandleDiscoverAlbumAsync(context).ConfigureAwait(false) : MethodNotAllowed(context),
                "/api/discover/comments" => isGet ? await HandleDiscoverCommentsAsync(context).ConfigureAwait(false) : MethodNotAllowed(context),
                "/api/discover/podcasts" => isGet ? await HandleDiscoverPodcastsAsync(context).ConfigureAwait(false) : MethodNotAllowed(context),
                "/api/discover/program" => isGet ? await HandleDiscoverProgramAsync(context).ConfigureAwait(false) : MethodNotAllowed(context),
                "/api/discover/cloud" => isGet ? await HandleDiscoverCloudAsync(context).ConfigureAwait(false) : MethodNotAllowed(context),
                "/api/discover/collections" => isGet ? await HandleDiscoverCollectionsAsync(context).ConfigureAwait(false) : MethodNotAllowed(context),
                "/api/discover/song" => isGet ? await HandleDiscoverSongAsync(context).ConfigureAwait(false) : MethodNotAllowed(context),
                _ => WriteError(context, 404, "not-found", "未知接口"),
            };
        }
        catch (Exception exception) when (exception is IOException or HttpListenerException or ObjectDisposedException)
        {
            // 页面关闭/切换时客户端会先断开；此时响应可能已提交，再写 500 只会产生
            // "response has been submitted" 噪音（WebView2 刷新时每个封面请求都会触发）。
            var message = $"request aborted {method} {path}: {exception.GetType().Name}";
            // 客户端主动断开不是服务端故障：
            //  · `/api/wallpaper/v2/media/*` —— 视频流缓冲够了就断，loop 再发 range，每轮一条；
            //  · `/api/cover*` —— 列表滚动/页面刷新时旧请求被丢弃，一次刷新能来好几条；
            //  · `HttpListenerException` —— 写响应时对端已关闭，多半就是页面走了。
            var clientGone = exception is HttpListenerException
                || path.StartsWith("/api/wallpaper/v2/media/", StringComparison.OrdinalIgnoreCase)
                || path.StartsWith("/api/cover", StringComparison.OrdinalIgnoreCase);
            if (clientGone)
            {
                OnlineHttp.Info(message);
            }
            else
            {
                OnlineHttp.Warn(message);
            }
        }
        catch (Exception exception)
        {
            status = status == 0 ? 500 : status;
            // 页面切歌/换页时会主动 abort 请求，这类取消不是宿主故障，不该占 ERROR 位。
            if (exception is OperationCanceledException && !_shutdown.IsCancellationRequested)
            {
                OnlineHttp.Info($"request cancelled {method} {path}");
            }
            else
            {
                OnlineHttp.Error($"request failed {method} {path}", exception);
            }
            try
            {
                WriteError(context, 500, "internal-error", "宿主内部错误");
            }
            catch (Exception writeException)
            {
                OnlineHttp.Warn($"error response failed: {writeException.GetType().Name}");
            }
        }
        finally
        {
            try
            {
                context.Response.Close();
            }
            catch (Exception closeException)
            {
                OnlineHttp.Warn($"response close failed: {closeException.GetType().Name}");
            }

            OnlineHttp.Info($"req {method} {path} status={status} {stopwatch.ElapsedMilliseconds}ms");
        }
    }

    private const int NativeAudioMaxMessageBytes = 4 * 1024 * 1024;

    /// <summary>
    /// 原生音频输出的本机 WebSocket 通道。每条 Binary 消息 = 4 字节小端 tapId + float32 立体声 PCM；
    /// 页面独立 Worker 持续送块，不等待 ACK（音频线程只入环形缓冲），因此主线程卡顿不会停流。
    /// </summary>
    private async Task<int> HandleNativeAudioSocketAsync(HttpListenerContext context)
    {
        if (!context.Request.IsWebSocketRequest)
        {
            return WriteError(context, 426, "upgrade-required", "该接口需要 WebSocket 升级");
        }

        HttpListenerWebSocketContext wsContext;
        try
        {
            wsContext = await context.AcceptWebSocketAsync(null).ConfigureAwait(false);
        }
        catch (Exception exception)
        {
            OnlineHttp.Warn($"nativeAudio websocket accept failed: {exception.Message}");
            return 400;
        }

        var socket = wsContext.WebSocket;
        var receiveBuffer = ArrayPool<byte>.Shared.Rent(64 * 1024);
        byte[]? message = null;
        var messageLength = 0;
        var blocks = 0;
        var framesTotal = 0L;
        try
        {
            while (socket.State == WebSocketState.Open && !_shutdown.IsCancellationRequested)
            {
                var result = await socket.ReceiveAsync(new ArraySegment<byte>(receiveBuffer), _shutdown.Token).ConfigureAwait(false);
                if (result.MessageType == WebSocketMessageType.Close)
                {
                    try
                    {
                        await socket.CloseOutputAsync(WebSocketCloseStatus.NormalClosure, "", CancellationToken.None).ConfigureAwait(false);
                    }
                    catch (Exception)
                    {
                        // 对端已经走了。
                    }
                    break;
                }
                if (result.MessageType != WebSocketMessageType.Binary) continue;
                if (messageLength + result.Count > NativeAudioMaxMessageBytes)
                {
                    // 异常大块：丢弃这整条消息，等下一个 EndOfMessage 重新对齐。
                    messageLength = 0;
                    if (message is not null)
                    {
                        ArrayPool<byte>.Shared.Return(message);
                        message = null;
                    }
                    continue;
                }

                var needed = messageLength + result.Count;
                if (message is null || message.Length < needed)
                {
                    var next = ArrayPool<byte>.Shared.Rent(Math.Max(needed, 4 + 1024 * 8));
                    if (message is not null)
                    {
                        Buffer.BlockCopy(message, 0, next, 0, messageLength);
                        ArrayPool<byte>.Shared.Return(message);
                    }
                    message = next;
                }
                Buffer.BlockCopy(receiveBuffer, 0, message, messageLength, result.Count);
                messageLength = needed;
                if (!result.EndOfMessage) continue;

                if (message is not null && messageLength >= 8)
                {
                    var tap = BitConverter.ToInt32(message, 0);
                    var payloadBytes = (messageLength - 4) & ~7;
                    var frames = payloadBytes / 8;
                    if (frames > 0)
                    {
                        var pcm = ArrayPool<float>.Shared.Rent(frames * 2);
                        try
                        {
                            Buffer.BlockCopy(message, 4, pcm, 0, frames * 8);
                            NativeAudioPush?.Invoke(tap, pcm, frames);
                            blocks++;
                            framesTotal += frames;
                        }
                        finally
                        {
                            ArrayPool<float>.Shared.Return(pcm);
                        }
                    }
                }
                messageLength = 0;
                if (message is not null && message.Length > 512 * 1024)
                {
                    ArrayPool<byte>.Shared.Return(message);
                    message = null;
                }
            }
        }
        catch (OperationCanceledException)
        {
        }
        catch (WebSocketException exception)
        {
            OnlineHttp.Info($"nativeAudio websocket closed: {exception.WebSocketErrorCode}");
        }
        catch (Exception exception)
        {
            OnlineHttp.Warn($"nativeAudio websocket failed: {exception.Message}");
        }
        finally
        {
            if (message is not null) ArrayPool<byte>.Shared.Return(message);
            ArrayPool<byte>.Shared.Return(receiveBuffer);
            try { socket.Dispose(); } catch (Exception) { }
            if (blocks > 0)
            {
                OnlineHttp.Info($"nativeAudio websocket ended blocks={blocks} frames={framesTotal}");
            }
        }
        return 101;
    }

    // 默认拒绝：除显式公开的路由外，所有 /api/* 请求都必须带有效 token。
    private bool Authorize(HttpListenerContext context, string path)
    {
        if (!path.StartsWith("/api/", StringComparison.OrdinalIgnoreCase) || IsPublicApi(path))
        {
            return true;
        }

        if (ValidateToken(context.Request))
        {
            return true;
        }

        WriteUnauthorized(context);
        OnlineHttp.Warn($"unauthorized {context.Request.HttpMethod} {path}");
        return false;
    }

    private static bool IsPublicApi(string path) =>
        string.Equals(path, "/api/health", StringComparison.OrdinalIgnoreCase);

    private static int MethodNotAllowed(HttpListenerContext context) =>
        WriteError(context, 405, "bad-request", "该接口不支持此请求方法");

    // Contract docs/zilux2-account-login.md §1: account routes. DTOs are shaped by AccountService,
    // so the server only validates the token/parameters and writes them out.
    private int WriteAccount(HttpListenerContext context)
    {
        var accounts = _accounts;
        if (accounts is null)
        {
            return WriteError(context, 503, "account-unavailable", "账号服务不可用");
        }

        var list = accounts.BuildAccountList();
        WriteJson(context, 200, JsonSerializer.Serialize(list, AccountJsonContext.Default.AccountListResponse));
        return 200;
    }

    private async Task<int> HandleAccountLoginQrAsync(HttpListenerContext context)
    {
        var accounts = _accounts;
        if (accounts is null)
        {
            return WriteError(context, 503, "account-unavailable", "账号服务不可用");
        }

        var source = (context.Request.QueryString["source"] ?? string.Empty).Trim();
        if (!AccountSources.IsKnown(source))
        {
            return WriteError(context, 400, "bad-request", "暂不支持该音乐平台");
        }

        try
        {
            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(_shutdown.Token);
            var channel = (context.Request.QueryString["channel"] ?? string.Empty).Trim();
            timeout.CancelAfter(source == AccountSources.Netease && channel == "ptlogin"
                ? TimeSpan.FromSeconds(30) : AccountQrTimeout);
            var qr = await accounts.CreateLoginQrAsync(source, channel, timeout.Token).ConfigureAwait(false);
            WriteJson(context, 200, JsonSerializer.Serialize(qr, AccountJsonContext.Default.LoginQrResponse));
            return 200;
        }
        catch (AccountException exception)
        {
            OnlineHttp.Error($"api account qr failed source={source} code={exception.Code}", exception);
            return WriteError(context, exception.StatusCode, exception.Code, exception.Message);
        }
        catch (Exception exception) when (exception is not OperationCanceledException || !_shutdown.IsCancellationRequested)
        {
            OnlineHttp.Error($"api account qr failed source={source}", exception);
            return WriteError(context, 502, "upstream-failed", "登录二维码获取失败，请稍后重试");
        }
    }

    private async Task<int> HandleAccountLoginWebAsync(HttpListenerContext context)
    {
        var accounts = _accounts;
        if (accounts is null)
        {
            return WriteError(context, 503, "account-unavailable", "账号服务不可用");
        }

        var source = (context.Request.QueryString["source"] ?? string.Empty).Trim();
        if (!AccountSources.IsKnown(source))
        {
            return WriteError(context, 400, "bad-request", "暂不支持该音乐平台");
        }

        try
        {
            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(_shutdown.Token);
            timeout.CancelAfter(TimeSpan.FromMinutes(10));
            // close=1：汽水的 cookie 库被客户端占着时，先关掉客户端再导入。
            var closeClient = (context.Request.QueryString["close"] ?? string.Empty) == "1";
            var list = await accounts.WebLoginAsync(source, closeClient, timeout.Token).ConfigureAwait(false);
            WriteJson(context, 200, JsonSerializer.Serialize(list, AccountJsonContext.Default.AccountListResponse));
            return 200;
        }
        catch (AccountException exception)
        {
            OnlineHttp.Error($"api account web login failed source={source} code={exception.Code}", exception);
            return WriteError(context, exception.StatusCode, exception.Code, exception.Message);
        }
        catch (Exception exception) when (exception is not OperationCanceledException || !_shutdown.IsCancellationRequested)
        {
            OnlineHttp.Error($"api account web login failed source={source}", exception);
            return WriteError(context, 502, "upstream-failed", "快捷登录失败，请重试");
        }
    }
    private async Task<int> HandleAccountQuickLoginAsync(HttpListenerContext context)
    {
        var accounts = _accounts;
        if (accounts is null)
        {
            return WriteError(context, 503, "account-unavailable", "账号服务不可用");
        }

        var source = (context.Request.QueryString["source"] ?? string.Empty).Trim();
        if (!AccountSources.IsKnown(source))
        {
            return WriteError(context, 400, "bad-request", "暂不支持该音乐平台");
        }

        try
        {
            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(_shutdown.Token);
            timeout.CancelAfter(TimeSpan.FromMinutes(2));
            var accountId = context.Request.QueryString["accountId"] ?? string.Empty;
            if (accountId.Length != 64 || !accountId.All(Uri.IsHexDigit))
                return WriteError(context, 400, "bad-request", "请选择本机 QQ 账号");
            var list = await accounts.QuickWebLoginAsync(source, accountId, timeout.Token).ConfigureAwait(false);
            WriteJson(context, 200, JsonSerializer.Serialize(list, AccountJsonContext.Default.AccountListResponse));
            return 200;
        }
        catch (AccountException exception)
        {
            OnlineHttp.Warn($"api account quick login failed source={source} code={exception.Code}: {exception.Message}");
            return WriteError(context, exception.StatusCode, exception.Code, exception.Message);
        }
        catch (Exception exception) when (exception is not OperationCanceledException || !_shutdown.IsCancellationRequested)
        {
            OnlineHttp.Warn($"api account quick login failed source={source} type={exception.GetType().Name}");
            return WriteError(context, 502, "quick-login-failed", "本机 QQ 登录未完成，请重试或在当前页面扫码登录");
        }
    }
    // 酷狗用户歌单（联调用）：需要账号库里有 kugou 的 token/userid。
    private async Task<int> HandleKugouPlaylistsAsync(HttpListenerContext context)
    {
        var accounts = _accounts;
        if (accounts is null)
        {
            return WriteError(context, 503, "account-unavailable", "账号服务不可用");
        }

        var cookies = accounts.GetCookies("kugou") ?? [];
        string Cookie(string name) => cookies.LastOrDefault(item => string.Equals(item.Name, name, StringComparison.OrdinalIgnoreCase))?.Value ?? string.Empty;
        var token = Cookie("token");
        var userId = Cookie("userid");
        var mid = Cookie("mid");
        var dfid = Zilux2.Online.Kugou.KugouDevice.ResolveDfid(Cookie("dfid"));
        if (string.IsNullOrEmpty(token) || string.IsNullOrEmpty(userId))
        {
            return WriteError(context, 409, "login-required", "请先登录酷狗音乐");
        }

        try
        {
            using var client = new Zilux2.Online.Kugou.KugouClient(mid, dfid);
            var body = await client.GetUserPlaylistsAsync(userId, token, 1, 30, _shutdown.Token).ConfigureAwait(false);
            WriteJson(context, 200, body);
            return 200;
        }
        catch (Exception exception) when (exception is not OperationCanceledException || !_shutdown.IsCancellationRequested)
        {
            OnlineHttp.Warn($"api kugou playlists failed: {OnlineHttp.Describe(exception)}");
            return WriteError(context, 502, "upstream-failed", "酷狗歌单获取失败");
        }
    }
    private async Task<int> HandleAccountQuickAccountAsync(HttpListenerContext context)
    {
        var source = (context.Request.QueryString["source"] ?? string.Empty).Trim();
        if (!AccountSources.IsKnown(source))
        {
            return WriteError(context, 400, "bad-request", "暂不支持该音乐平台");
        }

        var app = System.Windows.Application.Current;
        if (app is null)
        {
            WriteJson(context, 200, "{\"available\":false}");
            return 200;
        }

        try
        {
            var probe = await app.Dispatcher
                .InvokeAsync(new Func<Task<IReadOnlyList<QuickAccount>>>(() => QuickLoginProbe.GetAsync(source, _shutdown.Token)))
                .Task.Unwrap()
                .ConfigureAwait(false);
            WriteJson(context, 200, JsonSerializer.Serialize(new
            {
                available = probe.Count > 0,
                accounts = probe.Select(account => new { id = account.Id, nickname = account.Nickname, avatarUrl = account.AvatarUrl }),
            }));
            return 200;
        }
        catch (Exception exception) when (exception is not OperationCanceledException || !_shutdown.IsCancellationRequested)
        {
            OnlineHttp.Warn($"api account quick-account failed source={source}: {OnlineHttp.Describe(exception)}");
            WriteJson(context, 200, "{\"available\":false}");
            return 200;
        }
    }
    private async Task<int> HandleAccountLoginStatusAsync(HttpListenerContext context)
    {
        var accounts = _accounts;
        if (accounts is null)
        {
            return WriteError(context, 503, "account-unavailable", "账号服务不可用");
        }

        var query = context.Request.QueryString;
        var source = (query["source"] ?? string.Empty).Trim();
        if (!AccountSources.IsKnown(source))
        {
            return WriteError(context, 400, "bad-request", "暂不支持该音乐平台");
        }

        var key = (query["key"] ?? string.Empty).Trim();
        if (key.Length is 0 or > 512)
        {
            return WriteError(context, 400, "bad-request", "key 参数非法");
        }

        try
        {
            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(_shutdown.Token);
            timeout.CancelAfter(AccountQrTimeout);
            var status = await accounts.PollLoginAsync(source, key, timeout.Token).ConfigureAwait(false);
            if (string.Equals(status.State, "authorized", StringComparison.OrdinalIgnoreCase))
            {
                // 登录成功立刻补昵称/头像，避免页面先显示单字头像，必须重启才刷新。
                try
                {
                    using var profileTimeout = CancellationTokenSource.CreateLinkedTokenSource(_shutdown.Token);
                    profileTimeout.CancelAfter(TimeSpan.FromSeconds(10));
                    var refreshed = await accounts.RefreshProfileAsync(source, profileTimeout.Token).ConfigureAwait(false);
                    if (refreshed is not null)
                    {
                        status = new LoginStatusResponse
                        {
                            State = status.State,
                            Message = status.Message,
                            Account = refreshed,
                        };
                    }
                }
                catch (Exception exception) when (exception is not OperationCanceledException || !_shutdown.IsCancellationRequested)
                {
                    OnlineHttp.Warn($"api account status profile refresh failed source={source}: {OnlineHttp.Describe(exception)}");
                }
            }

            WriteJson(context, 200, JsonSerializer.Serialize(status, AccountJsonContext.Default.LoginStatusResponse));
            return 200;
        }
        catch (AccountException exception)
        {
            OnlineHttp.Error($"api account status failed source={source} code={exception.Code}", exception);
            return WriteError(context, exception.StatusCode, exception.Code, exception.Message);
        }
        catch (Exception exception) when (exception is not OperationCanceledException || !_shutdown.IsCancellationRequested)
        {
            OnlineHttp.Error($"api account status failed source={source}", exception);
            return WriteError(context, 502, "upstream-failed", "登录状态查询失败，请稍后重试");
        }
    }

    private int HandleAccountLogout(HttpListenerContext context)
    {
        var accounts = _accounts;
        if (accounts is null)
        {
            return WriteError(context, 503, "account-unavailable", "账号服务不可用");
        }

        var source = (context.Request.QueryString["source"] ?? string.Empty).Trim();
        if (!AccountSources.IsKnown(source))
        {
            return WriteError(context, 400, "bad-request", "暂不支持该音乐平台");
        }

        accounts.Logout(source);
        var response = new LogoutResponse();
        WriteJson(context, 200, JsonSerializer.Serialize(response, AccountJsonContext.Default.LogoutResponse));
        return 200;
    }

    // GET /api/account/verify（第四十六轮）：主动问平台「已保存的 cookie 还有效吗」。
    // 失效的账号会被 AccountService 移除并立刻汇报，页面据响应里的 expired 项弹提醒；
    // 网络异常只返回 unknown，不清账号。宿主另有定时检测走同一方法。
    private async Task<int> HandleAccountVerifyAsync(HttpListenerContext context)
    {
        var accounts = _accounts;
        if (accounts is null)
        {
            return WriteError(context, 503, "account-unavailable", "账号服务不可用");
        }

        try
        {
            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(_shutdown.Token);
            timeout.CancelAfter(AccountVerifyTimeout);
            var results = await accounts.VerifySessionsAsync(timeout.Token).ConfigureAwait(false);
            var response = new AccountVerifyResponse
            {
                Sources = results.ToList(),
                CheckedAt = DateTimeOffset.UtcNow.ToString("O"),
            };
            WriteJson(context, 200, JsonSerializer.Serialize(response, AccountJsonContext.Default.AccountVerifyResponse));
            return 200;
        }
        catch (Exception exception) when (exception is not OperationCanceledException || !_shutdown.IsCancellationRequested)
        {
            OnlineHttp.Error("api account verify failed", exception);
            return WriteError(context, 502, "upstream-failed", "登录检测失败，请稍后重试");
        }
    }

    // POST /api/account/import: cookie paste fallback. Validation happens upstream before anything is
    // persisted, so a bad paste never replaces a working session.
    private async Task<int> HandleAccountImportAsync(HttpListenerContext context)
    {
        var accounts = _accounts;
        if (accounts is null)
        {
            return WriteError(context, 503, "account-unavailable", "账号服务不可用");
        }

        var body = await ReadBodyAsync(context.Request, MaxAccountImportBodyBytes).ConfigureAwait(false);
        if (body is null)
        {
            return WriteError(context, 400, "bad-request", "请求体必须是不超过 16KB 的 JSON");
        }

        string source;
        string cookie;
        try
        {
            using var document = JsonDocument.Parse(body);
            if (document.RootElement.ValueKind != JsonValueKind.Object)
            {
                return WriteError(context, 400, "bad-request", "请求体必须是 JSON 对象");
            }

            var root = document.RootElement;
            source = (root.TryGetProperty("source", out var sourceElement) && sourceElement.ValueKind == JsonValueKind.String
                    ? sourceElement.GetString() ?? string.Empty
                    : string.Empty)
                .Trim();
            cookie = root.TryGetProperty("cookie", out var cookieElement) && cookieElement.ValueKind == JsonValueKind.String
                ? cookieElement.GetString() ?? string.Empty
                : string.Empty;
        }
        catch (JsonException)
        {
            return WriteError(context, 400, "bad-request", "请求体不是合法 JSON");
        }

        if (!AccountSources.IsKnown(source))
        {
            return WriteError(context, 400, "bad-request", "暂不支持该音乐平台");
        }

        if (cookie.Trim().Length == 0)
        {
            return WriteError(context, 400, "invalid-cookie", "缺少 cookie 参数");
        }

        try
        {
            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(_shutdown.Token);
            timeout.CancelAfter(AccountQrTimeout);
            var list = await accounts.ImportAsync(source, cookie, timeout.Token).ConfigureAwait(false);
            try
            {
                _library?.Refresh(source);
            }
            catch (Exception refreshException)
            {
                OnlineHttp.Warn($"api account import library refresh failed: {refreshException.GetType().Name}");
            }

            WriteJson(context, 200, JsonSerializer.Serialize(list, AccountJsonContext.Default.AccountListResponse));
            return 200;
        }
        catch (AccountException exception)
        {
            OnlineHttp.Error($"api account import failed source={source} code={exception.Code}", exception);
            return WriteError(context, exception.StatusCode, exception.Code, exception.Message);
        }
        catch (Exception exception) when (exception is not OperationCanceledException || !_shutdown.IsCancellationRequested)
        {
            OnlineHttp.Error($"api account import failed source={source}", exception);
            return WriteError(context, 502, "upstream-failed", "cookie 校验失败，请稍后重试");
        }
    }

    // The only request body the loopback API accepts is the cookie import JSON; keep it bounded so a
    // misbehaving client cannot exhaust memory.
    private static async Task<string?> ReadBodyAsync(HttpListenerRequest request, int maxBytes)
    {
        if (request.ContentLength64 > maxBytes)
        {
            return null;
        }

        try
        {
            using var buffer = new MemoryStream();
            var chunk = new byte[8192];
            int read;
            while ((read = await request.InputStream.ReadAsync(chunk, 0, chunk.Length).ConfigureAwait(false)) > 0)
            {
                if (buffer.Length + read > maxBytes)
                {
                    return null;
                }

                buffer.Write(chunk, 0, read);
            }

            return buffer.Length == 0 ? null : Encoding.UTF8.GetString(buffer.ToArray());
        }
        catch (IOException)
        {
            return null;
        }
    }

    /// <summary>返回实际下发的音质（供界面显示「现在播的是不是无损」）。</summary>
    private async Task<int> HandleStreamInfoAsync(HttpListenerContext context)
    {
        var query = context.Request.QueryString;
        var source = (query["source"] ?? string.Empty).Trim();
        var provider = GetProvider(source);
        if (provider is null)
        {
            return WriteError(context, 400, "bad-request", "暂不支持该音乐平台");
        }

        var id = (query["id"] ?? string.Empty).Trim();
        if (id.Length is 0 or > 200)
        {
            return WriteError(context, 400, "bad-request", "id 参数非法");
        }

        var quality = NormalizeQuality(query["quality"]);
        try
        {
            var resolution = await provider.ResolveStreamAsync(id, quality, _shutdown.Token).ConfigureAwait(false);
            if (!resolution.IsPlayable)
            {
                return WriteError(context, 502, "upstream-error", resolution.NotPlayableMessage);
            }

            WriteJson(context, 200, JsonSerializer.Serialize(new
            {
                source,
                id,
                requested = quality,
                quality = resolution.QualityLabel,
                bitrate = resolution.Bitrate,
                format = resolution.Format,
            }));
            return 200;
        }
        catch (Exception exception) when (exception is not OperationCanceledException || !_shutdown.IsCancellationRequested)
        {
            OnlineHttp.Error("api stream/info failed", exception);
            return WriteError(context, 502, "upstream-error", "获取音质信息失败：" + OnlineHttp.Describe(exception));
        }
    }

    // Contract docs/zilux2-beat-analysis-contract.md §2：离线节拍分析。同步返回；解码/分析在
    // TrackAnalysisService 的后台线程池里跑，HTTP 处理线程只 await，不占用 UI 线程。
    private async Task<int> HandleAnalysisAsync(HttpListenerContext context)
    {
        var analysis = _analysis;
        if (analysis is null)
        {
            return WriteAnalysisError(context, 503, "internal-error", "节拍分析服务不可用");
        }

        var query = context.Request.QueryString;
        var source = (query["source"] ?? string.Empty).Trim().ToLowerInvariant();
        if (source.Length == 0)
        {
            return WriteAnalysisError(context, 400, "not-found", "缺少 source 参数");
        }

        string? trackId = null;
        string? rel = null;
        if (string.Equals(source, "local", StringComparison.Ordinal))
        {
            rel = (query["rel"] ?? string.Empty).Trim();
            if (rel.Length is 0 or > 1024)
            {
                return WriteAnalysisError(context, 400, "not-found", "rel 参数非法");
            }
        }
        else
        {
            trackId = (query["id"] ?? string.Empty).Trim();
            if (trackId.Length is 0 or > 200)
            {
                return WriteAnalysisError(context, 400, "not-found", "id 参数非法");
            }

            if (GetProvider(source) is null)
            {
                return WriteAnalysisError(context, 404, "not-found", "暂不支持该音乐平台");
            }

            if (!IsValidTrackId(source, trackId))
            {
                return WriteAnalysisError(context, 400, "not-found", "id 参数非法");
            }
        }

        // quality 原样交给服务：缺省时服务用下载设置里的音质，非法值回落 high。
        var quality = query["quality"];
        var force = string.Equals(query["force"], "1", StringComparison.Ordinal) ||
                    string.Equals(query["force"], "true", StringComparison.OrdinalIgnoreCase);
        var cacheOnly = string.Equals(query["cacheOnly"], "1", StringComparison.Ordinal) ||
                        string.Equals(query["cacheOnly"], "true", StringComparison.OrdinalIgnoreCase);
        var enrich = string.Equals(query["enrich"], "1", StringComparison.Ordinal) ||
                     string.Equals(query["enrich"], "true", StringComparison.OrdinalIgnoreCase);
        try
        {
            var outcome = await analysis
                .AnalyzeAsync(
                    new AnalysisRequest(source, trackId, rel, quality, force, cacheOnly, enrich),
                    _shutdown.Token)
                .ConfigureAwait(false);
            if (outcome.Ok && outcome.Response is not null)
            {
                WriteJson(
                    context,
                    200,
                    JsonSerializer.Serialize(outcome.Response, AnalysisJsonContext.Default.AnalysisSuccessResponse));
                return 200;
            }

            return WriteAnalysisError(context, MapAnalysisStatus(outcome.Code), outcome.Code, outcome.Message);
        }
        catch (OperationCanceledException) when (_shutdown.IsCancellationRequested)
        {
            return WriteAnalysisError(context, 503, "internal-error", "宿主正在关闭");
        }
        catch (Exception exception)
        {
            OnlineHttp.Error("api analysis failed", exception);
            return WriteAnalysisError(context, 500, "internal-error", "节拍分析失败：" + OnlineHttp.Describe(exception));
        }
    }

    /// <summary>GET /api/lyric-align/status：模型资产与对齐器版本状态。</summary>
    private int HandleLyricAlignStatus(HttpListenerContext context)
    {
        var service = _lyricAlign;
        if (service is null)
        {
            return WriteError(context, 503, "internal-error", "逐词对齐服务不可用");
        }

        var status = service.Status();
        WriteJson(context, 200, JsonSerializer.Serialize(status, LyricAlignJsonContext.Default.LyricAlignStatusResponse));
        return 200;
    }

    /// <summary>POST /api/lyric-align/verify：重新读取并校验磁盘上的模型资产（设置 → 模型里的「校验」）。</summary>
    private int HandleLyricAlignVerify(HttpListenerContext context)
    {
        var service = _lyricAlign;
        if (service is null)
        {
            return WriteError(context, 503, "internal-error", "逐词对齐服务不可用");
        }

        var status = service.Reload();
        WriteJson(context, 200, JsonSerializer.Serialize(status, LyricAlignJsonContext.Default.LyricAlignStatusResponse));
        return 200;
    }

    /// <summary>POST /api/lyric-align/reveal：在资源管理器里打开逐词对齐模型所在目录。</summary>
    private int HandleLyricAlignReveal(HttpListenerContext context)
    {
        var directory = _lyricAlign?.Status().Directory;
        if (string.IsNullOrEmpty(directory) || !Directory.Exists(directory))
        {
            return WriteError(context, 404, "model-missing", "未找到逐词对齐模型目录");
        }

        try
        {
            Process.Start(new ProcessStartInfo
            {
                FileName = "explorer.exe",
                Arguments = $"\"{directory}\"",
                UseShellExecute = true,
            });
        }
        catch (Exception exception)
        {
            HostLog.Warn($"[lyricAlign] reveal failed dir={directory}: {exception.Message}");
            return WriteError(context, 500, "reveal-failed", exception.Message);
        }

        WriteJson(context, 200, "{\"ok\":true}");
        return 200;
    }

    /// <summary>
    /// POST /api/lyric-align：{source,id?,rel?,quality?,force?,lines:[{timeMs,text}]}。
    /// 同步返回每个歌词行的逐词时间（可信行带 words，其余保持整行）。
    /// </summary>
    private async Task<int> HandleLyricAlignAsync(HttpListenerContext context)
    {
        var service = _lyricAlign;
        if (service is null)
        {
            return WriteError(context, 503, "internal-error", "逐词对齐服务不可用");
        }

        var body = await ReadBodyAsync(context.Request, 512 * 1024).ConfigureAwait(false);
        if (body is null)
        {
            return WriteError(context, 400, "bad-request", "缺少请求内容");
        }

        LyricAlignRequest? request;
        try
        {
            request = JsonSerializer.Deserialize(body, LyricAlignJsonContext.Default.LyricAlignRequest);
        }
        catch (JsonException)
        {
            return WriteError(context, 400, "bad-request", "请求内容不是合法 JSON");
        }

        if (request is null)
        {
            return WriteError(context, 400, "bad-request", "请求内容为空");
        }

        var source = (request.Source ?? string.Empty).Trim().ToLowerInvariant();
        if (source.Length > 0 && !string.Equals(source, "local", StringComparison.Ordinal) && GetProvider(source) is null)
        {
            return WriteError(context, 404, "not-found", "暂不支持该音乐平台");
        }

        try
        {
            var outcome = await service.AlignAsync(request, _shutdown.Token).ConfigureAwait(false);
            if (outcome.Ok && outcome.Response is not null)
            {
                WriteJson(
                    context,
                    200,
                    JsonSerializer.Serialize(outcome.Response, LyricAlignJsonContext.Default.LyricAlignResponse));
                return 200;
            }

            var status = outcome.Code switch
            {
                "bad-request" => 400,
                "not-found" => 404,
                "not-playable" => 403,
                "too-long" => 422,
                "too-short" => 422,
                "decode-failed" => 422,
                "model-missing" => 503,
                "timeout" => 504,
                _ => 500,
            };
            return WriteError(context, status, outcome.Code, outcome.Message);
        }
        catch (OperationCanceledException) when (_shutdown.IsCancellationRequested)
        {
            return WriteError(context, 503, "shutting-down", "宿主正在关闭");
        }
        catch (Exception exception)
        {
            OnlineHttp.Error("api lyric-align failed", exception);
            return WriteError(context, 500, "internal-error", "逐词对齐失败：" + OnlineHttp.Describe(exception));
        }
    }

    /// <summary>
    /// 增强 features 的只读端点：基础 /api/analysis 绝不等待模型；页面拿到基础结果后轮询这里。
    /// stages 逗号分隔（默认全部），未就绪的 stage 放进 pending。
    /// </summary>
    private int HandleAnalysisFeatures(HttpListenerContext context)
    {
        var analysis = _analysis;
        if (analysis is null)
        {
            return WriteAnalysisError(context, 503, "internal-error", "节拍分析服务不可用");
        }

        var query = context.Request.QueryString;
        var source = (query["source"] ?? string.Empty).Trim().ToLowerInvariant();
        if (source.Length == 0)
        {
            return WriteAnalysisError(context, 400, "not-found", "缺少 source 参数");
        }

        string? trackId = null;
        string? rel = null;
        if (string.Equals(source, "local", StringComparison.Ordinal))
        {
            rel = (query["rel"] ?? string.Empty).Trim();
            if (rel.Length is 0 or > 1024)
            {
                return WriteAnalysisError(context, 400, "not-found", "rel 参数非法");
            }
        }
        else
        {
            trackId = (query["id"] ?? string.Empty).Trim();
            if (trackId.Length is 0 or > 200)
            {
                return WriteAnalysisError(context, 400, "not-found", "id 参数非法");
            }

            if (GetProvider(source) is null)
            {
                return WriteAnalysisError(context, 404, "not-found", "暂不支持该音乐平台");
            }
        }

        var stages = (query["stages"] ?? string.Empty)
            .Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
        try
        {
            var key = analysis.BuildFeatureKey(source, trackId, rel);
            var response = analysis.GetFeatures(key, stages);
            WriteJson(context, 200, JsonSerializer.Serialize(response, EnrichmentJsonContext.Default.AnalysisFeaturesResponse));
            return 200;
        }
        catch (Exception exception)
        {
            OnlineHttp.Error("api analysis features failed", exception);
            return WriteAnalysisError(context, 500, "internal-error", "增强特征读取失败：" + OnlineHttp.Describe(exception));
        }
    }

    /// <summary>
    /// 可选模型库：只暴露「有没有、多大、许可是什么、下到哪一步」，下载由 ModelLibrary 在后台做。
    /// 模型永不进安装包；GET 之外不接受任何写操作。
    /// </summary>
    /// <summary>
    /// /api/analysis/feature-audio?file=features/&lt;hash&gt;/extend/&lt;start&gt;-&lt;len&gt;.wav
    /// 只允许 analysis 根目录内的 .wav；生成式延长产物通过这里交给页面解码。
    /// </summary>
    

    

    // Contract §2.2 的 code → HTTP 状态映射（页面主要看 ok/code，状态码只影响 fetch 错误分支）。
    private static int MapAnalysisStatus(string code) => code switch
    {
        "not-found" => 404,
        "not-cached" => 404,
        "not-playable" => 403,
        "upstream-failed" => 502,
        "decode-failed" => 422,
        "timeout" => 504,
        _ => 500,
    };

    // Contract §2.2 的失败体是 {v,ok:false,code,message}，与其它接口的 ErrorResponse 形状不同。
    private static int WriteAnalysisError(HttpListenerContext context, int status, string code, string message)
    {
        var payload = new AnalysisErrorResponse
        {
            V = 1,
            Ok = false,
            Code = code,
            Message = message,
        };
        WriteJson(context, status, JsonSerializer.Serialize(payload, AnalysisJsonContext.Default.AnalysisErrorResponse));
        return status;
    }

    // Contract docs/zilux2-stems-contract.md §3.1：离线分轨。首次请求同步算完
    //（GPU 约 1–2 s/30 s 窗口），之后命中磁盘缓存；全局一次只算一个窗口，别的请求回 busy 让页面用 EQ 兜底。
    // stems=4 多落 drums/bass/other；stems=6 用 htdemucs_6s 再落 guitar/piano，写进 six\。
    private async Task<int> HandleStemsAsync(HttpListenerContext context)
    {
        if (!TryReadStemsRequest(context, out var request) || request is null)
        {
            return 400;
        }

        var stems = _stems;
        if (stems is null)
        {
            return WriteStemsError(context, 503, request.Window, "internal-error", "人声分离服务不可用");
        }

        try
        {
            var outcome = await stems.EnsureWindowAsync(request, _shutdown.Token).ConfigureAwait(false);
            return WriteStemsJson(context, MapStemsStatus(outcome), outcome);
        }
        catch (OperationCanceledException) when (_shutdown.IsCancellationRequested)
        {
            return WriteStemsError(context, 503, request.Window, "internal-error", "宿主正在关闭");
        }
        catch (Exception exception)
        {
            OnlineHttp.Error("api stems failed", exception);
            return WriteStemsError(
                context,
                500,
                request.Window,
                "internal-error",
                "人声分离失败：" + OnlineHttp.Describe(exception));
        }
    }

    /// <summary>
    /// GET /api/stems/model：模型状态（未安装 / 下载中 + 百分比 / 就绪 / 失败）。
    /// 模型随包发布时这里恒为 ready，前端据此决定要不要显示下载进度。
    /// </summary>
    private int HandleStemsModelStatus(HttpListenerContext context)
    {
        var stems = _stems;
        if (stems is null)
        {
            return WriteStemsError(context, 503, 0, "internal-error", "人声分离服务不可用");
        }

        WriteJson(context, 200, SerializeStemModel(stems));
        return 200;
    }

    /// <summary>POST /api/stems/model：开始（或复用）一次按需下载，立即回当前状态。</summary>
    private int HandleStemsModelStart(HttpListenerContext context)
    {
        var stems = _stems;
        if (stems is null)
        {
            return WriteStemsError(context, 503, 0, "internal-error", "人声分离服务不可用");
        }

        // 目前只有 6s 一个模型；显式拒绝别的 model，避免旧前端传 4s 时静默算错轨。
        var model = (context.Request.QueryString["model"] ?? string.Empty).Trim().ToLowerInvariant();
        if (model.Length > 0 && model is not ("6s" or "6"))
        {
            return WriteStemsError(context, 400, 0, "model-not-supported", "model 只支持 6s");
        }

        if (!StemSeparationService.AutoDownloadEnabled)
        {
            return WriteStemsError(context, 501, 0, "download-disabled", "已禁用模型下载（ZILUX2_STEMS_NO_DOWNLOAD=1）");
        }

        stems.EnsureModel();
        WriteJson(context, 202, SerializeStemModel(stems));
        return 202;
    }

    /// <summary>
    /// GET /api/stems/models：设置面板「模型」一节的数据源。
    /// 与旧 /api/stems/model 的区别：这里同时列两个模型（六轨 / 人声分离）并带推理后端。
    /// </summary>
    private int HandleStemModelsStatus(HttpListenerContext context)
    {
        var manager = StemModelManager.Shared;
        var models = manager.Snapshot().Select(model => new
        {
            id = model.Id,
            name = model.Name,
            purpose = model.Purpose,
            fileName = model.FileName,
            path = model.Path,
            exists = model.Exists,
            bytes = model.Bytes,
            expectedBytes = model.ExpectedBytes,
            sha256 = model.Sha256,
            state = model.State,
            progressBytes = model.ProgressBytes,
            totalBytes = model.TotalBytes,
            message = model.Message,
            downloadUrl = model.DownloadUrl,
            mirrors = model.Mirrors,
            defaultMirrors = model.DefaultMirrors,
        }).ToArray();
        var backend = manager.Backend();
        var modelSettings = StemModelSettings.Snapshot();

        WriteJson(context, 200, JsonSerializer.Serialize(new
        {
            models,
            settings = new
            {
                directory = modelSettings.Directory,
                defaultDirectory = modelSettings.DefaultDirectory,
                custom = modelSettings.Custom,
            },
            backend = new
            {
                preference = backend.Preference,
                provider = backend.Provider,
                reason = backend.Reason,
                cudaPackage = backend.CudaPackage,
                cudaDirectories = backend.CudaDirectories,
                adapters = backend.Adapters,
                note = backend.Note,
                gpu = new
                {
                    state = backend.Gpu.State,
                    progressBytes = backend.Gpu.ProgressBytes,
                    totalBytes = backend.Gpu.TotalBytes,
                    message = backend.Gpu.Message,
                    url = backend.Gpu.Url,
                    installed = backend.Gpu.Installed,
                },
            },
        }));
        return 200;
    }

    /// <summary>
    /// POST /api/stems/models：?model=&lt;six|vocals&gt;&amp;action=download|verify|cancel|set-mirrors，
    /// 或 ?action=backend&amp;value=auto|cpu|cuda、?action=choose-directory|reset-directory。
    /// 返回和 GET 同样的整包快照。
    /// </summary>
    private int HandleStemModelsAction(HttpListenerContext context)
    {
        var manager = StemModelManager.Shared;
        var query = context.Request.QueryString;
        var action = (query["action"] ?? "download").Trim().ToLowerInvariant();
        var modelId = query["model"];

        switch (action)
        {
            case "backend":
                manager.SetBackend(query["value"]);
                break;
            case "download":
                if (!StemSeparationService.AutoDownloadEnabled)
                {
                    return WriteStemsError(context, 501, 0, "download-disabled", "已禁用模型下载（ZILUX2_STEMS_NO_DOWNLOAD=1）");
                }

                if (!manager.Download(modelId))
                {
                    return WriteStemsError(context, 400, 0, "model-not-supported", "未知的模型 id");
                }

                break;
            case "verify":
                if (!manager.Verify(modelId))
                {
                    return WriteStemsError(context, 400, 0, "model-not-supported", "未知的模型 id");
                }

                break;
            case "cancel":
                manager.Cancel(modelId);
                break;
            case "gpu-install":
                StemGpuRuntime.Start();
                break;
            case "gpu-cancel":
                StemGpuRuntime.Cancel();
                break;
            case "set-mirrors":
                if (!manager.TrySetMirrors(modelId, query["value"], out var mirrorError))
                {
                    return WriteStemsError(context, 400, 0, "invalid-mirror", mirrorError);
                }

                break;
            case "reset-directory":
                if (!manager.TrySetDirectory(null, out var resetDirectoryError))
                {
                    return WriteStemsError(context, 409, 0, "directory-busy", resetDirectoryError);
                }

                break;
            case "choose-directory":
                if (!manager.CanChangeDirectory(out var directoryBusyError))
                {
                    return WriteStemsError(context, 409, 0, "directory-busy", directoryBusyError);
                }

                var pickedDirectory = PickStemModelDirectory(out var pickerError);
                if (pickerError.Length > 0)
                {
                    return WriteStemsError(context, 500, 0, "directory-picker-failed", pickerError);
                }

                if (pickedDirectory is not null &&
                    !manager.TrySetDirectory(pickedDirectory, out var directoryError))
                {
                    return WriteStemsError(context, 400, 0, "invalid-directory", directoryError);
                }

                break;
            default:
                return WriteStemsError(context, 400, 0, "action-not-supported", "action 只支持 download / verify / cancel / backend / gpu-install / gpu-cancel / set-mirrors / choose-directory / reset-directory");
        }

        // 动作完成后重新读一遍，前端不用再发一次 GET。
        return HandleStemModelsStatus(context);
    }

    /// <summary>在 UI 线程弹模型目录选择框；取消返回 null 且 error 为空。</summary>
    private static string? PickStemModelDirectory(out string error)
    {
        error = string.Empty;
        string? picked = null;
        try
        {
            var app = System.Windows.Application.Current;
            if (app is null)
            {
                error = "无法打开文件夹选择器：应用尚未就绪";
                return null;
            }

            app.Dispatcher.Invoke(() =>
            {
                var dialog = new Microsoft.Win32.OpenFolderDialog
                {
                    Title = "选择模型存放目录",
                    Multiselect = false,
                };
                var current = StemModelSettings.Directory;
                if (System.IO.Directory.Exists(current))
                {
                    dialog.InitialDirectory = current;
                }

                var owner = app.MainWindow;
                var result = owner is not null && owner.IsLoaded
                    ? dialog.ShowDialog(owner)
                    : dialog.ShowDialog();
                if (result == true && !string.IsNullOrWhiteSpace(dialog.FolderName))
                {
                    picked = dialog.FolderName;
                }
            });
        }
        catch (Exception exception)
        {
            error = "打开文件夹选择器失败：" + exception.Message;
            HostLog.Warn("[stems] directory picker failed: " + exception.Message);
        }

        return picked;
    }

    private static string SerializeStemModel(StemSeparationService stems)    {
        var status = stems.ModelStatus;
        // 这里回答的是「六轨模型是否就绪」：只认 6s，不能回退 legacy 4 轨。
        var ready = StemSeparationService.ModelExists(true);
        var buffer = new System.Buffers.ArrayBufferWriter<byte>(256);
        using (var writer = new System.Text.Json.Utf8JsonWriter(buffer))
        {
            writer.WriteStartObject();
            writer.WriteString("state", ready ? StemModelInstaller.Ready : status.State);
            writer.WriteBoolean("ready", ready);
            writer.WriteNumber("bytes", status.Bytes);
            writer.WriteNumber("total", status.TotalBytes);
            writer.WriteNumber("attempt", status.Attempt);
            if (status.Error.Length > 0)
            {
                writer.WriteString("message", status.Error);
            }

            writer.WriteString("downloadUrl", StemModelCatalog.Six.Urls().FirstOrDefault() ?? StemSeparationService.ModelDownloadUrl);
            writer.WriteString("sha256", StemSeparationService.ModelSha256);
            writer.WriteString("model", StemSeparationService.ModelFileName);
            writer.WriteNumber("stems", StemsContract.SixStemCount);
            writer.WriteEndObject();
        }

        return System.Text.Encoding.UTF8.GetString(buffer.WrittenSpan);
    }

    // Contract §3.2：只发已经算好并落盘的窗口；未就绪 404、busy 409、模型缺失 501。
    private async Task<int> HandleStemsAudioAsync(HttpListenerContext context)
    {
        if (!TryReadStemsRequest(context, out var request) || request is null)
        {
            return 400;
        }

        // 2 轨老值 vocals/instrumental 语义不变；4 轨有 drums/bass/other；6 轨再加 guitar/piano。
        var stem = (context.Request.QueryString["stem"] ?? "vocals").Trim().ToLowerInvariant();
        if (stem is not ("vocals" or "instrumental" or "drums" or "bass" or "other" or "guitar" or "piano"))
        {
            return WriteStemsError(
                context,
                400,
                request.Window,
                "bad-request",
                "stem 只支持 vocals、instrumental、drums、bass、other、guitar、piano");
        }

        // 请求里写的是 stems=2 却来取 4 轨专属分轨：这是契约冲突，不该取决于「磁盘上是否
        // 恰好有别人算过的 4 轨文件」。显式 409，让状态码与请求参数一致（可复现）。
        if (request.Stems < 4 && stem is "drums" or "bass" or "other")
        {
            return WriteStemsError(
                context,
                409,
                request.Window,
                "busy",
                $"stems={request.Stems} 只提供 vocals/instrumental；要 {stem} 请带 stems=4");
        }

        if (request.Stems < 6 && stem is "guitar" or "piano")
        {
            return WriteStemsError(
                context,
                409,
                request.Window,
                "busy",
                $"stems={request.Stems} 不提供 {stem}；要 6 轨请带 stems=6");
        }

        var stems = _stems;
        if (stems is null)
        {
            return WriteStemsError(context, 503, request.Window, "internal-error", "人声分离服务不可用");
        }

        try
        {
            var outcome = stems.ResolveAudio(request, stem);
            switch (outcome.State)
            {
                case StemsState.Ready:
                    var bytes = await File.ReadAllBytesAsync(outcome.Path, _shutdown.Token).ConfigureAwait(false);
                    WriteBinary(context, 200, bytes, "audio/wav");
                    return 200;
                case StemsState.Busy:
                    return WriteStemsJson(context, 409, StemsOutcome.Busy(request));
                case StemsState.ModelMissing:
                    return WriteStemsJson(context, 501, StemsOutcome.ModelMissing(request));
                case StemsState.Error when string.Equals(outcome.Code, "not-found", StringComparison.Ordinal):
                    WriteJson(context, 404, StemsJson.SerializeNotReady(request.Window, outcome.Message));
                    return 404;
                default:
                    return WriteStemsError(context, 500, request.Window, outcome.Code, outcome.Message);
            }
        }
        catch (FileNotFoundException)
        {
            // 缓存刚好被淘汰：当作未就绪，让页面重新走 /api/stems。
            WriteJson(context, 404, StemsJson.SerializeNotReady(request.Window, "该窗口尚未分离"));
            return 404;
        }
        catch (OperationCanceledException) when (_shutdown.IsCancellationRequested)
        {
            return WriteStemsError(context, 503, request.Window, "internal-error", "宿主正在关闭");
        }
        catch (Exception exception)
        {
            OnlineHttp.Error("api stems/audio failed", exception);
            return WriteStemsError(
                context,
                500,
                request.Window,
                "internal-error",
                "读取分离音轨失败：" + OnlineHttp.Describe(exception));
        }
    }

    /// <summary>
    /// /api/stems 与 /api/stems/audio 共用的参数解析；校验失败时已经写回 400 JSON。
    /// </summary>
    private bool TryReadStemsRequest(HttpListenerContext context, out StemsRequest? request)
    {
        request = null;
        var query = context.Request.QueryString;
        var source = (query["source"] ?? string.Empty).Trim().ToLowerInvariant();
        if (source.Length == 0)
        {
            WriteStemsError(context, 400, 0, "bad-request", "缺少 source 参数");
            return false;
        }

        string? trackId = null;
        string? rel = null;
        if (string.Equals(source, "local", StringComparison.Ordinal))
        {
            rel = (query["rel"] ?? string.Empty).Trim();
            if (rel.Length is 0 or > 1024)
            {
                WriteStemsError(context, 400, 0, "bad-request", "rel 参数非法");
                return false;
            }
        }
        else
        {
            trackId = (query["id"] ?? string.Empty).Trim();
            if (trackId.Length is 0 or > 200)
            {
                WriteStemsError(context, 400, 0, "bad-request", "id 参数非法");
                return false;
            }

            if (GetProvider(source) is null)
            {
                WriteStemsError(context, 404, 0, "not-found", "暂不支持该音乐平台");
                return false;
            }

            if (!IsValidTrackId(source, trackId))
            {
                WriteStemsError(context, 400, 0, "bad-request", "id 参数非法");
                return false;
            }
        }

        var windowText = query["window"];
        var window = 0;
        if (!string.IsNullOrWhiteSpace(windowText) &&
            (!int.TryParse(windowText, NumberStyles.Integer, CultureInfo.InvariantCulture, out window) ||
             window is < 0 or > 100_000))
        {
            WriteStemsError(context, 400, 0, "bad-request", "window 参数非法");
            return false;
        }

        var windowSecText = query["windowSec"];
        var windowSec = StemsContract.DefaultWindowSec;
        if (!string.IsNullOrWhiteSpace(windowSecText) &&
            (!int.TryParse(windowSecText, NumberStyles.Integer, CultureInfo.InvariantCulture, out windowSec) ||
             windowSec is < StemsContract.MinWindowSec or > StemsContract.MaxWindowSec))
        {
            WriteStemsError(context, 400, 0, "bad-request", "windowSec 只允许 10–30");
            return false;
        }

        // stems 只允许 2|4|6：2 是历史行为（vocals + inst），4 额外落 drums/bass/other，
        // 6 用 htdemucs_6s 再落 guitar/piano。单轨取值走 /api/stems/audio 的 stem 参数。
        var stemsText = query["stems"];
        var stemsCount = 2;
        if (!string.IsNullOrWhiteSpace(stemsText) &&
            (!int.TryParse(stemsText, NumberStyles.Integer, CultureInfo.InvariantCulture, out stemsCount) ||
             stemsCount is not (2 or 4 or 6)))
        {
            WriteStemsError(context, 400, 0, "bad-request", "stems 只允许 2、4 或 6");
            return false;
        }

        request = new StemsRequest
        {
            Source = source,
            TrackId = trackId,
            Rel = rel,
            Window = window,
            WindowSec = windowSec,
            Stems = stemsCount,
        };
        return true;
    }

    private static int MapStemsStatus(StemsOutcome outcome) => outcome.State switch
    {
        StemsState.Ready => 200,
        // 契约没写 computing 的状态码；同步实现里通常见不到它，按 200 处理最安全。
        StemsState.Computing => 200,
        StemsState.ModelMissing => 501,
        // 模型在按需下载：不是错误，给 202 让页面继续轮询（契约新增状态，旧客户端按非 200 处理）。
        StemsState.ModelDownloading => 202,
        StemsState.Busy => 503,
        _ => 500,
    };

    private static int WriteStemsJson(HttpListenerContext context, int status, StemsOutcome outcome)
    {
        WriteJson(context, status, StemsJson.Serialize(outcome));
        return status;
    }

    private static int WriteStemsError(
        HttpListenerContext context,
        int status,
        int window,
        string code,
        string message)
    {
        var outcome = new StemsOutcome
        {
            State = StemsState.Error,
            Window = window,
            Code = code,
            Message = message,
        };
        WriteJson(context, status, StemsJson.Serialize(outcome));
        return status;
    }

    private async Task<int> HandleHotPlaylistsAsync(HttpListenerContext context)
    {
        var query = context.Request.QueryString;
        var source = (query["source"] ?? "qq").Trim().ToLowerInvariant();
        if (source != AccountSources.Qq && source != AccountSources.Netease && source != AccountSources.Kugou)
        {
            return WriteError(context, 400, "bad-request", "热门歌单目前支持 QQ 音乐、网易云音乐与酷狗音乐");
        }

        var limit = 24;
        if (query["limit"] is { Length: > 0 } limitText &&
            (!int.TryParse(limitText, NumberStyles.Integer, CultureInfo.InvariantCulture, out limit) || limit is < 1 or > 60))
        {
            return WriteError(context, 400, "bad-request", "limit 参数必须在 1..60");
        }

        try
        {
            List<HotPlaylistItem> items;
            if (source == AccountSources.Netease)
            {
                var neteaseProvider = (NeteaseProvider)GetProvider(AccountSources.Netease)!;
                items = await neteaseProvider.GetHotPlaylistsAsync(limit, _shutdown.Token).ConfigureAwait(false);
            }
            else if (source == AccountSources.Kugou)
            {
                var kugouProvider = (KugouProvider)GetProvider(AccountSources.Kugou)!;
                items = await kugouProvider.GetHotPlaylistsAsync(limit, _shutdown.Token).ConfigureAwait(false);
            }
            else
            {
                var qqProvider = (QqProvider)GetProvider(AccountSources.Qq)!;
                items = await qqProvider.GetHotPlaylistsAsync(limit, _shutdown.Token).ConfigureAwait(false);
            }

            var playlists = items
                .Select(item => new
                {
                    source,
                    id = item.Id,
                    title = item.Title,
                    cover = BuildCoverUrl(source, item.ImageUrl),
                    count = item.ListenCount,
                    creator = item.Creator,
                })
                .ToList();
            WriteJson(context, 200, JsonSerializer.Serialize(new { source, playlists }));
            return 200;
        }
        catch (Exception exception) when (exception is not OperationCanceledException || !_shutdown.IsCancellationRequested)
        {
            OnlineHttp.Error("api playlists/hot failed", exception);
            return WriteError(context, 502, "upstream-error", "热门歌单拉取失败：" + OnlineHttp.Describe(exception));
        }
    }

    // ── 网易云「心动模式」──────────────────────────────────────────────────────
    private async Task<int> HandleNeteaseIntelligenceAsync(HttpListenerContext context)
    {
        var query = context.Request.QueryString;
        var playlistId = (query["playlist"] ?? string.Empty).Trim();
        var songId = (query["songId"] ?? string.Empty).Trim();
        if (playlistId.Length is 0 or > 20 || songId.Length is 0 or > 20 ||
            !playlistId.All(char.IsAsciiDigit) || !songId.All(char.IsAsciiDigit))
        {
            return WriteError(context, 400, "bad-request", "playlist / songId 必须是数字 id");
        }

        var count = 30;
        if (query["count"] is { Length: > 0 } countText &&
            (!int.TryParse(countText, NumberStyles.Integer, CultureInfo.InvariantCulture, out count) || count is < 1 or > 50))
        {
            return WriteError(context, 400, "bad-request", "count 参数必须在 1..50");
        }

        if (_accounts is null || !_accounts.IsLoggedIn(AccountSources.Netease))
        {
            return WriteError(context, 409, "login-required", "心动模式需要先在设置里登录网易云账号");
        }

        try
        {
            var provider = (NeteaseProvider)GetProvider(AccountSources.Netease)!;
            var tracks = await provider.GetIntelligenceAsync(playlistId, songId, count, _shutdown.Token).ConfigureAwait(false);
            if (tracks.Count == 0)
            {
                return WriteError(context, 502, "empty", "心动模式暂时没有返回歌曲，稍后再试");
            }

            var response = new SearchResponse
            {
                Source = "netease",
                Query = "intelligence",
                Tracks = tracks
                    .Select(ApplyCover)
                    .ToList(),
            };
            WriteJson(context, 200, JsonSerializer.Serialize(response, OnlineJsonContext.Default.SearchResponse));
            return 200;
        }
        catch (Exception exception) when (exception is not OperationCanceledException || !_shutdown.IsCancellationRequested)
        {
            OnlineHttp.Error("api netease/intelligence failed", exception);
            return WriteError(context, 502, "upstream-error", "心动模式拉取失败：" + OnlineHttp.Describe(exception));
        }
    }

    // ── Discover API v1（research/discover-api.md）──────────────────────────────
    // 全部只读；query 参数在这里校验，业务与上游解析在 DiscoverService 里，错误统一映射。
    private async Task<int> HandleDiscoverChartsAsync(HttpListenerContext context)
    {
        var source = (context.Request.QueryString["source"] ?? string.Empty).Trim().ToLowerInvariant();
        if (source.Length > 0 && source != AccountSources.Netease && source != AccountSources.Qq)
        {
            return WriteError(context, 400, "bad-request", "source 只支持 netease / qq");
        }

        return await RunDiscoverAsync(
                context,
                () => _discover.GetChartsAsync(source.Length == 0 ? null : source, _shutdown.Token),
                response => JsonSerializer.Serialize(response, DiscoverJsonContext.Default.DiscoverChartsResponse))
            .ConfigureAwait(false);
    }

    private async Task<int> HandleDiscoverChartAsync(HttpListenerContext context)
    {
        var query = context.Request.QueryString;
        var source = ReadSource(query["source"]);
        if (source.Length == 0)
        {
            return WriteError(context, 400, "bad-request", "source 只支持 netease / qq");
        }

        var id = (query["id"] ?? string.Empty).Trim();
        if (id.Length == 0)
        {
            return WriteError(context, 400, "bad-request", "缺少榜单 id");
        }

        if (!TryReadPage(context, out var offset, out var limit, 100, 300, out var pageError))
        {
            return WriteError(context, 400, "bad-request", pageError);
        }

        return await RunDiscoverAsync(
                context,
                () => _discover.GetChartAsync(source, id, offset, limit, _shutdown.Token),
                response => JsonSerializer.Serialize(response, DiscoverJsonContext.Default.DiscoverChartResponse))
            .ConfigureAwait(false);
    }

    private async Task<int> HandleDiscoverCatsAsync(HttpListenerContext context)
    {
        var source = ReadSource(context.Request.QueryString["source"]);
        if (source.Length == 0)
        {
            return WriteError(context, 400, "bad-request", "source 只支持 netease / qq");
        }

        return await RunDiscoverAsync(
                context,
                () => _discover.GetCatsAsync(source, _shutdown.Token),
                response => JsonSerializer.Serialize(response, DiscoverJsonContext.Default.DiscoverCatsResponse))
            .ConfigureAwait(false);
    }

    private async Task<int> HandleDiscoverPlaylistsAsync(HttpListenerContext context)
    {
        var query = context.Request.QueryString;
        var rawSource = (query["source"] ?? string.Empty).Trim();
        var source = ReadSource(rawSource);
        var isSoda = string.Equals(rawSource, AccountSources.Soda, StringComparison.Ordinal);
        if (source.Length == 0 && !isSoda)
        {
            return WriteError(context, 400, "bad-request", "source 只支持 netease / qq / soda");
        }

        var category = (query["cat"] ?? "全部").Trim();
        if (category.Length == 0)
        {
            category = "全部";
        }

        var order = (query["order"] ?? "hot").Trim().ToLowerInvariant();
        if (order is not ("hot" or "new"))
        {
            return WriteError(context, 400, "bad-request", "order 只支持 hot / new");
        }

        if (!TryReadPage(context, out var offset, out var limit, 30, 60, out var pageError))
        {
            return WriteError(context, 400, "bad-request", pageError);
        }

        if (isSoda)
        {
            // 汽水只有一批「为你推荐」歌单，没有分类与冷热排序；分类/排序参数忽略，分页在宿主侧切。
            return await RunDiscoverAsync(
                    context,
                    async () =>
                    {
                        if (GetProvider(AccountSources.Soda) is not SodaProvider sodaProvider)
                        {
                            throw new DiscoverException(503, "unavailable", "汽水音乐来源未注册");
                        }

                        var cards = await sodaProvider
                            .GetRecommendPlaylistsAsync(offset + limit, _shutdown.Token)
                            .ConfigureAwait(false);
                        return MapSodaRecommendPlaylists(offset, limit, cards);
                    },
                    response => JsonSerializer.Serialize(response, DiscoverJsonContext.Default.DiscoverPlaylistsResponse))
                .ConfigureAwait(false);
        }

        return await RunDiscoverAsync(
                context,
                () => _discover.GetPlaylistsAsync(source, category, order, offset, limit, _shutdown.Token),
                response => JsonSerializer.Serialize(response, DiscoverJsonContext.Default.DiscoverPlaylistsResponse))
            .ConfigureAwait(false);
    }

    /// <summary>
    /// 汽水推荐歌单 → 发现页歌单卡片。分页在宿主侧切（上游一次给一批，没有 cursor），
    /// 抽成静态方法好让 SodaProbe 不启 HTTP 也能验字段与翻页。
    /// </summary>
    internal static DiscoverPlaylistsResponse MapSodaRecommendPlaylists(
        int offset,
        int limit,
        IReadOnlyList<SodaProvider.SodaPlaylistCard> cards)
    {
        return new DiscoverPlaylistsResponse
        {
            Source = AccountSources.Soda,
            Cat = "推荐歌单",
            HasMore = false,
            Playlists = cards
                .Skip(offset)
                .Take(limit)
                .Select(card => new PlaylistCard
                {
                    Source = AccountSources.Soda,
                    Id = card.Id,
                    Title = card.Title,
                    Cover = card.Cover,
                    Count = card.Count,
                    Creator = string.Empty,
                })
                .ToList(),
        };
    }

    private async Task<int> HandleDiscoverRecommendPlaylistsAsync(HttpListenerContext context)
    {
        var rawSource = (context.Request.QueryString["source"] ?? string.Empty).Trim().ToLowerInvariant();

        // 汽水音乐的「推荐歌单」是它首页的 discover/mix 流，匿名可拉，不依赖 discover/me。
        if (string.Equals(rawSource, AccountSources.Soda, StringComparison.Ordinal))
        {
            if (!TryReadPage(context, out var sodaOffset, out var sodaLimit, 12, 30, out var sodaPageError))
            {
                return WriteError(context, 400, "bad-request", sodaPageError);
            }

            return await RunDiscoverAsync(
                    context,
                    async () =>
                    {
                        if (GetProvider(AccountSources.Soda) is not SodaProvider sodaProvider)
                        {
                            throw new DiscoverException(503, "unavailable", "汽水音乐来源未注册");
                        }

                        var cards = await sodaProvider
                            .GetRecommendPlaylistsAsync(sodaOffset + sodaLimit, _shutdown.Token)
                            .ConfigureAwait(false);

                        return MapSodaRecommendPlaylists(sodaOffset, sodaLimit, cards);
                    },
                    response => JsonSerializer.Serialize(response, DiscoverJsonContext.Default.DiscoverPlaylistsResponse))
                .ConfigureAwait(false);
        }

        var source = ReadSource(context.Request.QueryString["source"]);
        if (source.Length == 0)
        {
            return WriteError(context, 400, "bad-request", "source 只支持 netease / qq / soda");
        }

        if (!TryReadPage(context, out var offset, out var limit, 12, 30, out var pageError))
        {
            return WriteError(context, 400, "bad-request", pageError);
        }

        return await RunDiscoverAsync(
                context,
                () => _discover.GetRecommendPlaylistsAsync(source, offset, limit, _shutdown.Token),
                response => JsonSerializer.Serialize(response, DiscoverJsonContext.Default.DiscoverPlaylistsResponse))
            .ConfigureAwait(false);
    }

    private async Task<int> HandleDiscoverRadioAsync(HttpListenerContext context)
    {
        var loginRequired = RequireNeteaseLogin(context);
        if (loginRequired is not null)
        {
            return loginRequired.Value;
        }

        var count = 12;
        var countText = context.Request.QueryString["count"];
        if (countText is { Length: > 0 } &&
            (!int.TryParse(countText, NumberStyles.Integer, CultureInfo.InvariantCulture, out count) || count is < 1 or > 50))
        {
            return WriteError(context, 400, "bad-request", "count 参数必须在 1..50");
        }

        return await RunDiscoverAsync(
                context,
                () => _discover.GetRadioAsync(count, _shutdown.Token),
                response => JsonSerializer.Serialize(response, DiscoverJsonContext.Default.DiscoverRadioResponse))
            .ConfigureAwait(false);
    }

    private async Task<int> HandleDiscoverArtistAsync(HttpListenerContext context)
    {
        var query = context.Request.QueryString;
        var source = ReadSource(query["source"]);
        if (source.Length == 0)
        {
            return WriteError(context, 400, "bad-request", "source 只支持 netease / qq");
        }

        var id = (query["id"] ?? string.Empty).Trim();
        if (id.Length == 0)
        {
            return WriteError(context, 400, "bad-request", "缺少歌手 id");
        }

        var limit = 50;
        var limitText = query["limit"];
        if (limitText is { Length: > 0 } &&
            (!int.TryParse(limitText, NumberStyles.Integer, CultureInfo.InvariantCulture, out limit) || limit is < 1 or > 100))
        {
            return WriteError(context, 400, "bad-request", "limit 参数必须在 1..100");
        }

        return await RunDiscoverAsync(
                context,
                () => _discover.GetArtistAsync(source, id, limit, _shutdown.Token),
                response => JsonSerializer.Serialize(response, DiscoverJsonContext.Default.DiscoverArtistResponse))
            .ConfigureAwait(false);
    }

    private async Task<int> HandleDiscoverAlbumAsync(HttpListenerContext context)
    {
        var query = context.Request.QueryString;
        var source = ReadSource(query["source"]);
        if (source.Length == 0)
        {
            return WriteError(context, 400, "bad-request", "source 只支持 netease / qq");
        }

        var id = (query["id"] ?? string.Empty).Trim();
        if (id.Length == 0)
        {
            return WriteError(context, 400, "bad-request", "缺少专辑 id");
        }

        return await RunDiscoverAsync(
                context,
                () => _discover.GetAlbumAsync(source, id, _shutdown.Token),
                response => JsonSerializer.Serialize(response, DiscoverJsonContext.Default.DiscoverAlbumResponse))
            .ConfigureAwait(false);
    }

    private async Task<int> HandleDiscoverCommentsAsync(HttpListenerContext context)
    {
        var query = context.Request.QueryString;
        var source = (query["source"] ?? string.Empty).Trim().ToLowerInvariant();
        if (source is not (AccountSources.Netease or AccountSources.Qq or AccountSources.Kugou))
        {
            return WriteError(context, 400, "bad-request", "source 只支持 netease / qq / kugou");
        }

        var id = (query["id"] ?? string.Empty).Trim();
        if (id.Length == 0)
        {
            return WriteError(context, 400, "bad-request", "缺少歌曲 id");
        }

        if (!TryReadPage(context, out var offset, out var limit, 30, 100, out var pageError))
        {
            return WriteError(context, 400, "bad-request", pageError);
        }

        return await RunDiscoverAsync(
                context,
                () => _discover.GetCommentsAsync(source, id, offset, limit, _shutdown.Token),
                response => JsonSerializer.Serialize(response, DiscoverJsonContext.Default.DiscoverCommentsResponse))
            .ConfigureAwait(false);
    }

    private async Task<int> HandleDiscoverPodcastsAsync(HttpListenerContext context)
    {
        var loginRequired = RequireNeteaseLogin(context);
        if (loginRequired is not null)
        {
            return loginRequired.Value;
        }

        var limit = 12;
        var limitText = context.Request.QueryString["limit"];
        if (limitText is { Length: > 0 } &&
            (!int.TryParse(limitText, NumberStyles.Integer, CultureInfo.InvariantCulture, out limit) || limit is < 1 or > 40))
        {
            return WriteError(context, 400, "bad-request", "limit 参数必须在 1..40");
        }

        return await RunDiscoverAsync(
                context,
                () => _discover.GetPodcastsAsync(limit, _shutdown.Token),
                response => JsonSerializer.Serialize(response, DiscoverJsonContext.Default.DiscoverPodcastsResponse))
            .ConfigureAwait(false);
    }

    private async Task<int> HandleDiscoverProgramAsync(HttpListenerContext context)
    {
        var loginRequired = RequireNeteaseLogin(context);
        if (loginRequired is not null)
        {
            return loginRequired.Value;
        }

        var id = (context.Request.QueryString["id"] ?? string.Empty).Trim();
        if (id.Length == 0)
        {
            return WriteError(context, 400, "bad-request", "缺少节目 id");
        }

        return await RunDiscoverAsync(
                context,
                () => _discover.GetProgramAsync(id, _shutdown.Token),
                response => JsonSerializer.Serialize(response, DiscoverJsonContext.Default.DiscoverProgramDetailResponse))
            .ConfigureAwait(false);
    }

    private async Task<int> HandleDiscoverCloudAsync(HttpListenerContext context)
    {
        var loginRequired = RequireNeteaseLogin(context);
        if (loginRequired is not null)
        {
            return loginRequired.Value;
        }

        if (!TryReadPage(context, out var offset, out var limit, 50, 200, out var pageError))
        {
            return WriteError(context, 400, "bad-request", pageError);
        }

        return await RunDiscoverAsync(
                context,
                () => _discover.GetCloudAsync(offset, limit, _shutdown.Token),
                response => JsonSerializer.Serialize(response, DiscoverJsonContext.Default.DiscoverCloudResponse))
            .ConfigureAwait(false);
    }

    private async Task<int> HandleDiscoverCollectionsAsync(HttpListenerContext context)
    {
        var query = context.Request.QueryString;
        var source = ReadSource(query["source"]);
        if (source.Length == 0)
        {
            return WriteError(context, 400, "bad-request", "source 只支持 netease / qq");
        }

        var loginRequired = source == "qq" ? RequireQqLogin(context) : RequireNeteaseLogin(context);
        if (loginRequired is not null)
        {
            return loginRequired.Value;
        }

        var kind = (query["kind"] ?? string.Empty).Trim().ToLowerInvariant();
        if (kind is not ("artist" or "album" or "mv" or "playlist"))
        {
            return WriteError(context, 400, "bad-request", "kind 只支持 artist / album / mv / playlist");
        }

        if (!TryReadPage(context, out var offset, out var limit, 30, 100, out var pageError))
        {
            return WriteError(context, 400, "bad-request", pageError);
        }

        return await RunDiscoverAsync(
                context,
                () => _discover.GetCollectionsAsync(source, kind, offset, limit, _shutdown.Token),
                response => JsonSerializer.Serialize(response, DiscoverJsonContext.Default.DiscoverCollectionsResponse))
            .ConfigureAwait(false);
    }

    private async Task<int> HandleDiscoverSongAsync(HttpListenerContext context)
    {
        var query = context.Request.QueryString;
        var source = ReadSource(query["source"]);
        if (source.Length == 0)
        {
            return WriteError(context, 400, "bad-request", "source 只支持 netease / qq");
        }

        var id = (query["id"] ?? string.Empty).Trim();
        if (id.Length == 0)
        {
            return WriteError(context, 400, "bad-request", "缺少歌曲 id");
        }

        return await RunDiscoverAsync(
                context,
                () => _discover.GetSongInfoAsync(source, id, _shutdown.Token),
                response => JsonSerializer.Serialize(response, DiscoverJsonContext.Default.DiscoverSongResponse))
            .ConfigureAwait(false);
    }

    private static string ReadSource(string? raw)
    {
        var source = (raw ?? string.Empty).Trim().ToLowerInvariant();
        return source is AccountSources.Netease or AccountSources.Qq ? source : string.Empty;
    }

    private static bool TryReadPage(
        HttpListenerContext context,
        out int offset,
        out int limit,
        int defaultLimit,
        int maxLimit,
        out string message)
    {
        var query = context.Request.QueryString;
        offset = 0;
        limit = defaultLimit;
        message = string.Empty;
        var offsetText = query["offset"];
        if (offsetText is { Length: > 0 } &&
            (!int.TryParse(offsetText, NumberStyles.Integer, CultureInfo.InvariantCulture, out offset) || offset is < 0 or > 100000))
        {
            message = "offset 必须是非负整数";
            return false;
        }

        var limitText = query["limit"];
        if (limitText is { Length: > 0 } &&
            (!int.TryParse(limitText, NumberStyles.Integer, CultureInfo.InvariantCulture, out limit) || limit is < 1 || limit > maxLimit))
        {
            message = $"limit 参数必须在 1..{maxLimit}";
            return false;
        }

        return true;
    }

    private int? RequireNeteaseLogin(HttpListenerContext context)
    {
        if (_accounts is not null && _accounts.IsLoggedIn(AccountSources.Netease))
        {
            return null;
        }

        return WriteError(context, 401, "login-required", "需要先登录网易云音乐");
    }

    private int? RequireQqLogin(HttpListenerContext context)
    {
        if (_accounts is not null && _accounts.IsLoggedIn(AccountSources.Qq))
        {
            return null;
        }

        return WriteError(context, 401, "login-required", "需要先登录 QQ 音乐");
    }

    private async Task<int> RunDiscoverAsync<T>(
        HttpListenerContext context,
        Func<Task<T>> action,
        Func<T, string> serialize)
    {
        try
        {
            var response = await action().ConfigureAwait(false);
            WriteJson(context, 200, serialize(response));
            return 200;
        }
        catch (DiscoverException exception)
        {
            return WriteError(context, exception.Status, exception.Code, exception.Message);
        }
        catch (OperationCanceledException) when (_shutdown.IsCancellationRequested)
        {
            return WriteError(context, 503, "shutting-down", "宿主正在关闭");
        }
        catch (Exception exception)
        {
            OnlineHttp.Error("discover request failed", exception);
            return WriteError(context, 502, "upstream-failed", "上游接口请求失败：" + OnlineHttp.Describe(exception));
        }
    }

    private async Task<int> HandleSearchAsync(HttpListenerContext context)
    {
        var query = context.Request.QueryString;
        var source = (query["source"] ?? string.Empty).Trim();
        var provider = GetProvider(source);
        if (provider is null)
        {
            return WriteError(context, 400, "bad-request", "暂不支持该音乐平台");
        }

        var searchText = (query["q"] ?? string.Empty).Trim();
        if (searchText.Length is 0 or > 100)
        {
            return WriteError(context, 400, "bad-request", "q 参数长度必须在 1..100");
        }

        var limit = 20;
        if (query["limit"] is { Length: > 0 } limitText &&
            (!int.TryParse(limitText, NumberStyles.Integer, CultureInfo.InvariantCulture, out limit) || limit is < 1 or > 50))
        {
            return WriteError(context, 400, "bad-request", "limit 参数必须在 1..50");
        }

        var stopwatch = Stopwatch.StartNew();
        try
        {
            var tracks = await provider.SearchAsync(searchText, limit, _shutdown.Token).ConfigureAwait(false);
            var response = new SearchResponse
            {
                Source = provider.Name,
                Query = searchText,
                Tracks = tracks
                    .Select(ApplyCover)
                    .ToList(),
                TookMs = stopwatch.ElapsedMilliseconds,
            };
            WriteJson(context, 200, JsonSerializer.Serialize(response, OnlineJsonContext.Default.SearchResponse));
            return 200;
        }
        catch (Exception exception) when (exception is not OperationCanceledException || !_shutdown.IsCancellationRequested)
        {
            OnlineHttp.Error($"api search failed source={provider.Name} q={searchText}", exception);
            // 平台名从目录取，别把汽水/酷狗的失败说成「QQ 音乐」；上游自带的说明（比如缺 node、
            // 找不到 bdms.node）对用户可操作，直接带出来。
            var searchLabel = MusicSourceCatalog.Find(provider.Name)?.Label ?? provider.Name;
            var searchReason = exception is OnlineUpstreamException upstream ? upstream.Message : string.Empty;
            return WriteError(
                context,
                502,
                "upstream-failed",
                searchReason.Length > 0
                    ? $"{searchLabel}搜索失败：{searchReason}"
                    : $"{searchLabel}搜索失败，请稍后重试");
        }
    }

    private async Task<int> HandleLyricAsync(HttpListenerContext context)
    {
        var query = context.Request.QueryString;
        var source = (query["source"] ?? string.Empty).Trim();
        var provider = GetProvider(source);
        if (provider is null)
        {
            return WriteError(context, 400, "bad-request", "暂不支持该音乐平台");
        }

        var id = (query["id"] ?? string.Empty).Trim();
        if (!IsValidTrackId(provider.Name, id))
        {
            return WriteError(context, 400, "bad-request", "id 参数非法");
        }

        // amll=1 强制只取 AMLL 的逐字轨，供歌词来源切换使用。解析要放在取缓存之前：
        // 两种模式的返回内容不同（是否合并 AMLL 逐字轨），不能共用同一个缓存键。
        var forceAmll = string.Equals(query["amll"], "1", StringComparison.Ordinal);
        var cacheKey = $"{provider.Name}|{id}|{(forceAmll ? "amll" : "auto")}";

        try
        {
            // 单飞 + 30 分钟缓存：两个歌词窗口同时请求同一首只打一次上游；
            // 重复播放同一首也不再吃 1–5 s 的网络延迟。
            if (LyricCache.IsMissing(cacheKey))
            {
                OnlineHttp.Info($"api lyric negative-hit source={provider.Name} id={id}");
                return WriteError(context, 404, "lyric-missing", "这首歌没有逐字歌词");
            }

            var (task, cached) = LyricCache.GetOrAdd(cacheKey, () => ResolveLyricAsync(provider, id, forceAmll));
            if (cached)
            {
                OnlineHttp.Info($"api lyric cache hit source={provider.Name} entries={LyricCache.Count}");
            }

            var lyric = await task
                .WaitAsync(LyricTimeout + TimeSpan.FromSeconds(5), _shutdown.Token)
                .ConfigureAwait(false);

            var response = new LyricResponse
            {
                Source = provider.Name,
                Id = id,
                Lrc = lyric.Lrc,
                Translation = lyric.Translation,
                HasTranslation = !string.IsNullOrWhiteSpace(lyric.Translation),
                Yrc = lyric.Yrc,
                HasYrc = !string.IsNullOrWhiteSpace(lyric.Yrc),
                Qrc = lyric.Qrc,
                HasQrc = !string.IsNullOrWhiteSpace(lyric.Qrc),
                QrcText = lyric.QrcText,
                HasQrcText = !string.IsNullOrWhiteSpace(lyric.QrcText),
            };
            WriteJson(context, 200, JsonSerializer.Serialize(response, OnlineJsonContext.Default.LyricResponse));
            return 200;
        }
        catch (LyricUnavailableException)
        {
            // 「这首歌在 AMLL 库里确实没有」是确定结论：写负缓存（10 min），
            // 否则每次切到这首都要重新打一遍 GitHub。
            LyricCache.MarkMissing(cacheKey);
            return WriteError(context, 404, "lyric-missing", "AMLL TTML DB 里没有这首歌的逐字歌词");
        }
        catch (OperationCanceledException) when (!_shutdown.IsCancellationRequested)
        {
            // 上游超时：不能把「超时」缓存成「没歌词」，下次点开要能重试。
            LyricCache.Forget(cacheKey);
            OnlineHttp.Warn($"api lyric timeout source={provider.Name} id={id}");
            return WriteError(context, 504, "upstream-timeout", "歌词获取超时，请稍后重试");
        }
        catch (Exception exception) when (exception is not OperationCanceledException || !_shutdown.IsCancellationRequested)
        {
            LyricCache.Forget(cacheKey);
            OnlineHttp.Error($"api lyric failed source={provider.Name} id={id}", exception);
            return WriteError(context, 502, "upstream-failed", "歌词获取失败，请稍后重试");
        }
    }

    /// <summary>平台没有逐字轨 → 用 AMLL TTML DB 的 .yrc 兜底（同格式，前端可直接解析）。</summary>
    private async Task<LyricData> ResolveLyricAsync(IOnlineMusicProvider provider, string id, bool forceAmll)
    {
        // 共享任务的生命周期只跟进程（_shutdown）绑定，不跟某一个请求绑定：
        // 否则第一个请求断开（切歌/关面板）会把第二个等待者一起取消。
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(_shutdown.Token);
        timeout.CancelAfter(LyricTimeout);

        var lyric = await provider.GetLyricAsync(id, timeout.Token).ConfigureAwait(false);
        if (!forceAmll &&
            (string.IsNullOrWhiteSpace(lyric.Yrc) &&
             string.IsNullOrWhiteSpace(lyric.QrcText) &&
             string.IsNullOrWhiteSpace(lyric.Qrc)))
        {
            var amllYrc = await TryFetchAmllAsync(provider.Name, id, timeout.Token).ConfigureAwait(false);
            if (!string.IsNullOrWhiteSpace(amllYrc))
            {
                lyric = new LyricData { Lrc = lyric.Lrc, Translation = lyric.Translation, Yrc = amllYrc };
            }

            return lyric;
        }

        if (!forceAmll)
        {
            return lyric;
        }

        // 强制 AMLL：平台那份逐字轨不用，只认 AMLL 的结果（这里超时就是真失败，不回退）。
        var forced = await AmllLyrics.FetchYrcAsync(provider.Name, id, timeout.Token).ConfigureAwait(false);
        if (string.IsNullOrWhiteSpace(forced))
        {
            throw new LyricUnavailableException();
        }

        return new LyricData { Lrc = lyric.Lrc, Translation = lyric.Translation, Yrc = forced };
    }

    /// <summary>带着独立小预算去问 AMLL；超时/取消都当「没有逐字兜底」，不抛给调用方。</summary>
    private static async Task<string> TryFetchAmllAsync(string providerName, string id, CancellationToken outer)
    {
        using var budget = CancellationTokenSource.CreateLinkedTokenSource(outer);
        budget.CancelAfter(AmllTimeout);
        try
        {
            return await AmllLyrics.FetchYrcAsync(providerName, id, budget.Token).ConfigureAwait(false) ?? string.Empty;
        }
        catch (OperationCanceledException) when (!outer.IsCancellationRequested)
        {
            OnlineHttp.Info($"api lyric amll timeout source={providerName} id={id} budget={AmllTimeout.TotalSeconds:0.#}s");
            return string.Empty;
        }
    }

    private static string NormalizeQuality(string? value)
    {
        var trimmed = (value ?? string.Empty).Trim().ToLowerInvariant();
        return trimmed is "standard" or "high" or "lossless" ? trimmed : "high";
    }

    /// <summary>实验来源「无名音乐」的本地缓存统计/清空（设置页用）。</summary>
    private int WriteMvmp3CacheStat(HttpListenerContext context)
    {
        var (count, bytes) = Mvmp3Cache.Stat();
        // D-36：用序列化器生成 JSON，避免手工拼路径时转义不全。
        WriteJson(context, 200, JsonSerializer.Serialize(new { count, bytes, dir = Mvmp3Cache.Dir }));
        return 200;
    }

    private int ClearMvmp3Cache(HttpListenerContext context)
    {
        Mvmp3Cache.Clear();
        var (count, bytes) = Mvmp3Cache.Stat();
        WriteJson(context, 200, JsonSerializer.Serialize(new { count, bytes }));
        return 200;
    }

    /// <summary>播放「无名音乐」的本地缓存文件（支持 Range，供进度条拖动/断点）。</summary>
    /// <summary>缓存文件的真实类型：汽水音乐解出来是 MP4/M4A（AAC 或 FLAC-in-MP4），无名音乐是 mp3。</summary>
    private static string AudioContentType(string path) => Path.GetExtension(path).ToLowerInvariant() switch
    {
        ".m4a" or ".mp4" => "audio/mp4",
        ".flac" => "audio/flac",
        ".aac" => "audio/aac",
        _ => "audio/mpeg",
    };

    private async Task<int> ServeCachedAudioAsync(HttpListenerContext context, string path)
    {
        FileStream file;
        try
        {
            file = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read, 81920, true);
        }
        catch (Exception exception)
        {
            OnlineHttp.Error($"cache open failed {path}", exception);
            return WriteError(context, 500, "cache-failed", "读取本地缓存失败");
        }

        await using (file)
        {
            var length = file.Length;
            long start = 0;
            long end = length - 1;
            var partial = false;
            var response416 = false;
            var range = context.Request.Headers["Range"];
            if (!string.IsNullOrEmpty(range) && range.StartsWith("bytes=", StringComparison.OrdinalIgnoreCase))
            {
                var spec = range[6..].Split(',')[0].Trim();
                var dash = spec.IndexOf('-');
                var satisfiable = false;
                if (dash >= 0)
                {
                    var startText = spec[..dash].Trim();
                    var endText = spec[(dash + 1)..].Trim();
                    if (startText.Length == 0)
                    {
                        // "bytes=-N"：末尾 N 字节。N<=0 或 N>length 都不是可满足的请求，
                        // 以前会走 suffix=0 → start=length → 越界读，最后 500。
                        if (long.TryParse(endText, out var suffix) && suffix > 0 && length > 0)
                        {
                            start = Math.Max(0, length - suffix);
                            satisfiable = true;
                        }
                    }
                    else if (long.TryParse(startText, out var parsedStart))
                    {
                        if (parsedStart < 0 || (length > 0 && parsedStart >= length))
                        {
                            // 起点越过文件末尾：必须是 416，否则播放器会当成「读到了空数据」。
                            response416 = true;
                        }
                        else
                        {
                            start = parsedStart;
                            end = length - 1;
                            if (endText.Length > 0 && long.TryParse(endText, out var parsedEnd))
                            {
                                if (parsedEnd < parsedStart)
                                {
                                    response416 = true;
                                }
                                else
                                {
                                    end = Math.Min(parsedEnd, length - 1);
                                }
                            }

                            satisfiable = !response416;
                        }
                    }
                }

                if (response416)
                {
                    context.Response.StatusCode = 416;
                    context.Response.Headers["Content-Range"] = $"bytes */{length}";
                    context.Response.ContentLength64 = 0;
                    await context.Response.OutputStream.FlushAsync(_shutdown.Token).ConfigureAwait(false);
                    return 416;
                }

                if (satisfiable)
                {
                    partial = true;
                }
            }

            var count = Math.Max(0, end - start + 1);
            var response = context.Response;
            response.ContentType = AudioContentType(path);
            response.Headers["Accept-Ranges"] = "bytes";
            response.Headers["X-Zilux2-Cache"] = "hit";
            response.StatusCode = partial ? 206 : 200;
            if (partial)
            {
                response.Headers["Content-Range"] = $"bytes {start}-{end}/{length}";
            }

            response.ContentLength64 = count;
            try
            {
                if (start > 0)
                {
                    file.Seek(start, SeekOrigin.Begin);
                }

                var buffer = ArrayPool<byte>.Shared.Rent(StreamBufferSize);
                try
                {
                    var remaining = count;
                    var output = response.OutputStream;
                    while (remaining > 0)
                    {
                        var read = await file
                            .ReadAsync(buffer.AsMemory(0, (int)Math.Min(buffer.Length, remaining)), _shutdown.Token)
                            .ConfigureAwait(false);
                        if (read <= 0)
                        {
                            break;
                        }

                        await output.WriteAsync(buffer.AsMemory(0, read), _shutdown.Token).ConfigureAwait(false);
                        remaining -= read;
                    }

                    await output.FlushAsync(_shutdown.Token).ConfigureAwait(false);
                }
                finally
                {
                    ArrayPool<byte>.Shared.Return(buffer);
                }
            }
            catch (Exception exception) when (exception is IOException or HttpListenerException or ObjectDisposedException or OperationCanceledException)
            {
                OnlineHttp.Warn($"cache aborted {Path.GetFileName(path)}: {exception.GetType().Name}");
            }

            OnlineHttp.Info($"GET stream cached bytes={count} file={Path.GetFileName(path)}");
            return response.StatusCode;
        }
    }

    private async Task<int> HandleStreamAsync(HttpListenerContext context)
    {
        var query = context.Request.QueryString;
        var source = (query["source"] ?? string.Empty).Trim();
        var provider = GetProvider(source);
        if (provider is null)
        {
            return WriteError(context, 400, "bad-request", "暂不支持该音乐平台");
        }

        var id = (query["id"] ?? string.Empty).Trim();
        if (!IsValidTrackId(provider.Name, id))
        {
            return WriteError(context, 400, "bad-request", "id 参数非法");
        }

        // 「无名音乐」播过的歌会自动存到本地；有缓存时直接读本地文件，断网/站点失效也能放。
        if (string.Equals(provider.Name, "mvmp3", StringComparison.OrdinalIgnoreCase)
            && Mvmp3Cache.TryGet(id, out var cachedPath))
        {
            return await ServeCachedAudioAsync(context, cachedPath).ConfigureAwait(false);
        }

        // 汽水音乐：上游是 CENC-AES-CTR 加密 MP4，不能在字节流上边传边解；
        // 先在本地解好（整曲下载 + 解密 + 重写 moov）再按 Range 服务。见 SodaAudioCache/SodaCenc。
        if (provider is SodaProvider sodaProvider)
        {
            var sodaQuality = NormalizeQuality(query["quality"]);
            var sodaPath = SodaAudioCache.TryGetPath(id, sodaQuality);
            if (sodaPath is null)
            {
                using var build = CancellationTokenSource.CreateLinkedTokenSource(_shutdown.Token);
                build.CancelAfter(SodaBuildTimeout);
                sodaPath = await SodaAudioCache.EnsureAsync(sodaProvider, id, sodaQuality, build.Token).ConfigureAwait(false);
            }

            if (sodaPath is null)
            {
                return WriteError(context, 502, "upstream-failed", "汽水音乐：音频下载或解密失败，请稍后重试");
            }

            OnlineHttp.Info($"GET stream source=soda local bytes={new FileInfo(sodaPath).Length}");
            return await ServeCachedAudioAsync(context, sodaPath).ConfigureAwait(false);
        }

        StreamResolution resolution;
        try
        {
            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(_shutdown.Token);
            timeout.CancelAfter(ResolveTimeout);
            resolution = query["encrypted"] == "1"
                ? await provider
                    .ResolveEncryptedStreamAsync(id, NormalizeQuality(query["quality"]), timeout.Token)
                    .ConfigureAwait(false)
                    ?? await provider
                        .ResolveStreamAsync(id, NormalizeQuality(query["quality"]), timeout.Token)
                        .ConfigureAwait(false)
                : await provider
                    .ResolveStreamAsync(id, NormalizeQuality(query["quality"]), timeout.Token)
                    .ConfigureAwait(false);
        }
        catch (Exception exception) when (exception is not OperationCanceledException || !_shutdown.IsCancellationRequested)
        {
            OnlineHttp.Error($"stream resolve failed source={source} id={id}", exception);
            return WriteError(context, 502, "upstream-failed", "获取播放地址失败，请稍后重试");
        }

        if (!resolution.IsPlayable)
        {
            return WriteError(context, 403, "not-playable", resolution.NotPlayableMessage);
        }

        var upstreamRequest = OnlineHttp.NewRequest(HttpMethod.Get, resolution.Url, null);
        foreach (var header in resolution.Headers)
        {
            upstreamRequest.Headers.TryAddWithoutValidation(header.Key, header.Value);
        }

        // Contract §1: Range passthrough makes seeking work; the host never buffers whole songs.
        var range = context.Request.Headers["Range"];
        if (!string.IsNullOrEmpty(range))
        {
            upstreamRequest.Headers.TryAddWithoutValidation("Range", range);
        }

        // 「无名音乐」：播放走流的同时在后台整首下载落盘（与播放解耦，可断点续传）。
        var isMvmp3Source = string.Equals(provider.Name, "mvmp3", StringComparison.OrdinalIgnoreCase);
        if (isMvmp3Source)
        {
            Mvmp3Cache.WriteMeta(id, (query["title"] ?? string.Empty).Trim(), (query["artist"] ?? string.Empty).Trim());
            if (!Mvmp3Cache.TryGet(id, out _))
            {
                Mvmp3Cache.Prefetch(id, resolution.Url, resolution.Headers);
            }
        }

        var stopwatch = Stopwatch.StartNew();
        using var connectTimeout = CancellationTokenSource.CreateLinkedTokenSource(_shutdown.Token);
        connectTimeout.CancelAfter(StreamConnectTimeout);

        HttpResponseMessage upstream;
        try
        {
            using (upstreamRequest)
            {
                upstream = await OnlineHttp.Client
                    .SendAsync(upstreamRequest, HttpCompletionOption.ResponseHeadersRead, connectTimeout.Token)
                    .ConfigureAwait(false);
            }
        }
        catch (Exception exception) when (exception is not OperationCanceledException || !_shutdown.IsCancellationRequested)
        {
            OnlineHttp.Error($"stream connect failed source={source} id={id}", exception);
            return WriteError(context, 502, "upstream-failed", "音频源连接失败，请稍后重试");
        }

        // Headers are in; the body may stream for minutes, so the connect timeout must not fire.
        connectTimeout.CancelAfter(Timeout.InfiniteTimeSpan);

        using (upstream)
        {
            var upstreamStatus = (int)upstream.StatusCode;
            if (upstreamStatus is not (200 or 206))
            {
                OnlineHttp.Error($"stream upstream status={upstreamStatus} source={source} id={id}");
                return WriteError(context, 502, "upstream-failed", "音频源返回错误，请稍后重试");
            }

            var response = context.Response;
            response.StatusCode = upstreamStatus;
            var contentType = upstream.Content.Headers.ContentType?.ToString();
            response.ContentType = string.IsNullOrEmpty(contentType) ? "application/octet-stream" : contentType;
            var contentLength = upstream.Content.Headers.ContentLength;
            if (contentLength.HasValue)
            {
                response.ContentLength64 = contentLength.Value;
            }

            var contentRange = upstream.Content.Headers.ContentRange?.ToString();
            if (!string.IsNullOrEmpty(contentRange))
            {
                response.Headers["Content-Range"] = contentRange;
            }

            response.Headers["Accept-Ranges"] = "bytes";

            // QQ QMC2 加密档（.mgg/.mflac/.mmp4）：上游字节流按 Range 起点偏移边下边解。
            var decoder = string.IsNullOrWhiteSpace(resolution.EncryptionKey)
                ? null
                : Enum.TryParse<Zilux2.Online.Qq.QmcMode>(resolution.EncryptionMode, out var mode)
                    ? Zilux2.Online.Qq.QmcDecoder.TryCreate(resolution.EncryptionKey, mode)
                    : null;
            if (decoder is not null)
            {
                var formatType = resolution.Format?.Trim().TrimStart('.').ToLowerInvariant() switch
                {
                    "flac" => "audio/flac",
                    "ogg" => "audio/ogg",
                    "m4a" or "mp4" => "audio/mp4",
                    "mp3" => "audio/mpeg",
                    _ => null,
                };
                if (formatType is not null)
                {
                    response.ContentType = formatType;
                }

                OnlineHttp.Info(
                    $"GET stream decrypt source={source} id={id} mode={decoder.Mode} start={upstream.Content.Headers.ContentRange?.From ?? 0}");
            }

            var decryptOffset = decoder is null ? 0 : upstream.Content.Headers.ContentRange?.From ?? 0;

            var buffer = ArrayPool<byte>.Shared.Rent(StreamBufferSize);
            var bytesCopied = 0L;
            try
            {
                await using var bodyStream = await upstream.Content.ReadAsStreamAsync(_shutdown.Token).ConfigureAwait(false);
                var output = response.OutputStream;
                while (true)
                {
                    int read;
                    try
                    {
                        // ValueTask<int> 上没有 WaitAsync 扩展，先 AsTask 再挂超时。
                        read = await bodyStream
                            .ReadAsync(buffer.AsMemory(0, StreamBufferSize), _shutdown.Token)
                            .AsTask()
                            .WaitAsync(StreamStallTimeout, _shutdown.Token)
                            .ConfigureAwait(false);
                    }
                    catch (TimeoutException)
                    {
                        OnlineHttp.Warn(
                            $"stream stalled source={source} id={id} after {bytesCopied}B " +
                            $"（上游 {StreamStallTimeout.TotalSeconds:0}s 无字节，主动断开让播放器重试）");
                        // 不能只 return：外层 finally 会正常 Close 响应，浏览器把它当成「正常播完」，
                        // 音频元素停住但界面仍显示播放。Abort 让连接以错误结束，播放器才会触发 onError/重试。
                        try { context.Response.Abort(); } catch (Exception) { /* ignore */ }
                        return upstreamStatus;
                    }
                    if (read <= 0)
                    {
                        break;
                    }

                    if (decoder is not null)
                    {
                        decoder.Apply(decryptOffset + bytesCopied, buffer.AsSpan(0, read));
                    }

                    await output.WriteAsync(buffer.AsMemory(0, read), _shutdown.Token).ConfigureAwait(false);
                    bytesCopied += read;
                }

                await output.FlushAsync(_shutdown.Token).ConfigureAwait(false);
            }
            catch (Exception exception) when (exception is IOException or HttpListenerException or ObjectDisposedException or OperationCanceledException)
            {
                // 播放器主动断开（拖动进度条、切歌、分析器取够样本就停）都是正常行为；
                // 只有"一个字节都没写出去"才可能是上游真出问题，那种才值得 Warn。
                var message = $"stream aborted source={source} id={id} after {bytesCopied}B: {exception.GetType().Name}";
                if (bytesCopied > 0) OnlineHttp.Info(message);
                else OnlineHttp.Warn(message);
                try { context.Response.Abort(); } catch (Exception) { /* ignore */ }
                return upstreamStatus;
            }
            finally
            {
                ArrayPool<byte>.Shared.Return(buffer);
            }

            OnlineHttp.Info(
                $"GET stream source={source} id={id} upstream={upstreamStatus} bytes={bytesCopied} {stopwatch.ElapsedMilliseconds}ms");
            return upstreamStatus;
        }
    }

    // Contract docs/zilux2-library.md §1: personal library routes. LibraryService keeps the platform
    // fields raw (CoverKey), the server rewrites covers into loopback /api/cover URLs.
    private async Task<int> HandleLibraryOverviewAsync(HttpListenerContext context)
    {
        var library = _library;
        if (library is null)
        {
            return WriteError(context, 503, "library-unavailable", "个人音乐库服务不可用");
        }

        try
        {
            var overview = await library.GetOverviewAsync(_shutdown.Token).ConfigureAwait(false);
            var mapped = MapOverview(overview);
            WriteJson(context, 200, JsonSerializer.Serialize(mapped, LibraryJsonContext.Default.LibraryOverview));
            return 200;
        }
        catch (OnlineUpstreamException exception)
        {
            return WriteLibraryError(context, exception);
        }
        catch (Exception exception) when (exception is not OperationCanceledException || !_shutdown.IsCancellationRequested)
        {
            OnlineHttp.Error("GET library/overview failed", exception);
            return WriteError(context, 502, "upstream-failed", "个人音乐库读取失败，请稍后重试");
        }
    }

    private async Task<int> HandleLibraryPlaylistAsync(HttpListenerContext context)
    {
        var library = _library;
        if (library is null)
        {
            return WriteError(context, 503, "library-unavailable", "个人音乐库服务不可用");
        }

        var query = context.Request.QueryString;
        var source = (query["source"] ?? string.Empty).Trim().ToLowerInvariant();
        if (!LibraryService.IsKnownSource(source))
        {
            return WriteError(context, 400, "bad-request", "暂不支持该音乐平台");
        }

        var id = (query["id"] ?? string.Empty).Trim();
        if (id.Length == 0)
        {
            return WriteError(context, 400, "bad-request", "缺少 id 参数");
        }

        var offset = 0;
        var offsetRaw = query["offset"];
        if (!string.IsNullOrEmpty(offsetRaw) && (!int.TryParse(offsetRaw, NumberStyles.Integer, CultureInfo.InvariantCulture, out offset) || offset < 0))
        {
            return WriteError(context, 400, "bad-request", "offset 参数非法");
        }

        var limit = 200;
        var limitRaw = query["limit"];
        if (!string.IsNullOrEmpty(limitRaw) && (!int.TryParse(limitRaw, NumberStyles.Integer, CultureInfo.InvariantCulture, out limit) || limit <= 0))
        {
            return WriteError(context, 400, "bad-request", "limit 参数非法");
        }

        try
        {
            var detail = await library.GetPlaylistAsync(source, id, offset, limit, _shutdown.Token).ConfigureAwait(false);
            var mapped = MapPlaylistDetail(detail);
            WriteJson(context, 200, JsonSerializer.Serialize(mapped, LibraryJsonContext.Default.PlaylistDetail));
            return 200;
        }
        catch (OnlineUpstreamException exception)
        {
            return WriteLibraryError(context, exception);
        }
        catch (Exception exception) when (exception is not OperationCanceledException || !_shutdown.IsCancellationRequested)
        {
            OnlineHttp.Error($"GET library/playlist source={source} failed", exception);
            return WriteError(context, 502, "upstream-failed", "歌单读取失败，请稍后重试");
        }
    }

    private async Task<int> HandleLibraryLikedAsync(HttpListenerContext context, CancellationToken token)
    {
        var query = context.Request.QueryString;
        var source = query["source"] ?? string.Empty;
        var id = query["id"] ?? string.Empty;
        var ids = query["ids"] ?? string.Empty;
        if (source.Length == 0 || (id.Length == 0 && ids.Length == 0))
        {
            return WriteError(context, 400, "bad-request", "缺少 source 或 id/ids 参数");
        }

        var library = _library;
        if (library is null)
        {
            return WriteError(context, 503, "not-ready", "在线服务尚未就绪");
        }

        try
        {
            // 批量模式：搜索结果一次点亮所有收藏按钮（各音源内部合并请求）。
            if (ids.Length > 0)
            {
                // 只按逗号切：酷狗 / 汽水的 id 内部本身就带 '|'（hash|时长|专辑、mediaId|vid|mediaType），
                // 以前顺带按 '|' 切会把一个 id 拆成三段，批量收藏状态全部对不上。
                var list = ids.Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
                var many = await library.CheckLikedManyAsync(source, list, token).ConfigureAwait(false);
                WriteJson(context, 200, JsonSerializer.Serialize(new { liked = many }));
                return 200;
            }

            var liked = await library.CheckLikedAsync(source, id, token).ConfigureAwait(false);
            WriteJson(context, 200, JsonSerializer.Serialize(new { liked }));
            return 200;
        }
        catch (OnlineUpstreamException error)
        {
            return WriteError(context, error.StatusCode, "upstream-failed", error.Message);
        }
    }

    private int HandleRecentList(HttpListenerContext context)
    {
        var query = context.Request.QueryString;
        var source = (query["source"] ?? string.Empty).Trim().ToLowerInvariant();
        if (source.Length > 0 && !LibraryService.IsKnownSource(source))
        {
            return WriteError(context, 400, "bad-request", "暂不支持该音乐平台");
        }

        var limit = 30;
        var limitRaw = query["limit"];
        if (!string.IsNullOrEmpty(limitRaw)
            && (!int.TryParse(limitRaw, NumberStyles.Integer, CultureInfo.InvariantCulture, out limit) || limit <= 0))
        {
            return WriteError(context, 400, "bad-request", "limit 参数非法");
        }

        // D-12：持久化时已剥离封面 URL 的 token，读回后按当前进程的端口/token 重建。
        var tracks = _recent.List(source, limit).Select(RebindStoredTrack).ToList();
        WriteJson(context, 200, JsonSerializer.Serialize(new { source, tracks }));
        return 200;
    }

    private async Task<int> HandleRecentRecordAsync(HttpListenerContext context)
    {
        // D-28：最近播放上报的 body 同样限制大小，避免无 Content-Length 的流吃内存。
        var body = await ReadBodyAsync(context.Request, 32 * 1024).ConfigureAwait(false);
        if (body is null)
        {
            return WriteError(context, 413, "payload-too-large", "请求体过大或为空");
        }

        try
        {
            using var document = JsonDocument.Parse(body);
            var root = document.RootElement;
            var source = root.TryGetProperty("source", out var sourceNode) ? sourceNode.GetString() ?? string.Empty : string.Empty;
            var id = root.TryGetProperty("id", out var idNode) ? idNode.GetString() ?? string.Empty : string.Empty;
            if ((!LibraryService.IsKnownSource(source) && !string.Equals(source, "local", StringComparison.Ordinal)) || id.Length == 0)
            {
                return WriteError(context, 400, "bad-request", "source/id 参数非法");
            }

            var track = new OnlineTrack
            {
                Source = source,
                Id = id,
                Title = root.TryGetProperty("title", out var titleNode) ? titleNode.GetString() ?? string.Empty : string.Empty,
                Artist = root.TryGetProperty("artist", out var artistNode) ? artistNode.GetString() ?? string.Empty : string.Empty,
                Album = root.TryGetProperty("album", out var albumNode) ? albumNode.GetString() ?? string.Empty : string.Empty,
                DurationMs = root.TryGetProperty("durationMs", out var durationNode) && durationNode.TryGetInt64(out var duration) ? duration : 0,
                Cover = root.TryGetProperty("cover", out var coverNode) ? coverNode.GetString() ?? string.Empty : string.Empty,
                Playable = true,
            };
            _recent.Record(track);
            WriteJson(context, 200, JsonSerializer.Serialize(new { ok = true }));
            return 200;
        }
        catch (JsonException)
        {
            return WriteError(context, 400, "bad-request", "请求体不是合法 JSON");
        }
    }

    private async Task<int> HandleSodaListenAsync(HttpListenerContext context)
    {
        if (_accounts?.IsLoggedIn(AccountSources.Soda) != true)
            return WriteError(context, 401, "not-logged-in", "请先登录汽水音乐");
        var radio = context.Request.QueryString["radio"];
        try
        {
            if (radio is null)
            {
                var scenes = await SodaProvider.ScenesAsync(_shutdown.Token).ConfigureAwait(false);
                WriteJson(context, 200, JsonSerializer.Serialize(new { scenes }));
            }
            else
            {
                if (radio != "mix" && (radio.Length is 0 or > 64 || !radio.All(char.IsAsciiDigit)))
                    return WriteError(context, 400, "bad-request", "无效的汽水电台");
                var tracks = await SodaProvider.ListenAsync(radio, context.Request.QueryString["first"] == "1",
                    _shutdown.Token).ConfigureAwait(false);
                WriteJson(context, 200, JsonSerializer.Serialize(new { tracks }));
            }
            return 200;
        }
        catch (OnlineUpstreamException ex) { return WriteLibraryError(context, ex); }
    }

    private async Task<int> HandleLibraryFeedAsync(HttpListenerContext context, CancellationToken token)
    {
        var query = context.Request.QueryString;
        var source = (query["source"] ?? string.Empty).Trim().ToLowerInvariant();
        if (!LibraryService.IsKnownSource(source))
        {
            return WriteError(context, 400, "bad-request", "暂不支持该音乐平台");
        }

        var kind = (query["kind"] ?? "daily").Trim().ToLowerInvariant();
        var limit = 60;
        var limitRaw = query["limit"];
        if (!string.IsNullOrEmpty(limitRaw)
            && (!int.TryParse(limitRaw, NumberStyles.Integer, CultureInfo.InvariantCulture, out limit) || limit <= 0))
        {
            return WriteError(context, 400, "bad-request", "limit 参数非法");
        }

        var library = _library;
        if (library is null)
        {
            return WriteError(context, 503, "not-ready", "在线服务尚未就绪");
        }

        if (string.Equals(kind, "recent", StringComparison.OrdinalIgnoreCase))
        {
            var local = _recent.List(source, limit);
            if (local.Count > 0)
            {
                WriteJson(context, 200, JsonSerializer.Serialize(new { source, kind = "recent", tracks = local }));
                return 200;
            }

            if (string.Equals(source, "qq", StringComparison.Ordinal))
            {
                return WriteError(
                    context,
                    409,
                    "recent-unavailable",
                    "QQ 音乐没有对外开放「最近播放」接口；你播放过的歌曲会自动记录到本机最近播放里");
            }
        }

        // 相似歌曲要基准歌：优先用前台传的 songId，没有就拿本机最近播放的前几首（上游一次只回 5 首，
        // 多给几个种子才能凑满一页；逗号分隔，宿主侧会逐个取再去重）。
        string? seedId = null;
        if (string.Equals(kind, "similar", StringComparison.OrdinalIgnoreCase))
        {
            seedId = (query["songId"] ?? string.Empty).Trim();
            if (seedId.Length == 0)
            {
                var seeds = _recent
                    .List(source, 3)
                    .Select(item => item.Id)
                    .Where(id => !string.IsNullOrWhiteSpace(id))
                    .Distinct(StringComparer.Ordinal)
                    .ToArray();
                seedId = seeds.Length > 0 ? string.Join(',', seeds) : null;
            }
        }

        try
        {
            var feed = await library.GetFeedAsync(source, kind, limit, token, seedId).ConfigureAwait(false);
            var tracks = feed.Tracks
                .Select(ApplyCover)
                .ToList();
            WriteJson(context, 200, JsonSerializer.Serialize(new { source = feed.Source, kind = feed.Kind, tracks }));
            return 200;
        }
        catch (OnlineUpstreamException error)
        {
            return WriteError(context, error.StatusCode, "upstream-failed", error.Message);
        }
    }

    /// <summary>
    /// 多平台「最近播放」融合：先放本软件自己的播放顺序，再按轮次并入各平台的最近播放，
    /// 所以别的设备在网易云 / QQ 音乐里刚播的歌也会按平台顺序插进来。
    /// </summary>
    private async Task<int> HandleRecentMergedAsync(HttpListenerContext context)
    {
        var limit = 120;
        if (context.Request.QueryString["limit"] is { Length: > 0 } limitRaw &&
            (!int.TryParse(limitRaw, NumberStyles.Integer, CultureInfo.InvariantCulture, out limit) || limit is < 1 or > 500))
        {
            return WriteError(context, 400, "bad-request", "limit 参数非法");
        }

        var streams = new List<List<OnlineTrack>>
        {
            // 历史记录里的封面是上一次启动时的代理地址（端口/token 会变），这里重建
            _recent.List(null, limit).Select(RebindStoredTrack).ToList(),
        };

        var library = _library;
        if (library is not null)
        {
            foreach (var source in _sources)
            {
                if (!LibraryService.IsKnownSource(source))
                {
                    continue;
                }

                // 平台没有「最近播放」能力（例如酷狗）就直接跳过，不要拿旧校验报错
                if (MusicSourceCatalog.Find(source) is not { } descriptor ||
                    !descriptor.FeedKinds.Contains("recent", StringComparer.OrdinalIgnoreCase))
                {
                    continue;
                }

                try
                {
                    var feed = await library.GetFeedAsync(source, "recent", limit, _shutdown.Token).ConfigureAwait(false);
                    streams.Add(feed.Tracks
                        .Select(ApplyCover)
                        .ToList());
                }
                catch (Exception exception)
                {
                    // QQ 没有开放「最近播放」接口，这是平台能力缺口，每次启动都会命中一条。
                    // 写成 WARN 只会让人以为哪里坏了——真故障在 /api/recent 的 status 里能看出来。
                    OnlineHttp.Info($"recent merged skipped source={source}: {OnlineHttp.Describe(exception)}");
                }
            }
        }

        // 先按本机真实播放顺序（新→旧）放进去，保证「最近播放」反映软件里实际播过的歌
        var merged = new List<OnlineTrack>();
        var seen = new HashSet<string>(StringComparer.Ordinal);
        if (streams.Count > 0)
        {
            foreach (var track in streams[0])
            {
                if (merged.Count >= limit)
                {
                    break;
                }

                if (seen.Add(track.Source + "|" + track.Id))
                {
                    merged.Add(track);
                }
            }
        }

        // 再按轮次并入其它平台的最近播放（其它设备上播过的歌）
        var otherStreams = streams.Skip(1).ToList();
        var longest = otherStreams.Count == 0 ? 0 : otherStreams.Max(stream => stream.Count);
        for (var index = 0; index < longest && merged.Count < limit; index += 1)
        {
            foreach (var stream in otherStreams)
            {
                if (index >= stream.Count)
                {
                    continue;
                }

                var track = stream[index];
                if (!seen.Add(track.Source + "|" + track.Id))
                {
                    continue;
                }

                merged.Add(track);
                if (merged.Count >= limit)
                {
                    break;
                }
            }
        }

        WriteJson(context, 200, JsonSerializer.Serialize(new { tracks = merged }));
        return 200;
    }

    private async Task<int> HandleLibraryLikeAsync(HttpListenerContext context)
    {
        var library = _library;
        if (library is null)
        {
            return WriteError(context, 503, "library-unavailable", "个人音乐库服务不可用");
        }

        var query = context.Request.QueryString;
        var source = (query["source"] ?? string.Empty).Trim().ToLowerInvariant();
        if (!LibraryService.IsKnownSource(source))
        {
            return WriteError(context, 400, "bad-request", "暂不支持该音乐平台");
        }

        var id = (query["id"] ?? string.Empty).Trim();
        if (id.Length == 0)
        {
            return WriteError(context, 400, "bad-request", "缺少 id 参数");
        }

        try
        {
            await library.AddLikedAsync(
                    source,
                    id,
                    (query["title"] ?? string.Empty).Trim(),
                    (query["artist"] ?? string.Empty).Trim(),
                    _shutdown.Token)
                .ConfigureAwait(false);
            WriteJson(context, 200, JsonSerializer.Serialize(new LibraryRefreshResponse(), LibraryJsonContext.Default.LibraryRefreshResponse));
            return 200;
        }
        catch (OnlineUpstreamException exception)
        {
            return WriteLibraryError(context, exception);
        }
        catch (Exception exception) when (exception is not OperationCanceledException || !_shutdown.IsCancellationRequested)
        {
            OnlineHttp.Error($"POST library/like source={source} failed", exception);
            return WriteError(context, 502, "upstream-failed", "加入喜欢失败，请稍后重试");
        }
    }

    private async Task<int> HandleLibraryUnlikeAsync(HttpListenerContext context)
    {
        var library = _library;
        if (library is null)
        {
            return WriteError(context, 503, "library-unavailable", "个人音乐库服务不可用");
        }

        var query = context.Request.QueryString;
        var source = (query["source"] ?? string.Empty).Trim().ToLowerInvariant();
        if (!LibraryService.IsKnownSource(source))
        {
            return WriteError(context, 400, "bad-request", "暂不支持该音乐平台");
        }

        var id = (query["id"] ?? string.Empty).Trim();
        if (id.Length == 0)
        {
            return WriteError(context, 400, "bad-request", "缺少 id 参数");
        }

        try
        {
            await library.RemoveLikedAsync(source, id, _shutdown.Token).ConfigureAwait(false);
            WriteJson(context, 200, JsonSerializer.Serialize(new LibraryRefreshResponse(), LibraryJsonContext.Default.LibraryRefreshResponse));
            return 200;
        }
        catch (OnlineUpstreamException exception)
        {
            return WriteLibraryError(context, exception);
        }
        catch (Exception exception) when (exception is not OperationCanceledException || !_shutdown.IsCancellationRequested)
        {
            OnlineHttp.Error($"POST library/unlike source={source} failed", exception);
            return WriteError(context, 502, "upstream-failed", "取消喜欢失败，请稍后重试");
        }
    }

    private int HandleLibraryRefresh(HttpListenerContext context)
    {
        var library = _library;
        if (library is null)
        {
            return WriteError(context, 503, "library-unavailable", "个人音乐库服务不可用");
        }

        var source = (context.Request.QueryString["source"] ?? string.Empty).Trim().ToLowerInvariant();
        if (source.Length > 0 && !LibraryService.IsKnownSource(source))
        {
            return WriteError(context, 400, "bad-request", "暂不支持该音乐平台");
        }

        try
        {
            library.Refresh(source.Length == 0 ? null : source);
            WriteJson(context, 200, JsonSerializer.Serialize(new LibraryRefreshResponse(), LibraryJsonContext.Default.LibraryRefreshResponse));
            return 200;
        }
        catch (Exception exception)
        {
            OnlineHttp.Error("GET library/refresh failed", exception);
            return WriteError(context, 500, "internal-error", "宿主内部错误");
        }
    }

    private LibraryOverview MapOverview(LibraryOverview overview) => new()
    {
        Sources = overview.Sources.Select(state => new LibrarySourceState
        {
            Source = state.Source,
            LoggedIn = state.LoggedIn,
            Nickname = state.Nickname,
            AvatarDataUrl = state.AvatarDataUrl,
            Liked = state.Liked is null ? null : MapPlaylist(state.Liked),
            Playlists = state.Playlists.Select(MapPlaylist).ToList(),
            Error = state.Error,
        }).ToList(),
    };

    private LibraryPlaylist MapPlaylist(LibraryPlaylist playlist) => playlist with
    {
        // 与 MapPlaylistDetail 保持一致：汽水这类直接给绝对封面 URL、CoverKey 为空的平台
        // 必须回落到 Cover，否则「我的歌单」列表里的封面会被抹成空。
        Cover = !string.IsNullOrEmpty(playlist.CoverKey)
            ? BuildCoverUrl(playlist.Source, playlist.CoverKey)
            : string.IsNullOrEmpty(playlist.Cover) ? null : playlist.Cover,
    };

    private PlaylistDetail MapPlaylistDetail(LibraryDetail detail) => new()
    {
        Source = detail.Meta.Source,
        Id = detail.Meta.Id,
        Title = detail.Meta.Title,
        Cover = !string.IsNullOrEmpty(detail.Meta.CoverKey)
            ? BuildCoverUrl(detail.Meta.Source, detail.Meta.CoverKey)
            : string.IsNullOrEmpty(detail.Meta.Cover) ? null : detail.Meta.Cover,
        Count = detail.Meta.Count > 0 ? detail.Meta.Count : detail.Tracks.Count,
        Tracks = detail.Tracks.Select(ApplyCover).ToList(),
        HasMore = detail.HasMore,
    };

    // 汽水音乐这类上游直接给绝对封面 URL（CoverKey 为空），重写会把封面抹成空串；
    // 只有带 CoverKey 的平台才走回环 /api/cover。
    private OnlineTrack ApplyCover(OnlineTrack track) => string.IsNullOrEmpty(track.CoverKey)
        ? track
        : track with { Cover = BuildCoverUrl(track.Source, track.CoverKey) };

    private static int WriteLibraryError(HttpListenerContext context, OnlineUpstreamException exception)
    {
        var status = exception.StatusCode is 400 or 401 or 404 or 502 or 503 ? exception.StatusCode : 502;
        var code = status switch
        {
            400 => "bad-request",
            401 => "not-logged-in",
            404 => "not-found",
            _ => "upstream-failed",
        };
        return WriteError(context, status, code, exception.Message);
    }

    private async Task<int> HandleCoverAsync(HttpListenerContext context)
    {
        var query = context.Request.QueryString;
        var source = (query["source"] ?? string.Empty).Trim().ToLowerInvariant();
        var key = NormalizeCoverKey((query["key"] ?? string.Empty).Trim());
        if (key.Length == 0)
        {
            return WriteError(context, 400, "bad-request", "缺少 key 参数");
        }

        // 可选缩略图：width=32..2048。喜欢墙几百张封面时，原图常见 2000~5000 像素，
        // 全尺寸解码会把图片内存和解码时间拖爆；按 DecodePixelWidth 抽样解码后重新编码。
        // width 超过 600 视为「大图」请求：歌词页封面在 4K 屏上会放大到 2000 像素宽，
        // 用 300 的缩略图会糊成一片，所以这时改向上游要更大的版本（网易去掉 param，
        // QQ 从 R300x300 换到 R1500x1500），再按请求宽度缩放。
        var thumbnailWidth = 0;
        if (int.TryParse(query["width"], NumberStyles.Integer, CultureInfo.InvariantCulture, out var requestedWidth) && requestedWidth >= 32)
        {
            thumbnailWidth = Math.Min(requestedWidth, 2048);
        }

        var highResCover = thumbnailWidth > 600;

        string upstreamUrl;
        string referer;
        string cacheKey;
        if (source == "netease")
        {
            if (!IsAllowedNeteaseCoverUrl(key))
            {
                OnlineHttp.Warn($"[cover] reject netease key={Describe(key)}");
                return WriteError(context, 400, "bad-request", "key 必须是 music.126.net 的图片地址");
            }

            upstreamUrl = highResCover ? RemoveQueryParam(key, "param") : key;
            referer = NeteaseProvider.RefererUrl;
            cacheKey = "netease|" + key;
        }
        else if (source == "qq")
        {
            if (IsAllowedQqCoverUrl(key))
            {
                // Library playlist covers are full qpic URLs; only whitelisted QQ image hosts pass.
                upstreamUrl = highResCover ? UpgradeQqCoverSize(key, "1500x1500") : key;
                referer = QqProvider.RefererUrl;
                cacheKey = "qq|" + key;
            }
            else
            {
                // Contract §5: key is the album mid; real mids are 11-14 chars, keep a safe range.
                if (key.Length is 0 or > 64 || !key.All(char.IsAsciiLetterOrDigit))
                {
                    OnlineHttp.Warn($"[cover] reject qq key={Describe(key)}");
                    return WriteError(context, 400, "bad-request", "key 必须是 QQ 专辑 mid");
                }

                upstreamUrl = $"https://y.gtimg.cn/music/photo_new/T002R{(highResCover ? "1500x1500" : "300x300")}M000{key}.jpg";
                referer = QqProvider.RefererUrl;
                cacheKey = "qq|" + key;
            }
        }
        else if (source == "kugou")
        {
            if (key.Length is > 0 and <= 32 && key.All(char.IsAsciiDigit))
            {
                upstreamUrl = $"https://imge.kugou.com/stdmusic/{(highResCover ? "800" : "400")}/{key}.jpg";
                referer = KugouProvider.RefererUrl;
                cacheKey = "kugou|" + key;
            }
            else if (Zilux2.Online.Kugou.KugouCover.IsAllowedHost(key))
            {
                // 酷狗搜索/云歌单直接给完整图床地址（imge.kugou.com / singerimg.kugou.com / *.kgimg.com）。
                upstreamUrl = highResCover ? Zilux2.Online.Kugou.KugouCover.UpgradeSize(key) : key;
                referer = KugouProvider.RefererUrl;
                cacheKey = "kugou|" + key;
            }
            else
            {
                OnlineHttp.Warn($"[cover] reject kugou key={Describe(key)}");
                return WriteError(context, 400, "bad-request", "key 必须是酷狗专辑数字 id 或酷狗图床地址");
            }
        }
        else if (source == "mvmp3")
        {
            // 实验来源的封面沿用上游给的完整 https 地址（imge.kugou.com 等），只放行酷狗图床。
            if (!IsAllowedMvmp3CoverUrl(key))
            {
                OnlineHttp.Warn($"[cover] reject mvmp3 key={Describe(key)}");
                return WriteError(context, 400, "bad-request", "key 必须是酷狗图床的图片地址");
            }

            upstreamUrl = key;
            referer = Mvmp3Provider.RefererUrl;
            cacheKey = "mvmp3|" + key;
        }
        else
        {
            return WriteError(context, 400, "bad-request", "暂不支持该音乐平台");
        }

        if (thumbnailWidth > 0)
        {
            cacheKey = cacheKey + "|w" + thumbnailWidth.ToString(CultureInfo.InvariantCulture);
        }

        if (_coverCache.TryGetValue(cacheKey, out var cached) && cached.ExpiresAt > DateTimeOffset.UtcNow)
        {
            cached.LastAccessUtc = DateTimeOffset.UtcNow;
            WriteBinary(context, 200, cached.Bytes, cached.ContentType);
            OnlineHttp.Info($"GET cover source={source} cache-hit {cached.Bytes.Length}B");
            return 200;
        }

        // 二级缓存：重启/内存淘汰后不必再回源。命中时直接回内存 + 落内存缓存。
        if (TryReadCoverFromDisk(cacheKey, out var diskBytes, out var diskType))
        {
            StoreCover(cacheKey, diskBytes, diskType);
            WriteBinary(context, 200, diskBytes, diskType);
            OnlineHttp.Info($"GET cover source={source} disk-hit {diskBytes.Length}B");
            return 200;
        }

        try
        {
            var upstream = await OnlineHttp.FetchBytesAsync(upstreamUrl, referer, CoverTimeout, _shutdown.Token)
                .ConfigureAwait(false);
            var contentType = string.IsNullOrEmpty(upstream.ContentType) ? "image/jpeg" : upstream.ContentType;
            var bytes = upstream.Bytes;
            if (thumbnailWidth > 0 && TryCreateThumbnail(upstream.Bytes, thumbnailWidth, out var thumbnail, out var thumbnailType))
            {
                bytes = thumbnail;
                contentType = thumbnailType;
            }

            StoreCover(cacheKey, bytes, contentType);
            try
            {
                WriteBinary(context, 200, bytes, contentType);
            }
            catch (Exception writeException) when (writeException is IOException or HttpListenerException or ObjectDisposedException or InvalidOperationException)
            {
                // 封面已取到并缓存，但页面在响应写一半时断开：不升级为 500，也不影响缓存。
                // 页面切歌/关窗时主动断开是常态，不该进 WARN（每首歌都会刷一条）。
                OnlineHttp.Info($"GET cover client gone source={source}: {writeException.GetType().Name}");
                return 200;
            }
            OnlineHttp.Info($"GET cover source={source} ok {bytes.Length}B {upstream.TookMs}ms{(thumbnailWidth > 0 ? $" w={thumbnailWidth}" : string.Empty)}");
            return 200;
        }
        catch (OnlineUpstreamException exception) when (exception.StatusCode == 404)
        {
            return WriteError(context, 404, "not-found", "封面不存在");
        }
        catch (OperationCanceledException) when (!_shutdown.IsCancellationRequested)
        {
            // 上游封面 CDN 偶发挂住：`CoverTimeout` 到点取消，页面拿 fallback 图即可。
            // 这类超时每分钟可能几十条，记 INFO；真正的协议/解析错误才进 ERROR。
            OnlineHttp.Info($"GET cover source={source} timeout {CoverTimeout.TotalSeconds:0.#}s");
            return WriteError(context, 502, "upstream-failed", "封面获取超时，请稍后重试");
        }
        catch (Exception exception)
        {
            // 页面滚出视野/换歌会 abort 封面请求，取消与超时同级处理，不进 ERROR。
            if (exception is OperationCanceledException)
            {
                OnlineHttp.Info($"GET cover source={source} cancelled");
            }
            else
            {
                OnlineHttp.Error($"GET cover source={source} failed", exception);
            }
            return WriteError(context, 502, "upstream-failed", "封面获取失败，请稍后重试");
        }
    }

    /// <summary>
    /// 按 DecodePixelWidth 抽样解码成缩略图（WPF 解码器会跳过多余像素，比全尺寸解码快一个量级），
    /// 再编码回 JPEG；不支持的格式（如 webp）或异常时返回 false，调用方回退原始字节。
    /// </summary>
    private static bool TryCreateThumbnail(byte[] source, int width, out byte[] bytes, out string contentType)
    {
        bytes = Array.Empty<byte>();
        contentType = "image/jpeg";
        try
        {
            var image = new BitmapImage();
            image.BeginInit();
            image.CacheOption = BitmapCacheOption.OnLoad;
            image.DecodePixelWidth = width;
            using (var input = new MemoryStream(source, writable: false))
            {
                image.StreamSource = input;
                image.EndInit();
            }

            image.Freeze();
            var encoder = new JpegBitmapEncoder { QualityLevel = 88 };
            encoder.Frames.Add(BitmapFrame.Create(image));
            using var output = new MemoryStream();
            encoder.Save(output);
            bytes = output.ToArray();
            return true;
        }
        catch (Exception exception)
        {
            OnlineHttp.Warn($"[cover] thumbnail failed w={width}: {exception.Message}");
            return false;
        }
    }

    private int WriteDownloads(HttpListenerContext context)
    {
        var service = _download;
        if (service is null)
        {
            return WriteError(context, 501, "unsupported", "当前宿主没有启用下载");
        }

        WriteJson(context, 200, JsonSerializer.Serialize(service.Snapshot(), OnlineJsonContext.Default.DownloadListResponse));
        return 200;
    }

    private async Task<int> HandleDownloadStartAsync(HttpListenerContext context)
    {
        var service = _download;
        if (service is null)
        {
            return WriteError(context, 501, "unsupported", "当前宿主没有启用下载");
        }

        var body = await ReadBodyAsync(context.Request, 64 * 1024).ConfigureAwait(false);
        if (body is null)
        {
            return WriteError(context, 400, "bad-request", "缺少请求内容");
        }

        JsonDocument document;
        try
        {
            document = JsonDocument.Parse(body);
        }
        catch (JsonException)
        {
            return WriteError(context, 400, "bad-request", "请求内容不是合法 JSON");
        }

        using (document)
        {
            var root = document.RootElement;
            var source = ReadString(root, "source");
            var trackId = ReadString(root, "trackId");
            if (string.IsNullOrWhiteSpace(source) || string.IsNullOrWhiteSpace(trackId))
            {
                return WriteError(context, 400, "bad-request", "缺少 source 或 trackId");
            }

            var provider = GetProvider(source);
            if (provider is null)
            {
                return WriteError(context, 400, "unknown-source", $"未知的音乐平台：{source}");
            }

            if (!IsValidTrackId(source, trackId))
            {
                return WriteError(context, 400, "bad-request", "曲目 id 格式不正确");
            }

            var title = ReadString(root, "title");
            var artist = ReadString(root, "artist");
            var quality = ReadString(root, "quality");
            string directory;
            DownloadJob job;
            try
            {
                directory = service.Directory;
                job = service.Start(provider, trackId, title, artist, quality);
            }
            catch (Exception exception)
            {
                HostLog.Warn($"[download] start failed {source}:{trackId}: {exception.Message}");
                return WriteError(context, 500, "download-failed", exception.Message);
            }

            WriteJson(
                context,
                200,
                JsonSerializer.Serialize(
                    new DownloadStartResponse { Directory = directory, Job = job },
                    OnlineJsonContext.Default.DownloadStartResponse));
            return 200;
        }
    }

    /// <summary>GET /api/host/paths：返回应用数据 / 日志 / 分析缓存目录（均为当前用户可写目录）。</summary>
    private static int WriteHostPaths(HttpListenerContext context)
    {
        var cache = Path.Combine(HostFolders.Root, "analysis");
        EnsureHostDirectory(HostFolders.Root);
        EnsureHostDirectory(HostFolders.Logs);
        EnsureHostDirectory(cache);

        using var buffer = new MemoryStream();
        using (var writer = new Utf8JsonWriter(buffer))
        {
            writer.WriteStartObject();
            writer.WriteString("dataDir", HostFolders.Root);
            writer.WriteString("logsDir", HostFolders.Logs);
            writer.WriteString("cacheDir", cache);
            writer.WriteEndObject();
        }

        WriteJson(context, 200, Encoding.UTF8.GetString(buffer.ToArray()));
        return 200;
    }

    /// <summary>GET /api/storage/cache：全部磁盘缓存的分类占用与当前预算。</summary>
    private static int WriteCacheUsage(HttpListenerContext context)
    {
        var entries = CacheService.Measure();
        using var buffer = new MemoryStream();
        using (var writer = new Utf8JsonWriter(buffer))
        {
            writer.WriteStartObject();
            writer.WriteString("root", CacheService.Root);
            writer.WriteNumber("limitMb", CachePolicy.LimitMb);
            writer.WriteNumber("minMb", CachePolicy.MinMb);
            writer.WriteNumber("maxMb", CachePolicy.MaxMb);
            writer.WriteNumber("defaultMb", CachePolicy.DefaultMb);
            // 四轨分离缓存的独立上限：0 = 不自动清理，范围 128–16384（T2-6）。
            writer.WriteNumber("maxStemCacheMb", CachePolicy.MaxStemCacheMb);
            writer.WriteNumber("minStemMb", CachePolicy.MinStemMb);
            writer.WriteNumber("maxStemMb", CachePolicy.MaxStemMb);
            writer.WriteNumber("defaultStemMb", CachePolicy.DefaultStemMb);
            writer.WriteNumber("totalBytes", entries.Sum(item => item.Bytes));
            writer.WriteStartArray("items");
            foreach (var entry in entries)
            {
                writer.WriteStartObject();
                writer.WriteString("id", entry.Id);
                writer.WriteString("label", entry.Label);
                writer.WriteNumber("bytes", entry.Bytes);
                writer.WriteNumber("files", entry.Files);
                writer.WriteBoolean("clearable", entry.Clearable);
                if (entry.Note is { Length: > 0 })
                {
                    writer.WriteString("note", entry.Note);
                }

                writer.WriteEndObject();
            }

            writer.WriteEndArray();
            writer.WriteEndObject();
        }

        WriteJson(context, 200, Encoding.UTF8.GetString(buffer.ToArray()));
        return 200;
    }

    /// <summary>POST /api/storage/cache/clear：body {id}（缺省 all）。</summary>
    private static async Task<int> HandleCacheClearAsync(HttpListenerContext context)
    {
        var body = await ReadBodyAsync(context.Request, 4 * 1024).ConfigureAwait(false);
        string? id = null;
        if (body is not null)
        {
            try
            {
                using var document = JsonDocument.Parse(body);
                id = ReadString(document.RootElement, "id");
            }
            catch (JsonException)
            {
                return WriteError(context, 400, "bad-request", "请求内容不是合法 JSON");
            }
        }

        var result = CacheService.Clear(id);
        using var buffer = new MemoryStream();
        using (var writer = new Utf8JsonWriter(buffer))
        {
            writer.WriteStartObject();
            writer.WriteStartArray("cleared");
            foreach (var item in result.Cleared)
            {
                writer.WriteStringValue(item);
            }

            writer.WriteEndArray();
            writer.WriteNumber("freedBytes", result.FreedBytes);
            writer.WriteNumber("failed", result.Failed);
            writer.WriteBoolean("needsRestart", result.NeedsRestart);
            writer.WriteNumber("totalBytes", CacheService.TotalBytes());
            writer.WriteEndObject();
        }

        WriteJson(context, 200, Encoding.UTF8.GetString(buffer.ToArray()));
        return 200;
    }

    /// <summary>
    /// POST /api/storage/cache/limit：body {limitMb?, maxStemCacheMb?}，保存后立即按预算收缩。
    /// 两个键都可单独提交；只带 limitMb 的老客户端行为不变。
    /// </summary>
    private static async Task<int> HandleCacheLimitAsync(HttpListenerContext context)
    {
        var body = await ReadBodyAsync(context.Request, 4 * 1024).ConfigureAwait(false);
        if (body is null)
        {
            return WriteError(context, 400, "bad-request", "缺少请求内容");
        }

        int? requestedLimit = null;
        int? requestedStem = null;
        string? problem = null;
        try
        {
            using var document = JsonDocument.Parse(body);
            var root = document.RootElement;
            if (root.TryGetProperty("limitMb", out var limitElement))
            {
                if (limitElement.TryGetInt32(out var parsed))
                {
                    requestedLimit = parsed;
                }
                else
                {
                    problem = "limitMb 必须是整数";
                }
            }

            if (problem is null && root.TryGetProperty("maxStemCacheMb", out var stemElement))
            {
                if (stemElement.TryGetInt32(out var parsedStem))
                {
                    requestedStem = parsedStem;
                }
                else
                {
                    problem = "maxStemCacheMb 必须是整数";
                }
            }

            if (problem is null && requestedLimit is null && requestedStem is null)
            {
                problem = "需要 limitMb 或 maxStemCacheMb";
            }
        }
        catch (JsonException)
        {
            problem = "请求内容不是合法 JSON";
        }

        if (problem is not null)
        {
            return WriteError(context, 400, "bad-request", problem);
        }

        var limit = requestedLimit is { } limitMb ? CachePolicy.SetLimitMb(limitMb) : CachePolicy.LimitMb;
        var stemLimit = requestedStem is { } stemMb
            ? CachePolicy.SetMaxStemCacheMb(stemMb)
            : CachePolicy.MaxStemCacheMb;
        var pruned = CacheService.PruneToLimit();
        // stems 缓存也跟着新预算立即收缩；0 = 不清理（T2-6）。
        var stemLimitBytes = stemLimit <= 0 ? long.MaxValue : stemLimit * 1024L * 1024L;
        var stemPruned = StemCacheLru.Prune(StemSeparationService.CacheRoot, stemLimitBytes, StemCacheLru.IsPinned);
        using var buffer = new MemoryStream();
        using (var writer = new Utf8JsonWriter(buffer))
        {
            writer.WriteStartObject();
            writer.WriteNumber("limitMb", limit);
            writer.WriteNumber("maxStemCacheMb", stemLimit);
            writer.WriteNumber("removed", pruned.Removed);
            writer.WriteNumber("freedBytes", pruned.FreedBytes);
            writer.WriteNumber("totalBytes", pruned.TotalBytes);
            writer.WriteNumber("removedStemDirs", stemPruned.Removed);
            writer.WriteNumber("stemBytesRemaining", stemPruned.Remaining);
            writer.WriteEndObject();
        }

        WriteJson(context, 200, Encoding.UTF8.GetString(buffer.ToArray()));
        return 200;
    }

    /// <summary>POST /api/host/reveal：body {target: "data"|"logs"|"cache"}，在资源管理器里打开目录。</summary>
    private async Task<int> HandleHostRevealAsync(HttpListenerContext context)
    {
        var body = await ReadBodyAsync(context.Request, 4 * 1024).ConfigureAwait(false);
        var target = "data";
        if (body is not null)
        {
            try
            {
                using var document = JsonDocument.Parse(body);
                target = ReadString(document.RootElement, "target");
            }
            catch (JsonException)
            {
                return WriteError(context, 400, "bad-request", "请求内容不是合法 JSON");
            }
        }

        string? path = target switch
        {
            "logs" => HostFolders.Logs,
            "cache" => Path.Combine(HostFolders.Root, "analysis"),
            "" or "data" => HostFolders.Root,
            _ => null,
        };
        if (path is null)
        {
            return WriteError(context, 400, "bad-request", "未知的目录");
        }

        try
        {
            EnsureHostDirectory(path);
            Process.Start(new ProcessStartInfo
            {
                FileName = "explorer.exe",
                Arguments = $"\"{path}\"",
                UseShellExecute = true,
            });
        }
        catch (Exception exception)
        {
            HostLog.Warn($"[host] reveal failed target={target}: {exception.Message}");
            return WriteError(context, 500, "reveal-failed", exception.Message);
        }

        WriteJson(context, 200, "{\"ok\":true}");
        return 200;
    }

    /// <summary>POST /api/host/devtools：打开 WebView2 DevTools；宿主未接线时 501。</summary>
    private int HandleHostDevTools(HttpListenerContext context)
    {
        var open = OpenDevTools;
        if (open is null)
        {
            return WriteError(context, 501, "unsupported", "当前宿主没有提供 DevTools 接口");
        }

        try
        {
            open();
        }
        catch (Exception exception)
        {
            HostLog.Warn($"[host] devtools failed: {exception.Message}");
            return WriteError(context, 500, "devtools-failed", exception.Message);
        }

        WriteJson(context, 200, "{\"ok\":true}");
        return 200;
    }

    private static void EnsureHostDirectory(string path)
    {
        try
        {
            Directory.CreateDirectory(path);
        }
        catch (Exception exception)
        {
            HostLog.Warn($"[host] mkdir failed {path}: {exception.Message}");
        }
    }

    private async Task<int> HandleDownloadRevealAsync(HttpListenerContext context)
    {
        var service = _download;
        if (service is null)
        {
            return WriteError(context, 501, "unsupported", "当前宿主没有启用下载");
        }

        var body = await ReadBodyAsync(context.Request, 8 * 1024).ConfigureAwait(false);
        var jobId = string.Empty;
        if (body is not null)
        {
            try
            {
                using var document = JsonDocument.Parse(body);
                jobId = ReadString(document.RootElement, "id");
            }
            catch (JsonException)
            {
                // 下面的空 id 分支会统一报 400。
            }
        }

        var filePath = service.FindFinishedPath(jobId);
        if (filePath is null || !File.Exists(filePath))
        {
            return WriteError(context, 404, "not-found", "找不到已完成的下载文件");
        }

        try
        {
            Process.Start(new ProcessStartInfo
            {
                FileName = "explorer.exe",
                Arguments = $"/select,\"{filePath}\"",
                UseShellExecute = true,
            });
        }
        catch (Exception exception)
        {
            HostLog.Warn($"[download] reveal failed: {exception.Message}");
            return WriteError(context, 500, "reveal-failed", exception.Message);
        }

        WriteJson(context, 200, "{\"ok\":true}");
        return 200;
    }

    /// <summary>POST /api/download/{pause|resume|cancel}：body {id}，成功统一回 {"ok":true}。</summary>
    private async Task<int> HandleDownloadJobControlAsync(HttpListenerContext context, string action)
    {
        var service = _download;
        if (service is null)
        {
            return WriteError(context, 501, "unsupported", "当前宿主没有启用下载");
        }

        var body = await ReadBodyAsync(context.Request, 8 * 1024).ConfigureAwait(false);
        var jobId = string.Empty;
        if (body is not null)
        {
            try
            {
                using var document = JsonDocument.Parse(body);
                jobId = ReadString(document.RootElement, "id");
            }
            catch (JsonException)
            {
                return WriteError(context, 400, "bad-request", "请求内容不是合法 JSON");
            }
        }

        if (string.IsNullOrWhiteSpace(jobId))
        {
            return WriteError(context, 400, "bad-request", "缺少 id");
        }

        bool ok;
        if (string.Equals(action, "cancel", StringComparison.Ordinal))
        {
            // D-44/cancel：等待 RunAsync 清理 .part 后再返回，页面 abort/关闭面板后不留半成品。
            ok = await service.CancelDownloadAsync(jobId).ConfigureAwait(false);
        }
        else
        {
            ok = action switch
            {
                "pause" => service.Pause(jobId),
                "resume" => service.Resume(jobId),
                _ => false,
            };
        }

        if (!ok)
        {
            return WriteError(context, 404, "not-found", "找不到该下载任务或任务已结束");
        }

        WriteJson(context, 200, "{\"ok\":true}");
        return 200;
    }

    /// <summary>POST /api/download/clear：只把已完成/失败任务移出内存列表，不删磁盘文件。</summary>
    private int HandleDownloadClear(HttpListenerContext context)
    {
        var service = _download;
        if (service is null)
        {
            return WriteError(context, 501, "unsupported", "当前宿主没有启用下载");
        }

        var cleared = service.ClearFinished();
        WriteJson(context, 200, "{\"ok\":true,\"cleared\":" + cleared.ToString(CultureInfo.InvariantCulture) + "}");
        return 200;
    }

    /// <summary>
    /// POST /api/local/tag：写本地曲目元数据（Windows Property System）。
    /// body {rel,title?,artist?,album?,albumArtist?,track?,year?}；省略=不改，空串/null=清空。
    /// 成功 {"ok":true,"fields":{...}}；文件存在但属性系统写不了 -> HTTP 200 {"ok":false,"error":...}。
    /// </summary>
    private async Task<int> HandleLocalTagAsync(HttpListenerContext context)
    {
        var resolver = LocalPathResolver;
        if (resolver is null)
        {
            return WriteError(context, 501, "unsupported", "当前宿主没有接入本地曲库");
        }

        var body = await ReadBodyAsync(context.Request, 32 * 1024).ConfigureAwait(false);
        if (body is null)
        {
            return WriteError(context, 400, "bad-request", "缺少请求内容");
        }

        JsonDocument document;
        try
        {
            document = JsonDocument.Parse(body);
        }
        catch (JsonException)
        {
            return WriteError(context, 400, "bad-request", "请求内容不是合法 JSON");
        }

        using (document)
        {
            var root = document.RootElement;
            var rel = ReadString(root, "rel");
            if (string.IsNullOrWhiteSpace(rel))
            {
                return WriteError(context, 400, "bad-request", "缺少 rel");
            }

            string? path;
            try
            {
                path = resolver(rel);
            }
            catch (Exception exception)
            {
                HostLog.Warn($"[tag] resolve failed rel={rel}: {exception.Message}");
                path = null;
            }

            if (string.IsNullOrWhiteSpace(path) || !File.Exists(path))
            {
                return WriteError(context, 404, "not-found", "找不到本地曲目文件");
            }

            var textFields = new Dictionary<string, string?>(StringComparer.Ordinal);
            foreach (var name in new[] { "title", "artist", "album", "albumArtist" })
            {
                if (TryReadTextField(root, name, out var text))
                {
                    textFields[name] = text;
                }
            }

            var numberFields = new Dictionary<string, uint?>(StringComparer.Ordinal);
            var badNumber = false;
            foreach (var name in new[] { "track", "year" })
            {
                if (!TryReadNumberField(root, name, out var number, out var invalid))
                {
                    continue;
                }

                if (invalid)
                {
                    badNumber = true;
                }

                numberFields[name] = number;
            }

            if (badNumber)
            {
                return WriteError(context, 400, "bad-request", "track/year 需要数字或数字字符串");
            }

            if (textFields.Count == 0 && numberFields.Count == 0)
            {
                return WriteError(context, 400, "bad-request", "没有需要写入的字段");
            }

            var result = LocalTagWriter.Write(path, textFields, numberFields);
            if (result.Ok)
            {
                NotifyLocalFileChanged(path);
                WriteJson(context, 200, BuildTagSuccessJson(result.Fields));
            }
            else
            {
                WriteJson(context, 200, BuildTagFailureJson(result.Error ?? "写入标签失败"));
            }

            return 200;
        }
    }

    private static string BuildTagSuccessJson(IReadOnlyDictionary<string, object?>? fields)
    {
        var values = new JsonObject();
        foreach (var pair in fields ?? new Dictionary<string, object?>())
        {
            values[pair.Key] = pair.Value switch
            {
                string text => JsonValue.Create(text),
                uint number => JsonValue.Create(number),
                _ => null,
            };
        }

        return new JsonObject { ["ok"] = true, ["fields"] = values }.ToJsonString();
    }

    private static string BuildTagFailureJson(string error) =>
        new JsonObject { ["ok"] = false, ["error"] = error }.ToJsonString();

    private void NotifyLocalFileChanged(string path)
    {
        var callback = LocalFileChanged;
        if (callback is null)
        {
            return;
        }

        try
        {
            callback(path);
        }
        catch (Exception exception)
        {
            HostLog.Warn($"[tag] refresh callback failed: {exception.Message}");
        }
    }

    /// <summary>字段存在且为字符串/null 才处理；null 或空串都表示清空，其他类型忽略并保留原值。</summary>
    private static bool TryReadTextField(JsonElement root, string name, out string? value)
    {
        value = null;
        if (!root.TryGetProperty(name, out var element))
        {
            return false;
        }

        if (element.ValueKind == JsonValueKind.Null)
        {
            return true;
        }

        if (element.ValueKind != JsonValueKind.String)
        {
            return false;
        }

        value = element.GetString() ?? string.Empty;
        return true;
    }

    /// <summary>数字字段容错：number / 数字字符串 / null（清空）都接受，其他类型标记 invalid。</summary>
    private static bool TryReadNumberField(JsonElement root, string name, out uint? value, out bool invalid)
    {
        value = null;
        invalid = false;
        if (!root.TryGetProperty(name, out var element))
        {
            return false;
        }

        switch (element.ValueKind)
        {
            case JsonValueKind.Null:
                return true;
            case JsonValueKind.Number:
                if (element.TryGetUInt32(out var number))
                {
                    value = number;
                }
                else
                {
                    invalid = true;
                }

                return true;
            case JsonValueKind.String:
                var text = element.GetString();
                if (string.IsNullOrWhiteSpace(text))
                {
                    return true;
                }

                if (uint.TryParse(text, NumberStyles.Integer, CultureInfo.InvariantCulture, out var parsed))
                {
                    value = parsed;
                }
                else
                {
                    invalid = true;
                }

                return true;
            default:
                invalid = true;
                return true;
        }
    }

    private int WriteHealth(HttpListenerContext context)
    {
        var health = new HealthResponse { Ok = true, Version = 1, Sources = _sources.ToList() };
        WriteJson(context, 200, JsonSerializer.Serialize(health, OnlineJsonContext.Default.HealthResponse));
        return 200;
    }

    // 平台能力清单：页面用 GET /api/sources 动态渲染登录卡/搜索分段/默认音源，新增平台不需要改页面。
    private int WriteSources(HttpListenerContext context)
    {
        var list = new MusicSourceListResponse { Sources = MusicSourceCatalog.All.ToList() };
        WriteJson(context, 200, JsonSerializer.Serialize(list, MusicSourceJsonContext.Default.MusicSourceListResponse));
        return 200;
    }

    private void StoreCover(string cacheKey, byte[] bytes, string contentType)
    {
        if (bytes.LongLength > CoverCacheMaxEntryBytes)
        {
            // 大图不缓存：留着它会把预算吃光，逼走一堆小图，反而更容易反复回源。
            return;
        }

        if (_coverCache.Count >= CoverCacheLimit || CoverCacheBytes() + bytes.LongLength > CoverCacheBudgetBytes)
        {
            PruneCoverCache();
        }

        if (_coverCache.Count >= CoverCacheLimit || CoverCacheBytes() + bytes.LongLength > CoverCacheBudgetBytes)
        {
            // 淘汰到预算内仍放不下（单图接近预算 / 全部条目刚被 touch），放弃缓存这次。
            return;
        }

        _coverCache[cacheKey] = new CoverCacheEntry(bytes, contentType, DateTimeOffset.UtcNow + CoverCacheLifetime);
        StoreCoverOnDisk(cacheKey, bytes, contentType);
    }

    /// <summary>
    /// 封面二级缓存目录：%LOCALAPPDATA%\Zilux2\cache\covers。
    /// 页面滚动/重启会反复要同一批封面，落盘后这些请求就变成一次 2ms 的文件读。
    /// </summary>
    private static string CoverDiskRoot
    {
        get
        {
            var root = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "Zilux2",
                "cache",
                "covers");
            Directory.CreateDirectory(root);
            return root;
        }
    }

    private static string CoverDiskPath(string cacheKey)
    {
        var hash = SHA256.HashData(Encoding.UTF8.GetBytes(cacheKey));
        return Path.Combine(CoverDiskRoot, Convert.ToHexString(hash, 0, 16).ToLowerInvariant() + ".img");
    }

    private static bool TryReadCoverFromDisk(string cacheKey, out byte[] bytes, out string contentType)
    {
        bytes = Array.Empty<byte>();
        contentType = "image/jpeg";
        try
        {
            var path = CoverDiskPath(cacheKey);
            if (!File.Exists(path))
            {
                return false;
            }

            var info = new FileInfo(path);
            // 太旧就当没有（上游可能已经换图），交给回源刷新。
            if (DateTime.UtcNow - info.LastWriteTimeUtc > CoverDiskLifetime)
            {
                return false;
            }

            bytes = File.ReadAllBytes(path);
            if (bytes.Length == 0)
            {
                return false;
            }

            // 类型靠魔数判断，避免为每个文件再存元数据。
            contentType = bytes.Length > 8 && bytes[0] == 0x89 && bytes[1] == 0x50
                ? "image/png"
                : bytes.Length > 3 && bytes[0] == 0x52 && bytes[1] == 0x49 && bytes[2] == 0x46 && bytes[3] == 0x46
                    ? "image/webp"
                    : "image/jpeg";
            return true;
        }
        catch (Exception exception) when (exception is IOException or UnauthorizedAccessException)
        {
            return false;
        }
    }

    private static void StoreCoverOnDisk(string cacheKey, byte[] bytes, string contentType)
    {
        if (bytes.LongLength > CoverCacheMaxEntryBytes)
        {
            return;
        }

        try
        {
            var path = CoverDiskPath(cacheKey);
            var temp = path + ".tmp";
            File.WriteAllBytes(temp, bytes);
            File.Move(temp, path, overwrite: true);
        }
        catch (Exception exception) when (exception is IOException or UnauthorizedAccessException)
        {
            // 磁盘满/无权限都只是少一层缓存，不影响这次响应。
        }
    }

    private long CoverCacheBytes()
    {
        long total = 0;
        foreach (var pair in _coverCache)
        {
            total += pair.Value.Bytes.LongLength;
        }

        return total;
    }

    private void PruneCoverCache()
    {
        var now = DateTimeOffset.UtcNow;
        foreach (var pair in _coverCache)
        {
            if (pair.Value.ExpiresAt <= now)
            {
                _coverCache.TryRemove(pair.Key, out _);
            }
        }

        if (_coverCache.Count < CoverCacheLimit && CoverCacheBytes() <= CoverCacheBudgetBytes)
        {
            return;
        }

        // 按最后访问时间淘汰：老实现按字典枚举序砍，等于随机删，
        // 正在滚动的列表封面可能刚存就被删掉，下一页又回源。
        var order = new List<KeyValuePair<string, CoverCacheEntry>>(_coverCache.Count);
        foreach (var pair in _coverCache)
        {
            order.Add(pair);
        }

        order.Sort((left, right) => left.Value.LastAccessUtc.CompareTo(right.Value.LastAccessUtc));
        foreach (var pair in order)
        {
            if (_coverCache.Count < CoverCacheLimit && CoverCacheBytes() <= CoverCacheBudgetBytes)
            {
                break;
            }

            _coverCache.TryRemove(pair.Key, out _);
        }
    }

    private bool ValidateToken(HttpListenerRequest request)
    {
        var provided = request.QueryString["token"];
        if (string.IsNullOrEmpty(provided))
        {
            var authorization = request.Headers["Authorization"];
            if (!string.IsNullOrEmpty(authorization) &&
                authorization.StartsWith("Bearer ", StringComparison.OrdinalIgnoreCase))
            {
                provided = authorization.Substring("Bearer ".Length).Trim();
            }
        }

        if (string.IsNullOrEmpty(provided))
        {
            return false;
        }

        var providedBytes = Encoding.ASCII.GetBytes(provided);
        return providedBytes.Length == _tokenBytes.Length &&
               CryptographicOperations.FixedTimeEquals(providedBytes, _tokenBytes);
    }

    private IOnlineMusicProvider? GetProvider(string source) =>
        _providers.TryGetValue(source, out var provider) ? provider : null;

    private static bool IsValidKugouId(string id)
    {
        var parts = id.Split('|');
        if (parts.Length < 2)
        {
            return false;
        }

        var hash = parts[0];
        return hash.Length is >= 8 and <= 64 && hash.All(char.IsAsciiLetterOrDigit);
    }

    internal static bool IsValidTrackId(string source, string id) =>
        source switch
        {
            "netease" => id.Length is > 0 and <= 20 && id.All(char.IsAsciiDigit),
            "qq" => id.Length is > 0 and <= 64 && id.All(char.IsAsciiLetterOrDigit),
            // 酷狗：hash|时长秒|专辑id|MixSongID，歌词接口需要前三项
            "kugou" => IsValidKugouId(id),
            // 无名音乐（实验）：32 位十六进制 md5
            "mvmp3" => id.Length == 32 && id.All(char.IsAsciiHexDigit),
            // 汽水：mediaId|vid|mediaType（媒体 id 数字开头，后两段是上游原样标识）
            "soda" => IsValidSodaId(id),
            _ => false,
        };

    /// <summary>
    /// 汽水曲目 id = <c>mediaId|vid|mediaType</c>（见 <c>SodaProvider.MapTrack</c>）。
    /// 缺 vid/mediaType 时 provider 会自己兜底，所以这里只要求三段都存在且首段是数字。
    /// </summary>
    private static bool IsValidSodaId(string id)
    {
        if (id.Length is 0 or > 200)
        {
            return false;
        }

        var parts = id.Split('|');
        return parts.Length == 3
            && parts[0].Length is > 0 and <= 32
            && parts[0].All(char.IsAsciiDigit)
            && parts[1].Length is > 0 and <= 96
            && parts[2].Length is > 0 and <= 16;
    }

    /// <summary>
    /// 上游封面地址时而给 http（甚至协议相对 //），页面在 https 环境下加载会被拦，
    /// 这里统一升级成 https 再走白名单校验。
    /// </summary>
    private static string NormalizeCoverKey(string key)
    {
        if (key.StartsWith("//", StringComparison.Ordinal))
        {
            return "https:" + key;
        }

        if (!key.StartsWith("http://", StringComparison.OrdinalIgnoreCase))
        {
            return key;
        }

        // D-34：按 host 边界判断，不能用 Contains（evil-music.126.net.evil.com 会被误判）。
        if (!Uri.TryCreate(key, UriKind.Absolute, out var parsed) ||
            !string.Equals(parsed.Scheme, Uri.UriSchemeHttp, StringComparison.OrdinalIgnoreCase))
        {
            return key;
        }

        var host = parsed.Host;
        var knownCoverHost =
            host.Equals("music.126.net", StringComparison.OrdinalIgnoreCase) ||
            host.EndsWith(".music.126.net", StringComparison.OrdinalIgnoreCase) ||
            host.Equals("qq.com", StringComparison.OrdinalIgnoreCase) ||
            host.EndsWith(".qq.com", StringComparison.OrdinalIgnoreCase) ||
            host.Equals("qpic.cn", StringComparison.OrdinalIgnoreCase) ||
            host.EndsWith(".qpic.cn", StringComparison.OrdinalIgnoreCase) ||
            host.Equals("gtimg.cn", StringComparison.OrdinalIgnoreCase) ||
            host.EndsWith(".gtimg.cn", StringComparison.OrdinalIgnoreCase) ||
            host.Equals("gtimg.com", StringComparison.OrdinalIgnoreCase) ||
            host.EndsWith(".gtimg.com", StringComparison.OrdinalIgnoreCase) ||
            host.Equals("kugou.com", StringComparison.OrdinalIgnoreCase) ||
            host.EndsWith(".kugou.com", StringComparison.OrdinalIgnoreCase) ||
            host.Equals("kgimg.com", StringComparison.OrdinalIgnoreCase) ||
            host.EndsWith(".kgimg.com", StringComparison.OrdinalIgnoreCase);
        return knownCoverHost ? "https://" + key["http://".Length..] : key;
    }

    /// <summary>把要拒绝的 key 截断成一行，方便日志排查。</summary>
    private static string Describe(string value)
    {
        var text = value.Length > 180 ? value[..180] : value;
        return text.Replace(((char)10).ToString(), " ").Replace(((char)13).ToString(), " ");
    }

    private static bool IsAllowedNeteaseCoverUrl(string value)
    {
        if (!Uri.TryCreate(value, UriKind.Absolute, out var uri))
        {
            return false;
        }

        return string.Equals(uri.Scheme, Uri.UriSchemeHttps, StringComparison.OrdinalIgnoreCase) &&
               uri.Host.EndsWith(".music.126.net", StringComparison.OrdinalIgnoreCase);
    }

    /// <summary>无名音乐（mvmp3.com）的封面来自酷狗图床，只放行 imge.kugou.com / *.kgimg.com。</summary>
    private static bool IsAllowedMvmp3CoverUrl(string value)
    {
        if (!Uri.TryCreate(value, UriKind.Absolute, out var uri))
        {
            return false;
        }

        if (!string.Equals(uri.Scheme, Uri.UriSchemeHttps, StringComparison.OrdinalIgnoreCase))
        {
            return false;
        }

        var host = uri.Host;
        // D-33：必须按 host 边界匹配，不能放行 evilkgimg.com / evilimge.kugou.com。
        return host.Equals("imge.kugou.com", StringComparison.OrdinalIgnoreCase) ||
               host.EndsWith(".kugou.com", StringComparison.OrdinalIgnoreCase) ||
               host.Equals("kgimg.com", StringComparison.OrdinalIgnoreCase) ||
               host.EndsWith(".kgimg.com", StringComparison.OrdinalIgnoreCase);
    }

    /// <summary>历史记录里存的封面是本机代理 URL，端口/token 每次启动都会变，重建一次。</summary>
    private OnlineTrack RebindStoredTrack(OnlineTrack track)
    {
        var cover = track.Cover;
        if (!string.IsNullOrEmpty(cover) &&
            Uri.TryCreate(cover, UriKind.Absolute, out var uri) &&
            uri.AbsolutePath.EndsWith("/api/cover", StringComparison.OrdinalIgnoreCase))
        {
            var key = QueryValue(uri.Query, "key");
            if (!string.IsNullOrEmpty(key))
            {
                var source = QueryValue(uri.Query, "source");
                return track with
                {
                    Cover = BuildCoverUrl(string.IsNullOrEmpty(source) ? track.Source : source, key),
                };
            }
        }

        return track;
    }

    private static string? QueryValue(string query, string name)
    {
        foreach (var part in query.TrimStart('?').Split('&', StringSplitOptions.RemoveEmptyEntries))
        {
            var index = part.IndexOf('=');
            if (index <= 0 || !part.AsSpan(0, index).Equals(name, StringComparison.OrdinalIgnoreCase))
            {
                continue;
            }

            return Uri.UnescapeDataString(part[(index + 1)..]);
        }

        return null;
    }

    private string BuildCoverUrl(string source, string? coverKey)
    {
        if (string.IsNullOrEmpty(coverKey))
        {
            return string.Empty;
        }

        return $"http://127.0.0.1:{Port}/api/cover?source={Uri.EscapeDataString(source)}" +
               $"&key={Uri.EscapeDataString(coverKey)}&token={Uri.EscapeDataString(_token)}";
    }

    private static string RemoveQueryParam(string url, string name)
    {
        if (!Uri.TryCreate(url, UriKind.Absolute, out var uri))
        {
            return url;
        }

        var kept = uri.Query.TrimStart('?')
            .Split('&', StringSplitOptions.RemoveEmptyEntries)
            .Where(part =>
            {
                var index = part.IndexOf('=');
                var key = index > 0 ? part[..index] : part;
                return !key.Equals(name, StringComparison.OrdinalIgnoreCase);
            })
            .ToArray();
        var builder = new UriBuilder(uri) { Query = string.Join('&', kept) };
        return builder.Uri.ToString();
    }

    private static string UpgradeQqCoverSize(string url, string size)
    {
        var replaced = Regex.Replace(url, @"R\d+x\d+", "R" + size);
        if (!string.Equals(replaced, url, StringComparison.Ordinal))
        {
            return replaced;
        }

        // D-41：部分 QQ 封面 URL 没有 R{w}x{h} 段（如 T002M000...），补一段再请求，
        // 避免高清参数在正则不匹配时静默失效。
        return Regex.Replace(url, @"(T002)(R\d+x\d+)?(M000)", "$1R" + size + "$3");
    }

    private static bool IsAllowedQqCoverUrl(string value)
    {
        if (!Uri.TryCreate(value, UriKind.Absolute, out var uri) ||
            !string.Equals(uri.Scheme, Uri.UriSchemeHttps, StringComparison.OrdinalIgnoreCase))
        {
            return false;
        }

        var host = uri.Host;
        return host.EndsWith(".qq.com", StringComparison.OrdinalIgnoreCase) ||
               host.EndsWith(".qpic.cn", StringComparison.OrdinalIgnoreCase) ||
               host.Equals("qpic.cn", StringComparison.OrdinalIgnoreCase) ||
               host.EndsWith(".gtimg.cn", StringComparison.OrdinalIgnoreCase) ||
               host.EndsWith(".gtimg.com", StringComparison.OrdinalIgnoreCase) ||
               host.EndsWith(".qlogo.cn", StringComparison.OrdinalIgnoreCase) ||
               host.Equals("qlogo.cn", StringComparison.OrdinalIgnoreCase);
    }

    // 只信任应用自己托管的页面与固定回环端口的直播歌词源；不通配 Origin，也不答 Private Network Access。
    // 直播歌词的浏览器源需要用 <img crossOrigin> / canvas 读取同一宿主 /api/cover 返回的封面像素与配色；
    // 它运行在 127.0.0.1:48620（LiveLyricsServer.FixedPort），与此处在线源使用不同端口，属于跨源请求。
    private static readonly string[] AllowedCorsOrigins =
    {
        "https://zilux2.local",
        $"http://127.0.0.1:{LiveLyricsServer.FixedPort}",
        $"http://localhost:{LiveLyricsServer.FixedPort}",
    };

    private void ApplyCors(HttpListenerContext context)
    {
        var response = context.Response;
        response.Headers["Access-Control-Expose-Headers"] = "Content-Length, Content-Range, Accept-Ranges";
        // Vary 必须无条件写：封面这类资源会先被 CSS/背景用「没有 Origin」的方式取一次进 HTTP 缓存，
        // 如果那条响应没带 Vary: Origin，之后页面里带 crossOrigin 的 <img>（要拿像素画布/纹理）
        // 就会命中这条没有 ACAO 的缓存，浏览器按 CORS 失败处理 —— 表现是「图能看，但取不到像素」。
        response.Headers["Vary"] = "Origin";
        var origin = context.Request.Headers["Origin"];
        if (string.IsNullOrEmpty(origin) || !IsAllowedCorsOrigin(origin))
        {
            return;
        }

        response.Headers["Access-Control-Allow-Origin"] = origin;
        // 壁纸 v2 用 PUT/DELETE（编辑素材、删素材、改序列），预检必须放行，否则页面里
        // 的 fetch 会在 OPTIONS 阶段被拒、前端只能看到一个 "无法连接在线源" 的假网络错误。
        response.Headers["Access-Control-Allow-Methods"] = "GET,POST,PUT,DELETE,OPTIONS";
        response.Headers["Access-Control-Allow-Headers"] = "Authorization, Content-Type";
        response.Headers["Access-Control-Max-Age"] = "600";
    }

    private bool IsAllowedCorsOrigin(string origin) =>
        AllowedCorsOrigins.Any(allowed => string.Equals(allowed, origin, StringComparison.OrdinalIgnoreCase)) ||
        string.Equals(origin, $"http://127.0.0.1:{Port}", StringComparison.OrdinalIgnoreCase) ||
        string.Equals(origin, $"http://localhost:{Port}", StringComparison.OrdinalIgnoreCase);

    private static string ReadString(JsonElement element, string name) =>
        element.TryGetProperty(name, out var value) && value.ValueKind == JsonValueKind.String
            ? value.GetString() ?? string.Empty
            : string.Empty;

    private static string JsonEscapeText(string value) => value.Replace("\\", "\\\\").Replace("\"", "\\\"");

    private static long MeasureDirectory(string dir)
    {
        long total = 0;
        try
        {
            foreach (var file in Directory.EnumerateFiles(dir, "*", SearchOption.AllDirectories))
            {
                try
                {
                    total += new FileInfo(file).Length;
                }
                catch
                {
                    // 同上：并发写入/已删除都忽略。
                }
            }
        }
        catch
        {
            // 权限或并发删除：按已统计部分返回。
        }

        return total;
    }

    private static void WriteJson(HttpListenerContext context, int status, string json)
    {
        var bytes = Encoding.UTF8.GetBytes(json);
        var response = context.Response;
        response.StatusCode = status;
        response.ContentType = "application/json; charset=utf-8";
        response.ContentLength64 = bytes.Length;
        response.OutputStream.Write(bytes, 0, bytes.Length);
    }

    private void WriteBinary(HttpListenerContext context, int status, byte[] bytes, string contentType)
    {
        var response = context.Response;
        // 封面等二进制响应也要带 CORS：页面需要用 canvas 取封面像素做主题色
        ApplyCors(context);
        response.StatusCode = status;
        response.ContentType = contentType;
        response.Headers["Cache-Control"] = "private, max-age=3600";
        response.ContentLength64 = bytes.Length;
        response.OutputStream.Write(bytes, 0, bytes.Length);
    }

    private static int WriteUnauthorized(HttpListenerContext context) =>
        WriteError(context, 401, "unauthorized", "缺少或无效的 token");

    private static int WriteError(HttpListenerContext context, int status, string code, string message)
    {
        var error = new ErrorResponse { Error = code, Message = message };
        WriteJson(context, status, JsonSerializer.Serialize(error, OnlineJsonContext.Default.ErrorResponse));
        return status;
    }

    /// <summary>本地曲库歌手头像：按名字在网易云搜索歌手并回传头像图片，供 img 标签直接加载。</summary>
    private async Task<int> HandleArtistImageAsync(HttpListenerContext context)
    {
        var name = (context.Request.QueryString["name"] ?? string.Empty).Trim();
        if (name.Length == 0)
        {
            return WriteError(context, 400, "bad-request", "缺少 name 参数");
        }

        try
        {
            var image = await _discover.GetNeteaseArtistImageAsync(name, _shutdown.Token).ConfigureAwait(false);
            if (image is null)
            {
                return WriteError(context, 404, "not-found", "没有找到该歌手的头像");
            }

            WriteBinary(context, 200, image.Value.Bytes, image.Value.ContentType);
            return 200;
        }
        catch (DiscoverException exception)
        {
            return WriteError(context, exception.Status, exception.Code, exception.Message);
        }
        catch (OperationCanceledException) when (_shutdown.IsCancellationRequested)
        {
            return WriteError(context, 503, "shutting-down", "宿主正在关闭");
        }
        catch (Exception exception)
        {
            OnlineHttp.Error("artist image request failed", exception);
            return WriteError(context, 502, "upstream-failed", "歌手头像请求失败：" + OnlineHttp.Describe(exception));
        }
    }

    /// <summary>封面主色：宿主侧解码图片统计占比最高颜色，绕开页面 canvas 跨域取不到像素的问题。</summary>
    private async Task<int> HandleCoverColorsAsync(HttpListenerContext context)
    {
        var query = context.Request.QueryString;
        var source = (query["source"] ?? string.Empty).Trim().ToLowerInvariant();
        var key = NormalizeCoverKey((query["key"] ?? string.Empty).Trim());
        if (key.Length == 0 || !TryResolveCoverUpstream(source, key, out var upstreamUrl, out var referer, out var cacheKey))
        {
            WriteJson(context, 200, "{\"dominant\":null,\"palette\":[]}");
            return 200;
        }

        byte[] bytes;
        if (!_coverCache.TryGetValue(cacheKey, out var cached) || cached.ExpiresAt <= DateTimeOffset.UtcNow)
        {
            try
            {
                var upstream = await OnlineHttp.FetchBytesAsync(upstreamUrl, referer, CoverTimeout, _shutdown.Token)
                    .ConfigureAwait(false);
                bytes = upstream.Bytes;
                StoreCover(cacheKey, bytes, string.IsNullOrEmpty(upstream.ContentType) ? "image/jpeg" : upstream.ContentType);
            }
            catch (Exception exception) when (exception is not OperationCanceledException || !_shutdown.IsCancellationRequested)
            {
                OnlineHttp.Warn($"[cover-color] fetch failed source={source}: {exception.Message}");
                WriteJson(context, 200, "{\"dominant\":null,\"palette\":[]}");
                return 200;
            }
        }
        else
        {
            cached.LastAccessUtc = DateTimeOffset.UtcNow;
            bytes = cached.Bytes;
        }

        var colors = ComputeCoverColors(bytes);
        if (colors is null)
        {
            OnlineHttp.Warn($"[cover-color] decode failed source={source} bytes={bytes.Length}");
            WriteJson(context, 200, "{\"dominant\":null,\"palette\":[]}");
            return 200;
        }

        var paletteJson = string.Join(",", colors.Value.Palette.Select(item => "\"" + item + "\""));
        OnlineHttp.Info($"[cover-color] source={source} dominant={colors.Value.Dominant} palette={paletteJson}");
        WriteJson(context, 200, "{\"dominant\":\"" + colors.Value.Dominant + "\",\"palette\":[" + paletteJson + "]}");
        return 200;
    }

    private static bool TryResolveCoverUpstream(
        string source,
        string key,
        out string upstreamUrl,
        out string referer,
        out string cacheKey)
    {
        upstreamUrl = string.Empty;
        referer = string.Empty;
        cacheKey = string.Empty;
        switch (source)
        {
            case "netease" when IsAllowedNeteaseCoverUrl(key):
                upstreamUrl = key;
                referer = NeteaseProvider.RefererUrl;
                cacheKey = "netease|" + key;
                return true;
            case "qq" when IsAllowedQqCoverUrl(key):
                upstreamUrl = key;
                referer = QqProvider.RefererUrl;
                cacheKey = "qq|" + key;
                return true;
            case "qq" when key.Length is > 0 and <= 64 && key.All(char.IsAsciiLetterOrDigit):
                upstreamUrl = "https://y.gtimg.cn/music/photo_new/T002R300x300M000" + key + ".jpg";
                referer = QqProvider.RefererUrl;
                cacheKey = "qq|" + key;
                return true;
            case "kugou" when key.Length is > 0 and <= 32 && key.All(char.IsAsciiDigit):
                upstreamUrl = "https://imge.kugou.com/stdmusic/240/" + key + ".jpg";
                referer = KugouProvider.RefererUrl;
                cacheKey = "kugou|" + key;
                return true;
            default:
                return false;
        }
    }

    private static (string Dominant, List<string> Palette)? ComputeCoverColors(byte[] bytes)
    {
        try
        {
            using var stream = new MemoryStream(bytes);
            var decoder = BitmapDecoder.Create(stream, BitmapCreateOptions.DelayCreation, BitmapCacheOption.OnLoad);
            var frame = decoder.Frames.Count > 0 ? decoder.Frames[0] : null;
            if (frame is null || frame.PixelWidth <= 0 || frame.PixelHeight <= 0)
            {
                return null;
            }

            var source = new FormatConvertedBitmap(frame, PixelFormats.Bgra32, null, 0);
            var scale = Math.Min(40.0 / source.PixelWidth, 40.0 / source.PixelHeight);
            var width = Math.Max(1, (int)Math.Round(source.PixelWidth * scale));
            var height = Math.Max(1, (int)Math.Round(source.PixelHeight * scale));
            var scaled = new TransformedBitmap(source, new ScaleTransform(width / (double)source.PixelWidth, height / (double)source.PixelHeight));
            var stride = width * 4;
            var pixels = new byte[stride * height];
            scaled.CopyPixels(pixels, stride, 0);

            var buckets = new Dictionary<int, (long Count, long R, long G, long B)>();
            for (var index = 0; index < pixels.Length; index += 4)
            {
                var b = pixels[index];
                var g = pixels[index + 1];
                var r = pixels[index + 2];
                var a = pixels[index + 3];
                if (a < 128)
                {
                    continue;
                }
                var lum = 0.299 * r + 0.587 * g + 0.114 * b;
                var max = Math.Max(r, Math.Max(g, b));
                var min = Math.Min(r, Math.Min(g, b));
                if (lum < 26 || lum > 232 || max - min < 10)
                {
                    continue;
                }
                var bucketKey = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
                buckets.TryGetValue(bucketKey, out var bucket);
                buckets[bucketKey] = (bucket.Count + 1, bucket.R + r, bucket.G + g, bucket.B + b);
            }
            if (buckets.Count == 0)
            {
                return null;
            }

            var sorted = buckets.Values.OrderByDescending(item => item.Count).ToList();
            var picked = new List<(double R, double G, double B)>();
            foreach (var bucket in sorted)
            {
                var r = bucket.R / (double)bucket.Count;
                var g = bucket.G / (double)bucket.Count;
                var b = bucket.B / (double)bucket.Count;
                if (picked.Any(item => Math.Abs(item.R - r) + Math.Abs(item.G - g) + Math.Abs(item.B - b) < 44))
                {
                    continue;
                }
                picked.Add((r, g, b));
                if (picked.Count >= 6)
                {
                    break;
                }
            }
            if (picked.Count == 0)
            {
                return null;
            }

            var dominant = ToHex(picked[0]);
            var palette = picked.Select(ToHex).ToList();
            if (palette.Count == 1)
            {
                palette.Add(ShiftColor(picked[0], 26, 0.9, 1.14));
            }
            if (palette.Count == 2)
            {
                palette.Add(ShiftColor(picked[0], -30, 0.92, 0.8));
            }
            return (dominant, palette);
        }
        catch
        {
            return null;
        }
    }

    private static string ToHex((double R, double G, double B) color)
    {
        var r = Math.Max(0, Math.Min(255, (int)Math.Round(color.R)));
        var g = Math.Max(0, Math.Min(255, (int)Math.Round(color.G)));
        var b = Math.Max(0, Math.Min(255, (int)Math.Round(color.B)));
        return "#" + r.ToString("x2") + g.ToString("x2") + b.ToString("x2");
    }

    private static string ShiftColor((double R, double G, double B) color, double hueShift, double saturationScale, double valueScale)
    {
        var max = Math.Max(color.R, Math.Max(color.G, color.B));
        var min = Math.Min(color.R, Math.Min(color.G, color.B));
        var delta = max - min;
        var hue = 0.0;
        if (delta > 0.0001)
        {
            if (Math.Abs(max - color.R) < 0.0001)
            {
                hue = 60 * (((color.G - color.B) / delta) % 6);
            }
            else if (Math.Abs(max - color.G) < 0.0001)
            {
                hue = 60 * ((color.B - color.R) / delta + 2);
            }
            else
            {
                hue = 60 * ((color.R - color.G) / delta + 4);
            }
        }
        hue = ((hue + hueShift) % 360 + 360) % 360;
        var saturation = max <= 0 ? 0 : delta / max * saturationScale;
        var value = Math.Min(255, max * valueScale);
        var chroma = value * saturation;
        var x = chroma * (1 - Math.Abs(((hue / 60) % 2) - 1));
        var m = value - chroma;
        double r;
        double g;
        double b;
        if (hue < 60)
        {
            (r, g, b) = (chroma, x, 0);
        }
        else if (hue < 120)
        {
            (r, g, b) = (x, chroma, 0);
        }
        else if (hue < 180)
        {
            (r, g, b) = (0, chroma, x);
        }
        else if (hue < 240)
        {
            (r, g, b) = (0, x, chroma);
        }
        else if (hue < 300)
        {
            (r, g, b) = (x, 0, chroma);
        }
        else
        {
            (r, g, b) = (chroma, 0, x);
        }
        return ToHex((r + m, g + m, b + m));
    }

    /// <summary>
    /// 封面内存缓存条目。
    /// 为什么不是 record：命中要更新 <see cref="LastAccessUtc"/>（LRU 依据），record 的 init 属性改不了。
    /// </summary>
    private sealed class CoverCacheEntry
    {
        public CoverCacheEntry(byte[] bytes, string contentType, DateTimeOffset expiresAt)
        {
            Bytes = bytes;
            ContentType = contentType;
            ExpiresAt = expiresAt;
            LastAccessUtc = DateTimeOffset.UtcNow;
        }

        public byte[] Bytes { get; }

        public string ContentType { get; }

        public DateTimeOffset ExpiresAt { get; }

        public DateTimeOffset LastAccessUtc { get; set; }
    }
}
