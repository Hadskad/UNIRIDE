import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:provider/provider.dart';
import 'package:uniride/features/wallet/wallet_deposit_deep_link_host.dart';
import 'package:uniride/services/wallet_deposit_deep_link_service.dart';
import 'package:uniride/services/wallet_deposit_service.dart';

class _FakeWalletDepositService extends WalletDepositService {
  _FakeWalletDepositService({
    this.result = const WalletDepositVerificationResult(status: 'pending'),
    this.exception,
  }) : super(apiBaseUri: null);

  final WalletDepositVerificationResult result;
  final Object? exception;
  final List<({String txRef, String transactionId})> verified = [];

  @override
  Future<WalletDepositVerificationResult> verifyDeposit({
    required String txRef,
    required String transactionId,
  }) async {
    verified.add((txRef: txRef, transactionId: transactionId));
    final error = exception;
    if (error != null) throw error;
    return result;
  }
}

void main() {
  testWidgets('review return uses the redesigned deposit status banner', (
    tester,
  ) async {
    final walletService = _FakeWalletDepositService(
      result: const WalletDepositVerificationResult(status: 'review_required'),
    );
    final deepLinks = WalletDepositDeepLinkService(
      walletDepositService: walletService,
    );

    await tester.pumpWidget(
      ChangeNotifierProvider<WalletDepositDeepLinkService>.value(
        value: deepLinks,
        child: const MaterialApp(
          home: WalletDepositDeepLinkHost(child: Scaffold(body: SizedBox())),
        ),
      ),
    );
    await tester.pump();

    await deepLinks.handleLink(
      'uniride://deposit-result?status=successful&tx_ref=UNIRIDE_DEP_student_1_test&transaction_id=123456789',
    );
    await tester.pump();

    expect(find.text('Deposit needs review'), findsOneWidget);
    expect(find.text(kWalletDepositReviewRequiredMessage), findsOneWidget);
    expect(
      find.byKey(const ValueKey('wallet-deposit-status-banner')),
      findsOneWidget,
    );
  });

  test('handleLink starts backend verification and shows pending copy', () async {
    final walletService = _FakeWalletDepositService(
      result: const WalletDepositVerificationResult(status: 'pending'),
    );
    final deepLinks = WalletDepositDeepLinkService(
      walletDepositService: walletService,
    );

    await deepLinks.handleLink(
      'uniride://deposit-result?status=successful&tx_ref=UNIRIDE_DEP_student_1_test&transaction_id=123456789',
    );

    expect(walletService.verified, [
      (txRef: 'UNIRIDE_DEP_student_1_test', transactionId: '123456789'),
    ]);
    expect(deepLinks.latestEvent?.state, WalletDepositDeepLinkState.pending);
    expect(deepLinks.latestEvent?.message, kWalletDepositPendingMessage);
  });

  test('handleLink rejects incomplete deposit result links', () async {
    final walletService = _FakeWalletDepositService(
      result: const WalletDepositVerificationResult(status: 'successful'),
    );
    final deepLinks = WalletDepositDeepLinkService(
      walletDepositService: walletService,
    );

    await deepLinks.handleLink(
      'uniride://deposit-result?status=successful&tx_ref=UNIRIDE_DEP_student_1_test',
    );

    expect(walletService.verified, isEmpty);
    expect(deepLinks.latestEvent?.state, WalletDepositDeepLinkState.failed);
  });

  test('handleLink shows funded only after backend confirms success', () async {
    final walletService = _FakeWalletDepositService(
      result: const WalletDepositVerificationResult(status: 'successful'),
    );
    final deepLinks = WalletDepositDeepLinkService(
      walletDepositService: walletService,
    );

    await deepLinks.handleLink(
      'uniride://deposit-result?status=successful&tx_ref=UNIRIDE_DEP_student_1_test&transaction_id=123456789',
    );

    expect(deepLinks.latestEvent?.state, WalletDepositDeepLinkState.funded);
    expect(deepLinks.latestEvent?.message, 'Wallet funded successfully.');
  });

  test('handleLink shows failed copy for backend failed deposits', () async {
    final walletService = _FakeWalletDepositService(
      result: const WalletDepositVerificationResult(
        status: 'failed',
        message: 'provider internals should not be shown',
      ),
    );
    final deepLinks = WalletDepositDeepLinkService(
      walletDepositService: walletService,
    );

    await deepLinks.handleLink(
      'uniride://deposit-result?status=failed&tx_ref=UNIRIDE_DEP_student_1_test&transaction_id=123456789',
    );

    expect(deepLinks.latestEvent?.state, WalletDepositDeepLinkState.failed);
    expect(deepLinks.latestEvent?.message, kWalletDepositFailedMessage);
  });

  test('handleLink shows review copy for review-required deposits', () async {
    final walletService = _FakeWalletDepositService(
      result: const WalletDepositVerificationResult(
        status: 'review_required',
        message: 'Amount mismatch.',
      ),
    );
    final deepLinks = WalletDepositDeepLinkService(
      walletDepositService: walletService,
    );

    await deepLinks.handleLink(
      'uniride://deposit-result?status=successful&tx_ref=UNIRIDE_DEP_student_1_test&transaction_id=123456789',
    );

    expect(
      deepLinks.latestEvent?.state,
      WalletDepositDeepLinkState.reviewRequired,
    );
    expect(deepLinks.latestEvent?.message, kWalletDepositReviewRequiredMessage);
  });

  test('handleLink treats temporary verification failures as pending', () async {
    final walletService = _FakeWalletDepositService(
      exception: const WalletDepositServiceException(
        'Unable to verify deposit.',
      ),
    );
    final deepLinks = WalletDepositDeepLinkService(
      walletDepositService: walletService,
    );

    await deepLinks.handleLink(
      'uniride://deposit-result?status=successful&tx_ref=UNIRIDE_DEP_student_1_test&transaction_id=123456789',
    );

    expect(deepLinks.latestEvent?.state, WalletDepositDeepLinkState.pending);
    expect(deepLinks.latestEvent?.message, kWalletDepositPendingMessage);
  });
}
