package com.example.data.preferences

import android.content.Context
import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.booleanPreferencesKey
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.longPreferencesKey
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.map

private val Context.accountDataStore: DataStore<Preferences> by preferencesDataStore(
    name = "classsync_account_prefs"
)

data class GoogleAccountState(
    val isConnected: Boolean = false,
    val email: String = "",
    val displayName: String = "",
    val avatarUrl: String? = null,
    val accessToken: String? = null,
    val lastSyncedAt: Long = 0L
)

class AccountPreferencesStore(private val context: Context) {

    private object Keys {
        val IS_CONNECTED = booleanPreferencesKey("is_connected")
        val EMAIL = stringPreferencesKey("email")
        val DISPLAY_NAME = stringPreferencesKey("display_name")
        val AVATAR_URL = stringPreferencesKey("avatar_url")
        val ACCESS_TOKEN = stringPreferencesKey("access_token")
        val LAST_SYNCED_AT = longPreferencesKey("last_synced_at")
    }

    val accountStateFlow: Flow<GoogleAccountState> = context.accountDataStore.data.map { prefs ->
        GoogleAccountState(
            isConnected = prefs[Keys.IS_CONNECTED] ?: false,
            email = prefs[Keys.EMAIL] ?: "",
            displayName = prefs[Keys.DISPLAY_NAME] ?: "",
            avatarUrl = prefs[Keys.AVATAR_URL]?.takeIf { it.isNotBlank() },
            accessToken = prefs[Keys.ACCESS_TOKEN]?.takeIf { it.isNotBlank() },
            lastSyncedAt = prefs[Keys.LAST_SYNCED_AT] ?: 0L
        )
    }

    suspend fun saveGoogleSession(
        email: String,
        displayName: String,
        avatarUrl: String?,
        accessToken: String
    ) {
        context.accountDataStore.edit { prefs ->
            prefs[Keys.IS_CONNECTED] = true
            prefs[Keys.EMAIL] = email
            prefs[Keys.DISPLAY_NAME] = displayName
            if (!avatarUrl.isNullOrBlank()) {
                prefs[Keys.AVATAR_URL] = avatarUrl
            } else {
                prefs.remove(Keys.AVATAR_URL)
            }
            prefs[Keys.ACCESS_TOKEN] = accessToken
            prefs[Keys.LAST_SYNCED_AT] = System.currentTimeMillis()
        }
    }

    suspend fun updateLastSynced(timestamp: Long = System.currentTimeMillis()) {
        context.accountDataStore.edit { prefs ->
            prefs[Keys.LAST_SYNCED_AT] = timestamp
        }
    }

    suspend fun clearGoogleSession() {
        context.accountDataStore.edit { prefs ->
            prefs.clear()
        }
    }
}
