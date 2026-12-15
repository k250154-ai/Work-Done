package com.example.ui.screens.assistant

import com.example.data.local.entities.AnnouncementEntity
import com.example.data.local.entities.AssignmentEntity
import com.example.data.local.entities.CourseEntity
import com.example.data.local.entities.CourseMaterialEntity
import com.example.data.local.entities.SubmissionEntity
import com.example.util.semesterOf
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

data class StudyDataSnapshot(
    val courses: List<CourseEntity> = emptyList(),
    val assignments: List<AssignmentEntity> = emptyList(),
    val announcements: List<AnnouncementEntity> = emptyList(),
    val materials: List<CourseMaterialEntity> = emptyList(),
    val submissions: List<SubmissionEntity> = emptyList()
)

object StudyContextBuilder {

    private const val MAX_ANNOUNCEMENTS = 25
    private const val MAX_MATERIALS = 24
    private const val MAX_MATERIAL_CONTENT_CHARS = 1800
    private const val MAX_TOTAL_CONTEXT_CHARS = 24_000

    fun buildContextPrompt(
        snapshot: StudyDataSnapshot,
        selectedCourseId: String?,
        nowMillis: Long = System.currentTimeMillis()
    ): String {
        val dateFmt = SimpleDateFormat("EEE, MMM d, yyyy h:mm a", Locale.US)
        val shortDateFmt = SimpleDateFormat("MMM d, yyyy", Locale.US)

        val courseMap = snapshot.courses.associateBy { it.id }
        val scopedCourses = if (selectedCourseId != null) {
            snapshot.courses.filter { it.id == selectedCourseId }
        } else {
            snapshot.courses
        }

        val scopedAssignments = if (selectedCourseId != null) {
            snapshot.assignments.filter { it.courseId == selectedCourseId }
        } else {
            snapshot.assignments
        }.sortedWith(compareBy<AssignmentEntity> { it.dueDate ?: Long.MAX_VALUE }.thenBy { it.title })

        val scopedAnnouncements = if (selectedCourseId != null) {
            snapshot.announcements.filter { it.courseId == selectedCourseId }
        } else {
            snapshot.announcements
        }.sortedByDescending { it.creationTime }.take(MAX_ANNOUNCEMENTS)

        val scopedMaterials = if (selectedCourseId != null) {
            snapshot.materials.filter { it.courseId == selectedCourseId }
        } else {
            snapshot.materials
        }.sortedWith(
            compareByDescending<CourseMaterialEntity> { it.isCachedLocally && it.cachedContent.isNotBlank() }
                .thenBy { it.title }
        ).take(MAX_MATERIALS)

        val subMap = snapshot.submissions.associateBy { it.courseWorkId }

        val sb = StringBuilder()
        sb.appendLine("=== CLASSSYNC STUDENT CONTEXT ===")
        sb.appendLine("Current Time: ${dateFmt.format(Date(nowMillis))}")
        val scopeLabel = selectedCourseId?.let { courseMap[it]?.name } ?: "All Courses"
        sb.appendLine("Active Scope: $scopeLabel")
        sb.appendLine()

        sb.appendLine("## COURSES (${scopedCourses.size})")
        if (scopedCourses.isEmpty()) {
            sb.appendLine("- No courses available in scope.")
        } else {
            scopedCourses.forEach { c ->
                val sem = semesterOf(c.name, c.section, c.createdAt).label
                val section = c.section.takeIf { it.isNotBlank() }?.let { " | Section: $it" }.orEmpty()
                val instructor = c.ownerName.takeIf { it.isNotBlank() }?.let { " | Instructor: $it" }.orEmpty()
                val room = c.room.takeIf { it.isNotBlank() }?.let { " | Room: $it" }.orEmpty()
                val offline = if (c.isDownloadedOffline) "Saved Offline" else "Online-only"
                sb.appendLine("- [${c.id}] ${c.name} ($sem$section$instructor$room | $offline)")
                if (c.description.isNotBlank()) {
                    sb.appendLine("  Summary: ${c.description.take(220)}")
                }
            }
        }
        sb.appendLine()

        sb.appendLine("## ASSIGNMENTS (${scopedAssignments.size})")
        if (scopedAssignments.isEmpty()) {
            sb.appendLine("- No assignments found in scope.")
        } else {
            scopedAssignments.forEach { a ->
                val courseName = courseMap[a.courseId]?.name ?: a.courseId
                val dueStr = a.dueDate?.let { epoch ->
                    val timePart = a.dueTimeString?.let { " at $it" }.orEmpty()
                    val overdue = if (a.submissionStatus == "ASSIGNED" && epoch < nowMillis) " [OVERDUE]" else ""
                    "${shortDateFmt.format(Date(epoch))}$timePart$overdue"
                } ?: "No due date"
                val sub = subMap[a.id]
                val gradeStr = sub?.assignedGrade?.let { " | Grade: $it/${a.maxPoints.toInt()}" }.orEmpty()
                sb.appendLine("- ${a.title} ($courseName) | Status: ${a.submissionStatus} | Due: $dueStr | Points: ${a.maxPoints.toInt()}$gradeStr | Topic: ${a.topic}")
                if (a.description.isNotBlank()) {
                    sb.appendLine("  Instructions: ${a.description.take(400)}")
                }
                if (sub != null && sub.studentResponseText.isNotBlank()) {
                    sb.appendLine("  Student Local Notes: ${sub.studentResponseText.take(280)}")
                }
            }
        }
        sb.appendLine()

        sb.appendLine("## ANNOUNCEMENTS (${scopedAnnouncements.size})")
        if (scopedAnnouncements.isEmpty()) {
            sb.appendLine("- No announcements found in scope.")
        } else {
            scopedAnnouncements.forEach { ann ->
                val courseName = courseMap[ann.courseId]?.name ?: ann.courseId
                val dateStr = shortDateFmt.format(Date(ann.creationTime))
                sb.appendLine("- [$dateStr | $courseName | ${ann.authorName}]: ${ann.text.take(600)}")
            }
        }
        sb.appendLine()

        sb.appendLine("## CACHED OFFLINE COURSE MATERIALS (${scopedMaterials.size})")
        if (scopedMaterials.isEmpty()) {
            sb.appendLine("- No course materials cached in scope.")
        } else {
            scopedMaterials.forEach { m ->
                val courseName = courseMap[m.courseId]?.name ?: m.courseId
                val cachedTag = if (m.isCachedLocally) "Cached Offline" else "Metadata Only"
                sb.appendLine("- Title: ${m.title} | Course: $courseName | Type: ${m.fileType} | Parent: ${m.parentType} | $cachedTag")
                if (m.cachedContent.isNotBlank()) {
                    sb.appendLine("  Content:")
                    sb.appendLine(m.cachedContent.trim().take(MAX_MATERIAL_CONTENT_CHARS))
                }
            }
        }

        val full = sb.toString()
        return if (full.length > MAX_TOTAL_CONTEXT_CHARS) {
            full.take(MAX_TOTAL_CONTEXT_CHARS) + "\n\n[Context truncated to fit token budget]"
        } else {
            full
        }
    }
}
