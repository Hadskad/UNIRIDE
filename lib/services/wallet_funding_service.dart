import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:math';

import 'package:firebase_auth/firebase_auth.dart';

import 'local_storage.dart';

enum FundingStatus {
  initiating,
  awaitingPayment,
  verifying,
  credited,
  failed,
  expiredInstructions,
  reviewRequired,
}

FundingStatus _fundingStatusFromWire(Object? value) {
  return switch ((value ?? '').toString().trim().toUpperCase()) {
    'AWAITING_PAYMENT' => FundingStatus.awaitingPayment,
    'VERIFYING' => FundingStatus.verifying,
    'CREDITED' => FundingStatus.credited,
    'FAILED' => FundingStatus.failed,
    'EXPIRED_INSTRUCTIONS' => FundingStatus.expiredInstructions,
    'REVIEW_REQUIRED' => FundingStatus.reviewRequired,
    _ => FundingStatus.initiating,
  };
}

String _fundingStatusToWire(FundingStatus value) {
  return switch (value) {
    FundingStatus.initiating => 'INITIATING',
    FundingStatus.awaitingPayment => 'AWAITING_PAYMENT',
    FundingStatus.verifying => 'VERIFYING',
    FundingStatus.credited => 'CREDITED',
    FundingStatus.failed => 'FAILED',
    FundingStatus.expiredInstructions => 'EXPIRED_INSTRUCTIONS',
    FundingStatus.reviewRequired => 'REVIEW_REQUIRED',
  };
}

class FundingInstructions {
  const FundingInstructions({
    required this.bankName,
    required this.accountNumber,
    this.note,
  });

  factory FundingInstructions.fromJson(Map<String, dynamic> json) {
    return FundingInstructions(
      bankName: (json['bankName'] ?? '').toString().trim(),
      accountNumber: (json['accountNumber'] ?? '').toString().trim(),
      note: _optionalString(json['note']),
    );
  }

  final String bankName;
  final String accountNumber;
  final String? note;

  Map<String, dynamic> toJson() => {
    'bankName': bankName,
    'accountNumber': accountNumber,
    if (note != null) 'note': note,
  };
}

class FundingIntent {
  const FundingIntent({
    required this.intentId,
    required this.depositId,
    required this.clientRequestId,
    required this.status,
    required this.initiationState,
    required this.requestedAmountNaira,
    required this.currency,
    this.payableAmountNaira,
    this.creditedAmountNaira,
    this.grossAmountKobo,
    this.digiCampFeeKobo,
    this.netDepositKobo,
    this.remainderBeforeKobo,
    this.remainderAfterKobo,
    this.instructions,
    this.reviewReason,
    this.reviewCode,
    this.reviewStage,
    this.reviewMessage,
    this.supportReference,
    this.attentionEligible = false,
    this.failureReason,
    this.createdAt,
    this.updatedAt,
    this.expiresAt,
    this.creditedAt,
    this.userAcknowledgedAt,
    this.reviewOpenedAt,
    this.reviewResolvedAt,
    this.reviewResolution,
    this.cachedAt,
  });

  factory FundingIntent.fromJson(Map<String, dynamic> json) {
    final instructionsRaw = json['paymentInstructions'];
    return FundingIntent(
      intentId: (json['intentId'] ?? '').toString().trim(),
      depositId: (json['depositId'] ?? '').toString().trim(),
      clientRequestId: (json['clientRequestId'] ?? '').toString().trim(),
      status: _fundingStatusFromWire(json['status']),
      initiationState: (json['initiationState'] ?? 'CREATING').toString(),
      requestedAmountNaira: _requiredInt(json['requestedAmount']),
      payableAmountNaira: _optionalInt(json['payableAmount']),
      creditedAmountNaira: _optionalInt(json['creditedAmount']),
      grossAmountKobo: _optionalKobo(json['grossAmountKobo']),
      digiCampFeeKobo: _optionalKobo(json['digiCampFeeKobo']),
      netDepositKobo: _optionalKobo(json['netDepositKobo']),
      remainderBeforeKobo: _optionalKobo(json['remainderBeforeKobo'], max: 99),
      remainderAfterKobo: _optionalKobo(json['remainderAfterKobo'], max: 99),
      currency: (json['currency'] ?? 'NGN').toString().trim(),
      instructions: instructionsRaw is Map
          ? FundingInstructions.fromJson(
              instructionsRaw.cast<String, dynamic>(),
            )
          : null,
      reviewReason: _optionalString(json['reviewReason']),
      reviewCode: _optionalString(json['reviewCode']),
      reviewStage: _optionalString(json['reviewStage']),
      reviewMessage:
          _optionalString(json['reviewMessage']) ??
          _optionalString(json['reviewReason']),
      supportReference: _optionalString(json['supportReference']),
      attentionEligible: json['attentionEligible'] == true,
      failureReason: _optionalString(json['failureReason']),
      createdAt: _optionalDate(json['createdAt']),
      updatedAt: _optionalDate(json['updatedAt']),
      expiresAt: _optionalDate(json['expiresAt']),
      creditedAt: _optionalDate(json['creditedAt']),
      userAcknowledgedAt: _optionalDate(json['userAcknowledgedAt']),
      reviewOpenedAt: _optionalDate(json['reviewOpenedAt']),
      reviewResolvedAt: _optionalDate(json['reviewResolvedAt']),
      reviewResolution: _optionalString(json['reviewResolution']),
      cachedAt: _optionalDate(json['cachedAt']),
    );
  }

  final String intentId;
  final String depositId;
  final String clientRequestId;
  final FundingStatus status;
  final String initiationState;
  final int requestedAmountNaira;
  final int? payableAmountNaira;
  final int? creditedAmountNaira;
  final int? grossAmountKobo;
  final int? digiCampFeeKobo;
  final int? netDepositKobo;
  final int? remainderBeforeKobo;
  final int? remainderAfterKobo;
  final String currency;
  final FundingInstructions? instructions;
  final String? reviewReason;
  final String? reviewCode;
  final String? reviewStage;
  final String? reviewMessage;
  final String? supportReference;
  final bool attentionEligible;
  final String? failureReason;
  final DateTime? createdAt;
  final DateTime? updatedAt;
  final DateTime? expiresAt;
  final DateTime? creditedAt;
  final DateTime? userAcknowledgedAt;
  final DateTime? reviewOpenedAt;
  final DateTime? reviewResolvedAt;
  final String? reviewResolution;
  final DateTime? cachedAt;

  bool get hasUsableInstructions {
    final expiry = expiresAt;
    return status == FundingStatus.awaitingPayment &&
        instructions != null &&
        expiry != null &&
        expiry.isAfter(DateTime.now().toUtc());
  }

  bool get isTerminal =>
      status == FundingStatus.credited ||
      status == FundingStatus.failed ||
      status == FundingStatus.reviewRequired;

  Map<String, dynamic> toJson() => {
    'intentId': intentId,
    'depositId': depositId,
    'clientRequestId': clientRequestId,
    'status': _fundingStatusToWire(status),
    'initiationState': initiationState,
    'requestedAmount': requestedAmountNaira,
    'payableAmount': payableAmountNaira,
    'creditedAmount': creditedAmountNaira,
    'grossAmountKobo': grossAmountKobo,
    'digiCampFeeKobo': digiCampFeeKobo,
    'netDepositKobo': netDepositKobo,
    'remainderBeforeKobo': remainderBeforeKobo,
    'remainderAfterKobo': remainderAfterKobo,
    'currency': currency,
    'paymentInstructions': instructions?.toJson(),
    'reviewReason': reviewReason,
    'reviewCode': reviewCode,
    'reviewStage': reviewStage,
    'reviewMessage': reviewMessage,
    'supportReference': supportReference,
    'attentionEligible': attentionEligible,
    'failureReason': failureReason,
    'createdAt': createdAt?.toUtc().toIso8601String(),
    'updatedAt': updatedAt?.toUtc().toIso8601String(),
    'expiresAt': expiresAt?.toUtc().toIso8601String(),
    'creditedAt': creditedAt?.toUtc().toIso8601String(),
    'userAcknowledgedAt': userAcknowledgedAt?.toUtc().toIso8601String(),
    'reviewOpenedAt': reviewOpenedAt?.toUtc().toIso8601String(),
    'reviewResolvedAt': reviewResolvedAt?.toUtc().toIso8601String(),
    'reviewResolution': reviewResolution,
    'cachedAt': DateTime.now().toUtc().toIso8601String(),
  };
}

class FundingRecovery {
  const FundingRecovery({this.activeIntent, this.attentionIntent});

  final FundingIntent? activeIntent;
  final FundingIntent? attentionIntent;
}

class PendingFundingConfirmation {
  const PendingFundingConfirmation({
    required this.intentId,
    required this.depositId,
    required this.recordedAt,
  });

  final String intentId;
  final String depositId;
  final DateTime recordedAt;
}

class WalletFundingException implements Exception {
  const WalletFundingException(
    this.message, {
    this.code,
    this.outcomeUnknown = false,
    this.statusCode,
    this.retryable = false,
    this.transportFailure = false,
    this.retryAfter,
  });

  final String message;
  final String? code;
  final bool outcomeUnknown;
  final int? statusCode;
  final bool retryable;
  final bool transportFailure;
  final Duration? retryAfter;

  @override
  String toString() => message;
}

class WalletFundingService {
  WalletFundingService({
    required Uri? apiBaseUri,
    required LocalStorage storage,
    FirebaseAuth? auth,
    String? Function()? currentUidProvider,
    Future<String?> Function()? idTokenProvider,
    HttpClient? httpClient,
  }) : _apiBaseUri = apiBaseUri,
       _storage = storage,
       _auth = auth,
       _currentUidProvider = currentUidProvider,
       _idTokenProvider = idTokenProvider,
       _httpClient = httpClient ?? HttpClient(),
       _ownsHttpClient = httpClient == null;

  final Uri? _apiBaseUri;
  final LocalStorage _storage;
  final FirebaseAuth? _auth;
  final String? Function()? _currentUidProvider;
  final Future<String?> Function()? _idTokenProvider;
  final HttpClient _httpClient;
  final bool _ownsHttpClient;
  bool? _apiReachable;
  Duration? _lastServerRetryAfter;

  String? get _uid => _currentUidProvider?.call() ?? _auth?.currentUser?.uid;
  String _activeKey(String uid) => 'wallet.funding.active:$uid';
  String _draftKey(String uid) => 'wallet.funding.draft:$uid';
  String _confirmationKey(String uid) => 'wallet.funding.confirmation:$uid';

  /// `null` until an API request has completed or failed. Connectivity state
  /// remains a scheduling hint; this value reflects actual DigiCamp API I/O.
  bool? get apiReachable => _apiReachable;

  Duration? get lastServerRetryAfter => _lastServerRetryAfter;

  bool get requiresContactEmail {
    final email = _auth?.currentUser?.email?.trim() ?? '';
    return RegExp(
      r'^(?:driver|student)-v\d+-[a-z0-9_-]+@.+\.firebaseapp\.com$',
      caseSensitive: false,
    ).hasMatch(email);
  }

  int? readPendingInitiationAmount() {
    final uid = _uid;
    if (uid == null) return null;
    return _optionalInt(_readStoredJson(_draftKey(uid))?['amount']);
  }

  Future<FundingIntent> initiateBankTransfer({
    required int amountNaira,
    String? contactEmail,
  }) async {
    final uid = _uid;
    if (uid == null) {
      throw const WalletFundingException('Sign in to fund your wallet.');
    }
    final draft = _readStoredJson(_draftKey(uid));
    final draftAmount = _optionalInt(draft?['amount']);
    final draftRequestId = _optionalString(draft?['clientRequestId']);
    if (draftRequestId != null && draftAmount != amountNaira) {
      throw const WalletFundingException(
        'A previous funding request still needs to be recovered before starting another one.',
        code: 'FUNDING_INITIATION_RECOVERY_REQUIRED',
        outcomeUnknown: true,
      );
    }
    final requestId = draftRequestId ?? _generateClientRequestId();
    await _storage.setJsonMap(_draftKey(uid), {
      'clientRequestId': requestId,
      'amount': amountNaira,
      'createdAt':
          _optionalString(draft?['createdAt']) ??
          DateTime.now().toUtc().toIso8601String(),
    });
    try {
      final decoded = await _request(
        method: 'POST',
        path: 'wallet/funding/intents',
        operation: _FundingOperation.initiation,
        body: {
          'amount': amountNaira,
          'currency': 'NGN',
          'method': 'bank_transfer',
          'clientRequestId': requestId,
          if (contactEmail?.trim().isNotEmpty == true)
            'contactEmail': contactEmail!.trim(),
        },
      );
      final intent = _intentFromEnvelope(
        decoded,
        outcomeUnknownOnInvalid: true,
      );
      await _cacheIntent(uid, intent);
      return intent;
    } on WalletFundingException catch (error) {
      // A complete HTTP error response without an intent envelope means the
      // server rejected the request before returning usable provider state.
      // It is safe to discard this draft so the user is not pinned to an
      // amount that was never accepted. Ambiguous transport/response failures
      // keep the draft and reuse its request identity.
      if (error.statusCode != null) {
        try {
          await _storage.remove(_draftKey(uid));
        } catch (_) {
          // Preserve the original server error if best-effort cleanup fails.
        }
      }
      rethrow;
    } on SocketException {
      throw const WalletFundingException(
        'We could not confirm whether your request reached DigiCamp. Checking the same request is safe.',
        outcomeUnknown: true,
      );
    } on HttpException {
      throw const WalletFundingException(
        'We could not confirm your funding request. Try checking again when connected.',
        outcomeUnknown: true,
      );
    } on IOException {
      throw const WalletFundingException(
        'We could not confirm your funding request. Recovering the same request is safe.',
        outcomeUnknown: true,
      );
    } on TimeoutException {
      throw const WalletFundingException(
        'The request timed out before we could confirm the result. Recovering the same request is safe.',
        outcomeUnknown: true,
      );
    }
  }

  Future<FundingIntent> getIntent(String intentId) async {
    final decoded = await _request(
      method: 'GET',
      path: 'wallet/funding/intents/${Uri.encodeComponent(intentId)}',
      operation: _FundingOperation.statusRead,
    );
    final intent = _intentFromEnvelope(decoded);
    final uid = _uid;
    if (uid != null) await _cacheIntent(uid, intent);
    return intent;
  }

  Future<FundingIntent> fetchIntentDetails(String intentId) async {
    final decoded = await _request(
      method: 'GET',
      path: 'wallet/funding/intents/${Uri.encodeComponent(intentId)}',
      operation: _FundingOperation.statusRead,
    );
    return _intentFromEnvelope(decoded);
  }

  Future<FundingRecovery> getRecovery() async {
    final decoded = await _request(
      method: 'GET',
      path: 'wallet/funding/recovery',
      operation: _FundingOperation.statusRead,
    );
    FundingIntent? parse(Object? value) {
      if (value is! Map) return null;
      final intent = FundingIntent.fromJson(value.cast<String, dynamic>());
      return intent.intentId.isEmpty ? null : intent;
    }

    return FundingRecovery(
      activeIntent: parse(decoded['activeIntent']),
      attentionIntent: parse(decoded['attentionIntent']),
    );
  }

  Future<List<FundingIntent>> listUnresolved() async {
    final decoded = await _request(
      method: 'GET',
      path: 'wallet/funding/intents',
      operation: _FundingOperation.statusRead,
      query: const {'scope': 'unresolved', 'limit': '10'},
    );
    final values = decoded['intents'];
    if (values is! List) {
      throw const WalletFundingException(
        'Funding status response was invalid.',
      );
    }
    final intents = values
        .whereType<Map>()
        .map((value) => FundingIntent.fromJson(value.cast<String, dynamic>()))
        .where((intent) => intent.intentId.isNotEmpty)
        .toList(growable: false);
    return intents;
  }

  Future<FundingIntent> acknowledgeIntent(
    String intentId, {
    required String action,
  }) async {
    final decoded = await _request(
      method: 'POST',
      path:
          'wallet/funding/intents/${Uri.encodeComponent(intentId)}/acknowledge',
      operation: _FundingOperation.mutation,
      body: {'action': action},
    );
    return _intentFromEnvelope(decoded);
  }

  Future<FundingIntent> checkIntent(String intentId) async {
    _lastServerRetryAfter = null;
    final decoded = await _request(
      method: 'POST',
      path: 'wallet/funding/intents/${Uri.encodeComponent(intentId)}/check',
      operation: _FundingOperation.manualCheck,
      body: const {},
    );
    _lastServerRetryAfter = _retryAfterFromEnvelope(decoded);
    final intent = _intentFromEnvelope(decoded);
    final uid = _uid;
    if (uid != null) {
      await _cacheIntent(uid, intent);
      await _clearConfirmationIfMatching(uid, intent.intentId);
    }
    return intent;
  }

  PendingFundingConfirmation? readPendingTransferConfirmation() {
    final uid = _uid;
    if (uid == null) return null;
    final json = _readStoredJson(_confirmationKey(uid));
    final intentId = _optionalString(json?['intentId']);
    final depositId = _optionalString(json?['depositId']);
    final recordedAt = _optionalDate(json?['recordedAt']);
    if (intentId == null || depositId == null || recordedAt == null) {
      return null;
    }
    return PendingFundingConfirmation(
      intentId: intentId,
      depositId: depositId,
      recordedAt: recordedAt,
    );
  }

  bool hasPendingTransferConfirmation(String intentId) =>
      readPendingTransferConfirmation()?.intentId == intentId;

  /// Durably records the user's assertion before any network request. A
  /// later check is idempotent and can safely be replayed after reconnect or
  /// process restart until the API acknowledges it.
  Future<void> queueTransferConfirmation(FundingIntent intent) async {
    final uid = _uid;
    if (uid == null) {
      throw const WalletFundingException('Sign in to confirm your transfer.');
    }
    final saved = await _storage.setJsonMapChecked(_confirmationKey(uid), {
      'intentId': intent.intentId,
      'depositId': intent.depositId,
      'recordedAt': DateTime.now().toUtc().toIso8601String(),
    });
    if (!saved) {
      throw const WalletFundingException(
        'We could not safely save your confirmation. Please try again.',
        code: 'FUNDING_CONFIRMATION_NOT_SAVED',
        retryable: true,
      );
    }
  }

  Future<void> clearPendingTransferConfirmation(String intentId) async {
    final uid = _uid;
    if (uid == null) return;
    await _clearConfirmationIfMatching(uid, intentId);
  }

  FundingIntent? readCachedIntent() {
    final uid = _uid;
    if (uid == null) return null;
    final json = _readStoredJson(_activeKey(uid));
    if (json == null) return null;
    try {
      return FundingIntent.fromJson(json);
    } catch (_) {
      return null;
    }
  }

  Future<void> clearCurrentUserCache() async {
    final uid = _uid;
    if (uid == null) return;
    await _storage.remove(_activeKey(uid));
    await _storage.remove(_draftKey(uid));
    await _storage.remove(_confirmationKey(uid));
  }

  Future<void> dismissCachedIntent() async {
    final uid = _uid;
    if (uid == null) return;
    final cachedIntentId = readCachedIntent()?.intentId;
    await _storage.remove(_activeKey(uid));
    if (cachedIntentId != null) {
      await _clearConfirmationIfMatching(uid, cachedIntentId);
    }
  }

  void dispose() {
    if (_ownsHttpClient) _httpClient.close(force: true);
  }

  Future<void> _cacheIntent(String uid, FundingIntent intent) async {
    await _storage.setJsonMap(_activeKey(uid), intent.toJson());
    if (intent.status != FundingStatus.initiating) {
      final draft = _readStoredJson(_draftKey(uid));
      if (_optionalString(draft?['clientRequestId']) ==
          intent.clientRequestId) {
        await _storage.remove(_draftKey(uid));
      }
    }
    if (intent.isTerminal ||
        intent.status == FundingStatus.expiredInstructions) {
      await _clearConfirmationIfMatching(uid, intent.intentId);
    }
  }

  Future<void> _clearConfirmationIfMatching(String uid, String intentId) async {
    final pending = _readStoredJson(_confirmationKey(uid));
    if (_optionalString(pending?['intentId']) == intentId) {
      await _storage.remove(_confirmationKey(uid));
    }
  }

  Map<String, dynamic>? _readStoredJson(String key) {
    try {
      return _storage.getJsonMap(key);
    } catch (_) {
      return null;
    }
  }

  Future<Map<String, dynamic>> _request({
    required String method,
    required String path,
    required _FundingOperation operation,
    Map<String, String>? query,
    Map<String, Object?>? body,
  }) async {
    final base = _apiBaseUri;
    if (base == null) {
      throw const WalletFundingException(
        'Wallet funding is not configured.',
        code: 'FUNDING_SERVICE_UNAVAILABLE',
      );
    }
    final uri = base.replace(
      path: base.path.endsWith('/')
          ? '${base.path}$path'
          : '${base.path}/$path',
      queryParameters: query,
    );
    final profile = _requestProfile(operation);
    HttpClientRequest? request;
    try {
      request = method == 'GET'
          ? await _httpClient.getUrl(uri).timeout(profile.connect)
          : await _httpClient.postUrl(uri).timeout(profile.connect);
      request.headers.contentType = ContentType.json;
      final token = _idTokenProvider == null
          ? await _auth?.currentUser?.getIdToken().timeout(profile.connect)
          : await _idTokenProvider().timeout(profile.connect);
      if (token != null && token.isNotEmpty) {
        request.headers.set(HttpHeaders.authorizationHeader, 'Bearer $token');
      }
      if (body != null) {
        request.add(utf8.encode(jsonEncode(body)));
      }
      final response = await request.close().timeout(profile.response);
      _apiReachable = true;
      final bytes = await response
          .fold<List<int>>(
            <int>[],
            (accumulator, chunk) => accumulator..addAll(chunk),
          )
          .timeout(profile.body);
      final Object? decoded = bytes.isEmpty
          ? null
          : jsonDecode(utf8.decode(bytes, allowMalformed: true));
      if (response.statusCode < 200 || response.statusCode >= 300) {
        final map = decoded is Map ? decoded : const {};
        if (map['intent'] is Map) {
          return map.cast<String, dynamic>();
        }
        throw WalletFundingException(
          _optionalString(map['error']) ??
              'Unable to complete funding request.',
          code: _optionalString(map['code']),
          statusCode: response.statusCode,
          retryable:
              response.statusCode == HttpStatus.requestTimeout ||
              response.statusCode == HttpStatus.tooManyRequests ||
              response.statusCode >= HttpStatus.internalServerError,
          retryAfter: _retryAfterFromEnvelope(map.cast<String, dynamic>()),
        );
      }
      if (decoded is! Map) {
        throw WalletFundingException(
          'Funding response was invalid. We’ll try again automatically.',
          code: 'FUNDING_RESPONSE_INVALID',
          outcomeUnknown: operation == _FundingOperation.initiation,
          retryable: true,
        );
      }
      return decoded.cast<String, dynamic>();
    } on WalletFundingException {
      rethrow;
    } on TimeoutException {
      request?.abort();
      _apiReachable = false;
      throw WalletFundingException(
        operation == _FundingOperation.initiation
            ? 'The request timed out before we could confirm the result. Recovering the same request is safe.'
            : 'The funding service took too long to respond. We’ll check again automatically.',
        code: 'FUNDING_REQUEST_TIMEOUT',
        outcomeUnknown: operation == _FundingOperation.initiation,
        retryable: true,
        transportFailure: true,
      );
    } on IOException {
      request?.abort();
      _apiReachable = false;
      throw WalletFundingException(
        operation == _FundingOperation.initiation
            ? 'We could not confirm whether your request reached DigiCamp. Recovering the same request is safe.'
            : 'DigiCamp could not be reached. We’ll check again automatically.',
        code: 'FUNDING_NETWORK_UNAVAILABLE',
        outcomeUnknown: operation == _FundingOperation.initiation,
        retryable: true,
        transportFailure: true,
      );
    } on FormatException {
      throw WalletFundingException(
        'Funding response was invalid. We’ll try again automatically.',
        code: 'FUNDING_RESPONSE_INVALID',
        outcomeUnknown: operation == _FundingOperation.initiation,
        retryable: true,
      );
    }
  }

  Duration? _retryAfterFromEnvelope(Map<String, dynamic> decoded) {
    final milliseconds = _optionalInt(decoded['retryAfterMs']);
    if (milliseconds == null || milliseconds <= 0) return null;
    return Duration(milliseconds: milliseconds.clamp(1000, 60000));
  }

  FundingIntent _intentFromEnvelope(
    Map<String, dynamic> decoded, {
    bool outcomeUnknownOnInvalid = false,
  }) {
    final raw = decoded['intent'];
    if (raw is! Map) {
      throw WalletFundingException(
        'Funding response was invalid. We’ll try again automatically.',
        code: 'FUNDING_RESPONSE_INVALID',
        outcomeUnknown: outcomeUnknownOnInvalid,
        retryable: true,
      );
    }
    late final FundingIntent intent;
    try {
      intent = FundingIntent.fromJson(raw.cast<String, dynamic>());
    } on FormatException {
      throw WalletFundingException(
        'Funding response was invalid. We’ll try again automatically.',
        code: 'FUNDING_RESPONSE_INVALID',
        outcomeUnknown: outcomeUnknownOnInvalid,
        retryable: true,
      );
    }
    if (intent.intentId.isEmpty || intent.clientRequestId.isEmpty) {
      throw WalletFundingException(
        'Funding response was invalid. We’ll try again automatically.',
        code: 'FUNDING_RESPONSE_INVALID',
        outcomeUnknown: outcomeUnknownOnInvalid,
        retryable: true,
      );
    }
    return intent;
  }

  String _generateClientRequestId() {
    final random = Random.secure();
    final bytes = List<int>.generate(18, (_) => random.nextInt(256));
    return 'fund_${base64Url.encode(bytes).replaceAll('=', '')}';
  }
}

int? _optionalKobo(Object? value, {int max = 9007199254740991}) =>
    value is int && value >= 0 && value <= max ? value : null;

int _requiredInt(Object? value) {
  final parsed = _optionalInt(value);
  if (parsed == null) throw const FormatException('Expected integer.');
  return parsed;
}

int? _optionalInt(Object? value) {
  if (value == null) return null;
  if (value is int) return value;
  if (value is num && value.isFinite && value == value.roundToDouble()) {
    return value.toInt();
  }
  return int.tryParse(value.toString().trim());
}

String? _optionalString(Object? value) {
  final normalized = value?.toString().trim();
  return normalized == null || normalized.isEmpty ? null : normalized;
}

DateTime? _optionalDate(Object? value) {
  final text = _optionalString(value);
  return text == null ? null : DateTime.tryParse(text)?.toUtc();
}

enum _FundingOperation { initiation, statusRead, manualCheck, mutation }

class _FundingRequestProfile {
  const _FundingRequestProfile({
    required this.connect,
    required this.response,
    required this.body,
  });

  final Duration connect;
  final Duration response;
  final Duration body;
}

_FundingRequestProfile _requestProfile(_FundingOperation operation) {
  return switch (operation) {
    // Creating bank details can legitimately take longer at the provider.
    _FundingOperation.initiation => const _FundingRequestProfile(
      connect: Duration(seconds: 8),
      response: Duration(seconds: 20),
      body: Duration(seconds: 10),
    ),
    // Reads are intentionally short so a poor connection cannot freeze the
    // funding screen; the retry coordinator will make another bounded attempt.
    _FundingOperation.statusRead => const _FundingRequestProfile(
      connect: Duration(seconds: 4),
      response: Duration(seconds: 7),
      body: Duration(seconds: 4),
    ),
    // Manual verification may wait for the server's bounded provider lookup.
    _FundingOperation.manualCheck => const _FundingRequestProfile(
      connect: Duration(seconds: 5),
      response: Duration(seconds: 12),
      body: Duration(seconds: 5),
    ),
    _FundingOperation.mutation => const _FundingRequestProfile(
      connect: Duration(seconds: 5),
      response: Duration(seconds: 10),
      body: Duration(seconds: 5),
    ),
  };
}
