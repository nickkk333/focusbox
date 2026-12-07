/* ==========================================================================
   FocusBox · 随记媒体（图片 / 视频）

   媒体二进制保存在 IndexedDB，随记本身只保存附件元数据，因此：
   - localStorage 不会被大文件撑爆；
   - 备份导出时把媒体转成 data URL 一起写入 JSON；
   - 导入时先恢复随记，再把媒体写回 IndexedDB。
   ========================================================================== */

const DB_NAME = 'focusbox-media';
const DB_VERSION = 1;
const STORE_NAME = 'files';
const MAX_IMAGE_BYTES = 12 * 1024 * 1024;
const MAX_VIDEO_BYTES = 50 * 1024 * 1024;
const MAX_IMAGE_EDGE = 1600;
const IMAGE_QUALITY = 0.82;

const memoryStore = new Map();
const urlCache = new Map();
let dbPromise = null;

function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      resolve(null);
      return;
    }
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'id' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('无法打开本地媒体库'));
  }).catch(() => null);
  return dbPromise;
}

async function withStore(mode, action) {
  const db = await openDb();
  if (!db) return null;
  return new Promise((resolve, reject) => {
    let transaction;
    try {
      transaction = db.transaction(STORE_NAME, mode);
    } catch (error) {
      reject(error);
      return;
    }
    const store = transaction.objectStore(STORE_NAME);
    let result = null;
    try {
      result = action(store);
    } catch (error) {
      reject(error);
      return;
    }
    transaction.oncomplete = () => resolve(result);
    transaction.onerror = () => reject(transaction.error || new Error('本地媒体读写失败'));
    transaction.onabort = () => reject(transaction.error || new Error('本地媒体写入被中止'));
  });
}

function requestResult(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result || null);
    request.onerror = () => reject(request.error || new Error('本地媒体读取失败'));
  });
}

function safeFileName(name, fallback) {
  const text = String(name || '').trim();
  return (text || fallback).slice(0, 120);
}

export function generateMediaId() {
  return `m${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
}

export async function putMedia(id, blob) {
  if (!id || !(blob instanceof Blob)) throw new Error('媒体数据无效');
  const db = await openDb();
  if (!db) {
    memoryStore.set(id, blob);
    return blob;
  }
  await withStore('readwrite', (store) => store.put({ id, blob }));
  return blob;
}

export async function getMediaBlob(id) {
  if (!id) return null;
  const db = await openDb();
  if (!db) return memoryStore.get(id) || null;
  try {
    const record = await new Promise((resolve, reject) => {
      const transaction = db.transaction(STORE_NAME, 'readonly');
      const request = transaction.objectStore(STORE_NAME).get(id);
      requestResult(request).then(resolve, reject);
    });
    return record && record.blob instanceof Blob ? record.blob : null;
  } catch (_) {
    return null;
  }
}

export async function getMediaUrl(id) {
  if (!id) return '';
  if (urlCache.has(id)) return urlCache.get(id);
  const blob = await getMediaBlob(id);
  if (!blob) return '';
  const url = URL.createObjectURL(blob);
  urlCache.set(id, url);
  return url;
}

export async function deleteMedia(id) {
  if (!id) return;
  if (urlCache.has(id)) {
    URL.revokeObjectURL(urlCache.get(id));
    urlCache.delete(id);
  }
  const db = await openDb();
  if (!db) {
    memoryStore.delete(id);
    return;
  }
  try {
    await withStore('readwrite', (store) => store.delete(id));
  } catch (_) {
    /* 单个媒体删除失败不影响随记本身 */
  }
}

export async function deleteMediaMany(ids) {
  const list = Array.isArray(ids) ? ids : [ids];
  for (const id of list) await deleteMedia(id);
}

async function allMediaIds() {
  const db = await openDb();
  if (!db) return [...memoryStore.keys()];
  try {
    return await new Promise((resolve, reject) => {
      const transaction = db.transaction(STORE_NAME, 'readonly');
      const request = transaction.objectStore(STORE_NAME).getAllKeys();
      requestResult(request).then((keys) => resolve(Array.isArray(keys) ? keys.map(String) : []), reject);
    });
  } catch (_) {
    return [];
  }
}

/** 删除没有被任何随记引用的媒体，避免导入 / 删除后留下孤儿文件。 */
export async function pruneMedia(keepIds) {
  const keep = keepIds instanceof Set ? keepIds : new Set(Array.isArray(keepIds) ? keepIds : []);
  const ids = await allMediaIds();
  let removed = 0;
  for (const id of ids) {
    if (keep.has(id)) continue;
    await deleteMedia(id);
    removed += 1;
  }
  return removed;
}

export async function clearMedia() {
  const ids = await allMediaIds();
  for (const id of ids) await deleteMedia(id);
}

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error || new Error('读取媒体失败'));
    reader.readAsDataURL(blob);
  });
}

function dataUrlToBlob(dataUrl) {
  const text = String(dataUrl || '');
  const comma = text.indexOf(',');
  if (comma <= 0) throw new Error('媒体数据格式错误');
  const head = text.slice(0, comma);
  const body = text.slice(comma + 1);
  const mime = /data:([^;]+)/i.exec(head)?.[1] || 'application/octet-stream';
  const binary = atob(body);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return new Blob([bytes], { type: mime });
}

/** 把随记中引用的媒体导出为可写入 JSON 的 data URL 列表。 */
export async function exportMedia(attachments) {
  const seen = new Set();
  const items = [];
  for (const attachment of Array.isArray(attachments) ? attachments : []) {
    const id = attachment && attachment.id;
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const blob = await getMediaBlob(id);
    if (!blob) continue;
    items.push({
      id,
      kind: attachment.kind === 'video' ? 'video' : 'image',
      name: safeFileName(attachment.name, attachment.kind === 'video' ? '视频' : '图片'),
      mime: blob.type || attachment.mime || 'application/octet-stream',
      data: await blobToDataUrl(blob),
    });
  }
  return items;
}

/** 备份导入：把 data URL 媒体写回 IndexedDB。 */
export async function importMedia(items) {
  let imported = 0;
  for (const item of Array.isArray(items) ? items : []) {
    const id = String(item?.id || '').trim();
    if (!/^[A-Za-z0-9_-]{6,80}$/.test(id) || typeof item?.data !== 'string') continue;
    try {
      const blob = dataUrlToBlob(item.data);
      if (!blob.size) continue;
      await putMedia(id, blob);
      imported += 1;
    } catch (_) {
      /* 跳过损坏的媒体，其余照常恢复 */
    }
  }
  return imported;
}

function loadImageElement(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => {
      URL.revokeObjectURL(url);
      resolve(image);
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('无法读取这张图片'));
    };
    image.src = url;
  });
}

async function compressImage(file) {
  if (!/^image\//.test(file.type) || file.type === 'image/gif' || file.type === 'image/svg+xml') {
    return file;
  }
  let image;
  try {
    image = await loadImageElement(file);
  } catch (_) {
    return file;
  }
  const width = image.naturalWidth || image.width;
  const height = image.naturalHeight || image.height;
  if (!width || !height) return file;
  const scale = Math.min(1, MAX_IMAGE_EDGE / Math.max(width, height));
  const targetWidth = Math.max(1, Math.round(width * scale));
  const targetHeight = Math.max(1, Math.round(height * scale));
  const canvas = document.createElement('canvas');
  canvas.width = targetWidth;
  canvas.height = targetHeight;
  const context = canvas.getContext('2d');
  if (!context) return file;
  // 统一铺白底，避免透明 PNG 转 JPEG 后出现黑块。
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, targetWidth, targetHeight);
  context.drawImage(image, 0, 0, targetWidth, targetHeight);
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', IMAGE_QUALITY));
  if (!blob) return file;
  if (file.size <= blob.size && file.size <= 2 * 1024 * 1024) return file;
  const base = safeFileName(file.name, '图片').replace(/\.[^.]+$/, '');
  return new File([blob], `${base}.jpg`, { type: 'image/jpeg', lastModified: Date.now() });
}

function probeVideo(file) {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const video = document.createElement('video');
    let settled = false;
    const finish = (info) => {
      if (settled) return;
      settled = true;
      URL.revokeObjectURL(url);
      video.removeAttribute('src');
      resolve(info);
    };
    video.preload = 'metadata';
    video.muted = true;
    video.playsInline = true;
    video.onloadedmetadata = () =>
      finish({
        width: video.videoWidth || null,
        height: video.videoHeight || null,
        duration: Number.isFinite(video.duration) ? video.duration : null,
      });
    video.onerror = () => finish({ width: null, height: null, duration: null });
    video.src = url;
  });
}

/**
 * 处理用户选择或拍摄到的文件，返回可直接存入随记的附件元数据。
 * 图片会等比压缩到最长边 1600px，视频原样保留并限制大小。
 */
export async function prepareAttachment(file) {
  if (!(file instanceof File) && !(file instanceof Blob)) throw new Error('媒体文件无效');
  const type = String(file.type || '');
  const kind = type.startsWith('video/') ? 'video' : type.startsWith('image/') ? 'image' : '';
  if (!kind) throw new Error('只支持图片或视频文件');

  let blob = file;
  let width = null;
  let height = null;
  let duration = null;

  if (kind === 'image') {
    blob = await compressImage(file);
    if (blob.size > MAX_IMAGE_BYTES) throw new Error('图片处理后仍然超过 12MB，请换一张');
    const image = await loadImageElement(blob).catch(() => null);
    if (image) {
      width = image.naturalWidth || image.width || null;
      height = image.naturalHeight || image.height || null;
    }
  } else {
    if (blob.size > MAX_VIDEO_BYTES) throw new Error('视频不能超过 50MB，请拍短一点或换一个文件');
    const info = await probeVideo(blob);
    width = info.width;
    height = info.height;
    duration = info.duration;
  }

  const fallbackName = kind === 'video' ? `视频-${Date.now()}.mp4` : `图片-${Date.now()}.jpg`;
  return {
    meta: {
      id: generateMediaId(),
      kind,
      name: safeFileName(blob.name || file.name, fallbackName),
      mime: blob.type || type || (kind === 'video' ? 'video/mp4' : 'image/jpeg'),
      size: blob.size,
      width,
      height,
      duration: duration === null ? null : Math.round(duration * 10) / 10,
    },
    blob,
  };
}

export function attachmentMeta(attachment) {
  return {
    id: attachment.id,
    kind: attachment.kind,
    name: attachment.name,
    mime: attachment.mime,
    size: attachment.size,
    width: attachment.width ?? null,
    height: attachment.height ?? null,
    duration: attachment.duration ?? null,
  };
}

export function formatMediaDuration(seconds) {
  const total = Math.max(0, Math.round(Number(seconds) || 0));
  const minutes = Math.floor(total / 60);
  const rest = total % 60;
  return `${minutes}:${String(rest).padStart(2, '0')}`;
}
