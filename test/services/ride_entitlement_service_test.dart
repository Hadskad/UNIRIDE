import 'dart:async';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:uniride/services/ride_entitlement_service.dart';

void main() {
  test('returns fresh cached entitlement without a backend call', () async {
    var now = DateTime(2026, 1, 1, 12);
    var calls = 0;
    final service = RideEntitlementService(
      apiBaseUri: Uri.parse('https://api.example.test/base'),
      clock: () => now,
      currentUserIdProvider: () => 'student-a',
      fetcher: (_) async {
        calls++;
        return _payload(completedRides: calls);
      },
    );
    addTearDown(service.dispose);

    final first = await service.refresh();
    now = now.add(const Duration(seconds: 10));
    final second = await service.refresh();

    expect(calls, 1);
    expect(second, same(first));
    expect(second?.completedRides, 1);
  });

  test('refreshes passive entitlement after the freshness window', () async {
    var now = DateTime(2026, 1, 1, 12);
    var calls = 0;
    final service = RideEntitlementService(
      apiBaseUri: Uri.parse('https://api.example.test/base'),
      clock: () => now,
      currentUserIdProvider: () => 'student-a',
      fetcher: (_) async {
        calls++;
        return _payload(completedRides: calls);
      },
    );
    addTearDown(service.dispose);

    await service.refresh();
    now = now.add(kRideEntitlementFreshnessWindow);
    final latest = await service.refresh();

    expect(calls, 2);
    expect(latest?.completedRides, 2);
  });

  test('forced refresh bypasses the freshness window', () async {
    var now = DateTime(2026, 1, 1, 12);
    var calls = 0;
    final service = RideEntitlementService(
      apiBaseUri: Uri.parse('https://api.example.test/base'),
      clock: () => now,
      currentUserIdProvider: () => 'student-a',
      fetcher: (_) async {
        calls++;
        return _payload(completedRides: calls);
      },
    );
    addTearDown(service.dispose);

    await service.refresh();
    now = now.add(const Duration(seconds: 1));
    final latest = await service.refresh(force: true);

    expect(calls, 2);
    expect(latest?.completedRides, 2);
  });

  test(
    'coalesces concurrent passive refreshes into one backend call',
    () async {
      var calls = 0;
      final response = Completer<Map<String, Object?>>();
      final service = RideEntitlementService(
        apiBaseUri: Uri.parse('https://api.example.test/base'),
        currentUserIdProvider: () => 'student-a',
        fetcher: (_) {
          calls++;
          return response.future;
        },
      );
      addTearDown(service.dispose);

      final first = service.refresh();
      final second = service.refresh();

      expect(calls, 1);
      response.complete(_payload(completedRides: 3));
      final results = await Future.wait([first, second]);

      expect(results[0], same(results[1]));
      expect(results[0]?.completedRides, 3);
    },
  );

  test(
    'failed refresh returns cached entitlement without marking it fresh',
    () async {
      var now = DateTime(2026, 1, 1, 12);
      var calls = 0;
      var fail = false;
      final service = RideEntitlementService(
        apiBaseUri: Uri.parse('https://api.example.test/base'),
        clock: () => now,
        currentUserIdProvider: () => 'student-a',
        fetcher: (_) async {
          calls++;
          if (fail) {
            throw const HttpException('Backend returned 500.');
          }
          return _payload(completedRides: calls);
        },
      );
      addTearDown(service.dispose);

      final cached = await service.refresh();
      now = now.add(kRideEntitlementFreshnessWindow);
      fail = true;
      final failed = await service.refresh();

      expect(failed, same(cached));
      expect(calls, 2);
      expect(service.error, contains('500'));

      fail = false;
      final recovered = await service.refresh();

      expect(calls, 3);
      expect(recovered?.completedRides, 3);
      expect(service.error, isNull);
    },
  );

  test('unexpected refresh exception returns cached entitlement', () async {
    var now = DateTime(2026, 1, 1, 12);
    var fail = false;
    final service = RideEntitlementService(
      apiBaseUri: Uri.parse('https://api.example.test/base'),
      clock: () => now,
      currentUserIdProvider: () => 'student-a',
      fetcher: (_) async {
        if (fail) {
          throw Exception('TLS handshake failed.');
        }
        return _payload(completedRides: 1);
      },
    );
    addTearDown(service.dispose);

    final cached = await service.refresh();
    now = now.add(kRideEntitlementFreshnessWindow);
    fail = true;
    final failed = await service.refresh();

    expect(failed, same(cached));
    expect(service.error, contains('TLS handshake failed'));
  });

  test(
    'does not reuse fresh cached entitlement after user identity changes',
    () async {
      var now = DateTime(2026, 1, 1, 12);
      var userId = 'student-a';
      var calls = 0;
      final service = RideEntitlementService(
        apiBaseUri: Uri.parse('https://api.example.test/base'),
        clock: () => now,
        currentUserIdProvider: () => userId,
        fetcher: (_) async {
          calls++;
          return _payload(completedRides: calls);
        },
      );
      addTearDown(service.dispose);

      await service.refresh();
      now = now.add(const Duration(seconds: 1));
      userId = 'student-b';
      final latest = await service.refresh();

      expect(calls, 2);
      expect(latest?.completedRides, 2);
    },
  );

  test(
    'forced refresh waits for stale passive in-flight refresh then refetches',
    () async {
      var calls = 0;
      final passiveResponse = Completer<Map<String, Object?>>();
      final service = RideEntitlementService(
        apiBaseUri: Uri.parse('https://api.example.test/base'),
        currentUserIdProvider: () => 'student-a',
        fetcher: (_) {
          calls++;
          if (calls == 1) return passiveResponse.future;
          return Future.value(_payload(completedRides: calls));
        },
      );
      addTearDown(service.dispose);

      final passive = service.refresh();
      final forced = service.refresh(force: true);

      expect(calls, 1);
      passiveResponse.complete(_payload(completedRides: 1));

      final forcedResult = await forced;
      final passiveResult = await passive;

      expect(calls, 2);
      expect(passiveResult?.completedRides, 1);
      expect(forcedResult?.completedRides, 2);
    },
  );
}

Map<String, Object?> _payload({required int completedRides}) {
  return {
    'completedRides': completedRides,
    'freeRideLimit': 2,
    'remainingFreeRides': 0,
    'blocked': false,
    'paywallDisabled': false,
    'hasActiveSubscription': false,
    'subscriptionStatus': 'inactive',
    'billingMonthlyAmountNaira': 1000,
  };
}
