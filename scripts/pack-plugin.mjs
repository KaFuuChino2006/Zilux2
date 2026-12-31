#!/usr/bin/env node
// Zilux2 第三方插件打包脚本（零 npm 依赖）：校验 → 打包为 <id>-<version>.zplug（zip 容器，根目录为插件文件）。
// 用法：node scripts/pack-plugin.mjs <插件目录> [--out <输出目录>] [--json]
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { validateDirectory } from './validate-plugin.mjs';

const EXCLUDED_DIRS = new Set(['.git', 'node_modules', '.idea', '.vscode', '__pycache__']);
const EXCLUDED_FILES = new Set(['.DS_Store', 'Thumbs.db', 'desktop.ini']);

function collectFiles(rootDir) {
  const files = [];
  const walk = (absolute, relative) => {
    for (const item of fs.readdirSync(absolute, { withFileTypes: true })) {
      const rel = relative ? `${relative}/${item.name}` : item.name;
      const abs = path.join(absolute, item.name);
      if (item.isDirectory()) {
        if (!EXCLUDED_DIRS.has(item.name)) walk(abs, rel);
        continue;
      }
      if (item.isSymbolicLink()) continue;
      if (!item.isFile()) continue;
      if (EXCLUDED_FILES.has(item.name)) continue;
      if (/\.(zplug|zip)$/i.test(item.name)) continue;
      files.push(rel);
    }
  };
  walk(rootDir, '');
  files.sort((a, b) => (a === 'plugin.json' ? -1 : b === 'plugin.json' ? 1 : a.localeCompare(b)));
  return files;
}

function main() {
  const args = process.argv.slice(2);
  if (args.includes('--help') || args.includes('-h') || args.length === 0) {
    process.stdout.write('用法：node scripts/pack-plugin.mjs <插件目录> [--out <输出目录>] [--json]\n');
    return args.length === 0 ? 2 : 0;
  }
  const json = args.includes('--json');
  let outDir = process.cwd();
  let pluginDir = null;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '--json') continue;
    if (arg === '--out') { outDir = args[index + 1]; index += 1; if (!outDir) throw new Error('--out 需要一个目录参数'); continue; }
    if (arg.startsWith('-')) throw new Error(`未知选项：${arg}`);
    if (pluginDir) throw new Error('一次只能打包一个插件目录。');
    pluginDir = arg;
  }
  if (!pluginDir) throw new Error('缺少插件目录参数。');
  const rootDir = path.resolve(pluginDir);
  const validation = validateDirectory(rootDir);
  if (!validation.ok) {
    if (json) process.stdout.write(JSON.stringify({ ok: false, stage: 'validate', errors: validation.errors }, null, 2) + '\n');
    else {
      process.stdout.write(`打包前校验失败：${validation.id || pluginDir}\n`);
      for (const error of validation.errors) process.stdout.write(`  - ${error}\n`);
    }
    return 1;
  }
  outDir = path.resolve(outDir || process.cwd());
  fs.mkdirSync(outDir, { recursive: true });
  const fileName = `${validation.id}-${validation.version}.zplug`;
  const finalPath = path.join(outDir, fileName);
  const tempZip = path.join(outDir, `.${validation.id}-${validation.version}-${process.pid}.zip`);
  const files = collectFiles(rootDir);
  let result;
  if (process.platform === 'win32') {
    result = spawnSync('tar', ['-a', '-c', '-f', tempZip, '-C', rootDir, ...files], { encoding: 'utf8', windowsHide: true });
  } else {
    result = spawnSync('zip', ['-r', '-q', tempZip, ...files], { cwd: rootDir, encoding: 'utf8' });
  }
  if (result.error) throw new Error(`无法调用系统压缩工具：${result.error.message}`);
  if (result.status !== 0) {
    try { fs.rmSync(tempZip, { force: true }); } catch { /* ignore */ }
    throw new Error(`压缩失败：${(result.stderr || '').trim() || `退出码 ${result.status}`}`);
  }
  try { fs.rmSync(finalPath, { force: true }); } catch { /* ignore */ }
  fs.renameSync(tempZip, finalPath);
  const size = fs.statSync(finalPath).size;
  if (json) process.stdout.write(JSON.stringify({ ok: true, id: validation.id, version: validation.version, file: finalPath, files, bytes: size }, null, 2) + '\n');
  else process.stdout.write(`已打包：${finalPath}\n包含 ${files.length} 个文件，${size} 字节。\n安装方式：Zilux2 → 插件管理 → 安装本地插件。\n`);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase()) {
  try { process.exitCode = main(); } catch (error) {
    process.stderr.write(`[pack-plugin] ${error && error.message ? error.message : error}\n`);
    process.exitCode = 1;
  }
}
