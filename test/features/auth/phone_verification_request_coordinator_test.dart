import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:uniride/features/auth/phone_verification_reconnect_panel.dart';
import 'package:uniride/features/auth/phone_verification_request_coordinator.dart';
import 'package:uniride/services/connectivity_service.dart';

class _TestConnectivityService extends ConnectivityService {
  _TestConnectivityService(this._online);

  bool _online;

  @override
  bool get isOnline => _online;

  @override
  Future<void> start() async {}

  void setOnline(bool value) {
    if (_online == value) return;
    _online = value;
    notifyListeners();
  }
}

void main() {
  testWidgets('offline requests wait for an explicit retry after reconnect', (
    tester,
  ) async {
    final connectivity = _TestConnectivityService(false);
    final coordinator = PhoneVerificationRequestCoordinator(
      connectivity: connectivity,
      watchdogTimeout: const Duration(seconds: 1),
    );
    addTearDown(coordinator.dispose);
    addTearDown(connectivity.dispose);

    expect(await coordinator.beginRequest(), isNull);
    expect(coordinator.phase, PhoneVerificationRequestPhase.retryRequired);
    expect(coordinator.retryReason, PhoneVerificationRetryReason.offline);

    connectivity.setOnline(true);
    expect(coordinator.isOnline, isTrue);
    expect(coordinator.phase, PhoneVerificationRequestPhase.retryRequired);
    final generation = await coordinator.beginRequest();
    expect(generation, isNotNull);
    expect(coordinator.phase, PhoneVerificationRequestPhase.sending);
    expect(coordinator.finishRequest(generation!), isTrue);
  });

  testWidgets('watchdog exposes retry and fences late Firebase callbacks', (
    tester,
  ) async {
    final connectivity = _TestConnectivityService(true);
    final coordinator = PhoneVerificationRequestCoordinator(
      connectivity: connectivity,
      watchdogTimeout: const Duration(seconds: 1),
    );
    addTearDown(coordinator.dispose);
    addTearDown(connectivity.dispose);

    final generation = (await coordinator.beginRequest())!;
    await tester.pump(const Duration(seconds: 2));

    expect(coordinator.phase, PhoneVerificationRequestPhase.retryRequired);
    expect(coordinator.retryReason, PhoneVerificationRetryReason.timedOut);
    expect(coordinator.acceptsCallback(generation), isFalse);
  });

  testWidgets('an in-flight request survives disconnect and reconnect', (
    tester,
  ) async {
    final connectivity = _TestConnectivityService(true);
    final coordinator = PhoneVerificationRequestCoordinator(
      connectivity: connectivity,
      watchdogTimeout: const Duration(seconds: 5),
    );
    addTearDown(coordinator.dispose);
    addTearDown(connectivity.dispose);

    final generation = (await coordinator.beginRequest())!;
    connectivity.setOnline(false);
    expect(coordinator.phase, PhoneVerificationRequestPhase.sending);
    expect(coordinator.isOnline, isFalse);

    connectivity.setOnline(true);
    expect(coordinator.phase, PhoneVerificationRequestPhase.sending);
    expect(coordinator.acceptsCallback(generation), isTrue);
    expect(coordinator.finishRequest(generation), isTrue);
  });

  testWidgets('codeSent cancels watchdog but keeps auto-verification valid', (
    tester,
  ) async {
    final connectivity = _TestConnectivityService(true);
    final coordinator = PhoneVerificationRequestCoordinator(
      connectivity: connectivity,
      watchdogTimeout: const Duration(seconds: 1),
    );
    addTearDown(coordinator.dispose);
    addTearDown(connectivity.dispose);

    final generation = (await coordinator.beginRequest())!;
    expect(coordinator.markCodeSent(generation), isTrue);
    await tester.pump(const Duration(seconds: 2));

    expect(coordinator.phase, PhoneVerificationRequestPhase.codeSent);
    expect(coordinator.acceptsCallback(generation), isTrue);
    expect(coordinator.finishRequest(generation), isTrue);
    expect(coordinator.acceptsCallback(generation), isFalse);
  });

  testWidgets('cancelling a request fences every late callback', (
    tester,
  ) async {
    final connectivity = _TestConnectivityService(true);
    final coordinator = PhoneVerificationRequestCoordinator(
      connectivity: connectivity,
      watchdogTimeout: const Duration(seconds: 1),
    );
    addTearDown(coordinator.dispose);
    addTearDown(connectivity.dispose);

    final generation = (await coordinator.beginRequest())!;
    expect(coordinator.markCodeSent(generation), isTrue);
    coordinator.cancelRequest();
    await tester.pump(const Duration(seconds: 2));

    expect(coordinator.phase, PhoneVerificationRequestPhase.idle);
    expect(coordinator.acceptsCallback(generation), isFalse);
  });

  testWidgets('reCAPTCHA background time does not consume the watchdog', (
    tester,
  ) async {
    final connectivity = _TestConnectivityService(true);
    final coordinator = PhoneVerificationRequestCoordinator(
      connectivity: connectivity,
      watchdogTimeout: const Duration(seconds: 1),
    );
    addTearDown(coordinator.dispose);
    addTearDown(connectivity.dispose);

    await coordinator.beginRequest();
    coordinator.didChangeAppLifecycleState(AppLifecycleState.paused);
    await tester.pump(const Duration(seconds: 2));
    expect(coordinator.phase, PhoneVerificationRequestPhase.sending);

    coordinator.didChangeAppLifecycleState(AppLifecycleState.resumed);
    await tester.pump(const Duration(seconds: 2));
    expect(coordinator.phase, PhoneVerificationRequestPhase.retryRequired);
  });

  testWidgets('retry action is disabled offline and enabled after reconnect', (
    tester,
  ) async {
    var retries = 0;

    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: PhoneVerificationReconnectPanel(
            isOnline: false,
            onRetry: () => retries += 1,
          ),
        ),
      ),
    );
    await tester.tap(find.text('Try again'));
    expect(retries, 0);

    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: PhoneVerificationReconnectPanel(
            isOnline: true,
            onRetry: () => retries += 1,
          ),
        ),
      ),
    );
    await tester.tap(find.text('Try again'));
    expect(retries, 1);
  });
}
