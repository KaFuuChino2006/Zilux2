using System.IO;
using System.Runtime.InteropServices;

namespace Zilux2.Audio;

/// <summary>一个活动播放设备（WASAPI 端点）。<see cref="Id"/> 是端点 ID，可直接交给 IPolicyConfig。</summary>
internal sealed record SystemAudioOutputDevice(string Id, string Name, bool IsDefault);

/// <summary>
/// Windows 默认播放设备的枚举与切换。
///
/// 只服务「切换系统输出」这一个功能：枚举活动播放端点（IMMDeviceEnumerator），用
/// IPolicyConfig::SetDefaultEndpoint 切换系统默认设备。它不碰本软件自己的音频通道——
/// 软件内的输出选择在页面侧用 Web Audio / 媒体元素的 setSinkId 完成，两条链路互不相干。
/// </summary>
internal static class SystemAudioOutputService
{
    private const int DataFlowRender = 0;
    private const int DeviceStateActive = 0x00000001;
    private const int RoleConsole = 0;
    private const int RoleMultimedia = 1;
    private const int RoleCommunications = 2;
    private const int StgmRead = 0;
    private const int VtLpwstr = 31;

    private static readonly PropertyKey PkeyDeviceFriendlyName = new()
    {
        FormatId = new Guid("A45C254E-DF1C-4EFD-8020-67D146A850E0"),
        PropertyId = 14,
    };

    /// <summary>当前默认播放设备（eConsole）；没有设备时返回 null。</summary>
    public static SystemAudioOutputDevice? CurrentDefault()
    {
        return List().FirstOrDefault(device => device.IsDefault);
    }

    /// <summary>
    /// 只取「当前默认播放设备」的端点 ID，不枚举全部端点、不读友好名。
    ///
    /// 用于 2.5s 一次的设备变化轮询：<see cref="List"/> 会枚举所有活动端点并逐个读
    /// PKEY_Device_FriendlyName（COM + 属性存储，单次数毫秒），空闲时也能吃掉约 10% 单核。
    /// </summary>
    public static string? CurrentDefaultId()
    {
        LoopbackCapture.IMMDeviceEnumerator? enumerator = null;
        LoopbackCapture.IMMDevice? device = null;
        try
        {
            enumerator = (LoopbackCapture.IMMDeviceEnumerator)new LoopbackCapture.MMDeviceEnumeratorComObject();
            if (enumerator.GetDefaultAudioEndpoint(DataFlowRender, RoleConsole, out device) < 0 || device is null)
            {
                return null;
            }

            var id = GetDeviceId(device);
            return string.IsNullOrEmpty(id) ? null : id;
        }
        catch (Exception exception)
        {
            HostLog.Warn($"[audioOutput] default id failed: {exception.GetType().Name}: {exception.Message}");
            return null;
        }
        finally
        {
            Release(device);
            Release(enumerator);
        }
    }

    /// <summary>枚举全部活动播放设备（按系统枚举顺序，标记当前默认项）。</summary>
    public static IReadOnlyList<SystemAudioOutputDevice> List()
    {
        var result = new List<SystemAudioOutputDevice>();
        LoopbackCapture.IMMDeviceEnumerator? enumerator = null;
        try
        {
            enumerator = (LoopbackCapture.IMMDeviceEnumerator)new LoopbackCapture.MMDeviceEnumeratorComObject();
            string? defaultId = null;
            if (enumerator.GetDefaultAudioEndpoint(DataFlowRender, RoleConsole, out var defaultDevice) >= 0 &&
                defaultDevice is not null)
            {
                defaultId = GetDeviceId(defaultDevice);
                Release(defaultDevice);
            }

            if (enumerator.EnumAudioEndpoints(DataFlowRender, DeviceStateActive, out var collection) < 0 ||
                collection is null)
            {
                return result;
            }

            try
            {
                if (collection.GetCount(out var count) < 0)
                {
                    return result;
                }

                for (uint index = 0; index < count; index++)
                {
                    if (collection.Item(index, out var device) < 0 || device is null)
                    {
                        continue;
                    }

                    try
                    {
                        var id = GetDeviceId(device);
                        if (string.IsNullOrEmpty(id))
                        {
                            continue;
                        }

                        result.Add(new SystemAudioOutputDevice(id, GetFriendlyName(device) ?? id, id == defaultId));
                    }
                    finally
                    {
                        Release(device);
                    }
                }
            }
            finally
            {
                Release(collection);
            }
        }
        catch (Exception exception)
        {
            HostLog.Warn($"[audioOutput] enumerate failed: {exception.GetType().Name}: {exception.Message}");
        }
        finally
        {
            Release(enumerator);
        }

        return result;
    }

    /// <summary>
    /// 按浏览器 enumerateDevices 暴露的友好名称查找本机活动播放设备。
    /// 浏览器只给名称不给端点 ID，这里做精确匹配（忽略大小写），再退回双向包含匹配。
    /// </summary>
    public static string? FindRenderDeviceIdByName(string? friendlyName)
    {
        var wanted = friendlyName?.Trim();
        if (string.IsNullOrEmpty(wanted)) return null;
        var devices = List();
        foreach (var device in devices)
        {
            if (string.Equals(device.Name, wanted, StringComparison.OrdinalIgnoreCase)) return device.Id;
        }
        foreach (var device in devices)
        {
            if (device.Name.Contains(wanted, StringComparison.OrdinalIgnoreCase) ||
                wanted.Contains(device.Name, StringComparison.OrdinalIgnoreCase))
            {
                return device.Id;
            }
        }
        return null;
    }

    /// <summary>
    /// 设置指定播放端点的系统音量（0–1）。麦克风混音使用：CABLE Input 端点音量经常被 Windows
    /// 或用户压到 20–50%，页面增益再高也会被端点音量乘掉。
    /// </summary>
    public static bool SetEndpointVolume(string deviceId, float volume)
    {
        if (string.IsNullOrWhiteSpace(deviceId))
        {
            return false;
        }

        LoopbackCapture.IMMDeviceEnumerator? enumerator = null;
        LoopbackCapture.IMMDevice? device = null;
        IAudioEndpointVolume? endpoint = null;
        try
        {
            enumerator = (LoopbackCapture.IMMDeviceEnumerator)new LoopbackCapture.MMDeviceEnumeratorComObject();
            if (enumerator.GetDevice(deviceId, out device) < 0 || device is null)
            {
                return false;
            }

            var iid = typeof(IAudioEndpointVolume).GUID;
            if (device.Activate(ref iid, 23, IntPtr.Zero, out var activated) < 0 ||
                activated is not IAudioEndpointVolume endpointVolume)
            {
                return false;
            }

            endpoint = endpointVolume;
            endpoint.SetMasterVolumeLevelScalar(Math.Clamp(volume, 0f, 1f), Guid.Empty);
            endpoint.SetMute(false, Guid.Empty);
            HostLog.Info($"[audioOutput] endpoint volume device={deviceId} volume={Math.Clamp(volume, 0f, 1f):F2}");
            return true;
        }
        catch (Exception exception)
        {
            HostLog.Warn($"[audioOutput] set endpoint volume failed: {exception.GetType().Name}: {exception.Message}");
            return false;
        }
        finally
        {
            if (endpoint is not null)
            {
                Marshal.ReleaseComObject(endpoint);
            }

            if (device is not null)
            {
                Marshal.ReleaseComObject(device);
            }

            if (enumerator is not null)
            {
                Marshal.ReleaseComObject(enumerator);
            }
        }
    }

    /// <summary>
    /// 静音/取消静音系统默认播放端点。整台电脑投送时用：本机扬声器静音，声音只从接收端出。
    /// 注意：部分设备在端点静音后 loopback 采集会变全零，调用方需要有自己的兜底检测。
    /// </summary>
    public static bool SetDefaultMute(bool mute) => ApplyRenderSilence(mute);

    /// <summary>
    /// 上次静音时记下的每个端点原始音量（端点 id → 0..1），进程崩溃后靠它还原音量。
    /// </summary>
    private static readonly Dictionary<string, float> SavedVolumes = new(StringComparer.OrdinalIgnoreCase);
    private static readonly object SilenceGate = new();

    private static string SilenceStatePath => Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
        "Zilux2", "state", "render-silence.json");

    /// <summary>
    /// 把所有「活动」渲染端点静音 + 主音量拉到 0，并记下原音量；解除时逐个还原。
    /// <para>
    /// 为什么要全部端点而不是只动默认端点：用户的实际出声设备经常不是默认端点
    /// （前置面板 / HDMI / 2nd output），只静音默认端点会出现「日志说静音了，扬声器还在响」。
    /// 同时写音量 0 是因为有些 Realtek 驱动会忽略端点 mute 标志。
    /// </para>
    /// </summary>
    public static bool ApplyRenderSilence(bool mute)
    {
        lock (SilenceGate)
        {
            LoopbackCapture.IMMDeviceEnumerator? enumerator = null;
            IMMDeviceCollection? devices = null;
            var silenced = 0;
            var total = 0;

            try
            {
                if (mute)
                {
                    LoadSavedVolumes();
                }

                enumerator = (LoopbackCapture.IMMDeviceEnumerator)new LoopbackCapture.MMDeviceEnumeratorComObject();
                if (enumerator.EnumAudioEndpoints(DataFlowRender, 1, out devices) != 0 || devices is null)
                {
                    return false;
                }

                if (devices.GetCount(out var count) != 0)
                {
                    return false;
                }

                for (var index = 0u; index < count; index++)
                {
                    LoopbackCapture.IMMDevice? device = null;
                    IAudioEndpointVolume? endpoint = null;
                    try
                    {
                        if (devices.Item(index, out device) != 0 || device is null)
                        {
                            continue;
                        }

                        total++;

                        if (device.GetId(out var deviceId) != 0 || string.IsNullOrWhiteSpace(deviceId))
                        {
                            continue;
                        }

                        var iid = typeof(IAudioEndpointVolume).GUID;
                        if (device.Activate(ref iid, 23, IntPtr.Zero, out var activated) != 0 ||
                            activated is not IAudioEndpointVolume endpointVolume)
                        {
                            continue;
                        }

                        endpoint = endpointVolume;

                        if (mute)
                        {
                            if (!SavedVolumes.ContainsKey(deviceId) &&
                                endpoint.GetMasterVolumeLevelScalar(out var current) >= 0)
                            {
                                SavedVolumes[deviceId] = current;
                            }

                            var hr = endpoint.SetMute(true, Guid.Empty);
                            var hr2 = endpoint.SetMasterVolumeLevelScalar(0f, Guid.Empty);
                            var mutedOk = endpoint.GetMute(out var nowMuted) >= 0 && nowMuted;
                            var quietOk = endpoint.GetMasterVolumeLevelScalar(out var nowVolume) >= 0 && nowVolume <= 0.001f;
                            if (mutedOk || quietOk)
                            {
                                silenced++;
                            }
                            else
                            {
                                HostLog.Warn(
                                    $"[audioOutput] silence ignored on {deviceId} (mute hr=0x{hr:X8} muted={nowMuted} " +
                                    $"volume hr=0x{hr2:X8} volume={nowVolume:F3})");
                            }
                        }
                        else
                        {
                            endpoint.SetMute(false, Guid.Empty);
                            if (SavedVolumes.TryGetValue(deviceId, out var saved))
                            {
                                endpoint.SetMasterVolumeLevelScalar(saved, Guid.Empty);
                            }
                        }
                    }
                    catch (Exception exception)
                    {
                        HostLog.Warn($"[audioOutput] silence endpoint #{index}: {exception.GetType().Name}: {exception.Message}");
                    }
                    finally
                    {
                        ReleaseQuietly(endpoint);
                        ReleaseQuietly(device);
                    }
                }

                if (mute)
                {
                    SaveSavedVolumes();
                    HostLog.Info($"[audioOutput] render silence on: {silenced}/{total} endpoints muted");
                    return silenced > 0;
                }

                SavedVolumes.Clear();
                DeleteSavedVolumes();
                HostLog.Info($"[audioOutput] render silence off: {total} endpoints restored");
                return true;
            }
            catch (Exception exception)
            {
                HostLog.Warn($"[audioOutput] render silence failed: {exception.GetType().Name}: {exception.Message}");
                return false;
            }
            finally
            {
                ReleaseQuietly(devices);
                ReleaseQuietly(enumerator);
            }
        }
    }

    /// <summary>启动时把上次残留的静音/音量还原掉（进程被杀导致的「电脑一直没声」）。</summary>
    public static void RestoreRenderSilenceOnStartup()
    {
        try
        {
            if (!File.Exists(SilenceStatePath))
            {
                return;
            }

            LoadSavedVolumes();
            HostLog.Info($"[audioOutput] restoring {SavedVolumes.Count} endpoint volume(s) left by a previous run");
            ApplyRenderSilence(false);
        }
        catch (Exception exception)
        {
            HostLog.Warn($"[audioOutput] restore render silence failed: {exception.GetType().Name}: {exception.Message}");
        }
    }

    private static void LoadSavedVolumes()
    {
        try
        {
            if (!File.Exists(SilenceStatePath))
            {
                return;
            }

            var json = File.ReadAllText(SilenceStatePath);
            var map = System.Text.Json.JsonSerializer.Deserialize<Dictionary<string, float>>(json);
            if (map is null)
            {
                return;
            }

            foreach (var pair in map)
            {
                SavedVolumes[pair.Key] = pair.Value;
            }
        }
        catch
        {
        }
    }

    private static void SaveSavedVolumes()
    {
        try
        {
            var directory = Path.GetDirectoryName(SilenceStatePath);
            if (!string.IsNullOrEmpty(directory))
            {
                Directory.CreateDirectory(directory);
            }

            File.WriteAllText(
                SilenceStatePath,
                System.Text.Json.JsonSerializer.Serialize(SavedVolumes));
        }
        catch (Exception exception)
        {
            HostLog.Warn($"[audioOutput] save silence state failed: {exception.GetType().Name}: {exception.Message}");
        }
    }

    private static void DeleteSavedVolumes()
    {
        try
        {
            if (File.Exists(SilenceStatePath))
            {
                File.Delete(SilenceStatePath);
            }
        }
        catch
        {
        }
    }

    private static void ReleaseQuietly(object? comObject)
    {
        if (comObject is null)
        {
            return;
        }

        try
        {
            if (Marshal.IsComObject(comObject))
            {
                Marshal.ReleaseComObject(comObject);
            }
        }
        catch
        {
        }
    }

    /// <summary>
    /// 读系统默认播放端点的音量（0–1）与静音状态。音量胶囊（OSD）用，轮询调用。
    /// </summary>
    public static bool TryGetDefaultVolume(out float volume, out bool muted)
    {
        volume = 0f;
        muted = false;
        LoopbackCapture.IMMDeviceEnumerator? enumerator = null;
        LoopbackCapture.IMMDevice? device = null;
        IAudioEndpointVolume? endpoint = null;
        try
        {
            enumerator = (LoopbackCapture.IMMDeviceEnumerator)new LoopbackCapture.MMDeviceEnumeratorComObject();
            if (enumerator.GetDefaultAudioEndpoint(DataFlowRender, RoleConsole, out device) < 0 || device is null)
            {
                return false;
            }

            var iid = typeof(IAudioEndpointVolume).GUID;
            if (device.Activate(ref iid, 23, IntPtr.Zero, out var activated) < 0 ||
                activated is not IAudioEndpointVolume endpointVolume)
            {
                return false;
            }

            endpoint = endpointVolume;
            if (endpoint.GetMasterVolumeLevelScalar(out volume) < 0)
            {
                return false;
            }

            endpoint.GetMute(out var mute);
            muted = mute;
            return true;
        }
        catch
        {
            return false;
        }
        finally
        {
            if (endpoint is not null)
            {
                Marshal.ReleaseComObject(endpoint);
            }

            if (device is not null)
            {
                Marshal.ReleaseComObject(device);
            }

            if (enumerator is not null)
            {
                Marshal.ReleaseComObject(enumerator);
            }
        }
    }

    /// <summary>
    /// 修改系统默认播放端点的主音量，可选同时设置静音。只改默认端点，不影响其它设备。
    /// </summary>
    public static bool TrySetDefaultVolume(float volume, bool? muted = null)
    {
        LoopbackCapture.IMMDeviceEnumerator? enumerator = null;
        LoopbackCapture.IMMDevice? device = null;
        IAudioEndpointVolume? endpoint = null;
        try
        {
            enumerator = (LoopbackCapture.IMMDeviceEnumerator)new LoopbackCapture.MMDeviceEnumeratorComObject();
            if (enumerator.GetDefaultAudioEndpoint(DataFlowRender, RoleConsole, out device) < 0 || device is null)
            {
                return false;
            }

            var iid = typeof(IAudioEndpointVolume).GUID;
            if (device.Activate(ref iid, 23, IntPtr.Zero, out var activated) < 0 ||
                activated is not IAudioEndpointVolume endpointVolume)
            {
                return false;
            }

            endpoint = endpointVolume;
            if (endpoint.SetMasterVolumeLevelScalar(Math.Clamp(volume, 0f, 1f), Guid.Empty) < 0)
            {
                return false;
            }

            return muted is not { } mute || endpoint.SetMute(mute, Guid.Empty) >= 0;
        }
        catch
        {
            return false;
        }
        finally
        {
            if (endpoint is not null)
            {
                Marshal.ReleaseComObject(endpoint);
            }

            if (device is not null)
            {
                Marshal.ReleaseComObject(device);
            }

            if (enumerator is not null)
            {
                Marshal.ReleaseComObject(enumerator);
            }
        }
    }

    /// <summary>
    /// 按友好名设置播放端点音量。页面拿到的是 Chromium 的 deviceId（哈希），不是 WASAPI 端点 ID，
    /// 所以麦克风混音用标签匹配 CABLE Input / VoiceMeeter Input。
    /// </summary>
    public static bool SetEndpointVolumeByName(string name, float volume)
    {
        if (string.IsNullOrWhiteSpace(name))
        {
            return false;
        }

        var devices = List();
        var exact = devices.FirstOrDefault(device =>
            string.Equals(device.Name, name, StringComparison.OrdinalIgnoreCase));
        if (exact is not null)
        {
            return SetEndpointVolume(exact.Id, volume);
        }

        var loose = devices.FirstOrDefault(device =>
            device.Name.Contains(name, StringComparison.OrdinalIgnoreCase) ||
            name.Contains(device.Name, StringComparison.OrdinalIgnoreCase));
        return loose is not null && SetEndpointVolume(loose.Id, volume);
    }

    [ComImport]
    [Guid("5CDF2C82-841E-4546-9722-0CF74078229A")]
    [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IAudioEndpointVolume
    {
        int RegisterControlChangeNotify(IntPtr notify);
        int UnregisterControlChangeNotify(IntPtr notify);
        int GetChannelCount(out uint count);
        int SetMasterVolumeLevel(float level, Guid context);
        int SetMasterVolumeLevelScalar(float level, Guid context);
        int GetMasterVolumeLevel(out float level);
        int GetMasterVolumeLevelScalar(out float level);
        int SetChannelVolumeLevel(uint channel, float level, Guid context);
        int SetChannelVolumeLevelScalar(uint channel, float level, Guid context);
        int GetChannelVolumeLevel(uint channel, out float level);
        int GetChannelVolumeLevelScalar(uint channel, out float level);
        int SetMute(bool mute, Guid context);
        int GetMute(out bool mute);
        int GetVolumeStepInfo(out uint step, out uint stepCount);
        int VolumeStepUp(Guid context);
        int VolumeStepDown(Guid context);
        int QueryHardwareSupport(out uint mask);
        int GetVolumeRange(out float min, out float max, out float increment);
    }

    /// <summary>把系统默认播放设备（控制台/多媒体/通信三个角色）切换到 <paramref name="deviceId"/>。</summary>
    public static bool SetDefault(string deviceId)
    {
        if (string.IsNullOrWhiteSpace(deviceId))
        {
            return false;
        }

        IPolicyConfig? config = null;
        try
        {
            config = (IPolicyConfig)new PolicyConfigClient();
            foreach (var role in new[] { RoleConsole, RoleMultimedia, RoleCommunications })
            {
                var hr = config.SetDefaultEndpoint(deviceId, role);
                if (hr < 0)
                {
                    HostLog.Warn($"[audioOutput] SetDefaultEndpoint failed role={role} hr=0x{hr:X8} device={deviceId}");
                    return false;
                }
            }

            HostLog.Info($"[audioOutput] default switched device={deviceId}");
            return true;
        }
        catch (Exception exception)
        {
            HostLog.Warn($"[audioOutput] set default failed: {exception.GetType().Name}: {exception.Message}");
            return false;
        }
        finally
        {
            Release(config);
        }
    }

    /// <summary>
    /// 切到轮换列表里的下一台设备。<paramref name="rotation"/> 为空表示全部活动设备。
    /// 返回切换后的设备；没有可切设备时返回 null。
    /// </summary>
    public static SystemAudioOutputDevice? Cycle(IReadOnlyList<string> rotation)
    {
        var devices = List();
        if (devices.Count == 0)
        {
            HostLog.Warn("[audioOutput] cycle skipped: no active render endpoint");
            return null;
        }

        var ordered = new List<SystemAudioOutputDevice>();
        if (rotation.Count > 0)
        {
            foreach (var id in rotation)
            {
                var match = devices.FirstOrDefault(device => string.Equals(device.Id, id, StringComparison.Ordinal));
                if (match is not null)
                {
                    ordered.Add(match);
                }
            }
        }

        if (ordered.Count == 0)
        {
            ordered.AddRange(devices);
        }

        var current = devices.FirstOrDefault(device => device.IsDefault);
        var index = current is null
            ? -1
            : ordered.FindIndex(device => string.Equals(device.Id, current.Id, StringComparison.Ordinal));
        var next = ordered[(index + 1 + ordered.Count) % ordered.Count];
        if (!SetDefault(next.Id))
        {
            return null;
        }

        return next with { IsDefault = true };
    }

    private static string? GetDeviceId(LoopbackCapture.IMMDevice device)
    {
        return device.GetId(out var id) >= 0 ? id : null;
    }

    private static string? GetFriendlyName(LoopbackCapture.IMMDevice device)
    {
        if (device.OpenPropertyStore(StgmRead, out var storePointer) < 0 || storePointer == IntPtr.Zero)
        {
            return null;
        }

        object? storeObject = null;
        try
        {
            storeObject = Marshal.GetObjectForIUnknown(storePointer);
            var store = (IPropertyStore)storeObject;
            var key = PkeyDeviceFriendlyName;
            if (store.GetValue(ref key, out var value) < 0)
            {
                return null;
            }

            try
            {
                return value.Vt == VtLpwstr && value.Pointer != IntPtr.Zero
                    ? Marshal.PtrToStringUni(value.Pointer)
                    : null;
            }
            finally
            {
                PropVariantClear(ref value);
            }
        }
        finally
        {
            Release(storeObject);
            Marshal.Release(storePointer);
        }
    }

    private static void Release(object? comObject)
    {
        if (comObject is null)
        {
            return;
        }

        try
        {
            if (Marshal.IsComObject(comObject))
            {
                Marshal.ReleaseComObject(comObject);
            }
        }
        catch
        {
            // Best effort: a failed release must not break the caller.
        }
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct PropertyKey
    {
        public Guid FormatId;
        public int PropertyId;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct PropVariant
    {
        public ushort Vt;
        public ushort Reserved1;
        public ushort Reserved2;
        public ushort Reserved3;
        public IntPtr Pointer;
        public IntPtr Pointer2;
    }

    [DllImport("ole32.dll")]
    private static extern int PropVariantClear(ref PropVariant value);

    [ComImport]
    [Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99")]
    [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IPropertyStore
    {
        [PreserveSig]
        int GetCount(out uint count);

        [PreserveSig]
        int GetAt(uint index, out PropertyKey key);

        [PreserveSig]
        int GetValue(ref PropertyKey key, out PropVariant value);

        [PreserveSig]
        int SetValue(ref PropertyKey key, ref PropVariant value);

        [PreserveSig]
        int Commit();
    }

    [ComImport]
    [Guid("870AF99C-171D-4F9E-AF0D-E63DF40C2BC9")]
    private class PolicyConfigClient
    {
    }

    [ComImport]
    [Guid("F8679F50-850A-41CF-9C72-430F290290C8")]
    [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IPolicyConfig
    {
        [PreserveSig]
        int GetMixFormat([MarshalAs(UnmanagedType.LPWStr)] string deviceName, out IntPtr format);

        [PreserveSig]
        int GetDeviceFormat([MarshalAs(UnmanagedType.LPWStr)] string deviceName, [MarshalAs(UnmanagedType.Bool)] bool isDefault, out IntPtr format);

        [PreserveSig]
        int ResetDeviceFormat([MarshalAs(UnmanagedType.LPWStr)] string deviceName);

        [PreserveSig]
        int SetDeviceFormat([MarshalAs(UnmanagedType.LPWStr)] string deviceName, IntPtr endpointFormat, IntPtr mixFormat);

        [PreserveSig]
        int GetProcessingPeriod(
            [MarshalAs(UnmanagedType.LPWStr)] string deviceName,
            [MarshalAs(UnmanagedType.Bool)] bool isDefault,
            out long defaultPeriod,
            out long minimumPeriod);

        [PreserveSig]
        int SetProcessingPeriod([MarshalAs(UnmanagedType.LPWStr)] string deviceName, ref long period);

        [PreserveSig]
        int GetShareMode([MarshalAs(UnmanagedType.LPWStr)] string deviceName, out IntPtr mode);

        [PreserveSig]
        int SetShareMode([MarshalAs(UnmanagedType.LPWStr)] string deviceName, IntPtr mode);

        [PreserveSig]
        int GetPropertyValue([MarshalAs(UnmanagedType.LPWStr)] string deviceName, IntPtr key, out IntPtr value);

        [PreserveSig]
        int SetPropertyValue([MarshalAs(UnmanagedType.LPWStr)] string deviceName, IntPtr key, IntPtr value);

        [PreserveSig]
        int SetDefaultEndpoint([MarshalAs(UnmanagedType.LPWStr)] string deviceName, int role);

        [PreserveSig]
        int SetEndpointVisibility([MarshalAs(UnmanagedType.LPWStr)] string deviceName, [MarshalAs(UnmanagedType.Bool)] bool visible);
    }
}

/// <summary>WASAPI 播放端点集合（IMMDeviceCollection）；与 LoopbackCapture 的枚举接口配套。</summary>
[ComImport]
[Guid("0BD7A1BE-7A1A-44DB-8397-CC5392387B5E")]
[InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface IMMDeviceCollection
{
    [PreserveSig]
    int GetCount(out uint count);

    [PreserveSig]
    int Item(uint index, out LoopbackCapture.IMMDevice? device);
}
