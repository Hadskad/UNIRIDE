import 'dart:convert';
import 'dart:io';
import 'dart:math';

import 'package:firebase_auth/firebase_auth.dart';

const int kMinQrPaymentNaira = 50;
const int kMaxQrPaymentNaira = 5000;

class StudentQrPaymentException implements Exception {
  const StudentQrPaymentException(this.message, {this.code});

  final String message;
  final String? code;

  @override
  String toString() => message;
}

class DriverPaymentProfile {
  const DriverPaymentProfile({
    required this.driverId,
    required this.displayName,
    required this.canReceivePayment,
    this.photoUrl,
    this.vehicleLabel,
    this.plateNumberLast4,
  });

  final String driverId;
  final String displayName;
  final bool canReceivePayment;
  final String? photoUrl;
  final String? vehicleLabel;
  final String? plateNumberLast4;

  static DriverPaymentProfile? fromJson(Map<String, dynamic> json) {
    final driverId = _readString(json['driverId']);
    final displayName = _readString(json['displayName']);
    if (driverId == null || displayName == null) return null;

    return DriverPaymentProfile(
      driverId: driverId,
      displayName: displayName,
      canReceivePayment: json['canReceivePayment'] == true,
      photoUrl: _readString(json['photoUrl']),
      vehicleLabel: _readString(json['vehicleLabel']),
      plateNumberLast4: _readString(json['plateNumberLast4']),
    );
  }
}

class QrPaymentResult {
  const QrPaymentResult({
    required this.txId,
    required this.amountNaira,
    required this.driverAmountNaira,
    required this.commissionAmountNaira,
    required this.walletBalanceNaira,
    required this.currency,
    required this.idempotent,
  });

  final String txId;
  final int amountNaira;
  final int driverAmountNaira;
  final int commissionAmountNaira;
  final int walletBalanceNaira;
  final String currency;
  final bool idempotent;

  static QrPaymentResult? fromJson(Map<String, dynamic> json) {
    final txId = _readString(json['txId']);
    final amount = _readInt(json['amount']);
    final driverAmount = _readInt(json['driverAmount']);
    final commissionAmount = _readInt(json['commissionAmount']);
    final walletBalance = _readInt(json['walletBalance']);
    final currency = _readString(json['currency']) ?? 'NGN';
    if (txId == null ||
        amount == null ||
        driverAmount == null ||
        commissionAmount == null ||
        walletBalance == null) {
      return null;
    }

    return QrPaymentResult(
      txId: txId,
      amountNaira: amount,
      driverAmountNaira: driverAmount,
      commissionAmountNaira: commissionAmount,
      walletBalanceNaira: walletBalance,
      currency: currency,
      idempotent: json['idempotent'] == true,
    );
  }
}

class StudentQrPaymentService {
  StudentQrPaymentService({
    required Uri? apiBaseUri,
    FirebaseAuth? auth,
    Random? random,
    String? Function()? currentUidProvider,
    Future<String?> Function()? idTokenProvider,
  }) : _apiBaseUri = apiBaseUri,
       _auth = auth,
       _random = random ?? Random.secure(),
       _currentUidProvider = currentUidProvider,
       _idTokenProvider = idTokenProvider;

  static const qrPayloadPrefix = 'uniride://pay/driver/';

  final Uri? _apiBaseUri;
  final FirebaseAuth? _auth;
  final Random _random;
  final String? Function()? _currentUidProvider;
  final Future<String?> Function()? _idTokenProvider;

  bool get isConfigured => _apiBaseUri != null;

  String parseDriverIdFromQrPayload(String payload) {
    final normalized = payload.trim();
    if (!normalized.startsWith(qrPayloadPrefix)) {
      throw const StudentQrPaymentException(
        'Invalid driver QR.',
        code: 'INVALID_DRIVER_QR',
      );
    }

    final driverId = normalized.substring(qrPayloadPrefix.length).trim();
    if (driverId.isEmpty || driverId.contains('/') || driverId.contains('?')) {
      throw const StudentQrPaymentException(
        'Invalid driver QR.',
        code: 'INVALID_DRIVER_QR',
      );
    }
    return driverId;
  }

  Future<DriverPaymentProfile> fetchDriverProfile(String driverId) async {
    final base = _requireBase();
    final normalizedDriverId = driverId.trim();
    if (normalizedDriverId.isEmpty) {
      throw const StudentQrPaymentException(
        'Invalid driver QR.',
        code: 'INVALID_DRIVER_QR',
      );
    }

    final client = HttpClient();
    try {
      final request = await client
          .getUrl(
            _endpoint(base, '/payments/driver-profile/$normalizedDriverId'),
          )
          .timeout(const Duration(seconds: 8));
      await _attachAuth(request);

      final decoded = await _readResponse(
        await request.close().timeout(const Duration(seconds: 20)),
        fallbackError: 'Unable to load driver profile.',
      );
      final rawProfile = decoded is Map ? decoded['profile'] : null;
      if (rawProfile is! Map) {
        throw const StudentQrPaymentException(
          'Driver profile response was invalid.',
        );
      }

      final profile = DriverPaymentProfile.fromJson(
        Map<String, dynamic>.from(rawProfile),
      );
      if (profile == null || !profile.canReceivePayment) {
        throw const StudentQrPaymentException(
          'Driver cannot receive payment.',
          code: 'DRIVER_PAYMENT_DISABLED',
        );
      }
      return profile;
    } on StudentQrPaymentException {
      rethrow;
    } on SocketException {
      throw const StudentQrPaymentException(
        'Check your connection and try again.',
      );
    } on HttpException {
      throw const StudentQrPaymentException(
        'Unable to reach the payment service.',
      );
    } on FormatException {
      throw const StudentQrPaymentException(
        'Driver profile response was invalid.',
      );
    } finally {
      client.close(force: true);
    }
  }

  Future<bool> isWalletPinSet() async {
    final base = _requireBase();
    final client = HttpClient();
    try {
      final request = await client
          .getUrl(_endpoint(base, '/wallet/pin/status'))
          .timeout(const Duration(seconds: 8));
      await _attachAuth(request);

      final decoded = await _readResponse(
        await request.close().timeout(const Duration(seconds: 20)),
        fallbackError: 'Unable to load wallet PIN status.',
      );
      return decoded is Map && decoded['pinSet'] == true;
    } finally {
      client.close(force: true);
    }
  }

  Future<void> setupWalletPin(String pin) async {
    _validatePin(pin);
    final base = _requireBase();
    final client = HttpClient();
    try {
      final request = await client
          .postUrl(_endpoint(base, '/wallet/pin/setup'))
          .timeout(const Duration(seconds: 8));
      request.headers.contentType = ContentType.json;
      await _attachAuth(request);
      request.add(utf8.encode(jsonEncode({'pin': pin.trim()})));

      await _readResponse(
        await request.close().timeout(const Duration(seconds: 20)),
        fallbackError: 'Unable to set wallet PIN.',
      );
    } finally {
      client.close(force: true);
    }
  }

  Future<void> changeWalletPin({
    required String currentPin,
    required String newPin,
  }) async {
    _validatePin(currentPin);
    _validatePin(newPin);
    final base = _requireBase();
    final client = HttpClient();
    try {
      final request = await client
          .postUrl(_endpoint(base, '/wallet/pin/setup'))
          .timeout(const Duration(seconds: 8));
      request.headers.contentType = ContentType.json;
      await _attachAuth(request);
      request.add(
        utf8.encode(
          jsonEncode({
            'currentPin': currentPin.trim(),
            'newPin': newPin.trim(),
          }),
        ),
      );

      await _readResponse(
        await request.close().timeout(const Duration(seconds: 20)),
        fallbackError: 'Unable to change wallet PIN.',
      );
    } finally {
      client.close(force: true);
    }
  }

  Future<QrPaymentResult> payDriver({
    required String driverId,
    required int amountNaira,
    required String clientRequestId,
    required String pin,
  }) async {
    _validatePin(pin);
    final base = _requireBase();
    final client = HttpClient();
    try {
      final request = await client
          .postUrl(_endpoint(base, '/wallet/pay-driver'))
          .timeout(const Duration(seconds: 8));
      request.headers.contentType = ContentType.json;
      await _attachAuth(request);
      request.add(
        utf8.encode(
          jsonEncode({
            'driverId': driverId.trim(),
            'amount': amountNaira,
            'clientRequestId': clientRequestId.trim(),
            'pin': pin.trim(),
          }),
        ),
      );

      final decoded = await _readResponse(
        await request.close().timeout(const Duration(seconds: 20)),
        fallbackError: 'Unable to pay driver.',
      );
      if (decoded is! Map) {
        throw const StudentQrPaymentException('Payment response was invalid.');
      }

      final result = QrPaymentResult.fromJson(
        Map<String, dynamic>.from(decoded),
      );
      if (result == null) {
        throw const StudentQrPaymentException('Payment response was invalid.');
      }
      return result;
    } finally {
      client.close(force: true);
    }
  }

  String createClientRequestId() {
    final uid = _currentUid ?? 'student';
    final timestamp = DateTime.now().millisecondsSinceEpoch;
    final token = List.generate(
      8,
      (_) => _random.nextInt(16).toRadixString(16),
    ).join();
    return 'qrpay_${_safeIdSegment(uid)}_${timestamp}_$token';
  }

  Uri _requireBase() {
    final base = _apiBaseUri;
    if (base == null) {
      throw const StudentQrPaymentException(
        'QR payments are not configured.',
        code: 'QR_PAYMENTS_NOT_CONFIGURED',
      );
    }
    return base;
  }

  Future<void> _attachAuth(HttpClientRequest request) async {
    final tokenProvider = _idTokenProvider;
    if (tokenProvider != null) {
      final token = (await tokenProvider())?.trim();
      if (token == null || token.isEmpty) {
        throw const StudentQrPaymentException('Authentication required.');
      }
      request.headers.set(HttpHeaders.authorizationHeader, 'Bearer $token');
      return;
    }

    final auth = _auth;
    if (auth == null) {
      throw const StudentQrPaymentException('Authentication required.');
    }
    final user = auth.currentUser;
    if (user == null) {
      throw const StudentQrPaymentException('Authentication required.');
    }
    final token = await user.getIdToken();
    request.headers.set(HttpHeaders.authorizationHeader, 'Bearer $token');
  }

  Future<Object?> _readResponse(
    HttpClientResponse response, {
    required String fallbackError,
  }) async {
    final bodyBytes = await response.fold<List<int>>(
      <int>[],
      (acc, e) => acc..addAll(e),
    );
    final decoded = _decodeBody(bodyBytes);
    if (response.statusCode < 200 || response.statusCode >= 300) {
      throw StudentQrPaymentException(
        _errorMessageFromBody(decoded, fallback: fallbackError),
        code: _errorCodeFromBody(decoded),
      );
    }
    return decoded;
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

  String? get _currentUid {
    final uid = (_currentUidProvider?.call() ?? _auth?.currentUser?.uid)
        ?.trim();
    return uid == null || uid.isEmpty ? null : uid;
  }

  void _validatePin(String pin) {
    if (!RegExp(r'^[0-9]{4}$').hasMatch(pin.trim())) {
      throw const StudentQrPaymentException(
        'Wallet PIN must be exactly 4 digits.',
        code: 'INVALID_WALLET_PIN',
      );
    }
  }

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

String? _readString(Object? value) {
  if (value == null) return null;
  final normalized = value.toString().trim();
  return normalized.isEmpty ? null : normalized;
}

int? _readInt(Object? value) {
  if (value is int) return value;
  if (value is num && value.isFinite) return value.truncate();
  return int.tryParse(value?.toString().trim() ?? '');
}

String _safeIdSegment(String value) {
  return value.replaceAll(RegExp(r'[^A-Za-z0-9_-]'), '_');
}
