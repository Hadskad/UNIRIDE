import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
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
      addTearDown(service.dispose);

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
      addTearDown(service.dispose);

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
    addTearDown(service.dispose);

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
    addTearDown(service.dispose);

    final profile = await service.resolveDriverProfileEntry(
      'uniride://pay/code/a1b2c',
    );
    expect(profile.driverId, 'driver_1');
    expect(profile.paymentCode, 'a1b2c');
  });

  test('isWalletPinSet reads wallet PIN status with bearer token', () async {
    SharedPreferences.setMockInitialValues({});
    final storage = await LocalStorage.create();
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
      storage: storage,
      currentUidProvider: () => 'student_1',
      idTokenProvider: () async => 'token_1',
    );
    addTearDown(service.dispose);

    expect(service.readCachedWalletPinSet(), isNull);
    expect(await service.isWalletPinSet(), isTrue);
    expect(service.readCachedWalletPinSet(), isTrue);

    final otherUserService = StudentQrPaymentService(
      apiBaseUri: null,
      storage: storage,
      currentUidProvider: () => 'student_2',
    );
    addTearDown(otherUserService.dispose);
    expect(otherUserService.readCachedWalletPinSet(), isNull);
  });

  test('reuses one persistent connection for sequential requests', () async {
    final remotePorts = <int>[];
    final authorizationHeaders = <String?>[];
    var tokenRequestCount = 0;
    final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    server.listen((request) async {
      remotePorts.add(request.connectionInfo!.remotePort);
      authorizationHeaders.add(
        request.headers.value(HttpHeaders.authorizationHeader),
      );
      request.response.persistentConnection = true;
      request.response.headers.contentType = ContentType.json;
      if (request.uri.path == '/payments/driver-profile/driver_1') {
        request.response.write(
          jsonEncode({
            'profile': {
              'driverId': 'driver_1',
              'displayName': 'Ada Driver',
              'canReceivePayment': true,
            },
          }),
        );
      } else if (request.uri.path == '/wallet/pin/status') {
        request.response.write(jsonEncode({'pinSet': true}));
      } else {
        request.response.statusCode = HttpStatus.notFound;
      }
      await request.response.close();
    });
    addTearDown(() => server.close(force: true));

    final service = StudentQrPaymentService(
      apiBaseUri: Uri.parse('http://127.0.0.1:${server.port}'),
      currentUidProvider: () => 'student_1',
      idTokenProvider: () async {
        tokenRequestCount += 1;
        return 'token_$tokenRequestCount';
      },
    );
    addTearDown(service.dispose);

    await service.fetchDriverProfile('driver_1');
    expect(await service.isWalletPinSet(), isTrue);

    expect(remotePorts, hasLength(2));
    expect(remotePorts.toSet(), hasLength(1));
    expect(tokenRequestCount, 2);
    expect(authorizationHeaders, ['Bearer token_1', 'Bearer token_2']);
  });

  test('shared client supports concurrent payment reads', () async {
    final server = await _startJsonServer((request) async {
      await Future<void>.delayed(const Duration(milliseconds: 10));
      if (request.uri.path == '/wallet/pin/status') {
        return {'pinSet': true};
      }
      if (request.uri.path == '/wallet/pay-driver/status/qrpay_student_123') {
        return {'status': 'not_found', 'clientRequestId': 'qrpay_student_123'};
      }
      throw StateError('Unexpected path: ${request.uri.path}');
    });
    addTearDown(() => server.close(force: true));
    final service = StudentQrPaymentService(
      apiBaseUri: Uri.parse('http://127.0.0.1:${server.port}'),
      currentUidProvider: () => 'student_1',
      idTokenProvider: () async => 'token_1',
    );
    addTearDown(service.dispose);
    const attempt = PendingQrPaymentAttempt(
      clientRequestId: 'qrpay_student_123',
      driverId: 'driver_1',
      amountNaira: 300,
      createdAtMs: 1000,
      updatedAtMs: 1000,
    );

    final results = await Future.wait<Object>([
      service.isWalletPinSet(),
      service.fetchPayDriverStatus(attempt),
    ]);

    expect(results.first, isTrue);
    expect((results.last as QrPaymentStatusResult).isNotFound, isTrue);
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
    addTearDown(service.dispose);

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
        'driverAmount': 300,
        'commissionAmount': 0,
        'serviceChargeAmount': 10,
        'walletDebitAmount': 310,
        'totalPlatformFeeAmount': 10,
        'hasActiveRide': false,
        'quoteToken': 'signed_quote',
        'expiresAtMs': 1800000000000,
        'currency': 'NGN',
        'pricingPolicyVersion': 'qr_payment_v4',
      };
    });
    addTearDown(() => server.close(force: true));
    final service = StudentQrPaymentService(
      apiBaseUri: Uri.parse('http://127.0.0.1:${server.port}'),
      currentUidProvider: () => 'student_1',
      idTokenProvider: () async => 'token_1',
    );
    addTearDown(service.dispose);

    final quote = await service.fetchPayDriverQuote(
      driverId: 'driver_1',
      amountNaira: 300,
    );

    expect(quote.serviceChargeAmountNaira, 10);
    expect(quote.walletDebitAmountNaira, 310);
    expect(quote.driverAmountNaira, 300);
    expect(quote.hasActiveRide, isFalse);
  });

  test(
    'payDriverWithRecovery reuses a persisted clientRequestId after bad response',
    () async {
      SharedPreferences.setMockInitialValues({});
      final storage = await LocalStorage.create();
      final bodies = <Map<String, dynamic>>[];
      var payCallCount = 0;
      var statusCallCount = 0;
      final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
      server.listen((request) async {
        if (request.method == 'GET') {
          expect(
            request.uri.path,
            startsWith('/wallet/pay-driver/status/qrpay_student_1_1000_'),
          );
          statusCallCount += 1;
          request.response.headers.contentType = ContentType.json;
          request.response.write(
            jsonEncode({
              'status': 'not_found',
              'clientRequestId': request.uri.pathSegments.last,
            }),
          );
          await request.response.close();
          return;
        }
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

      StudentQrPaymentService buildService() => StudentQrPaymentService(
        apiBaseUri: Uri.parse('http://127.0.0.1:${server.port}'),
        storage: storage,
        currentUidProvider: () => 'student_1',
        idTokenProvider: () async => 'token_1',
        nowMsProvider: () => 1000,
      );

      final firstService = buildService();

      await expectLater(
        firstService.payDriverWithRecovery(
          driverId: 'driver_1',
          amountNaira: 300,
          pin: '1234',
        ),
        throwsA(isA<QrPaymentStatusUnknownException>()),
      );
      firstService.dispose();

      final retryService = buildService();
      addTearDown(retryService.dispose);
      expect(await retryService.readPendingQrPaymentAttempt(), isNotNull);

      final result = await retryService.payDriverWithRecovery(
        driverId: 'driver_1',
        amountNaira: 300,
        pin: '1234',
      );

      expect(result.txId, 'wtx_qr_123');
      expect(statusCallCount, 1);
      expect(bodies, hasLength(2));
      expect(bodies[1]['clientRequestId'], bodies[0]['clientRequestId']);
      expect(bodies[0].containsKey('pricingQuoteToken'), isFalse);
      expect(bodies[1].containsKey('pricingQuoteToken'), isFalse);
      expect(await retryService.readPendingQrPaymentAttempt(), isNull);
    },
  );

  test(
    'payDriverWithRecovery returns a completed recovery without posting or validating the PIN',
    () async {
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
      final requests = <http.Request>[];
      final service = StudentQrPaymentService(
        apiBaseUri: Uri.parse('https://example.test'),
        storage: storage,
        currentUidProvider: () => 'student_1',
        idTokenProvider: () async => 'token_1',
        httpClient: MockClient((request) async {
          requests.add(request);
          expect(request.method, 'GET');
          expect(
            request.url.path,
            '/wallet/pay-driver/status/qrpay_student_123',
          );
          return http.Response(
            jsonEncode({
              'status': 'successful',
              'clientRequestId': 'qrpay_student_123',
              'txId': 'wtx_qr_123',
              'amount': 300,
              'driverAmount': 280,
              'commissionAmount': 20,
              'currency': 'NGN',
              'walletBalance': 1200,
            }),
            200,
            headers: {HttpHeaders.contentTypeHeader: ContentType.json.mimeType},
          );
        }),
      );
      addTearDown(service.dispose);

      final result = await service.payDriverWithRecovery(
        driverId: 'driver_1',
        amountNaira: 300,
        pin: 'not-a-pin',
      );

      expect(result.txId, 'wtx_qr_123');
      expect(requests, hasLength(1));
      expect(await service.readPendingQrPaymentAttempt(), isNull);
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
    addTearDown(service.dispose);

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
      addTearDown(service.dispose);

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

  test('profile transport failure preserves the connection error', () async {
    final service = StudentQrPaymentService(
      apiBaseUri: Uri.parse('https://example.test'),
      currentUidProvider: () => 'student_1',
      idTokenProvider: () async => 'token_1',
      httpClient: MockClient((_) async {
        throw http.ClientException('connection reset');
      }),
    );
    addTearDown(service.dispose);

    await expectLater(
      service.fetchDriverProfile('driver_1'),
      throwsA(
        isA<StudentQrPaymentException>().having(
          (error) => error.message,
          'message',
          'Check your connection and try again.',
        ),
      ),
    );
  });

  test('payment transport failure keeps the pending attempt', () async {
    SharedPreferences.setMockInitialValues({});
    final storage = await LocalStorage.create();
    final service = StudentQrPaymentService(
      apiBaseUri: Uri.parse('https://example.test'),
      storage: storage,
      currentUidProvider: () => 'student_1',
      idTokenProvider: () async => 'token_1',
      nowMsProvider: () => 1000,
      httpClient: MockClient((_) async {
        throw http.ClientException('connection reset');
      }),
    );
    addTearDown(service.dispose);

    await expectLater(
      service.payDriverWithRecovery(
        driverId: 'driver_1',
        amountNaira: 300,
        pin: '1234',
      ),
      throwsA(isA<QrPaymentStatusUnknownException>()),
    );

    expect(await service.readPendingQrPaymentAttempt(), isNotNull);
  });

  test('status transport failure leaves recovery pending', () async {
    SharedPreferences.setMockInitialValues({
      'student_qr_payment_pending_v1.student_1': jsonEncode({
        'clientRequestId': 'qrpay_student_123',
        'driverId': 'driver_1',
        'amountNaira': 300,
        'createdAtMs': 1000,
        'updatedAtMs': 1000,
        'requestSentAtMs': 1000,
      }),
    });
    final storage = await LocalStorage.create();
    final service = StudentQrPaymentService(
      apiBaseUri: Uri.parse('https://example.test'),
      storage: storage,
      currentUidProvider: () => 'student_1',
      idTokenProvider: () async => 'token_1',
      httpClient: MockClient((_) async {
        throw http.ClientException('connection reset');
      }),
    );
    addTearDown(service.dispose);

    final recovery = await service.recoverPendingQrPayment();

    expect(recovery?.status, 'pending');
    expect(await service.readPendingQrPaymentAttempt(), isNotNull);
  });

  test(
    'payDriverWithRecovery does not post when recovery status is unavailable',
    () async {
      SharedPreferences.setMockInitialValues({
        'student_qr_payment_pending_v1.student_1': jsonEncode({
          'clientRequestId': 'qrpay_student_123',
          'driverId': 'driver_1',
          'amountNaira': 300,
          'createdAtMs': 1000,
          'updatedAtMs': 1000,
          'requestSentAtMs': 1000,
        }),
      });
      final storage = await LocalStorage.create();
      var requestCount = 0;
      final service = StudentQrPaymentService(
        apiBaseUri: Uri.parse('https://example.test'),
        storage: storage,
        currentUidProvider: () => 'student_1',
        idTokenProvider: () async => 'token_1',
        httpClient: MockClient((request) async {
          requestCount += 1;
          expect(request.method, 'GET');
          throw http.ClientException('connection reset');
        }),
      );
      addTearDown(service.dispose);

      await expectLater(
        service.payDriverWithRecovery(
          driverId: 'driver_1',
          amountNaira: 300,
          pin: '1234',
        ),
        throwsA(isA<QrPaymentStatusUnknownException>()),
      );

      expect(requestCount, 1);
      expect(await service.readPendingQrPaymentAttempt(), isNotNull);
    },
  );

  test('dispose is idempotent and rejects later network requests', () async {
    final client = _TrackingClient();
    final service = StudentQrPaymentService(
      apiBaseUri: Uri.parse('https://example.test'),
      currentUidProvider: () => 'student_1',
      idTokenProvider: () async => 'token_1',
      httpClient: client,
    );

    service.dispose();
    service.dispose();

    expect(client.closeCount, 1);
    await expectLater(
      service.fetchDriverProfile('driver_1'),
      throwsA(isA<StateError>()),
    );
  });
}

class _TrackingClient extends http.BaseClient {
  int closeCount = 0;

  @override
  Future<http.StreamedResponse> send(http.BaseRequest request) {
    throw StateError('No request expected.');
  }

  @override
  void close() {
    closeCount += 1;
  }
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
