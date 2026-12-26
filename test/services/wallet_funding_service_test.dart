import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:uniride/services/local_storage.dart';
import 'package:uniride/services/wallet_funding_service.dart';

void main() {
  test(
    'exact funding receipt survives caching without changing zero credit',
    () {
      final wire = {
        'status': 'CREDITED',
        'requestedAmount': 1500,
        'creditedAmount': 0,
        'grossAmountKobo': 50,
        'digiCampFeeKobo': 0,
        'netDepositKobo': 50,
        'remainderBeforeKobo': 25,
        'remainderAfterKobo': 75,
      };
      final restored = FundingIntent.fromJson(
        FundingIntent.fromJson(wire).toJson(),
      );
      expect(restored.creditedAmountNaira, 0);
      expect(restored.grossAmountKobo, 50);
      expect(restored.netDepositKobo, 50);
      expect(restored.remainderBeforeKobo, 25);
      expect(restored.remainderAfterKobo, 75);
      expect(
        FundingIntent.fromJson({
          ...wire,
          'grossAmountKobo': 0.5,
        }).grossAmountKobo,
        isNull,
      );
      expect(
        FundingIntent.fromJson({
          ...wire,
          'remainderAfterKobo': 100,
        }).remainderAfterKobo,
        isNull,
      );
    },
  );

  test('funding intent parses cached instructions and terminal states', () {
    final intent = FundingIntent.fromJson({
      'intentId': 'fund_123',
      'depositId': 'deposit_123',
      'clientRequestId': 'request_123',
      'status': 'AWAITING_PAYMENT',
      'initiationState': 'COMPLETE',
      'requestedAmount': 1500,
      'payableAmount': 1500,
      'currency': 'NGN',
      'expiresAt': DateTime.now()
          .toUtc()
          .add(const Duration(minutes: 30))
          .toIso8601String(),
      'paymentInstructions': {
        'bankName': 'Wema Bank',
        'accountNumber': '1234567890',
      },
    });

    expect(intent.hasUsableInstructions, isTrue);
    expect(intent.isTerminal, isFalse);
    expect(intent.instructions?.accountNumber, '1234567890');
  });

  test(
    'successful initiation caches instructions per authenticated user',
    () async {
      SharedPreferences.setMockInitialValues({});
      final storage = await LocalStorage.create();
      final server = await _startServer((request, body) async {
        expect(request.method, 'POST');
        expect(request.uri.path, '/wallet/funding/intents');
        expect(
          request.headers.value(HttpHeaders.authorizationHeader),
          'Bearer token_1',
        );
        expect(body['amount'], 1500);
        return _intentEnvelope(
          clientRequestId: body['clientRequestId']! as String,
        );
      });
      addTearDown(() => server.close(force: true));
      final service = WalletFundingService(
        apiBaseUri: Uri.parse('http://127.0.0.1:${server.port}'),
        storage: storage,
        currentUidProvider: () => 'student_1',
        idTokenProvider: () async => 'token_1',
      );
      addTearDown(service.dispose);

      final intent = await service.initiateBankTransfer(amountNaira: 1500);

      expect(intent.status, FundingStatus.awaitingPayment);
      expect(service.readCachedIntent()?.intentId, 'fund_123');
      expect(service.readPendingInitiationAmount(), isNull);
    },
  );

  test(
    'ambiguous transport retry reuses the same client request identity',
    () async {
      SharedPreferences.setMockInitialValues({});
      final storage = await LocalStorage.create();
      final requestIds = <String>[];
      final contactEmails = <String?>[];
      var attempts = 0;
      final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
      server.listen((request) async {
        final body =
            jsonDecode(await utf8.decoder.bind(request).join())
                as Map<String, dynamic>;
        requestIds.add(body['clientRequestId']! as String);
        contactEmails.add(body['contactEmail'] as String?);
        attempts += 1;
        if (attempts == 1) {
          final socket = await request.response.detachSocket();
          socket.destroy();
          return;
        }
        request.response.headers.contentType = ContentType.json;
        request.response.write(
          jsonEncode(
            _intentEnvelope(
              clientRequestId: body['clientRequestId']! as String,
            ),
          ),
        );
        await request.response.close();
      });
      addTearDown(() => server.close(force: true));
      final service = WalletFundingService(
        apiBaseUri: Uri.parse('http://127.0.0.1:${server.port}'),
        storage: storage,
        currentUidProvider: () => 'student_1',
        idTokenProvider: () async => 'token_1',
      );
      addTearDown(service.dispose);

      await expectLater(
        service.initiateBankTransfer(
          amountNaira: 1500,
          contactEmail: 'phone.user@example.com',
        ),
        throwsA(
          isA<WalletFundingException>().having(
            (error) => error.outcomeUnknown,
            'outcomeUnknown',
            isTrue,
          ),
        ),
      );
      expect(service.readPendingInitiationAmount(), 1500);
      final preferences = await SharedPreferences.getInstance();
      expect(
        preferences.getString('wallet.funding.draft:student_1'),
        isNot(contains('phone.user@example.com')),
      );

      final recovered = await service.initiateBankTransfer(
        amountNaira: 1500,
        contactEmail: 'phone.user@example.com',
      );

      expect(recovered.status, FundingStatus.awaitingPayment);
      expect(requestIds, hasLength(2));
      expect(requestIds[1], requestIds[0]);
      expect(contactEmails, [
        'phone.user@example.com',
        'phone.user@example.com',
      ]);
    },
  );

  test(
    'a provider terminal envelope is retained even with a non-2xx status',
    () async {
      SharedPreferences.setMockInitialValues({});
      final storage = await LocalStorage.create();
      final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
      server.listen((request) async {
        final body =
            jsonDecode(await utf8.decoder.bind(request).join())
                as Map<String, dynamic>;
        request.response.statusCode = HttpStatus.unprocessableEntity;
        request.response.headers.contentType = ContentType.json;
        request.response.write(
          jsonEncode(
            _intentEnvelope(
              clientRequestId: body['clientRequestId']! as String,
              status: 'FAILED',
            ),
          ),
        );
        await request.response.close();
      });
      addTearDown(() => server.close(force: true));
      final service = WalletFundingService(
        apiBaseUri: Uri.parse('http://127.0.0.1:${server.port}'),
        storage: storage,
        currentUidProvider: () => 'student_1',
      );
      addTearDown(service.dispose);

      final intent = await service.initiateBankTransfer(amountNaira: 1500);

      expect(intent.status, FundingStatus.failed);
      expect(service.readCachedIntent()?.status, FundingStatus.failed);
    },
  );

  test(
    'a deterministic server rejection clears the local initiation draft',
    () async {
      SharedPreferences.setMockInitialValues({});
      final storage = await LocalStorage.create();
      var attempts = 0;
      final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
      server.listen((request) async {
        final body =
            jsonDecode(await utf8.decoder.bind(request).join())
                as Map<String, dynamic>;
        attempts += 1;
        request.response.headers.contentType = ContentType.json;
        if (attempts == 1) {
          request.response.statusCode = HttpStatus.serviceUnavailable;
          request.response.write(
            jsonEncode({
              'error': 'Bank-transfer funding is temporarily unavailable.',
              'code': 'FUNDING_METHOD_UNAVAILABLE',
            }),
          );
        } else {
          request.response.write(
            jsonEncode(
              _intentEnvelope(
                clientRequestId: body['clientRequestId']! as String,
              ),
            ),
          );
        }
        await request.response.close();
      });
      addTearDown(() => server.close(force: true));
      final service = WalletFundingService(
        apiBaseUri: Uri.parse('http://127.0.0.1:${server.port}'),
        storage: storage,
        currentUidProvider: () => 'student_1',
      );
      addTearDown(service.dispose);

      await expectLater(
        service.initiateBankTransfer(amountNaira: 1500),
        throwsA(
          isA<WalletFundingException>()
              .having((error) => error.statusCode, 'statusCode', 503)
              .having(
                (error) => error.code,
                'code',
                'FUNDING_METHOD_UNAVAILABLE',
              ),
        ),
      );
      expect(service.readPendingInitiationAmount(), isNull);

      final recovered = await service.initiateBankTransfer(amountNaira: 2000);
      expect(recovered.status, FundingStatus.awaitingPayment);
      expect(attempts, 2);
    },
  );

  test(
    'recovery returns active and attention intents without replacing cache',
    () async {
      SharedPreferences.setMockInitialValues({});
      final storage = await LocalStorage.create();
      final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
      server.listen((request) async {
        expect(request.method, 'GET');
        expect(request.uri.path, '/wallet/funding/recovery');
        request.response.headers.contentType = ContentType.json;
        request.response.write(
          jsonEncode({
            'activeIntent': _intentEnvelope(
              clientRequestId: 'request_active',
            )['intent'],
            'attentionIntent': {
              ...?_intentEnvelope(
                    clientRequestId: 'request_review',
                    status: 'REVIEW_REQUIRED',
                  )['intent']
                  as Map<String, Object?>?,
              'intentId': 'fund_review',
              'reviewCode': 'PAYMENT_UNRESOLVED',
              'reviewStage': 'POST_INSTRUCTIONS',
              'reviewMessage': 'This top-up needs a safe review.',
              'supportReference': 'DGF-safe-review',
              'attentionEligible': true,
            },
          }),
        );
        await request.response.close();
      });
      addTearDown(() => server.close(force: true));
      final service = WalletFundingService(
        apiBaseUri: Uri.parse('http://127.0.0.1:${server.port}'),
        storage: storage,
        currentUidProvider: () => 'student_1',
      );
      addTearDown(service.dispose);

      final recovery = await service.getRecovery();

      expect(recovery.activeIntent?.status, FundingStatus.awaitingPayment);
      expect(recovery.attentionIntent?.intentId, 'fund_review');
      expect(recovery.attentionIntent?.attentionEligible, isTrue);
      expect(service.readCachedIntent(), isNull);
    },
  );

  test('acknowledgement sends the explicit user action', () async {
    SharedPreferences.setMockInitialValues({});
    final storage = await LocalStorage.create();
    final server = await _startServer((request, body) async {
      expect(
        request.uri.path,
        '/wallet/funding/intents/fund_review/acknowledge',
      );
      expect(body, {'action': 'START_ANOTHER'});
      return {
        'intent': {
          ...?_intentEnvelope(
                clientRequestId: 'request_review',
                status: 'REVIEW_REQUIRED',
              )['intent']
              as Map<String, Object?>?,
          'intentId': 'fund_review',
          'userAcknowledgedAt': '2026-11-03T10:00:00.000Z',
          'attentionEligible': false,
        },
      };
    });
    addTearDown(() => server.close(force: true));
    final service = WalletFundingService(
      apiBaseUri: Uri.parse('http://127.0.0.1:${server.port}'),
      storage: storage,
      currentUidProvider: () => 'student_1',
    );
    addTearDown(service.dispose);

    final acknowledged = await service.acknowledgeIntent(
      'fund_review',
      action: 'START_ANOTHER',
    );

    expect(acknowledged.userAcknowledgedAt, isNotNull);
    expect(acknowledged.attentionEligible, isFalse);
  });

  test(
    'offline transfer confirmation survives restart and clears after API acknowledgement',
    () async {
      SharedPreferences.setMockInitialValues({});
      final storage = await LocalStorage.create();
      final intent = FundingIntent.fromJson(
        (_intentEnvelope(clientRequestId: 'request_queued')['intent']!
                as Map<String, Object?>)
            .cast<String, dynamic>(),
      );
      final firstService = WalletFundingService(
        apiBaseUri: null,
        storage: storage,
        currentUidProvider: () => 'student_1',
      );
      await firstService.queueTransferConfirmation(intent);
      firstService.dispose();

      final server = await _startServer((request, body) async {
        expect(request.method, 'POST');
        expect(request.uri.path, '/wallet/funding/intents/fund_123/check');
        expect(body, isEmpty);
        return {
          ..._intentEnvelope(clientRequestId: 'request_queued'),
          'verificationPending': true,
          'retryAfterMs': 7000,
        };
      });
      addTearDown(() => server.close(force: true));
      final recoveredService = WalletFundingService(
        apiBaseUri: Uri.parse('http://127.0.0.1:${server.port}'),
        storage: storage,
        currentUidProvider: () => 'student_1',
      );
      addTearDown(recoveredService.dispose);

      expect(
        recoveredService.readPendingTransferConfirmation()?.intentId,
        'fund_123',
      );
      await recoveredService.checkIntent('fund_123');

      expect(recoveredService.readPendingTransferConfirmation(), isNull);
      expect(recoveredService.lastServerRetryAfter, const Duration(seconds: 7));
      expect(recoveredService.apiReachable, isTrue);
    },
  );

  test(
    'transport failures are retryable and mark the API unreachable',
    () async {
      SharedPreferences.setMockInitialValues({});
      final storage = await LocalStorage.create();
      final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
      final port = server.port;
      await server.close(force: true);
      final service = WalletFundingService(
        apiBaseUri: Uri.parse('http://127.0.0.1:$port'),
        storage: storage,
        currentUidProvider: () => 'student_1',
      );
      addTearDown(service.dispose);

      await expectLater(
        service.getIntent('fund_123'),
        throwsA(
          isA<WalletFundingException>()
              .having((error) => error.retryable, 'retryable', isTrue)
              .having(
                (error) => error.transportFailure,
                'transportFailure',
                isTrue,
              ),
        ),
      );
      expect(service.apiReachable, isFalse);
    },
  );
}

Map<String, Object?> _intentEnvelope({
  required String clientRequestId,
  String status = 'AWAITING_PAYMENT',
}) {
  return {
    'intent': {
      'intentId': 'fund_123',
      'depositId': 'deposit_123',
      'clientRequestId': clientRequestId,
      'status': status,
      'initiationState': status == 'FAILED' ? 'PROVIDER_REJECTED' : 'COMPLETE',
      'requestedAmount': 1500,
      'payableAmount': status == 'FAILED' ? null : 1500,
      'currency': 'NGN',
      'expiresAt': status == 'FAILED'
          ? null
          : DateTime.now()
                .toUtc()
                .add(const Duration(minutes: 30))
                .toIso8601String(),
      'paymentInstructions': status == 'FAILED'
          ? null
          : {'bankName': 'Wema Bank', 'accountNumber': '1234567890'},
    },
  };
}

Future<HttpServer> _startServer(
  Future<Map<String, Object?>> Function(
    HttpRequest request,
    Map<String, dynamic> body,
  )
  handler,
) async {
  final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
  server.listen((request) async {
    final body =
        jsonDecode(await utf8.decoder.bind(request).join())
            as Map<String, dynamic>;
    final response = await handler(request, body);
    request.response.headers.contentType = ContentType.json;
    request.response.write(jsonEncode(response));
    await request.response.close();
  });
  return server;
}
