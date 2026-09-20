import 'dart:async';

import 'package:flutter_test/flutter_test.dart';
import 'package:uniride/app/app_startup_coordinator.dart';

void main() {
  testWidgets('local preparation retains priority after a long payment', (
    tester,
  ) async {
    final coordinator = AppStartupCoordinator(now: tester.binding.clock.now);
    addTearDown(coordinator.dispose);
    coordinator.setSession('student');
    coordinator.markHomeInteractive();
    final release = coordinator.acquirePaymentActivity();
    final events = <String>[];
    coordinator.enqueueOptional('network', () async => events.add('network'));
    coordinator.enqueueOptional(
      'local',
      () async => events.add('local'),
      delay: coordinator.idleDelay,
    );
    await tester.pump(const Duration(seconds: 10));
    release();
    await tester.pump(coordinator.idleDelay);
    expect(events, ['local', 'network']);
  });

  testWidgets('old payment release cannot release a new session activity', (
    tester,
  ) async {
    final coordinator = AppStartupCoordinator(now: tester.binding.clock.now);
    addTearDown(coordinator.dispose);
    coordinator.setSession('one');
    final oldRelease = coordinator.acquirePaymentActivity();
    coordinator.setSession('two');
    final newRelease = coordinator.acquirePaymentActivity();
    oldRelease();
    expect(coordinator.paymentActive, isTrue);
    newRelease();
    expect(coordinator.paymentActive, isFalse);
  });

  testWidgets('home, idle and online stages gate optional work', (
    tester,
  ) async {
    final coordinator = AppStartupCoordinator(now: tester.binding.clock.now);
    addTearDown(coordinator.dispose);
    final events = <String>[];
    coordinator.setSession('student');
    coordinator.enqueueOptional(
      'local',
      () async => events.add('local'),
      delay: const Duration(milliseconds: 500),
    );
    coordinator.enqueueOptional('network', () async => events.add('network'));
    await tester.pump(const Duration(seconds: 3));
    expect(events, isEmpty);
    coordinator.markHomeInteractive();
    await tester.pump(const Duration(milliseconds: 499));
    expect(events, isEmpty);
    await tester.pump(const Duration(milliseconds: 1));
    expect(events, ['local']);
    await tester.pump(const Duration(milliseconds: 1500));
    expect(events, ['local', 'network']);
  });

  testWidgets('nested payment leases survive background and pause admission', (
    tester,
  ) async {
    final coordinator = AppStartupCoordinator(now: tester.binding.clock.now);
    addTearDown(coordinator.dispose);
    coordinator.setSession('student');
    coordinator.markHomeInteractive();
    final first = coordinator.acquirePaymentActivity();
    final second = coordinator.acquirePaymentActivity();
    var calls = 0;
    coordinator.enqueueOptional('network', () async {
      calls++;
    });
    coordinator.setForeground(false);
    await tester.pump(const Duration(seconds: 3));
    coordinator.setForeground(true);
    first();
    first();
    await tester.pump(const Duration(seconds: 3));
    expect(calls, 0);
    second();
    await tester.pump(const Duration(milliseconds: 500));
    expect(calls, 1);
  });

  testWidgets(
    'running work finishes and stale queued work is dropped on logout',
    (tester) async {
      final coordinator = AppStartupCoordinator(now: tester.binding.clock.now);
      addTearDown(coordinator.dispose);
      final running = Completer<void>();
      var calls = 0;
      coordinator.setSession('student');
      coordinator.markHomeInteractive();
      coordinator.enqueueOptional('one', () => running.future);
      coordinator.enqueueOptional('two', () async {
        calls++;
      });
      await tester.pump(const Duration(seconds: 2));
      coordinator.setSession(null);
      running.complete();
      await tester.pump();
      expect(calls, 0);
      coordinator.setSession('another');
      coordinator.markHomeInteractive();
      coordinator.enqueueOptional('two', () async {
        calls++;
      });
      await tester.pump(const Duration(seconds: 2));
      expect(calls, 1);
    },
  );

  testWidgets('failure releases queue and an explicit retry can run', (
    tester,
  ) async {
    final coordinator = AppStartupCoordinator(now: tester.binding.clock.now);
    addTearDown(coordinator.dispose);
    coordinator.setSession('student');
    coordinator.markHomeInteractive();
    coordinator.enqueueOptional('one', () async {
      throw StateError('failed');
    });
    var calls = 0;
    await tester.pump(const Duration(seconds: 2));
    coordinator.enqueueOptional('one', () async {
      calls++;
    });
    await tester.pump();
    expect(calls, 1);
  });
}
