package com.neurax.uniride.drivertracking

internal enum class DriverTrackingMode(val wireValue: String) {
    ONLINE_IDLE("onlineIdle"),
    ACTIVE_RIDE("activeRide"),
    ;

    companion object {
        fun fromWireValue(value: String?): DriverTrackingMode {
            return entries.firstOrNull { it.wireValue == value } ?: ONLINE_IDLE
        }
    }
}

internal enum class DriverTrackingStatus(val wireValue: String) {
    OFFLINE("offline"),
    LOCATING("locating"),
    DISCOVERABLE("discoverable"),
    DELAYED("delayed"),
    AUTH_FAILED("authFailed"),
    PERMISSION_DENIED("permissionDenied"),
    SERVICES_OFF("servicesOff"),
    FOREGROUND_ONLY("foregroundOnly"),
    ;

    companion object {
        fun fromWireValue(value: String?): DriverTrackingStatus {
            return entries.firstOrNull { it.wireValue == value } ?: OFFLINE
        }
    }
}

internal data class DriverTrackingSnapshot(
    val driverOnline: Boolean = false,
    val userRequestedOffline: Boolean = false,
    val driverId: String? = null,
    val mode: DriverTrackingMode = DriverTrackingMode.ONLINE_IDLE,
    val status: DriverTrackingStatus = DriverTrackingStatus.OFFLINE,
    val serviceRunning: Boolean = false,
    val startedAtMs: Long? = null,
    val updatedAtMs: Long = System.currentTimeMillis(),
    val connectivityOnline: Boolean? = null,
    val lastKnownLat: Double? = null,
    val lastKnownLng: Double? = null,
    val lastSampledAtMs: Long? = null,
    val lastPostAttemptAtMs: Long? = null,
    val lastAckAtMs: Long? = null,
    val pendingPayloadJson: String? = null,
    val failureCount: Int = 0,
    val apiBaseUrl: String? = null,
) {
    fun toMap(): Map<String, Any?> {
        return mapOf(
            "driverOnline" to driverOnline,
            "userRequestedOffline" to userRequestedOffline,
            "driverId" to driverId,
            "mode" to mode.wireValue,
            "status" to status.wireValue,
            "serviceRunning" to serviceRunning,
            "startedAtMs" to startedAtMs,
            "updatedAtMs" to updatedAtMs,
            "connectivityOnline" to connectivityOnline,
            "lastKnownLat" to lastKnownLat,
            "lastKnownLng" to lastKnownLng,
            "lastSampledAtMs" to lastSampledAtMs,
            "lastPostAttemptAtMs" to lastPostAttemptAtMs,
            "lastAckAtMs" to lastAckAtMs,
            "pendingPayloadJson" to pendingPayloadJson,
            "failureCount" to failureCount,
            "apiBaseUrl" to apiBaseUrl,
        )
    }
}
