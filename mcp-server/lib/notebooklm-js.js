/**
 * Pure JavaScript client for Google NotebookLM's web RPC protocol.
 * Zero Node-only dependencies — runs identically on Vercel (Node/Edge),
 * Cloudflare Workers, and local Node.js using only standard `fetch`.
 *
 * Wire protocol mirrors teng-lin/notebooklm-py:
 *   - HTML token scrape: SNlM0e (CSRF), FdrFJe (session id), cfb2h (build label)
 *   - BatchExecute RPCs: /_/LabsTailwindUi/data/batchexecute
 *   - Streamed chat:     /.../LabsTailwindOrchestrationService/GenerateFreeFormStreamed
 *   - Resumable upload:  /upload/_/?authuser=0 (Scotty protocol)
 */

const DEFAULT_BASE_URL = 'https://notebook.google.com';
export const NOTEBOOK_BASE_URLS = Object.freeze([
  'https://notebook.google.com',
  'https://notebooklm.google.com',
]);
const ALLOWED_NOTEBOOK_HOSTS = new Set(['notebooklm.google.com', 'notebook.google.com']);
const DEFAULT_BL = 'boq_labs-tailwind-frontend_20260401.00_p0';
const DEFAULT_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Safari/537.36';
const TOKEN_TTL_MS = 15 * 60_000;
const ROTATE_COOKIES_URL = 'https://accounts.google.com/RotateCookies';
const ROTATE_COOKIES_BODY = '[000,"-0000000000000000000"]';
const ROTATE_INTERVAL_MS = 10 * 60_000;

export const RPC_IDS = Object.freeze({
  LIST_NOTEBOOKS: 'wXbhsf',
  CREATE_NOTEBOOK: 'CCqFvf',
  GET_NOTEBOOK: 'rLM1Ne',
  ADD_SOURCE: 'izAoDd',
  ADD_SOURCE_FILE: 'o4cbdc',
  GET_SOURCE: 'hizoJc',
  CREATE_ARTIFACT: 'R7cb6c',
  LIST_ARTIFACTS: 'gArtLc',
});

const ARTIFACT_TYPE_NAMES = {
  1: 'audio',
  2: 'report',
  3: 'video',
  4: 'quiz',
  5: 'mind_map',
  7: 'infographic',
  8: 'slide_deck',
  9: 'data_table',
};

const ARTIFACT_STATUS_NAMES = {
  0: 'unknown',
  1: 'pending',
  2: 'in_progress',
  3: 'completed',
  4: 'failed',
  5: 'suggested',
};

const SOURCE_STATUS_NAMES = {
  [-1]: 'unknown',
  1: 'processing',
  2: 'ready',
  3: 'error',
};

const SOURCE_TYPE_NAMES = {
  1: 'google_docs',
  2: 'google_slides',
  3: 'pdf',
  4: 'text',
  5: 'web',
  8: 'markdown',
  9: 'youtube',
  10: 'media',
  11: 'docx',
  13: 'image',
  14: 'google_sheets',
  16: 'csv',
};

const AUDIO_FORMAT_CODES = {
  deep_dive: 1,
  brief: 2,
  critique: 3,
  debate: 4,
};

const AUDIO_LENGTH_CODES = {
  short: 1,
  default: 2,
  long: 3,
};

const GRPC_STATUS_LABELS = {
  1: 'Cancelled',
  2: 'Unknown',
  3: 'Invalid argument',
  4: 'Deadline exceeded',
  5: 'Not found',
  6: 'Already exists',
  7: 'Permission denied',
  8: 'Resource exhausted',
  9: 'Failed precondition',
  10: 'Aborted',
  13: 'Internal',
  14: 'Unavailable',
  16: 'Unauthenticated',
};

const TRUSTED_MEDIA_HOST_SUFFIXES = [
  '.googleusercontent.com',
  '.google.com',
  '.googlevideo.com',
  'notebooklm.google.com',
  'notebook.google.com',
];

const tokenCache = new Map(); // fingerprint -> { csrfToken, sessionId, buildLabel, fetchedAt }
const rotateState = new Map(); // fingerprint -> { lastAttemptAt, updatedCookies: Map }

export class NotebookLmAuthError extends Error {
  constructor(message) {
    super(message);
    this.name = 'NotebookLmAuthError';
    this.status = 401;
  }
}

export class NotebookLmRpcError extends Error {
  constructor(message, { code = null, rpcId = '' } = {}) {
    super(message);
    this.name = 'NotebookLmRpcError';
    this.code = code;
    this.rpcId = rpcId;
  }
}

function fastHash(str) {
  let h1 = 0xdeadbeef ^ str.length;
  let h2 = 0x41c6ce57 ^ str.length;
  for (let i = 0; i < str.length; i += 1) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `${(h2 >>> 0).toString(16).padStart(8, '0')}${(h1 >>> 0).toString(16).padStart(8, '0')}`;
}

function templateBlock() {
  return [2, null, null, [1, null, null, null, null, null, null, null, null, null, [1]]];
}

function nestSourceIds(sourceIds, depth) {
  return (sourceIds || [])
    .filter((id) => typeof id === 'string' && id.trim())
    .map((id) => (depth === 1 ? [id] : [[id]]));
}

function normalizeBaseUrl(rawUrl) {
  const candidate = String(rawUrl || DEFAULT_BASE_URL).trim().replace(/\/+$/, '');
  const parsed = new URL(candidate);
  const isLoopback =
    parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1' || parsed.hostname === '::1';
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLoopback)) {
    throw new Error('NotebookLM base URL must use https:// (or http://localhost for testing).');
  }
  return parsed.origin + parsed.pathname.replace(/\/+$/, '');
}

/**
 * Returns ordered candidate base URLs (e.g., https://notebook.google.com vs https://notebooklm.google.com)
 * based on explicit preference, browser-reported origin, and host-specific OSID cookies.
 */
export function detectNotebookBaseUrlCandidates(authJson, { preferredBaseUrl = '', seedOrigin = '' } = {}) {
  const out = [];
  const add = (raw) => {
    const clean = String(raw || '').trim().replace(/\/+$/, '');
    if (!clean) return;
    try {
      const origin = new URL(clean).origin;
      if (!out.includes(origin)) out.push(origin);
    } catch {
      // ignore invalid URL
    }
  };

  if (preferredBaseUrl) {
    add(preferredBaseUrl);
  }
  if (seedOrigin) {
    try {
      const parsed = new URL(seedOrigin);
      if (ALLOWED_NOTEBOOK_HOSTS.has(parsed.hostname.toLowerCase())) {
        add(parsed.origin);
      }
    } catch {
      // ignore
    }
  }

  // Inspect raw cookies to prioritize whichever host actually carries OSID / __Secure-OSID
  try {
    const parsed = JSON.parse(String(authJson || '{}'));
    const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.cookies) ? parsed.cookies : [];
    const hasHostCookie = (h) =>
      list.some((c) => {
        const d = String(c?.domain || '').toLowerCase().replace(/^\./, '');
        const n = String(c?.name || '');
        return d === h && (n === 'OSID' || n === '__Secure-OSID' || n.startsWith('__Host-'));
      });
    const hasNewHost = hasHostCookie('notebook.google.com');
    const hasLegacyHost = hasHostCookie('notebooklm.google.com');
    if (hasNewHost && !hasLegacyHost) {
      add('https://notebook.google.com');
      add('https://notebooklm.google.com');
    } else if (hasLegacyHost && !hasNewHost) {
      add('https://notebooklm.google.com');
      add('https://notebook.google.com');
    } else if (hasNewHost && hasLegacyHost) {
      add('https://notebook.google.com');
      add('https://notebooklm.google.com');
    }
  } catch {
    // ignore non-JSON cookie header
  }

  add('https://notebook.google.com');
  add('https://notebooklm.google.com');
  return out;
}

function isRootPath(cookiePath) {
  const p = String(cookiePath || '/').trim();
  return !p || p === '/';
}

function cookieDomainPriority(domain, targetHost, cookiePath = '/', isPartitioned = false) {
  const d = String(domain || '').toLowerCase();
  const h = String(targetHost || 'notebooklm.google.com').toLowerCase();
  let prio = 0;
  if (!d) prio = 1;
  else {
    const clean = d.startsWith('.') ? d.slice(1) : d;
    if (clean === h) prio = d.startsWith('.') ? 4 : 5;
    else if (h.endsWith(`.${clean}`)) {
      prio = clean === 'google.com' ? 2 : 3;
    }
  }
  if (prio === 0) return 0;
  // Subpath cookies (e.g., /ServiceLogin, /verify, /_/) must never overwrite root '/' cookies
  if (!isRootPath(cookiePath)) return 0;
  // Prefer unpartitioned first-party cookies over CHIPS partitioned cookies
  if (isPartitioned) return Math.max(1, prio - 1);
  return prio + 1;
}

function extractSetCookiePairs(headers) {
  const out = [];
  if (!headers) return out;
  const rawList = typeof headers.getSetCookie === 'function'
    ? headers.getSetCookie()
    : headers.get?.('set-cookie')
      ? [headers.get('set-cookie')]
      : [];
  for (const line of rawList) {
    const segments = String(line || '').split(';');
    const first = segments[0] || '';
    const eq = first.indexOf('=');
    if (eq <= 0) continue;
    const name = first.slice(0, eq).trim();
    const value = first.slice(eq + 1).trim();
    if (!name || !value || value.toLowerCase() === 'deleted') continue;
    let domain = '';
    for (let i = 1; i < segments.length; i += 1) {
      const seg = segments[i].trim();
      if (/^domain=/i.test(seg)) {
        domain = seg.slice(7).trim().toLowerCase();
      }
    }
    out.push({ name, value, domain });
  }
  return out;
}

function buildCookieHeader(map) {
  return Array.from(map.entries())
    .map(([k, { value }]) => `${k}=${value}`)
    .join('; ');
}

/**
 * Parse Playwright storage_state.json, cookie array, flat object, or raw Cookie header.
 * Keeps both app-host cookies (notebooklm.google.com) and accounts.google.com cookies
 * so RotateCookies keep-alive works cleanly. Never echoes raw cookie values in errors.
 */
export function parseNotebookLmAuth(rawAuth, targetHost = 'notebooklm.google.com') {
  const raw = String(rawAuth || '').trim();
  if (!raw) {
    throw new NotebookLmAuthError(
      'NOTEBOOKLM_AUTH_JSON is empty. Connect the Auto-Sync extension or paste storage_state.json.'
    );
  }

  const jar = new Map(); // name -> { value, priority }
  const accountsJar = new Map(); // name -> { value, priority }
  const rawEntries = [];

  const setMap = (map, name, value, priority = 2) => {
    const k = String(name || '').trim();
    if (!k || value === undefined || value === null || String(value) === '') return;
    const prev = map.get(k);
    if (!prev || priority >= prev.priority) {
      map.set(k, { value: String(value), priority });
    }
  };

  if (raw.startsWith('{') || raw.startsWith('[')) {
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new NotebookLmAuthError('NOTEBOOKLM_AUTH_JSON is not valid JSON.');
    }

    const cookiesList = Array.isArray(parsed)
      ? parsed
      : Array.isArray(parsed?.cookies)
        ? parsed.cookies
        : null;

    if (cookiesList) {
      const nowSec = Date.now() / 1000;
      for (const c of cookiesList) {
        if (!c || typeof c !== 'object' || !c.name) continue;
        const exp = Number(c.expires);
        if (Number.isFinite(exp) && exp > 0 && exp < nowSec) continue;
        const isPartitioned = Boolean(c.partitionKey);
        const appPrio = cookieDomainPriority(c.domain, targetHost, c.path, isPartitioned);
        const accPrio = cookieDomainPriority(c.domain, 'accounts.google.com', c.path, isPartitioned);
        if (appPrio > 0) setMap(jar, c.name, c.value, appPrio);
        if (accPrio > 0) setMap(accountsJar, c.name, c.value, accPrio);
        if (appPrio > 0 || accPrio > 0) rawEntries.push({ ...c });
      }
    } else if (parsed && typeof parsed === 'object') {
      for (const [k, v] of Object.entries(parsed)) {
        if (typeof v === 'string' || typeof v === 'number') {
          setMap(jar, k, v, 3);
          setMap(accountsJar, k, v, 3);
          rawEntries.push({ name: k, value: String(v), domain: '.google.com', path: '/', expires: -1 });
        }
      }
    }
  } else {
    // Raw "Cookie: a=1; b=2" string
    const headerVal = raw.replace(/^cookie:\s*/i, '');
    for (const part of headerVal.split(';')) {
      const eq = part.indexOf('=');
      if (eq <= 0) continue;
      const k = part.slice(0, eq).trim();
      const v = part.slice(eq + 1).trim();
      setMap(jar, k, v, 3);
      setMap(accountsJar, k, v, 3);
      rawEntries.push({ name: k, value: v, domain: '.google.com', path: '/', expires: -1 });
    }
  }

  if (!jar.size) {
    throw new NotebookLmAuthError(
      'No usable notebooklm.google.com cookies found in NOTEBOOKLM_AUTH_JSON.'
    );
  }
  if (!jar.has('SID') && !jar.has('__Secure-1PSID') && !jar.has('__Secure-3PSID')) {
    throw new NotebookLmAuthError(
      'Missing required Google session cookie (SID). Re-sync via the browser extension after signing into NotebookLM.'
    );
  }

  const cookieHeader = buildCookieHeader(jar);
  return {
    jar,
    accountsJar,
    rawEntries,
    cookieHeader,
    accountsCookieHeader: buildCookieHeader(accountsJar),
    cookieNames: Array.from(jar.keys()),
    hasPsidts: jar.has('__Secure-1PSIDTS') || jar.has('__Secure-3PSIDTS'),
    hasOsid: jar.has('OSID') || jar.has('__Secure-OSID'),
    hasLsid: accountsJar.has('LSID') || accountsJar.has('__Host-1PLSID') || accountsJar.has('__Host-3PLSID'),
    fingerprint: fastHash(cookieHeader),
  };
}

function isAuthRedirectUrl(urlStr) {
  if (!urlStr) return false;
  try {
    const parsed = new URL(urlStr);
    const host = parsed.hostname.toLowerCase();
    const p = parsed.pathname.toLowerCase();
    return (
      host === 'accounts.google.com' ||
      host === 'consent.google.com' ||
      host === 'notebooklm.google' ||
      p.includes('/servicelogin') ||
      p.includes('/v3/signin')
    );
  } catch {
    return false;
  }
}

function isUnsupportedLocationUrl(urlStr) {
  if (!urlStr) return false;
  try {
    const parsed = new URL(urlStr);
    const loc = (parsed.searchParams.get('location') || '').toLowerCase();
    return loc === 'unsupported' || parsed.pathname.toLowerCase().includes('/unsupported');
  } catch {
    return false;
  }
}

function extractPageTitle(html) {
  const m = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(String(html || ''));
  return m ? m[1].replace(/\s+/g, ' ').trim().slice(0, 80) : '';
}

function isTrustedMediaUrl(urlStr, baseUrl = DEFAULT_BASE_URL) {
  try {
    const parsed = new URL(urlStr);
    const baseHost = new URL(baseUrl).hostname.toLowerCase();
    const host = parsed.hostname.toLowerCase();
    const isLoopback = host === 'localhost' || host === '127.0.0.1' || host === '::1';
    if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLoopback)) return false;
    if (host === baseHost) return true;
    return TRUSTED_MEDIA_HOST_SUFFIXES.some((s) =>
      s.startsWith('.') ? host.endsWith(s) : host === s
    );
  } catch {
    return false;
  }
}

export function extractWizField(html, key) {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const text = String(html || '');
  const patterns = [
    new RegExp(`"${escaped}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"`),
    new RegExp(`\\\\"${escaped}\\\\"\\s*:\\s*\\\\"((?:[^"\\\\]|\\\\\\\\.)*)\\\\"`),
    new RegExp(`'${escaped}'\\s*:\\s*'((?:[^'\\\\]|\\\\.)*)'`),
    new RegExp(`&quot;${escaped}&quot;\\s*:\\s*&quot;((?:(?!&quot;).)*)&quot;`),
  ];
  for (const re of patterns) {
    const m = re.exec(text);
    if (m && m[1]) return m[1].replace(/\\\\/g, '\\');
  }
  return null;
}

function sanitizeSeedTokens(seedTokens) {
  if (!seedTokens || typeof seedTokens !== 'object') return null;
  const csrfToken = String(seedTokens.csrfToken || '').trim();
  if (!csrfToken || csrfToken.length < 6 || csrfToken.length > 512) return null;
  const sessionId = String(seedTokens.sessionId || '').trim().slice(0, 128);
  const buildLabel = String(seedTokens.buildLabel || '').trim().slice(0, 160) || DEFAULT_BL;
  return { csrfToken, sessionId, buildLabel, fetchedAt: Date.now() };
}

export function stripAntiXssi(text) {
  const s = String(text || '');
  return s.replace(/^\)\]\}'\r?\n/, '');
}

export function parseChunkedResponse(rawText) {
  const cleaned = stripAntiXssi(rawText);
  if (!cleaned.trim()) return [];
  const chunks = [];
  const lines = cleaned.split('\n').map((l) => l.replace(/\r$/, ''));
  let i = 0;
  let malformed = 0;
  let total = 0;

  while (i < lines.length) {
    const line = lines[i].trim();
    if (!line) {
      i += 1;
      continue;
    }
    if (/^\d+$/.test(line)) {
      i += 1;
      if (i >= lines.length) break;
      const payload = lines[i];
      total += 1;
      try {
        chunks.push(JSON.parse(payload));
      } catch {
        malformed += 1;
      }
      i += 1;
      continue;
    }
    total += 1;
    try {
      chunks.push(JSON.parse(line));
    } catch {
      malformed += 1;
    }
    i += 1;
  }

  if (total > 0 && malformed / total > 0.2 && chunks.length === 0) {
    throw new NotebookLmRpcError('NotebookLM response could not be parsed as JSON chunks.');
  }
  return chunks;
}

function containsUserDisplayableError(obj, depth = 0) {
  if (depth > 16 || obj === null || obj === undefined) return false;
  if (typeof obj === 'string') return obj.includes('UserDisplayableError');
  if (Array.isArray(obj)) return obj.some((x) => containsUserDisplayableError(x, depth + 1));
  if (typeof obj === 'object') {
    return Object.values(obj).some((v) => containsUserDisplayableError(v, depth + 1));
  }
  return false;
}

export function extractRpcResult(chunks, rpcId, { allowNull = false } = {}) {
  let sawFrame = false;
  for (const chunk of chunks) {
    if (!Array.isArray(chunk) || !chunk.length) continue;
    const items = Array.isArray(chunk[0]) ? chunk : [chunk];
    for (const item of items) {
      if (!Array.isArray(item) || item.length < 3) continue;
      const [tag, idField, rawData] = item;
      if (idField !== rpcId) continue;
      if (tag === 'er') {
        const code = Number.isInteger(rawData) ? rawData : null;
        if (code === 401 || code === 16) {
          throw new NotebookLmAuthError(`NotebookLM session expired (${rpcId}: ${code}).`);
        }
        throw new NotebookLmRpcError(`NotebookLM RPC ${rpcId} failed (code ${code ?? 'unknown'}).`, {
          code,
          rpcId,
        });
      }
      if (tag !== 'wrb.fr') continue;
      sawFrame = true;
      const errorInfo = item.length > 5 ? item[5] : null;
      if (rawData === null || rawData === undefined) {
        if (errorInfo && containsUserDisplayableError(errorInfo)) {
          throw new NotebookLmRpcError(
            `NotebookLM rejected ${rpcId} (rate limit, quota, or unsupported input).`,
            { code: 8, rpcId }
          );
        }
        if (Array.isArray(errorInfo) && Number.isInteger(errorInfo[0]) && errorInfo[0] !== 0) {
          const code = errorInfo[0];
          const label = GRPC_STATUS_LABELS[code] || `gRPC status ${code}`;
          if (code === 16) {
            throw new NotebookLmAuthError(`NotebookLM authentication expired (${rpcId}).`);
          }
          if (!allowNull) {
            throw new NotebookLmRpcError(`NotebookLM RPC ${rpcId}: ${label}.`, { code, rpcId });
          }
        }
        if (allowNull) return null;
        continue;
      }
      if (typeof rawData === 'string') {
        const parsed = JSON.parse(rawData);
        if (parsed === null && allowNull) return null;
        return parsed;
      }
      return rawData;
    }
  }
  if (allowNull && sawFrame) return null;
  if (!sawFrame) {
    throw new NotebookLmRpcError(`NotebookLM RPC response did not include frame for ${rpcId}.`, { rpcId });
  }
  return null;
}

export function extractYouTubeVideoId(urlStr) {
  try {
    const parsed = new URL(String(urlStr || '').trim());
    const host = parsed.hostname.toLowerCase();
    const validHosts = new Set([
      'youtube.com',
      'www.youtube.com',
      'm.youtube.com',
      'music.youtube.com',
      'youtu.be',
    ]);
    if (!validHosts.has(host)) return null;
    if (host === 'youtu.be') {
      const seg = parsed.pathname.replace(/^\/+/, '').split('/')[0];
      return seg && /^[a-zA-Z0-9_-]+$/.test(seg) ? seg : null;
    }
    const parts = parsed.pathname.replace(/^\/+/, '').split('/');
    if (parts.length >= 2 && ['shorts', 'embed', 'live', 'v'].includes(parts[0].toLowerCase())) {
      return /^[a-zA-Z0-9_-]+$/.test(parts[1]) ? parts[1] : null;
    }
    const v = parsed.searchParams.get('v');
    return v && /^[a-zA-Z0-9_-]+$/.test(v) ? v : null;
  } catch {
    return null;
  }
}

function toIsoTimestamp(rawTs) {
  if (!rawTs) return null;
  if (Array.isArray(rawTs) && typeof rawTs[0] === 'number') {
    const ms = rawTs[0] * 1000 + Math.floor((Number(rawTs[1]) || 0) / 1e6);
    const d = new Date(ms);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  if (typeof rawTs === 'number' && rawTs > 1e9) {
    const d = new Date(rawTs > 1e12 ? rawTs : rawTs * 1000);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  return null;
}

function extractSourceIdFromEntry(entry) {
  if (!Array.isArray(entry) || !entry.length) return '';
  const first = entry[0];
  if (typeof first === 'string') return first;
  if (Array.isArray(first)) {
    if (typeof first[0] === 'string') return first[0];
    if (first[0] === null && Array.isArray(first[2]) && typeof first[2][0] === 'string') {
      return first[2][0];
    }
  }
  return '';
}

function unwrapSourceEntry(value) {
  let candidate = value;
  for (let i = 0; i < 4; i += 1) {
    if (!Array.isArray(candidate) || !candidate.length) return null;
    const secondOk = candidate.length <= 1 || candidate[1] === null || typeof candidate[1] === 'string';
    if (secondOk && extractSourceIdFromEntry(candidate)) return candidate;
    if (candidate.length === 1 && Array.isArray(candidate[0])) {
      candidate = candidate[0];
      continue;
    }
    return null;
  }
  return null;
}

function decodeSourceEntry(raw) {
  const entry = unwrapSourceEntry(raw) || (Array.isArray(raw) ? raw : null);
  if (!entry) return null;
  const id = extractSourceIdFromEntry(entry);
  if (!id) return null;
  const title = typeof entry[1] === 'string' ? entry[1] : id;
  const meta = Array.isArray(entry[2]) ? entry[2] : null;
  const typeCode = meta && Number.isInteger(meta[4]) ? meta[4] : null;
  const statusBlock = Array.isArray(entry[3]) ? entry[3] : null;
  const statusCode = statusBlock && Number.isInteger(statusBlock[1]) ? statusBlock[1] : -1;
  let url = '';
  if (meta && Array.isArray(meta[7]) && typeof meta[7][0] === 'string') {
    url = meta[7][0];
  } else if (meta && Array.isArray(meta[5]) && typeof meta[5][0] === 'string' && /^https?:/.test(meta[5][0])) {
    url = meta[5][0];
  }
  return {
    id,
    title,
    type: SOURCE_TYPE_NAMES[typeCode] || 'unknown',
    status: SOURCE_STATUS_NAMES[statusCode] || 'unknown',
    ...(url ? { url } : {}),
  };
}

function decodeNotebookSummary(row) {
  if (!Array.isArray(row) || row.length < 3) return null;
  const id = typeof row[2] === 'string' ? row[2] : '';
  if (!id) return null;
  const rawTitle = typeof row[0] === 'string' ? row[0] : '';
  const title = rawTitle.replace(/^thought\n/, '').trim() || 'Untitled Notebook';
  const rawSources = Array.isArray(row[1]) ? row[1] : [];
  const sources = rawSources.map(decodeSourceEntry).filter(Boolean);
  const emoji = typeof row[3] === 'string' && row[3].length <= 8 ? row[3] : '';
  const meta = Array.isArray(row[5]) ? row[5] : null;
  return {
    id,
    title,
    sourceCount: rawSources.length,
    ...(emoji ? { emoji } : {}),
    createdAt: meta ? toIsoTimestamp(meta[8]) : null,
    sources,
  };
}

function collectStrings(node, out, depth = 0) {
  if (depth > 20 || node === null || node === undefined) return;
  if (typeof node === 'string') {
    const trimmed = node.trim();
    if (trimmed) out.push(node);
    return;
  }
  if (Array.isArray(node)) {
    for (const item of node) collectStrings(item, out, depth + 1);
  }
}

function decodeArtifactRow(row) {
  if (!Array.isArray(row) || row.length < 3) return null;
  const id = typeof row[0] === 'string' ? row[0] : '';
  if (!id) return null;
  const title = typeof row[1] === 'string' ? row[1] : 'Untitled Artifact';
  const typeCode = Number.isInteger(row[2]) ? row[2] : 0;
  const statusCode = Number.isInteger(row[4]) ? row[4] : 0;
  const mediaUrls = [];

  const mediaBlock = typeCode === 1 ? row[6] : typeCode === 3 ? row[8] : null;
  const mediaListPos = typeCode === 1 ? 5 : 4;
  if (Array.isArray(mediaBlock) && Array.isArray(mediaBlock[mediaListPos])) {
    for (const m of mediaBlock[mediaListPos]) {
      if (Array.isArray(m) && typeof m[0] === 'string' && /^https?:\/\//.test(m[0])) {
        mediaUrls.push({
          url: m[0],
          mimeType: typeof m[2] === 'string' ? m[2] : typeCode === 1 ? 'audio/mp4' : 'video/mp4',
        });
      }
    }
  }

  let durationSeconds = null;
  if (Array.isArray(mediaBlock) && Array.isArray(mediaBlock[7]) && typeof mediaBlock[7][0] === 'number') {
    durationSeconds = mediaBlock[7][0];
  }

  const createdAt = Array.isArray(row[15]) ? toIsoTimestamp(row[15]) : null;
  return {
    id,
    title,
    type: ARTIFACT_TYPE_NAMES[typeCode] || `type_${typeCode}`,
    status: ARTIFACT_STATUS_NAMES[statusCode] || 'unknown',
    createdAt,
    ...(durationSeconds !== null ? { durationSeconds } : {}),
    ...(mediaUrls.length ? { mediaUrls } : {}),
    hasAudio: typeCode === 1 && mediaUrls.length > 0,
  };
}

function unwrapArtifactRows(result) {
  if (!Array.isArray(result)) return [];
  if (result.length === 1 && Array.isArray(result[0])) {
    const inner = result[0];
    if (!inner.length || Array.isArray(inner[0])) return inner;
  }
  return result;
}

function parseStreamingChatResponse(rawText) {
  const chunks = parseChunkedResponse(rawText);
  let bestAnswer = '';
  let bestCitations = [];
  let convId = null;

  for (const chunk of chunks) {
    if (!Array.isArray(chunk)) continue;
    const items = Array.isArray(chunk[0]) ? chunk : [chunk];
    for (const item of items) {
      if (!Array.isArray(item) || item[0] !== 'wrb.fr') continue;
      if (item[2] === null || item[2] === undefined) {
        if (item[5] && containsUserDisplayableError(item[5])) {
          throw new NotebookLmRpcError('NotebookLM rejected the chat query (quota or invalid request).', { code: 8 });
        }
        continue;
      }
      let inner;
      try {
        inner = typeof item[2] === 'string' ? JSON.parse(item[2]) : item[2];
      } catch {
        continue;
      }
      if (!Array.isArray(inner)) continue;
      const answerRow = Array.isArray(inner[0]) ? inner[0] : null;
      if (!answerRow) continue;
      const text = typeof answerRow[0] === 'string' ? answerRow[0] : '';
      const turnKey = Array.isArray(answerRow[2]) ? answerRow[2] : null;
      if (turnKey && typeof turnKey[0] === 'string' && turnKey[0]) {
        convId = turnKey[0];
      }
      if (text.length >= bestAnswer.length) {
        bestAnswer = text;
        const cites = [];
        const docBlock = Array.isArray(answerRow[4]) ? answerRow[4] : null;
        const rawCites = docBlock && Array.isArray(docBlock[3]) ? docBlock[3] : [];
        for (const c of rawCites) {
          if (!Array.isArray(c)) continue;
          const detail = Array.isArray(c[1]) ? c[1] : null;
          if (!detail) continue;
          const sourceData = detail[5];
          const sourceIdStrings = [];
          collectStrings(sourceData, sourceIdStrings, 0);
          const srcId = sourceIdStrings.find((s) => /^[0-9a-f-]{20,}$/i.test(s)) || '';
          const passageStrings = [];
          collectStrings(detail[4], passageStrings, 0);
          cites.push({
            chunkId: Array.isArray(c[0]) && typeof c[0][0] === 'string' ? c[0][0] : '',
            sourceId: srcId,
            snippet: passageStrings.join(' ').replace(/\s+/g, ' ').trim().slice(0, 320),
          });
        }
        bestCitations = cites;
      }
    }
  }

  return {
    answer: bestAnswer,
    citations: bestCitations.filter((c) => c.sourceId || c.snippet),
    conversationId: convId,
  };
}

export function clearNotebookLmTokenCache() {
  tokenCache.clear();
  rotateState.clear();
}

export function createNotebookLmJsClient({
  authJson,
  baseUrl = DEFAULT_BASE_URL,
  fetchImpl = globalThis.fetch,
  language = 'en',
  timeoutMs = 45_000,
  autoRotate = true,
  onCookiesRotated = null,
  seedTokens = null,
} = {}) {
  const origin = normalizeBaseUrl(baseUrl);
  const host = new URL(origin).hostname;
  const auth = parseNotebookLmAuth(authJson, host);
  const validatedSeed = sanitizeSeedTokens(seedTokens);
  let reqCounter = 100000 + Math.floor(Math.random() * 800000);

  // Apply any previously rotated freshness cookies (e.g., __Secure-1PSIDTS) in memory
  const savedRotate = rotateState.get(auth.fingerprint);
  if (savedRotate?.updatedCookies?.size) {
    for (const [k, v] of savedRotate.updatedCookies.entries()) {
      auth.jar.set(k, { value: v, priority: 7 });
      auth.accountsJar.set(k, { value: v, priority: 7 });
    }
    auth.cookieHeader = buildCookieHeader(auth.jar);
    auth.accountsCookieHeader = buildCookieHeader(auth.accountsJar);
    auth.hasPsidts = auth.jar.has('__Secure-1PSIDTS') || auth.jar.has('__Secure-3PSIDTS');
    auth.hasOsid = auth.jar.has('OSID') || auth.jar.has('__Secure-OSID');
  }

  const nextReqId = () => {
    reqCounter += 100000;
    return String(reqCounter);
  };

  async function doFetch(url, init = {}, customTimeoutMs = timeoutMs) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), customTimeoutMs);
    try {
      return await fetchImpl(url, { ...init, signal: controller.signal });
    } finally {
      clearTimeout(timer);
    }
  }

  function applyUpdatedCookies(pairs, domainHint = '.google.com') {
    if (!pairs.length) return false;
    const st = rotateState.get(auth.fingerprint) || { lastAttemptAt: 0, updatedCookies: new Map() };
    const defaultHost = String(domainHint || '.google.com').toLowerCase();
    for (const { name, value, domain } of pairs) {
      const cleanHost = (domain || defaultHost).toLowerCase();
      const appPrio = cookieDomainPriority(cleanHost, host, '/', false);
      const accPrio = cookieDomainPriority(cleanHost, 'accounts.google.com', '/', false);
      const isSharedAuthCookie =
        name === '__Secure-1PSIDTS' ||
        name === '__Secure-3PSIDTS' ||
        name === 'SIDCC' ||
        name === '__Secure-1PSIDCC' ||
        name === '__Secure-3PSIDCC';
      if (appPrio > 0 || isSharedAuthCookie) {
        auth.jar.set(name, { value, priority: 7 });
        st.updatedCookies.set(name, value);
      }
      if (accPrio > 0 || isSharedAuthCookie) {
        auth.accountsJar.set(name, { value, priority: 7 });
      }
      const storeDomain = isSharedAuthCookie && cleanHost === 'accounts.google.com' ? '.google.com' : cleanHost;
      const existing = auth.rawEntries.find(
        (e) => e.name === name && (!e.domain || String(e.domain).toLowerCase().includes(storeDomain.replace(/^\./, '')))
      );
      if (existing) {
        existing.value = value;
        existing.expires = -1;
      } else {
        auth.rawEntries.push({
          name,
          value,
          domain: storeDomain,
          path: '/',
          secure: true,
          httpOnly: true,
          expires: -1,
        });
      }
    }
    rotateState.set(auth.fingerprint, st);
    auth.cookieHeader = buildCookieHeader(auth.jar);
    auth.accountsCookieHeader = buildCookieHeader(auth.accountsJar);
    auth.hasPsidts = auth.jar.has('__Secure-1PSIDTS') || auth.jar.has('__Secure-3PSIDTS');
    auth.hasOsid = auth.jar.has('OSID') || auth.jar.has('__Secure-OSID');
    return true;
  }

  function browserNavigationHeaders(targetUrl) {
    let targetHost = '';
    try {
      targetHost = new URL(targetUrl).hostname.toLowerCase();
    } catch {
      targetHost = host;
    }
    const cookieHeader = targetHost === 'accounts.google.com'
      ? (auth.accountsCookieHeader || auth.cookieHeader)
      : auth.cookieHeader;
    return {
      Cookie: cookieHeader,
      'User-Agent': DEFAULT_USER_AGENT,
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
      'Accept-Language': `${language}-US,${language};q=0.9,en;q=0.8`,
      'Upgrade-Insecure-Requests': '1',
      'Sec-Fetch-Dest': 'document',
      'Sec-Fetch-Mode': 'navigate',
      'Sec-Fetch-Site': 'none',
      'Sec-Fetch-User': '?1',
    };
  }

  async function fetchPageWithManualRedirects(startUrl, maxHops = 6) {
    let currentUrl = startUrl;
    let sawRedirectHost = '';
    let updatedAny = false;
    let res = null;

    for (let hop = 0; hop < maxHops; hop += 1) {
      res = await doFetch(currentUrl, {
        method: 'GET',
        redirect: 'manual',
        headers: browserNavigationHeaders(currentUrl),
      }, 25_000);

      const status = Number(res.status || 0);
      const location = res.headers?.get?.('location') || '';
      let nextUrl = '';
      if (status >= 300 && status < 400 && location) {
        try {
          nextUrl = new URL(location, currentUrl).toString();
        } catch {
          nextUrl = '';
        }
      }

      // Capture Set-Cookie updates from redirects (e.g., CheckCookie / OSID refresh).
      // If accounts.google.com redirects to the app host with OSID lacking Domain=, bind it to the app host.
      const setPairs = extractSetCookiePairs(res.headers);
      if (setPairs.length) {
        let curHost = '.google.com';
        try {
          const parsedHost = new URL(currentUrl).hostname.toLowerCase();
          curHost = parsedHost === 'accounts.google.com' || parsedHost === host ? parsedHost : '.google.com';
        } catch {
          // keep default
        }
        let nextHost = '';
        if (nextUrl) {
          try {
            nextHost = new URL(nextUrl).hostname.toLowerCase();
          } catch {
            nextHost = '';
          }
        }
        const normalizedPairs = setPairs.map((pair) => {
          if (!pair.domain && (pair.name === 'OSID' || pair.name === '__Secure-OSID') && nextHost === host) {
            return { ...pair, domain: host };
          }
          return pair;
        });
        updatedAny = applyUpdatedCookies(normalizedPairs, curHost) || updatedAny;
      }

      if (nextUrl) {
        if (isAuthRedirectUrl(nextUrl) || isUnsupportedLocationUrl(nextUrl)) {
          sawRedirectHost = nextUrl;
          // Allow passive Google auth bounces (ServiceLogin / CheckCookie) to run and issue OSID
          if (hop < maxHops - 1 && !isUnsupportedLocationUrl(nextUrl)) {
            currentUrl = nextUrl;
            continue;
          }
          currentUrl = nextUrl;
          break;
        }
        currentUrl = nextUrl;
        continue;
      }

      // Support fetch mocks that simulate redirects via res.url directly
      if (res.url) {
        currentUrl = res.url;
      }
      break;
    }

    if (updatedAny && typeof onCookiesRotated === 'function') {
      try {
        await onCookiesRotated(JSON.stringify({ cookies: auth.rawEntries }));
      } catch {
        // non-fatal persistence failure
      }
    }

    return { res, finalUrl: currentUrl, sawRedirectHost };
  }

  async function rotateCookies({ force = false } = {}) {
    if (!autoRotate) return false;
    const isRealGoogle = host === 'notebooklm.google.com' || host.endsWith('.google.com');
    if (!isRealGoogle && !force) return false;
    const st = rotateState.get(auth.fingerprint) || { lastAttemptAt: 0, updatedCookies: new Map() };
    if (!force && Date.now() - st.lastAttemptAt < ROTATE_INTERVAL_MS) return false;
    st.lastAttemptAt = Date.now();
    rotateState.set(auth.fingerprint, st);

    try {
      const res = await doFetch(ROTATE_COOKIES_URL, {
        method: 'POST',
        redirect: 'follow',
        headers: {
          Cookie: auth.accountsCookieHeader || auth.cookieHeader,
          'Content-Type': 'application/json',
          Origin: 'https://accounts.google.com',
          'User-Agent': DEFAULT_USER_AGENT,
        },
        body: ROTATE_COOKIES_BODY,
      }, 15_000);
      if (!res.ok) return false;

      const rotated = extractSetCookiePairs(res.headers);
      if (!rotated.length) return false;
      applyUpdatedCookies(rotated, '.google.com');

      if (typeof onCookiesRotated === 'function') {
        try {
          await onCookiesRotated(JSON.stringify({ cookies: auth.rawEntries }));
        } catch {
          // non-fatal persistence failure
        }
      }
      return true;
    } catch {
      return false;
    }
  }

  function buildMissingCsrfMessage({ finalUrl, status, html, sawRedirectHost }) {
    const target = sawRedirectHost || finalUrl || origin;
    if (isUnsupportedLocationUrl(target)) {
      return (
        'Google returned ?location=unsupported from this server IP (common on cloud/datacenter hosts). ' +
        'Download the updated Auto-Sync extension so your browser sends the live SNlM0e token directly.'
      );
    }
    let hostLabel = '';
    let pathLabel = '';
    try {
      const u = new URL(target);
      hostLabel = u.hostname;
      pathLabel = u.pathname;
    } catch {
      hostLabel = 'unknown';
    }
    const title = extractPageTitle(html);
    const missing = [];
    if (!auth.hasPsidts) missing.push('__Secure-1PSIDTS');
    if (!auth.hasOsid) missing.push('OSID');
    const detailParts = [
      `HTTP ${status || 'unknown'}`,
      `host=${hostLabel}${pathLabel && pathLabel !== '/' ? pathLabel : ''}`,
      title ? `title="${title}"` : '',
      `cookies=${auth.cookieNames.length}`,
      missing.length ? `missing=${missing.join(',')}` : 'has_osid_and_psidts=true',
    ].filter(Boolean);
    return (
      `Could not extract SNlM0e CSRF token from Notebook HTML (${detailParts.join(', ')}). ` +
      'Make sure notebook.google.com (or notebooklm.google.com) is signed in and update the Auto-Sync extension to sync the live browser token.'
    );
  }

  async function fetchTokens({ forceRefresh = false } = {}) {
    const cached = tokenCache.get(auth.fingerprint);
    if (!forceRefresh && cached && Date.now() - cached.fetchedAt < TOKEN_TTL_MS) {
      return cached;
    }

    // Only proactively rotate before GET / when the freshness cookie is missing.
    // Freshly synced browser cookies already carry __Secure-1PSIDTS and should be tried first.
    if (!auth.hasPsidts) {
      await rotateCookies({ force: false });
    }

    const candidates = [`${origin}/`, `${origin}/?authuser=0`];
    let lastAttempt = { res: null, finalUrl: `${origin}/`, html: '', sawRedirectHost: '' };

    for (let idx = 0; idx < candidates.length; idx += 1) {
      const { res, finalUrl, sawRedirectHost } = await fetchPageWithManualRedirects(candidates[idx]);
      if (!res) continue;

      const isRedirectedAuth = isAuthRedirectUrl(finalUrl) || isUnsupportedLocationUrl(finalUrl);
      if (isRedirectedAuth) {
        lastAttempt = { res, finalUrl, html: '', sawRedirectHost };
        break;
      }
      if (!res.ok) {
        lastAttempt = { res, finalUrl, html: '', sawRedirectHost };
        continue;
      }

      const html = await res.text();
      const csrfToken = extractWizField(html, 'SNlM0e');
      if (csrfToken) {
        const sessionId = extractWizField(html, 'FdrFJe') || '';
        const buildLabel = extractWizField(html, 'cfb2h') || DEFAULT_BL;
        const tokens = { csrfToken, sessionId, buildLabel, fetchedAt: Date.now() };
        tokenCache.set(auth.fingerprint, tokens);
        return tokens;
      }
      lastAttempt = { res, finalUrl, html, sawRedirectHost };
    }

    // One automatic recovery attempt via RotateCookies if redirected or missing SNlM0e
    if (autoRotate) {
      const healed = await rotateCookies({ force: true });
      if (healed) {
        const retry = await fetchPageWithManualRedirects(`${origin}/`);
        const retryBlocked = isAuthRedirectUrl(retry.finalUrl) || isUnsupportedLocationUrl(retry.finalUrl);
        if (retry.res && retry.res.ok && !retryBlocked) {
          const html = await retry.res.text();
          const csrfToken = extractWizField(html, 'SNlM0e');
          if (csrfToken) {
            const sessionId = extractWizField(html, 'FdrFJe') || '';
            const buildLabel = extractWizField(html, 'cfb2h') || DEFAULT_BL;
            const tokens = { csrfToken, sessionId, buildLabel, fetchedAt: Date.now() };
            tokenCache.set(auth.fingerprint, tokens);
            return tokens;
          }
          lastAttempt = { res: retry.res, finalUrl: retry.finalUrl, html, sawRedirectHost: retry.sawRedirectHost };
        } else if (retry.res) {
          lastAttempt = { res: retry.res, finalUrl: retry.finalUrl, html: '', sawRedirectHost: retry.sawRedirectHost };
        }
      }
    }

    // If the browser extension supplied live tokens from the user's own IP, verify & use them
    // when the server's HTML fetch is blocked (e.g. ?location=unsupported on datacenter IPs).
    if (validatedSeed && !forceRefresh) {
      tokenCache.set(auth.fingerprint, validatedSeed);
      return validatedSeed;
    }

    tokenCache.delete(auth.fingerprint);
    if (isAuthRedirectUrl(lastAttempt.finalUrl)) {
      let targetLabel = 'accounts.google.com';
      try {
        const u = new URL(lastAttempt.sawRedirectHost || lastAttempt.finalUrl);
        targetLabel = `${u.hostname}${u.pathname && u.pathname !== '/' ? u.pathname : ''}`;
      } catch {
        // keep default
      }
      const flags = [
        `from=${host}`,
        `to=${targetLabel}`,
        `http=${lastAttempt.res?.status || 0}`,
        `cookies=${auth.cookieNames.length}`,
        `osid=${auth.hasOsid ? 'yes' : 'no'}`,
        `psidts=${auth.hasPsidts ? 'yes' : 'no'}`,
        `lsid=${auth.hasLsid ? 'yes' : 'no'}`,
        `seed=${validatedSeed ? 'yes' : 'no'}`,
      ];
      throw new NotebookLmAuthError(
        `Google redirected to sign-in (${flags.join(', ')}). Update/reload the Auto-Sync extension on notebook.google.com and click Sync Now.`
      );
    }
    if (lastAttempt.res && !lastAttempt.res.ok && !isUnsupportedLocationUrl(lastAttempt.finalUrl)) {
      throw new Error(`Notebook homepage returned HTTP ${lastAttempt.res.status} on ${host}.`);
    }
    throw new NotebookLmAuthError(
      buildMissingCsrfMessage({
        finalUrl: lastAttempt.finalUrl,
        status: lastAttempt.res?.status,
        html: lastAttempt.html,
        sawRedirectHost: lastAttempt.sawRedirectHost,
      })
    );
  }

  async function callRpc(rpcId, params, { sourcePath = '/', allowNull = false, _retried = false } = {}) {
    const tokens = await fetchTokens();
    const qs = new URLSearchParams({
      rpcids: rpcId,
      'source-path': sourcePath,
      bl: tokens.buildLabel || DEFAULT_BL,
      hl: language,
      _reqid: nextReqId(),
      rt: 'c',
    });
    if (tokens.sessionId) qs.set('f.sid', tokens.sessionId);

    const rpcEnvelope = JSON.stringify([[[rpcId, JSON.stringify(params), null, 'generic']]]);
    const bodyParts = [`f.req=${encodeURIComponent(rpcEnvelope)}`];
    if (tokens.csrfToken) bodyParts.push(`at=${encodeURIComponent(tokens.csrfToken)}`);
    const body = `${bodyParts.join('&')}&`;

    const res = await doFetch(`${origin}/_/LabsTailwindUi/data/batchexecute?${qs.toString()}`, {
      method: 'POST',
      redirect: 'follow',
      headers: {
        Cookie: auth.cookieHeader,
        'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
        Origin: origin,
        Referer: `${origin}${sourcePath}`,
        'User-Agent': DEFAULT_USER_AGENT,
        'X-Same-Domain': '1',
      },
      body,
    });

    if (isAuthRedirectUrl(res.url) || res.status === 401 || res.status === 403) {
      if (!_retried) {
        tokenCache.delete(auth.fingerprint);
        await fetchTokens({ forceRefresh: true });
        return callRpc(rpcId, params, { sourcePath, allowNull, _retried: true });
      }
      throw new NotebookLmAuthError(
        `NotebookLM rejected RPC ${rpcId} (${res.status}) — refresh NOTEBOOKLM_AUTH_JSON.`
      );
    }
    if (!res.ok) {
      throw new NotebookLmRpcError(`NotebookLM HTTP ${res.status} on ${rpcId}.`, { code: res.status, rpcId });
    }

    const rawText = await res.text();
    const chunks = parseChunkedResponse(rawText);
    try {
      return extractRpcResult(chunks, rpcId, { allowNull });
    } catch (err) {
      if (err instanceof NotebookLmAuthError && !_retried) {
        tokenCache.delete(auth.fingerprint);
        await fetchTokens({ forceRefresh: true });
        return callRpc(rpcId, params, { sourcePath, allowNull, _retried: true });
      }
      throw err;
    }
  }

  return {
    rotateCookies,
    async healthCheck() {
      const tokens = await fetchTokens();
      return {
        ok: true,
        authOk: true,
        runtime: 'notebooklm-js',
        baseUrl: origin,
        hasBuildLabel: Boolean(tokens.buildLabel),
        cookieCount: auth.cookieNames.length,
        hasPsidts: auth.hasPsidts,
        hasOsid: auth.hasOsid,
      };
    },

    async listNotebooks() {
      const result = await callRpc(RPC_IDS.LIST_NOTEBOOKS, [null, 1, null, [2]], { allowNull: true });
      if (!Array.isArray(result)) return { notebooks: [] };
      const rows = Array.isArray(result[0]) && (result[0].length === 0 || Array.isArray(result[0][0]))
        ? result[0]
        : result;
      const notebooks = rows.map(decodeNotebookSummary).filter(Boolean).map(({ sources, ...rest }) => rest);
      return { notebooks };
    },

    async getNotebook(notebookId) {
      const result = await callRpc(
        RPC_IDS.GET_NOTEBOOK,
        [notebookId, null, templateBlock(), null, 0],
        { sourcePath: `/notebook/${encodeURIComponent(notebookId)}` }
      );
      const nbRow = Array.isArray(result) && Array.isArray(result[0]) ? result[0] : result;
      const decoded = decodeNotebookSummary(nbRow);
      if (!decoded) {
        throw new Error(`Notebook ${notebookId} was not found or returned an unexpected shape.`);
      }
      return decoded;
    },

    async getSourceFulltext(notebookId, sourceId) {
      const result = await callRpc(
        RPC_IDS.GET_SOURCE,
        [[sourceId], [2], [2]],
        { sourcePath: `/notebook/${encodeURIComponent(notebookId)}`, allowNull: true }
      );
      if (!Array.isArray(result)) {
        throw new Error(`Source ${sourceId} not found in notebook ${notebookId}.`);
      }
      const descriptor = Array.isArray(result[0]) ? result[0] : null;
      const title = descriptor && typeof descriptor[1] === 'string' ? descriptor[1] : sourceId;
      const meta = descriptor && Array.isArray(descriptor[2]) ? descriptor[2] : null;
      const typeCode = meta && Number.isInteger(meta[4]) ? meta[4] : null;
      const textParts = [];
      collectStrings(result[3], textParts, 0);
      const text = textParts.join('\n').replace(/\n{3,}/g, '\n\n').trim();
      return {
        notebookId,
        sourceId,
        title,
        type: SOURCE_TYPE_NAMES[typeCode] || 'text',
        charCount: text.length,
        text,
      };
    },

    async createNotebook(title) {
      const result = await callRpc(
        RPC_IDS.CREATE_NOTEBOOK,
        [String(title || '').trim(), null, null, templateBlock()]
      );
      const decoded = decodeNotebookSummary(Array.isArray(result) && Array.isArray(result[0]) ? result[0] : result);
      return decoded || { id: '', title: String(title || '').trim(), sourceCount: 0, sources: [] };
    },

    async addSourceUrl(notebookId, url) {
      const cleanUrl = String(url || '').trim();
      const isYoutube = Boolean(extractYouTubeVideoId(cleanUrl));
      const spec = isYoutube
        ? [null, null, null, null, null, null, null, [cleanUrl], null, null, 1]
        : [null, null, [cleanUrl], null, null, null, null, null, null, null, 1];
      const result = await callRpc(
        RPC_IDS.ADD_SOURCE,
        [[spec], notebookId, templateBlock()],
        { sourcePath: `/notebook/${encodeURIComponent(notebookId)}` }
      );
      const decoded = decodeSourceEntry(result);
      return decoded || { id: '', title: cleanUrl, type: isYoutube ? 'youtube' : 'web', url: cleanUrl, status: 'processing' };
    },

    async addSourceText(notebookId, title, text) {
      const spec = [null, [String(title || 'Note'), String(text || '')], null, 2, null, null, null, null, null, null, 1];
      const result = await callRpc(
        RPC_IDS.ADD_SOURCE,
        [[spec], notebookId, templateBlock()],
        { sourcePath: `/notebook/${encodeURIComponent(notebookId)}` }
      );
      const decoded = decodeSourceEntry(result);
      return decoded || { id: '', title: String(title || 'Note'), type: 'text', status: 'processing' };
    },

    async addSourceDrive(notebookId, fileId, title, mimeType = 'application/vnd.google-apps.document') {
      const spec = [
        [String(fileId), String(mimeType), 1, String(title || fileId)],
        null, null, null, null, null, null, null, null, null,
        1,
      ];
      const result = await callRpc(
        RPC_IDS.ADD_SOURCE,
        [[spec], notebookId, [2], [1, null, null, null, null, null, null, null, null, null, [1]]],
        { sourcePath: `/notebook/${encodeURIComponent(notebookId)}` }
      );
      const decoded = decodeSourceEntry(result);
      if (!decoded) {
        throw new Error('Drive source import returned no source entry (account mismatch or unsupported Drive MIME type).');
      }
      return decoded;
    },

    async uploadSourceFile(notebookId, filename, mimeType, bytes) {
      const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
      const cleanName = String(filename || 'document.pdf').replace(/[\\/]/g, '_');
      const contentType = String(mimeType || 'application/octet-stream');

      // Step 1: Register file source row
      const regResult = await callRpc(
        RPC_IDS.ADD_SOURCE_FILE,
        [[[cleanName]], notebookId, templateBlock()],
        { sourcePath: `/notebook/${encodeURIComponent(notebookId)}` }
      );
      const decoded = decodeSourceEntry(regResult);
      const sourceId = decoded?.id || '';
      if (!sourceId) {
        throw new Error('NotebookLM did not return a sourceId when registering the file upload.');
      }

      // Step 2: Start Scotty resumable upload session
      const startRes = await doFetch(`${origin}/upload/_/?authuser=0`, {
        method: 'POST',
        headers: {
          Cookie: auth.cookieHeader,
          Accept: '*/*',
          'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
          Origin: origin,
          Referer: `${origin}/`,
          'User-Agent': DEFAULT_USER_AGENT,
          'x-goog-authuser': '0',
          'x-goog-upload-command': 'start',
          'x-goog-upload-header-content-length': String(data.byteLength),
          'x-goog-upload-header-content-type': contentType,
          'x-goog-upload-protocol': 'resumable',
        },
        body: JSON.stringify({
          PROJECT_ID: notebookId,
          SOURCE_NAME: cleanName,
          SOURCE_ID: sourceId,
        }),
      }, 30_000);

      if (!startRes.ok) {
        throw new Error(`NotebookLM upload start failed (HTTP ${startRes.status}).`);
      }
      const uploadUrl = startRes.headers.get('x-goog-upload-url');
      if (!uploadUrl || !isTrustedMediaUrl(uploadUrl, origin)) {
        throw new Error('NotebookLM did not return a valid resumable upload URL.');
      }

      // Step 3: Stream raw bytes & finalize
      const uploadRes = await doFetch(uploadUrl, {
        method: 'POST',
        headers: {
          Cookie: auth.cookieHeader,
          Accept: '*/*',
          'Content-Type': contentType,
          Origin: origin,
          Referer: `${origin}/`,
          'User-Agent': DEFAULT_USER_AGENT,
          'x-goog-authuser': '0',
          'x-goog-upload-command': 'upload, finalize',
          'x-goog-upload-offset': '0',
        },
        body: data,
      }, 90_000);

      if (!uploadRes.ok) {
        throw new Error(`NotebookLM file upload finalize failed (HTTP ${uploadRes.status}).`);
      }

      return {
        id: sourceId,
        title: cleanName,
        type: 'file',
        status: 'processing',
        bytesUploaded: data.byteLength,
      };
    },

    async askNotebook(notebookId, question, { sourceIds = null, conversationId = null, _retried = false } = {}) {
      let resolvedSourceIds = Array.isArray(sourceIds) && sourceIds.length ? sourceIds : null;
      if (!resolvedSourceIds) {
        const nb = await this.getNotebook(notebookId);
        resolvedSourceIds = (nb.sources || []).map((s) => s.id).filter(Boolean);
      }

      const tokens = await fetchTokens();
      const qs = new URLSearchParams({
        bl: tokens.buildLabel || DEFAULT_BL,
        hl: language,
        _reqid: nextReqId(),
        rt: 'c',
      });
      if (tokens.sessionId) qs.set('f.sid', tokens.sessionId);

      const params = [
        nestSourceIds(resolvedSourceIds, 2),
        String(question || '').trim(),
        null,
        [2, null, [1], [1]],
        conversationId || null,
        null,
        null,
        notebookId,
        1,
      ];
      const fReq = JSON.stringify([null, JSON.stringify(params)]);
      const parts = [`f.req=${encodeURIComponent(fReq)}`];
      if (tokens.csrfToken) parts.push(`at=${encodeURIComponent(tokens.csrfToken)}`);

      const endpoint =
        `${origin}/_/LabsTailwindUi/data/` +
        `google.internal.labs.tailwind.orchestration.v1.LabsTailwindOrchestrationService/` +
        `GenerateFreeFormStreamed?${qs.toString()}`;

      const res = await doFetch(endpoint, {
        method: 'POST',
        redirect: 'follow',
        headers: {
          Cookie: auth.cookieHeader,
          'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
          Origin: origin,
          Referer: `${origin}/notebook/${encodeURIComponent(notebookId)}`,
          'User-Agent': DEFAULT_USER_AGENT,
          'X-Same-Domain': '1',
        },
        body: `${parts.join('&')}&`,
      }, 60_000);

      if (isAuthRedirectUrl(res.url) || res.status === 401 || res.status === 403) {
        if (!_retried) {
          tokenCache.delete(auth.fingerprint);
          await fetchTokens({ forceRefresh: true });
          return this.askNotebook(notebookId, question, { sourceIds: resolvedSourceIds, conversationId, _retried: true });
        }
        throw new NotebookLmAuthError('NotebookLM session expired during ask_notebook.');
      }
      if (!res.ok) {
        throw new NotebookLmRpcError(`NotebookLM chat returned HTTP ${res.status}.`, { code: res.status });
      }
      const rawText = await res.text();
      return {
        notebookId,
        ...parseStreamingChatResponse(rawText),
      };
    },

    async listArtifacts(notebookId) {
      const result = await callRpc(
        RPC_IDS.LIST_ARTIFACTS,
        [[2], notebookId, 'NOT artifact.status = "ARTIFACT_STATUS_SUGGESTED"'],
        { sourcePath: `/notebook/${encodeURIComponent(notebookId)}`, allowNull: true }
      );
      const rows = unwrapArtifactRows(result);
      return {
        artifacts: rows.map(decodeArtifactRow).filter(Boolean),
      };
    },

    async generateAudioOverview(
      notebookId,
      { sourceIds = null, format = 'deep_dive', length = 'default', instructions = '', language: lang = language } = {}
    ) {
      let resolvedSourceIds = Array.isArray(sourceIds) && sourceIds.length ? sourceIds : null;
      if (!resolvedSourceIds) {
        const nb = await this.getNotebook(notebookId);
        resolvedSourceIds = (nb.sources || []).map((s) => s.id).filter(Boolean);
      }
      const formatCode = AUDIO_FORMAT_CODES[String(format).toLowerCase()] || AUDIO_FORMAT_CODES.deep_dive;
      const lengthCode = AUDIO_LENGTH_CODES[String(length).toLowerCase()] || AUDIO_LENGTH_CODES.default;
      const clientOptions = [
        2,
        null,
        null,
        [1, null, null, null, null, null, null, null, null, null, [1]],
        [[1, 4, 8, 2, 3, 6]],
      ];
      const config = [
        null,
        [
          String(instructions || '').slice(0, 1000) || null,
          lengthCode,
          null,
          nestSourceIds(resolvedSourceIds, 1),
          lang || 'en',
          null,
          formatCode,
        ],
      ];
      const descriptor = [null, null, 1, nestSourceIds(resolvedSourceIds, 2), null, null, config];
      const result = await callRpc(
        RPC_IDS.CREATE_ARTIFACT,
        [clientOptions, notebookId, descriptor],
        { sourcePath: `/notebook/${encodeURIComponent(notebookId)}`, allowNull: true }
      );
      const artifactRow = Array.isArray(result) && Array.isArray(result[0]) ? result[0] : result;
      const decoded = decodeArtifactRow(artifactRow);
      return {
        taskId: decoded?.id || '',
        status: decoded?.status || 'pending',
        type: 'audio',
        format,
        length,
      };
    },

    async downloadArtifact(notebookId, artifactId) {
      const { artifacts } = await this.listArtifacts(notebookId);
      const target = artifacts.find((a) => a.id === artifactId);
      if (!target) {
        throw new Error(`Artifact ${artifactId} not found in notebook ${notebookId}.`);
      }
      const media = (target.mediaUrls || [])[0];
      if (!media?.url) {
        throw new Error(`Artifact ${artifactId} is not ready for download yet (status: ${target.status}).`);
      }
      if (!isTrustedMediaUrl(media.url, origin)) {
        throw new Error('Artifact media URL points to an untrusted host.');
      }

      const res = await doFetch(media.url, {
        method: 'GET',
        redirect: 'follow',
        headers: {
          Cookie: auth.cookieHeader,
          'User-Agent': DEFAULT_USER_AGENT,
        },
      }, 90_000);

      if (isAuthRedirectUrl(res.url) || res.status === 401 || res.status === 403) {
        throw new NotebookLmAuthError('NotebookLM cookies expired while downloading audio artifact.');
      }
      if (!res.ok) {
        throw new Error(`Audio download failed (HTTP ${res.status}).`);
      }

      const safeFilename = String(target.title || `audio-${artifactId}`)
        .replace(/[^a-zA-Z0-9._-]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 64) || `audio-${artifactId}`;

      const headers = new Headers();
      headers.set('content-type', res.headers.get('content-type') || media.mimeType || 'audio/mp4');
      headers.set('content-disposition', `attachment; filename="${safeFilename}.m4a"`);
      headers.set('cache-control', 'private, max-age=300');
      const len = res.headers.get('content-length');
      if (len) headers.set('content-length', len);
      return new Response(res.body, { status: 200, headers });
    },
  };
}
