import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:provider/provider.dart';
import 'package:uniride/features/wallet/rider_wallet_screen.dart';
import 'package:uniride/services/wallet_read_model_service.dart';
import 'package:uniride/services/wallet_withdrawal_service.dart';

class _FakeWalletReadModelService extends WalletReadModelService {
  _FakeWalletReadModelService(
    this.walletStream, {
    this.withdrawalStream =
        const Stream<List<WalletWithdrawalReadModel>>.empty(),
    this.refreshCompleter,
  }) : super();

  final Stream<WalletBalanceReadModel> walletStream;
  final Stream<List<WalletWithdrawalReadModel>> withdrawalStream;
  final Completer<List<WalletWithdrawalReadModel>>? refreshCompleter;
  int refreshRequests = 0;

  @override
  Stream<WalletBalanceReadModel> watchCurrentUserWallet() => walletStream;

  @override
  Stream<List<WalletWithdrawalReadModel>> watchRecentWithdrawals({
    int limit = 5,
  }) => withdrawalStream;

  @override
  Future<List<WalletWithdrawalReadModel>> fetchRecentWithdrawalsOnce({
    int limit = 5,
  }) {
    refreshRequests += 1;
    return refreshCompleter?.future ?? Future.value(const []);
  }
}

class _FakeWalletWithdrawalService extends WalletWithdrawalService {
  _FakeWalletWithdrawalService(this.requestCompleter) : super(apiBaseUri: null);

  final Completer<WalletWithdrawalResult> requestCompleter;
  int requestCount = 0;

  @override
  Future<List<DriverBankAccount>> fetchBankAccounts() async {
    return const [
      DriverBankAccount(
        bankAccountId: 'bank_1',
        bankName: 'GTBank',
        bankCode: '058',
        accountNumberLast4: '6789',
        accountName: 'Test Driver',
        isVerified: true,
        isDefault: true,
      ),
    ];
  }

  @override
  Future<WalletWithdrawalResult> requestWithdrawal({
    required int amountNaira,
    required String bankAccountId,
    required String pin,
  }) {
    requestCount += 1;
    return requestCompleter.future;
  }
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

  test(
    'QrPaymentReadModel keeps paid amount separate from received amount',
    () {
      final payment = QrPaymentReadModel.fromMap(
        txId: 'wtx_qr_123',
        data: const {
          'fromUserId': 'student_1',
          'fromUserName': 'Ada Student',
          'amount': 120,
          'driverAmount': 100,
        },
      );

      expect(payment, isNotNull);
      expect(payment?.fromUserName, 'Ada Student');
      expect(payment?.amountNaira, 100);
      expect(payment?.paidAmountNaira, 120);
    },
  );
  test(
    'WalletWithdrawalReadModel maps review status to support-facing label',
    () {
      final withdrawal = WalletWithdrawalReadModel.fromMap(
        withdrawalId: 'wd_1',
        data: const {
          'amount': 1000,
          'currency': 'NGN',
          'status': 'review_required',
          'bankName': 'GTBank',
          'accountNumberLast4': '6789',
        },
      );

      expect(withdrawal.displayStatus, 'Needs review');
    },
  );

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

  testWidgets(
    'RiderWalletContent shows support-facing banner for review-required withdrawals',
    (tester) async {
      final walletController = StreamController<WalletBalanceReadModel>();
      final withdrawalController =
          StreamController<List<WalletWithdrawalReadModel>>();
      addTearDown(walletController.close);
      addTearDown(withdrawalController.close);

      await tester.pumpWidget(
        Provider<WalletReadModelService>.value(
          value: _FakeWalletReadModelService(
            walletController.stream,
            withdrawalStream: withdrawalController.stream,
          ),
          child: const MaterialApp(home: Scaffold(body: RiderWalletContent())),
        ),
      );

      walletController.add(
        WalletBalanceReadModel.fromMap(
          userId: 'rider_123',
          exists: true,
          data: const {
            'currency': 'NGN',
            'availableBalance': 1750,
            'pendingWithdrawalBalance': 1000,
          },
        ),
      );
      withdrawalController.add([
        WalletWithdrawalReadModel.fromMap(
          withdrawalId: 'wd_1',
          data: const {
            'amount': 1000,
            'currency': 'NGN',
            'status': 'review_required',
            'bankName': 'GTBank',
            'accountNumberLast4': '6789',
          },
        ),
      ]);
      await tester.pump();

      expect(
        find.text(
          'Withdrawal needs review. Your funds are being checked by support.',
        ),
        findsOneWidget,
      );
      expect(
        find.text(
          'Withdrawal processing. Most bank transfers complete shortly.',
        ),
        findsNothing,
      );
    },
  );

  testWidgets(
    'withdrawal timeout locks submit and refreshes history before unlock',
    (tester) async {
      final walletController = StreamController<WalletBalanceReadModel>();
      final withdrawalController =
          StreamController<List<WalletWithdrawalReadModel>>();
      final requestCompleter = Completer<WalletWithdrawalResult>();
      final refreshCompleter = Completer<List<WalletWithdrawalReadModel>>();
      final readModel = _FakeWalletReadModelService(
        walletController.stream,
        withdrawalStream: withdrawalController.stream,
        refreshCompleter: refreshCompleter,
      );
      final withdrawalService = _FakeWalletWithdrawalService(requestCompleter);
      addTearDown(walletController.close);
      addTearDown(withdrawalController.close);

      await tester.pumpWidget(
        MultiProvider(
          providers: [
            Provider<WalletReadModelService>.value(value: readModel),
            Provider<WalletWithdrawalService>.value(value: withdrawalService),
          ],
          child: const MaterialApp(home: Scaffold(body: RiderWalletContent())),
        ),
      );

      walletController.add(
        WalletBalanceReadModel.fromMap(
          userId: 'rider_123',
          exists: true,
          data: const {'currency': 'NGN', 'availableBalance': 2750},
        ),
      );
      withdrawalController.add(const []);
      await tester.pump();

      await tester.tap(find.text('Withdrawal'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 350));
      await tester.enterText(find.byType(TextFormField).at(0), '1000');
      await tester.enterText(find.byType(TextFormField).at(1), '1234');
      await tester.tap(find.text('Request withdrawal'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 350));

      expect(withdrawalService.requestCount, 1);

      requestCompleter.completeError(
        const WalletWithdrawalStatusUnknownException(),
      );
      await tester.pump();

      expect(find.text('Checking withdrawal status...'), findsOneWidget);
      expect(readModel.refreshRequests, 1);

      await tester.tap(find.text('Withdrawal'));
      await tester.pump();
      expect(find.text('Withdraw'), findsNothing);
      expect(withdrawalService.requestCount, 1);

      refreshCompleter.complete(const []);
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 350));

      await tester.tap(find.text('Withdrawal'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 350));
      expect(find.text('Withdraw'), findsOneWidget);
    },
  );

  testWidgets('withdrawal sheet shows inline amount validation errors', (
    tester,
  ) async {
    final walletController = StreamController<WalletBalanceReadModel>();
    final readModel = _FakeWalletReadModelService(walletController.stream);
    final withdrawalService = _FakeWalletWithdrawalService(
      Completer<WalletWithdrawalResult>(),
    );
    addTearDown(walletController.close);

    await tester.pumpWidget(
      MultiProvider(
        providers: [
          Provider<WalletReadModelService>.value(value: readModel),
          Provider<WalletWithdrawalService>.value(value: withdrawalService),
        ],
        child: const MaterialApp(home: Scaffold(body: RiderWalletContent())),
      ),
    );

    walletController.add(
      WalletBalanceReadModel.fromMap(
        userId: 'rider_123',
        exists: true,
        data: const {'currency': 'NGN', 'availableBalance': 2750},
      ),
    );
    await tester.pump();

    await tester.tap(find.text('Withdrawal'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 350));

    await tester.enterText(find.byType(TextFormField).at(0), '100');
    await tester.enterText(find.byType(TextFormField).at(1), '12');
    await tester.tap(find.text('Request withdrawal'));
    await tester.pump();

    expect(find.text('Minimum withdrawal is NGN 200.'), findsOneWidget);
    expect(find.text('Wallet PIN must be exactly 4 digits.'), findsOneWidget);
    expect(withdrawalService.requestCount, 0);
    expect(find.byType(SnackBar), findsNothing);
  });
}

Finder _richTextWithPlainText(String text) {
  return find.byWidgetPredicate(
    (widget) => widget is RichText && widget.text.toPlainText() == text,
  );
}
