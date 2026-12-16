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
  selectedSemester: 'All',
  selectedCourseId: null,
  classroomView: 'courses',
  todoStatus: 'pending',
};

const $ = (id) => document.getElementById(id);

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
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

function toast(message) {
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = message;
  $('toast-root').appendChild(el);
  setTimeout(() => el.remove(), 2600);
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
  const { origin, oauth, authRequired } = state.session;
  $('origin-label').textContent = origin;
  $('ep-mcp').textContent = `${origin}/mcp`;
  $('ep-openapi').textContent = `${origin}/openapi.json`;
  $('ep-health').textContent = `${origin}/api/health`;

  $('logout-btn').classList.toggle('hidden', !authRequired);

  const pill = $('oauth-pill');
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
      : `Google Connected (${oauth.mode === 'env' ? 'Env Token' : 'Web OAuth'})`;
    $('oauth-env-box')?.classList.toggle('hidden', Boolean(oauth.envSynced));
    if (oauth.mode === 'web-oauth') {
      actionBtn.textContent = oauth.envSynced ? 'Disconnect Google' : 'Google / Sync Env';
      actionBtn.classList.remove('hidden');
      actionBtn.onclick = oauth.envSynced ? disconnectGoogle : openOAuthModal;
    } else {
      actionBtn.textContent = 'Google Settings';
      actionBtn.classList.remove('hidden');
      actionBtn.onclick = openOAuthModal;
    }
    banner.classList.add('hidden');
  } else {
    pill.classList.add('disconnected');
    pillText.textContent = 'Google Not Connected';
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
}

function openOAuthModal() {
  const oauth = state.session?.oauth || {};
  $('oauth-modal-sub').textContent = oauth.hasClientCredentials
    ? `Client ready (${oauth.clientIdPreview || 'env'})`
    : 'Client secret needed before Google sign-in';
  $('oauth-start-btn').disabled = !oauth.hasClientCredentials;
  $('oauth-modal').classList.remove('hidden');
}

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

$('copy-vercel-env-btn')?.addEventListener('click', async () => {
  try {
    const res = await api('/api/admin/oauth/env-export');
    await navigator.clipboard.writeText(res.envText);
    toast('Copied 4 Vercel Env Vars (.env format)');
  } catch (err) {
    toast(err.message);
  }
});

$('oauth-disconnect-modal-btn')?.addEventListener('click', async () => {
  await disconnectGoogle();
  $('oauth-modal').classList.add('hidden');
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
  opts.push('<option value="web-console">Web Preview</option>');
  sel.innerHTML = opts.join('');
  sel.value = current;
}

function renderBots() {
  const container = $('bots-list');
  if (state.bots.length === 0) {
    container.innerHTML = `
      <div class="card" style="grid-column: 1 / -1;">
        <p class="muted">No dedicated bot connectors yet. Click <strong>+ Add Bot Connector</strong> to create separate API keys for ChatGPT, Claude, Cursor, or Gemini CLI.</p>
      </div>`;
    return;
  }

  container.innerHTML = state.bots
    .map(
      (b) => `
    <article class="bot-card ${b.enabled ? '' : 'paused'}" data-bot-id="${escapeHtml(b.id)}">
      <div class="row between gap-sm">
        <div>
          <div class="row gap-xs">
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
      <div class="bot-stats-row mono">
        <div><span class="bot-stat-label">Requests</span><span class="bot-stat-val">${b.requestCount}</span></div>
        <div><span class="bot-stat-label">Avg Latency</span><span class="bot-stat-val text-sage">${b.avgLatencyMs} ms</span></div>
        <div><span class="bot-stat-label">Tokens Est</span><span class="bot-stat-val">${b.totalEstTokens.toLocaleString()}</span></div>
        <div><span class="bot-stat-label">Last Seen</span><span class="bot-stat-val">${formatRelTime(b.lastUsedAt)}</span></div>
      </div>
    </article>`
    )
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
    const scopes = $('bot-scope-input').value.split(',');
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
    title = 'Claude.ai Web / Mobile Custom Connector';
    code = `1. Open Claude.ai -> Settings -> Connectors -> Add custom connector\n2. Connector URL:\n   ${origin}/mcp/${tok}\n3. Auth: None (secret is embedded in the path)\n\nOr via Header:\n   URL: ${origin}/mcp\n   Header: Authorization: Bearer ${tok}`;
  } else if (p === 'chatgpt-mcp') {
    title = 'ChatGPT Developer Mode MCP Connector';
    code = `Option A (OAuth — auto-discovers automatically):\n1. Server URL: ${origin}/mcp\n2. Authentication: OAuth\n3. Sign in with your ClassSync username & password when prompted.\n\nOption B (Direct Token / No Auth):\n1. Server URL: ${origin}/mcp/${tok}\n2. Authentication: No Auth`;
  } else if (p === 'chatgpt-gpt') {
    title = 'ChatGPT Custom GPT Action (OpenAPI 3.1)';
    code = `1. Create Custom GPT -> Configure -> Actions -> Import from URL:\n   ${origin}/openapi.json\n2. Authentication: API Key\n   Auth Type: Bearer\n   API Key: ${tok}`;
  } else if (p === 'openai-skills') {
    title = 'OpenAI Plugin + Skills (mcp-server/openai-plugin/.mcp.json)';
    code = `# Bundle located at mcp-server/openai-plugin/ (includes .codex-plugin/plugin.json + skills/*/SKILL.md)\nexport CLASSSYNC_BOT_KEY="${tok}"\n\n` + JSON.stringify(
      {
        mcpServers: {
          'classsync-classroom': {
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
    title = 'Claude Desktop (Local stdio)';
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
  $('kpi-cache-mem').textContent = `${formatBytes(c.totalBytes)} cached`;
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
        .slice(0, 5)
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
  $('cache-summary-line').textContent =
    `${c.entries} entries · ${formatBytes(c.totalBytes)} / ${formatBytes(c.maxBytes)} · ${c.hits} hits · ${c.staleHits} stale · ${c.misses} misses · ${c.coalesced} coalesced`;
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
      loadStats().catch(() => {});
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
  toast('Memory cache flushed');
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

  const filtered = state.selectedSemester === 'All'
    ? state.courses
    : state.courses.filter((c) => c.semester === state.selectedSemester);

  if (filtered.length === 0) {
    $('courses-list').innerHTML = '<p class="muted">No active courses found.</p>';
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
        ? `<button class="file-btn" data-file-id="${escapeHtml(m.fileId)}">${escapeHtml(m.title || 'Drive File')}</button>`
        : `<a class="file-btn" href="${escapeHtml(m.url)}" target="_blank" rel="noreferrer">${escapeHtml(m.title || m.kind)}</a>`
    )
    .join('')}</div>`;
}

function wireFileButtons(root) {
  root.querySelectorAll('button.file-btn[data-file-id]').forEach((btn) => {
    btn.addEventListener('click', () => previewDriveFile(btn.dataset.fileId));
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

boot();
