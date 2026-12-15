package com.example.ui.screens.assistant

import com.example.data.local.entities.AnnouncementEntity
import com.example.data.local.entities.AssignmentEntity
import com.example.data.local.entities.CourseEntity
import com.example.data.local.entities.CourseMaterialEntity
import com.example.data.local.entities.SubmissionEntity
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class StudyContextBuilderTest {

    private val courses = listOf(
        CourseEntity(id = "c1", name = "CS 106B", ownerName = "Prof. Schwarz", isDownloadedOffline = true),
        CourseEntity(id = "c2", name = "PHYS 41", ownerName = "Dr. Vance", isDownloadedOffline = false)
    )

    private val assignments = listOf(
        AssignmentEntity(
            id = "a1",
            courseId = "c1",
            title = "Maze Runner",
            description = "Recursive backtracking assignment",
            dueDate = 1_000L,
            submissionStatus = "ASSIGNED",
            maxPoints = 100.0
        ),
        AssignmentEntity(
            id = "a2",
            courseId = "c2",
            title = "Pendulum Lab",
            dueDate = 20_000L,
            submissionStatus = "GRADED",
            maxPoints = 50.0
        )
    )

    private val announcements = listOf(
        AnnouncementEntity(
            id = "ann1",
            courseId = "c1",
            authorName = "Prof. Schwarz",
            text = "Starter code updated for Maze Runner",
            creationTime = 5_000L,
            updateTime = 5_000L
        ),
        AnnouncementEntity(
            id = "ann2",
            courseId = "c2",
            authorName = "Dr. Vance",
            text = "Bring safety goggles on Friday",
            creationTime = 6_000L,
            updateTime = 6_000L
        )
    )

    private val materials = listOf(
        CourseMaterialEntity(
            id = "m1",
            courseId = "c1",
            parentType = "ASSIGNMENT",
            parentId = "a1",
            title = "Maze_Spec.pdf",
            fileType = "PDF",
            isCachedLocally = true,
            cachedContent = "Use BFS or DFS for grid traversal."
        ),
        CourseMaterialEntity(
            id = "m2",
            courseId = "c2",
            parentType = "SYLLABUS",
            parentId = "c2",
            title = "Physics_Syllabus.pdf",
            fileType = "PDF",
            isCachedLocally = false,
            cachedContent = "Mechanics and oscillations schedule."
        )
    )

    private val submissions = listOf(
        SubmissionEntity(
            id = "s1",
            courseId = "c1",
            courseWorkId = "a1",
            studentResponseText = "Remember base case check"
        ),
        SubmissionEntity(
            id = "s2",
            courseId = "c2",
            courseWorkId = "a2",
            assignedGrade = 47.0
        )
    )

    private val snapshot = StudyDataSnapshot(
        courses = courses,
        assignments = assignments,
        announcements = announcements,
        materials = materials,
        submissions = submissions
    )

    @Test
    fun allCoursesScopeIncludesAllSectionsAndOverdueFlag() {
        val ctx = StudyContextBuilder.buildContextPrompt(
            snapshot = snapshot,
            selectedCourseId = null,
            nowMillis = 5_000L
        )
        assertTrue(ctx.contains("Active Scope: All Courses"))
        assertTrue(ctx.contains("CS 106B"))
        assertTrue(ctx.contains("PHYS 41"))
        assertTrue(ctx.contains("Maze Runner"))
        assertTrue(ctx.contains("[OVERDUE]"))
        assertTrue(ctx.contains("Remember base case check"))
        assertTrue(ctx.contains("Grade: 47.0/50"))
        assertTrue(ctx.contains("Starter code updated for Maze Runner"))
        assertTrue(ctx.contains("Use BFS or DFS for grid traversal."))
    }

    @Test
    fun singleCourseScopeFiltersOutOtherCourses() {
        val ctx = StudyContextBuilder.buildContextPrompt(
            snapshot = snapshot,
            selectedCourseId = "c1",
            nowMillis = 500L
        )
        assertTrue(ctx.contains("Active Scope: CS 106B"))
        assertTrue(ctx.contains("Maze Runner"))
        assertTrue(ctx.contains("Maze_Spec.pdf"))
        assertFalse(ctx.contains("PHYS 41"))
        assertFalse(ctx.contains("Pendulum Lab"))
        assertFalse(ctx.contains("Bring safety goggles on Friday"))
        assertFalse(ctx.contains("Physics_Syllabus.pdf"))
    }
}
