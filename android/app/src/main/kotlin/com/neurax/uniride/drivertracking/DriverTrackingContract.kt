package com.neurax.uniride.drivertracking

internal object DriverTrackingContract {
    const val methodChannelName = "com.neurax.uniride/driver_tracking"

    const val methodStartTracking = "startTracking"
    const val methodStopTracking = "stopTracking"
    const val methodSetTrackingMode = "setTrackingMode"
    const val methodGetTrackingSnapshot = "getTrackingSnapshot"
    const val methodGetTrackingDiagnostics = "getTrackingDiagnostics"

    const val actionStartTracking = "com.neurax.uniride.drivertracking.action.START"
    const val actionStopTracking = "com.neurax.uniride.drivertracking.action.STOP"
    const val actionSetTrackingMode = "com.neurax.uniride.drivertracking.action.SET_MODE"
    const val actionGoOffline = "com.neurax.uniride.drivertracking.action.GO_OFFLINE"

    const val extraDriverId = "extra_driver_id"
    const val extraTrackingMode = "extra_tracking_mode"
    const val extraAuthContext = "extra_auth_context"

    const val notificationChannelId = "driver_tracking_foreground"
    const val notificationId = 41017
    const val dataStoreName = "driver_tracking_state"
    const val diagnosticsDataStoreName = "driver_tracking_diagnostics"
    const val safetyNetWorkName = "driver_tracking_safety_net"
}
