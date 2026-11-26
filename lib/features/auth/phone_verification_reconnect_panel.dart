import 'package:flutter/material.dart';

class PhoneVerificationReconnectPanel extends StatelessWidget {
  const PhoneVerificationReconnectPanel({
    super.key,
    required this.isOnline,
    required this.onRetry,
  });

  final bool isOnline;
  final VoidCallback onRetry;

  @override
  Widget build(BuildContext context) {
    return Padding(
      key: const ValueKey('phone-verification-retry'),
      padding: const EdgeInsets.symmetric(vertical: 8),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Container(
            padding: const EdgeInsets.all(16),
            decoration: BoxDecoration(
              color: const Color(0xFFFFF7ED),
              borderRadius: BorderRadius.circular(16),
              border: Border.all(color: const Color(0xFFFED7AA)),
            ),
            child: Column(
              children: [
                Icon(
                  isOnline
                      ? Icons.cloud_done_outlined
                      : Icons.cloud_off_outlined,
                  color: const Color(0xFFC2410C),
                  size: 34,
                ),
                const SizedBox(height: 10),
                Text(
                  isOnline ? 'Connection restored' : 'Connection interrupted',
                  textAlign: TextAlign.center,
                  style: const TextStyle(
                    color: Color(0xFF7C2D12),
                    fontSize: 16,
                    fontWeight: FontWeight.w800,
                  ),
                ),
                const SizedBox(height: 6),
                Text(
                  isOnline
                      ? 'Try requesting the verification code again.'
                      : 'Reconnect to the internet, then try again.',
                  textAlign: TextAlign.center,
                  style: const TextStyle(
                    color: Color(0xFF9A3412),
                    fontWeight: FontWeight.w600,
                  ),
                ),
              ],
            ),
          ),
          const SizedBox(height: 16),
          FilledButton.icon(
            onPressed: isOnline ? onRetry : null,
            icon: const Icon(Icons.refresh_rounded),
            label: const Text('Try again'),
          ),
        ],
      ),
    );
  }
}
