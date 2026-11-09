import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:provider/provider.dart';
import 'package:uniride/features/wallet/student_wallet_screen.dart';
import 'package:uniride/features/wallet/widgets/funding_method_selection_sheet.dart';
import 'package:uniride/services/wallet_read_model_service.dart';

void main() {
  testWidgets('renders both funding choices from the design', (tester) async {
    await _pumpLauncher(tester);

    await tester.tap(find.text('Open'));
    await tester.pumpAndSettle();

    expect(
      find.byKey(const ValueKey('funding-method-selection-sheet')),
      findsOneWidget,
    );
    expect(find.text('Choose funding method'), findsOneWidget);
    expect(find.text('One Time Bank Transfer'), findsOneWidget);
    expect(find.text('Permanent Funding Account'), findsOneWidget);
    expect(find.text('Fastest after setup'), findsOneWidget);
    expect(
      find.byKey(const ValueKey('close-funding-method-selection')),
      findsNothing,
    );
    expect(tester.takeException(), isNull);
  });

  testWidgets('student Top Up opens the selector before funding', (
    tester,
  ) async {
    await tester.pumpWidget(
      Provider<WalletReadModelService>.value(
        value: _FakeWalletReadModelService(),
        child: const MaterialApp(
          home: StudentWalletScreen(showBottomNavigationBar: false),
        ),
      ),
    );
    await tester.pumpAndSettle();

    await tester.tap(find.text('Top Up'));
    await tester.pumpAndSettle();

    expect(
      find.byKey(const ValueKey('funding-method-selection-sheet')),
      findsOneWidget,
    );
    expect(find.text('One Time Bank Transfer'), findsOneWidget);
  });

  testWidgets('returns one-time bank transfer and dismisses the sheet', (
    tester,
  ) async {
    FundingMethodSelection? selection;
    await _pumpLauncher(tester, onSelection: (value) => selection = value);

    await tester.tap(find.text('Open'));
    await tester.pumpAndSettle();
    await tester.tap(
      find.byKey(const ValueKey('one-time-bank-transfer-option')),
    );
    await tester.pumpAndSettle();

    expect(selection, FundingMethodSelection.oneTimeBankTransfer);
    expect(
      find.byKey(const ValueKey('funding-method-selection-sheet')),
      findsNothing,
    );
  });

  testWidgets('permanent funding account is intentionally a no-op', (
    tester,
  ) async {
    FundingMethodSelection? selection;
    await _pumpLauncher(tester, onSelection: (value) => selection = value);

    await tester.tap(find.text('Open'));
    await tester.pumpAndSettle();
    await tester.tap(
      find.byKey(const ValueKey('permanent-funding-account-option')),
    );
    await tester.pumpAndSettle();

    expect(selection, isNull);
    expect(
      find.byKey(const ValueKey('funding-method-selection-sheet')),
      findsOneWidget,
    );
  });

  testWidgets('remains usable on a narrow viewport', (tester) async {
    tester.view.physicalSize = const Size(320, 640);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);

    await _pumpLauncher(tester);
    await tester.tap(find.text('Open'));
    await tester.pumpAndSettle();

    expect(find.text('Choose funding method'), findsOneWidget);
    final title = tester.widget<Text>(find.text('Choose funding method'));
    expect(title.maxLines, 1);
    expect(tester.takeException(), isNull);
  });
}

Future<void> _pumpLauncher(
  WidgetTester tester, {
  ValueChanged<FundingMethodSelection?>? onSelection,
}) {
  return tester.pumpWidget(
    MaterialApp(
      home: Scaffold(
        body: Builder(
          builder: (context) => TextButton(
            onPressed: () async {
              final selection = await showFundingMethodSelectionSheet(context);
              onSelection?.call(selection);
            },
            child: const Text('Open'),
          ),
        ),
      ),
    ),
  );
}

class _FakeWalletReadModelService extends WalletReadModelService {
  @override
  Stream<WalletBalanceReadModel> watchCurrentUserWallet() {
    return Stream.value(
      WalletBalanceReadModel.fromMap(
        userId: 'student_123',
        exists: true,
        data: const {'currency': 'NGN', 'availableBalance': 5250},
      ),
    );
  }

  @override
  Stream<List<WalletTransactionReadModel>> watchRecentWalletTransactions({
    required WalletTransactionAudience audience,
    int limit = 6,
  }) {
    return Stream.value(const []);
  }
}
