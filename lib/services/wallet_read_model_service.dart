import 'package:cloud_firestore/cloud_firestore.dart';
import 'package:firebase_auth/firebase_auth.dart';

const String kWalletCurrencyNgn = 'NGN';

enum WalletReadModelState { unavailable, signedOut, ready }

class WalletBalanceReadModel {
  const WalletBalanceReadModel({
    required this.state,
    required this.userId,
    required this.exists,
    required this.currency,
    required this.availableBalanceNaira,
    required this.pendingBalanceNaira,
    required this.pendingWithdrawalBalanceNaira,
    required this.totalDepositedNaira,
    required this.totalDepositFeesNaira,
    required this.totalSpentNaira,
    required this.totalWithdrawnNaira,
  });

  factory WalletBalanceReadModel.unavailable() {
    return const WalletBalanceReadModel(
      state: WalletReadModelState.unavailable,
      userId: null,
      exists: false,
      currency: kWalletCurrencyNgn,
      availableBalanceNaira: 0,
      pendingBalanceNaira: 0,
      pendingWithdrawalBalanceNaira: 0,
      totalDepositedNaira: 0,
      totalDepositFeesNaira: 0,
      totalSpentNaira: 0,
      totalWithdrawnNaira: 0,
    );
  }

  factory WalletBalanceReadModel.signedOut() {
    return const WalletBalanceReadModel(
      state: WalletReadModelState.signedOut,
      userId: null,
      exists: false,
      currency: kWalletCurrencyNgn,
      availableBalanceNaira: 0,
      pendingBalanceNaira: 0,
      pendingWithdrawalBalanceNaira: 0,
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
  }) {
    return WalletBalanceReadModel(
      state: WalletReadModelState.ready,
      userId: userId,
      exists: exists,
      currency: _readCurrency(data?['currency']),
      availableBalanceNaira: _readWholeNaira(data?['availableBalance']),
      pendingBalanceNaira: _readWholeNaira(data?['pendingBalance']),
      pendingWithdrawalBalanceNaira: _readWholeNaira(
        data?['pendingWithdrawalBalance'],
      ),
      totalDepositedNaira: _readWholeNaira(data?['totalDeposited']),
      totalDepositFeesNaira: _readWholeNaira(data?['totalDepositFees']),
      totalSpentNaira: _readWholeNaira(data?['totalSpent']),
      totalWithdrawnNaira: _readWholeNaira(data?['totalWithdrawn']),
    );
  }

  final WalletReadModelState state;
  final String? userId;
  final bool exists;
  final String currency;
  final int availableBalanceNaira;
  final int pendingBalanceNaira;
  final int pendingWithdrawalBalanceNaira;
  final int totalDepositedNaira;
  final int totalDepositFeesNaira;
  final int totalSpentNaira;
  final int totalWithdrawnNaira;

  int get availableBalanceKobo => availableBalanceNaira * 100;
  int get pendingWithdrawalBalanceKobo => pendingWithdrawalBalanceNaira * 100;
}

class WalletWithdrawalReadModel {
  const WalletWithdrawalReadModel({
    required this.withdrawalId,
    required this.amountNaira,
    required this.currency,
    required this.status,
    required this.bankName,
    required this.accountNumberLast4,
    required this.createdAt,
  });

  factory WalletWithdrawalReadModel.fromMap({
    required String withdrawalId,
    required Map<String, Object?> data,
  }) {
    return WalletWithdrawalReadModel(
      withdrawalId: withdrawalId,
      amountNaira: _readWholeNaira(data['amount']),
      currency: _readCurrency(data['currency']),
      status: (data['status'] ?? 'processing').toString(),
      bankName: _readString(data['bankName']),
      accountNumberLast4: _readString(data['accountNumberLast4']),
      createdAt: data['createdAt'],
    );
  }

  final String withdrawalId;
  final int amountNaira;
  final String currency;
  final String status;
  final String? bankName;
  final String? accountNumberLast4;
  final Object? createdAt;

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

class WalletReadModelService {
  WalletReadModelService({FirebaseAuth? auth, FirebaseFirestore? firestore})
    : _auth = auth,
      _firestore = firestore;

  final FirebaseAuth? _auth;
  final FirebaseFirestore? _firestore;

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

      return firestore.collection('wallets').doc(user.uid).snapshots().map((
        snapshot,
      ) {
        return WalletBalanceReadModel.fromMap(
          userId: user.uid,
          exists: snapshot.exists,
          data: snapshot.data(),
        );
      });
    });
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

      return firestore
          .collection('wallet_transactions')
          .where('toUserId', isEqualTo: user.uid)
          .where('source', isEqualTo: 'driver_permanent_qr')
          .orderBy('createdAt', descending: true)
          .limit(limit)
          .snapshots()
          .map((snapshot) {
            return snapshot.docs
                .map(
                  (doc) => QrPaymentReadModel.fromMap(
                    txId: doc.id,
                    data: doc.data(),
                  ),
                )
                .whereType<QrPaymentReadModel>()
                .toList(growable: false);
          });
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

      return firestore
          .collection('withdrawals')
          .where('driverId', isEqualTo: user.uid)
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
}

class QrPaymentReadModel {
  const QrPaymentReadModel({
    required this.txId,
    required this.fromUserId,
    required this.amountNaira,
  });

  final String txId;
  final String? fromUserId;
  final int amountNaira;

  static QrPaymentReadModel? fromMap({
    required String txId,
    required Map<String, Object?> data,
  }) {
    final amount = _readWholeNaira(data['driverAmount'] ?? data['amount']);
    if (amount <= 0) return null;
    return QrPaymentReadModel(
      txId: txId,
      fromUserId: _readString(data['fromUserId']),
      amountNaira: amount,
    );
  }
}

String _readCurrency(Object? value) {
  final normalized = value?.toString().trim().toUpperCase();
  return normalized == null || normalized.isEmpty
      ? kWalletCurrencyNgn
      : normalized;
}

int _readWholeNaira(Object? value) {
  if (value is int) return value;
  if (value is num && value.isFinite) return value.truncate();

  final parsed = int.tryParse(value?.toString().trim() ?? '');
  if (parsed == null) return 0;
  return parsed;
}

String? _readString(Object? value) {
  final normalized = value?.toString().trim();
  return normalized == null || normalized.isEmpty ? null : normalized;
}
