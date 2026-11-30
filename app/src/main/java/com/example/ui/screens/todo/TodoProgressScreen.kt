package com.example.ui.screens.todo

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Assignment
import androidx.compose.material.icons.filled.AssignmentLate
import androidx.compose.material.icons.filled.AssignmentTurnedIn
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.CloudQueue
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.example.data.local.entities.AssignmentEntity
import com.example.data.local.entities.CourseEntity
import com.example.data.local.entities.SubmissionEntity
import com.example.ui.components.SegmentedPillTabs
import com.example.ui.components.pressScaleClickable
import com.example.ui.theme.AmberContainer
import com.example.ui.theme.AmberTertiary
import com.example.ui.theme.CoralError
import com.example.ui.theme.MintSageContainer
import com.example.ui.theme.MintSagePrimary
import com.example.ui.theme.StatusAssigned
import com.example.ui.theme.StatusAssignedContainer
import com.example.ui.theme.StatusGraded
import com.example.ui.theme.StatusGradedContainer
import com.example.ui.theme.StatusMissing
import com.example.ui.theme.StatusMissingContainer
import com.example.ui.theme.StatusQueuedContainer
import com.example.ui.theme.StatusQueuedOffline
import com.example.ui.theme.StatusTurnedIn
import com.example.ui.theme.StatusTurnedInContainer
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

@Composable
fun TodoProgressScreen(
    assignments: List<AssignmentEntity>,
    courses: List<CourseEntity>,
    submissions: List<SubmissionEntity>,
    pendingQueueCount: Int,
    onSelectAssignment: (String) -> Unit,
    modifier: Modifier = Modifier
) {
    var selectedTabIndex by remember { mutableIntStateOf(0) }

    val courseMap = remember(courses) { courses.associateBy { it.id } }
    val submissionMap = remember(submissions) { submissions.associateBy { it.courseWorkId } }

    val now = System.currentTimeMillis()

    val dueAscNullsLast = compareBy<AssignmentEntity> { it.dueDate == null }.thenBy { it.dueDate }

    val missingList = assignments.filter {
        val sub = submissionMap[it.id]
        it.dueDate != null && it.dueDate < now &&
            (sub == null || (sub.state != "TURNED_IN" && sub.state != "RETURNED"))
    }.sortedWith(dueAscNullsLast)

    val missingIds = missingList.map { it.id }.toSet()

    val assignedList = assignments.filter {
        val sub = submissionMap[it.id]
        it.id !in missingIds && it.submissionStatus == "ASSIGNED" && (sub == null || sub.state != "TURNED_IN")
    }.sortedWith(dueAscNullsLast)

    val doneList = assignments.filter {
        val sub = submissionMap[it.id]
        it.submissionStatus == "TURNED_IN" || it.submissionStatus == "GRADED" ||
            (sub != null && (sub.state == "TURNED_IN" || sub.state == "RETURNED"))
    }.sortedByDescending { it.dueDate ?: Long.MIN_VALUE }

    val totalAssignments = assignments.size
    val completedCount = doneList.size
    val targetFraction = if (totalAssignments > 0) completedCount.toFloat() / totalAssignments else 0f
    val animatedProgress by animateFloatAsState(
        targetValue = targetFraction,
        animationSpec = spring(dampingRatio = 0.8f, stiffness = Spring.StiffnessLow),
        label = "todoProgressAnim"
    )

    val tabs = listOf(
        "Assigned (${assignedList.size})",
        "Missing (${missingList.size})",
        "Done (${doneList.size})"
    )

    val dayFmt = SimpleDateFormat("EEE, MMM d", Locale.getDefault())
    val shortFmt = SimpleDateFormat("MMM d", Locale.getDefault())
    val timeFmt = SimpleDateFormat("h:mm a", Locale.getDefault())
    val dayMs = 24L * 60 * 60 * 1000
    val startOfToday = java.util.Calendar.getInstance().apply {
        set(java.util.Calendar.HOUR_OF_DAY, 0); set(java.util.Calendar.MINUTE, 0)
        set(java.util.Calendar.SECOND, 0); set(java.util.Calendar.MILLISECOND, 0)
    }.timeInMillis

    Column(
        modifier = modifier
            .fillMaxSize()
            .testTag("todo_progress_screen")
    ) {
        // Overall Progress Card
        Surface(
            shape = RoundedCornerShape(20.dp),
            color = MaterialTheme.colorScheme.surface,
            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp, vertical = 14.dp)
        ) {
            Column(modifier = Modifier.padding(16.dp)) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Column {
                        Text(
                            text = "Coursework Progress",
                            style = MaterialTheme.typography.titleMedium,
                            fontWeight = FontWeight.Bold
                        )
                        Spacer(modifier = Modifier.height(2.dp))
                        Text(
                            text = "$completedCount of $totalAssignments completed (${(targetFraction * 100).toInt()}%)",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                    }

                    if (pendingQueueCount > 0) {
                        Surface(
                            shape = RoundedCornerShape(10.dp),
                            color = AmberContainer
                        ) {
                            Row(
                                modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Icon(
                                    imageVector = Icons.Default.CloudQueue,
                                    contentDescription = null,
                                    tint = AmberTertiary,
                                    modifier = Modifier.size(14.dp)
                                )
                                Spacer(modifier = Modifier.width(4.dp))
                                Text(
                                    text = "$pendingQueueCount queued",
                                    style = MaterialTheme.typography.labelSmall,
                                    color = AmberTertiary,
                                    fontWeight = FontWeight.Bold
                                )
                            }
                        }
                    }
                }

                Spacer(modifier = Modifier.height(14.dp))

                LinearProgressIndicator(
                    progress = { animatedProgress },
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(8.dp)
                        .clip(RoundedCornerShape(4.dp)),
                    color = MintSagePrimary,
                    trackColor = MintSageContainer
                )
            }
        }

        // Animated Segmented Pill Tabs
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp, vertical = 2.dp)
        ) {
            SegmentedPillTabs(
                tabs = tabs,
                selectedIndex = selectedTabIndex,
                onSelectTab = { selectedTabIndex = it },
                tagPrefix = "todo_tab"
            )
        }

        Spacer(modifier = Modifier.height(10.dp))

        // Animated Tab Content
        AnimatedContent(
            targetState = selectedTabIndex,
            transitionSpec = {
                val forward = targetState > initialState
                (slideInHorizontally(tween(240)) { if (forward) it / 4 else -it / 4 } + fadeIn(tween(200))) togetherWith
                    (slideOutHorizontally(tween(180)) { if (forward) -it / 6 else it / 6 } + fadeOut(tween(150)))
            },
            label = "TodoTabsTransition",
            modifier = Modifier.weight(1f)
        ) { tabIdx ->
            val currentList = when (tabIdx) {
                0 -> assignedList
                1 -> missingList
                else -> doneList
            }

            if (currentList.isEmpty()) {
                Box(
                    modifier = Modifier
                        .fillMaxSize()
                        .padding(32.dp),
                    contentAlignment = Alignment.Center
                ) {
                    Column(horizontalAlignment = Alignment.CenterHorizontally) {
                        Icon(
                            imageVector = when (tabIdx) {
                                0 -> Icons.Default.CheckCircle
                                1 -> Icons.Default.AssignmentTurnedIn
                                else -> Icons.Default.Assignment
                            },
                            contentDescription = null,
                            tint = MintSagePrimary,
                            modifier = Modifier.size(48.dp)
                        )
                        Spacer(modifier = Modifier.height(12.dp))
                        Text(
                            text = when (tabIdx) {
                                0 -> "No assigned work remaining!"
                                1 -> "No missing assignments!"
                                else -> "No completed coursework yet."
                            },
                            style = MaterialTheme.typography.titleMedium,
                            fontWeight = FontWeight.Bold
                        )
                    }
                }
            } else {
                LazyColumn(
                    modifier = Modifier.fillMaxSize(),
                    contentPadding = PaddingValues(horizontal = 16.dp, vertical = 6.dp),
                    verticalArrangement = Arrangement.spacedBy(12.dp)
                ) {
                    items(currentList, key = { it.id }) { assignment ->
                        val course = courseMap[assignment.courseId]
                        val sub = submissionMap[assignment.id]
                        val isPending = sub?.syncState?.startsWith("PENDING") == true

                        val iconTint = when (tabIdx) {
                            0 -> StatusAssigned
                            1 -> StatusMissing
                            else -> StatusTurnedIn
                        }
                        val iconBg = when (tabIdx) {
                            0 -> StatusAssignedContainer
                            1 -> StatusMissingContainer
                            else -> StatusTurnedInContainer
                        }

                        Card(
                            shape = RoundedCornerShape(16.dp),
                            colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                            elevation = CardDefaults.cardElevation(defaultElevation = 0.dp),
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(16.dp))
                                .animateItem()
                                .pressScaleClickable { onSelectAssignment(assignment.id) }
                                .testTag("todo_item_${assignment.id}")
                        ) {
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(15.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.SpaceBetween
                            ) {
                                Row(
                                    modifier = Modifier.weight(1f),
                                    verticalAlignment = Alignment.CenterVertically
                                ) {
                                    Box(
                                        modifier = Modifier
                                            .size(40.dp)
                                            .clip(CircleShape)
                                            .background(iconBg),
                                        contentAlignment = Alignment.Center
                                    ) {
                                        Icon(
                                            imageVector = when (tabIdx) {
                                                0 -> Icons.Default.Assignment
                                                1 -> Icons.Default.AssignmentLate
                                                else -> Icons.Default.AssignmentTurnedIn
                                            },
                                            contentDescription = null,
                                            tint = iconTint,
                                            modifier = Modifier.size(20.dp)
                                        )
                                    }

                                    Spacer(modifier = Modifier.width(12.dp))

                                    Column {
                                        Text(
                                            text = assignment.title,
                                            style = MaterialTheme.typography.titleSmall,
                                            fontWeight = FontWeight.Bold,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis
                                        )
                                        Text(
                                            text = "${course?.name ?: "Course"} • ${assignment.maxPoints.toInt()} pts",
                                            style = MaterialTheme.typography.bodySmall,
                                            color = MintSagePrimary,
                                            fontWeight = FontWeight.SemiBold,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis
                                        )
                                        val due = assignment.dueDate
                                        val dayOffset = if (due == null) 99 else Math.floorDiv(due - startOfToday, dayMs).toInt()
                                        val (dueText, dueColor, dueBold) = when {
                                            due == null -> Triple("No due date", MaterialTheme.colorScheme.onSurfaceVariant, false)
                                            tabIdx == 1 -> Triple("Overdue · ${shortFmt.format(Date(due))}", CoralError, false)
                                            tabIdx == 0 && dayOffset == 0 -> Triple("Due today, ${timeFmt.format(Date(due))}", AmberTertiary, true)
                                            tabIdx == 0 && dayOffset == 1 -> Triple("Due tomorrow, ${timeFmt.format(Date(due))}", AmberTertiary, true)
                                            else -> Triple("Due ${dayFmt.format(Date(due))}", MaterialTheme.colorScheme.onSurfaceVariant, false)
                                        }
                                        Text(
                                            text = dueText,
                                            style = MaterialTheme.typography.bodySmall,
                                            color = dueColor,
                                            fontWeight = if (dueBold) FontWeight.Bold else null
                                        )
                                    }
                                }

                                if (isPending) {
                                    Surface(
                                        shape = RoundedCornerShape(10.dp),
                                        color = StatusQueuedContainer
                                    ) {
                                        Row(
                                            modifier = Modifier.padding(horizontal = 8.dp, vertical = 5.dp),
                                            verticalAlignment = Alignment.CenterVertically
                                        ) {
                                            Icon(
                                                imageVector = Icons.Default.CloudQueue,
                                                contentDescription = null,
                                                tint = StatusQueuedOffline,
                                                modifier = Modifier.size(12.dp)
                                            )
                                            Spacer(modifier = Modifier.width(4.dp))
                                            Text(
                                                text = "Queued",
                                                style = MaterialTheme.typography.labelSmall,
                                                color = StatusQueuedOffline,
                                                fontWeight = FontWeight.Bold
                                            )
                                        }
                                    }
                                } else if (sub?.assignedGrade != null) {
                                    Surface(
                                        shape = RoundedCornerShape(10.dp),
                                        color = StatusGradedContainer
                                    ) {
                                        Text(
                                            text = "${sub.assignedGrade.toInt()}/${assignment.maxPoints.toInt()}",
                                            style = MaterialTheme.typography.labelSmall,
                                            color = StatusGraded,
                                            fontWeight = FontWeight.Bold,
                                            modifier = Modifier.padding(horizontal = 9.dp, vertical = 5.dp)
                                        )
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}
