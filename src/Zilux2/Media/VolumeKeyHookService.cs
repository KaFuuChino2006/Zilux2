using System.Runtime.InteropServices;
using Zilux2.Interop;

namespace Zilux2.Media;

/// <summary>
/// 接管音量增/减/静音键，让 Zilux2 的系统音量 HUD 与真实端点音量同步。
/// 钩子始终吞掉这三个键：安装失败时由调用方回退到 Windows 原生 OSD。
/// </summary>
internal sealed class VolumeKeyHookService : IDisposable
{
    private const uint VkVolumeMute = 0xAD;
    private const uint VkVolumeDown = 0xAE;
    private const uint VkVolumeUp = 0xAF;

    private readonly Action<string> _onFire;
    private readonly NativeMethods.LowLevelKeyboardProc _callback;
    private IntPtr _hook;
    private bool _disposed;
    private bool _muteHeld;
    private long _muteDownTick;
    private long _lastRepeatTick;

    internal VolumeKeyHookService(Action<string> onFire)
    {
        _onFire = onFire;
        _callback = OnKeyboardMessage;
    }

    internal bool Install()
    {
        if (_hook != IntPtr.Zero || _disposed)
        {
            return _hook != IntPtr.Zero;
        }

        try
        {
            _hook = NativeMethods.SetWindowsHookEx(
                NativeMethods.WhKeyboardLl,
                _callback,
                NativeMethods.GetModuleHandle(null),
                0);
        }
        catch (Exception exception)
        {
            HostLog.Warn($"[volumekey] hook install failed: {exception.Message}");
        }

        if (_hook != IntPtr.Zero)
        {
            HostLog.Info("[volumekey] hook installed");
        }

        return _hook != IntPtr.Zero;
    }

    public void Dispose()
    {
        if (_disposed)
        {
            return;
        }

        _disposed = true;
        var hook = _hook;
        _hook = IntPtr.Zero;
        if (hook != IntPtr.Zero)
        {
            NativeMethods.UnhookWindowsHookEx(hook);
        }
    }

    private IntPtr OnKeyboardMessage(int nCode, IntPtr wParam, IntPtr lParam)
    {
        if (nCode < 0 || _disposed)
        {
            return NativeMethods.CallNextHookEx(_hook, nCode, wParam, lParam);
        }

        var message = wParam.ToInt32();
        var isDown = message is NativeMethods.WmKeyDown or NativeMethods.WmSysKeyDown;
        var isUp = message is NativeMethods.WmKeyUp or NativeMethods.WmSysKeyUp;
        if (!isDown && !isUp)
        {
            return NativeMethods.CallNextHookEx(_hook, nCode, wParam, lParam);
        }

        var data = Marshal.PtrToStructure<NativeMethods.KbdLlHookStruct>(lParam);
        var action = data.VirtualKeyCode switch
        {
            VkVolumeUp => "up",
            VkVolumeDown => "down",
            VkVolumeMute => "mute",
            _ => null,
        };
        if (action is null)
        {
            return NativeMethods.CallNextHookEx(_hook, nCode, wParam, lParam);
        }

        if (isUp)
        {
            if (data.VirtualKeyCode == VkVolumeMute)
            {
                _muteHeld = false;
            }

            return (IntPtr)1;
        }

        if (data.VirtualKeyCode == VkVolumeMute)
        {
            if (_muteHeld)
            {
                var now = Environment.TickCount64;
                // 锁屏/UAC 切换桌面时可能收不到 key-up。物理键已抬起，或锁存已超过一秒，
                // 就把下一次 key-down 当作全新按压，避免静音键永久失灵；按住产生的自动重复继续吞掉。
                var stillDown = (NativeMethods.GetAsyncKeyState((int)VkVolumeMute) & 0x8000) != 0;
                if (stillDown || now - _muteDownTick < 1000)
                {
                    return (IntPtr)1;
                }
            }

            _muteHeld = true;
            _muteDownTick = Environment.TickCount64;
        }
        else
        {
            // 按住音量键时允许连续调节，约 28Hz；避免键盘自动重复过快把音量一步打满。
            var now = Environment.TickCount64;
            if (now - _lastRepeatTick < 35)
            {
                return (IntPtr)1;
            }

            _lastRepeatTick = now;
        }

        try
        {
            _onFire(action);
        }
        catch (Exception exception)
        {
            HostLog.Warn($"[volumekey] fire failed: {exception.Message}");
        }

        return (IntPtr)1;
    }
}
