# ClassSync NotebookLM Bridge (`teng-lin/notebooklm-py`)

Lightweight async bridge powered by **[`teng-lin/notebooklm-py`](https://github.com/teng-lin/notebooklm-py)**. Works on **Cloudflare Containers** (recommended), **Cloudflare Python Workers** (free tier), any Docker host, or locally via `runner.py`.

## Step 1: One-Time Login (On Your Computer)

Playwright is **only** needed once locally to capture your Google session cookies:

```bash
pip install "notebooklm-py[browser]"
playwright install chromium
notebooklm login
cat ~/.notebooklm/storage_state.json
```

Keep that JSON private—you will upload it as the `NOTEBOOKLM_AUTH_JSON` secret in Cloudflare (never commit it to git).

## Step 2A: Deploy on Cloudflare Containers *(Recommended)*

Requires Workers Paid ($5/mo base, scales to zero after 10 minutes idle). Supports large PDF uploads and `.m4a` Audio Overview streaming cleanly.

```bash
cd mcp-server/notebooklm-bridge
npm init -y && npm install @cloudflare/containers wrangler
npx wrangler deploy -c wrangler.containers.jsonc
npx wrangler secret put NOTEBOOKLM_AUTH_JSON -c wrangler.containers.jsonc
npx wrangler secret put NOTEBOOKLM_BRIDGE_SECRET -c wrangler.containers.jsonc
```

## Step 2B: Deploy on Cloudflare Python Workers *(Free Tier / Lightweight)*

Uses Pyodide/Wasm with pure-Python dependencies. Best for notebook listing, search, grounded Q&A, and URL/text sources (strict **128 MB** memory limit—large PDFs or Audio Overview downloads may fail).

```bash
cd mcp-server/notebooklm-bridge
uv tool install workers-py
pywrangler deploy -c wrangler.worker.jsonc
npx wrangler secret put NOTEBOOKLM_AUTH_JSON -c wrangler.worker.jsonc
npx wrangler secret put NOTEBOOKLM_BRIDGE_SECRET -c wrangler.worker.jsonc
```

## Step 3: Run Locally (Alternative)

```bash
pip install -r requirements.txt
export NOTEBOOKLM_BRIDGE_SECRET="local-dev-secret"
uvicorn app:app --host 127.0.0.1 --port 8080
```
