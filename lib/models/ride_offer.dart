class RideOffer {
  const RideOffer({
    required this.id,
    required this.pickupName,
    required this.pickupLat,
    required this.pickupLng,
    required this.destLat,
    required this.destLng,
    required this.destinationName,
  });

  final String id;
  final String pickupName;
  final double pickupLat;
  final double pickupLng;
  final double destLat;
  final double destLng;
  final String destinationName;

  static RideOffer fromJson(Map<Object?, Object?> json) {
    return RideOffer(
      id: (json['id'] ?? '').toString(),
      pickupName: (json['pickupName'] ?? '').toString(),
      pickupLat: _asDouble(json['pickupLat']),
      pickupLng: _asDouble(json['pickupLng']),
      destLat: _asDouble(json['destLat']),
      destLng: _asDouble(json['destLng']),
      destinationName: (json['destinationName'] ?? '').toString(),
    );
  }

  static double _asDouble(Object? value) {
    if (value is num) return value.toDouble();
    return double.tryParse((value ?? '').toString()) ?? 0.0;
  }
}
