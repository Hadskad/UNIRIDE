import 'package:flutter/material.dart';

import '../app/uniride_theme.dart';

class SelectionField extends StatelessWidget {
  const SelectionField({
    super.key,
    required this.icon,
    required this.label,
    required this.value,
    required this.onTap,
    this.enabled = true,
    this.trailing,
    this.iconExtent = 50,
    this.verticalPadding = 12,
    this.iconSize = 25,
    this.labelFontSize = 14,
    this.valueFontSize = 16,
  });

  final IconData icon;
  final String label;
  final String value;
  final VoidCallback? onTap;
  final bool enabled;
  final Widget? trailing;
  final double iconExtent;
  final double verticalPadding;
  final double iconSize;
  final double labelFontSize;
  final double valueFontSize;

  @override
  Widget build(BuildContext context) {
    final effectiveOnTap = enabled ? onTap : null;
    final valueIsPlaceholder = value.trim().isEmpty;

    return Material(
      color: Colors.white,
      borderRadius: BorderRadius.circular(18),
      child: InkWell(
        borderRadius: BorderRadius.circular(18),
        onTap: effectiveOnTap,
        child: Padding(
          padding: EdgeInsets.symmetric(
            horizontal: 4,
            vertical: verticalPadding,
          ),
          child: Row(
            children: [
              Container(
                width: iconExtent,
                height: iconExtent,
                decoration: const BoxDecoration(
                  color: Color(0xFFEFF4FF),
                  shape: BoxShape.circle,
                ),
                child: Icon(
                  icon,
                  color: UnirideTheme.splashBlueTop,
                  size: iconSize,
                ),
              ),
              const SizedBox(width: 16),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      label,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(
                        fontWeight: FontWeight.w500,
                        color: const Color(0xFF7D8490),
                        fontSize: labelFontSize,
                      ),
                    ),
                    SizedBox(height: verticalPadding < 9 ? 3 : 5),
                    Text(
                      valueIsPlaceholder ? 'Tap to choose' : value,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(
                        fontWeight: FontWeight.w900,
                        color: const Color(0xFF172033),
                        fontSize: valueFontSize,
                      ),
                    ),
                  ],
                ),
              ),
              const SizedBox(width: 10),
              trailing ??
                  Icon(
                    enabled
                        ? Icons.chevron_right_rounded
                        : Icons.hourglass_empty,
                    color: const Color(0xFF101828),
                    size: 25,
                  ),
            ],
          ),
        ),
      ),
    );
  }
}
