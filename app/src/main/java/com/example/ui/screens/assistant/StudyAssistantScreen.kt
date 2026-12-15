package com.example.ui.screens.assistant

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.Send
import androidx.compose.material.icons.filled.Assignment
import androidx.compose.material.icons.filled.AutoAwesome
import androidx.compose.material.icons.filled.Campaign
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.DeleteSweep
import androidx.compose.material.icons.filled.Description
import androidx.compose.material.icons.filled.ErrorOutline
import androidx.compose.material.icons.filled.FolderOpen
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Schedule
import androidx.compose.material.icons.filled.Stop
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FilterChipDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.minimumInteractiveComponentSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.example.data.local.entities.AnnouncementEntity
import com.example.data.local.entities.AssignmentEntity
import com.example.data.local.entities.CourseEntity
import com.example.data.local.entities.CourseMaterialEntity
import com.example.ui.components.pressScaleClickable
import com.example.ui.theme.AmberContainer
import com.example.ui.theme.AmberOnContainer
import com.example.ui.theme.AmberTertiary
import com.example.ui.theme.CoralContainer
import com.example.ui.theme.CoralError
import com.example.ui.theme.CoralOnContainer
import com.example.ui.theme.MintSageContainer
import com.example.ui.theme.MintSageOnContainer
import com.example.ui.theme.MintSageOnPrimary
import com.example.ui.theme.MintSagePrimary
import com.example.ui.theme.SkyContainer
import com.example.ui.theme.SkySecondary
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

private data class QuickPromptSpec(
    val tag: String,
    val title: String,
    val subtitle: String,
    val prompt: String,
    val icon: ImageVector,
    val tint: Color,
    val container: Color
)

@Composable
fun StudyAssistantScreen(
    courses: List<CourseEntity>,
    assignments: List<AssignmentEntity>,
    announcements: List<AnnouncementEntity>,
    materials: List<CourseMaterialEntity>,
    selectedCourseId: String?,
    messages: List<StudyChatMessage>,
    uiState: StudyUiState,
    isOnline: Boolean,
    onSelectCourseScope: (String?) -> Unit,
    onSendQuery: (String) -> Unit,
    onRetryQuery: (String) -> Unit,
    onStopGenerating: () -> Unit,
    onClearConversation: () -> Unit,
    onDismissError: () -> Unit,
    modifier: Modifier = Modifier
) {
    var inputText by rememberSaveable { mutableStateOf("") }
    val keyboardController = LocalSoftwareKeyboardController.current
    val listState = rememberLazyListState()
    val timeFormatter = remember { SimpleDateFormat("h:mm a", Locale.getDefault()) }

    val scopedAssignments = remember(assignments, selectedCourseId) {
        if (selectedCourseId == null) assignments else assignments.filter { it.courseId == selectedCourseId }
    }
    val scopedAnnouncements = remember(announcements, selectedCourseId) {
        if (selectedCourseId == null) announcements else announcements.filter { it.courseId == selectedCourseId }
    }
    val scopedCachedMaterials = remember(materials, selectedCourseId) {
        val byScope = if (selectedCourseId == null) materials else materials.filter { it.courseId == selectedCourseId }
        byScope.filter { it.isCachedLocally && it.cachedContent.isNotBlank() }
    }

    val isBusy = uiState is StudyUiState.Loading || uiState is StudyUiState.Streaming
    val streamTextLength = (uiState as? StudyUiState.Streaming)?.text?.length ?: 0

    LaunchedEffect(messages.size, uiState::class, streamTextLength) {
        val totalItems = messages.size + if (uiState != StudyUiState.Idle) 1 else 0
        if (totalItems > 0) {
            listState.animateScrollToItem(totalItems)
        }
    }

    fun submitPrompt(prompt: String) {
        val clean = prompt.trim()
        if (clean.isEmpty() || isBusy) return
        keyboardController?.hide()
        onSendQuery(clean)
        if (prompt == inputText) {
            inputText = ""
        }
    }

    val scopeDisplayName = remember(courses, selectedCourseId) {
        selectedCourseId?.let { id -> courses.firstOrNull { it.id == id }?.name } ?: "All Courses"
    }

    val quickPrompts = remember(scopeDisplayName, scopedCachedMaterials.size) {
        listOf(
            QuickPromptSpec(
                tag = "quick_prompt_assignments",
                title = "Query Assignments",
                subtitle = "Deadlines, overdue work & grades",
                prompt = "List my upcoming and overdue assignments in $scopeDisplayName sorted by due date, including points and what I should tackle first.",
                icon = Icons.Default.Assignment,
                tint = MintSagePrimary,
                container = MintSageContainer.copy(alpha = 0.35f)
            ),
            QuickPromptSpec(
                tag = "quick_prompt_announcements",
                title = "Summarize Announcements",
                subtitle = "Key instructor updates & reminders",
                prompt = "Summarize all recent course announcements in $scopeDisplayName into concise takeaways and action items.",
                icon = Icons.Default.Campaign,
                tint = SkySecondary,
                container = SkyContainer.copy(alpha = 0.7f)
            ),
            QuickPromptSpec(
                tag = "quick_prompt_materials",
                title = "Ask Offline Materials",
                subtitle = "${scopedCachedMaterials.size} cached docs, specs & notes",
                prompt = "Explain the key concepts, goals, and requirements covered in my cached offline materials for $scopeDisplayName.",
                icon = Icons.Default.FolderOpen,
                tint = AmberTertiary,
                container = AmberContainer.copy(alpha = 0.7f)
            ),
            QuickPromptSpec(
                tag = "quick_prompt_study_plan",
                title = "Build Study Plan",
                subtitle = "Prioritized checklist for this week",
                prompt = "Create a focused study plan for $scopeDisplayName combining my pending assignments, recent announcements, and cached course notes.",
                icon = Icons.Default.Schedule,
                tint = MintSagePrimary,
                container = MintSageContainer.copy(alpha = 0.25f)
            )
        )
    }

    Column(
        modifier = modifier
            .fillMaxSize()
            .background(MaterialTheme.colorScheme.background)
            .imePadding()
    ) {
        // Course scope selector + context status header
        Surface(
            color = MaterialTheme.colorScheme.surface,
            tonalElevation = 0.dp,
            modifier = Modifier.fillMaxWidth()
        ) {
            Column(modifier = Modifier.padding(top = 10.dp, bottom = 8.dp)) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 16.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Surface(
                        shape = RoundedCornerShape(12.dp),
                        color = MintSageContainer.copy(alpha = 0.32f),
                        border = BorderStroke(1.dp, MintSagePrimary.copy(alpha = 0.18f))
                    ) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            modifier = Modifier.padding(horizontal = 10.dp, vertical = 5.dp)
                        ) {
                            Icon(
                                imageVector = Icons.Default.AutoAwesome,
                                contentDescription = null,
                                tint = MintSagePrimary,
                                modifier = Modifier.size(14.dp)
                            )
                            Spacer(modifier = Modifier.width(6.dp))
                            Text(
                                text = "${scopedAssignments.size} tasks · ${scopedAnnouncements.size} posts · ${scopedCachedMaterials.size} cached files",
                                style = MaterialTheme.typography.labelSmall,
                                color = MintSageOnContainer,
                                fontWeight = FontWeight.SemiBold,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis
                            )
                        }
                    }

                    if (messages.isNotEmpty()) {
                        IconButton(
                            onClick = onClearConversation,
                            modifier = Modifier
                                .minimumInteractiveComponentSize()
                                .testTag("assistant_clear_button")
                        ) {
                            Icon(
                                imageVector = Icons.Default.DeleteSweep,
                                contentDescription = "Clear conversation",
                                tint = MaterialTheme.colorScheme.onSurfaceVariant,
                                modifier = Modifier.size(20.dp)
                            )
                        }
                    }
                }

                Spacer(modifier = Modifier.height(8.dp))

                LazyRow(
                    contentPadding = PaddingValues(horizontal = 16.dp),
                    horizontalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    item(key = "all_courses") {
                        val selected = selectedCourseId == null
                        FilterChip(
                            selected = selected,
                            onClick = { onSelectCourseScope(null) },
                            label = {
                                Text(
                                    text = "All Courses",
                                    fontWeight = if (selected) FontWeight.Bold else FontWeight.Medium
                                )
                            },
                            colors = FilterChipDefaults.filterChipColors(
                                selectedContainerColor = MintSageContainer,
                                selectedLabelColor = MintSageOnContainer
                            ),
                            modifier = Modifier.testTag("course_scope_chip_all")
                        )
                    }
                    items(courses, key = { it.id }) { course ->
                        val selected = selectedCourseId == course.id
                        val shortName = course.name.substringBefore(":").trim().ifBlank { course.name }
                        FilterChip(
                            selected = selected,
                            onClick = { onSelectCourseScope(course.id) },
                            label = {
                                Text(
                                    text = shortName,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                    fontWeight = if (selected) FontWeight.Bold else FontWeight.Medium
                                )
                            },
                            colors = FilterChipDefaults.filterChipColors(
                                selectedContainerColor = MintSageContainer,
                                selectedLabelColor = MintSageOnContainer
                            ),
                            modifier = Modifier.testTag("course_scope_chip_${course.id}")
                        )
                    }
                }
            }
        }

        HorizontalDivider(thickness = 1.dp, color = MaterialTheme.colorScheme.outlineVariant)

        AnimatedVisibility(
            visible = !isOnline,
            enter = expandVertically() + fadeIn(),
            exit = shrinkVertically() + fadeOut()
        ) {
            Surface(
                color = AmberContainer,
                border = BorderStroke(1.dp, AmberTertiary.copy(alpha = 0.25f)),
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 16.dp, vertical = 8.dp),
                shape = RoundedCornerShape(12.dp)
            ) {
                Text(
                    text = "Offline mode active — Gemini needs an internet connection, while your ${scopedCachedMaterials.size} offline materials stay readable in Classes.",
                    style = MaterialTheme.typography.bodySmall,
                    color = AmberOnContainer,
                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp)
                )
            }
        }

        // Main Chat / Starter Content
        LazyColumn(
            state = listState,
            modifier = Modifier
                .weight(1f)
                .fillMaxWidth(),
            contentPadding = PaddingValues(horizontal = 16.dp, vertical = 14.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            if (messages.isEmpty() && uiState == StudyUiState.Idle) {
                item(key = "welcome_hero") {
                    StudyWelcomeCard(
                        scopeLabel = scopeDisplayName,
                        quickPrompts = quickPrompts,
                        cachedMaterials = scopedCachedMaterials,
                        onSelectPrompt = { submitPrompt(it) }
                    )
                }
            }

            items(messages, key = { it.id }) { msg ->
                StudyMessageBubble(
                    message = msg,
                    timeText = timeFormatter.format(Date(msg.timestamp))
                )
            }

            when (uiState) {
                is StudyUiState.Loading -> {
                    item(key = "loading_bubble") {
                        StudyThinkingCard()
                    }
                }
                is StudyUiState.Streaming -> {
                    item(key = "streaming_bubble") {
                        StudyMessageBubble(
                            message = StudyChatMessage(
                                id = "streaming",
                                isUser = false,
                                text = uiState.text,
                                scopeLabel = scopeDisplayName
                            ),
                            timeText = "Generating...",
                            isStreaming = true
                        )
                    }
                }
                is StudyUiState.Error -> {
                    item(key = "error_bubble") {
                        StudyErrorCard(
                            message = uiState.message,
                            onRetry = { onRetryQuery(uiState.failedPrompt) },
                            onDismiss = onDismissError
                        )
                    }
                }
                StudyUiState.Idle -> Unit
            }
        }

        // Bottom Composer Area
        HorizontalDivider(thickness = 1.dp, color = MaterialTheme.colorScheme.outlineVariant)
        Surface(
            color = MaterialTheme.colorScheme.surface,
            tonalElevation = 2.dp,
            modifier = Modifier.fillMaxWidth()
        ) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 14.dp, vertical = 10.dp)
            ) {
                if (messages.isNotEmpty() && !isBusy) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .horizontalScroll(rememberScrollState())
                            .padding(bottom = 8.dp),
                        horizontalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        quickPrompts.forEach { qp ->
                            Surface(
                                shape = RoundedCornerShape(18.dp),
                                color = MaterialTheme.colorScheme.surfaceContainer,
                                border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                                modifier = Modifier
                                    .clip(RoundedCornerShape(18.dp))
                                    .pressScaleClickable { submitPrompt(qp.prompt) }
                                    .testTag("${qp.tag}_inline")
                            ) {
                                Row(
                                    verticalAlignment = Alignment.CenterVertically,
                                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 7.dp)
                                ) {
                                    Icon(
                                        imageVector = qp.icon,
                                        contentDescription = null,
                                        tint = qp.tint,
                                        modifier = Modifier.size(14.dp)
                                    )
                                    Spacer(modifier = Modifier.width(6.dp))
                                    Text(
                                        text = qp.title,
                                        style = MaterialTheme.typography.labelMedium,
                                        fontWeight = FontWeight.SemiBold,
                                        color = MaterialTheme.colorScheme.onSurface
                                    )
                                }
                            }
                        }
                    }
                }

                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.Bottom,
                    horizontalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    OutlinedTextField(
                        value = inputText,
                        onValueChange = { inputText = it },
                        placeholder = {
                            Text(
                                text = "Ask about deadlines, announcements, or notes...",
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis
                            )
                        },
                        maxLines = 4,
                        enabled = !isBusy,
                        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Send),
                        keyboardActions = KeyboardActions(
                            onSend = { submitPrompt(inputText) }
                        ),
                        shape = RoundedCornerShape(18.dp),
                        colors = OutlinedTextFieldDefaults.colors(
                            focusedBorderColor = MintSagePrimary,
                            unfocusedBorderColor = MaterialTheme.colorScheme.outline
                        ),
                        modifier = Modifier
                            .weight(1f)
                            .testTag("assistant_prompt_input")
                    )

                    if (isBusy) {
                        Surface(
                            shape = CircleShape,
                            color = CoralContainer,
                            border = BorderStroke(1.dp, CoralError.copy(alpha = 0.3f)),
                            modifier = Modifier
                                .size(48.dp)
                                .clip(CircleShape)
                                .pressScaleClickable(onClick = onStopGenerating)
                                .testTag("assistant_stop_button")
                        ) {
                            Box(contentAlignment = Alignment.Center) {
                                Icon(
                                    imageVector = Icons.Default.Stop,
                                    contentDescription = "Stop generating",
                                    tint = CoralError,
                                    modifier = Modifier.size(22.dp)
                                )
                            }
                        }
                    } else {
                        val canSend = inputText.isNotBlank()
                        Surface(
                            shape = CircleShape,
                            color = if (canSend) MintSagePrimary else MaterialTheme.colorScheme.surfaceVariant,
                            modifier = Modifier
                                .size(48.dp)
                                .clip(CircleShape)
                                .pressScaleClickable(enabled = canSend) {
                                    submitPrompt(inputText)
                                }
                                .testTag("assistant_send_button")
                        ) {
                            Box(contentAlignment = Alignment.Center) {
                                Icon(
                                    imageVector = Icons.AutoMirrored.Filled.Send,
                                    contentDescription = "Send question to Gemini",
                                    tint = if (canSend) MintSageOnPrimary else MaterialTheme.colorScheme.onSurfaceVariant,
                                    modifier = Modifier.size(20.dp)
                                )
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun StudyWelcomeCard(
    scopeLabel: String,
    quickPrompts: List<QuickPromptSpec>,
    cachedMaterials: List<CourseMaterialEntity>,
    onSelectPrompt: (String) -> Unit
) {
    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Surface(
            shape = RoundedCornerShape(22.dp),
            color = MaterialTheme.colorScheme.surfaceContainer,
            border = BorderStroke(1.dp, MintSagePrimary.copy(alpha = 0.22f)),
            modifier = Modifier.fillMaxWidth()
        ) {
            Column(modifier = Modifier.padding(18.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Box(
                        modifier = Modifier
                            .size(42.dp)
                            .clip(RoundedCornerShape(13.dp))
                            .background(
                                Brush.linearGradient(listOf(MintSagePrimary, SkySecondary))
                            ),
                        contentAlignment = Alignment.Center
                    ) {
                        Icon(
                            imageVector = Icons.Default.AutoAwesome,
                            contentDescription = "Gemini Study Assistant",
                            tint = MintSageOnPrimary,
                            modifier = Modifier.size(22.dp)
                        )
                    }
                    Spacer(modifier = Modifier.width(12.dp))
                    Column {
                        Text(
                            text = "Gemini Study Assistant",
                            style = MaterialTheme.typography.titleMedium,
                            fontWeight = FontWeight.Bold,
                            color = MaterialTheme.colorScheme.onSurface
                        )
                        Text(
                            text = "Grounded in $scopeLabel",
                            style = MaterialTheme.typography.bodySmall,
                            color = MintSagePrimary,
                            fontWeight = FontWeight.SemiBold
                        )
                    }
                }

                Spacer(modifier = Modifier.height(10.dp))

                Text(
                    text = "Ask about upcoming or overdue assignments, get clear summaries of instructor announcements, or explore your cached offline study materials.",
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    lineHeight = 20.sp
                )
            }
        }

        quickPrompts.forEach { item ->
            Surface(
                shape = RoundedCornerShape(16.dp),
                color = MaterialTheme.colorScheme.surface,
                border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(16.dp))
                    .pressScaleClickable { onSelectPrompt(item.prompt) }
                    .testTag(item.tag)
            ) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(14.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Box(
                        modifier = Modifier
                            .size(40.dp)
                            .clip(RoundedCornerShape(12.dp))
                            .background(item.container),
                        contentAlignment = Alignment.Center
                    ) {
                        Icon(
                            imageVector = item.icon,
                            contentDescription = null,
                            tint = item.tint,
                            modifier = Modifier.size(20.dp)
                        )
                    }
                    Spacer(modifier = Modifier.width(12.dp))
                    Column(modifier = Modifier.weight(1f)) {
                        Text(
                            text = item.title,
                            style = MaterialTheme.typography.titleSmall,
                            fontWeight = FontWeight.Bold,
                            color = MaterialTheme.colorScheme.onSurface
                        )
                        Text(
                            text = item.subtitle,
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                    }
                }
            }
        }

        if (cachedMaterials.isNotEmpty()) {
            Spacer(modifier = Modifier.height(2.dp))
            Text(
                text = "Ask directly about a cached offline file",
                style = MaterialTheme.typography.labelLarge,
                fontWeight = FontWeight.Bold,
                color = MaterialTheme.colorScheme.onSurface
            )
            LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                items(cachedMaterials.take(8), key = { it.id }) { mat ->
                    Surface(
                        shape = RoundedCornerShape(14.dp),
                        color = MaterialTheme.colorScheme.surfaceContainer,
                        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outline),
                        modifier = Modifier
                            .clip(RoundedCornerShape(14.dp))
                            .pressScaleClickable {
                                onSelectPrompt("Summarize and explain the key points from my cached material \"${mat.title}\".")
                            }
                            .testTag("material_pill_${mat.id}")
                    ) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            modifier = Modifier.padding(horizontal = 12.dp, vertical = 9.dp)
                        ) {
                            Icon(
                                imageVector = Icons.Default.Description,
                                contentDescription = null,
                                tint = MintSagePrimary,
                                modifier = Modifier.size(16.dp)
                            )
                            Spacer(modifier = Modifier.width(6.dp))
                            Text(
                                text = mat.title,
                                style = MaterialTheme.typography.labelMedium,
                                fontWeight = FontWeight.SemiBold,
                                color = MaterialTheme.colorScheme.onSurface,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                modifier = Modifier.widthIn(max = 200.dp)
                            )
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun StudyMessageBubble(
    message: StudyChatMessage,
    timeText: String,
    isStreaming: Boolean = false
) {
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = if (message.isUser) Arrangement.End else Arrangement.Start
    ) {
        if (message.isUser) {
            Surface(
                shape = RoundedCornerShape(topStart = 18.dp, topEnd = 18.dp, bottomStart = 18.dp, bottomEnd = 6.dp),
                color = MintSagePrimary,
                modifier = Modifier.widthIn(max = 310.dp)
            ) {
                Column(modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp)) {
                    if (message.scopeLabel != "All Courses") {
                        Text(
                            text = message.scopeLabel,
                            style = MaterialTheme.typography.labelSmall,
                            color = MintSageOnPrimary.copy(alpha = 0.8f),
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis
                        )
                        Spacer(modifier = Modifier.height(2.dp))
                    }
                    Text(
                        text = message.text,
                        style = MaterialTheme.typography.bodyMedium,
                        color = MintSageOnPrimary
                    )
                    Spacer(modifier = Modifier.height(4.dp))
                    Text(
                        text = timeText,
                        style = MaterialTheme.typography.labelSmall,
                        color = MintSageOnPrimary.copy(alpha = 0.72f),
                        modifier = Modifier.align(Alignment.End)
                    )
                }
            }
        } else {
            Surface(
                shape = RoundedCornerShape(topStart = 6.dp, topEnd = 18.dp, bottomStart = 18.dp, bottomEnd = 18.dp),
                color = MaterialTheme.colorScheme.surfaceContainer,
                border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                modifier = Modifier.fillMaxWidth(0.94f)
            ) {
                Column(modifier = Modifier.padding(14.dp)) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.SpaceBetween,
                        modifier = Modifier.fillMaxWidth()
                    ) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Icon(
                                imageVector = Icons.Default.AutoAwesome,
                                contentDescription = null,
                                tint = MintSagePrimary,
                                modifier = Modifier.size(15.dp)
                            )
                            Spacer(modifier = Modifier.width(6.dp))
                            Text(
                                text = "Gemini · ${message.scopeLabel}",
                                style = MaterialTheme.typography.labelSmall,
                                fontWeight = FontWeight.Bold,
                                color = MintSagePrimary,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis
                            )
                        }
                        if (isStreaming) {
                            CircularProgressIndicator(
                                modifier = Modifier.size(14.dp),
                                strokeWidth = 2.dp,
                                color = MintSagePrimary
                            )
                        } else {
                            Icon(
                                imageVector = Icons.Default.CheckCircle,
                                contentDescription = null,
                                tint = MintSagePrimary.copy(alpha = 0.7f),
                                modifier = Modifier.size(14.dp)
                            )
                        }
                    }

                    Spacer(modifier = Modifier.height(8.dp))

                    SelectionContainer {
                        Text(
                            text = message.text,
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onSurface,
                            lineHeight = 21.sp
                        )
                    }

                    Spacer(modifier = Modifier.height(6.dp))

                    Text(
                        text = timeText,
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                }
            }
        }
    }
}

@Composable
private fun StudyThinkingCard() {
    Surface(
        shape = RoundedCornerShape(16.dp),
        color = MaterialTheme.colorScheme.surfaceContainer,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
        modifier = Modifier.fillMaxWidth(0.85f)
    ) {
        Row(
            modifier = Modifier.padding(14.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            CircularProgressIndicator(
                modifier = Modifier.size(18.dp),
                strokeWidth = 2.5.dp,
                color = MintSagePrimary
            )
            Spacer(modifier = Modifier.width(12.dp))
            Text(
                text = "Reviewing your courses & cached materials...",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                fontWeight = FontWeight.Medium
            )
        }
    }
}

@Composable
private fun StudyErrorCard(
    message: String,
    onRetry: () -> Unit,
    onDismiss: () -> Unit
) {
    Surface(
        shape = RoundedCornerShape(16.dp),
        color = CoralContainer,
        border = BorderStroke(1.dp, CoralError.copy(alpha = 0.35f)),
        modifier = Modifier.fillMaxWidth()
    ) {
        Column(modifier = Modifier.padding(14.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Icon(
                    imageVector = Icons.Default.ErrorOutline,
                    contentDescription = "Assistant error",
                    tint = CoralError,
                    modifier = Modifier.size(18.dp)
                )
                Spacer(modifier = Modifier.width(8.dp))
                Text(
                    text = "Unable to complete response",
                    style = MaterialTheme.typography.labelLarge,
                    fontWeight = FontWeight.Bold,
                    color = CoralOnContainer
                )
            }
            Spacer(modifier = Modifier.height(6.dp))
            Text(
                text = message,
                style = MaterialTheme.typography.bodySmall,
                color = CoralOnContainer
            )
            Spacer(modifier = Modifier.height(8.dp))
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.End
            ) {
                TextButton(
                    onClick = onDismiss,
                    colors = ButtonDefaults.textButtonColors(contentColor = CoralOnContainer)
                ) {
                    Icon(imageVector = Icons.Default.Close, contentDescription = null, modifier = Modifier.size(16.dp))
                    Spacer(modifier = Modifier.width(4.dp))
                    Text("Dismiss")
                }
                Spacer(modifier = Modifier.width(6.dp))
                TextButton(
                    onClick = onRetry,
                    colors = ButtonDefaults.textButtonColors(contentColor = CoralError),
                    modifier = Modifier.testTag("assistant_retry_button")
                ) {
                    Icon(imageVector = Icons.Default.Refresh, contentDescription = null, modifier = Modifier.size(16.dp))
                    Spacer(modifier = Modifier.width(4.dp))
                    Text("Retry", fontWeight = FontWeight.Bold)
                }
            }
        }
    }
}
