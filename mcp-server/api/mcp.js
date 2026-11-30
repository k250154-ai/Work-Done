import { timingSafeEqual } from 'node:crypto';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import { extractText, getDocumentProxy } from 'unpdf';
import { unzipSync, strFromU8 } from 'fflate';

const CLASSROOM = 'https://classroom.googleapis.com/v1';
const DRIVE = 'https://www.googleapis.com/drive/v3';

// ---- Google auth (access token cached in module scope) ----
let tok = { value: null, exp: 0 };
async function accessToken() {
  if (tok.value && Date.now() < tok.exp - 60_000) return tok.value;
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: process.env.GOOGLE_CLIENT_ID || '',
      client_secret: process.env.GOOGLE_CLIENT_SECRET || '',
      refresh_token: process.env.GOOGLE_REFRESH_TOKEN || '',
      grant_type: 'refresh_token',
    }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`Token refresh failed (${r.status}): ${j.error_description || j.error || 'unknown'}. Check GOOGLE_* env vars / refresh token expiry.`);
  tok = { value: j.access_token, exp: Date.now() + (j.expires_in || 3600) * 1000 };
  return tok.value;
}

async function g(url, { raw = false } = {}) {
  const r = await fetch(url, { headers: { authorization: `Bearer ${await accessToken()}` } });
  if (!r.ok) {
    const t = (await r.text().catch(() => '')).slice(0, 300);
    const hint = r.status === 403 ? ' - check scopes / that Classroom API and Drive API are enabled / file access' : r.status === 404 ? ' - not found or no access' : '';
    throw new Error(`Google returned ${r.status}${hint}. ${t}`);
  }
  return raw ? r : r.json();
}

async function listAll(path, key, params = {}) {
  const out = [];
  let pageToken;
  do {
    const q = new URLSearchParams({ ...params, ...(pageToken && { pageToken }) });
    const j = await g(`${CLASSROOM}${path}?${q}`);
    out.push(...(j[key] || []));
    pageToken = j.nextPageToken;
  } while (pageToken);
  return out;
}

// ---- normalizers ----
function materials(list = []) {
  return list.map((m) => {
    if (m.driveFile) { const f = m.driveFile.driveFile || {}; return { kind: 'driveFile', title: f.title, fileId: f.id, url: f.alternateLink }; }
    if (m.youtubeVideo) return { kind: 'youtube', title: m.youtubeVideo.title, url: m.youtubeVideo.alternateLink };
    if (m.link) return { kind: 'link', title: m.link.title, url: m.link.url };
    if (m.form) return { kind: 'form', title: m.form.title, url: m.form.formUrl };
    return null;
  }).filter(Boolean);
}
const pad = (n) => String(n || 0).padStart(2, '0');
const due = (d, t) => d ? `${d.year}-${pad(d.month)}-${pad(d.day)}${t ? ` ${pad(t.hours)}:${pad(t.minutes)}Z` : ''}` : undefined;

// ---- tools ----
const text = (s) => ({ content: [{ type: 'text', text: typeof s === 'string' ? s : JSON.stringify(s) }] });
const fail = (e) => ({ isError: true, content: [{ type: 'text', text: String(e.message || e) }] });
const wrap = (fn) => async (a) => { try { return await fn(a); } catch (e) { return fail(e); } };

async function listCourses({ query, include_archived }) {
  const params = include_archived ? {} : { courseStates: 'ACTIVE' };
  let cs = await listAll('/courses', 'courses', params);
  if (query) {
    const q = query.toLowerCase();
    const hits = cs.filter((c) => `${c.name || ''} ${c.section || ''} ${c.descriptionHeading || ''}`.toLowerCase().includes(q));
    // Abbreviations like "DS" won't substring-match "Data Structures": fall back to all courses and let the model pick.
    if (hits.length) cs = hits;
    else return text({ note: `No course name contains "${query}"; here are all courses - pick the matching one.`, courses: cs.map(({ id, name, section }) => ({ id, name, section })) });
  }
  return text(cs.map(({ id, name, section, creationTime, courseState, alternateLink }) => ({ id, name, section, creationTime, courseState, alternateLink })));
}

async function getCourseContent({ courseId }) {
  const base = `/courses/${encodeURIComponent(courseId)}`;
  const [topics, work, mats, ann] = await Promise.all([
    listAll(`${base}/topics`, 'topic'),
    listAll(`${base}/courseWork`, 'courseWork'),
    listAll(`${base}/courseWorkMaterials`, 'courseWorkMaterial'),
    listAll(`${base}/announcements`, 'announcements'),
  ]);
  const tn = Object.fromEntries(topics.map((t) => [t.topicId, t.name]));
  return text({
    topics: topics.map((t) => t.name),
    courseWork: work.map((w) => ({ title: w.title, description: w.description, due: due(w.dueDate, w.dueTime), topic: tn[w.topicId], type: w.workType, materials: materials(w.materials) })),
    courseWorkMaterials: mats.map((m) => ({ title: m.title, description: m.description, topic: tn[m.topicId], created: m.creationTime, materials: materials(m.materials) })),
    announcements: ann.map((a) => ({ text: a.text, created: a.creationTime, materials: materials(a.materials) })),
  });
}

const EXPORT = {
  'application/vnd.google-apps.document': 'text/plain',
  'application/vnd.google-apps.presentation': 'text/plain',
  'application/vnd.google-apps.spreadsheet': 'text/csv',
};
// .docx/.pptx are zips of XML: pull the text runs out, paragraph per line.
// ponytail: no tables/notes formatting, and legacy .doc/.ppt/.xls aren't zips - add a converter if those show up.
function officeText(buf, mt) {
  const files = unzipSync(buf);
  const names = mt.includes('wordprocessingml') ? ['word/document.xml']
    : Object.keys(files).filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n))
        .sort((a, b) => parseInt(a.match(/\d+/)) - parseInt(b.match(/\d+/)));
  return names.map((n, i) => {
    const xml = strFromU8(files[n]).replace(/<\/(w|a):p>/g, '\n').replace(/<[^>]+>/g, '')
      .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
    return names.length > 1 ? `--- Slide ${i + 1} ---
${xml.trim()}` : xml.trim();
  }).join('\n\n');
}
const OFFICE_ZIP = /wordprocessingml\.document|presentationml\.presentation/;
const OFFICE = /officedocument|msword|ms-powerpoint|ms-excel/;

async function readFile({ fileId, max_chars = 60000 }) {
  const id = encodeURIComponent(fileId);
  const meta = await g(`${DRIVE}/files/${id}?fields=id,name,mimeType,size,webViewLink&supportsAllDrives=true`);
  const mt = meta.mimeType;
  const cut = (s) => text(s.length > max_chars
    ? `${s.slice(0, max_chars)}\n\n[truncated: showing ${max_chars} of ${s.length} chars]`
    : s);
  const media = () => g(`${DRIVE}/files/${id}?alt=media&supportsAllDrives=true`, { raw: true });

  if (EXPORT[mt]) {
    const r = await g(`${DRIVE}/files/${id}/export?mimeType=${encodeURIComponent(EXPORT[mt])}`, { raw: true });
    return cut(`# ${meta.name}\n\n${await r.text()}`);
  }
  if (mt === 'application/pdf') {
    const pdf = await getDocumentProxy(new Uint8Array(await (await media()).arrayBuffer()));
    const { text: t } = await extractText(pdf, { mergePages: true });
    return cut(`# ${meta.name}\n\n${t || '(no extractable text - probably a scanned PDF)'}`);
  }
  if (/^image\/(jpeg|png|webp)$/.test(mt)) {
    if (Number(meta.size) > 4_000_000) return fail(`Image too large (${meta.size} bytes, limit ~4MB). Link: ${meta.webViewLink}`);
    const data = Buffer.from(await (await media()).arrayBuffer()).toString('base64');
    return { content: [{ type: 'text', text: meta.name }, { type: 'image', data, mimeType: mt }] };
  }
  if (OFFICE_ZIP.test(mt)) {
    return cut(`# ${meta.name}

${officeText(new Uint8Array(await (await media()).arrayBuffer()), mt)}`);
  }
  if (OFFICE.test(mt)) {
    return fail(`"${meta.name}" (${mt}) isn't a readable format here (only .docx/.pptx). Open it here: ${meta.webViewLink}`);
  }
  if (mt.startsWith('text/') || /json|xml|javascript|x-sh|yaml/.test(mt)) {
    return cut(`# ${meta.name}\n\n${await (await media()).text()}`);
  }
  return fail(`Unsupported file type ${mt} for "${meta.name}". Link: ${meta.webViewLink}`);
}

function buildServer() {
  const s = new McpServer({ name: 'classroom-drive', version: '1.0.0' });
  s.registerTool('list_courses', {
    description: "List the user's Google Classroom courses. Use `query` (e.g. \"DS\" or \"data structures\") to filter by name/section, then pass the id to get_course_content.",
    inputSchema: { query: z.string().optional(), include_archived: z.boolean().optional() },
  }, wrap(listCourses));
  s.registerTool('get_course_content', {
    description: 'Get everything in a course: topics, coursework, materials, announcements, with normalized attachments (driveFile attachments have a fileId for read_file). Hint: the syllabus / course outline usually appears in courseWorkMaterials or early announcements.',
    inputSchema: { courseId: z.string() },
  }, wrap(getCourseContent));
  s.registerTool('read_file', {
    description: 'Read a Google Drive file by fileId: Docs/Slides/Sheets, PDFs, text files, and images (as image content). Word .docx and PowerPoint .pptx too. Old .doc/.ppt and Excel are not readable.',
    inputSchema: { fileId: z.string(), max_chars: z.number().int().positive().optional() },
  }, wrap(readFile));
  return s;
}

// ---- handler ----
function keyOk(k) {
  const a = Buffer.from(String(k || '')), b = Buffer.from(process.env.MCP_SECRET || '');
  return b.length > 0 && a.length === b.length && timingSafeEqual(a, b);
}

export default async function handler(req, res) {
  // ponytail: secret-in-URL auth for a personal server; add OAuth if this is ever shared
  const key = req.query?.key ?? new URL(req.url, 'http://x').searchParams.get('key');
  if (!keyOk(key)) { res.statusCode = 401; res.setHeader('content-type', 'application/json'); return res.end('{"error":"unauthorized"}'); }

  const server = buildServer();
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on('close', () => { transport.close(); server.close(); });
  await server.connect(transport);
  await transport.handleRequest(req, res, req.body); // req.body: pre-parsed on Vercel, undefined -> SDK reads the stream
}
