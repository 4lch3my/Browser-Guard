(() => {
  'use strict';

  const DEFAULT_SYNC = {
    enabled: true,
    showToast: true,
    allowlist: []
  };

  const DEFAULT_LOCAL = {
    totalBlocked: 0,
    recentLogs: []
  };

  const MAX_RECENT_LOGS = 25;
  const BADGE_BG_COLOR = '#DC2626';
  const BADGE_TEXT_COLOR = '#FFFFFF';
  const SESSION_COUNTS_KEY = 'tabCounts';

  let localQueue = Promise.resolve();
  let sessionQueue = Promise.resolve();

  function enqueueLocal(task) {
    localQueue = localQueue.then(task, task);
    return localQueue;
  }

  function enqueueSession(task) {
    sessionQueue = sessionQueue.then(task, task);
    return sessionQueue;
  }

  function storageGet(area, keys) {
    return new Promise((resolve) => {
      if (!area) {
        resolve({});
        return;
      }
      area.get(keys, (items) => {
        if (chrome.runtime.lastError || !items) {
          resolve({});
          return;
        }
        resolve(items);
      });
    });
  }

  function storageSet(area, data) {
    return new Promise((resolve) => {
      if (!area) {
        resolve();
        return;
      }
      area.set(data, () => {
        void chrome.runtime.lastError;
        resolve();
      });
    });
  }

  async function ensureDefaults() {
    const syncData = await storageGet(chrome.storage.sync, Object.keys(DEFAULT_SYNC));
    const syncUpdates = {};
    if (typeof syncData.enabled !== 'boolean') {
      syncUpdates.enabled = DEFAULT_SYNC.enabled;
    }
    if (typeof syncData.showToast !== 'boolean') {
      syncUpdates.showToast = DEFAULT_SYNC.showToast;
    }
    if (!Array.isArray(syncData.allowlist)) {
      syncUpdates.allowlist = DEFAULT_SYNC.allowlist;
    }
    if (Object.keys(syncUpdates).length > 0) {
      await storageSet(chrome.storage.sync, syncUpdates);
    }

    await enqueueLocal(async () => {
      const localData = await storageGet(chrome.storage.local, Object.keys(DEFAULT_LOCAL));
      const localUpdates = {};
      if (typeof localData.totalBlocked !== 'number' || !Number.isFinite(localData.totalBlocked)) {
        localUpdates.totalBlocked = DEFAULT_LOCAL.totalBlocked;
      }
      if (!Array.isArray(localData.recentLogs)) {
        localUpdates.recentLogs = DEFAULT_LOCAL.recentLogs;
      }
      if (Object.keys(localUpdates).length > 0) {
        await storageSet(chrome.storage.local, localUpdates);
      }
    });
  }

  async function updateTabBadge(tabId, count) {
    if (typeof tabId !== 'number' || tabId < 0) {
      return;
    }
    try {
      if (count > 0) {
        const text = count > 99 ? '99+' : String(count);
        await chrome.action.setBadgeText({ tabId, text });
        await chrome.action.setBadgeBackgroundColor({ tabId, color: BADGE_BG_COLOR });
        if (chrome.action.setBadgeTextColor) {
          await chrome.action.setBadgeTextColor({ tabId, color: BADGE_TEXT_COLOR });
        }
      } else {
        await chrome.action.setBadgeText({ tabId, text: '' });
      }
    } catch {
      // Tab may already be closed.
    }
  }

  function incrementTabCount(tabId) {
    if (typeof tabId !== 'number' || tabId < 0) {
      return Promise.resolve(0);
    }
    return enqueueSession(async () => {
      const sessionArea = chrome.storage.session;
      const data = await storageGet(sessionArea, [SESSION_COUNTS_KEY]);
      const counts = data && typeof data[SESSION_COUNTS_KEY] === 'object' && data[SESSION_COUNTS_KEY]
        ? { ...data[SESSION_COUNTS_KEY] }
        : {};
      const key = String(tabId);
      const next = (Number(counts[key]) || 0) + 1;
      counts[key] = next;
      await storageSet(sessionArea, { [SESSION_COUNTS_KEY]: counts });
      await updateTabBadge(tabId, next);
      return next;
    });
  }

  function resetTabCount(tabId, clearEntryOnly) {
    if (typeof tabId !== 'number' || tabId < 0) {
      return Promise.resolve();
    }
    return enqueueSession(async () => {
      const sessionArea = chrome.storage.session;
      const data = await storageGet(sessionArea, [SESSION_COUNTS_KEY]);
      const counts = data && typeof data[SESSION_COUNTS_KEY] === 'object' && data[SESSION_COUNTS_KEY]
        ? { ...data[SESSION_COUNTS_KEY] }
        : {};
      const key = String(tabId);
      if (Object.prototype.hasOwnProperty.call(counts, key)) {
        delete counts[key];
        await storageSet(sessionArea, { [SESSION_COUNTS_KEY]: counts });
      }
      if (!clearEntryOnly) {
        await updateTabBadge(tabId, 0);
      }
    });
  }

  async function getTabCount(tabId) {
    if (typeof tabId !== 'number' || tabId < 0) {
      return 0;
    }
    const data = await storageGet(chrome.storage.session, [SESSION_COUNTS_KEY]);
    const counts = data && typeof data[SESSION_COUNTS_KEY] === 'object' && data[SESSION_COUNTS_KEY]
      ? data[SESSION_COUNTS_KEY]
      : {};
    return Number(counts[String(tabId)]) || 0;
  }

  function sanitizeBlockedEvent(raw, sender) {
    let fallbackHostname = 'unknown';
    const tabUrl = sender && sender.tab && sender.tab.url ? sender.tab.url : '';
    const rawUrl = raw && typeof raw.url === 'string' ? raw.url : tabUrl;

    if (raw && typeof raw.hostname === 'string' && raw.hostname.trim()) {
      fallbackHostname = raw.hostname.trim().toLowerCase();
    } else if (rawUrl) {
      try {
        fallbackHostname = new URL(rawUrl).hostname.toLowerCase() || 'unknown';
      } catch {
        fallbackHostname = 'unknown';
      }
    }

    const timestamp = raw && typeof raw.timestamp === 'number' && Number.isFinite(raw.timestamp)
      ? raw.timestamp
      : Date.now();

    return {
      id: `${timestamp}-${Math.random().toString(36).slice(2, 8)}`,
      timestamp,
      ruleId: String(raw && raw.ruleId ? raw.ruleId : 'unknown').slice(0, 64),
      ruleName: String(raw && raw.ruleName ? raw.ruleName : 'Suspicious Payload').slice(0, 80),
      method: String(raw && raw.method ? raw.method : 'clipboard').slice(0, 64),
      hostname: fallbackHostname.slice(0, 255),
      url: String(rawUrl || '').slice(0, 500),
      payload: String(raw && raw.payload ? raw.payload : '').slice(0, 1000)
    };
  }

  function recordBlockedEvent(entry) {
    return enqueueLocal(async () => {
      const localData = await storageGet(chrome.storage.local, ['totalBlocked', 'recentLogs']);
      const currentTotal = typeof localData.totalBlocked === 'number' && Number.isFinite(localData.totalBlocked)
        ? localData.totalBlocked
        : 0;
      const currentLogs = Array.isArray(localData.recentLogs) ? localData.recentLogs : [];
      const updatedLogs = [entry, ...currentLogs].slice(0, MAX_RECENT_LOGS);

      await storageSet(chrome.storage.local, {
        totalBlocked: currentTotal + 1,
        recentLogs: updatedLogs
      });
    });
  }

  chrome.runtime.onInstalled.addListener(() => {
    ensureDefaults();
  });

  chrome.runtime.onStartup.addListener(() => {
    ensureDefaults();
  });

  chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
    if (changeInfo && changeInfo.status === 'loading') {
      resetTabCount(tabId, false);
    }
  });

  chrome.tabs.onRemoved.addListener((tabId) => {
    resetTabCount(tabId, true);
  });

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (!message || typeof message.type !== 'string') {
      return false;
    }

    if (message.type === 'CFS_BLOCKED') {
      const entry = sanitizeBlockedEvent(message.event, sender);
      const tabId = sender && sender.tab && typeof sender.tab.id === 'number' ? sender.tab.id : null;

      recordBlockedEvent(entry);

      if (tabId !== null) {
        incrementTabCount(tabId);
        if (typeof sender.frameId === 'number' && sender.frameId !== 0) {
          try {
            chrome.tabs.sendMessage(
              tabId,
              { type: 'CFS_SHOW_TOAST', event: entry },
              { frameId: 0 },
              () => {
                void chrome.runtime.lastError;
              }
            );
          } catch {
            // Top frame may not have content script ready.
          }
        }
      }
      return false;
    }

    if (message.type === 'CFS_GET_TAB_COUNT') {
      const tabId = typeof message.tabId === 'number' ? message.tabId : -1;
      getTabCount(tabId).then((count) => {
        sendResponse({ count });
      });
      return true;
    }

    return false;
  });

  ensureDefaults();
})();
