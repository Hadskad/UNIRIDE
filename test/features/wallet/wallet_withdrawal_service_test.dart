import 'package:flutter_test/flutter_test.dart';
import 'package:uniride/services/wallet_withdrawal_service.dart';

void main() {
  test('WalletWithdrawalResult parses review response from non-2xx body', () {
    final result = WalletWithdrawalResult.fromApiResponse(const {
      'error':
          'Withdrawal could not be sent. Your funds are held safely while support reviews it.',
      'withdrawal': {'withdrawalId': 'wd_1', 'status': 'review_required'},
    }, fallbackMessage: 'Withdrawal request failed.');

    expect(result, isNotNull);
    expect(result!.withdrawalId, 'wd_1');
    expect(result.status, 'review_required');
    expect(result.requiresSupportReview, isTrue);
    expect(
      result.message,
      'Withdrawal could not be sent. Your funds are held safely while support reviews it.',
    );
  });

  test('WalletWithdrawalResult parses funds-returned response', () {
    final result = WalletWithdrawalResult.fromApiResponse(const {
      'message':
          'Withdrawal could not be sent. Your funds have been returned to your wallet.',
      'withdrawal': {'withdrawalId': 'wd_2', 'status': 'failed'},
    }, fallbackMessage: 'Withdrawal request failed.');

    expect(result, isNotNull);
    expect(result!.fundsReturned, isTrue);
    expect(
      result.message,
      'Withdrawal could not be sent. Your funds have been returned to your wallet.',
    );
  });
}
