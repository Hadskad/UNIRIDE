package com.neurax.uniride.drivertracking

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.os.Build

internal class DriverConnectivityMonitor(
    context: Context,
) {
    private val connectivityManager =
        context.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
    private var registeredCallback: ConnectivityManager.NetworkCallback? = null

    fun isCurrentlyOnline(): Boolean {
        val manager = connectivityManager ?: return false
        val activeNetwork = manager.activeNetwork ?: return false
        val capabilities = manager.getNetworkCapabilities(activeNetwork) ?: return false
        return capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) &&
            capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)
    }

    fun register(onConnectivityChanged: (Boolean) -> Unit) {
        val manager = connectivityManager ?: return
        if (registeredCallback != null) return
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.N) return

        val callback =
            object : ConnectivityManager.NetworkCallback() {
                override fun onAvailable(network: Network) {
                    // Wait for onCapabilitiesChanged so the network is confirmed validated.
                }

                override fun onLost(network: Network) {
                    onConnectivityChanged(false)
                }

                override fun onCapabilitiesChanged(
                    network: Network,
                    networkCapabilities: NetworkCapabilities,
                ) {
                    val online =
                        networkCapabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) &&
                            networkCapabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)
                    onConnectivityChanged(online)
                }
            }

        manager.registerDefaultNetworkCallback(callback)
        registeredCallback = callback
        onConnectivityChanged(isCurrentlyOnline())
    }

    fun unregister() {
        val manager = connectivityManager ?: return
        val callback = registeredCallback ?: return
        runCatching {
            manager.unregisterNetworkCallback(callback)
        }
        registeredCallback = null
    }
}
