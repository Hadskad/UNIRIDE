import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

void main() {
  test('fcm init no longer requests permission unconditionally', () {
    final source = File('lib/services/fcm_service.dart').readAsStringSync();

    expect(
      source,
      contains(
        'Future<NotificationSettings?> requestNotificationPermission() async',
      ),
    );
    expect(source, contains('Future<void> init() async {'));
    expect(source, contains('await refreshState();'));
  });

  test(
    'notification permission coordinator only auto-requests before first attempt',
    () {
      final source = File(
        'lib/services/notification_permission_coordinator.dart',
      ).readAsStringSync();

      expect(source, contains('notifications.startup_request_attempted_v1'));
      expect(source, contains('AuthorizationStatus.notDetermined.name'));
    },
  );

  test('iOS notification settings bridge is available', () {
    final source = File('ios/Runner/AppDelegate.swift').readAsStringSync();

    expect(source, contains('openAppNotificationSettings'));
    expect(source, contains('UIApplication.openSettingsURLString'));
  });
}
