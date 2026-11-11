import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:uniride/services/permanent_funding_account_service.dart';

void main() {
  test(
    'active details are encrypted-store cached without identity data',
    () async {
      final store = _MemorySecureStore();
      final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
      addTearDown(() => server.close(force: true));
      server.listen((request) async {
        expect(request.method, 'GET');
        expect(request.uri.path, '/wallet/permanent-funding-account');
        expect(
          request.headers.value(HttpHeaders.authorizationHeader),
          'Bearer token_1',
        );
        request.response.headers.contentType = ContentType.json;
        request.response.write(jsonEncode(_activeEnvelope));
        await request.response.close();
      });
      final service = PermanentFundingAccountService(
        apiBaseUri: Uri.parse('http://127.0.0.1:${server.port}'),
        secureStore: store,
        currentUidProvider: () => 'student_1',
        idTokenProvider: () async => 'token_1',
      );
      addTearDown(service.dispose);

      final snapshot = await service.getAccount();

      expect(snapshot.isUsable, isTrue);
      expect(snapshot.details?.accountNumber, '1234567890');
      final cached = store.values.values.single;
      expect(cached, contains('1234567890'));
      expect(cached, isNot(contains('identityNumber')));
      expect(cached, isNot(contains('12345678901')));
    },
  );

  test(
    'offline reads fall back to the approved encrypted account cache',
    () async {
      final store = _MemorySecureStore();
      await store.write(
        'wallet.permanentFundingAccount:student_1',
        jsonEncode({
          'status': 'active',
          'accountVersion': 1,
          'fractionalRemainderKobo': 25,
          'account': {
            'accountNumber': '1234567890',
            'bankName': 'Wema Bank',
            'accountName': 'DIGICAMP / ADA STUDENT',
            'currency': 'NGN',
          },
          'updatedAt': '2026-11-09T00:00:00.000Z',
        }),
      );
      final closedServer = await HttpServer.bind(
        InternetAddress.loopbackIPv4,
        0,
      );
      final port = closedServer.port;
      await closedServer.close(force: true);
      final service = PermanentFundingAccountService(
        apiBaseUri: Uri.parse('http://127.0.0.1:$port'),
        secureStore: store,
        currentUidProvider: () => 'student_1',
        idTokenProvider: () async => 'token_1',
      );
      addTearDown(service.dispose);

      final snapshot = await service.getAccount();

      expect(snapshot.isUsable, isTrue);
      expect(snapshot.fromEncryptedCache, isTrue);
      expect(snapshot.fractionalRemainderKobo, 25);
    },
  );

  test(
    'activation transmits identity once and never writes it to secure cache',
    () async {
      final store = _MemorySecureStore();
      Map<String, dynamic>? submitted;
      final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
      addTearDown(() => server.close(force: true));
      server.listen((request) async {
        submitted = jsonDecode(await utf8.decoder.bind(request).join());
        request.response.headers.contentType = ContentType.json;
        request.response.write(jsonEncode(_activeEnvelope));
        await request.response.close();
      });
      final service = PermanentFundingAccountService(
        apiBaseUri: Uri.parse('http://127.0.0.1:${server.port}'),
        secureStore: store,
        currentUidProvider: () => 'student_1',
        idTokenProvider: () async => 'token_1',
      );
      addTearDown(service.dispose);

      final result = await service.activate(
        clientRequestId: 'pfa_123456789012',
        fullName: 'Ada Student',
        email: 'ada@example.com',
        identityType: 'nin',
        identityNumber: '12345678901',
        consentVersion: 'pfa-privacy-v1',
      );

      expect(result.isUsable, isTrue);
      expect(submitted?['identityNumber'], '12345678901');
      expect(submitted?['consentAccepted'], isTrue);
      expect(
        store.values.values.every((value) => !value.contains('12345678901')),
        isTrue,
      );
    },
  );

  test(
    'authorization failures never expose stale cached account details',
    () async {
      final store = _MemorySecureStore();
      await store.write(
        'wallet.permanentFundingAccount:student_1',
        jsonEncode({
          'status': 'active',
          'accountVersion': 1,
          'account': {
            'accountNumber': '1234567890',
            'bankName': 'Wema Bank',
            'accountName': 'DIGICAMP / ADA STUDENT',
            'currency': 'NGN',
          },
        }),
      );
      final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
      addTearDown(() => server.close(force: true));
      server.listen((request) async {
        request.response.statusCode = HttpStatus.unauthorized;
        request.response.headers.contentType = ContentType.json;
        request.response.write(jsonEncode({'error': 'Session expired.'}));
        await request.response.close();
      });
      final service = PermanentFundingAccountService(
        apiBaseUri: Uri.parse('http://127.0.0.1:${server.port}'),
        secureStore: store,
        currentUidProvider: () => 'student_1',
        idTokenProvider: () async => 'expired_token',
      );
      addTearDown(service.dispose);

      await expectLater(
        service.getAccount(),
        throwsA(
          isA<PermanentFundingAccountException>().having(
            (error) => error.statusCode,
            'statusCode',
            HttpStatus.unauthorized,
          ),
        ),
      );
      expect(store.values, isEmpty);
    },
  );

  test(
    'secure-cache failures never block authoritative account data',
    () async {
      final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
      addTearDown(() => server.close(force: true));
      server.listen((request) async {
        request.response.headers.contentType = ContentType.json;
        request.response.write(jsonEncode(_activeEnvelope));
        await request.response.close();
      });
      final service = PermanentFundingAccountService(
        apiBaseUri: Uri.parse('http://127.0.0.1:${server.port}'),
        secureStore: _FailingSecureStore(),
        currentUidProvider: () => 'student_1',
        idTokenProvider: () async => 'token_1',
      );
      addTearDown(service.dispose);

      final snapshot = await service.getAccount();
      expect(snapshot.isUsable, isTrue);
      await expectLater(service.clearCurrentUserCache(), completes);
    },
  );
}

const _activeEnvelope = {
  'permanentFundingAccount': {
    'status': 'active',
    'accountVersion': 1,
    'identityType': 'nin',
    'fractionalRemainderKobo': 0,
    'updatedAt': '2026-11-09T00:00:00.000Z',
    'account': {
      'accountNumber': '1234567890',
      'bankName': 'Wema Bank',
      'accountName': 'DIGICAMP / ADA STUDENT',
      'currency': 'NGN',
    },
  },
};

class _MemorySecureStore implements PermanentFundingSecureStore {
  final Map<String, String> values = {};

  @override
  Future<void> delete(String key) async => values.remove(key);

  @override
  Future<String?> read(String key) async => values[key];

  @override
  Future<void> write(String key, String value) async => values[key] = value;
}

class _FailingSecureStore implements PermanentFundingSecureStore {
  @override
  Future<void> delete(String key) => Future.error(StateError('unavailable'));

  @override
  Future<String?> read(String key) => Future.error(StateError('unavailable'));

  @override
  Future<void> write(String key, String value) =>
      Future.error(StateError('unavailable'));
}
