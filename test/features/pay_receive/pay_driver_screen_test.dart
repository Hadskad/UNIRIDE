import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:provider/provider.dart';
import 'package:uniride/features/pay-receive/pay_ride/pay_driver_screen.dart';
import 'package:uniride/services/student_qr_payment_service.dart';
import 'package:uniride/services/wallet_read_model_service.dart';

class _FakeStudentQrPaymentService extends StudentQrPaymentService {
  _FakeStudentQrPaymentService() : super(apiBaseUri: null);

  final payments = <({String driverId, int amountNaira, String pin})>[];

  @override
  Future<bool> isWalletPinSet() async => true;

  @override
  String createClientRequestId() => 'qrpay_student_123';

  @override
  Future<QrPaymentResult> payDriver({
    required String driverId,
    required int amountNaira,
    required String clientRequestId,
    required String pin,
  }) async {
    payments.add((driverId: driverId, amountNaira: amountNaira, pin: pin));
    return QrPaymentResult(
      txId: 'wtx_qr_123',
      amountNaira: amountNaira,
      driverAmountNaira: amountNaira - 20,
      commissionAmountNaira: 20,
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
  }) async {
    return payDriver(
      driverId: driverId,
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
    await tester.pump();
    await tester.tap(find.text('Pay Now'));
    await tester.pumpAndSettle();

    expect(find.text('Confirm Payment'), findsOneWidget);
    await tester.enterText(find.byType(TextField).last, '1234');
    await tester.tap(find.text('Pay Now').last);
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 350));

    expect(find.text('Payment successful'), findsOneWidget);
    expect(paymentService.payments, [
      (driverId: 'driver_1', amountNaira: 300, pin: '1234'),
    ]);
  });
}

