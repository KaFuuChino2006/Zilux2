import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const webRoot = dirname(fileURLToPath(import.meta.url));

// 独立桌面壁纸插件场景：只带场景渲染需要的模块，不把主应用入口和播放器打进插件包。
export default defineConfig({
  base: './',
  publicDir: false,
  build: {
    outDir: 'dist-plugin',
    emptyOutDir: true,
    target: 'es2022',
    assetsInlineLimit: 0,
    sourcemap: false,
    rollupOptions: {
      input: resolve(webRoot, 'desktop-wallpaper.html'),
    },
  },
});
