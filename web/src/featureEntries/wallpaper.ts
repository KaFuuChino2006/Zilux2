/**
 * Zilux2 官方功能插件 · 动态壁纸（feature.wallpaper + wallpaper.desktop）。
 *
 * 插件拥有软件内壁纸整套功能：页面底图壁纸层（#wallpaper-root）、导航栏「动态壁纸」整页
 * （壁纸素材库 / 画布设置）、「设置 → 动态壁纸」页，以及外观深浅切换的壁纸预设联动。
 * 真实桌面层由同一插件的 desktop-wallpaper.html 场景页渲染（宿主在插件包目录里加载），
 * 宿主只在提供 feature.wallpaper 贡献点且启用的插件存在时才启动壁纸宿主并接受壁纸消息。
 */
import { startWallpaperLayer, stopWallpaperLayer } from '../ui/wallpaperLayer';
import { refreshPageWallpaperSwitches } from '../wallpaper/client';
import { startAppearanceLink } from '../ui/wallpaperAutoPreset';
import { WallpaperView } from '../ui/wallpaperView';
import { WallpaperSettingsPanel } from '../ui/wallpaperSettings';
import type { PluginContext } from '../core/pluginActivation';

export function activate(ctx: PluginContext): void {
  // 1) 软件内壁纸层与页面开关：订阅宿主推送、按页面开关决定显隐；插件停用即移除整层。
  startWallpaperLayer();
  refreshPageWallpaperSwitches();
  const stopAppearance = startAppearanceLink();
  ctx.onCleanup(() => {
    try { stopAppearance(); } catch { /* ignore */ }
    stopWallpaperLayer();
  });

  // 2) 导航栏「动态壁纸」：整页接管舞台；页面可见性名由壳下发（slot:<pluginId>:<id>）。
  ctx.ui.rail({
    id: 'wallpapers',
    label: '动态壁纸',
    icon: 'picture',
    kind: 'page',
    order: 50,
    render(host) {
      const view = new WallpaperView(
        () => ctx.actions.openSettings('plugin:zilux2.wallpaper::wallpaper'),
        host.pageName,
      );
      return {
        element: view.root,
        mount: () => view.mount(),
        reveal: () => view.reveal(),
        leave: () => view.leave(),
        refresh: () => view.refresh(),
        dispose: () => view.dispose(),
      };
    },
  });

  // 3) 设置页：壁纸库 / 画布 / 性能 / 桌面接管与暂停策略（9 组设置平铺）。
  ctx.settings.page({
    key: 'wallpaper',
    title: '动态壁纸',
    section: '动态壁纸',
    icon: 'picture',
    quick: false,
    hint: '壁纸素材库、当前壁纸的画布 / 性能设置、桌面接管与暂停策略。壁纸层会盖住页面底图。',
    fields: [
      {
        kind: 'custom',
        key: 'panel',
        render() {
          const panel = new WallpaperSettingsPanel(() => {}, true);
          void panel.mount();
          return { element: panel.root, dispose: () => panel.dispose() };
        },
      },
    ],
  });
}
