import '../ride_offer.dart';

enum DriverOfferEventType { created, withdrawn, acceptedElsewhere }

class DriverOfferEvent {
  const DriverOfferEvent._({
    required this.type,
    required this.eventId,
    required this.offerId,
    required this.rideId,
    required this.driverId,
    required this.createdAt,
    this.offer,
  });

  final DriverOfferEventType type;
  final String eventId;
  final String offerId;
  final String rideId;
  final String driverId;
  final DateTime? createdAt;
  final RideOffer? offer;

  static DriverOfferEvent? fromBroadcast({
    required String eventName,
    required Map<String, dynamic> payload,
  }) {
    final offerId = (payload['offerId'] ?? payload['rideId'] ?? '')
        .toString()
        .trim();
    final rideId = (payload['rideId'] ?? payload['offerId'] ?? '')
        .toString()
        .trim();
    if (offerId.isEmpty || rideId.isEmpty) return null;
    final eventId = (payload['eventId'] ?? '$eventName:$offerId')
        .toString()
        .trim();
    final driverId = (payload['driverId'] ?? '').toString().trim();
    final createdAt = _asDateTime(payload['createdAt']);

    switch (eventName) {
      case 'offer.created':
        return DriverOfferEvent._(
          type: DriverOfferEventType.created,
          eventId: eventId,
          offerId: offerId,
          rideId: rideId,
          driverId: driverId,
          createdAt: createdAt,
          offer: RideOffer(
            id: rideId,
            pickupName: (payload['pickupName'] ?? '').toString(),
            pickupLat: _asDouble(payload['pickupLat']),
            pickupLng: _asDouble(payload['pickupLng']),
            destLat: _asDouble(payload['destLat']),
            destLng: _asDouble(payload['destLng']),
            destinationName: (payload['destinationName'] ?? '').toString(),
            scheduledTimeLabel: _asTrimmedString(payload['scheduledTimeLabel']),
            scheduleType:
                _asTrimmedString(payload['scheduleType']) == 'scheduled'
                ? 'scheduled'
                : 'on_demand',
            scheduledDate: _asTrimmedString(payload['scheduledDate']),
            scheduledDepartureAt: _asInt(payload['scheduledDepartureAt']),
            latestArrivalAt: _asInt(payload['latestArrivalAt']),
            dispatchAt: _asInt(payload['dispatchAt']),
            scheduleGroupKey: _asTrimmedString(payload['scheduleGroupKey']),
            rideType: _asTrimmedString(payload['rideType']) == 'shared'
                ? 'shared'
                : 'private',
            seatCount: _asInt(payload['seatCount']) ?? 1,
            passengerCount: _asInt(payload['passengerCount']) ?? 1,
            seatCapacity: _asInt(payload['seatCapacity']) ?? 1,
            offerId: offerId,
            driverId: driverId.isEmpty ? null : driverId,
            eventId: eventId,
            notificationIdentity: _asTrimmedString(
              payload['notificationIdentity'],
            ),
            createdAt: createdAt,
            offerIdentitySource: 'realtime',
          ),
        );
      case 'offer.withdrawn':
        return DriverOfferEvent._(
          type: DriverOfferEventType.withdrawn,
          eventId: eventId,
          offerId: offerId,
          rideId: rideId,
          driverId: driverId,
          createdAt: createdAt,
        );
      case 'offer.accepted_elsewhere':
        return DriverOfferEvent._(
          type: DriverOfferEventType.acceptedElsewhere,
          eventId: eventId,
          offerId: offerId,
          rideId: rideId,
          driverId: driverId,
          createdAt: createdAt,
        );
      default:
        return null;
    }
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
