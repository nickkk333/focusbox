import { api } from '../api.js';
import { bus } from '../bus.js';
import { icon } from '../icons.js';
import { openModal, openDrawer, confirmDialog, toast, emptyState } from '../components.js';
import { renderMarkdown } from '../markdown.js';
import { esc, formatDateTime, relativeTime } from '../utils.js';

const cache = {
  projects: [],
  goals: [],
};

let filter = 'all';
const collapsed = new Set();
let activeGoalDrawer = null;

async function loadData() {
  const [projectData, goalData] = await Promise.all([api.get('/api/projects'), api.get('/api/goals')]);
  cache.projects = projectData.projects || [];
  cache.goals = goalData.goals || [];
}

function projectSelectOptions(selected) {
  return [
    `<option value="">未分类</option>`,
    ...cache.projects.map(
      (project) =>
        `<option value="${project.id}" ${String(selected) === String(project.id) ? 'selected' : ''}>${esc(project.name)}</option>`
    ),
  ].join('');
}

function goalChildrenMap(goals) {
  const map = new Map();
  const ids = new Set(goals.map((goal) => goal.id));
  for (const goal of goals) {
    const key = goal.parentId != null && ids.has(goal.parentId) ? goal.parentId : null;
    const list = map.get(key) || [];
    list.push(goal);
    map.set(key, list);
  }
  return map;
}

function goalStatusText(goal) {
  if (goal.descendantCount) {
    return `${goal.doneCount}/${goal.descendantCount} 个子目标已完成`;
  }
  return goal.status === 'done' ? '已完成' : '进行中';
}

function goalNodeHtml(goal, map) {
  const children = map.get(goal.id) || [];
  const hasChildren = children.length > 0;
  const done = goal.status === 'done';
  const isCollapsed = collapsed.has(goal.id);
  const progress = hasChildren ? goal.progress : done ? 100 : 0;
  return `
    <div class="goal-node" data-goal-id="${goal.id}">
      <div class="goal-row ${done ? 'done' : ''}">
        <button type="button" class="goal-expand ${hasChildren ? '' : 'is-empty'}" data-action="expand"
          aria-label="${isCollapsed ? '展开子目标' : '收起子目标'}" ${hasChildren ? '' : 'disabled'}>
          ${icon(isCollapsed ? 'chevron-right' : 'chevron-down', 14)}
        </button>
        <button type="button" class="check ${done ? 'checked' : ''}" data-action="toggle"
          aria-checked="${done}" aria-label="${done ? '标记为未完成' : '标记为已完成'}">${icon('check', 13)}</button>
        <button type="button" class="goal-main" data-action="open">
          <span class="goal-title-line">
            <span class="goal-title">${esc(goal.title)}</span>
            ${hasChildren
              ? `<span class="goal-level-badge">${icon('target', 11)}已拆解 ${goal.descendantCount} 项</span>`
              : `<span class="goal-leaf-badge">${icon('flag', 11)}${goal.depth === 0 ? '大目标' : '小目标'}</span>`}
          </span>
          <span class="goal-meta">
            ${hasChildren
              ? `<span class="goal-progress-inline">
                  <span class="goal-progress-track"><span style="width:${progress}%"></span></span>
                  <span>${progress}%</span>
                </span>`
              : ''}
            <span class="meta-text ${goal.memoCount ? 'goal-has-memo' : ''}">${icon('memo', 12)}随记 ${goal.memoCount}</span>
            ${goal.subtreeMemoCount > goal.memoCount ? `<span class="meta-text">含下级共 ${goal.subtreeMemoCount} 条</span>` : ''}
            ${goal.notes ? `<span class="meta-text goal-notes-preview">${esc(goal.notes.replace(/\s+/g, ' ').slice(0, 42))}</span>` : ''}
          </span>
        </button>
        <div class="goal-row-actions">
          <button type="button" class="btn btn-icon btn-ghost" data-action="add-child" title="拆解子目标">${icon('plus', 16)}</button>
          <button type="button" class="btn btn-icon btn-ghost danger-hover" data-action="delete" title="删除目标">${icon('trash', 16)}</button>
        </div>
      </div>
      ${hasChildren && !isCollapsed ? `<div class="goal-children">${children.map((child) => goalNodeHtml(child, map)).join('')}</div>` : ''}
    </div>
  `;
}

function renderTreeHtml() {
  let goals = cache.goals;
  if (filter === 'none') goals = goals.filter((goal) => goal.projectId == null);
  else if (filter !== 'all') goals = goals.filter((goal) => String(goal.projectId) === String(filter));

  if (!goals.length) {
    if (!cache.goals.length) {
      return emptyState({
        iconName: 'target',
        title: '还没有目标',
        description: '先为项目定一个大目标，再拆解成小目标，每个目标都能写随记记录进展。',
        action: `<button type="button" class="btn btn-primary" data-action="new-goal">${icon('plus', 16)}新建目标</button>`,
      });
    }
    return emptyState({
      iconName: 'target',
      title: '这个分组下还没有目标',
      description: '切换到其他项目，或者新建一个目标。',
      action: `<button type="button" class="btn btn-primary" data-action="new-goal">${icon('plus', 16)}新建目标</button>`,
    });
  }

  const map = goalChildrenMap(goals);
  const roots = map.get(null) || [];
  const groups = [];
  if (filter === 'all') {
    for (const project of cache.projects) {
      const list = roots.filter((goal) => goal.projectId === project.id);
      if (list.length) groups.push({ project, roots: list });
    }
    const uncategorized = roots.filter((goal) => goal.projectId == null);
    if (uncategorized.length) groups.push({ project: null, roots: uncategorized });
  } else if (filter === 'none') {
    groups.push({ project: null, roots });
  } else {
    const project = cache.projects.find((item) => String(item.id) === String(filter)) || null;
    groups.push({ project, roots });
  }

  return `
    <div class="goal-list-summary">
      <span>共 ${goals.length} 个目标 · ${
        goals.filter((goal) => goal.status === 'done').length
      } 个已完成</span>
      <span class="hint">点击目标可继续拆解子目标并记录随记</span>
    </div>
    ${groups
      .map(
        (group) => `
        <section class="goal-project-section">
          <div class="goal-section-head">
            <span class="project-dot" style="background:${group.project ? esc(group.project.color) : '#94a3b8'}"></span>
            <h3>${esc(group.project ? group.project.name : '未分类')}</h3>
            <span class="goal-section-count">${group.roots.length} 个大目标</span>
          </div>
          <div class="goal-tree">${group.roots.map((goal) => goalNodeHtml(goal, map)).join('')}</div>
        </section>
      `
      )
      .join('')}
  `;
}

function openGoalFormModal({ parent = null, projectDefault = '', onCreated = null } = {}) {
  openModal({
    title: parent ? '拆解子目标' : '新建目标',
    subtitle: parent ? `父目标：${parent.pathTitle || parent.title}` : '先定一个大目标，再一步步拆成小目标',
    size: 'modal-md',
    body: `
      <form id="goal-form" class="form-stack">
        <label class="field">
          <span>目标名称</span>
          <input class="input" name="title" maxlength="300" placeholder="例如：三个月内完成个人项目上线" autofocus required />
        </label>
        ${
          parent
            ? ''
            : `<label class="field">
                <span>所属项目</span>
                <select class="select" name="projectId">${projectSelectOptions(projectDefault)}</select>
              </label>`
        }
        <label class="field">
          <span>说明（可选）</span>
          <textarea class="textarea" name="notes" rows="3" maxlength="20000" placeholder="为什么做这个目标，完成的标志是什么…"></textarea>
        </label>
        <div class="modal-actions">
          <button type="button" class="btn btn-ghost" data-close>取消</button>
          <button type="submit" class="btn btn-primary">${icon('plus', 16)}${parent ? '添加子目标' : '创建目标'}</button>
        </div>
      </form>
    `,
    onMount(root, close) {
      root.querySelector('[data-close]').addEventListener('click', close);
      const form = root.querySelector('#goal-form');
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
          const result = await api.post('/api/goals', {
            title,
            notes: String(data.get('notes') || ''),
            parentId: parent ? parent.id : null,
            projectId: parent ? null : data.get('projectId') || null,
          });
          toast(parent ? '子目标已添加' : '目标已创建', 'success');
          close();
          await onCreated?.(result.goal);
        } catch (error) {
          toast(error.message, 'error');
          submit.disabled = false;
        }
      });
    },
  });
}

function goalChildRowHtml(child) {
  const done = child.status === 'done';
  const progress = child.descendantCount ? child.progress : done ? 100 : 0;
  return `
    <div class="goal-child-row ${done ? 'done' : ''}" data-child-id="${child.id}">
      <button type="button" class="check ${done ? 'checked' : ''}" data-action="toggle-child"
        aria-checked="${done}" aria-label="${done ? '标记为未完成' : '标记为已完成'}">${icon('check', 12)}</button>
      <button type="button" class="goal-child-main" data-action="open-child">
        <span class="goal-title-line">
          <span class="goal-title">${esc(child.title)}</span>
          ${child.childCount ? `<span class="goal-level-badge">${icon('target', 11)}${child.descendantCount} 项</span>` : ''}
        </span>
        <span class="goal-meta">
          ${child.descendantCount
            ? `<span class="goal-progress-inline">
                <span class="goal-progress-track"><span style="width:${progress}%"></span></span>
                <span>${progress}%</span>
              </span>`
            : ''}
          <span class="meta-text ${child.memoCount ? 'goal-has-memo' : ''}">${icon('memo', 12)}随记 ${child.memoCount}</span>
        </span>
      </button>
      <button type="button" class="btn btn-icon btn-ghost danger-hover" data-action="delete-child" title="删除子目标">${icon('trash', 14)}</button>
    </div>
  `;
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

async function openGoalDrawer(goalId, options = {}) {
  let data;
  try {
    data = await api.get(`/api/goals/${goalId}`);
  } catch (error) {
    toast(error.message, 'error');
    return;
  }
  const state = {
    goal: data.goal,
    ancestors: data.ancestors || [],
    children: data.children || [],
    memos: data.memos || [],
  };
  let closeDrawer = null;
  let switching = false;
  let refreshing = false;

  async function refreshAll() {
    try {
      await loadData();
    } catch (_) {
      /* 列表刷新失败时保留当前显示 */
    }
    bus.emit('badges-refresh');
    options.onRefresh?.();
  }

  async function reloadDetail() {
    const next = await api.get(`/api/goals/${goalId}`);
    state.goal = next.goal;
    state.ancestors = next.ancestors || [];
    state.children = next.children || [];
    state.memos = next.memos || [];
  }

  function switchTo(targetId) {
    if (!targetId || targetId === state.goal.id) return;
    switching = true;
    closeDrawer?.();
    openGoalDrawer(targetId, options);
  }

  function detailHtml() {
    const goal = state.goal;
    const done = goal.status === 'done';
    const progress = goal.descendantCount
      ? goal.progress
      : done
        ? 100
        : 0;
    return `
      <div class="goal-detail">
        <nav class="goal-breadcrumb" aria-label="目标层级">
          <button type="button" data-action="back-tree">${icon('target', 13)}目标列表</button>
          ${state.ancestors
            .map(
              (ancestor) =>
                `<span class="goal-breadcrumb-sep">/</span><button type="button" data-action="open-goal" data-goal-id="${ancestor.id}">${esc(ancestor.title)}</button>`
            )
            .join('')}
        </nav>

        <div class="detail-status">
          <button type="button" class="check ${done ? 'checked' : ''}" data-action="toggle-goal" aria-checked="${done}" aria-label="${done ? '标记为未完成' : '标记为已完成'}">
            ${icon('check', 13)}
          </button>
          <span>${esc(goalStatusText(goal))}</span>
          ${
            goal.projectName
              ? `<span class="project-tag"><span class="project-dot" style="background:${esc(goal.projectColor)}"></span>${esc(goal.projectName)}</span>`
              : `<span class="project-tag"><span class="project-dot" style="background:#94a3b8"></span>未分类</span>`
          }
          <span class="detail-meta">创建于 ${esc(formatDateTime(goal.createdAt))}</span>
        </div>

        <div class="goal-edit-form">
          <label class="field">
            <span>目标标题</span>
            <input class="input" id="goal-title-input" value="${esc(goal.title)}" maxlength="300" aria-label="目标标题" />
          </label>
          <label class="field">
            <span>说明</span>
            <textarea class="textarea" id="goal-notes-input" rows="2" maxlength="20000" placeholder="补充这个目标的意义、完成标准…">${esc(goal.notes)}</textarea>
          </label>
          <div class="goal-edit-actions">
            <button type="button" class="btn btn-primary btn-sm" data-action="save-goal">${icon('check', 14)}保存目标</button>
          </div>
        </div>

        <section class="detail-section">
          <div class="detail-section-head">
            <h4>拆解进度</h4>
            <span>${goal.descendantCount ? `${goal.doneCount}/${goal.descendantCount} 个子目标已完成` : done ? '已完成' : '待完成'}</span>
          </div>
          <div class="goal-progress-block">
            <div class="goal-progress-track goal-progress-lg"><span style="width:${progress}%"></span></div>
            <div class="goal-stats">
              <span>${icon('target', 14)}直接子目标 ${goal.childCount}</span>
              <span>${icon('check', 14)}下级已完成 ${goal.doneCount}/${goal.descendantCount}</span>
              <span>${icon('memo', 14)}本目标随记 ${goal.memoCount}</span>
            </div>
          </div>
        </section>

        <section class="detail-section">
          <div class="detail-section-head">
            <h4>子目标</h4>
            <span>${state.children.length} 个</span>
          </div>
          <div class="goal-child-list">
            ${
              state.children.length
                ? state.children.map(goalChildRowHtml).join('')
                : `<p class="muted small">还没有子目标，把大目标拆成可执行的小目标吧。</p>`
            }
          </div>
          <form class="goal-child-add" id="goal-child-add">
            <input class="input input-sm" name="title" maxlength="300" placeholder="添加子目标，按回车确认" />
            <button type="submit" class="btn btn-soft btn-sm">${icon('plus', 14)}拆解</button>
          </form>
        </section>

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
              placeholder="记录与这个目标相关的进展、思考或复盘…"></textarea>
            <div class="goal-memo-foot">
              <span class="hint">支持 Markdown 与 #标签；图片等附件可到随记页补充</span>
              <button type="submit" class="btn btn-primary btn-sm">${icon('plus', 14)}发布随记</button>
            </div>
          </form>
        </section>

        <div class="detail-actions">
          <button type="button" class="btn btn-danger-ghost" data-action="delete-goal">${icon('trash', 16)}删除目标</button>
        </div>
      </div>
    `;
  }

  const drawer = openDrawer({
    title: '目标详情',
    subtitle: '可以继续拆解子目标，每个目标都能记录随记',
    body: `<div id="goal-detail"></div>`,
    onClose() {
      if (activeGoalDrawer === drawer) activeGoalDrawer = null;
      if (switching) return;
      if (location.hash.startsWith('#/goals') && location.hash.includes('?goal=')) {
        history.replaceState(null, '', '#/goals');
      }
      bus.emit('badges-refresh');
      loadData().then(() => options.onRefresh?.()).catch(() => {});
    },
    onMount(root, close) {
      closeDrawer = close;
      const detail = root.querySelector('#goal-detail');

      function render() {
        detail.innerHTML = detailHtml();
      }

      async function handleRefresh() {
        if (refreshing) return;
        refreshing = true;
        try {
          await refreshAll();
        } finally {
          refreshing = false;
        }
      }

      detail.addEventListener('click', async (event) => {
        const actionEl = event.target.closest('[data-action]');
        const childRow = event.target.closest('[data-child-id]');
        const memoCard = event.target.closest('[data-memo-id]');
        if (!actionEl) return;
        const action = actionEl.dataset.action;

        if (action === 'back-tree') {
          switching = true;
          close();
          if (location.hash !== '#/goals') location.hash = '#/goals';
          return;
        }
        if (action === 'open-goal') {
          switchTo(Number(actionEl.dataset.goalId));
          return;
        }
        if (action === 'save-goal') {
          const title = detail.querySelector('#goal-title-input').value.trim();
          const notes = detail.querySelector('#goal-notes-input').value;
          if (!title) {
            detail.querySelector('#goal-title-input').focus();
            toast('目标标题不能为空', 'error');
            return;
          }
          const button = detail.querySelector('[data-action="save-goal"]');
          if (button) button.disabled = true;
          try {
            const result = await api.patch(`/api/goals/${state.goal.id}`, { title, notes });
            state.goal = result.goal;
            render();
            toast('目标已保存', 'success', 1600);
            await handleRefresh();
          } catch (error) {
            toast(error.message, 'error');
            if (button) button.disabled = false;
          }
          return;
        }
        if (action === 'toggle-goal') {
          try {
            const result = await api.post(`/api/goals/${state.goal.id}/toggle`);
            state.goal = result.goal;
            render();
            await handleRefresh();
          } catch (error) {
            toast(error.message, 'error');
          }
          return;
        }
        if (action === 'open-child' && childRow) {
          switchTo(Number(childRow.dataset.childId));
          return;
        }
        if (action === 'toggle-child' && childRow) {
          const childId = Number(childRow.dataset.childId);
          try {
            await api.post(`/api/goals/${childId}/toggle`);
            await reloadDetail();
            render();
            await handleRefresh();
          } catch (error) {
            toast(error.message, 'error');
          }
          return;
        }
        if (action === 'delete-child' && childRow) {
          const childId = Number(childRow.dataset.childId);
          const child = state.children.find((item) => item.id === childId);
          const confirmed = await confirmDialog({
            title: '删除子目标',
            message: `删除「${child?.title || '该子目标'}」会同时删除它下面的所有下级目标，关联的随记会保留但解除关联。`,
            confirmText: '删除',
            danger: true,
          });
          if (!confirmed) return;
          try {
            await api.delete(`/api/goals/${childId}`);
            await reloadDetail();
            render();
            toast('子目标已删除', 'success', 1600);
            await handleRefresh();
          } catch (error) {
            toast(error.message, 'error');
          }
          return;
        }
        if (action === 'delete-goal') {
          const goal = state.goal;
          const confirmed = await confirmDialog({
            title: '删除目标',
            message: `删除「${goal.title}」${
              goal.descendantCount ? `及它下面的 ${goal.descendantCount} 个下级目标` : ''
            }，关联的随记会保留但解除关联。`,
            confirmText: '删除目标',
            danger: true,
          });
          if (!confirmed) return;
          try {
            await api.delete(`/api/goals/${goal.id}`);
            toast('目标已删除', 'success');
            switching = true;
            close();
            location.hash = '#/goals';
            await loadData();
            options.onRefresh?.();
          } catch (error) {
            toast(error.message, 'error');
          }
          return;
        }
        if (action === 'delete-memo' && memoCard) {
          const memoId = Number(memoCard.dataset.memoId);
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
            await handleRefresh();
          } catch (error) {
            toast(error.message, 'error');
          }
          return;
        }
        if (action === 'edit-memo' && memoCard) {
          const memoId = Number(memoCard.dataset.memoId);
          switching = true;
          close();
          location.hash = `#/memos?memo=${memoId}`;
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
            await api.post('/api/goals', { title, parentId: state.goal.id, notes: '' });
            await reloadDetail();
            render();
            detail.querySelector('#goal-child-add')?.elements.title.focus();
            toast('子目标已添加', 'success', 1600);
            await handleRefresh();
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
            const result = await api.post('/api/memos', { content, goalId: state.goal.id });
            state.memos = [result.memo, ...state.memos];
            await reloadDetail();
            render();
            toast('随记已发布并关联目标', 'success');
            await handleRefresh();
          } catch (error) {
            if (button) button.disabled = false;
            toast(error.message, 'error');
          }
        }
      });

      render();
    },
  });
  activeGoalDrawer = drawer;
}

export async function render(container) {
  const controller = new AbortController();
  const { signal } = controller;
  let disposed = false;

  await loadData();
  const query = new URLSearchParams(location.hash.split('?')[1] || '');
  if (query.get('project')) filter = query.get('project');

  container.innerHTML = `
    <div class="toolbar">
      <div class="project-tabs" id="goal-tabs"></div>
      <div class="toolbar-actions">
        <button type="button" class="btn btn-primary" data-action="new-goal">${icon('plus', 17)}新建目标</button>
      </div>
    </div>
    <section class="card goal-list-card" id="goal-list"></section>
  `;

  const tabs = container.querySelector('#goal-tabs');
  const list = container.querySelector('#goal-list');

  function renderTabs() {
    const chips = [
      `<button type="button" class="chip ${filter === 'all' ? 'active' : ''}" data-project-filter="all">全部<span class="chip-count">${cache.goals.length}</span></button>`,
      ...cache.projects.map((project) => {
        const count = cache.goals.filter((goal) => goal.projectId === project.id).length;
        return `<button type="button" class="chip ${String(filter) === String(project.id) ? 'active' : ''}" data-project-filter="${project.id}">
          <span class="project-dot" style="background:${esc(project.color)}"></span>${esc(project.name)}<span class="chip-count">${count}</span>
        </button>`;
      }),
      `<button type="button" class="chip ${filter === 'none' ? 'active' : ''}" data-project-filter="none">未分类<span class="chip-count">${
        cache.goals.filter((goal) => goal.projectId == null).length
      }</span></button>`,
    ];
    tabs.innerHTML = chips.join('');
  }

  function renderList() {
    list.innerHTML = renderTreeHtml();
  }

  function renderAll() {
    renderTabs();
    renderList();
  }

  async function refreshAll() {
    if (disposed) return;
    try {
      await loadData();
    } catch (_) {
      /* 保留当前显示 */
    }
    if (disposed) return;
    renderAll();
  }

  renderAll();

  async function deleteGoal(goal) {
    const confirmed = await confirmDialog({
      title: '删除目标',
      message: `删除「${goal.title}」${
        goal.descendantCount ? `及它下面的 ${goal.descendantCount} 个下级目标` : ''
      }，关联的随记会保留但解除关联。`,
      confirmText: '删除目标',
      danger: true,
    });
    if (!confirmed) return;
    try {
      await api.delete(`/api/goals/${goal.id}`);
      toast('目标已删除', 'success');
      await refreshAll();
    } catch (error) {
      toast(error.message, 'error');
    }
  }

  container.addEventListener(
    'click',
    async (event) => {
      const actionTarget = event.target.closest('[data-action]');
      const action = actionTarget?.dataset.action;
      if (action === 'new-goal') {
        openGoalFormModal({
          projectDefault: filter !== 'all' && filter !== 'none' ? filter : '',
          onCreated: () => refreshAll(),
        });
        return;
      }
      const chip = event.target.closest('[data-project-filter]');
      if (chip) {
        filter = chip.dataset.projectFilter;
        renderAll();
        return;
      }
      const row = event.target.closest('.goal-row');
      if (!row) return;
      const node = row.closest('.goal-node');
      const goalId = Number(node?.dataset.goalId);
      const goal = cache.goals.find((item) => item.id === goalId);
      if (!goal) return;

      if (action === 'expand') {
        if (!goal.childCount) return;
        if (collapsed.has(goalId)) collapsed.delete(goalId);
        else collapsed.add(goalId);
        renderList();
      } else if (action === 'toggle') {
        try {
          await api.post(`/api/goals/${goalId}/toggle`);
          await refreshAll();
        } catch (error) {
          toast(error.message, 'error');
        }
      } else if (action === 'add-child') {
        openGoalFormModal({
          parent: goal,
          onCreated: () => {
            collapsed.delete(goalId);
            return refreshAll();
          },
        });
      } else if (action === 'delete') {
        await deleteGoal(goal);
      } else if (action === 'open' || event.target.closest('.goal-row')) {
        await openGoalDrawer(goalId, {
          onRefresh: () => {
            if (!disposed) renderAll();
          },
        });
      }
    },
    { signal }
  );

  const goalParam = Number(query.get('goal'));
  if (goalParam) {
    setTimeout(() => {
      if (!disposed && container.isConnected) {
        openGoalDrawer(goalParam, {
          onRefresh: () => {
            if (!disposed) renderAll();
          },
        });
      }
    }, 120);
  }

  return () => {
    disposed = true;
    controller.abort();
    if (activeGoalDrawer) {
      const drawer = activeGoalDrawer;
      activeGoalDrawer = null;
      drawer.close();
    }
  };
}
