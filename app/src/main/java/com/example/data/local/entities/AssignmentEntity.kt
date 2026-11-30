package com.example.data.local.entities

import androidx.room.Entity
import androidx.room.PrimaryKey

@Entity(tableName = "assignments")
data class AssignmentEntity(
    @PrimaryKey
    val id: String,
    val courseId: String,
    val title: String,
    val description: String = "",
    val topic: String = "General",
    val state: String = "PUBLISHED",
    val dueDate: Long? = null,
    val dueTimeString: String? = null,
    val maxPoints: Double = 100.0,
    val workType: String = "ASSIGNMENT", // ASSIGNMENT, SHORT_ANSWER_QUESTION, MULTIPLE_CHOICE_QUESTION
    val materialsJson: String = "[]",
    val creationTime: Long = System.currentTimeMillis(),
    val updateTime: Long = System.currentTimeMillis(),
    val submissionStatus: String = "ASSIGNED", // ASSIGNED, TURNED_IN, RETURNED, GRADED, MISSING
    val isSavedOffline: Boolean = true,
    val alternateLink: String = "" // opens the assignment in Google Classroom
)
