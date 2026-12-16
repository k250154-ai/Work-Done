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

globalThis.fetch = async (url, init) => {
  const u = String(url);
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
assert.equal(typeof defaultHandler, 'function');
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
  assert.match(await htmlRes.text(), /ClassSync MCP Console/);
  assert.equal((await realFetch(`${origin}/styles.css`)).status, 200);
  assert.equal((await realFetch(`${origin}/app.js`)).status, 200);
  assert.equal((await realFetch(`${origin}/favicon.svg`)).status, 200);
  assert.equal((await realFetch(`${origin}/favicon.ico`)).status, 204);

  const preflight = await realFetch(mcpBase, { method: 'OPTIONS' });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), '*');
  assert.equal((await realFetch(`${mcpBase}?key=wrong`, { method: 'POST' })).status, 401);
  assert.equal((await realFetch(`${origin}/api/courses`)).status, 401);
  assert.equal((await realFetch(`${origin}/api/admin/bots`)).status, 401);

  // 2. Public discovery & health endpoints
  const health = await (await realFetch(`${origin}/api/health`)).json();
  assert.equal(health.ok, true);
  assert.equal(health.googleConfigured, true);
  assert.equal(health.toolsCount, 9);
  const openapi = await (await realFetch(`${origin}/openapi.json`)).json();
  assert.equal(openapi.openapi, '3.1.0');
  assert.equal(openapi.servers[0].url, origin);
  assert.ok(openapi.paths['/api/courses']);
  assert.ok(openapi.paths['/api/files']);
  assert.ok(openapi.paths['/api/files/batch']);
  assert.ok(openapi.paths['/api/announcements']);
  assert.ok(openapi.paths['/api/grades']);
  const manifest = await (await realFetch(`${origin}/.well-known/ai-plugin.json`)).json();
  assert.equal(manifest.api.url, `${origin}/openapi.json`);

  // 3. Admin session check & username/password login + Multi-bot key provisioning
  const preSession = await (await realFetch(`${origin}/api/admin/session`)).json();
  assert.equal(preSession.authenticated, false);
  assert.equal(preSession.authRequired, true);

  // Wrong username rejected
  const badLogin = await realFetch(`${origin}/api/admin/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'wronguser', password: ['aliabbas', '6622'].join('') }),
  });
  assert.equal(badLogin.status, 401);

  // Default username + password succeeds
  const aliLogin = await realFetch(`${origin}/api/admin/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'aliabbas', password: ['aliabbas', '6622'].join('') }),
  });
  assert.equal(aliLogin.status, 200);

  const loginRes = await realFetch(`${origin}/api/admin/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'aliabbas', password: 'testsecret' }),
  });
  assert.equal(loginRes.status, 200);
  const adminCookie = loginRes.headers.get('set-cookie').split(';')[0];

  const createdBotRes = await realFetch(`${origin}/api/admin/bots`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: adminCookie },
    body: JSON.stringify({ name: 'Claude Web', platform: 'claude', rateLimitPerMin: 2 }),
  });
  assert.equal(createdBotRes.status, 201);
  const { bot: claudeBot, token: claudeToken } = await createdBotRes.json();
  assert.ok(claudeToken.startsWith('cs_clau_'));

  // 4. Caching & Singleflight coalescing check on REST endpoints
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
  assert.equal(googleCourseFetches, 1); // No extra upstream fetch!

  // 3rd request within 1 minute triggers rate limit (429) for rateLimitPerMin=2
  const rateLimited = await realFetch(`${origin}/api/courses`, {
    headers: { authorization: `Bearer ${claudeToken}` },
  });
  assert.equal(rateLimited.status, 429);
  assert.ok(rateLimited.headers.get('retry-after'));

  // Pause & delete bot check
  const pauseRes = await realFetch(`${origin}/api/admin/bots/${claudeBot.id}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', cookie: adminCookie },
    body: JSON.stringify({ enabled: false }),
  });
  assert.equal(pauseRes.status, 200);
  const pausedAttempt = await realFetch(`${origin}/api/courses`, {
    headers: { authorization: `Bearer ${claudeToken}` },
  });
  assert.equal(pausedAttempt.status, 403);

  // Create unlimited bot for ChatGPT + singleflight coalescing test
  const chatgptCreated = await (
    await realFetch(`${origin}/api/admin/bots`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: adminCookie },
      body: JSON.stringify({ name: 'ChatGPT MCP', platform: 'chatgpt', rateLimitPerMin: 0 }),
    })
  ).json();
  const chatgptToken = chatgptCreated.token;

  // Concurrent requests to course 1 should coalesce into 1 Google fetch
  const [c1a, c1b] = await Promise.all([
    realFetch(`${origin}/api/courses/1`, { headers: { 'x-api-key': chatgptToken } }),
    realFetch(`${origin}/api/courses/1`, { headers: { 'x-api-key': chatgptToken } }),
  ]);
  assert.equal(c1a.status, 200);
  assert.equal(c1b.status, 200);
  assert.equal(googleCourse1ContentFetches, 1);

  const restTodoRes = await realFetch(`${origin}/api/todo?status=missing`, {
    headers: { 'x-api-key': chatgptToken },
  });
  assert.equal(restTodoRes.status, 200);
  const restTodo = await restTodoRes.json();
  assert.deepEqual(restTodo.items.map((i) => i.id), ['B1']);

  const restSearch = await (
    await realFetch(`${origin}/api/search?query=AVL&course_query=DS&compact=true`, {
      headers: { authorization: `Bearer ${chatgptToken}` },
    })
  ).json();
  assert.equal(restSearch.count, 1);
  assert.equal(restSearch.matches[0].id, 'A1');
  assert.equal(restSearch.matches[0].alternateLink, undefined); // compact strips links

  const restCourseByQuery = await (
    await realFetch(`${origin}/api/course?course_query=DS`, {
      headers: { authorization: `Bearer ${chatgptToken}` },
    })
  ).json();
  assert.equal(restCourseByQuery.courseId, '1');

  const restFiles = await (
    await realFetch(`${origin}/api/files?course_query=DS&file_type=image`, {
      headers: { authorization: `Bearer ${chatgptToken}` },
    })
  ).json();
  assert.deepEqual(restFiles.files.map((f) => f.fileId), ['IMG1']);

  const restBatch = await (
    await realFetch(`${origin}/api/files/batch`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${chatgptToken}` },
      body: JSON.stringify({ fileIds: ['F1', 'SH1'] }),
    })
  ).json();
  assert.equal(restBatch.count, 2);
  assert.match(restBatch.files[1].text, /def solve\(\):/);

  const restAnn = await (
    await realFetch(`${origin}/api/announcements?course_query=DS&days_back=7`, {
      headers: { authorization: `Bearer ${chatgptToken}` },
    })
  ).json();
  assert.equal(restAnn.count, 1);

  const restGrades = await (
    await realFetch(`${origin}/api/grades?course_query=DS`, {
      headers: { authorization: `Bearer ${chatgptToken}` },
    })
  ).json();
  assert.equal(restGrades.overallEarnedPoints, 95);
  assert.equal(restGrades.overallPercentage, 95);

  // 5. MCP Streamable HTTP via /mcp/<botToken> path + all 9 tools, resource, prompts
  const client = new Client({ name: 'ChatGPT-Smoke', version: '1.2.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${mcpBase}/${chatgptToken}`)));

  const listedTools = (await client.listTools()).tools;
  assert.equal(listedTools.length, 9);
  assert.ok(listedTools.every((t) => t.annotations?.readOnlyHint === true));

  const lc = await client.callTool({ name: 'list_courses', arguments: { query: 'data' } });
  const courses = JSON.parse(lc.content[0].text);
  assert.deepEqual(courses.map((c) => c.name), ['Data Structures - Spring 2026']);
  assert.equal(courses[0].semester, 'Spring 2026');

  const cc = await client.callTool({ name: 'get_course_content', arguments: { course_query: 'Data Structures' } });
  const content = JSON.parse(cc.content[0].text);
  assert.equal(content.courseId, '1');
  assert.equal(content.courseWorkMaterials[0].materials[0].fileId, 'F1');
  assert.equal(content.courseWork[1].submissionState, 'TURNED_IN');
  assert.equal(content.courseWork[1].assignedGrade, 95);
  assert.ok(content.warnings?.[0]?.includes('topics'));

  const todo = JSON.parse(
    (await client.callTool({ name: 'get_todo_and_deadlines', arguments: { status: 'pending', days_ahead: 3 } }))
      .content[0].text
  );
  assert.deepEqual(todo.items.map((i) => i.id), ['B1', 'A1']);

  const searched = JSON.parse(
    (
      await client.callTool({
        name: 'search_classroom',
        arguments: { query: 'grading', course_query: 'DS', kind: 'material', only_with_files: true },
      })
    ).content[0].text
  );
  assert.equal(searched.count, 1);
  assert.equal(searched.matches[0].kind, 'material');

  const listedFiles = JSON.parse(
    (await client.callTool({ name: 'list_course_files', arguments: { course_query: 'DS' } })).content[0].text
  );
  assert.ok(listedFiles.files.some((f) => f.fileId === 'IMG1' && f.fileType === 'image'));
  assert.ok(listedFiles.files.some((f) => f.fileId === 'SH1' && f.fileType === 'code'));

  const rf = await client.callTool({ name: 'read_file', arguments: { fileId: 'F1' } });
  assert.match(rf.content[0].text, /Course Outline: Week 1/);

  const wf = await client.callTool({ name: 'read_file', arguments: { fileId: 'W1' } });
  assert.match(wf.content[0].text, /Syllabus\s+Arrays & Lists/);

  const xf = await client.callTool({ name: 'read_file', arguments: { fileId: 'X1' } });
  assert.match(xf.content[0].text, /Topic\tWeight/);

  const imgf = await client.callTool({ name: 'read_file', arguments: { fileId: 'IMG1' } });
  assert.equal(imgf.content[1].type, 'image');
  assert.equal(imgf.content[1].mimeType, 'image/png');

  const drwf = await client.callTool({ name: 'read_file', arguments: { fileId: 'DRW1' } });
  assert.equal(drwf.content[1].type, 'image');
  assert.equal(drwf.content[1].mimeType, 'image/png');

  const shf = await client.callTool({ name: 'read_file', arguments: { fileId: 'SH1' } });
  assert.match(shf.content[0].text, /return 42/);

  const bf = await client.callTool({
    name: 'batch_read_files',
    arguments: { fileIds: ['F1', 'IMG1', 'SH1'] },
  });
  assert.ok(bf.content.some((c) => c.type === 'text' && c.text.includes('Course Outline')));
  assert.ok(bf.content.some((c) => c.type === 'image' && c.mimeType === 'image/png'));

  const ann = JSON.parse(
    (await client.callTool({ name: 'get_recent_announcements', arguments: { course_query: 'DS' } })).content[0].text
  );
  assert.equal(ann.count, 1);

  const grades = JSON.parse(
    (await client.callTool({ name: 'get_grades_summary', arguments: { course_query: 'DS' } })).content[0].text
  );
  assert.equal(grades.overallEarnedPoints, 95);

  const resources = await client.listResources();
  assert.equal(resources.resources[0].uri, 'classroom://courses');

  const prompts = await client.listPrompts();
  assert.equal(prompts.prompts.length, 3);
  const promptRes = await client.getPrompt({ name: 'weekly_briefing', arguments: { days_ahead: '5' } });
  assert.match(promptRes.messages[0].content.text, /days_ahead=5/);

  await client.close();

  // 6. Verify Telemetry Stats & Cache Admin APIs
  const statsRes = await (
    await realFetch(`${origin}/api/admin/stats?window=24h`, { headers: { cookie: adminCookie } })
  ).json();
  assert.ok(statsRes.summary.totalRequests >= 15);
  assert.ok(statsRes.summary.cacheHitRatePct > 0);
  assert.ok(statsRes.byBot.some((b) => b.botName === 'ChatGPT MCP'));
  assert.ok(statsRes.cache.entries >= 3);

  const warmRes = await (
    await realFetch(`${origin}/api/admin/cache/warm`, { method: 'POST', headers: { cookie: adminCookie } })
  ).json();
  assert.equal(warmRes.warmedCourses, 2);

  const clearRes = await (
    await realFetch(`${origin}/api/admin/cache`, { method: 'DELETE', headers: { cookie: adminCookie } })
  ).json();
  assert.equal(clearRes.cache.entries, 0);

  // OAuth config save, encrypted cookie persistence across cold-starts, env export & secret non-leakage check
  const oauthSaveRes = await realFetch(`${origin}/api/admin/oauth/config`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: adminCookie },
    body: JSON.stringify({
      clientId: '917421365986-test.apps.googleusercontent.com',
      clientSecret: 'super_secret_do_not_leak',
      refreshToken: 'r',
      email: 'student@gmail.com',
    }),
  });
  assert.equal(oauthSaveRes.status, 200);
  const oauthCookie = (oauthSaveRes.headers.get('set-cookie') || '').split(';')[0];
  assert.ok(oauthCookie.startsWith('cs_oauth_session='));

  // Simulate serverless cold-start clearing in-memory store, then check cookie restores OAuth
  store.resetForTests();
  const coldStartBotCall = await realFetch(`${origin}/api/courses?semester=Spring%202026`, {
    headers: { authorization: `Bearer ${chatgptToken}` },
  });
  assert.equal(coldStartBotCall.status, 200);
  const sessionCheck = await (
    await realFetch(`${origin}/api/admin/session`, { headers: { cookie: `${adminCookie}; ${oauthCookie}` } })
  ).json();
  assert.equal(sessionCheck.oauth.connected, true);
  assert.equal(sessionCheck.oauth.email, 'student@gmail.com');
  assert.equal(JSON.stringify(sessionCheck).includes('super_secret_do_not_leak'), false);

  const envExportRes = await (
    await realFetch(`${origin}/api/admin/oauth/env-export`, { headers: { cookie: `${adminCookie}; ${oauthCookie}` } })
  ).json();
  assert.match(envExportRes.envText, /GOOGLE_CLIENT_ID=917421365986-test/);
  assert.match(envExportRes.envText, /GOOGLE_REFRESH_TOKEN=r/);

  // 7. MCP OAuth 2.1 Discovery + Dynamic Client Registration + PKCE flow
  const mcp401 = await realFetch(mcpBase, { method: 'POST' });
  assert.equal(mcp401.status, 401);
  assert.match(mcp401.headers.get('www-authenticate') || '', /\.well-known\/oauth-protected-resource/);

  const prm = await (await realFetch(`${origin}/.well-known/oauth-protected-resource`)).json();
  assert.equal(prm.resource, `${origin}/mcp`);
  assert.equal(prm.authorization_servers[0], origin);

  const asm = await (await realFetch(`${origin}/.well-known/oauth-authorization-server`)).json();
  assert.equal(asm.authorization_endpoint, `${origin}/oauth/authorize`);
  assert.equal(asm.token_endpoint, `${origin}/oauth/token`);
  assert.equal(asm.registration_endpoint, `${origin}/oauth/register`);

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
  assert.ok(regRes.client_id.startsWith('mcp_'));

  const verifier = 'pkce-verifier-string-1234567890';
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const authFormRes = await realFetch(
    `${asm.authorization_endpoint}?client_id=${encodeURIComponent(regRes.client_id)}&redirect_uri=${encodeURIComponent(regRes.redirect_uris[0])}&code_challenge=${challenge}&code_challenge_method=S256`
  );
  assert.equal(authFormRes.status, 200);
  assert.match(await authFormRes.text(), /Authorize ClassSync/);

  const authSubmitRes = await realFetch(asm.authorization_endpoint, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      username: 'aliabbas',
      password: ['aliabbas', '6622'].join(''),
      client_id: regRes.client_id,
      redirect_uri: regRes.redirect_uris[0],
      code_challenge: challenge,
      code_challenge_method: 'S256',
      state: 'st123',
    }),
  });
  assert.equal(authSubmitRes.status, 302);
  const redirectBack = new URL(authSubmitRes.headers.get('location'));
  assert.equal(redirectBack.searchParams.get('state'), 'st123');
  const authCode = redirectBack.searchParams.get('code');
  assert.ok(authCode);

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
  assert.ok(tokenRes.access_token.startsWith('cs_oat_'));
  assert.ok(tokenRes.refresh_token.startsWith('cs_ort_'));

  const refreshedRes = await (
    await realFetch(asm.token_endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: tokenRes.refresh_token,
      }),
    })
  ).json();
  assert.ok(refreshedRes.access_token.startsWith('cs_oat_'));

  const oauthMcpClient = new Client({ name: 'ChatGPT-OAuth-Smoke', version: '1.2.0' });
  await oauthMcpClient.connect(
    new StreamableHTTPClientTransport(new URL(mcpBase), {
      requestInit: { headers: { authorization: `Bearer ${refreshedRes.access_token}` } },
    })
  );
  assert.equal((await oauthMcpClient.listTools()).tools.length, 9);
  await oauthMcpClient.close();

  // 8. Local stdio entrypoint smoke verification
  const stdioClient = new Client({ name: 'stdio-smoke', version: '1.2.0' });
  const stdioTransport = new StdioClientTransport({
    command: process.execPath,
    args: ['stdio.js'],
    cwd: process.cwd(),
  });
  await stdioClient.connect(stdioTransport);
  assert.equal((await stdioClient.listTools()).tools.length, 9);
  assert.equal((await stdioClient.listPrompts()).prompts.length, 3);
  await stdioClient.close();

  console.log('PASS');
} finally {
  srv.closeAllConnections();
  srv.close();
}
