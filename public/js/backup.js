/* ==========================================================================
   FocusBox · WebDAV 月度备份

   备份结构（云端只增不删，由用户自行在网盘侧管理）：

     <备份目录>/YYYY-MM/records.json
     <备份目录>/YYYY-MM/media/<附件ID>

   - 每月一个文件夹，同月再次备份会覆盖该月的 records.json 与媒体文件。
   - 备份包含全部项目、任务、子任务、打卡、时间记录、随记、附件元数据与设置。
   - 图片 / 视频 / 录音 / 文件等附件单独上传，避免把大文件塞进 JSON。
   - 恢复按记录 ID + 原始时间戳合并，不删除手机上的新数据，也不会重复。
   - 在 APK 中通过原生 HttpURLConnection 访问 WebDAV，绕过 WebView 的跨域限制；
     桌面浏览器调试时退回 fetch（需要服务端允许跨域）。
   ========================================================================== */

import { api } from './api.js';
import { getMediaBlob, putMedia, pruneMedia } from './media.js';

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
    directory: typeof data?.directory === 'string' && data.directory.trim() ? data.directory : DEFAULT_DIRECTORY,
    lastBackupAt: typeof data?.lastBackupAt === 'string' ? data.lastBackupAt : '',
  };
}

export function saveWebdavConfig(config) {
  const normalized = {
    url: String(config?.url || '').trim().replace(/\/+$/, ''),
    username: String(config?.username || ''),
    password: String(config?.password || ''),
    directory: String(config?.directory || DEFAULT_DIRECTORY).trim().replace(/^\/+|\/+$/g, '') || DEFAULT_DIRECTORY,
    lastBackupAt: String(config?.lastBackupAt || ''),
  };
  try {
    localStorage.setItem(CONFIG_KEY, JSON.stringify(normalized));
  } catch (_) {
    /* 本地存储不可用时仍然可以使用当前会话配置 */
  }
  return normalized;
}

function validateConfig(config) {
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
  return { Authorization: `Basic ${utf8Base64(`${config.username || ''}:${config.password || ''}`)}` };
}

function encodePath(path) {
  return String(path || '')
    .split('/')
    .filter(Boolean)
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

function remoteRoot(config) {
  const base = validateConfig(config);
  const directory = String(config.directory || DEFAULT_DIRECTORY).trim().replace(/^\/+|\/+$/g, '');
  return directory ? `${base}/${encodePath(directory)}` : base;
}

function hasNative() {
  const bridge = window.FocusBoxNative;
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

async function request(config, { method = 'GET', url, headers = {}, bodyText = null, download = false, timeout } = {}) {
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

  const response = await fetch(url, {
    method,
    headers: allHeaders,
    body: bodyText === null ? undefined : bodyText,
    cache: 'no-store',
  });
  if (download) {
    const blob = await response.blob();
    return { status: response.status, ok: response.ok, blob, size: blob.size, bodyText: '' };
  }
  const text = await response.text();
  return { status: response.status, ok: response.ok, bodyText: text, size: text.length };
}

function requestError(action, response) {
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

async function propfind(config, url, depth = 1) {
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

async function ensureDirectory(config, url) {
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

async function listFileIds(config, url) {
  const ids = new Set();
  let items = [];
  try {
    items = await propfind(config, url, 1);
  } catch (error) {
    if (/不存在|HTTP 404/.test(error.message)) return ids;
    throw error;
  }
  for (const item of items) {
    if (item.isDir) continue;
    const name = lastSegment(item.href);
    if (name) ids.add(name);
  }
  return ids;
}

export async function listCloudMonths(config) {
  const root = remoteRoot(config);
  await ensureDirectory(config, root);
  const items = await propfind(config, root, 1);
  const months = new Set();
  for (const item of items) {
    if (!item.isDir) continue;
    const name = lastSegment(item.href);
    if (/^\d{4}-\d{2}$/.test(name)) months.add(name);
  }
  return [...months].sort((a, b) => b.localeCompare(a));
}

function collectAttachments(snapshot) {
  const map = new Map();
  for (const memo of Array.isArray(snapshot?.memos) ? snapshot.memos : []) {
    for (const attachment of Array.isArray(memo?.attachments) ? memo.attachments : []) {
      const id = String(attachment?.id || '').trim();
      if (!id || map.has(id)) continue;
      const kind = ['image', 'video', 'audio', 'file'].includes(attachment.kind)
        ? attachment.kind
        : 'file';
      const fallbackMime =
        kind === 'video'
          ? 'video/mp4'
          : kind === 'audio'
            ? 'audio/mp4'
            : kind === 'image'
              ? 'image/jpeg'
              : 'application/octet-stream';
      map.set(id, {
        id,
        kind,
        name: String(attachment.name || ''),
        mime: String(attachment.mime || fallbackMime),
        size: Number(attachment.size) || 0,
        width: attachment.width ?? null,
        height: attachment.height ?? null,
        duration: attachment.duration ?? null,
      });
    }
  }
  return [...map.values()];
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

async function uploadBlob(config, url, blob, mime, onProgress) {
  if (!hasNative()) {
    const response = await fetch(url, {
      method: 'PUT',
      headers: { ...authHeaders(config), 'Content-Type': mime || 'application/octet-stream' },
      body: blob,
      cache: 'no-store',
    });
    if (!response.ok) {
      throw new Error(`上传媒体失败（HTTP ${response.status}）`);
    }
    onProgress?.(blob.size, blob.size);
    return;
  }

  const bridge = window.FocusBoxNative;
  const id = `up${Date.now().toString(36)}${(++nativeSeq).toString(36)}`;
  const headers = { ...authHeaders(config), 'Content-Type': mime || 'application/octet-stream' };
  parseBridgeResult(
    bridge.webdavBeginUpload(id, url, JSON.stringify(headers), blob.size),
    '无法开始上传媒体'
  );
  try {
    for (let start = 0; start < blob.size; start += UPLOAD_CHUNK) {
      const end = Math.min(blob.size, start + UPLOAD_CHUNK);
      const base64 = await blobSliceToBase64(blob, start, end);
      parseBridgeResult(bridge.webdavWriteChunk(id, base64), '上传媒体失败');
      onProgress?.(end, blob.size);
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    parseBridgeResult(bridge.webdavEndUpload(id), '上传媒体失败');
  } catch (error) {
    try {
      bridge.webdavAbortUpload(id);
    } catch (_) {
      /* 忽略清理失败 */
    }
    throw error;
  }
}

async function readDownloadBlob(response, mime) {
  let blob = null;
  if (response.blob) {
    blob = response.blob;
  } else {
    if (!response.tempName) throw new Error('网盘返回文件为空');
    const name = response.tempName;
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
  }
  // 原生临时文件与部分 WebDAV 服务的 Content-Type 是 octet-stream，
  // 恢复时按附件元数据重建类型，确保图片、视频能被正确解码显示。
  if (mime && blob.type !== mime) return new Blob([blob], { type: mime });
  return blob;
}

async function downloadToBlob(config, url, mime) {
  const response = await request(config, {
    method: 'GET',
    url,
    download: true,
    timeout: 600000,
  });
  if (response.status === 404) return null;
  if (!response.ok) throw requestError('下载备份', response);
  return readDownloadBlob(response, mime);
}

export async function backupCurrentMonth(config, onProgress) {
  const normalized = saveWebdavConfig(config);
  const month = currentMonthKey();
  const root = remoteRoot(normalized);
  await ensureDirectory(normalized, root);
  const monthDir = `${root}/${month}`;
  await ensureDirectory(normalized, monthDir);
  const mediaDir = `${monthDir}/media`;
  await ensureDirectory(normalized, mediaDir);

  onProgress?.({ phase: 'snapshot', message: '正在整理本机数据…' });
  const snapshot = await api.get('/api/data/export');
  const attachments = collectAttachments(snapshot);
  const existing = await listFileIds(normalized, mediaDir);

  let uploaded = 0;
  let skipped = 0;
  let missing = 0;
  for (let index = 0; index < attachments.length; index += 1) {
    const attachment = attachments[index];
    if (existing.has(attachment.id)) {
      skipped += 1;
      continue;
    }
    const blob = await getMediaBlob(attachment.id);
    if (!blob) {
      missing += 1;
      continue;
    }
    onProgress?.({
      phase: 'media',
      current: index + 1,
      total: attachments.length,
      message: `正在上传附件 ${index + 1}/${attachments.length}`,
    });
    await uploadBlob(
      normalized,
      `${mediaDir}/${encodeURIComponent(attachment.id)}`,
      blob,
      attachment.mime,
      (done, total) => {
        onProgress?.({
          phase: 'media',
          current: index + 1,
          total: attachments.length,
          percent: total ? Math.round((done / total) * 100) : 100,
          message: `正在上传附件 ${index + 1}/${attachments.length}`,
        });
      }
    );
    uploaded += 1;
  }

  const records = {
    app: 'focusbox',
    version: 3,
    kind: 'monthly-snapshot',
    month,
    exportedAt: new Date().toISOString(),
    snapshot,
    media: attachments,
  };

  onProgress?.({ phase: 'records', message: '正在写入月度备份…' });
  const response = await request(normalized, {
    method: 'PUT',
    url: `${monthDir}/records.json`,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    bodyText: JSON.stringify(records),
    timeout: 180000,
  });
  if (!response.ok) throw requestError('写入月度备份', response);

  normalized.lastBackupAt = new Date().toISOString();
  saveWebdavConfig(normalized);
  return {
    month,
    uploaded,
    skipped,
    missing,
    memos: Array.isArray(snapshot.memos) ? snapshot.memos.length : 0,
    media: attachments.length,
  };
}

export async function restoreCloudMonth(config, month, onProgress) {
  const normalized = saveWebdavConfig(config);
  if (!/^\d{4}-\d{2}$/.test(String(month || ''))) throw new Error('恢复月份格式错误');
  const root = remoteRoot(normalized);
  const monthDir = `${root}/${month}`;

  onProgress?.({ phase: 'records', message: '正在读取云端记录…' });
  const recordsBlob = await downloadToBlob(normalized, `${monthDir}/records.json`);
  if (!recordsBlob) throw new Error('该月份没有找到 records.json 备份');
  const text = await recordsBlob.text();
  let records;
  try {
    records = JSON.parse(text);
  } catch (_) {
    throw new Error('云端备份文件已损坏，无法解析');
  }
  const snapshot = records?.snapshot && typeof records.snapshot === 'object' ? records.snapshot : records;
  if (!snapshot || typeof snapshot !== 'object') throw new Error('云端备份中没有可恢复的数据');

  onProgress?.({ phase: 'merge', message: '正在合并记录…' });
  const merged = await api.post('/api/data/merge', { snapshot });

  const media =
    Array.isArray(records?.media) && records.media.length
      ? records.media
      : collectAttachments(snapshot);
  let restoredMedia = 0;
  let skippedMedia = 0;
  let missingMedia = 0;
  for (let index = 0; index < media.length; index += 1) {
    const item = media[index];
    const id = String(item?.id || '').trim();
    if (!id) continue;
    if (await getMediaBlob(id)) {
      skippedMedia += 1;
      continue;
    }
    onProgress?.({
      phase: 'media',
      current: index + 1,
      total: media.length,
      message: `正在恢复附件 ${index + 1}/${media.length}`,
    });
    const fallbackMime =
      item?.kind === 'video'
        ? 'video/mp4'
        : item?.kind === 'audio'
          ? 'audio/mp4'
          : item?.kind === 'image'
            ? 'image/jpeg'
            : 'application/octet-stream';
    const blob = await downloadToBlob(
      normalized,
      `${monthDir}/media/${encodeURIComponent(id)}`,
      String(item?.mime || fallbackMime)
    );
    if (!blob) {
      missingMedia += 1;
      continue;
    }
    try {
      await putMedia(id, blob);
      restoredMedia += 1;
    } catch (_) {
      // 本机存储空间不足或文件损坏时继续恢复其余媒体。
      missingMedia += 1;
    }
  }

  return {
    month,
    ...merged,
    restoredMedia,
    skippedMedia,
    missingMedia,
  };
}

export async function listLocalMonths() {
  const data = await api.get('/api/data/months');
  return Array.isArray(data?.months) ? data.months : [];
}

export async function deleteLocalMonth(month) {
  if (!/^\d{4}-\d{2}$/.test(String(month || ''))) throw new Error('删除月份格式错误');
  const result = await api.post('/api/data/delete-month', { month });
  const snapshot = await api.get('/api/data/export');
  const keep = new Set();
  for (const memo of Array.isArray(snapshot?.memos) ? snapshot.memos : []) {
    for (const attachment of Array.isArray(memo?.attachments) ? memo.attachments : []) {
      if (attachment?.id) keep.add(attachment.id);
    }
  }
  await pruneMedia(keep);
  return result;
}
