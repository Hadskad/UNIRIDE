import 'dart:async';

import 'package:flutter_test/flutter_test.dart';
import 'package:uniride/services/connectivity_service.dart';
import 'package:uniride/services/pending_withdrawal_recovery_coordinator.dart';
import 'package:uniride/services/wallet_withdrawal_service.dart';

const _attempt = PendingWithdrawalAttempt(
  clientRequestId: 'wd_pending_12345678',
  amountNaira: 1000,
  bankAccountId: 'ba_1',
  createdAtMs: 1,
  updatedAtMs: 1,
  requestSentAtMs: 1,
);

const _temporaryFailure = WalletWithdrawalRecoveryResult(
  attempt: _attempt,
  status: 'unknown',
  terminal: false,
  retryableFailure: true,
);

class _FakeConnectivityService extends ConnectivityService {
  _FakeConnectivityService(this._online);

  bool _online;

  @override
  bool get isOnline => _online;

  void setOnline(bool value) {
    if (_online == value) return;
    _online = value;
    notifyListeners();
  }
}

class _FakeWithdrawalService extends WalletWithdrawalService {
  _FakeWithdrawalService(this.onRecover) : super(apiBaseUri: null);

  final Future<WalletWithdrawalRecoveryResult?> Function() onRecover;
  int calls = 0;

  @override
  Future<WalletWithdrawalRecoveryResult?> recoverPendingWithdrawal() {
    calls++;
    return onRecover();
  }
}

void main() {
  testWidgets('temporary recovery failures use bounded backoff', (
    tester,
  ) async {
    final service = _FakeWithdrawalService(() async => _temporaryFailure);
    final coordinator = PendingWithdrawalRecoveryCoordinator(
      withdrawalService: service,
      retryDelays: const [
        Duration(seconds: 1),
        Duration(seconds: 2),
        Duration(seconds: 3),
      ],
      retryDelayJitter: (delay) => delay,
    );
    addTearDown(coordinator.dispose);

    coordinator.observeAuthoritativeSnapshot(
      userId: 'driver_1',
      revision: Object(),
    );
    await tester.pump();
    expect(service.calls, 1);

    await tester.pump(const Duration(milliseconds: 999));
    expect(service.calls, 1);
    await tester.pump(const Duration(milliseconds: 1));
    await tester.pump();
    expect(service.calls, 2);

    await tester.pump(const Duration(seconds: 2));
    await tester.pump();
    expect(service.calls, 3);
    await tester.pump(const Duration(seconds: 3));
    await tester.pump();
    expect(service.calls, 4);
    expect(coordinator.retryExhausted, isTrue);

    await tester.pump(const Duration(minutes: 1));
    expect(service.calls, 4);
  });

  testWidgets('connectivity return retries immediately without overlap', (
    tester,
  ) async {
    final connectivity = _FakeConnectivityService(false);
    final firstCall = Completer<WalletWithdrawalRecoveryResult?>();
    final service = _FakeWithdrawalService(() {
      if (firstCall.isCompleted) return Future.value(null);
      return firstCall.future;
    });
    final coordinator = PendingWithdrawalRecoveryCoordinator(
      withdrawalService: service,
      connectivity: connectivity,
      retryDelays: const [Duration(seconds: 30)],
      retryDelayJitter: (delay) => delay,
    );
    addTearDown(coordinator.dispose);
    addTearDown(connectivity.dispose);

    coordinator.observeAuthoritativeSnapshot(
      userId: 'driver_1',
      revision: Object(),
    );
    await tester.pump();
    expect(service.calls, 0);

    connectivity.setOnline(true);
    await tester.pump();
    expect(service.calls, 1);

    coordinator.observeAuthoritativeSnapshot(
      userId: 'driver_1',
      revision: Object(),
    );
    connectivity.setOnline(false);
    connectivity.setOnline(true);
    await tester.pump();
    expect(service.calls, 1);

    firstCall.complete(_temporaryFailure);
    await tester.pump();
    await tester.pump();
    expect(service.calls, 2);
  });

  testWidgets('resume and fresh authoritative snapshots restart retry cycles', (
    tester,
  ) async {
    final service = _FakeWithdrawalService(() async => _temporaryFailure);
    final coordinator = PendingWithdrawalRecoveryCoordinator(
      withdrawalService: service,
      retryDelays: const [Duration(seconds: 30)],
      retryDelayJitter: (delay) => delay,
    );
    addTearDown(coordinator.dispose);

    coordinator.setForeground(false);
    coordinator.observeAuthoritativeSnapshot(
      userId: 'driver_1',
      revision: Object(),
    );
    await tester.pump();
    expect(service.calls, 0);

    coordinator.setForeground(true);
    await tester.pump();
    expect(service.calls, 1);

    coordinator.setForeground(false);
    coordinator.setForeground(true);
    await tester.pump();
    expect(service.calls, 2);

    coordinator.observeAuthoritativeSnapshot(
      userId: 'driver_1',
      revision: Object(),
    );
    await tester.pump();
    expect(service.calls, 3);
    coordinator.dispose();
  });

  testWidgets('a successful result cancels pending retries', (tester) async {
    var shouldFail = true;
    final service = _FakeWithdrawalService(
      () async => shouldFail ? _temporaryFailure : null,
    );
    final coordinator = PendingWithdrawalRecoveryCoordinator(
      withdrawalService: service,
      retryDelays: const [Duration(seconds: 1)],
      retryDelayJitter: (delay) => delay,
    );
    addTearDown(coordinator.dispose);

    coordinator.observeAuthoritativeSnapshot(
      userId: 'driver_1',
      revision: Object(),
    );
    await tester.pump();
    expect(coordinator.needsRetry, isTrue);

    shouldFail = false;
    coordinator.retryNow();
    await tester.pump();
    expect(service.calls, 2);
    expect(coordinator.hasBlockingUncertainty, isFalse);

    await tester.pump(const Duration(seconds: 2));
    expect(service.calls, 2);
  });

  testWidgets('suspension fences the user-driven withdrawal preflight', (
    tester,
  ) async {
    final service = _FakeWithdrawalService(() async => _temporaryFailure);
    final coordinator = PendingWithdrawalRecoveryCoordinator(
      withdrawalService: service,
      retryDelays: const [Duration(seconds: 30)],
      retryDelayJitter: (delay) => delay,
    );
    addTearDown(coordinator.dispose);

    coordinator.observeAuthoritativeSnapshot(
      userId: 'driver_1',
      revision: Object(),
    );
    await tester.pump();
    expect(service.calls, 1);

    coordinator.setSuspended(true);
    coordinator.observeAuthoritativeSnapshot(
      userId: 'driver_1',
      revision: Object(),
    );
    await tester.pump(const Duration(seconds: 31));
    expect(service.calls, 1);

    coordinator.setSuspended(false);
    await tester.pump();
    expect(service.calls, 2);
    coordinator.dispose();
  });

  testWidgets('late results cannot mutate a different user session', (
    tester,
  ) async {
    final firstCall = Completer<WalletWithdrawalRecoveryResult?>();
    final service = _FakeWithdrawalService(
      () => firstCall.isCompleted ? Future.value(null) : firstCall.future,
    );
    final coordinator = PendingWithdrawalRecoveryCoordinator(
      withdrawalService: service,
      retryDelays: const [Duration(seconds: 30)],
      retryDelayJitter: (delay) => delay,
    );
    addTearDown(coordinator.dispose);

    coordinator.observeAuthoritativeSnapshot(
      userId: 'driver_1',
      revision: Object(),
    );
    await tester.pump();
    expect(service.calls, 1);

    coordinator.observeAuthoritativeSnapshot(
      userId: 'driver_2',
      revision: Object(),
    );
    expect(service.calls, 1);

    firstCall.complete(_temporaryFailure);
    await tester.pump();
    await tester.pump();

    expect(service.calls, 2);
    expect(coordinator.hasBlockingUncertainty, isFalse);
  });
}
