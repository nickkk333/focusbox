/* ==========================================================================
   FocusBox · WebDAV 传输层

   同时服务两种运行环境：
   - Android APK：通过 FocusBoxNative.webdavRequest / webdavBeginUpload 访问网盘，
     绕过 WebView 的跨域限制；
   - 桌面浏览器：通过 desktop/server.mjs 提供的 /webdav/* 同源代理访问网盘，
     避免浏览器对 WebDAV 的 CORS 限制。

   这里只处理连接、目录、上传下载；月度备份与跨设备同步各自在 backup.js /
   sync.js 中实现。
   ========================================================================== */

const CONFIG_KEY = 'focusbox.backup.webdav.v1';
const DEFAULT_DIRECTORY = 'FocusBox';
const UPLOAD_CHUNK = 192 * 1024;
const PROPFIND_BODY =
  '<?xml version="1.0" encoding="utf-8"?>' +
  '<d:propfind xmlns:d="DAV:"><d:prop>' +
  '<d:resourcetype/><d:getcontentlength/><d:getlastmodified/>' +
  '</d:prop></d:propfind>';

let nativeSeq = 0;
const nativePending = new Map();

function pad2(value) {
  return String(value).padStart(2, '0');
}

export function currentMonthKey(date = new Date()) {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}`;
}

export function monthLabel(month) {
  const [year, m] = String(month || '').split('-');
  return year && m ? `${year} 年 ${Number(m)} 月` : String(month || '');
}

export function loadWebdavConfig() {
  let data = null;
  try {
    data = JSON.parse(localStorage.getItem(CONFIG_KEY) || 'null');
  } catch (_) {
    data = null;
  }
  return {
    url: typeof data?.url === 'string' ? data.url : '',
    username: typeof data?.username === 'string' ? data.username : '',
    password: typeof data?.password === 'string' ? data.password : '',
    directory:
      typeof data?.directory === 'string' && data.directory.trim()
        ? data.directory
        : DEFAULT_DIRECTORY,
    lastBackupAt: typeof data?.lastBackupAt === 'string' ? data.lastBackupAt : '',
    lastSyncAt: typeof data?.lastSyncAt === 'string' ? data.lastSyncAt : '',
  };
}

export function saveWebdavConfig(config) {
  const normalized = {
    url: String(config?.url || '').trim().replace(/\/+$/, ''),
    username: String(config?.username || ''),
    password: String(config?.password || ''),
    directory:
      String(config?.directory || DEFAULT_DIRECTORY)
        .trim()
        .replace(/^\/+|\/+$/g, '') || DEFAULT_DIRECTORY,
    lastBackupAt: String(config?.lastBackupAt || ''),
    lastSyncAt: String(config?.lastSyncAt || ''),
  };
  try {
    localStorage.setItem(CONFIG_KEY, JSON.stringify(normalized));
  } catch (_) {
    /* 本地存储不可用时仍然可以使用当前会话配置 */
  }
  return normalized;
}

export function validateConfig(config) {
  const url = String(config?.url || '').trim();
  if (!url) throw new Error('请先填写 WebDAV 地址');
  if (!/^https?:\/\//i.test(url)) throw new Error('WebDAV 地址需要以 http:// 或 https:// 开头');
  return url.replace(/\/+$/, '');
}

function utf8Base64(text) {
  const bytes = new TextEncoder().encode(String(text || ''));
  let binary = '';
  const step = 0x8000;
  for (let index = 0; index < bytes.length; index += step) {
    binary += String.fromCharCode.apply(null, bytes.subarray(index, index + step));
  }
  return btoa(binary);
}

function authHeaders(config) {
  if (!config?.username && !config?.password) return {};
  return {
    Authorization: `Basic ${utf8Base64(`${config.username || ''}:${config.password || ''}`)}`,
  };
}

function encodePath(path) {
  return String(path || '')
    .split('/')
    .filter(Boolean)
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

export function remoteRoot(config) {
  const base = validateConfig(config);
  const directory = String(config.directory || DEFAULT_DIRECTORY)
    .trim()
    .replace(/^\/+|\/+$/g, '');
  return directory ? `${base}/${encodePath(directory)}` : base;
}

export function hasNative() {
  const bridge = typeof window !== 'undefined' ? window.FocusBoxNative : null;
  return Boolean(bridge && typeof bridge.webdavRequest === 'function');
}

function ensureNativeCallback() {
  if (window.__focusboxWebdavResult) return;
  window.__focusboxWebdavResult = (id, resultJson) => {
    const key = String(id);
    const pending = nativePending.get(key);
    if (!pending) return;
    nativePending.delete(key);
    let result;
    try {
      // 原生层正常会传 JSON 字符串；同时兼容直接传对象的情况。
      result =
        typeof resultJson === 'string'
          ? JSON.parse(resultJson || '{}')
          : resultJson && typeof resultJson === 'object'
            ? resultJson
            : JSON.parse('{}');
    } catch (_) {
      pending.reject(new Error('网盘返回数据格式错误'));
      return;
    }
    if (result.ok) pending.resolve(result);
    else pending.reject(new Error(result.error || `网盘请求失败（HTTP ${result.status || 0}）`));
  };
}

function nativeRequest(options) {
  ensureNativeCallback();
  return new Promise((resolve, reject) => {
    const id = `wd${Date.now().toString(36)}${(++nativeSeq).toString(36)}`;
    const timer = setTimeout(() => {
      if (!nativePending.has(id)) return;
      nativePending.delete(id);
      reject(new Error('网盘请求超时，请检查网络或地址'));
    }, options.timeout || 180000);
    nativePending.set(id, {
      resolve: (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      reject: (error) => {
        clearTimeout(timer);
        reject(error);
      },
    });
    try {
      window.FocusBoxNative.webdavRequest(id, JSON.stringify(options));
    } catch (error) {
      clearTimeout(timer);
      nativePending.delete(id);
      reject(error);
    }
  });
}

async function proxyJson(payload) {
  const response = await fetch('/webdav/request', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    cache: 'no-store',
  });
  let data = null;
  try {
    data = await response.json();
  } catch (_) {
    data = null;
  }
  if (!response.ok) {
    throw new Error(data?.error || '桌面同步服务未运行，请先启动 desktop/server.mjs');
  }
  return data || {};
}

function proxyAuthHeader(config) {
  const headers = authHeaders(config);
  return headers.Authorization || '';
}

/**
 * 发起一次 WebDAV 请求。
 * 返回值统一为 { status, ok, bodyText, blob?, size }。
 */
export async function request(
  config,
  { method = 'GET', url, headers = {}, bodyText = null, download = false, timeout } = {}
) {
  const allHeaders = { ...authHeaders(config), ...headers };
  if (hasNative()) {
    const result = await nativeRequest({
      method,
      url,
      headers: allHeaders,
      bodyText: bodyText === null ? null : String(bodyText),
      downloadToTemp: Boolean(download),
      timeout,
    });
    return {
      status: Number(result.status) || 0,
      ok: Number(result.status) >= 200 && Number(result.status) < 300,
      bodyText: typeof result.bodyText === 'string' ? result.bodyText : '',
      tempName: typeof result.tempName === 'string' ? result.tempName : '',
      size: Number(result.size) || 0,
    };
  }

  if (download) {
    const response = await fetch(
      `/webdav/download?url=${encodeURIComponent(url)}`,
      {
        method: 'GET',
        headers: { 'X-FocusBox-Authorization': proxyAuthHeader(config) },
        cache: 'no-store',
      }
    );
    if (!response.ok) {
      let detail = '';
      try {
        detail = await response.text();
      } catch (_) {
        detail = '';
      }
      return { status: response.status, ok: false, bodyText: detail, blob: null, size: 0 };
    }
    const blob = await response.blob();
    return { status: response.status, ok: true, bodyText: '', blob, size: blob.size };
  }

  const result = await proxyJson({
    method,
    url,
    headers: allHeaders,
    bodyText: bodyText === null ? null : String(bodyText),
  });
  return {
    status: Number(result.status) || 0,
    ok: Number(result.status) >= 200 && Number(result.status) < 300,
    bodyText: typeof result.bodyText === 'string' ? result.bodyText : '',
    size: Number(result.size) || 0,
  };
}

export function requestError(action, response) {
  const status = Number(response?.status) || 0;
  if (status === 401) return new Error(`${action}失败：用户名或密码不正确`);
  if (status === 403) return new Error(`${action}失败：没有写入或读取权限`);
  if (status === 404) return new Error(`${action}失败：路径不存在，请检查 WebDAV 地址与备份目录`);
  if (status === 405) return new Error(`${action}失败：服务器不允许该操作`);
  if (status === 507) return new Error(`${action}失败：网盘空间不足`);
  const detail = String(response?.bodyText || '').trim().slice(0, 160);
  return new Error(`${action}失败（HTTP ${status || '未知'}）${detail ? `：${detail}` : ''}`);
}

function decodeXml(text) {
  return String(text || '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function pathOfHref(href) {
  const text = decodeXml(String(href || '').trim());
  if (!text) return '';
  if (/^https?:\/\//i.test(text)) {
    try {
      return new URL(text).pathname;
    } catch (_) {
      return text;
    }
  }
  return text.split('?')[0].split('#')[0];
}

function lastSegment(href) {
  const path = pathOfHref(href).replace(/\/+$/, '');
  return decodeURIComponent(path.split('/').filter(Boolean).pop() || '');
}

function parsePropfind(xml) {
  const items = [];
  const text = String(xml || '');
  let doc = null;
  try {
    doc = new DOMParser().parseFromString(text, 'application/xml');
  } catch (_) {
    doc = null;
  }
  if (doc && !doc.querySelector('parsererror')) {
    const responses = doc.getElementsByTagNameNS('DAV:', 'response');
    for (const node of responses) {
      const hrefNode = node.getElementsByTagNameNS('DAV:', 'href')[0];
      if (!hrefNode) continue;
      const href = hrefNode.textContent || '';
      const isDir =
        node.getElementsByTagNameNS('DAV:', 'collection').length > 0 ||
        /\/$/.test(pathOfHref(href));
      const lengthNode = node.getElementsByTagNameNS('DAV:', 'getcontentlength')[0];
      items.push({
        href,
        isDir,
        size: lengthNode ? Number(lengthNode.textContent) || 0 : 0,
      });
    }
  }
  if (items.length) return items;

  // 极少数 WebDAV 实现返回非标准 XML，用正则兜底。
  const blocks = text.split(/<[^>]*\bresponses?\b[^>]*>/i).slice(1);
  for (const block of blocks) {
    const match = /<[^>]*\bhref\b[^>]*>([\s\S]*?)<\/[^>]*\bhref\b>/i.exec(block);
    if (!match) continue;
    const href = decodeXml(match[1]).trim();
    items.push({
      href,
      isDir: /<[^>]*\bcollection\b/i.test(block) || /\/$/.test(pathOfHref(href)),
      size: 0,
    });
  }
  return items;
}

export async function propfind(config, url, depth = 1) {
  const response = await request(config, {
    method: 'PROPFIND',
    url,
    headers: {
      Depth: String(depth),
      'Content-Type': 'application/xml; charset=utf-8',
    },
    bodyText: PROPFIND_BODY,
    timeout: 120000,
  });
  if (!response.ok) throw requestError('读取网盘目录', response);
  return parsePropfind(response.bodyText);
}

function directoryHelpError() {
  return new Error(
    '无法创建备份目录：WebDAV 地址所在位置不允许新建文件夹。请把「备份目录」改成网盘里已有的可写目录（例如 共享目录/FocusBox），或把 WebDAV 地址直接填写到该共享目录。'
  );
}

async function directoryExists(config, url) {
  const response = await request(config, {
    method: 'PROPFIND',
    url,
    headers: {
      Depth: '0',
      'Content-Type': 'application/xml; charset=utf-8',
    },
    bodyText: PROPFIND_BODY,
    timeout: 60000,
  });
  if (response.ok) return true;
  if (response.status === 404) return false;
  throw requestError('检查网盘目录', response);
}

export async function ensureDirectory(config, url) {
  const response = await request(config, { method: 'MKCOL', url, timeout: 120000 });
  if (response.ok || response.status === 301 || response.status === 302) return;
  if (response.status === 405) {
    if (await directoryExists(config, url)) return;
    throw directoryHelpError();
  }
  if (response.status === 409) {
    const parent = url.replace(/\/+$/, '').replace(/\/[^/]+$/, '');
    if (!parent || parent === url) throw directoryHelpError();
    await ensureDirectory(config, parent);
    const retry = await request(config, { method: 'MKCOL', url, timeout: 120000 });
    if (retry.ok) return;
    if (retry.status === 405 && (await directoryExists(config, url))) return;
    if (retry.status === 409 || retry.status === 405) throw directoryHelpError();
    throw requestError('创建备份目录', retry);
  }
  throw requestError('创建备份目录', response);
}

export async function testWebdav(config) {
  const normalized = saveWebdavConfig(config);
  const url = validateConfig(normalized);
  const response = await request(normalized, {
    method: 'PROPFIND',
    url,
    headers: {
      Depth: '0',
      'Content-Type': 'application/xml; charset=utf-8',
    },
    bodyText: PROPFIND_BODY,
    timeout: 30000,
  });
  if (!response.ok) throw requestError('连接网盘', response);
  // 连接成功还不够：备份目录必须存在或能创建，否则备份时才发现就太晚了。
  await ensureDirectory(normalized, remoteRoot(normalized));
  return true;
}

export async function listFileNames(config, url) {
  const names = new Set();
  let items = [];
  try {
    items = await propfind(config, url, 1);
  } catch (error) {
    if (/不存在|HTTP 404/.test(error.message)) return names;
    throw error;
  }
  for (const item of items) {
    if (item.isDir) continue;
    const name = lastSegment(item.href);
    if (name) names.add(name);
  }
  return names;
}

function blobSliceToBase64(blob, start, end) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const text = String(reader.result || '');
      const comma = text.indexOf(',');
      resolve(comma >= 0 ? text.slice(comma + 1) : '');
    };
    reader.onerror = () => reject(reader.error || new Error('读取媒体文件失败'));
    reader.readAsDataURL(blob.slice(start, end));
  });
}

function parseBridgeResult(text, fallbackMessage) {
  let result = null;
  try {
    result = JSON.parse(String(text || '{}'));
  } catch (_) {
    result = null;
  }
  if (!result || result.ok !== true) {
    throw new Error(result?.error || fallbackMessage);
  }
  return result;
}

export async function uploadBlob(config, url, blob, mime, onProgress) {
  const type = mime || 'application/octet-stream';
  if (!hasNative()) {
    const response = await fetch(
      `/webdav/upload?url=${encodeURIComponent(url)}`,
      {
        method: 'PUT',
        headers: {
          'Content-Type': type,
          'X-FocusBox-Authorization': proxyAuthHeader(config),
        },
        body: blob,
        cache: 'no-store',
      }
    );
    if (!response.ok) {
      let detail = '';
      try {
        detail = await response.text();
      } catch (_) {
        detail = '';
      }
      throw new Error(`上传附件失败（HTTP ${response.status}）${detail ? `：${detail.slice(0, 120)}` : ''}`);
    }
    onProgress?.(blob.size, blob.size);
    return;
  }

  const bridge = window.FocusBoxNative;
  const id = `up${Date.now().toString(36)}${(++nativeSeq).toString(36)}`;
  const headers = { ...authHeaders(config), 'Content-Type': type };
  parseBridgeResult(
    bridge.webdavBeginUpload(id, url, JSON.stringify(headers), blob.size),
    '无法开始上传附件'
  );
  try {
    for (let start = 0; start < blob.size; start += UPLOAD_CHUNK) {
      const end = Math.min(blob.size, start + UPLOAD_CHUNK);
      const base64 = await blobSliceToBase64(blob, start, end);
      parseBridgeResult(bridge.webdavWriteChunk(id, base64), '上传附件失败');
      onProgress?.(end, blob.size);
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    parseBridgeResult(bridge.webdavEndUpload(id), '上传附件失败');
  } catch (error) {
    try {
      bridge.webdavAbortUpload(id);
    } catch (_) {
      /* 忽略清理失败 */
    }
    throw error;
  }
}

async function readNativeDownloadBlob(response, mime) {
  if (!response.tempName) throw new Error('网盘返回文件为空');
  const name = response.tempName;
  let blob = null;
  try {
    const local = await fetch(`/local-temp/${encodeURIComponent(name)}`, { cache: 'no-store' });
    if (!local.ok) throw new Error('读取下载文件失败');
    blob = await local.blob();
  } finally {
    try {
      window.FocusBoxNative?.deleteTemp?.(name);
    } catch (_) {
      /* 临时文件清理失败不影响恢复 */
    }
  }
  // 原生临时文件与部分 WebDAV 服务的 Content-Type 是 octet-stream，
  // 恢复时按附件元数据重建类型，确保图片、视频能被正确解码显示。
  if (mime && blob.type !== mime) return new Blob([blob], { type: mime });
  return blob;
}

export async function downloadToBlob(config, url, mime) {
  const response = await request(config, {
    method: 'GET',
    url,
    download: true,
    timeout: 600000,
  });
  if (response.status === 404) return null;
  if (!response.ok) throw requestError('下载附件', response);
  if (hasNative()) return readNativeDownloadBlob(response, mime);
  let blob = response.blob;
  if (!blob) throw new Error('网盘返回文件为空');
  if (mime && blob.type !== mime) blob = new Blob([blob], { type: mime });
  return blob;
}
