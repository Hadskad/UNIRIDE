import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:provider/provider.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:uniride/features/pay-receive/receive_payment/rider_receive_payment_screen.dart';
import 'package:uniride/features/wallet/rider_wallet_screen.dart';
import 'package:uniride/services/driver_payment_qr_service.dart';
import 'package:uniride/services/driver_wallet_startup_coordinator.dart';
import 'package:uniride/services/local_storage.dart';
import 'package:uniride/services/wallet_read_model_service.dart';
import 'package:uniride/services/wallet_withdrawal_service.dart';

class _FakeWalletReadModelService extends WalletReadModelService {
  int balanceWatchCalls = 0;
  int activityWatchCalls = 0;
  int paymentsWatchCalls = 0;
  int depositsWatchCalls = 0;
  int withdrawalsWatchCalls = 0;

  final StreamController<DriverWalletSurfaceSnapshot> controller =
      StreamController.broadcast(sync: true);
  final StreamController<DriverWalletSourceSnapshot<WalletBalanceReadModel>>
  balanceController = StreamController.broadcast(sync: true);
  final StreamController<
    DriverWalletSourceSnapshot<DriverWalletActivityReadModel>
  >
  activityController = StreamController.broadcast(sync: true);
  final StreamController<
    DriverWalletSourceSnapshot<DriverReceivedPaymentsReadModel>
  >
  paymentsController = StreamController.broadcast(sync: true);
  final StreamController<
    DriverWalletSourceSnapshot<List<WalletTransactionReadModel>>
  >
  depositsController = StreamController.broadcast(sync: true);
  final StreamController<DriverWalletSourceSnapshot<DriverWithdrawalsReadModel>>
  withdrawalsController = StreamController.broadcast(sync: true);

  _FakeWalletReadModelService() {
    controller.stream.listen((surface) {
      final userId = surface.userId!;
      balanceController.add(
        DriverWalletSourceSnapshot(
          userId: userId,
          value: surface.balance,
          freshness: surface.freshness,
          hasPendingWrites: surface.hasPendingWrites,
        ),
      );
      activityController.add(
        DriverWalletSourceSnapshot(
          userId: userId,
          value: DriverWalletActivityReadModel(
            transactions: surface.transactions,
            receipts: surface.receivedPayments,
            withdrawals: surface.withdrawals,
          ),
          freshness: surface.freshness,
          hasPendingWrites: surface.hasPendingWrites,
        ),
      );
      final receivedTransactions = surface.transactions
          .where(
            (transaction) =>
                transaction.kind == WalletTransactionKind.qrPaymentReceived,
          )
          .toList(growable: false);
      paymentsController.add(
        DriverWalletSourceSnapshot(
          userId: userId,
          value: DriverReceivedPaymentsReadModel(
            transactions: receivedTransactions,
            receipts: surface.receivedPayments,
          ),
          freshness: surface.freshness,
          hasPendingWrites: surface.hasPendingWrites,
        ),
      );
      depositsController.add(
        DriverWalletSourceSnapshot(
          userId: userId,
          value: surface.transactions
              .where(
                (transaction) =>
                    transaction.kind == WalletTransactionKind.deposit,
              )
              .toList(growable: false),
          freshness: surface.freshness,
          hasPendingWrites: surface.hasPendingWrites,
        ),
      );
      withdrawalsController.add(
        DriverWalletSourceSnapshot(
          userId: userId,
          value: DriverWithdrawalsReadModel(
            transactions: surface.transactions
                .where(
                  (transaction) =>
                      transaction.kind == WalletTransactionKind.withdrawal,
                )
                .toList(growable: false),
            withdrawals: surface.withdrawals,
          ),
          freshness: surface.freshness,
          hasPendingWrites: surface.hasPendingWrites,
        ),
      );
    });
    paymentsController.stream.listen(
      (snapshot) => activityController.add(
        DriverWalletSourceSnapshot(
          userId: snapshot.userId,
          value: DriverWalletActivityReadModel(
            transactions: snapshot.value.transactions,
            receipts: snapshot.value.receipts,
            withdrawals: const [],
          ),
          freshness: snapshot.freshness,
          hasPendingWrites: snapshot.hasPendingWrites,
        ),
      ),
      onError: activityController.addError,
    );
  }

  @override
  Stream<DriverWalletSourceSnapshot<WalletBalanceReadModel>> watchDriverBalance(
    String driverId,
  ) {
    balanceWatchCalls++;
    return balanceController.stream;
  }

  @override
  Stream<DriverWalletSourceSnapshot<DriverWalletActivityReadModel>>
  watchDriverActivity(String driverId, {int limit = 6}) {
    activityWatchCalls++;
    return activityController.stream;
  }

  @override
  Stream<DriverWalletSourceSnapshot<DriverReceivedPaymentsReadModel>>
  watchDriverReceivedPayments(String driverId, {int limit = 6}) {
    paymentsWatchCalls++;
    return paymentsController.stream;
  }

  @override
  Stream<DriverWalletSourceSnapshot<List<WalletTransactionReadModel>>>
  watchDriverDeposits(String driverId, {int limit = 6}) {
    depositsWatchCalls++;
    return depositsController.stream;
  }

  @override
  Stream<DriverWalletSourceSnapshot<DriverWithdrawalsReadModel>>
  watchDriverWithdrawals(
    String driverId, {
    int transactionLimit = 6,
    int withdrawalLimit = 5,
  }) {
    withdrawalsWatchCalls++;
    return withdrawalsController.stream;
  }
}

class _FakeDriverPaymentQrService extends DriverPaymentQrService {
  _FakeDriverPaymentQrService({
    required super.storage,
    this.cached,
    Future<DriverPaymentQrLookupResult>? refresh,
  }) : refresh = refresh ?? Completer<DriverPaymentQrLookupResult>().future,
       super(apiBaseUri: null);

  DriverPaymentQr? cached;
  Future<DriverPaymentQrLookupResult> refresh;
  int refreshCalls = 0;

  @override
  Future<DriverPaymentQr?> readCachedForCurrentDriver() async => cached;

  @override
  Future<DriverPaymentQr?> readCachedForDriver(String driverId) async => cached;

  @override
  Future<DriverPaymentQrLookupResult> refreshForCurrentDriver() {
    refreshCalls++;
    return refresh;
  }
}

class _CancellationRaceWalletReadModelService extends WalletReadModelService {
  final balanceCancelGate = Completer<void>();
  final activityCancelGate = Completer<void>();
  final List<
    StreamController<DriverWalletSourceSnapshot<WalletBalanceReadModel>>
  >
  balanceControllers = [];
  final List<
    StreamController<DriverWalletSourceSnapshot<DriverWalletActivityReadModel>>
  >
  activityControllers = [];

  @override
  Stream<DriverWalletSourceSnapshot<WalletBalanceReadModel>> watchDriverBalance(
    String driverId,
  ) {
    final first = balanceControllers.isEmpty;
    final controller =
        StreamController<DriverWalletSourceSnapshot<WalletBalanceReadModel>>(
          sync: true,
          onCancel: first ? () => balanceCancelGate.future : null,
        );
    balanceControllers.add(controller);
    return controller.stream;
  }

  @override
  Stream<DriverWalletSourceSnapshot<DriverWalletActivityReadModel>>
  watchDriverActivity(String driverId, {int limit = 6}) {
    final first = activityControllers.isEmpty;
    final controller =
        StreamController<
          DriverWalletSourceSnapshot<DriverWalletActivityReadModel>
        >(sync: true, onCancel: first ? () => activityCancelGate.future : null);
    activityControllers.add(controller);
    return controller.stream;
  }
}

class _FakeWalletWithdrawalService extends WalletWithdrawalService {
  _FakeWalletWithdrawalService() : super(apiBaseUri: null);

  @override
  Future<WalletWithdrawalRecoveryResult?> recoverPendingWithdrawal() async {
    return null;
  }
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  testWidgets('listener refresh awaits cancellation before replacing streams', (
    tester,
  ) async {
    SharedPreferences.setMockInitialValues({});
    final storage = await LocalStorage.create();
    final wallet = _CancellationRaceWalletReadModelService();
    final coordinator = DriverWalletStartupCoordinator(
      walletReadModel: wallet,
      qrService: _FakeDriverPaymentQrService(storage: storage),
      storage: storage,
    );
    addTearDown(coordinator.dispose);

    coordinator.startForDriver('driver_1');
    await tester.pump();
    expect(wallet.balanceControllers, hasLength(1));
    expect(wallet.activityControllers, hasLength(1));

    coordinator.refreshPriority();
    await tester.pump();
    expect(wallet.balanceControllers, hasLength(1));
    expect(wallet.activityControllers, hasLength(1));

    wallet.balanceCancelGate.complete();
    await tester.pump();
    expect(wallet.balanceControllers, hasLength(1));
    wallet.activityCancelGate.complete();
    await tester.pump();
    await tester.pump();
    expect(wallet.balanceControllers, hasLength(2));
    expect(wallet.activityControllers, hasLength(2));
    coordinator.resetSession();
    await tester.pump();
  });

  testWidgets(
    'cold start immediately subscribes to balance and unified activity',
    (tester) async {
      SharedPreferences.setMockInitialValues({});
      final storage = await LocalStorage.create();
      final wallet = _FakeWalletReadModelService();
      final qr = _FakeDriverPaymentQrService(storage: storage, cached: _qr);
      final coordinator = DriverWalletStartupCoordinator(
        walletReadModel: wallet,
        qrService: qr,
        storage: storage,
      );
      addTearDown(coordinator.dispose);
      addTearDown(wallet.controller.close);

      coordinator.startForDriver('driver_1');
      coordinator.setWalletVisible(true);
      await tester.pump();

      expect(wallet.balanceWatchCalls, 1);
      expect(wallet.activityWatchCalls, 1);
      expect(wallet.paymentsWatchCalls, 0);
      expect(wallet.depositsWatchCalls, 0);
      expect(wallet.withdrawalsWatchCalls, 0);
      expect(qr.refreshCalls, 0);

      wallet.balanceController.add(_balanceSource(cached: false));
      await tester.pump();
      expect(coordinator.state.balance?.value.availableBalanceNaira, 2500);
      expect(coordinator.state.receivedPayments, isNull);
      expect(wallet.depositsWatchCalls, 0);

      wallet.paymentsController.add(_paymentsSource(cached: false));
      await tester.pump();
      expect(coordinator.state.walletServerConfirmed, isTrue);
      expect(wallet.depositsWatchCalls, 0);
      expect(wallet.withdrawalsWatchCalls, 0);
      expect(qr.refreshCalls, 1);

      coordinator.setWalletVisible(false);
      expect(coordinator.state.activitySubscribed, isTrue);
      expect(coordinator.state.withdrawalsServerConfirmed, isTrue);
      coordinator.setWalletVisible(true);
      expect(wallet.activityWatchCalls, 1);
      coordinator.resetSession();
    },
  );

  testWidgets('trusted payments render without waiting for balance', (
    tester,
  ) async {
    SharedPreferences.setMockInitialValues({
      'driver_wallet_surface_sync_v1.driver_1':
          '{"version":1,"confirmedAt":"2026-09-26T10:00:00.000Z"}',
    });
    final storage = await LocalStorage.create();
    final wallet = _FakeWalletReadModelService();
    final qr = _FakeDriverPaymentQrService(storage: storage, cached: _qr);
    final coordinator = DriverWalletStartupCoordinator(
      walletReadModel: wallet,
      qrService: qr,
      storage: storage,
    );
    addTearDown(coordinator.dispose);
    addTearDown(wallet.controller.close);

    coordinator.startForDriver('driver_1');
    await tester.pump();
    wallet.paymentsController.add(_paymentsSource(cached: true));
    await tester.pump();

    expect(coordinator.state.balance, isNull);
    expect(coordinator.state.paymentReceipts, hasLength(1));
    expect(coordinator.state.transactions, hasLength(1));
    expect(qr.refreshCalls, 0);
    coordinator.resetSession();
  });

  testWidgets('trusted cache displays without releasing network priority', (
    tester,
  ) async {
    SharedPreferences.setMockInitialValues({
      'driver_wallet_surface_sync_v1.driver_1':
          '{"version":1,"confirmedAt":"2026-09-26T10:00:00.000Z"}',
    });
    final storage = await LocalStorage.create();
    final wallet = _FakeWalletReadModelService();
    final qr = _FakeDriverPaymentQrService(storage: storage, cached: _qr);
    final coordinator = DriverWalletStartupCoordinator(
      walletReadModel: wallet,
      qrService: qr,
      storage: storage,
    );
    addTearDown(coordinator.dispose);
    addTearDown(wallet.controller.close);

    coordinator.startForDriver('driver_1');
    await tester.pump();
    wallet.controller.add(_surface(cached: true));
    await tester.pump();

    expect(coordinator.state.cacheLookupComplete, isTrue);
    expect(coordinator.state.surface?.balance.availableBalanceNaira, 2500);
    expect(coordinator.state.surface?.transactions, hasLength(1));
    expect(coordinator.state.qrResult?.profile, _qr);
    expect(coordinator.state.walletServerConfirmed, isFalse);
    expect(coordinator.state.gateReleased, isFalse);
    expect(qr.refreshCalls, 0);
    coordinator.resetSession();
  });

  testWidgets('untrusted cache stays hidden until server confirmation', (
    tester,
  ) async {
    SharedPreferences.setMockInitialValues({});
    final storage = await LocalStorage.create();
    final wallet = _FakeWalletReadModelService();
    final qr = _FakeDriverPaymentQrService(
      storage: storage,
      refresh: Future.value(const DriverPaymentQrLookupResult.missing()),
    );
    final coordinator = DriverWalletStartupCoordinator(
      walletReadModel: wallet,
      qrService: qr,
      storage: storage,
    );
    addTearDown(coordinator.dispose);
    addTearDown(wallet.controller.close);

    coordinator.startForDriver('driver_1');
    await tester.pump();
    wallet.controller.add(_surface(cached: true));
    await tester.pump();

    expect(coordinator.state.cacheLookupComplete, isTrue);
    expect(coordinator.state.surface, isNull);
    expect(coordinator.state.gateReleased, isFalse);

    wallet.controller.add(_surface(cached: false));
    await tester.pump();

    expect(coordinator.state.surface?.balance.availableBalanceNaira, 2500);
    expect(coordinator.state.walletServerConfirmed, isTrue);
    expect(
      coordinator.state.gateReleaseReason,
      DriverWalletGateReleaseReason.ready,
    );
    expect(
      storage.getString('driver_wallet_source_sync_v2.driver_1.balance'),
      isNotNull,
    );
    expect(
      storage.getString('driver_wallet_source_sync_v2.driver_1.activity'),
      isNotNull,
    );
  });

  testWidgets('a corrupt trust marker cannot abort driver startup', (
    tester,
  ) async {
    const markerKey = 'driver_wallet_surface_sync_v1.driver_1';
    SharedPreferences.setMockInitialValues({markerKey: 'not-json'});
    final storage = await LocalStorage.create();
    final wallet = _FakeWalletReadModelService();
    final qr = _FakeDriverPaymentQrService(
      storage: storage,
      refresh: Future.value(const DriverPaymentQrLookupResult.missing()),
    );
    final coordinator = DriverWalletStartupCoordinator(
      walletReadModel: wallet,
      qrService: qr,
      storage: storage,
    );
    addTearDown(coordinator.dispose);
    addTearDown(wallet.controller.close);

    expect(() => coordinator.startForDriver('driver_1'), returnsNormally);
    wallet.controller.add(_surface(cached: true));
    await tester.pump();

    expect(coordinator.state.cacheLookupComplete, isTrue);
    expect(coordinator.state.surface, isNull);
    expect(storage.getString(markerKey), isNull);
    coordinator.resetSession();
  });

  testWidgets('gate fails open after five seconds', (tester) async {
    SharedPreferences.setMockInitialValues({});
    final storage = await LocalStorage.create();
    final wallet = _FakeWalletReadModelService();
    final qr = _FakeDriverPaymentQrService(storage: storage);
    final coordinator = DriverWalletStartupCoordinator(
      walletReadModel: wallet,
      qrService: qr,
      storage: storage,
    );
    addTearDown(coordinator.dispose);
    addTearDown(wallet.controller.close);

    coordinator.startForDriver('driver_1');
    await tester.pump(const Duration(seconds: 5));

    expect(coordinator.state.cacheLookupComplete, isTrue);
    expect(
      coordinator.state.gateReleaseReason,
      DriverWalletGateReleaseReason.timeout,
    );
  });

  testWidgets('explicit user intent releases the gate immediately', (
    tester,
  ) async {
    SharedPreferences.setMockInitialValues({});
    final storage = await LocalStorage.create();
    final wallet = _FakeWalletReadModelService();
    final qr = _FakeDriverPaymentQrService(storage: storage);
    final coordinator = DriverWalletStartupCoordinator(
      walletReadModel: wallet,
      qrService: qr,
      storage: storage,
    );
    addTearDown(coordinator.dispose);
    addTearDown(wallet.controller.close);

    coordinator.startForDriver('driver_1');
    coordinator.releaseForUserIntent();

    expect(
      await coordinator.waitUntilPriorityReleased(),
      DriverWalletGateReleaseReason.userIntent,
    );
  });

  testWidgets('user intent before session start survives role resolution', (
    tester,
  ) async {
    SharedPreferences.setMockInitialValues({});
    final storage = await LocalStorage.create();
    final wallet = _FakeWalletReadModelService();
    final qr = _FakeDriverPaymentQrService(storage: storage);
    final coordinator = DriverWalletStartupCoordinator(
      walletReadModel: wallet,
      qrService: qr,
      storage: storage,
    );
    addTearDown(coordinator.dispose);
    addTearDown(wallet.controller.close);

    coordinator.releaseForUserIntent();
    coordinator.startForDriver('driver_1');

    expect(coordinator.state.cacheLookupComplete, isTrue);
    expect(
      await coordinator.waitUntilPriorityReleased(),
      DriverWalletGateReleaseReason.userIntent,
    );
  });

  testWidgets('a late QR result cannot mutate a different driver session', (
    tester,
  ) async {
    SharedPreferences.setMockInitialValues({});
    final storage = await LocalStorage.create();
    final wallet = _FakeWalletReadModelService();
    final qr = _FakeDriverPaymentQrService(storage: storage);
    final coordinator = DriverWalletStartupCoordinator(
      walletReadModel: wallet,
      qrService: qr,
      storage: storage,
    );
    addTearDown(coordinator.dispose);
    addTearDown(wallet.controller.close);

    coordinator.startForDriver('driver_1');
    coordinator.startForDriver('driver_2', force: true);
    coordinator.recordQrResult(
      const DriverPaymentQrLookupResult.disabled(),
      expectedUserId: 'driver_1',
    );

    expect(coordinator.state.userId, 'driver_2');
    expect(coordinator.state.qrResult, isNull);
    coordinator.resetSession();
  });

  testWidgets('server can invalidate a cached QR after first display', (
    tester,
  ) async {
    SharedPreferences.setMockInitialValues({
      'driver_wallet_surface_sync_v1.driver_1':
          '{"version":1,"confirmedAt":"2026-09-26T10:00:00.000Z"}',
    });
    final storage = await LocalStorage.create();
    final refresh = Completer<DriverPaymentQrLookupResult>();
    final wallet = _FakeWalletReadModelService();
    final qr = _FakeDriverPaymentQrService(
      storage: storage,
      cached: _qr,
      refresh: refresh.future,
    );
    final coordinator = DriverWalletStartupCoordinator(
      walletReadModel: wallet,
      qrService: qr,
      storage: storage,
    );
    addTearDown(coordinator.dispose);
    addTearDown(wallet.controller.close);

    coordinator.startForDriver('driver_1');
    await tester.pump();
    wallet.controller.add(_surface(cached: true));
    await tester.pump();
    expect(
      coordinator.state.qrResult?.status,
      DriverPaymentQrAvailabilityStatus.available,
    );
    expect(qr.refreshCalls, 0);

    wallet.controller.add(_surface(cached: false));
    await tester.pump();
    expect(qr.refreshCalls, 1);

    refresh.complete(
      const DriverPaymentQrLookupResult.disabled(
        message: 'Receiving payments is currently unavailable.',
      ),
    );
    await tester.pump();

    expect(
      coordinator.state.qrResult?.status,
      DriverPaymentQrAvailabilityStatus.disabled,
    );
    expect(coordinator.state.qrServerConfirmed, isTrue);
  });

  testWidgets('failed QR verification can recover without restarting', (
    tester,
  ) async {
    SharedPreferences.setMockInitialValues({
      'driver_wallet_surface_sync_v1.driver_1':
          '{"version":1,"confirmedAt":"2026-09-26T10:00:00.000Z"}',
    });
    final storage = await LocalStorage.create();
    final wallet = _FakeWalletReadModelService();
    final failedRefresh = Completer<DriverPaymentQrLookupResult>();
    final qr = _FakeDriverPaymentQrService(
      storage: storage,
      cached: _qr,
      refresh: failedRefresh.future,
    );
    final coordinator = DriverWalletStartupCoordinator(
      walletReadModel: wallet,
      qrService: qr,
      storage: storage,
    );
    addTearDown(coordinator.dispose);
    addTearDown(wallet.controller.close);

    coordinator.startForDriver('driver_1');
    wallet.controller.add(_surface(cached: true));
    await tester.pump();
    expect(qr.refreshCalls, 0);
    wallet.controller.add(_surface(cached: false));
    await tester.pump();
    expect(qr.refreshCalls, 1);
    failedRefresh.completeError(
      const DriverPaymentQrServiceException('Network unavailable.'),
    );
    await tester.pump();

    expect(coordinator.state.qrError, 'Network unavailable.');
    expect(coordinator.state.qrServerConfirmed, isFalse);

    qr.refresh = Future.value(DriverPaymentQrLookupResult.available(_qr));
    coordinator.refreshQr();
    await tester.pump();

    expect(qr.refreshCalls, 2);
    expect(coordinator.state.qrServerConfirmed, isTrue);
    expect(coordinator.state.qrError, isNull);
  });

  testWidgets(
    'wallet shows trusted cache immediately but protects withdrawal until fresh',
    (tester) async {
      SharedPreferences.setMockInitialValues({
        'driver_wallet_surface_sync_v1.driver_1':
            '{"version":1,"confirmedAt":"2026-09-26T10:00:00.000Z"}',
      });
      final storage = await LocalStorage.create();
      final wallet = _FakeWalletReadModelService();
      final qr = _FakeDriverPaymentQrService(storage: storage, cached: _qr);
      final coordinator = DriverWalletStartupCoordinator(
        walletReadModel: wallet,
        qrService: qr,
        storage: storage,
      );
      addTearDown(coordinator.dispose);
      addTearDown(wallet.controller.close);

      coordinator.startForDriver('driver_1');
      coordinator.setWalletVisible(true);
      await tester.pump();
      wallet.controller.add(_surface(cached: true));
      await tester.pump();
      await tester.pumpWidget(
        MultiProvider(
          providers: [
            ChangeNotifierProvider<DriverWalletStartupCoordinator>.value(
              value: coordinator,
            ),
            Provider<WalletReadModelService>.value(value: wallet),
            Provider<WalletWithdrawalService>.value(
              value: _FakeWalletWithdrawalService(),
            ),
          ],
          child: const MaterialApp(home: Scaffold(body: RiderWalletContent())),
        ),
      );
      await tester.pump();

      expect(
        find.byKey(const ValueKey('driver-home-background')),
        findsOneWidget,
      );
      expect(
        find.byKey(const ValueKey('driver-home-brand-header')),
        findsOneWidget,
      );
      expect(find.text('DigiCamp'), findsOneWidget);
      expect(_richTextWithPlainText('\u20A62,500.00'), findsOneWidget);
      expect(
        find.byKey(const ValueKey('driver-wallet-balance-placeholder')),
        findsNothing,
      );
      expect(find.text('Top Up'), findsNothing);
      final balanceCardWidth = tester
          .getSize(find.byKey(const ValueKey('driver-wallet-balance-card')))
          .width;
      final withdrawalButtonWidth = tester
          .getSize(
            find.byKey(const ValueKey('driver-wallet-withdrawal-button')),
          )
          .width;
      expect(withdrawalButtonWidth, balanceCardWidth - 48);
      var withdrawalInkWell = tester.widget<InkWell>(
        find
            .ancestor(
              of: find.text('Withdrawal'),
              matching: find.byType(InkWell),
            )
            .first,
      );
      expect(withdrawalInkWell.onTap, isNull);

      wallet.controller.add(_surface(cached: false));
      await tester.pump();
      withdrawalInkWell = tester.widget<InkWell>(
        find
            .ancestor(
              of: find.text('Withdrawal'),
              matching: find.byType(InkWell),
            )
            .first,
      );
      expect(withdrawalInkWell.onTap, isNotNull);

      wallet.balanceController.addError(StateError('listener failed'));
      await tester.pump();
      expect(coordinator.state.walletServerConfirmed, isFalse);
      withdrawalInkWell = tester.widget<InkWell>(
        find
            .ancestor(
              of: find.text('Withdrawal'),
              matching: find.byType(InkWell),
            )
            .first,
      );
      expect(withdrawalInkWell.onTap, isNull);
    },
  );

  testWidgets('a missing wallet never renders zero or enables withdrawal', (
    tester,
  ) async {
    SharedPreferences.setMockInitialValues({});
    final storage = await LocalStorage.create();
    final wallet = _FakeWalletReadModelService();
    final qr = _FakeDriverPaymentQrService(storage: storage, cached: _qr);
    final coordinator = DriverWalletStartupCoordinator(
      walletReadModel: wallet,
      qrService: qr,
      storage: storage,
    );
    addTearDown(coordinator.dispose);
    addTearDown(wallet.controller.close);

    coordinator.startForDriver('driver_1');
    await tester.pump();
    wallet.controller.add(_surface(cached: false, walletExists: false));
    await tester.pump();
    await tester.pumpWidget(
      MultiProvider(
        providers: [
          ChangeNotifierProvider<DriverWalletStartupCoordinator>.value(
            value: coordinator,
          ),
          Provider<WalletReadModelService>.value(value: wallet),
          Provider<WalletWithdrawalService>.value(
            value: _FakeWalletWithdrawalService(),
          ),
        ],
        child: const MaterialApp(home: Scaffold(body: RiderWalletContent())),
      ),
    );
    await tester.pump();

    expect(
      find.byKey(const ValueKey('driver-wallet-balance-placeholder')),
      findsOneWidget,
    );
    expect(_richTextWithPlainText('\u20A60.00'), findsNothing);
    expect(
      find.text('Wallet account is unavailable. Please try again.'),
      findsOneWidget,
    );
    final withdrawalInkWell = tester.widget<InkWell>(
      find
          .ancestor(of: find.text('Withdrawal'), matching: find.byType(InkWell))
          .first,
    );
    expect(withdrawalInkWell.onTap, isNull);
  });

  testWidgets('receive surface uses the prewarmed QR and receipt data', (
    tester,
  ) async {
    SharedPreferences.setMockInitialValues({
      'driver_wallet_surface_sync_v1.driver_1':
          '{"version":1,"confirmedAt":"2026-09-26T10:00:00.000Z"}',
    });
    final storage = await LocalStorage.create();
    final wallet = _FakeWalletReadModelService();
    final qr = _FakeDriverPaymentQrService(storage: storage, cached: _qr);
    final coordinator = DriverWalletStartupCoordinator(
      walletReadModel: wallet,
      qrService: qr,
      storage: storage,
    );
    addTearDown(coordinator.dispose);
    addTearDown(wallet.controller.close);

    coordinator.startForDriver('driver_1');
    await tester.pump();
    wallet.controller.add(_surface(cached: true));
    await tester.pump();
    await tester.pumpWidget(
      MultiProvider(
        providers: [
          ChangeNotifierProvider<DriverWalletStartupCoordinator>.value(
            value: coordinator,
          ),
          Provider<WalletReadModelService>.value(value: wallet),
          Provider<DriverPaymentQrService>.value(value: qr),
        ],
        child: const MaterialApp(
          home: Scaffold(body: RiderReceivePaymentContent()),
        ),
      ),
    );
    await tester.pump();

    expect(find.text('a1b2c'), findsOneWidget);
    expect(find.text('Recent payments'), findsOneWidget);
    expect(find.text('\u20A6800'), findsOneWidget);
    expect(find.text('Payment from Student One'), findsOneWidget);
    expect(find.text('Checking for new payments…'), findsOneWidget);
    expect(find.text('Previously loaded'), findsOneWidget);
    final detailsFinder = find.byKey(
      const ValueKey('received-payment-details-payment_1'),
    );
    final cachedDetails = tester.widget<Text>(detailsFinder);
    final detailsContext = tester.element(detailsFinder);
    final localCreatedAt = DateTime.utc(2026, 10, 4, 12, 30).toLocal();
    final localizations = MaterialLocalizations.of(detailsContext);
    final expectedDateTime =
        '${localizations.formatMediumDate(localCreatedAt)}, '
        '${localizations.formatTimeOfDay(TimeOfDay.fromDateTime(localCreatedAt))}';
    expect(cachedDetails.data, contains(expectedDateTime));
    expect(cachedDetails.data, contains('Ref PAYMENT_1'));

    wallet.paymentsController.addError(StateError('listener unavailable'));
    await tester.pump();

    expect(
      find.text(
        'Unable to check for new payments. Showing previously loaded payments.',
      ),
      findsOneWidget,
    );
    expect(find.text('Previously loaded'), findsOneWidget);

    wallet.paymentsController.add(_paymentsSource(cached: false));
    await tester.pump();

    expect(find.text('Confirmed'), findsOneWidget);
    expect(
      find.text(
        'Unable to check for new payments. Showing previously loaded payments.',
      ),
      findsNothing,
    );
    expect(find.text('Checking for new payments…'), findsNothing);
    expect(find.text('Previously loaded'), findsNothing);
    coordinator.resetSession();
  });
}

const _qr = DriverPaymentQr(
  driverId: 'driver_1',
  qrPayload: 'uniride://pay/code/a1b2c',
  displayName: 'Driver One',
  paymentCode: 'a1b2c',
);

DriverWalletSourceSnapshot<WalletBalanceReadModel> _balanceSource({
  required bool cached,
}) {
  return DriverWalletSourceSnapshot(
    userId: 'driver_1',
    value: WalletBalanceReadModel.fromMap(
      userId: 'driver_1',
      exists: true,
      data: const {'availableBalance': 2500, 'currency': 'NGN'},
    ),
    freshness: cached
        ? DriverWalletSurfaceFreshness.cached
        : DriverWalletSurfaceFreshness.serverConfirmed,
    hasPendingWrites: false,
  );
}

DriverWalletSourceSnapshot<DriverReceivedPaymentsReadModel> _paymentsSource({
  required bool cached,
}) {
  return DriverWalletSourceSnapshot(
    userId: 'driver_1',
    value: DriverReceivedPaymentsReadModel(
      transactions: const [
        WalletTransactionReadModel(
          transactionId: 'payment_1',
          kind: WalletTransactionKind.qrPaymentReceived,
          direction: WalletTransactionDirection.credit,
          amountNaira: 800,
          currency: 'NGN',
          status: 'successful',
          createdAt: null,
        ),
      ],
      receipts: [
        QrPaymentReadModel(
          txId: 'payment_1',
          fromUserId: 'student_1',
          fromUserName: 'Student One',
          amountNaira: 800,
          paidAmountNaira: 800,
          createdAt: DateTime.utc(2026, 10, 4, 12, 30),
        ),
      ],
    ),
    freshness: cached
        ? DriverWalletSurfaceFreshness.cached
        : DriverWalletSurfaceFreshness.serverConfirmed,
    hasPendingWrites: false,
  );
}

DriverWalletSurfaceSnapshot _surface({
  required bool cached,
  bool walletExists = true,
}) {
  return DriverWalletSurfaceSnapshot(
    userId: 'driver_1',
    balance: WalletBalanceReadModel.fromMap(
      userId: 'driver_1',
      exists: walletExists,
      data: const {'availableBalance': 2500, 'currency': 'NGN'},
    ),
    transactions: const [
      WalletTransactionReadModel(
        transactionId: 'payment_1',
        kind: WalletTransactionKind.qrPaymentReceived,
        direction: WalletTransactionDirection.credit,
        amountNaira: 800,
        currency: 'NGN',
        status: 'successful',
        createdAt: null,
      ),
    ],
    withdrawals: const [],
    receivedPayments: [
      QrPaymentReadModel(
        txId: 'payment_1',
        fromUserId: 'student_1',
        fromUserName: 'Student One',
        amountNaira: 800,
        paidAmountNaira: 800,
        createdAt: DateTime.utc(2026, 10, 4, 12, 30),
      ),
    ],
    freshness: cached
        ? DriverWalletSurfaceFreshness.cached
        : DriverWalletSurfaceFreshness.serverConfirmed,
    hasPendingWrites: false,
  );
}

Finder _richTextWithPlainText(String text) {
  return find.byWidgetPredicate(
    (widget) => widget is RichText && widget.text.toPlainText() == text,
  );
}
