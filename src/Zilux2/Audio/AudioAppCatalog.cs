using System.Diagnostics;
using System.Runtime.InteropServices;

namespace Zilux2.Audio;

/// <summary>默认播放设备上有一个音频会话的 App（单应用 AirPlay 投送的候选项）。</summary>
internal sealed record AudioAppInfo(int ProcessId, string Name, string? ExecutablePath, bool IsSelf);

/// <summary>
/// 枚举默认播放设备上「有声源」的 App，给单应用投送选单用。
/// <para>
/// 数据源是音频会话表（<c>IAudioSessionManager2</c>）而不是进程列表：会话就是音频引擎眼里
/// 「谁在出声」的答案，按 PID 反查进程名/主模块路径即可。会话与进程是多对一（浏览器多个 tab
/// 共用进程、子进程共用一个会话树），所以这里按 PID 去重。
/// </para>
/// <para>
/// 对调用方承诺「绝不抛异常」：COM 不可用、端点被禁用、会话遍历中途过期，最多让结果少几行
/// 或返回空列表。设置页刷新不该被音频栈的瞬时状态带崩；空列表由 UI 显示成「没有正在播放的
/// 应用」。
/// </para>
/// </summary>
internal static class AudioAppCatalog
{
    private const int DataFlowRender = 0;
    private const int ClsCtxAll = 23;
    private const int AudioSessionStateExpired = 2;
    private const int DeviceStateActive = 1;

    private static readonly Guid IidAudioSessionManager2 = new("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F");

    /// <summary>
    /// 当前默认渲染端点上可投送的 App。按名称排序（同名再按 PID），保证刷新时顺序稳定；
    /// PID ≤ 4 的系统进程和本进程自身会被剔除。
    /// </summary>
    internal static IReadOnlyList<AudioAppInfo> List()
    {
        var apps = new List<AudioAppInfo>();
        var seen = new HashSet<int>();
        var endpoints = 0;
        var sessions = 0;
        var skipped = 0;

        LoopbackCapture.IMMDeviceEnumerator? enumerator = null;
        IMMDeviceCollection? devices = null;

        try
        {
            enumerator = (LoopbackCapture.IMMDeviceEnumerator)new LoopbackCapture.MMDeviceEnumeratorComObject();
            var hr = enumerator.EnumAudioEndpoints(DataFlowRender, DeviceStateActive, out devices);
            if (hr != 0 || devices is null)
            {
                HostLog.Warn($"[audio] per-app catalog: EnumAudioEndpoints failed hr=0x{hr:X8}");
                return Array.Empty<AudioAppInfo>();
            }

            if (devices.GetCount(out var deviceCount) != 0)
            {
                HostLog.Warn("[audio] per-app catalog: device count failed");
                return Array.Empty<AudioAppInfo>();
            }

            for (var deviceIndex = 0u; deviceIndex < deviceCount; deviceIndex++)
            {
                LoopbackCapture.IMMDevice? device = null;
                IAudioSessionManager2? manager = null;
                IAudioSessionEnumerator? sessionEnumerator = null;
                try
                {
                    if (devices.Item(deviceIndex, out device) != 0 || device is null)
                    {
                        continue;
                    }

                    endpoints++;

                    var iid = IidAudioSessionManager2;
                    if (device.Activate(ref iid, ClsCtxAll, IntPtr.Zero, out var managerInterface) != 0 ||
                        managerInterface is not IAudioSessionManager2 audioSessionManager)
                    {
                        continue;
                    }

                    manager = audioSessionManager;

                    if (manager.GetSessionEnumerator(out var enumeratorInterface) != 0 || enumeratorInterface is null)
                    {
                        continue;
                    }

                    sessionEnumerator = enumeratorInterface;

                    if (sessionEnumerator.GetCount(out var count) != 0 || count <= 0)
                    {
                        continue;
                    }

                    for (var index = 0; index < count; index++)
                    {
                        IAudioSessionControl? control = null;
                        try
                        {
                            if (sessionEnumerator.GetSession(index, out control) != 0 || control is null ||
                                control is not IAudioSessionControl2 control2)
                            {
                                continue;
                            }

                            sessions++;

                            // Expired 是已经销毁的残留会话：它对应的流永远静音，列出来只会误导用户。
                            if (control.GetState(out var state) == 0 && state == AudioSessionStateExpired)
                            {
                                skipped++;
                                continue;
                            }

                            if (control2.GetProcessId(out var rawProcessId) != 0)
                            {
                                continue;
                            }

                            var processId = (int)rawProcessId;
                            if (processId <= 4 || !seen.Add(processId))
                            {
                                continue;
                            }

                            apps.Add(Describe(processId));
                        }
                        catch
                        {
                            // 单个会话在遍历途中过期（COM 返回无效状态）不应拖垮整张列表。
                        }
                        finally
                        {
                            Release(control);
                        }
                    }
                }
                catch (Exception exception)
                {
                    HostLog.Warn($"[audio] per-app catalog: endpoint #{deviceIndex} failed: {exception.GetType().Name}: {exception.Message}");
                }
                finally
                {
                    Release(sessionEnumerator);
                    Release(manager);
                    Release(device);
                }
            }
        }
        catch (Exception exception)
        {
            HostLog.Warn($"[audio] per-app catalog failed: {exception.GetType().Name}: {exception.Message}");
            return Array.Empty<AudioAppInfo>();
        }
        finally
        {
            Release(devices);
            Release(enumerator);
        }

        HostLog.Info(
            $"[audio] per-app catalog endpoints={endpoints} sessions={sessions} apps={apps.Count} skipped={skipped}");

        return apps
            .OrderBy(info => info.Name, StringComparer.OrdinalIgnoreCase)
            .ThenBy(info => info.ProcessId)
            .ToArray();
    }

    /// <summary>
    /// 把一个 PID 补成 UI 能显示的行。进程名拿不到时保留 "PID n" 占位而不是丢行：会话存在
    /// 说明进程确实有声音，用户至少还能按 PID 选中它。
    /// </summary>
    private static AudioAppInfo Describe(int processId)
    {
        var name = $"PID {processId}";
        string? executablePath = null;

        try
        {
            using var process = Process.GetProcessById(processId);
            if (!string.IsNullOrWhiteSpace(process.ProcessName))
            {
                name = process.ProcessName;
            }

            try
            {
                executablePath = process.MainModule?.FileName;
            }
            catch
            {
                // 提权进程或位数不匹配时读不到主模块；PID 仍然可采集，路径留空即可。
            }
        }
        catch
        {
            // 枚举与查询之间进程退出：保留占位名，避免整张列表因为一行失败而消失。
        }

        return new AudioAppInfo(processId, name, executablePath, processId == Environment.ProcessId);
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
            // 释放失败不能影响刷新调用方的 UI 线程。
        }
    }

    // 下面三个接口只用到其中一小部分方法，但 vtable 必须按原生顺序完整声明，
    // 否则 QueryInterface 之后的调用会错位（表现为随机 COM 异常或进程崩溃）。
    [ComImport]
    [Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F")]
    [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface IAudioSessionManager2
    {
        [PreserveSig]
        int GetAudioSessionControl(IntPtr audioSessionGuid, uint streamFlags, out IAudioSessionControl? sessionControl);

        [PreserveSig]
        int GetSimpleAudioVolume(IntPtr audioSessionGuid, uint streamFlags, out IntPtr audioVolume);

        [PreserveSig]
        int GetSessionEnumerator(out IAudioSessionEnumerator? sessionEnumerator);

        [PreserveSig]
        int RegisterSessionNotification(IntPtr sessionNotification);

        [PreserveSig]
        int UnregisterSessionNotification(IntPtr sessionNotification);

        [PreserveSig]
        int RegisterDuckNotification([MarshalAs(UnmanagedType.LPWStr)] string? sessionId, IntPtr duckNotification);

        [PreserveSig]
        int UnregisterDuckNotification(IntPtr duckNotification);
    }

    [ComImport]
    [Guid("E2F5BB11-0570-40CA-ACDD-3AA01277DEE8")]
    [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface IAudioSessionEnumerator
    {
        [PreserveSig]
        int GetCount(out int sessionCount);

        [PreserveSig]
        int GetSession(int sessionIndex, out IAudioSessionControl? session);
    }

    [ComImport]
    [Guid("F4B1A599-7266-4319-A8CA-E70ACB11E8CD")]
    [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface IAudioSessionControl
    {
        [PreserveSig]
        int GetState(out int state);

        [PreserveSig]
        int GetDisplayName([MarshalAs(UnmanagedType.LPWStr)] out string? displayName);

        [PreserveSig]
        int SetDisplayName([MarshalAs(UnmanagedType.LPWStr)] string? displayName, IntPtr eventContext);

        [PreserveSig]
        int GetIconPath([MarshalAs(UnmanagedType.LPWStr)] out string? iconPath);

        [PreserveSig]
        int SetIconPath([MarshalAs(UnmanagedType.LPWStr)] string? iconPath, IntPtr eventContext);

        [PreserveSig]
        int GetGroupingParam(out Guid groupingParam);

        [PreserveSig]
        int SetGroupingParam(ref Guid groupingParam, IntPtr eventContext);

        [PreserveSig]
        int RegisterAudioSessionNotification(IntPtr newNotifications);

        [PreserveSig]
        int UnregisterAudioSessionNotification(IntPtr newNotifications);
    }

    [ComImport]
    [Guid("BFB7FF88-7239-4FC9-8FA2-07C950BE9C6D")]
    [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface IAudioSessionControl2
    {
        [PreserveSig]
        int GetState(out int state);

        [PreserveSig]
        int GetDisplayName([MarshalAs(UnmanagedType.LPWStr)] out string? displayName);

        [PreserveSig]
        int SetDisplayName([MarshalAs(UnmanagedType.LPWStr)] string? displayName, IntPtr eventContext);

        [PreserveSig]
        int GetIconPath([MarshalAs(UnmanagedType.LPWStr)] out string? iconPath);

        [PreserveSig]
        int SetIconPath([MarshalAs(UnmanagedType.LPWStr)] string? iconPath, IntPtr eventContext);

        [PreserveSig]
        int GetGroupingParam(out Guid groupingParam);

        [PreserveSig]
        int SetGroupingParam(ref Guid groupingParam, IntPtr eventContext);

        [PreserveSig]
        int RegisterAudioSessionNotification(IntPtr newNotifications);

        [PreserveSig]
        int UnregisterAudioSessionNotification(IntPtr newNotifications);

        [PreserveSig]
        int GetSessionIdentifier([MarshalAs(UnmanagedType.LPWStr)] out string? sessionIdentifier);

        [PreserveSig]
        int GetSessionInstanceIdentifier([MarshalAs(UnmanagedType.LPWStr)] out string? sessionInstanceIdentifier);

        [PreserveSig]
        int GetProcessId(out uint processId);

        [PreserveSig]
        int IsSystemSoundsSession();

        [PreserveSig]
        int SetDuckingPreference([MarshalAs(UnmanagedType.Bool)] bool optOut);
    }
}
