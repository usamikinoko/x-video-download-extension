import test from 'node:test';
import assert from 'node:assert/strict';

import {
  bytes,
  clock,
  timeAgo,
  tierLabel,
  estimateBytes,
  sanitizePart,
  sanitizeSubdir,
  buildFileName,
  explainDownloadError
} from '../src/lib/format.js';
import {
  extractTweetId,
  parseTweetId,
  syndicationToken,
  variantsOf,
  pickDefault,
  fromFxTwitter,
  fromVxTwitter,
  fromSyndication,
  isDirectVideoUrl,
  fromDirectVideoUrl,
  resolveTweet
} from '../src/lib/tweet.js';
import { normalizeSettings, DEFAULTS } from '../src/lib/settings.js';

const TWEET_URL = 'https://x.com/kogurugamesbrog/status/2132398527112491358/video/1';

const fxFixture = {
  code: 200,
  message: 'OK',
  tweet: {
    url: 'https://x.com/kogurugamesbrog/status/2132398527112491358',
    id: '2132398527112491358',
    text: '久々コンボ！\n#スト6 #sf6_aki',
    author: {
      name: 'こぐる@A.K.I.使い',
      screen_name: 'kogurugamesbrog',
      avatar_url: 'https://pbs.twimg.com/profile_images/1/a.jpg'
    },
    media: {
      videos: [
        {
          type: 'video',
          width: 1280,
          height: 720,
          duration: 11.61,
          thumbnail_url: 'https://pbs.twimg.com/amplify_video_thumb/1/img/x.jpg',
          variants: [
            { content_type: 'application/x-mpegURL', bitrate: 0, url: 'https://video.twimg.com/pl/abc.m3u8?tag=29' },
            { content_type: 'video/mp4', bitrate: 256000, url: 'https://video.twimg.com/vid/avc1/480x270/a.mp4?tag=29' },
            { content_type: 'video/mp4', bitrate: 832000, url: 'https://video.twimg.com/vid/avc1/640x360/b.mp4?tag=29' },
            { content_type: 'video/mp4', bitrate: 2176000, url: 'https://video.twimg.com/vid/avc1/1280x720/c.mp4?tag=29' }
          ]
        }
      ]
    }
  }
};

const vxFixture = {
  text: 'vx text',
  user_name: 'VX User',
  user_screen_name: 'vx_user',
  user_profile_image_url: 'https://pbs.twimg.com/profile_images/2/b.jpg',
  tweetURL: 'https://x.com/vx_user/status/1111111111111111111',
  media_extended: [
    {
      type: 'video',
      url: 'https://video.twimg.com/vid/avc1/1280x720/best.mp4',
      thumbnail_url: 'https://pbs.twimg.com/thumb/2.jpg',
      duration_millis: 5000,
      size: { width: 1280, height: 720 }
    }
  ]
};

const synFixture = {
  text: 'syn text',
  user: { name: 'Syn User', screen_name: 'syn_user', profile_image_url_https: 'https://pbs.twimg.com/p/3.jpg' },
  mediaDetails: [
    {
      type: 'video',
      media_url_https: 'https://pbs.twimg.com/thumb/3.jpg',
      video_info: {
        duration_millis: 8000,
        variants: [
          { content_type: 'application/x-mpegURL', url: 'https://video.twimg.com/pl/x.m3u8' },
          { content_type: 'video/mp4', bitrate: 832000, url: 'https://video.twimg.com/vid/avc1/640x360/s.mp4' },
          { content_type: 'video/mp4', bitrate: 2176000, url: 'https://video.twimg.com/vid/avc1/1280x720/s.mp4' }
        ]
      }
    }
  ]
};

function mockFetch(routes) {
  const calls = [];
  const impl = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method || 'GET' });
    for (const [key, handler] of Object.entries(routes)) {
      if (!String(url).includes(key)) continue;
      const out = typeof handler === 'function' ? await handler(url, init) : handler;
      if (out instanceof Error) throw out;
      const status = out.status ?? 200;
      return {
        ok: status >= 200 && status < 300,
        status,
        url: out.finalUrl ?? String(url),
        headers: {
          get: (name) =>
            String(name).toLowerCase() === 'content-type'
              ? out.contentType ?? (typeof out.text === 'string' ? 'text/html; charset=utf-8' : 'application/json')
              : null
        },
        text: async () => out.text ?? JSON.stringify(out.json ?? {}),
        json: async () => (typeof out.text === 'string' ? JSON.parse(out.text) : out.json)
      };
    }
    throw new Error(`unexpected fetch: ${url}`);
  };
  impl.calls = calls;
  return impl;
}

/* ------------------------------ format ------------------------------ */

test('bytes formats sizes', () => {
  assert.equal(bytes(0), '0 B');
  assert.equal(bytes(512), '512 B');
  assert.equal(bytes(1536), '1.5 KB');
  assert.equal(bytes(5 * 1024 * 1024), '5.0 MB');
  assert.equal(bytes(150 * 1024 * 1024), '150 MB');
  assert.equal(bytes(-1), '—');
});

test('clock formats durations', () => {
  assert.equal(clock(0), '0:00');
  assert.equal(clock(11.61), '0:12');
  assert.equal(clock(65), '1:05');
  assert.equal(clock(3661), '1:01:01');
  assert.equal(clock(-1), '—');
});

test('timeAgo returns friendly labels', () => {
  const now = 1_800_000_000_000;
  assert.equal(timeAgo(now - 10_000, now), '刚刚');
  assert.equal(timeAgo(now - 5 * 60_000, now), '5 分钟前');
  assert.equal(timeAgo(now - 3 * 3600_000, now), '3 小时前');
  assert.equal(timeAgo(now - 2 * 86400_000, now), '2 天前');
  assert.equal(timeAgo(0, now), '');
});

test('tierLabel and estimateBytes', () => {
  assert.equal(tierLabel({ height: 720, bitrate: 2176000 }), '720p');
  assert.equal(tierLabel({ height: 0, bitrate: 832000 }), '832k');
  assert.equal(tierLabel({}), '视频');
  assert.equal(estimateBytes({ bitrate: 8_000_000 }, 10), 10_000_000);
  assert.equal(estimateBytes({ bitrate: 0 }, 10), 0);
  assert.equal(estimateBytes({ bitrate: 1000 }, 0), 0);
});

test('sanitize helpers strip unsafe characters', () => {
  assert.equal(sanitizePart('  a:b*c?d"e<f>g|h  '), 'abcdefgh');
  assert.equal(sanitizePart('..hidden..'), 'hidden');
  assert.equal(sanitizeSubdir('x-downloads'), 'x-downloads');
  assert.equal(sanitizeSubdir(' a\\b/../c/ '), 'a/b/c');
  assert.equal(sanitizeSubdir('///', 'fallback'), 'fallback');
  assert.equal(sanitizeSubdir('', 'x-downloads'), 'x-downloads');
});

test('buildFileName supports three styles', () => {
  const meta = { tweetId: '2132398527112491358', author: 'kogurugamesbrog', index: 0, totalItems: 1 };
  assert.equal(
    buildFileName(meta, { nameStyle: 'title' }, { height: 720 }),
    'kogurugamesbrog_2132398527112491358_720p.mp4'
  );
  assert.equal(buildFileName(meta, { nameStyle: 'id' }, { height: 1080 }), 'x_2132398527112491358_1080p.mp4');
  assert.match(buildFileName(meta, { nameStyle: 'stamp' }, { height: 360 }), /^x-video_\d{12}_360p\.mp4$/);
  assert.equal(
    buildFileName({ ...meta, author: 'bad/name', index: 1, totalItems: 2 }, { nameStyle: 'title' }, { bitrate: 832000 }),
    'badname_2132398527112491358_832k_2.mp4'
  );
});

test('explainDownloadError maps codes', () => {
  assert.equal(explainDownloadError('USER_CANCELED'), '已取消');
  assert.equal(explainDownloadError('NETWORK_FAILED'), '网络错误');
  assert.equal(explainDownloadError('FILE_NO_SPACE'), '磁盘空间不足');
  assert.equal(explainDownloadError(''), '下载中断');
});

/* ------------------------------ tweet ------------------------------ */

test('extractTweetId handles many URL shapes', () => {
  assert.equal(extractTweetId(TWEET_URL), '2132398527112491358');
  assert.equal(extractTweetId('https://twitter.com/user/status/1234567890123?s=20'), '1234567890123');
  assert.equal(extractTweetId('https://mobile.x.com/i/status/9876543210987'), '9876543210987');
  assert.equal(extractTweetId('https://fxtwitter.com/user/status/1234567890123'), '1234567890123');
  assert.equal(extractTweetId('看看这个 https://x.com/a/status/5555555555 不错'), '5555555555');
  assert.equal(extractTweetId('1234567890123'), '1234567890123');
  assert.equal(extractTweetId('https://example.com/hello'), '');
  assert.equal(extractTweetId(''), '');
});

test('parseTweetId expands t.co links and rejects bad input', async () => {
  const impl = mockFetch({ 't.co/abc': { finalUrl: TWEET_URL, status: 200 } });
  assert.equal(await parseTweetId('https://t.co/abc', { fetchImpl: impl }), '2132398527112491358');
  await assert.rejects(() => parseTweetId('', { fetchImpl: impl }), /请先粘贴/);
  await assert.rejects(() => parseTweetId('https://example.com/nope', { fetchImpl: impl }), /无法识别链接/);
  await assert.rejects(
    () => parseTweetId('https://t.co/zzz', { fetchImpl: mockFetch({}) }),
    /短链接展开失败/
  );
});

test('variantsOf filters to mp4, dedupes and sorts by quality', () => {
  const list = fxFixture.tweet.media.videos[0].variants;
  const variants = variantsOf(list);
  assert.equal(variants.length, 3);
  assert.deepEqual(
    variants.map((v) => v.height),
    [720, 360, 270]
  );
  assert.equal(variants[0].width, 1280);
  // 同分辨率保留更高码率
  const dup = variantsOf([
    { content_type: 'video/mp4', bitrate: 100, url: 'https://video.twimg.com/vid/avc1/720x1280/low.mp4' },
    { content_type: 'video/mp4', bitrate: 900, url: 'https://video.twimg.com/vid/avc1/720x1280/high.mp4' }
  ]);
  assert.equal(dup.length, 1);
  assert.equal(dup[0].bitrate, 900);
  // 非 https 或 非 mp4 被过滤
  assert.deepEqual(
    variantsOf([
      { content_type: 'video/mp4', url: 'http://video.twimg.com/a.mp4' },
      { content_type: 'video/mp4', url: 'https://video.twimg.com/a.webm' }
    ]),
    []
  );
});

test('pickDefault respects quality limit', () => {
  const variants = [{ height: 1080 }, { height: 720 }, { height: 480 }];
  assert.equal(pickDefault(variants, 0), 0);
  assert.equal(pickDefault(variants, 720), 1);
  assert.equal(pickDefault(variants, 900), 1);
  assert.equal(pickDefault(variants, 360), 2);
  assert.equal(pickDefault([{ height: 1080 }], 720), 0);
  assert.equal(pickDefault([], 720), 0);
});

test('syndicationToken matches known value', () => {
  assert.equal(syndicationToken('2132398527112491358'), '5634lauhmn7');
});

test('fromFxTwitter parses author, duration, variants and multiple videos', () => {
  const media = fromFxTwitter(fxFixture, '2132398527112491358');
  assert.equal(media.author.screenName, 'kogurugamesbrog');
  assert.equal(media.author.name, 'こぐる@A.K.I.使い');
  assert.equal(media.items.length, 1);
  assert.equal(media.items[0].duration, 11.61);
  assert.equal(media.items[0].variants.length, 3);
  assert.equal(media.items[0].variants[0].height, 720);
  assert.match(media.tweetUrl, /x\.com/);

  const multi = structuredClone(fxFixture);
  const second = structuredClone(multi.tweet.media.videos[0]);
  second.type = 'gif';
  second.variants = [{ content_type: 'video/mp4', bitrate: 0, url: 'https://video.twimg.com/tweet_video/g.mp4' }];
  multi.tweet.media.videos.push(second);
  const parsed = fromFxTwitter(multi, '2132398527112491358');
  assert.equal(parsed.items.length, 2);
  assert.equal(parsed.items[1].kind, 'gif');
});

test('fromVxTwitter and fromSyndication parse fallback providers', () => {
  const vx = fromVxTwitter(vxFixture, '1111111111111111111');
  assert.equal(vx.author.screenName, 'vx_user');
  assert.equal(vx.items[0].variants[0].url, 'https://video.twimg.com/vid/avc1/1280x720/best.mp4');
  assert.equal(vx.items[0].variants[0].height, 720);
  assert.equal(vx.items[0].duration, 5);

  const syn = fromSyndication(synFixture, '2222222222222222222');
  assert.equal(syn.author.name, 'Syn User');
  assert.equal(syn.items[0].variants.length, 2);
  assert.equal(syn.items[0].variants[0].height, 720);
  assert.equal(syn.items[0].duration, 8);
  assert.equal(syn.tweetUrl, 'https://x.com/syn_user/status/2222222222222222222');
});

test('resolveTweet uses fxtwitter first', async () => {
  const impl = mockFetch({
    'api.fxtwitter.com': { json: fxFixture },
    'api.vxtwitter.com': { json: vxFixture },
    'cdn.syndication.twimg.com': { json: synFixture }
  });
  const media = await resolveTweet(TWEET_URL, { fetchImpl: impl });
  assert.equal(media.author.screenName, 'kogurugamesbrog');
  assert.deepEqual(
    impl.calls.map((call) => call.url),
    ['https://api.fxtwitter.com/i/status/2132398527112491358']
  );
});

test('resolveTweet falls back to syndication when fxtwitter fails', async () => {
  const impl = mockFetch({
    'api.fxtwitter.com': new Error('network down'),
    'cdn.syndication.twimg.com': { json: synFixture },
    'api.vxtwitter.com': { json: vxFixture }
  });
  const media = await resolveTweet('2132398527112491358', { fetchImpl: impl });
  assert.equal(media.author.name, 'Syn User');
  assert.equal(impl.calls.length, 2);
});

test('resolveTweet falls back to vxtwitter as last resort', async () => {
  const impl = mockFetch({
    'api.fxtwitter.com': { status: 500, json: {} },
    'cdn.syndication.twimg.com': { status: 503, json: {} },
    'api.vxtwitter.com': { json: vxFixture }
  });
  const media = await resolveTweet('1111111111111111111', { fetchImpl: impl });
  assert.equal(media.author.screenName, 'vx_user');
});

test('resolveTweet reports clear errors', async () => {
  const notFound = mockFetch({
    'api.fxtwitter.com': { status: 404, json: {} },
    'cdn.syndication.twimg.com': { status: 404, json: {} },
    'api.vxtwitter.com': { status: 404, json: {} }
  });
  await assert.rejects(() => resolveTweet('2132398527112491358', { fetchImpl: notFound }), (err) => {
    assert.equal(err.code, 'NOT_FOUND');
    assert.match(err.message, /不存在/);
    return true;
  });

  const noMedia = mockFetch({
    'api.fxtwitter.com': { json: { code: 200, tweet: { text: 'hi', author: {} } } },
    'cdn.syndication.twimg.com': { json: { text: 'hi', user: {} } },
    'api.vxtwitter.com': { json: { text: 'hi', media_extended: [] } }
  });
  await assert.rejects(() => resolveTweet('2132398527112491358', { fetchImpl: noMedia }), (err) => {
    assert.equal(err.code, 'NO_MEDIA');
    return true;
  });

  const offline = mockFetch({});
  await assert.rejects(() => resolveTweet('2132398527112491358', { fetchImpl: offline }), (err) => {
    assert.equal(err.code, 'NETWORK');
    assert.match(err.message, /网络/);
    return true;
  });

  // 真实场景：fxTwitter 限流、syndication 400、vxTwitter 对不存在的推文返回 200 HTML 首页
  const missingViaHtml = mockFetch({
    'api.fxtwitter.com': { status: 429, json: {} },
    'cdn.syndication.twimg.com': { status: 400, json: {} },
    'api.vxtwitter.com': { text: '<!DOCTYPE html><html><head><title>vxTwitter</title></head></html>' }
  });
  await assert.rejects(() => resolveTweet('9999999999999999999', { fetchImpl: missingViaHtml }), (err) => {
    assert.equal(err.code, 'NOT_FOUND');
    assert.match(err.message, /不存在/);
    return true;
  });

  // 三个源都只是 HTTP 异常：不应误报“没有视频”，而是提示服务暂时不可用
  const unavailable = mockFetch({
    'api.fxtwitter.com': { status: 503, json: {} },
    'cdn.syndication.twimg.com': { status: 503, json: {} },
    'api.vxtwitter.com': { status: 500, json: {} }
  });
  await assert.rejects(() => resolveTweet('2132398527112491358', { fetchImpl: unavailable }), (err) => {
    assert.equal(err.code, 'HTTP');
    assert.match(err.message, /稍后重试/);
    return true;
  });
});

test('resolveTweet supports direct video url fallback without any request', async () => {
  const url = 'https://video.twimg.com/amplify_video/123/vid/avc1/1280x720/abc.mp4?tag=16';
  assert.equal(isDirectVideoUrl(url), true);
  assert.equal(isDirectVideoUrl('https://example.com/video.mp4'), false);
  assert.equal(isDirectVideoUrl('https://video.twimg.com/a.m3u8'), false);
  const direct = fromDirectVideoUrl(url);
  assert.equal(direct.direct, true);
  assert.equal(direct.items[0].variants[0].height, 720);
  assert.equal(direct.items[0].variants[0].width, 1280);

  const impl = mockFetch({});
  const phases = [];
  const media = await resolveTweet(url, { fetchImpl: impl, onProgress: (e) => phases.push(e.phase) });
  assert.equal(media.direct, true);
  assert.equal(media.items.length, 1);
  assert.equal(impl.calls.length, 0);
  assert.deepEqual(phases, ['parse', 'direct', 'done']);
});

test('resolveTweet emits progress events across fallback providers', async () => {
  const events = [];
  const impl = mockFetch({
    'api.fxtwitter.com': new Error('network down'),
    'cdn.syndication.twimg.com': { status: 400, json: {} },
    'api.vxtwitter.com': { json: vxFixture }
  });
  const media = await resolveTweet('1111111111111111111', {
    fetchImpl: impl,
    onProgress: (event) => events.push(event)
  });
  assert.equal(media.author.screenName, 'vx_user');
  assert.deepEqual(
    events.map((e) => e.phase),
    ['parse', 'parsed', 'provider', 'fallback', 'provider', 'fallback', 'provider', 'done']
  );
  assert.equal(events[2].provider, 'fxtwitter');
  assert.equal(events[3].next, 'syndication');
  assert.equal(events[5].next, 'vxtwitter');
  assert.equal(events[7].provider, 'vxtwitter');
  assert.equal(events[7].index, 2);
});

test('resolveTweet aborts promptly when cancelled', async () => {
  const controller = new AbortController();
  const impl = mockFetch({
    'api.fxtwitter.com': async () => {
      controller.abort();
      return new Error('aborted');
    },
    'cdn.syndication.twimg.com': { json: synFixture },
    'api.vxtwitter.com': { json: vxFixture }
  });
  await assert.rejects(
    () => resolveTweet('2132398527112491358', { fetchImpl: impl, signal: controller.signal }),
    (err) => {
      assert.equal(err.code, 'ABORTED');
      return true;
    }
  );
  assert.equal(impl.calls.length, 1);
});

/* ------------------------------ settings ------------------------------ */

test('normalizeSettings sanitizes stored values and migrates v1', () => {
  assert.deepEqual(normalizeSettings({}), { ...DEFAULTS });
  // v1 的旧字段 dirLabel 被忽略，保留 quality 与 subdir
  const migrated = normalizeSettings({ quality: 720, subdir: '../evil//dir', dirLabel: 'E:\\old' });
  assert.equal(migrated.quality, 720);
  assert.equal(migrated.subdir, 'evil/dir');
  assert.equal('dirLabel' in migrated, false);
  assert.equal(migrated.theme, 'system');
  assert.equal(migrated.autoAnalyze, true);

  assert.equal(normalizeSettings({ quality: 999 }).quality, 0);
  assert.equal(normalizeSettings({ nameStyle: 'weird' }).nameStyle, 'title');
  assert.equal(normalizeSettings({ theme: 'neon' }).theme, 'system');
  assert.equal(normalizeSettings({ autoAnalyze: false }).autoAnalyze, false);
  assert.equal(normalizeSettings({ saveAs: 1 }).saveAs, true);
});
