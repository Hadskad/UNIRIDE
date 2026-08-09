import 'dart:async';
import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:hive_ce/hive_ce.dart';
import 'package:latlong2/latlong.dart';

import '../models/custom_pickup.dart';
import '../models/map_location.dart';
import '../models/pickup_hub.dart';
import '../models/remote_pickup_point.dart';
import 'connectivity_service.dart';
import 'upload_service.dart';

class PickupService extends ChangeNotifier {
  PickupService({
    required ConnectivityService connectivity,
    required UploadService uploadService,
    String hubsAssetPath = 'data/pickup_hubs.json',
  }) : _connectivity = connectivity,
       _uploadService = uploadService,
       _hubsAssetPath = hubsAssetPath {
    _connectivity.addListener(_onConnectivityChanged);
  }

  static const _boxCustomPickups = 'pickups.custom';
  static const _boxRemotePickups = 'pickups.remote';
  static const _boxManagedHubs = 'pickups.managed_hubs';

  final ConnectivityService _connectivity;
  final UploadService _uploadService;
  final String _hubsAssetPath;

  final List<PickupHub> _bundledHubs = [];
  final List<PickupHub> _managedHubs = [];
  final List<CustomPickup> _customPickups = [];
  final List<RemotePickupPoint> _remotePickups = [];
  List<PickupHub>? _effectiveHubsCache;
  List<MapLocation>? _hubLocationsCache;
  List<MapLocation>? _hubPickupLocationsCache;
  List<MapLocation>? _hubDestinationLocationsCache;
  List<MapLocation>? _remoteLocationsCache;
  List<MapLocation>? _customLocationsCache;
  List<MapLocation>? _allLocationsCache;
  Box<Map>? _customBox;
  Box<Map>? _remoteBox;
  Box<Map>? _managedHubBox;

  bool _initialized = false;
  Future<void>? _initFuture;
  bool _uploading = false;
  bool _syncingManagedHubs = false;

  List<PickupHub> get _effectiveHubs =>
      _effectiveHubsCache ??= _mergeHubs(_bundledHubs, _managedHubs);

  List<MapLocation> get hubLocations =>
      _hubLocationsCache ??= List.unmodifiable(
        _effectiveHubs.where((hub) => hub.enabled).map(_hubToLocation),
      );

  List<MapLocation> get hubPickupLocations =>
      _hubPickupLocationsCache ??= List.unmodifiable(
        _effectiveHubs
            .where((hub) => hub.enabled && hub.pickupEnabled)
            .map(_hubToLocation),
      );

  List<MapLocation> get hubDestinationLocations =>
      _hubDestinationLocationsCache ??= List.unmodifiable(
        _effectiveHubs
            .where((hub) => hub.enabled && hub.destinationEnabled)
            .map(_hubToLocation),
      );

  List<MapLocation> get remoteLocations => _remoteLocationsCache ??=
      List.unmodifiable(_remotePickups.map(_remoteToLocation));

  List<MapLocation> get customLocations => _customLocationsCache ??=
      List.unmodifiable(_customPickups.map(_customToLocation));

  List<MapLocation> get allLocations =>
      _allLocationsCache ??= List.unmodifiable([
        ..._effectiveHubs.map(_hubToLocation),
        ..._remotePickups.map(_remoteToLocation),
        ..._customPickups.map(_customToLocation),
      ]);

  Future<void> init() {
    final existing = _initFuture;
    if (existing != null) return existing;
    final future = _initImpl();
    _initFuture = future;
    return future.whenComplete(() {
      if (identical(_initFuture, future)) {
        _initFuture = null;
      }
    });
  }

  Future<void> _initImpl() async {
    if (_initialized) return;

    _customBox = await Hive.openBox<Map>(_boxCustomPickups);
    _remoteBox = await Hive.openBox<Map>(_boxRemotePickups);
    _managedHubBox = await Hive.openBox<Map>(_boxManagedHubs);
    await _loadBundledHubs();
    _loadManagedHubs();
    _loadCustomPickups();
    _loadRemotePickups();
    _initialized = true;
    notifyListeners();

    if (_connectivity.isOnline) {
      // Fire-and-forget; errors keep items queued.
      unawaited(uploadPending());
      unawaited(syncRemotePickups());
      unawaited(syncManagedHubs());
    }
  }

  Future<MapLocation> addCustomPickup({
    required String name,
    required LatLng point,
  }) async {
    await init();
    final now = DateTime.now();
    final trimmed = name.trim();
    final item = CustomPickup(
      id: now.microsecondsSinceEpoch.toString(),
      name: trimmed.isEmpty ? 'Custom pickup' : trimmed,
      latitude: point.latitude,
      longitude: point.longitude,
      createdAtMs: now.millisecondsSinceEpoch,
      uploaded: false,
    );

    _customPickups.add(item);
    _invalidateLocationCaches();
    await _customBox?.put(item.id, item.toJson());
    notifyListeners();

    if (_connectivity.isOnline) {
      unawaited(uploadPending());
    }

    return _customToLocation(item);
  }

  Future<void> uploadPending() async {
    await init();
    if (_uploading) return;
    if (!_connectivity.isOnline) return;

    final pending = _customPickups.where((p) => !p.uploaded).toList();
    if (pending.isEmpty) return;

    _uploading = true;
    try {
      var changed = false;
      for (final p in pending) {
        final ok = await _uploadService.uploadPickupPoint(p);
        if (!ok) continue;

        final index = _customPickups.indexWhere((e) => e.id == p.id);
        if (index == -1) continue;
        _customPickups[index] = _customPickups[index].copyWith(uploaded: true);
        changed = true;
      }

      if (changed) {
        for (final p in _customPickups.where((p) => p.uploaded)) {
          await _customBox?.put(p.id, p.toJson());
        }
        notifyListeners();
      }
    } finally {
      _uploading = false;
    }
  }

  Future<void> syncRemotePickups() async {
    await init();
    if (!_connectivity.isOnline) return;

    final sinceMs = _remotePickups.isEmpty
        ? null
        : _remotePickups
              .map((p) => p.createdAtMs)
              .fold<int>(0, (a, b) => a > b ? a : b);

    final fetched = await _uploadService.fetchPickupPoints(sinceMs: sinceMs);
    if (fetched.isEmpty) return;

    var changed = false;
    for (final p in fetched) {
      if (p.id.trim().isEmpty || p.name.trim().isEmpty) continue;
      if (_remotePickups.any((e) => e.id == p.id)) continue;
      _remotePickups.add(p);
      await _remoteBox?.put(p.id, p.toJson());
      changed = true;
    }

    if (changed) {
      _remotePickups.sort((a, b) => a.createdAtMs.compareTo(b.createdAtMs));
      _invalidateLocationCaches();
      notifyListeners();
    }
  }

  Future<void> syncManagedHubs() async {
    await init();
    if (_syncingManagedHubs) return;
    if (!_connectivity.isOnline) return;

    _syncingManagedHubs = true;
    try {
      final before = _effectiveHubs;
      final fetched = await _uploadService.fetchManagedLocations();
      if (fetched == null) return;

      final normalized = _sortedHubs(
        fetched
            .where(
              (hub) => hub.id.trim().isNotEmpty && hub.name.trim().isNotEmpty,
            )
            .toList(),
      );
      _managedHubs
        ..clear()
        ..addAll(normalized);
      _invalidateLocationCaches();

      await _replaceManagedHubCache(normalized);

      if (!_sameHubSnapshot(before, _mergeHubs(_bundledHubs, normalized))) {
        notifyListeners();
      }
    } catch (_) {
      // Keep using the last successful snapshot or bundled fallback.
    } finally {
      _syncingManagedHubs = false;
    }
  }

  Future<void> _loadBundledHubs() async {
    try {
      final raw = await rootBundle.loadString(_hubsAssetPath);
      final decoded = jsonDecode(raw);
      if (decoded is! List) return;
      final hubs = _sortedHubs(
        decoded
            .whereType<Map>()
            .map((m) => PickupHub.fromJson(m.cast<String, dynamic>()))
            .where(
              (hub) => hub.id.trim().isNotEmpty && hub.name.trim().isNotEmpty,
            )
            .toList(),
      );
      _bundledHubs
        ..clear()
        ..addAll(hubs);
      _invalidateLocationCaches();
    } catch (_) {
      // Leave hubs empty (map still works; custom points still function).
      _bundledHubs.clear();
      _invalidateLocationCaches();
    }
  }

  void _loadManagedHubs() {
    final items = (_managedHubBox?.values ?? const <Map>[])
        .whereType<Map>()
        .map((m) => PickupHub.fromJson(m.cast<String, dynamic>()))
        .where((hub) => hub.id.trim().isNotEmpty && hub.name.trim().isNotEmpty)
        .toList();

    _managedHubs
      ..clear()
      ..addAll(_sortedHubs(items));
    _invalidateLocationCaches();
  }

  void _loadCustomPickups() {
    final items =
        (_customBox?.values ?? const <Map>[])
            .whereType<Map>()
            .map((m) => CustomPickup.fromJson(m.cast<String, dynamic>()))
            .toList()
          ..sort((a, b) => a.createdAtMs.compareTo(b.createdAtMs));
    _customPickups
      ..clear()
      ..addAll(items);
    _invalidateLocationCaches();
  }

  void _loadRemotePickups() {
    final items =
        (_remoteBox?.values ?? const <Map>[])
            .whereType<Map>()
            .map((m) => RemotePickupPoint.fromJson(m.cast<String, dynamic>()))
            .where((p) => p.id.trim().isNotEmpty && p.name.trim().isNotEmpty)
            .toList()
          ..sort((a, b) => a.createdAtMs.compareTo(b.createdAtMs));
    _remotePickups
      ..clear()
      ..addAll(items);
    _invalidateLocationCaches();
  }

  void _invalidateLocationCaches() {
    _effectiveHubsCache = null;
    _hubLocationsCache = null;
    _hubPickupLocationsCache = null;
    _hubDestinationLocationsCache = null;
    _remoteLocationsCache = null;
    _customLocationsCache = null;
    _allLocationsCache = null;
  }

  MapLocation _hubToLocation(PickupHub hub) {
    return MapLocation(
      id: hub.id,
      name: hub.name,
      latitude: hub.latitude,
      longitude: hub.longitude,
    );
  }

  MapLocation _customToLocation(CustomPickup pickup) {
    return MapLocation(
      id: 'custom_${pickup.id}',
      name: pickup.name,
      latitude: pickup.latitude,
      longitude: pickup.longitude,
      createdAtMs: pickup.createdAtMs,
    );
  }

  MapLocation _remoteToLocation(RemotePickupPoint point) {
    return MapLocation(
      id: 'remote_${point.id}',
      name: point.name,
      latitude: point.latitude,
      longitude: point.longitude,
      createdAtMs: point.createdAtMs,
    );
  }

  void _onConnectivityChanged() {
    if (_connectivity.isOnline) {
      unawaited(_runOnlineTasks());
    }
  }

  Future<void> _runOnlineTasks() async {
    await init();
    await Future.wait([
      uploadPending(),
      syncRemotePickups(),
      syncManagedHubs(),
    ]);
  }

  List<PickupHub> _sortedHubs(List<PickupHub> hubs) {
    final sorted = List<PickupHub>.from(hubs);
    sorted.sort((a, b) {
      final order = a.sortOrder.compareTo(b.sortOrder);
      if (order != 0) return order;
      return a.name.toLowerCase().compareTo(b.name.toLowerCase());
    });
    return sorted;
  }

  List<PickupHub> _mergeHubs(List<PickupHub> bundled, List<PickupHub> managed) {
    final mergedById = <String, PickupHub>{};
    for (final hub in bundled) {
      mergedById[hub.id] = hub;
    }
    for (final hub in managed) {
      mergedById[hub.id] = hub;
    }
    return _sortedHubs(mergedById.values.toList());
  }

  bool _sameHubSnapshot(List<PickupHub> current, List<PickupHub> next) {
    if (identical(current, next)) return true;
    if (current.length != next.length) return false;
    for (var index = 0; index < current.length; index++) {
      final a = current[index];
      final b = next[index];
      if (a.id != b.id ||
          a.name != b.name ||
          a.latitude != b.latitude ||
          a.longitude != b.longitude ||
          a.enabled != b.enabled ||
          a.pickupEnabled != b.pickupEnabled ||
          a.destinationEnabled != b.destinationEnabled ||
          a.sortOrder != b.sortOrder) {
        return false;
      }
    }
    return true;
  }

  Future<void> _replaceManagedHubCache(List<PickupHub> hubs) async {
    final box = _managedHubBox;
    if (box == null) return;
    await box.clear();
    for (final hub in hubs) {
      await box.put(hub.id, hub.toJson());
    }
  }

  @override
  void dispose() {
    _connectivity.removeListener(_onConnectivityChanged);
    super.dispose();
  }
}
