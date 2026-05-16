import 'dart:convert';
import 'dart:io';

import 'package:firebase_auth/firebase_auth.dart';

import '../models/ride_passenger.dart';

class RideActionService {
  RideActionService({required Uri? apiBaseUri, FirebaseAuth? auth})
    : _apiBaseUri = apiBaseUri,
      _auth = auth;

  final Uri? _apiBaseUri;
  final FirebaseAuth? _auth;

  bool get isConfigured => _apiBaseUri != null;

  Future<AcceptRideResult> acceptRide({
    required String rideId,
    required String driverId,
    required String driverName,
    required String driverPhone,
    String? vehicleInfo,
    double? driverLat,
    double? driverLng,
    int? driverSampledAtMs,
  }) async {
    final base = _apiBaseUri;
    if (base == null) return const AcceptRideResult(accepted: false);

    final endpoint = _acceptRideEndpoint(base);
    final client = HttpClient();
    try {
      final request = await client
          .postUrl(endpoint)
          .timeout(const Duration(seconds: 8));
      request.headers.contentType = ContentType.json;
      await _attachAuth(request);
      request.add(
        utf8.encode(
          jsonEncode({
            'rideId': rideId,
            'driverId': driverId,
            'driverName': driverName,
            'driverPhone': driverPhone,
            if (vehicleInfo != null) 'vehicleInfo': vehicleInfo,
            if (driverLat != null) 'driverLat': driverLat,
            if (driverLng != null) 'driverLng': driverLng,
            if (driverSampledAtMs != null)
              'driverSampledAtMs': driverSampledAtMs,
          }),
        ),
      );

      final response = await request.close().timeout(
        const Duration(seconds: 12),
      );
      final bodyBytes = await response.fold<List<int>>(
        <int>[],
        (acc, e) => acc..addAll(e),
      );
      if (response.statusCode < 200 || response.statusCode >= 300) {
        return const AcceptRideResult(accepted: false);
      }

      try {
        final decoded = jsonDecode(
          utf8.decode(bodyBytes, allowMalformed: true),
        );
        if (decoded is Map) {
          final status = (decoded['status'] ?? '')
              .toString()
              .trim()
              .toLowerCase();
          final accepted = status == 'accepted';
          final studentName = (decoded['studentName'] as String?)?.trim();
          final studentPhone = (decoded['studentPhone'] as String?)?.trim();

          double? asDouble(Object? value) {
            if (value is num) return value.toDouble();
            return double.tryParse((value ?? '').toString());
          }

          int? asInt(Object? value) {
            if (value is int) return value;
            if (value is num) return value.toInt();
            return int.tryParse((value ?? '').toString());
          }

          return AcceptRideResult(
            accepted: accepted,
            passengers: _parsePassengers(decoded['passengers']),
            studentName: studentName == null || studentName.isEmpty
                ? null
                : studentName,
            studentPhone: studentPhone == null || studentPhone.isEmpty
                ? null
                : studentPhone,
            driverToPickupMeters: asDouble(decoded['driverToPickupMeters']),
            routeBaseFareNaira: asInt(decoded['routeBaseFareNaira']),
            driverPickupSurchargeNaira: asInt(
              decoded['driverPickupSurchargeNaira'],
            ),
            fareNaira: asInt(decoded['fareNaira']),
            fareMessage: (decoded['fareMessage'] as String?)?.trim(),
            fareCalculatedAt: asInt(decoded['fareCalculatedAt']),
            stateVersion: asInt(
              decoded['stateVersion'] ?? decoded['rideStateVersion'],
            ),
            updatedAt: asInt(decoded['updatedAt']),
          );
        }
      } catch (_) {
        // ignore decode
      }
      return const AcceptRideResult(accepted: true);
    } catch (_) {
      return const AcceptRideResult(accepted: false);
    } finally {
      client.close(force: true);
    }
  }

  List<RidePassenger> _parsePassengers(Object? raw) {
    if (raw is! List) return const [];
    return raw
        .whereType<Map>()
        .map((item) => RidePassenger.fromJson(item.cast<Object?, Object?>()))
        .toList();
  }

  Future<bool> updateRideStatus({
    required String rideId,
    required String status,
    String? driverId,
  }) async {
    final base = _apiBaseUri;
    if (base == null) return false;

    final endpoint = _rideStatusUpdateEndpoint(base);
    final client = HttpClient();
    try {
      final request = await client
          .postUrl(endpoint)
          .timeout(const Duration(seconds: 8));
      request.headers.contentType = ContentType.json;
      await _attachAuth(request);
      request.add(
        utf8.encode(
          jsonEncode({
            'rideId': rideId,
            'status': status,
            if (driverId != null) 'driverId': driverId,
          }),
        ),
      );

      final response = await request.close().timeout(
        const Duration(seconds: 12),
      );
      await response.drain<void>();
      return response.statusCode >= 200 && response.statusCode < 300;
    } catch (_) {
      return false;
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

  Uri _acceptRideEndpoint(Uri base) {
    final path = base.path.endsWith('/')
        ? '${base.path}accept-ride'
        : '${base.path}/accept-ride';
    return base.replace(path: path);
  }

  Uri _rideStatusUpdateEndpoint(Uri base) {
    final path = base.path.endsWith('/')
        ? '${base.path}ride-status-update'
        : '${base.path}/ride-status-update';
    return base.replace(path: path);
  }
}

class AcceptRideResult {
  const AcceptRideResult({
    required this.accepted,
    this.passengers = const [],
    this.studentName,
    this.studentPhone,
    this.driverToPickupMeters,
    this.routeBaseFareNaira,
    this.driverPickupSurchargeNaira,
    this.fareNaira,
    this.fareMessage,
    this.fareCalculatedAt,
    this.stateVersion,
    this.updatedAt,
  });

  final bool accepted;
  final List<RidePassenger> passengers;
  final String? studentName;
  final String? studentPhone;
  final double? driverToPickupMeters;
  final int? routeBaseFareNaira;
  final int? driverPickupSurchargeNaira;
  final int? fareNaira;
  final String? fareMessage;
  final int? fareCalculatedAt;
  final int? stateVersion;
  final int? updatedAt;
}
