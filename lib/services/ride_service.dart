import 'dart:convert';
import 'dart:io';
import 'dart:async';

import 'package:firebase_auth/firebase_auth.dart';

import '../models/driver_location.dart';
import '../models/ride_offer.dart';
import '../models/ride_passenger.dart';
import '../models/ride_request.dart';
import '../models/scheduled_batch_alternative.dart';

RideOffer rideOfferFromSnapshot(RideStatusSnapshot snapshot) {
  return RideOffer(
    id: snapshot.rideId,
    pickupName: snapshot.pickupName ?? '',
    pickupLat: snapshot.pickupLat ?? 0.0,
    pickupLng: snapshot.pickupLng ?? 0.0,
    destLat: snapshot.destLat ?? 0.0,
    destLng: snapshot.destLng ?? 0.0,
    destinationName: snapshot.destinationName ?? '',
    scheduledTimeLabel: snapshot.scheduledTimeLabel,
    scheduleType: snapshot.scheduleType ?? RideRequest.scheduleTypeOnDemand,
    scheduledDate: snapshot.scheduledDate,
    scheduledDepartureAt: snapshot.scheduledDepartureAt,
    latestArrivalAt: snapshot.latestArrivalAt,
    dispatchAt: snapshot.dispatchAt,
    scheduleGroupKey: snapshot.scheduleGroupKey,
    rideType: snapshot.rideType ?? 'private',
    seatCount: snapshot.seatCount ?? 1,
    passengerCount: snapshot.passengerCount ?? 1,
    seatCapacity: snapshot.seatCapacity ?? 1,
    driverId: snapshot.driverId,
    eventId: snapshot.eventId,
    createdAt: snapshot.createdAt == null
        ? null
        : DateTime.fromMillisecondsSinceEpoch(snapshot.createdAt!),
  );
}

class RideServiceException implements Exception {
  const RideServiceException({
    required this.message,
    this.code,
    this.statusCode,
    this.existingRide,
    this.scheduledBatchAlternatives = const [],
  });

  final String message;
  final String? code;
  final int? statusCode;
  final RideStatusSnapshot? existingRide;
  final List<ScheduledBatchAlternative> scheduledBatchAlternatives;

  bool get isActiveRideExists => code == 'ACTIVE_RIDE_EXISTS';
  bool get isSharedRouteBusy => code == 'SHARED_ROUTE_BUSY';
  bool get isInvalidSharedSeatCount => code == 'INVALID_SHARED_SEAT_COUNT';
  bool get isScheduledBatchFull => code == 'SCHEDULED_BATCH_FULL';
  bool get isScheduledCutoffPassed => code == 'SCHEDULED_CUTOFF_PASSED';

  @override
  String toString() => message;
}

class RideStatusSnapshot {
  const RideStatusSnapshot({
    required this.rideId,
    required this.status,
    this.pickupId,
    this.pickupLat,
    this.pickupLng,
    this.pickupName,
    this.destinationId,
    this.destLat,
    this.destLng,
    this.destinationName,
    this.studentName,
    this.studentPhone,
    this.driverId,
    this.driverName,
    this.driverPhone,
    this.vehicleInfo,
    this.scheduledTimeLabel,
    this.matchingStatus,
    this.studentStatusDetail,
    this.scheduleType,
    this.scheduledDate,
    this.scheduledDepartureAt,
    this.latestArrivalAt,
    this.dispatchAt,
    this.scheduleGroupKey,
    this.rideType,
    this.seatCount,
    this.seatCapacity,
    this.passengerCount,
    this.passengers = const [],
    this.driverToPickupMeters,
    this.pickupToDestinationMeters,
    this.totalMeters,
    this.routeBaseFareNaira,
    this.driverPickupSurchargeNaira,
    this.fareNaira,
    this.fareMessage,
    this.fareCalculatedAt,
    this.graceWindowEndsAt,
    this.canCancel,
    this.canChangeTime,
    this.canKeepWaiting,
    this.keepWaitingUntil,
    this.driverAssignmentFailureStartedAt,
    this.canRequestPrivateRide,
    this.suggestedAlternatives,
    this.paymentStatus,
    this.payableAmountNaira,
    this.createdAt,
    this.updatedAt,
    this.eventId,
    this.eventType,
    this.stateVersion,
    this.actorId,
    this.driverLocation,
    this.searchNotifiedDriversCount,
    this.searchCurrentStep,
    this.searchMaxStep,
    this.searchRadiusMeters,
    this.searchMaxRadiusMeters,
    this.searchLastNotifiedAt,
    this.searchLastNotifiedStep,
  });

  final String rideId;
  final String status;
  final String? pickupId;
  final double? pickupLat;
  final double? pickupLng;
  final String? pickupName;
  final String? destinationId;
  final double? destLat;
  final double? destLng;
  final String? destinationName;
  final String? studentName;
  final String? studentPhone;
  final String? driverId;
  final String? driverName;
  final String? driverPhone;
  final String? vehicleInfo;
  final String? scheduledTimeLabel;
  final String? matchingStatus;
  final String? studentStatusDetail;
  final String? scheduleType;
  final String? scheduledDate;
  final int? scheduledDepartureAt;
  final int? latestArrivalAt;
  final int? dispatchAt;
  final String? scheduleGroupKey;
  final String? rideType;
  final int? seatCount;
  final int? seatCapacity;
  final int? passengerCount;
  final List<RidePassenger> passengers;

  final double? driverToPickupMeters;
  final double? pickupToDestinationMeters;
  final double? totalMeters;
  final int? routeBaseFareNaira;
  final int? driverPickupSurchargeNaira;
  final int? fareNaira;
  final String? fareMessage;
  final int? fareCalculatedAt;
  final int? graceWindowEndsAt;
  final bool? canCancel;
  final bool? canChangeTime;
  final bool? canKeepWaiting;
  final int? keepWaitingUntil;
  final int? driverAssignmentFailureStartedAt;
  final bool? canRequestPrivateRide;
  final List<ScheduledBatchAlternative>? suggestedAlternatives;
  final String? paymentStatus;
  final int? payableAmountNaira;
  final int? createdAt;
  final int? updatedAt;
  final String? eventId;
  final String? eventType;
  final int? stateVersion;
  final String? actorId;
  final DriverLocation? driverLocation;
  final int? searchNotifiedDriversCount;
  final int? searchCurrentStep;
  final int? searchMaxStep;
  final double? searchRadiusMeters;
  final double? searchMaxRadiusMeters;
  final int? searchLastNotifiedAt;
  final int? searchLastNotifiedStep;
}

class RideService {
  RideService({required Uri? apiBaseUri, FirebaseAuth? auth})
    : _apiBaseUri = apiBaseUri,
      _auth = auth;

  final Uri? _apiBaseUri;
  final FirebaseAuth? _auth;

  bool get isConfigured => _apiBaseUri != null;

  Future<void> _attachAuth(HttpClientRequest request) async {
    final auth = _auth;
    if (auth == null) return;
    final user = auth.currentUser;
    if (user == null) return;
    try {
      final token = await user.getIdToken();
      request.headers.set(HttpHeaders.authorizationHeader, 'Bearer $token');
    } catch (_) {
      // If token fetch fails, let the request proceed (server may reject it).
    }
  }

  Future<RideStatusSnapshot> createRideRequest(RideRequest request) async {
    final base = _apiBaseUri;
    if (base == null) {
      throw StateError('RideService is not configured.');
    }

    final endpoint = _rideRequestsEndpoint(base);
    final client = HttpClient();
    try {
      final httpRequest = await client
          .postUrl(endpoint)
          .timeout(const Duration(seconds: 10));
      httpRequest.headers.contentType = ContentType.json;
      await _attachAuth(httpRequest);
      httpRequest.add(
        utf8.encode(
          jsonEncode({
            'id': request.id,
            if (request.pickupId != null) 'pickupId': request.pickupId,
            'pickupLat': request.pickupLat,
            'pickupLng': request.pickupLng,
            'pickupName': request.pickupName,
            if (request.destinationId != null)
              'destinationId': request.destinationId,
            'destLat': request.destLat,
            'destLng': request.destLng,
            'destinationName': request.destinationName,
            if (request.studentName != null) 'studentName': request.studentName,
            if (request.studentPhone != null)
              'studentPhone': request.studentPhone,
            if (request.scheduledTimeLabel != null)
              'scheduledTimeLabel': request.scheduledTimeLabel,
            'scheduleType': request.scheduleType,
            if (request.scheduledDate != null)
              'scheduledDate': request.scheduledDate,
            if (request.scheduledDepartureAt != null)
              'scheduledDepartureAt': request.scheduledDepartureAt,
            if (request.latestArrivalAt != null)
              'latestArrivalAt': request.latestArrivalAt,
            if (request.dispatchAt != null) 'dispatchAt': request.dispatchAt,
            if (request.scheduleGroupKey != null)
              'scheduleGroupKey': request.scheduleGroupKey,
            'rideType': request.rideType,
            'seatCount': request.seatCount,
          }),
        ),
      );

      final response = await httpRequest.close().timeout(
        const Duration(seconds: 12),
      );
      final bodyBytes = await response.fold<List<int>>(
        <int>[],
        (acc, e) => acc..addAll(e),
      );
      if (response.statusCode < 200 || response.statusCode >= 300) {
        throw _parseBackendException(response.statusCode, bodyBytes);
      }
      final decoded = _decodeJsonResponse(response.statusCode, bodyBytes);
      return _rideStatusSnapshotFromDecoded(decoded.cast<Object?, Object?>());
    } on TimeoutException {
      rethrow;
    } on SocketException {
      rethrow;
    } on RideServiceException {
      rethrow;
    } on HttpException {
      rethrow;
    } catch (e) {
      throw Exception('Failed to create ride request: $e');
    } finally {
      client.close(force: true);
    }
  }

  Future<RideStatusSnapshot> fetchRideStatus({required String rideId}) async {
    final base = _apiBaseUri;
    if (base == null) {
      throw StateError('RideService is not configured.');
    }

    final endpoint = _rideStatusEndpoint(base, rideId);
    final client = HttpClient();
    try {
      final httpRequest = await client
          .getUrl(endpoint)
          .timeout(const Duration(seconds: 10));
      await _attachAuth(httpRequest);
      final response = await httpRequest.close().timeout(
        const Duration(seconds: 12),
      );
      final bodyBytes = await response.fold<List<int>>(
        <int>[],
        (acc, e) => acc..addAll(e),
      );
      final body = utf8.decode(bodyBytes, allowMalformed: true).trim();

      if (response.statusCode < 200 || response.statusCode >= 300) {
        throw _parseBackendException(response.statusCode, bodyBytes);
      }
      if (body.isEmpty) {
        throw const FormatException('Empty response body.');
      }

      try {
        final decoded = jsonDecode(body);
        if (decoded is Map) {
          return _rideStatusSnapshotFromDecoded(
            decoded,
            fallbackRideId: rideId,
          );
        }
      } catch (_) {
        // Allow plain-text status bodies (back-compat).
      }

      return RideStatusSnapshot(rideId: rideId, status: body);
    } on TimeoutException {
      rethrow;
    } on SocketException {
      rethrow;
    } on RideServiceException {
      rethrow;
    } on HttpException {
      rethrow;
    } on FormatException {
      rethrow;
    } catch (e) {
      throw Exception('Failed to fetch ride status: $e');
    } finally {
      client.close(force: true);
    }
  }

  Future<RideStatusSnapshot?> fetchCurrentRide() async {
    final base = _apiBaseUri;
    if (base == null) {
      throw StateError('RideService is not configured.');
    }

    final endpoint = _currentRideEndpoint(base);
    return _fetchCurrentRideEndpoint(endpoint);
  }

  Future<RideStatusSnapshot?> fetchCurrentOrLatestScheduledRide() async {
    final base = _apiBaseUri;
    if (base == null) {
      throw StateError('RideService is not configured.');
    }

    final endpoint = _currentOrLatestScheduledRideEndpoint(base);
    return _fetchCurrentRideEndpoint(endpoint);
  }

  Future<RideStatusSnapshot?> fetchCurrentDriverRide() async {
    final base = _apiBaseUri;
    if (base == null) {
      throw StateError('RideService is not configured.');
    }

    final endpoint = _currentDriverRideEndpoint(base);
    return _fetchCurrentRideEndpoint(endpoint);
  }

  Future<List<RideStatusSnapshot>> fetchCurrentDriverAcceptedRides() async {
    final base = _apiBaseUri;
    if (base == null) {
      throw StateError('RideService is not configured.');
    }

    final endpoint = _currentDriverAcceptedRidesEndpoint(base);
    final client = HttpClient();
    try {
      final httpRequest = await client
          .getUrl(endpoint)
          .timeout(const Duration(seconds: 10));
      await _attachAuth(httpRequest);
      final response = await httpRequest.close().timeout(
        const Duration(seconds: 12),
      );
      final bodyBytes = await response.fold<List<int>>(
        <int>[],
        (acc, e) => acc..addAll(e),
      );
      final decoded = _decodeJsonResponse(response.statusCode, bodyBytes);
      final rides = decoded['rides'];
      if (rides is! List) {
        throw const FormatException('Invalid current driver rides payload.');
      }
      return rides
          .whereType<Map>()
          .map(
            (item) => _rideStatusSnapshotFromDecoded(
              item.cast<Object?, Object?>(),
            ),
          )
          .toList(growable: false);
    } on TimeoutException {
      rethrow;
    } on SocketException {
      rethrow;
    } on RideServiceException {
      rethrow;
    } on HttpException {
      rethrow;
    } on FormatException {
      rethrow;
    } catch (e) {
      throw Exception('Failed to fetch driver accepted rides: $e');
    } finally {
      client.close(force: true);
    }
  }

  Future<RideStatusSnapshot?> cancelSharedSeat({required String rideId}) {
    return _postRideActionEndpoint(
      _cancelSharedSeatEndpoint(_requireBase(), rideId),
    );
  }

  Future<RideStatusSnapshot?> switchSharedSeatToPrivate({
    required String rideId,
  }) {
    return _postRideActionEndpoint(
      _switchSharedSeatToPrivateEndpoint(_requireBase(), rideId),
    );
  }

  Future<void> updateRideStatus({
    required String rideId,
    required String status,
  }) async {
    final base = _apiBaseUri;
    if (base == null) {
      throw StateError('RideService is not configured.');
    }

    final endpoint = _rideStatusUpdateEndpoint(base);
    final client = HttpClient();
    try {
      final request = await client
          .postUrl(endpoint)
          .timeout(const Duration(seconds: 8));
      request.headers.contentType = ContentType.json;
      await _attachAuth(request);
      request.add(
        utf8.encode(jsonEncode({'rideId': rideId, 'status': status})),
      );

      final response = await request.close().timeout(
        const Duration(seconds: 12),
      );
      await response.drain<void>();
      if (response.statusCode < 200 || response.statusCode >= 300) {
        throw HttpException('Backend returned ${response.statusCode}.');
      }
    } on TimeoutException {
      rethrow;
    } on SocketException {
      rethrow;
    } on RideServiceException {
      rethrow;
    } on HttpException {
      rethrow;
    } catch (e) {
      throw Exception('Failed to update ride status: $e');
    } finally {
      client.close(force: true);
    }
  }

  Uri _rideRequestsEndpoint(Uri base) {
    final path = base.path.endsWith('/')
        ? '${base.path}ride-requests'
        : '${base.path}/ride-requests';
    return base.replace(path: path);
  }

  Uri _rideStatusEndpoint(Uri base, String rideId) {
    final encoded = Uri.encodeComponent(rideId);
    final path = base.path.endsWith('/')
        ? '${base.path}ride-status/$encoded'
        : '${base.path}/ride-status/$encoded';
    return base.replace(path: path);
  }

  Uri _rideStatusUpdateEndpoint(Uri base) {
    final path = base.path.endsWith('/')
        ? '${base.path}ride-status-update'
        : '${base.path}/ride-status-update';
    return base.replace(path: path);
  }

  Uri _cancelSharedSeatEndpoint(Uri base, String rideId) {
    final encoded = Uri.encodeComponent(rideId);
    final path = base.path.endsWith('/')
        ? '${base.path}rides/$encoded/cancel-shared-seat'
        : '${base.path}/rides/$encoded/cancel-shared-seat';
    return base.replace(path: path);
  }

  Uri _switchSharedSeatToPrivateEndpoint(Uri base, String rideId) {
    final encoded = Uri.encodeComponent(rideId);
    final path = base.path.endsWith('/')
        ? '${base.path}rides/$encoded/switch-to-private'
        : '${base.path}/rides/$encoded/switch-to-private';
    return base.replace(path: path);
  }

  Uri _requireBase() {
    final base = _apiBaseUri;
    if (base == null) {
      throw StateError('RideService is not configured.');
    }
    return base;
  }

  Uri _currentRideEndpoint(Uri base) {
    final path = base.path.endsWith('/')
        ? '${base.path}rides/current'
        : '${base.path}/rides/current';
    return base.replace(path: path);
  }

  Uri _currentOrLatestScheduledRideEndpoint(Uri base) {
    final path = base.path.endsWith('/')
        ? '${base.path}rides/current-or-latest-scheduled'
        : '${base.path}/rides/current-or-latest-scheduled';
    return base.replace(path: path);
  }

  Uri _currentDriverRideEndpoint(Uri base) {
    final path = base.path.endsWith('/')
        ? '${base.path}rides/current-driver'
        : '${base.path}/rides/current-driver';
    return base.replace(path: path);
  }

  Uri _currentDriverAcceptedRidesEndpoint(Uri base) {
    final path = base.path.endsWith('/')
        ? '${base.path}rides/current-driver/accepted'
        : '${base.path}/rides/current-driver/accepted';
    return base.replace(path: path);
  }

  Future<RideStatusSnapshot?> _fetchCurrentRideEndpoint(Uri endpoint) async {
    final client = HttpClient();
    try {
      final httpRequest = await client
          .getUrl(endpoint)
          .timeout(const Duration(seconds: 8));
      await _attachAuth(httpRequest);
      final response = await httpRequest.close().timeout(
        const Duration(seconds: 12),
      );
      final bodyBytes = await response.fold<List<int>>(
        <int>[],
        (acc, e) => acc..addAll(e),
      );
      final decoded = _decodeJsonResponse(response.statusCode, bodyBytes);
      final ride = decoded['ride'];
      if (ride == null) return null;
      if (ride is! Map) {
        throw const FormatException('Invalid current ride payload.');
      }
      return _rideStatusSnapshotFromDecoded(ride.cast<Object?, Object?>());
    } finally {
      client.close(force: true);
    }
  }

  Future<RideStatusSnapshot?> _postRideActionEndpoint(Uri endpoint) async {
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
      final decoded = _decodeJsonResponse(response.statusCode, bodyBytes);
      final ride = decoded['ride'];
      if (ride == null) return null;
      if (ride is! Map) {
        throw const FormatException('Invalid ride action payload.');
      }
      return _rideStatusSnapshotFromDecoded(ride.cast<Object?, Object?>());
    } finally {
      client.close(force: true);
    }
  }

  Map _decodeJsonResponse(int statusCode, List<int> bodyBytes) {
    final body = utf8.decode(bodyBytes, allowMalformed: true).trim();
    if (statusCode < 200 || statusCode >= 300) {
      throw _parseBackendException(statusCode, bodyBytes);
    }
    if (body.isEmpty) {
      throw const FormatException('Empty response body.');
    }

    final decoded = jsonDecode(body);
    if (decoded is! Map) {
      throw const FormatException('Invalid response body.');
    }
    return decoded;
  }

  RideStatusSnapshot _rideStatusSnapshotFromDecoded(
    Map<Object?, Object?> decoded, {
    String? fallbackRideId,
  }) {
    final rideId = (decoded['rideId'] ?? decoded['id'] ?? fallbackRideId ?? '')
        .toString()
        .trim();
    final status = (decoded['status'] ?? '').toString().trim();
    if (rideId.isEmpty || status.isEmpty) {
      throw const FormatException('Missing ride details.');
    }

    double? asDouble(Object? value) {
      if (value is num) return value.toDouble();
      return double.tryParse((value ?? '').toString());
    }

    int? asInt(Object? value) {
      if (value is int) return value;
      if (value is num) return value.toInt();
      return int.tryParse((value ?? '').toString());
    }

    bool? asBool(Object? value) {
      if (value is bool) return value;
      if (value is num) return value != 0;
      final normalized = (value ?? '').toString().trim().toLowerCase();
      if (normalized == 'true') return true;
      if (normalized == 'false') return false;
      return null;
    }

    String? asTrimmedString(Object? value) {
      final trimmed = (value ?? '').toString().trim();
      return trimmed.isEmpty ? null : trimmed;
    }

    final searchProgressRaw = decoded['searchProgress'];
    final searchProgress = searchProgressRaw is Map ? searchProgressRaw : null;
    final driverLocationRaw = decoded['driverLocation'];
    DriverLocation? driverLocation;
    if (driverLocationRaw is Map) {
      try {
        driverLocation = DriverLocation.fromJson(
          driverLocationRaw.cast<String, dynamic>(),
        );
      } catch (_) {
        driverLocation = null;
      }
    }
    final passengersRaw = decoded['passengers'];
    final passengers = passengersRaw is List
        ? passengersRaw
              .whereType<Map>()
              .map(
                (item) => RidePassenger.fromJson(item.cast<Object?, Object?>()),
              )
              .toList()
        : const <RidePassenger>[];
    final suggestedAlternativesRaw = decoded['suggestedAlternatives'];
    final suggestedAlternatives = suggestedAlternativesRaw is List
        ? suggestedAlternativesRaw
              .map(ScheduledBatchAlternative.fromJson)
              .whereType<ScheduledBatchAlternative>()
              .toList()
        : null;
    final scheduleType = asTrimmedString(decoded['scheduleType']);
    final matchingStatus = asTrimmedString(decoded['matchingStatus']);
    final studentStatusDetail =
        asTrimmedString(decoded['studentStatusDetail']) ??
        _deriveScheduledStudentStatusDetail(
          status: status,
          scheduleType: scheduleType,
          matchingStatus: matchingStatus,
        );

    return RideStatusSnapshot(
      rideId: rideId,
      status: status,
      pickupId: asTrimmedString(decoded['pickupId']),
      pickupLat: asDouble(decoded['pickupLat']),
      pickupLng: asDouble(decoded['pickupLng']),
      pickupName: asTrimmedString(decoded['pickupName']),
      destinationId: asTrimmedString(decoded['destinationId']),
      destLat: asDouble(decoded['destLat']),
      destLng: asDouble(decoded['destLng']),
      destinationName: asTrimmedString(decoded['destinationName']),
      studentName: asTrimmedString(decoded['studentName']),
      studentPhone: asTrimmedString(decoded['studentPhone']),
      driverId: asTrimmedString(decoded['driverId']),
      driverName: asTrimmedString(decoded['driverName']),
      driverPhone: asTrimmedString(decoded['driverPhone']),
      vehicleInfo: asTrimmedString(decoded['vehicleInfo']),
      scheduledTimeLabel: asTrimmedString(decoded['scheduledTimeLabel']),
      matchingStatus: matchingStatus,
      studentStatusDetail: studentStatusDetail,
      scheduleType: scheduleType,
      scheduledDate: asTrimmedString(decoded['scheduledDate']),
      scheduledDepartureAt: asInt(decoded['scheduledDepartureAt']),
      latestArrivalAt: asInt(decoded['latestArrivalAt']),
      dispatchAt: asInt(decoded['dispatchAt']),
      scheduleGroupKey: asTrimmedString(decoded['scheduleGroupKey']),
      rideType: asTrimmedString(decoded['rideType']),
      seatCount: asInt(decoded['seatCount']),
      seatCapacity: asInt(decoded['seatCapacity']),
      passengerCount: asInt(decoded['passengerCount']),
      passengers: passengers,
      driverToPickupMeters: asDouble(decoded['driverToPickupMeters']),
      pickupToDestinationMeters: asDouble(decoded['pickupToDestinationMeters']),
      totalMeters: asDouble(decoded['totalMeters']),
      routeBaseFareNaira: asInt(decoded['routeBaseFareNaira']),
      driverPickupSurchargeNaira: asInt(decoded['driverPickupSurchargeNaira']),
      fareNaira: asInt(decoded['fareNaira']),
      fareMessage: asTrimmedString(decoded['fareMessage']),
      fareCalculatedAt: asInt(decoded['fareCalculatedAt']),
      graceWindowEndsAt: asInt(decoded['graceWindowEndsAt']),
      canCancel: asBool(decoded['canCancel']),
      canChangeTime: asBool(decoded['canChangeTime']),
      canKeepWaiting: asBool(decoded['canKeepWaiting']),
      keepWaitingUntil: asInt(decoded['keepWaitingUntil']),
      driverAssignmentFailureStartedAt: asInt(
        decoded['driverAssignmentFailureStartedAt'],
      ),
      canRequestPrivateRide: asBool(decoded['canRequestPrivateRide']),
      suggestedAlternatives: suggestedAlternatives,
      paymentStatus: asTrimmedString(decoded['paymentStatus']),
      payableAmountNaira: asInt(decoded['payableAmountNaira']),
      createdAt: asInt(decoded['createdAt']),
      updatedAt: asInt(decoded['updatedAt']),
      eventId: asTrimmedString(decoded['eventId']),
      eventType: asTrimmedString(decoded['eventType']),
      stateVersion: asInt(
        decoded['stateVersion'] ?? decoded['rideStateVersion'],
      ),
      actorId: asTrimmedString(decoded['actorId']),
      driverLocation: driverLocation,
      searchNotifiedDriversCount: asInt(
        searchProgress?['notifiedDriversCount'],
      ),
      searchCurrentStep: asInt(searchProgress?['currentStep']),
      searchMaxStep: asInt(searchProgress?['maxStep']),
      searchRadiusMeters: asDouble(searchProgress?['currentRadiusMeters']),
      searchMaxRadiusMeters: asDouble(searchProgress?['maxRadiusMeters']),
      searchLastNotifiedAt: asInt(searchProgress?['lastNotifiedAt']),
      searchLastNotifiedStep: asInt(searchProgress?['lastNotifiedStep']),
    );
  }

  static String? _deriveScheduledStudentStatusDetail({
    required String status,
    required String? scheduleType,
    required String? matchingStatus,
  }) {
    if (scheduleType != RideRequest.scheduleTypeScheduled) return null;
    final normalizedMatching = matchingStatus?.trim().toLowerCase();
    final fromMatching = switch (normalizedMatching) {
      RideRequest.statusWaitingForMatch =>
        RideRequest.studentStatusSeatReserved,
      RideRequest.statusScheduledConfirmed =>
        RideRequest.studentStatusDriverAssignmentPending,
      RideRequest.statusScheduledDispatching ||
      RideRequest.statusWaiting => RideRequest.studentStatusAssigningDriver,
      _ => null,
    };
    if (fromMatching != null) return fromMatching;

    return switch (status.trim().toLowerCase()) {
      RideRequest.statusWaitingForMatch =>
        RideRequest.studentStatusSeatReserved,
      RideRequest.statusScheduledConfirmed =>
        RideRequest.studentStatusDriverAssignmentPending,
      RideRequest.statusScheduledDispatching ||
      RideRequest.statusWaiting => RideRequest.studentStatusAssigningDriver,
      RideRequest.statusAccepted ||
      RideRequest.statusArriving => RideRequest.studentStatusDriverAssigned,
      RideRequest.statusPickedUp ||
      RideRequest.statusInProgress => RideRequest.studentStatusRideActive,
      RideRequest.statusCompleted => RideRequest.studentStatusRideCompleted,
      RideRequest.statusCancelled => RideRequest.studentStatusCancelled,
      RideRequest.statusMissed => RideRequest.studentStatusMissedRide,
      _ => null,
    };
  }

  RideServiceException _parseBackendException(
    int statusCode,
    List<int> bodyBytes,
  ) {
    try {
      final decoded = jsonDecode(utf8.decode(bodyBytes, allowMalformed: true));
      if (decoded is Map) {
        RideStatusSnapshot? existingRide;
        final ridePayload = decoded['ride'];
        if (ridePayload is Map) {
          try {
            existingRide = _rideStatusSnapshotFromDecoded(
              ridePayload.cast<Object?, Object?>(),
            );
          } catch (_) {
            existingRide = null;
          }
        }
        return RideServiceException(
          message: (decoded['error'] ?? 'Backend returned $statusCode.')
              .toString(),
          code: (decoded['code'] as String?)?.trim(),
          statusCode: statusCode,
          existingRide: existingRide,
          scheduledBatchAlternatives: _parseScheduledBatchAlternatives(
            decoded['alternatives'],
          ),
        );
      }
    } catch (_) {}

    return RideServiceException(
      message: 'Backend returned $statusCode.',
      statusCode: statusCode,
    );
  }

  List<ScheduledBatchAlternative> _parseScheduledBatchAlternatives(
    Object? payload,
  ) {
    if (payload is! List) return const [];
    return payload
        .map(ScheduledBatchAlternative.fromJson)
        .whereType<ScheduledBatchAlternative>()
        .toList(growable: false);
  }
}

