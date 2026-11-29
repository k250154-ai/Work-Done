package com.example

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Assignment
import androidx.compose.material.icons.filled.School
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.NavigationBarItemDefaults
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.lifecycle.viewmodel.compose.viewModel
import com.example.ui.ClassroomViewModel
import com.example.ui.components.ClassroomTopBar
import com.example.ui.components.OfflineBanner
import com.example.ui.dialogs.AccountSettingsDialog
import com.example.ui.dialogs.FilePreviewDialog
import com.example.ui.dialogs.SyncManagerDialog
import com.example.ui.screens.assignment_detail.AssignmentDetailScreen
import com.example.ui.screens.course_detail.CourseDetailScreen
import com.example.ui.screens.courses.CoursesScreen
import com.example.ui.screens.todo.TodoProgressScreen
import com.example.ui.theme.ClassroomPrimary
import com.example.ui.theme.MyApplicationTheme

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        setContent {
            MyApplicationTheme {
                ClassSyncApp()
            }
        }
    }
}

@Composable
fun ClassSyncApp(viewModel: ClassroomViewModel = viewModel()) {
    val courses by viewModel.courses.collectAsState()
    val allAssignments by viewModel.allAssignments.collectAsState()
    val submissions by viewModel.repository.allSubmissionsFlow.collectAsState(initial = emptyList())
    val pendingQueueCount by viewModel.pendingQueueCount.collectAsState()
    val syncQueueItems by viewModel.syncQueueItems.collectAsState()
    val isOnline by viewModel.isOnline.collectAsState()
    val isSimulatedOffline by viewModel.isSimulatedOffline.collectAsState()
    val isSyncing by viewModel.isSyncing.collectAsState()
    val syncMessage by viewModel.syncMessage.collectAsState()
    val googleToken by viewModel.googleToken.collectAsState()

    val selectedCourseId by viewModel.selectedCourseId.collectAsState()
    val selectedAssignmentId by viewModel.selectedAssignmentId.collectAsState()
    val previewMaterial by viewModel.previewMaterial.collectAsState()
    val showSyncDialog by viewModel.showSyncDialog.collectAsState()
    val showSettingsDialog by viewModel.showSettingsDialog.collectAsState()

    var selectedNavTab by remember { mutableIntStateOf(0) } // 0 = Classes, 1 = To-Do
    val snackbarHostState = remember { SnackbarHostState() }

    LaunchedEffect(syncMessage) {
        val msg = syncMessage
        if (msg != null) {
            snackbarHostState.showSnackbar(msg)
            viewModel.clearSyncMessage()
        }
    }

    // Handle Android system back button properly
    BackHandler(enabled = selectedAssignmentId != null || selectedCourseId != null) {
        if (selectedAssignmentId != null) {
            viewModel.selectAssignment(null)
        } else if (selectedCourseId != null) {
            viewModel.selectCourse(null)
        }
    }

    val currentCourse = courses.firstOrNull { it.id == selectedCourseId }
    val currentAssignment = allAssignments.firstOrNull { it.id == selectedAssignmentId }

    val topBarTitle = when {
        selectedAssignmentId != null -> currentAssignment?.title ?: "Assignment"
        selectedCourseId != null -> currentCourse?.name ?: "Course"
        selectedNavTab == 1 -> "To-Do & Progress"
        else -> "ClassSync"
    }

    val topBarSubtitle = when {
        selectedAssignmentId != null -> currentCourse?.name
        selectedCourseId != null -> currentCourse?.section
        else -> null
    }

    val canNavigateBack = selectedAssignmentId != null || selectedCourseId != null

    Scaffold(
        modifier = Modifier.fillMaxSize(),
        topBar = {
            ClassroomTopBar(
                title = topBarTitle,
                subtitle = topBarSubtitle,
                isOnline = isOnline,
                isSimulatedOffline = isSimulatedOffline,
                isSyncing = isSyncing,
                pendingQueueCount = pendingQueueCount,
                canNavigateBack = canNavigateBack,
                onNavigateBack = {
                    if (selectedAssignmentId != null) {
                        viewModel.selectAssignment(null)
                    } else if (selectedCourseId != null) {
                        viewModel.selectCourse(null)
                    }
                },
                onToggleOfflineMode = { viewModel.toggleSimulatedOffline() },
                onOpenSyncDialog = { viewModel.setShowSyncDialog(true) },
                onOpenSettingsDialog = { viewModel.setShowSettingsDialog(true) },
                onManualSync = { viewModel.manualSyncNow() }
            )
        },
        bottomBar = {
            if (!canNavigateBack) {
                NavigationBar(
                    modifier = Modifier.windowInsetsPadding(WindowInsets.navigationBars),
                    containerColor = MaterialTheme.colorScheme.surface
                ) {
                    NavigationBarItem(
                        selected = selectedNavTab == 0,
                        onClick = { selectedNavTab = 0 },
                        icon = { Icon(Icons.Default.School, contentDescription = "Classes") },
                        label = { Text("Classes", fontWeight = if (selectedNavTab == 0) FontWeight.Bold else FontWeight.Normal) },
                        colors = NavigationBarItemDefaults.colors(
                            indicatorColor = ClassroomPrimary.copy(alpha = 0.15f),
                            selectedIconColor = ClassroomPrimary,
                            selectedTextColor = ClassroomPrimary
                        ),
                        modifier = Modifier.testTag("nav_item_classes")
                    )
                    NavigationBarItem(
                        selected = selectedNavTab == 1,
                        onClick = { selectedNavTab = 1 },
                        icon = { Icon(Icons.Default.Assignment, contentDescription = "To-Do") },
                        label = { Text("To-Do", fontWeight = if (selectedNavTab == 1) FontWeight.Bold else FontWeight.Normal) },
                        colors = NavigationBarItemDefaults.colors(
                            indicatorColor = ClassroomPrimary.copy(alpha = 0.15f),
                            selectedIconColor = ClassroomPrimary,
                            selectedTextColor = ClassroomPrimary
                        ),
                        modifier = Modifier.testTag("nav_item_todo")
                    )
                }
            }
        },
        snackbarHost = { SnackbarHost(snackbarHostState) }
    ) { innerPadding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(innerPadding)
        ) {
            // Offline Notification Banner
            OfflineBanner(
                isOnline = isOnline,
                pendingQueueCount = pendingQueueCount,
                onGoOnline = { viewModel.toggleSimulatedOffline() }
            )

            // Screen content transition
            AnimatedContent(
                targetState = Triple(selectedAssignmentId, selectedCourseId, selectedNavTab),
                transitionSpec = { fadeIn() togetherWith fadeOut() },
                label = "ScreenTransition",
                modifier = Modifier.weight(1f)
            ) { (assignmentId, courseId, navTab) ->
                when {
                    assignmentId != null -> {
                        AssignmentDetailScreen(
                            assignmentId = assignmentId,
                            viewModel = viewModel
                        )
                    }
                    courseId != null -> {
                        CourseDetailScreen(
                            courseId = courseId,
                            viewModel = viewModel,
                            onSelectAssignment = { viewModel.selectAssignment(it) }
                        )
                    }
                    navTab == 1 -> {
                        TodoProgressScreen(
                            assignments = allAssignments,
                            courses = courses,
                            submissions = submissions,
                            pendingQueueCount = pendingQueueCount,
                            onSelectAssignment = { viewModel.selectAssignment(it) }
                        )
                    }
                    else -> {
                        CoursesScreen(
                            courses = courses,
                            allAssignments = allAssignments,
                            onSelectCourse = { viewModel.selectCourse(it) },
                            onTogglePinned = { cId, pinned -> viewModel.toggleCoursePinned(cId, pinned) },
                            onToggleOfflineDownload = { cId, downloaded -> viewModel.toggleCourseDownload(cId, downloaded) }
                        )
                    }
                }
            }
        }
    }

    // File Preview Dialog (for full offline reading)
    FilePreviewDialog(
        material = previewMaterial,
        onDismiss = { viewModel.openMaterialPreview(null) }
    )

    // Sync Manager Dialog
    SyncManagerDialog(
        isOpen = showSyncDialog,
        isOnline = isOnline,
        isSyncing = isSyncing,
        syncQueue = syncQueueItems,
        onManualSync = { viewModel.manualSyncNow() },
        onDismiss = { viewModel.setShowSyncDialog(false) }
    )

    // Account & Offline Settings Dialog
    AccountSettingsDialog(
        isOpen = showSettingsDialog,
        currentGoogleToken = googleToken,
        isSimulatedOffline = isSimulatedOffline,
        onSaveToken = { viewModel.setGoogleToken(it) },
        onToggleOfflineMode = { viewModel.toggleSimulatedOffline() },
        onDismiss = { viewModel.setShowSettingsDialog(false) }
    )
}
