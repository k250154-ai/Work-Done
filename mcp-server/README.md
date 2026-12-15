# ClassSync MCP Web Hub & Telemetry Console

Minimal, high-performance web console and universal **MCP + OpenAPI** server for **Google Classroom** and **Google Drive**. Connect multiple chatbots (**Claude**, **ChatGPT**, **Cursor**, **Windsurf**, **Gemini CLI**) with dedicated per-bot keys, usage tracking, and fast in-memory caching.

## Features

- **Minimal Web Console (`/`)**:
  - **Connectors**: Create, pause, rotate, and revoke dedicated API keys per chatbot with one-click setup snippets.
  - **Usage & Cache Analytics**: Track per-bot requests, cache hit rate, Avg/P95 latency, estimated tokens served, and inspect live filterable request logs.
  - **In-Browser Google OAuth**: Connect Google Classroom & Drive directly via `/auth/google` (or use `GOOGLE_REFRESH_TOKEN` env var).
  - **Classroom Snapshot**: Lightweight browser preview for courses, pending/missing deadlines, search, and Drive file text extraction.
- **High-Performance Engine**:
  - Tiered **TTL + Stale-While-Revalidate (SWR)** memory cache (40 MB LRU budget).
  - **Singleflight request coalescing** prevents duplicate upstream Google API calls.
  - **Bounded concurrency pool** (`4x`) for multi-course `todo` and `search` scans.
  - **Gzip compression** and optional **`compact=true`** mode to minimize AI token usage.
- **Three Agent Integration Modes**:
  1. **Remote Streamable HTTP MCP** (`/mcp` or `/mcp/<BOT_OR_MCP_SECRET>`)
  2. **Local `stdio` MCP** (`node stdio.js`)
  3. **OpenAPI 3.1 REST Plugin** (`/openapi.json` & `/.well-known/ai-plugin.json`)

## Quick Start (Local / Node Server)

```bash
cd mcp-server
npm install
cp .env.example .env   # Fill GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, MCP_SECRET / ADMIN_PASSWORD
npm start
```
Open `http://localhost:3000` in your browser to open the ClassSync MCP Console.

## Deploy (Vercel or Node Container)

1. Deploy `mcp-server/` (on Vercel, set **Root Directory = `mcp-server`**).
2. Configure environment variables:
   - `MCP_SECRET` (master fallback secret & default console unlock password)
   - `ADMIN_PASSWORD` (optional separate password for the web console)
   - `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`
   - `GOOGLE_REFRESH_TOKEN` (optional if connecting via `/auth/google` in the browser)
   - `UPSTASH_REDIS_REST_URL` & `UPSTASH_REDIS_REST_TOKEN` (optional for persisting bot keys & logs across serverless cold starts)
3. On your Google Cloud Web OAuth client, add `https://<your-domain>/auth/google/callback` (and `http://localhost:3000/auth/google/callback` for local use) to **Authorized redirect URIs**.

## Local Verification

```bash
cd mcp-server
npm install
npm test
```
`npm test` runs an offline end-to-end test suite against stubbed Google APIs covering the web console, multi-bot auth, rate limiting, caching & request coalescing, telemetry stats, Streamable HTTP MCP, local `stdio`, OpenAPI discovery, and REST endpoints.
