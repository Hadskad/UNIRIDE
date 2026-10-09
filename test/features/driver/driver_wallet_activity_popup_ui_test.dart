import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:uniride/features/rider/widgets/driver_wallet_activity_popup.dart';
import 'package:uniride/services/wallet_read_model_service.dart';

void main() {
  testWidgets('payment popup matches the confirmation summary and rows', (
    tester,
  ) async {
    final items = ValueNotifier<List<WalletTransactionReadModel>>([
      _payment('tx_1', 'Musa', 200, const Duration(seconds: 10)),
      _payment('tx_2', 'Aisha', 150, const Duration(seconds: 25)),
      _payment('tx_3', 'New', 50, Duration.zero),
    ]);
    addTearDown(items.dispose);

    await tester.pumpWidget(_PopupHarness(items: items));

    expect(find.text('3 Payments Received'), findsOneWidget);
    expect(find.text('₦400 total'), findsOneWidget);
    expect(find.text('Successful'), findsOneWidget);
    expect(find.text('Musa'), findsOneWidget);
    expect(find.text('Aisha'), findsOneWidget);
    expect(find.text('New'), findsOneWidget);
    expect(find.text('+₦200'), findsOneWidget);
    expect(find.text('+₦150'), findsOneWidget);
    expect(find.text('+₦50'), findsOneWidget);
    expect(find.widgetWithText(TextButton, 'OK'), findsOneWidget);
    expect(tester.takeException(), isNull);
  });

  testWidgets(
    'payment popup remains usable on a narrow high-text-scale screen',
    (tester) async {
      tester.view.physicalSize = const Size(320, 520);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      final items = ValueNotifier<List<WalletTransactionReadModel>>(
        List.generate(
          12,
          (index) => _payment(
            'tx_$index',
            'A driver name that is intentionally very long $index',
            100000 + index,
            Duration(minutes: index),
          ),
        ),
      );
      addTearDown(items.dispose);

      await tester.pumpWidget(
        MediaQuery(
          data: const MediaQueryData(textScaler: TextScaler.linear(1.6)),
          child: _PopupHarness(items: items),
        ),
      );

      expect(
        find.byKey(const ValueKey('driver-wallet-activity-popup')),
        findsOneWidget,
      );
      expect(
        find.byKey(const ValueKey('driver-wallet-activity-confirm')),
        findsOneWidget,
      );
      expect(tester.takeException(), isNull);
    },
  );
}

class _PopupHarness extends StatelessWidget {
  const _PopupHarness({required this.items});

  final ValueNotifier<List<WalletTransactionReadModel>> items;

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      home: Scaffold(
        body: Center(
          child: DriverWalletActivityPopup(
            itemsListenable: items,
            isServerConfirmed: true,
            onConfirm: () {},
          ),
        ),
      ),
    );
  }
}

WalletTransactionReadModel _payment(
  String id,
  String name,
  int amount,
  Duration age,
) => WalletTransactionReadModel(
  transactionId: id,
  kind: WalletTransactionKind.qrPaymentReceived,
  direction: WalletTransactionDirection.credit,
  amountNaira: amount,
  currency: 'NGN',
  status: 'successful',
  createdAt: DateTime.now().subtract(age),
  counterpartyName: name,
);
