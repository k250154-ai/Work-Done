---
name: assignment-helper
description: Use when the user wants help understanding, planning, or solving a specific Google Classroom assignment, lab, quiz, or attached worksheet/diagram.
---

# Assignment Helper Workflow

Follow these steps to inspect an assignment and all its attachments accurately:

1. **Locate the Assignment**:
   - If you know the class and assignment keywords, call `search_classroom(query, course_query, kind: "courseWork")`.
   - Or call `get_course_content(course_query)` if the user wants full course context (topics, submission status, related lecture slides).
2. **Fetch Attached Specs, Starter Code, & Images**:
   - Collect all Drive `fileId`s from the assignment's `materials`.
   - Call `batch_read_files(fileIds)` (up to 5 files at once) or `read_file(fileId)` for individual specs, rubrics, PDFs, starter `.py`/`.cpp`/`.java`/`.kt` code, or diagram/whiteboard images.
3. **Respond Structured & Actionable**:
   - State the **Deadline**, **Points**, and **Current Submission Status** (`CREATED`, `TURNED_IN`, `RETURNED`).
   - Summarize exact **Deliverables & Constraints** from the attached files.
   - Provide a step-by-step **Action Plan** or worked explanation tailored to the user's question.
