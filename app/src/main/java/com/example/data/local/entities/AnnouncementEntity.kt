package com.example.data.local.entities

import androidx.room.Entity
import androidx.room.PrimaryKey

@Entity(tableName = "announcements")
data class AnnouncementEntity(
    @PrimaryKey
    val id: String,
    val courseId: String,
    val authorName: String,
    val authorEmail: String = "",
    val text: String,
    val creationTime: Long,
    val updateTime: Long,
    val materialsJson: String = "[]", // Serialized JSON array of attachments
    val alternateLink: String = "",
    val isRead: Boolean = false
)
