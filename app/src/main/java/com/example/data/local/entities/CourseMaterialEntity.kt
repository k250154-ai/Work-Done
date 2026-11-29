package com.example.data.local.entities

import androidx.room.Entity
import androidx.room.PrimaryKey

@Entity(tableName = "course_materials")
data class CourseMaterialEntity(
    @PrimaryKey
    val id: String,
    val courseId: String,
    val parentType: String, // "ANNOUNCEMENT", "ASSIGNMENT", "SYLLABUS"
    val parentId: String,
    val title: String,
    val fileType: String, // "PDF", "DOC", "SHEET", "SLIDE", "LINK", "VIDEO", "CODE"
    val fileSize: String = "1.2 MB",
    val url: String = "",
    val isCachedLocally: Boolean = true,
    val cachedContent: String = "" // Renderable text / markdown / document excerpt for offline preview!
)
