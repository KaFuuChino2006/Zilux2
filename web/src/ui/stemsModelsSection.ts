/**
 * 设置 → 模型：两个分离模型（六轨 / 人声分离）的下载与校验、推理后端切换，
 * 以及随包自带的逐词对齐模型（自动逐词歌词）的状态查看与校验。
 *
 * 分离模型数据来自宿主 /api/stems/models（GET 快照，POST 动作），见 docs/zilux2-stems-contract.md；
 * 逐词对齐模型来自 /api/lyric-align/status|verify|reveal。
 * 这里只做展示与触发：真正的下载、SHA256 校验在宿主里跑，页面按 1 s 轮询读进度。
 */

import '../styles/stems-models.css';
import {
  fetchStemModels,
  setStemBackend,
  stemModelsAction,
  type StemBackendInfo,
  type StemModelEntry,
  type StemModelSettingsInfo,
  type StemModelsPayload,
} from '../core/stemsClient';
import {
  fetchLyricAlignModelStatus,
  revealLyricAlignModel,
  verifyLyricAlignModel,
  type LyricAlignModelStatus,
} from '../online/lyricAlign';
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
  const directoryBox = h('div', { class: 'stems-models-dir', 'data-qa': 'stems-models-dir' });
  const backendBox = h('div', { class: 'stems-models-backend' });
  const list = h('div', { class: 'stems-models-list' });
  root.append(
    h('p', {
      class: 'stems-models-lead',
      text: '两个分离模型：六轨用于 V3 六轨播放，人声分离用于把人声与伴奏分开。模型随安装包自带，这里可以单独重新下载或校验。「模型文件」最下方是「自动逐词歌词」用的逐词对齐模型，同样随安装包提供，可查看与校验。',
    }),
    summary,
    directoryBox,
    backendBox,
    h('div', { class: 'stems-models-title', text: '模型文件' }),
    list,
  );

  let revision = 0;
  let refreshing = false;
  let disposed = false;
  let pollTimer = 0;
  let busy = false;
  let currentSettings: StemModelSettingsInfo | null = null;
  let lyricStatus: LyricAlignModelStatus | null = null;
  let lyricError = '';
  let lastPayload: StemModelsPayload | null = null;
  /** 镜像输入框草稿：轮询刷新时不打断正在编辑的内容。 */
  const drafts = new Map<string, string>();

  const renderDirectory = (settings: StemModelSettingsInfo | undefined): void => {
    directoryBox.replaceChildren();
    if (!settings) return;
    const head = h('div', { class: 'stems-models-dir-head' });
    head.append(
      h('div', { class: 'stems-models-dir-title', text: '模型存放目录' }),
      h('div', {
        class: `stems-models-dir-state${settings.custom ? ' is-custom' : ''}`,
        text: settings.custom ? '自定义目录' : '默认目录',
      }),
    );
    const path = h('div', { class: 'stems-models-dir-path', text: settings.directory });
    path.title = settings.directory;
    const actions = h('div', { class: 'stems-models-actions' });
    const choose = h('button', {
      class: 'btn stems-models-btn is-primary',
      type: 'button',
      text: '选择文件夹…',
    });
    choose.addEventListener('click', () => {
      void chooseDirectory();
    });
    const reset = h('button', {
      class: 'btn stems-models-btn',
      type: 'button',
      text: '恢复默认',
    });
    reset.disabled = !settings.custom;
    reset.addEventListener('click', () => {
      void runAction({ action: 'reset-directory' }, '已恢复默认模型目录');
    });
    actions.append(choose, reset);
    directoryBox.append(
      head,
      path,
      h('div', {
        class: 'stems-models-dir-hint',
        text: '下载的模型会保存到所选目录；选择自定义目录后，该目录里已有的模型优先使用，否则使用安装包自带模型。下载或校验进行中时不能更改目录。',
      }),
      actions,
    );
  };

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

  /** 逐词对齐模型卡（随包自带、无下载镜像）：状态、版本、文件与大小、目录、SHA256、校验 / 打开文件夹。 */
  const buildLyricCard = (): HTMLElement => {
    const info = lyricStatus;
    const ready = info?.ready === true;
    const card = h('div', { class: 'stems-models-card', 'data-qa': 'lyric-align-model' });
    const head = h('div', { class: 'stems-models-card-head' });
    head.append(
      h('div', { class: 'stems-models-card-name', text: '逐词对齐模型（自动逐词歌词）' }),
      h('div', {
        class: `stems-models-state is-${ready ? 'ready' : info ? 'failed' : 'idle'}`,
        text: ready ? '已就绪' : info ? '未安装' : '状态不可用',
      }),
    );
    const meta = h('div', { class: 'stems-models-card-meta' });
    meta.append(
      h('div', {
        text: '为「自动逐词歌词」在本机按歌声把歌词对齐成逐词时间，支持中文、英文、日文、韩文；自研模型（MIT），不联网、不上传音频。',
      }),
    );
    if (info) {
      const modelFile = info.modelFile || 'model.onnx';
      const pronFile = info.pronunciationFile || 'pron.json.gz';
      meta.append(
        h('div', { class: 'stems-models-file', text: `${modelFile} · ${pronFile}` }),
        h('div', { text: `版本 ${info.model} · 对齐器 ${info.alignerVersion}` }),
      );
      if (ready) {
        meta.append(
          h('div', {
            class: 'stems-models-size',
            text: `${modelFile} ${bytesLabel(info.modelBytes)} · ${pronFile} ${bytesLabel(info.pronunciationBytes ?? 0)}`,
          }),
        );
      }
      if (info.directory) {
        meta.append(h('div', { class: 'stems-models-path', text: info.directory }));
      }
      if (info.sha256) {
        const shaEl = h('div', { class: 'stems-models-sha', text: `SHA256 ${info.sha256.slice(0, 16)}…` });
        shaEl.title = info.sha256;
        meta.append(shaEl);
      }
      if (!ready) {
        meta.append(h('div', { class: 'stems-models-msg', text: info.error || '模型文件不完整' }));
      }
    } else if (lyricError) {
      meta.append(h('div', { class: 'stems-models-msg', text: lyricError }));
    }
    meta.append(
      h('div', {
        class: 'stems-models-hint',
        text: '随安装包提供，不使用上方的「模型存放目录」。可用环境变量 ZILUX2_LYRIC_ALIGN_DIR 或 %LOCALAPPDATA%\\Zilux2\\lyric-align-model 里的文件覆盖程序目录自带的模型。',
      }),
    );

    const actions = h('div', { class: 'stems-models-actions' });
    const verify = h('button', { class: 'btn stems-models-btn', type: 'button', text: '校验' });
    verify.disabled = !info;
    verify.title = '重新读取磁盘上的模型文件并校验 SHA256（会丢弃已加载的会话）';
    verify.addEventListener('click', () => {
      void verifyLyric();
    });
    const reveal = h('button', { class: 'btn stems-models-btn', type: 'button', text: '打开文件夹' });
    reveal.disabled = !ready || !info?.directory;
    reveal.addEventListener('click', () => {
      void revealLyric();
    });
    actions.append(verify, reveal);
    card.append(head, meta, actions);
    return card;
  };

  const renderModels = (models: StemModelEntry[]): void => {
    const activeEl = document.activeElement;
    let activeId = '';
    let activeStart = 0;
    let activeEnd = 0;
    if (
      activeEl instanceof HTMLTextAreaElement &&
      activeEl.classList.contains('stems-models-mirror-input') &&
      list.contains(activeEl)
    ) {
      activeId = activeEl.dataset.model ?? '';
      activeStart = activeEl.selectionStart;
      activeEnd = activeEl.selectionEnd;
    }

    list.replaceChildren();
    if (models.length === 0) {
      list.append(h('div', { class: 'stems-models-note', text: '宿主没有返回模型列表。' }));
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

      const mirrorBox = h('div', { class: 'stems-models-mirror' });
      const mirrorLabel = h('div', {
        class: 'stems-models-mirror-label',
        text: '自定义下载镜像',
      });
      const textarea = h('textarea', {
        class: 'stems-models-mirror-input',
        rows: '2',
        placeholder: '留空使用默认下载源；每行一个地址，可填目录前缀或完整 .onnx 链接',
        spellcheck: 'false',
      });
      textarea.dataset.model = entry.id;
      textarea.value = drafts.has(entry.id)
        ? drafts.get(entry.id)!
        : (entry.mirrors ?? []).join('\n');
      textarea.addEventListener('input', () => {
        drafts.set(entry.id, textarea.value);
      });
      const mirrorActions = h('div', { class: 'stems-models-actions' });
      const saveMirror = h('button', {
        class: 'btn stems-models-btn is-primary',
        type: 'button',
        text: '保存镜像',
      });
      saveMirror.addEventListener('click', () => {
        void runAction(
          { model: entry.id, action: 'set-mirrors', value: textarea.value },
          '已保存镜像地址',
          { beforeRender: () => drafts.delete(entry.id) },
        );
      });
      const resetMirror = h('button', {
        class: 'btn stems-models-btn',
        type: 'button',
        text: '恢复默认',
      });
      resetMirror.disabled = (entry.mirrors?.length ?? 0) === 0;
      resetMirror.addEventListener('click', () => {
        void runAction(
          { model: entry.id, action: 'set-mirrors', value: '' },
          '已恢复默认下载源',
          { beforeRender: () => drafts.delete(entry.id) },
        );
      });
      mirrorActions.append(saveMirror, resetMirror);
      mirrorBox.append(
        mirrorLabel,
        textarea,
        h('div', {
          class: 'stems-models-mirror-hint',
          text: '自定义镜像优先于默认源，按顺序尝试，失败自动换下一个；最多 8 个。',
        }),
        mirrorActions,
      );
      if ((entry.defaultMirrors?.length ?? 0) > 0) {
        mirrorBox.append(
          h('div', {
            class: 'stems-models-mirror-default',
            text: `默认源：${entry.defaultMirrors.join('  ·  ')}`,
          }),
        );
      }

      card.append(head, meta, actions, mirrorBox);
      list.append(card);
    }
    list.append(buildLyricCard());

    if (activeId) {
      const textareas = list.querySelectorAll<HTMLTextAreaElement>('.stems-models-mirror-input');
      for (const el of textareas) {
        if (el.dataset.model !== activeId) continue;
        el.focus({ preventScroll: true });
        try {
          el.setSelectionRange(activeStart, activeEnd);
        } catch {
          // 忽略恢复选区失败
        }
        break;
      }
    }
  };

  const render = (next: StemModelsPayload): void => {
    if (disposed) return;
    lastPayload = next;
    const ready = next.models.filter((model) => model.state === 'ready' || (model.exists && model.state === 'idle'));
    const lyricReady = lyricStatus?.ready === true ? 1 : 0;
    summary.textContent = `${ready.length + lyricReady} / ${next.models.length + 1} 个模型已就绪 · ${providerLabel(next.backend)}`;
    currentSettings = next.settings ?? null;
    renderDirectory(next.settings);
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
      const [next, lyric] = await Promise.all([
        fetchStemModels(),
        fetchLyricAlignModelStatus().then(
          (status) => ({ status: status as LyricAlignModelStatus | null, error: '' }),
          (error: unknown) => ({ status: null as LyricAlignModelStatus | null, error: error instanceof Error ? error.message : String(error) }),
        ),
      ]);
      if (version !== revision) return;
      lyricStatus = lyric.status;
      lyricError = lyric.error;
      render(next);
    } catch (error) {
      if (version === revision) summary.textContent = `读取模型状态失败：${error instanceof Error ? error.message : String(error)}`;
    } finally {
      refreshing = false;
    }
  };

  /** 逐词对齐模型「校验」：宿主重新读盘并重算 SHA256，返回最新状态。 */
  const verifyLyric = async (): Promise<void> => {
    if (busy) return;
    busy = true;
    revision++;
    try {
      const status = await verifyLyricAlignModel();
      lyricStatus = status;
      lyricError = '';
      if (lastPayload) render(lastPayload);
      if (status.ready) {
        const sha = status.sha256 ? ` · SHA256 ${status.sha256.slice(0, 16)}…` : '';
        toast(`逐词对齐模型校验通过（${status.model}${sha}）`);
      } else {
        toast(`未找到逐词对齐模型：${status.error || '模型文件不完整'}`);
      }
    } catch (error) {
      toast(`校验失败：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      busy = false;
    }
  };

  const revealLyric = async (): Promise<void> => {
    try {
      await revealLyricAlignModel();
    } catch (error) {
      toast(`打开文件夹失败：${error instanceof Error ? error.message : String(error)}`);
    }
  };

  const runAction = async (
    params: Record<string, string>,
    okText: string,
    options?: { beforeRender?: () => void },
  ): Promise<void> => {
    if (busy) return;
    busy = true;
    revision++;
    try {
      const next = await stemModelsAction(params);
      options?.beforeRender?.();
      render(next);
      toast(okText);
    } catch (error) {
      toast(`操作失败：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      busy = false;
    }
  };

  const chooseDirectory = async (): Promise<void> => {
    if (busy) return;
    busy = true;
    revision++;
    try {
      const before = currentSettings?.directory ?? '';
      const next = await stemModelsAction({ action: 'choose-directory' }, 5 * 60_000);
      currentSettings = next.settings ?? null;
      render(next);
      if (next.settings && next.settings.directory !== before) {
        toast('模型存放目录已更新');
      }
    } catch (error) {
      toast(`选择目录失败：${error instanceof Error ? error.message : String(error)}`);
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
