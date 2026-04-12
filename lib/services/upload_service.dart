import 'dart:convert';
import 'dart:io';

import 'package:firebase_auth/firebase_auth.dart';

import '../models/custom_pickup.dart';
import '../models/pickup_hub.dart';
import '../models/remote_pickup_point.dart';

class UploadService {
  UploadService({
    required Uri? apiBaseUri,
    FirebaseAuth? auth,
  })  : _apiBaseUri = apiBaseUri,
        _auth = auth;

  final Uri? _apiBaseUri;
  final FirebaseAuth? _auth;

  Future<bool> uploadPickupPoint(CustomPickup pickup) async {
    final base = _apiBaseUri;
    if (base == null) return false;

    final endpoint = _pickupPointsEndpoint(base);
    final client = HttpClient();
    try {
      final request = await client.postUrl(endpoint).timeout(const Duration(seconds: 8));
      request.headers.contentType = ContentType.json;
      await _attachAuth(request);
      request.add(utf8.encode(jsonEncode({
        'name': pickup.name,
        'lat': pickup.latitude,
        'lng': pickup.longitude,
      })));

      final response = await request.close().timeout(const Duration(seconds: 12));
      await response.drain<void>();
      return response.statusCode >= 200 && response.statusCode < 300;
    } catch (_) {
      return false;
    } finally {
      client.close(force: true);
    }
  }

  Future<List<RemotePickupPoint>> fetchPickupPoints({
    int? sinceMs,
  }) async {
    final base = _apiBaseUri;
    if (base == null) return const [];

    final endpoint = _pickupPointsEndpoint(base, sinceMs: sinceMs);
    final client = HttpClient();
    try {
      final request = await client.getUrl(endpoint).timeout(const Duration(seconds: 8));
      await _attachAuth(request);
      final response = await request.close().timeout(const Duration(seconds: 12));
      final bodyBytes = await response.fold<List<int>>(<int>[], (acc, e) => acc..addAll(e));
      if (response.statusCode < 200 || response.statusCode >= 300) return const [];

      final decoded = jsonDecode(utf8.decode(bodyBytes, allowMalformed: true));
      if (decoded is! List) return const [];

      return decoded
          .whereType<Map>()
          .map((e) => RemotePickupPoint.fromJson(e.cast<String, dynamic>()))
          .where((e) => e.id.trim().isNotEmpty && e.name.trim().isNotEmpty)
          .toList();
    } catch (_) {
      return const [];
    } finally {
      client.close(force: true);
    }
  }

  Future<List<PickupHub>?> fetchManagedLocations() async {
    final base = _apiBaseUri;
    final auth = _auth;
    if (base == null || auth == null || auth.currentUser == null) return null;

    final endpoint = _managedLocationsEndpoint(base);
    final client = HttpClient();
    try {
      final request = await client.getUrl(endpoint).timeout(const Duration(seconds: 8));
      await _attachAuth(request);
      final response = await request.close().timeout(const Duration(seconds: 12));
      final bodyBytes = await response.fold<List<int>>(<int>[], (acc, e) => acc..addAll(e));
      if (response.statusCode < 200 || response.statusCode >= 300) {
        throw HttpException(
          'Managed locations request failed with status ${response.statusCode}.',
          uri: endpoint,
        );
      }

      final decoded = jsonDecode(utf8.decode(bodyBytes, allowMalformed: true));
      if (decoded is! List) return const [];

      return decoded
          .whereType<Map>()
          .map((item) => PickupHub.fromJson(item.cast<String, dynamic>()))
          .where((hub) => hub.id.trim().isNotEmpty && hub.name.trim().isNotEmpty)
          .toList();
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

  Uri _pickupPointsEndpoint(Uri base, {int? sinceMs}) {
    final path = base.path.endsWith('/') ? '${base.path}pickup-points' : '${base.path}/pickup-points';
    return base.replace(
      path: path,
      queryParameters: {
        if (sinceMs != null) 'sinceMs': sinceMs.toString(),
      },
    );
  }

  Uri _managedLocationsEndpoint(Uri base) {
    final path =
        base.path.endsWith('/') ? '${base.path}managed-locations' : '${base.path}/managed-locations';
    return base.replace(path: path);
  }
}
