import 'dart:convert';
import 'dart:io';

import 'package:firebase_auth/firebase_auth.dart';

int? _exactAmount(Object? value) =>
    value is int && value >= 0 && value <= 9007199254740991 ? value : null;

class WalletDepositServiceException implements Exception {
  const WalletDepositServiceException(this.message);

  final String message;

  @override
  String toString() => message;
}

class WalletDepositCheckout {
  const WalletDepositCheckout({
    required this.txRef,
    required this.paymentLink,
    this.amountNaira,
    this.commissionAmountNaira,
    this.creditedAmountNaira,
    this.currency,
  });

  final String txRef;
  final Uri paymentLink;
  final int? amountNaira;
  final int? commissionAmountNaira;
  final int? creditedAmountNaira;
  final String? currency;
}

class WalletDepositVerificationResult {
  const WalletDepositVerificationResult({
    required this.status,
    this.walletBalance,
    this.message,
    this.creditedAmountNaira,
    this.grossAmountKobo,
    this.digiCampFeeKobo,
    this.netDepositKobo,
    this.remainderBeforeKobo,
    this.remainderAfterKobo,
  });

  final String status;
  final int? walletBalance;
  final String? message;
  final int? creditedAmountNaira;
  final int? grossAmountKobo;
  final int? digiCampFeeKobo;
  final int? netDepositKobo;
  final int? remainderBeforeKobo;
  final int? remainderAfterKobo;

  bool get isSuccessful => status == 'successful';
  bool get isPending => status == 'pending';
  bool get isFailed => status == 'failed';
  bool get isReviewRequired => status == 'review_required';
}

class WalletDepositService {
  WalletDepositService({required Uri? apiBaseUri, FirebaseAuth? auth})
    : _apiBaseUri = apiBaseUri,
      _auth = auth;

  final Uri? _apiBaseUri;
  final FirebaseAuth? _auth;

  bool get isConfigured => _apiBaseUri != null;

  bool get requiresReceiptEmail {
    final email = _auth?.currentUser?.email?.trim() ?? '';
    return RegExp(
      r'^(?:driver|student)-v\d+-[a-z0-9_-]+@.+\.firebaseapp\.com$',
      caseSensitive: false,
    ).hasMatch(email);
  }

  Future<WalletDepositCheckout> initiateDeposit({
    required int amountNaira,
    String? receiptEmail,
  }) async {
    final base = _apiBaseUri;
    if (base == null) {
      throw const WalletDepositServiceException(
        'Wallet deposits are not configured.',
      );
    }
    if (amountNaira <= 0) {
      throw const WalletDepositServiceException(
        'Enter a valid deposit amount.',
      );
    }

    final client = HttpClient();
    try {
      final request = await client
          .postUrl(_depositInitiateEndpoint(base))
          .timeout(const Duration(seconds: 8));
      request.headers.contentType = ContentType.json;
      await _attachAuth(request);
      request.add(
        utf8.encode(
          jsonEncode({
            'amount': amountNaira,
            if (receiptEmail?.trim().isNotEmpty == true)
              'receiptEmail': receiptEmail!.trim(),
          }),
        ),
      );

      final response = await request.close().timeout(
        const Duration(seconds: 20),
      );
      final bodyBytes = await response.fold<List<int>>(
        <int>[],
        (acc, e) => acc..addAll(e),
      );
      final decoded = _decodeBody(bodyBytes);

      if (response.statusCode < 200 || response.statusCode >= 300) {
        throw WalletDepositServiceException(
          _errorMessageFromBody(
            decoded,
            fallback: 'Unable to start wallet deposit.',
          ),
        );
      }

      if (decoded is! Map) {
        throw const WalletDepositServiceException(
          'Deposit checkout response was invalid.',
        );
      }

      final success = decoded['success'] == true;
      final txRef = (decoded['txRef'] as String?)?.trim();
      final paymentLinkRaw = (decoded['paymentLink'] as String?)?.trim();
      final paymentLink = paymentLinkRaw == null
          ? null
          : Uri.tryParse(paymentLinkRaw);
      final amount = _readOptionalInt(decoded['amount']);
      final commissionAmount = _readOptionalInt(decoded['commissionAmount']);
      final creditedAmount = _readOptionalInt(decoded['creditedAmount']);
      final currency = (decoded['currency'] as String?)?.trim();

      if (!success ||
          txRef == null ||
          txRef.isEmpty ||
          paymentLink == null ||
          !paymentLink.hasScheme) {
        throw const WalletDepositServiceException(
          'Deposit checkout response was invalid.',
        );
      }

      return WalletDepositCheckout(
        txRef: txRef,
        paymentLink: paymentLink,
        amountNaira: amount,
        commissionAmountNaira: commissionAmount,
        creditedAmountNaira: creditedAmount,
        currency: currency == null || currency.isEmpty ? null : currency,
      );
    } on WalletDepositServiceException {
      rethrow;
    } on SocketException {
      throw const WalletDepositServiceException(
        'Check your connection and try again.',
      );
    } on HttpException {
      throw const WalletDepositServiceException(
        'Unable to reach the payment service.',
      );
    } on FormatException {
      throw const WalletDepositServiceException(
        'Deposit checkout response was invalid.',
      );
    } catch (_) {
      throw const WalletDepositServiceException(
        'Unable to start wallet deposit.',
      );
    } finally {
      client.close(force: true);
    }
  }

  Future<WalletDepositVerificationResult> verifyDeposit({
    required String txRef,
    required String transactionId,
  }) async {
    final base = _apiBaseUri;
    if (base == null) {
      throw const WalletDepositServiceException(
        'Wallet deposits are not configured.',
      );
    }

    final cleanTxRef = txRef.trim();
    final cleanTransactionId = transactionId.trim();
    if (cleanTxRef.isEmpty || cleanTransactionId.isEmpty) {
      throw const WalletDepositServiceException(
        'Deposit verification details are incomplete.',
      );
    }

    final client = HttpClient();
    try {
      final request = await client
          .postUrl(_depositVerifyEndpoint(base))
          .timeout(const Duration(seconds: 8));
      request.headers.contentType = ContentType.json;
      await _attachAuth(request);
      request.add(
        utf8.encode(
          jsonEncode({
            'txRef': cleanTxRef,
            'transactionId': cleanTransactionId,
          }),
        ),
      );

      final response = await request.close().timeout(
        const Duration(seconds: 20),
      );
      final bodyBytes = await response.fold<List<int>>(
        <int>[],
        (acc, e) => acc..addAll(e),
      );
      final decoded = _decodeBody(bodyBytes);

      if (response.statusCode < 200 || response.statusCode >= 300) {
        if (response.statusCode == HttpStatus.notFound) {
          return const WalletDepositVerificationResult(
            status: 'pending',
            message: 'Deposit verification is not available yet.',
          );
        }
        throw WalletDepositServiceException(
          _errorMessageFromBody(decoded, fallback: 'Unable to verify deposit.'),
        );
      }

      if (decoded is! Map) {
        throw const WalletDepositServiceException(
          'Deposit verification response was invalid.',
        );
      }

      final status = (decoded['status'] ?? '').toString().trim().toLowerCase();
      if (status.isEmpty) {
        throw const WalletDepositServiceException(
          'Deposit verification response was invalid.',
        );
      }

      final walletBalanceRaw = decoded['walletBalance'];
      final walletBalance = walletBalanceRaw is num
          ? walletBalanceRaw.toInt()
          : int.tryParse((walletBalanceRaw ?? '').toString());
      final message = (decoded['message'] as String?)?.trim();

      return WalletDepositVerificationResult(
        status: status,
        walletBalance: walletBalance,
        message: message == null || message.isEmpty ? null : message,
        creditedAmountNaira: _exactAmount(decoded['creditedAmount']),
        grossAmountKobo: _exactAmount(decoded['grossAmountKobo']),
        digiCampFeeKobo: _exactAmount(decoded['digiCampFeeKobo']),
        netDepositKobo: _exactAmount(decoded['netDepositKobo']),
        remainderBeforeKobo: _exactAmount(decoded['remainderBeforeKobo']),
        remainderAfterKobo: _exactAmount(decoded['remainderAfterKobo']),
      );
    } on WalletDepositServiceException {
      rethrow;
    } on SocketException {
      throw const WalletDepositServiceException(
        'Check your connection and try again.',
      );
    } on HttpException {
      throw const WalletDepositServiceException(
        'Unable to reach the payment service.',
      );
    } on FormatException {
      throw const WalletDepositServiceException(
        'Deposit verification response was invalid.',
      );
    } catch (_) {
      throw const WalletDepositServiceException('Unable to verify deposit.');
    } finally {
      client.close(force: true);
    }
  }

  Future<void> _attachAuth(HttpClientRequest request) async {
    final auth = _auth;
    if (auth == null) return;
    final user = auth.currentUser;
    if (user == null) return;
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

  int? _readOptionalInt(Object? value) {
    if (value == null) return null;
    if (value is int) return value;
    if (value is num && value.isFinite) return value.truncate();
    return int.tryParse(value.toString().trim());
  }

  Uri _depositInitiateEndpoint(Uri base) {
    final path = base.path.endsWith('/')
        ? '${base.path}wallet/deposit/initiate'
        : '${base.path}/wallet/deposit/initiate';
    return base.replace(path: path);
  }

  Uri _depositVerifyEndpoint(Uri base) {
    final path = base.path.endsWith('/')
        ? '${base.path}wallet/deposit/verify'
        : '${base.path}/wallet/deposit/verify';
    return base.replace(path: path);
  }
}
