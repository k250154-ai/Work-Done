import { randomBytes, timingSafeEqual } from 'node:crypto';
import { classroomCache } from '../lib/cache.js';
import { resetTokenCache } from '../lib/classroom.js';
import {
  applyCors,
  createOAuthCookieHeader,
  inferOrigin,
  isAdminAuthorized,
  readOAuthCookie,
  sendJson,
} from '../lib/http.js';
import { store } from '../lib/store.js';

const OAUTH_SCOPES = [
  'https://www.googleapis.com/auth/classroom.courses.readonly',
  'https://www.googleapis.com/auth/classroom.coursework.me.readonly',
  'https://www.googleapis.com/auth/classroom.courseworkmaterials.readonly',
  'https://www.googleapis.com/auth/classroom.announcements.readonly',
  'https://www.googleapis.com/auth/classroom.topics.readonly',
  'https://www.googleapis.com/auth/drive.readonly',
  'https://www.googleapis.com/auth/userinfo.email',
];

const STATE_COOKIE = 'cs_oauth_state';

function parseStateCookie(req) {
  const raw = String(req.headers?.cookie || '');
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k === STATE_COOKIE) return decodeURIComponent(v);
  }
  return '';
}

function redirect(res, location, cookieHeaders = null) {
  res.statusCode = 302;
  if (cookieHeaders) res.setHeader('Set-Cookie', cookieHeaders);
  res.setHeader('Location', location);
  res.end();
}

export default async function handler(req, res) {
  if (applyCors(req, res)) return;

  await store.hydrateOAuthFromCookie(readOAuthCookie(req));

  const url = new URL(req.url, 'http://localhost');
  const origin = inferOrigin(req);
  const { clientId, clientSecret } = await store.getEffectiveGoogleConfig();
  const redirectUri = `${origin}/auth/google/callback`;

  if (url.pathname === '/auth/google') {
    if (!isAdminAuthorized(req)) {
      return sendJson(res, 401, { error: 'admin_unauthorized', message: 'Unlock console before connecting Google.' });
    }
    if (!clientId || !clientSecret) {
      return redirect(res, '/?oauth=error&reason=missing_client_credentials');
    }
    const state = randomBytes(18).toString('base64url');
    const isHttps = origin.startsWith('https://');
    const cookie = `${STATE_COOKIE}=${state}; Path=/auth/google; HttpOnly; SameSite=Lax; Max-Age=600${isHttps ? '; Secure' : ''}`;
    const loginHint = url.searchParams.get('email') || '';
    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      access_type: 'offline',
      prompt: 'consent',
      scope: OAUTH_SCOPES.join(' '),
      state,
      ...(loginHint ? { login_hint: loginHint } : {}),
    });
    const authUrl = `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
    return redirect(res, authUrl, cookie);
  }

  if (url.pathname === '/auth/google/callback') {
    const err = url.searchParams.get('error');
    if (err) {
      return redirect(res, `/?oauth=error&reason=${encodeURIComponent(err)}`);
    }
    const code = url.searchParams.get('code') || '';
    const state = url.searchParams.get('state') || '';
    const expectedState = parseStateCookie(req);

    const a = Buffer.from(state);
    const b = Buffer.from(expectedState);
    if (!expectedState || a.length !== b.length || !timingSafeEqual(a, b)) {
      return redirect(res, '/?oauth=error&reason=invalid_state');
    }
    if (!code || !clientId || !clientSecret) {
      return redirect(res, '/?oauth=error&reason=missing_code_or_client');
    }

    try {
      const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          code,
          client_id: clientId,
          client_secret: clientSecret,
          redirect_uri: redirectUri,
          grant_type: 'authorization_code',
        }),
      });
      const tokenJson = await tokenRes.json().catch(() => ({}));
      if (!tokenRes.ok || !tokenJson.refresh_token) {
        const reason = tokenJson.error_description || tokenJson.error || 'no_refresh_token_returned';
        return redirect(res, `/?oauth=error&reason=${encodeURIComponent(reason)}`);
      }

      let email = '';
      if (tokenJson.access_token) {
        try {
          const infoRes = await fetch('https://www.googleapis.com/oauth2/v2/userinfo', {
            headers: { authorization: `Bearer ${tokenJson.access_token}` },
          });
          if (infoRes.ok) {
            const info = await infoRes.json();
            email = info.email || '';
          }
        } catch {
          // email lookup is optional
        }
      }

      await store.saveOAuthToken({
        refreshToken: tokenJson.refresh_token,
        email,
        scopes: OAUTH_SCOPES,
      });
      resetTokenCache();
      classroomCache.clear();

      const clearState = `${STATE_COOKIE}=; Path=/auth/google; HttpOnly; SameSite=Lax; Max-Age=0`;
      const oauthCookie = createOAuthCookieHeader(req, await store.getOAuthCookiePayload());
      return redirect(res, '/?oauth=connected', [clearState, oauthCookie]);
    } catch (e) {
      return redirect(res, `/?oauth=error&reason=${encodeURIComponent(String(e?.message || e))}`);
    }
  }

  return sendJson(res, 404, { error: 'not_found' });
}
