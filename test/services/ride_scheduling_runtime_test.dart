import 'dart:async';

import 'package:flutter_test/flutter_test.dart';
import 'package:uniride/services/ride_scheduling_runtime.dart';

void main() {
  test(
    'foreground demand promotes paused warmup without network dependencies',
    () async {
      final paused = Completer<void>();
      final events = <String>[];
      final runtime = _runtime(events);
      addTearDown(runtime.dispose);
      final background = runtime.ensureLocalReady(
        beforeStep: () => paused.future,
      );
      await Future<void>.delayed(Duration.zero);
      expect(events, isEmpty);
      final foreground = runtime.ensureSubmissionReady();
      expect(identical(background, foreground), isTrue);
      await foreground;
      expect(events, ['config', 'hive', 'pickups', 'sync', 'session']);
      paused.complete();
    },
  );

  test('completed local steps are retained after a later step fails', () async {
    final events = <String>[];
    var attempts = 0;
    final runtime = _runtime(
      events,
      sync: () async {
        if (++attempts == 1) throw StateError('disk busy');
      },
    );
    addTearDown(runtime.dispose);
    await expectLater(runtime.prepare(), throwsStateError);
    await runtime.prepare();
    expect(attempts, 2);
    expect(events.where((event) => event == 'hive'), hasLength(1));
    expect(events.where((event) => event == 'pickups'), hasLength(1));
  });

  test(
    'session switch prevents stale realtime preparation from continuing',
    () async {
      final network = Completer<void>();
      final events = <String>[];
      final runtime = _runtime(events, connectivity: () => network.future);
      addTearDown(runtime.dispose);
      final old = runtime.ensureRealtimeReady();
      final rejected = expectLater(old, throwsStateError);
      runtime.resetSession();
      final current = runtime.ensureRealtimeReady();
      network.complete();
      await rejected;
      await current;
      expect(events.where((event) => event == 'auth'), hasLength(1));
    },
  );

  test(
    'disposal releases paused local preparation without running steps',
    () async {
      final paused = Completer<void>();
      final events = <String>[];
      final runtime = _runtime(events);
      final preparation = runtime.ensureLocalReady(
        beforeStep: () => paused.future,
      );
      final rejected = expectLater(preparation, throwsStateError);
      runtime.dispose();
      await rejected;
      paused.complete();
      expect(events, isEmpty);
    },
  );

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
    expect(events, contains('hive:start'));
    expect(events, isNot(contains('connectivity:start')));
    expect(events, isNot(contains('pickups')));
    expect(events, contains('config'));

    hive.complete();
    await Future<void>.delayed(Duration.zero);
    expect(events, contains('pickups'));
    expect(events, contains('config'));

    connectivity.complete();
    await first;
    await Future<void>.delayed(Duration.zero);

    expect(runtime.state, RideSchedulingRuntimeState.ready);
    expect(events, isNot(contains('supabase')));
    await runtime.ensureRealtimeReady();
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

RideSchedulingRuntime _runtime(
  List<String> events, {
  RideSchedulingTask? sync,
  RideSchedulingTask? connectivity,
}) => RideSchedulingRuntime(
  initializeConnectivity:
      connectivity ??
      () async {
        events.add('network');
      },
  initializeHive: () async {
    events.add('hive');
  },
  initializePickups: () async {
    events.add('pickups');
  },
  initializeSync:
      sync ??
      () async {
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
    events.add('auth');
  },
);
