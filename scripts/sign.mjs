import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ENV_FILE = path.join(ROOT, '.env');
const SIGNED_DIR = path.join(ROOT, 'build', 'signed');

function loadEnv() {
  if (!fs.existsSync(ENV_FILE)) return;
  for (const line of fs.readFileSync(ENV_FILE, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (!match || process.env[match[1]] != null) continue;
    process.env[match[1]] = match[2].replace(/^(['"])(.*)\1$/, '$2');
  }
}

function keepLatestSigned() {
  const files = fs
    .readdirSync(SIGNED_DIR)
    .filter((name) => name.endsWith('.xpi'))
    .map((name) => path.join(SIGNED_DIR, name))
    .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
  if (!files.length) return;
  const version = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8')).version;
  const target = path.join(SIGNED_DIR, `x-video-downloader-signed-${version}.xpi`);
  if (path.resolve(files[0]) !== path.resolve(target)) {
    fs.rmSync(target, { force: true });
    fs.renameSync(files[0], target);
  }
  for (const file of files) {
    if (path.resolve(file) !== path.resolve(target)) fs.rmSync(file, { force: true });
  }
  console.log(`签名包：${path.relative(ROOT, target)}`);
}

loadEnv();

if (!process.env.WEB_EXT_API_KEY || !process.env.WEB_EXT_API_SECRET) {
  console.error('缺少 AMO 凭据：请在项目根目录 .env 中填写 WEB_EXT_API_KEY / WEB_EXT_API_SECRET（可参考 .env.example）');
  process.exit(1);
}

if (!fs.existsSync(path.join(ROOT, 'build', 'unpacked', 'manifest.json'))) {
  console.error('未找到 build/unpacked，请先运行 npm run build');
  process.exit(1);
}

const result = spawnSync(
  'npx',
  ['--yes', 'web-ext', 'sign', '--channel=unlisted', '--source-dir', 'build/unpacked', '--artifacts-dir', 'build/signed'],
  { cwd: ROOT, stdio: 'inherit', shell: true }
);

if (result.status !== 0) process.exit(result.status ?? 1);
keepLatestSigned();
