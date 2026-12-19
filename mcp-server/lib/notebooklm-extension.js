import { strToU8, zipSync } from 'fflate';

/**
 * Generates a ready-to-load Manifest V3 Chrome/Edge extension zip in memory
 * using fflate — works on Vercel, Cloudflare Workers, and Node.js.
 *
 * The extension reads live HttpOnly Google/NotebookLM cookies via chrome.cookies
 * (which page JS cannot access) and automatically syncs them to the user's
 * ClassSync Hub over HTTPS using a scoped X-Sync-Token header.
 */
export function buildNotebookLmExtensionFiles({ defaultHubUrl = '' } = {}) {
  const safeHubUrl = String(defaultHubUrl || '').trim().replace(/\/+$/, '');

  const manifest = {
    manifest_version: 3,
    name: 'ClassSync NotebookLM Auto-Sync',
    version: '1.2.0',
    description:
      'Automatically keeps your ClassSync Hub connected to Google NotebookLM by syncing session cookies securely in the background.',
    permissions: ['cookies', 'storage', 'alarms'],
    host_permissions: [
      'https://*.google.com/*',
      'https://notebook.google.com/*',
      'https://notebooklm.google.com/*',
      'https://accounts.google.com/*',
      'https://*/*',
      'http://localhost/*',
      'http://127.0.0.1/*',
    ],
    background: {
      service_worker: 'background.js',
    },
    action: {
      default_title: 'ClassSync NotebookLM Auto-Sync',
      default_popup: 'popup.html',
    },
  };

  const backgroundJs = `const DEFAULT_HUB_URL = ${JSON.stringify(safeHubUrl)};
const SYNC_ALARM = 'classsync-nlm-sync';
let debounceTimer = null;

function isValidHubUrl(raw) {
  try {
    const u = new URL(String(raw || '').trim());
    const local = u.hostname === 'localhost' || u.hostname === '127.0.0.1';
    return u.protocol === 'https:' || (u.protocol === 'http:' && local);
  } catch {
    return false;
  }
}

function serializeCookie(c) {
  return {
    name: c.name,
    value: c.value,
    domain: c.domain,
    path: c.path || '/',
    secure: Boolean(c.secure),
    httpOnly: Boolean(c.httpOnly),
    expires: c.expirationDate ? Math.floor(c.expirationDate) : -1,
    ...(c.partitionKey ? { partitionKey: c.partitionKey } : {}),
  };
}

function extractWiz(html, key) {
  const text = String(html || '');
  const escaped = key.replace(/[^a-zA-Z0-9_]/g, '');
  let pos = 0;
  while (pos < text.length) {
    const idx = text.indexOf('"' + escaped + '"', pos);
    if (idx === -1) break;
    const m = /^"\\s*:\\s*"((?:[^"\\\\]|\\\\.)+)"/.exec(text.slice(idx + escaped.length + 1));
    if (m && m[1]) return m[1];
    pos = idx + escaped.length + 2;
  }
  pos = 0;
  while (pos < text.length) {
    const escIdx = text.indexOf('\\\\"' + escaped + '\\\\"', pos);
    if (escIdx === -1) break;
    const m2 = /^\\\\"\\s*:\\s*\\\\"((?:[^"\\\\]|\\\\\\\\.)+)\\\\"/.exec(text.slice(escIdx + escaped.length + 2));
    if (m2 && m2[1]) return m2[1].replace(/\\\\\\\\/g, '\\\\');
    pos = escIdx + escaped.length + 4;
  }
  return '';
}

async function extractBrowserPageTokens() {
  const hosts = [
    'https://notebook.google.com/',
    'https://notebook.google.com/?authuser=0',
    'https://notebooklm.google.com/',
  ];
  for (const url of hosts) {
    try {
      const res = await fetch(url, {
        method: 'GET',
        credentials: 'include',
        redirect: 'follow',
      });
      if (!res.ok) continue;
      const html = await res.text();
      const csrfToken = extractWiz(html, 'SNlM0e');
      if (!csrfToken) continue;
      let origin = '';
      try {
        origin = new URL(res.url || url).origin;
      } catch {
        origin = new URL(url).origin;
      }
      return {
        csrfToken,
        sessionId: extractWiz(html, 'FdrFJe'),
        buildLabel: extractWiz(html, 'cfb2h'),
        origin,
      };
    } catch {
      // try next host
    }
  }
  return null;
}

async function gatherGoogleCookies() {
  const [g, nb, nlm, acc] = await Promise.all([
    chrome.cookies.getAll({ domain: 'google.com' }),
    chrome.cookies.getAll({ url: 'https://notebook.google.com/' }),
    chrome.cookies.getAll({ url: 'https://notebooklm.google.com/' }),
    chrome.cookies.getAll({ url: 'https://accounts.google.com/' }),
  ]);
  const nowSec = Date.now() / 1000;
  const dedup = new Map();
  for (const c of [...g, ...nb, ...nlm, ...acc]) {
    if (!c || !c.name || !c.value) continue;
    if (c.path && c.path !== '/') continue;
    if (c.expirationDate && c.expirationDate < nowSec) continue;
    const key = \`\${c.domain}|\${c.path || '/'}|\${c.name}\`;
    const prev = dedup.get(key);
    // Keep unpartitioned first-party cookie over partitioned cookie
    if (!prev || (prev.partitionKey && !c.partitionKey)) {
      dedup.set(key, serializeCookie(c));
    }
  }
  return Array.from(dedup.values());
}

async function syncNow(reason = 'manual') {
  const cfg = await chrome.storage.sync.get({
    hubUrl: DEFAULT_HUB_URL,
    syncToken: '',
    autoSync: true,
  });
  const hubUrl = String(cfg.hubUrl || DEFAULT_HUB_URL || '').trim().replace(/\\/+$/, '');
  const syncToken = String(cfg.syncToken || '').trim();

  if (reason !== 'manual' && !cfg.autoSync) {
    return { skipped: true, reason: 'auto_sync_disabled' };
  }
  if (!isValidHubUrl(hubUrl) || !syncToken) {
    const msg = 'Set Hub URL and Sync Key first.';
    await chrome.storage.local.set({ lastStatus: 'unconfigured', lastMessage: msg, lastSyncAt: Date.now() });
    return { ok: false, error: msg };
  }

  try {
    const [cookies, pageTokens] = await Promise.all([
      gatherGoogleCookies(),
      extractBrowserPageTokens(),
    ]);
    const hasSid = cookies.some((c) => c.name === 'SID' || c.name === '__Secure-1PSID' || c.name === '__Secure-3PSID');
    if (!hasSid) {
      const msg = 'Open notebook.google.com (or notebooklm.google.com) and sign in to Google first.';
      await chrome.storage.local.set({ lastStatus: 'signed_out', lastMessage: msg, lastSyncAt: Date.now() });
      return { ok: false, error: msg };
    }

    const payload = { cookies, reason };
    if (pageTokens && pageTokens.csrfToken) {
      payload.pageTokens = pageTokens;
    }

    const hasOsidNb = cookies.some((c) => (c.name === 'OSID' || c.name === '__Secure-OSID') && String(c.domain || '').includes('notebook.google.com'));
    const hasPsidts = cookies.some((c) => c.name === '__Secure-1PSIDTS' || c.name === '__Secure-3PSIDTS');
    const hasLsid = cookies.some((c) => c.name === 'LSID' || c.name === '__Host-1PLSID' || c.name === '__Host-3PLSID');
    const diag = \`[v1.2.0 tok=\${pageTokens && pageTokens.csrfToken ? 'ok' : 'miss'} osid_nb=\${hasOsidNb ? 'y' : 'n'} psidts=\${hasPsidts ? 'y' : 'n'} lsid=\${hasLsid ? 'y' : 'n'} n=\${cookies.length}]\`;

    const res = await fetch(\`\${hubUrl}/api/admin/notebooklm/sync-cookies\`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Sync-Token': syncToken,
      },
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const msg = \`\${data.message || data.error || ('HTTP ' + res.status)} \${diag}\`;
      await chrome.storage.local.set({ lastStatus: 'error', lastMessage: msg, lastSyncAt: Date.now() });
      return { ok: false, error: msg };
    }

    const msg = data.ok
      ? (data.notebookCount !== null && data.notebookCount !== undefined
          ? \`Synced \${data.cookieCount || cookies.length} cookies (\${data.notebookCount} notebooks)\`
          : \`Synced \${data.cookieCount || cookies.length} cookies\`)
      : \`\${data.error || data.message || 'Sync verification failed.'} \${diag}\`;
    await chrome.storage.local.set({
      lastStatus: data.ok ? 'connected' : 'error',
      lastMessage: msg,
      lastSyncAt: Date.now(),
    });
    return { ok: Boolean(data.ok), ...data, message: msg };
  } catch (err) {
    const msg = \`\${String(err?.message || err)} [v1.2.0]\`;
    await chrome.storage.local.set({ lastStatus: 'error', lastMessage: msg, lastSyncAt: Date.now() });
    return { ok: false, error: msg };
  }
}

function scheduleDebouncedSync(reason) {
  if (debounceTimer) clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => {
    debounceTimer = null;
    void syncNow(reason);
  }, 5000);
}

chrome.runtime.onInstalled.addListener(() => {
  chrome.alarms.create(SYNC_ALARM, { periodInMinutes: 30 });
  if (DEFAULT_HUB_URL) {
    chrome.storage.sync.get({ hubUrl: '' }, (cur) => {
      if (!cur.hubUrl) chrome.storage.sync.set({ hubUrl: DEFAULT_HUB_URL });
    });
  }
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === SYNC_ALARM) {
    void syncNow('alarm');
  }
});

chrome.cookies.onChanged.addListener((changeInfo) => {
  if (changeInfo.removed) return;
  const c = changeInfo.cookie;
  if (!c || !String(c.domain || '').includes('google.com')) return;
  if (['SID', '__Secure-1PSID', '__Secure-1PSIDTS', '__Secure-3PSIDTS', 'OSID'].includes(c.name)) {
    scheduleDebouncedSync('cookie_changed');
  }
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg && msg.type === 'SYNC_NOW') {
    syncNow('manual').then(sendResponse);
    return true;
  }
  return false;
});
`;

  const popupHtml = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>ClassSync Auto-Sync</title>
  <style>
    :root { color-scheme: dark; font-family: system-ui, -apple-system, sans-serif; }
    body { width: 320px; margin: 0; padding: 14px; background: #0c110d; color: #e7efe8; }
    h1 { font-size: 14px; margin: 0 0 4px; display: flex; align-items: center; gap: 6px; }
    .dot { width: 8px; height: 8px; border-radius: 99px; background: #99d98c; display: inline-block; }
    .ver { margin-left: auto; font-size: 10px; font-weight: 500; color: #99d98c; border: 1px solid #2a392d; background: #141c16; padding: 1px 6px; border-radius: 99px; }
    .muted { color: #90a194; font-size: 11px; margin: 0 0 12px; }
    label { display: block; font-size: 11px; color: #b5c4b8; margin-bottom: 8px; }
    input[type="text"], input[type="url"], input[type="password"] {
      width: 100%; box-sizing: border-box; margin-top: 4px; padding: 7px 9px;
      border-radius: 8px; border: 1px solid #263329; background: #141c16; color: #eef5ef; font-size: 11px;
    }
    .row { display: flex; align-items: center; gap: 6px; font-size: 11px; margin: 8px 0 10px; }
    button {
      width: 100%; border: 0; border-radius: 8px; padding: 8px 12px; font-size: 12px; font-weight: 600;
      cursor: pointer; background: #99d98c; color: #0a140b; margin-top: 4px;
    }
    button.secondary { background: #1b261d; color: #dbe7dd; border: 1px solid #2a392d; }
    #status { margin-top: 10px; padding: 8px; border-radius: 8px; background: #141c16; font-size: 11px; line-height: 1.4; border: 1px solid #233025; word-break: break-word; }
    .ok { color: #99d98c; }
    .err { color: #ff8e8e; }
  </style>
</head>
<body>
  <h1><span class="dot"></span> ClassSync Auto-Sync <span class="ver">v1.2.0</span></h1>
  <p class="muted">Syncs live Gemini Notebook / NotebookLM cookies to your Hub automatically every 30 min.</p>
  <label>
    ClassSync Hub URL
    <input id="hubUrl" type="url" placeholder="https://your-app.vercel.app" />
  </label>
  <label>
    Auto-Sync Key (from Hub Console)
    <input id="syncToken" type="password" placeholder="cs_nlmsync_..." />
  </label>
  <label class="row">
    <input id="autoSync" type="checkbox" checked />
    <span>Keep synced automatically in background</span>
  </label>
  <button id="saveBtn" type="button">Save &amp; Sync Now</button>
  <button id="syncOnlyBtn" class="secondary" type="button">Sync Now</button>
  <div id="status">Ready.</div>
  <script src="popup.js"></script>
</body>
</html>
`;

  const popupJs = `const DEFAULT_HUB_URL = ${JSON.stringify(safeHubUrl)};
const hubEl = document.getElementById('hubUrl');
const tokEl = document.getElementById('syncToken');
const autoEl = document.getElementById('autoSync');
const statusEl = document.getElementById('status');

function setStatus(text, kind = '') {
  statusEl.textContent = text;
  statusEl.className = kind;
}

async function loadState() {
  const cfg = await chrome.storage.sync.get({
    hubUrl: DEFAULT_HUB_URL,
    syncToken: '',
    autoSync: true,
  });
  hubEl.value = cfg.hubUrl || DEFAULT_HUB_URL;
  tokEl.value = cfg.syncToken || '';
  autoEl.checked = cfg.autoSync !== false;

  const local = await chrome.storage.local.get({ lastStatus: '', lastMessage: '', lastSyncAt: 0 });
  if (local.lastMessage) {
    const when = local.lastSyncAt ? new Date(local.lastSyncAt).toLocaleTimeString() : '';
    const cls = local.lastStatus === 'connected' ? 'ok' : local.lastStatus === 'error' ? 'err' : '';
    setStatus(\`\${local.lastMessage}\${when ? ' · ' + when : ''}\`, cls);
  }
}

async function triggerSync() {
  setStatus('Syncing NotebookLM cookies...');
  const res = await chrome.runtime.sendMessage({ type: 'SYNC_NOW' });
  if (res && res.ok) {
    setStatus(res.message || 'Synced successfully!', 'ok');
  } else {
    setStatus((res && (res.error || res.message)) || 'Sync failed.', 'err');
  }
}

document.getElementById('saveBtn').addEventListener('click', async () => {
  const hubUrl = hubEl.value.trim().replace(/\\/+$/, '');
  const syncToken = tokEl.value.trim();
  await chrome.storage.sync.set({ hubUrl, syncToken, autoSync: autoEl.checked });
  await triggerSync();
});

document.getElementById('syncOnlyBtn').addEventListener('click', () => {
  void triggerSync();
});

void loadState();
`;

  const readme = `ClassSync NotebookLM Auto-Sync Extension (Chrome / Edge / Brave)
================================================================

1. Unzip this folder somewhere permanent (e.g., ~/classsync-autosync).
2. Open chrome://extensions in your browser.
3. Enable "Developer mode" (top right).
4. Click "Load unpacked" and pick the unzipped folder.
5. Click the extension icon, paste your Auto-Sync Key from the ClassSync Console, and click "Save & Sync Now".

After that, your Hub stays synced automatically every 30 minutes and whenever Google rotates your session cookies!
`;

  return {
    'manifest.json': strToU8(JSON.stringify(manifest, null, 2)),
    'background.js': strToU8(backgroundJs),
    'popup.html': strToU8(popupHtml),
    'popup.js': strToU8(popupJs),
    'README.txt': strToU8(readme),
  };
}

export function buildNotebookLmExtensionZip({ defaultHubUrl = '' } = {}) {
  const files = buildNotebookLmExtensionFiles({ defaultHubUrl });
  return zipSync(files, { level: 6 });
}
