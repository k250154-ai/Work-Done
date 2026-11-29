package com.example.ui.screens.todo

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
import androidx.compose.material3.PrimaryTabRow
import androidx.compose.material3.Surface
import androidx.compose.material3.Tab
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.example.data.local.entities.AssignmentEntity
import com.example.data.local.entities.CourseEntity
import com.example.data.local.entities.SubmissionEntity
import com.example.ui.theme.ClassroomPrimary
import com.example.ui.theme.ClassroomSecondary
import com.example.ui.theme.ClassroomTertiary
import com.example.ui.theme.StatusAssigned
import com.example.ui.theme.StatusGraded
import com.example.ui.theme.StatusQueuedOffline
import com.example.ui.theme.StatusTurnedIn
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
    val tabs = listOf("Assigned", "Missing", "Done")

    val courseMap = remember(courses) { courses.associateBy { it.id } }
    val submissionMap = remember(submissions) { submissions.associateBy { it.courseWorkId } }

    val now = System.currentTimeMillis()

    val assignedList = assignments.filter {
        val sub = submissionMap[it.id]
        it.submissionStatus == "ASSIGNED" && (sub == null || sub.state != "TURNED_IN")
    }

    val missingList = assignments.filter {
        val sub = submissionMap[it.id]
        it.dueDate != null && it.dueDate < now && (sub == null || (sub.state != "TURNED_IN" && sub.state != "RETURNED"))
    }

    val doneList = assignments.filter {
        val sub = submissionMap[it.id]
        it.submissionStatus == "TURNED_IN" || it.submissionStatus == "GRADED" || (sub != null && (sub.state == "TURNED_IN" || sub.state == "RETURNED"))
    }

    val totalAssignments = assignments.size
    val completedCount = doneList.size
    val progressFraction = if (totalAssignments > 0) completedCount.toFloat() / totalAssignments else 0f

    val dateFormatter = SimpleDateFormat("MMM d, h:mm a", Locale.getDefault())

    Column(
        modifier = modifier
            .fillMaxSize()
            .testTag("todo_progress_screen")
    ) {
        // Overall Progress Card
        Surface(
            shape = RoundedCornerShape(16.dp),
            color = MaterialTheme.colorScheme.surface,
            tonalElevation = 2.dp,
            modifier = Modifier
                .fillMaxWidth()
                .padding(16.dp)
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
                        Text(
                            text = "$completedCount of $totalAssignments completed (${(progressFraction * 100).toInt()}%)",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                    }

                    if (pendingQueueCount > 0) {
                        Surface(
                            shape = RoundedCornerShape(10.dp),
                            color = Color(0xFFFEF7E0)
                        ) {
                            Row(
                                modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Icon(
                                    imageVector = Icons.Default.CloudQueue,
                                    contentDescription = null,
                                    tint = ClassroomTertiary,
                                    modifier = Modifier.size(14.dp)
                                )
                                Spacer(modifier = Modifier.width(4.dp))
                                Text(
                                    text = "$pendingQueueCount queued offline",
                                    style = MaterialTheme.typography.labelSmall,
                                    color = ClassroomTertiary,
                                    fontWeight = FontWeight.Bold
                                )
                            }
                        }
                    }
                }

                Spacer(modifier = Modifier.height(12.dp))

                LinearProgressIndicator(
                    progress = { progressFraction },
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(8.dp)
                        .clip(RoundedCornerShape(4.dp)),
                    color = ClassroomPrimary,
                    trackColor = ClassroomPrimary.copy(alpha = 0.15f)
                )
            }
        }

        // Tabs
        androidx.compose.material3.TabRow(
            selectedTabIndex = selectedTabIndex,
            containerColor = MaterialTheme.colorScheme.surface
        ) {
            tabs.forEachIndexed { index, title ->
                val count = when (index) {
                    0 -> assignedList.size
                    1 -> missingList.size
                    else -> doneList.size
                }
                Tab(
                    selected = selectedTabIndex == index,
                    onClick = { selectedTabIndex = index },
                    text = {
                        Text(
                            text = "$title ($count)",
                            style = MaterialTheme.typography.titleSmall,
                            fontWeight = if (selectedTabIndex == index) FontWeight.Bold else FontWeight.Normal
                        )
                    },
                    modifier = Modifier.testTag("todo_tab_$title")
                )
            }
        }

        // Tab Content List
        val currentList = when (selectedTabIndex) {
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
                        imageVector = when (selectedTabIndex) {
                            0 -> Icons.Default.CheckCircle
                            1 -> Icons.Default.AssignmentTurnedIn
                            else -> Icons.Default.Assignment
                        },
                        contentDescription = null,
                        tint = ClassroomPrimary,
                        modifier = Modifier.size(48.dp)
                    )
                    Spacer(modifier = Modifier.height(12.dp))
                    Text(
                        text = when (selectedTabIndex) {
                            0 -> "No assigned work remaining!"
                            1 -> "No missing assignments! Great work!"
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
                contentPadding = PaddingValues(16.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp)
            ) {
                items(currentList, key = { it.id }) { assignment ->
                    val course = courseMap[assignment.courseId]
                    val sub = submissionMap[assignment.id]
                    val isPending = sub?.syncState?.startsWith("PENDING") == true

                    Card(
                        shape = RoundedCornerShape(14.dp),
                        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                        elevation = CardDefaults.cardElevation(defaultElevation = 2.dp),
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable { onSelectAssignment(assignment.id) }
                            .testTag("todo_item_${assignment.id}")
                    ) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(16.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.SpaceBetween
                        ) {
                            Row(
                                modifier = Modifier.weight(1f),
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Box(
                                    modifier = Modifier
                                        .size(38.dp)
                                        .clip(CircleShape)
                                        .background(
                                            when (selectedTabIndex) {
                                                0 -> StatusAssigned.copy(alpha = 0.12f)
                                                1 -> Color(0xFFD93025).copy(alpha = 0.12f)
                                                else -> StatusTurnedIn.copy(alpha = 0.12f)
                                            }
                                        ),
                                    contentAlignment = Alignment.Center
                                ) {
                                    Icon(
                                        imageVector = when (selectedTabIndex) {
                                            0 -> Icons.Default.Assignment
                                            1 -> Icons.Default.AssignmentLate
                                            else -> Icons.Default.AssignmentTurnedIn
                                        },
                                        contentDescription = null,
                                        tint = when (selectedTabIndex) {
                                            0 -> StatusAssigned
                                            1 -> Color(0xFFD93025)
                                            else -> StatusTurnedIn
                                        },
                                        modifier = Modifier.size(20.dp)
                                    )
                                }

                                Spacer(modifier = Modifier.width(12.dp))

                                Column {
                                    Text(
                                        text = assignment.title,
                                        style = MaterialTheme.typography.titleSmall,
                                        fontWeight = FontWeight.Bold,
                                        maxLines = 1
                                    )
                                    Text(
                                        text = "${course?.name ?: "Course"} • ${assignment.maxPoints.toInt()} pts",
                                        style = MaterialTheme.typography.bodySmall,
                                        color = ClassroomPrimary,
                                        fontWeight = FontWeight.SemiBold
                                    )
                                    if (assignment.dueDate != null) {
                                        Text(
                                            text = "Due ${dateFormatter.format(Date(assignment.dueDate))}",
                                            style = MaterialTheme.typography.bodySmall,
                                            color = MaterialTheme.colorScheme.onSurfaceVariant
                                        )
                                    }
                                }
                            }

                            // Status badge on right
                            if (isPending) {
                                Surface(
                                    shape = RoundedCornerShape(8.dp),
                                    color = StatusQueuedOffline.copy(alpha = 0.15f)
                                ) {
                                    Row(
                                        modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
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
                                    shape = RoundedCornerShape(8.dp),
                                    color = StatusGraded.copy(alpha = 0.15f)
                                ) {
                                    Text(
                                        text = "${sub.assignedGrade.toInt()}/${assignment.maxPoints.toInt()}",
                                        style = MaterialTheme.typography.labelSmall,
                                        color = StatusGraded,
                                        fontWeight = FontWeight.Bold,
                                        modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp)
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
