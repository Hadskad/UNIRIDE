import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

enum WalletPinDialogMode { setup, change, confirm }

class WalletPinDialogResult {
  const WalletPinDialogResult._({this.pin, this.currentPin, this.newPin});

  factory WalletPinDialogResult.confirm(String pin) {
    return WalletPinDialogResult._(pin: pin);
  }

  factory WalletPinDialogResult.setup(String newPin) {
    return WalletPinDialogResult._(newPin: newPin);
  }

  factory WalletPinDialogResult.change({
    required String currentPin,
    required String newPin,
  }) {
    return WalletPinDialogResult._(currentPin: currentPin, newPin: newPin);
  }

  final String? pin;
  final String? currentPin;
  final String? newPin;
}

class WalletPinDialog extends StatefulWidget {
  const WalletPinDialog({
    super.key,
    required this.mode,
    required this.title,
    required this.actionLabel,
    this.message,
  });

  final WalletPinDialogMode mode;
  final String title;
  final String actionLabel;
  final String? message;

  bool get requiresCurrentPin => mode == WalletPinDialogMode.change;

  bool get requiresConfirmation =>
      mode == WalletPinDialogMode.setup || mode == WalletPinDialogMode.change;

  @override
  State<WalletPinDialog> createState() => _WalletPinDialogState();
}

class _WalletPinDialogState extends State<WalletPinDialog> {
  final GlobalKey<FormState> _formKey = GlobalKey<FormState>();
  final TextEditingController _pinController = TextEditingController();
  final TextEditingController _currentPinController = TextEditingController();
  final TextEditingController _newPinController = TextEditingController();
  final TextEditingController _confirmPinController = TextEditingController();

  AutovalidateMode _autovalidateMode = AutovalidateMode.disabled;

  @override
  void dispose() {
    _pinController.dispose();
    _currentPinController.dispose();
    _newPinController.dispose();
    _confirmPinController.dispose();
    super.dispose();
  }

  void _submit() {
    final formState = _formKey.currentState;
    if (formState == null || !formState.validate()) {
      setState(() => _autovalidateMode = AutovalidateMode.onUserInteraction);
      return;
    }

    switch (widget.mode) {
      case WalletPinDialogMode.confirm:
        Navigator.of(
          context,
        ).pop(WalletPinDialogResult.confirm(_pinController.text.trim()));
        return;
      case WalletPinDialogMode.setup:
        Navigator.of(
          context,
        ).pop(WalletPinDialogResult.setup(_newPinController.text.trim()));
        return;
      case WalletPinDialogMode.change:
        Navigator.of(context).pop(
          WalletPinDialogResult.change(
            currentPin: _currentPinController.text.trim(),
            newPin: _newPinController.text.trim(),
          ),
        );
        return;
    }
  }

  String? _validatePin(String? value, {required String emptyMessage}) {
    final normalized = value?.trim() ?? '';
    if (normalized.isEmpty) return emptyMessage;
    if (!RegExp(r'^[0-9]{4}$').hasMatch(normalized)) {
      return 'Wallet PIN must be exactly 4 digits.';
    }
    return null;
  }

  String? _validateConfirmPin(String? value) {
    final normalized = value?.trim() ?? '';
    if (normalized.isEmpty) return 'Confirm your new wallet PIN.';
    if (normalized != _newPinController.text.trim()) {
      return 'New wallet PINs do not match.';
    }
    return null;
  }

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      title: Text(widget.title),
      content: Form(
        key: _formKey,
        autovalidateMode: _autovalidateMode,
        child: SingleChildScrollView(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              if (widget.message != null) ...[
                Text(widget.message!),
                const SizedBox(height: 14),
              ],
              if (widget.mode == WalletPinDialogMode.confirm)
                _PinTextField(
                  controller: _pinController,
                  label: 'Wallet PIN',
                  autofocus: true,
                  onSubmitted: (_) => _submit(),
                  validator: (value) => _validatePin(
                    value,
                    emptyMessage: 'Enter your wallet PIN.',
                  ),
                ),
              if (widget.requiresCurrentPin) ...[
                _PinTextField(
                  controller: _currentPinController,
                  label: 'Current Wallet PIN',
                  autofocus: true,
                  onSubmitted: (_) => FocusScope.of(context).nextFocus(),
                  validator: (value) => _validatePin(
                    value,
                    emptyMessage: 'Enter your current wallet PIN.',
                  ),
                ),
                const SizedBox(height: 12),
              ],
              if (widget.mode != WalletPinDialogMode.confirm)
                _PinTextField(
                  controller: _newPinController,
                  label: 'New Wallet PIN',
                  autofocus: !widget.requiresCurrentPin,
                  onChanged: (_) {
                    if (_confirmPinController.text.isNotEmpty) {
                      _formKey.currentState?.validate();
                    }
                  },
                  onSubmitted: (_) => widget.requiresConfirmation
                      ? FocusScope.of(context).nextFocus()
                      : _submit(),
                  validator: (value) => _validatePin(
                    value,
                    emptyMessage: widget.mode == WalletPinDialogMode.setup
                        ? 'Enter a new wallet PIN.'
                        : 'Enter your new wallet PIN.',
                  ),
                ),
              if (widget.requiresConfirmation) ...[
                const SizedBox(height: 12),
                _PinTextField(
                  controller: _confirmPinController,
                  label: 'Confirm New Wallet PIN',
                  onSubmitted: (_) => _submit(),
                  validator: _validateConfirmPin,
                ),
              ],
            ],
          ),
        ),
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.of(context).pop(),
          child: const Text('Cancel'),
        ),
        FilledButton(onPressed: _submit, child: Text(widget.actionLabel)),
      ],
    );
  }
}

class _PinTextField extends StatelessWidget {
  const _PinTextField({
    required this.controller,
    required this.label,
    required this.validator,
    required this.onSubmitted,
    this.onChanged,
    this.autofocus = false,
  });

  final TextEditingController controller;
  final String label;
  final String? Function(String?) validator;
  final ValueChanged<String> onSubmitted;
  final ValueChanged<String>? onChanged;
  final bool autofocus;

  @override
  Widget build(BuildContext context) {
    return TextFormField(
      controller: controller,
      autofocus: autofocus,
      obscureText: true,
      maxLength: 4,
      keyboardType: TextInputType.number,
      textInputAction: TextInputAction.done,
      inputFormatters: [FilteringTextInputFormatter.digitsOnly],
      decoration: InputDecoration(labelText: label, counterText: ''),
      validator: validator,
      onChanged: onChanged,
      onFieldSubmitted: onSubmitted,
    );
  }
}
