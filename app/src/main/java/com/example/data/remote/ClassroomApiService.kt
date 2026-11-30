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
import retrofit2.http.Url
import java.util.concurrent.TimeUnit

interface ClassroomApiService {

    @GET
    suspend fun getUserInfo(
        @Url url: String = "https://www.googleapis.com/oauth2/v2/userinfo",
        @Header("Authorization") authHeader: String
    ): Response<GoogleUserInfo>

    @GET("v1/courses")
    suspend fun listCourses(
        @Header("Authorization") authHeader: String,
        @Query("courseStates") courseStates: String = "ACTIVE",
        @Query("pageSize") pageSize: Int = 30
    ): Response<CoursesResponse>

    @GET("v1/courses/{courseId}/teachers")
    suspend fun listTeachers(
        @Path("courseId") courseId: String,
        @Header("Authorization") authHeader: String
    ): Response<TeachersResponse>

    @GET("v1/courses/{courseId}/topics")
    suspend fun listTopics(
        @Path("courseId") courseId: String,
        @Header("Authorization") authHeader: String,
        @Query("pageSize") pageSize: Int = 50
    ): Response<TopicsResponse>

    @GET("v1/courses/{courseId}/announcements")
    suspend fun listAnnouncements(
        @Path("courseId") courseId: String,
        @Header("Authorization") authHeader: String,
        @Query("pageSize") pageSize: Int = 25
    ): Response<AnnouncementsResponse>

    @GET("v1/courses/{courseId}/courseWork")
    suspend fun listCourseWork(
        @Path("courseId") courseId: String,
        @Header("Authorization") authHeader: String,
        @Query("pageSize") pageSize: Int = 50
    ): Response<CourseWorkResponse>

    @GET("v1/courses/{courseId}/courseWorkMaterials")
    suspend fun listCourseWorkMaterials(
        @Path("courseId") courseId: String,
        @Header("Authorization") authHeader: String,
        @Query("pageSize") pageSize: Int = 50
    ): Response<CourseWorkMaterialsResponse>

    @GET("v1/courses/{courseId}/courseWork/{courseWorkId}/studentSubmissions")
    suspend fun listStudentSubmissions(
        @Path("courseId") courseId: String,
        @Path("courseWorkId") courseWorkId: String = "-",
        @Header("Authorization") authHeader: String,
        @Query("pageSize") pageSize: Int = 100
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
                .readTimeout(20, TimeUnit.SECONDS)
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
