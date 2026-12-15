package com.example.ui.screens.courses

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Assignment
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.CloudDownload
import androidx.compose.material.icons.filled.ExpandMore
import androidx.compose.material.icons.filled.FilterList
import androidx.compose.material.icons.filled.School
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.Star
import androidx.compose.material.icons.outlined.StarBorder
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FilterChipDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.example.data.local.entities.AssignmentEntity
import com.example.data.local.entities.CourseEntity
import com.example.data.preferences.GoogleAccountState
import com.example.ui.components.pressScaleClickable
import com.example.ui.theme.AmberContainer
import com.example.ui.theme.AmberOnContainer
import com.example.ui.theme.AmberTertiary
import com.example.ui.theme.BannerGradientArt
import com.example.ui.theme.BannerGradientHistory
import com.example.ui.theme.BannerGradientLiterature
import com.example.ui.theme.BannerGradientMath
import com.example.ui.theme.BannerGradientScience
import com.example.ui.theme.MintSageContainer
import com.example.ui.theme.MintSageOnContainer
import com.example.ui.theme.MintSagePrimary
import com.example.util.semesterOf

private const val WEEK_MS = 7L * 24 * 60 * 60 * 1000

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun CoursesScreen(
    courses: List<CourseEntity>,
    allAssignments: List<AssignmentEntity>,
    accountState: GoogleAccountState,
    isSyncing: Boolean,
    onManualSync: () -> Unit,
    onOpenAccountDialog: () -> Unit,
    onSelectCourse: (String) -> Unit,
    onTogglePinned: (String, Boolean) -> Unit,
    onToggleOfflineDownload: (String, Boolean) -> Unit,
    onOpenTodoTab: () -> Unit = {},
    modifier: Modifier = Modifier
) {
    var selectedFilter by rememberSaveable { mutableStateOf("All") }
    var searchQuery by rememberSaveable { mutableStateOf("") }
    // Old semesters the user has expanded; the current semester is always open.
    var expandedSemesters by rememberSaveable { mutableStateOf(listOf<String>()) }

    val semesters = remember(courses) { courses.associate { it.id to semesterOf(it.name, it.section, it.createdAt) } }
    val currentOrder = semesters.values.maxOfOrNull { it.order }

    val filteredCourses = remember(courses, selectedFilter, searchQuery) {
        val byFilter = when (selectedFilter) {
            "Pinned" -> courses.filter { it.isPinned }
            "Offline" -> courses.filter { it.isDownloadedOffline }
            else -> courses
        }
        if (searchQuery.isBlank()) byFilter
        else byFilter.filter {
            it.name.contains(searchQuery, ignoreCase = true) ||
                it.ownerName.contains(searchQuery, ignoreCase = true) ||
                it.section.contains(searchQuery, ignoreCase = true)
        }
    }
    val groups = remember(filteredCourses, semesters) {
        filteredCourses.groupBy { semesters.getValue(it.id) }.toList().sortedByDescending { it.first.order }
    }

    val now = System.currentTimeMillis()
    val dueByCourse = remember(allAssignments, now / 60_000) {
        allAssignments
            .filter { it.submissionStatus == "ASSIGNED" && it.dueDate != null && it.dueDate >= now }
            .groupingBy { it.courseId }.eachCount()
    }
    val currentCount = courses.count { semesters[it.id]?.order == currentOrder }
    val dueThisWeek = allAssignments.count {
        it.submissionStatus == "ASSIGNED" && it.dueDate != null && it.dueDate in now..(now + WEEK_MS)
    }

    PullToRefreshBox(
        isRefreshing = isSyncing,
        onRefresh = onManualSync,
        modifier = modifier.fillMaxSize()
    ) {
        LazyColumn(
            modifier = Modifier
                .fillMaxSize()
                .testTag("courses_list_screen"),
            contentPadding = PaddingValues(horizontal = 16.dp, vertical = 14.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            // Account details live behind the avatar in the top bar; only prompt when not connected.
            if (!accountState.isConnected) {
                item(key = "connect_banner") { ConnectClassroomCard(onConnectClick = onOpenAccountDialog) }
            }

            item(key = "stats_row") {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(10.dp)
                ) {
                    OverviewStatCard(
                        title = "This semester",
                        count = "$currentCount",
                        icon = Icons.Default.School,
                        accentColor = MintSagePrimary,
                        onClick = if (selectedFilter != "All" || searchQuery.isNotBlank()) {
                            {
                                selectedFilter = "All"
                                searchQuery = ""
                            }
                        } else null,
                        modifier = Modifier.weight(1f)
                    )
                    OverviewStatCard(
                        title = "Due this week",
                        count = "$dueThisWeek",
                        icon = Icons.Default.Assignment,
                        accentColor = AmberTertiary,
                        onClick = onOpenTodoTab,
                        modifier = Modifier.weight(1f)
                    )
                }
            }

            item(key = "search_bar") {
                OutlinedTextField(
                    value = searchQuery,
                    onValueChange = { searchQuery = it },
                    placeholder = { Text("Search classes or instructors") },
                    leadingIcon = {
                        Icon(
                            imageVector = Icons.Default.Search,
                            contentDescription = null,
                            tint = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                    },
                    trailingIcon = {
                        AnimatedVisibility(visible = searchQuery.isNotEmpty()) {
                            IconButton(onClick = { searchQuery = "" }) {
                                Icon(imageVector = Icons.Default.Close, contentDescription = "Clear search")
                            }
                        }
                    },
                    singleLine = true,
                    shape = RoundedCornerShape(16.dp),
                    colors = OutlinedTextFieldDefaults.colors(
                        focusedContainerColor = MaterialTheme.colorScheme.surface,
                        unfocusedContainerColor = MaterialTheme.colorScheme.surface,
                        focusedBorderColor = MintSagePrimary,
                        unfocusedBorderColor = MaterialTheme.colorScheme.outline
                    ),
                    modifier = Modifier
                        .fillMaxWidth()
                        .testTag("course_search_input")
                )
            }

            item(key = "filter_chips") {
                LazyRow(
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    modifier = Modifier.fillMaxWidth()
                ) {
                    items(listOf("All", "Pinned", "Offline")) { filter ->
                        val isSelected = selectedFilter == filter
                        FilterChip(
                            selected = isSelected,
                            onClick = { selectedFilter = filter },
                            label = {
                                Text(
                                    text = filter,
                                    fontWeight = if (isSelected) FontWeight.Bold else FontWeight.Medium
                                )
                            },
                            colors = FilterChipDefaults.filterChipColors(
                                containerColor = MaterialTheme.colorScheme.surface,
                                labelColor = MaterialTheme.colorScheme.onSurfaceVariant,
                                selectedContainerColor = MintSageContainer,
                                selectedLabelColor = MintSageOnContainer
                            ),
                            border = FilterChipDefaults.filterChipBorder(
                                enabled = true,
                                selected = isSelected,
                                borderColor = MaterialTheme.colorScheme.outline,
                                selectedBorderColor = MintSageContainer
                            ),
                            modifier = Modifier.testTag("filter_chip_$filter")
                        )
                    }
                }
            }

            if (filteredCourses.isEmpty()) {
                item(key = "empty_courses") {
                    Surface(
                        shape = RoundedCornerShape(20.dp),
                        color = MaterialTheme.colorScheme.surface,
                        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(vertical = 20.dp)
                    ) {
                        Column(
                            horizontalAlignment = Alignment.CenterHorizontally,
                            modifier = Modifier.padding(28.dp)
                        ) {
                            Icon(
                                imageVector = Icons.Default.FilterList,
                                contentDescription = null,
                                tint = MintSagePrimary,
                                modifier = Modifier.size(40.dp)
                            )
                            Spacer(modifier = Modifier.height(12.dp))
                            Text(
                                text = "No matching classes",
                                style = MaterialTheme.typography.titleMedium,
                                fontWeight = FontWeight.Bold
                            )
                            Spacer(modifier = Modifier.height(4.dp))
                            Text(
                                text = "Try clearing your search or switching back to 'All'.",
                                style = MaterialTheme.typography.bodyMedium,
                                color = MaterialTheme.colorScheme.onSurfaceVariant
                            )
                            if (searchQuery.isNotBlank() || selectedFilter != "All") {
                                Spacer(modifier = Modifier.height(14.dp))
                                OutlinedButton(
                                    onClick = {
                                        searchQuery = ""
                                        selectedFilter = "All"
                                    },
                                    shape = RoundedCornerShape(12.dp),
                                    border = BorderStroke(1.dp, MaterialTheme.colorScheme.outline)
                                ) {
                                    Text("Reset Filters")
                                }
                            }
                        }
                    }
                }
            }

            groups.forEach { (semester, semesterCourses) ->
                val isCurrent = semester.order == currentOrder
                // Search results show everywhere; otherwise old semesters stay folded until tapped.
                val isOpen = isCurrent || searchQuery.isNotBlank() || semester.label in expandedSemesters

                item(key = "semester_${semester.label}") {
                    SemesterHeader(
                        label = semester.label,
                        count = semesterCourses.size,
                        isCurrent = isCurrent,
                        isOpen = isOpen,
                        onToggle = {
                            expandedSemesters = if (semester.label in expandedSemesters)
                                expandedSemesters - semester.label
                            else
                                expandedSemesters + semester.label
                        },
                        modifier = Modifier.animateItem()
                    )
                }

                if (isOpen) {
                    items(semesterCourses, key = { it.id }) { course ->
                        CourseCard(
                            course = course,
                            pendingAssignmentsCount = dueByCourse[course.id] ?: 0,
                            onClick = { onSelectCourse(course.id) },
                            onTogglePin = { onTogglePinned(course.id, course.isPinned) },
                            onToggleDownload = { onToggleOfflineDownload(course.id, course.isDownloadedOffline) },
                            modifier = Modifier.animateItem()
                        )
                    }
                }
            }

            item(key = "bottom_spacer") {
                Spacer(modifier = Modifier.height(16.dp))
            }
        }
    }
}

@Composable
private fun SemesterHeader(
    label: String,
    count: Int,
    isCurrent: Boolean,
    isOpen: Boolean,
    onToggle: () -> Unit,
    modifier: Modifier = Modifier
) {
    val chevronRotation by animateFloatAsState(
        targetValue = if (isOpen) 180f else 0f,
        animationSpec = tween(220),
        label = "semesterChevron"
    )
    val rowModifier = if (isCurrent) modifier else modifier
        .clip(RoundedCornerShape(14.dp))
        .clickable(role = Role.Button, onClickLabel = if (isOpen) "Collapse $label" else "Expand $label") { onToggle() }
    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier = rowModifier
            .fillMaxWidth()
            .heightIn(min = 48.dp)
            .padding(horizontal = 6.dp, vertical = 6.dp)
            .testTag("semester_header_$label")
    ) {
        Text(
            text = if (isCurrent) "$label · current" else label,
            style = MaterialTheme.typography.titleSmall,
            fontWeight = FontWeight.Bold,
            color = if (isCurrent) MintSagePrimary else MaterialTheme.colorScheme.onSurfaceVariant
        )
        Spacer(modifier = Modifier.width(8.dp))
        Surface(
            shape = RoundedCornerShape(10.dp),
            color = if (isCurrent) MintSageContainer.copy(alpha = 0.45f) else MaterialTheme.colorScheme.surfaceContainer
        ) {
            Text(
                text = if (count == 1) "1 class" else "$count classes",
                style = MaterialTheme.typography.labelSmall,
                fontWeight = FontWeight.SemiBold,
                color = if (isCurrent) MintSageOnContainer else MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp)
            )
        }
        Spacer(modifier = Modifier.weight(1f))
        if (!isCurrent) {
            Icon(
                imageVector = Icons.Default.ExpandMore,
                contentDescription = if (isOpen) "Collapse $label" else "Expand $label",
                tint = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.rotate(chevronRotation)
            )
        }
    }
}

@Composable
private fun ConnectClassroomCard(onConnectClick: () -> Unit) {
    Surface(
        shape = RoundedCornerShape(20.dp),
        color = MaterialTheme.colorScheme.surfaceContainer,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outline),
        modifier = Modifier
            .fillMaxWidth()
            .testTag("google_classroom_banner")
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(16.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween
        ) {
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = "Connect your Google Classroom",
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.Bold
                )
                Spacer(modifier = Modifier.height(3.dp))
                Text(
                    text = "Sign in with Gmail or your university account to sync your classes.",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
            }
            Spacer(modifier = Modifier.width(12.dp))
            Button(
                onClick = onConnectClick,
                colors = ButtonDefaults.buttonColors(
                    containerColor = MintSageContainer,
                    contentColor = MintSageOnContainer
                ),
                shape = RoundedCornerShape(12.dp),
                contentPadding = PaddingValues(horizontal = 14.dp, vertical = 10.dp),
                modifier = Modifier.testTag("connect_classroom_cta")
            ) {
                Text("Connect", fontWeight = FontWeight.Bold)
            }
        }
    }
}

@Composable
fun OverviewStatCard(
    title: String,
    count: String,
    icon: ImageVector,
    accentColor: Color,
    onClick: (() -> Unit)? = null,
    modifier: Modifier = Modifier
) {
    val cardMod = if (onClick != null) {
        modifier
            .clip(RoundedCornerShape(16.dp))
            .pressScaleClickable(onClick = onClick)
    } else {
        modifier
    }
    Surface(
        shape = RoundedCornerShape(16.dp),
        color = MaterialTheme.colorScheme.surface,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outline),
        modifier = cardMod
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 14.dp, vertical = 12.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Box(
                modifier = Modifier
                    .size(34.dp)
                    .clip(RoundedCornerShape(10.dp))
                    .background(accentColor.copy(alpha = 0.12f)),
                contentAlignment = Alignment.Center
            ) {
                Icon(
                    imageVector = icon,
                    contentDescription = null,
                    tint = accentColor,
                    modifier = Modifier.size(18.dp)
                )
            }
            Spacer(modifier = Modifier.width(10.dp))
            Column {
                Text(
                    text = count,
                    style = MaterialTheme.typography.titleLarge,
                    fontWeight = FontWeight.Bold,
                    color = accentColor
                )
                Text(
                    text = title,
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
            }
        }
    }
}

@Composable
fun CourseCard(
    course: CourseEntity,
    pendingAssignmentsCount: Int,
    onClick: () -> Unit,
    onTogglePin: () -> Unit,
    onToggleDownload: () -> Unit,
    modifier: Modifier = Modifier
) {
    val gradientColors = when (course.bannerColorPreset) {
        "BLUE" -> BannerGradientScience
        "ORANGE" -> BannerGradientLiterature
        "PURPLE" -> BannerGradientHistory
        "RED" -> BannerGradientArt
        else -> BannerGradientMath
    }

    val pinTint by animateColorAsState(
        targetValue = if (course.isPinned) Color(0xFFFFD666) else Color.White.copy(alpha = 0.85f),
        animationSpec = tween(220),
        label = "pinStarTint"
    )

    Card(
        shape = RoundedCornerShape(18.dp),
        colors = CardDefaults.cardColors(containerColor = Color.Transparent),
        elevation = CardDefaults.cardElevation(defaultElevation = 0.dp),
        modifier = modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(18.dp))
            .pressScaleClickable { onClick() }
            .testTag("course_card_${course.id}")
    ) {
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .background(Brush.linearGradient(gradientColors))
        ) {
            Canvas(modifier = Modifier.matchParentSize()) {
                drawCircle(
                    color = Color.White.copy(alpha = 0.08f),
                    radius = size.height * 0.9f,
                    center = Offset(size.width * 0.95f, size.height * 0.1f)
                )
            }

            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(start = 16.dp, top = 12.dp, bottom = 12.dp, end = 4.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = course.name,
                        style = MaterialTheme.typography.titleMedium,
                        fontWeight = FontWeight.Bold,
                        color = Color.White,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                    val subline = listOf(course.section, course.ownerName)
                        .filter { it.isNotBlank() }
                        .joinToString(" · ")
                    if (subline.isNotBlank()) {
                        Text(
                            text = subline,
                            style = MaterialTheme.typography.bodySmall,
                            color = Color.White.copy(alpha = 0.88f),
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis
                        )
                    }
                    if (pendingAssignmentsCount > 0) {
                        Spacer(modifier = Modifier.height(8.dp))
                        Surface(shape = RoundedCornerShape(10.dp), color = AmberContainer) {
                            Text(
                                text = "$pendingAssignmentsCount due",
                                style = MaterialTheme.typography.labelSmall,
                                fontWeight = FontWeight.Bold,
                                color = AmberOnContainer,
                                modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp)
                            )
                        }
                    }
                }

                // Only surface offline state when it's off (the default is on).
                if (!course.isDownloadedOffline) {
                    IconButton(
                        onClick = onToggleDownload,
                        modifier = Modifier.testTag("download_toggle_${course.id}")
                    ) {
                        Icon(
                            imageVector = Icons.Default.CloudDownload,
                            contentDescription = "Save course offline",
                            tint = Color.White.copy(alpha = 0.9f)
                        )
                    }
                }
                IconButton(
                    onClick = onTogglePin,
                    modifier = Modifier.testTag("pin_button_${course.id}")
                ) {
                    Icon(
                        imageVector = if (course.isPinned) Icons.Default.Star else Icons.Outlined.StarBorder,
                        contentDescription = if (course.isPinned) "Unpin course" else "Pin course",
                        tint = pinTint
                    )
                }
            }
        }
    }
}
