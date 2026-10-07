import 'dart:async';
import 'dart:math';

import 'package:flutter/foundation.dart';

import 'connectivity_service.dart';
import 'wallet_withdrawal_service.dart';

/// Reconciles a locally persisted withdrawal with the server without ever
/// submitting the withdrawal again.
///
/// Temporary failures are retried with bounded backoff. A connectivity return,
/// app resume, or fresh authoritative withdrawal snapshot starts a fresh
/// bounded retry cycle. All triggers are coalesced behind one in-flight status
/// request.
class PendingWithdrawalRecoveryCoordinator extends ChangeNotifier {
  PendingWithdrawalRecoveryCoordinator({
    required WalletWithdrawalService withdrawalService,
    ConnectivityService? connectivity,
    List<Duration> retryDelays = defaultRetryDelays,
    Duration Function(Duration maximumDelay)? retryDelayJitter,
  }) : _withdrawalService = withdrawalService,
       _connectivity = connectivity,
       _retryDelays = List<Duration>.unmodifiable(retryDelays),
       _retryDelayJitter = retryDelayJitter ?? _jitteredDelay,
       _online = connectivity?.isOnline ?? true {
    _connectivity?.addListener(_handleConnectivityChanged);
  }

  static const List<Duration> defaultRetryDelays = <Duration>[
    Duration(seconds: 2),
    Duration(seconds: 5),
    Duration(seconds: 15),
    Duration(seconds: 30),
  ];

  final WalletWithdrawalService _withdrawalService;
  final ConnectivityService? _connectivity;
  final List<Duration> _retryDelays;
  final Duration Function(Duration maximumDelay) _retryDelayJitter;

  Timer? _retryTimer;
  Object? _lastAuthoritativeRevision;
  String? _userId;
  WalletWithdrawalRecoveryResult? _lastResult;
  Object? _lastError;
  bool _online;
  bool _foreground = true;
  bool _suspended = false;
  bool _inFlight = false;
  bool _needsRetry = false;
  bool _retryExhausted = false;
  bool _runAfterFlight = false;
  bool _resetBackoffAfterFlight = false;
  bool _disposed = false;
  int _nextRetryIndex = 0;
  int _generation = 0;
  int _outcomeVersion = 0;

  bool get isRecovering => _inFlight;
  bool get needsRetry => _needsRetry;
  bool get retryExhausted => _retryExhausted;
  bool get hasBlockingUncertainty =>
      _inFlight ||
      _needsRetry ||
      _lastResult?.status == 'unknown' ||
      _lastError != null;
  int get outcomeVersion => _outcomeVersion;
  WalletWithdrawalRecoveryResult? get lastResult => _lastResult;
  Object? get lastError => _lastError;

  /// Records a new server-confirmed withdrawal snapshot for [userId].
  /// Rebuilds with the same snapshot object do not produce extra requests.
  void observeAuthoritativeSnapshot({
    required String userId,
    required Object revision,
  }) {
    if (_disposed) return;
    final normalizedUserId = userId.trim();
    if (normalizedUserId.isEmpty) return;
    if (_userId != normalizedUserId) {
      _resetForUser(normalizedUserId);
    }
    if (identical(_lastAuthoritativeRevision, revision)) return;
    _lastAuthoritativeRevision = revision;
    _requestImmediate(resetBackoff: true);
  }

  /// Compatibility entry point for wallet surfaces without the coordinated
  /// authoritative snapshot model.
  void requestRecovery() {
    if (_disposed) return;
    _requestImmediate(resetBackoff: true);
  }

  void setForeground(bool foreground) {
    if (_disposed || _foreground == foreground) return;
    _foreground = foreground;
    if (!foreground) {
      _retryTimer?.cancel();
      _retryTimer = null;
      return;
    }
    if (_needsRetry) _requestImmediate(resetBackoff: true);
  }

  /// Prevents background recovery from overlapping a user-driven withdrawal
  /// flow, which performs its own recovery preflight.
  void setSuspended(bool suspended) {
    if (_disposed || _suspended == suspended) return;
    _suspended = suspended;
    if (suspended) {
      _retryTimer?.cancel();
      _retryTimer = null;
      return;
    }
    if (_needsRetry) _requestImmediate(resetBackoff: true);
  }

  void retryNow() {
    if (_disposed) return;
    _requestImmediate(resetBackoff: true);
  }

  void _handleConnectivityChanged() {
    if (_disposed) return;
    final nextOnline = _connectivity?.isOnline ?? true;
    if (_online == nextOnline) return;
    _online = nextOnline;
    if (!nextOnline) {
      _retryTimer?.cancel();
      _retryTimer = null;
      return;
    }
    if (_needsRetry) _requestImmediate(resetBackoff: true);
  }

  void _resetForUser(String userId) {
    _generation++;
    _userId = userId;
    _lastAuthoritativeRevision = null;
    _lastResult = null;
    _lastError = null;
    _needsRetry = false;
    _retryExhausted = false;
    _nextRetryIndex = 0;
    _retryTimer?.cancel();
    _retryTimer = null;
    if (_inFlight) {
      _runAfterFlight = true;
      _resetBackoffAfterFlight = true;
    }
  }

  void _requestImmediate({required bool resetBackoff}) {
    if (_disposed) return;
    if (resetBackoff) {
      _nextRetryIndex = 0;
      _retryExhausted = false;
    }
    _retryTimer?.cancel();
    _retryTimer = null;
    if (!_online || !_foreground || _suspended) {
      _needsRetry = true;
      _notify();
      return;
    }
    if (_inFlight) {
      _runAfterFlight = true;
      _resetBackoffAfterFlight |= resetBackoff;
      return;
    }
    unawaited(_runRecovery());
  }

  Future<void> _runRecovery() async {
    if (_disposed || _inFlight || !_online || !_foreground || _suspended) {
      return;
    }
    final generation = _generation;
    _inFlight = true;
    _needsRetry = false;
    _retryExhausted = false;
    _notify();

    WalletWithdrawalRecoveryResult? result;
    Object? error;
    try {
      result = await _withdrawalService.recoverPendingWithdrawal();
    } catch (caught) {
      error = caught;
    } finally {
      if (!_disposed) _inFlight = false;
    }
    if (_disposed) return;

    if (generation != _generation) {
      final shouldRun = _runAfterFlight;
      final shouldReset = _resetBackoffAfterFlight;
      _runAfterFlight = false;
      _resetBackoffAfterFlight = false;
      _notify();
      if (shouldRun) _requestImmediate(resetBackoff: shouldReset);
      return;
    }

    _lastResult = result;
    _lastError = error;
    _outcomeVersion++;
    _needsRetry = error == null && result?.shouldRetry == true;

    final shouldRunImmediately = _runAfterFlight && _needsRetry;
    final shouldResetBackoff = _resetBackoffAfterFlight;
    _runAfterFlight = false;
    _resetBackoffAfterFlight = false;

    if (shouldRunImmediately) {
      _notify();
      _requestImmediate(resetBackoff: shouldResetBackoff);
      return;
    }
    if (_needsRetry) _scheduleRetry();
    _notify();
  }

  void _scheduleRetry() {
    _retryTimer?.cancel();
    _retryTimer = null;
    if (!_online || !_foreground || _suspended) return;
    if (_nextRetryIndex >= _retryDelays.length) {
      _retryExhausted = true;
      return;
    }
    final delay = _retryDelayJitter(_retryDelays[_nextRetryIndex++]);
    _retryTimer = Timer(delay, () {
      _retryTimer = null;
      if (_disposed || !_needsRetry) return;
      if (!_online || !_foreground || _suspended) return;
      unawaited(_runRecovery());
    });
  }

  void _notify() {
    if (!_disposed) notifyListeners();
  }

  @override
  void dispose() {
    if (_disposed) return;
    _disposed = true;
    _retryTimer?.cancel();
    _connectivity?.removeListener(_handleConnectivityChanged);
    super.dispose();
  }
}

final Random _retryRandom = Random();

Duration _jitteredDelay(Duration maximumDelay) {
  final maximumMs = maximumDelay.inMilliseconds;
  if (maximumMs <= 1) return maximumDelay;
  final minimumMs = maximumMs ~/ 2;
  return Duration(
    milliseconds: minimumMs + _retryRandom.nextInt(maximumMs - minimumMs + 1),
  );
}
