"""
Local JSON stdin/stdout runner for teng-lin/notebooklm-py (zero extra HTTP server needed).
Invoked strictly via execFile with no shell interpolation.
"""
from __future__ import annotations

import asyncio
import json
import re
import sys

import core


async def dispatch(action: str, payload: dict):
    if action == "GET /health":
        return await core.health_check()
    if action == "GET /notebooks":
        return await core.list_notebooks()
    if action == "POST /notebooks":
        return await core.create_notebook(payload.get("title", ""))

    m = re.fullmatch(r"GET /notebooks/([^/]+)", action)
    if m:
        return await core.get_notebook(m.group(1))

    m = re.fullmatch(r"GET /notebooks/([^/]+)/sources/([^/]+)/fulltext", action)
    if m:
        return await core.get_source_fulltext(m.group(1), m.group(2))

    m = re.fullmatch(r"POST /notebooks/([^/]+)/sources", action)
    if m:
        return await core.add_source(
            m.group(1),
            payload.get("kind", "url"),
            url=payload.get("url"),
            title=payload.get("title"),
            text=payload.get("text"),
        )

    m = re.fullmatch(r"POST /notebooks/([^/]+)/sources/drive", action)
    if m:
        return await core.add_drive_source(
            m.group(1),
            payload.get("fileId", ""),
            payload.get("title", ""),
            payload.get("mimeType", ""),
        )

    m = re.fullmatch(r"POST /notebooks/([^/]+)/sources/upload", action)
    if m:
        return await core.add_uploaded_file(
            m.group(1),
            payload.get("filename", "upload.pdf"),
            payload.get("title", ""),
            payload.get("contentBase64", ""),
        )

    m = re.fullmatch(r"POST /notebooks/([^/]+)/ask", action)
    if m:
        return await core.ask_notebook(
            m.group(1),
            payload.get("question", ""),
            conversation_id=payload.get("conversationId"),
        )

    m = re.fullmatch(r"GET /notebooks/([^/]+)/artifacts", action)
    if m:
        return await core.list_artifacts(m.group(1))

    m = re.fullmatch(r"POST /notebooks/([^/]+)/audio", action)
    if m:
        return await core.generate_audio(
            m.group(1),
            fmt=payload.get("format", "deep_dive"),
            length=payload.get("length", "default"),
            instructions=payload.get("instructions", ""),
            language=payload.get("language", "en"),
        )

    raise ValueError(f"Unsupported local runner action: {action}")


async def main() -> None:
    raw = sys.stdin.read()
    req = json.loads(raw or "{}")
    try:
        data = await dispatch(req.get("action", ""), req.get("payload") or {})
        sys.stdout.write(json.dumps({"data": data}))
    except Exception as exc:  # noqa: BLE001
        sys.stdout.write(json.dumps({"error": str(exc)}))


if __name__ == "__main__":
    asyncio.run(main())
