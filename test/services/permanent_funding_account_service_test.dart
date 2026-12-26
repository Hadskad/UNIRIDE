import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:uniride/services/permanent_funding_account_service.dart';

void main() {
  test('pending account metadata drives safe foreground handoff', () {
    final snapshot = PermanentFundingAccountSnapshot.fromEnvelope({
      'permanentFundingAccount': {
        'status': 'pending',
        'phase': 'background_confirmation',
        'message': 'We are still confirming your funding account.',
        'nextPollAfterMs': 7250,
        'foregroundDeadlineAt': '2026-11-21T00:00:00.000Z',
        'canLeave': true,
      },
    });

    expect(snapshot.status, PermanentFundingAccountStatus.pending);
    expect(snapshot.phase, PermanentFundingAccountPhase.backgroundConfirmation);
    expect(snapshot.nextPollAfter, const Duration(milliseconds: 7250));
    expect(snapshot.canLeave, isTrue);
    expect(snapshot.foregroundDeadlineAt, isNotNull);
  });

  test(
    'resumable account metadata exposes the safe user action and cooldown',
    () {
      final snapshot = PermanentFundingAccountSnapshot.fromEnvelope({
        'permanentFundingAccount': {
          'status': 'action_required',
          'message': 'Re-enter your NIN to safely resume this request.',
          'reasonCode': 'PFA_CONFIRMATION_UNAVAILABLE',
          'userAction': 'reenter_identity',
          'retryAfterMs': 12000,
        },
      });

      expect(snapshot.status, PermanentFundingAccountStatus.actionRequired);
      expect(snapshot.reasonCode, 'PFA_CONFIRMATION_UNAVAILABLE');
      expect(snapshot.userAction, PermanentFundingUserAction.reenterIdentity);
      expect(snapshot.retryAfter, const Duration(seconds: 12));
    },
  );

  test('active details are locally cached without identity data', () async {
    final store = _MemoryCacheStore();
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
      cacheStore: store,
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
  });

  test('offline reads fall back to the approved local account cache', () async {
    final store = _MemoryCacheStore();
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
    final closedServer = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    final port = closedServer.port;
    await closedServer.close(force: true);
    final service = PermanentFundingAccountService(
      apiBaseUri: Uri.parse('http://127.0.0.1:$port'),
      cacheStore: store,
      currentUidProvider: () => 'student_1',
      idTokenProvider: () async => 'token_1',
    );
    addTearDown(service.dispose);

    final snapshot = await service.getAccount();

    expect(snapshot.isUsable, isTrue);
    expect(snapshot.fromLocalCache, isTrue);
    expect(snapshot.fractionalRemainderKobo, 25);
  });

  test(
    'activation transmits identity once and never writes it to local cache',
    () async {
      final store = _MemoryCacheStore();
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
        cacheStore: store,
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
    'activation uses the authenticated alias when contact email is skipped',
    () async {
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
        cacheStore: _MemoryCacheStore(),
        currentUidProvider: () => 'student_1',
        currentEmailProvider: () => 'student-v1-secret@project.firebaseapp.com',
        idTokenProvider: () async => 'token_1',
      );
      addTearDown(service.dispose);

      await service.activate(
        clientRequestId: 'pfa_123456789012',
        fullName: 'Ada Student',
        email: '',
        identityType: 'nin',
        identityNumber: '12345678901',
        consentVersion: 'pfa-privacy-v1',
      );

      expect(submitted?['email'], 'student-v1-secret@project.firebaseapp.com');
    },
  );

  test(
    'authorization failures never expose stale cached account details',
    () async {
      final store = _MemoryCacheStore();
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
        cacheStore: store,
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
    'linked BVN errors are explicit but never expose account details',
    () async {
      final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
      addTearDown(() => server.close(force: true));
      server.listen((request) async {
        await request.drain<void>();
        request.response.statusCode = HttpStatus.conflict;
        request.response.headers.contentType = ContentType.json;
        request.response.write(
          jsonEncode({
            'error': 'Identity belongs to alice@example.com.',
            'code': 'PFA_BVN_ALREADY_LINKED',
          }),
        );
        await request.response.close();
      });
      final service = PermanentFundingAccountService(
        apiBaseUri: Uri.parse('http://127.0.0.1:${server.port}'),
        cacheStore: _MemoryCacheStore(),
        currentUidProvider: () => 'student_1',
        idTokenProvider: () async => 'token_1',
      );
      addTearDown(service.dispose);

      await expectLater(
        service.activate(
          clientRequestId: 'pfa_123456789012',
          fullName: 'Ada Student',
          email: 'ada@example.com',
          identityType: 'bvn',
          identityNumber: '12345678901',
          consentVersion: 'pfa-privacy-v2',
        ),
        throwsA(
          isA<PermanentFundingAccountException>()
              .having((error) => error.code, 'code', 'PFA_BVN_ALREADY_LINKED')
              .having(
                (error) => error.message,
                'message',
                'This BVN is already linked to another DigiCamp account. Sign in to the account that originally used it, or contact support.',
              )
              .having(
                (error) => error.message.contains('alice'),
                'sensitive details',
                false,
              ),
        ),
      );
    },
  );

  test('provider throttling preserves the server retry window', () async {
    final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    addTearDown(() => server.close(force: true));
    server.listen((request) async {
      await request.drain<void>();
      request.response.statusCode = HttpStatus.tooManyRequests;
      request.response.headers.set(HttpHeaders.retryAfterHeader, '12');
      request.response.headers.contentType = ContentType.json;
      request.response.write(
        jsonEncode({
          'error': 'internal provider details',
          'code': 'PFA_PROVIDER_BUSY',
        }),
      );
      await request.response.close();
    });
    final service = PermanentFundingAccountService(
      apiBaseUri: Uri.parse('http://127.0.0.1:${server.port}'),
      cacheStore: _MemoryCacheStore(),
      currentUidProvider: () => 'student_1',
      idTokenProvider: () async => 'token_1',
    );
    addTearDown(service.dispose);

    await expectLater(
      service.activate(
        clientRequestId: 'pfa_123456789012',
        fullName: 'Ada Student',
        email: 'ada@example.com',
        identityType: 'nin',
        identityNumber: '12345678901',
        consentVersion: 'pfa-privacy-v2',
      ),
      throwsA(
        isA<PermanentFundingAccountException>()
            .having((error) => error.code, 'code', 'PFA_PROVIDER_BUSY')
            .having(
              (error) => error.retryAfter,
              'retryAfter',
              const Duration(seconds: 12),
            )
            .having(
              (error) => error.message,
              'safe message',
              'Flutterwave is busy right now. Wait a moment and try again.',
            ),
      ),
    );
  });

  test('local-cache failures never block authoritative account data', () async {
    final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    addTearDown(() => server.close(force: true));
    server.listen((request) async {
      request.response.headers.contentType = ContentType.json;
      request.response.write(jsonEncode(_activeEnvelope));
      await request.response.close();
    });
    final service = PermanentFundingAccountService(
      apiBaseUri: Uri.parse('http://127.0.0.1:${server.port}'),
      cacheStore: _FailingCacheStore(),
      currentUidProvider: () => 'student_1',
      idTokenProvider: () async => 'token_1',
    );
    addTearDown(service.dispose);

    final snapshot = await service.getAccount();
    expect(snapshot.isUsable, isTrue);
    await expectLater(service.clearCurrentUserCache(), completes);
  });

  test(
    'legacy encrypted cache migrates once to ordinary local storage',
    () async {
      final cache = _MemoryCacheStore();
      final legacyStore = _MemorySecureStore();
      const key = 'wallet.permanentFundingAccount:student_1';
      await legacyStore.write(
        key,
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
      final service = PermanentFundingAccountService(
        apiBaseUri: null,
        cacheStore: cache,
        secureStore: legacyStore,
        currentUidProvider: () => 'student_1',
      );
      addTearDown(service.dispose);

      final snapshot = await service.readCachedAccount();

      expect(snapshot?.isUsable, isTrue);
      expect(snapshot?.fromLocalCache, isTrue);
      expect(cache.values[key], contains('1234567890'));
      expect(legacyStore.values, isEmpty);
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

class _MemoryCacheStore implements PermanentFundingCacheStore {
  final Map<String, String> values = {};

  @override
  Future<void> delete(String key) async => values.remove(key);

  @override
  Future<String?> read(String key) async => values[key];

  @override
  Future<void> write(String key, String value) async => values[key] = value;
}

class _MemorySecureStore implements PermanentFundingSecureStore {
  final Map<String, String> values = {};

  @override
  Future<void> delete(String key) async => values.remove(key);

  @override
  Future<String?> read(String key) async => values[key];

  @override
  Future<void> write(String key, String value) async => values[key] = value;
}

class _FailingCacheStore implements PermanentFundingCacheStore {
  @override
  Future<void> delete(String key) => Future.error(StateError('unavailable'));

  @override
  Future<String?> read(String key) => Future.error(StateError('unavailable'));

  @override
  Future<void> write(String key, String value) =>
      Future.error(StateError('unavailable'));
}
