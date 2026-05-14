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

    test('rejects broadcast payloads without an event name', () {
      final decoded = RideStateEvent.decodeBroadcastPayload(const {
        'payload': {'rideId': 'ride_1', 'driverId': 'driver_1'},
      });

      expect(decoded, isNull);
    });
  });
}
