import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:math';

import 'package:firebase_auth/firebase_auth.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';

enum PermanentFundingAccountStatus {
  notActivated,
  pending,
  active,
  actionRequired,
  suspended,
  deactivated,
}

PermanentFundingAccountStatus _statusFromWire(Object? value) {
  return switch ((value ?? '').toString().trim().toLowerCase()) {
    'pending' => PermanentFundingAccountStatus.pending,
    'active' => PermanentFundingAccountStatus.active,
    'action_required' => PermanentFundingAccountStatus.actionRequired,
    'suspended' => PermanentFundingAccountStatus.suspended,
    'deactivated' => PermanentFundingAccountStatus.deactivated,
    _ => PermanentFundingAccountStatus.notActivated,
  };
}

String _statusToWire(PermanentFundingAccountStatus value) {
  return switch (value) {
    PermanentFundingAccountStatus.notActivated => 'not_activated',
    PermanentFundingAccountStatus.pending => 'pending',
    PermanentFundingAccountStatus.active => 'active',
    PermanentFundingAccountStatus.actionRequired => 'action_required',
    PermanentFundingAccountStatus.suspended => 'suspended',
    PermanentFundingAccountStatus.deactivated => 'deactivated',
  };
}

String? _optionalString(Object? value) {
  final normalized = value?.toString().trim();
  return normalized == null || normalized.isEmpty ? null : normalized;
}

int _nonNegativeInt(Object? value) {
  final parsed = value is num ? value.toInt() : int.tryParse('$value');
  return parsed != null && parsed >= 0 ? parsed : 0;
}

class PermanentFundingAccountDetails {
  const PermanentFundingAccountDetails({
    required this.accountNumber,
    required this.bankName,
    required this.accountName,
    this.currency = 'NGN',
  });

  factory PermanentFundingAccountDetails.fromJson(Map<String, dynamic> json) {
    return PermanentFundingAccountDetails(
      accountNumber: (json['accountNumber'] ?? '').toString().trim(),
      bankName: (json['bankName'] ?? '').toString().trim(),
      accountName: (json['accountName'] ?? '').toString().trim(),
      currency: (json['currency'] ?? 'NGN').toString().trim(),
    );
  }

  final String accountNumber;
  final String bankName;
  final String accountName;
  final String currency;

  bool get isValid =>
      accountNumber.isNotEmpty && bankName.isNotEmpty && accountName.isNotEmpty;

  Map<String, dynamic> toJson() => {
    'accountNumber': accountNumber,
    'bankName': bankName,
    'accountName': accountName,
    'currency': currency,
  };
}

class PermanentFundingAccountSnapshot {
  const PermanentFundingAccountSnapshot({
    required this.status,
    this.details,
    this.accountVersion = 0,
    this.identityType,
    this.fractionalRemainderKobo = 0,
    this.message,
    this.activationEnabled = false,
    this.consentVersion = 'pfa-privacy-v1',
    this.prefillFullName = '',
    this.prefillEmail = '',
    this.updatedAt,
    this.fromEncryptedCache = false,
  });

  factory PermanentFundingAccountSnapshot.fromEnvelope(
    Map<String, dynamic> json,
  ) {
    final rawAccount = json['permanentFundingAccount'];
    final rawActivation = json['activation'];
    final account = rawAccount is Map
        ? rawAccount.cast<String, dynamic>()
        : const <String, dynamic>{};
    final activation = rawActivation is Map
        ? rawActivation.cast<String, dynamic>()
        : const <String, dynamic>{};
    final rawDetails = account['account'];
    final prefillRaw = activation['prefill'];
    final prefill = prefillRaw is Map
        ? prefillRaw.cast<String, dynamic>()
        : const <String, dynamic>{};
    return PermanentFundingAccountSnapshot(
      status: _statusFromWire(account['status']),
      details: rawDetails is Map
          ? PermanentFundingAccountDetails.fromJson(
              rawDetails.cast<String, dynamic>(),
            )
          : null,
      accountVersion: _nonNegativeInt(account['accountVersion']),
      identityType: _optionalString(account['identityType']),
      fractionalRemainderKobo: _nonNegativeInt(
        account['fractionalRemainderKobo'],
      ),
      message: _optionalString(account['message']),
      activationEnabled: activation['enabled'] == true,
      consentVersion:
          _optionalString(activation['consentVersion']) ?? 'pfa-privacy-v1',
      prefillFullName: _optionalString(prefill['fullName']) ?? '',
      prefillEmail: _optionalString(prefill['email']) ?? '',
      updatedAt: DateTime.tryParse('${account['updatedAt'] ?? ''}'),
    );
  }

  factory PermanentFundingAccountSnapshot.fromCache(Map<String, dynamic> json) {
    final rawDetails = json['account'];
    return PermanentFundingAccountSnapshot(
      status: _statusFromWire(json['status']),
      details: rawDetails is Map
          ? PermanentFundingAccountDetails.fromJson(
              rawDetails.cast<String, dynamic>(),
            )
          : null,
      accountVersion: _nonNegativeInt(json['accountVersion']),
      identityType: _optionalString(json['identityType']),
      fractionalRemainderKobo: _nonNegativeInt(json['fractionalRemainderKobo']),
      updatedAt: DateTime.tryParse('${json['updatedAt'] ?? ''}'),
      fromEncryptedCache: true,
    );
  }

  final PermanentFundingAccountStatus status;
  final PermanentFundingAccountDetails? details;
  final int accountVersion;
  final String? identityType;
  final int fractionalRemainderKobo;
  final String? message;
  final bool activationEnabled;
  final String consentVersion;
  final String prefillFullName;
  final String prefillEmail;
  final DateTime? updatedAt;
  final bool fromEncryptedCache;

  bool get isUsable =>
      status == PermanentFundingAccountStatus.active &&
      details?.isValid == true;

  Map<String, dynamic> toCacheJson() => {
    'status': _statusToWire(status),
    'accountVersion': accountVersion,
    'identityType': identityType,
    'fractionalRemainderKobo': fractionalRemainderKobo,
    'account': details?.toJson(),
    'updatedAt': (updatedAt ?? DateTime.now()).toUtc().toIso8601String(),
  };
}

class PermanentFundingAccountException implements Exception {
  const PermanentFundingAccountException(
    this.message, {
    this.code,
    this.statusCode,
    this.retryAfter,
  });

  final String message;
  final String? code;
  final int? statusCode;
  final Duration? retryAfter;

  @override
  String toString() => message;
}

abstract class PermanentFundingSecureStore {
  Future<String?> read(String key);
  Future<void> write(String key, String value);
  Future<void> delete(String key);
}

class FlutterPermanentFundingSecureStore
    implements PermanentFundingSecureStore {
  FlutterPermanentFundingSecureStore({FlutterSecureStorage? storage})
    : _storage = storage ?? const FlutterSecureStorage();

  final FlutterSecureStorage _storage;

  @override
  Future<String?> read(String key) => _storage.read(key: key);

  @override
  Future<void> write(String key, String value) =>
      _storage.write(key: key, value: value);

  @override
  Future<void> delete(String key) => _storage.delete(key: key);
}

class PermanentFundingAccountService {
  PermanentFundingAccountService({
    required Uri? apiBaseUri,
    FirebaseAuth? auth,
    PermanentFundingSecureStore? secureStore,
    HttpClient? httpClient,
    String? Function()? currentUidProvider,
    Future<String?> Function()? idTokenProvider,
  }) : _apiBaseUri = apiBaseUri,
       _auth = auth,
       _secureStore = secureStore ?? FlutterPermanentFundingSecureStore(),
       _httpClient = httpClient ?? HttpClient(),
       _currentUidProvider = currentUidProvider,
       _idTokenProvider = idTokenProvider,
       _ownsHttpClient = httpClient == null;

  final Uri? _apiBaseUri;
  final FirebaseAuth? _auth;
  final PermanentFundingSecureStore _secureStore;
  final HttpClient _httpClient;
  final String? Function()? _currentUidProvider;
  final Future<String?> Function()? _idTokenProvider;
  final bool _ownsHttpClient;

  bool get isConfigured => _apiBaseUri != null;
  String? get _uid => _currentUidProvider?.call() ?? _auth?.currentUser?.uid;
  String _cacheKey(String uid) => 'wallet.permanentFundingAccount:$uid';

  Future<void> _writeCache(
    String uid,
    PermanentFundingAccountSnapshot snapshot,
  ) async {
    try {
      await _secureStore.write(
        _cacheKey(uid),
        jsonEncode(snapshot.toCacheJson()),
      );
    } catch (_) {
      // The encrypted cache is an offline convenience, never a prerequisite
      // for returning an authoritative server response.
    }
  }

  Future<void> _deleteCache(String uid) async {
    try {
      await _secureStore.delete(_cacheKey(uid));
    } catch (_) {
      // Best effort: secure-storage availability must not block sign-out or
      // an authoritative suspended/deactivated account response.
    }
  }

  bool _canUseCacheFor(PermanentFundingAccountException error) {
    final status = error.statusCode;
    return status != null && (status == 408 || status == 429 || status >= 500);
  }

  Future<PermanentFundingAccountSnapshot> getAccount({
    bool allowEncryptedCache = true,
  }) async {
    final uid = _uid;
    if (uid == null) {
      throw const PermanentFundingAccountException(
        'Sign in to view your funding account.',
      );
    }
    try {
      final envelope = await _request(
        method: 'GET',
        path: 'wallet/permanent-funding-account',
      );
      final snapshot = PermanentFundingAccountSnapshot.fromEnvelope(envelope);
      if (snapshot.isUsable) {
        await _writeCache(uid, snapshot);
      } else {
        await _deleteCache(uid);
      }
      return snapshot;
    } on PermanentFundingAccountException catch (error) {
      if (error.statusCode == 401 || error.statusCode == 403) {
        await _deleteCache(uid);
      }
      if (!allowEncryptedCache || !_canUseCacheFor(error)) rethrow;
      final cached = await readCachedAccount();
      if (cached != null) return cached;
      rethrow;
    } on IOException {
      if (!allowEncryptedCache) rethrow;
      final cached = await readCachedAccount();
      if (cached != null) return cached;
      throw const PermanentFundingAccountException(
        'Connect to the internet to load your funding account.',
      );
    } on TimeoutException {
      if (!allowEncryptedCache) rethrow;
      final cached = await readCachedAccount();
      if (cached != null) return cached;
      throw const PermanentFundingAccountException(
        'Funding account status is taking longer than expected.',
      );
    }
  }

  Future<PermanentFundingAccountSnapshot> activate({
    required String clientRequestId,
    required String fullName,
    required String email,
    required String identityType,
    required String identityNumber,
    required String consentVersion,
  }) async {
    final envelope = await _request(
      method: 'POST',
      path: 'wallet/permanent-funding-account/activate',
      timeout: const Duration(seconds: 42),
      body: {
        'clientRequestId': clientRequestId,
        'fullName': fullName.trim(),
        'email': email.trim(),
        'identityType': identityType.toLowerCase(),
        'identityNumber': identityNumber.trim(),
        'consentAccepted': true,
        'consentVersion': consentVersion,
      },
    );
    final snapshot = PermanentFundingAccountSnapshot.fromEnvelope(envelope);
    final uid = _uid;
    if (uid != null && snapshot.isUsable) {
      await _writeCache(uid, snapshot);
    } else if (uid != null) {
      await _deleteCache(uid);
    }
    return snapshot;
  }

  Future<PermanentFundingAccountSnapshot?> readCachedAccount() async {
    final uid = _uid;
    if (uid == null) return null;
    try {
      final raw = await _secureStore.read(_cacheKey(uid));
      if (raw == null || raw.isEmpty) return null;
      final decoded = jsonDecode(raw);
      if (decoded is! Map) return null;
      final snapshot = PermanentFundingAccountSnapshot.fromCache(
        decoded.cast<String, dynamic>(),
      );
      return snapshot.isUsable ? snapshot : null;
    } catch (_) {
      await _deleteCache(uid);
      return null;
    }
  }

  Future<void> clearCurrentUserCache() async {
    final uid = _uid;
    if (uid != null) await _deleteCache(uid);
  }

  static String createClientRequestId() {
    final random = Random.secure();
    final bytes = List<int>.generate(18, (_) => random.nextInt(256));
    final encoded = base64UrlEncode(bytes).replaceAll('=', '');
    return 'pfa_$encoded';
  }

  Future<Map<String, dynamic>> _request({
    required String method,
    required String path,
    Map<String, dynamic>? body,
    Duration timeout = const Duration(seconds: 20),
  }) async {
    final base = _apiBaseUri;
    if (base == null) {
      throw const PermanentFundingAccountException(
        'Permanent funding is not configured in this build.',
        code: 'PFA_NOT_CONFIGURED',
      );
    }
    final endpointPath = base.path.endsWith('/')
        ? '${base.path}$path'
        : '${base.path}/$path';
    final uri = base.replace(path: endpointPath);
    final request = method == 'GET'
        ? await _httpClient.getUrl(uri).timeout(timeout)
        : await _httpClient.postUrl(uri).timeout(timeout);
    request.headers.set(HttpHeaders.acceptHeader, ContentType.json.mimeType);
    request.headers.set(HttpHeaders.cacheControlHeader, 'no-store');
    final token = _idTokenProvider != null
        ? await _idTokenProvider()
        : await _auth?.currentUser?.getIdToken();
    if (token != null && token.isNotEmpty) {
      request.headers.set(HttpHeaders.authorizationHeader, 'Bearer $token');
    }
    if (body != null) {
      request.headers.contentType = ContentType.json;
      request.add(utf8.encode(jsonEncode(body)));
    }
    final response = await request.close().timeout(timeout);
    final bytes = await response
        .fold<List<int>>(<int>[], (buffer, chunk) => buffer..addAll(chunk))
        .timeout(timeout);
    Map<String, dynamic> decoded = const {};
    if (bytes.isNotEmpty) {
      try {
        final value = jsonDecode(utf8.decode(bytes, allowMalformed: true));
        if (value is Map) decoded = value.cast<String, dynamic>();
      } on FormatException {
        throw const PermanentFundingAccountException(
          'The funding service returned an invalid response.',
          code: 'PFA_INVALID_RESPONSE',
        );
      }
    }
    if (response.statusCode < 200 || response.statusCode >= 300) {
      final retryAfterSeconds = int.tryParse(
        response.headers.value(HttpHeaders.retryAfterHeader) ?? '',
      );
      throw PermanentFundingAccountException(
        _optionalString(decoded['error']) ??
            'Request failed with status ${response.statusCode}.',
        code: _optionalString(decoded['code']),
        statusCode: response.statusCode,
        retryAfter: retryAfterSeconds == null
            ? null
            : Duration(seconds: retryAfterSeconds),
      );
    }
    return decoded;
  }

  void dispose() {
    if (_ownsHttpClient) _httpClient.close(force: true);
  }
}
