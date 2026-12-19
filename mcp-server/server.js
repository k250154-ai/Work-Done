import { Readable } from 'node:stream';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import mcpHandler from './routes/mcp.js';
import pluginHandler from './routes/plugin.js';
import adminHandler from './routes/admin.js';
import authHandler from './routes/auth.js';
import oauthHandler from './routes/oauth.js';
import { authenticateBot, hasScope, isAdminAuthorized, sendJson } from './lib/http.js';
import { streamNotebookArtifactResponse } from './lib/notebooklm.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const STATIC_ASSETS = {
  '/': {
    file: path.join(__dirname, 'public', 'index.html'),
    mime: 'text/html; charset=utf-8',
    cache: 'no-cache',
  },
  '/index.html': {
    file: path.join(__dirname, 'public', 'index.html'),
    mime: 'text/html; charset=utf-8',
    cache: 'no-cache',
  },
  '/styles.css': {
    file: path.join(__dirname, 'public', 'styles.css'),
    mime: 'text/css; charset=utf-8',
    cache: 'no-cache',
  },
  '/app.js': {
    file: path.join(__dirname, 'public', 'app.js'),
    mime: 'application/javascript; charset=utf-8',
    cache: 'no-cache',
  },
};

const FAVICON_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="#0B0F0C"/><rect x="7" y="7" width="18" height="18" rx="5" fill="#99D98C"/></svg>';

const staticCache = new Map();

function matchArtifactDownload(pathname) {
  const adminMatch = /^\/api\/admin\/notebooklm\/notebooks\/([^/]+)\/artifacts\/([^/]+)\/download$/.exec(pathname);
  if (adminMatch) {
    return {
      isAdmin: true,
      notebookId: decodeURIComponent(adminMatch[1]),
      artifactId: decodeURIComponent(adminMatch[2]),
    };
  }
  const restMatch = /^\/api\/notebooklm\/notebooks\/([^/]+)\/artifacts\/([^/]+)\/download$/.exec(pathname);
  if (restMatch) {
    return {
      isAdmin: false,
      notebookId: decodeURIComponent(restMatch[1]),
      artifactId: decodeURIComponent(restMatch[2]),
    };
  }
  return null;
}

function serveStatic(req, res, pathname) {
  if (pathname === '/favicon.svg') {
    res.statusCode = 200;
    res.setHeader('content-type', 'image/svg+xml');
    res.setHeader('cache-control', 'public, max-age=86400');
    res.end(FAVICON_SVG);
    return true;
  }
  if (pathname === '/favicon.ico' || pathname === '/favicon.png') {
    res.statusCode = 204;
    res.setHeader('cache-control', 'public, max-age=86400');
    res.end();
    return true;
  }

  const asset = STATIC_ASSETS[pathname];
  if (!asset || !fs.existsSync(asset.file)) return false;

  const stat = fs.statSync(asset.file);
  if (!stat.isFile()) return false;

  let entry = staticCache.get(asset.file);
  if (!entry || entry.mtimeMs !== stat.mtimeMs) {
    const raw = fs.readFileSync(asset.file);
    entry = {
      mtimeMs: stat.mtimeMs,
      raw,
      gz: gzipSync(raw),
    };
    staticCache.set(asset.file, entry);
  }

  const accept = String(req.headers['accept-encoding'] || '');
  res.statusCode = 200;
  res.setHeader('content-type', asset.mime);
  res.setHeader('vary', 'Accept-Encoding');
  res.setHeader('cache-control', asset.cache);
  res.setHeader('x-content-type-options', 'nosniff');
  if (accept.includes('gzip')) {
    res.setHeader('content-encoding', 'gzip');
    res.end(entry.gz);
  } else {
    res.end(entry.raw);
  }
  return true;
}

async function parseJsonIfPresent(req) {
  if (req.body !== undefined) return;
  const method = (req.method || 'GET').toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return;
  const ct = String(req.headers['content-type'] || '');
  if (!ct.includes('application/json')) return;

  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return;
  try {
    req.body = JSON.parse(raw);
  } catch {
    req.body = undefined;
  }
}

function normalizeIncomingUrl(req) {
  const rawUrl = req.url || '/';
  const parsed = new URL(rawUrl, 'http://localhost');
  const rewrittenPath = parsed.searchParams.get('__path');
  const headerPath =
    req.headers?.['x-vercel-original-path'] ||
    req.headers?.['x-invoke-path'] ||
    '';

  let pathname = parsed.pathname;
  if (typeof rewrittenPath === 'string' && rewrittenPath.startsWith('/')) {
    pathname = rewrittenPath.replace(/\/{2,}/g, '/') || '/';
    parsed.searchParams.delete('__path');
  } else if (
    (pathname === '/api/index' || pathname === '/api/index.js') &&
    typeof headerPath === 'string' &&
    headerPath.startsWith('/')
  ) {
    pathname = headerPath.split('?')[0] || '/';
  }

  // Strip Vercel's internal rewrite marker from downstream handlers and req.query
  const cleanSearch = parsed.searchParams.toString();
  const normalizedUrl = `${pathname}${cleanSearch ? `?${cleanSearch}` : ''}`;
  req.url = normalizedUrl;
  req.query = Object.fromEntries(parsed.searchParams);
  return { pathname, searchParams: parsed.searchParams };
}

export default async function handler(req, res) {
  try {
    const { pathname } = normalizeIncomingUrl(req);

    const dl = matchArtifactDownload(pathname);
    if (dl && (req.method || 'GET').toUpperCase() === 'GET') {
      if (dl.isAdmin) {
        if (!isAdminAuthorized(req)) {
          return sendJson(res, 401, { error: 'admin_unauthorized' });
        }
      } else {
        const auth = await authenticateBot(req);
        if (!auth.authorized) {
          return sendJson(res, auth.status || 401, { error: auth.error || 'unauthorized' });
        }
        if (!hasScope(auth.bot, 'read_notebooklm')) {
          return sendJson(res, 403, { error: 'forbidden', message: 'Bot key lacks read_notebooklm scope.' });
        }
      }
      try {
        const upstream = await streamNotebookArtifactResponse(dl.notebookId, dl.artifactId);
        res.statusCode = upstream.status || 200;
        upstream.headers.forEach((v, k) => res.setHeader(k, v));
        if (upstream.body) {
          Readable.fromWeb(upstream.body).pipe(res);
        } else {
          res.end();
        }
      } catch (e) {
        if (!res.headersSent) {
          return sendJson(res, 502, { error: String(e?.message || e) });
        }
        res.end();
      }
      return;
    }

    if (serveStatic(req, res, pathname)) return;

    if (
      pathname.startsWith('/.well-known/oauth-') ||
      pathname.startsWith('/.well-known/openid-configuration') ||
      pathname.startsWith('/oauth/')
    ) {
      await oauthHandler(req, res);
      return;
    }

    if (pathname.startsWith('/auth/')) {
      await authHandler(req, res);
      return;
    }

    if (pathname === '/api/admin' || pathname.startsWith('/api/admin/')) {
      await parseJsonIfPresent(req);
      await adminHandler(req, res);
      return;
    }

    if (pathname === '/mcp' || pathname.startsWith('/mcp/')) {
      if (pathname.startsWith('/mcp/')) {
        const pathKey = decodeURIComponent(pathname.slice('/mcp/'.length)).split('/')[0];
        if (pathKey && !req.query.key) req.query.key = pathKey;
      }
      await parseJsonIfPresent(req);
      await mcpHandler(req, res);
      return;
    }

    await pluginHandler(req, res);
  } catch (e) {
    if (!res.headersSent) {
      res.statusCode = 500;
      res.setHeader('content-type', 'application/json; charset=utf-8');
    }
    res.end(JSON.stringify({ error: String(e?.message || e) }));
  }
}

export function createAppServer() {
  return http.createServer(handler);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const port = Number.parseInt(process.env.PORT || '3000', 10) || 3000;
  const srv = createAppServer();
  srv.listen(port, () => {
    console.log(`ClassSync Hub (Classroom + NotebookLM) listening on http://localhost:${port}`);
  });
}
