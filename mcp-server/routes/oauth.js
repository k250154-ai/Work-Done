import { createHash } from 'node:crypto';
import {
  ALL_SCOPES,
  DEFAULT_LEGACY_SCOPES,
  applyCors,
  createAdminCookieHeader,
  inferOrigin,
  isAdminAuthorized,
  normalizeScopes,
  sealOAuthData,
  sendJson,
  signOAuthToken,
  unsealOAuthData,
  verifyAdminCredentials,
  verifyOAuthToken,
} from '../lib/http.js';

const ACCESS_TTL_SEC = 7 * 24 * 60 * 60;
const REFRESH_TTL_SEC = 90 * 24 * 60 * 60;

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function isAllowedRedirectUri(uri) {
  try {
    const u = new URL(uri);
    if (u.protocol === 'https:') return true;
    if (u.protocol === 'http:' && (u.hostname === 'localhost' || u.hostname === '127.0.0.1')) return true;
    return false;
  } catch {
    return false;
  }
}

async function readFlexibleBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  const ct = String(req.headers['content-type'] || '').toLowerCase();
  if (ct.includes('application/x-www-form-urlencoded') || (!raw.startsWith('{') && raw.includes('='))) {
    const sp = new URLSearchParams(raw);
    const obj = Object.fromEntries(sp.entries());
    const multiScopes = sp.getAll('scopes');
    if (multiScopes.length > 0) obj.scopes = multiScopes;
    return obj;
  }
  try {
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

function renderAuthorizeHtml({ queryParams, alreadySignedIn, errorMessage = '' }) {
  const clientLabel = queryParams.client_id || 'AI Assistant (MCP)';
  const requested = queryParams.scope
    ? normalizeScopes(queryParams.scope, DEFAULT_LEGACY_SCOPES)
    : ['read_classroom', 'read_files', 'read_notebooklm'];
  const scopeMeta = [
    { key: 'read_classroom', label: 'Read Classroom courses, deadlines & grades' },
    { key: 'read_files', label: 'Extract Google Drive attachments' },
    { key: 'read_notebooklm', label: 'Read & ask NotebookLM notebooks' },
    { key: 'write_notebooklm', label: 'Create notebooks, import files & Audio Overviews' },
  ];
  const hiddenInputs = ['client_id', 'redirect_uri', 'response_type', 'state', 'code_challenge', 'code_challenge_method']
    .map((k) => `<input type="hidden" name="${k}" value="${escapeHtml(queryParams[k] || '')}" />`)
    .join('\n');
  const scopeCheckboxes = scopeMeta
    .map((s) => {
      const checked = requested.includes(s.key) ? 'checked' : '';
      return `<label class="scope-row"><input type="checkbox" name="scopes" value="${s.key}" ${checked} /><span><strong>${escapeHtml(s.key)}</strong><small>${escapeHtml(s.label)}</small></span></label>`;
    })
    .join('\n');

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Authorize ClassSync Hub</title>
  <style>
    :root { color-scheme: dark; }
    * { box-sizing: border-box; }
    body {
      margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 20px;
      background: #0B0F0C; color: #EFF5F0;
      font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    }
    .card {
      width: 100%; max-width: 440px; background: #131915; border: 1px solid #263129;
      border-radius: 16px; padding: 24px; display: flex; flex-direction: column; gap: 14px;
    }
    .brand { display: flex; align-items: center; gap: 10px; }
    .dot { width: 12px; height: 12px; border-radius: 4px; background: #99D98C; box-shadow: 0 0 12px rgba(153,217,140,.45); }
    h1 { margin: 0; font-size: 18px; }
    p { margin: 0; color: #9BB0A1; font-size: 13px; line-height: 1.45; }
    .meta {
      background: #0F1411; border: 1px solid #263129; border-radius: 10px; padding: 12px;
      font-size: 12px; color: #9BB0A1; display: flex; flex-direction: column; gap: 8px;
    }
    .scope-row {
      display: flex; flex-direction: row; align-items: flex-start; gap: 9px;
      cursor: pointer; color: #EFF5F0; font-size: 12px;
    }
    .scope-row input { margin-top: 2px; accent-color: #99D98C; }
    .scope-row span { display: flex; flex-direction: column; gap: 1px; }
    .scope-row small { color: #9BB0A1; font-size: 11px; }
    code { color: #99D98C; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
    label.field { display: flex; flex-direction: column; gap: 6px; font-size: 12px; color: #9BB0A1; }
    input[type="text"], input[type="password"] {
      width: 100%; padding: 10px 12px; border-radius: 10px; border: 1px solid #263129;
      background: #0B0F0C; color: #EFF5F0; font-size: 14px; outline: none;
    }
    input:focus { border-color: #99D98C; }
    .btn {
      width: 100%; padding: 11px 16px; border-radius: 10px; border: 0; cursor: pointer;
      background: #99D98C; color: #09140B; font-weight: 600; font-size: 14px;
    }
    .btn:hover { filter: brightness(1.06); }
    .err { color: #F28482; font-size: 13px; background: rgba(242,132,130,.1); border: 1px solid rgba(242,132,130,.3); padding: 8px 10px; border-radius: 8px; }
  </style>
</head>
<body>
  <form class="card" method="POST" action="/oauth/authorize">
    <div class="brand">
      <span class="dot"></span>
      <div>
        <h1>Authorize ClassSync</h1>
        <p>Connect Google Classroom &amp; NotebookLM MCP tools</p>
      </div>
    </div>
    <div class="meta">
      <div>Client: <code>${escapeHtml(clientLabel)}</code></div>
      <div style="margin-top:2px;font-weight:600;color:#EFF5F0;">Select permissions to grant:</div>
      ${scopeCheckboxes}
    </div>
    ${errorMessage ? `<div class="err">${escapeHtml(errorMessage)}</div>` : ''}
    ${hiddenInputs}
    ${
      alreadySignedIn
        ? `<p>Signed in to ClassSync Console. Click below to approve the selected scopes.</p>
           <button class="btn" type="submit">Approve &amp; Connect</button>`
        : `<label class="field">Username <input type="text" name="username" autocomplete="username" placeholder="aliabbas" required /></label>
           <label class="field">Password <input type="password" name="password" autocomplete="current-password" placeholder="Password" required /></label>
           <button class="btn" type="submit">Sign In &amp; Authorize</button>`
    }
  </form>
</body>
</html>`;
}

export default async function handler(req, res) {
  if (applyCors(req, res)) return;

  const url = new URL(req.url, 'http://localhost');
  const pathname = url.pathname;
  const origin = inferOrigin(req);

  // 1. RFC 9728 Protected Resource Metadata
  if (
    pathname === '/.well-known/oauth-protected-resource' ||
    pathname.startsWith('/.well-known/oauth-protected-resource/')
  ) {
    return sendJson(res, 200, {
      resource: `${origin}/mcp`,
      authorization_servers: [origin],
      scopes_supported: ALL_SCOPES,
      bearer_methods_supported: ['header'],
    });
  }

  // 2. RFC 8414 Authorization Server Metadata (and OpenID Discovery alias)
  if (
    pathname === '/.well-known/oauth-authorization-server' ||
    pathname.startsWith('/.well-known/oauth-authorization-server/') ||
    pathname === '/.well-known/openid-configuration' ||
    pathname.startsWith('/.well-known/openid-configuration/')
  ) {
    return sendJson(res, 200, {
      issuer: origin,
      authorization_endpoint: `${origin}/oauth/authorize`,
      token_endpoint: `${origin}/oauth/token`,
      registration_endpoint: `${origin}/oauth/register`,
      scopes_supported: ALL_SCOPES,
      response_types_supported: ['code'],
      response_modes_supported: ['query'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'],
    });
  }

  // 3. RFC 7591 Dynamic Client Registration
  if (pathname === '/oauth/register' && req.method === 'POST') {
    const body = await readFlexibleBody(req);
    const redirectUris = Array.isArray(body.redirect_uris) ? body.redirect_uris.filter(isAllowedRedirectUri) : [];
    const clientName = String(body.client_name || 'MCP Client').slice(0, 64);
    const clientId = `mcp_${createHash('sha256').update(`${clientName}:${redirectUris.join(',')}`).digest('hex').slice(0, 16)}`;
    return sendJson(res, 201, {
      client_id: clientId,
      client_id_issued_at: Math.floor(Date.now() / 1000),
      client_name: clientName,
      redirect_uris: redirectUris,
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: body.token_endpoint_auth_method || 'none',
    });
  }

  // 4. OAuth Authorization Endpoint (GET form + POST approve)
  if (pathname === '/oauth/authorize') {
    if (req.method === 'GET') {
      const q = Object.fromEntries(url.searchParams.entries());
      if (!q.redirect_uri || !isAllowedRedirectUri(q.redirect_uri)) {
        return sendJson(res, 400, { error: 'invalid_request', error_description: 'Valid HTTPS or localhost redirect_uri is required.' });
      }
      res.statusCode = 200;
      res.setHeader('content-type', 'text/html; charset=utf-8');
      res.end(
        renderAuthorizeHtml({
          queryParams: q,
          alreadySignedIn: isAdminAuthorized(req),
        })
      );
      return;
    }

    if (req.method === 'POST') {
      const body = await readFlexibleBody(req);
      const requestedScopes = body.scopes !== undefined
        ? normalizeScopes(body.scopes, DEFAULT_LEGACY_SCOPES)
        : normalizeScopes(body.scope || url.searchParams.get('scope') || 'read_classroom read_files', DEFAULT_LEGACY_SCOPES);
      const q = {
        client_id: body.client_id || url.searchParams.get('client_id') || 'MCP Client',
        redirect_uri: body.redirect_uri || url.searchParams.get('redirect_uri') || '',
        response_type: body.response_type || url.searchParams.get('response_type') || 'code',
        scope: requestedScopes.join(' '),
        state: body.state || url.searchParams.get('state') || '',
        code_challenge: body.code_challenge || url.searchParams.get('code_challenge') || '',
        code_challenge_method: body.code_challenge_method || url.searchParams.get('code_challenge_method') || 'S256',
      };

      if (!q.redirect_uri || !isAllowedRedirectUri(q.redirect_uri)) {
        return sendJson(res, 400, { error: 'invalid_request', error_description: 'Invalid redirect_uri.' });
      }

      const authed = isAdminAuthorized(req) || verifyAdminCredentials(body.username, body.password);
      if (!authed) {
        res.statusCode = 401;
        res.setHeader('content-type', 'text/html; charset=utf-8');
        res.end(
          renderAuthorizeHtml({
            queryParams: q,
            alreadySignedIn: false,
            errorMessage: 'Invalid username or password.',
          })
        );
        return;
      }

      const code = sealOAuthData({
        clientId: q.client_id,
        redirectUri: q.redirect_uri,
        scope: q.scope,
        codeChallenge: q.code_challenge,
        codeChallengeMethod: q.code_challenge_method,
        exp: Date.now() + 5 * 60_000,
      });

      const target = new URL(q.redirect_uri);
      target.searchParams.set('code', code);
      if (q.state) target.searchParams.set('state', q.state);

      res.statusCode = 302;
      res.setHeader('Set-Cookie', createAdminCookieHeader(req));
      res.setHeader('Location', target.toString());
      res.end();
      return;
    }
  }

  // 5. OAuth Token Exchange Endpoint
  if (pathname === '/oauth/token' && req.method === 'POST') {
    const body = await readFlexibleBody(req);
    const grantType = String(body.grant_type || '');

    if (grantType === 'authorization_code') {
      const data = unsealOAuthData(String(body.code || ''));
      if (!data || !data.exp || Date.now() > data.exp) {
        return sendJson(res, 400, { error: 'invalid_grant', error_description: 'Authorization code is invalid or expired.' });
      }
      if (body.redirect_uri && data.redirectUri && body.redirect_uri !== data.redirectUri) {
        return sendJson(res, 400, { error: 'invalid_grant', error_description: 'redirect_uri mismatch.' });
      }
      if (data.codeChallenge) {
        const verifier = String(body.code_verifier || '');
        if (!verifier) {
          return sendJson(res, 400, { error: 'invalid_grant', error_description: 'Missing PKCE code_verifier.' });
        }
        const computed =
          data.codeChallengeMethod === 'plain'
            ? verifier
            : createHash('sha256').update(verifier).digest('base64url');
        if (computed !== data.codeChallenge) {
          return sendJson(res, 400, { error: 'invalid_grant', error_description: 'PKCE verification failed.' });
        }
      }

      const clientName = String(data.clientId || 'ChatGPT OAuth').slice(0, 48);
      const accessToken = signOAuthToken('cs_oat', {
        clientName,
        scope: data.scope || 'read_classroom read_files',
        exp: Date.now() + ACCESS_TTL_SEC * 1000,
      });
      const refreshToken = signOAuthToken('cs_ort', {
        clientName,
        scope: data.scope || 'read_classroom read_files',
        exp: Date.now() + REFRESH_TTL_SEC * 1000,
      });

      return sendJson(res, 200, {
        access_token: accessToken,
        refresh_token: refreshToken,
        token_type: 'Bearer',
        expires_in: ACCESS_TTL_SEC,
        scope: data.scope || 'read_classroom read_files',
      });
    }

    if (grantType === 'refresh_token') {
      const prev = verifyOAuthToken(String(body.refresh_token || ''), 'cs_ort');
      if (!prev) {
        return sendJson(res, 400, { error: 'invalid_grant', error_description: 'Invalid or expired refresh token.' });
      }
      const accessToken = signOAuthToken('cs_oat', {
        clientName: prev.clientName || 'ChatGPT OAuth',
        scope: prev.scope || 'read_classroom read_files',
        exp: Date.now() + ACCESS_TTL_SEC * 1000,
      });
      const refreshToken = signOAuthToken('cs_ort', {
        clientName: prev.clientName || 'ChatGPT OAuth',
        scope: prev.scope || 'read_classroom read_files',
        exp: Date.now() + REFRESH_TTL_SEC * 1000,
      });
      return sendJson(res, 200, {
        access_token: accessToken,
        refresh_token: refreshToken,
        token_type: 'Bearer',
        expires_in: ACCESS_TTL_SEC,
        scope: prev.scope || 'read_classroom read_files',
      });
    }

    return sendJson(res, 400, { error: 'unsupported_grant_type' });
  }

  return sendJson(res, 404, { error: 'not_found', path: pathname });
}
