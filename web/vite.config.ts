import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { readdirSync } from 'node:fs';

const webRoot = dirname(fileURLToPath(import.meta.url));
const effectEntries = Object.fromEntries(
  readdirSync(resolve(webRoot, 'src/pluginEntries'))
    .filter(name => name.endsWith('.ts'))
    .map(name => [`lyric-${name.slice(0, -3)}`, resolve(webRoot, 'src/pluginEntries', name)]),
);
// 功能插件入口（ctx.ui.rail / ctx.ui.quickTab / ctx.host）：与歌词效果同一条构建管线，
// 产物由 package-feature-plugins.ps1 装进对应插件包。
const featureEntries = Object.fromEntries(
  readdirSync(resolve(webRoot, 'src/featureEntries'))
    .filter(name => name.endsWith('.ts'))
    .map(name => [`feature-${name.slice(0, -3)}`, resolve(webRoot, 'src/featureEntries', name)]),
);

// base: './' 使产物可被 https://zilux2.local/index.html 这类虚拟主机以相对路径加载。
export default defineConfig({
  base: './',
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    // 探针脚本是原子写入的，临时目录被 watcher 抢到会 EBUSY 把 dev server 打挂，这里直接忽略。
    watch: { ignored: ['**/*.tmpdir/**', '**/.*.tmpdir/**', '**/shots/**'] },
  },
  build: {
    outDir: 'dist',
    target: 'es2022',
    assetsInlineLimit: 0,
    sourcemap: false,
    manifest: true,
    chunkSizeWarningLimit: 4096,
    rollupOptions: {
      // 功能插件入口（featureEntries/*.ts）必须保留 activate(ctx) 导出：统一运行时按 Blob 模块加载 entry.js，
      // 没有导出的入口（歌词效果）保持副作用注册，不受影响。
      preserveEntrySignatures: 'exports-only',
      input: {
        main: resolve(webRoot, 'index.html'),
        desktopWallpaper: resolve(webRoot, 'desktop-wallpaper.html'),
        ...effectEntries,
        ...featureEntries,
      },
      output: {
        // 字体状态、storage 同步和订阅者必须全应用共享同一个模块实例。
        // 主界面与动态歌词插件入口若各自打包一份 lyricFont，快捷设置触发的
        // notify 就传不到插件舞台的 onLyricFont 监听器，画布缓存不会失效。
        manualChunks(id) {
          if (id.replace(/\\/g, '/').endsWith('/src/ui/lyricFont.ts')) return 'lyricFont';
        },
      },
    },
  },
});
