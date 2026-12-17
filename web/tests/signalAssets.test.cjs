// 失真频道运行时资源回归：stage.bin 与 6 张贴图必须随仓库存在。
// 这些文件被 .gitignore 忽略过，导致 v1.3.17 的 GitHub 发布包缺少资源、失真频道无法加载。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const dir = path.join(__dirname, '..', 'public', 'signal-v5');
const required = {
  'stage.bin': 10 * 1024 * 1024,
  'AvatarPlatform-D.png': 100 * 1024,
  'AvatarPlatform-M.png': 100 * 1024,
  'AvatarPlatform-N.png': 100 * 1024,
  'TV-D.png': 100 * 1024,
  'TV-M.png': 100 * 1024,
  'TV-N.png': 100 * 1024,
};

test('signal-v5 runtime assets are present for packaging', () => {
  for (const [name, minBytes] of Object.entries(required)) {
    const file = path.join(dir, name);
    assert.ok(fs.existsSync(file), `missing web/public/signal-v5/${name}`);
    assert.ok(fs.statSync(file).size >= minBytes, `web/public/signal-v5/${name} is too small`);
  }
});
