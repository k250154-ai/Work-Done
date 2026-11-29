package com.example.data.local.entities

import androidx.room.Entity
import androidx.room.PrimaryKey

@Entity(tableName = "submissions")
data class SubmissionEntity(
    @PrimaryKey
    val id: String, // e.g. "sub_assignmentId_userId"
    val courseId: String,
    val courseWorkId: String,
    val userId: String = "student_me",
    val state: String = "NEW", // NEW, CREATED, TURNED_IN, RETURNED, RECLAIMED
    val draftGrade: Double? = null,
    val assignedGrade: Double? = null,
    val studentResponseText: String = "",
    val attachmentsJson: String = "[]", // List of student attached links, file names, notes
    val privateCommentsJson: String = "[]", // List of private chat messages between student & teacher
    val lastModified: Long = System.currentTimeMillis(),
    val syncState: String = "SYNCED", // SYNCED, PENDING_SUBMIT, PENDING_DRAFT, PENDING_UNSUBMIT
    val queuedAt: Long? = null
)
