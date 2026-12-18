import { ext } from './lib/browser.js';
import { readSettings } from './lib/settings.js';
import { resolveTweet, pickDefault } from './lib/tweet.js';
import { buildFileName, sanitizeSubdir, tierLabel, estimateBytes, explainDownloadError } from './lib/format.js';
import { readHistory, addHistory, patchHistory, clearHistory } from './lib/history.js';

const MENU_LINK = 'xvd-link';
const MENU_PAGE = 'xvd-page';
const DEFAULT_TITLE = 'X Video Downloader · 下载 X 视频';
const BADGE_BLUE = '#1d9bf0';
const BADGE_GREEN = '#00ba7c';
const BADGE_RED = '#f4212e';
const VIDEO_HOST_RE = /^video\.twimg\.com$/i;

/** 正在进行的下载：id -> { pct } */
const active = new Map();
let monitorTimer = null;
let flashTimer = null;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const isPromiseLike = (value) => value && typeof value.then === 'function';

/* ------------------------------ 角标与标题 ------------------------------ */

async function setBadge(text, color) {
  try {
    await ext.action.setBadgeText({ text: text || '' });
    if (color) await ext.action.setBadgeBackgroundColor({ color });
  } catch {
    /* 忽略角标错误 */
  }
}

async function setTitle(title) {
  try {
    await ext.action.setTitle({ title: title || DEFAULT_TITLE });
  } catch {
    /* 忽略 */
  }
}

async function flashBadge(text, color, ms = 2600) {
  if (flashTimer) clearTimeout(flashTimer);
  await setBadge(text, color);
  await setTitle(DEFAULT_TITLE);
  flashTimer = setTimeout(() => {
    flashTimer = null;
    if (!active.size) setBadge('', BADGE_BLUE);
  }, ms);
}

/* ------------------------------ 右键菜单 ------------------------------ */

function ensureMenus() {
  const specs = [
    {
      id: MENU_LINK,
      title: '下载此链接中的 X 视频',
      contexts: ['link'],
      targetUrlPatterns: [
        '*://x.com/*',
        '*://*.x.com/*',
        '*://twitter.com/*',
        '*://*.twitter.com/*',
        '*://t.co/*'
      ]
    },
    {
      id: MENU_PAGE,
      title: '下载当前页面的 X 视频',
      contexts: ['page', 'video'],
      documentUrlPatterns: [
        '*://x.com/*',
        '*://*.x.com/*',
        '*://twitter.com/*',
        '*://*.twitter.com/*'
      ]
    }
  ];
  for (const spec of specs) {
    try {
      const ret = ext.contextMenus.create(spec);
      if (isPromiseLike(ret)) ret.catch(() => {});
    } catch {
      /* 已存在则忽略 */
    }
  }
}

/* ------------------------------ 进度与记录 ------------------------------ */

function pctOf(item) {
  if (!item) return 0;
  if (item.state === 'complete') return 100;
  const total = Number(item.totalBytes) || 0;
  const received = Number(item.bytesReceived) || 0;
  return total > 0 ? Math.min(99, Math.max(0, Math.floor((received / total) * 100))) : 0;
}

function stopMonitor() {
  if (monitorTimer) {
    clearTimeout(monitorTimer);
    monitorTimer = null;
  }
}

function startMonitor() {
  if (monitorTimer) return;
  const tick = async () => {
    monitorTimer = null;
    if (!active.size) return;
    let best = 0;
    for (const id of [...active.keys()]) {
      try {
        const [item] = await ext.downloads.search({ id });
        if (!item) {
          active.delete(id);
          continue;
        }
        if (item.state === 'in_progress') {
          const pct = pctOf(item);
          active.set(id, { pct });
          if (pct > best) best = pct;
        }
      } catch {
        /* 忽略单次查询失败 */
      }
    }
    if (!active.size) return;
    await setBadge(best > 0 ? `${best}%` : '↓', BADGE_BLUE);
    monitorTimer = setTimeout(tick, 900);
  };
  monitorTimer = setTimeout(tick, 250);
}

async function markComplete(id, item = null) {
  active.delete(id);
  if (!active.size) stopMonitor();
  if (!item) {
    try {
      [item] = await ext.downloads.search({ id });
    } catch {
      /* 忽略 */
    }
  }
  const patch = { status: 'done', completedAt: Date.now(), error: '' };
  const size = Number(item?.fileSize) || Number(item?.totalBytes) || 0;
  if (size > 0) patch.size = size;
  const record = await patchHistory(id, patch);
  if (!record) return;
  await flashBadge('✓', BADGE_GREEN, 2600);
}

async function markInterrupted(id, errorCode = '') {
  active.delete(id);
  if (!active.size) stopMonitor();
  const cancelled = /cancel/i.test(String(errorCode || ''));
  const message = cancelled ? '已取消' : explainDownloadError(errorCode);
  await patchHistory(id, { status: cancelled ? 'cancelled' : 'error', error: message });
  if (cancelled) {
    if (!active.size) await setBadge('', BADGE_BLUE);
  } else {
    await setBadge('!', BADGE_RED);
    await setTitle(`${DEFAULT_TITLE} — ${message}`);
  }
}

async function reconcile(id) {
  let item = null;
  try {
    [item] = await ext.downloads.search({ id });
  } catch {
    return;
  }
  if (!item) {
    active.delete(id);
    return;
  }
  if (item.state === 'complete') await markComplete(id, item);
  else if (item.state === 'interrupted') await markInterrupted(id, item.error || '');
  else active.set(id, { pct: pctOf(item) });
}

async function restoreActive() {
  const list = await readHistory();
  for (const record of list) {
    if (record?.status !== 'downloading') continue;
    try {
      const [item] = await ext.downloads.search({ id: record.id });
      if (!item) {
        await patchHistory(record.id, { status: 'error', error: '下载记录已失效' });
      } else if (item.state === 'complete') {
        await markComplete(record.id, item);
      } else if (item.state === 'interrupted') {
        await markInterrupted(record.id, item.error || '');
      } else {
        active.set(record.id, { pct: pctOf(item) });
      }
    } catch {
      /* 忽略 */
    }
  }
  if (active.size) startMonitor();
  else if (!flashTimer) await setBadge('', BADGE_BLUE);
}

/* ------------------------------ 启动下载 ------------------------------ */

function toInt(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
}

function sanitizeText(value, max) {
  return String(value ?? '')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

function safeUrl(value, hosts) {
  try {
    const url = new URL(String(value || ''));
    if (url.protocol !== 'https:') return '';
    return hosts.some((host) => url.hostname === host || url.hostname.endsWith(`.${host}`)) ? url.href : '';
  } catch {
    return '';
  }
}

function normalizeMeta(raw) {
  const m = raw && typeof raw === 'object' ? raw : {};
  const screenName = String(m.author || '').replace(/[^A-Za-z0-9_]/g, '').slice(0, 30);
  return {
    tweetId: String(m.tweetId || '').replace(/\D/g, '').slice(0, 25),
    author: screenName || 'x',
    authorName: sanitizeText(m.authorName, 60),
    title: sanitizeText(m.title, 140),
    poster: safeUrl(m.poster, ['twimg.com']),
    tweetUrl: safeUrl(m.tweetUrl, ['x.com', 'twitter.com']),
    index: Math.max(0, Math.min(9, toInt(m.index))),
    totalItems: Math.max(1, Math.min(10, toInt(m.totalItems) || 1)),
    duration: Math.max(0, Number(m.duration) || 0)
  };
}

async function startDownload(payload) {
  const url = String(payload?.url || '');
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error('无效的视频地址');
  }
  if (parsed.protocol !== 'https:' || !VIDEO_HOST_RE.test(parsed.hostname) || !/\.mp4$/i.test(parsed.pathname)) {
    throw new Error('不支持的视频地址');
  }

  const settings = await readSettings();
  const meta = normalizeMeta(payload?.meta);
  const variant = { height: toInt(payload?.height), bitrate: toInt(payload?.bitrate) };
  const qualityLabel = tierLabel(variant);
  const name = buildFileName(meta, settings, variant);
  const subdir = sanitizeSubdir(settings.subdir);
  const filename = `${subdir}/${name}`;

  let id;
  try {
    id = await ext.downloads.download({
      url,
      filename,
      saveAs: Boolean(settings.saveAs),
      conflictAction: 'uniquify'
    });
  } catch (err) {
    const message = String(err?.message || err || '');
    if (/cancel/i.test(message)) throw new Error('已取消保存');
    throw new Error(`无法开始下载：${message || '未知错误'}`);
  }
  if (typeof id !== 'number') throw new Error('无法开始下载');

  const record = {
    id,
    tweetId: meta.tweetId,
    author: meta.author,
    authorName: meta.authorName,
    title: meta.title,
    poster: meta.poster,
    tweetUrl: meta.tweetUrl,
    index: meta.index,
    totalItems: meta.totalItems,
    duration: meta.duration,
    url,
    height: variant.height,
    bitrate: variant.bitrate,
    qualityLabel,
    fileName: name,
    path: filename,
    createdAt: Date.now(),
    status: 'downloading',
    error: '',
    size: estimateBytes(variant, meta.duration)
  };

  active.set(id, { pct: 0 });
  await addHistory(record);
  await reconcile(id);
  if (active.has(id)) startMonitor();
  return { id, record };
}

/* ------------------------------ 事件监听 ------------------------------ */

ext.downloads.onChanged.addListener((delta) => {
  const state = delta?.state?.current;
  if (!state) return;
  handleChanged(delta.id, state, delta.error?.current || '').catch(() => {});
});

async function handleChanged(id, state, errorCode) {
  let record = (await readHistory()).find((r) => r.id === id);
  if (!record) {
    // 极小的文件可能在记录写入前就完成，稍等后重试一次
    await sleep(250);
    record = (await readHistory()).find((r) => r.id === id);
  }
  if (!record) return;
  if (state === 'complete' && record.status !== 'done') await markComplete(id);
  else if (state === 'interrupted' && record.status === 'downloading') await markInterrupted(id, errorCode);
}

ext.downloads.onErased.addListener((id) => {
  if (active.delete(id) && !active.size) {
    stopMonitor();
    setBadge('', BADGE_BLUE);
  }
});

ext.contextMenus.onClicked.addListener((info, tab) => {
  let raw = '';
  if (info.menuItemId === MENU_LINK) raw = info.linkUrl || '';
  else if (info.menuItemId === MENU_PAGE) raw = info.pageUrl || tab?.url || '';
  if (!raw) return;
  quickDownload(raw).catch(() => {});
});

async function quickDownload(rawUrl) {
  try {
    await setBadge('…', BADGE_BLUE);
    const media = await resolveTweet(rawUrl);
    const settings = await readSettings();
    const item = media.items[0];
    const variant = item.variants[pickDefault(item.variants, settings.quality)] || item.variants[0];
    if (!variant) throw new Error('没有可用的清晰度');
    await startDownload({
      url: variant.url,
      height: variant.height,
      bitrate: variant.bitrate,
      meta: {
        tweetId: media.tweetId,
        author: media.author.screenName,
        authorName: media.author.name,
        title: media.text,
        poster: item.poster,
        tweetUrl: media.tweetUrl,
        index: item.index,
        totalItems: media.items.length,
        duration: item.duration
      }
    });
  } catch (err) {
    await setBadge('!', BADGE_RED);
    await setTitle(`${DEFAULT_TITLE} — ${err?.message || '下载失败'}`);
  }
}

/* ------------------------------ 消息接口 ------------------------------ */

async function handleMessage(message) {
  switch (message.type) {
    case 'xvd:download':
      return startDownload(message.payload);
    case 'xvd:cancel': {
      const id = Number(message.id);
      if (!Number.isFinite(id)) throw new Error('无效的下载任务');
      await ext.downloads.cancel(id);
      return {};
    }
    case 'xvd:history':
      return { records: await readHistory() };
    case 'xvd:clear-history': {
      await clearHistory();
      return { records: await readHistory() };
    }
    case 'xvd:reveal': {
      const id = Number(message.id);
      if (Number.isFinite(id) && typeof ext.downloads.show === 'function') {
        try {
          await ext.downloads.show(id);
          return {};
        } catch {
          /* 尝试打开默认下载目录 */
        }
      }
      if (typeof ext.downloads.showDefaultFolder === 'function') {
        try {
          await ext.downloads.showDefaultFolder();
          return {};
        } catch {
          /* 无法打开 */
        }
      }
      throw new Error('无法打开文件夹');
    }
    case 'xvd:popup-open': {
      if (!active.size) {
        if (flashTimer) {
          clearTimeout(flashTimer);
          flashTimer = null;
        }
        await setBadge('', BADGE_BLUE);
        await setTitle(DEFAULT_TITLE);
      }
      return { active: active.size };
    }
    default:
      throw new Error('未知操作');
  }
}

ext.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message.type !== 'string' || !message.type.startsWith('xvd:')) return undefined;
  handleMessage(message).then(
    (data) => sendResponse({ ok: true, ...(data || {}) }),
    (err) => sendResponse({ ok: false, error: err?.message || '操作失败', code: err?.code || '' })
  );
  return true;
});

ext.runtime.onInstalled.addListener(() => {
  ensureMenus();
  restoreActive().catch(() => {});
});

// Service Worker / 事件页每次启动时恢复未完成的下载状态
restoreActive().catch(() => {});
