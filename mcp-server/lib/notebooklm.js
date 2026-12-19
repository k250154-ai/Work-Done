import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { classroomCache, mapPool } from './cache.js';
import { getDriveFileMeta, getDriveFileRawBytes } from './classroom.js';
import {
  clearNotebookLmTokenCache,
  createNotebookLmJsClient,
  detectNotebookBaseUrlCandidates,
  NotebookLmAuthError,
} from './notebooklm-js.js';
import { getEnv, getNotebookLmServiceBinding, isCloudflareRuntime } from './runtime.js';
import { store } from './store.js';

export { clearNotebookLmTokenCache };

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const LOCAL_RUNNER_PATH = path.resolve(__dirname, '..', 'notebooklm-bridge', 'runner.py');

const CACHE_TTL = {
  notebooksFresh: 2 * 60_000,
  notebooksStale: 10 * 60_000,
  notebookFresh: 90_000,
  notebookStale: 10 * 60_000,
  sourceFresh: 10 * 60_000,
  sourceStale: 30 * 60_000,
};

function stripEmpty(obj) {
  if (Array.isArray(obj)) return obj.map(stripEmpty);
  if (obj && typeof obj === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(obj)) {
      if (v === undefined || v === null || v === '') continue;
      if (Array.isArray(v) && v.length === 0) continue;
      out[k] = stripEmpty(v);
    }
    return out;
  }
  return obj;
}

function makeSnippet(text, terms) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  const lower = clean.toLowerCase();
  let idx = -1;
  for (const t of terms) {
    const pos = lower.indexOf(t);
    if (pos !== -1 && (idx === -1 || pos < idx)) idx = pos;
  }
  if (idx === -1) return clean.slice(0, 180);
  const start = Math.max(0, idx - 60);
  const end = Math.min(clean.length, start + 220);
  return `${start > 0 ? '...' : ''}${clean.slice(start, end)}${end < clean.length ? '...' : ''}`;
}

function ensureConfiguredError(cfg) {
  if (cfg.transport === 'none') {
    return new Error(
      'NotebookLM is not configured yet. Open the NotebookLM setup panel in the ClassSync Console and paste NOTEBOOKLM_AUTH_JSON (Playwright storage_state.json) — works natively on Vercel, Cloudflare Workers, and Node.js with no Python bridge required.'
    );
  }
  return null;
}

async function dispatchJsClient(routePath, { method = 'GET', body = null, rawResponse = false, seedTokens = null, baseUrlOverride = '' } = {}, cfg) {
  const baseUrl =
    baseUrlOverride ||
    cfg.baseUrl ||
    getEnv('NOTEBOOKLM_BASE_URL') ||
    detectNotebookBaseUrlCandidates(cfg.authJson, { seedOrigin: seedTokens?.origin || '' })[0] ||
    'https://notebook.google.com';
  const client = createNotebookLmJsClient({
    authJson: cfg.authJson,
    baseUrl,
    seedTokens,
    onCookiesRotated: cfg.isOverride
      ? null
      : async (updatedAuthJson) => {
          await store.saveNotebookLmConfig({ authJson: updatedAuthJson });
          await store.updateNotebookLmHealth({ lastRotatedAt: Date.now() });
        },
  });
  const upperMethod = method.toUpperCase();

  try {
    if (upperMethod === 'GET' && routePath === '/health') {
      return await client.healthCheck();
    }
    if (upperMethod === 'GET' && routePath === '/notebooks') {
      return await client.listNotebooks();
    }
    if (upperMethod === 'POST' && routePath === '/notebooks') {
      return await client.createNotebook(body?.title || '');
    }

    const dlMatch = /^\/notebooks\/([^/]+)\/artifacts\/([^/]+)\/download$/.exec(routePath);
    if (dlMatch && upperMethod === 'GET') {
      const resp = await client.downloadArtifact(decodeURIComponent(dlMatch[1]), decodeURIComponent(dlMatch[2]));
      return rawResponse ? resp : resp;
    }

    const ftMatch = /^\/notebooks\/([^/]+)\/sources\/([^/]+)\/fulltext$/.exec(routePath);
    if (ftMatch && upperMethod === 'GET') {
      return await client.getSourceFulltext(decodeURIComponent(ftMatch[1]), decodeURIComponent(ftMatch[2]));
    }

    const driveMatch = /^\/notebooks\/([^/]+)\/sources\/drive$/.exec(routePath);
    if (driveMatch && upperMethod === 'POST') {
      return await client.addSourceDrive(
        decodeURIComponent(driveMatch[1]),
        body?.fileId,
        body?.title,
        body?.mimeType
      );
    }

    const uploadMatch = /^\/notebooks\/([^/]+)\/sources\/upload$/.exec(routePath);
    if (uploadMatch && upperMethod === 'POST') {
      const bytes = Buffer.from(String(body?.contentBase64 || ''), 'base64');
      return await client.uploadSourceFile(
        decodeURIComponent(uploadMatch[1]),
        body?.filename || body?.title || 'document.pdf',
        body?.mimeType || 'application/octet-stream',
        bytes
      );
    }

    const subMatch = /^\/notebooks\/([^/]+)\/(sources|ask|artifacts|audio)$/.exec(routePath);
    if (subMatch) {
      const nbId = decodeURIComponent(subMatch[1]);
      const sub = subMatch[2];
      if (sub === 'sources' && upperMethod === 'POST') {
        if (body?.kind === 'text') {
          return await client.addSourceText(nbId, body?.title || 'Note', body?.text || '');
        }
        return await client.addSourceUrl(nbId, body?.url || '');
      }
      if (sub === 'ask' && upperMethod === 'POST') {
        return await client.askNotebook(nbId, body?.question || '', {
          conversationId: body?.conversationId || null,
        });
      }
      if (sub === 'artifacts' && upperMethod === 'GET') {
        return await client.listArtifacts(nbId);
      }
      if (sub === 'audio' && upperMethod === 'POST') {
        return await client.generateAudioOverview(nbId, {
          format: body?.format || 'deep_dive',
          length: body?.length || 'default',
          instructions: body?.instructions || '',
          language: body?.language || 'en',
        });
      }
    }

    const nbMatch = /^\/notebooks\/([^/]+)$/.exec(routePath);
    if (nbMatch && upperMethod === 'GET') {
      return await client.getNotebook(decodeURIComponent(nbMatch[1]));
    }

    throw new Error(`Unsupported NotebookLM JS operation: ${upperMethod} ${routePath}`);
  } catch (err) {
    if (!cfg.isOverride && (err instanceof NotebookLmAuthError || err?.status === 401 || err?.status === 403)) {
      void store.updateNotebookLmHealth({ status: 'auth_expired' });
    }
    throw err;
  }
}

function validateBridgeUrl(rawUrl) {
  const parsed = new URL(rawUrl);
  const isLoopback =
    parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1' || parsed.hostname === '::1';
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLoopback)) {
    throw new Error('NOTEBOOKLM_BRIDGE_URL must use https:// (or http://localhost for local dev).');
  }
  return parsed.origin + parsed.pathname.replace(/\/+$/, '');
}

async function callLocalPython(action, payload, cfg) {
  if (isCloudflareRuntime()) {
    throw new Error('Local Python runner is unavailable inside Cloudflare Workers. Bind NOTEBOOKLM_BRIDGE or set NOTEBOOKLM_BRIDGE_URL.');
  }
  if (!existsSync(LOCAL_RUNNER_PATH)) {
    throw new Error('Local notebooklm-py runner script not found.');
  }
  const pythonBin = getEnv('NOTEBOOKLM_PYTHON_BIN', 'python3');
  const env = {
    ...process.env,
    ...(cfg.authJson ? { NOTEBOOKLM_AUTH_JSON: cfg.authJson } : {}),
  };

  return new Promise((resolve, reject) => {
    const child = execFile(
      pythonBin,
      [LOCAL_RUNNER_PATH],
      { env, maxBuffer: 25 * 1024 * 1024, timeout: 90_000 },
      (err, stdout, stderr) => {
        if (err) {
          const msg = String(stderr || stdout || err.message || 'Python runner failed').trim().slice(0, 400);
          reject(new Error(`notebooklm-py local runner error: ${msg}`));
          return;
        }
        try {
          const parsed = JSON.parse(String(stdout || '{}'));
          if (parsed && parsed.error) {
            reject(new Error(String(parsed.error)));
            return;
          }
          resolve(parsed?.data ?? parsed);
        } catch (parseErr) {
          reject(new Error(`Invalid JSON from local notebooklm-py runner: ${parseErr.message}`));
        }
      }
    );
    child.stdin.write(JSON.stringify({ action, payload: payload || {} }));
    child.stdin.end();
  });
}

async function bridgeFetch(routePath, { method = 'GET', body = null, rawResponse = false, timeoutMs = 45_000, authJsonOverride = '', seedTokens = null, baseUrlOverride = '' } = {}) {
  const baseCfg = await store.getEffectiveNotebookLmConfig();
  const cfg = authJsonOverride
    ? { ...baseCfg, transport: 'js', authJson: authJsonOverride, isOverride: true }
    : { ...baseCfg, isOverride: false };
  const notCfgErr = ensureConfiguredError(cfg);
  if (notCfgErr) throw notCfgErr;

  if (cfg.transport === 'js') {
    return dispatchJsClient(routePath, { method, body, rawResponse, seedTokens, baseUrlOverride }, cfg);
  }

  if (cfg.transport === 'local') {
    if (rawResponse) {
      throw new Error('Streaming audio download requires Built-in JS mode or the HTTP bridge.');
    }
    return callLocalPython(`${method} ${routePath}`, body, cfg);
  }

  const headers = {};
  if (cfg.bridgeSecret) {
    headers.authorization = `Bearer ${cfg.bridgeSecret}`;
  }
  if (body !== null) {
    headers['content-type'] = 'application/json';
  }

  const doRequest = async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const reqInit = {
        method,
        headers,
        body: body !== null ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      };
      if (cfg.transport === 'service-binding') {
        const svc = getNotebookLmServiceBinding();
        return await svc.fetch(new Request(`https://notebooklm-bridge.internal${routePath}`, reqInit));
      }
      const base = validateBridgeUrl(cfg.bridgeUrl);
      return await fetch(`${base}${routePath}`, reqInit);
    } finally {
      clearTimeout(timer);
    }
  };

  // Single automatic retry for scale-to-zero Cloudflare Container cold starts
  let res = await doRequest();
  if (res.status === 502 || res.status === 503) {
    await new Promise((r) => setTimeout(r, 450));
    res = await doRequest();
  }

  if (!res.ok) {
    const errText = (await res.text().catch(() => '')).slice(0, 400);
    let parsedErr = '';
    try {
      const j = JSON.parse(errText);
      parsedErr = j.detail || j.error || j.message || '';
    } catch {
      parsedErr = errText;
    }
    if (res.status === 401 || res.status === 403) {
      void store.updateNotebookLmHealth({ status: 'auth_expired' });
      throw new Error(
        `NotebookLM bridge rejected credentials (${res.status}): ${parsedErr || 'check NOTEBOOKLM_BRIDGE_SECRET or refresh NOTEBOOKLM_AUTH_JSON via notebooklm login'}`
      );
    }
    throw new Error(`NotebookLM bridge returned ${res.status}: ${parsedErr || 'unknown error'}`);
  }

  if (rawResponse) return res;
  return res.json();
}

function invalidateNotebookCache(notebookId = '') {
  classroomCache.clear('nlm:notebooks');
  if (notebookId) {
    classroomCache.clear(`nlm:nb:${notebookId}`);
    classroomCache.clear(`nlm:art:${notebookId}`);
    classroomCache.clear(`nlm:src:${notebookId}:`);
  }
}

export async function testNotebookLmConnection({ authJsonOverride = '', seedTokens = null, persistHealth = true } = {}) {
  const cfg = await store.getEffectiveNotebookLmConfig();
  const effectiveAuth = authJsonOverride || cfg.authJson;
  const isJsMode = Boolean(authJsonOverride) || cfg.transport === 'js';

  if (isJsMode) {
    const candidates = detectNotebookBaseUrlCandidates(effectiveAuth, {
      preferredBaseUrl: getEnv('NOTEBOOKLM_BASE_URL') || (authJsonOverride ? '' : cfg.baseUrl),
      seedOrigin: seedTokens?.origin || '',
    });
    let lastError = '';
    const errors = [];
    for (const candidateBase of candidates) {
      try {
        const health = await bridgeFetch('/health', {
          timeoutMs: 20_000,
          authJsonOverride,
          seedTokens,
          baseUrlOverride: candidateBase,
        });
        let notebookCount = null;
        let listError = '';
        try {
          const list = await bridgeFetch('/notebooks', {
            timeoutMs: 25_000,
            authJsonOverride,
            seedTokens,
            baseUrlOverride: candidateBase,
          });
          notebookCount = Array.isArray(list) ? list.length : list?.notebooks?.length ?? null;
        } catch (err) {
          listError = String(err?.message || err);
        }
        const ok = health?.authOk !== false && (!seedTokens || notebookCount !== null);
        if (ok) {
          if (persistHealth) {
            await store.updateNotebookLmHealth({
              status: 'connected',
              baseUrl: candidateBase,
              runtimeLabel: health?.runtime || 'notebooklm-js',
              notebookCount,
            });
          }
          return {
            ok: true,
            status: 'connected',
            baseUrl: candidateBase,
            runtime: health?.runtime || 'notebooklm-js',
            authOk: true,
            notebookCount,
          };
        }
        lastError = listError || `Authentication failed on ${candidateBase}.`;
        errors.push(lastError);
      } catch (err) {
        lastError = String(err?.message || err);
        errors.push(lastError);
      }
    }
    const combinedError = errors[0] || lastError || 'Could not connect to Gemini Notebook.';
    const status = /auth|cookie|401|403|csrf|snlm0e|unsupported|sign-in/i.test(combinedError) ? 'auth_expired' : 'unreachable';
    if (persistHealth) {
      await store.updateNotebookLmHealth({ status });
    }
    return { ok: false, status, error: combinedError };
  }

  try {
    const health = await bridgeFetch('/health', { timeoutMs: 20_000, authJsonOverride, seedTokens });
    let notebookCount = null;
    let listError = '';
    try {
      const list = await listNotebooksData({ bypassCache: true });
      notebookCount = Array.isArray(list) ? list.length : list?.notebooks?.length ?? null;
    } catch (err) {
      listError = String(err?.message || err);
    }
    const status = health?.authOk === false ? 'auth_expired' : 'connected';
    if (persistHealth) {
      await store.updateNotebookLmHealth({
        status,
        runtimeLabel: health?.runtime || 'notebooklm-py',
        notebookCount,
      });
    }
    return {
      ok: status === 'connected',
      status,
      runtime: health?.runtime || 'notebooklm-py',
      authOk: status === 'connected',
      notebookCount,
      ...(status !== 'connected' && listError ? { error: listError } : {}),
    };
  } catch (e) {
    const msg = String(e?.message || e);
    const status = /auth|cookie|401|403|csrf|snlm0e|unsupported/i.test(msg) ? 'auth_expired' : 'unreachable';
    if (persistHealth) {
      await store.updateNotebookLmHealth({ status });
    }
    return { ok: false, status, error: msg };
  }
}

// ---- Read Operations (require read_notebooklm scope) ----
export async function listNotebooksData({ query, compact = false, bypassCache = false } = {}) {
  const all = await classroomCache.getOrFetch(
    'nlm:notebooks',
    async () => {
      const data = await bridgeFetch('/notebooks');
      return Array.isArray(data?.notebooks) ? data.notebooks : Array.isArray(data) ? data : [];
    },
    { ttlMs: CACHE_TTL.notebooksFresh, staleMs: CACHE_TTL.notebooksStale, bypass: bypassCache }
  );

  let list = all;
  if (query && String(query).trim()) {
    const q = String(query).toLowerCase().trim();
    list = all.filter((nb) => `${nb.title || ''} ${nb.id || ''}`.toLowerCase().includes(q));
  }

  return compact
    ? list.map((nb) => stripEmpty({ id: nb.id, title: nb.title, sourceCount: nb.sourceCount ?? nb.source_count }))
    : list;
}

export async function getNotebookData({ notebookId, compact = false, bypassCache = false } = {}) {
  if (!notebookId) throw new Error('notebookId is required');
  const data = await classroomCache.getOrFetch(
    `nlm:nb:${notebookId}`,
    async () => bridgeFetch(`/notebooks/${encodeURIComponent(notebookId)}`),
    { ttlMs: CACHE_TTL.notebookFresh, staleMs: CACHE_TTL.notebookStale, bypass: bypassCache }
  );
  return compact ? stripEmpty(data) : data;
}

export async function readNotebookSourceData({
  notebookId,
  sourceId,
  max_chars = 60000,
  bypassCache = false,
} = {}) {
  if (!notebookId || !sourceId) throw new Error('notebookId and sourceId are required');
  const cacheKey = `nlm:src:${notebookId}:${sourceId}`;
  const raw = await classroomCache.getOrFetch(
    cacheKey,
    async () =>
      bridgeFetch(
        `/notebooks/${encodeURIComponent(notebookId)}/sources/${encodeURIComponent(sourceId)}/fulltext`
      ),
    { ttlMs: CACHE_TTL.sourceFresh, staleMs: CACHE_TTL.sourceStale, bypass: bypassCache }
  );

  const fullText = String(raw?.text ?? raw?.content ?? '');
  const limit = Number.isFinite(max_chars) && max_chars > 0 ? max_chars : 60000;
  const truncated = fullText.length > limit;
  return {
    notebookId,
    sourceId,
    title: raw?.title || sourceId,
    mimeType: raw?.mimeType || raw?.type || 'text/plain',
    charCount: fullText.length,
    truncated,
    text: truncated
      ? `${fullText.slice(0, limit)}\n\n[truncated: showing ${limit} of ${fullText.length} chars]`
      : fullText,
  };
}

export async function searchNotebookSourcesData({
  query,
  notebookId,
  include_fulltext = false,
  compact = false,
  bypassCache = false,
} = {}) {
  if (!query || !String(query).trim()) throw new Error('query is required');
  const terms = String(query).toLowerCase().trim().split(/\s+/).filter(Boolean);

  const notebooks = notebookId
    ? [{ id: notebookId, title: notebookId }]
    : (await listNotebooksData({ bypassCache })).slice(0, 10);

  const details = await mapPool(notebooks, 4, (nb) =>
    getNotebookData({ notebookId: nb.id, bypassCache })
  );

  const matches = [];
  for (const res of details) {
    if (res.status !== 'fulfilled' || !res.value) continue;
    const nb = res.value;
    const sources = Array.isArray(nb.sources) ? nb.sources : [];
    for (const src of sources) {
      const hay = `${src.title || ''} ${src.url || ''} ${src.type || ''}`.toLowerCase();
      let matched = terms.every((t) => hay.includes(t));
      let snippet = makeSnippet(src.title || src.url || '', terms);

      if (!matched && include_fulltext && src.id) {
        try {
          const ft = await readNotebookSourceData({
            notebookId: nb.id || notebookId,
            sourceId: src.id,
            max_chars: 120000,
            bypassCache,
          });
          if (terms.every((t) => ft.text.toLowerCase().includes(t))) {
            matched = true;
            snippet = makeSnippet(ft.text, terms);
          }
        } catch {
          // ignore unreadable source during broad search
        }
      }

      if (matched) {
        matches.push({
          notebookId: nb.id || notebookId,
          notebookTitle: nb.title || notebookId,
          sourceId: src.id,
          title: src.title,
          type: src.type,
          url: src.url,
          status: src.status,
          snippet,
        });
      }
    }
  }

  return {
    query,
    notebookId: notebookId || null,
    count: matches.length,
    matches: compact ? matches.map((m) => stripEmpty({ ...m, url: undefined })) : matches,
  };
}

export async function askNotebookData({ notebookId, question, conversationId = null } = {}) {
  if (!notebookId) throw new Error('notebookId is required');
  if (!question || !String(question).trim()) throw new Error('question is required');
  return bridgeFetch(`/notebooks/${encodeURIComponent(notebookId)}/ask`, {
    method: 'POST',
    body: {
      question: String(question).trim(),
      ...(conversationId ? { conversationId } : {}),
    },
    timeoutMs: 60_000,
  });
}

export async function getNotebookArtifactsData({ notebookId, bypassCache = false } = {}) {
  if (!notebookId) throw new Error('notebookId is required');
  const data = await classroomCache.getOrFetch(
    `nlm:art:${notebookId}`,
    async () => bridgeFetch(`/notebooks/${encodeURIComponent(notebookId)}/artifacts`),
    { ttlMs: 15_000, staleMs: 60_000, bypass: bypassCache }
  );
  const artifacts = Array.isArray(data?.artifacts) ? data.artifacts : Array.isArray(data) ? data : [];
  return {
    notebookId,
    count: artifacts.length,
    artifacts: artifacts.map((a) => ({
      ...a,
      downloadPath: `/api/notebooklm/notebooks/${encodeURIComponent(notebookId)}/artifacts/${encodeURIComponent(a.id)}/download`,
    })),
  };
}

// ---- Write Operations (require write_notebooklm scope) ----
export async function createNotebookData({ title }) {
  const cleanTitle = String(title || '').trim();
  if (!cleanTitle) throw new Error('title is required');
  const res = await bridgeFetch('/notebooks', {
    method: 'POST',
    body: { title: cleanTitle.slice(0, 120) },
    timeoutMs: 30_000,
  });
  invalidateNotebookCache(res?.id);
  return res;
}

export async function addNotebookSourceData({ notebookId, kind = 'url', url, title, text }) {
  if (!notebookId) throw new Error('notebookId is required');
  const cleanKind = String(kind || 'url').toLowerCase();
  let body;
  if (cleanKind === 'text') {
    if (!text || !String(text).trim()) throw new Error('text is required for kind="text"');
    body = { kind: 'text', title: title ? String(title).trim() : 'Note', text: String(text) };
  } else {
    if (!url || !String(url).trim()) throw new Error('url is required for kind="url"');
    const parsed = new URL(String(url).trim());
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      throw new Error('Source URL must use http:// or https://');
    }
    body = { kind: 'url', url: parsed.toString(), title: title ? String(title).trim() : undefined };
  }
  const res = await bridgeFetch(`/notebooks/${encodeURIComponent(notebookId)}/sources`, {
    method: 'POST',
    body,
    timeoutMs: 60_000,
  });
  invalidateNotebookCache(notebookId);
  return res;
}

/**
 * Smart Classroom Drive -> NotebookLM importer:
 * 1) Tries direct Drive attachment via notebooklm-py `sources.add_drive` (zero upload overhead).
 * 2) If rejected (common when Classroom is @nu.edu.pk and NotebookLM is personal Gmail),
 *    automatically downloads bytes via Classroom OAuth and uploads to `sources.add_file`.
 */
export async function addClassroomFileToNotebookData({ notebookId, fileId, title }) {
  if (!notebookId) throw new Error('notebookId is required');
  if (!fileId) throw new Error('fileId is required');

  const meta = await getDriveFileMeta(fileId);
  const effectiveTitle = title ? String(title).trim() : meta.name || fileId;

  // Attempt 1: direct Drive reference import (fast path)
  try {
    const direct = await bridgeFetch(
      `/notebooks/${encodeURIComponent(notebookId)}/sources/drive`,
      {
        method: 'POST',
        body: {
          fileId: meta.fileId,
          title: effectiveTitle,
          mimeType: meta.rawMimeType || meta.mimeType,
        },
        timeoutMs: 45_000,
      }
    );
    invalidateNotebookCache(notebookId);
    return {
      ...direct,
      transferMode: 'direct-drive',
      fileId: meta.fileId,
      title: effectiveTitle,
    };
  } catch (driveErr) {
    // Attempt 2: cross-account OAuth byte-upload fallback
    const fileData = await getDriveFileRawBytes(meta.fileId);
    const base64 = Buffer.from(fileData.bytes).toString('base64');
    const uploaded = await bridgeFetch(
      `/notebooks/${encodeURIComponent(notebookId)}/sources/upload`,
      {
        method: 'POST',
        body: {
          filename: fileData.filename,
          title: effectiveTitle,
          mimeType: fileData.mimeType,
          contentBase64: base64,
        },
        timeoutMs: 90_000,
      }
    );
    invalidateNotebookCache(notebookId);
    return {
      ...uploaded,
      transferMode: 'oauth-upload-fallback',
      fallbackReason: String(driveErr?.message || driveErr).slice(0, 180),
      fileId: meta.fileId,
      filename: fileData.filename,
      title: effectiveTitle,
    };
  }
}

export async function generateAudioOverviewData({
  notebookId,
  format = 'deep_dive',
  length = 'default',
  instructions = '',
  language = 'en',
}) {
  if (!notebookId) throw new Error('notebookId is required');
  const res = await bridgeFetch(`/notebooks/${encodeURIComponent(notebookId)}/audio`, {
    method: 'POST',
    body: {
      format,
      length,
      instructions: String(instructions || '').slice(0, 1000),
      language,
    },
    timeoutMs: 45_000,
  });
  invalidateNotebookCache(notebookId);
  return {
    ...res,
    notebookId,
    nextStep: 'Poll get_notebook_artifacts with this notebookId until status is completed.',
  };
}

/**
 * Returns a raw Web Response stream directly from the bridge for zero-copy audio downloads.
 */
export async function streamNotebookArtifactResponse(notebookId, artifactId) {
  const upstream = await bridgeFetch(
    `/notebooks/${encodeURIComponent(notebookId)}/artifacts/${encodeURIComponent(artifactId)}/download`,
    { method: 'GET', rawResponse: true, timeoutMs: 90_000 }
  );
  const headers = new Headers();
  headers.set('content-type', upstream.headers.get('content-type') || 'audio/mp4');
  headers.set(
    'content-disposition',
    upstream.headers.get('content-disposition') || `attachment; filename="audio-${artifactId}.m4a"`
  );
  headers.set('cache-control', 'private, max-age=300');
  const len = upstream.headers.get('content-length');
  if (len) headers.set('content-length', len);
  return new Response(upstream.body, { status: 200, headers });
}
