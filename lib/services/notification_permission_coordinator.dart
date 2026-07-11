import 'package:firebase_messaging/firebase_messaging.dart';

import 'local_storage.dart';
import 'notification_settings_service.dart';

class NotificationPermissionCoordinator {
  NotificationPermissionCoordinator({
    required LocalStorage storage,
    required NotificationSettingsService notificationSettings,
  }) : _storage = storage,
       _notificationSettings = notificationSettings;

  static const String _startupRequestAttemptedKey =
      'notifications.startup_request_attempted_v1';

  final LocalStorage _storage;
  final NotificationSettingsService _notificationSettings;

  bool get hasRequestedOnStartup {
    return _storage.getString(_startupRequestAttemptedKey) == 'true';
  }

  Future<void> markStartupRequestAttempted() async {
    await _storage.setString(_startupRequestAttemptedKey, 'true');
  }

  bool shouldAutoRequestPermission({required String permissionStatus}) {
    if (hasRequestedOnStartup) return false;
    return permissionStatus == AuthorizationStatus.notDetermined.name;
  }

  Future<bool> openAppNotificationSettings() {
    return _notificationSettings.openAppNotificationSettings();
  }
}
