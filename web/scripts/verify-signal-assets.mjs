// 失真频道（signal-v5）的模型与贴图是运行时 fetch 的静态资源，不经过 Vite 的模块图。
// 它们必须随仓库一起提交：只靠本地忽略目录里的文件，CI 全新检出后构建会静默漏掉它们，
// 发出去的安装包/便携包里失真频道会加载失败。这里在构建前显式校验，缺文件直接失败。
import { existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const publicDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'public', 'signal-v5');
const required = {
  'stage.bin': 10 * 1024 * 1024,
  'AvatarPlatform-D.png': 100 * 1024,
  'AvatarPlatform-M.png': 100 * 1024,
  'AvatarPlatform-N.png': 100 * 1024,
  'TV-D.png': 100 * 1024,
  'TV-M.png': 100 * 1024,
  'TV-N.png': 100 * 1024,
};

const problems = [];
for (const [name, minBytes] of Object.entries(required)) {
  const file = path.join(publicDir, name);
  if (!existsSync(file)) {
    problems.push(`${name}: 缺失`);
    continue;
  }
  const size = statSync(file).size;
  if (size < minBytes) problems.push(`${name}: 仅 ${size} 字节，应至少 ${minBytes} 字节`);
}

if (problems.length) {
  throw new Error(
    `失真频道静态资源不完整（${publicDir}）：\n  - ${problems.join('\n  - ')}\n` +
      '请确认 web/public/signal-v5/ 下的 stage.bin 与 6 张贴图已纳入版本控制，而不是只存在于本地。',
  );
}

const distDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist', 'signal-v5');
if (process.argv.includes('--check-dist')) {
  const missing = Object.keys(required).filter((name) => !existsSync(path.join(distDir, name)));
  if (missing.length) throw new Error(`构建产物缺少失真频道资源：${missing.join(', ')}`);
}
