import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:math';

import 'package:firebase_auth/firebase_auth.dart';

class WalletWithdrawalException implements Exception {
  const WalletWithdrawalException(this.message, {this.withdrawal});

  final String message;
  final WalletWithdrawalResult? withdrawal;

  @override
  String toString() => message;
}

class WalletWithdrawalStatusUnknownException extends WalletWithdrawalException {
  const WalletWithdrawalStatusUnknownException()
    : super(
        'Checking withdrawal status. Do not submit another withdrawal yet.',
      );
}

class WithdrawalBank {
  const WithdrawalBank({required this.name, required this.code});

  final String name;
  final String code;

  static WithdrawalBank? fromJson(Map<String, dynamic> json) {
    final name = _readString(json['name']);
    final code = _readString(json['code']);
    if (name == null || code == null) return null;
    return WithdrawalBank(name: name, code: code);
  }
}

class DriverBankAccount {
  const DriverBankAccount({
    required this.bankAccountId,
    required this.bankName,
    required this.bankCode,
    required this.accountNumberLast4,
    required this.accountName,
    required this.isVerified,
    required this.isDefault,
  });

  final String bankAccountId;
  final String bankName;
  final String bankCode;
  final String accountNumberLast4;
  final String accountName;
  final bool isVerified;
  final bool isDefault;

  String get label => '$bankName - ****$accountNumberLast4';

  static DriverBankAccount? fromJson(Map<String, dynamic> json) {
    final id = _readString(json['bankAccountId']);
    final bankName = _readString(json['bankName']);
    final bankCode = _readString(json['bankCode']);
    final last4 = _readString(json['accountNumberLast4']);
    final accountName = _readString(json['accountName']);
    if (id == null ||
        bankName == null ||
        bankCode == null ||
        last4 == null ||
        accountName == null) {
      return null;
    }
    return DriverBankAccount(
      bankAccountId: id,
      bankName: bankName,
      bankCode: bankCode,
      accountNumberLast4: last4,
      accountName: accountName,
      isVerified: json['isVerified'] == true,
      isDefault: json['isDefault'] == true,
    );
  }
}

class BankAccountResolution {
  const BankAccountResolution({
    required this.accountName,
    required this.accountNumberLast4,
    required this.bankCode,
  });

  final String accountName;
  final String accountNumberLast4;
  final String bankCode;
}

class WalletWithdrawalResult {
  const WalletWithdrawalResult({
    required this.withdrawalId,
    required this.status,
    required this.message,
  });

  final String withdrawalId;
  final String status;
  final String message;

  bool get requiresSupportReview => status == 'review_required';
  bool get fundsReturned => status == 'failed' || status == 'reversed';

  static WalletWithdrawalResult? fromApiResponse(
    Object? decoded, {
    required String fallbackMessage,
  }) {
    if (decoded is! Map) return null;
    final withdrawal = decoded['withdrawal'];
    if (withdrawal is! Map) return null;
    final withdrawalId = _readString(withdrawal['withdrawalId']);
    if (withdrawalId == null) return null;
    final status = _readString(withdrawal['status']) ?? 'processing';
    final message =
        _readString(decoded['message']) ??
        _readString(decoded['error']) ??
        fallbackMessage;
    return WalletWithdrawalResult(
      withdrawalId: withdrawalId,
      status: status,
      message: message,
    );
  }
}

class WalletWithdrawalService {
  WalletWithdrawalService({
    required Uri? apiBaseUri,
    FirebaseAuth? auth,
    Random? random,
  }) : _apiBaseUri = apiBaseUri,
       _auth = auth,
       _random = random ?? Random.secure();

  final Uri? _apiBaseUri;
  final FirebaseAuth? _auth;
  final Random _random;

  bool get isConfigured => _apiBaseUri != null;

  Future<List<WithdrawalBank>> fetchBanks() async {
    final decoded = await _request('GET', '/banks/ng');
    final rawBanks = decoded is Map ? decoded['banks'] : null;
    if (rawBanks is! List) {
      throw const WalletWithdrawalException('Bank list response was invalid.');
    }
    return rawBanks
        .whereType<Map>()
        .map((item) => WithdrawalBank.fromJson(Map<String, dynamic>.from(item)))
        .whereType<WithdrawalBank>()
        .toList(growable: false);
  }

  Future<BankAccountResolution> resolveBankAccount({
    required String bankCode,
    required String accountNumber,
  }) async {
    final decoded = await _request(
      'POST',
      '/drivers/bank-accounts/resolve',
      body: {
        'bankCode': bankCode.trim(),
        'accountNumber': accountNumber.trim(),
      },
    );
    if (decoded is! Map) {
      throw const WalletWithdrawalException(
        'Account verification response was invalid.',
      );
    }
    final accountName = _readString(decoded['accountName']);
    final last4 = _readString(decoded['accountNumberLast4']);
    final code = _readString(decoded['bankCode']);
    if (accountName == null || last4 == null || code == null) {
      throw const WalletWithdrawalException(
        'Account verification response was invalid.',
      );
    }
    return BankAccountResolution(
      accountName: accountName,
      accountNumberLast4: last4,
      bankCode: code,
    );
  }

  Future<DriverBankAccount> saveBankAccount({
    required String bankName,
    required String bankCode,
    required String accountNumber,
    required String accountName,
  }) async {
    final decoded = await _request(
      'POST',
      '/drivers/bank-accounts',
      body: {
        'bankName': bankName.trim(),
        'bankCode': bankCode.trim(),
        'accountNumber': accountNumber.trim(),
        'accountName': accountName.trim(),
        'isDefault': true,
      },
    );
    final rawAccount = decoded is Map ? decoded['account'] : null;
    if (rawAccount is! Map) {
      throw const WalletWithdrawalException(
        'Bank account response was invalid.',
      );
    }
    final account = DriverBankAccount.fromJson(
      Map<String, dynamic>.from(rawAccount),
    );
    if (account == null) {
      throw const WalletWithdrawalException(
        'Bank account response was invalid.',
      );
    }
    return account;
  }

  Future<List<DriverBankAccount>> fetchBankAccounts() async {
    final decoded = await _request('GET', '/drivers/bank-accounts');
    final rawAccounts = decoded is Map ? decoded['accounts'] : null;
    if (rawAccounts is! List) {
      throw const WalletWithdrawalException(
        'Bank account response was invalid.',
      );
    }
    return rawAccounts
        .whereType<Map>()
        .map(
          (item) => DriverBankAccount.fromJson(Map<String, dynamic>.from(item)),
        )
        .whereType<DriverBankAccount>()
        .toList(growable: false);
  }

  Future<WalletWithdrawalResult> requestWithdrawal({
    required int amountNaira,
    required String bankAccountId,
    required String pin,
  }) async {
    final clientRequestId = createClientRequestId();
    final Object? decoded;
    try {
      decoded = await _request(
        'POST',
        '/wallet/withdrawals/request',
        statusUnknownOnTransportFailure: true,
        body: {
          'amount': amountNaira,
          'bankAccountId': bankAccountId.trim(),
          'clientRequestId': clientRequestId,
          'pin': pin.trim(),
        },
      );
    } on WalletWithdrawalException catch (error) {
      final withdrawal = error.withdrawal;
      if (withdrawal != null) return withdrawal;
      rethrow;
    }
    if (decoded is! Map) {
      throw const WalletWithdrawalException('Withdrawal response was invalid.');
    }
    final result = WalletWithdrawalResult.fromApiResponse(
      decoded,
      fallbackMessage:
          'Withdrawal processing. Most bank transfers complete shortly.',
    );
    if (result == null) {
      throw const WalletWithdrawalException('Withdrawal response was invalid.');
    }
    return result;
  }

  String createClientRequestId() {
    final uid = _auth?.currentUser?.uid ?? 'driver';
    final timestamp = DateTime.now().millisecondsSinceEpoch;
    final token = List.generate(
      8,
      (_) => _random.nextInt(16).toRadixString(16),
    ).join();
    return 'wd_${_safeIdSegment(uid)}_${timestamp}_$token';
  }

  Future<Object?> _request(
    String method,
    String path, {
    Map<String, Object?>? body,
    bool statusUnknownOnTransportFailure = false,
  }) async {
    final base = _apiBaseUri;
    if (base == null) {
      throw const WalletWithdrawalException('Withdrawals are not configured.');
    }
    final client = HttpClient();
    var requestSent = false;
    try {
      final requestFuture = switch (method) {
        'GET' => client.getUrl(_endpoint(base, path)),
        'POST' => client.postUrl(_endpoint(base, path)),
        _ => throw const WalletWithdrawalException('Unsupported request.'),
      };
      final request = await requestFuture.timeout(const Duration(seconds: 8));
      if (body != null) {
        request.headers.contentType = ContentType.json;
      }
      await _attachAuth(request);
      if (body != null) request.add(utf8.encode(jsonEncode(body)));
      requestSent = true;
      final response = await request.close().timeout(
        const Duration(seconds: 25),
      );
      final bytes = await response.fold<List<int>>(
        <int>[],
        (acc, chunk) => acc..addAll(chunk),
      );
      final decoded = bytes.isEmpty
          ? null
          : jsonDecode(utf8.decode(bytes, allowMalformed: true));
      if (response.statusCode < 200 || response.statusCode >= 300) {
        final message = _errorMessage(
          decoded,
          fallback: 'Withdrawal request failed.',
        );
        throw WalletWithdrawalException(
          message,
          withdrawal: WalletWithdrawalResult.fromApiResponse(
            decoded,
            fallbackMessage: message,
          ),
        );
      }
      return decoded;
    } on WalletWithdrawalException {
      rethrow;
    } on TimeoutException {
      if (statusUnknownOnTransportFailure && requestSent) {
        throw const WalletWithdrawalStatusUnknownException();
      }
      throw const WalletWithdrawalException(
        'Check your connection and try again.',
      );
    } on SocketException {
      if (statusUnknownOnTransportFailure && requestSent) {
        throw const WalletWithdrawalStatusUnknownException();
      }
      throw const WalletWithdrawalException(
        'Check your connection and try again.',
      );
    } on FormatException {
      throw const WalletWithdrawalException('Withdrawal response was invalid.');
    } finally {
      client.close(force: true);
    }
  }

  Future<void> _attachAuth(HttpClientRequest request) async {
    final user = _auth?.currentUser;
    if (user == null) {
      throw const WalletWithdrawalException('Authentication required.');
    }
    final token = await user.getIdToken();
    request.headers.set(HttpHeaders.authorizationHeader, 'Bearer $token');
  }
}

Uri _endpoint(Uri base, String path) {
  final normalizedBase = base.toString().replaceAll(RegExp(r'/+$'), '');
  return Uri.parse('$normalizedBase$path');
}

String _errorMessage(Object? decoded, {required String fallback}) {
  if (decoded is Map) {
    final error = decoded['error'];
    if (error != null && error.toString().trim().isNotEmpty) {
      return error.toString().trim();
    }
  }
  return fallback;
}

String? _readString(Object? value) {
  final normalized = value?.toString().trim();
  return normalized == null || normalized.isEmpty ? null : normalized;
}

String _safeIdSegment(String value) {
  return value.replaceAll(RegExp(r'[^A-Za-z0-9_-]'), '_');
}
