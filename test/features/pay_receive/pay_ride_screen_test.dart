import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:provider/provider.dart';
import 'package:uniride/features/pay-receive/pay_ride/pay_ride_screen.dart';
import 'package:uniride/services/student_qr_payment_service.dart';
import 'package:uniride/services/wallet_read_model_service.dart';

class _FakeStudentQrPaymentService extends StudentQrPaymentService {
  _FakeStudentQrPaymentService({
    this.profile,
    this.fetchError,
    this.resolveError,
  })
    : super(apiBaseUri: null);

  final DriverPaymentProfile? profile;
  final StudentQrPaymentException? fetchError;
  final StudentQrPaymentException? resolveError;
  int fetchCount = 0;
  int resolveCount = 0;
  String? lastFetchedDriverId;
  String? lastResolvedEntry;

  @override
  Future<DriverPaymentProfile> fetchDriverProfile(String driverId) async {
    fetchCount += 1;
    lastFetchedDriverId = driverId;
    if (fetchError != null) throw fetchError!;
    return profile!;
  }

  @override
  Future<DriverPaymentProfile> resolveDriverProfileEntry(String value) async {
    resolveCount += 1;
    lastResolvedEntry = value;
    if (resolveError != null) throw resolveError!;
    return profile!;
  }

  @override
  Future<bool> isWalletPinSet() async => true;

  @override
  Future<QrPaymentRecoveryResult?> recoverPendingQrPayment({
    String? driverId,
  }) async => null;
}

class _FakeWalletReadModelService extends WalletReadModelService {
  _FakeWalletReadModelService(this.walletStream) : super();

  final Stream<WalletBalanceReadModel> walletStream;

  @override
  Stream<WalletBalanceReadModel> watchCurrentUserWallet() => walletStream;
}

void main() {
  testWidgets(
    'PayRideScreen auto-starts assigned driver payment and preloads amount',
    (tester) async {
      final paymentService = _FakeStudentQrPaymentService(
        profile: const DriverPaymentProfile(
          driverId: 'driver_1',
          displayName: 'Ada Driver',
          canReceivePayment: true,
          vehicleLabel: 'Toyota Corolla',
          plateNumberLast4: '1234',
        ),
      );

      await tester.pumpWidget(
        MultiProvider(
          providers: [
            Provider<StudentQrPaymentService>.value(value: paymentService),
            Provider<WalletReadModelService>.value(
              value: _FakeWalletReadModelService(
                Stream.value(
                  WalletBalanceReadModel.fromMap(
                    userId: 'student_1',
                    exists: true,
                    data: const {'currency': 'NGN', 'availableBalance': 5000},
                  ),
                ),
              ),
            ),
          ],
          child: MaterialApp(
            home: PayRideScreen(
              walletBuilder: (_) => const SizedBox.shrink(),
              initialDriverId: 'driver_1',
              initialAmountNaira: 2400,
            ),
          ),
        ),
      );

      await tester.pumpAndSettle();

      expect(paymentService.fetchCount, 1);
      expect(paymentService.lastFetchedDriverId, 'driver_1');
      expect(find.text('Pay Driver'), findsOneWidget);
      expect(find.text('Ada Driver'), findsOneWidget);

      final editableText = tester.widget<EditableText>(
        find.byType(EditableText).first,
      );
      expect(editableText.controller.text, '2400');
    },
  );

  testWidgets(
    'PayRideScreen falls back to QR entry when assigned driver payment cannot be loaded',
    (tester) async {
      final paymentService = _FakeStudentQrPaymentService(
        fetchError: const StudentQrPaymentException(
          'Driver payment profile not found.',
          code: 'DRIVER_PROFILE_NOT_FOUND',
        ),
      );

      await tester.pumpWidget(
        MultiProvider(
          providers: [
            Provider<StudentQrPaymentService>.value(value: paymentService),
            Provider<WalletReadModelService>.value(
              value: _FakeWalletReadModelService(
                const Stream<WalletBalanceReadModel>.empty(),
              ),
            ),
          ],
          child: MaterialApp(
            home: PayRideScreen(
              walletBuilder: (_) => const SizedBox.shrink(),
              initialDriverId: 'driver_1',
              initialAmountNaira: 2400,
            ),
          ),
        ),
      );

      await tester.pumpAndSettle();

      expect(paymentService.fetchCount, 1);
      expect(find.text('Pay Driver'), findsNothing);
      expect(find.text('Pay with QR Code'), findsOneWidget);
      expect(find.text('Enter Payment Code'), findsOneWidget);
      expect(
        find.text(
          'Couldn\'t get the assigned driver payment details. Try again or use the driver QR code or payment code instead.',
        ),
        findsOneWidget,
      );
      expect(find.text('Try Assigned Driver Again'), findsOneWidget);

      await tester.tap(find.text('Try Assigned Driver Again'));
      await tester.pumpAndSettle();

      expect(paymentService.fetchCount, 2);
    },
  );

  testWidgets('PayRideScreen manual payment code reuses the normal payment flow', (
    tester,
  ) async {
    final paymentService = _FakeStudentQrPaymentService(
      profile: const DriverPaymentProfile(
        driverId: 'driver_1',
        displayName: 'Ada Driver',
        paymentCode: 'a1b2c',
        canReceivePayment: true,
      ),
    );

    await tester.pumpWidget(
      MultiProvider(
        providers: [
          Provider<StudentQrPaymentService>.value(value: paymentService),
          Provider<WalletReadModelService>.value(
            value: _FakeWalletReadModelService(
              const Stream<WalletBalanceReadModel>.empty(),
            ),
          ),
        ],
        child: MaterialApp(
          home: PayRideScreen(walletBuilder: (_) => const SizedBox.shrink()),
        ),
      ),
    );

    await tester.pumpAndSettle();
    await tester.tap(find.text('Enter Payment Code'));
    await tester.pumpAndSettle();

    await tester.enterText(find.byType(TextField), 'A1B2C');
    await tester.tap(find.text('Continue'));
    await tester.pumpAndSettle();

    expect(paymentService.resolveCount, 1);
    expect(paymentService.lastResolvedEntry, 'a1b2c');
    expect(find.text('Pay Driver'), findsOneWidget);
    expect(find.text('Ada Driver'), findsOneWidget);
  });
}
