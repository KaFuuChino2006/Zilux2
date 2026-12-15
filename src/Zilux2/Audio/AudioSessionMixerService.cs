using System.Diagnostics;
using System.Runtime.InteropServices;

namespace Zilux2.Audio;

internal sealed record OsdMixerSession(string Key, string Name, float Volume, bool Muted, float Peak);

/// <summary>
/// 歌曲/音量胶囊里的轻量混音面板数据源。枚举默认播放端点上的应用音频会话，
/// 通过 ISimpleAudioVolume 读写各自音量/静音，通过 IAudioMeterInformation 取实时峰值。
/// </summary>
internal static class AudioSessionMixerService
{
    private const int DataFlowRender = 0;
    private const int RoleConsole = 0;
    private const int ClsCtxAll = 23;
    private const int AudioSessionStateExpired = 2;
    private static readonly Guid IidAudioSessionManager2 = new("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F");

    private sealed record Entry(
        string Key,
        string AppKey,
        string AppName,
        string Name,
        int ProcessId,
        int State,
        float Volume,
        bool Muted,
        float Peak,
        ISimpleAudioVolume? VolumeControl);

    internal static IReadOnlyList<OsdMixerSession> Snapshot(int limit = 6)
    {
        List<Entry> entries;
        try
        {
            entries = ReadEntries(out var owned);
            ReleaseAll(owned);
        }
        catch (Exception exception)
        {
            HostLog.Warn($"[osd] mixer snapshot failed: {exception.Message}");
            return Array.Empty<OsdMixerSession>();
        }

        return entries
            // 不按“正在发声”排序：播放/停顿会让行序跳动，也让点击目标在按下时被换走。
            // 一个应用可能拥有多个音频会话（尤其是 WebView2 的音频子进程），
            // 对外只给一行；所有操作都以应用键作用于整组会话。
            .GroupBy(entry => entry.AppKey, StringComparer.Ordinal)
            .Select(group =>
            {
                var active = group.Where(entry => entry.State == 1).ToArray();
                var sounding = active.Length > 0 ? active : group.ToArray();
                return new OsdMixerSession(
                    group.Key,
                    group.First().AppName,
                    Math.Clamp((float)group.Average(entry => entry.Volume), 0f, 1f),
                    // 只要还有一路正在工作的会话没静音，就不能显示为已静音。
                    group.All(entry => entry.Muted) || (active.Length > 0 && active.All(entry => entry.Muted)),
                    sounding.Length == 0 ? 0f : Math.Clamp(sounding.Max(entry => entry.Peak), 0f, 1f));
            })
            .OrderBy(application => application.Name, StringComparer.OrdinalIgnoreCase)
            .ThenBy(application => application.Key, StringComparer.Ordinal)
            .Take(Math.Clamp(limit, 1, 8))
            .ToArray();
    }

    internal static bool SetVolume(string key, float volume)
    {
        try
        {
            var entries = ReadEntries(out var owned);
            try
            {
                var targets = entries.Where(item => item.AppKey == key && item.VolumeControl is not null).ToArray();
                if (targets.Length == 0)
                {
                    return false;
                }

                var level = Math.Clamp(volume, 0f, 1f);
                var applied = true;
                foreach (var target in targets)
                {
                    applied &= target.VolumeControl!.SetMasterVolume(level, Guid.Empty) >= 0;
                }

                return applied;
            }
            finally
            {
                ReleaseAll(owned);
            }
        }
        catch (Exception exception)
        {
            HostLog.Warn($"[osd] mixer set volume failed: {exception.Message}");
            return false;
        }
    }

    internal static bool SetMute(string key, bool muted)
    {
        try
        {
            var entries = ReadEntries(out var owned);
            try
            {
                var targets = entries.Where(item => item.AppKey == key && item.VolumeControl is not null).ToArray();
                if (targets.Length == 0)
                {
                    return false;
                }

                var applied = true;
                foreach (var target in targets)
                {
                    applied &= target.VolumeControl!.SetMute(muted, Guid.Empty) >= 0;
                }

                return applied;
            }
            finally
            {
                ReleaseAll(owned);
            }
        }
        catch (Exception exception)
        {
            HostLog.Warn($"[osd] mixer set mute failed: {exception.Message}");
            return false;
        }
    }

    private static List<Entry> ReadEntries(out List<object> owned)
    {
        owned = new List<object>();
        var entries = new List<Entry>();
        LoopbackCapture.IMMDeviceEnumerator? enumerator = null;
        LoopbackCapture.IMMDevice? device = null;
        AudioAppCatalog.IAudioSessionManager2? manager = null;
        AudioAppCatalog.IAudioSessionEnumerator? sessionEnumerator = null;
        var processes = ProcessTree.Capture();
        try
        {
            enumerator = (LoopbackCapture.IMMDeviceEnumerator)new LoopbackCapture.MMDeviceEnumeratorComObject();
            owned.Add(enumerator);
            if (enumerator.GetDefaultAudioEndpoint(DataFlowRender, RoleConsole, out device) < 0 || device is null)
            {
                return entries;
            }

            owned.Add(device);
            var iid = IidAudioSessionManager2;
            if (device.Activate(ref iid, ClsCtxAll, IntPtr.Zero, out var managerObject) < 0 ||
                managerObject is not AudioAppCatalog.IAudioSessionManager2 audioManager)
            {
                return entries;
            }

            manager = audioManager;
            owned.Add(manager);
            if (manager.GetSessionEnumerator(out sessionEnumerator) < 0 || sessionEnumerator is null)
            {
                return entries;
            }

            owned.Add(sessionEnumerator);
            if (sessionEnumerator.GetCount(out var count) < 0)
            {
                return entries;
            }

            for (var index = 0; index < count; index++)
            {
                AudioAppCatalog.IAudioSessionControl? control = null;
                try
                {
                    if (sessionEnumerator.GetSession(index, out control) < 0 || control is null)
                    {
                        continue;
                    }

                    owned.Add(control);
                    if (control.GetState(out var state) < 0 || state == AudioSessionStateExpired)
                    {
                        continue;
                    }

                    if (control is not AudioAppCatalog.IAudioSessionControl2 control2 ||
                        control2.GetProcessId(out var rawPid) < 0)
                    {
                        continue;
                    }

                    var pid = (int)rawPid;
                    var key = pid == 0 ? "system-sounds" : $"pid-{pid}";
                    if (control2.GetSessionInstanceIdentifier(out var instanceId) >= 0 &&
                        !string.IsNullOrWhiteSpace(instanceId))
                    {
                        key = instanceId;
                    }

                    var volume = 1f;
                    var muted = false;
                    var simple = control as ISimpleAudioVolume;
                    if (simple is not null)
                    {
                        simple.GetMasterVolume(out volume);
                        simple.GetMute(out muted);
                    }

                    var peak = 0f;
                    if (control is IAudioMeterInformation meter)
                    {
                        meter.GetPeakValue(out peak);
                    }

                    var owner = pid == 0 ? new Owner(0, "系统") : processes.OwnerOf(pid);
                    var appKey = pid == 0 ? "system-sounds" : $"app-{owner.ProcessId}";
                    var appName = pid == 0 ? "系统声音" : ProcessName(owner.ProcessId, owner.Executable);
                    entries.Add(new Entry(
                        key,
                        appKey,
                        appName,
                        pid == 0 ? "系统声音" : ProcessName(pid, processes.ExecutableOf(pid)),
                        pid,
                        state,
                        Math.Clamp(volume, 0f, 1f),
                        muted,
                        Math.Clamp(peak, 0f, 1f),
                        simple));
                }
                catch
                {
                    // 单个会话在枚举中过期时跳过，不能让整张混音列表消失。
                }
            }
        }
        catch
        {
            // 由调用方的 finally 释放已取得的 COM 引用。
        }

        return entries;
    }

    private static string ProcessName(int pid, string? executable = null)
    {
        try
        {
            using var process = Process.GetProcessById(pid);
            var name = string.IsNullOrWhiteSpace(process.ProcessName) ? executable : process.ProcessName;
            if (string.IsNullOrWhiteSpace(name))
            {
                return $"PID {pid}";
            }

            if (name.EndsWith(".exe", StringComparison.OrdinalIgnoreCase))
            {
                name = name[..^4];
            }

            return name.ToLowerInvariant() switch
            {
                "msedge" => "Microsoft Edge",
                "chrome" => "Google Chrome",
                "firefox" => "Firefox",
                "obs64" or "obs32" => "OBS Studio",
                "steam" or "steamwebhelper" => "Steam",
                "cloudmusic" => "网易云音乐",
                "wechat" or "weixin" => "微信",
                "qq" => "QQ",
                "potplayer" or "potplayermini64" => "PotPlayer",
                "vlc" => "VLC",
                "kook" => "KOOK",
                "zilux2" => "Zilux2",
                _ => name,
            };
        }
        catch
        {
            return $"PID {pid}";
        }
    }

    private static void ReleaseAll(List<object> objects)
    {
        for (var i = objects.Count - 1; i >= 0; i--)
        {
            try
            {
                if (Marshal.IsComObject(objects[i]))
                {
                    Marshal.ReleaseComObject(objects[i]);
                }
            }
            catch
            {
            }
        }
    }

    private readonly record struct Owner(int ProcessId, string Executable);

    /// <summary>
    /// 会话 PID 不一定是用户心里的那个应用：WebView2 把真正渲染声音的流放在
    /// msedgewebview2.exe 音频工具进程里。沿 WebView2 的进程链找到启动它的宿主，
    /// 这样 Zilux2 的宿主会话和 WebView2 会话属于同一行、同一组音量/静音操作。
    /// </summary>
    private sealed class ProcessTree
    {
        private readonly Dictionary<int, (int Parent, string Executable)> _processes;

        private ProcessTree(Dictionary<int, (int Parent, string Executable)> processes)
        {
            _processes = processes;
        }

        public static ProcessTree Capture()
        {
            var processes = new Dictionary<int, (int Parent, string Executable)>();
            var snapshot = CreateToolhelp32Snapshot(0x00000002, 0);
            if (snapshot == IntPtr.Zero || snapshot == new IntPtr(-1))
            {
                return new ProcessTree(processes);
            }

            try
            {
                var entry = new ProcessEntry { Size = (uint)Marshal.SizeOf<ProcessEntry>() };
                if (Process32First(snapshot, ref entry))
                {
                    do
                    {
                        processes[(int)entry.ProcessId] = ((int)entry.ParentProcessId, entry.Executable ?? string.Empty);
                        entry.Size = (uint)Marshal.SizeOf<ProcessEntry>();
                    }
                    while (Process32Next(snapshot, ref entry));
                }
            }
            finally
            {
                CloseHandle(snapshot);
            }

            return new ProcessTree(processes);
        }

        public string ExecutableOf(int pid) =>
            _processes.TryGetValue(pid, out var process) ? process.Executable : string.Empty;

        public Owner OwnerOf(int pid)
        {
            if (!_processes.TryGetValue(pid, out var process))
            {
                return new Owner(pid, string.Empty);
            }

            if (!string.Equals(process.Executable, "msedgewebview2.exe", StringComparison.OrdinalIgnoreCase))
            {
                return new Owner(pid, process.Executable);
            }

            // 从 renderer / audio utility 逐级上溯到最外层 WebView2 浏览器进程。
            var webviewPid = pid;
            var current = process;
            for (var depth = 0; depth < 32; depth++)
            {
                if (current.Parent <= 0 || !_processes.TryGetValue(current.Parent, out var parent) ||
                    !string.Equals(parent.Executable, "msedgewebview2.exe", StringComparison.OrdinalIgnoreCase))
                {
                    break;
                }

                webviewPid = current.Parent;
                current = parent;
            }

            // 再上一步就是嵌入 WebView2 的应用；独立的 msedgewebview2 进程仍保留自身身份。
            if (current.Parent > 0 && _processes.TryGetValue(current.Parent, out var host))
            {
                return new Owner(current.Parent, host.Executable);
            }

            return new Owner(webviewPid, current.Executable);
        }
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct ProcessEntry
    {
        public uint Size;
        public uint Usage;
        public uint ProcessId;
        public IntPtr DefaultHeapId;
        public uint ModuleId;
        public uint Threads;
        public uint ParentProcessId;
        public int PriorityClassBase;
        public uint Flags;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)]
        public string Executable;
    }

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr CreateToolhelp32Snapshot(uint flags, uint processId);

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode, EntryPoint = "Process32FirstW")]
    private static extern bool Process32First(IntPtr snapshot, ref ProcessEntry entry);

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode, EntryPoint = "Process32NextW")]
    private static extern bool Process32Next(IntPtr snapshot, ref ProcessEntry entry);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool CloseHandle(IntPtr handle);

    [ComImport]
    [Guid("87CE5498-68D6-44E5-9215-6DA47EF883D8")]
    [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface ISimpleAudioVolume
    {
        [PreserveSig]
        int SetMasterVolume(float level, Guid eventContext);

        [PreserveSig]
        int GetMasterVolume(out float level);

        [PreserveSig]
        int SetMute([MarshalAs(UnmanagedType.Bool)] bool mute, Guid eventContext);

        [PreserveSig]
        int GetMute([MarshalAs(UnmanagedType.Bool)] out bool mute);
    }

    [ComImport]
    [Guid("C02216F6-8C67-4B5B-9D00-D008E73E0064")]
    [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IAudioMeterInformation
    {
        [PreserveSig]
        int GetPeakValue(out float peak);

        [PreserveSig]
        int GetMeteringChannelCount(out uint channelCount);

        [PreserveSig]
        int GetChannelsPeakValues(uint channelCount, IntPtr peakValues);

        [PreserveSig]
        int QueryHardwareSupport(out uint hardwareSupportMask);
    }
}
