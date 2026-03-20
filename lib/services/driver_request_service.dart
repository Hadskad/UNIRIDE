import 'dart:convert';
import 'dart:io';
import 'dart:async';

import 'package:firebase_auth/firebase_auth.dart';

import '../models/ride_offer.dart';

class DriverRequestService {
  DriverRequestService({
    required Uri? apiBaseUri,
    FirebaseAuth? auth,
  })  : _apiBaseUri = apiBaseUri,
        _auth = auth;

  final Uri? _apiBaseUri;
  final FirebaseAuth? _auth;

  bool get isConfigured => _apiBaseUri != null;

  Future<List<RideOffer>> fetchAvailableRides({
    required double lat,
    required double lng,
  }) async {
    final base = _apiBaseUri;
    if (base == null) {
      throw StateError('DriverRequestService is not configured.');
    }

    final endpoint = _availableRidesEndpoint(base, lat: lat, lng: lng);
    final client = HttpClient();
    try {
      final request = await client.getUrl(endpoint).timeout(const Duration(seconds: 8));
      await _attachAuth(request);
      final response = await request.close().timeout(const Duration(seconds: 12));
      final bodyBytes = await response.fold<List<int>>(<int>[], (acc, e) => acc..addAll(e));
      if (response.statusCode < 200 || response.statusCode >= 300) {
        throw HttpException('Backend returned ${response.statusCode}.');
      }

      final decoded = jsonDecode(utf8.decode(bodyBytes, allowMalformed: true));
      if (decoded is! List) {
        throw const FormatException('Invalid response payload.');
      }

      return decoded
          .whereType<Map>()
          .map((e) => RideOffer.fromJson(e.cast<Object?, Object?>()))
          .where((e) => e.id.trim().isNotEmpty)
          .toList();
    } on TimeoutException {
      rethrow;
    } on SocketException {
      rethrow;
    } on HttpException {
      rethrow;
    } on FormatException {
      rethrow;
    } catch (e) {
      throw Exception('Failed to load nearby requests: $e');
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

  Uri _availableRidesEndpoint(
    Uri base, {
    required double lat,
    required double lng,
  }) {
    final path = base.path.endsWith('/') ? '${base.path}available-rides' : '${base.path}/available-rides';
    return base.replace(
      path: path,
      queryParameters: {
        'lat': lat.toString(),
        'lng': lng.toString(),
      },
    );
  }
}
