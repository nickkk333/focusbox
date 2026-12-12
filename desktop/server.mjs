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
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { createLocalApi } from '../android/assets/bridge/local-api.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT, 'public');
const DATA_DIR = path.join(ROOT, 'data');
const DATA_FILE = path.join(DATA_DIR, 'focusbox-desktop-data.json');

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
    console.error('写入桌面数据失败：', error.message);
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

server.listen(PORT, HOST, () => {
  const hostLabel = HOST === '0.0.0.0' ? '本机所有网卡' : HOST;
  console.log('');
  console.log('专注盒子 桌面版已启动');
  console.log(`  访问地址：http://${HOST === '0.0.0.0' ? '127.0.0.1' : HOST}:${PORT}`);
  console.log(`  监听地址：${hostLabel}:${PORT}`);
  console.log(`  数据文件：${DATA_FILE}`);
  console.log('');
  console.log('第一次使用：打开上面的地址，在「设置 → 网盘备份」填写 WebDAV，');
  console.log('启用「跨设备同步」并点击「立即同步」，即可与手机交换数据。');
  console.log('按 Ctrl+C 停止服务。');
  console.log('');
});

function shutdown() {
  persistStore();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1500).unref();
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
