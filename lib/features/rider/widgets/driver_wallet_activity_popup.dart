import 'dart:math' as math;

import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';

import '../../../services/wallet_read_model_service.dart';

class DriverWalletActivityPopup extends StatelessWidget {
  const DriverWalletActivityPopup({
    super.key,
    required this.itemsListenable,
    required this.isServerConfirmed,
    required this.onConfirm,
  });

  final ValueListenable<List<WalletTransactionReadModel>> itemsListenable;
  final bool isServerConfirmed;
  final VoidCallback onConfirm;

  static const _blue = Color(0xFF1473E6);

  @override
  Widget build(BuildContext context) {
    final mediaQuery = MediaQuery.of(context);
    final availableHeight = math.max(
      160.0,
      mediaQuery.size.height - mediaQuery.viewInsets.vertical - 160,
    );
    final contentWidth = math.min(
      400.0,
      math.max(240.0, mediaQuery.size.width - 68),
    );

    return ValueListenableBuilder<List<WalletTransactionReadModel>>(
      valueListenable: itemsListenable,
      builder: (context, items, _) {
        final summary = _ActivitySummary.from(items);
        final estimatedContentHeight =
            170.0 +
            (isServerConfirmed ? 0 : 58) +
            (items.length * 68.0) +
            math.max(0, items.length - 1);
        final contentHeight = math.min(
          math.min(560.0, availableHeight),
          math.max(160.0, estimatedContentHeight),
        );

        return AlertDialog(
          key: const ValueKey('driver-wallet-activity-popup'),
          backgroundColor: Colors.white,
          surfaceTintColor: Colors.transparent,
          elevation: 14,
          shadowColor: Colors.black.withValues(alpha: 0.24),
          insetPadding: const EdgeInsets.symmetric(
            horizontal: 14,
            vertical: 24,
          ),
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(30),
          ),
          contentPadding: const EdgeInsets.fromLTRB(20, 20, 20, 0),
          actionsPadding: const EdgeInsets.fromLTRB(20, 14, 20, 18),
          content: SizedBox(
            width: contentWidth,
            height: contentHeight,
            child: CustomScrollView(
              slivers: [
                SliverToBoxAdapter(
                  child: _PopupHeader(
                    summary: summary,
                    isServerConfirmed: isServerConfirmed,
                  ),
                ),
                SliverList(
                  delegate: SliverChildBuilderDelegate((context, index) {
                    if (index.isOdd) {
                      return const Divider(
                        height: 1,
                        thickness: 1,
                        color: Color(0xFFE3E7EC),
                      );
                    }
                    final item = items[index ~/ 2];
                    return _ActivityRow(item: item);
                  }, childCount: items.isEmpty ? 0 : (items.length * 2) - 1),
                ),
              ],
            ),
          ),
          actions: [
            SizedBox(
              width: double.infinity,
              child: TextButton(
                key: const ValueKey('driver-wallet-activity-confirm'),
                onPressed: onConfirm,
                style: TextButton.styleFrom(
                  backgroundColor: _blue,
                  foregroundColor: Colors.white,
                  disabledBackgroundColor: const Color(0xFF9BBDE7),
                  padding: const EdgeInsets.symmetric(vertical: 14),
                  minimumSize: const Size.fromHeight(52),
                  shape: RoundedRectangleBorder(
                    borderRadius: BorderRadius.circular(13),
                  ),
                  textStyle: const TextStyle(
                    fontSize: 18,
                    fontWeight: FontWeight.w700,
                  ),
                ),
                child: const Text('OK'),
              ),
            ),
          ],
        );
      },
    );
  }
}

class _PopupHeader extends StatelessWidget {
  const _PopupHeader({required this.summary, required this.isServerConfirmed});

  final _ActivitySummary summary;
  final bool isServerConfirmed;

  @override
  Widget build(BuildContext context) {
    return Column(
      children: [
        _StatusBurst(appearance: summary.appearance),
        const SizedBox(height: 8),
        Text(
          summary.title,
          key: const ValueKey('driver-wallet-activity-title'),
          textAlign: TextAlign.center,
          style: Theme.of(context).textTheme.headlineSmall?.copyWith(
            color: const Color(0xFF071024),
            fontSize: 25,
            height: 1.08,
            fontWeight: FontWeight.w800,
            letterSpacing: -0.6,
          ),
        ),
        const SizedBox(height: 4),
        if (summary.totalLabel != null)
          Text(
            summary.totalLabel!,
            key: const ValueKey('driver-wallet-activity-total'),
            textAlign: TextAlign.center,
            style: const TextStyle(
              color: Color(0xFF0A9B32),
              fontSize: 28,
              height: 1.05,
              fontWeight: FontWeight.w800,
              letterSpacing: -0.5,
            ),
          ),
        const SizedBox(height: 10),
        _StatusPill(appearance: summary.appearance),
        if (!isServerConfirmed) ...[
          const SizedBox(height: 12),
          const _CachedActivityNotice(),
        ],
        const SizedBox(height: 8),
      ],
    );
  }
}

class _ActivityRow extends StatelessWidget {
  const _ActivityRow({required this.item});

  final WalletTransactionReadModel item;

  @override
  Widget build(BuildContext context) {
    final appearance = _StatusAppearance.fromStatus(item.status);
    final credit = item.direction == WalletTransactionDirection.credit;
    final amountColor = credit
        ? const Color(0xFF0A9B32)
        : const Color(0xFFC62828);

    return ListTile(
      minVerticalPadding: 10,
      minLeadingWidth: 30,
      horizontalTitleGap: 12,
      contentPadding: const EdgeInsets.symmetric(horizontal: 2),
      leading: _RowStatusIcon(appearance: appearance),
      title: Text(
        _transactionTitle(item),
        maxLines: 1,
        overflow: TextOverflow.ellipsis,
        style: const TextStyle(
          color: Color(0xFF111827),
          fontSize: 17,
          height: 1.15,
          fontWeight: FontWeight.w700,
        ),
      ),
      subtitle: Padding(
        padding: const EdgeInsets.only(top: 2),
        child: Text(
          _relativeTimeLabel(context, item.createdAt, item.status),
          maxLines: 1,
          overflow: TextOverflow.ellipsis,
          style: const TextStyle(
            color: Color(0xFF657085),
            fontSize: 13,
            height: 1.2,
            fontWeight: FontWeight.w500,
          ),
        ),
      ),
      trailing: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 132),
        child: Text(
          '${credit ? '+' : '-'}₦${_formatPlainAmount(item.amountNaira)}',
          maxLines: 1,
          overflow: TextOverflow.ellipsis,
          textAlign: TextAlign.right,
          style: TextStyle(
            color: amountColor,
            fontSize: 21,
            height: 1,
            fontWeight: FontWeight.w800,
            letterSpacing: -0.4,
          ),
        ),
      ),
    );
  }
}

class _StatusBurst extends StatelessWidget {
  const _StatusBurst({required this.appearance});

  final _StatusAppearance appearance;

  @override
  Widget build(BuildContext context) {
    return Semantics(
      label: appearance.semanticLabel,
      image: true,
      child: ExcludeSemantics(
        child: SizedBox(
          width: 88,
          height: 72,
          child: CustomPaint(
            painter: _StatusBurstPainter(appearance.color),
            child: Center(
              child: Container(
                width: 48,
                height: 48,
                decoration: BoxDecoration(
                  color: appearance.color,
                  shape: BoxShape.circle,
                ),
                child: Icon(appearance.icon, color: Colors.white, size: 32),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class _StatusBurstPainter extends CustomPainter {
  const _StatusBurstPainter(this.color);

  final Color color;

  @override
  void paint(Canvas canvas, Size size) {
    final center = Offset(size.width / 2, size.height / 2);
    canvas.drawCircle(
      center,
      31,
      Paint()..color = color.withValues(alpha: 0.12),
    );

    final rayPaint = Paint()
      ..color = color
      ..strokeWidth = 3
      ..strokeCap = StrokeCap.round;
    for (final degrees in [-155.0, -125, -55, -25, 25, 155]) {
      final radians = degrees * math.pi / 180;
      final start = center + Offset(math.cos(radians), math.sin(radians)) * 38;
      final end = center + Offset(math.cos(radians), math.sin(radians)) * 45;
      canvas.drawLine(start, end, rayPaint);
    }
  }

  @override
  bool shouldRepaint(covariant _StatusBurstPainter oldDelegate) =>
      oldDelegate.color != color;
}

class _RowStatusIcon extends StatelessWidget {
  const _RowStatusIcon({required this.appearance});

  final _StatusAppearance appearance;

  @override
  Widget build(BuildContext context) {
    return Container(
      width: 28,
      height: 28,
      decoration: BoxDecoration(
        color: appearance.color,
        shape: BoxShape.circle,
      ),
      child: Icon(appearance.icon, color: Colors.white, size: 19),
    );
  }
}

class _StatusPill extends StatelessWidget {
  const _StatusPill({required this.appearance});

  final _StatusAppearance appearance;

  @override
  Widget build(BuildContext context) {
    return DecoratedBox(
      decoration: BoxDecoration(
        color: appearance.color.withValues(alpha: 0.12),
        borderRadius: BorderRadius.circular(999),
      ),
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 6),
        child: Text(
          appearance.label,
          style: TextStyle(
            color: appearance.color,
            fontSize: 14,
            height: 1,
            fontWeight: FontWeight.w700,
          ),
        ),
      ),
    );
  }
}

class _CachedActivityNotice extends StatelessWidget {
  const _CachedActivityNotice();

  @override
  Widget build(BuildContext context) {
    return Container(
      width: double.infinity,
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 9),
      decoration: BoxDecoration(
        color: const Color(0xFFF3F6FA),
        borderRadius: BorderRadius.circular(10),
      ),
      child: const Text(
        'Previously loaded activity. We will confirm it when connected.',
        textAlign: TextAlign.center,
        style: TextStyle(
          color: Color(0xFF5D6675),
          fontSize: 12,
          height: 1.3,
          fontWeight: FontWeight.w500,
        ),
      ),
    );
  }
}

class _ActivitySummary {
  const _ActivitySummary({
    required this.title,
    required this.totalLabel,
    required this.appearance,
  });

  factory _ActivitySummary.from(List<WalletTransactionReadModel> items) {
    final receivedPayments = items.every(
      (item) => item.kind == WalletTransactionKind.qrPaymentReceived,
    );
    final sameDirection =
        items.isNotEmpty &&
        items.every((item) => item.direction == items.first.direction);
    final total = items.fold<int>(0, (sum, item) => sum + item.amountNaira);
    final appearances = items
        .map((item) => _StatusAppearance.fromStatus(item.status))
        .toList(growable: false);
    final appearance = appearances.any((item) => item.isFailure)
        ? _StatusAppearance.failure
        : appearances.every((item) => item.isSuccess)
        ? _StatusAppearance.success
        : _StatusAppearance.processing;
    final count = items.length;

    return _ActivitySummary(
      title: receivedPayments
          ? '$count ${count == 1 ? 'Payment' : 'Payments'} Received'
          : '$count New ${count == 1 ? 'Transaction' : 'Transactions'}',
      totalLabel: sameDirection && items.isNotEmpty
          ? '₦${_formatPlainAmount(total)} total'
          : null,
      appearance: appearance,
    );
  }

  final String title;
  final String? totalLabel;
  final _StatusAppearance appearance;
}

class _StatusAppearance {
  const _StatusAppearance({
    required this.label,
    required this.semanticLabel,
    required this.color,
    required this.icon,
    required this.isSuccess,
    required this.isFailure,
  });

  static const success = _StatusAppearance(
    label: 'Successful',
    semanticLabel: 'Transactions successful',
    color: Color(0xFF0A9B32),
    icon: Icons.check_rounded,
    isSuccess: true,
    isFailure: false,
  );
  static const processing = _StatusAppearance(
    label: 'Processing',
    semanticLabel: 'Transactions processing',
    color: Color(0xFF1473E6),
    icon: Icons.schedule_rounded,
    isSuccess: false,
    isFailure: false,
  );
  static const failure = _StatusAppearance(
    label: 'Needs attention',
    semanticLabel: 'Some transactions need attention',
    color: Color(0xFFC62828),
    icon: Icons.priority_high_rounded,
    isSuccess: false,
    isFailure: true,
  );

  factory _StatusAppearance.fromStatus(String status) {
    return switch (status.trim().toLowerCase()) {
      'successful' || 'completed' || 'credited' => success,
      'failed' ||
      'reversed' ||
      'abandoned' ||
      'review_required' ||
      'needs review' ||
      'dispatch_failed' => failure,
      _ => processing,
    };
  }

  final String label;
  final String semanticLabel;
  final Color color;
  final IconData icon;
  final bool isSuccess;
  final bool isFailure;
}

String _transactionTitle(WalletTransactionReadModel item) {
  final counterpartyName = item.counterpartyName?.trim();
  return switch (item.kind) {
    WalletTransactionKind.deposit => 'Wallet deposit',
    WalletTransactionKind.qrPaymentReceived =>
      counterpartyName == null || counterpartyName.isEmpty
          ? 'Payment received'
          : counterpartyName,
    WalletTransactionKind.withdrawal => 'Withdrawal',
    WalletTransactionKind.qrPaymentSent =>
      counterpartyName == null || counterpartyName.isEmpty
          ? 'Payment sent'
          : counterpartyName,
  };
}

String _relativeTimeLabel(
  BuildContext context,
  DateTime? createdAt,
  String fallbackStatus,
) {
  if (createdAt == null) return _sentenceCase(fallbackStatus);
  final now = DateTime.now();
  final localCreatedAt = createdAt.toLocal();
  final difference = now.difference(localCreatedAt);
  if (difference.isNegative || difference.inSeconds < 10) return 'Just now';
  if (difference.inMinutes < 1) return '${difference.inSeconds} sec ago';
  if (difference.inHours < 1) {
    final minutes = difference.inMinutes;
    return '$minutes ${minutes == 1 ? 'min' : 'mins'} ago';
  }
  if (difference.inDays < 1) {
    final hours = difference.inHours;
    return '$hours ${hours == 1 ? 'hour' : 'hours'} ago';
  }
  if (difference.inDays < 7) {
    final days = difference.inDays;
    return '$days ${days == 1 ? 'day' : 'days'} ago';
  }
  final date = MaterialLocalizations.of(
    context,
  ).formatMediumDate(localCreatedAt);
  final time = TimeOfDay.fromDateTime(localCreatedAt).format(context);
  return '$date, $time';
}

String _sentenceCase(String value) {
  final normalized = value.trim().replaceAll('_', ' ');
  if (normalized.isEmpty) return 'Status unavailable';
  return '${normalized[0].toUpperCase()}${normalized.substring(1)}';
}

String _formatPlainAmount(int amount) {
  final negative = amount < 0;
  final digits = amount.abs().toString();
  final buffer = StringBuffer();
  for (var i = 0; i < digits.length; i += 1) {
    final indexFromRight = digits.length - i;
    buffer.write(digits[i]);
    if (indexFromRight > 1 && indexFromRight % 3 == 1) buffer.write(',');
  }
  return negative ? '-$buffer' : buffer.toString();
}
