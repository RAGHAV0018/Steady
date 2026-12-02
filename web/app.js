/**
 * Steady - Task Continuity Workspace
 * Frontend application logic
 */

// ============================================
// API Client
// ============================================
class ApiClient {
  constructor(baseUrl = '') {
    this.baseUrl = baseUrl;
    this.csrfToken = null;
  }

  async request(method, path, body = null, options = {}) {
    const headers = {
      'Content-Type': 'application/json',
      ...options.headers,
    };

    if (this.csrfToken) {
      headers['X-CSRF-Token'] = this.csrfToken;
    }

    const config = {
      method,
      headers,
      credentials: 'include',
      ...options,
    };

    if (body) {
      config.body = JSON.stringify(body);
    }

    const response = await fetch(`${this.baseUrl}${path}`, config);

    if (response.status === 401) {
      // Session expired
      app.showScreen('auth-screen');
      throw new Error('Session expired');
    }

    if (response.status === 403) {
      throw new Error('Access denied');
    }

    if (response.status === 429) {
      throw new Error('Too many requests. Please wait.');
    }

    const contentType = response.headers.get('content-type');
    const data = contentType?.includes('application/json') ? await response.json() : await response.text();

    if (!response.ok) {
      throw new Error(data?.error || `Request failed: ${response.status}`);
    }

    // Extract CSRF token from response header if present
    const newCsrf = response.headers.get('X-CSRF-Token');
    if (newCsrf) {
      this.csrfToken = newCsrf;
    }

    return data;
  }

  get(path) { return this.request('GET', path); }
  post(path, body) { return this.request('POST', path, body); }
  patch(path, body) { return this.request('PATCH', path, body); }
  delete(path) { return this.request('DELETE', path); }
}

const api = new ApiClient();

// ============================================
// State Management
// ============================================
const state = {
  user: null,
  currentView: 'dashboard',
  activeFocus: null,
  timerInterval: null,
  timerStart: null,
  timerPausedAt: null,
  focusState: 'idle', // idle, active, paused
};

// ============================================
// Utility Functions
// ============================================
function formatDuration(minutes) {
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  const mins = minutes % 60;
  return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
}

function formatTime(date) {
  return new Date(date).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function formatDate(date) {
  return new Date(date).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' });
}

function formatDateTime(date) {
  return new Date(date).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function escapeHtml(text) {
  const div = document.createElement('div');
  div.textContent = text;
  return div.innerHTML;
}

function debounce(fn, delay) {
  let timeoutId;
  return (...args) => {
    clearTimeout(timeoutId);
    timeoutId = setTimeout(() => fn(...args), delay);
  };
}

function generateId() {
  return crypto.randomUUID();
}

// ============================================
// Main App Controller
// ============================================
const app = {
  // Screen management
  showScreen(screenId) {
    document.querySelectorAll('.screen').forEach(s => s.classList.remove('active'));
    const screen = document.getElementById(screenId);
    if (!screen) throw new Error(`Unknown screen: ${screenId}`);
    screen.classList.add('active');
    state.currentView = screenId;
  },

  // Navigation
  navigate(viewId) {
    document.querySelectorAll('.view').forEach(v => v.classList.remove('active'));
    const view = document.getElementById(`view-${viewId}`);
    if (!view) throw new Error(`Unknown view: ${viewId}`);
    view.classList.add('active');
    document.querySelectorAll('.nav-btn').forEach((button) => {
      button.classList.toggle('active', button.dataset.nav === viewId || button.dataset.view === viewId);
    });
    state.currentView = viewId;

    // Load view data
    this.loadView(viewId);
  },

  async loadView(viewId) {
    try {
      switch (viewId) {
        case 'dashboard': await this.loadDashboard(); break;
        case 'tasks': await this.loadTasks(); break;
        case 'focus': await this.loadFocus(); break;
        case 'plans': await this.loadPlans(); break;
        case 'history': await this.loadHistory(); break;
        case 'insights': await this.loadInsights(); break;
        case 'devices': await this.loadDevices(); break;
        case 'preferences': await this.loadPreferences(); break;
      }
    } catch (err) {
      console.error(`Failed to load ${viewId}:`, err);
      this.showError(`Failed to load ${viewId}`);
    }
  },

  // Authentication
  async checkAuth() {
    try {
      const res = await api.get('/api/auth/me');
      state.user = res.user;
      this.showScreen('main-screen');
      this.renderUser();
      this.navigate('dashboard');
    } catch {
      this.showScreen('auth-screen');
    }
  },

  async login(email, password) {
    const res = await api.post('/api/auth/login', { email, password });
    state.user = res.user;
    this.showScreen('main-screen');
    this.renderUser();
    this.navigate('dashboard');
    this.showSuccess('Welcome back!');
  },

  async register(email, password, name, timeZone) {
    const res = await api.post('/api/auth/register', { email, password, name, time_zone: timeZone });
    state.user = res.user;
    this.showScreen('main-screen');
    this.renderUser();
    this.navigate('dashboard');
    this.showSuccess('Account created!');
  },

  async logout() {
    await api.post('/api/auth/logout');
    state.user = null;
    this.showScreen('auth-screen');
  },

  renderUser() {
    const nameEl = document.getElementById('user-name');
    if (nameEl && state.user) {
      nameEl.textContent = state.user.name;
    }
  },

  // Dashboard
  async loadDashboard() {
    const today = new Intl.DateTimeFormat('en-CA', {
      timeZone: state.user?.time_zone || 'UTC',
    }).format(new Date());
    try {
      const [report, tasks, plan] = await Promise.all([
        api.get(`/api/reports/daily/${today}`).catch(() => ({})),
        api.get('/api/tasks?status=in_progress&limit=5').catch(() => ({ tasks: [] })),
        api.get(`/api/plans/today`).catch(() => ({ plan: null })),
      ]);

      this.renderDashboardStats(report);
      this.renderActiveTasks(tasks.tasks || []);
      this.renderTodayPlan(plan.plan);
      this.renderFocusCard(report);
    } catch (err) {
      console.error('Dashboard load error:', err);
    }
  },

  renderDashboardStats(report) {
    const recorded = report.recorded_work_minutes || 0;
    const browserActive = report.browser_active_minutes || 0;
    const completedTasks = report.plan_completion?.completed_tasks || 0;
    const postponements = report.postponements || 0;

    document.getElementById('stat-recorded').textContent = formatDuration(recorded);
    document.getElementById('stat-browser').textContent = formatDuration(browserActive);
    document.getElementById('stat-tasks').textContent = completedTasks;
    document.getElementById('stat-postponed').textContent = postponements;
  },

  renderActiveTasks(tasks) {
    const container = document.getElementById('active-tasks');
    if (!container) return;

    if (tasks.length === 0) {
      container.innerHTML = '<p class="placeholder">No active tasks. <a href="#" data-view="tasks">Create one</a></p>';
      return;
    }

    container.innerHTML = tasks.map(t => this.renderTaskItem(t, true)).join('');
    this.bindTaskActions(container);
  },

  renderTodayPlan(plan) {
    const container = document.getElementById('today-plan');
    if (!container) return;

    if (!plan) {
      container.innerHTML = '<p class="placeholder">No plan for today. <a href="#" data-view="plans">Create one</a></p>';
      return;
    }

    if (!plan.tasks?.length) {
      container.innerHTML = `<p class="placeholder">Today's plan has no tasks yet. <a href="#" data-view="plans">Open plans</a> to add tasks.</p>`;
      return;
    }

    container.innerHTML = plan.tasks.map(t => `
      <div class="plan-item ${plan.frozen_at ? 'frozen' : ''}" data-task-id="${t.task_id}">
        <div class="plan-checkbox" role="checkbox" aria-checked="${t.status === 'completed'}"></div>
        <div class="plan-info">
          <div class="plan-title">${escapeHtml(t.task_title)}</div>
          <div class="plan-meta">${t.copied_estimate_minutes}min · ${t.project_name || 'No project'}</div>
        </div>
        <div class="plan-actions">
          <button class="btn btn-ghost btn-sm" data-action="focus" data-task-id="${t.task_id}">Focus</button>
        </div>
      </div>
    `).join('');
  },

  renderFocusCard(report) {
    const card = document.getElementById('focus-card');
    if (!card) return;

    const activeFocus = state.activeFocus;
    if (activeFocus) {
      this.updateFocusActiveUI(activeFocus);
      return;
    }

    // Check if there's an active session from server
    // For now, show empty state
    card.querySelector('.focus-empty').classList.remove('hidden');
    card.querySelector('.focus-active')?.classList.add('hidden');
  },

  // Focus Space
  async loadFocus() {
    try {
      // Load tasks for selection
      const tasksRes = await api.get('/api/tasks?status=incomplete&status=in_progress&status=paused');
      this.renderFocusTaskSelect(tasksRes.tasks || []);

      // Check for active session
      const sessionsRes = await api.get('/api/focus/active');
      if (sessionsRes.session) {
        this.startFocusUI(sessionsRes.session);
      }
    } catch (err) {
      console.error('Focus load error:', err);
    }
  },

  renderFocusTaskSelect(tasks) {
    const select = document.getElementById('focus-task-select');
    if (!select) return;

    select.innerHTML = '<option value="">Select a task...</option>' +
      tasks.map(t => `<option value="${t.id}" data-estimate="${t.estimate_minutes || 0}">${escapeHtml(t.title)} (${t.project_name || 'No project'})</option>`).join('');
  },

  async startFocus(taskId, intent, targetMinutes) {
    try {
      const res = await api.post('/api/focus/start', { task_id: taskId, intent, target_minutes: targetMinutes });
      this.startFocusUI(res.session);
    } catch (err) {
      this.showError(err.message);
    }
  },

  startFocusUI(session) {
    state.activeFocus = session;
    state.focusState = 'active';
    state.timerStart = new Date(session.started_at);
    state.timerPausedAt = null;

    const card = document.getElementById('focus-card');
    const setup = document.getElementById('focus-setup');
    const active = document.getElementById('focus-active');

    if (card) {
      card.querySelector('.focus-empty').classList.add('hidden');
      active?.classList.remove('hidden');
    }
    setup?.classList.add('hidden');
    active?.classList.remove('hidden');

    this.updateFocusActiveUI(session);
    this.startTimer();
  },

  updateFocusActiveUI(session) {
    const titleEl = document.getElementById('focus-task-title');
    const stateEl = document.getElementById('focus-state');
    const timerEl = document.getElementById('focus-timer');
    const progressEl = document.getElementById('focus-progress-fill');
    const progressTextEl = document.getElementById('focus-progress-text');
    const pauseBtn = document.getElementById('focus-pause');
    const resumeBtn = document.getElementById('focus-resume');
    const finishBtn = document.getElementById('focus-finish');

    if (titleEl) titleEl.textContent = session.task_title || 'Focus Session';
    if (stateEl) {
      stateEl.textContent = state.focusState === 'paused' ? 'Paused' : 'Active';
      stateEl.className = `focus-state ${state.focusState}`;
    }
    if (pauseBtn) pauseBtn.classList.toggle('hidden', state.focusState !== 'active');
    if (resumeBtn) resumeBtn.classList.toggle('hidden', state.focusState !== 'paused');

    if (session.target_minutes && timerEl) {
      const targetMs = session.target_minutes * 60 * 1000;
      const elapsed = this.getElapsedMs();
      const progress = Math.min(100, (elapsed / targetMs) * 100);
      if (progressEl) progressEl.style.width = `${progress}%`;
      if (progressTextEl) progressTextEl.textContent = `${Math.round(progress)}% of target`;
    }
  },

  getElapsedMs() {
    if (!state.timerStart) return 0;
    if (state.focusState === 'paused' && state.timerPausedAt) {
      return state.timerPausedAt - state.timerStart;
    }
    return Date.now() - state.timerStart;
  },

  startTimer() {
    this.updateTimerDisplay();
    state.timerInterval = setInterval(() => this.updateTimerDisplay(), 1000);
  },

  updateTimerDisplay() {
    const timerEl = document.getElementById('focus-timer');
    if (!timerEl) return;

    const elapsed = this.getElapsedMs();
    const minutes = Math.floor(elapsed / 60000);
    const seconds = Math.floor((elapsed % 60000) / 1000);
    timerEl.textContent = `${minutes.toString().padStart(2, '0')}:${seconds.toString().padStart(2, '0')}`;
  },

  async pauseFocus() {
    try {
      await api.post('/api/focus/pause');
      state.focusState = 'paused';
      state.timerPausedAt = Date.now();
      clearInterval(state.timerInterval);
      this.updateFocusActiveUI(state.activeFocus);
    } catch (err) {
      this.showError(err.message);
    }
  },

  async resumeFocus() {
    try {
      await api.post('/api/focus/resume');
      state.focusState = 'active';
      state.timerStart = new Date(Date.now() - (state.timerPausedAt - state.timerStart));
      state.timerPausedAt = null;
      this.startTimer();
      this.updateFocusActiveUI(state.activeFocus);
    } catch (err) {
      this.showError(err.message);
    }
  },

  async finishFocus(outcome, note) {
    try {
      await api.post('/api/focus/finish', { outcome, note });
      clearInterval(state.timerInterval);
      state.timerInterval = null;
      state.activeFocus = null;
      state.focusState = 'idle';

      const card = document.getElementById('focus-card');
      const setup = document.getElementById('focus-setup');
      const active = document.getElementById('focus-active');

      if (card) {
        card.querySelector('.focus-empty').classList.remove('hidden');
        active?.classList.add('hidden');
      }
      setup?.classList.remove('hidden');
      active?.classList.add('hidden');

      this.showSuccess('Focus session completed!');
      this.loadDashboard();
    } catch (err) {
      this.showError(err.message);
    }
  },

  async addCheckpoint(note) {
    try {
      await api.post('/api/focus/checkpoint', { note });
      this.showSuccess('Checkpoint saved');
    } catch (err) {
      this.showError(err.message);
    }
  },

  // Tasks View
  async loadTasks(filters = {}) {
    try {
      const params = new URLSearchParams(filters);
      const res = await api.get(`/api/tasks?${params}`);
      this.renderTasksList(res.tasks || []);
    } catch (err) {
      console.error('Tasks load error:', err);
      this.showError(err.message);
    }
  },

  renderTasksList(tasks) {
    const container = document.getElementById('tasks-list');
    if (!container) return;

    if (tasks.length === 0) {
      container.innerHTML = '<p class="placeholder">No tasks found. Create your first task!</p>';
      return;
    }

    container.innerHTML = tasks.map(t => this.renderTaskItem(t)).join('');
    this.bindTaskActions(container);
  },

  renderTaskItem(task, compact = false) {
    const statusClass = `task-status ${task.status}`;
    const projectBadge = task.project_name ? `<span class="task-status task-project">${escapeHtml(task.project_name)}</span>` : '';

    return `
      <div class="task-item" data-task-id="${task.id}" data-version="${task.version}">
        <div class="task-checkbox ${task.status === 'completed' ? 'completed' : ''}" role="checkbox" aria-checked="${task.status === 'completed'}" data-action="toggle"></div>
        <div class="task-content">
          <div class="task-title">${escapeHtml(task.title)}</div>
          <div class="task-meta">
            ${task.estimate_minutes ? `<span>${task.estimate_minutes}min</span>` : ''}
            ${projectBadge}
            ${task.due_date ? `<span>Due ${formatDate(task.due_date)}</span>` : ''}
          </div>
        </div>
        <span class="${statusClass}">${task.status.replace('_', ' ')}</span>
        <div class="task-actions">
          <button class="task-action-btn" data-action="edit" title="Edit"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"></path><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"></path></svg></button>
          <button class="task-action-btn delete" data-action="delete" title="Delete"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg></button>
        </div>
      </div>
    `;
  },

  bindTaskActions(container) {
    container.querySelectorAll('[data-action="toggle"]').forEach(btn => {
      btn.addEventListener('click', (e) => {
        const taskItem = e.target.closest('.task-item');
        const taskId = taskItem.dataset.taskId;
        const completed = taskItem.querySelector('.task-checkbox').classList.contains('completed');
        this.toggleTask(taskId, !completed);
      });
    });

    container.querySelectorAll('[data-action="edit"]').forEach(btn => {
      btn.addEventListener('click', (e) => {
        const taskItem = e.target.closest('.task-item');
        const taskId = taskItem.dataset.taskId;
        this.openTaskModal(taskId);
      });
    });

    container.querySelectorAll('[data-action="delete"]').forEach(btn => {
      btn.addEventListener('click', (e) => {
        const taskItem = e.target.closest('.task-item');
        const taskId = taskItem.dataset.taskId;
        this.deleteTask(taskId);
      });
    });

    container.querySelectorAll('[data-action="focus"]').forEach(btn => {
      btn.addEventListener('click', (e) => {
        const taskId = e.target.dataset.taskId;
        this.navigate('focus');
        setTimeout(() => {
          document.getElementById('focus-task-select').value = taskId;
        }, 100);
      });
    });
  },

  async toggleTask(taskId, completed) {
    try {
      const newStatus = completed ? 'completed' : 'incomplete';
      await api.patch(`/api/tasks/${taskId}`, { status: newStatus });
      this.loadTasks();
      this.loadDashboard();
    } catch (err) {
      this.showError(err.message);
    }
  },

  async deleteTask(taskId) {
    if (!confirm('Delete this task? This cannot be undone.')) return;
    try {
      await api.delete(`/api/tasks/${taskId}`);
      this.loadTasks();
      this.loadDashboard();
      this.showSuccess('Task deleted');
    } catch (err) {
      this.showError(err.message);
    }
  },

  openTaskModal(taskId = null) {
    const modal = document.getElementById('task-modal');
    const form = document.getElementById('task-form');
    const title = document.getElementById('task-modal-heading');

    form.reset();
    form.dataset.taskId = taskId || '';
    form.dataset.version = '';

    if (taskId) {
      title.textContent = 'Edit Task';
      // Load task data
      api.get(`/api/tasks/${taskId}`).then(res => {
        const task = res.task;
        form.elements.title.value = task.title;
        form.elements.estimate_minutes.value = task.estimate_minutes || 30;
        form.elements.project_id.value = task.project_id || '';
        form.elements.parent_task_id.value = task.parent_task_id || '';
        form.elements.status.value = task.status;
        form.dataset.version = task.version;
      }).catch(err => this.showError(err.message));
    } else {
      title.textContent = 'New Task';
    }

    this.loadProjectsForSelect();
    modal.classList.remove('hidden');
  },

  async loadProjectsForSelect() {
    try {
      const res = await api.get('/api/projects');
      const select = document.getElementById('task-modal-project');
      if (select) {
        const current = select.value;
        select.innerHTML = '<option value="">No project</option>' +
          (res.projects || []).map(p => `<option value="${p.id}">${escapeHtml(p.name)}</option>`).join('');
        select.value = current;
      }
    } catch (err) {
      console.error('Projects load error:', err);
    }
  },

  async saveTask(formData) {
    const taskId = formData.dataset.taskId;
    const version = formData.dataset.version;

    const data = {
      title: formData.elements.title.value,
      estimate_minutes: parseInt(formData.elements.estimate_minutes.value, 10) || 30,
      project_id: formData.elements.project_id.value || null,
      parent_task_id: formData.elements.parent_task_id.value || null,
      status: formData.elements.status.value,
    };

    if (version) data.version = parseInt(version);

    try {
      if (taskId) {
        await api.patch(`/api/tasks/${taskId}`, data);
        this.showSuccess('Task updated');
      } else {
        await api.post('/api/tasks', data);
        this.showSuccess('Task created');
      }
      this.closeModal('task-modal');
      this.loadTasks();
      this.loadDashboard();
    } catch (err) {
      if (err.message.includes('version')) {
        this.showError('Task was modified by another session. Please refresh and try again.');
      } else {
        this.showError(err.message);
      }
    }
  },

  // Plans View
  async loadPlans() {
    try {
      const res = await api.get('/api/plans');
      this.renderPlansList(res.plans || []);
    } catch (err) {
      console.error('Plans load error:', err);
    }
  },

  renderPlansList(plans) {
    const container = document.getElementById('plans-list');
    if (!container) return;

    if (plans.length === 0) {
      container.innerHTML = '<p class="placeholder">No plans yet. Create your first daily plan!</p>';
      return;
    }

    container.innerHTML = plans.map(plan => `
      <div class="plan-card-detail ${plan.frozen_at ? 'frozen' : ''}" data-plan-id="${plan.id}">
        <div class="plan-header">
          <div class="plan-header-info">
            <h3>${formatDate(plan.plan_date)}</h3>
            <div class="plan-header-meta">
              <span class="plan-badge ${plan.frozen_at ? 'frozen' : 'draft'}">${plan.frozen_at ? 'Frozen' : 'Draft'}</span>
              <span>Revision ${plan.revision}</span>
              ${plan.frozen_at ? `<span>Frozen ${formatTime(plan.frozen_at)}</span>` : ''}
            </div>
          </div>
          <div class="plan-actions">
            ${!plan.frozen_at ? `
              <button class="btn btn-primary btn-sm" data-action="freeze" data-plan-id="${plan.id}">Freeze Plan</button>
              <button class="btn btn-secondary btn-sm" data-action="edit" data-plan-id="${plan.id}">Edit</button>
            ` : `
              <button class="btn btn-secondary btn-sm" data-action="view" data-plan-id="${plan.id}">View</button>
            `}
          </div>
        </div>
        <div class="plan-tasks">
          ${(plan.tasks || []).map(t => `
            <div class="plan-task-item" data-task-id="${t.task_id}">
              <span class="plan-task-drag" title="Drag to reorder">⋮⋮</span>
              <div class="plan-task-content">
                <div class="plan-task-title">${escapeHtml(t.task_title)}</div>
                <div class="plan-task-meta">
                  ${t.copied_estimate_minutes}min · ${t.project_name || 'No project'}
                  <span class="task-status ${t.status}">${t.status.replace('_', ' ')}</span>
                </div>
              </div>
              <div class="plan-task-actions">
                <button class="task-action-btn" data-action="remove" title="Remove from plan"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg></button>
              </div>
            </div>
          `).join('')}
        </div>
      </div>
    `).join('');

    this.bindPlanActions(container);
  },

  bindPlanActions(container) {
    container.querySelectorAll('[data-action="freeze"]').forEach(btn => {
      btn.addEventListener('click', (e) => {
        const planId = e.target.dataset.planId;
        this.freezePlan(planId);
      });
    });

    container.querySelectorAll('[data-action="edit"]').forEach(btn => {
      btn.addEventListener('click', (e) => {
        const planId = e.target.dataset.planId;
        this.openPlanModal(planId);
      });
    });

    container.querySelectorAll('[data-action="view"]').forEach(btn => {
      btn.addEventListener('click', (e) => {
        const planId = e.target.dataset.planId;
        this.openPlanModal(planId, true);
      });
    });

    container.querySelectorAll('[data-action="remove"]').forEach(btn => {
      btn.addEventListener('click', (e) => {
        const taskItem = e.target.closest('.plan-task-item');
        const planId = taskItem.closest('.plan-card-detail').dataset.planId;
        const taskId = taskItem.dataset.taskId;
        this.removeFromPlan(planId, taskId);
      });
    });
  },

  async freezePlan(planId) {
    try {
      await api.post(`/api/plans/${planId}/freeze`);
      this.showSuccess('Plan frozen for the day');
      this.loadPlans();
      this.loadDashboard();
    } catch (err) {
      this.showError(err.message);
    }
  },

  openPlanModal(planId = null, readOnly = false) {
    const modal = document.getElementById('plan-modal');
    const form = document.getElementById('plan-form');
    const title = document.getElementById('plan-modal-title');

    form.reset();
    form.dataset.planId = planId || '';
    form.dataset.readOnly = readOnly;

    if (planId) {
      title.textContent = readOnly ? 'View Plan' : 'Edit Plan';
      api.get(`/api/plans/${planId}`).then(res => {
        const plan = res.plan;
        form.elements.plan_date.value = plan.plan_date;
      }).catch(err => this.showError(err.message));
    } else {
      title.textContent = 'New Plan';
      form.elements.plan_date.value = new Intl.DateTimeFormat('en-CA', {
        timeZone: state.user?.time_zone || 'UTC',
      }).format(new Date());
    }

    modal.classList.remove('hidden');
  },

  renderPlanTasks(tasks) {
    const container = document.getElementById('plan-tasks-list');
    const readOnly = document.getElementById('plan-form').dataset.readOnly === 'true';

    container.innerHTML = tasks.map((t, i) => `
      <div class="plan-task-item" data-task-id="${t.task_id}" draggable="${!readOnly}">
        <span class="plan-task-drag" title="Drag to reorder">⋮⋮</span>
        <div class="plan-task-content">
          <div class="plan-task-title">${escapeHtml(t.task_title)}</div>
          <div class="plan-task-meta">${t.copied_estimate_minutes}min · ${t.project_name || 'No project'}</div>
        </div>
        <div class="plan-task-actions">
          ${!readOnly ? `<button class="task-action-btn" data-action="remove" title="Remove"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg></button>` : ''}
        </div>
      </div>
    `).join('');

    if (!readOnly) {
      this.enableDragAndDrop(container);
    }
  },

  enableDragAndDrop(container) {
    let draggedItem = null;

    container.querySelectorAll('[draggable="true"]').forEach(item => {
      item.addEventListener('dragstart', (e) => {
        draggedItem = item;
        item.classList.add('dragging');
        e.dataTransfer.effectAllowed = 'move';
      });

      item.addEventListener('dragend', () => {
        item.classList.remove('dragging');
        draggedItem = null;
      });

      item.addEventListener('dragover', (e) => {
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        const afterElement = this.getDragAfterElement(container, e.clientY);
        if (afterElement == null) {
          container.appendChild(draggedItem);
        } else {
          container.insertBefore(draggedItem, afterElement);
        }
      });
    });
  },

  getDragAfterElement(container, y) {
    const draggableElements = [...container.querySelectorAll('[draggable="true"]:not(.dragging)')];

    return draggableElements.reduce((closest, child) => {
      const box = child.getBoundingClientRect();
      const offset = y - box.top - box.height / 2;
      if (offset < 0 && offset > closest.offset) {
        return { offset, element: child };
      }
      return closest;
    }, { offset: Number.NEGATIVE_INFINITY }).element;
  },

  async savePlan(formData) {
    const planId = formData.dataset.planId;
    const taskItems = document.querySelectorAll('#plan-tasks-list .plan-task-item');
    const tasks = Array.from(taskItems).map(item => ({
      task_id: item.dataset.taskId,
      sort_order: Array.from(item.parentNode.children).indexOf(item),
    }));

    const data = {
      plan_date: formData.elements.plan_date.value,
      tasks,
    };

    try {
      if (planId) {
        await api.patch(`/api/plans/${planId}`, data);
        this.showSuccess('Plan updated');
      } else {
        await api.post('/api/plans', data);
        this.showSuccess('Plan created');
      }
      this.closeModal('plan-modal');
      this.loadPlans();
      this.loadDashboard();
    } catch (err) {
      this.showError(err.message);
    }
  },

  async removeFromPlan(planId, taskId) {
    try {
      await api.delete(`/api/plans/${planId}/tasks/${taskId}`);
      this.loadPlans();
    } catch (err) {
      this.showError(err.message);
    }
  },

  // History View
  async loadHistory() {
    try {
      const res = await api.get('/api/focus/history?limit=50');
      this.renderHistoryList(res.sessions || []);
    } catch (err) {
      console.error('History load error:', err);
    }
  },

  renderHistoryList(sessions) {
    const container = document.getElementById('history-list');
    if (!container) return;

    if (sessions.length === 0) {
      container.innerHTML = '<p class="placeholder">No focus sessions yet.</p>';
      return;
    }

    container.innerHTML = `
      <ul class="history-list">
        ${sessions.map(s => `
          <li class="history-item">
            <div class="history-info">
              <span class="history-task">${escapeHtml(s.task_title)}</span>
              <div class="history-meta">
                <span>${formatDateTime(s.started_at)}</span>
                <span>${s.segment_count} segments</span>
                ${s.outcome ? `<span>${s.outcome}</span>` : ''}
              </div>
            </div>
            <span class="history-duration">${formatDuration(s.total_minutes)}</span>
          </li>
        `).join('')}
      </ul>
    `;
  },

  // Insights View
  async loadInsights() {
    const today = new Date().toISOString().split('T')[0];
    try {
      const [daily, weekly] = await Promise.all([
        api.get(`/api/reports/daily/${today}`).catch(() => ({})),
        api.get(`/api/reports/weekly/${today}`).catch(() => ({})),
      ]);

      this.renderInsights(daily, weekly);
    } catch (err) {
      console.error('Insights load error:', err);
    }
  },

  renderInsights(daily, weekly) {
    // Today's stats
    document.getElementById('insight-recorded').textContent = formatDuration(daily.recorded_work_minutes || 0);
    document.getElementById('insight-browser').textContent = formatDuration(daily.browser_active_minutes || 0);
    document.getElementById('insight-planned').textContent = formatDuration(daily.plan_completion?.total_planned || 0);
    document.getElementById('insight-completed').textContent = `${daily.plan_completion?.completed_tasks || 0}/${daily.plan_completion?.total_tasks || 0}`;

    // Stress/Focus
    const stressEl = document.getElementById('insight-stress');
    const focusEl = document.getElementById('insight-focus');
    if (daily.highest_stress) stressEl.textContent = `${daily.highest_stress.value}/5 at ${formatTime(daily.highest_stress.time)}`;
    if (daily.lowest_focus) focusEl.textContent = `${daily.lowest_focus.value}/5 at ${formatTime(daily.lowest_focus.time)}`;

    // Weekly chart
    this.renderWeeklyChart(weekly.daily || []);

    // Domain breakdown
    this.renderDomainBreakdown(daily.domain_totals || {});
  },

  renderWeeklyChart(dailyData) {
    const container = document.getElementById('weekly-chart');
    if (!container) return;

    const maxMinutes = Math.max(...dailyData.map(d => d.recorded_minutes), 1);

    container.innerHTML = `
      <div class="chart-container">
        ${dailyData.map(d => `
          <div class="chart-bar" style="height: ${(d.recorded_minutes / maxMinutes) * 100}%;" data-value="${formatDuration(d.recorded_minutes)}"></div>
        `).join('')}
      </div>
      <div class="chart-labels">
        ${dailyData.map(d => `<span>${new Date(d.date).toLocaleDateString([], { weekday: 'short' })}</span>`).join('')}
      </div>
    `;
  },

  renderDomainBreakdown(domains) {
    const container = document.getElementById('domain-breakdown');
    if (!container) return;

    const entries = Object.entries(domains).sort((a, b) => b[1] - a[1]).slice(0, 10);

    if (entries.length === 0) {
      container.innerHTML = '<p class="placeholder">No browser data available</p>';
      return;
    }

    const maxMinutes = entries[0][1];

    container.innerHTML = entries.map(([domain, minutes]) => `
      <div style="display: flex; align-items: center; gap: var(--space-3); margin-bottom: var(--space-2);">
        <span style="width: 180px; font-size: var(--text-sm); overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">${escapeHtml(domain)}</span>
        <div style="flex: 1; height: 8px; background: var(--color-border); border-radius: var(--radius-full); overflow: hidden;">
          <div style="width: ${(minutes / maxMinutes) * 100}%; height: 100%; background: var(--color-primary); border-radius: var(--radius-full);"></div>
        </div>
        <span style="width: 60px; font-size: var(--text-sm); font-family: var(--font-mono);">${formatDuration(minutes)}</span>
      </div>
    `).join('');
  },

  // Devices View
  async loadDevices() {
    try {
      const res = await api.get('/api/devices');
      this.renderDevicesList(res.devices || []);
    } catch (err) {
      console.error('Devices load error:', err);
    }
  },

  renderDevicesList(devices) {
    const container = document.getElementById('devices-list');
    if (!container) return;

    if (devices.length === 0) {
      container.innerHTML = '<p class="placeholder">No paired devices. Click "Pair New Device" to get started.</p>';
      return;
    }

    container.innerHTML = `
      <ul class="devices-list">
        ${devices.map(d => `
          <li class="device-item">
            <div class="device-info">
              <span class="device-id">${d.id.slice(0, 8)}...</span>
              <div class="device-meta">
                <span>Paired ${formatDate(d.created_at)}</span>
                <span>Expires ${formatDate(d.expires_at)}</span>
              </div>
            </div>
            <div style="display: flex; align-items: center; gap: var(--space-3);">
              <span class="device-status ${d.revoked ? 'revoked' : (d.consent_state ? 'active' : 'inactive')}">
                ${d.revoked ? 'Revoked' : (d.consent_state ? 'Active' : 'Inactive')}
              </span>
              ${!d.revoked ? `
                <button class="btn btn-ghost btn-sm" data-action="toggle-consent" data-device-id="${d.id}" data-consent="${d.consent_state}">
                  ${d.consent_state ? 'Disable' : 'Enable'} Tracking
                </button>
                <button class="btn btn-danger btn-sm" data-action="revoke" data-device-id="${d.id}">Revoke</button>
              ` : ''}
            </div>
          </li>
        `).join('')}
      </ul>
    `;

    this.bindDeviceActions(container);
  },

  bindDeviceActions(container) {
    container.querySelectorAll('[data-action="toggle-consent"]').forEach(btn => {
      btn.addEventListener('click', async (e) => {
        const deviceId = e.target.dataset.deviceId;
        const consent = e.target.dataset.consent === 'true';
        try {
          await api.patch(`/api/devices/${deviceId}/consent`, { granted: !consent });
          this.showSuccess(consent ? 'Tracking disabled' : 'Tracking enabled');
          this.loadDevices();
        } catch (err) {
          this.showError(err.message);
        }
      });
    });

    container.querySelectorAll('[data-action="revoke"]').forEach(btn => {
      btn.addEventListener('click', async (e) => {
        if (!confirm('Revoke this device? This cannot be undone.')) return;
        const deviceId = e.target.dataset.deviceId;
        try {
          await api.delete(`/api/devices/${deviceId}`);
          this.showSuccess('Device revoked');
          this.loadDevices();
        } catch (err) {
          this.showError(err.message);
        }
      });
    });
  },

  async generatePairingToken() {
    try {
      const res = await api.post('/api/devices/pair/token');
      const modal = document.getElementById('token-modal');
      document.getElementById('pairing-token').textContent = res.token;
      document.getElementById('token-expires').textContent = formatDateTime(res.expires_at);
      modal.classList.remove('hidden');
    } catch (err) {
      this.showError(err.message);
    }
  },

  copyToken() {
    const token = document.getElementById('pairing-token').textContent;
    navigator.clipboard.writeText(token).then(() => {
      this.showSuccess('Token copied to clipboard');
    });
  },

  // Preferences View
  async loadPreferences() {
    if (!state.user) return;

    document.getElementById('pref-quiet').checked = state.user.quiet_overview || false;
    document.getElementById('pref-reduced-motion').checked = state.user.reduced_motion || false;
    document.getElementById('account-email').textContent = state.user.email || '';
    document.getElementById('account-timezone').textContent = state.user.time_zone || 'UTC';
  },

  async savePreferences(formData) {
    const data = {
      quiet_overview: formData.elements.quiet_overview.checked,
      reduced_motion: formData.elements.reduced_motion.checked,
    };

    try {
      await api.patch('/api/auth/preferences', data);
      state.user = { ...state.user, ...data };
      this.renderUser();
      this.showSuccess('Preferences saved');
    } catch (err) {
      this.showError(err.message);
    }
  },

  async changePassword(current, newPass) {
    try {
      await api.post('/api/auth/password', { current_password: current, new_password: newPass });
      this.showSuccess('Password changed');
      document.getElementById('password-form').reset();
    } catch (err) {
      this.showError(err.message);
    }
  },

  // Modals
  closeModal(modalId) {
    document.getElementById(modalId)?.classList.add('hidden');
  },

  openModal(modalId) {
    document.getElementById(modalId)?.classList.remove('hidden');
  },

  // Notifications
  showError(message) {
    this.showToast(message, 'error');
  },

  showSuccess(message) {
    this.showToast(message, 'success');
  },

  showToast(message, type = 'info') {
    const container = document.getElementById('toast-container') || this.createToastContainer();
    const toast = document.createElement('div');
    toast.className = `toast toast-${type}`;
    toast.innerHTML = `
      <span>${escapeHtml(message)}</span>
      <button class="toast-close" aria-label="Dismiss">&times;</button>
    `;

    toast.querySelector('.toast-close').addEventListener('click', () => toast.remove());
    container.appendChild(toast);

    setTimeout(() => toast.remove(), 5000);
  },

  createToastContainer() {
    const container = document.createElement('div');
    container.id = 'toast-container';
    container.style.cssText = `
      position: fixed;
      bottom: var(--space-6);
      right: var(--space-6);
      z-index: 2000;
      display: flex;
      flex-direction: column;
      gap: var(--space-2);
    `;
    document.body.appendChild(container);
    return container;
  },

  // Initialize
  init() {
    this.initializeTimeZones();
    this.bindEvents();
    this.checkAuth();
  },

  initializeTimeZones() {
    const select = document.getElementById('reg-timezone');
    if (!select) return;

    const localTimeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    const timeZones = Intl.supportedValuesOf?.('timeZone') ?? [];
    if (!timeZones.includes('UTC')) timeZones.unshift('UTC');
    if (!timeZones.includes(localTimeZone)) timeZones.unshift(localTimeZone);

    for (const timeZone of timeZones) {
      const option = document.createElement('option');
      option.value = timeZone;
      option.textContent = timeZone;
      select.appendChild(option);
    }
    select.value = localTimeZone;
  },

  bindEvents() {
    // Auth forms
    document.getElementById('login-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const form = e.target;
      this.login(form.elements.email.value, form.elements.password.value)
        .catch(err => this.showError(err.message));
    });

    document.getElementById('register-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const form = e.target;
      this.register(
        form.elements.email.value,
        form.elements.password.value,
        form.elements.name.value,
        form.elements.time_zone.value
      ).catch(err => this.showError(err.message));
    });

    document.getElementById('show-register')?.addEventListener('click', (e) => {
      e.preventDefault();
      document.getElementById('login-form').classList.remove('active');
      document.getElementById('register-form').classList.add('active');
    });

    document.getElementById('show-login')?.addEventListener('click', (e) => {
      e.preventDefault();
      document.getElementById('register-form').classList.remove('active');
      document.getElementById('login-form').classList.add('active');
    });

    // Navigation
    document.addEventListener('click', (e) => {
      const target = e.target.closest('[data-nav], [data-view]');
      if (!target) return;
      e.preventDefault();
      this.navigate(target.dataset.nav || target.dataset.view);
    });

    // User menu
    document.getElementById('user-menu-btn')?.addEventListener('click', (e) => {
      e.stopPropagation();
      document.getElementById('user-dropdown').classList.toggle('hidden');
    });

    document.addEventListener('click', () => {
      document.getElementById('user-dropdown')?.classList.add('hidden');
    });

    document.getElementById('logout-btn')?.addEventListener('click', () => {
      this.logout();
    });

    // Focus actions
    document.getElementById('focus-start-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const form = e.target;
      const taskId = form.elements.task.value;
      const intent = form.elements.intent.value;
      const targetMinutes = form.elements.target_minutes.value ? parseInt(form.elements.target_minutes.value) : null;
      if (taskId) this.startFocus(taskId, intent, targetMinutes);
    });

    document.getElementById('focus-pause')?.addEventListener('click', () => this.pauseFocus());
    document.getElementById('focus-resume')?.addEventListener('click', () => this.resumeFocus());
    document.getElementById('focus-finish')?.addEventListener('click', () => this.openModal('finish-modal'));

    document.getElementById('finish-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const form = e.target;
      this.finishFocus(form.elements.outcome.value, form.elements.note.value);
      this.closeModal('finish-modal');
    });

    document.getElementById('checkpoint-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const form = e.target;
      this.addCheckpoint(form.elements.note.value);
      form.reset();
    });

    // Task modal
    document.getElementById('task-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      this.saveTask(e.target);
    });

    document.getElementById('new-task-btn')?.addEventListener('click', () => this.openTaskModal());
    document.getElementById('quick-add-task')?.addEventListener('click', () => this.openTaskModal());
    document.getElementById('task-modal-close')?.addEventListener('click', () => this.closeModal('task-modal'));
    document.getElementById('task-cancel')?.addEventListener('click', () => this.closeModal('task-modal'));

    // Plan modal
    document.getElementById('plan-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      this.savePlan(e.target);
    });

    document.getElementById('new-plan-btn')?.addEventListener('click', () => this.openPlanModal());
    document.getElementById('plan-modal-close')?.addEventListener('click', () => this.closeModal('plan-modal'));
    document.getElementById('plan-cancel')?.addEventListener('click', () => this.closeModal('plan-modal'));

    document.getElementById('add-task-to-plan')?.addEventListener('click', () => this.openModal('add-task-modal'));
    document.getElementById('add-task-modal-close')?.addEventListener('click', () => this.closeModal('add-task-modal'));

    document.getElementById('add-task-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const form = e.target;
      const taskId = form.elements.task.value;
      const planId = document.getElementById('plan-form').dataset.planId;

      try {
        await api.post(`/api/plans/${planId}/tasks`, { task_id: taskId });
        this.showSuccess('Task added to plan');
        this.closeModal('add-task-modal');
        this.openPlanModal(planId);
      } catch (err) {
        this.showError(err.message);
      }
    });

    // Load tasks for add-to-plan modal
    document.getElementById('add-task-modal')?.addEventListener('click', async (e) => {
      if (e.target.id === 'add-task-modal') return;
      const select = document.getElementById('plan-task-select');
      if (select.options.length <= 1) {
        const res = await api.get('/api/tasks?status=incomplete&status=in_progress&status=paused');
        select.innerHTML = '<option value="">Select a task...</option>' +
          (res.tasks || []).map(t => `<option value="${t.id}">${escapeHtml(t.title)}</option>`).join('');
      }
    });

    // Pairing token
    document.getElementById('generate-token-btn')?.addEventListener('click', () => this.generatePairingToken());
    document.getElementById('copy-token-btn')?.addEventListener('click', () => this.copyToken());
    document.getElementById('token-modal-close')?.addEventListener('click', () => this.closeModal('token-modal'));

    // Preferences
    document.getElementById('preferences-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      this.savePreferences(e.target);
    });

    document.getElementById('password-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const form = e.target;
      this.changePassword(form.elements.current.value, form.elements.new.value);
    });

    // Task filters
    document.getElementById('task-status-filter')?.addEventListener('change', (e) => {
      this.loadTasks({ status: e.target.value });
    });

    document.getElementById('task-search')?.addEventListener('input', debounce((e) => {
      this.loadTasks({ q: e.target.value });
    }, 300));

    // Modal backdrop clicks
    document.querySelectorAll('.modal-overlay').forEach(overlay => {
      overlay.addEventListener('click', (e) => {
        if (e.target === overlay) {
          overlay.classList.add('hidden');
        }
      });
    });

    // Keyboard shortcuts
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        document.querySelectorAll('.modal-overlay:not(.hidden)').forEach(m => m.classList.add('hidden'));
        document.getElementById('user-dropdown')?.classList.add('hidden');
      }
    });
  },
};

// Initialize app when DOM is ready
document.addEventListener('DOMContentLoaded', () => {
  app.init();
});

// Make app globally accessible for inline handlers
window.app = app;