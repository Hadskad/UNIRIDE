package com.neurax.uniride

import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel

class MainActivity : FlutterActivity() {
    companion object {
        private const val NOTIFICATION_SETTINGS_CHANNEL =
            "com.neurax.uniride/notification_settings"
        private const val DEEP_LINKS_CHANNEL =
            "com.neurax.uniride/deep_links"
    }

    private var deepLinksChannel: MethodChannel? = null
    private var initialDeepLink: String? = null
    private var googleCodeScannerBridge: GoogleCodeScannerBridge? = null

    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        initialDeepLink = extractDepositDeepLink(intent)
        googleCodeScannerBridge =
            GoogleCodeScannerBridge(
                activity = this,
                messenger = flutterEngine.dartExecutor.binaryMessenger,
            ).also { bridge ->
                bridge.requestDeferredModuleInstall()
            }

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
    }

    override fun cleanUpFlutterEngine(flutterEngine: FlutterEngine) {
        googleCodeScannerBridge?.dispose()
        googleCodeScannerBridge = null
        deepLinksChannel?.setMethodCallHandler(null)
        deepLinksChannel = null
        super.cleanUpFlutterEngine(flutterEngine)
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
