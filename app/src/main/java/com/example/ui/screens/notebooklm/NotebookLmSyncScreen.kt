package com.example.ui.screens.notebooklm

import android.annotation.SuppressLint
import android.graphics.Bitmap
import android.webkit.CookieManager
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.BorderStroke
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
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.DeleteOutline
import androidx.compose.material.icons.filled.ErrorOutline
import androidx.compose.material.icons.filled.Key
import androidx.compose.material.icons.filled.Link
import androidx.compose.material.icons.filled.Login
import androidx.compose.material.icons.filled.MenuBook
import androidx.compose.material.icons.filled.Sync
import androidx.compose.material.icons.filled.Visibility
import androidx.compose.material.icons.filled.VisibilityOff
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import com.example.ui.theme.CoralContainer
import com.example.ui.theme.CoralError
import com.example.ui.theme.CoralOnContainer
import com.example.ui.theme.MintSageContainer
import com.example.ui.theme.MintSageOnContainer
import com.example.ui.theme.MintSagePrimary
import com.example.ui.theme.ObsidianBorder
import com.example.ui.theme.ObsidianSurfaceElevated
import com.example.ui.theme.StatusTurnedInContainer
import java.net.URI
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

private val ALLOWED_WEBVIEW_HOSTS = setOf(
    "notebook.google.com",
    "notebooklm.google.com",
    "accounts.google.com",
    "myaccount.google.com",
    "gds.google.com",
    "ssl.gstatic.com"
)

private fun isAllowedNotebookLmHost(url: String?): Boolean {
    if (url.isNullOrBlank()) return false
    val host = runCatching { URI(url).host?.lowercase().orEmpty() }.getOrDefault("")
    return host in ALLOWED_WEBVIEW_HOSTS || host.endsWith(".google.com")
}

@Composable
fun NotebookLmSyncScreen(
    viewModel: NotebookLmSyncViewModel,
    onShowMessage: (String) -> Unit
) {
    val state by viewModel.uiState.collectAsState()
    var showToken by remember { mutableStateOf(false) }

    BackHandler(enabled = state.showWebView) {
        viewModel.closeLoginWebView()
    }

    if (state.showWebView) {
        NotebookLmLoginWebView(
            isSyncing = state.isSyncing,
            onNotebookLmReady = { url -> viewModel.onWebViewNotebookLmLoaded(url) },
            onManualSync = { viewModel.syncCookiesNow(closeOnSuccess = true) },
            onClose = { viewModel.closeLoginWebView() }
        )
        return
    }

    Box(
        modifier = Modifier.fillMaxSize(),
        contentAlignment = Alignment.TopCenter
    ) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .widthIn(max = 600.dp)
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 16.dp, vertical = 16.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp)
        ) {
            // Status Hero Card
            val isConnected = state.lastStatus == "connected"
            val isError = state.lastStatus == "error" || state.lastStatus == "signed_out"
            Card(
                shape = RoundedCornerShape(16.dp),
                colors = CardDefaults.cardColors(
                    containerColor = when {
                        isConnected -> StatusTurnedInContainer
                        isError -> CoralContainer
                        else -> ObsidianSurfaceElevated
                    }
                ),
                border = BorderStroke(
                    width = 1.dp,
                    color = when {
                        isConnected -> MintSagePrimary.copy(alpha = 0.25f)
                        isError -> CoralError.copy(alpha = 0.25f)
                        else -> ObsidianBorder
                    }
                )
            ) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(16.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(12.dp)
                ) {
                    Surface(
                        shape = RoundedCornerShape(12.dp),
                        color = when {
                            isConnected -> MintSageContainer
                            isError -> CoralError.copy(alpha = 0.14f)
                            else -> MaterialTheme.colorScheme.surface
                        }
                    ) {
                        Icon(
                            imageVector = when {
                                isConnected -> Icons.Filled.CheckCircle
                                isError -> Icons.Filled.ErrorOutline
                                else -> Icons.Filled.MenuBook
                            },
                            contentDescription = "NotebookLM sync status",
                            tint = when {
                                isConnected -> MintSagePrimary
                                isError -> CoralError
                                else -> MintSagePrimary
                            },
                            modifier = Modifier
                                .padding(10.dp)
                                .size(24.dp)
                        )
                    }
                    Column(modifier = Modifier.weight(1f)) {
                        Text(
                            text = when {
                                isConnected -> "NotebookLM Connected"
                                isError -> "Sync Needs Attention"
                                else -> "Connect NotebookLM"
                            },
                            style = MaterialTheme.typography.titleMedium,
                            fontWeight = FontWeight.Bold,
                            color = if (isError) CoralOnContainer else MaterialTheme.colorScheme.onSurface
                        )
                        val detail = buildString {
                            if (state.lastMessage.isNotBlank()) {
                                append(state.lastMessage)
                            } else {
                                append("Sign in once inside the app to sync cookies to your Vercel/Cloudflare Hub.")
                            }
                            state.lastSyncAt?.let { ts ->
                                val formatted = remember(ts) {
                                    SimpleDateFormat("MMM d, h:mm a", Locale.getDefault()).format(Date(ts))
                                }
                                append(" · $formatted")
                            }
                        }
                        Text(
                            text = detail,
                            style = MaterialTheme.typography.bodySmall,
                            color = if (isError) CoralOnContainer.copy(alpha = 0.85f) else MaterialTheme.colorScheme.onSurfaceVariant
                        )
                    }
                }
            }

            // Hub Pairing Card
            Card(
                shape = RoundedCornerShape(16.dp),
                colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                border = BorderStroke(1.dp, ObsidianBorder)
            ) {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(16.dp),
                    verticalArrangement = Arrangement.spacedBy(12.dp)
                ) {
                    Text(
                        text = "Hub Pairing",
                        style = MaterialTheme.typography.titleSmall,
                        fontWeight = FontWeight.Bold,
                        color = MaterialTheme.colorScheme.onSurface
                    )
                    Text(
                        text = "Open your ClassSync web console → Connect NotebookLM → Copy Auto-Sync Key, then paste both below once.",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )

                    OutlinedTextField(
                        value = state.hubUrl,
                        onValueChange = viewModel::updateHubUrl,
                        label = { Text("ClassSync Hub URL") },
                        placeholder = { Text("https://your-app.vercel.app") },
                        leadingIcon = {
                            Icon(
                                imageVector = Icons.Filled.Link,
                                contentDescription = null,
                                modifier = Modifier.size(20.dp)
                            )
                        },
                        singleLine = true,
                        modifier = Modifier
                            .fillMaxWidth()
                            .testTag("nlm_hub_url_input")
                    )

                    OutlinedTextField(
                        value = state.syncToken,
                        onValueChange = viewModel::updateSyncToken,
                        label = { Text("Auto-Sync Key") },
                        placeholder = { Text("cs_nlmsync_...") },
                        leadingIcon = {
                            Icon(
                                imageVector = Icons.Filled.Key,
                                contentDescription = null,
                                modifier = Modifier.size(20.dp)
                            )
                        },
                        trailingIcon = {
                            IconButton(onClick = { showToken = !showToken }) {
                                Icon(
                                    imageVector = if (showToken) Icons.Filled.VisibilityOff else Icons.Filled.Visibility,
                                    contentDescription = if (showToken) "Hide key" else "Show key"
                                )
                            }
                        },
                        visualTransformation = if (showToken) VisualTransformation.None else PasswordVisualTransformation(),
                        singleLine = true,
                        modifier = Modifier
                            .fillMaxWidth()
                            .testTag("nlm_sync_token_input")
                    )

                    Button(
                        onClick = { viewModel.openLoginWebView() },
                        enabled = !state.isSyncing,
                        colors = ButtonDefaults.buttonColors(
                            containerColor = MintSagePrimary,
                            contentColor = MaterialTheme.colorScheme.onPrimary
                        ),
                        shape = RoundedCornerShape(12.dp),
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(50.dp)
                            .testTag("nlm_signin_sync_button")
                    ) {
                        if (state.isSyncing) {
                            CircularProgressIndicator(
                                modifier = Modifier.size(18.dp),
                                strokeWidth = 2.dp,
                                color = MaterialTheme.colorScheme.onPrimary
                            )
                            Spacer(Modifier.width(8.dp))
                            Text("Syncing...")
                        } else {
                            Icon(Icons.Filled.Login, contentDescription = null, modifier = Modifier.size(18.dp))
                            Spacer(Modifier.width(8.dp))
                            Text("Sign in & Sync NotebookLM", fontWeight = FontWeight.SemiBold)
                        }
                    }

                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        OutlinedButton(
                            onClick = {
                                viewModel.saveConfig { ok, msg ->
                                    onShowMessage(msg)
                                    if (ok) viewModel.syncCookiesNow(closeOnSuccess = false)
                                }
                            },
                            enabled = !state.isSyncing,
                            shape = RoundedCornerShape(12.dp),
                            modifier = Modifier
                                .weight(1f)
                                .height(48.dp)
                                .testTag("nlm_resync_button")
                        ) {
                            Icon(Icons.Filled.Sync, contentDescription = null, modifier = Modifier.size(18.dp))
                            Spacer(Modifier.width(6.dp))
                            Text("Sync Now", maxLines = 1, overflow = TextOverflow.Ellipsis)
                        }
                        OutlinedButton(
                            onClick = {
                                viewModel.clearBrowserSession()
                                onShowMessage("Cleared in-app Google cookies.")
                            },
                            enabled = !state.isSyncing,
                            shape = RoundedCornerShape(12.dp),
                            modifier = Modifier
                                .weight(1f)
                                .height(48.dp)
                                .testTag("nlm_clear_session_button")
                        ) {
                            Icon(Icons.Filled.DeleteOutline, contentDescription = null, modifier = Modifier.size(18.dp))
                            Spacer(Modifier.width(6.dp))
                            Text("Clear Session", maxLines = 1, overflow = TextOverflow.Ellipsis)
                        }
                    }
                }
            }

            // How it stays synced card
            Card(
                shape = RoundedCornerShape(16.dp),
                colors = CardDefaults.cardColors(containerColor = ObsidianSurfaceElevated),
                border = BorderStroke(1.dp, ObsidianBorder)
            ) {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(16.dp),
                    verticalArrangement = Arrangement.spacedBy(6.dp)
                ) {
                    Text(
                        text = "How Automatic Sync Works",
                        style = MaterialTheme.typography.titleSmall,
                        fontWeight = FontWeight.Bold,
                        color = MintSageOnContainer
                    )
                    Text(
                        text = "• Phone-only: Signing in above reads Google's HttpOnly session cookies from this app's own WebView and sends them securely over HTTPS using your scoped Auto-Sync Key.",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                    Text(
                        text = "• Stays alive automatically: Your server refreshes __Secure-1PSIDTS via Google RotateCookies, so ChatGPT works on your phone and laptop without re-syncing often.",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                    Text(
                        text = "• Laptop users: Download the Auto-Sync Chrome/Edge Extension (.zip) from your web console for hands-free background updates.",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                }
            }
        }
    }
}

@SuppressLint("SetJavaScriptEnabled")
@Composable
private fun NotebookLmLoginWebView(
    isSyncing: Boolean,
    onNotebookLmReady: (String) -> Unit,
    onManualSync: () -> Unit,
    onClose: () -> Unit
) {
    var progress by remember { mutableIntStateOf(0) }
    var currentHost by remember { mutableStateOf("notebooklm.google.com") }

    Column(modifier = Modifier.fillMaxSize()) {
        Surface(
            color = MaterialTheme.colorScheme.surface,
            tonalElevation = 2.dp
        ) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 4.dp, vertical = 4.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                IconButton(
                    onClick = onClose,
                    modifier = Modifier.testTag("nlm_webview_close_button")
                ) {
                    Icon(Icons.Filled.Close, contentDescription = "Close sign-in view")
                }
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = "Sign in to NotebookLM",
                        style = MaterialTheme.typography.titleSmall,
                        fontWeight = FontWeight.Bold,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                    Text(
                        text = currentHost,
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                }
                OutlinedButton(
                    onClick = onManualSync,
                    enabled = !isSyncing,
                    shape = RoundedCornerShape(10.dp),
                    modifier = Modifier
                        .padding(end = 8.dp)
                        .height(48.dp)
                        .testTag("nlm_webview_sync_button")
                ) {
                    Icon(Icons.Filled.Sync, contentDescription = null, modifier = Modifier.size(16.dp))
                    Spacer(Modifier.width(4.dp))
                    Text(if (isSyncing) "Syncing" else "Sync Now")
                }
            }
        }

        AnimatedVisibility(visible = progress in 1..99 || isSyncing) {
            LinearProgressIndicator(
                progress = { if (isSyncing) 1f else progress / 100f },
                modifier = Modifier.fillMaxWidth(),
                color = MintSagePrimary
            )
        }

        AndroidView(
            modifier = Modifier
                .fillMaxWidth()
                .weight(1f),
            factory = { context ->
                WebView(context).apply {
                    val cm = CookieManager.getInstance()
                    cm.setAcceptCookie(true)
                    cm.setAcceptThirdPartyCookies(this, true)

                    settings.javaScriptEnabled = true
                    settings.domStorageEnabled = true
                    settings.databaseEnabled = true
                    // Remove "; wv" token so Google sign-in does not reject with disallowed_useragent
                    settings.userAgentString = settings.userAgentString
                        .replace("; wv", "")
                        .replace("Version/4.0 ", "")

                    webChromeClient = object : WebChromeClient() {
                        override fun onProgressChanged(view: WebView?, newProgress: Int) {
                            progress = newProgress
                        }
                    }

                    webViewClient = object : WebViewClient() {
                        override fun shouldOverrideUrlLoading(
                            view: WebView?,
                            request: WebResourceRequest?
                        ): Boolean {
                            val target = request?.url?.toString()
                            return !isAllowedNotebookLmHost(target)
                        }

                        override fun onPageStarted(view: WebView?, url: String?, favicon: Bitmap?) {
                            currentHost = runCatching { URI(url.orEmpty()).host ?: "notebooklm.google.com" }
                                .getOrDefault("notebooklm.google.com")
                        }

                        override fun onPageFinished(view: WebView?, url: String?) {
                            cm.flush()
                            val finishedUrl = url.orEmpty()
                            currentHost = runCatching { URI(finishedUrl).host ?: "notebooklm.google.com" }
                                .getOrDefault("notebooklm.google.com")
                            onNotebookLmReady(finishedUrl)
                        }
                    }

                    loadUrl("https://notebooklm.google.com/")
                }
            }
        )
    }
}
