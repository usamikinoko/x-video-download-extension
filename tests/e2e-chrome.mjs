/**
 * Chrome 端到端冒烟测试（CDP 驱动真实 Chrome 加载扩展）。
 *
 * 运行：node tests/e2e-chrome.mjs
 * 依赖：本机 Chrome 136+（使用 --enable-unsafe-extension-debugging + Extensions.loadUnpacked）
 *
 * 覆盖：弹窗空状态 → 解析真实推文 → 下载 720p 到临时目录 → 完成态/历史 →
 *       取消下载 → 错误态 → 设置页浅色/深色 → 弹窗深色主题；并输出截图到 build/screenshots/。
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EXT_DIR = path.join(ROOT, 'build', 'unpacked');
const SHOTS = path.join(ROOT, 'build', 'screenshots');
const CHROME =
  process.env.CHROME_PATH ||
  [
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe'
  ].find((p) => fs.existsSync(p));

const TWEET_URL = 'https://x.com/kogurugamesbrog/status/2132398527112491358/video/1';
const PORT = 9500 + Math.floor(Math.random() * 300);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

if (!CHROME) {
  console.error('未找到 Chrome，可通过 CHROME_PATH 指定');
  process.exit(2);
}
fs.mkdirSync(SHOTS, { recursive: true });

/* ------------------------------ CDP ------------------------------ */

class CDP {
  constructor(name) {
    this.name = name;
    this.id = 0;
    this.pending = new Map();
    this.handlers = new Map();
    this.errors = [];
  }

  static async connect(url, name = 'cdp') {
    const client = new CDP(name);
    client.ws = new WebSocket(url);
    await new Promise((resolve, reject) => {
      client.ws.addEventListener('open', resolve, { once: true });
      client.ws.addEventListener('error', () => reject(new Error(`WS 连接失败: ${url}`)), { once: true });
    });
    client.ws.addEventListener('message', (event) => client.onMessage(event.data));
    return client;
  }

  onMessage(data) {
    const msg = JSON.parse(data);
    if (msg.id && this.pending.has(msg.id)) {
      const { resolve, reject } = this.pending.get(msg.id);
      this.pending.delete(msg.id);
      if (msg.error) reject(new Error(`${msg.error.message} (${msg.error.code})`));
      else resolve(msg.result);
      return;
    }
    if (msg.method === 'Runtime.exceptionThrown') {
      const d = msg.params.exceptionDetails;
      this.errors.push(`exception: ${d.exception?.description || d.text}`);
    }
    if (msg.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(msg.params.type)) {
      this.errors.push(`console.${msg.params.type}: ${msg.params.args.map((a) => a.value ?? a.description ?? '').join(' ')}`);
    }
    if (msg.method === 'Log.entryAdded' && msg.params.entry.level === 'error') {
      this.errors.push(`log: ${msg.params.entry.text}`);
    }
    for (const handler of this.handlers.get(msg.method) || []) handler(msg.params);
  }

  send(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = ++this.id;
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  on(method, handler) {
    if (!this.handlers.has(method)) this.handlers.set(method, []);
    this.handlers.get(method).push(handler);
  }

  close() {
    try {
      this.ws.close();
    } catch {}
  }
}

async function evaluate(cdp, expression) {
  const res = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (res.exceptionDetails) {
    throw new Error(`页面执行异常: ${res.exceptionDetails.exception?.description || res.exceptionDetails.text}`);
  }
  return res.result?.value;
}

async function waitFor(cdp, expression, { timeout = 25000, interval = 120, label = expression } = {}) {
  const start = Date.now();
  let last;
  while (Date.now() - start < timeout) {
    try {
      last = await evaluate(cdp, expression);
      if (last) return last;
    } catch (err) {
      last = err.message;
    }
    await sleep(interval);
  }
  throw new Error(`等待超时: ${label}（最后结果: ${JSON.stringify(last)}）`);
}

async function screenshot(cdp, fileName) {
  const { data } = await cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true });
  const file = path.join(SHOTS, fileName);
  fs.writeFileSync(file, Buffer.from(data, 'base64'));
  console.log(`  📸 ${path.relative(ROOT, file)}`);
  return file;
}

async function setViewport(cdp, width, height) {
  await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: false });
  await sleep(120);
}

async function fitPopup(cdp) {
  const contentHeight = await evaluate(cdp, 'document.body.scrollHeight');
  const height = Math.max(260, Math.min(600, Math.ceil(contentHeight)));
  await setViewport(cdp, 384, height);
}

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok: Boolean(ok), detail });
  console.log(`${ok ? '  ✅' : '  ❌'} ${name}${detail ? ` — ${detail}` : ''}`);
}

/* ------------------------------ 启动 ------------------------------ */

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xvd-e2e-'));
const downloadsDir = path.join(tmp, 'downloads');
const profileDir = path.join(tmp, 'profile');
fs.mkdirSync(downloadsDir, { recursive: true });
fs.mkdirSync(path.join(profileDir, 'Default'), { recursive: true });
fs.writeFileSync(
  path.join(profileDir, 'Default', 'Preferences'),
  JSON.stringify({
    download: { default_directory: downloadsDir, prompt_for_download: false, directory_upgrade: true },
    profile: { default_content_setting_values: { automatic_downloads: 1 } }
  })
);

const PROXY = process.env.E2E_PROXY || '';
console.log('启动 Chrome…' + (PROXY ? `（代理 ${PROXY}）` : ''));
const proc = spawn(
  CHROME,
  [
    `--user-data-dir=${profileDir}`,
    `--remote-debugging-port=${PORT}`,
    '--enable-unsafe-extension-debugging',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-gpu',
    ...(PROXY ? [`--proxy-server=${PROXY}`] : []),
    '--headless=new',
    '--window-size=1100,980',
    'about:blank'
  ],
  { stdio: 'ignore' }
);

let browser = null;
let bg = null;
let popup = null;
let options = null;

async function cleanup() {
  try {
    if (browser) await browser.send('Browser.close');
  } catch {}
  await sleep(400);
  try {
    proc.kill();
  } catch {}
}

try {
  let version = null;
  for (let i = 0; i < 50; i += 1) {
    await sleep(250);
    try {
      version = await (await fetch(`http://127.0.0.1:${PORT}/json/version`)).json();
      if (version?.webSocketDebuggerUrl) break;
    } catch {}
  }
  if (!version?.webSocketDebuggerUrl) throw new Error('Chrome 调试端口未就绪');

  browser = await CDP.connect(version.webSocketDebuggerUrl, 'browser');
  const loaded = await browser.send('Extensions.loadUnpacked', { path: EXT_DIR });
  const extId = loaded.id;
  console.log(`扩展已加载: ${extId}`);
  // 注意：不调用 CDP Browser.setDownloadBehavior，否则会覆盖 downloads.download 指定的
  // 子目录与文件名；改由临时 profile 的 Preferences 指定默认下载目录（与真实用户一致）。

  // 后台 Service Worker
  let bgInfo = null;
  for (let i = 0; i < 30 && !bgInfo; i += 1) {
    await sleep(250);
    const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
    bgInfo = list.find((t) => t.type === 'service_worker' && t.url.includes(extId) && t.url.endsWith('/src/background.js'));
  }
  if (!bgInfo) throw new Error('未找到后台 Service Worker 目标');
  bg = await CDP.connect(bgInfo.webSocketDebuggerUrl, 'background');
  await bg.send('Runtime.enable');
  const manifest = await evaluate(bg, 'chrome.runtime.getManifest()');
  check('Manifest 加载成功（MV3 / v' + manifest.version + '）', manifest.manifest_version === 3 && manifest.version === '0.1.0');

  async function openPage(url, width, height) {
    const created = await browser.send('Target.createTarget', { url });
    const targetId = created.targetId;
    let info = null;
    for (let i = 0; i < 40 && !info; i += 1) {
      await sleep(100);
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
      info = list.find((t) => t.id === targetId);
    }
    if (!info) throw new Error('页面目标未就绪: ' + url);
    const page = await CDP.connect(info.webSocketDebuggerUrl, url.split('/').pop());
    await page.send('Runtime.enable');
    await page.send('Page.enable');
    await page.send('Log.enable');
    await setViewport(page, width, height);
    return { page, targetId };
  }

  /* ============================ 弹窗：空状态 ============================ */
  console.log('\n[1] 弹窗 · 空状态');
  const popupOpen = await openPage(`chrome-extension://${extId}/src/popup/popup.html`, 384, 520);
  popup = popupOpen.page;
  await waitFor(popup, '!document.getElementById("view-idle").hidden && !document.getElementById("resolve").disabled', {
    label: '弹窗初始化'
  });
  const initial = await evaluate(
    popup,
    `({
      title: document.title,
      permHidden: document.getElementById("perm-banner").hidden,
      historyHidden: document.getElementById("history").hidden,
      saveHint: document.getElementById("save-hint").textContent,
      width: document.body.getBoundingClientRect().width
    })`
  );
  check('弹窗初始化完成（权限已授予、历史为空、宽度 384）', initial.permHidden && initial.historyHidden && initial.width === 384, JSON.stringify(initial));
  await fitPopup(popup);
  await screenshot(popup, '01-popup-idle-light.png');

  /* ============================ 弹窗：解析 ============================ */
  console.log('\n[2] 弹窗 · 解析真实推文');
  await evaluate(
    popup,
    `(() => {
      const input = document.getElementById("url");
      input.value = ${JSON.stringify(TWEET_URL)};
      input.dispatchEvent(new Event("input", { bubbles: true }));
      document.getElementById("form").requestSubmit();
      return true;
    })()`
  );
  const loadingState = await evaluate(
    popup,
    `({
      shown: !document.getElementById("view-loading").hidden,
      title: document.getElementById("loading-title").textContent,
      sub: document.getElementById("loading-sub").textContent,
      steps: document.querySelectorAll("#loading-steps .step").length,
      activeSteps: document.querySelectorAll("#loading-steps .step.active").length,
      hasBar: !!document.getElementById("loading-fill"),
      time: document.getElementById("loading-time").textContent,
      hasCancel: !!document.getElementById("cancel-resolve")
    })`
  );
  check(
    '回车后展示解析加载过程（分步进度 / 计时 / 取消）',
    loadingState.shown && loadingState.steps === 3 && loadingState.activeSteps === 1 && loadingState.hasBar && loadingState.hasCancel && /\ds$/.test(loadingState.time),
    JSON.stringify(loadingState)
  );
  await waitFor(
    popup,
    '(!document.getElementById("view-preview").hidden) || (!document.getElementById("view-error").hidden)',
    { label: '解析结果' }
  );
  const preview = await evaluate(
    popup,
    `({
      showing: !document.getElementById("view-preview").hidden,
      error: document.getElementById("error-text").textContent,
      author: document.getElementById("author-name").textContent,
      handle: document.getElementById("author-handle").textContent,
      duration: document.getElementById("duration-text").textContent,
      qualities: [...document.querySelectorAll("#qualities .quality")].map((b) => ({
        label: b.querySelector(".q-label").textContent,
        sub: b.querySelector(".q-sub").textContent,
        selected: b.classList.contains("selected")
      })),
      downloadLabel: document.getElementById("download-label").textContent,
      posterLoaded: document.getElementById("poster").naturalWidth > 0,
      tabsHidden: document.getElementById("media-tabs").hidden
    })`
  );
  check('解析成功并渲染预览', preview.showing, preview.error || `作者 ${preview.author} ${preview.handle}`);
  check(
    '展示 3 档清晰度（720p 默认选中）',
    preview.qualities.length === 3 && preview.qualities[0].label === '720p' && preview.qualities[0].selected && preview.qualities[0].sub.startsWith('≈'),
    preview.qualities.map((q) => `${q.label} ${q.sub}`).join(' / ')
  );
  check('下载按钮显示清晰度与预估体积', /^下载 720p · ≈ /.test(preview.downloadLabel), preview.downloadLabel);
  // 等待封面与头像加载（异步图片）
  const imagesLoaded = await waitFor(
    popup,
    `new Promise((resolve) => {
      const poster = document.getElementById("poster");
      if (poster.hidden) return resolve({ poster: false, avatar: true });
      const check = () => resolve({ poster: poster.naturalWidth > 0, avatar: document.getElementById("avatar").hidden || document.getElementById("avatar").naturalWidth > 0 });
      if (poster.complete) check();
      else { poster.addEventListener("load", check, { once: true }); poster.addEventListener("error", () => resolve({ poster: false, avatar: false }), { once: true }); setTimeout(() => resolve({ poster: poster.naturalWidth > 0, avatar: document.getElementById("avatar").naturalWidth > 0 }), 6000); }
    })`,
    { timeout: 9000, interval: 150, label: '封面图加载' }
  );
  check('封面图加载成功', imagesLoaded.poster, JSON.stringify(imagesLoaded));
  check('作者头像加载成功', imagesLoaded.avatar, JSON.stringify(imagesLoaded));
  await fitPopup(popup);
  await screenshot(popup, '02-popup-preview-light.png');

  // 切换清晰度到 360p 再切回 720p
  await evaluate(
    popup,
    `(() => {
      const btns = [...document.querySelectorAll("#qualities .quality")];
      btns[1].click();
      return document.getElementById("download-label").textContent;
    })()`
  );
  const label360 = await evaluate(popup, 'document.getElementById("download-label").textContent');
  check('切换清晰度生效', label360.startsWith('下载 360p'), label360);
  await evaluate(popup, 'document.querySelectorAll("#qualities .quality")[0].click()');

  /* ============================ 弹窗：下载 ============================ */
  console.log('\n[3] 弹窗 · 真实下载 720p');
  await evaluate(popup, 'document.getElementById("download").click()');
  let sawProgress = false;
  const progressStart = Date.now();
  while (Date.now() - progressStart < 8000) {
    const st = await evaluate(
      popup,
      `({
        progress: !document.getElementById("view-progress").hidden,
        done: !document.getElementById("view-done").hidden,
        err: !document.getElementById("view-error").hidden
      })`
    );
    if (st.progress) {
      sawProgress = true;
      await fitPopup(popup);
      await screenshot(popup, '03-popup-progress-light.png');
      break;
    }
    if (st.done || st.err) break;
    await sleep(25);
  }
  await waitFor(popup, '!document.getElementById("view-done").hidden || !document.getElementById("view-error").hidden', {
    timeout: 90000,
    label: '下载完成'
  });
  const done = await evaluate(
    popup,
    `({
      done: !document.getElementById("view-done").hidden,
      error: document.getElementById("error-text").textContent,
      name: document.getElementById("done-name").textContent,
      meta: document.getElementById("done-meta").textContent,
      historyCount: document.querySelectorAll("#history-list .hist-item").length,
      historyStatus: document.querySelector("#history-list .hist-status")?.textContent || "",
      historyTitle: document.querySelector("#history-list .hist-title")?.textContent || ""
    })`
  );
  check('下载完成并进入完成态', done.done, done.error || `${done.name} · ${done.meta}`);
  check('文件名按「作者_推文ID_清晰度」生成', /kogurugamesbrog_2132398527112491358_720p\.mp4$/.test(done.name), done.name);
  check('最近下载出现已完成记录', done.historyCount >= 1 && done.historyStatus === '已完成', `${done.historyTitle} / ${done.historyStatus}`);
  await fitPopup(popup);
  await screenshot(popup, '04-popup-done-light.png');

  // 真实文件落盘校验
  const dl = await evaluate(
    popup,
    `new Promise((resolve) => chrome.downloads.search({ orderBy: ["-startTime"], limit: 1 }, (items) => resolve(items[0] ? {
      id: items[0].id, state: items[0].state, filename: items[0].filename, fileSize: items[0].fileSize,
      totalBytes: items[0].totalBytes, bytesReceived: items[0].bytesReceived, exists: items[0].exists
    } : null)))`
  );
  const fileOk = dl && dl.state === 'complete' && dl.exists && fs.existsSync(dl.filename);
  let mp4Header = false;
  if (fileOk) {
    const fd = fs.openSync(dl.filename, 'r');
    const head = Buffer.alloc(12);
    fs.readSync(fd, head, 0, 12, 0);
    fs.closeSync(fd);
    mp4Header = head.subarray(4, 8).toString('ascii') === 'ftyp';
  }
  const expectedPath = path.join(downloadsDir, 'x-downloads', 'kogurugamesbrog_2132398527112491358_720p.mp4');
  const inDownloadsDir = Boolean(dl?.filename?.toLowerCase().startsWith(downloadsDir.toLowerCase()));
  if (fileOk && !inDownloadsDir) {
    // 兜底：若落到了真实下载目录，测试结束后清理
    try {
      fs.unlinkSync(dl.filename);
    } catch {}
  }
  check(
    '文件已写入下载目录且为有效 MP4',
    fileOk && mp4Header && dl.fileSize > 100000 && inDownloadsDir,
    fileOk ? `${dl.filename} (${(dl.fileSize / 1048576).toFixed(2)} MB)` : JSON.stringify(dl)
  );
  check(
    '文件位于子目录 x-downloads 且文件名符合预期',
    dl?.filename === expectedPath,
    dl?.filename
  );
  const badge = await evaluate(popup, 'chrome.action.getBadgeText({})');
  check('后台角标显示完成 ✓', badge === '✓', JSON.stringify(badge));
  check('进度条被渲染（捕获到下载中状态）', sawProgress, sawProgress ? '已截图 03-popup-progress-light.png' : '下载过快，未捕获到进度态');

  /* ============================ 弹窗：取消下载 ============================ */
  console.log('\n[4] 弹窗 · 再次下载并取消');
  await evaluate(popup, 'document.getElementById("again").click()');
  await evaluate(
    popup,
    `(() => {
      const input = document.getElementById("url");
      input.value = "https://x.com/i/status/2132398527112491358";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      document.getElementById("form").requestSubmit();
      return true;
    })()`
  );
  await waitFor(popup, '!document.getElementById("view-preview").hidden', { label: '二次解析' });
  await evaluate(popup, 'document.querySelectorAll("#qualities .quality")[0].click(); document.getElementById("download").click()');
  let cancelState = 'skipped';
  try {
    await waitFor(popup, '!document.getElementById("view-progress").hidden || !document.getElementById("view-done").hidden', {
      timeout: 6000,
      interval: 20,
      label: '进入下载中状态'
    });
    const progressNow = await evaluate(popup, '!document.getElementById("view-progress").hidden');
    if (progressNow) {
      await evaluate(popup, 'document.getElementById("cancel").click()');
      await waitFor(popup, 'document.getElementById("view-progress").hidden', { timeout: 10000, label: '取消后退出进度态' });
      await sleep(500);
      cancelState = await evaluate(
        popup,
        `({
          preview: !document.getElementById("view-preview").hidden,
          cancelledRows: [...document.querySelectorAll("#history-list .hist-status")].filter((s) => s.textContent === "已取消").length,
          done: !document.getElementById("view-done").hidden
        })`
      );
      check(
        '取消下载后回到预览并记录已取消',
        Boolean(cancelState.preview && (cancelState.cancelledRows >= 1 || cancelState.done)),
        JSON.stringify(cancelState)
      );
    } else {
      check('取消下载测试（下载过快，已自动跳过）', true, 'skipped');
    }
  } catch (err) {
    check('取消下载测试', false, err.message);
  }

  /* ============================ 弹窗：错误态 ============================ */
  console.log('\n[5] 弹窗 · 错误提示');
  await evaluate(popup, 'document.getElementById("again").click()');
  await evaluate(
    popup,
    `(() => {
      const input = document.getElementById("url");
      input.value = "https://example.com/not-a-tweet";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      document.getElementById("form").requestSubmit();
      return true;
    })()`
  );
  await waitFor(popup, '!document.getElementById("view-error").hidden', { label: '非法链接错误态' });
  const err1 = await evaluate(popup, 'document.getElementById("error-text").textContent');
  check('非法链接给出明确中文提示', /无法识别链接/.test(err1), err1);
  await fitPopup(popup);
  await screenshot(popup, '05-popup-error-light.png');

  await evaluate(
    popup,
    `(() => {
      const input = document.getElementById("url");
      input.value = "https://x.com/i/status/9999999999999999999";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      document.getElementById("form").requestSubmit();
      return true;
    })()`
  );
  await sleep(400);
  await fitPopup(popup);
  await screenshot(popup, '05a-popup-loading-light.png');
  await waitFor(
    popup,
    '!document.getElementById("view-error").hidden && !document.getElementById("resolve").classList.contains("busy") && !document.getElementById("error-text").textContent.includes("下载中断")',
    { timeout: 35000, label: '不存在推文错误' }
  ).catch(() => {});
  const err2 = await evaluate(popup, 'document.getElementById("error-text").textContent');
  check('不存在的推文给出明确提示', /不存在|受保护|已删除/.test(err2), err2);
  const errOpen = await evaluate(
    popup,
    '({ hidden: document.getElementById("error-open").hidden, url: document.getElementById("error-open").dataset.url || "" })'
  );
  check('解析失败时提供打开原链接的兜底入口', !errOpen.hidden && errOpen.url.includes('9999999999999999999'), JSON.stringify(errOpen));

  /* ============================ 弹窗：视频直链兜底 ============================ */
  console.log('\n[5b] 弹窗 · 视频直链兜底');
  await evaluate(
    popup,
    `(() => {
      const input = document.getElementById("url");
      input.value = "https://video.twimg.com/amplify_video/123/vid/avc1/1280x720/abc.mp4?tag=16";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      document.getElementById("form").requestSubmit();
      return true;
    })()`
  );
  await waitFor(popup, '!document.getElementById("view-preview").hidden', { timeout: 6000, label: '直链兜底预览' });
  const directState = await evaluate(
    popup,
    `({
      author: document.getElementById("author-name").textContent,
      handle: document.getElementById("author-handle").textContent,
      quality: document.querySelector("#qualities .quality .q-label")?.textContent || "",
      downloadLabel: document.getElementById("download-label").textContent,
      openTweetDisabled: document.getElementById("open-tweet").disabled,
      text: document.getElementById("tweet-text").textContent
    })`
  );
  check(
    'video.twimg.com 直链跳过解析直接进入预览',
    directState.author === '视频直链' && directState.handle === '' && directState.quality === '720p' &&
      directState.openTweetDisabled && directState.downloadLabel === '下载 720p' && directState.text.includes('abc.mp4'),
    JSON.stringify(directState)
  );

  /* ============================ 设置页 + 主题 ============================ */
  console.log('\n[6] 设置页 · 浅色 / 深色');
  const optOpen = await openPage(`chrome-extension://${extId}/src/options/options.html`, 980, 900);
  options = optOpen.page;
  await waitFor(options, 'document.getElementById("name-preview").textContent.includes("x_user")', { label: '设置页初始化' });
  const optInfo = await evaluate(
    options,
    `({
      version: document.getElementById("version").textContent,
      namePreview: document.getElementById("name-preview").textContent,
      qualityChecked: document.querySelector('#quality-seg button[aria-checked="true"]')?.textContent,
      permText: document.getElementById("perm-text").textContent,
      historyText: document.getElementById("history-text").textContent,
      saveAs: document.getElementById("saveAs").checked,
      bg: getComputedStyle(document.body).backgroundColor
    })`
  );
  check('设置页渲染正常（默认值 + 预览 + 权限状态 + 历史统计）', optInfo.version === 'v' + manifest.version && optInfo.qualityChecked === '最佳' && optInfo.namePreview.includes('x-downloads'), JSON.stringify(optInfo));
  check('设置页显示 2 条下载记录（已完成 + 已取消）', /已保存 2 条下载记录/.test(optInfo.historyText), optInfo.historyText);
  const optHeight = await evaluate(options, 'document.documentElement.scrollHeight');
  await setViewport(options, 980, Math.min(1500, Math.max(700, optHeight)));
  await screenshot(options, '06-options-light.png');

  // 切换深色主题并验证
  await evaluate(options, 'document.querySelector("#theme-seg button[data-value=\\"dark\\"]").click()');
  await waitFor(options, 'document.documentElement.dataset.theme === "dark"', { label: '深色主题生效' });
  await sleep(250);
  const darkBg = await evaluate(options, 'getComputedStyle(document.body).backgroundColor');
  check('设置页深色主题生效', darkBg !== optInfo.bg, `${optInfo.bg} → ${darkBg}`);
  await screenshot(options, '07-options-dark.png');

  // 修改子文件夹 + 文件名格式（验证自动保存与预览联动）
  await evaluate(
    options,
    `(() => {
      const input = document.getElementById("subdir");
      input.value = "videos/x";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new Event("change", { bubbles: true }));
      document.querySelector('#name-styles button[data-value="id"]').click();
      return true;
    })()`
  );
  await sleep(300);
  const previewAfter = await evaluate(options, 'document.getElementById("name-preview").textContent');
  check('修改子目录与命名格式后预览联动并自动保存', previewAfter.includes('下载 / videos/x / x_1234567890123456789_720p.mp4'), previewAfter);

  // 弹窗深色预览
  await popup.send('Page.reload');
  await waitFor(popup, '!document.getElementById("view-idle").hidden && !document.getElementById("resolve").disabled', { label: '弹窗重载（深色）' });
  await sleep(300);
  const popupDark = await evaluate(popup, `({
    theme: document.documentElement.dataset.theme,
    bg: getComputedStyle(document.body).backgroundColor,
    saveHint: document.getElementById("save-hint").textContent
  })`);
  check('弹窗跟随深色主题与新子目录设置', popupDark.theme === 'dark' && popupDark.saveHint.includes('videos/x'), JSON.stringify(popupDark));
  await fitPopup(popup);
  await screenshot(popup, '08-popup-idle-dark.png');
  await evaluate(
    popup,
    `(() => {
      const input = document.getElementById("url");
      input.value = ${JSON.stringify(TWEET_URL)};
      input.dispatchEvent(new Event("input", { bubbles: true }));
      document.getElementById("form").requestSubmit();
      return true;
    })()`
  );
  await waitFor(popup, '!document.getElementById("view-preview").hidden', { label: '深色预览' });
  await sleep(350);
  await fitPopup(popup);
  await screenshot(popup, '09-popup-preview-dark.png');
  const historyDark = await evaluate(popup, 'document.querySelectorAll("#history-list .hist-item").length');
  check('弹窗近期下载列表保留', historyDark >= 1, `${historyDark} 条`);

  // 历史展示上限：写入 8 条记录后弹窗只展示最近 5 条并显示计数
  await evaluate(
    popup,
    `new Promise((resolve) => {
      const rec = (i) => ({
        id: 9000 + i,
        tweetId: "100000000000000000" + i,
        author: "tester",
        authorName: "测试作者 " + i,
        title: "测试记录 " + i,
        poster: "",
        tweetUrl: "https://x.com/i/status/100000000000000000" + i,
        url: "https://video.twimg.com/a.mp4",
        height: 720,
        bitrate: 0,
        qualityLabel: "720p",
        fileName: "x_" + i + "_720p.mp4",
        path: "x-downloads/x_" + i + "_720p.mp4",
        createdAt: Date.now() - i * 60000,
        status: "done",
        error: "",
        size: 1024
      });
      chrome.storage.local.set({ "xvd:history": Array.from({ length: 8 }, (_, i) => rec(i)) }, () => resolve(true));
    })`
  );
  await popup.send('Page.reload');
  await waitFor(popup, 'document.querySelectorAll("#history-list .hist-item").length === 5', { label: '历史展示上限' });
  await sleep(250);
  const capState = await evaluate(
    popup,
    `({
      rows: document.querySelectorAll("#history-list .hist-item").length,
      count: document.getElementById("history-count").textContent,
      first: document.querySelector("#history-list .hist-title")?.textContent || ""
    })`
  );
  check(
    '最近下载最多展示 5 条并显示计数',
    capState.rows === 5 && capState.count === '显示 5 / 共 8 条' && capState.first.includes('测试作者 0'),
    JSON.stringify(capState)
  );
  check('弹窗重载后仍停留在空状态（非 X 页面不自动解析）', await evaluate(popup, '!document.getElementById("view-idle").hidden'), 'idle');

  // 恢复默认设置（避免污染临时 profile 之外无影响，仅整洁）
  await evaluate(options, 'document.querySelector("#theme-seg button[data-value=\\"system\\"]").click()');
  await sleep(200);

  /* ============================ 后台错误检查 ============================ */
  console.log('\n[7] 控制台检查');
  const pageErrors = [...popup.errors, ...options.errors].filter(
    (e) => !/favicon|net::ERR_|Failed to load resource/.test(e)
  );
  check('页面无未捕获异常/控制台错误', pageErrors.length === 0, pageErrors.slice(0, 3).join(' | '));
  const bgErrors = bg.errors.filter((e) => !/Unchecked runtime\.lastError/.test(e));
  check('后台 Service Worker 无异常', bgErrors.length === 0, bgErrors.slice(0, 3).join(' | '));
} catch (err) {
  console.error('\nE2E 失败:', err?.stack || err);
  results.push({ name: 'E2E 执行', ok: false, detail: String(err?.message || err) });
} finally {
  await cleanup();
}

const failed = results.filter((r) => !r.ok);
console.log(`\n===== 结果：${results.length - failed.length}/${results.length} 通过 =====`);
if (failed.length) {
  for (const f of failed) console.log(`❌ ${f.name} ${f.detail}`);
  process.exit(1);
}
process.exit(0);
