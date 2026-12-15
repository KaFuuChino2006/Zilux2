using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using Drawing = System.Drawing;
using Drawing2D = System.Drawing.Drawing2D;
using DrawingImaging = System.Drawing.Imaging;

namespace Zilux2.Interop;

/// <summary>桌面上真实可见的像素，已经缩放并提过饱和度，显示层再做高斯模糊。</summary>
internal readonly record struct OsdAcrylicFrame(BitmapSource Image, Rect WindowRelativeDip);

internal readonly record struct OsdAcrylicCaptureRequest(
    int Left,
    int Top,
    int Width,
    int Height,
    int WindowLeft,
    int WindowTop,
    double DpiX,
    double DpiY);

/// <summary>
/// 系统音频胶囊的 Acrylic 背景数据源。
///
/// DWM 的 SystemBackdrop 只能按整个 HWND 显示，在当前机器上还会回退成实色；
/// WCA 的 Acrylic 又不接受圆角裁剪，胶囊变宽时会露出整块矩形。这里自己取桌面背后的一帧：
/// 胶囊先声明从截屏中排除，BitBlt 拿到的就是不包含它自身的桌面，随后由 WPF 模糊并着色。
/// 胶囊本身不用 AllowsTransparency=false，也不依赖特定显卡或 Windows 11。
/// </summary>
internal static class OsdAcrylicCapture
{
    private const uint WdaExcludeFromCapture = 0x11;
    private const int SmXVirtualScreen = 76;
    private const int SmYVirtualScreen = 77;
    private const int SmCxVirtualScreen = 78;
    private const int SmCyVirtualScreen = 79;
    private const double PaddingDip = 48;
    private const float Saturation = 1.15f;

    public static bool TryExcludeFromCapture(IntPtr hwnd) =>
        hwnd != IntPtr.Zero && SetWindowDisplayAffinity(hwnd, WdaExcludeFromCapture);

    public static bool TryCreateRequest(
        IntPtr hwnd,
        double dpiX,
        double dpiY,
        out OsdAcrylicCaptureRequest request)
    {
        request = default;
        if (hwnd == IntPtr.Zero || dpiX <= 0 || dpiY <= 0 || !GetWindowRect(hwnd, out var window))
        {
            return false;
        }

        if (window.Right <= window.Left || window.Bottom <= window.Top)
        {
            return false;
        }

        var padX = (int)Math.Ceiling(PaddingDip * dpiX);
        var padY = (int)Math.Ceiling(PaddingDip * dpiY);
        var left = window.Left - padX;
        var top = window.Top - padY;
        var right = window.Right + padX;
        var bottom = window.Bottom + padY;

        // 顶部可能越过屏幕边缘。把取景限制在虚拟桌面内；模糊通过边缘像素钳制收尾，
        // 不会把屏幕外的黑色卷进玻璃里。
        var virtualLeft = GetSystemMetrics(SmXVirtualScreen);
        var virtualTop = GetSystemMetrics(SmYVirtualScreen);
        var virtualWidth = GetSystemMetrics(SmCxVirtualScreen);
        var virtualHeight = GetSystemMetrics(SmCyVirtualScreen);
        if (virtualWidth > 0 && virtualHeight > 0)
        {
            left = Math.Max(left, virtualLeft);
            top = Math.Max(top, virtualTop);
            right = Math.Min(right, virtualLeft + virtualWidth);
            bottom = Math.Min(bottom, virtualTop + virtualHeight);
        }

        if (right <= left || bottom <= top)
        {
            return false;
        }

        request = new OsdAcrylicCaptureRequest(
            left,
            top,
            right - left,
            bottom - top,
            window.Left,
            window.Top,
            dpiX,
            dpiY);
        return true;
    }

    /// <summary>
    /// 可在后台线程调用；返回冻结的位图，失败时返回 null 由胶囊保留当前应用主题的回退底。
    /// <paramref name="dark"/> 是应用此刻的明暗（不是桌面亮度），决定玻璃像素向暗部还是亮部处理。
    /// </summary>
    public static OsdAcrylicFrame? Capture(OsdAcrylicCaptureRequest request, bool dark)
    {
        var screenDc = IntPtr.Zero;
        var memoryDc = IntPtr.Zero;
        var bitmapHandle = IntPtr.Zero;
        var previousObject = IntPtr.Zero;
        try
        {
            screenDc = GetDC(IntPtr.Zero);
            if (screenDc == IntPtr.Zero)
            {
                return null;
            }

            memoryDc = CreateCompatibleDC(screenDc);
            bitmapHandle = CreateCompatibleBitmap(screenDc, request.Width, request.Height);
            if (memoryDc == IntPtr.Zero || bitmapHandle == IntPtr.Zero)
            {
                return null;
            }

            previousObject = SelectObject(memoryDc, bitmapHandle);
            if (previousObject == IntPtr.Zero || previousObject == new IntPtr(-1))
            {
                return null;
            }

            // CAPTUREBLT 让分层窗口（Dynamic Wallpaper 等）也进入这一帧；
            // 本胶囊已经申请 WDA_EXCLUDEFROMCAPTURE，所以不会拍到自己。
            if (!BitBlt(
                    memoryDc,
                    0,
                    0,
                    request.Width,
                    request.Height,
                    screenDc,
                    request.Left,
                    request.Top,
                    0x00CC0020 | 0x40000000))
            {
                return null;
            }

            SelectObject(memoryDc, previousObject);
            previousObject = IntPtr.Zero;
            using var captured = Drawing.Image.FromHbitmap(bitmapHandle);
            DeleteObject(bitmapHandle);
            bitmapHandle = IntPtr.Zero;

            // 缩小一半再交给 WPF 放大模糊：既有玻璃的柔和过渡，又没有每帧全尺寸高斯的开销。
            var outputWidth = Math.Max(1, (request.Width + 1) / 2);
            var outputHeight = Math.Max(1, (request.Height + 1) / 2);
            using var processed = new Drawing.Bitmap(
                outputWidth,
                outputHeight,
                DrawingImaging.PixelFormat.Format32bppPArgb);
            using (var graphics = Drawing.Graphics.FromImage(processed))
            {
                graphics.CompositingMode = Drawing2D.CompositingMode.SourceCopy;
                graphics.InterpolationMode = Drawing2D.InterpolationMode.HighQualityBicubic;
                graphics.PixelOffsetMode = Drawing2D.PixelOffsetMode.HighQuality;
                graphics.SmoothingMode = Drawing2D.SmoothingMode.None;

                using var attributes = new DrawingImaging.ImageAttributes();
                attributes.SetWrapMode(Drawing2D.WrapMode.TileFlipXY);
                attributes.SetColorMatrix(CreateSaturationMatrix(Saturation));
                graphics.DrawImage(
                    captured,
                    new Drawing.Rectangle(0, 0, outputWidth, outputHeight),
                    0,
                    0,
                    request.Width,
                    request.Height,
                    Drawing.GraphicsUnit.Pixel,
                    attributes);
            }

            var pixels = processed.LockBits(
                new Drawing.Rectangle(0, 0, outputWidth, outputHeight),
                DrawingImaging.ImageLockMode.ReadOnly,
                DrawingImaging.PixelFormat.Format32bppPArgb);
            try
            {
                if (pixels.Stride <= 0)
                {
                    return null;
                }

                var stride = pixels.Stride;
                var buffer = new byte[stride * outputHeight];
                Marshal.Copy(pixels.Scan0, buffer, 0, buffer.Length);
                PrepareGlassPixels(buffer, outputWidth, outputHeight, stride, dark);
                var image = BitmapSource.Create(
                    outputWidth,
                    outputHeight,
                    96,
                    96,
                    PixelFormats.Pbgra32,
                    null,
                    buffer,
                    stride);
                image.Freeze();

                var relative = new Rect(
                    (request.Left - request.WindowLeft) / request.DpiX,
                    (request.Top - request.WindowTop) / request.DpiY,
                    request.Width / request.DpiX,
                    request.Height / request.DpiY);
                return new OsdAcrylicFrame(image, relative);
            }
            finally
            {
                processed.UnlockBits(pixels);
            }
        }
        catch
        {
            return null;
        }
        finally
        {
            if (previousObject != IntPtr.Zero && memoryDc != IntPtr.Zero)
            {
                SelectObject(memoryDc, previousObject);
            }

            if (bitmapHandle != IntPtr.Zero)
            {
                DeleteObject(bitmapHandle);
            }

            if (memoryDc != IntPtr.Zero)
            {
                DeleteDC(memoryDc);
            }

            if (screenDc != IntPtr.Zero)
            {
                ReleaseDC(IntPtr.Zero, screenDc);
            }
        }
    }

    // 颜色由应用主题决定：深色前景需要压暗暗背景上的亮桌面，浅色前景需要提亮亮背景上的暗桌面。
    // 不再采样桌面亮度自动翻转，否则在白底壁纸 + 深色应用或黑底壁纸 + 浅色应用时会选错前景。
    internal static void PrepareGlassPixels(byte[] pixels, int width, int height, int stride, bool dark)
    {
        // 在后台只压缩与文字冲突的亮部或暗部，其余像素保留桌面本色。
        // 输入来自不透明的屏幕位图，处理 BGR，保持 alpha 不变。
        for (int y = 0; y < height; y++)
        for (int i = y * stride, end = i + width * 4; i < end; i += 4)
        {
            int luma = (54 * pixels[i + 2] + 183 * pixels[i + 1] + 19 * pixels[i]) >> 8;
            if (dark)
            {
                if (luma <= 90) continue;
                int k = 256 - (luma - 90) * 204 / luma;
                pixels[i] = (byte)(pixels[i] * k >> 8);
                pixels[i+1] = (byte)(pixels[i+1] * k >> 8);
                pixels[i+2] = (byte)(pixels[i+2] * k >> 8);
            }
            else
            {
                if (luma >= 166) continue;
                int k = (166 - luma) * 206 / (255 - luma);
                pixels[i] += (byte)((255 - pixels[i]) * k >> 8);
                pixels[i+1] += (byte)((255 - pixels[i+1]) * k >> 8);
                pixels[i+2] += (byte)((255 - pixels[i+2]) * k >> 8);
            }
        }
    }

    /// <summary>Acrylic 的细颗粒是预乘 alpha 的黑白噪点；在显示层以平铺画刷叠加。</summary>
    public static BitmapSource CreateGrain(int size = 96)
    {
        var stride = size * 4;
        var pixels = new byte[stride * size];
        var random = new Random(0x5A17);
        for (var i = 0; i < size * size; i++)
        {
            var alpha = random.Next(0, 25);
            var value = random.Next(2) == 0 ? alpha : 0;
            pixels[i * 4] = (byte)value;
            pixels[i * 4 + 1] = (byte)value;
            pixels[i * 4 + 2] = (byte)value;
            pixels[i * 4 + 3] = (byte)alpha;
        }

        var image = BitmapSource.Create(size, size, 96, 96, PixelFormats.Pbgra32, null, pixels, stride);
        image.Freeze();
        return image;
    }

    private static DrawingImaging.ColorMatrix CreateSaturationMatrix(float saturation)
    {
        var inverse = 1f - saturation;
        const float red = 0.2126f;
        const float green = 0.7152f;
        const float blue = 0.0722f;
        return new DrawingImaging.ColorMatrix(
        [
            [red * inverse + saturation, green * inverse, blue * inverse, 0, 0],
            [red * inverse, green * inverse + saturation, blue * inverse, 0, 0],
            [red * inverse, green * inverse, blue * inverse + saturation, 0, 0],
            [0, 0, 0, 1, 0],
            [0, 0, 0, 0, 1],
        ]);
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct NativeRect
    {
        public int Left;
        public int Top;
        public int Right;
        public int Bottom;
    }

    [DllImport("user32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool SetWindowDisplayAffinity(IntPtr hwnd, uint affinity);

    [DllImport("user32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool GetWindowRect(IntPtr hwnd, out NativeRect rect);

    [DllImport("user32.dll")]
    private static extern int GetSystemMetrics(int index);

    [DllImport("user32.dll")]
    private static extern IntPtr GetDC(IntPtr hwnd);

    [DllImport("user32.dll")]
    private static extern int ReleaseDC(IntPtr hwnd, IntPtr hdc);

    [DllImport("gdi32.dll", SetLastError = true)]
    private static extern IntPtr CreateCompatibleDC(IntPtr hdc);

    [DllImport("gdi32.dll", SetLastError = true)]
    private static extern IntPtr CreateCompatibleBitmap(IntPtr hdc, int width, int height);

    [DllImport("gdi32.dll", SetLastError = true)]
    private static extern IntPtr SelectObject(IntPtr hdc, IntPtr obj);

    [DllImport("gdi32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool BitBlt(
        IntPtr destination,
        int x,
        int y,
        int width,
        int height,
        IntPtr source,
        int sourceX,
        int sourceY,
        uint rop);

    [DllImport("gdi32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool DeleteObject(IntPtr obj);

    [DllImport("gdi32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool DeleteDC(IntPtr hdc);
}
