/**
 * Extension Stabilizer - Background Service Worker
 * 
 * Responsibilities:
 * 1. Store & retrieve desired extension ID list
 * 2. Periodically check extension consistency
 * 3. Auto-install missing extensions, queue extra ones for removal
 * 4. Monitor extension install/uninstall events
 */

// ==================== Constants ====================
const STORAGE_KEY = 'desired_extensions';
const SETTINGS_KEY = 'stabilizer_settings';
const SYNC_ALARM = 'extension-sync';
const RETRY_ALARM_PREFIX = 'retry-install-';

// CRX direct download URL template
const CRX_DOWNLOAD_TEMPLATE = 
  'https://clients2.google.com/service/update2/crx?response=redirect&prodversion=130.0.0.0&acceptformat=crx2,crx3&x=id%3D{EXT_ID}%26uc';

function buildCrxUrl(extId) {
  return CRX_DOWNLOAD_TEMPLATE.replace('{EXT_ID}', extId);
}

const DEFAULT_SETTINGS = {
  syncIntervalMinutes: 30,
  autoInstall: true,
  autoRemove: true,
  showNotifications: true,
  installDelay: 3000,
};

// ==================== Install Task Tracking ====================
const pendingInstalls = {};

// ==================== Storage Operations ====================

async function getDesiredExtensions() {
  const result = await chrome.storage.local.get(STORAGE_KEY);
  return result[STORAGE_KEY] || [];
}

async function setDesiredExtensions(ids) {
  await chrome.storage.local.set({ [STORAGE_KEY]: ids });
}

async function getSettings() {
  const result = await chrome.storage.local.get(SETTINGS_KEY);
  return { ...DEFAULT_SETTINGS, ...(result[SETTINGS_KEY] || {}) };
}

async function setSettings(settings) {
  const current = await getSettings();
  await chrome.storage.local.set({ 
    [SETTINGS_KEY]: { ...current, ...settings } 
  });
}

// ==================== Sync State ====================
let syncInProgress = false;
let syncResults = {
  lastSync: null,
  installed: [],
  removed: [],
  failed: [],
};

async function saveSyncResults(results) {
  syncResults = { ...results, lastSync: Date.now() };
  await chrome.storage.local.set({ syncResults });
}

async function getSyncResults() {
  const result = await chrome.storage.local.get('syncResults');
  return result.syncResults || syncResults;
}

// ==================== Core Sync Logic ====================

async function getInstalledExtensions() {
  const all = await chrome.management.getAll();
  return all.filter(ext => {
    if (ext.type !== 'extension') return false;
    if (ext.id === chrome.runtime.id) return false;
    return true;
  });
}

async function performSync(trigger = 'alarm') {
  if (syncInProgress) {
    console.log('[Stabilizer] Sync in progress, skipping');
    return { skipped: true };
  }

  syncInProgress = true;
  const results = { installed: [], removed: [], failed: [], unchanged: [] };
  
  try {
    const settings = await getSettings();
    const desiredIds = await getDesiredExtensions();
    const desiredSet = new Set(desiredIds);
    
    console.log(`[Stabilizer] ========== Sync (${trigger}) ==========`);
    console.log(`[Stabilizer] Desired: ${desiredIds.length} [${desiredIds.join(', ')}]`);

    const installed = await getInstalledExtensions();
    const installedIds = new Set(installed.map(e => e.id));
    
    console.log(`[Stabilizer] Currently installed: ${installed.length}`);

    // ---- 1. Install missing extensions ----
    const toInstall = desiredIds.filter(id => !installedIds.has(id));
    
    if (toInstall.length > 0) {
      console.log(`[Stabilizer] Need to install ${toInstall.length} extension(s)`);
      
      for (let i = 0; i < toInstall.length; i++) {
        const id = toInstall[i];
        console.log(`[Stabilizer] [${i+1}/${toInstall.length}] Auto-installing: ${id}`);
        
        const installResult = await autoInstallExtension(id, settings);
        
        if (installResult.success) {
          results.installed.push(id);
        } else {
          console.warn(`[Stabilizer] Install ${id} failed: ${installResult.reason}`);
          results.failed.push({ id, reason: installResult.reason });
        }
        
        if (i < toInstall.length - 1) {
          await sleep(settings.installDelay);
        }
      }
    }

    // ---- 2. Collect extra extensions (removal handled by popup with user gesture) ----
    const pendingRemoval = [];
    
    if (settings.autoRemove) {
      const toRemove = [...installedIds].filter(id => !desiredSet.has(id));
      
      for (const id of toRemove) {
        const ext = installed.find(e => e.id === id);
        const mayDisable = ext?.mayDisable !== false;
        
        if (!mayDisable) {
          console.warn(`[Stabilizer] Skipping "${ext?.name}": mayDisable=false`);
          results.failed.push({ id, name: ext?.name, reason: 'managed_by_policy' });
          continue;
        }
        
        pendingRemoval.push({
          id,
          name: ext?.name || id,
          installType: ext?.installType || 'unknown',
        });
      }
    }

    results.pendingRemoval = pendingRemoval;
    if (pendingRemoval.length > 0) {
      console.log(`[Stabilizer] Pending removal ${pendingRemoval.length}:`, 
        pendingRemoval.map(e => e.name).join(', '));
    }

    // ---- 3. Unchanged extensions ----
    results.unchanged = desiredIds.filter(id => installedIds.has(id));

    // Alarm-triggered sync: store pending removals for popup
    if (trigger === 'alarm' && results.pendingRemoval?.length > 0) {
      await chrome.storage.local.set({ 
        pendingRemovals: results.pendingRemoval 
      });
      console.log(`[Stabilizer] Stored ${results.pendingRemoval.length} pending removals`);
    }

    const { pendingRemoval: _, ...cleanResults } = results;
    await saveSyncResults(cleanResults);

    const logMsg = `Sync done: ✅${results.installed.length} installed 🗑${results.pendingRemoval?.length || 0} pending ❌${results.failed.length} failed ➖${results.unchanged.length} same`;
    console.log(`[Stabilizer] ${logMsg}`);
    
    return results;

  } catch (error) {
    console.error('[Stabilizer] Sync error:', error);
    results.error = error.message;
    return results;
  } finally {
    syncInProgress = false;
  }
}

// ==================== Auto-Install Core ====================

/**
 * Auto-install extension via CRX direct download URL.
 * Chrome recognizes the .crx URL and triggers the install flow automatically.
 * More reliable than DOM-based clicking since it doesn't depend on page structure.
 */
async function autoInstallExtension(extId, settings) {
  try {
    const already = await chrome.management.get(extId);
    if (already && already.enabled !== undefined) {
      console.log(`[Stabilizer] ${extId} already installed, skipping`);
      return { success: true, alreadyInstalled: true };
    }
  } catch (_) { /* not installed, proceed */ }

  if (pendingInstalls[extId]) {
    console.log(`[Stabilizer] ${extId} install already in progress`);
    return pendingInstalls[extId].promise;
  }

  const crxUrl = buildCrxUrl(extId);
  let tabId = null;
  let resolved = false;

  let promise, cleanupFunc;

  promise = new Promise(async (installResolve) => {
    let checkInterval = null;
    let installedListener = null;

    const timeout = setTimeout(() => {
      if (!resolved) {
        resolved = true;
        cleanupFunc();
        console.log(`[Stabilizer] ${extId}: Install timeout`);
        installResolve({ success: false, reason: 'timeout' });
      }
    }, 25000);

    cleanupFunc = () => {
      clearTimeout(timeout);
      if (installedListener) {
        chrome.management.onInstalled.removeListener(installedListener);
      }
      if (checkInterval) {
        clearInterval(checkInterval);
      }
      delete pendingInstalls[extId];
      if (tabId) {
        chrome.tabs.remove(tabId).catch(() => {});
      }
    };

    pendingInstalls[extId] = { promise, cleanup: cleanupFunc, tabId };

    try {
      console.log(`[Stabilizer] ${extId}: CRX URL = ${crxUrl}`);

      const tab = await chrome.tabs.create({
        url: crxUrl,
        active: true,
      });
      tabId = tab.id;
      pendingInstalls[extId].tabId = tabId;
      console.log(`[Stabilizer] ${extId}: Tab opened (tabId=${tabId}), waiting for Chrome...`);

      let checkCount = 0;
      checkInterval = setInterval(async () => {
        if (resolved) { clearInterval(checkInterval); return; }
        checkCount++;
        
        try {
          await chrome.management.get(extId);
          resolved = true;
          clearInterval(checkInterval);
          clearTimeout(timeout);
          cleanupFunc();
          console.log(`[Stabilizer] ${extId}: ✅ CRX install confirmed!`);
          
          if (settings.showNotifications) {
            chrome.notifications.create(`done-${extId}`, {
              type: 'basic',
              iconUrl: 'icons/icon128.png',
              title: 'Extension Installed',
              message: `${extId} installed via CRX`,
              priority: 0,
            });
          }
          installResolve({ success: true });
        } catch (_) { /* not yet installed */ }

        if (checkCount > 18) clearInterval(checkInterval);
      }, 1400);

      installedListener = (info) => {
        if (info.id === extId && !resolved) {
          resolved = true;
          clearInterval(checkInterval);
          clearTimeout(timeout);
          cleanupFunc();
          console.log(`[Stabilizer] ${extId}: ✅ Install event detected`);
          installResolve({ success: true });
        }
      };
      chrome.management.onInstalled.addListener(installedListener);

    } catch (err) {
      if (!resolved) {
        resolved = true;
        cleanupFunc();
        console.error(`[Stabilizer] ${extId}: CRX install error - ${err.message}`);
        installResolve({ success: false, reason: err.message });
      }
    }
  });

  return promise;
}

// ==================== Event Listeners ====================

chrome.management.onInstalled.addListener(async (info) => {
  if (info.id === chrome.runtime.id) return;
  
  console.log(`[Stabilizer] Extension installed: ${info.name} (${info.id})`);
  
  const desiredIds = await getDesiredExtensions();
  const settings = await getSettings();
  
  if (!desiredIds.includes(info.id)) {
    if (settings.showNotifications) {
      chrome.notifications.create(`detected-${info.id}`, {
        type: 'basic',
        iconUrl: 'icons/icon128.png',
        title: 'Unmanaged Extension Detected',
        message: `${info.name} is not in your list. Will be removed on next sync.`,
        priority: 1,
      });
    }
  }
});

chrome.management.onUninstalled.addListener(async (info) => {
  console.log(`[Stabilizer] Extension uninstalled: ${info}`);
  
  const desiredIds = await getDesiredExtensions();
  const settings = await getSettings();
  
  if (desiredIds.includes(info)) {
    console.log(`[Stabilizer] Managed extension removed, scheduling reinstall: ${info}`);
    
    if (settings.showNotifications) {
      chrome.notifications.create(`reinstall-${info}`, {
        type: 'basic',
        iconUrl: 'icons/icon128.png',
        title: 'Extension Removed',
        message: `${info} was removed. Will auto-reinstall.`,
        priority: 2,
      });
    }
    
    chrome.alarms.create(`${RETRY_ALARM_PREFIX}${info}`, { 
      delayInMinutes: 0.1
    });
  }
});

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === SYNC_ALARM) {
    console.log('[Stabilizer] Scheduled sync triggered');
    await performSync('alarm');
  } else if (alarm.name.startsWith(RETRY_ALARM_PREFIX)) {
    const extId = alarm.name.replace(RETRY_ALARM_PREFIX, '');
    console.log(`[Stabilizer] Retry install: ${extId}`);
    await autoInstallExtension(extId, await getSettings());
  }
});

chrome.runtime.onInstalled.addListener(async (details) => {
  console.log(`[Stabilizer] Extension ${details.reason === 'install' ? 'installed' : 'updated'}`);
  
  if (details.reason === 'install') {
    await setDesiredExtensions([]);
    await setSettings(DEFAULT_SETTINGS);
    console.log('[Stabilizer] Initialized');
  }
  
  await setupAlarm();
  
  chrome.alarms.create('initial-sync', { delayInMinutes: 0.17 });
  chrome.alarms.onAlarm.addListener(async function initialSync(alarm) {
    if (alarm.name === 'initial-sync') {
      await performSync('startup');
    }
  });
});

async function setupAlarm() {
  const settings = await getSettings();
  
  const existing = await chrome.alarms.get(SYNC_ALARM);
  if (existing) {
    await chrome.alarms.clear(SYNC_ALARM);
  }
  
  chrome.alarms.create(SYNC_ALARM, {
    periodInMinutes: settings.syncIntervalMinutes,
  });
  
  console.log(`[Stabilizer] Auto-sync every ${settings.syncIntervalMinutes} min`);
}

// ==================== Message Handlers ====================

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  (async () => {
    switch (message.action) {
      
      case 'getExtensions': {
        const ids = await getDesiredExtensions();
        sendResponse({ success: true, data: ids });
        break;
      }
      
      case 'setExtensions': {
        const { ids } = message;
        const cleanIds = [...new Set(
          ids.split('\n')
            .map(id => id.trim())
            .filter(Boolean)
        )];
        
        const oldIds = await getDesiredExtensions();
        await setDesiredExtensions(cleanIds);
        
        const added = cleanIds.filter(id => !oldIds.includes(id));
        const removed = oldIds.filter(id => !cleanIds.includes(id));
        
        sendResponse({ 
          success: true, 
          data: { currentIds: cleanIds, changes: { added, removed } } 
        });
        break;
      }
      
      case 'sync': {
        const results = await performSync('manual');
        sendResponse({ success: true, data: results });
        break;
      }
      
      case 'getStatus': {
        const ids = await getDesiredExtensions();
        const results = await getSyncResults();
        const installed = await getInstalledExtensions();
        const installedIds = new Set(installed.map(e => e.id));
        
        const statuses = ids.map(id => ({
          id,
          installed: installedIds.has(id),
        }));
        
        sendResponse({
          success: true,
          data: {
            totalDesired: ids.length,
            totalInstalled: installed.length,
            managedInstalled: ids.filter(id => installedIds.has(id)).length,
            missing: ids.filter(id => !installedIds.has(id)).length,
            extra: [...installedIds].filter(id => !ids.includes(id) && id !== chrome.runtime.id).length,
            lastSync: results.lastSync,
            syncInProgress,
            statuses,
          }
        });
        break;
      }
      
      case 'getSettings': {
        const settings = await getSettings();
        sendResponse({ success: true, data: settings });
        break;
      }
      
      case 'setSettings': {
        const { settings } = message;
        await setSettings(settings);
        await setupAlarm();
        sendResponse({ success: true });
        break;
      }
      
      case 'installOne': {
        const { id } = message;
        try {
          const settings = await getSettings();
          const result = await autoInstallExtension(id, settings);
          sendResponse({ success: true, data: { id, ...result } });
        } catch (err) {
          sendResponse({ success: false, error: err.message });
        }
        break;
      }
      
      case 'removeOne': {
        try {
          const ext = await chrome.management.get(message.id);
          sendResponse({ success: true, data: { id: message.id, name: ext.name } });
        } catch (err) {
          sendResponse({ success: false, error: err.message });
        }
        break;
      }

      case 'finalizeSync': {
        const { removed, failed } = message;
        const prev = await getSyncResults();
        const merged = {
          ...prev,
          installed: [...(prev.installed || []), ...(message.installed || [])],
          removed: [...(prev.removed || []), ...(removed || [])],
          failed: [...(prev.failed || []), ...(failed || [])],
          lastSync: Date.now(),
        };
        await saveSyncResults(merged);
        console.log(`[Stabilizer] Final sync: 🗑${removed?.length || 0} ❌${failed?.length || 0}`);
        sendResponse({ success: true });
        break;
      }

      case 'getPendingRemovals': {
        const pending = await chrome.storage.local.get('pendingRemovals');
        sendResponse({ success: true, data: pending.pendingRemovals || [] });
        break;
      }

      case 'clearPendingRemovals': {
        await chrome.storage.local.remove('pendingRemovals');
        sendResponse({ success: true });
        break;
      }
      
      default:
        sendResponse({ success: false, error: 'unknown action' });
    }
  })();
  
  return true;
});

// ==================== Utilities ====================

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// ==================== Init ====================
console.log('[Stabilizer] Service Worker started');
setupAlarm();
