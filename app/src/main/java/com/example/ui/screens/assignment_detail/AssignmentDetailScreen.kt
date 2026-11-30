package com.example.ui.screens.assignment_detail

import android.provider.OpenableColumns
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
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
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.AttachFile
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.CloudDone
import androidx.compose.material.icons.filled.CloudQueue
import androidx.compose.material.icons.filled.Description
import androidx.compose.material.icons.filled.FolderOpen
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material.icons.filled.PictureAsPdf
import androidx.compose.material.icons.filled.Save
import androidx.compose.material.icons.filled.Send
import androidx.compose.material.icons.filled.Undo
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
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
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.example.ui.ClassroomViewModel
import com.example.ui.components.pressScaleClickable
import com.example.ui.theme.AmberContainer
import com.example.ui.theme.AmberTertiary
import com.example.ui.theme.CoralError
import com.example.ui.theme.MintSageOnPrimary
import com.example.ui.theme.MintSagePrimary
import com.example.ui.theme.StatusAssigned
import com.example.ui.theme.StatusAssignedContainer
import com.example.ui.theme.StatusGraded
import com.example.ui.theme.StatusGradedContainer
import com.example.ui.theme.StatusQueuedContainer
import com.example.ui.theme.StatusQueuedOffline
import com.example.ui.theme.StatusTurnedIn
import com.example.ui.theme.StatusTurnedInContainer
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
    val context = LocalContext.current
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

    val documentPickerLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.OpenDocument()
    ) { uri ->
        if (uri != null) {
            var fileName: String? = null
            context.contentResolver.query(uri, null, null, null, null)?.use { cursor ->
                val nameIndex = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                if (nameIndex >= 0 && cursor.moveToFirst()) {
                    fileName = cursor.getString(nameIndex)
                }
            }
            val display = fileName ?: uri.lastPathSegment ?: "Attached_File"
            if (!attachedFiles.contains(display)) {
                attachedFiles.add(display)
            }
            showAddAttachmentDialog = false
        }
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
        // Assignment Header & Instructions
        Surface(
            shape = RoundedCornerShape(20.dp),
            color = MaterialTheme.colorScheme.surface,
            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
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

                    val (badgeColor, badgeBg, badgeText) = when {
                        isPendingSync -> Triple(StatusQueuedOffline, StatusQueuedContainer, "Queued Offline")
                        isGraded -> Triple(
                            StatusGraded,
                            StatusGradedContainer,
                            "Graded: ${submission?.assignedGrade?.toInt() ?: currentAssignment.maxPoints.toInt()}/${currentAssignment.maxPoints.toInt()}"
                        )
                        isTurnedIn -> Triple(StatusTurnedIn, StatusTurnedInContainer, "Turned In")
                        else -> Triple(StatusAssigned, StatusAssignedContainer, "Assigned")
                    }

                    Surface(
                        shape = RoundedCornerShape(12.dp),
                        color = badgeBg
                    ) {
                        Row(
                            modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            if (isPendingSync) {
                                Icon(
                                    imageVector = Icons.Default.CloudQueue,
                                    contentDescription = null,
                                    tint = badgeColor,
                                    modifier = Modifier.size(14.dp)
                                )
                                Spacer(modifier = Modifier.width(4.dp))
                            }
                            Text(
                                text = badgeText,
                                style = MaterialTheme.typography.labelSmall,
                                fontWeight = FontWeight.Bold,
                                color = badgeColor
                            )
                        }
                    }
                }

                if (currentAssignment.dueDate != null) {
                    Spacer(modifier = Modifier.height(10.dp))
                    Text(
                        text = "Due: ${dateFormatter.format(Date(currentAssignment.dueDate))}",
                        style = MaterialTheme.typography.bodySmall,
                        color = AmberTertiary,
                        fontWeight = FontWeight.SemiBold
                    )
                }

                HorizontalDivider(
                    modifier = Modifier.padding(vertical = 14.dp),
                    color = MaterialTheme.colorScheme.outlineVariant
                )

                Text(
                    text = "Instructions",
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = FontWeight.Bold,
                    color = MintSagePrimary
                )
                Spacer(modifier = Modifier.height(6.dp))
                Text(
                    text = currentAssignment.description.ifBlank { "No additional instructions provided." },
                    style = MaterialTheme.typography.bodyMedium,
                    lineHeight = 22.sp
                )
            }
        }

        // Reference Materials
        if (materials.isNotEmpty()) {
            Surface(
                shape = RoundedCornerShape(20.dp),
                color = MaterialTheme.colorScheme.surface,
                border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                modifier = Modifier.fillMaxWidth()
            ) {
                Column(modifier = Modifier.padding(18.dp)) {
                    Text(
                        text = "Reference Materials (${materials.size})",
                        style = MaterialTheme.typography.titleSmall,
                        fontWeight = FontWeight.Bold,
                        color = MintSagePrimary
                    )
                    Spacer(modifier = Modifier.height(10.dp))

                    materials.forEach { material ->
                        Surface(
                            shape = RoundedCornerShape(14.dp),
                            color = MaterialTheme.colorScheme.surfaceContainer,
                            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(vertical = 4.dp)
                                .clip(RoundedCornerShape(14.dp))
                                .pressScaleClickable { viewModel.openMaterialPreview(material) }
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
                                        tint = if (material.fileType == "PDF") CoralError else MintSagePrimary,
                                        modifier = Modifier.size(22.dp)
                                    )
                                    Spacer(modifier = Modifier.width(10.dp))
                                    Column {
                                        Text(
                                            text = material.title,
                                            style = MaterialTheme.typography.bodyMedium,
                                            fontWeight = FontWeight.SemiBold,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis
                                        )
                                        Text(
                                            text = "${material.fileType} • ${material.fileSize} • Tap to read",
                                            style = MaterialTheme.typography.bodySmall,
                                            color = MaterialTheme.colorScheme.onSurfaceVariant
                                        )
                                    }
                                }

                                Icon(
                                    imageVector = Icons.Default.CheckCircle,
                                    contentDescription = "Cached",
                                    tint = MintSagePrimary,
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
            shape = RoundedCornerShape(20.dp),
            color = MaterialTheme.colorScheme.surface,
            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outline),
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
                                    text = "Auto-sync on connect",
                                    style = MaterialTheme.typography.labelSmall,
                                    color = AmberTertiary,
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

                OutlinedTextField(
                    value = responseText,
                    onValueChange = { responseText = it },
                    label = { Text("Response / Solution Notes") },
                    placeholder = { Text("Type your answer or submission notes here...") },
                    modifier = Modifier
                        .fillMaxWidth()
                        .testTag("student_response_input"),
                    shape = RoundedCornerShape(14.dp),
                    minLines = 3,
                    maxLines = 6,
                    enabled = !isTurnedIn || isPendingSync
                )

                Spacer(modifier = Modifier.height(12.dp))

                if (attachedFiles.isNotEmpty()) {
                    Text(
                        text = "Attached Files & Links",
                        style = MaterialTheme.typography.labelMedium,
                        fontWeight = FontWeight.SemiBold,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                    Spacer(modifier = Modifier.height(6.dp))
                    attachedFiles.forEachIndexed { index, file ->
                        Surface(
                            shape = RoundedCornerShape(10.dp),
                            color = MaterialTheme.colorScheme.surfaceContainer,
                            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(vertical = 3.dp)
                        ) {
                            Row(
                                modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.SpaceBetween
                            ) {
                                Row(
                                    verticalAlignment = Alignment.CenterVertically,
                                    modifier = Modifier.weight(1f)
                                ) {
                                    Icon(
                                        imageVector = Icons.Default.AttachFile,
                                        contentDescription = null,
                                        tint = MintSagePrimary,
                                        modifier = Modifier.size(16.dp)
                                    )
                                    Spacer(modifier = Modifier.width(8.dp))
                                    Text(
                                        text = file,
                                        style = MaterialTheme.typography.bodySmall,
                                        fontWeight = FontWeight.Medium,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis
                                    )
                                }
                                if (!isTurnedIn || isPendingSync) {
                                    IconButton(
                                        onClick = { attachedFiles.removeAt(index) },
                                        modifier = Modifier.size(32.dp)
                                    ) {
                                        Icon(
                                            imageVector = Icons.Default.Close,
                                            contentDescription = "Remove attachment",
                                            tint = MaterialTheme.colorScheme.onSurfaceVariant,
                                            modifier = Modifier.size(16.dp)
                                        )
                                    }
                                }
                            }
                        }
                    }
                    Spacer(modifier = Modifier.height(8.dp))
                }

                if (!isTurnedIn || isPendingSync) {
                    OutlinedButton(
                        onClick = { showAddAttachmentDialog = true },
                        shape = RoundedCornerShape(12.dp),
                        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outline),
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(46.dp)
                            .testTag("add_attachment_button")
                    ) {
                        Icon(
                            imageVector = Icons.Default.Add,
                            contentDescription = null,
                            modifier = Modifier.size(16.dp)
                        )
                        Spacer(modifier = Modifier.width(6.dp))
                        Text("Add File or Drive Link")
                    }
                    Spacer(modifier = Modifier.height(12.dp))
                }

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
                            shape = RoundedCornerShape(14.dp),
                            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outline),
                            modifier = Modifier
                                .weight(1f)
                                .height(48.dp)
                                .testTag("save_draft_button")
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
                            colors = ButtonDefaults.buttonColors(
                                containerColor = MintSagePrimary,
                                contentColor = MintSageOnPrimary
                            ),
                            shape = RoundedCornerShape(14.dp),
                            modifier = Modifier
                                .weight(1f)
                                .height(48.dp)
                                .testTag("turn_in_button")
                        ) {
                            Icon(
                                imageVector = Icons.Default.CloudDone,
                                contentDescription = null,
                                modifier = Modifier.size(16.dp)
                            )
                            Spacer(modifier = Modifier.width(6.dp))
                            Text(
                                text = if (isOnline) "Turn In" else "Turn In Offline",
                                fontWeight = FontWeight.Bold
                            )
                        }
                    } else {
                        OutlinedButton(
                            onClick = {
                                viewModel.unsubmit(currentAssignment.courseId, currentAssignment.id)
                            },
                            shape = RoundedCornerShape(14.dp),
                            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outline),
                            modifier = Modifier
                                .fillMaxWidth()
                                .height(48.dp)
                                .testTag("unsubmit_button")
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
            shape = RoundedCornerShape(20.dp),
            color = MaterialTheme.colorScheme.surface,
            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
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
                            shape = RoundedCornerShape(12.dp),
                            color = MaterialTheme.colorScheme.surfaceContainer,
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(vertical = 4.dp)
                        ) {
                            Column(modifier = Modifier.padding(12.dp)) {
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.SpaceBetween
                                ) {
                                    Text(
                                        text = author,
                                        style = MaterialTheme.typography.labelSmall,
                                        fontWeight = FontWeight.Bold,
                                        color = MintSagePrimary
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

                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    OutlinedTextField(
                        value = commentText,
                        onValueChange = { commentText = it },
                        placeholder = { Text("Add private note or comment...") },
                        modifier = Modifier
                            .weight(1f)
                            .testTag("private_comment_input"),
                        shape = RoundedCornerShape(14.dp),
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
                        modifier = Modifier
                            .size(48.dp)
                            .testTag("send_comment_button")
                    ) {
                        Icon(
                            imageVector = Icons.Default.Send,
                            contentDescription = "Send private comment",
                            tint = MintSagePrimary
                        )
                    }
                }
            }
        }

        Spacer(modifier = Modifier.height(20.dp))
    }

    if (showAddAttachmentDialog) {
        AlertDialog(
            onDismissRequest = { showAddAttachmentDialog = false },
            containerColor = MaterialTheme.colorScheme.surface,
            title = { Text("Add Attachment", fontWeight = FontWeight.Bold) },
            text = {
                Column {
                    OutlinedButton(
                        onClick = { documentPickerLauncher.launch(arrayOf("*/*")) },
                        shape = RoundedCornerShape(12.dp),
                        border = BorderStroke(1.dp, MintSagePrimary.copy(alpha = 0.5f)),
                        modifier = Modifier.fillMaxWidth()
                    ) {
                        Icon(
                            imageVector = Icons.Default.FolderOpen,
                            contentDescription = null,
                            tint = MintSagePrimary,
                            modifier = Modifier.size(18.dp)
                        )
                        Spacer(modifier = Modifier.width(8.dp))
                        Text("Pick File from Device", color = MintSagePrimary)
                    }

                    Spacer(modifier = Modifier.height(14.dp))
                    Text(
                        text = "Or enter a file title / Drive link:",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                    Spacer(modifier = Modifier.height(8.dp))
                    OutlinedTextField(
                        value = newAttachmentName,
                        onValueChange = { newAttachmentName = it },
                        placeholder = { Text("e.g. Lab_Solution.pdf or drive.google.com/...") },
                        modifier = Modifier.fillMaxWidth(),
                        shape = RoundedCornerShape(12.dp),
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
                    colors = ButtonDefaults.buttonColors(
                        containerColor = MintSagePrimary,
                        contentColor = MintSageOnPrimary
                    ),
                    shape = RoundedCornerShape(12.dp)
                ) {
                    Text("Attach", fontWeight = FontWeight.Bold)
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
