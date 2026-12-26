import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:provider/provider.dart';
import 'package:uniride/app/app_startup_coordinator.dart';
import 'package:uniride/features/pay-receive/scan_to_pay/pay_driver_screen.dart';
import 'package:uniride/features/pay-receive/scan_to_pay/scan_to_pay_screen.dart';
import 'package:uniride/services/google_code_scanner_service.dart';
import 'package:uniride/services/student_qr_payment_service.dart';
import 'package:uniride/services/wallet_read_model_service.dart';

class _FakeStudentQrPaymentService extends StudentQrPaymentService {
  _FakeStudentQrPaymentService({
    this.profile,
    this.fetchError,
    this.resolveError,
  }) : super(apiBaseUri: null);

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
  QrPaymentRecipient parsePaymentRecipientEntry(String value) {
    resolveCount += 1;
    lastResolvedEntry = value;
    if (resolveError != null) throw resolveError!;
    return super.parsePaymentRecipientEntry(value);
  }

  @override
  Future<bool> isWalletPinSet() async => true;

  @override
  Future<QrPaymentRecoveryResult?> recoverPendingQrPayment({
    QrPaymentRecipient? recipient,
  }) async => null;
}

class _FakeWalletReadModelService extends WalletReadModelService {
  _FakeWalletReadModelService(this.walletStream) : super();

  final Stream<WalletBalanceReadModel> walletStream;

  @override
  Stream<WalletBalanceReadModel> watchCurrentUserWallet() => walletStream;
}

class _FakeGoogleCodeScannerGateway implements GoogleCodeScannerGateway {
  _FakeGoogleCodeScannerGateway({
    required List<Object?> scanResults,
    List<Object?> prepareResults = const [],
    this.repairResult = false,
  }) : _scanResults = List<Object?>.of(scanResults),
       _prepareResults = List<Object?>.of(prepareResults);

  final List<Object?> _scanResults;
  final List<Object?> _prepareResults;
  final bool repairResult;
  int prepareCount = 0;
  int scanCount = 0;
  int repairCount = 0;

  @override
  Future<void> prepareScanner() async {
    prepareCount += 1;
    if (_prepareResults.isEmpty) return;
    final result = _prepareResults.removeAt(0);
    if (result != null) throw result;
  }

  @override
  Future<String?> scanQrCode() async {
    scanCount += 1;
    final result = _scanResults.removeAt(0);
    if (result is Object && result is! String) throw result;
    return result as String?;
  }

  @override
  Future<bool> makePlayServicesAvailable() async {
    repairCount += 1;
    return repairResult;
  }
}

void main() {
  testWidgets('only the visible Scan to Pay tab holds payment priority', (
    tester,
  ) async {
    final startup = AppStartupCoordinator(now: tester.binding.clock.now);
    addTearDown(startup.dispose);
    startup.setSession('student');
    Widget app(bool active) =>
        ChangeNotifierProvider<AppStartupCoordinator>.value(
          value: startup,
          child: MaterialApp(
            home: ScanToPayScreen(
              isActive: active,
              walletBuilder: (_) => const SizedBox.shrink(),
            ),
          ),
        );
    await tester.pumpWidget(app(false));
    expect(startup.paymentActive, isFalse);
    await tester.pumpWidget(app(true));
    expect(startup.paymentActive, isTrue);
    startup.setForeground(false);
    expect(startup.paymentActive, isTrue);
    await tester.pumpWidget(app(false));
    expect(startup.paymentActive, isFalse);
    await tester.pumpWidget(app(true));
    await tester.pumpWidget(const SizedBox.shrink());
    expect(startup.paymentActive, isFalse);
  });

  testWidgets(
    'ScanToPayScreen auto-starts assigned driver payment and preloads amount',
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
            home: ScanToPayScreen(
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
      expect(
        tester
            .widget<PayDriverScreen>(find.byType(PayDriverScreen))
            .previewProfile!
            .displayName,
        'Ada Driver',
      );

      final editableText = tester.widget<EditableText>(
        find.byType(EditableText).first,
      );
      expect(editableText.controller.text, '2400');
    },
  );

  testWidgets(
    'ScanToPayScreen falls back to QR entry when assigned driver payment cannot be loaded',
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
            home: ScanToPayScreen(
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
      expect(find.text('Enter Payment Code'), findsNothing);
      expect(
        find.text(
          'Couldn\'t get the assigned driver payment details. Try again or scan the driver QR code instead.',
        ),
        findsOneWidget,
      );
      expect(find.text('Try Assigned Driver Again'), findsOneWidget);

      await tester.tap(find.text('Try Assigned Driver Again'));
      await tester.pumpAndSettle();

      expect(paymentService.fetchCount, 2);
    },
  );

  testWidgets(
    'ScanToPayScreen primary surface is QR-only on a compact viewport',
    (tester) async {
      tester.view.physicalSize = const Size(320, 640);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);

      final paymentService = _FakeStudentQrPaymentService();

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
            home: ScanToPayScreen(
              walletBuilder: (_) => const SizedBox.shrink(),
            ),
          ),
        ),
      );

      await tester.pumpAndSettle();

      expect(tester.takeException(), isNull);
      expect(find.text('Enter Payment Code'), findsNothing);
      expect(find.text('Pay with QR Code'), findsOneWidget);
      expect(
        find.byKey(const ValueKey('scan-to-pay-brand-header')),
        findsOneWidget,
      );
      expect(
        find.byKey(const ValueKey('scan-to-pay-qr-action')),
        findsOneWidget,
      );
      expect(paymentService.resolveCount, 0);
    },
  );

  for (final (payload, recipientField, recipientValue) in [
    ('uniride://pay/code/a1b2c', 'paymentCode', 'a1b2c'),
    ('uniride://pay/driver/driver_1', 'driverId', 'driver_1'),
  ]) {
    testWidgets('scanned $recipientField makes only the payment API call', (
      tester,
    ) async {
      FlutterSecureStorage.setMockInitialValues({});
      final requests = <http.Request>[];
      final service = StudentQrPaymentService(
        apiBaseUri: Uri.parse('https://example.test'),
        currentUidProvider: () => 'student_1',
        idTokenProvider: () async => 'test-token',
        httpClient: MockClient((request) async {
          requests.add(request);
          return http.Response(
            jsonEncode({
              'success': true,
              'txId': 'payment_1',
              'driverId': 'driver_1',
              'driverDisplayName': 'Ada Driver',
              'amount': 300,
              'driverAmount': 300,
              'commissionAmount': 0,
              'serviceChargeAmount': 10,
              'walletDebitAmount': 310,
              'walletBalance': 1200,
              'currency': 'NGN',
            }),
            200,
          );
        }),
      );
      addTearDown(service.dispose);
      final scanner = _FakeGoogleCodeScannerGateway(scanResults: [payload]);

      await tester.pumpWidget(
        MultiProvider(
          providers: [
            Provider<StudentQrPaymentService>.value(value: service),
            Provider<WalletReadModelService>.value(
              value: _FakeWalletReadModelService(const Stream.empty()),
            ),
          ],
          child: MaterialApp(
            home: ScanToPayScreen(
              walletBuilder: (_) => const SizedBox.shrink(),
              googleCodeScannerGateway: scanner,
            ),
          ),
        ),
      );

      await tester.tap(find.text('Pay with QR Code'));
      await tester.pumpAndSettle();
      expect(scanner.scanCount, 1);
      expect(find.text('Pay Driver'), findsOneWidget);
      expect(requests, isEmpty);

      await tester.enterText(find.byType(TextField), '300');
      await tester.pumpAndSettle();
      await tester.ensureVisible(find.text('Pay Now'));
      await tester.tap(find.text('Pay Now'));
      await tester.pumpAndSettle();
      expect(find.text('Confirm Payment'), findsOneWidget);
      expect(requests, isEmpty);

      await tester.enterText(find.byType(TextField).last, '1234');
      await tester.tap(find.text('Pay Now').last);
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 350));

      final request = requests.single;
      expect(request.method, 'POST');
      expect(request.url.path, '/wallet/pay-driver');
      final input = jsonDecode(request.body) as Map<String, dynamic>;
      final otherRecipientField = recipientField == 'paymentCode'
          ? 'driverId'
          : 'paymentCode';
      expect(input[recipientField], recipientValue);
      expect(input.containsKey(otherRecipientField), isFalse);
      expect(find.text('Payment Successful'), findsOneWidget);
    });
  }

  testWidgets('Android Google scanner cancellation stays on Pay', (
    tester,
  ) async {
    final scanner = _FakeGoogleCodeScannerGateway(scanResults: const [null]);
    final paymentService = _FakeStudentQrPaymentService();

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
          home: ScanToPayScreen(
            walletBuilder: (_) => const SizedBox.shrink(),
            googleCodeScannerGateway: scanner,
          ),
        ),
      ),
    );

    await tester.tap(find.text('Pay with QR Code'));
    await tester.pumpAndSettle();

    expect(scanner.scanCount, 1);
    expect(paymentService.resolveCount, 0);
    expect(find.text('Google scanner unavailable'), findsNothing);
    expect(find.text('Pay with QR Code'), findsOneWidget);
  });

  testWidgets('Android Google scan surfaces payment resolution errors', (
    tester,
  ) async {
    final scanner = _FakeGoogleCodeScannerGateway(scanResults: const ['a1b2c']);
    final paymentService = _FakeStudentQrPaymentService(
      resolveError: const StudentQrPaymentException(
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
          home: ScanToPayScreen(
            walletBuilder: (_) => const SizedBox.shrink(),
            googleCodeScannerGateway: scanner,
          ),
        ),
      ),
    );

    await tester.tap(find.text('Pay with QR Code'));
    await tester.pumpAndSettle();

    expect(paymentService.resolveCount, 1);
    expect(paymentService.lastResolvedEntry, 'a1b2c');
    expect(find.text('Driver payment profile not found.'), findsOneWidget);
  });

  testWidgets('Android scanner failure offers repair and fallbacks', (
    tester,
  ) async {
    final scanner = _FakeGoogleCodeScannerGateway(
      scanResults: const [
        GoogleCodeScannerException(
          kind: GoogleCodeScannerFailureKind.playServicesUpdateRequired,
          code: 'play_services_update_required',
          canResolvePlayServices: true,
        ),
      ],
    );
    final paymentService = _FakeStudentQrPaymentService();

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
          home: ScanToPayScreen(
            walletBuilder: (_) => const SizedBox.shrink(),
            googleCodeScannerGateway: scanner,
          ),
        ),
      ),
    );

    await tester.tap(find.text('Pay with QR Code'));
    await tester.pumpAndSettle();

    expect(find.text('Google scanner unavailable'), findsOneWidget);
    expect(find.text('Update Google Play services'), findsOneWidget);
    expect(find.text('Use DigiCamp scanner'), findsOneWidget);
    expect(find.text('Enter payment code'), findsOneWidget);
  });

  testWidgets('Unexpected Android scanner errors still offer fallbacks', (
    tester,
  ) async {
    final scanner = _FakeGoogleCodeScannerGateway(
      scanResults: [StateError('scanner bridge failed')],
    );
    final paymentService = _FakeStudentQrPaymentService();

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
          home: ScanToPayScreen(
            walletBuilder: (_) => const SizedBox.shrink(),
            googleCodeScannerGateway: scanner,
          ),
        ),
      ),
    );

    await tester.tap(find.text('Pay with QR Code'));
    await tester.pumpAndSettle();

    expect(find.text('Google scanner unavailable'), findsOneWidget);
    expect(find.text('Update Google Play services'), findsNothing);
    expect(find.text('Use DigiCamp scanner'), findsOneWidget);
    expect(find.text('Enter payment code'), findsOneWidget);
  });

  testWidgets('Android installs a missing scanner module before retrying', (
    tester,
  ) async {
    final scanner = _FakeGoogleCodeScannerGateway(
      prepareResults: const [
        GoogleCodeScannerException(
          kind: GoogleCodeScannerFailureKind.moduleUnavailable,
          code: 'scanner_module_unavailable',
          canResolvePlayServices: false,
        ),
        null,
      ],
      scanResults: const ['a1b2c'],
    );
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
          home: ScanToPayScreen(
            walletBuilder: (_) => const SizedBox.shrink(),
            googleCodeScannerGateway: scanner,
          ),
        ),
      ),
    );

    await tester.tap(find.text('Pay with QR Code'));
    await tester.pumpAndSettle();

    expect(scanner.prepareCount, 1);
    expect(scanner.scanCount, 0);
    expect(find.text('Try Google scanner again'), findsOneWidget);

    await tester.tap(find.text('Try Google scanner again'));
    await tester.pumpAndSettle();

    expect(scanner.prepareCount, 2);
    expect(scanner.scanCount, 1);
    expect(paymentService.resolveCount, 1);
    expect(find.text('Pay Driver'), findsOneWidget);
  });

  testWidgets('Play services repair retries Google scanner only once', (
    tester,
  ) async {
    final scanner = _FakeGoogleCodeScannerGateway(
      scanResults: const [
        GoogleCodeScannerException(
          kind: GoogleCodeScannerFailureKind.playServicesUpdateRequired,
          code: 'play_services_update_required',
          canResolvePlayServices: true,
        ),
        'a1b2c',
      ],
      repairResult: true,
    );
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
          home: ScanToPayScreen(
            walletBuilder: (_) => const SizedBox.shrink(),
            googleCodeScannerGateway: scanner,
          ),
        ),
      ),
    );

    await tester.tap(find.text('Pay with QR Code'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Update Google Play services'));
    await tester.pumpAndSettle();

    expect(scanner.repairCount, 1);
    expect(scanner.scanCount, 2);
    expect(paymentService.resolveCount, 1);
    expect(paymentService.lastResolvedEntry, 'a1b2c');
    expect(find.text('Pay Driver'), findsOneWidget);
  });
}
