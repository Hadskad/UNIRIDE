import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:uniride/features/wallet/widgets/wallet_deposit_amount_dialog.dart';

void main() {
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
    expect(find.text('Next'), findsOneWidget);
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
    await tester.tap(find.text('Next'));
    await tester.pumpAndSettle();

    expect(selectedAmount, 1000);
    expect(find.text('Enter Amount'), findsNothing);
  });
}
