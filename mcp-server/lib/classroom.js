import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { classroomCache, mapPool, runWithCacheTrace, summarizeTrace } from './cache.js';
import { registerNotebookLmMcpTools } from './notebooklm-mcp.js';
import { detectClientHint, store } from './store.js';

// Lazy-loaded heavy parsers so Cloudflare Worker metadata calls & handshakes start fast
let unpdfModPromise = null;
let fflateModPromise = null;
const loadUnpdf = () => (unpdfModPromise ||= import('unpdf'));
const loadFflate = () => (fflateModPromise ||= import('fflate'));
const MAX_EXTRACT_BYTES = 20 * 1024 * 1024;

const CLASSROOM = 'https://classroom.googleapis.com/v1';
const DRIVE = 'https://www.googleapis.com/drive/v3';

const CACHE_TTL = {
  coursesFresh: 5 * 60_000,
  coursesStale: 20 * 60_000,
  courseFresh: 2 * 60_000,
  courseStale: 12 * 60_000,
  fileFresh: 10 * 60_000,
  fileStale: 30 * 60_000,
};

const READ_ONLY_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
};

// ---- Google auth (access token cached + singleflight refresh coalescing) ----
let tok = { value: null, exp: 0, refreshKey: '' };
let inflightRefresh = null;

export function resetTokenCache() {
  tok = { value: null, exp: 0, refreshKey: '' };
  inflightRefresh = null;
}

export async function accessToken() {
  const { clientId, clientSecret, refreshToken } = await store.getEffectiveGoogleConfig();
  if (tok.value && tok.refreshKey === refreshToken && Date.now() < tok.exp - 60_000) {
    return tok.value;
  }
  if (inflightRefresh) return inflightRefresh;

  inflightRefresh = (async () => {
    const r = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        refresh_token: refreshToken,
        grant_type: 'refresh_token',
      }),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) {
      throw new Error(
        `Token refresh failed (${r.status}): ${j.error_description || j.error || 'unknown'}. Check GOOGLE_* env vars / Web OAuth connection.`
      );
    }
    tok = {
      value: j.access_token,
      exp: Date.now() + (j.expires_in || 3600) * 1000,
      refreshKey: refreshToken,
    };
    return tok.value;
  })().finally(() => {
    inflightRefresh = null;
  });

  return inflightRefresh;
}

async function g(url, { raw = false } = {}) {
  const r = await fetch(url, { headers: { authorization: `Bearer ${await accessToken()}` } });
  if (!r.ok) {
    const t = (await r.text().catch(() => '')).slice(0, 300);
    const hint =
      r.status === 403
        ? ' - check scopes / that Classroom API and Drive API are enabled / file access'
        : r.status === 404
          ? ' - not found or no access'
          : '';
    throw new Error(`Google returned ${r.status}${hint}. ${t}`);
  }
  return raw ? r : r.json();
}

async function listAll(path, key, params = {}) {
  const out = [];
  let pageToken;
  do {
    const q = new URLSearchParams({ ...params, ...(pageToken ? { pageToken } : {}) });
    const qs = q.toString();
    const j = await g(`${CLASSROOM}${path}${qs ? `?${qs}` : ''}`);
    out.push(...(j[key] || []));
    pageToken = j.nextPageToken;
  } while (pageToken);
  return out;
}

// ---- Semester grouping (mirrors Semester.kt) ----
const SEMESTER_RE = /\b(spring|summer|fall|autumn)\s*[-'’]?\s*(\d{4}|\d{2})\b/i;

function makeTerm(season, year) {
  const s = season.toLowerCase();
  const [labelName, idx] =
    s === 'spring' ? ['Spring', 0] : s === 'summer' ? ['Summer', 1] : ['Fall', 2];
  return { label: `${labelName} ${year}`, order: year * 3 + idx };
}

export function semesterOf(name = '', section = '', creationTime = '') {
  const m = SEMESTER_RE.exec(`${name} ${section}`);
  if (m) {
    const rawYear = Number.parseInt(m[2], 10);
    const year = rawYear < 100 ? 2000 + rawYear : rawYear;
    return makeTerm(m[1], year);
  }
  const ts = Date.parse(creationTime || '');
  const d = Number.isFinite(ts) ? new Date(ts) : new Date();
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Karachi',
    year: 'numeric',
    month: 'numeric',
  }).formatToParts(d);
  const year = Number.parseInt(parts.find((p) => p.type === 'year')?.value || String(d.getUTCFullYear()), 10);
  const month = Number.parseInt(parts.find((p) => p.type === 'month')?.value || String(d.getUTCMonth() + 1), 10);
  if (month === 12) return makeTerm('spring', year + 1);
  if (month >= 1 && month <= 5) return makeTerm('spring', year);
  if (month === 6 || month === 7) return makeTerm('summer', year);
  return makeTerm('fall', year);
}

// ---- Normalizers & compact helpers ----
export function normalizeMaterials(list = []) {
  return list
    .map((m) => {
      if (m.driveFile) {
        const f = m.driveFile.driveFile || {};
        return { kind: 'driveFile', title: f.title, fileId: f.id, url: f.alternateLink };
      }
      if (m.youtubeVideo) {
        return { kind: 'youtube', title: m.youtubeVideo.title, url: m.youtubeVideo.alternateLink };
      }
      if (m.link) return { kind: 'link', title: m.link.title, url: m.link.url };
      if (m.form) return { kind: 'form', title: m.form.title, url: m.form.formUrl };
      return null;
    })
    .filter(Boolean);
}

const pad = (n) => String(n || 0).padStart(2, '0');

export function formatDue(d, t) {
  if (!d) return undefined;
  return `${d.year}-${pad(d.month)}-${pad(d.day)}${t ? ` ${pad(t.hours)}:${pad(t.minutes)}Z` : ''}`;
}

export function dueTimestamp(d, t) {
  if (!d) return null;
  const hour = t?.hours ?? 23;
  const minute = t?.minutes ?? 59;
  const second = t ? 0 : 59;
  return Date.UTC(d.year, (d.month || 1) - 1, d.day || 1, hour, minute, second);
}

function decodeXmlEntities(s) {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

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

// ---- Core Domain Operations (cached, coalesced, & shared across MCP, REST & Web Preview) ----
export async function listCoursesData({ query, semester, include_archived, compact = false, bypassCache = false } = {}) {
  const archivedFlag = Boolean(include_archived);
  const cacheKey = archivedFlag ? 'courses:all' : 'courses:active';

  const allCourses = await classroomCache.getOrFetch(
    cacheKey,
    async () => {
      const params = archivedFlag ? {} : { courseStates: 'ACTIVE' };
      const raw = await listAll('/courses', 'courses', params);
      return raw
        .map((c) => {
          const sem = semesterOf(c.name, c.section, c.creationTime);
          return {
            id: c.id,
            name: c.name,
            section: c.section,
            semester: sem.label,
            _semOrder: sem.order,
            creationTime: c.creationTime,
            courseState: c.courseState,
            alternateLink: c.alternateLink,
          };
        })
        .sort((a, b) => b._semOrder - a._semOrder || String(a.name || '').localeCompare(String(b.name || '')))
        .map(({ _semOrder, ...rest }) => rest);
    },
    { ttlMs: CACHE_TTL.coursesFresh, staleMs: CACHE_TTL.coursesStale, bypass: bypassCache }
  );

  let cs = allCourses;
  if (semester) {
    const semQ = semester.toLowerCase();
    cs = cs.filter((c) => c.semester.toLowerCase().includes(semQ));
  }

  if (query) {
    const q = query.toLowerCase();
    const hits = cs.filter((c) =>
      `${c.name || ''} ${c.section || ''} ${c.semester || ''}`.toLowerCase().includes(q)
    );
    if (hits.length) cs = hits;
    else {
      const fallback = {
        note: `No course name contains "${query}"; here are all matching semester courses - pick the matching one.`,
        courses: cs.map(({ id, name, section, semester: sem }) => ({ id, name, section, semester: sem })),
      };
      return compact ? stripEmpty(fallback) : fallback;
    }
  }

  if (!compact) return cs;
  return cs.map(({ id, name, section, semester: sem, courseState }) =>
    stripEmpty({ id, name, section, semester: sem, courseState })
  );
}

async function resolveTargetCourses({ courseId, course_query, include_archived = false, bypassCache = false } = {}) {
  if (courseId) {
    return [{ id: courseId, name: courseId }];
  }
  const archivedFlag = Boolean(include_archived);
  const courses = await listCoursesData({ include_archived: archivedFlag, bypassCache });
  const list = Array.isArray(courses) ? courses : courses?.courses || [];

  if (!course_query || !String(course_query).trim()) {
    return list;
  }

  const terms = String(course_query).toLowerCase().trim().split(/\s+/).filter(Boolean);
  const matchList = (pool) =>
    pool.filter((c) => {
      const hay = `${c.name || ''} ${c.section || ''} ${c.semester || ''}`.toLowerCase();
      const initials = String(c.name || '')
        .split(/[\s\-_\/:&]+/)
        .filter((w) => /^[a-z0-9]/i.test(w))
        .map((w) => w[0].toLowerCase())
        .join('');
      return terms.every(
        (t) => hay.includes(t) || (t.length >= 2 && t.length <= 6 && /^[a-z0-9]+$/.test(t) && initials.includes(t))
      );
    });

  let hits = matchList(list);
  if (hits.length === 0 && !archivedFlag) {
    const allWithArchived = await listCoursesData({ include_archived: true, bypassCache });
    const allList = Array.isArray(allWithArchived) ? allWithArchived : allWithArchived?.courses || [];
    hits = matchList(allList);
  }

  if (hits.length === 0) {
    const available = list
      .slice(0, 15)
      .map((c) => `${c.name}${c.section ? ` (${c.section})` : ''} [id:${c.id}]`)
      .join('; ');
    throw new Error(`No course matched "${course_query}". Available courses: ${available || 'none'}`);
  }
  return hits;
}

async function resolveSingleCourse({ courseId, course_query, include_archived = false, bypassCache = false } = {}) {
  if (courseId) return { id: courseId, name: null };
  if (!course_query || !String(course_query).trim()) {
    throw new Error('Provide either courseId or course_query');
  }
  const matches = await resolveTargetCourses({ course_query, include_archived, bypassCache });
  return matches[0];
}

export async function getCourseContentData({
  courseId,
  course_query,
  include_archived = false,
  compact = false,
  bypassCache = false,
} = {}) {
  const target = await resolveSingleCourse({ courseId, course_query, include_archived, bypassCache });
  const resolvedId = target.id;
  const cacheKey = `course:${resolvedId}`;

  const payload = await classroomCache.getOrFetch(
    cacheKey,
    async () => fetchCourseRaw(resolvedId),
    { ttlMs: CACHE_TTL.courseFresh, staleMs: CACHE_TTL.courseStale, bypass: bypassCache }
  );

  // Strip internal _dueMs before returning externally
  const clean = {
    ...payload,
    ...(target.name && target.name !== resolvedId ? { courseName: target.name, semester: target.semester } : {}),
    courseWork: payload.courseWork.map(({ _dueMs, ...rest }) => rest),
  };

  if (!compact) return clean;
  return stripEmpty({
    courseId: clean.courseId,
    courseName: clean.courseName,
    semester: clean.semester,
    topics: clean.topics,
    courseWork: clean.courseWork.map(({ alternateLink, ...w }) => w),
    courseWorkMaterials: clean.courseWorkMaterials.map(({ alternateLink, ...m }) => m),
    announcements: clean.announcements.map(({ alternateLink, ...a }) => a),
    warnings: clean.warnings,
  });
}

export async function getTodoAndDeadlinesData({
  status = 'pending',
  days_ahead,
  courseId,
  course_query,
  include_archived = false,
  compact = false,
  bypassCache = false,
} = {}) {
  const courses = await resolveTargetCourses({ courseId, course_query, include_archived, bypassCache });

  const now = Date.now();
  const maxDue =
    typeof days_ahead === 'number' && Number.isFinite(days_ahead)
      ? now + days_ahead * 86_400_000
      : null;

  // Bounded concurrency pool reusing cached courseContent entries
  const perCourse = await mapPool(courses, 4, async (c) => {
    const content = await getCourseContentDataInternal(c.id, bypassCache);
    return content.courseWork.map((w) => {
      const subState = w.submissionState || 'CREATED';
      const isDone = subState === 'TURNED_IN' || subState === 'RETURNED';
      const dueMs = w._dueMs ?? null;
      const isOverdue = !isDone && dueMs !== null && dueMs < now;
      const bucket = isDone ? 'done' : isOverdue ? 'missing' : 'assigned';

      return {
        courseId: c.id,
        courseName: c.name,
        id: w.id,
        title: w.title,
        description: w.description,
        type: w.type,
        due: w.due,
        _dueMs: dueMs,
        status: bucket,
        submissionState: subState,
        maxPoints: w.maxPoints,
        assignedGrade: w.assignedGrade,
        alternateLink: w.alternateLink,
        materials: w.materials,
      };
    });
  });

  const items = [];
  for (const res of perCourse) {
    if (res.status === 'fulfilled') items.push(...res.value);
  }

  const normalizedStatus = String(status || 'pending').toLowerCase();
  const filtered = items
    .filter((item) => {
      if (normalizedStatus === 'all') return true;
      if (normalizedStatus === 'pending') return item.status === 'assigned' || item.status === 'missing';
      return item.status === normalizedStatus;
    })
    .filter((item) => {
      if (maxDue === null) return true;
      if (item._dueMs === null) return false;
      if (item.status === 'missing' && (normalizedStatus === 'missing' || normalizedStatus === 'pending')) {
        return true;
      }
      return item._dueMs <= maxDue;
    })
    .sort((a, b) => {
      if (a._dueMs === null && b._dueMs === null) return 0;
      if (a._dueMs === null) return 1;
      if (b._dueMs === null) return -1;
      return a._dueMs - b._dueMs;
    })
    .map(({ _dueMs, ...rest }) => rest);

  const out = {
    filter: {
      status: normalizedStatus,
      days_ahead: days_ahead ?? null,
      courseId: courseId ?? null,
      ...(course_query ? { course_query } : {}),
    },
    count: filtered.length,
    items: compact ? filtered.map((i) => stripEmpty({ ...i, alternateLink: undefined })) : filtered,
  };
  return out;
}

async function getCourseContentDataInternal(courseId, bypassCache = false) {
  const cacheKey = `course:${courseId}`;
  const existing = classroomCache.entries.get(cacheKey);
  if (existing && !bypassCache && Date.now() <= existing.staleUntil) {
    // Delegate through getOrFetch so hit/stale telemetry and SWR behave uniformly
    return classroomCache.getOrFetch(
      cacheKey,
      () => fetchCourseRaw(courseId),
      { ttlMs: CACHE_TTL.courseFresh, staleMs: CACHE_TTL.courseStale, bypass: false }
    );
  }
  return classroomCache.getOrFetch(
    cacheKey,
    () => fetchCourseRaw(courseId),
    { ttlMs: CACHE_TTL.courseFresh, staleMs: CACHE_TTL.courseStale, bypass: bypassCache }
  );
}

async function fetchCourseRaw(courseId) {
  const base = `/courses/${encodeURIComponent(courseId)}`;
  const results = await Promise.allSettled([
    listAll(`${base}/topics`, 'topic'),
    listAll(`${base}/courseWork`, 'courseWork'),
    listAll(`${base}/courseWorkMaterials`, 'courseWorkMaterial'),
    listAll(`${base}/announcements`, 'announcements'),
    listAll(`${base}/courseWork/-/studentSubmissions`, 'studentSubmissions'),
  ]);

  const [topicsRes, workRes, matsRes, annRes, subsRes] = results;
  const coreFailures = [topicsRes, workRes, matsRes, annRes].filter((r) => r.status === 'rejected');
  if (coreFailures.length === 4) {
    throw coreFailures[0].reason;
  }

  const topics = topicsRes.status === 'fulfilled' ? topicsRes.value : [];
  const work = workRes.status === 'fulfilled' ? workRes.value : [];
  const mats = matsRes.status === 'fulfilled' ? matsRes.value : [];
  const ann = annRes.status === 'fulfilled' ? annRes.value : [];
  const subs = subsRes.status === 'fulfilled' ? subsRes.value : [];

  const warnings = [];
  const names = ['topics', 'courseWork', 'courseWorkMaterials', 'announcements', 'studentSubmissions'];
  results.forEach((r, idx) => {
    if (r.status === 'rejected') {
      warnings.push(`${names[idx]}: ${r.reason?.message || r.reason}`);
    }
  });

  const topicMap = Object.fromEntries(topics.map((t) => [t.topicId, t.name]));
  const subByWorkId = Object.fromEntries(subs.map((s) => [s.courseWorkId, s]));

  const out = {
    courseId,
    topics: topics.map((t) => t.name),
    courseWork: work.map((w) => {
      const sub = subByWorkId[w.id];
      return {
        id: w.id,
        title: w.title,
        description: w.description,
        due: formatDue(w.dueDate, w.dueTime),
        _dueMs: dueTimestamp(w.dueDate, w.dueTime),
        topic: topicMap[w.topicId],
        type: w.workType,
        maxPoints: w.maxPoints,
        alternateLink: w.alternateLink,
        submissionState: sub?.state,
        late: sub ? Boolean(sub.late) : undefined,
        assignedGrade: sub?.assignedGrade,
        materials: normalizeMaterials(w.materials),
      };
    }),
    courseWorkMaterials: mats.map((m) => ({
      id: m.id,
      title: m.title,
      description: m.description,
      topic: topicMap[m.topicId],
      created: m.creationTime,
      alternateLink: m.alternateLink,
      materials: normalizeMaterials(m.materials),
    })),
    announcements: ann.map((a) => ({
      id: a.id,
      text: a.text,
      created: a.creationTime,
      alternateLink: a.alternateLink,
      materials: normalizeMaterials(a.materials),
    })),
  };
  if (warnings.length) out.warnings = warnings;
  return out;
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

export async function searchClassroomData({
  query,
  courseId,
  course_query,
  kind = 'all',
  only_with_files = false,
  include_archived = false,
  compact = false,
  bypassCache = false,
} = {}) {
  if (!query || !String(query).trim()) throw new Error('query is required');
  const terms = String(query)
    .toLowerCase()
    .trim()
    .split(/\s+/)
    .filter(Boolean);

  const courses = await resolveTargetCourses({ courseId, course_query, include_archived, bypassCache });
  const contents = await mapPool(courses, 4, async (c) => ({
    course: c,
    data: await getCourseContentDataInternal(c.id, bypassCache),
  }));

  const targetKind = String(kind || 'all');
  const matches = [];
  for (const res of contents) {
    if (res.status !== 'fulfilled') continue;
    const { course, data } = res.value;

    if (targetKind === 'all' || targetKind === 'courseWork') {
      for (const w of data.courseWork) {
        if (only_with_files && !w.materials.length) continue;
        const matText = w.materials.map((m) => `${m.title || ''} ${m.kind || ''}`).join(' ');
        const haystack = `${w.title || ''} ${w.description || ''} ${w.topic || ''} ${w.submissionState || ''} ${matText}`.toLowerCase();
        if (terms.every((t) => haystack.includes(t))) {
          matches.push({
            kind: 'courseWork',
            courseId: course.id,
            courseName: course.name,
            id: w.id,
            title: w.title,
            due: w.due,
            submissionState: w.submissionState,
            snippet: makeSnippet(w.description || w.title || matText, terms),
            alternateLink: w.alternateLink,
            materials: w.materials,
          });
        }
      }
    }

    if (targetKind === 'all' || targetKind === 'material') {
      for (const m of data.courseWorkMaterials) {
        if (only_with_files && !m.materials.length) continue;
        const matText = m.materials.map((x) => `${x.title || ''} ${x.kind || ''}`).join(' ');
        const haystack = `${m.title || ''} ${m.description || ''} ${m.topic || ''} ${matText}`.toLowerCase();
        if (terms.every((t) => haystack.includes(t))) {
          matches.push({
            kind: 'material',
            courseId: course.id,
            courseName: course.name,
            id: m.id,
            title: m.title,
            created: m.created,
            snippet: makeSnippet(m.description || m.title || matText, terms),
            alternateLink: m.alternateLink,
            materials: m.materials,
          });
        }
      }
    }

    if (targetKind === 'all' || targetKind === 'announcement') {
      for (const a of data.announcements) {
        if (only_with_files && !a.materials.length) continue;
        const matText = a.materials.map((x) => `${x.title || ''} ${x.kind || ''}`).join(' ');
        const haystack = `${a.text || ''} ${matText}`.toLowerCase();
        if (terms.every((t) => haystack.includes(t))) {
          matches.push({
            kind: 'announcement',
            courseId: course.id,
            courseName: course.name,
            id: a.id,
            title: 'Announcement',
            created: a.created,
            snippet: makeSnippet(a.text || matText, terms),
            alternateLink: a.alternateLink,
            materials: a.materials,
          });
        }
      }
    }
  }

  return {
    query,
    ...(course_query ? { course_query } : {}),
    ...(targetKind !== 'all' ? { kind: targetKind } : {}),
    count: matches.length,
    matches: compact ? matches.map((m) => stripEmpty({ ...m, alternateLink: undefined })) : matches,
  };
}

function classifyAttachmentType(att) {
  if (!att || att.kind !== 'driveFile') return att?.kind || 'other';
  const name = String(att.title || '').toLowerCase();
  const ext = name.includes('.') ? name.slice(name.lastIndexOf('.')) : '';
  if (['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg'].includes(ext)) return 'image';
  if (ext === '.pdf') return 'pdf';
  if (['.doc', '.docx', '.rtf'].includes(ext)) return 'doc';
  if (['.ppt', '.pptx'].includes(ext)) return 'slides';
  if (['.xls', '.xlsx', '.csv', '.tsv'].includes(ext)) return 'sheet';
  if (
    [
      '.txt', '.md', '.json', '.xml', '.yaml', '.yml', '.html', '.css',
      '.js', '.ts', '.py', '.java', '.kt', '.c', '.cpp', '.h', '.cs', '.go', '.rs', '.sql', '.sh', '.ipynb',
    ].includes(ext)
  ) {
    return 'code';
  }
  return 'driveFile';
}

export async function listCourseFilesData({
  courseId,
  course_query,
  kind = 'all',
  file_type = 'all',
  query,
  include_archived = false,
  compact = false,
  bypassCache = false,
} = {}) {
  if (!courseId && (!course_query || !String(course_query).trim())) {
    throw new Error('Provide either courseId or course_query to list files');
  }
  const courses = await resolveTargetCourses({ courseId, course_query, include_archived, bypassCache });
  const contents = await mapPool(courses, 4, async (c) => ({
    course: c,
    data: await getCourseContentDataInternal(c.id, bypassCache),
  }));

  const targetKind = String(kind || 'all');
  const targetType = String(file_type || 'all');
  const qTerms = query ? String(query).toLowerCase().trim().split(/\s+/).filter(Boolean) : [];
  const files = [];

  for (const res of contents) {
    if (res.status !== 'fulfilled') continue;
    const { course, data } = res.value;

    const pushMaterials = (source, sourceId, sourceTitle, timestamp, materials) => {
      for (const att of materials || []) {
        const fType = classifyAttachmentType(att);
        if (targetType !== 'all') {
          if (targetType === 'driveFile' && att.kind !== 'driveFile') continue;
          if (targetType !== 'driveFile' && fType !== targetType) continue;
        }
        if (qTerms.length) {
          const hay = `${att.title || ''} ${sourceTitle || ''} ${course.name || ''}`.toLowerCase();
          if (!qTerms.every((t) => hay.includes(t))) continue;
        }
        files.push({
          courseId: course.id,
          courseName: course.name,
          source,
          sourceId,
          sourceTitle,
          date: timestamp,
          kind: att.kind,
          fileType: fType,
          title: att.title,
          fileId: att.fileId,
          url: att.url,
        });
      }
    };

    if (targetKind === 'all' || targetKind === 'courseWork') {
      for (const w of data.courseWork) {
        pushMaterials('courseWork', w.id, w.title, w.due, w.materials);
      }
    }
    if (targetKind === 'all' || targetKind === 'material') {
      for (const m of data.courseWorkMaterials) {
        pushMaterials('material', m.id, m.title, m.created, m.materials);
      }
    }
    if (targetKind === 'all' || targetKind === 'announcement') {
      for (const a of data.announcements) {
        pushMaterials('announcement', a.id, makeSnippet(a.text, []) || 'Announcement', a.created, a.materials);
      }
    }
  }

  return {
    count: files.length,
    files: compact ? files.map((f) => stripEmpty({ ...f, url: f.fileId ? undefined : f.url })) : files,
  };
}

export async function getRecentAnnouncementsData({
  courseId,
  course_query,
  days_back = 14,
  limit = 25,
  include_archived = false,
  compact = false,
  bypassCache = false,
} = {}) {
  const courses = await resolveTargetCourses({ courseId, course_query, include_archived, bypassCache });
  const contents = await mapPool(courses, 4, async (c) => ({
    course: c,
    data: await getCourseContentDataInternal(c.id, bypassCache),
  }));

  const cutoff =
    typeof days_back === 'number' && Number.isFinite(days_back) && days_back > 0
      ? Date.now() - days_back * 86_400_000
      : null;

  const list = [];
  for (const res of contents) {
    if (res.status !== 'fulfilled') continue;
    const { course, data } = res.value;
    for (const a of data.announcements) {
      const ts = Date.parse(a.created || '');
      if (cutoff !== null && Number.isFinite(ts) && ts < cutoff) continue;
      list.push({
        courseId: course.id,
        courseName: course.name,
        id: a.id,
        text: a.text,
        created: a.created,
        _ts: Number.isFinite(ts) ? ts : 0,
        alternateLink: a.alternateLink,
        materials: a.materials,
      });
    }
  }

  list.sort((a, b) => b._ts - a._ts);
  const capped = list.slice(0, Math.max(1, Math.min(limit || 25, 100))).map(({ _ts, ...rest }) => rest);

  return {
    count: capped.length,
    announcements: compact ? capped.map((a) => stripEmpty({ ...a, alternateLink: undefined })) : capped,
  };
}

export async function getGradesSummaryData({
  courseId,
  course_query,
  include_archived = false,
  compact = false,
  bypassCache = false,
} = {}) {
  const courses = await resolveTargetCourses({ courseId, course_query, include_archived, bypassCache });
  const contents = await mapPool(courses, 4, async (c) => ({
    course: c,
    data: await getCourseContentDataInternal(c.id, bypassCache),
  }));

  let overallEarned = 0;
  let overallPossible = 0;
  let totalGraded = 0;
  const courseSummaries = [];

  for (const res of contents) {
    if (res.status !== 'fulfilled') continue;
    const { course, data } = res.value;
    const gradedItems = [];
    let earned = 0;
    let possible = 0;

    for (const w of data.courseWork) {
      const hasGrade = typeof w.assignedGrade === 'number' && Number.isFinite(w.assignedGrade);
      const isReturned = w.submissionState === 'RETURNED';
      if (!hasGrade && !isReturned) continue;

      if (hasGrade && typeof w.maxPoints === 'number' && w.maxPoints > 0) {
        earned += w.assignedGrade;
        possible += w.maxPoints;
      }
      gradedItems.push({
        id: w.id,
        title: w.title,
        type: w.type,
        due: w.due,
        assignedGrade: w.assignedGrade,
        maxPoints: w.maxPoints,
        submissionState: w.submissionState,
        late: w.late,
      });
    }

    totalGraded += gradedItems.length;
    overallEarned += earned;
    overallPossible += possible;

    const pct = possible > 0 ? Math.round((earned / possible) * 1000) / 10 : null;
    courseSummaries.push({
      courseId: course.id,
      courseName: course.name,
      gradedCount: gradedItems.length,
      totalWorkCount: data.courseWork.length,
      earnedPoints: earned,
      possiblePoints: possible,
      percentage: pct,
      items: compact ? gradedItems.map((i) => stripEmpty(i)) : gradedItems,
    });
  }

  return {
    courseCount: courseSummaries.length,
    gradedCount: totalGraded,
    overallEarnedPoints: overallEarned,
    overallPossiblePoints: overallPossible,
    overallPercentage: overallPossible > 0 ? Math.round((overallEarned / overallPossible) * 1000) / 10 : null,
    courses: compact ? courseSummaries.map((c) => stripEmpty(c)) : courseSummaries,
  };
}

// ---- Drive file readers ----
const EXPORT = {
  'application/vnd.google-apps.document': 'text/plain',
  'application/vnd.google-apps.presentation': 'text/plain',
  'application/vnd.google-apps.spreadsheet': 'text/csv',
};

const EXT_TO_MIME = {
  '.pdf': 'application/pdf',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain',
  '.md': 'text/markdown',
  '.markdown': 'text/markdown',
  '.csv': 'text/csv',
  '.tsv': 'text/tab-separated-values',
  '.json': 'application/json',
  '.jsonl': 'application/json',
  '.xml': 'application/xml',
  '.yaml': 'application/yaml',
  '.yml': 'application/yaml',
  '.html': 'text/html',
  '.htm': 'text/html',
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.cjs': 'text/javascript',
  '.ts': 'text/plain',
  '.tsx': 'text/plain',
  '.jsx': 'text/plain',
  '.py': 'text/plain',
  '.java': 'text/plain',
  '.kt': 'text/plain',
  '.kts': 'text/plain',
  '.c': 'text/plain',
  '.h': 'text/plain',
  '.cpp': 'text/plain',
  '.hpp': 'text/plain',
  '.cc': 'text/plain',
  '.cs': 'text/plain',
  '.go': 'text/plain',
  '.rs': 'text/plain',
  '.rb': 'text/plain',
  '.php': 'text/plain',
  '.sql': 'text/plain',
  '.sh': 'text/plain',
  '.bash': 'text/plain',
  '.zsh': 'text/plain',
  '.ps1': 'text/plain',
  '.r': 'text/plain',
  '.m': 'text/plain',
  '.tex': 'text/plain',
  '.log': 'text/plain',
  '.ini': 'text/plain',
  '.toml': 'text/plain',
  '.gradle': 'text/plain',
  '.properties': 'text/plain',
  '.ipynb': 'application/json',
};

function inferMimeType(meta) {
  const mt = String(meta?.mimeType || '').toLowerCase();
  const name = String(meta?.name || '').toLowerCase();
  const dot = name.lastIndexOf('.');
  const ext = dot !== -1 ? name.slice(dot) : '';
  if (!mt || mt === 'application/octet-stream' || mt === 'binary/octet-stream' || mt === 'application/x-unknown') {
    if (ext && EXT_TO_MIME[ext]) return EXT_TO_MIME[ext];
  }
  return mt === 'image/jpg' ? 'image/jpeg' : mt;
}

function xlsxText(files, strFromU8) {
  const sharedStrings = [];
  if (files['xl/sharedStrings.xml']) {
    const ssXml = strFromU8(files['xl/sharedStrings.xml']);
    for (const si of ssXml.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)) {
      const t = si[1].replace(/<[^>]+>/g, '');
      sharedStrings.push(decodeXmlEntities(t));
    }
  }
  const sheets = Object.keys(files)
    .filter((n) => /^xl\/worksheets\/sheet\d+\.xml$/.test(n))
    .sort((a, b) => Number.parseInt(a.match(/\d+/)[0], 10) - Number.parseInt(b.match(/\d+/)[0], 10));

  return sheets
    .map((sheetName, idx) => {
      const xml = strFromU8(files[sheetName]);
      const rows = [];
      for (const rowMatch of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
        const cells = [];
        for (const cellMatch of rowMatch[1].matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>/g)) {
          const attrs = cellMatch[1];
          const body = cellMatch[2];
          const typeMatch = /\bt="([^"]+)"/.exec(attrs);
          const cellType = typeMatch ? typeMatch[1] : '';
          let val = '';
          if (cellType === 'inlineStr') {
            val = decodeXmlEntities(body.replace(/<[^>]+>/g, ''));
          } else {
            const vMatch = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(body);
            if (vMatch) {
              const raw = decodeXmlEntities(vMatch[1]);
              val = cellType === 's' ? (sharedStrings[Number.parseInt(raw, 10)] ?? raw) : raw;
            }
          }
          cells.push(val);
        }
        if (cells.some((c) => c !== '')) rows.push(cells.join('\t'));
      }
      return `--- Sheet ${idx + 1} ---\n${rows.join('\n')}`;
    })
    .join('\n\n');
}

async function officeText(buf, mt) {
  const { unzipSync, strFromU8 } = await loadFflate();
  const files = unzipSync(buf);
  if (mt.includes('spreadsheetml')) {
    return xlsxText(files, strFromU8);
  }
  const names = mt.includes('wordprocessingml')
    ? ['word/document.xml'].filter((n) => files[n])
    : Object.keys(files)
        .filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n))
        .sort((a, b) => Number.parseInt(a.match(/\d+/)[0], 10) - Number.parseInt(b.match(/\d+/)[0], 10));

  return names
    .map((n, i) => {
      const xml = decodeXmlEntities(
        strFromU8(files[n])
          .replace(/<\/(w|a):p>/g, '\n')
          .replace(/<[^>]+>/g, '')
      );
      return names.length > 1 ? `--- Slide ${i + 1} ---\n${xml.trim()}` : xml.trim();
    })
    .join('\n\n');
}

const OFFICE_ZIP = /wordprocessingml\.document|presentationml\.presentation|spreadsheetml\.sheet/;
const OFFICE = /officedocument|msword|ms-powerpoint|ms-excel/;

async function resolveDriveFileMeta(initialFileId) {
  const visited = new Set();
  let currentId = initialFileId;
  for (let depth = 0; depth < 3; depth += 1) {
    if (visited.has(currentId)) {
      throw new Error(`Circular Google Drive shortcut detected for file ${initialFileId}`);
    }
    visited.add(currentId);
    const enc = encodeURIComponent(currentId);
    const meta = await g(
      `${DRIVE}/files/${enc}?fields=id,name,mimeType,size,webViewLink,shortcutDetails&supportsAllDrives=true`
    );
    if (meta.mimeType === 'application/vnd.google-apps.shortcut' && meta.shortcutDetails?.targetId) {
      currentId = meta.shortcutDetails.targetId;
      continue;
    }
    return meta;
  }
  throw new Error(`Drive shortcut chain exceeded max depth for file ${initialFileId}`);
}

export async function readFileData({ fileId, max_chars = 60000, bypassCache = false } = {}) {
  if (!fileId) throw new Error('fileId is required');
  const cacheKey = `file:${fileId}:${max_chars}`;

  return classroomCache.getOrFetch(
    cacheKey,
    async () => {
      const meta = await resolveDriveFileMeta(fileId);
      const id = encodeURIComponent(meta.id || fileId);
      const mt = inferMimeType(meta);
      const media = () => g(`${DRIVE}/files/${id}?alt=media&supportsAllDrives=true`, { raw: true });

      const formatText = (rawText) => {
        const truncated = rawText.length > max_chars;
        const textOut = truncated
          ? `${rawText.slice(0, max_chars)}\n\n[truncated: showing ${max_chars} of ${rawText.length} chars]`
          : rawText;
        return {
          kind: 'text',
          fileId: meta.id,
          name: meta.name,
          mimeType: mt,
          webViewLink: meta.webViewLink,
          truncated,
          text: textOut,
        };
      };

      if (EXPORT[mt]) {
        const r = await g(`${DRIVE}/files/${id}/export?mimeType=${encodeURIComponent(EXPORT[mt])}`, { raw: true });
        return formatText(`# ${meta.name}\n\n${await r.text()}`);
      }
      if (mt === 'application/vnd.google-apps.drawing') {
        const r = await g(`${DRIVE}/files/${id}/export?mimeType=${encodeURIComponent('image/png')}`, { raw: true });
        const base64 = Buffer.from(await r.arrayBuffer()).toString('base64');
        return {
          kind: 'image',
          fileId: meta.id,
          name: meta.name,
          mimeType: 'image/png',
          webViewLink: meta.webViewLink,
          base64,
        };
      }
      if (mt === 'application/vnd.google-apps.form') {
        return formatText(
          `# ${meta.name}\n\nThis attachment is a Google Form and must be opened in a browser: ${meta.webViewLink || '(no link)'}`
        );
      }
      if (mt === 'application/pdf') {
        if (Number(meta.size) > MAX_EXTRACT_BYTES) {
          throw new Error(`PDF too large (${meta.size} bytes, limit 20MB). Link: ${meta.webViewLink}`);
        }
        const { extractText, getDocumentProxy } = await loadUnpdf();
        const pdf = await getDocumentProxy(new Uint8Array(await (await media()).arrayBuffer()));
        const { text: t } = await extractText(pdf, { mergePages: true });
        return formatText(`# ${meta.name}\n\n${t || '(no extractable text - probably a scanned PDF)'}`);
      }
      if (/^image\/(jpeg|png|webp|gif)$/.test(mt)) {
        if (Number(meta.size) > 4_000_000) {
          throw new Error(`Image too large (${meta.size} bytes, limit ~4MB). Link: ${meta.webViewLink}`);
        }
        const base64 = Buffer.from(await (await media()).arrayBuffer()).toString('base64');
        return {
          kind: 'image',
          fileId: meta.id,
          name: meta.name,
          mimeType: mt,
          webViewLink: meta.webViewLink,
          base64,
        };
      }
      if (mt === 'image/svg+xml') {
        return formatText(`# ${meta.name}\n\n${await (await media()).text()}`);
      }
      if (OFFICE_ZIP.test(mt)) {
        if (Number(meta.size) > MAX_EXTRACT_BYTES) {
          throw new Error(`Office file too large (${meta.size} bytes, limit 20MB). Link: ${meta.webViewLink}`);
        }
        const extracted = await officeText(new Uint8Array(await (await media()).arrayBuffer()), mt);
        return formatText(`# ${meta.name}\n\n${extracted}`);
      }
      if (OFFICE.test(mt)) {
        throw new Error(
          `"${meta.name}" (${mt}) isn't a readable format here (only .docx/.pptx/.xlsx). Open it here: ${meta.webViewLink}`
        );
      }
      if (
        mt.startsWith('text/') ||
        /json|xml|javascript|typescript|ecmascript|x-sh|yaml|sql|csv|markdown|x-python/.test(mt)
      ) {
        return formatText(`# ${meta.name}\n\n${await (await media()).text()}`);
      }
      throw new Error(`Unsupported file type ${meta.mimeType || mt} for "${meta.name}". Link: ${meta.webViewLink}`);
    },
    { ttlMs: CACHE_TTL.fileFresh, staleMs: CACHE_TTL.fileStale, bypass: bypassCache }
  );
}

export async function batchReadFilesData({ fileIds, max_chars_each = 20000, bypassCache = false } = {}) {
  if (!Array.isArray(fileIds) || fileIds.length === 0) {
    throw new Error('fileIds must be a non-empty array');
  }
  if (fileIds.length > 5) {
    throw new Error('batch_read_files supports at most 5 fileIds per call');
  }
  const uniqueIds = [...new Set(fileIds.map((id) => String(id).trim()).filter(Boolean))];
  if (uniqueIds.length === 0) {
    throw new Error('fileIds must contain at least one valid Drive fileId');
  }
  const maxChars = Number.isFinite(max_chars_each) && max_chars_each > 0 ? max_chars_each : 20000;
  const settled = await mapPool(uniqueIds, 3, (fid) =>
    readFileData({ fileId: fid, max_chars: maxChars, bypassCache })
  );
  const files = settled.map((res, idx) =>
    res.status === 'fulfilled'
      ? res.value
      : { kind: 'error', fileId: uniqueIds[idx], error: String(res.reason?.message || res.reason) }
  );
  return { count: files.length, files };
}

/**
 * Fetches Drive metadata and (optionally) raw bytes for Classroom -> NotebookLM transfers.
 * Google Workspace docs are exported as PDF so NotebookLM preserves layout and citations.
 */
export async function getDriveFileMeta(fileId) {
  const meta = await resolveDriveFileMeta(fileId);
  return {
    fileId: meta.id,
    name: meta.name,
    mimeType: inferMimeType(meta),
    rawMimeType: meta.mimeType,
    size: Number(meta.size) || 0,
    webViewLink: meta.webViewLink || '',
  };
}

export async function getDriveFileRawBytes(fileId) {
  const meta = await resolveDriveFileMeta(fileId);
  const enc = encodeURIComponent(meta.id || fileId);
  const mt = inferMimeType(meta);

  if (Number(meta.size) > MAX_EXTRACT_BYTES) {
    throw new Error(`File "${meta.name}" exceeds the 20MB transfer limit (${meta.size} bytes).`);
  }

  let res;
  let outMime = mt;
  let filename = meta.name || `${meta.id}.bin`;

  if (mt === 'application/vnd.google-apps.document' || mt === 'application/vnd.google-apps.presentation') {
    outMime = 'application/pdf';
    if (!filename.toLowerCase().endsWith('.pdf')) filename = `${filename}.pdf`;
    res = await g(`${DRIVE}/files/${enc}/export?mimeType=${encodeURIComponent('application/pdf')}`, { raw: true });
  } else if (mt === 'application/vnd.google-apps.spreadsheet') {
    outMime = 'text/csv';
    if (!filename.toLowerCase().endsWith('.csv')) filename = `${filename}.csv`;
    res = await g(`${DRIVE}/files/${enc}/export?mimeType=${encodeURIComponent('text/csv')}`, { raw: true });
  } else if (mt === 'application/vnd.google-apps.drawing') {
    outMime = 'image/png';
    if (!filename.toLowerCase().endsWith('.png')) filename = `${filename}.png`;
    res = await g(`${DRIVE}/files/${enc}/export?mimeType=${encodeURIComponent('image/png')}`, { raw: true });
  } else {
    res = await g(`${DRIVE}/files/${enc}?alt=media&supportsAllDrives=true`, { raw: true });
  }

  const bytes = new Uint8Array(await res.arrayBuffer());
  return {
    fileId: meta.id,
    filename,
    mimeType: outMime,
    webViewLink: meta.webViewLink || '',
    bytes,
  };
}

export async function warmClassroomCache() {
  const started = Date.now();
  const courses = await listCoursesData({ include_archived: false, bypassCache: true });
  const targetCourses = Array.isArray(courses) ? courses.slice(0, 12) : [];
  const results = await mapPool(targetCourses, 4, (c) => getCourseContentDataInternal(c.id, true));
  const warmedCourses = results.filter((r) => r.status === 'fulfilled').length;
  return {
    warmedCourses,
    totalActiveCourses: targetCourses.length,
    durationMs: Date.now() - started,
  };
}

// ---- MCP Server Factory (with Telemetry & Client Detection) ----
const mcpText = (s) => ({
  content: [{ type: 'text', text: typeof s === 'string' ? s : JSON.stringify(s) }],
});
const mcpFail = (e) => ({
  isError: true,
  content: [{ type: 'text', text: String(e?.message || e) }],
});

function summarizeArgs(operation, args = {}) {
  if (!args || typeof args !== 'object') return '';
  if (operation === 'get_course_content') {
    return args.courseId ? `course:${args.courseId}` : args.course_query ? `course~"${args.course_query}"` : '';
  }
  if (operation === 'read_file' && args.fileId) return `file:${args.fileId}`;
  if (operation === 'batch_read_files' && Array.isArray(args.fileIds)) {
    return `files:${args.fileIds.length}`;
  }
  if (operation === 'list_course_files') {
    return [args.courseId || args.course_query, args.file_type !== 'all' ? args.file_type : null, args.query]
      .filter(Boolean)
      .join(' ');
  }
  if (operation === 'search_classroom' && args.query) {
    return [
      `q:"${args.query}"`,
      args.courseId ? `course:${args.courseId}` : args.course_query ? `in:"${args.course_query}"` : null,
    ]
      .filter(Boolean)
      .join(' ');
  }
  if (operation === 'get_todo_and_deadlines') {
    return [args.status || 'pending', args.days_ahead ? `${args.days_ahead}d` : null, args.courseId || args.course_query]
      .filter(Boolean)
      .join(' ');
  }
  if (operation === 'get_recent_announcements') {
    return [args.days_back ? `${args.days_back}d` : null, args.courseId || args.course_query]
      .filter(Boolean)
      .join(' ') || 'recent';
  }
  if (operation === 'get_grades_summary') {
    return args.courseId || args.course_query || 'all';
  }
  if (operation === 'list_courses') {
    return [args.semester, args.query, args.include_archived ? '+archived' : null].filter(Boolean).join(' ') || 'active';
  }
  return '';
}

export function buildServer(context = {}) {
  const s = new McpServer({ name: 'classsync-hub', version: '2.0.0' });
  const bot = context.bot || {
    id: 'stdio',
    name: 'Local stdio',
    platform: 'stdio',
    scopes: ['read_classroom', 'read_files', 'read_notebooklm', 'write_notebooklm'],
  };
  const transport = context.transport || 'mcp-stdio';

  const resolveClientHint = () => {
    let sdkClientName = '';
    try {
      const info = s.server?.getClientVersion?.();
      if (info?.name) {
        sdkClientName = info.version ? `${info.name}/${info.version}` : info.name;
      }
    } catch {
      // ignore if unavailable
    }
    return detectClientHint(context.headers || {}, sdkClientName || context.clientHint || '');
  };

  const wrapMcp = (operation, fn) => async (args) => {
    const started = Date.now();
    try {
      if (
        (operation === 'read_file' || operation === 'batch_read_files') &&
        Array.isArray(bot.scopes) &&
        !bot.scopes.includes('read_files')
      ) {
        throw new Error('Forbidden: this bot key does not have the read_files scope.');
      }
      const { result, trace } = await runWithCacheTrace(() => fn(args));
      const payloadBytes = Buffer.byteLength(JSON.stringify(result) || '', 'utf8');
      void store.recordUsage({
        botId: bot.id,
        botName: bot.name,
        platform: bot.platform,
        transport,
        operation,
        targetSummary: summarizeArgs(operation, args),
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
        targetSummary: summarizeArgs(operation, args),
        statusCode: 500,
        latencyMs: Date.now() - started,
        cacheStatus: 'BYPASS',
        bytesOut: 0,
        clientHint: resolveClientHint(),
        errorMessage: String(e?.message || e),
      });
      return mcpFail(e);
    }
  };

  s.registerTool(
    'list_courses',
    {
      description:
        "List the user's Google Classroom courses with normalized semester labels (e.g. \"Spring 2026\"). Filter with `query` or `semester`, then pass a course `id` or `course_query` to other tools.",
      inputSchema: {
        query: z.string().optional().describe('Search string for course name or section (e.g. "DS", "Calculus")'),
        semester: z.string().optional().describe('Optional semester filter (e.g. "Spring 2026", "Fall 2025")'),
        include_archived: z.boolean().optional().describe('Include archived/past courses (defaults to false)'),
        compact: z.boolean().optional().describe('Omit verbose URLs/empty fields to reduce tokens (defaults to false)'),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    wrapMcp('list_courses', async (args) => mcpText(await listCoursesData(args)))
  );

  s.registerTool(
    'get_course_content',
    {
      description:
        'Get everything in a course: topics, coursework (with student submission status & grade), materials, and announcements with normalized attachments (`fileId`s for `read_file`). Target by `courseId` or fuzzy `course_query` (e.g. "Data Structures" or "DS").',
      inputSchema: {
        courseId: z.string().optional().describe('Google Classroom course ID from list_courses'),
        course_query: z.string().optional().describe('Fuzzy class name or abbreviation (e.g. "Data Structures", "OS")'),
        include_archived: z.boolean().optional().describe('Allow matching archived courses when using course_query'),
        compact: z.boolean().optional().describe('Omit empty fields and redundant links to reduce tokens'),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    wrapMcp('get_course_content', async (args) => mcpText(await getCourseContentData(args)))
  );

  s.registerTool(
    'get_todo_and_deadlines',
    {
      description:
        'Get assignments and deadlines across courses (or a specific course via `courseId` or `course_query`), categorized into pending (`assigned` + `missing`), `assigned`, `missing` (overdue & unsubmitted), `done`, or `all`.',
      inputSchema: {
        status: z
          .enum(['pending', 'assigned', 'missing', 'done', 'all'])
          .optional()
          .describe('Filter by work status (defaults to "pending", which includes both assigned and overdue missing work)'),
        days_ahead: z
          .number()
          .positive()
          .optional()
          .describe('Only include items due within this many days from now (still retains overdue missing work for pending/missing)'),
        courseId: z.string().optional().describe('Optional single course ID to check'),
        course_query: z.string().optional().describe('Optional class name or abbreviation to filter by'),
        compact: z.boolean().optional().describe('Omit empty fields and redundant links to reduce tokens'),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    wrapMcp('get_todo_and_deadlines', async (args) => mcpText(await getTodoAndDeadlinesData(args)))
  );

  s.registerTool(
    'search_classroom',
    {
      description:
        'Search across coursework, materials, and announcements by keyword, optionally scoped to a specific class (`courseId` or `course_query`), item `kind`, or `only_with_files`. Returns snippets and attached Drive `fileId`s.',
      inputSchema: {
        query: z.string().min(1).describe('Keyword or phrase to search for'),
        courseId: z.string().optional().describe('Optional course ID to restrict search'),
        course_query: z.string().optional().describe('Optional fuzzy class name/abbreviation (e.g. "Linear Algebra", "DS")'),
        kind: z
          .enum(['all', 'courseWork', 'material', 'announcement'])
          .optional()
          .describe('Restrict search to coursework, materials, announcements, or all (default "all")'),
        only_with_files: z.boolean().optional().describe('Only return items that have attached files/links'),
        include_archived: z.boolean().optional().describe('Search archived courses too if matching course_query'),
        compact: z.boolean().optional().describe('Omit empty fields and redundant links to reduce tokens'),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    wrapMcp('search_classroom', async (args) => mcpText(await searchClassroomData(args)))
  );

  s.registerTool(
    'list_course_files',
    {
      description:
        'List all files, PDFs, slides, documents, code files, images, and links inside a specific class (`courseId` or `course_query`). Filter by `kind` (source) or `file_type` (`image`, `pdf`, `doc`, `slides`, `sheet`, `code`, `driveFile`, `youtube`, `link`), and pass returned `fileId`s to `read_file` or `batch_read_files`.',
      inputSchema: {
        courseId: z.string().optional().describe('Google Classroom course ID'),
        course_query: z.string().optional().describe('Fuzzy class name or abbreviation (e.g. "Calculus", "DS")'),
        kind: z
          .enum(['all', 'courseWork', 'material', 'announcement'])
          .optional()
          .describe('Filter by where the file was posted (default "all")'),
        file_type: z
          .enum(['all', 'driveFile', 'image', 'pdf', 'doc', 'slides', 'sheet', 'code', 'youtube', 'link', 'form'])
          .optional()
          .describe('Filter by attachment file type (default "all")'),
        query: z.string().optional().describe('Optional filename or parent title keyword filter'),
        include_archived: z.boolean().optional().describe('Include archived courses when resolving course_query'),
        compact: z.boolean().optional().describe('Omit redundant URLs/empty fields to reduce tokens'),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    wrapMcp('list_course_files', async (args) => mcpText(await listCourseFilesData(args)))
  );

  s.registerTool(
    'read_file',
    {
      description:
        'Read a Google Drive file by `fileId`: Google Docs/Slides/Sheets/Drawings, Drive shortcuts, PDFs, Word `.docx`, PowerPoint `.pptx`, Excel `.xlsx`, code/text/markdown files (including `application/octet-stream` extension fallback), and images (`png`/`jpeg`/`webp`/`gif`/`svg`).',
      inputSchema: {
        fileId: z.string().describe('Google Drive fileId from course content, list_course_files, or search results'),
        max_chars: z.number().int().positive().optional().describe('Max characters to return for text documents (default 60000)'),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    wrapMcp('read_file', async (args) => {
      const res = await readFileData(args);
      if (res.kind === 'image') {
        return {
          content: [
            { type: 'text', text: res.name },
            { type: 'image', data: res.base64, mimeType: res.mimeType },
          ],
        };
      }
      return mcpText(res.text);
    })
  );

  s.registerTool(
    'batch_read_files',
    {
      description:
        'Read up to 5 Google Drive files in parallel by `fileIds`. Supports text, PDFs, Office docs, code files, and native image blocks.',
      inputSchema: {
        fileIds: z.array(z.string()).min(1).max(5).describe('1 to 5 Google Drive fileIds to read in parallel'),
        max_chars_each: z.number().int().positive().optional().describe('Max characters per text document (default 20000)'),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    wrapMcp('batch_read_files', async (args) => {
      const res = await batchReadFilesData(args);
      const content = [];
      const textSummaries = [];
      for (const f of res.files) {
        if (f.kind === 'image') {
          content.push({ type: 'text', text: `Image: ${f.name} (fileId: ${f.fileId})` });
          content.push({ type: 'image', data: f.base64, mimeType: f.mimeType });
        } else if (f.kind === 'error') {
          textSummaries.push({ fileId: f.fileId, error: f.error });
        } else {
          textSummaries.push({
            fileId: f.fileId,
            name: f.name,
            mimeType: f.mimeType,
            truncated: f.truncated,
            text: f.text,
          });
        }
      }
      if (textSummaries.length > 0 || content.length === 0) {
        content.unshift({ type: 'text', text: JSON.stringify({ count: res.count, files: textSummaries }) });
      }
      return { content };
    })
  );

  s.registerTool(
    'get_recent_announcements',
    {
      description:
        'Fetch recent instructor announcements across all active courses or a specific class (`courseId` or `course_query`), ordered newest-first with attachment `fileId`s.',
      inputSchema: {
        courseId: z.string().optional().describe('Optional course ID to filter by'),
        course_query: z.string().optional().describe('Optional fuzzy class name/abbreviation'),
        days_back: z.number().nonnegative().optional().describe('Lookback window in days (default 14, 0 = all)'),
        limit: z.number().int().positive().max(100).optional().describe('Maximum announcements to return (default 25)'),
        compact: z.boolean().optional().describe('Omit empty fields and redundant links'),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    wrapMcp('get_recent_announcements', async (args) => mcpText(await getRecentAnnouncementsData(args)))
  );

  s.registerTool(
    'get_grades_summary',
    {
      description:
        'Summarize returned/graded assignments across courses (or one course via `courseId` or `course_query`), including earned points, max points, percentages, and per-assignment grades.',
      inputSchema: {
        courseId: z.string().optional().describe('Optional course ID to check'),
        course_query: z.string().optional().describe('Optional fuzzy class name/abbreviation'),
        include_archived: z.boolean().optional().describe('Include archived courses'),
        compact: z.boolean().optional().describe('Omit empty fields'),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    wrapMcp('get_grades_summary', async (args) => mcpText(await getGradesSummaryData(args)))
  );

  // Resource: live catalog of active courses
  s.registerResource(
    'active-courses',
    'classroom://courses',
    {
      title: 'Active Google Classroom Courses',
      description: 'JSON catalog of active Google Classroom courses grouped with semester labels',
      mimeType: 'application/json',
    },
    async () => {
      const started = Date.now();
      const { result: courses, trace } = await runWithCacheTrace(() =>
        listCoursesData({ include_archived: false })
      );
      const text = JSON.stringify(courses, null, 2);
      void store.recordUsage({
        botId: bot.id,
        botName: bot.name,
        platform: bot.platform,
        transport,
        operation: 'resource:courses',
        targetSummary: 'classroom://courses',
        statusCode: 200,
        latencyMs: Date.now() - started,
        cacheStatus: summarizeTrace(trace),
        bytesOut: Buffer.byteLength(text, 'utf8'),
        clientHint: resolveClientHint(),
      });
      return {
        contents: [
          {
            uri: 'classroom://courses',
            mimeType: 'application/json',
            text,
          },
        ],
      };
    }
  );

  // Prompts: reusable workflows for Claude / ChatGPT / Gemini / Cursor
  s.registerPrompt(
    'weekly_briefing',
    {
      description: 'Generate a prioritized briefing of upcoming and overdue Google Classroom coursework.',
      argsSchema: {
        days_ahead: z.string().optional().describe('Lookahead window in days (default 7)'),
      },
    },
    async ({ days_ahead = '7' }) => {
      void store.recordUsage({
        botId: bot.id,
        botName: bot.name,
        platform: bot.platform,
        transport,
        operation: 'prompt:weekly_briefing',
        targetSummary: `days_ahead=${days_ahead}`,
        statusCode: 200,
        latencyMs: 1,
        cacheStatus: 'BYPASS',
        bytesOut: 280,
        clientHint: resolveClientHint(),
      });
      return {
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text: `Use \`list_courses\`, \`get_todo_and_deadlines\` (with status="pending" and days_ahead=${days_ahead}), and \`get_recent_announcements\` to check all my active courses. Group the briefing into: (1) Overdue / Missing right now, (2) Due in the next ${days_ahead} days ordered by deadline, (3) Recent instructor announcements, and (4) Undated open work.`,
            },
          },
        ],
      };
    }
  );

  s.registerPrompt(
    'assignment_helper',
    {
      description: 'Inspect an assignment and any attached Drive specs/PDFs/images to help plan or solve it.',
      argsSchema: {
        course_query: z.string().describe('Course name or abbreviation (e.g. "DS", "OS")'),
        assignment_query: z.string().describe('Assignment title or keyword'),
      },
    },
    async ({ course_query, assignment_query }) => {
      void store.recordUsage({
        botId: bot.id,
        botName: bot.name,
        platform: bot.platform,
        transport,
        operation: 'prompt:assignment_helper',
        targetSummary: `${course_query}:${assignment_query}`,
        statusCode: 200,
        latencyMs: 1,
        cacheStatus: 'BYPASS',
        bytesOut: 320,
        clientHint: resolveClientHint(),
      });
      return {
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text: `Search for "${assignment_query}" inside class "${course_query}" using \`search_classroom\` (or \`get_course_content\` with course_query="${course_query}"), and read all attached Drive specs/PDFs/images using \`batch_read_files\` or \`read_file\`. Summarize deliverables, grading points, deadline, and a step-by-step action checklist.`,
            },
          },
        ],
      };
    }
  );

  s.registerPrompt(
    'study_plan',
    {
      description: 'Build a structured study plan for a course from its syllabus, materials, files, and deadlines.',
      argsSchema: {
        course_query: z.string().describe('Course name or abbreviation'),
      },
    },
    async ({ course_query }) => {
      void store.recordUsage({
        botId: bot.id,
        botName: bot.name,
        platform: bot.platform,
        transport,
        operation: 'prompt:study_plan',
        targetSummary: course_query,
        statusCode: 200,
        latencyMs: 1,
        cacheStatus: 'BYPASS',
        bytesOut: 300,
        clientHint: resolveClientHint(),
      });
      return {
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text: `Fetch course content for "${course_query}" via \`get_course_content\` (with course_query="${course_query}") and list files via \`list_course_files\`, read key syllabus/outline files with \`batch_read_files\` / \`read_file\`, and build a week-by-week study plan aligned with upcoming deadlines.`,
            },
          },
        ],
      };
    }
  );

  registerNotebookLmMcpTools(s, { bot, transport, resolveClientHint });

  return s;
}
