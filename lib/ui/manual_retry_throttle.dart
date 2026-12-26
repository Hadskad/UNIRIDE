import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/foundation.dart';

typedef ManualRetryClock = DateTime Function();

class ManualRetryPolicy {
  const ManualRetryPolicy({
    this.backoffDelays = const <Duration>[
      Duration(seconds: 3),
      Duration(seconds: 6),
      Duration(seconds: 12),
      Duration(seconds: 24),
      Duration(seconds: 45),
    ],
    this.maxAttempts = 5,
    this.quietWindow = const Duration(minutes: 2),
  });

  final List<Duration> backoffDelays;
  final int maxAttempts;
  final Duration quietWindow;

  Duration delayForFailure(int failureCount) {
    if (backoffDelays.isEmpty) return Duration.zero;
    final index = (failureCount - 1).clamp(0, backoffDelays.length - 1);
    return backoffDelays[index];
  }
}

class ManualRetryController extends ChangeNotifier {
  ManualRetryController({
    ManualRetryPolicy policy = const ManualRetryPolicy(),
    ManualRetryClock? clock,
  }) : _policy = policy,
       _clock = clock ?? DateTime.now;

  final ManualRetryPolicy _policy;
  final ManualRetryClock _clock;

  Timer? _cooldownTimer;
  bool _running = false;
  bool _disposed = false;
  int _failureCount = 0;
  DateTime? _lastFailureAt;
  DateTime? _cooldownUntil;

  bool get running => _running;

  bool get canRun {
    _resetIfQuietWindowElapsed();
    return !_running && cooldownRemaining == Duration.zero;
  }

  Duration get cooldownRemaining {
    _resetIfQuietWindowElapsed();
    final until = _cooldownUntil;
    if (until == null) return Duration.zero;
    final remaining = until.difference(_clock());
    if (remaining <= Duration.zero) {
      _cooldownUntil = null;
      _cooldownTimer?.cancel();
      _cooldownTimer = null;
      return Duration.zero;
    }
    return remaining;
  }

  String buttonLabel(String readyLabel, {String? runningLabel}) {
    if (_running && runningLabel != null) return runningLabel;
    final remaining = cooldownRemaining;
    if (remaining <= Duration.zero) return readyLabel;
    return '$readyLabel in ${formatDelay(remaining)}';
  }

  Future<bool> run(Future<bool> Function() operation) async {
    if (!canRun) return false;
    _running = true;
    _notify();

    try {
      final succeeded = await operation();
      if (succeeded) {
        recordSuccess();
      } else {
        recordFailure();
      }
      return succeeded;
    } catch (_) {
      recordFailure();
      return false;
    } finally {
      _running = false;
      _notify();
    }
  }

  void recordSuccess() {
    _failureCount = 0;
    _lastFailureAt = null;
    _cooldownUntil = null;
    _cooldownTimer?.cancel();
    _cooldownTimer = null;
    _notify();
  }

  void recordFailure() {
    _resetIfQuietWindowElapsed();
    _failureCount += 1;
    final now = _clock();
    _lastFailureAt = now;
    final delay = _failureCount >= _policy.maxAttempts
        ? _policy.quietWindow
        : _policy.delayForFailure(_failureCount);
    _cooldownUntil = now.add(delay);
    _ensureCooldownTimer();
    _notify();
  }

  void reset() {
    recordSuccess();
  }

  @override
  void dispose() {
    _disposed = true;
    _cooldownTimer?.cancel();
    _cooldownTimer = null;
    super.dispose();
  }

  void _resetIfQuietWindowElapsed() {
    final lastFailureAt = _lastFailureAt;
    if (lastFailureAt == null) return;
    if (_clock().difference(lastFailureAt) < _policy.quietWindow) return;
    _failureCount = 0;
    _lastFailureAt = null;
    _cooldownUntil = null;
    _cooldownTimer?.cancel();
    _cooldownTimer = null;
  }

  void _ensureCooldownTimer() {
    if (_cooldownUntil == null || _cooldownTimer != null) return;
    _cooldownTimer = Timer.periodic(const Duration(seconds: 1), (_) {
      if (_disposed) return;
      final remaining = cooldownRemaining;
      if (remaining <= Duration.zero) {
        _cooldownTimer?.cancel();
        _cooldownTimer = null;
      }
      _notify();
    });
  }

  void _notify() {
    if (!_disposed) notifyListeners();
  }

  static String formatDelay(Duration duration) {
    final seconds = math.max(1, (duration.inMilliseconds / 1000).ceil());
    if (seconds < 60) return '${seconds}s';
    final minutes = (seconds / 60).ceil();
    return '${minutes}m';
  }
}
