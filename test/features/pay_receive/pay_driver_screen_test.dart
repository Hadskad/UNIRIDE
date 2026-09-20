import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:provider/provider.dart';
import 'package:uniride/features/pay-receive/pay_ride/pay_driver_screen.dart';
import 'package:uniride/services/student_qr_payment_service.dart';
import 'package:uniride/services/wallet_read_model_service.dart';

class _FakeStudentQrPaymentService extends StudentQrPaymentService {
  _FakeStudentQrPaymentService({this.cachedPinSet = true, this.payDriverError})
    : super(apiBaseUri: null);

  final bool? cachedPinSet;
  final StudentQrPaymentException? payDriverError;
  int quoteRequestCount = 0;
  int pinStatusRequestCount = 0;
  int payDriverRequestCount = 0;
  final setupPins = <String>[];

  final payments =
      <
        ({
          String driverId,
          int amountNaira,
          String pin,
          String? pricingQuoteToken,
        })
      >[];

  @override
  bool? readCachedWalletPinSet() => cachedPinSet;

  @override
  Future<bool> isWalletPinSet() async {
    pinStatusRequestCount++;
    throw const StudentQrPaymentException(
      'Unexpected wallet PIN status request.',
    );
  }

  @override
  Future<void> setupWalletPin(String pin) async {
    setupPins.add(pin);
  }

  @override
  String createClientRequestId() => 'qrpay_student_123';

  @override
  Future<QrPaymentQuote> fetchPayDriverQuote({
    required String driverId,
    required int amountNaira,
  }) async {
    quoteRequestCount++;
    throw const StudentQrPaymentException(
      'Unexpected payment pricing request.',
    );
  }

  @override
  Future<QrPaymentResult> payDriver({
    required String driverId,
    required int amountNaira,
    required String clientRequestId,
    required String pin,
    String? pricingQuoteToken,
  }) async {
    final error = payDriverError;
    if (error != null && payDriverRequestCount == 0) {
      payDriverRequestCount++;
      throw error;
    }
    payDriverRequestCount++;
    payments.add((
      driverId: driverId,
      amountNaira: amountNaira,
      pin: pin,
      pricingQuoteToken: pricingQuoteToken,
    ));
    return QrPaymentResult(
      txId: 'wtx_qr_123',
      amountNaira: amountNaira,
      driverAmountNaira: amountNaira,
      commissionAmountNaira: 0,
      serviceChargeAmountNaira: 10,
      walletDebitAmountNaira: amountNaira + 10,
      walletBalanceNaira: 1200,
      currency: 'NGN',
      idempotent: false,
      hasActiveRide: false,
      pricingPolicyVersion: 'qr_payment_v4',
    );
  }

  @override
  Future<QrPaymentResult> payDriverWithRecovery({
    required String driverId,
    required int amountNaira,
    required String pin,
    QrPaymentQuote? quote,
  }) async {
    return payDriver(
      driverId: driverId,
      amountNaira: amountNaira,
      clientRequestId: createClientRequestId(),
      pin: pin,
      pricingQuoteToken: quote?.quoteToken,
    );
  }
}

class _FakeWalletReadModelService extends WalletReadModelService {
  _FakeWalletReadModelService(this.walletStream) : super();

  final Stream<WalletBalanceReadModel> walletStream;

  @override
  Stream<WalletBalanceReadModel> watchCurrentUserWallet() => walletStream;
}

void main() {
  testWidgets(
    'PayDriverScreen validates amount and submits tokenless payment',
    (tester) async {
      final paymentService = _FakeStudentQrPaymentService();
      final walletController = StreamController<WalletBalanceReadModel>();
      addTearDown(walletController.close);

      await tester.pumpWidget(
        MultiProvider(
          providers: [
            Provider<StudentQrPaymentService>.value(value: paymentService),
            Provider<WalletReadModelService>.value(
              value: _FakeWalletReadModelService(walletController.stream),
            ),
          ],
          child: const MaterialApp(
            home: PayDriverScreen(
              driverProfile: DriverPaymentProfile(
                driverId: 'driver_1',
                displayName: 'Ada Driver',
                canReceivePayment: true,
                vehicleLabel: 'Toyota Corolla',
                plateNumberLast4: '1234',
              ),
            ),
          ),
        ),
      );

      walletController.add(
        WalletBalanceReadModel.fromMap(
          userId: 'student_1',
          exists: true,
          data: const {'currency': 'NGN', 'availableBalance': 1500},
        ),
      );
      await tester.pumpAndSettle();

      await tester.enterText(find.byType(TextField).first, '300');
      await tester.pump(const Duration(seconds: 1));
      expect(paymentService.quoteRequestCount, 0);
      expect(paymentService.pinStatusRequestCount, 0);
      expect(find.textContaining('Service charge:'), findsNothing);

      await tester.tap(find.text('Pay Now'));
      await tester.pumpAndSettle();

      expect(paymentService.quoteRequestCount, 0);
      expect(paymentService.pinStatusRequestCount, 0);
      expect(find.text('Confirm Payment'), findsOneWidget);
      expect(
        find.text(
          'Payment: ${formatNaira(300)}\n'
          'Service charge: ${formatNaira(10)}\n'
          'Total wallet debit: ${formatNaira(310)}\n\n'
          '',
        ),
        findsOneWidget,
      );
      await tester.enterText(find.byType(TextField).last, '1234');
      await tester.tap(find.text('Pay Now').last);
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 350));

      expect(find.text('Payment Successful'), findsOneWidget);
      expect(paymentService.payments, [
        (
          driverId: 'driver_1',
          amountNaira: 300,
          pin: '1234',
          pricingQuoteToken: null,
        ),
      ]);
    },
  );

  testWidgets('PayDriverScreen uses fixed service charge before PIN prompt', (
    tester,
  ) async {
    final paymentService = _FakeStudentQrPaymentService();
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
                  data: const {'currency': 'NGN', 'availableBalance': 300},
                ),
              ),
            ),
          ),
        ],
        child: const MaterialApp(
          home: PayDriverScreen(
            driverProfile: DriverPaymentProfile(
              driverId: 'driver_1',
              displayName: 'Ada Driver',
              canReceivePayment: true,
            ),
            initialAmountNaira: 300,
          ),
        ),
      ),
    );

    await tester.pumpAndSettle();
    await tester.tap(find.text('Pay Now'));
    await tester.pumpAndSettle();

    expect(paymentService.quoteRequestCount, 0);
    expect(paymentService.pinStatusRequestCount, 0);
    expect(find.text('Confirm Payment'), findsNothing);
    expect(
      find.text(
        'Insufficient wallet balance. The total debit is ${formatNaira(310)}, including a ${formatNaira(10)} service charge.',
      ),
      findsOneWidget,
    );
  });

  testWidgets('unknown PIN state goes straight to payment confirmation', (
    tester,
  ) async {
    final paymentService = _FakeStudentQrPaymentService(cachedPinSet: null);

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
                  data: const {'currency': 'NGN', 'availableBalance': 1500},
                ),
              ),
            ),
          ),
        ],
        child: const MaterialApp(
          home: PayDriverScreen(
            driverProfile: DriverPaymentProfile(
              driverId: 'driver_1',
              displayName: 'Ada Driver',
              canReceivePayment: true,
            ),
            initialAmountNaira: 300,
          ),
        ),
      ),
    );

    await tester.pump(const Duration(milliseconds: 500));
    await tester.tap(find.text('Pay Now'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 100));

    expect(paymentService.quoteRequestCount, 0);
    expect(paymentService.pinStatusRequestCount, 0);
    expect(find.text('Confirm Payment'), findsOneWidget);
  });

  testWidgets('cached missing PIN prompts setup without status check', (
    tester,
  ) async {
    final paymentService = _FakeStudentQrPaymentService(cachedPinSet: false);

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
                  data: const {'currency': 'NGN', 'availableBalance': 1500},
                ),
              ),
            ),
          ),
        ],
        child: const MaterialApp(
          home: PayDriverScreen(
            driverProfile: DriverPaymentProfile(
              driverId: 'driver_1',
              displayName: 'Ada Driver',
              canReceivePayment: true,
            ),
            initialAmountNaira: 300,
          ),
        ),
      ),
    );

    await tester.pumpAndSettle();
    await tester.tap(find.text('Pay Now'));
    await tester.pumpAndSettle();

    expect(paymentService.pinStatusRequestCount, 0);
    expect(find.text('Set Wallet PIN'), findsOneWidget);

    await tester.enterText(find.byType(TextField).last, '2468');
    await tester.tap(find.text('Set PIN'));
    await tester.pumpAndSettle();

    expect(paymentService.setupPins, ['2468']);
    expect(find.text('Confirm Payment'), findsOneWidget);
  });

  testWidgets('server missing PIN response prompts setup only after payment', (
    tester,
  ) async {
    final paymentService = _FakeStudentQrPaymentService(
      cachedPinSet: null,
      payDriverError: const StudentQrPaymentException(
        'Wallet PIN is not set.',
        code: 'WALLET_PIN_NOT_SET',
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
                  data: const {'currency': 'NGN', 'availableBalance': 1500},
                ),
              ),
            ),
          ),
        ],
        child: const MaterialApp(
          home: PayDriverScreen(
            driverProfile: DriverPaymentProfile(
              driverId: 'driver_1',
              displayName: 'Ada Driver',
              canReceivePayment: true,
            ),
            initialAmountNaira: 300,
          ),
        ),
      ),
    );

    await tester.pumpAndSettle();
    await tester.tap(find.text('Pay Now'));
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextField).last, '1234');
    await tester.tap(find.text('Pay Now').last);
    await tester.pumpAndSettle();

    expect(paymentService.pinStatusRequestCount, 0);
    expect(paymentService.payDriverRequestCount, 1);
    expect(find.text('Set Wallet PIN'), findsOneWidget);

    await tester.enterText(find.byType(TextField).last, '2468');
    await tester.tap(find.text('Set PIN'));
    await tester.pumpAndSettle();

    expect(paymentService.setupPins, ['2468']);
    expect(
      find.text('Wallet PIN set. Tap Pay Now to confirm payment.'),
      findsOneWidget,
    );
  });
}
