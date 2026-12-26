import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:provider/provider.dart';
import 'package:uniride/features/pay-receive/scan_to_pay/pay_driver_screen.dart';
import 'package:uniride/services/student_qr_payment_service.dart';
import 'package:uniride/services/wallet_read_model_service.dart';

class _FakeStudentQrPaymentService extends StudentQrPaymentService {
  _FakeStudentQrPaymentService({
    this.cachedPinSet = true,
    this.payDriverError,
    this.recoveryResult,
    this.cancelResult,
  }) : super(apiBaseUri: null);

  final bool? cachedPinSet;
  final StudentQrPaymentException? payDriverError;
  final QrPaymentRecoveryResult? recoveryResult;
  final QrPaymentRecoveryResult? cancelResult;
  String? cancelledRequestId;
  int pinStatusRequestCount = 0;
  int payDriverRequestCount = 0;
  final setupPins = <String>[];

  final payments =
      <({QrPaymentRecipient recipient, int amountNaira, String pin})>[];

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
  Future<QrPaymentRecoveryResult?> recoverPendingQrPayment({
    QrPaymentRecipient? recipient,
  }) async => recoveryResult;

  @override
  Future<QrPaymentRecoveryResult?> cancelPendingQrPayment(
    String clientRequestId,
  ) async {
    cancelledRequestId = clientRequestId;
    return cancelResult;
  }

  @override
  String createClientRequestId() => 'qrpay_student_123';

  @override
  Future<QrPaymentResult> payDriver({
    required QrPaymentRecipient recipient,
    required int amountNaira,
    required String clientRequestId,
    required String pin,
  }) async {
    final error = payDriverError;
    if (error != null && payDriverRequestCount == 0) {
      payDriverRequestCount++;
      throw error;
    }
    payDriverRequestCount++;
    payments.add((recipient: recipient, amountNaira: amountNaira, pin: pin));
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
      driverId: 'driver_1',
      driverDisplayName: 'Server Ada',
      pricingPolicyVersion: 'qr_payment_v4',
    );
  }

  @override
  Future<QrPaymentResult> payDriverWithRecovery({
    required QrPaymentRecipient recipient,
    required int amountNaira,
    required String pin,
    String? retryRequestId,
  }) async {
    return payDriver(
      recipient: recipient,
      amountNaira: amountNaira,
      clientRequestId: createClientRequestId(),
      pin: pin,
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
          child: MaterialApp(
            home: PayDriverScreen(
              recipient: QrPaymentRecipient.paymentCode('a1b2c'),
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

      expect(find.byIcon(Icons.person_rounded), findsOneWidget);
      expect(find.text('Ada Driver'), findsNothing);
      await tester.enterText(find.byType(TextField).first, '300');
      await tester.pump(const Duration(seconds: 1));
      expect(paymentService.pinStatusRequestCount, 0);
      expect(find.textContaining('Service charge:'), findsNothing);

      await tester.tap(find.text('Pay Now'));
      await tester.pumpAndSettle();

      expect(paymentService.pinStatusRequestCount, 0);
      expect(find.text('Confirm Payment'), findsOneWidget);
      expect(
        find.text(
          'Payment: ${formatNaira(300)}\n'
          'Service charge: ${formatNaira(10)}\n'
          'Total wallet debit: ${formatNaira(310)}',
        ),
        findsOneWidget,
      );
      await tester.enterText(find.byType(TextField).last, '1234');
      await tester.tap(find.text('Pay Now').last);
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 350));

      expect(find.text('Payment Successful'), findsOneWidget);
      expect(find.text('Server Ada'), findsOneWidget);
      expect(paymentService.payments, hasLength(1));
      expect(paymentService.payments.single.recipient.value, 'a1b2c');
      expect(paymentService.payments.single.amountNaira, 300);
      expect(paymentService.payments.single.pin, '1234');
    },
  );

  testWidgets(
    'pending stays unresolved until the server confirms cancellation',
    (tester) async {
      final recipient = QrPaymentRecipient.driverId('driver_1');
      final attempt = PendingQrPaymentAttempt(
        clientRequestId: 'qrpay_student_123',
        recipient: recipient,
        amountNaira: 300,
        createdAtMs: 1000,
        updatedAtMs: 1000,
        requestSentAtMs: 1000,
        serviceChargeAmountNaira: 10,
        walletDebitAmountNaira: 310,
      );
      final service = _FakeStudentQrPaymentService(
        recoveryResult: QrPaymentRecoveryResult(
          attempt: attempt,
          status: 'pending',
        ),
        cancelResult: QrPaymentRecoveryResult(
          attempt: attempt,
          status: 'not_completed',
          reasonCode: 'PAYMENT_CANCELLED',
        ),
      );
      await tester.pumpWidget(
        MultiProvider(
          providers: [
            Provider<StudentQrPaymentService>.value(value: service),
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
          child: MaterialApp(home: PayDriverScreen(recipient: recipient)),
        ),
      );
      await tester.pumpAndSettle();
      expect(find.textContaining('is still being checked'), findsOneWidget);
      expect(find.textContaining('did not go through'), findsNothing);
      await tester.ensureVisible(find.text('Cancel if unpaid'));
      await tester.tap(find.text('Cancel if unpaid'));
      await tester.pumpAndSettle();
      expect(service.cancelledRequestId, attempt.clientRequestId);
      expect(find.textContaining('was cancelled'), findsOneWidget);
      expect(find.text('Cancel if unpaid'), findsNothing);
    },
  );

  testWidgets('recovery feedback is ignored for another Driver', (
    tester,
  ) async {
    final otherAttempt = PendingQrPaymentAttempt(
      clientRequestId: 'qrpay_other_driver_123',
      recipient: QrPaymentRecipient.driverId('driver_2'),
      amountNaira: 300,
      createdAtMs: 1000,
      updatedAtMs: 1000,
      requestSentAtMs: 1000,
    );
    final service = _FakeStudentQrPaymentService(
      recoveryResult: QrPaymentRecoveryResult(
        attempt: otherAttempt,
        status: 'not_completed',
        reasonCode: 'INSUFFICIENT_BALANCE',
      ),
    );

    await tester.pumpWidget(
      MultiProvider(
        providers: [
          Provider<StudentQrPaymentService>.value(value: service),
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
        child: MaterialApp(
          home: PayDriverScreen(
            recipient: QrPaymentRecipient.driverId('driver_1'),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.textContaining('previous payment'), findsNothing);
    expect(find.textContaining('insufficient'), findsNothing);
  });

  testWidgets(
    'a stale low balance allows the API to decide whether payment can proceed',
    (tester) async {
      final service = _FakeStudentQrPaymentService(
        payDriverError: const StudentQrPaymentException(
          'Insufficient wallet balance.',
          code: 'INSUFFICIENT_BALANCE',
        ),
      );
      await tester.pumpWidget(
        MultiProvider(
          providers: [
            Provider<StudentQrPaymentService>.value(value: service),
            Provider<WalletReadModelService>.value(
              value: _FakeWalletReadModelService(
                Stream.value(
                  WalletBalanceReadModel.fromMap(
                    userId: 'student_1',
                    exists: true,
                    isFromCache: true,
                    data: const {'currency': 'NGN', 'availableBalance': 100},
                  ),
                ),
              ),
            ),
          ],
          child: MaterialApp(
            home: PayDriverScreen(
              recipient: QrPaymentRecipient.paymentCode('a1b2c'),
              initialAmountNaira: 300,
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();
      expect(find.text('Last known wallet balance'), findsOneWidget);
      await tester.ensureVisible(find.text('Pay Now'));
      await tester.tap(find.text('Pay Now'));
      await tester.pumpAndSettle();
      await tester.enterText(find.byType(TextField).last, '1234');
      await tester.tap(find.text('Pay Now').last);
      await tester.pumpAndSettle();
      expect(service.payDriverRequestCount, 1);
      expect(find.text('Insufficient wallet balance.'), findsOneWidget);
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
        child: MaterialApp(
          home: PayDriverScreen(
            recipient: QrPaymentRecipient.driverId('driver_1'),
            previewProfile: const DriverPaymentProfile(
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
    expect(find.text('Confirm Payment'), findsNothing);
    expect(
      find.text(
        'Insufficient balance to cover service charge. The total debit is ${formatNaira(310)}, including a ${formatNaira(10)} service charge.',
      ),
      findsOneWidget,
    );
  });

  testWidgets('recovered success shows the server-returned driver name', (
    tester,
  ) async {
    final recipient = QrPaymentRecipient.paymentCode('a1b2c');
    final paymentService = _FakeStudentQrPaymentService(
      recoveryResult: QrPaymentRecoveryResult(
        attempt: PendingQrPaymentAttempt(
          clientRequestId: 'qrpay_student_123',
          recipient: recipient,
          amountNaira: 300,
          createdAtMs: 1000,
          updatedAtMs: 1000,
          requestSentAtMs: 1000,
        ),
        status: 'successful',
        payment: const QrPaymentResult(
          txId: 'wtx_qr_123',
          amountNaira: 300,
          driverAmountNaira: 300,
          commissionAmountNaira: 0,
          serviceChargeAmountNaira: 10,
          walletDebitAmountNaira: 310,
          walletBalanceNaira: 1200,
          currency: 'NGN',
          idempotent: true,
          driverId: 'driver_1',
          driverDisplayName: 'Recovered Ada',
        ),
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
        child: MaterialApp(home: PayDriverScreen(recipient: recipient)),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.text('Payment Successful'), findsOneWidget);
    expect(find.text('Recovered Ada'), findsOneWidget);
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
        child: MaterialApp(
          home: PayDriverScreen(
            recipient: QrPaymentRecipient.driverId('driver_1'),
            previewProfile: const DriverPaymentProfile(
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
        child: MaterialApp(
          home: PayDriverScreen(
            recipient: QrPaymentRecipient.driverId('driver_1'),
            previewProfile: const DriverPaymentProfile(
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
        child: MaterialApp(
          home: PayDriverScreen(
            recipient: QrPaymentRecipient.driverId('driver_1'),
            previewProfile: const DriverPaymentProfile(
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
