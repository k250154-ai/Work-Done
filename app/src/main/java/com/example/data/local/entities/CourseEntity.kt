package com.example.data.local.entities

import androidx.room.Entity
import androidx.room.PrimaryKey

@Entity(tableName = "courses")
data class CourseEntity(
    @PrimaryKey
    val id: String,
    val name: String,
    val section: String = "",
    val room: String = "",
    val ownerName: String = "",
    val ownerEmail: String = "",
    val description: String = "",
    val courseState: String = "ACTIVE",
    val bannerColorPreset: String = "GREEN", // GREEN, BLUE, ORANGE, PURPLE, RED
    val enrollmentCode: String = "",
    val alternateLink: String = "",
    val isPinned: Boolean = false,
    val isDownloadedOffline: Boolean = false,
    val lastSyncedAt: Long = System.currentTimeMillis(),
    val createdAt: Long = 0L // Classroom course creationTime, used for semester grouping
)
