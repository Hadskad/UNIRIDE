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
    'notification permission coordinator explains until notifications are enabled',
    () {
      final source = File(
        'lib/services/notification_permission_coordinator.dart',
      ).readAsStringSync();

      expect(source, contains('shouldExplainPermission'));
      expect(source, contains('AuthorizationStatus.authorized.name'));
      expect(source, contains('AuthorizationStatus.provisional.name'));
      expect(
        source,
        isNot(contains('notifications.startup_request_attempted_v1')),
      );
    },
  );

  test('home prompt explains before requesting notification permission', () {
    final source = File(
      'lib/widgets/notification_permission_prompt_gate.dart',
    ).readAsStringSync();

    expect(source, contains('NotificationPermissionPromptGate'));
    expect(source, contains('Stay updated on your rides'));
    expect(source, contains('showDialog<bool>'));
    expect(source, contains('requestNotificationPermission'));
    expect(source, contains('Open Settings'));
  });

  test('iOS notification settings bridge is available', () {
    final source = File('ios/Runner/AppDelegate.swift').readAsStringSync();

    expect(source, contains('openAppNotificationSettings'));
    expect(source, contains('UIApplication.openSettingsURLString'));
  });
}
