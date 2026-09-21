import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:math';

import 'package:firebase_auth/firebase_auth.dart';
import 'package:http/http.dart' as http;
import 'package:http/io_client.dart';

import 'local_storage.dart';

const int kMinQrPaymentNaira = 50;
const int kMaxQrPaymentNaira = 5000;

class StudentQrPaymentException implements Exception {
  const StudentQrPaymentException(this.message, {this.code});

  final String message;
  final String? code;

  @override
  String toString() => message;
}

class QrPaymentStatusUnknownException extends StudentQrPaymentException {
  const QrPaymentStatusUnknownException()
    : super(
        'Checking payment status. Do not submit another payment yet.',
        code: 'QR_PAYMENT_STATUS_UNKNOWN',
      );
}

class DriverPaymentProfile {
  const DriverPaymentProfile({
    required this.driverId,
    required this.displayName,
    required this.canReceivePayment,
    this.paymentCode,
    this.photoUrl,
    this.vehicleLabel,
    this.plateNumberLast4,
  });

  final String driverId;
  final String displayName;
  final bool canReceivePayment;
  final String? paymentCode;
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
      paymentCode: _readString(json['paymentCode']),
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
    this.serviceChargeAmountNaira = 0,
    int? walletDebitAmountNaira,
    int? totalPlatformFeeAmountNaira,
    this.hasActiveRide,
    this.activeRideId,
    this.activeRideStatus,
    this.pricingPolicyVersion,
  }) : walletDebitAmountNaira = walletDebitAmountNaira ?? amountNaira,
       totalPlatformFeeAmountNaira =
           totalPlatformFeeAmountNaira ??
           commissionAmountNaira + serviceChargeAmountNaira;

  final String txId;
  final int amountNaira;
  final int driverAmountNaira;
  final int commissionAmountNaira;
  final int walletBalanceNaira;
  final String currency;
  final bool idempotent;
  final int serviceChargeAmountNaira;
  final int walletDebitAmountNaira;
  final int totalPlatformFeeAmountNaira;
  final bool? hasActiveRide;
  final String? activeRideId;
  final String? activeRideStatus;
  final String? pricingPolicyVersion;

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
      serviceChargeAmountNaira: _readInt(json['serviceChargeAmount']) ?? 0,
      walletDebitAmountNaira: _readInt(json['walletDebitAmount']),
      totalPlatformFeeAmountNaira: _readInt(json['totalPlatformFeeAmount']),
      hasActiveRide: json['hasActiveRide'] is bool
          ? json['hasActiveRide'] as bool
          : null,
      activeRideId: _readString(json['activeRideId']),
      activeRideStatus: _readString(json['activeRideStatus']),
      pricingPolicyVersion: _readString(json['pricingPolicyVersion']),
    );
  }
}

class QrPaymentQuote {
  const QrPaymentQuote({
    required this.amountNaira,
    required this.driverAmountNaira,
    required this.commissionAmountNaira,
    required this.serviceChargeAmountNaira,
    required this.walletDebitAmountNaira,
    required this.totalPlatformFeeAmountNaira,
    required this.hasActiveRide,
    required this.quoteToken,
    required this.expiresAtMs,
    required this.currency,
    required this.pricingPolicyVersion,
    this.activeRideId,
    this.activeRideStatus,
  });

  final int amountNaira;
  final int driverAmountNaira;
  final int commissionAmountNaira;
  final int serviceChargeAmountNaira;
  final int walletDebitAmountNaira;
  final int totalPlatformFeeAmountNaira;
  final bool hasActiveRide;
  final String quoteToken;
  final int expiresAtMs;
  final String currency;
  final String pricingPolicyVersion;
  final String? activeRideId;
  final String? activeRideStatus;

  bool isUsableFor(int amountNaira) {
    return this.amountNaira == amountNaira &&
        quoteToken.isNotEmpty &&
        expiresAtMs > DateTime.now().millisecondsSinceEpoch;
  }

  static QrPaymentQuote? fromJson(Map<String, dynamic> json) {
    final amount = _readInt(json['amount']);
    final driverAmount = _readInt(json['driverAmount']);
    final commissionAmount = _readInt(json['commissionAmount']);
    final serviceChargeAmount = _readInt(json['serviceChargeAmount']);
    final walletDebitAmount = _readInt(json['walletDebitAmount']);
    final totalPlatformFeeAmount = _readInt(json['totalPlatformFeeAmount']);
    final quoteToken = _readString(json['quoteToken']);
    final expiresAtMs = _readInt(json['expiresAtMs']);
    final pricingPolicyVersion = _readString(json['pricingPolicyVersion']);
    if (amount == null ||
        driverAmount == null ||
        commissionAmount == null ||
        serviceChargeAmount == null ||
        walletDebitAmount == null ||
        totalPlatformFeeAmount == null ||
        quoteToken == null ||
        expiresAtMs == null ||
        pricingPolicyVersion == null ||
        json['hasActiveRide'] is! bool) {
      return null;
    }
    return QrPaymentQuote(
      amountNaira: amount,
      driverAmountNaira: driverAmount,
      commissionAmountNaira: commissionAmount,
      serviceChargeAmountNaira: serviceChargeAmount,
      walletDebitAmountNaira: walletDebitAmount,
      totalPlatformFeeAmountNaira: totalPlatformFeeAmount,
      hasActiveRide: json['hasActiveRide'] as bool,
      quoteToken: quoteToken,
      expiresAtMs: expiresAtMs,
      currency: _readString(json['currency']) ?? 'NGN',
      pricingPolicyVersion: pricingPolicyVersion,
      activeRideId: _readString(json['activeRideId']),
      activeRideStatus: _readString(json['activeRideStatus']),
    );
  }
}

class PendingQrPaymentAttempt {
  const PendingQrPaymentAttempt({
    required this.clientRequestId,
    required this.driverId,
    required this.amountNaira,
    required this.createdAtMs,
    required this.updatedAtMs,
    this.requestSentAtMs,
    this.pricingQuoteToken,
    this.serviceChargeAmountNaira,
    this.walletDebitAmountNaira,
    this.quoteExpiresAtMs,
  });

  final String clientRequestId;
  final String driverId;
  final int amountNaira;
  final int createdAtMs;
  final int updatedAtMs;
  final int? requestSentAtMs;
  final String? pricingQuoteToken;
  final int? serviceChargeAmountNaira;
  final int? walletDebitAmountNaira;
  final int? quoteExpiresAtMs;

  Map<String, dynamic> toJson() => {
    'clientRequestId': clientRequestId,
    'driverId': driverId,
    'amountNaira': amountNaira,
    'createdAtMs': createdAtMs,
    'updatedAtMs': updatedAtMs,
    'requestSentAtMs': requestSentAtMs,
    'pricingQuoteToken': pricingQuoteToken,
    'serviceChargeAmountNaira': serviceChargeAmountNaira,
    'walletDebitAmountNaira': walletDebitAmountNaira,
    'quoteExpiresAtMs': quoteExpiresAtMs,
  };

  PendingQrPaymentAttempt markRequestSent(int nowMs) {
    return PendingQrPaymentAttempt(
      clientRequestId: clientRequestId,
      driverId: driverId,
      amountNaira: amountNaira,
      createdAtMs: createdAtMs,
      updatedAtMs: nowMs,
      requestSentAtMs: nowMs,
      pricingQuoteToken: pricingQuoteToken,
      serviceChargeAmountNaira: serviceChargeAmountNaira,
      walletDebitAmountNaira: walletDebitAmountNaira,
      quoteExpiresAtMs: quoteExpiresAtMs,
    );
  }

  static PendingQrPaymentAttempt? fromJson(Map<String, dynamic> json) {
    final clientRequestId = _readString(json['clientRequestId']);
    final driverId = _readString(json['driverId']);
    final amount = _readInt(json['amountNaira']);
    final createdAtMs = _readInt(json['createdAtMs']);
    final updatedAtMs = _readInt(json['updatedAtMs']);
    final requestSentAtMs = _readInt(json['requestSentAtMs']);
    if (clientRequestId == null ||
        driverId == null ||
        amount == null ||
        amount <= 0 ||
        createdAtMs == null ||
        updatedAtMs == null) {
      return null;
    }

    return PendingQrPaymentAttempt(
      clientRequestId: clientRequestId,
      driverId: driverId,
      amountNaira: amount,
      createdAtMs: createdAtMs,
      updatedAtMs: updatedAtMs,
      requestSentAtMs: requestSentAtMs,
      pricingQuoteToken: _readString(json['pricingQuoteToken']),
      serviceChargeAmountNaira: _readInt(json['serviceChargeAmountNaira']),
      walletDebitAmountNaira: _readInt(json['walletDebitAmountNaira']),
      quoteExpiresAtMs: _readInt(json['quoteExpiresAtMs']),
    );
  }
}

class QrPaymentStatusResult {
  const QrPaymentStatusResult({
    required this.status,
    required this.clientRequestId,
    this.payment,
  });

  final String status;
  final String clientRequestId;
  final QrPaymentResult? payment;

  bool get isSuccessful => status == 'successful' && payment != null;
  bool get isNotFound => status == 'not_found';

  static QrPaymentStatusResult? fromJson(Map<String, dynamic> json) {
    final status = _readString(json['status'])?.toLowerCase();
    final clientRequestId = _readString(json['clientRequestId']);
    if (status == null || clientRequestId == null) return null;

    if (status == 'successful') {
      final payment = QrPaymentResult.fromJson(json);
      if (payment == null) return null;
      return QrPaymentStatusResult(
        status: status,
        clientRequestId: clientRequestId,
        payment: payment,
      );
    }

    return QrPaymentStatusResult(
      status: status,
      clientRequestId: clientRequestId,
    );
  }
}

class QrPaymentRecoveryResult {
  const QrPaymentRecoveryResult({
    required this.attempt,
    required this.status,
    this.payment,
  });

  final PendingQrPaymentAttempt attempt;
  final String status;
  final QrPaymentResult? payment;

  bool get isSuccessful => status == 'successful' && payment != null;
  bool get isNotFound => status == 'not_found';
}

class StudentQrPaymentService {
  /// Creates a payment service with one lazily initialized persistent client.
  ///
  /// When [httpClient] is provided, ownership transfers to this service and the
  /// client is closed by [dispose].
  StudentQrPaymentService({
    required Uri? apiBaseUri,
    FirebaseAuth? auth,
    Random? random,
    LocalStorage? storage,
    int Function()? nowMsProvider,
    String? Function()? currentUidProvider,
    Future<String?> Function()? idTokenProvider,
    http.Client? httpClient,
  }) : _apiBaseUri = apiBaseUri,
       _auth = auth,
       _random = random ?? Random.secure(),
       _storage = storage,
       _nowMsProvider = nowMsProvider,
       _currentUidProvider = currentUidProvider,
       _idTokenProvider = idTokenProvider,
       _httpClient = httpClient;

  static const qrPayloadPrefix = 'uniride://pay/driver/';
  static const qrPaymentCodePayloadPrefix = 'uniride://pay/code/';
  static const _pendingAttemptPrefix = 'student_qr_payment_pending_v1';
  static const _pinExistenceHintPrefix = 'student_wallet_pin_hint_v1';
  static const _sentAttemptNotFoundClearGraceMs = 2 * 60 * 1000;
  static const _connectionTimeout = Duration(seconds: 8);
  static const _responseHeaderTimeout = Duration(seconds: 20);
  static final RegExp _paymentCodePattern = RegExp(r'^[a-z0-9]{5}$');

  final Uri? _apiBaseUri;
  final FirebaseAuth? _auth;
  final Random _random;
  final LocalStorage? _storage;
  final int Function()? _nowMsProvider;
  final String? Function()? _currentUidProvider;
  final Future<String?> Function()? _idTokenProvider;
  http.Client? _httpClient;
  bool _disposed = false;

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

  String normalizePaymentCode(String value) {
    final normalized = value.trim().toLowerCase();
    if (!_paymentCodePattern.hasMatch(normalized)) {
      throw const StudentQrPaymentException(
        'Enter a valid 5-character payment code.',
        code: 'INVALID_PAYMENT_CODE',
      );
    }
    return normalized;
  }

  Future<DriverPaymentProfile> resolveDriverProfileEntry(String value) async {
    final normalized = value.trim();
    if (normalized.isEmpty) {
      throw const StudentQrPaymentException(
        'Enter a valid driver QR or payment code.',
        code: 'INVALID_DRIVER_QR',
      );
    }

    if (normalized.startsWith(qrPayloadPrefix)) {
      return fetchDriverProfile(parseDriverIdFromQrPayload(normalized));
    }

    if (normalized.startsWith(qrPaymentCodePayloadPrefix)) {
      final paymentCode = normalizePaymentCode(
        normalized.substring(qrPaymentCodePayloadPrefix.length),
      );
      return fetchDriverProfileByPaymentCode(paymentCode);
    }

    return fetchDriverProfileByPaymentCode(normalizePaymentCode(normalized));
  }

  Future<DriverPaymentProfile> fetchDriverProfile(String driverId) async {
    final normalizedDriverId = driverId.trim();
    if (normalizedDriverId.isEmpty) {
      throw const StudentQrPaymentException(
        'Invalid driver QR.',
        code: 'INVALID_DRIVER_QR',
      );
    }

    return _fetchDriverProfileFromPath(
      '/payments/driver-profile/$normalizedDriverId',
    );
  }

  Future<DriverPaymentProfile> fetchDriverProfileByPaymentCode(
    String paymentCode,
  ) async {
    final normalizedPaymentCode = normalizePaymentCode(paymentCode);
    return _fetchDriverProfileFromPath(
      '/payments/driver-profile/code/$normalizedPaymentCode',
    );
  }

  Future<DriverPaymentProfile> _fetchDriverProfileFromPath(String path) async {
    final base = _requireBase();
    try {
      final decoded = await _readResponse(
        method: 'GET',
        endpoint: _endpoint(base, path),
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
    } on http.ClientException {
      throw const StudentQrPaymentException(
        'Check your connection and try again.',
      );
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
    }
  }

  Future<bool> isWalletPinSet() async {
    final base = _requireBase();
    final decoded = await _readResponse(
      method: 'GET',
      endpoint: _endpoint(base, '/wallet/pin/status'),
      fallbackError: 'Unable to load wallet PIN status.',
    );
    final rawPinSet = decoded is Map ? decoded['pinSet'] : null;
    final pinSet = rawPinSet == true;
    if (rawPinSet is bool) {
      await _cacheWalletPinSet(pinSet);
    }
    return pinSet;
  }

  /// Returns the last server-confirmed PIN existence state for the current
  /// user. This is a UI hint only; payment authorization remains server-side.
  bool? readCachedWalletPinSet() {
    final storage = _storage;
    final uid = _currentUid;
    if (storage == null || uid == null) return null;
    try {
      final raw = storage.getJsonMap(_pinExistenceHintKey(uid));
      final pinSet = raw?['pinSet'];
      return pinSet is bool ? pinSet : null;
    } on FormatException {
      unawaited(storage.remove(_pinExistenceHintKey(uid)));
      return null;
    }
  }

  Future<void> setupWalletPin(String pin) async {
    _validatePin(pin);
    final base = _requireBase();
    await _readResponse(
      method: 'POST',
      endpoint: _endpoint(base, '/wallet/pin/setup'),
      body: {'pin': pin.trim()},
      fallbackError: 'Unable to set wallet PIN.',
    );
    await _cacheWalletPinSet(true);
  }

  Future<void> changeWalletPin({
    required String currentPin,
    required String newPin,
  }) async {
    _validatePin(currentPin);
    _validatePin(newPin);
    final base = _requireBase();
    await _readResponse(
      method: 'POST',
      endpoint: _endpoint(base, '/wallet/pin/setup'),
      body: {'currentPin': currentPin.trim(), 'newPin': newPin.trim()},
      fallbackError: 'Unable to change wallet PIN.',
    );
    await _cacheWalletPinSet(true);
  }

  Future<QrPaymentQuote> fetchPayDriverQuote({
    required String driverId,
    required int amountNaira,
  }) async {
    final base = _requireBase();
    final decoded = await _readResponse(
      method: 'POST',
      endpoint: _endpoint(base, '/wallet/pay-driver/quote'),
      body: {'driverId': driverId.trim(), 'amount': amountNaira},
      fallbackError: 'Unable to load payment pricing.',
    );
    if (decoded is! Map) {
      throw const StudentQrPaymentException(
        'Payment pricing response was invalid.',
      );
    }
    final quote = QrPaymentQuote.fromJson(Map<String, dynamic>.from(decoded));
    if (quote == null || quote.amountNaira != amountNaira) {
      throw const StudentQrPaymentException(
        'Payment pricing response was invalid.',
      );
    }
    return quote;
  }

  Future<QrPaymentResult> payDriver({
    required String driverId,
    required int amountNaira,
    required String clientRequestId,
    required String pin,
    String? pricingQuoteToken,
  }) async {
    _validatePin(pin);
    final base = _requireBase();
    final Object? decoded;
    try {
      decoded = await _readResponse(
        method: 'POST',
        endpoint: _endpoint(base, '/wallet/pay-driver'),
        body: {
          'driverId': driverId.trim(),
          'amount': amountNaira,
          'clientRequestId': clientRequestId.trim(),
          'pin': pin.trim(),
          if (pricingQuoteToken != null && pricingQuoteToken.trim().isNotEmpty)
            'pricingQuoteToken': pricingQuoteToken.trim(),
        },
        fallbackError: 'Unable to pay driver.',
      );
    } on StudentQrPaymentException catch (error) {
      if (error.code == 'WALLET_PIN_NOT_SET') {
        await _cacheWalletPinSet(false);
      } else if (const {
        'INVALID_WALLET_PIN',
        'WALLET_PIN_LOCKED',
      }.contains(error.code)) {
        await _cacheWalletPinSet(true);
      }
      rethrow;
    }
    if (decoded is! Map) {
      throw const StudentQrPaymentException('Payment response was invalid.');
    }

    final result = QrPaymentResult.fromJson(Map<String, dynamic>.from(decoded));
    if (result == null) {
      throw const StudentQrPaymentException('Payment response was invalid.');
    }
    await _cacheWalletPinSet(true);
    return result;
  }

  Future<QrPaymentResult> payDriverWithRecovery({
    required String driverId,
    required int amountNaira,
    required String pin,
    QrPaymentQuote? quote,
  }) async {
    final existingAttempt = await readPendingQrPaymentAttempt();
    // A previously sent request is resolved through the read-only status path
    // before PIN validation or another call to the money-moving endpoint.
    if (existingAttempt?.requestSentAtMs != null &&
        existingAttempt!.driverId == driverId.trim() &&
        existingAttempt.amountNaira == amountNaira) {
      final recoveredPayment = await _recoverCompletedPayment(existingAttempt);
      if (recoveredPayment != null) return recoveredPayment;
    }

    _validatePin(pin);
    final attempt = await _createOrReusePendingAttempt(
      driverId: driverId,
      amountNaira: amountNaira,
      quote: quote,
      existingAttempt: existingAttempt,
    );
    await _savePendingAttempt(attempt.markRequestSent(_nowMs));

    try {
      final result = await payDriver(
        driverId: driverId,
        amountNaira: amountNaira,
        clientRequestId: attempt.clientRequestId,
        pin: pin,
        pricingQuoteToken: attempt.pricingQuoteToken,
      );
      await _clearPendingAttempt(attempt);
      return result;
    } on StudentQrPaymentException catch (error) {
      if (_canClearPendingAttemptForError(error.code)) {
        await _clearPendingAttempt(attempt);
      }
      rethrow;
    } on TimeoutException {
      throw const QrPaymentStatusUnknownException();
    } on SocketException {
      throw const QrPaymentStatusUnknownException();
    } on http.ClientException {
      throw const QrPaymentStatusUnknownException();
    } on FormatException {
      throw const QrPaymentStatusUnknownException();
    } on HttpException {
      throw const QrPaymentStatusUnknownException();
    }
  }

  Future<QrPaymentResult?> _recoverCompletedPayment(
    PendingQrPaymentAttempt attempt,
  ) async {
    try {
      final status = await fetchPayDriverStatus(attempt);
      if (status.isSuccessful) {
        await _clearPendingAttempt(attempt);
        return status.payment;
      }
      if (status.isNotFound) return null;
      throw const QrPaymentStatusUnknownException();
    } on TimeoutException {
      throw const QrPaymentStatusUnknownException();
    } on SocketException {
      throw const QrPaymentStatusUnknownException();
    } on http.ClientException {
      throw const QrPaymentStatusUnknownException();
    } on FormatException {
      throw const QrPaymentStatusUnknownException();
    } on HttpException {
      throw const QrPaymentStatusUnknownException();
    }
  }

  Future<QrPaymentRecoveryResult?> recoverPendingQrPayment({
    String? driverId,
  }) async {
    final attempt = await readPendingQrPaymentAttempt();
    if (attempt == null) return null;
    final normalizedDriverId = driverId?.trim();
    if (normalizedDriverId != null &&
        normalizedDriverId.isNotEmpty &&
        attempt.driverId != normalizedDriverId) {
      return QrPaymentRecoveryResult(attempt: attempt, status: 'pending');
    }

    try {
      final status = await fetchPayDriverStatus(attempt);
      if (status.isSuccessful) {
        await _clearPendingAttempt(attempt);
        return QrPaymentRecoveryResult(
          attempt: attempt,
          status: status.status,
          payment: status.payment,
        );
      }
      if (status.isNotFound && _canClearNotFoundAttempt(attempt)) {
        await _clearPendingAttempt(attempt);
      }
      return QrPaymentRecoveryResult(attempt: attempt, status: status.status);
    } on StudentQrPaymentException {
      return QrPaymentRecoveryResult(attempt: attempt, status: 'pending');
    } on TimeoutException {
      return QrPaymentRecoveryResult(attempt: attempt, status: 'pending');
    } on SocketException {
      return QrPaymentRecoveryResult(attempt: attempt, status: 'pending');
    } on http.ClientException {
      return QrPaymentRecoveryResult(attempt: attempt, status: 'pending');
    }
  }

  Future<QrPaymentStatusResult> fetchPayDriverStatus(
    PendingQrPaymentAttempt attempt,
  ) async {
    final base = _requireBase();
    final endpoint =
        _endpoint(
          base,
          '/wallet/pay-driver/status/${Uri.encodeComponent(attempt.clientRequestId)}',
        ).replace(
          queryParameters: {
            'driverId': attempt.driverId,
            'amount': attempt.amountNaira.toString(),
          },
        );
    final decoded = await _readResponse(
      method: 'GET',
      endpoint: endpoint,
      fallbackError: 'Unable to check payment status.',
    );
    if (decoded is! Map) {
      throw const StudentQrPaymentException(
        'Payment status response was invalid.',
      );
    }
    final status = QrPaymentStatusResult.fromJson(
      Map<String, dynamic>.from(decoded),
    );
    if (status == null ||
        status.clientRequestId != attempt.clientRequestId ||
        (status.payment != null &&
            status.payment!.amountNaira != attempt.amountNaira)) {
      throw const StudentQrPaymentException(
        'Payment status response was invalid.',
      );
    }
    return status;
  }

  Future<PendingQrPaymentAttempt?> readPendingQrPaymentAttempt() async {
    final storage = _storage;
    if (storage == null) return null;
    final uid = _currentUid;
    if (uid == null) return null;
    try {
      final raw = storage.getJsonMap(_pendingAttemptKey(uid));
      if (raw == null) return null;
      final attempt = PendingQrPaymentAttempt.fromJson(raw);
      if (attempt == null) {
        await storage.remove(_pendingAttemptKey(uid));
      }
      return attempt;
    } on FormatException {
      await storage.remove(_pendingAttemptKey(uid));
      return null;
    }
  }

  String createClientRequestId() {
    final uid = _currentUid ?? 'student';
    final timestamp = _nowMs;
    final token = List.generate(
      8,
      (_) => _random.nextInt(16).toRadixString(16),
    ).join();
    return 'qrpay_${_safeIdSegment(uid)}_${timestamp}_$token';
  }

  Future<PendingQrPaymentAttempt> _createOrReusePendingAttempt({
    required String driverId,
    required int amountNaira,
    QrPaymentQuote? quote,
    required PendingQrPaymentAttempt? existingAttempt,
  }) async {
    final normalizedDriverId = driverId.trim();
    if (normalizedDriverId.isEmpty) {
      throw const StudentQrPaymentException(
        'Invalid driver QR.',
        code: 'INVALID_DRIVER_QR',
      );
    }
    if (amountNaira < kMinQrPaymentNaira || amountNaira > kMaxQrPaymentNaira) {
      throw const StudentQrPaymentException(
        'Payment amount is outside the allowed range.',
        code: 'INVALID_PAYMENT_AMOUNT',
      );
    }

    final existing = existingAttempt;
    if (existing != null) {
      if (existing.driverId == normalizedDriverId &&
          existing.amountNaira == amountNaira) {
        return existing;
      }
      throw const StudentQrPaymentException(
        'A previous QR payment is still being checked. Open that payment or wait for it to finish before starting another.',
        code: 'QR_PAYMENT_PENDING_ATTEMPT',
      );
    }

    final nowMs = _nowMs;
    final attempt = PendingQrPaymentAttempt(
      clientRequestId: createClientRequestId(),
      driverId: normalizedDriverId,
      amountNaira: amountNaira,
      createdAtMs: nowMs,
      updatedAtMs: nowMs,
      pricingQuoteToken: quote?.quoteToken,
      serviceChargeAmountNaira: quote?.serviceChargeAmountNaira,
      walletDebitAmountNaira: quote?.walletDebitAmountNaira,
      quoteExpiresAtMs: quote?.expiresAtMs,
    );
    await _savePendingAttempt(attempt);
    return attempt;
  }

  Future<void> _savePendingAttempt(PendingQrPaymentAttempt attempt) async {
    final storage = _storage;
    final uid = _currentUid;
    if (storage == null || uid == null) return;
    await storage.setJsonMap(_pendingAttemptKey(uid), attempt.toJson());
  }

  Future<void> _clearPendingAttempt(PendingQrPaymentAttempt attempt) async {
    final storage = _storage;
    final uid = _currentUid;
    if (storage == null || uid == null) return;
    final current = await readPendingQrPaymentAttempt();
    if (current?.clientRequestId != attempt.clientRequestId) return;
    await storage.remove(_pendingAttemptKey(uid));
  }

  bool _canClearPendingAttemptForError(String? code) {
    return const {
      'INVALID_WALLET_PIN',
      'WALLET_PIN_LOCKED',
      'WALLET_PIN_NOT_SET',
      'INSUFFICIENT_BALANCE',
      'DRIVER_PAYMENT_DISABLED',
      'DRIVER_PROFILE_NOT_FOUND',
      'SELF_PAYMENT_NOT_ALLOWED',
      'IDEMPOTENCY_CONFLICT',
      'INVALID_PRICING_QUOTE',
      'PRICING_QUOTE_CONFLICT',
      'PRICING_QUOTE_EXPIRED',
    }.contains(code);
  }

  bool _canClearNotFoundAttempt(PendingQrPaymentAttempt attempt) {
    final requestSentAtMs = attempt.requestSentAtMs;
    if (requestSentAtMs == null) return true;
    return _nowMs - requestSentAtMs >= _sentAttemptNotFoundClearGraceMs;
  }

  String _pendingAttemptKey(String uid) {
    return '$_pendingAttemptPrefix.${_safeIdSegment(uid)}';
  }

  String _pinExistenceHintKey(String uid) {
    return '$_pinExistenceHintPrefix.${_safeIdSegment(uid)}';
  }

  Future<void> _cacheWalletPinSet(bool pinSet) async {
    final storage = _storage;
    final uid = _currentUid;
    if (storage == null || uid == null) return;
    try {
      await storage.setJsonMap(_pinExistenceHintKey(uid), {
        'pinSet': pinSet,
        'updatedAtMs': _nowMs,
      });
    } catch (_) {
      // This cache is only a latency hint and must never affect a payment.
    }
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

  Future<void> _attachAuth(http.BaseRequest request) async {
    final tokenProvider = _idTokenProvider;
    if (tokenProvider != null) {
      final token = (await tokenProvider())?.trim();
      if (token == null || token.isEmpty) {
        throw const StudentQrPaymentException('Authentication required.');
      }
      request.headers[HttpHeaders.authorizationHeader] = 'Bearer $token';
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
    request.headers[HttpHeaders.authorizationHeader] = 'Bearer $token';
  }

  Future<Object?> _readResponse({
    required String method,
    required Uri endpoint,
    Object? body,
    required String fallbackError,
  }) async {
    final client = _requireHttpClient();
    final request = http.Request(method, endpoint);
    request.headers[HttpHeaders.acceptHeader] = ContentType.json.mimeType;
    if (body != null) {
      request.headers[HttpHeaders.contentTypeHeader] =
          ContentType.json.mimeType;
      request.bodyBytes = utf8.encode(jsonEncode(body));
    }
    await _attachAuth(request);

    final response = await client.send(request).timeout(_responseHeaderTimeout);
    final bodyBytes = await response.stream.fold<List<int>>(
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

  http.Client _requireHttpClient() {
    if (_disposed) {
      throw StateError('StudentQrPaymentService has been disposed.');
    }
    return _httpClient ??= IOClient(
      HttpClient()..connectionTimeout = _connectionTimeout,
    );
  }

  void dispose() {
    if (_disposed) return;
    _disposed = true;
    _httpClient?.close();
    _httpClient = null;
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

  int get _nowMs =>
      _nowMsProvider?.call() ?? DateTime.now().millisecondsSinceEpoch;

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
