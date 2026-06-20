import 'dart:async';

import 'package:flutter/foundation.dart';

import 'android_driver_tracking_bridge.dart';

class AndroidDriverTrackingSnapshotService extends ChangeNotifier {
  AndroidDriverTrackingSnapshotService({
    required AndroidDriverTrackingBridge bridge,
  }) : _bridge = bridge;

  static const _refreshInterval = Duration(seconds: 5);
  static const bool _diagnosticsVisible = !kReleaseMode;

  final AndroidDriverTrackingBridge _bridge;

  AndroidDriverTrackingSnapshot _snapshot =
      const AndroidDriverTrackingSnapshot.offline();
  AndroidDriverTrackingDiagnosticsSnapshot _diagnostics =
      const AndroidDriverTrackingDiagnosticsSnapshot.empty();
  Timer? _refreshTimer;
  Future<void>? _initFuture;
  bool _initialized = false;
  bool _refreshInFlight = false;
  bool _disposed = false;

  AndroidDriverTrackingSnapshot get snapshot => _snapshot;
  AndroidDriverTrackingDiagnosticsSnapshot get diagnostics => _diagnostics;
  bool get isEnabled => _bridge.isAvailable;
  bool get isInitialized => _initialized;
  bool get diagnosticsVisible => isEnabled && _diagnosticsVisible;

  String? get previewText {
    if (!isEnabled) return null;

    final parts = <String>[
      _snapshot.driverOnline ? 'online' : 'offline',
      _snapshot.status,
      _snapshot.mode,
    ];
    if (_snapshot.userRequestedOffline) {
      parts.add('user requested offline');
    }

    if (_snapshot.connectivityOnline != null) {
      parts.add(
        _snapshot.connectivityOnline! ? 'network online' : 'network offline',
      );
    }
    if (_snapshot.hasPendingPayload) {
      parts.add('pending payload');
    }
    if (_snapshot.lastPostAttemptAtMs != null) {
      parts.add('attempt ${_ageLabel(_snapshot.lastPostAttemptAtMs!)}');
    }
    if (_snapshot.lastAckAtMs != null) {
      parts.add('ack ${_ageLabel(_snapshot.lastAckAtMs!)}');
    }
    if (_snapshot.failureCount > 0) {
      parts.add('${_snapshot.failureCount} failures');
    }

    return 'Native Android preview: ${parts.join(' | ')}';
  }

  String? get diagnosticsPreviewText {
    if (!diagnosticsVisible) return null;

    final counters = [
      'starts ${_diagnostics.serviceStartedCount}',
      'stops ${_diagnostics.serviceStoppedCount}',
      'samples ${_diagnostics.locationReceivedCount}',
      'keepalives ${_diagnostics.keepaliveFiredCount}',
      'posts ok ${_diagnostics.postSuccessCount}',
      'posts failed ${_diagnostics.postFailureCount}',
      'reconnects ${_diagnostics.reconnectDetectedCount}',
      'flushes ${_diagnostics.queueFlushCount}',
    ].join(' | ');

    final recent = _diagnostics.recentEvents
        .take(3)
        .map((event) {
          final age = _ageLabel(event.timestampMs);
          final meta = _formatMetadata(event.metadata);
          final suffix = meta.isEmpty ? '' : ' ($meta)';
          return '$age ${event.type}: ${event.detail}$suffix';
        })
        .join('\n');

    if (recent.isEmpty) {
      return 'Native Android diagnostics: $counters';
    }
    return 'Native Android diagnostics: $counters\n$recent';
  }

  Future<void> init() async {
    if (_initialized) return;
    if (_disposed) return;

    final existing = _initFuture;
    if (existing != null) return existing;

    final initFuture = _runInit();
    _initFuture = initFuture;
    try {
      await initFuture;
    } finally {
      if (identical(_initFuture, initFuture)) {
        _initFuture = null;
      }
    }
  }

  Future<void> _runInit() async {
    if (_initialized || _disposed) return;
    if (!isEnabled) {
      _initialized = true;
      return;
    }

    await refreshSnapshot();
    if (_disposed) return;

    _refreshTimer ??= Timer.periodic(_refreshInterval, (_) {
      unawaited(refreshSnapshot());
    });
    _initialized = true;
  }

  Future<void> refreshSnapshot() async {
    if (_disposed || !isEnabled || _refreshInFlight) return;
    _refreshInFlight = true;
    try {
      final next = await _bridge.getTrackingSnapshot();
      final nextDiagnostics = diagnosticsVisible
          ? await _bridge.getTrackingDiagnostics()
          : const AndroidDriverTrackingDiagnosticsSnapshot.empty();
      if (_disposed) return;

      final previous = _snapshot;
      final diagnosticsChanged = !_areDiagnosticsEqual(
        _diagnostics,
        nextDiagnostics,
      );
      if (!_areEqual(previous, next) || diagnosticsChanged) {
        _snapshot = next;
        _diagnostics = nextDiagnostics;
        notifyListeners();
      }
    } finally {
      _refreshInFlight = false;
    }
  }

  @override
  void dispose() {
    _disposed = true;
    _refreshTimer?.cancel();
    _refreshTimer = null;
    super.dispose();
  }

  bool _areEqual(
    AndroidDriverTrackingSnapshot left,
    AndroidDriverTrackingSnapshot right,
  ) {
    return left.driverOnline == right.driverOnline &&
        left.userRequestedOffline == right.userRequestedOffline &&
        left.driverId == right.driverId &&
        left.mode == right.mode &&
        left.status == right.status &&
        left.serviceRunning == right.serviceRunning &&
        left.startedAtMs == right.startedAtMs &&
        left.updatedAtMs == right.updatedAtMs &&
        left.connectivityOnline == right.connectivityOnline &&
        left.lastKnownLat == right.lastKnownLat &&
        left.lastKnownLng == right.lastKnownLng &&
        left.lastSampledAtMs == right.lastSampledAtMs &&
        left.lastPostAttemptAtMs == right.lastPostAttemptAtMs &&
        left.lastAckAtMs == right.lastAckAtMs &&
        left.pendingPayloadJson == right.pendingPayloadJson &&
        left.failureCount == right.failureCount;
  }

  bool _areDiagnosticsEqual(
    AndroidDriverTrackingDiagnosticsSnapshot left,
    AndroidDriverTrackingDiagnosticsSnapshot right,
  ) {
    if (left.serviceStartedCount != right.serviceStartedCount ||
        left.serviceStoppedCount != right.serviceStoppedCount ||
        left.locationReceivedCount != right.locationReceivedCount ||
        left.keepaliveFiredCount != right.keepaliveFiredCount ||
        left.postSuccessCount != right.postSuccessCount ||
        left.postFailureCount != right.postFailureCount ||
        left.reconnectDetectedCount != right.reconnectDetectedCount ||
        left.queueFlushCount != right.queueFlushCount ||
        left.recentEvents.length != right.recentEvents.length) {
      return false;
    }

    for (var index = 0; index < left.recentEvents.length; index++) {
      final leftEvent = left.recentEvents[index];
      final rightEvent = right.recentEvents[index];
      if (leftEvent.timestampMs != rightEvent.timestampMs ||
          leftEvent.type != rightEvent.type ||
          leftEvent.detail != rightEvent.detail ||
          !_mapEquals(leftEvent.metadata, rightEvent.metadata)) {
        return false;
      }
    }
    return true;
  }

  bool _mapEquals(Map<String, String> left, Map<String, String> right) {
    if (left.length != right.length) return false;
    for (final entry in left.entries) {
      if (right[entry.key] != entry.value) return false;
    }
    return true;
  }

  String _formatMetadata(Map<String, String> metadata) {
    if (metadata.isEmpty) return '';

    const preferredOrder = <String>[
      'kind',
      'failureReason',
      'exceptionClass',
      'endpointHost',
      'responseCode',
      'status',
      'hasPendingPayload',
      'mode',
      'movementState',
      'targetPostIntervalMs',
      'accuracyMeters',
      'sampledAtMs',
      'ackAtMs',
      'driverId',
      'reason',
    ];

    final entries = <MapEntry<String, String>>[];
    for (final key in preferredOrder) {
      final value = metadata[key];
      if (value != null && value.isNotEmpty) {
        entries.add(MapEntry(key, value));
      }
    }
    for (final entry in metadata.entries) {
      if (preferredOrder.contains(entry.key)) continue;
      if (entry.value.isEmpty) continue;
      entries.add(entry);
    }

    return entries.map((entry) => '${entry.key}=${entry.value}').join(', ');
  }

  String _ageLabel(int timestampMs) {
    final deltaMs = DateTime.now().millisecondsSinceEpoch - timestampMs;
    if (deltaMs < 1000) return 'just now';
    final deltaSeconds = (deltaMs / 1000).floor();
    if (deltaSeconds < 60) return '${deltaSeconds}s ago';
    final deltaMinutes = (deltaSeconds / 60).floor();
    return '${deltaMinutes}m ago';
  }
}
