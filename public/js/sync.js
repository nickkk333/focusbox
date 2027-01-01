/* ==========================================================================
   FocusBox · 跨设备增量同步（WebDAV）

   云端结构：

     <备份目录>/sync/state.json
     <备份目录>/sync/media/<原始文件名>

   - state.json 保存全部文本记录、设置、删除标记与设备信息，体积很小；
   - 附件仍按原始文件单独上传，不压缩、不转码，并保留原始文件名和后缀，
     网盘里可以直接打开查看；重名附件自动追加 (2)、(3)… 区分；
   - 合并按记录 ID + updatedAt 做 last-write-wins，删除使用墓碑（tombstone），
     因此手机和电脑各自离线修改后，下一次同步会收敛到同一份数据；
   - 同一时间戳的记录用稳定 JSON 决胜，避免两端反复覆盖；
   - 自动同步在应用启动、回到前台和本地写入后触发，另外每 2 分钟检查一次。
   ========================================================================== */

import { api } from './api.js';
import { bus } from './bus.js';
import {
  buildRemoteAttachmentNames,
  collectAttachments,
  remoteAttachmentName,
} from './backup.js';
import { getMediaBlob, putMedia } from './media.js';
import {
  downloadToBlob,
  ensureDirectory,
  listFileNames,
  loadWebdavConfig,
  remoteRoot,
  request,
  requestError,
  saveWebdavConfig,
  uploadBlob,
} from './webdav.js';

const ENABLED_KEY = 'focusbox.sync.enabled.v1';
const STATUS_KEY = 'focusbox.sync.status.v1';
const SYNC_DIRECTORY = 'sync';
const SYNC_FILE = 'state.json';
const AUTO_INTERVAL = 120000;
const CHANGE_DELAY = 4500;
const FOCUS_DELAY = 1200;

let running = null;
let intervalTimer = null;
let changeTimer = null;
let started = false;

function readBoolean(key) {
  try {
    return localStorage.getItem(key) === '1';
  } catch (_) {
    return false;
  }
}

function writeBoolean(key, value) {
  try {
    localStorage.setItem(key, value ? '1' : '0');
  } catch (_) {
    /* 本地存储不可用时仅影响本次会话 */
  }
}

export function isSyncEnabled() {
  return readBoolean(ENABLED_KEY);
}

export function setSyncEnabled(enabled) {
  writeBoolean(ENABLED_KEY, Boolean(enabled));
  if (enabled) scheduleSync(FOCUS_DELAY);
  else {
    clearTimeout(changeTimer);
    changeTimer = null;
  }
}

export function getSyncStatus() {
  let status = null;
  try {
    status = JSON.parse(localStorage.getItem(STATUS_KEY) || 'null');
  } catch (_) {
    status = null;
  }
  return {
    lastSyncAt: typeof status?.lastSyncAt === 'string' ? status.lastSyncAt : '',
    lastResult: status?.lastResult && typeof status.lastResult === 'object' ? status.lastResult : null,
    lastError: typeof status?.lastError === 'string' ? status.lastError : '',
  };
}

function saveStatus(patch) {
  const status = { ...getSyncStatus(), ...patch };
  try {
    localStorage.setItem(STATUS_KEY, JSON.stringify(status));
  } catch (_) {
    /* 忽略状态写入失败 */
  }
  bus.emit('sync-status', status);
  return status;
}

export function syncResultText(result) {
  if (result?.waiting) return '等待另一台设备先同步数据';
  const parts = [];
  if (result.added) parts.push(`新增 ${result.added}`);
  if (result.updated) parts.push(`更新 ${result.updated}`);
  if (result.deleted) parts.push(`删除 ${result.deleted}`);
  if (result.uploadedMedia) parts.push(`上传附件 ${result.uploadedMedia}`);
  if (result.downloadedMedia) parts.push(`下载附件 ${result.downloadedMedia}`);
  if (result.missingMedia) parts.push(`缺少附件 ${result.missingMedia}`);
  return parts.length ? parts.join('、') : '已是最新';
}

function sortedObject(input) {
  const result = {};
  for (const key of Object.keys(input || {}).sort()) result[key] = input[key];
  return result;
}

function comparableState(state) {
  const snapshot = state?.snapshot || {};
  const deleted = {};
  for (const key of Object.keys(state?.deleted || {}).sort()) {
    deleted[key] = sortedObject(state.deleted[key]);
  }
  return JSON.stringify({
    projects: snapshot.projects,
    goals: snapshot.goals,
    tasks: snapshot.tasks,
    checkins: snapshot.checkins,
    subtasks: snapshot.subtasks,
    timeEntries: snapshot.timeEntries,
    memos: snapshot.memos,
    sessions: snapshot.sessions,
    settings: snapshot.settings,
    deleted,
    settingsUpdatedAt: state?.settingsUpdatedAt,
  });
}

function sameSyncState(left, right) {
  if (!left || !right) return false;
  try {
    // snapshot.exportedAt 每次导出都会变化，不参与“是否有变化”的判断。
    return comparableState(left) === comparableState(right);
  } catch (_) {
    return false;
  }
}

async function writeRemoteState(config, url, payload) {
  const response = await request(config, {
    method: 'PUT',
    url,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    bodyText: JSON.stringify({
      ...payload,
      app: 'focusbox-sync',
      schema: 1,
      exportedAt: new Date().toISOString(),
    }),
    timeout: 180000,
  });
  if (!response.ok) throw requestError('写入同步状态', response);
}

function parseRemoteState(text) {
  let data = null;
  try {
    data = JSON.parse(String(text || ''));
  } catch (_) {
    throw new Error('云端同步文件已损坏，无法解析');
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error('云端同步文件格式错误');
  }
  if (!data.snapshot || typeof data.snapshot !== 'object') {
    throw new Error('云端同步文件缺少记录内容');
  }
  return data;
}

async function syncMedia(config, mediaDir, snapshot, onProgress) {
  const attachments = collectAttachments(snapshot);
  const remoteNames = buildRemoteAttachmentNames(attachments);
  const remoteFiles = await listFileNames(config, mediaDir);

  let uploadedMedia = 0;
  let downloadedMedia = 0;
  let missingMedia = 0;
  for (let index = 0; index < attachments.length; index += 1) {
    const attachment = attachments[index];
    const blob = await getMediaBlob(attachment.id);
    const remoteName = remoteNames.get(String(attachment.id)) || remoteAttachmentName(attachment);
    const remoteHas = remoteFiles.has(remoteName);
    const remoteLegacyHas = remoteFiles.has(attachment.id);
    const label = `${index + 1}/${attachments.length}`;

    if (blob && !remoteHas) {
      onProgress?.({
        phase: 'media',
        current: index + 1,
        total: attachments.length,
        message: `正在上传附件 ${label}`,
      });
      await uploadBlob(
        config,
        `${mediaDir}/${encodeURIComponent(remoteName)}`,
        blob,
        attachment.mime,
        (done, total) => {
          onProgress?.({
            phase: 'media',
            current: index + 1,
            total: attachments.length,
            percent: total ? Math.round((done / total) * 100) : 100,
            message: `正在上传附件 ${label}`,
          });
        }
      );
      uploadedMedia += 1;
      continue;
    }

    if (!blob && (remoteHas || remoteLegacyHas)) {
      onProgress?.({
        phase: 'media',
        current: index + 1,
        total: attachments.length,
        message: `正在下载附件 ${label}`,
      });
      const remotePath = remoteHas ? remoteName : attachment.id;
      const downloaded = await downloadToBlob(
        config,
        `${mediaDir}/${encodeURIComponent(remotePath)}`,
        attachment.mime
      );
      if (downloaded) {
        try {
          await putMedia(attachment.id, downloaded);
          downloadedMedia += 1;
        } catch (_) {
          missingMedia += 1;
        }
      } else {
        missingMedia += 1;
      }
      continue;
    }

    if (!blob && !remoteHas && !remoteLegacyHas) missingMedia += 1;
  }

  // 不在同步过程中清理本地附件，避免误删同步期间刚创建、尚未写入快照的文件。
  // 月度删除与「清空数据」仍会按各自流程清理。
  return { uploadedMedia, downloadedMedia, missingMedia };
}

async function runSync({ manual = false, onProgress } = {}) {
  const config = loadWebdavConfig();
  if (!config.url) throw new Error('请先填写 WebDAV 地址并保存配置');

  const root = remoteRoot(config);
  onProgress?.({ phase: 'connect', message: '正在连接网盘…' });
  await ensureDirectory(config, root);
  const dir = `${root}/${SYNC_DIRECTORY}`;
  const mediaDir = `${dir}/media`;
  await ensureDirectory(config, dir);
  await ensureDirectory(config, mediaDir);

  onProgress?.({ phase: 'local', message: '正在整理本机数据…' });
  const local = await api.get('/api/sync/export');

  onProgress?.({ phase: 'remote', message: '正在读取云端同步状态…' });
  const remoteResponse = await request(config, {
    method: 'GET',
    url: `${dir}/${SYNC_FILE}`,
    timeout: 120000,
  });

  let remote = null;
  if (remoteResponse.status === 200 && remoteResponse.bodyText) {
    remote = parseRemoteState(remoteResponse.bodyText);
  } else if (remoteResponse.status !== 404) {
    throw requestError('读取同步状态', remoteResponse);
  }

  let mergedPayload = null;
  let mergeResult = { added: 0, updated: 0, deleted: 0, adopted: false };

  if (!remote) {
    // 全新的云端目录：只有已经产生过真实数据的设备才建立同步文件。
    // 首次安装的示例内容不写入云端，避免另一台设备收到重复的默认项目。
    if (local.pristine) {
      const result = {
        ...mergeResult,
        uploadedMedia: 0,
        downloadedMedia: 0,
        missingMedia: 0,
        waiting: true,
      };
      saveStatus({
        lastSyncAt: new Date().toISOString(),
        lastError: '',
        lastResult: result,
      });
      return { ...result, message: '等待另一台设备先同步数据' };
    }
    mergedPayload = { ...local, pristine: false };
    onProgress?.({ phase: 'state', message: '正在写入云端同步状态…' });
    await writeRemoteState(config, `${dir}/${SYNC_FILE}`, mergedPayload);
  } else {
    onProgress?.({ phase: 'merge', message: '正在合并记录…' });
    mergeResult = await api.post('/api/sync/merge', { state: remote });
    const after = await api.get('/api/sync/export');
    if (!after.pristine && !sameSyncState(after, remote)) {
      mergedPayload = { ...after, pristine: false };
      onProgress?.({ phase: 'state', message: '正在保存合并结果…' });
      await writeRemoteState(config, `${dir}/${SYNC_FILE}`, mergedPayload);
    } else {
      mergedPayload = after;
    }
  }

  if (
    local?.snapshot?.settings &&
    JSON.stringify(local.snapshot.settings) !== JSON.stringify(mergedPayload?.snapshot?.settings)
  ) {
    bus.emit('settings-changed', mergedPayload.snapshot.settings);
  }

  onProgress?.({ phase: 'media', message: '正在检查附件…' });
  const mediaResult = await syncMedia(config, mediaDir, mergedPayload.snapshot, onProgress);

  const result = {
    ...mergeResult,
    ...mediaResult,
    waiting: false,
  };

  const lastSyncAt = new Date().toISOString();
  saveStatus({ lastSyncAt, lastError: '', lastResult: result });
  saveWebdavConfig({ ...config, lastSyncAt });

  if (mergeResult.added || mergeResult.updated || mergeResult.deleted || mediaResult.downloadedMedia) {
    bus.emit('badges-refresh');
    // 用户正在编辑或查看浮层时先不打断，下次进入页面会读到合并后的数据。
    const active = document.activeElement;
    const editing =
      active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.isContentEditable);
    const overlay = document.querySelector('.modal, dialog[open], .memo-lightbox, .drawer');
    if (!editing && !overlay) bus.emit('reload-view');
  }

  if (manual) {
    bus.emit('sync-finished', { ok: true, result, message: syncResultText(result) });
  }
  return result;
}

export function syncNow({ manual = false, onProgress } = {}) {
  if (running) return running;
  running = runSync({ manual, onProgress })
    .catch((error) => {
      const message = error?.message || '同步失败';
      saveStatus({ lastError: message, lastResult: null });
      if (manual) bus.emit('sync-finished', { ok: false, message });
      throw error;
    })
    .finally(() => {
      running = null;
    });
  return running;
}

export function scheduleSync(delay = CHANGE_DELAY) {
  if (!isSyncEnabled()) return;
  const config = loadWebdavConfig();
  if (!config.url) return;
  clearTimeout(changeTimer);
  changeTimer = setTimeout(() => {
    changeTimer = null;
    if (!isSyncEnabled()) return;
    syncNow().catch(() => {});
  }, Math.max(0, delay));
}

export function initSync() {
  if (started) return;
  started = true;

  bus.on('data-changed', () => {
    if (isSyncEnabled()) scheduleSync(CHANGE_DELAY);
  });
  bus.on('sync-request', () => {
    if (isSyncEnabled()) scheduleSync(0);
  });

  if (isSyncEnabled() && loadWebdavConfig().url) {
    scheduleSync(FOCUS_DELAY);
  }

  if (!intervalTimer) {
    intervalTimer = setInterval(() => {
      if (isSyncEnabled() && loadWebdavConfig().url) syncNow().catch(() => {});
    }, AUTO_INTERVAL);
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    if (!isSyncEnabled() || !loadWebdavConfig().url) return;
    const last = getSyncStatus().lastSyncAt;
    const elapsed = last ? Date.now() - new Date(last).getTime() : Infinity;
    if (elapsed > 20000) scheduleSync(600);
  });
}
