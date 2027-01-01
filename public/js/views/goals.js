import { api, withQuery } from '../api.js';
import { bus } from '../bus.js';
import { icon } from '../icons.js';
import { openModal, openDrawer, confirmDialog, toast, emptyState } from '../components.js';
import { setTask as setTimerTask } from '../timer.js';
import { renderMarkdown } from '../markdown.js';
import {
  esc,
  todayStr,
  formatDateCN,
  formatFocus,
  formatMinutes,
  formatDateTime,
  dateBadge,
  isDailyTask,
  isTaskOnDate,
  isTaskOpen,
  isTaskOverdue,
  priorityMeta,
  relativeTime,
  debounce,
} from '../utils.js';

const PRIORITIES = [
  { value: 0, label: '无' },
  { value: 1, label: '低' },
  { value: 2, label: '中' },
  { value: 3, label: '高' },
];

const DRAFT_FIELDS = ['title', 'projectId', 'startDate', 'dueDate', 'estimateMinutes', 'notes'];
const CHILD_DRAFT_FIELDS = ['title', 'notes'];
const WEEKDAY_LABELS = ['一', '二', '三', '四', '五', '六', '日'];

function checkinDateInRange(task, date) {
  if (!date) return false;
  const today = todayStr();
  const start = task.startDate || (task.createdAt ? task.createdAt.slice(0, 10) : today);
  const end = task.dueDate || today;
  return date >= start && date <= end;
}

function initialCheckinDate(task, checkinDates, preferred) {
  const dates = Array.isArray(checkinDates) ? checkinDates : [];
  const today = todayStr();
  const start = task.startDate || (task.createdAt ? task.createdAt.slice(0, 10) : today);
  const end = task.dueDate || today;
  if (preferred && preferred >= start && preferred <= end) return preferred;
  if (today >= start && today <= end) return today;
  const sorted = dates.slice().sort();
  if (sorted.length) {
    const last = sorted[sorted.length - 1];
    if (last >= start && last <= end) return last;
    const first = sorted[0];
    if (first >= start && first <= end) return first;
  }
  return end < start ? start : end;
}

function checkinCalendarHtml(task, checkinDates, { selectedDate = '', memoDates = new Set() } = {}) {
  const checked = new Set(checkinDates || []);
  const today = todayStr();
  const start = task.startDate || (task.createdAt ? task.createdAt.slice(0, 10) : today);
  const end = task.dueDate || today;
  if (!start || !end || end < start) {
    return `<p class="muted small">设置开始和结束日期后，这里会显示打卡日历。</p>`;
  }

  const [startYear, startMonth] = start.split('-').map(Number);
  const [endYear, endMonth] = end.split('-').map(Number);
  let year = startYear;
  let month = startMonth;
  let guard = 0;
  const months = [];

  while ((year < endYear || (year === endYear && month <= endMonth)) && guard < 60) {
    const monthKey = `${year}-${String(month).padStart(2, '0')}`;
    const first = new Date(year, month - 1, 1);
    const daysInMonth = new Date(year, month, 0).getDate();
    const leading = (first.getDay() + 6) % 7;
    let cells = '';
    for (let index = 0; index < leading; index += 1) {
      cells += `<span class="checkin-cell empty" aria-hidden="true"></span>`;
    }
    for (let day = 1; day <= daysInMonth; day += 1) {
      const date = `${monthKey}-${String(day).padStart(2, '0')}`;
      if (date < start || date > end) {
        cells += `<span class="checkin-cell empty" aria-hidden="true"></span>`;
        continue;
      }
      const done = checked.has(date);
      const hasMemo = memoDates.has(date);
      const selected = date === selectedDate;
      const classes = ['checkin-cell', 'in-range'];
      if (done) classes.push('checked');
      else if (date < today) classes.push('missed');
      if (date === today) classes.push('today');
      if (hasMemo) classes.push('has-memo');
      if (selected) classes.push('selected');
      const stateText = done ? '已打卡' : date < today ? '未打卡' : '待打卡';
      const memoText = hasMemo ? '，有随记' : '';
      cells += `<button type="button" class="${classes.join(' ')}" data-checkin-date="${date}"
        aria-pressed="${selected}" title="${date} ${stateText}${memoText}">${day}${
        done ? `<span class="checkin-cell-mark">${icon('check', 9)}</span>` : ''
      }${hasMemo ? `<span class="checkin-cell-memo" aria-hidden="true"></span>` : ''}</button>`;
    }
    months.push(`
      <div class="checkin-month">
        <div class="checkin-month-title">${year} 年 ${month} 月</div>
        <div class="checkin-weekdays">${WEEKDAY_LABELS.map((label) => `<span>${label}</span>`).join('')}</div>
        <div class="checkin-grid">${cells}</div>
      </div>
    `);
    month += 1;
    if (month > 12) {
      month = 1;
      year += 1;
    }
    guard += 1;
  }

  return `<div class="checkin-calendar">${months.join('')}</div>`;
}

function checkinSummaryText(task, checkinDates) {
  const dates = Array.isArray(checkinDates) ? checkinDates : [];
  const range = task.startDate && task.dueDate ? ` · ${task.startDate} 至 ${task.dueDate}` : '';
  return `已打卡 ${dates.length} 天${range}`;
}

function checkinMemoCardHtml(memo) {
  const attachmentCount = Array.isArray(memo.attachments) ? memo.attachments.length : 0;
  return `
    <article class="checkin-memo-card" data-checkin-memo-id="${memo.id}">
      <div class="checkin-memo-head">
        <span class="checkin-memo-time">${icon('memo', 13)}${esc(formatDateTime(memo.createdAt))}</span>
        <div class="checkin-memo-actions">
          <button type="button" class="btn btn-ghost btn-sm" data-checkin-action="edit-memo" title="在随记页编辑">${icon('edit', 13)}编辑</button>
          <button type="button" class="btn btn-ghost btn-sm danger-hover" data-checkin-action="delete-memo" title="删除随记">${icon('trash', 13)}删除</button>
        </div>
      </div>
      ${memo.content ? `<div class="checkin-memo-content md">${renderMarkdown(memo.content)}</div>` : ''}
      ${attachmentCount ? `<div class="checkin-memo-meta">${icon('gallery', 13)}${attachmentCount} 个附件 · 在随记页查看</div>` : ''}
      ${
        memo.tags && memo.tags.length
          ? `<div class="tag-row">${memo.tags.map((tag) => `<span class="tag">#${esc(tag)}</span>`).join('')}</div>`
          : ''
      }
    </article>
  `;
}

function checkinDayPanelHtml(task, date, { checked = false, memos = [], draft = '' } = {}) {
  const dayMemos = (memos || []).filter((memo) => memo.checkinDate === date);
  const today = todayStr();
  const stateLabel = checked ? '已打卡' : date < today ? '未打卡' : date === today ? '今日待打卡' : '未来日期';
  const canToggle = date <= today;
  return `
    <div class="checkin-day" data-checkin-day="${date}">
      <div class="checkin-day-head">
        <div class="checkin-day-title">
          <strong>${esc(formatDateCN(date))}</strong>
          <span class="checkin-day-state ${checked ? 'is-checked' : ''}">${stateLabel}</span>
        </div>
        ${
          canToggle
            ? `<button type="button" class="btn btn-ghost btn-sm" data-checkin-action="toggle-day" data-date="${date}">
                ${icon('check', 14)}${checked ? '取消打卡' : '补打卡'}
              </button>`
            : ''
        }
      </div>
      ${dayMemos.length ? `<div class="checkin-memo-list">${dayMemos.map(checkinMemoCardHtml).join('')}</div>` : ''}
      <form class="checkin-memo-form" data-checkin-memo-form data-date="${date}">
        <textarea class="textarea" name="content" rows="3" maxlength="50000"
          placeholder="写下这一天的随记，发布后会自动关联到这次打卡…">${esc(draft || '')}</textarea>
        <div class="checkin-memo-foot">
          <span class="hint">支持 Markdown 与 #标签，图片、录音等附件可在随记页补充</span>
          <button type="submit" class="btn btn-primary btn-sm">${icon('plus', 14)}发布随记</button>
        </div>
      </form>
    </div>
  `;
}

function checkinSectionHtml(task, checkinDates, { selectedDate = '', memos = [], draft = '' } = {}) {
  const dates = Array.isArray(checkinDates) ? checkinDates : [];
  const memoDates = new Set(
    (memos || []).filter((memo) => memo.checkinDate).map((memo) => memo.checkinDate)
  );
  const date = selectedDate && checkinDateInRange(task, selectedDate) ? selectedDate : '';
  return `
    <section class="detail-section">
      <div class="detail-section-head">
        <h4>打卡日历</h4>
        <span data-checkin-summary>${checkinSummaryText(task, dates)}</span>
      </div>
      <div data-checkin-calendar>${checkinCalendarHtml(task, dates, { selectedDate: date, memoDates })}</div>
      ${date ? checkinDayPanelHtml(task, date, { checked: dates.includes(date), memos, draft }) : ''}
    </section>
  `;
}

function draftFromTask(task) {
  return {
    title: task.title || '',
    projectId: task.projectId == null ? '' : String(task.projectId),
    startDate: task.startDate || '',
    dueDate: task.dueDate || '',
    estimateMinutes: task.estimateMinutes ? String(task.estimateMinutes) : '',
    notes: task.notes || '',
    priority: Number(task.priority) || 0,
  };
}

function compareGoals(a, b) {
  const dailyA = isDailyTask(a) ? 0 : 1;
  const dailyB = isDailyTask(b) ? 0 : 1;
  if (dailyA !== dailyB) return dailyA - dailyB;
  const statusA = a.status === 'open' ? 0 : 1;
  const statusB = b.status === 'open' ? 0 : 1;
  if (statusA !== statusB) return statusA - statusB;
  if ((a.priority || 0) !== (b.priority || 0)) return (b.priority || 0) - (a.priority || 0);
  if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? -1 : 1;
  return a.id - b.id;
}

let cache = {
  projects: [],
  palette: [],
  tasks: [],
};

let filters = {
  project: 'all',
  status: 'open',
  priority: '',
  search: '',
};

const collapsed = new Set();
let activeGoalDrawer = null;

function projectOptions(selected) {
  return [
    `<option value="">未分类</option>`,
    ...cache.projects.map(
      (project) =>
        `<option value="${project.id}" ${String(selected) === String(project.id) ? 'selected' : ''}>${esc(project.name)}</option>`
    ),
  ].join('');
}

function cachedChildren(goalId) {
  return cache.tasks.filter((task) => task.parentId === goalId).sort(compareGoals);
}

function matchesKeyword(goal, keyword) {
  if (!keyword) return true;
  return (
    String(goal.title || '').toLowerCase().includes(keyword) ||
    String(goal.notes || '').toLowerCase().includes(keyword)
  );
}

function filterRootGoals() {
  const today = todayStr();
  const keyword = filters.search.trim().toLowerCase();
  let goals = cache.tasks.filter((task) => task.parentId == null);
  if (filters.project === 'none') goals = goals.filter((goal) => !goal.projectId);
  else if (filters.project !== 'all') goals = goals.filter((goal) => String(goal.projectId) === String(filters.project));

  if (filters.status === 'open') goals = goals.filter((goal) => isTaskOpen(goal, today));
  else if (filters.status === 'done') goals = goals.filter((goal) => !isDailyTask(goal) && goal.status === 'done');
  else if (filters.status === 'today') {
    goals = goals.filter((goal) => isTaskOnDate(goal, today) && (isDailyTask(goal) || goal.status === 'open'));
  } else if (filters.status === 'overdue') {
    goals = goals.filter((goal) => goal.status === 'open' && isTaskOverdue(goal, today));
  }

  if (filters.priority !== '') goals = goals.filter((goal) => Number(goal.priority) === Number(filters.priority));
  if (keyword) {
    goals = goals.filter(
      (goal) => matchesKeyword(goal, keyword) || cachedChildren(goal.id).some((child) => matchesKeyword(child, keyword))
    );
  }
  return goals;
}

function visibleChildren(goal, keyword) {
  const children = cachedChildren(goal.id);
  if (!keyword || matchesKeyword(goal, keyword)) return children;
  return children.filter((child) => matchesKeyword(child, keyword));
}

function goalRowHtml(goal, keyword) {
  const daily = isDailyTask(goal);
  const checkedToday = daily && Boolean(goal.checkedToday);
  const due = dateBadge(goal);
  const priority = priorityMeta(goal.priority);
  const totalSeconds = (goal.focusSeconds || 0) + (goal.manualMinutes || 0) * 60;
  const done = !daily && goal.status === 'done';
  const allChildren = cachedChildren(goal.id);
  const children = visibleChildren(goal, keyword);
  const childCount = goal.childCount || allChildren.length;
  const childDone = goal.childDone || 0;
  const childPercent = childCount ? Math.round((childDone / childCount) * 100) : 0;
  const expanded = !collapsed.has(goal.id);
  return `
    <div class="goal-item ${done ? 'done' : ''} ${checkedToday ? 'checked-today' : ''} ${daily ? 'is-daily' : ''}" data-task-id="${goal.id}">
      <div class="goal-item-row">
        <button type="button" class="goal-expand ${allChildren.length ? '' : 'is-empty'}" data-action="expand"
          aria-label="${expanded ? '收起二级目标' : '展开二级目标'}" ${allChildren.length ? '' : 'disabled'}>
          ${icon(expanded ? 'chevron-down' : 'chevron-right', 14)}
        </button>
        <button type="button" class="goal-item-main" data-action="open">
          <span class="goal-title-line">
            <span class="goal-item-title">${esc(goal.title)}</span>
            <span class="goal-level-tag is-l1">一级</span>
            ${daily ? `<span class="task-type-badge">${icon('repeat', 11)}每日</span>` : ''}
            ${goal.priority > 0 ? `<span class="priority-flag" style="color:${priority.color}" title="优先级：${priority.label}">${icon('flag', 14)}</span>` : ''}
          </span>
          <span class="goal-meta">
            ${goal.projectName ? `<span class="project-tag"><span class="project-dot" style="background:${esc(goal.projectColor)}"></span>${esc(goal.projectName)}</span>` : ''}
            ${due ? `<span class="due-badge ${due.tone}">${icon('calendar', 12)}${due.text}</span>` : ''}
            ${daily ? `<span class="meta-text">${icon('check', 12)}已打卡 ${goal.checkinCount || 0} 天</span>` : ''}
            ${goal.estimateMinutes ? `<span class="meta-text">${icon('clock', 12)}预计 ${formatMinutes(goal.estimateMinutes)}</span>` : ''}
            ${totalSeconds > 0 ? `<span class="meta-text">${icon('timer', 12)}已投入 ${formatFocus(totalSeconds, { compact: true })}</span>` : ''}
            ${childCount
              ? `<span class="goal-progress-inline">
                  <span class="goal-progress-track"><span style="width:${childPercent}%"></span></span>
                  <span>二级 ${childDone}/${childCount}</span>
                </span>`
              : ''}
            ${goal.memoCount ? `<span class="meta-text goal-has-memo">${icon('memo', 12)}随记 ${goal.memoCount}</span>` : ''}
          </span>
        </button>
        <div class="goal-row-actions">
          <button type="button" class="btn btn-icon btn-ghost" data-action="add-child" title="拆解二级目标">${icon('plus', 16)}</button>
          <button type="button" class="btn btn-icon btn-ghost" data-action="focus" title="用番茄钟专注">${icon('play', 16)}</button>
          <button type="button" class="btn btn-icon btn-ghost danger-hover" data-action="delete" title="删除目标">${icon('trash', 16)}</button>
        </div>
      </div>
      ${
        allChildren.length && expanded
          ? `<div class="goal-children">
              ${children.length
                ? children.map((child) => goalChildListRowHtml(child)).join('')
                : `<p class="muted small goal-children-empty">没有匹配的二级目标</p>`}
            </div>`
          : ''
      }
    </div>
  `;
}

function goalChildListRowHtml(child) {
  const done = child.status === 'done';
  const totalSeconds = (child.focusSeconds || 0) + (child.manualMinutes || 0) * 60;
  return `
    <div class="goal-subitem ${done ? 'done' : ''}" data-task-id="${child.id}">
      <button type="button" class="goal-item-main" data-action="open">
        <span class="goal-title-line">
          <span class="goal-item-title">${esc(child.title)}</span>
          <span class="goal-level-tag is-l2">二级</span>
        </span>
        <span class="goal-meta">
          ${totalSeconds > 0 ? `<span class="meta-text">${icon('timer', 12)}已投入 ${formatFocus(totalSeconds, { compact: true })}</span>` : ''}
          ${child.memoCount ? `<span class="meta-text goal-has-memo">${icon('memo', 12)}随记 ${child.memoCount}</span>` : ''}
          ${child.notes ? `<span class="meta-text goal-notes-preview">${esc(child.notes.replace(/\s+/g, ' ').slice(0, 36))}</span>` : ''}
        </span>
      </button>
      <div class="goal-row-actions">
        <button type="button" class="btn btn-icon btn-ghost" data-action="focus" title="用番茄钟专注">${icon('play', 15)}</button>
        <button type="button" class="btn btn-icon btn-ghost danger-hover" data-action="delete" title="删除二级目标">${icon('trash', 15)}</button>
      </div>
    </div>
  `;
}

function emptyListHtml() {
  if (filters.search) {
    return emptyState({
      iconName: 'search',
      title: '没有找到匹配的目标',
      description: '换个关键词，或者清空筛选条件试试。',
      action: `<button type="button" class="btn btn-soft" data-action="clear-filters">清空筛选</button>`,
    });
  }
  if (filters.status === 'done') {
    return emptyState({ iconName: 'check', title: '还没有完成的目标', description: '完成一个目标后，它会出现在这里。' });
  }
  return emptyState({
    iconName: 'target',
    title: '这里还很清净',
    description: '把想做的事定成一个目标，还能继续拆成二级目标一步步完成。',
    action: `<button type="button" class="btn btn-primary" data-action="new-goal">${icon('plus', 16)}新建目标</button>`,
  });
}

function openNewGoalModal({ projectDefault = '' } = {}, onCreated) {
  openModal({
    title: '新建目标',
    subtitle: '写清楚想达成什么，还可以继续拆解成二级目标',
    size: 'modal-md',
    body: `
      <form id="create-goal-form" class="form-stack">
        <label class="field">
          <span>目标名称</span>
          <input class="input" name="title" maxlength="300" placeholder="例如：整理本周项目周报" autofocus required />
        </label>
        <div class="field">
          <span>目标类型</span>
          <div class="task-type-switch" id="goal-type-switch" role="radiogroup" aria-label="目标类型">
            <button type="button" class="task-type-option active" data-task-type="single" role="radio" aria-checked="true">
              <span class="task-type-option-title">${icon('check', 15)}单次目标</span>
              <small>完成后结束，只出现一次</small>
            </button>
            <button type="button" class="task-type-option" data-task-type="daily" role="radio" aria-checked="false">
              <span class="task-type-option-title">${icon('repeat', 15)}每日打卡</span>
              <small>时间段内每天出现</small>
            </button>
          </div>
          <p class="field-hint" id="goal-type-hint">默认创建单次目标，完成后自动结束。</p>
        </div>
        <div class="field-grid">
          <label class="field">
            <span>所属项目</span>
            <select class="select" name="projectId">${projectOptions(projectDefault)}</select>
          </label>
          <label class="field">
            <span>开始日期</span>
            <input class="input" type="date" name="startDate" value="${todayStr()}" />
          </label>
          <label class="field">
            <span id="goal-due-label">截止日期</span>
            <input class="input" type="date" name="dueDate" />
          </label>
          <label class="field">
            <span>优先级</span>
            <select class="select" name="priority">
              ${PRIORITIES.map((item) => `<option value="${item.value}" ${item.value === 2 ? 'selected' : ''}>${item.label}</option>`).join('')}
            </select>
          </label>
          <label class="field">
            <span>预计时长（分钟）</span>
            <input class="input" type="number" name="estimateMinutes" min="0" max="100000" step="5" placeholder="可选" />
          </label>
        </div>
        <label class="field">
          <span>说明</span>
          <textarea class="textarea" name="notes" rows="3" maxlength="20000" placeholder="补充说明、参考链接，或者完成这个目标的标准…"></textarea>
        </label>
        <div class="modal-actions">
          <button type="button" class="btn btn-ghost" data-close>取消</button>
          <button type="submit" class="btn btn-primary">${icon('plus', 16)}创建目标</button>
        </div>
      </form>
    `,
    onMount(root, close) {
      root.querySelector('[data-close]').addEventListener('click', close);
      const form = root.querySelector('#create-goal-form');
      const typeButtons = root.querySelectorAll('[data-task-type]');
      const typeHint = root.querySelector('#goal-type-hint');
      const dueLabel = root.querySelector('#goal-due-label');
      let taskType = 'single';

      function setTaskType(type) {
        taskType = type;
        typeButtons.forEach((button) => {
          const active = button.dataset.taskType === type;
          button.classList.toggle('active', active);
          button.setAttribute('aria-checked', active ? 'true' : 'false');
        });
        const daily = type === 'daily';
        form.elements.dueDate.required = daily;
        dueLabel.textContent = daily ? '结束日期' : '截止日期';
        typeHint.textContent = daily
          ? '每日打卡目标会在开始到结束日期之间每天出现，可逐日打卡。'
          : '默认创建单次目标，完成后自动结束。';
      }

      typeButtons.forEach((button) => {
        button.addEventListener('click', () => setTaskType(button.dataset.taskType));
      });
      setTaskType('single');

      form.addEventListener('submit', async (event) => {
        event.preventDefault();
        const data = new FormData(form);
        const title = String(data.get('title') || '').trim();
        if (!title) {
          form.elements.title.focus();
          return;
        }
        const startDate = String(data.get('startDate') || todayStr());
        const dueDate = data.get('dueDate') || null;
        if (dueDate && startDate > dueDate) {
          toast('开始日期不能晚于截止日期', 'error');
          form.elements.startDate.focus();
          return;
        }
        if (taskType === 'daily' && !dueDate) {
          toast('每日打卡目标需要设置结束日期', 'error');
          form.elements.dueDate.focus();
          return;
        }
        const submit = form.querySelector('[type="submit"]');
        submit.disabled = true;
        try {
          await api.post('/api/tasks', {
            title,
            projectId: data.get('projectId') || null,
            taskType,
            startDate,
            dueDate,
            priority: Number(data.get('priority')) || 0,
            estimateMinutes: Number(data.get('estimateMinutes')) || 0,
            notes: String(data.get('notes') || ''),
          });
          toast(taskType === 'daily' ? '每日打卡目标已创建' : '目标已创建', 'success');
          close();
          await onCreated?.();
          bus.emit('badges-refresh');
        } catch (error) {
          toast(error.message, 'error');
          submit.disabled = false;
        }
      });
    },
  });
}

function openChildGoalModal(parent, onCreated) {
  openModal({
    title: '拆解二级目标',
    subtitle: `所属一级目标：${parent.title}`,
    size: 'modal-md',
    body: `
      <form id="child-goal-form" class="form-stack">
        <label class="field">
          <span>二级目标名称</span>
          <input class="input" name="title" maxlength="300" placeholder="例如：收集本周完成的事项" autofocus required />
        </label>
        <label class="field">
          <span>说明（可选）</span>
          <textarea class="textarea" name="notes" rows="3" maxlength="20000" placeholder="补充这个步骤的细节…"></textarea>
        </label>
        <div class="modal-actions">
          <button type="button" class="btn btn-ghost" data-close>取消</button>
          <button type="submit" class="btn btn-primary">${icon('plus', 16)}添加二级目标</button>
        </div>
      </form>
    `,
    onMount(root, close) {
      root.querySelector('[data-close]').addEventListener('click', close);
      const form = root.querySelector('#child-goal-form');
      form.addEventListener('submit', async (event) => {
        event.preventDefault();
        const data = new FormData(form);
        const title = String(data.get('title') || '').trim();
        if (!title) {
          form.elements.title.focus();
          return;
        }
        const submit = form.querySelector('[type="submit"]');
        submit.disabled = true;
        try {
          await api.post('/api/tasks', {
            title,
            notes: String(data.get('notes') || ''),
            parentId: parent.id,
          });
          toast('二级目标已添加', 'success');
          close();
          collapsed.delete(parent.id);
          await onCreated?.();
          bus.emit('badges-refresh');
        } catch (error) {
          toast(error.message, 'error');
          submit.disabled = false;
        }
      });
    },
  });
}

async function deleteGoal(goal, onSuccess) {
  const children = cachedChildren(goal.id);
  const confirmed = await confirmDialog({
    title: '删除目标',
    message: children.length
      ? `确定要删除「${goal.title}」及它的 ${children.length} 个二级目标吗？关联的随记会保留但解除关联，时间记录也会一起删除。`
      : `确定要删除「${goal.title}」吗？关联的随记会保留但解除关联，时间记录也会一起删除。`,
    confirmText: '删除目标',
    danger: true,
  });
  if (!confirmed) return;
  try {
    await api.delete(`/api/tasks/${goal.id}`);
    collapsed.delete(goal.id);
    toast('目标已删除', 'success');
    await onSuccess?.();
    bus.emit('badges-refresh');
  } catch (error) {
    toast(error.message, 'error');
  }
}

function openProjectModal(refreshData) {
  const palette = cache.palette.length
    ? cache.palette
    : ['#ef5b4c', '#f59e0b', '#2f9e79', '#4c7bf4', '#8b5cf6', '#ec4899'];
  let selectedColor = palette[0];

  openModal({
    title: '管理项目',
    subtitle: '用项目把目标归归类，视图会更清爽',
    size: 'modal-md',
    body: `
      <form id="new-project-form" class="new-project-form">
        <div class="project-add-title">添加项目</div>
        <input class="input" name="name" maxlength="60" placeholder="输入新项目名称" />
        <div class="color-swatches" id="color-swatches">
          ${palette
            .map(
              (color, index) =>
                `<button type="button" class="color-swatch ${index === 0 ? 'active' : ''}" data-color="${color}" style="background:${color}" aria-label="选择颜色"></button>`
            )
            .join('')}
        </div>
        <button type="submit" class="btn btn-primary">${icon('plus', 16)}添加项目</button>
      </form>
      <div class="project-manage-list" id="project-manage-list"></div>
    `,
    onMount(root) {
      const list = root.querySelector('#project-manage-list');
      const form = root.querySelector('#new-project-form');

      const renderProjects = () => {
        list.innerHTML = cache.projects.length
          ? cache.projects
              .map(
                (project) => `
                <div class="project-manage-row" data-project-id="${project.id}">
                  <input type="color" class="color-input" value="${esc(project.color)}" aria-label="项目颜色" data-field="color" />
                  <input class="input" value="${esc(project.name)}" maxlength="60" data-field="name" aria-label="项目名称" />
                  <button type="button" class="btn btn-icon btn-soft" data-action="save-project" title="保存">${icon('check', 16)}</button>
                  <button type="button" class="btn btn-icon btn-ghost danger-hover" data-action="delete-project" title="删除">${icon('trash', 16)}</button>
                </div>
              `
              )
              .join('')
          : `<p class="muted center">还没有项目，先创建一个吧。</p>`;
      };
      renderProjects();

      root.querySelector('#color-swatches').addEventListener('click', (event) => {
        const swatch = event.target.closest('[data-color]');
        if (!swatch) return;
        selectedColor = swatch.dataset.color;
        root.querySelectorAll('.color-swatch').forEach((item) => item.classList.toggle('active', item === swatch));
      });

      form.addEventListener('submit', async (event) => {
        event.preventDefault();
        const name = form.elements.name.value.trim();
        if (!name) {
          form.elements.name.focus();
          return;
        }
        try {
          await api.post('/api/projects', { name, color: selectedColor });
          form.reset();
          await refreshData();
          renderProjects();
          toast('项目已创建', 'success');
        } catch (error) {
          toast(error.message, 'error');
        }
      });

      list.addEventListener('click', async (event) => {
        const row = event.target.closest('[data-project-id]');
        if (!row) return;
        const projectId = Number(row.dataset.projectId);
        const action = event.target.closest('[data-action]')?.dataset.action;
        if (action === 'save-project') {
          const name = row.querySelector('[data-field="name"]').value.trim();
          const color = row.querySelector('[data-field="color"]').value;
          if (!name) {
            toast('项目名称不能为空', 'error');
            return;
          }
          try {
            await api.patch(`/api/projects/${projectId}`, { name, color });
            await refreshData();
            renderProjects();
            toast('项目已更新', 'success');
          } catch (error) {
            toast(error.message, 'error');
          }
        } else if (action === 'delete-project') {
          const project = cache.projects.find((item) => item.id === projectId);
          const confirmed = await confirmDialog({
            title: '删除项目',
            message: `删除「${project?.name || '该项目'}」后，项目下的目标会变为「未分类」，目标本身不会被删除。`,
            confirmText: '删除项目',
            danger: true,
          });
          if (!confirmed) return;
          try {
            await api.delete(`/api/projects/${projectId}`);
            if (String(filters.project) === String(projectId)) filters.project = 'all';
            await refreshData();
            renderProjects();
            bus.emit('badges-refresh');
            toast('项目已删除', 'success');
          } catch (error) {
            toast(error.message, 'error');
          }
        }
      });
    },
  });
}

function goalMemoCardHtml(memo) {
  const attachmentCount = Array.isArray(memo.attachments) ? memo.attachments.length : 0;
  return `
    <article class="checkin-memo-card goal-memo-card" data-memo-id="${memo.id}">
      <div class="checkin-memo-head">
        <span class="checkin-memo-time" title="${esc(relativeTime(memo.createdAt))}">${icon('memo', 13)}${esc(formatDateTime(memo.createdAt))}</span>
        <div class="checkin-memo-actions">
          <button type="button" class="btn btn-ghost btn-sm" data-action="edit-memo" title="在随记页编辑">${icon('edit', 13)}编辑</button>
          <button type="button" class="btn btn-ghost btn-sm danger-hover" data-action="delete-memo" title="删除随记">${icon('trash', 13)}删除</button>
        </div>
      </div>
      ${memo.content ? `<div class="checkin-memo-content md">${renderMarkdown(memo.content)}</div>` : ''}
      ${attachmentCount ? `<div class="checkin-memo-meta">${icon('gallery', 13)}${attachmentCount} 个附件 · 在随记页查看</div>` : ''}
      ${
        memo.tags && memo.tags.length
          ? `<div class="tag-row">${memo.tags.map((tag) => `<span class="tag">#${esc(tag)}</span>`).join('')}</div>`
          : ''
      }
    </article>
  `;
}

function goalChildRowHtml(child) {
  const done = child.status === 'done';
  return `
    <div class="goal-child-row ${done ? 'done' : ''}" data-child-id="${child.id}">
      <button type="button" class="check check-sm ${done ? 'checked' : ''}" data-action="toggle-child"
        aria-checked="${done}" aria-label="${done ? '标记为未完成' : '标记为已完成'}">${icon('check', 11)}</button>
      <button type="button" class="goal-child-main" data-action="open-child">
        <span class="goal-title-line">
          <span class="goal-title">${esc(child.title)}</span>
          <span class="goal-level-tag is-l2">二级</span>
        </span>
        <span class="goal-meta">
          ${done && child.completedAt ? `<span class="meta-text">${icon('check', 12)}完成于 ${esc(formatDateCN(child.completedAt.slice(0, 10), { weekday: false }))}</span>` : ''}
          ${child.memoCount ? `<span class="meta-text goal-has-memo">${icon('memo', 12)}随记 ${child.memoCount}</span>` : ''}
          ${child.notes ? `<span class="meta-text goal-notes-preview">${esc(child.notes.replace(/\s+/g, ' ').slice(0, 36))}</span>` : ''}
        </span>
      </button>
      <button type="button" class="btn btn-icon btn-ghost danger-hover" data-action="delete-child" title="删除二级目标">${icon('trash', 14)}</button>
    </div>
  `;
}

function openGoalDrawer(goalId, options = {}) {
  const load = () => api.get(withQuery(`/api/tasks/${goalId}`, { date: todayStr() }));

  const state = {
    task: null,
    parent: null,
    children: [],
    memos: [],
    timeEntries: [],
    sessions: [],
    checkins: [],
    checkinMemos: [],
  };

  let draft = {};
  let saved = {};
  let memoDraft = '';
  let checkinSelectedDate = '';
  const checkinMemoDrafts = new Map();
  let forceClose = false;
  let switching = false;
  let closeDrawer = null;
  let flushMainDraft = () => {};
  const handle = { close: () => {} };

  function applyData(next) {
    state.task = next.task;
    state.parent = next.parent || null;
    state.children = next.children || [];
    state.memos = next.memos || [];
    state.timeEntries = next.timeEntries || [];
    state.sessions = next.sessions || [];
    state.checkins = next.checkins || [];
    state.checkinMemos = next.checkinMemos || [];
  }

  function isChild() {
    return Boolean(state.task && state.task.parentId != null);
  }

  function activeFields() {
    return isChild() ? CHILD_DRAFT_FIELDS : DRAFT_FIELDS;
  }

  function detailHtml() {
    const task = state.task;
    const child = isChild();
    const daily = isDailyTask(task);
    const today = todayStr();
    const inRange = isTaskOnDate(task, today);
    const checkedToday = daily && inRange && state.checkins.includes(today);
    const done = !daily && task.status === 'done';
    const checked = checkedToday || done;
    let statusLabel;
    if (daily) {
      if (!inRange) statusLabel = today < (task.startDate || today) ? '打卡未开始' : '打卡已结束';
      else statusLabel = checkedToday ? '今日已打卡' : '今日未打卡';
    } else {
      statusLabel = done ? '已完成' : '进行中';
    }
    const focusSeconds = state.sessions
      .filter((session) => session.mode === 'focus' && session.completed)
      .reduce((sum, session) => sum + session.durationSeconds, 0);
    const manualMinutes = state.timeEntries.reduce((sum, entry) => sum + entry.minutes, 0);
    const totalMinutes = Math.round(focusSeconds / 60) + manualMinutes;
    const childDone = state.children.filter((item) => item.status === 'done').length;

    return `
      <div class="goal-detail" data-goal-id="${task.id}">
        <nav class="goal-breadcrumb" aria-label="目标层级">
          <button type="button" data-action="back-list">${icon('target', 13)}目标列表</button>
          ${
            child && state.parent
              ? `<span class="goal-breadcrumb-sep">/</span><button type="button" data-action="open-parent" data-goal-id="${state.parent.id}">${esc(state.parent.title)}</button>`
              : ''
          }
        </nav>

        <div id="goal-fields" class="task-fields">
          <div class="detail-status">
            <button type="button" class="check check-sm ${checked ? 'checked' : ''}" data-action="toggle-status"
              aria-checked="${checked}" aria-label="${daily ? '切换今日打卡' : '切换完成状态'}" ${daily && !inRange ? 'disabled' : ''}>${icon('check', 11)}</button>
            <span>${statusLabel}</span>
            ${daily ? `<span class="task-type-badge">${icon('repeat', 11)}每日打卡</span>` : ''}
            ${!child && state.children.length ? `<span class="detail-meta">二级 ${childDone}/${state.children.length} 已完成</span>` : ''}
            <span class="detail-meta">创建于 ${esc(formatDateTime(task.createdAt))}</span>
          </div>
          <input class="detail-title ${done ? 'done' : ''}" name="title" value="${esc(draft.title || '')}" maxlength="300" aria-label="目标标题" />
          ${
            child
              ? `<div class="goal-parent-note">
                  <span class="project-tag"><span class="project-dot" style="background:${esc(task.projectColor || '#94a3b8')}"></span>${esc(task.projectName || '未分类')}</span>
                  ${
                    state.parent
                      ? `<button type="button" class="goal-parent-link" data-action="open-parent" data-goal-id="${state.parent.id}">${icon('target', 13)}所属一级目标：${esc(state.parent.title)}</button>`
                      : ''
                  }
                </div>`
              : `<div class="detail-grid">
                  <label class="field">
                    <span>所属项目</span>
                    <select class="select" name="projectId">${projectOptions(draft.projectId)}</select>
                  </label>
                  <label class="field">
                    <span>预计时长（分钟）</span>
                    <input class="input" type="number" name="estimateMinutes" min="0" max="100000" step="5" value="${esc(draft.estimateMinutes || '')}" placeholder="未设置" />
                  </label>
                  <label class="field">
                    <span>开始日期</span>
                    <input class="input" type="date" name="startDate" value="${esc(draft.startDate || '')}" />
                  </label>
                  <label class="field">
                    <span>${daily ? '结束日期' : '截止日期'}</span>
                    <input class="input" type="date" name="dueDate" value="${esc(draft.dueDate || '')}" ${daily ? 'required' : ''} />
                  </label>
                  <div class="field">
                    <span>优先级</span>
                    <div class="priority-segmented">
                      ${PRIORITIES.map(
                        (item) =>
                          `<button type="button" class="priority-option ${Number(draft.priority) === item.value ? 'active' : ''}" data-priority="${item.value}" style="--priority-color:${priorityMeta(item.value).color}">${item.label}</button>`
                      ).join('')}
                    </div>
                  </div>
                </div>`
          }
          <label class="field">
            <span>说明</span>
            <textarea class="textarea" name="notes" rows="4" maxlength="20000" placeholder="补充说明、参考链接，或者完成这个目标的标准…">${esc(draft.notes || '')}</textarea>
          </label>
        </div>

        <div data-checkin-section></div>

        ${
          child
            ? ''
            : `<section class="detail-section">
                <div class="detail-section-head">
                  <h4>二级目标</h4>
                  <span>${childDone}/${state.children.length}</span>
                </div>
                <div class="goal-child-list">
                  ${
                    state.children.length
                      ? state.children.map(goalChildRowHtml).join('')
                      : `<p class="muted small">还没有二级目标，把一级目标拆成可执行的步骤吧。</p>`
                  }
                </div>
                <form class="goal-child-add" id="goal-child-add">
                  <input class="input input-sm" name="title" maxlength="300" placeholder="添加二级目标，按回车确认" />
                  <button type="submit" class="btn btn-soft btn-sm">${icon('plus', 14)}拆解</button>
                </form>
              </section>`
        }

        <section class="detail-section">
          <div class="detail-section-head">
            <h4>随记记录</h4>
            <span>${state.memos.length} 条</span>
          </div>
          <div class="goal-memo-list">
            ${
              state.memos.length
                ? state.memos.map(goalMemoCardHtml).join('')
                : `<p class="muted small">这个目标还没有随记，记录下进展、思考或复盘吧。</p>`
            }
          </div>
          <form class="goal-memo-form" id="goal-memo-form">
            <textarea class="textarea" name="content" rows="3" maxlength="50000"
              placeholder="记录与这个目标相关的进展、思考或复盘…">${esc(memoDraft)}</textarea>
            <div class="goal-memo-foot">
              <span class="hint">支持 Markdown 与 #标签；图片等附件可到随记页补充</span>
              <button type="submit" class="btn btn-primary btn-sm">${icon('plus', 14)}发布随记</button>
            </div>
          </form>
        </section>

        <section class="detail-section">
          <div class="detail-section-head">
            <h4>时间记录</h4>
            <span>共 ${formatMinutes(totalMinutes)}</span>
          </div>
          <div class="time-summary">
            <span>${icon('timer', 14)}番茄专注 ${formatMinutes(Math.round(focusSeconds / 60))}</span>
            <span>${icon('clock', 14)}手动记录 ${formatMinutes(manualMinutes)}</span>
          </div>
          <form class="time-add" id="time-add">
            <input class="input input-sm" type="number" name="minutes" min="1" max="1440" placeholder="分钟" required />
            <input class="input input-sm" name="note" maxlength="200" placeholder="备注（可选）" />
            <button type="submit" class="btn btn-soft btn-sm">记录</button>
          </form>
          <div class="time-list">
            ${
              state.timeEntries.length || state.sessions.length
                ? [
                    ...state.timeEntries.map(
                      (entry) => `
                      <div class="time-row" data-time-id="${entry.id}">
                        <span class="time-icon">${icon('clock', 14)}</span>
                        <span class="time-main">${entry.minutes} 分钟${entry.note ? `<small>${esc(entry.note)}</small>` : ''}</span>
                        <span class="time-date">${relativeTime(entry.createdAt)}</span>
                        <button type="button" class="btn btn-icon btn-ghost danger-hover" data-action="delete-time" title="删除记录">${icon('x', 14)}</button>
                      </div>`
                    ),
                    ...state.sessions.slice(0, 8).map(
                      (session) => `
                      <div class="time-row session-row">
                        <span class="time-icon accent">${icon('timer', 14)}</span>
                        <span class="time-main">${session.mode === 'focus' ? '番茄专注' : session.mode === 'short' ? '短休息' : '长休息'} ${Math.round(session.durationSeconds / 60)} 分钟</span>
                        <span class="time-date">${esc(formatDateTime(session.endedAt))}</span>
                      </div>`
                    ),
                  ].join('')
                : `<p class="muted small">完成番茄钟或手动记录后，时间会出现在这里。</p>`
            }
          </div>
        </section>

        <div class="detail-actions">
          <button type="button" class="btn btn-danger-ghost" data-action="delete-goal">${icon('trash', 16)}删除${child ? '二级目标' : '目标'}</button>
          <div class="detail-save-actions">
            <span class="save-hint" id="save-hint"></span>
            <button type="button" class="btn btn-primary" data-action="save-goal">${icon('check', 16)}保存修改</button>
          </div>
        </div>
      </div>
    `;
  }

  const drawer = openDrawer({
    title: '目标详情',
    subtitle: '修改会自动保存；可以拆解二级目标并记录随记',
    body: `<div id="goal-detail-host"></div>`,
    onBeforeClose() {
      if (forceClose || switching) return true;
      flushMainDraft();
      return true;
    },
    onClose() {
      if (activeGoalDrawer === handle) activeGoalDrawer = null;
      if (switching) return;
      if (location.hash.startsWith('#/goals') && location.hash.includes('?goal=')) {
        history.replaceState(null, '', '#/goals');
      }
      bus.emit('badges-refresh');
      options.onRefresh?.();
    },
    onMount(root, close) {
      closeDrawer = close;
      handle.close = () => {
        forceClose = true;
        closeDrawer?.();
      };
      activeGoalDrawer = handle;
      const host = root.querySelector('#goal-detail-host');
      let saving = false;
      let saveError = '';
      let disposed = false;

      const detail = document.createElement('div');
      host.appendChild(detail);

      const field = (name) => detail.querySelector(`#goal-fields [name="${name}"]`);

      function collectDraft() {
        if (!detail.querySelector('#goal-fields')) return;
        activeFields().forEach((name) => {
          const element = field(name);
          if (element) draft[name] = element.value;
        });
      }

      function snapshotDraft() {
        const snapshot = { ...draft };
        activeFields().forEach((name) => {
          snapshot[name] = draft[name] ?? '';
        });
        if (!isChild()) snapshot.priority = Number(draft.priority) || 0;
        return snapshot;
      }

      function isDirty() {
        if (isChild()) {
          return CHILD_DRAFT_FIELDS.some((name) => String(draft[name] ?? '') !== String(saved[name] ?? ''));
        }
        return (
          DRAFT_FIELDS.some((name) => String(draft[name] ?? '') !== String(saved[name] ?? '')) ||
          Number(draft.priority) !== Number(saved.priority)
        );
      }

      function updateSaveState() {
        const hint = detail.querySelector('#save-hint');
        const button = detail.querySelector('[data-action="save-goal"]');
        if (!hint || !button) return;
        const dirty = isDirty();
        hint.classList.toggle('error', Boolean(saveError));
        hint.classList.toggle('unsaved', !saveError && !saving && dirty);
        if (saveError) hint.textContent = `保存失败：${saveError}`;
        else if (saving) hint.textContent = '正在保存…';
        else if (dirty) hint.textContent = '修改将自动保存…';
        else hint.textContent = '所有修改已保存';
        button.disabled = saving || !dirty;
      }

      async function syncList() {
        if (disposed) return;
        try {
          await options.onRefresh?.();
        } catch (_) {
          /* 列表刷新失败时保留当前显示 */
        }
        bus.emit('badges-refresh');
      }

      const autoSave = debounce(() => {
        saveDraft(false);
      }, 600);

      async function saveDraft(showToast = false) {
        collectDraft();
        if (saving || !isDirty()) return;
        const next = { ...draft };
        const title = String(next.title || '').trim();
        if (!title) {
          if (showToast) {
            field('title')?.focus();
            toast('目标标题不能为空', 'error');
          }
          return;
        }
        const child = isChild();
        if (!child && next.startDate && next.dueDate && next.startDate > next.dueDate) {
          if (showToast) {
            field('startDate')?.focus();
            toast('开始日期不能晚于截止日期', 'error');
          }
          return;
        }
        saving = true;
        saveError = '';
        updateSaveState();
        let failed = false;
        const previousRange = `${state.task.startDate || ''}|${state.task.dueDate || ''}`;
        try {
          const payload = { title, notes: next.notes };
          if (!child) {
            payload.projectId = next.projectId || null;
            payload.startDate = next.startDate || null;
            payload.dueDate = next.dueDate || null;
            payload.estimateMinutes = Number(next.estimateMinutes) || 0;
            payload.priority = Number(next.priority) || 0;
          }
          const result = await api.patch(`/api/tasks/${goalId}`, payload);
          state.task = result.task;
          saved = { ...next };
          saved.title = result.task.title;
          if (isDailyTask(state.task)) {
            const nextRange = `${state.task.startDate || ''}|${state.task.dueDate || ''}`;
            if (nextRange !== previousRange) refreshCheckins();
          }
          syncList();
          if (showToast) toast('目标已保存', 'success');
        } catch (error) {
          failed = true;
          saveError = error.message;
          toast(error.message, 'error');
        } finally {
          saving = false;
          if (!disposed) {
            collectDraft();
            updateSaveState();
            if (!failed && isDirty()) autoSave();
          }
        }
      }

      function saveNow() {
        autoSave.cancel();
        saveDraft(true);
      }

      flushMainDraft = () => {
        autoSave.cancel();
        if (!saving) saveDraft(false);
      };

      function paintCheckinSection() {
        const hostEl = detail.querySelector('[data-checkin-section]');
        if (!hostEl) return;
        hostEl.innerHTML =
          !isChild() && isDailyTask(state.task)
            ? checkinSectionHtml(state.task, state.checkins, {
                selectedDate: checkinSelectedDate,
                memos: state.checkinMemos,
                draft: checkinMemoDrafts.get(checkinSelectedDate) || '',
              })
            : '';
      }

      function render() {
        if (disposed) return;
        collectDraft();
        detail.innerHTML = detailHtml();
        paintCheckinSection();
        updateSaveState();
      }

      async function reloadDetail() {
        const next = await load();
        applyData(next);
        if (!checkinDateInRange(state.task, checkinSelectedDate)) {
          checkinSelectedDate = initialCheckinDate(state.task, state.checkins, '');
        }
      }

      async function refreshCheckins() {
        try {
          await reloadDetail();
          render();
        } catch (_) {
          /* 打卡日历刷新失败时保留当前显示 */
        }
      }

      async function switchTo(targetId) {
        if (!targetId || targetId === state.task.id || switching) return;
        switching = true;
        autoSave.cancel();
        try {
          await saveDraft(false);
        } catch (_) {
          /* 保存失败也允许切换 */
        }
        closeDrawer?.();
        openGoalDrawer(targetId, options);
      }

      const onDraftChange = () => {
        collectDraft();
        saveError = '';
        updateSaveState();
        if (isDirty()) autoSave();
      };

      detail.addEventListener('input', (event) => {
        if (event.target.closest('#goal-fields')) {
          onDraftChange();
          return;
        }
        if (event.target.closest('#goal-memo-form textarea')) {
          memoDraft = event.target.value;
          return;
        }
        const checkinTextarea = event.target.closest('[data-checkin-memo-form] textarea');
        if (checkinTextarea) checkinMemoDrafts.set(checkinSelectedDate, checkinTextarea.value);
      });

      detail.addEventListener('change', (event) => {
        if (event.target.closest('#goal-fields')) onDraftChange();
      });

      detail.addEventListener('click', async (event) => {
        const priorityButton = event.target.closest('[data-priority]');
        if (priorityButton) {
          draft.priority = Number(priorityButton.dataset.priority);
          detail.querySelectorAll('[data-priority]').forEach((item) => {
            item.classList.toggle('active', Number(item.dataset.priority) === draft.priority);
          });
          onDraftChange();
          return;
        }

        const dayButton = event.target.closest('[data-checkin-date]');
        if (dayButton) {
          const date = dayButton.dataset.checkinDate;
          if (!checkinDateInRange(state.task, date)) return;
          const textarea = detail.querySelector('[data-checkin-memo-form] textarea');
          if (textarea) checkinMemoDrafts.set(checkinSelectedDate, textarea.value);
          checkinSelectedDate = date;
          paintCheckinSection();
          return;
        }

        const checkinAction = event.target.closest('[data-checkin-action]');
        if (checkinAction) {
          const action = checkinAction.dataset.checkinAction;
          if (action === 'toggle-day') {
            const date = checkinAction.dataset.date || checkinSelectedDate;
            try {
              const result = await api.post(`/api/tasks/${goalId}/toggle`, { date });
              state.task = result.task;
              state.checkins = result.checkins || [];
              if (result.checked) toast('已打卡', 'success', 1600);
              paintCheckinSection();
              syncList();
            } catch (error) {
              toast(error.message, 'error');
            }
            return;
          }
          if (action === 'edit-memo') {
            const card = checkinAction.closest('[data-checkin-memo-id]');
            const memoId = Number(card?.dataset.checkinMemoId);
            if (!memoId) return;
            switching = true;
            closeDrawer?.();
            location.hash = `#/memos?memo=${memoId}`;
            return;
          }
          if (action === 'delete-memo') {
            const card = checkinAction.closest('[data-checkin-memo-id]');
            const memoId = Number(card?.dataset.checkinMemoId);
            if (!memoId) return;
            const confirmed = await confirmDialog({
              title: '删除随记',
              message: '删除后无法恢复，确定要删除这条随记吗？',
              confirmText: '删除',
              danger: true,
            });
            if (!confirmed) return;
            try {
              await api.delete(`/api/memos/${memoId}`);
              state.checkinMemos = state.checkinMemos.filter((memo) => memo.id !== memoId);
              paintCheckinSection();
              toast('随记已删除', 'success', 1600);
              syncList();
            } catch (error) {
              toast(error.message, 'error');
            }
            return;
          }
        }

        const actionEl = event.target.closest('[data-action]');
        if (!actionEl) return;
        const action = actionEl.dataset.action;

        if (action === 'save-goal') {
          saveNow();
          return;
        }
        if (action === 'back-list') {
          autoSave.cancel();
          await saveDraft(false);
          switching = true;
          closeDrawer?.();
          if (location.hash !== '#/goals') location.hash = '#/goals';
          return;
        }
        if (action === 'open-parent') {
          await switchTo(Number(actionEl.dataset.goalId));
          return;
        }
        if (action === 'toggle-status') {
          const daily = isDailyTask(state.task);
          try {
            const result = daily
              ? await api.post(`/api/tasks/${goalId}/toggle`, { date: todayStr() })
              : await api.post(`/api/tasks/${goalId}/toggle`);
            state.task = result.task;
            if (daily) {
              state.checkins = result.checkins || [];
              if (result.checked) toast('今日已打卡', 'success', 1600);
            }
            render();
            syncList();
          } catch (error) {
            toast(error.message, 'error');
          }
          return;
        }
        if (action === 'open-child') {
          const row = actionEl.closest('[data-child-id]');
          await switchTo(Number(row?.dataset.childId));
          return;
        }
        if (action === 'toggle-child') {
          const row = actionEl.closest('[data-child-id]');
          const childId = Number(row?.dataset.childId);
          if (!childId) return;
          try {
            await api.post(`/api/tasks/${childId}/toggle`);
            await reloadDetail();
            render();
            syncList();
          } catch (error) {
            toast(error.message, 'error');
          }
          return;
        }
        if (action === 'delete-child') {
          const row = actionEl.closest('[data-child-id]');
          const childId = Number(row?.dataset.childId);
          const child = state.children.find((item) => item.id === childId);
          const confirmed = await confirmDialog({
            title: '删除二级目标',
            message: `确定要删除二级目标「${child?.title || ''}」吗？关联的随记会保留但解除关联。`,
            confirmText: '删除',
            danger: true,
          });
          if (!confirmed) return;
          try {
            await api.delete(`/api/tasks/${childId}`);
            await reloadDetail();
            render();
            toast('二级目标已删除', 'success', 1600);
            syncList();
          } catch (error) {
            toast(error.message, 'error');
          }
          return;
        }
        if (action === 'delete-time') {
          const row = actionEl.closest('[data-time-id]');
          const entryId = Number(row?.dataset.timeId);
          if (!entryId) return;
          try {
            await api.delete(`/api/tasks/time/${entryId}`);
            state.timeEntries = state.timeEntries.filter((item) => item.id !== entryId);
            render();
            syncList();
          } catch (error) {
            toast(error.message, 'error');
          }
          return;
        }
        if (action === 'delete-memo') {
          const card = actionEl.closest('[data-memo-id]');
          const memoId = Number(card?.dataset.memoId);
          if (!memoId) return;
          const confirmed = await confirmDialog({
            title: '删除随记',
            message: '删除后无法恢复，确定要删除这条随记吗？',
            confirmText: '删除',
            danger: true,
          });
          if (!confirmed) return;
          try {
            await api.delete(`/api/memos/${memoId}`);
            state.memos = state.memos.filter((memo) => memo.id !== memoId);
            render();
            toast('随记已删除', 'success', 1600);
            syncList();
          } catch (error) {
            toast(error.message, 'error');
          }
          return;
        }
        if (action === 'edit-memo') {
          const card = actionEl.closest('[data-memo-id]');
          const memoId = Number(card?.dataset.memoId);
          if (!memoId) return;
          switching = true;
          closeDrawer?.();
          location.hash = `#/memos?memo=${memoId}`;
          return;
        }
        if (action === 'delete-goal') {
          const goal = state.task;
          const confirmed = await confirmDialog({
            title: '删除目标',
            message:
              !isChild() && state.children.length
                ? `确定要删除「${goal.title}」及它的 ${state.children.length} 个二级目标吗？关联的随记会保留但解除关联，时间记录也会一起删除。`
                : `确定要删除「${goal.title}」吗？关联的随记会保留但解除关联，时间记录也会一起删除。`,
            confirmText: '删除目标',
            danger: true,
          });
          if (!confirmed) return;
          try {
            await api.delete(`/api/tasks/${goalId}`);
            toast('目标已删除', 'success');
            switching = true;
            closeDrawer?.();
            if (location.hash.startsWith('#/goals') && location.hash.includes('?goal=')) {
              history.replaceState(null, '', '#/goals');
            }
            syncList();
          } catch (error) {
            toast(error.message, 'error');
          }
          return;
        }
      });

      detail.addEventListener('submit', async (event) => {
        const childForm = event.target.closest('#goal-child-add');
        if (childForm) {
          event.preventDefault();
          const input = childForm.elements.title;
          const title = input.value.trim();
          if (!title) return;
          try {
            await api.post('/api/tasks', { title, parentId: state.task.id, notes: '' });
            await reloadDetail();
            render();
            detail.querySelector('#goal-child-add')?.elements.title.focus();
            toast('二级目标已添加', 'success', 1600);
            syncList();
          } catch (error) {
            toast(error.message, 'error');
          }
          return;
        }
        const memoForm = event.target.closest('#goal-memo-form');
        if (memoForm) {
          event.preventDefault();
          const textarea = memoForm.elements.content;
          const content = textarea.value.trim();
          if (!content) {
            textarea.focus();
            toast('写点什么，或添加图片、录音或文件', 'error', 2200);
            return;
          }
          const button = memoForm.querySelector('button[type="submit"]');
          if (button) button.disabled = true;
          try {
            await api.post('/api/memos', { content, goalId: state.task.id });
            memoDraft = '';
            await reloadDetail();
            render();
            toast('随记已发布并关联目标', 'success');
            syncList();
          } catch (error) {
            if (button) button.disabled = false;
            toast(error.message, 'error');
          }
          return;
        }
        const timeForm = event.target.closest('#time-add');
        if (timeForm) {
          event.preventDefault();
          const minutes = Number(timeForm.elements.minutes.value);
          const note = timeForm.elements.note.value.trim();
          if (!minutes) {
            timeForm.elements.minutes.focus();
            return;
          }
          try {
            const result = await api.post(`/api/tasks/${goalId}/time`, { minutes, note });
            state.timeEntries.unshift(result.timeEntry);
            render();
            syncList();
            toast('时间已记录', 'success', 1800);
          } catch (error) {
            toast(error.message, 'error');
          }
          return;
        }
        const checkinForm = event.target.closest('[data-checkin-memo-form]');
        if (checkinForm) {
          event.preventDefault();
          const textarea = checkinForm.elements.content;
          const content = textarea.value.trim();
          if (!content) {
            textarea.focus();
            toast('写点什么，或添加图片、录音或文件', 'error', 2200);
            return;
          }
          const button = checkinForm.querySelector('button[type="submit"]');
          if (button) button.disabled = true;
          try {
            await api.post('/api/memos', {
              content,
              checkinTaskId: goalId,
              checkinDate: checkinSelectedDate,
            });
            checkinMemoDrafts.delete(checkinSelectedDate);
            await reloadDetail();
            render();
            toast('随记已发布并关联打卡', 'success');
            syncList();
          } catch (error) {
            if (button) button.disabled = false;
            toast(error.message, 'error');
          }
        }
      });

      Promise.resolve()
        .then(load)
        .then((next) => {
          if (disposed) return;
          applyData(next);
          draft = draftFromTask(state.task);
          saved = snapshotDraft();
          checkinSelectedDate = initialCheckinDate(state.task, state.checkins, options.checkinDate || '');
          render();
        })
        .catch((error) => {
          if (disposed) return;
          toast(error.message, 'error');
          forceClose = true;
          closeDrawer?.();
        });
    },
  });
  return drawer;
}

export async function render(container) {
  const controller = new AbortController();
  const { signal } = controller;
  let disposed = false;

  const initialDate = todayStr();
  const [projectData, taskData] = await Promise.all([
    api.get(withQuery('/api/projects', { date: initialDate })),
    api.get(withQuery('/api/tasks', { status: 'all', date: initialDate, includeChildren: 1 })),
  ]);
  cache.projects = projectData.projects || [];
  cache.palette = projectData.palette || [];
  cache.tasks = taskData.tasks || [];
  filters = { project: 'all', status: 'open', priority: '', search: '' };

  const query = new URLSearchParams(location.hash.split('?')[1] || '');
  if (query.get('project')) filters.project = query.get('project');

  container.innerHTML = `
    <div class="toolbar">
      <div class="project-tabs" id="goal-tabs"></div>
      <div class="toolbar-actions">
        <button type="button" class="btn btn-ghost" data-action="manage-projects">${icon('plus', 17)}添加项目</button>
        <button type="button" class="btn btn-primary" data-action="new-goal">${icon('plus', 17)}新建目标</button>
      </div>
    </div>

    <div class="filter-bar">
      <div class="segmented" id="status-filter">
        ${[
          ['open', '未完成'],
          ['today', '今天'],
          ['overdue', '逾期'],
          ['done', '已完成'],
          ['all', '全部'],
        ]
          .map(
            ([value, label]) =>
              `<button type="button" class="segment ${filters.status === value ? 'active' : ''}" data-status="${value}">${label}</button>`
          )
          .join('')}
      </div>
      <div class="filter-right">
        <label class="search-box">
          ${icon('search', 16)}
          <input class="input" type="search" id="goal-search" placeholder="搜索目标或说明" value="${esc(filters.search)}" />
        </label>
        <select class="select select-sm" id="priority-filter" aria-label="按优先级筛选">
          <option value="">全部优先级</option>
          ${PRIORITIES.filter((item) => item.value > 0)
            .map(
              (item) =>
                `<option value="${item.value}" ${String(filters.priority) === String(item.value) ? 'selected' : ''}>${item.label}优先级</option>`
            )
            .join('')}
        </select>
      </div>
    </div>

    <section class="card task-list-card" id="goal-list"></section>
  `;

  const list = container.querySelector('#goal-list');
  const projectTabs = container.querySelector('#goal-tabs');

  function renderProjectTabs() {
    const today = todayStr();
    const roots = cache.tasks.filter((task) => task.parentId == null);
    const openCount = roots.filter((task) => isTaskOpen(task, today)).length;
    const todayCount = roots.filter(
      (task) => isTaskOnDate(task, today) && (isDailyTask(task) || task.status === 'open')
    ).length;
    const chips = [
      `<button type="button" class="chip ${filters.project === 'all' && filters.status !== 'today' ? 'active' : ''}" data-project="all">全部<span class="chip-count">${openCount}</span></button>`,
      `<button type="button" class="chip ${filters.status === 'today' ? 'active' : ''}" data-project="today">今天<span class="chip-count">${todayCount}</span></button>`,
    ];
    for (const project of cache.projects) {
      chips.push(
        `<button type="button" class="chip ${String(filters.project) === String(project.id) ? 'active' : ''}" data-project="${project.id}">
          <span class="project-dot" style="background:${esc(project.color)}"></span>${esc(project.name)}
          <span class="chip-count">${project.openTasks || 0}</span>
        </button>`
      );
    }
    if (roots.some((task) => !task.projectId)) {
      chips.push(
        `<button type="button" class="chip ${filters.project === 'none' ? 'active' : ''}" data-project="none">未分类<span class="chip-count">${
          roots.filter((task) => !task.projectId && isTaskOpen(task, today)).length
        }</span></button>`
      );
    }
    chips.push(
      `<button type="button" class="chip chip-add" data-action="manage-projects">${icon('plus', 14)}添加项目</button>`
    );
    projectTabs.innerHTML = chips.join('');
  }

  function renderList() {
    const goals = filterRootGoals();
    if (!goals.length) {
      list.innerHTML = emptyListHtml();
      return;
    }
    const keyword = filters.search.trim().toLowerCase();
    const overdue = goals.filter((goal) => goal.status === 'open' && isTaskOverdue(goal)).length;
    const childTotal = goals.reduce((sum, goal) => sum + cachedChildren(goal.id).length, 0);
    list.innerHTML = `
      <div class="list-summary">
        <span>共 ${goals.length} 个一级目标${childTotal ? ` · ${childTotal} 个二级目标` : ''}</span>
        ${overdue ? `<span class="overdue-note">${icon('alert', 13)}${overdue} 个已逾期</span>` : ''}
      </div>
      <div class="task-rows goal-rows">${goals.map((goal) => goalRowHtml(goal, keyword)).join('')}</div>
    `;
  }

  function renderAll() {
    renderProjectTabs();
    renderList();
  }

  renderAll();

  async function refreshData() {
    const date = todayStr();
    const [nextProjects, nextTasks] = await Promise.all([
      api.get(withQuery('/api/projects', { date })),
      api.get(withQuery('/api/tasks', { status: 'all', date, includeChildren: 1 })),
    ]);
    if (disposed) return;
    cache.projects = nextProjects.projects || [];
    cache.palette = nextProjects.palette || cache.palette;
    cache.tasks = nextTasks.tasks || [];
    renderAll();
  }

  const refresh = () => refreshData().catch(() => {});

  container.addEventListener(
    'click',
    async (event) => {
      const actionEl = event.target.closest('[data-action]');
      const action = actionEl?.dataset.action;

      if (action === 'new-goal') {
        openNewGoalModal(
          {
            projectDefault:
              filters.project !== 'all' && filters.project !== 'today' && filters.project !== 'none'
                ? filters.project
                : '',
          },
          refresh
        );
        return;
      }
      if (action === 'manage-projects') {
        openProjectModal(refresh);
        return;
      }
      if (action === 'clear-filters') {
        filters = { project: 'all', status: 'open', priority: '', search: '' };
        container.querySelector('#goal-search').value = '';
        container.querySelector('#priority-filter').value = '';
        container.querySelectorAll('[data-status]').forEach((button) => button.classList.toggle('active', button.dataset.status === 'open'));
        renderAll();
        return;
      }

      const row = event.target.closest('[data-task-id]');
      if (!row) return;
      const goalId = Number(row.dataset.taskId);
      const goal = cache.tasks.find((item) => item.id === goalId);
      if (!goal) return;

      if (action === 'expand') {
        event.stopPropagation();
        if (collapsed.has(goalId)) collapsed.delete(goalId);
        else collapsed.add(goalId);
        renderList();
      } else if (action === 'add-child') {
        event.stopPropagation();
        openChildGoalModal(goal, refresh);
      } else if (action === 'focus') {
        setTimerTask(goalId, goal.title || null);
        location.hash = '#/pomodoro';
      } else if (action === 'delete') {
        await deleteGoal(goal, refresh);
      } else if (action === 'open' || event.target.closest('.goal-item-main')) {
        openGoalDrawer(goalId, { onRefresh: refresh });
      }
    },
    { signal }
  );

  projectTabs.addEventListener(
    'click',
    (event) => {
      const chip = event.target.closest('[data-project]');
      if (!chip) return;
      const project = chip.dataset.project;
      if (project === 'today') {
        filters.project = 'all';
        filters.status = 'today';
        container.querySelectorAll('[data-status]').forEach((button) => button.classList.toggle('active', button.dataset.status === 'today'));
      } else {
        filters.project = project;
        if (filters.status === 'today') {
          filters.status = 'open';
          container.querySelectorAll('[data-status]').forEach((button) => button.classList.toggle('active', button.dataset.status === 'open'));
        }
      }
      renderAll();
    },
    { signal }
  );

  container.querySelector('#status-filter').addEventListener(
    'click',
    (event) => {
      const button = event.target.closest('[data-status]');
      if (!button) return;
      filters.status = button.dataset.status;
      if (filters.status === 'today') filters.project = 'all';
      container.querySelectorAll('[data-status]').forEach((item) => item.classList.toggle('active', item === button));
      renderAll();
    },
    { signal }
  );

  const searchInput = container.querySelector('#goal-search');
  const onSearch = debounce(() => {
    filters.search = searchInput.value.trim();
    renderList();
  }, 200);
  searchInput.addEventListener('input', onSearch, { signal });

  container.querySelector('#priority-filter').addEventListener(
    'change',
    (event) => {
      filters.priority = event.target.value;
      renderList();
    },
    { signal }
  );

  // 支持从首页 / 随记直接打开目标详情（兼容旧的 ?task= 链接）
  const goalParam = Number(query.get('goal') || query.get('task'));
  const checkinDateParam = query.get('checkinDate') || '';
  if (goalParam) {
    setTimeout(() => {
      if (!disposed && container.isConnected) {
        openGoalDrawer(goalParam, { onRefresh: refresh, checkinDate: checkinDateParam });
      }
    }, 120);
  }
  if (query.get('new') === '1') {
    history.replaceState(null, '', '#/goals');
    openNewGoalModal({ projectDefault: filters.project !== 'all' ? filters.project : '' }, refresh);
  }

  return () => {
    disposed = true;
    controller.abort();
    onSearch.cancel();
    if (activeGoalDrawer) {
      const handle = activeGoalDrawer;
      activeGoalDrawer = null;
      handle.close?.();
    }
  };
}
