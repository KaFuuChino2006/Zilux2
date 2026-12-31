// 动态桌面壁纸插件的独立场景入口。只负责把宿主推来的桌面画布图层铺满页面，
// 不启动主应用、音乐播放器或任何软件内壁纸层。
import './styles/wallpaper.css';
import { postMessage } from './core/bridge';
import { startWallpaperLayer } from './ui/wallpaperLayer';

document.documentElement.classList.add('is-wallpaper-scene', 'is-wallpaper-layer');
startWallpaperLayer();

// DesktopWebSurface 收到 wallpaperReady 后才把离屏窗口搬进桌面层。
requestAnimationFrame(() => {
  requestAnimationFrame(() => {
    postMessage({ v: 1, type: 'wallpaperReady' });
  });
});
