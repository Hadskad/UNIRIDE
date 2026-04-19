package com.neurax.uniride.drivertracking

import android.content.Context
import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.booleanPreferencesKey
import androidx.datastore.preferences.core.doublePreferencesKey
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.emptyPreferences
import androidx.datastore.preferences.core.intPreferencesKey
import androidx.datastore.preferences.core.longPreferencesKey
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import java.io.IOException
import kotlinx.coroutines.flow.catch
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map

private val Context.driverTrackingDataStore: DataStore<Preferences> by preferencesDataStore(
    name = DriverTrackingContract.dataStoreName,
)

internal class DriverTrackingStateStore(
    private val context: Context,
) {
    suspend fun readSnapshot(): DriverTrackingSnapshot {
        return context.driverTrackingDataStore.data
            .catch { error ->
                if (error is IOException) {
                    emit(emptyPreferences())
                } else {
                    throw error
                }
            }
            .map(::preferencesToSnapshot)
            .first()
    }

    suspend fun writeSnapshot(snapshot: DriverTrackingSnapshot) {
        context.driverTrackingDataStore.edit { prefs ->
            prefs[driverOnlineKey] = snapshot.driverOnline
            prefs[userRequestedOfflineKey] = snapshot.userRequestedOffline
            prefs[driverIdKey] = snapshot.driverId.orEmpty()
            prefs[modeKey] = snapshot.mode.wireValue
            prefs[statusKey] = snapshot.status.wireValue
            prefs[serviceRunningKey] = snapshot.serviceRunning
            prefs[updatedAtKey] = snapshot.updatedAtMs
            snapshot.lastKnownLat?.let { prefs[lastKnownLatKey] = it } ?: prefs.remove(lastKnownLatKey)
            snapshot.lastKnownLng?.let { prefs[lastKnownLngKey] = it } ?: prefs.remove(lastKnownLngKey)
            snapshot.lastSampledAtMs?.let { prefs[lastSampledAtKey] = it }
                ?: prefs.remove(lastSampledAtKey)
            snapshot.lastPostAttemptAtMs?.let { prefs[lastPostAttemptAtKey] = it }
                ?: prefs.remove(lastPostAttemptAtKey)
            snapshot.lastAckAtMs?.let { prefs[lastAckAtKey] = it } ?: prefs.remove(lastAckAtKey)
            snapshot.pendingPayloadJson?.let { prefs[pendingPayloadKey] = it }
                ?: prefs.remove(pendingPayloadKey)
            prefs[failureCountKey] = snapshot.failureCount
            snapshot.apiBaseUrl?.let { prefs[apiBaseUrlKey] = it } ?: prefs.remove(apiBaseUrlKey)
            snapshot.startedAtMs?.let { prefs[startedAtKey] = it } ?: prefs.remove(startedAtKey)
            snapshot.connectivityOnline?.let { prefs[connectivityOnlineKey] = it }
                ?: prefs.remove(connectivityOnlineKey)
        }
    }

    suspend fun updateSnapshot(
        transform: (DriverTrackingSnapshot) -> DriverTrackingSnapshot,
    ): DriverTrackingSnapshot {
        var nextSnapshot = DriverTrackingSnapshot()
        context.driverTrackingDataStore.edit { prefs ->
            val current = preferencesToSnapshot(prefs)
            nextSnapshot = transform(current)
            prefs[driverOnlineKey] = nextSnapshot.driverOnline
            prefs[userRequestedOfflineKey] = nextSnapshot.userRequestedOffline
            prefs[driverIdKey] = nextSnapshot.driverId.orEmpty()
            prefs[modeKey] = nextSnapshot.mode.wireValue
            prefs[statusKey] = nextSnapshot.status.wireValue
            prefs[serviceRunningKey] = nextSnapshot.serviceRunning
            prefs[updatedAtKey] = nextSnapshot.updatedAtMs
            nextSnapshot.lastKnownLat?.let { prefs[lastKnownLatKey] = it }
                ?: prefs.remove(lastKnownLatKey)
            nextSnapshot.lastKnownLng?.let { prefs[lastKnownLngKey] = it }
                ?: prefs.remove(lastKnownLngKey)
            nextSnapshot.lastSampledAtMs?.let { prefs[lastSampledAtKey] = it }
                ?: prefs.remove(lastSampledAtKey)
            nextSnapshot.lastPostAttemptAtMs?.let { prefs[lastPostAttemptAtKey] = it }
                ?: prefs.remove(lastPostAttemptAtKey)
            nextSnapshot.lastAckAtMs?.let { prefs[lastAckAtKey] = it }
                ?: prefs.remove(lastAckAtKey)
            nextSnapshot.pendingPayloadJson?.let { prefs[pendingPayloadKey] = it }
                ?: prefs.remove(pendingPayloadKey)
            prefs[failureCountKey] = nextSnapshot.failureCount
            nextSnapshot.apiBaseUrl?.let { prefs[apiBaseUrlKey] = it }
                ?: prefs.remove(apiBaseUrlKey)
            nextSnapshot.startedAtMs?.let { prefs[startedAtKey] = it } ?: prefs.remove(startedAtKey)
            nextSnapshot.connectivityOnline?.let { prefs[connectivityOnlineKey] = it }
                ?: prefs.remove(connectivityOnlineKey)
        }
        return nextSnapshot
    }

    private fun preferencesToSnapshot(preferences: Preferences): DriverTrackingSnapshot {
        val driverId = preferences[driverIdKey]?.trim().orEmpty().ifBlank { null }
        return DriverTrackingSnapshot(
            driverOnline = preferences[driverOnlineKey] ?: false,
            userRequestedOffline = preferences[userRequestedOfflineKey] ?: false,
            driverId = driverId,
            mode = DriverTrackingMode.fromWireValue(preferences[modeKey]),
            status = DriverTrackingStatus.fromWireValue(preferences[statusKey]),
            serviceRunning = preferences[serviceRunningKey] ?: false,
            startedAtMs = preferences[startedAtKey],
            updatedAtMs = preferences[updatedAtKey] ?: System.currentTimeMillis(),
            connectivityOnline = preferences[connectivityOnlineKey],
            lastKnownLat = preferences[lastKnownLatKey],
            lastKnownLng = preferences[lastKnownLngKey],
            lastSampledAtMs = preferences[lastSampledAtKey],
            lastPostAttemptAtMs = preferences[lastPostAttemptAtKey],
            lastAckAtMs = preferences[lastAckAtKey],
            pendingPayloadJson = preferences[pendingPayloadKey]?.trim()?.ifBlank { null },
            failureCount = preferences[failureCountKey] ?: 0,
            apiBaseUrl = preferences[apiBaseUrlKey]?.trim()?.ifBlank { null },
        )
    }

    private companion object {
        val driverOnlineKey = booleanPreferencesKey("driver_online")
        val userRequestedOfflineKey = booleanPreferencesKey("user_requested_offline")
        val driverIdKey = stringPreferencesKey("driver_id")
        val modeKey = stringPreferencesKey("mode")
        val statusKey = stringPreferencesKey("status")
        val serviceRunningKey = booleanPreferencesKey("service_running")
        val startedAtKey = longPreferencesKey("started_at_ms")
        val updatedAtKey = longPreferencesKey("updated_at_ms")
        val connectivityOnlineKey = booleanPreferencesKey("connectivity_online")
        val lastKnownLatKey = doublePreferencesKey("last_known_lat")
        val lastKnownLngKey = doublePreferencesKey("last_known_lng")
        val lastSampledAtKey = longPreferencesKey("last_sampled_at_ms")
        val lastPostAttemptAtKey = longPreferencesKey("last_post_attempt_at_ms")
        val lastAckAtKey = longPreferencesKey("last_ack_at_ms")
        val pendingPayloadKey = stringPreferencesKey("pending_payload_json")
        val failureCountKey = intPreferencesKey("failure_count")
        val apiBaseUrlKey = stringPreferencesKey("api_base_url")
    }
}
