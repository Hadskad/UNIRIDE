class RemotePickupPoint {
  const RemotePickupPoint({
    required this.id,
    required this.name,
    required this.latitude,
    required this.longitude,
    required this.createdAtMs,
  });

  final String id;
  final String name;
  final double latitude;
  final double longitude;
  final int createdAtMs;

  Map<String, dynamic> toJson() => {
        'id': id,
        'name': name,
        'lat': latitude,
        'lng': longitude,
        'createdAtMs': createdAtMs,
      };

  factory RemotePickupPoint.fromJson(Map<String, dynamic> json) {
    final lat = (json['lat'] as num?)?.toDouble() ?? 0;
    final lng = (json['lng'] as num?)?.toDouble() ?? 0;
    return RemotePickupPoint(
      id: (json['id'] ?? '').toString(),
      name: (json['name'] ?? '').toString(),
      latitude: lat,
      longitude: lng,
      createdAtMs: (json['createdAtMs'] as num?)?.toInt() ??
          // Server payload uses `createdAt`.
          (json['createdAt'] as num?)?.toInt() ??
          0,
    );
  }
}

