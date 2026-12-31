/**
 * Zilux2 官方功能插件 · 投送（AirPlay / RAOP）。
 *
 * 插件自己渲染投送面板、注册导航栏「投送」浮层入口与快捷设置「投送」页签（不再单独占用设置页：
 * 导航栏的「投送」入口就是完整入口）；页面取流 / 静音联动（audioTap）与接收端延迟同步也随插件启停。宿主侧门禁由
 * `feature.airplay` 贡献点决定：插件停用或卸载后宿主拒绝投送消息并断开已有流。
 */
import { airplay } from '../airplay';
import { createAirplayPanel, type AirplayPanelHandle } from '../ui/airplayPanel';
import { setTapCastSilence, startAudioTap, stopAudioTap } from '../core/audioTap';
import type { PluginContext } from '../core/pluginActivation';
import type { PluginRailHost } from '../core/pluginSlots';

const AIRPLAY_HINT = '投送：扫描并连接同一网络里的播放设备；连接后主输出会切到投送端。';

export function activate(ctx: PluginContext): void {
  // 投送进行中才采集音频；整台电脑投送时页面声音留在系统混音里（宿主负责静音扬声器端点），
  // 只投送本软件 / 单个 App 时才把本地输出压掉。
  ctx.onCleanup(airplay.subscribe((snapshot) => {
    setTapCastSilence(snapshot.captureMode === 'app' || snapshot.captureMode === 'mirror');
    if (snapshot.state === 'connecting' || snapshot.state === 'streaming') {
      void startAudioTap();
    } else {
      stopAudioTap();
    }
  }));
  // 页面记住的接收端延迟（可自定义，见投送面板）启动时同步给宿主，宿主默认 300ms。
  airplay.syncLatency();

  let railHost: PluginRailHost | null = null;
  let railPanel: AirplayPanelHandle | null = null;
  let streaming: boolean | null = null;
  const paintStreaming = (on: boolean): void => {
    if (streaming === on) return;
    streaming = on;
    railHost?.setStreaming(on);
  };
  // 导航按钮上的「投送中」状态：不管面板开没开，都要跟着宿主推送走。
  ctx.onCleanup(airplay.subscribe((snapshot) => paintStreaming(snapshot.actives.length > 0)));

  ctx.ui.rail({
    id: 'airplay',
    label: '投送',
    icon: 'airplay',
    kind: 'popover',
    order: 60,
    popoverClass: 'airplay-pop',
    render(host) {
      railHost = host;
      streaming = null;
      const panel = createAirplayPanel({ variant: 'popover', onRequestClose: () => host.close() });
      railPanel = panel;
      paintStreaming(airplay.getSnapshot().actives.length > 0);
      return {
        element: panel.element,
        activate: () => panel.activate(),
        deactivate: () => panel.deactivate(),
        dispose: () => {
          try { panel.destroy(); } catch { /* 已销毁 */ }
          if (railPanel === panel) railPanel = null;
        },
      };
    },
  });

  ctx.ui.quickTab({
    key: 'airplay',
    label: '投送',
    order: 85,
    hint: AIRPLAY_HINT,
    render() {
      const panel = createAirplayPanel({ variant: 'settings' });
      panel.element.classList.add('is-quick');
      return {
        element: panel.element,
        activate: () => panel.activate(),
        deactivate: () => panel.deactivate(),
        dispose: () => {
          try { panel.destroy(); } catch { /* 已销毁 */ }
        },
      };
    },
  });

  ctx.onCleanup(() => {
    try { railPanel?.destroy(); } catch { /* 已销毁 */ }
    railPanel = null;
    railHost = null;
    stopAudioTap();
    setTapCastSilence(false);
  });
}
