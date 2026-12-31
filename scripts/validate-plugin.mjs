#!/usr/bin/env node
// Zilux2 插件独立校验器（零依赖，Node 20+）。
// 目标：第三方作者在导入应用之前，用与宿主导入/运行阶段一致的规则自检 plugin.json 与入口模块。
// 用法：
//   node scripts/validate-plugin.mjs                    # 校验开发模板 + plugins/ 下全部官方插件
//   node scripts/validate-plugin.mjs <目录|plugin.json|file.zplug> [...]
//   node scripts/validate-plugin.mjs --json <路径...>
// 退出码：0 全部通过；1 存在无效插件；2 用法/工具错误。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, '..');

export const LIMITS = {
  manifestBytes: 256 * 1024,
  entryBytes: 8 * 1024 * 1024,
  idLength: 128,
  maxDependencies: 32,
  maxPermissions: 40,
  maxContributions: 40,
  maxTags: 20,
  maxPlatformOps: 120,
  maxPlatformApis: 12,
  maxAuthMethods: 8,
};

const ALLOWED_LOGIN_METHODS = ['qr', 'web', 'cookie', 'none'];
const ALLOWED_PATH_PREFIXES = [
  '/api/account', '/api/library', '/api/discover', '/api/playlists',
  '/api/kugou', '/api/search', '/api/soda',
];
const KNOWN_PERMISSIONS = [
  'platform.login', 'platform.api', 'platform.call', 'platform.provide',
  'plugin.quick', 'plugin.settings', 'plugin.storage', 'ui.actions', 'home.tile',
  'desktop.capsule', 'desktop.wallpaper', 'lyric.effect',
  'feature.airplay', 'feature.remote', 'feature.wallpaper', 'ui.rail', 'ui.quick',
];
const RESERVED_WINDOWS_NAMES = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
// 与宿主 PluginCatalogService.PluginContributions.PermissionRules 保持一致：
// 贡献点不是随便写的字符串，声明它就必须同时在 permissions 里声明对应能力。
export const CONTRIBUTION_PERMISSION_RULES = [
  { prefix: 'desktop.capsule', permission: 'desktop.capsule', exact: true },
  { prefix: 'wallpaper.desktop', permission: 'desktop.wallpaper', exact: true },
  { prefix: 'feature.airplay', permission: 'feature.airplay', exact: true },
  { prefix: 'feature.remote', permission: 'feature.remote', exact: true },
  { prefix: 'feature.wallpaper', permission: 'feature.wallpaper', exact: true },
  { prefix: 'ui.rail.', permission: 'ui.rail', exact: false },
  { prefix: 'ui.quick.', permission: 'ui.quick', exact: false },
  { prefix: 'home.tile.', permission: 'home.tile', exact: false },
  { prefix: 'platform.login.', permission: 'platform.login', exact: false },
  { prefix: 'platform.api.', permission: 'platform.api', exact: false },
  { prefix: 'lyric.effect.', permission: 'lyric.effect', exact: false },
];

/** 贡献点需要的最小权限；未登记的贡献点返回 null（由专用宿主桥自行约束）。 */
export function requiredContributionPermission(contribution) {
  const name = trimText(contribution);
  if (!name) return null;
  const lower = name.toLowerCase();
  for (const rule of CONTRIBUTION_PERMISSION_RULES) {
    const matched = rule.exact ? lower === rule.prefix : lower.startsWith(rule.prefix) && lower.length > rule.prefix.length;
    if (matched) return rule.permission;
  }
  return null;
}

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const trimText = (value) => (typeof value === 'string' ? value.trim() : '');
const normalizeInline = (value) => (typeof value === 'string' ? value.trim().replace(/[\s\u0000-\u001f\u007f]+/g, ' ') : '');

export function isSafePluginId(id) {
  return typeof id === 'string' && id.length > 0 && id.length <= 128 && !/[<>:"/\\|?*\u0000-\u001f]/.test(id)
    && id !== '.' && id !== '..' && !id.endsWith('.') && !id.endsWith(' ');
}

export function isSafePlatformId(id) {
  return typeof id === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(id);
}

function isSafeName(name, maxLength) {
  return typeof name === 'string' && name.length > 0 && name.length <= maxLength && /^[A-Za-z0-9_-]+$/.test(name);
}

/** 版本号：x / x.y / x.y.z / x.y.z.w，每段 1–6 位数字，总长 ≤ 32（与 PluginDependencyRules.TryParseVersion 一致）。 */
export function parseVersion(raw) {
  if (typeof raw !== 'string') return null;
  const text = raw.trim();
  if (!text || text.length > 32) return null;
  const parts = text.split('.');
  if (parts.length < 1 || parts.length > 4) return null;
  const numbers = [];
  for (const part of parts) {
    if (!/^\d{1,6}$/.test(part)) return null;
    numbers.push(Number(part));
  }
  while (numbers.length < 4) numbers.push(0);
  return numbers;
}

/** 约束语法：空格并列的 >= <= > < = ^ ~ 比较器，|| 表示任选；镜像宿主 IsValidConstraint。 */
export function isValidConstraint(raw) {
  if (typeof raw !== 'string') return false;
  const text = raw.trim();
  if (!text || text.length > 96) return false;
  const alternatives = text.split('||');
  for (const alternative of alternatives) {
    const trimmed = alternative.trim();
    if (!trimmed) return false;
    const tokens = trimmed.split(/\s+/);
    for (const token of tokens) {
      const match = /^(>=|<=|>|<|=|\^|~)?(\d+(?:\.\d+){0,3})$/.exec(token);
      if (!match || !parseVersion(match[2])) return false;
    }
  }
  return true;
}

function validateEntryPath(entry, errors, warnings) {
  const normalized = trimText(entry);
  if (!normalized) {
    errors.push('entry 不能为空，需要指向包内的入口文件（如 entry.js）。');
    return '';
  }
  if (normalized.length > 260) errors.push('entry 路径超过 260 个字符上限。');
  if (normalized.includes('\\')) errors.push('entry 必须使用正斜杠 / 分隔路径，不能包含反斜杠。');
  if (normalized.startsWith('/') || /^[A-Za-z]:/.test(normalized) || normalized.startsWith('//')) {
    errors.push('entry 必须是包内相对路径，不能以 / 开头或带盘符。');
  }
  const segments = normalized.split('/');
  for (const segment of segments) {
    if (!segment) { errors.push('entry 路径不能包含空路径段（如 a//b 或结尾的 /）。'); break; }
    if (segment === '.' || segment === '..') { errors.push('entry 路径不能包含 . 或 .. 路径段。'); continue; }
    if (segment.endsWith('.') || segment.endsWith(' ')) { errors.push(`entry 路径段「${segment}」不能以点或空格结尾。`); continue; }
    if (/[<>:"|?*\u0000-\u001f]/.test(segment)) { errors.push(`entry 路径段「${segment}」包含非法字符。`); continue; }
    const stem = segment.split('.')[0];
    if (RESERVED_WINDOWS_NAMES.test(stem)) errors.push(`entry 路径段「${segment}」是 Windows 保留设备名。`);
  }
  if (/\s/.test(normalized)) warnings.push('entry 含空白字符，虽然宿主允许，但建议使用无空格的简单文件名。');
  return normalized;
}

function readStringArray(root, key, maxItems, errors, warnings) {
  if (!(key in root)) return [];
  const value = root[key];
  if (!Array.isArray(value)) {
    errors.push(`${key} 必须是字符串数组。`);
    return [];
  }
  const result = [];
  const seen = new Set();
  value.forEach((item, index) => {
    if (typeof item !== 'string') { errors.push(`${key}[${index}] 必须是字符串，当前为 ${item === null ? 'null' : typeof item}。`); return; }
    const text = normalizeInline(item);
    if (!text) { errors.push(`${key}[${index}] 不能为空字符串。`); return; }
    if (seen.has(text.toLowerCase())) { warnings.push(`${key} 中「${text}」重复，将只保留一项。`); return; }
    seen.add(text.toLowerCase());
    if (result.length >= maxItems) { errors.push(`${key} 超过 ${maxItems} 项上限（宿主会截断超出部分）。`); return; }
    result.push(text);
  });
  return result;
}

function validatePlatform(platform, permissions, contributions, errors, warnings) {
  if (!isObject(platform)) {
    errors.push('platform 必须是对象。');
    return null;
  }
  const idRaw = trimText(platform.id);
  if (!/^[A-Za-z0-9_-]{1,40}$/.test(idRaw)) {
    errors.push('platform.id 必须是 1–40 位的字母、数字、下划线或短横线。');
  }
  const id = idRaw.toLowerCase();
  if (platform.name !== undefined && typeof platform.name !== 'string') errors.push('platform.name 必须是字符串。');
  if (id && !contributions.some((item) => item.toLowerCase() === `platform.login.${id}`)) {
    errors.push(`平台插件必须在 contributions 中声明 platform.login.${id}（宿主凭此识别登录贡献）。`);
  }
  if (!permissions.includes('platform.provide')) {
    errors.push('平台插件必须声明 permissions 中的 platform.provide（入口需调用 ctx.platform.provide 注册平台）。');
  }
  const apis = [];
  if (!Array.isArray(platform.apis) || platform.apis.length === 0) {
    errors.push('platform.apis 必须是非空字符串数组。');
  } else {
    if (platform.apis.length > LIMITS.maxPlatformApis) errors.push(`platform.apis 超过 ${LIMITS.maxPlatformApis} 项上限。`);
    const seenApis = new Set();
    platform.apis.forEach((item, index) => {
      if (typeof item !== 'string' || !/^[A-Za-z0-9_-]{1,24}$/.test(item)) {
        errors.push(`platform.apis[${index}] 必须是 1–24 位字母、数字、下划线或短横线组成的字符串。`);
        return;
      }
      const lower = item.toLowerCase();
      if (seenApis.has(lower)) { warnings.push(`platform.apis 中「${item}」重复。`); return; }
      seenApis.add(lower);
      apis.push(item);
    });
    if (!seenApis.has('auth')) errors.push('platform.apis 必须包含 auth（至少提供账号状态与登录能力）。');
  }
  const hasNonAuthApi = apis.some((item) => item.toLowerCase() !== 'auth');
  if (hasNonAuthApi) {
    if (!contributions.some((item) => item.toLowerCase() === `platform.api.${id}`)) {
      errors.push(`平台声明了非 auth 接口，必须在 contributions 中声明 platform.api.${id}（宿主只对已声明的接口放行）。`);
    }
    if (!permissions.includes('platform.api')) errors.push('平台声明了非 auth 接口，必须声明 permissions 中的 platform.api。');
  }
  const methods = [];
  if (!isObject(platform.auth)) {
    errors.push('platform.auth 必须是对象，且包含 methods 数组。');
  } else if (!Array.isArray(platform.auth.methods) || platform.auth.methods.length === 0) {
    errors.push('platform.auth.methods 必须是非空字符串数组（可用：qr、web、cookie、none）。');
  } else {
    if (platform.auth.methods.length > LIMITS.maxAuthMethods) errors.push(`platform.auth.methods 超过 ${LIMITS.maxAuthMethods} 项上限。`);
    platform.auth.methods.forEach((item, index) => {
      if (typeof item !== 'string' || !ALLOWED_LOGIN_METHODS.includes(item)) {
        errors.push(`platform.auth.methods[${index}] 不受支持：${JSON.stringify(item)}（可用：qr、web、cookie、none）。`);
      } else if (!methods.includes(item)) methods.push(item);
    });
  }
  const hasQr = methods.includes('qr');
  const hasWeb = methods.includes('web');
  const ops = [];
  if (!isObject(platform.ops) || Object.keys(platform.ops).length === 0) {
    errors.push('platform.ops 必须是非空对象，键为 <api>.<op>。');
  } else {
    const keys = Object.keys(platform.ops);
    if (keys.length > LIMITS.maxPlatformOps) errors.push(`platform.ops 超过 ${LIMITS.maxPlatformOps} 项上限。`);
    const apiSet = new Set(apis.map((item) => item.toLowerCase()));
    for (const key of keys) {
      const dot = key.indexOf('.');
      if (dot <= 0 || dot === key.length - 1 || key.indexOf('.', dot + 1) !== -1) {
        errors.push(`platform.ops 键「${key}」必须形如 <api>.<op>。`);
        continue;
      }
      const apiName = key.slice(0, dot);
      const opName = key.slice(dot + 1);
      if (!/^[A-Za-z0-9_-]{1,24}$/.test(apiName)) errors.push(`platform.ops 键「${key}」的 api 段无效。`);
      else if (!apiSet.has(apiName.toLowerCase())) errors.push(`platform.ops 键「${key}」引用了 platform.apis 未声明的接口 ${apiName}。`);
      if (!/^[A-Za-z0-9_-]{1,48}$/.test(opName)) errors.push(`platform.ops 键「${key}」的 op 段必须为 1–48 位字母、数字、下划线或短横线。`);
      const spec = platform.ops[key];
      if (!isObject(spec)) { errors.push(`platform.ops.${key} 必须是对象 { method, path, auth }。`); continue; }
      const method = spec.method;
      if (method !== 'GET' && method !== 'POST') errors.push(`platform.ops.${key}.method 只能是 GET 或 POST。`);
      const route = spec.path;
      if (typeof route !== 'string' || !route || route.length > 200) {
        errors.push(`platform.ops.${key}.path 必须是 1–200 字符的字符串。`);
      } else {
        if (!route.startsWith('/') || route.startsWith('//')) errors.push(`platform.ops.${key}.path 必须以单个 / 开头。`);
        if (route.includes('..') || route.includes('//')) errors.push(`platform.ops.${key}.path 不能包含 .. 或 //。`);
        if (!/^[A-Za-z0-9/_.-]+$/.test(route)) errors.push(`platform.ops.${key}.path 只能包含字母、数字与 / _ - . 。`);
        const allowed = ALLOWED_PATH_PREFIXES.some((prefix) => route === prefix || route.startsWith(`${prefix}/`) || route.startsWith(`${prefix}?`));
        if (!allowed) errors.push(`platform.ops.${key}.path「${route}」不在宿主允许的接口前缀内（${ALLOWED_PATH_PREFIXES.join(' ')}）。`);
        if (route.includes('?') || route.includes('#')) {
          errors.push(`platform.ops.${key}.path 不能带查询串或片段，请把参数放到调用参数里。`);
        }
      }
      const auth = spec.auth;
      if (typeof auth !== 'string' || !auth) {
        errors.push(`platform.ops.${key}.auth 必须声明为 session 或 platform.auth.methods 中已声明的方式。`);
      } else if (auth !== 'session' && !methods.includes(auth)) {
        errors.push(`platform.ops.${key}.auth「${auth}」未在 platform.auth.methods 中声明（已声明：${methods.join(', ') || '无'}）。`);
      }
      if (auth === 'qr' && !hasQr) errors.push(`platform.ops.${key} 使用 qr 登录流程，但 platform.auth.methods 未声明 qr。`);
      if (auth === 'web' && !hasWeb) errors.push(`platform.ops.${key} 使用 web 登录流程，但 platform.auth.methods 未声明 web。`);
      const isAuthApi = apiName.toLowerCase() === 'auth';
      if (isAuthApi && auth !== 'session' && auth !== 'qr' && auth !== 'web' && auth !== 'cookie' && auth !== 'none') {
        errors.push(`platform.ops.${key}.auth 只能是 session 或 platform.auth.methods 中已声明的方式。`);
      }
      if (!isAuthApi && auth !== 'session') {
        // 宿主策略：非 auth 接口只允许会话鉴权（登录过程中的接口才可声明 qr/web/cookie/none）。
        errors.push(`platform.ops.${key} 属于非 auth 接口，auth 只能是 session；登录流程接口请放在 auth.* 命名空间下。`);
      }
      if (spec.body !== undefined) {
        // body 列出走 JSON 请求体的参数名（仅 POST）：宿主 Broker 不把它们放进查询串（如粘贴导入的 Cookie）。
        if (method !== 'POST') errors.push(`platform.ops.${key}.body 只能用于 POST 接口。`);
        else if (!Array.isArray(spec.body)) errors.push(`platform.ops.${key}.body 必须是参数名数组。`);
        else if (spec.body.length > 8) errors.push(`platform.ops.${key}.body 超过 8 项上限。`);
        else {
          const seenBody = new Set();
          for (const item of spec.body) {
            if (typeof item !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]{0,39}$/.test(item)) {
              errors.push(`platform.ops.${key}.body 含无效参数名：${JSON.stringify(item)}（需为字母、数字、下划线且不以数字开头）。`);
            } else if (seenBody.has(item)) {
              errors.push(`platform.ops.${key}.body 含重复参数名：${item}。`);
            } else seenBody.add(item);
          }
        }
      }
      ops.push(key);
    }
    if (!keys.some((key) => key.startsWith('auth.'))) warnings.push('platform.ops 中没有 auth.* 接口，登录状态与扫码/网页登录可能无法工作。');
  }
  for (const contribution of contributions) {
    const lower = contribution.toLowerCase();
    if (lower.startsWith('platform.login.') && lower !== `platform.login.${id}`) {
      errors.push(`contribution「${contribution}」与 platform.id「${id}」不一致。`);
    }
    if (lower.startsWith('platform.api.') && lower !== `platform.api.${id}`) {
      errors.push(`contribution「${contribution}」与 platform.id「${id}」不一致。`);
    }
  }
  return { id, apis, methods, ops };
}

function scanSourcePermissions(source, permissions, errors) {
  const checks = [
    { pattern: /\bctx\s*\.\s*settings\s*\.\s*(get|set|toggle|page|onChanged)\s*\(/g, permission: 'plugin.settings', label: 'ctx.settings' },
    { pattern: /\bctx\s*\.\s*quick\s*\.\s*(toggle|page|refresh)\s*\(/g, permission: 'plugin.quick', label: 'ctx.quick' },
    { pattern: /\bctx\s*\.\s*platform\s*\.\s*call\s*\(/g, permission: 'platform.call', label: 'ctx.platform.call' },
    { pattern: /\bctx\s*\.\s*platform\s*\.\s*provide\s*\(/g, permission: 'platform.provide', label: 'ctx.platform.provide' },
    { pattern: /\bctx\s*\.\s*home\s*\.\s*(registerTile|refreshTiles)\b/g, permission: 'home.tile', label: 'ctx.home' },
    { pattern: /\bctx\s*\.\s*actions\s*\.\s*(playTracks|openLogin|openSettings|openQuick|focusSearch|toast|onAuthChange|playTrack|openPlaylist)\s*\(/g, permission: 'ui.actions', label: 'ctx.actions' },
    { pattern: /\bctx\s*\.\s*storage\s*\.\s*(get|set|remove)\s*\(/g, permission: 'plugin.storage', label: 'ctx.storage' },
  ];
  for (const check of checks) {
    if (permissions.includes(check.permission)) continue;
    if (check.pattern.test(source)) {
      errors.push(`入口模块使用了 ${check.label}，但 permissions 未声明 ${check.permission}（运行时会抛 PluginPermissionError）。`);
    }
    check.pattern.lastIndex = 0;
  }
}

function checkEntrySyntax(entryPath, label, errors) {
  let tempDir = null;
  try {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zilux2-entry-'));
    const tempFile = path.join(tempDir, `${label.replace(/[^A-Za-z0-9._-]/g, '_')}.mjs`);
    fs.copyFileSync(entryPath, tempFile);
    const result = spawnSync(process.execPath, ['--check', tempFile], { encoding: 'utf8' });
    if (result.error) {
      errors.push(`无法执行入口语法检查：${result.error.message}`);
    } else if (result.status !== 0) {
      const detail = String(result.stderr || '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean).slice(0, 3).join(' ');
      errors.push(`入口模块语法检查失败：${detail}`);
    }
  } finally {
    if (tempDir) { try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch { /* ignore */ } }
  }
}

/** 校验已解包的插件目录。返回 {ok, id, name, version, errors, warnings, manifest}。 */
export function validateDirectory(rootDir) {
  const result = { input: rootDir, ok: false, id: '', name: '', version: '', errors: [], warnings: [] };
  const errors = result.errors;
  const warnings = result.warnings;
  const manifestPath = path.join(rootDir, 'plugin.json');
  let stat;
  try { stat = fs.statSync(manifestPath); } catch { errors.push('找不到 plugin.json。'); return result; }
  if (!stat.isFile()) { errors.push('plugin.json 不是文件。'); return result; }
  if (stat.size > LIMITS.manifestBytes) { errors.push(`plugin.json 超过 ${LIMITS.manifestBytes / 1024} KB 上限。`); return result; }
  let raw;
  try { raw = fs.readFileSync(manifestPath, 'utf8').replace(/^\uFEFF/, ''); } catch (error) { errors.push(`无法读取 plugin.json：${error.message}`); return result; }
  let root;
  try { root = JSON.parse(raw); } catch (error) { errors.push(`plugin.json 不是合法 JSON：${error.message}`); return result; }
  if (!isObject(root)) { errors.push('plugin.json 顶层必须是对象。'); return result; }

  if (root.manifestVersion !== 1) errors.push('manifestVersion 必须为数字 1。');
  const idRaw = trimText(root.id);
  if (!idRaw) errors.push('id 必须是非空字符串。');
  else if (!isSafePluginId(idRaw)) errors.push(`id「${idRaw}」无效：长度 1–128，只能包含字母、数字、点、下划线、短横线，不能有路径分隔符或以点/空格结尾。`);
  result.id = idRaw;
  if (typeof root.id === 'string' && root.id !== idRaw) warnings.push('id 首尾空白会在导入时被去除，建议直接写规范值。');

  const versionRaw = trimText(root.version);
  if (!parseVersion(versionRaw)) {
    errors.push(`version 无效：${versionRaw || '(空)'}（需要 x / x.y / x.y.z / x.y.z.w，每段 1–6 位数字）。`);
  }
  result.version = versionRaw;

  const name = normalizeInline(root.name);
  result.name = name;
  if (!name) errors.push('name 必须是非空字符串。');
  else if (name.length > 80) warnings.push('name 超过 80 个字符，宿主会截断显示。');
  if (typeof root.author === 'string' && root.author.length > 100) warnings.push('author 超过 100 个字符，宿主会截断。');
  if (typeof root.description === 'string' && root.description.length > 600) warnings.push('description 超过 600 个字符，宿主会截断。');

  const runtime = trimText(root.runtime);
  if (!runtime) errors.push('runtime 必须是非空字符串（推荐 "web"）。');
  else if (runtime.length > 40) errors.push('runtime 超过 40 个字符。');
  else if (runtime.toLowerCase() !== 'web') errors.push(`runtime「${runtime}」不受统一插件运行时支持，请使用 "web"。`);
  if (root.apiVersion !== 1) errors.push('apiVersion 必须为数字 1（宿主统一运行时 apiVersion=1）。');

  const entry = validateEntryPath(root.entry, errors, warnings);
  if (typeof root.entry === 'string' && root.entry !== trimText(root.entry)) warnings.push('entry 首尾空白会被去除，建议直接写规范值。');
  // 可选：主页面激活模块（entry.js）。entry 是 HTML 场景页（如桌面壁纸）时，宿主的统一插件运行时
  // 读 webEntry 作为模块入口；entry 本身仍是宿主页面桥加载的场景页。
  let webEntry = '';
  if (root.webEntry !== undefined) {
    webEntry = validateEntryPath(root.webEntry, errors, warnings);
    if (webEntry && !webEntry.toLowerCase().endsWith('.js')) errors.push('webEntry 必须指向 .js 模块（如 entry.js）。');
    if (webEntry === entry) errors.push('webEntry 不能与 entry 相同。');
  }

  const permissions = readStringArray(root, 'permissions', LIMITS.maxPermissions, errors, warnings);
  const contributions = readStringArray(root, 'contributions', LIMITS.maxContributions, errors, warnings);
  readStringArray(root, 'tags', LIMITS.maxTags, errors, warnings);
  for (const permission of permissions) {
    if (!KNOWN_PERMISSIONS.includes(permission)) warnings.push(`权限「${permission}」不在已知权限清单内，运行时不会为它开放任何额外能力（请检查是否拼写错误）。`);
  }
  if (trimText(root.id).toLowerCase() === 'zilux2') warnings.push('zilux2 是官方保留前缀，建议第三方使用自己的反向域名 id。');

  const dependencies = {};
  if ('dependencies' in root) {
    if (!isObject(root.dependencies)) errors.push('dependencies 必须是对象：{ "插件 id": "版本约束" }。');
    else {
      const entries = Object.entries(root.dependencies);
      if (entries.length > LIMITS.maxDependencies) errors.push(`dependencies 超过 ${LIMITS.maxDependencies} 个上限。`);
      const seenKeys = new Map();
      for (const [key, value] of entries) {
        const depId = key.trim();
        if (!isSafePluginId(depId)) { errors.push(`依赖标识无效：${JSON.stringify(key)}。`); continue; }
        if (seenKeys.has(depId.toLowerCase())) { errors.push(`依赖 ${depId} 重复声明（键「${key}」与「${seenKeys.get(depId.toLowerCase())}」）。`); continue; }
        seenKeys.set(depId.toLowerCase(), key);
        if (depId.toLowerCase() === idRaw.toLowerCase()) { errors.push('插件不能依赖自身。'); continue; }
        if (typeof value !== 'string' || !isValidConstraint(value)) {
          errors.push(`依赖 ${depId} 的版本约束无效：${JSON.stringify(value)}（示例：">=1.0.0"、"^1.2.0"、"~1.2.0"、">=1.0.0 <2.0.0"、"1.0.0 || >=2.0.0"）。`);
          continue;
        }
        dependencies[depId] = value.trim();
      }
    }
  }

  let platform = null;
  if ('platform' in root) platform = validatePlatform(root.platform, permissions, contributions, errors, warnings);

  for (const contribution of contributions) {
    const required = requiredContributionPermission(contribution);
    if (!required) continue;
    if (!permissions.some((permission) => permission.toLowerCase() === required)) {
      errors.push(`contribution「${contribution}」需要 permissions 中包含 ${required}（宿主与运行时都按贡献点校验权限）。`);
    }
  }

  const isWebModule = runtime.toLowerCase() === 'web' && root.apiVersion === 1 && entry.toLowerCase().endsWith('.js');
  if (runtime.toLowerCase() === 'web' && root.apiVersion === 1 && entry && !entry.toLowerCase().endsWith('.js')) {
    // 宿主的统一前端运行时只接管 .js 模块；.html 等入口由各自的宿主桥加载（例如动态壁纸、旧版歌词效果）。
    // 因此这里只提示，不判为无效；第三方插件若要使用磁贴/便捷设置/平台 API，请使用 .js 入口。
    if (!entry.toLowerCase().endsWith('.html')) {
      warnings.push('入口不是 .js ES 模块：统一运行时不会激活它（只有 .html 等由专用宿主桥接管的入口才可省略 activate）。');
    }
  }
  if (webEntry) {
    let resolvedWeb = null;
    try { resolvedWeb = path.resolve(rootDir, webEntry); } catch { resolvedWeb = null; }
    const relativeWeb = resolvedWeb ? path.relative(path.resolve(rootDir), resolvedWeb) : '';
    if (!resolvedWeb || relativeWeb.startsWith('..') || path.isAbsolute(relativeWeb)) {
      errors.push('webEntry 解析后越出了插件目录。');
    } else {
      let webStat = null;
      try { webStat = fs.statSync(resolvedWeb); } catch { /* missing */ }
      if (!webStat) errors.push(`找不到网页入口文件「${webEntry}」（主页面激活模块）。`);
      else if (!webStat.isFile()) errors.push(`网页入口「${webEntry}」不是文件。`);
      else if (webStat.size > LIMITS.entryBytes) errors.push(`网页入口「${webEntry}」超过 ${LIMITS.entryBytes / (1024 * 1024)} MB 上限。`);
      else if (runtime.toLowerCase() === 'web' && root.apiVersion === 1) {
        let webSource = '';
        try { webSource = fs.readFileSync(resolvedWeb, 'utf8'); } catch (error) { errors.push(`无法读取网页入口文件：${error.message}`); }
        if (webSource) {
          checkEntrySyntax(resolvedWeb, `${result.id || 'plugin'}-${result.version || '0'}-web`, errors);
          scanSourcePermissions(webSource, permissions, errors);
          if (!/\bactivate\b/.test(webSource)) warnings.push('网页入口中未找到 activate 导出，请确认入口导出了 activate(ctx)（或 default.activate）。');
          if (/\bimport\s+[^;]*\bfrom\s*['"](?!\.?\/)/.test(webSource) || /\bimport\s*\(\s*['"](?!\.?\/)/.test(webSource)) {
            errors.push('网页入口模块不能依赖裸模块名（如 import x from "pkg"）；统一运行时以 Blob 模块加载入口，只允许自包含 ESM。');
          }
        }
      }
    }
  }
  let entrySource = '';
  if (entry) {
    let resolved = null;
    try { resolved = path.resolve(rootDir, entry); } catch { resolved = null; }
    const relative = resolved ? path.relative(path.resolve(rootDir), resolved) : '';
    if (!resolved || relative.startsWith('..') || path.isAbsolute(relative)) {
      errors.push('entry 解析后越出了插件目录。');
    } else {
      let entryStat = null;
      try { entryStat = fs.statSync(resolved); } catch { /* missing */ }
      if (!entryStat) errors.push(`找不到入口文件「${entry}」（宿主会标记 entryError，插件无法激活）。`);
      else if (!entryStat.isFile()) errors.push(`入口「${entry}」不是文件。`);
      else if (entryStat.size > LIMITS.entryBytes) errors.push(`入口「${entry}」超过 ${LIMITS.entryBytes / (1024 * 1024)} MB 上限。`);
      else if (isWebModule) {
        try { entrySource = fs.readFileSync(resolved, 'utf8'); } catch (error) { errors.push(`无法读取入口文件：${error.message}`); }
        if (entrySource) checkEntrySyntax(resolved, `${result.id || 'plugin'}-${result.version || '0'}`, errors);
      }
    }
  }
  if (isWebModule && entrySource) {
    scanSourcePermissions(entrySource, permissions, errors);
    if (!/\bactivate\b/.test(entrySource)) warnings.push('入口模块中未找到 activate 导出，请确认入口导出了 activate(ctx)（或 default.activate）；仅由专用宿主桥接管的入口可忽略此项）。');
    if (/\bimport\s+[^;]*\bfrom\s*['"](?!\.?\/)/.test(entrySource) || /\bimport\s*\(\s*['"](?!\.?\/)/.test(entrySource)) {
      errors.push('入口模块不能依赖裸模块名（如 import x from "pkg"）；统一运行时以 Blob 模块加载入口，只允许自包含 ESM。');
    }
  }

  result.manifest = { id: idRaw, name, version: versionRaw, runtime, apiVersion: root.apiVersion, entry, permissions, contributions, dependencies, platform };
  result.ok = errors.length === 0;
  return result;
}

function runTar(args) {
  return spawnSync('tar', args, { encoding: 'utf8', windowsHide: true, maxBuffer: 16 * 1024 * 1024 });
}

function listZipEntries(zipPath) {
  const result = runTar(['-tf', zipPath]);
  if (result.error) throw new Error(`无法调用系统 tar 读取 .zplug：${result.error.message}`);
  if (result.status !== 0) throw new Error(`无法读取压缩包：${(result.stderr || '').trim() || `tar 退出码 ${result.status}`}`);
  return String(result.stdout || '').split(/\r?\n/).map((line) => line.replace(/\\/g, '/')).filter(Boolean);
}

/** 校验 .zplug（zip）或目录/集合目录/plugin.json。返回结果数组；工具级错误抛异常。 */
export function validatePath(inputPath) {
  const resolved = path.resolve(inputPath);
  let stat;
  try { stat = fs.statSync(resolved); } catch { throw new Error(`路径不存在：${inputPath}`); }
  if (stat.isFile() && path.basename(resolved).toLowerCase() === 'plugin.json') {
    return [validateDirectory(path.dirname(resolved))];
  }
  if (stat.isDirectory()) {
    if (fs.existsSync(path.join(resolved, 'plugin.json'))) return [validateDirectory(resolved)];
    const children = fs.readdirSync(resolved, { withFileTypes: true })
      .filter((item) => item.isDirectory() && fs.existsSync(path.join(resolved, item.name, 'plugin.json')))
      .map((item) => path.join(resolved, item.name));
    if (children.length === 0) throw new Error(`目录中没有 plugin.json，也没有包含 plugin.json 的子目录：${inputPath}`);
    return children.map((child) => validateDirectory(child));
  }
  if (stat.isFile()) {
    // .zplug 本质为 zip。先检查条目列表，拒绝绝对路径与 .. 路径段。
    const entries = listZipEntries(resolved);
    const unsafe = entries.filter((entry) => entry.startsWith('/') || /^[A-Za-z]:/.test(entry) || entry.split('/').includes('..'));
    if (unsafe.length > 0) {
      return [{ input: inputPath, ok: false, id: '', name: '', version: '', errors: [`压缩包包含不安全的条目路径：${unsafe.slice(0, 3).join(', ')}`], warnings: [] }];
    }
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zilux2-plugin-validate-'));
    try {
      const extract = runTar(['-xf', resolved, '-C', tempDir]);
      if (extract.error) throw new Error(`无法调用系统 tar 解包：${extract.error.message}`);
      if (extract.status !== 0) throw new Error(`解包失败：${(extract.stderr || '').trim() || `tar 退出码 ${extract.status}`}`);
      let rootDir = null;
      if (fs.existsSync(path.join(tempDir, 'plugin.json'))) rootDir = tempDir;
      else {
        const dirs = fs.readdirSync(tempDir, { withFileTypes: true }).filter((item) => item.isDirectory() && item.name !== '__MACOSX' && fs.existsSync(path.join(tempDir, item.name, 'plugin.json')));
        if (dirs.length === 1) rootDir = path.join(tempDir, dirs[0].name);
        else if (dirs.length > 1) throw new Error('压缩包内存在多个 plugin.json，无法确定插件根目录。');
      }
      if (!rootDir) {
        return [{ input: inputPath, ok: false, id: '', name: '', version: '', errors: ['压缩包内找不到 plugin.json（应位于根目录，或唯一的顶层目录中）。'], warnings: [] }];
      }
      const result = validateDirectory(rootDir);
      return [{ ...result, input: inputPath }];
    } finally {
      try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  }
  throw new Error(`不支持的输入：${inputPath}`);
}

function validateDependencyGraph(results) {
  const byId = new Map();
  for (const result of results) {
    if (!result.manifest || !result.id) continue;
    const key = result.id.toLowerCase();
    if (byId.has(key)) {
      result.errors.push(`插件 id「${result.id}」与另一个待校验包重复（${byId.get(key).input}），不能同时安装。`);
      result.ok = false;
    } else byId.set(key, result);
    if (result.version && !parseVersion(result.version)) {
      result.errors.push(`version 无效：${result.version}`);
      result.ok = false;
    }
  }
  const visiting = new Set();
  const visited = new Set();
  const reported = new Set();
  const visit = (key, trail) => {
    if (visited.has(key)) return;
    if (visiting.has(key)) {
      const index = trail.indexOf(key);
      const cycle = trail.slice(index).concat(key);
      if (!reported.has(cycle[0])) {
        reported.add(cycle[0]);
        const owner = byId.get(cycle[0]);
        owner.errors.push(`插件依赖成环：${cycle.join(' → ')}。`);
        owner.ok = false;
      }
      return;
    }
    visiting.add(key);
    const result = byId.get(key);
    for (const depId of Object.keys(result.manifest.dependencies || {})) {
      const depKey = depId.toLowerCase();
      if (byId.has(depKey)) visit(depKey, trail.concat(depKey));
    }
    visiting.delete(key);
    visited.add(key);
  };
  for (const key of byId.keys()) visit(key, [key]);
}

function defaultInputs() {
  const inputs = [];
  const template = path.join(REPO_ROOT, 'templates', 'zilux2-plugin-starter');
  if (fs.existsSync(template)) inputs.push(template);
  const pluginsDir = path.join(REPO_ROOT, 'plugins');
  if (fs.existsSync(pluginsDir)) {
    for (const item of fs.readdirSync(pluginsDir, { withFileTypes: true })) {
      if (!item.isDirectory()) continue;
      if (!fs.existsSync(path.join(pluginsDir, item.name, 'plugin.json'))) continue;
      // 官方运行时插件目录：zilux2.*（含 zilux2.lyric.effect.* / zilux2.wallpaper.desktop 等可执行包）。
      if (/^zilux2\./i.test(item.name)) inputs.push(path.join(pluginsDir, item.name));
    }
  }
  // 歌词效果与旧版壁纸插件把成品打进 dist/plugins 的 .zplug，开发目录里只有 manifest；默认一并校验这些成品包。
  // （功能插件 zilux2.airplay / zilux2.remote / zilux2.wallpaper / zilux2.desktop.capsule 的目录下已有生成好的入口，按目录校验。）
  const distPlugins = path.join(REPO_ROOT, 'dist', 'plugins');
  if (fs.existsSync(distPlugins)) {
    for (const item of fs.readdirSync(distPlugins, { withFileTypes: true })) {
      if (item.isFile() && /^zilux2\.(lyric\.effect|wallpaper\.).*\.zplug$/i.test(item.name)) {
        inputs.push(path.join(distPlugins, item.name));
      }
    }
  }
  return inputs;
}

function printHelp() {
  process.stdout.write([
    'Zilux2 插件校验器',
    '',
    '用法：',
    '  node scripts/validate-plugin.mjs [--json] [路径...]',
    '',
    '路径可以是：单个插件目录、plugins 集合目录、plugin.json，或 .zplug / .zip 包。',
    '不带路径时校验 templates/zilux2-plugin-starter、plugins/ 下官方运行时插件与 dist/plugins 中的歌词/壁纸成品包。',
    '',
    '校验内容：manifest 必填字段与长度限制、id/version/entry 安全性、权限与贡献一致性、',
    '入口源码静态权限检查、入口 ESM 语法（node --check）、平台声明（apis/methods/ops/path/auth）、',
    '依赖约束语法与所给包集合内的成环/重复 id。',
  ].join('\n') + '\n');
}

function main() {
  const args = process.argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) { printHelp(); return 0; }
  const json = args.includes('--json');
  const unknownFlags = args.filter((arg) => arg.startsWith('-') && arg !== '--json');
  if (unknownFlags.length > 0) {
    process.stderr.write(`未知选项：${unknownFlags.join(' ')}\n`);
    return 2;
  }
  const inputs = args.filter((arg) => !arg.startsWith('-'));
  const useDefault = inputs.length === 0;
  const targets = useDefault ? defaultInputs() : inputs;
  if (targets.length === 0) {
    process.stderr.write('没有可校验的插件。\n');
    return 2;
  }
  const results = [];
  let hadError = false;
  for (const target of targets) {
    try {
      results.push(...validatePath(target));
    } catch (error) {
      hadError = true;
      results.push({ input: target, ok: false, id: '', name: '', version: '', errors: [String(error.message || error)], warnings: [] });
    }
  }
  validateDependencyGraph(results);
  const ok = !hadError && results.length > 0 && results.every((item) => item.ok && item.errors.length === 0);
  if (json) {
    process.stdout.write(JSON.stringify({ ok, results: results.map(({ manifest, ...rest }) => rest) }, null, 2) + '\n');
  } else {
    for (const result of results) {
      const label = result.id ? `${result.id}${result.version ? `@${result.version}` : ''}` : '(未识别)';
      if (result.ok) {
        const warn = result.warnings.length > 0 ? `  （${result.warnings.length} 条建议）` : '';
        process.stdout.write(`✔ ${label}${warn}\n`);
      } else {
        process.stdout.write(`✘ ${result.input}  [${label}]\n`);
        for (const error of result.errors) process.stdout.write(`    - ${error}\n`);
      }
      for (const warning of result.warnings) process.stdout.write(`    · 建议：${warning}\n`);
    }
    const failedCount = results.filter((item) => !item.ok).length;
    if (ok) process.stdout.write(`\n校验通过：${results.length} 个插件包全部有效。\n`);
    else process.stdout.write(`\n校验失败：${results.length} 个包中有 ${failedCount} 个无效。\n`);
  }
  return ok ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase()) {
  try { process.exitCode = main(); } catch (error) {
    process.stderr.write(`[validate-plugin] ${error && error.stack ? error.stack : error}\n`);
    process.exitCode = 2;
  }
}
