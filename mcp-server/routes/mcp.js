import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { buildServer } from '../lib/classroom.js';
import { applyCors, authenticateBot, inferOrigin, sendJson } from '../lib/http.js';
import { store } from '../lib/store.js';

export default async function handler(req, res) {
  if (applyCors(req, res)) return;

  const auth = await authenticateBot(req);
  if (!auth.authorized) {
    if (auth.status === 429 && auth.retryAfterSec) {
      res.setHeader('Retry-After', String(auth.retryAfterSec));
    }
    if (!auth.status || auth.status === 401) {
      const origin = inferOrigin(req);
      res.setHeader(
        'WWW-Authenticate',
        `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource"`
      );
    }
    if (auth.bot) {
      void store.recordUsage({
        botId: auth.bot.id,
        botName: auth.bot.name,
        platform: auth.bot.platform,
        transport: 'mcp-http',
        operation: 'auth_check',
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
            : 'Provide a valid bot key or MCP_SECRET via Authorization: Bearer <secret>, X-API-Key, ?key=, or /mcp/<key>.',
    });
  }

  let bodyClientHint = '';
  const clientInfo = req.body?.params?.clientInfo;
  if (clientInfo?.name) {
    bodyClientHint = clientInfo.version ? `${clientInfo.name}/${clientInfo.version}` : clientInfo.name;
  }

  const server = buildServer({
    bot: auth.bot,
    transport: 'mcp-http',
    headers: req.headers,
    clientHint: bodyClientHint || auth.clientHint,
  });
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  res.on('close', () => {
    transport.close();
    server.close();
  });
  await server.connect(transport);
  await transport.handleRequest(req, res, req.body);
}
