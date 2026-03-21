import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:firebase_auth/firebase_auth.dart';
import 'package:flutter/foundation.dart';
import 'package:geolocator/geolocator.dart';

import '../models/driver_location.dart';

class DriverLocationService extends ChangeNotifier {
  DriverLocationService({
    required Uri? apiBaseUri,
    FirebaseAuth? auth,
  })  : _apiBaseUri = apiBaseUri,
        _auth = auth;

  final Uri? _apiBaseUri;
  final FirebaseAuth? _auth;

  DriverLocation? _location;
  Timer? _timer;
  bool _running = false;
  String? _error;
  bool _postingEnabled = true;
  bool _available = true;
  String? _driverId;

  DriverLocation? get location => _location;
  bool get isRunning => _running;
  String? get error => _error;
  bool get isConfigured => _apiBaseUri != null;
  bool get isPostingEnabled => _postingEnabled;

  void setPostingEnabled(bool enabled) {
    if (_postingEnabled == enabled) return;
    _postingEnabled = enabled;
    _available = enabled;

    final location = _location;
    final driverId = _driverId;
    if (location != null && driverId != null) {
      final snapshot = DriverLocation(
        driverId: driverId,
        lat: location.lat,
        lng: location.lng,
        available: _available,
      );
      unawaited(_postLocation(snapshot, force: true));
    }

    notifyListeners();
  }

  Future<void> start({
    required String driverId,
  }) async {
    if (_running) return;
    _running = true;
    _error = null;
    _driverId = driverId;
    notifyListeners();

    final allowed = await _ensureLocationPermission();
    if (!allowed) {
      _running = false;
      notifyListeners();
      return;
    }

    await _tick(driverId);
    _timer = Timer.periodic(const Duration(seconds: 5), (_) => _tick(driverId));
  }

  Future<void> _tick(String driverId) async {
    try {
      final position = await Geolocator.getCurrentPosition(
        locationSettings: const LocationSettings(
          accuracy: LocationAccuracy.high,
          timeLimit: Duration(seconds: 20),
        ),
      );

      final next = DriverLocation(
        driverId: driverId,
        lat: position.latitude,
        lng: position.longitude,
        available: _available,
      );
      _location = next;
      _error = null;
      notifyListeners();

      await _postLocation(next);
    } catch (e) {
      _error = 'Could not get your location. Please enable location and try again.';
      notifyListeners();
    }
  }

  Future<bool> _ensureLocationPermission() async {
    final serviceEnabled = await Geolocator.isLocationServiceEnabled();
    if (!serviceEnabled) {
      _error = 'Location services are disabled.';
      return false;
    }

    var permission = await Geolocator.checkPermission();
    if (permission == LocationPermission.denied) {
      permission = await Geolocator.requestPermission();
    }

    if (permission == LocationPermission.denied) {
      _error = 'Location permission denied.';
      return false;
    }
    if (permission == LocationPermission.deniedForever) {
      _error = 'Location permission permanently denied. Enable it in Settings.';
      return false;
    }

    return true;
  }

  Future<void> _postLocation(DriverLocation location, {bool force = false}) async {
    if (!force && !_postingEnabled) return;
    final base = _apiBaseUri;
    if (base == null) return;

    final endpoint = _driverLocationEndpoint(base);
    final client = HttpClient();
    try {
      final request = await client.postUrl(endpoint).timeout(const Duration(seconds: 8));
      request.headers.contentType = ContentType.json;
      await _attachAuth(request);
      request.add(utf8.encode(jsonEncode(location.toJson())));
      final response = await request.close().timeout(const Duration(seconds: 12));
      await response.drain<void>();
    } catch (_) {
      // Ignore network errors for MVP.
    } finally {
      client.close(force: true);
    }
  }

  Future<void> _attachAuth(HttpClientRequest request) async {
    final auth = _auth;
    if (auth == null) return;
    final user = auth.currentUser;
    if (user == null) return;
    try {
      final token = await user.getIdToken();
      request.headers.set(HttpHeaders.authorizationHeader, 'Bearer $token');
    } catch (_) {}
  }

  Uri _driverLocationEndpoint(Uri base) {
    final path = base.path.endsWith('/') ? '${base.path}driver-location' : '${base.path}/driver-location';
    return base.replace(path: path);
  }

  void stop() {
    _timer?.cancel();
    _timer = null;
    _running = false;
    _driverId = null;
    notifyListeners();
  }

  @override
  void dispose() {
    stop();
    super.dispose();
  }
}
