import 'dart:convert';
import 'dart:io';

import 'package:firebase_auth/firebase_auth.dart';

import 'local_storage.dart';

class DriverPaymentQrServiceException implements Exception {
  const DriverPaymentQrServiceException(this.message, {this.code});

  final String message;
  final String? code;

  @override
  String toString() => message;
}

class DriverPaymentQr {
  const DriverPaymentQr({
    required this.driverId,
    required this.qrPayload,
    required this.displayName,
    this.paymentCode,
    this.vehicleLabel,
    this.plateNumberLast4,
    this.photoUrl,
    this.isActive = true,
    this.canReceivePayment = true,
  });

  final String driverId;
  final String qrPayload;
  final String displayName;
  final String? paymentCode;
  final String? vehicleLabel;
  final String? plateNumberLast4;
  final String? photoUrl;
  final bool isActive;
  final bool canReceivePayment;

  bool get canDisplayQr => isActive && canReceivePayment;

  Map<String, dynamic> toJson() => {
    'driverId': driverId,
    'qrPayload': qrPayload,
    'displayName': displayName,
    'paymentCode': paymentCode,
    'vehicleLabel': vehicleLabel,
    'plateNumberLast4': plateNumberLast4,
    'photoUrl': photoUrl,
    'isActive': isActive,
    'canReceivePayment': canReceivePayment,
  };

  static DriverPaymentQr? fromJson(Map<String, dynamic> json) {
    final driverId = _readString(json['driverId']);
    final qrPayload = _readString(json['qrPayload']);
    final displayName = _readString(json['displayName']);
    if (driverId == null || qrPayload == null || displayName == null) {
      return null;
    }

    return DriverPaymentQr(
      driverId: driverId,
      qrPayload: qrPayload,
      displayName: displayName,
      paymentCode: _readString(json['paymentCode']),
      vehicleLabel: _readString(json['vehicleLabel']),
      plateNumberLast4: _readString(json['plateNumberLast4']),
      photoUrl: _readString(json['photoUrl']),
      isActive: json['isActive'] != false,
      canReceivePayment: json['canReceivePayment'] != false,
    );
  }

  static String? _readString(Object? value) {
    if (value == null) return null;
    final normalized = value.toString().trim();
    return normalized.isEmpty ? null : normalized;
  }
}

enum DriverPaymentQrAvailabilityStatus { available, missing, disabled }

class DriverPaymentQrLookupResult {
  const DriverPaymentQrLookupResult._({
    required this.status,
    this.profile,
    this.message,
  });

  const DriverPaymentQrLookupResult.available(DriverPaymentQr profile)
    : this._(
        status: DriverPaymentQrAvailabilityStatus.available,
        profile: profile,
      );

  const DriverPaymentQrLookupResult.missing()
    : this._(status: DriverPaymentQrAvailabilityStatus.missing);

  const DriverPaymentQrLookupResult.disabled({
    DriverPaymentQr? profile,
    String? message,
  }) : this._(
         status: DriverPaymentQrAvailabilityStatus.disabled,
         profile: profile,
         message: message,
       );

  final DriverPaymentQrAvailabilityStatus status;
  final DriverPaymentQr? profile;
  final String? message;

  bool get isAvailable => status == DriverPaymentQrAvailabilityStatus.available;
}

class DriverPaymentQrService {
  DriverPaymentQrService({
    required Uri? apiBaseUri,
    required LocalStorage storage,
    FirebaseAuth? auth,
    String? Function()? currentUidProvider,
    Future<String?> Function()? idTokenProvider,
  }) : _apiBaseUri = apiBaseUri,
       _storage = storage,
       _auth = auth,
       _currentUidProvider = currentUidProvider,
       _idTokenProvider = idTokenProvider;

  static const _cachePrefix = 'driver_payment_qr_profile_v1';
  static const disabledCode = 'DRIVER_PAYMENT_DISABLED';

  final Uri? _apiBaseUri;
  final LocalStorage _storage;
  final FirebaseAuth? _auth;
  final String? Function()? _currentUidProvider;
  final Future<String?> Function()? _idTokenProvider;

  bool get isConfigured => _apiBaseUri != null;

  Future<DriverPaymentQr?> loadForCurrentDriver() async {
    final result = await lookupForCurrentDriver();
    return result.isAvailable ? result.profile : null;
  }

  Future<DriverPaymentQrLookupResult> lookupForCurrentDriver() async {
    final uid = _currentUid;
    if (uid == null) return const DriverPaymentQrLookupResult.missing();

    final cached = await readCachedForCurrentDriver();
    if (cached != null && cached.canDisplayQr) {
      return DriverPaymentQrLookupResult.available(cached);
    }
    if (cached != null) {
      await _storage.remove(_cacheKey(uid));
    }

    final remote = await _fetchExistingForCurrentDriver();
    if (remote == null) return const DriverPaymentQrLookupResult.missing();
    if (!remote.canDisplayQr) {
      await _storage.remove(_cacheKey(uid));
      return DriverPaymentQrLookupResult.disabled(
        profile: remote,
        message: 'Receiving payments is currently unavailable.',
      );
    }

    await _cache(remote);
    return DriverPaymentQrLookupResult.available(remote);
  }

  Future<DriverPaymentQrLookupResult> refreshForCurrentDriver() async {
    final uid = _currentUid;
    if (uid == null) return const DriverPaymentQrLookupResult.missing();

    final remote = await _fetchExistingForCurrentDriver();
    if (remote == null) {
      await _storage.remove(_cacheKey(uid));
      return const DriverPaymentQrLookupResult.missing();
    }
    if (!remote.canDisplayQr) {
      await _storage.remove(_cacheKey(uid));
      return DriverPaymentQrLookupResult.disabled(
        profile: remote,
        message: 'Receiving payments is currently unavailable.',
      );
    }

    await _cache(remote);
    return DriverPaymentQrLookupResult.available(remote);
  }

  Future<DriverPaymentQr?> readCachedForCurrentDriver() async {
    final uid = _currentUid;
    if (uid == null) return null;

    return readCachedForDriver(uid);
  }

  Future<DriverPaymentQr?> readCachedForDriver(String driverId) async {
    final uid = driverId.trim();
    if (uid.isEmpty) return null;

    final cached = _storage.getJsonMap(_cacheKey(uid));
    if (cached == null) return null;

    final qr = DriverPaymentQr.fromJson(cached);
    if (!_isProfileForDriver(qr, uid)) {
      await _storage.remove(_cacheKey(uid));
      return null;
    }

    return qr;
  }

  Future<DriverPaymentQr> generateForCurrentDriver() async {
    final base = _apiBaseUri;
    final uid = _requireCurrentUid();
    if (base == null) {
      throw const DriverPaymentQrServiceException(
        'Driver QR generation is not configured.',
      );
    }

    final client = HttpClient();
    try {
      final request = await client
          .postUrl(_endpoint(base, '/payments/driver-qr/generate'))
          .timeout(const Duration(seconds: 10));
      request.headers.contentType = ContentType.json;
      await _attachAuth(request);
      request.add(utf8.encode('{}'));

      final qr = await _readProfileResponse(
        await request.close().timeout(const Duration(seconds: 20)),
        fallbackError: 'Unable to generate driver QR code.',
      );
      if (!_isProfileForDriver(qr, uid)) {
        throw const DriverPaymentQrServiceException(
          'Generated QR profile does not match the current driver.',
        );
      }
      if (!qr.canDisplayQr) {
        await _storage.remove(_cacheKey(uid));
        throw const DriverPaymentQrServiceException(
          'Receiving payments is currently unavailable.',
          code: disabledCode,
        );
      }
      await _cache(qr);
      return qr;
    } on DriverPaymentQrServiceException {
      rethrow;
    } on SocketException {
      throw const DriverPaymentQrServiceException(
        'Network unavailable. Try again when you are online.',
      );
    } on HttpException {
      throw const DriverPaymentQrServiceException(
        'Unable to connect to the payment service.',
      );
    } on FormatException {
      throw const DriverPaymentQrServiceException(
        'Payment service returned an invalid response.',
      );
    } finally {
      client.close(force: true);
    }
  }

  Future<DriverPaymentQr?> _fetchExistingForCurrentDriver() async {
    final base = _apiBaseUri;
    final uid = _currentUid;
    if (base == null || uid == null) return null;

    final client = HttpClient();
    try {
      final request = await client
          .getUrl(_endpoint(base, '/payments/driver-qr/me'))
          .timeout(const Duration(seconds: 8));
      await _attachAuth(request);

      final response = await request.close().timeout(
        const Duration(seconds: 20),
      );
      final bodyBytes = await response.fold<List<int>>(
        <int>[],
        (acc, e) => acc..addAll(e),
      );
      final decoded = _decodeBody(bodyBytes);
      if (response.statusCode == HttpStatus.notFound) {
        return null;
      }
      if (response.statusCode < 200 || response.statusCode >= 300) {
        throw DriverPaymentQrServiceException(
          _errorMessageFromBody(
            decoded,
            fallback: 'Unable to load driver QR profile.',
          ),
          code: _errorCodeFromBody(decoded),
        );
      }

      final qr = _profileFromBody(decoded);
      if (!_isProfileForDriver(qr, uid)) {
        throw const DriverPaymentQrServiceException(
          'Driver QR profile does not match the current driver.',
        );
      }
      return qr;
    } on DriverPaymentQrServiceException {
      rethrow;
    } on SocketException {
      throw const DriverPaymentQrServiceException(
        'Network unavailable. Try again when you are online.',
      );
    } on HttpException {
      throw const DriverPaymentQrServiceException(
        'Unable to connect to the payment service.',
      );
    } on FormatException {
      throw const DriverPaymentQrServiceException(
        'Payment service returned an invalid response.',
      );
    } finally {
      client.close(force: true);
    }
  }

  Future<DriverPaymentQr> _readProfileResponse(
    HttpClientResponse response, {
    required String fallbackError,
  }) async {
    final bodyBytes = await response.fold<List<int>>(
      <int>[],
      (acc, e) => acc..addAll(e),
    );
    final decoded = _decodeBody(bodyBytes);
    if (response.statusCode < 200 || response.statusCode >= 300) {
      throw DriverPaymentQrServiceException(
        _errorMessageFromBody(decoded, fallback: fallbackError),
        code: _errorCodeFromBody(decoded),
      );
    }

    return _profileFromBody(decoded);
  }

  DriverPaymentQr _profileFromBody(Object? decoded) {
    final rawProfile = decoded is Map ? decoded['profile'] ?? decoded : null;
    if (rawProfile is! Map) {
      throw const DriverPaymentQrServiceException(
        'Payment service returned an invalid QR profile.',
      );
    }

    final profile = DriverPaymentQr.fromJson(
      Map<String, dynamic>.from(rawProfile),
    );
    if (profile == null) {
      throw const DriverPaymentQrServiceException(
        'Payment service returned an incomplete QR profile.',
      );
    }
    return profile;
  }

  Future<void> _cache(DriverPaymentQr qr) async {
    await _storage.setJsonMap(_cacheKey(qr.driverId), qr.toJson());
  }

  Future<void> _attachAuth(HttpClientRequest request) async {
    final tokenProvider = _idTokenProvider;
    if (tokenProvider != null) {
      final token = (await tokenProvider())?.trim();
      if (token == null || token.isEmpty) {
        throw const DriverPaymentQrServiceException('Authentication required.');
      }
      request.headers.set(HttpHeaders.authorizationHeader, 'Bearer $token');
      return;
    }

    final auth = _auth;
    if (auth == null) {
      throw const DriverPaymentQrServiceException('Authentication required.');
    }
    final user = auth.currentUser;
    if (user == null) {
      throw const DriverPaymentQrServiceException('Authentication required.');
    }
    final token = await user.getIdToken();
    request.headers.set(HttpHeaders.authorizationHeader, 'Bearer $token');
  }

  Object? _decodeBody(List<int> bodyBytes) {
    if (bodyBytes.isEmpty) return null;
    return jsonDecode(utf8.decode(bodyBytes, allowMalformed: true));
  }

  String _errorMessageFromBody(Object? decoded, {required String fallback}) {
    if (decoded is Map) {
      final error = decoded['error'];
      if (error != null && error.toString().trim().isNotEmpty) {
        return error.toString().trim();
      }
    }
    return fallback;
  }

  String? _errorCodeFromBody(Object? decoded) {
    if (decoded is! Map) return null;
    final code = decoded['code'];
    if (code == null || code.toString().trim().isEmpty) return null;
    return code.toString().trim();
  }

  String _requireCurrentUid() {
    final uid = _currentUid;
    if (uid == null) {
      throw const DriverPaymentQrServiceException('Authentication required.');
    }
    return uid;
  }

  String? get _currentUid {
    final uid = (_currentUidProvider?.call() ?? _auth?.currentUser?.uid)
        ?.trim();
    return uid == null || uid.isEmpty ? null : uid;
  }

  bool _isProfileForDriver(DriverPaymentQr? qr, String driverId) {
    return qr != null && qr.driverId == driverId;
  }

  String _cacheKey(String driverId) => '$_cachePrefix.$driverId';

  Uri _endpoint(Uri base, String path) {
    final basePath = base.path.endsWith('/')
        ? base.path.substring(0, base.path.length - 1)
        : base.path;
    return base.replace(
      path: '$basePath$path',
      queryParameters: null,
      fragment: null,
    );
  }
}
