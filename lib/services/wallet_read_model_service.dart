import 'dart:async';

import 'package:cloud_firestore/cloud_firestore.dart';
import 'package:firebase_auth/firebase_auth.dart';
import 'package:flutter/foundation.dart';

const String kWalletCurrencyNgn = 'NGN';

enum WalletReadModelState { unavailable, signedOut, missing, ready }

enum DriverWalletTransactionType { paymentReceived, withdrawal }

enum DriverWalletTransactionDirection { credit, debit }

enum WalletTransactionAudience { student, driver }

enum WalletTransactionKind {
  deposit,
  qrPaymentSent,
  qrPaymentReceived,
  withdrawal,
}

enum WalletTransactionDirection { credit, debit }

enum DriverWalletSurfaceFreshness { cached, serverConfirmed }

@immutable
class DriverWalletSourceSnapshot<T> {
  const DriverWalletSourceSnapshot({
    required this.userId,
    required this.value,
    required this.freshness,
    required this.hasPendingWrites,
  });

  final String userId;
  final T value;
  final DriverWalletSurfaceFreshness freshness;
  final bool hasPendingWrites;

  bool get isServerConfirmed =>
      freshness == DriverWalletSurfaceFreshness.serverConfirmed;

  DriverWalletSourceSnapshot<T> asCached() {
    if (!isServerConfirmed) return this;
    return DriverWalletSourceSnapshot<T>(
      userId: userId,
      value: value,
      freshness: DriverWalletSurfaceFreshness.cached,
      hasPendingWrites: hasPendingWrites,
    );
  }
}

@immutable
class DriverReceivedPaymentsReadModel {
  const DriverReceivedPaymentsReadModel({
    required this.transactions,
    required this.receipts,
  });

  final List<WalletTransactionReadModel> transactions;
  final List<QrPaymentReadModel> receipts;
}

@immutable
class DriverWalletActivityReadModel {
  const DriverWalletActivityReadModel({
    required this.transactions,
    required this.receipts,
    required this.withdrawals,
  });

  final List<WalletTransactionReadModel> transactions;
  final List<QrPaymentReadModel> receipts;
  final List<WalletWithdrawalReadModel> withdrawals;
}

@immutable
class DriverWithdrawalsReadModel {
  const DriverWithdrawalsReadModel({
    required this.transactions,
    required this.withdrawals,
  });

  final List<WalletTransactionReadModel> transactions;
  final List<WalletWithdrawalReadModel> withdrawals;
}

class DriverWalletSurfaceSnapshot {
  const DriverWalletSurfaceSnapshot({
    required this.userId,
    required this.balance,
    required this.transactions,
    required this.withdrawals,
    required this.receivedPayments,
    required this.freshness,
    required this.hasPendingWrites,
  });

  final String? userId;
  final WalletBalanceReadModel balance;
  final List<WalletTransactionReadModel> transactions;
  final List<WalletWithdrawalReadModel> withdrawals;
  final List<QrPaymentReadModel> receivedPayments;
  final DriverWalletSurfaceFreshness freshness;
  final bool hasPendingWrites;

  bool get isServerConfirmed =>
      freshness == DriverWalletSurfaceFreshness.serverConfirmed;
}

class WalletTransactionPage {
  const WalletTransactionPage({
    required this.items,
    required this.hasMore,
    required this.nextPageToken,
  });

  final List<WalletTransactionReadModel> items;
  final bool hasMore;
  final Object? nextPageToken;
}

class WalletBalanceReadModel {
  const WalletBalanceReadModel({
    required this.state,
    required this.userId,
    required this.exists,
    required this.currency,
    required this.availableBalanceNaira,
    required this.pendingBalanceNaira,
    required this.pendingWithdrawalBalanceNaira,
    required this.activeWithdrawalId,
    required this.activeWithdrawalStartedAt,
    required this.totalDepositedNaira,
    required this.totalDepositFeesNaira,
    required this.totalSpentNaira,
    required this.totalWithdrawnNaira,
    this.isFromCache = false,
    this.hasAvailableBalance = true,
  });

  factory WalletBalanceReadModel.unavailable() {
    return const WalletBalanceReadModel(
      state: WalletReadModelState.unavailable,
      hasAvailableBalance: false,
      userId: null,
      exists: false,
      currency: kWalletCurrencyNgn,
      availableBalanceNaira: 0,
      pendingBalanceNaira: 0,
      pendingWithdrawalBalanceNaira: 0,
      activeWithdrawalId: null,
      activeWithdrawalStartedAt: null,
      totalDepositedNaira: 0,
      totalDepositFeesNaira: 0,
      totalSpentNaira: 0,
      totalWithdrawnNaira: 0,
    );
  }

  factory WalletBalanceReadModel.signedOut() {
    return const WalletBalanceReadModel(
      state: WalletReadModelState.signedOut,
      hasAvailableBalance: false,
      userId: null,
      exists: false,
      currency: kWalletCurrencyNgn,
      availableBalanceNaira: 0,
      pendingBalanceNaira: 0,
      pendingWithdrawalBalanceNaira: 0,
      activeWithdrawalId: null,
      activeWithdrawalStartedAt: null,
      totalDepositedNaira: 0,
      totalDepositFeesNaira: 0,
      totalSpentNaira: 0,
      totalWithdrawnNaira: 0,
    );
  }

  factory WalletBalanceReadModel.fromMap({
    required String userId,
    required bool exists,
    Map<String, Object?>? data,
    bool isFromCache = false,
  }) {
    final availableBalance = _parseWholeNaira(data?['availableBalance']);
    return WalletBalanceReadModel(
      hasAvailableBalance:
          exists && availableBalance != null && availableBalance >= 0,
      state: exists ? WalletReadModelState.ready : WalletReadModelState.missing,
      userId: userId,
      exists: exists,
      currency: _readCurrency(data?['currency']),
      availableBalanceNaira: availableBalance ?? 0,
      pendingBalanceNaira: _readWholeNaira(data?['pendingBalance']),
      pendingWithdrawalBalanceNaira: _readWholeNaira(
        data?['pendingWithdrawalBalance'],
      ),
      activeWithdrawalId: _readString(data?['activeWithdrawalId']),
      activeWithdrawalStartedAt: _readDateTime(
        data?['activeWithdrawalStartedAt'],
      ),
      totalDepositedNaira: _readWholeNaira(data?['totalDeposited']),
      totalDepositFeesNaira: _readWholeNaira(data?['totalDepositFees']),
      totalSpentNaira: _readWholeNaira(data?['totalSpent']),
      totalWithdrawnNaira: _readWholeNaira(data?['totalWithdrawn']),
      isFromCache: isFromCache,
    );
  }

  final WalletReadModelState state;
  final String? userId;
  final bool exists;
  final String currency;
  final int availableBalanceNaira;
  final int pendingBalanceNaira;
  final int pendingWithdrawalBalanceNaira;
  final String? activeWithdrawalId;
  final DateTime? activeWithdrawalStartedAt;
  final int totalDepositedNaira;
  final int totalDepositFeesNaira;
  final int totalSpentNaira;
  final int totalWithdrawnNaira;
  final bool isFromCache;
  final bool hasAvailableBalance;

  int get availableBalanceKobo => availableBalanceNaira * 100;
  int get pendingWithdrawalBalanceKobo => pendingWithdrawalBalanceNaira * 100;
}

class WalletWithdrawalReadModel {
  const WalletWithdrawalReadModel({
    required this.withdrawalId,
    required this.amountNaira,
    this.feeAmountNaira = 0,
    int? netAmountNaira,
    required this.currency,
    required this.status,
    required this.bankName,
    required this.accountNumberLast4,
    required this.createdAt,
  }) : netAmountNaira = netAmountNaira ?? amountNaira;

  factory WalletWithdrawalReadModel.fromMap({
    required String withdrawalId,
    required Map<String, Object?> data,
  }) {
    final amount = _readWholeNaira(data['amount']);
    final feeAmount = _readWholeNaira(data['feeAmount']);
    final storedNetAmount = _readWholeNaira(data['netAmount']);
    return WalletWithdrawalReadModel(
      withdrawalId: withdrawalId,
      amountNaira: amount,
      feeAmountNaira: feeAmount,
      netAmountNaira: storedNetAmount > 0 ? storedNetAmount : amount,
      currency: _readCurrency(data['currency']),
      status: (data['status'] ?? 'processing').toString(),
      bankName: _readString(data['bankName']),
      accountNumberLast4: _readString(data['accountNumberLast4']),
      createdAt: _readDateTime(data['createdAt']),
    );
  }

  final String withdrawalId;
  final int amountNaira;
  final int feeAmountNaira;
  final int netAmountNaira;
  final String currency;
  final String status;
  final String? bankName;
  final String? accountNumberLast4;
  final DateTime? createdAt;

  int get amountKobo => amountNaira * 100;

  String get displayStatus {
    return switch (status) {
      'successful' => 'Successful',
      'failed' || 'reversed' => 'Failed',
      'review_required' || 'dispatch_failed' => 'Needs review',
      _ => 'Processing',
    };
  }
}

class DriverWalletTransactionReadModel {
  const DriverWalletTransactionReadModel({
    required this.transactionId,
    required this.type,
    required this.direction,
    required this.amountNaira,
    this.paidAmountNaira,
    required this.createdAt,
    this.payerName,
    this.bankName,
    this.accountNumberLast4,
    this.status,
  });

  final String transactionId;
  final DriverWalletTransactionType type;
  final DriverWalletTransactionDirection direction;
  final int amountNaira;
  final int? paidAmountNaira;
  final DateTime? createdAt;
  final String? payerName;
  final String? bankName;
  final String? accountNumberLast4;
  final String? status;

  int get amountKobo => amountNaira * 100;
}

class WalletTransactionReadModel {
  const WalletTransactionReadModel({
    required this.transactionId,
    required this.kind,
    required this.direction,
    required this.amountNaira,
    this.grossAmountNaira,
    this.receivedAmountKobo,
    this.remainderAfterKobo,
    this.commissionAmountNaira,
    this.netAmountNaira,
    required this.currency,
    required this.status,
    required this.createdAt,
    this.counterpartyName,
    this.bankName,
    this.accountNumberLast4,
    this.fundingIntentId,
    this.source,
    this.reviewCode,
    this.reviewMessage,
    this.updatedAt,
  });

  factory WalletTransactionReadModel.depositFromMap({
    required String transactionId,
    required Map<String, Object?> data,
  }) {
    final fundingStatus = _readString(data['fundingStatus'])?.toUpperCase();
    final status = switch (fundingStatus) {
      'REVIEW_REQUIRED' => 'review_required',
      'CREDITED' => 'successful',
      'FAILED' => 'failed',
      'EXPIRED_INSTRUCTIONS' => 'expired',
      _ => _readString(data['status']) ?? 'pending',
    };
    final credited = data['credited'] == true;
    final creditedAmount = _parseWholeNaira(data['creditedAmount']);
    final grossAmount = _readWholeNaira(data['grossAmount'] ?? data['amount']);
    final displayAmount =
        credited && creditedAmount != null && creditedAmount >= 0
        ? creditedAmount
        : grossAmount;
    final receivedKobo = _readExactKobo(data['grossAmountKobo']);
    if (displayAmount <= 0 && (receivedKobo == null || receivedKobo <= 0)) {
      return _invalid(transactionId);
    }
    return WalletTransactionReadModel(
      transactionId: transactionId,
      kind: WalletTransactionKind.deposit,
      direction: WalletTransactionDirection.credit,
      amountNaira: displayAmount,
      grossAmountNaira: grossAmount > 0 ? grossAmount : null,
      receivedAmountKobo: receivedKobo,
      remainderAfterKobo: switch (_readExactKobo(data['remainderAfterKobo'])) {
        final int amount when amount < 100 => amount,
        _ => null,
      },
      commissionAmountNaira: _readWholeNaira(data['commissionAmount']),
      currency: _readCurrency(data['currency']),
      status: status,
      createdAt: _readDateTime(data['createdAt']),
      updatedAt: _readDateTime(data['updatedAt']),
      fundingIntentId: _readString(data['fundingIntentId']),
      source: _readString(data['source']) ?? _readString(data['fundingMethod']),
      reviewCode: _readString(data['reviewCode']),
      reviewMessage: _readString(data['reviewMessage']),
    );
  }

  factory WalletTransactionReadModel.qrPaymentSentFromMap({
    required String transactionId,
    required Map<String, Object?> data,
  }) {
    final amount = _readWholeNaira(data['amount']);
    final walletDebitAmount = _readWholeNaira(
      data['walletDebitAmount'] ?? data['amount'],
    );
    if (amount <= 0 || walletDebitAmount <= 0) {
      return _invalid(transactionId);
    }
    return WalletTransactionReadModel(
      transactionId: transactionId,
      kind: WalletTransactionKind.qrPaymentSent,
      direction: WalletTransactionDirection.debit,
      amountNaira: walletDebitAmount,
      grossAmountNaira: amount,
      commissionAmountNaira: _readWholeNaira(
        data['serviceChargeAmount'] ?? data['commissionAmount'],
      ),
      currency: _readCurrency(data['currency']),
      status: _readString(data['status']) ?? 'successful',
      counterpartyName:
          _readString(data['toUserName']) ?? _readString(data['driverName']),
      createdAt: _readDateTime(data['createdAt']),
    );
  }

  factory WalletTransactionReadModel.qrPaymentReceivedFromMap({
    required String transactionId,
    required Map<String, Object?> data,
  }) {
    final driverAmount = _readWholeNaira(
      data['driverAmount'] ?? data['amount'],
    );
    final paidAmount = _readWholeNaira(data['amount']);
    if (driverAmount <= 0 || paidAmount <= 0) return _invalid(transactionId);
    return WalletTransactionReadModel(
      transactionId: transactionId,
      kind: WalletTransactionKind.qrPaymentReceived,
      direction: WalletTransactionDirection.credit,
      amountNaira: driverAmount,
      grossAmountNaira: paidAmount,
      commissionAmountNaira: _readWholeNaira(data['commissionAmount']),
      currency: _readCurrency(data['currency']),
      status: _readString(data['status']) ?? 'successful',
      createdAt: _readDateTime(data['createdAt']),
      counterpartyName: _readString(data['fromUserName']),
    );
  }

  factory WalletTransactionReadModel.withdrawalFromMap({
    required String withdrawalId,
    required Map<String, Object?> data,
  }) {
    final amount = _readWholeNaira(data['amount']);
    if (amount <= 0) return _invalid(withdrawalId);
    final withdrawal = WalletWithdrawalReadModel.fromMap(
      withdrawalId: withdrawalId,
      data: data,
    );
    return WalletTransactionReadModel(
      transactionId: withdrawalId,
      kind: WalletTransactionKind.withdrawal,
      direction: WalletTransactionDirection.debit,
      amountNaira: amount,
      grossAmountNaira: amount,
      commissionAmountNaira: withdrawal.feeAmountNaira,
      netAmountNaira: withdrawal.netAmountNaira,
      currency: withdrawal.currency,
      status: withdrawal.displayStatus,
      createdAt: withdrawal.createdAt,
      bankName: withdrawal.bankName,
      accountNumberLast4: withdrawal.accountNumberLast4,
    );
  }

  final String transactionId;
  final WalletTransactionKind kind;
  final WalletTransactionDirection direction;
  final int amountNaira;
  final int? grossAmountNaira;
  final int? receivedAmountKobo;
  final int? remainderAfterKobo;
  final int? commissionAmountNaira;
  final int? netAmountNaira;
  final String currency;
  final String status;
  final DateTime? createdAt;
  final String? counterpartyName;
  final String? bankName;
  final String? accountNumberLast4;
  final String? fundingIntentId;
  final String? source;
  final String? reviewCode;
  final String? reviewMessage;
  final DateTime? updatedAt;

  int get amountKobo => amountNaira * 100;

  bool get isValid => amountNaira > 0 || (receivedAmountKobo ?? 0) > 0;

  static WalletTransactionReadModel _invalid(String transactionId) {
    return WalletTransactionReadModel(
      transactionId: transactionId,
      kind: WalletTransactionKind.deposit,
      direction: WalletTransactionDirection.credit,
      amountNaira: 0,
      currency: kWalletCurrencyNgn,
      status: 'invalid',
      createdAt: null,
    );
  }
}

class WalletReadModelService {
  WalletReadModelService({
    FirebaseAuth? auth,
    FirebaseFirestore? firestore,
    bool unifiedDriverActivityEnabled = true,
  }) : _auth = auth,
       _firestore = firestore,
       _unifiedDriverActivityEnabled = unifiedDriverActivityEnabled;

  final FirebaseAuth? _auth;
  final FirebaseFirestore? _firestore;
  final bool _unifiedDriverActivityEnabled;

  Stream<DriverWalletSourceSnapshot<WalletBalanceReadModel>> watchDriverBalance(
    String driverId,
  ) {
    final firestore = _requireDriverFirestore(driverId);
    return firestore
        .collection('wallets')
        .doc(driverId)
        .snapshots(includeMetadataChanges: true)
        .map(
          (snapshot) => DriverWalletSourceSnapshot<WalletBalanceReadModel>(
            userId: driverId,
            value: WalletBalanceReadModel.fromMap(
              userId: driverId,
              exists: snapshot.exists,
              data: snapshot.data(),
            ),
            freshness: snapshot.metadata.isFromCache
                ? DriverWalletSurfaceFreshness.cached
                : DriverWalletSurfaceFreshness.serverConfirmed,
            hasPendingWrites: snapshot.metadata.hasPendingWrites,
          ),
        );
  }

  Stream<DriverWalletSourceSnapshot<DriverWalletActivityReadModel>>
  watchDriverActivity(String driverId, {int limit = 6}) {
    if (!_unifiedDriverActivityEnabled) {
      return _watchLegacyDriverActivity(driverId, limit: limit);
    }
    final firestore = _requireDriverFirestore(driverId);
    final safeLimit = limit.clamp(1, 50).toInt();
    return firestore
        .collection('wallet_transactions')
        .where('activityOwnerId', isEqualTo: driverId)
        .orderBy('createdAt', descending: true)
        .orderBy(FieldPath.documentId, descending: true)
        .limit(safeLimit)
        .snapshots(includeMetadataChanges: true)
        .map((snapshot) {
          final model = _driverActivityFromDocuments(snapshot.docs);
          return DriverWalletSourceSnapshot<DriverWalletActivityReadModel>(
            userId: driverId,
            value: model,
            freshness: snapshot.metadata.isFromCache
                ? DriverWalletSurfaceFreshness.cached
                : DriverWalletSurfaceFreshness.serverConfirmed,
            hasPendingWrites: snapshot.metadata.hasPendingWrites,
          );
        });
  }

  Stream<DriverWalletSourceSnapshot<DriverWalletActivityReadModel>>
  _watchLegacyDriverActivity(String driverId, {required int limit}) {
    return Stream<
      DriverWalletSourceSnapshot<DriverWalletActivityReadModel>
    >.multi((controller) {
      DriverWalletSourceSnapshot<DriverReceivedPaymentsReadModel>? payments;
      DriverWalletSourceSnapshot<List<WalletTransactionReadModel>>? deposits;
      DriverWalletSourceSnapshot<DriverWithdrawalsReadModel>? withdrawals;

      void emit() {
        if (payments == null && deposits == null && withdrawals == null) return;
        final allServerConfirmed =
            payments?.isServerConfirmed == true &&
            deposits?.isServerConfirmed == true &&
            withdrawals?.isServerConfirmed == true;
        controller.add(
          DriverWalletSourceSnapshot(
            userId: driverId,
            value: DriverWalletActivityReadModel(
              transactions: mergeWalletTransactions([
                ...?payments?.value.transactions,
                ...?deposits?.value,
                ...?withdrawals?.value.transactions,
              ], limit: limit),
              receipts: payments?.value.receipts ?? const [],
              withdrawals: withdrawals?.value.withdrawals ?? const [],
            ),
            freshness: allServerConfirmed
                ? DriverWalletSurfaceFreshness.serverConfirmed
                : DriverWalletSurfaceFreshness.cached,
            hasPendingWrites:
                (payments?.hasPendingWrites ?? false) ||
                (deposits?.hasPendingWrites ?? false) ||
                (withdrawals?.hasPendingWrites ?? false),
          ),
        );
      }

      final subscriptions = <StreamSubscription<dynamic>>[
        watchDriverReceivedPayments(driverId, limit: limit).listen((snapshot) {
          payments = snapshot;
          emit();
        }, onError: controller.addError),
        watchDriverDeposits(driverId, limit: limit).listen((snapshot) {
          deposits = snapshot;
          emit();
        }, onError: controller.addError),
        watchDriverWithdrawals(
          driverId,
          transactionLimit: limit,
          withdrawalLimit: limit,
        ).listen((snapshot) {
          withdrawals = snapshot;
          emit();
        }, onError: controller.addError),
      ];
      controller.onCancel = () async {
        for (final subscription in subscriptions) {
          await subscription.cancel();
        }
      };
    });
  }

  Stream<DriverWalletSourceSnapshot<DriverReceivedPaymentsReadModel>>
  watchDriverReceivedPayments(String driverId, {int limit = 6}) {
    final firestore = _requireDriverFirestore(driverId);
    final safeLimit = limit.clamp(1, 50).toInt();
    return firestore
        .collection('wallet_transactions')
        .where('toUserId', isEqualTo: driverId)
        .where('source', isEqualTo: 'driver_permanent_qr')
        .orderBy('createdAt', descending: true)
        .limit(safeLimit)
        .snapshots(includeMetadataChanges: true)
        .map((snapshot) {
          final transactions = <WalletTransactionReadModel>[];
          final receipts = <QrPaymentReadModel>[];
          for (final doc in snapshot.docs) {
            final transaction =
                WalletTransactionReadModel.qrPaymentReceivedFromMap(
                  transactionId: doc.id,
                  data: doc.data(),
                );
            if (transaction.isValid) transactions.add(transaction);
            final receipt = QrPaymentReadModel.fromMap(
              txId: doc.id,
              data: doc.data(),
            );
            if (receipt != null) receipts.add(receipt);
          }
          return DriverWalletSourceSnapshot<DriverReceivedPaymentsReadModel>(
            userId: driverId,
            value: DriverReceivedPaymentsReadModel(
              transactions: List.unmodifiable(transactions),
              receipts: List.unmodifiable(receipts),
            ),
            freshness: snapshot.metadata.isFromCache
                ? DriverWalletSurfaceFreshness.cached
                : DriverWalletSurfaceFreshness.serverConfirmed,
            hasPendingWrites: snapshot.metadata.hasPendingWrites,
          );
        });
  }

  Stream<DriverWalletSourceSnapshot<List<WalletTransactionReadModel>>>
  watchDriverDeposits(String driverId, {int limit = 6}) {
    final firestore = _requireDriverFirestore(driverId);
    final safeLimit = limit.clamp(1, 50).toInt();
    return firestore
        .collection('wallet_transactions')
        .where('userId', isEqualTo: driverId)
        .where('type', isEqualTo: 'deposit')
        .orderBy('createdAt', descending: true)
        .limit(safeLimit)
        .snapshots(includeMetadataChanges: true)
        .map((snapshot) {
          final transactions = snapshot.docs
              .map(
                (doc) => WalletTransactionReadModel.depositFromMap(
                  transactionId: doc.id,
                  data: doc.data(),
                ),
              )
              .where((transaction) => transaction.isValid)
              .toList(growable: false);
          return DriverWalletSourceSnapshot<List<WalletTransactionReadModel>>(
            userId: driverId,
            value: List.unmodifiable(transactions),
            freshness: snapshot.metadata.isFromCache
                ? DriverWalletSurfaceFreshness.cached
                : DriverWalletSurfaceFreshness.serverConfirmed,
            hasPendingWrites: snapshot.metadata.hasPendingWrites,
          );
        });
  }

  Stream<DriverWalletSourceSnapshot<DriverWithdrawalsReadModel>>
  watchDriverWithdrawals(
    String driverId, {
    int transactionLimit = 6,
    int withdrawalLimit = 5,
  }) {
    final firestore = _requireDriverFirestore(driverId);
    final queryLimit = transactionLimit > withdrawalLimit
        ? transactionLimit
        : withdrawalLimit;
    return firestore
        .collection('withdrawals')
        .where('driverId', isEqualTo: driverId)
        .orderBy('createdAt', descending: true)
        .limit(queryLimit.clamp(1, 50).toInt())
        .snapshots(includeMetadataChanges: true)
        .map((snapshot) {
          final withdrawals = <WalletWithdrawalReadModel>[];
          final transactions = <WalletTransactionReadModel>[];
          for (final doc in snapshot.docs) {
            withdrawals.add(
              WalletWithdrawalReadModel.fromMap(
                withdrawalId: doc.id,
                data: doc.data(),
              ),
            );
            final transaction = WalletTransactionReadModel.withdrawalFromMap(
              withdrawalId: doc.id,
              data: doc.data(),
            );
            if (transaction.isValid) transactions.add(transaction);
          }
          return DriverWalletSourceSnapshot<DriverWithdrawalsReadModel>(
            userId: driverId,
            value: DriverWithdrawalsReadModel(
              transactions: List.unmodifiable(transactions),
              withdrawals: List.unmodifiable(withdrawals.take(withdrawalLimit)),
            ),
            freshness: snapshot.metadata.isFromCache
                ? DriverWalletSurfaceFreshness.cached
                : DriverWalletSurfaceFreshness.serverConfirmed,
            hasPendingWrites: snapshot.metadata.hasPendingWrites,
          );
        });
  }

  FirebaseFirestore _requireDriverFirestore(String driverId) {
    final normalized = driverId.trim();
    final firestore = _firestore;
    final currentUser = _auth?.currentUser;
    if (normalized.isEmpty ||
        firestore == null ||
        currentUser == null ||
        currentUser.uid != normalized) {
      throw StateError('The driver wallet session is unavailable.');
    }
    return firestore;
  }

  Stream<DriverWalletSurfaceSnapshot> watchCurrentDriverSurface({
    int transactionLimit = 6,
    int withdrawalLimit = 5,
    int receiptLimit = 5,
  }) {
    final auth = _auth;
    final firestore = _firestore;
    if (auth == null || firestore == null) {
      return Stream<DriverWalletSurfaceSnapshot>.value(
        DriverWalletSurfaceSnapshot(
          userId: null,
          balance: WalletBalanceReadModel.unavailable(),
          transactions: const [],
          withdrawals: const [],
          receivedPayments: const [],
          freshness: DriverWalletSurfaceFreshness.serverConfirmed,
          hasPendingWrites: false,
        ),
      );
    }

    final user = auth.currentUser;
    if (user == null) {
      return Stream<DriverWalletSurfaceSnapshot>.value(
        DriverWalletSurfaceSnapshot(
          userId: null,
          balance: WalletBalanceReadModel.signedOut(),
          transactions: const [],
          withdrawals: const [],
          receivedPayments: const [],
          freshness: DriverWalletSurfaceFreshness.serverConfirmed,
          hasPendingWrites: false,
        ),
      );
    }

    final receivedLimit = transactionLimit > receiptLimit
        ? transactionLimit
        : receiptLimit;
    final withdrawalsQueryLimit = transactionLimit > withdrawalLimit
        ? transactionLimit
        : withdrawalLimit;

    final balanceStream = firestore
        .collection('wallets')
        .doc(user.uid)
        .snapshots(includeMetadataChanges: true)
        .map(
          (snapshot) => _DriverWalletSource<WalletBalanceReadModel>(
            value: WalletBalanceReadModel.fromMap(
              userId: user.uid,
              exists: snapshot.exists,
              data: snapshot.data(),
            ),
            isFromCache: snapshot.metadata.isFromCache,
            hasPendingWrites: snapshot.metadata.hasPendingWrites,
          ),
        );
    final depositsStream = firestore
        .collection('wallet_transactions')
        .where('userId', isEqualTo: user.uid)
        .where('type', isEqualTo: 'deposit')
        .orderBy('createdAt', descending: true)
        .limit(transactionLimit)
        .snapshots(includeMetadataChanges: true)
        .map((snapshot) {
          final transactions = snapshot.docs
              .map(
                (doc) => WalletTransactionReadModel.depositFromMap(
                  transactionId: doc.id,
                  data: doc.data(),
                ),
              )
              .where((transaction) => transaction.isValid)
              .toList(growable: false);
          return _DriverWalletSource<List<WalletTransactionReadModel>>(
            value: transactions,
            isFromCache: snapshot.metadata.isFromCache,
            hasPendingWrites: snapshot.metadata.hasPendingWrites,
          );
        });
    final receivedStream = firestore
        .collection('wallet_transactions')
        .where('toUserId', isEqualTo: user.uid)
        .where('source', isEqualTo: 'driver_permanent_qr')
        .orderBy('createdAt', descending: true)
        .limit(receivedLimit)
        .snapshots(includeMetadataChanges: true)
        .map((snapshot) {
          final transactions = <WalletTransactionReadModel>[];
          final receipts = <QrPaymentReadModel>[];
          for (final doc in snapshot.docs) {
            final transaction =
                WalletTransactionReadModel.qrPaymentReceivedFromMap(
                  transactionId: doc.id,
                  data: doc.data(),
                );
            if (transaction.isValid) transactions.add(transaction);
            final receipt = QrPaymentReadModel.fromMap(
              txId: doc.id,
              data: doc.data(),
            );
            if (receipt != null) receipts.add(receipt);
          }
          return _DriverWalletSource<_DriverReceivedPayments>(
            value: _DriverReceivedPayments(
              transactions: List.unmodifiable(transactions),
              receipts: List.unmodifiable(receipts.take(receiptLimit)),
            ),
            isFromCache: snapshot.metadata.isFromCache,
            hasPendingWrites: snapshot.metadata.hasPendingWrites,
          );
        });
    final withdrawalsStream = firestore
        .collection('withdrawals')
        .where('driverId', isEqualTo: user.uid)
        .orderBy('createdAt', descending: true)
        .limit(withdrawalsQueryLimit)
        .snapshots(includeMetadataChanges: true)
        .map((snapshot) {
          final withdrawals = <WalletWithdrawalReadModel>[];
          final transactions = <WalletTransactionReadModel>[];
          for (final doc in snapshot.docs) {
            withdrawals.add(
              WalletWithdrawalReadModel.fromMap(
                withdrawalId: doc.id,
                data: doc.data(),
              ),
            );
            final transaction = WalletTransactionReadModel.withdrawalFromMap(
              withdrawalId: doc.id,
              data: doc.data(),
            );
            if (transaction.isValid) transactions.add(transaction);
          }
          return _DriverWalletSource<_DriverWithdrawals>(
            value: _DriverWithdrawals(
              transactions: List.unmodifiable(transactions),
              withdrawals: List.unmodifiable(withdrawals.take(withdrawalLimit)),
            ),
            isFromCache: snapshot.metadata.isFromCache,
            hasPendingWrites: snapshot.metadata.hasPendingWrites,
          );
        });

    return Stream<DriverWalletSurfaceSnapshot>.multi((controller) {
      _DriverWalletSource<WalletBalanceReadModel>? balance;
      _DriverWalletSource<List<WalletTransactionReadModel>>? deposits;
      _DriverWalletSource<_DriverReceivedPayments>? received;
      _DriverWalletSource<_DriverWithdrawals>? withdrawals;
      var balanceFailed = false;
      var depositsFailed = false;
      var receivedFailed = false;
      var withdrawalsFailed = false;

      void emitIfComplete() {
        final currentBalance = balance;
        final currentDeposits = deposits;
        final currentReceived = received;
        final currentWithdrawals = withdrawals;
        if (currentBalance == null ||
            currentDeposits == null ||
            currentReceived == null ||
            currentWithdrawals == null) {
          return;
        }

        final combined = <WalletTransactionReadModel>[
          ...currentDeposits.value,
          ...currentReceived.value.transactions,
          ...currentWithdrawals.value.transactions,
        ]..sort(_compareWalletTransactions);
        final sources = <_DriverWalletSource<Object?>>[
          currentBalance,
          currentDeposits,
          currentReceived,
          currentWithdrawals,
        ];
        final hasSourceError =
            balanceFailed ||
            depositsFailed ||
            receivedFailed ||
            withdrawalsFailed;
        final isServerConfirmed =
            !hasSourceError && sources.every((source) => !source.isFromCache);
        controller.add(
          DriverWalletSurfaceSnapshot(
            userId: user.uid,
            balance: currentBalance.value,
            transactions: List.unmodifiable(combined.take(transactionLimit)),
            withdrawals: currentWithdrawals.value.withdrawals,
            receivedPayments: currentReceived.value.receipts,
            freshness: isServerConfirmed
                ? DriverWalletSurfaceFreshness.serverConfirmed
                : DriverWalletSurfaceFreshness.cached,
            hasPendingWrites: sources.any((source) => source.hasPendingWrites),
          ),
        );
      }

      final subscriptions = <StreamSubscription<Object?>>[
        balanceStream.listen(
          (value) {
            balanceFailed = false;
            balance = value;
            emitIfComplete();
          },
          onError: (Object error, StackTrace stackTrace) {
            balanceFailed = true;
            controller.addError(error, stackTrace);
          },
        ),
        depositsStream.listen(
          (value) {
            depositsFailed = false;
            deposits = value;
            emitIfComplete();
          },
          onError: (Object error, StackTrace stackTrace) {
            depositsFailed = true;
            controller.addError(error, stackTrace);
          },
        ),
        receivedStream.listen(
          (value) {
            receivedFailed = false;
            received = value;
            emitIfComplete();
          },
          onError: (Object error, StackTrace stackTrace) {
            receivedFailed = true;
            controller.addError(error, stackTrace);
          },
        ),
        withdrawalsStream.listen(
          (value) {
            withdrawalsFailed = false;
            withdrawals = value;
            emitIfComplete();
          },
          onError: (Object error, StackTrace stackTrace) {
            withdrawalsFailed = true;
            controller.addError(error, stackTrace);
          },
        ),
      ];

      controller.onCancel = () async {
        for (final subscription in subscriptions) {
          await subscription.cancel();
        }
      };
    });
  }

  Stream<WalletBalanceReadModel> watchCurrentUserWallet() {
    final auth = _auth;
    final firestore = _firestore;
    if (auth == null || firestore == null) {
      return Stream<WalletBalanceReadModel>.value(
        WalletBalanceReadModel.unavailable(),
      );
    }

    return auth.authStateChanges().asyncExpand((user) {
      if (user == null) {
        return Stream<WalletBalanceReadModel>.value(
          WalletBalanceReadModel.signedOut(),
        );
      }

      return firestore
          .collection('wallets')
          .doc(user.uid)
          .snapshots(includeMetadataChanges: true)
          .map((snapshot) {
            return WalletBalanceReadModel.fromMap(
              userId: user.uid,
              exists: snapshot.exists,
              data: snapshot.data(),
              isFromCache: snapshot.metadata.isFromCache,
            );
          });
    });
  }

  Stream<List<DriverWalletTransactionReadModel>>
  watchRecentDriverWalletTransactions({int limit = 6}) {
    return watchRecentWalletTransactions(
      audience: WalletTransactionAudience.driver,
      limit: limit,
    ).map(_walletTransactionsToDriverTransactions);
  }

  Stream<List<WalletTransactionReadModel>> watchRecentWalletTransactions({
    required WalletTransactionAudience audience,
    int limit = 6,
  }) {
    final auth = _auth;
    final firestore = _firestore;
    if (auth == null || firestore == null) {
      return const Stream<List<WalletTransactionReadModel>>.empty();
    }

    return auth.authStateChanges().asyncExpand((user) {
      if (user == null) {
        return Stream<List<WalletTransactionReadModel>>.value(const []);
      }

      if (audience == WalletTransactionAudience.driver) {
        return watchDriverActivity(
          user.uid,
          limit: limit,
        ).map((snapshot) => snapshot.value.transactions);
      }

      final depositsStream = _watchRecentDepositsForUser(
        firestore,
        user.uid,
        limit: limit,
      );
      final paymentsStream = audience == WalletTransactionAudience.driver
          ? _watchRecentReceivedWalletPaymentsForUser(
              firestore,
              user.uid,
              limit: limit,
            )
          : _watchRecentSentWalletPaymentsForUser(
              firestore,
              user.uid,
              limit: limit,
            );
      final withdrawalsStream = audience == WalletTransactionAudience.driver
          ? _watchRecentWalletWithdrawalsForUser(
              firestore,
              user.uid,
              limit: limit,
            )
          : Stream<List<WalletTransactionReadModel>>.value(const []);

      return Stream<List<WalletTransactionReadModel>>.multi((controller) {
        List<WalletTransactionReadModel> latestDeposits =
            const <WalletTransactionReadModel>[];
        List<WalletTransactionReadModel> latestPayments =
            const <WalletTransactionReadModel>[];
        List<WalletTransactionReadModel> latestWithdrawals =
            const <WalletTransactionReadModel>[];

        void emit() {
          final combined = <WalletTransactionReadModel>[
            ...latestDeposits,
            ...latestPayments,
            ...latestWithdrawals,
          ]..sort(_compareWalletTransactions);
          controller.add(
            combined.length <= limit
                ? List<WalletTransactionReadModel>.unmodifiable(combined)
                : List<WalletTransactionReadModel>.unmodifiable(
                    combined.take(limit),
                  ),
          );
        }

        final depositsSubscription = depositsStream.listen((deposits) {
          latestDeposits = deposits;
          emit();
        }, onError: controller.addError);
        final paymentsSubscription = paymentsStream.listen((payments) {
          latestPayments = payments;
          emit();
        }, onError: controller.addError);
        final withdrawalsSubscription = withdrawalsStream.listen((withdrawals) {
          latestWithdrawals = withdrawals;
          emit();
        }, onError: controller.addError);

        controller.onCancel = () async {
          await depositsSubscription.cancel();
          await paymentsSubscription.cancel();
          await withdrawalsSubscription.cancel();
        };
      });
    });
  }

  Future<WalletTransactionPage> fetchWalletTransactionsPage({
    required WalletTransactionAudience audience,
    int limit = 25,
    Object? pageToken,
  }) async {
    final auth = _auth;
    final firestore = _firestore;
    final user = auth?.currentUser;
    if (auth == null || firestore == null || user == null) {
      return const WalletTransactionPage(
        items: [],
        hasMore: false,
        nextPageToken: null,
      );
    }

    final safeLimit = limit > 0 ? limit.clamp(1, 50).toInt() : 25;
    if (audience == WalletTransactionAudience.driver &&
        _unifiedDriverActivityEnabled) {
      Query<Map<String, dynamic>> query = firestore
          .collection('wallet_transactions')
          .where('activityOwnerId', isEqualTo: user.uid)
          .orderBy('createdAt', descending: true)
          .orderBy(FieldPath.documentId, descending: true);
      if (pageToken case _DriverActivityPageToken(:final cursor)) {
        query = query.startAfterDocument(cursor);
      }
      final snapshot = await query.limit(safeLimit + 1).get();
      final selected = snapshot.docs.take(safeLimit).toList(growable: false);
      final activity = _driverActivityFromDocuments(selected);
      return WalletTransactionPage(
        items: activity.transactions,
        hasMore: snapshot.docs.length > safeLimit,
        nextPageToken: selected.isEmpty
            ? null
            : _DriverActivityPageToken(selected.last),
      );
    }
    final cursor = pageToken is _WalletTransactionPageToken
        ? pageToken
        : const _WalletTransactionPageToken();
    final queryLimit = safeLimit + 1;

    final depositsFuture = _fetchDepositCandidates(
      firestore,
      user.uid,
      limit: queryLimit,
      startAfter: cursor.depositCursor,
    );
    final paymentsFuture = audience == WalletTransactionAudience.driver
        ? _fetchReceivedPaymentCandidates(
            firestore,
            user.uid,
            limit: queryLimit,
            startAfter: cursor.receivedPaymentCursor,
          )
        : _fetchSentPaymentCandidates(
            firestore,
            user.uid,
            limit: queryLimit,
            startAfter: cursor.sentPaymentCursor,
          );
    final withdrawalsFuture = audience == WalletTransactionAudience.driver
        ? _fetchWithdrawalCandidates(
            firestore,
            user.uid,
            limit: queryLimit,
            startAfter: cursor.withdrawalCursor,
          )
        : Future<List<_WalletTransactionCandidate>>.value(const []);

    final pages = await Future.wait([
      depositsFuture,
      paymentsFuture,
      withdrawalsFuture,
    ]);
    final combined = pages.expand((page) => page).toList()
      ..sort(
        (left, right) => _compareWalletTransactions(left.item, right.item),
      );
    final selected = combined.take(safeLimit).toList(growable: false);

    DocumentSnapshot<Map<String, dynamic>>? nextDepositCursor =
        cursor.depositCursor;
    DocumentSnapshot<Map<String, dynamic>>? nextSentPaymentCursor =
        cursor.sentPaymentCursor;
    DocumentSnapshot<Map<String, dynamic>>? nextReceivedPaymentCursor =
        cursor.receivedPaymentCursor;
    DocumentSnapshot<Map<String, dynamic>>? nextWithdrawalCursor =
        cursor.withdrawalCursor;

    for (final candidate in selected) {
      switch (candidate.source) {
        case _WalletTransactionSource.deposit:
          nextDepositCursor = candidate.snapshot;
          break;
        case _WalletTransactionSource.sentPayment:
          nextSentPaymentCursor = candidate.snapshot;
          break;
        case _WalletTransactionSource.receivedPayment:
          nextReceivedPaymentCursor = candidate.snapshot;
          break;
        case _WalletTransactionSource.withdrawal:
          nextWithdrawalCursor = candidate.snapshot;
          break;
      }
    }

    return WalletTransactionPage(
      items: List<WalletTransactionReadModel>.unmodifiable(
        selected.map((candidate) => candidate.item),
      ),
      hasMore: combined.length > safeLimit,
      nextPageToken: _WalletTransactionPageToken(
        depositCursor: nextDepositCursor,
        sentPaymentCursor: nextSentPaymentCursor,
        receivedPaymentCursor: nextReceivedPaymentCursor,
        withdrawalCursor: nextWithdrawalCursor,
      ),
    );
  }

  Stream<List<QrPaymentReadModel>> watchRecentReceivedQrPayments({
    int limit = 5,
  }) {
    final auth = _auth;
    final firestore = _firestore;
    if (auth == null || firestore == null) {
      return const Stream<List<QrPaymentReadModel>>.empty();
    }

    return auth.authStateChanges().asyncExpand((user) {
      if (user == null) {
        return Stream<List<QrPaymentReadModel>>.value(const []);
      }

      return _watchRecentReceivedQrPaymentsForUser(
        firestore,
        user.uid,
        limit: limit,
      );
    });
  }

  Stream<List<WalletWithdrawalReadModel>> watchRecentWithdrawals({
    int limit = 5,
  }) {
    final auth = _auth;
    final firestore = _firestore;
    if (auth == null || firestore == null) {
      return const Stream<List<WalletWithdrawalReadModel>>.empty();
    }

    return auth.authStateChanges().asyncExpand((user) {
      if (user == null) {
        return Stream<List<WalletWithdrawalReadModel>>.value(const []);
      }

      return _watchRecentWithdrawalsForUser(firestore, user.uid, limit: limit);
    });
  }

  Future<List<WalletWithdrawalReadModel>> fetchRecentWithdrawalsOnce({
    int limit = 5,
  }) async {
    final auth = _auth;
    final firestore = _firestore;
    final user = auth?.currentUser;
    if (auth == null || firestore == null || user == null) {
      return const [];
    }

    final snapshot = await firestore
        .collection('withdrawals')
        .where('driverId', isEqualTo: user.uid)
        .orderBy('createdAt', descending: true)
        .limit(limit)
        .get();
    return snapshot.docs
        .map((doc) {
          return WalletWithdrawalReadModel.fromMap(
            withdrawalId: doc.id,
            data: doc.data(),
          );
        })
        .toList(growable: false);
  }

  Stream<List<QrPaymentReadModel>> _watchRecentReceivedQrPaymentsForUser(
    FirebaseFirestore firestore,
    String userId, {
    required int limit,
  }) {
    return firestore
        .collection('wallet_transactions')
        .where('toUserId', isEqualTo: userId)
        .where('source', isEqualTo: 'driver_permanent_qr')
        .orderBy('createdAt', descending: true)
        .limit(limit)
        .snapshots()
        .asyncMap((snapshot) async {
          final payments = snapshot.docs
              .map(
                (doc) =>
                    QrPaymentReadModel.fromMap(txId: doc.id, data: doc.data()),
              )
              .whereType<QrPaymentReadModel>()
              .toList(growable: false);
          if (payments.isEmpty) return const <QrPaymentReadModel>[];

          return payments;
        });
  }

  Stream<List<WalletWithdrawalReadModel>> _watchRecentWithdrawalsForUser(
    FirebaseFirestore firestore,
    String userId, {
    required int limit,
  }) {
    return firestore
        .collection('withdrawals')
        .where('driverId', isEqualTo: userId)
        .orderBy('createdAt', descending: true)
        .limit(limit)
        .snapshots()
        .map((snapshot) {
          return snapshot.docs
              .map((doc) {
                return WalletWithdrawalReadModel.fromMap(
                  withdrawalId: doc.id,
                  data: doc.data(),
                );
              })
              .toList(growable: false);
        });
  }

  Stream<List<WalletTransactionReadModel>> _watchRecentDepositsForUser(
    FirebaseFirestore firestore,
    String userId, {
    required int limit,
  }) {
    return firestore
        .collection('wallet_transactions')
        .where('userId', isEqualTo: userId)
        .where('type', isEqualTo: 'deposit')
        .orderBy('createdAt', descending: true)
        .limit(limit)
        .snapshots()
        .map((snapshot) {
          return snapshot.docs
              .map((doc) {
                return WalletTransactionReadModel.depositFromMap(
                  transactionId: doc.id,
                  data: doc.data(),
                );
              })
              .where((transaction) => transaction.isValid)
              .toList(growable: false);
        });
  }

  Stream<List<WalletTransactionReadModel>>
  _watchRecentReceivedWalletPaymentsForUser(
    FirebaseFirestore firestore,
    String userId, {
    required int limit,
  }) {
    return firestore
        .collection('wallet_transactions')
        .where('toUserId', isEqualTo: userId)
        .where('source', isEqualTo: 'driver_permanent_qr')
        .orderBy('createdAt', descending: true)
        .limit(limit)
        .snapshots()
        .map((snapshot) {
          return snapshot.docs
              .map((doc) {
                return WalletTransactionReadModel.qrPaymentReceivedFromMap(
                  transactionId: doc.id,
                  data: doc.data(),
                );
              })
              .where((transaction) => transaction.isValid)
              .toList(growable: false);
        });
  }

  Stream<List<WalletTransactionReadModel>>
  _watchRecentSentWalletPaymentsForUser(
    FirebaseFirestore firestore,
    String userId, {
    required int limit,
  }) {
    return firestore
        .collection('wallet_transactions')
        .where('fromUserId', isEqualTo: userId)
        .where('source', isEqualTo: 'driver_permanent_qr')
        .orderBy('createdAt', descending: true)
        .limit(limit)
        .snapshots()
        .map((snapshot) {
          return snapshot.docs
              .map((doc) {
                return WalletTransactionReadModel.qrPaymentSentFromMap(
                  transactionId: doc.id,
                  data: doc.data(),
                );
              })
              .where((transaction) => transaction.isValid)
              .toList(growable: false);
        });
  }

  Stream<List<WalletTransactionReadModel>> _watchRecentWalletWithdrawalsForUser(
    FirebaseFirestore firestore,
    String userId, {
    required int limit,
  }) {
    return firestore
        .collection('withdrawals')
        .where('driverId', isEqualTo: userId)
        .orderBy('createdAt', descending: true)
        .limit(limit)
        .snapshots()
        .map((snapshot) {
          return snapshot.docs
              .map((doc) {
                return WalletTransactionReadModel.withdrawalFromMap(
                  withdrawalId: doc.id,
                  data: doc.data(),
                );
              })
              .where((transaction) => transaction.isValid)
              .toList(growable: false);
        });
  }

  Future<List<_WalletTransactionCandidate>> _fetchDepositCandidates(
    FirebaseFirestore firestore,
    String userId, {
    required int limit,
    DocumentSnapshot<Map<String, dynamic>>? startAfter,
  }) {
    var query = firestore
        .collection('wallet_transactions')
        .where('userId', isEqualTo: userId)
        .where('type', isEqualTo: 'deposit')
        .orderBy('createdAt', descending: true)
        .limit(limit);
    if (startAfter != null) query = query.startAfterDocument(startAfter);
    return query.get().then((snapshot) {
      return snapshot.docs
          .map((doc) {
            final item = WalletTransactionReadModel.depositFromMap(
              transactionId: doc.id,
              data: doc.data(),
            );
            if (!item.isValid) return null;
            return _WalletTransactionCandidate(
              item: item,
              source: _WalletTransactionSource.deposit,
              snapshot: doc,
            );
          })
          .whereType<_WalletTransactionCandidate>()
          .toList(growable: false);
    });
  }

  Future<List<_WalletTransactionCandidate>> _fetchReceivedPaymentCandidates(
    FirebaseFirestore firestore,
    String userId, {
    required int limit,
    DocumentSnapshot<Map<String, dynamic>>? startAfter,
  }) {
    var query = firestore
        .collection('wallet_transactions')
        .where('toUserId', isEqualTo: userId)
        .where('source', isEqualTo: 'driver_permanent_qr')
        .orderBy('createdAt', descending: true)
        .limit(limit);
    if (startAfter != null) query = query.startAfterDocument(startAfter);
    return query.get().then((snapshot) {
      return snapshot.docs
          .map((doc) {
            final item = WalletTransactionReadModel.qrPaymentReceivedFromMap(
              transactionId: doc.id,
              data: doc.data(),
            );
            if (!item.isValid) return null;
            return _WalletTransactionCandidate(
              item: item,
              source: _WalletTransactionSource.receivedPayment,
              snapshot: doc,
            );
          })
          .whereType<_WalletTransactionCandidate>()
          .toList(growable: false);
    });
  }

  Future<List<_WalletTransactionCandidate>> _fetchSentPaymentCandidates(
    FirebaseFirestore firestore,
    String userId, {
    required int limit,
    DocumentSnapshot<Map<String, dynamic>>? startAfter,
  }) {
    var query = firestore
        .collection('wallet_transactions')
        .where('fromUserId', isEqualTo: userId)
        .where('source', isEqualTo: 'driver_permanent_qr')
        .orderBy('createdAt', descending: true)
        .limit(limit);
    if (startAfter != null) query = query.startAfterDocument(startAfter);
    return query.get().then((snapshot) {
      return snapshot.docs
          .map((doc) {
            final item = WalletTransactionReadModel.qrPaymentSentFromMap(
              transactionId: doc.id,
              data: doc.data(),
            );
            if (!item.isValid) return null;
            return _WalletTransactionCandidate(
              item: item,
              source: _WalletTransactionSource.sentPayment,
              snapshot: doc,
            );
          })
          .whereType<_WalletTransactionCandidate>()
          .toList(growable: false);
    });
  }

  Future<List<_WalletTransactionCandidate>> _fetchWithdrawalCandidates(
    FirebaseFirestore firestore,
    String userId, {
    required int limit,
    DocumentSnapshot<Map<String, dynamic>>? startAfter,
  }) {
    var query = firestore
        .collection('withdrawals')
        .where('driverId', isEqualTo: userId)
        .orderBy('createdAt', descending: true)
        .limit(limit);
    if (startAfter != null) query = query.startAfterDocument(startAfter);
    return query.get().then((snapshot) {
      return snapshot.docs
          .map((doc) {
            final item = WalletTransactionReadModel.withdrawalFromMap(
              withdrawalId: doc.id,
              data: doc.data(),
            );
            if (!item.isValid) return null;
            return _WalletTransactionCandidate(
              item: item,
              source: _WalletTransactionSource.withdrawal,
              snapshot: doc,
            );
          })
          .whereType<_WalletTransactionCandidate>()
          .toList(growable: false);
    });
  }
}

class _DriverWalletSource<T> {
  const _DriverWalletSource({
    required this.value,
    required this.isFromCache,
    required this.hasPendingWrites,
  });

  final T value;
  final bool isFromCache;
  final bool hasPendingWrites;
}

class _DriverReceivedPayments {
  const _DriverReceivedPayments({
    required this.transactions,
    required this.receipts,
  });

  final List<WalletTransactionReadModel> transactions;
  final List<QrPaymentReadModel> receipts;
}

class _DriverWithdrawals {
  const _DriverWithdrawals({
    required this.transactions,
    required this.withdrawals,
  });

  final List<WalletTransactionReadModel> transactions;
  final List<WalletWithdrawalReadModel> withdrawals;
}

class QrPaymentReadModel {
  const QrPaymentReadModel({
    required this.txId,
    required this.fromUserId,
    required this.fromUserName,
    required this.amountNaira,
    required this.paidAmountNaira,
    required this.createdAt,
  });

  final String txId;
  final String? fromUserId;
  final String? fromUserName;
  final int amountNaira;
  final int paidAmountNaira;
  final DateTime? createdAt;

  QrPaymentReadModel copyWith({
    String? fromUserId,
    String? fromUserName,
    int? amountNaira,
    int? paidAmountNaira,
    DateTime? createdAt,
  }) {
    return QrPaymentReadModel(
      txId: txId,
      fromUserId: fromUserId ?? this.fromUserId,
      fromUserName: fromUserName ?? this.fromUserName,
      amountNaira: amountNaira ?? this.amountNaira,
      paidAmountNaira: paidAmountNaira ?? this.paidAmountNaira,
      createdAt: createdAt ?? this.createdAt,
    );
  }

  static QrPaymentReadModel? fromMap({
    required String txId,
    required Map<String, Object?> data,
  }) {
    final amount = _readWholeNaira(data['driverAmount'] ?? data['amount']);
    final paidAmount = _readWholeNaira(data['amount']);
    if (amount <= 0 || paidAmount <= 0) return null;
    return QrPaymentReadModel(
      txId: txId,
      fromUserId: _readString(data['fromUserId']),
      fromUserName: _readString(data['fromUserName']),
      amountNaira: amount,
      paidAmountNaira: paidAmount,
      createdAt: _readDateTime(data['createdAt']),
    );
  }
}

List<DriverWalletTransactionReadModel> _walletTransactionsToDriverTransactions(
  List<WalletTransactionReadModel> transactions,
) {
  final driverTransactions = <DriverWalletTransactionReadModel>[];
  for (final transaction in transactions) {
    switch (transaction.kind) {
      case WalletTransactionKind.qrPaymentReceived:
        driverTransactions.add(
          DriverWalletTransactionReadModel(
            transactionId: transaction.transactionId,
            type: DriverWalletTransactionType.paymentReceived,
            direction: DriverWalletTransactionDirection.credit,
            amountNaira: transaction.amountNaira,
            paidAmountNaira: transaction.grossAmountNaira,
            createdAt: transaction.createdAt,
            payerName: transaction.counterpartyName,
          ),
        );
        break;
      case WalletTransactionKind.withdrawal:
        driverTransactions.add(
          DriverWalletTransactionReadModel(
            transactionId: transaction.transactionId,
            type: DriverWalletTransactionType.withdrawal,
            direction: DriverWalletTransactionDirection.debit,
            amountNaira: transaction.amountNaira,
            createdAt: transaction.createdAt,
            bankName: transaction.bankName,
            accountNumberLast4: transaction.accountNumberLast4,
            status: transaction.status,
          ),
        );
        break;
      case WalletTransactionKind.deposit:
      case WalletTransactionKind.qrPaymentSent:
        break;
    }
  }
  return List<DriverWalletTransactionReadModel>.unmodifiable(
    driverTransactions,
  );
}

int _compareWalletTransactions(
  WalletTransactionReadModel left,
  WalletTransactionReadModel right,
) {
  final leftTime = left.createdAt;
  final rightTime = right.createdAt;
  if (leftTime == null && rightTime == null) {
    return right.transactionId.compareTo(left.transactionId);
  }
  if (leftTime == null) return 1;
  if (rightTime == null) return -1;
  final timeCompare = rightTime.compareTo(leftTime);
  if (timeCompare != 0) return timeCompare;
  return right.transactionId.compareTo(left.transactionId);
}

List<WalletTransactionReadModel> mergeWalletTransactions(
  Iterable<WalletTransactionReadModel> transactions, {
  int limit = 6,
}) {
  final byId = <String, WalletTransactionReadModel>{};
  for (final transaction in transactions) {
    if (transaction.isValid) byId[transaction.transactionId] = transaction;
  }
  final merged = byId.values.toList()..sort(_compareWalletTransactions);
  return List<WalletTransactionReadModel>.unmodifiable(
    merged.take(limit.clamp(0, 50).toInt()),
  );
}

enum _WalletTransactionSource {
  deposit,
  sentPayment,
  receivedPayment,
  withdrawal,
}

class _WalletTransactionCandidate {
  const _WalletTransactionCandidate({
    required this.item,
    required this.source,
    required this.snapshot,
  });

  final WalletTransactionReadModel item;
  final _WalletTransactionSource source;
  final DocumentSnapshot<Map<String, dynamic>> snapshot;
}

class _WalletTransactionPageToken {
  const _WalletTransactionPageToken({
    this.depositCursor,
    this.sentPaymentCursor,
    this.receivedPaymentCursor,
    this.withdrawalCursor,
  });

  final DocumentSnapshot<Map<String, dynamic>>? depositCursor;
  final DocumentSnapshot<Map<String, dynamic>>? sentPaymentCursor;
  final DocumentSnapshot<Map<String, dynamic>>? receivedPaymentCursor;
  final DocumentSnapshot<Map<String, dynamic>>? withdrawalCursor;
}

class _DriverActivityPageToken {
  const _DriverActivityPageToken(this.cursor);

  final DocumentSnapshot<Map<String, dynamic>> cursor;
}

DriverWalletActivityReadModel _driverActivityFromDocuments(
  Iterable<QueryDocumentSnapshot<Map<String, dynamic>>> documents,
) {
  final transactions = <WalletTransactionReadModel>[];
  final receipts = <QrPaymentReadModel>[];
  final withdrawals = <WalletWithdrawalReadModel>[];

  for (final document in documents) {
    final data = document.data();
    final type = _readString(data['type']);
    final source = _readString(data['source']);
    WalletTransactionReadModel? transaction;
    if (type == 'deposit') {
      transaction = WalletTransactionReadModel.depositFromMap(
        transactionId: document.id,
        data: data,
      );
    } else if (type == 'withdrawal' ||
        data['recordType'] == 'withdrawal_activity_projection') {
      final withdrawalId =
          _readString(data['withdrawalId']) ??
          _readString(data['sourceId']) ??
          document.id;
      final withdrawal = WalletWithdrawalReadModel.fromMap(
        withdrawalId: withdrawalId,
        data: data,
      );
      transaction = WalletTransactionReadModel.withdrawalFromMap(
        withdrawalId: withdrawalId,
        data: data,
      );
      if (transaction.isValid) withdrawals.add(withdrawal);
    } else if (type == 'permanent_qr_payment' ||
        source == 'driver_permanent_qr') {
      transaction = WalletTransactionReadModel.qrPaymentReceivedFromMap(
        transactionId: document.id,
        data: data,
      );
      final receipt = QrPaymentReadModel.fromMap(txId: document.id, data: data);
      if (receipt != null) receipts.add(receipt);
    }
    if (transaction?.isValid == true) transactions.add(transaction!);
  }

  return DriverWalletActivityReadModel(
    transactions: List.unmodifiable(transactions),
    receipts: List.unmodifiable(receipts),
    withdrawals: List.unmodifiable(withdrawals),
  );
}

String _readCurrency(Object? value) {
  final normalized = value?.toString().trim().toUpperCase();
  return normalized == null || normalized.isEmpty
      ? kWalletCurrencyNgn
      : normalized;
}

int? _readExactKobo(Object? value) {
  if (value is int && value >= 0 && value <= 9007199254740991) return value;
  return null;
}

int _readWholeNaira(Object? value) => _parseWholeNaira(value) ?? 0;

int? _parseWholeNaira(Object? value) {
  if (value is int) return value;
  if (value is num && value.isFinite) return value.truncate();
  return int.tryParse(value?.toString().trim() ?? '');
}

String? _readString(Object? value) {
  final normalized = value?.toString().trim();
  return normalized == null || normalized.isEmpty ? null : normalized;
}

DateTime? _readDateTime(Object? value) {
  return switch (value) {
    Timestamp timestamp => timestamp.toDate(),
    DateTime dateTime => dateTime,
    _ => null,
  };
}
