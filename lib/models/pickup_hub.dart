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
    return PickupHub(
      id: (json['id'] ?? '').toString(),
      name: (json['name'] ?? '').toString(),
      latitude: (json['lat'] as num?)?.toDouble() ?? 0,
      longitude: (json['lng'] as num?)?.toDouble() ?? 0,
      enabled: _boolValue(json['enabled'], defaultValue: true),
      pickupEnabled: _boolValue(json['pickupEnabled'], defaultValue: true),
      destinationEnabled: _boolValue(json['destinationEnabled'], defaultValue: true),
      sortOrder: (json['sortOrder'] as num?)?.toInt() ?? 0,
    );
  }

  Map<String, dynamic> toJson() {
    return {
      'id': id,
      'name': name,
      'lat': latitude,
      'lng': longitude,
      'enabled': enabled,
      'pickupEnabled': pickupEnabled,
      'destinationEnabled': destinationEnabled,
      'sortOrder': sortOrder,
    };
  }

  static bool _boolValue(
    dynamic value, {
    required bool defaultValue,
  }) {
    if (value is bool) return value;
    if (value is num) return value != 0;
    if (value is String) {
      final normalized = value.trim().toLowerCase();
      if (normalized == 'true') return true;
      if (normalized == 'false') return false;
      if (normalized == '1') return true;
      if (normalized == '0') return false;
    }
    return defaultValue;
  }
}
