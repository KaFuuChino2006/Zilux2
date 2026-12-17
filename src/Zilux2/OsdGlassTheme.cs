namespace Zilux2;

/// <summary>灵动岛玻璃前景用到的画刷颜色（0xAARRGGBB），与桌面取景是否成功无关。</summary>
internal readonly record struct OsdGlassPalette(
    uint GlassTint,
    uint GlassEdge,
    uint Ink,
    uint SecondaryInk,
    uint BlueInk,
    uint Rail,
    uint ButtonWash,
    uint TabBase,
    uint TabHighlight,
    uint ScrollHandle,
    uint ThumbEdge);

/// <summary>
/// 灵动岛的两套配色。明暗由 Zilux2 当前的 appearance.colorMode 决定，
/// 不再按桌面壁纸亮度自动翻转；取景像素只做与所选前景相配的压暗或提亮。
/// </summary>
internal static class OsdGlassTheme
{
    // 没有取到桌面帧时的回退底：深色沿用原值；浅色用接近不透明的暖白，保证深色文字可读。
    internal const uint DarkFallbackTint = 0xB81A2435u;
    internal const uint LightFallbackTint = 0xF5FFFEFAu;

    internal static OsdGlassPalette Resolve(bool dark, bool hasFrame) => dark
        ? new(
            // 取景帧已去饱和，再叠一层更厚的中性冷灰染色，避免桌面壁纸的粉紫透出来。
            GlassTint: hasFrame ? 0x70131C29u : DarkFallbackTint,
            GlassEdge: 0x62FFFFFFu,
            Ink: 0xFFFAFCFFu,
            SecondaryInk: 0xFFE2EBF9u,
            BlueInk: 0xFFC6E5FFu,
            Rail: 0x45FFFFFFu,
            ButtonWash: 0x25FFFFFFu,
            TabBase: 0x48041020u,
            TabHighlight: 0x42FFFFFFu,
            ScrollHandle: 0x85FFFFFFu,
            ThumbEdge: 0xFF384F70u)
        : new(
            GlassTint: hasFrame ? 0x66F8FAFCu : LightFallbackTint,
            GlassEdge: 0xBDFFFFFFu,
            Ink: 0xFF101C2Eu,
            SecondaryInk: 0xFF24344Au,
            BlueInk: 0xFF123C73u,
            Rail: 0x300B2446u,
            ButtonWash: 0x180D305Fu,
            TabBase: 0x1D142C52u,
            TabHighlight: 0xCFFFFFFFu,
            ScrollHandle: 0x7011325Bu,
            ThumbEdge: 0xFFFFFFFFu);
}
