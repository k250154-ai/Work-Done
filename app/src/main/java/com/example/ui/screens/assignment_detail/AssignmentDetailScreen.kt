package com.example.ui.screens.assignment_detail

import android.content.Intent
import android.net.Uri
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
import androidx.compose.material.icons.automirrored.filled.OpenInNew
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material.icons.filled.Save
import androidx.compose.material.icons.filled.Send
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
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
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
import com.example.ui.dialogs.materialMeta
import com.example.ui.dialogs.materialTypeIcon
import com.example.ui.theme.AmberTertiary
import com.example.ui.theme.CoralError
import com.example.ui.theme.MintSageContainer
import com.example.ui.theme.MintSageOnContainer
import com.example.ui.theme.MintSagePrimary
import com.example.ui.theme.StatusAssigned
import com.example.ui.theme.StatusAssignedContainer
import com.example.ui.theme.StatusGraded
import com.example.ui.theme.StatusGradedContainer
import com.example.ui.theme.StatusMissing
import com.example.ui.theme.StatusMissingContainer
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
    val assignment by remember(assignmentId) { viewModel.getAssignment(assignmentId) }.collectAsState(initial = null)
    val submission by remember(assignmentId) { viewModel.getSubmission(assignmentId) }.collectAsState(initial = null)
    val materials by remember(assignmentId) { viewModel.getMaterialsForParent(assignmentId) }.collectAsState(initial = emptyList())
    val courseId = assignment?.courseId.orEmpty()
    val course by remember(courseId) { viewModel.getCourse(courseId) }.collectAsState(initial = null)

    val currentAssignment = assignment ?: return

    val savedResponseText = submission?.studentResponseText ?: ""
    var responseText by remember(savedResponseText) {
        mutableStateOf(savedResponseText)
    }
    val hasUnsavedNotes = responseText != savedResponseText

    var commentText by remember { mutableStateOf("") }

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

    val dateFormatter = remember { SimpleDateFormat("EEEE, MMM d 'at' h:mm a", Locale.getDefault()) }
    val commentTimeFormatter = remember { SimpleDateFormat("h:mm a", Locale.getDefault()) }
    val scrollState = rememberScrollState()

    val isTurnedIn = submission?.state == "TURNED_IN" || currentAssignment.submissionStatus == "TURNED_IN"
    val isGraded = submission?.state == "RETURNED" || currentAssignment.submissionStatus == "GRADED"
    val isMissing = !isTurnedIn && !isGraded &&
        currentAssignment.dueDate != null && currentAssignment.dueDate < System.currentTimeMillis()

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
                        isGraded -> Triple(
                            StatusGraded,
                            StatusGradedContainer,
                            "Graded: ${submission?.assignedGrade?.toInt() ?: currentAssignment.maxPoints.toInt()}/${currentAssignment.maxPoints.toInt()}"
                        )
                        isTurnedIn -> Triple(StatusTurnedIn, StatusTurnedInContainer, "Turned In")
                        isMissing -> Triple(StatusMissing, StatusMissingContainer, "Missing")
                        else -> Triple(StatusAssigned, StatusAssignedContainer, "Assigned")
                    }

                    Surface(
                        shape = RoundedCornerShape(12.dp),
                        color = badgeBg,
                        modifier = Modifier.padding(start = 8.dp)
                    ) {
                        Text(
                            text = badgeText,
                            style = MaterialTheme.typography.labelSmall,
                            fontWeight = FontWeight.Bold,
                            color = badgeColor,
                            modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp)
                        )
                    }
                }

                if (currentAssignment.dueDate != null) {
                    Spacer(modifier = Modifier.height(10.dp))
                    Text(
                        text = "Due: ${dateFormatter.format(Date(currentAssignment.dueDate))}",
                        style = MaterialTheme.typography.bodySmall,
                        color = if (isMissing) CoralError else AmberTertiary,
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
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Icon(
                                    imageVector = materialTypeIcon(material.fileType),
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
                                        text = materialMeta(material),
                                        style = MaterialTheme.typography.bodySmall,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }

        // Your Work Card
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

                    if (isTurnedIn) {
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

                Button(
                    onClick = {
                        val link = currentAssignment.alternateLink.ifBlank { course?.alternateLink.orEmpty() }
                        if (link.isBlank()) {
                            viewModel.notifyMessage("No Classroom link for this item")
                        } else {
                            runCatching {
                                context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(link)))
                            }.onFailure {
                                viewModel.notifyMessage("No browser or Classroom app available to open link")
                            }
                        }
                    },
                    colors = ButtonDefaults.buttonColors(
                        containerColor = MintSageContainer,
                        contentColor = MintSageOnContainer
                    ),
                    shape = RoundedCornerShape(14.dp),
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(48.dp)
                        .testTag("open_in_classroom_button")
                ) {
                    Icon(
                        imageVector = Icons.AutoMirrored.Filled.OpenInNew,
                        contentDescription = null,
                        modifier = Modifier.size(18.dp)
                    )
                    Spacer(modifier = Modifier.width(8.dp))
                    Text("Open in Google Classroom", fontWeight = FontWeight.Bold)
                }

                Spacer(modifier = Modifier.height(16.dp))

                OutlinedTextField(
                    value = responseText,
                    onValueChange = { responseText = it },
                    label = { Text("My notes") },
                    supportingText = { Text("Saved only on this phone") },
                    modifier = Modifier
                        .fillMaxWidth()
                        .testTag("student_response_input"),
                    shape = RoundedCornerShape(14.dp),
                    minLines = 3,
                    maxLines = 6
                )

                Spacer(modifier = Modifier.height(8.dp))

                if (hasUnsavedNotes) {
                    Button(
                        onClick = {
                            viewModel.saveDraft(
                                currentAssignment.courseId,
                                currentAssignment.id,
                                responseText,
                                emptyList()
                            )
                        },
                        colors = ButtonDefaults.buttonColors(
                            containerColor = MintSagePrimary,
                            contentColor = MaterialTheme.colorScheme.onPrimary
                        ),
                        shape = RoundedCornerShape(14.dp),
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(48.dp)
                            .testTag("save_draft_button")
                    ) {
                        Icon(
                            imageVector = Icons.Default.Save,
                            contentDescription = null,
                            modifier = Modifier.size(16.dp)
                        )
                        Spacer(modifier = Modifier.width(6.dp))
                        Text("Save notes", fontWeight = FontWeight.Bold)
                    }
                } else {
                    OutlinedButton(
                        onClick = {
                            viewModel.saveDraft(
                                currentAssignment.courseId,
                                currentAssignment.id,
                                responseText,
                                emptyList()
                            )
                        },
                        enabled = responseText.isNotBlank(),
                        shape = RoundedCornerShape(14.dp),
                        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outline),
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(48.dp)
                            .testTag("save_draft_button")
                    ) {
                        Icon(
                            imageVector = if (savedResponseText.isNotBlank()) Icons.Default.CheckCircle else Icons.Default.Save,
                            contentDescription = null,
                            modifier = Modifier.size(16.dp)
                        )
                        Spacer(modifier = Modifier.width(6.dp))
                        Text(if (savedResponseText.isNotBlank()) "Notes saved" else "Save notes")
                    }
                }
            }
        }

        // Private Notes Section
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
                        text = "Private notes",
                        style = MaterialTheme.typography.titleSmall,
                        fontWeight = FontWeight.Bold
                    )
                }
                Spacer(modifier = Modifier.height(4.dp))
                Text(
                    text = "Only visible to you on this phone — post real comments to your teacher in Classroom.",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )

                Spacer(modifier = Modifier.height(10.dp))

                if (privateComments.isNotEmpty()) {
                    privateComments.forEach { comment ->
                        val author = comment.optString("author", "Note")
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
                        placeholder = { Text("Add a private note...") },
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
                                viewModel.addPrivateComment(currentAssignment.id, commentText.trim())
                                commentText = ""
                            }
                        },
                        enabled = commentText.isNotBlank(),
                        modifier = Modifier
                            .size(48.dp)
                            .testTag("send_comment_button")
                    ) {
                        Icon(
                            imageVector = Icons.Default.Send,
                            contentDescription = "Save private note",
                            tint = if (commentText.isNotBlank()) MintSagePrimary else MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.45f)
                        )
                    }
                }
            }
        }

        Spacer(modifier = Modifier.height(20.dp))
    }
}
