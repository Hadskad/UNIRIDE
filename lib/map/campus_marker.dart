import 'package:flutter/material.dart';

class CampusMarker extends StatelessWidget {
  const CampusMarker({
    super.key,
    required this.latitude,
    required this.longitude,
    required this.name,
    required this.onTap,
    this.isSelected = false,
  });

  final double latitude;
  final double longitude;
  final String name;
  final VoidCallback onTap;
  final bool isSelected;

  @override
  Widget build(BuildContext context) {
    final color = isSelected ? Colors.red : Colors.teal;
    return Semantics(
      label: name,
      button: true,
      child: GestureDetector(
        onTap: onTap,
        child: Icon(Icons.location_on, color: color, size: 34),
      ),
    );
  }
}
