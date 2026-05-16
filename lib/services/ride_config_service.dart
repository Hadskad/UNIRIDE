import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/foundation.dart';

import 'connectivity_service.dart';
import 'local_storage.dart';

const int kDefaultSharedRideSeatCapacity = 5;

typedef RideConfigFetcher = Future<int?> Function(Uri endpoint);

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
  }

  static const _cacheKey = 'ride_config_v1';

  final LocalStorage _storage;
  final ConnectivityService _connectivity;
  final Uri? _apiBaseUri;
  final RideConfigFetcher? _fetcher;

  bool _initialized = false;
  int _sharedRideSeatCapacity = kDefaultSharedRideSeatCapacity;

  int get sharedRideSeatCapacity => _sharedRideSeatCapacity;

  Future<void> init() async {
    if (_initialized) return;
    _initialized = true;
    _loadCached();
    if (_connectivity.isOnline) {
      unawaited(refresh());
    }
  }

  Future<void> refresh() async {
    final base = _apiBaseUri;
    if (base == null) return;
    try {
      final endpoint = _rideConfigEndpoint(base);
      final next = _fetcher == null
          ? await _fetchConfig(endpoint)
          : await _fetcher(endpoint);
      if (next == null) return;
      await _storage.setJsonMap(_cacheKey, {
        'sharedRide': {'seatCapacity': next},
        'updatedAt': DateTime.now().millisecondsSinceEpoch,
      });
      _setSharedRideSeatCapacity(next);
    } catch (_) {
      // Keep the last cached/default config. Ride creation remains server-validated.
    }
  }

  Future<int?> _fetchConfig(Uri endpoint) async {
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
      return _parseSharedRideSeatCapacity(decoded);
    } finally {
      client.close(force: true);
    }
  }

  void _loadCached() {
    try {
      final cached = _storage.getJsonMap(_cacheKey);
      if (cached == null) return;
      final capacity = _parseSharedRideSeatCapacity(cached);
      if (capacity != null) {
        _sharedRideSeatCapacity = capacity;
      }
    } catch (_) {
      _sharedRideSeatCapacity = kDefaultSharedRideSeatCapacity;
    }
  }

  int? _parseSharedRideSeatCapacity(Map<dynamic, dynamic> decoded) {
    final sharedRaw = decoded['sharedRide'];
    if (sharedRaw is! Map) return null;
    final raw = sharedRaw['seatCapacity'];
    final value = raw is num
        ? raw.toInt()
        : int.tryParse(raw?.toString() ?? '');
    if (value == null || value < 1) return null;
    return value;
  }

  Uri _rideConfigEndpoint(Uri base) {
    final path = base.path.endsWith('/')
        ? '${base.path}ride-config'
        : '${base.path}/ride-config';
    return base.replace(path: path);
  }

  void _setSharedRideSeatCapacity(int next) {
    if (next < 1 || next == _sharedRideSeatCapacity) return;
    _sharedRideSeatCapacity = next;
    notifyListeners();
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
