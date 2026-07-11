class RideOffer {
  const RideOffer({
    required this.id,
    required this.pickupName,
    required this.pickupLat,
    required this.pickupLng,
    required this.destLat,
    required this.destLng,
    required this.destinationName,
    this.scheduledTimeLabel,
    this.scheduleType = 'on_demand',
    this.scheduledDate,
    this.scheduledDepartureAt,
    this.latestArrivalAt,
    this.dispatchAt,
    this.scheduleGroupKey,
    this.rideType = 'private',
    this.seatCount = 1,
    this.passengerCount = 1,
    this.seatCapacity = 1,
    this.offerId,
    this.driverId,
    this.eventId,
    this.notificationIdentity,
    this.createdAt,
    this.offerIdentitySource,
  });

  /// Ride id. Kept as the primary id because accept/session flows depend on it.
  final String id;
  final String pickupName;
  final double pickupLat;
  final double pickupLng;
  final double destLat;
  final double destLng;
  final String destinationName;
  final String? scheduledTimeLabel;
  final String scheduleType;
  final String? scheduledDate;
  final int? scheduledDepartureAt;
  final int? latestArrivalAt;
  final int? dispatchAt;
  final String? scheduleGroupKey;
  final String rideType;
  final int seatCount;
  final int passengerCount;
  final int seatCapacity;
  final String? offerId;
  final String? driverId;
  final String? eventId;
  final String? notificationIdentity;
  final DateTime? createdAt;
  final String? offerIdentitySource;

  static RideOffer fromJson(Map<Object?, Object?> json) {
    return RideOffer(
      id: (json['id'] ?? '').toString(),
      pickupName: (json['pickupName'] ?? '').toString(),
      pickupLat: _asDouble(json['pickupLat']),
      pickupLng: _asDouble(json['pickupLng']),
      destLat: _asDouble(json['destLat']),
      destLng: _asDouble(json['destLng']),
      destinationName: (json['destinationName'] ?? '').toString(),
      scheduledTimeLabel: _asTrimmedString(json['scheduledTimeLabel']),
      scheduleType: _asTrimmedString(json['scheduleType']) == 'scheduled'
          ? 'scheduled'
          : 'on_demand',
      scheduledDate: _asTrimmedString(json['scheduledDate']),
      scheduledDepartureAt: _asInt(json['scheduledDepartureAt']),
      latestArrivalAt: _asInt(json['latestArrivalAt']),
      dispatchAt: _asInt(json['dispatchAt']),
      scheduleGroupKey: _asTrimmedString(json['scheduleGroupKey']),
      rideType: _asTrimmedString(json['rideType']) == 'shared'
          ? 'shared'
          : 'private',
      seatCount: _asInt(json['seatCount']) ?? 1,
      passengerCount: _asInt(json['passengerCount']) ?? 1,
      seatCapacity: _asInt(json['seatCapacity']) ?? 1,
      offerId: _asTrimmedString(json['offerId']),
      driverId: _asTrimmedString(json['driverId']),
      eventId: _asTrimmedString(json['eventId']),
      notificationIdentity: _asTrimmedString(json['notificationIdentity']),
      createdAt: _asDateTime(json['createdAt']),
      offerIdentitySource: _asTrimmedString(json['offerIdentitySource']),
    );
  }

  static double _asDouble(Object? value) {
    if (value is num) return value.toDouble();
    return double.tryParse((value ?? '').toString()) ?? 0.0;
  }

  static int? _asInt(Object? value) {
    if (value is int) return value;
    if (value is num) return value.toInt();
    return int.tryParse((value ?? '').toString());
  }

  static String? _asTrimmedString(Object? value) {
    final trimmed = (value ?? '').toString().trim();
    return trimmed.isEmpty ? null : trimmed;
  }

  static DateTime? _asDateTime(Object? value) {
    if (value is DateTime) return value;
    if (value is num) {
      return DateTime.fromMillisecondsSinceEpoch(value.toInt());
    }
    final raw = (value ?? '').toString().trim();
    if (raw.isEmpty) return null;
    final epochMs = int.tryParse(raw);
    if (epochMs != null) {
      return DateTime.fromMillisecondsSinceEpoch(epochMs);
    }
    return DateTime.tryParse(raw);
  }
}
