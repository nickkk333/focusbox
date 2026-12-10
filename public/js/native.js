import { api, withQuery } from './api.js';

/**
 * Android 原生能力的薄封装。
 *
 * 网页源码同时可以跑在浏览器里，因此所有入口都先检查原生桥是否存在，
 * 不存在时安静降级，不影响界面渲染。
 */

function bridge() {
  if (typeof window === 'undefined') return null;
  return window.FocusBoxNative || null;
}

export function isNativeApp() {
  const native = bridge();
  return Boolean(native && typeof native.syncReminders === 'function');
}

let syncingPlan = false;
let planQueued = false;

/** 把未来几天的提醒计划交给 Android AlarmManager 排期。 */
export async function syncReminderPlan() {
  const native = bridge();
  if (!native || typeof native.syncReminders !== 'function') return false;
  if (syncingPlan) {
    planQueued = true;
    return false;
  }
  syncingPlan = true;
  try {
    const data = await api.get(withQuery('/api/notifications/plan', { days: 10 }));
    const plan = Array.isArray(data?.plan) ? data.plan : [];
    native.syncReminders(
      JSON.stringify({ enabled: Boolean(data?.enabled), plan })
    );
    return true;
  } catch (_) {
    return false;
  } finally {
    syncingPlan = false;
    if (planQueued) {
      planQueued = false;
      syncReminderPlan().catch(() => {});
    }
  }
}

/** 番茄钟结束由系统闹钟提醒，暂停 / 停止时取消。 */
export function scheduleTimerReminder(endAtMs, title, body, link = '#/pomodoro') {
  const native = bridge();
  if (!native || typeof native.scheduleTimerReminder !== 'function') return;
  if (!Number.isFinite(endAtMs) || endAtMs <= Date.now()) return;
  try {
    native.scheduleTimerReminder(endAtMs, title || '专注完成', body || '', link);
  } catch (_) {
    /* 原生提醒不可用时忽略 */
  }
}

export function cancelTimerReminder() {
  const native = bridge();
  if (!native || typeof native.cancelTimerReminder !== 'function') return;
  try {
    native.cancelTimerReminder();
  } catch (_) {
    /* 忽略取消失败 */
  }
}

/** 立即显示一条系统通知（测试提醒、番茄完成等）。 */
export function showSystemNotification(id, title, body, link) {
  const native = bridge();
  if (!native || typeof native.showNotification !== 'function') return false;
  try {
    native.showNotification(String(id || ''), String(title || ''), String(body || ''), link || '');
    return true;
  } catch (_) {
    return false;
  }
}

export function getNotificationStatus() {
  const native = bridge();
  if (!native || typeof native.notificationStatus !== 'function') return null;
  try {
    const raw = native.notificationStatus();
    const data = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return data && typeof data === 'object' ? data : null;
  } catch (_) {
    return null;
  }
}

/** 打开系统里的「应用通知」设置页。 */
export function openNotificationSettings() {
  const native = bridge();
  if (!native || typeof native.openNotificationSettings !== 'function') return false;
  try {
    native.openNotificationSettings();
    return true;
  } catch (_) {
    return false;
  }
}

/** 请求 Android 13+ 的通知权限，返回是否授权。 */
export function requestNotificationPermission() {
  const native = bridge();
  if (!native || typeof native.requestNotificationPermission !== 'function') {
    return Promise.resolve(false);
  }
  if (native.notificationStatus) {
    const status = getNotificationStatus();
    if (status && status.notifications) return Promise.resolve(true);
  }
  return new Promise((resolve) => {
    let settled = false;
    const finish = (granted) => {
      if (settled) return;
      settled = true;
      window.__focusboxNotificationPermissionResult = null;
      resolve(Boolean(granted));
    };
    window.__focusboxNotificationPermissionResult = (granted) => finish(granted);
    // 用户可能切到系统设置后再返回，给一个较长的兜底时间。
    setTimeout(() => {
      const status = getNotificationStatus();
      finish(Boolean(status && status.notifications));
    }, 20000);
    try {
      native.requestNotificationPermission();
    } catch (_) {
      finish(false);
    }
  });
}
