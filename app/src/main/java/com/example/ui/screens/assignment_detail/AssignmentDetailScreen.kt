package com.example.ui.screens.assignment_detail

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Assignment
import androidx.compose.material.icons.filled.AttachFile
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.CloudDone
import androidx.compose.material.icons.filled.CloudQueue
import androidx.compose.material.icons.filled.Description
import androidx.compose.material.icons.filled.Link
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material.icons.filled.PictureAsPdf
import androidx.compose.material.icons.filled.Save
import androidx.compose.material.icons.filled.Send
import androidx.compose.material.icons.filled.Undo
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.Divider
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.example.data.local.entities.CourseMaterialEntity
import com.example.ui.ClassroomViewModel
import com.example.ui.theme.ClassroomPrimary
import com.example.ui.theme.ClassroomSecondary
import com.example.ui.theme.ClassroomTertiary
import com.example.ui.theme.StatusAssigned
import com.example.ui.theme.StatusGraded
import com.example.ui.theme.StatusQueuedOffline
import com.example.ui.theme.StatusTurnedIn
import org.json.JSONArray
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

@Composable
fun AssignmentDetailScreen(
    assignmentId: String,
    viewModel: ClassroomViewModel,
    modifier: Modifier = Modifier
) {
    val assignment by viewModel.getAssignment(assignmentId).collectAsState(initial = null)
    val submission by viewModel.getSubmission(assignmentId).collectAsState(initial = null)
    val materials by viewModel.getMaterialsForParent(assignmentId).collectAsState(initial = emptyList())
    val isOnline by viewModel.isOnline.collectAsState()

    val currentAssignment = assignment ?: return

    var responseText by remember(submission?.studentResponseText) {
        mutableStateOf(submission?.studentResponseText ?: "")
    }

    var commentText by remember { mutableStateOf("") }
    var showAddAttachmentDialog by remember { mutableStateOf(false) }
    var newAttachmentName by remember { mutableStateOf("") }

    val attachedFiles = remember(submission?.attachmentsJson) {
        val list = mutableStateListOf<String>()
        try {
            val jsonArr = JSONArray(submission?.attachmentsJson ?: "[]")
            for (i in 0 until jsonArr.length()) {
                list.add(jsonArr.getString(i))
            }
        } catch (_: Exception) {}
        list
    }

    val privateComments = remember(submission?.privateCommentsJson) {
        val list = mutableListOf<JSONObject>()
        try {
            val jsonArr = JSONArray(submission?.privateCommentsJson ?: "[]")
            for (i in 0 until jsonArr.length()) {
                list.add(jsonArr.getJSONObject(i))
            }
        } catch (_: Exception) {}
        list
    }

    val dateFormatter = SimpleDateFormat("EEEE, MMM d 'at' h:mm a", Locale.getDefault())
    val commentTimeFormatter = SimpleDateFormat("h:mm a", Locale.getDefault())
    val scrollState = rememberScrollState()

    val isTurnedIn = submission?.state == "TURNED_IN" || currentAssignment.submissionStatus == "TURNED_IN"
    val isGraded = submission?.state == "RETURNED" || currentAssignment.submissionStatus == "GRADED"
    val isPendingSync = submission?.syncState?.startsWith("PENDING") == true

    Column(
        modifier = modifier
            .fillMaxSize()
            .verticalScroll(scrollState)
            .padding(16.dp)
            .testTag("assignment_detail_screen"),
        verticalArrangement = Arrangement.spacedBy(16.dp)
    ) {
        // Assignment Title & Due Date Card
        Surface(
            shape = RoundedCornerShape(16.dp),
            color = MaterialTheme.colorScheme.surface,
            tonalElevation = 2.dp,
            modifier = Modifier.fillMaxWidth()
        ) {
            Column(modifier = Modifier.padding(18.dp)) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.Top
                ) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text(
                            text = currentAssignment.title,
                            style = MaterialTheme.typography.titleLarge,
                            fontWeight = FontWeight.Bold
                        )
                        Spacer(modifier = Modifier.height(4.dp))
                        Text(
                            text = "${currentAssignment.topic} • ${currentAssignment.maxPoints.toInt()} points",
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                    }

                    // Status Badge
                    Surface(
                        shape = RoundedCornerShape(12.dp),
                        color = when {
                            isPendingSync -> StatusQueuedOffline.copy(alpha = 0.15f)
                            isGraded -> StatusGraded.copy(alpha = 0.15f)
                            isTurnedIn -> StatusTurnedIn.copy(alpha = 0.15f)
                            else -> StatusAssigned.copy(alpha = 0.15f)
                        }
                    ) {
                        Row(
                            modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            if (isPendingSync) {
                                Icon(
                                    imageVector = Icons.Default.CloudQueue,
                                    contentDescription = null,
                                    tint = StatusQueuedOffline,
                                    modifier = Modifier.size(14.dp)
                                )
                                Spacer(modifier = Modifier.width(4.dp))
                            }
                            Text(
                                text = when {
                                    isPendingSync -> "Queued Offline"
                                    isGraded -> "Graded: ${submission?.assignedGrade?.toInt() ?: currentAssignment.maxPoints.toInt()}/${currentAssignment.maxPoints.toInt()}"
                                    isTurnedIn -> "Turned In"
                                    else -> "Assigned"
                                },
                                style = MaterialTheme.typography.labelSmall,
                                fontWeight = FontWeight.Bold,
                                color = when {
                                    isPendingSync -> StatusQueuedOffline
                                    isGraded -> StatusGraded
                                    isTurnedIn -> StatusTurnedIn
                                    else -> StatusAssigned
                                }
                            )
                        }
                    }
                }

                if (currentAssignment.dueDate != null) {
                    Spacer(modifier = Modifier.height(10.dp))
                    Text(
                        text = "Due: ${dateFormatter.format(Date(currentAssignment.dueDate))}",
                        style = MaterialTheme.typography.bodySmall,
                        color = ClassroomTertiary,
                        fontWeight = FontWeight.SemiBold
                    )
                }

                HorizontalDivider(modifier = Modifier.padding(vertical = 12.dp))

                // Assignment Description / Instructions
                Text(
                    text = "Instructions",
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = FontWeight.Bold,
                    color = ClassroomPrimary
                )
                Spacer(modifier = Modifier.height(6.dp))
                Text(
                    text = currentAssignment.description,
                    style = MaterialTheme.typography.bodyMedium,
                    lineHeight = 22.sp
                )
            }
        }

        // Materials & Attached Teacher Files
        if (materials.isNotEmpty()) {
            Surface(
                shape = RoundedCornerShape(16.dp),
                color = MaterialTheme.colorScheme.surface,
                tonalElevation = 2.dp,
                modifier = Modifier.fillMaxWidth()
            ) {
                Column(modifier = Modifier.padding(18.dp)) {
                    Text(
                        text = "Reference Materials (${materials.size})",
                        style = MaterialTheme.typography.titleSmall,
                        fontWeight = FontWeight.Bold,
                        color = ClassroomPrimary
                    )
                    Spacer(modifier = Modifier.height(10.dp))

                    materials.forEach { material ->
                        Surface(
                            shape = RoundedCornerShape(12.dp),
                            color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.5f),
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(vertical = 4.dp)
                                .clip(RoundedCornerShape(12.dp))
                                .clickable { viewModel.openMaterialPreview(material) }
                                .testTag("open_material_${material.id}")
                        ) {
                            Row(
                                modifier = Modifier.padding(12.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.SpaceBetween
                            ) {
                                Row(
                                    verticalAlignment = Alignment.CenterVertically,
                                    modifier = Modifier.weight(1f)
                                ) {
                                    Icon(
                                        imageVector = if (material.fileType == "PDF")
                                            Icons.Default.PictureAsPdf
                                        else
                                            Icons.Default.Description,
                                        contentDescription = null,
                                        tint = if (material.fileType == "PDF") Color(0xFFD93025) else ClassroomPrimary,
                                        modifier = Modifier.size(22.dp)
                                    )
                                    Spacer(modifier = Modifier.width(10.dp))
                                    Column {
                                        Text(
                                            text = material.title,
                                            style = MaterialTheme.typography.bodyMedium,
                                            fontWeight = FontWeight.SemiBold
                                        )
                                        Text(
                                            text = "${material.fileType} • ${material.fileSize} • Tap to read offline",
                                            style = MaterialTheme.typography.bodySmall,
                                            color = MaterialTheme.colorScheme.onSurfaceVariant
                                        )
                                    }
                                }

                                Icon(
                                    imageVector = Icons.Default.CheckCircle,
                                    contentDescription = "Cached",
                                    tint = ClassroomPrimary,
                                    modifier = Modifier.size(16.dp)
                                )
                            }
                        }
                    }
                }
            }
        }

        // Student Work Submission Card
        Surface(
            shape = RoundedCornerShape(16.dp),
            color = MaterialTheme.colorScheme.surface,
            tonalElevation = 3.dp,
            modifier = Modifier.fillMaxWidth()
        ) {
            Column(modifier = Modifier.padding(18.dp)) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(
                        text = "Your Work",
                        style = MaterialTheme.typography.titleMedium,
                        fontWeight = FontWeight.Bold
                    )

                    if (isPendingSync) {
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
                                    text = "Auto-sync on connect",
                                    style = MaterialTheme.typography.labelSmall,
                                    color = ClassroomTertiary,
                                    fontWeight = FontWeight.Bold
                                )
                            }
                        }
                    } else if (isTurnedIn) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Icon(
                                imageVector = Icons.Default.CheckCircle,
                                contentDescription = null,
                                tint = StatusTurnedIn,
                                modifier = Modifier.size(16.dp)
                            )
                            Spacer(modifier = Modifier.width(4.dp))
                            Text(
                                text = "Submitted",
                                style = MaterialTheme.typography.labelSmall,
                                color = StatusTurnedIn,
                                fontWeight = FontWeight.Bold
                            )
                        }
                    }
                }

                Spacer(modifier = Modifier.height(12.dp))

                // Student response text / answer
                OutlinedTextField(
                    value = responseText,
                    onValueChange = { responseText = it },
                    label = { Text("Response / Solution Notes") },
                    placeholder = { Text("Type your answer, solution code, or submission notes here...") },
                    modifier = Modifier
                        .fillMaxWidth()
                        .testTag("student_response_input"),
                    shape = RoundedCornerShape(12.dp),
                    minLines = 3,
                    maxLines = 6,
                    enabled = !isTurnedIn || isPendingSync
                )

                Spacer(modifier = Modifier.height(12.dp))

                // Attached Files / Links
                if (attachedFiles.isNotEmpty()) {
                    Text(
                        text = "Attached Files & Links",
                        style = MaterialTheme.typography.labelMedium,
                        fontWeight = FontWeight.SemiBold,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                    Spacer(modifier = Modifier.height(6.dp))
                    attachedFiles.forEach { file ->
                        Surface(
                            shape = RoundedCornerShape(8.dp),
                            color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.5f),
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(vertical = 3.dp)
                        ) {
                            Row(
                                modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Icon(
                                    imageVector = Icons.Default.AttachFile,
                                    contentDescription = null,
                                    tint = ClassroomPrimary,
                                    modifier = Modifier.size(16.dp)
                                )
                                Spacer(modifier = Modifier.width(8.dp))
                                Text(
                                    text = file,
                                    style = MaterialTheme.typography.bodySmall,
                                    fontWeight = FontWeight.Medium
                                )
                            }
                        }
                    }
                    Spacer(modifier = Modifier.height(8.dp))
                }

                // Add Attachment button
                if (!isTurnedIn || isPendingSync) {
                    OutlinedButton(
                        onClick = { showAddAttachmentDialog = true },
                        shape = RoundedCornerShape(10.dp),
                        modifier = Modifier.fillMaxWidth().testTag("add_attachment_button")
                    ) {
                        Icon(
                            imageVector = Icons.Default.Add,
                            contentDescription = null,
                            modifier = Modifier.size(16.dp)
                        )
                        Spacer(modifier = Modifier.width(6.dp))
                        Text("Add or Create Attachment")
                    }
                    Spacer(modifier = Modifier.height(12.dp))
                }

                // Submission action buttons
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(10.dp)
                ) {
                    if (!isTurnedIn) {
                        OutlinedButton(
                            onClick = {
                                viewModel.saveDraft(
                                    currentAssignment.courseId,
                                    currentAssignment.id,
                                    responseText,
                                    attachedFiles
                                )
                            },
                            shape = RoundedCornerShape(12.dp),
                            modifier = Modifier.weight(1f).testTag("save_draft_button")
                        ) {
                            Icon(
                                imageVector = Icons.Default.Save,
                                contentDescription = null,
                                modifier = Modifier.size(16.dp)
                            )
                            Spacer(modifier = Modifier.width(6.dp))
                            Text("Save Draft")
                        }

                        Button(
                            onClick = {
                                viewModel.turnIn(
                                    currentAssignment.courseId,
                                    currentAssignment.id,
                                    responseText,
                                    attachedFiles
                                )
                            },
                            colors = ButtonDefaults.buttonColors(containerColor = ClassroomPrimary),
                            shape = RoundedCornerShape(12.dp),
                            modifier = Modifier.weight(1f).testTag("turn_in_button")
                        ) {
                            Icon(
                                imageVector = Icons.Default.CloudDone,
                                contentDescription = null,
                                modifier = Modifier.size(16.dp)
                            )
                            Spacer(modifier = Modifier.width(6.dp))
                            Text(if (isOnline) "Turn In" else "Turn In Offline")
                        }
                    } else {
                        OutlinedButton(
                            onClick = {
                                viewModel.unsubmit(currentAssignment.courseId, currentAssignment.id)
                            },
                            shape = RoundedCornerShape(12.dp),
                            modifier = Modifier.fillMaxWidth().testTag("unsubmit_button")
                        ) {
                            Icon(
                                imageVector = Icons.Default.Undo,
                                contentDescription = null,
                                modifier = Modifier.size(16.dp)
                            )
                            Spacer(modifier = Modifier.width(6.dp))
                            Text("Unsubmit Work")
                        }
                    }
                }
            }
        }

        // Private Comments Section
        Surface(
            shape = RoundedCornerShape(16.dp),
            color = MaterialTheme.colorScheme.surface,
            tonalElevation = 2.dp,
            modifier = Modifier.fillMaxWidth()
        ) {
            Column(modifier = Modifier.padding(18.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Icon(
                        imageVector = Icons.Default.Lock,
                        contentDescription = null,
                        tint = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.size(16.dp)
                    )
                    Spacer(modifier = Modifier.width(6.dp))
                    Text(
                        text = "Private Comments",
                        style = MaterialTheme.typography.titleSmall,
                        fontWeight = FontWeight.Bold
                    )
                }

                Spacer(modifier = Modifier.height(10.dp))

                if (privateComments.isNotEmpty()) {
                    privateComments.forEach { comment ->
                        val author = comment.optString("author", "Comment")
                        val text = comment.optString("text", "")
                        val ts = comment.optLong("timestamp", System.currentTimeMillis())

                        Surface(
                            shape = RoundedCornerShape(10.dp),
                            color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.45f),
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(vertical = 4.dp)
                        ) {
                            Column(modifier = Modifier.padding(10.dp)) {
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.SpaceBetween
                                ) {
                                    Text(
                                        text = author,
                                        style = MaterialTheme.typography.labelSmall,
                                        fontWeight = FontWeight.Bold,
                                        color = ClassroomPrimary
                                    )
                                    Text(
                                        text = commentTimeFormatter.format(Date(ts)),
                                        style = MaterialTheme.typography.labelSmall,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant
                                    )
                                }
                                Spacer(modifier = Modifier.height(4.dp))
                                Text(
                                    text = text,
                                    style = MaterialTheme.typography.bodySmall
                                )
                            }
                        }
                    }
                    Spacer(modifier = Modifier.height(8.dp))
                }

                // Add comment input
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    OutlinedTextField(
                        value = commentText,
                        onValueChange = { commentText = it },
                        placeholder = { Text("Add private comment to teacher...") },
                        modifier = Modifier
                            .weight(1f)
                            .testTag("private_comment_input"),
                        shape = RoundedCornerShape(12.dp),
                        singleLine = true
                    )
                    Spacer(modifier = Modifier.width(8.dp))
                    IconButton(
                        onClick = {
                            if (commentText.isNotBlank()) {
                                viewModel.addPrivateComment(currentAssignment.id, commentText)
                                commentText = ""
                            }
                        },
                        modifier = Modifier.testTag("send_comment_button")
                    ) {
                        Icon(
                            imageVector = Icons.Default.Send,
                            contentDescription = "Send private comment",
                            tint = ClassroomPrimary
                        )
                    }
                }
            }
        }

        Spacer(modifier = Modifier.height(20.dp))
    }

    // Add Attachment Dialog
    if (showAddAttachmentDialog) {
        AlertDialog(
            onDismissRequest = { showAddAttachmentDialog = false },
            title = { Text("Add Attachment") },
            text = {
                Column {
                    Text(
                        text = "Enter a file name or Drive document title to attach to your submission:",
                        style = MaterialTheme.typography.bodySmall
                    )
                    Spacer(modifier = Modifier.height(10.dp))
                    OutlinedTextField(
                        value = newAttachmentName,
                        onValueChange = { newAttachmentName = it },
                        placeholder = { Text("e.g. My_Lab_Solution.pdf or drive.google.com/...") },
                        modifier = Modifier.fillMaxWidth(),
                        shape = RoundedCornerShape(10.dp),
                        singleLine = true
                    )
                }
            },
            confirmButton = {
                Button(
                    onClick = {
                        if (newAttachmentName.isNotBlank()) {
                            attachedFiles.add(newAttachmentName.trim())
                            newAttachmentName = ""
                        }
                        showAddAttachmentDialog = false
                    },
                    colors = ButtonDefaults.buttonColors(containerColor = ClassroomPrimary)
                ) {
                    Text("Attach")
                }
            },
            dismissButton = {
                TextButton(onClick = { showAddAttachmentDialog = false }) {
                    Text("Cancel")
                }
            }
        )
    }
}
