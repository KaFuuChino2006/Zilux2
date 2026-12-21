/**
 * 设置 → 开发者选项 → API 响应检测。
 *
 * 面板打开即并行探测宿主已接入的全部音乐平台（只读搜索），逐个列出接口、
 * 响应状态、耗时和失败原因；「重新检测」再次调用同一批接口。不读写账号、
 * 不写缓存、不改任何设置。
 */

import { h, icon, type Disposers } from './dom';
import { probeOnlineSources, type OnlineSourceProbeStatus, type OnlineSourceProbeReport } from '../online/client';
import { sourceDescriptors, sourceMeta } from '../online/sources';

type ProbeStatus = OnlineSourceProbeStatus | 'loading';

interface ProbeRow {
  source: string;
  label?: string;
  short?: string;
  accent?: string;
  api?: string;
  ok?: boolean;
  status: ProbeStatus;
  latencyMs?: number;
  tracks?: number;
  message?: string;
}

const STATUS_TEXT: Record<ProbeStatus, string> = {
  loading: '检测中',
  ok: '正常响应',
  empty: '无结果',
  timeout: '响应超时',
  error: '请求异常',
};

const DEFAULT_ACCENT = '#d9c08d';

function queryApi(source: string): string {
  return `/api/search?source=${encodeURIComponent(source)}`;
}

function normalizeStatus(row: ProbeRow): ProbeStatus {
  const status = row.status;
  if (status === 'loading' || status === 'ok' || status === 'empty' || status === 'timeout' || status === 'error') {
    return status;
  }
  return row.ok === true ? 'ok' : 'error';
}

function safeAccent(value: string | undefined, fallback: string): string {
  return value && /^#[0-9a-f]{6}$/i.test(value) ? value : fallback;
}

function accentInk(hex: string): string {
  const r = parseInt(hex.slice(1, 3), 16) / 255;
  const g = parseInt(hex.slice(3, 5), 16) / 255;
  const b = parseInt(hex.slice(5, 7), 16) / 255;
  const lin = (channel: number): number => (channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4);
  const luminance = 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  return luminance > 0.34 ? '#10151d' : '#ffffff';
}

function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '—';
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms)} ms`;
}

function resultMessage(row: ProbeRow, status: ProbeStatus): string {
  if (status === 'loading') return '正在等待响应…';
  if (status === 'ok') {
    const count = typeof row.tracks === 'number' && row.tracks > 0 ? Math.floor(row.tracks) : 0;
    return count > 0 ? `返回 ${count} 首测试结果` : row.message || '接口响应正常';
  }
  if (status === 'empty') return row.message || '接口已响应，但本次未返回歌曲';
  if (status === 'timeout') return row.message || '20 秒内未响应';
  return row.message || '请求未完成';
}

function probeErrorText(error: unknown): string {
  if (error && typeof error === 'object') {
    const message = (error as { message?: unknown }).message;
    if (typeof message === 'string' && message.trim() !== '') return message;
  }
  if (typeof error === 'string' && error.trim() !== '') return error;
  return '请确认在线服务已就绪后重试。';
}

function loadingRows(): ProbeRow[] {
  return sourceDescriptors().map((item) => ({
    source: item.id,
    label: item.label,
    short: item.short,
    accent: item.accent,
    api: queryApi(item.id),
    status: 'loading',
  }));
}

function unavailableRows(message: string): ProbeRow[] {
  return sourceDescriptors().map((item) => ({
    source: item.id,
    label: item.label,
    short: item.short,
    accent: item.accent,
    api: queryApi(item.id),
    ok: false,
    status: 'error',
    message,
  }));
}

export function createSourceProbePanel(disposers?: Disposers | null): HTMLElement {
  let disposed = false;
  let requestSeq = 0;
  let loading = false;
  let lastReport: OnlineSourceProbeReport | null = null;

  const refreshIcon = icon('refresh', 14);
  const refreshLabel = h('span', { text: '重新检测' });
  const refreshBtn = h(
    'button',
    {
      class: 'btn btn-sm source-probe-refresh',
      type: 'button',
      title: '重新调用全部已接入平台的搜索接口',
    },
    refreshIcon,
    refreshLabel,
  );

  const summaryTitle = h('div', { class: 'source-probe-summary-title', text: '准备检测…' });
  const summaryMeta = h('div', { class: 'source-probe-summary-meta', text: '' });
  const summary = h(
    'div',
    { class: 'source-probe-summary', role: 'status', 'aria-live': 'polite' },
    summaryTitle,
    summaryMeta,
  );
  const list = h('div', { class: 'source-probe-list', role: 'list', 'aria-label': '已接入音乐 API 响应状态' });

  const head = h(
    'div',
    { class: 'source-probe-head set-row' },
    h(
      'div',
      { class: 'set-row-main' },
      h('div', { class: 'field-label set-row-label', text: 'API 响应检测' }),
      h('div', {
        class: 'field-hint set-row-hint',
        text: '逐一调用已接入平台的搜索接口（20 秒超时）。仅做只读诊断，不修改任何设置。',
      }),
    ),
    h('div', { class: 'set-row-control' }, refreshBtn),
  );

  const root = h(
    'div',
    { class: 'field is-stacked set-row source-probe' },
    head,
    summary,
    list,
  );

  const setSummary = (title: string, meta: string, tone: 'neutral' | 'ok' | 'warn' | 'bad' = 'neutral'): void => {
    summaryTitle.textContent = title;
    summaryTitle.className = `source-probe-summary-title is-${tone}`;
    summaryMeta.textContent = meta;
  };

  const paintRows = (rows: ProbeRow[]): void => {
    list.textContent = '';
    if (rows.length === 0) {
      list.append(h('div', { class: 'source-probe-empty', text: '未发现已接入的音乐 API' }));
      return;
    }

    for (const row of rows) {
      const meta = sourceMeta(row.source);
      const label = row.label || meta.label || row.source;
      const short = row.short || meta.short || label.slice(0, 1).toUpperCase();
      const accent = safeAccent(row.accent, safeAccent(meta.accent, DEFAULT_ACCENT));
      const status = normalizeStatus(row);
      const api = row.api || queryApi(row.source);
      const latency = status === 'loading' ? '—' : formatDuration(row.latencyMs ?? 0);
      const message = resultMessage(row, status);
      const messageNode = h('div', { class: 'source-probe-message', text: message, title: message });

      list.append(
        h(
          'div',
          {
            class: `source-probe-row is-${status}`,
            role: 'listitem',
            'data-source': row.source,
            'data-status': status,
            style: `--source-accent: ${accent}; --source-accent-ink: ${accentInk(accent)};`,
          },
          h('span', { class: 'source-probe-mark', 'aria-hidden': 'true', text: short }),
          h(
            'div',
            { class: 'source-probe-main' },
            h(
              'div',
              { class: 'source-probe-name' },
              h('span', { class: 'source-probe-name-text', text: label, title: label }),
              h('span', { class: 'source-probe-id', text: row.source }),
            ),
            h('code', { class: 'source-probe-api', text: api, title: api }),
          ),
          h(
            'div',
            { class: 'source-probe-result' },
            h('span', { class: `source-probe-badge is-${status}`, text: STATUS_TEXT[status] }),
            h('span', { class: 'source-probe-latency', text: latency }),
          ),
          messageNode,
        ),
      );
    }
  };

  const paintSummaryLoading = (): void => {
    setSummary(
      '正在检测全部接口…',
      lastReport ? '正在重新检测，完成后自动更新结果。' : '并行请求所有已接入平台，单个接口最多等待 20 秒。',
      'neutral',
    );
  };

  const paintSummaryReport = (report: OnlineSourceProbeReport): void => {
    const sources = Array.isArray(report.sources) ? report.sources : [];
    const total = sources.length;
    const okCount = sources.filter((item) => normalizeStatus(item as ProbeRow) === 'ok').length;
    const emptyCount = sources.filter((item) => normalizeStatus(item as ProbeRow) === 'empty').length;
    const timeoutCount = sources.filter((item) => normalizeStatus(item as ProbeRow) === 'timeout').length;
    const errorCount = sources.filter((item) => normalizeStatus(item as ProbeRow) === 'error').length;
    const responded = okCount + emptyCount;
    const failed = timeoutCount + errorCount;

    if (total === 0) {
      setSummary('未发现已接入的音乐 API', '请确认宿主侧已注册音乐平台。', 'bad');
      return;
    }

    let title: string;
    let tone: 'ok' | 'warn' | 'bad';
    if (failed === 0) {
      title = emptyCount === 0 ? `全部 ${total} 个接口响应正常` : `全部 ${total} 个接口均有响应`;
      tone = 'ok';
    } else if (responded === 0) {
      title = `${total} 个接口均未正常响应`;
      tone = 'bad';
    } else {
      title = `已响应 ${responded} / ${total} 个接口，${failed} 个异常`;
      tone = 'warn';
    }

    const metaParts: string[] = [];
    const checked = new Date(report.checkedAt);
    if (Number.isFinite(checked.getTime())) {
      metaParts.push(`检测时间 ${checked.toLocaleTimeString('zh-CN', { hour12: false })}`);
    }
    if (typeof report.tookMs === 'number' && report.tookMs > 0) {
      metaParts.push(`总耗时 ${formatDuration(report.tookMs)}`);
    }
    if (report.query) {
      metaParts.push(`测试关键词「${report.query}」`);
    }
    if (emptyCount > 0) metaParts.push(`${emptyCount} 个无结果`);
    if (timeoutCount > 0) metaParts.push(`${timeoutCount} 个超时`);
    if (errorCount > 0) metaParts.push(`${errorCount} 个请求异常`);
    if (metaParts.length === 0) metaParts.push('所有平台均已返回响应');
    setSummary(title, metaParts.join(' · '), tone);
  };

  const setBusy = (busy: boolean): void => {
    loading = busy;
    refreshBtn.disabled = busy;
    refreshBtn.classList.toggle('is-busy', busy);
    refreshBtn.setAttribute('aria-busy', busy ? 'true' : 'false');
    refreshIcon.classList.toggle('is-spinning', busy);
    root.setAttribute('aria-busy', busy ? 'true' : 'false');
  };

  const detect = async (): Promise<void> => {
    if (disposed || loading) return;
    const seq = ++requestSeq;
    setBusy(true);
    paintSummaryLoading();
    if (!lastReport) paintRows(loadingRows());

    try {
      const report = await probeOnlineSources();
      if (disposed || seq !== requestSeq) return;
      lastReport = report;
      const sources = Array.isArray(report.sources) ? report.sources : [];
      setBusy(false);
      paintSummaryReport(report);
      paintRows(sources as ProbeRow[]);
    } catch (error) {
      if (disposed || seq !== requestSeq) return;
      setBusy(false);
      const message = probeErrorText(error);
      if (lastReport) {
        // 保留上一轮逐平台结果，但明确标记这次重新检测失败，避免误读旧状态。
        setSummary('检测失败', `未能重新检测，以下仍为上次结果：${message}`, 'bad');
      } else {
        const title = '检测失败';
        const meta = `未能获取检测结果：${message}`;
        setSummary(title, meta, 'bad');
        paintRows(unavailableRows('未获取到检测结果'));
      }
    }
  };

  refreshBtn.addEventListener('click', () => void detect());

  disposers?.add(() => {
    disposed = true;
    requestSeq += 1;
  });

  // 打开面板即检测一次；宿主在线服务未就绪时保留行并允许手动重试。
  void detect();
  return root;
}
