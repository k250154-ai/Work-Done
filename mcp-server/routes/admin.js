import { classroomCache, runWithCacheTrace, summarizeTrace } from '../lib/cache.js';
import {
  getCourseContentData,
  getTodoAndDeadlinesData,
  listCoursesData,
  readFileData,
  resetTokenCache,
  searchClassroomData,
  warmClassroomCache,
} from '../lib/classroom.js';
import {
  addClassroomFileToNotebookData,
  addNotebookSourceData,
  askNotebookData,
  clearNotebookLmTokenCache,
  createNotebookData,
  generateAudioOverviewData,
  getNotebookArtifactsData,
  getNotebookData,
  listNotebooksData,
  readNotebookSourceData,
  testNotebookLmConnection,
} from '../lib/notebooklm.js';
import { buildNotebookLmExtensionZip } from '../lib/notebooklm-extension.js';
import { parseNotebookLmAuth } from '../lib/notebooklm-js.js';
import {
  applyCors,
  clearAdminCookieHeader,
  clearOAuthCookieHeader,
  createAdminCookieHeader,
  createOAuthCookieHeader,
  getAdminUsername,
  inferOrigin,
  isAdminAuthorized,
  isSameOriginMutationAllowed,
  readJsonBody,
  readOAuthCookie,
  sendJson,
  sendJsonCompressed,
  signNotebookLmSyncToken,
  verifyAdminCredentials,
  verifyNotebookLmSyncToken,
} from '../lib/http.js';
import { getEnv, isCloudflareRuntime } from '../lib/runtime.js';
import { store } from '../lib/store.js';

function getPathname(req) {
  return new URL(req.url, 'http://localhost').pathname;
}

export default async function handler(req, res) {
  if (applyCors(req, res)) return;

  await store.hydrateOAuthFromCookie(readOAuthCookie(req));

  const url = new URL(req.url, 'http://localhost');
  const pathname = getPathname(req);
  const origin = inferOrigin(req);

  // Public session status check (never leaks secrets)
  if (pathname === '/api/admin/session' && req.method === 'GET') {
    const oauth = await store.getOAuthStatus();
    const notebooklm = await store.getNotebookLmStatus();
    return sendJson(res, 200, {
      authenticated: isAdminAuthorized(req),
      authRequired: true,
      expectedUsername: getAdminUsername(),
      oauth,
      notebooklm,
      runtime: isCloudflareRuntime() ? 'cloudflare-workers' : 'node',
      origin,
      masterConfigured: Boolean(getEnv('MCP_SECRET')),
    });
  }

  if (pathname === '/api/admin/login' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      if (!verifyAdminCredentials(body?.username, body?.password)) {
        return sendJson(res, 401, { error: 'invalid_credentials', message: 'Invalid username or password.' });
      }
      res.setHeader('Set-Cookie', createAdminCookieHeader(req));
      return sendJson(res, 200, { ok: true, authenticated: true });
    } catch (e) {
      return sendJson(res, 400, { error: String(e?.message || e) });
    }
  }

  if (pathname === '/api/admin/logout' && req.method === 'POST') {
    res.setHeader('Set-Cookie', clearAdminCookieHeader());
    return sendJson(res, 200, { ok: true, authenticated: false });
  }

  // Scoped cookie auto-sync endpoint for the browser extension (X-Sync-Token OR admin session)
  if (pathname === '/api/admin/notebooklm/sync-cookies' && req.method === 'POST') {
    const syncHeader = String(req.headers?.['x-sync-token'] || req.headers?.['X-Sync-Token'] || '').trim();
    const expectedVersion = await store.getNotebookLmSyncTokenVersion();
    const validSyncToken = syncHeader && verifyNotebookLmSyncToken(syncHeader, expectedVersion);
    const adminOk = isAdminAuthorized(req);
    if (!validSyncToken && !adminOk) {
      return sendJson(res, 401, {
        error: 'invalid_sync_token',
        message: 'Invalid or rotated Auto-Sync Key. Generate a fresh key in the ClassSync Console.',
      });
    }
    if (!validSyncToken && !isSameOriginMutationAllowed(req)) {
      return sendJson(res, 403, { error: 'csrf_blocked' });
    }
    try {
      const body = await readJsonBody(req);
      let rawAuth = '';
      if (Array.isArray(body?.cookies)) {
        rawAuth = JSON.stringify({ cookies: body.cookies });
      } else if (typeof body?.authJson === 'string') {
        rawAuth = body.authJson;
      } else if (body?.authJson && typeof body.authJson === 'object') {
        rawAuth = JSON.stringify(body.authJson);
      }
      const seedTokens = body?.pageTokens && typeof body.pageTokens === 'object'
        ? {
            csrfToken: String(body.pageTokens.csrfToken || '').trim(),
            sessionId: String(body.pageTokens.sessionId || '').trim(),
            buildLabel: String(body.pageTokens.buildLabel || '').trim(),
            origin: String(body.pageTokens.origin || '').trim(),
          }
        : null;
      const parsed = parseNotebookLmAuth(rawAuth);
      const prevStatus = await store.getNotebookLmStatus();
      const test = await testNotebookLmConnection({
        authJsonOverride: rawAuth,
        seedTokens,
        persistHealth: false,
      });

      let preservedExisting = false;
      if (test.ok || !(prevStatus.hasAuthJson && prevStatus.status === 'connected')) {
        await store.saveNotebookLmConfig({
          mode: 'auto',
          baseUrl: test.baseUrl || seedTokens?.origin || undefined,
          authJson: rawAuth,
        });
        clearNotebookLmTokenCache();
        classroomCache.clear('nlm:');
        await store.updateNotebookLmHealth({
          status: test.status,
          baseUrl: test.baseUrl || undefined,
          runtimeLabel: test.runtime || 'notebooklm-js',
          notebookCount: test.notebookCount ?? undefined,
          lastSyncedAt: Date.now(),
        });
      } else {
        preservedExisting = true;
      }

      return sendJson(res, 200, {
        ok: test.ok,
        status: test.status,
        baseUrl: test.baseUrl || undefined,
        cookieCount: parsed.cookieNames.length,
        hasPsidts: parsed.hasPsidts,
        hasOsid: parsed.hasOsid,
        notebookCount: test.notebookCount ?? null,
        preservedExisting,
        error: test.ok ? undefined : test.error,
        notebooklm: await store.getNotebookLmStatus(),
      });
    } catch (e) {
      return sendJson(res, 400, {
        error: 'invalid_cookies',
        message: String(e?.message || e),
      });
    }
  }

  if (!isAdminAuthorized(req)) {
    return sendJson(res, 401, {
      error: 'admin_unauthorized',
      message: 'Please sign in to access the console.',
    });
  }

  if (!isSameOriginMutationAllowed(req)) {
    return sendJson(res, 403, {
      error: 'csrf_blocked',
      message: 'Cross-origin state-changing requests are blocked.',
    });
  }

  try {
    // ---- Bot Connectors CRUD ----
    if (pathname === '/api/admin/bots' && req.method === 'GET') {
      const bots = await store.listBots();
      return sendJson(res, 200, {
        bots,
        masterConfigured: Boolean(getEnv('MCP_SECRET')),
      });
    }

    if (pathname === '/api/admin/bots' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const created = await store.createBot({
        name: body?.name,
        platform: body?.platform,
        rateLimitPerMin: body?.rateLimitPerMin,
        scopes: body?.scopes,
      });
      return sendJson(res, 201, created);
    }

    if (pathname.startsWith('/api/admin/bots/')) {
      const botId = decodeURIComponent(pathname.slice('/api/admin/bots/'.length));
      if (!botId) return sendJson(res, 400, { error: 'botId is required' });

      if (req.method === 'PATCH') {
        const body = await readJsonBody(req);
        if (body?.action === 'rotate') {
          const rotated = await store.rotateBotKey(botId);
          if (!rotated) return sendJson(res, 404, { error: 'bot_not_found' });
          return sendJson(res, 200, rotated);
        }
        const updated = await store.updateBot(botId, body);
        if (!updated) return sendJson(res, 404, { error: 'bot_not_found' });
        return sendJson(res, 200, { bot: updated });
      }

      if (req.method === 'DELETE') {
        const deleted = await store.deleteBot(botId);
        if (!deleted) return sendJson(res, 404, { error: 'bot_not_found' });
        return sendJson(res, 200, { ok: true, id: botId });
      }
    }

    // ---- Usage Stats & Logs ----
    if (pathname === '/api/admin/stats' && req.method === 'GET') {
      const sp = url.searchParams;
      const stats = await store.getStats({
        window: sp.get('window') || '24h',
        botId: sp.get('botId') || '',
        operation: sp.get('operation') || '',
        cacheStatus: sp.get('cacheStatus') || '',
        errorsOnly: sp.get('errorsOnly') === 'true',
        limit: Number.parseInt(sp.get('limit') || '100', 10) || 100,
      });
      return sendJsonCompressed(req, res, 200, {
        ...stats,
        cache: classroomCache.snapshot(),
      });
    }

    if (pathname === '/api/admin/logs/clear' && req.method === 'POST') {
      await store.clearEvents();
      return sendJson(res, 200, { ok: true });
    }

    // ---- Cache Inspector & Controls ----
    if (pathname === '/api/admin/cache' && req.method === 'GET') {
      return sendJson(res, 200, classroomCache.snapshot());
    }

    if (pathname === '/api/admin/cache/warm' && req.method === 'POST') {
      const warm = await warmClassroomCache();
      return sendJson(res, 200, { ...warm, cache: classroomCache.snapshot() });
    }

    if (pathname === '/api/admin/cache' && req.method === 'DELETE') {
      const prefix = url.searchParams.get('prefix') || '';
      const cleared = classroomCache.clear(prefix);
      return sendJson(res, 200, { ok: true, cleared, cache: classroomCache.snapshot() });
    }

    // ---- OAuth Config & Disconnect ----
    if (pathname === '/api/admin/oauth/config' && req.method === 'POST') {
      const body = await readJsonBody(req);
      let clientId = body?.clientId;
      let clientSecret = body?.clientSecret;
      if (body?.clientSecretJson) {
        try {
          const parsed = typeof body.clientSecretJson === 'string'
            ? JSON.parse(body.clientSecretJson)
            : body.clientSecretJson;
          const block = parsed.web || parsed.installed || parsed;
          if (block?.client_id) clientId = block.client_id;
          if (block?.client_secret) clientSecret = block.client_secret;
        } catch {
          return sendJson(res, 400, { error: 'invalid_json', message: 'Invalid client_secret.json format.' });
        }
      }
      await store.saveOAuthConfig({
        clientId,
        clientSecret,
        refreshToken: body?.refreshToken,
        email: body?.email,
      });
      resetTokenCache();
      classroomCache.clear();
      const cookiePayload = await store.getOAuthCookiePayload();
      res.setHeader('Set-Cookie', createOAuthCookieHeader(req, cookiePayload));
      return sendJson(res, 200, { ok: true, oauth: await store.getOAuthStatus() });
    }

    if (pathname === '/api/admin/oauth/env-export' && req.method === 'GET') {
      const cfg = await store.getEffectiveGoogleConfig();
      const lines = [
        `MCP_SECRET=${getEnv('MCP_SECRET') || '<pick-one-secret-for-bots>'}`,
        `GOOGLE_CLIENT_ID=${cfg.clientId || ''}`,
        `GOOGLE_CLIENT_SECRET=${cfg.clientSecret || ''}`,
        `GOOGLE_REFRESH_TOKEN=${cfg.refreshToken || ''}`,
      ];
      const wranglerCmds = [
        'npx wrangler secret put MCP_SECRET',
        'npx wrangler secret put GOOGLE_CLIENT_ID',
        'npx wrangler secret put GOOGLE_CLIENT_SECRET',
        'npx wrangler secret put GOOGLE_REFRESH_TOKEN',
      ];
      return sendJson(res, 200, {
        envText: lines.join('\n'),
        wranglerCommands: wranglerCmds.join('\n'),
      });
    }

    if (pathname === '/api/admin/oauth/disconnect' && req.method === 'POST') {
      await store.clearOAuthToken();
      resetTokenCache();
      classroomCache.clear();
      res.setHeader('Set-Cookie', clearOAuthCookieHeader());
      return sendJson(res, 200, { ok: true, oauth: await store.getOAuthStatus() });
    }

    // ---- NotebookLM (teng-lin/notebooklm-py) Config & Status ----
    if (pathname === '/api/admin/notebooklm/status' && req.method === 'GET') {
      return sendJson(res, 200, { notebooklm: await store.getNotebookLmStatus() });
    }

    if (pathname === '/api/admin/notebooklm/config' && req.method === 'POST') {
      const body = await readJsonBody(req);
      try {
        await store.saveNotebookLmConfig({
          mode: body?.mode,
          bridgeUrl: body?.bridgeUrl,
          bridgeSecret: body?.bridgeSecret !== '' || body?.clearSecret ? body?.bridgeSecret : undefined,
          authJson: body?.authJson !== '' || body?.clearAuthJson ? body?.authJson : undefined,
        });
      } catch (e) {
        return sendJson(res, 400, { error: 'invalid_config', message: String(e?.message || e) });
      }
      clearNotebookLmTokenCache();
      classroomCache.clear('nlm:');
      return sendJson(res, 200, { ok: true, notebooklm: await store.getNotebookLmStatus() });
    }

    if (pathname === '/api/admin/notebooklm/test' && req.method === 'POST') {
      const test = await testNotebookLmConnection();
      return sendJson(res, 200, { ...test, notebooklm: await store.getNotebookLmStatus() });
    }

    if (pathname === '/api/admin/notebooklm/sync-token' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const version = body?.rotate
        ? await store.bumpNotebookLmSyncTokenVersion()
        : await store.getNotebookLmSyncTokenVersion();
      const token = signNotebookLmSyncToken(version);
      return sendJson(res, 200, {
        ok: true,
        token,
        version,
        syncUrl: `${origin}/api/admin/notebooklm/sync-cookies`,
      });
    }

    if (pathname === '/api/admin/notebooklm/extension.zip' && req.method === 'GET') {
      const zipBytes = buildNotebookLmExtensionZip({ defaultHubUrl: origin });
      res.statusCode = 200;
      res.setHeader('content-type', 'application/zip');
      res.setHeader('content-disposition', 'attachment; filename="classsync-notebooklm-autosync.zip"');
      res.setHeader('cache-control', 'no-store');
      res.setHeader('x-content-type-options', 'nosniff');
      res.end(Buffer.from(zipBytes));
      return;
    }

    if (pathname === '/api/admin/notebooklm/disconnect' && req.method === 'POST') {
      await store.clearNotebookLmConfig();
      clearNotebookLmTokenCache();
      classroomCache.clear('nlm:');
      return sendJson(res, 200, { ok: true, notebooklm: await store.getNotebookLmStatus() });
    }

    if (pathname === '/api/admin/notebooklm/env-export' && req.method === 'GET') {
      const cfg = await store.getEffectiveNotebookLmConfig();
      const lines = [
        '# Built-in pure JS mode (recommended — works on Vercel & Cloudflare, zero Python!):',
        `NOTEBOOKLM_MODE=${cfg.requestedMode || 'auto'}`,
        `NOTEBOOKLM_AUTH_JSON=${cfg.hasAuthJson ? '<stored-server-side-do-not-expose>' : '<contents-of-storage_state.json>'}`,
        '',
        '# Optional external Python bridge overrides (only if not using Built-in JS):',
        ...(cfg.bridgeUrl ? [`NOTEBOOKLM_BRIDGE_URL=${cfg.bridgeUrl}`] : ['# NOTEBOOKLM_BRIDGE_URL=https://<your-bridge>.workers.dev']),
        ...(cfg.hasBridgeSecret ? ['NOTEBOOKLM_BRIDGE_SECRET=<configured-in-store-or-env>'] : ['# NOTEBOOKLM_BRIDGE_SECRET=<generate-random-secret>']),
      ];
      const wranglerCmds = [
        '# Vercel (Environment Variables or CLI):',
        'npx vercel env add NOTEBOOKLM_AUTH_JSON production',
        '',
        '# Cloudflare Workers (single deployment, zero Python):',
        'npx wrangler secret put NOTEBOOKLM_AUTH_JSON',
      ];
      return sendJson(res, 200, {
        envText: lines.join('\n'),
        wranglerCommands: wranglerCmds.join('\n'),
      });
    }

    // ---- NotebookLM Web Preview Proxy ----
    if (pathname.startsWith('/api/admin/notebooklm/notebooks')) {
      const sp = url.searchParams;
      const bypassCache = sp.get('refresh') === 'true';
      const started = Date.now();

      const runNlmPreview = async (operation, targetSummary, statusCode, fn) => {
        try {
          const { result, trace } = await runWithCacheTrace(fn);
          const latencyMs = Date.now() - started;
          const cacheStatus = summarizeTrace(trace);
          const bytesOut = sendJsonCompressed(
            req,
            res,
            statusCode,
            { data: result, meta: { cacheStatus, latencyMs } },
            { 'X-Cache': cacheStatus, 'X-Latency-Ms': latencyMs }
          );
          void store.recordUsage({
            botId: 'web-console',
            botName: 'Web Preview',
            platform: 'web',
            transport: 'web-preview',
            operation,
            targetSummary,
            statusCode,
            latencyMs,
            cacheStatus,
            bytesOut,
            clientHint: 'ClassSync Web',
          });
        } catch (e) {
          const latencyMs = Date.now() - started;
          void store.recordUsage({
            botId: 'web-console',
            botName: 'Web Preview',
            platform: 'web',
            transport: 'web-preview',
            operation,
            targetSummary,
            statusCode: 500,
            latencyMs,
            cacheStatus: 'BYPASS',
            bytesOut: 0,
            clientHint: 'ClassSync Web',
            errorMessage: String(e?.message || e),
          });
          sendJson(res, 500, { error: String(e?.message || e) });
        }
      };

      if (pathname === '/api/admin/notebooklm/notebooks' && req.method === 'GET') {
        return runNlmPreview('list_notebooks', sp.get('query') || 'all', 200, () =>
          listNotebooksData({ query: sp.get('query') || undefined, bypassCache })
        );
      }
      if (pathname === '/api/admin/notebooklm/notebooks' && req.method === 'POST') {
        const body = await readJsonBody(req);
        return runNlmPreview('create_notebook', body?.title || 'new', 201, () =>
          createNotebookData({ title: body?.title })
        );
      }

      const srcMatch = /^\/api\/admin\/notebooklm\/notebooks\/([^/]+)\/sources\/([^/]+)$/.exec(pathname);
      if (srcMatch && req.method === 'GET') {
        const notebookId = decodeURIComponent(srcMatch[1]);
        const sourceId = decodeURIComponent(srcMatch[2]);
        const maxChars = Number.parseInt(sp.get('max_chars') || '60000', 10) || 60000;
        return runNlmPreview('read_notebook_source', `src:${sourceId}`, 200, () =>
          readNotebookSourceData({ notebookId, sourceId, max_chars: maxChars, bypassCache })
        );
      }

      const subMatch = /^\/api\/admin\/notebooklm\/notebooks\/([^/]+)\/(sources|from-classroom|ask|artifacts|audio)$/.exec(pathname);
      if (subMatch) {
        const notebookId = decodeURIComponent(subMatch[1]);
        const sub = subMatch[2];
        if (sub === 'sources' && req.method === 'POST') {
          const body = await readJsonBody(req);
          return runNlmPreview('add_notebook_source', `nb:${notebookId}`, 201, () =>
            addNotebookSourceData({
              notebookId,
              kind: body?.kind || 'url',
              url: body?.url,
              title: body?.title,
              text: body?.text,
            })
          );
        }
        if (sub === 'from-classroom' && req.method === 'POST') {
          const body = await readJsonBody(req);
          return runNlmPreview('add_classroom_file_to_notebook', `file:${body?.fileId || ''}`, 201, () =>
            addClassroomFileToNotebookData({
              notebookId,
              fileId: body?.fileId,
              title: body?.title,
            })
          );
        }
        if (sub === 'ask' && req.method === 'POST') {
          const body = await readJsonBody(req);
          return runNlmPreview('ask_notebook', `nb:${notebookId}`, 200, () =>
            askNotebookData({
              notebookId,
              question: body?.question,
              conversationId: body?.conversationId || null,
            })
          );
        }
        if (sub === 'artifacts' && req.method === 'GET') {
          return runNlmPreview('get_notebook_artifacts', `nb:${notebookId}`, 200, async () => {
            const data = await getNotebookArtifactsData({ notebookId, bypassCache });
            return {
              ...data,
              artifacts: (data.artifacts || []).map((a) => ({
                ...a,
                adminDownloadPath: `/api/admin/notebooklm/notebooks/${encodeURIComponent(notebookId)}/artifacts/${encodeURIComponent(a.id)}/download`,
              })),
            };
          });
        }
        if (sub === 'audio' && req.method === 'POST') {
          const body = await readJsonBody(req);
          return runNlmPreview('generate_audio_overview', `nb:${notebookId}`, 202, () =>
            generateAudioOverviewData({
              notebookId,
              format: body?.format || 'deep_dive',
              length: body?.length || 'default',
              instructions: body?.instructions || '',
              language: body?.language || 'en',
            })
          );
        }
      }

      const nbMatch = /^\/api\/admin\/notebooklm\/notebooks\/([^/]+)$/.exec(pathname);
      if (nbMatch && req.method === 'GET') {
        const notebookId = decodeURIComponent(nbMatch[1]);
        return runNlmPreview('get_notebook', `nb:${notebookId}`, 200, () =>
          getNotebookData({ notebookId, bypassCache })
        );
      }
    }

    // ---- Classroom Web Preview Proxy ----
    if (pathname.startsWith('/api/admin/classroom/')) {
      const sp = url.searchParams;
      const bypassCache = sp.get('refresh') === 'true';
      const started = Date.now();

      const runPreview = async (operation, targetSummary, fn) => {
        try {
          const { result, trace } = await runWithCacheTrace(fn);
          const latencyMs = Date.now() - started;
          const cacheStatus = summarizeTrace(trace);
          const bytesOut = sendJsonCompressed(
            req,
            res,
            200,
            { data: result, meta: { cacheStatus, latencyMs } },
            { 'X-Cache': cacheStatus, 'X-Latency-Ms': latencyMs }
          );
          void store.recordUsage({
            botId: 'web-console',
            botName: 'Web Preview',
            platform: 'web',
            transport: 'web-preview',
            operation,
            targetSummary,
            statusCode: 200,
            latencyMs,
            cacheStatus,
            bytesOut,
            clientHint: 'ClassSync Web',
          });
        } catch (e) {
          const latencyMs = Date.now() - started;
          void store.recordUsage({
            botId: 'web-console',
            botName: 'Web Preview',
            platform: 'web',
            transport: 'web-preview',
            operation,
            targetSummary,
            statusCode: 500,
            latencyMs,
            cacheStatus: 'BYPASS',
            bytesOut: 0,
            clientHint: 'ClassSync Web',
            errorMessage: String(e?.message || e),
          });
          sendJson(res, 500, { error: String(e?.message || e) });
        }
      };

      if (pathname === '/api/admin/classroom/courses') {
        return runPreview('list_courses', sp.get('semester') || 'active', () =>
          listCoursesData({
            query: sp.get('query') || undefined,
            semester: sp.get('semester') || undefined,
            include_archived: sp.get('include_archived') === 'true',
            bypassCache,
          })
        );
      }

      if (pathname.startsWith('/api/admin/classroom/courses/')) {
        const courseId = decodeURIComponent(pathname.slice('/api/admin/classroom/courses/'.length));
        return runPreview('get_course_content', `course:${courseId}`, () =>
          getCourseContentData({ courseId, bypassCache })
        );
      }

      if (pathname === '/api/admin/classroom/todo') {
        return runPreview('get_todo_and_deadlines', sp.get('status') || 'pending', () =>
          getTodoAndDeadlinesData({
            status: sp.get('status') || 'pending',
            days_ahead: sp.get('days_ahead') ? Number(sp.get('days_ahead')) : undefined,
            courseId: sp.get('courseId') || undefined,
            bypassCache,
          })
        );
      }

      if (pathname === '/api/admin/classroom/search') {
        const query = sp.get('query') || '';
        return runPreview('search_classroom', `q:"${query}"`, () =>
          searchClassroomData({
            query,
            courseId: sp.get('courseId') || undefined,
            bypassCache,
          })
        );
      }

      if (pathname.startsWith('/api/admin/classroom/files/')) {
        const fileId = decodeURIComponent(pathname.slice('/api/admin/classroom/files/'.length));
        const maxChars = Number.parseInt(sp.get('max_chars') || '60000', 10) || 60000;
        return runPreview('read_file', `file:${fileId}`, () =>
          readFileData({ fileId, max_chars: maxChars, bypassCache })
        );
      }
    }

    return sendJson(res, 404, { error: 'not_found', path: pathname });
  } catch (e) {
    return sendJson(res, 500, { error: String(e?.message || e) });
  }
}
