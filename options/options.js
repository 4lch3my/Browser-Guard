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

  const MAX_LOGS = 25;
  const DOMAIN_PATTERN = /^(?:\*\.)?(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

  const els = {
    totalBlockedValue: document.getElementById('totalBlockedValue'),
    enterpriseBanner: document.getElementById('enterpriseBanner'),
    enterpriseSummary: document.getElementById('enterpriseSummary'),
    globalEnabledToggle: document.getElementById('globalEnabledToggle'),
    globalEnabledHint: document.getElementById('globalEnabledHint'),
    showToastToggle: document.getElementById('showToastToggle'),
    allowlistForm: document.getElementById('allowlistForm'),
    domainInput: document.getElementById('domainInput'),
    domainError: document.getElementById('domainError'),
    allowlistItems: document.getElementById('allowlistItems'),
    allowlistEmpty: document.getElementById('allowlistEmpty'),
    enterpriseDomainsWrap: document.getElementById('enterpriseDomainsWrap'),
    enterpriseDomainItems: document.getElementById('enterpriseDomainItems'),
    logCountBadge: document.getElementById('logCountBadge'),
    clearLogsBtn: document.getElementById('clearLogsBtn'),
    logsContainer: document.getElementById('logsContainer'),
    logsEmpty: document.getElementById('logsEmpty')
  };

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

  function normalizeDomainInput(raw) {
    if (typeof raw !== 'string') {
      return '';
    }
    let clean = raw.trim().toLowerCase();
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

  function showError(message) {
    if (!message) {
      els.domainError.hidden = true;
      els.domainError.textContent = '';
      return;
    }
    els.domainError.textContent = message;
    els.domainError.hidden = false;
  }

  function formatTimestamp(ts) {
    try {
      return new Date(ts).toLocaleString();
    } catch {
      return String(ts);
    }
  }

  function renderAllowlist(userList, enterpriseList) {
    els.allowlistItems.textContent = '';
    const cleanUserList = Array.isArray(userList) ? userList : [];

    els.allowlistEmpty.hidden = cleanUserList.length > 0;

    cleanUserList.forEach((domain) => {
      const li = document.createElement('li');
      li.className = 'domain-item';

      const nameSpan = document.createElement('span');
      nameSpan.className = 'domain-name';
      nameSpan.textContent = domain;

      const removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.className = 'btn btn-ghost';
      removeBtn.textContent = 'Remove';
      removeBtn.addEventListener('click', async () => {
        const current = await storageGet(chrome.storage.sync, { allowlist: [] });
        const list = Array.isArray(current.allowlist) ? current.allowlist : [];
        const updated = list.filter((entry) => entry !== domain);
        await storageSet(chrome.storage.sync, { allowlist: updated });
      });

      li.appendChild(nameSpan);
      li.appendChild(removeBtn);
      els.allowlistItems.appendChild(li);
    });

    const cleanEnterpriseList = Array.isArray(enterpriseList)
      ? enterpriseList.map(normalizeDomainInput).filter(Boolean)
      : [];

    els.enterpriseDomainItems.textContent = '';
    els.enterpriseDomainsWrap.hidden = cleanEnterpriseList.length === 0;

    cleanEnterpriseList.forEach((domain) => {
      const li = document.createElement('li');
      li.className = 'domain-item';

      const nameSpan = document.createElement('span');
      nameSpan.className = 'domain-name';
      nameSpan.textContent = domain;

      const tag = document.createElement('span');
      tag.className = 'policy-tag';
      tag.textContent = 'Enterprise';

      li.appendChild(nameSpan);
      li.appendChild(tag);
      els.enterpriseDomainItems.appendChild(li);
    });
  }

  function renderLogs(logs) {
    const items = Array.isArray(logs) ? logs : [];
    els.logCountBadge.textContent = `${items.length} / ${MAX_LOGS}`;
    els.clearLogsBtn.disabled = items.length === 0;
    els.logsEmpty.hidden = items.length > 0;
    els.logsContainer.textContent = '';

    items.forEach((entry) => {
      const card = document.createElement('article');
      card.className = 'log-card';

      const meta = document.createElement('div');
      meta.className = 'log-meta';

      const metaLeft = document.createElement('div');
      metaLeft.className = 'log-meta-left';

      const ruleBadge = document.createElement('span');
      ruleBadge.className = 'rule-badge';
      ruleBadge.textContent = entry.ruleName || entry.ruleId || 'Blocked';

      const hostSpan = document.createElement('span');
      hostSpan.className = 'log-host';
      hostSpan.textContent = entry.hostname || 'unknown';

      const methodSpan = document.createElement('span');
      methodSpan.className = 'log-method';
      methodSpan.textContent = entry.method || 'clipboard';

      metaLeft.appendChild(ruleBadge);
      metaLeft.appendChild(hostSpan);
      metaLeft.appendChild(methodSpan);

      const timeSpan = document.createElement('span');
      timeSpan.className = 'log-time';
      timeSpan.textContent = formatTimestamp(entry.timestamp);

      meta.appendChild(metaLeft);
      meta.appendChild(timeSpan);

      const details = document.createElement('details');
      details.className = 'log-details';

      const summary = document.createElement('summary');
      summary.textContent = 'Inspect blocked payload';

      const pre = document.createElement('pre');
      pre.className = 'log-payload';
      pre.textContent = entry.payload || '(empty payload)';

      details.appendChild(summary);
      details.appendChild(pre);

      card.appendChild(meta);
      card.appendChild(details);
      els.logsContainer.appendChild(card);
    });
  }

  async function renderAll() {
    const [managed, sync, local] = await Promise.all([
      storageGet(chrome.storage.managed, ['forceEnabled', 'allowedDomains']),
      storageGet(chrome.storage.sync, DEFAULT_SYNC),
      storageGet(chrome.storage.local, DEFAULT_LOCAL)
    ]);

    const forceEnabled = managed.forceEnabled === true;
    const managedDomains = Array.isArray(managed.allowedDomains) ? managed.allowedDomains : [];
    const hasManagedPolicies = forceEnabled || managedDomains.length > 0;

    els.enterpriseBanner.hidden = !hasManagedPolicies;
    if (hasManagedPolicies) {
      const parts = [];
      if (forceEnabled) {
        parts.push('Global protection is enforced (forceEnabled = true).');
      }
      if (managedDomains.length > 0) {
        parts.push(`${managedDomains.length} enterprise-allowed domain(s) configured.`);
      }
      els.enterpriseSummary.textContent = parts.join(' ');
    }

    els.globalEnabledToggle.checked = forceEnabled ? true : sync.enabled !== false;
    els.globalEnabledToggle.disabled = forceEnabled;
    els.globalEnabledHint.textContent = forceEnabled
      ? 'Locked on by enterprise policy (forceEnabled).'
      : 'Inspect clipboard writes across all sites for ClickFix and Fake CAPTCHA payloads.';

    els.showToastToggle.checked = sync.showToast !== false;
    els.totalBlockedValue.textContent = String(Number(local.totalBlocked) || 0);

    renderAllowlist(sync.allowlist, managedDomains);
    renderLogs(local.recentLogs);
  }

  function init() {
    els.globalEnabledToggle.addEventListener('change', async () => {
      await storageSet(chrome.storage.sync, { enabled: Boolean(els.globalEnabledToggle.checked) });
    });

    els.showToastToggle.addEventListener('change', async () => {
      await storageSet(chrome.storage.sync, { showToast: Boolean(els.showToastToggle.checked) });
    });

    els.allowlistForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      showError('');

      const normalized = normalizeDomainInput(els.domainInput.value);
      if (!normalized || !DOMAIN_PATTERN.test(normalized)) {
        showError('Enter a valid hostname (e.g. example.com or *.example.com).');
        return;
      }

      const current = await storageGet(chrome.storage.sync, { allowlist: [] });
      const list = Array.isArray(current.allowlist) ? current.allowlist.slice() : [];
      if (list.includes(normalized)) {
        showError(`"${normalized}" is already allowlisted.`);
        return;
      }

      list.push(normalized);
      await storageSet(chrome.storage.sync, { allowlist: list });
      els.domainInput.value = '';
    });

    els.clearLogsBtn.addEventListener('click', async () => {
      await storageSet(chrome.storage.local, { recentLogs: [] });
    });

    if (chrome.storage && chrome.storage.onChanged) {
      chrome.storage.onChanged.addListener(() => {
        renderAll();
      });
    }

    renderAll();
  }

  init();
})();
