import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { getEnv, isCloudflareRuntime } from './runtime.js';
import { detectClientHint, store } from './store.js';

export const ALL_SCOPES = ['read_classroom', 'read_files', 'read_notebooklm', 'write_notebooklm'];
export const DEFAULT_LEGACY_SCOPES = ['read_classroom', 'read_files'];

export function normalizeScopes(input, fallback = DEFAULT_LEGACY_SCOPES) {
  let list = [];
  if (Array.isArray(input)) {
    list = input;
  } else if (typeof input === 'string') {
    list = input.split(/[\s,]+/);
  }
  const clean = [...new Set(list.map((s) => String(s || '').trim()).filter((s) => ALL_SCOPES.includes(s)))];
  return clean.length > 0 ? clean : [...fallback];
}

export function hasScope(bot, scope) {
  if (!bot || !Array.isArray(bot.scopes)) return false;
  return bot.scopes.includes(scope);
}

const ADMIN_COOKIE_NAME = 'cs_admin_session';
const OAUTH_COOKIE_NAME = 'cs_oauth_session';
const SESSION_TTL_MS = 30 * 24 * 60 * 60_000;
const DEFAULT_ADMIN_PASSWORD_HASH = '8d1e44de786f49136c054edadd842ae82033aeb5df0139d6969e1d94d97a2651';

export function applyCors(req, res) {
  res.setHeader('access-control-allow-origin', '*');
  res.setHeader('access-control-allow-methods', 'GET, POST, PATCH, DELETE, OPTIONS');
  res.setHeader(
    'access-control-allow-headers',
    'Content-Type, Authorization, X-API-Key, X-Admin-Key, X-Sync-Token, X-Client-Name, Mcp-Session-Id, Mcp-Protocol-Version'
  );
  res.setHeader('access-control-expose-headers', 'Mcp-Session-Id, X-Cache, X-Latency-Ms');
  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    res.end();
    return true;
  }
  return false;
}

export function extractSecret(req) {
  const auth = req.headers?.authorization || req.headers?.Authorization;
  if (typeof auth === 'string' && /^bearer\s+/i.test(auth)) {
    return auth.replace(/^bearer\s+/i, '').trim();
  }
  const apiKey = req.headers?.['x-api-key'];
  if (typeof apiKey === 'string' && apiKey.trim()) {
    return apiKey.trim();
  }
  if (req.query?.key) return String(req.query.key);
  try {
    return new URL(req.url, 'http://localhost').searchParams.get('key') || '';
  } catch {
    return '';
  }
}

export async function authenticateBot(req) {
  const secret = extractSecret(req);
  const clientHint = detectClientHint(req.headers || {});
  const oauthPayload = verifyOAuthToken(secret, 'cs_oat');
  if (oauthPayload) {
    return {
      authorized: true,
      isMaster: false,
      clientHint,
      bot: {
        id: 'oauth-mcp',
        name: oauthPayload.clientName || 'ChatGPT OAuth',
        platform: 'chatgpt',
        enabled: true,
        rateLimitPerMin: 0,
        scopes: normalizeScopes(oauthPayload.scope, DEFAULT_LEGACY_SCOPES),
      },
    };
  }
  const res = await store.verifyToken(secret);
  return { ...res, clientHint };
}

export async function isAuthorized(req) {
  const auth = await authenticateBot(req);
  return auth.authorized;
}

export function sendJson(res, status, data, extraHeaders = {}) {
  res.statusCode = status;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  for (const [k, v] of Object.entries(extraHeaders)) {
    if (v !== undefined && v !== null) res.setHeader(k, String(v));
  }
  res.end(JSON.stringify(data));
}

export function sendJsonCompressed(req, res, status, data, extraHeaders = {}) {
  const jsonText = JSON.stringify(data);
  const accept = String(req.headers?.['accept-encoding'] || '');
  res.statusCode = status;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('vary', 'Accept-Encoding');
  for (const [k, v] of Object.entries(extraHeaders)) {
    if (v !== undefined && v !== null) res.setHeader(k, String(v));
  }
  // Cloudflare edge automatically applies Brotli/Gzip to Worker responses
  if (!isCloudflareRuntime() && accept.includes('gzip') && jsonText.length > 1024) {
    const gz = gzipSync(jsonText);
    res.setHeader('content-encoding', 'gzip');
    res.end(gz);
    return Buffer.byteLength(jsonText, 'utf8');
  }
  res.end(jsonText);
  return Buffer.byteLength(jsonText, 'utf8');
}

export function inferOrigin(req) {
  const proto = req.headers?.['x-forwarded-proto'] || 'https';
  const host = req.headers?.['x-forwarded-host'] || req.headers?.host || 'localhost:3000';
  const cleanProto = String(proto).split(',')[0].trim();
  const cleanHost = String(host).split(',')[0].trim();
  const scheme =
    /^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(cleanHost) && !req.headers?.['x-forwarded-proto']
      ? 'http'
      : cleanProto;
  return `${scheme}://${cleanHost}`;
}

export async function readJsonBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    throw new Error('Invalid JSON request body');
  }
}

// ---- Admin Console Session & Encrypted OAuth Cookie Helpers ----
export function safeEqualString(a, b) {
  const bufA = Buffer.from(String(a || ''), 'utf8');
  const bufB = Buffer.from(String(b || ''), 'utf8');
  return bufA.length > 0 && bufA.length === bufB.length && timingSafeEqual(bufA, bufB);
}

export function getAdminUsername() {
  return getEnv('ADMIN_USERNAME', 'aliabbas').trim().toLowerCase();
}

export function getAdminSecret() {
  return getEnv('ADMIN_PASSWORD') || getEnv('MCP_SECRET') || DEFAULT_ADMIN_PASSWORD_HASH;
}

function getEncryptionKey() {
  return createHash('sha256').update(getAdminSecret()).digest();
}

function signAdminPayload(exp) {
  const msg = String(exp);
  const sig = createHmac('sha256', getAdminSecret()).update(msg).digest('base64url');
  return `${msg}.${sig}`;
}

function parseCookies(req) {
  const raw = String(req.headers?.cookie || '');
  const out = {};
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) {
      try {
        out[k] = decodeURIComponent(v);
      } catch {
        out[k] = v;
      }
    }
  }
  return out;
}

export function verifyAdminCredentials(username, password) {
  const expectedUser = getAdminUsername();
  const cleanUser = String(username || '').trim().toLowerCase();
  const rawPass = String(password || '');
  if (!rawPass) return false;

  const envAdminPass = getEnv('ADMIN_PASSWORD');
  const envMcpSecret = getEnv('MCP_SECRET');

  if (cleanUser && cleanUser !== expectedUser) return false;

  if (!envAdminPass) {
    const digest = createHash('sha256').update(rawPass).digest('hex');
    if (
      (!cleanUser || cleanUser === expectedUser) &&
      safeEqualString(digest, DEFAULT_ADMIN_PASSWORD_HASH)
    ) {
      return true;
    }
  }

  if (envAdminPass && safeEqualString(rawPass, envAdminPass)) return true;
  if (envMcpSecret && safeEqualString(rawPass, envMcpSecret)) return true;

  return false;
}

export function isSameOriginMutationAllowed(req) {
  const method = String(req.method || 'GET').toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return true;
  // Scripted header-authenticated requests aren't vulnerable to browser CSRF
  if (req.headers?.['x-admin-key'] || req.headers?.['x-sync-token'] || req.headers?.authorization || req.headers?.['x-requested-with']) {
    return true;
  }
  const reqOrigin = req.headers?.origin;
  if (!reqOrigin) return true;
  try {
    const parsedOrigin = new URL(reqOrigin);
    const expectedHost = String(req.headers?.['x-forwarded-host'] || req.headers?.host || '').split(',')[0].trim();
    if (!expectedHost) return true;
    return parsedOrigin.host === expectedHost;
  } catch {
    return false;
  }
}

export function isAdminAuthorized(req) {
  const headerKey =
    req.headers?.['x-admin-key'] ||
    (typeof req.headers?.authorization === 'string' && /^bearer\s+/i.test(req.headers.authorization)
      ? req.headers.authorization.replace(/^bearer\s+/i, '').trim()
      : '');
  if (headerKey && verifyAdminCredentials('', headerKey)) return true;

  const cookies = parseCookies(req);
  const token = cookies[ADMIN_COOKIE_NAME];
  if (!token || !token.includes('.')) return false;
  const [expStr, sig] = token.split('.');
  const exp = Number.parseInt(expStr, 10);
  if (!Number.isFinite(exp) || Date.now() > exp) return false;
  const expectedSig = signAdminPayload(exp).split('.')[1];
  return safeEqualString(sig, expectedSig);
}

export function createAdminCookieHeader(req) {
  const exp = Date.now() + SESSION_TTL_MS;
  const value = encodeURIComponent(signAdminPayload(exp));
  const isHttps = inferOrigin(req).startsWith('https://');
  return `${ADMIN_COOKIE_NAME}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}${isHttps ? '; Secure' : ''}`;
}

export function clearAdminCookieHeader() {
  return `${ADMIN_COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
}

export function createOAuthCookieHeader(req, oauthObj) {
  const key = getEncryptionKey();
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const plaintext = Buffer.from(JSON.stringify(oauthObj || {}), 'utf8');
  const enc = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  const value = encodeURIComponent(`${iv.toString('base64url')}.${tag.toString('base64url')}.${enc.toString('base64url')}`);
  const isHttps = inferOrigin(req).startsWith('https://');
  return `${OAUTH_COOKIE_NAME}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}${isHttps ? '; Secure' : ''}`;
}

export function readOAuthCookie(req) {
  const cookies = parseCookies(req);
  const raw = cookies[OAUTH_COOKIE_NAME];
  if (!raw || !raw.includes('.')) return null;
  const parts = raw.split('.');
  if (parts.length !== 3) return null;
  try {
    const iv = Buffer.from(parts[0], 'base64url');
    const tag = Buffer.from(parts[1], 'base64url');
    const enc = Buffer.from(parts[2], 'base64url');
    const decipher = createDecipheriv('aes-256-gcm', getEncryptionKey(), iv);
    decipher.setAuthTag(tag);
    const dec = Buffer.concat([decipher.update(enc), decipher.final()]).toString('utf8');
    return JSON.parse(dec);
  } catch {
    return null;
  }
}

export function clearOAuthCookieHeader() {
  return `${OAUTH_COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
}

export function sealOAuthData(obj) {
  const key = getEncryptionKey();
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const plaintext = Buffer.from(JSON.stringify(obj || {}), 'utf8');
  const enc = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('base64url')}.${tag.toString('base64url')}.${enc.toString('base64url')}`;
}

export function unsealOAuthData(token) {
  if (!token || typeof token !== 'string' || !token.includes('.')) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  try {
    const iv = Buffer.from(parts[0], 'base64url');
    const tag = Buffer.from(parts[1], 'base64url');
    const enc = Buffer.from(parts[2], 'base64url');
    const decipher = createDecipheriv('aes-256-gcm', getEncryptionKey(), iv);
    decipher.setAuthTag(tag);
    const dec = Buffer.concat([decipher.update(enc), decipher.final()]).toString('utf8');
    return JSON.parse(dec);
  } catch {
    return null;
  }
}

export function signOAuthToken(prefix, payloadObj) {
  const b64 = Buffer.from(JSON.stringify(payloadObj || {}), 'utf8').toString('base64url');
  const sig = createHmac('sha256', getAdminSecret()).update(`${prefix}.${b64}`).digest('base64url');
  return `${prefix}_${b64}.${sig}`;
}

export function verifyOAuthToken(token, expectedPrefix) {
  if (!token || typeof token !== 'string') return null;
  const prefixTag = `${expectedPrefix}_`;
  if (!token.startsWith(prefixTag)) return null;
  const rest = token.slice(prefixTag.length);
  const dot = rest.indexOf('.');
  if (dot <= 0) return null;
  const b64 = rest.slice(0, dot);
  const sig = rest.slice(dot + 1);
  const expectedSig = createHmac('sha256', getAdminSecret()).update(`${expectedPrefix}.${b64}`).digest('base64url');
  if (!safeEqualString(sig, expectedSig)) return null;
  try {
    const payload = JSON.parse(Buffer.from(b64, 'base64url').toString('utf8'));
    if (payload.exp && Date.now() > payload.exp) return null;
    return payload;
  } catch {
    return null;
  }
}

export function signBotToken(platform, payloadObj) {
  const tag = String(platform || 'bot').slice(0, 4).toLowerCase().replace(/[^a-z0-9]/g, '') || 'bot';
  const b64 = Buffer.from(JSON.stringify(payloadObj || {}), 'utf8').toString('base64url');
  const sig = createHmac('sha256', getAdminSecret()).update(`cs_${tag}.${b64}`).digest('base64url');
  return `cs_${tag}_${b64}.${sig}`;
}

export function verifyBotToken(token) {
  if (!token || typeof token !== 'string') return null;
  const m = /^cs_([a-z0-9]{1,8})_([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/.exec(token);
  if (!m) return null;
  const [, tag, b64, sig] = m;
  const expectedSig = createHmac('sha256', getAdminSecret()).update(`cs_${tag}.${b64}`).digest('base64url');
  if (!safeEqualString(sig, expectedSig)) return null;
  try {
    const payload = JSON.parse(Buffer.from(b64, 'base64url').toString('utf8'));
    if (!payload || !payload.i) return null;
    return payload;
  } catch {
    return null;
  }
}

export function signNotebookLmSyncToken(version = 1) {
  const b64 = Buffer.from(JSON.stringify({ s: 'nlm_sync', v: version, iat: Date.now() }), 'utf8').toString('base64url');
  const sig = createHmac('sha256', getAdminSecret()).update(`cs_nlmsync.${b64}`).digest('base64url');
  return `cs_nlmsync_${b64}.${sig}`;
}

export function verifyNotebookLmSyncToken(token, expectedVersion = 1) {
  if (!token || typeof token !== 'string') return false;
  const m = /^cs_nlmsync_([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/.exec(token.trim());
  if (!m) return false;
  const [, b64, sig] = m;
  const expectedSig = createHmac('sha256', getAdminSecret()).update(`cs_nlmsync.${b64}`).digest('base64url');
  if (!safeEqualString(sig, expectedSig)) return false;
  try {
    const payload = JSON.parse(Buffer.from(b64, 'base64url').toString('utf8'));
    if (payload?.s !== 'nlm_sync') return false;
    return Number(payload.v || 1) === Number(expectedVersion || 1);
  } catch {
    return false;
  }
}
