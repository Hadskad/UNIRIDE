import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:provider/provider.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'package:uniride/features/rider/rider_home.dart';
import 'package:uniride/features/pay-receive/receive_payment/rider_receive_payment_screen.dart';
import 'package:uniride/features/settings/settings_screen.dart';
import 'package:uniride/features/wallet/rider_wallet_screen.dart';
import 'package:uniride/screens/driver_home_screen.dart';
import 'package:uniride/services/account_service.dart';
import 'package:uniride/services/connectivity_service.dart';
import 'package:uniride/services/driver_location_service.dart';
import 'package:uniride/services/driver_offers_polling_service.dart';
import 'package:uniride/services/driver_offers_realtime_service.dart';
import 'package:uniride/services/driver_payment_qr_service.dart';
import 'package:uniride/services/driver_request_service.dart';
import 'package:uniride/services/local_notification_service.dart';
import 'package:uniride/services/local_storage.dart';
import 'package:uniride/services/notification_settings_service.dart';
import 'package:uniride/services/ride_session_service.dart';
import 'package:uniride/services/student_qr_payment_service.dart';
import 'package:uniride/services/supabase_client_service.dart';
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

  testWidgets('driver shell maps Home to wallet and Rides to ride actions', (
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
      final rideSessionService = RideSessionService(storage: storage);
      final pollingService = DriverOffersPollingService(
        controller: controller,
        driverLocationService: DriverLocationService(
          apiBaseUri: null,
          storage: storage,
        ),
        driverRequestService: DriverRequestService(apiBaseUri: null),
        rideSessionService: rideSessionService,
      );
      final realtimeService = DriverOffersRealtimeService(
        supabase: SupabaseClientService.fromEnvironment(),
        authBridge: null,
        controller: controller,
        rideSessionService: rideSessionService,
        fallbackPollingService: pollingService,
        connectivity: connectivity,
      );

      addTearDown(realtimeService.dispose);
      addTearDown(pollingService.dispose);
      addTearDown(rideSessionService.dispose);
      addTearDown(controller.dispose);
      addTearDown(connectivity.dispose);

      await tester.pumpWidget(
        MultiProvider(
          providers: [
            ChangeNotifierProvider<AppController>.value(value: controller),
            Provider<AccountService>(
              create: (_) => AccountService(apiBaseUri: null),
            ),
            ChangeNotifierProvider<DriverOffersRealtimeService>.value(
              value: realtimeService,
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

      expect(find.bySemanticsLabel('Wallet'), findsNothing);
      expect(find.bySemanticsLabel('Rides'), findsOneWidget);
      expect(find.text('My Wallet'), findsOneWidget);
      expect(find.text('Accept Rides'), findsNothing);
      expect(find.byType(RiderWalletContent), findsOneWidget);
      expect(find.byType(RiderReceivePaymentContent), findsNothing);
      expect(find.byType(DriverHomeScreen), findsNothing);
      expect(find.byType(SettingsScreen), findsNothing);

      await tester.tap(find.bySemanticsLabel('Rides'));
      await tester.pumpAndSettle();

      expect(find.text('Accept Rides'), findsOneWidget);
      expect(find.text('Accepted Rides'), findsOneWidget);
      expect(find.text('My Wallet'), findsNothing);

      await tester.tap(find.bySemanticsLabel('Home'));
      await tester.pumpAndSettle();

      expect(find.text('My Wallet'), findsOneWidget);
      expect(find.text('Accept Rides'), findsNothing);
    } finally {
      semantics.dispose();
    }
  });
}
