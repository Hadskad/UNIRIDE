import 'ride_offer.dart';
import 'ride_passenger.dart';

enum RideSessionRole { student, rider }

enum RideSessionPhase { waiting, matched, scheduledStatus, active }

class RiderActiveSessionData {
  const RiderActiveSessionData({
    required this.offer,
    this.studentName,
    this.studentPhone,
    this.scheduledTimeLabel,
    this.stateVersion,
    this.remoteUpdatedAtMs,
    this.fareNaira,
    this.driverToPickupMeters,
    this.routeBaseFareNaira,
    this.driverPickupSurchargeNaira,
    this.fareMessage,
    this.passengers = const [],
  });

  final RideOffer offer;
  final String? studentName;
  final String? studentPhone;
  final String? scheduledTimeLabel;
  final int? stateVersion;
  final int? remoteUpdatedAtMs;
  final int? fareNaira;
  final double? driverToPickupMeters;
  final int? routeBaseFareNaira;
  final int? driverPickupSurchargeNaira;
  final String? fareMessage;
  final List<RidePassenger> passengers;

  Map<String, dynamic> toJson() => {
    'offer': {
      'id': offer.id,
      'pickupName': offer.pickupName,
      'pickupLat': offer.pickupLat,
      'pickupLng': offer.pickupLng,
      'destLat': offer.destLat,
      'destLng': offer.destLng,
      'destinationName': offer.destinationName,
      'scheduledTimeLabel': offer.scheduledTimeLabel,
      'scheduleType': offer.scheduleType,
      'scheduledDate': offer.scheduledDate,
      'scheduledDepartureAt': offer.scheduledDepartureAt,
      'latestArrivalAt': offer.latestArrivalAt,
      'dispatchAt': offer.dispatchAt,
      'scheduleGroupKey': offer.scheduleGroupKey,
      'rideType': offer.rideType,
      'seatCount': offer.seatCount,
      'passengerCount': offer.passengerCount,
      'seatCapacity': offer.seatCapacity,
    },
    'studentName': studentName,
    'studentPhone': studentPhone,
    'scheduledTimeLabel': scheduledTimeLabel,
    'stateVersion': stateVersion,
    'remoteUpdatedAtMs': remoteUpdatedAtMs,
    'fareNaira': fareNaira,
    'driverToPickupMeters': driverToPickupMeters,
    'routeBaseFareNaira': routeBaseFareNaira,
    'driverPickupSurchargeNaira': driverPickupSurchargeNaira,
    'fareMessage': fareMessage,
    'passengers': passengers.map((passenger) => passenger.toJson()).toList(),
  };

  factory RiderActiveSessionData.fromJson(Map<String, dynamic> json) {
    final offerJson = (json['offer'] is Map)
        ? (json['offer'] as Map).cast<Object?, Object?>()
        : <Object?, Object?>{};

    double? asDouble(Object? value) {
      if (value is num) return value.toDouble();
      return double.tryParse((value ?? '').toString());
    }

    int? asInt(Object? value) {
      if (value is int) return value;
      if (value is num) return value.toInt();
      return int.tryParse((value ?? '').toString());
    }

    String? asTrimmedString(Object? value) {
      final trimmed = (value ?? '').toString().trim();
      return trimmed.isEmpty ? null : trimmed;
    }

    final passengersRaw = json['passengers'];
    final passengers = passengersRaw is List
        ? passengersRaw
              .whereType<Map>()
              .map(
                (item) => RidePassenger.fromJson(item.cast<Object?, Object?>()),
              )
              .toList()
        : const <RidePassenger>[];

    return RiderActiveSessionData(
      offer: RideOffer.fromJson(offerJson),
      studentName: asTrimmedString(json['studentName']),
      studentPhone: asTrimmedString(json['studentPhone']),
      scheduledTimeLabel: asTrimmedString(json['scheduledTimeLabel']),
      stateVersion: asInt(json['stateVersion']),
      remoteUpdatedAtMs: asInt(json['remoteUpdatedAtMs']),
      fareNaira: asInt(json['fareNaira']),
      driverToPickupMeters: asDouble(json['driverToPickupMeters']),
      routeBaseFareNaira: asInt(json['routeBaseFareNaira']),
      driverPickupSurchargeNaira: asInt(json['driverPickupSurchargeNaira']),
      fareMessage: asTrimmedString(json['fareMessage']),
      passengers: passengers,
    );
  }
}

class RideSession {
  const RideSession({
    required this.rideId,
    required this.role,
    required this.phase,
    required this.updatedAtMs,
    this.studentStatus,
    this.stateVersion,
    this.remoteUpdatedAtMs,
    this.riderActiveData,
  });

  final String rideId;
  final RideSessionRole role;
  final RideSessionPhase phase;
  final int updatedAtMs;
  final String? studentStatus;
  final int? stateVersion;
  final int? remoteUpdatedAtMs;
  final RiderActiveSessionData? riderActiveData;

  Map<String, dynamic> toJson() => {
    'rideId': rideId,
    'role': role.name,
    'phase': phase.name,
    'updatedAtMs': updatedAtMs,
    'studentStatus': studentStatus,
    'stateVersion': stateVersion,
    'remoteUpdatedAtMs': remoteUpdatedAtMs,
    'riderActiveData': riderActiveData?.toJson(),
  };

  factory RideSession.fromJson(Map<String, dynamic> json) {
    RideSessionRole parseRole(Object? value) {
      return switch ((value ?? '').toString().trim()) {
        'rider' => RideSessionRole.rider,
        _ => RideSessionRole.student,
      };
    }

    RideSessionPhase parsePhase(Object? value) {
      return switch ((value ?? '').toString().trim()) {
        'matched' => RideSessionPhase.matched,
        'scheduledStatus' => RideSessionPhase.scheduledStatus,
        'active' => RideSessionPhase.active,
        _ => RideSessionPhase.waiting,
      };
    }

    final riderDataRaw = json['riderActiveData'];
    final riderData = riderDataRaw is Map<String, dynamic>
        ? RiderActiveSessionData.fromJson(riderDataRaw)
        : riderDataRaw is Map
        ? RiderActiveSessionData.fromJson(riderDataRaw.cast<String, dynamic>())
        : null;

    return RideSession(
      rideId: (json['rideId'] ?? '').toString(),
      role: parseRole(json['role']),
      phase: parsePhase(json['phase']),
      updatedAtMs:
          (json['updatedAtMs'] as num?)?.toInt() ??
          DateTime.now().millisecondsSinceEpoch,
      studentStatus: (json['studentStatus'] as String?)?.trim(),
      stateVersion:
          (json['stateVersion'] as num?)?.toInt() ??
          (riderDataRaw is Map
              ? (riderDataRaw['stateVersion'] as num?)?.toInt()
              : null),
      remoteUpdatedAtMs:
          (json['remoteUpdatedAtMs'] as num?)?.toInt() ??
          (riderDataRaw is Map
              ? (riderDataRaw['remoteUpdatedAtMs'] as num?)?.toInt()
              : null),
      riderActiveData: riderData,
    );
  }
}
