package com.example.ui.components

import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.AccountCircle
import androidx.compose.material.icons.filled.CloudDone
import androidx.compose.material.icons.filled.CloudOff
import androidx.compose.material.icons.filled.CloudQueue
import androidx.compose.material.icons.filled.School
import androidx.compose.material.icons.filled.Sync
import androidx.compose.material3.Badge
import androidx.compose.material3.BadgedBox
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import coil.compose.AsyncImage
import com.example.data.preferences.GoogleAccountState
import com.example.ui.theme.AmberContainer
import com.example.ui.theme.AmberTertiary
import com.example.ui.theme.MintSageContainer
import com.example.ui.theme.MintSageOnPrimary
import com.example.ui.theme.MintSagePrimary
import com.example.ui.theme.SkySecondary

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ClassroomTopBar(
    title: String,
    subtitle: String? = null,
    accountState: GoogleAccountState,
    isOnline: Boolean,
    isSyncing: Boolean,
    pendingQueueCount: Int,
    canNavigateBack: Boolean,
    onNavigateBack: () -> Unit,
    onToggleOfflineMode: () -> Unit,
    onOpenSyncDialog: () -> Unit,
    onOpenSettingsDialog: () -> Unit,
    onManualSync: () -> Unit
) {
    val infiniteTransition = rememberInfiniteTransition(label = "syncSpin")
    val rotation by infiniteTransition.animateFloat(
        initialValue = 0f,
        targetValue = 360f,
        animationSpec = infiniteRepeatable(
            animation = tween(900, easing = LinearEasing),
            repeatMode = RepeatMode.Restart
        ),
        label = "rotation"
    )

    val chipBg by animateColorAsState(
        targetValue = if (isOnline) MintSageContainer else AmberContainer,
        animationSpec = tween(220),
        label = "networkChipBg"
    )
    val chipAccent by animateColorAsState(
        targetValue = if (isOnline) MintSagePrimary else AmberTertiary,
        animationSpec = tween(220),
        label = "networkChipAccent"
    )

    Column(modifier = Modifier.fillMaxWidth()) {
        TopAppBar(
            title = {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    if (!canNavigateBack) {
                        Box(
                            modifier = Modifier
                                .size(38.dp)
                                .clip(RoundedCornerShape(11.dp))
                                .background(
                                    Brush.linearGradient(
                                        listOf(MintSagePrimary, SkySecondary)
                                    )
                                ),
                            contentAlignment = Alignment.Center
                        ) {
                            Icon(
                                imageVector = Icons.Default.School,
                                contentDescription = "ClassSync Logo",
                                tint = MintSageOnPrimary,
                                modifier = Modifier.size(21.dp)
                            )
                        }
                        Spacer(modifier = Modifier.width(11.dp))
                    }
                    Column {
                        Text(
                            text = title,
                            style = MaterialTheme.typography.titleMedium,
                            fontWeight = FontWeight.Bold,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            color = MaterialTheme.colorScheme.onSurface
                        )
                        val resolvedSubtitle = subtitle ?: if (!canNavigateBack && accountState.isConnected) {
                            accountState.email
                        } else null
                        if (!resolvedSubtitle.isNullOrBlank()) {
                            Text(
                                text = resolvedSubtitle,
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis
                            )
                        }
                    }
                }
            },
            navigationIcon = {
                if (canNavigateBack) {
                    IconButton(
                        onClick = onNavigateBack,
                        modifier = Modifier.testTag("top_bar_back_button")
                    ) {
                        Icon(
                            imageVector = Icons.AutoMirrored.Filled.ArrowBack,
                            contentDescription = "Navigate back",
                            tint = MaterialTheme.colorScheme.onSurface
                        )
                    }
                }
            },
            actions = {
                Surface(
                    shape = RoundedCornerShape(16.dp),
                    color = chipBg,
                    border = BorderStroke(1.dp, chipAccent.copy(alpha = 0.35f)),
                    modifier = Modifier
                        .clip(RoundedCornerShape(16.dp))
                        .clickable { onToggleOfflineMode() }
                        .testTag("network_status_chip")
                ) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        modifier = Modifier.padding(horizontal = 10.dp, vertical = 5.dp)
                    ) {
                        Box(
                            modifier = Modifier
                                .size(7.dp)
                                .clip(CircleShape)
                                .background(chipAccent)
                        )
                        Spacer(modifier = Modifier.width(6.dp))
                        Text(
                            text = if (isOnline) "Online" else "Offline",
                            style = MaterialTheme.typography.labelSmall,
                            color = chipAccent,
                            fontWeight = FontWeight.Bold
                        )
                    }
                }

                Spacer(modifier = Modifier.width(4.dp))

                BadgedBox(
                    badge = {
                        if (pendingQueueCount > 0) {
                            Badge(
                                containerColor = AmberTertiary,
                                contentColor = MintSageOnPrimary
                            ) {
                                Text(text = "$pendingQueueCount")
                            }
                        }
                    }
                ) {
                    IconButton(
                        onClick = {
                            if (pendingQueueCount > 0 && isOnline) {
                                onManualSync()
                            } else {
                                onOpenSyncDialog()
                            }
                        },
                        modifier = Modifier.testTag("sync_action_button")
                    ) {
                        when {
                            isSyncing -> Icon(
                                imageVector = Icons.Default.Sync,
                                contentDescription = "Syncing with Classroom",
                                tint = MintSagePrimary,
                                modifier = Modifier.rotate(rotation)
                            )
                            pendingQueueCount > 0 -> Icon(
                                imageVector = Icons.Default.CloudQueue,
                                contentDescription = "$pendingQueueCount items pending sync",
                                tint = AmberTertiary
                            )
                            !isOnline -> Icon(
                                imageVector = Icons.Default.CloudOff,
                                contentDescription = "Offline mode active",
                                tint = MaterialTheme.colorScheme.onSurfaceVariant
                            )
                            else -> Icon(
                                imageVector = Icons.Default.CloudDone,
                                contentDescription = "All synced with Classroom",
                                tint = MintSagePrimary
                            )
                        }
                    }
                }

                IconButton(
                    onClick = onOpenSettingsDialog,
                    modifier = Modifier.testTag("account_settings_button")
                ) {
                    if (accountState.isConnected && !accountState.avatarUrl.isNullOrBlank()) {
                        AsyncImage(
                            model = accountState.avatarUrl,
                            contentDescription = "Google Account profile",
                            contentScale = ContentScale.Crop,
                            modifier = Modifier
                                .size(30.dp)
                                .clip(CircleShape)
                                .border(1.5.dp, MintSagePrimary, CircleShape)
                        )
                    } else if (accountState.isConnected) {
                        Box(
                            modifier = Modifier
                                .size(30.dp)
                                .clip(CircleShape)
                                .background(MintSageContainer)
                                .border(1.5.dp, MintSagePrimary, CircleShape),
                            contentAlignment = Alignment.Center
                        ) {
                            Text(
                                text = (accountState.displayName.ifBlank { accountState.email }).take(1).uppercase(),
                                style = MaterialTheme.typography.labelMedium,
                                fontWeight = FontWeight.Bold,
                                color = MintSagePrimary
                            )
                        }
                    } else {
                        Icon(
                            imageVector = Icons.Default.AccountCircle,
                            contentDescription = "Account and Classroom settings",
                            tint = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                    }
                }
            },
            colors = TopAppBarDefaults.topAppBarColors(
                containerColor = MaterialTheme.colorScheme.background
            )
        )
        HorizontalDivider(
            thickness = 1.dp,
            color = MaterialTheme.colorScheme.outlineVariant
        )
    }
}
