import { runWithCacheTrace, summarizeTrace } from '../lib/cache.js';
import {
  getCourseContentData,
  getTodoAndDeadlinesData,
  listCoursesData,
  readFileData,
  searchClassroomData,
} from '../lib/classroom.js';
import { applyCors, authenticateBot, inferOrigin, sendJson, sendJsonCompressed } from '../lib/http.js';
import { store } from '../lib/store.js';

function buildOpenApiSpec(origin) {
  return {
    openapi: '3.1.0',
    info: {
      title: 'ClassSync Google Classroom & Drive Plugin',
      version: '1.2.0',
      description:
        'High-performance read-only AI agent plugin and REST API for listing Google Classroom courses (grouped by semester), reading assignments, deadlines, submission states, announcements, searching course content, and extracting Google Drive attachments (Docs, Sheets, Slides, PDF, DOCX, PPTX, XLSX, text, and images).',
    },
    servers: [{ url: origin }],
    security: [{ BearerAuth: [] }, { ApiKeyHeader: [] }, { ApiKeyQuery: [] }],
    components: {
      securitySchemes: {
        BearerAuth: { type: 'http', scheme: 'bearer' },
        ApiKeyHeader: { type: 'apiKey', in: 'header', name: 'X-API-Key' },
        ApiKeyQuery: { type: 'apiKey', in: 'query', name: 'key' },
      },
    },
    paths: {
      '/api/courses': {
        get: {
          operationId: 'listCourses',
          summary: 'List Google Classroom courses with semester labels',
          parameters: [
            {
              name: 'query',
              in: 'query',
              required: false,
              schema: { type: 'string' },
              description: 'Filter by course name or section (e.g. "DS", "Calculus")',
            },
            {
              name: 'semester',
              in: 'query',
              required: false,
              schema: { type: 'string' },
              description: 'Filter by semester label (e.g. "Spring 2026", "Fall 2025")',
            },
            {
              name: 'include_archived',
              in: 'query',
              required: false,
              schema: { type: 'boolean' },
              description: 'Set true to include archived courses',
            },
            {
              name: 'compact',
              in: 'query',
              required: false,
              schema: { type: 'boolean' },
              description: 'Set true to omit empty fields and verbose URLs for lower token usage',
            },
          ],
          responses: {
            200: {
              description: 'Array of courses or fallback selection list',
              content: { 'application/json': { schema: { type: 'object' } } },
            },
          },
        },
      },
      '/api/courses/{courseId}': {
        get: {
          operationId: 'getCourseContent',
          summary: 'Get topics, coursework (with submission state), materials, and announcements for a course',
          parameters: [
            {
              name: 'courseId',
              in: 'path',
              required: true,
              schema: { type: 'string' },
              description: 'Course ID returned by listCourses',
            },
            {
              name: 'compact',
              in: 'query',
              required: false,
              schema: { type: 'boolean' },
              description: 'Set true to strip empty fields and redundant links',
            },
          ],
          responses: {
            200: {
              description: 'Detailed course content and attachment fileIds',
              content: { 'application/json': { schema: { type: 'object' } } },
            },
          },
        },
      },
      '/api/todo': {
        get: {
          operationId: 'getTodoAndDeadlines',
          summary: 'Get upcoming, assigned, missing/overdue, or completed assignments across courses',
          parameters: [
            {
              name: 'status',
              in: 'query',
              required: false,
              schema: { type: 'string', enum: ['pending', 'assigned', 'missing', 'done', 'all'], default: 'pending' },
              description: 'Submission/deadline bucket filter',
            },
            {
              name: 'days_ahead',
              in: 'query',
              required: false,
              schema: { type: 'number' },
              description: 'Restrict upcoming deadlines to N days ahead',
            },
            {
              name: 'courseId',
              in: 'query',
              required: false,
              schema: { type: 'string' },
              description: 'Optional course ID filter',
            },
            {
              name: 'compact',
              in: 'query',
              required: false,
              schema: { type: 'boolean' },
              description: 'Set true to strip empty fields and redundant links',
            },
          ],
          responses: {
            200: {
              description: 'Sorted assignments and deadlines',
              content: { 'application/json': { schema: { type: 'object' } } },
            },
          },
        },
      },
      '/api/search': {
        get: {
          operationId: 'searchClassroom',
          summary: 'Search coursework, materials, and announcements by keyword',
          parameters: [
            {
              name: 'query',
              in: 'query',
              required: true,
              schema: { type: 'string' },
              description: 'Keyword or phrase to search',
            },
            {
              name: 'courseId',
              in: 'query',
              required: false,
              schema: { type: 'string' },
              description: 'Optional course ID scope',
            },
            {
              name: 'compact',
              in: 'query',
              required: false,
              schema: { type: 'boolean' },
              description: 'Set true to strip empty fields and redundant links',
            },
          ],
          responses: {
            200: {
              description: 'Matched items with snippets and attachment fileIds',
              content: { 'application/json': { schema: { type: 'object' } } },
            },
          },
        },
      },
      '/api/files/{fileId}': {
        get: {
          operationId: 'readFile',
          summary: 'Extract text or image payload from a Google Drive file attached in Classroom',
          parameters: [
            {
              name: 'fileId',
              in: 'path',
              required: true,
              schema: { type: 'string' },
              description: 'Google Drive fileId',
            },
            {
              name: 'max_chars',
              in: 'query',
              required: false,
              schema: { type: 'integer', default: 60000 },
              description: 'Max characters to return for extracted document text',
            },
          ],
          responses: {
            200: {
              description: 'Extracted file text or image payload',
              content: { 'application/json': { schema: { type: 'object' } } },
            },
          },
        },
      },
    },
  };
}

function buildAiPluginManifest(origin) {
  return {
    schema_version: 'v1',
    name_for_human: 'ClassSync Classroom',
    name_for_model: 'classsync_classroom',
    description_for_human:
      'Access your Google Classroom courses, deadlines, announcements, and attached Drive files.',
    description_for_model:
      'Read-only plugin for listing Google Classroom courses (with semester labels), reading course materials, assignments, submission statuses, deadlines, searching content, and extracting Google Drive file contents (Docs, Sheets, Slides, PDF, DOCX, PPTX, XLSX, text, images).',
    auth: {
      type: 'service_http',
      authorization_type: 'bearer',
    },
    api: {
      type: 'openapi',
      url: `${origin}/openapi.json`,
      is_user_authenticated: false,
    },
    contact_email: 'noreply@example.com',
    legal_info_url: `${origin}/openapi.json`,
  };
}

function parseRoute(req) {
  const url = new URL(req.url, 'http://localhost');
  const explicit = req.query?.route || url.searchParams.get('route');
  const path = url.pathname;

  if (explicit === 'openapi' || path === '/openapi.json') return { kind: 'openapi', url };
  if (explicit === 'ai-plugin' || path === '/.well-known/ai-plugin.json') return { kind: 'ai-plugin', url };
  if (explicit === 'health' || path === '/api/health') return { kind: 'health', url };

  if (explicit === 'courses' || path === '/api/courses') return { kind: 'courses', url };
  if (explicit === 'course' || path.startsWith('/api/courses/')) {
    const courseId =
      req.query?.courseId ||
      url.searchParams.get('courseId') ||
      decodeURIComponent(path.slice('/api/courses/'.length));
    return { kind: 'course', courseId, url };
  }
  if (explicit === 'todo' || path === '/api/todo') return { kind: 'todo', url };
  if (explicit === 'search' || path === '/api/search') return { kind: 'search', url };
  if (explicit === 'file' || path.startsWith('/api/files/')) {
    const fileId =
      req.query?.fileId ||
      url.searchParams.get('fileId') ||
      decodeURIComponent(path.slice('/api/files/'.length));
    return { kind: 'file', fileId, url };
  }
  return { kind: 'unknown', url };
}

export default async function handler(req, res) {
  if (applyCors(req, res)) return;

  const route = parseRoute(req);
  const origin = inferOrigin(req);

  // Public discovery & health probes
  if (route.kind === 'openapi') {
    return sendJson(res, 200, buildOpenApiSpec(origin));
  }
  if (route.kind === 'ai-plugin') {
    return sendJson(res, 200, buildAiPluginManifest(origin));
  }
  if (route.kind === 'health') {
    const oauth = await store.getOAuthStatus();
    const bots = await store.listBots();
    return sendJson(res, 200, {
      ok: true,
      service: 'classsync-mcp-plugin',
      version: '1.2.0',
      googleConfigured: oauth.connected,
      oauthMode: oauth.mode,
      authConfigured: Boolean(process.env.MCP_SECRET) || bots.length > 0,
      registeredBots: bots.length,
    });
  }

  const auth = await authenticateBot(req);
  if (!auth.authorized) {
    if (auth.status === 429 && auth.retryAfterSec) {
      res.setHeader('Retry-After', String(auth.retryAfterSec));
    }
    if (auth.bot) {
      void store.recordUsage({
        botId: auth.bot.id,
        botName: auth.bot.name,
        platform: auth.bot.platform,
        transport: 'rest',
        operation: `rest:${route.kind}`,
        targetSummary: auth.error,
        statusCode: auth.status,
        latencyMs: 1,
        cacheStatus: 'BYPASS',
        bytesOut: 0,
        clientHint: auth.clientHint,
        errorMessage: auth.error,
      });
    }
    return sendJson(res, auth.status || 401, {
      error: auth.error || 'unauthorized',
      message:
        auth.status === 429
          ? `Rate limit exceeded. Retry after ${auth.retryAfterSec || 60}s.`
          : auth.status === 403
            ? 'This bot connector key is currently paused.'
            : 'Provide a valid bot key or MCP_SECRET via Authorization: Bearer <secret>, X-API-Key, or ?key=.',
    });
  }

  const started = Date.now();
  const sp = route.url.searchParams;
  const compact = sp.get('compact') === 'true';
  const bypassCache = sp.get('refresh') === 'true';

  const opName =
    route.kind === 'courses'
      ? 'list_courses'
      : route.kind === 'course'
        ? 'get_course_content'
        : route.kind === 'todo'
          ? 'get_todo_and_deadlines'
          : route.kind === 'search'
            ? 'search_classroom'
            : route.kind === 'file'
              ? 'read_file'
              : 'unknown';

  const targetSummary =
    route.kind === 'course'
      ? `course:${route.courseId}`
      : route.kind === 'file'
        ? `file:${route.fileId}`
        : route.kind === 'search'
          ? `q:"${sp.get('query') || ''}"`
          : route.kind === 'todo'
            ? sp.get('status') || 'pending'
            : sp.get('semester') || sp.get('query') || 'active';

  try {
    if (route.kind === 'file' && Array.isArray(auth.bot?.scopes) && !auth.bot.scopes.includes('read_files')) {
      return sendJson(res, 403, { error: 'forbidden', message: 'Bot key lacks read_files scope.' });
    }

    const { result, trace } = await runWithCacheTrace(async () => {
      if (route.kind === 'courses') {
        const includeArchived = sp.get('include_archived') === 'true';
        const data = await listCoursesData({
          query: sp.get('query') || undefined,
          semester: sp.get('semester') || undefined,
          include_archived: includeArchived,
          compact,
          bypassCache,
        });
        return Array.isArray(data) ? { courses: data } : data;
      }

      if (route.kind === 'course') {
        return getCourseContentData({ courseId: route.courseId, compact, bypassCache });
      }

      if (route.kind === 'todo') {
        const daysRaw = sp.get('days_ahead');
        const days_ahead = daysRaw ? Number(daysRaw) : undefined;
        return getTodoAndDeadlinesData({
          status: sp.get('status') || 'pending',
          days_ahead: Number.isFinite(days_ahead) ? days_ahead : undefined,
          courseId: sp.get('courseId') || undefined,
          compact,
          bypassCache,
        });
      }

      if (route.kind === 'search') {
        return searchClassroomData({
          query: sp.get('query') || '',
          courseId: sp.get('courseId') || undefined,
          compact,
          bypassCache,
        });
      }

      if (route.kind === 'file') {
        const maxRaw = sp.get('max_chars');
        const max_chars = maxRaw ? Number.parseInt(maxRaw, 10) : 60000;
        return readFileData({
          fileId: route.fileId,
          max_chars: Number.isFinite(max_chars) && max_chars > 0 ? max_chars : 60000,
          bypassCache,
        });
      }

      return null;
    });

    if (result === null) {
      return sendJson(res, 404, { error: 'not_found', path: route.url.pathname });
    }

    const latencyMs = Date.now() - started;
    const cacheStatus = summarizeTrace(trace);
    const bytesOut = sendJsonCompressed(req, res, 200, result, {
      'X-Cache': cacheStatus,
      'X-Latency-Ms': latencyMs,
    });

    void store.recordUsage({
      botId: auth.bot.id,
      botName: auth.bot.name,
      platform: auth.bot.platform,
      transport: 'rest',
      operation: opName,
      targetSummary,
      statusCode: 200,
      latencyMs,
      cacheStatus,
      bytesOut,
      clientHint: auth.clientHint,
    });
  } catch (e) {
    const latencyMs = Date.now() - started;
    void store.recordUsage({
      botId: auth.bot.id,
      botName: auth.bot.name,
      platform: auth.bot.platform,
      transport: 'rest',
      operation: opName,
      targetSummary,
      statusCode: 500,
      latencyMs,
      cacheStatus: 'BYPASS',
      bytesOut: 0,
      clientHint: auth.clientHint,
      errorMessage: String(e?.message || e),
    });
    return sendJson(res, 500, { error: String(e?.message || e) });
  }
}
