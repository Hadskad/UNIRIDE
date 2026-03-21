class DriverLocation {
  const DriverLocation({
    required this.driverId,
    required this.lat,
    required this.lng,
    this.available,
  });

  final String driverId;
  final double lat;
  final double lng;
  final bool? available;

  Map<String, Object> toJson() {
    final map = <String, Object>{
      'driverId': driverId,
      'lat': lat,
      'lng': lng,
    };
    final a = available;
    if (a != null) map['available'] = a;
    return map;
  }
}
