import 'dart:convert';
import 'dart:io';

import 'package:firebase_auth/firebase_auth.dart';

import '../models/ride_offer.dart';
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
          .timeout(const Duration(seconds: 10));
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
          return AcceptRideResult.fromJson(decoded.cast<Object?, Object?>());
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

  Future<PassengerNoShowActionResult> startPassengerNoShowGrace({
    required String rideId,
    required String passengerId,
  }) {
    final base = _apiBaseUri;
    if (base == null) {
      return Future.value(const PassengerNoShowActionResult(ok: false));
    }
    return _postPassengerNoShowAction(
      _passengerNoShowGraceEndpoint(
        base,
        rideId: rideId,
        passengerId: passengerId,
      ),
    );
  }

  Future<PassengerNoShowActionResult> markPassengerNoShow({
    required String rideId,
    required String passengerId,
  }) {
    final base = _apiBaseUri;
    if (base == null) {
      return Future.value(const PassengerNoShowActionResult(ok: false));
    }
    return _postPassengerNoShowAction(
      _passengerNoShowEndpoint(base, rideId: rideId, passengerId: passengerId),
    );
  }

  Future<PassengerNoShowActionResult> _postPassengerNoShowAction(
    Uri endpoint,
  ) async {
    final client = HttpClient();
    try {
      final request = await client
          .postUrl(endpoint)
          .timeout(const Duration(seconds: 8));
      request.headers.contentType = ContentType.json;
      await _attachAuth(request);
      request.add(utf8.encode('{}'));

      final response = await request.close().timeout(
        const Duration(seconds: 12),
      );
      final bodyBytes = await response.fold<List<int>>(
        <int>[],
        (acc, e) => acc..addAll(e),
      );
      if (response.statusCode < 200 || response.statusCode >= 300) {
        String? message;
        try {
          final decoded = jsonDecode(
            utf8.decode(bodyBytes, allowMalformed: true),
          );
          if (decoded is Map) message = decoded['error']?.toString();
        } catch (_) {}
        return PassengerNoShowActionResult(ok: false, message: message);
      }

      final decoded = jsonDecode(utf8.decode(bodyBytes, allowMalformed: true));
      if (decoded is! Map) {
        return const PassengerNoShowActionResult(ok: false);
      }
      return PassengerNoShowActionResult.fromJson(
        decoded.cast<Object?, Object?>(),
      );
    } catch (_) {
      return const PassengerNoShowActionResult(ok: false);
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

  Uri _passengerNoShowGraceEndpoint(
    Uri base, {
    required String rideId,
    required String passengerId,
  }) {
    final encodedRideId = Uri.encodeComponent(rideId);
    final encodedPassengerId = Uri.encodeComponent(passengerId);
    final path = base.path.endsWith('/')
        ? '${base.path}rides/$encodedRideId/passengers/$encodedPassengerId/no-show-grace'
        : '${base.path}/rides/$encodedRideId/passengers/$encodedPassengerId/no-show-grace';
    return base.replace(path: path);
  }

  Uri _passengerNoShowEndpoint(
    Uri base, {
    required String rideId,
    required String passengerId,
  }) {
    final encodedRideId = Uri.encodeComponent(rideId);
    final encodedPassengerId = Uri.encodeComponent(passengerId);
    final path = base.path.endsWith('/')
        ? '${base.path}rides/$encodedRideId/passengers/$encodedPassengerId/no-show'
        : '${base.path}/rides/$encodedRideId/passengers/$encodedPassengerId/no-show';
    return base.replace(path: path);
  }
}

int? _asPassengerNoShowInt(Object? value) {
  if (value is int) return value;
  if (value is num) return value.toInt();
  return int.tryParse((value ?? '').toString());
}

class PassengerNoShowActionResult {
  const PassengerNoShowActionResult({
    required this.ok,
    this.message,
    this.graceWindowEndsAt,
    this.passenger,
  });

  final bool ok;
  final String? message;
  final int? graceWindowEndsAt;
  final RidePassenger? passenger;

  factory PassengerNoShowActionResult.fromJson(Map<Object?, Object?> json) {
    RidePassenger? passenger;
    final rawPassenger = json['passenger'];
    if (rawPassenger is Map) {
      passenger = RidePassenger.fromJson(rawPassenger.cast<Object?, Object?>());
    }

    return PassengerNoShowActionResult(
      ok: json['ok'] == true,
      message: json['error']?.toString(),
      graceWindowEndsAt: _asPassengerNoShowInt(json['graceWindowEndsAt']),
      passenger: passenger,
    );
  }
}

class AcceptRideResult {
  const AcceptRideResult({
    required this.accepted,
    this.passengers = const [],
    this.studentName,
    this.studentPhone,
    this.scheduledTimeLabel,
    this.scheduleType,
    this.scheduledDate,
    this.scheduledDepartureAt,
    this.latestArrivalAt,
    this.dispatchAt,
    this.scheduleGroupKey,
    this.rideType,
    this.seatCount,
    this.passengerCount,
    this.seatCapacity,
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
  final String? scheduledTimeLabel;
  final String? scheduleType;
  final String? scheduledDate;
  final int? scheduledDepartureAt;
  final int? latestArrivalAt;
  final int? dispatchAt;
  final String? scheduleGroupKey;
  final String? rideType;
  final int? seatCount;
  final int? passengerCount;
  final int? seatCapacity;
  final double? driverToPickupMeters;
  final int? routeBaseFareNaira;
  final int? driverPickupSurchargeNaira;
  final int? fareNaira;
  final String? fareMessage;
  final int? fareCalculatedAt;
  final int? stateVersion;
  final int? updatedAt;

  factory AcceptRideResult.fromJson(Map<Object?, Object?> json) {
    final status = (json['status'] ?? '').toString().trim().toLowerCase();
    final studentName = _asTrimmedString(json['studentName']);
    final studentPhone = _asTrimmedString(json['studentPhone']);
    final fareMessage = _asTrimmedString(json['fareMessage']);
    final normalizedScheduleType =
        _asTrimmedString(json['scheduleType']) == 'scheduled'
        ? 'scheduled'
        : 'on_demand';
    final normalizedRideType = _asTrimmedString(json['rideType']) == 'shared'
        ? 'shared'
        : 'private';

    return AcceptRideResult(
      accepted: status == 'accepted',
      passengers: _parsePassengers(json['passengers']),
      studentName: studentName,
      studentPhone: studentPhone,
      scheduledTimeLabel: _asTrimmedString(json['scheduledTimeLabel']),
      scheduleType: normalizedScheduleType,
      scheduledDate: _asTrimmedString(json['scheduledDate']),
      scheduledDepartureAt: _asInt(json['scheduledDepartureAt']),
      latestArrivalAt: _asInt(json['latestArrivalAt']),
      dispatchAt: _asInt(json['dispatchAt']),
      scheduleGroupKey: _asTrimmedString(json['scheduleGroupKey']),
      rideType: normalizedRideType,
      seatCount: _asInt(json['seatCount']),
      passengerCount: _asInt(json['passengerCount']),
      seatCapacity: _asInt(json['seatCapacity']),
      driverToPickupMeters: _asDouble(json['driverToPickupMeters']),
      routeBaseFareNaira: _asInt(json['routeBaseFareNaira']),
      driverPickupSurchargeNaira: _asInt(json['driverPickupSurchargeNaira']),
      fareNaira: _asInt(json['fareNaira']),
      fareMessage: fareMessage,
      fareCalculatedAt: _asInt(json['fareCalculatedAt']),
      stateVersion: _asInt(json['stateVersion'] ?? json['rideStateVersion']),
      updatedAt: _asInt(json['updatedAt']),
    );
  }

  RideOffer applyToOffer(RideOffer offer) {
    return RideOffer(
      id: offer.id,
      pickupName: offer.pickupName,
      pickupLat: offer.pickupLat,
      pickupLng: offer.pickupLng,
      destLat: offer.destLat,
      destLng: offer.destLng,
      destinationName: offer.destinationName,
      scheduledTimeLabel: scheduledTimeLabel ?? offer.scheduledTimeLabel,
      scheduleType: scheduleType ?? offer.scheduleType,
      scheduledDate: scheduledDate ?? offer.scheduledDate,
      scheduledDepartureAt: scheduledDepartureAt ?? offer.scheduledDepartureAt,
      latestArrivalAt: latestArrivalAt ?? offer.latestArrivalAt,
      dispatchAt: dispatchAt ?? offer.dispatchAt,
      scheduleGroupKey: scheduleGroupKey ?? offer.scheduleGroupKey,
      rideType: rideType ?? offer.rideType,
      seatCount: seatCount ?? offer.seatCount,
      passengerCount: passengerCount ?? offer.passengerCount,
      seatCapacity: seatCapacity ?? offer.seatCapacity,
      offerId: offer.offerId,
      driverId: offer.driverId,
      eventId: offer.eventId,
      notificationIdentity: offer.notificationIdentity,
      createdAt: offer.createdAt,
      offerIdentitySource: offer.offerIdentitySource,
    );
  }

  static List<RidePassenger> _parsePassengers(Object? raw) {
    if (raw is! List) return const [];
    return raw
        .whereType<Map>()
        .map((item) => RidePassenger.fromJson(item.cast<Object?, Object?>()))
        .toList();
  }

  static double? _asDouble(Object? value) {
    if (value is num) return value.toDouble();
    return double.tryParse((value ?? '').toString());
  }

  static int? _asInt(Object? value) {
    if (value is int) return value;
    if (value is num) return value.toInt();
    return int.tryParse((value ?? '').toString());
  }

  static String? _asTrimmedString(Object? value) {
    final trimmed = (value ?? '').toString().trim();
    return trimmed.isEmpty ? null : trimmed;
  }
}
