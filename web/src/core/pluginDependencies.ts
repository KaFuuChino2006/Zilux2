/**
 * 插件依赖模型的前端口径 —— 与宿主 `PluginDependencyRules.cs` 完全同构：
 * 版本是 1~4 段数字（缺段补 0），约束支持 `||` 或、空格分隔多个比较器，
 * 运算符 `= >= <= > < ^ ~`；清单里的 `dependencies` 是 `{ 插件id: 版本约束 }`。
 * 宿主负责安装/启用时的强制校验；这里用于前端激活顺序、UI 门控与测试复现。
 */

export interface PluginDependencyCarrier {
  id: string;
  version: string;
  enabled?: boolean;
  dependencies?: Record<string, string>;
}

const MAX_CONSTRAINT_TEXT = 96;
const MAX_VERSION_TEXT = 32;
const SAFE_ID = /^[A-Za-z0-9._-]+$/;
const VERSION_PART = /^[0-9]{1,6}$/;

export function isValidPluginId(value: string): boolean {
  return typeof value === 'string' && value.length > 0 && value.length <= 128 && SAFE_ID.test(value);
}

export function parseVersion(version: string): number[] | null {
  if (typeof version !== 'string') return null;
  const raw = version.trim();
  if (!raw || raw.length > MAX_VERSION_TEXT) return null;
  const parts = raw.split('.');
  if (parts.length < 1 || parts.length > 4) return null;
  const numbers: number[] = [];
  for (const part of parts) {
    if (!VERSION_PART.test(part)) return null;
    numbers.push(Number(part));
  }
  if (numbers.some((item) => !Number.isSafeInteger(item))) return null;
  while (numbers.length < 4) numbers.push(0);
  return numbers;
}

function compareVersions(a: number[], b: number[]): number {
  for (let i = 0; i < 4; i++) {
    if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  }
  return 0;
}

interface Comparator {
  operator: '=' | '>=' | '<=' | '>' | '<' | '^' | '~';
  version: number[];
}

function parseComparator(token: string): Comparator | null {
  let op: Comparator['operator'] = '=';
  let rest = token;
  const candidates: Array<Comparator['operator']> = ['>=', '<=', '^', '~', '>', '<', '='];
  for (const candidate of candidates) {
    if (token.startsWith(candidate)) {
      op = candidate;
      rest = token.slice(candidate.length);
      break;
    }
  }
  const version = parseVersion(rest);
  if (!version) return null;
  return { operator: op, version };
}

function parseConstraint(constraint: string): Comparator[][] | null {
  if (typeof constraint !== 'string') return null;
  const text = constraint.trim();
  if (!text || text.length > MAX_CONSTRAINT_TEXT) return null;
  const alternatives: Comparator[][] = [];
  for (const alternativeText of text.split('||')) {
    const trimmed = alternativeText.trim();
    if (!trimmed) return null;
    const comparators: Comparator[] = [];
    for (const token of trimmed.split(/\s+/)) {
      if (!token) continue;
      const comparator = parseComparator(token);
      if (!comparator) return null;
      comparators.push(comparator);
    }
    if (comparators.length === 0) return null;
    alternatives.push(comparators);
  }
  return alternatives.length > 0 ? alternatives : null;
}

export function isValidConstraint(constraint: string): boolean {
  return parseConstraint(constraint) !== null;
}

function matches(version: number[], comparator: Comparator): boolean {
  const target = comparator.version;
  switch (comparator.operator) {
    case '=': return compareVersions(version, target) === 0;
    case '>=': return compareVersions(version, target) >= 0;
    case '<=': return compareVersions(version, target) <= 0;
    case '>': return compareVersions(version, target) > 0;
    case '<': return compareVersions(version, target) < 0;
    case '^': {
      if (compareVersions(version, target) < 0) return false;
      const upper = target[0] > 0 ? [target[0] + 1, 0, 0, 0]
        : target[1] > 0 ? [0, target[1] + 1, 0, 0]
          : [0, 0, target[2] + 1, 0];
      return compareVersions(version, upper) < 0;
    }
    case '~': {
      if (compareVersions(version, target) < 0) return false;
      const upper = [target[0], target[1] + 1, 0, 0];
      return compareVersions(version, upper) < 0;
    }
    default:
      return false;
  }
}

/** version 是否满足 constraint；任一方格式非法都返回 false（安全默认：不满足）。 */
export function satisfies(version: string, constraint: string): boolean {
  const parsedVersion = parseVersion(version);
  const alternatives = parseConstraint(constraint);
  if (!parsedVersion || !alternatives) return false;
  return alternatives.some((comparators) => comparators.every((comparator) => matches(parsedVersion, comparator)));
}

/** 依赖声明表（全部满足返回空串，否则返回面向用户的首条原因）。不检查 enabled。 */
export function dependencyProblem(
  plugin: PluginDependencyCarrier,
  all: readonly PluginDependencyCarrier[],
): string {
  const dependencies = plugin.dependencies ?? {};
  for (const [depId, constraint] of Object.entries(dependencies)) {
    if (depId.toLowerCase() === plugin.id.toLowerCase()) {
      return `插件「${plugin.id}」不能依赖自身。`;
    }
    if (!isValidConstraint(constraint)) {
      return `插件「${plugin.id}」对「${depId}」的版本约束无效：${constraint}`;
    }
    const target = all.find((item) => item.id.toLowerCase() === depId.toLowerCase());
    if (!target) {
      return `缺少前置插件「${depId}」（需要 ${constraint}）。`;
    }
    if (!satisfies(target.version, constraint)) {
      return `前置插件「${target.id}」版本 ${target.version} 不满足约束 ${constraint}。`;
    }
  }
  return '';
}

/** 依赖是否已安装且版本满足（忽略前置插件是否被停用）。 */
export function dependenciesInstalled(
  plugin: PluginDependencyCarrier,
  all: readonly PluginDependencyCarrier[],
): boolean {
  return dependencyProblem(plugin, all) === '';
}

/** 依赖是否都已安装、启用且自身依赖闭环（递归）。 */
export function dependenciesReady(
  plugin: PluginDependencyCarrier,
  all: readonly PluginDependencyCarrier[],
  visiting: Set<string> = new Set(),
): boolean {
  if (dependencyProblem(plugin, all) !== '') return false;
  const key = plugin.id.toLowerCase();
  if (visiting.has(key)) return false; // 环
  visiting.add(key);
  try {
    for (const depId of Object.keys(plugin.dependencies ?? {})) {
      const target = all.find((item) => item.id.toLowerCase() === depId.toLowerCase());
      if (!target) return false;
      if (target.enabled === false) return false;
      if (!dependenciesReady(target, all, visiting)) return false;
    }
    return true;
  } finally {
    visiting.delete(key);
  }
}

/** 插件当前是否可用：未被停用且全部依赖闭环。 */
export function isPluginActive(
  plugin: PluginDependencyCarrier,
  all: readonly PluginDependencyCarrier[],
): boolean {
  if (plugin.enabled === false) return false;
  return dependenciesReady(plugin, all);
}

/** 只保留当前可用的插件（考虑 enabled 与依赖闭环）。 */
export function activePlugins<T extends PluginDependencyCarrier>(all: readonly T[]): T[] {
  return all.filter((plugin) => isPluginActive(plugin, all));
}

/** 停用 targetId 时会被级联停用的插件 id（不含 target 自身）。 */
export function cascadeDisableIds(
  targetId: string,
  all: readonly PluginDependencyCarrier[],
): string[] {
  const result: string[] = [];
  const queue = [targetId.toLowerCase()];
  const seen = new Set(queue);
  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const plugin of all) {
      const id = plugin.id.toLowerCase();
      if (seen.has(id)) continue;
      const deps = Object.keys(plugin.dependencies ?? {}).map((item) => item.toLowerCase());
      if (deps.includes(current)) {
        seen.add(id);
        result.push(plugin.id);
        queue.push(id);
      }
    }
  }
  return result;
}
