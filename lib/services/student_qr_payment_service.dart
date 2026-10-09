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
const int kQrPaymentServiceChargeNaira = 10;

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

enum QrPaymentRecipientType { driverId, paymentCode }

/// A locally parsed payment target. It identifies the recipient without
/// treating QR-carried data as a trusted driver profile.
class QrPaymentRecipient {
  const QrPaymentRecipient._({required this.type, required this.value});

  static final RegExp _paymentCodePattern = RegExp(r'^[a-z0-9]{5}$');

  factory QrPaymentRecipient.driverId(String value) {
    final normalized = value.trim();
    if (normalized.isEmpty ||
        normalized.contains('/') ||
        normalized.contains('?')) {
      throw const StudentQrPaymentException(
        'Invalid driver QR.',
        code: 'INVALID_DRIVER_QR',
      );
    }
    return QrPaymentRecipient._(
      type: QrPaymentRecipientType.driverId,
      value: normalized,
    );
  }

  factory QrPaymentRecipient.paymentCode(String value) {
    final normalized = value.trim().toLowerCase();
    if (!_paymentCodePattern.hasMatch(normalized)) {
      throw const StudentQrPaymentException(
        'Enter a valid 5-character payment code.',
        code: 'INVALID_PAYMENT_CODE',
      );
    }
    return QrPaymentRecipient._(
      type: QrPaymentRecipientType.paymentCode,
      value: normalized,
    );
  }

  final QrPaymentRecipientType type;
  final String value;

  bool get isDriverId => type == QrPaymentRecipientType.driverId;
  bool get isPaymentCode => type == QrPaymentRecipientType.paymentCode;
  String get storageType => isDriverId ? 'driverId' : 'paymentCode';

  Map<String, String> get requestBody => {
    isDriverId ? 'driverId' : 'paymentCode': value,
  };

  bool matches(QrPaymentRecipient other) =>
      type == other.type && value == other.value;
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
    required this.driverId,
    required this.driverDisplayName,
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
  final String driverId;
  final String driverDisplayName;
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
    final driverId = _readString(json['driverId']);
    final driverDisplayName = _readString(json['driverDisplayName']);
    final currency = _readString(json['currency']) ?? 'NGN';
    if (txId == null ||
        amount == null ||
        driverAmount == null ||
        commissionAmount == null ||
        walletBalance == null ||
        driverId == null ||
        driverDisplayName == null) {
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
      driverId: driverId,
      driverDisplayName: driverDisplayName,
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

class PendingQrPaymentAttempt {
  const PendingQrPaymentAttempt({
    required this.clientRequestId,
    required this.recipient,
    required this.amountNaira,
    required this.createdAtMs,
    required this.updatedAtMs,
    this.requestSentAtMs,
    this.serviceChargeAmountNaira = kQrPaymentServiceChargeNaira,
    int? walletDebitAmountNaira,
  }) : walletDebitAmountNaira =
           walletDebitAmountNaira ?? amountNaira + serviceChargeAmountNaira;

  final String clientRequestId;
  final QrPaymentRecipient recipient;
  final int amountNaira;
  final int createdAtMs;
  final int updatedAtMs;
  final int? requestSentAtMs;
  final int serviceChargeAmountNaira;
  final int walletDebitAmountNaira;

  Map<String, dynamic> toJson() => {
    'clientRequestId': clientRequestId,
    'recipientType': recipient.storageType,
    'recipientValue': recipient.value,
    'amountNaira': amountNaira,
    'createdAtMs': createdAtMs,
    'updatedAtMs': updatedAtMs,
    'requestSentAtMs': requestSentAtMs,
    'serviceChargeAmountNaira': serviceChargeAmountNaira,
    'walletDebitAmountNaira': walletDebitAmountNaira,
  };

  PendingQrPaymentAttempt markRequestSent(int nowMs) {
    return PendingQrPaymentAttempt(
      clientRequestId: clientRequestId,
      recipient: recipient,
      amountNaira: amountNaira,
      createdAtMs: createdAtMs,
      updatedAtMs: nowMs,
      requestSentAtMs: nowMs,
      serviceChargeAmountNaira: serviceChargeAmountNaira,
      walletDebitAmountNaira: walletDebitAmountNaira,
    );
  }

  static PendingQrPaymentAttempt? fromJson(Map<String, dynamic> json) {
    final clientRequestId = _readString(json['clientRequestId']);
    final recipientType = _readString(json['recipientType']);
    final recipientValue = _readString(json['recipientValue']);
    final amount = _readInt(json['amountNaira']);
    final createdAtMs = _readInt(json['createdAtMs']);
    final updatedAtMs = _readInt(json['updatedAtMs']);
    final requestSentAtMs = _readInt(json['requestSentAtMs']);
    final serviceChargeAmountNaira =
        _readInt(json['serviceChargeAmountNaira']) ??
        kQrPaymentServiceChargeNaira;
    if (clientRequestId == null ||
        recipientType == null ||
        recipientValue == null ||
        amount == null ||
        amount <= 0 ||
        createdAtMs == null ||
        updatedAtMs == null) {
      return null;
    }

    try {
      final recipient = switch (recipientType) {
        'driverId' => QrPaymentRecipient.driverId(recipientValue),
        'paymentCode' => QrPaymentRecipient.paymentCode(recipientValue),
        _ => null,
      };
      if (recipient == null) return null;
      return PendingQrPaymentAttempt(
        clientRequestId: clientRequestId,
        recipient: recipient,
        amountNaira: amount,
        createdAtMs: createdAtMs,
        updatedAtMs: updatedAtMs,
        requestSentAtMs: requestSentAtMs,
        serviceChargeAmountNaira: serviceChargeAmountNaira,
        walletDebitAmountNaira:
            _readInt(json['walletDebitAmountNaira']) ??
            amount + serviceChargeAmountNaira,
      );
    } on StudentQrPaymentException {
      return null;
    }
  }

  static PendingQrPaymentAttempt? fromV1Json(Map<String, dynamic> json) {
    final migrated = <String, dynamic>{
      ...json,
      'recipientType': 'driverId',
      'recipientValue': json['driverId'],
    };
    return fromJson(migrated);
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
  static const _pendingAttemptPrefix = 'student_qr_payment_pending_v2';
  static const _legacyPendingAttemptPrefix = 'student_qr_payment_pending_v1';
  static const _pinExistenceHintPrefix = 'student_wallet_pin_hint_v1';
  static const _sentAttemptNotFoundClearGraceMs = 2 * 60 * 1000;
  static const _connectionTimeout = Duration(seconds: 8);
  static const _responseHeaderTimeout = Duration(seconds: 20);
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

  QrPaymentRecipient parsePaymentRecipientEntry(String value) {
    final normalized = value.trim();
    if (normalized.isEmpty) {
      throw const StudentQrPaymentException(
        'Enter a valid driver QR or payment code.',
        code: 'INVALID_DRIVER_QR',
      );
    }

    if (normalized.startsWith(qrPayloadPrefix)) {
      return QrPaymentRecipient.driverId(
        parseDriverIdFromQrPayload(normalized),
      );
    }

    if (normalized.startsWith(qrPaymentCodePayloadPrefix)) {
      return QrPaymentRecipient.paymentCode(
        normalized.substring(qrPaymentCodePayloadPrefix.length),
      );
    }

    return QrPaymentRecipient.paymentCode(normalized);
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

  Future<QrPaymentResult> payDriver({
    required QrPaymentRecipient recipient,
    required int amountNaira,
    required String clientRequestId,
    required String pin,
  }) async {
    _validatePin(pin);
    final base = _requireBase();
    final Object? decoded;
    try {
      decoded = await _readResponse(
        method: 'POST',
        endpoint: _endpoint(base, '/wallet/pay-driver'),
        body: {
          ...recipient.requestBody,
          'amount': amountNaira,
          'clientRequestId': clientRequestId.trim(),
          'pin': pin.trim(),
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
    required QrPaymentRecipient recipient,
    required int amountNaira,
    required String pin,
  }) async {
    final existingAttempt = await readPendingQrPaymentAttempt();
    // A previously sent request is resolved through the read-only status path
    // before PIN validation or another call to the money-moving endpoint.
    if (existingAttempt?.requestSentAtMs != null &&
        existingAttempt!.recipient.matches(recipient) &&
        existingAttempt.amountNaira == amountNaira) {
      final recoveredPayment = await _recoverCompletedPayment(existingAttempt);
      if (recoveredPayment != null) return recoveredPayment;
    }

    _validatePin(pin);
    final attempt = await _createOrReusePendingAttempt(
      recipient: recipient,
      amountNaira: amountNaira,
      existingAttempt: existingAttempt,
    );
    await _savePendingAttempt(attempt.markRequestSent(_nowMs));

    try {
      final result = await payDriver(
        recipient: recipient,
        amountNaira: amountNaira,
        clientRequestId: attempt.clientRequestId,
        pin: pin,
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
    QrPaymentRecipient? recipient,
  }) async {
    final attempt = await readPendingQrPaymentAttempt();
    if (attempt == null) return null;
    if (recipient != null && !attempt.recipient.matches(recipient)) {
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
            if (attempt.recipient.isDriverId)
              'driverId': attempt.recipient.value,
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
      final pendingKey = _pendingAttemptKey(uid);
      final raw = storage.getJsonMap(pendingKey);
      if (raw != null) {
        final attempt = PendingQrPaymentAttempt.fromJson(raw);
        if (attempt == null) await storage.remove(pendingKey);
        return attempt;
      }

      final legacyKey = _legacyPendingAttemptKey(uid);
      final legacyRaw = storage.getJsonMap(legacyKey);
      if (legacyRaw == null) return null;
      final migrated = PendingQrPaymentAttempt.fromV1Json(legacyRaw);
      if (migrated == null) {
        await storage.remove(legacyKey);
        return null;
      }
      await storage.setJsonMap(pendingKey, migrated.toJson());
      await storage.remove(legacyKey);
      return migrated;
    } on FormatException {
      await storage.remove(_pendingAttemptKey(uid));
      await storage.remove(_legacyPendingAttemptKey(uid));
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
    required QrPaymentRecipient recipient,
    required int amountNaira,
    required PendingQrPaymentAttempt? existingAttempt,
  }) async {
    if (amountNaira < kMinQrPaymentNaira || amountNaira > kMaxQrPaymentNaira) {
      throw const StudentQrPaymentException(
        'Payment amount is outside the allowed range.',
        code: 'INVALID_PAYMENT_AMOUNT',
      );
    }

    final existing = existingAttempt;
    if (existing != null) {
      if (existing.recipient.matches(recipient) &&
          existing.amountNaira == amountNaira) {
        return PendingQrPaymentAttempt(
          clientRequestId: existing.clientRequestId,
          recipient: existing.recipient,
          amountNaira: existing.amountNaira,
          createdAtMs: existing.createdAtMs,
          updatedAtMs: _nowMs,
          requestSentAtMs: existing.requestSentAtMs,
          serviceChargeAmountNaira: kQrPaymentServiceChargeNaira,
          walletDebitAmountNaira: amountNaira + kQrPaymentServiceChargeNaira,
        );
      }
      throw const StudentQrPaymentException(
        'A previous QR payment is still being checked. Open that payment or wait for it to finish before starting another.',
        code: 'QR_PAYMENT_PENDING_ATTEMPT',
      );
    }

    final nowMs = _nowMs;
    final attempt = PendingQrPaymentAttempt(
      clientRequestId: createClientRequestId(),
      recipient: recipient,
      amountNaira: amountNaira,
      createdAtMs: nowMs,
      updatedAtMs: nowMs,
      serviceChargeAmountNaira: kQrPaymentServiceChargeNaira,
      walletDebitAmountNaira: amountNaira + kQrPaymentServiceChargeNaira,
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

  String _legacyPendingAttemptKey(String uid) {
    return '$_legacyPendingAttemptPrefix.${_safeIdSegment(uid)}';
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
