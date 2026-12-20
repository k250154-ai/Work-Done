import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { zipSync, strToU8 } from 'fflate';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

process.env.MCP_SECRET = 'testsecret';
process.env.GOOGLE_CLIENT_ID = 'id';
process.env.GOOGLE_CLIENT_SECRET = 's';
process.env.GOOGLE_REFRESH_TOKEN = 'r';
process.env.CLASSSYNC_DATA_DIR = path.join(os.tmpdir(), `classsync-test-${Date.now()}`);

const docx = zipSync({
  'word/document.xml': strToU8(
    '<w:document><w:p><w:t>Syllabus</w:t></w:p><w:p><w:t>Arrays &amp; Lists</w:t></w:p></w:document>'
  ),
});

const xlsx = zipSync({
  'xl/sharedStrings.xml': strToU8('<sst><si><t>Topic</t></si><si><t>Week 1</t></si></sst>'),
  'xl/worksheets/sheet1.xml': strToU8(
    '<worksheet><sheetData><row><c t="s"><v>0</v></c><c t="inlineStr"><is><t>Weight</t></is></c></row><row><c t="s"><v>1</v></c><c><v>15</v></c></row></sheetData></worksheet>'
  ),
});

const now = new Date();
const tomorrow = new Date(now.getTime() + 86_400_000);
const lastWeek = new Date(now.getTime() - 7 * 86_400_000);
const toDueDate = (d) => ({ year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() });

const realFetch = globalThis.fetch;
const json = (o, status = 200) =>
  new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } });

let googleCourseFetches = 0;
let googleCourse1ContentFetches = 0;
let bridgeUploadCalls = 0;
let bridgeDriveDirectCalls = 0;
let failNextDirectDrive = false;

const mockNotebooks = [
  {
    id: 'nb1',
    title: 'Data Structures Midterm',
    sourceCount: 1,
    sources: [
      {
        id: 'src1',
        title: 'AVL Trees Notes',
        type: 'pdf',
        status: 'ready',
        url: 'https://example.com/avl.pdf',
      },
    ],
  },
];

const mockArtifacts = [
  {
    id: 'art1',
    title: 'AVL Deep Dive',
    kind: 'audio',
    status: 'completed',
  },
];

const MOCK_BRIDGE_ORIGIN = 'https://bridge.test.internal';
const MOCK_BRIDGE_SECRET = 'br_super_secret_xyz';

function handleMockBridgeRequest(u, init = {}) {
  const url = new URL(u);
  const method = String(init.method || 'GET').toUpperCase();
  const headers = new Headers(init.headers || {});
  if (headers.get('authorization') !== `Bearer ${MOCK_BRIDGE_SECRET}`) {
    return json({ detail: 'unauthorized' }, 401);
  }
  const p = url.pathname;
  if (p === '/health' && method === 'GET') {
    return json({ ok: true, runtime: 'notebooklm-py-mock', authOk: true });
  }
  if (p === '/notebooks' && method === 'GET') {
    return json({ notebooks: mockNotebooks });
  }
  if (p === '/notebooks' && method === 'POST') {
    const body = JSON.parse(String(init.body || '{}'));
    const created = { id: `nb_${mockNotebooks.length + 1}`, title: body.title, sourceCount: 0, sources: [] };
    mockNotebooks.push(created);
    return json(created, 201);
  }
  const artDl = /^\/notebooks\/([^/]+)\/artifacts\/([^/]+)\/download$/.exec(p);
  if (artDl && method === 'GET') {
    const fakeM4a = new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112, 77, 52, 65, 32]);
    return new Response(fakeM4a, {
      status: 200,
      headers: {
        'content-type': 'audio/mp4',
        'content-disposition': `attachment; filename="${artDl[2]}.m4a"`,
        'content-length': String(fakeM4a.byteLength),
      },
    });
  }
  const srcFt = /^\/notebooks\/([^/]+)\/sources\/([^/]+)\/fulltext$/.exec(p);
  if (srcFt && method === 'GET') {
    const sid = decodeURIComponent(srcFt[2]);
    return json({
      title: sid === 'src1' ? 'AVL Trees Notes' : sid,
      mimeType: 'text/plain',
      text: sid === 'src1'
        ? 'AVL trees maintain strict balance factor between -1 and +1 using LL, RR, LR, RL rotations.'
        : 'Generic imported syllabus text without rotation keywords.',
    });
  }
  const sub = /^\/notebooks\/([^/]+)\/(sources\/drive|sources\/upload|sources|ask|artifacts|audio)$/.exec(p);
  if (sub) {
    const nbId = decodeURIComponent(sub[1]);
    const action = sub[2];
    const nb = mockNotebooks.find((n) => n.id === nbId) || mockNotebooks[0];
    if (action === 'sources/drive' && method === 'POST') {
      bridgeDriveDirectCalls += 1;
      if (failNextDirectDrive) {
        failNextDirectDrive = false;
        return json({ detail: 'cross-account permission denied' }, 403);
      }
      const body = JSON.parse(String(init.body || '{}'));
      const src = { id: `drv_${body.fileId}`, title: body.title, type: 'drive', status: 'ready' };
      nb.sources.push(src);
      nb.sourceCount = nb.sources.length;
      return json(src, 201);
    }
    if (action === 'sources/upload' && method === 'POST') {
      bridgeUploadCalls += 1;
      const body = JSON.parse(String(init.body || '{}'));
      assert.ok(body.contentBase64 && body.contentBase64.length > 0);
      const src = { id: `upl_${nb.sources.length + 1}`, title: body.title, type: 'file', status: 'ready' };
      nb.sources.push(src);
      nb.sourceCount = nb.sources.length;
      return json(src, 201);
    }
    if (action === 'sources' && method === 'POST') {
      const body = JSON.parse(String(init.body || '{}'));
      const src = { id: `src_${nb.sources.length + 1}`, title: body.title || body.url || 'Note', type: body.kind || 'url', url: body.url, status: 'ready' };
      nb.sources.push(src);
      nb.sourceCount = nb.sources.length;
      return json(src, 201);
    }
    if (action === 'ask' && method === 'POST') {
      const body = JSON.parse(String(init.body || '{}'));
      return json({
        answer: `Grounded answer for: ${body.question}`,
        conversationId: body.conversationId || 'conv_123',
        references: [{ title: 'AVL Trees Notes', citedText: 'balance factor between -1 and +1' }],
      });
    }
    if (action === 'artifacts' && method === 'GET') {
      return json({ artifacts: mockArtifacts });
    }
    if (action === 'audio' && method === 'POST') {
      const body = JSON.parse(String(init.body || '{}'));
      const art = { id: `art_${mockArtifacts.length + 1}`, title: `${body.format || 'deep_dive'} audio`, kind: 'audio', status: 'in_progress' };
      mockArtifacts.push(art);
      return json({ taskId: art.id, status: 'in_progress' }, 202);
    }
  }
  const nbGet = /^\/notebooks\/([^/]+)$/.exec(p);
  if (nbGet && method === 'GET') {
    const nb = mockNotebooks.find((n) => n.id === decodeURIComponent(nbGet[1]));
    if (!nb) return json({ detail: 'not found' }, 404);
    return json(nb);
  }
  return json({ detail: 'unknown mock bridge route' }, 404);
}

globalThis.fetch = async (url, init) => {
  const u = String(url);
  if (u.startsWith(MOCK_BRIDGE_ORIGIN)) {
    return handleMockBridgeRequest(u, init);
  }
  if (u.startsWith('https://oauth2.googleapis.com/token')) {
    return json({ access_token: 'tok', expires_in: 3600 });
  }
  if (u.includes('classroom.googleapis.com/v1/courses?')) {
    googleCourseFetches += 1;
    return json({
      courses: [
        {
          id: '1',
          name: 'Data Structures - Spring 2026',
          section: 'BSCS-4A',
          courseState: 'ACTIVE',
          creationTime: '2026-01-15T08:00:00Z',
          alternateLink: 'https://classroom.google.com/c/1',
        },
        {
          id: '2',
          name: 'Linear Algebra',
          section: 'Spring 2025',
          courseState: 'ACTIVE',
          creationTime: '2025-01-20T08:00:00Z',
          alternateLink: 'https://classroom.google.com/c/2',
        },
      ],
    });
  }
  if (u.includes('/courses/1/courseWorkMaterials')) {
    return json({
      courseWorkMaterial: [
        {
          id: 'M1',
          title: 'Syllabus',
          description: 'Weekly outline & grading',
          materials: [
            { driveFile: { driveFile: { id: 'F1', title: 'Outline', alternateLink: 'http://d' } } },
            { link: { url: 'http://x', title: 'X' } },
          ],
        },
      ],
    });
  }
  if (u.includes('/courses/1/courseWork/-/studentSubmissions')) {
    return json({
      studentSubmissions: [
        { id: 'S1', courseWorkId: 'A1', state: 'CREATED', late: false },
        { id: 'S2', courseWorkId: 'A2', state: 'TURNED_IN', assignedGrade: 95 },
      ],
    });
  }
  if (u.includes('/courses/1/courseWork')) {
    googleCourse1ContentFetches += 1;
    return json({
      courseWork: [
        {
          id: 'A1',
          title: 'Binary Trees Lab',
          description: 'Implement AVL rotations',
          workType: 'ASSIGNMENT',
          maxPoints: 100,
          dueDate: toDueDate(tomorrow),
          dueTime: { hours: 18, minutes: 59 },
          alternateLink: 'https://classroom.google.com/c/1/a/A1',
        },
        {
          id: 'A2',
          title: 'Linked List Quiz',
          workType: 'ASSIGNMENT',
          maxPoints: 100,
          dueDate: toDueDate(lastWeek),
          alternateLink: 'https://classroom.google.com/c/1/a/A2',
        },
      ],
    });
  }
  if (u.includes('/courses/2/courseWork/-/studentSubmissions')) {
    return json({ studentSubmissions: [] });
  }
  if (u.includes('/courses/2/courseWork')) {
    return json({
      courseWork: [
        {
          id: 'B1',
          title: 'Overdue Eigenvalues HW',
          workType: 'ASSIGNMENT',
          dueDate: toDueDate(lastWeek),
          alternateLink: 'https://classroom.google.com/c/2/a/B1',
        },
      ],
    });
  }
  if (u.includes('/courses/1/announcements')) {
    return json({
      announcements: [
        {
          id: 'AN1',
          text: 'Midterm review slides and whiteboard photo attached!',
          creationTime: new Date(now.getTime() - 2 * 86_400_000).toISOString(),
          alternateLink: 'https://classroom.google.com/c/1/p/AN1',
          materials: [
            { driveFile: { driveFile: { id: 'IMG1', title: 'board.png', alternateLink: 'http://img' } } },
            { driveFile: { driveFile: { id: 'DRW1', title: 'diagram', alternateLink: 'http://drw' } } },
            { driveFile: { driveFile: { id: 'SH1', title: 'solution.py', alternateLink: 'http://py' } } },
          ],
        },
      ],
    });
  }
  if (u.includes('/courses/1/topics')) {
    return json({ error: { message: 'topics disabled' } }, 403);
  }
  if (u.includes('/topics') || u.includes('/courseWorkMaterials') || u.includes('/announcements')) {
    return json({});
  }
  if (u.includes('/drive/v3/files/W1?alt=media')) return new Response(docx);
  if (u.includes('/drive/v3/files/W1')) {
    return json({
      id: 'W1',
      name: 'o.docx',
      mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    });
  }
  if (u.includes('/drive/v3/files/X1?alt=media')) return new Response(xlsx);
  if (u.includes('/drive/v3/files/X1')) {
    return json({
      id: 'X1',
      name: 'grading.xlsx',
      mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
  }
  if (u.includes('/drive/v3/files/IMG1?alt=media')) {
    return new Response(Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]));
  }
  if (u.includes('/drive/v3/files/IMG1')) {
    return json({ id: 'IMG1', name: 'board.png', mimeType: 'image/png', size: '8' });
  }
  if (u.includes('/drive/v3/files/DRW1/export')) {
    return new Response(Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]));
  }
  if (u.includes('/drive/v3/files/DRW1')) {
    return json({ id: 'DRW1', name: 'diagram', mimeType: 'application/vnd.google-apps.drawing' });
  }
  if (u.includes('/drive/v3/files/SH1')) {
    return json({
      id: 'SH1',
      name: 'solution.py',
      mimeType: 'application/vnd.google-apps.shortcut',
      shortcutDetails: { targetId: 'PY1', targetMimeType: 'application/octet-stream' },
    });
  }
  if (u.includes('/drive/v3/files/PY1?alt=media')) {
    return new Response('def solve():\n    return 42\n');
  }
  if (u.includes('/drive/v3/files/PY1')) {
    return json({ id: 'PY1', name: 'solution.py', mimeType: 'application/octet-stream' });
  }
  if (u.includes('/drive/v3/files/F1/export')) return new Response('Course Outline: Week 1 ...');
  if (u.includes('/drive/v3/files/F1')) {
    return json({ id: 'F1', name: 'Outline', mimeType: 'application/vnd.google-apps.document' });
  }
  if (u.includes('googleapis.com')) throw new Error('unexpected ' + u);
  return realFetch(url, init);
};

const { createAppServer, default: defaultHandler } = await import('../server.js');
const { default: worker } = await import('../worker.js');
assert.equal(typeof defaultHandler, 'function');
assert.equal(typeof worker.fetch, 'function');
const { store } = await import('../lib/store.js');
const { classroomCache } = await import('../lib/cache.js');
store.resetForTests();
classroomCache.clear();

const srv = createAppServer();
await new Promise((r) => srv.listen(0, r));
const origin = `http://localhost:${srv.address().port}`;
const mcpBase = `${origin}/mcp`;

try {
  // 1. Web UI static serving & Auth/CORS checks
  const htmlRes = await realFetch(`${origin}/`);
  assert.equal(htmlRes.status, 200);
  assert.match(await htmlRes.text(), /ClassSync Hub/);
  assert.equal((await realFetch(`${origin}/styles.css`)).status, 200);
  assert.equal((await realFetch(`${origin}/app.js`)).status, 200);
  assert.equal((await realFetch(`${origin}/favicon.svg`)).status, 200);
  assert.equal((await realFetch(`${origin}/favicon.ico`)).status, 204);

  const preflight = await realFetch(mcpBase, { method: 'OPTIONS' });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), '*');
  assert.equal((await realFetch(`${mcpBase}?key=wrong`, { method: 'POST' })).status, 401);
  assert.equal((await realFetch(`${origin}/api/courses`)).status, 401);
  assert.equal((await realFetch(`${origin}/api/notebooklm/notebooks`)).status, 401);
  assert.equal((await realFetch(`${origin}/api/admin/bots`)).status, 401);

  // 2. Public discovery & health endpoints
  const health = await (await realFetch(`${origin}/api/health`)).json();
  assert.equal(health.ok, true);
  assert.equal(health.version, '2.0.0');
  assert.equal(health.googleConfigured, true);
  assert.equal(health.toolsCount, 19);
  const openapi = await (await realFetch(`${origin}/openapi.json`)).json();
  assert.equal(openapi.openapi, '3.1.0');
  assert.equal(openapi.servers[0].url, origin);
  assert.ok(openapi.paths['/api/courses']);
  assert.ok(openapi.paths['/api/files']);
  assert.ok(openapi.paths['/api/notebooklm/notebooks']);
  assert.ok(openapi.paths['/api/notebooklm/notebooks/{notebookId}/from-classroom']);
  assert.ok(openapi.paths['/api/notebooklm/notebooks/{notebookId}/audio']);
  const manifest = await (await realFetch(`${origin}/.well-known/ai-plugin.json`)).json();
  assert.equal(manifest.api.url, `${origin}/openapi.json`);

  // 3. Admin login + CSRF same-origin enforcement + NotebookLM config
  const badLogin = await realFetch(`${origin}/api/admin/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'wronguser', password: ['aliabbas', '6622'].join('') }),
  });
  assert.equal(badLogin.status, 401);

  const loginRes = await realFetch(`${origin}/api/admin/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'aliabbas', password: 'testsecret' }),
  });
  assert.equal(loginRes.status, 200);
  const adminCookie = loginRes.headers.get('set-cookie').split(';')[0];

  // Cross-origin cookie mutation blocked
  const csrfBlocked = await realFetch(`${origin}/api/admin/bots`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: adminCookie, origin: 'https://evil.example' },
    body: JSON.stringify({ name: 'Evil', platform: 'custom' }),
  });
  assert.equal(csrfBlocked.status, 403);

  // Configure NotebookLM bridge & verify secrets never leak
  const nlmCfgRes = await realFetch(`${origin}/api/admin/notebooklm/config`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: adminCookie },
    body: JSON.stringify({
      mode: 'remote',
      bridgeUrl: MOCK_BRIDGE_ORIGIN,
      bridgeSecret: MOCK_BRIDGE_SECRET,
      authJson: JSON.stringify({ cookies: [{ name: 'SID', value: 'TOP_SECRET_COOKIE' }] }),
    }),
  });
  assert.equal(nlmCfgRes.status, 200);
  const nlmCfgBody = await nlmCfgRes.text();
  assert.equal(nlmCfgBody.includes(MOCK_BRIDGE_SECRET), false);
  assert.equal(nlmCfgBody.includes('TOP_SECRET_COOKIE'), false);

  const nlmTest = await (
    await realFetch(`${origin}/api/admin/notebooklm/test`, { method: 'POST', headers: { cookie: adminCookie } })
  ).json();
  assert.equal(nlmTest.ok, true);
  assert.equal(nlmTest.notebookCount, 1);

  const nlmExport = await (
    await realFetch(`${origin}/api/admin/notebooklm/env-export`, { headers: { cookie: adminCookie } })
  ).json();
  assert.equal(nlmExport.envText.includes('TOP_SECRET_COOKIE'), false);
  assert.equal(nlmExport.envText.includes(MOCK_BRIDGE_SECRET), false);
  assert.match(nlmExport.wranglerCommands, /wrangler secret put NOTEBOOKLM_AUTH_JSON/);
  assert.match(nlmExport.wranglerCommands, /vercel env add NOTEBOOKLM_AUTH_JSON/);

  // 4. Bot provisioning with granular scopes + rate limit + cache coalescing
  const claudeCreated = await (
    await realFetch(`${origin}/api/admin/bots`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: adminCookie },
      body: JSON.stringify({
        name: 'Claude Classroom Only',
        platform: 'claude',
        rateLimitPerMin: 3,
        scopes: ['read_classroom', 'read_files'],
      }),
    })
  ).json();
  const claudeBot = claudeCreated.bot;
  const claudeToken = claudeCreated.token;
  assert.ok(claudeToken.startsWith('cs_clau_'));

  // Bot without read_notebooklm gets 403 on NotebookLM routes
  const deniedNlm = await realFetch(`${origin}/api/notebooklm/notebooks`, {
    headers: { authorization: `Bearer ${claudeToken}` },
  });
  assert.equal(deniedNlm.status, 403);

  const coursesMiss = await realFetch(`${origin}/api/courses?semester=Spring%202026`, {
    headers: { authorization: `Bearer ${claudeToken}` },
  });
  assert.equal(coursesMiss.status, 200);
  assert.equal(coursesMiss.headers.get('x-cache'), 'MISS');
  assert.equal(googleCourseFetches, 1);

  const coursesHit = await realFetch(`${origin}/api/courses?semester=Spring%202026`, {
    headers: { authorization: `Bearer ${claudeToken}` },
  });
  assert.equal(coursesHit.status, 200);
  assert.equal(coursesHit.headers.get('x-cache'), 'HIT');
  assert.equal(googleCourseFetches, 1);

  // 3rd request within 1 min triggers rate limit (429)
  const rateLimited = await realFetch(`${origin}/api/courses`, {
    headers: { authorization: `Bearer ${claudeToken}` },
  });
  assert.equal(rateLimited.status, 429);

  // Read-only NotebookLM bot cannot write
  const readerBot = await (
    await realFetch(`${origin}/api/admin/bots`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: adminCookie },
      body: JSON.stringify({
        name: 'NotebookLM Reader',
        platform: 'chatgpt',
        rateLimitPerMin: 0,
        scopes: ['read_classroom', 'read_notebooklm'],
      }),
    })
  ).json();
  assert.equal(
    (await realFetch(`${origin}/api/notebooklm/notebooks`, { headers: { authorization: `Bearer ${readerBot.token}` } })).status,
    200
  );
  assert.equal(
    (
      await realFetch(`${origin}/api/notebooklm/notebooks`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${readerBot.token}` },
        body: JSON.stringify({ title: 'Should Fail' }),
      })
    ).status,
    403
  );

  // Full-scope bot (all 4 scopes)
  const chatgptCreated = await (
    await realFetch(`${origin}/api/admin/bots`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: adminCookie },
      body: JSON.stringify({
        name: 'ChatGPT Full Hub',
        platform: 'chatgpt',
        rateLimitPerMin: 0,
        scopes: ['read_classroom', 'read_files', 'read_notebooklm', 'write_notebooklm'],
      }),
    })
  ).json();
  const chatgptToken = chatgptCreated.token;

  // Concurrent requests to course 1 coalesce
  const [c1a, c1b] = await Promise.all([
    realFetch(`${origin}/api/courses/1`, { headers: { 'x-api-key': chatgptToken } }),
    realFetch(`${origin}/api/courses/1`, { headers: { 'x-api-key': chatgptToken } }),
  ]);
  assert.equal(c1a.status, 200);
  assert.equal(c1b.status, 200);
  assert.equal(googleCourse1ContentFetches, 1);

  // 5. Classroom -> NotebookLM import (both direct and OAuth upload fallback) + streaming audio download
  const directImport = await (
    await realFetch(`${origin}/api/notebooklm/notebooks/nb1/from-classroom`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${chatgptToken}` },
      body: JSON.stringify({ fileId: 'F1', title: 'Course Outline' }),
    })
  ).json();
  assert.equal(directImport.transferMode, 'direct-drive');
  assert.equal(bridgeDriveDirectCalls, 1);

  failNextDirectDrive = true;
  const fallbackImport = await (
    await realFetch(`${origin}/api/notebooklm/notebooks/nb1/from-classroom`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${chatgptToken}` },
      body: JSON.stringify({ fileId: 'W1', title: 'Syllabus DOCX' }),
    })
  ).json();
  assert.equal(fallbackImport.transferMode, 'oauth-upload-fallback');
  assert.equal(bridgeUploadCalls, 1);

  // Audio Overview generation (202) and streaming download
  const genAudioRes = await realFetch(`${origin}/api/notebooklm/notebooks/nb1/audio`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${chatgptToken}` },
    body: JSON.stringify({ format: 'brief', length: 'short', instructions: 'Exam recap' }),
  });
  assert.equal(genAudioRes.status, 202);

  const audioDl = await realFetch(`${origin}/api/notebooklm/notebooks/nb1/artifacts/art1/download`, {
    headers: { authorization: `Bearer ${chatgptToken}` },
  });
  assert.equal(audioDl.status, 200);
  assert.equal(audioDl.headers.get('content-type'), 'audio/mp4');
  assert.equal((await audioDl.arrayBuffer()).byteLength, 12);

  // Admin preview download denied without cookie
  assert.equal((await realFetch(`${origin}/api/admin/notebooklm/notebooks/nb1/artifacts/art1/download`)).status, 401);
  // Admin preview download succeeds with cookie
  const adminAudioDl = await realFetch(`${origin}/api/admin/notebooklm/notebooks/nb1/artifacts/art1/download`, {
    headers: { cookie: adminCookie },
  });
  assert.equal(adminAudioDl.status, 200);
  assert.equal(adminAudioDl.headers.get('content-type'), 'audio/mp4');

  // 6. MCP Streamable HTTP: 19 tools + scope denial + Classroom & NotebookLM calls
  const scopedClient = new Client({ name: 'Reader-Only', version: '2.0.0' });
  await scopedClient.connect(new StreamableHTTPClientTransport(new URL(`${mcpBase}/${readerBot.token}`)));
  const deniedMcp = await scopedClient.callTool({ name: 'create_notebook', arguments: { title: 'Blocked' } });
  assert.equal(deniedMcp.isError, true);
  assert.match(deniedMcp.content[0].text, /write_notebooklm/);
  await scopedClient.close();

  const client = new Client({ name: 'ChatGPT-Full', version: '2.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${mcpBase}/${chatgptToken}`)));
  const listedTools = (await client.listTools()).tools;
  assert.equal(listedTools.length, 19);

  const lc = JSON.parse((await client.callTool({ name: 'list_courses', arguments: { query: 'data' } })).content[0].text);
  assert.deepEqual(lc.map((c) => c.name), ['Data Structures - Spring 2026']);

  const nbs = JSON.parse((await client.callTool({ name: 'list_notebooks', arguments: {} })).content[0].text);
  assert.equal(nbs[0].id, 'nb1');

  const nlmSearch = JSON.parse(
    (await client.callTool({ name: 'search_notebook_sources', arguments: { query: 'balance factor', include_fulltext: true } })).content[0].text
  );
  assert.equal(nlmSearch.count, 1);

  const nlmAsk = JSON.parse(
    (await client.callTool({ name: 'ask_notebook', arguments: { notebookId: 'nb1', question: 'Explain AVL?' } })).content[0].text
  );
  assert.match(nlmAsk.answer, /Explain AVL/);

  const rf = await client.callTool({ name: 'read_file', arguments: { fileId: 'F1' } });
  assert.match(rf.content[0].text, /Course Outline: Week 1/);

  const wf = await client.callTool({ name: 'read_file', arguments: { fileId: 'W1' } });
  assert.match(wf.content[0].text, /Syllabus\s+Arrays & Lists/);

  const xf = await client.callTool({ name: 'read_file', arguments: { fileId: 'X1' } });
  assert.match(xf.content[0].text, /Topic\tWeight/);

  const imgf = await client.callTool({ name: 'read_file', arguments: { fileId: 'IMG1' } });
  assert.equal(imgf.content[1].type, 'image');

  const prompts = await client.listPrompts();
  assert.equal(prompts.prompts.length, 4);
  const resources = await client.listResources();
  assert.ok(resources.resources.some((r) => r.uri === 'classroom://courses'));
  assert.ok(resources.resources.some((r) => r.uri === 'notebooklm://notebooks'));
  await client.close();

  // 7. OAuth 2.1 Discovery + Consent Checkboxes + PKCE token with NotebookLM scopes
  const prm = await (await realFetch(`${origin}/.well-known/oauth-protected-resource`)).json();
  assert.deepEqual(prm.scopes_supported, ['read_classroom', 'read_files', 'read_notebooklm', 'write_notebooklm']);

  const asm = await (await realFetch(`${origin}/.well-known/oauth-authorization-server`)).json();
  const regRes = await (
    await realFetch(asm.registration_endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        client_name: 'ChatGPT',
        redirect_uris: ['https://chatgpt.com/connector_platform_oauth_redirect'],
      }),
    })
  ).json();
  const verifier = 'pkce-verifier-string-1234567890';
  const challenge = createHash('sha256').update(verifier).digest('base64url');

  const formParams = new URLSearchParams({
    username: 'aliabbas',
    password: ['aliabbas', '6622'].join(''),
    client_id: regRes.client_id,
    redirect_uri: regRes.redirect_uris[0],
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state: 'st123',
  });
  for (const s of ['read_classroom', 'read_files', 'read_notebooklm', 'write_notebooklm']) {
    formParams.append('scopes', s);
  }
  const authSubmitRes = await realFetch(asm.authorization_endpoint, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: formParams,
  });
  assert.equal(authSubmitRes.status, 302);
  const authCode = new URL(authSubmitRes.headers.get('location')).searchParams.get('code');
  const tokenRes = await (
    await realFetch(asm.token_endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code: authCode,
        redirect_uri: regRes.redirect_uris[0],
        code_verifier: verifier,
      }),
    })
  ).json();
  assert.match(tokenRes.scope, /read_notebooklm/);
  assert.match(tokenRes.scope, /write_notebooklm/);

  // 8. Cloudflare Worker entrypoint + Mock KV L2 cache + Service Binding parity check
  store.resetForTests();
  const kvStore = new Map();
  const mockKv = {
    async get(key, type) {
      const val = kvStore.get(key);
      if (val === undefined) return null;
      return type === 'json' ? JSON.parse(val) : val;
    },
    async put(key, val) {
      kvStore.set(key, typeof val === 'string' ? val : JSON.stringify(val));
    },
    async delete(key) {
      kvStore.delete(key);
    },
  };
  const mockEnv = {
    MCP_SECRET: 'testsecret',
    GOOGLE_CLIENT_ID: 'id',
    GOOGLE_CLIENT_SECRET: 's',
    GOOGLE_REFRESH_TOKEN: 'r',
    NOTEBOOKLM_BRIDGE_SECRET: MOCK_BRIDGE_SECRET,
    CLASSSYNC_KV: mockKv,
    NOTEBOOKLM_BRIDGE: {
      async fetch(req) {
        const u = new URL(req.url);
        const body = req.method === 'GET' || req.method === 'HEAD' ? undefined : await req.text();
        return handleMockBridgeRequest(`${MOCK_BRIDGE_ORIGIN}${u.pathname}${u.search}`, {
          method: req.method,
          headers: req.headers,
          body,
        });
      },
    },
    ASSETS: {
      async fetch(req) {
        const p = new URL(req.url).pathname;
        if (p === '/' || p === '/index.html') {
          return new Response('<html>ClassSync Edge</html>', { status: 200, headers: { 'content-type': 'text/html' } });
        }
        return new Response('not found', { status: 404 });
      },
    },
  };
  const pendingWaitUntil = [];
  const mockCtx = { waitUntil: (p) => pendingWaitUntil.push(p) };

  // Worker static asset check
  const edgeHtml = await worker.fetch(new Request('https://hub.example.workers.dev/'), mockEnv, mockCtx);
  assert.equal(edgeHtml.status, 200);
  assert.match(await edgeHtml.text(), /ClassSync Edge/);

  // Worker health check detects cloudflare-workers runtime + service-binding
  const edgeHealth = await (
    await worker.fetch(new Request('https://hub.example.workers.dev/api/health'), mockEnv, mockCtx)
  ).json();
  assert.equal(edgeHealth.runtime, 'cloudflare-workers');
  assert.equal(edgeHealth.notebooklmMode, 'service-binding');
  assert.equal(edgeHealth.toolsCount, 19);

  // Worker L1 miss writes to KV L2, clearing L1 triggers L2-HIT!
  classroomCache.clear();
  const edgeMiss = await worker.fetch(
    new Request('https://hub.example.workers.dev/api/notebooklm/notebooks', {
      headers: { authorization: 'Bearer testsecret' },
    }),
    mockEnv,
    mockCtx
  );
  assert.equal(edgeMiss.status, 200);
  await Promise.allSettled(pendingWaitUntil);
  classroomCache.clear();
  const edgeL2Hit = await worker.fetch(
    new Request('https://hub.example.workers.dev/api/notebooklm/notebooks', {
      headers: { authorization: 'Bearer testsecret' },
    }),
    mockEnv,
    mockCtx
  );
  assert.equal(edgeL2Hit.status, 200);
  assert.equal(edgeL2Hit.headers.get('x-cache'), 'L2-HIT');

  // Worker zero-copy streaming audio download via Service Binding
  const edgeAudio = await worker.fetch(
    new Request('https://hub.example.workers.dev/api/notebooklm/notebooks/nb1/artifacts/art1/download', {
      headers: { authorization: 'Bearer testsecret' },
    }),
    mockEnv,
    mockCtx
  );
  assert.equal(edgeAudio.status, 200);
  assert.equal(edgeAudio.headers.get('content-type'), 'audio/mp4');
  assert.equal((await edgeAudio.arrayBuffer()).byteLength, 12);

  // 9. Local stdio entrypoint smoke verification
  const stdioClient = new Client({ name: 'stdio-smoke', version: '2.0.0' });
  const stdioTransport = new StdioClientTransport({
    command: process.execPath,
    args: ['stdio.js'],
    cwd: process.cwd(),
  });
  await stdioClient.connect(stdioTransport);
  assert.equal((await stdioClient.listTools()).tools.length, 19);
  assert.equal((await stdioClient.listPrompts()).prompts.length, 4);
  await stdioClient.close();

  // 10. Pure JS NotebookLM Engine (notebooklm-js.js) — Zero Python, Vercel & Cloudflare ready
  const {
    clearNotebookLmTokenCache,
    createNotebookLmJsClient,
    NotebookLmAuthError,
    parseNotebookLmAuth,
    RPC_IDS,
    extractYouTubeVideoId,
  } = await import('../lib/notebooklm-js.js');

  assert.equal(extractYouTubeVideoId('https://www.youtube.com/watch?v=dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
  assert.equal(extractYouTubeVideoId('https://youtu.be/abc_123-XYZ'), 'abc_123-XYZ');
  assert.equal(extractYouTubeVideoId('https://example.com/article'), null);

  const sampleAuthJson = JSON.stringify({
    cookies: [
      { name: 'SID', value: 'JS_TEST_SID_SECRET', domain: '.google.com', expires: 9999999999 },
      { name: '__Secure-1PSIDTS', value: 'JS_TEST_PSIDTS', domain: '.google.com', expires: 9999999999 },
      { name: 'EXPIRED', value: 'NO', domain: '.google.com', expires: 100 },
      { name: 'OTHER_HOST', value: 'NO', domain: 'example.com', expires: 9999999999 },
    ],
  });
  const parsedAuth = parseNotebookLmAuth(sampleAuthJson);
  assert.ok(parsedAuth.cookieHeader.includes('SID=JS_TEST_SID_SECRET'));
  assert.equal(parsedAuth.cookieHeader.includes('EXPIRED='), false);
  assert.equal(parsedAuth.cookieHeader.includes('OTHER_HOST='), false);

  assert.throws(() => parseNotebookLmAuth(JSON.stringify({ cookies: [{ name: 'FOO', value: '1', domain: '.google.com' }] })), NotebookLmAuthError);

  const rpcCalls = [];
  let redirectToLogin = false;
  let scottyFinalizedBytes = 0;

  const wrapBatch = (rpcId, payload) => {
    const inner = JSON.stringify([['wrb.fr', rpcId, JSON.stringify(payload), null, null, null, 'generic']]);
    return `)]}'\n${inner.length}\n${inner}\n`;
  };

  const mockNlmFetch = async (urlStr, init = {}) => {
    const u = new URL(urlStr);
    if (redirectToLogin) {
      return { ok: true, status: 200, url: 'https://accounts.google.com/v3/signin/identifier', text: async () => '"SNlM0e":"LOGIN_TRAP"' };
    }
    if (u.pathname === '/') {
      const html = '<html><script>WIZ_global_data = {"SNlM0e":"CSRF_TOKEN_XYZ:123","FdrFJe":"987654321","cfb2h":"boq_labs-tailwind-frontend_20260401.00_p0"};</script></html>';
      return new Response(html, { status: 200, headers: { 'content-type': 'text/html' } });
    }
    if (u.pathname === '/_/LabsTailwindUi/data/batchexecute') {
      const rpcId = u.searchParams.get('rpcids');
      const bodyParams = new URLSearchParams(init.body || '');
      assert.equal(bodyParams.get('at'), 'CSRF_TOKEN_XYZ:123');
      const reqEnvelope = JSON.parse(bodyParams.get('f.req'));
      const sentParams = JSON.parse(reqEnvelope[0][0][1]);
      rpcCalls.push({ rpcId, sentParams });

      if (rpcId === RPC_IDS.LIST_NOTEBOOKS) {
        return new Response(
          wrapBatch(rpcId, [[['CS2001 Pure JS', [[['src-js-1'], 'AVL Notes', [null, null, null, null, 3], [null, 2]]], 'nb-js-1', '📘']]]),
          { status: 200 }
        );
      }
      if (rpcId === RPC_IDS.GET_NOTEBOOK) {
        return new Response(
          wrapBatch(rpcId, [['CS2001 Pure JS', [[['src-js-1'], 'AVL Notes', [null, null, null, null, 3, null, null, ['https://example.com/avl.pdf']], [null, 2]]], 'nb-js-1', '📘']]),
          { status: 200 }
        );
      }
      if (rpcId === RPC_IDS.GET_SOURCE) {
        return new Response(
          wrapBatch(rpcId, [[['src-js-1'], 'AVL Notes', [null, null, null, null, 3]], null, null, [[['AVL trees keep balance factor in {-1,0,1}.']]]]),
          { status: 200 }
        );
      }
      if (rpcId === RPC_IDS.CREATE_NOTEBOOK) {
        return new Response(wrapBatch(rpcId, ['New JS NB', [], 'nb-js-new']), { status: 200 });
      }
      if (rpcId === RPC_IDS.ADD_SOURCE) {
        return new Response(wrapBatch(rpcId, [[[['src-js-added'], 'Added Source', [null, null, null, null, 5], [null, 2]]]]), { status: 200 });
      }
      if (rpcId === RPC_IDS.ADD_SOURCE_FILE) {
        return new Response(wrapBatch(rpcId, [[[['src-js-file'], 'slides.pdf', [null, null, null, null, 3], [null, 1]]]]), { status: 200 });
      }
      if (rpcId === RPC_IDS.LIST_ARTIFACTS) {
        return new Response(
          wrapBatch(rpcId, [[['art-js-1', 'Exam Recap', 1, null, 3, null, [null, null, null, null, null, [['https://lh3.googleusercontent.com/audio-test.m4a', null, 'audio/mp4']]]]]]),
          { status: 200 }
        );
      }
      if (rpcId === RPC_IDS.CREATE_ARTIFACT) {
        return new Response(wrapBatch(rpcId, [['art-js-2', 'New Audio', 1, null, 1]]), { status: 200 });
      }
      throw new Error(`Unexpected RPC: ${rpcId}`);
    }
    if (u.pathname.includes('GenerateFreeFormStreamed')) {
      const inner = JSON.stringify([
        ['AVL trees rebalance using rotations.', null, ['conv-js-99', 'turn-1', 1], null, [null, null, null, [[['chunk-1'], [null, null, 0.9, null, [[['Balance factor stays bounded.']]], ['12345678-1234-1234-1234-1234567890ab']]]]]],
      ]);
      const frame = JSON.stringify([['wrb.fr', null, inner]]);
      return new Response(`)]}'\n${frame.length}\n${frame}\n`, { status: 200 });
    }
    if (u.pathname === '/upload/_/') {
      assert.equal(new Headers(init.headers).get('x-goog-upload-command'), 'start');
      return new Response('', {
        status: 200,
        headers: { 'x-goog-upload-url': 'https://notebooklm.google.com/upload/session-abc' },
      });
    }
    if (u.pathname === '/upload/session-abc') {
      assert.equal(new Headers(init.headers).get('x-goog-upload-command'), 'upload, finalize');
      scottyFinalizedBytes = init.body.byteLength;
      return new Response('ok', { status: 200 });
    }
    if (u.hostname === 'lh3.googleusercontent.com') {
      return new Response(new Uint8Array([0, 0, 0, 20, 102, 116, 121, 112]), {
        status: 200,
        headers: { 'content-type': 'audio/mp4', 'content-length': '8' },
      });
    }
    throw new Error(`Unexpected mockNlmFetch URL: ${urlStr}`);
  };

  clearNotebookLmTokenCache();
  const jsClient = createNotebookLmJsClient({ authJson: sampleAuthJson, fetchImpl: mockNlmFetch });
  const jsHealth = await jsClient.healthCheck();
  assert.equal(jsHealth.runtime, 'notebooklm-js');
  const jsNbs = await jsClient.listNotebooks();
  assert.equal(jsNbs.notebooks[0].id, 'nb-js-1');
  const jsNb = await jsClient.getNotebook('nb-js-1');
  assert.equal(jsNb.sources[0].id, 'src-js-1');
  const jsFt = await jsClient.getSourceFulltext('nb-js-1', 'src-js-1');
  assert.match(jsFt.text, /balance factor/);
  const jsCreated = await jsClient.createNotebook('New JS NB');
  assert.equal(jsCreated.id, 'nb-js-new');
  await jsClient.addSourceUrl('nb-js-1', 'https://youtu.be/dQw4w9WgXcQ');
  const ytCall = rpcCalls.findLast((c) => c.rpcId === RPC_IDS.ADD_SOURCE);
  assert.deepEqual(ytCall.sentParams[0][0][7], ['https://youtu.be/dQw4w9WgXcQ']);
  await jsClient.addSourceText('nb-js-1', 'Notes', 'Hello world');
  await jsClient.addSourceDrive('nb-js-1', 'drive-123', 'Handout', 'application/pdf');
  const jsUploaded = await jsClient.uploadSourceFile('nb-js-1', 'slides.pdf', 'application/pdf', new Uint8Array([1, 2, 3, 4, 5]));
  assert.equal(jsUploaded.id, 'src-js-file');
  assert.equal(scottyFinalizedBytes, 5);
  const jsAsked = await jsClient.askNotebook('nb-js-1', 'How do AVL trees work?');
  assert.match(jsAsked.answer, /rotations/);
  assert.equal(jsAsked.citations[0].sourceId, '12345678-1234-1234-1234-1234567890ab');
  const jsAudioTask = await jsClient.generateAudioOverview('nb-js-1', { format: 'brief', length: 'short' });
  assert.equal(jsAudioTask.taskId, 'art-js-2');
  const jsAudioResp = await jsClient.downloadArtifact('nb-js-1', 'art-js-1');
  assert.equal(jsAudioResp.headers.get('content-type'), 'audio/mp4');
  assert.equal((await jsAudioResp.arrayBuffer()).byteLength, 8);

  // Verify redirect to accounts.google.com raises NotebookLmAuthError without leaking cookies
  clearNotebookLmTokenCache();
  redirectToLogin = true;
  await assert.rejects(
    async () => {
      try {
        await jsClient.healthCheck();
      } catch (err) {
        assert.equal(err.message.includes('JS_TEST_SID_SECRET'), false);
        throw err;
      }
    },
    NotebookLmAuthError
  );

  // Verify auto mode prioritizes pure-JS inside Cloudflare Worker when NOTEBOOKLM_AUTH_JSON is set
  store.resetForTests();
  const jsWorkerEnv = {
    MCP_SECRET: 'testsecret',
    NOTEBOOKLM_AUTH_JSON: sampleAuthJson,
  };
  const jsEdgeHealth = await (
    await worker.fetch(new Request('https://hub.example.workers.dev/api/health'), jsWorkerEnv, mockCtx)
  ).json();
  assert.equal(jsEdgeHealth.runtime, 'cloudflare-workers');
  assert.equal(jsEdgeHealth.notebooklmMode, 'js');

  // 11. Vercel rewrite fix (?__path=...), RotateCookies auto-keepalive, & Auto-Sync Extension
  const vercelSession = await realFetch(`${origin}/api/index?__path=/api/admin/session`);
  assert.equal(vercelSession.status, 200);
  const vercelSessionJson = await vercelSession.json();
  assert.equal(vercelSessionJson.authRequired, true);

  const vercelFav = await realFetch(`${origin}/api/index?__path=/favicon.svg`);
  assert.equal(vercelFav.status, 200);
  assert.match(vercelFav.headers.get('content-type') || '', /image\/svg\+xml/);

  // Test automatic RotateCookies healing + onCookiesRotated persistence
  clearNotebookLmTokenCache();
  let rotatedPersistedJson = '';
  let homeHits = 0;
  const mockRotateFetch = async (urlStr, init = {}) => {
    const u = new URL(urlStr);
    if (u.hostname === 'accounts.google.com' && u.pathname === '/RotateCookies') {
      assert.equal(init.method, 'POST');
      assert.equal(init.body, '[000,"-0000000000000000000"]');
      const h = new Headers();
      h.append('set-cookie', '__Secure-1PSIDTS=FRESH_ROTATED_TS_999; Path=/; Secure; HttpOnly');
      return new Response('["identity.hfcr",600]', { status: 200, headers: h });
    }
    if (u.pathname === '/') {
      homeHits += 1;
      const cookieHdr = new Headers(init.headers).get('cookie') || '';
      if (!cookieHdr.includes('FRESH_ROTATED_TS_999')) {
        return { ok: true, status: 200, url: 'https://accounts.google.com/v3/signin/identifier', text: async () => '' };
      }
      return new Response('<script>WIZ_global_data={"SNlM0e":"HEALED_CSRF","FdrFJe":"111","cfb2h":"bl_ok"};</script>', { status: 200 });
    }
    throw new Error(`Unexpected mockRotateFetch URL: ${urlStr}`);
  };
  const healingClient = createNotebookLmJsClient({
    authJson: JSON.stringify({ cookies: [{ name: 'SID', value: 'KEEP_SID', domain: '.google.com' }] }),
    fetchImpl: mockRotateFetch,
    onCookiesRotated: async (updated) => {
      rotatedPersistedJson = updated;
    },
  });
  const healedHealth = await healingClient.healthCheck();
  assert.equal(healedHealth.ok, true);
  assert.equal(healedHealth.hasPsidts, true);
  assert.ok(rotatedPersistedJson.includes('FRESH_ROTATED_TS_999'));
  assert.ok(homeHits >= 1);

  // Test extension.zip endpoint + scoped sync-token mint/rotate/enforcement
  const unauthZip = await realFetch(`${origin}/api/admin/notebooklm/extension.zip`);
  assert.equal(unauthZip.status, 401);
  const authZip = await realFetch(`${origin}/api/admin/notebooklm/extension.zip`, {
    headers: { cookie: adminCookie },
  });
  assert.equal(authZip.status, 200);
  assert.equal(authZip.headers.get('content-type'), 'application/zip');
  const zipBuf = new Uint8Array(await authZip.arrayBuffer());
  assert.equal(zipBuf[0], 0x50); // 'P'
  assert.equal(zipBuf[1], 0x4b); // 'K'

  const tok1 = await (
    await realFetch(`${origin}/api/admin/notebooklm/sync-token`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: adminCookie },
      body: JSON.stringify({ rotate: false }),
    })
  ).json();
  assert.ok(tok1.token.startsWith('cs_nlmsync_'));

  // Sync token must NOT grant access to general admin endpoints
  const syncDeniedBots = await realFetch(`${origin}/api/admin/bots`, {
    headers: { 'x-sync-token': tok1.token },
  });
  assert.equal(syncDeniedBots.status, 401);

  // Rotate token -> old token stops working on sync-cookies
  const tok2 = await (
    await realFetch(`${origin}/api/admin/notebooklm/sync-token`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: adminCookie },
      body: JSON.stringify({ rotate: true }),
    })
  ).json();
  assert.notEqual(tok1.token, tok2.token);
  const revokedSync = await realFetch(`${origin}/api/admin/notebooklm/sync-cookies`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-sync-token': tok1.token },
    body: JSON.stringify({ cookies: [{ name: 'SID', value: 'S1', domain: '.google.com' }] }),
  });
  assert.equal(revokedSync.status, 401);

  // Valid rotated sync token rejects invalid cookies with 400 (not 401)
  const badCookiesSync = await realFetch(`${origin}/api/admin/notebooklm/sync-cookies`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-sync-token': tok2.token },
    body: JSON.stringify({ cookies: [{ name: 'IRRELEVANT', value: '1', domain: '.google.com' }] }),
  });
  assert.equal(badCookiesSync.status, 400);

  // 12. Regression tests for SNlM0e extraction, cookie path/partition precedence,
  //     manual redirect Set-Cookie merging, location=unsupported + seedTokens fallback,
  //     and generated extension background.js syntax + extractWiz parsing.
  const { extractWizField } = await import('../lib/notebooklm-js.js');
  const { buildNotebookLmExtensionFiles } = await import('../lib/notebooklm-extension.js');

  assert.equal(extractWizField('{"SNlM0e":"PLAIN_TOKEN:1"}', 'SNlM0e'), 'PLAIN_TOKEN:1');
  assert.equal(extractWizField('{\\"SNlM0e\\":\\"ESCAPED_TOKEN:2\\"}', 'SNlM0e'), 'ESCAPED_TOKEN:2');
  assert.equal(extractWizField('&quot;SNlM0e&quot;:&quot;ENTITY_TOKEN:3&quot;', 'SNlM0e'), 'ENTITY_TOKEN:3');

  // Verify subpath & partitioned cookies never clobber root '/' cookies
  const mixedAuth = parseNotebookLmAuth(JSON.stringify({
    cookies: [
      { name: 'SID', value: 'ROOT_SID', domain: '.google.com', path: '/' },
      { name: 'SID', value: 'SUBPATH_BAD', domain: '.google.com', path: '/ServiceLogin' },
      { name: 'SID', value: 'PART_BAD', domain: '.google.com', path: '/', partitionKey: { topLevelSite: 'https://other.site' } },
      { name: '__Secure-1PSIDTS', value: 'FRESH_TS', domain: '.google.com', path: '/' },
      { name: 'OSID', value: 'HOST_OSID', domain: 'notebooklm.google.com', path: '/' },
    ],
  }));
  assert.equal(mixedAuth.jar.get('SID').value, 'ROOT_SID');
  assert.equal(mixedAuth.hasPsidts, true);
  assert.equal(mixedAuth.hasOsid, true);

  // Verify fresh cookies with __Secure-1PSIDTS do NOT trigger premature RotateCookies before GET /
  clearNotebookLmTokenCache();
  let prematureRotateCalls = 0;
  const freshFetch = async (urlStr) => {
    const u = new URL(urlStr);
    if (u.pathname === '/RotateCookies') {
      prematureRotateCalls += 1;
      return new Response('', { status: 200 });
    }
    return new Response('<html><script>WIZ_global_data={"SNlM0e":"DIRECT_FRESH_CSRF","FdrFJe":"55","cfb2h":"bl_fresh"};</script></html>', { status: 200 });
  };
  const freshClient = createNotebookLmJsClient({
    authJson: JSON.stringify({
      cookies: [
        { name: 'SID', value: 'S_OK', domain: '.google.com', path: '/' },
        { name: '__Secure-1PSIDTS', value: 'TS_OK', domain: '.google.com', path: '/' },
      ],
    }),
    fetchImpl: freshFetch,
  });
  const freshHealth = await freshClient.healthCheck();
  assert.equal(freshHealth.ok, true);
  assert.equal(prematureRotateCalls, 0);

  // Verify manual 302 redirect merges OSID Set-Cookie and succeeds
  clearNotebookLmTokenCache();
  let redirectStep = 0;
  const redirectFetch = async (urlStr, init = {}) => {
    const u = new URL(urlStr);
    const cookieHdr = new Headers(init.headers).get('cookie') || '';
    if (u.pathname === '/RotateCookies') return new Response('', { status: 204 });
    if (u.hostname === 'notebook.google.com' && redirectStep === 0) {
      redirectStep = 1;
      const h = new Headers({ location: 'https://accounts.google.com/ServiceLogin?passive=1&continue=https://notebook.google.com/' });
      return new Response('', { status: 302, headers: h });
    }
    if (u.hostname === 'accounts.google.com' && u.pathname === '/ServiceLogin') {
      const h = new Headers({ location: 'https://notebook.google.com/' });
      h.append('set-cookie', 'OSID=BOUNCED_OSID; Path=/; Secure; HttpOnly');
      return new Response('', { status: 302, headers: h });
    }
    if (u.hostname === 'notebook.google.com' && cookieHdr.includes('OSID=BOUNCED_OSID')) {
      return new Response('<script>WIZ_global_data={"SNlM0e":"BOUNCE_CSRF","FdrFJe":"77","cfb2h":"bl_b"};</script>', { status: 200 });
    }
    return new Response('<html><title>Marketing</title></html>', { status: 200 });
  };
  const redirectClient = createNotebookLmJsClient({
    authJson: JSON.stringify({
      cookies: [
        { name: 'SID', value: 'S_OK', domain: '.google.com', path: '/' },
        { name: '__Secure-1PSIDTS', value: 'TS_OK', domain: '.google.com', path: '/' },
      ],
    }),
    fetchImpl: redirectFetch,
  });
  const redirectHealth = await redirectClient.healthCheck();
  assert.equal(redirectHealth.ok, true);

  // Verify ?location=unsupported reports clear diagnostic AND uses seedTokens fallback when provided
  clearNotebookLmTokenCache();
  const unsupportedFetch = async (urlStr) => {
    const u = new URL(urlStr);
    if (u.pathname === '/RotateCookies') return new Response('', { status: 204 });
    if (u.pathname === '/') {
      return new Response('', { status: 302, headers: { location: 'https://notebooklm.google.com/?location=unsupported' } });
    }
    if (u.pathname === '/_/LabsTailwindUi/data/batchexecute') {
      return new Response(wrapBatch(u.searchParams.get('rpcids'), []), { status: 200 });
    }
    return new Response('', { status: 302, headers: { location: 'https://notebooklm.google.com/?location=unsupported' } });
  };
  const blockedClient = createNotebookLmJsClient({
    authJson: JSON.stringify({
      cookies: [
        { name: 'SID', value: 'S_OK', domain: '.google.com', path: '/' },
        { name: '__Secure-1PSIDTS', value: 'TS_OK', domain: '.google.com', path: '/' },
      ],
    }),
    fetchImpl: unsupportedFetch,
  });
  await assert.rejects(
    () => blockedClient.healthCheck(),
    /location=unsupported/i
  );

  const seededClient = createNotebookLmJsClient({
    authJson: JSON.stringify({
      cookies: [
        { name: 'SID', value: 'S_OK', domain: '.google.com', path: '/' },
        { name: '__Secure-1PSIDTS', value: 'TS_OK', domain: '.google.com', path: '/' },
      ],
    }),
    seedTokens: { csrfToken: 'SEED_CSRF_999', sessionId: '1234', buildLabel: 'boq_test' },
    fetchImpl: unsupportedFetch,
  });
  assert.equal((await seededClient.healthCheck()).ok, true);
  assert.deepEqual((await seededClient.listNotebooks()).notebooks, []);

  // Verify generated extension background.js parses cleanly and extractWiz works
  const extFiles = buildNotebookLmExtensionFiles({ defaultHubUrl: 'https://hub.test' });
  const bgSource = new TextDecoder().decode(extFiles['background.js']);
  // Compile check (throws SyntaxError if any regex/template escaping broke)
  new Function('chrome', 'fetch', bgSource);
  const extractFnMatch = /function extractWiz\(html, key\) \{[\s\S]*?\n\}/.exec(bgSource);
  assert.ok(extractFnMatch, 'extractWiz helper missing from generated background.js');
  const extractWizFromExt = new Function('return ' + extractFnMatch[0])();
  assert.equal(extractWizFromExt('{"SNlM0e":"EXT_PLAIN:1"}', 'SNlM0e'), 'EXT_PLAIN:1');
  assert.equal(extractWizFromExt('{\\"SNlM0e\\":\\"EXT_ESC:2\\"}', 'SNlM0e'), 'EXT_ESC:2');

  // Verify failed sync-cookies preserves an already connected session
  await store.saveNotebookLmConfig({
    mode: 'js',
    authJson: JSON.stringify({
      cookies: [{ name: 'SID', value: 'EXISTING_GOOD_SID', domain: '.google.com', path: '/' }],
    }),
  });
  await store.updateNotebookLmHealth({ status: 'connected', notebookCount: 3 });
  const failSyncResp = await (
    await realFetch(`${origin}/api/admin/notebooklm/sync-cookies`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-sync-token': tok2.token },
      body: JSON.stringify({
        cookies: [
          { name: 'SID', value: 'BAD_NEW_SID', domain: '.google.com', path: '/' },
          { name: '__Secure-1PSIDTS', value: 'BAD_TS', domain: '.google.com', path: '/' },
        ],
      }),
    })
  ).json();
  assert.equal(failSyncResp.ok, false);
  assert.equal(failSyncResp.preservedExisting, true);
  assert.equal((await store.getEffectiveNotebookLmConfig()).authJson.includes('EXISTING_GOOD_SID'), true);

  // 13. Gemini Notebook host (notebook.google.com) auto-detection & extension coverage
  const { detectNotebookBaseUrlCandidates } = await import('../lib/notebooklm-js.js');
  const nbCandidates = detectNotebookBaseUrlCandidates(JSON.stringify({
    cookies: [
      { name: 'SID', value: 'S_OK', domain: '.google.com', path: '/' },
      { name: 'OSID', value: 'NB_HOST_OSID', domain: 'notebook.google.com', path: '/' },
    ],
  }));
  assert.equal(nbCandidates[0], 'https://notebook.google.com');
  assert.equal(nbCandidates[1], 'https://notebooklm.google.com');

  const manifestJson = JSON.parse(new TextDecoder().decode(extFiles['manifest.json']));
  assert.ok(manifestJson.host_permissions.includes('https://notebook.google.com/*'));
  assert.ok(bgSource.includes('https://notebook.google.com/'));

  // Verify testNotebookLmConnection auto-detects and stores https://notebook.google.com when legacy host redirects to sign-in
  clearNotebookLmTokenCache();
  const prevGlobalFetch = globalThis.fetch;
  globalThis.fetch = async (urlStr) => {
    const u = new URL(String(urlStr));
    if (u.hostname === 'notebooklm.google.com') {
      return new Response('', { status: 302, headers: { location: 'https://accounts.google.com/v3/signin/identifier' } });
    }
    if (u.hostname === 'notebook.google.com' && u.pathname === '/') {
      return new Response('<script>WIZ_global_data={"SNlM0e":"NB_NEW_CSRF","FdrFJe":"321","cfb2h":"bl_new"};</script>', { status: 200 });
    }
    if (u.hostname === 'notebook.google.com' && u.pathname === '/_/LabsTailwindUi/data/batchexecute') {
      return new Response(wrapBatch(u.searchParams.get('rpcids'), [[['Linear Algebra', [], 'nb-la-1']]]), { status: 200 });
    }
    if (u.pathname === '/RotateCookies') return new Response('', { status: 204 });
    return prevGlobalFetch(urlStr);
  };
  try {
    const newHostSync = await (
      await realFetch(`${origin}/api/admin/notebooklm/sync-cookies`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-sync-token': tok2.token },
        body: JSON.stringify({
          cookies: [
            { name: 'SID', value: 'S_OK', domain: '.google.com', path: '/' },
            { name: '__Secure-1PSIDTS', value: 'TS_OK', domain: '.google.com', path: '/' },
            { name: 'OSID', value: 'NB_HOST_OSID', domain: 'notebook.google.com', path: '/' },
          ],
        }),
      })
    ).json();
    assert.equal(newHostSync.ok, true);
    assert.equal(newHostSync.baseUrl, 'https://notebook.google.com');
    assert.equal(newHostSync.notebookCount, 1);
    assert.equal((await store.getEffectiveNotebookLmConfig()).baseUrl, 'https://notebook.google.com');
  } finally {
    globalThis.fetch = prevGlobalFetch;
  }

  // Upstash state must survive store instances and wait for writes to finish.
  const previousUpstashUrl = process.env.KV_REST_API_URL;
  const previousUpstashToken = process.env.KV_REST_API_TOKEN;
  const previousVercel = process.env.VERCEL;
  const previousFetch = globalThis.fetch;
  const upstashState = new Map();
  globalThis.fetch = async (url, init = {}) => {
    if (String(url) === 'https://redis.test') {
      assert.equal(new Headers(init.headers).get('authorization'), 'Bearer test-token');
      const [command, key, value] = JSON.parse(String(init.body));
      if (command === 'GET') return json({ result: upstashState.get(key) ?? null });
      if (command === 'SET') {
        upstashState.set(key, value);
        return json({ result: 'OK' });
      }
      throw new Error(`unexpected Redis command: ${command}`);
    }
    return previousFetch(url, init);
  };
  process.env.KV_REST_API_URL = 'https://redis.test';
  process.env.KV_REST_API_TOKEN = 'test-token';
  delete process.env.VERCEL;
  try {
    store.resetForTests();
    const syncedAuth = JSON.stringify({
      cookies: [{ name: 'SID', value: 'SHARED_SID', domain: '.google.com', path: '/' }],
    });
    await store.saveNotebookLmConfig({ mode: 'js', authJson: syncedAuth });
    assert.ok(upstashState.get('state:v1:main'));
    store.resetForTests();
    assert.equal((await store.getEffectiveNotebookLmConfig()).authJson, syncedAuth);
  } finally {
    globalThis.fetch = previousFetch;
    if (previousUpstashUrl === undefined) delete process.env.KV_REST_API_URL;
    else process.env.KV_REST_API_URL = previousUpstashUrl;
    if (previousUpstashToken === undefined) delete process.env.KV_REST_API_TOKEN;
    else process.env.KV_REST_API_TOKEN = previousUpstashToken;
    if (previousVercel === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = previousVercel;
    store.resetForTests();
  }

  console.log('PASS');
} finally {
  srv.closeAllConnections();
  srv.close();
}
