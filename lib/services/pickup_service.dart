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
  })  : _connectivity = connectivity,
        _uploadService = uploadService,
        _hubsAssetPath = hubsAssetPath {
    _connectivity.addListener(_onConnectivityChanged);
  }

  static const _boxCustomPickups = 'pickups.custom';
  static const _boxRemotePickups = 'pickups.remote';

  final ConnectivityService _connectivity;
  final UploadService _uploadService;
  final String _hubsAssetPath;

  final List<PickupHub> _hubs = [];
  final List<CustomPickup> _customPickups = [];
  final List<RemotePickupPoint> _remotePickups = [];
  Box<Map>? _customBox;
  Box<Map>? _remoteBox;

  bool _initialized = false;
  bool _uploading = false;

  List<MapLocation> get hubLocations => List.unmodifiable(
        _hubs.where((hub) => hub.enabled).map(_hubToLocation),
      );

  List<MapLocation> get hubPickupLocations => List.unmodifiable(
        _hubs.where((hub) => hub.enabled && hub.pickupEnabled).map(_hubToLocation),
      );

  List<MapLocation> get hubDestinationLocations => List.unmodifiable(
        _hubs.where((hub) => hub.enabled && hub.destinationEnabled).map(_hubToLocation),
      );

  List<MapLocation> get remoteLocations => List.unmodifiable(_remotePickups.map(_remoteToLocation));

  List<MapLocation> get customLocations => List.unmodifiable(_customPickups.map(_customToLocation));

  List<MapLocation> get allLocations => List.unmodifiable([
        ..._hubs.map(_hubToLocation),
        ..._remotePickups.map(_remoteToLocation),
        ..._customPickups.map(_customToLocation),
      ]);

  Future<void> init() async {
    if (_initialized) return;
    _initialized = true;

    _customBox = await Hive.openBox<Map>(_boxCustomPickups);
    _remoteBox = await Hive.openBox<Map>(_boxRemotePickups);
    await _loadHubs();
    _loadCustomPickups();
    _loadRemotePickups();
    notifyListeners();

    if (_connectivity.isOnline) {
      // Fire-and-forget; errors keep items queued.
      unawaited(uploadPending());
      unawaited(syncRemotePickups());
    }
  }

  Future<MapLocation> addCustomPickup({
    required String name,
    required LatLng point,
  }) async {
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
    await _customBox?.put(item.id, item.toJson());
    notifyListeners();

    if (_connectivity.isOnline) {
      unawaited(uploadPending());
    }

    return _customToLocation(item);
  }

  Future<void> uploadPending() async {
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
    if (!_connectivity.isOnline) return;

    final sinceMs = _remotePickups.isEmpty
        ? null
        : _remotePickups.map((p) => p.createdAtMs).fold<int>(0, (a, b) => a > b ? a : b);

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
      notifyListeners();
    }
  }

  Future<void> _loadHubs() async {
    try {
      final raw = await rootBundle.loadString(_hubsAssetPath);
      final decoded = jsonDecode(raw);
      if (decoded is! List) return;
      final hubs = decoded
          .whereType<Map>()
          .map((m) => PickupHub.fromJson(m.cast<String, dynamic>()))
          .where((hub) => hub.id.trim().isNotEmpty && hub.name.trim().isNotEmpty)
          .toList()
        ..sort((a, b) {
          final order = a.sortOrder.compareTo(b.sortOrder);
          if (order != 0) return order;
          return a.name.toLowerCase().compareTo(b.name.toLowerCase());
        });
      _hubs
        ..clear()
        ..addAll(hubs);
    } catch (_) {
      // Leave hubs empty (map still works; custom points still function).
      _hubs.clear();
    }
  }

  void _loadCustomPickups() {
    final items = (_customBox?.values ?? const <Map>[])
        .whereType<Map>()
        .map((m) => CustomPickup.fromJson(m.cast<String, dynamic>()))
        .toList()
      ..sort((a, b) => a.createdAtMs.compareTo(b.createdAtMs));
    _customPickups
      ..clear()
      ..addAll(items);
  }

  void _loadRemotePickups() {
    final items = (_remoteBox?.values ?? const <Map>[])
        .whereType<Map>()
        .map((m) => RemotePickupPoint.fromJson(m.cast<String, dynamic>()))
        .where((p) => p.id.trim().isNotEmpty && p.name.trim().isNotEmpty)
        .toList()
      ..sort((a, b) => a.createdAtMs.compareTo(b.createdAtMs));
    _remotePickups
      ..clear()
      ..addAll(items);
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
      unawaited(uploadPending());
      unawaited(syncRemotePickups());
    }
  }

  @override
  void dispose() {
    _connectivity.removeListener(_onConnectivityChanged);
    super.dispose();
  }
}
