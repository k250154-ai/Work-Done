"""
Cloudflare Python Workers (Pyodide/Wasm) ASGI entrypoint.
Free tier friendly for lightweight notebook listing, search, Q&A, and URL/text sources.
NOTE: Large PDF uploads and multi-MB Audio Overview downloads may hit the 128 MB
isolate memory ceiling—use Cloudflare Containers (Dockerfile + wrangler.containers.jsonc)
for heavy media workloads.
"""
from __future__ import annotations

import os
from workers import asgi
from app import app

os.environ.setdefault("NOTEBOOKLM_PYODIDE", "1")
os.environ.setdefault("BRIDGE_RUNTIME_LABEL", "cloudflare-worker")


async def _fetch(request, env, ctx):
    # Mirror Cloudflare Worker secret bindings into os.environ per request
    for key in ("NOTEBOOKLM_AUTH_JSON", "NOTEBOOKLM_BRIDGE_SECRET", "BRIDGE_RUNTIME_LABEL"):
        val = getattr(env, key, None)
        if val:
            os.environ[key] = str(val)
    return await asgi.fetch(app, request, env)


default = {"fetch": _fetch}
