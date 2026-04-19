package com.neurax.uniride.drivertracking

import android.content.Context
import android.os.Build
import androidx.core.content.ContextCompat
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.NetworkType
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import java.util.concurrent.TimeUnit

internal object DriverTrackingRecoveryScheduler {
    fun schedule(context: Context) {
        val request =
            PeriodicWorkRequestBuilder<DriverTrackingSafetyNetWorker>(
                repeatInterval = 15L,
                repeatIntervalTimeUnit = TimeUnit.MINUTES,
            )
                .setConstraints(
                    Constraints.Builder()
                        .setRequiredNetworkType(NetworkType.CONNECTED)
                        .build(),
                )
                .build()

        WorkManager.getInstance(context.applicationContext).enqueueUniquePeriodicWork(
            DriverTrackingContract.safetyNetWorkName,
            ExistingPeriodicWorkPolicy.UPDATE,
            request,
        )
    }

    fun cancel(context: Context) {
        WorkManager.getInstance(
            context.applicationContext,
        ).cancelUniqueWork(DriverTrackingContract.safetyNetWorkName)
    }
}

internal class DriverTrackingSafetyNetWorker(
    appContext: Context,
    params: WorkerParameters,
) : CoroutineWorker(appContext, params) {
    override suspend fun doWork(): Result {
        val snapshot = DriverTrackingStateStore(applicationContext).readSnapshot()
        if (!snapshot.driverOnline ||
            snapshot.userRequestedOffline ||
            snapshot.driverId.isNullOrBlank()
        ) {
            return Result.success()
        }

        val now = System.currentTimeMillis()
        val lastActivityAt =
            snapshot.lastAckAtMs ?: snapshot.lastPostAttemptAtMs ?: snapshot.updatedAtMs
        val needsRecovery =
            !snapshot.serviceRunning ||
                snapshot.pendingPayloadJson != null ||
                now - lastActivityAt >= STALE_ACTIVITY_WINDOW_MS

        if (needsRecovery) {
            DriverTrackingRecoverySupport.recoverIfEligible(
                context = applicationContext,
                reason = "workmanager",
            )
        }
        return Result.success()
    }

    private companion object {
        const val STALE_ACTIVITY_WINDOW_MS = 5 * 60 * 1000L
    }
}

internal object DriverTrackingRecoverySupport {
    suspend fun recoverIfEligible(
        context: Context,
        reason: String,
    ): Boolean {
        val appContext = context.applicationContext
        val snapshot = DriverTrackingStateStore(appContext).readSnapshot()
        val driverId = snapshot.driverId?.trim().orEmpty()
        if (!snapshot.driverOnline || snapshot.userRequestedOffline || driverId.isEmpty()) {
            return false
        }

        val apiBaseUrl = snapshot.apiBaseUrl?.trim().orEmpty()
        if (apiBaseUrl.isEmpty()) return false
        if (!hasRequiredRecoveryPermissions(appContext)) return false

        DriverTrackingService.start(
            context = appContext,
            driverId = driverId,
            mode = snapshot.mode,
            authContext =
                mapOf(
                    "apiBaseUrl" to apiBaseUrl,
                    "recoveryReason" to reason,
                ),
        )
        return true
    }

    private fun hasRequiredRecoveryPermissions(context: Context): Boolean {
        if (!hasForegroundLocationPermission(context)) {
            return false
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q &&
            ContextCompat.checkSelfPermission(
                context,
                android.Manifest.permission.ACCESS_BACKGROUND_LOCATION,
            ) != android.content.pm.PackageManager.PERMISSION_GRANTED
        ) {
            return false
        }
        return true
    }

    private fun hasForegroundLocationPermission(context: Context): Boolean {
        return ContextCompat.checkSelfPermission(
            context,
            android.Manifest.permission.ACCESS_FINE_LOCATION,
        ) == android.content.pm.PackageManager.PERMISSION_GRANTED ||
            ContextCompat.checkSelfPermission(
                context,
                android.Manifest.permission.ACCESS_COARSE_LOCATION,
            ) == android.content.pm.PackageManager.PERMISSION_GRANTED
    }
}
