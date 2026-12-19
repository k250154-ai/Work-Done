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

const DEFAULT_BASE_URL = 'https://notebooklm.google.com';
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

function cookieDomainPriority(domain, targetHost) {
  const d = String(domain || '').toLowerCase();
  const h = String(targetHost || 'notebooklm.google.com').toLowerCase();
  if (!d) return 1;
  const clean = d.startsWith('.') ? d.slice(1) : d;
  if (clean === h) return d.startsWith('.') ? 4 : 5;
  if (h.endsWith(`.${clean}`)) {
    if (clean === 'google.com') return 2;
    return 3;
  }
  if (clean === 'accounts.google.com') return 0; // not routed to app host
  return 0;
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
    const first = String(line || '').split(';')[0];
    const eq = first.indexOf('=');
    if (eq <= 0) continue;
    const name = first.slice(0, eq).trim();
    const value = first.slice(eq + 1).trim();
    if (name && value) out.push({ name, value });
  }
  return out;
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
    if (!k || value === undefined || value === null) return;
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
        const appPrio = cookieDomainPriority(c.domain, targetHost);
        const accPrio = cookieDomainPriority(c.domain, 'accounts.google.com');
        if (appPrio > 0) setMap(jar, c.name, c.value, appPrio);
        if (accPrio > 0) setMap(accountsJar, c.name, c.value, accPrio);
        if (appPrio > 0 || accPrio > 0) rawEntries.push({ ...c });
      }
    } else if (parsed && typeof parsed === 'object') {
      for (const [k, v] of Object.entries(parsed)) {
        if (typeof v === 'string' || typeof v === 'number') {
          setMap(jar, k, v, 2);
          setMap(accountsJar, k, v, 2);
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
      setMap(jar, k, v, 2);
      setMap(accountsJar, k, v, 2);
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

  const formatJar = (map) =>
    Array.from(map.entries())
      .map(([k, { value }]) => `${k}=${value}`)
      .join('; ');

  const cookieHeader = formatJar(jar);
  return {
    jar,
    accountsJar,
    rawEntries,
    cookieHeader,
    accountsCookieHeader: formatJar(accountsJar),
    cookieNames: Array.from(jar.keys()),
    hasPsidts: jar.has('__Secure-1PSIDTS') || jar.has('__Secure-3PSIDTS'),
    fingerprint: fastHash(cookieHeader),
  };
}

function isAuthRedirectUrl(urlStr) {
  if (!urlStr) return false;
  try {
    const parsed = new URL(urlStr);
    const host = parsed.hostname.toLowerCase();
    return host === 'accounts.google.com' || parsed.pathname.toLowerCase().includes('/servicelogin');
  } catch {
    return false;
  }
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
  const patterns = [
    new RegExp(`"${escaped}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"`),
    new RegExp(`'${escaped}'\\s*:\\s*'((?:[^'\\\\]|\\\\.)*)'`),
    new RegExp(`&quot;${escaped}&quot;\\s*:\\s*&quot;((?:(?!&quot;).)*)&quot;`),
  ];
  for (const re of patterns) {
    const m = re.exec(String(html || ''));
    if (m) return m[1];
  }
  return null;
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
} = {}) {
  const origin = normalizeBaseUrl(baseUrl);
  const host = new URL(origin).hostname;
  const auth = parseNotebookLmAuth(authJson, host);
  let reqCounter = 100000 + Math.floor(Math.random() * 800000);

  // Apply any previously rotated freshness cookies (e.g., __Secure-1PSIDTS) in memory
  const savedRotate = rotateState.get(auth.fingerprint);
  if (savedRotate?.updatedCookies?.size) {
    for (const [k, v] of savedRotate.updatedCookies.entries()) {
      auth.jar.set(k, { value: v, priority: 5 });
      auth.accountsJar.set(k, { value: v, priority: 5 });
    }
    auth.cookieHeader = Array.from(auth.jar.entries())
      .map(([k, { value }]) => `${k}=${value}`)
      .join('; ');
    auth.accountsCookieHeader = Array.from(auth.accountsJar.entries())
      .map(([k, { value }]) => `${k}=${value}`)
      .join('; ');
    auth.hasPsidts = auth.jar.has('__Secure-1PSIDTS') || auth.jar.has('__Secure-3PSIDTS');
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

      for (const { name, value } of rotated) {
        st.updatedCookies.set(name, value);
        auth.jar.set(name, { value, priority: 5 });
        auth.accountsJar.set(name, { value, priority: 5 });
        const existing = auth.rawEntries.find((e) => e.name === name && (!e.domain || String(e.domain).includes('google.com')));
        if (existing) {
          existing.value = value;
          existing.expires = -1;
        } else {
          auth.rawEntries.push({
            name,
            value,
            domain: '.google.com',
            path: '/',
            secure: true,
            httpOnly: true,
            expires: -1,
          });
        }
      }
      auth.cookieHeader = Array.from(auth.jar.entries())
        .map(([k, { value }]) => `${k}=${value}`)
        .join('; ');
      auth.accountsCookieHeader = Array.from(auth.accountsJar.entries())
        .map(([k, { value }]) => `${k}=${value}`)
        .join('; ');
      auth.hasPsidts = auth.jar.has('__Secure-1PSIDTS') || auth.jar.has('__Secure-3PSIDTS');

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

  async function fetchTokens({ forceRefresh = false } = {}) {
    const cached = tokenCache.get(auth.fingerprint);
    if (!forceRefresh && cached && Date.now() - cached.fetchedAt < TOKEN_TTL_MS) {
      return cached;
    }

    // Proactively keep __Secure-1PSIDTS fresh via Google's RotateCookies endpoint
    if (!auth.hasPsidts || forceRefresh) {
      await rotateCookies({ force: false });
    } else {
      await rotateCookies({ force: false });
    }

    let res = await doFetch(`${origin}/`, {
      method: 'GET',
      redirect: 'follow',
      headers: {
        Cookie: auth.cookieHeader,
        'User-Agent': DEFAULT_USER_AGENT,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': `${language},en;q=0.9`,
      },
    }, 25_000);

    // One automatic recovery attempt via RotateCookies if redirected to login
    if (isAuthRedirectUrl(res.url) && autoRotate) {
      const healed = await rotateCookies({ force: true });
      if (healed) {
        res = await doFetch(`${origin}/`, {
          method: 'GET',
          redirect: 'follow',
          headers: {
            Cookie: auth.cookieHeader,
            'User-Agent': DEFAULT_USER_AGENT,
            Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
            'Accept-Language': `${language},en;q=0.9`,
          },
        }, 25_000);
      }
    }

    if (isAuthRedirectUrl(res.url)) {
      tokenCache.delete(auth.fingerprint);
      throw new NotebookLmAuthError(
        'Google redirected to sign-in — open NotebookLM in your browser with Auto-Sync enabled (or refresh NOTEBOOKLM_AUTH_JSON).'
      );
    }
    if (!res.ok) {
      throw new Error(`NotebookLM homepage returned HTTP ${res.status}.`);
    }

    const html = await res.text();
    const csrfToken = extractWizField(html, 'SNlM0e');
    if (!csrfToken) {
      tokenCache.delete(auth.fingerprint);
      throw new NotebookLmAuthError(
        'Could not extract SNlM0e CSRF token from NotebookLM HTML — cookies may be expired.'
      );
    }
    const sessionId = extractWizField(html, 'FdrFJe') || '';
    const buildLabel = extractWizField(html, 'cfb2h') || DEFAULT_BL;

    const tokens = { csrfToken, sessionId, buildLabel, fetchedAt: Date.now() };
    tokenCache.set(auth.fingerprint, tokens);
    return tokens;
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
        hasBuildLabel: Boolean(tokens.buildLabel),
        cookieCount: auth.cookieNames.length,
        hasPsidts: auth.hasPsidts,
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
