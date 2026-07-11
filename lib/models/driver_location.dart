class DriverLocation {
  const DriverLocation({
    required this.driverId,
    required this.lat,
    required this.lng,
    this.available,
    this.sampledAtMs,
    this.accuracyMeters,
    this.receivedAtMs,
    this.isKeepalive,
    this.heartbeatAtMs,
  });

  final String driverId;
  final double lat;
  final double lng;
  final bool? available;
  final int? sampledAtMs;
  final double? accuracyMeters;
  final int? receivedAtMs;
  final bool? isKeepalive;
  final int? heartbeatAtMs;

  DriverLocation copyWith({
    String? driverId,
    double? lat,
    double? lng,
    bool? available,
    int? sampledAtMs,
    double? accuracyMeters,
    int? receivedAtMs,
    bool? isKeepalive,
    int? heartbeatAtMs,
  }) {
    return DriverLocation(
      driverId: driverId ?? this.driverId,
      lat: lat ?? this.lat,
      lng: lng ?? this.lng,
      available: available ?? this.available,
      sampledAtMs: sampledAtMs ?? this.sampledAtMs,
      accuracyMeters: accuracyMeters ?? this.accuracyMeters,
      receivedAtMs: receivedAtMs ?? this.receivedAtMs,
      isKeepalive: isKeepalive ?? this.isKeepalive,
      heartbeatAtMs: heartbeatAtMs ?? this.heartbeatAtMs,
    );
  }

  Map<String, Object> toJson() {
    final map = <String, Object>{'driverId': driverId, 'lat': lat, 'lng': lng};
    final a = available;
    if (a != null) map['available'] = a;
    final sampledAt = sampledAtMs;
    if (sampledAt != null) map['sampledAtMs'] = sampledAt;
    final accuracy = accuracyMeters;
    if (accuracy != null && accuracy.isFinite) map['accuracyMeters'] = accuracy;
    final keepalive = isKeepalive;
    if (keepalive != null) map['isKeepalive'] = keepalive;
    final heartbeatAt = heartbeatAtMs;
    if (heartbeatAt != null) map['heartbeatAtMs'] = heartbeatAt;
    return map;
  }

  Map<String, Object?> toStorageJson() {
    return {
      'driverId': driverId,
      'lat': lat,
      'lng': lng,
      'available': available,
      'sampledAtMs': sampledAtMs,
      'accuracyMeters': accuracyMeters,
      'receivedAtMs': receivedAtMs,
      'isKeepalive': isKeepalive,
      'heartbeatAtMs': heartbeatAtMs,
    };
  }

  factory DriverLocation.fromJson(Map<String, dynamic> json) {
    double? asDouble(Object? value) {
      if (value is num) return value.toDouble();
      return double.tryParse((value ?? '').toString());
    }

    int? asInt(Object? value) {
      if (value is int) return value;
      if (value is num) return value.toInt();
      return int.tryParse((value ?? '').toString());
    }

    final driverId = (json['driverId'] ?? '').toString().trim();
    final lat = asDouble(json['lat']);
    final lng = asDouble(json['lng']);
    if (driverId.isEmpty || lat == null || lng == null) {
      throw const FormatException('Invalid driver location payload.');
    }

    final availableRaw = json['available'];
    final available = switch (availableRaw) {
      bool value => value,
      String value => value.trim().toLowerCase() == 'true',
      num value => value != 0,
      _ => null,
    };

    return DriverLocation(
      driverId: driverId,
      lat: lat,
      lng: lng,
      available: available,
      sampledAtMs: asInt(json['sampledAtMs'] ?? json['sampledAt']),
      accuracyMeters: asDouble(json['accuracyMeters']),
      receivedAtMs: asInt(json['receivedAtMs'] ?? json['updatedAt']),
      isKeepalive: switch (json['isKeepalive']) {
        bool value => value,
        String value => value.trim().toLowerCase() == 'true',
        num value => value != 0,
        _ => null,
      },
      heartbeatAtMs: asInt(json['heartbeatAtMs']),
    );
  }
}
