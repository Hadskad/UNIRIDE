package com.neurax.uniride

import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.lifecycle.lifecycleScope
import com.neurax.uniride.drivertracking.DriverTrackingContract
import com.neurax.uniride.drivertracking.DriverTrackingDiagnosticsStore
import com.neurax.uniride.drivertracking.DriverTrackingMode
import com.neurax.uniride.drivertracking.DriverTrackingService
import com.neurax.uniride.drivertracking.DriverTrackingStateStore
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.embedding.android.FlutterActivity
import io.flutter.plugin.common.MethodChannel
import kotlinx.coroutines.launch

class MainActivity : FlutterActivity() {
    companion object {
        private const val NOTIFICATION_SETTINGS_CHANNEL =
            "com.neurax.uniride/notification_settings"
        private const val DEEP_LINKS_CHANNEL =
            "com.neurax.uniride/deep_links"
    }

    private var deepLinksChannel: MethodChannel? = null
    private var initialDeepLink: String? = null

    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        initialDeepLink = extractDepositDeepLink(intent)

        deepLinksChannel =
            MethodChannel(
                flutterEngine.dartExecutor.binaryMessenger,
                DEEP_LINKS_CHANNEL,
            ).also { channel ->
                channel.setMethodCallHandler { call, result ->
                    when (call.method) {
                        "getInitialLink" -> {
                            result.success(initialDeepLink)
                            initialDeepLink = null
                        }

                        else -> result.notImplemented()
                    }
                }
            }

        MethodChannel(
            flutterEngine.dartExecutor.binaryMessenger,
            NOTIFICATION_SETTINGS_CHANNEL,
        ).setMethodCallHandler { call, result ->
            when (call.method) {
                "openRideRequestChannelSettings" -> {
                    val channelId = call.argument<String>("channelId")?.trim()
                    if (channelId.isNullOrEmpty()) {
                        result.success(false)
                    } else {
                        result.success(openRideRequestChannelSettings(channelId))
                    }
                }

                "openAppNotificationSettings" -> {
                    result.success(openAppNotificationSettings())
                }

                else -> result.notImplemented()
            }
        }

        MethodChannel(
            flutterEngine.dartExecutor.binaryMessenger,
            DriverTrackingContract.methodChannelName,
        ).setMethodCallHandler { call, result ->
            when (call.method) {
                DriverTrackingContract.methodStartTracking -> {
                    val driverId = call.argument<String>("driverId")?.trim()
                    if (driverId.isNullOrEmpty()) {
                        result.success(false)
                    } else {
                        val mode =
                            DriverTrackingMode.fromWireValue(
                                call.argument<String>("mode"),
                            )
                        @Suppress("UNCHECKED_CAST")
                        val authContext =
                            call.argument<Map<String, Any?>>("authContext")
                        DriverTrackingService.start(
                            context = applicationContext,
                            driverId = driverId,
                            mode = mode,
                            authContext = authContext,
                        )
                        result.success(true)
                    }
                }

                DriverTrackingContract.methodStopTracking -> {
                    DriverTrackingService.stop(applicationContext)
                    result.success(true)
                }

                DriverTrackingContract.methodSetTrackingMode -> {
                    val mode =
                        DriverTrackingMode.fromWireValue(
                            call.argument<String>("mode"),
                        )
                    DriverTrackingService.setTrackingMode(
                        context = applicationContext,
                        mode = mode,
                    )
                    result.success(true)
                }

                DriverTrackingContract.methodGetTrackingSnapshot -> {
                    lifecycleScope.launch {
                        runCatching {
                            DriverTrackingStateStore(applicationContext).readSnapshot().toMap()
                        }.onSuccess { snapshot ->
                            result.success(snapshot)
                        }.onFailure { error ->
                            result.error(
                                "driver_tracking_snapshot_unavailable",
                                error.message,
                                null,
                            )
                        }
                    }
                }

                DriverTrackingContract.methodGetTrackingDiagnostics -> {
                    lifecycleScope.launch {
                        runCatching {
                            DriverTrackingDiagnosticsStore(applicationContext).readSnapshot().toMap()
                        }.onSuccess { snapshot ->
                            result.success(snapshot)
                        }.onFailure { error ->
                            result.error(
                                "driver_tracking_diagnostics_unavailable",
                                error.message,
                                null,
                            )
                        }
                    }
                }

                else -> result.notImplemented()
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        val deepLink = extractDepositDeepLink(intent) ?: return
        deepLinksChannel?.invokeMethod("onDeepLink", deepLink)
    }

    private fun extractDepositDeepLink(intent: Intent?): String? {
        if (intent?.action != Intent.ACTION_VIEW) return null
        val data = intent.data ?: return null
        if (data.scheme != "uniride" || data.host != "deposit-result") return null
        return data.toString()
    }

    private fun openRideRequestChannelSettings(channelId: String): Boolean {
        val intent =
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                Intent(Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS)
                    .putExtra(Settings.EXTRA_APP_PACKAGE, packageName)
                    .putExtra(Settings.EXTRA_CHANNEL_ID, channelId)
            } else {
                Intent(
                    Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                    Uri.fromParts("package", packageName, null),
                )
            }
        return launchSettingsIntent(intent)
    }

    private fun openAppNotificationSettings(): Boolean {
        val intent =
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                    .putExtra(Settings.EXTRA_APP_PACKAGE, packageName)
            } else {
                Intent(
                    Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                    Uri.fromParts("package", packageName, null),
                )
            }
        return launchSettingsIntent(intent)
    }

    private fun launchSettingsIntent(intent: Intent): Boolean {
        return try {
            startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            true
        } catch (_: Throwable) {
            false
        }
    }
}
