import '../ride_offer.dart';

enum DriverOfferEventType {
  created,
  withdrawn,
  acceptedElsewhere,
}

class DriverOfferEvent {
  const DriverOfferEvent._({
    required this.type,
    required this.offerId,
    required this.rideId,
    this.offer,
  });

  final DriverOfferEventType type;
  final String offerId;
  final String rideId;
  final RideOffer? offer;

  static DriverOfferEvent? fromBroadcast({
    required String eventName,
    required Map<String, dynamic> payload,
  }) {
    final offerId = (payload['offerId'] ?? payload['rideId'] ?? '').toString().trim();
    final rideId = (payload['rideId'] ?? payload['offerId'] ?? '').toString().trim();
    if (offerId.isEmpty || rideId.isEmpty) return null;

    switch (eventName) {
      case 'offer.created':
        return DriverOfferEvent._(
          type: DriverOfferEventType.created,
          offerId: offerId,
          rideId: rideId,
          offer: RideOffer(
            id: rideId,
            pickupName: (payload['pickupName'] ?? '').toString(),
            pickupLat: _asDouble(payload['pickupLat']),
            pickupLng: _asDouble(payload['pickupLng']),
            destLat: _asDouble(payload['destLat']),
            destLng: _asDouble(payload['destLng']),
            destinationName: (payload['destinationName'] ?? '').toString(),
            scheduledTimeLabel: _asTrimmedString(payload['scheduledTimeLabel']),
          ),
        );
      case 'offer.withdrawn':
        return DriverOfferEvent._(
          type: DriverOfferEventType.withdrawn,
          offerId: offerId,
          rideId: rideId,
        );
      case 'offer.accepted_elsewhere':
        return DriverOfferEvent._(
          type: DriverOfferEventType.acceptedElsewhere,
          offerId: offerId,
          rideId: rideId,
        );
      default:
        return null;
    }
  }

  static double _asDouble(Object? value) {
    if (value is num) return value.toDouble();
    return double.tryParse((value ?? '').toString()) ?? 0.0;
  }

  static String? _asTrimmedString(Object? value) {
    final trimmed = (value ?? '').toString().trim();
    return trimmed.isEmpty ? null : trimmed;
  }
}
