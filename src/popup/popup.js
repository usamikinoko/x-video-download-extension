import { ext, HOST_ORIGINS, openOptions } from '../lib/browser.js';
import { bytes, clock, timeAgo, tierLabel, estimateBytes, explainDownloadError } from '../lib/format.js';
import { resolveTweet, pickDefault, extractTweetId } from '../lib/tweet.js';
import { readSettings, applyTheme } from '../lib/settings.js';
import { HISTORY_VISIBLE } from '../lib/history.js';
import { initTooltips } from '../lib/tooltip.js';
import { createMeter } from './meter.js';

const $ = (id) => document.getElementById(id);

const ui = {
  form: $('form'),
  field: $('field'),
  url: $('url'),
  paste: $('paste'),
  clear: $('clear'),
  resolve: $('resolve'),
  settings: $('settings'),
  permBanner: $('perm-banner'),
  grantPerm: $('grant-perm'),

  loadingTitle: $('loading-title'),
  loadingSub: $('loading-sub'),
  loadingTime: $('loading-time'),
  loadingSteps: [...document.querySelectorAll('#loading-steps .step')],
  cancelResolve: $('cancel-resolve'),

  views: {
    idle: $('view-idle'),
    loading: $('view-loading'),
    error: $('view-error'),
    preview: $('view-preview'),
    progress: $('view-progress'),
    done: $('view-done')
  },

  errorTitle: $('error-title'),
  errorText: $('error-text'),
  retry: $('retry'),
  errorOpen: $('error-open'),

  poster: $('poster'),
  posterEmpty: $('poster-empty'),
  kindChip: $('kind-chip'),
  durationChip: $('duration-chip'),
  durationText: $('duration-text'),
  mediaTabs: $('media-tabs'),
  avatar: $('avatar'),
  avatarFallback: $('avatar-fallback'),
  authorName: $('author-name'),
  authorHandle: $('author-handle'),
  openTweet: $('open-tweet'),
  tweetText: $('tweet-text'),
  qualityCount: $('quality-count'),
  qualities: $('qualities'),
  download: $('download'),
  downloadLabel: $('download-label'),
  copy: $('copy'),

  progThumb: $('prog-thumb'),
  progName: $('prog-name'),
  progSub: $('prog-sub'),
  cancel: $('cancel'),
  bar: $('fill').parentElement,
  fill: $('fill'),
  pct: $('pct'),
  progressDetail: $('progress-detail'),
  eta: $('eta'),

  doneName: $('done-name'),
  doneMeta: $('done-meta'),
  openFolder: $('open-folder'),
  again: $('again'),

  history: $('history'),
  historyList: $('history-list'),
  historyCount: $('history-count'),
  clearHistory: $('clear-history'),

  saveHint: $('save-hint'),
  editSave: $('edit-save'),
  toast: $('toast')
};

const SVG_NS = 'http://www.w3.org/2000/svg';

const state = {
  settings: null,
  media: null,
  itemIndex: 0,
  variantIndex: 0,
  active: null,
  pollTimer: null,
  resolveSeq: 0,
  resolving: false,
  loadingInput: '',
  resolveController: null,
  resolveTimer: null,
  resolveStart: 0,
  retryAction: null,
  lastDone: null,
  history: []
};

const meter = createMeter();
let toastTimer = null;
let historyTimer = null;

/* ------------------------------ 基础工具 ------------------------------ */

function toast(text, kind = '') {
  if (!text) return;
  if (toastTimer) clearTimeout(toastTimer);
  ui.toast.textContent = text;
  ui.toast.className = `toast show${kind === 'err' ? ' err' : ''}`;
  toastTimer = setTimeout(() => {
    ui.toast.className = 'toast';
    toastTimer = null;
  }, 2200);
}

function setView(name) {
  for (const [key, el] of Object.entries(ui.views)) {
    if (el) el.hidden = key !== name;
  }
}

function setLoading(busy) {
  // 不禁用按钮：加载中输入新链接后仍可按回车立即重新解析（旧请求会被中止）
  ui.resolve.classList.toggle('busy', busy);
  ui.resolve.setAttribute('aria-busy', String(busy));
  ui.form.classList.toggle('is-loading', busy);
}

function updateClear() {
  ui.clear.hidden = !ui.url.value.trim();
}

function openTargetFor(raw) {
  const value = String(raw ?? '').trim();
  if (/^https?:\/\//i.test(value)) return value;
  if (/^\d{5,25}$/.test(value)) return `https://x.com/i/status/${value}`;
  return '';
}

function sayError(title, text, action = null, label = '重试', openUrl = '') {
  ui.errorTitle.textContent = title;
  ui.errorText.textContent = text;
  state.retryAction = action;
  ui.retry.hidden = !action;
  ui.retry.textContent = label;
  ui.errorOpen.hidden = !openUrl;
  ui.errorOpen.dataset.url = openUrl || '';
  setView('error');
}

function currentItem() {
  return state.media?.items?.[state.itemIndex] || null;
}

function currentVariant() {
  const item = currentItem();
  return item?.variants?.[state.variantIndex] || null;
}

function metaFromMedia(media, item) {
  return {
    tweetId: media.tweetId,
    author: media.author.screenName,
    authorName: media.author.name,
    title: media.text,
    poster: item.poster || '',
    tweetUrl: media.tweetUrl,
    index: item.index,
    totalItems: media.items.length,
    duration: item.duration || 0
  };
}

function metaFromRecord(record) {
  return {
    tweetId: record.tweetId,
    author: record.author,
    authorName: record.authorName,
    title: record.title,
    poster: record.poster,
    tweetUrl: record.tweetUrl,
    index: record.index || 0,
    totalItems: record.totalItems || 1,
    duration: record.duration || 0
  };
}

/* ------------------------------ 预览渲染 ------------------------------ */

function renderPreview({ resetQuality = false } = {}) {
  const media = state.media;
  const item = currentItem();
  if (!media || !item) return;
  if (resetQuality) state.variantIndex = pickDefault(item.variants, state.settings.quality);
  if (!item.variants[state.variantIndex]) state.variantIndex = 0;

  // 多视频切换
  const multi = media.items.length > 1;
  ui.mediaTabs.hidden = !multi;
  if (multi) {
    ui.mediaTabs.replaceChildren(
      ...media.items.map((entry, index) => {
        const tab = document.createElement('button');
        tab.type = 'button';
        tab.className = `media-tab${index === state.itemIndex ? ' active' : ''}`;
        tab.setAttribute('role', 'tab');
        tab.setAttribute('aria-selected', String(index === state.itemIndex));
        tab.textContent = `${entry.kind === 'gif' ? 'GIF' : '视频'} ${index + 1}`;
        tab.addEventListener('click', () => {
          state.itemIndex = index;
          renderPreview({ resetQuality: true });
        });
        return tab;
      })
    );
  }

  // 封面
  if (item.poster) {
    ui.poster.hidden = false;
    ui.posterEmpty.hidden = true;
    if (ui.poster.getAttribute('src') !== item.poster) ui.poster.src = item.poster;
  } else {
    ui.poster.hidden = true;
    ui.posterEmpty.hidden = false;
    ui.poster.removeAttribute('src');
  }

  // 标签
  ui.kindChip.hidden = item.kind !== 'gif';
  if (item.duration > 0) {
    ui.durationChip.hidden = false;
    ui.durationText.textContent = clock(item.duration);
  } else {
    ui.durationChip.hidden = true;
  }

  // 作者
  ui.authorName.textContent = media.author.name || media.author.screenName || 'X 用户';
  ui.authorHandle.textContent = media.author.screenName ? `@${media.author.screenName}` : '';
  if (media.author.avatar) {
    ui.avatar.hidden = false;
    ui.avatarFallback.hidden = true;
    if (ui.avatar.getAttribute('src') !== media.author.avatar) ui.avatar.src = media.author.avatar;
  } else {
    ui.avatar.hidden = true;
    ui.avatarFallback.hidden = false;
    ui.avatar.removeAttribute('src');
  }

  const text = (media.text || '').trim();
  ui.tweetText.textContent = text;
  ui.tweetText.hidden = !text;
  ui.openTweet.disabled = !media.tweetUrl;

  renderQualities(item);
}

function renderQualities(item) {
  ui.qualityCount.textContent = `${item.variants.length} 档可选`;
  ui.qualities.replaceChildren(
    ...item.variants.map((variant, index) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `quality${index === state.variantIndex ? ' selected' : ''}`;
      btn.setAttribute('role', 'radio');
      btn.setAttribute('aria-checked', String(index === state.variantIndex));

      const label = document.createElement('span');
      label.className = 'q-label';
      label.textContent = tierLabel(variant);

      const estimate = estimateBytes(variant, item.duration);
      const sub = document.createElement('span');
      sub.className = 'q-sub';
      sub.textContent = estimate
        ? `≈ ${bytes(estimate)}`
        : variant.bitrate
          ? `${Math.round(variant.bitrate / 1000)} kbps`
          : 'MP4';

      btn.append(label, sub);
      btn.addEventListener('click', () => {
        state.variantIndex = index;
        renderQualities(item);
      });
      return btn;
    })
  );
  updateDownloadLabel(item);
}

function updateDownloadLabel(item = currentItem()) {
  const variant = currentVariant();
  if (!variant || !item) {
    ui.downloadLabel.textContent = '下载';
    return;
  }
  const estimate = estimateBytes(variant, item.duration);
  ui.downloadLabel.textContent = `下载 ${tierLabel(variant)}${estimate ? ` · ≈ ${bytes(estimate)}` : ''}`;
}

/* ------------------------------ 解析 ------------------------------ */

/* ------------------------------ 解析（带分步进度与兜底） ------------------------------ */

function paintLoading({ step, title, sub } = {}) {
  if (typeof step === 'number') {
    for (const el of ui.loadingSteps) {
      const index = Number(el.dataset.step);
      el.classList.toggle('active', index === step);
      el.classList.toggle('done', index < step);
    }
  }
  if (title != null) ui.loadingTitle.textContent = title;
  if (sub != null) ui.loadingSub.textContent = sub;
}

function startResolveClock() {
  stopResolveClock();
  state.resolveStart = performance.now();
  ui.loadingTime.textContent = '0.0s';
  state.resolveTimer = setInterval(() => {
    const sec = (performance.now() - state.resolveStart) / 1000;
    ui.loadingTime.textContent = `${sec.toFixed(1)}s`;
  }, 100);
}

function stopResolveClock() {
  if (state.resolveTimer) {
    clearInterval(state.resolveTimer);
    state.resolveTimer = null;
  }
}

function fallbackReason(code) {
  switch (code) {
    case 'NOT_FOUND':
      return '返回推文不存在';
    case 'HTTP':
      return '服务暂时不可用';
    case 'NETWORK':
      return '网络不可达';
    default:
      return '未返回有效结果';
  }
}

function onResolveProgress(event) {
  if (!event || !event.phase) return;
  switch (event.phase) {
    case 'parse':
      paintLoading({
        step: 0,
        title: '正在识别链接',
        sub: '正在从输入内容中提取推文 ID…'
      });
      break;
    case 'direct':
      paintLoading({
        step: 1,
        title: '识别到视频直链',
        sub: '跳过解析服务，直接准备下载选项…'
      });
      break;
    case 'parsed':
      paintLoading({
        step: 1,
        title: '正在解析推文',
        sub: `正在解析推文 ${event.tweetId}…`
      });
      break;
    case 'provider':
      paintLoading({
        step: 1,
        title: '正在解析推文',
        sub: `正在请求 ${event.provider}（${event.attempt}/${event.total}）`
      });
      break;
    case 'fallback':
      paintLoading({
        step: 1,
        sub: event.next
          ? `${event.provider} ${fallbackReason(event.code)}，切换 ${event.next}…`
          : `${event.provider} ${fallbackReason(event.code)}`
      });
      break;
    case 'empty':
      paintLoading({
        step: 1,
        sub: `${event.provider} 未找到视频，尝试下一个解析源…`
      });
      break;
    case 'done':
      paintLoading({
        step: 2,
        title: '正在准备下载选项',
        sub: event.provider === 'direct' ? '视频直链已就绪' : `已通过 ${event.provider} 获取视频信息`
      });
      break;
    default:
      break;
  }
}

function cancelAnalyze() {
  if (!state.resolving) return;
  state.resolveSeq += 1;
  state.resolving = false;
  state.loadingInput = '';
  try {
    state.resolveController?.abort();
  } catch {
    /* 忽略 */
  }
  state.resolveController = null;
  stopResolveClock();
  setLoading(false);
  setView(state.media ? 'preview' : 'idle');
  if (state.media) renderPreview();
  ui.url.focus();
}

async function analyze(input) {
  const raw = String(input ?? ui.url.value).trim();
  if (!raw) {
    ui.field.classList.remove('shake');
    void ui.field.offsetWidth;
    ui.field.classList.add('shake');
    toast('请先粘贴推文链接');
    ui.url.focus();
    return;
  }
  if (state.resolving && state.loadingInput === raw) return;

  // 中止上一次尚未完成的解析
  if (state.resolveController) {
    try {
      state.resolveController.abort();
    } catch {
      /* 忽略 */
    }
  }
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  state.resolveController = controller;
  const seq = ++state.resolveSeq;
  state.resolving = true;
  state.loadingInput = raw;
  state.retryAction = null;

  setLoading(true);
  startResolveClock();
  ui.loadingTime.textContent = '0.0s';
  paintLoading({
    step: 0,
    title: '正在识别链接',
    sub: '正在从输入内容中提取推文 ID…'
  });
  setView('loading');

  try {
    const media = await resolveTweet(raw, {
      signal: controller?.signal,
      onProgress: (event) => {
        if (seq === state.resolveSeq) onResolveProgress(event);
      }
    });
    if (seq !== state.resolveSeq) return;
    state.media = media;
    state.itemIndex = 0;
    renderPreview({ resetQuality: true });
    setView('preview');
  } catch (err) {
    if (seq !== state.resolveSeq) return;
    if (err?.code === 'ABORTED' || controller?.signal?.aborted) {
      // 用户主动取消或发起了新解析：回到之前的预览或空状态
      setView(state.media ? 'preview' : 'idle');
      return;
    }
    state.media = null;
    sayError('解析失败', err?.message || '解析失败，请稍后重试', () => analyze(raw), '重试解析', openTargetFor(raw));
  } finally {
    if (seq === state.resolveSeq) {
      state.resolving = false;
      state.loadingInput = '';
      state.resolveController = null;
      stopResolveClock();
      setLoading(false);
    }
  }
}

/* ------------------------------ 下载 ------------------------------ */

function progressInit(record, meta, variant) {
  ui.progThumb.src = meta.poster || '';
  ui.progThumb.style.visibility = meta.poster ? 'visible' : 'hidden';
  ui.progName.textContent = record.fileName || record.path || '视频';
  ui.progSub.textContent = `${tierLabel(variant)} · 正在下载`;
  ui.cancel.disabled = false;
  ui.fill.classList.add('indeterminate');
  ui.fill.style.width = '';
  ui.pct.textContent = '0%';
  ui.progressDetail.textContent = '';
  ui.eta.textContent = '';
}

async function startDownload(variant, meta) {
  if (!variant || !meta) return;
  if (state.active) {
    toast('当前有下载任务进行中');
    return;
  }
  state.retryAction = null;
  const payload = {
    url: variant.url,
    height: variant.height || 0,
    bitrate: variant.bitrate || 0,
    meta
  };
  let res;
  try {
    res = await ext.runtime.sendMessage({ type: 'xvd:download', payload });
  } catch {
    toast('无法连接后台服务，请重新打开扩展', 'err');
    return;
  }
  if (!res?.ok) {
    toast(res?.error || '无法开始下载', 'err');
    return;
  }
  const record = res.record;
  state.active = { id: res.id, record, variant, meta, cancelled: false };
  state.history = [record, ...state.history.filter((entry) => entry.id !== record.id)];
  renderHistory();
  meter.reset();
  progressInit(record, meta, variant);
  setView('progress');
  pollDownload(res.id);
}

function stopPolling() {
  if (state.pollTimer) {
    clearTimeout(state.pollTimer);
    state.pollTimer = null;
  }
}

function pollDownload(id) {
  stopPolling();
  const tick = async () => {
    state.pollTimer = null;
    const active = state.active;
    if (!active || active.id !== id) return;
    let item = null;
    try {
      [item] = await ext.downloads.search({ id });
    } catch {
      /* 忽略单次查询失败 */
    }
    if (!state.active || state.active.id !== id) return;
    if (item) {
      const received = Number(item.bytesReceived) || 0;
      const total = Number(item.totalBytes) || 0;
      const sample = meter.update({ received, total });
      paintProgress(sample);
      if (item.state === 'complete') {
        onDownloadComplete(item);
        return;
      }
      if (item.state === 'interrupted') {
        onDownloadInterrupted(item);
        return;
      }
    }
    state.pollTimer = setTimeout(tick, 350);
  };
  tick();
}

function paintProgress({ received, total, ratio, speed, eta }) {
  const hasTotal = total > 0;
  ui.fill.classList.toggle('indeterminate', !hasTotal);
  if (hasTotal) {
    ui.fill.style.width = `${(Math.min(ratio, 1) * 100).toFixed(1)}%`;
    ui.pct.textContent = `${Math.min(100, Math.round(ratio * 100))}%`;
    ui.progressDetail.textContent = `${bytes(received)} / ${bytes(total)}${speed > 0 ? ` · ${bytes(speed)}/s` : ''}`;
    ui.eta.textContent = ratio >= 1 ? '即将完成' : eta > 0 ? `剩余 ${clock(eta)}` : '';
  } else {
    ui.fill.style.width = '';
    ui.pct.textContent = received > 0 ? bytes(received) : '…';
    ui.progressDetail.textContent = speed > 0 ? `${bytes(speed)}/s` : '正在连接…';
    ui.eta.textContent = '';
  }
}

function onDownloadComplete(item) {
  const active = state.active;
  if (!active) return;
  stopPolling();
  const total = Number(item.totalBytes) || Number(item.fileSize) || active.record.size || 0;
  ui.fill.classList.remove('indeterminate');
  ui.fill.style.width = '100%';
  ui.pct.textContent = '100%';
  ui.progressDetail.textContent = total ? bytes(total) : '已完成';
  ui.eta.textContent = '';
  const record = { ...active.record, status: 'done', size: total || active.record.size };
  state.lastDone = { id: active.id, record };
  state.active = null;
  state.history = state.history.map((entry) => (entry.id === record.id ? { ...entry, ...record } : entry));
  renderHistory();
  ui.doneName.textContent = record.path || record.fileName || '视频';
  ui.doneMeta.textContent = [record.qualityLabel, total ? bytes(total) : '', timeAgo(Date.now())]
    .filter(Boolean)
    .join(' · ');
  setView('done');
  scheduleHistoryRefresh();
}

function onDownloadInterrupted(item) {
  const active = state.active;
  if (!active) return;
  stopPolling();
  const cancelled = active.cancelled || /cancel/i.test(String(item.error || ''));
  const { variant, meta } = active;
  state.active = null;
  state.history = state.history.map((entry) =>
    entry.id === active.id ? { ...entry, status: cancelled ? 'cancelled' : 'error' } : entry
  );
  renderHistory();
  scheduleHistoryRefresh();
  if (cancelled) {
    toast('已取消下载');
    setView(state.media ? 'preview' : 'idle');
    return;
  }
  sayError(
    '下载中断',
    `${explainDownloadError(item.error)}，可以点击重试重新开始下载。`,
    () => startDownload(variant, meta),
    '重试下载'
  );
}

async function cancelActive() {
  const active = state.active;
  if (!active) return;
  active.cancelled = true;
  ui.cancel.disabled = true;
  try {
    const res = await ext.runtime.sendMessage({ type: 'xvd:cancel', id: active.id });
    if (res && res.ok === false) {
      active.cancelled = false;
      ui.cancel.disabled = false;
      toast(res.error || '取消失败', 'err');
    }
  } catch {
    active.cancelled = false;
    ui.cancel.disabled = false;
    toast('取消失败，请稍后再试', 'err');
  }
}

/* ------------------------------ 最近下载 ------------------------------ */

function scheduleHistoryRefresh(delay = 280) {
  if (historyTimer) clearTimeout(historyTimer);
  historyTimer = setTimeout(() => {
    historyTimer = null;
    refreshHistory();
  }, delay);
}

async function refreshHistory() {
  try {
    const res = await ext.runtime.sendMessage({ type: 'xvd:history' });
    if (res?.ok && Array.isArray(res.records)) {
      state.history = res.records;
      renderHistory();
    }
  } catch {
    /* 忽略 */
  }
}

function statusText(record) {
  switch (record.status) {
    case 'done':
      return '已完成';
    case 'error':
      return '失败';
    case 'cancelled':
      return '已取消';
    default:
      return '下载中';
  }
}

function svgIcon(id) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS(SVG_NS, 'use');
  use.setAttribute('href', `#${id}`);
  svg.append(use);
  return svg;
}

function iconButton(iconId, tip, onClick) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'icon-btn sm';
  btn.dataset.tip = tip;
  btn.setAttribute('aria-label', tip);
  btn.append(svgIcon(iconId));
  btn.addEventListener('click', onClick);
  return btn;
}

function historyRow(record) {
  const li = document.createElement('li');
  li.className = 'hist-item';

  const thumb = document.createElement('div');
  thumb.className = 'hist-thumb';
  if (record.poster) {
    const img = document.createElement('img');
    img.src = record.poster;
    img.alt = '';
    img.loading = 'lazy';
    img.referrerPolicy = 'no-referrer';
    img.addEventListener('error', () => img.remove());
    thumb.append(img);
  } else {
    thumb.append(svgIcon('i-clip'));
  }
  const badge = document.createElement('span');
  badge.className = 'hist-q';
  badge.textContent = record.qualityLabel || 'MP4';
  thumb.append(badge);

  const info = document.createElement('div');
  info.className = 'hist-info';
  const title = document.createElement('button');
  title.type = 'button';
  title.className = 'hist-title';
  title.textContent = record.authorName || (record.author ? `@${record.author}` : `推文 ${record.tweetId || ''}`);
  if (record.title) title.dataset.tip = record.title;
  if (record.tweetUrl) {
    title.addEventListener('click', () => {
      ext.tabs.create({ url: record.tweetUrl }).catch?.(() => {});
    });
  } else {
    title.disabled = true;
  }
  const sub = document.createElement('div');
  sub.className = 'hist-sub';
  const status = document.createElement('span');
  status.className = `hist-status ${record.status || 'downloading'}`;
  status.textContent = statusText(record);
  const extra = [timeAgo(record.createdAt)];
  if (record.status === 'done' && record.size) extra.push(bytes(record.size));
  if (record.status === 'error' && record.error) extra.push(record.error);
  sub.append(status, document.createTextNode(` · ${extra.filter(Boolean).join(' · ')}`));
  info.append(title, sub);

  const actions = document.createElement('div');
  actions.className = 'hist-actions';
  if (record.status === 'done') {
    actions.append(iconButton('i-folder', '打开所在文件夹', () => reveal(record.id)));
  } else if (record.status === 'error' || record.status === 'cancelled') {
    actions.append(iconButton('i-retry', '重新下载', () => retryRecord(record)));
  } else {
    const spin = document.createElement('span');
    spin.className = 'mini-spinner';
    spin.setAttribute('aria-label', '下载中');
    actions.append(spin);
  }

  li.append(thumb, info, actions);
  return li;
}

function renderHistory() {
  const all = state.history || [];
  const list = all.slice(0, HISTORY_VISIBLE);
  ui.history.hidden = !list.length;
  if (ui.historyCount) {
    ui.historyCount.textContent = all.length > HISTORY_VISIBLE ? `显示 ${HISTORY_VISIBLE} / 共 ${all.length} 条` : `${all.length} 条`;
  }
  ui.historyList.replaceChildren(...list.map(historyRow));
}

function retryRecord(record) {
  if (state.active) {
    toast('当前有下载任务进行中');
    return;
  }
  const variant = { url: record.url, height: record.height || 0, bitrate: record.bitrate || 0 };
  startDownload(variant, metaFromRecord(record));
}

async function reveal(id) {
  try {
    const res = await ext.runtime.sendMessage({ type: 'xvd:reveal', id });
    if (res && res.ok === false) throw new Error(res.error);
  } catch {
    toast('无法打开文件夹，请到浏览器下载目录查看');
  }
}

/* ------------------------------ 权限与设置 ------------------------------ */

async function checkPermissions() {
  try {
    const granted = await ext.permissions.contains({ origins: HOST_ORIGINS });
    ui.permBanner.hidden = granted;
    return granted;
  } catch {
    ui.permBanner.hidden = true;
    return true;
  }
}

function updateSaveHint() {
  const dir = state.settings?.subdir || 'x-downloads';
  ui.saveHint.textContent = `保存至 下载 / ${dir}`;
  ui.editSave.dataset.tip = '更改保存目录与文件名格式（位于浏览器默认下载目录下）';
}

async function refreshSettings() {
  state.settings = await readSettings();
  applyTheme(state.settings.theme);
  updateSaveHint();
}

/* ------------------------------ 初始化与事件 ------------------------------ */

async function autoDetect() {
  if (!state.settings?.autoAnalyze) return;
  try {
    const [tab] = await ext.tabs.query({ active: true, currentWindow: true });
    const url = tab?.url || '';
    if (!/^https?:\/\/(?:www\.|mobile\.)?(?:x|twitter)\.com\//i.test(url)) return;
    const id = extractTweetId(url);
    if (!id || ui.url.value.trim()) return;
    ui.url.value = url;
    updateClear();
    analyze(url);
  } catch {
    /* 无法读取当前标签页时忽略 */
  }
}

async function resumeActive() {
  try {
    const res = await ext.runtime.sendMessage({ type: 'xvd:history' });
    if (res?.ok && Array.isArray(res.records)) {
      state.history = res.records;
      renderHistory();
    }
    const record = state.history.find((entry) => entry.status === 'downloading');
    if (!record) return false;
    let item = null;
    try {
      [item] = await ext.downloads.search({ id: record.id });
    } catch {
      /* 忽略 */
    }
    if (!item || item.state !== 'in_progress') {
      scheduleHistoryRefresh(100);
      return false;
    }
    const variant = { url: record.url, height: record.height || 0, bitrate: record.bitrate || 0 };
    const meta = metaFromRecord(record);
    state.active = { id: record.id, record, variant, meta, cancelled: false };
    meter.reset();
    progressInit(record, meta, variant);
    paintProgress({
      received: Number(item.bytesReceived) || 0,
      total: Number(item.totalBytes) || 0,
      ratio: item.totalBytes > 0 ? Math.min(1, (Number(item.bytesReceived) || 0) / item.totalBytes) : 0,
      speed: 0,
      eta: 0
    });
    setView('progress');
    pollDownload(record.id);
    return true;
  } catch {
    return false;
  }
}

async function init() {
  initTooltips();
  await refreshSettings();
  bindEvents();
  await Promise.all([refreshHistory(), checkPermissions()]);
  await ext.runtime.sendMessage({ type: 'xvd:popup-open' }).catch(() => {});
  const resumed = await resumeActive();
  if (!resumed) await autoDetect();
  if (!state.active && !ui.media && !ui.url.value.trim()) ui.url.focus();
}

function bindEvents() {
  ui.form.addEventListener('submit', (event) => {
    event.preventDefault();
    analyze();
  });

  ui.url.addEventListener('input', updateClear);

  ui.url.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    if (state.resolving) {
      cancelAnalyze();
      return;
    }
    if (ui.url.value) {
      ui.url.value = '';
      updateClear();
      state.media = null;
      ui.mediaTabs.replaceChildren();
      if (!state.active) setView('idle');
    }
  });

  ui.url.addEventListener('paste', () => {
    setTimeout(() => {
      updateClear();
      const value = ui.url.value.trim();
      if (value && (extractTweetId(value) || /t\.co\//i.test(value) || /\.mp4(\?|$)/i.test(value))) analyze(value);
    }, 0);
  });

  ui.clear.addEventListener('click', () => {
    if (state.resolving) cancelAnalyze();
    ui.url.value = '';
    updateClear();
    state.media = null;
    ui.mediaTabs.replaceChildren();
    if (!state.active) setView('idle');
    ui.url.focus();
  });

  ui.cancelResolve.addEventListener('click', () => cancelAnalyze());

  ui.errorOpen.addEventListener('click', () => {
    const url = ui.errorOpen.dataset.url;
    if (url) ext.tabs.create({ url }).catch?.(() => {});
  });

  ui.paste.addEventListener('click', async () => {
    try {
      const text = String((await navigator.clipboard.readText()) || '').trim();
      if (!text) {
        toast('剪贴板为空');
        ui.url.focus();
        return;
      }
      ui.url.value = text;
      updateClear();
      analyze(text);
    } catch {
      toast('无法读取剪贴板，请直接按 Ctrl+V 粘贴');
      ui.url.focus();
    }
  });

  ui.settings.addEventListener('click', () => openOptions());
  ui.editSave.addEventListener('click', () => openOptions());

  ui.grantPerm.addEventListener('click', async () => {
    try {
      const granted = await ext.permissions.request({ origins: HOST_ORIGINS });
      if (granted) {
        ui.permBanner.hidden = true;
        toast('已获得访问权限');
        if (ui.url.value.trim()) analyze(ui.url.value);
      } else {
        toast('未获得授权，可在扩展管理中开启站点访问权限');
      }
    } catch {
      toast('授权失败，请在扩展管理中开启站点访问权限', 'err');
    }
  });

  ui.retry.addEventListener('click', () => {
    const action = state.retryAction;
    if (typeof action === 'function') action();
  });

  ui.download.addEventListener('click', () => {
    const item = currentItem();
    const variant = currentVariant();
    if (!item || !variant || !state.media) return;
    startDownload(variant, metaFromMedia(state.media, item));
  });

  ui.copy.addEventListener('click', async () => {
    const variant = currentVariant();
    if (!variant) return;
    try {
      await navigator.clipboard.writeText(variant.url);
      toast('已复制视频直链');
    } catch {
      const area = document.createElement('textarea');
      area.value = variant.url;
      area.style.position = 'fixed';
      area.style.opacity = '0';
      document.body.append(area);
      area.select();
      try {
        document.execCommand('copy');
        toast('已复制视频直链');
      } catch {
        toast('复制失败');
      }
      area.remove();
    }
  });

  ui.openTweet.addEventListener('click', () => {
    const url = state.media?.tweetUrl;
    if (url) ext.tabs.create({ url }).catch?.(() => {});
  });

  ui.cancel.addEventListener('click', () => cancelActive());

  ui.openFolder.addEventListener('click', () => {
    const done = state.lastDone;
    if (done) reveal(done.id);
    else toast('请到浏览器下载目录查看');
  });

  ui.again.addEventListener('click', () => {
    state.media = null;
    state.lastDone = null;
    ui.url.value = '';
    updateClear();
    ui.mediaTabs.replaceChildren();
    setView('idle');
    ui.url.focus();
  });

  ui.clearHistory.addEventListener('click', async () => {
    try {
      const res = await ext.runtime.sendMessage({ type: 'xvd:clear-history' });
      if (res?.ok) {
        state.history = res.records || [];
        renderHistory();
        toast('已清空下载记录');
      }
    } catch {
      toast('清空失败', 'err');
    }
  });

  ui.poster.addEventListener('error', () => {
    if (!ui.poster.hidden) {
      ui.poster.hidden = true;
      ui.posterEmpty.hidden = false;
    }
  });

  ui.avatar.addEventListener('error', () => {
    if (!ui.avatar.hidden) {
      ui.avatar.hidden = true;
      ui.avatarFallback.hidden = false;
    }
  });

  ui.progThumb.addEventListener('error', () => {
    ui.progThumb.style.visibility = 'hidden';
  });
}

init().catch(() => {
  /* 初始化异常时保持空状态可用 */
});
