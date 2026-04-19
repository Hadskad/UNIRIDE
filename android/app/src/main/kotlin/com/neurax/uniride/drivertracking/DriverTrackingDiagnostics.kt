package com.neurax.uniride.drivertracking

import android.content.Context
import android.util.Log
import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.Preferences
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
import org.json.JSONArray
import org.json.JSONObject

private const val DRIVER_TRACKING_LOG_TAG = "DriverTracking"
private const val MAX_DIAGNOSTIC_EVENTS = 30

private val Context.driverTrackingDiagnosticsDataStore: DataStore<Preferences> by preferencesDataStore(
    name = DriverTrackingContract.diagnosticsDataStoreName,
)

internal data class DriverTrackingDiagnosticsEvent(
    val timestampMs: Long,
    val type: String,
    val detail: String,
    val metadata: Map<String, String> = emptyMap(),
) {
    fun toMap(): Map<String, Any?> {
        return mapOf(
            "timestampMs" to timestampMs,
            "type" to type,
            "detail" to detail,
            "metadata" to metadata,
        )
    }

    fun toJsonObject(): JSONObject {
        val metadataObject = JSONObject()
        for ((key, value) in metadata) {
            metadataObject.put(key, value)
        }
        return JSONObject()
            .put("timestampMs", timestampMs)
            .put("type", type)
            .put("detail", detail)
            .put("metadata", metadataObject)
    }

    companion object {
        fun fromJsonObject(json: JSONObject): DriverTrackingDiagnosticsEvent? {
            val timestampMs = json.optLong("timestampMs", 0L).takeIf { it > 0L } ?: return null
            val type = json.optString("type", "").trim()
            val detail = json.optString("detail", "").trim()
            if (type.isEmpty() || detail.isEmpty()) return null

            val metadata = buildMap<String, String> {
                val metadataObject = json.optJSONObject("metadata") ?: return@buildMap
                val keys = metadataObject.keys()
                while (keys.hasNext()) {
                    val key = keys.next().trim()
                    if (key.isEmpty()) continue
                    val value = metadataObject.optString(key, "").trim()
                    if (value.isNotEmpty()) {
                        put(key, value)
                    }
                }
            }

            return DriverTrackingDiagnosticsEvent(
                timestampMs = timestampMs,
                type = type,
                detail = detail,
                metadata = metadata,
            )
        }
    }
}

internal data class DriverTrackingDiagnosticsSnapshot(
    val serviceStartedCount: Int = 0,
    val serviceStoppedCount: Int = 0,
    val locationReceivedCount: Int = 0,
    val keepaliveFiredCount: Int = 0,
    val postSuccessCount: Int = 0,
    val postFailureCount: Int = 0,
    val reconnectDetectedCount: Int = 0,
    val queueFlushCount: Int = 0,
    val recentEvents: List<DriverTrackingDiagnosticsEvent> = emptyList(),
) {
    fun toMap(): Map<String, Any?> {
        return mapOf(
            "serviceStartedCount" to serviceStartedCount,
            "serviceStoppedCount" to serviceStoppedCount,
            "locationReceivedCount" to locationReceivedCount,
            "keepaliveFiredCount" to keepaliveFiredCount,
            "postSuccessCount" to postSuccessCount,
            "postFailureCount" to postFailureCount,
            "reconnectDetectedCount" to reconnectDetectedCount,
            "queueFlushCount" to queueFlushCount,
            "recentEvents" to recentEvents.map { it.toMap() },
        )
    }
}

internal class DriverTrackingDiagnosticsStore(
    private val context: Context,
) {
    suspend fun readSnapshot(): DriverTrackingDiagnosticsSnapshot {
        return context.driverTrackingDiagnosticsDataStore.data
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

    suspend fun recordEvent(
        type: String,
        detail: String,
        metadata: Map<String, String> = emptyMap(),
    ): DriverTrackingDiagnosticsSnapshot {
        var nextSnapshot = DriverTrackingDiagnosticsSnapshot()
        context.driverTrackingDiagnosticsDataStore.edit { prefs ->
            val current = preferencesToSnapshot(prefs)
            val event =
                DriverTrackingDiagnosticsEvent(
                    timestampMs = System.currentTimeMillis(),
                    type = type,
                    detail = detail,
                    metadata = metadata,
                )

            val nextEvents =
                (listOf(event) + current.recentEvents)
                    .take(MAX_DIAGNOSTIC_EVENTS)
            nextSnapshot =
                current.copy(
                    serviceStartedCount = current.serviceStartedCount + counterIncrement(type, Counter.SERVICE_STARTED),
                    serviceStoppedCount = current.serviceStoppedCount + counterIncrement(type, Counter.SERVICE_STOPPED),
                    locationReceivedCount = current.locationReceivedCount + counterIncrement(type, Counter.LOCATION_RECEIVED),
                    keepaliveFiredCount = current.keepaliveFiredCount + counterIncrement(type, Counter.KEEPALIVE_FIRED),
                    postSuccessCount = current.postSuccessCount + counterIncrement(type, Counter.POST_SUCCESS),
                    postFailureCount = current.postFailureCount + counterIncrement(type, Counter.POST_FAILURE),
                    reconnectDetectedCount = current.reconnectDetectedCount + counterIncrement(type, Counter.RECONNECT_DETECTED),
                    queueFlushCount = current.queueFlushCount + counterIncrement(type, Counter.QUEUE_FLUSH),
                    recentEvents = nextEvents,
                )

            prefs[serviceStartedCountKey] = nextSnapshot.serviceStartedCount
            prefs[serviceStoppedCountKey] = nextSnapshot.serviceStoppedCount
            prefs[locationReceivedCountKey] = nextSnapshot.locationReceivedCount
            prefs[keepaliveFiredCountKey] = nextSnapshot.keepaliveFiredCount
            prefs[postSuccessCountKey] = nextSnapshot.postSuccessCount
            prefs[postFailureCountKey] = nextSnapshot.postFailureCount
            prefs[reconnectDetectedCountKey] = nextSnapshot.reconnectDetectedCount
            prefs[queueFlushCountKey] = nextSnapshot.queueFlushCount
            prefs[recentEventsKey] = JSONArray(nextEvents.map { it.toJsonObject() }).toString()
            prefs[lastUpdatedAtKey] = event.timestampMs
        }
        return nextSnapshot
    }

    private fun preferencesToSnapshot(preferences: Preferences): DriverTrackingDiagnosticsSnapshot {
        return DriverTrackingDiagnosticsSnapshot(
            serviceStartedCount = preferences[serviceStartedCountKey] ?: 0,
            serviceStoppedCount = preferences[serviceStoppedCountKey] ?: 0,
            locationReceivedCount = preferences[locationReceivedCountKey] ?: 0,
            keepaliveFiredCount = preferences[keepaliveFiredCountKey] ?: 0,
            postSuccessCount = preferences[postSuccessCountKey] ?: 0,
            postFailureCount = preferences[postFailureCountKey] ?: 0,
            reconnectDetectedCount = preferences[reconnectDetectedCountKey] ?: 0,
            queueFlushCount = preferences[queueFlushCountKey] ?: 0,
            recentEvents = decodeRecentEvents(preferences[recentEventsKey]),
        )
    }

    private fun decodeRecentEvents(raw: String?): List<DriverTrackingDiagnosticsEvent> {
        val encoded = raw?.trim().orEmpty()
        if (encoded.isEmpty()) return emptyList()
        return runCatching {
            val json = JSONArray(encoded)
            buildList {
                for (index in 0 until json.length()) {
                    val event = DriverTrackingDiagnosticsEvent.fromJsonObject(json.optJSONObject(index) ?: continue)
                    if (event != null) add(event)
                }
            }
        }.getOrDefault(emptyList())
    }

    private fun counterIncrement(
        type: String,
        counter: Counter,
    ): Int {
        return if (type == counter.eventType) 1 else 0
    }

    private enum class Counter(val eventType: String) {
        SERVICE_STARTED("service_started"),
        SERVICE_STOPPED("service_stopped"),
        LOCATION_RECEIVED("location_received"),
        KEEPALIVE_FIRED("keepalive_fired"),
        POST_SUCCESS("post_success"),
        POST_FAILURE("post_failure"),
        RECONNECT_DETECTED("reconnect_detected"),
        QUEUE_FLUSH("queue_flush"),
    }

    private companion object {
        val serviceStartedCountKey = intPreferencesKey("service_started_count")
        val serviceStoppedCountKey = intPreferencesKey("service_stopped_count")
        val locationReceivedCountKey = intPreferencesKey("location_received_count")
        val keepaliveFiredCountKey = intPreferencesKey("keepalive_fired_count")
        val postSuccessCountKey = intPreferencesKey("post_success_count")
        val postFailureCountKey = intPreferencesKey("post_failure_count")
        val reconnectDetectedCountKey = intPreferencesKey("reconnect_detected_count")
        val queueFlushCountKey = intPreferencesKey("queue_flush_count")
        val recentEventsKey = stringPreferencesKey("recent_events_json")
        val lastUpdatedAtKey = longPreferencesKey("last_updated_at_ms")
    }
}

internal class DriverTrackingDiagnosticsReporter(
    private val store: DriverTrackingDiagnosticsStore,
) {
    suspend fun info(
        type: String,
        detail: String,
        metadata: Map<String, String> = emptyMap(),
    ) {
        write(Log.INFO, type, detail, metadata)
    }

    suspend fun warn(
        type: String,
        detail: String,
        metadata: Map<String, String> = emptyMap(),
    ) {
        write(Log.WARN, type, detail, metadata)
    }

    private suspend fun write(
        level: Int,
        type: String,
        detail: String,
        metadata: Map<String, String>,
    ) {
        val suffix =
            if (metadata.isEmpty()) {
                ""
            } else {
                metadata.entries.joinToString(
                    prefix = " | ",
                    separator = ", ",
                ) { entry ->
                    "${entry.key}=${entry.value}"
                }
            }
        Log.println(level, DRIVER_TRACKING_LOG_TAG, "[$type] $detail$suffix")
        store.recordEvent(type = type, detail = detail, metadata = metadata)
    }
}
