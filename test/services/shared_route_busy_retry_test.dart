import 'dart:math' as math;

import 'package:flutter_test/flutter_test.dart';
import 'package:uniride/services/ride_service.dart';
import 'package:uniride/services/shared_route_busy_retry.dart';

void main() {
  group('retrySharedRouteBusy', () {
    const policy = SharedRouteBusyRetryPolicy(
      delayRanges: [
        SharedRouteBusyRetryDelayRange(
          min: Duration(milliseconds: 1),
          max: Duration(milliseconds: 1),
        ),
        SharedRouteBusyRetryDelayRange(
          min: Duration(milliseconds: 2),
          max: Duration(milliseconds: 2),
        ),
      ],
      maxElapsed: Duration(seconds: 1),
    );

    test('retries SHARED_ROUTE_BUSY and returns the eventual result', () async {
      var attempts = 0;
      final delays = <Duration>[];

      final result = await retrySharedRouteBusy<int>(
        policy: policy,
        random: math.Random(1),
        delay: (delay) async => delays.add(delay),
        operation: () async {
          attempts += 1;
          if (attempts < 3) {
            throw const RideServiceException(
              message: 'busy',
              code: 'SHARED_ROUTE_BUSY',
              statusCode: 503,
            );
          }
          return 42;
        },
      );

      expect(result, 42);
      expect(attempts, 3);
      expect(delays, const [
        Duration(milliseconds: 1),
        Duration(milliseconds: 2),
      ]);
    });

    test('does not retry non-shared-route backend errors', () async {
      var attempts = 0;

      await expectLater(
        retrySharedRouteBusy<int>(
          policy: policy,
          delay: (_) async {},
          operation: () async {
            attempts += 1;
            throw const RideServiceException(
              message: 'active ride',
              code: 'ACTIVE_RIDE_EXISTS',
              statusCode: 409,
            );
          },
        ),
        throwsA(
          isA<RideServiceException>().having(
            (e) => e.isActiveRideExists,
            'isActiveRideExists',
            isTrue,
          ),
        ),
      );

      expect(attempts, 1);
    });

    test('throws the final busy error after bounded attempts', () async {
      var attempts = 0;

      await expectLater(
        retrySharedRouteBusy<int>(
          policy: policy,
          delay: (_) async {},
          operation: () async {
            attempts += 1;
            throw const RideServiceException(
              message: 'busy',
              code: 'SHARED_ROUTE_BUSY',
              statusCode: 503,
            );
          },
        ),
        throwsA(
          isA<RideServiceException>().having(
            (e) => e.isSharedRouteBusy,
            'isSharedRouteBusy',
            isTrue,
          ),
        ),
      );

      expect(attempts, policy.maxAttempts);
    });
  });
}
