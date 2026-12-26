import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:provider/provider.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:uniride/features/wallet/wallet_funding_flow.dart';
import 'package:uniride/services/connectivity_service.dart';
import 'package:uniride/services/local_storage.dart';
import 'package:uniride/services/wallet_funding_service.dart';
import 'package:uniride/services/wallet_read_model_service.dart';

void main() {
  testWidgets(
    'a fractional-only credit shows the received amount and carried kobo',
    (tester) async {
      await tester.binding.setSurfaceSize(const Size(390, 844));
      addTearDown(() => tester.binding.setSurfaceSize(null));
      final harness = await _harness(
        initialValues: {
          'wallet.funding.active:student_1':
              '{"intentId":"fund_fractional","depositId":"deposit_fractional",'
              '"clientRequestId":"request_fractional","status":"CREDITED",'
              '"initiationState":"COMPLETE","requestedAmount":1500,'
              '"creditedAmount":0,"grossAmountKobo":50,"netDepositKobo":50,'
              '"remainderBeforeKobo":0,"remainderAfterKobo":50,"currency":"NGN"}',
        },
      );
      addTearDown(harness.dispose);
      await tester.pumpWidget(harness.widget);
      await tester.pumpAndSettle();
      expect(find.textContaining('50 kobo is carried forward'), findsOneWidget);
      expect(find.text('Received'), findsOneWidget);
      expect(find.text('₦0.50'), findsOneWidget);
      expect(find.text('50 kobo'), findsOneWidget);
      expect(tester.takeException(), isNull);
    },
  );

  testWidgets('funding flow validates the whole-naira limits', (tester) async {
    final harness = await _harness();
    addTearDown(harness.dispose);
    await tester.pumpWidget(harness.widget);
    await tester.pumpAndSettle();

    expect(find.text('How much do you want to add?'), findsOneWidget);
    expect(find.byKey(const ValueKey('funding-wallet-hero')), findsOneWidget);
    expect(find.byTooltip('Close'), findsOneWidget);
    final closeButtonBounds = tester.getRect(find.byTooltip('Close'));
    final titleBounds = tester.getRect(find.text('Fund wallet'));
    expect(closeButtonBounds.right, lessThan(titleBounds.left));
    await tester.enterText(find.byType(TextField), '100');
    tester.testTextInput.hide();
    await tester.pumpAndSettle();
    final submitButton = find.widgetWithText(FilledButton, 'Get bank details');
    await tester.ensureVisible(submitButton);
    await tester.pumpAndSettle();
    await tester.tap(submitButton);
    await tester.pump();

    expect(find.text('Enter an amount from ₦110 to ₦20,000.'), findsOneWidget);
  });

  testWidgets('amount step remains usable on a compact phone viewport', (
    tester,
  ) async {
    await tester.binding.setSurfaceSize(const Size(320, 568));
    addTearDown(() => tester.binding.setSurfaceSize(null));
    final harness = await _harness();
    addTearDown(harness.dispose);

    await tester.pumpWidget(harness.widget);
    await tester.pumpAndSettle();

    expect(find.byKey(const ValueKey('funding-wallet-hero')), findsOneWidget);
    expect(find.text('₦500'), findsOneWidget);
    final submitButton = find.widgetWithText(FilledButton, 'Get bank details');
    await tester.ensureVisible(submitButton);
    await tester.pumpAndSettle();
    expect(submitButton, findsOneWidget);
  });

  testWidgets('saved one-time bank instructions remain visible on reopen', (
    tester,
  ) async {
    await tester.binding.setSurfaceSize(const Size(390, 844));
    addTearDown(() => tester.binding.setSurfaceSize(null));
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

    expect(find.text('Bank details'), findsOneWidget);
    expect(
      find.byKey(const ValueKey('funding-bank-transfer-hero')),
      findsOneWidget,
    );
    expect(find.text('Transfer to this account'), findsOneWidget);
    expect(find.text('Wema Bank'), findsOneWidget);
    expect(find.text('1234567890'), findsOneWidget);
    expect(find.text('Account name'), findsOneWidget);
    expect(find.text('NeuraX Tech'), findsOneWidget);
    expect(find.text('₦1,500'), findsOneWidget);
    expect(find.byTooltip('Copy Amount'), findsOneWidget);
    expect(find.byTooltip('Copy Account number'), findsOneWidget);
    expect(find.text('Valid for'), findsOneWidget);
    expect(find.text('Refresh payment status'), findsOneWidget);
    final transferButton = find.widgetWithText(
      FilledButton,
      'I’ve made this transfer',
    );
    expect(transferButton, findsOneWidget);
    expect(
      find.descendant(
        of: transferButton,
        matching: find.byIcon(Icons.account_balance_rounded),
      ),
      findsOneWidget,
    );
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
      expect(find.text('Amount'), findsOneWidget);
      expect(find.text('₦1,550'), findsOneWidget);
      expect(find.text('Wallet top-up'), findsOneWidget);
      expect(find.text('₦1,500'), findsWidgets);
      expect(
        find.textContaining(
          'transfer exactly ₦1,550. Your wallet top-up is ₦1,500.',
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
      expect(find.text('Wallet Funded!'), findsOneWidget);
    },
  );

  testWidgets(
    'offline transfer confirmation is saved and submitted on reconnect',
    (tester) async {
      final expiresAt = DateTime.now().toUtc().add(const Duration(minutes: 30));
      SharedPreferences.setMockInitialValues({
        'wallet.funding.active:student_1':
            '{"intentId":"fund_123","depositId":"deposit_123",'
            '"clientRequestId":"request_123","status":"AWAITING_PAYMENT",'
            '"initiationState":"COMPLETE","requestedAmount":5000,'
            '"payableAmount":5000,"currency":"NGN",'
            '"expiresAt":"${expiresAt.toIso8601String()}",'
            '"paymentInstructions":{"bankName":"Wema Bank",'
            '"accountNumber":"1234567890"}}',
      });
      final storage = await LocalStorage.create();
      final funding = _OfflineThenCompletingWalletFundingService(storage);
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
          child: MaterialApp(home: WalletFundingScreen(service: funding)),
        ),
      );
      await tester.pump();

      final transferButton = find.widgetWithText(
        FilledButton,
        'I’ve made this transfer',
      );
      await tester.ensureVisible(transferButton);
      await tester.pumpAndSettle();
      await tester.tap(transferButton);
      await tester.pump();
      await tester.pump();

      expect(find.text('Wallet Funded!'), findsNothing);
      expect(funding.readPendingTransferConfirmation()?.intentId, 'fund_123');
      expect(find.textContaining('confirmation is saved'), findsOneWidget);

      funding.apiAvailable = true;
      connectivity.setOnline(true);
      await tester.pump();
      await tester.pump();
      await tester.pump();

      expect(find.text('Wallet Funded!'), findsOneWidget);
      expect(funding.readPendingTransferConfirmation(), isNull);
    },
  );

  testWidgets('transient status failures always schedule another check', (
    tester,
  ) async {
    final expiresAt = DateTime.now().toUtc().add(const Duration(minutes: 30));
    SharedPreferences.setMockInitialValues({
      'wallet.funding.active:student_1':
          '{"intentId":"fund_retry","depositId":"deposit_retry",'
          '"clientRequestId":"request_retry","status":"AWAITING_PAYMENT",'
          '"initiationState":"COMPLETE","requestedAmount":1500,'
          '"payableAmount":1500,"currency":"NGN",'
          '"expiresAt":"${expiresAt.toIso8601String()}",'
          '"paymentInstructions":{"bankName":"Wema Bank",'
          '"accountNumber":"1234567890"}}',
    });
    final storage = await LocalStorage.create();
    final funding = _RetryingWalletFundingService(storage);
    final connectivity = _TestConnectivityService(true);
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
        child: MaterialApp(home: WalletFundingScreen(service: funding)),
      ),
    );
    await tester.pump();
    await tester.pump(const Duration(seconds: 6));
    expect(funding.statusReads, 1);

    await tester.pump(const Duration(seconds: 3));
    expect(funding.statusReads, greaterThanOrEqualTo(2));
  });

  testWidgets('manual confirmation respects the server retry interval', (
    tester,
  ) async {
    final expiresAt = DateTime.now().toUtc().add(const Duration(minutes: 30));
    SharedPreferences.setMockInitialValues({
      'wallet.funding.active:student_1':
          '{"intentId":"fund_throttled","depositId":"deposit_throttled",'
          '"clientRequestId":"request_throttled","status":"AWAITING_PAYMENT",'
          '"initiationState":"COMPLETE","requestedAmount":1500,'
          '"payableAmount":1500,"currency":"NGN",'
          '"expiresAt":"${expiresAt.toIso8601String()}",'
          '"paymentInstructions":{"bankName":"Wema Bank",'
          '"accountNumber":"1234567890"}}',
    });
    final storage = await LocalStorage.create();
    final funding = _PendingCheckWalletFundingService(storage, expiresAt);
    final connectivity = _TestConnectivityService(true);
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
        child: MaterialApp(home: WalletFundingScreen(service: funding)),
      ),
    );
    await tester.pump();
    final transferButton = find.widgetWithText(
      FilledButton,
      'I’ve made this transfer',
    );
    await tester.ensureVisible(transferButton);
    await tester.pumpAndSettle();
    await tester.tap(transferButton);
    await tester.pump();
    await tester.pump();

    expect(funding.checks, 1);
    expect(find.text('Check again in 11s'), findsOneWidget);
  });

  testWidgets(
    'only matching successful funding activity refreshes the open panel',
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
      final connectivity = _TestConnectivityService(true);
      final walletReadModel = _TestWalletReadModelService();
      addTearDown(funding.dispose);
      addTearDown(connectivity.dispose);
      addTearDown(walletReadModel.dispose);

      await tester.pumpWidget(
        MultiProvider(
          providers: [
            Provider<WalletFundingService>.value(value: funding),
            ChangeNotifierProvider<ConnectivityService>.value(
              value: connectivity,
            ),
          ],
          child: MaterialApp(
            home: WalletFundingScreen(
              service: funding,
              walletReadModel: walletReadModel,
            ),
          ),
        ),
      );
      await tester.pump();

      walletReadModel.emitSuccessfulDeposit('another_funding_intent');
      await tester.pump();
      expect(funding.statusReads, 0);
      expect(find.text('Transfer to this account'), findsOneWidget);

      walletReadModel.emitSuccessfulDeposit('fund_123');
      await tester.pump();
      await tester.pump();

      expect(funding.statusReads, 1);
      expect(find.text('Wallet Funded!'), findsOneWidget);
    },
  );

  testWidgets(
    'credited funding renders the success summary and can fund again',
    (tester) async {
      await tester.binding.setSurfaceSize(const Size(390, 844));
      addTearDown(() => tester.binding.setSurfaceSize(null));
      final creditedAt = DateTime.now().toUtc().subtract(
        const Duration(minutes: 2),
      );
      final harness = await _harness(
        initialValues: {
          'wallet.funding.active:student_1':
              '{"intentId":"fund_success_123","depositId":"deposit_123",'
              '"clientRequestId":"request_123","status":"CREDITED",'
              '"initiationState":"COMPLETE","requestedAmount":5000,'
              '"creditedAmount":5000,"currency":"NGN",'
              '"creditedAt":"${creditedAt.toIso8601String()}"}',
        },
      );
      addTearDown(harness.dispose);

      await tester.pumpWidget(harness.widget);
      await tester.pump();

      expect(find.text('Fund Wallet'), findsOneWidget);
      expect(
        find.byKey(const ValueKey('funding-success-hero')),
        findsOneWidget,
      );
      expect(find.text('Wallet Funded!'), findsOneWidget);
      expect(find.text('Amount Added'), findsOneWidget);
      expect(find.text('₦5,000'), findsWidgets);
      expect(find.text('Funding Method'), findsOneWidget);
      expect(find.text('Bank Transfer'), findsOneWidget);
      expect(find.textContaining('Today,'), findsOneWidget);
      expect(find.text('Back to Wallet'), findsOneWidget);

      final fundAgain = find.widgetWithText(OutlinedButton, 'Fund Again');
      await tester.ensureVisible(fundAgain);
      await tester.pumpAndSettle();
      await tester.tap(fundAgain);
      await tester.pumpAndSettle();

      expect(find.text('How much do you want to add?'), findsOneWidget);
    },
  );

  testWidgets(
    'complete amount-to-funded path is overflow-free on a compact enlarged-text screen',
    (tester) async {
      await tester.binding.setSurfaceSize(const Size(320, 568));
      addTearDown(() => tester.binding.setSurfaceSize(null));
      SharedPreferences.setMockInitialValues({});
      final storage = await LocalStorage.create();
      final funding = _EndToEndWalletFundingService(storage);
      final connectivity = _TestConnectivityService(true);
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
          child: MaterialApp(
            builder: (context, child) => MediaQuery(
              data: MediaQuery.of(
                context,
              ).copyWith(textScaler: const TextScaler.linear(1.6)),
              child: child!,
            ),
            home: WalletFundingScreen(service: funding),
          ),
        ),
      );
      await tester.pumpAndSettle();

      final preset = find.text('₦5,000');
      await tester.ensureVisible(preset);
      await tester.pump();
      await tester.tap(preset);
      await tester.pump();
      final submitButton = find.widgetWithText(
        FilledButton,
        'Get bank details',
      );
      await tester.ensureVisible(submitButton);
      await tester.pump();
      await tester.tap(submitButton);
      await tester.pump();
      await tester.pump();

      expect(find.text('Transfer to this account'), findsOneWidget);
      final bankHeroBounds = tester.getRect(
        find.byKey(const ValueKey('funding-bank-transfer-hero')),
      );
      expect(bankHeroBounds.top, greaterThanOrEqualTo(0));
      expect(bankHeroBounds.top, lessThan(568));

      final transferButton = find.widgetWithText(
        FilledButton,
        'I’ve made this transfer',
      );
      await tester.ensureVisible(transferButton);
      await tester.pump();
      await tester.tap(transferButton);
      await tester.pump();
      await tester.pump();

      expect(find.text('Wallet Funded!'), findsOneWidget);
      final successHeroBounds = tester.getRect(
        find.byKey(const ValueKey('funding-success-hero')),
      );
      expect(successHeroBounds.top, greaterThanOrEqualTo(0));
      expect(successHeroBounds.top, lessThan(568));
    },
  );

  testWidgets('phone-auth Users provide a transient contact email', (
    tester,
  ) async {
    SharedPreferences.setMockInitialValues({});
    final storage = await LocalStorage.create();
    final funding = _PhoneUserWalletFundingService(storage);
    final connectivity = _TestConnectivityService(true);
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
        child: MaterialApp(home: WalletFundingScreen(service: funding)),
      ),
    );
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextField), '1500');
    tester.testTextInput.hide();
    final submitButton = find.widgetWithText(FilledButton, 'Get bank details');
    await tester.ensureVisible(submitButton);
    await tester.pumpAndSettle();
    await tester.tap(submitButton);
    await tester.pumpAndSettle();

    expect(find.text('Payment receipt email'), findsOneWidget);
    expect(
      find.byKey(const ValueKey('wallet-deposit-email-dialog')),
      findsOneWidget,
    );
    await tester.enterText(
      find.byType(TextFormField),
      'phone.user@example.com',
    );
    await tester.tap(find.text('Continue'));
    await tester.pumpAndSettle();

    expect(funding.contactEmails, ['phone.user@example.com']);
    expect(find.text('Transfer to this account'), findsOneWidget);
  });

  testWidgets('phone-auth Users may continue without a contact email', (
    tester,
  ) async {
    SharedPreferences.setMockInitialValues({});
    final storage = await LocalStorage.create();
    final funding = _PhoneUserWalletFundingService(storage);
    final connectivity = _TestConnectivityService(true);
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
        child: MaterialApp(home: WalletFundingScreen(service: funding)),
      ),
    );
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextField), '1500');
    tester.testTextInput.hide();
    final submitButton = find.widgetWithText(FilledButton, 'Get bank details');
    await tester.ensureVisible(submitButton);
    await tester.pumpAndSettle();
    await tester.tap(submitButton);
    await tester.pumpAndSettle();
    await tester.tap(find.text('Continue without email'));
    await tester.pumpAndSettle();

    expect(funding.contactEmails, [null]);
    expect(find.text('Transfer to this account'), findsOneWidget);
  });

  testWidgets(
    'bank-transfer to funded transition is overflow-free on narrow enlarged text',
    (tester) async {
      await tester.binding.setSurfaceSize(const Size(320, 568));
      addTearDown(() => tester.binding.setSurfaceSize(null));
      final expiresAt = DateTime.now().toUtc().add(const Duration(minutes: 30));
      SharedPreferences.setMockInitialValues({
        'wallet.funding.active:student_1':
            '{"intentId":"fund_transition_123","depositId":"deposit_123",'
            '"clientRequestId":"request_123","status":"AWAITING_PAYMENT",'
            '"initiationState":"COMPLETE","requestedAmount":5000,'
            '"payableAmount":5000,"currency":"NGN",'
            '"expiresAt":"${expiresAt.toIso8601String()}",'
            '"paymentInstructions":{"bankName":"Wema Bank",'
            '"accountNumber":"1234567890"}}',
      });
      final storage = await LocalStorage.create();
      final funding = _CompletingWalletFundingService(storage);
      final connectivity = _TestConnectivityService(true);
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
          child: MaterialApp(
            builder: (context, child) => MediaQuery(
              data: MediaQuery.of(
                context,
              ).copyWith(textScaler: const TextScaler.linear(1.6)),
              child: child!,
            ),
            home: WalletFundingScreen(service: funding),
          ),
        ),
      );
      await tester.pump();

      final transferButton = find.widgetWithText(
        FilledButton,
        'I’ve made this transfer',
      );
      await tester.ensureVisible(transferButton);
      await tester.pump();
      await tester.tap(transferButton);
      await tester.pump();
      await tester.pump();

      expect(find.text('Wallet Funded!'), findsOneWidget);
      final heroBounds = tester.getRect(
        find.byKey(const ValueKey('funding-success-hero')),
      );
      expect(heroBounds.top, greaterThanOrEqualTo(0));
      expect(heroBounds.top, lessThan(568));
    },
  );

  testWidgets('review screen displays safe support details without diagnostics', (
    tester,
  ) async {
    final harness = await _harness(
      initialValues: {
        'wallet.funding.active:student_1':
            '{"intentId":"fund_review_123","depositId":"deposit_123",'
            '"clientRequestId":"request_123","status":"REVIEW_REQUIRED",'
            '"initiationState":"PROVIDER_RESPONSE_INVALID",'
            '"requestedAmount":1500,"currency":"NGN",'
            '"reviewCode":"PROVIDER_INSTRUCTIONS_INVALID",'
            '"reviewStage":"PRE_INSTRUCTIONS",'
            '"reviewMessage":"We couldn’t prepare transfer details for this request. No account details were shown.",'
            '"supportReference":"DGF-safe-123",'
            '"attentionEligible":true}',
      },
    );
    addTearDown(harness.dispose);
    await tester.pumpWidget(harness.widget);
    await tester.pump();

    expect(find.text('Couldn’t create transfer details'), findsOneWidget);
    expect(
      find.text(
        'We couldn’t prepare transfer details for this request. No account details were shown.',
      ),
      findsOneWidget,
    );
    expect(
      find.text('Review code: PROVIDER_INSTRUCTIONS_INVALID'),
      findsOneWidget,
    );
    expect(find.text('Reference: DGF-safe-123'), findsOneWidget);
    expect(find.byKey(const ValueKey('funding-state-step')), findsOneWidget);
    expect(find.byKey(const ValueKey('funding-state-artwork')), findsOneWidget);
    expect(find.byKey(const ValueKey('funding-review-card')), findsOneWidget);
    expect(find.text('Support details'), findsOneWidget);
    expect(
      find.widgetWithText(FilledButton, 'Start another top-up'),
      findsOneWidget,
    );
    expect(
      find.widgetWithText(OutlinedButton, 'Other payment methods'),
      findsOneWidget,
    );
    expect(find.textContaining('Diagnostic:'), findsNothing);
    expect(find.textContaining('transfer_account'), findsNothing);
  });

  testWidgets('unknown initiation clearly prevents transfer while recovering', (
    tester,
  ) async {
    final harness = await _harness(
      initialValues: {
        'wallet.funding.active:student_1':
            '{"intentId":"fund_unknown_123","depositId":"deposit_unknown",'
            '"clientRequestId":"request_unknown","status":"INITIATING",'
            '"initiationState":"UNKNOWN","requestedAmount":1500,'
            '"currency":"NGN","paymentInstructions":null}',
      },
    );
    addTearDown(harness.dispose);

    await tester.pumpWidget(harness.widget);
    await tester.pump();

    expect(find.text('Checking bank details'), findsOneWidget);
    expect(
      find.text(
        'We’re checking whether your bank details were created. Don’t make a transfer until account details appear.',
      ),
      findsOneWidget,
    );
    expect(find.text('Transfer to this account'), findsNothing);
    expect(find.text('I’ve made this transfer'), findsNothing);
  });

  testWidgets('safe pre-instruction failure allows an immediate fresh attempt', (
    tester,
  ) async {
    final harness = await _harness(
      initialValues: {
        'wallet.funding.active:student_1':
            '{"intentId":"fund_invalid_123","depositId":"deposit_invalid",'
            '"clientRequestId":"request_invalid","status":"FAILED",'
            '"initiationState":"PROVIDER_RESPONSE_INVALID",'
            '"requestedAmount":1500,"currency":"NGN",'
            '"failureReason":"We couldn’t create safe bank details. No account details were shown. Please try again."}',
      },
    );
    addTearDown(harness.dispose);

    await tester.pumpWidget(harness.widget);
    await tester.pump();

    expect(find.text('Top-up not completed'), findsOneWidget);
    expect(
      find.text(
        'We couldn’t create safe bank details. No account details were shown. Please try again.',
      ),
      findsOneWidget,
    );
    expect(
      find.widgetWithText(FilledButton, 'Start another top-up'),
      findsOneWidget,
    );
    expect(find.text('Top-up needs review'), findsNothing);
  });

  testWidgets(
    'post-instruction review uses the redesigned safe support surface',
    (tester) async {
      await tester.binding.setSurfaceSize(const Size(320, 568));
      addTearDown(() => tester.binding.setSurfaceSize(null));
      final harness = await _harness(
        initialValues: {
          'wallet.funding.active:student_1':
              '{"intentId":"fund_review_post","depositId":"deposit_post",'
              '"clientRequestId":"request_post","status":"REVIEW_REQUIRED",'
              '"initiationState":"COMPLETE","requestedAmount":2500,'
              '"currency":"NGN","reviewCode":"PAYMENT_UNCONFIRMED",'
              '"reviewStage":"POST_INSTRUCTIONS",'
              '"reviewMessage":"We couldn’t automatically confirm this top-up.",'
              '"supportReference":"DGF-post-456",'
              '"attentionEligible":true,'
              '"paymentInstructions":{"bankName":"Wema Bank",'
              '"accountNumber":"1234567890"}}',
        },
      );
      addTearDown(harness.dispose);

      await tester.pumpWidget(
        MultiProvider(
          providers: [
            Provider<WalletFundingService>.value(value: harness.funding),
            ChangeNotifierProvider<ConnectivityService>.value(
              value: harness.connectivity,
            ),
          ],
          child: MaterialApp(
            builder: (context, child) => MediaQuery(
              data: MediaQuery.of(
                context,
              ).copyWith(textScaler: const TextScaler.linear(1.5)),
              child: child!,
            ),
            home: const WalletFundingScreen(),
          ),
        ),
      );
      await tester.pump();

      expect(find.text('Top-up needs review'), findsOneWidget);
      expect(find.byKey(const ValueKey('funding-review-card')), findsOneWidget);
      expect(find.text('Reference: DGF-post-456'), findsOneWidget);
      expect(find.text('1234567890'), findsNothing);
      expect(
        find.byKey(const ValueKey('funding-bank-transfer-hero')),
        findsNothing,
      );
      final layoutException = tester.takeException();
      if (layoutException is FlutterError) {
        fail(layoutException.toStringDeep());
      }
      expect(layoutException, isNull);
    },
  );

  testWidgets('expired bank details move to the redesigned safety screen', (
    tester,
  ) async {
    final harness = await _harness(
      initialValues: {
        'wallet.funding.active:student_1':
            '{"intentId":"fund_expired","depositId":"deposit_expired",'
            '"clientRequestId":"request_expired","status":"EXPIRED_INSTRUCTIONS",'
            '"initiationState":"COMPLETE","requestedAmount":1500,'
            '"currency":"NGN","attentionEligible":true,'
            '"paymentInstructions":{"bankName":"Wema Bank",'
            '"accountNumber":"1234567890"}}',
      },
    );
    addTearDown(harness.dispose);

    await tester.pumpWidget(harness.widget);
    await tester.pump();

    expect(find.text('Bank details expired'), findsOneWidget);
    expect(find.byKey(const ValueKey('funding-state-step')), findsOneWidget);
    expect(
      find.textContaining('don’t transfer to the old account'),
      findsOneWidget,
    );
    expect(find.text('1234567890'), findsNothing);
    expect(find.text('Start another top-up'), findsOneWidget);
    expect(find.text('Other payment methods'), findsOneWidget);
  });

  testWidgets('failed top-up uses the redesigned retry screen', (tester) async {
    final harness = await _harness(
      initialValues: {
        'wallet.funding.active:student_1':
            '{"intentId":"fund_failed","depositId":"deposit_failed",'
            '"clientRequestId":"request_failed","status":"FAILED",'
            '"initiationState":"PROVIDER_REJECTED","requestedAmount":1500,'
            '"currency":"NGN",'
            '"failureReason":"The bank-transfer request was declined."}',
      },
    );
    addTearDown(harness.dispose);

    await tester.pumpWidget(harness.widget);
    await tester.pump();

    expect(find.text('Top-up not completed'), findsOneWidget);
    expect(
      find.text('The bank-transfer request was declined.'),
      findsOneWidget,
    );
    expect(find.byKey(const ValueKey('funding-state-artwork')), findsOneWidget);
    expect(
      find.widgetWithText(FilledButton, 'Start another top-up'),
      findsOneWidget,
    );
  });

  testWidgets('legacy review cache is suppressed on a new top-up attempt', (
    tester,
  ) async {
    final harness = await _harness(
      initialValues: {
        'wallet.funding.active:student_1':
            '{"intentId":"fund_legacy_review","depositId":"deposit_legacy",'
            '"clientRequestId":"request_legacy","status":"REVIEW_REQUIRED",'
            '"initiationState":"PROVIDER_RESPONSE_INVALID",'
            '"requestedAmount":1500,"currency":"NGN",'
            '"reviewReason":"legacy raw provider detail"}',
      },
    );
    addTearDown(harness.dispose);

    await tester.pumpWidget(harness.widget);
    await tester.pumpAndSettle();

    expect(find.text('How much do you want to add?'), findsOneWidget);
    expect(find.text('Top-up needs review'), findsNothing);
    expect(find.textContaining('legacy raw provider detail'), findsNothing);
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

class _TestWalletReadModelService extends WalletReadModelService {
  _TestWalletReadModelService() : super();

  final _controller =
      StreamController<List<WalletTransactionReadModel>>.broadcast();

  @override
  Stream<List<WalletTransactionReadModel>> watchRecentWalletTransactions({
    required WalletTransactionAudience audience,
    int limit = 6,
  }) => _controller.stream;

  void emitSuccessfulDeposit(String fundingIntentId) {
    _controller.add([
      WalletTransactionReadModel(
        transactionId: 'deposit_123',
        kind: WalletTransactionKind.deposit,
        direction: WalletTransactionDirection.credit,
        amountNaira: 1500,
        currency: 'NGN',
        status: 'successful',
        createdAt: DateTime.now(),
        fundingIntentId: fundingIntentId,
      ),
    ]);
  }

  Future<void> dispose() => _controller.close();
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
      creditedAt: DateTime.now().toUtc(),
    );
  }
}

class _RetryingWalletFundingService extends WalletFundingService {
  _RetryingWalletFundingService(LocalStorage storage)
    : super(
        apiBaseUri: null,
        storage: storage,
        currentUidProvider: () => 'student_1',
      );

  int statusReads = 0;

  @override
  Future<FundingIntent> getIntent(String intentId) async {
    statusReads += 1;
    throw const WalletFundingException(
      'DigiCamp could not be reached.',
      code: 'FUNDING_NETWORK_UNAVAILABLE',
      retryable: true,
      transportFailure: true,
    );
  }
}

class _PendingCheckWalletFundingService extends WalletFundingService {
  _PendingCheckWalletFundingService(LocalStorage storage, this.expiresAt)
    : super(
        apiBaseUri: null,
        storage: storage,
        currentUidProvider: () => 'student_1',
      );

  final DateTime expiresAt;
  int checks = 0;

  @override
  Duration? get lastServerRetryAfter => const Duration(seconds: 11);

  @override
  Future<FundingIntent> checkIntent(String intentId) async {
    checks += 1;
    return FundingIntent(
      intentId: intentId,
      depositId: 'deposit_throttled',
      clientRequestId: 'request_throttled',
      status: FundingStatus.awaitingPayment,
      initiationState: 'COMPLETE',
      requestedAmountNaira: 1500,
      payableAmountNaira: 1500,
      currency: 'NGN',
      instructions: const FundingInstructions(
        bankName: 'Wema Bank',
        accountNumber: '1234567890',
      ),
      expiresAt: expiresAt,
    );
  }
}

class _CompletingWalletFundingService extends WalletFundingService {
  _CompletingWalletFundingService(LocalStorage storage)
    : super(
        apiBaseUri: null,
        storage: storage,
        currentUidProvider: () => 'student_1',
      );

  @override
  Future<List<FundingIntent>> listUnresolved() async {
    final cached = readCachedIntent();
    return cached == null ? const [] : [cached];
  }

  @override
  Future<FundingIntent> checkIntent(String intentId) async {
    return FundingIntent(
      intentId: intentId,
      depositId: 'deposit_123',
      clientRequestId: 'request_123',
      status: FundingStatus.credited,
      initiationState: 'COMPLETE',
      requestedAmountNaira: 5000,
      creditedAmountNaira: 5000,
      currency: 'NGN',
      creditedAt: DateTime.now().toUtc(),
    );
  }
}

class _OfflineThenCompletingWalletFundingService
    extends _CompletingWalletFundingService {
  _OfflineThenCompletingWalletFundingService(super.storage);

  bool apiAvailable = false;

  @override
  Future<FundingIntent> checkIntent(String intentId) {
    if (!apiAvailable) {
      throw const WalletFundingException(
        'DigiCamp could not be reached. We’ll check again automatically.',
        code: 'FUNDING_NETWORK_UNAVAILABLE',
        retryable: true,
        transportFailure: true,
      );
    }
    return super.checkIntent(intentId);
  }
}

class _EndToEndWalletFundingService extends _CompletingWalletFundingService {
  _EndToEndWalletFundingService(super.storage);

  @override
  Future<List<FundingIntent>> listUnresolved() async => const [];

  @override
  Future<FundingIntent> initiateBankTransfer({
    required int amountNaira,
    String? contactEmail,
  }) async {
    return FundingIntent(
      intentId: 'fund_end_to_end_123',
      depositId: 'deposit_123',
      clientRequestId: 'request_123',
      status: FundingStatus.awaitingPayment,
      initiationState: 'COMPLETE',
      requestedAmountNaira: amountNaira,
      payableAmountNaira: amountNaira,
      currency: 'NGN',
      instructions: const FundingInstructions(
        bankName: 'Wema Bank',
        accountNumber: '1234567890',
      ),
      expiresAt: DateTime.now().toUtc().add(const Duration(minutes: 30)),
    );
  }
}

class _PhoneUserWalletFundingService extends _EndToEndWalletFundingService {
  _PhoneUserWalletFundingService(super.storage);

  final contactEmails = <String?>[];

  @override
  bool get requiresContactEmail => true;

  @override
  Future<FundingIntent> initiateBankTransfer({
    required int amountNaira,
    String? contactEmail,
  }) {
    contactEmails.add(contactEmail);
    return super.initiateBankTransfer(
      amountNaira: amountNaira,
      contactEmail: contactEmail,
    );
  }
}
