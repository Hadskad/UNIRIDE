import 'package:flutter/material.dart';

import '../models/map_location.dart';
import 'destination_selector.dart';
import 'selection_field.dart';

class RideRequestPanel extends StatelessWidget {
  const RideRequestPanel({
    super.key,
    required this.selectedPickup,
    required this.selectedDestination,
    required this.destinationOptions,
    required this.scheduleEnabled,
    required this.scheduleOptions,
    required this.selectedScheduleTime,
    required this.sharedRide,
    required this.seatCount,
    required this.sharedSeatCapacity,
    required this.onChangePickup,
    required this.onSharedRideChanged,
    required this.onSeatCountChanged,
    required this.onScheduleEnabledChanged,
    required this.onScheduleTimeChanged,
    required this.onSelectedDestination,
    required this.onRequestRide,
  });

  final MapLocation? selectedPickup;
  final MapLocation? selectedDestination;
  final List<MapLocation> destinationOptions;
  final bool scheduleEnabled;
  final List<String> scheduleOptions;
  final String? selectedScheduleTime;
  final bool sharedRide;
  final int seatCount;
  final int sharedSeatCapacity;
  final VoidCallback onChangePickup;
  final ValueChanged<bool> onSharedRideChanged;
  final ValueChanged<int> onSeatCountChanged;
  final ValueChanged<bool> onScheduleEnabledChanged;
  final ValueChanged<String?> onScheduleTimeChanged;
  final ValueChanged<MapLocation> onSelectedDestination;
  final VoidCallback? onRequestRide;

  @override
  Widget build(BuildContext context) {
    final canRequest = selectedPickup != null && selectedDestination != null;
    final seatCapacity = sharedSeatCapacity < 1 ? 1 : sharedSeatCapacity;
    final selectedSeatCount = seatCount.clamp(1, seatCapacity).toInt();

    return Padding(
      padding: const EdgeInsets.fromLTRB(12, 12, 12, 0),
      child: Card(
        elevation: 10,
        shadowColor: Colors.black.withValues(alpha: 0.25),
        color: Colors.white.withValues(alpha: 0.1),
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(18),
          side: BorderSide(color: Colors.white.withValues(alpha: 0.14)),
        ),
        child: Padding(
          padding: const EdgeInsets.fromLTRB(14, 14, 14, 14),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              SelectionField(
                icon: Icons.place,
                label: 'Pickup',
                value: selectedPickup?.name ?? '',
                onTap: onChangePickup,
              ),
              const SizedBox(height: 10),
              DestinationSelector(
                selected: selectedDestination,
                onSelected: onSelectedDestination,
                destinations: destinationOptions,
              ),
              const SizedBox(height: 10),
              SegmentedButton<bool>(
                segments: const [
                  ButtonSegment(value: false, label: Text('Private')),
                  ButtonSegment(value: true, label: Text('Shared')),
                ],
                selected: {sharedRide},
                onSelectionChanged: (next) => onSharedRideChanged(next.first),
              ),
              if (sharedRide) ...[
                const SizedBox(height: 10),
                DropdownButtonFormField<int>(
                  initialValue: selectedSeatCount,
                  decoration: InputDecoration(
                    isDense: true,
                    labelText: 'Seats',
                    fillColor: Colors.white.withValues(alpha: 0.94),
                    border: OutlineInputBorder(
                      borderRadius: BorderRadius.circular(12),
                    ),
                  ),
                  items: List.generate(
                    seatCapacity,
                    (index) => DropdownMenuItem(
                      value: index + 1,
                      child: Text('${index + 1} seat${index == 0 ? '' : 's'}'),
                    ),
                  ),
                  onChanged: (value) {
                    if (value != null) onSeatCountChanged(value);
                  },
                ),
              ],
              if (!sharedRide) ...[
                const SizedBox(height: 10),
                Row(
                  children: [
                    Transform.scale(
                      scale: 0.86,
                      child: Switch(
                        value: scheduleEnabled,
                        onChanged: onScheduleEnabledChanged,
                        materialTapTargetSize: MaterialTapTargetSize.shrinkWrap,
                      ),
                    ),
                    const SizedBox(width: 4),
                    Expanded(
                      child: Text(
                        'Schedule Ride',
                        style: Theme.of(context).textTheme.titleSmall?.copyWith(
                          color: Colors.white,
                          fontWeight: FontWeight.w800,
                        ),
                      ),
                    ),
                    if (scheduleEnabled)
                      SizedBox(
                        width: 150,
                        child: DropdownButtonFormField<String>(
                          initialValue: selectedScheduleTime,
                          isExpanded: true,
                          decoration: InputDecoration(
                            isDense: true,
                            contentPadding: const EdgeInsets.symmetric(
                              horizontal: 12,
                              vertical: 10,
                            ),
                            fillColor: Colors.white.withValues(alpha: 0.94),
                            border: OutlineInputBorder(
                              borderRadius: BorderRadius.circular(12),
                              borderSide: BorderSide.none,
                            ),
                          ),
                          hint: const Text('Time'),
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
              const SizedBox(height: 12),
              SizedBox(
                height: 48,
                child: FilledButton(
                  onPressed: canRequest ? onRequestRide : null,
                  child: const Text('Request Ride'),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
