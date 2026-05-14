package com.neurax.uniride.drivertracking

import android.Manifest
import android.content.Context
import android.location.Location
import android.location.LocationManager
import android.os.Build
import android.os.Looper
import androidx.core.content.ContextCompat
import androidx.core.location.LocationManagerCompat
import com.google.android.gms.location.LocationCallback
import com.google.android.gms.location.LocationRequest
import com.google.android.gms.location.LocationResult
import com.google.android.gms.location.LocationServices
import com.google.android.gms.location.Priority
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

internal class DriverTrackingCoordinator(
    context: Context,
    private val stateStore: DriverTrackingStateStore,
    private val connectivityMonitor: DriverConnectivityMonitor,
    private val locationPoster: DriverLocationPoster,
    private val diagnosticsReporter: DriverTrackingDiagnosticsReporter,
    private val onSnapshotUpdated: (DriverTrackingSnapshot) -> Unit = {},
) {
    private val appContext = context.applicationContext
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val locationClient = LocationServices.getFusedLocationProviderClient(appContext)
    private val locationManager =
        appContext.getSystemService(Context.LOCATION_SERVICE) as? LocationManager
    private val postMutex = Mutex()

    private var monitoringConnectivity = false
    private var locationCallback: LocationCallback? = null
    private var retryJob: Job? = null
    private var keepAliveJob: Job? = null
    private var currentDriverId: String? = null
    private var currentMode: DriverTrackingMode = DriverTrackingMode.ONLINE_IDLE
    private var movementAnchorSample: DriverTrackingLocationSample? = null
    private var lastMovementAtMs: Long? = null

    suspend fun startTracking(
        driverId: String,
        mode: DriverTrackingMode,
        authContext: Map<String, Any?>?,
    ): DriverTrackingSnapshot {
        currentDriverId = driverId
        currentMode = mode
        movementAnchorSample = null
        lastMovementAtMs = null
        locationPoster.updateAuthContext(authContext)
        val apiBaseUrl = locationPoster.currentAuthContext()["apiBaseUrl"]?.toString()?.trim()?.ifEmpty { null }
        ensureConnectivityMonitoring()
        ensureKeepAliveLoop()

        val now = System.currentTimeMillis()
        val snapshot =
            updateSnapshot {
                it.copy(
                    driverOnline = true,
                    userRequestedOffline = false,
                    driverId = driverId,
                    mode = mode,
                    status = healthyStatus(DriverTrackingStatus.LOCATING),
                    serviceRunning = true,
                    startedAtMs = it.startedAtMs ?: now,
                    updatedAtMs = now,
                    connectivityOnline = connectivityMonitor.isCurrentlyOnline(),
                    apiBaseUrl = apiBaseUrl,
                )
            }

        val blockingStatus = blockingStatus()
        if (blockingStatus != null) {
            cancelRetry()
            diagnosticsReporter.warn(
                type = "post_failure",
                detail = "Native driver tracking is blocked before location updates could start.",
                metadata = mapOf("status" to blockingStatus.wireValue),
            )
            return updateSnapshot {
                it.copy(
                    status = blockingStatus,
                    updatedAtMs = System.currentTimeMillis(),
                )
            }
        }

        startLocationUpdates(mode)
        loadLastKnownLocation(driverId)
        requestImmediateFlush(allowLastKnownFallback = false)
        return snapshot
    }

    suspend fun stopTracking(userRequestedOffline: Boolean = false): DriverTrackingSnapshot {
        val snapshot = stateStore.readSnapshot()
        cancelRetry()
        cancelKeepAliveLoop()
        removeLocationUpdates()
        stopConnectivityMonitoring()

        val lastKnown = snapshot.toLastKnownSample()
        if (snapshot.driverId != null && lastKnown != null) {
            val offlineSample = lastKnown.copyForOffline(System.currentTimeMillis())
            postWithoutRetry(offlineSample)
        }

        locationPoster.clearAuthContext()
        currentDriverId = null
        currentMode = DriverTrackingMode.ONLINE_IDLE
        movementAnchorSample = null
        lastMovementAtMs = null
        return updateSnapshot {
            it.copy(
                driverOnline = false,
                userRequestedOffline = userRequestedOffline,
                driverId = null,
                mode = DriverTrackingMode.ONLINE_IDLE,
                status = DriverTrackingStatus.OFFLINE,
                serviceRunning = false,
                startedAtMs = null,
                updatedAtMs = System.currentTimeMillis(),
                pendingPayloadJson = null,
                failureCount = 0,
            )
        }
    }

    suspend fun setTrackingMode(mode: DriverTrackingMode): DriverTrackingSnapshot {
        currentMode = mode
        val snapshot =
            updateSnapshot {
                it.copy(
                    mode = mode,
                    updatedAtMs = System.currentTimeMillis(),
                )
            }
        if (snapshot.serviceRunning && blockingStatus() == null) {
            startLocationUpdates(mode)
        }
        if (snapshot.serviceRunning) {
            cancelKeepAliveLoop()
            ensureKeepAliveLoop()
        }
        return stateStore.readSnapshot()
    }

    suspend fun currentSnapshot(): DriverTrackingSnapshot {
        return stateStore.readSnapshot()
    }

    fun shutdown() {
        cancelRetry()
        cancelKeepAliveLoop()
        stopConnectivityMonitoring()
        removeLocationUpdates()
        scope.cancel()
    }

    private fun startLocationUpdates(mode: DriverTrackingMode) {
        val driverId = currentDriverId ?: return
        removeLocationUpdates()

        val callback =
            object : LocationCallback() {
                override fun onLocationResult(result: LocationResult) {
                    val latest = result.lastLocation ?: return
                    scope.launch {
                        handleLocationSample(
                            DriverTrackingLocationSample.fromLocation(
                                driverId = driverId,
                                location = latest,
                                available = true,
                            ),
                        )
                    }
                }
            }

        locationCallback = callback
        runCatching {
            locationClient.requestLocationUpdates(
                locationRequestFor(mode),
                callback,
                Looper.getMainLooper(),
            )
        }.onFailure {
            scope.launch {
                cancelRetry()
                updateSnapshot { current ->
                    current.copy(
                        status = DriverTrackingStatus.PERMISSION_DENIED,
                        updatedAtMs = System.currentTimeMillis(),
                    )
                }
            }
        }
    }

    private fun removeLocationUpdates() {
        val callback = locationCallback ?: return
        locationClient.removeLocationUpdates(callback)
        locationCallback = null
    }

    private suspend fun loadLastKnownLocation(driverId: String) {
        val location = runCatching { locationClient.lastLocation.await() }.getOrNull() ?: return
        handleLocationSample(
            DriverTrackingLocationSample.fromLocation(
                driverId = driverId,
                location = location,
                available = true,
            ),
        )
    }

    private suspend fun handleLocationSample(sample: DriverTrackingLocationSample) {
        if (sample.driverId != currentDriverId) return

        val current = stateStore.readSnapshot()
        val existingSampledAt = current.lastSampledAtMs
        if (existingSampledAt != null && sample.sampledAtMs < existingSampledAt) {
            return
        }
        val movementState = classifyMovement(sample)
        val cadence = cadenceFor(currentMode, movementState)

        updateSnapshot {
            it.copy(
                driverOnline = true,
                driverId = sample.driverId,
                mode = currentMode,
                status = healthyStatus(DriverTrackingStatus.LOCATING),
                serviceRunning = true,
                updatedAtMs = System.currentTimeMillis(),
                lastKnownLat = sample.lat,
                lastKnownLng = sample.lng,
                lastSampledAtMs = sample.sampledAtMs,
            )
        }

        diagnosticsReporter.info(
            type = "location_received",
            detail = "Native driver location sample received.",
            metadata =
                buildMap {
                    put("mode", currentMode.wireValue)
                    put("sampledAtMs", sample.sampledAtMs.toString())
                    put("movementState", movementState.wireValue)
                    put("targetPostIntervalMs", cadence.postIntervalMs.toString())
                    sample.accuracyMeters?.let {
                        put("accuracyMeters", it.toString())
                    }
                },
        )
        if (!shouldPostPositionSample(sample, current, cadence)) {
            return
        }
        postSample(sample, allowRetry = true)
    }

    private suspend fun postSample(
        sample: DriverTrackingLocationSample,
        allowRetry: Boolean,
    ) {
        if (!shouldAttemptPosts()) return

        postMutex.withLock {
            val current = stateStore.readSnapshot()
            if (current.driverId != sample.driverId || !current.driverOnline) return

            val attemptAtMs = System.currentTimeMillis()
            updateSnapshot {
                it.copy(
                    lastPostAttemptAtMs = attemptAtMs,
                    updatedAtMs = attemptAtMs,
                )
            }

            when (val result = locationPoster.postLocation(sample)) {
                is DriverLocationPostResult.Success -> {
                    cancelRetry()
                    val ack = result.ack
                    updateSnapshot {
                        it.copy(
                            status = healthyStatus(DriverTrackingStatus.DISCOVERABLE),
                            updatedAtMs = System.currentTimeMillis(),
                            lastKnownLat = ack.effectiveLocation.lat,
                            lastKnownLng = ack.effectiveLocation.lng,
                            lastSampledAtMs = ack.effectiveLocation.sampledAtMs,
                            lastAckAtMs = ack.effectiveReceivedAtMs,
                            pendingPayloadJson = null,
                            failureCount = 0,
                        )
                    }
                    diagnosticsReporter.info(
                        type = "post_success",
                        detail = "Native driver location post succeeded.",
                        metadata =
                            buildMap {
                                put("kind", sampleKind(sample))
                                put("responseCode", result.responseCode.toString())
                                put("ackAtMs", ack.effectiveReceivedAtMs.toString())
                            },
                    )
                }

                is DriverLocationPostResult.AuthFailure -> {
                    cancelRetry()
                    updateSnapshot {
                        it.copy(
                            status = DriverTrackingStatus.AUTH_FAILED,
                            updatedAtMs = System.currentTimeMillis(),
                            pendingPayloadJson = sample.toJsonString(),
                            failureCount = it.failureCount + 1,
                        )
                    }
                    diagnosticsReporter.warn(
                        type = "post_failure",
                        detail = result.message,
                        metadata =
                            buildMap {
                                put("kind", sampleKind(sample))
                                result.responseCode?.let {
                                    put("responseCode", it.toString())
                                }
                                result.failureReason?.let {
                                    put("failureReason", it)
                                }
                                result.exceptionClass?.let {
                                    put("exceptionClass", it)
                                }
                                result.endpointHost?.let {
                                    put("endpointHost", it)
                                }
                            },
                    )
                }

                is DriverLocationPostResult.Delayed -> {
                    updateSnapshot {
                        it.copy(
                            status = DriverTrackingStatus.DELAYED,
                            updatedAtMs = System.currentTimeMillis(),
                            pendingPayloadJson = sample.toJsonString(),
                            failureCount = it.failureCount + 1,
                        )
                    }
                    diagnosticsReporter.warn(
                        type = "post_failure",
                        detail = result.message,
                        metadata =
                            buildMap {
                                put("kind", sampleKind(sample))
                                result.responseCode?.let {
                                    put("responseCode", it.toString())
                                }
                                result.failureReason?.let {
                                    put("failureReason", it)
                                }
                                result.exceptionClass?.let {
                                    put("exceptionClass", it)
                                }
                                result.endpointHost?.let {
                                    put("endpointHost", it)
                                }
                            },
                    )
                    if (allowRetry) {
                        scheduleRetry()
                    }
                }
            }
        }
    }

    private suspend fun postWithoutRetry(sample: DriverTrackingLocationSample) {
        if (!connectivityMonitor.isCurrentlyOnline()) return
        postMutex.withLock {
            val attemptAtMs = System.currentTimeMillis()
            updateSnapshot {
                it.copy(
                    lastPostAttemptAtMs = attemptAtMs,
                    updatedAtMs = attemptAtMs,
                )
            }
            when (val result = locationPoster.postLocation(sample)) {
                is DriverLocationPostResult.Success -> {
                    updateSnapshot {
                        it.copy(
                            lastAckAtMs = result.ack.effectiveReceivedAtMs,
                            pendingPayloadJson = null,
                            failureCount = 0,
                            updatedAtMs = System.currentTimeMillis(),
                        )
                    }
                }

                is DriverLocationPostResult.AuthFailure,
                is DriverLocationPostResult.Delayed,
                -> {
                    // Do not keep offline retries alive while stopping the service.
                }
            }
        }
    }

    private fun requestImmediateFlush(allowLastKnownFallback: Boolean = true) {
        cancelRetry()
        scope.launch {
            val candidate = recoveryCandidate()
            if (candidate != null) {
                diagnosticsReporter.info(
                    type = "queue_flush",
                    detail = "Native driver tracking is flushing a queued or cached sample.",
                    metadata =
                        mapOf(
                            "kind" to sampleKind(candidate),
                            "hasPendingPayload" to (stateStore.readSnapshot().pendingPayloadJson != null).toString(),
                        ),
                )
                postSample(candidate, allowRetry = true)
            } else if (allowLastKnownFallback) {
                val driverId = currentDriverId ?: return@launch
                diagnosticsReporter.info(
                    type = "queue_flush",
                    detail = "Native driver tracking is requesting a last known location fallback.",
                    metadata = mapOf("kind" to "lastKnownFallback"),
                )
                loadLastKnownLocation(driverId)
            }
        }
    }

    private suspend fun recoveryCandidate(): DriverTrackingLocationSample? {
        val snapshot = stateStore.readSnapshot()
        val pending = snapshot.pendingPayloadJson?.let(DriverTrackingLocationSample::fromJsonString)
        if (pending != null && pending.driverId == snapshot.driverId) {
            return pending
        }
        return snapshot.toLastKnownSample()
    }

    private fun ensureKeepAliveLoop() {
        if (keepAliveJob != null) return
        keepAliveJob =
            scope.launch {
                while (isActive) {
                    delay(keepAliveCheckIntervalMs(stateStore.readSnapshot().mode))
                    maybeSendKeepAlive()
                }
            }
    }

    private fun cancelKeepAliveLoop() {
        keepAliveJob?.cancel()
        keepAliveJob = null
    }

    private suspend fun maybeSendKeepAlive() {
        val snapshot = stateStore.readSnapshot()
        if (!snapshot.driverOnline || snapshot.status == DriverTrackingStatus.AUTH_FAILED) return
        if (snapshot.pendingPayloadJson != null || retryJob != null) return
        if (!shouldAttemptPosts()) return

        val referenceTime =
            snapshot.lastAckAtMs ?: snapshot.lastPostAttemptAtMs ?: snapshot.lastSampledAtMs
        if (referenceTime != null &&
            System.currentTimeMillis() - referenceTime < keepAlivePostAgeMs(snapshot.mode)
        ) {
            return
        }

        val latest = snapshot.toLastKnownSample() ?: return
        val keepAlive =
            latest.copy(
                available = true,
                isKeepalive = true,
                heartbeatAtMs = System.currentTimeMillis(),
            )
        diagnosticsReporter.info(
            type = "keepalive_fired",
            detail = "Native driver keepalive fired because no fresh post was acknowledged recently.",
            metadata = mapOf("sampledAtMs" to latest.sampledAtMs.toString()),
        )
        postSample(keepAlive, allowRetry = true)
    }

    private fun scheduleRetry() {
        if (retryJob != null) return
        retryJob =
            scope.launch {
                val snapshot = stateStore.readSnapshot()
                val delayMs = retryDelayMs(snapshot.failureCount)
                delay(delayMs)
                retryJob = null
                val candidate = recoveryCandidate() ?: return@launch
                postSample(candidate, allowRetry = true)
            }
    }

    private fun cancelRetry() {
        retryJob?.cancel()
        retryJob = null
    }

    private fun retryDelayMs(failureCount: Int): Long {
        return when (failureCount.coerceIn(1, 5)) {
            1 -> 3_000L
            2 -> 6_000L
            3 -> 12_000L
            4 -> 24_000L
            else -> 45_000L
        }
    }

    private fun locationRequestFor(mode: DriverTrackingMode): LocationRequest {
        val profile = profileFor(mode)
        return LocationRequest.Builder(Priority.PRIORITY_HIGH_ACCURACY, profile.intervalMillis)
            .setMinUpdateIntervalMillis(profile.intervalMillis)
            .setMinUpdateDistanceMeters(profile.minDistanceMeters)
            .setMaxUpdateDelayMillis(0)
            .setWaitForAccurateLocation(true)
            .build()
    }

    private fun profileFor(mode: DriverTrackingMode): TrackingProfile {
        return when (mode) {
            DriverTrackingMode.ONLINE_IDLE ->
                TrackingProfile(
                    intervalMillis = 10_000L,
                    minDistanceMeters = 15f,
                )

            DriverTrackingMode.ACTIVE_RIDE ->
                TrackingProfile(
                    intervalMillis = 5_000L,
                    minDistanceMeters = 8f,
                )
        }
    }

    private fun shouldPostPositionSample(
        sample: DriverTrackingLocationSample,
        snapshot: DriverTrackingSnapshot,
        cadence: PostCadence,
    ): Boolean {
        if (!sample.available || sample.isKeepalive) return true
        if (snapshot.lastPostAttemptAtMs == null) return true
        return sample.sampledAtMs - snapshot.lastPostAttemptAtMs >= cadence.postIntervalMs
    }

    private fun classifyMovement(sample: DriverTrackingLocationSample): MovementState {
        val anchor = movementAnchorSample
        if (anchor == null) {
            movementAnchorSample = sample
            lastMovementAtMs = sample.sampledAtMs
            return MovementState.MOVING
        }

        val distanceMeters = distanceMeters(anchor, sample)
        if (distanceMeters >= MOVEMENT_DISTANCE_THRESHOLD_METERS) {
            movementAnchorSample = sample
            lastMovementAtMs = sample.sampledAtMs
            return MovementState.MOVING
        }

        val stationaryDurationMs = sample.sampledAtMs - (lastMovementAtMs ?: sample.sampledAtMs)
        return if (stationaryDurationMs >= STATIONARY_THRESHOLD_MS) {
            MovementState.STATIONARY
        } else {
            MovementState.MOVING
        }
    }

    private fun cadenceFor(
        mode: DriverTrackingMode,
        movementState: MovementState,
    ): PostCadence {
        return when (mode) {
            DriverTrackingMode.ONLINE_IDLE ->
                when (movementState) {
                    MovementState.MOVING -> PostCadence(postIntervalMs = 10_000L)
                    MovementState.STATIONARY -> PostCadence(postIntervalMs = 20_000L)
                }

            DriverTrackingMode.ACTIVE_RIDE ->
                when (movementState) {
                    MovementState.MOVING -> PostCadence(postIntervalMs = 5_000L)
                    MovementState.STATIONARY -> PostCadence(postIntervalMs = 5_000L)
                }
        }
    }

    private fun keepAlivePostAgeMs(mode: DriverTrackingMode): Long {
        return when (mode) {
            DriverTrackingMode.ONLINE_IDLE -> ONLINE_IDLE_KEEP_ALIVE_POST_AGE_MS
            DriverTrackingMode.ACTIVE_RIDE -> ACTIVE_RIDE_KEEP_ALIVE_POST_AGE_MS
        }
    }

    private fun keepAliveCheckIntervalMs(mode: DriverTrackingMode): Long {
        return when (mode) {
            DriverTrackingMode.ONLINE_IDLE -> ONLINE_IDLE_KEEP_ALIVE_CHECK_INTERVAL_MS
            DriverTrackingMode.ACTIVE_RIDE -> ACTIVE_RIDE_KEEP_ALIVE_CHECK_INTERVAL_MS
        }
    }

    private fun distanceMeters(
        left: DriverTrackingLocationSample,
        right: DriverTrackingLocationSample,
    ): Float {
        val result = FloatArray(1)
        Location.distanceBetween(left.lat, left.lng, right.lat, right.lng, result)
        return result.firstOrNull() ?: 0f
    }

    private fun blockingStatus(): DriverTrackingStatus? {
        if (!isLocationServicesEnabled()) {
            return DriverTrackingStatus.SERVICES_OFF
        }
        if (!hasLocationPermission()) {
            return DriverTrackingStatus.PERMISSION_DENIED
        }
        return null
    }

    private fun healthyStatus(status: DriverTrackingStatus): DriverTrackingStatus {
        if ((status == DriverTrackingStatus.LOCATING ||
                status == DriverTrackingStatus.DISCOVERABLE) &&
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q &&
            !hasBackgroundLocationPermission()
        ) {
            return DriverTrackingStatus.FOREGROUND_ONLY
        }
        return status
    }

    private fun hasLocationPermission(): Boolean {
        return ContextCompat.checkSelfPermission(
            appContext,
            Manifest.permission.ACCESS_FINE_LOCATION,
        ) == android.content.pm.PackageManager.PERMISSION_GRANTED ||
            ContextCompat.checkSelfPermission(
                appContext,
                Manifest.permission.ACCESS_COARSE_LOCATION,
            ) == android.content.pm.PackageManager.PERMISSION_GRANTED
    }

    private fun hasBackgroundLocationPermission(): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return true
        return ContextCompat.checkSelfPermission(
            appContext,
            Manifest.permission.ACCESS_BACKGROUND_LOCATION,
        ) == android.content.pm.PackageManager.PERMISSION_GRANTED
    }

    private fun isLocationServicesEnabled(): Boolean {
        val manager = locationManager ?: return false
        return LocationManagerCompat.isLocationEnabled(manager)
    }

    private fun shouldAttemptPosts(): Boolean {
        if (blockingStatus() != null) return false
        if (!connectivityMonitor.isCurrentlyOnline()) return false
        val driverId = currentDriverId
        return !driverId.isNullOrBlank()
    }

    private fun ensureConnectivityMonitoring() {
        if (monitoringConnectivity) return
        connectivityMonitor.register { online ->
            scope.launch {
                val snapshotBeforeUpdate = stateStore.readSnapshot()
                updateSnapshot { current ->
                    current.copy(
                        connectivityOnline = online,
                        status =
                            when {
                                !current.driverOnline -> current.status
                                !online &&
                                    current.status !in
                                        setOf(
                                            DriverTrackingStatus.OFFLINE,
                                            DriverTrackingStatus.AUTH_FAILED,
                                            DriverTrackingStatus.PERMISSION_DENIED,
                                            DriverTrackingStatus.SERVICES_OFF,
                                        ) -> DriverTrackingStatus.DELAYED
                                online &&
                                    current.status == DriverTrackingStatus.DELAYED &&
                                    blockingStatus() == null -> healthyStatus(DriverTrackingStatus.LOCATING)
                                else -> current.status
                            },
                        updatedAtMs = System.currentTimeMillis(),
                    )
                }
                if (online) {
                    if (snapshotBeforeUpdate.connectivityOnline != true) {
                        diagnosticsReporter.info(
                            type = "reconnect_detected",
                            detail = "Native driver tracking detected connectivity restoration.",
                        )
                    }
                    requestImmediateFlush()
                }
            }
        }
        monitoringConnectivity = true
    }

    private fun stopConnectivityMonitoring() {
        if (!monitoringConnectivity) return
        connectivityMonitor.unregister()
        monitoringConnectivity = false
    }

    private suspend fun updateSnapshot(
        transform: (DriverTrackingSnapshot) -> DriverTrackingSnapshot,
    ): DriverTrackingSnapshot {
        val snapshot = stateStore.updateSnapshot(transform)
        onSnapshotUpdated(snapshot)
        return snapshot
    }

    private fun DriverTrackingSnapshot.toLastKnownSample(): DriverTrackingLocationSample? {
        val driverId = driverId ?: return null
        val lat = lastKnownLat ?: return null
        val lng = lastKnownLng ?: return null
        val sampledAtMs = lastSampledAtMs ?: System.currentTimeMillis()
        return DriverTrackingLocationSample(
            driverId = driverId,
            lat = lat,
            lng = lng,
            available = true,
            sampledAtMs = sampledAtMs,
        )
    }

    private companion object {
        const val ONLINE_IDLE_KEEP_ALIVE_CHECK_INTERVAL_MS = 15_000L
        const val ACTIVE_RIDE_KEEP_ALIVE_CHECK_INTERVAL_MS = 5_000L
        const val ONLINE_IDLE_KEEP_ALIVE_POST_AGE_MS = 30_000L
        const val ACTIVE_RIDE_KEEP_ALIVE_POST_AGE_MS = 5_000L
        const val STATIONARY_THRESHOLD_MS = 60_000L
        const val MOVEMENT_DISTANCE_THRESHOLD_METERS = 25f
    }

    private fun sampleKind(sample: DriverTrackingLocationSample): String {
        return when {
            !sample.available -> "offline"
            sample.isKeepalive -> "keepalive"
            else -> "position"
        }
    }
}

private data class TrackingProfile(
    val intervalMillis: Long,
    val minDistanceMeters: Float,
)

private enum class MovementState(val wireValue: String) {
    MOVING("moving"),
    STATIONARY("stationary"),
}

private data class PostCadence(
    val postIntervalMs: Long,
)
