import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../services/wallet_deposit_service.dart';
import 'widgets/wallet_deposit_amount_dialog.dart';

const int kMinWalletDepositNaira = 110;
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
    String? receiptEmail;
    if (walletService.requiresReceiptEmail) {
      receiptEmail = await _requestReceiptEmail(context);
      if (receiptEmail == null || !context.mounted) return;
    }
    createCheckout = (amountNaira) => walletService.initiateDeposit(
      amountNaira: amountNaira,
      receiptEmail: receiptEmail,
    );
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

Future<String?> _requestReceiptEmail(BuildContext context) async {
  return showDialog<String>(
    context: context,
    builder: (_) => const _ReceiptEmailDialog(),
  );
}

class _ReceiptEmailDialog extends StatefulWidget {
  const _ReceiptEmailDialog();

  @override
  State<_ReceiptEmailDialog> createState() => _ReceiptEmailDialogState();
}

class _ReceiptEmailDialogState extends State<_ReceiptEmailDialog> {
  final _controller = TextEditingController();
  final _formKey = GlobalKey<FormState>();

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      title: const Text('Payment receipt email'),
      content: Form(
        key: _formKey,
        child: TextFormField(
          controller: _controller,
          keyboardType: TextInputType.emailAddress,
          autofillHints: const [AutofillHints.email],
          decoration: const InputDecoration(
            labelText: 'Email',
            hintText: 'name@example.com',
          ),
          validator: (value) {
            final email = value?.trim() ?? '';
            if (!RegExp(r'^[^\s@]+@[^\s@]+\.[^\s@]+$').hasMatch(email)) {
              return 'Enter a valid email.';
            }
            return null;
          },
        ),
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.of(context).pop(),
          child: const Text('Cancel'),
        ),
        FilledButton(
          onPressed: () {
            if (!_formKey.currentState!.validate()) return;
            Navigator.of(context).pop(_controller.text.trim());
          },
          child: const Text('Continue'),
        ),
      ],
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
