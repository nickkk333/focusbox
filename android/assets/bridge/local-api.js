/* ==========================================================================
   FocusBox · 纯浏览器端离线 API（Android WebView / local 模式）

   在 WebView 内提供前端所需的 /api/* 接口，不发任何网络请求。
   数据以「整份 v2 备份快照」的形式持久化在一个 localStorage key 中。

   本文件是 ES Module，只导出一个工厂 createLocalApi({ storage, now })。
   接口字段与前端页面约定保持一致。
   ========================================================================== */

const STORAGE_KEY = 'focusbox.local.v2';
const NOTIFICATIONS_KEY = 'focusbox.local.notifications.v2';
// 与 package.json / MainActivity 的发布版本一致；离线 APK 没有运行时配置文件，故内置常量。
const VERSION = '1.9.6';
const PALETTE = ['#ef5b4c', '#f59e0b', '#2f9e79', '#4c7bf4', '#8b5cf6', '#ec4899', '#14b8a6', '#64748b'];
const MODES = ['focus', 'short', 'long'];
const TASK_TYPES = ['single', 'daily'];
const SYNC_COLLECTIONS = [
  'projects',
  'goals',
  'tasks',
  'checkins',
  'subtasks',
  'timeEntries',
  'memos',
  'sessions',
];
const ID_NAMESPACE_SIZE = 1000000000;
const ID_NAMESPACE_LIMIT = 9000000;
const DELETED_RETENTION_DAYS = 180;

function emptyDeletedMap() {
  const map = {};
  for (const key of SYNC_COLLECTIONS) map[key] = {};
  return map;
}

/** 与属性顺序无关的 JSON，用于时间戳相同时的稳定决胜。 */
function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  return `{${Object.keys(value)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`)
    .join(',')}}`;
}

const SETTINGS_DEFAULTS = Object.freeze({
  focusMinutes: 25,
  shortBreakMinutes: 5,
  longBreakMinutes: 15,
  longBreakInterval: 4,
  autoStartBreaks: false,
  autoStartFocus: false,
  soundEnabled: true,
  notificationsEnabled: true,
  dailyGoalMinutes: 120,
  theme: 'system',
  remindersEnabled: true,
  taskRemindersEnabled: true,
  taskReminderTime: '08:30',
  dailyCheckinEnabled: true,
  dailyCheckinTime: '09:00',
  dailyDigestEnabled: true,
  dailyDigestTime: '21:00',
  memoReminderEnabled: true,
  memoReminderTime: '23:00',
  pomodoroRemindersEnabled: true,
  reminderTimezone: 'Asia/Shanghai',
});

const WELCOME_MEMO = `# 欢迎使用专注盒子

这里把 **随记**、**番茄钟** 和 **目标清单** 放在了一起，帮你从「记下来」到「专注完成」一步到位。

## 快速上手
1. 在「目标」页新建今天要做的事，设置优先级与预计时长，还能拆解二级目标。
2. 到「番茄钟」页选择目标，开始一个 25 分钟的专注。
3. 灵感闪现时，去「随记」页随手记录，支持 Markdown 与 #标签。

> 小提示：番茄钟完成后会自动记录专注时长，并同步到目标和统计中。

#使用指南 #专注`;

/* -------------------------------------------------------------------------- */
/* 纯工具函数（与 server/utils.js 行为一致）                                    */
/* -------------------------------------------------------------------------- */

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function httpError(status, message) {
  return new HttpError(status, message);
}

function asText(value, { max = 100000, fallback = '' } = {}) {
  if (value === null || value === undefined) return fallback;
  const text = String(value).replace(/\r\n/g, '\n');
  return text.slice(0, max);
}

function asInt(value, { min = 0, max = 1000000, fallback = 0 } = {}) {
  const number = Number.parseInt(value, 10);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, number));
}

function asDateString(value) {
  if (value === null || value === undefined || value === '') return null;
  const text = String(value).trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) throw httpError(400, '日期格式应为 YYYY-MM-DD');
  const date = new Date(`${text}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) throw httpError(400, '日期无效');
  return text;
}

function parseId(value) {
  const id = Number.parseInt(value, 10);
  if (!Number.isFinite(id) || id <= 0) throw httpError(400, '无效的 ID');
  return id;
}

function extractTags(content) {
  const tags = [];
  const seen = new Set();
  const regex = /(^|[\s(（[【])#([\p{L}\p{N}_-]{1,32})/gu;
  let match;
  while ((match = regex.exec(content)) !== null) {
    const tag = match[2];
    if (!seen.has(tag)) {
      seen.add(tag);
      tags.push(tag);
    }
    if (tags.length >= 20) break;
  }
  return tags;
}

function sanitizeAttachments(value) {
  if (!Array.isArray(value)) return [];
  const attachments = [];
  const seen = new Set();
  for (const item of value) {
    if (!item || typeof item !== 'object' || attachments.length >= 12) continue;
    const id = asText(item.id, { max: 80 }).trim();
    if (!/^[A-Za-z0-9_-]{6,80}$/.test(id) || seen.has(id)) continue;
    const kind =
      item.kind === 'video'
        ? 'video'
        : item.kind === 'audio'
          ? 'audio'
          : item.kind === 'file'
            ? 'file'
            : item.kind === 'image'
              ? 'image'
              : '';
    if (!kind) continue;
    const mime =
      asText(item.mime, { max: 120 }).trim().toLowerCase() ||
      (kind === 'video'
        ? 'video/mp4'
        : kind === 'audio'
          ? 'audio/mp4'
          : kind === 'image'
            ? 'image/jpeg'
            : 'application/octet-stream');
    if (kind === 'image' && !mime.startsWith('image/')) continue;
    if (kind === 'video' && !mime.startsWith('video/')) continue;
    if (kind === 'audio' && !mime.startsWith('audio/')) continue;
    const fallbackName =
      kind === 'video' ? '视频' : kind === 'audio' ? '录音' : kind === 'file' ? '文件' : '图片';
    const name = asText(item.name, { max: 160 }).trim() || fallbackName;
    const size = asInt(item.size, { min: 0, max: 16 * 1024 * 1024 * 1024, fallback: 0 });
    const width = asInt(item.width, { min: 0, max: 100000, fallback: 0 });
    const height = asInt(item.height, { min: 0, max: 100000, fallback: 0 });
    const duration = Math.min(86400, Math.max(0, Number(item.duration) || 0));
    seen.add(id);
    attachments.push({
      id,
      kind,
      name,
      mime,
      size,
      width: width || null,
      height: height || null,
      duration: duration || null,
    });
  }
  return attachments;
}

function clampInt(value, min, max, fallback) {
  const number = Number.parseInt(value, 10);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, number));
}

function normalizeTime(value, fallback) {
  const text = String(value ?? '').trim();
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(text) ? text : fallback;
}

function normalizeTimezone(value, fallback) {
  const text = String(value ?? '').trim().slice(0, 64);
  if (!text) return fallback;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: text }).format(new Date());
    return text;
  } catch (_) {
    return fallback;
  }
}

function normalizeSettings(input, base) {
  const current = { ...SETTINGS_DEFAULTS, ...(base || {}) };
  const next = { ...current };
  if (input && typeof input === 'object' && !Array.isArray(input)) {
    if ('focusMinutes' in input) next.focusMinutes = clampInt(input.focusMinutes, 1, 180, current.focusMinutes);
    if ('shortBreakMinutes' in input) next.shortBreakMinutes = clampInt(input.shortBreakMinutes, 1, 60, current.shortBreakMinutes);
    if ('longBreakMinutes' in input) next.longBreakMinutes = clampInt(input.longBreakMinutes, 1, 120, current.longBreakMinutes);
    if ('longBreakInterval' in input) next.longBreakInterval = clampInt(input.longBreakInterval, 2, 8, current.longBreakInterval);
    if ('dailyGoalMinutes' in input) next.dailyGoalMinutes = clampInt(input.dailyGoalMinutes, 15, 720, current.dailyGoalMinutes);
    if ('autoStartBreaks' in input) next.autoStartBreaks = Boolean(input.autoStartBreaks);
    if ('autoStartFocus' in input) next.autoStartFocus = Boolean(input.autoStartFocus);
    if ('soundEnabled' in input) next.soundEnabled = Boolean(input.soundEnabled);
    if ('notificationsEnabled' in input) next.notificationsEnabled = Boolean(input.notificationsEnabled);
    if ('theme' in input && ['light', 'dark', 'system'].includes(input.theme)) next.theme = input.theme;
    if ('remindersEnabled' in input) next.remindersEnabled = Boolean(input.remindersEnabled);
    if ('taskRemindersEnabled' in input) next.taskRemindersEnabled = Boolean(input.taskRemindersEnabled);
    if ('dailyCheckinEnabled' in input) next.dailyCheckinEnabled = Boolean(input.dailyCheckinEnabled);
    if ('dailyDigestEnabled' in input) next.dailyDigestEnabled = Boolean(input.dailyDigestEnabled);
    if ('memoReminderEnabled' in input) next.memoReminderEnabled = Boolean(input.memoReminderEnabled);
    if ('pomodoroRemindersEnabled' in input) {
      next.pomodoroRemindersEnabled = Boolean(input.pomodoroRemindersEnabled);
    }
    if ('taskReminderTime' in input) {
      next.taskReminderTime = normalizeTime(input.taskReminderTime, current.taskReminderTime);
    }
    if ('dailyCheckinTime' in input) {
      next.dailyCheckinTime = normalizeTime(input.dailyCheckinTime, current.dailyCheckinTime);
    }
    if ('dailyDigestTime' in input) {
      next.dailyDigestTime = normalizeTime(input.dailyDigestTime, current.dailyDigestTime);
    }
    if ('memoReminderTime' in input) {
      next.memoReminderTime = normalizeTime(input.memoReminderTime, current.memoReminderTime);
    }
    if ('reminderTimezone' in input) {
      next.reminderTimezone = normalizeTimezone(input.reminderTimezone, current.reminderTimezone);
    }
  }
  return next;
}

function normalizeDate(value) {
  if (/^\d{4}-\d{2}-\d{2}$/.test(String(value || ''))) return String(value);
  return null;
}

function addDays(dateString, amount) {
  const date = new Date(`${dateString}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + amount);
  return date.toISOString().slice(0, 10);
}

function localToUtcIso(dateString, offsetMinutes) {
  return new Date(Date.parse(`${dateString}T00:00:00Z`) - offsetMinutes * 60000).toISOString();
}

function dayKeys(from, to) {
  const keys = [];
  let cursor = from;
  while (cursor <= to && keys.length < 400) {
    keys.push(cursor);
    cursor = addDays(cursor, 1);
  }
  return keys;
}

// 与 server/utils.js 保持一致；返回值恒为非空字符串，布尔化后恒为 true。
function localDateModifier(tzOffset) {
  const offset = Number.parseInt(tzOffset, 10);
  const minutes = Number.isFinite(offset) ? -offset : 0;
  return `${minutes} minutes`;
}

function isoOrNull(value) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/**
 * 随记时间统一精确到分钟。
 *
 * 备份恢复按「记录 ID + 原始时间戳」判重，如果同一分钟内的随记因为毫秒或
 * 秒的格式差异被当成不同记录，重复恢复时就会产生副本。这里把随记时间
 * 归一化为「分钟整」的 ISO 字符串，备份、恢复和本机读取都使用同一格式。
 */
function minuteIso(value) {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  date.setSeconds(0, 0);
  return date.toISOString();
}

function normalizeMemoTimes(memo) {
  const createdAt = minuteIso(memo?.createdAt) || isoOrNull(memo?.createdAt) || '';
  const updatedAt = minuteIso(memo?.updatedAt) || minuteIso(createdAt) || createdAt;
  return { ...memo, createdAt, updatedAt };
}

function arrayOf(payload, key) {
  const value = payload?.[key];
  return Array.isArray(value) ? value : [];
}

function taskType(value, fallback = 'single') {
  const type = String(value || '').trim();
  return TASK_TYPES.includes(type) ? type : fallback;
}

// 某天是否落在目标的有效区间内（未设置边界视为不受限）。
function isOnDate(task, date) {
  const started = task.startDate == null || task.startDate <= date;
  const notEnded = task.dueDate == null || task.dueDate >= date;
  return started && notEnded;
}

// 把 UTC 时间戳按本地时区换算成 YYYY-MM-DD。
function toLocalDate(iso, offsetMinutes) {
  return new Date(Date.parse(iso) + offsetMinutes * 60000).toISOString().slice(0, 10);
}

function parseIso(value, field) {
  if (!value) return null;
  const date = new Date(String(value));
  if (Number.isNaN(date.getTime())) throw httpError(400, `${field} 时间格式无效`);
  return date.toISOString();
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
function validDateOrToday(value, nowIso) {
  return DATE_RE.test(String(value || '')) ? String(value) : nowIso.slice(0, 10);
}

/* -------------------------------------------------------------------------- */
/* 本地提醒使用的时间工具（与 server/reminders.js 保持同样的时区语义）          */
/* -------------------------------------------------------------------------- */

function safeTimezone(settings) {
  const timeZone = String(settings.reminderTimezone || '').trim();
  if (timeZone) {
    try {
      new Intl.DateTimeFormat('en-US', { timeZone }).format(new Date());
      return timeZone;
    } catch (_) {
      /* 无效时区回退到设备时区 */
    }
  }
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Shanghai';
}

function zonedParts(date, timeZone) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const pick = (type) => parts.find((part) => part.type === type)?.value || '';
  const hour = pick('hour') === '24' ? '00' : pick('hour');
  return {
    date: `${pick('year')}-${pick('month')}-${pick('day')}`,
    time: `${hour}:${pick('minute')}`,
  };
}

function timezoneOffsetMinutes(date, timeZone) {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      timeZoneName: 'longOffset',
    }).formatToParts(date);
    const name = parts.find((part) => part.type === 'timeZoneName')?.value || '';
    const match = /^GMT([+-])(\d{1,2})(?::(\d{2}))?$/.exec(name);
    if (!match) return 0;
    const minutes = Number(match[2]) * 60 + Number(match[3] || 0);
    return match[1] === '-' ? -minutes : minutes;
  } catch (_) {
    return 0;
  }
}

function zonedTimeToUtc(dateString, timeString, timeZone) {
  const [year, month, day] = dateString.split('-').map(Number);
  const [hour, minute] = timeString.split(':').map(Number);
  const naive = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
  let offset = timezoneOffsetMinutes(new Date(naive), timeZone);
  let utc = naive - offset * 60000;
  const settledOffset = timezoneOffsetMinutes(new Date(utc), timeZone);
  if (settledOffset !== offset) utc = naive - settledOffset * 60000;
  return new Date(utc);
}

function zonedDayRange(dateString, timeZone) {
  return {
    startIso: zonedTimeToUtc(dateString, '00:00', timeZone).toISOString(),
    endIso: zonedTimeToUtc(addDays(dateString, 1), '00:00', timeZone).toISOString(),
  };
}

function minutesOf(time) {
  const [hour, minute] = String(time || '').split(':').map(Number);
  if (!Number.isFinite(hour) || !Number.isFinite(minute)) return -1;
  return hour * 60 + minute;
}

function withinWindow(nowTime, targetTime) {
  const now = minutesOf(nowTime);
  const target = minutesOf(targetTime);
  if (now < 0 || target < 0) return false;
  const diff = now - target;
  return diff >= 0 && diff < 120;
}

/* ========================================================================== */

/**
 * 创建离线 API 实例。
 * @param {object} [options]
 * @param {{getItem,setItem,removeItem}} [options.storage] 存储后端（不传则用 localStorage 或内存 Map）
 * @param {() => Date} [options.now] 可注入的时间源，便于测试确定性
 */
export function createLocalApi({
  storage = (typeof localStorage !== 'undefined' ? localStorage : undefined),
  now = () => new Date(),
  // 桌面电脑首次启动时不写入示例内容，避免与手机上的默认项目产生同 ID 冲突；
  // Android 仍然保留首次安装的三条示例项目与欢迎随记。
  seed = true,
} = {}) {
  // 退化成内存 Map，保证 Node 测试可用（不依赖 window）。
  let backend = storage;
  if (!backend || typeof backend.getItem !== 'function' || typeof backend.setItem !== 'function') {
    const mem = new Map();
    backend = {
      getItem: (k) => (mem.has(k) ? mem.get(k) : null),
      setItem: (k, v) => { mem.set(k, String(v)); },
      removeItem: (k) => { mem.delete(k); },
    };
  }

  function nowDate() {
    const value = now();
    return value instanceof Date ? value : new Date(value);
  }
  function nowIso() {
    return nowDate().toISOString();
  }

  // 内部状态即「v2 快照」的数据部分，字段与 backup.snapshot() 完全一致。
  const state = {
    projects: [],
    goals: [],
    tasks: [],
    checkins: [],
    subtasks: [],
    timeEntries: [],
    memos: [],
    sessions: [],
    settings: { ...SETTINGS_DEFAULTS },
    // 应用内消息保存在独立 key 中，不进入备份文件，与服务端 export 行为一致。
    notifications: [],
  };
  // 跨设备同步的本地元数据，不进入月度备份文件。
  state.sync = {
    deviceId: '',
    namespace: 0,
    settingsUpdatedAt: '',
    pristine: false,
    deleted: emptyDeletedMap(),
  };
  // 番茄结束提醒只在应用运行期间有效。
  let timerReminder = null;
  // seeded 标记：key 已存在即视为已初始化，避免重新注入欢迎内容。
  let seeded = false;

  function idBase() {
    return (state.sync.namespace || 1) * ID_NAMESPACE_SIZE;
  }

  // 新记录使用「设备命名空间 + 本机序号」的 ID，避免手机和电脑各自自增时
  // 生成相同的数字 ID。升级前的旧记录保持原 ID，不做迁移。
  function nextId(collection, key) {
    const base = idBase();
    const limit = base + ID_NAMESPACE_SIZE;
    let max = 0;
    for (const item of collection) {
      if (typeof item.id === 'number' && item.id >= base && item.id < limit && item.id > max) {
        max = item.id;
      }
    }
    const deleted = state.sync.deleted?.[key];
    if (deleted) {
      for (const raw of Object.keys(deleted)) {
        const id = Number(raw);
        if (Number.isFinite(id) && id >= base && id < limit && id > max) max = id;
      }
    }
    return max ? max + 1 : base + 1;
  }

  function nextDeviceId() {
    try {
      if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
        return crypto.randomUUID();
      }
    } catch (_) {
      /* 回退到随机字符串 */
    }
    return `dev-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
  }

  function ensureSyncMeta() {
    if (!state.sync || typeof state.sync !== 'object') {
      state.sync = { deviceId: '', namespace: 0, settingsUpdatedAt: '', pristine: false, deleted: emptyDeletedMap() };
    }
    if (!state.sync.deviceId) state.sync.deviceId = nextDeviceId();
    if (!state.sync.namespace) {
      let hash = 0;
      for (const char of String(state.sync.deviceId)) {
        hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
      }
      state.sync.namespace = (hash % ID_NAMESPACE_LIMIT) + 1;
    }
    if (!state.sync.deleted || typeof state.sync.deleted !== 'object') {
      state.sync.deleted = emptyDeletedMap();
    }
    for (const key of SYNC_COLLECTIONS) {
      if (!state.sync.deleted[key] || typeof state.sync.deleted[key] !== 'object') {
        state.sync.deleted[key] = {};
      }
    }
    if (typeof state.sync.pristine !== 'boolean') state.sync.pristine = false;
    if (typeof state.sync.settingsUpdatedAt !== 'string') state.sync.settingsUpdatedAt = '';
  }

  function markDeleted(key, id, at = nowIso()) {
    if (!SYNC_COLLECTIONS.includes(key) || id == null) return;
    const map = state.sync.deleted[key] || (state.sync.deleted[key] = {});
    const raw = String(id);
    const previous = map[raw] || '';
    if (at > previous) map[raw] = at;
  }

  function clearDeleted(key, id) {
    if (state.sync.deleted?.[key]) delete state.sync.deleted[key][String(id)];
  }

  // 旧版本没有 seed 标记；按默认名称识别仍未被修改过的示例记录，
  // 让升级后的第一轮同步也能避免重复的「工作 / 生活 / 学习」。
  function markLegacySeeds() {
    const defaults = new Map([
      ['工作', '#ef5b4c'],
      ['生活', '#2f9e79'],
      ['学习', '#4c7bf4'],
    ]);
    for (const project of state.projects) {
      if (project.seed !== undefined) continue;
      if (
        defaults.get(project.name) === project.color &&
        !project.updatedAt
      ) {
        project.seed = true;
      }
    }
    for (const memo of state.memos) {
      if (memo.seed !== undefined) continue;
      if (
        String(memo.content || '').startsWith('# 欢迎使用专注盒子') &&
        memo.pinned === true &&
        Array.isArray(memo.attachments) &&
        memo.attachments.length === 0
      ) {
        memo.seed = true;
      }
    }
  }

  // 1.9.6 起「目标」与「任务」合并为同一套数据：tasks 集合承载一级/二级目标。
  // 旧版 goals（任意层级目标）与 subtasks（任务子项）会按确定性规则迁移成 tasks，
  // 保证多台设备各自迁移后得到相同的 ID，不会在同步时产生重复记录。
  function migratedTaskId(rawId, offset = 500000000) {
    const id = asInt(rawId, { min: 1, max: Number.MAX_SAFE_INTEGER, fallback: 0 });
    if (!id) return 0;
    const base = Math.floor(id / ID_NAMESPACE_SIZE) * ID_NAMESPACE_SIZE;
    const seq = id - base;
    let shifted = seq + offset;
    if (shifted >= ID_NAMESPACE_SIZE) shifted = seq;
    return base + shifted;
  }

  function convertedTaskFromGoal(goal, id, parentId, createdAt, updatedAt) {
    const status = goal.status === 'done' ? 'done' : 'open';
    return {
      id,
      projectId: asInt(goal.projectId, { min: 1, max: Number.MAX_SAFE_INTEGER, fallback: 0 }) || null,
      parentId: parentId && parentId !== id ? parentId : null,
      title: asText(goal.title, { max: 300 }).trim(),
      notes: asText(goal.notes, { max: 20000 }),
      priority: 0,
      status,
      taskType: 'single',
      startDate: createdAt.slice(0, 10),
      dueDate: null,
      estimateMinutes: 0,
      completedAt: status === 'done' ? isoOrNull(goal.completedAt) || updatedAt : null,
      createdAt,
      updatedAt,
    };
  }

  function convertLegacyCollections({ tasks = [], goals = [], subtasks = [], memos = [] } = {}) {
    const nextTasks = (Array.isArray(tasks) ? tasks : [])
      .filter((row) => row && typeof row === 'object')
      .map((row) => ({ ...row }));
    for (const task of nextTasks) {
      if (task.parentId === undefined) task.parentId = null;
    }
    const nextMemos = (Array.isArray(memos) ? memos : [])
      .filter((row) => row && typeof row === 'object')
      .map((row) => ({ ...row }));
    const legacyGoals = (Array.isArray(goals) ? goals : []).filter(
      (row) => row && typeof row === 'object' && !row.__converted
    );
    const legacySubtasks = (Array.isArray(subtasks) ? subtasks : []).filter(
      (row) => row && typeof row === 'object'
    );
    if (!legacyGoals.length && !legacySubtasks.length) {
      return { tasks: nextTasks, memos: nextMemos, goalIds: [], subtaskIds: [] };
    }
    const usedIds = new Set(
      nextTasks
        .map((row) => asInt(row.id, { min: 1, max: Number.MAX_SAFE_INTEGER, fallback: 0 }))
        .filter(Boolean)
    );
    const goalIds = [];
    const subtaskIds = [];
    const goalIdMap = new Map();
    const goalRows = new Map();
    for (const goal of legacyGoals) {
      const oldId = asInt(goal.id, { min: 1, max: Number.MAX_SAFE_INTEGER, fallback: 0 });
      if (!oldId || goalRows.has(oldId)) continue;
      goalRows.set(oldId, goal);
      goalIds.push(oldId);
      goalIdMap.set(oldId, migratedTaskId(oldId, 500000000));
    }
    for (const goal of goalRows.values()) {
      const oldId = asInt(goal.id, { min: 1, max: Number.MAX_SAFE_INTEGER, fallback: 0 });
      const id = goalIdMap.get(oldId);
      if (!id || usedIds.has(id)) continue;
      const parentOld = asInt(goal.parentId, { min: 1, max: Number.MAX_SAFE_INTEGER, fallback: 0 });
      let rootOld = null;
      if (parentOld && parentOld !== oldId && goalRows.has(parentOld)) {
        let cursor = goalRows.get(parentOld);
        const seen = new Set([oldId]);
        let guard = 0;
        while (cursor && guard < 100) {
          const cursorId = asInt(cursor.id, { min: 1, max: Number.MAX_SAFE_INTEGER, fallback: 0 });
          if (seen.has(cursorId)) {
            cursor = null;
            break;
          }
          seen.add(cursorId);
          const nextOld = asInt(cursor.parentId, { min: 1, max: Number.MAX_SAFE_INTEGER, fallback: 0 });
          if (!nextOld || nextOld === cursorId || !goalRows.has(nextOld)) {
            rootOld = cursorId;
            break;
          }
          cursor = goalRows.get(nextOld);
          guard += 1;
        }
      }
      const parentId = rootOld && rootOld !== oldId ? goalIdMap.get(rootOld) : null;
      const title = asText(goal.title, { max: 300 }).trim();
      if (!title) continue;
      const createdAt = isoOrNull(goal.createdAt) || nowIso();
      const updatedAt = isoOrNull(goal.updatedAt) || createdAt;
      nextTasks.push(convertedTaskFromGoal(goal, id, parentId, createdAt, updatedAt));
      usedIds.add(id);
    }
    for (const sub of legacySubtasks) {
      const oldId = asInt(sub.id, { min: 1, max: Number.MAX_SAFE_INTEGER, fallback: 0 });
      const parentId = asInt(sub.taskId, { min: 1, max: Number.MAX_SAFE_INTEGER, fallback: 0 });
      const title = asText(sub.title, { max: 300 }).trim();
      if (!oldId || !parentId || !title || parentId === oldId) continue;
      const id = migratedTaskId(oldId, 600000000);
      if (!id || usedIds.has(id)) continue;
      const parent = nextTasks.find((row) => row.id === parentId);
      const done = Boolean(sub.done);
      const createdAt = isoOrNull(sub.createdAt) || nowIso();
      const updatedAt = isoOrNull(sub.updatedAt) || createdAt;
      nextTasks.push({
        id,
        projectId: parent ? parent.projectId ?? null : null,
        parentId,
        title,
        notes: '',
        priority: 0,
        status: done ? 'done' : 'open',
        taskType: 'single',
        startDate: createdAt.slice(0, 10),
        dueDate: null,
        estimateMinutes: 0,
        completedAt: done ? updatedAt : null,
        createdAt,
        updatedAt,
      });
      usedIds.add(id);
      subtaskIds.push(oldId);
    }
    for (const memo of nextMemos) {
      const rawGoalId = asInt(memo.goalId, { min: 1, max: Number.MAX_SAFE_INTEGER, fallback: 0 });
      if (rawGoalId && goalIdMap.has(rawGoalId)) memo.goalId = goalIdMap.get(rawGoalId);
    }
    return { tasks: nextTasks, memos: nextMemos, goalIds, subtaskIds };
  }

  function migrateLegacyState() {
    const hasLegacy = state.goals.length > 0 || state.subtasks.length > 0;
    const needsParent = state.tasks.some((task) => task.parentId === undefined);
    if (!hasLegacy && !needsParent) return false;
    const converted = convertLegacyCollections({
      tasks: state.tasks,
      goals: state.goals,
      subtasks: state.subtasks,
      memos: state.memos,
    });
    state.tasks = converted.tasks;
    state.memos = converted.memos;
    state.goals = [];
    state.subtasks = [];
    const at = nowIso();
    for (const id of converted.goalIds) markDeleted('goals', id, at);
    for (const id of converted.subtaskIds) markDeleted('subtasks', id, at);
    return true;
  }

  function syncRecordTime(key, record) {
    if (!record) return '';
    let time = '';
    if (key === 'checkins') {
      time = record.createdAt || (record.date ? `${record.date}T00:00:00.000Z` : '');
    } else if (key === 'timeEntries') {
      time = record.createdAt || '';
    } else if (key === 'sessions') {
      time = record.updatedAt || record.endedAt || record.startedAt || '';
    } else {
      time = record.updatedAt || record.createdAt || '';
    }
    // 从月度备份主动恢复的记录会带上恢复时间，用于压过同步删除墓碑；
    // 之后的正常编辑仍以 updatedAt 为准。
    const resurrected = record.resurrectedAt || '';
    return resurrected > time ? resurrected : time;
  }

  function pruneDeleted() {
    const cutoff = new Date(nowDate().getTime() - DELETED_RETENTION_DAYS * 86400000).toISOString();
    for (const key of SYNC_COLLECTIONS) {
      const map = state.sync.deleted?.[key];
      if (!map) continue;
      for (const [id, at] of Object.entries(map)) {
        if (!at || at < cutoff) delete map[id];
      }
    }
  }

  function syncCounts() {
    return {
      projects: state.projects.length,
      goals: state.goals.length,
      tasks: state.tasks.length,
      memos: state.memos.length,
      sessions: state.sessions.length,
    };
  }

  function nextFrom(used) {
    let max = 0;
    for (const id of used) if (id > max) max = id;
    return max + 1;
  }

  // 兼容旧版 JSON 备份：支持显式 id 或自动分配主键，并保证主键不冲突。
  function allocAuto(used, rawId) {
    let id = asInt(rawId, { min: 1, max: Number.MAX_SAFE_INTEGER, fallback: 0 }) || null;
    if (id === null || used.has(id)) id = nextFrom(used);
    used.add(id);
    return id;
  }

  function buildSnapshot() {
    const byId = (a, b) => a.id - b.id;
    return {
      app: 'focusbox',
      version: 2,
      exportedAt: nowIso(),
      projects: state.projects.slice().sort(byId).map((p) => ({ ...p })),
      goals: state.goals.slice().sort(byId).map((g) => ({ ...g })),
      tasks: state.tasks.slice().sort(byId).map((t) => ({ ...t })),
      checkins: state.checkins.slice().sort(byId).map((c) => ({ ...c })),
      subtasks: state.subtasks.slice().sort(byId).map((s) => ({ ...s })),
      timeEntries: state.timeEntries.slice().sort(byId).map((e) => ({ ...e })),
      memos: state.memos.slice().sort(byId).map((m) => ({ ...m, tags: Array.isArray(m.tags) ? [...m.tags] : [] })),
      sessions: state.sessions.slice().sort(byId).map((s) => ({ ...s })),
      settings: { ...state.settings },
    };
  }

  function persist(keepPristine = false) {
    if (!keepPristine) state.sync.pristine = false;
    try {
      backend.setItem(
        STORAGE_KEY,
        JSON.stringify({
          ...buildSnapshot(),
          sync: {
            deviceId: state.sync.deviceId,
            namespace: state.sync.namespace,
            settingsUpdatedAt: state.sync.settingsUpdatedAt,
            pristine: state.sync.pristine,
            deleted: state.sync.deleted,
          },
        })
      );
    } catch (_) {
      /* 存储不可用时静默降级，内存状态仍可用 */
    }
  }

  /* ------------------------------------------------------------------------ */
  /* 应用内消息与本地提醒                                                      */
  /* ------------------------------------------------------------------------ */

  function mapNotification(row) {
    if (!row) return null;
    return {
      id: row.id,
      kind: row.kind,
      title: row.title,
      body: row.body,
      link: row.link || null,
      read: Boolean(row.read),
      createdAt: row.createdAt,
    };
  }

  function persistNotifications() {
    try {
      backend.setItem(NOTIFICATIONS_KEY, JSON.stringify(state.notifications));
    } catch (_) {
      /* 存储不可用时只保留在内存中 */
    }
  }

  function loadNotifications() {
    let raw = null;
    try {
      raw = backend.getItem(NOTIFICATIONS_KEY);
    } catch (_) {
      raw = null;
    }
    if (!raw) return;
    try {
      const data = JSON.parse(raw);
      state.notifications = Array.isArray(data) ? data.filter((item) => item && item.title) : [];
    } catch (_) {
      state.notifications = [];
    }
    pruneNotifications();
  }

  /**
   * 自动清除当天之前的提醒消息，只保留今天的记录。
   * 以提醒设置里的时区为准，避免跨时区时清错日期。
   */
  function pruneNotifications() {
    if (!state.notifications.length) return 0;
    const timeZone = safeTimezone(state.settings);
    const today = zonedParts(nowDate(), timeZone).date;
    const cutoff = Date.parse(zonedDayRange(today, timeZone).startIso);
    const before = state.notifications.length;
    state.notifications = state.notifications.filter((item) => {
      const created = Date.parse(String(item.createdAt || ''));
      return !Number.isFinite(created) || !Number.isFinite(cutoff) || created >= cutoff;
    });
    const removed = before - state.notifications.length;
    if (removed > 0) persistNotifications();
    return removed;
  }

  function addNotification({ kind = 'system', title, body = '', link = null, dedupeKey = null }) {
    if (!title) return { created: false, notification: null };
    if (dedupeKey && state.notifications.some((item) => item.dedupeKey === dedupeKey)) {
      return { created: false, notification: null };
    }
    const notification = {
      id: nextId(state.notifications),
      kind,
      title,
      body: body || '',
      link: link || null,
      dedupeKey: dedupeKey || null,
      read: false,
      createdAt: nowIso(),
    };
    state.notifications.push(notification);
    if (state.notifications.length > 500) {
      state.notifications = state.notifications.slice(-500);
    }
    persistNotifications();
    return { created: true, notification: mapNotification(notification) };
  }

  function unreadCount() {
    return state.notifications.filter((item) => !item.read).length;
  }

  function markAllRead() {
    for (const item of state.notifications) item.read = true;
    persistNotifications();
    return unreadCount();
  }

  function readNotification(id) {
    const numeric = parseId(id);
    const item = state.notifications.find((row) => row.id === numeric);
    if (!item) throw httpError(404, '提醒不存在');
    item.read = true;
    persistNotifications();
    return { ok: true, unread: unreadCount() };
  }

  function deleteNotification(id) {
    const numeric = parseId(id);
    const before = state.notifications.length;
    state.notifications = state.notifications.filter((row) => row.id !== numeric);
    if (state.notifications.length === before) throw httpError(404, '提醒不存在');
    persistNotifications();
    return { ok: true, unread: unreadCount() };
  }

  function clearNotifications() {
    state.notifications = [];
    persistNotifications();
    return { ok: true, unread: 0 };
  }

  function daysBetween(from, to) {
    if (!DATE_RE.test(String(from || '')) || !DATE_RE.test(String(to || ''))) return 0;
    const diff = Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`);
    return Number.isFinite(diff) ? Math.round(diff / 86400000) : 0;
  }

  function taskLines(rows, date, limit = 5) {
    const lines = rows.slice(0, limit).map((task) => {
      if (task.dueDate && task.dueDate < date) {
        const days = Math.max(1, daysBetween(task.dueDate, date));
        return `· ${task.title}（逾期 ${days} 天）`;
      }
      return `· ${task.title}（今天到期）`;
    });
    if (rows.length > limit) lines.push(`…另有 ${rows.length - limit} 个目标`);
    return lines.join('\n');
  }

  function taskDueSummary(date) {
    const rows = state.tasks
      .filter(
        (task) =>
          task.parentId == null &&
          task.taskType === 'single' &&
          task.status === 'open' &&
          task.dueDate &&
          task.dueDate <= date
      )
      .sort((a, b) => String(a.dueDate).localeCompare(String(b.dueDate)) || b.priority - a.priority)
      .slice(0, 20);
    if (!rows.length) return null;

    const overdue = rows.filter((task) => task.dueDate < date).length;
    const dueToday = rows.length - overdue;
    let title;
    if (overdue && dueToday) title = `${overdue} 个目标逾期，${dueToday} 个今天到期`;
    else if (overdue) title = `${overdue} 个目标已逾期`;
    else title = `今天有 ${dueToday} 个目标到期`;
    return { title, body: taskLines(rows, date) };
  }

  function generateTaskDueReminder(date) {
    const dedupeKey = `task-due:${date}`;
    if (state.notifications.some((item) => item.dedupeKey === dedupeKey)) return;
    const summary = taskDueSummary(date);
    if (!summary) return;
    addNotification({
      kind: 'task',
      title: summary.title,
      body: summary.body,
      link: '#/goals',
      dedupeKey,
    });
  }

  function dailyCheckinSummary(date) {
    const rows = state.tasks.filter(
      (task) =>
        task.parentId == null &&
        task.taskType === 'daily' &&
        isOnDate(task, date) &&
        !state.checkins.some((checkin) => checkin.taskId === task.id && checkin.date === date)
    );
    if (!rows.length) return null;

    const total = state.tasks.filter(
      (task) => task.parentId == null && task.taskType === 'daily' && isOnDate(task, date)
    ).length;
    const done = Math.max(0, total - rows.length);
    const lines = rows.slice(0, 5).map((task) => `· ${task.title}`);
    if (rows.length > 5) lines.push(`…另有 ${rows.length - 5} 个目标`);
    return {
      title: `还有 ${rows.length} 个每日目标待打卡`,
      body: `今日 ${total} 个每日目标，已完成 ${done} 个。\n${lines.join('\n')}\n完成后去「今日」页打个卡吧。`,
    };
  }

  function generateDailyCheckinReminder(date) {
    const dedupeKey = `daily-checkin:${date}`;
    if (state.notifications.some((item) => item.dedupeKey === dedupeKey)) return;
    const summary = dailyCheckinSummary(date);
    if (!summary) return;
    addNotification({
      kind: 'checkin',
      title: summary.title,
      body: summary.body,
      link: '#/today',
      dedupeKey,
    });
  }

  function dayActivity(date, timeZone) {
    const { startIso, endIso } = zonedDayRange(date, timeZone);
    const openRows = state.tasks.filter(
      (task) =>
        task.parentId == null &&
        ((task.taskType === 'single' && task.status === 'open' && isOnDate(task, date)) ||
          (task.taskType === 'daily' &&
            isOnDate(task, date) &&
            !state.checkins.some((checkin) => checkin.taskId === task.id && checkin.date === date)))
    );
    const doneRows = state.tasks.filter(
      (task) =>
        task.parentId == null &&
        task.taskType === 'single' &&
        task.status === 'done' &&
        task.completedAt &&
        task.completedAt >= startIso &&
        task.completedAt < endIso
    );
    const checkinRows = state.checkins
      .filter((checkin) => checkin.date === date)
      .map((checkin) => state.tasks.find((task) => task.id === checkin.taskId))
      .filter(Boolean);
    const sessions = state.sessions.filter(
      (session) =>
        session.completed === true &&
        session.mode === 'focus' &&
        session.endedAt >= startIso &&
        session.endedAt < endIso
    );
    const focusSeconds = sessions.reduce(
      (sum, session) => sum + (Number(session.durationSeconds) || 0),
      0
    );
    return {
      openRows,
      doneRows,
      checkinRows,
      sessions,
      focusMinutes: Math.round(focusSeconds / 60),
    };
  }

  function dailyDigestSummary(date, timeZone) {
    const activity = dayActivity(date, timeZone);
    const completed = activity.doneRows.length + activity.checkinRows.length;
    const openTasks = activity.openRows.length;
    if (!openTasks && !completed && !activity.focusMinutes) return null;

    const titleParts = [];
    if (completed) titleParts.push(`完成 ${completed} 项`);
    if (openTasks) titleParts.push(`待办 ${openTasks} 个`);
    const lines = [];
    if (completed) {
      const doneTitles = [...activity.doneRows, ...activity.checkinRows].map((task) => task.title);
      const shown = doneTitles.slice(0, 4).join('、');
      lines.push(`· 已完成：${shown}${doneTitles.length > 4 ? ` 等 ${doneTitles.length} 项` : ''}`);
    }
    if (openTasks) {
      const openTitles = activity.openRows.slice(0, 4).map((task) => task.title).join('、');
      lines.push(`· 待办：${openTitles}${openTasks > 4 ? ` 等 ${openTasks} 个` : ''}`);
    }
    if (activity.focusMinutes) {
      const segments = activity.sessions.length;
      lines.push(`· 专注：${activity.focusMinutes} 分钟${segments > 1 ? `（${segments} 段）` : ''}`);
    }
    return {
      title: `今日汇总：${titleParts.join(' · ') || '暂无进展'}`,
      body: lines.join('\n'),
    };
  }

  function generateDailyDigestReminder(date, timeZone) {
    const dedupeKey = `daily-digest:${date}`;
    if (state.notifications.some((item) => item.dedupeKey === dedupeKey)) return;
    const summary = dailyDigestSummary(date, timeZone);
    if (!summary) return;
    addNotification({
      kind: 'digest',
      title: summary.title,
      body: summary.body,
      link: '#/today',
      dedupeKey,
    });
  }

  function hasMemoOn(date, timeZone) {
    const { startIso, endIso } = zonedDayRange(date, timeZone);
    return state.memos.some((memo) => memo.createdAt >= startIso && memo.createdAt < endIso);
  }

  function memoReminderSummary(date, timeZone) {
    const activity = dayActivity(date, timeZone);
    const parts = [];
    if (activity.doneRows.length) parts.push(`完成 ${activity.doneRows.length} 个目标`);
    if (activity.checkinRows.length) parts.push(`${activity.checkinRows.length} 次打卡`);
    if (activity.focusMinutes) parts.push(`专注 ${activity.focusMinutes} 分钟`);
    const detail = parts.length ? `今天${parts.join('、')}，但还没有写随记。\n` : '';
    return {
      title: '今天还没有写随记',
      body: `${detail}睡前花一分钟，记下今天的一点想法、一件事或一个心情吧。`,
    };
  }

  function generateMemoReminder(date, timeZone) {
    const dedupeKey = `memo-reminder:${date}`;
    if (state.notifications.some((item) => item.dedupeKey === dedupeKey)) return;
    if (hasMemoOn(date, timeZone)) return;
    const summary = memoReminderSummary(date, timeZone);
    addNotification({
      kind: 'memo',
      title: summary.title,
      body: summary.body,
      link: '#/memos',
      dedupeKey,
    });
  }

  /**
   * 计算未来几天的系统通知计划（绝对时间戳），交给 Android 原生层用
   * AlarmManager 定时触发，应用退到后台或关闭后也能收到提醒。
   */
  function buildReminderPlan(days) {
    const settings = state.settings;
    if (!settings.remindersEnabled) return { enabled: false, plan: [] };
    const timeZone = safeTimezone(settings);
    const horizon = clampInt(days, 1, 14, 8);
    const current = zonedParts(nowDate(), timeZone);
    const nowMs = nowDate().getTime();
    const plan = [];

    const push = (id, date, time, summary, link) => {
      if (!summary || !time) return;
      const at = zonedTimeToUtc(date, time, timeZone).getTime();
      if (!Number.isFinite(at) || at <= nowMs) return;
      plan.push({ id, at, title: summary.title, body: summary.body, link });
    };

    for (let offset = 0; offset < horizon; offset += 1) {
      const date = addDays(current.date, offset);
      if (settings.taskRemindersEnabled) {
        push(`task-due:${date}`, date, settings.taskReminderTime, taskDueSummary(date), '#/goals');
      }
      if (settings.dailyCheckinEnabled) {
        push(
          `daily-checkin:${date}`,
          date,
          settings.dailyCheckinTime,
          dailyCheckinSummary(date),
          '#/today'
        );
      }
      if (settings.dailyDigestEnabled) {
        push(
          `daily-digest:${date}`,
          date,
          settings.dailyDigestTime,
          dailyDigestSummary(date, timeZone),
          '#/today'
        );
      }
      if (settings.memoReminderEnabled && !hasMemoOn(date, timeZone)) {
        push(
          `memo-reminder:${date}`,
          date,
          settings.memoReminderTime,
          memoReminderSummary(date, timeZone),
          '#/memos'
        );
      }
    }

    plan.sort((a, b) => a.at - b.at);
    return { enabled: true, plan };
  }

  function checkTimerReminder() {
    if (!timerReminder) return;
    if (new Date(timerReminder.endAt).getTime() > Date.now()) return;
    firePomodoroReminder({});
  }

  function generateScheduledReminders() {
    const settings = state.settings;
    if (!settings.remindersEnabled) return;
    checkTimerReminder();
    const timeZone = safeTimezone(settings);
    const current = zonedParts(nowDate(), timeZone);
    if (settings.taskRemindersEnabled && withinWindow(current.time, settings.taskReminderTime)) {
      generateTaskDueReminder(current.date);
    }
    if (settings.dailyCheckinEnabled && withinWindow(current.time, settings.dailyCheckinTime)) {
      generateDailyCheckinReminder(current.date);
    }
    if (settings.dailyDigestEnabled && withinWindow(current.time, settings.dailyDigestTime)) {
      generateDailyDigestReminder(current.date, timeZone);
    }
    if (settings.memoReminderEnabled && withinWindow(current.time, settings.memoReminderTime)) {
      generateMemoReminder(current.date, timeZone);
    }
  }

  function listNotifications(q) {
    pruneNotifications();
    generateScheduledReminders();
    const limit = clampInt(q.limit, 1, 100, 30);
    const unreadOnly = q.unread === '1' || q.unread === 'true';
    const rows = state.notifications
      .filter((item) => !unreadOnly || !item.read)
      .slice()
      .sort((a, b) => b.id - a.id)
      .slice(0, limit);
    return { notifications: rows.map(mapNotification), unread: unreadCount() };
  }

  function sendTestNotification() {
    const result = addNotification({
      kind: 'system',
      title: '测试提醒',
      body: '如果你看到这条消息，说明专注盒子的提醒功能已经配置成功。',
      link: '#/settings',
    });
    return {
      ok: true,
      notification: result.notification,
    };
  }

  function syncPomodoroReminder(payload = {}) {
    const settings = state.settings;
    if (!settings.remindersEnabled || !settings.pomodoroRemindersEnabled) {
      timerReminder = null;
      return { synced: false };
    }
    const endAt = new Date(String(payload.endAt || ''));
    if (Number.isNaN(endAt.getTime())) return { synced: false };
    const mode = MODES.includes(payload.mode) ? payload.mode : 'focus';
    const startedAt = payload.startedAt ? new Date(String(payload.startedAt)) : null;
    timerReminder = {
      endAt: endAt.toISOString(),
      startedAt: startedAt && !Number.isNaN(startedAt.getTime()) ? startedAt.toISOString() : null,
      mode,
      durationSeconds: clampInt(payload.durationSeconds, 0, 86400, 0),
      taskId: asInt(payload.taskId, { min: 1, max: Number.MAX_SAFE_INTEGER, fallback: 0 }) || null,
      taskTitle: String(payload.taskTitle || '').slice(0, 300) || null,
    };
    return { synced: true, endAt: timerReminder.endAt };
  }

  function clearPomodoroReminder() {
    timerReminder = null;
    return { synced: false };
  }

  function firePomodoroReminder(payload = {}) {
    const row = timerReminder;
    if (!row) return { created: false, notification: null };
    const expected = String(payload.endAt || '').trim();
    if (expected && new Date(expected).getTime() !== new Date(row.endAt).getTime()) {
      return { created: false, notification: null };
    }
    if (new Date(row.endAt).getTime() > Date.now() + 5000) {
      return { created: false, notification: null };
    }
    timerReminder = null;
    const settings = state.settings;
    if (!settings.remindersEnabled || !settings.pomodoroRemindersEnabled) {
      return { created: false, notification: null };
    }
    const isFocus = row.mode === 'focus';
    const minutes = Math.max(1, Math.round((Number(row.durationSeconds) || 0) / 60));
    const title = isFocus ? '专注完成' : '休息结束';
    const body = isFocus
      ? `已完成 ${minutes} 分钟专注${row.taskTitle ? `：${row.taskTitle}` : ''}，起来活动一下吧。`
      : '休息好啦，准备开始下一轮专注。';
    return addNotification({
      kind: 'pomodoro',
      title,
      body,
      link: '#/pomodoro',
      dedupeKey: `pomodoro:${row.endAt}`,
    });
  }

  function buildSeed() {
    const createdAt = nowIso();
    state.projects = [];
    for (const [name, color] of [
      ['工作', '#ef5b4c'],
      ['生活', '#2f9e79'],
      ['学习', '#4c7bf4'],
    ]) {
      state.projects.push({
        id: nextId(state.projects, 'projects'),
        name,
        color,
        seed: true,
        createdAt,
        updatedAt: createdAt,
      });
    }
    state.memos = [
      {
        id: nextId(state.memos, 'memos'),
        content: WELCOME_MEMO,
        tags: ['使用指南', '专注'],
        pinned: true,
        archived: false,
        seed: true,
        attachments: [],
        createdAt: minuteIso(createdAt),
        updatedAt: minuteIso(createdAt),
      },
    ];
    state.tasks = [];
    state.goals = [];
    state.checkins = [];
    state.subtasks = [];
    state.timeEntries = [];
    state.sessions = [];
    state.settings = { ...SETTINGS_DEFAULTS };
    state.sync.deleted = emptyDeletedMap();
    state.sync.settingsUpdatedAt = nowIso();
    state.sync.pristine = true;
    seeded = true;
    persist(true);
  }

  function load() {
    let raw = null;
    try {
      raw = backend.getItem(STORAGE_KEY);
    } catch (_) {
      raw = null;
    }
    if (raw) {
      try {
        const data = JSON.parse(raw);
        if (data && typeof data === 'object') {
          const hadSyncMeta = Boolean(data.sync && typeof data.sync === 'object');
          state.projects = Array.isArray(data.projects) ? data.projects : [];
          state.goals = Array.isArray(data.goals) ? data.goals : [];
          state.tasks = Array.isArray(data.tasks) ? data.tasks : [];
          state.checkins = Array.isArray(data.checkins) ? data.checkins : [];
          state.subtasks = Array.isArray(data.subtasks) ? data.subtasks : [];
          state.timeEntries = Array.isArray(data.timeEntries) ? data.timeEntries : [];
          state.memos = Array.isArray(data.memos)
            ? data.memos.map((memo) => ({ ...normalizeMemoTimes(memo), ...memoCheckinFields(memo) }))
            : [];
          state.sessions = Array.isArray(data.sessions) ? data.sessions : [];
          state.settings = normalizeSettings(
            data.settings && typeof data.settings === 'object' ? data.settings : {},
            SETTINGS_DEFAULTS
          );
          if (data.sync && typeof data.sync === 'object') {
            state.sync = {
              deviceId: typeof data.sync.deviceId === 'string' ? data.sync.deviceId : '',
              namespace: asInt(data.sync.namespace, {
                min: 0,
                max: ID_NAMESPACE_LIMIT,
                fallback: 0,
              }),
              settingsUpdatedAt:
                typeof data.sync.settingsUpdatedAt === 'string' ? data.sync.settingsUpdatedAt : '',
              pristine: Boolean(data.sync.pristine),
              deleted:
                data.sync.deleted && typeof data.sync.deleted === 'object'
                  ? data.sync.deleted
                  : emptyDeletedMap(),
            };
          }
          ensureSyncMeta();
          const migrated = migrateLegacyState();
          markLegacySeeds();
          // 旧版数据没有同步元信息，首次升级时写入设备 ID 与种子标记，
          // 避免每次启动重新生成命名空间；旧目标迁移后也需要写回新结构。
          if (!hadSyncMeta || migrated) persist(state.sync.pristine);
          seeded = true;
          loadNotifications();
          return;
        }
      } catch (_) {
        /* 解析失败按首次启动处理 */
      }
    }
    ensureSyncMeta();
    if (seed) {
      buildSeed();
    } else {
      state.projects = [];
      state.goals = [];
      state.tasks = [];
      state.checkins = [];
      state.subtasks = [];
      state.timeEntries = [];
      state.memos = [];
      state.sessions = [];
      state.settings = { ...SETTINGS_DEFAULTS };
      state.sync.deleted = emptyDeletedMap();
      state.sync.settingsUpdatedAt = nowIso();
      state.sync.pristine = true;
      seeded = true;
      persist(true);
    }
    markLegacySeeds();
    loadNotifications();
  }

  /* ------------------------------------------------------------------------ */
  /* mapper                                                                    */
  /* ------------------------------------------------------------------------ */

  function mapSubtask(row) {
    return { id: row.id, taskId: row.taskId, title: row.title, done: Boolean(row.done), createdAt: row.createdAt };
  }

  function mapTimeEntry(row) {
    return { id: row.id, taskId: row.taskId, minutes: row.minutes, note: row.note, createdAt: row.createdAt };
  }

  // 随记可以关联某一天的每日打卡。只保存 taskId + date，打卡记录本身
  // 仍以 taskId+date 唯一，双向查询时不需要额外的关联表。
  function memoCheckinFields(row) {
    const taskId = asInt(row?.checkinTaskId, { min: 1, max: Number.MAX_SAFE_INTEGER, fallback: 0 }) || null;
    const date = DATE_RE.test(String(row?.checkinDate || '')) ? String(row.checkinDate) : null;
    return taskId && date
      ? { checkinTaskId: taskId, checkinDate: date }
      : { checkinTaskId: null, checkinDate: null };
  }

  function validateMemoCheckin(row) {
    const fields = memoCheckinFields(row);
    if (!fields.checkinTaskId || !fields.checkinDate) {
      throw httpError(400, '关联打卡信息不完整');
    }
    const task = state.tasks.find((t) => t.id === fields.checkinTaskId);
    if (!task || task.taskType !== 'daily') throw httpError(400, '关联的每日打卡目标不存在');
    if (!isDateInTaskRange(task, fields.checkinDate)) throw httpError(400, '关联日期不在打卡时间段内');
    return fields;
  }

  function memoGoalId(row) {
    return asInt(row?.goalId, { min: 1, max: Number.MAX_SAFE_INTEGER, fallback: 0 }) || null;
  }

  function mapMemo(row) {
    const link = memoCheckinFields(row);
    const task = link.checkinTaskId ? state.tasks.find((t) => t.id === link.checkinTaskId) : null;
    const goalId = memoGoalId(row);
    const goal = goalId ? state.tasks.find((g) => g.id === goalId) : null;
    return {
      id: row.id,
      content: row.content,
      tags: Array.isArray(row.tags) ? row.tags.slice() : [],
      pinned: Boolean(row.pinned),
      archived: Boolean(row.archived),
      attachments: sanitizeAttachments(row.attachments),
      checkinTaskId: link.checkinTaskId,
      checkinDate: link.checkinDate,
      checkinTaskTitle: task ? task.title : null,
      goalId: goal ? goal.id : null,
      goalTitle: goal ? goal.title : null,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  function validateMemoGoalId(value) {
    const goalId = parseId(value);
    if (!state.tasks.some((g) => g.id === goalId)) throw httpError(400, '关联的目标不存在');
    return goalId;
  }

  function memoGoalPath(goal) {
    const titles = [];
    const seen = new Set();
    let current = goal;
    while (current && !seen.has(current.id)) {
      seen.add(current.id);
      titles.unshift(current.title);
      current = current.parentId != null ? state.tasks.find((g) => g.id === current.parentId) : null;
    }
    return titles.join(' / ');
  }

  // 兼容 1.9.5 的目标接口：统一模型下所有目标就是 tasks 记录，
  // 一级目标 parentId 为 null，二级目标 parentId 指向一级目标。
  function mapGoal(goal) {
    const project = goal.projectId != null ? state.projects.find((p) => p.id === goal.projectId) : null;
    const parent = goal.parentId != null ? state.tasks.find((g) => g.id === goal.parentId) : null;
    const children = state.tasks.filter((g) => g.parentId === goal.id);
    const descendantIds = new Set(children.map((g) => g.id));
    const subtreeIds = new Set([goal.id, ...descendantIds]);
    const doneChildren = children.filter((g) => g.status === 'done').length;
    const memos = state.memos.filter((m) => memoGoalId(m) === goal.id).length;
    const subtreeMemos = state.memos.filter(
      (m) => memoGoalId(m) != null && subtreeIds.has(memoGoalId(m))
    ).length;
    const depth = parent ? 1 : 0;
    const progress = children.length
      ? Math.round((doneChildren / children.length) * 100)
      : goal.status === 'done'
        ? 100
        : 0;
    return {
      id: goal.id,
      projectId: goal.projectId,
      projectName: project ? project.name : null,
      projectColor: project ? project.color : null,
      parentId: goal.parentId,
      parentTitle: parent ? parent.title : null,
      pathTitle: memoGoalPath(goal),
      depth,
      title: goal.title,
      notes: goal.notes || '',
      status: goal.status === 'done' ? 'done' : 'open',
      childCount: children.length,
      descendantCount: children.length,
      doneCount: doneChildren,
      progress,
      memoCount: memos,
      subtreeMemoCount: subtreeMemos,
      completedAt: goal.completedAt || null,
      createdAt: goal.createdAt,
      updatedAt: goal.updatedAt,
    };
  }

  function goalComparator(a, b) {
    if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? -1 : 1;
    return a.id - b.id;
  }

  function goalDescendantIds(taskId) {
    const result = new Set([taskId]);
    const queue = [taskId];
    while (queue.length) {
      const current = queue.pop();
      for (const row of state.tasks) {
        if (row.parentId === current && !result.has(row.id)) {
          result.add(row.id);
          queue.push(row.id);
        }
      }
    }
    return result;
  }

  function mapProject(project, date, computed = true) {
    let openTasks = 0;
    let totalTasks = 0;
    if (computed) {
      openTasks = state.tasks.filter(
        (t) => t.parentId == null && t.projectId === project.id && (
          (t.taskType === 'single' && t.status === 'open') ||
          (t.taskType === 'daily' && isOnDate(t, date))
        )
      ).length;
      totalTasks = state.tasks.filter((t) => t.parentId == null && t.projectId === project.id).length;
    }
    return {
      id: project.id,
      name: project.name,
      color: project.color,
      createdAt: project.createdAt,
      openTasks,
      totalTasks,
    };
  }

  function mapTask(task, extra = {}) {
    const project = task.projectId != null ? state.projects.find((p) => p.id === task.projectId) : null;
    const parent = task.parentId != null ? state.tasks.find((t) => t.id === task.parentId) : null;
    const children = state.tasks.filter((t) => t.parentId === task.id);
    const focusSeconds = state.sessions
      .filter((s) => s.taskId === task.id && s.mode === 'focus' && s.completed === true)
      .reduce((sum, s) => sum + s.durationSeconds, 0);
    const manualMinutes = state.timeEntries
      .filter((e) => e.taskId === task.id)
      .reduce((sum, e) => sum + e.minutes, 0);
    const subtasksFor = state.subtasks.filter((s) => s.taskId === task.id);
    const checkinsFor = state.checkins.filter((c) => c.taskId === task.id);
    const memoIds = new Set();
    for (const memo of state.memos) {
      if (memoGoalId(memo) === task.id) memoIds.add(memo.id);
      else if (memoCheckinFields(memo).checkinTaskId === task.id) memoIds.add(memo.id);
    }
    const childDone = children.filter((t) => t.status === 'done').length;
    return {
      id: task.id,
      projectId: task.projectId,
      projectName: project ? project.name : null,
      projectColor: project ? project.color : null,
      parentId: task.parentId ?? null,
      parentTitle: parent ? parent.title : null,
      depth: parent ? 1 : 0,
      title: task.title,
      notes: task.notes,
      priority: task.priority,
      status: task.status,
      taskType: task.taskType === 'daily' ? 'daily' : 'single',
      startDate: task.startDate || null,
      dueDate: task.dueDate,
      estimateMinutes: task.estimateMinutes,
      completedAt: task.completedAt,
      createdAt: task.createdAt,
      updatedAt: task.updatedAt,
      focusSeconds: focusSeconds || 0,
      manualMinutes: manualMinutes || 0,
      childCount: children.length,
      childDone,
      memoCount: memoIds.size,
      subtaskCount: Math.max(children.length, subtasksFor.length),
      subtaskDone: Math.max(childDone, subtasksFor.filter((s) => s.done).length),
      checkinCount: extra.checkinCount ?? checkinsFor.length ?? 0,
      checkedToday: Boolean(extra.checkedToday),
    };
  }

  function attachCheckinState(tasks, date) {
    return tasks.map((task) => {
      if (task.taskType !== 'daily') return task;
      const cs = state.checkins.filter((c) => c.taskId === task.id);
      return { ...task, checkinCount: cs.length, checkedToday: cs.some((c) => c.date === date) };
    });
  }

  function mapSessionWithTask(session) {
    const task = session.taskId != null ? state.tasks.find((t) => t.id === session.taskId) : null;
    const project = task && task.projectId != null ? state.projects.find((p) => p.id === task.projectId) : null;
    return {
      id: session.id,
      taskId: session.taskId,
      taskTitle: task ? task.title : null,
      projectName: project ? project.name : null,
      projectColor: project ? project.color : null,
      mode: session.mode,
      durationSeconds: session.durationSeconds,
      startedAt: session.startedAt,
      endedAt: session.endedAt,
      completed: Boolean(session.completed),
    };
  }

  function touchTask(id) {
    const task = state.tasks.find((t) => t.id === id);
    if (task) task.updatedAt = nowIso();
  }

  /* ------------------------------------------------------------------------ */
  /* 比较器                                                                    */
  /* ------------------------------------------------------------------------ */

  function projectComparator(a, b) {
    if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? -1 : 1;
    return a.id - b.id;
  }

  function taskComparator(a, b) {
    const dailyA = a.taskType === 'daily' ? 0 : 1;
    const dailyB = b.taskType === 'daily' ? 0 : 1;
    if (dailyA !== dailyB) return dailyA - dailyB;
    const statusA = a.status === 'open' ? 0 : 1;
    const statusB = b.status === 'open' ? 0 : 1;
    if (statusA !== statusB) return statusA - statusB;
    if (a.priority !== b.priority) return b.priority - a.priority;
    const dueNullA = a.dueDate == null ? 1 : 0;
    const dueNullB = b.dueDate == null ? 1 : 0;
    if (dueNullA !== dueNullB) return dueNullA - dueNullB;
    if (a.dueDate && b.dueDate) {
      if (a.dueDate < b.dueDate) return -1;
      if (a.dueDate > b.dueDate) return 1;
    }
    if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? 1 : -1;
    return a.id - b.id;
  }

  function memoComparator(a, b) {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? 1 : -1;
    return b.id - a.id;
  }

  function subtaskComparator(a, b) {
    if (a.done !== b.done) return a.done ? 1 : -1;
    return a.id - b.id;
  }

  function timeEntryComparator(a, b) {
    if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? 1 : -1;
    return b.id - a.id;
  }

  function sessionComparator(a, b) {
    if (a.endedAt !== b.endedAt) return a.endedAt < b.endedAt ? 1 : -1;
    return b.id - a.id;
  }

  /* ------------------------------------------------------------------------ */
  /* 端点实现（返回纯 data，status 由 dispatch 决定）                          */
  /* ------------------------------------------------------------------------ */

  function health() {
    return { status: 'ok', app: 'focusbox', version: VERSION, database: true };
  }

  function authStatus() {
    return { enabled: false, authenticated: true, username: '' };
  }
  function authLogin() {
    return { enabled: false, authenticated: true, username: '' };
  }
  function authLogout() {
    return { ok: true };
  }

  function getSettings() {
    return { settings: { ...state.settings }, defaults: { ...SETTINGS_DEFAULTS } };
  }

  function patchSettings(body) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw httpError(400, '设置内容格式错误');
    state.settings = normalizeSettings(body, state.settings);
    state.sync.settingsUpdatedAt = nowIso();
    persist();
    return { settings: { ...state.settings } };
  }

  /* ---------- projects ---------- */

  function listProjects(q) {
    const date = validDateOrToday(q.date, nowIso());
    const projects = state.projects.slice().sort(projectComparator).map((p) => mapProject(p, date));
    return { projects, palette: PALETTE.slice() };
  }

  function createProject(body) {
    const name = asText(body.name, { max: 60 }).trim();
    if (!name) throw httpError(400, '项目名称不能为空');
    const color = /^#[0-9a-fA-F]{6}$/.test(String(body.color || '')) ? body.color : PALETTE[0];
    const createdAt = nowIso();
    const project = { id: nextId(state.projects, 'projects'), name, color, createdAt, updatedAt: createdAt };
    state.projects.push(project);
    clearDeleted('projects', project.id);
    persist();
    // 服务端此处用 SELECT * 取行，未计算 open_tasks / total_tasks，故为 0。
    return { project: mapProject(project, undefined, false) };
  }

  function patchProject(idParam, q, body) {
    const id = parseId(idParam);
    const project = state.projects.find((p) => p.id === id);
    if (!project) throw httpError(404, '项目不存在');
    const name = body.name === undefined ? project.name : asText(body.name, { max: 60 }).trim();
    if (!name) throw httpError(400, '项目名称不能为空');
    const color = /^#[0-9a-fA-F]{6}$/.test(String(body.color || '')) ? body.color : project.color;
    project.name = name;
    project.color = color;
    project.seed = false;
    project.updatedAt = nowIso();
    persist();
    const date = validDateOrToday(q.date, nowIso());
    return { project: mapProject(project, date) };
  }

  function deleteProject(idParam) {
    const id = parseId(idParam);
    const project = state.projects.find((p) => p.id === id);
    if (!project) throw httpError(404, '项目不存在');
    state.projects = state.projects.filter((p) => p.id !== id);
    markDeleted('projects', id);
    // projects 被删除时 tasks.project_id 通过 ON DELETE SET NULL 置空。
    const touchedAt = nowIso();
    for (const task of state.tasks) {
      if (task.projectId === id) {
        task.projectId = null;
        task.updatedAt = touchedAt;
      }
    }
    for (const goal of state.goals) {
      if (goal.projectId === id) {
        goal.projectId = null;
        goal.updatedAt = touchedAt;
      }
    }
    persist();
    return { ok: true };
  }

  /* ---------- goals（兼容接口：统一映射到 tasks 中的两级目标） ---------- */

  function listGoals(q) {
    let rows = state.tasks.slice();
    if (q.projectId !== undefined && q.projectId !== '') {
      if (q.projectId === 'none') rows = rows.filter((g) => g.projectId == null);
      else {
        const pid = parseId(q.projectId);
        rows = rows.filter((g) => g.projectId === pid);
      }
    }
    const rowIds = new Set(rows.map((row) => row.id));
    const byParent = new Map();
    for (const goal of rows) {
      const key = goal.parentId != null && rowIds.has(goal.parentId) ? String(goal.parentId) : null;
      const list = byParent.get(key) || [];
      list.push(goal);
      byParent.set(key, list);
    }
    for (const list of byParent.values()) list.sort(goalComparator);
    const ordered = [];
    const visited = new Set();
    const walk = (parentKey) => {
      for (const goal of byParent.get(parentKey) || []) {
        if (visited.has(goal.id)) continue;
        visited.add(goal.id);
        ordered.push(goal);
        walk(String(goal.id));
      }
    };
    walk(null);
    for (const goal of rows) {
      if (!visited.has(goal.id)) ordered.push(goal);
    }
    return { goals: ordered.map(mapGoal) };
  }

  function getGoal(idParam, q) {
    const id = parseId(idParam);
    const goal = state.tasks.find((g) => g.id === id);
    if (!goal) throw httpError(404, '目标不存在');
    const ancestors = [];
    const seen = new Set([goal.id]);
    let cursor = goal;
    while (cursor.parentId != null) {
      const parent = state.tasks.find((g) => g.id === cursor.parentId);
      if (!parent || seen.has(parent.id)) break;
      seen.add(parent.id);
      ancestors.unshift({ id: parent.id, title: parent.title });
      cursor = parent;
    }
    const children = state.tasks
      .filter((g) => g.parentId === id)
      .sort(goalComparator)
      .map(mapGoal);
    const memoRows = state.memos
      .filter((m) => memoGoalId(m) === id)
      .sort(memoComparator)
      .map(mapMemo);
    return {
      goal: mapGoal(goal),
      ancestors,
      children,
      memos: memoRows,
    };
  }

  function createGoal(body) {
    const result = createTask(body || {});
    const raw = state.tasks.find((g) => g.id === result.task.id);
    return { goal: mapGoal(raw) };
  }

  function patchGoal(idParam, body) {
    const result = patchTask(idParam, body || {});
    const raw = state.tasks.find((g) => g.id === result.task.id);
    return { goal: mapGoal(raw) };
  }

  function toggleGoal(idParam) {
    const result = toggleTask(idParam, {});
    const raw = state.tasks.find((g) => g.id === result.task.id);
    return { goal: mapGoal(raw) };
  }

  function deleteGoal(idParam) {
    const result = deleteTask(idParam);
    return { ok: true, deleted: result.deleted || 1 };
  }

  /* ---------- tasks ---------- */

  function listTasks(q) {
    const today = validDateOrToday(q.date, nowIso());
    const status = String(q.status || 'open');
    const predicates = [];
    const includeChildren = String(q.includeChildren || '') === '1' || String(q.includeChildren) === 'true';
    if (!includeChildren) predicates.push((t) => t.parentId == null);
    if (q.parentId !== undefined && q.parentId !== '') {
      if (q.parentId === 'none') predicates.push((t) => t.parentId == null);
      else if (q.parentId === 'any') predicates.push((t) => t.parentId != null);
      else {
        const parentPid = parseId(q.parentId);
        predicates.push((t) => t.parentId === parentPid);
      }
    }
    if (status === 'open') {
      predicates.push(
        (t) => (t.taskType === 'single' && t.status === 'open') || (t.taskType === 'daily' && isOnDate(t, today))
      );
    } else if (status === 'done') {
      predicates.push((t) => t.taskType === 'single' && t.status === 'done');
    } else if (status !== 'all') {
      throw httpError(400, '无效的目标状态筛选');
    }

    if (q.projectId !== undefined && q.projectId !== '') {
      if (q.projectId === 'none') predicates.push((t) => t.projectId == null);
      else {
        const pid = parseId(q.projectId);
        predicates.push((t) => t.projectId === pid);
      }
    }

    if (q.priority !== undefined && q.priority !== '') {
      const pr = asInt(q.priority, { min: 0, max: 3, fallback: 0 });
      predicates.push((t) => t.priority === pr);
    }

    const due = String(q.due || '');
    if (due === 'today') predicates.push((t) => isOnDate(t, today));
    else if (due === 'overdue') {
      predicates.push((t) => t.taskType === 'single' && t.dueDate != null && t.dueDate < today && t.status === 'open');
    } else if (due === 'week') {
      const endDate = addDays(today, 7);
      predicates.push((t) => (t.startDate == null || t.startDate <= endDate) && (t.dueDate == null || t.dueDate >= today));
    } else if (due === 'none') {
      predicates.push((t) => t.dueDate == null);
    }

    const search = asText(q.search, { max: 80 }).trim();
    if (search) {
      const keyword = search.toLowerCase();
      predicates.push(
        (t) => String(t.title).toLowerCase().includes(keyword) || String(t.notes || '').toLowerCase().includes(keyword)
      );
    }

    let rows = state.tasks.filter((t) => predicates.every((p) => p(t)));
    rows.sort(taskComparator);
    rows = rows.slice(0, 500);
    return { tasks: attachCheckinState(rows.map((t) => mapTask(t)), today), date: today };
  }

  function getTask(idParam, q) {
    const id = parseId(idParam);
    const task = state.tasks.find((t) => t.id === id);
    if (!task) throw httpError(404, '目标不存在');
    const subtasks = state.subtasks.filter((s) => s.taskId === id).sort(subtaskComparator).map(mapSubtask);
    const children = state.tasks
      .filter((t) => t.parentId === id)
      .sort(taskComparator)
      .map((child) => mapTask(child));
    const timeEntries = state.timeEntries.filter((e) => e.taskId === id).sort(timeEntryComparator).map(mapTimeEntry);
    const sessions = state.sessions
      .filter((s) => s.taskId === id)
      .sort(sessionComparator)
      .slice(0, 30)
      .map((s) => ({
        id: s.id,
        mode: s.mode,
        durationSeconds: s.durationSeconds,
        startedAt: s.startedAt,
        endedAt: s.endedAt,
        completed: Boolean(s.completed),
      }));
    const checkins = task.taskType === 'daily'
      ? state.checkins.filter((c) => c.taskId === id).map((c) => c.date).sort()
      : [];
    const checkinMemos = task.taskType === 'daily'
      ? state.memos
          .filter((m) => m.checkinTaskId === id && m.checkinDate)
          .sort(memoComparator)
          .map(mapMemo)
      : [];
    const memos = state.memos
      .filter((m) => memoGoalId(m) === id)
      .sort(memoComparator)
      .map(mapMemo);
    const parent = task.parentId != null ? state.tasks.find((t) => t.id === task.parentId) : null;
    const today = validDateOrToday(q.date, nowIso());
    return {
      task: mapTask(task, { checkinCount: checkins.length, checkedToday: checkins.includes(today) }),
      parent: parent ? mapTask(parent) : null,
      children,
      subtasks,
      memos,
      timeEntries,
      sessions,
      checkins,
      checkinMemos,
    };
  }

  function createTask(body) {
    const title = asText(body.title, { max: 300 }).trim();
    if (!title) throw httpError(400, '目标标题不能为空');
    let parent = null;
    if (body.parentId !== undefined && body.parentId !== null && body.parentId !== '') {
      const parentId = parseId(body.parentId);
      parent = state.tasks.find((t) => t.id === parentId);
      if (!parent) throw httpError(400, '父目标不存在');
      if (parent.parentId != null) throw httpError(400, '最多支持两级目标，不能再拆解第三级');
    }
    let projectId = parent ? parent.projectId ?? null : null;
    if (!parent && body.projectId !== undefined && body.projectId !== null && body.projectId !== '') {
      projectId = parseId(body.projectId);
      if (!state.projects.some((p) => p.id === projectId)) throw httpError(400, '所选项目不存在');
    }
    const notes = asText(body.notes, { max: 20000 });
    const createdAt = nowIso();
    if (parent) {
      const task = {
        id: nextId(state.tasks, 'tasks'),
        projectId,
        parentId: parent.id,
        title,
        notes,
        priority: 0,
        status: 'open',
        taskType: 'single',
        startDate: null,
        dueDate: null,
        estimateMinutes: 0,
        completedAt: null,
        createdAt,
        updatedAt: createdAt,
      };
      state.tasks.push(task);
      clearDeleted('tasks', task.id);
      parent.updatedAt = createdAt;
      persist();
      return { task: mapTask(task) };
    }
    const priority = asInt(body.priority, { min: 0, max: 3, fallback: 0 });
    const estimateMinutes = asInt(body.estimateMinutes, { min: 0, max: 100000, fallback: 0 });
    const type = taskType(body.taskType);
    const startDate = body.startDate === undefined || body.startDate === ''
      ? createdAt.slice(0, 10)
      : asDateString(body.startDate);
    const dueDate = asDateString(body.dueDate);
    if (startDate && dueDate && startDate > dueDate) throw httpError(400, '开始日期不能晚于截止日期');
    if (type === 'daily' && !dueDate) throw httpError(400, '每日打卡目标需要设置结束日期');
    const task = {
      id: nextId(state.tasks, 'tasks'),
      projectId,
      parentId: null,
      title,
      notes,
      priority,
      status: 'open',
      taskType: type,
      startDate,
      dueDate,
      estimateMinutes,
      completedAt: null,
      createdAt,
      updatedAt: createdAt,
    };
    state.tasks.push(task);
    clearDeleted('tasks', task.id);
    persist();
    return { task: mapTask(task) };
  }

  function patchTask(idParam, body) {
    const id = parseId(idParam);
    const task = state.tasks.find((t) => t.id === id);
    if (!task) throw httpError(404, '目标不存在');
    const isChild = task.parentId != null;
    const updates = {};
    if (body.taskType !== undefined && taskType(body.taskType) !== task.taskType) {
      throw httpError(400, '目标类型创建后不能修改');
    }
    if (body.title !== undefined) {
      const title = asText(body.title, { max: 300 }).trim();
      if (!title) throw httpError(400, '目标标题不能为空');
      updates.title = title;
    }
    if (body.notes !== undefined) updates.notes = asText(body.notes, { max: 20000 });
    if (!isChild) {
      if (body.priority !== undefined) updates.priority = asInt(body.priority, { min: 0, max: 3, fallback: task.priority });
      if (body.estimateMinutes !== undefined) {
        updates.estimateMinutes = asInt(body.estimateMinutes, { min: 0, max: 100000, fallback: task.estimateMinutes });
      }
      if (body.startDate !== undefined) updates.startDate = asDateString(body.startDate);
      if (body.dueDate !== undefined) updates.dueDate = asDateString(body.dueDate);
      if (body.projectId !== undefined) {
        if (body.projectId === null || body.projectId === '') updates.projectId = null;
        else {
          const pid = parseId(body.projectId);
          if (!state.projects.some((p) => p.id === pid)) throw httpError(400, '所选项目不存在');
          updates.projectId = pid;
        }
      }
    }
    if (body.status !== undefined) {
      const status = String(body.status);
      if (!['open', 'done'].includes(status)) throw httpError(400, '无效的目标状态');
      updates.status = status;
      updates.completedAt = status === 'done' ? nowIso() : null;
    }
    const finalStart = 'startDate' in updates ? updates.startDate : task.startDate;
    const finalDue = 'dueDate' in updates ? updates.dueDate : task.dueDate;
    if (finalStart && finalDue && finalStart > finalDue) throw httpError(400, '开始日期不能晚于截止日期');
    if (task.taskType === 'daily' && !finalDue) throw httpError(400, '每日打卡任务需要设置结束日期');
    const touchedAt = nowIso();
    updates.updatedAt = touchedAt;
    Object.assign(task, updates);
    // 一级目标调整所属项目时，二级目标一起跟随，避免同一分支跨项目。
    if ('projectId' in updates) {
      for (const child of state.tasks) {
        if (child.parentId === id && child.projectId !== task.projectId) {
          child.projectId = task.projectId;
          child.updatedAt = touchedAt;
        }
      }
    }
    // 调整每日打卡目标时间段后，清掉落在区间外的打卡记录。
    if (task.taskType === 'daily' && ('startDate' in updates || 'dueDate' in updates)) {
      if (finalStart) state.checkins = state.checkins.filter((c) => !(c.taskId === id && c.date < finalStart));
      if (finalDue) state.checkins = state.checkins.filter((c) => !(c.taskId === id && c.date > finalDue));
    }
    persist();
    return { task: mapTask(task) };
  }

  function isDateInTaskRange(task, date) {
    if (task.startDate && date < task.startDate) return false;
    if (task.dueDate && date > task.dueDate) return false;
    return true;
  }

  function toggleTask(idParam, body) {
    const id = parseId(idParam);
    const task = state.tasks.find((t) => t.id === id);
    if (!task) throw httpError(404, '目标不存在');
    if (task.taskType === 'daily') {
      const date = asDateString(body.date) || nowIso().slice(0, 10);
      if (!isDateInTaskRange(task, date)) throw httpError(400, '该日期不在打卡时间段内');
      const existing = state.checkins.find((c) => c.taskId === id && c.date === date);
      const checked = !existing;
      if (existing) {
        state.checkins = state.checkins.filter((c) => c.id !== existing.id);
        markDeleted('checkins', existing.id);
      } else {
        const checkin = { id: nextId(state.checkins, 'checkins'), taskId: id, date, createdAt: nowIso() };
        state.checkins.push(checkin);
        clearDeleted('checkins', checkin.id);
      }
      touchTask(id);
      const checkins = state.checkins.filter((c) => c.taskId === id).map((c) => c.date).sort();
      persist();
      return {
        task: mapTask(task, { checkinCount: checkins.length, checkedToday: checked }),
        checked,
        date,
        checkins,
      };
    }
    const status = task.status === 'done' ? 'open' : 'done';
    task.status = status;
    task.completedAt = status === 'done' ? nowIso() : null;
    task.updatedAt = nowIso();
    persist();
    return { task: mapTask(task) };
  }

  function deleteTask(idParam) {
    const id = parseId(idParam);
    const task = state.tasks.find((t) => t.id === id);
    if (!task) throw httpError(404, '目标不存在');
    const ids = goalDescendantIds(id);
    for (const row of state.checkins) {
      if (ids.has(row.taskId)) markDeleted('checkins', row.id);
    }
    for (const row of state.subtasks) {
      if (ids.has(row.taskId)) markDeleted('subtasks', row.id);
    }
    for (const row of state.timeEntries) {
      if (ids.has(row.taskId)) markDeleted('timeEntries', row.id);
    }
    state.checkins = state.checkins.filter((c) => !ids.has(c.taskId));
    state.subtasks = state.subtasks.filter((s) => !ids.has(s.taskId));
    state.timeEntries = state.timeEntries.filter((e) => !ids.has(e.taskId));
    // 删除目标时保留随记，只解除目标/打卡关联。
    const touchedAt = nowIso();
    for (const memo of state.memos) {
      let changed = false;
      if (memo.checkinTaskId != null && ids.has(memo.checkinTaskId)) {
        memo.checkinTaskId = null;
        memo.checkinDate = null;
        changed = true;
      }
      if (memo.goalId != null && ids.has(memo.goalId)) {
        memo.goalId = null;
        changed = true;
      }
      if (changed) memo.updatedAt = minuteIso(touchedAt);
    }
    // sessions.task_id 通过 ON DELETE SET NULL 置空，记录本身保留。
    for (const s of state.sessions) {
      if (ids.has(s.taskId)) {
        s.taskId = null;
        s.updatedAt = touchedAt;
      }
    }
    state.tasks = state.tasks.filter((t) => !ids.has(t.id));
    for (const removedId of ids) markDeleted('tasks', removedId);
    persist();
    return { ok: true, deleted: ids.size };
  }

  function addSubtask(idParam, body) {
    const taskId = parseId(idParam);
    if (!state.tasks.some((t) => t.id === taskId)) throw httpError(404, '目标不存在');
    const title = asText(body.title, { max: 300 }).trim();
    if (!title) throw httpError(400, '子任务内容不能为空');
    const createdAt = nowIso();
    const subtask = {
      id: nextId(state.subtasks, 'subtasks'),
      taskId,
      title,
      done: false,
      createdAt,
      updatedAt: createdAt,
    };
    state.subtasks.push(subtask);
    clearDeleted('subtasks', subtask.id);
    touchTask(taskId);
    persist();
    return { subtask: mapSubtask(subtask) };
  }

  function patchSubtask(subtaskIdParam, body) {
    const subtaskId = parseId(subtaskIdParam);
    const subtask = state.subtasks.find((s) => s.id === subtaskId);
    if (!subtask) throw httpError(404, '子任务不存在');
    const title = body.title === undefined ? subtask.title : asText(body.title, { max: 300 }).trim();
    if (!title) throw httpError(400, '子任务内容不能为空');
    const done = body.done === undefined ? subtask.done : Boolean(body.done);
    subtask.title = title;
    subtask.done = done;
    subtask.updatedAt = nowIso();
    touchTask(subtask.taskId);
    persist();
    return { subtask: mapSubtask(subtask) };
  }

  function deleteSubtask(subtaskIdParam) {
    const subtaskId = parseId(subtaskIdParam);
    const subtask = state.subtasks.find((s) => s.id === subtaskId);
    if (!subtask) throw httpError(404, '子任务不存在');
    state.subtasks = state.subtasks.filter((s) => s.id !== subtaskId);
    markDeleted('subtasks', subtaskId);
    touchTask(subtask.taskId);
    persist();
    return { ok: true };
  }

  function addTime(idParam, body) {
    const taskId = parseId(idParam);
    if (!state.tasks.some((t) => t.id === taskId)) throw httpError(404, '目标不存在');
    const minutes = asInt(body.minutes, { min: 1, max: 1440, fallback: 0 });
    if (!minutes) throw httpError(400, '请输入有效的分钟数（1-1440）');
    const note = asText(body.note, { max: 200 });
    const entry = {
      id: nextId(state.timeEntries, 'timeEntries'),
      taskId,
      minutes,
      note,
      createdAt: nowIso(),
    };
    state.timeEntries.push(entry);
    clearDeleted('timeEntries', entry.id);
    touchTask(taskId);
    persist();
    return { timeEntry: mapTimeEntry(entry) };
  }

  function deleteTime(entryIdParam) {
    const entryId = parseId(entryIdParam);
    const entry = state.timeEntries.find((e) => e.id === entryId);
    if (!entry) throw httpError(404, '时间记录不存在');
    state.timeEntries = state.timeEntries.filter((e) => e.id !== entryId);
    markDeleted('timeEntries', entryId);
    touchTask(entry.taskId);
    persist();
    return { ok: true };
  }

  /* ---------- memos ---------- */

  function listMemos(q) {
    let archivedFilter;
    if (q.archived === '1') archivedFilter = true;
    else if (q.archived === 'all') archivedFilter = null;
    else archivedFilter = false;
    const tag = asText(q.tag, { max: 32 }).trim();
    const search = asText(q.search, { max: 100 }).trim();
    const goalFilter = q.goalId !== undefined && q.goalId !== '' ? parseId(q.goalId) : null;
    let rows = state.memos.filter((m) => {
      if (archivedFilter !== null && m.archived !== archivedFilter) return false;
      if (tag && !m.tags.includes(tag)) return false;
      if (goalFilter != null && memoGoalId(m) !== goalFilter) return false;
      if (search && !String(m.content).toLowerCase().includes(search.toLowerCase())) return false;
      return true;
    });
    rows.sort(memoComparator);
    rows = rows.slice(0, 500);
    return { memos: rows.map(mapMemo) };
  }

  function memoTags() {
    const counts = new Map();
    for (const memo of state.memos) {
      if (memo.archived) continue;
      for (const tag of (Array.isArray(memo.tags) ? memo.tags : [])) {
        counts.set(tag, (counts.get(tag) || 0) + 1);
      }
    }
    const tags = [...counts.entries()]
      .map(([tag, count]) => ({ tag, count }))
      .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag, 'zh-CN'));
    return { tags };
  }

  function createMemo(body) {
    const content = asText(body.content, { max: 50000 }).trim();
    const attachments = sanitizeAttachments(body.attachments);
    if (!content && !attachments.length) throw httpError(400, '随记内容或附件不能为空');
    const tags = extractTags(content);
    let checkin = { checkinTaskId: null, checkinDate: null };
    if (body.checkinTaskId !== undefined || body.checkinDate !== undefined) {
      const taskEmpty = body.checkinTaskId === null || body.checkinTaskId === undefined || body.checkinTaskId === '';
      const dateEmpty = body.checkinDate === null || body.checkinDate === undefined || body.checkinDate === '';
      if (!taskEmpty && !dateEmpty) checkin = validateMemoCheckin(body);
      else if (taskEmpty !== dateEmpty) throw httpError(400, '关联打卡信息不完整');
    }
    const goalEmpty = body.goalId === null || body.goalId === undefined || body.goalId === '';
    const goalId = goalEmpty ? null : validateMemoGoalId(body.goalId);
    const now = minuteIso(nowIso());
    const memo = {
      id: nextId(state.memos, 'memos'),
      content,
      tags,
      pinned: Boolean(body.pinned),
      archived: false,
      attachments,
      checkinTaskId: checkin.checkinTaskId,
      checkinDate: checkin.checkinDate,
      goalId,
      createdAt: now,
      updatedAt: now,
    };
    state.memos.push(memo);
    clearDeleted('memos', memo.id);
    persist();
    return { memo: mapMemo(memo) };
  }

  function patchMemo(idParam, body) {
    const id = parseId(idParam);
    const memo = state.memos.find((m) => m.id === id);
    if (!memo) throw httpError(404, '随记不存在');
    const content = body.content === undefined ? memo.content : asText(body.content, { max: 50000 }).trim();
    const attachments =
      body.attachments === undefined ? sanitizeAttachments(memo.attachments) : sanitizeAttachments(body.attachments);
    if (!content && !attachments.length) throw httpError(400, '随记内容或附件不能为空');
    const tags = body.content === undefined ? memo.tags : extractTags(content);
    const pinned = body.pinned === undefined ? memo.pinned : Boolean(body.pinned);
    const archived = body.archived === undefined ? memo.archived : Boolean(body.archived);
    let checkin = memoCheckinFields(memo);
    if (body.checkinTaskId !== undefined || body.checkinDate !== undefined) {
      // 显式传空值表示取消关联；只传一半则视为不完整的关联请求。
      if (
        body.checkinTaskId === null ||
        body.checkinTaskId === '' ||
        body.checkinDate === null ||
        body.checkinDate === ''
      ) {
        checkin = { checkinTaskId: null, checkinDate: null };
      } else {
        checkin = validateMemoCheckin(body);
      }
    }
    let goalId = memoGoalId(memo);
    if (body.goalId !== undefined) {
      const goalEmpty = body.goalId === null || body.goalId === '';
      goalId = goalEmpty ? null : validateMemoGoalId(body.goalId);
    }
    memo.content = content;
    memo.tags = tags;
    memo.attachments = attachments;
    memo.pinned = pinned;
    memo.archived = archived;
    memo.checkinTaskId = checkin.checkinTaskId;
    memo.checkinDate = checkin.checkinDate;
    memo.goalId = goalId;
    memo.seed = false;
    memo.updatedAt = minuteIso(nowIso());
    persist();
    return { memo: mapMemo(memo) };
  }

  function deleteMemo(idParam) {
    const id = parseId(idParam);
    const memo = state.memos.find((m) => m.id === id);
    if (!memo) throw httpError(404, '随记不存在');
    state.memos = state.memos.filter((m) => m.id !== id);
    markDeleted('memos', id);
    persist();
    return { ok: true };
  }

  /* ---------- sessions ---------- */

  function listSessions(q) {
    const from = parseIso(q.from, '开始');
    const to = parseIso(q.to, '结束');
    const predicates = [];
    if (from) predicates.push((s) => s.endedAt >= from);
    if (to) predicates.push((s) => s.endedAt <= to);
    if (q.taskId !== undefined && q.taskId !== '') {
      const tid = parseId(q.taskId);
      predicates.push((s) => s.taskId === tid);
    }
    if (q.mode !== undefined && q.mode !== '') {
      const mode = String(q.mode);
      if (!MODES.includes(mode)) throw httpError(400, '无效的计时类型');
      predicates.push((s) => s.mode === mode);
    }
    const limit = asInt(q.limit, { min: 1, max: 1000, fallback: 200 });
    let rows = state.sessions.filter((s) => predicates.every((p) => p(s)));
    rows.sort(sessionComparator);
    rows = rows.slice(0, limit);
    return { sessions: rows.map(mapSessionWithTask) };
  }

  function createSession(body) {
    const mode = String(body.mode || '');
    if (!MODES.includes(mode)) throw httpError(400, '无效的计时类型');
    const durationSeconds = asInt(body.durationSeconds, { min: 1, max: 86400, fallback: 0 });
    if (!durationSeconds) throw httpError(400, '计时时长无效');
    const startedAt = parseIso(body.startedAt, '开始') || nowIso();
    const endedAt = parseIso(body.endedAt, '结束') || nowIso();
    if (new Date(endedAt) < new Date(startedAt)) throw httpError(400, '结束时间不能早于开始时间');
    let taskId = null;
    if (body.taskId !== undefined && body.taskId !== null && body.taskId !== '') {
      taskId = parseId(body.taskId);
      if (!state.tasks.some((t) => t.id === taskId)) taskId = null;
    }
    const completed = body.completed === false ? false : true;
    const session = {
      id: nextId(state.sessions, 'sessions'),
      taskId,
      mode,
      durationSeconds,
      startedAt,
      endedAt,
      completed,
      updatedAt: endedAt,
    };
    state.sessions.push(session);
    clearDeleted('sessions', session.id);
    persist();
    return { session: mapSessionWithTask(session) };
  }

  function deleteSession(idParam) {
    const id = parseId(idParam);
    const session = state.sessions.find((s) => s.id === id);
    if (!session) throw httpError(404, '记录不存在');
    state.sessions = state.sessions.filter((s) => s.id !== id);
    markDeleted('sessions', id);
    persist();
    return { ok: true };
  }

  /* ---------- overview（stats / badges） ---------- */

  function resolveToday(date, off) {
    const norm = normalizeDate(date);
    if (norm) return norm;
    const offsetMinutes = -off;
    return new Date(nowDate().getTime() + offsetMinutes * 60000).toISOString().slice(0, 10);
  }

  function taskCounts(date) {
    const openTasks = state.tasks.filter(
      (t) => t.parentId == null && ((t.taskType === 'single' && t.status === 'open') || (t.taskType === 'daily' && isOnDate(t, date)))
    ).length;
    const doneTasks = state.tasks.filter((t) => t.parentId == null && t.taskType === 'single' && t.status === 'done').length;
    const overdueTasks = state.tasks.filter(
      (t) => t.parentId == null && t.taskType === 'single' && t.status === 'open' && t.dueDate != null && t.dueDate < date
    ).length;
    const todayTasks = state.tasks.filter((t) => {
      if (t.parentId != null) return false;
      if (t.taskType === 'single' && t.status === 'open' && isOnDate(t, date)) return true;
      if (
        t.taskType === 'daily' && isOnDate(t, date) &&
        !state.checkins.some((c) => c.taskId === t.id && c.date === date)
      ) return true;
      return false;
    }).length;
    return { openTasks, doneTasks, overdueTasks, todayTasks };
  }

  function badges(q) {
    const off = asInt(q.tzOffset, { min: -840, max: 840, fallback: 0 });
    const modifier = localDateModifier(off);
    const today = resolveToday(q.date, off);
    const offsetMinutes = -off;
    const todayStart = localToUtcIso(today, offsetMinutes);
    const tomorrowStart = localToUtcIso(addDays(today, 1), offsetMinutes);
    const counts = taskCounts(today);
    const memos = state.memos.filter((m) => !m.archived).length;
    const focusTodaySeconds = state.sessions
      .filter((s) => s.completed === true && s.mode === 'focus' && s.endedAt >= todayStart && s.endedAt < tomorrowStart)
      .reduce((sum, s) => sum + s.durationSeconds, 0);
    return {
      openTasks: counts.openTasks,
      todayTasks: counts.todayTasks,
      memos,
      focusTodaySeconds,
      today,
      modifier: Boolean(modifier),
    };
  }

  function stats(q) {
    const dayCount = asInt(q.days, { min: 1, max: 365, fallback: 14 });
    const off = asInt(q.tzOffset, { min: -840, max: 840, fallback: 0 });
    const modifier = localDateModifier(off); // 仅用于对齐服务端语义（恒非空）
    void modifier;
    const offsetMinutes = -off;
    const today = resolveToday(q.date, off);
    const from = addDays(today, -(dayCount - 1));
    const fromIso = localToUtcIso(from, offsetMinutes);
    const toIso = localToUtcIso(addDays(today, 1), offsetMinutes);

    const byDay = new Map();
    for (const key of dayKeys(from, today)) {
      byDay.set(key, { date: key, focusSeconds: 0, focusSessions: 0, breakSeconds: 0 });
    }
    for (const s of state.sessions) {
      if (!s.completed || s.endedAt < fromIso || s.endedAt >= toIso) continue;
      const day = toLocalDate(s.endedAt, offsetMinutes);
      const entry = byDay.get(day);
      if (!entry) continue;
      if (s.mode === 'focus') {
        entry.focusSeconds += s.durationSeconds;
        entry.focusSessions += 1;
      } else {
        entry.breakSeconds += s.durationSeconds;
      }
    }
    const daily = [...byDay.values()];

    const totalFocusSeconds = daily.reduce((sum, item) => sum + item.focusSeconds, 0);
    const totalFocusSessions = daily.reduce((sum, item) => sum + item.focusSessions, 0);
    const bestDay = daily.reduce((best, item) => (item.focusSeconds > (best?.focusSeconds || 0) ? item : best), null);
    const activeDays = daily.filter((item) => item.focusSeconds > 0).length;

    const completedTasks = state.tasks.filter((t) => {
      if (t.parentId != null || t.taskType !== 'single' || t.status !== 'done' || !t.completedAt) return false;
      const day = toLocalDate(t.completedAt, offsetMinutes);
      return day >= from && day <= today;
    }).length;
    const completedCheckins = state.checkins.filter((c) => c.date >= from && c.date <= today).length;
    const createdMemos = state.memos.filter((m) => {
      const day = toLocalDate(m.createdAt, offsetMinutes);
      return day >= from && day <= today;
    }).length;

    const projectSeconds = new Map();
    let untracked = 0;
    for (const s of state.sessions) {
      if (!s.completed || s.mode !== 'focus' || s.endedAt < fromIso || s.endedAt >= toIso) continue;
      if (s.taskId == null) {
        untracked += s.durationSeconds;
        continue;
      }
      const task = state.tasks.find((t) => t.id === s.taskId);
      if (!task || task.projectId == null) continue;
      const project = state.projects.find((p) => p.id === task.projectId);
      if (!project) continue;
      projectSeconds.set(project.id, (projectSeconds.get(project.id) || 0) + s.durationSeconds);
    }
    const projectRows = [...projectSeconds.entries()]
      .map(([id, seconds]) => {
        const p = state.projects.find((x) => x.id === id);
        return { id, name: p.name, color: p.color, seconds };
      })
      .sort((a, b) => b.seconds - a.seconds || a.id - b.id);

    const counts = taskCounts(today);
    const memoTotal = state.memos.filter((m) => !m.archived).length;
    const pinnedMemos = state.memos.filter((m) => !m.archived && m.pinned).length;

    // 连续专注天数（近 366 天，无上界）
    const streakFromIso = localToUtcIso(addDays(today, -366), offsetMinutes);
    const focusDays = new Set();
    for (const s of state.sessions) {
      if (!s.completed || s.mode !== 'focus' || s.endedAt < streakFromIso) continue;
      focusDays.add(toLocalDate(s.endedAt, offsetMinutes));
    }
    let streak = 0;
    let cursor = today;
    if (!focusDays.has(cursor)) cursor = addDays(cursor, -1);
    while (focusDays.has(cursor)) {
      streak += 1;
      cursor = addDays(cursor, -1);
    }

    // 热力图（最近 119 天）
    const heatmapFrom = addDays(today, -118);
    const heatFromIso = localToUtcIso(heatmapFrom, offsetMinutes);
    const heatmapMap = new Map();
    for (const s of state.sessions) {
      if (!s.completed || s.mode !== 'focus' || s.endedAt < heatFromIso || s.endedAt >= toIso) continue;
      const day = toLocalDate(s.endedAt, offsetMinutes);
      heatmapMap.set(day, (heatmapMap.get(day) || 0) + s.durationSeconds);
    }
    const heatmap = dayKeys(heatmapFrom, today).map((d) => ({ date: d, seconds: heatmapMap.get(d) || 0 }));

    return {
      range: { days: dayCount, from, to: today },
      daily,
      totals: {
        focusSeconds: totalFocusSeconds,
        focusSessions: totalFocusSessions,
        activeDays,
        averageSeconds: Math.round(totalFocusSeconds / dayCount),
        bestDay,
        completedTasks: completedTasks + completedCheckins,
        createdMemos,
        streak,
        todayFocusSeconds: byDay.get(today)?.focusSeconds || 0,
        todayFocusSessions: byDay.get(today)?.focusSessions || 0,
      },
      projects: [
        ...projectRows.map((row) => ({ id: row.id, name: row.name, color: row.color, seconds: row.seconds })),
        ...(untracked > 0 ? [{ id: null, name: '未关联目标', color: '#94a3b8', seconds: untracked }] : []),
      ],
      tasks: { open: counts.openTasks, done: counts.doneTasks, overdue: counts.overdueTasks, today: counts.todayTasks },
      memos: { total: memoTotal, pinned: pinnedMemos },
      heatmap,
    };
  }

  /* ---------- data（backup） ---------- */

  function exportData() {
    const snapshot = buildSnapshot();
    // 云端备份里随记时间统一到分钟，保证反复备份 / 恢复不会因毫秒差异判重失败。
    snapshot.memos = snapshot.memos.map(normalizeMemoTimes);
    return snapshot;
  }

  // 兼容旧备份的导入逻辑：旧备份可直接导入，按主键忽略重复记录并合并设置。
  function doImport(payload) {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw httpError(400, '备份文件格式错误');
    if (!Array.isArray(payload.tasks) && !Array.isArray(payload.memos) && !Array.isArray(payload.goals)) {
      throw httpError(400, '备份文件中没有可导入的数据');
    }
    const converted = convertLegacyCollections({
      tasks: arrayOf(payload, 'tasks'),
      goals: arrayOf(payload, 'goals'),
      subtasks: arrayOf(payload, 'subtasks'),
      memos: arrayOf(payload, 'memos'),
    });
    const data = { ...payload, tasks: converted.tasks, memos: converted.memos };
    const nowStr = nowIso();
    const projectIds = new Set();
    const taskIds = new Set();
    const dailyRanges = new Map();
    const pendingParents = new Map();
    let importedSettings = null;

    // 清空（与服务端 DELETE 顺序一致；settings 表不清空）
    state.sessions = [];
    state.timeEntries = [];
    state.checkins = [];
    state.subtasks = [];
    state.tasks = [];
    state.goals = [];
    state.memos = [];
    state.projects = [];
    clearNotifications();
    timerReminder = null;

    for (const item of arrayOf(payload, 'projects')) {
      const name = asText(item?.name, { max: 60 }).trim();
      if (!name) continue;
      const id = asInt(item?.id, { min: 1, max: Number.MAX_SAFE_INTEGER, fallback: 0 });
      if (!id || projectIds.has(id)) continue;
      projectIds.add(id);
      state.projects.push({
        id,
        name,
        color: /^#[0-9a-fA-F]{6}$/.test(String(item?.color || '')) ? item.color : '#ef5b4c',
        createdAt: isoOrNull(item?.createdAt) || nowStr,
      });
    }

    for (const item of arrayOf(data, 'tasks')) {
      const title = asText(item?.title, { max: 300 }).trim();
      if (!title) continue;
      const id = asInt(item?.id, { min: 1, max: Number.MAX_SAFE_INTEGER, fallback: 0 });
      if (!id || taskIds.has(id)) continue;
      taskIds.add(id);
      const projectId = asInt(item?.projectId, { min: 1, max: Number.MAX_SAFE_INTEGER, fallback: 0 });
      const status = item?.status === 'done' ? 'done' : 'open';
      const type = item?.taskType === 'daily' ? 'daily' : 'single';
      const createdAt = isoOrNull(item?.createdAt) || nowStr;
      const dueDate = DATE_RE.test(String(item?.dueDate || '')) ? item.dueDate : null;
      const startDate = DATE_RE.test(String(item?.startDate || '')) ? item.startDate : createdAt.slice(0, 10);
      const finalStartDate = dueDate && startDate > dueDate ? dueDate : startDate;
      const rawParentId = asInt(item?.parentId, { min: 1, max: Number.MAX_SAFE_INTEGER, fallback: 0 }) || null;
      if (rawParentId && rawParentId !== id) pendingParents.set(id, rawParentId);
      state.tasks.push({
        id,
        projectId: projectIds.has(projectId) ? projectId : null,
        parentId: null,
        title,
        notes: asText(item?.notes, { max: 20000 }),
        priority: asInt(item?.priority, { min: 0, max: 3, fallback: 0 }),
        status,
        taskType: type,
        startDate: finalStartDate,
        dueDate,
        estimateMinutes: asInt(item?.estimateMinutes, { min: 0, max: 100000, fallback: 0 }),
        completedAt: status === 'done' && type === 'single' ? isoOrNull(item?.completedAt) || nowStr : null,
        createdAt,
        updatedAt: isoOrNull(item?.updatedAt) || nowStr,
      });
      if (type === 'daily') dailyRanges.set(id, { startDate: finalStartDate, dueDate });
    }
    // 恢复两级目标关系：父目标必须存在且只能是根目标（parentId 为空）。
    for (const [childId, rawParentId] of pendingParents) {
      const child = state.tasks.find((row) => row.id === childId);
      const parent = state.tasks.find((row) => row.id === rawParentId);
      if (!child || !parent || parent.parentId != null) continue;
      child.parentId = parent.id;
      child.taskType = 'single';
      child.startDate = null;
      child.dueDate = null;
      if (child.projectId !== parent.projectId) child.projectId = parent.projectId;
      dailyRanges.delete(childId);
    }

    // checkins：INSERT OR IGNORE（忽略重复主键与重复 task_id+date）
    {
      const used = new Set();
      const pairs = new Set();
      for (const item of arrayOf(data, 'checkins')) {
        const taskId = asInt(item?.taskId, { min: 1, max: Number.MAX_SAFE_INTEGER, fallback: 0 });
        const range = dailyRanges.get(taskId);
        const date = DATE_RE.test(String(item?.date || '')) ? item.date : null;
        if (!range || !date) continue;
        if (range.startDate && date < range.startDate) continue;
        if (range.dueDate && date > range.dueDate) continue;
        const pair = `${taskId}|${date}`;
        if (pairs.has(pair)) continue;
        let id = asInt(item?.id, { min: 1, max: Number.MAX_SAFE_INTEGER, fallback: 0 }) || null;
        if (id !== null && used.has(id)) continue;
        if (id === null) id = nextFrom(used);
        if (used.has(id)) continue;
        used.add(id);
        pairs.add(pair);
        state.checkins.push({ id, taskId, date, createdAt: isoOrNull(item?.createdAt) || nowStr });
      }
    }

    {
      const used = new Set();
      for (const item of arrayOf(data, 'timeEntries')) {
        const taskId = asInt(item?.taskId, { min: 1, max: Number.MAX_SAFE_INTEGER, fallback: 0 });
        if (!taskIds.has(taskId)) continue;
        state.timeEntries.push({
          id: allocAuto(used, item?.id),
          taskId,
          minutes: asInt(item?.minutes, { min: 1, max: 1440, fallback: 0 }) || 1,
          note: asText(item?.note, { max: 200 }),
          createdAt: isoOrNull(item?.createdAt) || nowStr,
        });
      }
    }

    {
      const used = new Set();
      for (const item of arrayOf(data, 'memos')) {
        const content = asText(item?.content, { max: 50000 }).trim();
        const attachments = sanitizeAttachments(item?.attachments);
        if (!content && !attachments.length) continue;
        const tags = Array.isArray(item?.tags)
          ? item.tags.map((tag) => asText(tag, { max: 32 })).slice(0, 20)
          : [];
        const link = memoCheckinFields(item);
        const range = link.checkinTaskId ? dailyRanges.get(link.checkinTaskId) : null;
        const linked =
          range &&
          link.checkinDate &&
          (!range.startDate || link.checkinDate >= range.startDate) &&
          (!range.dueDate || link.checkinDate <= range.dueDate);
        const rawGoalId = asInt(item?.goalId, { min: 1, max: Number.MAX_SAFE_INTEGER, fallback: 0 });
        state.memos.push({
          id: allocAuto(used, item?.id),
          content,
          tags,
          attachments,
          pinned: Boolean(item?.pinned),
          archived: Boolean(item?.archived),
          checkinTaskId: linked ? link.checkinTaskId : null,
          checkinDate: linked ? link.checkinDate : null,
          goalId: taskIds.has(rawGoalId) ? rawGoalId : null,
          createdAt: minuteIso(item?.createdAt) || minuteIso(nowStr),
          updatedAt: minuteIso(item?.updatedAt) || minuteIso(item?.createdAt) || minuteIso(nowStr),
        });
      }
    }

    {
      const used = new Set();
      for (const item of arrayOf(data, 'sessions')) {
        const mode = MODES.includes(item?.mode) ? item.mode : 'focus';
        const taskId = asInt(item?.taskId, { min: 1, max: Number.MAX_SAFE_INTEGER, fallback: 0 });
        state.sessions.push({
          id: allocAuto(used, item?.id),
          taskId: taskIds.has(taskId) ? taskId : null,
          mode,
          durationSeconds: asInt(item?.durationSeconds, { min: 1, max: 86400, fallback: 60 }),
          startedAt: isoOrNull(item?.startedAt) || nowStr,
          endedAt: isoOrNull(item?.endedAt) || nowStr,
          completed: item?.completed === false ? false : true,
        });
      }
    }

    cleanupSyncRelations(false);
    if (payload.settings && typeof payload.settings === 'object' && !Array.isArray(payload.settings)) {
      importedSettings = payload.settings;
    }
    if (importedSettings) state.settings = normalizeSettings(importedSettings, state.settings);
    seeded = true;
    persist();
    return {
      ok: true,
      counts: {
        projects: state.projects.length,
        goals: state.goals.length,
        tasks: state.tasks.length,
        memos: state.memos.length,
        sessions: state.sessions.length,
      },
    };
  }

  /* ---------- 月度合并恢复与按月清理 ---------- */

  function localMonthOf(iso) {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return '';
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
  }

  function allocateId(used, preferred) {
    const wanted = asInt(preferred, { min: 1, max: Number.MAX_SAFE_INTEGER, fallback: 0 });
    if (wanted && !used.has(wanted)) {
      used.add(wanted);
      return wanted;
    }
    let max = 0;
    for (const id of used) if (id > max) max = id;
    const next = max + 1;
    used.add(next);
    return next;
  }

  /**
   * 把一份月度快照合并进本机数据：按记录 ID 与原始时间戳去重，
   * 不删除本机已有内容，也不改动当前设置。用于「从网盘恢复」。
   */
  function mergeSnapshot(payload) {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      throw httpError(400, '备份数据格式错误');
    }
    const rawSource = payload.snapshot && typeof payload.snapshot === 'object' ? payload.snapshot : payload;
    if (
      !Array.isArray(rawSource.projects) &&
      !Array.isArray(rawSource.tasks) &&
      !Array.isArray(rawSource.goals) &&
      !Array.isArray(rawSource.memos) &&
      !Array.isArray(rawSource.sessions)
    ) {
      throw httpError(400, '备份数据中没有可恢复的记录');
    }
    const converted = convertLegacyCollections({
      tasks: arrayOf(rawSource, 'tasks'),
      goals: arrayOf(rawSource, 'goals'),
      subtasks: arrayOf(rawSource, 'subtasks'),
      memos: arrayOf(rawSource, 'memos'),
    });
    const source = { ...rawSource, tasks: converted.tasks, memos: converted.memos, goals: [], subtasks: [] };
    const nowStr = nowIso();
    const projectIds = new Set(state.projects.map((item) => item.id));
    const taskIds = new Set(state.tasks.map((item) => item.id));
    const checkinIds = new Set(state.checkins.map((item) => item.id));
    const timeEntryIds = new Set(state.timeEntries.map((item) => item.id));
    const memoIds = new Set(state.memos.map((item) => item.id));
    const sessionIds = new Set(state.sessions.map((item) => item.id));
    const projectMap = new Map();
    const taskMap = new Map();
    const pendingParents = [];
    let added = 0;
    let updated = 0;

    for (const item of arrayOf(source, 'projects')) {
      const incomingId = asInt(item?.id, { min: 1, max: Number.MAX_SAFE_INTEGER, fallback: 0 });
      const name = asText(item?.name, { max: 60 }).trim();
      if (!incomingId || !name) continue;
      const createdAt = isoOrNull(item?.createdAt) || nowStr;
      const existing = state.projects.find((row) => row.id === incomingId);
      if (existing && existing.createdAt === createdAt) {
        projectMap.set(incomingId, existing.id);
        continue;
      }
      const same = state.projects.find((row) => row.createdAt === createdAt && row.name === name);
      if (same) {
        projectMap.set(incomingId, same.id);
        continue;
      }
      const id = allocateId(projectIds, incomingId);
      state.projects.push({
        id,
        name,
        color: /^#[0-9a-fA-F]{6}$/.test(String(item?.color || '')) ? item.color : '#ef5b4c',
        createdAt,
      });
      projectMap.set(incomingId, id);
      added += 1;
    }

    for (const item of arrayOf(source, 'tasks')) {
      const incomingId = asInt(item?.id, { min: 1, max: Number.MAX_SAFE_INTEGER, fallback: 0 });
      const title = asText(item?.title, { max: 300 }).trim();
      if (!incomingId || !title) continue;
      const createdAt = isoOrNull(item?.createdAt) || nowStr;
      const updatedAt = isoOrNull(item?.updatedAt) || createdAt;
      const rawProjectId = asInt(item?.projectId, { min: 1, max: Number.MAX_SAFE_INTEGER, fallback: 0 });
      const projectId = projectMap.has(rawProjectId)
        ? projectMap.get(rawProjectId)
        : state.projects.some((row) => row.id === rawProjectId)
          ? rawProjectId
          : null;
      const status = item?.status === 'done' ? 'done' : 'open';
      const type = item?.taskType === 'daily' ? 'daily' : 'single';
      const dueDate = DATE_RE.test(String(item?.dueDate || '')) ? item.dueDate : null;
      const startDate = DATE_RE.test(String(item?.startDate || '')) ? item.startDate : createdAt.slice(0, 10);
      const finalStartDate = dueDate && startDate > dueDate ? dueDate : startDate;
      const fields = {
        projectId,
        parentId: null,
        title,
        notes: asText(item?.notes, { max: 20000 }),
        priority: asInt(item?.priority, { min: 0, max: 3, fallback: 0 }),
        status,
        taskType: type,
        startDate: finalStartDate,
        dueDate,
        estimateMinutes: asInt(item?.estimateMinutes, { min: 0, max: 100000, fallback: 0 }),
        completedAt: status === 'done' && type === 'single' ? isoOrNull(item?.completedAt) || nowStr : null,
        createdAt,
        updatedAt,
      };

      let mappedId = 0;
      const existing = state.tasks.find((row) => row.id === incomingId);
      if (existing && existing.createdAt === createdAt) {
        if (updatedAt > existing.updatedAt) {
          Object.assign(existing, fields);
          updated += 1;
        }
        mappedId = existing.id;
        taskMap.set(incomingId, existing.id);
      } else {
        const same = state.tasks.find((row) => row.createdAt === createdAt && row.title === title);
        if (same) {
          if (updatedAt > same.updatedAt) {
            Object.assign(same, fields);
            updated += 1;
          }
          mappedId = same.id;
          taskMap.set(incomingId, same.id);
        } else {
          const id = allocateId(taskIds, incomingId);
          state.tasks.push({ id, ...fields });
          mappedId = id;
          taskMap.set(incomingId, id);
          added += 1;
        }
      }
      const rawParentId = asInt(item?.parentId, { min: 1, max: Number.MAX_SAFE_INTEGER, fallback: 0 });
      if (mappedId && rawParentId && rawParentId !== incomingId) {
        pendingParents.push({ childId: mappedId, rawParentId });
      }
    }
    for (const { childId, rawParentId } of pendingParents) {
      const child = state.tasks.find((row) => row.id === childId);
      if (!child) continue;
      const parentMappedId =
        taskMap.get(rawParentId) ||
        (state.tasks.some((row) => row.id === rawParentId) ? rawParentId : 0);
      if (!parentMappedId || parentMappedId === childId) continue;
      const parent = state.tasks.find((row) => row.id === parentMappedId);
      if (!parent || parent.parentId != null) continue;
      child.parentId = parent.id;
      child.taskType = 'single';
      child.startDate = null;
      child.dueDate = null;
      if (child.projectId !== parent.projectId) child.projectId = parent.projectId;
    }

    for (const item of arrayOf(source, 'checkins')) {
      const incomingTaskId = asInt(item?.taskId, { min: 1, max: Number.MAX_SAFE_INTEGER, fallback: 0 });
      const taskId = taskMap.get(incomingTaskId) || (state.tasks.some((row) => row.id === incomingTaskId) ? incomingTaskId : 0);
      const date = DATE_RE.test(String(item?.date || '')) ? item.date : null;
      if (!taskId || !date) continue;
      if (state.checkins.some((row) => row.taskId === taskId && row.date === date)) continue;
      const id = allocateId(checkinIds, item?.id);
      state.checkins.push({ id, taskId, date, createdAt: isoOrNull(item?.createdAt) || nowStr });
      added += 1;
    }

    for (const item of arrayOf(source, 'timeEntries')) {
      const incomingTaskId = asInt(item?.taskId, { min: 1, max: Number.MAX_SAFE_INTEGER, fallback: 0 });
      const taskId = taskMap.get(incomingTaskId) || (state.tasks.some((row) => row.id === incomingTaskId) ? incomingTaskId : 0);
      if (!taskId) continue;
      const minutes = asInt(item?.minutes, { min: 1, max: 1440, fallback: 0 }) || 1;
      const note = asText(item?.note, { max: 200 });
      const createdAt = isoOrNull(item?.createdAt) || nowStr;
      const same = state.timeEntries.find(
        (row) => row.taskId === taskId && row.createdAt === createdAt && row.minutes === minutes && row.note === note
      );
      if (same) continue;
      const id = allocateId(timeEntryIds, item?.id);
      state.timeEntries.push({ id, taskId, minutes, note, createdAt });
      added += 1;
    }

    for (const item of arrayOf(source, 'memos')) {
      const incomingId = asInt(item?.id, { min: 1, max: Number.MAX_SAFE_INTEGER, fallback: 0 });
      const content = asText(item?.content, { max: 50000 }).trim();
      const attachments = sanitizeAttachments(item?.attachments);
      if (!incomingId || (!content && !attachments.length)) continue;
      const createdAt = minuteIso(item?.createdAt) || minuteIso(nowStr);
      const updatedAt = minuteIso(item?.updatedAt) || createdAt;
      const tags = Array.isArray(item?.tags)
        ? item.tags.map((tag) => asText(tag, { max: 32 })).slice(0, 20)
        : extractTags(content);
      // 月度快照里的任务 ID 可能被重新分配，随记的打卡关联要跟着映射。
      const link = memoCheckinFields(item);
      const linkedTaskId = link.checkinTaskId
        ? taskMap.get(link.checkinTaskId) ||
          (state.tasks.some((row) => row.id === link.checkinTaskId) ? link.checkinTaskId : 0)
        : 0;
      const linkedTask = linkedTaskId ? state.tasks.find((row) => row.id === linkedTaskId) : null;
      const linked =
        linkedTask &&
        linkedTask.taskType === 'daily' &&
        link.checkinDate &&
        isDateInTaskRange(linkedTask, link.checkinDate);
      const rawGoalId = asInt(item?.goalId, { min: 1, max: Number.MAX_SAFE_INTEGER, fallback: 0 });
      const goalId = rawGoalId
        ? taskMap.get(rawGoalId) || (state.tasks.some((row) => row.id === rawGoalId) ? rawGoalId : null)
        : null;
      const fields = {
        content,
        tags,
        attachments,
        pinned: Boolean(item?.pinned),
        archived: Boolean(item?.archived),
        checkinTaskId: linked ? linkedTaskId : null,
        checkinDate: linked ? link.checkinDate : null,
        goalId,
        createdAt,
        updatedAt,
      };

      const existing = state.memos.find((row) => row.id === incomingId);
      if (existing && minuteIso(existing.createdAt) === createdAt) {
        if (updatedAt > minuteIso(existing.updatedAt)) {
          Object.assign(existing, fields);
          updated += 1;
        }
        continue;
      }
      const same = state.memos.find(
        (row) => minuteIso(row.createdAt) === createdAt && row.content === content
      );
      if (same) {
        if (updatedAt > minuteIso(same.updatedAt)) {
          Object.assign(same, fields);
          updated += 1;
        }
        continue;
      }
      const id = allocateId(memoIds, incomingId);
      state.memos.push({ id, ...fields });
      added += 1;
    }

    for (const item of arrayOf(source, 'sessions')) {
      const incomingTaskId = asInt(item?.taskId, { min: 1, max: Number.MAX_SAFE_INTEGER, fallback: 0 });
      const taskId = taskMap.get(incomingTaskId) || (state.tasks.some((row) => row.id === incomingTaskId) ? incomingTaskId : null);
      const mode = MODES.includes(item?.mode) ? item.mode : 'focus';
      const durationSeconds = asInt(item?.durationSeconds, { min: 1, max: 86400, fallback: 60 });
      const startedAt = isoOrNull(item?.startedAt) || nowStr;
      const endedAt = isoOrNull(item?.endedAt) || nowStr;
      const completed = item?.completed === false ? false : true;
      const same = state.sessions.find(
        (row) =>
          row.taskId === taskId &&
          row.mode === mode &&
          row.startedAt === startedAt &&
          row.endedAt === endedAt &&
          row.durationSeconds === durationSeconds
      );
      if (same) continue;
      const id = allocateId(sessionIds, item?.id);
      state.sessions.push({ id, taskId, mode, durationSeconds, startedAt, endedAt, completed });
      added += 1;
    }

    // 月度恢复是用户主动操作：恢复出来的记录应重新生效，
    // 不能被同步删除记录再次清掉。给被恢复的记录打上恢复时间，
    // 让它能压过云端较旧的删除墓碑。
    for (const key of SYNC_COLLECTIONS) {
      const deleted = state.sync.deleted[key] || {};
      for (const row of state[key]) {
        if (deleted[String(row.id)]) {
          row.resurrectedAt = nowStr;
          clearDeleted(key, row.id);
        }
      }
    }
    persist();
    return {
      ok: true,
      added,
      updated,
      counts: {
        projects: state.projects.length,
        tasks: state.tasks.length,
        memos: state.memos.length,
        sessions: state.sessions.length,
      },
    };
  }

  function listLocalMonths() {
    const map = new Map();
    for (const memo of state.memos) {
      const month = localMonthOf(memo.createdAt);
      if (!month) continue;
      const row = map.get(month) || { month, memos: 0, attachments: 0 };
      row.memos += 1;
      row.attachments += Array.isArray(memo.attachments) ? memo.attachments.length : 0;
      map.set(month, row);
    }
    return { months: [...map.values()].sort((a, b) => b.month.localeCompare(a.month)) };
  }

  function deleteLocalMonth(body) {
    const month = String(body?.month || '');
    if (!/^\d{4}-\d{2}$/.test(month)) throw httpError(400, '月份格式应为 YYYY-MM');
    const removed = state.memos.filter((memo) => localMonthOf(memo.createdAt) === month);
    if (!removed.length) return { ok: true, deleted: 0, attachmentIds: [] };
    const attachmentIds = new Set();
    for (const memo of removed) {
      markDeleted('memos', memo.id);
      for (const attachment of Array.isArray(memo.attachments) ? memo.attachments : []) {
        if (attachment?.id) attachmentIds.add(attachment.id);
      }
    }
    state.memos = state.memos.filter((memo) => localMonthOf(memo.createdAt) !== month);
    persist();
    return { ok: true, deleted: removed.length, attachmentIds: [...attachmentIds] };
  }

  function doReset() {
    state.sessions = [];
    state.timeEntries = [];
    state.checkins = [];
    state.subtasks = [];
    state.tasks = [];
    state.goals = [];
    state.memos = [];
    state.projects = [];
    // 「清空数据」只恢复本机初始状态，不删除网盘内容，也不向其他设备传播删除。
    state.sync.deleted = emptyDeletedMap();
    state.sync.settingsUpdatedAt = nowIso();
    state.sync.pristine = true;
    clearNotifications();
    timerReminder = null;
    buildSeed();
    return { ok: true, settings: { ...state.settings } };
  }

  /* ------------------------------------------------------------------------ */
  /* 跨设备同步                                                                */
  /* ------------------------------------------------------------------------ */

  function cloneJson(value) {
    try {
      return JSON.parse(JSON.stringify(value));
    } catch (_) {
      return null;
    }
  }

  function normalizeDeleted(raw) {
    const deleted = emptyDeletedMap();
    if (!raw || typeof raw !== 'object') return deleted;
    for (const key of SYNC_COLLECTIONS) {
      const source = raw[key];
      if (!source || typeof source !== 'object') continue;
      for (const [id, at] of Object.entries(source)) {
        if (!/^\d+$/.test(id) || typeof at !== 'string' || !at) continue;
        deleted[key][id] = at;
      }
    }
    return deleted;
  }

  function normalizedSyncRecord(key, row) {
    if (!row || typeof row !== 'object') return null;
    const id = asInt(row.id, { min: 1, max: Number.MAX_SAFE_INTEGER, fallback: 0 });
    if (!id) return null;
    const copy = cloneJson(row);
    if (!copy) return null;
    copy.id = id;
    if (key === 'memos') {
      const memo = normalizeMemoTimes(copy);
      memo.attachments = sanitizeAttachments(copy.attachments);
      memo.tags = Array.isArray(copy.tags)
        ? copy.tags.map((tag) => asText(tag, { max: 32 })).slice(0, 20)
        : extractTags(memo.content);
      const link = memoCheckinFields(copy);
      memo.checkinTaskId = link.checkinTaskId;
      memo.checkinDate = link.checkinDate;
      memo.goalId = memoGoalId(copy);
      return memo;
    }
    if (key === 'goals') {
      const title = asText(copy.title, { max: 300 }).trim();
      if (!title) return null;
      copy.title = title;
      copy.notes = asText(copy.notes, { max: 20000 });
      copy.status = copy.status === 'done' ? 'done' : 'open';
      copy.projectId = asInt(copy.projectId, { min: 1, max: Number.MAX_SAFE_INTEGER, fallback: 0 }) || null;
      copy.parentId = asInt(copy.parentId, { min: 1, max: Number.MAX_SAFE_INTEGER, fallback: 0 }) || null;
      if (copy.parentId === copy.id) copy.parentId = null;
      copy.completedAt = copy.status === 'done' ? isoOrNull(copy.completedAt) || isoOrNull(copy.updatedAt) || nowIso() : null;
      copy.createdAt = isoOrNull(copy.createdAt) || nowIso();
      copy.updatedAt = isoOrNull(copy.updatedAt) || copy.createdAt;
      return copy;
    }
    if (key === 'projects') {
      const name = asText(copy.name, { max: 60 }).trim();
      if (!name) return null;
      copy.name = name;
      copy.color = /^#[0-9a-fA-F]{6}$/.test(String(copy.color || '')) ? copy.color : '#ef5b4c';
      copy.createdAt = isoOrNull(copy.createdAt) || nowIso();
      copy.updatedAt = isoOrNull(copy.updatedAt) || copy.createdAt;
      return copy;
    }
    if (key === 'tasks') {
      const title = asText(copy.title, { max: 300 }).trim();
      if (!title) return null;
      copy.title = title;
      copy.notes = asText(copy.notes, { max: 20000 });
      copy.projectId = asInt(copy.projectId, { min: 1, max: Number.MAX_SAFE_INTEGER, fallback: 0 }) || null;
      copy.parentId = asInt(copy.parentId, { min: 1, max: Number.MAX_SAFE_INTEGER, fallback: 0 }) || null;
      if (copy.parentId === copy.id) copy.parentId = null;
      copy.priority = asInt(copy.priority, { min: 0, max: 3, fallback: 0 });
      copy.status = copy.status === 'done' ? 'done' : 'open';
      copy.taskType = copy.taskType === 'daily' ? 'daily' : 'single';
      copy.startDate = DATE_RE.test(String(copy.startDate || '')) ? copy.startDate : null;
      copy.dueDate = DATE_RE.test(String(copy.dueDate || '')) ? copy.dueDate : null;
      copy.estimateMinutes = asInt(copy.estimateMinutes, { min: 0, max: 100000, fallback: 0 });
      copy.completedAt = copy.status === 'done' && copy.taskType === 'single'
        ? isoOrNull(copy.completedAt) || isoOrNull(copy.updatedAt) || nowIso()
        : null;
      copy.createdAt = isoOrNull(copy.createdAt) || nowIso();
      copy.updatedAt = isoOrNull(copy.updatedAt) || copy.createdAt;
      return copy;
    }
    if (key === 'checkins') {
      const taskId = asInt(copy.taskId, { min: 1, max: Number.MAX_SAFE_INTEGER, fallback: 0 });
      if (!taskId || !DATE_RE.test(String(copy.date || ''))) return null;
      copy.taskId = taskId;
      copy.createdAt = isoOrNull(copy.createdAt) || nowIso();
      return copy;
    }
    if (key === 'subtasks') {
      const taskId = asInt(copy.taskId, { min: 1, max: Number.MAX_SAFE_INTEGER, fallback: 0 });
      const title = asText(copy.title, { max: 300 }).trim();
      if (!taskId || !title) return null;
      copy.taskId = taskId;
      copy.title = title;
      copy.done = Boolean(copy.done);
      copy.createdAt = isoOrNull(copy.createdAt) || nowIso();
      copy.updatedAt = isoOrNull(copy.updatedAt) || copy.createdAt;
      return copy;
    }
    if (key === 'timeEntries') {
      const taskId = asInt(copy.taskId, { min: 1, max: Number.MAX_SAFE_INTEGER, fallback: 0 });
      if (!taskId) return null;
      copy.taskId = taskId;
      copy.minutes = asInt(copy.minutes, { min: 1, max: 1440, fallback: 1 });
      copy.note = asText(copy.note, { max: 200 });
      copy.createdAt = isoOrNull(copy.createdAt) || nowIso();
      return copy;
    }
    if (key === 'sessions') {
      copy.mode = MODES.includes(copy.mode) ? copy.mode : 'focus';
      copy.durationSeconds = asInt(copy.durationSeconds, { min: 1, max: 86400, fallback: 60 });
      copy.startedAt = isoOrNull(copy.startedAt) || nowIso();
      copy.endedAt = isoOrNull(copy.endedAt) || copy.startedAt;
      copy.completed = copy.completed !== false;
      copy.updatedAt = isoOrNull(copy.updatedAt) || copy.endedAt;
      return copy;
    }
    return copy;
  }

  function deletedCount(deleted) {
    let count = 0;
    for (const key of SYNC_COLLECTIONS) count += Object.keys(deleted[key] || {}).length;
    return count;
  }

  function exportSyncState() {
    ensureSyncMeta();
    return {
      app: 'focusbox-sync',
      schema: 1,
      exportedAt: nowIso(),
      deviceId: state.sync.deviceId,
      namespace: state.sync.namespace,
      pristine: state.sync.pristine,
      settingsUpdatedAt: state.sync.settingsUpdatedAt,
      snapshot: buildSnapshot(),
      deleted: state.sync.deleted,
    };
  }

  function hasSnapshotRecords(snapshot) {
    if (!snapshot || typeof snapshot !== 'object') return false;
    for (const key of SYNC_COLLECTIONS) {
      if (Array.isArray(snapshot[key]) && snapshot[key].length) return true;
    }
    return false;
  }

  function adoptSyncState(incoming, source) {
    const rawSnapshot = incoming.snapshot && typeof incoming.snapshot === 'object' ? incoming.snapshot : {};
    const converted = convertLegacyCollections({
      tasks: arrayOf(rawSnapshot, 'tasks'),
      goals: arrayOf(rawSnapshot, 'goals'),
      subtasks: arrayOf(rawSnapshot, 'subtasks'),
      memos: arrayOf(rawSnapshot, 'memos'),
    });
    const snapshot = {
      ...rawSnapshot,
      tasks: converted.tasks,
      memos: converted.memos,
      goals: [],
      subtasks: [],
    };
    const next = {};
    for (const key of SYNC_COLLECTIONS) {
      const rows = Array.isArray(snapshot[key]) ? snapshot[key] : [];
      next[key] = rows.map((row) => normalizedSyncRecord(key, row)).filter(Boolean);
    }
    state.projects = next.projects;
    state.goals = [];
    state.tasks = next.tasks;
    state.checkins = next.checkins;
    state.subtasks = [];
    state.timeEntries = next.timeEntries;
    state.memos = next.memos;
    state.sessions = next.sessions;
    state.settings = normalizeSettings(
      snapshot.settings && typeof snapshot.settings === 'object' ? snapshot.settings : {},
      SETTINGS_DEFAULTS
    );
    state.sync.deleted = normalizeDeleted(incoming.deleted);
    const at = nowIso();
    for (const id of converted.goalIds) markDeleted('goals', id, at);
    for (const id of converted.subtaskIds) markDeleted('subtasks', id, at);
    state.sync.settingsUpdatedAt =
      typeof incoming.settingsUpdatedAt === 'string' ? incoming.settingsUpdatedAt : nowIso();
    state.sync.pristine = !hasSnapshotRecords(snapshot);
    cleanupSyncRelations(false);
    dedupeSeedRecords();
    persist();
    return {
      ok: true,
      adopted: true,
      source,
      changed: true,
      added: snapshotCount(snapshot),
      updated: 0,
      deleted: 0,
      counts: syncCounts(),
    };
  }

  function snapshotCount(snapshot) {
    let count = 0;
    for (const key of SYNC_COLLECTIONS) {
      if (Array.isArray(snapshot?.[key])) count += snapshot[key].length;
    }
    return count;
  }

  function cleanupSyncRelations(markOrphans = true) {
    const projectIds = new Set(state.projects.map((row) => row.id));
    const touchedAt = nowIso();
    for (const task of state.tasks) {
      if (task.projectId != null && !projectIds.has(task.projectId)) {
        task.projectId = null;
        task.updatedAt = touchedAt;
      }
      if (task.parentId === undefined) task.parentId = null;
    }
    // 两级层级修复：父目标必须存在且为一级目标；子目标跟随父目标所属项目。
    for (let guard = 0; guard < state.tasks.length + 2; guard += 1) {
      const byId = new Map(state.tasks.map((row) => [row.id, row]));
      let changed = false;
      for (const task of state.tasks) {
        if (task.parentId == null) continue;
        let nextParent = byId.get(task.parentId) || null;
        if (nextParent && nextParent.id === task.id) nextParent = null;
        const seen = new Set([task.id]);
        while (nextParent && nextParent.parentId != null) {
          if (seen.has(nextParent.id)) {
            nextParent = null;
            break;
          }
          seen.add(nextParent.id);
          const grand = byId.get(nextParent.parentId) || null;
          nextParent = grand && grand.id !== task.id && !seen.has(grand.id) ? grand : null;
        }
        const nextParentId = nextParent ? nextParent.id : null;
        if (nextParentId !== task.parentId) {
          task.parentId = nextParentId;
          task.updatedAt = touchedAt;
          changed = true;
        }
        if (nextParent && task.projectId !== nextParent.projectId) {
          task.projectId = nextParent.projectId;
          task.updatedAt = touchedAt;
          changed = true;
        }
        if (nextParent && task.taskType === 'daily') {
          task.taskType = 'single';
          task.dueDate = null;
          task.updatedAt = touchedAt;
          changed = true;
        }
      }
      if (!changed) break;
    }
    const taskIds = new Set(state.tasks.map((row) => row.id));
    for (const session of state.sessions) {
      if (session.taskId != null && !taskIds.has(session.taskId)) {
        session.taskId = null;
        session.updatedAt = touchedAt;
      }
    }
    for (const memo of state.memos) {
      if (memo.checkinTaskId != null && !taskIds.has(memo.checkinTaskId)) {
        memo.checkinTaskId = null;
        memo.checkinDate = null;
        memo.updatedAt = touchedAt;
      }
      if (memo.goalId != null && !taskIds.has(memo.goalId)) {
        memo.goalId = null;
        memo.updatedAt = touchedAt;
      }
    }
    for (const key of ['checkins', 'subtasks', 'timeEntries']) {
      const keep = [];
      for (const row of state[key]) {
        if (taskIds.has(row.taskId)) keep.push(row);
        else if (markOrphans) markDeleted(key, row.id);
      }
      state[key] = keep;
    }
  }

  // 两台设备各自首次安装时都会生成「工作 / 生活 / 学习」和欢迎随记。
  // 如果新设备在首次同步前先写了内容，同步时会产生两套默认记录。
  // 这里只合并仍带 seed 标记的默认记录，并保留创建时间更早的一套。
  function dedupeSeedRecords() {
    const projectGroups = new Map();
    for (const project of state.projects) {
      if (!project?.seed) continue;
      const key = `${project.name}\u0000${project.color}`;
      const list = projectGroups.get(key) || [];
      list.push(project);
      projectGroups.set(key, list);
    }
    const projectReplacements = new Map();
    for (const list of projectGroups.values()) {
      if (list.length < 2) continue;
      list.sort((a, b) => {
        if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? -1 : 1;
        return a.id - b.id;
      });
      const winner = list[0];
      for (const loser of list.slice(1)) {
        projectReplacements.set(loser.id, winner.id);
        markDeleted('projects', loser.id);
      }
    }
    if (projectReplacements.size) {
      state.projects = state.projects.filter(
        (project) => !projectReplacements.has(project.id)
      );
      const touchedAt = nowIso();
      for (const task of state.tasks) {
        const replacement = projectReplacements.get(task.projectId);
        if (replacement != null) {
          task.projectId = replacement;
          task.updatedAt = touchedAt;
        }
      }
    }

    const memoGroups = new Map();
    for (const memo of state.memos) {
      if (!memo?.seed) continue;
      const key = String(memo.content || '');
      const list = memoGroups.get(key) || [];
      list.push(memo);
      memoGroups.set(key, list);
    }
    const removeMemos = new Set();
    for (const list of memoGroups.values()) {
      if (list.length < 2) continue;
      list.sort((a, b) => {
        if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? -1 : 1;
        return a.id - b.id;
      });
      for (const loser of list.slice(1)) {
        removeMemos.add(loser.id);
        markDeleted('memos', loser.id);
      }
    }
    if (removeMemos.size) {
      state.memos = state.memos.filter((memo) => !removeMemos.has(memo.id));
    }
  }

  function dedupeCheckins() {
    const byKey = new Map();
    const keep = [];
    for (const row of state.checkins) {
      const key = `${row.taskId}:${row.date}`;
      const previous = byKey.get(key);
      if (!previous) {
        byKey.set(key, row);
        keep.push(row);
        continue;
      }
      const rowTime = syncRecordTime('checkins', row);
      const previousTime = syncRecordTime('checkins', previous);
      const winner = rowTime > previousTime ? row : previous;
      const loser = winner === row ? previous : row;
      markDeleted('checkins', loser.id);
      const index = keep.indexOf(loser);
      if (index >= 0) keep[index] = winner;
      byKey.set(key, winner);
    }
    state.checkins = keep;
  }

  function mergeSyncState(incoming) {
    if (!incoming || typeof incoming !== 'object' || Array.isArray(incoming)) {
      throw httpError(400, '同步数据格式错误');
    }
    ensureSyncMeta();
    migrateLegacyState();
    const incomingHasSnapshot = Boolean(incoming.snapshot && typeof incoming.snapshot === 'object');
    const rawSnapshot = incomingHasSnapshot ? incoming.snapshot : incoming;
    const converted = convertLegacyCollections({
      tasks: arrayOf(rawSnapshot, 'tasks'),
      goals: arrayOf(rawSnapshot, 'goals'),
      subtasks: arrayOf(rawSnapshot, 'subtasks'),
      memos: arrayOf(rawSnapshot, 'memos'),
    });
    const snapshot = {
      ...rawSnapshot,
      tasks: converted.tasks,
      memos: converted.memos,
      goals: [],
      subtasks: [],
    };
    if (
      !Array.isArray(snapshot.projects) &&
      !Array.isArray(snapshot.tasks) &&
      !Array.isArray(snapshot.memos) &&
      !Array.isArray(snapshot.sessions)
    ) {
      throw httpError(400, '同步数据中没有可合并的记录');
    }
    const baseDeleted =
      incoming.deleted && typeof incoming.deleted === 'object' && !Array.isArray(incoming.deleted)
        ? incoming.deleted
        : {};
    let effectiveDeleted = baseDeleted;
    if (converted.goalIds.length || converted.subtaskIds.length) {
      const at = nowIso();
      const extra = { ...baseDeleted };
      if (converted.goalIds.length) {
        extra.goals = { ...(extra.goals && typeof extra.goals === 'object' ? extra.goals : {}) };
        for (const id of converted.goalIds) {
          const key = String(id);
          if (!extra.goals[key] || extra.goals[key] < at) extra.goals[key] = at;
        }
      }
      if (converted.subtaskIds.length) {
        extra.subtasks = { ...(extra.subtasks && typeof extra.subtasks === 'object' ? extra.subtasks : {}) };
        for (const id of converted.subtaskIds) {
          const key = String(id);
          if (!extra.subtasks[key] || extra.subtasks[key] < at) extra.subtasks[key] = at;
        }
      }
      effectiveDeleted = extra;
    }
    const normalizedIncoming = incomingHasSnapshot
      ? { ...incoming, snapshot, deleted: effectiveDeleted }
      : { ...incoming, ...snapshot, snapshot, deleted: effectiveDeleted };

    // 首次安装的设备遇到已有的云端同步文件时，整体采用云端数据，
    // 避免本机示例项目被当成新记录合并进去。
    if (state.sync.pristine) {
      return adoptSyncState(normalizedIncoming, 'remote');
    }

    const remoteDeleted = normalizeDeleted(effectiveDeleted);
    let added = 0;
    let updated = 0;
    let deleted = 0;

    // 设置作为单条记录按 last-write-wins 合并；时间戳相同则用稳定 JSON 决胜。
    const localSettingsTime = state.sync.settingsUpdatedAt || '';
    const remoteSettingsTime =
      typeof incoming.settingsUpdatedAt === 'string' ? incoming.settingsUpdatedAt : '';
    if (remoteSettingsTime > localSettingsTime) {
      state.settings = normalizeSettings(
        snapshot.settings && typeof snapshot.settings === 'object' ? snapshot.settings : {},
        SETTINGS_DEFAULTS
      );
      state.sync.settingsUpdatedAt = remoteSettingsTime;
      updated += 1;
    } else if (remoteSettingsTime && remoteSettingsTime === localSettingsTime) {
      const localJson = stableStringify(state.settings);
      const remoteJson = stableStringify(
        normalizeSettings(
          snapshot.settings && typeof snapshot.settings === 'object' ? snapshot.settings : {},
          SETTINGS_DEFAULTS
        )
      );
      if (remoteJson > localJson) {
        state.settings = normalizeSettings(
          snapshot.settings && typeof snapshot.settings === 'object' ? snapshot.settings : {},
          SETTINGS_DEFAULTS
        );
        updated += 1;
      }
    }

    for (const key of SYNC_COLLECTIONS) {
      const localRows = state[key];
      const remoteRows = Array.isArray(snapshot[key]) ? snapshot[key] : [];
      const localMap = new Map();
      for (const row of localRows) {
        if (row && row.id != null) localMap.set(String(row.id), row);
      }
      const remoteMap = new Map();
      for (const row of remoteRows) {
        const normalized = normalizedSyncRecord(key, row);
        if (normalized) remoteMap.set(String(normalized.id), normalized);
      }
      const localDeleted = state.sync.deleted[key] || {};
      const deletedForCollection = remoteDeleted[key] || {};
      const ids = new Set([
        ...localMap.keys(),
        ...remoteMap.keys(),
        ...Object.keys(localDeleted),
        ...Object.keys(deletedForCollection),
      ]);
      const nextRows = [];
      const nextDeleted = { ...localDeleted };

      for (const id of ids) {
        const localRow = localMap.get(id);
        const remoteRow = remoteMap.get(id);
        const localRemovedAt = localDeleted[id] || '';
        const remoteRemovedAt = deletedForCollection[id] || '';
        const localTime = [syncRecordTime(key, localRow), localRemovedAt].sort().pop() || '';
        const remoteTime = [syncRecordTime(key, remoteRow), remoteRemovedAt].sort().pop() || '';

        let remoteWins;
        if (localTime !== remoteTime) {
          remoteWins = remoteTime > localTime;
        } else if (Boolean(localRemovedAt) !== Boolean(remoteRemovedAt)) {
          // 同一时间戳下删除优先，保证两边最终收敛到同一结果。
          remoteWins = Boolean(remoteRemovedAt);
        } else if (localRow && remoteRow) {
          remoteWins = stableStringify(remoteRow) > stableStringify(localRow);
        } else if (localRow || remoteRow) {
          remoteWins = Boolean(remoteRow);
        } else {
          remoteWins = remoteRemovedAt > localRemovedAt;
        }

        if (remoteWins) {
          if (remoteRow) {
            nextRows.push(remoteRow);
            delete nextDeleted[id];
            if (localRow) {
              if (stableStringify(localRow) !== stableStringify(remoteRow)) updated += 1;
            } else {
              added += 1;
            }
          } else if (remoteRemovedAt) {
            nextDeleted[id] = remoteRemovedAt;
            if (localRow) deleted += 1;
          }
        } else if (localRow) {
          nextRows.push(localRow);
          delete nextDeleted[id];
        } else if (localRemovedAt) {
          nextDeleted[id] = localRemovedAt;
          if (remoteRow) deleted += 1;
        }
      }

      state[key] = nextRows;
      state.sync.deleted[key] = nextDeleted;
    }

    cleanupSyncRelations(true);
    dedupeSeedRecords();
    dedupeCheckins();
    pruneDeleted();
    state.sync.pristine = false;
    persist();

    return {
      ok: true,
      adopted: false,
      changed: added + updated + deleted > 0,
      added,
      updated,
      deleted,
      tombstones: deletedCount(state.sync.deleted),
      counts: syncCounts(),
    };
  }

  /* ------------------------------------------------------------------------ */
  /* 路由分派                                                                  */
  /* ------------------------------------------------------------------------ */

  function ok(data, status = 200) {
    return { status, data };
  }
  function notFound() {
    return { status: 404, data: { error: '接口不存在' } };
  }

  function dispatch(m, r, q, b) {
    const a = r[0];
    const s2 = r[1];
    const s3 = r[2];

    if (a === 'health' && r.length === 1 && m === 'GET') return ok(health());

    if (a === 'auth') {
      if (r.length === 2 && s2 === 'status' && m === 'GET') return ok(authStatus());
      if (r.length === 2 && s2 === 'login' && m === 'POST') return ok(authLogin());
      if (r.length === 2 && s2 === 'logout' && m === 'POST') return ok(authLogout());
      return notFound();
    }

    if (a === 'projects') {
      if (r.length === 1 && m === 'GET') return ok(listProjects(q));
      if (r.length === 1 && m === 'POST') return ok(createProject(b), 201);
      if (r.length === 2 && m === 'PATCH') return ok(patchProject(s2, q, b));
      if (r.length === 2 && m === 'DELETE') return ok(deleteProject(s2));
      return notFound();
    }

    if (a === 'goals') {
      if (r.length === 1 && m === 'GET') return ok(listGoals(q));
      if (r.length === 1 && m === 'POST') return ok(createGoal(b), 201);
      if (r.length === 2 && m === 'GET') return ok(getGoal(s2, q));
      if (r.length === 2 && m === 'PATCH') return ok(patchGoal(s2, b));
      if (r.length === 2 && m === 'DELETE') return ok(deleteGoal(s2));
      if (r.length === 3 && s3 === 'toggle' && m === 'POST') return ok(toggleGoal(s2));
      return notFound();
    }

    if (a === 'tasks') {
      if (r.length === 1 && m === 'GET') return ok(listTasks(q));
      if (r.length === 1 && m === 'POST') return ok(createTask(b), 201);
      if (r.length === 2 && m === 'GET') return ok(getTask(s2, q));
      if (r.length === 2 && m === 'PATCH') return ok(patchTask(s2, b));
      if (r.length === 2 && m === 'DELETE') return ok(deleteTask(s2));
      if (r.length === 3) {
        if (s3 === 'toggle' && m === 'POST') return ok(toggleTask(s2, b));
        if (s3 === 'subtasks' && m === 'POST') return ok(addSubtask(s2, b), 201);
        if (s3 === 'time' && m === 'POST') return ok(addTime(s2, b), 201);
        if (s2 === 'subtasks' && m === 'PATCH') return ok(patchSubtask(s3, b));
        if (s2 === 'subtasks' && m === 'DELETE') return ok(deleteSubtask(s3));
        if (s2 === 'time' && m === 'DELETE') return ok(deleteTime(s3));
      }
      return notFound();
    }

    if (a === 'memos') {
      if (r.length === 1 && m === 'GET') return ok(listMemos(q));
      if (r.length === 1 && m === 'POST') return ok(createMemo(b), 201);
      // 服务端只有 GET /tags，没有 GET /:id。
      if (r.length === 2 && s2 === 'tags' && m === 'GET') return ok(memoTags());
      if (r.length === 2 && m === 'PATCH') return ok(patchMemo(s2, b));
      if (r.length === 2 && m === 'DELETE') return ok(deleteMemo(s2));
      return notFound();
    }

    if (a === 'sessions') {
      if (r.length === 1 && m === 'GET') return ok(listSessions(q));
      if (r.length === 1 && m === 'POST') return ok(createSession(b), 201);
      if (r.length === 2 && m === 'DELETE') return ok(deleteSession(s2));
      return notFound();
    }

    if (a === 'stats' && r.length === 1 && m === 'GET') return ok(stats(q));
    if (a === 'badges' && r.length === 1 && m === 'GET') return ok(badges(q));

    if (a === 'settings') {
      if (r.length === 1 && m === 'GET') return ok(getSettings());
      if (r.length === 1 && m === 'PATCH') return ok(patchSettings(b));
      return notFound();
    }

    if (a === 'notifications') {
      if (r.length === 1 && m === 'GET') return ok(listNotifications(q));
      if (r.length === 1 && m === 'DELETE') return ok(clearNotifications());
      if (r.length === 2 && s2 === 'unread-count' && m === 'GET') {
        generateScheduledReminders();
        return ok({ unread: unreadCount() });
      }
      if (r.length === 2 && s2 === 'read-all' && m === 'POST') {
        return ok({ ok: true, unread: markAllRead() });
      }
      if (r.length === 2 && s2 === 'plan' && m === 'GET') return ok(buildReminderPlan(q.days));
      if (r.length === 2 && s2 === 'test' && m === 'POST') return ok(sendTestNotification());
      if (r.length === 3 && s2 === 'pomodoro' && s3 === 'sync') {
        if (m === 'POST') return ok(syncPomodoroReminder(b));
        if (m === 'DELETE') return ok(clearPomodoroReminder());
      }
      if (r.length === 3 && s2 === 'pomodoro' && s3 === 'fire' && m === 'POST') {
        return ok(firePomodoroReminder(b));
      }
      if (r.length === 3 && s3 === 'read' && m === 'POST') return ok(readNotification(s2));
      if (r.length === 2 && m === 'DELETE') return ok(deleteNotification(s2));
      return notFound();
    }

    if (a === 'sync') {
      if (r.length === 2 && s2 === 'export' && m === 'GET') return ok(exportSyncState());
      if (r.length === 2 && s2 === 'merge' && m === 'POST') {
        const incoming = b && typeof b === 'object' && b.state && typeof b.state === 'object' ? b.state : b;
        return ok(mergeSyncState(incoming));
      }
      return notFound();
    }

    if (a === 'data') {
      if (r.length === 2 && s2 === 'export' && m === 'GET') return ok(exportData());
      // 保留导入接口以兼容旧版 JSON 备份；界面已不再提供导出 / 导入入口。
      if (r.length === 2 && s2 === 'import' && m === 'POST') return ok(doImport(b));
      if (r.length === 2 && s2 === 'merge' && m === 'POST') return ok(mergeSnapshot(b));
      if (r.length === 2 && s2 === 'months' && m === 'GET') return ok(listLocalMonths());
      if (r.length === 2 && s2 === 'delete-month' && m === 'POST') return ok(deleteLocalMonth(b));
      if (r.length === 2 && s2 === 'reset' && m === 'POST') return ok(doReset());
      return notFound();
    }

    return notFound();
  }

  /* ------------------------------------------------------------------------ */
  /* 对外接口                                                                  */
  /* ------------------------------------------------------------------------ */

  async function handle({ method, path, query = {}, body = null, headers = {} } = {}) {
    try {
      const m = String(method || 'GET').toUpperCase();
      const pathname = String(path || '/').split('?')[0];
      const segs = pathname.split('/').filter(Boolean);
      if (segs[0] !== 'api') return notFound();
      // query 值统一按 HTTP 语义转成字符串。
      const q = {};
      for (const [key, value] of Object.entries(query || {})) {
        if (value === undefined || value === null) continue;
        q[key] = String(value);
      }
      const b = body === null || body === undefined ? {} : body;
      return dispatch(m, segs.slice(1), q, b);
    } catch (err) {
      if (err instanceof HttpError) return { status: err.status, data: { error: err.message } };
      return { status: 500, data: { error: '本地数据服务内部错误，请稍后重试' } };
    }
  }

  function snapshot() {
    return buildSnapshot();
  }

  function restore(payload) {
    try {
      return doImport(payload);
    } catch (err) {
      return { ok: false, error: err instanceof HttpError ? err.message : '本地数据服务内部错误，请稍后重试' };
    }
  }

  function reset() {
    try {
      return doReset();
    } catch (err) {
      return { ok: false, error: err instanceof HttpError ? err.message : '本地数据服务内部错误，请稍后重试' };
    }
  }

  load();

  return { handle, snapshot, restore, reset };
}
