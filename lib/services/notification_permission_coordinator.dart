import 'package:firebase_messaging/firebase_messaging.dart';

import 'notification_settings_service.dart';

class NotificationPermissionCoordinator {
  NotificationPermissionCoordinator({
    required NotificationSettingsService notificationSettings,
  }) : _notificationSettings = notificationSettings;

  final NotificationSettingsService _notificationSettings;

  bool shouldAutoRequestPermission({required String permissionStatus}) {
    return permissionStatus != AuthorizationStatus.authorized.name &&
        permissionStatus != AuthorizationStatus.provisional.name;
  }

  Future<bool> openAppNotificationSettings() {
    return _notificationSettings.openAppNotificationSettings();
  }
}
