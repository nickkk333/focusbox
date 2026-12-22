/* ==========================================================================
   FocusBox 桌面版 · 本地 Web 服务

   用途：
   - 在电脑浏览器里打开与 APK 相同的界面；
   - /api/* 由 APK 同款 local-api.js 在 Node 中响应，数据写入 data/；
   - /webdav/* 作为同源代理访问用户的 WebDAV，避免浏览器 CORS 限制，
     从而让「跨设备同步」在电脑和手机之间共用同一套网盘文件。

   运行：
     npm run desktop
     node desktop/server.mjs --port 8130 --host 127.0.0.1

   只依赖 Node 18+ 自带模块，不安装额外依赖。
   ========================================================================== */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createLocalApi } from '../android/assets/bridge/local-api.js';

const APP_VERSION = '1.9.1';
const GITHUB_REPO = 'nickkk333/focusbox';
const UPDATE_API =
  process.env.FOCUSBOX_UPDATE_API ||
  `https://api.github.com/repos/${GITHUB_REPO}/releases/latest`;

const argv = process.argv.slice(2);
function argValue(name, fallback) {
  const index = argv.indexOf(`--${name}`);
  if (index >= 0 && argv[index + 1]) return argv[index + 1];
  const prefixed = argv.find((item) => item.startsWith(`--${name}=`));
  if (prefixed) return prefixed.slice(name.length + 3);
  return fallback;
}

const PORT = Number(argValue('port', process.env.PORT || 8130)) || 8130;
const HOST = argValue('host', process.env.HOST || '127.0.0.1');
const SILENT = argv.includes('--silent') || process.env.FOCUSBOX_SILENT === '1';
// SEA 打包后的 process.execPath 是安装目录里的 exe；开发环境则是 node.exe。
const IS_PACKAGED =
  process.env.FOCUSBOX_PACKAGED === '1' ||
  !/^node(?:\.exe)?$/i.test(path.basename(process.execPath));
const APP_DIR = IS_PACKAGED
  ? path.dirname(process.execPath)
  : process.env.FOCUSBOX_DEV_ROOT || process.cwd();
const PUBLIC_DIR = path.join(APP_DIR, 'public');
const DATA_DIR =
  process.env.FOCUSBOX_DATA_DIR ||
  (IS_PACKAGED
    ? path.join(process.env.LOCALAPPDATA || APP_DIR, 'FocusBox', 'data')
    : path.join(APP_DIR, 'data'));
const DATA_FILE = path.join(DATA_DIR, 'focusbox-desktop-data.json');
const LOG_DIR = path.join(DATA_DIR, 'logs');
const LOG_FILE = path.join(LOG_DIR, 'desktop.log');
const UPDATE_FILE = path.join(DATA_DIR, 'desktop-update.json');
const BROWSER_HOST =
  HOST === '0.0.0.0' ? '127.0.0.1' : HOST === '127.0.0.1' ? 'localhost' : HOST;
const APP_URL = `http://${BROWSER_HOST}:${PORT}`;
const SHOULD_OPEN = !SILENT && (IS_PACKAGED || argv.includes('--open'));
const NATIVE_TRAY =
  process.env.FOCUSBOX_TRAY_EXE || path.join(APP_DIR, 'FocusBoxTray.exe');
const RECORDING_DIR = path.join(DATA_DIR, 'recordings');

/* -------------------------------------------------------------------------- */
/* 日志                                                                        */
/* -------------------------------------------------------------------------- */

function writeLog(level, args) {
  const text = `[${new Date().toISOString()}] ${level} ${args
    .map((item) => {
      if (item instanceof Error) return item.stack || item.message;
      if (typeof item === 'string') return item;
      try {
        return JSON.stringify(item);
      } catch (_) {
        return String(item);
      }
    })
    .join(' ')}`;
  // GUI 子系统的 EXE 没有控制台，console 写入失败时只写日志文件。
  if (!IS_PACKAGED || !SILENT) {
    try {
      console.log(text);
    } catch (_) {
      /* 忽略无控制台时的输出错误 */
    }
  }
  try {
    fs.mkdirSync(LOG_DIR, { recursive: true });
    fs.appendFileSync(LOG_FILE, `${text}\n`);
  } catch (_) {
    /* 日志写入失败不影响服务 */
  }
}

function log(...args) {
  writeLog('INFO', args);
}

function logError(...args) {
  writeLog('ERROR', args);
}

function prepareLogFile() {
  try {
    if (fs.statSync(LOG_FILE).size > 2 * 1024 * 1024) {
      fs.writeFileSync(LOG_FILE, '');
    }
  } catch (_) {
    /* 首次启动没有日志文件是正常的 */
  }
}

/* -------------------------------------------------------------------------- */
/* 数据存储                                                                    */
/* -------------------------------------------------------------------------- */

fs.mkdirSync(DATA_DIR, { recursive: true });

let store = {};
try {
  store = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8') || '{}');
  if (!store || typeof store !== 'object' || Array.isArray(store)) store = {};
} catch (_) {
  store = {};
}

function persistStore() {
  const text = JSON.stringify(store);
  try {
    if (fs.existsSync(DATA_FILE)) {
      fs.copyFileSync(DATA_FILE, `${DATA_FILE}.bak`);
    }
    fs.writeFileSync(DATA_FILE, text, 'utf8');
  } catch (error) {
    logError('写入桌面数据失败：', error.message);
  }
}

const storage = {
  getItem(key) {
    return Object.prototype.hasOwnProperty.call(store, key) ? store[key] : null;
  },
  setItem(key, value) {
    store[key] = String(value);
    persistStore();
  },
  removeItem(key) {
    delete store[key];
    persistStore();
  },
};

const api = createLocalApi({ storage, seed: false });

/* -------------------------------------------------------------------------- */
/* 桌面版自动更新                                                              */
/* -------------------------------------------------------------------------- */

let updateState = {
  status: 'idle',
  checkedAt: '',
  latestVersion: '',
  setupName: '',
  error: '',
};
let updateInProgress = false;

function loadUpdateState() {
  try {
    const data = JSON.parse(fs.readFileSync(UPDATE_FILE, 'utf8'));
    if (data && typeof data === 'object') updateState = { ...updateState, ...data };
  } catch (_) {
    /* 首次启动没有更新状态文件 */
  }
}

function saveUpdateState(patch) {
  updateState = { ...updateState, ...patch };
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(UPDATE_FILE, JSON.stringify(updateState), 'utf8');
  } catch (error) {
    logError('写入更新状态失败：', error.message);
  }
  return updateState;
}

function versionParts(value) {
  return String(value || '')
    .replace(/^v/i, '')
    .split('-')[0]
    .split('.')
    .map((part) => Number.parseInt(part, 10) || 0);
}

function isNewerVersion(latest, current) {
  const left = versionParts(latest);
  const right = versionParts(current);
  for (let index = 0; index < 3; index += 1) {
    if ((left[index] || 0) !== (right[index] || 0)) {
      return (left[index] || 0) > (right[index] || 0);
    }
  }
  return false;
}

function sha256File(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

async function checkDesktopUpdate() {
  if (!IS_PACKAGED || updateInProgress) return updateState;
  updateInProgress = true;
  const checkedAt = new Date().toISOString();
  saveUpdateState({ status: 'checking', checkedAt, error: '' });
  try {
    const response = await fetch(UPDATE_API, {
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': `FocusBoxDesktop/${APP_VERSION}`,
      },
      signal: timeoutSignal(30000),
    });
    if (!response.ok) throw new Error(`GitHub 返回 HTTP ${response.status}`);
    const release = await response.json();
    const latest = String(release.tag_name || '').replace(/^v/i, '');
    if (!latest) throw new Error('无法读取最新版本号');
    if (!isNewerVersion(latest, APP_VERSION)) {
      saveUpdateState({
        status: 'latest',
        checkedAt: new Date().toISOString(),
        latestVersion: latest,
        error: '',
      });
      return updateState;
    }

    const assets = Array.isArray(release.assets) ? release.assets : [];
    const expectedName = `focusbox-desktop-setup-${latest}.exe`;
    const asset =
      assets.find((item) => item.name === expectedName) ||
      assets.find((item) => /^focusbox-desktop-setup-.+\.exe$/i.test(item.name));
    if (!asset) {
      saveUpdateState({
        status: 'no-package',
        checkedAt: new Date().toISOString(),
        latestVersion: latest,
        error: '',
      });
      log('发现新版本', latest, '，但该 Release 没有桌面安装包，稍后再检查');
      return updateState;
    }

    const updateDir = path.join(DATA_DIR, 'update');
    fs.mkdirSync(updateDir, { recursive: true });
    const setupPath = path.join(updateDir, asset.name);
    const tempPath = `${setupPath}.part`;
    saveUpdateState({
      status: 'downloading',
      checkedAt: new Date().toISOString(),
      latestVersion: latest,
      setupName: asset.name,
      error: '',
    });
    log('发现桌面版新版本', latest, '，正在下载', asset.name);

    const download = await fetch(asset.browser_download_url, {
      headers: { 'User-Agent': `FocusBoxDesktop/${APP_VERSION}` },
      signal: timeoutSignal(30 * 60 * 1000),
    });
    if (!download.ok) throw new Error(`下载安装包失败（HTTP ${download.status}）`);
    fs.rmSync(tempPath, { force: true });
    await pipeline(Readable.fromWeb(download.body), fs.createWriteStream(tempPath));

    const shaAsset = assets.find((item) => item.name === `${asset.name}.sha256`);
    if (shaAsset) {
      const shaResponse = await fetch(shaAsset.browser_download_url, {
        headers: { 'User-Agent': `FocusBoxDesktop/${APP_VERSION}` },
        signal: timeoutSignal(30000),
      });
      if (shaResponse.ok) {
        const text = await shaResponse.text();
        const expected = String(text).trim().split(/\s+/)[0].toLowerCase();
        const actual = sha256File(tempPath);
        if (expected && expected !== actual) {
          throw new Error('安装包 SHA-256 校验失败');
        }
      }
    }

    fs.rmSync(setupPath, { force: true });
    fs.renameSync(tempPath, setupPath);
    saveUpdateState({
      status: 'installing',
      checkedAt: new Date().toISOString(),
      latestVersion: latest,
      setupName: asset.name,
      error: '',
    });
    log('桌面版安装包已准备好，正在静默安装', latest);
    const child = spawn(setupPath, ['/S', '/AUTOUPDATE=1'], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    child.unref();
    setTimeout(() => process.exit(0), 1800);
    return updateState;
  } catch (error) {
    logError('桌面版自动更新失败：', error.message);
    return saveUpdateState({
      status: 'error',
      checkedAt: new Date().toISOString(),
      error: error.message,
    });
  } finally {
    updateInProgress = false;
  }
}

/* -------------------------------------------------------------------------- */
/* 桌面版原生录音（不依赖浏览器的麦克风权限）                                  */
/* -------------------------------------------------------------------------- */

let activeRecording = null;

function nativeRecordingAvailable() {
  try {
    return fs.statSync(NATIVE_TRAY).isFile();
  } catch (_) {
    return false;
  }
}

function cleanupRecordingDir() {
  try {
    fs.rmSync(RECORDING_DIR, { recursive: true, force: true });
  } catch (_) {
    /* 清理失败不影响启动 */
  }
}

function recordingFileName() {
  const now = new Date();
  const pad = (value) => String(value).padStart(2, '0');
  return `录音-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}.wav`;
}

function nativeRecordingError(code, stderr) {
  const messages = {
    2: '未检测到麦克风，请连接麦克风后重试',
    3: '麦克风被其他程序占用，请关闭占用麦克风的程序后重试',
    4: '无法打开麦克风，请检查 Windows 的麦克风权限设置',
    5: '无法保存录音文件',
  };
  const message =
    messages[code] ||
    String(stderr || '').trim() ||
    '无法打开麦克风，请检查 Windows 的麦克风权限设置';
  const error = new Error(message.replace(/^[^:：]+[:：]\s*/, ''));
  error.status = 500;
  return error;
}

function waitForExit(child, timeoutMs) {
  if (child.exitCode !== null) return Promise.resolve(child.exitCode);
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch (_) {
        /* 进程可能已经退出 */
      }
      resolve(-1);
    }, timeoutMs);
    child.once('exit', (code) => {
      clearTimeout(timer);
      resolve(code);
    });
  });
}

async function startNativeRecording() {
  if (!nativeRecordingAvailable()) {
    const error = new Error('桌面录音组件未安装，请重新安装 FocusBox 桌面版');
    error.status = 503;
    throw error;
  }
  if (activeRecording) {
    const error = new Error('已有录音正在进行，请先结束当前录音');
    error.status = 409;
    throw error;
  }

  fs.mkdirSync(RECORDING_DIR, { recursive: true });
  const id = crypto.randomUUID();
  const file = path.join(RECORDING_DIR, `${id}.wav`);
  const child = spawn(NATIVE_TRAY, ['--record', file], {
    cwd: APP_DIR,
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  let stderr = '';
  child.stderr.on('data', (chunk) => {
    stderr += chunk;
  });

  await new Promise((resolve, reject) => {
    let settled = false;
    const finish = (callback, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      callback(value);
    };
    const timer = setTimeout(() => {
      finish(reject, new Error('录音启动超时，请稍后重试'));
    }, 8000);
    child.stdout.on('data', (chunk) => {
      if (String(chunk).includes('READY')) finish(resolve);
    });
    child.once('error', (error) => finish(reject, error));
    child.once('exit', (code) => finish(reject, nativeRecordingError(code, stderr)));
  }).catch((error) => {
    try {
      child.kill();
    } catch (_) {
      /* 进程可能已经退出 */
    }
    if (!error.status) error.status = 500;
    throw error;
  });

  const session = {
    id,
    file,
    child,
    stderr: () => stderr,
    startedAt: Date.now(),
  };
  activeRecording = session;
  child.once('exit', () => {
    if (activeRecording === session) session.exited = true;
  });
  log('开始桌面原生录音：', id);
  return { id, mime: 'audio/wav' };
}

async function stopNativeRecording(id) {
  const session = activeRecording;
  if (!session || session.id !== id) {
    const error = new Error('没有找到正在进行的录音');
    error.status = 404;
    throw error;
  }
  activeRecording = null;

  try {
    session.child.stdin.write('stop\n');
    session.child.stdin.end();
  } catch (_) {
    /* 进程可能已经退出 */
  }

  const code = await waitForExit(session.child, 10000);
  if (code !== 0) throw nativeRecordingError(code, session.stderr());

  let stat = null;
  try {
    stat = fs.statSync(session.file);
  } catch (_) {
    stat = null;
  }
  if (!stat || stat.size <= 44) {
    fs.rmSync(session.file, { force: true });
    const error = new Error('没有录到声音，请检查麦克风是否被静音');
    error.status = 500;
    throw error;
  }

  const duration = Math.round(((stat.size - 44) / 88200) * 10) / 10;
  log('桌面原生录音完成：', id, `${duration}s`, `${stat.size} bytes`);
  return {
    ok: true,
    id,
    url: `/api/desktop/recording/file/${id}`,
    mime: 'audio/wav',
    size: stat.size,
    duration,
    name: recordingFileName(),
  };
}

function cancelNativeRecording(id) {
  const session = activeRecording;
  if (session && session.id === id) {
    activeRecording = null;
    try {
      session.child.stdin.write('stop\n');
      session.child.stdin.end();
    } catch (_) {
      /* 进程可能已经退出 */
    }
    waitForExit(session.child, 5000)
      .catch(() => {})
      .finally(() => fs.rmSync(session.file, { force: true }));
  } else {
    fs.rmSync(path.join(RECORDING_DIR, `${id}.wav`), { force: true });
  }
}

function serveRecordingFile(req, res, url) {
  const match = /^\/api\/desktop\/recording\/file\/([0-9a-f-]{36})$/.exec(url.pathname);
  const file = match ? path.join(RECORDING_DIR, `${match[1]}.wav`) : '';
  let stat = null;
  try {
    stat = file ? fs.statSync(file) : null;
  } catch (_) {
    stat = null;
  }
  if (!stat || !stat.isFile()) {
    sendJson(res, 404, { error: '录音文件不存在或已被清理' });
    return;
  }
  res.writeHead(200, {
    'Content-Type': 'audio/wav',
    'Content-Length': stat.size,
    'Cache-Control': 'no-store',
  });
  const stream = fs.createReadStream(file);
  stream.pipe(res);
  res.on('finish', () => {
    // 留出一点时间供页面重试读取，然后删除临时文件。
    setTimeout(() => fs.rmSync(file, { force: true }), 60000);
  });
}

/* -------------------------------------------------------------------------- */
/* 工具                                                                        */
/* -------------------------------------------------------------------------- */

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function readBody(req, limit = 64 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error('请求内容过大'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function readJson(req) {
  const buffer = await readBody(req);
  if (!buffer.length) return {};
  return JSON.parse(buffer.toString('utf8'));
}

function safeTarget(raw) {
  let url;
  try {
    url = new URL(String(raw || ''));
  } catch (_) {
    throw new Error('WebDAV 地址无效');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('WebDAV 地址只支持 http:// 或 https://');
  }
  return url.toString();
}

function cleanHeaders(input) {
  const headers = {};
  for (const [key, value] of Object.entries(input || {})) {
    const name = String(key).toLowerCase();
    if (['host', 'connection', 'content-length', 'accept-encoding'].includes(name)) continue;
    if (value === undefined || value === null) continue;
    headers[key] = String(value);
  }
  return headers;
}

function timeoutSignal(ms = 10 * 60 * 1000) {
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
    return AbortSignal.timeout(ms);
  }
  return undefined;
}

function openBrowser(url) {
  try {
    const command =
      process.platform === 'win32'
        ? 'rundll32.exe'
        : process.platform === 'darwin'
          ? 'open'
          : 'xdg-open';
    const args = process.platform === 'win32' ? ['url.dll,FileProtocolHandler', url] : [url];
    const child = spawn(command, args, {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    child.unref();
  } catch (error) {
    logError('打开浏览器失败：', error.message);
  }
}

async function isAlreadyRunning() {
  try {
    const response = await fetch(`${APP_URL}/api/desktop/status`, {
      signal: timeoutSignal(1500),
    });
    if (!response.ok) return false;
    const data = await response.json();
    return data?.app === 'focusbox-desktop';
  } catch (_) {
    return false;
  }
}

/* -------------------------------------------------------------------------- */
/* WebDAV 代理                                                                 */
/* -------------------------------------------------------------------------- */

async function handleWebdavRequest(req, res) {
  const payload = await readJson(req);
  const method = String(payload.method || 'GET').toUpperCase();
  const target = safeTarget(payload.url);
  const headers = cleanHeaders(payload.headers);
  const body = payload.bodyText === null || payload.bodyText === undefined
    ? undefined
    : String(payload.bodyText);

  const response = await fetch(target, {
    method,
    headers,
    body,
    redirect: 'follow',
    signal: timeoutSignal(),
  });
  const text = await response.text();
  sendJson(res, 200, {
    status: response.status,
    bodyText: text,
    size: Buffer.byteLength(text),
  });
}

async function handleWebdavUpload(req, res, url) {
  const target = safeTarget(url.searchParams.get('url'));
  const headers = cleanHeaders({
    'Content-Type': req.headers['content-type'] || 'application/octet-stream',
    Authorization: req.headers['x-focusbox-authorization'] || '',
  });
  if (!headers.Authorization) delete headers.Authorization;
  // 直接流式转发，避免大视频被读进内存；浏览器会带上 Content-Length。
  if (req.headers['content-length']) headers['Content-Length'] = req.headers['content-length'];

  const response = await fetch(target, {
    method: 'PUT',
    headers,
    body: Readable.toWeb(req),
    duplex: 'half',
    redirect: 'follow',
    signal: timeoutSignal(),
  });
  const text = await response.text();
  const payload = JSON.stringify({
    status: response.status,
    bodyText: text.slice(0, 500),
  });
  res.writeHead(response.ok ? 200 : response.status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

async function handleWebdavDownload(req, res, url) {
  const target = safeTarget(url.searchParams.get('url'));
  const headers = cleanHeaders({
    Authorization: req.headers['x-focusbox-authorization'] || '',
  });
  if (!headers.Authorization) delete headers.Authorization;

  const response = await fetch(target, {
    method: 'GET',
    headers,
    redirect: 'follow',
    signal: timeoutSignal(),
  });

  if (!response.ok) {
    const text = await response.text().catch(() => '');
    const body = text.slice(0, 500);
    res.writeHead(response.status, {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Length': Buffer.byteLength(body),
    });
    res.end(body);
    return;
  }

  res.writeHead(200, {
    'Content-Type': response.headers.get('content-type') || 'application/octet-stream',
    'Cache-Control': 'no-store',
  });
  if (!response.body) {
    res.end();
    return;
  }
  Readable.fromWeb(response.body).pipe(res);
}

/* -------------------------------------------------------------------------- */
/* 静态文件与本地 API                                                          */
/* -------------------------------------------------------------------------- */

async function handleApi(req, res, url) {
  const query = {};
  for (const [key, value] of url.searchParams.entries()) query[key] = value;
  let body = {};
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    const buffer = await readBody(req);
    if (buffer.length) {
      try {
        body = JSON.parse(buffer.toString('utf8'));
      } catch (_) {
        sendJson(res, 400, { error: '请求内容不是有效的 JSON' });
        return;
      }
    }
  }
  const result = await api.handle({
    method: req.method,
    path: url.pathname,
    query,
    body,
    headers: req.headers,
  });
  sendJson(res, result.status || 200, result.data ?? {});
}

function serveStatic(req, res, url) {
  let pathname = decodeURIComponent(url.pathname);
  if (pathname === '/' || pathname === '') pathname = '/index.html';
  const target = path.resolve(PUBLIC_DIR, `.${pathname}`);
  if (!target.startsWith(PUBLIC_DIR + path.sep) && target !== PUBLIC_DIR) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('禁止访问');
    return;
  }
  let stat = null;
  try {
    stat = fs.statSync(target);
  } catch (_) {
    stat = null;
  }
  if (!stat || !stat.isFile()) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('页面不存在');
    return;
  }
  const type = MIME_TYPES[path.extname(target).toLowerCase()] || 'application/octet-stream';
  if (pathname === '/index.html') {
    // 告诉前端当前运行在桌面版中，录音等能力可以走本地服务，免去浏览器麦克风授权。
    let html = fs.readFileSync(target, 'utf8');
    const config = JSON.stringify({
      version: APP_VERSION,
      nativeRecording: nativeRecordingAvailable(),
    });
    html = html.replace(
      /<head(\s[^>]*)?>/i,
      (match) => `${match}\n    <script>window.__FOCUSBOX_DESKTOP__ = ${config};</script>`
    );
    res.writeHead(200, {
      'Content-Type': type,
      'Cache-Control': 'no-store',
      'Content-Length': Buffer.byteLength(html),
    });
    res.end(html);
    return;
  }
  res.writeHead(200, {
    'Content-Type': type,
    'Cache-Control': 'no-store',
    'Content-Length': stat.size,
  });
  fs.createReadStream(target).pipe(res);
}

/* -------------------------------------------------------------------------- */
/* 服务                                                                        */
/* -------------------------------------------------------------------------- */

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  // 只接受同源页面发起的请求，避免用户浏览其他网站时被跨站调用本地接口。
  const origin = req.headers.origin;
  if (origin) {
    let sameOrigin = false;
    try {
      sameOrigin = new URL(origin).host === req.headers.host;
    } catch (_) {
      sameOrigin = false;
    }
    if (!sameOrigin) {
      sendJson(res, 403, { error: '不允许的跨站请求' });
      return;
    }
  }
  try {
    if (url.pathname === '/webdav/request' && req.method === 'POST') {
      await handleWebdavRequest(req, res);
      return;
    }
    if (url.pathname === '/webdav/upload' && req.method === 'PUT') {
      await handleWebdavUpload(req, res, url);
      return;
    }
    if (url.pathname === '/webdav/download' && req.method === 'GET') {
      await handleWebdavDownload(req, res, url);
      return;
    }
    if (url.pathname === '/api/desktop/status') {
      sendJson(res, 200, {
        app: 'focusbox-desktop',
        version: APP_VERSION,
        packaged: IS_PACKAGED,
        dataDir: DATA_DIR,
        nativeRecording: nativeRecordingAvailable(),
        recording: Boolean(activeRecording),
        update: updateState,
      });
      return;
    }
    if (url.pathname === '/api/desktop/shutdown' && req.method === 'POST') {
      if (String(req.headers['x-focusbox-tray'] || '') !== '1') {
        sendJson(res, 403, { error: '不允许的请求' });
        return;
      }
      sendJson(res, 200, { ok: true });
      setTimeout(() => process.exit(0), 200);
      return;
    }
    if (url.pathname === '/api/desktop/recording/start' && req.method === 'POST') {
      try {
        await readJson(req);
        sendJson(res, 200, await startNativeRecording());
      } catch (error) {
        sendJson(res, error.status || 500, { error: error.message });
      }
      return;
    }
    if (url.pathname === '/api/desktop/recording/stop' && req.method === 'POST') {
      try {
        const payload = await readJson(req);
        sendJson(res, 200, await stopNativeRecording(String(payload.id || '')));
      } catch (error) {
        sendJson(res, error.status || 500, { error: error.message });
      }
      return;
    }
    if (url.pathname === '/api/desktop/recording/cancel' && req.method === 'POST') {
      try {
        const payload = await readJson(req);
        cancelNativeRecording(String(payload.id || ''));
        sendJson(res, 200, { ok: true });
      } catch (error) {
        sendJson(res, 500, { error: error.message });
      }
      return;
    }
    if (url.pathname.startsWith('/api/desktop/recording/file/') && req.method === 'GET') {
      serveRecordingFile(req, res, url);
      return;
    }
    if (url.pathname === '/api/desktop/update/check' && req.method === 'POST') {
      checkDesktopUpdate().catch(() => {});
      sendJson(res, 202, { ok: true, status: updateState.status });
      return;
    }
    if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
      await handleApi(req, res, url);
      return;
    }
    serveStatic(req, res, url);
  } catch (error) {
    if (res.headersSent) {
      res.destroy();
      return;
    }
    const status = error?.message === '请求内容过大' ? 413 : 500;
    sendJson(res, status, { error: error?.message || '服务内部错误' });
  }
});

server.on('error', (error) => {
  if (error?.code === 'EADDRINUSE') {
    logError(`端口 ${PORT} 已被占用，可能已有另一个 FocusBox 桌面版在运行`);
    if (SHOULD_OPEN) openBrowser(APP_URL);
    if (IS_PACKAGED) setTimeout(() => process.exit(1), 800);
    return;
  }
  logError('桌面服务错误：', error?.message || error);
});

async function main() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  prepareLogFile();
  loadUpdateState();
  // 上次进程可能在自动更新安装途中退出，重启后不要把「正在安装」当成仍然有效。
  if (['checking', 'downloading', 'installing'].includes(updateState.status)) {
    saveUpdateState({ status: 'idle', error: '' });
  }
  cleanupRecordingDir();

  if (await isAlreadyRunning()) {
    log('FocusBox 桌面版已在运行，直接打开浏览器');
    if (SHOULD_OPEN) openBrowser(APP_URL);
    return;
  }

  server.listen(PORT, HOST, () => {
    const hostLabel = HOST === '0.0.0.0' ? '本机所有网卡' : HOST;
    log('');
    log('专注盒子 桌面版已启动');
    log(`  版本：${APP_VERSION}${IS_PACKAGED ? '（安装版）' : '（开发模式）'}`);
    log(`  访问地址：${APP_URL}`);
    log(`  监听地址：${hostLabel}:${PORT}`);
    log(`  数据文件：${DATA_FILE}`);
    log(`  日志文件：${LOG_FILE}`);
    log('');
    log('第一次使用：打开上面的地址，在「设置 → 网盘备份」填写 WebDAV，');
    log('启用「跨设备同步」并点击「立即同步」，即可与手机交换数据。');
    log('');

    if (SHOULD_OPEN) {
      setTimeout(() => openBrowser(APP_URL), 250);
    }

    if (IS_PACKAGED) {
      // 启动后延迟检查，避免和首次打开页面争抢网络；之后每 6 小时检查一次。
      const firstDelay = Number(process.env.FOCUSBOX_UPDATE_DELAY_MS || 45000) || 45000;
      const first = setTimeout(() => {
        checkDesktopUpdate().catch(() => {});
      }, firstDelay);
      first.unref();
      const timer = setInterval(() => {
        checkDesktopUpdate().catch(() => {});
      }, 6 * 60 * 60 * 1000);
      timer.unref();
    }
  });
}

main().catch((error) => {
  logError('桌面版启动失败：', error);
  process.exitCode = 1;
});

function shutdown() {
  persistStore();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1500).unref();
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
