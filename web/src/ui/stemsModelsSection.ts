/**
 * 设置 → 模型：两个分离模型（六轨 / 人声分离）的下载与校验，以及推理后端切换。
 *
 * 数据全部来自宿主 /api/stems/models（GET 快照，POST 动作），见 docs/zilux2-stems-contract.md。
 * 这里只做展示与触发：真正的下载、SHA256 校验在宿主里跑，页面按 1 s 轮询读进度。
 */

import '../styles/stems-models.css';
import {
  fetchStemModels,
  setStemBackend,
  stemModelsAction,
  type StemBackendInfo,
  type StemModelEntry,
  type StemModelsPayload,
} from '../core/stemsClient';
import { h, toast, type Disposers } from './dom';

const BACKENDS: Array<{ key: 'auto' | 'cpu' | 'cuda'; label: string; hint: string }> = [
  { key: 'auto', label: '自动', hint: '有可用的 CUDA 环境就走 GPU，否则自动回落 CPU。' },
  { key: 'cpu', label: 'CPU', hint: '始终使用 CPU 推理。' },
  { key: 'cuda', label: 'GPU', hint: '优先使用 NVIDIA CUDA，缺少组件时自动下载。' },
];

function providerLabel(backend: StemBackendInfo): string {
  if (backend.reason === 'restart-required') return 'GPU 待重启';
  if (backend.provider === 'cuda') return 'CUDA · GPU';
  if (backend.preference !== 'cpu' && backend.gpu.installed && backend.reason === 'not-configured') return 'GPU 待首次分离';
  return 'CPU';
}

function bytesLabel(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '0 B';
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  if (value < 1024 * 1024 * 1024) return `${(value / 1024 / 1024).toFixed(1)} MB`;
  return `${(value / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

function stateLabel(entry: StemModelEntry): string {
  switch (entry.state) {
    case 'downloading':
      return entry.totalBytes > 0
        ? `下载中 ${Math.min(100, Math.round((entry.progressBytes / entry.totalBytes) * 100))}%`
        : '下载中';
    case 'verifying':
      return '校验中';
    case 'ready':
      return '已就绪';
    case 'failed':
      return '失败';
    default:
      return entry.exists ? '已存在' : '未下载';
  }
}

export function buildStemsModelsSection(scope: Disposers | null): HTMLElement {
  const root = h('div', { class: 'stems-models', 'data-qa': 'stems-models' });
  const summary = h('div', { class: 'stems-models-summary', text: '正在读取模型状态…' });
  const backendBox = h('div', { class: 'stems-models-backend' });
  const list = h('div', { class: 'stems-models-list' });
  root.append(
    h('p', {
      class: 'stems-models-lead',
      text: '两个分离模型：六轨用于 V3 六轨播放，人声分离用于把人声与伴奏分开。模型随安装包自带，这里可以单独重新下载或校验。',
    }),
    summary,
    backendBox,
    h('div', { class: 'stems-models-title', text: '模型文件' }),
    list,
  );

  let revision = 0;
  let refreshing = false;
  let disposed = false;
  let pollTimer = 0;
  let busy = false;

  const renderBackend = (backend: StemBackendInfo): void => {
    backendBox.replaceChildren();
    const provider = backend.provider === 'cuda' ? 'cuda' : 'cpu';
    const head = h('div', { class: 'stems-backend-head' });
    head.append(
      h('div', { class: 'stems-backend-title', text: '推理后端' }),
      h('div', {
        class: `stems-backend-badge is-${provider}`,
        text: providerLabel(backend),
      }),
    );

    const grid = h('div', { class: 'stems-backend-grid', role: 'group', 'aria-label': '推理后端' });
    for (const option of BACKENDS) {
      const active = (backend.preference || 'auto') === option.key;
      const button = h('button', {
        class: `stems-backend-btn${active ? ' is-on' : ''}`,
        type: 'button',
        title: option.hint,
        'aria-pressed': active ? 'true' : 'false',
      });
      button.append(
        h('span', { class: 'stems-backend-btn-label', text: option.label }),
        h('span', { class: 'stems-backend-btn-hint', text: option.hint }),
      );
      button.addEventListener('click', () => {
        void applyBackend(option.key);
      });
      grid.append(button);
    }

    backendBox.append(head, grid);
    backendBox.append(
      h('div', {
        class: 'stems-models-note',
        text: `${backend.note} 切换在下次分离时生效。`,
      }),
    );

    // GPU 组件：切到 GPU 会自动下载；这里显示进度、失败原因和手动入口。
    const gpu = backend.gpu;
    const gpuBox = h('div', { class: 'stems-gpu' });
    const gpuHead = h('div', { class: 'stems-gpu-head' });
    const gpuStateText =
      gpu.state === 'installing' ? '正在解压安装…' : gpu.state === 'downloading'
        ? gpu.totalBytes > 0
          ? `下载中 ${Math.min(100, Math.round((gpu.progressBytes / gpu.totalBytes) * 100))}%（${bytesLabel(gpu.progressBytes)} / ${bytesLabel(gpu.totalBytes)}）`
          : '下载中…'
        : gpu.installed
          ? '已安装'
          : gpu.state === 'failed'
            ? '未安装 · 上次下载失败'
            : '未安装';
    gpuHead.append(
      h('div', { class: 'stems-gpu-title', text: 'GPU 组件' }),
      h('div', { class: `stems-gpu-state is-${gpu.installed ? 'ready' : gpu.state}`, text: gpuStateText }),
    );
    gpuBox.append(gpuHead);
    if (gpu.state === 'downloading' && gpu.totalBytes > 0) {
      const bar = h('div', { class: 'stems-models-bar' });
      const fill = h('div', { class: 'stems-models-bar-fill' });
      fill.style.width = `${Math.min(100, Math.round((gpu.progressBytes / gpu.totalBytes) * 100))}%`;
      bar.append(fill);
      gpuBox.append(bar);
    }
    if (gpu.message) {
      gpuBox.append(h('div', { class: 'stems-gpu-msg', text: gpu.message }));
    }
    const gpuActions = h('div', { class: 'stems-models-actions' });
    if (gpu.state === 'downloading') {
      const cancel = h('button', { class: 'btn stems-models-btn', type: 'button', text: '取消下载' });
      cancel.addEventListener('click', () => {
        void runAction({ action: 'gpu-cancel' }, '已取消 GPU 组件下载');
      });
      gpuActions.append(cancel);
    } else if (!gpu.installed && gpu.state !== 'installing') {
      const install = h('button', {
        class: 'btn stems-models-btn is-primary',
        type: 'button',
        text: '下载 GPU 组件',
      });
      install.addEventListener('click', () => {
        void runAction({ action: 'gpu-install' }, '已开始下载 GPU 组件');
      });
      gpuActions.append(install);
    }
    if (gpuActions.childElementCount > 0) {
      gpuBox.append(gpuActions);
    }
    backendBox.append(gpuBox);

    if (backend.adapters.length > 0) {
      backendBox.append(
        h('div', { class: 'stems-models-adapters', text: `显卡：${backend.adapters.join(' / ')}` }),
      );
    }

  };

  const renderModels = (models: StemModelEntry[]): void => {
    list.replaceChildren();
    if (models.length === 0) {
      list.append(h('div', { class: 'stems-models-note', text: '宿主没有返回模型列表。' }));
      return;
    }
    for (const entry of models) {
      const card = h('div', { class: 'stems-models-card' });
      const head = h('div', { class: 'stems-models-card-head' });
      head.append(
        h('div', { class: 'stems-models-card-name', text: entry.name || entry.id }),
        h('div', {
          class: `stems-models-state is-${entry.state}`,
          text: stateLabel(entry),
        }),
      );
      const size = entry.exists
        ? `${bytesLabel(entry.bytes)}${entry.expectedBytes > 0 ? ` / ${bytesLabel(entry.expectedBytes)}` : ''}`
        : `未下载（约 ${bytesLabel(entry.expectedBytes)}）`;
      const meta = h('div', { class: 'stems-models-card-meta' });
      meta.append(
        h('div', { text: entry.purpose }),
        h('div', { class: 'stems-models-file', text: entry.fileName }),
        h('div', { class: 'stems-models-size', text: size }),
        h('div', { class: 'stems-models-path', text: entry.path }),
      );
      if (entry.sha256) {
        meta.append(h('div', { class: 'stems-models-sha', text: `SHA256 ${entry.sha256.slice(0, 16)}…` }));
      }
      if (entry.message) {
        meta.append(h('div', { class: 'stems-models-msg', text: entry.message }));
      }

      const actions = h('div', { class: 'stems-models-actions' });
      const downloading = entry.state === 'downloading' || entry.state === 'verifying';
      if (downloading) {
        const cancel = h('button', { class: 'btn stems-models-btn', type: 'button', text: '取消' });
        cancel.addEventListener('click', () => {
          void runAction({ model: entry.id, action: 'cancel' }, '已取消');
        });
        actions.append(cancel);
        if (entry.totalBytes > 0) {
          const bar = h('div', { class: 'stems-models-bar' });
          const fill = h('div', { class: 'stems-models-bar-fill' });
          fill.style.width = `${Math.min(100, Math.round((entry.progressBytes / entry.totalBytes) * 100))}%`;
          bar.append(fill);
          actions.append(bar);
        }
      } else {
        const download = h('button', {
          class: 'btn stems-models-btn',
          type: 'button',
          text: entry.exists ? '重新下载' : '下载',
        });
        download.addEventListener('click', () => {
          void runAction({ model: entry.id, action: 'download' }, '已开始下载');
        });
        const verify = h('button', {
          class: 'btn stems-models-btn',
          type: 'button',
          text: '校验',
        });
        verify.disabled = !entry.exists;
        verify.addEventListener('click', () => {
          void runAction({ model: entry.id, action: 'verify' }, '已开始校验');
        });
        actions.append(download, verify);
      }

      card.append(head, meta, actions);
      list.append(card);
    }
  };

  const render = (next: StemModelsPayload): void => {
    if (disposed) return;
    const ready = next.models.filter((model) => model.state === 'ready' || (model.exists && model.state === 'idle'));
    summary.textContent = `${ready.length} / ${next.models.length} 个模型已就绪 · ${providerLabel(next.backend)}`;
    renderBackend(next.backend);
    renderModels(next.models);
    const pending =
      next.models.some((model) => model.state === 'downloading' || model.state === 'verifying') ||
      ['downloading', 'installing'].includes(next.backend.gpu.state) ||
      (next.backend.preference !== 'cpu' && next.backend.gpu.installed && next.backend.reason === 'not-configured');
    if (pending && !pollTimer) {
      pollTimer = window.setInterval(() => {
        if (root.isConnected && root.getClientRects().length) void refresh();
      }, 1000);
    } else if (!pending && pollTimer) {
      window.clearInterval(pollTimer);
      pollTimer = 0;
    }
  };

  scope?.add(() => {
    disposed = true;
    window.clearInterval(pollTimer);
  });

  const refresh = async (): Promise<void> => {
    if (refreshing || busy || disposed) return;
    refreshing = true;
    const version = revision;
    try {
      const next = await fetchStemModels();
      if (version === revision) render(next);
    } catch (error) {
      if (version === revision) summary.textContent = `读取模型状态失败：${error instanceof Error ? error.message : String(error)}`;
    } finally {
      refreshing = false;
    }
  };

  const runAction = async (params: Record<string, string>, okText: string): Promise<void> => {
    if (busy) return;
    busy = true;
    revision++;
    try {
      render(await stemModelsAction(params));
      toast(okText);
    } catch (error) {
      toast(`操作失败：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      busy = false;
    }
  };

  const applyBackend = async (value: 'auto' | 'cpu' | 'cuda'): Promise<void> => {
    if (busy) return;
    busy = true;
    revision++;
    try {
      render(await setStemBackend(value));
      toast(`推理后端已切换为 ${value === 'cpu' ? 'CPU' : value === 'cuda' ? 'GPU' : '自动'}`);
    } catch (error) {
      toast(`切换失败：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      busy = false;
    }
  };

  void refresh();
  root.hidden = false;
  return root;
}
