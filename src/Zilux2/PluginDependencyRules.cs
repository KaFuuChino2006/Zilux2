using System.Globalization;

namespace Zilux2;

/// <summary>插件依赖判定使用的只读模型（与磁盘、UI 无关，便于单元测试）。</summary>
internal sealed record PluginDependencyInfo(
    string Id,
    string Version,
    bool Enabled,
    IReadOnlyDictionary<string, string> Dependencies);

/// <summary>
/// 插件依赖与版本约束的纯规则：
/// - 版本号采用 x / x.y / x.y.z / x.y.z.w 数字段；
/// - 约束支持 ^ ~ >= &lt;= &gt; &lt; = 与空格并列、|| 任选；
/// - 依赖图在安装与启用时都做闭环检查（缺插件、版本不满足、成环）。
/// </summary>
internal static class PluginDependencyRules
{
    public const int MaxDependencies = 32;
    private const int MaxVersionText = 32;
    private const int MaxConstraintText = 96;

    public static bool IsValidPluginId(string? id)
    {
        if (string.IsNullOrEmpty(id) || id.Length > 128) return false;
        foreach (var ch in id)
        {
            if (!(char.IsAsciiLetterOrDigit(ch) || ch is '.' or '_' or '-')) return false;
        }
        return true;
    }

    public static bool TryParseVersion(string? raw, out Version version)
    {
        version = new Version(0, 0, 0, 0);
        if (string.IsNullOrWhiteSpace(raw)) return false;
        var text = raw.Trim();
        if (text.Length > MaxVersionText) return false;
        var parts = text.Split('.');
        if (parts.Length is < 1 or > 4) return false;
        var numbers = new int[4];
        for (var i = 0; i < parts.Length; i++)
        {
            var part = parts[i];
            if (part.Length is 0 or > 6) return false;
            foreach (var ch in part)
            {
                if (!char.IsAsciiDigit(ch)) return false;
            }
            if (!int.TryParse(part, NumberStyles.None, CultureInfo.InvariantCulture, out numbers[i])) return false;
        }
        version = new Version(numbers[0], numbers[1], numbers[2], numbers[3]);
        return true;
    }

    public static bool IsValidConstraint(string? raw) => TryParseConstraint(raw, out _);

    public static bool Satisfies(string version, string constraint)
    {
        if (!TryParseVersion(version, out var parsed) || !TryParseConstraint(constraint, out var alternatives)) return false;
        foreach (var alternative in alternatives)
        {
            var all = true;
            foreach (var comparator in alternative)
            {
                if (!Matches(parsed, comparator))
                {
                    all = false;
                    break;
                }
            }
            if (all) return true;
        }
        return false;
    }

    public static bool TryValidateDependencyMap(string selfId, IReadOnlyDictionary<string, string>? dependencies, out string? error)
    {
        error = null;
        if (dependencies is null) return true;
        if (dependencies.Count > MaxDependencies)
        {
            error = $"插件依赖数量超过 {MaxDependencies} 个上限。";
            return false;
        }
        foreach (var pair in dependencies)
        {
            if (!IsValidPluginId(pair.Key))
            {
                error = $"插件依赖的标识无效：{pair.Key}";
                return false;
            }
            if (string.Equals(pair.Key, selfId, StringComparison.OrdinalIgnoreCase))
            {
                error = "插件不能依赖自身。";
                return false;
            }
            if (!IsValidConstraint(pair.Value))
            {
                error = $"插件依赖 {pair.Key} 的版本约束无效：{pair.Value}";
                return false;
            }
        }
        return true;
    }

    /// <summary>安装前检查：依赖必须全部已安装且版本满足，加入自身后依赖图不得成环。</summary>
    public static string? CheckInstallable(
        string selfId,
        string selfVersion,
        IReadOnlyDictionary<string, string>? dependencies,
        IReadOnlyList<PluginDependencyInfo> installed)
    {
        var deps = dependencies ?? EmptyDependencies;
        if (!TryValidateDependencyMap(selfId, deps, out var error)) return error;
        if (!TryParseVersion(selfVersion, out _)) return $"插件版本号无效：{selfVersion}（需要 1.0.0 形式）。";
        var existing = installed.FirstOrDefault(p => string.Equals(p.Id, selfId, StringComparison.OrdinalIgnoreCase));
        var self = new PluginDependencyInfo(existing?.Id ?? selfId, selfVersion, existing?.Enabled ?? true, deps);
        var others = installed.Where(p => !string.Equals(p.Id, selfId, StringComparison.OrdinalIgnoreCase)).ToList();
        var byId = IndexById(others);
        byId[self.Id] = self;
        foreach (var pair in deps)
        {
            if (!byId.TryGetValue(pair.Key, out var dep) || ReferenceEquals(dep, self))
            {
                return $"缺少前置插件 {pair.Key}（需要 {pair.Value}）。";
            }
            if (!TryParseVersion(dep.Version, out _) || !Satisfies(dep.Version, pair.Value))
            {
                return $"前置插件 {pair.Key} 版本不满足（需要 {pair.Value}，已安装 {dep.Version}）。";
            }
        }
        var cycle = FindCycle(CollectClosure(self, byId));
        if (cycle is not null) return "插件依赖成环，已拒绝：" + cycle + "。";
        return null;
    }

    /// <summary>启用前检查：目标自身视为启用，所有依赖必须存在、版本满足、已启用，且依赖闭包无环。</summary>
    public static string? CheckEnable(string pluginId, IReadOnlyList<PluginDependencyInfo> plugins)
    {
        var byId = IndexById(plugins);
        if (!byId.TryGetValue(pluginId, out var self)) return $"找不到插件 {pluginId}。";
        if (!self.Enabled) return "插件当前未启用。";
        var cycle = FindCycle(CollectClosure(self, byId));
        if (cycle is not null) return "插件依赖成环，无法启用：" + cycle + "。";
        foreach (var pair in self.Dependencies)
        {
            if (!byId.TryGetValue(pair.Key, out var dep))
            {
                return $"缺少前置插件 {pair.Key}，无法启用。";
            }
            if (!Satisfies(dep.Version, pair.Value))
            {
                return $"前置插件「{dep.Id}」版本不满足（需要 {pair.Value}，已安装 {dep.Version}）。";
            }
            if (!dep.Enabled)
            {
                return $"前置插件「{dep.Id}」尚未启用，请先启用它。";
            }
            if (!AllDependenciesEnabled(dep, byId, new HashSet<string>(StringComparer.OrdinalIgnoreCase)))
            {
                return $"前置插件「{dep.Id}」的依赖尚未满足，请先启用它的前置插件。";
            }
        }
        return null;
    }

    /// <summary>插件自身已启用、且所有前置插件都存在、版本满足并已启用。</summary>
    public static bool AreDependenciesEnabled(string pluginId, IReadOnlyList<PluginDependencyInfo> plugins)
    {
        var byId = IndexById(plugins);
        return byId.TryGetValue(pluginId, out var self)
            && AllDependenciesEnabled(self, byId, new HashSet<string>(StringComparer.OrdinalIgnoreCase));
    }

    /// <summary>直接或间接依赖指定插件的全部插件（不含自身，按发现顺序）。</summary>
    public static List<string> DependentsClosure(string pluginId, IReadOnlyList<PluginDependencyInfo> plugins)
    {
        var result = new List<string>();
        var visited = new HashSet<string>(StringComparer.OrdinalIgnoreCase) { pluginId };
        var queue = new Queue<string>();
        queue.Enqueue(pluginId);
        while (queue.Count > 0)
        {
            var current = queue.Dequeue();
            foreach (var plugin in plugins)
            {
                if (visited.Contains(plugin.Id)) continue;
                if (!plugin.Dependencies.Keys.Any(key => string.Equals(key, current, StringComparison.OrdinalIgnoreCase))) continue;
                visited.Add(plugin.Id);
                result.Add(plugin.Id);
                queue.Enqueue(plugin.Id);
            }
        }
        return result;
    }

    private static readonly IReadOnlyDictionary<string, string> EmptyDependencies =
        new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);

    private readonly record struct Comparator(string Operator, Version Version);

    private static Dictionary<string, PluginDependencyInfo> IndexById(IEnumerable<PluginDependencyInfo> plugins)
    {
        var byId = new Dictionary<string, PluginDependencyInfo>(StringComparer.OrdinalIgnoreCase);
        foreach (var plugin in plugins)
        {
            byId[plugin.Id] = plugin;
        }
        return byId;
    }

    private static bool AllDependenciesEnabled(
        PluginDependencyInfo plugin,
        Dictionary<string, PluginDependencyInfo> byId,
        HashSet<string> visiting)
    {
        if (!plugin.Enabled) return false;
        if (!visiting.Add(plugin.Id)) return true;
        foreach (var pair in plugin.Dependencies)
        {
            if (!byId.TryGetValue(pair.Key, out var dep)) return false;
            if (!Satisfies(dep.Version, pair.Value)) return false;
            if (!AllDependenciesEnabled(dep, byId, visiting)) return false;
        }
        visiting.Remove(plugin.Id);
        return true;
    }

    private static List<PluginDependencyInfo> CollectClosure(
        PluginDependencyInfo self,
        Dictionary<string, PluginDependencyInfo> byId)
    {
        var closure = new List<PluginDependencyInfo>();
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var queue = new Queue<PluginDependencyInfo>();
        queue.Enqueue(self);
        while (queue.Count > 0)
        {
            var current = queue.Dequeue();
            if (!seen.Add(current.Id)) continue;
            closure.Add(current);
            foreach (var key in current.Dependencies.Keys)
            {
                if (byId.TryGetValue(key, out var dep)) queue.Enqueue(dep);
            }
        }
        return closure;
    }

    private static string? FindCycle(IReadOnlyList<PluginDependencyInfo> nodes)
    {
        var byId = IndexById(nodes);
        var state = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
        var stack = new List<string>();

        string? Visit(PluginDependencyInfo node)
        {
            state[node.Id] = 1;
            stack.Add(node.Id);
            foreach (var key in node.Dependencies.Keys)
            {
                if (!byId.TryGetValue(key, out var dep)) continue;
                state.TryGetValue(dep.Id, out var depState);
                if (depState == 1)
                {
                    var start = stack.FindIndex(item => string.Equals(item, dep.Id, StringComparison.OrdinalIgnoreCase));
                    var path = stack.Skip(Math.Max(start, 0)).Concat(new[] { dep.Id });
                    return string.Join(" → ", path);
                }
                if (depState == 0)
                {
                    var found = Visit(dep);
                    if (found is not null) return found;
                }
            }
            stack.RemoveAt(stack.Count - 1);
            state[node.Id] = 2;
            return null;
        }

        foreach (var node in nodes)
        {
            state.TryGetValue(node.Id, out var nodeState);
            if (nodeState != 0) continue;
            var found = Visit(node);
            if (found is not null) return found;
        }
        return null;
    }

    private static bool TryParseConstraint(string? raw, out List<List<Comparator>> alternatives)
    {
        alternatives = [];
        if (string.IsNullOrWhiteSpace(raw)) return false;
        var text = raw.Trim();
        if (text.Length > MaxConstraintText) return false;
        foreach (var alternativeText in text.Split("||", StringSplitOptions.None))
        {
            var trimmed = alternativeText.Trim();
            if (trimmed.Length == 0) return false;
            var comparators = new List<Comparator>();
            foreach (var token in trimmed.Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries))
            {
                if (!TryParseComparator(token, out var comparator)) return false;
                comparators.Add(comparator);
            }
            if (comparators.Count == 0) return false;
            alternatives.Add(comparators);
        }
        return alternatives.Count > 0;
    }

    private static bool TryParseComparator(string token, out Comparator comparator)
    {
        comparator = default;
        var op = "=";
        foreach (var candidate in new[] { ">=", "<=", "^", "~", ">", "<", "=" })
        {
            if (!token.StartsWith(candidate, StringComparison.Ordinal)) continue;
            op = candidate;
            token = token[candidate.Length..];
            break;
        }
        if (!TryParseVersion(token, out var version)) return false;
        comparator = new Comparator(op, version);
        return true;
    }

    private static bool Matches(Version version, Comparator comparator)
    {
        var target = comparator.Version;
        switch (comparator.Operator)
        {
            case "=":
                return version.CompareTo(target) == 0;
            case ">=":
                return version.CompareTo(target) >= 0;
            case "<=":
                return version.CompareTo(target) <= 0;
            case ">":
                return version.CompareTo(target) > 0;
            case "<":
                return version.CompareTo(target) < 0;
            case "^":
            {
                if (version.CompareTo(target) < 0) return false;
                Version upper;
                if (target.Major > 0) upper = new Version(target.Major + 1, 0, 0, 0);
                else if (target.Minor > 0) upper = new Version(0, target.Minor + 1, 0, 0);
                else upper = new Version(0, 0, target.Build + 1, 0);
                return version.CompareTo(upper) < 0;
            }
            case "~":
            {
                if (version.CompareTo(target) < 0) return false;
                var upper = new Version(target.Major, target.Minor + 1, 0, 0);
                return version.CompareTo(upper) < 0;
            }
            default:
                return false;
        }
    }
}
