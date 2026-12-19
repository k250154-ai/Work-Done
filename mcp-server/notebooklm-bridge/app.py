"""
FastAPI HTTP Bridge for teng-lin/notebooklm-py.
Deploys on Cloudflare Containers (Docker), Render, Fly.io, Railway, HF Spaces, or local uvicorn.
"""
from __future__ import annotations

import hmac
import os
from typing import Optional

from fastapi import Depends, FastAPI, Header, HTTPException
from fastapi.responses import Response
from pydantic import BaseModel

import core

app = FastAPI(title="ClassSync NotebookLM Bridge", version="1.0.0")


def verify_bridge_auth(authorization: Optional[str] = Header(default=None)) -> None:
    expected = os.environ.get("NOTEBOOKLM_BRIDGE_SECRET", "").strip()
    if not expected:
        # When running behind a private Cloudflare Service Binding without a secret, allow internal calls
        return
    if not authorization or not authorization.lower().startswith("bearer "):
        raise HTTPException(status_code=401, detail="Missing Bearer token")
    provided = authorization[7:].strip()
    if not hmac.compare_digest(provided.encode("utf-8"), expected.encode("utf-8")):
        raise HTTPException(status_code=403, detail="Invalid bridge token")


class CreateNotebookReq(BaseModel):
    title: str


class AddSourceReq(BaseModel):
    kind: str = "url"
    url: Optional[str] = None
    title: Optional[str] = None
    text: Optional[str] = None


class AddDriveSourceReq(BaseModel):
    fileId: str
    title: str
    mimeType: str


class UploadSourceReq(BaseModel):
    filename: str
    title: str
    mimeType: Optional[str] = None
    contentBase64: str


class AskReq(BaseModel):
    question: str
    conversationId: Optional[str] = None


class GenerateAudioReq(BaseModel):
    format: str = "deep_dive"
    length: str = "default"
    instructions: str = ""
    language: str = "en"


@app.get("/health", dependencies=[Depends(verify_bridge_auth)])
async def health():
    return await core.health_check()


@app.get("/notebooks", dependencies=[Depends(verify_bridge_auth)])
async def list_notebooks():
    return await core.list_notebooks()


@app.post("/notebooks", dependencies=[Depends(verify_bridge_auth)])
async def create_notebook(body: CreateNotebookReq):
    return await core.create_notebook(body.title)


@app.get("/notebooks/{notebook_id}", dependencies=[Depends(verify_bridge_auth)])
async def get_notebook(notebook_id: str):
    return await core.get_notebook(notebook_id)


@app.get("/notebooks/{notebook_id}/sources/{source_id}/fulltext", dependencies=[Depends(verify_bridge_auth)])
async def get_source_fulltext(notebook_id: str, source_id: str):
    return await core.get_source_fulltext(notebook_id, source_id)


@app.post("/notebooks/{notebook_id}/sources", dependencies=[Depends(verify_bridge_auth)])
async def add_source(notebook_id: str, body: AddSourceReq):
    return await core.add_source(notebook_id, body.kind, url=body.url, title=body.title, text=body.text)


@app.post("/notebooks/{notebook_id}/sources/drive", dependencies=[Depends(verify_bridge_auth)])
async def add_drive_source(notebook_id: str, body: AddDriveSourceReq):
    return await core.add_drive_source(notebook_id, body.fileId, body.title, body.mimeType)


@app.post("/notebooks/{notebook_id}/sources/upload", dependencies=[Depends(verify_bridge_auth)])
async def add_uploaded_file(notebook_id: str, body: UploadSourceReq):
    return await core.add_uploaded_file(notebook_id, body.filename, body.title, body.contentBase64)


@app.post("/notebooks/{notebook_id}/ask", dependencies=[Depends(verify_bridge_auth)])
async def ask_notebook(notebook_id: str, body: AskReq):
    return await core.ask_notebook(notebook_id, body.question, conversation_id=body.conversationId)


@app.get("/notebooks/{notebook_id}/artifacts", dependencies=[Depends(verify_bridge_auth)])
async def list_artifacts(notebook_id: str):
    return await core.list_artifacts(notebook_id)


@app.post("/notebooks/{notebook_id}/audio", dependencies=[Depends(verify_bridge_auth)])
async def generate_audio(notebook_id: str, body: GenerateAudioReq):
    return await core.generate_audio(
        notebook_id,
        fmt=body.format,
        length=body.length,
        instructions=body.instructions,
        language=body.language,
    )


@app.get("/notebooks/{notebook_id}/artifacts/{artifact_id}/download", dependencies=[Depends(verify_bridge_auth)])
async def download_audio(notebook_id: str, artifact_id: str):
    audio_bytes = await core.download_audio_bytes(notebook_id, artifact_id)
    return Response(
        content=audio_bytes,
        media_type="audio/mp4",
        headers={"Content-Disposition": f'attachment; filename="audio-{artifact_id}.m4a"'},
    )
