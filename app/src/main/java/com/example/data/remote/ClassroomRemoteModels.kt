package com.example.data.remote

import com.squareup.moshi.Json
import com.squareup.moshi.JsonClass

@JsonClass(generateAdapter = true)
data class GoogleUserInfo(
    @Json(name = "id") val id: String? = null,
    @Json(name = "email") val email: String? = null,
    @Json(name = "name") val name: String? = null,
    @Json(name = "picture") val picture: String? = null
)

@JsonClass(generateAdapter = true)
data class CoursesResponse(
    @Json(name = "courses") val courses: List<RemoteCourse>? = null,
    @Json(name = "nextPageToken") val nextPageToken: String? = null
)

@JsonClass(generateAdapter = true)
data class RemoteCourse(
    @Json(name = "id") val id: String,
    @Json(name = "name") val name: String,
    @Json(name = "section") val section: String? = null,
    @Json(name = "descriptionHeading") val descriptionHeading: String? = null,
    @Json(name = "description") val description: String? = null,
    @Json(name = "room") val room: String? = null,
    @Json(name = "ownerId") val ownerId: String? = null,
    @Json(name = "courseState") val courseState: String? = null,
    @Json(name = "alternateLink") val alternateLink: String? = null,
    @Json(name = "enrollmentCode") val enrollmentCode: String? = null,
    @Json(name = "creationTime") val creationTime: String? = null
)

@JsonClass(generateAdapter = true)
data class TeachersResponse(
    @Json(name = "teachers") val teachers: List<RemoteTeacher>? = null
)

@JsonClass(generateAdapter = true)
data class RemoteTeacher(
    @Json(name = "courseId") val courseId: String? = null,
    @Json(name = "userId") val userId: String? = null,
    @Json(name = "profile") val profile: RemoteUserProfile? = null
)

@JsonClass(generateAdapter = true)
data class RemoteUserProfile(
    @Json(name = "id") val id: String? = null,
    @Json(name = "name") val name: RemoteProfileName? = null,
    @Json(name = "emailAddress") val emailAddress: String? = null
)

@JsonClass(generateAdapter = true)
data class RemoteProfileName(
    @Json(name = "givenName") val givenName: String? = null,
    @Json(name = "familyName") val familyName: String? = null,
    @Json(name = "fullName") val fullName: String? = null
)

@JsonClass(generateAdapter = true)
data class TopicsResponse(
    @Json(name = "topic") val topics: List<RemoteTopic>? = null
)

@JsonClass(generateAdapter = true)
data class RemoteTopic(
    @Json(name = "courseId") val courseId: String? = null,
    @Json(name = "topicId") val topicId: String,
    @Json(name = "name") val name: String
)

@JsonClass(generateAdapter = true)
data class AnnouncementsResponse(
    @Json(name = "announcements") val announcements: List<RemoteAnnouncement>? = null,
    @Json(name = "nextPageToken") val nextPageToken: String? = null
)

@JsonClass(generateAdapter = true)
data class RemoteAnnouncement(
    @Json(name = "id") val id: String,
    @Json(name = "courseId") val courseId: String,
    @Json(name = "text") val text: String? = null,
    @Json(name = "creatorUserId") val creatorUserId: String? = null,
    @Json(name = "creationTime") val creationTime: String? = null,
    @Json(name = "updateTime") val updateTime: String? = null,
    @Json(name = "alternateLink") val alternateLink: String? = null,
    @Json(name = "materials") val materials: List<RemoteMaterialWrapper>? = null
)

@JsonClass(generateAdapter = true)
data class CourseWorkResponse(
    @Json(name = "courseWork") val courseWork: List<RemoteCourseWork>? = null,
    @Json(name = "nextPageToken") val nextPageToken: String? = null
)

@JsonClass(generateAdapter = true)
data class RemoteCourseWork(
    @Json(name = "id") val id: String,
    @Json(name = "courseId") val courseId: String,
    @Json(name = "title") val title: String,
    @Json(name = "description") val description: String? = null,
    @Json(name = "state") val state: String? = null,
    @Json(name = "workType") val workType: String? = null,
    @Json(name = "maxPoints") val maxPoints: Double? = null,
    @Json(name = "dueDate") val dueDate: RemoteDate? = null,
    @Json(name = "dueTime") val dueTime: RemoteTimeOfDay? = null,
    @Json(name = "materials") val materials: List<RemoteMaterialWrapper>? = null,
    @Json(name = "topicId") val topicId: String? = null,
    @Json(name = "creationTime") val creationTime: String? = null,
    @Json(name = "updateTime") val updateTime: String? = null,
    @Json(name = "alternateLink") val alternateLink: String? = null
)

@JsonClass(generateAdapter = true)
data class CourseWorkMaterialsResponse(
    @Json(name = "courseWorkMaterial") val courseWorkMaterials: List<RemoteCourseWorkMaterial>? = null,
    @Json(name = "nextPageToken") val nextPageToken: String? = null
)

@JsonClass(generateAdapter = true)
data class RemoteCourseWorkMaterial(
    @Json(name = "id") val id: String,
    @Json(name = "courseId") val courseId: String,
    @Json(name = "title") val title: String,
    @Json(name = "description") val description: String? = null,
    @Json(name = "state") val state: String? = null,
    @Json(name = "materials") val materials: List<RemoteMaterialWrapper>? = null,
    @Json(name = "topicId") val topicId: String? = null,
    @Json(name = "creationTime") val creationTime: String? = null,
    @Json(name = "updateTime") val updateTime: String? = null,
    @Json(name = "alternateLink") val alternateLink: String? = null
)

@JsonClass(generateAdapter = true)
data class RemoteDate(
    @Json(name = "year") val year: Int? = null,
    @Json(name = "month") val month: Int? = null,
    @Json(name = "day") val day: Int? = null
)

@JsonClass(generateAdapter = true)
data class RemoteTimeOfDay(
    @Json(name = "hours") val hours: Int? = null,
    @Json(name = "minutes") val minutes: Int? = null
)

@JsonClass(generateAdapter = true)
data class RemoteMaterialWrapper(
    @Json(name = "driveFile") val driveFile: RemoteDriveFile? = null,
    @Json(name = "link") val link: RemoteLink? = null,
    @Json(name = "youtubeVideo") val youtubeVideo: RemoteYoutubeVideo? = null,
    @Json(name = "form") val form: RemoteForm? = null
)

@JsonClass(generateAdapter = true)
data class RemoteDriveFile(
    @Json(name = "driveFile") val driveFileDetail: RemoteDriveFileDetail? = null
)

@JsonClass(generateAdapter = true)
data class RemoteDriveFileDetail(
    @Json(name = "id") val id: String? = null,
    @Json(name = "title") val title: String? = null,
    @Json(name = "alternateLink") val alternateLink: String? = null,
    @Json(name = "thumbnailUrl") val thumbnailUrl: String? = null
)

@JsonClass(generateAdapter = true)
data class RemoteLink(
    @Json(name = "url") val url: String,
    @Json(name = "title") val title: String? = null,
    @Json(name = "thumbnailUrl") val thumbnailUrl: String? = null
)

@JsonClass(generateAdapter = true)
data class RemoteYoutubeVideo(
    @Json(name = "id") val id: String? = null,
    @Json(name = "title") val title: String? = null,
    @Json(name = "alternateLink") val alternateLink: String? = null
)

@JsonClass(generateAdapter = true)
data class RemoteForm(
    @Json(name = "formUrl") val formUrl: String? = null,
    @Json(name = "title") val title: String? = null
)

@JsonClass(generateAdapter = true)
data class StudentSubmissionsResponse(
    @Json(name = "studentSubmissions") val studentSubmissions: List<RemoteStudentSubmission>? = null,
    @Json(name = "nextPageToken") val nextPageToken: String? = null
)

@JsonClass(generateAdapter = true)
data class RemoteStudentSubmission(
    @Json(name = "id") val id: String,
    @Json(name = "courseId") val courseId: String,
    @Json(name = "courseWorkId") val courseWorkId: String,
    @Json(name = "userId") val userId: String? = null,
    @Json(name = "state") val state: String? = null,
    @Json(name = "draftGrade") val draftGrade: Double? = null,
    @Json(name = "assignedGrade") val assignedGrade: Double? = null,
    @Json(name = "alternateLink") val alternateLink: String? = null,
    @Json(name = "assignmentSubmission") val assignmentSubmission: RemoteAssignmentSubmission? = null,
    @Json(name = "shortAnswerSubmission") val shortAnswerSubmission: RemoteShortAnswerSubmission? = null
)

@JsonClass(generateAdapter = true)
data class RemoteAssignmentSubmission(
    @Json(name = "attachments") val attachments: List<RemoteMaterialWrapper>? = null
)

@JsonClass(generateAdapter = true)
data class RemoteShortAnswerSubmission(
    @Json(name = "answer") val answer: String? = null
)
