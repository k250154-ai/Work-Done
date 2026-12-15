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
  applyCors,
  clearAdminCookieHeader,
  clearOAuthCookieHeader,
  createAdminCookieHeader,
  createOAuthCookieHeader,
  getAdminUsername,
  inferOrigin,
  isAdminAuthorized,
  readJsonBody,
  readOAuthCookie,
  sendJson,
  sendJsonCompressed,
  verifyAdminCredentials,
} from '../lib/http.js';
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
    return sendJson(res, 200, {
      authenticated: isAdminAuthorized(req),
      authRequired: true,
      expectedUsername: getAdminUsername(),
      oauth,
      origin,
      masterConfigured: Boolean(process.env.MCP_SECRET),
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

  if (!isAdminAuthorized(req)) {
    return sendJson(res, 401, {
      error: 'admin_unauthorized',
      message: 'Please sign in to access the console.',
    });
  }

  try {
    // ---- Bot Connectors CRUD ----
    if (pathname === '/api/admin/bots' && req.method === 'GET') {
      const bots = await store.listBots();
      return sendJson(res, 200, {
        bots,
        masterConfigured: Boolean(process.env.MCP_SECRET),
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
        `MCP_SECRET=${process.env.MCP_SECRET || '<pick-one-secret-for-bots>'}`,
        `GOOGLE_CLIENT_ID=${cfg.clientId || ''}`,
        `GOOGLE_CLIENT_SECRET=${cfg.clientSecret || ''}`,
        `GOOGLE_REFRESH_TOKEN=${cfg.refreshToken || ''}`,
      ];
      return sendJson(res, 200, { envText: lines.join('\n') });
    }

    if (pathname === '/api/admin/oauth/disconnect' && req.method === 'POST') {
      await store.clearOAuthToken();
      resetTokenCache();
      classroomCache.clear();
      res.setHeader('Set-Cookie', clearOAuthCookieHeader());
      return sendJson(res, 200, { ok: true, oauth: await store.getOAuthStatus() });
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
