import { api } from '../api.js';
import { bus } from '../bus.js';
import { icon, LOGO_SVG } from '../icons.js';
import { toast, confirmDialog, switchControl } from '../components.js';
import { applyTheme } from '../theme.js';
import { esc } from '../utils.js';
import { clearMedia } from '../media.js';
import {
  getNotificationStatus,
  openNotificationSettings,
  requestNotificationPermission,
  showSystemNotification,
} from '../native.js';
import { checkForUpdate, installUpdate, updaterAvailable } from '../updater.js';
import {
  getSyncStatus,
  isSyncEnabled,
  setSyncEnabled,
  syncNow,
  syncResultText,
} from '../sync.js';
import {
  loadWebdavConfig,
  saveWebdavConfig,
  testWebdav,
  listCloudMonths,
  listLocalMonths,
  backupCurrentMonth,
  restoreCloudMonth,
  deleteLocalMonth,
  currentMonthKey,
  monthLabel,
} from '../backup.js';

let currentSettings = null;

function lastBackupText(config) {
  if (!config?.lastBackupAt) return '还没有备份过';
  const date = new Date(config.lastBackupAt);
  if (Number.isNaN(date.getTime())) return '还没有备份过';
  return `上次备份：${date.toLocaleString('zh-CN', { hour12: false })}`;
}

function syncStatusLabel() {
  const status = getSyncStatus();
  if (status.lastError) return `上次同步失败：${status.lastError}`;
  if (!status.lastSyncAt) {
    return isSyncEnabled() ? '已启用，等待首次同步' : '未启用自动同步';
  }
  const date = new Date(status.lastSyncAt);
  const time = Number.isNaN(date.getTime())
    ? status.lastSyncAt
    : date.toLocaleString('zh-CN', { hour12: false });
  const detail = status.lastResult ? syncResultText(status.lastResult) : '';
  return `上次同步：${time}${detail ? ` · ${detail}` : ''}`;
}

function localMonthsHtml(months) {
  if (!Array.isArray(months) || !months.length) {
    return '<p class="backup-empty">手机上还没有可以按月删除的随记。</p>';
  }
  return months
    .map(
      (row) => `
      <div class="backup-month-row">
        <div>
          <strong>${esc(monthLabel(row.month))}</strong>
          <span class="hint">${row.memos} 条随记${row.attachments ? ` · ${row.attachments} 个附件` : ''}</span>
        </div>
        <button type="button" class="btn btn-danger-ghost btn-sm" data-delete-month="${esc(row.month)}">删除该月</button>
      </div>`
    )
    .join('');
}

function cloudMonthsHtml(months) {
  if (!Array.isArray(months) || !months.length) {
    return '<p class="backup-empty">云端还没有月度备份。</p>';
  }
  return months
    .map(
      (month) => `
      <div class="backup-month-row">
        <div>
          <strong>${esc(month)}</strong>
          <span class="hint">${esc(monthLabel(month))}云端快照</span>
        </div>
        <button type="button" class="btn btn-soft btn-sm" data-restore-month="${esc(month)}">恢复</button>
      </div>`
    )
    .join('');
}

function themeOption(value, label, description, active) {
  return `
    <button type="button" class="theme-option ${active ? 'active' : ''}" data-theme-choice="${value}">
      <span class="theme-preview preview-${value}">
        <span class="preview-sidebar"></span>
        <span class="preview-card"></span>
      </span>
      <strong>${label}</strong>
      <small>${description}</small>
      ${active ? `<span class="theme-check">${icon('check', 12)}</span>` : ''}
    </button>
  `;
}

export async function render(container) {
  const data = await api.get('/api/settings');
  currentSettings = data.settings;
  let webdav = loadWebdavConfig();
  const localMonths = await listLocalMonths().catch(() => []);
  const thisMonth = currentMonthKey();
  const syncEnabled = isSyncEnabled();

  container.innerHTML = `
    <div class="settings-grid">
      <section class="card settings-card">
        <div class="card-head">
          <div>
            <h3>番茄钟</h3>
            <p>找到适合自己的专注节奏</p>
          </div>
          <span class="settings-icon">${icon('timer', 18)}</span>
        </div>
        <form id="pomodoro-settings" class="form-stack">
          <div class="field-grid">
            <label class="field">
              <span>专注时长（分钟）</span>
              <input class="input" type="number" name="focusMinutes" min="1" max="180" value="${currentSettings.focusMinutes}" />
            </label>
            <label class="field">
              <span>短休息时长（分钟）</span>
              <input class="input" type="number" name="shortBreakMinutes" min="1" max="60" value="${currentSettings.shortBreakMinutes}" />
            </label>
            <label class="field">
              <span>长休息时长（分钟）</span>
              <input class="input" type="number" name="longBreakMinutes" min="1" max="120" value="${currentSettings.longBreakMinutes}" />
            </label>
            <label class="field">
              <span>长休息间隔（个番茄）</span>
              <input class="input" type="number" name="longBreakInterval" min="2" max="8" value="${currentSettings.longBreakInterval}" />
            </label>
            <label class="field">
              <span>每日专注目标（分钟）</span>
              <input class="input" type="number" name="dailyGoalMinutes" min="15" max="720" step="15" value="${currentSettings.dailyGoalMinutes}" />
            </label>
          </div>
          <div class="switch-list">
            ${switchControl('autoStartBreaks', currentSettings.autoStartBreaks, '专注结束后自动开始休息')}
            ${switchControl('autoStartFocus', currentSettings.autoStartFocus, '休息结束后自动开始下一轮专注')}
            ${switchControl('soundEnabled', currentSettings.soundEnabled, '计时结束时播放提示音')}
            ${switchControl('notificationsEnabled', currentSettings.notificationsEnabled, '计时结束时发送系统通知')}
          </div>
          <div class="settings-actions">
            <span class="hint">修改后点击保存，正在进行的计时不会受影响</span>
            <button type="submit" class="btn btn-primary">保存设置</button>
          </div>
        </form>
      </section>

      <section class="card settings-card settings-wide">
        <div class="card-head">
          <div>
            <h3>消息提醒</h3>
            <p>任务到期、每日打卡、每日随记、番茄结束与每日汇总</p>
          </div>
          <span class="settings-icon">${icon('bell', 18)}</span>
        </div>
        <form id="reminder-settings" class="form-stack">
          <div class="switch-list">
            ${switchControl('remindersEnabled', currentSettings.remindersEnabled, '启用每日提醒（Android 系统通知）')}
            ${switchControl('taskRemindersEnabled', currentSettings.taskRemindersEnabled, '任务截止提醒：汇总今天到期和已逾期的任务')}
            ${switchControl('dailyCheckinEnabled', currentSettings.dailyCheckinEnabled, '每日打卡提醒：提醒尚未打卡的每日任务')}
            ${switchControl('dailyDigestEnabled', currentSettings.dailyDigestEnabled, '每日待办汇总：晚间汇总当天进度')}
            ${switchControl('memoReminderEnabled', currentSettings.memoReminderEnabled, '每日随记提醒：当天还没有写随记时提醒')}
            ${switchControl('pomodoroRemindersEnabled', currentSettings.pomodoroRemindersEnabled, '番茄结束提醒：计时结束时推送系统通知')}
          </div>
          <div class="field-grid">
            <label class="field">
              <span>任务截止提醒时间</span>
              <input class="input" type="time" name="taskReminderTime" value="${esc(currentSettings.taskReminderTime)}" />
            </label>
            <label class="field">
              <span>每日打卡提醒时间</span>
              <input class="input" type="time" name="dailyCheckinTime" value="${esc(currentSettings.dailyCheckinTime)}" />
            </label>
            <label class="field">
              <span>每日待办汇总时间</span>
              <input class="input" type="time" name="dailyDigestTime" value="${esc(currentSettings.dailyDigestTime)}" />
            </label>
            <label class="field">
              <span>每日随记提醒时间</span>
              <input class="input" type="time" name="memoReminderTime" value="${esc(currentSettings.memoReminderTime)}" />
            </label>
            <label class="field">
              <span>提醒时区</span>
              <input class="input" type="text" name="reminderTimezone" value="${esc(currentSettings.reminderTimezone)}" placeholder="Asia/Shanghai" />
            </label>
          </div>
          <div class="setting-note">
            <span class="settings-icon small">${icon('info', 16)}</span>
            <p>提醒由 Android 系统通知送达：即使应用退到后台或关闭，也会在设定时间弹出。首次使用需要允许通知权限。</p>
          </div>
          <div class="settings-actions">
            <span class="hint" id="notification-status-text">正在检查系统通知权限…</span>
            <div class="settings-buttons">
              <button type="button" class="btn btn-soft" id="enable-notifications">开启系统通知</button>
              <button type="button" class="btn btn-soft" id="test-notification">发送测试提醒</button>
              <button type="submit" class="btn btn-primary">保存提醒设置</button>
            </div>
          </div>
        </form>
      </section>

      <section class="card settings-card">
        <div class="card-head">
          <div>
            <h3>外观</h3>
            <p>选择你喜欢的界面氛围</p>
          </div>
          <span class="settings-icon">${icon('sun', 18)}</span>
        </div>
        <div class="theme-options" id="theme-options">
          ${themeOption('light', '浅色', '温暖纸感', currentSettings.theme === 'light')}
          ${themeOption('dark', '深色', '沉浸专注', currentSettings.theme === 'dark')}
          ${themeOption('system', '跟随系统', '自动切换', currentSettings.theme === 'system')}
        </div>
        <div class="divider"></div>
        <div class="setting-note">
          <span class="settings-icon small">${icon('info', 16)}</span>
          <p>主题设置保存在本机，离线使用也会保持一致。界面语言为简体中文。</p>
        </div>
      </section>

      <section class="card settings-card settings-wide">
        <div class="card-head">
          <div>
            <h3>网盘备份</h3>
            <p>WebDAV · 每月一个云端快照</p>
          </div>
          <span class="settings-icon">${icon('archive', 18)}</span>
        </div>
        <form id="webdav-form" class="form-stack" autocomplete="off">
          <div class="field-grid">
            <label class="field backup-url-field">
              <span>WebDAV 地址</span>
              <input class="input" type="url" name="url" value="${esc(webdav.url)}" placeholder="https://nas.example.com/dav" />
            </label>
            <label class="field">
              <span>用户名</span>
              <input class="input" type="text" name="username" value="${esc(webdav.username)}" placeholder="没有可留空" />
            </label>
            <label class="field">
              <span>密码</span>
              <input class="input" type="password" name="password" value="${esc(webdav.password)}" placeholder="没有可留空" autocomplete="new-password" />
            </label>
            <label class="field">
              <span>备份目录</span>
              <input class="input" type="text" name="directory" value="${esc(webdav.directory)}" placeholder="FocusBox" />
            </label>
          </div>
          <div class="setting-note">
            <span class="settings-icon small">${icon('info', 16)}</span>
            <p>
              支持 NAS、Nextcloud 等标准 WebDAV 服务；如果使用的网盘提供 WebDAV 入口，也可以直接填写。每月保存到
              <code>备份目录/YYYY-MM/</code>，同月再次备份会覆盖该月；云端副本不会从应用里删除。
              「备份目录」相对于 WebDAV 地址，必须可写入；部分 NAS 只开放共享目录，此时把地址填到共享目录，
              例如地址 <code>http://nas:5005/共享目录</code>、目录 <code>FocusBox</code>。
              账号密码只保存在本机，不会写入云端备份；http 地址仅建议在局域网使用。
            </p>
          </div>
          <div class="settings-actions">
            <span class="hint" id="webdav-status">${esc(lastBackupText(webdav))}</span>
            <div class="settings-buttons">
              <button type="button" class="btn btn-soft" id="webdav-test">测试连接</button>
              <button type="submit" class="btn btn-primary">保存配置</button>
            </div>
          </div>
        </form>

        <div class="divider"></div>
        <div class="data-actions">
          <div class="data-action-row">
            <div>
              <strong>备份到网盘</strong>
              <p>把全部项目、任务、随记、标签、附件与专注记录备份到 ${esc(monthLabel(thisMonth))}。同月再次备份会覆盖该月。</p>
            </div>
            <button type="button" class="btn btn-primary" id="cloud-backup">${icon('upload', 16)}备份到网盘</button>
          </div>
          <div class="data-action-row">
            <div>
              <strong>云端月度备份</strong>
              <p>从网盘按月恢复。恢复采用按记录合并，手机已有的新数据不会被删除，也不会产生重复记录。</p>
            </div>
            <button type="button" class="btn btn-soft" id="cloud-refresh">${icon('refresh', 16)}刷新月份</button>
          </div>
        </div>
        <div class="backup-months" id="cloud-months">
          <p class="backup-empty">保存配置后点击「刷新月份」读取云端备份。</p>
        </div>
        <p class="backup-status" id="backup-status"></p>

        <div class="divider"></div>
        <div class="sync-block">
          <div class="data-action-row">
            <div>
              <strong>跨设备同步</strong>
              <p>手机和电脑使用同一个 WebDAV 目录自动同步全部记录与附件。电脑端需先运行桌面服务，再用浏览器打开本页面。</p>
            </div>
            <label class="switch-row sync-switch">
              <span class="switch-label">自动同步</span>
              <input type="checkbox" id="sync-enabled" ${syncEnabled ? 'checked' : ''} />
              <span class="switch" aria-hidden="true"></span>
            </label>
          </div>
          <div class="data-action-row">
            <div>
              <strong>立即同步</strong>
              <p id="sync-status">${esc(syncStatusLabel())}</p>
            </div>
            <button type="button" class="btn btn-soft" id="sync-now">${icon('refresh', 16)}立即同步</button>
          </div>
          <div class="setting-note">
            <span class="settings-icon small">${icon('info', 16)}</span>
            <p>
              同步按记录合并：两端修改同一条内容时，以最后修改时间为准；删除也会同步到其他设备。
              附件只在需要时传输，并始终保留原始文件。电脑端在项目目录运行
              <code>npm run desktop</code>，再打开终端提示的地址即可。
            </p>
          </div>
        </div>
      </section>

      <section class="card settings-card settings-wide">
        <div class="card-head">
          <div>
            <h3>本机数据</h3>
            <p>按月清理本机随记，云端备份不受影响</p>
          </div>
          <span class="settings-icon">${icon('trash', 18)}</span>
        </div>
        <div class="backup-months" id="local-months">${localMonthsHtml(localMonths)}</div>
        <div class="divider"></div>
        <div class="data-actions">
          <div class="data-action-row danger-row">
            <div>
              <strong>恢复初始状态</strong>
              <p>删除手机上全部任务、随记、附件与专注记录，并恢复默认示例内容。云端备份不受影响。</p>
            </div>
            <button type="button" class="btn btn-danger-ghost" data-action="reset">${icon('trash', 16)}清空数据</button>
          </div>
        </div>
        <div class="setting-note">
          <span class="settings-icon small">${icon('info', 16)}</span>
          <p>删除某个月的随记只会清理手机本地记录和对应附件；需要时可以从网盘对应月份重新恢复。</p>
        </div>
      </section>

      <section class="card settings-card about-card">
        <div class="about-head">
          <span class="about-logo">${LOGO_SVG}</span>
          <div>
            <h3>专注盒子</h3>
            <p>版本 v1.8.1 · 简体中文</p>
          </div>
        </div>
        <p class="about-desc">
          一个把随记、番茄钟与任务清单放在一起的本地效率工具。从记下想法，到专注完成，再到回顾积累，所有数据都掌握在你自己手里。
        </p>
        <div class="about-tags">
          <span class="tag">随记</span>
          <span class="tag">番茄钟</span>
          <span class="tag">任务管理</span>
          <span class="tag">时间统计</span>
          <span class="tag">本地优先</span>
        </div>
        <div class="divider"></div>
        <div class="about-links">
          <div>
            <strong>功能参考</strong>
            <p>
              <a href="https://github.com/Splode/pomotroid" target="_blank" rel="noopener noreferrer">Pomotroid</a>
              <span class="dot-sep">·</span>
              <a href="https://github.com/usememos/memos" target="_blank" rel="noopener noreferrer">Memos</a>
              <span class="dot-sep">·</span>
              <a href="https://github.com/super-productivity/super-productivity" target="_blank" rel="noopener noreferrer">Super Productivity</a>
            </p>
          </div>
          <div>
            <strong>技术栈</strong>
            <p>Android 离线应用 + 原生 WebView，数据保存在本机，通过 WebDAV 备份到网盘或 NAS。</p>
          </div>
        </div>
        <div class="divider"></div>
        <div class="data-actions" id="update-section">
          <div class="data-action-row">
            <div>
              <strong>应用更新</strong>
              <p id="update-status">可从 GitHub 直接下载新版本并覆盖安装，本机数据不会丢失。</p>
            </div>
            <button type="button" class="btn btn-soft" id="check-update">检查更新</button>
          </div>
        </div>
        <p class="about-foot">本项目为学习与自用目的实现，遵循 MIT 许可证。向上述优秀开源项目致敬。</p>
      </section>
    </div>
  `;

  const pomodoroForm = container.querySelector('#pomodoro-settings');
  pomodoroForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const patch = {
      focusMinutes: Number(form.elements.focusMinutes.value),
      shortBreakMinutes: Number(form.elements.shortBreakMinutes.value),
      longBreakMinutes: Number(form.elements.longBreakMinutes.value),
      longBreakInterval: Number(form.elements.longBreakInterval.value),
      dailyGoalMinutes: Number(form.elements.dailyGoalMinutes.value),
      autoStartBreaks: form.elements.autoStartBreaks.checked,
      autoStartFocus: form.elements.autoStartFocus.checked,
      soundEnabled: form.elements.soundEnabled.checked,
      notificationsEnabled: form.elements.notificationsEnabled.checked,
    };
    const button = form.querySelector('[type="submit"]');
    button.disabled = true;
    try {
      const result = await api.patch('/api/settings', patch);
      currentSettings = result.settings;
      bus.emit('settings-changed', result.settings);
      toast('设置已保存', 'success');
      if (patch.notificationsEnabled && typeof Notification !== 'undefined' && Notification.permission === 'default') {
        Notification.requestPermission().catch(() => {});
      }
      form.elements.focusMinutes.value = currentSettings.focusMinutes;
      form.elements.shortBreakMinutes.value = currentSettings.shortBreakMinutes;
      form.elements.longBreakMinutes.value = currentSettings.longBreakMinutes;
      form.elements.longBreakInterval.value = currentSettings.longBreakInterval;
      form.elements.dailyGoalMinutes.value = currentSettings.dailyGoalMinutes;
    } catch (error) {
      toast(error.message, 'error');
    } finally {
      button.disabled = false;
    }
  });

  const reminderForm = container.querySelector('#reminder-settings');
  reminderForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const timePattern = /^([01]\d|2[0-3]):[0-5]\d$/;
    for (const name of ['taskReminderTime', 'dailyCheckinTime', 'dailyDigestTime', 'memoReminderTime']) {
      if (!timePattern.test(form.elements[name].value)) {
        toast('请填写有效的提醒时间', 'error');
        form.elements[name].focus();
        return;
      }
    }
    const timezone = form.elements.reminderTimezone.value.trim() || 'Asia/Shanghai';
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: timezone });
    } catch (_) {
      toast('提醒时区无效，请填写 IANA 时区，例如 Asia/Shanghai', 'error');
      form.elements.reminderTimezone.focus();
      return;
    }

    const patch = {
      remindersEnabled: form.elements.remindersEnabled.checked,
      taskRemindersEnabled: form.elements.taskRemindersEnabled.checked,
      dailyCheckinEnabled: form.elements.dailyCheckinEnabled.checked,
      dailyDigestEnabled: form.elements.dailyDigestEnabled.checked,
      memoReminderEnabled: form.elements.memoReminderEnabled.checked,
      pomodoroRemindersEnabled: form.elements.pomodoroRemindersEnabled.checked,
      taskReminderTime: form.elements.taskReminderTime.value,
      dailyCheckinTime: form.elements.dailyCheckinTime.value,
      dailyDigestTime: form.elements.dailyDigestTime.value,
      memoReminderTime: form.elements.memoReminderTime.value,
      reminderTimezone: timezone,
    };
    const button = form.querySelector('[type="submit"]');
    button.disabled = true;
    try {
      const result = await api.patch('/api/settings', patch);
      currentSettings = result.settings;
      bus.emit('settings-changed', result.settings);
      toast('提醒设置已保存', 'success');
    } catch (error) {
      toast(error.message, 'error');
    } finally {
      button.disabled = false;
    }
  });

  const notificationStatusText = container.querySelector('#notification-status-text');
  const enableNotificationsButton = container.querySelector('#enable-notifications');

  function renderNotificationStatus() {
    if (!notificationStatusText || !document.body.contains(notificationStatusText)) return;
    const status = getNotificationStatus();
    if (!status) {
      notificationStatusText.textContent = '系统通知仅在 Android 应用内可用';
      if (enableNotificationsButton) enableNotificationsButton.hidden = true;
      return;
    }
    if (enableNotificationsButton) enableNotificationsButton.hidden = Boolean(status.notifications);
    const exact = status.exactAlarms !== false;
    notificationStatusText.textContent = status.notifications
      ? `系统通知已开启 · 关闭应用后仍会按时提醒${exact ? '' : '（系统限制了精确闹钟，提醒可能稍有延后）'}`
      : '系统通知权限未开启，提醒无法显示在通知栏';
  }

  renderNotificationStatus();
  enableNotificationsButton?.addEventListener('click', async () => {
    enableNotificationsButton.disabled = true;
    const granted = await requestNotificationPermission();
    enableNotificationsButton.disabled = false;
    renderNotificationStatus();
    if (granted) {
      toast('系统通知已开启', 'success', 3200);
    } else {
      openNotificationSettings();
      toast('请在系统设置中允许专注盒子发送通知', 'error', 4200);
    }
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') renderNotificationStatus();
  });

  container.querySelector('#test-notification').addEventListener('click', async (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    try {
      let status = getNotificationStatus();
      if (status && !status.notifications) {
        await requestNotificationPermission();
        status = getNotificationStatus();
        renderNotificationStatus();
      }
      await api.post('/api/notifications/test');
      const delivered =
        Boolean(status && status.notifications) &&
        showSystemNotification(
          `test-${Date.now()}`,
          '测试提醒',
          '如果你看到这条通知，说明系统提醒已经配置成功。',
          '#/settings'
        );
      bus.emit('notifications-refresh', { announce: false });
      toast(
        delivered ? '测试通知已发送，请查看系统通知栏' : '测试提醒已写入应用内消息',
        delivered ? 'success' : 'info',
        4200
      );
    } catch (error) {
      toast(error.message, 'error');
    } finally {
      button.disabled = false;
    }
  });

  container.querySelector('#theme-options').addEventListener('click', async (event) => {
    const option = event.target.closest('[data-theme-choice]');
    if (!option) return;
    const theme = option.dataset.themeChoice;
    applyTheme(theme);
    container.querySelectorAll('[data-theme-choice]').forEach((item) => {
      const active = item === option;
      item.classList.toggle('active', active);
      item.querySelector('.theme-check')?.remove();
      if (active) {
        const check = document.createElement('span');
        check.className = 'theme-check';
        check.innerHTML = icon('check', 12);
        item.appendChild(check);
      }
    });
    try {
      const result = await api.patch('/api/settings', { theme });
      currentSettings = result.settings;
      bus.emit('settings-changed', result.settings);
      toast('主题已切换', 'success', 1600);
    } catch (error) {
      toast(error.message, 'error');
    }
  });

  const updateStatus = container.querySelector('#update-status');
  const checkUpdateButton = container.querySelector('#check-update');
  let pendingUpdate = null;

  function setUpdateStatus(message) {
    if (updateStatus) updateStatus.textContent = message;
  }

  if (!updaterAvailable()) {
    if (checkUpdateButton) checkUpdateButton.hidden = true;
    setUpdateStatus('应用内更新仅在 Android 安装包中可用，当前版本为 v1.8.1。');
  } else {
    checkUpdateButton.addEventListener('click', async () => {
      if (pendingUpdate) {
        const target = pendingUpdate;
        checkUpdateButton.disabled = true;
        checkUpdateButton.textContent = '下载中…';
        setUpdateStatus('正在下载更新安装包…');
        const result = await installUpdate(target.url, target.latestVersion, {
          onProgress(progress) {
            const percent = Number(progress?.percent);
            setUpdateStatus(
              percent >= 0 ? `正在下载更新… ${percent}%` : '正在下载更新…'
            );
          },
        });
        checkUpdateButton.disabled = false;
        if (result.ok) {
          pendingUpdate = null;
          checkUpdateButton.textContent = '检查更新';
          setUpdateStatus('安装包已下载，请在系统安装器中确认覆盖安装。');
        } else if (result.needsPermission) {
          checkUpdateButton.textContent = '下载并安装';
          setUpdateStatus(result.error || '请允许安装未知应用后重试。');
        } else {
          checkUpdateButton.textContent = '下载并安装';
          setUpdateStatus(`更新失败：${result.error || '请稍后重试'}`);
        }
        return;
      }

      checkUpdateButton.disabled = true;
      checkUpdateButton.textContent = '检查中…';
      setUpdateStatus('正在从 GitHub 检查最新版本…');
      const result = await checkForUpdate();
      checkUpdateButton.disabled = false;
      checkUpdateButton.textContent = '检查更新';
      if (!result.ok) {
        setUpdateStatus(`检查更新失败：${result.error || '网络不可用'}`);
        return;
      }
      if (!result.available) {
        setUpdateStatus(`已是最新版本 v${result.currentVersion || '1.8.1'}。`);
        return;
      }
      pendingUpdate = result;
      checkUpdateButton.textContent = '下载并安装';
      const size = Number(result.size) > 0 ? ` · ${(Number(result.size) / 1024 / 1024).toFixed(1)} MB` : '';
      setUpdateStatus(`发现新版本 v${result.latestVersion}（当前 v${result.currentVersion}）${size}。`);
    });
  }

  const webdavForm = container.querySelector('#webdav-form');
  const backupStatus = container.querySelector('#backup-status');
  const webdavStatus = container.querySelector('#webdav-status');
  const cloudMonthsBox = container.querySelector('#cloud-months');
  const localMonthsBox = container.querySelector('#local-months');

  function readWebdavForm() {
    const form = webdavForm;
    return {
      url: form.elements.url.value.trim(),
      username: form.elements.username.value,
      password: form.elements.password.value,
      directory: form.elements.directory.value.trim() || 'FocusBox',
      lastBackupAt: webdav.lastBackupAt,
      lastSyncAt: webdav.lastSyncAt,
    };
  }

  function setBackupStatus(message, error = false) {
    if (!backupStatus) return;
    backupStatus.textContent = message || '';
    backupStatus.classList.toggle('error', Boolean(error));
  }

  function setWebdavStatus(message, error = false) {
    if (!webdavStatus) return;
    webdavStatus.textContent = message || '';
    webdavStatus.classList.toggle('error', Boolean(error));
  }

  function setBusy(button, busy, busyLabel = '处理中…') {
    if (!button) return;
    if (busy) {
      if (!button.dataset.idleHtml) button.dataset.idleHtml = button.innerHTML;
      button.disabled = true;
      button.textContent = busyLabel;
    } else {
      button.disabled = false;
      if (button.dataset.idleHtml) {
        button.innerHTML = button.dataset.idleHtml;
        delete button.dataset.idleHtml;
      }
    }
  }

  function progressMessage(progress) {
    if (!progress) return '处理中…';
    if (progress.phase === 'media' && progress.total) {
      const percent = progress.percent ? ` · ${progress.percent}%` : '';
      return `${progress.message}（${progress.current}/${progress.total}）${percent}`;
    }
    return progress.message || '处理中…';
  }

  function renderCloudMonths(months) {
    if (!cloudMonthsBox) return;
    cloudMonthsBox.innerHTML = cloudMonthsHtml(months);
  }

  async function refreshCloudMonths({ silent = false } = {}) {
    const refreshButton = container.querySelector('#cloud-refresh');
    if (!cloudMonthsBox) return;
    cloudMonthsBox.innerHTML = '<p class="backup-empty">正在读取云端月度备份…</p>';
    const config = readWebdavForm();
    if (!config.url) {
      cloudMonthsBox.innerHTML = '<p class="backup-empty">请先填写 WebDAV 地址。</p>';
      return;
    }
    try {
      const months = await listCloudMonths(config);
      renderCloudMonths(months);
      if (!silent) {
        setBackupStatus(months.length ? `云端共有 ${months.length} 个月的备份。` : '云端还没有月度备份。');
      }
    } catch (error) {
      cloudMonthsBox.innerHTML = `<p class="backup-empty error">${esc(error.message)}</p>`;
      if (!silent) setBackupStatus(error.message, true);
    } finally {
      if (refreshButton) setBusy(refreshButton, false);
    }
  }

  webdavForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const config = readWebdavForm();
    if (!config.url) {
      toast('请填写 WebDAV 地址', 'error');
      webdavForm.elements.url.focus();
      return;
    }
    if (!/^https?:\/\//i.test(config.url)) {
      toast('WebDAV 地址需要以 http:// 或 https:// 开头', 'error');
      webdavForm.elements.url.focus();
      return;
    }
    webdav = saveWebdavConfig(config);
    setWebdavStatus(lastBackupText(webdav));
    toast('网盘配置已保存（仅保存在本机）', 'success');
    if (isSyncEnabled()) bus.emit('sync-request');
  });

  container.querySelector('#webdav-test').addEventListener('click', async (event) => {
    const button = event.currentTarget;
    const config = readWebdavForm();
    setBusy(button, true, '连接中…');
    setWebdavStatus('正在连接 WebDAV…');
    try {
      await testWebdav(config);
      webdav = loadWebdavConfig();
      setWebdavStatus('连接成功，配置已保存到本机');
      toast('WebDAV 连接成功', 'success');
    } catch (error) {
      setWebdavStatus(error.message, true);
      toast(error.message, 'error', 5000);
    } finally {
      setBusy(button, false);
    }
  });

  const syncEnabledInput = container.querySelector('#sync-enabled');
  const syncNowButton = container.querySelector('#sync-now');
  const syncStatusLine = container.querySelector('#sync-status');

  function updateSyncStatus(message, error = false) {
    if (!syncStatusLine) return;
    syncStatusLine.textContent = message || syncStatusLabel();
    syncStatusLine.classList.toggle('error', Boolean(error));
  }

  syncEnabledInput?.addEventListener('change', () => {
    const enabled = syncEnabledInput.checked;
    setSyncEnabled(enabled);
    if (enabled && !readWebdavForm().url) {
      toast('请先填写 WebDAV 地址并保存配置', 'error');
    }
    updateSyncStatus();
  });

  syncNowButton?.addEventListener('click', async (event) => {
    const button = event.currentTarget;
    const config = readWebdavForm();
    if (!config.url) {
      toast('请先填写 WebDAV 地址', 'error');
      webdavForm.elements.url.focus();
      return;
    }
    // 立即同步前先把表单里的地址写入本机，避免用户改了地址却没点保存。
    webdav = saveWebdavConfig(config);
    setBusy(button, true, '同步中…');
    updateSyncStatus('准备同步…');
    try {
      const result = await syncNow({
        manual: true,
        onProgress(progress) {
          updateSyncStatus(progress?.message || '同步中…');
        },
      });
      webdav = loadWebdavConfig();
      setWebdavStatus(lastBackupText(webdav));
      updateSyncStatus();
      toast(`同步完成：${syncResultText(result)}`, 'success', 5000);
      await refreshCloudMonths({ silent: true });
      bus.emit('badges-refresh');
    } catch (error) {
      updateSyncStatus(error.message, true);
      toast(error.message, 'error', 5000);
    } finally {
      setBusy(button, false);
    }
  });

  const offSyncStatus = bus.on('sync-status', () => {
    if (container.isConnected) updateSyncStatus();
  });

  container.querySelector('#cloud-backup').addEventListener('click', async (event) => {
    const button = event.currentTarget;
    const config = readWebdavForm();
    if (!config.url) {
      toast('请先填写 WebDAV 地址', 'error');
      webdavForm.elements.url.focus();
      return;
    }
    setBusy(button, true, '备份中…');
    setBackupStatus('准备备份…');
    try {
      const result = await backupCurrentMonth(config, (progress) => {
        setBackupStatus(progressMessage(progress));
      });
      webdav = loadWebdavConfig();
      setWebdavStatus(lastBackupText(webdav));
      const parts = [`已备份 ${result.month}：${result.memos} 条随记、${result.media} 个媒体`];
      if (result.uploaded) parts.push(`新上传 ${result.uploaded} 个`);
      if (result.skipped) parts.push(`已存在 ${result.skipped} 个`);
      if (result.missing) parts.push(`本机缺失 ${result.missing} 个`);
      setBackupStatus(parts.join('，'));
      toast(parts.join('，'), result.missing ? 'error' : 'success', 5000);
      await refreshCloudMonths({ silent: true });
    } catch (error) {
      setBackupStatus(error.message, true);
      toast(error.message, 'error', 5000);
    } finally {
      setBusy(button, false);
    }
  });

  container.querySelector('#cloud-refresh').addEventListener('click', async (event) => {
    setBusy(event.currentTarget, true, '读取中…');
    setBackupStatus('正在读取云端月度备份…');
    await refreshCloudMonths();
  });

  cloudMonthsBox.addEventListener('click', async (event) => {
    const button = event.target.closest('[data-restore-month]');
    if (!button) return;
    const month = button.dataset.restoreMonth;
    const confirmed = await confirmDialog({
      title: `恢复 ${monthLabel(month)}`,
      message: '会从网盘读取该月快照，并按记录合并到手机。手机上已有的较新数据会保留，不会产生重复记录。继续吗？',
      confirmText: '开始恢复',
    });
    if (!confirmed) return;

    const config = readWebdavForm();
    if (!config.url) {
      toast('请先填写 WebDAV 地址', 'error');
      return;
    }
    setBusy(button, true, '恢复中…');
    setBackupStatus('准备恢复…');
    try {
      const result = await restoreCloudMonth(config, month, (progress) => {
        setBackupStatus(progressMessage(progress));
      });
      const parts = [`恢复完成：新增 ${result.added || 0} 条，更新 ${result.updated || 0} 条`];
      if (result.restoredMedia) parts.push(`恢复 ${result.restoredMedia} 个媒体`);
      if (result.skippedMedia) parts.push(`已存在 ${result.skippedMedia} 个媒体`);
      if (result.missingMedia) parts.push(`缺失 ${result.missingMedia} 个媒体`);
      setBackupStatus(parts.join('，'));
      toast(parts.join('，'), result.missingMedia ? 'error' : 'success', 5200);
      setTimeout(() => location.reload(), 1400);
    } catch (error) {
      setBackupStatus(error.message, true);
      toast(error.message, 'error', 5200);
    } finally {
      setBusy(button, false);
    }
  });

  localMonthsBox.addEventListener('click', async (event) => {
    const button = event.target.closest('[data-delete-month]');
    if (!button) return;
    const month = button.dataset.deleteMonth;
    const confirmed = await confirmDialog({
      title: `删除 ${monthLabel(month)} 的随记`,
      message:
        '只删除手机本地这个月的随记和对应附件；任务、专注记录、其他月份以及网盘备份都不会受影响。确定删除吗？',
      confirmText: '删除该月',
      danger: true,
    });
    if (!confirmed) return;
    setBusy(button, true, '删除中…');
    try {
      const result = await deleteLocalMonth(month);
      toast(`已删除 ${monthLabel(month)} 的 ${result.deleted || 0} 条随记`, 'success', 3200);
      setTimeout(() => location.reload(), 900);
    } catch (error) {
      toast(error.message, 'error', 4200);
      setBusy(button, false);
    }
  });

  container.querySelector('[data-action="reset"]').addEventListener('click', async () => {
    const confirmed = await confirmDialog({
      title: '恢复初始状态',
      message: '这会删除全部任务、随记、专注记录和设置，并恢复默认的示例内容。此操作无法撤销，请确认已完成备份。',
      confirmText: '清空并恢复',
      danger: true,
    });
    if (!confirmed) return;
    try {
      await api.post('/api/data/reset');
      await clearMedia();
      toast('已恢复初始状态，正在重新加载…', 'success', 2500);
      setTimeout(() => location.reload(), 900);
    } catch (error) {
      toast(error.message, 'error');
    }
  });

  return () => {
    offSyncStatus();
  };
}
