import '../services/wallet_read_model_service.dart';
import 'formatters.dart';

const int kMinRideRequestWalletBalanceNaira = 120;

bool canRequestRideWithWalletBalance(WalletBalanceReadModel wallet) {
  return wallet.state == WalletReadModelState.ready &&
      wallet.availableBalanceNaira >= kMinRideRequestWalletBalanceNaira;
}

String? rideRequestWalletBlockMessage(WalletBalanceReadModel wallet) {
  if (canRequestRideWithWalletBalance(wallet)) return null;

  switch (wallet.state) {
    case WalletReadModelState.ready:
      return 'Your wallet balance is ${formatNaira(wallet.availableBalanceNaira)}. '
          'Top up to at least ${formatNaira(kMinRideRequestWalletBalanceNaira)} to request a ride.';
    case WalletReadModelState.signedOut:
      return 'Sign in again to load your wallet before requesting a ride.';
    case WalletReadModelState.unavailable:
      return 'Wallet balance is unavailable. Keep at least '
          '${formatNaira(kMinRideRequestWalletBalanceNaira)} in your wallet to request a ride.';
  }
}
