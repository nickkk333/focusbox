import { api } from '../api.js';
import { bus } from '../bus.js';
import { icon } from '../icons.js';
import { openModal, confirmDialog, toast, emptyState, registerBackHandler } from '../components.js';
import { renderMarkdown } from '../markdown.js';
import { esc, formatDateCN, formatDateTime, relativeTime, todayStr, debounce } from '../utils.js';
import {
  prepareAttachment,
  attachmentMeta,
  attachmentKindLabel,
  formatFileSize,
  putMedia,
  getMediaBlob,
  getMediaUrl,
  getVideoPoster,
  deleteMedia,
  deleteMediaMany,
  formatMediaDuration,
  canRecordAudio,
  startAudioRecording,
  recordingFileName,
  exportBlob,
} from '../media.js';

const memoFilters = {
  tag: '',
  search: '',
  archived: false,
  date: '',
};

const calendarState = {
  month: todayStr().slice(0, 7),
};

const WEEKDAY_LABELS = ['一', '二', '三', '四', '五', '六', '日'];
const MAX_ATTACHMENTS = 12;

let lightboxEl = null;
let lightboxKeyHandler = null;
let lightboxBackUnregister = null;
let lightboxCleanup = null;

let galleryEl = null;
let galleryKeyHandler = null;
let galleryBackUnregister = null;

let cache = {
  memos: [],
  tags: [],
  goals: [],
};

function pad2(value) {
  return String(value).padStart(2, '0');
}

function extractTags(content) {
  const tags = [];
  const seen = new Set();
  const regex = /(^|[\s(（[【])#([\p{L}\p{N}_-]{1,32})/gu;
  let match;
  while ((match = regex.exec(content)) !== null) {
    if (!seen.has(match[2])) {
      seen.add(match[2]);
      tags.push(match[2]);
    }
    if (tags.length >= 8) break;
  }
  return tags;
}

function isoDay(iso) {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return todayStr(date);
}

function memoDay(memo) {
  return isoDay(memo.createdAt);
}

function filteredMemos() {
  let memos = cache.memos.slice();
  if (memoFilters.tag) memos = memos.filter((memo) => memo.tags.includes(memoFilters.tag));
  if (memoFilters.search) {
    const keyword = memoFilters.search.toLowerCase();
    memos = memos.filter(
      (memo) =>
        memo.content.toLowerCase().includes(keyword) ||
        memo.tags.some((tag) => tag.toLowerCase().includes(keyword))
    );
  }
  if (memoFilters.archived) {
    if (memoFilters.date) memos = memos.filter((memo) => memoDay(memo) === memoFilters.date);
    // 归档视图严格按写下的时间倒序，置顶不影响日期顺序。
    memos.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)) || b.id - a.id);
  }
  return memos;
}

function attachmentLabel(attachment) {
  return attachment.name || attachmentKindLabel(attachment.kind);
}

function memoMediaHtml(memo) {
  const attachments = Array.isArray(memo.attachments) ? memo.attachments : [];
  if (!attachments.length) return '';
  return `
    <div class="memo-media">
      ${attachments
        .map((attachment) => {
          const name = esc(attachmentLabel(attachment));
          if (attachment.kind === 'video') {
            return `
              <button type="button" class="memo-media-item memo-media-video" data-preview-media="${esc(attachment.id)}" title="播放 ${name}">
                <img data-media-id="${esc(attachment.id)}" data-media-kind="video" alt="${name}" loading="lazy" />
                <span class="memo-media-play" aria-hidden="true">${icon('play', 20)}</span>
                <span class="memo-media-fallback">${icon('video', 20)}视频封面加载中…</span>
                ${attachment.duration ? `<span class="memo-media-duration">${formatMediaDuration(attachment.duration)}</span>` : ''}
              </button>`;
          }
          if (attachment.kind === 'audio') {
            return `
              <button type="button" class="memo-media-item memo-media-audio" data-preview-media="${esc(attachment.id)}" title="播放 ${name}">
                <span class="memo-media-icon">${icon('mic', 22)}</span>
                <span class="memo-media-info">
                  <strong>${name}</strong>
                  <span>${attachment.duration ? formatMediaDuration(attachment.duration) : '录音'} · 点击播放</span>
                </span>
                <span class="memo-media-play" aria-hidden="true">${icon('play', 18)}</span>
              </button>`;
          }
          if (attachment.kind === 'file') {
            return `
              <button type="button" class="memo-media-item memo-media-file" data-preview-media="${esc(attachment.id)}" title="查看 ${name}">
                <span class="memo-media-icon">${icon('file', 22)}</span>
                <span class="memo-media-info">
                  <strong>${name}</strong>
                  <span>${formatFileSize(attachment.size)} · ${esc(attachment.mime || '文件')}</span>
                </span>
                <span class="memo-media-file-open">${icon('download', 16)}</span>
              </button>`;
          }
          return `
            <button type="button" class="memo-media-item memo-media-image" data-preview-media="${esc(attachment.id)}" title="${name}">
              <img data-media-id="${esc(attachment.id)}" alt="${name}" loading="lazy" />
              <span class="memo-media-fallback">${icon('image', 20)}图片加载中…</span>
            </button>`;
        })
        .join('')}
    </div>
  `;
}

function memoCheckinBadgeHtml(memo, { editLink = false } = {}) {
  if (!memo.checkinTaskId || !memo.checkinDate) return '';
  const title = memo.checkinTaskTitle || '每日打卡';
  return `
    <a class="memo-checkin-link" href="#/goals?goal=${memo.checkinTaskId}&checkinDate=${esc(memo.checkinDate)}"${editLink ? ' data-edit-checkin-link' : ''} title="查看关联的每日打卡">
      ${icon('repeat', 12)}
      <span class="memo-checkin-title">${esc(title)}</span>
      <span class="memo-checkin-date">${esc(formatDateCN(memo.checkinDate, { weekday: false }))}</span>
      ${icon('arrow-right', 12)}
    </a>
  `;
}

function memoGoalBadgeHtml(memo) {
  if (!memo.goalId) return '';
  return `
    <a class="memo-goal-link" href="#/goals?goal=${memo.goalId}" title="查看关联目标">
      ${icon('target', 12)}
      <span class="memo-goal-title">${esc(memo.goalTitle || '关联目标')}</span>
      ${icon('arrow-right', 12)}
    </a>
  `;
}

function goalOptions(selected) {
  const options = cache.goals.map((goal) => {
    const depth = Math.max(0, Number(goal.depth) || 0);
    const label = `${'　'.repeat(depth)}${depth ? '└ ' : ''}${depth ? '[二级] ' : '[一级] '}${goal.title}`;
    return `<option value="${goal.id}" title="${esc(goal.pathTitle || goal.title)}" ${String(selected) === String(goal.id) ? 'selected' : ''}>${esc(label)}</option>`;
  });
  return `<option value="">不关联目标</option>${options.join('')}`;
}

function memoCardHtml(memo) {
  const hasContent = Boolean(String(memo.content || '').trim());
  const mediaCount = Array.isArray(memo.attachments) ? memo.attachments.length : 0;
  const checkinBadge = memoCheckinBadgeHtml(memo);
  const goalBadge = memoGoalBadgeHtml(memo);
  return `
    <article class="memo-card ${memo.pinned ? 'pinned' : ''}" data-memo-id="${memo.id}">
      <div class="memo-card-head">
        <span class="memo-time" title="${esc(relativeTime(memo.createdAt))}">${esc(formatDateTime(memo.createdAt))}</span>
        <div class="memo-card-tools">
          ${memo.pinned ? `<span class="pin-mark">${icon('pin', 12)}置顶</span>` : ''}
          ${memo.archived ? `<span class="memo-archived-mark">${icon('archive', 12)}已归档</span>` : ''}
          <div class="memo-actions">
            <button type="button" class="btn btn-icon btn-ghost" data-action="pin" title="${memo.pinned ? '取消置顶' : '置顶'}">${icon('pin', 15)}</button>
            ${
              mediaCount
                ? `<button type="button" class="btn btn-icon btn-ghost" data-action="gallery" title="全部附件（${mediaCount}）">${icon('gallery', 15)}</button>`
                : ''
            }
            <button type="button" class="btn btn-icon btn-ghost" data-action="edit" title="编辑">${icon('edit', 15)}</button>
            ${
              memo.archived
                ? `<button type="button" class="btn btn-icon btn-ghost" data-action="restore" title="取消归档">${icon('upload', 15)}</button>`
                : `<button type="button" class="btn btn-icon btn-ghost" data-action="archive" title="归档">${icon('archive', 15)}</button>`
            }
            <button type="button" class="btn btn-icon btn-ghost danger-hover" data-action="delete" title="删除">${icon('trash', 15)}</button>
          </div>
        </div>
      </div>
      ${hasContent ? `<div class="memo-content md">${renderMarkdown(memo.content)}</div>` : ''}
      ${memoMediaHtml(memo)}
      ${checkinBadge || goalBadge ? `<div class="memo-checkin-row memo-link-row">${checkinBadge}${goalBadge}</div>` : ''}
      ${
        memo.tags.length
          ? `<div class="tag-row memo-tags">${memo.tags
              .map((tag) => `<button type="button" class="tag" data-tag="${esc(tag)}">#${esc(tag)}</button>`)
              .join('')}</div>`
          : ''
      }
      ${memo.updatedAt !== memo.createdAt ? `<span class="memo-edited">${icon('edit', 11)}已编辑</span>` : ''}
    </article>
  `;
}

async function hydrateMedia(root) {
  const nodes = [...root.querySelectorAll('[data-media-id]')];
  await Promise.all(
    nodes.map(async (node) => {
      const id = node.dataset.mediaId;
      const frame = node.closest('.memo-media-item');
      const fallback = frame?.querySelector('.memo-media-fallback');
      const markLoaded = () => frame?.classList.add('loaded');
      const markMissing = (message) => {
        frame?.classList.add('missing');
        if (fallback) fallback.textContent = message;
      };

      if (node.dataset.mediaKind === 'video') {
        const poster = await getVideoPoster(id);
        if (!node.isConnected) return;
        if (poster) {
          node.addEventListener('load', markLoaded, { once: true });
          node.addEventListener('error', () => markMissing('视频封面无法显示'), { once: true });
          node.src = poster;
          if (node.complete && node.naturalWidth) markLoaded();
          return;
        }
        // 个别编码无法截帧时退回 video 元素，至少还能显示画面并播放。
        const url = await getMediaUrl(id);
        if (!url) {
          markMissing('视频文件缺失');
          return;
        }
        const video = document.createElement('video');
        video.muted = true;
        video.playsInline = true;
        video.preload = 'metadata';
        video.setAttribute('playsinline', '');
        video.addEventListener('loadeddata', markLoaded, { once: true });
        video.addEventListener('error', () => markMissing('视频无法播放'), { once: true });
        video.src = url;
        node.replaceWith(video);
        return;
      }

      const url = await getMediaUrl(id);
      if (!url) {
        markMissing('媒体文件缺失');
        return;
      }
      node.addEventListener('load', markLoaded, { once: true });
      node.addEventListener('error', () => markMissing('图片无法显示'), { once: true });
      node.src = url;
      if (node.complete && node.naturalWidth) markLoaded();
    })
  );
}

function closeLightbox() {
  if (lightboxBackUnregister) {
    lightboxBackUnregister();
    lightboxBackUnregister = null;
  }
  if (lightboxKeyHandler) {
    document.removeEventListener('keydown', lightboxKeyHandler);
    lightboxKeyHandler = null;
  }
  if (lightboxCleanup) {
    lightboxCleanup();
    lightboxCleanup = null;
  }
  if (!lightboxEl) return;
  lightboxEl.querySelectorAll('video, audio').forEach((node) => {
    try {
      node.pause();
      node.removeAttribute('src');
    } catch (_) {
      /* 忽略停止播放失败 */
    }
  });
  lightboxEl.remove();
  lightboxEl = null;
  document.body.classList.remove('lightbox-open');
}

const MAX_IMAGE_SCALE = 5;
const DOUBLE_TAP_SCALE = 2.5;
const DOUBLE_TAP_DELAY = 320;
const DOUBLE_TAP_DISTANCE = 36;

/** 图片查看：支持双指捏合缩放、双击放大/还原、放大后拖动以及长图上下拖动。 */
function enableImageZoom(stage, img) {
  let scale = 1;
  let x = 0;
  let y = 0;
  let animFrame = 0;
  let gesture = null;
  let moved = false;
  let lastTap = null;
  const pointers = new Map();

  function metrics() {
    const width = stage.clientWidth;
    const height = stage.clientHeight;
    const naturalWidth = img.naturalWidth;
    const naturalHeight = img.naturalHeight;
    if (!width || !height || !naturalWidth || !naturalHeight) return null;
    return { width, height, imageWidth: width, imageHeight: width * (naturalHeight / naturalWidth) };
  }

  function clamp(view, box) {
    const scaledWidth = box.imageWidth * view.scale;
    const scaledHeight = box.imageHeight * view.scale;
    if (scaledWidth <= box.width) view.x = (box.width - scaledWidth) / 2;
    else view.x = Math.min(0, Math.max(box.width - scaledWidth, view.x));
    if (scaledHeight <= box.height) view.y = (box.height - scaledHeight) / 2;
    else view.y = Math.min(0, Math.max(box.height - scaledHeight, view.y));
    return view;
  }

  function clampState(box) {
    const view = clamp({ scale, x, y }, box);
    x = view.x;
    y = view.y;
  }

  function apply() {
    img.style.transform = `translate3d(${x}px, ${y}px, 0) scale(${scale})`;
  }

  function stopAnimation() {
    if (animFrame) {
      cancelAnimationFrame(animFrame);
      animFrame = 0;
    }
  }

  function animateTo(target) {
    const box = metrics();
    if (!box) return;
    clamp(target, box);
    stopAnimation();
    const from = { scale, x, y };
    const startedAt = performance.now();
    const duration = 220;
    const step = (now) => {
      const progress = Math.min(1, (now - startedAt) / duration);
      const eased = 1 - Math.pow(1 - progress, 3);
      scale = from.scale + (target.scale - from.scale) * eased;
      x = from.x + (target.x - from.x) * eased;
      y = from.y + (target.y - from.y) * eased;
      apply();
      if (progress < 1) {
        animFrame = requestAnimationFrame(step);
      } else {
        animFrame = 0;
      }
    };
    animFrame = requestAnimationFrame(step);
  }

  function zoomAt(targetScale, focalX, focalY, animated) {
    const box = metrics();
    if (!box) return;
    const nextScale = Math.min(MAX_IMAGE_SCALE, Math.max(1, targetScale));
    const localX = (focalX - x) / scale;
    const localY = (focalY - y) / scale;
    const target = { scale: nextScale, x: focalX - nextScale * localX, y: focalY - nextScale * localY };
    if (animated) {
      animateTo(target);
    } else {
      stopAnimation();
      scale = target.scale;
      x = target.x;
      y = target.y;
      clampState(box);
      apply();
    }
  }

  function resetView() {
    const box = metrics();
    if (!box) return;
    stopAnimation();
    scale = 1;
    x = 0;
    y = 0;
    clampState(box);
    apply();
  }

  function onResize() {
    const box = metrics();
    if (!box) return;
    stopAnimation();
    if (scale <= 1.01) {
      scale = 1;
      x = 0;
      y = 0;
    }
    clampState(box);
    apply();
  }

  function pointOf(event) {
    const rect = stage.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }

  function distance(a, b) {
    return Math.hypot(a.x - b.x, a.y - b.y);
  }

  function midpoint(a, b) {
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  }

  function beginPinch() {
    const [a, b] = [...pointers.values()];
    const mid = midpoint(a, b);
    gesture = {
      type: 'pinch',
      startDist: Math.max(1, distance(a, b)),
      startScale: scale,
      localX: (mid.x - x) / scale,
      localY: (mid.y - y) / scale,
    };
    moved = true;
    lastTap = null;
  }

  function onPointerDown(event) {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    if (!metrics() || pointers.size >= 2) return;
    stopAnimation();
    if (event.cancelable) event.preventDefault();
    const point = pointOf(event);
    pointers.set(event.pointerId, point);
    try {
      stage.setPointerCapture(event.pointerId);
    } catch (_) {
      /* 个别 WebView 不支持指针捕获，忽略即可 */
    }
    if (pointers.size === 1) {
      moved = false;
      gesture = {
        type: 'pan',
        startX: point.x,
        startY: point.y,
        originX: x,
        originY: y,
      };
      stage.classList.add('is-dragging');
    } else {
      beginPinch();
    }
  }

  function onPointerMove(event) {
    if (!pointers.has(event.pointerId) || !gesture) return;
    const point = pointOf(event);
    pointers.set(event.pointerId, point);
    const box = metrics();
    if (!box) return;
    if (event.cancelable) event.preventDefault();
    if (gesture.type === 'pan' && pointers.size === 1) {
      const dx = point.x - gesture.startX;
      const dy = point.y - gesture.startY;
      if (Math.abs(dx) > 4 || Math.abs(dy) > 4) moved = true;
      x = gesture.originX + dx;
      y = gesture.originY + dy;
      clampState(box);
      apply();
      return;
    }
    if (gesture.type === 'pinch' && pointers.size >= 2) {
      const [a, b] = [...pointers.values()];
      const dist = Math.max(1, distance(a, b));
      const mid = midpoint(a, b);
      scale = Math.min(MAX_IMAGE_SCALE, Math.max(1, gesture.startScale * (dist / gesture.startDist)));
      x = mid.x - scale * gesture.localX;
      y = mid.y - scale * gesture.localY;
      clampState(box);
      apply();
      moved = true;
    }
  }

  function endPointer(event) {
    if (!pointers.has(event.pointerId)) return;
    const point = pointers.get(event.pointerId) || pointOf(event);
    pointers.delete(event.pointerId);
    try {
      stage.releasePointerCapture(event.pointerId);
    } catch (_) {
      /* 忽略释放失败 */
    }
    if (gesture?.type === 'pinch') {
      if (pointers.size === 1) {
        const [remaining] = [...pointers.values()];
        gesture = {
          type: 'pan',
          startX: remaining.x,
          startY: remaining.y,
          originX: x,
          originY: y,
        };
      } else {
        gesture = null;
        stage.classList.remove('is-dragging');
      }
      lastTap = null;
      return;
    }
    if (pointers.size === 0) {
      gesture = null;
      stage.classList.remove('is-dragging');
      const isTap = event.type === 'pointerup' && !moved;
      if (!isTap) {
        lastTap = null;
        return;
      }
      const now = performance.now();
      if (
        lastTap &&
        now - lastTap.time <= DOUBLE_TAP_DELAY &&
        Math.hypot(point.x - lastTap.x, point.y - lastTap.y) <= DOUBLE_TAP_DISTANCE
      ) {
        lastTap = null;
        zoomAt(scale > 1.05 ? 1 : DOUBLE_TAP_SCALE, point.x, point.y, true);
      } else {
        lastTap = { time: now, x: point.x, y: point.y };
      }
    }
  }

  function onWheel(event) {
    const box = metrics();
    if (!box) return;
    event.preventDefault();
    const point = pointOf(event);
    if (event.ctrlKey || event.metaKey) {
      zoomAt(scale * Math.exp(-event.deltaY * 0.002), point.x, point.y, false);
      return;
    }
    x -= event.deltaX;
    y -= event.deltaY;
    clampState(box);
    apply();
  }

  const listeners = [
    ['pointerdown', onPointerDown, { passive: false }],
    ['pointermove', onPointerMove, { passive: false }],
    ['pointerup', endPointer],
    ['pointercancel', endPointer],
    ['lostpointercapture', endPointer],
    ['wheel', onWheel, { passive: false }],
  ];
  for (const [name, handler, options] of listeners) stage.addEventListener(name, handler, options);
  img.addEventListener('load', onResize);
  window.addEventListener('resize', onResize);
  resetView();
  if (img.complete) onResize();

  return () => {
    stopAnimation();
    window.removeEventListener('resize', onResize);
    img.removeEventListener('load', onResize);
    for (const [name, handler, options] of listeners) stage.removeEventListener(name, handler, options);
  };
}

function openLightbox(url, kind, name, attachment = null) {
  if (!url) return;
  closeLightbox();
  const overlay = document.createElement('div');
  overlay.className = 'memo-lightbox';
  if (kind === 'video') overlay.classList.add('memo-lightbox-video-mode');
  else if (kind === 'audio') overlay.classList.add('memo-lightbox-audio-mode');
  else if (kind === 'file') overlay.classList.add('memo-lightbox-file-mode');
  else overlay.classList.add('memo-lightbox-image-mode');
  const label = esc(name || attachmentKindLabel(kind));
  let media;
  if (kind === 'video') {
    media = `<video class="memo-lightbox-media" src="${url}" controls autoplay playsinline webkit-playsinline preload="auto" aria-label="${label}"></video>`;
  } else if (kind === 'audio') {
    media = `
      <div class="memo-audio-panel">
        <span class="memo-audio-icon">${icon('mic', 34)}</span>
        <strong>${label}</strong>
        <span class="memo-audio-meta">${attachment?.duration ? formatMediaDuration(attachment.duration) : '录音'}</span>
        <audio class="memo-audio-player" src="${url}" controls autoplay preload="auto" aria-label="${label}"></audio>
      </div>`;
  } else if (kind === 'file') {
    media = `
      <div class="memo-file-panel">
        <span class="memo-file-panel-icon">${icon('file', 38)}</span>
        <strong>${label}</strong>
        <span class="memo-file-panel-meta">${formatFileSize(attachment?.size)} · ${esc(attachment?.mime || '文件')}</span>
        <div class="memo-file-panel-actions">
          <button type="button" class="btn btn-soft" data-file-action="open">${icon('external', 16)}打开</button>
          <button type="button" class="btn btn-ghost" data-file-action="save">${icon('download', 16)}保存到手机</button>
        </div>
      </div>`;
  } else {
    media = `<img class="memo-lightbox-media" src="${url}" alt="${label}" draggable="false" />`;
  }
  overlay.innerHTML = `
    <button type="button" class="memo-lightbox-close" aria-label="关闭">${icon('x', 20)}</button>
    <div class="memo-lightbox-body">${media}</div>
  `;
  overlay.addEventListener('click', async (event) => {
    const fileAction = event.target.closest('[data-file-action]');
    if (fileAction && attachment) {
      const mode = fileAction.dataset.fileAction;
      fileAction.disabled = true;
      try {
        const blob = await getMediaBlob(attachment.id);
        if (!blob) throw new Error('附件文件缺失');
        const result = await exportBlob(blob, attachment.name, attachment.mime, mode);
        if (mode === 'save') {
          // APK 内由系统文件保存器接管并提示结果；浏览器预览则直接下载。
          if (result !== 'native') toast('文件已开始下载', 'success', 1800);
        } else {
          closeLightbox();
        }
      } catch (error) {
        toast(error.message || '文件操作失败', 'error', 3200);
      } finally {
        fileAction.disabled = false;
      }
      return;
    }
    if (event.target === overlay || event.target.closest('.memo-lightbox-close')) closeLightbox();
  });
  lightboxEl = overlay;
  document.body.appendChild(overlay);
  document.body.classList.add('lightbox-open');
  const stage = overlay.querySelector('.memo-lightbox-body');
  const image = overlay.querySelector('.memo-lightbox-media');
  if (overlay.classList.contains('memo-lightbox-image-mode') && stage && image) {
    lightboxCleanup = enableImageZoom(stage, image);
  }
  const playable = overlay.querySelector('video, audio');
  if (playable) {
    // 用户点击才打开，允许带声音自动播放；被系统策略拦截时保留控制条。
    const attempt = playable.play();
    if (attempt && typeof attempt.catch === 'function') attempt.catch(() => {});
  }
  lightboxBackUnregister = registerBackHandler(() => {
    closeLightbox();
    return true;
  });
  lightboxKeyHandler = (event) => {
    if (event.key === 'Escape') closeLightbox();
  };
  document.addEventListener('keydown', lightboxKeyHandler);
}

function closeGallery() {
  if (galleryBackUnregister) {
    galleryBackUnregister();
    galleryBackUnregister = null;
  }
  if (galleryKeyHandler) {
    document.removeEventListener('keydown', galleryKeyHandler);
    galleryKeyHandler = null;
  }
  if (galleryEl) {
    galleryEl.remove();
    galleryEl = null;
  }
  document.body.classList.remove('memo-gallery-open');
  closeLightbox();
}

/** 以手机相册的方块缩略图形式展示一条随记的全部附件。 */
function openGallery(memo) {
  const attachments = Array.isArray(memo.attachments) ? memo.attachments : [];
  if (!attachments.length) return;
  closeGallery();

  const overlay = document.createElement('div');
  overlay.className = 'memo-gallery';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-label', '全部附件');
  overlay.innerHTML = `
    <header class="memo-gallery-head">
      <div class="memo-gallery-title">
        <strong>全部附件</strong>
        <span>${attachments.length} 项 · ${esc(formatDateTime(memo.createdAt))}</span>
      </div>
      <button type="button" class="memo-gallery-close" aria-label="关闭">${icon('x', 20)}</button>
    </header>
    <div class="memo-gallery-grid">
      ${attachments
        .map((attachment) => {
          const name = esc(attachmentLabel(attachment));
          const kind = attachment.kind;
          const staticTile = kind === 'audio' || kind === 'file';
          const iconName = kind === 'video' ? 'video' : kind === 'audio' ? 'mic' : kind === 'file' ? 'file' : 'image';
          return `
            <button type="button" class="memo-gallery-tile ${kind === 'video' ? 'is-video' : ''} ${kind === 'audio' ? 'is-audio' : ''} ${kind === 'file' ? 'is-file' : ''} ${staticTile ? 'is-static' : ''}"
              data-gallery-media="${esc(attachment.id)}" aria-label="查看${attachmentKindLabel(kind)}：${name}">
              <span class="memo-gallery-placeholder">${icon(iconName, 20)}</span>
              ${staticTile ? '' : `<img alt="${name}" loading="lazy" draggable="false" />`}
              ${kind === 'video' ? `<span class="memo-gallery-play">${icon('play', 16)}</span>` : ''}
              ${kind === 'audio' ? `<span class="memo-gallery-play">${icon('play', 16)}</span>` : ''}
              ${(kind === 'video' || kind === 'audio') && attachment.duration ? `<span class="memo-media-duration">${formatMediaDuration(attachment.duration)}</span>` : ''}
              ${staticTile ? `<span class="memo-gallery-label">${name}</span>` : ''}
            </button>`;
        })
        .join('')}
    </div>
  `;

  overlay.addEventListener('click', async (event) => {
    if (event.target.closest('.memo-gallery-close')) {
      closeGallery();
      return;
    }
    const tile = event.target.closest('[data-gallery-media]');
    if (!tile) return;
    const id = tile.dataset.galleryMedia;
    const attachment = attachments.find((item) => item.id === id);
    const url = await getMediaUrl(id);
    if (!url) {
      toast('附件文件缺失，可能没有随网盘备份一起恢复', 'error', 3000);
      return;
    }
    openLightbox(url, attachment?.kind || 'image', attachment?.name || '', attachment);
  });

  galleryEl = overlay;
  document.body.appendChild(overlay);
  document.body.classList.add('memo-gallery-open');
  requestAnimationFrame(() => overlay.classList.add('open'));

  Promise.all(
    attachments.map(async (attachment) => {
      if (attachment.kind !== 'image' && attachment.kind !== 'video') return;
      const tile = overlay.querySelector(`[data-gallery-media="${attachment.id}"]`);
      if (!tile) return;
      const image = tile.querySelector('img');
      if (!image) return;
      const url =
        attachment.kind === 'video'
          ? await getVideoPoster(attachment.id)
          : await getMediaUrl(attachment.id);
      if (!overlay.isConnected) return;
      if (!url) {
        tile.classList.add('missing');
        return;
      }
      image.addEventListener('load', () => tile.classList.add('loaded'), { once: true });
      image.addEventListener('error', () => tile.classList.add('missing'), { once: true });
      image.src = url;
      if (image.complete && image.naturalWidth) tile.classList.add('loaded');
    })
  );

  galleryBackUnregister = registerBackHandler(() => {
    closeGallery();
    return true;
  });
  galleryKeyHandler = (event) => {
    if (event.key === 'Escape' && !document.querySelector('.memo-lightbox')) closeGallery();
  };
  document.addEventListener('keydown', galleryKeyHandler);
}

const EMOJI_GROUPS = [
  {
    label: '表情',
    items: [
      '😀', '😄', '😁', '😂', '🤣', '😊', '😍', '🥰',
      '😘', '😎', '🤔', '😅', '😭', '😡', '😴', '🤯',
      '🥳', '😇', '🙃', '😉', '😌', '😳', '🤗', '😢',
      '😤', '👍', '👏', '🙏', '👌', '✌️', '🤝', '💪',
    ],
  },
  {
    label: '常用',
    items: [
      '✅', '❌', '⚠️', '❗', '❓', '💡', '🔥', '⭐',
      '🌟', '🎯', '📌', '📎', '📝', '📅', '⏰', '⏳',
      '🎉', '🎁', '❤️', '💔', '☕', '🍵', '🍜', '🍎',
      '🌙', '☀️', '🌈', '☁️', '🌧️', '🚀', '✈️', '🏠',
      '💻', '📱', '🎵', '📷', '🔒', '🔑', '💰', '📈',
      '📉', '🧠', '🌱', '🍀', '🐱', '🐶', '🎮', '🏃',
    ],
  },
];

function markdownToolbarHtml() {
  const tools = [
    ['bold', 'B', '粗体：**文字**', 'md-bold'],
    ['italic', 'I', '斜体：*文字*', 'md-italic'],
    ['heading', 'H', '标题：# 标题', ''],
    ['list', '•', '列表：- 项目', ''],
    ['task', '☑', '待办：- [ ] 事项', ''],
    ['quote', '❝', '引用：> 文字', ''],
    ['code', '</>', '代码：`code`', 'md-code'],
    ['link', '链接', '链接：[文字](网址)', 'md-link'],
  ];
  return `
    <div class="memo-md-toolbar" data-md-toolbar role="toolbar" aria-label="Markdown 快捷格式">
      <button type="button" data-md="emoji" class="md-emoji" title="插入表情" aria-label="插入表情">😊</button>
      ${tools
        .map(
          ([key, label, title, className]) =>
            `<button type="button" data-md="${key}" class="${className}" title="${esc(title)}" aria-label="${esc(title)}">${esc(label)}</button>`
        )
        .join('')}
    </div>
    <div class="memo-emoji-panel" data-emoji-panel hidden>
      ${EMOJI_GROUPS.map(
        (group) => `
          <div class="memo-emoji-group">
            <span class="memo-emoji-label">${group.label}</span>
            <div class="memo-emoji-grid">
              ${group.items
                .map(
                  (item) =>
                    `<button type="button" data-emoji="${esc(item)}" aria-label="${esc(item)}">${esc(item)}</button>`
                )
                .join('')}
            </div>
          </div>
        `
      ).join('')}
    </div>
  `;
}

function notifyTextareaInput(textarea) {
  textarea.focus();
  textarea.dispatchEvent(new Event('input', { bubbles: true }));
}

function wrapTextareaSelection(textarea, before, after, placeholder) {
  const start = textarea.selectionStart;
  const end = textarea.selectionEnd;
  const selected = textarea.value.slice(start, end);
  const content = selected || placeholder;
  textarea.setRangeText(before + content + after, start, end, 'end');
  if (!selected) {
    textarea.setSelectionRange(start + before.length, start + before.length + placeholder.length);
  }
  notifyTextareaInput(textarea);
}

function prefixTextareaLines(textarea, prefix) {
  const start = textarea.selectionStart;
  const end = textarea.selectionEnd;
  const value = textarea.value;
  const lineStart = value.lastIndexOf('\n', start - 1) + 1;
  let lineEnd = end;
  if (lineEnd === start) {
    const nextBreak = value.indexOf('\n', start);
    lineEnd = nextBreak === -1 ? value.length : nextBreak;
  }
  const lines = value.slice(lineStart, lineEnd).split('\n');
  const filled = lines.filter((line) => line.trim());
  const allPrefixed = filled.length > 0 && filled.every((line) => line.startsWith(prefix));
  const updated = lines
    .map((line) => (allPrefixed && line.startsWith(prefix) ? line.slice(prefix.length) : allPrefixed ? line : prefix + line))
    .join('\n');
  textarea.setRangeText(updated, lineStart, lineEnd, 'select');
  notifyTextareaInput(textarea);
}

function applyMarkdown(textarea, action) {
  if (!textarea) return;
  switch (action) {
    case 'bold':
      wrapTextareaSelection(textarea, '**', '**', '粗体文字');
      break;
    case 'italic':
      wrapTextareaSelection(textarea, '*', '*', '斜体文字');
      break;
    case 'heading':
      prefixTextareaLines(textarea, '# ');
      break;
    case 'list':
      prefixTextareaLines(textarea, '- ');
      break;
    case 'task':
      prefixTextareaLines(textarea, '- [ ] ');
      break;
    case 'quote':
      prefixTextareaLines(textarea, '> ');
      break;
    case 'code': {
      const selected = textarea.value.slice(textarea.selectionStart, textarea.selectionEnd);
      if (selected.includes('\n')) {
        wrapTextareaSelection(textarea, '```\n', '\n```', '代码');
      } else {
        wrapTextareaSelection(textarea, '`', '`', 'code');
      }
      break;
    }
    case 'link':
      wrapTextareaSelection(textarea, '[', '](https://)', '链接文字');
      break;
    default:
      break;
  }
}

function insertEmoji(textarea, emoji) {
  if (!textarea || !emoji) return;
  const start = textarea.selectionStart ?? textarea.value.length;
  const end = textarea.selectionEnd ?? start;
  textarea.setRangeText(emoji, start, end, 'end');
  notifyTextareaInput(textarea);
}

function autoGrowTextarea(textarea) {
  if (!textarea) return;
  const viewport = window.visualViewport?.height || window.innerHeight;
  const maxHeight = Math.min(160, Math.max(96, Math.round(viewport * 0.2)));
  textarea.style.height = 'auto';
  const nextHeight = Math.min(Math.max(textarea.scrollHeight, 76), maxHeight);
  textarea.style.height = `${nextHeight}px`;
  textarea.style.overflowY = textarea.scrollHeight > maxHeight ? 'auto' : 'hidden';
}

function closeEmojiPanels(scope) {
  scope?.querySelectorAll('[data-emoji-panel]').forEach((panel) => {
    panel.hidden = true;
  });
}

/** 绑定一块区域里的录音按钮与录音状态条。 */
function setupAudioRecorder(root, { onRecorded, onBusyChange } = {}) {
  const trigger = root.querySelector('[data-record-audio]');
  const bar = root.querySelector('[data-recorder]');
  if (!trigger || !bar) return { cancel() {}, destroy() {} };
  const label = trigger.querySelector('[data-rec-label]');
  const timeEl = bar.querySelector('[data-rec-time]');
  const stateEl = bar.querySelector('[data-rec-state]');
  const stopBtn = bar.querySelector('[data-rec-stop]');
  const cancelBtn = bar.querySelector('[data-rec-cancel]');
  let session = null;
  let timer = null;
  let busy = false;
  let starting = false;

  const setBusy = (value) => {
    if (busy === value) return;
    busy = value;
    onBusyChange?.(value);
  };
  const setTime = () => {
    if (!session || !timeEl) return;
    timeEl.textContent = formatMediaDuration(Math.floor(session.elapsed));
  };
  const paint = (recording) => {
    trigger.classList.toggle('recording', recording);
    if (label) label.textContent = recording ? '停止' : '录音';
    trigger.setAttribute('aria-label', recording ? '停止录音' : '开始录音');
    if (stopBtn) stopBtn.disabled = !recording;
    if (cancelBtn) cancelBtn.disabled = !recording;
  };
  const stopTimer = () => {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
  };

  async function start() {
    if (starting || session) return;
    if (!canRecordAudio()) {
      toast('当前设备不支持录音', 'error', 2600);
      return;
    }
    starting = true;
    bar.hidden = false;
    if (stateEl) stateEl.textContent = '正在请求麦克风…';
    paint(false);
    setBusy(true);
    try {
      session = await startAudioRecording();
      if (stateEl) stateEl.textContent = '正在录音…';
      paint(true);
      setTime();
      stopTimer();
      timer = setInterval(setTime, 250);
    } catch (error) {
      bar.hidden = true;
      setBusy(false);
      paint(false);
      toast(error.message || '录音失败', 'error', 3000);
    } finally {
      starting = false;
    }
  }

  async function finish(cancel) {
    if (!session) return;
    const current = session;
    session = null;
    stopTimer();
    paint(false);
    if (stateEl) stateEl.textContent = cancel ? '正在取消…' : '正在保存录音…';
    try {
      const result = cancel ? await current.cancel() : await current.stop();
      if (!cancel && result && result.blob && result.blob.size) {
        const file = new File([result.blob], recordingFileName(result.mime), {
          type: result.mime || 'audio/mp4',
        });
        await onRecorded?.(file, result.duration);
      }
    } catch (error) {
      toast(error.message || '录音失败', 'error', 3000);
    } finally {
      bar.hidden = true;
      setBusy(false);
      if (stateEl) stateEl.textContent = '正在录音…';
    }
  }

  trigger.addEventListener('click', () => {
    if (session) finish(false);
    else start();
  });
  stopBtn?.addEventListener('click', () => finish(false));
  cancelBtn?.addEventListener('click', () => finish(true));

  return {
    cancel() {
      if (session) finish(true);
      else bar.hidden = true;
    },
    destroy() {
      stopTimer();
      if (session) {
        session.cancel().catch(() => {});
        session = null;
      }
      setBusy(false);
    },
  };
}

function bindMarkdownToolbar(root) {
  root.addEventListener('click', (event) => {
    const emojiButton = event.target.closest('[data-emoji]');
    if (emojiButton) {
      const scope = emojiButton.closest('.memo-composer, .form-stack');
      const textarea = scope?.querySelector('textarea');
      insertEmoji(textarea, emojiButton.dataset.emoji);
      closeEmojiPanels(scope);
      return;
    }

    const button = event.target.closest('[data-md]');
    if (!button) {
      const insidePanel = event.target.closest('[data-emoji-panel]');
      if (!insidePanel) closeEmojiPanels(root);
      return;
    }
    const scope = button.closest('.memo-composer, .form-stack');
    if (!scope) return;
    if (button.dataset.md === 'emoji') {
      const panel = scope.querySelector('[data-emoji-panel]');
      if (!panel) return;
      const willOpen = panel.hidden;
      closeEmojiPanels(root);
      panel.hidden = !willOpen;
      if (willOpen) panel.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      return;
    }
    const textarea = scope.querySelector('textarea');
    closeEmojiPanels(scope);
    applyMarkdown(textarea, button.dataset.md);
  });
}

function pendingMediaHtml(attachment) {
  const name = esc(attachmentLabel(attachment));
  const kind = attachment.kind;
  let preview;
  if (!attachment.previewUrl) {
    preview = `<span class="memo-pending-loading">${icon('file', 18)}加载中…</span>`;
  } else if (kind === 'video') {
    preview = `<video src="${attachment.previewUrl}" muted playsinline preload="metadata"></video>
         <span class="memo-pending-play">${icon('play', 16)}</span>
         ${attachment.duration ? `<span class="memo-media-duration">${formatMediaDuration(attachment.duration)}</span>` : ''}`;
  } else if (kind === 'audio') {
    preview = `<span class="memo-pending-icon">${icon('mic', 22)}</span>
         ${attachment.duration ? `<span class="memo-pending-duration">${formatMediaDuration(attachment.duration)}</span>` : ''}`;
  } else if (kind === 'file') {
    preview = `<span class="memo-pending-icon">${icon('file', 22)}</span>
         <span class="memo-pending-size">${formatFileSize(attachment.size)}</span>`;
  } else {
    preview = `<img src="${attachment.previewUrl}" alt="${name}" />`;
  }
  return `
    <figure class="memo-pending-item memo-pending-${esc(kind)}" data-pending-media="${esc(attachment.id)}">
      ${preview}
      <button type="button" class="memo-pending-remove" data-remove-media="${esc(attachment.id)}" aria-label="移除">${icon('x', 12)}</button>
      <figcaption>${name}</figcaption>
    </figure>
  `;
}

function shiftMonth(monthKey, delta) {
  const [year, month] = monthKey.split('-').map(Number);
  const date = new Date(year, month - 1 + delta, 1);
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}`;
}

function memoCountsByDay() {
  const counts = new Map();
  for (const memo of cache.memos) {
    const day = memoDay(memo);
    if (!day) continue;
    counts.set(day, (counts.get(day) || 0) + 1);
  }
  return counts;
}

function calendarHtml() {
  const monthKey = calendarState.month;
  const [year, month] = monthKey.split('-').map(Number);
  const counts = memoCountsByDay();
  const today = todayStr();
  const first = new Date(year, month - 1, 1);
  const leading = (first.getDay() + 6) % 7;
  const daysInMonth = new Date(year, month, 0).getDate();
  let cells = '';

  for (let index = 0; index < leading; index += 1) {
    cells += '<span class="memo-cal-cell empty" aria-hidden="true"></span>';
  }
  for (let day = 1; day <= daysInMonth; day += 1) {
    const date = `${year}-${pad2(month)}-${pad2(day)}`;
    const count = counts.get(date) || 0;
    const selected = memoFilters.date === date;
    const isToday = date === today;
    cells += `
      <button type="button" class="memo-cal-cell ${count ? 'has-memo' : ''} ${selected ? 'active' : ''} ${isToday ? 'today' : ''}"
        data-cal-date="${date}" aria-pressed="${selected}"
        title="${date}${count ? ` · ${count} 条随记` : ' · 暂无随记'}">
        <span class="memo-cal-num">${day}</span>
        ${count ? `<span class="memo-cal-mark">${count > 9 ? '9+' : count}</span>` : ''}
      </button>`;
  }

  const isCurrentMonth = monthKey === today.slice(0, 7);
  return `
    <section class="card memo-calendar-card">
      <div class="memo-calendar-head">
        <div>
          <h3>随记日历</h3>
          <p>${memoFilters.date ? `正在查看 ${esc(formatDateCN(memoFilters.date))}` : '有记录的日期，右上角会显示标识'}</p>
        </div>
        <div class="memo-calendar-nav">
          <button type="button" class="btn btn-icon btn-ghost" data-cal-shift="-1" aria-label="上个月">${icon('chevron-left', 16)}</button>
          <span class="memo-calendar-month">${year} 年 ${month} 月</span>
          <button type="button" class="btn btn-icon btn-ghost" data-cal-shift="1" aria-label="下个月">${icon('chevron-right', 16)}</button>
          ${isCurrentMonth ? '' : `<button type="button" class="btn btn-ghost btn-sm" data-action="cal-today">回到本月</button>`}
        </div>
      </div>
      <div class="memo-calendar-weekdays">${WEEKDAY_LABELS.map((label) => `<span>${label}</span>`).join('')}</div>
      <div class="memo-calendar-grid">${cells}</div>
      <div class="memo-calendar-foot">
        <span>${memoFilters.date ? `筛选：${esc(formatDateCN(memoFilters.date))}` : '默认展示全部随记，点击日期只看当天'}</span>
        ${memoFilters.date ? `<button type="button" class="btn btn-ghost btn-sm" data-action="clear-date">查看全部</button>` : ''}
      </div>
    </section>
  `;
}

function refresh() {
  bus.emit('badges-refresh');
  bus.emit('reload-view');
}

export async function render(container) {
  const query = new URLSearchParams(location.hash.split('?')[1] || '');
  if (query.get('tag')) {
    memoFilters.tag = query.get('tag');
    memoFilters.archived = false;
    memoFilters.date = '';
  }

  const [memoData, tagData, goalData] = await Promise.all([
    api.get(`/api/memos?archived=${memoFilters.archived ? 'all' : '0'}`),
    api.get('/api/memos/tags'),
    api.get('/api/goals'),
  ]);
  cache.memos = memoData.memos || [];
  cache.tags = tagData.tags || [];
  cache.goals = goalData.goals || [];

  const activeCount = (tagData.tags || []).reduce((sum, tag) => sum + tag.count, 0);

  container.innerHTML = `
    <div class="memo-toolbar">
      <div class="memo-toolbar-left">
        ${
          memoFilters.archived
            ? `<span class="archive-label">${icon('archive', 16)}随记归档</span>`
            : `<div class="tag-filter" id="tag-filter">
                <button type="button" class="chip ${memoFilters.tag === '' ? 'active' : ''}" data-tag="">全部</button>
                ${cache.tags
                  .map(
                    (item) =>
                      `<button type="button" class="chip ${memoFilters.tag === item.tag ? 'active' : ''}" data-tag="${esc(item.tag)}">#${esc(item.tag)}<span class="chip-count">${item.count}</span></button>`
                  )
                  .join('')}
              </div>`
        }
      </div>
      <div class="memo-toolbar-right">
        <label class="search-box">
          ${icon('search', 16)}
          <input class="input" type="search" id="memo-search" placeholder="搜索随记" value="${esc(memoFilters.search)}" />
        </label>
        <button type="button" class="btn btn-ghost" data-action="toggle-archive">
          ${icon('archive', 16)}${memoFilters.archived ? '返回随记' : '归档'}
        </button>
        ${
          memoFilters.archived
            ? ''
            : `<button type="button" class="btn btn-primary" data-action="new-memo">${icon('plus', 16)}写随记</button>`
        }
      </div>
    </div>

    ${
      memoFilters.archived
        ? `<div id="memo-calendar"></div>`
        : `<section class="card memo-composer" id="memo-composer">
            <textarea class="textarea memo-input" id="memo-input" rows="4" maxlength="50000" placeholder="记录此刻的想法…&#10;可以添加图片、视频、录音或任意文件，支持 Markdown 与 #标签"></textarea>
            ${markdownToolbarHtml()}
            <div class="memo-recorder" data-recorder hidden>
              <span class="memo-rec-dot" aria-hidden="true"></span>
              <span class="memo-rec-time" data-rec-time>0:00</span>
              <span class="memo-rec-state" data-rec-state>正在录音…</span>
              <div class="memo-rec-actions">
                <button type="button" class="btn btn-ghost btn-sm" data-rec-cancel>取消</button>
                <button type="button" class="btn btn-primary btn-sm" data-rec-stop>完成</button>
              </div>
            </div>
            <div class="memo-pending-media" id="memo-pending-media" hidden></div>
            <div class="memo-composer-foot">
              <div class="memo-hints">
                <div class="memo-media-tools">
                  <button type="button" class="btn btn-ghost btn-sm" data-pick-file>${icon('upload', 15)}上传</button>
                  <button type="button" class="btn btn-ghost btn-sm" data-capture-media="image">${icon('camera', 15)}拍照</button>
                  <button type="button" class="btn btn-ghost btn-sm" data-capture-media="video">${icon('video', 15)}录像</button>
                  <button type="button" class="btn btn-ghost btn-sm memo-record-btn" data-record-audio>${icon('mic', 15)}<span class="memo-rec-label" data-rec-label>录音</span></button>
                </div>
                <div class="memo-composer-meta-row">
                  <label class="memo-goal-select">
                    ${icon('target', 15)}
                    <select class="select select-sm" id="memo-goal-select" aria-label="关联目标">${goalOptions('')}</select>
                  </label>
                  <span class="tag-preview" id="tag-preview"></span>
                </div>
              </div>
              <button type="button" class="btn btn-primary" id="memo-save">${icon('plus', 16)}发布随记</button>
            </div>
            <input type="file" id="memo-file-input" multiple hidden />
            <input type="file" id="memo-camera-image" accept="image/*" capture="environment" hidden />
            <input type="file" id="memo-camera-video" accept="video/*" capture="environment" hidden />
          </section>`
    }

    <div class="memo-list-head">
      <span id="memo-list-title">全部随记 · ${filteredMemos().length} 条</span>
      ${activeCount && !memoFilters.archived ? `<span class="hint">共 ${activeCount} 个标签引用</span>` : ''}
    </div>

    <div class="memo-grid" id="memo-grid"></div>
  `;

  const grid = container.querySelector('#memo-grid');
  const searchInput = container.querySelector('#memo-search');
  const calendarEl = container.querySelector('#memo-calendar');

  function updateListHead() {
    const head = container.querySelector('#memo-list-title');
    if (!head) return;
    const label =
      memoFilters.archived && memoFilters.date ? formatDateCN(memoFilters.date) : '全部随记';
    head.textContent = `${label} · ${filteredMemos().length} 条`;
  }

  function renderGrid() {
    const memos = filteredMemos();
    const filtering = Boolean(memoFilters.search || memoFilters.tag);
    updateListHead();
    if (!memos.length) {
      grid.innerHTML = emptyState({
        iconName: memoFilters.archived ? 'archive' : 'memo',
        title: filtering
          ? '没有找到匹配的随记'
          : memoFilters.archived && memoFilters.date
            ? '这一天还没有随记'
            : memoFilters.archived
              ? '归档里还没有随记'
              : '还没有任何随记',
        description: filtering
          ? '换个关键词或标签试试。'
          : memoFilters.archived && memoFilters.date
            ? '换一天看看，或者回到随记页写下此刻的想法。'
            : memoFilters.archived
              ? '写下的随记会按日期保存在这里。'
              : '把脑海里的想法写下来，它们会成为你的第二大脑。',
        action: filtering
          ? `<button type="button" class="btn btn-soft" data-action="clear-filter">清空筛选</button>`
          : '',
      });
      return;
    }
    grid.innerHTML = memos.map(memoCardHtml).join('');
    hydrateMedia(grid);
  }

  function renderCalendar() {
    if (!calendarEl) return;
    calendarEl.innerHTML = calendarHtml();
  }

  renderCalendar();
  renderGrid();

  function updateTagPreview() {
    const input = container.querySelector('#memo-input');
    const preview = container.querySelector('#tag-preview');
    if (!input || !preview) return;
    const tags = extractTags(input.value);
    preview.innerHTML = tags.map((tag) => `<span class="tag">#${esc(tag)}</span>`).join('');
  }

  const memoInput = container.querySelector('#memo-input');
  if (memoInput) {
    memoInput.addEventListener('input', debounce(updateTagPreview, 100));
  }
  bindMarkdownToolbar(container);

  let composerAttachments = [];
  let composerBusy = 0;
  const pendingBox = container.querySelector('#memo-pending-media');

  function renderPendingMedia() {
    if (!pendingBox) return;
    if (!composerAttachments.length) {
      pendingBox.hidden = true;
      pendingBox.innerHTML = '';
      return;
    }
    pendingBox.hidden = false;
    pendingBox.innerHTML = composerAttachments.map(pendingMediaHtml).join('');
  }

  async function addMediaFiles(files, durationHint = null) {
    const list = [...(files || [])].filter(Boolean);
    if (!list.length) return;
    const room = MAX_ATTACHMENTS - composerAttachments.length;
    if (room <= 0) {
      toast(`每条随记最多添加 ${MAX_ATTACHMENTS} 个附件`, 'error', 2600);
      return;
    }
    if (list.length > room) toast(`最多还能添加 ${room} 个`, 'error', 2200);
    composerBusy += 1;
    try {
      for (const file of list.slice(0, room)) {
        try {
          const { meta, blob } = await prepareAttachment(file);
          if (meta.kind === 'audio' && !meta.duration && durationHint) {
            meta.duration = Math.round(Number(durationHint) * 10) / 10;
          }
          await putMedia(meta.id, blob);
          composerAttachments.push({ ...meta, previewUrl: await getMediaUrl(meta.id) });
          renderPendingMedia();
        } catch (error) {
          toast(error.message, 'error', 3200);
        }
      }
    } finally {
      composerBusy -= 1;
    }
  }

  function captureMedia(kind, fallback, handler) {
    const bridge = window.FocusBoxNative;
    if (bridge && typeof bridge.captureMedia === 'function') {
      window.__focusboxCaptureResult = async (payload) => {
        if (!payload || payload.cancelled) {
          if (payload && payload.error) toast(payload.error, 'error', 3000);
          return;
        }
        try {
          const response = await fetch(payload.url, { cache: 'no-store' });
          if (!response.ok) throw new Error('读取拍摄文件失败');
          const blob = await response.blob();
          const file = new File(
            [blob],
            payload.name || (kind === 'video' ? '拍摄视频.mp4' : '拍摄照片.jpg'),
            { type: payload.mime || blob.type || (kind === 'video' ? 'video/mp4' : 'image/jpeg') }
          );
          await handler([file]);
        } catch (error) {
          toast(error.message, 'error', 3200);
        } finally {
          if (payload.name && typeof bridge.deleteCapture === 'function') {
            bridge.deleteCapture(payload.name);
          }
        }
      };
      try {
        bridge.captureMedia(kind);
        return;
      } catch (_) {
        /* 原生拍摄入口不可用时退回文件选择器 */
      }
    }
    fallback?.click();
  }

  pendingBox?.addEventListener('click', async (event) => {
    const button = event.target.closest('[data-remove-media]');
    if (!button) return;
    const id = button.dataset.removeMedia;
    composerAttachments = composerAttachments.filter((item) => item.id !== id);
    renderPendingMedia();
    await deleteMedia(id);
  });

  const fileInput = container.querySelector('#memo-file-input');
  const cameraImageInput = container.querySelector('#memo-camera-image');
  const cameraVideoInput = container.querySelector('#memo-camera-video');

  for (const [input, files] of [
    [fileInput, () => fileInput.files],
    [cameraImageInput, () => cameraImageInput.files],
    [cameraVideoInput, () => cameraVideoInput.files],
  ]) {
    input?.addEventListener('change', () => {
      addMediaFiles(files());
      input.value = '';
    });
  }

  container.querySelector('[data-pick-file]')?.addEventListener('click', () => fileInput?.click());
  container.querySelector('[data-capture-media="image"]')?.addEventListener('click', () =>
    captureMedia('image', cameraImageInput, addMediaFiles)
  );
  container.querySelector('[data-capture-media="video"]')?.addEventListener('click', () =>
    captureMedia('video', cameraVideoInput, addMediaFiles)
  );

  const recorder = setupAudioRecorder(container, {
    onRecorded: (file, duration) => addMediaFiles([file], duration),
    onBusyChange: (busy) => {
      composerBusy += busy ? 1 : -1;
    },
  });

  async function saveMemo() {
    if (!memoInput) return;
    if (composerBusy) {
      toast('附件正在处理，请稍候', 'error', 2200);
      return;
    }
    const content = memoInput.value.trim();
    if (!content && !composerAttachments.length) {
      memoInput.focus();
      toast('写点什么，或添加图片、录音或文件', 'error', 2200);
      return;
    }
    const button = container.querySelector('#memo-save');
    const goalSelect = container.querySelector('#memo-goal-select');
    button.disabled = true;
    try {
      await api.post('/api/memos', {
        content,
        attachments: composerAttachments.map(attachmentMeta),
        goalId: goalSelect?.value ? Number(goalSelect.value) : null,
      });
      composerAttachments = [];
      renderPendingMedia();
      memoInput.value = '';
      if (goalSelect) goalSelect.value = '';
      updateTagPreview();
      toast('随记已发布', 'success');
      refresh();
    } catch (error) {
      toast(error.message, 'error');
      button.disabled = false;
    }
  }

  container.querySelector('#memo-save')?.addEventListener('click', saveMemo);

  searchInput.addEventListener(
    'input',
    debounce(() => {
      memoFilters.search = searchInput.value.trim();
      renderGrid();
    }, 200)
  );

  container.querySelector('#tag-filter')?.addEventListener('click', (event) => {
    const chip = event.target.closest('[data-tag]');
    if (!chip) return;
    memoFilters.tag = chip.dataset.tag;
    container.querySelectorAll('#tag-filter .chip').forEach((item) => item.classList.toggle('active', item === chip));
    renderGrid();
  });

  container.querySelector('[data-action="toggle-archive"]').addEventListener('click', () => {
    memoFilters.archived = !memoFilters.archived;
    memoFilters.tag = '';
    memoFilters.date = '';
    if (memoFilters.archived) calendarState.month = todayStr().slice(0, 7);
    refresh();
  });

  container.querySelector('[data-action="new-memo"]')?.addEventListener('click', () => {
    const input = container.querySelector('#memo-input');
    input?.focus();
    input?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  });

  calendarEl?.addEventListener('click', (event) => {
    const shift = event.target.closest('[data-cal-shift]');
    if (shift) {
      const next = shiftMonth(calendarState.month, Number(shift.dataset.calShift) || 0);
      calendarState.month = next;
      if (memoFilters.date && memoFilters.date.slice(0, 7) !== next) memoFilters.date = '';
      renderCalendar();
      renderGrid();
      return;
    }

    const dayButton = event.target.closest('[data-cal-date]');
    if (dayButton) {
      const date = dayButton.dataset.calDate;
      memoFilters.date = memoFilters.date === date ? '' : date;
      renderCalendar();
      renderGrid();
      return;
    }

    if (event.target.closest('[data-action="clear-date"]')) {
      memoFilters.date = '';
      renderCalendar();
      renderGrid();
      return;
    }

    if (event.target.closest('[data-action="cal-today"]')) {
      calendarState.month = todayStr().slice(0, 7);
      if (memoFilters.date && memoFilters.date.slice(0, 7) !== calendarState.month) memoFilters.date = '';
      renderCalendar();
      renderGrid();
    }
  });

  grid.addEventListener('click', async (event) => {
    const tagButton = event.target.closest('[data-tag]');
    if (tagButton) {
      memoFilters.tag = tagButton.dataset.tag;
      memoFilters.archived = false;
      memoFilters.date = '';
      refresh();
      return;
    }

    const clear = event.target.closest('[data-action="clear-filter"]');
    if (clear) {
      memoFilters.search = '';
      memoFilters.tag = '';
      searchInput.value = '';
      container.querySelectorAll('#tag-filter .chip').forEach((item) => item.classList.toggle('active', item.dataset.tag === ''));
      renderGrid();
      return;
    }

    const preview = event.target.closest('[data-preview-media]');
    if (preview) {
      const id = preview.dataset.previewMedia;
      const card = preview.closest('[data-memo-id]');
      const memo = cache.memos.find((item) => item.id === Number(card?.dataset.memoId));
      const attachment = (memo?.attachments || []).find((item) => item.id === id);
      const url = await getMediaUrl(id);
      if (!url) {
        toast('附件文件缺失，可能没有随网盘备份一起恢复', 'error', 3000);
        return;
      }
      openLightbox(url, attachment?.kind || 'image', attachment?.name || '', attachment);
      return;
    }

    const card = event.target.closest('[data-memo-id]');
    const action = event.target.closest('[data-action]')?.dataset.action;
    if (!card || !action) return;
    const memoId = Number(card.dataset.memoId);
    const memo = cache.memos.find((item) => item.id === memoId);
    if (!memo) return;

    try {
      if (action === 'pin') {
        await api.patch(`/api/memos/${memoId}`, { pinned: !memo.pinned });
        toast(memo.pinned ? '已取消置顶' : '已置顶', 'success', 1600);
        refresh();
      } else if (action === 'archive') {
        await api.patch(`/api/memos/${memoId}`, { archived: true });
        toast('随记已归档', 'success', 1600);
        refresh();
      } else if (action === 'restore') {
        await api.patch(`/api/memos/${memoId}`, { archived: false });
        toast('随记已恢复', 'success', 1600);
        refresh();
      } else if (action === 'delete') {
        const confirmed = await confirmDialog({
          title: '删除随记',
          message: '删除后无法恢复，确定要删除这条随记吗？',
          confirmText: '删除',
          danger: true,
        });
        if (!confirmed) return;
        await api.delete(`/api/memos/${memoId}`);
        await deleteMediaMany((memo.attachments || []).map((item) => item.id));
        toast('随记已删除', 'success');
        refresh();
      } else if (action === 'edit') {
        openEditModal(memo);
      } else if (action === 'gallery') {
        openGallery(memo);
      }
    } catch (error) {
      toast(error.message, 'error');
    }
  });

  async function openEditModal(memo) {
    const editAttachments = [];
    for (const attachment of Array.isArray(memo.attachments) ? memo.attachments : []) {
      editAttachments.push({ ...attachment, previewUrl: await getMediaUrl(attachment.id) });
    }
    const removedIds = [];
    const addedIds = [];
    let saved = false;
    let closed = false;
    let autoSaveTimer = null;
    let flushOnClose = null;
    let cancelRecording = null;

    const modal = openModal({
      title: '编辑随记',
      subtitle: '支持 Markdown、#标签与附件，修改会自动保存',
      size: 'modal-md',
      body: `
        <form id="edit-memo-form" class="form-stack">
          ${
            memoCheckinBadgeHtml(memo, { editLink: true })
              ? `<div class="memo-checkin-row memo-checkin-banner">${memoCheckinBadgeHtml(memo, { editLink: true })}</div>`
              : ''
          }
          <textarea class="textarea memo-input memo-edit-input" name="content" rows="2" maxlength="50000" autofocus>${esc(memo.content)}</textarea>
          ${markdownToolbarHtml()}
          <label class="field memo-goal-field">
            <span>关联目标</span>
            <select class="select" name="goalId">${goalOptions(memo.goalId)}</select>
          </label>
          <div class="memo-edit-media">
            <div class="memo-edit-media-head">
              <strong>附件（原文件保存，不压缩）</strong>
              <div class="memo-media-tools">
                <button type="button" class="btn btn-ghost btn-sm" data-edit-pick>${icon('upload', 15)}上传</button>
                <button type="button" class="btn btn-ghost btn-sm" data-edit-capture="image">${icon('camera', 15)}拍照</button>
                <button type="button" class="btn btn-ghost btn-sm" data-edit-capture="video">${icon('video', 15)}录像</button>
                <button type="button" class="btn btn-ghost btn-sm memo-record-btn" data-record-audio>${icon('mic', 15)}<span class="memo-rec-label" data-rec-label>录音</span></button>
              </div>
            </div>
            <div class="memo-recorder" data-recorder hidden>
              <span class="memo-rec-dot" aria-hidden="true"></span>
              <span class="memo-rec-time" data-rec-time>0:00</span>
              <span class="memo-rec-state" data-rec-state>正在录音…</span>
              <div class="memo-rec-actions">
                <button type="button" class="btn btn-ghost btn-sm" data-rec-cancel>取消</button>
                <button type="button" class="btn btn-primary btn-sm" data-rec-stop>完成</button>
              </div>
            </div>
            <div class="memo-pending-media" id="edit-pending-media"></div>
            <input type="file" id="edit-file-input" multiple hidden />
            <input type="file" id="edit-camera-image" accept="image/*" capture="environment" hidden />
            <input type="file" id="edit-camera-video" accept="video/*" capture="environment" hidden />
          </div>
          <div class="form-foot memo-edit-foot">
            <span class="hint">标签会自动从 #标签 中提取，附件只保存在本机</span>
            <div class="modal-actions">
              <span class="save-hint memo-edit-save" data-save-hint>所有修改已保存</span>
              <button type="button" class="btn btn-ghost" data-cancel>关闭</button>
              <button type="submit" class="btn btn-primary">保存修改</button>
            </div>
          </div>
        </form>
      `,
      onMount(root, close) {
        const form = root.querySelector('#edit-memo-form');
        const contentEl = form.elements.content;
        const goalEl = form.elements.goalId;
        const editBox = root.querySelector('#edit-pending-media');
        const saveHint = root.querySelector('[data-save-hint]');
        const saveButton = form.querySelector('button[type="submit"]');
        const fileInput = root.querySelector('#edit-file-input');
        const cameraImageInput = root.querySelector('#edit-camera-image');
        const cameraVideoInput = root.querySelector('#edit-camera-video');
        bindMarkdownToolbar(root);

        const checkinLink = root.querySelector('[data-edit-checkin-link]');
        checkinLink?.addEventListener('click', (event) => {
          event.preventDefault();
          const href = checkinLink.getAttribute('href') || '#/goals';
          close();
          location.hash = href;
        });

        let editBusy = 0;
        let saveChain = Promise.resolve();
        let saving = false;
        let hasSaved = false;
        let lastSavedAt = '';
        let saveError = '';

        const currentSignature = () =>
          JSON.stringify({
            content: contentEl.value.trim(),
            attachments: editAttachments.map(attachmentMeta),
            goalId: goalEl ? goalEl.value : '',
          });
        let savedSignature = currentSignature();

        function setSaveHint(text, state = '') {
          if (!saveHint) return;
          saveHint.classList.toggle('error', state === 'error');
          saveHint.classList.toggle('unsaved', state === 'unsaved');
          saveHint.textContent = text;
        }

        function updateSaveState() {
          if (saveError) {
            setSaveHint(`保存失败：${saveError}`, 'error');
            return;
          }
          if (saving) {
            setSaveHint('正在保存…');
            return;
          }
          if (currentSignature() !== savedSignature) {
            setSaveHint('修改将自动保存…', 'unsaved');
            return;
          }
          if (hasSaved) {
            setSaveHint(`已自动保存 ${lastSavedAt}`);
            return;
          }
          setSaveHint('所有修改已保存');
        }

        function scheduleAutoSave(delay = 700) {
          clearTimeout(autoSaveTimer);
          if (saveError) saveError = '';
          if (currentSignature() === savedSignature) {
            updateSaveState();
            return;
          }
          updateSaveState();
          autoSaveTimer = setTimeout(() => {
            autoSaveTimer = null;
            persist();
          }, delay);
        }

        async function doPersist({ final = false } = {}) {
          if (editBusy && final) {
            toast('附件正在处理，请稍候', 'error', 2200);
            return false;
          }
          const content = contentEl.value.trim();
          const attachments = editAttachments.map(attachmentMeta);
          if (!content && !attachments.length) {
            if (final) {
              contentEl.focus();
              toast('写点什么，或添加图片、录音或文件', 'error', 2200);
            }
            setSaveHint('写点什么，或添加图片、录音或文件', 'error');
            return false;
          }
          const signature = JSON.stringify({ content, attachments, goalId: goalEl ? goalEl.value : '' });
          if (signature === savedSignature) {
            saveError = '';
            updateSaveState();
            return true;
          }
          const savedIds = new Set(attachments.map((item) => item.id));
          const removedSnapshot = removedIds.slice();
          saving = true;
          saveError = '';
          updateSaveState();
          try {
            await api.patch(`/api/memos/${memo.id}`, {
              content,
              attachments,
              goalId: goalEl?.value ? Number(goalEl.value) : null,
            });
            savedSignature = signature;
            saved = true;
            hasSaved = true;
            lastSavedAt = `${pad2(new Date().getHours())}:${pad2(new Date().getMinutes())}`;
            for (let index = addedIds.length - 1; index >= 0; index -= 1) {
              if (savedIds.has(addedIds[index])) addedIds.splice(index, 1);
            }
            if (removedSnapshot.length) {
              for (let index = removedIds.length - 1; index >= 0; index -= 1) {
                if (removedSnapshot.includes(removedIds[index])) removedIds.splice(index, 1);
              }
              await deleteMediaMany(removedSnapshot);
            }
            return true;
          } catch (error) {
            saveError = error.message || '保存失败';
            return false;
          } finally {
            saving = false;
            updateSaveState();
            if (!closed && currentSignature() !== savedSignature) scheduleAutoSave(450);
          }
        }

        function persist(options = {}) {
          const task = saveChain.then(() => doPersist(options));
          saveChain = task.catch(() => false);
          return task;
        }

        flushOnClose = () => {
          clearTimeout(autoSaveTimer);
          autoSaveTimer = null;
          return persist();
        };

        function renderEditMedia() {
          editBox.innerHTML = editAttachments.length
            ? editAttachments.map(pendingMediaHtml).join('')
            : '<p class="hint">还没有附件，可以上传文件、拍照、录像或录音。</p>';
        }

        async function addEditFiles(files, durationHint = null) {
          const list = [...(files || [])].filter(Boolean);
          if (!list.length) return;
          const room = MAX_ATTACHMENTS - editAttachments.length;
          if (room <= 0) {
            toast(`每条随记最多添加 ${MAX_ATTACHMENTS} 个附件`, 'error', 2600);
            return;
          }
          if (list.length > room) toast(`最多还能添加 ${room} 个`, 'error', 2200);
          editBusy += 1;
          let changed = false;
          try {
            for (const file of list.slice(0, room)) {
              try {
                const { meta, blob } = await prepareAttachment(file);
                if (meta.kind === 'audio' && !meta.duration && durationHint) {
                  meta.duration = Math.round(Number(durationHint) * 10) / 10;
                }
                await putMedia(meta.id, blob);
                if (closed) {
                  await deleteMedia(meta.id);
                  continue;
                }
                editAttachments.push({ ...meta, previewUrl: await getMediaUrl(meta.id) });
                addedIds.push(meta.id);
                changed = true;
                renderEditMedia();
              } catch (error) {
                toast(error.message, 'error', 3200);
              }
            }
          } finally {
            editBusy -= 1;
            if (!closed && (changed || currentSignature() !== savedSignature)) {
              scheduleAutoSave(250);
            }
          }
        }

        editBox.addEventListener('click', async (event) => {
          const button = event.target.closest('[data-remove-media]');
          if (!button) return;
          const id = button.dataset.removeMedia;
          const index = editAttachments.findIndex((item) => item.id === id);
          if (index < 0) return;
          editAttachments.splice(index, 1);
          if (addedIds.includes(id)) addedIds.splice(addedIds.indexOf(id), 1);
          removedIds.push(id);
          renderEditMedia();
          scheduleAutoSave(250);
        });

        for (const [input, getFiles] of [
          [fileInput, () => fileInput.files],
          [cameraImageInput, () => cameraImageInput.files],
          [cameraVideoInput, () => cameraVideoInput.files],
        ]) {
          input?.addEventListener('change', () => {
            addEditFiles(getFiles());
            input.value = '';
          });
        }

        root.querySelector('[data-edit-pick]')?.addEventListener('click', () => fileInput?.click());
        root.querySelector('[data-edit-capture="image"]')?.addEventListener('click', () =>
          captureMedia('image', cameraImageInput, addEditFiles)
        );
        root.querySelector('[data-edit-capture="video"]')?.addEventListener('click', () =>
          captureMedia('video', cameraVideoInput, addEditFiles)
        );

        const recorder = setupAudioRecorder(root, {
          onRecorded: (file, duration) => addEditFiles([file], duration),
          onBusyChange: (busy) => {
            editBusy += busy ? 1 : -1;
          },
        });
        cancelRecording = () => recorder.cancel();

        renderEditMedia();
        updateSaveState();
        contentEl.addEventListener('input', () => {
          autoGrowTextarea(contentEl);
          scheduleAutoSave(700);
        });
        goalEl?.addEventListener('change', () => scheduleAutoSave(250));

        root.querySelector('[data-cancel]').addEventListener('click', () => {
          clearTimeout(autoSaveTimer);
          autoSaveTimer = null;
          close();
        });
        form.addEventListener('submit', async (event) => {
          event.preventDefault();
          clearTimeout(autoSaveTimer);
          autoSaveTimer = null;
          if (editBusy) {
            toast('附件正在处理，请稍候', 'error', 2200);
            return;
          }
          if (saveButton) saveButton.disabled = true;
          try {
            const ok = await persist({ final: true });
            if (!ok) return;
            toast('随记已更新', 'success', 1600);
            close();
          } finally {
            if (saveButton) saveButton.disabled = false;
          }
        });
      },
      onClose() {
        closed = true;
        cancelRecording?.();
        const flushing = flushOnClose ? flushOnClose() : Promise.resolve(true);
        flushing.finally(async () => {
          if (addedIds.length) {
            const leftovers = addedIds.splice(0);
            await deleteMediaMany(leftovers);
          }
          if (saved && location.hash.startsWith('#/memos')) refresh();
        });
      },
    });
    return modal;
  }

  // 从首页点击「最近随记」直接打开编辑
  const memoParam = Number(query.get('memo'));
  if (memoParam) {
    history.replaceState(null, '', '#/memos');
    const memo = cache.memos.find((item) => item.id === memoParam);
    if (memo) setTimeout(() => openEditModal(memo), 120);
  }

  return () => {
    recorder.destroy();
    closeGallery();
    closeLightbox();
  };
}
