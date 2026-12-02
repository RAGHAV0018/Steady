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

    const contentType = response.headers.get('content-type');
    const data = contentType?.includes('application/json') ? await response.json() : await response.text();

    if (response.status === 401) {
      const isAuthEndpoint = path.startsWith('/api/auth/login') || path.startsWith('/api/auth/register');
      if (!isAuthEndpoint) {
        app.showScreen('auth-screen');
      }
      throw new Error(data?.error || 'Session expired');
    }

    if (response.status === 403) {
      throw new Error(data?.error || 'Access denied');
    }

    if (response.status === 429) {
      throw new Error(data?.error || 'Too many requests. Please wait.');
    }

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
  focusElapsedMs: 0,
  focusSegmentStartedAt: null,
  focusState: 'idle', // idle, active, paused
  insightsMode: 'daily',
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

function parseCalendarDate(date) {
  if (typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date)) {
    const [year, month, day] = date.split('-').map(Number);
    return new Date(year, month - 1, day);
  }
  return new Date(date);
}

function formatDate(date) {
  return parseCalendarDate(date).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' });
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

function getLocalDate(timeZone = 'UTC') {
  return new Intl.DateTimeFormat('en-CA', { timeZone }).format(new Date());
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
    return this.loadView(viewId);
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
      this.applyPreferences();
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
    this.applyPreferences();
    this.showScreen('main-screen');
    this.renderUser();
    this.navigate('dashboard');
    this.showSuccess('Welcome back!');
  },

  async register(email, password, name, timeZone) {
    const res = await api.post('/api/auth/register', { email, password, name, time_zone: timeZone });
    state.user = res.user;
    this.applyPreferences();
    this.showScreen('main-screen');
    this.renderUser();
    this.navigate('dashboard');
    this.showSuccess('Account created!');
  },

  async logout() {
    await api.post('/api/auth/logout');
    state.user = null;
    api.csrfToken = null;
    this.clearFocusUI();
    this.applyPreferences();
    this.showScreen('auth-screen');
  },

  applyPreferences() {
    document.body.classList.toggle('quiet-overview', Boolean(state.user?.quiet_overview));
    document.body.classList.toggle('reduced-motion', Boolean(state.user?.reduced_motion));
  },

  renderUser() {
    const nameEl = document.getElementById('user-name');
    if (nameEl && state.user) {
      nameEl.textContent = state.user.name;
    }
  },

  // Dashboard
  async loadDashboard() {
    const today = getLocalDate(state.user?.time_zone || 'UTC');
    try {
      const [report, tasks, plan, focus] = await Promise.all([
        api.get(`/api/reports/daily/${today}`),
        api.get('/api/tasks?status=in_progress'),
        api.get('/api/plans/today'),
        api.get('/api/focus/current'),
      ]);

      if (focus.session) this.startFocusUI(focus.session);
      else if (focus.session === null) this.clearFocusUI();
      this.renderDashboardStats(report);
      this.renderActiveTasks(tasks.tasks || []);
      this.renderTodayPlan(plan.plan);
      this.renderFocusCard();
    } catch (err) {
      this.showError(`Could not load dashboard: ${err.message}`);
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
    const container = document.getElementById('recent-tasks-list');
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
      <div class="plan-item ${plan.frozen_at ? 'frozen' : ''}" data-task-id="${t.task_id}" data-version="${t.version}">
        <button type="button" class="plan-checkbox ${t.status === 'completed' ? 'completed' : ''}" data-action="toggle"
          aria-label="Mark ${escapeHtml(t.task_title)} ${t.status === 'completed' ? 'incomplete' : 'complete'}"
          aria-pressed="${t.status === 'completed'}"></button>
        <div class="plan-info">
          <div class="plan-title">${escapeHtml(t.task_title)}</div>
          <div class="plan-meta">${t.copied_estimate_minutes}min · ${t.project_name || 'No project'}</div>
        </div>
        <div class="plan-actions">
          <button class="btn btn-ghost btn-sm" data-action="focus" data-task-id="${t.task_id}">Focus</button>
        </div>
      </div>
    `).join('');
    this.bindTaskActions(container);
  },

  renderFocusCard() {
    const card = document.getElementById('focus-card');
    if (!card) return;

    card.querySelector('.focus-empty')?.classList.toggle('hidden', Boolean(state.activeFocus));
    document.getElementById('dashboard-focus-active')?.classList.toggle('hidden', !state.activeFocus);
    if (state.activeFocus) this.updateFocusActiveUI(state.activeFocus);
  },

  // Focus Space
  async loadFocus() {
    try {
      const tasksRes = await api.get('/api/tasks');
      const availableTasks = (tasksRes.tasks || []).filter(task =>
        ['incomplete', 'in_progress', 'paused'].includes(task.status)
      );
      this.renderFocusTaskSelect(availableTasks);

      // Check for active session
      const sessionsRes = await api.get('/api/focus/current');
      if (sessionsRes.session) {
        this.startFocusUI(sessionsRes.session);
        await this.loadCheckpoints(sessionsRes.session.task_id);
      } else {
        this.clearFocusUI();
      }
      await this.loadHistory();
    } catch (err) {
      console.error('Focus load error:', err);
      this.showError(`Could not load focus session: ${err.message}`);
    }
  },

  renderFocusTaskSelect(tasks) {
    const select = document.getElementById('focus-task-select');
    if (!select) return;

    select.innerHTML = '<option value="">Select a task...</option>' +
      tasks.map(t => `<option value="${t.id}" data-title="${escapeHtml(t.title)}" data-estimate="${t.estimate_minutes || 0}">${escapeHtml(t.title)} (${escapeHtml(t.project_name || 'No project')})</option>`).join('');
  },

  async startFocus(taskId, targetMinutes, taskTitle) {
    try {
      const res = await api.post('/api/focus/start', {
        task_id: taskId,
        target_duration_minutes: targetMinutes,
        request_key: generateId(),
      });
      this.startFocusUI({ ...res.session, task_title: taskTitle });
      await this.loadCheckpoints(taskId);
    } catch (err) {
      this.showError(err.message);
    }
  },

  startFocusUI(session) {
    clearInterval(state.timerInterval);
    state.activeFocus = session;
    state.focusState = session.state || 'active';
    const segments = session.segments || [];
    const now = Date.now();
    state.focusElapsedMs = segments.reduce((elapsed, segment) => {
      const start = Date.parse(segment.started_at);
      const end = segment.ended_at ? Date.parse(segment.ended_at) : now;
      return elapsed + Math.max(0, end - start);
    }, 0);
    const openSegment = [...segments].reverse().find(segment => !segment.ended_at);
    state.focusSegmentStartedAt = state.focusState === 'active'
      ? (openSegment ? Date.parse(openSegment.started_at) : now)
      : null;

    const card = document.getElementById('focus-card');
    const setup = document.getElementById('focus-setup');
    const dashboardActive = document.getElementById('dashboard-focus-active');
    const focusActive = document.getElementById('focus-active');

    if (card) {
      card.querySelector('.focus-empty')?.classList.add('hidden');
      dashboardActive?.classList.remove('hidden');
    }
    setup?.classList.add('hidden');
    focusActive?.classList.remove('hidden');

    this.updateFocusActiveUI(session);
    if (state.focusState === 'active') this.startTimer();
  },

  updateFocusActiveUI(session) {
    const targetMinutes = session.target_duration_minutes || 25;
    const progress = Math.min(100, (this.getElapsedMs() / (targetMinutes * 60 * 1000)) * 100);
    const controls = [
      ['dashboard-focus-task-title', session.task_title || 'Focus Session'],
      ['focus-active-title', session.task_title || 'Focus Session'],
      ['dashboard-focus-state', state.focusState === 'paused' ? 'Paused' : 'Active'],
      ['focus-active-state', state.focusState === 'paused' ? 'Paused' : 'Active'],
      ['dashboard-focus-progress-text', `${Math.round(progress)}% of target`],
      ['focus-progress-text', `${Math.round(progress)}% of target`],
    ];
    for (const [id, text] of controls) {
      const element = document.getElementById(id);
      if (element) element.textContent = text;
    }

    for (const id of ['dashboard-focus-state', 'focus-active-state']) {
      const element = document.getElementById(id);
      if (element) element.className = `focus-state ${state.focusState}`;
    }
    for (const id of ['pause-focus-btn', 'focus-pause-btn']) {
      document.getElementById(id)?.classList.toggle('hidden', state.focusState !== 'active');
    }
    for (const id of ['dashboard-focus-resume', 'focus-resume-btn']) {
      document.getElementById(id)?.classList.toggle('hidden', state.focusState !== 'paused');
    }
    for (const id of ['dashboard-focus-progress-fill', 'focus-progress-fill']) {
      const element = document.getElementById(id);
      if (element) element.style.width = `${progress}%`;
    }
    this.renderSegmentsList(session.segments || []);
    this.updateTimerDisplay();
  },

  renderSegmentsList(segments) {
    const container = document.getElementById('segments-list');
    if (!container) return;
    if (!segments || segments.length === 0) {
      container.innerHTML = '<li class="segment-item"><span>No segments yet</span></li>';
      return;
    }
    container.innerHTML = segments.map((seg, idx) => {
      const startText = formatTime(seg.started_at);
      const endText = seg.ended_at ? formatTime(seg.ended_at) : 'Active';
      const durMin = seg.ended_at
        ? Math.max(0, Math.round((Date.parse(seg.ended_at) - Date.parse(seg.started_at)) / 60000))
        : Math.max(0, Math.round((Date.now() - Date.parse(seg.started_at)) / 60000));
      return `<li class="segment-item"><span>Segment ${idx + 1}: ${startText} – ${endText}</span><span>${formatDuration(durMin)}</span></li>`;
    }).join('');
  },

  getElapsedMs() {
    const currentSegment = state.focusState === 'active' && state.focusSegmentStartedAt
      ? Date.now() - state.focusSegmentStartedAt
      : 0;
    return state.focusElapsedMs + currentSegment;
  },

  startTimer() {
    this.updateTimerDisplay();
    clearInterval(state.timerInterval);
    state.timerInterval = setInterval(() => this.updateTimerDisplay(), 1000);
  },

  updateTimerDisplay() {
    const elapsed = this.getElapsedMs();
    const minutes = Math.floor(elapsed / 60000);
    const seconds = Math.floor((elapsed % 60000) / 1000);
    const text = `${minutes.toString().padStart(2, '0')}:${seconds.toString().padStart(2, '0')}`;
    for (const id of ['dashboard-focus-timer', 'focus-timer']) {
      const element = document.getElementById(id);
      if (element) element.textContent = text;
    }
  },

  async pauseFocus() {
    if (!state.activeFocus || state.focusState !== 'active') return;
    try {
      const res = await api.post('/api/focus/pause', {
        session_id: state.activeFocus.id,
        request_key: state.activeFocus.request_key,
      });
      if (res.segments) state.activeFocus.segments = res.segments;
      state.focusElapsedMs = this.getElapsedMs();
      state.focusSegmentStartedAt = null;
      state.focusState = 'paused';
      clearInterval(state.timerInterval);
      this.updateFocusActiveUI(state.activeFocus);
    } catch (err) {
      this.showError(err.message);
    }
  },

  async resumeFocus() {
    if (!state.activeFocus || state.focusState !== 'paused') return;
    try {
      const res = await api.post('/api/focus/resume', {
        session_id: state.activeFocus.id,
        request_key: state.activeFocus.request_key,
      });
      if (res.segments) state.activeFocus.segments = res.segments;
      state.focusState = 'active';
      state.focusSegmentStartedAt = Date.now();
      this.startTimer();
      this.updateFocusActiveUI(state.activeFocus);
    } catch (err) {
      this.showError(err.message);
    }
  },

  async finishFocus() {
    if (!state.activeFocus) return;
    try {
      await api.post('/api/focus/finish', {
        session_id: state.activeFocus.id,
        request_key: state.activeFocus.request_key,
      });
      clearInterval(state.timerInterval);
      state.timerInterval = null;
      state.activeFocus = null;
      state.focusState = 'idle';
      state.focusElapsedMs = 0;
      state.focusSegmentStartedAt = null;
      this.clearFocusUI();
      this.closeModal('finish-modal');
      this.showSuccess('Focus session completed!');
      await Promise.all([this.loadDashboard(), this.loadTasks(), this.loadPlans(), this.loadFocus()]);
    } catch (err) {
      this.showError(err.message);
    }
  },

  clearFocusUI() {
    clearInterval(state.timerInterval);
    state.timerInterval = null;
    state.activeFocus = null;
    state.focusState = 'idle';
    state.focusElapsedMs = 0;
    state.focusSegmentStartedAt = null;
    document.getElementById('focus-card')?.querySelector('.focus-empty')?.classList.remove('hidden');
    document.getElementById('dashboard-focus-active')?.classList.add('hidden');
    document.getElementById('focus-setup')?.classList.remove('hidden');
    document.getElementById('focus-active')?.classList.add('hidden');
    document.getElementById('checkpoint-form')?.classList.add('hidden');
    const segList = document.getElementById('segments-list');
    if (segList) segList.innerHTML = '';
  },

  async addCheckpoint(note) {
    if (!state.activeFocus) {
      this.showError('Start a focus session before adding a checkpoint.');
      return;
    }
    try {
      await api.post('/api/focus/checkpoint', { task_id: state.activeFocus.task_id, note });
      document.getElementById('checkpoint-form')?.classList.add('hidden');
      document.getElementById('checkpoint-form')?.reset();
      await this.loadCheckpoints(state.activeFocus.task_id);
      this.showSuccess('Checkpoint saved');
    } catch (err) {
      this.showError(err.message);
    }
  },

  async loadCheckpoints(taskId) {
    if (!taskId) return;
    try {
      const result = await api.get(`/api/focus/checkpoints/${taskId}`);
      const container = document.getElementById('checkpoints-list');
      if (!container) return;
      container.innerHTML = (result.checkpoints || []).map(checkpoint =>
        `<li class="checkpoint-item"><div class="checkpoint-time">${formatDateTime(checkpoint.created_at)}</div><div class="checkpoint-note">${escapeHtml(checkpoint.note)}</div></li>`
      ).join('');
    } catch (err) {
      this.showError(`Could not load checkpoints: ${err.message}`);
    }
  },

  // Tasks View
  async loadTasks(filters = null) {
    try {
      await this.loadProjectsForFilter();
      if (filters === null) {
        filters = {
          status: document.getElementById('task-filter-status')?.value || '',
          project_id: document.getElementById('task-filter-project')?.value || '',
          q: document.getElementById('task-search')?.value.trim() || '',
        };
      }
      const params = new URLSearchParams(
        Object.fromEntries(Object.entries(filters).filter(([, value]) => value))
      );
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
        <button type="button" class="task-checkbox ${task.status === 'completed' ? 'completed' : ''}"
          aria-label="Mark ${escapeHtml(task.title)} ${task.status === 'completed' ? 'incomplete' : 'complete'}"
          aria-pressed="${task.status === 'completed'}" data-action="toggle"></button>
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
        const taskItem = e.currentTarget.closest('.task-item, .plan-item');
        const taskId = taskItem.dataset.taskId;
        const checkbox = taskItem.querySelector('[data-action="toggle"]');
        const completed = checkbox.getAttribute('aria-pressed') === 'true';
        this.toggleTask(taskId, !completed, Number(taskItem.dataset.version));
      });
    });

    container.querySelectorAll('[data-action="edit"]').forEach(btn => {
      btn.addEventListener('click', (e) => {
        const taskItem = e.currentTarget.closest('.task-item');
        const taskId = taskItem.dataset.taskId;
        this.openTaskModal(taskId);
      });
    });

    container.querySelectorAll('[data-action="delete"]').forEach(btn => {
      btn.addEventListener('click', (e) => {
        const taskItem = e.currentTarget.closest('.task-item');
        const taskId = taskItem.dataset.taskId;
        this.deleteTask(taskId);
      });
    });

    container.querySelectorAll('[data-action="focus"]').forEach(btn => {
      btn.addEventListener('click', (e) => {
        this.focusOnTask(e.currentTarget.dataset.taskId);
      });
    });
  },

  async toggleTask(taskId, completed, version) {
    try {
      const newStatus = completed ? 'completed' : 'incomplete';
      await api.patch(`/api/tasks/${taskId}`, { status: newStatus, version });
      await Promise.all([this.loadTasks(), this.loadDashboard(), this.loadPlans()]);
    } catch (err) {
      this.showError(err.message);
    }
  },

  async focusOnTask(taskId) {
    await this.navigate('focus');
    const select = document.getElementById('focus-task-select');
    if (select && !state.activeFocus) select.value = taskId;
  },

  async loadProjectsForFilter() {
    const select = document.getElementById('task-filter-project');
    if (!select) return;
    try {
      const current = select.value;
      const result = await api.get('/api/projects');
      select.innerHTML = '<option value="">All projects</option>' +
        (result.projects || []).map(project =>
          `<option value="${project.id}">${escapeHtml(project.name)}</option>`
        ).join('');
      select.value = current;
    } catch (err) {
      this.showError(`Could not load projects: ${err.message}`);
    }
  },

  async deleteTask(taskId) {
    if (!confirm('Delete this task? This cannot be undone.')) return;
    try {
      await api.delete(`/api/tasks/${taskId}`);
      await Promise.all([this.loadTasks(), this.loadDashboard(), this.loadPlans()]);
      this.showSuccess('Task deleted');
    } catch (err) {
      this.showError(err.message);
    }
  },

  async openTaskModal(taskId = null) {
    const form = document.getElementById('task-form');
    const title = document.getElementById('task-modal-heading');

    form.reset();
    form.dataset.taskId = taskId || '';
    form.dataset.version = '';
    const controls = [...form.querySelectorAll('input, select, button')];
    controls.forEach(control => { control.disabled = true; });
    this.openModal('task-modal');

    try {
      await Promise.all([
        this.loadProjectsForSelect(),
        this.loadParentTasksForSelect(taskId),
      ]);
      if (taskId) {
        title.textContent = 'Edit Task';
        const res = await api.get(`/api/tasks/${taskId}`);
        const task = res.task;
        form.elements.title.value = task.title;
        form.elements.estimate_minutes.value = task.estimate_minutes || 30;
        form.elements.project_id.value = task.project_id || '';
        form.elements.parent_task_id.value = task.parent_task_id || '';
        form.elements.status.value = task.status;
        form.dataset.version = task.version;
      } else {
        title.textContent = 'New Task';
      }
    } catch (err) {
      this.closeModal('task-modal');
      this.showError(`Could not open task: ${err.message}`);
      return;
    }
    controls.forEach(control => { control.disabled = false; });
  },

  async loadProjectsForSelect() {
    const res = await api.get('/api/projects');
    const select = document.getElementById('task-modal-project');
    if (select) {
      const current = select.value;
      select.innerHTML = '<option value="">No project</option>' +
        (res.projects || []).map(p => `<option value="${p.id}">${escapeHtml(p.name)}</option>`).join('');
      select.value = current;
    }
  },

  async loadParentTasksForSelect(excludeTaskId = null) {
    const res = await api.get('/api/tasks');
    const select = document.getElementById('task-modal-parent');
    if (select) {
      const current = select.value;
      const eligible = (res.tasks || []).filter(t => t.id !== excludeTaskId);
      select.innerHTML = '<option value="">No parent</option>' +
        eligible.map(t => `<option value="${t.id}">${escapeHtml(t.title)}</option>`).join('');
      select.value = current;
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
      await Promise.all([this.loadTasks(), this.loadDashboard()]);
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
      this.showError(`Could not load plans: ${err.message}`);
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
              <span>${Number(plan.task_count)} task${Number(plan.task_count) === 1 ? '' : 's'}</span>
              ${plan.frozen_at ? `<span>Frozen ${formatTime(plan.frozen_at)}</span>` : ''}
            </div>
          </div>
          <div class="plan-actions">
            ${!plan.frozen_at ? `
              <button class="btn btn-primary btn-sm" data-action="freeze" data-plan-id="${plan.id}">Freeze Plan</button>
              <button class="btn btn-secondary btn-sm" data-action="manage" data-plan-id="${plan.id}">Manage tasks</button>
            ` : `
              <button class="btn btn-secondary btn-sm" data-action="manage" data-plan-id="${plan.id}">View plan</button>
            `}
          </div>
        </div>
      </div>
    `).join('');

    this.bindPlanActions(container);
  },

  bindPlanActions(container) {
    container.querySelectorAll('[data-action="freeze"]').forEach(btn => {
      btn.addEventListener('click', (e) => {
        const planId = e.currentTarget.dataset.planId;
        this.freezePlan(planId);
      });
    });

    container.querySelectorAll('[data-action="manage"]').forEach(btn => {
      btn.addEventListener('click', (e) => {
        this.openPlanDetails(e.currentTarget.dataset.planId);
      });
    });
  },

  async freezePlan(planId) {
    try {
      await api.post(`/api/plans/${planId}/freeze`, { plan_id: planId });
      this.showSuccess('Plan frozen for the day');
      await Promise.all([this.loadPlans(), this.loadDashboard()]);
    } catch (err) {
      this.showError(err.message);
    }
  },

  openPlanModal() {
    const form = document.getElementById('plan-form');
    const title = document.getElementById('plan-modal-title');

    form.reset();
    title.textContent = 'New Plan';
    form.elements.plan_date.value = getLocalDate(state.user?.time_zone || 'UTC');
    this.openModal('plan-modal');
  },

  async openPlanDetails(planId) {
    const modal = document.getElementById('plan-detail-modal');
    const content = document.getElementById('plan-detail-content');
    const addTaskField = document.getElementById('plan-add-task-field');
    content.innerHTML = '<p class="placeholder">Loading plan...</p>';
    addTaskField.classList.add('hidden');
    modal.dataset.planId = planId;
    this.openModal('plan-detail-modal');
    try {
      const result = await api.get(`/api/plans/${planId}`);
      const plan = result.plan;
      const tasks = result.tasks || [];
      const frozen = Boolean(plan.frozen_at);
      modal.dataset.planId = planId;
      document.getElementById('plan-detail-title').textContent =
        `${formatDate(plan.plan_date)} · ${frozen ? 'Frozen' : 'Draft'}`;
      addTaskField.classList.toggle('hidden', frozen);
      content.innerHTML = tasks.length
        ? `<div class="plan-tasks">${tasks.map(task => `
            <div class="plan-task-item" data-task-id="${task.task_id}">
              <div class="plan-task-content">
                <div class="plan-task-title">${escapeHtml(task.title)}</div>
                <div class="plan-task-meta">${task.copied_estimate_minutes}min · ${escapeHtml(task.status)}</div>
              </div>
              ${!frozen ? `<button type="button" class="task-action-btn delete" data-action="remove-plan-task" aria-label="Remove ${escapeHtml(task.title)} from plan">&times;</button>` : ''}
            </div>`).join('')}</div>`
        : '<p class="placeholder">No tasks in this plan yet.</p>';

      const select = document.getElementById('plan-task-select');
      if (!frozen) {
        const taskResult = await api.get('/api/tasks');
        const existingIds = new Set(tasks.map(task => task.task_id));
        const availableTasks = (taskResult.tasks || []).filter(task =>
          task.status !== 'completed' && !existingIds.has(task.id)
        );
        select.innerHTML = '<option value="">Select a task...</option>' +
          availableTasks.map(task => `<option value="${task.id}">${escapeHtml(task.title)}</option>`).join('');
      }

      content.querySelectorAll('[data-action="remove-plan-task"]').forEach(button => {
        button.addEventListener('click', () =>
          this.removeFromPlan(planId, button.closest('.plan-task-item').dataset.taskId)
        );
      });
    } catch (err) {
      content.innerHTML = `<p class="error">${escapeHtml(`Could not load plan: ${err.message}`)}</p>`;
      this.showError(`Could not open plan: ${err.message}`);
    }
  },

  async addTaskToPlan() {
    const modal = document.getElementById('plan-detail-modal');
    const select = document.getElementById('plan-task-select');
    const planId = modal.dataset.planId;
    if (!select.value) {
      this.showError('Select a task to add.');
      return;
    }
    try {
      await api.post(`/api/plans/${planId}/tasks`, {
        task_id: select.value,
        position: document.querySelectorAll('#plan-detail-content .plan-task-item').length,
      });
      this.showSuccess('Task added to plan');
      await Promise.all([this.loadPlans(), this.loadDashboard()]);
      await this.openPlanDetails(planId);
    } catch (err) {
      this.showError(err.message);
    }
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
    try {
      const result = await api.post('/api/plans', { plan_date: formData.elements.plan_date.value });
      this.closeModal('plan-modal');
      this.showSuccess('Plan created');
      await Promise.all([this.loadPlans(), this.loadDashboard()]);
      await this.openPlanDetails(result.plan.id);
    } catch (err) {
      this.showError(err.message);
    }
  },

  async removeFromPlan(planId, taskId) {
    try {
      await api.delete(`/api/plans/${planId}/tasks/${taskId}`);
      await Promise.all([this.loadPlans(), this.loadDashboard()]);
      await this.openPlanDetails(planId);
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
      this.showError(`Could not load focus history: ${err.message}`);
    }
  },

  renderHistoryList(sessions) {
    const container = document.getElementById('focus-history-list');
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
                <span>${formatDateTime(s.created_at)}</span>
                <span>${s.segment_count} segments</span>
                ${s.outcome ? `<span>${s.outcome}</span>` : ''}
              </div>
            </div>
            <span class="history-duration">${formatDuration(Math.round(Number(s.total_seconds) / 60))}</span>
          </li>
        `).join('')}
      </ul>
    `;
  },

  // Insights View
  async loadInsights() {
    const dateInput = document.getElementById('insights-date');
    const date = dateInput.value || getLocalDate(state.user?.time_zone || 'UTC');
    if (!dateInput.value) dateInput.value = date;
    try {
      const daily = await api.get(`/api/reports/daily/${date}`);
      const weekly = state.insightsMode === 'weekly'
        ? await api.get(`/api/reports/weekly/${date}`)
        : { daily: [] };
      this.renderInsights(daily, weekly);
    } catch (err) {
      this.showError(`Could not load insights: ${err.message}`);
    }
  },

  renderInsights(daily, weekly) {
    const plan = daily.plan_completion || {};
    const report = document.getElementById('daily-report');
    report.innerHTML = `
      <div class="stats-grid">
        <div class="stat"><span class="stat-value">${formatDuration(daily.recorded_work_minutes || 0)}</span><span class="stat-label">Recorded work</span></div>
        <div class="stat"><span class="stat-value">${formatDuration(daily.browser_active_minutes || 0)}</span><span class="stat-label">Browser active</span></div>
        <div class="stat"><span class="stat-value">${plan.completed_tasks || 0}/${plan.total_tasks || 0}</span><span class="stat-label">Planned tasks completed</span></div>
        <div class="stat"><span class="stat-value">${daily.postponements || 0}</span><span class="stat-label">Postponed</span></div>
      </div>
      <p>Highest stress: ${daily.highest_stress ? `${daily.highest_stress.value}/5 at ${formatTime(daily.highest_stress.time)}` : 'No check-ins'}</p>
      <p>Lowest focus: ${daily.lowest_focus ? `${daily.lowest_focus.value}/5 at ${formatTime(daily.lowest_focus.time)}` : 'No check-ins'}</p>
    `;

    const weeklyMode = state.insightsMode === 'weekly';
    document.getElementById('daily-report-card').classList.toggle('hidden', weeklyMode);
    document.getElementById('weekly-report').classList.toggle('hidden', !weeklyMode);
    document.getElementById('hourly-report-card').classList.toggle('hidden', weeklyMode);
    document.getElementById('domain-report-card').classList.toggle('hidden', weeklyMode);
    document.getElementById('insights-weekly').textContent = weeklyMode ? 'Daily' : 'Weekly';
    this.renderHourlyActivity(daily.hourly_activity || []);
    this.renderDomainBreakdown(daily.domain_totals || {});
    if (weeklyMode) this.renderWeeklyChart(weekly.daily || []);
  },

  renderHourlyActivity(hours) {
    const container = document.getElementById('hourly-chart');
    if (!container) return;
    const maxMinutes = Math.max(...hours, 1);
    container.innerHTML = `
      <div class="chart-container">
        ${hours.map((minutes, hour) => `
          <div class="chart-bar" style="height: ${(minutes / maxMinutes) * 100}%;" data-value="${formatDuration(minutes)}" title="${hour}:00 · ${formatDuration(minutes)}"></div>
        `).join('')}
      </div>
      <div class="chart-labels">${hours.map((_, hour) => `<span>${hour}</span>`).join('')}</div>
    `;
  },

  renderWeeklyChart(dailyData) {
    const container = document.getElementById('weekly-chart');
    if (!container) return;

    const maxMinutes = Math.max(...dailyData.map(d => Number(d.recorded_minutes)), 1);

    container.innerHTML = `
      <div class="chart-container">
        ${dailyData.map(d => `
          <div class="chart-bar" style="height: ${(Number(d.recorded_minutes) / maxMinutes) * 100}%;" data-value="${formatDuration(Number(d.recorded_minutes))}" title="${formatDate(d.date)} · ${formatDuration(Number(d.recorded_minutes))}"></div>
        `).join('')}
      </div>
      <div class="chart-labels">
        ${dailyData.map(d => `<span>${parseCalendarDate(d.date).toLocaleDateString([], { weekday: 'short' })}</span>`).join('')}
      </div>
    `;
  },

  renderDomainBreakdown(domains) {
    const container = document.getElementById('domain-chart');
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
      this.showError(`Could not load paired devices: ${err.message}`);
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
        const deviceId = e.currentTarget.dataset.deviceId;
        const consent = e.currentTarget.dataset.consent === 'true';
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
        const deviceId = e.currentTarget.dataset.deviceId;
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
      document.getElementById('pairing-token').textContent = res.token;
      document.getElementById('token-expires').textContent = formatDateTime(res.expires_at);
      document.getElementById('token-display').classList.remove('hidden');
      this.showSuccess('Pairing token generated');
    } catch (err) {
      this.showError(err.message);
    }
  },

  async copyToken() {
    const token = document.getElementById('pairing-token').textContent;
    try {
      await navigator.clipboard.writeText(token);
      this.showSuccess('Token copied to clipboard');
    } catch (err) {
      this.showError(`Could not copy token: ${err.message}`);
    }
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
      this.applyPreferences();
      this.renderUser();
      this.showSuccess('Preferences saved');
    } catch (err) {
      this.showError(err.message);
    }
  },

  async deleteAccount() {
    const confirmed = confirm('Delete your account and all associated data? This cannot be undone.');
    if (!confirmed) return;
    try {
      await api.delete('/api/auth/account');
      state.user = null;
      api.csrfToken = null;
      this.clearFocusUI();
      this.applyPreferences();
      this.showScreen('auth-screen');
      document.getElementById('login-form').reset();
      this.showSuccess('Account deleted');
    } catch (err) {
      this.showError(err.message);
    }
  },

  // Modals
  closeModal(modalId) {
    document.getElementById(modalId)?.classList.add('hidden');
    if (!document.querySelector('.modal:not(.hidden)')) {
      document.getElementById('modal-overlay')?.classList.add('hidden');
    }
  },

  openModal(modalId) {
    const modal = document.getElementById(modalId);
    if (!modal) throw new Error(`Unknown modal: ${modalId}`);
    document.getElementById('modal-overlay')?.classList.remove('hidden');
    modal.classList.remove('hidden');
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
      const dropdown = document.getElementById('user-dropdown');
      const isOpen = dropdown.classList.toggle('hidden') === false;
      e.currentTarget.setAttribute('aria-expanded', String(isOpen));
    });

    document.addEventListener('click', () => {
      document.getElementById('user-dropdown')?.classList.add('hidden');
      document.getElementById('user-menu-btn')?.setAttribute('aria-expanded', 'false');
    });

    document.getElementById('logout-btn')?.addEventListener('click', () => {
      this.logout();
    });

    // Focus actions
    document.getElementById('focus-start-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const form = e.target;
      const taskId = form.elements.task.value;
      const selected = form.elements.task.selectedOptions[0];
      const taskTitle = selected?.dataset.title || selected?.textContent || 'Focus Session';
      const targetMinutes = parseInt(form.elements.target_minutes.value, 10);
      if (taskId) this.startFocus(taskId, targetMinutes, taskTitle);
    });

    ['pause-focus-btn', 'focus-pause-btn'].forEach(id =>
      document.getElementById(id)?.addEventListener('click', () => this.pauseFocus())
    );
    ['dashboard-focus-resume', 'focus-resume-btn'].forEach(id =>
      document.getElementById(id)?.addEventListener('click', () => this.resumeFocus())
    );
    ['finish-focus-btn', 'focus-finish-btn'].forEach(id =>
      document.getElementById(id)?.addEventListener('click', () => this.openModal('finish-modal'))
    );
    ['checkpoint-btn', 'focus-checkpoint-btn'].forEach(id =>
      document.getElementById(id)?.addEventListener('click', async () => {
        await this.navigate('focus');
        document.getElementById('checkpoint-form')?.classList.remove('hidden');
        document.getElementById('checkpoint-note')?.focus();
      })
    );
    document.getElementById('quick-start-focus')?.addEventListener('click', () => this.navigate('focus'));
    document.getElementById('start-first-focus')?.addEventListener('click', () => this.navigate('focus'));
    document.getElementById('finish-modal-close')?.addEventListener('click', () => this.closeModal('finish-modal'));
    document.getElementById('finish-cancel')?.addEventListener('click', () => this.closeModal('finish-modal'));
    document.getElementById('finish-confirm')?.addEventListener('click', () => this.finishFocus());

    document.getElementById('checkpoint-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      await this.addCheckpoint(e.target.elements.note.value);
    });

    // Task modal
    document.getElementById('task-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      this.saveTask(e.target);
    });

    document.getElementById('new-task-btn')?.addEventListener('click', () => this.openTaskModal());
    document.getElementById('quick-add-task')?.addEventListener('click', () => this.openTaskModal());
    document.getElementById('task-modal-close')?.addEventListener('click', () => this.closeModal('task-modal'));
    document.getElementById('task-modal-cancel')?.addEventListener('click', () => this.closeModal('task-modal'));

    // Plan modal
    document.getElementById('plan-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      this.savePlan(e.target);
    });

    document.getElementById('new-plan-btn')?.addEventListener('click', () => this.openPlanModal());
    document.getElementById('plan-modal-close')?.addEventListener('click', () => this.closeModal('plan-modal'));
    document.getElementById('plan-modal-cancel')?.addEventListener('click', () => this.closeModal('plan-modal'));
    document.getElementById('plan-detail-close')?.addEventListener('click', () => this.closeModal('plan-detail-modal'));
    document.getElementById('add-task-to-plan')?.addEventListener('click', () => this.addTaskToPlan());

    // Pairing token
    document.getElementById('generate-token-btn')?.addEventListener('click', () => this.generatePairingToken());
    document.getElementById('copy-token-btn')?.addEventListener('click', () => this.copyToken());

    // Preferences
    document.getElementById('preferences-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      this.savePreferences(e.target);
    });
    document.getElementById('delete-account-btn')?.addEventListener('click', () => this.deleteAccount());

    // Task filters
    const loadFilteredTasks = () => this.loadTasks({
      status: document.getElementById('task-filter-status').value,
      project_id: document.getElementById('task-filter-project').value,
      q: document.getElementById('task-search').value.trim(),
    });
    document.getElementById('task-filter-status')?.addEventListener('change', loadFilteredTasks);
    document.getElementById('task-filter-project')?.addEventListener('change', loadFilteredTasks);

    document.getElementById('task-search')?.addEventListener('input', debounce(loadFilteredTasks, 300));

    document.getElementById('insights-date')?.addEventListener('change', () => this.loadInsights());
    document.getElementById('insights-weekly')?.addEventListener('click', () => {
      state.insightsMode = state.insightsMode === 'daily' ? 'weekly' : 'daily';
      this.loadInsights();
    });

    // Modal backdrop clicks
    document.querySelectorAll('.modal').forEach(modal => {
      modal.addEventListener('click', (e) => {
        if (e.target === modal) this.closeModal(modal.id);
      });
    });
    document.getElementById('modal-overlay')?.addEventListener('click', () => {
      document.querySelectorAll('.modal:not(.hidden)').forEach(modal => modal.classList.add('hidden'));
      document.getElementById('modal-overlay').classList.add('hidden');
    });

    // Keyboard shortcuts
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        document.querySelectorAll('.modal:not(.hidden)').forEach(m => m.classList.add('hidden'));
        document.getElementById('modal-overlay')?.classList.add('hidden');
        document.getElementById('user-dropdown')?.classList.add('hidden');
        document.getElementById('user-menu-btn')?.setAttribute('aria-expanded', 'false');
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