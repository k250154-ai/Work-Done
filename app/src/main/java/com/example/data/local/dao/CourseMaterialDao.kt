package com.example.data.local.dao

import androidx.room.Dao
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import androidx.room.Query
import com.example.data.local.entities.CourseMaterialEntity
import kotlinx.coroutines.flow.Flow

@Dao
interface CourseMaterialDao {
    @Query("SELECT * FROM course_materials WHERE parentId = :parentId")
    fun getMaterialsForParent(parentId: String): Flow<List<CourseMaterialEntity>>

    @Query("SELECT * FROM course_materials WHERE courseId = :courseId")
    fun getMaterialsForCourse(courseId: String): Flow<List<CourseMaterialEntity>>

    @Query("SELECT * FROM course_materials")
    fun getAllMaterials(): Flow<List<CourseMaterialEntity>>

    @Query("SELECT * FROM course_materials WHERE id = :id")
    suspend fun getMaterialById(id: String): CourseMaterialEntity?

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun insertMaterials(materials: List<CourseMaterialEntity>)

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun insertMaterial(material: CourseMaterialEntity)

    @Query("UPDATE course_materials SET isCachedLocally = :isCached WHERE courseId = :courseId")
    suspend fun setCourseMaterialsCached(courseId: String, isCached: Boolean)

    @Query("DELETE FROM course_materials WHERE courseId IN (:courseIds)")
    suspend fun deleteByCourseIds(courseIds: List<String>)

    @Query("DELETE FROM course_materials")
    suspend fun deleteAllMaterials()
}
