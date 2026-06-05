import 'package:flutter_test/flutter_test.dart';
import 'package:uniride/models/ride_offer.dart';
import 'package:uniride/models/ride_request.dart';

void main() {
  test('Serializes and deserializes ride request', () {
    final request = RideRequest(
      id: 'r1',
      pickupLat: 11.0,
      pickupLng: 13.0,
      destLat: 0,
      destLng: 0,
      pickupName: 'Gate',
      destinationName: '',
      createdAt: DateTime.fromMillisecondsSinceEpoch(2),
      status: RideRequest.statusWaiting,
      synced: false,
      statusSynced: true,
      matchingStatus: RideRequest.statusWaiting,
      scheduledTimeLabel: '8:30 AM',
      scheduleType: RideRequest.scheduleTypeScheduled,
      scheduledDate: '2026-06-04',
      scheduledDepartureAt: 1780548000000,
      latestArrivalAt: 1780550400000,
      dispatchAt: 1780547100000,
    );

    final decoded = RideRequest.fromJson(request.toJson());
    expect(decoded.id, 'r1');
    expect(decoded.pickupName, 'Gate');
    expect(decoded.status, RideRequest.statusWaiting);
    expect(decoded.matchingStatus, RideRequest.statusWaiting);
    expect(decoded.scheduledTimeLabel, '8:30 AM');
    expect(decoded.scheduleType, RideRequest.scheduleTypeScheduled);
    expect(decoded.scheduledDate, '2026-06-04');
    expect(decoded.scheduledDepartureAt, 1780548000000);
    expect(decoded.latestArrivalAt, 1780550400000);
    expect(decoded.dispatchAt, 1780547100000);
  });

  test('Parses optional driver offer delivery identity metadata', () {
    final offer = RideOffer.fromJson({
      'id': 'ride-1',
      'pickupName': 'Gate',
      'pickupLat': 11.0,
      'pickupLng': 13.0,
      'destLat': 12.0,
      'destLng': 14.0,
      'destinationName': 'Library',
      'offerId': 'offer-1',
      'driverId': 'driver-1',
      'eventId': 'offer.created:offer-1',
      'notificationIdentity': 'offer-1',
      'createdAt': 1778154765680,
      'offerIdentitySource': 'realtime',
    });

    expect(offer.id, 'ride-1');
    expect(offer.offerId, 'offer-1');
    expect(offer.driverId, 'driver-1');
    expect(offer.eventId, 'offer.created:offer-1');
    expect(offer.notificationIdentity, 'offer-1');
    expect(offer.createdAt, DateTime.fromMillisecondsSinceEpoch(1778154765680));
    expect(offer.offerIdentitySource, 'realtime');
  });
}
