/**
 * 浏览器扩展 API 兼容层：Firefox 暴露 browser.*，Chrome 暴露 chrome.*。
 * 两边的 MV3 API 都支持 Promise，因此统一使用 ext.*。
 */
export const ext = globalThis.browser ?? globalThis.chrome;

/** Firefox 独有 browser 命名空间（Chrome 没有） */
export const isFirefox = typeof globalThis.browser !== 'undefined';

/** 需要访问的站点（用于权限检查与申请） */
export const HOST_ORIGINS = [
  'https://api.fxtwitter.com/*',
  'https://api.vxtwitter.com/*',
  'https://cdn.syndication.twimg.com/*',
  'https://video.twimg.com/*',
  'https://pbs.twimg.com/*',
  'https://x.com/*',
  'https://twitter.com/*',
  'https://t.co/*'
];

export async function openOptions() {
  try {
    await ext.runtime.openOptionsPage();
  } catch {
    try {
      await ext.tabs.create({ url: ext.runtime.getURL('src/options/options.html') });
    } catch {
      /* 忽略 */
    }
  }
}
