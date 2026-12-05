(() => {
  'use strict';

  const DEFAULT_SYNC = {
    enabled: true,
    showToast: true,
    allowlist: []
  };

  const MAX_TOASTS = 3;
  const AUTO_DISMISS_MS = 9000;
  const DEDUPE_WINDOW_MS = 200;

  let currentShowToast = true;
  let lastEventKey = '';
  let lastEventTime = 0;

  // Closed Shadow DOM toast state (only used in top frame).
  let toastHost = null;
  let toastShadow = null;
  let toastStack = null;
  const activeToasts = new Set();

  function getPageHostname() {
    const direct = (window.location && window.location.hostname ? window.location.hostname : '').toLowerCase();
    if (direct) {
      return direct;
    }
    if (document.referrer) {
      try {
        return new URL(document.referrer).hostname.toLowerCase();
      } catch {
        return '';
      }
    }
    return '';
  }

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
      if (!base) {
        return false;
      }
      return hostname === base || hostname.endsWith('.' + base);
    }
    return hostname === pattern;
  }

  function isHostnameInList(hostname, list) {
    if (!hostname || !Array.isArray(list)) {
      return false;
    }
    for (let i = 0; i < list.length; i += 1) {
      if (matchesDomain(hostname, list[i])) {
        return true;
      }
    }
    return false;
  }

  function readManagedStorage() {
    return new Promise((resolve) => {
      if (!chrome.storage || !chrome.storage.managed) {
        resolve({});
        return;
      }
      try {
        chrome.storage.managed.get(['forceEnabled', 'allowedDomains'], (items) => {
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

  function readSyncStorage() {
    return new Promise((resolve) => {
      if (!chrome.storage || !chrome.storage.sync) {
        resolve({ ...DEFAULT_SYNC });
        return;
      }
      try {
        chrome.storage.sync.get(DEFAULT_SYNC, (items) => {
          if (chrome.runtime.lastError || !items) {
            resolve({ ...DEFAULT_SYNC });
            return;
          }
          resolve(items);
        });
      } catch {
        resolve({ ...DEFAULT_SYNC });
      }
    });
  }

  async function syncConfiguration() {
    const [managed, sync] = await Promise.all([readManagedStorage(), readSyncStorage()]);
    currentShowToast = sync.showToast !== false;

    const hostname = getPageHostname();
    const managedAllowed = isHostnameInList(hostname, managed.allowedDomains);
    const forceEnabled = managed.forceEnabled === true;
    const userEnabled = sync.enabled !== false;
    const userAllowlisted = isHostnameInList(hostname, sync.allowlist);

    let effectiveEnabled = true;
    if (managedAllowed) {
      effectiveEnabled = false;
    } else if (forceEnabled) {
      effectiveEnabled = true;
    } else if (!userEnabled || userAllowlisted) {
      effectiveEnabled = false;
    }

    try {
      window.dispatchEvent(
        new CustomEvent('__cfs_config', {
          detail: { enabled: effectiveEnabled }
        })
      );
    } catch {
      // Ignore if window context is tearing down.
    }
  }

  function ensureToastContainer() {
    if (toastHost && toastShadow && toastStack && toastHost.isConnected) {
      return toastStack;
    }

    const root = document.documentElement || document.body;
    if (!root) {
      return null;
    }

    toastHost = document.createElement('div');
    toastHost.setAttribute('data-cfs-toast-host', '1');
    toastHost.style.cssText = [
      'all: initial !important',
      'position: fixed !important',
      'top: 16px !important',
      'right: 16px !important',
      'z-index: 2147483647 !important',
      'pointer-events: none !important',
      'display: block !important',
      'width: 372px !important',
      'max-width: calc(100vw - 24px) !important'
    ].join('; ');

    toastShadow = toastHost.attachShadow({ mode: 'closed' });

    const style = document.createElement('style');
    style.textContent = `
      :host {
        all: initial;
      }
      *, *::before, *::after {
        box-sizing: border-box;
      }
      .cfs-stack {
        display: flex;
        flex-direction: column;
        gap: 10px;
        width: 100%;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, Roboto, sans-serif;
      }
      .cfs-toast {
        position: relative;
        overflow: hidden;
        pointer-events: auto;
        background: rgba(15, 20, 32, 0.88);
        backdrop-filter: blur(18px) saturate(160%);
        -webkit-backdrop-filter: blur(18px) saturate(160%);
        border: 1px solid rgba(255, 255, 255, 0.14);
        border-left: 3px solid #f43f5e;
        border-radius: 12px;
        padding: 12px 14px 14px;
        color: #f8fafc;
        box-shadow: 0 18px 40px rgba(2, 6, 23, 0.55), 0 0 0 1px rgba(244, 63, 94, 0.14);
        opacity: 0;
        transform: translateX(18px) scale(0.98);
        transition: opacity 220ms cubic-bezier(0.22, 1, 0.36, 1), transform 220ms cubic-bezier(0.22, 1, 0.36, 1);
      }
      .cfs-toast.cfs-visible {
        opacity: 1;
        transform: translateX(0) scale(1);
      }
      .cfs-toast.cfs-leaving {
        opacity: 0;
        transform: translateX(20px) scale(0.97);
      }
      .cfs-header {
        display: flex;
        align-items: flex-start;
        gap: 10px;
      }
      .cfs-icon {
        flex: 0 0 auto;
        width: 28px;
        height: 28px;
        border-radius: 8px;
        background: rgba(244, 63, 94, 0.16);
        border: 1px solid rgba(244, 63, 94, 0.35);
        display: flex;
        align-items: center;
        justify-content: center;
        color: #fb7185;
      }
      .cfs-title-wrap {
        flex: 1 1 auto;
        min-width: 0;
      }
      .cfs-title-row {
        display: flex;
        align-items: center;
        gap: 6px;
        flex-wrap: wrap;
      }
      .cfs-title {
        font-size: 13px;
        font-weight: 650;
        letter-spacing: -0.01em;
        color: #f8fafc;
        line-height: 1.3;
      }
      .cfs-badge {
        display: inline-flex;
        align-items: center;
        padding: 2px 7px;
        border-radius: 999px;
        font-size: 10.5px;
        font-weight: 600;
        letter-spacing: 0.02em;
        background: rgba(245, 158, 11, 0.16);
        border: 1px solid rgba(245, 158, 11, 0.38);
        color: #fcd34d;
        line-height: 1.4;
      }
      .cfs-subtitle {
        margin-top: 3px;
        font-size: 11.5px;
        color: #cbd5e1;
        line-height: 1.4;
      }
      .cfs-close {
        flex: 0 0 auto;
        appearance: none;
        border: none;
        background: rgba(255, 255, 255, 0.06);
        color: #94a3b8;
        width: 24px;
        height: 24px;
        border-radius: 6px;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        font-size: 15px;
        line-height: 1;
        transition: background 150ms ease, color 150ms ease;
      }
      .cfs-close:hover {
        background: rgba(255, 255, 255, 0.14);
        color: #ffffff;
      }
      .cfs-actions {
        margin-top: 9px;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
      }
      .cfs-method {
        font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
        font-size: 10.5px;
        color: #94a3b8;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .cfs-inspect-btn {
        appearance: none;
        border: 1px solid rgba(56, 189, 248, 0.32);
        background: rgba(56, 189, 248, 0.12);
        color: #7dd3fc;
        font-size: 11px;
        font-weight: 600;
        padding: 4px 9px;
        border-radius: 6px;
        cursor: pointer;
        transition: background 150ms ease, border-color 150ms ease;
        flex: 0 0 auto;
      }
      .cfs-inspect-btn:hover {
        background: rgba(56, 189, 248, 0.22);
        border-color: rgba(56, 189, 248, 0.5);
      }
      .cfs-payload-wrap {
        display: none;
        margin-top: 9px;
      }
      .cfs-payload-wrap.cfs-open {
        display: block;
      }
      .cfs-payload {
        margin: 0;
        padding: 8px 10px;
        border-radius: 8px;
        background: rgba(2, 6, 23, 0.72);
        border: 1px solid rgba(255, 255, 255, 0.08);
        color: #e2e8f0;
        font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
        font-size: 11px;
        line-height: 1.45;
        max-height: 130px;
        overflow: auto;
        white-space: pre-wrap;
        word-break: break-all;
      }
      .cfs-progress {
        position: absolute;
        left: 0;
        right: 0;
        bottom: 0;
        height: 2.5px;
        background: rgba(255, 255, 255, 0.08);
      }
      .cfs-progress-bar {
        height: 100%;
        width: 100%;
        background: linear-gradient(90deg, #f43f5e, #f59e0b);
        transform-origin: left center;
      }
    `;

    toastStack = document.createElement('div');
    toastStack.className = 'cfs-stack';

    toastShadow.appendChild(style);
    toastShadow.appendChild(toastStack);
    root.appendChild(toastHost);

    return toastStack;
  }

  function cleanupHostIfEmpty() {
    if (toastHost && activeToasts.size === 0) {
      toastHost.remove();
      toastHost = null;
      toastShadow = null;
      toastStack = null;
    }
  }

  function createShieldIconSvg() {
    const svgNS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(svgNS, 'svg');
    svg.setAttribute('width', '16');
    svg.setAttribute('height', '16');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');

    const path = document.createElementNS(svgNS, 'path');
    path.setAttribute('d', 'M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z');
    const line1 = document.createElementNS(svgNS, 'line');
    line1.setAttribute('x1', '12');
    line1.setAttribute('y1', '8');
    line1.setAttribute('x2', '12');
    line1.setAttribute('y2', '12');
    const line2 = document.createElementNS(svgNS, 'line');
    line2.setAttribute('x1', '12');
    line2.setAttribute('y1', '16');
    line2.setAttribute('x2', '12.01');
    line2.setAttribute('y2', '16');

    svg.appendChild(path);
    svg.appendChild(line1);
    svg.appendChild(line2);
    return svg;
  }

  function showBlockedToast(eventData) {
    if (window !== window.top || !currentShowToast) {
      return;
    }

    const stack = ensureToastContainer();
    if (!stack) {
      return;
    }

    // Evict oldest toast if stack exceeds limit.
    while (activeToasts.size >= MAX_TOASTS) {
      const oldest = activeToasts.values().next().value;
      if (oldest && typeof oldest.dismiss === 'function') {
        oldest.dismiss(true);
      } else {
        break;
      }
    }

    const card = document.createElement('div');
    card.className = 'cfs-toast';
    card.setAttribute('role', 'status');
    card.setAttribute('aria-live', 'polite');

    const header = document.createElement('div');
    header.className = 'cfs-header';

    const iconWrap = document.createElement('div');
    iconWrap.className = 'cfs-icon';
    iconWrap.appendChild(createShieldIconSvg());

    const titleWrap = document.createElement('div');
    titleWrap.className = 'cfs-title-wrap';

    const titleRow = document.createElement('div');
    titleRow.className = 'cfs-title-row';

    const title = document.createElement('span');
    title.className = 'cfs-title';
    title.textContent = 'ClickFix Attack Blocked';

    const ruleBadge = document.createElement('span');
    ruleBadge.className = 'cfs-badge';
    ruleBadge.textContent = eventData.ruleName || 'Suspicious Payload';

    titleRow.appendChild(title);
    titleRow.appendChild(ruleBadge);

    const subtitle = document.createElement('div');
    subtitle.className = 'cfs-subtitle';
    subtitle.textContent = 'Malicious clipboard write was neutralized silently.';

    titleWrap.appendChild(titleRow);
    titleWrap.appendChild(subtitle);

    const closeBtn = document.createElement('button');
    closeBtn.className = 'cfs-close';
    closeBtn.type = 'button';
    closeBtn.setAttribute('aria-label', 'Dismiss notification');
    closeBtn.textContent = '\u00d7';

    header.appendChild(iconWrap);
    header.appendChild(titleWrap);
    header.appendChild(closeBtn);

    const actions = document.createElement('div');
    actions.className = 'cfs-actions';

    const methodTag = document.createElement('span');
    methodTag.className = 'cfs-method';
    methodTag.textContent = eventData.method || 'clipboard';

    const inspectBtn = document.createElement('button');
    inspectBtn.className = 'cfs-inspect-btn';
    inspectBtn.type = 'button';
    inspectBtn.textContent = 'Inspect Payload';

    actions.appendChild(methodTag);
    actions.appendChild(inspectBtn);

    const payloadWrap = document.createElement('div');
    payloadWrap.className = 'cfs-payload-wrap';

    const payloadPre = document.createElement('pre');
    payloadPre.className = 'cfs-payload';
    payloadPre.textContent = eventData.payload || '(empty payload)';
    payloadWrap.appendChild(payloadPre);

    const progress = document.createElement('div');
    progress.className = 'cfs-progress';
    const progressBar = document.createElement('div');
    progressBar.className = 'cfs-progress-bar';
    progress.appendChild(progressBar);

    card.appendChild(header);
    card.appendChild(actions);
    card.appendChild(payloadWrap);
    card.appendChild(progress);

    let remainingMs = AUTO_DISMISS_MS;
    let timerId = null;
    let timerStartedAt = 0;
    let isHovered = false;
    let isInspectOpen = false;
    let dismissed = false;

    const toastEntry = {
      dismiss(immediate) {
        if (dismissed) {
          return;
        }
        dismissed = true;
        if (timerId !== null) {
          clearTimeout(timerId);
          timerId = null;
        }
        activeToasts.delete(toastEntry);
        if (immediate) {
          card.remove();
          cleanupHostIfEmpty();
          return;
        }
        card.classList.remove('cfs-visible');
        card.classList.add('cfs-leaving');
        setTimeout(() => {
          card.remove();
          cleanupHostIfEmpty();
        }, 230);
      }
    };

    function pauseTimer() {
      if (timerId !== null) {
        clearTimeout(timerId);
        timerId = null;
        remainingMs = Math.max(0, remainingMs - (Date.now() - timerStartedAt));
      }
      const ratio = Math.max(0, Math.min(1, remainingMs / AUTO_DISMISS_MS));
      progressBar.style.transition = 'none';
      progressBar.style.transform = `scaleX(${ratio})`;
    }

    function resumeTimer() {
      if (dismissed || isHovered || isInspectOpen) {
        return;
      }
      if (remainingMs <= 0) {
        toastEntry.dismiss(false);
        return;
      }
      timerStartedAt = Date.now();
      timerId = setTimeout(() => {
        toastEntry.dismiss(false);
      }, remainingMs);

      requestAnimationFrame(() => {
        if (dismissed || isHovered || isInspectOpen) {
          return;
        }
        progressBar.style.transition = `transform ${remainingMs}ms linear`;
        progressBar.style.transform = 'scaleX(0)';
      });
    }

    closeBtn.addEventListener('click', () => toastEntry.dismiss(false));

    inspectBtn.addEventListener('click', () => {
      isInspectOpen = !isInspectOpen;
      payloadWrap.classList.toggle('cfs-open', isInspectOpen);
      inspectBtn.textContent = isInspectOpen ? 'Hide Payload' : 'Inspect Payload';
      if (isInspectOpen) {
        pauseTimer();
      } else {
        resumeTimer();
      }
    });

    card.addEventListener('mouseenter', () => {
      isHovered = true;
      pauseTimer();
    });

    card.addEventListener('mouseleave', () => {
      isHovered = false;
      resumeTimer();
    });

    activeToasts.add(toastEntry);
    stack.appendChild(card);

    requestAnimationFrame(() => {
      card.classList.add('cfs-visible');
      resumeTimer();
    });
  }

  // Forward blocked clipboard events from MAIN world to background service worker.
  window.addEventListener('__cfs_blocked', (event) => {
    const detail = event && event.detail ? event.detail : null;
    if (!detail) {
      return;
    }

    const dedupeKey = `${detail.ruleId || ''}:${detail.payload || ''}`;
    const now = Date.now();
    if (dedupeKey === lastEventKey && now - lastEventTime < DEDUPE_WINDOW_MS) {
      return;
    }
    lastEventKey = dedupeKey;
    lastEventTime = now;

    const payloadEvent = {
      ruleId: String(detail.ruleId || 'unknown'),
      ruleName: String(detail.ruleName || 'Suspicious Payload'),
      method: String(detail.method || 'clipboard'),
      payload: String(detail.payload || '').slice(0, 1000),
      hostname: getPageHostname() || 'unknown',
      url: String(detail.url || window.location.href || ''),
      frameType: detail.frameType === 'iframe' ? 'iframe' : 'top',
      timestamp: typeof detail.timestamp === 'number' ? detail.timestamp : now
    };

    try {
      chrome.runtime.sendMessage({ type: 'CFS_BLOCKED', event: payloadEvent }, () => {
        void chrome.runtime.lastError;
      });
    } catch {
      // Extension context may be invalidated after reload/update.
    }

    if (window === window.top) {
      showBlockedToast(payloadEvent);
    }
  });

  // Receive toast requests forwarded from iframe blocks via background.js.
  if (chrome.runtime && chrome.runtime.onMessage) {
    chrome.runtime.onMessage.addListener((message) => {
      if (message && message.type === 'CFS_SHOW_TOAST' && message.event && window === window.top) {
        showBlockedToast(message.event);
      }
    });
  }

  // Re-sync whenever interceptor signals readiness or storage/policy changes.
  window.addEventListener('__cfs_ready', () => {
    syncConfiguration();
  });

  if (chrome.storage && chrome.storage.onChanged) {
    chrome.storage.onChanged.addListener((_changes, areaName) => {
      if (areaName === 'sync' || areaName === 'managed') {
        syncConfiguration();
      }
    });
  }

  syncConfiguration();
})();
