/* ==========================================================================
   FocusBox · WebDAV 月度备份

   备份结构（云端只增不删，由用户自行在网盘侧管理）：

     <备份目录>/YYYY-MM/records.json
     <备份目录>/YYYY-MM/media/<附件ID>

   - 每月一个文件夹，同月再次备份会覆盖该月的 records.json 与媒体文件。
   - 备份包含全部项目、任务、子任务、打卡、时间记录、随记、附件元数据与设置。
   - 图片 / 视频 / 录音 / 文件等附件单独上传，避免把大文件塞进 JSON。
   - 恢复按记录 ID + 原始时间戳合并，不删除手机上的新数据，也不会重复。
   - 传输层在 webdav.js：APK 走原生桥接，桌面浏览器走本地同源代理。
   ========================================================================== */

import { api } from './api.js';
import { getMediaBlob, putMedia, pruneMedia } from './media.js';
import {
  currentMonthKey,
  downloadToBlob,
  ensureDirectory,
  listFileIds,
  loadWebdavConfig,
  monthLabel,
  propfind,
  remoteRoot,
  request,
  requestError,
  saveWebdavConfig,
  uploadBlob,
} from './webdav.js';

export {
  currentMonthKey,
  loadWebdavConfig,
  monthLabel,
  saveWebdavConfig,
  testWebdav,
} from './webdav.js';

export function collectAttachments(snapshot) {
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

function hrefName(href) {
  let pathname = String(href || '').trim();
  if (/^https?:\/\//i.test(pathname)) {
    try {
      pathname = new URL(pathname).pathname;
    } catch (_) {
      /* 保持原始字符串 */
    }
  }
  pathname = pathname.split('?')[0].split('#')[0].replace(/\/+$/, '');
  const last = pathname.split('/').filter(Boolean).pop() || '';
  try {
    return decodeURIComponent(last);
  } catch (_) {
    return last;
  }
}

export async function listCloudMonths(config) {
  const normalized = saveWebdavConfig(config);
  const root = remoteRoot(normalized);
  await ensureDirectory(normalized, root);
  const items = await propfind(normalized, root, 1);
  const months = new Set();
  for (const item of items) {
    if (!item.isDir) continue;
    const name = hrefName(item.href);
    if (/^\d{4}-\d{2}$/.test(name)) months.add(name);
  }
  return [...months].sort((a, b) => b.localeCompare(a));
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
