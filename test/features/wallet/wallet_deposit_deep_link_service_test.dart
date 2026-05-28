import 'package:flutter_test/flutter_test.dart';
import 'package:uniride/services/wallet_deposit_deep_link_service.dart';
import 'package:uniride/services/wallet_deposit_service.dart';

class _FakeWalletDepositService extends WalletDepositService {
  _FakeWalletDepositService(this.result) : super(apiBaseUri: null);

  final WalletDepositVerificationResult result;
  final List<({String txRef, String transactionId})> verified = [];

  @override
  Future<WalletDepositVerificationResult> verifyDeposit({
    required String txRef,
    required String transactionId,
  }) async {
    verified.add((txRef: txRef, transactionId: transactionId));
    return result;
  }
}

void main() {
  test(
    'handleLink starts backend verification for deposit result links',
    () async {
      final walletService = _FakeWalletDepositService(
        const WalletDepositVerificationResult(status: 'pending'),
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
    },
  );

  test('handleLink rejects incomplete deposit result links', () async {
    final walletService = _FakeWalletDepositService(
      const WalletDepositVerificationResult(status: 'successful'),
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
}
