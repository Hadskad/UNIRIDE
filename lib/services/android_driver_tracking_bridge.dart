import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';

class AndroidDriverTrackingSnapshot {
  const AndroidDriverTrackingSnapshot({
    required this.driverOnline,
    required this.userRequestedOffline,
    required this.driverId,
    required this.mode,
    required this.status,
    required this.serviceRunning,
    required this.startedAtMs,
    required this.updatedAtMs,
    required this.connectivityOnline,
    required this.lastKnownLat,
    required this.lastKnownLng,
    required this.lastSampledAtMs,
    required this.lastPostAttemptAtMs,
    required this.lastAckAtMs,
    required this.pendingPayloadJson,
    required this.failureCount,
  });

  const AndroidDriverTrackingSnapshot.offline()
    : driverOnline = false,
      userRequestedOffline = false,
      driverId = null,
      mode = 'onlineIdle',
      status = 'offline',
      serviceRunning = false,
      startedAtMs = null,
      updatedAtMs = 0,
      connectivityOnline = null,
      lastKnownLat = null,
      lastKnownLng = null,
      lastSampledAtMs = null,
      lastPostAttemptAtMs = null,
      lastAckAtMs = null,
      pendingPayloadJson = null,
      failureCount = 0;

  final bool driverOnline;
  final bool userRequestedOffline;
  final String? driverId;
  final String mode;
  final String status;
  final bool serviceRunning;
  final int? startedAtMs;
  final int updatedAtMs;
  final bool? connectivityOnline;
  final double? lastKnownLat;
  final double? lastKnownLng;
  final int? lastSampledAtMs;
  final int? lastPostAttemptAtMs;
  final int? lastAckAtMs;
  final String? pendingPayloadJson;
  final int failureCount;

  bool get hasPendingPayload {
    final payload = pendingPayloadJson?.trim();
    return payload != null && payload.isNotEmpty;
  }

  factory AndroidDriverTrackingSnapshot.fromMap(Map<Object?, Object?> raw) {
    int? asInt(Object? value) {
      if (value is int) return value;
      if (value is num) return value.toInt();
      return int.tryParse((value ?? '').toString());
    }

    double? asDouble(Object? value) {
      if (value is double) return value;
      if (value is num) return value.toDouble();
      return double.tryParse((value ?? '').toString());
    }

    bool? asBool(Object? value) {
      if (value is bool) return value;
      if (value is num) return value != 0;
      final normalized = (value ?? '').toString().trim().toLowerCase();
      if (normalized == 'true') return true;
      if (normalized == 'false') return false;
      return null;
    }

    final driverId = (raw['driverId'] ?? '').toString().trim();
    final pendingPayload = (raw['pendingPayloadJson'] ?? '').toString().trim();
    return AndroidDriverTrackingSnapshot(
      driverOnline: asBool(raw['driverOnline']) ?? false,
      userRequestedOffline: asBool(raw['userRequestedOffline']) ?? false,
      driverId: driverId.isEmpty ? null : driverId,
      mode: (raw['mode'] ?? 'onlineIdle').toString(),
      status: (raw['status'] ?? 'offline').toString(),
      serviceRunning: asBool(raw['serviceRunning']) ?? false,
      startedAtMs: asInt(raw['startedAtMs']),
      updatedAtMs: asInt(raw['updatedAtMs']) ?? 0,
      connectivityOnline: asBool(raw['connectivityOnline']),
      lastKnownLat: asDouble(raw['lastKnownLat']),
      lastKnownLng: asDouble(raw['lastKnownLng']),
      lastSampledAtMs: asInt(raw['lastSampledAtMs']),
      lastPostAttemptAtMs: asInt(raw['lastPostAttemptAtMs']),
      lastAckAtMs: asInt(raw['lastAckAtMs']),
      pendingPayloadJson: pendingPayload.isEmpty ? null : pendingPayload,
      failureCount: asInt(raw['failureCount']) ?? 0,
    );
  }
}

class AndroidDriverTrackingDiagnosticsEvent {
  const AndroidDriverTrackingDiagnosticsEvent({
    required this.timestampMs,
    required this.type,
    required this.detail,
    required this.metadata,
  });

  final int timestampMs;
  final String type;
  final String detail;
  final Map<String, String> metadata;

  factory AndroidDriverTrackingDiagnosticsEvent.fromMap(
    Map<Object?, Object?> raw,
  ) {
    int asInt(Object? value) {
      if (value is int) return value;
      if (value is num) return value.toInt();
      return int.tryParse((value ?? '').toString()) ?? 0;
    }

    final metadataRaw = raw['metadata'];
    final metadata = <String, String>{};
    if (metadataRaw is Map) {
      for (final entry in metadataRaw.entries) {
        final key = (entry.key ?? '').toString().trim();
        if (key.isEmpty) continue;
        final value = (entry.value ?? '').toString().trim();
        if (value.isEmpty) continue;
        metadata[key] = value;
      }
    }

    return AndroidDriverTrackingDiagnosticsEvent(
      timestampMs: asInt(raw['timestampMs']),
      type: (raw['type'] ?? '').toString(),
      detail: (raw['detail'] ?? '').toString(),
      metadata: metadata,
    );
  }
}

class AndroidDriverTrackingDiagnosticsSnapshot {
  const AndroidDriverTrackingDiagnosticsSnapshot({
    required this.serviceStartedCount,
    required this.serviceStoppedCount,
    required this.locationReceivedCount,
    required this.keepaliveFiredCount,
    required this.postSuccessCount,
    required this.postFailureCount,
    required this.reconnectDetectedCount,
    required this.queueFlushCount,
    required this.recentEvents,
  });

  const AndroidDriverTrackingDiagnosticsSnapshot.empty()
    : serviceStartedCount = 0,
      serviceStoppedCount = 0,
      locationReceivedCount = 0,
      keepaliveFiredCount = 0,
      postSuccessCount = 0,
      postFailureCount = 0,
      reconnectDetectedCount = 0,
      queueFlushCount = 0,
      recentEvents = const [];

  final int serviceStartedCount;
  final int serviceStoppedCount;
  final int locationReceivedCount;
  final int keepaliveFiredCount;
  final int postSuccessCount;
  final int postFailureCount;
  final int reconnectDetectedCount;
  final int queueFlushCount;
  final List<AndroidDriverTrackingDiagnosticsEvent> recentEvents;

  factory AndroidDriverTrackingDiagnosticsSnapshot.fromMap(
    Map<Object?, Object?> raw,
  ) {
    int asInt(Object? value) {
      if (value is int) return value;
      if (value is num) return value.toInt();
      return int.tryParse((value ?? '').toString()) ?? 0;
    }

    final recentEventsRaw = raw['recentEvents'];
    final recentEvents = <AndroidDriverTrackingDiagnosticsEvent>[];
    if (recentEventsRaw is List) {
      for (final entry in recentEventsRaw) {
        if (entry is Map) {
          recentEvents.add(
            AndroidDriverTrackingDiagnosticsEvent.fromMap(
              entry.cast<Object?, Object?>(),
            ),
          );
        }
      }
    }

    return AndroidDriverTrackingDiagnosticsSnapshot(
      serviceStartedCount: asInt(raw['serviceStartedCount']),
      serviceStoppedCount: asInt(raw['serviceStoppedCount']),
      locationReceivedCount: asInt(raw['locationReceivedCount']),
      keepaliveFiredCount: asInt(raw['keepaliveFiredCount']),
      postSuccessCount: asInt(raw['postSuccessCount']),
      postFailureCount: asInt(raw['postFailureCount']),
      reconnectDetectedCount: asInt(raw['reconnectDetectedCount']),
      queueFlushCount: asInt(raw['queueFlushCount']),
      recentEvents: recentEvents,
    );
  }
}

class AndroidDriverTrackingBridge {
  AndroidDriverTrackingBridge();

  static const _channel = MethodChannel('com.neurax.uniride/driver_tracking');

  static const bool _nativeTrackingEnabled = bool.fromEnvironment(
    'UNIRIDE_ANDROID_NATIVE_DRIVER_TRACKING',
    defaultValue: false,
  );

  bool get nativeTrackingEnabled => _nativeTrackingEnabled;
  bool get isAvailable => _nativeTrackingEnabled && _isAndroid;

  Future<bool> startTracking({
    required String driverId,
    required String mode,
    Map<String, Object?>? authContext,
  }) async {
    if (!isAvailable) return false;
    final normalizedDriverId = driverId.trim();
    if (normalizedDriverId.isEmpty) return false;

    try {
      return await _channel.invokeMethod<bool>(
            'startTracking',
            <String, Object?>{
              'driverId': normalizedDriverId,
              'mode': mode,
              'authContext': authContext,
            },
          ) ??
          false;
    } on PlatformException {
      return false;
    }
  }

  Future<bool> stopTracking() async {
    if (!isAvailable) return false;
    try {
      return await _channel.invokeMethod<bool>('stopTracking') ?? false;
    } on PlatformException {
      return false;
    }
  }

  Future<bool> setTrackingMode(String mode) async {
    if (!isAvailable) return false;
    try {
      return await _channel.invokeMethod<bool>(
            'setTrackingMode',
            <String, Object?>{'mode': mode},
          ) ??
          false;
    } on PlatformException {
      return false;
    }
  }

  Future<AndroidDriverTrackingSnapshot> getTrackingSnapshot() async {
    if (!isAvailable) return const AndroidDriverTrackingSnapshot.offline();
    try {
      final result = await _channel.invokeMethod<Object?>(
        'getTrackingSnapshot',
      );
      if (result is Map<Object?, Object?>) {
        return AndroidDriverTrackingSnapshot.fromMap(result);
      }
      return const AndroidDriverTrackingSnapshot.offline();
    } on PlatformException {
      return const AndroidDriverTrackingSnapshot.offline();
    }
  }

  Future<AndroidDriverTrackingDiagnosticsSnapshot>
  getTrackingDiagnostics() async {
    if (!isAvailable) {
      return const AndroidDriverTrackingDiagnosticsSnapshot.empty();
    }
    try {
      final result = await _channel.invokeMethod<Object?>(
        'getTrackingDiagnostics',
      );
      if (result is Map<Object?, Object?>) {
        return AndroidDriverTrackingDiagnosticsSnapshot.fromMap(result);
      }
      return const AndroidDriverTrackingDiagnosticsSnapshot.empty();
    } on PlatformException {
      return const AndroidDriverTrackingDiagnosticsSnapshot.empty();
    }
  }

  bool get _isAndroid {
    if (kIsWeb) return false;
    return Platform.isAndroid;
  }
}
