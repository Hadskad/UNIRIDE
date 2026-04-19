package com.neurax.uniride.drivertracking

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch

class DriverTrackingRecoveryReceiver : BroadcastReceiver() {
    override fun onReceive(
        context: Context,
        intent: Intent?,
    ) {
        val action = intent?.action ?: return
        if (action != Intent.ACTION_BOOT_COMPLETED &&
            action != Intent.ACTION_MY_PACKAGE_REPLACED
        ) {
            return
        }

        val pendingResult = goAsync()
        receiverScope.launch {
            try {
                DriverTrackingRecoveryScheduler.schedule(context.applicationContext)
                DriverTrackingRecoverySupport.recoverIfEligible(
                    context = context.applicationContext,
                    reason =
                        when (action) {
                            Intent.ACTION_BOOT_COMPLETED -> "boot_completed"
                            else -> "package_replaced"
                        },
                )
            } finally {
                pendingResult.finish()
            }
        }
    }

    private companion object {
        val receiverScope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    }
}
