class PickupHub {
  const PickupHub({
    required this.id,
    required this.name,
    required this.latitude,
    required this.longitude,
    this.enabled = true,
    this.pickupEnabled = true,
    this.destinationEnabled = true,
    this.sortOrder = 0,
  });

  final String id;
  final String name;
  final double latitude;
  final double longitude;
  final bool enabled;
  final bool pickupEnabled;
  final bool destinationEnabled;
  final int sortOrder;

  factory PickupHub.fromJson(Map<String, dynamic> json) {
    final lat = (json['lat'] as num?)?.toDouble() ?? 0;
    final lng = (json['lng'] as num?)?.toDouble() ?? 0;
    return PickupHub(
      id: (json['id'] ?? '').toString(),
      name: (json['name'] ?? '').toString(),
      latitude: lat,
      longitude: lng,
      enabled: json['enabled'] is bool ? json['enabled'] as bool : true,
      pickupEnabled: json['pickupEnabled'] is bool ? json['pickupEnabled'] as bool : true,
      destinationEnabled:
          json['destinationEnabled'] is bool ? json['destinationEnabled'] as bool : true,
      sortOrder: (json['sortOrder'] as num?)?.toInt() ?? 0,
    );
  }
}
