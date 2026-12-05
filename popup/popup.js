(() => {
  'use strict';

  const DEFAULT_SYNC = {
    enabled: true,
    showToast: true,
    allowlist: []
  };

  const els = {
    statusBadge: document.getElementById('statusBadge'),
    globalToggle: document.getElementById('globalToggle'),
    globalHint: document.getElementById('globalHint'),
    siteToggle: document.getElementById('siteToggle'),
    siteHost: document.getElementById('siteHost'),
    policyBanner: document.getElementById('policyBanner'),
    policyText: document.getElementById('policyText'),
    totalBlocked: document.getElementById('totalBlocked'),
    tabBlocked: document.getElementById('tabBlocked'),
    openOptions: document.getElementById('openOptions')
  };

  let activeTabId = null;
  let activeHostname = '';
  let isInspectableSite = false;

  function normalizeDomainEntry(entry) {
    if (typeof entry !== 'string') {
      return '';
    }
    let clean = entry.trim().toLowerCase();
    if (!clean) {
      return '';
    }
    clean = clean.replace(/^[a-z][a-z0-9+.-]*:\/\//, '');
    clean = clean.split('/')[0].split('?')[0].split('#')[0];
    if (clean.indexOf(':') !== -1) {
      clean = clean.split(':')[0];
    }
    return clean;
  }

  function matchesDomain(hostname, rawPattern) {
    if (!hostname) {
      return false;
    }
    const pattern = normalizeDomainEntry(rawPattern);
    if (!pattern) {
      return false;
    }
    if (pattern.startsWith('*.')) {
      const base = pattern.slice(2);
      return Boolean(base) && (hostname === base || hostname.endsWith('.' + base));
    }
    return hostname === pattern;
  }

  function isHostnameInList(hostname, list) {
    return Boolean(hostname && Array.isArray(list) && list.some((item) => matchesDomain(hostname, item)));
  }

  function storageGet(area, keys) {
    return new Promise((resolve) => {
      if (!area) {
        resolve({});
        return;
      }
      try {
        area.get(keys, (items) => {
          if (chrome.runtime.lastError || !items) {
            resolve({});
            return;
          }
          resolve(items);
        });
      } catch {
        resolve({});
      }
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

  function getActiveTab() {
    return new Promise((resolve) => {
      chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
        if (chrome.runtime.lastError || !Array.isArray(tabs) || tabs.length === 0) {
          resolve(null);
          return;
        }
        resolve(tabs[0]);
      });
    });
  }

  function getTabBlockCount(tabId) {
    return new Promise((resolve) => {
      if (typeof tabId !== 'number') {
        resolve(0);
        return;
      }
      chrome.runtime.sendMessage({ type: 'CFS_GET_TAB_COUNT', tabId }, (resp) => {
        if (chrome.runtime.lastError || !resp) {
          resolve(0);
          return;
        }
        resolve(Number(resp.count) || 0);
      });
    });
  }

  function setStatusBadge(label, variant) {
    els.statusBadge.textContent = label;
    els.statusBadge.className = `status-badge status-${variant}`;
  }

  function setPolicyBanner(text, variant) {
    els.policyText.textContent = text;
    els.policyBanner.className = `policy-banner policy-${variant}`;
  }

  async function renderState() {
    const [managed, sync, local, tabCount] = await Promise.all([
      storageGet(chrome.storage.managed, ['forceEnabled', 'allowedDomains']),
      storageGet(chrome.storage.sync, DEFAULT_SYNC),
      storageGet(chrome.storage.local, { totalBlocked: 0 }),
      getTabBlockCount(activeTabId)
    ]);

    const forceEnabled = managed.forceEnabled === true;
    const managedAllowed = isHostnameInList(activeHostname, managed.allowedDomains);
    const userEnabled = sync.enabled !== false;
    const allowlist = Array.isArray(sync.allowlist) ? sync.allowlist : [];
    const userAllowlisted = isHostnameInList(activeHostname, allowlist);

    els.totalBlocked.textContent = String(Number(local.totalBlocked) || 0);
    els.tabBlocked.textContent = String(tabCount);

    // Global protection toggle state
    els.globalToggle.checked = forceEnabled ? true : userEnabled;
    els.globalToggle.disabled = forceEnabled;
    els.globalHint.textContent = forceEnabled
      ? 'Locked on by enterprise policy'
      : (userEnabled ? 'Inspecting clipboard writes' : 'Protection paused globally');

    // Site toggle & policy status
    if (!isInspectableSite) {
      els.siteHost.textContent = activeHostname || 'Internal / non-web page';
      els.siteToggle.checked = false;
      els.siteToggle.disabled = true;

      if (forceEnabled) {
        setStatusBadge('Enterprise', 'enterprise');
        setPolicyBanner('Enforced by enterprise policy', 'enterprise');
      } else if (!userEnabled) {
        setStatusBadge('Paused', 'paused');
        setPolicyBanner('Global protection paused', 'paused');
      } else {
        setStatusBadge('Active', 'active');
        setPolicyBanner('Not applicable on this page', 'neutral');
      }
      return;
    }

    els.siteHost.textContent = activeHostname;

    if (managedAllowed) {
      els.siteToggle.checked = false;
      els.siteToggle.disabled = true;
      setStatusBadge('Allowed', 'enterprise');
      setPolicyBanner('Allowed by enterprise policy', 'enterprise');
    } else if (forceEnabled) {
      els.siteToggle.checked = true;
      els.siteToggle.disabled = true;
      setStatusBadge('Enterprise', 'enterprise');
      setPolicyBanner('Enforced by enterprise policy', 'enterprise');
    } else if (!userEnabled) {
      els.siteToggle.checked = false;
      els.siteToggle.disabled = true;
      setStatusBadge('Paused', 'paused');
      setPolicyBanner('Global protection paused', 'paused');
    } else if (userAllowlisted) {
      els.siteToggle.checked = false;
      els.siteToggle.disabled = false;
      setStatusBadge('Allowlisted', 'allowlisted');
      setPolicyBanner('Allowlisted by user', 'warn');
    } else {
      els.siteToggle.checked = true;
      els.siteToggle.disabled = false;
      setStatusBadge('Active', 'active');
      setPolicyBanner('Protected by global shield', 'protected');
    }
  }

  async function init() {
    const tab = await getActiveTab();
    if (tab) {
      activeTabId = tab.id;
      const rawUrl = tab.url || '';
      if (rawUrl) {
        try {
          const parsed = new URL(rawUrl);
          if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
            activeHostname = parsed.hostname.toLowerCase();
            isInspectableSite = Boolean(activeHostname);
          } else {
            activeHostname = parsed.protocol.replace(':', '') + ' page';
            isInspectableSite = false;
          }
        } catch {
          activeHostname = '';
          isInspectableSite = false;
        }
      }
    }

    els.globalToggle.addEventListener('change', async () => {
      const nextEnabled = Boolean(els.globalToggle.checked);
      await storageSet(chrome.storage.sync, { enabled: nextEnabled });
      renderState();
    });

    els.siteToggle.addEventListener('change', async () => {
      if (!isInspectableSite || !activeHostname) {
        return;
      }
      const sync = await storageGet(chrome.storage.sync, { allowlist: [] });
      const currentList = Array.isArray(sync.allowlist) ? sync.allowlist : [];
      const protectSite = Boolean(els.siteToggle.checked);

      let nextList;
      if (protectSite) {
        // Remove matching rules for this hostname so protection resumes.
        nextList = currentList.filter((entry) => !matchesDomain(activeHostname, entry));
      } else {
        nextList = currentList.slice();
        if (!isHostnameInList(activeHostname, nextList)) {
          nextList.push(activeHostname);
        }
      }

      await storageSet(chrome.storage.sync, { allowlist: nextList });
      renderState();
    });

    els.openOptions.addEventListener('click', () => {
      if (chrome.runtime.openOptionsPage) {
        chrome.runtime.openOptionsPage();
      }
    });

    if (chrome.storage && chrome.storage.onChanged) {
      chrome.storage.onChanged.addListener(() => {
        renderState();
      });
    }

    await renderState();
  }

  init();
})();
