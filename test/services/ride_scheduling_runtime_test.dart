import 'dart:async';

import 'package:flutter_test/flutter_test.dart';
import 'package:uniride/services/ride_scheduling_runtime.dart';

void main() {
  test('deduplicates preparation and respects dependency ordering', () async {
    final connectivity = Completer<void>();
    final hive = Completer<void>();
    final events = <String>[];

    final runtime = RideSchedulingRuntime(
      initializeConnectivity: () {
        events.add('connectivity:start');
        return connectivity.future;
      },
      initializeHive: () {
        events.add('hive:start');
        return hive.future;
      },
      initializePickups: () async {
        events.add('pickups');
      },
      initializeSync: () async {
        events.add('sync');
      },
      initializeRideConfig: () async {
        events.add('config');
      },
      initializeRideSession: () async {
        events.add('session');
      },
      initializeSupabase: () async {
        events.add('supabase');
      },
      startSupabaseAuthBridge: () async {
        events.add('auth-bridge');
      },
    );
    addTearDown(runtime.dispose);

    final first = runtime.prepare();
    final second = runtime.prepare();

    expect(identical(first, second), isTrue);
    expect(runtime.state, RideSchedulingRuntimeState.preparing);
    expect(events, containsAll(<String>['connectivity:start', 'hive:start']));
    expect(events, isNot(contains('pickups')));
    expect(events, isNot(contains('config')));

    hive.complete();
    await Future<void>.delayed(Duration.zero);
    expect(events, contains('pickups'));
    expect(events, isNot(contains('config')));

    connectivity.complete();
    await first;
    await Future<void>.delayed(Duration.zero);

    expect(runtime.state, RideSchedulingRuntimeState.ready);
    expect(
      events,
      containsAllInOrder(<String>['config', 'supabase', 'auth-bridge']),
    );
  });

  test('allows a failed preparation to be retried', () async {
    var syncAttempts = 0;
    Future<void> succeeds() async {}

    final runtime = RideSchedulingRuntime(
      initializeConnectivity: succeeds,
      initializeHive: succeeds,
      initializePickups: succeeds,
      initializeSync: () async {
        syncAttempts += 1;
        if (syncAttempts == 1) throw StateError('database unavailable');
      },
      initializeRideConfig: succeeds,
      initializeRideSession: succeeds,
      initializeSupabase: succeeds,
      startSupabaseAuthBridge: succeeds,
    );
    addTearDown(runtime.dispose);

    await expectLater(runtime.prepare(), throwsStateError);
    expect(runtime.state, RideSchedulingRuntimeState.failed);

    await runtime.prepare();

    expect(syncAttempts, 2);
    expect(runtime.state, RideSchedulingRuntimeState.ready);
  });
}
