using System.Diagnostics;

namespace Zilux2.Online.Soda;

/// <summary>
/// 汽水桌面客户端的进程开关。
///
/// 客户端把 Chromium cookie 库（<c>%APPDATA%\SodaMusic\Network\Cookies</c>）独占打开，
/// 只要它还在跑就没法导入登录态。界面上的「关闭汽水音乐并导入」走的就是这里：
/// 先礼貌地发关闭消息，超时再强杀，最后等文件句柄真正释放。
/// </summary>
internal static class SodaClientProcess
{
    private const string ProcessName = "SodaMusic";

    internal static bool IsRunning()
    {
        try
        {
            return Process.GetProcessesByName(ProcessName).Length > 0;
        }
        catch (Exception)
        {
            return false;
        }
    }

    /// <summary>关闭客户端，返回结束掉的进程数（本来没跑就是 0）。</summary>
    internal static int Close(TimeSpan wait)
    {
        Process[] processes;
        try
        {
            processes = Process.GetProcessesByName(ProcessName);
        }
        catch (Exception exception)
        {
            OnlineHttp.Warn("[soda] enumerate client processes failed: " + OnlineHttp.Describe(exception));
            return 0;
        }

        if (processes.Length == 0)
        {
            return 0;
        }

        foreach (var process in processes)
        {
            try
            {
                // 有窗口的主进程先走正常退出，避免它在退出时回写半截 cookie。
                if (process.MainWindowHandle != IntPtr.Zero && process.CloseMainWindow())
                {
                    continue;
                }

                process.Kill(entireProcessTree: false);
            }
            catch (Exception exception) when (exception is InvalidOperationException or System.ComponentModel.Win32Exception)
            {
                // 进程可能已经自己退了。
            }
        }

        var deadline = DateTime.UtcNow + wait;
        foreach (var process in processes)
        {
            try
            {
                var left = deadline - DateTime.UtcNow;
                if (left > TimeSpan.Zero)
                {
                    process.WaitForExit((int)Math.Min(left.TotalMilliseconds, int.MaxValue));
                }

                if (!process.HasExited)
                {
                    process.Kill(entireProcessTree: false);
                    process.WaitForExit(3000);
                }
            }
            catch (Exception)
            {
                // 同上：已经退出或没有权限。
            }
            finally
            {
                process.Dispose();
            }
        }

        OnlineHttp.Info($"[soda] client closed count={processes.Length}");
        return processes.Length;
    }

    /// <summary>等 cookie 库不再被占用；返回是否已经可读。</summary>
    internal static bool WaitForCookieDatabase(TimeSpan wait)
    {
        var path = SodaSession.ClientCookiePath;
        var deadline = DateTime.UtcNow + wait;
        while (DateTime.UtcNow < deadline)
        {
            if (SodaSession.IsCookieDatabaseReadable())
            {
                return true;
            }

            Thread.Sleep(200);
        }

        return SodaSession.IsCookieDatabaseReadable();
    }
}
