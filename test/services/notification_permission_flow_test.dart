import 'dart:async';
import 'dart:io';

import 'package:firebase_messaging/firebase_messaging.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:uniride/services/fcm_service.dart';

void main() {
  test(
    'notification listeners capture launch without requesting a token',
    () async {
      final messaging = _Messaging();
      final fcm = FcmService(messaging: messaging);
      addTearDown(messaging.tokens.close);
      addTearDown(fcm.dispose);
      await Future.wait([fcm.startListening(), fcm.startListening()]);
      expect(messaging.initialReads, 1);
      expect(messaging.tokenReads, 0);
      expect(messaging.permissionReads, 0);
      expect(fcm.takeInitialMessage()?.messageId, 'launch');
      expect(fcm.takeInitialMessage(), isNull);
      await fcm.refreshPermissionState();
      expect(messaging.tokenReads, 0);
      await Future.wait([fcm.init(), fcm.init()]);
      expect(messaging.tokenReads, 1);
      expect(messaging.initialReads, 1);
    },
  );

  test('disposing during token acquisition ignores its late result', () async {
    final messaging = _Messaging()..pendingToken = Completer<String?>();
    final fcm = FcmService(messaging: messaging);
    addTearDown(messaging.tokens.close);
    final pending = fcm.refreshToken();
    await fcm.dispose();
    messaging.pendingToken!.complete('late-token');
    await pending;
    expect(fcm.currentToken, isNull);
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

class _Messaging extends Fake implements FirebaseMessaging {
  final tokens = StreamController<String>.broadcast();
  int tokenReads = 0;
  int initialReads = 0;
  int permissionReads = 0;
  Completer<String?>? pendingToken;

  @override
  Stream<String> get onTokenRefresh => tokens.stream;

  @override
  Future<RemoteMessage?> getInitialMessage() async {
    initialReads++;
    return const RemoteMessage(messageId: 'launch');
  }

  @override
  Future<void> setForegroundNotificationPresentationOptions({
    bool alert = false,
    bool badge = false,
    bool sound = false,
  }) async {}

  @override
  Future<String?> getToken({String? vapidKey}) async {
    tokenReads++;
    return pendingToken == null ? 'token' : pendingToken!.future;
  }

  @override
  Future<NotificationSettings> getNotificationSettings() async {
    permissionReads++;
    throw StateError('Permission status unavailable');
  }
}
