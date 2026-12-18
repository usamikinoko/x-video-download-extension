import { ext, HOST_ORIGINS } from '../lib/browser.js';
import { readSettings, writeSettings, applyTheme } from '../lib/settings.js';
import { buildFileName, sanitizeSubdir } from '../lib/format.js';
import { initTooltips } from '../lib/tooltip.js';

const $ = (id) => document.getElementById(id);
const SAMPLE_META = { tweetId: '1234567890123456789', author: 'x_user', index: 0, totalItems: 1 };

let settings = null;
let toastTimer = null;

function toast(text, kind = '') {
  if (!text) return;
  if (toastTimer) clearTimeout(toastTimer);
  const el = $('toast');
  el.textContent = text;
  el.className = `toast show${kind === 'err' ? ' err' : ''}`;
  toastTimer = setTimeout(() => {
    el.className = 'toast';
    toastTimer = null;
  }, 1800);
}

async function save(patch, { silent = false } = {}) {
  settings = await writeSettings(patch);
  render();
  if (!silent) toast('已保存');
}

function updatePreview() {
  const subdir = sanitizeSubdir($('subdir').value, settings.subdir);
  const name = buildFileName(SAMPLE_META, settings, { height: 720 });
  $('name-preview').textContent = `下载 / ${subdir} / ${name}`;
}

function render() {
  applyTheme(settings.theme);

  for (const btn of $('quality-seg').querySelectorAll('button')) {
    btn.setAttribute('aria-checked', String(Number(btn.dataset.value) === settings.quality));
  }

  for (const btn of $('name-styles').querySelectorAll('button')) {
    btn.setAttribute('aria-checked', String(btn.dataset.value === settings.nameStyle));
  }

  for (const btn of $('theme-seg').querySelectorAll('button')) {
    btn.setAttribute('aria-checked', String(btn.dataset.value === settings.theme));
  }

  $('autoAnalyze').checked = settings.autoAnalyze;
  $('saveAs').checked = settings.saveAs;
  if (document.activeElement !== $('subdir')) $('subdir').value = settings.subdir;

  updatePreview();
}

function bindSegmented(id, onPick) {
  $(id).addEventListener('click', (event) => {
    const btn = event.target.closest('button[data-value]');
    if (!btn) return;
    onPick(btn.dataset.value);
  });
}

async function refreshPermissions() {
  const text = $('perm-text');
  const grant = $('grant-perm');
  let granted = true;
  try {
    granted = await ext.permissions.contains({ origins: HOST_ORIGINS });
  } catch {
    granted = true;
  }
  if (granted) {
    text.textContent = '已授权';
    text.className = 'status ok';
    grant.hidden = true;
  } else {
    text.textContent = '未授权';
    text.className = 'status warn';
    grant.hidden = false;
  }
}

async function refreshHistory() {
  const text = $('history-text');
  try {
    const res = await ext.runtime.sendMessage({ type: 'xvd:history' });
    const list = res?.ok && Array.isArray(res.records) ? res.records : [];
    text.textContent = list.length ? `已保存 ${list.length} 条下载记录` : '暂无记录';
    $('clear-history').disabled = !list.length;
  } catch {
    text.textContent = '暂无记录';
  }
}

function bindEvents() {
  bindSegmented('quality-seg', (value) => save({ quality: Number(value) }));
  bindSegmented('name-styles', (value) => save({ nameStyle: value }));
  bindSegmented('theme-seg', (value) => save({ theme: value }));

  $('autoAnalyze').addEventListener('change', (event) => save({ autoAnalyze: event.target.checked }));
  $('saveAs').addEventListener('change', (event) => save({ saveAs: event.target.checked }));

  const subdir = $('subdir');
  subdir.addEventListener('input', updatePreview);
  const commitSubdir = () => {
    const clean = sanitizeSubdir(subdir.value, settings.subdir);
    subdir.value = clean;
    if (clean !== settings.subdir) save({ subdir: clean });
    else updatePreview();
  };
  subdir.addEventListener('change', commitSubdir);
  subdir.addEventListener('blur', commitSubdir);
  subdir.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      subdir.blur();
    }
  });

  $('grant-perm').addEventListener('click', async () => {
    try {
      const ok = await ext.permissions.request({ origins: HOST_ORIGINS });
      if (ok) toast('已获得站点访问权限');
      else toast('未获得授权', 'err');
    } catch {
      toast('授权失败，请在浏览器扩展管理中开启站点访问权限', 'err');
    }
    refreshPermissions();
  });

  $('clear-history').addEventListener('click', async () => {
    try {
      const res = await ext.runtime.sendMessage({ type: 'xvd:clear-history' });
      if (res?.ok) {
        toast('已清空下载记录');
        refreshHistory();
      }
    } catch {
      toast('清空失败', 'err');
    }
  });
}

async function init() {
  initTooltips();
  settings = await readSettings();
  const version = ext.runtime.getManifest().version;
  $('version').textContent = `v${version}`;
  bindEvents();
  render();
  refreshPermissions();
  refreshHistory();
}

init().catch(() => {});
