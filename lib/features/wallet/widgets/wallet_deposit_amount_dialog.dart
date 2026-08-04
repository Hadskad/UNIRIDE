import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../../../app/uniride_theme.dart';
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
          decoration: BoxDecoration(
            color: Colors.white,
            borderRadius: BorderRadius.circular(14),
          ),
          child: Padding(
            padding: const EdgeInsets.fromLTRB(20, 17, 20, 20),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Row(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            'Enter Amount',
                            style: Theme.of(context).textTheme.titleMedium
                                ?.copyWith(
                                  color: Colors.black,
                                  fontWeight: FontWeight.w800,
                                  height: 1.2,
                                ),
                          ),
                          const SizedBox(height: 8),
                          Text(
                            'Enter the amount you want to deposit.',
                            style: Theme.of(context).textTheme.bodySmall
                                ?.copyWith(
                                  color: const Color(0xFF61656B),
                                  fontWeight: FontWeight.w500,
                                  height: 1.2,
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
                    color: Colors.black,
                    fontWeight: FontWeight.w700,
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
                Text(
                  "If you can't find Indulge MFB bank, search for Nuvion MFB instead, during the payment process.",
                  style: Theme.of(context).textTheme.bodySmall?.copyWith(
                    color: Colors.red,
                    fontWeight: FontWeight.w800,
                    height: 1.25,
                  ),
                ),
                if (_previewAmount != null &&
                    _validateAmount(_previewAmount) == null) ...[
                  const SizedBox(height: 12),
                  _DepositFeePreview(amountNaira: _previewAmount!),
                ],
                const SizedBox(height: 24),
                SizedBox(
                  height: 53,
                  child: FilledButton(
                    onPressed: _submit,
                    style: FilledButton.styleFrom(
                      backgroundColor: UnirideTheme.splashBlueTop,
                      foregroundColor: Colors.white,
                      elevation: 0,
                      shape: RoundedRectangleBorder(
                        borderRadius: BorderRadius.circular(6),
                      ),
                      textStyle: const TextStyle(
                        fontSize: 16,
                        fontWeight: FontWeight.w800,
                      ),
                    ),
                    child: const Text('Next'),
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
      color: const Color(0xFF4B5563),
      fontWeight: FontWeight.w600,
      height: 1.25,
    );

    return DecoratedBox(
      decoration: BoxDecoration(
        color: const Color(0xFFF8FAFC),
        borderRadius: BorderRadius.circular(6),
        border: Border.all(color: const Color(0xFFE5E7EB)),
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
      color: const Color(0xFFF2F2F2),
      shape: const CircleBorder(),
      child: InkWell(
        customBorder: const CircleBorder(),
        onTap: onPressed,
        child: const SizedBox(
          width: 30,
          height: 30,
          child: Icon(Icons.close_rounded, color: Color(0xFF4B5563), size: 21),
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
          color: Colors.black,
          fontWeight: FontWeight.w700,
        ),
        decoration: InputDecoration(
          prefixIcon: const Padding(
            padding: EdgeInsets.only(left: 12, right: 6),
            child: Text(
              '\u20A6',
              style: TextStyle(
                color: UnirideTheme.splashBlueTop,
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
          fillColor: Colors.white,
          errorText: errorText,
          errorMaxLines: 1,
          enabledBorder: _fieldBorder(const Color(0xFF9DB4D4)),
          focusedBorder: _fieldBorder(UnirideTheme.splashBlueTop),
          errorBorder: _fieldBorder(Colors.red.shade600),
          focusedErrorBorder: _fieldBorder(Colors.red.shade700),
        ),
      ),
    );
  }

  OutlineInputBorder _fieldBorder(Color color) {
    return OutlineInputBorder(
      borderRadius: BorderRadius.circular(5),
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
