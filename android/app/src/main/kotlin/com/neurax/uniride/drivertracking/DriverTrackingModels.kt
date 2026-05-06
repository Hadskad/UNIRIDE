package com.neurax.uniride.drivertracking

import android.location.Location
import com.google.android.gms.tasks.Task
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlinx.coroutines.suspendCancellableCoroutine
import org.json.JSONObject

internal data class DriverTrackingLocationSample(
    val driverId: String,
    val lat: Double,
    val lng: Double,
    val available: Boolean,
    val sampledAtMs: Long,
    val accuracyMeters: Double? = null,
    val isKeepalive: Boolean = false,
    val heartbeatAtMs: Long? = null,
) {
    fun toJsonString(): String {
        val json =
            JSONObject()
                .put("driverId", driverId)
                .put("lat", lat)
                .put("lng", lng)
                .put("available", available)
                .put("sampledAtMs", sampledAtMs)
                .put("isKeepalive", isKeepalive)
        accuracyMeters?.let {
            if (it.isFinite()) {
                json.put("accuracyMeters", it)
            }
        }
        heartbeatAtMs?.let { json.put("heartbeatAtMs", it) }
        return json.toString()
    }

    fun copyForOffline(nowMs: Long): DriverTrackingLocationSample {
        return copy(
            available = false,
            sampledAtMs = nowMs,
            isKeepalive = false,
            heartbeatAtMs = null,
        )
    }

    companion object {
        fun fromJsonString(raw: String): DriverTrackingLocationSample? {
            return runCatching {
                val json = JSONObject(raw)
                val driverId = json.optString("driverId", "").trim()
                val lat = json.optDoubleOrNull("lat")
                val lng = json.optDoubleOrNull("lng")
                val available = json.optBooleanOrNull("available")
                val sampledAtMs = json.optPositiveLong("sampledAtMs")
                if (driverId.isEmpty() ||
                    lat == null ||
                    lng == null ||
                    available == null ||
                    sampledAtMs == null
                ) {
                    null
                } else {
                    DriverTrackingLocationSample(
                        driverId = driverId,
                        lat = lat,
                        lng = lng,
                        available = available,
                        sampledAtMs = sampledAtMs,
                        accuracyMeters = json.optDoubleOrNull("accuracyMeters"),
                        isKeepalive = json.optBooleanOrNull("isKeepalive") ?: false,
                        heartbeatAtMs = json.optPositiveLong("heartbeatAtMs"),
                    )
                }
            }.getOrNull()
        }

        fun fromLocation(
            driverId: String,
            location: Location,
            available: Boolean,
        ): DriverTrackingLocationSample {
            val sampledAtMs =
                if (location.time > 0L) location.time else System.currentTimeMillis()
            val accuracy =
                if (location.hasAccuracy() && location.accuracy.isFinite()) {
                    location.accuracy.toDouble()
                } else {
                    null
                }
            return DriverTrackingLocationSample(
                driverId = driverId,
                lat = location.latitude,
                lng = location.longitude,
                available = available,
                sampledAtMs = sampledAtMs,
                accuracyMeters = accuracy,
            )
        }
    }
}

internal data class DriverTrackingAck(
    val effectiveLocation: DriverTrackingLocationSample,
    val effectiveReceivedAtMs: Long,
) {
    companion object {
        fun tryParse(
            rawBody: String,
            fallbackLocation: DriverTrackingLocationSample,
        ): DriverTrackingAck? {
            return runCatching {
                val map = JSONObject(rawBody)
                val driverId =
                    map.optString("driverId", fallbackLocation.driverId).trim()
                val effectiveReceivedAtMs =
                    map.optPositiveLong("effectiveReceivedAt")
                        ?: map.optPositiveLong("receivedAt")
                val effectiveSampledAtMs =
                    map.optPositiveLong("effectiveSampledAtMs")
                        ?: map.optPositiveLong("sampledAtMs")
                        ?: fallbackLocation.sampledAtMs
                val effectiveLat =
                    map.optDoubleOrNull("effectiveLat")
                        ?: map.optDoubleOrNull("lat")
                        ?: fallbackLocation.lat
                val effectiveLng =
                    map.optDoubleOrNull("effectiveLng")
                        ?: map.optDoubleOrNull("lng")
                        ?: fallbackLocation.lng
                val effectiveAvailable =
                    map.optBooleanOrNull("effectiveAvailable")
                        ?: map.optBooleanOrNull("available")
                        ?: fallbackLocation.available
                val effectiveIsKeepalive =
                    map.optBooleanOrNull("effectiveIsKeepalive")
                        ?: map.optBooleanOrNull("isKeepalive")
                        ?: fallbackLocation.isKeepalive
                val effectiveHeartbeatAtMs =
                    map.optPositiveLong("effectiveHeartbeatAtMs")
                        ?: map.optPositiveLong("heartbeatAtMs")
                        ?: fallbackLocation.heartbeatAtMs

                if (driverId.isEmpty() || effectiveReceivedAtMs == null) {
                    null
                } else {
                    DriverTrackingAck(
                        effectiveLocation =
                            DriverTrackingLocationSample(
                                driverId = driverId,
                                lat = effectiveLat,
                                lng = effectiveLng,
                                available = effectiveAvailable,
                                sampledAtMs = effectiveSampledAtMs,
                                accuracyMeters = fallbackLocation.accuracyMeters,
                                isKeepalive = effectiveIsKeepalive,
                                heartbeatAtMs = effectiveHeartbeatAtMs,
                            ),
                        effectiveReceivedAtMs = effectiveReceivedAtMs,
                    )
                }
            }.getOrNull()
        }
    }
}

internal sealed class DriverLocationPostResult {
    data class Success(
        val ack: DriverTrackingAck,
        val responseCode: Int,
    ) : DriverLocationPostResult()

    data class Delayed(
        val message: String,
        val responseCode: Int? = null,
        val failureReason: String? = null,
        val exceptionClass: String? = null,
        val endpointHost: String? = null,
    ) : DriverLocationPostResult()

    data class AuthFailure(
        val message: String,
        val responseCode: Int? = null,
        val failureReason: String? = null,
        val exceptionClass: String? = null,
        val endpointHost: String? = null,
    ) : DriverLocationPostResult()
}

internal suspend fun <T> Task<T>.await(): T {
    return suspendCancellableCoroutine { continuation ->
        addOnCompleteListener { task ->
            if (task.isSuccessful) {
                @Suppress("UNCHECKED_CAST")
                continuation.resume(task.result as T)
            } else {
                val error =
                    task.exception
                        ?: IllegalStateException("Task completed without a result.")
                continuation.resumeWithException(error)
            }
        }
    }
}

private fun JSONObject.optPositiveLong(key: String): Long? {
    val value = opt(key)
    return when (value) {
        is Number -> value.toLong().takeIf { it > 0L }
        is String -> value.toLongOrNull()?.takeIf { it > 0L }
        else -> null
    }
}

private fun JSONObject.optDoubleOrNull(key: String): Double? {
    val value = opt(key)
    return when (value) {
        is Number -> value.toDouble()
        is String -> value.toDoubleOrNull()
        else -> null
    }
}

private fun JSONObject.optBooleanOrNull(key: String): Boolean? {
    val value = opt(key)
    return when (value) {
        is Boolean -> value
        is Number -> value.toInt() != 0
        is String -> {
            when (value.trim().lowercase()) {
                "true" -> true
                "false" -> false
                else -> null
            }
        }
        else -> null
    }
}
