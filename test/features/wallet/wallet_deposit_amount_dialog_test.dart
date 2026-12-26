import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:uniride/features/wallet/wallet_deposit_commission.dart';
import 'package:uniride/features/wallet/widgets/wallet_deposit_amount_dialog.dart';

void main() {
  test('calculates wallet deposit preview with full wallet credit', () {
    expect(calculateWalletDepositFeeBreakdown(155).commissionAmountNaira, 0);
    expect(calculateWalletDepositFeeBreakdown(155).creditedAmountNaira, 155);
    expect(calculateWalletDepositFeeBreakdown(999).commissionAmountNaira, 0);
    expect(calculateWalletDepositFeeBreakdown(999).creditedAmountNaira, 999);
  });

  testWidgets('shows the wallet deposit amount dialog', (tester) async {
    await tester.pumpWidget(
      MaterialApp(
        home: Builder(
          builder: (context) {
            return Scaffold(
              body: Center(
                child: TextButton(
                  onPressed: () => showWalletDepositAmountDialog(context),
                  child: const Text('Open'),
                ),
              ),
            );
          },
        ),
      ),
    );

    await tester.tap(find.text('Open'));
    await tester.pumpAndSettle();

    expect(find.text('Enter Amount'), findsOneWidget);
    expect(find.text('Enter the amount you want to deposit.'), findsOneWidget);
    expect(find.text('Amount'), findsOneWidget);
    expect(
      find.text(
        "If you can't find Indulge MFB bank, search for Nuvion MFB instead, during the payment process.",
      ),
      findsOneWidget,
    );
    expect(find.text('Next'), findsOneWidget);
    expect(
      find.byKey(const ValueKey('wallet-deposit-amount-dialog')),
      findsOneWidget,
    );
  });

  testWidgets('amount dialog is overflow-free with enlarged text', (
    tester,
  ) async {
    await tester.binding.setSurfaceSize(const Size(320, 568));
    addTearDown(() => tester.binding.setSurfaceSize(null));

    await tester.pumpWidget(
      MaterialApp(
        builder: (context, child) => MediaQuery(
          data: MediaQuery.of(
            context,
          ).copyWith(textScaler: const TextScaler.linear(1.5)),
          child: child!,
        ),
        home: Builder(
          builder: (context) => Scaffold(
            body: TextButton(
              onPressed: () => showWalletDepositAmountDialog(context),
              child: const Text('Open'),
            ),
          ),
        ),
      ),
    );

    await tester.tap(find.text('Open'));
    await tester.pumpAndSettle();

    expect(
      find.byKey(const ValueKey('wallet-deposit-amount-dialog')),
      findsOneWidget,
    );
    expect(tester.takeException(), isNull);
  });

  testWidgets('validates amount before closing from Next', (tester) async {
    int? selectedAmount;

    await tester.pumpWidget(
      MaterialApp(
        home: Builder(
          builder: (context) {
            return Scaffold(
              body: Center(
                child: TextButton(
                  onPressed: () async {
                    selectedAmount = await showWalletDepositAmountDialog(
                      context,
                      minAmountNaira: 100,
                      maxAmountNaira: 20000,
                    );
                  },
                  child: const Text('Open'),
                ),
              ),
            );
          },
        ),
      ),
    );

    await tester.tap(find.text('Open'));
    await tester.pumpAndSettle();

    await tester.enterText(find.byType(TextField), '50');
    await tester.tap(find.text('Next'));
    await tester.pumpAndSettle();

    expect(find.text('Minimum deposit is \u20A6100.'), findsOneWidget);
    expect(find.text('Enter Amount'), findsOneWidget);
    expect(selectedAmount, isNull);

    await tester.enterText(find.byType(TextField), '1000');
    await tester.pumpAndSettle();

    expect(find.text('Wallet credit: \u20A61,000'), findsOneWidget);
    expect(find.text('Service fee: \u20A6100'), findsNothing);

    await tester.tap(find.text('Next'));
    await tester.pumpAndSettle();

    expect(selectedAmount, 1000);
    expect(find.text('Enter Amount'), findsNothing);
  });
}
