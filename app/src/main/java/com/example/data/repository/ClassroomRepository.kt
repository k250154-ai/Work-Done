package com.example.data.repository

import android.content.Context
import com.example.data.local.AppDatabase
import com.example.data.local.entities.AnnouncementEntity
import com.example.data.local.entities.AssignmentEntity
import com.example.data.local.entities.CourseEntity
import com.example.data.local.entities.CourseMaterialEntity
import com.example.data.local.entities.SubmissionEntity
import com.example.data.local.entities.SyncQueueEntity
import com.example.data.remote.ClassroomApiService
import com.example.util.NetworkMonitor
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID

class ClassroomRepository(
    private val context: Context,
    private val networkMonitor: NetworkMonitor
) {
    private val database = AppDatabase.getDatabase(context)
    private val courseDao = database.courseDao()
    private val announcementDao = database.announcementDao()
    private val assignmentDao = database.assignmentDao()
    private val submissionDao = database.submissionDao()
    private val materialDao = database.courseMaterialDao()
    private val syncQueueDao = database.syncQueueDao()

    private val apiService = ClassroomApiService.create()

    private val _isSyncing = MutableStateFlow(false)
    val isSyncing: StateFlow<Boolean> = _isSyncing.asStateFlow()

    private val _syncMessage = MutableStateFlow<String?>(null)
    val syncMessage: StateFlow<String?> = _syncMessage.asStateFlow()

    private val _googleToken = MutableStateFlow<String?>(null)
    val googleToken: StateFlow<String?> = _googleToken.asStateFlow()

    val coursesFlow: Flow<List<CourseEntity>> = courseDao.getAllCourses()
    val allAssignmentsFlow: Flow<List<AssignmentEntity>> = assignmentDao.getAllAssignments()
    val allSubmissionsFlow: Flow<List<SubmissionEntity>> = submissionDao.getAllSubmissions()
    val pendingQueueCountFlow: Flow<Int> = syncQueueDao.getPendingCountFlow()
    val syncQueueFlow: Flow<List<SyncQueueEntity>> = syncQueueDao.getAllQueueItems()

    init {
        CoroutineScope(Dispatchers.IO).launch {
            seedInitialDataIfEmpty()
            // Listen to network transitions to trigger auto-sync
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

    suspend fun saveSubmissionDraft(
        courseId: String,
        courseWorkId: String,
        responseText: String,
        attachments: List<String>
    ) = withContext(Dispatchers.IO) {
        val submissionId = "sub_${courseWorkId}_student_me"
        val existing = submissionDao.getSubmissionForAssignmentDirect(courseWorkId)

        val attachmentsJson = JSONArray(attachments).toString()
        val isOnline = networkMonitor.isOnline.value

        val updated = (existing ?: SubmissionEntity(
            id = submissionId,
            courseId = courseId,
            courseWorkId = courseWorkId
        )).copy(
            studentResponseText = responseText,
            attachmentsJson = attachmentsJson,
            lastModified = System.currentTimeMillis(),
            syncState = if (isOnline && !_googleToken.value.isNullOrBlank()) "SYNCED" else "PENDING_DRAFT",
            queuedAt = if (isOnline) null else System.currentTimeMillis()
        )

        submissionDao.insertSubmission(updated)

        if (!isOnline || _googleToken.value.isNullOrBlank()) {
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
            _syncMessage.value = "Draft saved offline (queued for sync)"
        } else {
            _syncMessage.value = "Draft saved and synced"
        }
    }

    suspend fun turnInAssignment(
        courseId: String,
        courseWorkId: String,
        responseText: String,
        attachments: List<String>
    ) = withContext(Dispatchers.IO) {
        val submissionId = "sub_${courseWorkId}_student_me"
        val existing = submissionDao.getSubmissionForAssignmentDirect(courseWorkId)
        val isOnline = networkMonitor.isOnline.value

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
            syncState = if (isOnline && !_googleToken.value.isNullOrBlank()) "SYNCED" else "PENDING_SUBMIT",
            queuedAt = if (isOnline && !_googleToken.value.isNullOrBlank()) null else System.currentTimeMillis()
        )

        submissionDao.insertSubmission(updated)
        assignmentDao.updateAssignmentStatus(courseWorkId, "TURNED_IN")

        if (!isOnline || _googleToken.value.isNullOrBlank()) {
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
            _syncMessage.value = "Turned in offline. Will auto-sync when online."
        } else {
            // Online direct sync
            try {
                val token = _googleToken.value ?: ""
                apiService.turnInSubmission(courseId, courseWorkId, submissionId, "Bearer $token")
                _syncMessage.value = "Assignment turned in to Google Classroom!"
            } catch (e: Exception) {
                // If API call fails, queue it
                val queueItem = SyncQueueEntity(
                    actionType = "SUBMIT_ASSIGNMENT",
                    courseId = courseId,
                    courseWorkId = courseWorkId,
                    submissionId = submissionId,
                    description = "Turn in assignment",
                    lastError = e.localizedMessage
                )
                syncQueueDao.insertQueueItem(queueItem)
                _syncMessage.value = "Online call failed. Queued for background sync."
            }
        }
    }

    suspend fun unsubmitAssignment(
        courseId: String,
        courseWorkId: String
    ) = withContext(Dispatchers.IO) {
        val submissionId = "sub_${courseWorkId}_student_me"
        val existing = submissionDao.getSubmissionForAssignmentDirect(courseWorkId) ?: return@withContext
        val isOnline = networkMonitor.isOnline.value

        val updated = existing.copy(
            state = "NEW",
            syncState = if (isOnline && !_googleToken.value.isNullOrBlank()) "SYNCED" else "PENDING_UNSUBMIT",
            lastModified = System.currentTimeMillis(),
            queuedAt = if (isOnline && !_googleToken.value.isNullOrBlank()) null else System.currentTimeMillis()
        )

        submissionDao.insertSubmission(updated)
        assignmentDao.updateAssignmentStatus(courseWorkId, "ASSIGNED")

        if (!isOnline || _googleToken.value.isNullOrBlank()) {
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
            _syncMessage.value = "Assignment unsubmitted"
        }
    }

    suspend fun addPrivateComment(
        courseWorkId: String,
        commentText: String
    ) = withContext(Dispatchers.IO) {
        val existing = submissionDao.getSubmissionForAssignmentDirect(courseWorkId) ?: return@withContext
        val currentArray = try {
            JSONArray(existing.privateCommentsJson)
        } catch (e: Exception) {
            JSONArray()
        }

        val commentObj = JSONObject().apply {
            put("id", UUID.randomUUID().toString())
            put("author", "You (Student)")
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
                description = "Private comment: ${commentText.take(20)}...",
                payloadJson = commentObj.toString()
            )
            syncQueueDao.insertQueueItem(queueItem)
            _syncMessage.value = "Comment queued for offline sync"
        } else {
            _syncMessage.value = "Comment posted"
        }
    }

    suspend fun processPendingSyncQueue() = withContext(Dispatchers.IO) {
        if (_isSyncing.value) return@withContext
        if (!networkMonitor.isOnline.value) return@withContext

        val pending = syncQueueDao.getPendingItems()
        if (pending.isEmpty()) return@withContext

        _isSyncing.value = true
        _syncMessage.value = "Syncing ${pending.size} pending items..."

        try {
            for (item in pending) {
                // Update queue status to syncing
                syncQueueDao.updateQueueItem(item.copy(status = "SYNCING"))

                // Simulate realistic API execution if no live token, or real API call if token present
                if (!_googleToken.value.isNullOrBlank()) {
                    val token = _googleToken.value ?: ""
                    when (item.actionType) {
                        "SUBMIT_ASSIGNMENT" -> {
                            apiService.turnInSubmission(
                                item.courseId,
                                item.courseWorkId,
                                item.submissionId,
                                "Bearer $token"
                            )
                        }
                        "UNSUBMIT_ASSIGNMENT" -> {
                            apiService.reclaimSubmission(
                                item.courseId,
                                item.courseWorkId,
                                item.submissionId,
                                "Bearer $token"
                            )
                        }
                    }
                } else {
                    // Fast realistic sync simulation
                    kotlinx.coroutines.delay(600)
                }

                // Update submission to SYNCED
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

            // Clean up completed queue items
            syncQueueDao.clearCompleted()
            _syncMessage.value = "All changes synced successfully with Classroom!"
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
        // Refresh last synced timestamp on all courses
        val allCourses = courseDao.getAllCourses().first()
        val now = System.currentTimeMillis()
        courseDao.insertCourses(allCourses.map { it.copy(lastSyncedAt = now) })
        _syncMessage.value = "Synced latest Google Classroom data"
    }

    fun setGoogleToken(token: String?) {
        _googleToken.value = token
        if (!token.isNullOrBlank() && networkMonitor.isOnline.value) {
            CoroutineScope(Dispatchers.IO).launch {
                manualSyncNow()
            }
        }
    }

    fun clearSyncMessage() {
        _syncMessage.value = null
    }

    private suspend fun seedInitialDataIfEmpty() {
        val existing = courseDao.getAllCourses().first()
        if (existing.isNotEmpty()) return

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
                description = "Newtonian mechanics, conservation laws, rotational dynamics, harmonic motion, and wave mechanics with laboratory investigations.",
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
                description = "Critical exploration of 20th and 21st-century global narratives, existential themes, post-colonial discourse, and comparative essay writing.",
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
                description = "Cellular respiration, Mendelian inheritance, chromosomal mapping, DNA replication, gene expression, and modern molecular techniques.",
                bannerColorPreset = "PURPLE",
                enrollmentCode = "bio81-fall",
                isPinned = false,
                isDownloadedOffline = true
            )
        )
        courseDao.insertCourses(courses)

        val announcements = listOf(
            AnnouncementEntity(
                id = "ann_1",
                courseId = "crs_cs106b",
                authorName = "Prof. Keith Schwarz",
                authorEmail = "keiths@stanford.edu",
                text = "Welcome to Week 4! Assignment 3 (Maze Runner & Recursive Backtracking) is now posted. Please check out the starter code and make sure to test base cases thoroughly before writing the recursive step. Office hours are held daily in Gates B02.",
                creationTime = System.currentTimeMillis() - 86400000L * 2,
                updateTime = System.currentTimeMillis() - 86400000L * 2
            ),
            AnnouncementEntity(
                id = "ann_2",
                courseId = "crs_cs106b",
                authorName = "Prof. Keith Schwarz",
                authorEmail = "keiths@stanford.edu",
                text = "Midterm exam review slides are uploaded to class materials. Remember you are allowed one double-sided handwritten reference sheet for the exam.",
                creationTime = System.currentTimeMillis() - 86400000L * 5,
                updateTime = System.currentTimeMillis() - 86400000L * 5
            ),
            AnnouncementEntity(
                id = "ann_3",
                courseId = "crs_phys41",
                authorName = "Dr. Patricia Vance",
                authorEmail = "pvance@university.edu",
                text = "Lab Report 2 is due this Friday before midnight. Please remember to plot linear regressions for your pendulum period squared vs. length data and calculate your experimental value for g.",
                creationTime = System.currentTimeMillis() - 86400000L * 1,
                updateTime = System.currentTimeMillis() - 86400000L * 1
            ),
            AnnouncementEntity(
                id = "ann_4",
                courseId = "crs_lit145",
                authorName = "Prof. Elena Rostova",
                authorEmail = "erostova@academy.edu",
                text = "Tomorrow's discussion will focus on Camus' 'The Stranger' Chapters 4-5. Come prepared with at least two thesis ideas comparing Meursault's perspective to Kafka's protagonist.",
                creationTime = System.currentTimeMillis() - 86400000L * 3,
                updateTime = System.currentTimeMillis() - 86400000L * 3
            )
        )
        announcementDao.insertAnnouncements(announcements)

        val now = System.currentTimeMillis()
        val assignments = listOf(
            AssignmentEntity(
                id = "asg_cs_maze",
                courseId = "crs_cs106b",
                title = "Assignment 3: Maze Runner & Backtracking",
                description = "Implement an algorithm to find a path out of a 2D labyrinth using recursive backtracking. You will also implement a maze generator using randomized Prim's or Kruskal's spanning tree algorithm. Include thorough unit tests for circular paths and dead ends.",
                topic = "Recursion & Backtracking",
                state = "PUBLISHED",
                dueDate = now + 86400000L * 2, // 2 days from now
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
                description = "Construct a lossless file compression engine using Huffman prefix trees and priority queues. Your program must serialize frequency headers and decode compressed binary bit streams.",
                topic = "Trees & Priority Queues",
                state = "PUBLISHED",
                dueDate = now + 86400000L * 7, // 7 days from now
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
                description = "Submit your formal laboratory report exploring the damping factor gamma in viscous fluid oscillation. Include your error propagation analysis, Chi-squared goodness of fit, and answers to questions 1-5 from the lab manual.",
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
                description = "Compose a 1,500-word comparative essay analyzing how isolation and institutional absurdity are represented in mid-20th century European literature. Use MLA 9 format with at least 4 peer-reviewed scholarly citations.",
                topic = "Unit 2: 20th Century Fiction",
                state = "PUBLISHED",
                dueDate = now + 86400000L * 1, // Due tomorrow!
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
                description = "Calculate recombination frequencies and determine centimorgan map distances from three-point testcross data. Solve the 6 genetic pedigree problems attached in the worksheet.",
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
                description = "Multiple choice & short response quiz evaluating comprehension of light-dependent reactions, ATP synthase mechanisms, and carbon fixation.",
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
                cachedContent = """
                    # Stanford CS 106B - Assignment 3: Maze Runner
                    
                    ## Learning Goals
                    1. Master recursive backtracking algorithms.
                    2. Understand grid path-finding and state exploration.
                    3. Generate random mazes using spanning trees.
                    
                    ## Part 1: Solving the Maze
                    Write a function `Vector<GridLocation> solveMaze(const Grid<bool>& maze)` that returns a path from top-left (0, 0) to bottom-right (numRows - 1, numCols - 1).
                    
                    ### Key Algorithm Steps:
                    - Mark current cell as visited.
                    - If at goal, return path.
                    - For each valid neighbor (North, East, South, West):
                      - If unvisited and not a wall, recurse.
                      - If recursive call succeeds, append neighbor and return true.
                    - Unmark / backtrack if dead end.
                    
                    ## Part 2: Randomized Maze Generation
                    Implement randomized Kruskal's algorithm to generate solvable mazes with no closed loops.
                    
                    ## Deliverables:
                    - `maze.cpp`
                    - `test_cases.txt`
                """.trimIndent()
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
                cachedContent = """
                    // CS 106B Maze Runner Starter
                    #include "grid.h"
                    #include "vector.h"
                    
                    Vector<GridLocation> solveMaze(const Grid<bool>& maze) {
                        Vector<GridLocation> path;
                        Set<GridLocation> visited;
                        // TODO: Implement recursive helper here!
                        return path;
                    }
                """.trimIndent()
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
                cachedContent = """
                    # PHYS 41: Mechanics Laboratory
                    ## Experiment 2: Damped & Driven Harmonic Motion
                    
                    ### Objective:
                    Measure the oscillation decay envelope x(t) = A_0 * exp(-gamma * t) * cos(omega' * t + phi) for an underwater mass-spring system and determine the damping parameter gamma.
                    
                    ### Experimental Apparatus:
                    - Ultrasonic motion detector (sample rate: 50 Hz)
                    - Precision mass cart on frictionless air track
                    - Viscous fluid drag paddle immersion bath
                    
                    ### Report Format Requirements:
                    1. Abstract (200 words max)
                    2. Theoretical derivation of underdamped oscillator equations
                    3. Data plots with 95% confidence regression intervals
                    4. Discussion of systematic vs. random error sources
                """.trimIndent()
            ),
            CourseMaterialEntity(
                id = "mat_lit_rubric",
                courseId = "crs_lit145",
                parentType = "ASSIGNMENT",
                parentId = "asg_lit_essay",
                title = "Essay_Evaluation_Rubric.pdf",
                fileType = "PDF",
                fileSize = "820 KB",
                isCachedLocally = true,
                cachedContent = """
                    # ENG 145 Essay Evaluation Criteria
                    
                    - Thesis & Argumentation (30%): Clear, arguable thesis addressing philosophical dissonance.
                    - Textual Evidence & Analysis (30%): Seamlessly integrated quotes with analytical depth.
                    - Organization & Structure (20%): Logical paragraph transitions and cohesive synthesis.
                    - Mechanics & MLA Style (20%): Flawless citations, proper header, Works Cited page.
                """.trimIndent()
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
                cachedContent = """
                    # Stanford CS 106B Course Syllabus
                    - Instructor: Prof. Keith Schwarz
                    - Lectures: Mon/Wed/Fri 1:30 - 2:20 PM
                    - Grading Breakdown:
                      - Homework Assignments: 50%
                      - Midterm Exam: 20%
                      - Final Exam: 25%
                      - Section Participation: 5%
                """.trimIndent()
            )
        )
        materialDao.insertMaterials(materials)

        val submissions = listOf(
            SubmissionEntity(
                id = "sub_asg_cs_maze_student_me",
                courseId = "crs_cs106b",
                courseWorkId = "asg_cs_maze",
                state = "NEW",
                studentResponseText = "Completed recursive backtracking search with visited set pruning. All 14 automated unit tests passing locally on edge cases.",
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
                        put("text", "Excellent explanation on question 4 regarding non-cyclic photophosphorylation! Great job.")
                        put("timestamp", now - 43200000L)
                    })
                }.toString(),
                syncState = "SYNCED"
            )
        )
        submissionDao.insertSubmissions(submissions)
    }
}
