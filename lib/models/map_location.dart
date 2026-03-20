import 'package:latlong2/latlong.dart';

class MapLocation {
  const MapLocation({
    required this.id,
    required this.name,
    required this.latitude,
    required this.longitude,
    this.createdAtMs = 0,
  });

  final String id;
  final String name;
  final double latitude;
  final double longitude;
  final int createdAtMs;

  LatLng get point => LatLng(latitude, longitude);

  Map<String, dynamic> toJson() => {
        'id': id,
        'name': name,
        'lat': latitude,
        'lng': longitude,
        'createdAtMs': createdAtMs,
      };

  factory MapLocation.fromJson(Map<String, dynamic> json) {
    final lat = (json['lat'] as num?)?.toDouble() ?? 0;
    final lng = (json['lng'] as num?)?.toDouble() ?? 0;
    return MapLocation(
      id: (json['id'] ?? '').toString(),
      name: (json['name'] ?? '').toString(),
      latitude: lat,
      longitude: lng,
      createdAtMs: (json['createdAtMs'] as num?)?.toInt() ?? 0,
    );
  }
}
