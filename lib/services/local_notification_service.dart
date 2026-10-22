import 'package:firebase_messaging/firebase_messaging.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_local_notifications/flutter_local_notifications.dart';

const String kWalletNotificationsChannelId = 'wallet_updates_v1';

class LocalNotificationService {
  LocalNotificationService();

  static const AndroidNotificationChannel _walletChannel =
      AndroidNotificationChannel(
        kWalletNotificationsChannelId,
        'Wallet updates',
        description: 'Payment, deposit, withdrawal, and account updates.',
        importance: Importance.high,
        playSound: true,
        enableVibration: true,
      );

  final FlutterLocalNotificationsPlugin _plugin =
      FlutterLocalNotificationsPlugin();
  bool _initialized = false;

  Future<void> init() async {
    if (_initialized) return;
    const androidSettings = AndroidInitializationSettings('ic_stat_uniride');
    const darwinSettings = DarwinInitializationSettings(
      requestAlertPermission: false,
      requestBadgePermission: false,
      requestSoundPermission: false,
    );
    await _plugin.initialize(
      settings: const InitializationSettings(
        android: androidSettings,
        iOS: darwinSettings,
        macOS: darwinSettings,
      ),
    );

    final androidPlugin = _plugin
        .resolvePlatformSpecificImplementation<
          AndroidFlutterLocalNotificationsPlugin
        >();
    if (androidPlugin != null) {
      await androidPlugin.createNotificationChannel(_walletChannel);
      for (final legacyChannel in const <String>[
        'ride_requests_v2',
        'ride_updates_v2',
        'ride_updates_urgent_v2',
        'student_campaigns_v1',
      ]) {
        await androidPlugin.deleteNotificationChannel(
          channelId: legacyChannel,
        );
      }
    }
    _initialized = true;
  }

  Future<bool> showForegroundNotification(RemoteMessage message) async {
    final title = message.notification?.title?.trim();
    final body = message.notification?.body?.trim();
    if ((title == null || title.isEmpty) && (body == null || body.isEmpty)) {
      return false;
    }
    await init();
    final identity = (message.messageId ?? '${title ?? ''}:${body ?? ''}')
        .hashCode &
        0x7fffffff;
    await _plugin.show(
      id: identity,
      title: title?.isNotEmpty == true ? title : 'Wallet update',
      body: body?.isNotEmpty == true ? body : 'Open DigiCamp for details.',
      notificationDetails: const NotificationDetails(
        android: AndroidNotificationDetails(
          kWalletNotificationsChannelId,
          'Wallet updates',
          channelDescription:
              'Payment, deposit, withdrawal, and account updates.',
          icon: 'ic_stat_uniride',
          importance: Importance.high,
          priority: Priority.high,
          visibility: NotificationVisibility.private,
          category: AndroidNotificationCategory.status,
        ),
      ),
    );
    return true;
  }

  @mustCallSuper
  Future<void> dispose() async {}
}
