---
name: classroom-briefing
description: Use when the user asks for an overview of their upcoming assignments, overdue or missing work, recent class announcements, or current grades across Google Classroom.
---

# Classroom Briefing Workflow

When the user asks what is due, what they missed, recent announcements, or how their grades look:

1. **Deadlines & Missing Work**:
   - Call `get_todo_and_deadlines` with `status: "pending"` and an appropriate `days_ahead` (default `7`, or omit if the user asks for everything). Pass `compact: true` to save tokens.
   - If the user names a specific course (e.g., "in Data Structures" or "OS"), pass `course_query` directly instead of making a separate `list_courses` call first.
2. **Instructor Announcements**:
   - Call `get_recent_announcements` (`days_back: 14`, plus `course_query` if scoped to a single class) so deadline shifts, quiz postponements, or exam hints are never missed.
3. **Grades Check** (when asked about scores or performance):
   - Call `get_grades_summary` (optionally scoped by `course_query`).
4. **Formatting**:
   - Group output cleanly into:
     1. **Overdue / Missing** (highest priority)
     2. **Due Soon** (sorted chronologically with course name, points, and due time)
     3. **Recent Announcements**
     4. **Graded Summary** (if requested)
   - Only read attached files with `read_file` or `batch_read_files` if the user asks about assignment details.
