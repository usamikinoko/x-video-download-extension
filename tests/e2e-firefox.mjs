/**
 * Firefox 端到端冒烟测试（Marionette 驱动真实 Firefox，临时安装 xpi）。
 *
 * 运行：node tests/e2e-firefox.mjs
 * 依赖：本机 Firefox 140+（路径可用 FIREFOX_PATH 覆盖），需要可访问 twimg 的网络。
 * 可用 E2E_PROXY=http://127.0.0.1:7897 为测试用 Firefox 配置 HTTP/HTTPS 代理。
 *
 * 覆盖：临时安装 xpi → 弹窗空状态 → 解析真实推文 → 下载 720p 到临时目录并校验文件 →
 *       角标 → 设置页（浅色/深色 + 自动保存）→ 错误提示；截图输出到 build/screenshots/。
 */
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BUILD = path.join(ROOT, 'build');
// 优先使用最新的安装包（目标 xpi 被占用时 build 会生成带版本号的新文件）
const XPI =
  (fs.existsSync(BUILD) ? fs.readdirSync(BUILD) : [])
    .filter((name) => /^x-video-downloader.*\.xpi$/.test(name))
    .map((name) => path.join(BUILD, name))
    .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0] || path.join(BUILD, 'x-video-downloader.xpi');
const SHOTS = path.join(BUILD, 'screenshots');
const FIREFOX =
  process.env.FIREFOX_PATH ||
  ['C:/Program Files/Mozilla Firefox/firefox.exe', 'C:/Program Files (x86)/Mozilla Firefox/firefox.exe'].find((p) =>
    fs.existsSync(p)
  );
const PROXY = process.env.E2E_PROXY || '';
const TWEET_URL = 'https://x.com/kogurugamesbrog/status/2132398527112491358/video/1';
const PORT = 2828 + Math.floor(Math.random() * 40);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

if (!FIREFOX) {
  console.error('未找到 Firefox，可通过 FIREFOX_PATH 指定');
  process.exit(2);
}
fs.mkdirSync(SHOTS, { recursive: true });

/* ------------------------------ Marionette 客户端 ------------------------------ */

class Marionette {
  constructor(socket) {
    this.socket = socket;
    this.buf = Buffer.alloc(0);
    this.id = 0;
    this.pending = new Map();
    this.greeting = new Promise((resolve, reject) => {
      this.greetResolve = resolve;
      this.greetReject = reject;
    });
    socket.on('data', (chunk) => this.onData(chunk));
    socket.on('error', (err) => this.greetReject(err));
    socket.on('close', () => {
      for (const { reject } of this.pending.values()) reject(new Error('Marionette 连接已关闭'));
      this.pending.clear();
    });
  }

  onData(chunk) {
    this.buf = Buffer.concat([this.buf, chunk]);
    for (;;) {
      const colon = this.buf.indexOf(0x3a);
      if (colon < 0) return;
      const len = Number(this.buf.subarray(0, colon).toString('ascii'));
      if (!Number.isFinite(len)) throw new Error('Marionette 帧格式错误');
      if (this.buf.length < colon + 1 + len) return;
      const payload = this.buf.subarray(colon + 1, colon + 1 + len).toString('utf8');
      this.buf = this.buf.subarray(colon + 1 + len);
      let msg;
      try {
        msg = JSON.parse(payload);
      } catch {
        continue;
      }
      if (Array.isArray(msg)) {
        const [type, id, error, result] = msg;
        if (type === 1 && this.pending.has(id)) {
          const { resolve, reject } = this.pending.get(id);
          this.pending.delete(id);
          if (error) reject(Object.assign(new Error(`${error.error || ''}: ${error.message || ''}`), { remote: error }));
          else resolve(result);
        }
      } else if (msg.applicationType) {
        this.greetResolve(msg);
      }
    }
  }

  send(command, params = {}) {
    const id = ++this.id;
    const body = JSON.stringify([0, id, command, params]);
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.socket.write(`${Buffer.byteLength(body, 'utf8')}:${body}`);
    });
  }
}

async function connect(port) {
  const socket = await new Promise((resolve, reject) => {
    const s = net.connect(port, '127.0.0.1');
    s.once('connect', () => resolve(s));
    s.once('error', reject);
  });
  const client = new Marionette(socket);
  await client.greeting;
  return client;
}

/* ------------------------------ 结果与工具 ------------------------------ */

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok: Boolean(ok), detail });
  console.log(`${ok ? '  ✅' : '  ❌'} ${name}${detail ? ` — ${detail}` : ''}`);
}

let client = null;
let proc = null;

const unwrap = (res) => (res && typeof res === 'object' && 'value' in res ? res.value : res);

async function evaluate(body) {
  const script = `const cb = arguments[arguments.length - 1];
(async () => { ${body} })().then((v) => cb({ ok: true, value: v }), (e) => cb({ ok: false, error: String((e && e.stack) || e) }));`;
  const res = await client.send('WebDriver:ExecuteAsyncScript', { script, args: [] });
  const out = unwrap(res);
  if (!out || !out.ok) throw new Error(`页面执行异常: ${out?.error || JSON.stringify(out)}`);
  return out.value;
}

async function waitFor(body, { timeout = 25000, interval = 150, label = '条件' } = {}) {
  const start = Date.now();
  let last;
  while (Date.now() - start < timeout) {
    try {
      last = await evaluate(body);
      if (last) return last;
    } catch (err) {
      last = err.message;
    }
    await sleep(interval);
  }
  throw new Error(`等待超时: ${label}（最后结果: ${JSON.stringify(last)}）`);
}

async function navigate(url) {
  await client.send('WebDriver:Navigate', { url });
  await sleep(500);
}

async function screenshot(fileName) {
  const res = await client.send('WebDriver:TakeScreenshot', { full: false });
  const base64 = typeof res === 'string' ? res : res.value;
  const file = path.join(SHOTS, fileName);
  fs.writeFileSync(file, Buffer.from(base64, 'base64'));
  console.log(`  📸 ${path.relative(ROOT, file)}`);
}

/* ------------------------------ 启动 Firefox ------------------------------ */

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xvd-ff-'));
const downloadsDir = path.join(tmp, 'downloads');
const profileDir = path.join(tmp, 'profile');
fs.mkdirSync(downloadsDir, { recursive: true });
fs.mkdirSync(profileDir, { recursive: true });

const prefs = [
  ['marionette.port', PORT],
  ['browser.shell.checkDefaultBrowser', false],
  ['browser.startup.homepage_override.mstone', 'ignore'],
  ['datareporting.policy.dataSubmissionEnabled', false],
  ['toolkit.telemetry.enabled', false],
  ['browser.download.folderList', 2],
  ['browser.download.dir', downloadsDir],
  ['browser.download.useDownloadDir', true],
  ['browser.download.always_ask_before_handling_new_types', false],
  ['browser.download.manager.showWhenStarting', false],
  ['browser.download.start_downloads_in_tmp_dir', false],
  ['browser.helperApps.neverAsk.saveToDisk', 'video/mp4'],
  ['media.autoplay.default', 0]
];
if (PROXY) {
  const proxyUrl = new URL(PROXY);
  const host = proxyUrl.hostname;
  const port = Number(proxyUrl.port) || 80;
  prefs.push(
    ['network.proxy.type', 1],
    ['network.proxy.http', host],
    ['network.proxy.http_port', port],
    ['network.proxy.ssl', host],
    ['network.proxy.ssl_port', port],
    ['network.proxy.no_proxies_on', 'localhost, 127.0.0.1']
  );
}
fs.writeFileSync(
  path.join(profileDir, 'user.js'),
  prefs.map(([key, value]) => `user_pref(${JSON.stringify(key)}, ${JSON.stringify(value)});`).join('\n')
);

console.log(`启动 Firefox…${PROXY ? `（代理 ${PROXY}）` : ''}`);
proc = spawn(FIREFOX, ['-marionette', '-headless', '-no-remote', '-profile', profileDir, 'about:blank'], {
  stdio: 'ignore',
  env: { ...process.env, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: '1' }
});

async function cleanup() {
  try {
    if (client) await client.send('Marionette:Quit', { flags: ['eForceQuit'] });
  } catch {}
  await sleep(500);
  try {
    proc?.kill();
  } catch {}
  try {
    if (proc?.pid) execFileSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { stdio: 'ignore' });
  } catch {}
}

try {
  for (let i = 0; i < 100 && !client; i += 1) {
    await sleep(300);
    try {
      client = await connect(PORT);
    } catch {}
  }
  if (!client) throw new Error('Marionette 未就绪');
  await client.send('WebDriver:NewSession', { capabilities: { alwaysMatch: { acceptInsecureCerts: true } } });
  await client.send('WebDriver:SetTimeouts', { script: 30000 });

  const installed = unwrap(await client.send('Addon:Install', { path: XPI, temporary: true }));
  check('Firefox 临时安装 xpi 成功', installed === 'x-video-downloader@usamikinoko.github.io', String(installed));

  await client.send('Marionette:SetContext', { value: 'chrome' });
  const uuid = unwrap(
    await client.send('WebDriver:ExecuteScript', {
      script: 'return WebExtensionPolicy.getByID("x-video-downloader@usamikinoko.github.io").mozExtensionHostname;',
      args: []
    })
  );
  await client.send('Marionette:SetContext', { value: 'content' });
  check('取得扩展 moz-extension 地址', Boolean(uuid && uuid.length > 10), String(uuid));

  await client.send('WebDriver:SetWindowRect', { width: 420, height: 700 });

  /* ============================ 弹窗：空状态 ============================ */
  console.log('\n[1] Firefox 弹窗 · 空状态');
  await navigate(`moz-extension://${uuid}/src/popup/popup.html`);
  await waitFor('return !document.getElementById("view-idle").hidden && !document.getElementById("resolve").disabled;', {
    label: '弹窗初始化'
  });
  const initial = await evaluate(`
    return {
      permHidden: document.getElementById("perm-banner").hidden,
      historyHidden: document.getElementById("history").hidden,
      saveHint: document.getElementById("save-hint").textContent,
      userAgent: navigator.userAgent.includes("Firefox"),
      hasBrowserNs: typeof browser === "object"
    };
  `);
  check('Firefox 弹窗初始化完成', initial.permHidden && initial.historyHidden && initial.userAgent && initial.hasBrowserNs && initial.saveHint.includes('x-downloads'), JSON.stringify(initial));
  await screenshot('10-firefox-popup-idle.png');

  /* ============================ 弹窗：解析 ============================ */
  console.log('\n[2] Firefox 弹窗 · 解析真实推文');
  await evaluate(`
    const input = document.getElementById("url");
    input.value = ${JSON.stringify(TWEET_URL)};
    input.dispatchEvent(new Event("input", { bubbles: true }));
    document.getElementById("form").requestSubmit();
    return true;
  `);
  await waitFor(
    'return (!document.getElementById("view-preview").hidden) || (!document.getElementById("view-error").hidden);',
    { label: '解析结果' }
  );
  const preview = await evaluate(`
    return {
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
      downloadLabel: document.getElementById("download-label").textContent
    };
  `);
  check('解析成功并渲染预览（browser.* API 路径）', preview.showing, preview.error || `${preview.author} ${preview.handle}`);
  check(
    '展示 3 档清晰度且 720p 默认选中',
    preview.qualities.length === 3 && preview.qualities[0].label === '720p' && preview.qualities[0].selected,
    preview.qualities.map((q) => `${q.label} ${q.sub}`).join(' / ')
  );
  check('下载按钮显示清晰度与预估体积', /^下载 720p · ≈ /.test(preview.downloadLabel), preview.downloadLabel);

  const images = await waitFor(`
    return new Promise((resolve) => {
      const poster = document.getElementById("poster");
      const avatar = document.getElementById("avatar");
      const done = () => resolve({
        poster: poster.hidden || poster.naturalWidth > 0,
        avatar: avatar.hidden || avatar.naturalWidth > 0
      });
      if ((poster.hidden || poster.complete) && (avatar.hidden || avatar.complete)) return done();
      setTimeout(done, 6000);
    });
  `, { timeout: 9000, label: '图片加载' });
  check('封面图与头像加载成功', images.poster && images.avatar, JSON.stringify(images));
  await sleep(250);
  await screenshot('11-firefox-popup-preview.png');

  /* ============================ 弹窗：下载 ============================ */
  console.log('\n[3] Firefox 弹窗 · 真实下载 720p');
  await evaluate('document.getElementById("download").click(); return true;');
  let sawProgress = false;
  const started = Date.now();
  while (Date.now() - started < 8000) {
    const st = await evaluate(`
      return {
        progress: !document.getElementById("view-progress").hidden,
        done: !document.getElementById("view-done").hidden,
        err: !document.getElementById("view-error").hidden
      };
    `);
    if (st.progress) {
      sawProgress = true;
      await screenshot('12-firefox-popup-progress.png');
      break;
    }
    if (st.done || st.err) break;
    await sleep(30);
  }
  await waitFor('return !document.getElementById("view-done").hidden || !document.getElementById("view-error").hidden;', {
    timeout: 90000,
    label: '下载完成'
  });
  const done = await evaluate(`
    return {
      done: !document.getElementById("view-done").hidden,
      error: document.title + " | " + (document.getElementById("error-text").textContent || ""),
      name: document.getElementById("done-name").textContent,
      meta: document.getElementById("done-meta").textContent,
      historyCount: document.querySelectorAll("#history-list .hist-item").length,
      historyStatus: document.querySelector("#history-list .hist-status")?.textContent || ""
    };
  `);
  check('Firefox 下载完成并显示完成态', done.done && /kogurugamesbrog_2132398527112491358_720p\.mp4$/.test(done.name), done.done ? `${done.name} · ${done.meta}` : done.error);
  check('最近下载出现已完成记录', done.historyCount >= 1 && done.historyStatus === '已完成', `${done.historyCount} 条 / ${done.historyStatus}`);
  await sleep(300);
  await screenshot('13-firefox-popup-done.png');

  const expected = path.join(downloadsDir, 'x-downloads', 'kogurugamesbrog_2132398527112491358_720p.mp4');
  let fileOk = false;
  let size = 0;
  let header = '';
  if (fs.existsSync(expected)) {
    size = fs.statSync(expected).size;
    const head = Buffer.alloc(12);
    const fd = fs.openSync(expected, 'r');
    fs.readSync(fd, head, 0, 12, 0);
    fs.closeSync(fd);
    header = head.subarray(4, 8).toString('ascii');
    fileOk = size > 100000 && header === 'ftyp';
  }
  check(
    '文件写入 下载/x-downloads 且为有效 MP4',
    fileOk,
    fs.existsSync(expected) ? `${expected} (${(size / 1048576).toFixed(2)} MB, ${header})` : `文件不存在：${expected}`
  );

  const badge = await evaluate('return await browser.action.getBadgeText({});');
  check('后台角标显示完成 ✓', badge === '✓', JSON.stringify(badge));
  check('进度条被渲染（捕获到下载中状态）', sawProgress, sawProgress ? '已截图' : '下载过快，未捕获到进度态');

  /* ============================ 弹窗：错误提示 ============================ */
  console.log('\n[4] Firefox 弹窗 · 错误提示');
  await evaluate('document.getElementById("again").click(); return true;');
  await evaluate(`
    const input = document.getElementById("url");
    input.value = "https://example.com/not-a-tweet";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    document.getElementById("form").requestSubmit();
    return true;
  `);
  await waitFor('return !document.getElementById("view-error").hidden;', { label: '错误态' });
  const errText = await evaluate('return document.getElementById("error-text").textContent;');
  check('非法链接给出明确中文提示', /无法识别链接/.test(errText), errText);

  /* ============================ 设置页 ============================ */
  console.log('\n[5] Firefox 设置页 · 浅色 / 深色 / 自动保存');
  await navigate(`moz-extension://${uuid}/src/options/options.html`);
  await waitFor('return document.getElementById("name-preview").textContent.includes("x_user");', { label: '设置页初始化' });
  const opt = await evaluate(`
    return {
      version: document.getElementById("version").textContent,
      quality: document.querySelector('#quality-seg button[aria-checked="true"]')?.textContent,
      historyText: document.getElementById("history-text").textContent,
      permText: document.getElementById("perm-text").textContent,
      bg: getComputedStyle(document.body).backgroundColor
    };
  `);
  check('设置页渲染正常（默认值 / 历史 / 权限）', opt.version === 'v2.1.0' && opt.quality === '最佳' && /已保存 1 条下载记录/.test(opt.historyText), JSON.stringify(opt));
  await client.send('WebDriver:SetWindowRect', { width: 980, height: 920 });
  await sleep(300);
  await screenshot('14-firefox-options-light.png');

  await evaluate('document.querySelector(\'#theme-seg button[data-value="dark"]\').click(); return true;');
  await waitFor('return document.documentElement.dataset.theme === "dark";', { label: '深色主题' });
  await sleep(300);
  const darkBg = await evaluate('return getComputedStyle(document.body).backgroundColor;');
  check('设置页深色主题生效', darkBg !== opt.bg, `${opt.bg} → ${darkBg}`);
  await screenshot('15-firefox-options-dark.png');

  await evaluate(`
    const input = document.getElementById("subdir");
    input.value = "videos/ff";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
    document.querySelector('#name-styles button[data-value="id"]').click();
    return true;
  `);
  await waitFor('return document.getElementById("name-preview").textContent.includes("videos/ff") && document.getElementById("name-preview").textContent.includes("x_1234567890123456789_720p.mp4");', {
    label: '设置联动预览'
  });
  check('修改子目录与命名格式后预览联动并自动保存', true);

  // 回到弹窗验证设置已持久化 + 深色主题
  await client.send('WebDriver:SetWindowRect', { width: 420, height: 700 });
  await navigate(`moz-extension://${uuid}/src/popup/popup.html`);
  await waitFor('return !document.getElementById("view-idle").hidden && !document.getElementById("resolve").disabled;', { label: '弹窗重载' });
  await sleep(300);
  const after = await evaluate(`
    return {
      theme: document.documentElement.dataset.theme,
      saveHint: document.getElementById("save-hint").textContent,
      bg: getComputedStyle(document.body).backgroundColor
    };
  `);
  check('弹窗读取到新的子目录设置与深色主题', after.theme === 'dark' && after.saveHint.includes('videos/ff'), JSON.stringify(after));
  await screenshot('16-firefox-popup-idle-dark.png');
} catch (err) {
  console.error('\nE2E 失败:', err?.stack || err);
  results.push({ name: 'E2E 执行', ok: false, detail: String(err?.message || err) });
} finally {
  await cleanup();
}

const failed = results.filter((r) => !r.ok);
console.log(`\n===== Firefox 结果：${results.length - failed.length}/${results.length} 通过 =====`);
if (failed.length) {
  for (const f of failed) console.log(`❌ ${f.name} ${f.detail}`);
  process.exit(1);
}
process.exit(0);
