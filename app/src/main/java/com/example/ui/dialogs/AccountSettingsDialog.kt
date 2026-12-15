package com.example.ui.dialogs

import android.app.Activity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.IntentSenderRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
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
import androidx.compose.material.icons.automirrored.filled.OpenInNew
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.ContentCopy
import androidx.compose.material.icons.filled.ContentPaste
import androidx.compose.material.icons.filled.ExpandLess
import androidx.compose.material.icons.filled.ExpandMore
import androidx.compose.material.icons.filled.Key
import androidx.compose.material.icons.filled.Logout
import androidx.compose.material.icons.filled.School
import androidx.compose.material.icons.filled.Sync
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import coil.compose.AsyncImage
import com.example.BuildConfig
import com.example.R
import com.example.auth.ClassroomAuthOutcome
import com.example.auth.GoogleClassroomAuthManager
import com.example.data.preferences.GoogleAccountState
import com.example.ui.theme.AmberContainer
import com.example.ui.theme.AmberOnContainer
import com.example.ui.theme.AmberTertiary
import com.example.ui.theme.MintSageContainer
import com.example.ui.theme.MintSageOnPrimary
import com.example.ui.theme.MintSagePrimary
import com.example.ui.theme.SkySecondary
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

@Composable
fun AccountSettingsDialog(
    isOpen: Boolean,
    accountState: GoogleAccountState,
    isSimulatedOffline: Boolean,
    isSyncing: Boolean,
    onConnectToken: (token: String, email: String?, name: String?, avatar: String?) -> Unit,
    onDisconnectAccount: () -> Unit,
    onManualSync: () -> Unit,
    onToggleOfflineMode: () -> Unit,
    onDismiss: () -> Unit
) {
    if (!isOpen) return

    val context = LocalContext.current
    val activity = context as? Activity
    val clipboard = LocalClipboardManager.current
    val coroutineScope = rememberCoroutineScope()

    var isAuthorizing by remember { mutableStateOf(false) }
    var isBrowserAuthorizing by remember { mutableStateOf(false) }
    var browserAuthJob by remember { mutableStateOf<Job?>(null) }
    var authStatusError by remember { mutableStateOf<String?>(null) }
    var showTokenFallback by remember { mutableStateOf(false) }
    var showAndroidSetupDetails by remember { mutableStateOf(false) }

    var emailInput by remember(accountState.email) {
        mutableStateOf(accountState.email)
    }
    var tokenInput by remember(accountState.accessToken) {
        mutableStateOf(accountState.accessToken ?: "")
    }

    val consentLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.StartIntentSenderForResult()
    ) { activityResult ->
        if (activity == null) {
            isAuthorizing = false
            return@rememberLauncherForActivityResult
        }
        when (
            val outcome = GoogleClassroomAuthManager.extractAuthorizationFromIntent(
                activity = activity,
                resultCode = activityResult.resultCode,
                data = activityResult.data
            )
        ) {
            is ClassroomAuthOutcome.Authorized -> {
                isAuthorizing = false
                authStatusError = null
                onConnectToken(outcome.accessToken, null, null, null)
                onDismiss()
            }
            is ClassroomAuthOutcome.Failure -> {
                isAuthorizing = false
                authStatusError = outcome.message
                if (outcome.isSetupError) {
                    showAndroidSetupDetails = true
                }
            }
            is ClassroomAuthOutcome.NeedsConsent -> {
                isAuthorizing = false
            }
        }
    }

    fun launchGoogleClassroomSignIn() {
        if (activity == null) {
            authStatusError = "Unable to access Activity for Google Sign-In."
            return
        }
        coroutineScope.launch {
            isAuthorizing = true
            authStatusError = null

            when (val authOutcome = GoogleClassroomAuthManager.authorizeClassroomAccess(activity)) {
                is ClassroomAuthOutcome.Authorized -> {
                    isAuthorizing = false
                    onConnectToken(authOutcome.accessToken, null, null, null)
                    onDismiss()
                }
                is ClassroomAuthOutcome.NeedsConsent -> {
                    consentLauncher.launch(
                        IntentSenderRequest.Builder(authOutcome.pendingIntent.intentSender).build()
                    )
                }
                is ClassroomAuthOutcome.Failure -> {
                    isAuthorizing = false
                    authStatusError = authOutcome.message
                    if (authOutcome.isSetupError) {
                        showAndroidSetupDetails = true
                    }
                }
            }
        }
    }

    fun launchBrowserLoopbackSignIn() {
        if (activity == null) {
            authStatusError = "Unable to access Activity for Browser Sign-In."
            return
        }
        browserAuthJob?.cancel()
        browserAuthJob = coroutineScope.launch {
            isBrowserAuthorizing = true
            authStatusError = null
            val clientId = context.getString(R.string.google_oauth_client_id)
            when (
                val outcome = GoogleClassroomAuthManager.authorizeViaBrowserLoopback(
                    activity = activity,
                    clientId = clientId
                )
            ) {
                is ClassroomAuthOutcome.Authorized -> {
                    isBrowserAuthorizing = false
                    onConnectToken(outcome.accessToken, null, null, null)
                    onDismiss()
                }
                is ClassroomAuthOutcome.Failure -> {
                    isBrowserAuthorizing = false
                    authStatusError = outcome.message
                    if (outcome.isSetupError) {
                        showAndroidSetupDetails = true
                    }
                }
                is ClassroomAuthOutcome.NeedsConsent -> {
                    isBrowserAuthorizing = false
                }
            }
        }
    }

    Dialog(
        onDismissRequest = onDismiss,
        properties = DialogProperties(usePlatformDefaultWidth = false)
    ) {
        Surface(
            modifier = Modifier
                .fillMaxWidth(0.92f)
                .clip(RoundedCornerShape(24.dp))
                .testTag("account_settings_dialog"),
            color = MaterialTheme.colorScheme.surface,
            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outline),
            tonalElevation = 8.dp
        ) {
            Column(
                modifier = Modifier
                    .verticalScroll(rememberScrollState())
                    .padding(20.dp)
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(
                        text = "Google Classroom",
                        style = MaterialTheme.typography.titleLarge,
                        fontWeight = FontWeight.Bold
                    )
                    IconButton(onClick = onDismiss) {
                        Icon(imageVector = Icons.Default.Close, contentDescription = "Close dialog")
                    }
                }

                Spacer(modifier = Modifier.height(14.dp))

                // Account Summary Card
                Surface(
                    shape = RoundedCornerShape(18.dp),
                    color = MaterialTheme.colorScheme.surfaceContainer,
                    border = BorderStroke(
                        1.dp,
                        if (accountState.isConnected)
                            MintSagePrimary.copy(alpha = 0.4f)
                        else
                            MaterialTheme.colorScheme.outlineVariant
                    ),
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Row(
                        modifier = Modifier.padding(16.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        if (accountState.isConnected && !accountState.avatarUrl.isNullOrBlank()) {
                            AsyncImage(
                                model = accountState.avatarUrl,
                                contentDescription = "Profile photo",
                                contentScale = ContentScale.Crop,
                                modifier = Modifier
                                    .size(48.dp)
                                    .clip(CircleShape)
                            )
                        } else {
                            Box(
                                modifier = Modifier
                                    .size(48.dp)
                                    .clip(CircleShape)
                                    .background(if (accountState.isConnected) MintSageContainer else MaterialTheme.colorScheme.surfaceVariant),
                                contentAlignment = Alignment.Center
                            ) {
                                if (accountState.isConnected) {
                                    Text(
                                        text = (accountState.displayName.ifBlank { accountState.email }).take(1).uppercase(),
                                        style = MaterialTheme.typography.titleMedium,
                                        fontWeight = FontWeight.Bold,
                                        color = MintSagePrimary
                                    )
                                } else {
                                    Icon(
                                        imageVector = Icons.Default.School,
                                        contentDescription = null,
                                        tint = MintSagePrimary,
                                        modifier = Modifier.size(24.dp)
                                    )
                                }
                            }
                        }

                        Spacer(modifier = Modifier.width(14.dp))

                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                text = if (accountState.isConnected)
                                    accountState.displayName.ifBlank { "Google Classroom" }
                                else
                                    "Offline Preview Mode",
                                style = MaterialTheme.typography.titleMedium,
                                fontWeight = FontWeight.Bold
                            )
                            Text(
                                text = if (accountState.isConnected)
                                    accountState.email.ifBlank { "Connected via OAuth" }
                                else
                                    "Sign in with Gmail or university Workspace",
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant
                            )
                            if (accountState.isConnected) {
                                val syncFmt = remember { SimpleDateFormat("MMM d, h:mm a", Locale.getDefault()) }
                                val syncLabel = if (accountState.lastSyncedAt > 0L) {
                                    "Synced ${syncFmt.format(Date(accountState.lastSyncedAt))}"
                                } else {
                                    "Connected"
                                }
                                Row(
                                    verticalAlignment = Alignment.CenterVertically,
                                    modifier = Modifier.padding(top = 4.dp)
                                ) {
                                    Icon(
                                        imageVector = Icons.Default.CheckCircle,
                                        contentDescription = null,
                                        tint = MintSagePrimary,
                                        modifier = Modifier.size(14.dp)
                                    )
                                    Spacer(modifier = Modifier.width(5.dp))
                                    Text(
                                        text = syncLabel,
                                        style = MaterialTheme.typography.labelSmall,
                                        color = MintSagePrimary
                                    )
                                }
                            }
                        }
                    }
                }

                Spacer(modifier = Modifier.height(14.dp))

                // Primary Sign-in or Connected Actions
                if (!accountState.isConnected) {
                    Button(
                        onClick = { launchGoogleClassroomSignIn() },
                        enabled = !isAuthorizing && !isBrowserAuthorizing && !isSyncing,
                        colors = ButtonDefaults.buttonColors(
                            containerColor = MintSagePrimary,
                            contentColor = MintSageOnPrimary
                        ),
                        shape = RoundedCornerShape(14.dp),
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(48.dp)
                            .testTag("google_sign_in_button")
                    ) {
                        if (isAuthorizing) {
                            CircularProgressIndicator(
                                modifier = Modifier.size(18.dp),
                                strokeWidth = 2.dp,
                                color = MintSageOnPrimary
                            )
                            Spacer(modifier = Modifier.width(10.dp))
                            Text("Authorizing Classroom...")
                        } else {
                            Icon(
                                imageVector = Icons.Default.School,
                                contentDescription = null,
                                modifier = Modifier.size(18.dp)
                            )
                            Spacer(modifier = Modifier.width(8.dp))
                            Text("Sign in with Google Classroom", fontWeight = FontWeight.Bold)
                        }
                    }

                    Spacer(modifier = Modifier.height(10.dp))

                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        OutlinedButton(
                            onClick = { launchBrowserLoopbackSignIn() },
                            enabled = !isAuthorizing && !isBrowserAuthorizing && !isSyncing,
                            shape = RoundedCornerShape(14.dp),
                            border = BorderStroke(1.dp, SkySecondary.copy(alpha = 0.55f)),
                            modifier = Modifier
                                .weight(1f)
                                .height(46.dp)
                                .testTag("browser_oauth_sign_in_button")
                        ) {
                            if (isBrowserAuthorizing) {
                                CircularProgressIndicator(
                                    modifier = Modifier.size(16.dp),
                                    strokeWidth = 2.dp,
                                    color = SkySecondary
                                )
                                Spacer(modifier = Modifier.width(8.dp))
                                Text("Waiting for Browser...", color = SkySecondary, fontWeight = FontWeight.SemiBold)
                            } else {
                                Icon(
                                    imageVector = Icons.AutoMirrored.Filled.OpenInNew,
                                    contentDescription = null,
                                    tint = SkySecondary,
                                    modifier = Modifier.size(17.dp)
                                )
                                Spacer(modifier = Modifier.width(8.dp))
                                Text("Sign in via Browser", color = SkySecondary, fontWeight = FontWeight.Bold)
                            }
                        }
                        if (isBrowserAuthorizing) {
                            TextButton(
                                onClick = {
                                    browserAuthJob?.cancel()
                                    isBrowserAuthorizing = false
                                }
                            ) {
                                Text("Cancel", color = AmberTertiary)
                            }
                        }
                    }
                } else {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(10.dp)
                    ) {
                        Button(
                            onClick = {
                                onManualSync()
                                onDismiss()
                            },
                            enabled = !isSyncing,
                            colors = ButtonDefaults.buttonColors(
                                containerColor = MintSagePrimary,
                                contentColor = MintSageOnPrimary
                            ),
                            shape = RoundedCornerShape(14.dp),
                            modifier = Modifier
                                .weight(1f)
                                .height(46.dp)
                                .testTag("account_sync_now_button")
                        ) {
                            Icon(imageVector = Icons.Default.Sync, contentDescription = null, modifier = Modifier.size(17.dp))
                            Spacer(modifier = Modifier.width(6.dp))
                            Text("Sync Classes", fontWeight = FontWeight.Bold)
                        }

                        OutlinedButton(
                            onClick = onDisconnectAccount,
                            shape = RoundedCornerShape(14.dp),
                            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outline),
                            modifier = Modifier
                                .height(46.dp)
                                .testTag("disconnect_account_button")
                        ) {
                            Icon(imageVector = Icons.Default.Logout, contentDescription = null, modifier = Modifier.size(17.dp))
                            Spacer(modifier = Modifier.width(6.dp))
                            Text("Sign Out")
                        }
                    }
                }

                AnimatedVisibility(
                    visible = !authStatusError.isNullOrBlank(),
                    enter = expandVertically() + fadeIn(),
                    exit = shrinkVertically() + fadeOut()
                ) {
                    Surface(
                        shape = RoundedCornerShape(12.dp),
                        color = AmberContainer,
                        border = BorderStroke(1.dp, AmberTertiary.copy(alpha = 0.35f)),
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(top = 12.dp)
                    ) {
                        Column(modifier = Modifier.padding(12.dp)) {
                            Text(
                                text = authStatusError.orEmpty(),
                                style = MaterialTheme.typography.bodySmall,
                                color = AmberOnContainer
                            )
                            Spacer(modifier = Modifier.height(6.dp))
                            Text(
                                text = if (showAndroidSetupDetails) "Hide OAuth Setup Info" else "Show OAuth Setup Info (for classroombot-514111)",
                                style = MaterialTheme.typography.labelSmall,
                                color = SkySecondary,
                                fontWeight = FontWeight.Bold,
                                modifier = Modifier.clickable {
                                    showAndroidSetupDetails = !showAndroidSetupDetails
                                }
                            )
                            AnimatedVisibility(visible = showAndroidSetupDetails) {
                                Column(modifier = Modifier.padding(top = 8.dp)) {
                                    val pkg = context.packageName
                                    val sha1 = GoogleClassroomAuthManager.DEBUG_SHA1
                                    val redirectUri = GoogleClassroomAuthManager.LOOPBACK_REDIRECT_URI
                                    Text(
                                        text = "Web Redirect URI:\n$redirectUri\n\nAndroid Client:\nPackage: $pkg\nSHA-1: $sha1",
                                        style = MaterialTheme.typography.bodySmall.copy(
                                            fontFamily = FontFamily.Monospace,
                                            fontSize = 11.sp
                                        ),
                                        color = AmberOnContainer
                                    )
                                    Spacer(modifier = Modifier.height(6.dp))
                                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                        OutlinedButton(
                                            onClick = {
                                                clipboard.setText(AnnotatedString(redirectUri))
                                            },
                                            shape = RoundedCornerShape(10.dp),
                                            border = BorderStroke(1.dp, SkySecondary.copy(alpha = 0.45f))
                                        ) {
                                            Icon(
                                                imageVector = Icons.Default.ContentCopy,
                                                contentDescription = null,
                                                tint = SkySecondary,
                                                modifier = Modifier.size(14.dp)
                                            )
                                            Spacer(modifier = Modifier.width(5.dp))
                                            Text("Copy Redirect URI", color = SkySecondary, style = MaterialTheme.typography.labelSmall)
                                        }
                                        OutlinedButton(
                                            onClick = {
                                                clipboard.setText(AnnotatedString("Package: $pkg\nSHA-1: $sha1"))
                                            },
                                            shape = RoundedCornerShape(10.dp),
                                            border = BorderStroke(1.dp, AmberTertiary.copy(alpha = 0.4f))
                                        ) {
                                            Icon(
                                                imageVector = Icons.Default.ContentCopy,
                                                contentDescription = null,
                                                tint = AmberTertiary,
                                                modifier = Modifier.size(14.dp)
                                            )
                                            Spacer(modifier = Modifier.width(5.dp))
                                            Text("Copy SHA-1", color = AmberTertiary, style = MaterialTheme.typography.labelSmall)
                                        }
                                    }
                                }
                            }
                        }
                    }
                }

                if (BuildConfig.DEBUG) {
                Spacer(modifier = Modifier.height(14.dp))

                // Browser / OAuth Access Token Connect
                Surface(
                    shape = RoundedCornerShape(14.dp),
                    color = MaterialTheme.colorScheme.surfaceContainer,
                    border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(14.dp))
                ) {
                    Column {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clickable { showTokenFallback = !showTokenFallback }
                                .padding(14.dp),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Icon(
                                    imageVector = Icons.Default.Key,
                                    contentDescription = null,
                                    tint = MintSagePrimary,
                                    modifier = Modifier.size(18.dp)
                                )
                                Spacer(modifier = Modifier.width(8.dp))
                                Text(
                                    text = "Advanced: Paste OAuth Access Token",
                                    style = MaterialTheme.typography.labelLarge,
                                    fontWeight = FontWeight.SemiBold
                                )
                            }
                            Icon(
                                imageVector = if (showTokenFallback) Icons.Default.ExpandLess else Icons.Default.ExpandMore,
                                contentDescription = null,
                                tint = MaterialTheme.colorScheme.onSurfaceVariant
                            )
                        }

                        AnimatedVisibility(
                            visible = showTokenFallback,
                            enter = expandVertically() + fadeIn(),
                            exit = shrinkVertically() + fadeOut()
                        ) {
                            Column(modifier = Modifier.padding(start = 14.dp, end = 14.dp, bottom = 14.dp)) {
                                Text(
                                    text = "Optional: paste a Google Classroom OAuth 2.0 access token directly if you obtained one externally.",
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant
                                )
                                Spacer(modifier = Modifier.height(10.dp))
                                OutlinedTextField(
                                    value = emailInput,
                                    onValueChange = { emailInput = it },
                                    label = { Text("Gmail / Uni Email (Optional)") },
                                    placeholder = { Text("student@university.edu") },
                                    modifier = Modifier.fillMaxWidth(),
                                    shape = RoundedCornerShape(12.dp),
                                    singleLine = true
                                )
                                Spacer(modifier = Modifier.height(8.dp))
                                OutlinedTextField(
                                    value = tokenInput,
                                    onValueChange = { tokenInput = it },
                                    label = { Text("OAuth Access Token") },
                                    placeholder = { Text("ya29.a0AfH6...") },
                                    leadingIcon = {
                                        Icon(imageVector = Icons.Default.Key, contentDescription = null)
                                    },
                                    trailingIcon = {
                                        IconButton(
                                            onClick = {
                                                clipboard.getText()?.text?.trim()?.let { pasted ->
                                                    if (pasted.isNotBlank()) tokenInput = pasted
                                                }
                                            }
                                        ) {
                                            Icon(
                                                imageVector = Icons.Default.ContentPaste,
                                                contentDescription = "Paste token",
                                                tint = MintSagePrimary
                                            )
                                        }
                                    },
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .testTag("oauth_token_input"),
                                    shape = RoundedCornerShape(12.dp),
                                    singleLine = true
                                )
                                Spacer(modifier = Modifier.height(10.dp))
                                Button(
                                    onClick = {
                                        if (tokenInput.isNotBlank()) {
                                            onConnectToken(
                                                tokenInput,
                                                emailInput.ifBlank { null },
                                                null,
                                                null
                                            )
                                            onDismiss()
                                        }
                                    },
                                    enabled = tokenInput.isNotBlank(),
                                    colors = ButtonDefaults.buttonColors(
                                        containerColor = MintSagePrimary,
                                        contentColor = MintSageOnPrimary
                                    ),
                                    shape = RoundedCornerShape(12.dp),
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .height(46.dp)
                                        .testTag("save_settings_button")
                                ) {
                                    Text("Verify & Sync Classroom", fontWeight = FontWeight.Bold)
                                }
                            }
                        }
                    }
                }

                Spacer(modifier = Modifier.height(14.dp))

                // Offline Mode Simulation Switch
                Surface(
                    shape = RoundedCornerShape(16.dp),
                    color = MaterialTheme.colorScheme.surfaceContainer,
                    border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Row(
                        modifier = Modifier.padding(14.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.SpaceBetween
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                text = "Simulate Offline Mode",
                                style = MaterialTheme.typography.bodyMedium,
                                fontWeight = FontWeight.Bold
                            )
                            Text(
                                text = "Test offline coursework cache & local notes",
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant
                            )
                        }
                        Switch(
                            checked = isSimulatedOffline,
                            onCheckedChange = { onToggleOfflineMode() },
                            colors = SwitchDefaults.colors(
                                checkedThumbColor = MintSageOnPrimary,
                                checkedTrackColor = MintSagePrimary
                            ),
                            modifier = Modifier.testTag("offline_mode_switch")
                        )
                    }
                }
                }

                Spacer(modifier = Modifier.height(10.dp))

                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.End
                ) {
                    TextButton(onClick = onDismiss) {
                        Text("Close")
                    }
                }
            }
        }
    }
}
