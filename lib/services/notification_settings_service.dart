import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';

class NotificationSettingsService {
  NotificationSettingsService();

  static const MethodChannel _channel = MethodChannel(
    'com.neurax.uniride/notification_settings',
  );

  Future<bool> openAppNotificationSettings() async {
    if (_isWeb) return false;
    try {
      return await _channel.invokeMethod<bool>('openAppNotificationSettings') ??
          false;
    } on PlatformException {
      return false;
    }
  }

  bool get _isWeb => kIsWeb;
}
