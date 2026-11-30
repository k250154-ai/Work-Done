package com.example.data.local.dao

import androidx.room.Dao
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import androidx.room.Query
import com.example.data.local.entities.AnnouncementEntity
import kotlinx.coroutines.flow.Flow

@Dao
interface AnnouncementDao {
    @Query("SELECT * FROM announcements WHERE courseId = :courseId ORDER BY creationTime DESC")
    fun getAnnouncementsForCourse(courseId: String): Flow<List<AnnouncementEntity>>

    @Query("SELECT * FROM announcements ORDER BY creationTime DESC")
    fun getAllAnnouncements(): Flow<List<AnnouncementEntity>>

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun insertAnnouncements(announcements: List<AnnouncementEntity>)

    @Query("UPDATE announcements SET isRead = 1 WHERE id = :id")
    suspend fun markAsRead(id: String)

    @Query("DELETE FROM announcements WHERE courseId IN (:courseIds)")
    suspend fun deleteByCourseIds(courseIds: List<String>)

    @Query("DELETE FROM announcements")
    suspend fun deleteAllAnnouncements()
}
