"""
Shared async NotebookLM bridge core powered by teng-lin/notebooklm-py.
Works inside:
  - FastAPI on Cloudflare Containers / Docker / Render / Fly / Railway
  - Cloudflare Python Workers (Pyodide/Wasm via worker_entry.py)
  - Local stdin/stdout subprocess runner (runner.py)
"""
from __future__ import annotations

import base64
import inspect
import json
import os
import tempfile
from pathlib import Path
from typing import Any, Optional

from notebooklm import NotebookLMClient


def _is_pyodide() -> bool:
    import sys
    return "pyodide" in sys.modules or os.environ.get("NOTEBOOKLM_PYODIDE") == "1"


def _auth_storage_path() -> Optional[Path]:
    home = os.environ.get("NOTEBOOKLM_HOME", "").strip()
    if home:
        return Path(home) / "storage_state.json"
    return None


async def open_client() -> NotebookLMClient:
    """
    Initialize NotebookLMClient using NOTEBOOKLM_AUTH_JSON (preferred for
    Cloudflare/stateless deploys) or local storage_state.json.
    """
    auth_json = os.environ.get("NOTEBOOKLM_AUTH_JSON", "").strip()
    if auth_json:
        # Validate JSON early for clear error messages
        json.loads(auth_json)
        if _is_pyodide():
            # Avoid disk file locks on Wasm isolates if supported by version
            sig = inspect.signature(NotebookLMClient.from_storage)
            if "storage_state" in sig.parameters:
                return await NotebookLMClient.from_storage(storage_state=json.loads(auth_json))
        # Write ephemeral storage_state file inside private temp directory
        tmp_dir = Path(tempfile.gettempdir()) / "classsync_nlm"
        tmp_dir.mkdir(parents=True, exist_ok=True)
        os.chmod(tmp_dir, 0o700)
        state_file = tmp_dir / "storage_state.json"
        state_file.write_text(auth_json, encoding="utf-8")
        try:
            os.chmod(state_file, 0o600)
        except OSError:
            pass
        return await NotebookLMClient.from_storage(str(state_file))

    explicit = _auth_storage_path()
    if explicit and explicit.exists():
        return await NotebookLMClient.from_storage(str(explicit))
    return await NotebookLMClient.from_storage()


def _serialize_notebook(nb: Any) -> dict[str, Any]:
    return {
        "id": getattr(nb, "id", None) or (nb.get("id") if isinstance(nb, dict) else str(nb)),
        "title": getattr(nb, "title", None) or (nb.get("title") if isinstance(nb, dict) else "Untitled"),
        "sourceCount": (
            getattr(nb, "sources_count", None)
            or getattr(nb, "source_count", None)
            or (nb.get("sources_count") if isinstance(nb, dict) else None)
            or (nb.get("source_count") if isinstance(nb, dict) else None)
        ),
        "createdAt": str(getattr(nb, "created_at", "") or ""),
        "updatedAt": str(getattr(nb, "updated_at", "") or ""),
    }


def _serialize_source(src: Any) -> dict[str, Any]:
    return {
        "id": getattr(src, "id", None) or (src.get("id") if isinstance(src, dict) else ""),
        "title": getattr(src, "title", None) or (src.get("title") if isinstance(src, dict) else "Source"),
        "type": str(getattr(src, "source_type", None) or getattr(src, "type", "") or ""),
        "url": getattr(src, "url", None) or (src.get("url") if isinstance(src, dict) else None),
        "status": str(getattr(src, "status", "") or "ready"),
    }


def _serialize_artifact(art: Any) -> dict[str, Any]:
    raw_status = str(getattr(art, "status", "") or "").lower()
    if "complete" in raw_status or "ready" in raw_status:
        status = "completed"
    elif "fail" in raw_status or "error" in raw_status:
        status = "failed"
    elif "progress" in raw_status or "pending" in raw_status or "queue" in raw_status:
        status = "in_progress"
    else:
        status = raw_status or "unknown"
    return {
        "id": getattr(art, "id", None) or getattr(art, "task_id", "") or "",
        "title": getattr(art, "title", None) or "Audio Overview",
        "kind": str(getattr(art, "kind", None) or getattr(art, "artifact_type", "audio") or "audio"),
        "status": status,
        "createdAt": str(getattr(art, "created_at", "") or ""),
    }


async def health_check() -> dict[str, Any]:
    has_auth = bool(os.environ.get("NOTEBOOKLM_AUTH_JSON", "").strip()) or Path(
        os.environ.get("NOTEBOOKLM_HOME", str(Path.home() / ".notebooklm"))
    ).joinpath("storage_state.json").exists()
    runtime = "cloudflare-worker" if _is_pyodide() else os.environ.get("BRIDGE_RUNTIME_LABEL", "cloudflare-container")
    return {
        "ok": True,
        "engine": "teng-lin/notebooklm-py",
        "runtime": runtime,
        "authOk": has_auth,
    }


async def list_notebooks() -> dict[str, Any]:
    async with await open_client() as client:
        items = await client.notebooks.list()
        return {"notebooks": [_serialize_notebook(nb) for nb in (items or [])]}


async def get_notebook(notebook_id: str) -> dict[str, Any]:
    async with await open_client() as client:
        nb = await client.notebooks.get(notebook_id)
        sources = await client.sources.list(notebook_id)
        artifacts = []
        if hasattr(client, "artifacts") and hasattr(client.artifacts, "list"):
            artifacts = await client.artifacts.list(notebook_id)
        out = _serialize_notebook(nb)
        out["sources"] = [_serialize_source(s) for s in (sources or [])]
        out["sourceCount"] = len(out["sources"])
        out["artifacts"] = [_serialize_artifact(a) for a in (artifacts or [])]
        return out


async def get_source_fulltext(notebook_id: str, source_id: str) -> dict[str, Any]:
    async with await open_client() as client:
        ft = await client.sources.get_fulltext(notebook_id, source_id)
        text = (
            getattr(ft, "content", None)
            or getattr(ft, "text", None)
            or (ft if isinstance(ft, str) else "")
        )
        return {
            "notebookId": notebook_id,
            "sourceId": source_id,
            "title": getattr(ft, "title", None) or source_id,
            "mimeType": str(getattr(ft, "mime_type", None) or "text/plain"),
            "text": text,
        }


async def ask_notebook(notebook_id: str, question: str, conversation_id: Optional[str] = None) -> dict[str, Any]:
    async with await open_client() as client:
        kwargs: dict[str, Any] = {}
        if conversation_id:
            sig = inspect.signature(client.chat.ask)
            if "conversation_id" in sig.parameters:
                kwargs["conversation_id"] = conversation_id
        result = await client.chat.ask(notebook_id, question, **kwargs)
        answer = getattr(result, "answer", None) or (result if isinstance(result, str) else str(result))
        refs = getattr(result, "references", None) or getattr(result, "citations", None) or []
        citations = []
        for r in refs:
            citations.append({
                "sourceId": getattr(r, "source_id", "") or "",
                "title": getattr(r, "title", "") or getattr(r, "source_title", "") or "",
                "quote": getattr(r, "cited_text", "") or getattr(r, "snippet", "") or "",
            })
        return {
            "notebookId": notebook_id,
            "question": question,
            "answer": answer,
            "conversationId": getattr(result, "conversation_id", conversation_id) or conversation_id,
            "citations": citations,
        }


async def list_artifacts(notebook_id: str) -> dict[str, Any]:
    async with await open_client() as client:
        items = await client.artifacts.list(notebook_id)
        return {"artifacts": [_serialize_artifact(a) for a in (items or [])]}


async def create_notebook(title: str) -> dict[str, Any]:
    async with await open_client() as client:
        nb = await client.notebooks.create(title)
        return _serialize_notebook(nb)


async def add_source(notebook_id: str, kind: str, url: Optional[str] = None, title: Optional[str] = None, text: Optional[str] = None) -> dict[str, Any]:
    async with await open_client() as client:
        if kind == "text":
            src = await client.sources.add_text(notebook_id, title or "Note", text or "")
        else:
            src = await client.sources.add_url(notebook_id, url or "")
        return _serialize_source(src)


async def add_drive_source(notebook_id: str, file_id: str, title: str, mime_type: str) -> dict[str, Any]:
    async with await open_client() as client:
        src = await client.sources.add_drive(notebook_id, file_id, title, mime_type)
        return _serialize_source(src)


async def add_uploaded_file(notebook_id: str, filename: str, title: str, content_base64: str) -> dict[str, Any]:
    safe_name = Path(filename or "upload.pdf").name
    raw = base64.b64decode(content_base64)
    tmp_dir = Path(tempfile.mkdtemp(prefix="classsync_upload_"))
    tmp_path = tmp_dir / safe_name
    try:
        tmp_path.write_bytes(raw)
        async with await open_client() as client:
            sig = inspect.signature(client.sources.add_file)
            kwargs: dict[str, Any] = {}
            if "wait" in sig.parameters:
                kwargs["wait"] = False
            if "title" in sig.parameters and title:
                kwargs["title"] = title
            src = await client.sources.add_file(notebook_id, str(tmp_path), **kwargs)
            return _serialize_source(src)
    finally:
        try:
            if tmp_path.exists():
                tmp_path.unlink()
            tmp_dir.rmdir()
        except OSError:
            pass


async def generate_audio(
    notebook_id: str,
    fmt: str = "deep_dive",
    length: str = "default",
    instructions: str = "",
    language: str = "en",
) -> dict[str, Any]:
    async with await open_client() as client:
        sig = inspect.signature(client.artifacts.generate_audio)
        kwargs: dict[str, Any] = {}
        if "instructions" in sig.parameters and instructions:
            kwargs["instructions"] = instructions
        if "language" in sig.parameters and language:
            kwargs["language"] = language
        if "audio_format" in sig.parameters:
            kwargs["audio_format"] = fmt
        if "audio_length" in sig.parameters:
            kwargs["audio_length"] = length
        status = await client.artifacts.generate_audio(notebook_id, **kwargs)
        return {
            "taskId": getattr(status, "task_id", None) or getattr(status, "id", "") or "",
            "status": str(getattr(status, "status", "in_progress") or "in_progress"),
            "format": fmt,
            "length": length,
        }


async def download_audio_bytes(notebook_id: str, artifact_id: str) -> bytes:
    tmp_dir = Path(tempfile.mkdtemp(prefix="classsync_audio_"))
    out_path = tmp_dir / f"{Path(artifact_id).name}.m4a"
    try:
        async with await open_client() as client:
            sig = inspect.signature(client.artifacts.download_audio)
            if "artifact_id" in sig.parameters:
                saved = await client.artifacts.download_audio(notebook_id, str(out_path), artifact_id=artifact_id)
            else:
                saved = await client.artifacts.download_audio(notebook_id, str(out_path))
            target = Path(saved) if saved else out_path
            return target.read_bytes()
    finally:
        try:
            if out_path.exists():
                out_path.unlink()
            tmp_dir.rmdir()
        except OSError:
            pass
