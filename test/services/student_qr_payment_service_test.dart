import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:uniride/services/local_storage.dart';
import 'package:uniride/services/student_qr_payment_service.dart';

void main() {
  setUp(() => FlutterSecureStorage.setMockInitialValues({}));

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

  test('payment recipient entries are parsed locally without HTTP', () {
    final client = MockClient((_) async {
      fail('Local recipient parsing must not perform an HTTP request.');
    });
    final service = StudentQrPaymentService(
      apiBaseUri: Uri.parse('https://example.test'),
      httpClient: client,
    );
    addTearDown(service.dispose);

    final manual = service.parsePaymentRecipientEntry(' A1B2C ');
    expect(manual.type, QrPaymentRecipientType.paymentCode);
    expect(manual.value, 'a1b2c');

    final codeQr = service.parsePaymentRecipientEntry(
      'uniride://pay/code/A1B2C',
    );
    expect(codeQr.type, QrPaymentRecipientType.paymentCode);
    expect(codeQr.value, 'a1b2c');

    final legacyQr = service.parsePaymentRecipientEntry(
      'uniride://pay/driver/driver_1',
    );
    expect(legacyQr.type, QrPaymentRecipientType.driverId);
    expect(legacyQr.value, 'driver_1');

    expect(
      () => service.parsePaymentRecipientEntry('not-a-payment-code'),
      throwsA(isA<StudentQrPaymentException>()),
    );
  });

  test('payment status accepts only allowlisted recovery reason codes', () {
    final accepted = QrPaymentStatusResult.fromJson(const {
      'status': 'not_completed',
      'clientRequestId': 'qrpay_student_123',
      'reasonCode': 'INSUFFICIENT_BALANCE',
    });
    final rejected = QrPaymentStatusResult.fromJson(const {
      'status': 'not_completed',
      'clientRequestId': 'qrpay_student_456',
      'reasonCode': 'INTERNAL_LEDGER_DIAGNOSTIC',
    });

    expect(accepted?.reasonCode, 'INSUFFICIENT_BALANCE');
    expect(rejected?.reasonCode, isNull);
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
    final attempt = PendingQrPaymentAttempt(
      clientRequestId: 'qrpay_student_123',
      recipient: QrPaymentRecipient.driverId('driver_1'),
      amountNaira: 300,
      createdAtMs: 1000,
      updatedAtMs: 1000,
    );

    final results = await Future.wait<Object>([
      service.isWalletPinSet(),
      service.fetchPayDriverStatus(attempt),
    ]);

    expect(results.first, isTrue);
    expect((results.last as QrPaymentStatusResult).status, 'not_found');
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

  test('v1 pending attempt migrates to a typed driver-id recipient', () async {
    SharedPreferences.setMockInitialValues({
      'student_qr_payment_pending_v1.student_1': jsonEncode({
        'clientRequestId': 'qrpay_student_123',
        'driverId': 'driver_1',
        'amountNaira': 300,
        'createdAtMs': 1000,
        'updatedAtMs': 1100,
        'requestSentAtMs': 1050,
      }),
    });
    final storage = await LocalStorage.create();
    final service = StudentQrPaymentService(
      apiBaseUri: null,
      storage: storage,
      currentUidProvider: () => 'student_1',
    );
    addTearDown(service.dispose);

    final attempt = await service.readPendingQrPaymentAttempt();

    expect(attempt?.recipient.type, QrPaymentRecipientType.driverId);
    expect(attempt?.recipient.value, 'driver_1');
    expect(attempt?.clientRequestId, 'qrpay_student_123');
    expect(attempt?.amountNaira, 300);
    expect(
      storage.getJsonMap('student_qr_payment_pending_v1.student_1'),
      isNull,
    );
    expect(
      jsonDecode(
        (await const FlutterSecureStorage().read(
          key: 'student_qr_payment_pending_v3.student_1',
        ))!,
      ),
      containsPair('recipientValue', 'driver_1'),
    );
  });

  test('normal payment-code flow makes exactly one payment request', () async {
    SharedPreferences.setMockInitialValues({});
    final storage = await LocalStorage.create();
    final requests = <http.Request>[];
    final service = StudentQrPaymentService(
      apiBaseUri: Uri.parse('https://example.test'),
      storage: storage,
      currentUidProvider: () => 'student_1',
      idTokenProvider: () async => 'token_1',
      nowMsProvider: () => 1000,
      httpClient: MockClient((request) async {
        requests.add(request);
        expect(request.method, 'POST');
        expect(request.url.path, '/wallet/pay-driver');
        expect(jsonDecode(request.body), {
          'paymentCode': 'a1b2c',
          'amount': 300,
          'clientRequestId': startsWith('qrpay_student_1_1000_'),
          'pin': '1234',
        });
        return http.Response(
          jsonEncode({
            'success': true,
            'idempotent': false,
            'txId': 'wtx_qr_123',
            'driverId': 'driver_1',
            'driverDisplayName': 'Ada Driver',
            'amount': 300,
            'driverAmount': 300,
            'commissionAmount': 0,
            'serviceChargeAmount': 10,
            'walletDebitAmount': 310,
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
      recipient: QrPaymentRecipient.paymentCode('A1B2C'),
      amountNaira: 300,
      pin: '1234',
    );

    expect(result.driverId, 'driver_1');
    expect(result.driverDisplayName, 'Ada Driver');
    expect(requests, hasLength(1));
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
        final body = jsonDecode(await utf8.decoder.bind(request).join());
        expect(request.uri.path, '/wallet/pay-driver');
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
              'driverId': 'driver_1',
              'driverDisplayName': 'Ada Driver',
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
          recipient: QrPaymentRecipient.paymentCode('a1b2c'),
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
        recipient: QrPaymentRecipient.paymentCode('a1b2c'),
        amountNaira: 300,
        pin: '1234',
      );

      expect(result.txId, 'wtx_qr_123');
      expect(statusCallCount, 1);
      expect(bodies, hasLength(2));
      expect(bodies[1]['clientRequestId'], bodies[0]['clientRequestId']);
      expect(bodies[0].keys, {
        'paymentCode',
        'amount',
        'clientRequestId',
        'pin',
      });
      expect(bodies[0]['paymentCode'], 'a1b2c');
      expect(bodies[1].keys, bodies[0].keys);
      expect(await retryService.readPendingQrPaymentAttempt(), isNull);
    },
  );

  test('a controlled spending pause is a definitive rejection', () async {
    SharedPreferences.setMockInitialValues({});
    final storage = await LocalStorage.create();
    final service = StudentQrPaymentService(
      apiBaseUri: Uri.parse('https://example.test'),
      storage: storage,
      currentUidProvider: () => 'student_1',
      idTokenProvider: () async => 'token_1',
      nowMsProvider: () => 1000,
      httpClient: MockClient(
        (_) async => http.Response(
          jsonEncode({
            'error': 'Wallet payments are temporarily paused.',
            'code': 'WALLET_SPENDING_PAUSED',
          }),
          503,
          headers: {HttpHeaders.contentTypeHeader: ContentType.json.mimeType},
        ),
      ),
    );
    addTearDown(service.dispose);

    await expectLater(
      service.payDriverWithRecovery(
        recipient: QrPaymentRecipient.driverId('driver_1'),
        amountNaira: 300,
        pin: '1234',
      ),
      throwsA(
        isA<StudentQrPaymentException>().having(
          (error) => error.code,
          'code',
          'WALLET_SPENDING_PAUSED',
        ),
      ),
    );
    expect(await service.readPendingQrPaymentAttempt(), isNull);
  });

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
              'driverId': 'driver_1',
              'driverDisplayName': 'Ada Driver',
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
        recipient: QrPaymentRecipient.driverId('driver_1'),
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
        'driverId': 'driver_1',
        'driverDisplayName': 'Ada Driver',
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
      recipient: QrPaymentRecipient.driverId('driver_1'),
    );

    expect(recovery?.isSuccessful, isTrue);
    expect(recovery?.payment?.txId, 'wtx_qr_123');
    expect(await service.readPendingQrPaymentAttempt(), isNull);
  });

  test(
    'an absent receipt stays pending until cancellation is confirmed',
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
        const path = '/wallet/pay-driver/status/qrpay_student_123';
        if (request.method == 'POST') {
          expect(request.uri.path, '$path/cancel');
          return {
            'status': 'not_completed',
            'clientRequestId': 'qrpay_student_123',
            'reasonCode': 'PAYMENT_CANCELLED',
          };
        }
        expect(request.method, 'GET');
        expect(request.uri.path, path);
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
        recipient: QrPaymentRecipient.driverId('driver_1'),
      );
      expect(freshRecovery?.status, 'pending');
      expect(await service.readPendingQrPaymentAttempt(), isNotNull);

      nowMs = 121000;
      final staleRecovery = await service.recoverPendingQrPayment(
        recipient: QrPaymentRecipient.driverId('driver_1'),
      );
      expect(staleRecovery?.status, 'pending');
      expect(await service.readPendingQrPaymentAttempt(), isNotNull);

      final cancelled = await service.cancelPendingQrPayment(
        'qrpay_student_123',
      );
      expect(cancelled?.isNotCompleted, isTrue);
      expect(cancelled?.reasonCode, 'PAYMENT_CANCELLED');
      expect(await service.readPendingQrPaymentAttempt(), isNull);
    },
  );

  test(
    'recoverPendingQrPayment resolves but does not return another recipient attempt',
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
      final server = await _startJsonServer(
        (_) async => {
          'status': 'not_completed',
          'clientRequestId': 'qrpay_student_123',
          'reasonCode': 'INSUFFICIENT_BALANCE',
        },
      );
      addTearDown(() => server.close(force: true));
      final service = StudentQrPaymentService(
        apiBaseUri: Uri.parse('http://127.0.0.1:${server.port}'),
        storage: storage,
        currentUidProvider: () => 'student_1',
        idTokenProvider: () async => 'token_1',
      );
      addTearDown(service.dispose);

      final recovery = await service.recoverPendingQrPayment(
        recipient: QrPaymentRecipient.driverId('driver_2'),
      );

      expect(recovery, isNull);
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
      httpClient: MockClient((request) async {
        expect(request.url.path, '/wallet/pay-driver');
        throw http.ClientException('connection reset');
      }),
    );
    addTearDown(service.dispose);

    await expectLater(
      service.payDriverWithRecovery(
        recipient: QrPaymentRecipient.driverId('driver_1'),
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

    expect(recovery?.status, 'unavailable');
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
          recipient: QrPaymentRecipient.driverId('driver_1'),
          amountNaira: 300,
          pin: '1234',
        ),
        throwsA(isA<QrPaymentStatusUnknownException>()),
      );

      expect(requestCount, 1);
      expect(await service.readPendingQrPaymentAttempt(), isNotNull);
    },
  );

  test('response body timeout preserves the request for recovery', () async {
    final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    addTearDown(() => server.close(force: true));
    final bodyStarted = Completer<void>();
    server.listen((request) async {
      await request.drain<void>();
      request.response.headers.contentType = ContentType.json;
      request.response.bufferOutput = false;
      request.response.write('{');
      await request.response.flush();
      bodyStarted.complete();
    });
    final service = StudentQrPaymentService(
      apiBaseUri: Uri.parse('http://127.0.0.1:${server.port}'),
      currentUidProvider: () => 'student_1',
      idTokenProvider: () async => 'token_1',
      requestTimeout: const Duration(milliseconds: 500),
    );
    addTearDown(service.dispose);

    final assertion = expectLater(
      service.payDriverWithRecovery(
        recipient: QrPaymentRecipient.driverId('driver_1'),
        amountNaira: 300,
        pin: '1234',
      ),
      throwsA(isA<QrPaymentStatusUnknownException>()),
    );
    await bodyStarted.future.timeout(const Duration(seconds: 2));
    await assertion;
    expect(await service.readPendingQrPaymentAttempt(), isNotNull);
  });

  test(
    'reconnect resumes a single status check and stops after recovery',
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
      final started = Completer<void>();
      final response = Completer<http.Response>();
      var calls = 0;
      final service = StudentQrPaymentService(
        apiBaseUri: Uri.parse('https://example.test'),
        storage: await LocalStorage.create(),
        currentUidProvider: () => 'student_1',
        idTokenProvider: () async => 'token_1',
        httpClient: MockClient((request) {
          expect(request.method, 'GET');
          calls++;
          started.complete();
          return response.future;
        }),
      );
      addTearDown(service.dispose);
      service.setAutomaticRecoveryAvailable(false);
      await Future<void>.delayed(Duration.zero);
      expect(calls, 0);

      service.setAutomaticRecoveryAvailable(true);
      await started.future.timeout(const Duration(seconds: 2));
      final result = service.recoverPendingQrPayment();
      expect(service.recoverPendingQrPayment(), same(result));
      response.complete(
        http.Response(
          jsonEncode({
            'status': 'not_completed',
            'clientRequestId': 'qrpay_student_123',
          }),
          200,
        ),
      );
      expect((await result)?.isNotCompleted, isTrue);

      service.setAutomaticRecoveryAvailable(true);
      expect(await service.recoverPendingQrPayment(), isNull);
      expect(calls, 1);
    },
  );

  test('a stale retry cannot create a new payment ID', () async {
    final service = StudentQrPaymentService(
      apiBaseUri: Uri.parse('https://example.test'),
      currentUidProvider: () => 'student_1',
      idTokenProvider: () async => 'token_1',
      httpClient: MockClient(
        (_) async => throw StateError('Unexpected request'),
      ),
    );
    addTearDown(service.dispose);
    await expectLater(
      service.payDriverWithRecovery(
        recipient: QrPaymentRecipient.driverId('driver_1'),
        amountNaira: 300,
        pin: '1234',
        retryRequestId: 'qrpay_resolved_123',
      ),
      throwsA(
        isA<StudentQrPaymentException>().having(
          (error) => error.code,
          'code',
          'QR_PAYMENT_ALREADY_RESOLVED',
        ),
      ),
    );
    expect(await service.readPendingQrPaymentAttempt(), isNull);
  });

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
