import { Readable } from 'node:stream';
import { EventEmitter } from 'node:events';
import mcpHandler from './routes/mcp.js';
import pluginHandler from './routes/plugin.js';
import adminHandler from './routes/admin.js';
import authHandler from './routes/auth.js';
import oauthHandler from './routes/oauth.js';
import { runWithRuntime } from './lib/runtime.js';
import { authenticateBot, isAdminAuthorized, hasScope } from './lib/http.js';
import { streamNotebookArtifactResponse } from './lib/notebooklm.js';

/**
 * Lightweight Web Request -> Node-style (req, res) adapter so all existing
 * MCP Streamable HTTP, REST, OAuth, and Admin handlers run natively inside
 * Cloudflare Workers with zero Node HTTP server overhead.
 */
function toNodeReq(request, bodyBytes) {
  const headers = {};
  request.headers.forEach((v, k) => {
    headers[k.toLowerCase()] = v;
  });
  const url = new URL(request.url);
  const req = bodyBytes && bodyBytes.byteLength > 0
    ? Readable.from([Buffer.from(bodyBytes)])
    : Readable.from([]);
  req.method = request.method;
  req.url = `${url.pathname}${url.search}`;
  req.headers = headers;
  req.query = Object.fromEntries(url.searchParams.entries());
  req.body = undefined;
  return req;
}

function createNodeRes() {
  const emitter = new EventEmitter();
  const headers = new Headers();
  const chunks = [];
  let statusCode = 200;
  let finished = false;
  let resolveDone;
  const done = new Promise((resolve) => {
    resolveDone = resolve;
  });

  const res = Object.assign(emitter, {
    get statusCode() {
      return statusCode;
    },
    set statusCode(val) {
      statusCode = Number(val) || 200;
    },
    headersSent: false,
    writableEnded: false,
    setHeader(name, value) {
      if (Array.isArray(value)) {
        headers.delete(name);
        for (const v of value) headers.append(name, String(v));
      } else {
        headers.set(name, String(value));
      }
    },
    getHeader(name) {
      return headers.get(name);
    },
    removeHeader(name) {
      headers.delete(name);
    },
    writeHead(code, extraHeaders) {
      statusCode = Number(code) || statusCode;
      res.headersSent = true;
      if (extraHeaders && typeof extraHeaders === 'object') {
        for (const [k, v] of Object.entries(extraHeaders)) {
          if (v !== undefined) res.setHeader(k, v);
        }
      }
      return res;
    },
    flushHeaders() {
      res.headersSent = true;
    },
    write(chunk) {
      if (chunk !== undefined && chunk !== null) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      res.headersSent = true;
      return true;
    },
    end(chunk) {
      if (finished) return res;
      if (chunk !== undefined && chunk !== null) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      finished = true;
      res.writableEnded = true;
      res.headersSent = true;
      const body = statusCode === 204 || statusCode === 304 ? null : Buffer.concat(chunks);
      resolveDone(new Response(body, { status: statusCode, headers }));
      emitter.emit('finish');
      emitter.emit('close');
      return res;
    },
  });

  return { res, done };
}

async function parseJsonBodyIfPresent(req, rawBytes) {
  const method = (req.method || 'GET').toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return;
  const ct = String(req.headers['content-type'] || '').toLowerCase();
  if (!ct.includes('application/json') || !rawBytes || rawBytes.byteLength === 0) return;
  try {
    req.body = JSON.parse(new TextDecoder().decode(rawBytes));
  } catch {
    req.body = undefined;
  }
}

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

export default {
  async fetch(request, env, ctx) {
    return runWithRuntime({ env, ctx, isCloudflare: true }, async () => {
      const url = new URL(request.url);
      const pathname = url.pathname;

      // 1. Zero-copy streaming pass-through for Audio Overview (.m4a) downloads
      const dl = matchArtifactDownload(pathname);
      if (dl && request.method === 'GET') {
        const fakeReq = toNodeReq(request, null);
        if (dl.isAdmin) {
          if (!isAdminAuthorized(fakeReq)) {
            return Response.json({ error: 'admin_unauthorized' }, { status: 401 });
          }
        } else {
          const auth = await authenticateBot(fakeReq);
          if (!auth.authorized) {
            return Response.json({ error: auth.error || 'unauthorized' }, { status: auth.status || 401 });
          }
          if (!hasScope(auth.bot, 'read_notebooklm')) {
            return Response.json(
              { error: 'forbidden', message: 'Bot key lacks read_notebooklm scope.' },
              { status: 403 }
            );
          }
        }
        try {
          return await streamNotebookArtifactResponse(dl.notebookId, dl.artifactId);
        } catch (e) {
          return Response.json({ error: String(e?.message || e) }, { status: 502 });
        }
      }

      // 2. Serve static web console assets directly from Cloudflare Edge CDN
      const isApiRoute =
        pathname.startsWith('/api/') ||
        pathname.startsWith('/mcp') ||
        pathname.startsWith('/auth/') ||
        pathname.startsWith('/oauth/') ||
        pathname.startsWith('/.well-known/') ||
        pathname === '/openapi.json';

      if (!isApiRoute && env?.ASSETS && typeof env.ASSETS.fetch === 'function') {
        if (pathname === '/favicon.svg') {
          return new Response(
            '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="#0B0F0C"/><rect x="7" y="7" width="18" height="18" rx="5" fill="#99D98C"/></svg>',
            { headers: { 'content-type': 'image/svg+xml', 'cache-control': 'public, max-age=86400' } }
          );
        }
        if (pathname === '/favicon.ico' || pathname === '/favicon.png') {
          return new Response(null, { status: 204, headers: { 'cache-control': 'public, max-age=86400' } });
        }
        const assetRes = await env.ASSETS.fetch(request);
        if (assetRes.status !== 404) return assetRes;
      }

      // 3. Dispatch API / MCP / OAuth / Admin routes
      const hasBody = !['GET', 'HEAD', 'OPTIONS'].includes(request.method.toUpperCase());
      const rawBytes = hasBody ? await request.arrayBuffer() : null;
      const req = toNodeReq(request, rawBytes);
      const { res, done } = createNodeRes();

      try {
        if (
          pathname.startsWith('/.well-known/oauth-') ||
          pathname.startsWith('/.well-known/openid-configuration') ||
          pathname.startsWith('/oauth/')
        ) {
          await oauthHandler(req, res);
          return await done;
        }
        if (pathname.startsWith('/auth/')) {
          await authHandler(req, res);
          return await done;
        }
        if (pathname === '/api/admin' || pathname.startsWith('/api/admin/')) {
          await parseJsonBodyIfPresent(req, rawBytes);
          await adminHandler(req, res);
          return await done;
        }
        if (pathname === '/mcp' || pathname.startsWith('/mcp/')) {
          if (pathname.startsWith('/mcp/')) {
            const pathKey = decodeURIComponent(pathname.slice('/mcp/'.length)).split('/')[0];
            if (pathKey && !req.query.key) req.query.key = pathKey;
          }
          await parseJsonBodyIfPresent(req, rawBytes);
          await mcpHandler(req, res);
          return await done;
        }
        await pluginHandler(req, res);
        return await done;
      } catch (e) {
        return Response.json({ error: String(e?.message || e) }, { status: 500 });
      }
    });
  },
};
