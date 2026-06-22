import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';

import 'local_notification_service.dart';

class NotificationSettingsService {
  NotificationSettingsService();

  static const MethodChannel _channel = MethodChannel(
    'com.neurax.uniride/notification_settings',
  );

  Future<bool> openDriverRideAlertSettings() async {
    if (!_isAndroid) return false;
    try {
        return await _channel.invokeMethod<bool>(
            'openRideRequestChannelSettings',
            <String, Object?>{
              'channelId': kHighUrgencyNotificationsChannelId,
            },
          ) ??
          false;
    } on PlatformException {
      return false;
    }
  }

  Future<bool> openAppNotificationSettings() async {
    if (!_isAndroid) return false;
    try {
      return await _channel.invokeMethod<bool>(
            'openAppNotificationSettings',
          ) ??
          false;
    } on PlatformException {
      return false;
    }
  }

  bool get _isAndroid {
    if (kIsWeb) return false;
    return Platform.isAndroid;
  }
}
