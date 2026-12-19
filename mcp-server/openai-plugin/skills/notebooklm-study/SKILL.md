---
name: notebooklm-study
description: Manage Google NotebookLM notebooks, search and read sources, send Classroom Drive files to notebooks, ask grounded questions, and trigger/check Audio Overviews.
---

# NotebookLM Study Workflow

1. Start with `list_notebooks` to find the target notebook ID. If none exists and the user asks to create one, call `create_notebook` (requires `write_notebooklm`).
2. To inspect sources, call `get_notebook` with `notebookId`. Use `search_notebook_sources` with `include_fulltext: true` to locate terms across sources, or `read_notebook_source` to extract full text.
3. To send a Google Classroom attachment into NotebookLM:
   - First locate the attachment `fileId` via `list_course_files` or `search_classroom`.
   - Call `add_classroom_file_to_notebook` with `notebookId` and `fileId`. ClassSync tries direct Drive import first and falls back to OAuth byte streaming if accounts differ.
4. For grounded Q&A with citations, call `ask_notebook` with `notebookId` and `question`. Reuse `conversationId` for follow-ups.
5. For podcasts / Audio Overviews, call `generate_audio_overview` (`deep_dive`, `brief`, `critique`, or `debate`), then poll `get_notebook_artifacts` until status is completed and share the `downloadPath`.
