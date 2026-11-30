import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:provider/provider.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'package:uniride/features/rider/rider_home.dart';
import 'package:uniride/features/pay-receive/receive_payment/rider_receive_payment_screen.dart';
import 'package:uniride/features/settings/settings_screen.dart';
import 'package:uniride/features/wallet/rider_wallet_screen.dart';
import 'package:uniride/services/account_service.dart';
import 'package:uniride/services/connectivity_service.dart';
import 'package:uniride/services/driver_payment_qr_service.dart';
import 'package:uniride/services/local_notification_service.dart';
import 'package:uniride/services/local_storage.dart';
import 'package:uniride/services/notification_settings_service.dart';
import 'package:uniride/services/student_qr_payment_service.dart';
import 'package:uniride/services/wallet_read_model_service.dart';
import 'package:uniride/services/wallet_withdrawal_service.dart';
import 'package:uniride/state/app_controller.dart';

class _FakeConnectivityService extends ConnectivityService {
  @override
  bool get isOnline => true;
}

class _FakeWalletReadModelService extends WalletReadModelService {
  @override
  Stream<WalletBalanceReadModel> watchCurrentUserWallet() {
    return Stream<WalletBalanceReadModel>.value(
      WalletBalanceReadModel.fromMap(
        userId: 'driver_1',
        exists: true,
        data: const {'currency': 'NGN', 'availableBalance': 2500},
      ),
    );
  }

  @override
  Stream<List<WalletWithdrawalReadModel>> watchRecentWithdrawals({
    int limit = 5,
  }) {
    return Stream<List<WalletWithdrawalReadModel>>.value(const []);
  }

  @override
  Stream<List<WalletTransactionReadModel>> watchRecentWalletTransactions({
    required WalletTransactionAudience audience,
    int limit = 6,
  }) {
    return Stream<List<WalletTransactionReadModel>>.value(const []);
  }

  @override
  Stream<List<QrPaymentReadModel>> watchRecentReceivedQrPayments({
    int limit = 5,
  }) {
    return Stream<List<QrPaymentReadModel>>.value(const []);
  }
}

class _FakeWalletWithdrawalService extends WalletWithdrawalService {
  _FakeWalletWithdrawalService() : super(apiBaseUri: null);

  @override
  Future<WalletWithdrawalRecoveryResult?> recoverPendingWithdrawal() async {
    return null;
  }
}

class _FakeDriverPaymentQrService extends DriverPaymentQrService {
  _FakeDriverPaymentQrService({required super.storage})
    : super(apiBaseUri: null);

  @override
  Future<DriverPaymentQrLookupResult> lookupForCurrentDriver() async {
    return const DriverPaymentQrLookupResult.missing();
  }
}

class _FakeStudentQrPaymentService extends StudentQrPaymentService {
  _FakeStudentQrPaymentService() : super(apiBaseUri: null);

  @override
  Future<bool> isWalletPinSet() async {
    return false;
  }
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  testWidgets('driver shell exposes wallet, receive payment, and settings', (
    tester,
  ) async {
    final semantics = tester.ensureSemantics();
    try {
      SharedPreferences.setMockInitialValues({});
      final storage = await LocalStorage.create();
      final connectivity = _FakeConnectivityService();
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
      addTearDown(controller.dispose);
      addTearDown(connectivity.dispose);

      await tester.pumpWidget(
        MultiProvider(
          providers: [
            Provider<LocalStorage>.value(value: storage),
            ChangeNotifierProvider<AppController>.value(value: controller),
            Provider<AccountService>(
              create: (_) => AccountService(apiBaseUri: null),
            ),
            Provider<DriverPaymentQrService>(
              create: (_) => _FakeDriverPaymentQrService(storage: storage),
            ),
            Provider<LocalNotificationService>(
              create: (_) => LocalNotificationService(),
            ),
            Provider<NotificationSettingsService>(
              create: (_) => NotificationSettingsService(),
            ),
            Provider<StudentQrPaymentService>(
              create: (_) => _FakeStudentQrPaymentService(),
            ),
            Provider<WalletReadModelService>(
              create: (_) => _FakeWalletReadModelService(),
            ),
            Provider<WalletWithdrawalService>(
              create: (_) => _FakeWalletWithdrawalService(),
            ),
          ],
          child: const MaterialApp(home: RiderHome()),
        ),
      );
      await tester.pump();

      expect(find.text('Home'), findsOneWidget);
      expect(find.text('Receive'), findsNothing);
      expect(find.text('Settings'), findsNothing);
      expect(find.text('Rides'), findsNothing);
      expect(
        find.byKey(const ValueKey('driver-home-brand-header')),
        findsOneWidget,
      );
      expect(
        find.byKey(const ValueKey('driver-home-support-button')),
        findsOneWidget,
      );
      expect(find.text('Accept Rides'), findsNothing);
      expect(find.byType(RiderWalletContent), findsOneWidget);
      expect(find.byType(RiderReceivePaymentContent), findsNothing);
      expect(find.byType(SettingsScreen), findsNothing);

      await tester.tap(find.byIcon(Icons.call_received_rounded));
      await tester.pumpAndSettle();

      expect(find.byType(RiderReceivePaymentContent), findsOneWidget);
      expect(find.text('Accept Rides'), findsNothing);
      expect(find.text('Accepted Rides'), findsNothing);
      expect(
        find.byKey(const ValueKey('driver-home-brand-header')),
        findsNothing,
      );

      await tester.tap(find.byIcon(Icons.home_outlined));
      await tester.pumpAndSettle();

      expect(
        find.byKey(const ValueKey('driver-home-brand-header')),
        findsOneWidget,
      );
      expect(find.text('Accept Rides'), findsNothing);

      await tester.tap(find.byIcon(Icons.settings_outlined));
      await tester.pumpAndSettle();

      expect(find.byType(SettingsScreen), findsOneWidget);
      expect(find.byKey(const ValueKey('settings-header')), findsOneWidget);
      expect(
        find.byKey(const ValueKey('settings-content-sheet')),
        findsOneWidget,
      );
      expect(find.text('ACCOUNT'), findsOneWidget);
      expect(find.text('PREFERENCES'), findsOneWidget);
      await tester.scrollUntilVisible(
        find.text('SUPPORT & LEGAL'),
        200,
        scrollable: find.descendant(
          of: find.byType(SettingsScreen),
          matching: find.byType(Scrollable),
        ),
      );
      expect(find.text('SUPPORT & LEGAL'), findsOneWidget);
      expect(find.byIcon(Icons.home_outlined), findsOneWidget);
      expect(find.byIcon(Icons.call_received_rounded), findsOneWidget);
      expect(find.byIcon(Icons.settings), findsOneWidget);
      expect(find.text('Driver Alert Setup'), findsNothing);
    } finally {
      semantics.dispose();
    }
  });
}
