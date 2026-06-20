import 'package:flutter_test/flutter_test.dart';
import 'package:uniride/models/realtime/ride_state_event.dart';

void main() {
  group('RideStateEvent', () {
    test('parses driver location realtime broadcasts', () {
      final event = RideStateEvent.fromBroadcast(
        eventName: 'driver.location_updated',
        payload: const {
          'rideId': 'ride_1',
          'driverId': 'driver_1',
          'lat': 11.855,
          'lng': 13.165,
          'accuracyMeters': 12,
          'sampledAt': 3000,
          'updatedAt': 3500,
        },
      );

      expect(event, isNotNull);
      expect(event!.rideId, 'ride_1');
      expect(event.snapshot, isNull);
      expect(event.driverLocation?.driverId, 'driver_1');
      expect(event.driverLocation?.lat, 11.855);
      expect(event.driverLocation?.lng, 13.165);
      expect(event.driverLocation?.accuracyMeters, 12);
      expect(event.driverLocation?.sampledAtMs, 3000);
      expect(event.driverLocation?.receivedAtMs, 3500);
    });

    test('rejects incomplete driver location broadcasts', () {
      final event = RideStateEvent.fromBroadcast(
        eventName: 'driver.location_updated',
        payload: const {
          'rideId': 'ride_1',
          'driverId': 'driver_1',
          'lat': 11.855,
        },
      );

      expect(event, isNull);
    });

    test('decodes Supabase broadcast envelope payloads', () {
      final decoded = RideStateEvent.decodeBroadcastPayload(const {
        'event': 'driver.location_updated',
        'payload': {
          'rideId': 'ride_1',
          'driverId': 'driver_1',
          'lat': 11.855,
          'lng': 13.165,
        },
      });

      expect(decoded, isNotNull);
      expect(decoded!.eventName, 'driver.location_updated');
      expect(decoded.payload['rideId'], 'ride_1');
      expect(decoded.payload['driverId'], 'driver_1');
    });

    test('decodes top-level broadcast payloads', () {
      final decoded = RideStateEvent.decodeBroadcastPayload(const {
        'event': 'driver.location_updated',
        'rideId': 'ride_1',
        'driverId': 'driver_1',
        'lat': 11.855,
        'lng': 13.165,
      });

      expect(decoded, isNotNull);
      final event = RideStateEvent.fromBroadcast(
        eventName: decoded!.eventName,
        payload: decoded.payload,
      );
      expect(event, isNotNull);
      expect(event!.driverLocation?.driverId, 'driver_1');
    });

    test('parses scheduled matching state fields from ride snapshots', () {
      final confirmed = RideStateEvent.fromBroadcast(
        eventName: 'ride.scheduled_confirmed',
        payload: const {
          'rideId': 'ride_1',
          'status': 'scheduled_confirmed',
          'matchingStatus': 'scheduled_confirmed',
          'scheduleType': 'scheduled',
          'scheduledDate': '2026-06-04',
          'scheduledTimeLabel': '6:20 AM',
          'scheduledDepartureAt': 1780548000000,
          'dispatchAt': 1780547100000,
          'seatCount': 4,
          'passengerCount': 3,
          'seatCapacity': 5,
        },
      );
      final event = RideStateEvent.fromBroadcast(
        eventName: 'ride.search_progress',
        payload: const {
          'rideId': 'ride_1',
          'status': 'waiting',
          'matchingStatus': 'waiting',
          'scheduleType': 'scheduled',
          'scheduledDate': '2026-06-04',
          'scheduledTimeLabel': '6:20 AM',
          'scheduledDepartureAt': 1780548000000,
          'dispatchAt': 1780547100000,
          'seatCount': 4,
          'passengerCount': 3,
          'seatCapacity': 5,
        },
      );

      expect(confirmed, isNotNull);
      expect(confirmed!.snapshot?.status, 'scheduled_confirmed');
      expect(confirmed.snapshot?.matchingStatus, 'scheduled_confirmed');
      expect(
        confirmed.snapshot?.studentStatusDetail,
        'driver_assignment_pending',
      );
      expect(confirmed.snapshot?.scheduleType, 'scheduled');
      expect(event, isNotNull);
      expect(event!.snapshot?.matchingStatus, 'waiting');
      expect(event.snapshot?.studentStatusDetail, 'assigning_driver');
      expect(event.snapshot?.scheduleType, 'scheduled');
      expect(event.snapshot?.scheduledDepartureAt, 1780548000000);
      expect(event.snapshot?.dispatchAt, 1780547100000);
      expect(event.snapshot?.seatCount, 4);
      expect(event.snapshot?.passengerCount, 3);
      expect(event.snapshot?.seatCapacity, 5);
    });

    test(
      'parses scheduled student detail contract fields from ride snapshots',
      () {
        final event = RideStateEvent.fromBroadcast(
          eventName: 'ride.driver_assigned',
          payload: const {
            'rideId': 'ride_1',
            'status': 'waiting',
            'studentStatusDetail': 'driver_assignment_failed',
            'canCancel': true,
            'canChangeTime': true,
            'canKeepWaiting': true,
            'keepWaitingUntil': 1780546800000,
            'driverAssignmentFailureStartedAt': 1780546200000,
            'canRequestPrivateRide': true,
            'paymentStatus': 'pending',
            'payableAmountNaira': 2500,
            'graceWindowEndsAt': 1780547700000,
            'suggestedAlternatives': [
              {
                'scheduledDate': '2026-06-04',
                'scheduledTimeLabel': '6:40 AM',
                'scheduledDepartureAt': 1780549200000,
                'availableSeats': 2,
              },
            ],
          },
        );

        expect(event, isNotNull);
        expect(
          event!.snapshot?.studentStatusDetail,
          'driver_assignment_failed',
        );
        expect(event.snapshot?.canCancel, isTrue);
        expect(event.snapshot?.canChangeTime, isTrue);
        expect(event.snapshot?.canKeepWaiting, isTrue);
        expect(event.snapshot?.keepWaitingUntil, 1780546800000);
        expect(event.snapshot?.driverAssignmentFailureStartedAt, 1780546200000);
        expect(event.snapshot?.canRequestPrivateRide, isTrue);
        expect(event.snapshot?.paymentStatus, 'pending');
        expect(event.snapshot?.payableAmountNaira, 2500);
        expect(event.snapshot?.graceWindowEndsAt, 1780547700000);
        expect(event.snapshot?.suggestedAlternatives?.length, 1);
      },
    );

    test('rejects broadcast payloads without an event name', () {
      final decoded = RideStateEvent.decodeBroadcastPayload(const {
        'payload': {'rideId': 'ride_1', 'driverId': 'driver_1'},
      });

      expect(decoded, isNull);
    });
  });
}
