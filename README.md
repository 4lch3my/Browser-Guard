# 4lch3my's Browser-Guard

Manifest V3 Chrome extension that blocks ClickFix / Fake CAPTCHA clipboard-hijacking attacks at `document_start` with **zero DOM polling** (`storage` + `activeTab` permissions only).

## Install

1. Download all data as a .zip file.
2. Extract to a folder at Your desired location.
3. Open `chrome://extensions` and enable **Developer mode**.
4. Click **Load unpacked** and select the extracted folder from above.
5. *(Optional)* Pin the extension to the toolbar to see per-tab red block badges.

### Enterprise Policy (Optional)

Deploy via Chrome managed storage (`schema.json`). Precedence: `allowedDomains` (managed) > `forceEnabled` (managed) > user settings.

```json
{
  "forceEnabled": true,
  "allowedDomains": ["intranet.corp.example", "*.internal.example"]
}
```
## How It Works

| File | Context | Role |
| --- | --- | --- |
| `src/interceptor.js` | `MAIN` (`document_start`, `all_frames`) | Hooks `navigator.clipboard.writeText`, `navigator.clipboard.write`, `document.execCommand('copy')`, and `DataTransfer.prototype.setData` (`copy`). Runs pre-compiled regexes (PowerShell, `mshta`, `cmd /c`, LOLBins, `curl\|sh`, `osascript`/base64-to-shell, fake CAPTCHA comment lures) with zero-width & caret de-obfuscation. Silently neutralizes matches and emits `__cfs_blocked`. |
| `src/content.js` | `ISOLATED` (`document_start`, `all_frames`) | Syncs `chrome.storage.sync` + `chrome.storage.managed` (`forceEnabled`, `allowedDomains`) via `__cfs_config`, forwards blocks to the service worker, and renders a closed Shadow DOM toast (rule badge, payload inspector, 9s auto-dismiss) in the top frame. |
| `src/background.js` | Service Worker | Tracks per-tab red badge counts in `chrome.storage.session` (reset on navigation), stores `totalBlocked` + a 25-entry rolling log in `chrome.storage.local`, and relays iframe blocks to frame `0`. |
| `popup/` & `options/` | Extension UI | Auto light/dark 300px popup (global & per-site toggles, policy status, counters) and settings page (toast toggle, domain/wildcard allowlist, recent log). |
| `schema.json` | Managed Policy | Chrome Enterprise schema for `forceEnabled` (`boolean`) and `allowedDomains` (`string[]`). |


## Quick Test

1. In `chrome://extensions` → **ClickFix Shield** → **Details**, enable **Allow access to file URLs** (or serve the folder on `http://localhost`).
2. Open `test.html`, click any attack simulation button, and paste (`Ctrl+V`) into the verification box — malicious payloads are neutralized and flagged, while **Harmless Copy** passes through.
