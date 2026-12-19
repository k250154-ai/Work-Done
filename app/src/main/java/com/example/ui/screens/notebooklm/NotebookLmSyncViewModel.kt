package com.example.ui.screens.notebooklm

import android.app.Application
import android.content.Context
import android.webkit.CookieManager
import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.intPreferencesKey
import androidx.datastore.preferences.core.longPreferencesKey
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.net.URI
import java.util.concurrent.TimeUnit

private val Context.notebookLmSyncDataStore: DataStore<Preferences> by preferencesDataStore(
    name = "notebooklm_sync_prefs"
)

private object PrefKeys {
    val HUB_URL = stringPreferencesKey("hub_url")
    val SYNC_TOKEN = stringPreferencesKey("sync_token")
    val LAST_SYNC_AT = longPreferencesKey("last_sync_at")
    val LAST_STATUS = stringPreferencesKey("last_status")
    val LAST_MESSAGE = stringPreferencesKey("last_message")
    val LAST_COOKIE_COUNT = intPreferencesKey("last_cookie_count")
    val LAST_NOTEBOOK_COUNT = intPreferencesKey("last_notebook_count")
}

data class NotebookLmSyncUiState(
    val hubUrl: String = "",
    val syncToken: String = "",
    val isSyncing: Boolean = false,
    val showWebView: Boolean = false,
    val lastSyncAt: Long? = null,
    val lastStatus: String = "idle", // idle | connected | error | signed_out
    val lastMessage: String = "",
    val lastCookieCount: Int? = null,
    val lastNotebookCount: Int? = null,
    val autoSyncedCurrentSession: Boolean = false
)

class NotebookLmSyncViewModel(application: Application) : AndroidViewModel(application) {
    private val appContext = application.applicationContext
    private val httpClient = OkHttpClient.Builder()
        .connectTimeout(20, TimeUnit.SECONDS)
        .readTimeout(35, TimeUnit.SECONDS)
        .writeTimeout(25, TimeUnit.SECONDS)
        .build()

    private val _uiState = MutableStateFlow(NotebookLmSyncUiState())
    val uiState: StateFlow<NotebookLmSyncUiState> = _uiState.asStateFlow()

    init {
        viewModelScope.launch {
            val prefs = appContext.notebookLmSyncDataStore.data.first()
            _uiState.update {
                it.copy(
                    hubUrl = prefs[PrefKeys.HUB_URL].orEmpty(),
                    syncToken = prefs[PrefKeys.SYNC_TOKEN].orEmpty(),
                    lastSyncAt = prefs[PrefKeys.LAST_SYNC_AT]?.takeIf { ts -> ts > 0L },
                    lastStatus = prefs[PrefKeys.LAST_STATUS] ?: "idle",
                    lastMessage = prefs[PrefKeys.LAST_MESSAGE].orEmpty(),
                    lastCookieCount = prefs[PrefKeys.LAST_COOKIE_COUNT]?.takeIf { n -> n >= 0 },
                    lastNotebookCount = prefs[PrefKeys.LAST_NOTEBOOK_COUNT]?.takeIf { n -> n >= 0 }
                )
            }
        }
    }

    fun updateHubUrl(value: String) {
        _uiState.update { it.copy(hubUrl = value) }
    }

    fun updateSyncToken(value: String) {
        _uiState.update { it.copy(syncToken = value) }
    }

    fun saveConfig(onResult: (Boolean, String) -> Unit = { _, _ -> }) {
        val cleanUrl = _uiState.value.hubUrl.trim().trimEnd('/')
        val cleanToken = _uiState.value.syncToken.trim()
        if (cleanUrl.isNotEmpty() && !isValidHubUrl(cleanUrl)) {
            onResult(false, "Hub URL must start with https:// (or http://localhost for local testing).")
            return
        }
        viewModelScope.launch {
            appContext.notebookLmSyncDataStore.edit { prefs ->
                prefs[PrefKeys.HUB_URL] = cleanUrl
                prefs[PrefKeys.SYNC_TOKEN] = cleanToken
            }
            _uiState.update { it.copy(hubUrl = cleanUrl, syncToken = cleanToken) }
            onResult(true, "Saved Hub sync configuration.")
        }
    }

    fun openLoginWebView() {
        val cleanUrl = _uiState.value.hubUrl.trim().trimEnd('/')
        val cleanToken = _uiState.value.syncToken.trim()
        if (!isValidHubUrl(cleanUrl)) {
            _uiState.update {
                it.copy(
                    lastStatus = "error",
                    lastMessage = "Enter a valid https:// Hub URL first."
                )
            }
            return
        }
        if (cleanToken.isBlank()) {
            _uiState.update {
                it.copy(
                    lastStatus = "error",
                    lastMessage = "Paste your Auto-Sync Key from the Hub web console first."
                )
            }
            return
        }
        viewModelScope.launch {
            appContext.notebookLmSyncDataStore.edit { prefs ->
                prefs[PrefKeys.HUB_URL] = cleanUrl
                prefs[PrefKeys.SYNC_TOKEN] = cleanToken
            }
            _uiState.update {
                it.copy(
                    hubUrl = cleanUrl,
                    syncToken = cleanToken,
                    showWebView = true,
                    autoSyncedCurrentSession = false
                )
            }
        }
    }

    fun closeLoginWebView() {
        _uiState.update { it.copy(showWebView = false) }
    }

    fun hasGoogleSessionCookies(): Boolean {
        val cm = CookieManager.getInstance()
        val nbHeader = cm.getCookie("https://notebook.google.com/").orEmpty()
        val nlmHeader = cm.getCookie("https://notebooklm.google.com/").orEmpty()
        val googleHeader = cm.getCookie("https://google.com/").orEmpty()
        val combined = "$nbHeader; $nlmHeader; $googleHeader"
        return combined.contains("SID=") ||
            combined.contains("__Secure-1PSID=") ||
            combined.contains("__Secure-3PSID=")
    }

    fun onWebViewNotebookLmLoaded(url: String) {
        if (_uiState.value.autoSyncedCurrentSession || _uiState.value.isSyncing) return
        val host = runCatching { URI(url).host?.lowercase().orEmpty() }.getOrDefault("")
        if (host != "notebook.google.com" && host != "notebooklm.google.com") return
        if (!hasGoogleSessionCookies()) return
        _uiState.update { it.copy(autoSyncedCurrentSession = true) }
        syncCookiesNow(closeOnSuccess = true)
    }

    fun syncCookiesNow(closeOnSuccess: Boolean = false) {
        val cleanUrl = _uiState.value.hubUrl.trim().trimEnd('/')
        val cleanToken = _uiState.value.syncToken.trim()
        if (!isValidHubUrl(cleanUrl) || cleanToken.isBlank()) {
            _uiState.update {
                it.copy(
                    lastStatus = "error",
                    lastMessage = "Set a valid https:// Hub URL and Auto-Sync Key first."
                )
            }
            return
        }

        viewModelScope.launch {
            _uiState.update { it.copy(isSyncing = true, lastMessage = "Reading session cookies...") }
            val result = withContext(Dispatchers.IO) {
                runCatching {
                    val cookiesArray = collectGoogleCookiesJson()
                    if (!hasRequiredSid(cookiesArray)) {
                        return@runCatching SyncOutcome(
                            ok = false,
                            status = "signed_out",
                            message = "Sign in to NotebookLM first so Google sets your session cookie.",
                            cookieCount = null,
                            notebookCount = null
                        )
                    }

                    val bodyObj = JSONObject().apply {
                        put("cookies", cookiesArray)
                        put("reason", "android_webview")
                    }
                    val req = Request.Builder()
                        .url("$cleanUrl/api/admin/notebooklm/sync-cookies")
                        .addHeader("Content-Type", "application/json")
                        .addHeader("X-Sync-Token", cleanToken)
                        .post(bodyObj.toString().toRequestBody("application/json; charset=utf-8".toMediaType()))
                        .build()

                    httpClient.newCall(req).execute().use { resp ->
                        val raw = resp.body?.string().orEmpty()
                        val json = runCatching { JSONObject(raw) }.getOrNull()
                        if (!resp.isSuccessful) {
                            val errMsg = json?.optString("message")?.takeIf { it.isNotBlank() }
                                ?: json?.optString("error")?.takeIf { it.isNotBlank() }
                                ?: "Hub returned HTTP ${resp.code}"
                            return@runCatching SyncOutcome(
                                ok = false,
                                status = "error",
                                message = errMsg,
                                cookieCount = null,
                                notebookCount = null
                            )
                        }
                        val ok = json?.optBoolean("ok", false) ?: false
                        val status = json?.optString("status")?.takeIf { it.isNotBlank() }
                            ?: if (ok) "connected" else "error"
                        val cookieCount = json?.takeIf { it.has("cookieCount") && !it.isNull("cookieCount") }
                            ?.optInt("cookieCount")
                        val notebookCount = json?.takeIf { it.has("notebookCount") && !it.isNull("notebookCount") }
                            ?.optInt("notebookCount")
                        val msg = if (ok) {
                            if (notebookCount != null) {
                                "Synced ${cookieCount ?: cookiesArray.length()} cookies ($notebookCount notebooks)"
                            } else {
                                "Synced ${cookieCount ?: cookiesArray.length()} cookies to Hub"
                            }
                        } else {
                            json?.optString("error")?.takeIf { it.isNotBlank() }
                                ?: "Cookies uploaded, but NotebookLM verification returned $status."
                        }
                        SyncOutcome(
                            ok = ok,
                            status = status,
                            message = msg,
                            cookieCount = cookieCount,
                            notebookCount = notebookCount
                        )
                    }
                }.getOrElse { err ->
                    SyncOutcome(
                        ok = false,
                        status = "error",
                        message = err.message ?: "Network error while syncing cookies.",
                        cookieCount = null,
                        notebookCount = null
                    )
                }
            }

            val now = System.currentTimeMillis()
            appContext.notebookLmSyncDataStore.edit { prefs ->
                prefs[PrefKeys.LAST_SYNC_AT] = now
                prefs[PrefKeys.LAST_STATUS] = result.status
                prefs[PrefKeys.LAST_MESSAGE] = result.message
                if (result.cookieCount != null) prefs[PrefKeys.LAST_COOKIE_COUNT] = result.cookieCount
                if (result.notebookCount != null) prefs[PrefKeys.LAST_NOTEBOOK_COUNT] = result.notebookCount
            }
            _uiState.update {
                it.copy(
                    isSyncing = false,
                    showWebView = if (closeOnSuccess && result.ok) false else it.showWebView,
                    lastSyncAt = now,
                    lastStatus = result.status,
                    lastMessage = result.message,
                    lastCookieCount = result.cookieCount ?: it.lastCookieCount,
                    lastNotebookCount = result.notebookCount ?: it.lastNotebookCount
                )
            }
        }
    }

    fun clearBrowserSession() {
        val cm = CookieManager.getInstance()
        cm.removeAllCookies {
            cm.flush()
        }
        _uiState.update {
            it.copy(
                autoSyncedCurrentSession = false,
                lastStatus = "idle",
                lastMessage = "Cleared in-app NotebookLM browser cookies."
            )
        }
    }

    private fun collectGoogleCookiesJson(): JSONArray {
        val cm = CookieManager.getInstance()
        cm.flush()
        val dedup = LinkedHashMap<String, JSONObject>()

        val targets = listOf(
            "https://notebook.google.com/" to "notebook.google.com",
            "https://notebooklm.google.com/" to "notebooklm.google.com",
            "https://google.com/" to ".google.com",
            "https://accounts.google.com/" to "accounts.google.com"
        )
        for ((url, domain) in targets) {
            val rawHeader = cm.getCookie(url).orEmpty()
            if (rawHeader.isBlank()) continue
            val hostOverride = domain
            for (part in rawHeader.split(';')) {
                val eq = part.indexOf('=')
                if (eq <= 0) continue
                val name = part.substring(0, eq).trim()
                val value = part.substring(eq + 1).trim()
                if (name.isEmpty() || value.isEmpty()) continue
                val key = "$hostOverride|$name"
                dedup[key] = JSONObject().apply {
                    put("name", name)
                    put("value", value)
                    put("domain", hostOverride)
                    put("path", "/")
                    put("secure", true)
                    put("httpOnly", name in HTTP_ONLY_LIKELY_COOKIES)
                    put("expires", -1)
                }
            }
        }
        return JSONArray().apply {
            dedup.values.forEach { put(it) }
        }
    }

    private fun hasRequiredSid(cookies: JSONArray): Boolean {
        for (i in 0 until cookies.length()) {
            val name = cookies.optJSONObject(i)?.optString("name").orEmpty()
            if (name == "SID" || name == "__Secure-1PSID" || name == "__Secure-3PSID") {
                return true
            }
        }
        return false
    }

    private fun isValidHubUrl(raw: String): Boolean {
        return runCatching {
            val uri = URI(raw)
            val scheme = uri.scheme?.lowercase().orEmpty()
            val host = uri.host?.lowercase().orEmpty()
            if (host.isBlank()) return false
            scheme == "https" || (scheme == "http" && (host == "localhost" || host == "127.0.0.1"))
        }.getOrDefault(false)
    }

    private data class SyncOutcome(
        val ok: Boolean,
        val status: String,
        val message: String,
        val cookieCount: Int?,
        val notebookCount: Int?
    )

    companion object {
        private val HTTP_ONLY_LIKELY_COOKIES = setOf(
            "SID",
            "HSID",
            "SSID",
            "LSID",
            "OSID",
            "__Secure-1PSID",
            "__Secure-3PSID",
            "__Secure-1PSIDTS",
            "__Secure-3PSIDTS",
            "__Host-1PLSID",
            "__Host-3PLSID"
        )
    }
}
