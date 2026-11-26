import 'dart:async';

import 'package:flutter/widgets.dart';

import '../../services/connectivity_service.dart';

enum PhoneVerificationRequestPhase { idle, sending, codeSent, retryRequired }

enum PhoneVerificationRetryReason { offline, networkFailure, timedOut }

class PhoneVerificationRequestCoordinator extends ChangeNotifier
    with WidgetsBindingObserver {
  PhoneVerificationRequestCoordinator({
    required ConnectivityService connectivity,
    this.watchdogTimeout = const Duration(seconds: 30),
  }) : _connectivity = connectivity {
    _connectivity.addListener(_handleConnectivityChanged);
    WidgetsBinding.instance.addObserver(this);
  }

  final ConnectivityService _connectivity;
  final Duration watchdogTimeout;

  PhoneVerificationRequestPhase _phase = PhoneVerificationRequestPhase.idle;
  PhoneVerificationRetryReason? _retryReason;
  Timer? _watchdog;
  DateTime? _watchdogDeadline;
  Duration? _watchdogRemaining;
  int _generation = 0;
  bool _disposed = false;

  PhoneVerificationRequestPhase get phase => _phase;
  PhoneVerificationRetryReason? get retryReason => _retryReason;
  bool get isOnline => _connectivity.isOnline;

  Future<int?> beginRequest() async {
    try {
      await _connectivity.start();
    } catch (_) {
      // Transport detection is advisory. Firebase and the watchdog remain the
      // authority when the platform connectivity plugin is unavailable.
    }
    if (_disposed) return null;

    _cancelWatchdog();
    _generation += 1;
    if (!isOnline) {
      _phase = PhoneVerificationRequestPhase.retryRequired;
      _retryReason = PhoneVerificationRetryReason.offline;
      notifyListeners();
      return null;
    }

    _phase = PhoneVerificationRequestPhase.sending;
    _retryReason = null;
    _watchdogRemaining = watchdogTimeout;
    _armWatchdog();
    notifyListeners();
    return _generation;
  }

  bool acceptsCallback(int generation) {
    return !_disposed &&
        generation == _generation &&
        (_phase == PhoneVerificationRequestPhase.sending ||
            _phase == PhoneVerificationRequestPhase.codeSent);
  }

  bool markCodeSent(int generation) {
    if (!acceptsCallback(generation)) return false;
    _cancelWatchdog();
    _phase = PhoneVerificationRequestPhase.codeSent;
    _retryReason = null;
    notifyListeners();
    return true;
  }

  bool finishRequest(int generation) {
    if (!acceptsCallback(generation)) return false;
    _cancelWatchdog();
    _generation += 1;
    _phase = PhoneVerificationRequestPhase.idle;
    _retryReason = null;
    notifyListeners();
    return true;
  }

  bool requireRetry(
    int generation, {
    required PhoneVerificationRetryReason reason,
  }) {
    if (!acceptsCallback(generation)) return false;
    _cancelWatchdog();
    _generation += 1;
    _phase = PhoneVerificationRequestPhase.retryRequired;
    _retryReason = reason;
    notifyListeners();
    return true;
  }

  void cancelRequest() {
    if (_disposed) return;
    _cancelWatchdog();
    _generation += 1;
    _phase = PhoneVerificationRequestPhase.idle;
    _retryReason = null;
    notifyListeners();
  }

  void _handleConnectivityChanged() {
    if (_disposed) return;
    notifyListeners();
  }

  void _armWatchdog() {
    if (_disposed || _phase != PhoneVerificationRequestPhase.sending) return;
    final remaining = _watchdogRemaining ?? watchdogTimeout;
    _watchdogRemaining = remaining;
    _watchdogDeadline = DateTime.now().add(remaining);
    _watchdog = Timer(remaining, _handleWatchdogExpired);
  }

  void _handleWatchdogExpired() {
    _watchdog = null;
    _watchdogDeadline = null;
    _watchdogRemaining = null;
    if (_disposed || _phase != PhoneVerificationRequestPhase.sending) return;
    _generation += 1;
    _phase = PhoneVerificationRequestPhase.retryRequired;
    _retryReason = isOnline
        ? PhoneVerificationRetryReason.timedOut
        : PhoneVerificationRetryReason.offline;
    notifyListeners();
  }

  void _pauseWatchdog() {
    final deadline = _watchdogDeadline;
    if (_watchdog == null || deadline == null) return;
    final remaining = deadline.difference(DateTime.now());
    _watchdogRemaining = remaining.isNegative ? Duration.zero : remaining;
    _watchdog?.cancel();
    _watchdog = null;
    _watchdogDeadline = null;
  }

  void _resumeWatchdog() {
    if (_watchdog != null || _phase != PhoneVerificationRequestPhase.sending) {
      return;
    }
    _armWatchdog();
  }

  void _cancelWatchdog() {
    _watchdog?.cancel();
    _watchdog = null;
    _watchdogDeadline = null;
    _watchdogRemaining = null;
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    switch (state) {
      case AppLifecycleState.resumed:
        _resumeWatchdog();
        break;
      case AppLifecycleState.inactive:
      case AppLifecycleState.hidden:
      case AppLifecycleState.paused:
      case AppLifecycleState.detached:
        _pauseWatchdog();
        break;
    }
  }

  @override
  void dispose() {
    if (_disposed) return;
    _disposed = true;
    _generation += 1;
    _cancelWatchdog();
    WidgetsBinding.instance.removeObserver(this);
    _connectivity.removeListener(_handleConnectivityChanged);
    super.dispose();
  }
}
