import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:provider/provider.dart';
import 'package:uniride/features/pay-receive/pay_ride/pay_driver_screen.dart';
import 'package:uniride/services/student_qr_payment_service.dart';
import 'package:uniride/services/wallet_read_model_service.dart';

class _FakeStudentQrPaymentService extends StudentQrPaymentService {
  _FakeStudentQrPaymentService({
    this.hasActiveRide = false,
    this.cachedPinSet = true,
    this.pinStatusFuture,
    this.quoteHandler,
  }) : super(apiBaseUri: null);

  final bool hasActiveRide;
  final bool? cachedPinSet;
  final Future<bool>? pinStatusFuture;
  final Future<QrPaymentQuote> Function(String driverId, int amountNaira)?
  quoteHandler;
  int quoteRequestCount = 0;

  final payments = <({String driverId, int amountNaira, String pin})>[];

  @override
  bool? readCachedWalletPinSet() => cachedPinSet;

  @override
  Future<bool> isWalletPinSet() => pinStatusFuture ?? Future.value(true);

  @override
  String createClientRequestId() => 'qrpay_student_123';

  @override
  Future<QrPaymentQuote> fetchPayDriverQuote({
    required String driverId,
    required int amountNaira,
  }) async {
    quoteRequestCount++;
    final handler = quoteHandler;
    if (handler != null) return handler(driverId, amountNaira);
    return quoteFor(amountNaira);
  }

  QrPaymentQuote quoteFor(int amountNaira) {
    final serviceCharge = hasActiveRide ? 0 : 5;
    final commission = hasActiveRide ? 20 : 5;
    return QrPaymentQuote(
      amountNaira: amountNaira,
      driverAmountNaira: amountNaira - commission,
      commissionAmountNaira: commission,
      serviceChargeAmountNaira: serviceCharge,
      walletDebitAmountNaira: amountNaira + serviceCharge,
      totalPlatformFeeAmountNaira: commission + serviceCharge,
      hasActiveRide: hasActiveRide,
      quoteToken: 'signed_quote',
      expiresAtMs: DateTime.now()
          .add(const Duration(minutes: 5))
          .millisecondsSinceEpoch,
      currency: 'NGN',
      pricingPolicyVersion: 'qr_payment_v3',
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
    payments.add((driverId: driverId, amountNaira: amountNaira, pin: pin));
    return QrPaymentResult(
      txId: 'wtx_qr_123',
      amountNaira: amountNaira,
      driverAmountNaira: amountNaira - 5,
      commissionAmountNaira: 5,
      serviceChargeAmountNaira: 5,
      walletDebitAmountNaira: amountNaira + 5,
      walletBalanceNaira: 1200,
      currency: 'NGN',
      idempotent: false,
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
  testWidgets('PayDriverScreen validates amount and submits payment with PIN', (
    tester,
  ) async {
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
    expect(paymentService.quoteRequestCount, 1);
    expect(find.textContaining('Service charge:'), findsNothing);

    await tester.tap(find.text('Pay Now'));
    await tester.pumpAndSettle();

    expect(paymentService.quoteRequestCount, 1);
    expect(find.text('Confirm Payment'), findsOneWidget);
    expect(
      find.text(
        'Payment: ₦300\n'
        'Service charge: ₦5\n'
        'Total wallet debit: ₦305\n\n'
        'Pay Ada Driver?',
      ),
      findsOneWidget,
    );
    await tester.enterText(find.byType(TextField).last, '1234');
    await tester.tap(find.text('Pay Now').last);
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 350));

    expect(find.text('Payment successful'), findsOneWidget);
    expect(paymentService.payments, [
      (driverId: 'driver_1', amountNaira: 300, pin: '1234'),
    ]);
  });

  testWidgets(
    'PayDriverScreen shows active pricing on intent and reuses a valid quote',
    (tester) async {
      final paymentService = _FakeStudentQrPaymentService(hasActiveRide: true);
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

      await tester.pump(const Duration(seconds: 1));
      await tester.pumpAndSettle();

      expect(paymentService.quoteRequestCount, 1);
      expect(find.textContaining('Service charge:'), findsNothing);

      await tester.tap(find.text('Pay Now'));
      await tester.pumpAndSettle();

      expect(paymentService.quoteRequestCount, 1);
      expect(find.textContaining('Service charge: ₦0'), findsOneWidget);
      expect(find.textContaining('Total wallet debit: ₦300'), findsOneWidget);

      await tester.tap(find.text('Cancel'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Pay Now'));
      await tester.pumpAndSettle();

      expect(paymentService.quoteRequestCount, 1);
      expect(find.text('Confirm Payment'), findsOneWidget);

      await tester.tap(find.text('Cancel'));
      await tester.pumpAndSettle();
      await tester.enterText(find.byType(TextField).first, '301');
      await tester.tap(find.text('Pay Now'));
      await tester.pumpAndSettle();

      expect(paymentService.quoteRequestCount, 2);
      expect(find.textContaining('Payment: ₦301'), findsOneWidget);
    },
  );

  testWidgets('PayDriverScreen checks quoted debit before requesting PIN', (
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

    expect(paymentService.quoteRequestCount, 1);
    expect(find.text('Confirm Payment'), findsNothing);
    expect(
      find.text(
        'Insufficient wallet balance. The total debit is ₦305, including a ₦5 service charge.',
      ),
      findsOneWidget,
    );
  });

  testWidgets('Pay joins an in-flight prefetched quote', (tester) async {
    final quoteCompleter = Completer<QrPaymentQuote>();
    late _FakeStudentQrPaymentService paymentService;
    paymentService = _FakeStudentQrPaymentService(
      quoteHandler: (_, _) => quoteCompleter.future,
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
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();

    await tester.enterText(find.byType(TextField).first, '300');
    await tester.pump(const Duration(milliseconds: 500));
    expect(paymentService.quoteRequestCount, 1);

    await tester.tap(find.text('Pay Now'));
    await tester.pump();
    expect(paymentService.quoteRequestCount, 1);
    expect(find.text('Confirm Payment'), findsNothing);

    quoteCompleter.complete(paymentService.quoteFor(300));
    await tester.pumpAndSettle();

    expect(paymentService.quoteRequestCount, 1);
    expect(find.text('Confirm Payment'), findsOneWidget);
  });

  testWidgets('Pay retries after a silent quote prefetch failure', (
    tester,
  ) async {
    late _FakeStudentQrPaymentService paymentService;
    paymentService = _FakeStudentQrPaymentService(
      quoteHandler: (_, amountNaira) async {
        if (paymentService.quoteRequestCount == 1) {
          throw const StudentQrPaymentException('Unable to fetch quote.');
        }
        return paymentService.quoteFor(amountNaira);
      },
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
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();

    await tester.enterText(find.byType(TextField).first, '300');
    await tester.pump(const Duration(milliseconds: 500));
    await tester.pump();
    expect(paymentService.quoteRequestCount, 1);
    expect(find.text('Unable to fetch quote.'), findsNothing);

    await tester.tap(find.text('Pay Now'));
    await tester.pumpAndSettle();

    expect(paymentService.quoteRequestCount, 2);
    expect(find.text('Confirm Payment'), findsOneWidget);
  });

  testWidgets('cached PIN allows payment while server status refreshes', (
    tester,
  ) async {
    final pinStatusCompleter = Completer<bool>();
    final paymentService = _FakeStudentQrPaymentService(
      cachedPinSet: true,
      pinStatusFuture: pinStatusCompleter.future,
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

    await tester.pump(const Duration(milliseconds: 500));
    await tester.tap(find.text('Pay Now'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 100));

    expect(find.text('Confirm Payment'), findsOneWidget);
    expect(pinStatusCompleter.isCompleted, isFalse);

    pinStatusCompleter.complete(true);
    await tester.pump();
  });
}
