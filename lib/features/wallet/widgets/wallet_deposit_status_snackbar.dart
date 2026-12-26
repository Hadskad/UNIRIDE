import 'package:flutter/material.dart';

enum WalletDepositStatusTone { progress, info, warning, error, success }

SnackBar buildWalletDepositStatusSnackBar({
  required String title,
  required String message,
  required WalletDepositStatusTone tone,
}) {
  final (icon, accent, paleAccent) = switch (tone) {
    WalletDepositStatusTone.progress => (
      Icons.sync_rounded,
      const Color(0xFF0878E8),
      const Color(0xFFE3F1FF),
    ),
    WalletDepositStatusTone.info => (
      Icons.info_outline_rounded,
      const Color(0xFF0878E8),
      const Color(0xFFE3F1FF),
    ),
    WalletDepositStatusTone.warning => (
      Icons.support_agent_rounded,
      const Color(0xFFE27A16),
      const Color(0xFFFFEEDB),
    ),
    WalletDepositStatusTone.error => (
      Icons.close_rounded,
      const Color(0xFFD84A4A),
      const Color(0xFFFFE8E8),
    ),
    WalletDepositStatusTone.success => (
      Icons.check_rounded,
      const Color(0xFF0878E8),
      const Color(0xFFE3F1FF),
    ),
  };
  final progress = tone == WalletDepositStatusTone.progress;

  return SnackBar(
    backgroundColor: Colors.transparent,
    elevation: 0,
    behavior: SnackBarBehavior.floating,
    margin: const EdgeInsets.fromLTRB(14, 0, 14, 16),
    padding: EdgeInsets.zero,
    duration: progress
        ? const Duration(minutes: 1)
        : const Duration(seconds: 6),
    content: Semantics(
      container: true,
      liveRegion: true,
      child: Container(
        key: const ValueKey('wallet-deposit-status-banner'),
        padding: const EdgeInsets.fromLTRB(14, 13, 16, 13),
        decoration: BoxDecoration(
          color: const Color(0xFFFAFCFF),
          borderRadius: BorderRadius.circular(18),
          border: Border.all(color: const Color(0xFFD3E2F5)),
          boxShadow: const [
            BoxShadow(
              color: Color(0x2B071B45),
              blurRadius: 24,
              offset: Offset(0, 10),
            ),
          ],
        ),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.center,
          children: [
            Container(
              width: 44,
              height: 44,
              decoration: BoxDecoration(
                color: paleAccent,
                borderRadius: BorderRadius.circular(13),
              ),
              alignment: Alignment.center,
              child: progress
                  ? SizedBox.square(
                      dimension: 21,
                      child: CircularProgressIndicator(
                        strokeWidth: 2.6,
                        strokeCap: StrokeCap.round,
                        color: accent,
                      ),
                    )
                  : Icon(icon, color: accent, size: 25),
            ),
            const SizedBox(width: 13),
            Expanded(
              child: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    title,
                    style: const TextStyle(
                      color: Color(0xFF071B45),
                      fontSize: 15,
                      fontWeight: FontWeight.w900,
                    ),
                  ),
                  const SizedBox(height: 3),
                  Text(
                    message,
                    style: const TextStyle(
                      color: Color(0xFF6D7D9F),
                      fontSize: 13,
                      height: 1.3,
                      fontWeight: FontWeight.w600,
                    ),
                  ),
                ],
              ),
            ),
          ],
        ),
      ),
    ),
  );
}
