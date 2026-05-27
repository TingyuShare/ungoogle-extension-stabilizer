/**
 * Extension Stabilizer - Popup UI Logic
 */

// ==================== DOM Refs ====================
const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => document.querySelectorAll(sel);

const extInput = $('#extInput');
const extList = $('#extList');
const syncStatusText = $('#syncStatusText');
const syncTime = $('#syncTime');
const statusDot = $('.status-dot');
const btnSync = $('#btnSync');
const btnSave = $('#btnSave');
const btnInstallAll = $('#btnInstallAll');
const btnSettings = $('#btnSettings');
const settingsPanel = $('#settingsPanel');
const logArea = $('#logArea');

// ==================== Init ====================
document.addEventListener('DOMContentLoaded', async () => {
  await loadExtensions();
  await loadStatus();
  await loadSettings();
  await checkPendingRemovals();
  
  // Event bindings
  btnSync.addEventListener('click', triggerSync);
  btnSave.addEventListener('click', saveExtensions);
  btnInstallAll.addEventListener('click', installAllMissing);
  btnSettings.addEventListener('click', toggleSettings);
  $('#btnSaveSettings').addEventListener('click', saveSettings);
  
  // Ctrl+Enter quick save
  extInput.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      saveExtensions();
    }
  });
});

// ==================== Background Communication ====================
function sendMessage(action, payload = {}) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage({ action, ...payload }, (response) => {
      if (chrome.runtime.lastError) {
        resolve({ success: false, error: chrome.runtime.lastError.message });
      } else {
        resolve(response);
      }
    });
  });
}

// ==================== Load & Render ====================
async function loadExtensions() {
  const res = await sendMessage('getExtensions');
  if (res.success) {
    extInput.value = res.data.join('\n');
  }
}

async function loadStatus() {
  const res = await sendMessage('getStatus');
  if (res.success) {
    const d = res.data;
    
    $('#statTotal').textContent = d.totalDesired;
    $('#statInstalled').textContent = d.managedInstalled;
    $('#statMissing').textContent = d.missing;
    $('#statExtra').textContent = d.extra;
    
    btnInstallAll.style.display = d.missing > 0 ? '' : 'none';
    
    renderExtensionList(d.statuses || []);
    
    if (d.syncInProgress) {
      updateSyncStatus('syncing', 'Syncing...');
    } else {
      updateSyncStatus('online', 'Ready');
    }
    
    if (d.lastSync) {
      syncTime.textContent = formatTime(d.lastSync);
    }

    $('#footerStatus').textContent = d.syncInProgress ? '⏳ Syncing' : '● Running';
    $('#footerStatus').style.color = d.syncInProgress ? 'var(--warning)' : 'var(--success)';
  }
}

async function loadSettings() {
  const res = await sendMessage('getSettings');
  if (res.success) {
    const s = res.data;
    $('#setInterval').value = s.syncIntervalMinutes;
    $('#setAutoInstall').checked = s.autoInstall;
    $('#setAutoRemove').checked = s.autoRemove;
    $('#setNotifications').checked = s.showNotifications;
  }
}

function renderExtensionList(statuses) {
  if (!statuses || statuses.length === 0) {
    extList.innerHTML = '<div class="empty-state">No extensions managed yet</div>';
    return;
  }
  
  extList.innerHTML = statuses.map(s => `
    <div class="ext-item">
      <span class="ext-id" title="${escapeHtml(s.id)}">${escapeHtml(s.id)}</span>
      <span class="ext-badge ${s.installed ? 'installed' : 'missing'}">
        ${s.installed ? '✓ Installed' : '⚠ Missing'}
      </span>
      <div class="ext-actions">
        ${!s.installed ? `<button onclick="installOne('${escapeAttr(s.id)}')" title="Install">📥</button>` : ''}
        <button onclick="removeOne('${escapeAttr(s.id)}')" title="Remove">✕</button>
      </div>
    </div>
  `).join('');
}

// ==================== Actions ====================
async function saveExtensions() {
  const raw = extInput.value;
  
  btnSave.disabled = true;
  btnSave.textContent = '⏳ Saving...';
  
  const res = await sendMessage('setExtensions', { ids: raw });
  
  btnSave.disabled = false;
  btnSave.textContent = '💾 Save';
  
  if (res.success) {
    const { changes } = res.data;
    addLog(`Saved: +${changes.added.length} added, -${changes.removed.length} removed`, 'success');
    
    if (changes.added.length > 0 || changes.removed.length > 0) {
      addLog('Auto-triggering sync...', 'info');
      await triggerSync();
    }
    
    await loadStatus();
  } else {
    addLog(`Save failed: ${res.error}`, 'error');
  }
}

async function triggerSync() {
  btnSync.disabled = true;
  btnSync.innerHTML = '<span>⏳</span> Syncing...';
  updateSyncStatus('syncing', 'Syncing...');
  
  addLog('Starting full sync...', 'info');
  
  // Step 1: Background handles installation
  const res = await sendMessage('sync');
  
  if (!res.success) {
    btnSync.disabled = false;
    btnSync.innerHTML = '<span>🔄</span> Sync Now';
    addLog(`Sync failed: ${res.error}`, 'error');
    updateSyncStatus('offline', 'Error');
    await loadStatus();
    return;
  }

  const d = res.data;
  if (d.skipped) {
    btnSync.disabled = false;
    btnSync.innerHTML = '<span>🔄</span> Sync Now';
    updateSyncStatus('online', 'Ready');
    addLog('Sync skipped (already in progress)', 'info');
    await loadStatus();
    return;
  }

  addLog(`Install phase: ✅${d.installed?.length || 0} installed ❌${d.failed?.length || 0} failed ➖${d.unchanged?.length || 0} unchanged`, 'success');

  // Step 2: Popup handles removal (has user gesture!)
  const pendingRemoval = d.pendingRemoval || [];
  const removed = [];
  const removeFailed = [];

  if (pendingRemoval.length > 0) {
    addLog(`🗑 Removing ${pendingRemoval.length} extra extensions...`, 'info');
    
    for (const ext of pendingRemoval) {
      try {
        // showConfirmDialog provides a fresh user gesture per dialog
        await chrome.management.uninstall(ext.id, { showConfirmDialog: true });
        removed.push(ext.id);
        addLog(`   ✅ Removed: ${ext.name}`, 'success');
      } catch (err) {
        console.error(`[Popup] Failed to remove ${ext.name}:`, err.message);
        removeFailed.push({ id: ext.id, name: ext.name, reason: err.message });
        addLog(`   ❌ Failed: ${ext.name} — ${err.message}`, 'error');
      }
      await sleep(300);
    }
  }

  // Step 3: Report results back to background
  await sendMessage('finalizeSync', {
    installed: d.installed || [],
    removed,
    failed: [...(d.failed || []), ...removeFailed],
  });

  await sendMessage('clearPendingRemovals');

  btnSync.disabled = false;
  btnSync.innerHTML = '<span>🔄</span> Sync Now';
  updateSyncStatus('online', 'Ready');

  addLog(`Final: ✅${d.installed?.length || 0} installed 🗑${removed.length} removed ❌${(d.failed?.length || 0) + removeFailed.length} failed`, 'success');
  
  await loadStatus();
}

async function installOne(id) {
  addLog(`🤖 Auto-installing: ${id}`, 'info');
  const res = await sendMessage('installOne', { id });
  if (res.success) {
    if (res.data?.alreadyInstalled) {
      addLog(`   ${id} already installed ✓`, 'success');
    } else if (res.data?.success) {
      addLog(`   ${id} installed ✓`, 'success');
    } else {
      addLog(`   ${id} incomplete: ${res.data?.reason || 'unknown'}`, 'warn');
    }
  } else {
    addLog(`   ${id} failed: ${res.error}`, 'error');
  }
  setTimeout(() => loadStatus(), 2000);
}

async function removeOne(id) {
  if (!confirm(`Are you sure you want to remove "${id}" from management? The extension will also be uninstalled.`)) return;
  
  addLog(`Uninstalling: ${id}`, 'info');
  
  try {
    await chrome.management.uninstall(id, { showConfirmDialog: true });
    addLog(`Removed: ${id}`, 'success');
  } catch (err) {
    addLog(`Remove failed: ${err.message}`, 'error');
  }
  
  await sendMessage('removeOne', { id });
  await loadExtensions();
  await loadStatus();
}

async function installAllMissing() {
  const res = await sendMessage('getStatus');
  if (!res.success) return;
  
  const missing = res.data.statuses.filter(s => !s.installed).map(s => s.id);
  
  if (missing.length === 0) {
    addLog('No missing extensions', 'info');
    return;
  }
  
  addLog(`🤖 Batch installing ${missing.length} extensions...`, 'info');
  
  for (const id of missing) {
    await installOne(id);
    await sleep(3000);
  }
  
  addLog('Batch install complete', 'success');
  setTimeout(() => loadStatus(), 5000);
}

// ==================== Settings ====================
function toggleSettings() {
  const panel = settingsPanel;
  panel.style.display = panel.style.display === 'none' ? 'block' : 'none';
}

async function saveSettings() {
  const settings = {
    syncIntervalMinutes: parseInt($('#setInterval').value) || 30,
    autoInstall: $('#setAutoInstall').checked,
    autoRemove: $('#setAutoRemove').checked,
    showNotifications: $('#setNotifications').checked,
  };
  
  const res = await sendMessage('setSettings', { settings });
  if (res.success) {
    addLog('Settings saved', 'success');
    toggleSettings();
  } else {
    addLog('Settings save failed', 'error');
  }
}

// ==================== UI Helpers ====================
function updateSyncStatus(status, text) {
  statusDot.className = 'status-dot ' + status;
  syncStatusText.textContent = text;
}

function addLog(msg, type = 'info') {
  const time = new Date().toLocaleTimeString();
  logArea.innerHTML += `<div class="log-line log-${type}">[${time}] ${escapeHtml(msg)}</div>`;
  logArea.scrollTop = logArea.scrollHeight;
}

function formatTime(ts) {
  if (!ts) return '';
  const diff = Date.now() - ts;
  if (diff < 60000) return 'just now';
  if (diff < 3600000) return `${Math.floor(diff/60000)} min ago`;
  return new Date(ts).toLocaleTimeString();
}

function escapeHtml(str) {
  const div = document.createElement('div');
  div.textContent = str;
  return div.innerHTML;
}

function escapeAttr(str) {
  return str.replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/**
 * Check for pending removals from alarm-triggered syncs
 */
async function checkPendingRemovals() {
  const res = await sendMessage('getPendingRemovals');
  if (!res.success || !res.data || res.data.length === 0) return;
  
  const pending = res.data;
  addLog(`⚠ Found ${pending.length} pending removals (from scheduled sync):`, 'warn');
  pending.forEach(ext => addLog(`   - ${ext.name} (${ext.id})`, 'warn'));
  addLog('Click "Sync Now" to remove them', 'info');
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}
