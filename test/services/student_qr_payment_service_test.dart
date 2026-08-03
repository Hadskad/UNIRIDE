import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:uniride/services/local_storage.dart';
import 'package:uniride/services/student_qr_payment_service.dart';

void main() {
  test(
    'parseDriverIdFromQrPayload accepts only permanent driver QR payloads',
    () {
      final service = StudentQrPaymentService(apiBaseUri: null);

      expect(
        service.parseDriverIdFromQrPayload('uniride://pay/driver/driver_1'),
        'driver_1',
      );
      expect(
        () =>
            service.parseDriverIdFromQrPayload('https://example.com/driver_1'),
        throwsA(isA<StudentQrPaymentException>()),
      );
      expect(
        () => service.parseDriverIdFromQrPayload('uniride://pay/driver/'),
        throwsA(isA<StudentQrPaymentException>()),
      );
    },
  );

  test(
    'fetchDriverProfile reads safe backend profile with bearer token',
    () async {
      final server = await _startJsonServer((request) async {
        expect(request.method, 'GET');
        expect(request.uri.path, '/payments/driver-profile/driver_1');
        expect(
          request.headers.value(HttpHeaders.authorizationHeader),
          'Bearer token_1',
        );
        return {
          'profile': {
            'driverId': 'driver_1',
            'displayName': 'Ada Driver',
            'paymentCode': 'a1b2c',
            'photoUrl': null,
            'vehicleLabel': 'Toyota Corolla',
            'plateNumberLast4': '1234',
            'canReceivePayment': true,
          },
        };
      });
      addTearDown(() => server.close(force: true));

      final service = StudentQrPaymentService(
        apiBaseUri: Uri.parse('http://127.0.0.1:${server.port}'),
        currentUidProvider: () => 'student_1',
        idTokenProvider: () async => 'token_1',
      );

      final profile = await service.fetchDriverProfile('driver_1');

      expect(profile.driverId, 'driver_1');
      expect(profile.displayName, 'Ada Driver');
      expect(profile.paymentCode, 'a1b2c');
      expect(profile.vehicleLabel, 'Toyota Corolla');
      expect(profile.plateNumberLast4, '1234');
    },
  );

  test(
    'fetchDriverProfileByPaymentCode reads profile from code endpoint',
    () async {
      final server = await _startJsonServer((request) async {
        expect(request.method, 'GET');
        expect(request.uri.path, '/payments/driver-profile/code/a1b2c');
        expect(
          request.headers.value(HttpHeaders.authorizationHeader),
          'Bearer token_1',
        );
        return {
          'profile': {
            'driverId': 'driver_1',
            'displayName': 'Ada Driver',
            'paymentCode': 'a1b2c',
            'photoUrl': null,
            'vehicleLabel': 'Toyota Corolla',
            'plateNumberLast4': '1234',
            'canReceivePayment': true,
          },
        };
      });
      addTearDown(() => server.close(force: true));

      final service = StudentQrPaymentService(
        apiBaseUri: Uri.parse('http://127.0.0.1:${server.port}'),
        currentUidProvider: () => 'student_1',
        idTokenProvider: () async => 'token_1',
      );

      final profile = await service.fetchDriverProfileByPaymentCode('A1B2C');

      expect(profile.driverId, 'driver_1');
      expect(profile.paymentCode, 'a1b2c');
    },
  );

  test('resolveDriverProfileEntry accepts manual payment code input', () async {
    final server = await _startJsonServer((request) async {
      expect(request.uri.path, '/payments/driver-profile/code/a1b2c');
      return {
        'profile': {
          'driverId': 'driver_1',
          'displayName': 'Ada Driver',
          'paymentCode': 'a1b2c',
          'canReceivePayment': true,
        },
      };
    });
    addTearDown(() => server.close(force: true));

    final service = StudentQrPaymentService(
      apiBaseUri: Uri.parse('http://127.0.0.1:${server.port}'),
      currentUidProvider: () => 'student_1',
      idTokenProvider: () async => 'token_1',
    );

    final profile = await service.resolveDriverProfileEntry(' A1B2C ');
    expect(profile.driverId, 'driver_1');
    expect(profile.paymentCode, 'a1b2c');
  });

  test('resolveDriverProfileEntry accepts payment code QR payload', () async {
    final server = await _startJsonServer((request) async {
      expect(request.uri.path, '/payments/driver-profile/code/a1b2c');
      return {
        'profile': {
          'driverId': 'driver_1',
          'displayName': 'Ada Driver',
          'paymentCode': 'a1b2c',
          'canReceivePayment': true,
        },
      };
    });
    addTearDown(() => server.close(force: true));

    final service = StudentQrPaymentService(
      apiBaseUri: Uri.parse('http://127.0.0.1:${server.port}'),
      currentUidProvider: () => 'student_1',
      idTokenProvider: () async => 'token_1',
    );

    final profile = await service.resolveDriverProfileEntry(
      'uniride://pay/code/a1b2c',
    );
    expect(profile.driverId, 'driver_1');
    expect(profile.paymentCode, 'a1b2c');
  });

  test('isWalletPinSet reads wallet PIN status with bearer token', () async {
    final server = await _startJsonServer((request) async {
      expect(request.method, 'GET');
      expect(request.uri.path, '/wallet/pin/status');
      expect(
        request.headers.value(HttpHeaders.authorizationHeader),
        'Bearer token_1',
      );
      return {'pinSet': true};
    });
    addTearDown(() => server.close(force: true));

    final service = StudentQrPaymentService(
      apiBaseUri: Uri.parse('http://127.0.0.1:${server.port}'),
      currentUidProvider: () => 'student_1',
      idTokenProvider: () async => 'token_1',
    );

    expect(await service.isWalletPinSet(), isTrue);
  });

  test('changeWalletPin sends current and new PIN payload', () async {
    final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    server.listen((request) async {
      expect(request.method, 'POST');
      expect(request.uri.path, '/wallet/pin/setup');
      expect(
        request.headers.value(HttpHeaders.authorizationHeader),
        'Bearer token_1',
      );
      final body = await utf8.decoder.bind(request).join();
      expect(jsonDecode(body), {'currentPin': '1234', 'newPin': '5678'});
      request.response.headers.contentType = ContentType.json;
      request.response.write(jsonEncode({'success': true, 'pinSet': true}));
      await request.response.close();
    });
    addTearDown(() => server.close(force: true));

    final service = StudentQrPaymentService(
      apiBaseUri: Uri.parse('http://127.0.0.1:${server.port}'),
      currentUidProvider: () => 'student_1',
      idTokenProvider: () async => 'token_1',
    );

    await service.changeWalletPin(currentPin: '1234', newPin: '5678');
  });

  test('fetchPayDriverQuote parses authoritative pricing', () async {
    final server = await _startJsonServer((request) async {
      expect(request.method, 'POST');
      expect(request.uri.path, '/wallet/pay-driver/quote');
      final body = jsonDecode(await utf8.decoder.bind(request).join());
      expect(body, {'driverId': 'driver_1', 'amount': 300});
      return {
        'amount': 300,
        'driverAmount': 295,
        'commissionAmount': 5,
        'serviceChargeAmount': 5,
        'walletDebitAmount': 305,
        'totalPlatformFeeAmount': 10,
        'hasActiveRide': false,
        'quoteToken': 'signed_quote',
        'expiresAtMs': 1800000000000,
        'currency': 'NGN',
        'pricingPolicyVersion': 'qr_payment_v2',
      };
    });
    addTearDown(() => server.close(force: true));
    final service = StudentQrPaymentService(
      apiBaseUri: Uri.parse('http://127.0.0.1:${server.port}'),
      currentUidProvider: () => 'student_1',
      idTokenProvider: () async => 'token_1',
    );

    final quote = await service.fetchPayDriverQuote(
      driverId: 'driver_1',
      amountNaira: 300,
    );

    expect(quote.serviceChargeAmountNaira, 5);
    expect(quote.walletDebitAmountNaira, 305);
    expect(quote.driverAmountNaira, 295);
    expect(quote.hasActiveRide, isFalse);
  });

  test(
    'payDriverWithRecovery reuses a persisted clientRequestId after bad response',
    () async {
      SharedPreferences.setMockInitialValues({});
      final storage = await LocalStorage.create();
      final bodies = <Map<String, dynamic>>[];
      var payCallCount = 0;
      final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
      server.listen((request) async {
        expect(request.method, 'POST');
        expect(request.uri.path, '/wallet/pay-driver');
        final body = jsonDecode(await utf8.decoder.bind(request).join());
        bodies.add(Map<String, dynamic>.from(body as Map));
        payCallCount += 1;
        request.response.headers.contentType = ContentType.json;
        if (payCallCount == 1) {
          request.response.write('{not-json');
        } else {
          request.response.write(
            jsonEncode({
              'success': true,
              'idempotent': true,
              'txId': 'wtx_qr_123',
              'amount': 300,
              'driverAmount': 280,
              'commissionAmount': 20,
              'currency': 'NGN',
              'walletBalance': 1200,
            }),
          );
        }
        await request.response.close();
      });
      addTearDown(() => server.close(force: true));

      StudentQrPaymentService buildService() {
        return StudentQrPaymentService(
          apiBaseUri: Uri.parse('http://127.0.0.1:${server.port}'),
          storage: storage,
          currentUidProvider: () => 'student_1',
          idTokenProvider: () async => 'token_1',
          nowMsProvider: () => 1000,
        );
      }

      await expectLater(
        buildService().payDriverWithRecovery(
          driverId: 'driver_1',
          amountNaira: 300,
          pin: '1234',
          quote: const QrPaymentQuote(
            amountNaira: 300,
            driverAmountNaira: 295,
            commissionAmountNaira: 5,
            serviceChargeAmountNaira: 5,
            walletDebitAmountNaira: 305,
            totalPlatformFeeAmountNaira: 10,
            hasActiveRide: false,
            quoteToken: 'signed_quote',
            expiresAtMs: 1800000000000,
            currency: 'NGN',
            pricingPolicyVersion: 'qr_payment_v2',
          ),
        ),
        throwsA(isA<QrPaymentStatusUnknownException>()),
      );

      expect(await buildService().readPendingQrPaymentAttempt(), isNotNull);

      final result = await buildService().payDriverWithRecovery(
        driverId: 'driver_1',
        amountNaira: 300,
        pin: '1234',
      );

      expect(result.txId, 'wtx_qr_123');
      expect(bodies, hasLength(2));
      expect(bodies[1]['clientRequestId'], bodies[0]['clientRequestId']);
      expect(bodies[0]['pricingQuoteToken'], 'signed_quote');
      expect(bodies[1]['pricingQuoteToken'], 'signed_quote');
      expect(await buildService().readPendingQrPaymentAttempt(), isNull);
    },
  );

  test('recoverPendingQrPayment clears a confirmed pending payment', () async {
    SharedPreferences.setMockInitialValues({});
    final storage = await LocalStorage.create();
    await storage.setJsonMap('student_qr_payment_pending_v1.student_1', {
      'clientRequestId': 'qrpay_student_123',
      'driverId': 'driver_1',
      'amountNaira': 300,
      'createdAtMs': 1000,
      'updatedAtMs': 1000,
      'requestSentAtMs': 1000,
    });

    final server = await _startJsonServer((request) async {
      expect(request.method, 'GET');
      expect(request.uri.path, '/wallet/pay-driver/status/qrpay_student_123');
      expect(request.uri.queryParameters['driverId'], 'driver_1');
      expect(request.uri.queryParameters['amount'], '300');
      return {
        'status': 'successful',
        'clientRequestId': 'qrpay_student_123',
        'txId': 'wtx_qr_123',
        'amount': 300,
        'driverAmount': 280,
        'commissionAmount': 20,
        'currency': 'NGN',
        'walletBalance': 1200,
      };
    });
    addTearDown(() => server.close(force: true));

    final service = StudentQrPaymentService(
      apiBaseUri: Uri.parse('http://127.0.0.1:${server.port}'),
      storage: storage,
      currentUidProvider: () => 'student_1',
      idTokenProvider: () async => 'token_1',
    );

    final recovery = await service.recoverPendingQrPayment(
      driverId: 'driver_1',
    );

    expect(recovery?.isSuccessful, isTrue);
    expect(recovery?.payment?.txId, 'wtx_qr_123');
    expect(await service.readPendingQrPaymentAttempt(), isNull);
  });

  test(
    'recoverPendingQrPayment clears not_found only after sent-at grace window',
    () async {
      SharedPreferences.setMockInitialValues({});
      final storage = await LocalStorage.create();
      var nowMs = 120999;
      await storage.setJsonMap('student_qr_payment_pending_v1.student_1', {
        'clientRequestId': 'qrpay_student_123',
        'driverId': 'driver_1',
        'amountNaira': 300,
        'createdAtMs': 1000,
        'updatedAtMs': 1000,
        'requestSentAtMs': 1000,
      });

      final server = await _startJsonServer((request) async {
        expect(request.method, 'GET');
        expect(request.uri.path, '/wallet/pay-driver/status/qrpay_student_123');
        return {'status': 'not_found', 'clientRequestId': 'qrpay_student_123'};
      });
      addTearDown(() => server.close(force: true));

      final service = StudentQrPaymentService(
        apiBaseUri: Uri.parse('http://127.0.0.1:${server.port}'),
        storage: storage,
        currentUidProvider: () => 'student_1',
        idTokenProvider: () async => 'token_1',
        nowMsProvider: () => nowMs,
      );

      final freshRecovery = await service.recoverPendingQrPayment(
        driverId: 'driver_1',
      );
      expect(freshRecovery?.isNotFound, isTrue);
      expect(await service.readPendingQrPaymentAttempt(), isNotNull);

      nowMs = 121000;
      final staleRecovery = await service.recoverPendingQrPayment(
        driverId: 'driver_1',
      );
      expect(staleRecovery?.isNotFound, isTrue);
      expect(await service.readPendingQrPaymentAttempt(), isNull);
    },
  );
}

Future<HttpServer> _startJsonServer(
  Future<Map<String, Object?>> Function(HttpRequest request) handler,
) async {
  final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
  server.listen((request) async {
    final responseBody = await handler(request);
    request.response.headers.contentType = ContentType.json;
    request.response.write(jsonEncode(responseBody));
    await request.response.close();
  });
  return server;
}
