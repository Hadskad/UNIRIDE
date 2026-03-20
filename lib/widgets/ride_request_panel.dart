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
    required this.onChangePickup,
    required this.onSelectedDestination,
    required this.onRequestRide,
  });

  final MapLocation? selectedPickup;
  final MapLocation? selectedDestination;
  final List<MapLocation> destinationOptions;
  final VoidCallback onChangePickup;
  final ValueChanged<MapLocation> onSelectedDestination;
  final VoidCallback onRequestRide;

  @override
  Widget build(BuildContext context) {
    final canRequest = selectedPickup != null && selectedDestination != null;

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
