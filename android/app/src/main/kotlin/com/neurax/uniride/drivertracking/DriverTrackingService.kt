package com.neurax.uniride.drivertracking

import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import androidx.core.content.ContextCompat
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch

class DriverTrackingService : Service() {
    private val serviceScope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)

    private lateinit var stateStore: DriverTrackingStateStore
    private lateinit var diagnosticsStore: DriverTrackingDiagnosticsStore
    private lateinit var diagnosticsReporter: DriverTrackingDiagnosticsReporter
    private lateinit var coordinator: DriverTrackingCoordinator
    private lateinit var notificationFactory: DriverTrackingNotificationFactory

    override fun onCreate() {
        super.onCreate()
        stateStore = DriverTrackingStateStore(applicationContext)
        diagnosticsStore = DriverTrackingDiagnosticsStore(applicationContext)
        diagnosticsReporter = DriverTrackingDiagnosticsReporter(diagnosticsStore)
        coordinator =
            DriverTrackingCoordinator(
                context = applicationContext,
                stateStore = stateStore,
                connectivityMonitor = DriverConnectivityMonitor(applicationContext),
                locationPoster = DriverLocationPoster(),
                diagnosticsReporter = diagnosticsReporter,
                onSnapshotUpdated = { snapshot ->
                    serviceScope.launch(Dispatchers.Main.immediate) {
                        notificationFactory.ensureChannel()
                        startForegroundWithSnapshot(snapshot)
                    }
                },
            )
        notificationFactory = DriverTrackingNotificationFactory(applicationContext)
        notificationFactory.ensureChannel()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            DriverTrackingContract.actionStartTracking -> handleStart(intent)
            DriverTrackingContract.actionSetTrackingMode -> handleSetTrackingMode(intent)
            DriverTrackingContract.actionStopTracking -> handleStop()
            DriverTrackingContract.actionGoOffline -> handleGoOffline()
            else -> {
                if (intent != null) {
                    handleStart(intent)
                } else {
                    handleStop()
                }
            }
        }
        return START_NOT_STICKY
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onDestroy() {
        coordinator.shutdown()
        serviceScope.cancel()
        super.onDestroy()
    }

    private fun handleStart(intent: Intent) {
        val driverId = intent.getStringExtra(DriverTrackingContract.extraDriverId)?.trim()
        if (driverId.isNullOrEmpty()) {
            stopSelf()
            return
        }

        val mode =
            DriverTrackingMode.fromWireValue(
                intent.getStringExtra(DriverTrackingContract.extraTrackingMode),
            )
        val provisionalSnapshot =
            DriverTrackingSnapshot(
                driverOnline = true,
                driverId = driverId,
                mode = mode,
                status = DriverTrackingStatus.LOCATING,
                serviceRunning = true,
                startedAtMs = System.currentTimeMillis(),
                updatedAtMs = System.currentTimeMillis(),
            )
        startForegroundWithSnapshot(provisionalSnapshot)

        serviceScope.launch {
            val authContext = intent.extras?.getBundle(DriverTrackingContract.extraAuthContext)?.toMap()
            diagnosticsReporter.info(
                type = "service_started",
                detail = "Native driver tracking service started.",
                metadata =
                    mapOf(
                        "driverId" to driverId,
                        "mode" to mode.wireValue,
                        "reason" to (authContext?.get("recoveryReason")?.toString()?.trim()?.ifEmpty { null } ?: "flutter"),
                    ),
            )
            val snapshot = coordinator.startTracking(driverId, mode, authContext)
            DriverTrackingRecoveryScheduler.schedule(applicationContext)
            notificationFactory.ensureChannel()
            startForegroundWithSnapshot(snapshot)
        }
    }

    private fun handleSetTrackingMode(intent: Intent) {
        val mode =
            DriverTrackingMode.fromWireValue(
                intent.getStringExtra(DriverTrackingContract.extraTrackingMode),
            )
        serviceScope.launch {
            val snapshot = coordinator.setTrackingMode(mode)
            startForegroundWithSnapshot(snapshot)
        }
    }

    private fun handleStop() {
        serviceScope.launch {
            coordinator.stopTracking()
            diagnosticsReporter.info(
                type = "service_stopped",
                detail = "Native driver tracking service stopped.",
                metadata = mapOf("reason" to "stop"),
            )
            DriverTrackingRecoveryScheduler.cancel(applicationContext)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                stopForeground(STOP_FOREGROUND_REMOVE)
            } else {
                @Suppress("DEPRECATION")
                stopForeground(true)
            }
            stopSelf()
        }
    }

    private fun handleGoOffline() {
        serviceScope.launch {
            coordinator.stopTracking(userRequestedOffline = true)
            diagnosticsReporter.info(
                type = "service_stopped",
                detail = "Native driver tracking service stopped from notification action.",
                metadata = mapOf("reason" to "go_offline"),
            )
            DriverTrackingRecoveryScheduler.cancel(applicationContext)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                stopForeground(STOP_FOREGROUND_REMOVE)
            } else {
                @Suppress("DEPRECATION")
                stopForeground(true)
            }
            stopSelf()
        }
    }

    private fun startForegroundWithSnapshot(snapshot: DriverTrackingSnapshot) {
        val notification = notificationFactory.build(snapshot)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(
                DriverTrackingContract.notificationId,
                notification,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION,
            )
        } else {
            startForeground(DriverTrackingContract.notificationId, notification)
        }
    }

    companion object {
        internal fun start(
            context: Context,
            driverId: String,
            mode: DriverTrackingMode,
            authContext: Map<String, Any?>?,
        ) {
            val intent =
                Intent(context, DriverTrackingService::class.java).apply {
                    action = DriverTrackingContract.actionStartTracking
                    putExtra(DriverTrackingContract.extraDriverId, driverId)
                    putExtra(DriverTrackingContract.extraTrackingMode, mode.wireValue)
                    authContext?.toBundle()?.let {
                        putExtra(DriverTrackingContract.extraAuthContext, it)
                    }
                }
            ContextCompat.startForegroundService(context, intent)
        }

        internal fun stop(context: Context) {
            val intent =
                Intent(context, DriverTrackingService::class.java).apply {
                    action = DriverTrackingContract.actionStopTracking
                }
            context.startService(intent)
        }

        internal suspend fun recoverIfEligible(context: Context): Boolean {
            return DriverTrackingRecoverySupport.recoverIfEligible(
                context = context,
                reason = "service_companion",
            )
        }

        internal fun setTrackingMode(
            context: Context,
            mode: DriverTrackingMode,
        ) {
            val intent =
                Intent(context, DriverTrackingService::class.java).apply {
                    action = DriverTrackingContract.actionSetTrackingMode
                    putExtra(DriverTrackingContract.extraTrackingMode, mode.wireValue)
                }
            context.startService(intent)
        }
    }
}
