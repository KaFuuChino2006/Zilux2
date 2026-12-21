namespace Zilux2.AirPlay;

/// <summary>
/// Host-side DTO for one discovered receiver. Deliberately independent from the mDNS
/// implementation so the session orchestration (and the web contract payload) stays stable
/// while discovery internals evolve.
/// </summary>
internal sealed class AirPlayDeviceInfo
{
    /// <summary>Stable identifier used by the page (`airplay.connect`).</summary>
    public required string Id { get; init; }

    public required string Name { get; init; }

    public required string Host { get; init; }

    /// <summary>mDNS 公布的硬件地址（AP2 SETUP 的 deviceID）；未知时为空，由传输层回退。</summary>
    public string? HardwareAddress { get; init; }

    /// <summary>RAOP/AirPlay RTSP port; 7000 for AirPlay, 5000 for classic RAOP devices.</summary>
    public int Port { get; init; } = 7000;

    public string? Model { get; init; }

    /// <summary>TXT 的 <c>am</c>（Apple 型号标识，如 <c>AudioAccessory5,1</c>）；第三方设备常为空。</summary>
    public string? ModelName { get; init; }

    /// <summary>
    /// 图标分类，取值见 <see cref="AirPlayDeviceKinds"/>：页面按它画 HomePod / HomePod mini /
    /// Mac / Apple TV 的图标，未知设备回落到默认图标。
    /// </summary>
    public string Kind { get; init; } = AirPlayDeviceKinds.Unknown;

    /// <summary>
    /// Bonjour TXT 的 <c>gid</c>：HomePod 立体声对的两只共享同一个值。非空表示这可能是成对
    /// 设备，投送时两路 SETUP 带同一个 <c>groupUUID</c>，接收端才会把两只当一组播。
    /// </summary>
    public string? GroupId { get; init; }

    /// <summary>True when the TXT record says the device asks for a password.</summary>
    public bool RequiresPassword { get; init; }

    /// <summary>True when the device advertises AirPlay 2 (vv / new srcvers).</summary>
    public bool SupportsAirPlay2 { get; init; }
}

/// <summary>
/// Zero-dependency mDNS discovery contract. Implementations raise <see cref="DevicesChanged"/>
/// from a background thread; consumers must marshal to their own thread.
/// </summary>
internal interface IAirPlayDeviceDiscovery : IDisposable
{
    event Action<IReadOnlyList<AirPlayDeviceInfo>>? DevicesChanged;

    bool IsRunning { get; }

    void Start();

    void Stop();

    /// <summary>Ask for an immediate re-query (safe to call while scanning).</summary>
    void Refresh();
}
