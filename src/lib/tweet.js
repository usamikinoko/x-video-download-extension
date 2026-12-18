/**
 * 推文链接解析与视频信息获取。
 * 解析源优先级：fxtwitter（信息最全）→ syndication（官方公开接口）→ vxtwitter（兜底）。
 */

const STATUS_RE = /(?:status|statuses)\/(\d{5,25})/i;
const ID_RE = /^\d{5,25}$/;
const SHORT_RE = /https?:\/\/t\.co\/[A-Za-z0-9]+/i;
const URL_RE = /https?:\/\/[^\s<>"']+/gi;
const SIZE_RE = /\/(\d{2,4})x(\d{2,4})\//;
const DIRECT_VIDEO_RE = /^https:\/\/video\.twimg\.com\/[^\s]+\.mp4(?:\?[^\s]*)?$/i;
const API_TIMEOUT = 9000;
export const PROVIDER_NAMES = ['fxtwitter', 'syndication', 'vxtwitter'];

export class ResolveError extends Error {
  constructor(message, code = 'ERROR') {
    super(message);
    this.name = 'ResolveError';
    this.code = code;
  }
}

function timeoutSignal(ms = API_TIMEOUT) {
  try {
    return AbortSignal.timeout(ms);
  } catch {
    return undefined;
  }
}

/** 合并超时信号与外部取消信号 */
function requestSignal(ms, external) {
  const timeout = timeoutSignal(ms);
  if (!external) return timeout;
  if (!timeout) return external;
  try {
    if (typeof AbortSignal.any === 'function') return AbortSignal.any([timeout, external]);
  } catch {
    /* 回退到仅超时 */
  }
  return timeout;
}

function aborted() {
  return new ResolveError('已取消解析', 'ABORTED');
}

/** 是否为可跳过解析直接下载的视频直链 */
export function isDirectVideoUrl(input) {
  return DIRECT_VIDEO_RE.test(String(input ?? '').trim());
}

/** 把 video.twimg.com 视频直链包装成与解析结果一致的结构（解析服务不可用时的兜底） */
export function fromDirectVideoUrl(input) {
  const raw = String(input ?? '').trim();
  if (!isDirectVideoUrl(raw)) return null;
  let pathname = '';
  try {
    pathname = new URL(raw).pathname;
  } catch {
    return null;
  }
  const hit = raw.match(SIZE_RE);
  const width = hit ? Number(hit[1]) : 0;
  const height = hit ? Number(hit[2]) : 0;
  const file = pathname.split('/').filter(Boolean).pop() || 'video.mp4';
  return {
    id: '',
    tweetId: '',
    tweetUrl: '',
    direct: true,
    author: { name: '视频直链', screenName: '', avatar: '' },
    text: file,
    items: [makeItem(0, { kind: 'video', poster: '', duration: 0, width, height, variants: [{ url: raw, bitrate: 0, width, height }] })]
  };
}

/** 从任意文本中提取推文 ID（不抛错） */
export function extractTweetId(input) {
  const raw = String(input ?? '').trim();
  if (!raw) return '';
  if (ID_RE.test(raw)) return raw;
  const hits = raw.match(new RegExp(STATUS_RE.source, 'gi')) || [];
  for (const hit of hits) {
    const m = hit.match(STATUS_RE);
    if (m) return m[1];
  }
  const urls = raw.match(new RegExp(URL_RE.source, 'gi')) || [];
  for (const url of urls) {
    const m = url.match(STATUS_RE);
    if (m) return m[1];
  }
  return '';
}

async function expandShort(url, fetchImpl = fetch, signal) {
  for (const method of ['HEAD', 'GET']) {
    if (signal?.aborted) throw aborted();
    try {
      const res = await fetchImpl(url, {
        method,
        redirect: 'follow',
        credentials: 'omit',
        signal: requestSignal(API_TIMEOUT, signal)
      });
      if (res?.url) return res.url;
    } catch {
      /* 尝试下一种方法 */
    }
  }
  return '';
}

/** 把用户输入（链接 / 分享文本 / 纯 ID / t.co 短链）解析为推文 ID */
export async function parseTweetId(input, { fetchImpl = fetch, signal } = {}) {
  const raw = String(input ?? '').trim();
  if (!raw) throw new ResolveError('请先粘贴推文链接', 'EMPTY');
  const direct = extractTweetId(raw);
  if (direct) return direct;
  const short = raw.match(SHORT_RE);
  if (short) {
    const expanded = await expandShort(short[0], fetchImpl, signal);
    if (signal?.aborted) throw aborted();
    const id = extractTweetId(expanded);
    if (id) return id;
    throw new ResolveError('短链接展开失败，请直接粘贴推文链接', 'BAD_URL');
  }
  throw new ResolveError('无法识别链接，请粘贴 x.com 或 twitter.com 的推文链接', 'BAD_URL');
}

/** 推文 ID → syndication token（与 react-tweet 相同的公开算法） */
export function syndicationToken(id) {
  return ((Number(id) / 1e15) * Math.PI).toString(36).replace(/(0+|\.)/g, '');
}

/** 规范化视频变体列表：只保留 mp4，解析分辨率与码率，去重并排序（清晰度从高到低） */
export function variantsOf(list, fallback = {}) {
  const seen = new Set();
  const out = [];
  for (const item of Array.isArray(list) ? list : []) {
    const url = String(item?.url || '');
    const type = String(item?.content_type || '');
    if (!/^https:\/\//i.test(url)) continue;
    if (type && !type.includes('mp4') && !/\.mp4(\?|$)/i.test(url)) continue;
    if (!/\.mp4(\?|$)/i.test(url)) continue;
    if (seen.has(url)) continue;
    seen.add(url);
    const hit = url.match(SIZE_RE);
    const width = hit ? Number(hit[1]) : Number(item?.width) || Number(fallback.width) || 0;
    const height = hit ? Number(hit[2]) : Number(item?.height) || Number(fallback.height) || 0;
    const bitrate = Number(item?.bitrate) || 0;
    out.push({ url, bitrate, width, height });
  }
  return dedupeVariants(out);
}

function dedupeVariants(list) {
  const best = new Map();
  for (const variant of list) {
    const key = variant.height ? `h${variant.height}` : variant.bitrate ? `b${variant.bitrate}` : variant.url;
    const prev = best.get(key);
    if (!prev || variant.bitrate > prev.bitrate) best.set(key, variant);
  }
  return [...best.values()].sort((a, b) => b.height - a.height || b.bitrate - a.bitrate);
}

/** 按设置的质量上限选默认档位（0 = 最佳）；都超上限时选最低档 */
export function pickDefault(variants, limit = 0) {
  if (!Array.isArray(variants) || !variants.length) return 0;
  if (!limit) return 0;
  const hit = variants.findIndex((variant) => variant.height > 0 && variant.height <= limit);
  return hit >= 0 ? hit : variants.length - 1;
}

function makeItem(index, { kind = 'video', poster = '', duration = 0, width = 0, height = 0, variants = [] }) {
  return {
    index,
    kind: kind === 'gif' ? 'gif' : 'video',
    poster: /^https?:\/\//i.test(poster) ? poster : '',
    duration: Number(duration) || 0,
    width: Number(width) || 0,
    height: Number(height) || 0,
    variants
  };
}

/* ------------------------------ 各解析源 ------------------------------ */

export function fromFxTwitter(json, id) {
  const tweet = json?.tweet;
  if (!tweet || typeof tweet !== 'object') return null;
  const author = tweet.author || {};
  const videos = Array.isArray(tweet.media?.videos) ? tweet.media.videos : [];
  const all = Array.isArray(tweet.media?.all)
    ? tweet.media.all.filter((m) => m?.type === 'video' || m?.type === 'gif')
    : [];
  const source = videos.length ? videos : all;
  const items = [];
  for (const media of source) {
    if (!media || typeof media !== 'object') continue;
    const variants = variantsOf(media.variants, media);
    if (!variants.length) continue;
    items.push(
      makeItem(items.length, {
        kind: media.type === 'gif' ? 'gif' : 'video',
        poster: media.thumbnail_url || media.poster || '',
        duration: media.duration || 0,
        width: media.width || 0,
        height: media.height || 0,
        variants
      })
    );
  }
  if (!items.length) return null;
  return {
    id,
    tweetId: id,
    tweetUrl: /^https?:\/\//i.test(tweet.url || '') ? tweet.url : `https://x.com/i/status/${id}`,
    author: {
      name: String(author.name || ''),
      screenName: String(author.screen_name || ''),
      avatar: /^https?:\/\//i.test(author.avatar_url || '') ? author.avatar_url : ''
    },
    text: String(tweet.text || ''),
    items
  };
}

export function fromVxTwitter(json, id) {
  if (!json || typeof json !== 'object') return null;
  const list = Array.isArray(json.media_extended) ? json.media_extended : [];
  const items = [];
  for (const media of list) {
    if (!media || !['video', 'gif'].includes(media.type)) continue;
    const variants = variantsOf(
      [{ url: media.url, content_type: 'video/mp4', bitrate: 0 }],
      media.size || {}
    );
    if (!variants.length) continue;
    items.push(
      makeItem(items.length, {
        kind: media.type === 'gif' ? 'gif' : 'video',
        poster: media.thumbnail_url || '',
        duration: (Number(media.duration_millis) || 0) / 1000,
        width: media.size?.width || 0,
        height: media.size?.height || 0,
        variants
      })
    );
  }
  if (!items.length) return null;
  const screenName = String(json.user_screen_name || '');
  return {
    id,
    tweetId: id,
    tweetUrl: /^https?:\/\//i.test(json.tweetURL || '')
      ? json.tweetURL
      : `https://x.com/${screenName || 'i'}/status/${id}`,
    author: {
      name: String(json.user_name || ''),
      screenName,
      avatar: /^https?:\/\//i.test(json.user_profile_image_url || '') ? json.user_profile_image_url : ''
    },
    text: String(json.text || ''),
    items
  };
}

export function fromSyndication(json, id) {
  if (!json || typeof json !== 'object') return null;
  const details = Array.isArray(json.mediaDetails) ? json.mediaDetails : [];
  let source = details.filter((m) => m?.video_info?.variants?.length);
  if (!source.length && json.video?.variants?.length) {
    source = [
      {
        type: json.video.type || 'video',
        media_url_https: json.video.poster || json.video.thumbnail_url || '',
        video_info: json.video
      }
    ];
  }
  const items = [];
  for (const media of source) {
    const variants = variantsOf(media.video_info?.variants, media.video_info || {});
    if (!variants.length) continue;
    items.push(
      makeItem(items.length, {
        kind: media.type === 'animated_gif' || media.type === 'gif' ? 'gif' : 'video',
        poster: media.media_url_https || '',
        duration: (Number(media.video_info?.duration_millis) || 0) / 1000,
        width: 0,
        height: 0,
        variants
      })
    );
  }
  if (!items.length) return null;
  const user = json.user || {};
  const screenName = String(user.screen_name || '');
  return {
    id,
    tweetId: id,
    tweetUrl: `https://x.com/${screenName || 'i'}/status/${id}`,
    author: {
      name: String(user.name || ''),
      screenName,
      avatar: /^https?:\/\//i.test(user.profile_image_url_https || '') ? user.profile_image_url_https : ''
    },
    text: String(json.text || ''),
    items
  };
}

/* ------------------------------ 请求与编排 ------------------------------ */

async function getJson(url, fetchImpl, { missingStatuses = [], htmlMissing = false, signal } = {}) {
  let res;
  try {
    res = await fetchImpl(url, {
      headers: { accept: 'application/json' },
      credentials: 'omit',
      cache: 'no-store',
      signal: requestSignal(API_TIMEOUT, signal)
    });
  } catch {
    if (signal?.aborted) throw aborted();
    throw new ResolveError('网络请求失败', 'NETWORK');
  }
  if (res.status === 404 || missingStatuses.includes(res.status)) {
    throw new ResolveError('推文不存在', 'NOT_FOUND');
  }
  if (!res.ok) throw new ResolveError(`解析服务返回 ${res.status}`, 'HTTP');
  const type = String(res.headers?.get?.('content-type') || '');
  try {
    if (typeof res.text === 'function') {
      const raw = await res.text();
      try {
        const json = JSON.parse(raw);
        if (!json || typeof json !== 'object') throw new Error('bad json');
        return json;
      } catch {
        // vxTwitter 对不存在的推文会返回 200 的 HTML 首页
        if (htmlMissing && (/text\/html/i.test(type) || /^\s*</.test(raw))) {
          throw new ResolveError('推文不存在', 'NOT_FOUND');
        }
        throw new ResolveError('解析服务响应异常', 'HTTP');
      }
    }
    const json = await res.json();
    if (!json || typeof json !== 'object') throw new Error('bad json');
    return json;
  } catch (err) {
    if (err instanceof ResolveError) throw err;
    if (signal?.aborted) throw aborted();
    throw new ResolveError('解析服务响应异常', 'HTTP');
  }
}

export async function resolveTweet(input, options = {}) {
  const fetchImpl = options.fetchImpl || fetch;
  const signal = options.signal;
  const notify = typeof options.onProgress === 'function' ? options.onProgress : () => {};
  const emit = (event) => {
    try {
      notify(event);
    } catch {
      /* 进度回调异常不影响解析 */
    }
  };

  emit({ phase: 'parse' });
  if (isDirectVideoUrl(input)) {
    const media = fromDirectVideoUrl(input);
    if (media) {
      emit({ phase: 'direct' });
      emit({ phase: 'done', provider: 'direct', index: 0 });
      return media;
    }
  }

  const id = await parseTweetId(input, { fetchImpl, signal });
  emit({ phase: 'parsed', tweetId: id });

  const providers = [
    {
      name: 'fxtwitter',
      run: async () => fromFxTwitter(await getJson(`https://api.fxtwitter.com/i/status/${id}`, fetchImpl, { signal }), id)
    },
    {
      name: 'syndication',
      run: async () =>
        fromSyndication(
          await getJson(
            `https://cdn.syndication.twimg.com/tweet-result?id=${id}&lang=en&token=${syndicationToken(id)}`,
            fetchImpl,
            { missingStatuses: [400], signal }
          ),
          id
        )
    },
    {
      name: 'vxtwitter',
      run: async () =>
        fromVxTwitter(await getJson(`https://api.vxtwitter.com/i/status/${id}`, fetchImpl, { htmlMissing: true, signal }), id)
    }
  ];

  let anyValid = false;
  let anyNotFound = false;
  let anyHttpError = false;
  for (let index = 0; index < providers.length; index += 1) {
    if (signal?.aborted) throw aborted();
    const provider = providers[index];
    emit({ phase: 'provider', provider: provider.name, index, attempt: index + 1, total: providers.length });
    try {
      const media = await provider.run();
      anyValid = true; // 拿到了合法的 JSON 响应：推文存在，只是没有可解析的媒体
      if (media && media.items?.length) {
        emit({ phase: 'done', provider: provider.name, index });
        return media;
      }
      emit({ phase: 'empty', provider: provider.name, index });
    } catch (err) {
      if (err?.code === 'ABORTED' || signal?.aborted) throw aborted();
      if (err?.code === 'NOT_FOUND') anyNotFound = true;
      else if (err?.code === 'HTTP') anyHttpError = true;
      emit({
        phase: 'fallback',
        provider: provider.name,
        index,
        code: err?.code || 'NETWORK',
        next: providers[index + 1]?.name || '',
        total: providers.length
      });
    }
  }
  if (anyValid) throw new ResolveError('这条推文里没有可下载的视频', 'NO_MEDIA');
  if (anyNotFound) throw new ResolveError('推文不存在、受保护或已被删除', 'NOT_FOUND');
  if (anyHttpError) throw new ResolveError('解析服务暂时不可用，请稍后重试', 'HTTP');
  throw new ResolveError('无法连接解析服务，请检查网络或代理后重试', 'NETWORK');
}
