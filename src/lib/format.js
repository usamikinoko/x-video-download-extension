const pad = (n) => String(n).padStart(2, '0');

export function stamp(date = new Date()) {
  return (
    pad(date.getFullYear() % 100) +
    pad(date.getMonth() + 1) +
    pad(date.getDate()) +
    pad(date.getHours()) +
    pad(date.getMinutes()) +
    pad(date.getSeconds())
  );
}

export function bytes(n, digits = 1) {
  if (!Number.isFinite(n) || n < 0) return '—';
  if (n < 1024) return `${Math.round(n)} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = n / 1024;
  let i = 0;
  while (value >= 1024 && i < units.length - 1) {
    value /= 1024;
    i += 1;
  }
  return `${value >= 100 ? Math.round(value) : value.toFixed(digits)} ${units[i]}`;
}

export function clock(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '—';
  const total = Math.round(seconds);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return m > 59 ? `${Math.floor(m / 60)}:${pad(m % 60)}:${pad(s)}` : `${m}:${pad(s)}`;
}

export function timeAgo(timestamp, now = Date.now()) {
  const diff = Math.max(0, now - Number(timestamp || 0));
  if (!timestamp) return '';
  const sec = Math.floor(diff / 1000);
  if (sec < 60) return '刚刚';
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min} 分钟前`;
  const hour = Math.floor(min / 60);
  if (hour < 24) return `${hour} 小时前`;
  const day = Math.floor(hour / 24);
  if (day < 7) return `${day} 天前`;
  const d = new Date(timestamp);
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}

/** 清晰度名称，例如 1080p / 450k / 视频 */
export function tierLabel(variant = {}) {
  if (variant?.height > 0) return `${Math.round(variant.height)}p`;
  if (variant?.bitrate > 0) return `${Math.round(variant.bitrate / 1000)}k`;
  return '视频';
}

/** 按 bitrate × 时长估算体积（字节），无法估算返回 0 */
export function estimateBytes(variant = {}, duration = 0) {
  const bitrate = Number(variant?.bitrate) || 0;
  const sec = Number(duration) || 0;
  if (!(bitrate > 0 && sec > 0)) return 0;
  return (bitrate * sec) / 8;
}

/** 清洗单个路径片段（文件名 / 目录名） */
export function sanitizePart(value, max = 120) {
  return String(value ?? '')
    .replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, '')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s]+|[.\s]+$/g, '')
    .slice(0, max)
    .trim();
}

/** 清洗下载子目录：允许 a/b 形式，禁止 .. 与非法字符 */
export function sanitizeSubdir(value, fallback = 'x-downloads') {
  const raw = String(value ?? '').replace(/\\/g, '/').trim();
  const parts = raw
    .split('/')
    .map((part) => part.trim())
    .filter((part) => part && part !== '.' && part !== '..')
    .map((part) => sanitizePart(part, 40))
    .filter(Boolean);
  const joined = parts.join('/').slice(0, 80);
  return joined || fallback;
}

/** 根据设置生成下载文件名（不含目录） */
export function buildFileName(meta = {}, settings = {}, variant = {}) {
  const quality = tierLabel(variant);
  const id = String(meta.tweetId ?? '').replace(/\D/g, '').slice(0, 25) || 'unknown';
  const author = sanitizePart(meta.author || '', 30) || 'x';
  const suffix = Number(meta.totalItems) > 1 ? `_${Number(meta.index || 0) + 1}` : '';
  const style = settings?.nameStyle || 'title';
  let base;
  if (style === 'id') base = `x_${id}_${quality}${suffix}`;
  else if (style === 'stamp') base = `x-video_${stamp()}_${quality}${suffix}`;
  else base = `${author}_${id}_${quality}${suffix}`;
  return `${sanitizePart(base, 120)}.mp4`;
}

/** 下载中断错误码 → 中文提示 */
export function explainDownloadError(code) {
  const key = String(code || '').toUpperCase();
  const table = {
    USER_CANCELED: '已取消',
    NETWORK_FAILED: '网络错误',
    NETWORK_TIMEOUT: '网络超时',
    NETWORK_DISCONNECTED: '网络已断开',
    NETWORK_SERVER_DOWN: '服务器不可用',
    NETWORK_INVALID_REQUEST: '请求无效',
    SERVER_FAILED: '服务器错误',
    SERVER_NO_RANGE: '服务器不支持断点续传',
    SERVER_BAD_CONTENT: '视频资源不可用',
    SERVER_UNAUTHORIZED: '没有访问权限',
    SERVER_CERT_PROBLEM: '证书错误',
    SERVER_FORBIDDEN: '资源被拒绝访问',
    SERVER_UNREACHABLE: '无法连接服务器',
    SERVER_CONTENT_LENGTH_MISMATCH: '文件大小不一致',
    SERVER_CROSS_ORIGIN_REDIRECT: '服务器重定向异常',
    FILE_NO_SPACE: '磁盘空间不足',
    FILE_ACCESS_DENIED: '没有写入权限',
    FILE_NAME_TOO_LONG: '文件名过长',
    FILE_TOO_LARGE: '文件过大',
    FILE_FAILED: '文件写入失败',
    FILE_TRANSIENT_ERROR: '临时写入错误',
    FILE_HASH_MISMATCH: '文件校验失败',
    USER_SHUTDOWN: '浏览器已关闭',
    CRASH: '下载进程崩溃'
  };
  if (table[key]) return table[key];
  const text = String(code || '').trim();
  if (!text) return '下载中断';
  const lower = text.toLowerCase();
  if (lower.includes('cancel')) return '已取消';
  if (lower.includes('timeout') || lower.includes('timed out')) return '网络超时';
  if (lower.includes('network') || lower.includes('connection') || lower.includes('reset') || lower.includes('refused')) {
    return '网络错误';
  }
  if (lower.includes('space') || lower.includes('disk full')) return '磁盘空间不足';
  if (lower.includes('access') || lower.includes('permission') || lower.includes('denied')) return '没有写入权限';
  if (lower.includes('forbidden')) return '资源被拒绝访问';
  if (lower.includes('not found')) return '视频资源不可用';
  if (!/^[A-Z_0-9]+$/.test(text)) return text.slice(0, 40);
  return '下载中断';
}
