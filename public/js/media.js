/* ==========================================================================
   FocusBox · 随记附件（图片 / 视频 / 录音 / 任意文件）

   附件二进制保存在 IndexedDB，随记本身只保存附件元数据，因此：
   - localStorage 不会被大文件撑爆；
   - 上传的文件按原样保存，不压缩、不转码；
   - WebDAV 备份时附件作为独立文件上传，恢复时再写回 IndexedDB。
   ========================================================================== */

const DB_NAME = 'focusbox-media';
const DB_VERSION = 1;
const STORE_NAME = 'files';
const RECORDING_CHUNK_MS = 1000;
const RECORDING_MIMES = [
  // MP4（AAC）兼容性最好且会写入完整时长信息，优先使用；不支持时退回 WebM。
  'audio/mp4;codecs=mp4a.40.2',
  'audio/mp4',
  'audio/webm;codecs=opus',
  'audio/webm',
  'audio/ogg;codecs=opus',
  'audio/3gpp',
];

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

export function safeFileName(name, fallback) {
  let text = String(name || '')
    .replace(/[\u0000-\u001f\u007f\\/:*?"<>|]/g, '_')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) text = String(fallback || '文件');
  if (text.length <= 120) return text;
  const dot = text.lastIndexOf('.');
  const ext = dot > 0 && text.length - dot <= 16 ? text.slice(dot) : '';
  return text.slice(0, 120 - ext.length) + ext;
}

const EXTENSION_MIMES = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  heic: 'image/heic',
  heif: 'image/heif',
  svg: 'image/svg+xml',
  avif: 'image/avif',
  mp4: 'video/mp4',
  m4v: 'video/x-m4v',
  mov: 'video/quicktime',
  webm: 'video/webm',
  mkv: 'video/x-matroska',
  '3gp': 'video/3gpp',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  opus: 'audio/ogg',
  flac: 'audio/flac',
  amr: 'audio/amr',
  pdf: 'application/pdf',
  txt: 'text/plain',
  md: 'text/markdown',
  json: 'application/json',
  zip: 'application/zip',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};

function mimeFromName(name) {
  const match = /\.([A-Za-z0-9]{1,12})$/.exec(String(name || ''));
  return match ? EXTENSION_MIMES[match[1].toLowerCase()] || '' : '';
}

function kindFromMime(mime, name) {
  const type = String(mime || mimeFromName(name)).toLowerCase();
  if (type.startsWith('image/')) return 'image';
  if (type.startsWith('video/')) return 'video';
  if (type.startsWith('audio/')) return 'audio';
  return 'file';
}

function defaultMime(kind) {
  if (kind === 'image') return 'image/jpeg';
  if (kind === 'video') return 'video/mp4';
  if (kind === 'audio') return 'audio/mp4';
  return 'application/octet-stream';
}

function extensionForMime(mime) {
  const type = String(mime || '').toLowerCase();
  if (type.includes('webm')) return 'webm';
  if (type.includes('ogg')) return 'ogg';
  if (type.includes('3gpp')) return '3gp';
  if (type.includes('mpeg')) return 'mp3';
  if (type.includes('wav')) return 'wav';
  if (type.includes('aac')) return 'aac';
  return 'm4a';
}

export function formatFileSize(bytes) {
  const size = Math.max(0, Number(bytes) || 0);
  if (size < 1024) return `${Math.round(size)} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = size / 1024;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  const rounded = value >= 100 ? Math.round(value) : Math.round(value * 10) / 10;
  return `${rounded} ${units[index]}`;
}

export function attachmentKindLabel(kind) {
  if (kind === 'video') return '视频';
  if (kind === 'audio') return '录音';
  if (kind === 'file') return '文件';
  return '图片';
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

const posterCache = new Map();
const posterPending = new Map();
let posterQueue = Promise.resolve();
const POSTER_MAX_WIDTH = 720;
const POSTER_TIMEOUT = 8000;

/**
 * 截取视频首帧作为缩略图封面。
 * 用 canvas 生成 data URL，避免列表里直接解码整段视频；
 * 只按媒体 id 缓存，页面内多次渲染不会重复截取。
 */
export async function getVideoPoster(id) {
  if (!id) return '';
  if (posterCache.has(id)) return posterCache.get(id);
  if (posterPending.has(id)) return posterPending.get(id);
  const task = (async () => {
    const blob = await getMediaBlob(id);
    if (!blob) return '';
    const poster = await enqueuePoster(blob);
    if (poster) posterCache.set(id, poster);
    return poster;
  })().finally(() => posterPending.delete(id));
  posterPending.set(id, task);
  return task;
}

// 串行截帧，避免列表里多个视频同时解码拖慢 WebView。
function enqueuePoster(blob) {
  const run = posterQueue.then(
    () => captureVideoFrame(blob),
    () => captureVideoFrame(blob)
  );
  posterQueue = run.catch(() => '');
  return run;
}

function captureVideoFrame(blob) {
  return new Promise((resolve) => {
    if (typeof document === 'undefined') {
      resolve('');
      return;
    }
    const url = URL.createObjectURL(blob);
    const video = document.createElement('video');
    let settled = false;
    const timer = setTimeout(() => finish(''), POSTER_TIMEOUT);

    function cleanup() {
      posterCacheCleanup(video, url);
    }
    function finish(value) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      cleanup();
      resolve(value || '');
    }
    function draw() {
      try {
        const width = video.videoWidth;
        const height = video.videoHeight;
        if (!width || !height) {
          finish('');
          return;
        }
        const scale = Math.min(1, POSTER_MAX_WIDTH / width);
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(width * scale));
        canvas.height = Math.max(1, Math.round(height * scale));
        const context = canvas.getContext('2d');
        if (!context) {
          finish('');
          return;
        }
        context.drawImage(video, 0, 0, canvas.width, canvas.height);
        finish(canvas.toDataURL('image/jpeg', 0.76));
      } catch (_) {
        finish('');
      }
    }

    video.preload = 'auto';
    video.muted = true;
    video.defaultMuted = true;
    video.playsInline = true;
    video.setAttribute('playsinline', '');
    video.setAttribute('webkit-playsinline', '');
    video.addEventListener('error', () => finish(''), { once: true });
    video.addEventListener('loadeddata', () => {
      // 部分视频第 0 帧是黑屏，稍微往后取一点画面。
      if (video.duration > 0.5 && video.currentTime < 0.05) {
        video.addEventListener('seeked', draw, { once: true });
        try {
          video.currentTime = Math.min(0.1, video.duration / 2);
        } catch (_) {
          draw();
        }
        return;
      }
      draw();
    });
    video.src = url;
    try {
      video.load();
    } catch (_) {
      finish('');
    }
  });
}

function posterCacheCleanup(video, url) {
  try {
    video.pause();
    video.removeAttribute('src');
    video.load();
  } catch (_) {
    /* 忽略释放失败 */
  }
  URL.revokeObjectURL(url);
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
    const timer = setTimeout(() => finish({ width: null, height: null, duration: null }), 10000);
    video.preload = 'metadata';
    video.muted = true;
    video.playsInline = true;
    video.onloadedmetadata = () => {
      clearTimeout(timer);
      finish({
        width: video.videoWidth || null,
        height: video.videoHeight || null,
        duration: Number.isFinite(video.duration) ? video.duration : null,
      });
    };
    video.onerror = () => {
      clearTimeout(timer);
      finish({ width: null, height: null, duration: null });
    };
    video.src = url;
  });
}

function probeAudio(file) {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const audio = document.createElement('audio');
    let settled = false;
    const finish = (duration) => {
      if (settled) return;
      settled = true;
      URL.revokeObjectURL(url);
      audio.removeAttribute('src');
      resolve(Number.isFinite(duration) ? duration : null);
    };
    const timer = setTimeout(() => finish(null), 10000);
    audio.preload = 'metadata';
    audio.onloadedmetadata = () => {
      clearTimeout(timer);
      finish(audio.duration);
    };
    audio.onerror = () => {
      clearTimeout(timer);
      finish(null);
    };
    audio.src = url;
  });
}

/**
 * 处理用户选择或录制到的文件，返回可直接存入随记的附件元数据。
 * 所有附件都保留原始文件，不做压缩或转码，只读取展示所需的尺寸与时长。
 */
export async function prepareAttachment(file) {
  if (!(file instanceof File) && !(file instanceof Blob)) throw new Error('附件文件无效');
  const originalName = String(file.name || '');
  const declaredType = String(file.type || '').toLowerCase();
  const mime = declaredType || mimeFromName(originalName) || 'application/octet-stream';
  const kind = kindFromMime(mime, originalName);

  let blob = file;
  let width = null;
  let height = null;
  let duration = null;

  if (kind === 'image') {
    const image = await loadImageElement(blob).catch(() => null);
    if (image) {
      width = image.naturalWidth || image.width || null;
      height = image.naturalHeight || image.height || null;
    }
  } else if (kind === 'video') {
    const info = await probeVideo(blob);
    width = info.width;
    height = info.height;
    duration = info.duration;
  } else if (kind === 'audio') {
    duration = await probeAudio(blob);
  }

  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
  const fallbackName =
    kind === 'video'
      ? `视频-${stamp}.mp4`
      : kind === 'audio'
        ? `录音-${stamp}.${extensionForMime(mime)}`
        : kind === 'image'
          ? `图片-${stamp}.jpg`
          : `文件-${stamp}`;
  return {
    meta: {
      id: generateMediaId(),
      kind,
      name: safeFileName(originalName, fallbackName),
      mime: mime || defaultMime(kind),
      size: Number(blob.size) || 0,
      width,
      height,
      duration: duration === null ? null : Math.round(duration * 10) / 10,
    },
    blob,
  };
}

let desktopStatusPromise = null;

function isDesktopPage() {
  return typeof window !== 'undefined' && Boolean(window.__FOCUSBOX_DESKTOP__);
}

function desktopStatus() {
  if (!isDesktopPage()) return Promise.resolve(null);
  if (!desktopStatusPromise) {
    desktopStatusPromise = fetch('/api/desktop/status', { cache: 'no-store' })
      .then((response) => (response.ok ? response.json() : null))
      .catch(() => null);
  }
  return desktopStatusPromise;
}

export function canRecordAudio() {
  if (isDesktopPage()) return true;
  return Boolean(
    typeof navigator !== 'undefined' &&
      navigator.mediaDevices &&
      typeof navigator.mediaDevices.getUserMedia === 'function' &&
      typeof MediaRecorder !== 'undefined'
  );
}

function isAndroidApp() {
  return typeof window !== 'undefined' && Boolean(window.FocusBoxNative);
}

function browserRecordingError(error) {
  const name = error && error.name;
  const android = isAndroidApp();
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return android
      ? '麦克风权限被拒绝。请到系统设置 → 应用管理 → 专注盒子 → 权限中允许使用麦克风，然后重试。'
      : '麦克风权限被拒绝。请点击浏览器地址栏左侧的图标，允许本站使用麦克风；同时确认 Windows「设置 → 隐私和安全性 → 麦克风」已允许桌面应用访问。';
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return '未检测到麦克风，请连接麦克风后重试';
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return android
      ? '麦克风暂时不可用，请关闭正在使用麦克风的其它应用（通话、录音、语音助手等）后重试。'
      : '麦克风被其他程序占用，请关闭占用麦克风的程序后重试';
  }
  if (name === 'OverconstrainedError') {
    return '当前麦克风不支持录音，请更换设备后重试';
  }
  return android
    ? '无法打开麦克风，请检查系统麦克风权限后重试'
    : '无法打开麦克风，请检查权限或稍后重试';
}

async function postDesktopRecording(action, payload) {
  const response = await fetch(`/api/desktop/recording/${action}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload || {}),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || '录音失败');
  return data;
}

/** 桌面版通过本地服务使用系统默认麦克风录音，不依赖浏览器的麦克风授权。 */
async function startDesktopRecording() {
  const started = await postDesktopRecording('start');
  const startedAt = Date.now();
  return {
    get elapsed() {
      return Math.max(0, (Date.now() - startedAt) / 1000);
    },
    get state() {
      return 'recording';
    },
    async stop() {
      const result = await postDesktopRecording('stop', { id: started.id });
      const response = await fetch(result.url, { cache: 'no-store' });
      if (!response.ok) throw new Error('无法读取录音文件');
      const blob = await response.blob();
      return {
        blob,
        mime: result.mime || 'audio/wav',
        duration: Number(result.duration) || 0,
      };
    },
    async cancel() {
      try {
        await postDesktopRecording('cancel', { id: started.id });
      } catch (_) {
        /* 取消失败时后端会在退出时清理临时文件 */
      }
      return null;
    },
  };
}

function pickRecordingMime() {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') {
    return '';
  }
  return RECORDING_MIMES.find((type) => MediaRecorder.isTypeSupported(type)) || '';
}

export function recordingFileName(mime) {
  const now = new Date();
  const pad = (value) => String(value).padStart(2, '0');
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  return `录音-${stamp}.${extensionForMime(mime)}`;
}

/**
 * 使用手机麦克风实时录音（MediaRecorder）。
 * 返回的 stop() 会得到原始音频 Blob，不做任何压缩或转码。
 */
export async function startAudioRecording() {
  if (isDesktopPage()) {
    const status = await desktopStatus();
    if (status && status.nativeRecording) return startDesktopRecording();
  }
  return startBrowserRecording();
}

async function startBrowserRecording() {
  const supported =
    typeof navigator !== 'undefined' &&
    navigator.mediaDevices &&
    typeof navigator.mediaDevices.getUserMedia === 'function' &&
    typeof MediaRecorder !== 'undefined';
  if (!supported) throw new Error('当前设备不支持录音');
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch (error) {
    throw new Error(browserRecordingError(error));
  }

  const mime = pickRecordingMime();
  let recorder;
  try {
    recorder = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
  } catch (_) {
    stream.getTracks().forEach((track) => track.stop());
    throw new Error('无法启动录音，请稍后重试');
  }

  const chunks = [];
  const startedAt = Date.now();
  let settled = false;
  let resolveStop;
  let rejectStop;
  const stopped = new Promise((resolve, reject) => {
    resolveStop = resolve;
    rejectStop = reject;
  });
  let cancelled = false;
  let failure = null;

  const cleanup = () => {
    stream.getTracks().forEach((track) => {
      try {
        track.stop();
      } catch (_) {
        /* 忽略停止失败 */
      }
    });
  };

  const settle = (value) => {
    if (settled) return;
    settled = true;
    cleanup();
    resolveStop(value);
  };

  recorder.ondataavailable = (event) => {
    if (event.data && event.data.size) chunks.push(event.data);
  };
  recorder.onerror = (event) => {
    failure = (event && event.error && event.error.message) || '录音失败';
    if (!settled) {
      settled = true;
      cleanup();
      rejectStop(new Error(failure));
    }
    if (recorder.state !== 'inactive') {
      try {
        recorder.stop();
      } catch (_) {
        /* 忽略停止失败 */
      }
    }
  };
  recorder.onstop = () => {
    if (cancelled) {
      settle(null);
      return;
    }
    if (failure) return;
    const type = recorder.mimeType || mime || 'audio/mp4';
    const blob = new Blob(chunks, { type });
    const duration = Math.max(0, Math.round((Date.now() - startedAt) / 100) / 10);
    settle({ blob, mime: type, duration });
  };

  try {
    recorder.start(RECORDING_CHUNK_MS);
  } catch (_) {
    cleanup();
    throw new Error('无法启动录音，请稍后重试');
  }
  return {
    get elapsed() {
      return Math.max(0, (Date.now() - startedAt) / 1000);
    },
    get state() {
      return recorder.state;
    },
    stop() {
      if (recorder.state !== 'inactive') {
        try {
          recorder.stop();
        } catch (_) {
          settle(null);
        }
      }
      return stopped;
    },
    cancel() {
      cancelled = true;
      if (recorder.state !== 'inactive') {
        try {
          recorder.stop();
        } catch (_) {
          settle(null);
        }
      }
      return stopped;
    },
    dispose() {
      cleanup();
    },
  };
}

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const text = String(reader.result || '');
      const comma = text.indexOf(',');
      resolve(comma >= 0 ? text.slice(comma + 1) : '');
    };
    reader.onerror = () => reject(reader.error || new Error('读取文件失败'));
    reader.readAsDataURL(blob);
  });
}

function parseBridgeJson(text, fallback) {
  try {
    return JSON.parse(String(text || '{}'));
  } catch (_) {
    throw new Error(fallback || '原生文件操作返回格式错误');
  }
}

/**
 * 把附件交给系统打开或保存到手机。
 * APK 内通过原生桥接分块写入，避免大文件一次性塞进 JS 字符串。
 */
export async function exportBlob(blob, name, mime, mode = 'save') {
  if (!(blob instanceof Blob)) throw new Error('附件数据无效');
  const safeMime = String(mime || blob.type || 'application/octet-stream');
  const fileName = safeFileName(name, '文件');
  const bridge = window.FocusBoxNative;
  if (bridge && typeof bridge.exportFileBegin === 'function') {
    const begin = parseBridgeJson(bridge.exportFileBegin(fileName, safeMime), '无法导出文件');
    if (!begin.ok || !begin.token) throw new Error(begin.error || '无法导出文件');
    try {
      const chunk = 192 * 1024;
      for (let start = 0; start < blob.size; start += chunk) {
        const part = blob.slice(start, Math.min(blob.size, start + chunk));
        const base64 = await blobToBase64(part);
        const result = parseBridgeJson(bridge.exportFileWrite(begin.token, base64), '写入文件失败');
        if (!result.ok) throw new Error(result.error || '写入文件失败');
      }
      const end = parseBridgeJson(
        bridge.exportFileEnd(begin.token, mode === 'open' ? 'open' : 'save'),
        '导出文件失败'
      );
      if (!end.ok) throw new Error(end.error || '导出文件失败');
      return 'native';
    } catch (error) {
      try {
        bridge.exportFileAbort?.(begin.token);
      } catch (_) {
        /* 忽略清理失败 */
      }
      throw error;
    }
  }

  const url = URL.createObjectURL(blob);
  if (mode === 'open') {
    const win = window.open(url, '_blank', 'noopener');
    if (win) return 'browser';
  }
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 120000);
  return 'browser';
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
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const rest = total % 60;
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, '0')}:${String(rest).padStart(2, '0')}`;
  }
  return `${minutes}:${String(rest).padStart(2, '0')}`;
}
