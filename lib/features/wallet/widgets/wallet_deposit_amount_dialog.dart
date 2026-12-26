import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../wallet_deposit_commission.dart';

Future<int?> showWalletDepositAmountDialog(
  BuildContext context, {
  int minAmountNaira = 120,
  int? maxAmountNaira,
}) {
  return showDialog<int>(
    context: context,
    barrierColor: Colors.black.withValues(alpha: 0.68),
    builder: (_) => _WalletDepositAmountDialog(
      minAmountNaira: minAmountNaira,
      maxAmountNaira: maxAmountNaira,
    ),
  );
}

class _WalletDepositAmountDialog extends StatefulWidget {
  const _WalletDepositAmountDialog({
    required this.minAmountNaira,
    required this.maxAmountNaira,
  });

  final int minAmountNaira;
  final int? maxAmountNaira;

  @override
  State<_WalletDepositAmountDialog> createState() =>
      _WalletDepositAmountDialogState();
}

class _WalletDepositAmountDialogState
    extends State<_WalletDepositAmountDialog> {
  final TextEditingController _amountController = TextEditingController();
  String? _errorText;
  int? _previewAmount;

  @override
  void dispose() {
    _amountController.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return Dialog(
      alignment: Alignment.center,
      insetPadding: const EdgeInsets.symmetric(horizontal: 12),
      backgroundColor: Colors.transparent,
      elevation: 0,
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 430),
        child: DecoratedBox(
          key: const ValueKey('wallet-deposit-amount-dialog'),
          decoration: BoxDecoration(
            gradient: const LinearGradient(
              begin: Alignment.topCenter,
              end: Alignment.bottomCenter,
              colors: [Color(0xFFFFFFFF), Color(0xFFF3F8FF)],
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
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Row(
                  crossAxisAlignment: CrossAxisAlignment.center,
                  children: [
                    Container(
                      width: 50,
                      height: 50,
                      decoration: BoxDecoration(
                        color: const Color(0xFFE4F2FF),
                        borderRadius: BorderRadius.circular(15),
                      ),
                      child: const Icon(
                        Icons.account_balance_wallet_outlined,
                        color: Color(0xFF0878E8),
                        size: 28,
                      ),
                    ),
                    const SizedBox(width: 14),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            'Enter Amount',
                            style: Theme.of(context).textTheme.titleLarge
                                ?.copyWith(
                                  color: const Color(0xFF071B45),
                                  fontWeight: FontWeight.w900,
                                  height: 1.2,
                                  letterSpacing: -0.3,
                                ),
                          ),
                          const SizedBox(height: 8),
                          Text(
                            'Enter the amount you want to deposit.',
                            style: Theme.of(context).textTheme.bodySmall
                                ?.copyWith(
                                  color: const Color(0xFF6D7D9F),
                                  fontWeight: FontWeight.w500,
                                  height: 1.35,
                                ),
                          ),
                        ],
                      ),
                    ),
                    const SizedBox(width: 12),
                    _DialogCloseButton(
                      onPressed: () => Navigator.of(context).pop(),
                    ),
                  ],
                ),
                const SizedBox(height: 24),
                Text(
                  'Amount',
                  style: Theme.of(context).textTheme.labelMedium?.copyWith(
                    color: const Color(0xFF071B45),
                    fontWeight: FontWeight.w800,
                  ),
                ),
                const SizedBox(height: 8),
                _AmountField(
                  controller: _amountController,
                  errorText: _errorText,
                  onChanged: (_) {
                    final amount = int.tryParse(_amountController.text.trim());
                    setState(() {
                      _errorText = null;
                      _previewAmount = amount;
                    });
                  },
                  onSubmitted: _submit,
                ),
                const SizedBox(height: 10),
                Container(
                  padding: const EdgeInsets.all(12),
                  decoration: BoxDecoration(
                    color: const Color(0xFFFFF5E8),
                    borderRadius: BorderRadius.circular(13),
                    border: Border.all(color: const Color(0xFFF4D4AA)),
                  ),
                  child: Row(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      const Icon(
                        Icons.info_outline_rounded,
                        color: Color(0xFFBE650F),
                        size: 20,
                      ),
                      const SizedBox(width: 9),
                      Expanded(
                        child: Text(
                          "If you can't find Indulge MFB bank, search for Nuvion MFB instead, during the payment process.",
                          style: Theme.of(context).textTheme.bodySmall
                              ?.copyWith(
                                color: const Color(0xFF80501E),
                                fontWeight: FontWeight.w700,
                                height: 1.35,
                              ),
                        ),
                      ),
                    ],
                  ),
                ),
                if (_previewAmount != null &&
                    _validateAmount(_previewAmount) == null) ...[
                  const SizedBox(height: 12),
                  _DepositFeePreview(amountNaira: _previewAmount!),
                ],
                const SizedBox(height: 24),
                DecoratedBox(
                  decoration: BoxDecoration(
                    gradient: const LinearGradient(
                      colors: [Color(0xFF1598F5), Color(0xFF0065DC)],
                    ),
                    borderRadius: BorderRadius.circular(17),
                    boxShadow: const [
                      BoxShadow(
                        color: Color(0x3D0878E8),
                        blurRadius: 20,
                        offset: Offset(0, 8),
                      ),
                    ],
                  ),
                  child: FilledButton.icon(
                    onPressed: _submit,
                    icon: const Icon(Icons.arrow_forward_rounded),
                    style: FilledButton.styleFrom(
                      backgroundColor: Colors.transparent,
                      foregroundColor: Colors.white,
                      elevation: 0,
                      minimumSize: const Size.fromHeight(58),
                      shape: RoundedRectangleBorder(
                        borderRadius: BorderRadius.circular(17),
                      ),
                      textStyle: const TextStyle(
                        fontSize: 16,
                        fontWeight: FontWeight.w800,
                      ),
                    ),
                    label: const Text('Next'),
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }

  void _submit() {
    final amount = int.tryParse(_amountController.text.trim());
    final errorText = _validateAmount(amount);
    if (errorText != null) {
      setState(() => _errorText = errorText);
      return;
    }
    Navigator.of(context).pop(amount);
  }

  String? _validateAmount(int? amount) {
    if (amount == null) {
      return 'Enter a valid amount.';
    }
    if (amount < widget.minAmountNaira) {
      return 'Minimum deposit is \u20A6${_formatPlainAmount(widget.minAmountNaira)}.';
    }
    final maxAmount = widget.maxAmountNaira;
    if (maxAmount != null && amount > maxAmount) {
      return 'Maximum deposit is \u20A6${_formatPlainAmount(maxAmount)}.';
    }
    return null;
  }
}

class _DepositFeePreview extends StatelessWidget {
  const _DepositFeePreview({required this.amountNaira});

  final int amountNaira;

  @override
  Widget build(BuildContext context) {
    final breakdown = calculateWalletDepositFeeBreakdown(amountNaira);
    final textStyle = Theme.of(context).textTheme.bodySmall?.copyWith(
      color: const Color(0xFF526887),
      fontWeight: FontWeight.w600,
      height: 1.25,
    );

    return DecoratedBox(
      decoration: BoxDecoration(
        color: const Color(0xFFEAF4FF),
        borderRadius: BorderRadius.circular(13),
        border: Border.all(color: const Color(0xFFCFE3FA)),
      ),
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          mainAxisSize: MainAxisSize.min,
          children: [
            Text(
              'Wallet credit: \u20A6${_formatPlainAmount(breakdown.creditedAmountNaira)}',
              style: textStyle,
            ),
          ],
        ),
      ),
    );
  }
}

class _DialogCloseButton extends StatelessWidget {
  const _DialogCloseButton({required this.onPressed});

  final VoidCallback onPressed;

  @override
  Widget build(BuildContext context) {
    return Material(
      color: const Color(0xFFF4F8FF),
      shape: const CircleBorder(),
      child: InkWell(
        customBorder: const CircleBorder(),
        onTap: onPressed,
        child: const SizedBox(
          width: 30,
          height: 30,
          child: Icon(Icons.close_rounded, color: Color(0xFF071B45), size: 21),
        ),
      ),
    );
  }
}

class _AmountField extends StatelessWidget {
  const _AmountField({
    required this.controller,
    required this.errorText,
    required this.onChanged,
    required this.onSubmitted,
  });

  final TextEditingController controller;
  final String? errorText;
  final ValueChanged<String> onChanged;
  final VoidCallback onSubmitted;

  @override
  Widget build(BuildContext context) {
    return SizedBox(
      height: errorText == null ? 54 : 78,
      child: TextField(
        controller: controller,
        autofocus: true,
        keyboardType: TextInputType.number,
        textInputAction: TextInputAction.done,
        inputFormatters: [FilteringTextInputFormatter.digitsOnly],
        onChanged: onChanged,
        onSubmitted: (_) => onSubmitted(),
        style: Theme.of(context).textTheme.titleMedium?.copyWith(
          color: const Color(0xFF071B45),
          fontWeight: FontWeight.w700,
        ),
        decoration: InputDecoration(
          prefixIcon: const Padding(
            padding: EdgeInsets.only(left: 12, right: 6),
            child: Text(
              '\u20A6',
              style: TextStyle(
                color: Color(0xFF0878E8),
                fontSize: 18,
                fontWeight: FontWeight.w900,
              ),
            ),
          ),
          prefixIconConstraints: const BoxConstraints(
            minWidth: 0,
            minHeight: 0,
          ),
          suffixText: '.00',
          suffixStyle: Theme.of(context).textTheme.titleMedium?.copyWith(
            color: const Color(0xFF9CA3AF),
            fontWeight: FontWeight.w600,
          ),
          contentPadding: const EdgeInsets.symmetric(
            horizontal: 12,
            vertical: 15,
          ),
          filled: true,
          fillColor: Colors.white.withValues(alpha: 0.88),
          errorText: errorText,
          errorMaxLines: 1,
          enabledBorder: _fieldBorder(const Color(0xFFB7CAE9)),
          focusedBorder: _fieldBorder(const Color(0xFF0878E8)),
          errorBorder: _fieldBorder(Colors.red.shade600),
          focusedErrorBorder: _fieldBorder(Colors.red.shade700),
        ),
      ),
    );
  }

  OutlineInputBorder _fieldBorder(Color color) {
    return OutlineInputBorder(
      borderRadius: BorderRadius.circular(14),
      borderSide: BorderSide(color: color, width: 1.2),
    );
  }
}

String _formatPlainAmount(int amount) {
  final digits = amount.abs().toString();
  final buffer = StringBuffer();

  for (var i = 0; i < digits.length; i += 1) {
    final indexFromRight = digits.length - i;
    buffer.write(digits[i]);
    if (indexFromRight > 1 && indexFromRight % 3 == 1) {
      buffer.write(',');
    }
  }

  final value = buffer.toString();
  return amount < 0 ? '-$value' : value;
}
