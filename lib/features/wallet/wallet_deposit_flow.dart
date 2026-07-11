import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../services/wallet_deposit_service.dart';
import 'widgets/wallet_deposit_amount_dialog.dart';

const int kMinWalletDepositNaira = 100;
const int kMaxWalletDepositNaira = 20000;

enum WalletDepositUiState {
  enteringAmount,
  creatingCheckout,
  openingPayment,
  confirmingDeposit,
  pending,
  failed,
  funded,
}

typedef WalletCheckoutLauncher = Future<bool> Function(Uri uri);
typedef WalletDepositInitiator =
    Future<WalletDepositCheckout> Function(int amountNaira);

Future<void> startWalletDepositFlow(
  BuildContext context, {
  WalletDepositService? service,
  WalletDepositInitiator? initiateDeposit,
  WalletCheckoutLauncher? launcher,
}) async {
  final amount = await showWalletDepositAmountDialog(
    context,
    minAmountNaira: kMinWalletDepositNaira,
    maxAmountNaira: kMaxWalletDepositNaira,
  );
  if (amount == null || !context.mounted) return;

  final WalletDepositInitiator createCheckout;
  if (initiateDeposit != null) {
    createCheckout = initiateDeposit;
  } else {
    final walletService = service ?? context.read<WalletDepositService>();
    createCheckout = (amountNaira) =>
        walletService.initiateDeposit(amountNaira: amountNaira);
  }
  final openCheckout = launcher ?? _launchCheckoutExternally;

  _showWalletStatus(
    context,
    WalletDepositUiState.creatingCheckout,
    'Creating payment checkout...',
  );

  try {
    final checkout = await createCheckout(amount);
    if (!context.mounted) return;

    _showWalletStatus(
      context,
      WalletDepositUiState.openingPayment,
      'Opening Flutterwave checkout...',
    );

    final opened = await openCheckout(checkout.paymentLink);
    if (!context.mounted) return;

    if (!opened) {
      _showWalletStatus(
        context,
        WalletDepositUiState.failed,
        'Could not open payment checkout.',
      );
      return;
    }

    _showWalletStatus(
      context,
      WalletDepositUiState.pending,
      'Deposit pending. Complete payment in your browser.',
    );
  } on WalletDepositServiceException catch (error) {
    if (!context.mounted) return;
    _showWalletStatus(context, WalletDepositUiState.failed, error.message);
  } catch (_) {
    if (!context.mounted) return;
    _showWalletStatus(
      context,
      WalletDepositUiState.failed,
      'Unable to start wallet deposit.',
    );
  }
}

Future<bool> _launchCheckoutExternally(Uri uri) {
  return launchUrl(uri, mode: LaunchMode.externalApplication);
}

void _showWalletStatus(
  BuildContext context,
  WalletDepositUiState state,
  String message,
) {
  final messenger = ScaffoldMessenger.of(context);
  messenger.hideCurrentSnackBar();
  messenger.showSnackBar(
    SnackBar(
      content: Row(
        children: [
          if (state == WalletDepositUiState.creatingCheckout ||
              state == WalletDepositUiState.openingPayment ||
              state == WalletDepositUiState.confirmingDeposit) ...[
            const SizedBox(
              width: 18,
              height: 18,
              child: CircularProgressIndicator(
                strokeWidth: 2,
                color: Colors.white,
              ),
            ),
            const SizedBox(width: 12),
          ],
          Expanded(child: Text(message)),
        ],
      ),
      behavior: SnackBarBehavior.floating,
    ),
  );
}
