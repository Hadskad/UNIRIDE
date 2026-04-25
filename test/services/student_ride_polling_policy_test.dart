import 'package:flutter_test/flutter_test.dart';
import 'package:uniride/models/ride_request.dart';
import 'package:uniride/services/student_ride_polling_policy.dart';

void main() {
  group('StudentRidePollingPolicy', () {
    final now = DateTime(2026, 4, 24, 12);

    RideRequest buildRequest({
      required String status,
      DateTime? createdAt,
      bool synced = true,
    }) {
      return RideRequest(
        id: 'ride-1',
        pickupLat: 0,
        pickupLng: 0,
        destLat: 0,
        destLng: 0,
        pickupName: 'Pickup',
        destinationName: 'Destination',
        createdAt: createdAt ?? now.subtract(const Duration(minutes: 5)),
        status: status,
        synced: synced,
        statusSynced: true,
      );
    }

    test('waiting rides poll every 10 seconds for the first two minutes', () {
      final request = buildRequest(
        status: RideRequest.statusWaiting,
        createdAt: now.subtract(const Duration(minutes: 1, seconds: 59)),
      );

      final delay = StudentRidePollingPolicy.nextDelay(
        request: request,
        now: now,
        unchangedSince: request.createdAt,
      );

      expect(delay, const Duration(seconds: 10));
    });

    test('waiting rides poll every 15 seconds between two and three minutes', () {
      final request = buildRequest(status: RideRequest.statusWaiting);

      final delay = StudentRidePollingPolicy.nextDelay(
        request: request,
        now: now,
        unchangedSince: now.subtract(const Duration(minutes: 2, seconds: 1)),
      );

      expect(delay, const Duration(seconds: 15));
    });

    test('waiting rides poll every 30 seconds after three minutes', () {
      final request = buildRequest(status: RideRequest.statusWaiting);

      final delay = StudentRidePollingPolicy.nextDelay(
        request: request,
        now: now,
        unchangedSince: now.subtract(const Duration(minutes: 3, seconds: 1)),
      );

      expect(delay, const Duration(seconds: 30));
    });

    test('matched rides poll every 10 seconds for the first minute', () {
      final request = buildRequest(status: RideRequest.statusAccepted);

      final delay = StudentRidePollingPolicy.nextDelay(
        request: request,
        now: now,
        unchangedSince: now.subtract(const Duration(seconds: 59)),
      );

      expect(delay, const Duration(seconds: 10));
    });

    test('matched rides poll every 15 seconds after the first minute', () {
      final request = buildRequest(status: RideRequest.statusInProgress);

      final delay = StudentRidePollingPolicy.nextDelay(
        request: request,
        now: now,
        unchangedSince: now.subtract(const Duration(minutes: 1, seconds: 1)),
      );

      expect(delay, const Duration(seconds: 15));
    });

    test('unsynced rides keep the default fast retry interval', () {
      final request = buildRequest(
        status: RideRequest.statusWaiting,
        synced: false,
      );

      final delay = StudentRidePollingPolicy.nextDelay(
        request: request,
        now: now,
        unchangedSince: null,
      );

      expect(delay, const Duration(seconds: 10));
    });

    test('terminal statuses are detected', () {
      expect(
        StudentRidePollingPolicy.isTerminalStatus(
          RideRequest.statusCompleted,
        ),
        isTrue,
      );
      expect(
        StudentRidePollingPolicy.isTerminalStatus(
          RideRequest.statusCancelled,
        ),
        isTrue,
      );
      expect(
        StudentRidePollingPolicy.isTerminalStatus(
          RideRequest.statusWaiting,
        ),
        isFalse,
      );
    });

    test('waiting fallback uses the request creation time', () {
      final createdAt = now.subtract(const Duration(minutes: 4));
      final request = buildRequest(
        status: RideRequest.statusWaiting,
        createdAt: createdAt,
      );

      final fallback = StudentRidePollingPolicy.fallbackStatusChangedAt(
        request,
        now,
      );

      expect(fallback, createdAt);
    });

    test('matched fallback uses now to avoid under-polling on cold open', () {
      final request = buildRequest(status: RideRequest.statusAccepted);

      final fallback = StudentRidePollingPolicy.fallbackStatusChangedAt(
        request,
        now,
      );

      expect(fallback, now);
    });
  });
}
