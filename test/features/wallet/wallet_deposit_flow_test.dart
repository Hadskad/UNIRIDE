import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:uniride/features/wallet/wallet_deposit_flow.dart';
import 'package:uniride/services/wallet_deposit_service.dart';

class _PhoneDriverDepositService extends WalletDepositService {
  _PhoneDriverDepositService() : super(apiBaseUri: null);

  final calls = <({int amount, String? receiptEmail})>[];

  @override
  bool get requiresReceiptEmail => true;

  @override
  Future<WalletDepositCheckout> initiateDeposit({
    required int amountNaira,
    String? receiptEmail,
  }) async {
    calls.add((amount: amountNaira, receiptEmail: receiptEmail));
    return WalletDepositCheckout(
      txRef: 'UNIRIDE_DEP_driver_1_test',
      paymentLink: Uri.parse('https://checkout.flutterwave.com/phone-driver'),
    );
  }
}

void main() {
  testWidgets('starts checkout from the deposit amount dialog', (tester) async {
    final initiatedAmounts = <int>[];
    final launchedUris = <Uri>[];
    final checkoutCompleter = Completer<WalletDepositCheckout>();

    await tester.pumpWidget(
      MaterialApp(
        home: Builder(
          builder: (context) {
            return Scaffold(
              body: Center(
                child: TextButton(
                  onPressed: () => startWalletDepositFlow(
                    context,
                    initiateDeposit: (amountNaira) async {
                      initiatedAmounts.add(amountNaira);
                      return checkoutCompleter.future;
                    },
                    launcher: (uri) async {
                      launchedUris.add(uri);
                      return true;
                    },
                  ),
                  child: const Text('Top Up'),
                ),
              ),
            );
          },
        ),
      ),
    );

    await tester.tap(find.text('Top Up'));
    await tester.pumpAndSettle();

    await tester.enterText(find.byType(TextField), '1500');
    await tester.tap(find.text('Next'));
    await tester.pump();

    expect(find.text('Creating payment checkout...'), findsOneWidget);
    expect(
      find.byKey(const ValueKey('wallet-deposit-status-banner')),
      findsOneWidget,
    );
    expect(find.text('Creating secure checkout'), findsOneWidget);

    checkoutCompleter.complete(
      WalletDepositCheckout(
        txRef: 'UNIRIDE_DEP_student_1_test',
        paymentLink: Uri.parse(
          'https://checkout.flutterwave.com/v3/hosted/pay/test',
        ),
      ),
    );
    await tester.pumpAndSettle();

    expect(initiatedAmounts, [1500]);
    expect(launchedUris, [
      Uri.parse('https://checkout.flutterwave.com/v3/hosted/pay/test'),
    ]);
    expect(
      find.text('Deposit pending. Complete payment in your browser.'),
      findsOneWidget,
    );
  });

  testWidgets('shows checkout creation failures cleanly', (tester) async {
    await tester.pumpWidget(
      MaterialApp(
        home: Builder(
          builder: (context) {
            return Scaffold(
              body: Center(
                child: TextButton(
                  onPressed: () => startWalletDepositFlow(
                    context,
                    initiateDeposit: (_) async {
                      throw const WalletDepositServiceException(
                        'Unable to start wallet deposit.',
                      );
                    },
                    launcher: (_) async => true,
                  ),
                  child: const Text('Top Up'),
                ),
              ),
            );
          },
        ),
      ),
    );

    await tester.tap(find.text('Top Up'));
    await tester.pumpAndSettle();

    await tester.enterText(find.byType(TextField), '1500');
    await tester.tap(find.text('Next'));
    await tester.pumpAndSettle();

    expect(find.text('Unable to start wallet deposit.'), findsOneWidget);
  });

  testWidgets('phone-password Drivers provide a separate receipt email', (
    tester,
  ) async {
    final service = _PhoneDriverDepositService();
    await tester.pumpWidget(
      MaterialApp(
        home: Builder(
          builder: (context) => Scaffold(
            body: TextButton(
              onPressed: () => startWalletDepositFlow(
                context,
                service: service,
                launcher: (_) async => true,
              ),
              child: const Text('Top Up'),
            ),
          ),
        ),
      ),
    );

    await tester.tap(find.text('Top Up'));
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextField), '1500');
    await tester.tap(find.text('Next'));
    await tester.pumpAndSettle();

    expect(find.text('Payment receipt email'), findsOneWidget);
    expect(
      find.byKey(const ValueKey('wallet-deposit-email-dialog')),
      findsOneWidget,
    );
    await tester.enterText(find.byType(TextFormField), 'driver@example.com');
    await tester.tap(find.text('Continue'));
    await tester.pumpAndSettle();

    expect(service.calls, [(amount: 1500, receiptEmail: 'driver@example.com')]);
    expect(
      find.text('Deposit pending. Complete payment in your browser.'),
      findsOneWidget,
    );
  });

  testWidgets('phone-password accounts may continue without a receipt email', (
    tester,
  ) async {
    final service = _PhoneDriverDepositService();
    await tester.pumpWidget(
      MaterialApp(
        home: Builder(
          builder: (context) => Scaffold(
            body: TextButton(
              onPressed: () => startWalletDepositFlow(
                context,
                service: service,
                launcher: (_) async => true,
              ),
              child: const Text('Top Up'),
            ),
          ),
        ),
      ),
    );

    await tester.tap(find.text('Top Up'));
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextField), '1500');
    await tester.tap(find.text('Next'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Continue without email'));
    await tester.pumpAndSettle();

    expect(service.calls, [(amount: 1500, receiptEmail: null)]);
  });
}
