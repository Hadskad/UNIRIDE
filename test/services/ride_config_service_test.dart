import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:uniride/services/connectivity_service.dart';
import 'package:uniride/services/local_storage.dart';
import 'package:uniride/services/ride_config_service.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  setUp(() {
    SharedPreferences.setMockInitialValues({});
  });

  test('local initialization never starts a network refresh', () async {
    var calls = 0;
    final connectivity = ConnectivityService();
    final service = RideConfigService(
      storage: await LocalStorage.create(),
      connectivity: connectivity,
      apiBaseUri: Uri.parse('https://api.example.test'),
      fetcher: (_) async {
        calls++;
        return <String, dynamic>{};
      },
    );
    addTearDown(connectivity.dispose);
    addTearDown(service.dispose);
    await service.init();
    await Future<void>.delayed(Duration.zero);
    expect(calls, 0);
    await service.refresh();
    expect(calls, 1);
  });

  test('loads cached shared ride capacity before remote refresh', () async {
    SharedPreferences.setMockInitialValues({
      'ride_config_v1': jsonEncode({
        'sharedRide': {'seatCapacity': 6},
        'sharedScheduledRide': {
          'dispatchLeadMinutes': 75,
          'bookingCutoffBufferMinutes': 8,
        },
      }),
    });

    final storage = await LocalStorage.create();
    final service = RideConfigService(
      storage: storage,
      connectivity: ConnectivityService(),
      apiBaseUri: null,
    );
    addTearDown(service.dispose);

    await service.init();

    expect(service.sharedRideSeatCapacity, 6);
    expect(service.sharedScheduledDispatchLeadMinutes, 75);
    expect(service.sharedScheduledBookingCutoffBufferMinutes, 8);
  });

  test('fetches and caches backend shared ride capacity', () async {
    Uri? requestedEndpoint;

    final storage = await LocalStorage.create();
    final service = RideConfigService(
      storage: storage,
      connectivity: ConnectivityService(),
      apiBaseUri: Uri.parse('https://api.example.test/base'),
      fetcher: (endpoint) async {
        requestedEndpoint = endpoint;
        return {
          'sharedRide': {'seatCapacity': 7},
          'sharedScheduledRide': {
            'dispatchLeadMinutes': 90,
            'bookingCutoffBufferMinutes': 6,
          },
        };
      },
    );
    addTearDown(service.dispose);

    await service.refresh();

    expect(service.sharedRideSeatCapacity, 7);
    expect(service.sharedScheduledDispatchLeadMinutes, 90);
    expect(service.sharedScheduledBookingCutoffBufferMinutes, 6);
    expect(requestedEndpoint?.path, '/base/ride-config');
    expect(
      storage.getJsonMap('ride_config_v1')?['sharedRide']?['seatCapacity'],
      7,
    );
    expect(
      storage.getJsonMap(
        'ride_config_v1',
      )?['sharedScheduledRide']?['dispatchLeadMinutes'],
      90,
    );
    expect(
      storage.getJsonMap(
        'ride_config_v1',
      )?['sharedScheduledRide']?['bookingCutoffBufferMinutes'],
      6,
    );
  });

  test('parses and caches every shared scheduled policy value', () async {
    final fixture = Map<String, dynamic>.from(
      jsonDecode(
            await File(
              'test/fixtures/shared_scheduled_policy.json',
            ).readAsString(),
          )
          as Map,
    );
    final storage = await LocalStorage.create();
    final service = RideConfigService(
      storage: storage,
      connectivity: ConnectivityService(),
      apiBaseUri: Uri.parse('https://api.example.test'),
      fetcher: (_) async => fixture,
    );
    addTearDown(service.dispose);

    await service.refresh();

    final policy = service.sharedScheduledPolicy;
    expect(service.sharedRideSeatCapacity, 4);
    expect(policy.enabled, isTrue);
    expect(policy.sharedOnly, isTrue);
    expect(policy.timezone, 'Africa/Lagos');
    expect(policy.utcOffsetMinutes, 60);
    expect(policy.startMinutes, 480);
    expect(policy.endMinutes, 600);
    expect(policy.intervalMinutes, 30);
    expect(policy.bookingDaysAhead, 2);
    expect(policy.dispatchLeadMinutes, 45);
    expect(policy.pickupReminderLeadMinutes, 30);
    expect(policy.finalReminderLeadMinutes, 10);
    expect(policy.bookingCutoffBufferMinutes, 10);
    expect(policy.latestArrivalWindowMinutes, 35);
    expect(policy.maxDriversPerDeparture, 6);
    expect(policy.alternativeLimit, 4);
    expect(
      storage.getJsonMap(
        'ride_config_v1',
      )?['sharedScheduledRide']?['batchCapacity'],
      24,
    );
  });

  test('bounds reminder defaults to a shorter dispatch window', () {
    final policy = SharedScheduledRidePolicy.fromJson({
      'dispatchLeadMinutes': 8,
    });

    expect(policy.finalReminderLeadMinutes, 7);
    expect(policy.pickupReminderLeadMinutes, 8);
  });

  test(
    'coalesces concurrent config refreshes into one network request',
    () async {
      final response = Completer<Map<String, dynamic>?>();
      var fetchCount = 0;
      final storage = await LocalStorage.create();
      final service = RideConfigService(
        storage: storage,
        connectivity: ConnectivityService(),
        apiBaseUri: Uri.parse('https://api.example.test'),
        fetcher: (_) {
          fetchCount += 1;
          return response.future;
        },
      );
      addTearDown(service.dispose);

      final first = service.refresh();
      final second = service.refresh();
      expect(fetchCount, 1);

      response.complete({
        'sharedRide': {'seatCapacity': 4},
        'sharedScheduledRide': {'intervalMinutes': 30},
      });
      await Future.wait([first, second]);

      expect(fetchCount, 1);
      expect(service.sharedScheduledPolicy.intervalMinutes, 30);
    },
  );
}
