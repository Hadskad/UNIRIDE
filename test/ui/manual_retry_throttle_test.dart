import 'package:flutter_test/flutter_test.dart';
import 'package:uniride/ui/manual_retry_throttle.dart';

void main() {
  group('ManualRetryController', () {
    test('allows the first attempt immediately and delays after failure', () {
      var now = DateTime(2026, 1, 1, 12);
      final retry = ManualRetryController(clock: () => now);
      addTearDown(retry.dispose);

      expect(retry.canRun, isTrue);

      retry.recordFailure();

      expect(retry.canRun, isFalse);
      expect(retry.buttonLabel('Retry'), 'Retry in 3s');

      now = now.add(const Duration(seconds: 3));

      expect(retry.canRun, isTrue);
      expect(retry.buttonLabel('Retry'), 'Retry');
    });

    test('backs off repeated failures within the quiet window', () {
      var now = DateTime(2026, 1, 1, 12);
      final retry = ManualRetryController(clock: () => now);
      addTearDown(retry.dispose);

      retry.recordFailure();
      now = now.add(const Duration(seconds: 3));
      retry.recordFailure();

      expect(retry.canRun, isFalse);
      expect(retry.buttonLabel('Retry'), 'Retry in 6s');
    });

    test('caps repeated failures until the quiet window has elapsed', () {
      var now = DateTime(2026, 1, 1, 12);
      final retry = ManualRetryController(clock: () => now);
      addTearDown(retry.dispose);

      for (final delay in const <Duration>[
        Duration(seconds: 3),
        Duration(seconds: 6),
        Duration(seconds: 12),
        Duration(seconds: 24),
      ]) {
        retry.recordFailure();
        now = now.add(delay);
      }
      retry.recordFailure();

      expect(retry.canRun, isFalse);
      expect(retry.buttonLabel('Retry'), 'Retry in 2m');

      now = now.add(const Duration(seconds: 119));
      expect(retry.canRun, isFalse);

      now = now.add(const Duration(seconds: 1));
      expect(retry.canRun, isTrue);
      expect(retry.buttonLabel('Retry'), 'Retry');
    });

    test('resets after a successful attempt', () {
      var now = DateTime(2026, 1, 1, 12);
      final retry = ManualRetryController(clock: () => now);
      addTearDown(retry.dispose);

      retry.recordFailure();
      retry.recordSuccess();

      expect(retry.canRun, isTrue);
      expect(retry.buttonLabel('Retry'), 'Retry');
    });

    test('does not run the operation during cooldown', () async {
      var now = DateTime(2026, 1, 1, 12);
      final retry = ManualRetryController(clock: () => now);
      addTearDown(retry.dispose);

      final firstResult = await retry.run(() async => false);
      var ranAgain = false;
      final secondResult = await retry.run(() async {
        ranAgain = true;
        return true;
      });

      expect(firstResult, isFalse);
      expect(secondResult, isFalse);
      expect(ranAgain, isFalse);
      expect(retry.canRun, isFalse);
    });
  });
}
