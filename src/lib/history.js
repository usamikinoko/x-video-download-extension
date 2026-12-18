import { ext } from './browser.js';

const KEY = 'xvd:history';
/** 本地最多保留的历史记录条数 */
export const HISTORY_MAX = 30;
/** 弹窗「最近下载」最多展示的条数 */
export const HISTORY_VISIBLE = 5;
const MAX = HISTORY_MAX;

function trim(list) {
  const active = list.filter((r) => r && r.status === 'downloading');
  const rest = list.filter((r) => r && r.status !== 'downloading').slice(0, Math.max(0, MAX - active.length));
  return [...active, ...rest].slice(0, Math.max(MAX, active.length));
}

export async function readHistory() {
  try {
    const bag = await ext.storage.local.get(KEY);
    const list = bag?.[KEY];
    return Array.isArray(list) ? list.filter((r) => r && typeof r === 'object') : [];
  } catch {
    return [];
  }
}

async function writeHistory(list) {
  const trimmed = trim(list);
  await ext.storage.local.set({ [KEY]: trimmed });
  return trimmed;
}

export async function addHistory(record) {
  const list = await readHistory();
  const next = [record, ...list.filter((r) => r.id !== record.id)];
  return writeHistory(next);
}

export async function patchHistory(id, patch) {
  const list = await readHistory();
  const index = list.findIndex((r) => r.id === id);
  if (index < 0) return null;
  list[index] = { ...list[index], ...patch };
  await writeHistory(list);
  return list[index];
}

export async function clearHistory() {
  const list = await readHistory();
  const active = list.filter((r) => r.status === 'downloading');
  await writeHistory(active);
  return active;
}
