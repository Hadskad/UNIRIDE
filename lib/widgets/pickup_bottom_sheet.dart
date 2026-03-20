import 'package:flutter/material.dart';

class PickupBottomSheet extends StatelessWidget {
  const PickupBottomSheet({
    super.key,
    required this.name,
    required this.latitude,
    required this.longitude,
    required this.onConfirm,
  });

  final String name;
  final double latitude;
  final double longitude;
  final VoidCallback onConfirm;

  @override
  Widget build(BuildContext context) {
    final lat = latitude.toStringAsFixed(4);
    final lng = longitude.toStringAsFixed(4);

    return SafeArea(
      child: Padding(
        padding: const EdgeInsets.fromLTRB(16, 8, 16, 16),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text('Pickup Location', style: Theme.of(context).textTheme.titleSmall),
            const SizedBox(height: 6),
            Text(
              name,
              style: Theme.of(context).textTheme.titleMedium,
              maxLines: 2,
              overflow: TextOverflow.ellipsis,
            ),
            const SizedBox(height: 6),
            Text('Lat: $lat   Lng: $lng', style: Theme.of(context).textTheme.bodySmall),
            const SizedBox(height: 14),
            FilledButton(
              onPressed: onConfirm,
              child: const Text('Confirm Pickup'),
            ),
          ],
        ),
      ),
    );
  }
}
