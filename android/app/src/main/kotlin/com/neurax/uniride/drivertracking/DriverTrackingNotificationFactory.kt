package com.neurax.uniride.drivertracking

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import androidx.core.app.NotificationCompat
import com.neurax.uniride.MainActivity
import com.neurax.uniride.R

internal class DriverTrackingNotificationFactory(
    private val context: Context,
) {
    fun ensureChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return

        val notificationManager =
            context.getSystemService(NotificationManager::class.java) ?: return
        val existing = notificationManager.getNotificationChannel(DriverTrackingContract.notificationChannelId)
        if (existing != null) return

        val channel =
            NotificationChannel(
                DriverTrackingContract.notificationChannelId,
                context.getString(R.string.driver_tracking_notification_channel_name),
                NotificationManager.IMPORTANCE_LOW,
            ).apply {
                description =
                    context.getString(R.string.driver_tracking_notification_channel_description)
            }
        notificationManager.createNotificationChannel(channel)
    }

    fun build(snapshot: DriverTrackingSnapshot): Notification {
        val launchIntent =
            Intent(context, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP
            }
        val contentIntent =
            PendingIntent.getActivity(
                context,
                0,
                launchIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
        val goOfflineIntent =
            Intent(context, DriverTrackingService::class.java).apply {
                action = DriverTrackingContract.actionGoOffline
            }
        val goOfflinePendingIntent =
            PendingIntent.getService(
                context,
                1,
                goOfflineIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )

        return NotificationCompat.Builder(context, DriverTrackingContract.notificationChannelId)
            .setSmallIcon(R.drawable.ic_stat_uniride)
            .setContentTitle(context.getString(R.string.driver_tracking_notification_title))
            .setContentText(contentTextFor(snapshot))
            .setContentIntent(contentIntent)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .addAction(
                0,
                context.getString(R.string.driver_tracking_notification_action_go_offline),
                goOfflinePendingIntent,
            )
            .build()
    }

    private fun contentTextFor(snapshot: DriverTrackingSnapshot): String {
        return when (snapshot.status) {
            DriverTrackingStatus.OFFLINE ->
                context.getString(R.string.driver_tracking_notification_text_offline)
            DriverTrackingStatus.LOCATING ->
                context.getString(R.string.driver_tracking_notification_text_preparing)
            DriverTrackingStatus.DISCOVERABLE ->
                context.getString(R.string.driver_tracking_notification_text_active)
            DriverTrackingStatus.DELAYED ->
                context.getString(R.string.driver_tracking_notification_text_delayed)
            DriverTrackingStatus.AUTH_FAILED ->
                context.getString(R.string.driver_tracking_notification_text_auth_failed)
            DriverTrackingStatus.PERMISSION_DENIED ->
                context.getString(R.string.driver_tracking_notification_text_permission_denied)
            DriverTrackingStatus.SERVICES_OFF ->
                context.getString(R.string.driver_tracking_notification_text_services_off)
            DriverTrackingStatus.FOREGROUND_ONLY ->
                context.getString(R.string.driver_tracking_notification_text_foreground_only)
            else ->
                context.getString(R.string.driver_tracking_notification_text_active)
        }
    }
}
