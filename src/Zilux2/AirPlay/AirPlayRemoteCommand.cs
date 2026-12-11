namespace Zilux2.AirPlay;

/// <summary>
/// 接收端回传给发送端的一条控制命令。
/// <para>
/// AirPlay 2 的反控不是发送端去轮询，而是接收端自己发起：在 HomePod 上说「嘿 Siri，暂停」时，
/// 接收端会在发送端 SETUP 里登记的 controlPort 上发 <c>POST /command</c> + 二进制 plist，
/// 或者从 HAP 加密事件通道发同样的请求；发送端只负责接住、归一化并让页面播放器执行。
/// 枚举值就是页面能直接执行的原子动作，上层拿 <see cref="AirPlayRemoteCommand.Kind"/> switch 即可。
/// </para>
/// </summary>
internal enum AirPlayRemoteCommandKind
{
    Play,
    Pause,
    Stop,
    NextItem,
    PreviousItem,

    /// <summary>绝对音量（见 <see cref="AirPlayRemoteCommand.Volume"/>）或相对音量步进（Volume 为 null）。</summary>
    SetVolume,

    /// <summary>播放/暂停二态切换（HomePod 单击、遥控器播放键）。</summary>
    Toggle,

    /// <summary>绝对位置跳转（见 <see cref="AirPlayRemoteCommand.PositionMilliseconds"/>）。</summary>
    Seek,

    /// <summary>快进（HomePod 上「快进」/遥控器右扫）；相对步进，具体秒数由上层决定。</summary>
    FastForward,

    /// <summary>快退（同上，方向相反）。</summary>
    Rewind,

    /// <summary>切到随机播放（6 = advanceShuffleMode）。</summary>
    Shuffle,

    /// <summary>切到单曲循环（7 = advanceRepeatMode）。</summary>
    Repeat,

    /// <summary>播放队列里指定的一项（见 <see cref="AirPlayRemoteCommand.QueueIndex"/>）。</summary>
    QueueItem,

    /// <summary>确定是命令，但字面量不在已知表里；保留 RawCommand 供日志和下一轮扩展。</summary>
    Unknown,
}

/// <summary>
/// 归一化后的远端控制命令。做成 record 是为了让上层能直接
/// <c>switch (command.Kind)</c>，不必再碰 plist 字典或自己做类型判断。
/// </summary>
/// <param name="Kind">归一化后的动作。</param>
/// <param name="RawCommand">
/// 接收端原始字面量（<c>"pause"</c>、<c>"nextitem"</c>、MediaRemote 数字 <c>"4"</c> 等）。
/// 只用于日志和上层兜底，不要拿它做分派。
/// </param>
/// <param name="Volume">
/// 绝对音量，统一为 <b>0..100 百分比</b>（不是 dB，也不是 0..1 单位值）。换算规则：
/// 接收端给 dB 时 <c>percent = 100 + dB * 100 / 30</c>（dB 域 -30..0，0 = 满音量；
/// -144 这类静音哨兵按 0，0xFFFF 这类「最大」哨兵按 100）；给 dvlc 单位值（0..1）时乘 100。
/// 相对音量（<c>volumeup</c>/<c>volumedown</c>）以及不涉及音量的命令为 <c>null</c>。
/// </param>
/// <param name="Channel">
/// 命令从哪条通道进来：<c>"control"</c>（UDP controlPort）或 <c>"event"</c>（HAP 事件通道）。
/// 只用于日志定位；HomePod 上两者都可能出现。
/// </param>
/// <param name="PositionMilliseconds">
/// 命令携带的播放位置（毫秒）。<see cref="AirPlayRemoteCommandKind.Seek"/> 时是目标位置，
/// 其它命令上出现时只是接收端顺带带过来的进度，可作参考。
/// </param>
/// <param name="QueueIndex">
/// 命令指向的播放队列下标（<see cref="AirPlayRemoteCommandKind.QueueItem"/>）。
/// 接收端给的标识可能是字符串数字，读不出来就保持 <c>null</c>。
/// </param>
internal sealed record AirPlayRemoteCommand(
    AirPlayRemoteCommandKind Kind,
    string RawCommand,
    double? Volume,
    string Channel = "control",
    long? PositionMilliseconds = null,
    int? QueueIndex = null);

/// <summary>
/// 接收端回读的播放状态（事件通道里的 <c>updateInfo</c> / <c>updateMRNowPlayingInfo</c>）。
/// 只用来校准页面进度与播放态，不是命令，不要当成遥控动作执行。
/// </summary>
/// <param name="IsPlaying">接收端认为是否正在播放；plist 里没有就 <c>null</c>。</param>
/// <param name="PositionMilliseconds">接收端报告的播放位置；没有就 <c>null</c>。</param>
/// <param name="RawType">原始 type 字面量，排障用。</param>
internal sealed record AirPlayPlaybackState(
    bool? IsPlaying,
    long? PositionMilliseconds,
    string? RawType);
