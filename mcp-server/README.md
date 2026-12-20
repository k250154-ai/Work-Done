# ClassSync Hub — Google Classroom & NotebookLM (Vercel & Cloudflare Ready)

Single-deployment web console and universal **MCP + OpenAPI 3.1** hub connecting **ChatGPT**, **Claude**, **Cursor**, **Windsurf**, and **Gemini CLI** to both **Google Classroom / Drive** and **Google NotebookLM**.

Runs **100% in pure JavaScript** (`lib/notebooklm-js.js`) with **no Python runtime, no Docker container, and no separate bridge server** — deploy once on **Vercel**, **Cloudflare Workers**, or **Node.js**.

## Architecture

```text
ChatGPT / Claude / Cursor / Browser
            │
            ▼
  Single JS Hub (`vercel.json` -> `api/index.js`, `worker.js`, or `server.js`)
  ├── Built-in Pure JS NotebookLM Client (`lib/notebooklm-js.js`)
  │   ├── HTML token scraper (`SNlM0e` CSRF, `FdrFJe` sid, `cfb2h` bl)
  │   ├── BatchExecute RPCs + Streamed Chat (`GenerateFreeFormStreamed`)
  │   ├── Scotty Resumable File Uploads (`/upload/_/`)
  │   └── Zero-Copy Streaming Audio Downloads (`.m4a`)
  ├── Google Classroom & Drive API (lazy PDF/DOCX/PPTX/XLSX parsers)
  ├── L1 LRU SWR Cache (24 MB) + persistent state (Cloudflare KV or Upstash Redis)
  └── OAuth 2.1 Server (PKCE + per-scope consent checkboxes)
```

*(Optional: `notebooklm-bridge/` is still included if you prefer pointing `NOTEBOOKLM_BRIDGE_URL` or `NOTEBOOKLM_BRIDGE` to an external Python `teng-lin/notebooklm-py` deployment.)*

## Features

- **19 MCP Tools** (9 Classroom/Drive read tools + 10 NotebookLM read/write tools)
- **4 Toggleable Per-Bot Scopes**:
  - `read_classroom` — Courses, assignments, deadlines, announcements, and grades
  - `read_files` — Drive attachment extraction (Docs, Sheets, Slides, Drawings, shortcuts, PDF, DOCX, PPTX, XLSX, code, images)
  - `read_notebooklm` — List/inspect notebooks, search & read source fulltext, ask grounded Q&A, check Audio Overview status & download `.m4a`
  - `write_notebooklm` — Create notebooks, add URL/text sources, import Classroom files into notebooks (requires `read_files` too), and start async Audio Overviews
- **Smart Classroom → NotebookLM Transfer**: Tries direct Drive import first; automatically streams bytes over Classroom OAuth if your Classroom account (e.g., university) differs from your NotebookLM account (personal Gmail).
- **Zero-Copy Audio Streaming**: Both `server.js` (Vercel/Node) and `worker.js` (Cloudflare) stream Audio Overview `.m4a` files directly without buffering.
- **Minimal Web Console (`/`)**: Tabs for **Connectors**, **Usage & Cache**, **Classroom** (with one-click `→ Notebook` import), and **Notebooks** (sources, Q&A with citations, and Audio Overview player).

## Get Your NotebookLM Session JSON (Once)

Either export Playwright `storage_state.json` using `notebooklm login`:
```bash
pip install "notebooklm-py[browser]"
playwright install chromium
notebooklm login
cat ~/.notebooklm/storage_state.json
```
Or paste a `Cookie:` header string containing `SID` / `__Secure-1PSID` from `notebooklm.google.com`.

## Deploy to Vercel (Zero Python)

1. Import this repo on Vercel with **Root Directory** set to `mcp-server`.
2. Add Environment Variables:
   - `MCP_SECRET` — strong random secret for admin/master access
   - `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REFRESH_TOKEN` (or connect via `/auth/google` in the UI)
   - `NOTEBOOKLM_AUTH_JSON` — contents of `storage_state.json`
   - Connect an Upstash Redis database from the Vercel project’s **Storage** page. Vercel adds `KV_REST_API_URL` and `KV_REST_API_TOKEN`; the server uses them to persist synced NotebookLM sessions across serverless instances.
3. Deploy — `vercel.json` routes every path (`/`, `/mcp`, `/openapi.json`, `/oauth/*`, `/auth/*`, `/api/*`, streaming audio) through `api/index.js`.
4. Add `https://<your-app>.vercel.app/auth/google/callback` to your Google Cloud Web OAuth client's **Authorized redirect URIs**.

## Deploy to Cloudflare Workers (Zero Python)

```bash
cd mcp-server
npm install

# Optional KV namespace for cross-isolate L2 cache + bot/config state
npx wrangler kv namespace create CLASSSYNC_KV
# Paste the returned id into wrangler.jsonc -> kv_namespaces[0].id

# Set secrets
npx wrangler secret put MCP_SECRET
npx wrangler secret put GOOGLE_CLIENT_ID
npx wrangler secret put GOOGLE_CLIENT_SECRET
npx wrangler secret put GOOGLE_REFRESH_TOKEN
npx wrangler secret put NOTEBOOKLM_AUTH_JSON

# Deploy Worker + Static Web Console to Cloudflare Edge
npm run cf:deploy
```

## Caveat on Undocumented RPCs

Google NotebookLM has no public REST API yet — `lib/notebooklm-js.js` speaks the same internal `batchexecute` RPC IDs as `teng-lin/notebooklm-py`. If Google rotates cookies or RPC IDs, refresh `NOTEBOOKLM_AUTH_JSON` (or update the `RPC_IDS` table at the top of `lib/notebooklm-js.js`).

## Local Development & Verification

```bash
cd mcp-server
npm install
npm test          # Offline suite (Classroom, NotebookLM JS engine, Bridge, Scopes, KV, Worker, OAuth, stdio)
npm start         # Local Node.js server at http://localhost:3000
npm run cf:dev    # Local Cloudflare Workers runtime via Wrangler
```

## Supported MCP Tools (19)

### Classroom & Drive (9)
- `list_courses`, `get_course_content`, `get_todo_and_deadlines`, `search_classroom`, `list_course_files`, `read_file`, `batch_read_files`, `get_recent_announcements`, `get_grades_summary`

### NotebookLM (10)
- Read (`read_notebooklm`): `list_notebooks`, `get_notebook`, `search_notebook_sources`, `read_notebook_source`, `ask_notebook`, `get_notebook_artifacts`
- Write (`write_notebooklm`): `create_notebook`, `add_notebook_source`, `add_classroom_file_to_notebook` (also requires `read_files`), `generate_audio_overview`
