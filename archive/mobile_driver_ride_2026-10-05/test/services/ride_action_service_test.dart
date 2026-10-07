import 'package:flutter_test/flutter_test.dart';
import 'package:uniride/models/ride_offer.dart';
import 'package:uniride/services/ride_action_service.dart';

void main() {
  test('AcceptRideResult parses accepted schedule and passenger context', () {
    final result = AcceptRideResult.fromJson({
      'status': 'accepted',
      'rideType': 'shared',
      'seatCount': 5,
      'passengerCount': 2,
      'seatCapacity': 5,
      'scheduledTimeLabel': '6:20 AM',
      'scheduleType': 'scheduled',
      'scheduledDate': '2026-06-04',
      'scheduledDepartureAt': 1780549200000,
      'latestArrivalAt': 1780551600000,
      'dispatchAt': 1780548300000,
      'scheduleGroupKey': 'female_hostel:library:1780549200000',
      'passengers': [
        {
          'id': 'passenger_a',
          'rideId': 'ride_scheduled',
          'studentId': 'student_a',
          'studentName': 'Ada',
          'studentPhone': '+2348000000001',
          'seatCount': 3,
          'status': 'active',
        },
      ],
    });

    expect(result.accepted, isTrue);
    expect(result.scheduleType, 'scheduled');
    expect(result.scheduledDate, '2026-06-04');
    expect(result.scheduledDepartureAt, 1780549200000);
    expect(result.dispatchAt, 1780548300000);
    expect(result.passengerCount, 2);
    expect(result.passengers.single.studentName, 'Ada');
  });

  test('AcceptRideResult applies accepted schedule context to an offer', () {
    final offer = RideOffer(
      id: 'ride_scheduled',
      pickupName: 'Female Hostel',
      pickupLat: 11.85,
      pickupLng: 13.16,
      destLat: 11.86,
      destLng: 13.17,
      destinationName: 'Library',
    );
    final result = AcceptRideResult.fromJson({
      'status': 'accepted',
      'rideType': 'shared',
      'seatCount': 5,
      'passengerCount': 2,
      'seatCapacity': 5,
      'scheduledTimeLabel': '6:20 AM',
      'scheduleType': 'scheduled',
      'scheduledDate': '2026-06-04',
      'scheduledDepartureAt': 1780549200000,
    });

    final acceptedOffer = result.applyToOffer(offer);

    expect(acceptedOffer.scheduleType, 'scheduled');
    expect(acceptedOffer.scheduledDate, '2026-06-04');
    expect(acceptedOffer.scheduledTimeLabel, '6:20 AM');
    expect(acceptedOffer.rideType, 'shared');
    expect(acceptedOffer.passengerCount, 2);
  });

  test('AcceptRideResult lets accepted response clear stale offer context', () {
    const offer = RideOffer(
      id: 'ride_stale',
      pickupName: 'Female Hostel',
      pickupLat: 11.85,
      pickupLng: 13.16,
      destLat: 11.86,
      destLng: 13.17,
      destinationName: 'Library',
      scheduledTimeLabel: '6:20 AM',
      scheduleType: 'scheduled',
      scheduledDate: '2026-06-04',
      scheduledDepartureAt: 1780549200000,
      rideType: 'shared',
      seatCount: 5,
      passengerCount: 2,
      seatCapacity: 5,
    );
    final result = AcceptRideResult.fromJson({
      'status': 'accepted',
      'rideType': 'private',
      'seatCount': 1,
      'passengerCount': 1,
      'seatCapacity': 1,
      'scheduleType': 'on_demand',
    });

    final acceptedOffer = result.applyToOffer(offer);

    expect(acceptedOffer.scheduleType, 'on_demand');
    expect(acceptedOffer.rideType, 'private');
    expect(acceptedOffer.seatCount, 1);
    expect(acceptedOffer.passengerCount, 1);
    expect(acceptedOffer.seatCapacity, 1);
  });
}
