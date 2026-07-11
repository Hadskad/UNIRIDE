import 'package:flutter_test/flutter_test.dart';
import 'package:uniride/models/ride_request.dart';

void main() {
  test(
    'RideRequest resolves scheduled student status detail from fallback fields',
    () {
      final request = RideRequest.fromJson(const {
        'id': 'ride_1',
        'pickupLat': 11.85,
        'pickupLng': 13.16,
        'destLat': 11.86,
        'destLng': 13.17,
        'pickupName': 'Park',
        'destinationName': 'Library',
        'createdAtMs': 1000,
        'status': 'waiting',
        'synced': true,
        'statusSynced': true,
        'scheduleType': 'scheduled',
        'matchingStatus': 'scheduled_confirmed',
      });

      expect(
        request.resolvedStudentStatusDetail,
        RideRequest.studentStatusDriverAssignmentPending,
      );
    },
  );

  test('RideRequest parses durable scheduled student detail fields', () {
    final request = RideRequest.fromJson(const {
      'id': 'ride_1',
      'pickupLat': 11.85,
      'pickupLng': 13.16,
      'destLat': 11.86,
      'destLng': 13.17,
      'pickupName': 'Park',
      'destinationName': 'Library',
      'createdAtMs': 1000,
      'status': 'waiting',
      'synced': true,
      'statusSynced': true,
      'scheduleType': 'scheduled',
      'studentStatusDetail': 'driver_assignment_failed',
      'canCancel': true,
      'canChangeTime': true,
      'canKeepWaiting': true,
      'keepWaitingUntil': 1780546800000,
      'driverAssignmentFailureStartedAt': 1780546200000,
      'canRequestPrivateRide': true,
      'paymentStatus': 'pending',
      'payableAmountNaira': 2600,
      'graceWindowEndsAt': 1780547700000,
      'suggestedAlternatives': [
        {
          'scheduledDate': '2026-06-04',
          'scheduledTimeLabel': '6:40 AM',
          'scheduledDepartureAt': 1780549200000,
          'availableSeats': 2,
        },
      ],
    });

    expect(
      request.studentStatusDetail,
      RideRequest.studentStatusDriverAssignmentFailed,
    );
    expect(request.canCancel, isTrue);
    expect(request.canChangeTime, isTrue);
    expect(request.canKeepWaiting, isTrue);
    expect(request.keepWaitingUntilMs, 1780546800000);
    expect(request.driverAssignmentFailureStartedAtMs, 1780546200000);
    expect(request.canRequestPrivateRide, isTrue);
    expect(request.paymentStatus, 'pending');
    expect(request.payableAmountNaira, 2600);
    expect(request.graceWindowEndsAtMs, 1780547700000);
    expect(request.suggestedAlternatives, hasLength(1));
  });

  test(
    'RideRequest routes shared scheduled cancellation through the dedicated seat endpoint at all scheduled stages',
    () {
      final request = RideRequest(
        id: 'ride_1',
        pickupLat: 11.85,
        pickupLng: 13.16,
        destLat: 11.86,
        destLng: 13.17,
        pickupName: 'Park',
        destinationName: 'Library',
        createdAt: DateTime(2026, 6, 6),
        status: RideRequest.statusAccepted,
        synced: true,
        statusSynced: true,
        rideType: RideRequest.rideTypeShared,
        scheduleType: RideRequest.scheduleTypeScheduled,
      );

      expect(request.shouldCancelViaSharedSeatEndpoint, isTrue);
    },
  );
}
