package com.example.ui

import android.app.Application
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.example.data.local.entities.AnnouncementEntity
import com.example.data.local.entities.AssignmentEntity
import com.example.data.local.entities.CourseEntity
import com.example.data.local.entities.CourseMaterialEntity
import com.example.data.local.entities.SubmissionEntity
import com.example.data.local.entities.SyncQueueEntity
import com.example.data.preferences.GoogleAccountState
import com.example.data.repository.ClassroomRepository
import com.example.util.NetworkMonitor
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch

class ClassroomViewModel(application: Application) : AndroidViewModel(application) {
    val networkMonitor = NetworkMonitor(application)
    val repository = ClassroomRepository(application, networkMonitor)

    val isOnline: StateFlow<Boolean> = networkMonitor.isOnline
    val isSimulatedOffline: StateFlow<Boolean> = networkMonitor.simulatedOffline

    val accountState: StateFlow<GoogleAccountState> = repository.accountState

    val courses: StateFlow<List<CourseEntity>> = repository.coursesFlow
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), emptyList())

    val allAssignments: StateFlow<List<AssignmentEntity>> = repository.allAssignmentsFlow
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), emptyList())

    val pendingQueueCount: StateFlow<Int> = repository.pendingQueueCountFlow
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), 0)

    val syncQueueItems: StateFlow<List<SyncQueueEntity>> = repository.syncQueueFlow
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), emptyList())

    val isSyncing: StateFlow<Boolean> = repository.isSyncing
    val syncMessage: StateFlow<String?> = repository.syncMessage

    private val _selectedCourseId = MutableStateFlow<String?>(null)
    val selectedCourseId: StateFlow<String?> = _selectedCourseId.asStateFlow()

    private val _selectedAssignmentId = MutableStateFlow<String?>(null)
    val selectedAssignmentId: StateFlow<String?> = _selectedAssignmentId.asStateFlow()

    private val _previewMaterial = MutableStateFlow<CourseMaterialEntity?>(null)
    val previewMaterial: StateFlow<CourseMaterialEntity?> = _previewMaterial.asStateFlow()

    private val _showSyncDialog = MutableStateFlow(false)
    val showSyncDialog: StateFlow<Boolean> = _showSyncDialog.asStateFlow()

    private val _showSettingsDialog = MutableStateFlow(false)
    val showSettingsDialog: StateFlow<Boolean> = _showSettingsDialog.asStateFlow()

    fun selectCourse(courseId: String?) {
        _selectedCourseId.value = courseId
    }

    fun selectAssignment(assignmentId: String?) {
        _selectedAssignmentId.value = assignmentId
    }

    fun openMaterialPreview(material: CourseMaterialEntity?) {
        _previewMaterial.value = material
    }

    fun setShowSyncDialog(show: Boolean) {
        _showSyncDialog.value = show
    }

    fun setShowSettingsDialog(show: Boolean) {
        _showSettingsDialog.value = show
    }

    fun toggleSimulatedOffline() {
        networkMonitor.toggleSimulatedOffline()
    }

    fun manualSyncNow() {
        viewModelScope.launch {
            repository.manualSyncNow()
        }
    }

    fun toggleCoursePinned(courseId: String, currentPinned: Boolean) {
        viewModelScope.launch {
            repository.setCoursePinned(courseId, !currentPinned)
        }
    }

    fun toggleCourseDownload(courseId: String, currentDownloaded: Boolean) {
        viewModelScope.launch {
            repository.toggleCourseOfflineDownload(courseId, !currentDownloaded)
        }
    }

    fun saveDraft(courseId: String, courseWorkId: String, text: String, attachments: List<String>) {
        viewModelScope.launch {
            repository.saveSubmissionDraft(courseId, courseWorkId, text, attachments)
        }
    }

    fun turnIn(courseId: String, courseWorkId: String, text: String, attachments: List<String>) {
        viewModelScope.launch {
            repository.turnInAssignment(courseId, courseWorkId, text, attachments)
        }
    }

    fun unsubmit(courseId: String, courseWorkId: String) {
        viewModelScope.launch {
            repository.unsubmitAssignment(courseId, courseWorkId)
        }
    }

    fun addPrivateComment(courseWorkId: String, text: String) {
        viewModelScope.launch {
            repository.addPrivateComment(courseWorkId, text)
        }
    }

    fun connectWithGoogleToken(
        accessToken: String,
        fallbackEmail: String? = null,
        fallbackName: String? = null,
        fallbackAvatar: String? = null
    ) {
        viewModelScope.launch {
            repository.connectWithGoogleToken(
                accessToken = accessToken,
                fallbackEmail = fallbackEmail,
                fallbackName = fallbackName,
                fallbackAvatar = fallbackAvatar
            )
        }
    }

    fun disconnectGoogleAccount() {
        viewModelScope.launch {
            repository.disconnectGoogleAccount(restoreDemoPreview = true)
        }
    }

    fun notifyMessage(message: String) {
        repository.notifyMessage(message)
    }

    fun clearSyncMessage() {
        repository.clearSyncMessage()
    }

    fun getCourse(courseId: String): Flow<CourseEntity?> = repository.getCourse(courseId)
    fun getAnnouncements(courseId: String): Flow<List<AnnouncementEntity>> = repository.getAnnouncementsForCourse(courseId)
    fun getCourseAssignments(courseId: String): Flow<List<AssignmentEntity>> = repository.getAssignmentsForCourse(courseId)
    fun getAssignment(assignmentId: String): Flow<AssignmentEntity?> = repository.getAssignment(assignmentId)
    fun getSubmission(courseWorkId: String): Flow<SubmissionEntity?> = repository.getSubmissionForAssignment(courseWorkId)
    fun getMaterialsForParent(parentId: String): Flow<List<CourseMaterialEntity>> = repository.getMaterialsForParent(parentId)
    fun getMaterialsForCourse(courseId: String): Flow<List<CourseMaterialEntity>> = repository.getMaterialsForCourse(courseId)
}
