package com.example

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.animation.slideOutVertically
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Assignment
import androidx.compose.material.icons.filled.AutoAwesome
import androidx.compose.material.icons.filled.MenuBook
import androidx.compose.material.icons.filled.School
import androidx.compose.material.icons.outlined.Assignment
import androidx.compose.material.icons.outlined.AutoAwesome
import androidx.compose.material.icons.outlined.MenuBook
import androidx.compose.material.icons.outlined.School
import androidx.compose.material3.HorizontalDivider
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
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import kotlinx.coroutines.launch
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.lifecycle.viewmodel.compose.viewModel
import com.example.ui.ClassroomViewModel
import com.example.ui.components.ClassroomTopBar
import com.example.ui.components.OfflineBanner
import com.example.ui.dialogs.AccountSettingsDialog
import com.example.ui.dialogs.FilePreviewDialog
import com.example.ui.dialogs.SyncManagerDialog
import com.example.ui.screens.assignment_detail.AssignmentDetailScreen
import com.example.ui.screens.assistant.StudyAssistantScreen
import com.example.ui.screens.assistant.StudyAssistantViewModel
import com.example.ui.screens.assistant.StudyDataSnapshot
import com.example.ui.screens.course_detail.CourseDetailScreen
import com.example.ui.screens.courses.CoursesScreen
import com.example.ui.screens.notebooklm.NotebookLmSyncScreen
import com.example.ui.screens.notebooklm.NotebookLmSyncViewModel
import com.example.ui.screens.todo.TodoProgressScreen
import com.example.ui.theme.MintSageContainer
import com.example.ui.theme.MintSagePrimary
import com.example.ui.theme.MyApplicationTheme
import com.example.util.configureAppCheck

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        configureAppCheck(this, intent)
        enableEdgeToEdge()
        setContent {
            MyApplicationTheme {
                ClassSyncApp()
            }
        }
    }
}

private data class NavDestinationState(
    val assignmentId: String?,
    val courseId: String?,
    val navTab: Int
) {
    val depth: Int
        get() = when {
            assignmentId != null -> 2
            courseId != null -> 1
            else -> 0
        }
}

@Composable
fun ClassSyncApp(
    viewModel: ClassroomViewModel = viewModel(),
    assistantViewModel: StudyAssistantViewModel = viewModel(),
    notebookLmSyncViewModel: NotebookLmSyncViewModel = viewModel()
) {
    val courses by viewModel.courses.collectAsState()
    val allAssignments by viewModel.allAssignments.collectAsState()
    val allAnnouncements by viewModel.allAnnouncements.collectAsState()
    val allMaterials by viewModel.allMaterials.collectAsState()
    val submissions by viewModel.allSubmissions.collectAsState()
    val pendingQueueCount by viewModel.pendingQueueCount.collectAsState()
    val isOnline by viewModel.isOnline.collectAsState()
    val isSimulatedOffline by viewModel.isSimulatedOffline.collectAsState()
    val isSyncing by viewModel.isSyncing.collectAsState()
    val syncMessage by viewModel.syncMessage.collectAsState()
    val accountState by viewModel.accountState.collectAsState()

    val assistantCourseScope by assistantViewModel.selectedCourseId.collectAsState()
    val assistantMessages by assistantViewModel.messages.collectAsState()
    val assistantUiState by assistantViewModel.uiState.collectAsState()

    val selectedCourseId by viewModel.selectedCourseId.collectAsState()
    val selectedAssignmentId by viewModel.selectedAssignmentId.collectAsState()
    val previewMaterial by viewModel.previewMaterial.collectAsState()
    val showSyncDialog by viewModel.showSyncDialog.collectAsState()
    val showSettingsDialog by viewModel.showSettingsDialog.collectAsState()

    var selectedNavTab by remember { mutableIntStateOf(0) }
    val snackbarHostState = remember { SnackbarHostState() }

    LaunchedEffect(courses, allAssignments, allAnnouncements, allMaterials, submissions) {
        assistantViewModel.updateSnapshot(
            StudyDataSnapshot(
                courses = courses,
                assignments = allAssignments,
                announcements = allAnnouncements,
                materials = allMaterials,
                submissions = submissions
            )
        )
    }

    LaunchedEffect(syncMessage) {
        val msg = syncMessage
        if (msg != null) {
            snackbarHostState.showSnackbar(msg)
            viewModel.clearSyncMessage()
        }
    }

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
        selectedNavTab == 2 -> "Study Assistant"
        selectedNavTab == 3 -> "NotebookLM Sync"
        else -> "ClassSync"
    }

    val topBarSubtitle = when {
        selectedAssignmentId != null -> currentCourse?.name
        selectedCourseId != null -> currentCourse?.section?.takeIf { it.isNotBlank() }
        selectedNavTab == 2 -> "Gemini AI • ${courses.size} classes"
        selectedNavTab == 3 -> "Mobile auto-sync for Hub"
        else -> null
    }

    val canNavigateBack = selectedAssignmentId != null || selectedCourseId != null

    Scaffold(
        modifier = Modifier.fillMaxSize(),
        containerColor = MaterialTheme.colorScheme.background,
        topBar = {
            ClassroomTopBar(
                title = topBarTitle,
                subtitle = topBarSubtitle,
                accountState = accountState,
                isOnline = isOnline,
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
                onOpenSyncDialog = { viewModel.setShowSyncDialog(true) },
                onOpenSettingsDialog = { viewModel.setShowSettingsDialog(true) },
                onManualSync = { viewModel.manualSyncNow() }
            )
        },
        bottomBar = {
            AnimatedVisibility(
                visible = !canNavigateBack,
                enter = slideInVertically { it } + fadeIn(),
                exit = slideOutVertically { it } + fadeOut()
            ) {
                Column {
                    HorizontalDivider(
                        thickness = 1.dp,
                        color = MaterialTheme.colorScheme.outlineVariant
                    )
                    NavigationBar(
                        modifier = Modifier.windowInsetsPadding(WindowInsets.navigationBars),
                        containerColor = MaterialTheme.colorScheme.surface,
                        tonalElevation = 0.dp
                    ) {
                        NavigationBarItem(
                            selected = selectedNavTab == 0,
                            onClick = { selectedNavTab = 0 },
                            icon = {
                                Icon(
                                    imageVector = if (selectedNavTab == 0) Icons.Filled.School else Icons.Outlined.School,
                                    contentDescription = "Classes"
                                )
                            },
                            label = {
                                Text(
                                    text = "Classes",
                                    fontWeight = if (selectedNavTab == 0) FontWeight.Bold else FontWeight.Medium
                                )
                            },
                            colors = NavigationBarItemDefaults.colors(
                                indicatorColor = MintSageContainer,
                                selectedIconColor = MintSagePrimary,
                                selectedTextColor = MintSagePrimary,
                                unselectedIconColor = MaterialTheme.colorScheme.onSurfaceVariant,
                                unselectedTextColor = MaterialTheme.colorScheme.onSurfaceVariant
                            ),
                            modifier = Modifier.testTag("nav_item_classes")
                        )
                        NavigationBarItem(
                            selected = selectedNavTab == 1,
                            onClick = { selectedNavTab = 1 },
                            icon = {
                                Icon(
                                    imageVector = if (selectedNavTab == 1) Icons.Filled.Assignment else Icons.Outlined.Assignment,
                                    contentDescription = "To-Do"
                                )
                            },
                            label = {
                                Text(
                                    text = "To-Do",
                                    fontWeight = if (selectedNavTab == 1) FontWeight.Bold else FontWeight.Medium
                                )
                            },
                            colors = NavigationBarItemDefaults.colors(
                                indicatorColor = MintSageContainer,
                                selectedIconColor = MintSagePrimary,
                                selectedTextColor = MintSagePrimary,
                                unselectedIconColor = MaterialTheme.colorScheme.onSurfaceVariant,
                                unselectedTextColor = MaterialTheme.colorScheme.onSurfaceVariant
                            ),
                            modifier = Modifier.testTag("nav_item_todo")
                        )
                        NavigationBarItem(
                            selected = selectedNavTab == 2,
                            onClick = { selectedNavTab = 2 },
                            icon = {
                                Icon(
                                    imageVector = if (selectedNavTab == 2) Icons.Filled.AutoAwesome else Icons.Outlined.AutoAwesome,
                                    contentDescription = "Study Assistant"
                                )
                            },
                            label = {
                                Text(
                                    text = "Assistant",
                                    fontWeight = if (selectedNavTab == 2) FontWeight.Bold else FontWeight.Medium
                                )
                            },
                            colors = NavigationBarItemDefaults.colors(
                                indicatorColor = MintSageContainer,
                                selectedIconColor = MintSagePrimary,
                                selectedTextColor = MintSagePrimary,
                                unselectedIconColor = MaterialTheme.colorScheme.onSurfaceVariant,
                                unselectedTextColor = MaterialTheme.colorScheme.onSurfaceVariant
                            ),
                            modifier = Modifier.testTag("nav_item_assistant")
                        )
                        NavigationBarItem(
                            selected = selectedNavTab == 3,
                            onClick = { selectedNavTab = 3 },
                            icon = {
                                Icon(
                                    imageVector = if (selectedNavTab == 3) Icons.Filled.MenuBook else Icons.Outlined.MenuBook,
                                    contentDescription = "NotebookLM Sync"
                                )
                            },
                            label = {
                                Text(
                                    text = "Notebook",
                                    fontWeight = if (selectedNavTab == 3) FontWeight.Bold else FontWeight.Medium
                                )
                            },
                            colors = NavigationBarItemDefaults.colors(
                                indicatorColor = MintSageContainer,
                                selectedIconColor = MintSagePrimary,
                                selectedTextColor = MintSagePrimary,
                                unselectedIconColor = MaterialTheme.colorScheme.onSurfaceVariant,
                                unselectedTextColor = MaterialTheme.colorScheme.onSurfaceVariant
                            ),
                            modifier = Modifier.testTag("nav_item_notebooklm")
                        )
                    }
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
            OfflineBanner(
                isOnline = isOnline,
                onGoOnline = { viewModel.toggleSimulatedOffline() }
            )

            AnimatedContent(
                targetState = NavDestinationState(selectedAssignmentId, selectedCourseId, selectedNavTab),
                transitionSpec = {
                    when {
                        targetState.depth > initialState.depth -> {
                            (slideInHorizontally(tween(260)) { it / 3 } +
                                fadeIn(tween(220)) +
                                scaleIn(initialScale = 0.97f, animationSpec = tween(260))) togetherWith
                                (slideOutHorizontally(tween(220)) { -it / 5 } + fadeOut(tween(170)))
                        }
                        targetState.depth < initialState.depth -> {
                            (slideInHorizontally(tween(260)) { -it / 4 } + fadeIn(tween(220))) togetherWith
                                (slideOutHorizontally(tween(220)) { it / 3 } + fadeOut(tween(170)))
                        }
                        else -> {
                            (fadeIn(tween(220)) + slideInVertically(tween(220)) { it / 28 }) togetherWith
                                fadeOut(tween(150))
                        }
                    }
                },
                label = "ScreenTransition",
                modifier = Modifier.weight(1f)
            ) { dest ->
                when {
                    dest.assignmentId != null -> {
                        AssignmentDetailScreen(
                            assignmentId = dest.assignmentId,
                            viewModel = viewModel
                        )
                    }
                    dest.courseId != null -> {
                        CourseDetailScreen(
                            courseId = dest.courseId,
                            viewModel = viewModel,
                            onSelectAssignment = { viewModel.selectAssignment(it) },
                            onOpenStudyAssistant = { cid ->
                                assistantViewModel.selectCourseScope(cid)
                                viewModel.selectAssignment(null)
                                viewModel.selectCourse(null)
                                selectedNavTab = 2
                            }
                        )
                    }
                    dest.navTab == 1 -> {
                        TodoProgressScreen(
                            assignments = allAssignments,
                            courses = courses,
                            submissions = submissions,
                            isSyncing = isSyncing,
                            onManualSync = { viewModel.manualSyncNow() },
                            onSelectAssignment = { viewModel.selectAssignment(it) }
                        )
                    }
                    dest.navTab == 2 -> {
                        StudyAssistantScreen(
                            courses = courses,
                            assignments = allAssignments,
                            announcements = allAnnouncements,
                            materials = allMaterials,
                            selectedCourseId = assistantCourseScope,
                            messages = assistantMessages,
                            uiState = assistantUiState,
                            isOnline = isOnline,
                            onSelectCourseScope = { assistantViewModel.selectCourseScope(it) },
                            onSendQuery = { assistantViewModel.sendQuery(it) },
                            onRetryQuery = { assistantViewModel.sendQuery(it, isRetry = true) },
                            onStopGenerating = { assistantViewModel.stopGenerating() },
                            onClearConversation = { assistantViewModel.clearConversation() },
                            onDismissError = { assistantViewModel.dismissError() }
                        )
                    }
                    dest.navTab == 3 -> {
                        val scope = rememberCoroutineScope()
                        NotebookLmSyncScreen(
                            viewModel = notebookLmSyncViewModel,
                            onShowMessage = { msg ->
                                scope.launch { snackbarHostState.showSnackbar(msg) }
                            }
                        )
                    }
                    else -> {
                        CoursesScreen(
                            courses = courses,
                            allAssignments = allAssignments,
                            accountState = accountState,
                            isSyncing = isSyncing,
                            onManualSync = { viewModel.manualSyncNow() },
                            onOpenAccountDialog = { viewModel.setShowSettingsDialog(true) },
                            onSelectCourse = { viewModel.selectCourse(it) },
                            onTogglePinned = { cId, pinned -> viewModel.toggleCoursePinned(cId, pinned) },
                            onToggleOfflineDownload = { cId, downloaded -> viewModel.toggleCourseDownload(cId, downloaded) },
                            onOpenTodoTab = { selectedNavTab = 1 }
                        )
                    }
                }
            }
        }
    }

    FilePreviewDialog(
        material = previewMaterial,
        onDismiss = { viewModel.openMaterialPreview(null) }
    )

    SyncManagerDialog(
        isOpen = showSyncDialog,
        isOnline = isOnline,
        isSyncing = isSyncing,
        onManualSync = { viewModel.manualSyncNow() },
        onDismiss = { viewModel.setShowSyncDialog(false) }
    )

    AccountSettingsDialog(
        isOpen = showSettingsDialog,
        accountState = accountState,
        isSimulatedOffline = isSimulatedOffline,
        isSyncing = isSyncing,
        onConnectToken = { token, email, name, avatar ->
            viewModel.connectWithGoogleToken(token, email, name, avatar)
        },
        onDisconnectAccount = { viewModel.disconnectGoogleAccount() },
        onManualSync = { viewModel.manualSyncNow() },
        onToggleOfflineMode = { viewModel.toggleSimulatedOffline() },
        onDismiss = { viewModel.setShowSettingsDialog(false) }
    )
}
