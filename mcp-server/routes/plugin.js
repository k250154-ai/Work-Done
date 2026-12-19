import { runWithCacheTrace, summarizeTrace } from '../lib/cache.js';
import {
  batchReadFilesData,
  getCourseContentData,
  getGradesSummaryData,
  getRecentAnnouncementsData,
  getTodoAndDeadlinesData,
  listCourseFilesData,
  listCoursesData,
  readFileData,
  searchClassroomData,
} from '../lib/classroom.js';
import {
  addClassroomFileToNotebookData,
  addNotebookSourceData,
  askNotebookData,
  createNotebookData,
  generateAudioOverviewData,
  getNotebookArtifactsData,
  getNotebookData,
  listNotebooksData,
  readNotebookSourceData,
  searchNotebookSourcesData,
} from '../lib/notebooklm.js';
import {
  applyCors,
  authenticateBot,
  hasScope,
  inferOrigin,
  readJsonBody,
  sendJson,
  sendJsonCompressed,
} from '../lib/http.js';
import { getEnv, isCloudflareRuntime } from '../lib/runtime.js';
import { store } from '../lib/store.js';

function buildOpenApiSpec(origin) {
  return {
    openapi: '3.1.0',
    info: {
      title: 'ClassSync Google Classroom & NotebookLM Hub',
      version: '2.0.0',
      description:
        'Cloudflare-optimized AI agent plugin and REST API for Google Classroom (courses, assignments, deadlines, grades, announcements, Drive attachment extraction) and Google NotebookLM via teng-lin/notebooklm-py (notebooks, sources, fulltext search, grounded Q&A, Classroom-to-NotebookLM import, and async Audio Overviews).',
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
      '/api/course': {
        get: {
          operationId: 'getCourseContentByQuery',
          summary: 'Get topics, coursework, materials, and announcements by courseId or fuzzy course_query',
          parameters: [
            {
              name: 'courseId',
              in: 'query',
              required: false,
              schema: { type: 'string' },
              description: 'Course ID from listCourses',
            },
            {
              name: 'course_query',
              in: 'query',
              required: false,
              schema: { type: 'string' },
              description: 'Fuzzy class name or abbreviation (e.g. "Data Structures", "DS")',
            },
            {
              name: 'include_archived',
              in: 'query',
              required: false,
              schema: { type: 'boolean' },
            },
            {
              name: 'compact',
              in: 'query',
              required: false,
              schema: { type: 'boolean' },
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
          summary: 'Get upcoming, assigned, missing/overdue, or completed assignments across courses or one class',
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
              name: 'course_query',
              in: 'query',
              required: false,
              schema: { type: 'string' },
              description: 'Optional fuzzy class name/abbreviation filter',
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
          summary: 'Search coursework, materials, and announcements by keyword, optionally scoped to a specific class',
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
              name: 'course_query',
              in: 'query',
              required: false,
              schema: { type: 'string' },
              description: 'Optional fuzzy class name/abbreviation scope (e.g. "Data Structures", "DS")',
            },
            {
              name: 'kind',
              in: 'query',
              required: false,
              schema: { type: 'string', enum: ['all', 'courseWork', 'material', 'announcement'], default: 'all' },
              description: 'Filter item kind',
            },
            {
              name: 'only_with_files',
              in: 'query',
              required: false,
              schema: { type: 'boolean' },
              description: 'Set true to return only matches that have attachments',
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
      '/api/files': {
        get: {
          operationId: 'listCourseFiles',
          summary: 'List all attached Drive files, images, PDFs, slides, code files, and links inside a class',
          parameters: [
            {
              name: 'courseId',
              in: 'query',
              required: false,
              schema: { type: 'string' },
              description: 'Google Classroom course ID',
            },
            {
              name: 'course_query',
              in: 'query',
              required: false,
              schema: { type: 'string' },
              description: 'Fuzzy class name or abbreviation',
            },
            {
              name: 'kind',
              in: 'query',
              required: false,
              schema: { type: 'string', enum: ['all', 'courseWork', 'material', 'announcement'], default: 'all' },
            },
            {
              name: 'file_type',
              in: 'query',
              required: false,
              schema: {
                type: 'string',
                enum: ['all', 'driveFile', 'image', 'pdf', 'doc', 'slides', 'sheet', 'code', 'youtube', 'link', 'form'],
                default: 'all',
              },
            },
            {
              name: 'query',
              in: 'query',
              required: false,
              schema: { type: 'string' },
              description: 'Optional filename/title keyword filter',
            },
            {
              name: 'compact',
              in: 'query',
              required: false,
              schema: { type: 'boolean' },
            },
          ],
          responses: {
            200: {
              description: 'Flattened list of files/attachments with fileIds',
              content: { 'application/json': { schema: { type: 'object' } } },
            },
          },
        },
      },
      '/api/files/batch': {
        post: {
          operationId: 'batchReadFiles',
          summary: 'Read up to 5 Google Drive files in parallel by fileIds',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['fileIds'],
                  properties: {
                    fileIds: {
                      type: 'array',
                      items: { type: 'string' },
                      minItems: 1,
                      maxItems: 5,
                    },
                    max_chars_each: { type: 'integer', default: 20000 },
                  },
                },
              },
            },
          },
          responses: {
            200: {
              description: 'Extracted file texts and/or image payloads',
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
      '/api/announcements': {
        get: {
          operationId: 'getRecentAnnouncements',
          summary: 'Fetch recent instructor announcements across courses or a specific class',
          parameters: [
            { name: 'courseId', in: 'query', required: false, schema: { type: 'string' } },
            { name: 'course_query', in: 'query', required: false, schema: { type: 'string' } },
            { name: 'days_back', in: 'query', required: false, schema: { type: 'number', default: 14 } },
            { name: 'limit', in: 'query', required: false, schema: { type: 'integer', default: 25 } },
            { name: 'compact', in: 'query', required: false, schema: { type: 'boolean' } },
          ],
          responses: {
            200: {
              description: 'Announcements newest-first with attachment fileIds',
              content: { 'application/json': { schema: { type: 'object' } } },
            },
          },
        },
      },
      '/api/grades': {
        get: {
          operationId: 'getGradesSummary',
          summary: 'Summarize returned/graded assignments across courses or a specific class',
          parameters: [
            { name: 'courseId', in: 'query', required: false, schema: { type: 'string' } },
            { name: 'course_query', in: 'query', required: false, schema: { type: 'string' } },
            { name: 'include_archived', in: 'query', required: false, schema: { type: 'boolean' } },
            { name: 'compact', in: 'query', required: false, schema: { type: 'boolean' } },
          ],
          responses: {
            200: {
              description: 'Per-course and overall grade summary',
              content: { 'application/json': { schema: { type: 'object' } } },
            },
          },
        },
      },
      '/api/notebooklm/notebooks': {
        get: {
          operationId: 'listNotebooks',
          summary: 'List Google NotebookLM notebooks (requires read_notebooklm scope)',
          parameters: [
            { name: 'query', in: 'query', required: false, schema: { type: 'string' } },
            { name: 'compact', in: 'query', required: false, schema: { type: 'boolean' } },
          ],
          responses: {
            200: { description: 'List of notebooks', content: { 'application/json': { schema: { type: 'object' } } } },
          },
        },
        post: {
          operationId: 'createNotebook',
          summary: 'Create a new Google NotebookLM notebook (requires write_notebooklm scope)',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { type: 'object', required: ['title'], properties: { title: { type: 'string' } } },
              },
            },
          },
          responses: {
            201: { description: 'Created notebook', content: { 'application/json': { schema: { type: 'object' } } } },
          },
        },
      },
      '/api/notebooklm/notebooks/{notebookId}': {
        get: {
          operationId: 'getNotebook',
          summary: 'Inspect a NotebookLM notebook and its sources (requires read_notebooklm scope)',
          parameters: [
            { name: 'notebookId', in: 'path', required: true, schema: { type: 'string' } },
            { name: 'compact', in: 'query', required: false, schema: { type: 'boolean' } },
          ],
          responses: {
            200: { description: 'Notebook detail and sources', content: { 'application/json': { schema: { type: 'object' } } } },
          },
        },
      },
      '/api/notebooklm/notebooks/{notebookId}/search': {
        get: {
          operationId: 'searchNotebookSources',
          summary: 'Search sources inside a notebook (requires read_notebooklm scope)',
          parameters: [
            { name: 'notebookId', in: 'path', required: true, schema: { type: 'string' } },
            { name: 'query', in: 'query', required: true, schema: { type: 'string' } },
            { name: 'include_fulltext', in: 'query', required: false, schema: { type: 'boolean' } },
            { name: 'compact', in: 'query', required: false, schema: { type: 'boolean' } },
          ],
          responses: {
            200: { description: 'Matching sources and snippets', content: { 'application/json': { schema: { type: 'object' } } } },
          },
        },
      },
      '/api/notebooklm/search': {
        get: {
          operationId: 'searchAllNotebookSources',
          summary: 'Search sources across all NotebookLM notebooks (requires read_notebooklm scope)',
          parameters: [
            { name: 'query', in: 'query', required: true, schema: { type: 'string' } },
            { name: 'notebookId', in: 'query', required: false, schema: { type: 'string' } },
            { name: 'include_fulltext', in: 'query', required: false, schema: { type: 'boolean' } },
            { name: 'compact', in: 'query', required: false, schema: { type: 'boolean' } },
          ],
          responses: {
            200: { description: 'Matching sources across notebooks', content: { 'application/json': { schema: { type: 'object' } } } },
          },
        },
      },
      '/api/notebooklm/notebooks/{notebookId}/sources/{sourceId}': {
        get: {
          operationId: 'readNotebookSource',
          summary: 'Read extracted fulltext of a NotebookLM source (requires read_notebooklm scope)',
          parameters: [
            { name: 'notebookId', in: 'path', required: true, schema: { type: 'string' } },
            { name: 'sourceId', in: 'path', required: true, schema: { type: 'string' } },
            { name: 'max_chars', in: 'query', required: false, schema: { type: 'integer', default: 60000 } },
          ],
          responses: {
            200: { description: 'Extracted source text', content: { 'application/json': { schema: { type: 'object' } } } },
          },
        },
      },
      '/api/notebooklm/notebooks/{notebookId}/sources': {
        post: {
          operationId: 'addNotebookSource',
          summary: 'Add a URL or pasted text source to a notebook (requires write_notebooklm scope)',
          parameters: [{ name: 'notebookId', in: 'path', required: true, schema: { type: 'string' } }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    kind: { type: 'string', enum: ['url', 'text'], default: 'url' },
                    url: { type: 'string' },
                    title: { type: 'string' },
                    text: { type: 'string' },
                  },
                },
              },
            },
          },
          responses: {
            201: { description: 'Added source', content: { 'application/json': { schema: { type: 'object' } } } },
          },
        },
      },
      '/api/notebooklm/notebooks/{notebookId}/from-classroom': {
        post: {
          operationId: 'addClassroomFileToNotebook',
          summary: 'Send a Google Classroom Drive file into a NotebookLM notebook (requires read_files + write_notebooklm)',
          parameters: [{ name: 'notebookId', in: 'path', required: true, schema: { type: 'string' } }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['fileId'],
                  properties: {
                    fileId: { type: 'string' },
                    title: { type: 'string' },
                  },
                },
              },
            },
          },
          responses: {
            201: { description: 'Imported source metadata and transferMode', content: { 'application/json': { schema: { type: 'object' } } } },
          },
        },
      },
      '/api/notebooklm/notebooks/{notebookId}/ask': {
        post: {
          operationId: 'askNotebook',
          summary: 'Ask a grounded question against a NotebookLM notebook (requires read_notebooklm scope)',
          parameters: [{ name: 'notebookId', in: 'path', required: true, schema: { type: 'string' } }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['question'],
                  properties: {
                    question: { type: 'string' },
                    conversationId: { type: 'string' },
                  },
                },
              },
            },
          },
          responses: {
            200: { description: 'Grounded answer and citations', content: { 'application/json': { schema: { type: 'object' } } } },
          },
        },
      },
      '/api/notebooklm/notebooks/{notebookId}/artifacts': {
        get: {
          operationId: 'getNotebookArtifacts',
          summary: 'List NotebookLM artifacts such as Audio Overviews (requires read_notebooklm scope)',
          parameters: [{ name: 'notebookId', in: 'path', required: true, schema: { type: 'string' } }],
          responses: {
            200: { description: 'Artifacts and download paths', content: { 'application/json': { schema: { type: 'object' } } } },
          },
        },
      },
      '/api/notebooklm/notebooks/{notebookId}/audio': {
        post: {
          operationId: 'generateAudioOverview',
          summary: 'Trigger an async NotebookLM Audio Overview generation job (requires write_notebooklm scope)',
          parameters: [{ name: 'notebookId', in: 'path', required: true, schema: { type: 'string' } }],
          requestBody: {
            required: false,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    format: { type: 'string', enum: ['deep_dive', 'brief', 'critique', 'debate'], default: 'deep_dive' },
                    length: { type: 'string', enum: ['short', 'default', 'long'], default: 'default' },
                    instructions: { type: 'string' },
                    language: { type: 'string', default: 'en' },
                  },
                },
              },
            },
          },
          responses: {
            202: { description: 'Audio generation job started', content: { 'application/json': { schema: { type: 'object' } } } },
          },
        },
      },
    },
  };
}

function buildAiPluginManifest(origin) {
  return {
    schema_version: 'v1',
    name_for_human: 'ClassSync Classroom & NotebookLM',
    name_for_model: 'classsync_hub',
    description_for_human:
      'Access Google Classroom courses, deadlines, grades, and files alongside Google NotebookLM notebooks, Q&A, and Audio Overviews.',
    description_for_model:
      'Connects AI assistants to Google Classroom (courses, assignments, deadlines, grades, announcements, Drive attachment extraction) and Google NotebookLM via teng-lin/notebooklm-py (list/inspect/create notebooks, search/read sources, grounded Q&A, import Classroom files into notebooks, and trigger/check Audio Overviews).',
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
  const method = (req.method || 'GET').toUpperCase();

  if (explicit === 'openapi' || path === '/openapi.json') return { kind: 'openapi', url };
  if (explicit === 'ai-plugin' || path === '/.well-known/ai-plugin.json') return { kind: 'ai-plugin', url };
  if (explicit === 'health' || path === '/api/health') return { kind: 'health', url };

  if (explicit === 'courses' || path === '/api/courses') return { kind: 'courses', url };
  if (explicit === 'course' || path === '/api/course' || path.startsWith('/api/courses/')) {
    const courseId =
      req.query?.courseId ||
      url.searchParams.get('courseId') ||
      (path.startsWith('/api/courses/') ? decodeURIComponent(path.slice('/api/courses/'.length)) : undefined);
    return { kind: 'course', courseId, url };
  }
  if (explicit === 'todo' || path === '/api/todo') return { kind: 'todo', url };
  if (explicit === 'search' || path === '/api/search') return { kind: 'search', url };
  if (explicit === 'announcements' || path === '/api/announcements') return { kind: 'announcements', url };
  if (explicit === 'grades' || path === '/api/grades') return { kind: 'grades', url };

  if (explicit === 'files-batch' || (path === '/api/files/batch' && method === 'POST')) {
    return { kind: 'files-batch', url };
  }
  if (explicit === 'files-list' || path === '/api/files') {
    return { kind: 'files-list', url };
  }
  if (explicit === 'file' || path.startsWith('/api/files/')) {
    const fileId =
      req.query?.fileId ||
      url.searchParams.get('fileId') ||
      decodeURIComponent(path.slice('/api/files/'.length));
    return { kind: 'file', fileId, url };
  }

  // NotebookLM REST routes
  if (path === '/api/notebooklm/notebooks' && method === 'GET') return { kind: 'nlm-list', url };
  if (path === '/api/notebooklm/notebooks' && method === 'POST') return { kind: 'nlm-create', url };
  if (path === '/api/notebooklm/search' && method === 'GET') return { kind: 'nlm-search', url };

  const nlmSourceMatch = /^\/api\/notebooklm\/notebooks\/([^/]+)\/sources\/([^/]+)$/.exec(path);
  if (nlmSourceMatch && method === 'GET') {
    return {
      kind: 'nlm-source-read',
      notebookId: decodeURIComponent(nlmSourceMatch[1]),
      sourceId: decodeURIComponent(nlmSourceMatch[2]),
      url,
    };
  }
  const nlmSubMatch = /^\/api\/notebooklm\/notebooks\/([^/]+)\/(search|ask|artifacts|sources|from-classroom|audio)$/.exec(path);
  if (nlmSubMatch) {
    const notebookId = decodeURIComponent(nlmSubMatch[1]);
    const sub = nlmSubMatch[2];
    if (sub === 'search' && method === 'GET') return { kind: 'nlm-search', notebookId, url };
    if (sub === 'artifacts' && method === 'GET') return { kind: 'nlm-artifacts', notebookId, url };
    if (sub === 'ask' && method === 'POST') return { kind: 'nlm-ask', notebookId, url };
    if (sub === 'sources' && method === 'POST') return { kind: 'nlm-source-add', notebookId, url };
    if (sub === 'from-classroom' && method === 'POST') return { kind: 'nlm-from-classroom', notebookId, url };
    if (sub === 'audio' && method === 'POST') return { kind: 'nlm-audio', notebookId, url };
  }
  const nlmNbMatch = /^\/api\/notebooklm\/notebooks\/([^/]+)$/.exec(path);
  if (nlmNbMatch && method === 'GET') {
    return { kind: 'nlm-get', notebookId: decodeURIComponent(nlmNbMatch[1]), url };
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
    const notebooklm = await store.getNotebookLmStatus();
    const bots = await store.listBots();
    return sendJson(res, 200, {
      ok: true,
      service: 'classsync-mcp-plugin',
      version: '2.0.0',
      toolsCount: 19,
      runtime: isCloudflareRuntime() ? 'cloudflare-workers' : 'node',
      googleConfigured: oauth.connected,
      oauthMode: oauth.mode,
      notebooklmConfigured: notebooklm.configured,
      notebooklmMode: notebooklm.transport,
      notebooklmStatus: notebooklm.status,
      authConfigured: Boolean(getEnv('MCP_SECRET')) || bots.length > 0,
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
  const includeArchived = sp.get('include_archived') === 'true';
  const courseQuery = sp.get('course_query') || undefined;

  const opMap = {
    courses: 'list_courses',
    course: 'get_course_content',
    todo: 'get_todo_and_deadlines',
    search: 'search_classroom',
    'files-list': 'list_course_files',
    'files-batch': 'batch_read_files',
    file: 'read_file',
    announcements: 'get_recent_announcements',
    grades: 'get_grades_summary',
    'nlm-list': 'list_notebooks',
    'nlm-get': 'get_notebook',
    'nlm-search': 'search_notebook_sources',
    'nlm-source-read': 'read_notebook_source',
    'nlm-ask': 'ask_notebook',
    'nlm-artifacts': 'get_notebook_artifacts',
    'nlm-create': 'create_notebook',
    'nlm-source-add': 'add_notebook_source',
    'nlm-from-classroom': 'add_classroom_file_to_notebook',
    'nlm-audio': 'generate_audio_overview',
  };
  const opName = opMap[route.kind] || 'unknown';

  const targetSummary =
    route.kind === 'course'
      ? route.courseId
        ? `course:${route.courseId}`
        : `course~"${courseQuery || ''}"`
      : route.kind === 'file'
        ? `file:${route.fileId}`
        : route.kind === 'files-batch'
          ? 'batch_files'
          : route.kind === 'files-list'
            ? sp.get('courseId') || courseQuery || 'files'
            : route.kind === 'search'
              ? `q:"${sp.get('query') || ''}"`
              : route.kind === 'todo'
                ? sp.get('status') || 'pending'
                : route.kind === 'announcements'
                  ? courseQuery || sp.get('courseId') || 'recent'
                  : route.kind === 'grades'
                    ? courseQuery || sp.get('courseId') || 'all'
                    : route.kind.startsWith('nlm-')
                      ? route.notebookId
                        ? `nb:${route.notebookId}`
                        : sp.get('query') || 'notebooks'
                      : sp.get('semester') || sp.get('query') || 'active';

  const NLM_READ_KINDS = new Set(['nlm-list', 'nlm-get', 'nlm-search', 'nlm-source-read', 'nlm-ask', 'nlm-artifacts']);
  const NLM_WRITE_KINDS = new Set(['nlm-create', 'nlm-source-add', 'nlm-from-classroom', 'nlm-audio']);

  try {
    if (
      (route.kind === 'file' || route.kind === 'files-batch') &&
      !hasScope(auth.bot, 'read_files')
    ) {
      return sendJson(res, 403, { error: 'forbidden', message: 'Bot key lacks read_files scope.' });
    }
    if (NLM_READ_KINDS.has(route.kind) && !hasScope(auth.bot, 'read_notebooklm')) {
      return sendJson(res, 403, { error: 'forbidden', message: 'Bot key lacks read_notebooklm scope.' });
    }
    if (NLM_WRITE_KINDS.has(route.kind) && !hasScope(auth.bot, 'write_notebooklm')) {
      return sendJson(res, 403, { error: 'forbidden', message: 'Bot key lacks write_notebooklm scope.' });
    }
    if (route.kind === 'nlm-from-classroom' && !hasScope(auth.bot, 'read_files')) {
      return sendJson(res, 403, { error: 'forbidden', message: 'Bot key lacks read_files scope required to import Classroom Drive files.' });
    }

    let statusCode = 200;
    const { result, trace } = await runWithCacheTrace(async () => {
      if (route.kind === 'courses') {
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
        return getCourseContentData({
          courseId: route.courseId || undefined,
          course_query: courseQuery,
          include_archived: includeArchived,
          compact,
          bypassCache,
        });
      }

      if (route.kind === 'todo') {
        const daysRaw = sp.get('days_ahead');
        const days_ahead = daysRaw ? Number(daysRaw) : undefined;
        return getTodoAndDeadlinesData({
          status: sp.get('status') || 'pending',
          days_ahead: Number.isFinite(days_ahead) ? days_ahead : undefined,
          courseId: sp.get('courseId') || undefined,
          course_query: courseQuery,
          include_archived: includeArchived,
          compact,
          bypassCache,
        });
      }

      if (route.kind === 'search') {
        return searchClassroomData({
          query: sp.get('query') || '',
          courseId: sp.get('courseId') || undefined,
          course_query: courseQuery,
          kind: sp.get('kind') || 'all',
          only_with_files: sp.get('only_with_files') === 'true',
          include_archived: includeArchived,
          compact,
          bypassCache,
        });
      }

      if (route.kind === 'files-list') {
        return listCourseFilesData({
          courseId: sp.get('courseId') || undefined,
          course_query: courseQuery,
          kind: sp.get('kind') || 'all',
          file_type: sp.get('file_type') || 'all',
          query: sp.get('query') || undefined,
          include_archived: includeArchived,
          compact,
          bypassCache,
        });
      }

      if (route.kind === 'files-batch') {
        const body = await readJsonBody(req);
        return batchReadFilesData({
          fileIds: body.fileIds,
          max_chars_each: body.max_chars_each,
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

      if (route.kind === 'announcements') {
        const daysRaw = sp.get('days_back');
        const limitRaw = sp.get('limit');
        const days_back = daysRaw !== null ? Number(daysRaw) : 14;
        const limit = limitRaw ? Number.parseInt(limitRaw, 10) : 25;
        return getRecentAnnouncementsData({
          courseId: sp.get('courseId') || undefined,
          course_query: courseQuery,
          days_back: Number.isFinite(days_back) ? days_back : 14,
          limit: Number.isFinite(limit) ? limit : 25,
          include_archived: includeArchived,
          compact,
          bypassCache,
        });
      }

      if (route.kind === 'grades') {
        return getGradesSummaryData({
          courseId: sp.get('courseId') || undefined,
          course_query: courseQuery,
          include_archived: includeArchived,
          compact,
          bypassCache,
        });
      }

      // ---- NotebookLM Handlers ----
      if (route.kind === 'nlm-list') {
        const notebooks = await listNotebooksData({
          query: sp.get('query') || undefined,
          compact,
          bypassCache,
        });
        return { notebooks };
      }

      if (route.kind === 'nlm-get') {
        return getNotebookData({ notebookId: route.notebookId, compact, bypassCache });
      }

      if (route.kind === 'nlm-search') {
        return searchNotebookSourcesData({
          query: sp.get('query') || '',
          notebookId: route.notebookId || sp.get('notebookId') || undefined,
          include_fulltext: sp.get('include_fulltext') === 'true',
          compact,
          bypassCache,
        });
      }

      if (route.kind === 'nlm-source-read') {
        const maxRaw = sp.get('max_chars');
        const max_chars = maxRaw ? Number.parseInt(maxRaw, 10) : 60000;
        return readNotebookSourceData({
          notebookId: route.notebookId,
          sourceId: route.sourceId,
          max_chars: Number.isFinite(max_chars) && max_chars > 0 ? max_chars : 60000,
          bypassCache,
        });
      }

      if (route.kind === 'nlm-ask') {
        const body = await readJsonBody(req);
        return askNotebookData({
          notebookId: route.notebookId,
          question: body.question,
          conversationId: body.conversationId || null,
        });
      }

      if (route.kind === 'nlm-artifacts') {
        return getNotebookArtifactsData({ notebookId: route.notebookId, bypassCache });
      }

      if (route.kind === 'nlm-create') {
        const body = await readJsonBody(req);
        statusCode = 201;
        return createNotebookData({ title: body.title });
      }

      if (route.kind === 'nlm-source-add') {
        const body = await readJsonBody(req);
        statusCode = 201;
        return addNotebookSourceData({
          notebookId: route.notebookId,
          kind: body.kind || 'url',
          url: body.url,
          title: body.title,
          text: body.text,
        });
      }

      if (route.kind === 'nlm-from-classroom') {
        const body = await readJsonBody(req);
        statusCode = 201;
        return addClassroomFileToNotebookData({
          notebookId: route.notebookId,
          fileId: body.fileId,
          title: body.title,
        });
      }

      if (route.kind === 'nlm-audio') {
        const body = await readJsonBody(req);
        statusCode = 202;
        return generateAudioOverviewData({
          notebookId: route.notebookId,
          format: body.format || 'deep_dive',
          length: body.length || 'default',
          instructions: body.instructions || '',
          language: body.language || 'en',
        });
      }

      return null;
    });

    if (result === null) {
      return sendJson(res, 404, { error: 'not_found', path: route.url.pathname });
    }

    const latencyMs = Date.now() - started;
    const cacheStatus = summarizeTrace(trace);
    const bytesOut = sendJsonCompressed(req, res, statusCode, result, {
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
      statusCode,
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
