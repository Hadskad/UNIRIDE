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
  final int totalDepositedNaira;
  final int totalDepositFeesNaira;
  final int totalSpentNaira;
  final int totalWithdrawnNaira;

  int get availableBalanceKobo => availableBalanceNaira * 100;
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
