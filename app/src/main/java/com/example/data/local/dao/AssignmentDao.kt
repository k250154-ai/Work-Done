package com.example.data.local.dao

import androidx.room.Dao
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import androidx.room.Query
import com.example.data.local.entities.AssignmentEntity
import kotlinx.coroutines.flow.Flow

@Dao
interface AssignmentDao {
    @Query("SELECT * FROM assignments ORDER BY dueDate ASC, creationTime DESC")
    fun getAllAssignments(): Flow<List<AssignmentEntity>>

    @Query("SELECT * FROM assignments WHERE courseId = :courseId ORDER BY dueDate ASC, creationTime DESC")
    fun getAssignmentsForCourse(courseId: String): Flow<List<AssignmentEntity>>

    @Query("SELECT * FROM assignments WHERE id = :id")
    fun getAssignmentById(id: String): Flow<AssignmentEntity?>

    @Query("SELECT * FROM assignments WHERE id = :id")
    suspend fun getAssignmentDirect(id: String): AssignmentEntity?

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun insertAssignments(assignments: List<AssignmentEntity>)

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun insertAssignment(assignment: AssignmentEntity)

    @Query("UPDATE assignments SET submissionStatus = :status WHERE id = :id")
    suspend fun updateAssignmentStatus(id: String, status: String)

    @Query("UPDATE assignments SET isSavedOffline = :isSaved WHERE id = :id")
    suspend fun setAssignmentSavedOffline(id: String, isSaved: Boolean)

    @Query("DELETE FROM assignments WHERE courseId IN (:courseIds)")
    suspend fun deleteByCourseIds(courseIds: List<String>)

    @Query("DELETE FROM assignments")
    suspend fun deleteAllAssignments()
}
