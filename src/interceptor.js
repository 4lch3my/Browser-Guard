(() => {
  'use strict';

  if (Object.prototype.hasOwnProperty.call(window, '__cfsInstalled')) {
    return;
  }

  const defineProperty = Object.defineProperty;
  try {
    defineProperty(window, '__cfsInstalled', {
      value: true,
      writable: false,
      enumerable: false,
      configurable: false
    });
  } catch {
    return;
  }

  // Capture native primitives before page scripts can tamper with them.
  const NativeCustomEvent = window.CustomEvent;
  const nativeDispatchEvent = window.dispatchEvent.bind(window);
  const nativeAddEventListener = window.addEventListener.bind(window);
  const nativeGetSelection = window.getSelection ? window.getSelection.bind(window) : () => null;
  const promiseResolve = Promise.resolve.bind(Promise);
  const fnApply = Function.prototype.apply;
  const blobProtoText = typeof Blob !== 'undefined' && Blob.prototype && Blob.prototype.text
    ? Blob.prototype.text
    : null;

  const MAX_PREFIX_LEN = 16384;
  const MAX_SUFFIX_LEN = 2048;

  // Fail-closed at document_start until content.js pushes resolved storage/policy state.
  let isEnabled = true;
  let inExecCommandCopy = false;
  let inCopyEvent = false;
  let blockedDuringCopy = false;

  // Pre-compiled ClickFix / Fake CAPTCHA detection rules.
  const RULES = [
    {
      id: 'powershell-exec',
      name: 'PowerShell Execution',
      regex: /(?:\b(?:powershell|pwsh)(?:\.exe)?\b[\s\S]{0,400}?(?:(?:^|\s)[-/](?:encodedcommand|encodedcomman|encodedcomma|encodedcomm|encodedcom|encodedco|encodedc|encoded|encode|encod|enco|enc|en|ec|e)\s+[A-Za-z0-9+/=]{12,}|(?:^|\s)[-/](?:w|windowstyle)\s+(?:hidden|1)\b|(?:^|\s)[-/](?:ep|executionpolicy)\s+(?:bypass|unrestricted)\b[\s\S]{0,250}?(?:\b(?:iex|invoke-expression|iwr|irm|invoke-webrequest|invoke-restmethod|downloadstring|downloadfile|frombase64string)\b|net\.webclient|https?:\/\/)|\b(?:iex|invoke-expression|iwr|irm|invoke-webrequest|invoke-restmethod|downloadstring|downloadfile|frombase64string)\b|net\.webclient)|\biex\s*\(\s*(?:\(?\s*new-object\s+net\.webclient|\b(?:irm|iwr|invoke-webrequest|invoke-restmethod)\b))/i
    },
    {
      id: 'mshta-exec',
      name: 'MSHTA Stager',
      regex: /\bmshta(?:\.exe)?\b[\s"']+(?:https?:\/\/|ftp:\/\/|\\\\|javascript:|vbscript:|about:|[^\s"']+\.(?:hta|sct)\b)/i
    },
    {
      id: 'cmd-stager',
      name: 'CMD Command Stager',
      regex: /\bcmd(?:\.exe)?\s+(?:\/[ckr]\b|\/v:on\b)[\s\S]{0,600}?(?:\b(?:powershell|pwsh|mshta|curl|wget|certutil|bitsadmin|rundll32|regsvr32|wscript|cscript|msiexec|conhost)\b|https?:\/\/|\|\s*(?:sh|bash|powershell|pwsh|cmd)\b|\becho\b[\s\S]{0,200}?\|)/i
    },
    {
      id: 'windows-lolbin',
      name: 'Windows LOLBin Abuse',
      regex: /(?:\bcertutil(?:\.exe)?\b[\s\S]{0,250}?(?:[-/](?:urlcache|split|decode|decodehex)\b|https?:\/\/)|\bbitsadmin(?:\.exe)?\b[\s\S]{0,250}?(?:\/transfer\b|\/addfile\b|https?:\/\/)|\brundll32(?:\.exe)?\b[\s\S]{0,250}?(?:javascript:|https?:\/\/|\\\\|\b(?:url|shell32|advpack|ieadvpack|pcwutl)\.dll\b)|\bregsvr32(?:\.exe)?\b[\s\S]{0,250}?(?:\/s\b|\/u\b|\/n\b|\/i:https?:\/\/|\bscrobj\.dll\b)|\bmsiexec(?:\.exe)?\b[\s\S]{0,250}?(?:\/i\b|\/q[nrb]?\b)[\s\S]{0,120}?(?:https?:\/\/|\\\\)|\b(?:wscript|cscript)(?:\.exe)?\b[\s\S]{0,250}?(?:https?:\/\/|\\\\|\.(?:vbs|vbe|js|jse|wsf|wsh)\b)|\bconhost(?:\.exe)?\b[\s\S]{0,120}?--headless\b)/i
    },
    {
      id: 'curl-wget-pipe',
      name: 'Remote Script Pipe',
      regex: /(?:\b(?:curl|wget)\b[^|\r\n]{0,400}\|\s*(?:sudo\s+)?(?:\/(?:usr\/)?(?:local\/)?bin\/)?(?:sh|bash|zsh|dash|ksh|python[23]?|perl|ruby|pwsh|powershell)\b|\b(?:sh|bash|zsh)\s+-c\s+["'][^"']{0,300}\b(?:curl|wget)\b|\b(?:bash|sh|zsh)\s+<\(\s*(?:curl|wget)\b|\b(?:curl|wget)\b[\s\S]{0,250}?(?:-o|-O|--output)\s+[^\s;&|]+[\s\S]{0,120}?(?:&&|;)\s*(?:chmod\s+\+x|sh\b|bash\b|\.\/))/i
    },
    {
      id: 'osascript-base64',
      name: 'macOS / Base64 Shell',
      regex: /(?:\bosascript\b[\s\S]{0,200}?(?:-e\b|\bdo\s+shell\s+script\b)|\b(?:echo|printf)\s+["']?[A-Za-z0-9+/=]{20,}["']?\s*\|\s*base64\s+(?:-d|-D|--decode)\s*\|\s*(?:sudo\s+)?(?:sh|bash|zsh|python[23]?|osascript|eval)\b|\bbase64\s+(?:-d|-D|--decode)\b[\s\S]{0,120}?\|\s*(?:sudo\s+)?(?:sh|bash|zsh|osascript|eval)\b)/i
    },
    {
      id: 'fake-captcha-comment',
      name: 'Fake CAPTCHA Lure',
      regex: /(?:^|\s)(?:#|::|REM\s)[^\r\n]{0,200}?(?:i\s*(?:'|’)?\s*a?m\s+not\s+a\s+robot|recaptcha|hcaptcha|cloudflare|turnstile|human\s+verification|captcha\s+verification|verification\s+(?:id|code|token|hash)|ray\s+id|robot\s+check|(?:✅|✔|☑|🤖)[^\r\n]{0,120}?(?:verify|robot|captcha|human))/i
    }
  ];

  function normalizeText(input) {
    if (typeof input !== 'string' || input.length === 0) {
      return '';
    }
    let text = input;
    if (text.length > MAX_PREFIX_LEN + MAX_SUFFIX_LEN) {
      text = text.slice(0, MAX_PREFIX_LEN) + '\n' + text.slice(-MAX_SUFFIX_LEN);
    }
    // Strip zero-width obfuscation characters.
    return text.replace(/[\u200B-\u200D\uFEFF]/g, '');
  }

  function detectThreat(rawText) {
    const cleaned = normalizeText(rawText);
    if (!cleaned) {
      return null;
    }

    for (let i = 0; i < RULES.length; i += 1) {
      if (RULES[i].regex.test(cleaned)) {
        return RULES[i];
      }
    }

    // Secondary check for Windows cmd caret obfuscation (e.g., p^o^w^e^r^s^h^e^l^l).
    if (cleaned.indexOf('^') !== -1) {
      const decareted = cleaned.replace(/\^([A-Za-z0-9:/._-])/g, '$1');
      if (decareted !== cleaned) {
        for (let i = 0; i < RULES.length; i += 1) {
          if (RULES[i].regex.test(decareted)) {
            return RULES[i];
          }
        }
      }
    }

    return null;
  }

  function reportBlocked(rule, method, payload) {
    try {
      const detail = {
        ruleId: rule.id,
        ruleName: rule.name,
        method,
        payload: String(payload || '').slice(0, 2000),
        url: window.location ? String(window.location.href) : '',
        frameType: window === window.top ? 'top' : 'iframe',
        timestamp: Date.now()
      };
      nativeDispatchEvent(new NativeCustomEvent('__cfs_blocked', { detail }));
    } catch {
      // Never leak errors back into page code.
    }
  }

  function stripHtmlTags(html) {
    return String(html).replace(/<[^>]+>/g, ' ').replace(/&nbsp;/gi, ' ');
  }

  function readBlobText(blob) {
    if (!blob) {
      return promiseResolve('');
    }
    if (typeof blob.text === 'function') {
      return blob.text();
    }
    if (blobProtoText) {
      return fnApply.call(blobProtoText, blob, []);
    }
    return promiseResolve('');
  }

  function installMethodHook(target, prop, wrapperFactory) {
    if (!target || typeof target[prop] !== 'function') {
      return;
    }
    const original = target[prop];
    if (original && original.__cfsWrapped) {
      return;
    }
    const wrapped = wrapperFactory(original);
    try {
      defineProperty(wrapped, '__cfsWrapped', {
        value: true,
        enumerable: false,
        configurable: false
      });
    } catch {
      // Ignore if defineProperty on function fails.
    }
    try {
      defineProperty(target, prop, {
        value: wrapped,
        writable: true,
        enumerable: true,
        configurable: true
      });
    } catch {
      try {
        target[prop] = wrapped;
      } catch {
        // Ignore frozen/non-configurable host objects.
      }
    }
  }

  function wrapWriteText(original) {
    return function writeText(text) {
      if (isEnabled) {
        const str = text == null ? '' : String(text);
        const match = detectThreat(str);
        if (match) {
          reportBlocked(match, 'clipboard.writeText', str);
          return promiseResolve(undefined);
        }
      }
      return fnApply.call(original, this, arguments);
    };
  }

  function wrapWrite(original) {
    return async function write(items) {
      if (isEnabled && items && typeof items[Symbol.iterator] === 'function') {
        try {
          const itemList = Array.from(items);
          for (let i = 0; i < itemList.length; i += 1) {
            const item = itemList[i];
            if (!item || !Array.isArray(item.types) || typeof item.getType !== 'function') {
              continue;
            }
            const typesToCheck = ['text/plain', 'text/html'];
            for (let t = 0; t < typesToCheck.length; t += 1) {
              const mime = typesToCheck[t];
              if (item.types.indexOf(mime) === -1) {
                continue;
              }
              const blob = await item.getType(mime);
              const raw = await readBlobText(blob);
              const candidate = mime === 'text/html' ? stripHtmlTags(raw) : raw;
              const match = detectThreat(candidate);
              if (match) {
                reportBlocked(match, 'clipboard.write', candidate);
                return undefined;
              }
            }
          }
        } catch {
          // Fall through to original write if ClipboardItem inspection fails.
        }
      }
      return fnApply.call(original, this, arguments);
    };
  }

  function getSelectedOrActiveText() {
    let candidate = '';
    try {
      const sel = nativeGetSelection();
      if (sel) {
        candidate = sel.toString() || '';
      }
    } catch {
      candidate = '';
    }

    if (!candidate) {
      try {
        const el = document.activeElement;
        if (el && (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT')) {
          const val = typeof el.value === 'string' ? el.value : '';
          if (typeof el.selectionStart === 'number' && typeof el.selectionEnd === 'number' && el.selectionEnd > el.selectionStart) {
            candidate = val.slice(el.selectionStart, el.selectionEnd);
          } else {
            candidate = val;
          }
        }
      } catch {
        // Ignore activeElement access errors.
      }
    }
    return candidate;
  }

  function wrapExecCommand(original) {
    return function execCommand(commandId) {
      const isCopy = typeof commandId === 'string' && commandId.toLowerCase() === 'copy';
      if (isEnabled && isCopy) {
        const selected = getSelectedOrActiveText();
        const match = detectThreat(selected);
        if (match) {
          reportBlocked(match, 'execCommand.copy', selected);
          return true;
        }

        const prevInExec = inExecCommandCopy;
        const prevBlocked = blockedDuringCopy;
        inExecCommandCopy = true;
        blockedDuringCopy = false;
        try {
          const result = fnApply.call(original, this, arguments);
          if (blockedDuringCopy) {
            return true;
          }
          return result;
        } finally {
          inExecCommandCopy = prevInExec;
          blockedDuringCopy = prevBlocked;
        }
      }
      return fnApply.call(original, this, arguments);
    };
  }

  function wrapSetData(original) {
    return function setData(format, data) {
      if (isEnabled && (inCopyEvent || inExecCommandCopy)) {
        const fmt = typeof format === 'string' ? format.toLowerCase() : '';
        if (!fmt || fmt === 'text' || fmt === 'text/plain' || fmt === 'text/html') {
          const raw = data == null ? '' : String(data);
          const candidate = fmt === 'text/html' ? stripHtmlTags(raw) : raw;
          const match = detectThreat(candidate);
          if (match) {
            blockedDuringCopy = true;
            reportBlocked(
              match,
              inExecCommandCopy ? 'execCommand.copy' : 'clipboardData.setData',
              candidate
            );
            return;
          }
        }
      }
      return fnApply.call(original, this, arguments);
    };
  }

  // Listen for copy events in capture phase to track legitimate copy-handler setData calls.
  nativeAddEventListener(
    'copy',
    () => {
      if (!isEnabled) {
        return;
      }
      inCopyEvent = true;
      queueMicrotask(() => {
        inCopyEvent = false;
      });
    },
    true
  );

  // Listen for configuration updates from ISOLATED world content script.
  nativeAddEventListener('__cfs_config', (event) => {
    if (event && event.detail && typeof event.detail.enabled === 'boolean') {
      isEnabled = event.detail.enabled;
    }
  });

  // 1 & 2. Hook navigator.clipboard.writeText & navigator.clipboard.write.
  if (typeof Clipboard !== 'undefined' && Clipboard.prototype) {
    installMethodHook(Clipboard.prototype, 'writeText', wrapWriteText);
    installMethodHook(Clipboard.prototype, 'write', wrapWrite);
  }
  if (typeof navigator !== 'undefined' && navigator.clipboard) {
    installMethodHook(navigator.clipboard, 'writeText', wrapWriteText);
    installMethodHook(navigator.clipboard, 'write', wrapWrite);
  }

  // 3. Hook document.execCommand('copy') and DataTransfer.prototype.setData.
  if (typeof Document !== 'undefined' && Document.prototype) {
    installMethodHook(Document.prototype, 'execCommand', wrapExecCommand);
  }
  if (typeof document !== 'undefined') {
    installMethodHook(document, 'execCommand', wrapExecCommand);
  }
  if (typeof DataTransfer !== 'undefined' && DataTransfer.prototype) {
    installMethodHook(DataTransfer.prototype, 'setData', wrapSetData);
  }

  // Notify ISOLATED world that interceptor is ready to receive initial config.
  try {
    nativeDispatchEvent(new NativeCustomEvent('__cfs_ready'));
  } catch {
    // Ignore dispatch errors.
  }
})();
