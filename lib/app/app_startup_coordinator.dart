import 'dart:async';

import 'package:flutter/foundation.dart';

typedef StartupTask = Future<void> Function();

/// Controls admission of optional work, never cancellation of a running transfer.
class AppStartupCoordinator extends ChangeNotifier {
  AppStartupCoordinator({
    DateTime Function()? now,
    this.idleDelay = const Duration(milliseconds: 500),
    this.onlineDelay = const Duration(seconds: 2),
    this.onMilestone,
  }) : _now = now ?? DateTime.now;

  final DateTime Function() _now;
  final Duration idleDelay;
  final Duration onlineDelay;
  final void Function(String)? onMilestone;
  final Map<String, _StartupWork> _queue = {};
  final List<Completer<void>> _idleWaiters = [];
  Timer? _timer;
  DateTime? _homeAt;
  DateTime? _interactionAt;
  String? _session;
  int _generation = 0;
  int _paymentActivities = 0;
  int _pointers = 0;
  bool _foreground = true;
  bool _running = false;
  bool _disposed = false;
  bool _homeVisible = true;
  bool _notificationScheduled = false;

  int get generation => _generation;
  String? get sessionUid => _session;
  bool get hasHome => _homeAt != null;
  bool get homeVisible => _homeVisible;
  void setHomeVisible(bool value) {
    _homeVisible = value;
    recordInteraction();
  }

  bool get paymentActive => _paymentActivities > 0;
  bool get isIdle =>
      !_disposed &&
      hasHome &&
      _foreground &&
      !paymentActive &&
      _pointers == 0 &&
      _now().difference(_interactionAt ?? _homeAt!) >= idleDelay;
  bool isCurrent(int generation) => !_disposed && generation == _generation;

  void setSession(String? uid) {
    if (_disposed || _session == uid) return;
    _session = uid;
    _generation++;
    _homeAt = null;
    _interactionAt = null;
    _paymentActivities = 0;
    _pointers = 0;
    _homeVisible = true;
    _queue.clear();
    _cancelWaiters();
    _changed();
  }

  bool markHomeInteractive() {
    if (_disposed || _session == null || hasHome) return false;
    _homeAt = _now();
    onMilestone?.call('home interactive');
    _changed();
    return true;
  }

  void setForeground(bool value) {
    if (_disposed || _foreground == value) return;
    _foreground = value;
    if (!value) _pointers = 0;
    recordInteraction();
  }

  void pointerDown() {
    _pointers++;
    recordInteraction();
  }

  void pointerUp() {
    if (_pointers > 0) _pointers--;
    recordInteraction();
  }

  void recordInteraction() {
    if (_disposed) return;
    _interactionAt = _now();
    _changed();
  }

  VoidCallback acquirePaymentActivity() {
    final generation = _generation;
    var released = false;
    _paymentActivities++;
    _changed();
    return () {
      if (released) return;
      released = true;
      if (!isCurrent(generation)) return;
      _paymentActivities--;
      recordInteraction();
    };
  }

  void enqueueOptional(String key, StartupTask task, {Duration? delay}) {
    if (_disposed || _session == null || _queue.containsKey(key)) return;
    _queue[key] = _StartupWork(task, delay ?? onlineDelay, _generation);
    _pump();
  }

  Future<void> waitForIdle() {
    if (_disposed) {
      return Future.error(StateError('Startup coordinator disposed'));
    }
    if (isIdle) return Future.value();
    final waiter = Completer<void>();
    _idleWaiters.add(waiter);
    _pump();
    return waiter.future;
  }

  void _changed() {
    if (_disposed) return;
    _pump();
    if (_notificationScheduled) return;
    _notificationScheduled = true;
    // Leases can change during widget mounting; publish after that build.
    scheduleMicrotask(() {
      _notificationScheduled = false;
      if (!_disposed) notifyListeners();
    });
  }

  void _pump() {
    _timer?.cancel();
    if (_disposed ||
        !hasHome ||
        !_foreground ||
        paymentActive ||
        _pointers > 0) {
      return;
    }
    final idleIn = idleDelay - _now().difference(_interactionAt ?? _homeAt!);
    if (idleIn > Duration.zero) {
      _timer = Timer(idleIn, _pump);
      return;
    }
    final waiters = List<Completer<void>>.of(_idleWaiters);
    _idleWaiters.clear();
    for (final waiter in waiters) {
      waiter.complete();
    }
    if (_running || _queue.isEmpty) return;
    Duration? nextDelay;
    final entries = _queue.entries.toList()
      ..sort((a, b) => a.value.delay.compareTo(b.value.delay));
    for (final entry in entries) {
      final work = entry.value;
      final remaining = work.delay - _now().difference(_homeAt!);
      if (remaining > Duration.zero) {
        if (nextDelay == null || remaining < nextDelay) nextDelay = remaining;
        continue;
      }
      _running = true;
      unawaited(_run(entry.key, work));
      return;
    }
    if (nextDelay != null) _timer = Timer(nextDelay, _pump);
  }

  Future<void> _run(String key, _StartupWork work) async {
    try {
      if (!isCurrent(work.generation)) return;
      onMilestone?.call('$key start');
      await work.task();
      if (isCurrent(work.generation)) onMilestone?.call('$key complete');
    } catch (error) {
      if (isCurrent(work.generation)) {
        onMilestone?.call('$key failed');
        debugPrint('[Startup] $key failed: ${error.runtimeType}');
      }
    } finally {
      if (identical(_queue[key], work)) _queue.remove(key);
      _running = false;
      _pump();
    }
  }

  void _cancelWaiters() {
    for (final waiter in _idleWaiters) {
      waiter.completeError(StateError('Startup session ended'));
    }
    _idleWaiters.clear();
  }

  @override
  void dispose() {
    _disposed = true;
    _timer?.cancel();
    _queue.clear();
    _cancelWaiters();
    super.dispose();
  }
}

class _StartupWork {
  _StartupWork(this.task, this.delay, this.generation);
  final StartupTask task;
  final Duration delay;
  final int generation;
}
