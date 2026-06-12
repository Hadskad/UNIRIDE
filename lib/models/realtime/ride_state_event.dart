import '../driver_location.dart';
import '../ride_request.dart';
import '../scheduled_batch_alternative.dart';
import '../../services/ride_service.dart';

class RideStateBroadcastPayload {
  const RideStateBroadcastPayload({
    required this.eventName,
    required this.payload,
  });

  final String eventName;
  final Map<String, dynamic> payload;
}

class RideStateEvent {
  const RideStateEvent._({
    required this.eventName,
    required this.rideId,
    this.snapshot,
    this.driverLocation,
  });

  final String eventName;
  final String rideId;
  final RideStatusSnapshot? snapshot;
  final DriverLocation? driverLocation;

  static RideStateBroadcastPayload? decodeBroadcastPayload(
    Map<String, dynamic> broadcastPayload,
  ) {
    var eventName = (broadcastPayload['event'] ?? '').toString().trim();
    Map<String, dynamic>? payload;

    final nestedPayload = broadcastPayload['payload'];
    if (nestedPayload is Map) {
      payload = Map<String, dynamic>.from(nestedPayload);
    } else {
      final data = broadcastPayload['data'];
      if (data is Map) {
        final dataMap = Map<String, dynamic>.from(data);
        if (eventName.isEmpty) {
          eventName = (dataMap['event'] ?? dataMap['type'] ?? '')
              .toString()
              .trim();
        }
        final dataPayload = dataMap['payload'];
        payload = dataPayload is Map
            ? Map<String, dynamic>.from(dataPayload)
            : dataMap;
      } else {
        payload = Map<String, dynamic>.from(broadcastPayload);
      }
    }

    if (eventName.isEmpty) {
      eventName = (payload['event'] ?? '').toString().trim();
    }
    if (eventName.isEmpty) return null;

    return RideStateBroadcastPayload(eventName: eventName, payload: payload);
  }

  static RideStateEvent? fromBroadcast({
    required String eventName,
    required Map<String, dynamic> payload,
  }) {
    final normalizedRideId = (payload['rideId'] ?? payload['id'] ?? '')
        .toString()
        .trim();
    if (normalizedRideId.isEmpty) return null;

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

    String? asTrimmed(Object? value) {
      final trimmed = (value ?? '').toString().trim();
      return trimmed.isEmpty ? null : trimmed;
    }

    if (eventName == 'driver.location_updated') {
      final driverId = asTrimmed(payload['driverId']);
      final lat = asDouble(payload['lat']);
      final lng = asDouble(payload['lng']);
      if (driverId == null || lat == null || lng == null) return null;
      return RideStateEvent._(
        eventName: eventName,
        rideId: normalizedRideId,
        driverLocation: DriverLocation(
          driverId: driverId,
          lat: lat,
          lng: lng,
          available: true,
          sampledAtMs: asInt(payload['sampledAt'] ?? payload['sampledAtMs']),
          accuracyMeters: asDouble(payload['accuracyMeters']),
          receivedAtMs: asInt(payload['updatedAt'] ?? payload['receivedAtMs']),
        ),
      );
    }

    final status = (payload['status'] ?? '').toString().trim().toLowerCase();
    if (status.isEmpty) return null;

    final searchProgressRaw = payload['searchProgress'];
    final searchProgress = searchProgressRaw is Map
        ? searchProgressRaw.cast<Object?, Object?>()
        : null;
    final suggestedAlternativesRaw = payload['suggestedAlternatives'];
    final suggestedAlternatives = suggestedAlternativesRaw is List
        ? suggestedAlternativesRaw
              .map(ScheduledBatchAlternative.fromJson)
              .whereType<ScheduledBatchAlternative>()
              .toList()
        : null;
    final scheduleType = asTrimmed(payload['scheduleType']);
    final matchingStatus = asTrimmed(payload['matchingStatus']);
    final studentStatusDetail =
        asTrimmed(payload['studentStatusDetail']) ??
        _deriveScheduledStudentStatusDetail(
          status: status,
          scheduleType: scheduleType,
          matchingStatus: matchingStatus,
        );

    return RideStateEvent._(
      eventName: eventName,
      rideId: normalizedRideId,
      snapshot: RideStatusSnapshot(
        rideId: normalizedRideId,
        status: switch (status) {
          RideRequest.statusWaitingForMatch ||
          RideRequest.statusScheduledConfirmed ||
          RideRequest.statusScheduledDispatching ||
          RideRequest.statusWaiting ||
          RideRequest.statusAccepted ||
          RideRequest.statusArriving ||
          RideRequest.statusPickedUp ||
          RideRequest.statusInProgress ||
          RideRequest.statusCompleted ||
          RideRequest.statusCancelled => status,
          _ => status,
        },
        pickupId: asTrimmed(payload['pickupId']),
        pickupLat: asDouble(payload['pickupLat']),
        pickupLng: asDouble(payload['pickupLng']),
        pickupName: asTrimmed(payload['pickupName']),
        destinationId: asTrimmed(payload['destinationId']),
        destLat: asDouble(payload['destLat']),
        destLng: asDouble(payload['destLng']),
        destinationName: asTrimmed(payload['destinationName']),
        studentName: asTrimmed(payload['studentName']),
        studentPhone: asTrimmed(payload['studentPhone']),
        driverId: asTrimmed(payload['driverId']),
        driverName: asTrimmed(payload['driverName']),
        driverPhone: asTrimmed(payload['driverPhone']),
        vehicleInfo: asTrimmed(payload['vehicleInfo']),
        scheduledTimeLabel: asTrimmed(payload['scheduledTimeLabel']),
        matchingStatus: matchingStatus,
        studentStatusDetail: studentStatusDetail,
        scheduleType: scheduleType,
        scheduledDate: asTrimmed(payload['scheduledDate']),
        scheduledDepartureAt: asInt(payload['scheduledDepartureAt']),
        latestArrivalAt: asInt(payload['latestArrivalAt']),
        dispatchAt: asInt(payload['dispatchAt']),
        scheduleGroupKey: asTrimmed(payload['scheduleGroupKey']),
        rideType: asTrimmed(payload['rideType']),
        seatCount: asInt(payload['seatCount']),
        seatCapacity: asInt(payload['seatCapacity']),
        passengerCount: asInt(payload['passengerCount']),
        driverToPickupMeters: asDouble(payload['driverToPickupMeters']),
        pickupToDestinationMeters: asDouble(
          payload['pickupToDestinationMeters'],
        ),
        totalMeters: asDouble(payload['totalMeters']),
        routeBaseFareNaira: asInt(payload['routeBaseFareNaira']),
        driverPickupSurchargeNaira: asInt(
          payload['driverPickupSurchargeNaira'],
        ),
        fareNaira: asInt(payload['fareNaira']),
        fareMessage: asTrimmed(payload['fareMessage']),
        fareCalculatedAt: asInt(payload['fareCalculatedAt']),
        graceWindowEndsAt: asInt(payload['graceWindowEndsAt']),
        canCancel: asBool(payload['canCancel']),
        canChangeTime: asBool(payload['canChangeTime']),
        canKeepWaiting: asBool(payload['canKeepWaiting']),
        keepWaitingUntil: asInt(payload['keepWaitingUntil']),
        driverAssignmentFailureStartedAt: asInt(
          payload['driverAssignmentFailureStartedAt'],
        ),
        canRequestPrivateRide: asBool(payload['canRequestPrivateRide']),
        suggestedAlternatives: suggestedAlternatives,
        paymentStatus: asTrimmed(payload['paymentStatus']),
        payableAmountNaira: asInt(payload['payableAmountNaira']),
        createdAt: asInt(payload['createdAt']),
        updatedAt: asInt(payload['updatedAt']),
        eventId: asTrimmed(payload['eventId']),
        eventType: asTrimmed(payload['eventType']),
        stateVersion: asInt(
          payload['stateVersion'] ?? payload['rideStateVersion'],
        ),
        actorId: asTrimmed(payload['actorId']),
        searchNotifiedDriversCount: asInt(
          searchProgress?['notifiedDriversCount'],
        ),
        searchCurrentStep: asInt(searchProgress?['currentStep']),
        searchMaxStep: asInt(searchProgress?['maxStep']),
        searchRadiusMeters: asDouble(searchProgress?['currentRadiusMeters']),
        searchMaxRadiusMeters: asDouble(searchProgress?['maxRadiusMeters']),
        searchLastNotifiedAt: asInt(searchProgress?['lastNotifiedAt']),
        searchLastNotifiedStep: asInt(searchProgress?['lastNotifiedStep']),
      ),
    );
  }

  static String? _deriveScheduledStudentStatusDetail({
    required String status,
    required String? scheduleType,
    required String? matchingStatus,
  }) {
    if (scheduleType != RideRequest.scheduleTypeScheduled) return null;
    final matching = matchingStatus?.trim().toLowerCase();
    final fromMatching = switch (matching) {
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
}
