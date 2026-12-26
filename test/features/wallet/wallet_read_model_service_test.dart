import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:provider/provider.dart';
import 'package:uniride/features/wallet/rider_wallet_screen.dart';
import 'package:uniride/features/wallet/student_wallet_screen.dart';
import 'package:uniride/features/wallet/widgets/wallet_transactions_section.dart';
import 'package:uniride/services/wallet_read_model_service.dart';
import 'package:uniride/services/wallet_withdrawal_service.dart';

class _FakeWalletReadModelService extends WalletReadModelService {
  _FakeWalletReadModelService(
    this.walletStream, {
    this.withdrawalStream =
        const Stream<List<WalletWithdrawalReadModel>>.empty(),
    this.transactionStream =
        const Stream<List<WalletTransactionReadModel>>.empty(),
    this.transactionPage = const WalletTransactionPage(
      items: [],
      hasMore: false,
      nextPageToken: null,
    ),
    this.refreshCompleter,
  }) : super();

  final Stream<WalletBalanceReadModel> walletStream;
  final Stream<List<WalletWithdrawalReadModel>> withdrawalStream;
  final Stream<List<WalletTransactionReadModel>> transactionStream;
  final WalletTransactionPage transactionPage;
  final Completer<List<WalletWithdrawalReadModel>>? refreshCompleter;
  int refreshRequests = 0;
  int pageRequests = 0;

  @override
  Stream<WalletBalanceReadModel> watchCurrentUserWallet() => walletStream;

  @override
  Stream<List<WalletWithdrawalReadModel>> watchRecentWithdrawals({
    int limit = 5,
  }) => withdrawalStream;

  @override
  Stream<List<WalletTransactionReadModel>> watchRecentWalletTransactions({
    required WalletTransactionAudience audience,
    int limit = 6,
  }) => transactionStream;

  @override
  Future<WalletTransactionPage> fetchWalletTransactionsPage({
    required WalletTransactionAudience audience,
    int limit = 25,
    Object? pageToken,
  }) async {
    pageRequests += 1;
    return transactionPage;
  }

  @override
  Future<List<WalletWithdrawalReadModel>> fetchRecentWithdrawalsOnce({
    int limit = 5,
  }) {
    refreshRequests += 1;
    return refreshCompleter?.future ?? Future.value(const []);
  }
}

class _FakeWalletWithdrawalService extends WalletWithdrawalService {
  _FakeWalletWithdrawalService(this.requestCompleter, {this.bankAccounts})
    : super(apiBaseUri: null);

  final Completer<WalletWithdrawalResult> requestCompleter;
  final List<DriverBankAccount>? bankAccounts;
  int bankAccountRequestCount = 0;
  int requestCount = 0;
  int quoteRequestCount = 0;
  WalletWithdrawalQuote? lastSubmittedQuote;

  @override
  Future<List<DriverBankAccount>> fetchBankAccounts() async {
    bankAccountRequestCount += 1;
    return bankAccounts ??
        const [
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
  Future<List<WithdrawalBank>> fetchBanks() async => const [
    WithdrawalBank(name: 'GTBank', code: '058'),
    WithdrawalBank(name: 'Kuda', code: '090267'),
  ];

  @override
  Future<WalletWithdrawalQuote> fetchWithdrawalQuote({
    required int amountNaira,
  }) async {
    quoteRequestCount += 1;
    return WalletWithdrawalQuote(
      amountNaira: amountNaira,
      currency: 'NGN',
      feeAmountNaira: 10,
      netAmountNaira: amountNaira - 10,
      feePolicyVersion: 'withdrawal_fee_v1',
      isFreeWithdrawalWindow: false,
      timeZone: 'Africa/Lagos',
      localDate: '2026-08-17',
      localTime: '11:00',
      freeWithdrawalWindows: const [
        WalletWithdrawalFreeWindow(
          startTime: '13:00',
          endTime: '13:30',
          label: '1:00 PM - 1:30 PM WAT',
        ),
        WalletWithdrawalFreeWindow(
          startTime: '19:00',
          endTime: '19:30',
          label: '7:00 PM - 7:30 PM WAT',
        ),
      ],
    );
  }

  @override
  Future<WalletWithdrawalResult> requestWithdrawal({
    required int amountNaira,
    required String bankAccountId,
    required String pin,
    WalletWithdrawalQuote? quote,
  }) {
    requestCount += 1;
    lastSubmittedQuote = quote;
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
    'WalletBalanceReadModel distinguishes a missing wallet from zero balance',
    () {
      final missing = WalletBalanceReadModel.fromMap(
        userId: 'missing_user',
        exists: false,
      );
      final zeroBalance = WalletBalanceReadModel.fromMap(
        userId: 'zero_user',
        exists: true,
        data: const {'currency': 'NGN', 'availableBalance': 0},
      );

      expect(missing.state, WalletReadModelState.missing);
      expect(missing.exists, isFalse);
      expect(zeroBalance.state, WalletReadModelState.ready);
      expect(zeroBalance.exists, isTrue);
      expect(zeroBalance.availableBalanceNaira, 0);
    },
  );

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
          'feeAmount': 10,
          'netAmount': 990,
          'currency': 'NGN',
          'status': 'review_required',
          'bankName': 'GTBank',
          'accountNumberLast4': '6789',
        },
      );

      expect(withdrawal.displayStatus, 'Needs review');
      expect(withdrawal.amountNaira, 1000);
      expect(withdrawal.feeAmountNaira, 10);
      expect(withdrawal.netAmountNaira, 990);
    },
  );

  test('WalletTransactionReadModel parses successful deposits as credits', () {
    final transaction = WalletTransactionReadModel.depositFromMap(
      transactionId: 'dep_1',
      data: const {
        'amount': 1000,
        'grossAmount': 1000,
        'creditedAmount': 980,
        'commissionAmount': 20,
        'currency': 'NGN',
        'status': 'successful',
        'credited': true,
      },
    );

    expect(transaction.kind, WalletTransactionKind.deposit);
    expect(transaction.direction, WalletTransactionDirection.credit);
    expect(transaction.amountNaira, 980);
    expect(transaction.grossAmountNaira, 1000);
    expect(transaction.commissionAmountNaira, 20);
  });

  test(
    'fractional deposit keeps exact receipt and zero spendable increase',
    () {
      final transaction = WalletTransactionReadModel.depositFromMap(
        transactionId: 'fractional_deposit',
        data: const {
          'grossAmount': 1,
          'grossAmountKobo': 150,
          'creditedAmount': 0,
          'remainderAfterKobo': 50,
          'credited': true,
          'status': 'successful',
        },
      );
      expect(transaction.isValid, isTrue);
      expect(transaction.amountNaira, 0);
      expect(transaction.receivedAmountKobo, 150);
      expect(transaction.remainderAfterKobo, 50);
    },
  );

  test(
    'native funding review metadata is retained for safe activity details',
    () {
      final transaction = WalletTransactionReadModel.depositFromMap(
        transactionId: 'dep_review_1',
        data: const {
          'amount': 1500,
          'currency': 'NGN',
          'status': 'pending',
          'fundingStatus': 'REVIEW_REQUIRED',
          'fundingIntentId': 'fund_review_1',
          'reviewCode': 'PAYMENT_UNRESOLVED',
          'reviewMessage': 'This top-up needs a safe review.',
        },
      );

      expect(transaction.status, 'review_required');
      expect(transaction.fundingIntentId, 'fund_review_1');
      expect(transaction.reviewCode, 'PAYMENT_UNRESOLVED');
      expect(transaction.reviewMessage, 'This top-up needs a safe review.');
    },
  );

  test('WalletTransactionReadModel parses student QR payments as debits', () {
    final transaction = WalletTransactionReadModel.qrPaymentSentFromMap(
      transactionId: 'wtx_qr_1',
      data: const {
        'amount': 300,
        'walletDebitAmount': 305,
        'driverAmount': 295,
        'commissionAmount': 5,
        'serviceChargeAmount': 5,
        'currency': 'NGN',
        'status': 'successful',
        'toUserName': 'Musa Driver',
      },
    );

    expect(transaction.kind, WalletTransactionKind.qrPaymentSent);
    expect(transaction.direction, WalletTransactionDirection.debit);
    expect(transaction.amountNaira, 305);
    expect(transaction.grossAmountNaira, 300);
    expect(transaction.commissionAmountNaira, 5);
    expect(transaction.counterpartyName, 'Musa Driver');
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

  testWidgets('RiderWalletContent opens full wallet transaction history', (
    tester,
  ) async {
    final walletController = StreamController<WalletBalanceReadModel>();
    final readModel = _FakeWalletReadModelService(
      walletController.stream,
      transactionPage: const WalletTransactionPage(
        items: [
          WalletTransactionReadModel(
            transactionId: 'dep_1',
            kind: WalletTransactionKind.deposit,
            direction: WalletTransactionDirection.credit,
            amountNaira: 1000,
            currency: 'NGN',
            status: 'successful',
            createdAt: null,
          ),
        ],
        hasMore: false,
        nextPageToken: null,
      ),
    );
    addTearDown(walletController.close);

    await tester.pumpWidget(
      Provider<WalletReadModelService>.value(
        value: readModel,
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
    await tester.tap(find.text('View More'));
    await tester.pumpAndSettle();

    expect(readModel.pageRequests, 1);
    expect(find.text('Top up successful'), findsOneWidget);
  });

  testWidgets('StudentWalletScreen mirrors wallet transactions section', (
    tester,
  ) async {
    final walletController = StreamController<WalletBalanceReadModel>();
    final transactionController =
        StreamController<List<WalletTransactionReadModel>>();
    addTearDown(walletController.close);
    addTearDown(transactionController.close);

    await tester.pumpWidget(
      Provider<WalletReadModelService>.value(
        value: _FakeWalletReadModelService(
          walletController.stream,
          transactionStream: transactionController.stream,
        ),
        child: const MaterialApp(home: StudentWalletScreen()),
      ),
    );

    walletController.add(
      WalletBalanceReadModel.fromMap(
        userId: 'student_123',
        exists: true,
        data: const {'currency': 'NGN', 'availableBalance': 1500},
      ),
    );
    transactionController.add(const [
      WalletTransactionReadModel(
        transactionId: 'wtx_qr_1',
        kind: WalletTransactionKind.qrPaymentSent,
        direction: WalletTransactionDirection.debit,
        amountNaira: 300,
        commissionAmountNaira: 20,
        currency: 'NGN',
        status: 'successful',
        counterpartyName: 'Musa Driver',
        createdAt: null,
      ),
    ]);
    await tester.pumpAndSettle();

    expect(
      find.byKey(const ValueKey('student-wallet-brand-header')),
      findsOneWidget,
    );
    expect(
      find.byKey(const ValueKey('student-wallet-balance-card')),
      findsOneWidget,
    );
    expect(
      find.byKey(const ValueKey('student-wallet-balance-artwork')),
      findsOneWidget,
    );
    expect(
      find.byKey(const ValueKey('student-wallet-top-up-button')),
      findsOneWidget,
    );
    expect(
      find.byKey(const ValueKey('student-wallet-pay-card')),
      findsOneWidget,
    );
    expect(find.text('Wallet Transactions'), findsOneWidget);
    expect(find.text('Payment to Musa Driver'), findsOneWidget);
    expect(find.text('-\u20A6300'), findsOneWidget);
  });

  testWidgets('StudentWalletScreen remains usable on a compact viewport', (
    tester,
  ) async {
    tester.view.physicalSize = const Size(320, 640);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);

    final walletController = StreamController<WalletBalanceReadModel>();
    addTearDown(walletController.close);

    await tester.pumpWidget(
      Provider<WalletReadModelService>.value(
        value: _FakeWalletReadModelService(walletController.stream),
        child: const MaterialApp(home: StudentWalletScreen()),
      ),
    );

    walletController.add(
      WalletBalanceReadModel.fromMap(
        userId: 'student_compact',
        exists: true,
        data: const {'currency': 'NGN', 'availableBalance': 1500},
      ),
    );
    await tester.pumpAndSettle();

    expect(tester.takeException(), isNull);
    expect(find.text('Top Up'), findsOneWidget);
    expect(find.text('Pay'), findsOneWidget);
    expect(
      find.byKey(const ValueKey('student-wallet-home-scroll-view')),
      findsOneWidget,
    );
  });

  testWidgets('StudentWalletScreen does not present a missing wallet as zero', (
    tester,
  ) async {
    final walletController = StreamController<WalletBalanceReadModel>();
    addTearDown(walletController.close);

    await tester.pumpWidget(
      Provider<WalletReadModelService>.value(
        value: _FakeWalletReadModelService(walletController.stream),
        child: const MaterialApp(home: StudentWalletScreen()),
      ),
    );

    walletController.add(
      WalletBalanceReadModel.fromMap(
        userId: 'student_without_wallet',
        exists: false,
      ),
    );
    await tester.pump();

    expect(find.text('\u2014'), findsOneWidget);
    expect(
      find.text('Wallet setup is incomplete. Please contact DigiCamp support.'),
      findsOneWidget,
    );
    expect(find.text('\u20A60.00'), findsNothing);
  });

  testWidgets('WalletTransactionsSection omits plus sign for failed top ups', (
    tester,
  ) async {
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: WalletTransactionsSection(
            transactions: const [
              WalletTransactionReadModel(
                transactionId: 'dep_failed_1',
                kind: WalletTransactionKind.deposit,
                direction: WalletTransactionDirection.credit,
                amountNaira: 1000,
                currency: 'NGN',
                status: 'failed',
                createdAt: null,
              ),
            ],
            onViewMore: () {},
          ),
        ),
      ),
    );

    expect(find.text('Top up failed'), findsOneWidget);
    expect(find.text('\u20A61,000'), findsOneWidget);
    expect(find.text('+\u20A61,000'), findsNothing);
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
      expect(
        find.byKey(const ValueKey('withdrawal-request-sheet')),
        findsOneWidget,
      );
      expect(
        find.byKey(const ValueKey('withdrawal-bank-account-field')),
        findsOneWidget,
      );
      expect(
        find.byKey(const ValueKey('withdrawal-amount-field')),
        findsOneWidget,
      );
      expect(
        find.byKey(const ValueKey('withdrawal-pin-field')),
        findsOneWidget,
      );
      expect(
        find.byKey(const ValueKey('withdrawal-submit-button')),
        findsOneWidget,
      );
      final amountFieldSize = tester.getSize(
        find.byKey(const ValueKey('withdrawal-amount-field')),
      );
      final currencyBadgeSize = tester.getSize(
        find.byKey(const ValueKey('withdrawal-currency-badge')),
      );
      expect(currencyBadgeSize.width, 92);
      expect(currencyBadgeSize.width, lessThan(amountFieldSize.width / 2));
      await tester.enterText(find.byType(TextFormField).at(0), '1000');
      await tester.pump(const Duration(milliseconds: 350));
      await tester.enterText(find.byType(TextFormField).at(1), '1234');
      expect(find.text('Service charge'), findsNothing);
      expect(find.text('Bank receives'), findsNothing);
      expect(find.text('Checking withdrawal pricing...'), findsNothing);
      expect(withdrawalService.quoteRequestCount, 0);
      await tester.tap(find.text('Request withdrawal'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 350));

      expect(withdrawalService.requestCount, 1);
      expect(withdrawalService.bankAccountRequestCount, 1);
      expect(withdrawalService.quoteRequestCount, 0);
      expect(withdrawalService.lastSubmittedQuote, isNull);

      requestCompleter.completeError(
        const WalletWithdrawalStatusUnknownException(),
      );
      await tester.pump();

      expect(
        find.text('Waiting to recheck your pending withdrawal securely...'),
        findsOneWidget,
      );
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

    expect(find.text('Minimum withdrawal is NGN 500.'), findsOneWidget);
    expect(find.text('Wallet PIN must be exactly 4 digits.'), findsOneWidget);
    expect(withdrawalService.requestCount, 0);
    expect(find.byType(SnackBar), findsNothing);
  });

  testWidgets('withdrawal account setup and bank picker share fintech UI', (
    tester,
  ) async {
    final walletController = StreamController<WalletBalanceReadModel>();
    final readModel = _FakeWalletReadModelService(walletController.stream);
    final withdrawalService = _FakeWalletWithdrawalService(
      Completer<WalletWithdrawalResult>(),
      bankAccounts: const [],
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

    expect(
      find.byKey(const ValueKey('withdrawal-bank-setup-sheet')),
      findsOneWidget,
    );
    expect(find.text('Add bank account'), findsOneWidget);
    expect(
      find.byKey(const ValueKey('withdrawal-account-number-field')),
      findsOneWidget,
    );

    await tester.tap(find.text('GTBank'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 350));

    expect(
      find.byKey(const ValueKey('withdrawal-bank-picker-sheet')),
      findsOneWidget,
    );
    expect(find.text('Select bank'), findsOneWidget);
    expect(find.text('Kuda'), findsOneWidget);
  });
}

Finder _richTextWithPlainText(String text) {
  return find.byWidgetPredicate(
    (widget) => widget is RichText && widget.text.toPlainText() == text,
  );
}
