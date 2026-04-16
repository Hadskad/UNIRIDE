import 'package:flutter/material.dart';

import '../services/driver_location_service.dart';

class DriverTrackingPanel extends StatelessWidget {
  const DriverTrackingPanel({
    super.key,
    required this.summary,
    this.compact = false,
  });

  final DriverTrackingSummary summary;
  final bool compact;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final style = _panelStyle(summary.tone, scheme);

    return Container(
      padding: EdgeInsets.fromLTRB(
        14,
        compact ? 12 : 14,
        14,
        compact ? 12 : 14,
      ),
      decoration: BoxDecoration(
        color: style.background,
        borderRadius: BorderRadius.circular(18),
        border: Border.all(color: style.border),
      ),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Container(
            width: 36,
            height: 36,
            decoration: BoxDecoration(
              color: style.iconBackground,
              borderRadius: BorderRadius.circular(12),
            ),
            child: Icon(style.icon, color: style.iconColor, size: 20),
          ),
          const SizedBox(width: 12),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  summary.headline,
                  style: Theme.of(context).textTheme.titleSmall?.copyWith(
                    fontWeight: FontWeight.w900,
                    color: style.textColor,
                  ),
                ),
                const SizedBox(height: 4),
                Text(
                  summary.detail,
                  style: Theme.of(context).textTheme.bodySmall?.copyWith(
                    height: 1.35,
                    fontWeight: FontWeight.w700,
                    color: style.subtleTextColor,
                  ),
                ),
                if (summary.showBackgroundNotice) ...[
                  const SizedBox(height: 8),
                  Text(
                    'Android keeps an ongoing notification visible while driver location sharing stays active.',
                    style: Theme.of(context).textTheme.labelSmall?.copyWith(
                      fontWeight: FontWeight.w800,
                      color: style.subtleTextColor,
                    ),
                  ),
                ],
              ],
            ),
          ),
        ],
      ),
    );
  }

  _DriverTrackingPanelStyle _panelStyle(
    DriverTrackingSummaryTone tone,
    ColorScheme scheme,
  ) {
    return switch (tone) {
      DriverTrackingSummaryTone.inactive => _DriverTrackingPanelStyle(
        icon: Icons.toggle_off_outlined,
        background: Colors.white,
        border: scheme.outlineVariant,
        iconBackground: Colors.black.withValues(alpha: 0.06),
        iconColor: Colors.black.withValues(alpha: 0.65),
        textColor: Colors.black.withValues(alpha: 0.82),
        subtleTextColor: Colors.black.withValues(alpha: 0.62),
      ),
      DriverTrackingSummaryTone.progress => _DriverTrackingPanelStyle(
        icon: Icons.sync,
        background: const Color(0xFFF2F7FD),
        border: const Color(0xFFB7D1F0),
        iconBackground: const Color(0xFFDCEAF9),
        iconColor: const Color(0xFF0B4F9B),
        textColor: const Color(0xFF0B3F80),
        subtleTextColor: const Color(0xFF2B5D8E),
      ),
      DriverTrackingSummaryTone.live => _DriverTrackingPanelStyle(
        icon: Icons.verified_rounded,
        background: const Color(0xFFF1FBF3),
        border: const Color(0xFFB9E5C0),
        iconBackground: const Color(0xFFDDF5E1),
        iconColor: const Color(0xFF1F8C3A),
        textColor: const Color(0xFF1C6E31),
        subtleTextColor: const Color(0xFF2E7D44),
      ),
      DriverTrackingSummaryTone.warning => _DriverTrackingPanelStyle(
        icon: Icons.warning_amber_rounded,
        background: const Color(0xFFFFF7EC),
        border: const Color(0xFFF5D18C),
        iconBackground: const Color(0xFFFFE8BF),
        iconColor: const Color(0xFF9A5A00),
        textColor: const Color(0xFF7C4700),
        subtleTextColor: const Color(0xFF8D5B12),
      ),
      DriverTrackingSummaryTone.error => _DriverTrackingPanelStyle(
        icon: Icons.error_outline,
        background: const Color(0xFFFFF1F1),
        border: const Color(0xFFF0BCBC),
        iconBackground: const Color(0xFFFFDEDE),
        iconColor: const Color(0xFFB42318),
        textColor: const Color(0xFF912018),
        subtleTextColor: const Color(0xFF9F2D24),
      ),
    };
  }
}

class _DriverTrackingPanelStyle {
  const _DriverTrackingPanelStyle({
    required this.icon,
    required this.background,
    required this.border,
    required this.iconBackground,
    required this.iconColor,
    required this.textColor,
    required this.subtleTextColor,
  });

  final IconData icon;
  final Color background;
  final Color border;
  final Color iconBackground;
  final Color iconColor;
  final Color textColor;
  final Color subtleTextColor;
}
