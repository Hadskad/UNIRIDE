import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../services/wallet_deposit_service.dart';
import 'widgets/wallet_deposit_amount_dialog.dart';
import 'widgets/wallet_deposit_status_snackbar.dart';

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
      final decision = await requestWalletReceiptEmail(context);
      if (decision == null || !context.mounted) return;
      receiptEmail = decision.trim().isEmpty ? null : decision.trim();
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

Future<String?> requestWalletReceiptEmail(BuildContext context) async {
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
    return Dialog(
      insetPadding: const EdgeInsets.symmetric(horizontal: 18, vertical: 24),
      backgroundColor: Colors.transparent,
      elevation: 0,
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 430),
        child: DecoratedBox(
          key: const ValueKey('wallet-deposit-email-dialog'),
          decoration: BoxDecoration(
            gradient: const LinearGradient(
              begin: Alignment.topCenter,
              end: Alignment.bottomCenter,
              colors: [Color(0xFFFFFFFF), Color(0xFFF4F8FF)],
            ),
            borderRadius: BorderRadius.circular(24),
            border: Border.all(color: const Color(0xFFD7E5F7)),
            boxShadow: const [
              BoxShadow(
                color: Color(0x33071B45),
                blurRadius: 34,
                offset: Offset(0, 16),
              ),
            ],
          ),
          child: SingleChildScrollView(
            padding: const EdgeInsets.fromLTRB(22, 18, 22, 22),
            child: Form(
              key: _formKey,
              child: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Row(
                    children: [
                      Container(
                        width: 48,
                        height: 48,
                        decoration: BoxDecoration(
                          color: const Color(0xFFE5F2FF),
                          borderRadius: BorderRadius.circular(14),
                        ),
                        child: const Icon(
                          Icons.mail_outline_rounded,
                          color: Color(0xFF0878E8),
                          size: 26,
                        ),
                      ),
                      const Spacer(),
                      IconButton(
                        tooltip: 'Close',
                        onPressed: () => Navigator.of(context).pop(),
                        icon: const Icon(Icons.close_rounded),
                        color: const Color(0xFF071B45),
                      ),
                    ],
                  ),
                  const SizedBox(height: 18),
                  Text(
                    'Payment receipt email',
                    style: Theme.of(context).textTheme.headlineSmall?.copyWith(
                      color: const Color(0xFF071B45),
                      fontWeight: FontWeight.w900,
                      letterSpacing: -0.4,
                    ),
                  ),
                  const SizedBox(height: 8),
                  Text(
                    'Add an email for Flutterwave receipts, or continue without one.',
                    style: Theme.of(context).textTheme.bodyMedium?.copyWith(
                      color: const Color(0xFF6D7D9F),
                      height: 1.4,
                    ),
                  ),
                  const SizedBox(height: 22),
                  TextFormField(
                    controller: _controller,
                    keyboardType: TextInputType.emailAddress,
                    textInputAction: TextInputAction.done,
                    autofillHints: const [AutofillHints.email],
                    onFieldSubmitted: (_) => _submit(),
                    decoration: InputDecoration(
                      labelText: 'Email address',
                      hintText: 'name@example.com',
                      prefixIcon: const Icon(Icons.alternate_email_rounded),
                      filled: true,
                      fillColor: Colors.white.withValues(alpha: 0.86),
                      border: OutlineInputBorder(
                        borderRadius: BorderRadius.circular(14),
                      ),
                      enabledBorder: OutlineInputBorder(
                        borderRadius: BorderRadius.circular(14),
                        borderSide: const BorderSide(color: Color(0xFFB7CAE9)),
                      ),
                    ),
                    validator: (value) {
                      final email = value?.trim() ?? '';
                      if (!RegExp(
                        r'^[^\s@]+@[^\s@]+\.[^\s@]+$',
                      ).hasMatch(email)) {
                        return 'Enter a valid email.';
                      }
                      return null;
                    },
                  ),
                  const SizedBox(height: 22),
                  FilledButton.icon(
                    onPressed: _submit,
                    icon: const Icon(Icons.arrow_forward_rounded),
                    label: const Text('Continue'),
                    style: FilledButton.styleFrom(
                      backgroundColor: const Color(0xFF0878E8),
                      foregroundColor: Colors.white,
                      minimumSize: const Size.fromHeight(58),
                      shape: RoundedRectangleBorder(
                        borderRadius: BorderRadius.circular(17),
                      ),
                      textStyle: const TextStyle(
                        fontSize: 17,
                        fontWeight: FontWeight.w800,
                      ),
                    ),
                  ),
                  const SizedBox(height: 8),
                  TextButton(
                    key: const ValueKey(
                      'wallet-deposit-continue-without-email',
                    ),
                    onPressed: () => Navigator.of(context).pop(''),
                    child: const Text('Continue without email'),
                  ),
                  TextButton(
                    onPressed: () => Navigator.of(context).pop(),
                    child: const Text('Cancel'),
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }

  void _submit() {
    if (!_formKey.currentState!.validate()) return;
    Navigator.of(context).pop(_controller.text.trim());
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
  final (title, tone) = switch (state) {
    WalletDepositUiState.creatingCheckout => (
      'Creating secure checkout',
      WalletDepositStatusTone.progress,
    ),
    WalletDepositUiState.openingPayment => (
      'Opening payment',
      WalletDepositStatusTone.progress,
    ),
    WalletDepositUiState.confirmingDeposit => (
      'Confirming payment',
      WalletDepositStatusTone.progress,
    ),
    WalletDepositUiState.pending => (
      'Payment pending',
      WalletDepositStatusTone.info,
    ),
    WalletDepositUiState.failed => (
      'Couldn’t start payment',
      WalletDepositStatusTone.error,
    ),
    WalletDepositUiState.funded => (
      'Wallet funded',
      WalletDepositStatusTone.success,
    ),
    WalletDepositUiState.enteringAmount => (
      'Fund wallet',
      WalletDepositStatusTone.info,
    ),
  };
  messenger.showSnackBar(
    buildWalletDepositStatusSnackBar(
      title: title,
      message: message,
      tone: tone,
    ),
  );
}
