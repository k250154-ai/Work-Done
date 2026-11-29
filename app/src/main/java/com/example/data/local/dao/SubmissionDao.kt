package com.example.data.local.dao

import androidx.room.Dao
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import androidx.room.Query
import androidx.room.Update
import com.example.data.local.entities.SubmissionEntity
import kotlinx.coroutines.flow.Flow

@Dao
interface SubmissionDao {
    @Query("SELECT * FROM submissions")
    fun getAllSubmissions(): Flow<List<SubmissionEntity>>

    @Query("SELECT * FROM submissions WHERE courseWorkId = :courseWorkId LIMIT 1")
    fun getSubmissionForAssignment(courseWorkId: String): Flow<SubmissionEntity?>

    @Query("SELECT * FROM submissions WHERE courseWorkId = :courseWorkId LIMIT 1")
    suspend fun getSubmissionForAssignmentDirect(courseWorkId: String): SubmissionEntity?

    @Query("SELECT * FROM submissions WHERE id = :id")
    suspend fun getSubmissionById(id: String): SubmissionEntity?

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun insertSubmission(submission: SubmissionEntity)

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun insertSubmissions(submissions: List<SubmissionEntity>)

    @Update
    suspend fun updateSubmission(submission: SubmissionEntity)

    @Query("UPDATE submissions SET state = :state, syncState = :syncState, queuedAt = :queuedAt, lastModified = :timestamp WHERE id = :id")
    suspend fun updateSubmissionState(id: String, state: String, syncState: String, queuedAt: Long?, timestamp: Long = System.currentTimeMillis())

    @Query("DELETE FROM submissions WHERE id = :id")
    suspend fun deleteSubmission(id: String)
}
