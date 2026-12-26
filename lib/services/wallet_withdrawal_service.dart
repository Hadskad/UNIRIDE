import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:math';

import 'package:firebase_auth/firebase_auth.dart';

import 'local_storage.dart';

const String kWithdrawalProtocolVersion = '3';
const String kWithdrawalProtocolHeader = 'X-Uniride-Withdrawal-Protocol';

class WalletWithdrawalException implements Exception {
  const WalletWithdrawalException(
    this.message, {
    this.code,
    this.statusCode,
    this.withdrawal,
  });

  final String message;
  final String? code;
  final int? statusCode;
  final WalletWithdrawalResult? withdrawal;

  @override
  String toString() => message;
}

class WalletWithdrawalStatusUnknownException extends WalletWithdrawalException {
  const WalletWithdrawalStatusUnknownException()
    : super(
        'Checking withdrawal status. Do not submit another withdrawal yet.',
        code: 'WITHDRAWAL_STATUS_UNKNOWN',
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

  Map<String, Object?> toCacheJson() => {
    'bankAccountId': bankAccountId,
    'bankName': bankName,
    'bankCode': bankCode,
    'accountNumberLast4': accountNumberLast4,
    'accountName': accountName,
    'isVerified': isVerified,
    'isDefault': isDefault,
  };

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

class WalletWithdrawalFreeWindow {
  const WalletWithdrawalFreeWindow({
    required this.startTime,
    required this.endTime,
    required this.label,
  });

  final String startTime;
  final String endTime;
  final String label;

  static WalletWithdrawalFreeWindow? fromJson(Map<String, dynamic> json) {
    final startTime = _readString(json['startTime']);
    final endTime = _readString(json['endTime']);
    final label = _readString(json['label']);
    if (startTime == null || endTime == null || label == null) return null;
    return WalletWithdrawalFreeWindow(
      startTime: startTime,
      endTime: endTime,
      label: label,
    );
  }
}

class WalletWithdrawalQuote {
  const WalletWithdrawalQuote({
    required this.amountNaira,
    required this.currency,
    required this.feeAmountNaira,
    required this.netAmountNaira,
    required this.feePolicyVersion,
    required this.isFreeWithdrawalWindow,
    required this.timeZone,
    required this.localDate,
    required this.localTime,
    this.activeWindow,
    this.freeWithdrawalWindows = const <WalletWithdrawalFreeWindow>[],
  });

  final int amountNaira;
  final String currency;
  final int feeAmountNaira;
  final int netAmountNaira;
  final String feePolicyVersion;
  final bool isFreeWithdrawalWindow;
  final String timeZone;
  final String localDate;
  final String localTime;
  final WalletWithdrawalFreeWindow? activeWindow;
  final List<WalletWithdrawalFreeWindow> freeWithdrawalWindows;

  static WalletWithdrawalQuote? fromJson(Object? decoded) {
    if (decoded is! Map) return null;
    final amountNaira = _readInt(decoded['amount']);
    final feeAmountNaira = _readInt(decoded['feeAmount']);
    final netAmountNaira = _readInt(decoded['netAmount']);
    final feePolicyVersion = _readString(decoded['feePolicyVersion']);
    final currency = _readString(decoded['currency']);
    final timeZone = _readString(decoded['timeZone']);
    final localDate = _readString(decoded['localDate']);
    final localTime = _readString(decoded['localTime']);
    final isFreeWithdrawalWindow = decoded['isFreeWithdrawalWindow'];
    if (amountNaira == null ||
        feeAmountNaira == null ||
        netAmountNaira == null ||
        feePolicyVersion == null ||
        currency == null ||
        timeZone == null ||
        localDate == null ||
        localTime == null ||
        isFreeWithdrawalWindow is! bool) {
      return null;
    }
    final activeWindow = decoded['activeWindow'];
    final freeWindows = decoded['freeWithdrawalWindows'];
    return WalletWithdrawalQuote(
      amountNaira: amountNaira,
      currency: currency,
      feeAmountNaira: feeAmountNaira,
      netAmountNaira: netAmountNaira,
      feePolicyVersion: feePolicyVersion,
      isFreeWithdrawalWindow: isFreeWithdrawalWindow,
      timeZone: timeZone,
      localDate: localDate,
      localTime: localTime,
      activeWindow: activeWindow is Map
          ? WalletWithdrawalFreeWindow.fromJson(
              Map<String, dynamic>.from(activeWindow),
            )
          : null,
      freeWithdrawalWindows: freeWindows is! List
          ? const <WalletWithdrawalFreeWindow>[]
          : freeWindows
                .whereType<Map>()
                .map(
                  (item) => WalletWithdrawalFreeWindow.fromJson(
                    Map<String, dynamic>.from(item),
                  ),
                )
                .whereType<WalletWithdrawalFreeWindow>()
                .toList(growable: false),
    );
  }
}

class WalletWithdrawalResult {
  const WalletWithdrawalResult({
    required this.withdrawalId,
    required this.status,
    required this.message,
    required this.terminal,
    this.clientRequestId,
    this.amountNaira,
    this.feeAmountNaira = 0,
    this.netAmountNaira,
    this.feePolicyVersion,
    this.bankAccountId,
  });

  final String withdrawalId;
  final String status;
  final String message;
  final bool terminal;
  final String? clientRequestId;
  final int? amountNaira;
  final int feeAmountNaira;
  final int? netAmountNaira;
  final String? feePolicyVersion;
  final String? bankAccountId;

  bool get requiresSupportReview => status == 'review_required';
  bool get fundsReturned =>
      terminal && (status == 'failed' || status == 'reversed');
  bool get isTerminal => terminal;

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
    final terminal = switch (status) {
      'successful' =>
        withdrawal['finalizedAttemptId'] != null ||
            withdrawal['completedAt'] != null,
      'failed' || 'reversed' =>
        withdrawal['reversedAt'] != null ||
            withdrawal['fundsReturnedAt'] != null ||
            withdrawal['closedAt'] != null,
      _ => false,
    };
    return WalletWithdrawalResult(
      withdrawalId: withdrawalId,
      status: status,
      message: message,
      terminal: terminal,
      clientRequestId: _readString(withdrawal['clientRequestId']),
      amountNaira: _readInt(withdrawal['amount']),
      feeAmountNaira: _readInt(withdrawal['feeAmount']) ?? 0,
      netAmountNaira: _readInt(withdrawal['netAmount']),
      feePolicyVersion: _readString(withdrawal['feePolicyVersion']),
      bankAccountId: _readString(withdrawal['bankAccountId']),
    );
  }
}

class PendingWithdrawalAttempt {
  const PendingWithdrawalAttempt({
    required this.clientRequestId,
    required this.amountNaira,
    required this.bankAccountId,
    required this.createdAtMs,
    required this.updatedAtMs,
    this.requestSentAtMs,
    this.withdrawalId,
    this.lastKnownStatus,
    this.feeAmountNaira,
    this.netAmountNaira,
    this.feePolicyVersion,
  });

  final String clientRequestId;
  final int amountNaira;
  final String bankAccountId;
  final int createdAtMs;
  final int updatedAtMs;
  final int? requestSentAtMs;
  final String? withdrawalId;
  final String? lastKnownStatus;
  final int? feeAmountNaira;
  final int? netAmountNaira;
  final String? feePolicyVersion;

  Map<String, dynamic> toJson() => {
    'clientRequestId': clientRequestId,
    'amountNaira': amountNaira,
    'bankAccountId': bankAccountId,
    'createdAtMs': createdAtMs,
    'updatedAtMs': updatedAtMs,
    'requestSentAtMs': requestSentAtMs,
    'withdrawalId': withdrawalId,
    'lastKnownStatus': lastKnownStatus,
    'feeAmountNaira': feeAmountNaira,
    'netAmountNaira': netAmountNaira,
    'feePolicyVersion': feePolicyVersion,
  };

  PendingWithdrawalAttempt markSent(int nowMs) =>
      copyWith(updatedAtMs: nowMs, requestSentAtMs: nowMs);

  PendingWithdrawalAttempt withResult(
    WalletWithdrawalResult result,
    int nowMs,
  ) => copyWith(
    clientRequestId: result.clientRequestId ?? clientRequestId,
    amountNaira: result.amountNaira ?? amountNaira,
    bankAccountId: result.bankAccountId ?? bankAccountId,
    feeAmountNaira: result.feeAmountNaira,
    netAmountNaira: result.netAmountNaira,
    feePolicyVersion: result.feePolicyVersion,
    updatedAtMs: nowMs,
    withdrawalId: result.withdrawalId,
    lastKnownStatus: result.status,
  );

  PendingWithdrawalAttempt copyWith({
    String? clientRequestId,
    int? amountNaira,
    String? bankAccountId,
    int? createdAtMs,
    int? updatedAtMs,
    int? requestSentAtMs,
    String? withdrawalId,
    String? lastKnownStatus,
    int? feeAmountNaira,
    int? netAmountNaira,
    String? feePolicyVersion,
  }) {
    return PendingWithdrawalAttempt(
      clientRequestId: clientRequestId ?? this.clientRequestId,
      amountNaira: amountNaira ?? this.amountNaira,
      bankAccountId: bankAccountId ?? this.bankAccountId,
      createdAtMs: createdAtMs ?? this.createdAtMs,
      updatedAtMs: updatedAtMs ?? this.updatedAtMs,
      requestSentAtMs: requestSentAtMs ?? this.requestSentAtMs,
      withdrawalId: withdrawalId ?? this.withdrawalId,
      lastKnownStatus: lastKnownStatus ?? this.lastKnownStatus,
      feeAmountNaira: feeAmountNaira ?? this.feeAmountNaira,
      netAmountNaira: netAmountNaira ?? this.netAmountNaira,
      feePolicyVersion: feePolicyVersion ?? this.feePolicyVersion,
    );
  }

  static PendingWithdrawalAttempt? fromJson(Map<String, dynamic> json) {
    final clientRequestId = _readString(json['clientRequestId']);
    final amountNaira = _readInt(json['amountNaira']);
    final bankAccountId = _readString(json['bankAccountId']);
    final createdAtMs = _readInt(json['createdAtMs']);
    final updatedAtMs = _readInt(json['updatedAtMs']);
    if (clientRequestId == null ||
        amountNaira == null ||
        amountNaira <= 0 ||
        bankAccountId == null ||
        createdAtMs == null ||
        updatedAtMs == null) {
      return null;
    }
    return PendingWithdrawalAttempt(
      clientRequestId: clientRequestId,
      amountNaira: amountNaira,
      bankAccountId: bankAccountId,
      createdAtMs: createdAtMs,
      updatedAtMs: updatedAtMs,
      requestSentAtMs: _readInt(json['requestSentAtMs']),
      withdrawalId: _readString(json['withdrawalId']),
      lastKnownStatus: _readString(json['lastKnownStatus']),
      feeAmountNaira: _readInt(json['feeAmountNaira']),
      netAmountNaira: _readInt(json['netAmountNaira']),
      feePolicyVersion: _readString(json['feePolicyVersion']),
    );
  }
}

class WalletWithdrawalStatusResult {
  const WalletWithdrawalStatusResult({
    required this.status,
    required this.clientRequestId,
    required this.terminal,
    this.withdrawal,
  });

  final String status;
  final String clientRequestId;
  final bool terminal;
  final WalletWithdrawalResult? withdrawal;

  bool get isNotFound => status == 'not_found';

  static WalletWithdrawalStatusResult? fromJson(Object? decoded) {
    if (decoded is! Map) return null;
    final status = _readString(decoded['status']);
    final clientRequestId = _readString(decoded['clientRequestId']);
    final terminal = decoded['terminal'];
    if (status == null || clientRequestId == null || terminal is! bool) {
      return null;
    }
    final withdrawal = WalletWithdrawalResult.fromApiResponse(
      decoded,
      fallbackMessage: _statusMessage(status),
    );
    if (status == 'not_found') {
      if (terminal || withdrawal != null) return null;
    } else if (withdrawal == null ||
        withdrawal.clientRequestId != clientRequestId ||
        withdrawal.status != status ||
        withdrawal.isTerminal != terminal) {
      return null;
    }
    return WalletWithdrawalStatusResult(
      status: status,
      clientRequestId: clientRequestId,
      terminal: terminal,
      withdrawal: withdrawal,
    );
  }
}

class WalletWithdrawalRecoveryResult {
  const WalletWithdrawalRecoveryResult({
    required this.attempt,
    required this.status,
    required this.terminal,
    this.withdrawal,
    this.retryableFailure = false,
  });

  final PendingWithdrawalAttempt attempt;
  final String status;
  final bool terminal;
  final WalletWithdrawalResult? withdrawal;
  final bool retryableFailure;

  bool get canRetryOriginal => status == 'not_found';
  bool get isTerminal => terminal;
  bool get shouldRetry => !terminal && status == 'unknown' && retryableFailure;
}

class WalletWithdrawalService {
  WalletWithdrawalService({
    required Uri? apiBaseUri,
    FirebaseAuth? auth,
    Random? random,
    LocalStorage? storage,
    int Function()? nowMsProvider,
    String? Function()? currentUidProvider,
    Future<String?> Function()? idTokenProvider,
  }) : _apiBaseUri = apiBaseUri,
       _auth = auth,
       _random = random ?? Random.secure(),
       _storage = storage,
       _nowMsProvider = nowMsProvider,
       _currentUidProvider = currentUidProvider,
       _idTokenProvider = idTokenProvider;

  static const _pendingAttemptPrefix = 'wallet_withdrawal_pending_v2';
  static const _bankAccountsCachePrefix = 'wallet_withdrawal_bank_accounts_v1';
  static const _bankAccountsCacheVersion = 1;

  final Uri? _apiBaseUri;
  final FirebaseAuth? _auth;
  final Random _random;
  final LocalStorage? _storage;
  final int Function()? _nowMsProvider;
  final String? Function()? _currentUidProvider;
  final Future<String?> Function()? _idTokenProvider;

  int get _nowMs =>
      _nowMsProvider?.call() ?? DateTime.now().millisecondsSinceEpoch;

  String? get _currentUid {
    final uid = _currentUidProvider?.call() ?? _auth?.currentUser?.uid;
    final normalized = uid?.trim();
    return normalized == null || normalized.isEmpty ? null : normalized;
  }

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
    final cacheUid = _currentUid;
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
    if (_currentUid == cacheUid) {
      await _cacheSavedBankAccount(account, cacheUid);
    }
    return account;
  }

  Future<List<DriverBankAccount>> fetchBankAccounts() async {
    final cacheUid = _currentUid;
    final cached = await _readCachedBankAccounts(cacheUid);
    if (cached != null) return cached;

    final decoded = await _request('GET', '/drivers/bank-accounts');
    final rawAccounts = decoded is Map ? decoded['accounts'] : null;
    if (rawAccounts is! List) {
      throw const WalletWithdrawalException(
        'Bank account response was invalid.',
      );
    }
    final accounts = rawAccounts
        .whereType<Map>()
        .map(
          (item) => DriverBankAccount.fromJson(Map<String, dynamic>.from(item)),
        )
        .whereType<DriverBankAccount>()
        .toList(growable: false);
    if (accounts.length != rawAccounts.length) {
      throw const WalletWithdrawalException(
        'Bank account response was invalid.',
      );
    }
    if (_currentUid == cacheUid) {
      await _cacheBankAccounts(accounts, cacheUid);
    }
    return accounts;
  }

  Future<WalletWithdrawalQuote> fetchWithdrawalQuote({
    required int amountNaira,
  }) async {
    final decoded = await _request(
      'GET',
      '/wallet/withdrawals/quote?amount=${Uri.encodeQueryComponent(amountNaira.toString())}',
      withdrawalProtocol: true,
    );
    final quote = WalletWithdrawalQuote.fromJson(decoded);
    if (quote == null || quote.amountNaira != amountNaira) {
      throw const WalletWithdrawalException(
        'Withdrawal pricing response was invalid.',
      );
    }
    return quote;
  }

  Future<WalletWithdrawalResult> requestWithdrawal({
    required int amountNaira,
    required String bankAccountId,
    required String pin,
    WalletWithdrawalQuote? quote,
  }) async {
    final cacheUid = _currentUid;
    final normalizedBankAccountId = bankAccountId.trim();
    final attempt = await _createOrReusePendingAttempt(
      amountNaira: amountNaira,
      bankAccountId: normalizedBankAccountId,
      quote: quote,
    );
    final sentAttempt = attempt.markSent(_nowMs);
    await _savePendingAttempt(sentAttempt);
    final Object? decoded;
    try {
      decoded = await _request(
        'POST',
        '/wallet/withdrawals/request',
        statusUnknownOnTransportFailure: true,
        withdrawalProtocol: true,
        body: {
          'amount': amountNaira,
          'bankAccountId': normalizedBankAccountId,
          'clientRequestId': sentAttempt.clientRequestId,
          'pin': pin.trim(),
        },
      );
    } on WalletWithdrawalException catch (error) {
      if (error.code == 'BANK_ACCOUNT_NOT_VERIFIED') {
        await _clearBankAccountsCache(cacheUid);
      }
      final withdrawal = error.withdrawal;
      if (withdrawal != null) {
        if (error.code == 'ACTIVE_WITHDRAWAL_EXISTS' &&
            withdrawal.clientRequestId != sentAttempt.clientRequestId) {
          await _adoptActiveWithdrawal(sentAttempt, withdrawal);
          return withdrawal;
        }
        await _recordWithdrawalResult(sentAttempt, withdrawal);
        return withdrawal;
      }
      if (_isDefinitiveWithdrawalRejection(error)) {
        await _clearPendingAttempt(sentAttempt);
      }
      rethrow;
    }
    if (decoded is! Map) {
      throw const WalletWithdrawalStatusUnknownException();
    }
    final result = WalletWithdrawalResult.fromApiResponse(
      decoded,
      fallbackMessage:
          'Withdrawal processing. Most bank transfers complete shortly.',
    );
    if (result == null) {
      throw const WalletWithdrawalStatusUnknownException();
    }
    await _recordWithdrawalResult(sentAttempt, result);
    return result;
  }

  String createClientRequestId() {
    final token = List<int>.generate(
      16,
      (_) => _random.nextInt(256),
    ).map((value) => value.toRadixString(16).padLeft(2, '0')).join();
    return 'wd_$token';
  }

  Future<WalletWithdrawalRecoveryResult?> recoverPendingWithdrawal() async {
    final attempt = await readPendingWithdrawalAttempt();
    if (attempt == null) return null;
    try {
      final status = await fetchWithdrawalStatus(attempt.clientRequestId);
      final withdrawal = status.withdrawal;
      if (status.terminal && withdrawal != null) {
        await _clearPendingAttempt(attempt);
        return WalletWithdrawalRecoveryResult(
          attempt: attempt,
          status: status.status,
          terminal: true,
          withdrawal: withdrawal,
        );
      }
      if (withdrawal != null) {
        await _savePendingAttempt(attempt.withResult(withdrawal, _nowMs));
      }
      return WalletWithdrawalRecoveryResult(
        attempt: attempt,
        status: status.status,
        terminal: false,
        withdrawal: withdrawal,
      );
    } on WalletWithdrawalException catch (error) {
      return WalletWithdrawalRecoveryResult(
        attempt: attempt,
        status: 'unknown',
        terminal: false,
        retryableFailure: _isRetryableWithdrawalRecoveryError(error),
      );
    } on TimeoutException {
      return WalletWithdrawalRecoveryResult(
        attempt: attempt,
        status: 'unknown',
        terminal: false,
        retryableFailure: true,
      );
    } on SocketException {
      return WalletWithdrawalRecoveryResult(
        attempt: attempt,
        status: 'unknown',
        terminal: false,
        retryableFailure: true,
      );
    }
  }

  Future<WalletWithdrawalStatusResult> fetchWithdrawalStatus(
    String clientRequestId,
  ) async {
    final decoded = await _request(
      'GET',
      '/wallet/withdrawals/status/${Uri.encodeComponent(clientRequestId)}',
      withdrawalProtocol: true,
    );
    final result = WalletWithdrawalStatusResult.fromJson(decoded);
    if (result == null || result.clientRequestId != clientRequestId.trim()) {
      throw const WalletWithdrawalException(
        'Withdrawal status response was invalid.',
      );
    }
    return result;
  }

  Future<PendingWithdrawalAttempt?> readPendingWithdrawalAttempt() async {
    final storage = _storage;
    final uid = _currentUid;
    if (storage == null || uid == null) return null;
    try {
      final raw = storage.getJsonMap(_pendingAttemptKey(uid));
      if (raw == null) return null;
      final attempt = PendingWithdrawalAttempt.fromJson(raw);
      if (attempt == null) {
        throw const WalletWithdrawalException(
          'Withdrawal recovery data requires support review.',
          code: 'WITHDRAWAL_RECOVERY_CORRUPT',
        );
      }
      return attempt;
    } on FormatException {
      throw const WalletWithdrawalException(
        'Withdrawal recovery data requires support review.',
        code: 'WITHDRAWAL_RECOVERY_CORRUPT',
      );
    }
  }

  Future<PendingWithdrawalAttempt> _createOrReusePendingAttempt({
    required int amountNaira,
    required String bankAccountId,
    WalletWithdrawalQuote? quote,
  }) async {
    final storage = _storage;
    final uid = _currentUid;
    if (storage == null || uid == null) {
      throw const WalletWithdrawalException(
        'Withdrawal recovery is unavailable. Sign in again and retry.',
        code: 'WITHDRAWAL_RECOVERY_UNAVAILABLE',
      );
    }
    final existing = await readPendingWithdrawalAttempt();
    if (existing != null) {
      if (existing.amountNaira == amountNaira &&
          existing.bankAccountId == bankAccountId) {
        if (quote == null) return existing;
        final updated = existing.copyWith(
          feeAmountNaira: quote.feeAmountNaira,
          netAmountNaira: quote.netAmountNaira,
          feePolicyVersion: quote.feePolicyVersion,
          updatedAtMs: _nowMs,
        );
        await _savePendingAttempt(updated);
        return updated;
      }
      throw const WalletWithdrawalException(
        'A previous withdrawal is still being checked.',
        code: 'WITHDRAWAL_PENDING_ATTEMPT',
      );
    }
    final nowMs = _nowMs;
    final attempt = PendingWithdrawalAttempt(
      clientRequestId: createClientRequestId(),
      amountNaira: amountNaira,
      bankAccountId: bankAccountId,
      feeAmountNaira: quote?.feeAmountNaira,
      netAmountNaira: quote?.netAmountNaira,
      feePolicyVersion: quote?.feePolicyVersion,
      createdAtMs: nowMs,
      updatedAtMs: nowMs,
    );
    await _savePendingAttempt(attempt);
    return attempt;
  }

  Future<void> _recordWithdrawalResult(
    PendingWithdrawalAttempt attempt,
    WalletWithdrawalResult result,
  ) async {
    if (result.clientRequestId != attempt.clientRequestId) {
      throw const WalletWithdrawalStatusUnknownException();
    }
    final updated = attempt.withResult(result, _nowMs);
    await _savePendingAttempt(updated);
    if (result.isTerminal) await _clearPendingAttempt(updated);
  }

  Future<void> _adoptActiveWithdrawal(
    PendingWithdrawalAttempt attempted,
    WalletWithdrawalResult active,
  ) async {
    final clientRequestId = active.clientRequestId;
    final amountNaira = active.amountNaira;
    final bankAccountId = active.bankAccountId;
    if (clientRequestId == null ||
        amountNaira == null ||
        amountNaira <= 0 ||
        bankAccountId == null ||
        active.isTerminal) {
      throw const WalletWithdrawalStatusUnknownException();
    }
    final nowMs = _nowMs;
    await _savePendingAttempt(
      PendingWithdrawalAttempt(
        clientRequestId: clientRequestId,
        amountNaira: amountNaira,
        bankAccountId: bankAccountId,
        feeAmountNaira: active.feeAmountNaira,
        netAmountNaira: active.netAmountNaira,
        feePolicyVersion: active.feePolicyVersion,
        createdAtMs: attempted.createdAtMs,
        updatedAtMs: nowMs,
        requestSentAtMs: attempted.requestSentAtMs,
        withdrawalId: active.withdrawalId,
        lastKnownStatus: active.status,
      ),
    );
  }

  Future<void> _savePendingAttempt(PendingWithdrawalAttempt attempt) async {
    final storage = _storage;
    final uid = _currentUid;
    if (storage == null || uid == null) {
      throw const WalletWithdrawalException(
        'Withdrawal recovery is unavailable. Sign in again and retry.',
        code: 'WITHDRAWAL_RECOVERY_UNAVAILABLE',
      );
    }
    final persisted = await storage.setJsonMapChecked(
      _pendingAttemptKey(uid),
      attempt.toJson(),
    );
    if (!persisted) {
      throw const WalletWithdrawalException(
        'Unable to safely save this withdrawal request.',
        code: 'WITHDRAWAL_RECOVERY_WRITE_FAILED',
      );
    }
  }

  Future<List<DriverBankAccount>?> _readCachedBankAccounts(String? uid) async {
    final storage = _storage;
    if (storage == null || uid == null) return null;
    try {
      final cached = storage.getJsonMap(_bankAccountsCacheKey(uid));
      if (cached == null) return null;
      if (_readInt(cached['version']) != _bankAccountsCacheVersion) {
        await _clearBankAccountsCache(uid);
        return null;
      }
      final rawAccounts = cached['accounts'];
      if (rawAccounts is! List) {
        await _clearBankAccountsCache(uid);
        return null;
      }
      final accounts = rawAccounts
          .whereType<Map>()
          .map(
            (item) =>
                DriverBankAccount.fromJson(Map<String, dynamic>.from(item)),
          )
          .whereType<DriverBankAccount>()
          .toList(growable: false);
      if (accounts.length != rawAccounts.length) {
        await _clearBankAccountsCache(uid);
        return null;
      }
      return accounts;
    } catch (_) {
      await _clearBankAccountsCache(uid);
      return null;
    }
  }

  Future<void> _cacheSavedBankAccount(
    DriverBankAccount account,
    String? uid,
  ) async {
    final cached = await _readCachedBankAccounts(uid) ?? const [];
    final accounts = <DriverBankAccount>[
      for (final existing in cached)
        if (existing.bankAccountId != account.bankAccountId)
          DriverBankAccount(
            bankAccountId: existing.bankAccountId,
            bankName: existing.bankName,
            bankCode: existing.bankCode,
            accountNumberLast4: existing.accountNumberLast4,
            accountName: existing.accountName,
            isVerified: existing.isVerified,
            isDefault: account.isDefault ? false : existing.isDefault,
          ),
      account,
    ];
    await _cacheBankAccounts(accounts, uid);
  }

  Future<void> _cacheBankAccounts(
    List<DriverBankAccount> accounts,
    String? uid,
  ) async {
    final storage = _storage;
    if (storage == null || uid == null) return;
    try {
      await storage.setJsonMap(_bankAccountsCacheKey(uid), {
        'version': _bankAccountsCacheVersion,
        'cachedAtMs': _nowMs,
        'accounts': [for (final account in accounts) account.toCacheJson()],
      });
    } catch (_) {
      // This cache is a latency optimization and must never block withdrawal.
    }
  }

  Future<void> _clearBankAccountsCache(String? uid) async {
    final storage = _storage;
    if (storage == null || uid == null) return;
    try {
      await storage.remove(_bankAccountsCacheKey(uid));
    } catch (_) {
      // A later read will continue treating an invalid cache as a miss.
    }
  }

  Future<void> _clearPendingAttempt(PendingWithdrawalAttempt attempt) async {
    final storage = _storage;
    final uid = _currentUid;
    if (storage == null || uid == null) return;
    final current = await readPendingWithdrawalAttempt();
    if (current?.clientRequestId != attempt.clientRequestId) return;
    await storage.remove(_pendingAttemptKey(uid));
  }

  String _pendingAttemptKey(String uid) =>
      '$_pendingAttemptPrefix.${_safeIdSegment(uid)}';

  String _bankAccountsCacheKey(String uid) =>
      '$_bankAccountsCachePrefix.${_safeIdSegment(uid)}';

  Future<Object?> _request(
    String method,
    String path, {
    Map<String, Object?>? body,
    bool statusUnknownOnTransportFailure = false,
    bool withdrawalProtocol = false,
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
      if (withdrawalProtocol) {
        request.headers.set(
          kWithdrawalProtocolHeader,
          kWithdrawalProtocolVersion,
        );
      }
      await _attachAuth(request);
      if (body != null) request.add(utf8.encode(jsonEncode(body)));
      requestSent = true;
      final response = await request.close().timeout(
        const Duration(seconds: 25),
      );
      final bytes = await response
          .fold<List<int>>(<int>[], (acc, chunk) => acc..addAll(chunk))
          .timeout(const Duration(seconds: 25));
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
          code: _errorCode(decoded),
          statusCode: response.statusCode,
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
      if (statusUnknownOnTransportFailure) {
        throw const WalletWithdrawalStatusUnknownException();
      }
      throw const WalletWithdrawalException(
        'Check your connection and try again.',
        code: 'TRANSPORT_NOT_SENT',
      );
    } on SocketException {
      if (statusUnknownOnTransportFailure) {
        throw const WalletWithdrawalStatusUnknownException();
      }
      throw const WalletWithdrawalException(
        'Check your connection and try again.',
        code: 'TRANSPORT_NOT_SENT',
      );
    } on FormatException {
      if (statusUnknownOnTransportFailure && requestSent) {
        throw const WalletWithdrawalStatusUnknownException();
      }
      throw const WalletWithdrawalException('Withdrawal response was invalid.');
    } finally {
      client.close(force: true);
    }
  }

  Future<void> _attachAuth(HttpClientRequest request) async {
    final token = _idTokenProvider == null
        ? await _auth?.currentUser?.getIdToken()
        : await _idTokenProvider();
    if (token == null || token.trim().isEmpty) {
      throw const WalletWithdrawalException('Authentication required.');
    }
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

String? _errorCode(Object? decoded) {
  return decoded is Map ? _readString(decoded['code']) : null;
}

bool _isDefinitiveWithdrawalRejection(WalletWithdrawalException error) {
  final statusCode = error.statusCode;
  if (statusCode == null) return false;
  if ({400, 401, 403, 404, 422, 426, 429}.contains(statusCode)) return true;
  if (statusCode != 409) return false;
  return const {
    'BANK_ACCOUNT_NOT_VERIFIED',
    'INSUFFICIENT_BALANCE',
    'WALLET_INTEGRITY_HOLD',
    'DAILY_WITHDRAWAL_LIMIT',
    'WALLET_PIN_NOT_SET',
  }.contains(error.code);
}

bool _isRetryableWithdrawalRecoveryError(WalletWithdrawalException error) {
  if (error.code == 'TRANSPORT_NOT_SENT' ||
      error.code == 'WITHDRAWAL_STATUS_UNKNOWN') {
    return true;
  }
  final statusCode = error.statusCode;
  return statusCode == 408 ||
      statusCode == 425 ||
      statusCode == 429 ||
      (statusCode != null && statusCode >= 500);
}

int? _readInt(Object? value) {
  if (value is int) return value;
  if (value is num && value.isFinite) return value.toInt();
  return int.tryParse(value?.toString() ?? '');
}

String _statusMessage(String status) {
  return switch (status) {
    'successful' => 'Withdrawal completed successfully.',
    'failed' || 'reversed' => 'Withdrawal failed. Your funds were returned.',
    'review_required' => 'Withdrawal needs review. Your funds are held safely.',
    'not_found' => 'The previous withdrawal was not found and can be retried.',
    _ => 'Withdrawal processing. Most bank transfers complete shortly.',
  };
}

String? _readString(Object? value) {
  final normalized = value?.toString().trim();
  return normalized == null || normalized.isEmpty ? null : normalized;
}

String _safeIdSegment(String value) {
  return base64UrlEncode(utf8.encode(value)).replaceAll('=', '');
}
