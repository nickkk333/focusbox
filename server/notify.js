'use strict';

const { db, nowIso } = require('./db');

const MAX_NOTIFICATIONS = 500;

function mapNotification(row) {
  if (!row) return null;
  return {
    id: row.id,
    kind: row.kind,
    title: row.title,
    body: row.body,
    link: row.link || null,
    read: Boolean(row.read),
    createdAt: row.created_at,
  };
}

function pruneNotifications() {
  db.prepare(
    `DELETE FROM notifications
     WHERE id NOT IN (SELECT id FROM notifications ORDER BY id DESC LIMIT ?)`
  ).run(MAX_NOTIFICATIONS);
}

// dedupeKey 相同则不会重复插入，定时任务可以放心地反复检查。
function addNotification({ kind = 'system', title, body = '', link = null, dedupeKey = null }) {
  if (!title) return { created: false, notification: null };
  const createdAt = nowIso();
  const info = dedupeKey
    ? db
        .prepare(
          `INSERT INTO notifications (kind, title, body, link, dedupe_key, read, created_at)
           VALUES (?, ?, ?, ?, ?, 0, ?)
           ON CONFLICT(dedupe_key) DO NOTHING`
        )
        .run(kind, title, body, link, dedupeKey, createdAt)
    : db
        .prepare(
          `INSERT INTO notifications (kind, title, body, link, dedupe_key, read, created_at)
           VALUES (?, ?, ?, ?, NULL, 0, ?)`
        )
        .run(kind, title, body, link, createdAt);

  if (!info.changes) return { created: false, notification: null };
  pruneNotifications();
  const row = dedupeKey
    ? db.prepare('SELECT * FROM notifications WHERE dedupe_key = ?').get(dedupeKey)
    : db.prepare('SELECT * FROM notifications WHERE id = ?').get(Number(info.lastInsertRowid));
  return { created: true, notification: mapNotification(row) };
}

function unreadCount() {
  return db.prepare('SELECT COUNT(*) AS count FROM notifications WHERE read = 0').get().count;
}

function markAllRead() {
  db.prepare('UPDATE notifications SET read = 1 WHERE read = 0').run();
  return unreadCount();
}

// 只在应用内写入提醒消息（通知中心铃铛），不再推送到任何外部渠道。
async function notify(options) {
  return addNotification(options);
}

module.exports = {
  mapNotification,
  addNotification,
  unreadCount,
  markAllRead,
  notify,
};
