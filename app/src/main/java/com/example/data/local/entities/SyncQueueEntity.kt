package com.example.data.local.entities

import androidx.room.Entity
import androidx.room.PrimaryKey

@Entity(tableName = "sync_queue")
data class SyncQueueEntity(
    @PrimaryKey(autoGenerate = true)
    val id: Long = 0,
    val actionType: String, // "SUBMIT_ASSIGNMENT", "SAVE_DRAFT", "UNSUBMIT_ASSIGNMENT", "POST_PRIVATE_COMMENT"
    val courseId: String,
    val courseWorkId: String,
    val submissionId: String,
    val description: String,
    val payloadJson: String = "",
    val status: String = "PENDING", // "PENDING", "SYNCING", "COMPLETED", "FAILED"
    val retryCount: Int = 0,
    val lastError: String? = null,
    val createdAt: Long = System.currentTimeMillis()
)
