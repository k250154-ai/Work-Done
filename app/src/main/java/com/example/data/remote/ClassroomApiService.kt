package com.example.data.remote

import okhttp3.OkHttpClient
import okhttp3.logging.HttpLoggingInterceptor
import retrofit2.Response
import retrofit2.Retrofit
import retrofit2.converter.moshi.MoshiConverterFactory
import retrofit2.http.GET
import retrofit2.http.Header
import retrofit2.http.POST
import retrofit2.http.Path
import retrofit2.http.Query
import java.util.concurrent.TimeUnit

interface ClassroomApiService {

    @GET("v1/courses")
    suspend fun listCourses(
        @Header("Authorization") authHeader: String,
        @Query("courseStates") courseStates: String = "ACTIVE",
        @Query("pageSize") pageSize: Int = 30
    ): Response<CoursesResponse>

    @GET("v1/courses/{courseId}/announcements")
    suspend fun listAnnouncements(
        @Path("courseId") courseId: String,
        @Header("Authorization") authHeader: String,
        @Query("pageSize") pageSize: Int = 20
    ): Response<AnnouncementsResponse>

    @GET("v1/courses/{courseId}/courseWork")
    suspend fun listCourseWork(
        @Path("courseId") courseId: String,
        @Header("Authorization") authHeader: String,
        @Query("pageSize") pageSize: Int = 50
    ): Response<CourseWorkResponse>

    @GET("v1/courses/{courseId}/courseWork/{courseWorkId}/studentSubmissions")
    suspend fun listStudentSubmissions(
        @Path("courseId") courseId: String,
        @Path("courseWorkId") courseWorkId: String,
        @Header("Authorization") authHeader: String
    ): Response<StudentSubmissionsResponse>

    @POST("v1/courses/{courseId}/courseWork/{courseWorkId}/studentSubmissions/{id}:turnIn")
    suspend fun turnInSubmission(
        @Path("courseId") courseId: String,
        @Path("courseWorkId") courseWorkId: String,
        @Path("id") submissionId: String,
        @Header("Authorization") authHeader: String
    ): Response<Unit>

    @POST("v1/courses/{courseId}/courseWork/{courseWorkId}/studentSubmissions/{id}:reclaim")
    suspend fun reclaimSubmission(
        @Path("courseId") courseId: String,
        @Path("courseWorkId") courseWorkId: String,
        @Path("id") submissionId: String,
        @Header("Authorization") authHeader: String
    ): Response<Unit>

    companion object {
        private const val BASE_URL = "https://classroom.googleapis.com/"

        fun create(): ClassroomApiService {
            val logging = HttpLoggingInterceptor().apply {
                level = HttpLoggingInterceptor.Level.BASIC
            }

            val client = OkHttpClient.Builder()
                .connectTimeout(15, TimeUnit.SECONDS)
                .readTimeout(15, TimeUnit.SECONDS)
                .addInterceptor(logging)
                .build()

            return Retrofit.Builder()
                .baseUrl(BASE_URL)
                .client(client)
                .addConverterFactory(MoshiConverterFactory.create())
                .build()
                .create(ClassroomApiService::class.java)
        }
    }
}
