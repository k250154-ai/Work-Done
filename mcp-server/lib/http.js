import { createHmac, timingSafeEqual } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { detectClientHint, store } from './store.js';

const ADMIN_COOKIE_NAME = 'cs_admin_session';
const SESSION_TTL_MS = 7 * 24 * 60 * 60_000;

export function applyCors(req, res) {
  res.setHeader('access-control-allow-origin', '*');
  res.setHeader('access-control-allow-methods', 'GET, POST, PATCH, DELETE, OPTIONS');
  res.setHeader(
    'access-control-allow-headers',
    'Content-Type, Authorization, X-API-Key, X-Admin-Key, X-Client-Name, Mcp-Session-Id, Mcp-Protocol-Version'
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
  const res = await store.verifyToken(secret);
  const clientHint = detectClientHint(req.headers || {});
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
  if (accept.includes('gzip') && jsonText.length > 1024) {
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

// ---- Admin Console Session Helpers ----
export function getAdminSecret() {
  return String(process.env.ADMIN_PASSWORD || process.env.MCP_SECRET || '');
}

function signAdminPayload(exp) {
  const secret = getAdminSecret() || 'classsync-local-dev';
  const msg = String(exp);
  const sig = createHmac('sha256', secret).update(msg).digest('base64url');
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
    if (k) out[k] = decodeURIComponent(v);
  }
  return out;
}

export function verifyAdminPassword(candidate) {
  const expected = getAdminSecret();
  if (!expected) return true;
  const a = Buffer.from(String(candidate || ''));
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function isAdminAuthorized(req) {
  const expected = getAdminSecret();
  if (!expected) return true; // unlocked if no ADMIN_PASSWORD or MCP_SECRET is set

  // Allow Bearer or X-Admin-Key header for scripted admin calls
  const headerKey =
    req.headers?.['x-admin-key'] ||
    (typeof req.headers?.authorization === 'string' && /^bearer\s+/i.test(req.headers.authorization)
      ? req.headers.authorization.replace(/^bearer\s+/i, '').trim()
      : '');
  if (headerKey && verifyAdminPassword(headerKey)) return true;

  const cookies = parseCookies(req);
  const token = cookies[ADMIN_COOKIE_NAME];
  if (!token || !token.includes('.')) return false;
  const [expStr, sig] = token.split('.');
  const exp = Number.parseInt(expStr, 10);
  if (!Number.isFinite(exp) || Date.now() > exp) return false;
  const expectedSig = signAdminPayload(exp).split('.')[1];
  const a = Buffer.from(sig || '');
  const b = Buffer.from(expectedSig || '');
  return a.length === b.length && timingSafeEqual(a, b);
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
