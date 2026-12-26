import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:provider/provider.dart';
import 'package:qr_flutter/qr_flutter.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:uniride/features/pay-receive/receive_payment/rider_receive_payment_screen.dart';
import 'package:uniride/services/driver_payment_qr_service.dart';
import 'package:uniride/services/local_storage.dart';
import 'package:uniride/services/wallet_read_model_service.dart';

class _FakeDriverPaymentQrService extends DriverPaymentQrService {
  _FakeDriverPaymentQrService({
    required super.storage,
    required this.lookupResult,
  }) : super(apiBaseUri: null);

  final DriverPaymentQrLookupResult lookupResult;

  @override
  Future<DriverPaymentQrLookupResult> lookupForCurrentDriver() async {
    return lookupResult;
  }

  @override
  Future<DriverPaymentQr> generateForCurrentDriver() async {
    throw const DriverPaymentQrServiceException(
      'Receiving payments is currently unavailable.',
      code: DriverPaymentQrService.disabledCode,
    );
  }
}

class _FakeWalletReadModelService extends WalletReadModelService {
  _FakeWalletReadModelService() : super();

  @override
  Stream<List<QrPaymentReadModel>> watchRecentReceivedQrPayments({
    int limit = 5,
  }) {
    return Stream.value(const <QrPaymentReadModel>[]);
  }
}

void main() {
  testWidgets('disabled driver QR profiles do not show the generate button', (
    tester,
  ) async {
    SharedPreferences.setMockInitialValues({});
    final storage = await LocalStorage.create();
    final service = _FakeDriverPaymentQrService(
      storage: storage,
      lookupResult: const DriverPaymentQrLookupResult.disabled(
        profile: DriverPaymentQr(
          driverId: 'driver_1',
          qrPayload: 'uniride://pay/code/a1b2c',
          paymentCode: 'a1b2c',
          displayName: 'Ada Driver',
          isActive: false,
          canReceivePayment: false,
        ),
        message: 'Receiving payments is currently unavailable.',
      ),
    );

    await tester.pumpWidget(
      MultiProvider(
        providers: [
          Provider<DriverPaymentQrService>.value(value: service),
          Provider<WalletReadModelService>.value(
            value: _FakeWalletReadModelService(),
          ),
        ],
        child: const MaterialApp(
          home: Scaffold(body: RiderReceivePaymentContent()),
        ),
      ),
    );
    await tester.pumpAndSettle();

    expect(
      find.text('Receiving payments is currently unavailable.'),
      findsOneWidget,
    );
    expect(find.text('Generate QR Code'), findsNothing);
  });

  testWidgets('ready driver QR shows the payment code under the QR', (
    tester,
  ) async {
    SharedPreferences.setMockInitialValues({});
    final storage = await LocalStorage.create();
    final service = _FakeDriverPaymentQrService(
      storage: storage,
      lookupResult: const DriverPaymentQrLookupResult.available(
        DriverPaymentQr(
          driverId: 'driver_1',
          qrPayload: 'uniride://pay/code/a1b2c',
          paymentCode: 'a1b2c',
          displayName: 'Ada Driver',
          isActive: true,
          canReceivePayment: true,
        ),
      ),
    );

    await tester.pumpWidget(
      MultiProvider(
        providers: [
          Provider<DriverPaymentQrService>.value(value: service),
          Provider<WalletReadModelService>.value(
            value: _FakeWalletReadModelService(),
          ),
        ],
        child: const MaterialApp(
          home: Scaffold(body: RiderReceivePaymentContent()),
        ),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.text('Payment code'), findsOneWidget);
    expect(find.text('a1b2c'), findsOneWidget);
    final qr = tester.widget<QrImageView>(find.byType(QrImageView));
    expect(qr.version, QrVersions.auto);
    expect(qr.errorCorrectionLevel, QrErrorCorrectLevel.M);
    expect(qr.errorStateBuilder, isNotNull);
  });
}
