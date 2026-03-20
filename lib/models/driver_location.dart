class DriverLocation {
  const DriverLocation({
    required this.driverId,
    required this.lat,
    required this.lng,
  });

  final String driverId;
  final double lat;
  final double lng;

  Map<String, Object> toJson() {
    return {
      'driverId': driverId,
      'lat': lat,
      'lng': lng,
    };
  }
}

