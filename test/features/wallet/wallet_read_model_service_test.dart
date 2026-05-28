import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:provider/provider.dart';
import 'package:uniride/features/wallet/rider_wallet_screen.dart';
import 'package:uniride/services/wallet_read_model_service.dart';

class _FakeWalletReadModelService extends WalletReadModelService {
  _FakeWalletReadModelService(this.walletStream) : super();

  final Stream<WalletBalanceReadModel> walletStream;

  @override
  Stream<WalletBalanceReadModel> watchCurrentUserWallet() => walletStream;
}

void main() {
  test('WalletBalanceReadModel parses backend wallet money fields as NGN', () {
    final wallet = WalletBalanceReadModel.fromMap(
      userId: 'user_123',
      exists: true,
      data: const {
        'currency': 'NGN',
        'availableBalance': 1500,
        'pendingBalance': 200,
        'totalDeposited': 3000,
        'totalSpent': 1000,
        'totalWithdrawn': 500,
      },
    );

    expect(wallet.state, WalletReadModelState.ready);
    expect(wallet.userId, 'user_123');
    expect(wallet.availableBalanceNaira, 1500);
    expect(wallet.availableBalanceKobo, 150000);
    expect(wallet.pendingBalanceNaira, 200);
    expect(wallet.totalDepositedNaira, 3000);
    expect(wallet.totalSpentNaira, 1000);
    expect(wallet.totalWithdrawnNaira, 500);
  });

  testWidgets('RiderWalletContent renders the backend available balance only', (
    tester,
  ) async {
    final walletController = StreamController<WalletBalanceReadModel>();
    addTearDown(walletController.close);

    await tester.pumpWidget(
      Provider<WalletReadModelService>.value(
        value: _FakeWalletReadModelService(walletController.stream),
        child: const MaterialApp(home: Scaffold(body: RiderWalletContent())),
      ),
    );

    walletController.add(
      WalletBalanceReadModel.fromMap(
        userId: 'rider_123',
        exists: true,
        data: const {
          'currency': 'NGN',
          'availableBalance': 2750,
          'pendingBalance': 999,
        },
      ),
    );
    await tester.pump();

    expect(_richTextWithPlainText('\u20A62,750.00'), findsOneWidget);
    expect(_richTextWithPlainText('\u20A6999.00'), findsNothing);
    expect(find.text('No wallet transactions yet.'), findsOneWidget);
  });
}

Finder _richTextWithPlainText(String text) {
  return find.byWidgetPredicate(
    (widget) => widget is RichText && widget.text.toPlainText() == text,
  );
}
