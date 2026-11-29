import 'package:flutter/material.dart';

Future<bool> showPhoneNumberConfirmationDialog({
  required BuildContext context,
  required String phoneNumber,
}) async {
  final confirmed = await showDialog<bool>(
    context: context,
    barrierColor: Colors.black.withValues(alpha: 0.68),
    builder: (context) =>
        _PhoneNumberConfirmationDialog(phoneNumber: phoneNumber),
  );
  return confirmed == true;
}

class _PhoneNumberConfirmationDialog extends StatelessWidget {
  const _PhoneNumberConfirmationDialog({required this.phoneNumber});

  final String phoneNumber;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return AlertDialog(
      scrollable: true,
      icon: Container(
        width: 52,
        height: 52,
        decoration: BoxDecoration(
          color: const Color(0xFF0878E8).withValues(alpha: 0.1),
          borderRadius: BorderRadius.circular(16),
        ),
        child: const Icon(
          Icons.phone_iphone_rounded,
          color: Color(0xFF0878E8),
          size: 28,
        ),
      ),
      title: const Text(
        'Is this phone number correct?',
        textAlign: TextAlign.center,
      ),
      content: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Semantics(
            label: 'Phone number $phoneNumber',
            child: Container(
              width: double.infinity,
              padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 14),
              decoration: BoxDecoration(
                color: const Color(0xFF0878E8).withValues(alpha: 0.08),
                borderRadius: BorderRadius.circular(14),
                border: Border.all(
                  color: const Color(0xFF0878E8).withValues(alpha: 0.24),
                ),
              ),
              child: Directionality(
                textDirection: TextDirection.ltr,
                child: Text(
                  phoneNumber,
                  key: const ValueKey('phone-confirmation-number'),
                  textAlign: TextAlign.center,
                  style: theme.textTheme.titleLarge?.copyWith(
                    color: const Color(0xFF072552),
                    fontWeight: FontWeight.w800,
                    letterSpacing: 0.2,
                  ),
                ),
              ),
            ),
          ),
          const SizedBox(height: 16),
          Text(
            '',
            textAlign: TextAlign.center,
            style: theme.textTheme.bodyMedium?.copyWith(
              color: const Color(0xFF526581),
              height: 1.4,
            ),
          ),
          const SizedBox(height: 8),
          Text(
            'Standard SMS rates may apply.',
            textAlign: TextAlign.center,
            style: theme.textTheme.bodySmall?.copyWith(
              color: const Color(0xFF66758D),
            ),
          ),
        ],
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.of(context).pop(false),
          child: const Text('Edit number'),
        ),
        FilledButton.icon(
          onPressed: () => Navigator.of(context).pop(true),
          icon: const Icon(Icons.check_rounded, size: 18),
          label: const Text('Yes, continue'),
        ),
      ],
    );
  }
}
