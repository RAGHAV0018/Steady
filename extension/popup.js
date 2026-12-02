/**
 * Steady Extension - Popup Script
 * Handles UI for pairing, consent, and status display
 */

// DOM Elements
const elements = {
  // Views
  unpairedView: document.getElementById('unpaired-view'),
  pairedView: document.getElementById('paired-view'),

  // Unpaired
  pairingToken: document.getElementById('pairing-token'),
  pairBtn: document.getElementById('pair-btn'),
  apiEndpoint: document.getElementById('api-endpoint'),
  saveConfigBtn: document.getElementById('save-config-btn'),

  // Paired
  statusDot: document.getElementById('status-dot'),
  statusTitle: document.getElementById('status-title'),
  statusDetail: document.getElementById('status-detail'),
  trackingStatus: document.getElementById('tracking-status'),
  consentToggle: document.getElementById('consent-toggle'),
  trackingDesc: document.getElementById('tracking-desc'),
  currentDomain: document.getElementById('current-domain'),
  currentState: document.getElementById('current-state'),
  currentEpoch: document.getElementById('current-epoch'),
  openDashboardBtn: document.getElementById('open-dashboard-btn'),
  revokeBtn: document.getElementById('revoke-btn'),

  // Messages
  errorMessage: document.getElementById('error-message'),
  successMessage: document.getElementById('success-message'),
};

// State
let currentStatus = null;
let statusPollTimer = null;

// ============================================
// Message Helpers
// ============================================
function showError(message) {
  elements.errorMessage.textContent = message;
  elements.errorMessage.classList.remove('hidden');
  elements.successMessage.classList.add('hidden');
  setTimeout(() => elements.errorMessage.classList.add('hidden'), 5000);
}

function showSuccess(message) {
  elements.successMessage.textContent = message;
  elements.successMessage.classList.remove('hidden');
  elements.errorMessage.classList.add('hidden');
  setTimeout(() => elements.successMessage.classList.add('hidden'), 3000);
}

function hideMessages() {
  elements.errorMessage.classList.add('hidden');
  elements.successMessage.classList.add('hidden');
}

// ============================================
// View Management
// ============================================
function showUnpairedView() {
  elements.unpairedView.classList.remove('hidden');
  elements.pairedView.classList.add('hidden');
  stopStatusPolling();
}

function showPairedView() {
  elements.unpairedView.classList.add('hidden');
  elements.pairedView.classList.remove('hidden');
  startStatusPolling();
}

// ============================================
// Status Polling
// ============================================
async function fetchStatus() {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage({ type: 'GET_STATUS' }, (response) => {
      if (chrome.runtime.lastError) {
        resolve(null);
      } else {
        resolve(response);
      }
    });
  });
}

function updateStatusUI(status) {
  if (!status) {
    showUnpairedView();
    return;
  }

  currentStatus = status;

  if (!status.paired) {
    showUnpairedView();
    return;
  }

  showPairedView();

  // Update status indicator
  if (status.revoked) {
    elements.statusDot.className = 'status-dot revoked';
    elements.statusTitle.textContent = 'Revoked';
    elements.statusDetail.textContent = 'Device access has been revoked';
    elements.trackingStatus.textContent = 'disabled';
    elements.consentToggle.classList.remove('active');
    elements.consentToggle.setAttribute('aria-checked', 'false');
    elements.trackingDesc.textContent = 'Device has been revoked from the dashboard';
    elements.revokeBtn.disabled = true;
    elements.revokeBtn.textContent = 'Revoked';
  } else if (status.consentState) {
    elements.statusDot.className = 'status-dot active';
    elements.statusTitle.textContent = 'Connected';
    elements.statusDetail.textContent = 'Device paired • Tracking enabled';
    elements.trackingStatus.textContent = 'enabled';
    elements.consentToggle.classList.add('active');
    elements.consentToggle.setAttribute('aria-checked', 'true');
    elements.trackingDesc.textContent = 'Allow Steady to observe active tabs and domains';
    elements.revokeBtn.disabled = false;
    elements.revokeBtn.textContent = 'Revoke Access';
  } else {
    elements.statusDot.className = 'status-dot inactive';
    elements.statusTitle.textContent = 'Connected';
    elements.statusDetail.textContent = 'Device paired • Tracking disabled';
    elements.trackingStatus.textContent = 'disabled';
    elements.consentToggle.classList.remove('active');
    elements.consentToggle.setAttribute('aria-checked', 'false');
    elements.trackingDesc.textContent = 'Allow Steady to observe active tabs and domains';
    elements.revokeBtn.disabled = false;
    elements.revokeBtn.textContent = 'Revoke Access';
  }

  // Update current activity
  elements.currentDomain.textContent = status.currentDomain || '—';
  elements.currentState.textContent = status.isIdle ? 'Idle' : 'Active';
  elements.currentState.className = 'activity-value ' + (status.isIdle ? 'idle' : 'active');
  elements.currentEpoch.textContent = status.consentEpoch || 0;
}

async function pollStatus() {
  const status = await fetchStatus();
  updateStatusUI(status);
}

function startStatusPolling() {
  if (statusPollTimer) clearInterval(statusPollTimer);
  pollStatus(); // Immediate
  statusPollTimer = setInterval(pollStatus, 5000); // Every 5 seconds
}

function stopStatusPolling() {
  if (statusPollTimer) {
    clearInterval(statusPollTimer);
    statusPollTimer = null;
  }
}

// ============================================
// Event Handlers
// ============================================
async function handlePair() {
  const token = elements.pairingToken.value.trim();
  if (!token) {
    showError('Please enter a pairing token');
    return;
  }

  hideMessages();
  elements.pairBtn.disabled = true;
  elements.pairBtn.textContent = 'Pairing...';

  return new Promise((resolve) => {
    chrome.runtime.sendMessage({ type: 'PAIR', token }, (response) => {
      elements.pairBtn.disabled = false;
      elements.pairBtn.textContent = 'Pair Device';

      if (response?.success) {
        showSuccess('Device paired successfully!');
        elements.pairingToken.value = '';
        setTimeout(() => pollStatus(), 500);
      } else {
        showError(response?.error || 'Pairing failed');
      }
      resolve(response);
    });
  });
}

async function handleConsentToggle() {
  if (!currentStatus || currentStatus.revoked) return;

  const newState = !currentStatus.consentState;
  elements.consentToggle.classList.toggle('active', newState);
  elements.consentToggle.setAttribute('aria-checked', newState);

  // The actual consent change happens via the dashboard
  // Extension only reads consent status
  // This toggle is for display only - real consent changes come from dashboard
  showError('Consent changes must be made from the Steady dashboard');
  // Revert visual state
  setTimeout(() => {
    elements.consentToggle.classList.toggle('active', currentStatus.consentState);
    elements.consentToggle.setAttribute('aria-checked', currentStatus.consentState);
  }, 1000);
}

async function handleRevoke() {
  if (!confirm('Revoke this device? This will disable tracking and cannot be undone from the extension.')) {
    return;
  }

  hideMessages();
  elements.revokeBtn.disabled = true;
  elements.revokeBtn.textContent = 'Revoking...';

  return new Promise((resolve) => {
    chrome.runtime.sendMessage({ type: 'REVOKE' }, (response) => {
      elements.revokeBtn.disabled = false;
      elements.revokeBtn.textContent = 'Revoke Access';

      if (response?.success) {
        showSuccess('Device access revoked');
        setTimeout(() => pollStatus(), 500);
      } else {
        showError(response?.error || 'Revoke failed');
      }
      resolve(response);
    });
  });
}

async function handleSaveConfig() {
  const apiBase = elements.apiEndpoint.value.trim();
  if (!apiBase) {
    showError('Please enter an API endpoint');
    return;
  }

  try {
    new URL(apiBase); // Validate URL
  } catch {
    showError('Invalid URL format');
    return;
  }

  return new Promise((resolve) => {
    chrome.runtime.sendMessage({ type: 'UPDATE_CONFIG', apiBase }, (response) => {
      if (response?.success) {
        showSuccess('Configuration saved');
      } else {
        showError('Failed to save configuration');
      }
      resolve(response);
    });
  });
}

function handleOpenDashboard() {
  chrome.tabs.create({ url: 'http://localhost:3000' });
  window.close();
}

// ============================================
// Initialize
// ============================================
function init() {
  // Event listeners
  elements.pairBtn.addEventListener('click', handlePair);
  elements.consentToggle.addEventListener('click', handleConsentToggle);
  elements.revokeBtn.addEventListener('click', handleRevoke);
  elements.openDashboardBtn.addEventListener('click', handleOpenDashboard);
  elements.saveConfigBtn.addEventListener('click', handleSaveConfig);

  // Enter key in token input
  elements.pairingToken.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') handlePair();
  });

  // Load saved API endpoint
  chrome.storage.local.get('steady_config', (result) => {
    if (result.steady_config?.API_BASE) {
      elements.apiEndpoint.value = result.steady_config.API_BASE;
    }
  });

  // Initial status check
  pollStatus();
}

// Start when DOM is ready
document.addEventListener('DOMContentLoaded', init);

// Clean up on unload
window.addEventListener('unload', stopStatusPolling);