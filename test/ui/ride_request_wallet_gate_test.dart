import 'package:flutter_test/flutter_test.dart';
import 'package:uniride/services/wallet_read_model_service.dart';
import 'package:uniride/ui/formatters.dart';
import 'package:uniride/ui/ride_request_wallet_gate.dart';

void main() {
  test('allows ride requests when wallet balance meets minimum threshold', () {
    final wallet = WalletBalanceReadModel.fromMap(
      userId: 'student_1',
      exists: true,
      data: const {'currency': 'NGN', 'availableBalance': 110},
    );

    expect(canRequestRideWithWalletBalance(wallet), isTrue);
    expect(rideRequestWalletBlockMessage(wallet), isNull);
  });

  test('blocks ride requests when wallet balance is below threshold', () {
    final wallet = WalletBalanceReadModel.fromMap(
      userId: 'student_1',
      exists: true,
      data: const {'currency': 'NGN', 'availableBalance': 80},
    );

    expect(canRequestRideWithWalletBalance(wallet), isFalse);
    expect(
      rideRequestWalletBlockMessage(wallet),
      'Your wallet balance is ${formatNaira(80)}. Top up to at least '
      '${formatNaira(kMinRideRequestWalletBalanceNaira)} to request a ride.',
    );
  });

  test('blocks ride requests while wallet state is unavailable', () {
    final wallet = WalletBalanceReadModel.unavailable();

    expect(canRequestRideWithWalletBalance(wallet), isFalse);
    expect(
      rideRequestWalletBlockMessage(wallet),
      'Wallet balance is unavailable. Keep at least '
      '${formatNaira(kMinRideRequestWalletBalanceNaira)} in your wallet to request a ride.',
    );
  });

  test('blocks ride requests when user is signed out', () {
    final wallet = WalletBalanceReadModel.signedOut();

    expect(canRequestRideWithWalletBalance(wallet), isFalse);
    expect(
      rideRequestWalletBlockMessage(wallet),
      'Sign in again to load your wallet before requesting a ride.',
    );
  });
}
