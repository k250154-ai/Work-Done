---
name: class-search-and-files
description: Use when the user asks to search inside a specific Google Classroom course, list files/slides/images/code in a class, or read text or images from Google Drive attachments.
---

# Class Search & File Extraction Workflow

Use this skill whenever the user wants notes, slides, PDFs, diagrams, screenshots, code files, or keyword matches from a class.

1. **Search Inside a Specific Class**:
   - Call `search_classroom` with `query` and `course_query` (e.g., `course_query: "Data Structures"`, `query: "AVL"`).
   - Use `kind: "courseWork" | "material" | "announcement"` or `only_with_files: true` when narrowing down results.
2. **Browse Files, Images, Slides, or Code in a Class**:
   - Call `list_course_files` with `course_query` (or `courseId`) and optional `file_type` (`image`, `pdf`, `doc`, `slides`, `sheet`, `code`, `driveFile`, `youtube`, `link`).
   - Optionally pass `query` to match filenames or parent titles.
3. **Read Text & Inspect Images**:
   - Use `read_file(fileId)` for a single file or `batch_read_files(fileIds)` (up to 5 IDs in parallel) to extract text or view images.
   - Supported formats: Google Docs, Slides, Sheets, Drawings (exported as PNG), Drive shortcuts (resolved automatically), PDFs, `.docx`, `.pptx`, `.xlsx`, code/text/markdown files, and images (`png`, `jpeg`, `webp`, `gif`, `svg`).
4. **Course Discovery Fallback**:
   - If `course_query` is ambiguous or doesn't match, call `list_courses` once to confirm the exact course name or semester (`include_archived: true` if it is a past class).
