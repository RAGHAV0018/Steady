/**
 * Steady Extension - Background Service Worker
 * Handles tab observation, activity tracking, and API communication
 */

// Configuration
const CONFIG = {
  API_BASE: 'http://localhost:3000', // Configure via options page
  BATCH_INTERVAL_MS: 30000, // 30 seconds
  IDLE_THRESHOLD_MS: 60000, // 1 minute
  HEARTBEAT_INTERVAL_MS: 60000, // 1 minute
  MAX_RETRIES: 3,
};

// State
let state = {
  deviceId: null,
  userId: null,
  token: null,
  timeZone: 'UTC',
  consentState: false,
  consentEpoch: 0,
  revoked: false,
  currentTabId: null,
  currentTabUrl: null,
  currentTabTitle: null,
  currentDomain: null,
  lastActiveTime: Date.now(),
  isIdle: false,
  eventBuffer: [],
  batchTimer: null,
  heartbeatTimer: null,
  idleCheckTimer: null,
};

// Storage keys
const STORAGE_KEYS = {
  DEVICE: 'steady_device',
  TOKEN: 'steady_token',
  CONSENT: 'steady_consent',
  CONFIG: 'steady_config',
};

// ============================================
// Storage Helpers
// ============================================
async function loadState() {
  const [device, token, consent, config] = await Promise.all([
    chrome.storage.local.get(STORAGE_KEYS.DEVICE),
    chrome.storage.local.get(STORAGE_KEYS.TOKEN),
    chrome.storage.local.get(STORAGE_KEYS.CONSENT),
    chrome.storage.local.get(STORAGE_KEYS.CONFIG),
  ]);

  if (device[STORAGE_KEYS.DEVICE]) {
    Object.assign(state, device[STORAGE_KEYS.DEVICE]);
  }
  if (token[STORAGE_KEYS.TOKEN]) {
    state.token = token[STORAGE_KEYS.TOKEN];
  }
  if (consent[STORAGE_KEYS.CONSENT]) {
    Object.assign(state, consent[STORAGE_KEYS.CONSENT]);
  }
  if (config[STORAGE_KEYS.CONFIG]) {
    Object.assign(CONFIG, config[STORAGE_KEYS.CONFIG]);
  }
}

async function saveState() {
  await Promise.all([
    chrome.storage.local.set({ [STORAGE_KEYS.DEVICE]: {
      deviceId: state.deviceId,
      userId: state.userId,
      timeZone: state.timeZone,
    }}),
    chrome.storage.local.set({ [STORAGE_KEYS.TOKEN]: state.token }),
    chrome.storage.local.set({ [STORAGE_KEYS.CONSENT]: {
      consentState: state.consentState,
      consentEpoch: state.consentEpoch,
      revoked: state.revoked,
    }}),
  ]);
}

async function clearState() {
  await chrome.storage.local.remove([STORAGE_KEYS.DEVICE, STORAGE_KEYS.TOKEN, STORAGE_KEYS.CONSENT]);
  state = {
    deviceId: null,
    userId: null,
    token: null,
    timeZone: 'UTC',
    consentState: false,
    consentEpoch: 0,
    revoked: false,
    currentTabId: null,
    currentTabUrl: null,
    currentTabTitle: null,
    currentDomain: null,
    lastActiveTime: Date.now(),
    isIdle: false,
    eventBuffer: [],
    batchTimer: null,
    heartbeatTimer: null,
    idleCheckTimer: null,
  };
}

// ============================================
// Utility Functions
// ============================================
function extractDomain(url) {
  try {
    const u = new URL(url);
    return u.hostname.replace(/^www\./, '');
  } catch {
    return null;
  }
}

function generateEventId() {
  return `${Date.now()}-${crypto.randomUUID().slice(0, 8)}`;
}

async function apiRequest(path, options = {}) {
  const headers = {
    'Content-Type': 'application/json',
    ...options.headers,
  };

  if (state.token) {
    headers['Authorization'] = `Bearer ${state.token}`;
  }

  const response = await fetch(`${CONFIG.API_BASE}${path}`, {
    ...options,
    headers,
  });

  if (response.status === 401 || response.status === 403) {
    // Token expired or revoked
    await handleAuthFailure();
    throw new Error('Authentication failed');
  }

  if (!response.ok) {
    const error = await response.json().catch(() => ({ error: 'Request failed' }));
    throw new Error(error.error || `HTTP ${response.status}`);
  }

  return response.json();
}

// ============================================
// Pairing & Authentication
// ============================================
async function pairWithToken(token) {
  try {
    const res = await fetch(`${CONFIG.API_BASE}/api/devices/pair`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token }),
    });

    if (!res.ok) {
      const error = await res.json();
      throw new Error(error.error || 'Pairing failed');
    }

    const data = await res.json();
    state.deviceId = data.device_id;
    state.userId = data.user_id;
    state.timeZone = data.time_zone;
    state.consentState = data.consent_state;
    state.token = token;
    state.consentEpoch = 0;
    state.revoked = false;

    await saveState();
    await checkConsentStatus();
    startObservation();
    return { success: true };
  } catch (err) {
    console.error('Pairing failed:', err);
    return { success: false, error: err.message };
  }
}

async function checkConsentStatus() {
  try {
    const res = await apiRequest('/api/devices/consent/status');
    state.consentState = res.consent_state;
    state.consentEpoch = res.epoch;
    state.revoked = res.revoked;
    await saveState();

    if (state.revoked || !state.consentState) {
      stopObservation();
    } else {
      startObservation();
    }
    return res;
  } catch (err) {
    console.error('Consent check failed:', err);
    return null;
  }
}

async function handleAuthFailure() {
  stopObservation();
  await clearState();
  // Notify popup if open
  chrome.runtime.sendMessage({ type: 'AUTH_FAILURE' });
}

// ============================================
// Activity Tracking
// ============================================
function createActivityEvent(type, data = {}) {
  return {
    event_id: generateEventId(),
    epoch: state.consentEpoch,
    type,
    start: new Date().toISOString(),
    ...data,
  };
}

function bufferEvent(event) {
  state.eventBuffer.push(event);
  // Flush immediately for important events
  if (event.type === 'focus_change' || event.type === 'idle_change') {
    flushEvents();
  }
}

async function flushEvents() {
  if (state.eventBuffer.length === 0) return;
  if (!state.consentState || state.revoked) {
    state.eventBuffer = [];
    return;
  }

  const events = [...state.eventBuffer];
  state.eventBuffer = [];

  try {
    await apiRequest('/api/devices/events', {
      method: 'POST',
      body: JSON.stringify({ events }),
    });
  } catch (err) {
    console.error('Event flush failed:', err);
    // Re-buffer events for retry
    state.eventBuffer.unshift(...events);
  }
}

function startBatchTimer() {
  if (state.batchTimer) clearInterval(state.batchTimer);
  state.batchTimer = setInterval(flushEvents, CONFIG.BATCH_INTERVAL_MS);
}

function stopBatchTimer() {
  if (state.batchTimer) {
    clearInterval(state.batchTimer);
    state.batchTimer = null;
  }
}

// ============================================
// Tab & Window Observation
// ============================================
async function onTabActivated(activeInfo) {
  state.currentTabId = activeInfo.tabId;
  await updateCurrentTab();
}

async function onTabUpdated(tabId, changeInfo, tab) {
  if (tabId !== state.currentTabId) return;
  if (changeInfo.url || changeInfo.title || changeInfo.status === 'complete') {
    await updateCurrentTab();
  }
}

async function onWindowFocusChanged(windowId) {
  const isFocused = windowId !== chrome.windows.WINDOW_ID_NONE;
  const event = createActivityEvent('focus_change', { focused: isFocused });
  bufferEvent(event);

  if (!isFocused) {
    state.lastActiveTime = Date.now();
    state.isIdle = false;
  }
}

async function updateCurrentTab() {
  try {
    const tab = await chrome.tabs.get(state.currentTabId);
    if (!tab || !tab.url) return;

    const newUrl = tab.url;
    const newTitle = tab.title;
    const newDomain = extractDomain(newUrl);

    const urlChanged = newUrl !== state.currentTabUrl;
    const domainChanged = newDomain !== state.currentDomain;

    if (urlChanged || domainChanged) {
      // End previous interval if any
      if (state.currentTabUrl) {
        const event = createActivityEvent('interval', {
          state: state.isIdle ? 'idle' : 'active',
          url: state.currentTabUrl,
          title: state.currentTabTitle,
          domain: state.currentDomain,
          end: new Date().toISOString(),
        });
        bufferEvent(event);
      }

      // Start new interval
      state.currentTabUrl = newUrl;
      state.currentTabTitle = newTitle;
      state.currentDomain = newDomain;
      state.lastActiveTime = Date.now();
      state.isIdle = false;

      const event = createActivityEvent('interval', {
        state: 'active',
        url: newUrl,
        title: newTitle,
        domain: newDomain,
      });
      bufferEvent(event);
    }
  } catch (err) {
    // Tab might have been closed
    state.currentTabId = null;
    state.currentTabUrl = null;
    state.currentTabTitle = null;
    state.currentDomain = null;
  }
}

// ============================================
// Idle Detection
// ============================================
function startIdleDetection() {
  if (state.idleCheckTimer) clearInterval(state.idleCheckTimer);
  state.idleCheckTimer = setInterval(checkIdle, 10000); // Check every 10s
}

function stopIdleDetection() {
  if (state.idleCheckTimer) {
    clearInterval(state.idleCheckTimer);
    state.idleCheckTimer = null;
  }
}

async function checkIdle() {
  if (!state.consentState || state.revoked || !state.currentTabUrl) return;

  const idleTime = Date.now() - state.lastActiveTime;
  const wasIdle = state.isIdle;
  state.isIdle = idleTime >= CONFIG.IDLE_THRESHOLD_MS;

  if (state.isIdle !== wasIdle) {
    const event = createActivityEvent('idle_change', {
      idle: state.isIdle,
      idle_duration_ms: idleTime,
      url: state.currentTabUrl,
      domain: state.currentDomain,
    });
    bufferEvent(event);

    if (state.isIdle) {
      // End active interval, start idle interval
      const endEvent = createActivityEvent('interval', {
        state: 'active',
        url: state.currentTabUrl,
        title: state.currentTabTitle,
        domain: state.currentDomain,
        end: new Date().toISOString(),
      });
      bufferEvent(endEvent);

      const idleEvent = createActivityEvent('interval', {
        state: 'idle',
        url: state.currentTabUrl,
        title: state.currentTabTitle,
        domain: state.currentDomain,
      });
      bufferEvent(idleEvent);
    } else {
      // End idle interval, start active interval
      const endEvent = createActivityEvent('interval', {
        state: 'idle',
        url: state.currentTabUrl,
        title: state.currentTabTitle,
        domain: state.currentDomain,
        end: new Date().toISOString(),
      });
      bufferEvent(endEvent);

      const activeEvent = createActivityEvent('interval', {
        state: 'active',
        url: state.currentTabUrl,
        title: state.currentTabTitle,
        domain: state.currentDomain,
      });
      bufferEvent(activeEvent);
    }
  }
}

// Listen for user activity
chrome.idle.onStateChanged.addListener((newState) => {
  if (newState === 'active') {
    state.lastActiveTime = Date.now();
  }
});

// ============================================
// Heartbeat
// ============================================
function startHeartbeat() {
  if (state.heartbeatTimer) clearInterval(state.heartbeatTimer);
  state.heartbeatTimer = setInterval(async () => {
    if (state.consentState && !state.revoked) {
      await checkConsentStatus();
    }
  }, CONFIG.HEARTBEAT_INTERVAL_MS);
}

function stopHeartbeat() {
  if (state.heartbeatTimer) {
    clearInterval(state.heartbeatTimer);
    state.heartbeatTimer = null;
  }
}

// ============================================
// Observation Lifecycle
// ============================================
function startObservation() {
  if (!state.consentState || state.revoked) return;

  // Register listeners
  chrome.tabs.onActivated.addListener(onTabActivated);
  chrome.tabs.onUpdated.addListener(onTabUpdated);
  chrome.windows.onFocusChanged.addListener(onWindowFocusChanged);

  // Start timers
  startBatchTimer();
  startIdleDetection();
  startHeartbeat();

  // Get current tab
  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    if (tabs[0]) {
      state.currentTabId = tabs[0].id;
      updateCurrentTab();
    }
  });

  // Update badge
  chrome.action.setBadgeText({ text: '●' });
  chrome.action.setBadgeBackgroundColor({ color: '#16a34a' });
}

function stopObservation() {
  // Remove listeners
  chrome.tabs.onActivated.removeListener(onTabActivated);
  chrome.tabs.onUpdated.removeListener(onTabUpdated);
  chrome.windows.onFocusChanged.removeListener(onWindowFocusChanged);

  // Stop timers
  stopBatchTimer();
  stopIdleDetection();
  stopHeartbeat();

  // Flush remaining events
  flushEvents();

  // End current interval
  if (state.currentTabUrl) {
    const event = createActivityEvent('interval', {
      state: state.isIdle ? 'idle' : 'active',
      url: state.currentTabUrl,
      title: state.currentTabTitle,
      domain: state.currentDomain,
      end: new Date().toISOString(),
    });
    bufferEvent(event);
  }

  // Update badge
  chrome.action.setBadgeText({ text: '○' });
  chrome.action.setBadgeBackgroundColor({ color: '#94a3b8' });
}

// ============================================
// Consent Revocation (from extension)
async function revokeConsent() {
  try {
    await apiRequest('/api/devices/revoke', { method: 'POST' });
    state.consentState = false;
    state.revoked = true;
    await saveState();
    stopObservation();
    return { success: true };
  } catch (err) {
    console.error('Revoke failed:', err);
    return { success: false, error: err.message };
  }
}

// ============================================
// Message Handling
// ============================================
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const handlers = {
    async GET_STATUS() {
      sendResponse({
        paired: !!state.deviceId,
        deviceId: state.deviceId,
        consentState: state.consentState,
        consentEpoch: state.consentEpoch,
        revoked: state.revoked,
        currentDomain: state.currentDomain,
        isIdle: state.isIdle,
      });
      return true;
    },

    async PAIR({ token }) {
      const result = await pairWithToken(token);
      sendResponse(result);
      return true;
    },

    async REVOKE() {
      const result = await revokeConsent();
      sendResponse(result);
      return true;
    },

    async CHECK_CONSENT() {
      const result = await checkConsentStatus();
      sendResponse({ success: !!result, ...result });
      return true;
    },

    async UPDATE_CONFIG({ apiBase }) {
      CONFIG.API_BASE = apiBase;
      await chrome.storage.local.set({ [STORAGE_KEYS.CONFIG]: { API_BASE: apiBase } });
      sendResponse({ success: true });
      return true;
    },

    ACTIVITY_PING() {
      state.lastActiveTime = Date.now();
      sendResponse({ success: true });
      return true;
    },
  };

  const handler = handlers[message.type];
  if (handler) {
    handler(message).catch(err => {
      console.error(`Handler error for ${message.type}:`, err);
      sendResponse({ success: false, error: err.message });
    });
    return true; // Async response
  }
});

// ============================================
// Extension Lifecycle
// ============================================
chrome.runtime.onStartup.addListener(async () => {
  await loadState();
  if (state.deviceId && state.token) {
    await checkConsentStatus();
  }
});

chrome.runtime.onInstalled.addListener(async () => {
  await loadState();
  if (state.deviceId && state.token) {
    await checkConsentStatus();
  }
});

// Load state on startup
loadState().then(() => {
  if (state.deviceId && state.token) {
    checkConsentStatus();
  }
});

// Handle tab removal
chrome.tabs.onRemoved.addListener((tabId) => {
  if (tabId === state.currentTabId) {
    state.currentTabId = null;
    state.currentTabUrl = null;
    state.currentTabTitle = null;
    state.currentDomain = null;
  }
});

console.log('Steady Extension background worker loaded');