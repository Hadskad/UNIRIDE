import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:uniride/services/local_storage.dart';
import 'package:uniride/services/wallet_withdrawal_service.dart';

void main() {
  test('WalletWithdrawalResult parses review response from non-2xx body', () {
    final result = WalletWithdrawalResult.fromApiResponse(const {
      'error':
          'Withdrawal could not be sent. Your funds are held safely while support reviews it.',
      'withdrawal': {
        'withdrawalId': 'wd_1',
        'status': 'review_required',
        'amount': 1000,
        'feeAmount': 10,
        'netAmount': 990,
        'feePolicyVersion': 'withdrawal_fee_v1',
      },
    }, fallbackMessage: 'Withdrawal request failed.');

    expect(result, isNotNull);
    expect(result!.withdrawalId, 'wd_1');
    expect(result.status, 'review_required');
    expect(result.requiresSupportReview, isTrue);
    expect(result.amountNaira, 1000);
    expect(result.feeAmountNaira, 10);
    expect(result.netAmountNaira, 990);
    expect(result.feePolicyVersion, 'withdrawal_fee_v1');
    expect(
      result.message,
      'Withdrawal could not be sent. Your funds are held safely while support reviews it.',
    );
  });

  test('WalletWithdrawalResult parses funds-returned response', () {
    final result = WalletWithdrawalResult.fromApiResponse(const {
      'message':
          'Withdrawal could not be sent. Your funds have been returned to your wallet.',
      'withdrawal': {
        'withdrawalId': 'wd_2',
        'status': 'failed',
        'fundsReturnedAt': 'returned',
      },
    }, fallbackMessage: 'Withdrawal request failed.');

    expect(result, isNotNull);
    expect(result!.fundsReturned, isTrue);
    expect(
      result.message,
      'Withdrawal could not be sent. Your funds have been returned to your wallet.',
    );
  });

  test(
    'accepted recovery response retains the request for status lookup',
    () async {
      SharedPreferences.setMockInitialValues({});
      final storage = await LocalStorage.create();
      final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
      addTearDown(() => server.close(force: true));
      server.listen((request) async {
        final body = jsonDecode(await utf8.decoder.bind(request).join()) as Map;
        request.response.statusCode = HttpStatus.accepted;
        request.response.headers.contentType = ContentType.json;
        request.response.write(
          jsonEncode({
            'code': 'WITHDRAWAL_RECOVERY_PENDING',
            'message': 'Withdrawal processing.',
            'withdrawal': {
              'withdrawalId': 'wd_recovery',
              'clientRequestId': body['clientRequestId'],
              'bankAccountId': 'ba_1',
              'amount': 1000,
              'feeAmount': 10,
              'netAmount': 990,
              'feePolicyVersion': 'withdrawal_fee_v1',
              'status': 'processing',
            },
          }),
        );
        await request.response.close();
      });
      final service = WalletWithdrawalService(
        apiBaseUri: Uri.parse('http://${server.address.host}:${server.port}'),
        storage: storage,
        currentUidProvider: () => 'driver_1',
        idTokenProvider: () async => 'token',
      );

      final result = await service.requestWithdrawal(
        amountNaira: 1000,
        bankAccountId: 'ba_1',
        pin: '1234',
      );

      expect(result.status, 'processing');
      expect(result.isTerminal, isFalse);
      final pending = await service.readPendingWithdrawalAttempt();
      expect(pending, isNotNull);
      expect(pending!.clientRequestId, result.clientRequestId);
    },
  );

  test(
    'fetchWithdrawalQuote parses free-window metadata from the server',
    () async {
      final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
      addTearDown(() => server.close(force: true));
      server.listen((request) async {
        expect(request.method, 'GET');
        expect(request.uri.path, '/wallet/withdrawals/quote');
        expect(request.uri.queryParameters['amount'], '1000');
        expect(request.headers.value(kWithdrawalProtocolHeader), '3');
        request.response.headers.contentType = ContentType.json;
        request.response.write(
          jsonEncode({
            'amount': 1000,
            'currency': 'NGN',
            'feeAmount': 0,
            'netAmount': 1000,
            'feePolicyVersion': 'withdrawal_fee_free_window_v1',
            'timeZone': 'Africa/Lagos',
            'localDate': '2026-08-17',
            'localTime': '13:15',
            'isFreeWithdrawalWindow': true,
            'activeWindow': {
              'startTime': '13:00',
              'endTime': '13:30',
              'label': '1:00 PM - 1:30 PM WAT',
            },
            'freeWithdrawalWindows': [
              {
                'startTime': '13:00',
                'endTime': '13:30',
                'label': '1:00 PM - 1:30 PM WAT',
              },
              {
                'startTime': '19:00',
                'endTime': '19:30',
                'label': '7:00 PM - 7:30 PM WAT',
              },
            ],
          }),
        );
        await request.response.close();
      });

      final service = WalletWithdrawalService(
        apiBaseUri: Uri.parse('http://${server.address.host}:${server.port}'),
        currentUidProvider: () => 'driver_1',
        idTokenProvider: () async => 'token',
      );

      final quote = await service.fetchWithdrawalQuote(amountNaira: 1000);

      expect(quote.amountNaira, 1000);
      expect(quote.feeAmountNaira, 0);
      expect(quote.netAmountNaira, 1000);
      expect(quote.isFreeWithdrawalWindow, isTrue);
      expect(quote.feePolicyVersion, 'withdrawal_fee_free_window_v1');
      expect(quote.activeWindow?.label, '1:00 PM - 1:30 PM WAT');
      expect(quote.freeWithdrawalWindows, hasLength(2));
    },
  );

  test('fetchBankAccounts reuses the user-scoped local cache', () async {
    SharedPreferences.setMockInitialValues({});
    final storage = await LocalStorage.create();
    final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    addTearDown(() => server.close(force: true));
    var requestCount = 0;
    server.listen((request) async {
      requestCount += 1;
      expect(request.method, 'GET');
      expect(request.uri.path, '/drivers/bank-accounts');
      request.response.headers.contentType = ContentType.json;
      request.response.write(
        jsonEncode({
          'accounts': [
            {
              'bankAccountId': 'ba_1',
              'bankName': 'GTBank',
              'bankCode': '058',
              'accountNumberLast4': '6789',
              'accountName': 'Test Driver',
              'isVerified': true,
              'isDefault': true,
            },
          ],
        }),
      );
      await request.response.close();
    });

    WalletWithdrawalService createService() => WalletWithdrawalService(
      apiBaseUri: Uri.parse('http://${server.address.host}:${server.port}'),
      storage: storage,
      currentUidProvider: () => 'driver_1',
      idTokenProvider: () async => 'token',
    );

    final first = await createService().fetchBankAccounts();
    final second = await createService().fetchBankAccounts();

    expect(first.single.label, 'GTBank - ****6789');
    expect(second.single.bankAccountId, 'ba_1');
    expect(requestCount, 1);
    final preferences = await SharedPreferences.getInstance();
    final cacheKey = preferences.getKeys().singleWhere(
      (key) => key.startsWith('wallet_withdrawal_bank_accounts_v1.'),
    );
    final cached = jsonDecode(preferences.getString(cacheKey)!) as Map;
    expect(cached['version'], 1);
    expect(jsonEncode(cached), isNot(contains('0123456789')));

    final otherDriverService = WalletWithdrawalService(
      apiBaseUri: Uri.parse('http://${server.address.host}:${server.port}'),
      storage: storage,
      currentUidProvider: () => 'driver_2',
      idTokenProvider: () async => 'token',
    );
    await otherDriverService.fetchBankAccounts();
    expect(requestCount, 2);
  });

  test('saveBankAccount populates cache without a follow-up GET', () async {
    SharedPreferences.setMockInitialValues({});
    final storage = await LocalStorage.create();
    final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    addTearDown(() => server.close(force: true));
    var requestCount = 0;
    server.listen((request) async {
      requestCount += 1;
      expect(request.method, 'POST');
      expect(request.uri.path, '/drivers/bank-accounts');
      final body = jsonDecode(await utf8.decoder.bind(request).join()) as Map;
      expect(body['accountNumber'], '0123456789');
      request.response.headers.contentType = ContentType.json;
      request.response.write(
        jsonEncode({
          'account': {
            'bankAccountId': 'ba_saved',
            'bankName': 'Kuda',
            'bankCode': '090267',
            'accountNumberLast4': '6789',
            'accountName': 'Test Driver',
            'isVerified': true,
            'isDefault': true,
          },
        }),
      );
      await request.response.close();
    });

    final service = WalletWithdrawalService(
      apiBaseUri: Uri.parse('http://${server.address.host}:${server.port}'),
      storage: storage,
      currentUidProvider: () => 'driver_1',
      idTokenProvider: () async => 'token',
    );

    await service.saveBankAccount(
      bankName: 'Kuda',
      bankCode: '090267',
      accountNumber: '0123456789',
      accountName: 'Test Driver',
    );
    final accounts = await service.fetchBankAccounts();

    expect(accounts.single.bankAccountId, 'ba_saved');
    expect(accounts.single.label, 'Kuda - ****6789');
    expect(requestCount, 1);
  });

  test(
    'withdrawal attempt survives restart and clears after terminal lookup',
    () async {
      SharedPreferences.setMockInitialValues({});
      final storage = await LocalStorage.create();
      String? clientRequestId;
      final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
      addTearDown(() => server.close(force: true));
      server.listen((request) async {
        expect(request.headers.value(kWithdrawalProtocolHeader), '3');
        if (request.method == 'POST') {
          final body =
              jsonDecode(await utf8.decoder.bind(request).join()) as Map;
          clientRequestId = body['clientRequestId'] as String;
          request.response.statusCode = HttpStatus.created;
          request.response.headers.contentType = ContentType.json;
          request.response.write(
            jsonEncode({
              'message': 'Processing.',
              'withdrawal': {
                'withdrawalId': 'wd_1',
                'clientRequestId': clientRequestId,
                'bankAccountId': 'ba_1',
                'amount': 1000,
                'feeAmount': 10,
                'netAmount': 990,
                'feePolicyVersion': 'withdrawal_fee_v1',
                'status': 'processing',
              },
            }),
          );
        } else {
          expect(
            request.uri.path,
            '/wallet/withdrawals/status/$clientRequestId',
          );
          request.response.headers.contentType = ContentType.json;
          request.response.write(
            jsonEncode({
              'status': 'successful',
              'clientRequestId': clientRequestId,
              'terminal': true,
              'withdrawal': {
                'withdrawalId': 'wd_1',
                'clientRequestId': clientRequestId,
                'bankAccountId': 'ba_1',
                'amount': 1000,
                'feeAmount': 10,
                'netAmount': 990,
                'feePolicyVersion': 'withdrawal_fee_v1',
                'status': 'successful',
                'completedAt': 'completed',
              },
            }),
          );
        }
        await request.response.close();
      });
      final uri = Uri.parse('http://${server.address.host}:${server.port}');
      WalletWithdrawalService createService() => WalletWithdrawalService(
        apiBaseUri: uri,
        storage: storage,
        currentUidProvider: () => 'driver_1',
        idTokenProvider: () async => 'token',
      );

      await createService().requestWithdrawal(
        amountNaira: 1000,
        bankAccountId: 'ba_1',
        pin: '1234',
      );
      final pending = await createService().readPendingWithdrawalAttempt();
      expect(pending, isNotNull);
      expect(pending!.clientRequestId, clientRequestId);
      expect(pending.feeAmountNaira, 10);
      expect(pending.netAmountNaira, 990);
      expect(pending.feePolicyVersion, 'withdrawal_fee_v1');
      expect(pending.toJson().containsKey('pin'), isFalse);

      final recovery = await createService().recoverPendingWithdrawal();
      expect(recovery!.status, 'successful');
      expect(recovery.isTerminal, isTrue);
      expect(await createService().readPendingWithdrawalAttempt(), isNull);
    },
  );

  test('retry reuses the persisted request identifier', () async {
    SharedPreferences.setMockInitialValues({});
    final storage = await LocalStorage.create();
    await storage.setJsonMap('wallet_withdrawal_pending_v2.ZHJpdmVyXzE', {
      'clientRequestId': 'wd_persisted_12345678',
      'amountNaira': 1500,
      'bankAccountId': 'ba_1',
      'createdAtMs': 1,
      'updatedAtMs': 1,
      'requestSentAtMs': 1,
    });
    final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    addTearDown(() => server.close(force: true));
    server.listen((request) async {
      final body = jsonDecode(await utf8.decoder.bind(request).join()) as Map;
      expect(body['clientRequestId'], 'wd_persisted_12345678');
      request.response.statusCode = HttpStatus.created;
      request.response.headers.contentType = ContentType.json;
      request.response.write(
        jsonEncode({
          'withdrawal': {
            'withdrawalId': 'wd_2',
            'clientRequestId': body['clientRequestId'],
            'bankAccountId': 'ba_1',
            'amount': 1500,
            'status': 'processing',
          },
        }),
      );
      await request.response.close();
    });
    final service = WalletWithdrawalService(
      apiBaseUri: Uri.parse('http://${server.address.host}:${server.port}'),
      storage: storage,
      currentUidProvider: () => 'driver_1',
      idTokenProvider: () async => 'token',
    );

    await service.requestWithdrawal(
      amountNaira: 1500,
      bankAccountId: 'ba_1',
      pin: '1234',
    );

    expect(
      (await service.readPendingWithdrawalAttempt())!.clientRequestId,
      'wd_persisted_12345678',
    );
  });

  test(
    'active-withdrawal conflict adopts the server request identifier',
    () async {
      SharedPreferences.setMockInitialValues({});
      final storage = await LocalStorage.create();
      final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
      addTearDown(() => server.close(force: true));
      server.listen((request) async {
        request.response.statusCode = HttpStatus.conflict;
        request.response.headers.contentType = ContentType.json;
        request.response.write(
          jsonEncode({
            'code': 'ACTIVE_WITHDRAWAL_EXISTS',
            'error': 'A withdrawal is already in progress.',
            'withdrawal': {
              'withdrawalId': 'wd_existing',
              'clientRequestId': 'wd_existing_12345678',
              'bankAccountId': 'ba_existing',
              'amount': 1200,
              'status': 'processing',
            },
          }),
        );
        await request.response.close();
      });
      final service = WalletWithdrawalService(
        apiBaseUri: Uri.parse('http://${server.address.host}:${server.port}'),
        storage: storage,
        currentUidProvider: () => 'driver_1',
        idTokenProvider: () async => 'token',
      );

      final result = await service.requestWithdrawal(
        amountNaira: 1000,
        bankAccountId: 'ba_1',
        pin: '1234',
      );

      expect(result.withdrawalId, 'wd_existing');
      final pending = await service.readPendingWithdrawalAttempt();
      expect(pending!.clientRequestId, 'wd_existing_12345678');
      expect(pending.amountNaira, 1200);
      expect(pending.bankAccountId, 'ba_existing');
    },
  );

  test('socket failure retains the request identifier for recovery', () async {
    SharedPreferences.setMockInitialValues({});
    final storage = await LocalStorage.create();
    final closedServer = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    final port = closedServer.port;
    await closedServer.close(force: true);
    final service = WalletWithdrawalService(
      apiBaseUri: Uri.parse(
        'http://${InternetAddress.loopbackIPv4.address}:$port',
      ),
      storage: storage,
      currentUidProvider: () => 'driver_1',
      idTokenProvider: () async => 'token',
    );

    await expectLater(
      service.requestWithdrawal(
        amountNaira: 1000,
        bankAccountId: 'ba_1',
        pin: '1234',
      ),
      throwsA(isA<WalletWithdrawalStatusUnknownException>()),
    );

    expect(await service.readPendingWithdrawalAttempt(), isNotNull);
  });

  test('review-required conflict retains the request identifier', () async {
    SharedPreferences.setMockInitialValues({});
    final storage = await LocalStorage.create();
    final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    addTearDown(() => server.close(force: true));
    server.listen((request) async {
      request.response.statusCode = HttpStatus.conflict;
      request.response.headers.contentType = ContentType.json;
      request.response.write(
        jsonEncode({
          'code': 'WALLET_REVIEW_REQUIRED',
          'error': 'Withdrawal state requires review.',
        }),
      );
      await request.response.close();
    });
    final service = WalletWithdrawalService(
      apiBaseUri: Uri.parse('http://${server.address.host}:${server.port}'),
      storage: storage,
      currentUidProvider: () => 'driver_1',
      idTokenProvider: () async => 'token',
    );

    await expectLater(
      service.requestWithdrawal(
        amountNaira: 1000,
        bankAccountId: 'ba_1',
        pin: '1234',
      ),
      throwsA(
        isA<WalletWithdrawalException>().having(
          (error) => error.code,
          'code',
          'WALLET_REVIEW_REQUIRED',
        ),
      ),
    );

    expect(await service.readPendingWithdrawalAttempt(), isNotNull);
  });

  test('temporary status failure is marked retryable for recovery', () async {
    SharedPreferences.setMockInitialValues({});
    final storage = await LocalStorage.create();
    await storage.setJsonMap('wallet_withdrawal_pending_v2.ZHJpdmVyXzE', {
      'clientRequestId': 'wd_pending_12345678',
      'amountNaira': 1000,
      'bankAccountId': 'ba_1',
      'createdAtMs': 1,
      'updatedAtMs': 1,
      'requestSentAtMs': 1,
    });
    final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    addTearDown(() => server.close(force: true));
    server.listen((request) async {
      request.response.statusCode = HttpStatus.serviceUnavailable;
      request.response.headers.contentType = ContentType.json;
      request.response.write(jsonEncode({'error': 'Temporarily unavailable.'}));
      await request.response.close();
    });
    final service = WalletWithdrawalService(
      apiBaseUri: Uri.parse('http://${server.address.host}:${server.port}'),
      storage: storage,
      currentUidProvider: () => 'driver_1',
      idTokenProvider: () async => 'token',
    );

    final recovery = await service.recoverPendingWithdrawal();

    expect(recovery, isNotNull);
    expect(recovery!.status, 'unknown');
    expect(recovery.shouldRetry, isTrue);
    expect(await service.readPendingWithdrawalAttempt(), isNotNull);
  });

  test('permanent status failure is not retried automatically', () async {
    SharedPreferences.setMockInitialValues({});
    final storage = await LocalStorage.create();
    await storage.setJsonMap('wallet_withdrawal_pending_v2.ZHJpdmVyXzE', {
      'clientRequestId': 'wd_pending_12345678',
      'amountNaira': 1000,
      'bankAccountId': 'ba_1',
      'createdAtMs': 1,
      'updatedAtMs': 1,
      'requestSentAtMs': 1,
    });
    final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    addTearDown(() => server.close(force: true));
    server.listen((request) async {
      request.response.statusCode = HttpStatus.unauthorized;
      request.response.headers.contentType = ContentType.json;
      request.response.write(jsonEncode({'error': 'Authentication required.'}));
      await request.response.close();
    });
    final service = WalletWithdrawalService(
      apiBaseUri: Uri.parse('http://${server.address.host}:${server.port}'),
      storage: storage,
      currentUidProvider: () => 'driver_1',
      idTokenProvider: () async => 'token',
    );

    final recovery = await service.recoverPendingWithdrawal();

    expect(recovery, isNotNull);
    expect(recovery!.status, 'unknown');
    expect(recovery.shouldRetry, isFalse);
    expect(await service.readPendingWithdrawalAttempt(), isNotNull);
  });

  test('corrupt recovery state fails closed', () async {
    SharedPreferences.setMockInitialValues({
      'wallet_withdrawal_pending_v2.ZHJpdmVyXzE': '{invalid-json',
    });
    final storage = await LocalStorage.create();
    final service = WalletWithdrawalService(
      apiBaseUri: Uri.parse('https://api.example.test'),
      storage: storage,
      currentUidProvider: () => 'driver_1',
      idTokenProvider: () async => 'token',
    );

    await expectLater(
      service.readPendingWithdrawalAttempt(),
      throwsA(
        isA<WalletWithdrawalException>().having(
          (error) => error.code,
          'code',
          'WITHDRAWAL_RECOVERY_CORRUPT',
        ),
      ),
    );
    expect(
      storage.getString('wallet_withdrawal_pending_v2.ZHJpdmVyXzE'),
      '{invalid-json',
    );
  });

  test('failed status without reversal evidence remains non-terminal', () {
    final result = WalletWithdrawalResult.fromApiResponse(const {
      'withdrawal': {
        'withdrawalId': 'wd_review',
        'clientRequestId': 'wd_request_12345678',
        'status': 'failed',
      },
    }, fallbackMessage: 'Failed.');

    expect(result, isNotNull);
    expect(result!.isTerminal, isFalse);
    expect(result.fundsReturned, isFalse);
  });

  test('status response rejects a mismatched request identifier', () {
    final result = WalletWithdrawalStatusResult.fromJson(const {
      'status': 'processing',
      'clientRequestId': 'wd_request_12345678',
      'terminal': false,
      'withdrawal': {
        'withdrawalId': 'wd_1',
        'clientRequestId': 'wd_different_12345678',
        'status': 'processing',
      },
    });

    expect(result, isNull);
  });
}
