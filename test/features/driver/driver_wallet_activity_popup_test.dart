import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:provider/provider.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'package:uniride/features/rider/rider_home.dart';
import 'package:uniride/services/account_service.dart';
import 'package:uniride/services/connectivity_service.dart';
import 'package:uniride/services/driver_payment_qr_service.dart';
import 'package:uniride/services/driver_wallet_startup_coordinator.dart';
import 'package:uniride/services/local_notification_service.dart';
import 'package:uniride/services/local_storage.dart';
import 'package:uniride/services/notification_settings_service.dart';
import 'package:uniride/services/student_qr_payment_service.dart';
import 'package:uniride/services/wallet_read_model_service.dart';
import 'package:uniride/services/wallet_withdrawal_service.dart';
import 'package:uniride/state/app_controller.dart';

class _Connectivity extends ConnectivityService {
  @override
  bool get isOnline => true;
}

class _WalletReadModel extends WalletReadModelService {
  final balance =
      StreamController<
        DriverWalletSourceSnapshot<WalletBalanceReadModel>
      >.broadcast(sync: true);
  final activity =
      StreamController<
        DriverWalletSourceSnapshot<DriverWalletActivityReadModel>
      >.broadcast(sync: true);

  @override
  Stream<DriverWalletSourceSnapshot<WalletBalanceReadModel>> watchDriverBalance(
    String driverId,
  ) => balance.stream;

  @override
  Stream<DriverWalletSourceSnapshot<DriverWalletActivityReadModel>>
  watchDriverActivity(String driverId, {int limit = 6}) => activity.stream;

  Future<void> close() async {
    await Future.wait([balance.close(), activity.close()]);
  }
}

class _QrService extends DriverPaymentQrService {
  _QrService({required super.storage}) : super(apiBaseUri: null);

  @override
  Future<DriverPaymentQr?> readCachedForDriver(String driverId) async => null;

  @override
  Future<DriverPaymentQrLookupResult> refreshForCurrentDriver() =>
      Completer<DriverPaymentQrLookupResult>().future;
}

class _WithdrawalService extends WalletWithdrawalService {
  _WithdrawalService() : super(apiBaseUri: null);

  @override
  Future<WalletWithdrawalRecoveryResult?> recoverPendingWithdrawal() async =>
      null;
}

class _StudentPaymentService extends StudentQrPaymentService {
  _StudentPaymentService() : super(apiBaseUri: null);

  @override
  Future<bool> isWalletPinSet() async => false;
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  testWidgets(
    'transaction popup baselines history, appends live arrivals, and acknowledges exactly once',
    (tester) async {
      SharedPreferences.setMockInitialValues({});
      final storage = await LocalStorage.create();
      final connectivity = _Connectivity();
      final controller = AppController(
        storage: storage,
        connectivity: connectivity,
      );
      await controller.init();
      await controller.setUserType(UserType.rider);
      await controller.saveProfile(
        id: 'driver_1',
        name: 'Driver One',
        phone: '+2348011111111',
        plateNumber: 'ABC-123',
      );
      final wallet = _WalletReadModel();
      final qr = _QrService(storage: storage);
      final coordinator = DriverWalletStartupCoordinator(
        walletReadModel: wallet,
        qrService: qr,
        storage: storage,
      );
      coordinator.startForDriver('driver_1');
      addTearDown(controller.dispose);
      addTearDown(connectivity.dispose);
      addTearDown(coordinator.dispose);
      addTearDown(wallet.close);

      await tester.pumpWidget(
        MultiProvider(
          providers: [
            Provider<LocalStorage>.value(value: storage),
            ChangeNotifierProvider<AppController>.value(value: controller),
            ChangeNotifierProvider<DriverWalletStartupCoordinator>.value(
              value: coordinator,
            ),
            Provider<AccountService>(
              create: (_) => AccountService(apiBaseUri: null),
            ),
            ChangeNotifierProvider<ConnectivityService>.value(
              value: connectivity,
            ),
            Provider<DriverPaymentQrService>.value(value: qr),
            Provider<LocalNotificationService>(
              create: (_) => LocalNotificationService(),
            ),
            Provider<NotificationSettingsService>(
              create: (_) => NotificationSettingsService(),
            ),
            Provider<StudentQrPaymentService>(
              create: (_) => _StudentPaymentService(),
            ),
            Provider<WalletReadModelService>.value(value: wallet),
            Provider<WalletWithdrawalService>(
              create: (_) => _WithdrawalService(),
            ),
          ],
          child: const MaterialApp(home: RiderHome()),
        ),
      );
      await tester.pump();

      // Leave Home before the first server activity snapshot. That snapshot
      // must still establish the rollout baseline, while later arrivals remain
      // unread for the next Home mount.
      await tester.tap(find.byIcon(Icons.call_received_rounded));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 500));

      wallet.balance.add(
        DriverWalletSourceSnapshot(
          userId: 'driver_1',
          value: WalletBalanceReadModel.fromMap(
            userId: 'driver_1',
            exists: true,
            data: const {'currency': 'NGN', 'availableBalance': 2500},
          ),
          freshness: DriverWalletSurfaceFreshness.serverConfirmed,
          hasPendingWrites: false,
        ),
      );
      wallet.activity.add(_activity([_transaction('old', 100)]));
      await tester.pump();
      await tester.pump();
      expect(
        find.byKey(const ValueKey('driver-wallet-activity-popup')),
        findsNothing,
      );

      wallet.activity.add(
        _activity([_transaction('new_1', 200), _transaction('old', 100)]),
      );
      await tester.pump();
      await tester.pump();
      expect(
        find.byKey(const ValueKey('driver-wallet-activity-popup')),
        findsNothing,
      );

      await tester.tap(find.byIcon(Icons.home_outlined));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 300));
      expect(find.text('1 Payment Received'), findsOneWidget);
      expect(find.text('₦200 total'), findsOneWidget);
      expect(
        find.descendant(
          of: find.byType(AlertDialog),
          matching: find.byType(ListTile),
        ),
        findsOneWidget,
      );

      wallet.activity.add(
        _activity([
          _transaction('new_2', 300),
          _transaction('new_1', 200),
          _transaction('old', 100),
        ]),
      );
      await tester.pump();
      await tester.pump();
      expect(
        find.descendant(
          of: find.byType(AlertDialog),
          matching: find.byType(ListTile),
        ),
        findsNWidgets(2),
      );
      expect(find.text('2 Payments Received'), findsOneWidget);
      expect(find.text('₦500 total'), findsOneWidget);

      await tester.tap(find.widgetWithText(TextButton, 'OK'));
      // Avoid pumpAndSettle here: the mounted Home tree may contain legitimate
      // long-lived animations/timers that are unrelated to dialog dismissal.
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 500));
      expect(
        find.byKey(const ValueKey('driver-wallet-activity-popup')),
        findsNothing,
      );

      await tester.tap(find.byIcon(Icons.call_received_rounded));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 500));
      await tester.tap(find.byIcon(Icons.home_outlined));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 500));
      expect(
        find.byKey(const ValueKey('driver-wallet-activity-popup')),
        findsNothing,
      );

      wallet.activity.add(
        _activity([
          _transaction('new_2', 300, status: 'successful'),
          _transaction('new_1', 200, status: 'successful'),
          _transaction('old', 100),
        ]),
      );
      await tester.pump();
      await tester.pump();
      expect(
        find.byKey(const ValueKey('driver-wallet-activity-popup')),
        findsNothing,
      );
    },
  );
}

DriverWalletSourceSnapshot<DriverWalletActivityReadModel> _activity(
  List<WalletTransactionReadModel> transactions,
) => DriverWalletSourceSnapshot(
  userId: 'driver_1',
  value: DriverWalletActivityReadModel(
    transactions: transactions,
    receipts: const [],
    withdrawals: const [],
  ),
  freshness: DriverWalletSurfaceFreshness.serverConfirmed,
  hasPendingWrites: false,
);

WalletTransactionReadModel _transaction(
  String id,
  int amount, {
  String status = 'pending',
}) => WalletTransactionReadModel(
  transactionId: id,
  kind: WalletTransactionKind.qrPaymentReceived,
  direction: WalletTransactionDirection.credit,
  amountNaira: amount,
  currency: 'NGN',
  status: status,
  createdAt: DateTime.utc(2026, 10, 6),
);
