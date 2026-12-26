const int kWalletDepositCommissionRateBps = 0;
const int _basisPoints = 10000;

class WalletDepositFeeBreakdown {
  const WalletDepositFeeBreakdown({
    required this.grossAmountNaira,
    required this.commissionAmountNaira,
    required this.creditedAmountNaira,
  });

  final int grossAmountNaira;
  final int commissionAmountNaira;
  final int creditedAmountNaira;
}

WalletDepositFeeBreakdown calculateWalletDepositFeeBreakdown(int amountNaira) {
  if (amountNaira <= 0) {
    return const WalletDepositFeeBreakdown(
      grossAmountNaira: 0,
      commissionAmountNaira: 0,
      creditedAmountNaira: 0,
    );
  }

  final commissionAmount =
      amountNaira * kWalletDepositCommissionRateBps ~/ _basisPoints;
  return WalletDepositFeeBreakdown(
    grossAmountNaira: amountNaira,
    commissionAmountNaira: commissionAmount,
    creditedAmountNaira: amountNaira - commissionAmount,
  );
}

