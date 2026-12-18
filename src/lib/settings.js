import { ext } from './browser.js';
import { sanitizeSubdir } from './format.js';

const KEY = 'settings';

export const DEFAULTS = Object.freeze({
  quality: 0,
  subdir: 'x-downloads',
  nameStyle: 'title',
  saveAs: false,
  autoAnalyze: true,
  theme: 'system'
});

export const QUALITY_VALUES = [0, 1080, 720, 480, 360];
export const NAME_STYLES = ['title', 'id', 'stamp'];
export const THEMES = ['system', 'light', 'dark'];

export function normalizeSettings(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const quality = Number(source.quality);
  return {
    quality: QUALITY_VALUES.includes(quality) ? quality : DEFAULTS.quality,
    subdir: sanitizeSubdir(source.subdir, DEFAULTS.subdir),
    nameStyle: NAME_STYLES.includes(source.nameStyle) ? source.nameStyle : DEFAULTS.nameStyle,
    saveAs: Boolean(source.saveAs),
    autoAnalyze: source.autoAnalyze !== false,
    theme: THEMES.includes(source.theme) ? source.theme : DEFAULTS.theme
  };
}

export async function readSettings() {
  try {
    const bag = await ext.storage.local.get(KEY);
    return normalizeSettings(bag?.[KEY]);
  } catch {
    return { ...DEFAULTS };
  }
}

let writeChain = Promise.resolve();

/** 串行写入，避免连续快速修改设置时后一次读取到旧值覆盖前一次 */
export function writeSettings(patch) {
  const task = writeChain.then(async () => {
    const current = await readSettings();
    const next = normalizeSettings({ ...current, ...patch });
    await ext.storage.local.set({ [KEY]: next });
    return next;
  });
  writeChain = task.catch(() => {});
  return task;
}

let activeQuery = null;
let activeHandler = null;

/**
 * 应用主题：'light' | 'dark' | 'system'
 * 未加载设置前由 CSS 的 prefers-color-scheme 兜底，加载后写入 data-theme 覆盖。
 */
export function applyTheme(theme = 'system') {
  if (typeof document === 'undefined') return;
  if (activeHandler && activeQuery) {
    try {
      activeQuery.removeEventListener?.('change', activeHandler);
    } catch {
      /* 忽略 */
    }
    activeQuery = null;
    activeHandler = null;
  }
  const root = document.documentElement;
  if (theme === 'light' || theme === 'dark') {
    root.dataset.theme = theme;
    return;
  }
  const mq = window.matchMedia('(prefers-color-scheme: dark)');
  const update = () => {
    root.dataset.theme = mq.matches ? 'dark' : 'light';
  };
  update();
  activeQuery = mq;
  activeHandler = update;
  if (mq.addEventListener) mq.addEventListener('change', update);
  else if (mq.addListener) mq.addListener(update);
}
