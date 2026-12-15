using System.Globalization;

namespace Zilux2.Settings;

/// <summary>
/// 原生侧（托盘隐藏、灵动岛、WebView 首帧底色）使用的明暗时间表。
/// 与 web/src/core/colorSchedule.ts 保持同一规则：本地 24 小时制 HH:mm，
/// [浅色开始, 深色开始) 为浅色，其余为深色；浅色开始晚于深色开始表示跨午夜。
/// </summary>
internal static class ColorSchedule
{
    internal const string DefaultDayStartTime = "07:00";
    internal const string DefaultNightStartTime = "19:00";

    internal readonly record struct Transition(bool Dark, DateTime At);

    internal static bool TryParseMinutes(string? value, out int minutes)
    {
        minutes = 0;
        if (value is null) return false;
        var text = value.Trim();
        var colon = text.IndexOf(':');
        if (colon < 1 || colon > 2 || colon != text.LastIndexOf(':') || text.Length - colon - 1 != 2)
        {
            return false;
        }

        for (var i = 0; i < text.Length; i++)
        {
            if (i != colon && !char.IsAsciiDigit(text[i])) return false;
        }

        var hours = int.Parse(text.AsSpan(0, colon), NumberStyles.None, CultureInfo.InvariantCulture);
        var mins = int.Parse(text.AsSpan(colon + 1, 2), NumberStyles.None, CultureInfo.InvariantCulture);
        if (hours is < 0 or > 23 || mins is < 0 or > 59) return false;
        minutes = hours * 60 + mins;
        return true;
    }

    internal static string FormatMinutes(int totalMinutes)
    {
        var normalized = ((totalMinutes % 1440) + 1440) % 1440;
        return string.Create(CultureInfo.InvariantCulture, $"{normalized / 60:00}:{normalized % 60:00}");
    }

    /// <summary>读取/补丁后的规范化；非法或相同时间回退到 07:00 / 19:00。</summary>
    internal static (string DayStartTime, string NightStartTime) Normalize(string? dayStartTime, string? nightStartTime)
    {
        TryParseMinutes(DefaultDayStartTime, out var defaultDay);
        TryParseMinutes(DefaultNightStartTime, out var defaultNight);
        var hasDay = TryParseMinutes(dayStartTime, out var day);
        var hasNight = TryParseMinutes(nightStartTime, out var night);
        if (!hasDay) day = defaultDay;
        if (!hasNight) night = defaultNight;
        if (day == night)
        {
            // 与页面 normalizeColorSchedule 一致：仅一个字段缺失时回退另一侧默认；
            // 两侧都给出相同时间则全部回到默认。默认本身有效，不会再相等。
            if (hasDay && !hasNight) day = defaultDay;
            else if (!hasDay && hasNight) night = defaultNight;
            else
            {
                day = defaultDay;
                night = defaultNight;
            }
        }

        return (FormatMinutes(day), FormatMinutes(night));
    }

    /// <summary>
    /// 日出日落预报只接受成对、合法且不同的本地时刻；缺任一项、格式非法或两者相同都视为没有缓存。
    /// 与 web/src/core/settings.ts 的 normalizeSunAppearance 保持同一语义。
    /// </summary>
    internal static (string SunriseTime, string SunsetTime) NormalizeSunTimes(string? sunriseTime, string? sunsetTime)
    {
        if (!TryParseMinutes(sunriseTime, out var sunrise) ||
            !TryParseMinutes(sunsetTime, out var sunset) ||
            sunrise == sunset)
        {
            return (string.Empty, string.Empty);
        }

        return (FormatMinutes(sunrise), FormatMinutes(sunset));
    }

    /// <summary>原生侧计算日出日落模式时使用的有效时间表；没有缓存预报时退回 07:00 / 19:00。</summary>
    internal static (string DayStartTime, string NightStartTime) ResolveSunSchedule(string? sunriseTime, string? sunsetTime)
    {
        var sun = NormalizeSunTimes(sunriseTime, sunsetTime);
        return sun.SunriseTime.Length == 0
            ? (DefaultDayStartTime, DefaultNightStartTime)
            : (sun.SunriseTime, sun.SunsetTime);
    }

    internal static bool IsDarkAt(DateTime localNow, string? dayStartTime, string? nightStartTime)
    {
        var schedule = Normalize(dayStartTime, nightStartTime);
        TryParseMinutes(schedule.DayStartTime, out var day);
        TryParseMinutes(schedule.NightStartTime, out var night);
        var current = localNow.Hour * 60 + localNow.Minute;
        var daylight = day < night
            ? current >= day && current < night
            : current >= day || current < night;
        return !daylight;
    }

    /// <summary>严格晚于 localNow 的下一次定时切换，按本地日历计算以适配夏令时。</summary>
    internal static Transition NextTransition(DateTime localNow, string? dayStartTime, string? nightStartTime)
    {
        var schedule = Normalize(dayStartTime, nightStartTime);
        TryParseMinutes(schedule.DayStartTime, out var day);
        TryParseMinutes(schedule.NightStartTime, out var night);

        Transition Candidate(int minutes, bool dark)
        {
            var at = new DateTime(localNow.Year, localNow.Month, localNow.Day,
                minutes / 60, minutes % 60, 0, localNow.Kind);
            if (at <= localNow) at = at.AddDays(1);
            return new Transition(dark, at);
        }

        var nextDark = Candidate(night, true);
        var nextLight = Candidate(day, false);
        return nextDark.At < nextLight.At ? nextDark : nextLight;
    }
}
