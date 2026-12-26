import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:math';

import 'package:firebase_auth/firebase_auth.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';

import 'local_storage.dart';

const String _identityUnavailableMessage =
    'We could not confirm the identity link for this account. Contact DigiCamp support.';

String? _safePermanentFundingErrorMessage(String? code, int statusCode) {
  return switch (code) {
    'PFA_NIN_ALREADY_LINKED' =>
      'This NIN is already linked to another DigiCamp account. Sign in to the account that originally used it, or contact support.',
    'PFA_BVN_ALREADY_LINKED' =>
      'This BVN is already linked to another DigiCamp account. Sign in to the account that originally used it, or contact support.',
    'PFA_IDENTITY_ALREADY_LINKED' =>
      'This identification number is already linked to another DigiCamp account. Sign in to the account that originally used it, or contact support.',
    'PFA_IDENTITY_MISMATCH' =>
      'This DigiCamp account is already linked to different identification details. Use the NIN or BVN originally linked to this account, or contact support.',
    'PFA_IDENTITY_UNAVAILABLE' => _identityUnavailableMessage,
    'PFA_IDENTITY_SECURITY_UNAVAILABLE' =>
      'Identity verification is temporarily unavailable. Please try again later.',
    'PFA_CONSENT_REQUIRED' =>
      'Review and accept the current privacy notice to continue.',
    'PFA_ACTIVATION_DISABLED' || 'PFA_LIMITS_NOT_CONFIGURED' =>
      'Permanent funding account setup is temporarily unavailable. Please try again later.',
    'PFA_PROVIDER_BUSY' =>
      'Flutterwave is busy right now. Wait a moment and try again.',
    'wallet/account-deletion-pending' =>
      'Account deletion is in progress. Permanent funding setup is unavailable until it finishes.',
    _ when statusCode == HttpStatus.tooManyRequests =>
      'Too many attempts. Wait a minute and try again.',
    _ => null,
  };
}

enum PermanentFundingAccountStatus {
  notActivated,
  pending,
  active,
  actionRequired,
  suspended,
  deactivated,
}

enum PermanentFundingAccountPhase {
  none,
  foregroundConfirmation,
  backgroundConfirmation,
  manualReview,
}

enum PermanentFundingUserAction {
  none,
  wait,
  retryAfter,
  reenterIdentity,
  editDetails,
  contactSupport,
}

PermanentFundingUserAction _userActionFromWire(Object? value) {
  return switch ((value ?? '').toString().trim().toLowerCase()) {
    'wait' => PermanentFundingUserAction.wait,
    'retry_after' => PermanentFundingUserAction.retryAfter,
    'reenter_identity' => PermanentFundingUserAction.reenterIdentity,
    'edit_details' => PermanentFundingUserAction.editDetails,
    'contact_support' => PermanentFundingUserAction.contactSupport,
    _ => PermanentFundingUserAction.none,
  };
}

PermanentFundingAccountPhase _phaseFromWire(Object? value) {
  return switch ((value ?? '').toString().trim().toLowerCase()) {
    'foreground_confirmation' =>
      PermanentFundingAccountPhase.foregroundConfirmation,
    'background_confirmation' =>
      PermanentFundingAccountPhase.backgroundConfirmation,
    'manual_review' => PermanentFundingAccountPhase.manualReview,
    _ => PermanentFundingAccountPhase.none,
  };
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

Duration _pollDuration(Object? value) {
  final milliseconds = value is num
      ? value.toInt()
      : int.tryParse('${value ?? ''}');
  if (milliseconds == null || milliseconds <= 0) {
    return const Duration(seconds: 5);
  }
  return Duration(milliseconds: milliseconds.clamp(1000, 30000));
}

Duration? _optionalRetryDuration(Object? value) {
  final milliseconds = value is num
      ? value.toInt()
      : int.tryParse('${value ?? ''}');
  if (milliseconds == null || milliseconds <= 0) return null;
  return Duration(milliseconds: milliseconds.clamp(1000, 300000));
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
    this.phase = PermanentFundingAccountPhase.none,
    this.nextPollAfter = const Duration(seconds: 5),
    this.foregroundDeadlineAt,
    this.canLeave = false,
    this.errorCode,
    this.reasonCode,
    this.userAction = PermanentFundingUserAction.none,
    this.retryAfter,
    this.activationEnabled = false,
    this.consentVersion = 'pfa-privacy-v2',
    this.prefillFullName = '',
    this.prefillEmail = '',
    this.updatedAt,
    bool fromLocalCache = false,
    @Deprecated('Use fromLocalCache instead.') bool? fromEncryptedCache,
  }) : fromLocalCache = fromEncryptedCache ?? fromLocalCache;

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
      phase: _phaseFromWire(account['phase']),
      nextPollAfter: _pollDuration(account['nextPollAfterMs']),
      foregroundDeadlineAt: DateTime.tryParse(
        '${account['foregroundDeadlineAt'] ?? ''}',
      ),
      canLeave: account['canLeave'] == true,
      errorCode: _optionalString(account['errorCode']),
      reasonCode: _optionalString(account['reasonCode']),
      userAction: _userActionFromWire(account['userAction']),
      retryAfter: _optionalRetryDuration(account['retryAfterMs']),
      activationEnabled: activation['enabled'] == true,
      consentVersion:
          _optionalString(activation['consentVersion']) ?? 'pfa-privacy-v2',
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
      fromLocalCache: true,
    );
  }

  final PermanentFundingAccountStatus status;
  final PermanentFundingAccountDetails? details;
  final int accountVersion;
  final String? identityType;
  final int fractionalRemainderKobo;
  final String? message;
  final PermanentFundingAccountPhase phase;
  final Duration nextPollAfter;
  final DateTime? foregroundDeadlineAt;
  final bool canLeave;
  final String? errorCode;
  final String? reasonCode;
  final PermanentFundingUserAction userAction;
  final Duration? retryAfter;
  final bool activationEnabled;
  final String consentVersion;
  final String prefillFullName;
  final String prefillEmail;
  final DateTime? updatedAt;
  final bool fromLocalCache;

  @Deprecated('Use fromLocalCache instead.')
  bool get fromEncryptedCache => fromLocalCache;

  bool get isUsable =>
      status == PermanentFundingAccountStatus.active &&
      details?.isValid == true;

  Map<String, dynamic> toCacheJson() => {
    'schemaVersion': 1,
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

abstract class PermanentFundingCacheStore {
  Future<String?> read(String key);
  Future<void> write(String key, String value);
  Future<void> delete(String key);
}

class LocalPermanentFundingCacheStore implements PermanentFundingCacheStore {
  LocalPermanentFundingCacheStore(this._storage);

  final LocalStorage _storage;

  @override
  Future<String?> read(String key) async => _storage.getString(key);

  @override
  Future<void> write(String key, String value) =>
      _storage.setString(key, value);

  @override
  Future<void> delete(String key) => _storage.remove(key);
}

/// Retained temporarily so existing installations can migrate their previous
/// encrypted account-details cache to ordinary app storage.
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
    LocalStorage? storage,
    PermanentFundingCacheStore? cacheStore,
    PermanentFundingSecureStore? secureStore,
    HttpClient? httpClient,
    String? Function()? currentUidProvider,
    String? Function()? currentEmailProvider,
    Future<String?> Function()? idTokenProvider,
  }) : _apiBaseUri = apiBaseUri,
       _auth = auth,
       _cacheStore =
           cacheStore ??
           (storage == null ? null : LocalPermanentFundingCacheStore(storage)),
       _legacySecureStore = secureStore ?? FlutterPermanentFundingSecureStore(),
       _httpClient = httpClient ?? HttpClient(),
       _currentUidProvider = currentUidProvider,
       _currentEmailProvider = currentEmailProvider,
       _idTokenProvider = idTokenProvider,
       _ownsHttpClient = httpClient == null;

  final Uri? _apiBaseUri;
  final FirebaseAuth? _auth;
  final PermanentFundingCacheStore? _cacheStore;
  final PermanentFundingSecureStore _legacySecureStore;
  final HttpClient _httpClient;
  final String? Function()? _currentUidProvider;
  final String? Function()? _currentEmailProvider;
  final Future<String?> Function()? _idTokenProvider;
  final bool _ownsHttpClient;

  bool get isConfigured => _apiBaseUri != null;
  String? get _uid => _currentUidProvider?.call() ?? _auth?.currentUser?.uid;
  String? get _authenticationEmail {
    final value = _currentEmailProvider?.call() ?? _auth?.currentUser?.email;
    final normalized = value?.trim();
    return normalized == null || normalized.isEmpty ? null : normalized;
  }

  String _cacheKey(String uid) => 'wallet.permanentFundingAccount:$uid';

  Future<void> _writeCache(
    String uid,
    PermanentFundingAccountSnapshot snapshot,
  ) async {
    final cache = _cacheStore;
    if (cache == null) return;
    try {
      await cache.write(_cacheKey(uid), jsonEncode(snapshot.toCacheJson()));
      await _deleteLegacyCache(uid);
    } catch (_) {
      // The local cache is an offline convenience, never a prerequisite
      // for returning an authoritative server response.
    }
  }

  Future<void> _deleteCache(String uid) async {
    try {
      await _cacheStore?.delete(_cacheKey(uid));
    } catch (_) {
      // Best effort: cache availability must not block sign-out or an
      // authoritative suspended/deactivated account response.
    }
    await _deleteLegacyCache(uid);
  }

  Future<void> _deleteLegacyCache(String uid) async {
    try {
      await _legacySecureStore.delete(_cacheKey(uid));
    } catch (_) {
      // Legacy secure storage may be unavailable on an upgraded device.
    }
  }

  bool _canUseCacheFor(PermanentFundingAccountException error) {
    final status = error.statusCode;
    return status != null && (status == 408 || status == 429 || status >= 500);
  }

  Future<PermanentFundingAccountSnapshot> getAccount({
    bool allowLocalCache = true,
    @Deprecated('Use allowLocalCache instead.') bool? allowEncryptedCache,
  }) async {
    final canReadCache = allowEncryptedCache ?? allowLocalCache;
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
      if (!canReadCache || !_canUseCacheFor(error)) rethrow;
      final cached = await readCachedAccount();
      if (cached != null) return cached;
      rethrow;
    } on IOException {
      if (!canReadCache) rethrow;
      final cached = await readCachedAccount();
      if (cached != null) return cached;
      throw const PermanentFundingAccountException(
        'Connect to the internet to load your funding account.',
      );
    } on TimeoutException {
      if (!canReadCache) rethrow;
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
    final contactEmail = email.trim().isNotEmpty
        ? email.trim()
        : (_authenticationEmail ?? '');
    final envelope = await _request(
      method: 'POST',
      path: 'wallet/permanent-funding-account/activate',
      timeout: const Duration(seconds: 25),
      body: {
        'clientRequestId': clientRequestId,
        'fullName': fullName.trim(),
        'email': contactEmail,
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
    final key = _cacheKey(uid);
    final cache = _cacheStore;
    if (cache != null) {
      try {
        final raw = await cache.read(key);
        if (raw != null && raw.isNotEmpty) {
          final snapshot = _decodeCachedAccount(raw);
          if (snapshot != null) return snapshot;
          await cache.delete(key);
        }
      } catch (_) {
        // Fall through to the one-time legacy migration when local storage is
        // unreadable or contains a malformed value.
      }
    }

    // One-time compatibility path for users who created an account before the
    // cache moved from encrypted storage to ordinary app preferences.
    try {
      final raw = await _legacySecureStore.read(key);
      if (raw == null || raw.isEmpty) return null;
      final snapshot = _decodeCachedAccount(raw);
      if (snapshot == null) {
        await _deleteLegacyCache(uid);
        return null;
      }
      if (cache != null) {
        try {
          await cache.write(key, jsonEncode(snapshot.toCacheJson()));
          await _deleteLegacyCache(uid);
        } catch (_) {
          // A valid legacy value can still serve this read when ordinary app
          // storage is temporarily unavailable. Migration will retry later.
        }
      }
      return snapshot;
    } catch (_) {
      return null;
    }
  }

  PermanentFundingAccountSnapshot? _decodeCachedAccount(String raw) {
    try {
      final decoded = jsonDecode(raw);
      if (decoded is! Map) return null;
      final snapshot = PermanentFundingAccountSnapshot.fromCache(
        decoded.cast<String, dynamic>(),
      );
      return snapshot.isUsable ? snapshot : null;
    } catch (_) {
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
      final responseCode = _optionalString(decoded['code']);
      throw PermanentFundingAccountException(
        _safePermanentFundingErrorMessage(responseCode, response.statusCode) ??
            _optionalString(decoded['error']) ??
            'Request failed with status ${response.statusCode}.',
        code: responseCode,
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
