package com.example.data.repository

import android.content.Context
import com.example.data.local.AppDatabase
import com.example.data.local.entities.AnnouncementEntity
import com.example.data.local.entities.AssignmentEntity
import com.example.data.local.entities.CourseEntity
import com.example.data.local.entities.CourseMaterialEntity
import com.example.data.local.entities.SubmissionEntity
import com.example.data.local.entities.SyncQueueEntity
import com.example.data.preferences.AccountPreferencesStore
import com.example.data.preferences.GoogleAccountState
import com.example.data.remote.ClassroomApiService
import com.example.data.remote.RemoteDate
import com.example.data.remote.RemoteMaterialWrapper
import com.example.data.remote.RemoteTimeOfDay
import com.example.util.NetworkMonitor
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Calendar
import java.util.Locale
import java.util.TimeZone
import java.util.UUID

class ClassroomRepository(
    private val context: Context,
    private val networkMonitor: NetworkMonitor
) {
    private val repoScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val database = AppDatabase.getDatabase(context)
    private val courseDao = database.courseDao()
    private val announcementDao = database.announcementDao()
    private val assignmentDao = database.assignmentDao()
    private val submissionDao = database.submissionDao()
    private val materialDao = database.courseMaterialDao()
    private val syncQueueDao = database.syncQueueDao()

    private val accountStore = AccountPreferencesStore(context)
    private val apiService = ClassroomApiService.create()

    private val _isSyncing = MutableStateFlow(false)
    val isSyncing: StateFlow<Boolean> = _isSyncing.asStateFlow()

    private val _syncMessage = MutableStateFlow<String?>(null)
    val syncMessage: StateFlow<String?> = _syncMessage.asStateFlow()

    val accountState: StateFlow<GoogleAccountState> = accountStore.accountStateFlow
        .stateIn(repoScope, SharingStarted.Eagerly, GoogleAccountState())

    val coursesFlow: Flow<List<CourseEntity>> = courseDao.getAllCourses()
    val allAssignmentsFlow: Flow<List<AssignmentEntity>> = assignmentDao.getAllAssignments()
    val allSubmissionsFlow: Flow<List<SubmissionEntity>> = submissionDao.getAllSubmissions()
    val pendingQueueCountFlow: Flow<Int> = syncQueueDao.getPendingCountFlow()
    val syncQueueFlow: Flow<List<SyncQueueEntity>> = syncQueueDao.getAllQueueItems()

    companion object {
        private val DEMO_COURSE_IDS = listOf("crs_cs106b", "crs_phys41", "crs_lit145", "crs_bio81")
        private val BANNER_PRESETS = listOf("GREEN", "BLUE", "ORANGE", "PURPLE", "RED")
    }

    init {
        repoScope.launch {
            seedInitialDataIfEmpty()
            networkMonitor.isOnline.collect { online ->
                if (online) {
                    processPendingSyncQueue()
                }
            }
        }
    }

    fun getCourse(courseId: String): Flow<CourseEntity?> = courseDao.getCourseById(courseId)

    fun getAnnouncementsForCourse(courseId: String): Flow<List<AnnouncementEntity>> =
        announcementDao.getAnnouncementsForCourse(courseId)

    fun getAssignmentsForCourse(courseId: String): Flow<List<AssignmentEntity>> =
        assignmentDao.getAssignmentsForCourse(courseId)

    fun getAssignment(assignmentId: String): Flow<AssignmentEntity?> =
        assignmentDao.getAssignmentById(assignmentId)

    fun getSubmissionForAssignment(courseWorkId: String): Flow<SubmissionEntity?> =
        submissionDao.getSubmissionForAssignment(courseWorkId)

    fun getMaterialsForParent(parentId: String): Flow<List<CourseMaterialEntity>> =
        materialDao.getMaterialsForParent(parentId)

    fun getMaterialsForCourse(courseId: String): Flow<List<CourseMaterialEntity>> =
        materialDao.getMaterialsForCourse(courseId)

    suspend fun setCoursePinned(courseId: String, isPinned: Boolean) = withContext(Dispatchers.IO) {
        courseDao.setCoursePinned(courseId, isPinned)
    }

    suspend fun toggleCourseOfflineDownload(courseId: String, isDownloaded: Boolean) = withContext(Dispatchers.IO) {
        courseDao.setCourseOffline(courseId, isDownloaded)
        materialDao.setCourseMaterialsCached(courseId, isDownloaded)
    }

    suspend fun connectWithGoogleToken(
        accessToken: String,
        fallbackEmail: String? = null,
        fallbackName: String? = null,
        fallbackAvatar: String? = null
    ) = withContext(Dispatchers.IO) {
        val cleanToken = accessToken.trim().removePrefix("Bearer ").trim()
        if (cleanToken.isBlank()) {
            _syncMessage.value = "Please provide a valid Google OAuth access token."
            return@withContext
        }

        _isSyncing.value = true
        try {
            var resolvedEmail = fallbackEmail?.takeIf { it.isNotBlank() } ?: "Google Classroom User"
            var resolvedName = fallbackName?.takeIf { it.isNotBlank() } ?: "Classroom Student"
            var resolvedAvatar = fallbackAvatar

            try {
                val userResp = apiService.getUserInfo(authHeader = "Bearer $cleanToken")
                if (userResp.isSuccessful) {
                    val info = userResp.body()
                    if (!info?.email.isNullOrBlank()) resolvedEmail = info!!.email!!
                    if (!info?.name.isNullOrBlank()) resolvedName = info!!.name!!
                    if (!info?.picture.isNullOrBlank()) resolvedAvatar = info!!.picture
                }
            } catch (_: Exception) {
                // Continue with fallback profile if userinfo scope wasn't included
            }

            accountStore.saveGoogleSession(
                email = resolvedEmail,
                displayName = resolvedName,
                avatarUrl = resolvedAvatar,
                accessToken = cleanToken
            )

            _isSyncing.value = false
            syncFromGoogleClassroom(cleanToken, resolvedEmail)
        } catch (e: Exception) {
            _isSyncing.value = false
            _syncMessage.value = "Failed to connect Google account: ${e.localizedMessage}"
        }
    }

    suspend fun disconnectGoogleAccount(restoreDemoPreview: Boolean = true) = withContext(Dispatchers.IO) {
        accountStore.clearGoogleSession()
        if (restoreDemoPreview) {
            val current = courseDao.getAllCourses().first()
            if (current.none { it.id in DEMO_COURSE_IDS }) {
                courseDao.deleteAllCourses()
                announcementDao.deleteAllAnnouncements()
                assignmentDao.deleteAllAssignments()
                materialDao.deleteAllMaterials()
                seedInitialDataIfEmpty(force = true)
            }
        }
        _syncMessage.value = "Disconnected Google Classroom account"
    }

    suspend fun syncFromGoogleClassroom(token: String, accountEmail: String = accountState.value.email) =
        withContext(Dispatchers.IO) {
            if (_isSyncing.value) return@withContext
            if (!networkMonitor.isOnline.value) {
                _syncMessage.value = "Device is offline. Connect to network to sync Google Classroom."
                return@withContext
            }

            _isSyncing.value = true
            try {
                val authHeader = "Bearer $token"
                val coursesResp = apiService.listCourses(authHeader = authHeader)

                if (!coursesResp.isSuccessful) {
                    val code = coursesResp.code()
                    _syncMessage.value = when (code) {
                        401 -> "Google session expired (401). Please reconnect your Classroom account."
                        403 -> "Classroom API access denied (403). Check Classroom scopes or Cloud API activation."
                        else -> "Classroom sync failed (HTTP $code)."
                    }
                    return@withContext
                }

                val remoteCourses = coursesResp.body()?.courses.orEmpty()
                val existingCourses = courseDao.getAllCourses().first().associateBy { it.id }

                // Remove sample demo courses once real account connects
                courseDao.deleteCoursesByIds(DEMO_COURSE_IDS)
                announcementDao.deleteByCourseIds(DEMO_COURSE_IDS)
                assignmentDao.deleteByCourseIds(DEMO_COURSE_IDS)
                materialDao.deleteByCourseIds(DEMO_COURSE_IDS)

                if (remoteCourses.isEmpty()) {
                    accountStore.updateLastSynced()
                    _syncMessage.value = "Connected to ${accountEmail.ifBlank { "Google Classroom" }} (0 active courses)"
                    return@withContext
                }

                val newCourses = mutableListOf<CourseEntity>()
                val newAnnouncements = mutableListOf<AnnouncementEntity>()
                val newAssignments = mutableListOf<AssignmentEntity>()
                val newMaterials = mutableListOf<CourseMaterialEntity>()
                val newSubmissions = mutableListOf<SubmissionEntity>()

                val existingSubs = submissionDao.getAllSubmissions().first().associateBy { it.courseWorkId }

                remoteCourses.forEachIndexed { index, rc ->
                    // Fetch teachers to get display name & email
                    val teachersMap = mutableMapOf<String, Pair<String, String>>()
                    try {
                        val teachersResp = apiService.listTeachers(rc.id, authHeader)
                        teachersResp.body()?.teachers.orEmpty().forEach { t ->
                            val uid = t.userId ?: t.profile?.id
                            val fullName = t.profile?.name?.fullName ?: "Instructor"
                            val email = t.profile?.emailAddress ?: ""
                            if (uid != null) {
                                teachersMap[uid] = fullName to email
                            }
                        }
                    } catch (_: Exception) {}

                    val ownerPair = rc.ownerId?.let { teachersMap[it] } ?: teachersMap.values.firstOrNull()
                    val existing = existingCourses[rc.id]
                    val preset = existing?.bannerColorPreset ?: BANNER_PRESETS[index % BANNER_PRESETS.size]

                    newCourses += CourseEntity(
                        id = rc.id,
                        name = rc.name,
                        section = rc.section.orEmpty(),
                        room = rc.room.orEmpty(),
                        ownerName = ownerPair?.first ?: "Classroom Instructor",
                        ownerEmail = ownerPair?.second.orEmpty(),
                        description = rc.description ?: rc.descriptionHeading.orEmpty(),
                        courseState = rc.courseState ?: "ACTIVE",
                        bannerColorPreset = preset,
                        enrollmentCode = rc.enrollmentCode.orEmpty(),
                        alternateLink = rc.alternateLink.orEmpty(),
                        isPinned = existing?.isPinned ?: (index < 2),
                        isDownloadedOffline = existing?.isDownloadedOffline ?: true,
                        lastSyncedAt = System.currentTimeMillis()
                    )

                    // Topics map
                    val topicMap = mutableMapOf<String, String>()
                    try {
                        val topicsResp = apiService.listTopics(rc.id, authHeader)
                        topicsResp.body()?.topics.orEmpty().forEach { topic ->
                            topicMap[topic.topicId] = topic.name
                        }
                    } catch (_: Exception) {}

                    // Announcements
                    try {
                        val annResp = apiService.listAnnouncements(rc.id, authHeader)
                        annResp.body()?.announcements.orEmpty().forEach { ra ->
                            val author = ra.creatorUserId?.let { teachersMap[it] } ?: ownerPair
                            val cTime = parseIsoTime(ra.creationTime)
                            val uTime = parseIsoTime(ra.updateTime, cTime)
                            newAnnouncements += AnnouncementEntity(
                                id = ra.id,
                                courseId = rc.id,
                                authorName = author?.first ?: "Course Instructor",
                                authorEmail = author?.second.orEmpty(),
                                text = ra.text.orEmpty(),
                                creationTime = cTime,
                                updateTime = uTime,
                                alternateLink = ra.alternateLink.orEmpty()
                            )
                            newMaterials += extractMaterials(
                                wrappers = ra.materials.orEmpty(),
                                courseId = rc.id,
                                parentType = "ANNOUNCEMENT",
                                parentId = ra.id
                            )
                        }
                    } catch (_: Exception) {}

                    // Student submissions for entire course
                    val submissionsByWork = mutableMapOf<String, SubmissionEntity>()
                    try {
                        val subResp = apiService.listStudentSubmissions(
                            courseId = rc.id,
                            courseWorkId = "-",
                            authHeader = authHeader
                        )
                        subResp.body()?.studentSubmissions.orEmpty().forEach { rs ->
                            val localPending = existingSubs[rs.courseWorkId]
                            if (localPending != null && localPending.syncState.startsWith("PENDING")) {
                                submissionsByWork[rs.courseWorkId] = localPending
                            } else {
                                val attachmentTitles = rs.assignmentSubmission?.attachments.orEmpty().mapNotNull { w ->
                                    w.driveFile?.driveFileDetail?.title
                                        ?: w.link?.title
                                        ?: w.link?.url
                                        ?: w.youtubeVideo?.title
                                        ?: w.form?.title
                                }
                                val answerText = rs.shortAnswerSubmission?.answer
                                    ?: localPending?.studentResponseText.orEmpty()

                                val subEntity = SubmissionEntity(
                                    id = rs.id,
                                    courseId = rc.id,
                                    courseWorkId = rs.courseWorkId,
                                    userId = rs.userId ?: "student_me",
                                    state = rs.state ?: "NEW",
                                    draftGrade = rs.draftGrade,
                                    assignedGrade = rs.assignedGrade,
                                    studentResponseText = answerText,
                                    attachmentsJson = JSONArray(attachmentTitles).toString(),
                                    privateCommentsJson = localPending?.privateCommentsJson ?: "[]",
                                    lastModified = System.currentTimeMillis(),
                                    syncState = "SYNCED"
                                )
                                submissionsByWork[rs.courseWorkId] = subEntity
                                newSubmissions += subEntity
                            }
                        }
                    } catch (_: Exception) {}

                    // Coursework (Assignments)
                    try {
                        val cwResp = apiService.listCourseWork(rc.id, authHeader)
                        cwResp.body()?.courseWork.orEmpty().forEach { cw ->
                            val sub = submissionsByWork[cw.id]
                            val dueEpoch = combineRemoteDateTime(cw.dueDate, cw.dueTime)
                            val now = System.currentTimeMillis()
                            val derivedStatus = when {
                                sub?.assignedGrade != null || sub?.state == "RETURNED" -> "GRADED"
                                sub?.state == "TURNED_IN" -> "TURNED_IN"
                                dueEpoch != null && dueEpoch < now -> "MISSING"
                                else -> "ASSIGNED"
                            }

                            newAssignments += AssignmentEntity(
                                id = cw.id,
                                courseId = rc.id,
                                title = cw.title,
                                description = cw.description.orEmpty(),
                                topic = cw.topicId?.let { topicMap[it] } ?: "Coursework",
                                state = cw.state ?: "PUBLISHED",
                                dueDate = dueEpoch,
                                dueTimeString = formatTimeOfDay(cw.dueTime),
                                maxPoints = cw.maxPoints ?: 100.0,
                                workType = cw.workType ?: "ASSIGNMENT",
                                creationTime = parseIsoTime(cw.creationTime),
                                updateTime = parseIsoTime(cw.updateTime),
                                submissionStatus = derivedStatus,
                                isSavedOffline = true
                            )

                            newMaterials += extractMaterials(
                                wrappers = cw.materials.orEmpty(),
                                courseId = rc.id,
                                parentType = "ASSIGNMENT",
                                parentId = cw.id
                            )
                        }
                    } catch (_: Exception) {}

                    // CourseWork Materials
                    try {
                        val matResp = apiService.listCourseWorkMaterials(rc.id, authHeader)
                        matResp.body()?.courseWorkMaterials.orEmpty().forEach { cwm ->
                            newMaterials += extractMaterials(
                                wrappers = cwm.materials.orEmpty(),
                                courseId = rc.id,
                                parentType = "SYLLABUS",
                                parentId = cwm.id,
                                prefixTitle = cwm.title,
                                extraDescription = cwm.description.orEmpty()
                            )
                        }
                    } catch (_: Exception) {}
                }

                courseDao.insertCourses(newCourses)
                if (newAnnouncements.isNotEmpty()) announcementDao.insertAnnouncements(newAnnouncements)
                if (newAssignments.isNotEmpty()) assignmentDao.insertAssignments(newAssignments)
                if (newMaterials.isNotEmpty()) materialDao.insertMaterials(newMaterials)
                if (newSubmissions.isNotEmpty()) submissionDao.insertSubmissions(newSubmissions)

                accountStore.updateLastSynced()
                _syncMessage.value =
                    "Synced ${newCourses.size} classes & ${newAssignments.size} assignments from Google Classroom"
            } catch (e: Exception) {
                _syncMessage.value = "Classroom sync error: ${e.localizedMessage}"
            } finally {
                _isSyncing.value = false
            }
        }

    suspend fun saveSubmissionDraft(
        courseId: String,
        courseWorkId: String,
        responseText: String,
        attachments: List<String>
    ) = withContext(Dispatchers.IO) {
        val existing = submissionDao.getSubmissionForAssignmentDirect(courseWorkId)
        val submissionId = existing?.id ?: "sub_${courseWorkId}_student_me"
        val attachmentsJson = JSONArray(attachments).toString()
        val isOnline = networkMonitor.isOnline.value
        val hasToken = !accountState.value.accessToken.isNullOrBlank()

        val updated = (existing ?: SubmissionEntity(
            id = submissionId,
            courseId = courseId,
            courseWorkId = courseWorkId
        )).copy(
            studentResponseText = responseText,
            attachmentsJson = attachmentsJson,
            lastModified = System.currentTimeMillis(),
            syncState = if (isOnline && hasToken) "SYNCED" else "PENDING_DRAFT",
            queuedAt = if (isOnline && hasToken) null else System.currentTimeMillis()
        )

        submissionDao.insertSubmission(updated)

        if (!isOnline || !hasToken) {
            val queueItem = SyncQueueEntity(
                actionType = "SAVE_DRAFT",
                courseId = courseId,
                courseWorkId = courseWorkId,
                submissionId = submissionId,
                description = "Draft response updated",
                payloadJson = JSONObject().apply {
                    put("text", responseText)
                    put("attachments", JSONArray(attachments))
                }.toString()
            )
            syncQueueDao.insertQueueItem(queueItem)
            _syncMessage.value = "Draft saved locally (queued for sync)"
        } else {
            _syncMessage.value = "Draft saved & synced"
        }
    }

    suspend fun turnInAssignment(
        courseId: String,
        courseWorkId: String,
        responseText: String,
        attachments: List<String>
    ) = withContext(Dispatchers.IO) {
        val existing = submissionDao.getSubmissionForAssignmentDirect(courseWorkId)
        val submissionId = existing?.id ?: "sub_${courseWorkId}_student_me"
        val isOnline = networkMonitor.isOnline.value
        val token = accountState.value.accessToken
        val hasToken = !token.isNullOrBlank()

        val attachmentsJson = JSONArray(attachments).toString()
        val updated = (existing ?: SubmissionEntity(
            id = submissionId,
            courseId = courseId,
            courseWorkId = courseWorkId
        )).copy(
            state = "TURNED_IN",
            studentResponseText = responseText,
            attachmentsJson = attachmentsJson,
            lastModified = System.currentTimeMillis(),
            syncState = if (isOnline && hasToken) "SYNCED" else "PENDING_SUBMIT",
            queuedAt = if (isOnline && hasToken) null else System.currentTimeMillis()
        )

        submissionDao.insertSubmission(updated)
        assignmentDao.updateAssignmentStatus(courseWorkId, "TURNED_IN")

        if (!isOnline || !hasToken) {
            val queueItem = SyncQueueEntity(
                actionType = "SUBMIT_ASSIGNMENT",
                courseId = courseId,
                courseWorkId = courseWorkId,
                submissionId = submissionId,
                description = "Turn in assignment",
                payloadJson = JSONObject().apply {
                    put("text", responseText)
                    put("attachments", JSONArray(attachments))
                }.toString()
            )
            syncQueueDao.insertQueueItem(queueItem)
            _syncMessage.value = if (!isOnline) {
                "Turned in offline. Will auto-sync when online."
            } else {
                "Turned in locally. Connect Google Classroom to sync."
            }
        } else {
            try {
                val resp = apiService.turnInSubmission(courseId, courseWorkId, submissionId, "Bearer $token")
                if (resp.isSuccessful) {
                    _syncMessage.value = "Assignment turned in to Google Classroom!"
                } else {
                    throw IllegalStateException("HTTP ${resp.code()}")
                }
            } catch (e: Exception) {
                val queueItem = SyncQueueEntity(
                    actionType = "SUBMIT_ASSIGNMENT",
                    courseId = courseId,
                    courseWorkId = courseWorkId,
                    submissionId = submissionId,
                    description = "Turn in assignment",
                    lastError = e.localizedMessage
                )
                syncQueueDao.insertQueueItem(queueItem)
                _syncMessage.value = "Turn-in queued for retry (${e.localizedMessage})"
            }
        }
    }

    suspend fun unsubmitAssignment(
        courseId: String,
        courseWorkId: String
    ) = withContext(Dispatchers.IO) {
        val existing = submissionDao.getSubmissionForAssignmentDirect(courseWorkId) ?: return@withContext
        val submissionId = existing.id
        val isOnline = networkMonitor.isOnline.value
        val token = accountState.value.accessToken
        val hasToken = !token.isNullOrBlank()

        val updated = existing.copy(
            state = "RECLAIMED_BY_STUDENT",
            syncState = if (isOnline && hasToken) "SYNCED" else "PENDING_UNSUBMIT",
            lastModified = System.currentTimeMillis(),
            queuedAt = if (isOnline && hasToken) null else System.currentTimeMillis()
        )

        submissionDao.insertSubmission(updated)
        assignmentDao.updateAssignmentStatus(courseWorkId, "ASSIGNED")

        if (!isOnline || !hasToken) {
            val queueItem = SyncQueueEntity(
                actionType = "UNSUBMIT_ASSIGNMENT",
                courseId = courseId,
                courseWorkId = courseWorkId,
                submissionId = submissionId,
                description = "Unsubmit assignment"
            )
            syncQueueDao.insertQueueItem(queueItem)
            _syncMessage.value = "Unsubmitted offline (queued for sync)"
        } else {
            try {
                val resp = apiService.reclaimSubmission(courseId, courseWorkId, submissionId, "Bearer $token")
                if (resp.isSuccessful) {
                    _syncMessage.value = "Assignment unsubmitted in Google Classroom"
                } else {
                    throw IllegalStateException("HTTP ${resp.code()}")
                }
            } catch (e: Exception) {
                val queueItem = SyncQueueEntity(
                    actionType = "UNSUBMIT_ASSIGNMENT",
                    courseId = courseId,
                    courseWorkId = courseWorkId,
                    submissionId = submissionId,
                    description = "Unsubmit assignment",
                    lastError = e.localizedMessage
                )
                syncQueueDao.insertQueueItem(queueItem)
                _syncMessage.value = "Unsubmit queued for sync"
            }
        }
    }

    suspend fun addPrivateComment(
        courseWorkId: String,
        commentText: String
    ) = withContext(Dispatchers.IO) {
        val assignment = assignmentDao.getAssignmentDirect(courseWorkId)
        val existing = submissionDao.getSubmissionForAssignmentDirect(courseWorkId)
            ?: if (assignment != null) {
                SubmissionEntity(
                    id = "sub_${courseWorkId}_student_me",
                    courseId = assignment.courseId,
                    courseWorkId = courseWorkId
                )
            } else return@withContext

        val currentArray = try {
            JSONArray(existing.privateCommentsJson)
        } catch (_: Exception) {
            JSONArray()
        }

        val authorLabel = accountState.value.displayName.ifBlank { "You (Student)" }
        val commentObj = JSONObject().apply {
            put("id", UUID.randomUUID().toString())
            put("author", authorLabel)
            put("text", commentText)
            put("timestamp", System.currentTimeMillis())
        }
        currentArray.put(commentObj)

        val updated = existing.copy(
            privateCommentsJson = currentArray.toString(),
            lastModified = System.currentTimeMillis()
        )
        submissionDao.insertSubmission(updated)

        if (!networkMonitor.isOnline.value) {
            val queueItem = SyncQueueEntity(
                actionType = "POST_PRIVATE_COMMENT",
                courseId = existing.courseId,
                courseWorkId = courseWorkId,
                submissionId = existing.id,
                description = "Private note: ${commentText.take(24)}",
                payloadJson = commentObj.toString()
            )
            syncQueueDao.insertQueueItem(queueItem)
            _syncMessage.value = "Note saved offline (queued)"
        } else {
            _syncMessage.value = "Private note saved"
        }
    }

    suspend fun processPendingSyncQueue() = withContext(Dispatchers.IO) {
        if (_isSyncing.value) return@withContext
        if (!networkMonitor.isOnline.value) return@withContext

        val pending = syncQueueDao.getPendingItems()
        if (pending.isEmpty()) return@withContext

        _isSyncing.value = true
        _syncMessage.value = "Syncing ${pending.size} pending item(s)..."

        try {
            val token = accountState.value.accessToken
            for (item in pending) {
                syncQueueDao.updateQueueItem(item.copy(status = "SYNCING"))

                if (!token.isNullOrBlank()) {
                    when (item.actionType) {
                        "SUBMIT_ASSIGNMENT" -> {
                            val resp = apiService.turnInSubmission(
                                item.courseId,
                                item.courseWorkId,
                                item.submissionId,
                                "Bearer $token"
                            )
                            if (!resp.isSuccessful) {
                                throw IllegalStateException("Turn-in HTTP ${resp.code()}")
                            }
                        }
                        "UNSUBMIT_ASSIGNMENT" -> {
                            val resp = apiService.reclaimSubmission(
                                item.courseId,
                                item.courseWorkId,
                                item.submissionId,
                                "Bearer $token"
                            )
                            if (!resp.isSuccessful) {
                                throw IllegalStateException("Reclaim HTTP ${resp.code()}")
                            }
                        }
                    }
                } else {
                    kotlinx.coroutines.delay(450)
                }

                val sub = submissionDao.getSubmissionById(item.submissionId)
                if (sub != null) {
                    submissionDao.updateSubmission(
                        sub.copy(
                            syncState = "SYNCED",
                            queuedAt = null,
                            lastModified = System.currentTimeMillis()
                        )
                    )
                }

                syncQueueDao.updateQueueItem(item.copy(status = "COMPLETED"))
            }

            syncQueueDao.clearCompleted()
            _syncMessage.value = "All pending changes synced!"
        } catch (e: Exception) {
            _syncMessage.value = "Sync paused: ${e.localizedMessage}"
        } finally {
            _isSyncing.value = false
        }
    }

    suspend fun manualSyncNow() = withContext(Dispatchers.IO) {
        if (!networkMonitor.isOnline.value) {
            _syncMessage.value = "Device is offline. Connect to network to sync."
            return@withContext
        }
        processPendingSyncQueue()

        val token = accountState.value.accessToken
        if (!token.isNullOrBlank()) {
            syncFromGoogleClassroom(token)
        } else {
            val allCourses = courseDao.getAllCourses().first()
            val now = System.currentTimeMillis()
            courseDao.insertCourses(allCourses.map { it.copy(lastSyncedAt = now) })
            _syncMessage.value = "Offline cache verified (connect Google Classroom to sync live classes)"
        }
    }

    fun clearSyncMessage() {
        _syncMessage.value = null
    }

    fun notifyMessage(msg: String) {
        _syncMessage.value = msg
    }

    private fun extractMaterials(
        wrappers: List<RemoteMaterialWrapper>,
        courseId: String,
        parentType: String,
        parentId: String,
        prefixTitle: String? = null,
        extraDescription: String = ""
    ): List<CourseMaterialEntity> {
        val result = mutableListOf<CourseMaterialEntity>()
        wrappers.forEachIndexed { idx, wrapper ->
            when {
                wrapper.driveFile?.driveFileDetail != null -> {
                    val d = wrapper.driveFile.driveFileDetail
                    val title = d.title ?: prefixTitle ?: "Drive Document"
                    val url = d.alternateLink.orEmpty()
                    val fileType = inferFileType(title)
                    result += CourseMaterialEntity(
                        id = "mat_${parentId}_drive_${d.id ?: idx}",
                        courseId = courseId,
                        parentType = parentType,
                        parentId = parentId,
                        title = title,
                        fileType = fileType,
                        fileSize = "Google Drive",
                        url = url,
                        isCachedLocally = true,
                        cachedContent = buildString {
                            appendLine("# $title")
                            if (extraDescription.isNotBlank()) {
                                appendLine()
                                appendLine(extraDescription)
                            }
                            if (url.isNotBlank()) {
                                appendLine()
                                appendLine("Drive Link: $url")
                            }
                            appendLine()
                            appendLine("Synced from Google Classroom. Tap 'Open in Drive / Browser' below to view the full hosted file.")
                        }
                    )
                }
                wrapper.link != null -> {
                    val l = wrapper.link
                    val title = l.title?.takeIf { it.isNotBlank() } ?: l.url
                    result += CourseMaterialEntity(
                        id = "mat_${parentId}_link_$idx",
                        courseId = courseId,
                        parentType = parentType,
                        parentId = parentId,
                        title = title,
                        fileType = "LINK",
                        fileSize = "Web Link",
                        url = l.url,
                        isCachedLocally = true,
                        cachedContent = "# $title\n\nURL: ${l.url}\n\n${extraDescription}"
                    )
                }
                wrapper.youtubeVideo != null -> {
                    val y = wrapper.youtubeVideo
                    val title = y.title ?: "YouTube Video"
                    result += CourseMaterialEntity(
                        id = "mat_${parentId}_yt_${y.id ?: idx}",
                        courseId = courseId,
                        parentType = parentType,
                        parentId = parentId,
                        title = title,
                        fileType = "VIDEO",
                        fileSize = "YouTube",
                        url = y.alternateLink.orEmpty(),
                        isCachedLocally = true,
                        cachedContent = "# $title\n\nVideo Link: ${y.alternateLink.orEmpty()}\n\n$extraDescription"
                    )
                }
                wrapper.form != null -> {
                    val f = wrapper.form
                    val title = f.title ?: "Google Form"
                    result += CourseMaterialEntity(
                        id = "mat_${parentId}_form_$idx",
                        courseId = courseId,
                        parentType = parentType,
                        parentId = parentId,
                        title = title,
                        fileType = "LINK",
                        fileSize = "Google Form",
                        url = f.formUrl.orEmpty(),
                        isCachedLocally = true,
                        cachedContent = "# $title\n\nForm URL: ${f.formUrl.orEmpty()}\n\n$extraDescription"
                    )
                }
            }
        }
        return result
    }

    private fun inferFileType(title: String): String {
        val lower = title.lowercase(Locale.US)
        return when {
            lower.endsWith(".pdf") -> "PDF"
            lower.endsWith(".cpp") || lower.endsWith(".kt") || lower.endsWith(".py") || lower.endsWith(".java") -> "CODE"
            lower.endsWith(".ppt") || lower.endsWith(".pptx") -> "SLIDE"
            lower.endsWith(".xls") || lower.endsWith(".xlsx") || lower.endsWith(".csv") -> "SHEET"
            else -> "DOC"
        }
    }

    private fun parseIsoTime(iso: String?, fallback: Long = System.currentTimeMillis()): Long {
        if (iso.isNullOrBlank()) return fallback
        val patterns = listOf(
            "yyyy-MM-dd'T'HH:mm:ss.SSS'Z'",
            "yyyy-MM-dd'T'HH:mm:ss'Z'"
        )
        for (pattern in patterns) {
            try {
                val sdf = SimpleDateFormat(pattern, Locale.US).apply {
                    timeZone = TimeZone.getTimeZone("UTC")
                }
                val parsed = sdf.parse(iso)
                if (parsed != null) return parsed.time
            } catch (_: Exception) {}
        }
        return fallback
    }

    private fun combineRemoteDateTime(date: RemoteDate?, time: RemoteTimeOfDay?): Long? {
        val y = date?.year ?: return null
        val m = date.month ?: return null
        val d = date.day ?: return null
        val cal = Calendar.getInstance(TimeZone.getTimeZone("UTC")).apply {
            set(Calendar.YEAR, y)
            set(Calendar.MONTH, m - 1)
            set(Calendar.DAY_OF_MONTH, d)
            set(Calendar.HOUR_OF_DAY, time?.hours ?: 23)
            set(Calendar.MINUTE, time?.minutes ?: 59)
            set(Calendar.SECOND, 0)
            set(Calendar.MILLISECOND, 0)
        }
        return cal.timeInMillis
    }

    private fun formatTimeOfDay(time: RemoteTimeOfDay?): String? {
        if (time == null) return null
        val h = time.hours ?: return null
        val m = time.minutes ?: 0
        val amPm = if (h >= 12) "PM" else "AM"
        val hour12 = when {
            h == 0 -> 12
            h > 12 -> h - 12
            else -> h
        }
        return String.format(Locale.getDefault(), "%d:%02d %s", hour12, m, amPm)
    }

    private suspend fun seedInitialDataIfEmpty(force: Boolean = false) {
        if (!force) {
            val existing = courseDao.getAllCourses().first()
            if (existing.isNotEmpty()) return
        }

        val courses = listOf(
            CourseEntity(
                id = "crs_cs106b",
                name = "CS 106B: Programming Abstractions",
                section = "Section 01",
                room = "Gates B01",
                ownerName = "Prof. Keith Schwarz",
                ownerEmail = "keiths@stanford.edu",
                description = "Advanced data structures, recursive backtracking, graph algorithms, and algorithmic complexity in C++.",
                bannerColorPreset = "GREEN",
                enrollmentCode = "cs106b-aut26",
                isPinned = true,
                isDownloadedOffline = true
            ),
            CourseEntity(
                id = "crs_phys41",
                name = "PHYS 41: Mechanics & Oscillations",
                section = "Section 02",
                room = "Varian 108",
                ownerName = "Dr. Patricia Vance",
                ownerEmail = "pvance@university.edu",
                description = "Newtonian mechanics, conservation laws, rotational dynamics, harmonic motion, and wave mechanics.",
                bannerColorPreset = "BLUE",
                enrollmentCode = "phys41-f26",
                isPinned = true,
                isDownloadedOffline = true
            ),
            CourseEntity(
                id = "crs_lit145",
                name = "ENG 145: Modern World Literature",
                section = "Period 4",
                room = "Cubberley 210",
                ownerName = "Prof. Elena Rostova",
                ownerEmail = "erostova@academy.edu",
                description = "Critical exploration of 20th and 21st-century global narratives and comparative essay writing.",
                bannerColorPreset = "ORANGE",
                enrollmentCode = "lit145-m26",
                isPinned = false,
                isDownloadedOffline = false
            ),
            CourseEntity(
                id = "crs_bio81",
                name = "BIO 81: Cell Biology & Genetics",
                section = "Section 01",
                room = "Gilbert 115",
                ownerName = "Dr. Marcus Thorne",
                ownerEmail = "mthorne@biology.edu",
                description = "Cellular respiration, Mendelian inheritance, chromosomal mapping, and molecular genetics.",
                bannerColorPreset = "PURPLE",
                enrollmentCode = "bio81-fall",
                isPinned = false,
                isDownloadedOffline = true
            )
        )
        courseDao.insertCourses(courses)

        val now = System.currentTimeMillis()
        val announcements = listOf(
            AnnouncementEntity(
                id = "ann_1",
                courseId = "crs_cs106b",
                authorName = "Prof. Keith Schwarz",
                authorEmail = "keiths@stanford.edu",
                text = "Welcome to Week 4! Assignment 3 (Maze Runner & Recursive Backtracking) is now posted. Please check out the starter code and test base cases thoroughly.",
                creationTime = now - 86400000L * 2,
                updateTime = now - 86400000L * 2
            ),
            AnnouncementEntity(
                id = "ann_2",
                courseId = "crs_cs106b",
                authorName = "Prof. Keith Schwarz",
                authorEmail = "keiths@stanford.edu",
                text = "Midterm exam review slides are uploaded to class materials. One double-sided handwritten reference sheet is allowed.",
                creationTime = now - 86400000L * 5,
                updateTime = now - 86400000L * 5
            ),
            AnnouncementEntity(
                id = "ann_3",
                courseId = "crs_phys41",
                authorName = "Dr. Patricia Vance",
                authorEmail = "pvance@university.edu",
                text = "Lab Report 2 is due this Friday before midnight. Plot linear regressions for your pendulum period squared vs. length data.",
                creationTime = now - 86400000L * 1,
                updateTime = now - 86400000L * 1
            ),
            AnnouncementEntity(
                id = "ann_4",
                courseId = "crs_lit145",
                authorName = "Prof. Elena Rostova",
                authorEmail = "erostova@academy.edu",
                text = "Tomorrow's discussion focuses on Camus' 'The Stranger' Chapters 4-5. Bring two thesis ideas.",
                creationTime = now - 86400000L * 3,
                updateTime = now - 86400000L * 3
            )
        )
        announcementDao.insertAnnouncements(announcements)

        val assignments = listOf(
            AssignmentEntity(
                id = "asg_cs_maze",
                courseId = "crs_cs106b",
                title = "Assignment 3: Maze Runner & Backtracking",
                description = "Implement an algorithm to find a path out of a 2D labyrinth using recursive backtracking and Kruskal's maze generator.",
                topic = "Recursion & Backtracking",
                state = "PUBLISHED",
                dueDate = now + 86400000L * 2,
                dueTimeString = "11:59 PM",
                maxPoints = 100.0,
                workType = "ASSIGNMENT",
                submissionStatus = "ASSIGNED",
                isSavedOffline = true
            ),
            AssignmentEntity(
                id = "asg_cs_huffman",
                courseId = "crs_cs106b",
                title = "Assignment 4: Priority Queues & Huffman Encoding",
                description = "Construct a lossless file compression engine using Huffman prefix trees and priority queues.",
                topic = "Trees & Priority Queues",
                state = "PUBLISHED",
                dueDate = now + 86400000L * 7,
                dueTimeString = "11:59 PM",
                maxPoints = 100.0,
                workType = "ASSIGNMENT",
                submissionStatus = "ASSIGNED",
                isSavedOffline = true
            ),
            AssignmentEntity(
                id = "asg_phys_lab2",
                courseId = "crs_phys41",
                title = "Lab 2: Damped Harmonic Oscillators",
                description = "Submit your formal laboratory report exploring the damping factor gamma in viscous fluid oscillation.",
                topic = "Harmonic Motion",
                state = "PUBLISHED",
                dueDate = now + 86400000L * 3,
                dueTimeString = "5:00 PM",
                maxPoints = 50.0,
                workType = "ASSIGNMENT",
                submissionStatus = "ASSIGNED",
                isSavedOffline = true
            ),
            AssignmentEntity(
                id = "asg_lit_essay",
                courseId = "crs_lit145",
                title = "Comparative Essay: Existential Narratives",
                description = "Compose a 1,500-word comparative essay analyzing institutional absurdity in 20th-century European literature.",
                topic = "Unit 2: 20th Century Fiction",
                state = "PUBLISHED",
                dueDate = now + 86400000L * 1,
                dueTimeString = "11:59 PM",
                maxPoints = 100.0,
                workType = "ASSIGNMENT",
                submissionStatus = "ASSIGNED",
                isSavedOffline = true
            ),
            AssignmentEntity(
                id = "asg_bio_genetics",
                courseId = "crs_bio81",
                title = "Problem Set 4: Gene Mapping & Linkage",
                description = "Calculate recombination frequencies and determine centimorgan map distances from three-point testcross data.",
                topic = "Genetics & Inheritance",
                state = "PUBLISHED",
                dueDate = now + 86400000L * 4,
                dueTimeString = "11:59 PM",
                maxPoints = 75.0,
                workType = "ASSIGNMENT",
                submissionStatus = "ASSIGNED",
                isSavedOffline = true
            ),
            AssignmentEntity(
                id = "asg_bio_quiz2",
                courseId = "crs_bio81",
                title = "Quiz 2: Photosynthesis & Calvin Cycle",
                description = "Multiple choice & short response quiz evaluating comprehension of light-dependent reactions and carbon fixation.",
                topic = "Cellular Bioenergetics",
                state = "PUBLISHED",
                dueDate = now - 86400000L * 2,
                dueTimeString = "11:59 AM",
                maxPoints = 30.0,
                workType = "SHORT_ANSWER_QUESTION",
                submissionStatus = "GRADED",
                isSavedOffline = true
            )
        )
        assignmentDao.insertAssignments(assignments)

        val materials = listOf(
            CourseMaterialEntity(
                id = "mat_cs_spec",
                courseId = "crs_cs106b",
                parentType = "ASSIGNMENT",
                parentId = "asg_cs_maze",
                title = "Maze_Runner_Specification.pdf",
                fileType = "PDF",
                fileSize = "2.8 MB",
                isCachedLocally = true,
                cachedContent = "# CS 106B - Assignment 3: Maze Runner\n\n## Learning Goals\n1. Master recursive backtracking algorithms.\n2. Understand grid path-finding and state exploration.\n3. Generate random mazes using spanning trees."
            ),
            CourseMaterialEntity(
                id = "mat_cs_starter",
                courseId = "crs_cs106b",
                parentType = "ASSIGNMENT",
                parentId = "asg_cs_maze",
                title = "starter_code.cpp",
                fileType = "CODE",
                fileSize = "45 KB",
                isCachedLocally = true,
                cachedContent = "// CS 106B Maze Runner Starter\n#include \"grid.h\"\n#include \"vector.h\"\n\nVector<GridLocation> solveMaze(const Grid<bool>& maze) {\n    Vector<GridLocation> path;\n    return path;\n}"
            ),
            CourseMaterialEntity(
                id = "mat_phys_lab",
                courseId = "crs_phys41",
                parentType = "ASSIGNMENT",
                parentId = "asg_phys_lab2",
                title = "Lab_2_Harmonic_Motion_Manual.pdf",
                fileType = "PDF",
                fileSize = "3.1 MB",
                isCachedLocally = true,
                cachedContent = "# PHYS 41: Mechanics Laboratory\n## Experiment 2: Damped & Driven Harmonic Motion\n\nMeasure the oscillation decay envelope x(t) = A_0 * exp(-gamma * t) * cos(omega' * t + phi)."
            ),
            CourseMaterialEntity(
                id = "mat_cs_syllabus",
                courseId = "crs_cs106b",
                parentType = "SYLLABUS",
                parentId = "crs_cs106b",
                title = "CS106B_Autumn_Syllabus.pdf",
                fileType = "PDF",
                fileSize = "1.5 MB",
                isCachedLocally = true,
                cachedContent = "# CS 106B Course Syllabus\n- Instructor: Prof. Keith Schwarz\n- Lectures: Mon/Wed/Fri 1:30 - 2:20 PM"
            )
        )
        materialDao.insertMaterials(materials)

        val submissions = listOf(
            SubmissionEntity(
                id = "sub_asg_cs_maze_student_me",
                courseId = "crs_cs106b",
                courseWorkId = "asg_cs_maze",
                state = "NEW",
                studentResponseText = "Completed recursive backtracking search with visited set pruning.",
                attachmentsJson = JSONArray().apply {
                    put("maze_solution.cpp")
                    put("benchmark_report.txt")
                }.toString(),
                privateCommentsJson = JSONArray().apply {
                    put(JSONObject().apply {
                        put("id", "c1")
                        put("author", "Prof. Keith Schwarz")
                        put("text", "Remember to test edge cases where the entrance or exit has no open corridors.")
                        put("timestamp", now - 86400000L)
                    })
                }.toString(),
                syncState = "SYNCED"
            ),
            SubmissionEntity(
                id = "sub_asg_bio_quiz2_student_me",
                courseId = "crs_bio81",
                courseWorkId = "asg_bio_quiz2",
                state = "RETURNED",
                draftGrade = 28.5,
                assignedGrade = 28.5,
                studentResponseText = "Submitted online via classroom quiz form.",
                attachmentsJson = "[]",
                privateCommentsJson = JSONArray().apply {
                    put(JSONObject().apply {
                        put("id", "c2")
                        put("author", "Dr. Marcus Thorne")
                        put("text", "Excellent explanation on question 4 regarding non-cyclic photophosphorylation!")
                        put("timestamp", now - 43200000L)
                    })
                }.toString(),
                syncState = "SYNCED"
            )
        )
        submissionDao.insertSubmissions(submissions)
    }
}
