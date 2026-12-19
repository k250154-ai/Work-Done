const ALL_SCOPES = ['read_classroom', 'read_files', 'read_notebooklm', 'write_notebooklm'];

const state = {
  session: null,
  bots: [],
  stats: null,
  activeTab: 'connectors',
  window: '24h',
  livePoll: false,
  pollTimer: null,
  snippetPlatform: 'claude',
  snippetToken: '',
  selectedLogId: null,
  courses: [],
  courseSearch: '',
  selectedSemester: 'All',
  selectedCourseId: null,
  classroomView: 'courses',
  todoStatus: 'pending',
  // NotebookLM state
  notebooks: [],
  notebookSearch: '',
  selectedNotebookId: null,
  selectedNotebook: null,
  notebookSubtab: 'sources',
  notebookArtifacts: [],
  notebookConversationId: null,
  notebookLastAnswer: null,
  audioPollTimer: null,
  pendingSendFile: null,
};

const $ = (id) => document.getElementById(id);

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function safeHref(url) {
  try {
    const parsed = new URL(String(url || ''), window.location.origin);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
  } catch {
    // ignore invalid URL
  }
  return '#';
}

function formatBytes(bytes) {
  if (!bytes) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatRelTime(ts) {
  if (!ts) return 'Never';
  const diff = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (diff < 60) return `${diff}s ago`;
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  return `${Math.floor(diff / 86400)}d ago`;
}

function debounce(fn, ms = 180) {
  let timer = null;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  };
}

function toast(message) {
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = message;
  $('toast-root').appendChild(el);
  setTimeout(() => el.remove(), 2900);
}

async function api(path, options = {}) {
  const res = await fetch(path, {
    credentials: 'same-origin',
    ...options,
    headers: {
      ...(options.body ? { 'content-type': 'application/json' } : {}),
      ...(options.headers || {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = data.message || data.error || `Request failed (${res.status})`;
    if (res.status === 401 && path !== '/api/admin/login') {
      stopLivePoll();
      stopAudioPoll();
      $('auth-gate').classList.remove('hidden');
      $('app-shell').classList.add('hidden');
      $('login-error').textContent = 'Session expired — please sign in again.';
      $('login-error').classList.remove('hidden');
      $('login-password').focus();
    }
    const err = new Error(msg);
    err.status = res.status;
    throw err;
  }
  return data;
}

// ---- Visibility-aware Polling ----
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    if (state.pollTimer) {
      clearInterval(state.pollTimer);
      state.pollTimer = null;
    }
    stopAudioPoll();
  } else {
    if (state.livePoll && !state.pollTimer) {
      state.pollTimer = setInterval(() => {
        if (!document.hidden) loadStats().catch(() => {});
      }, 5000);
    }
    maybeStartAudioPoll();
  }
});

// ---- Boot & Auth ----
async function boot() {
  const url = new URL(window.location.href);
  const oauthQuery = url.searchParams.get('oauth');
  if (oauthQuery) {
    const reason = url.searchParams.get('reason');
    window.history.replaceState({}, '', '/');
    setTimeout(() => {
      if (oauthQuery === 'connected') toast('Google Classroom connected successfully');
      else toast(`Google OAuth error: ${reason || 'unknown'}`);
    }, 100);
  }

  try {
    state.session = await api('/api/admin/session');
  } catch (e) {
    $('auth-gate').classList.remove('hidden');
    $('app-shell').classList.add('hidden');
    $('login-error').textContent = e.message;
    $('login-error').classList.remove('hidden');
    toast(e.message);
    return;
  }

  if (state.session.authRequired && !state.session.authenticated) {
    $('auth-gate').classList.remove('hidden');
    $('app-shell').classList.add('hidden');
    return;
  }

  $('auth-gate').classList.add('hidden');
  $('app-shell').classList.remove('hidden');
  renderSessionChrome();
  await Promise.all([loadBots(), loadStats()]);
  renderSnippets();
}

function renderSessionChrome() {
  const { origin, oauth, notebooklm, runtime, authRequired } = state.session;
  $('origin-label').textContent = `${origin}${runtime === 'cloudflare-workers' ? ' · CF Edge' : ''}`;
  $('ep-mcp').textContent = `${origin}/mcp`;
  $('ep-openapi').textContent = `${origin}/openapi.json`;
  $('ep-health').textContent = `${origin}/api/health`;
  $('logout-btn').classList.toggle('hidden', !authRequired);

  // Google Classroom OAuth Pill
  const pill = $('oauth-pill-btn');
  const pillText = $('oauth-pill-text');
  const actionBtn = $('oauth-action-btn');
  const banner = $('oauth-banner');

  pill.classList.remove('connected', 'disconnected');
  $('oauth-redirect-uri').textContent = `${origin}/auth/google/callback`;
  if (!$('oauth-client-id').value && oauth.defaultClientId) {
    $('oauth-client-id').value = oauth.defaultClientId;
  }
  if (oauth.email && !$('oauth-email-input').value) {
    $('oauth-email-input').value = oauth.email;
  }

  if (oauth.connected) {
    pill.classList.add('connected');
    pillText.textContent = oauth.email
      ? `Google: ${oauth.email}`
      : `Google (${oauth.mode === 'env' ? 'Env' : 'OAuth'})`;
    $('oauth-env-box')?.classList.toggle('hidden', Boolean(oauth.envSynced));
    actionBtn.classList.add('hidden');
    banner.classList.add('hidden');
  } else {
    pill.classList.add('disconnected');
    pillText.textContent = 'Google Off';
    $('oauth-env-box')?.classList.add('hidden');
    actionBtn.textContent = 'Connect Google';
    actionBtn.classList.remove('hidden');
    actionBtn.onclick = openOAuthModal;
    banner.className = 'banner warn';
    banner.innerHTML = oauth.hasClientCredentials
      ? 'Google Classroom is not authorized yet. Click <strong>Connect Google</strong> above to sign in with your Gmail or university account.'
      : 'Click <strong>Connect Google</strong> above to add your Google OAuth Client Secret or Refresh Token and link your Classroom.';
    banner.classList.remove('hidden');
  }

  // NotebookLM Pill
  const nlmPill = $('nlm-pill-btn');
  const nlmText = $('nlm-pill-text');
  nlmPill.classList.remove('connected', 'configured', 'auth_expired', 'unreachable');
  if (notebooklm?.configured) {
    if (notebooklm.status === 'connected') {
      nlmPill.classList.add('connected');
      const count = typeof notebooklm.notebookCount === 'number' ? ` (${notebooklm.notebookCount})` : '';
      nlmText.textContent = `NotebookLM${count}`;
    } else if (notebooklm.status === 'auth_expired') {
      nlmPill.classList.add('auth_expired');
      nlmText.textContent = 'NotebookLM Auth';
    } else if (notebooklm.status === 'unreachable') {
      nlmPill.classList.add('unreachable');
      nlmText.textContent = 'NotebookLM Down';
    } else {
      nlmPill.classList.add('configured');
      nlmText.textContent = `NotebookLM (${notebooklm.transport})`;
    }
  } else {
    nlmText.textContent = 'NotebookLM Off';
  }
  $('nlm-unconfigured-banner')?.classList.toggle('hidden', Boolean(notebooklm?.configured));
}

// ---- Google OAuth Modal ----
function openOAuthModal() {
  const oauth = state.session?.oauth || {};
  $('oauth-modal-sub').textContent = oauth.hasClientCredentials
    ? `Client ready (${oauth.clientIdPreview || 'env'})`
    : 'Client secret needed before Google sign-in';
  $('oauth-start-btn').disabled = !oauth.hasClientCredentials;
  $('oauth-modal').classList.remove('hidden');
}

$('oauth-pill-btn').addEventListener('click', openOAuthModal);
$('close-oauth-modal').addEventListener('click', () => $('oauth-modal').classList.add('hidden'));
$('oauth-modal').addEventListener('click', (e) => {
  if (e.target === $('oauth-modal')) $('oauth-modal').classList.add('hidden');
});

$('copy-redirect-uri').addEventListener('click', async () => {
  await navigator.clipboard.writeText($('oauth-redirect-uri').textContent);
  toast('Redirect URI copied');
});

$('oauth-signin-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const email = $('oauth-email-input').value.trim();
  window.location.href = email
    ? `/auth/google?email=${encodeURIComponent(email)}`
    : '/auth/google';
});

$('oauth-config-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const payload = {
      clientId: $('oauth-client-id').value.trim() || undefined,
      clientSecret: $('oauth-client-secret').value.trim() || undefined,
      refreshToken: $('oauth-refresh-token').value.trim() || undefined,
      email: $('oauth-email-input').value.trim() || undefined,
    };
    const res = await api('/api/admin/oauth/config', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    $('oauth-client-secret').value = '';
    $('oauth-refresh-token').value = '';
    state.session.oauth = res.oauth;
    renderSessionChrome();
    openOAuthModal();
    toast(res.oauth.connected ? 'Google Classroom connected!' : 'OAuth credentials saved');
  } catch (err) {
    toast(err.message);
  }
});

async function disconnectGoogle() {
  try {
    const res = await api('/api/admin/oauth/disconnect', { method: 'POST' });
    state.session.oauth = res.oauth;
    renderSessionChrome();
    toast('Disconnected Web OAuth token');
  } catch (e) {
    toast(e.message);
  }
}

$('copy-cf-env-btn')?.addEventListener('click', async () => {
  try {
    const res = await api('/api/admin/oauth/env-export');
    await navigator.clipboard.writeText(res.envText);
    toast('Copied .env keys');
  } catch (err) {
    toast(err.message);
  }
});

$('copy-cf-cmd-btn')?.addEventListener('click', async () => {
  try {
    const res = await api('/api/admin/oauth/env-export');
    await navigator.clipboard.writeText(res.wranglerCommands || res.envText);
    toast('Copied Cloudflare wrangler secret commands');
  } catch (err) {
    toast(err.message);
  }
});

$('oauth-disconnect-modal-btn')?.addEventListener('click', async () => {
  await disconnectGoogle();
  $('oauth-modal').classList.add('hidden');
});

// ---- NotebookLM Settings Modal ----
function openNlmModal() {
  const nlm = state.session?.notebooklm || {};
  $('nlm-mode-input').value = nlm.mode || 'auto';
  $('nlm-url-input').value = nlm.bridgeOrigin || '';
  $('nlm-secret-input').value = '';
  $('nlm-auth-json-input').value = '';
  $('nlm-modal-sub').textContent = nlm.configured
    ? `Active: ${nlm.transport} · Status: ${nlm.status}${nlm.hasServiceBinding ? ' · Service Binding detected' : ''}`
    : 'Not configured yet';
  const metaEl = $('nlm-sync-meta');
  if (metaEl) {
    const parts = [];
    if (nlm.lastSyncedAt) parts.push(`Last synced: ${new Date(nlm.lastSyncedAt).toLocaleString()}`);
    if (nlm.lastRotatedAt) parts.push(`Last auto-rotated: ${new Date(nlm.lastRotatedAt).toLocaleString()}`);
    metaEl.textContent = parts.length ? parts.join(' · ') : 'Auto-sync not run yet.';
  }
  $('nlm-modal').classList.remove('hidden');
}

$('nlm-pill-btn').addEventListener('click', openNlmModal);
$('nlm-open-settings-btn').addEventListener('click', openNlmModal);
$('close-nlm-modal').addEventListener('click', () => $('nlm-modal').classList.add('hidden'));
$('nlm-modal').addEventListener('click', (e) => {
  if (e.target === $('nlm-modal')) $('nlm-modal').classList.add('hidden');
});

$('nlm-config-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const payload = {
      mode: $('nlm-mode-input').value,
      bridgeUrl: $('nlm-url-input').value.trim(),
    };
    const secretVal = $('nlm-secret-input').value.trim();
    if (secretVal) payload.bridgeSecret = secretVal;
    const authVal = $('nlm-auth-json-input').value.trim();
    if (authVal) payload.authJson = authVal;

    const res = await api('/api/admin/notebooklm/config', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    state.session.notebooklm = res.notebooklm;
    $('nlm-secret-input').value = '';
    $('nlm-auth-json-input').value = '';
    renderSessionChrome();
    openNlmModal();
    toast('NotebookLM bridge settings saved');
  } catch (err) {
    toast(err.message);
  }
});

$('nlm-test-btn').addEventListener('click', async () => {
  const btn = $('nlm-test-btn');
  btn.disabled = true;
  btn.textContent = 'Testing...';
  try {
    const res = await api('/api/admin/notebooklm/test', { method: 'POST' });
    state.session.notebooklm = res.notebooklm;
    renderSessionChrome();
    openNlmModal();
    if (res.ok) {
      toast(`Connected to ${res.runtime} (${res.notebookCount ?? '?'} notebooks)`);
      if (state.activeTab === 'notebooks') loadNotebooks(true);
    } else {
      toast(`Bridge test failed: ${res.error || res.status}`);
    }
  } catch (err) {
    toast(err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Test Connection';
  }
});

$('nlm-copy-sync-key-btn')?.addEventListener('click', async () => {
  try {
    const res = await api('/api/admin/notebooklm/sync-token', {
      method: 'POST',
      body: JSON.stringify({ rotate: false }),
    });
    await navigator.clipboard.writeText(res.token);
    toast('Copied Auto-Sync Key — paste it into the browser extension');
  } catch (err) {
    toast(err.message);
  }
});

$('nlm-rotate-sync-key-btn')?.addEventListener('click', async () => {
  try {
    const res = await api('/api/admin/notebooklm/sync-token', {
      method: 'POST',
      body: JSON.stringify({ rotate: true }),
    });
    await navigator.clipboard.writeText(res.token);
    toast('Rotated Auto-Sync Key (old extension tokens revoked) and copied');
  } catch (err) {
    toast(err.message);
  }
});

$('nlm-copy-env-btn').addEventListener('click', async () => {
  try {
    const res = await api('/api/admin/notebooklm/env-export');
    await navigator.clipboard.writeText(res.wranglerCommands || res.envText);
    toast('Copied Vercel & Cloudflare deploy commands');
  } catch (err) {
    toast(err.message);
  }
});

$('nlm-disconnect-btn').addEventListener('click', async () => {
  try {
    const res = await api('/api/admin/notebooklm/disconnect', { method: 'POST' });
    state.session.notebooklm = res.notebooklm;
    state.notebooks = [];
    state.selectedNotebook = null;
    state.selectedNotebookId = null;
    renderSessionChrome();
    renderNotebooksList();
    $('nlm-detail-pane').innerHTML = '<p class="muted">NotebookLM bridge disconnected.</p>';
    $('nlm-modal').classList.add('hidden');
    toast('NotebookLM disconnected');
  } catch (err) {
    toast(err.message);
  }
});

// ---- Login / Logout ----
$('login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('login-error').classList.add('hidden');
  try {
    await api('/api/admin/login', {
      method: 'POST',
      body: JSON.stringify({
        username: $('login-username').value.trim(),
        password: $('login-password').value,
      }),
    });
    $('login-password').value = '';
    await boot();
  } catch (err) {
    $('login-error').textContent = err.message;
    $('login-error').classList.remove('hidden');
  }
});

$('logout-btn').addEventListener('click', async () => {
  await api('/api/admin/logout', { method: 'POST' });
  stopLivePoll();
  stopAudioPoll();
  await boot();
});

// ---- Tabs ----
document.querySelectorAll('.tab').forEach((btn) => {
  btn.addEventListener('click', () => {
    const target = btn.dataset.tab;
    state.activeTab = target;
    document.querySelectorAll('.tab').forEach((b) => b.classList.toggle('active', b === btn));
    document.querySelectorAll('.tab-panel').forEach((p) => {
      p.classList.toggle('hidden', p.id !== `tab-${target}`);
    });
    if (target === 'usage') loadStats();
    if (target === 'classroom' && state.courses.length === 0) loadCourses();
    if (target === 'notebooks' && state.session?.notebooklm?.configured && state.notebooks.length === 0) {
      loadNotebooks();
    }
  });
});

// ---- Connectors & Bots ----
async function loadBots() {
  const res = await api('/api/admin/bots');
  state.bots = res.bots || [];
  renderBots();
  populateBotFilter();
}

function populateBotFilter() {
  const sel = $('filter-bot');
  const current = sel.value;
  const opts = ['<option value="">All Bots</option>'];
  for (const b of state.bots) {
    opts.push(`<option value="${escapeHtml(b.id)}">${escapeHtml(b.name)}</option>`);
  }
  opts.push('<option value="master">Master Secret</option>');
  opts.push('<option value="oauth-mcp">OAuth MCP Client</option>');
  opts.push('<option value="web-console">Web Preview</option>');
  sel.innerHTML = opts.join('');
  sel.value = current;
}

function renderBots() {
  const container = $('bots-list');
  if (state.bots.length === 0) {
    container.innerHTML = `
      <div class="card" style="grid-column: 1 / -1;">
        <p class="muted">No dedicated bot connectors yet. Click <strong>+ Add Bot Connector</strong> to create scoped API keys for ChatGPT, Claude, Cursor, or Gemini CLI.</p>
      </div>`;
    return;
  }

  container.innerHTML = state.bots
    .map((b) => {
      const scopes = Array.isArray(b.scopes) ? b.scopes : [];
      const scopePills = ALL_SCOPES.map((sc) => {
        const on = scopes.includes(sc);
        const isNlm = sc.includes('notebooklm');
        return `<button type="button" class="scope-toggle ${on ? 'on' : ''} ${isNlm ? 'nlm' : ''}" data-action="scope" data-scope="${sc}" title="Click to toggle ${sc}">${on ? '✓ ' : ''}${sc}</button>`;
      }).join('');
      return `
    <article class="bot-card ${b.enabled ? '' : 'paused'}" data-bot-id="${escapeHtml(b.id)}">
      <div class="row between gap-sm">
        <div>
          <div class="row gap-xs wrap">
            <strong>${escapeHtml(b.name)}</strong>
            <span class="badge ${b.enabled ? 'badge-sage' : 'badge-amber'}">${b.enabled ? 'Active' : 'Paused'}</span>
            <span class="badge badge-muted">${escapeHtml(b.platform)}</span>
          </div>
          <span class="muted mono" style="font-size:11px;">${escapeHtml(b.keyPreview)} · limit ${b.rateLimitPerMin ? `${b.rateLimitPerMin}/min` : 'unlimited'}</span>
        </div>
        <div class="row gap-xs">
          <button class="btn btn-ghost btn-xs" data-action="toggle">${b.enabled ? 'Pause' : 'Enable'}</button>
          <button class="btn btn-ghost btn-xs" data-action="rotate">Rotate</button>
          <button class="btn btn-danger-ghost btn-xs" data-action="delete">Revoke</button>
        </div>
      </div>
      <div class="bot-scopes-row">${scopePills}</div>
      <div class="bot-stats-row mono">
        <div><span class="bot-stat-label">Requests</span><span class="bot-stat-val">${b.requestCount}</span></div>
        <div><span class="bot-stat-label">Avg Latency</span><span class="bot-stat-val text-sage">${b.avgLatencyMs} ms</span></div>
        <div><span class="bot-stat-label">Tokens Est</span><span class="bot-stat-val">${b.totalEstTokens.toLocaleString()}</span></div>
        <div><span class="bot-stat-label">Last Seen</span><span class="bot-stat-val">${formatRelTime(b.lastUsedAt)}</span></div>
      </div>
    </article>`;
    })
    .join('');

  container.querySelectorAll('.bot-card').forEach((card) => {
    const id = card.dataset.botId;
    card.querySelector('[data-action="toggle"]').addEventListener('click', async () => {
      const bot = state.bots.find((x) => x.id === id);
      if (!bot) return;
      await api(`/api/admin/bots/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ enabled: !bot.enabled }),
      });
      await Promise.all([loadBots(), loadStats()]);
      toast(bot.enabled ? `Paused ${bot.name}` : `Enabled ${bot.name}`);
    });
    card.querySelector('[data-action="rotate"]').addEventListener('click', async () => {
      const res = await api(`/api/admin/bots/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ action: 'rotate' }),
      });
      showRevealedToken(res.bot, res.token);
      await loadBots();
      toast(`Rotated key for ${res.bot.name}`);
    });
    card.querySelector('[data-action="delete"]').addEventListener('click', async () => {
      await api(`/api/admin/bots/${encodeURIComponent(id)}`, { method: 'DELETE' });
      await Promise.all([loadBots(), loadStats()]);
      toast('Bot connector revoked');
    });
    card.querySelectorAll('[data-action="scope"]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const bot = state.bots.find((x) => x.id === id);
        if (!bot) return;
        const sc = btn.dataset.scope;
        const current = new Set(Array.isArray(bot.scopes) ? bot.scopes : []);
        if (current.has(sc)) {
          if (current.size <= 1) {
            toast('A bot must keep at least one scope.');
            return;
          }
          current.delete(sc);
        } else {
          current.add(sc);
        }
        await api(`/api/admin/bots/${encodeURIComponent(id)}`, {
          method: 'PATCH',
          body: JSON.stringify({ scopes: Array.from(current) }),
        });
        await loadBots();
        toast(`Updated ${bot.name} scopes`);
      });
    });
  });
}

function showRevealedToken(bot, token) {
  $('new-token-bot-name').textContent = bot.name;
  $('new-token-value').textContent = token;
  $('new-token-banner').classList.remove('hidden');
  state.snippetToken = token;
  $('snippet-token-input').value = token;
  const mapPlatform = { claude: 'claude', chatgpt: 'chatgpt-mcp', cursor: 'cursor', gemini: 'gemini' };
  if (mapPlatform[bot.platform]) {
    selectSnippetPlatform(mapPlatform[bot.platform]);
  } else {
    renderSnippets();
  }
}

$('open-new-bot-btn').addEventListener('click', () => {
  $('new-bot-form').classList.toggle('hidden');
  $('bot-name-input').focus();
});

$('cancel-new-bot-btn').addEventListener('click', () => {
  $('new-bot-form').classList.add('hidden');
});

$('new-bot-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const scopes = Array.from(document.querySelectorAll('input[name="bot-scopes"]:checked')).map((el) => el.value);
    if (scopes.length === 0) {
      toast('Select at least one permission scope.');
      return;
    }
    const res = await api('/api/admin/bots', {
      method: 'POST',
      body: JSON.stringify({
        name: $('bot-name-input').value,
        platform: $('bot-platform-input').value,
        rateLimitPerMin: Number($('bot-rate-input').value) || 0,
        scopes,
      }),
    });
    $('bot-name-input').value = '';
    $('new-bot-form').classList.add('hidden');
    showRevealedToken(res.bot, res.token);
    await Promise.all([loadBots(), loadStats()]);
    toast(`Created connector "${res.bot.name}"`);
  } catch (err) {
    toast(err.message);
  }
});

$('copy-new-token-btn').addEventListener('click', async () => {
  await navigator.clipboard.writeText($('new-token-value').textContent);
  toast('Token copied to clipboard');
});

$('dismiss-new-token-btn').addEventListener('click', () => {
  $('new-token-banner').classList.add('hidden');
});

// ---- Snippets ----
function selectSnippetPlatform(platform) {
  state.snippetPlatform = platform;
  document.querySelectorAll('#snippet-platform-tabs .pill').forEach((p) => {
    p.classList.toggle('active', p.dataset.platform === platform);
  });
  renderSnippets();
}

document.querySelectorAll('#snippet-platform-tabs .pill').forEach((p) => {
  p.addEventListener('click', () => selectSnippetPlatform(p.dataset.platform));
});

$('snippet-token-input').addEventListener('input', (e) => {
  state.snippetToken = e.target.value.trim();
  renderSnippets();
});

function renderSnippets() {
  const origin = state.session?.origin || window.location.origin;
  const tok = state.snippetToken || '<YOUR_BOT_OR_MCP_SECRET>';
  const p = state.snippetPlatform;
  let title = '';
  let code = '';

  if (p === 'claude') {
    title = 'Claude.ai Web / Mobile Custom Connector (19 Tools: Classroom + NotebookLM)';
    code = `1. Open Claude.ai -> Settings -> Connectors -> Add custom connector\n2. Connector URL:\n   ${origin}/mcp/${tok}\n3. Auth: None (scoped bot key embedded in path)\n\nOr via Header:\n   URL: ${origin}/mcp\n   Header: Authorization: Bearer ${tok}\n\n# Scopes supported: read_classroom, read_files, read_notebooklm, write_notebooklm`;
  } else if (p === 'chatgpt-mcp') {
    title = 'ChatGPT Developer Mode MCP Connector (OAuth 2.1 + Scope Checkboxes)';
    code = `Option A (OAuth — auto-discovers Cloudflare Worker & lets you toggle NotebookLM scopes):\n1. Server URL: ${origin}/mcp\n2. Authentication: OAuth\n3. Sign in & check the Classroom + NotebookLM scopes you want ChatGPT to use.\n\nOption B (Direct Scoped Bot Key):\n1. Server URL: ${origin}/mcp/${tok}\n2. Authentication: No Auth`;
  } else if (p === 'chatgpt-gpt') {
    title = 'ChatGPT Custom GPT Action (OpenAPI 3.1 — Classroom + NotebookLM)';
    code = `1. Create Custom GPT -> Configure -> Actions -> Import from URL:\n   ${origin}/openapi.json\n2. Authentication: API Key\n   Auth Type: Bearer\n   API Key: ${tok}`;
  } else if (p === 'openai-skills') {
    title = 'OpenAI Plugin + Skills (mcp-server/openai-plugin/.mcp.json)';
    code = `# Bundle located at mcp-server/openai-plugin/ (includes .codex-plugin/plugin.json + skills/*/SKILL.md)\nexport CLASSSYNC_BOT_KEY="${tok}"\n\n` + JSON.stringify(
      {
        mcpServers: {
          'classsync-hub': {
            type: 'http',
            url: `${origin}/mcp`,
            headers: {
              Authorization: `Bearer ${tok}`,
            },
          },
        },
      },
      null,
      2
    );
  } else if (p === 'cursor') {
    title = 'Cursor / Windsurf (.cursor/mcp.json)';
    code = JSON.stringify(
      {
        mcpServers: {
          classsync: {
            url: `${origin}/mcp`,
            headers: {
              Authorization: `Bearer ${tok}`,
            },
          },
        },
      },
      null,
      2
    );
  } else if (p === 'gemini') {
    title = 'Gemini CLI (~/.gemini/settings.json)';
    code = JSON.stringify(
      {
        mcpServers: {
          classsync: {
            httpUrl: `${origin}/mcp`,
            headers: {
              Authorization: `Bearer ${tok}`,
            },
          },
        },
      },
      null,
      2
    );
  } else {
    title = 'Claude Desktop (Local stdio — Classroom + NotebookLM)';
    code = JSON.stringify(
      {
        mcpServers: {
          classsync: {
            command: 'node',
            args: ['/absolute/path/to/mcp-server/stdio.js'],
            env: {
              GOOGLE_CLIENT_ID: 'your-client-id',
              GOOGLE_CLIENT_SECRET: 'your-client-secret',
              GOOGLE_REFRESH_TOKEN: 'your-refresh-token',
              NOTEBOOKLM_AUTH_JSON: '{"cookies":[...]}',
            },
          },
        },
      },
      null,
      2
    );
  }

  $('snippet-title').textContent = title;
  $('snippet-code').textContent = code;
}

$('copy-snippet-btn').addEventListener('click', async () => {
  await navigator.clipboard.writeText($('snippet-code').textContent);
  toast('Snippet copied');
});

// ---- Usage & Cache Stats ----
async function loadStats() {
  const qs = new URLSearchParams({
    window: state.window,
    botId: $('filter-bot').value,
    operation: $('filter-op').value,
    cacheStatus: $('filter-cache').value,
    errorsOnly: String($('filter-errors').checked),
    limit: '100',
  });
  const data = await api(`/api/admin/stats?${qs.toString()}`);
  state.stats = data;
  renderKpis(data);
  renderAnalytics(data);
  renderCachePanel(data.cache);
  renderLogs(data.events || []);
}

function renderKpis(data) {
  const s = data.summary;
  const c = data.cache;
  $('kpi-window-label').textContent = state.window;
  $('kpi-requests').textContent = s.totalRequests.toLocaleString();
  $('kpi-errors').textContent = `${s.errorCount} errors`;
  $('kpi-hit-rate').textContent = `${s.cacheHitRatePct}%`;
  $('kpi-cache-mem').textContent = `${formatBytes(c.totalBytes)} L1 cached`;
  $('kpi-latency').textContent = `${s.avgLatencyMs} ms`;
  $('kpi-p95').textContent = `P95: ${s.p95LatencyMs} ms`;
  $('kpi-tokens').textContent = s.totalEstTokens.toLocaleString();
  $('kpi-coalesced').textContent = `${c.coalesced} coalesced`;
  $('kpi-bots').textContent = `${s.activeBots}/${s.totalBots}`;
  $('kpi-lifetime').textContent = `${s.lifetimeRequests.toLocaleString()} lifetime`;
}

function renderAnalytics(data) {
  const timeline = data.timeline || [];
  const maxReq = Math.max(1, ...timeline.map((b) => b.requests));
  $('timeline-chart').innerHTML = timeline
    .map((b) => {
      const hPct = Math.max(4, Math.round((b.requests / maxReq) * 100));
      const hitPct = b.requests > 0 ? Math.round((b.cacheHits / b.requests) * 100) : 0;
      const t = new Date(b.startTs).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      return `
        <div class="timeline-bar-wrap" title="${t}: ${b.requests} reqs (${b.cacheHits} cached, ${b.errors} err)">
          <div class="timeline-bar" style="height:100%">
            <div class="timeline-bar-fill" style="height:${b.requests ? hPct : 0}%">
              <div class="timeline-bar-hit" style="height:${hitPct}%"></div>
            </div>
          </div>
        </div>`;
    })
    .join('');

  const bots = data.byBot || [];
  const maxBot = Math.max(1, ...bots.map((b) => b.requests));
  $('bot-breakdown').innerHTML = bots.length
    ? bots
        .slice(0, 5)
        .map(
          (b) => `
      <div class="bar-item">
        <div class="bar-meta">
          <span>${escapeHtml(b.botName)}</span>
          <span class="mono muted">${b.requests} req · ${b.avgLatencyMs}ms</span>
        </div>
        <div class="bar-track"><div class="bar-fill" style="width:${Math.round((b.requests / maxBot) * 100)}%"></div></div>
      </div>`
        )
        .join('')
    : '<p class="muted">No traffic recorded in this window yet.</p>';

  const ops = data.byOperation || [];
  const maxOp = Math.max(1, ...ops.map((o) => o.requests));
  $('op-breakdown').innerHTML = ops.length
    ? ops
        .slice(0, 6)
        .map(
          (o) => `
      <div class="bar-item">
        <div class="bar-meta">
          <span class="mono">${escapeHtml(o.operation)}</span>
          <span class="mono muted">${o.requests} · ${o.avgLatencyMs}ms</span>
        </div>
        <div class="bar-track"><div class="bar-fill" style="width:${Math.round((o.requests / maxOp) * 100)}%; background: var(--sky);"></div></div>
      </div>`
        )
        .join('')
    : '<p class="muted">No tool invocations yet.</p>';
}

function renderCachePanel(c) {
  const l2Text = c.l2Hits !== undefined ? ` · ${c.l2Hits} L2 KV hits` : '';
  $('cache-summary-line').textContent =
    `${c.entries} entries · ${formatBytes(c.totalBytes)} / ${formatBytes(c.maxBytes)} · ${c.hits} L1 hits${l2Text} · ${c.staleHits} stale · ${c.misses} misses · ${c.coalesced} coalesced`;
  $('cache-items-list').innerHTML = (c.items || []).length
    ? c.items
        .slice(0, 18)
        .map(
          (item) =>
            `<span class="cache-chip" title="${escapeHtml(item.state)} · ${item.hitCount} hits">${escapeHtml(item.key)} (${formatBytes(item.sizeBytes)})</span>`
        )
        .join('')
    : '<span class="muted">Cache is currently empty.</span>';
}

function cacheBadge(status) {
  if (status === 'HIT') return '<span class="badge badge-sky">HIT</span>';
  if (status === 'L2-HIT') return '<span class="badge badge-sage">L2-HIT</span>';
  if (status === 'STALE') return '<span class="badge badge-amber">STALE</span>';
  if (status === 'PARTIAL') return '<span class="badge badge-sage">PARTIAL</span>';
  if (status === 'MISS') return '<span class="badge badge-muted">MISS</span>';
  return '<span class="badge badge-muted">BYPASS</span>';
}

function renderLogs(events) {
  const tbody = $('logs-tbody');
  if (events.length === 0) {
    tbody.innerHTML = '<tr><td colspan="9" class="muted">No matching usage events recorded yet.</td></tr>';
    return;
  }

  tbody.innerHTML = events
    .map((e) => {
      const time = new Date(e.timestamp).toLocaleTimeString([], { hour12: false });
      const statusBadge =
        e.statusCode >= 400
          ? `<span class="badge badge-coral">${e.statusCode}</span>`
          : `<span class="badge badge-sage">${e.statusCode}</span>`;
      const isSelected = state.selectedLogId === e.id;
      return `
      <tr class="log-row" data-log-id="${escapeHtml(e.id)}">
        <td class="mono muted">${time}</td>
        <td><strong>${escapeHtml(e.botName)}</strong> <span class="muted" style="font-size:11px;">${escapeHtml(e.clientHint || '')}</span></td>
        <td class="mono muted">${escapeHtml(e.transport)}</td>
        <td class="mono">${escapeHtml(e.operation)}</td>
        <td class="mono muted">${escapeHtml(e.targetSummary || '-')}</td>
        <td>${cacheBadge(e.cacheStatus)}</td>
        <td class="num mono">${e.latencyMs} ms</td>
        <td class="num mono">${(e.estTokens || 0).toLocaleString()}</td>
        <td>${statusBadge}</td>
      </tr>
      ${
        isSelected
          ? `<tr class="log-detail-row"><td colspan="9" class="mono">
              Client: ${escapeHtml(e.clientHint || 'n/a')} · Bytes: ${formatBytes(e.bytesOut)} · Timestamp: ${new Date(e.timestamp).toISOString()}
              ${e.errorMessage ? ` · Error: <span class="text-coral">${escapeHtml(e.errorMessage)}</span>` : ''}
            </td></tr>`
          : ''
      }`;
    })
    .join('');

  tbody.querySelectorAll('.log-row').forEach((row) => {
    row.addEventListener('click', () => {
      const id = row.dataset.logId;
      state.selectedLogId = state.selectedLogId === id ? null : id;
      renderLogs(events);
    });
  });
}

document.querySelectorAll('#window-tabs .pill').forEach((p) => {
  p.addEventListener('click', () => {
    state.window = p.dataset.window;
    document.querySelectorAll('#window-tabs .pill').forEach((x) => x.classList.toggle('active', x === p));
    loadStats();
  });
});

['filter-bot', 'filter-op', 'filter-cache', 'filter-errors'].forEach((id) => {
  $(id).addEventListener('change', loadStats);
});

$('refresh-stats-btn').addEventListener('click', loadStats);

function stopLivePoll() {
  state.livePoll = false;
  if (state.pollTimer) {
    clearInterval(state.pollTimer);
    state.pollTimer = null;
  }
  $('live-poll-btn').textContent = 'Live 5s: Off';
  $('live-poll-btn').dataset.active = 'false';
}

$('live-poll-btn').addEventListener('click', () => {
  if (state.livePoll) {
    stopLivePoll();
  } else {
    state.livePoll = true;
    $('live-poll-btn').textContent = 'Live 5s: On';
    $('live-poll-btn').dataset.active = 'true';
    state.pollTimer = setInterval(() => {
      if (!document.hidden) loadStats().catch(() => {});
    }, 5000);
  }
});

$('clear-logs-btn').addEventListener('click', async () => {
  await api('/api/admin/logs/clear', { method: 'POST' });
  await loadStats();
  toast('Usage logs cleared');
});

async function handleWarmCache() {
  toast('Warming cache from Google Classroom...');
  try {
    const res = await api('/api/admin/cache/warm', { method: 'POST' });
    await loadStats();
    toast(`Warmed ${res.warmedCourses}/${res.totalActiveCourses} courses in ${res.durationMs} ms`);
  } catch (e) {
    toast(e.message);
  }
}

$('warm-cache-top').addEventListener('click', handleWarmCache);
$('cache-warm-btn').addEventListener('click', handleWarmCache);

$('cache-clear-btn').addEventListener('click', async () => {
  await api('/api/admin/cache', { method: 'DELETE' });
  await loadStats();
  toast('Cache flushed');
});

// ---- Classroom Snapshot ----
function showClassroomMeta(meta) {
  const bar = $('classroom-meta-bar');
  bar.textContent = `Cache: ${meta.cacheStatus} · Latency: ${meta.latencyMs} ms`;
  bar.classList.remove('hidden');
}

document.querySelectorAll('#classroom-subtabs .pill').forEach((p) => {
  p.addEventListener('click', () => {
    state.classroomView = p.dataset.view;
    document.querySelectorAll('#classroom-subtabs .pill').forEach((x) => x.classList.toggle('active', x === p));
    $('view-courses').classList.toggle('hidden', state.classroomView !== 'courses');
    $('view-todo').classList.toggle('hidden', state.classroomView !== 'todo');
    $('view-search').classList.toggle('hidden', state.classroomView !== 'search');
    if (state.classroomView === 'todo') loadTodo();
  });
});

$('classroom-refresh-btn').addEventListener('click', () => {
  if (state.classroomView === 'courses') {
    loadCourses(true);
    if (state.selectedCourseId) loadCourseDetail(state.selectedCourseId, true);
  } else if (state.classroomView === 'todo') {
    loadTodo(true);
  }
});

$('courses-filter-input').addEventListener(
  'input',
  debounce((e) => {
    state.courseSearch = e.target.value.trim().toLowerCase();
    renderCourses();
  }, 150)
);

async function loadCourses(refresh = false) {
  try {
    const res = await api(`/api/admin/classroom/courses${refresh ? '?refresh=true' : ''}`);
    state.courses = Array.isArray(res.data) ? res.data : res.data?.courses || [];
    showClassroomMeta(res.meta);
    renderCourses();
  } catch (e) {
    $('courses-list').innerHTML = `<p class="error-text">${escapeHtml(e.message)}</p>`;
  }
}

function renderCourses() {
  const semesters = ['All', ...new Set(state.courses.map((c) => c.semester).filter(Boolean))];
  $('semester-pills').innerHTML = semesters
    .map((s) => `<button class="pill ${state.selectedSemester === s ? 'active' : ''}" data-sem="${escapeHtml(s)}">${escapeHtml(s)}</button>`)
    .join('');

  $('semester-pills').querySelectorAll('.pill').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.selectedSemester = btn.dataset.sem;
      renderCourses();
    });
  });

  const filtered = state.courses.filter((c) => {
    if (state.selectedSemester !== 'All' && c.semester !== state.selectedSemester) return false;
    if (state.courseSearch) {
      return `${c.name || ''} ${c.section || ''} ${c.semester || ''}`.toLowerCase().includes(state.courseSearch);
    }
    return true;
  });

  if (filtered.length === 0) {
    $('courses-list').innerHTML = '<p class="muted">No matching courses found.</p>';
    return;
  }

  $('courses-list').innerHTML = filtered
    .map(
      (c) => `
    <button class="course-item ${state.selectedCourseId === c.id ? 'active' : ''}" data-course-id="${escapeHtml(c.id)}">
      <strong>${escapeHtml(c.name)}</strong>
      <span class="muted mono" style="font-size:11px;">${escapeHtml(c.semester)}${c.section ? ` · ${escapeHtml(c.section)}` : ''}</span>
    </button>`
    )
    .join('');

  $('courses-list').querySelectorAll('.course-item').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.selectedCourseId = btn.dataset.courseId;
      renderCourses();
      loadCourseDetail(state.selectedCourseId);
    });
  });
}

function renderMaterials(materials = []) {
  if (!materials.length) return '';
  return `<div class="row gap-xs wrap">${materials
    .map((m) =>
      m.kind === 'driveFile' && m.fileId
        ? `<span class="file-attach-group">
             <button class="file-btn" data-file-id="${escapeHtml(m.fileId)}">${escapeHtml(m.title || 'Drive File')}</button>
             <button class="send-nb-btn" data-send-file-id="${escapeHtml(m.fileId)}" data-send-file-title="${escapeHtml(m.title || 'Drive File')}" title="Send to NotebookLM">→ Notebook</button>
           </span>`
        : `<a class="file-btn" href="${escapeHtml(safeHref(m.url))}" target="_blank" rel="noreferrer">${escapeHtml(m.title || m.kind)}</a>`
    )
    .join('')}</div>`;
}

function wireFileButtons(root) {
  root.querySelectorAll('button.file-btn[data-file-id]').forEach((btn) => {
    btn.addEventListener('click', () => previewDriveFile(btn.dataset.fileId));
  });
  root.querySelectorAll('button.send-nb-btn[data-send-file-id]').forEach((btn) => {
    btn.addEventListener('click', () => openSendToNotebookModal(btn.dataset.sendFileId, btn.dataset.sendFileTitle));
  });
}

async function loadCourseDetail(courseId, refresh = false) {
  const pane = $('course-detail-pane');
  pane.innerHTML = '<p class="muted">Loading course content...</p>';
  try {
    const res = await api(`/api/admin/classroom/courses/${encodeURIComponent(courseId)}${refresh ? '?refresh=true' : ''}`);
    const d = res.data;
    showClassroomMeta(res.meta);

    pane.innerHTML = `
      <div class="stack-sm">
        <div>
          <h3 style="margin:0 0 4px;">Coursework (${d.courseWork.length})</h3>
          <div class="stack-xs">
            ${
              d.courseWork.length
                ? d.courseWork
                    .map(
                      (w) => `
              <div class="work-card">
                <div class="row between gap-xs wrap">
                  <strong>${escapeHtml(w.title)}</strong>
                  <div class="row gap-xs">
                    ${w.due ? `<span class="badge badge-muted mono">${escapeHtml(w.due)}</span>` : ''}
                    ${w.submissionState ? `<span class="badge ${w.submissionState === 'TURNED_IN' || w.submissionState === 'RETURNED' ? 'badge-sage' : 'badge-sky'}">${escapeHtml(w.submissionState)}</span>` : ''}
                    ${w.assignedGrade !== undefined ? `<span class="badge badge-sage mono">${w.assignedGrade}/${w.maxPoints || '?'}</span>` : ''}
                  </div>
                </div>
                ${w.description ? `<p class="muted" style="font-size:12px;">${escapeHtml(w.description.slice(0, 220))}</p>` : ''}
                ${renderMaterials(w.materials)}
              </div>`
                    )
                    .join('')
                : '<p class="muted">No coursework posted.</p>'
            }
          </div>
        </div>
        <div>
          <h3 style="margin:0 0 4px;">Materials (${d.courseWorkMaterials.length})</h3>
          <div class="stack-xs">
            ${
              d.courseWorkMaterials.length
                ? d.courseWorkMaterials
                    .map(
                      (m) => `
              <div class="work-card">
                <strong>${escapeHtml(m.title)}</strong>
                ${renderMaterials(m.materials)}
              </div>`
                    )
                    .join('')
                : '<p class="muted">No materials posted.</p>'
            }
          </div>
        </div>
        <div>
          <h3 style="margin:0 0 4px;">Announcements (${d.announcements.length})</h3>
          <div class="stack-xs">
            ${
              d.announcements.length
                ? d.announcements
                    .map(
                      (a) => `
              <div class="work-card">
                <p style="margin:0; font-size:13px;">${escapeHtml(a.text || '')}</p>
                ${renderMaterials(a.materials)}
              </div>`
                    )
                    .join('')
                : '<p class="muted">No announcements.</p>'
            }
          </div>
        </div>
      </div>`;
    wireFileButtons(pane);
  } catch (e) {
    pane.innerHTML = `<p class="error-text">${escapeHtml(e.message)}</p>`;
  }
}

document.querySelectorAll('#todo-status-tabs .pill').forEach((p) => {
  p.addEventListener('click', () => {
    state.todoStatus = p.dataset.status;
    document.querySelectorAll('#todo-status-tabs .pill').forEach((x) => x.classList.toggle('active', x === p));
    loadTodo();
  });
});

async function loadTodo(refresh = false) {
  const list = $('todo-list');
  list.innerHTML = '<p class="muted">Loading deadlines...</p>';
  try {
    const res = await api(`/api/admin/classroom/todo?status=${encodeURIComponent(state.todoStatus)}${refresh ? '&refresh=true' : ''}`);
    showClassroomMeta(res.meta);
    const items = res.data?.items || [];
    if (items.length === 0) {
      list.innerHTML = '<p class="muted">Nothing in this bucket.</p>';
      return;
    }
    list.innerHTML = items
      .map(
        (i) => `
      <div class="work-card">
        <div class="row between gap-xs wrap">
          <div>
            <strong>${escapeHtml(i.title)}</strong>
            <span class="muted" style="font-size:12px;"> · ${escapeHtml(i.courseName || i.courseId)}</span>
          </div>
          <div class="row gap-xs">
            ${i.due ? `<span class="badge badge-muted mono">${escapeHtml(i.due)}</span>` : ''}
            <span class="badge ${i.status === 'missing' ? 'badge-coral' : i.status === 'done' ? 'badge-sage' : 'badge-sky'}">${escapeHtml(i.status)}</span>
          </div>
        </div>
        ${renderMaterials(i.materials)}
      </div>`
      )
      .join('');
    wireFileButtons(list);
  } catch (e) {
    list.innerHTML = `<p class="error-text">${escapeHtml(e.message)}</p>`;
  }
}

$('search-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const q = $('search-query-input').value.trim();
  if (!q) return;
  const out = $('search-results');
  out.innerHTML = '<p class="muted">Searching across courses...</p>';
  try {
    const res = await api(`/api/admin/classroom/search?query=${encodeURIComponent(q)}`);
    showClassroomMeta(res.meta);
    const matches = res.data?.matches || [];
    out.innerHTML = matches.length
      ? matches
          .map(
            (m) => `
        <div class="work-card">
          <div class="row between gap-xs">
            <strong>${escapeHtml(m.title)}</strong>
            <span class="badge badge-muted">${escapeHtml(m.courseName)} · ${escapeHtml(m.kind)}</span>
          </div>
          <p class="muted" style="font-size:12px;">${escapeHtml(m.snippet)}</p>
          ${renderMaterials(m.materials)}
        </div>`
          )
          .join('')
      : '<p class="muted">No matching items found.</p>';
    wireFileButtons(out);
  } catch (err) {
    out.innerHTML = `<p class="error-text">${escapeHtml(err.message)}</p>`;
  }
});

async function previewDriveFile(fileId) {
  $('file-modal-title').textContent = 'Loading file...';
  $('file-modal-meta').textContent = fileId;
  $('file-modal-body').innerHTML = '<p class="muted">Extracting file content...</p>';
  $('file-modal').classList.remove('hidden');

  try {
    const res = await api(`/api/admin/classroom/files/${encodeURIComponent(fileId)}`);
    const f = res.data;
    $('file-modal-title').textContent = f.name || fileId;
    $('file-modal-meta').textContent = `${f.mimeType || ''} · Cache: ${res.meta.cacheStatus} · ${res.meta.latencyMs} ms`;
    if (f.kind === 'image') {
      $('file-modal-body').innerHTML = `<img src="data:${escapeHtml(f.mimeType)};base64,${f.base64}" alt="${escapeHtml(f.name)}" />`;
    } else {
      $('file-modal-body').innerHTML = `<pre>${escapeHtml(f.text || '')}</pre>`;
    }
  } catch (e) {
    $('file-modal-body').innerHTML = `<p class="error-text">${escapeHtml(e.message)}</p>`;
  }
}

$('close-file-modal').addEventListener('click', () => $('file-modal').classList.add('hidden'));
$('file-modal').addEventListener('click', (e) => {
  if (e.target === $('file-modal')) $('file-modal').classList.add('hidden');
});

// ---- Send Classroom File -> NotebookLM ----
async function openSendToNotebookModal(fileId, title) {
  if (!state.session?.notebooklm?.configured) {
    toast('Connect the NotebookLM bridge first.');
    openNlmModal();
    return;
  }
  state.pendingSendFile = { fileId, title };
  $('send-to-nb-file-label').textContent = `${title} (${fileId})`;
  const sel = $('send-to-nb-select');
  sel.innerHTML = '<option value="">Loading notebooks...</option>';
  $('send-to-nb-modal').classList.remove('hidden');
  try {
    if (!state.notebooks.length) {
      const res = await api('/api/admin/notebooklm/notebooks');
      state.notebooks = Array.isArray(res.data) ? res.data : res.data?.notebooks || [];
    }
    if (!state.notebooks.length) {
      sel.innerHTML = '<option value="">No notebooks found — create one in the Notebooks tab</option>';
      $('submit-send-to-nb').disabled = true;
      return;
    }
    sel.innerHTML = state.notebooks
      .map((nb) => `<option value="${escapeHtml(nb.id)}">${escapeHtml(nb.title || nb.id)}</option>`)
      .join('');
    $('submit-send-to-nb').disabled = false;
  } catch (err) {
    sel.innerHTML = `<option value="">Error: ${escapeHtml(err.message)}</option>`;
    $('submit-send-to-nb').disabled = true;
  }
}

function closeSendToNotebookModal() {
  $('send-to-nb-modal').classList.add('hidden');
  state.pendingSendFile = null;
}

$('close-send-to-nb').addEventListener('click', closeSendToNotebookModal);
$('cancel-send-to-nb').addEventListener('click', closeSendToNotebookModal);
$('send-to-nb-modal').addEventListener('click', (e) => {
  if (e.target === $('send-to-nb-modal')) closeSendToNotebookModal();
});

$('send-to-nb-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const notebookId = $('send-to-nb-select').value;
  if (!notebookId || !state.pendingSendFile) return;
  const btn = $('submit-send-to-nb');
  btn.disabled = true;
  btn.textContent = 'Importing...';
  try {
    const res = await api(`/api/admin/notebooklm/notebooks/${encodeURIComponent(notebookId)}/from-classroom`, {
      method: 'POST',
      body: JSON.stringify({
        fileId: state.pendingSendFile.fileId,
        title: state.pendingSendFile.title,
      }),
    });
    const mode = res.data?.transferMode === 'oauth-upload-fallback' ? ' (OAuth upload)' : ' (Direct Drive)';
    toast(`Imported "${state.pendingSendFile.title}"${mode}`);
    closeSendToNotebookModal();
    if (state.selectedNotebookId === notebookId) loadNotebookDetail(notebookId, true);
  } catch (err) {
    toast(err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Import File';
  }
});

// ---- Notebooks Tab (NotebookLM Workspace) ----
function showNlmMeta(meta) {
  const bar = $('nlm-meta-bar');
  bar.textContent = `Cache: ${meta.cacheStatus} · Latency: ${meta.latencyMs} ms`;
  bar.classList.remove('hidden');
}

$('nlm-refresh-btn').addEventListener('click', () => {
  loadNotebooks(true);
  if (state.selectedNotebookId) loadNotebookDetail(state.selectedNotebookId, true);
});

$('nlm-new-btn').addEventListener('click', () => {
  $('nlm-create-form').classList.toggle('hidden');
  $('nlm-create-title').focus();
});
$('nlm-create-cancel').addEventListener('click', () => $('nlm-create-form').classList.add('hidden'));

$('nlm-create-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const title = $('nlm-create-title').value.trim();
  if (!title) return;
  try {
    const res = await api('/api/admin/notebooklm/notebooks', {
      method: 'POST',
      body: JSON.stringify({ title }),
    });
    $('nlm-create-title').value = '';
    $('nlm-create-form').classList.add('hidden');
    toast(`Created notebook "${title}"`);
    await loadNotebooks(true);
    if (res.data?.id) {
      state.selectedNotebookId = res.data.id;
      renderNotebooksList();
      loadNotebookDetail(res.data.id, true);
    }
  } catch (err) {
    toast(err.message);
  }
});

$('nlm-filter-input').addEventListener(
  'input',
  debounce((e) => {
    state.notebookSearch = e.target.value.trim().toLowerCase();
    renderNotebooksList();
  }, 150)
);

async function loadNotebooks(refresh = false) {
  if (!state.session?.notebooklm?.configured) {
    $('nlm-unconfigured-banner').classList.remove('hidden');
    $('nlm-list').innerHTML = '<p class="muted">Configure your bridge to list notebooks.</p>';
    return;
  }
  $('nlm-list').innerHTML = '<p class="muted">Loading notebooks...</p>';
  try {
    const res = await api(`/api/admin/notebooklm/notebooks${refresh ? '?refresh=true' : ''}`);
    state.notebooks = Array.isArray(res.data) ? res.data : res.data?.notebooks || [];
    showNlmMeta(res.meta);
    renderNotebooksList();
  } catch (e) {
    $('nlm-list').innerHTML = `<p class="error-text">${escapeHtml(e.message)}</p>`;
  }
}

function renderNotebooksList() {
  const filtered = state.notebooks.filter((nb) => {
    if (!state.notebookSearch) return true;
    return `${nb.title || ''} ${nb.id || ''}`.toLowerCase().includes(state.notebookSearch);
  });
  if (filtered.length === 0) {
    $('nlm-list').innerHTML = '<p class="muted">No notebooks found.</p>';
    return;
  }
  $('nlm-list').innerHTML = filtered
    .map(
      (nb) => `
    <button class="course-item ${state.selectedNotebookId === nb.id ? 'active' : ''}" data-nb-id="${escapeHtml(nb.id)}">
      <strong>${escapeHtml(nb.title || nb.id)}</strong>
      <span class="muted mono" style="font-size:11px;">${nb.sourceCount ?? nb.source_count ?? 0} sources</span>
    </button>`
    )
    .join('');

  $('nlm-list').querySelectorAll('.course-item').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.selectedNotebookId = btn.dataset.nbId;
      state.notebookConversationId = null;
      state.notebookLastAnswer = null;
      renderNotebooksList();
      loadNotebookDetail(state.selectedNotebookId);
    });
  });
}

async function loadNotebookDetail(notebookId, refresh = false) {
  const pane = $('nlm-detail-pane');
  pane.innerHTML = '<p class="muted">Loading notebook...</p>';
  try {
    const [nbRes, artRes] = await Promise.all([
      api(`/api/admin/notebooklm/notebooks/${encodeURIComponent(notebookId)}${refresh ? '?refresh=true' : ''}`),
      api(`/api/admin/notebooklm/notebooks/${encodeURIComponent(notebookId)}/artifacts${refresh ? '?refresh=true' : ''}`).catch(() => ({ data: { artifacts: [] } })),
    ]);
    state.selectedNotebook = nbRes.data;
    state.notebookArtifacts = artRes.data?.artifacts || [];
    showNlmMeta(nbRes.meta);
    renderNotebookDetail();
    maybeStartAudioPoll();
  } catch (e) {
    pane.innerHTML = `<p class="error-text">${escapeHtml(e.message)}</p>`;
  }
}

function stopAudioPoll() {
  if (state.audioPollTimer) {
    clearInterval(state.audioPollTimer);
    state.audioPollTimer = null;
  }
}

function maybeStartAudioPoll() {
  stopAudioPoll();
  if (document.hidden || state.activeTab !== 'notebooks' || !state.selectedNotebookId) return;
  const hasPending = state.notebookArtifacts.some((a) => !/complete|ready|done|fail|error/i.test(String(a.status || '')));
  if (!hasPending) return;
  state.audioPollTimer = setInterval(async () => {
    if (document.hidden || state.activeTab !== 'notebooks' || !state.selectedNotebookId) {
      stopAudioPoll();
      return;
    }
    try {
      const res = await api(`/api/admin/notebooklm/notebooks/${encodeURIComponent(state.selectedNotebookId)}/artifacts?refresh=true`);
      state.notebookArtifacts = res.data?.artifacts || [];
      if (state.notebookSubtab === 'audio') renderNotebookDetail();
      if (!state.notebookArtifacts.some((a) => !/complete|ready|done|fail|error/i.test(String(a.status || '')))) {
        stopAudioPoll();
        toast('NotebookLM Audio Overview updated!');
      }
    } catch {
      stopAudioPoll();
    }
  }, 15_000);
}

function renderNotebookDetail() {
  const nb = state.selectedNotebook;
  const pane = $('nlm-detail-pane');
  if (!nb) {
    pane.innerHTML = '<p class="muted">Select a notebook to inspect.</p>';
    return;
  }
  const sources = Array.isArray(nb.sources) ? nb.sources : [];
  const sub = state.notebookSubtab;

  let bodyHtml = '';
  if (sub === 'sources') {
    bodyHtml = `
      <form id="nlm-add-source-form" class="work-card stack-xs">
        <strong style="font-size:12px;">Add Source (URL or Pasted Note)</strong>
        <div class="row gap-xs wrap">
          <select id="nlm-src-kind" class="select-sm">
            <option value="url">URL</option>
            <option value="text">Pasted Text</option>
          </select>
          <input id="nlm-src-title" type="text" placeholder="Optional title" style="flex:1; min-width:140px;" />
        </div>
        <input id="nlm-src-url" type="url" placeholder="https://..." />
        <textarea id="nlm-src-text" class="hidden" rows="3" placeholder="Paste lecture notes or excerpt..."></textarea>
        <div class="row justify-end">
          <button type="submit" class="btn btn-primary btn-xs">Add Source</button>
        </div>
      </form>
      <div class="stack-xs">
        ${
          sources.length
            ? sources
                .map(
                  (s) => `
          <div class="work-card">
            <div class="row between gap-xs wrap">
              <div>
                <strong>${escapeHtml(s.title || s.id)}</strong>
                <span class="badge badge-muted">${escapeHtml(s.type || 'source')}</span>
                ${s.status ? `<span class="badge badge-sky">${escapeHtml(s.status)}</span>` : ''}
              </div>
              <button class="file-btn" data-read-source-id="${escapeHtml(s.id)}">Read Fulltext</button>
            </div>
            ${s.url ? `<a class="muted mono" style="font-size:11px; word-break:break-all;" href="${escapeHtml(safeHref(s.url))}" target="_blank" rel="noreferrer">${escapeHtml(s.url)}</a>` : ''}
          </div>`
                )
                .join('')
            : '<p class="muted">No sources in this notebook yet.</p>'
        }
      </div>`;
  } else if (sub === 'ask') {
    const last = state.notebookLastAnswer;
    bodyHtml = `
      <form id="nlm-ask-form" class="work-card stack-xs">
        <label class="field">
          <span>Ask a grounded question against this notebook's sources</span>
          <textarea id="nlm-ask-input" rows="2" placeholder="e.g. Summarize the key differences between BFS and DFS mentioned in Lecture 4" required></textarea>
        </label>
        <div class="row between gap-xs">
          <span class="muted mono" style="font-size:11px;">${state.notebookConversationId ? `Thread: ${escapeHtml(state.notebookConversationId.slice(0, 12))}...` : 'New conversation'}</span>
          <button type="submit" class="btn btn-primary btn-xs">Ask Notebook</button>
        </div>
      </form>
      ${
        last
          ? `<div class="work-card stack-xs">
               <strong>Answer</strong>
               <pre style="white-space:pre-wrap; margin:0; font-family:var(--font-sans); font-size:13px; color:var(--text);">${escapeHtml(last.answer || JSON.stringify(last, null, 2))}</pre>
               ${
                 Array.isArray(last.references) && last.references.length
                   ? `<div class="stack-xs" style="margin-top:6px;">
                        <span class="muted" style="font-size:11px; text-transform:uppercase;">Citations</span>
                        ${last.references
                          .slice(0, 6)
                          .map((r) => `<div class="citation-card">${escapeHtml(r.citedText || r.text || r.title || JSON.stringify(r))}</div>`)
                          .join('')}
                      </div>`
                   : ''
               }
             </div>`
          : '<p class="muted">Ask anything to see grounded answers and citations here.</p>'
      }`;
  } else {
    bodyHtml = `
      <form id="nlm-audio-form" class="work-card stack-xs">
        <strong style="font-size:12px;">Generate Audio Overview</strong>
        <div class="row gap-xs wrap">
          <select id="nlm-audio-format" class="select-sm">
            <option value="deep_dive">Deep Dive</option>
            <option value="brief">Brief</option>
            <option value="critique">Critique</option>
            <option value="debate">Debate</option>
          </select>
          <select id="nlm-audio-length" class="select-sm">
            <option value="default">Default Length</option>
            <option value="short">Short</option>
            <option value="long">Long</option>
          </select>
          <input id="nlm-audio-lang" class="select-sm mono" value="en" style="width:68px;" placeholder="en" />
        </div>
        <textarea id="nlm-audio-instructions" rows="2" placeholder="Optional focus instructions (e.g. Focus on exam edge cases and time complexity)"></textarea>
        <div class="row justify-end">
          <button type="submit" class="btn btn-primary btn-xs">Start Audio Generation</button>
        </div>
      </form>
      <div class="stack-xs">
        ${
          state.notebookArtifacts.length
            ? state.notebookArtifacts
                .map((a) => {
                  const status = String(a.status || 'unknown');
                  const ready = /complete|ready|done/i.test(status);
                  const badgeClass = ready ? 'badge-sage' : /fail|error/i.test(status) ? 'badge-coral' : 'badge-amber';
                  const dlUrl = a.adminDownloadPath || `/api/admin/notebooklm/notebooks/${encodeURIComponent(nb.id)}/artifacts/${encodeURIComponent(a.id)}/download`;
                  return `
          <div class="work-card">
            <div class="row between gap-xs wrap">
              <div>
                <strong>${escapeHtml(a.title || a.kind || 'Audio Overview')}</strong>
                <span class="badge ${badgeClass}">${escapeHtml(status)}</span>
              </div>
              ${ready ? `<a class="btn btn-ghost btn-xs" href="${escapeHtml(dlUrl)}" download>Download .m4a</a>` : ''}
            </div>
            ${ready ? `<audio class="audio-player" controls preload="none" src="${escapeHtml(dlUrl)}"></audio>` : '<span class="muted mono" style="font-size:11px;">Polling status every 15s while visible...</span>'}
          </div>`;
                })
                .join('')
            : '<p class="muted">No Audio Overviews or artifacts yet.</p>'
        }
      </div>`;
  }

  pane.innerHTML = `
    <div class="stack-sm">
      <div class="row between gap-sm wrap">
        <div>
          <h3 style="margin:0;">${escapeHtml(nb.title || nb.id)}</h3>
          <span class="muted mono" style="font-size:11px;">ID: ${escapeHtml(nb.id)} · ${sources.length} sources</span>
        </div>
        <div class="pill-tabs" id="nlm-subtabs">
          <button class="pill ${sub === 'sources' ? 'active' : ''}" data-sub="sources">Sources (${sources.length})</button>
          <button class="pill ${sub === 'ask' ? 'active' : ''}" data-sub="ask">Ask Notebook</button>
          <button class="pill ${sub === 'audio' ? 'active' : ''}" data-sub="audio">Audio (${state.notebookArtifacts.length})</button>
        </div>
      </div>
      ${bodyHtml}
    </div>`;

  pane.querySelectorAll('#nlm-subtabs .pill').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.notebookSubtab = btn.dataset.sub;
      renderNotebookDetail();
      maybeStartAudioPoll();
    });
  });

  pane.querySelectorAll('[data-read-source-id]').forEach((btn) => {
    btn.addEventListener('click', () => previewNotebookSource(nb.id, btn.dataset.readSourceId));
  });

  const srcKindSel = $('nlm-src-kind');
  if (srcKindSel) {
    srcKindSel.addEventListener('change', () => {
      const isText = srcKindSel.value === 'text';
      $('nlm-src-url').classList.toggle('hidden', isText);
      $('nlm-src-text').classList.toggle('hidden', !isText);
    });
  }

  const addSrcForm = $('nlm-add-source-form');
  if (addSrcForm) {
    addSrcForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const kind = $('nlm-src-kind').value;
      const payload = {
        kind,
        title: $('nlm-src-title').value.trim() || undefined,
        ...(kind === 'text' ? { text: $('nlm-src-text').value } : { url: $('nlm-src-url').value.trim() }),
      };
      try {
        await api(`/api/admin/notebooklm/notebooks/${encodeURIComponent(nb.id)}/sources`, {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        toast('Source added to notebook');
        loadNotebookDetail(nb.id, true);
      } catch (err) {
        toast(err.message);
      }
    });
  }

  const askForm = $('nlm-ask-form');
  if (askForm) {
    askForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const question = $('nlm-ask-input').value.trim();
      if (!question) return;
      const submitBtn = askForm.querySelector('button[type="submit"]');
      submitBtn.disabled = true;
      submitBtn.textContent = 'Thinking...';
      try {
        const res = await api(`/api/admin/notebooklm/notebooks/${encodeURIComponent(nb.id)}/ask`, {
          method: 'POST',
          body: JSON.stringify({ question, conversationId: state.notebookConversationId }),
        });
        state.notebookLastAnswer = res.data;
        if (res.data?.conversationId) state.notebookConversationId = res.data.conversationId;
        renderNotebookDetail();
      } catch (err) {
        toast(err.message);
      } finally {
        submitBtn.disabled = false;
        submitBtn.textContent = 'Ask Notebook';
      }
    });
  }

  const audioForm = $('nlm-audio-form');
  if (audioForm) {
    audioForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await api(`/api/admin/notebooklm/notebooks/${encodeURIComponent(nb.id)}/audio`, {
          method: 'POST',
          body: JSON.stringify({
            format: $('nlm-audio-format').value,
            length: $('nlm-audio-length').value,
            language: $('nlm-audio-lang').value.trim() || 'en',
            instructions: $('nlm-audio-instructions').value.trim(),
          }),
        });
        toast('Audio Overview generation started! Polling status...');
        await loadNotebookDetail(nb.id, true);
      } catch (err) {
        toast(err.message);
      }
    });
  }
}

async function previewNotebookSource(notebookId, sourceId) {
  $('file-modal-title').textContent = 'Loading source...';
  $('file-modal-meta').textContent = sourceId;
  $('file-modal-body').innerHTML = '<p class="muted">Extracting source text from NotebookLM...</p>';
  $('file-modal').classList.remove('hidden');
  try {
    const res = await api(
      `/api/admin/notebooklm/notebooks/${encodeURIComponent(notebookId)}/sources/${encodeURIComponent(sourceId)}`
    );
    const s = res.data;
    $('file-modal-title').textContent = s.title || sourceId;
    $('file-modal-meta').textContent = `${s.mimeType || 'text/plain'} · ${s.charCount ?? 0} chars · Cache: ${res.meta.cacheStatus}`;
    $('file-modal-body').innerHTML = `<pre>${escapeHtml(s.text || '')}</pre>`;
  } catch (e) {
    $('file-modal-body').innerHTML = `<p class="error-text">${escapeHtml(e.message)}</p>`;
  }
}

boot();
