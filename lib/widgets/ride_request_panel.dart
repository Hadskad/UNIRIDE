import 'package:flutter/material.dart';

import '../app/uniride_theme.dart';
import '../models/map_location.dart';
import '../ui/schedule_options.dart';
import 'destination_selector.dart';
import 'selection_field.dart';

class RideRequestPanel extends StatelessWidget {
  const RideRequestPanel({
    super.key,
    required this.selectedPickup,
    required this.selectedDestination,
    required this.destinationOptions,
    required this.scheduleEnabled,
    required this.scheduleDateOptions,
    required this.selectedScheduleDate,
    required this.scheduleOptions,
    required this.selectedScheduleTime,
    required this.sharedRide,
    required this.seatCount,
    required this.sharedSeatCapacity,
    required this.onChangePickup,
    required this.onSharedRideChanged,
    required this.onSeatCountChanged,
    required this.onScheduleEnabledChanged,
    required this.onScheduleDateChanged,
    required this.onScheduleTimeChanged,
    required this.onSelectedDestination,
    required this.onRequestRide,
    this.compactLayout = false,
    this.veryCompactLayout = false,
    this.requestButtonHeight = 68,
    this.requestButtonLabel = 'Request Ride',
    this.requestButtonHelperText,
  });

  final MapLocation? selectedPickup;
  final MapLocation? selectedDestination;
  final List<MapLocation> destinationOptions;
  final bool scheduleEnabled;
  final List<ScheduleDateOption> scheduleDateOptions;
  final String? selectedScheduleDate;
  final List<String> scheduleOptions;
  final String? selectedScheduleTime;
  final bool sharedRide;
  final int seatCount;
  final int sharedSeatCapacity;
  final VoidCallback onChangePickup;
  final ValueChanged<bool> onSharedRideChanged;
  final ValueChanged<int> onSeatCountChanged;
  final ValueChanged<bool> onScheduleEnabledChanged;
  final ValueChanged<String?> onScheduleDateChanged;
  final ValueChanged<String?> onScheduleTimeChanged;
  final ValueChanged<MapLocation> onSelectedDestination;
  final VoidCallback? onRequestRide;
  final bool compactLayout;
  final bool veryCompactLayout;
  final double requestButtonHeight;
  final String requestButtonLabel;
  final String? requestButtonHelperText;

  @override
  Widget build(BuildContext context) {
    final canRequest = selectedPickup != null && selectedDestination != null;
    final seatCapacity = sharedSeatCapacity < 1 ? 1 : sharedSeatCapacity;
    final selectedSeatCount = seatCount.clamp(1, seatCapacity).toInt();
    final fieldIconExtent = veryCompactLayout
        ? 42.0
        : compactLayout
        ? 46.0
        : 50.0;
    final fieldVerticalPadding = veryCompactLayout
        ? 6.0
        : compactLayout
        ? 8.0
        : 12.0;
    final fieldIconSize = veryCompactLayout ? 22.0 : 25.0;
    final labelFontSize = veryCompactLayout ? 12.0 : 14.0;
    final valueFontSize = veryCompactLayout ? 14.0 : 16.0;
    final cardPadding = veryCompactLayout
        ? const EdgeInsets.fromLTRB(16, 8, 16, 12)
        : compactLayout
        ? const EdgeInsets.fromLTRB(18, 10, 18, 14)
        : const EdgeInsets.fromLTRB(20, 14, 20, 18);
    final segmentHeight = veryCompactLayout
        ? 40.0
        : compactLayout
        ? 43.0
        : 47.0;
    final panelGap = veryCompactLayout
        ? 8.0
        : compactLayout
        ? 10.0
        : 14.0;
    final segmentTopGap = veryCompactLayout ? 8.0 : 12.0;
    final scheduleIconExtent = veryCompactLayout
        ? 42.0
        : compactLayout
        ? 46.0
        : 50.0;
    final scheduleIconSize = veryCompactLayout ? 22.0 : 25.0;
    final schedulePadding = veryCompactLayout
        ? const EdgeInsets.fromLTRB(16, 8, 16, 8)
        : compactLayout
        ? const EdgeInsets.fromLTRB(18, 10, 18, 10)
        : const EdgeInsets.fromLTRB(18, 14, 18, 14);

    return Padding(
      padding: EdgeInsets.zero,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          _PanelCard(
            padding: cardPadding,
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                SelectionField(
                  icon: Icons.location_on,
                  label: 'Pickup',
                  value: selectedPickup?.name ?? '',
                  onTap: onChangePickup,
                  iconExtent: fieldIconExtent,
                  verticalPadding: fieldVerticalPadding,
                  iconSize: fieldIconSize,
                  labelFontSize: labelFontSize,
                  valueFontSize: valueFontSize,
                ),
                const Divider(
                  height: 1,
                  indent: 22,
                  endIndent: 22,
                  color: Color(0xFFEDEFF4),
                ),
                DestinationSelector(
                  selected: selectedDestination,
                  onSelected: onSelectedDestination,
                  destinations: destinationOptions,
                  fieldIconExtent: fieldIconExtent,
                  fieldVerticalPadding: fieldVerticalPadding,
                  fieldIconSize: fieldIconSize,
                  fieldLabelFontSize: labelFontSize,
                  fieldValueFontSize: valueFontSize,
                ),
                SizedBox(height: segmentTopGap),
                _RideTypePicker(
                  sharedRide: sharedRide,
                  onChanged: onSharedRideChanged,
                  height: segmentHeight,
                  compactLayout: compactLayout || veryCompactLayout,
                ),
                if (sharedRide) ...[
                  SizedBox(height: segmentTopGap),
                  DropdownButtonFormField<int>(
                    initialValue: selectedSeatCount,
                    decoration: InputDecoration(
                      isDense: true,
                      labelText: 'Seats',
                      fillColor: const Color(0xFFF7F8FA),
                      border: OutlineInputBorder(
                        borderRadius: BorderRadius.circular(14),
                        borderSide: BorderSide.none,
                      ),
                      enabledBorder: OutlineInputBorder(
                        borderRadius: BorderRadius.circular(14),
                        borderSide: BorderSide.none,
                      ),
                    ),
                    items: List.generate(
                      seatCapacity,
                      (index) => DropdownMenuItem(
                        value: index + 1,
                        child: Text(
                          '${index + 1} seat${index == 0 ? '' : 's'}',
                        ),
                      ),
                    ),
                    onChanged: (value) {
                      if (value != null) onSeatCountChanged(value);
                    },
                  ),
                ],
              ],
            ),
          ),
          SizedBox(height: panelGap),
          _PanelCard(
            padding: schedulePadding,
            child: Column(
              children: [
                Row(
                  children: [
                    Container(
                      width: scheduleIconExtent,
                      height: scheduleIconExtent,
                      decoration: const BoxDecoration(
                        color: Color(0xFFEFF4FF),
                        shape: BoxShape.circle,
                      ),
                      child: Icon(
                        Icons.schedule_rounded,
                        color: UnirideTheme.splashBlueTop,
                        size: scheduleIconSize,
                      ),
                    ),
                    const SizedBox(width: 16),
                    Expanded(
                      child: Text(
                        'Schedule ride',
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(
                          color: const Color(0xFF172033),
                          fontSize: veryCompactLayout ? 14 : 16,
                          fontWeight: FontWeight.w700,
                        ),
                      ),
                    ),
                    Switch(
                      value: scheduleEnabled,
                      onChanged: onScheduleEnabledChanged,
                      materialTapTargetSize: MaterialTapTargetSize.shrinkWrap,
                    ),
                  ],
                ),
                if (scheduleEnabled) ...[
                  SizedBox(height: panelGap),
                  Row(
                    children: [
                      Expanded(
                        child: DropdownButtonFormField<String>(
                          key: ValueKey<String?>(
                            'schedule-day-${selectedScheduleDate ?? 'none'}',
                          ),
                          initialValue: selectedScheduleDate,
                          isExpanded: true,
                          decoration: _scheduleInputDecoration('Day'),
                          items: scheduleDateOptions
                              .map(
                                (option) => DropdownMenuItem<String>(
                                  value: option.value,
                                  child: Text(
                                    option.label,
                                    overflow: TextOverflow.ellipsis,
                                  ),
                                ),
                              )
                              .toList(),
                          onChanged: onScheduleDateChanged,
                        ),
                      ),
                      const SizedBox(width: 10),
                      Expanded(
                        child: DropdownButtonFormField<String>(
                          key: ValueKey<String?>(
                            'schedule-time-${selectedScheduleDate ?? 'none'}-${selectedScheduleTime ?? 'none'}',
                          ),
                          initialValue: selectedScheduleTime,
                          isExpanded: true,
                          decoration: _scheduleInputDecoration('Time'),
                          items: scheduleOptions
                              .map(
                                (value) => DropdownMenuItem<String>(
                                  value: value,
                                  child: Text(
                                    value,
                                    overflow: TextOverflow.ellipsis,
                                  ),
                                ),
                              )
                              .toList(),
                          onChanged: onScheduleTimeChanged,
                        ),
                      ),
                    ],
                  ),
                ],
              ],
            ),
          ),
          SizedBox(height: panelGap),
          SizedBox(
            height: requestButtonHeight,
            child: FilledButton(
              onPressed: canRequest ? onRequestRide : null,
              style: FilledButton.styleFrom(
                backgroundColor: UnirideTheme.splashBlueTop,
                foregroundColor: Colors.white,
                disabledBackgroundColor: UnirideTheme.splashBlueTop.withValues(
                  alpha: 0.42,
                ),
                disabledForegroundColor: Colors.white.withValues(alpha: 0.78),
                shape: RoundedRectangleBorder(
                  borderRadius: BorderRadius.circular(15),
                ),
                textStyle: const TextStyle(
                  fontSize: 18,
                  fontWeight: FontWeight.w900,
                ),
              ),
              child: Text(requestButtonLabel),
            ),
          ),
          if (requestButtonHelperText?.trim().isNotEmpty == true) ...[
            const SizedBox(height: 8),
            Text(
              requestButtonHelperText!.trim(),
              textAlign: TextAlign.center,
              style: Theme.of(context).textTheme.bodySmall?.copyWith(
                color: const Color(0xFF475569),
                fontWeight: FontWeight.w700,
              ),
            ),
          ],
        ],
      ),
    );
  }

  static InputDecoration _scheduleInputDecoration(String label) {
    return InputDecoration(
      isDense: true,
      labelText: label,
      contentPadding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
      fillColor: const Color(0xFFF7F8FA),
      border: OutlineInputBorder(
        borderRadius: BorderRadius.circular(14),
        borderSide: BorderSide.none,
      ),
      enabledBorder: OutlineInputBorder(
        borderRadius: BorderRadius.circular(14),
        borderSide: BorderSide.none,
      ),
    );
  }
}

class _PanelCard extends StatelessWidget {
  const _PanelCard({
    required this.child,
    this.padding = const EdgeInsets.fromLTRB(20, 14, 20, 18),
  });

  final Widget child;
  final EdgeInsetsGeometry padding;

  @override
  Widget build(BuildContext context) {
    return DecoratedBox(
      decoration: BoxDecoration(
        color: Colors.white,
        borderRadius: BorderRadius.circular(22),
        boxShadow: [
          BoxShadow(
            color: Colors.black.withValues(alpha: 0.08),
            blurRadius: 18,
            offset: const Offset(0, 8),
          ),
        ],
      ),
      child: Padding(padding: padding, child: child),
    );
  }
}

class _RideTypePicker extends StatelessWidget {
  const _RideTypePicker({
    required this.sharedRide,
    required this.onChanged,
    required this.height,
    required this.compactLayout,
  });

  final bool sharedRide;
  final ValueChanged<bool> onChanged;
  final double height;
  final bool compactLayout;

  @override
  Widget build(BuildContext context) {
    return Container(
      height: height,
      padding: const EdgeInsets.all(3),
      decoration: BoxDecoration(
        color: const Color(0xFFF0F0F0),
        borderRadius: BorderRadius.circular(999),
      ),
      child: Row(
        children: [
          _RideTypeSegment(
            selected: sharedRide,
            icon: Icons.groups_outlined,
            label: 'Shared',
            onTap: () => onChanged(true),
            compactLayout: compactLayout,
          ),
          _RideTypeSegment(
            selected: !sharedRide,
            icon: Icons.person,
            label: 'Private',
            onTap: () => onChanged(false),
            compactLayout: compactLayout,
          ),
        ],
      ),
    );
  }
}

class _RideTypeSegment extends StatelessWidget {
  const _RideTypeSegment({
    required this.selected,
    required this.icon,
    required this.label,
    required this.onTap,
    required this.compactLayout,
  });

  final bool selected;
  final IconData icon;
  final String label;
  final VoidCallback onTap;
  final bool compactLayout;

  @override
  Widget build(BuildContext context) {
    final color = selected
        ? UnirideTheme.splashBlueTop
        : const Color(0xFF5D636F);

    return Expanded(
      child: Material(
        color: selected ? const Color(0xFFE7EDFF) : Colors.transparent,
        borderRadius: BorderRadius.circular(999),
        child: InkWell(
          onTap: onTap,
          borderRadius: BorderRadius.circular(999),
          child: Center(
            child: Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                Icon(icon, color: color, size: 22),
                SizedBox(width: compactLayout ? 6 : 8),
                Flexible(
                  child: Text(
                    label,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(
                      color: color,
                      fontSize: compactLayout ? 14 : 15,
                      fontWeight: selected ? FontWeight.w900 : FontWeight.w700,
                    ),
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
