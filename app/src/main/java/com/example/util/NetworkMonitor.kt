package com.example.util

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.stateIn

class NetworkMonitor(context: Context) {
    private val connectivityManager =
        context.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager

    private val _systemIsConnected = MutableStateFlow(checkInitialConnectivity())
    private val _simulatedOffline = MutableStateFlow(false)

    val simulatedOffline: StateFlow<Boolean> = _simulatedOffline

    val isOnline: StateFlow<Boolean> = combine(_systemIsConnected, _simulatedOffline) { connected, simulatedOff ->
        connected && !simulatedOff
    }.stateIn(
        scope = CoroutineScope(Dispatchers.Default),
        started = SharingStarted.Eagerly,
        initialValue = checkInitialConnectivity()
    )

    init {
        val request = NetworkRequest.Builder()
            .addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
            .build()

        connectivityManager.registerNetworkCallback(request, object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) {
                _systemIsConnected.value = true
            }

            override fun onLost(network: Network) {
                _systemIsConnected.value = false
            }

            override fun onUnavailable() {
                _systemIsConnected.value = false
            }
        })
    }

    private fun checkInitialConnectivity(): Boolean {
        val activeNetwork = connectivityManager.activeNetwork ?: return false
        val capabilities = connectivityManager.getNetworkCapabilities(activeNetwork) ?: return false
        return capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
    }

    fun toggleSimulatedOffline() {
        _simulatedOffline.value = !_simulatedOffline.value
    }

    fun setSimulatedOffline(isOffline: Boolean) {
        _simulatedOffline.value = isOffline
    }
}
