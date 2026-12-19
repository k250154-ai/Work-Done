import { z } from 'zod';
import { runWithCacheTrace, summarizeTrace } from './cache.js';
import { hasScope } from './http.js';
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
} from './notebooklm.js';
import { store } from './store.js';

const READ_ONLY_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
};

const WRITE_ANNOTATIONS = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: true,
};

const mcpText = (v) => ({
  content: [{ type: 'text', text: typeof v === 'string' ? v : JSON.stringify(v) }],
});

const mcpFail = (e) => ({
  isError: true,
  content: [{ type: 'text', text: String(e?.message || e) }],
});

function summarizeNlmArgs(op, args = {}) {
  if (!args) return '';
  if (op === 'list_notebooks') return args.query || 'all';
  if (op === 'get_notebook') return args.notebookId ? `nb:${args.notebookId}` : '';
  if (op === 'search_notebook_sources') return `q:"${args.query || ''}"${args.notebookId ? ` nb:${args.notebookId}` : ''}`;
  if (op === 'read_notebook_source') return `nb:${args.notebookId} src:${args.sourceId}`;
  if (op === 'ask_notebook') return `nb:${args.notebookId}`;
  if (op === 'get_notebook_artifacts') return `nb:${args.notebookId}`;
  if (op === 'create_notebook') return `"${String(args.title || '').slice(0, 40)}"`;
  if (op === 'add_notebook_source') return `nb:${args.notebookId} ${args.kind || 'url'}`;
  if (op === 'add_classroom_file_to_notebook') return `file:${args.fileId} -> nb:${args.notebookId}`;
  if (op === 'generate_audio_overview') return `nb:${args.notebookId} ${args.format || 'deep_dive'}`;
  return '';
}

export function registerNotebookLmMcpTools(server, { bot, transport, resolveClientHint }) {
  const wrap = (operation, requiredScopes, fn) => async (args) => {
    const started = Date.now();
    try {
      for (const sc of requiredScopes) {
        if (!hasScope(bot, sc)) {
          throw new Error(`Forbidden: this bot key does not have the ${sc} scope. Enable it in the ClassSync Console.`);
        }
      }
      const { result, trace } = await runWithCacheTrace(() => fn(args));
      const payloadBytes = Buffer.byteLength(JSON.stringify(result) || '', 'utf8');
      void store.recordUsage({
        botId: bot.id,
        botName: bot.name,
        platform: bot.platform,
        transport,
        operation,
        targetSummary: summarizeNlmArgs(operation, args),
        statusCode: 200,
        latencyMs: Date.now() - started,
        cacheStatus: summarizeTrace(trace),
        bytesOut: payloadBytes,
        clientHint: resolveClientHint(),
      });
      return result;
    } catch (e) {
      void store.recordUsage({
        botId: bot.id,
        botName: bot.name,
        platform: bot.platform,
        transport,
        operation,
        targetSummary: summarizeNlmArgs(operation, args),
        statusCode: /Forbidden/i.test(String(e?.message)) ? 403 : 500,
        latencyMs: Date.now() - started,
        cacheStatus: 'BYPASS',
        bytesOut: 0,
        clientHint: resolveClientHint(),
        errorMessage: String(e?.message || e),
      });
      return mcpFail(e);
    }
  };

  // ---- Read tools (read_notebooklm) ----
  server.registerTool(
    'list_notebooks',
    {
      description: 'List the user’s Google NotebookLM notebooks (via notebooklm-py) with IDs, titles, and source counts.',
      inputSchema: {
        query: z.string().optional().describe('Optional keyword filter for notebook title'),
        compact: z.boolean().optional().describe('Strip verbose fields to reduce tokens'),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    wrap('list_notebooks', ['read_notebooklm'], async (args) => mcpText(await listNotebooksData(args)))
  );

  server.registerTool(
    'get_notebook',
    {
      description: 'Inspect a NotebookLM notebook including its full list of sources and studio artifacts.',
      inputSchema: {
        notebookId: z.string().describe('Notebook ID from list_notebooks'),
        compact: z.boolean().optional().describe('Omit empty fields'),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    wrap('get_notebook', ['read_notebooklm'], async (args) => mcpText(await getNotebookData(args)))
  );

  server.registerTool(
    'search_notebook_sources',
    {
      description: 'Search across NotebookLM source titles (and optionally parsed fulltext) in one notebook or across all notebooks.',
      inputSchema: {
        query: z.string().min(1).describe('Keyword or phrase to search'),
        notebookId: z.string().optional().describe('Optional single notebook ID to search inside'),
        include_fulltext: z.boolean().optional().describe('Also scan indexed source fulltext (slower)'),
        compact: z.boolean().optional().describe('Omit verbose URLs/fields'),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    wrap('search_notebook_sources', ['read_notebooklm'], async (args) =>
      mcpText(await searchNotebookSourcesData(args))
    )
  );

  server.registerTool(
    'read_notebook_source',
    {
      description: 'Read the parsed fulltext content of a specific source inside a NotebookLM notebook.',
      inputSchema: {
        notebookId: z.string().describe('Notebook ID'),
        sourceId: z.string().describe('Source ID from get_notebook or search_notebook_sources'),
        max_chars: z.number().int().positive().optional().describe('Max characters to return (default 60000)'),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    wrap('read_notebook_source', ['read_notebooklm'], async (args) =>
      mcpText(await readNotebookSourceData(args))
    )
  );

  server.registerTool(
    'ask_notebook',
    {
      description: 'Ask a grounded RAG question against a NotebookLM notebook and receive a cited answer.',
      inputSchema: {
        notebookId: z.string().describe('Notebook ID'),
        question: z.string().min(1).describe('Question to ask NotebookLM'),
        conversationId: z.string().optional().describe('Optional conversation ID to continue a thread'),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    wrap('ask_notebook', ['read_notebooklm'], async (args) => mcpText(await askNotebookData(args)))
  );

  server.registerTool(
    'get_notebook_artifacts',
    {
      description: 'List studio artifacts (such as Audio Overviews) for a notebook with generation status and download path.',
      inputSchema: {
        notebookId: z.string().describe('Notebook ID'),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    wrap('get_notebook_artifacts', ['read_notebooklm'], async (args) =>
      mcpText(await getNotebookArtifactsData(args))
    )
  );

  // ---- Write tools (write_notebooklm) ----
  server.registerTool(
    'create_notebook',
    {
      description: 'Create a new Google NotebookLM notebook.',
      inputSchema: {
        title: z.string().min(1).max(120).describe('Title for the new notebook'),
      },
      annotations: WRITE_ANNOTATIONS,
    },
    wrap('create_notebook', ['write_notebooklm'], async (args) => mcpText(await createNotebookData(args)))
  );

  server.registerTool(
    'add_notebook_source',
    {
      description: 'Add a web URL, YouTube video link, or pasted text note as a source in a NotebookLM notebook.',
      inputSchema: {
        notebookId: z.string().describe('Target notebook ID'),
        kind: z.enum(['url', 'text']).optional().describe('Source type (default "url")'),
        url: z.string().optional().describe('Web page or YouTube URL (required when kind="url")'),
        title: z.string().optional().describe('Optional display title'),
        text: z.string().optional().describe('Raw note text (required when kind="text")'),
      },
      annotations: WRITE_ANNOTATIONS,
    },
    wrap('add_notebook_source', ['write_notebooklm'], async (args) => mcpText(await addNotebookSourceData(args)))
  );

  server.registerTool(
    'add_classroom_file_to_notebook',
    {
      description:
        'Send a Google Classroom Drive attachment (`fileId`) straight into a NotebookLM notebook. Tries direct Drive import first and automatically falls back to uploading bytes via Classroom OAuth if accounts differ.',
      inputSchema: {
        notebookId: z.string().describe('Target NotebookLM notebook ID'),
        fileId: z.string().describe('Google Drive fileId from Classroom tools'),
        title: z.string().optional().describe('Optional custom source title'),
      },
      annotations: WRITE_ANNOTATIONS,
    },
    wrap('add_classroom_file_to_notebook', ['read_files', 'write_notebooklm'], async (args) =>
      mcpText(await addClassroomFileToNotebookData(args))
    )
  );

  server.registerTool(
    'generate_audio_overview',
    {
      description:
        'Start generating an async Audio Overview podcast for a NotebookLM notebook. Returns a taskId immediately—poll get_notebook_artifacts until status is completed.',
      inputSchema: {
        notebookId: z.string().describe('Notebook ID'),
        format: z.enum(['deep_dive', 'brief', 'critique', 'debate']).optional().describe('Podcast format'),
        length: z.enum(['short', 'default', 'long']).optional().describe('Podcast duration'),
        instructions: z.string().optional().describe('Optional focus prompt for the hosts'),
        language: z.string().optional().describe('Language code (default "en")'),
      },
      annotations: WRITE_ANNOTATIONS,
    },
    wrap('generate_audio_overview', ['write_notebooklm'], async (args) =>
      mcpText(await generateAudioOverviewData(args))
    )
  );

  // Resource & workflow prompts for NotebookLM + Classroom combo
  server.registerResource(
    'notebooklm-notebooks',
    'notebooklm://notebooks',
    {
      title: 'Google NotebookLM Notebooks',
      description: 'Live catalog of NotebookLM notebooks connected via notebooklm-py',
      mimeType: 'application/json',
    },
    async () => {
      if (!hasScope(bot, 'read_notebooklm')) {
        throw new Error('Forbidden: this bot key does not have the read_notebooklm scope.');
      }
      const notebooks = await listNotebooksData({ compact: false });
      return {
        contents: [
          {
            uri: 'notebooklm://notebooks',
            mimeType: 'application/json',
            text: JSON.stringify(notebooks, null, 2),
          },
        ],
      };
    }
  );

  server.registerPrompt(
    'lecture_to_podcast',
    {
      description: 'Pull lecture slides from Google Classroom into a NotebookLM notebook and generate an Audio Overview.',
      argsSchema: {
        course_query: z.string().describe('Course name or abbreviation (e.g. "DS", "OS")'),
        notebook_title: z.string().optional().describe('Optional new notebook title'),
      },
    },
    async ({ course_query, notebook_title }) => ({
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text: `Find recent lecture PDFs/slides for "${course_query}" using \`list_course_files\`, locate or create a NotebookLM notebook${notebook_title ? ` titled "${notebook_title}"` : ''}, import the top relevant files via \`add_classroom_file_to_notebook\`, and call \`generate_audio_overview\` with a clear study focus.`,
          },
        },
      ],
    })
  );
}
