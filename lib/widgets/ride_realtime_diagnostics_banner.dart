import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../models/realtime/recovery_reason.dart';
import '../services/ride_realtime_service.dart';

class RideRealtimeDiagnosticsBanner extends StatelessWidget {
  const RideRealtimeDiagnosticsBanner({super.key});

  static const bool _enabled =
      !kReleaseMode ||
      String.fromEnvironment('APP_ENV') == 'staging' ||
      String.fromEnvironment('APP_ENV') == 'development';

  @override
  Widget build(BuildContext context) {
    if (!_enabled) return const SizedBox.shrink();

    final realtime = context.watch<RideRealtimeService>();
    final state = realtime.subscriptionState.name;
    final colors = _colorsForState(state);
    final theme = Theme.of(context);
    final topic = realtime.currentTopic?.trim();
    final recoveryReason = realtime.lastRecoveryReason?.label ?? 'none';
    final recoveryTrigger = realtime.lastRecoveryTrigger ?? 'none';

    final lines = <String>[
      realtime.subscriptionMessage,
      if (topic != null && topic.isNotEmpty) topic,
      'lastRealtimeDeliveryMessage=${realtime.lastRealtimeDeliveryMessage}',
      'lastRealtimeFailureMessage=${realtime.lastRealtimeFailureMessage}',
      'snapshotFallbackEnabled=${realtime.snapshotFallbackEnabled}',
      'studentFallbackPollingActive=${realtime.studentFallbackPollingActive}',
      'lastSnapshotRecoveryMessage=${realtime.lastSnapshotRecoveryMessage}',
      'lastRecoveryReason=$recoveryReason',
      'lastRecoveryTrigger=$recoveryTrigger',
    ];

    return Container(
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color: colors.$1,
        borderRadius: BorderRadius.circular(18),
        border: Border.all(color: colors.$2, width: 1.2),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            state,
            style: theme.textTheme.titleMedium?.copyWith(
              color: colors.$3,
              fontWeight: FontWeight.w900,
              letterSpacing: 0.4,
            ),
          ),
          const SizedBox(height: 6),
          SelectableText(
            lines.join('\n'),
            style: theme.textTheme.bodySmall?.copyWith(
              color: colors.$3.withValues(alpha: 0.92),
              fontWeight: FontWeight.w800,
              height: 1.35,
            ),
          ),
        ],
      ),
    );
  }

  (Color, Color, Color) _colorsForState(String value) {
    switch (value) {
      case 'subscribed':
        return (
          const Color(0xFFE9F8ED),
          const Color(0xFFB2E0BC),
          const Color(0xFF166534),
        );
      case 'starting':
        return (
          const Color(0xFFFFF5D8),
          const Color(0xFFE9D08A),
          const Color(0xFF7A4E00),
        );
      case 'failed':
        return (
          const Color(0xFFFFE6E6),
          const Color(0xFFE5A6A6),
          const Color(0xFF8B1E1E),
        );
      case 'couldNotStart':
      case 'disconnected':
      case 'notStarted':
        return (
          const Color(0xFFEAEAF2),
          const Color(0xFFC9CAD9),
          const Color(0xFF35384A),
        );
      default:
        return (
          const Color(0xFFEAEAF2),
          const Color(0xFFC9CAD9),
          const Color(0xFF35384A),
        );
    }
  }
}
