import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:provider/provider.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:uniride/features/wallet/wallet_funding_flow.dart';
import 'package:uniride/services/connectivity_service.dart';
import 'package:uniride/services/local_storage.dart';
import 'package:uniride/services/wallet_funding_service.dart';

void main() {
  testWidgets('funding flow validates the whole-naira limits', (tester) async {
    final harness = await _harness();
    addTearDown(harness.dispose);
    await tester.pumpWidget(harness.widget);
    await tester.pumpAndSettle();

    expect(find.text('How much do you want to add?'), findsOneWidget);
    await tester.enterText(find.byType(TextFormField), '100');
    await tester.tap(find.text('Get bank details'));
    await tester.pump();

    expect(find.text('Enter an amount from ₦110 to ₦20,000.'), findsOneWidget);
  });

  testWidgets('saved one-time bank instructions remain visible on reopen', (
    tester,
  ) async {
    final expiresAt = DateTime.now().toUtc().add(const Duration(minutes: 30));
    final harness = await _harness(
      initialValues: {
        'wallet.funding.active:student_1':
            '{"intentId":"fund_123","depositId":"deposit_123",'
            '"clientRequestId":"request_123","status":"AWAITING_PAYMENT",'
            '"initiationState":"COMPLETE","requestedAmount":1500,'
            '"payableAmount":1500,"currency":"NGN",'
            '"expiresAt":"${expiresAt.toIso8601String()}",'
            '"paymentInstructions":{"bankName":"Wema Bank",'
            '"accountNumber":"1234567890"}}',
      },
    );
    addTearDown(harness.dispose);
    await tester.pumpWidget(harness.widget);
    await tester.pump();

    expect(find.text('Transfer to this account'), findsOneWidget);
    expect(find.text('Wema Bank'), findsOneWidget);
    expect(find.text('1234567890'), findsOneWidget);
    expect(find.text('₦1,500'), findsOneWidget);
  });

  testWidgets(
    'fee-adjusted transfer total remains usable and explains wallet credit',
    (tester) async {
      final expiresAt = DateTime.now().toUtc().add(const Duration(minutes: 30));
      final harness = await _harness(
        initialValues: {
          'wallet.funding.active:student_1':
              '{"intentId":"fund_123","depositId":"deposit_123",'
              '"clientRequestId":"request_123","status":"AWAITING_PAYMENT",'
              '"initiationState":"COMPLETE","requestedAmount":1500,'
              '"payableAmount":1550,"currency":"NGN",'
              '"expiresAt":"${expiresAt.toIso8601String()}",'
              '"paymentInstructions":{"bankName":"Wema Bank",'
              '"accountNumber":"1234567890"}}',
        },
      );
      addTearDown(harness.dispose);
      await tester.pumpWidget(harness.widget);
      await tester.pump();

      expect(find.text('Transfer to this account'), findsOneWidget);
      expect(find.text('Exact amount'), findsOneWidget);
      expect(find.text('₦1,550'), findsOneWidget);
      expect(find.text('Wallet top-up'), findsOneWidget);
      expect(find.text('₦1,500'), findsWidgets);
      expect(
        find.text(
          'Send one transfer of the exact amount shown. Your wallet top-up is '
          '₦1,500; Flutterwave set the transfer total.',
        ),
        findsOneWidget,
      );
    },
  );

  testWidgets(
    'status refresh resumes automatically after connectivity returns',
    (tester) async {
      final expiresAt = DateTime.now().toUtc().add(const Duration(minutes: 30));
      SharedPreferences.setMockInitialValues({
        'wallet.funding.active:student_1':
            '{"intentId":"fund_123","depositId":"deposit_123",'
            '"clientRequestId":"request_123","status":"AWAITING_PAYMENT",'
            '"initiationState":"COMPLETE","requestedAmount":1500,'
            '"payableAmount":1500,"currency":"NGN",'
            '"expiresAt":"${expiresAt.toIso8601String()}",'
            '"paymentInstructions":{"bankName":"Wema Bank",'
            '"accountNumber":"1234567890"}}',
      });
      final storage = await LocalStorage.create();
      final funding = _RefreshingWalletFundingService(storage);
      final connectivity = _TestConnectivityService(false);
      addTearDown(funding.dispose);
      addTearDown(connectivity.dispose);

      await tester.pumpWidget(
        MultiProvider(
          providers: [
            Provider<WalletFundingService>.value(value: funding),
            ChangeNotifierProvider<ConnectivityService>.value(
              value: connectivity,
            ),
          ],
          child: const MaterialApp(home: WalletFundingScreen()),
        ),
      );
      await tester.pump();
      expect(find.text('Transfer to this account'), findsOneWidget);
      expect(funding.statusReads, 0);

      connectivity.setOnline(true);
      await tester.pumpAndSettle();

      expect(funding.statusReads, 1);
      expect(find.text('Wallet funded'), findsOneWidget);
    },
  );

  testWidgets('review screen displays the server reason and diagnostic state', (
    tester,
  ) async {
    final harness = await _harness(
      initialValues: {
        'wallet.funding.active:student_1':
            '{"intentId":"fund_review_123","depositId":"deposit_123",'
            '"clientRequestId":"request_123","status":"REVIEW_REQUIRED",'
            '"initiationState":"PROVIDER_RESPONSE_INVALID",'
            '"requestedAmount":1500,"currency":"NGN",'
            '"reviewReason":"Flutterwave transfer_account is missing or invalid."}',
      },
    );
    addTearDown(harness.dispose);
    await tester.pumpWidget(harness.widget);
    await tester.pump();

    expect(find.text('Top-up needs review'), findsOneWidget);
    expect(
      find.text('Flutterwave transfer_account is missing or invalid.'),
      findsOneWidget,
    );
    expect(
      find.text('Diagnostic: PROVIDER_RESPONSE_INVALID • fund_review_123'),
      findsOneWidget,
    );
  });
}

Future<_Harness> _harness({
  Map<String, Object> initialValues = const {},
}) async {
  SharedPreferences.setMockInitialValues(initialValues);
  final storage = await LocalStorage.create();
  final funding = WalletFundingService(
    apiBaseUri: null,
    storage: storage,
    currentUidProvider: () => 'student_1',
  );
  final connectivity = ConnectivityService();
  return _Harness(
    funding: funding,
    connectivity: connectivity,
    widget: MultiProvider(
      providers: [
        Provider<WalletFundingService>.value(value: funding),
        ChangeNotifierProvider<ConnectivityService>.value(value: connectivity),
      ],
      child: const MaterialApp(home: WalletFundingScreen()),
    ),
  );
}

class _Harness {
  const _Harness({
    required this.funding,
    required this.connectivity,
    required this.widget,
  });

  final WalletFundingService funding;
  final ConnectivityService connectivity;
  final Widget widget;

  void dispose() {
    funding.dispose();
    connectivity.dispose();
  }
}

class _TestConnectivityService extends ConnectivityService {
  _TestConnectivityService(this._online);

  bool _online;

  @override
  bool get isOnline => _online;

  void setOnline(bool value) {
    if (_online == value) return;
    _online = value;
    notifyListeners();
  }
}

class _RefreshingWalletFundingService extends WalletFundingService {
  _RefreshingWalletFundingService(LocalStorage storage)
    : super(
        apiBaseUri: null,
        storage: storage,
        currentUidProvider: () => 'student_1',
      );

  int statusReads = 0;

  @override
  Future<FundingIntent> getIntent(String intentId) async {
    statusReads += 1;
    return FundingIntent(
      intentId: intentId,
      depositId: 'deposit_123',
      clientRequestId: 'request_123',
      status: FundingStatus.credited,
      initiationState: 'COMPLETE',
      requestedAmountNaira: 1500,
      creditedAmountNaira: 1500,
      currency: 'NGN',
    );
  }
}
