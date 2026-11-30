import http from 'node:http';
import assert from 'node:assert/strict';
import { zipSync, strToU8 } from 'fflate';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

process.env.MCP_SECRET = 'testsecret';
process.env.GOOGLE_CLIENT_ID = 'id';
process.env.GOOGLE_CLIENT_SECRET = 's';
process.env.GOOGLE_REFRESH_TOKEN = 'r';

const docx = zipSync({ 'word/document.xml': strToU8('<w:document><w:p><w:t>Syllabus</w:t></w:p><w:p><w:t>Arrays &amp; Lists</w:t></w:p></w:document>') });

// stub Google; pass everything else (localhost) through
const realFetch = globalThis.fetch;
const json = (o) => new Response(JSON.stringify(o), { headers: { 'content-type': 'application/json' } });
globalThis.fetch = async (url, init) => {
  const u = String(url);
  if (u.startsWith('https://oauth2.googleapis.com/token')) return json({ access_token: 'tok', expires_in: 3600 });
  if (u.includes('classroom.googleapis.com/v1/courses?')) return json({ courses: [
    { id: '1', name: 'Data Structures', section: 'A', courseState: 'ACTIVE', creationTime: 't', alternateLink: 'l' },
    { id: '2', name: 'Biology', courseState: 'ACTIVE' }] });
  if (u.includes('/courseWorkMaterials')) return json({ courseWorkMaterial: [{ title: 'Syllabus', materials: [{ driveFile: { driveFile: { id: 'F1', title: 'Outline', alternateLink: 'http://d' } } }, { link: { url: 'http://x', title: 'X' } }] }] });
  if (u.includes('/topics') || u.includes('/courseWork') || u.includes('/announcements')) return json({});
  if (u.includes('/drive/v3/files/W1?alt=media')) return new Response(docx);
  if (u.includes('/drive/v3/files/W1')) return json({ id: 'W1', name: 'o.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
  if (u.includes('/drive/v3/files/F1/export')) return new Response('Course Outline: Week 1 ...');
  if (u.includes('/drive/v3/files/F1')) return json({ id: 'F1', name: 'Outline', mimeType: 'application/vnd.google-apps.document' });
  if (u.includes('googleapis.com')) throw new Error('unexpected ' + u);
  return realFetch(url, init);
};

const { default: handler } = await import('../api/mcp.js');
const srv = http.createServer(async (req, res) => {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const raw = Buffer.concat(chunks).toString();
  req.body = raw ? JSON.parse(raw) : undefined; // like Vercel
  req.query = Object.fromEntries(new URL(req.url, 'http://x').searchParams);
  await handler(req, res);
});
await new Promise((r) => srv.listen(0, r));
const base = `http://localhost:${srv.address().port}/mcp`;

try {
  assert.equal((await realFetch(`${base}?key=wrong`, { method: 'POST' })).status, 401);

  const client = new Client({ name: 't', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}?key=testsecret`)));
  assert.equal((await client.listTools()).tools.length, 3);

  const lc = await client.callTool({ name: 'list_courses', arguments: { query: 'data' } });
  const courses = JSON.parse(lc.content[0].text);
  assert.deepEqual(courses.map((c) => c.name), ['Data Structures']);

  const cc = await client.callTool({ name: 'get_course_content', arguments: { courseId: '1' } });
  const content = JSON.parse(cc.content[0].text);
  assert.equal(content.courseWorkMaterials[0].materials[0].fileId, 'F1');
  assert.equal(content.courseWorkMaterials[0].materials[1].kind, 'link');

  const rf = await client.callTool({ name: 'read_file', arguments: { fileId: 'F1' } });
  assert.match(rf.content[0].text, /Course Outline: Week 1/);

  const wf = await client.callTool({ name: 'read_file', arguments: { fileId: 'W1' } });
  assert.match(wf.content[0].text, /Syllabus\s+Arrays & Lists/);

  console.log('PASS');
} finally {
  srv.closeAllConnections(); srv.close();
}

