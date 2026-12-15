import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import mcpHandler from './api/mcp.js';
import pluginHandler from './api/plugin.js';
import adminHandler from './api/admin.js';
import authHandler from './api/auth.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
};

const staticCache = new Map();

function serveStatic(req, res, pathname) {
  const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  if (rel.includes('..')) return false;
  const fullPath = path.join(PUBLIC_DIR, rel);
  if (!fullPath.startsWith(PUBLIC_DIR) || !fs.existsSync(fullPath)) return false;

  const stat = fs.statSync(fullPath);
  if (!stat.isFile()) return false;

  let entry = staticCache.get(fullPath);
  if (!entry || entry.mtimeMs !== stat.mtimeMs) {
    const raw = fs.readFileSync(fullPath);
    entry = {
      mtimeMs: stat.mtimeMs,
      raw,
      gz: gzipSync(raw),
      ext: path.extname(fullPath),
    };
    staticCache.set(fullPath, entry);
  }

  const accept = String(req.headers['accept-encoding'] || '');
  res.statusCode = 200;
  res.setHeader('content-type', MIME[entry.ext] || 'application/octet-stream');
  res.setHeader('vary', 'Accept-Encoding');
  res.setHeader('cache-control', entry.ext === '.html' ? 'no-cache' : 'public, max-age=300');
  if (accept.includes('gzip')) {
    res.setHeader('content-encoding', 'gzip');
    res.end(entry.gz);
  } else {
    res.end(entry.raw);
  }
  return true;
}

async function parseJsonIfPresent(req) {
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

export function createAppServer() {
  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', 'http://localhost');
      const pathname = url.pathname;
      req.query = Object.fromEntries(url.searchParams);

      if (pathname === '/' || pathname === '/index.html' || pathname === '/styles.css' || pathname === '/app.js') {
        if (serveStatic(req, res, pathname)) return;
      }

      if (pathname.startsWith('/auth/')) {
        await authHandler(req, res);
        return;
      }

      if (pathname.startsWith('/api/admin/')) {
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
      res.statusCode = 500;
      res.setHeader('content-type', 'application/json; charset=utf-8');
      res.end(JSON.stringify({ error: String(e?.message || e) }));
    }
  });
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const port = Number.parseInt(process.env.PORT || '3000', 10) || 3000;
  const srv = createAppServer();
  srv.listen(port, () => {
    console.log(`ClassSync MCP Web Hub listening on http://localhost:${port}`);
  });
}
