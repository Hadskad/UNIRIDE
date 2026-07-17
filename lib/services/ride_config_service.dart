import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:math' as math;

import 'package:flutter/foundation.dart';

import 'connectivity_service.dart';
import 'local_storage.dart';

const int kDefaultSharedRideSeatCapacity = 5;
const int kDefaultSharedScheduledDispatchLeadMinutes = 60;
const int kDefaultSharedScheduledPickupReminderLeadMinutes = 30;
const int kDefaultSharedScheduledFinalReminderLeadMinutes = 10;
const int kDefaultSharedScheduledBookingCutoffBufferMinutes = 5;
const int kDefaultSharedScheduledUtcOffsetMinutes = 60;
const int kDefaultSharedScheduledStartMinutes = 6 * 60;
const int kDefaultSharedScheduledEndMinutes = 18 * 60;
const int kDefaultSharedScheduledIntervalMinutes = 20;
const int kDefaultSharedScheduledBookingDaysAhead = 1;
const int kDefaultSharedScheduledLatestArrivalWindowMinutes = 40;
const int kDefaultSharedScheduledMaxDriversPerDeparture = 10;
const int kDefaultSharedScheduledAlternativeLimit = 3;

class SharedScheduledRidePolicy {
  const SharedScheduledRidePolicy({
    this.enabled = true,
    this.sharedOnly = true,
    this.timezone = 'Africa/Lagos',
    this.utcOffsetMinutes = kDefaultSharedScheduledUtcOffsetMinutes,
    this.startMinutes = kDefaultSharedScheduledStartMinutes,
    this.endMinutes = kDefaultSharedScheduledEndMinutes,
    this.intervalMinutes = kDefaultSharedScheduledIntervalMinutes,
    this.bookingDaysAhead = kDefaultSharedScheduledBookingDaysAhead,
    this.dispatchLeadMinutes = kDefaultSharedScheduledDispatchLeadMinutes,
    this.pickupReminderLeadMinutes =
        kDefaultSharedScheduledPickupReminderLeadMinutes,
    this.finalReminderLeadMinutes =
        kDefaultSharedScheduledFinalReminderLeadMinutes,
    this.bookingCutoffBufferMinutes =
        kDefaultSharedScheduledBookingCutoffBufferMinutes,
    this.latestArrivalWindowMinutes =
        kDefaultSharedScheduledLatestArrivalWindowMinutes,
    this.maxDriversPerDeparture = kDefaultSharedScheduledMaxDriversPerDeparture,
    this.alternativeLimit = kDefaultSharedScheduledAlternativeLimit,
  });

  final bool enabled;
  final bool sharedOnly;
  final String timezone;
  final int utcOffsetMinutes;
  final int startMinutes;
  final int endMinutes;
  final int intervalMinutes;
  final int bookingDaysAhead;
  final int dispatchLeadMinutes;
  final int pickupReminderLeadMinutes;
  final int finalReminderLeadMinutes;
  final int bookingCutoffBufferMinutes;
  final int latestArrivalWindowMinutes;
  final int maxDriversPerDeparture;
  final int alternativeLimit;

  static const defaults = SharedScheduledRidePolicy();

  Map<String, dynamic> toJson({required int sharedRideSeatCapacity}) => {
    'enabled': enabled,
    'sharedOnly': sharedOnly,
    'timezone': timezone,
    'utcOffsetMinutes': utcOffsetMinutes,
    'startMinutes': startMinutes,
    'endMinutes': endMinutes,
    'intervalMinutes': intervalMinutes,
    'bookingDaysAhead': bookingDaysAhead,
    'dispatchLeadMinutes': dispatchLeadMinutes,
    'pickupReminderLeadMinutes': pickupReminderLeadMinutes,
    'finalReminderLeadMinutes': finalReminderLeadMinutes,
    'bookingCutoffBufferMinutes': bookingCutoffBufferMinutes,
    'latestArrivalWindowMinutes': latestArrivalWindowMinutes,
    'maxDriversPerDeparture': maxDriversPerDeparture,
    'maxDriversPerBatch': maxDriversPerDeparture,
    'batchCapacity': sharedRideSeatCapacity * maxDriversPerDeparture,
    'alternativeLimit': alternativeLimit,
  };

  factory SharedScheduledRidePolicy.fromJson(Map<dynamic, dynamic>? json) {
    if (json == null) return defaults;
    final start = _intInRange(
      json['startMinutes'],
      kDefaultSharedScheduledStartMinutes,
      min: 0,
      max: 23 * 60 + 59,
    );
    var end = _intInRange(
      json['endMinutes'],
      kDefaultSharedScheduledEndMinutes,
      min: 0,
      max: 23 * 60 + 59,
    );
    if (end < start) end = kDefaultSharedScheduledEndMinutes;
    final dispatchLeadMinutes = _intInRange(
      json['dispatchLeadMinutes'],
      kDefaultSharedScheduledDispatchLeadMinutes,
      min: 2,
      max: 24 * 60,
    );
    final defaultFinalReminderLeadMinutes = math.min(
      kDefaultSharedScheduledFinalReminderLeadMinutes,
      dispatchLeadMinutes - 1,
    );
    final finalReminderLeadMinutes = _intInRange(
      json['finalReminderLeadMinutes'],
      defaultFinalReminderLeadMinutes,
      min: 1,
      max: dispatchLeadMinutes - 1,
    );
    final defaultPickupReminderLeadMinutes = math.max(
      finalReminderLeadMinutes + 1,
      math.min(
        kDefaultSharedScheduledPickupReminderLeadMinutes,
        dispatchLeadMinutes,
      ),
    );
    final pickupReminderLeadMinutes = _intInRange(
      json['pickupReminderLeadMinutes'],
      defaultPickupReminderLeadMinutes,
      min: finalReminderLeadMinutes + 1,
      max: dispatchLeadMinutes,
    );
    return SharedScheduledRidePolicy(
      enabled: _boolValue(json['enabled'], true),
      sharedOnly: _boolValue(json['sharedOnly'], true),
      timezone: _stringValue(json['timezone']) ?? 'Africa/Lagos',
      utcOffsetMinutes: _intInRange(
        json['utcOffsetMinutes'],
        kDefaultSharedScheduledUtcOffsetMinutes,
        min: -14 * 60,
        max: 14 * 60,
      ),
      startMinutes: start,
      endMinutes: end,
      intervalMinutes: _intInRange(
        json['intervalMinutes'],
        kDefaultSharedScheduledIntervalMinutes,
        min: 1,
        max: 240,
      ),
      bookingDaysAhead: _intInRange(
        json['bookingDaysAhead'],
        kDefaultSharedScheduledBookingDaysAhead,
        min: 0,
        max: 30,
      ),
      dispatchLeadMinutes: dispatchLeadMinutes,
      pickupReminderLeadMinutes: pickupReminderLeadMinutes,
      finalReminderLeadMinutes: finalReminderLeadMinutes,
      bookingCutoffBufferMinutes: _intInRange(
        json['bookingCutoffBufferMinutes'],
        kDefaultSharedScheduledBookingCutoffBufferMinutes,
        min: 0,
        max: 24 * 60,
      ),
      latestArrivalWindowMinutes: _intInRange(
        json['latestArrivalWindowMinutes'],
        kDefaultSharedScheduledLatestArrivalWindowMinutes,
        min: 1,
        max: 24 * 60,
      ),
      maxDriversPerDeparture: _intInRange(
        json['maxDriversPerDeparture'] ?? json['maxDriversPerBatch'],
        kDefaultSharedScheduledMaxDriversPerDeparture,
        min: 1,
        max: 500,
      ),
      alternativeLimit: _intInRange(
        json['alternativeLimit'],
        kDefaultSharedScheduledAlternativeLimit,
        min: 1,
        max: 24,
      ),
    );
  }

  @override
  bool operator ==(Object other) {
    return other is SharedScheduledRidePolicy &&
        enabled == other.enabled &&
        sharedOnly == other.sharedOnly &&
        timezone == other.timezone &&
        utcOffsetMinutes == other.utcOffsetMinutes &&
        startMinutes == other.startMinutes &&
        endMinutes == other.endMinutes &&
        intervalMinutes == other.intervalMinutes &&
        bookingDaysAhead == other.bookingDaysAhead &&
        dispatchLeadMinutes == other.dispatchLeadMinutes &&
        pickupReminderLeadMinutes == other.pickupReminderLeadMinutes &&
        finalReminderLeadMinutes == other.finalReminderLeadMinutes &&
        bookingCutoffBufferMinutes == other.bookingCutoffBufferMinutes &&
        latestArrivalWindowMinutes == other.latestArrivalWindowMinutes &&
        maxDriversPerDeparture == other.maxDriversPerDeparture &&
        alternativeLimit == other.alternativeLimit;
  }

  @override
  int get hashCode => Object.hash(
    enabled,
    sharedOnly,
    timezone,
    utcOffsetMinutes,
    startMinutes,
    endMinutes,
    intervalMinutes,
    bookingDaysAhead,
    dispatchLeadMinutes,
    pickupReminderLeadMinutes,
    finalReminderLeadMinutes,
    bookingCutoffBufferMinutes,
    latestArrivalWindowMinutes,
    maxDriversPerDeparture,
    alternativeLimit,
  );
}

typedef RideConfigFetcher =
    Future<Map<String, dynamic>?> Function(Uri endpoint);

class RideConfigService extends ChangeNotifier {
  RideConfigService({
    required LocalStorage storage,
    required ConnectivityService connectivity,
    required Uri? apiBaseUri,
    RideConfigFetcher? fetcher,
  }) : _storage = storage,
       _connectivity = connectivity,
       _apiBaseUri = apiBaseUri,
       _fetcher = fetcher {
    _connectivity.addListener(_onConnectivityChanged);
    _loadCached();
  }

  static const _cacheKey = 'ride_config_v1';

  final LocalStorage _storage;
  final ConnectivityService _connectivity;
  final Uri? _apiBaseUri;
  final RideConfigFetcher? _fetcher;

  bool _initialized = false;
  Future<void>? _refreshInFlight;
  int _sharedRideSeatCapacity = kDefaultSharedRideSeatCapacity;
  SharedScheduledRidePolicy _sharedScheduledPolicy =
      SharedScheduledRidePolicy.defaults;

  int get sharedRideSeatCapacity => _sharedRideSeatCapacity;
  SharedScheduledRidePolicy get sharedScheduledPolicy => _sharedScheduledPolicy;
  int get sharedScheduledDispatchLeadMinutes =>
      _sharedScheduledPolicy.dispatchLeadMinutes;
  int get sharedScheduledBookingCutoffBufferMinutes =>
      _sharedScheduledPolicy.bookingCutoffBufferMinutes;

  Future<void> init() async {
    if (_initialized) return;
    _initialized = true;
    if (_connectivity.isOnline) {
      unawaited(refresh());
    }
  }

  Future<void> refresh() {
    final existing = _refreshInFlight;
    if (existing != null) return existing;

    final refresh = _refresh();
    _refreshInFlight = refresh;
    return refresh.whenComplete(() {
      if (identical(_refreshInFlight, refresh)) {
        _refreshInFlight = null;
      }
    });
  }

  Future<void> _refresh() async {
    final base = _apiBaseUri;
    if (base == null) return;
    try {
      final endpoint = _rideConfigEndpoint(base);
      final next = _fetcher == null
          ? await _fetchConfig(endpoint)
          : await _fetcher(endpoint);
      if (next == null) return;
      final normalized = _normalizeConfig(next);
      await _storage.setJsonMap(_cacheKey, normalized);
      _applyConfig(normalized);
    } catch (_) {
      // Keep the last cached/default config. Ride creation remains server-validated.
    }
  }

  Future<Map<String, dynamic>?> _fetchConfig(Uri endpoint) async {
    final client = HttpClient();
    try {
      final request = await client
          .getUrl(endpoint)
          .timeout(const Duration(seconds: 8));
      final response = await request.close().timeout(
        const Duration(seconds: 12),
      );
      final bodyBytes = await response.fold<List<int>>(
        <int>[],
        (acc, e) => acc..addAll(e),
      );
      if (response.statusCode < 200 || response.statusCode >= 300) {
        return null;
      }
      final decoded = jsonDecode(utf8.decode(bodyBytes, allowMalformed: true));
      if (decoded is! Map) return null;
      return Map<String, dynamic>.from(decoded.cast<String, dynamic>());
    } finally {
      client.close(force: true);
    }
  }

  void _loadCached() {
    try {
      final cached = _storage.getJsonMap(_cacheKey);
      if (cached == null) return;
      _applyConfig(cached, notify: false);
    } catch (_) {
      _sharedRideSeatCapacity = kDefaultSharedRideSeatCapacity;
      _sharedScheduledPolicy = SharedScheduledRidePolicy.defaults;
    }
  }

  Map<String, dynamic> _normalizeConfig(Map<dynamic, dynamic> decoded) {
    final seatCapacity = _parseSharedRideSeatCapacity(decoded);
    final policy = SharedScheduledRidePolicy.fromJson(
      decoded['sharedScheduledRide'] is Map
          ? decoded['sharedScheduledRide'] as Map<dynamic, dynamic>
          : null,
    );
    return {
      'version': decoded['version'] ?? 2,
      'sharedRide': {'seatCapacity': seatCapacity},
      'sharedScheduledRide': policy.toJson(
        sharedRideSeatCapacity: seatCapacity,
      ),
      'updatedAt': DateTime.now().millisecondsSinceEpoch,
    };
  }

  int _parseSharedRideSeatCapacity(Map<dynamic, dynamic> decoded) {
    final sharedRaw = decoded['sharedRide'];
    if (sharedRaw is! Map) return kDefaultSharedRideSeatCapacity;
    return _intInRange(
      sharedRaw['seatCapacity'],
      kDefaultSharedRideSeatCapacity,
      min: 1,
      max: 20,
    );
  }

  Uri _rideConfigEndpoint(Uri base) {
    final path = base.path.endsWith('/')
        ? '${base.path}ride-config'
        : '${base.path}/ride-config';
    return base.replace(path: path);
  }

  void _applyConfig(Map<dynamic, dynamic> decoded, {bool notify = true}) {
    final nextSeatCapacity = _parseSharedRideSeatCapacity(decoded);
    final nextPolicy = SharedScheduledRidePolicy.fromJson(
      decoded['sharedScheduledRide'] is Map
          ? decoded['sharedScheduledRide'] as Map<dynamic, dynamic>
          : null,
    );
    final changed =
        nextSeatCapacity != _sharedRideSeatCapacity ||
        nextPolicy != _sharedScheduledPolicy;
    _sharedRideSeatCapacity = nextSeatCapacity;
    _sharedScheduledPolicy = nextPolicy;
    if (notify && changed) {
      notifyListeners();
    }
  }

  void _onConnectivityChanged() {
    if (_connectivity.isOnline) {
      unawaited(refresh());
    }
  }

  @override
  void dispose() {
    _connectivity.removeListener(_onConnectivityChanged);
    super.dispose();
  }
}

int _intInRange(
  Object? raw,
  int fallback, {
  required int min,
  required int max,
}) {
  final value = raw is num ? raw.toInt() : int.tryParse(raw?.toString() ?? '');
  if (value == null || value < min || value > max) return fallback;
  return value;
}

bool _boolValue(Object? raw, bool fallback) {
  if (raw is bool) return raw;
  if (raw is num) return raw != 0;
  final normalized = raw?.toString().trim().toLowerCase();
  if (normalized == 'true' || normalized == '1' || normalized == 'yes') {
    return true;
  }
  if (normalized == 'false' || normalized == '0' || normalized == 'no') {
    return false;
  }
  return fallback;
}

String? _stringValue(Object? raw) {
  final value = raw?.toString().trim();
  return value == null || value.isEmpty ? null : value;
}
