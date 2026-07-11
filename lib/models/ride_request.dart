import 'map_location.dart';
import 'scheduled_batch_alternative.dart';

class RideRequest {
  static const Object _unset = Object();

  const RideRequest({
    required this.id,
    this.pickupId,
    required this.pickupLat,
    required this.pickupLng,
    this.destinationId,
    required this.destLat,
    required this.destLng,
    required this.pickupName,
    required this.destinationName,
    required this.createdAt,
    required this.status,
    required this.synced,
    required this.statusSynced,
    this.studentName,
    this.studentPhone,
    this.driverId,
    this.driverName,
    this.driverPhone,
    this.vehicleInfo,
    this.scheduledTimeLabel,
    this.matchingStatus,
    this.studentStatusDetail,
    this.scheduleType = scheduleTypeOnDemand,
    this.scheduledDate,
    this.scheduledDepartureAt,
    this.latestArrivalAt,
    this.dispatchAt,
    this.scheduleGroupKey,
    this.rideType = rideTypePrivate,
    this.seatCount = 1,
    this.seatCapacity = 1,
    this.passengerCount = 1,
    this.driverToPickupMeters,
    this.pickupToDestinationMeters,
    this.totalMeters,
    this.routeBaseFareNaira,
    this.driverPickupSurchargeNaira,
    this.fareNaira,
    this.fareMessage,
    this.fareCalculatedAtMs,
    this.graceWindowEndsAtMs,
    this.canCancel,
    this.canChangeTime,
    this.canKeepWaiting,
    this.keepWaitingUntilMs,
    this.driverAssignmentFailureStartedAtMs,
    this.canRequestPrivateRide,
    this.suggestedAlternatives = const [],
    this.paymentStatus,
    this.payableAmountNaira,
    this.stateVersion,
    this.remoteUpdatedAtMs,
    this.searchNotifiedDriversCount,
    this.searchCurrentStep,
    this.searchMaxStep,
    this.searchRadiusMeters,
    this.searchMaxRadiusMeters,
    this.searchLastNotifiedAtMs,
    this.searchLastNotifiedStep,
  });

  static const String statusWaitingForMatch = 'waiting_for_match';
  static const String statusScheduledConfirmed = 'scheduled_confirmed';
  static const String statusScheduledDispatching = 'scheduled_dispatching';
  static const String statusWaiting = 'waiting';
  static const String statusAccepted = 'accepted';
  static const String statusArriving = 'arriving';
  static const String statusPickedUp = 'picked_up';
  static const String statusInProgress = 'in_progress';
  static const String statusCompleted = 'completed';
  static const String statusCancelled = 'cancelled';
  static const String statusMissed = 'missed';
  static const String rideTypePrivate = 'private';
  static const String rideTypeShared = 'shared';
  static const String scheduleTypeOnDemand = 'on_demand';
  static const String scheduleTypeScheduled = 'scheduled';
  static const String studentStatusSeatReserved = 'seat_reserved';
  static const String studentStatusDriverAssignmentPending =
      'driver_assignment_pending';
  static const String studentStatusAssigningDriver = 'assigning_driver';
  static const String studentStatusDriverAssigned = 'driver_assigned';
  static const String studentStatusPickupApproaching20m =
      'pickup_approaching_20m';
  static const String studentStatusPickupApproaching10m =
      'pickup_approaching_10m';
  static const String studentStatusGraceWindow = 'grace_window';
  static const String studentStatusRideActive = 'ride_active';
  static const String studentStatusRideCompleted = 'ride_completed';
  static const String studentStatusMatchingFailed = 'matching_failed';
  static const String studentStatusDriverAssignmentFailed =
      'driver_assignment_failed';
  static const String studentStatusMissedRide = 'missed_ride';
  static const String studentStatusCancelled = 'cancelled';

  final String id;
  final String? pickupId;
  final double pickupLat;
  final double pickupLng;
  final String? destinationId;
  final double destLat;
  final double destLng;
  final String pickupName;
  final String destinationName;
  final DateTime createdAt;
  final String status;
  final bool synced;
  final bool statusSynced;

  final String? studentName;
  final String? studentPhone;

  final String? driverId;
  final String? driverName;
  final String? driverPhone;
  final String? vehicleInfo;
  final String? scheduledTimeLabel;
  final String? matchingStatus;
  final String? studentStatusDetail;
  final String scheduleType;
  final String? scheduledDate;
  final int? scheduledDepartureAt;
  final int? latestArrivalAt;
  final int? dispatchAt;
  final String? scheduleGroupKey;
  final String rideType;
  final int seatCount;
  final int seatCapacity;
  final int passengerCount;

  final double? driverToPickupMeters;
  final double? pickupToDestinationMeters;
  final double? totalMeters;
  final int? routeBaseFareNaira;
  final int? driverPickupSurchargeNaira;
  final int? fareNaira;
  final String? fareMessage;
  final int? fareCalculatedAtMs;
  final int? graceWindowEndsAtMs;
  final bool? canCancel;
  final bool? canChangeTime;
  final bool? canKeepWaiting;
  final int? keepWaitingUntilMs;
  final int? driverAssignmentFailureStartedAtMs;
  final bool? canRequestPrivateRide;
  final List<ScheduledBatchAlternative> suggestedAlternatives;
  final String? paymentStatus;
  final int? payableAmountNaira;
  final int? stateVersion;
  final int? remoteUpdatedAtMs;
  final int? searchNotifiedDriversCount;
  final int? searchCurrentStep;
  final int? searchMaxStep;
  final double? searchRadiusMeters;
  final double? searchMaxRadiusMeters;
  final int? searchLastNotifiedAtMs;
  final int? searchLastNotifiedStep;

  bool get isScheduled => scheduleType == scheduleTypeScheduled;
  bool get isShared => rideType == rideTypeShared;
  bool get shouldCancelViaSharedSeatEndpoint {
    if (!isShared) return false;
    if (isScheduled) return true;

    final normalizedStatus = status.trim().toLowerCase();
    return normalizedStatus == statusWaitingForMatch;
  }

  String? get resolvedStudentStatusDetail {
    final explicit = _normalizeStudentStatusDetail(studentStatusDetail);
    if (explicit != null) return explicit;
    if (!isScheduled) return null;

    final matchingFallback = switch (matchingStatus?.trim().toLowerCase()) {
      statusWaitingForMatch => studentStatusSeatReserved,
      statusScheduledConfirmed => studentStatusDriverAssignmentPending,
      statusScheduledDispatching ||
      statusWaiting => studentStatusAssigningDriver,
      _ => null,
    };
    if (matchingFallback != null) return matchingFallback;

    return switch (status.trim().toLowerCase()) {
      statusWaitingForMatch => studentStatusSeatReserved,
      statusScheduledConfirmed => studentStatusDriverAssignmentPending,
      statusScheduledDispatching ||
      statusWaiting => studentStatusAssigningDriver,
      statusAccepted || statusArriving => studentStatusDriverAssigned,
      statusPickedUp || statusInProgress => studentStatusRideActive,
      statusCompleted => studentStatusRideCompleted,
      statusCancelled => studentStatusCancelled,
      statusMissed => studentStatusMissedRide,
      _ => null,
    };
  }

  RideRequest copyWith({
    String? id,
    Object? pickupId = _unset,
    double? pickupLat,
    double? pickupLng,
    Object? destinationId = _unset,
    double? destLat,
    double? destLng,
    String? pickupName,
    String? destinationName,
    DateTime? createdAt,
    String? status,
    bool? synced,
    bool? statusSynced,
    Object? studentName = _unset,
    Object? studentPhone = _unset,
    Object? driverId = _unset,
    Object? driverName = _unset,
    Object? driverPhone = _unset,
    Object? vehicleInfo = _unset,
    Object? scheduledTimeLabel = _unset,
    Object? matchingStatus = _unset,
    Object? studentStatusDetail = _unset,
    String? scheduleType,
    Object? scheduledDate = _unset,
    Object? scheduledDepartureAt = _unset,
    Object? latestArrivalAt = _unset,
    Object? dispatchAt = _unset,
    Object? scheduleGroupKey = _unset,
    String? rideType,
    int? seatCount,
    int? seatCapacity,
    int? passengerCount,
    Object? driverToPickupMeters = _unset,
    Object? pickupToDestinationMeters = _unset,
    Object? totalMeters = _unset,
    Object? routeBaseFareNaira = _unset,
    Object? driverPickupSurchargeNaira = _unset,
    Object? fareNaira = _unset,
    Object? fareMessage = _unset,
    Object? fareCalculatedAtMs = _unset,
    Object? graceWindowEndsAtMs = _unset,
    Object? canCancel = _unset,
    Object? canChangeTime = _unset,
    Object? canKeepWaiting = _unset,
    Object? keepWaitingUntilMs = _unset,
    Object? driverAssignmentFailureStartedAtMs = _unset,
    Object? canRequestPrivateRide = _unset,
    Object? suggestedAlternatives = _unset,
    Object? paymentStatus = _unset,
    Object? payableAmountNaira = _unset,
    Object? stateVersion = _unset,
    Object? remoteUpdatedAtMs = _unset,
    Object? searchNotifiedDriversCount = _unset,
    Object? searchCurrentStep = _unset,
    Object? searchMaxStep = _unset,
    Object? searchRadiusMeters = _unset,
    Object? searchMaxRadiusMeters = _unset,
    Object? searchLastNotifiedAtMs = _unset,
    Object? searchLastNotifiedStep = _unset,
  }) {
    return RideRequest(
      id: id ?? this.id,
      pickupId: identical(pickupId, _unset)
          ? this.pickupId
          : pickupId as String?,
      pickupLat: pickupLat ?? this.pickupLat,
      pickupLng: pickupLng ?? this.pickupLng,
      destinationId: identical(destinationId, _unset)
          ? this.destinationId
          : destinationId as String?,
      destLat: destLat ?? this.destLat,
      destLng: destLng ?? this.destLng,
      pickupName: pickupName ?? this.pickupName,
      destinationName: destinationName ?? this.destinationName,
      createdAt: createdAt ?? this.createdAt,
      status: status ?? this.status,
      synced: synced ?? this.synced,
      statusSynced: statusSynced ?? this.statusSynced,
      studentName: identical(studentName, _unset)
          ? this.studentName
          : studentName as String?,
      studentPhone: identical(studentPhone, _unset)
          ? this.studentPhone
          : studentPhone as String?,
      driverId: identical(driverId, _unset)
          ? this.driverId
          : driverId as String?,
      driverName: identical(driverName, _unset)
          ? this.driverName
          : driverName as String?,
      driverPhone: identical(driverPhone, _unset)
          ? this.driverPhone
          : driverPhone as String?,
      vehicleInfo: identical(vehicleInfo, _unset)
          ? this.vehicleInfo
          : vehicleInfo as String?,
      scheduledTimeLabel: identical(scheduledTimeLabel, _unset)
          ? this.scheduledTimeLabel
          : scheduledTimeLabel as String?,
      matchingStatus: identical(matchingStatus, _unset)
          ? this.matchingStatus
          : matchingStatus as String?,
      studentStatusDetail: identical(studentStatusDetail, _unset)
          ? this.studentStatusDetail
          : studentStatusDetail as String?,
      scheduleType: scheduleType ?? this.scheduleType,
      scheduledDate: identical(scheduledDate, _unset)
          ? this.scheduledDate
          : scheduledDate as String?,
      scheduledDepartureAt: identical(scheduledDepartureAt, _unset)
          ? this.scheduledDepartureAt
          : scheduledDepartureAt as int?,
      latestArrivalAt: identical(latestArrivalAt, _unset)
          ? this.latestArrivalAt
          : latestArrivalAt as int?,
      dispatchAt: identical(dispatchAt, _unset)
          ? this.dispatchAt
          : dispatchAt as int?,
      scheduleGroupKey: identical(scheduleGroupKey, _unset)
          ? this.scheduleGroupKey
          : scheduleGroupKey as String?,
      rideType: rideType ?? this.rideType,
      seatCount: seatCount ?? this.seatCount,
      seatCapacity: seatCapacity ?? this.seatCapacity,
      passengerCount: passengerCount ?? this.passengerCount,
      driverToPickupMeters: identical(driverToPickupMeters, _unset)
          ? this.driverToPickupMeters
          : driverToPickupMeters as double?,
      pickupToDestinationMeters: identical(pickupToDestinationMeters, _unset)
          ? this.pickupToDestinationMeters
          : pickupToDestinationMeters as double?,
      totalMeters: identical(totalMeters, _unset)
          ? this.totalMeters
          : totalMeters as double?,
      routeBaseFareNaira: identical(routeBaseFareNaira, _unset)
          ? this.routeBaseFareNaira
          : routeBaseFareNaira as int?,
      driverPickupSurchargeNaira: identical(driverPickupSurchargeNaira, _unset)
          ? this.driverPickupSurchargeNaira
          : driverPickupSurchargeNaira as int?,
      fareNaira: identical(fareNaira, _unset)
          ? this.fareNaira
          : fareNaira as int?,
      fareMessage: identical(fareMessage, _unset)
          ? this.fareMessage
          : fareMessage as String?,
      fareCalculatedAtMs: identical(fareCalculatedAtMs, _unset)
          ? this.fareCalculatedAtMs
          : fareCalculatedAtMs as int?,
      graceWindowEndsAtMs: identical(graceWindowEndsAtMs, _unset)
          ? this.graceWindowEndsAtMs
          : graceWindowEndsAtMs as int?,
      canCancel: identical(canCancel, _unset)
          ? this.canCancel
          : canCancel as bool?,
      canChangeTime: identical(canChangeTime, _unset)
          ? this.canChangeTime
          : canChangeTime as bool?,
      canKeepWaiting: identical(canKeepWaiting, _unset)
          ? this.canKeepWaiting
          : canKeepWaiting as bool?,
      keepWaitingUntilMs: identical(keepWaitingUntilMs, _unset)
          ? this.keepWaitingUntilMs
          : keepWaitingUntilMs as int?,
      driverAssignmentFailureStartedAtMs:
          identical(driverAssignmentFailureStartedAtMs, _unset)
          ? this.driverAssignmentFailureStartedAtMs
          : driverAssignmentFailureStartedAtMs as int?,
      canRequestPrivateRide: identical(canRequestPrivateRide, _unset)
          ? this.canRequestPrivateRide
          : canRequestPrivateRide as bool?,
      suggestedAlternatives: identical(suggestedAlternatives, _unset)
          ? this.suggestedAlternatives
          : suggestedAlternatives as List<ScheduledBatchAlternative>,
      paymentStatus: identical(paymentStatus, _unset)
          ? this.paymentStatus
          : paymentStatus as String?,
      payableAmountNaira: identical(payableAmountNaira, _unset)
          ? this.payableAmountNaira
          : payableAmountNaira as int?,
      stateVersion: identical(stateVersion, _unset)
          ? this.stateVersion
          : stateVersion as int?,
      remoteUpdatedAtMs: identical(remoteUpdatedAtMs, _unset)
          ? this.remoteUpdatedAtMs
          : remoteUpdatedAtMs as int?,
      searchNotifiedDriversCount: identical(searchNotifiedDriversCount, _unset)
          ? this.searchNotifiedDriversCount
          : searchNotifiedDriversCount as int?,
      searchCurrentStep: identical(searchCurrentStep, _unset)
          ? this.searchCurrentStep
          : searchCurrentStep as int?,
      searchMaxStep: identical(searchMaxStep, _unset)
          ? this.searchMaxStep
          : searchMaxStep as int?,
      searchRadiusMeters: identical(searchRadiusMeters, _unset)
          ? this.searchRadiusMeters
          : searchRadiusMeters as double?,
      searchMaxRadiusMeters: identical(searchMaxRadiusMeters, _unset)
          ? this.searchMaxRadiusMeters
          : searchMaxRadiusMeters as double?,
      searchLastNotifiedAtMs: identical(searchLastNotifiedAtMs, _unset)
          ? this.searchLastNotifiedAtMs
          : searchLastNotifiedAtMs as int?,
      searchLastNotifiedStep: identical(searchLastNotifiedStep, _unset)
          ? this.searchLastNotifiedStep
          : searchLastNotifiedStep as int?,
    );
  }

  Map<String, dynamic> toJson() => {
    'id': id,
    'pickupId': pickupId,
    'pickupLat': pickupLat,
    'pickupLng': pickupLng,
    'destinationId': destinationId,
    'destLat': destLat,
    'destLng': destLng,
    'pickupName': pickupName,
    'destinationName': destinationName,
    'createdAtMs': createdAt.millisecondsSinceEpoch,
    'status': status,
    'synced': synced,
    'statusSynced': statusSynced,
    'studentName': studentName,
    'studentPhone': studentPhone,
    'driverId': driverId,
    'driverName': driverName,
    'driverPhone': driverPhone,
    'vehicleInfo': vehicleInfo,
    'scheduledTimeLabel': scheduledTimeLabel,
    'matchingStatus': matchingStatus,
    'studentStatusDetail': studentStatusDetail,
    'scheduleType': scheduleType,
    'scheduledDate': scheduledDate,
    'scheduledDepartureAt': scheduledDepartureAt,
    'latestArrivalAt': latestArrivalAt,
    'dispatchAt': dispatchAt,
    'scheduleGroupKey': scheduleGroupKey,
    'rideType': rideType,
    'seatCount': seatCount,
    'seatCapacity': seatCapacity,
    'passengerCount': passengerCount,
    'driverToPickupMeters': driverToPickupMeters,
    'pickupToDestinationMeters': pickupToDestinationMeters,
    'totalMeters': totalMeters,
    'routeBaseFareNaira': routeBaseFareNaira,
    'driverPickupSurchargeNaira': driverPickupSurchargeNaira,
    'fareNaira': fareNaira,
    'fareMessage': fareMessage,
    'fareCalculatedAtMs': fareCalculatedAtMs,
    'graceWindowEndsAtMs': graceWindowEndsAtMs,
    'canCancel': canCancel,
    'canChangeTime': canChangeTime,
    'canKeepWaiting': canKeepWaiting,
    'keepWaitingUntilMs': keepWaitingUntilMs,
    'driverAssignmentFailureStartedAtMs': driverAssignmentFailureStartedAtMs,
    'canRequestPrivateRide': canRequestPrivateRide,
    'suggestedAlternatives': suggestedAlternatives
        .map((alternative) => alternative.toJson())
        .toList(),
    'paymentStatus': paymentStatus,
    'payableAmountNaira': payableAmountNaira,
    'stateVersion': stateVersion,
    'remoteUpdatedAtMs': remoteUpdatedAtMs,
    'searchNotifiedDriversCount': searchNotifiedDriversCount,
    'searchCurrentStep': searchCurrentStep,
    'searchMaxStep': searchMaxStep,
    'searchRadiusMeters': searchRadiusMeters,
    'searchMaxRadiusMeters': searchMaxRadiusMeters,
    'searchLastNotifiedAtMs': searchLastNotifiedAtMs,
    'searchLastNotifiedStep': searchLastNotifiedStep,
  };

  factory RideRequest.fromJson(Map<String, dynamic> json) {
    final createdAtMs = (json['createdAtMs'] as num?)?.toInt();
    final createdAt = createdAtMs == null
        ? DateTime.now()
        : DateTime.fromMillisecondsSinceEpoch(createdAtMs);

    // Back-compat: older builds stored pickup as a nested MapLocation.
    final pickupRaw = json['pickup'];
    final pickupLocation = pickupRaw is Map
        ? MapLocation.fromJson(pickupRaw.cast<String, dynamic>())
        : null;

    final pickupLat =
        (json['pickupLat'] as num?)?.toDouble() ??
        pickupLocation?.latitude ??
        0;
    final pickupLng =
        (json['pickupLng'] as num?)?.toDouble() ??
        pickupLocation?.longitude ??
        0;
    final pickupId = (json['pickupId'] as String?)?.trim();
    final pickupName = (json['pickupName'] ?? '').toString().trim();
    final pickupNameResolved = pickupName.isEmpty
        ? (pickupLocation?.name ?? 'Pickup')
        : pickupName;

    final destinationId = (json['destinationId'] as String?)?.trim();
    final destLat = (json['destLat'] as num?)?.toDouble() ?? 0;
    final destLng = (json['destLng'] as num?)?.toDouble() ?? 0;
    final destinationName = (json['destinationName'] ?? '').toString().trim();

    final statusRaw = (json['status'] ?? '').toString().trim().toLowerCase();
    const activeStatuses = {
      statusWaitingForMatch,
      statusScheduledConfirmed,
      statusScheduledDispatching,
      statusWaiting,
      statusAccepted,
      statusArriving,
      statusPickedUp,
      statusInProgress,
      statusCompleted,
      statusCancelled,
      statusMissed,
    };
    final status = activeStatuses.contains(statusRaw)
        ? statusRaw
        : switch (statusRaw) {
            // Back-compat for older request statuses.
            'queued' || 'pending' => statusWaiting,
            'assigned' => statusAccepted,
            _ => statusWaiting,
          };

    final synced =
        (json['synced'] as bool?) ??
        // Back-compat: queued requests were offline and not synced.
        (statusRaw.isNotEmpty && statusRaw != 'queued');

    final statusSynced = (json['statusSynced'] as bool?) ?? true;
    final studentName = (json['studentName'] as String?)?.trim();
    final studentPhone = (json['studentPhone'] as String?)?.trim();
    final driverId = (json['driverId'] as String?)?.trim();
    final driverName = (json['driverName'] as String?)?.trim();
    final driverPhone = (json['driverPhone'] as String?)?.trim();
    final vehicleInfo = (json['vehicleInfo'] as String?)?.trim();
    final scheduledTimeLabel = (json['scheduledTimeLabel'] as String?)?.trim();
    final matchingStatus = (json['matchingStatus'] as String?)?.trim();
    final studentStatusDetail = _normalizeStudentStatusDetail(
      (json['studentStatusDetail'] as String?)?.trim(),
    );
    final scheduleTypeRaw = (json['scheduleType'] ?? '').toString().trim();
    final scheduleType = scheduleTypeRaw == scheduleTypeScheduled
        ? scheduleTypeScheduled
        : scheduleTypeOnDemand;
    final scheduledDate = (json['scheduledDate'] as String?)?.trim();
    final scheduledDepartureAt = (json['scheduledDepartureAt'] as num?)
        ?.toInt();
    final latestArrivalAt = (json['latestArrivalAt'] as num?)?.toInt();
    final dispatchAt = (json['dispatchAt'] as num?)?.toInt();
    final scheduleGroupKey = (json['scheduleGroupKey'] as String?)?.trim();
    final rideTypeRaw = (json['rideType'] ?? '').toString().trim();
    final rideType = rideTypeRaw == rideTypeShared
        ? rideTypeShared
        : rideTypePrivate;
    final seatCount = (json['seatCount'] as num?)?.toInt() ?? 1;
    final seatCapacity = (json['seatCapacity'] as num?)?.toInt() ?? 1;
    final passengerCount = (json['passengerCount'] as num?)?.toInt() ?? 1;

    final driverToPickupMeters = (json['driverToPickupMeters'] as num?)
        ?.toDouble();
    final pickupToDestinationMeters =
        (json['pickupToDestinationMeters'] as num?)?.toDouble();
    final totalMeters = (json['totalMeters'] as num?)?.toDouble();
    final routeBaseFareNaira = (json['routeBaseFareNaira'] as num?)?.toInt();
    final driverPickupSurchargeNaira =
        (json['driverPickupSurchargeNaira'] as num?)?.toInt();
    final fareNaira = (json['fareNaira'] as num?)?.toInt();
    final fareMessage = (json['fareMessage'] as String?)?.trim();
    final fareCalculatedAtMs = (json['fareCalculatedAtMs'] as num?)?.toInt();
    final graceWindowEndsAtMs =
        ((json['graceWindowEndsAtMs'] ?? json['graceWindowEndsAt']) as num?)
            ?.toInt();
    final canCancel = _asNullableBool(json['canCancel']);
    final canChangeTime = _asNullableBool(json['canChangeTime']);
    final canKeepWaiting = _asNullableBool(json['canKeepWaiting']);
    final keepWaitingUntilMs =
        ((json['keepWaitingUntilMs'] ?? json['keepWaitingUntil']) as num?)
            ?.toInt();
    final driverAssignmentFailureStartedAtMs =
        ((json['driverAssignmentFailureStartedAtMs'] ??
                    json['driverAssignmentFailureStartedAt'])
                as num?)
            ?.toInt();
    final canRequestPrivateRide = _asNullableBool(
      json['canRequestPrivateRide'],
    );
    final suggestedAlternativesRaw = json['suggestedAlternatives'];
    final suggestedAlternatives = suggestedAlternativesRaw is List
        ? suggestedAlternativesRaw
              .map(ScheduledBatchAlternative.fromJson)
              .whereType<ScheduledBatchAlternative>()
              .toList(growable: false)
        : const <ScheduledBatchAlternative>[];
    final paymentStatus = (json['paymentStatus'] as String?)?.trim();
    final payableAmountNaira = (json['payableAmountNaira'] as num?)?.toInt();
    final stateVersion =
        ((json['stateVersion'] ?? json['rideStateVersion']) as num?)?.toInt();
    final remoteUpdatedAtMs =
        ((json['remoteUpdatedAtMs'] ?? json['updatedAt']) as num?)?.toInt();
    final searchNotifiedDriversCount =
        (json['searchNotifiedDriversCount'] as num?)?.toInt();
    final searchCurrentStep = (json['searchCurrentStep'] as num?)?.toInt();
    final searchMaxStep = (json['searchMaxStep'] as num?)?.toInt();
    final searchRadiusMeters = (json['searchRadiusMeters'] as num?)?.toDouble();
    final searchMaxRadiusMeters = (json['searchMaxRadiusMeters'] as num?)
        ?.toDouble();
    final searchLastNotifiedAtMs = (json['searchLastNotifiedAtMs'] as num?)
        ?.toInt();
    final searchLastNotifiedStep = (json['searchLastNotifiedStep'] as num?)
        ?.toInt();

    return RideRequest(
      id: (json['id'] ?? '').toString(),
      pickupId: pickupId == null || pickupId.isEmpty ? null : pickupId,
      pickupLat: pickupLat,
      pickupLng: pickupLng,
      destinationId: destinationId == null || destinationId.isEmpty
          ? null
          : destinationId,
      destLat: destLat,
      destLng: destLng,
      pickupName: pickupNameResolved,
      destinationName: destinationName,
      createdAt: createdAt,
      status: status,
      synced: synced,
      statusSynced: statusSynced,
      studentName: studentName == null || studentName.isEmpty
          ? null
          : studentName,
      studentPhone: studentPhone == null || studentPhone.isEmpty
          ? null
          : studentPhone,
      driverId: driverId == null || driverId.isEmpty ? null : driverId,
      driverName: driverName == null || driverName.isEmpty ? null : driverName,
      driverPhone: driverPhone == null || driverPhone.isEmpty
          ? null
          : driverPhone,
      vehicleInfo: vehicleInfo == null || vehicleInfo.isEmpty
          ? null
          : vehicleInfo,
      scheduledTimeLabel:
          scheduledTimeLabel == null || scheduledTimeLabel.isEmpty
          ? null
          : scheduledTimeLabel,
      matchingStatus: matchingStatus == null || matchingStatus.isEmpty
          ? null
          : matchingStatus,
      studentStatusDetail: studentStatusDetail,
      scheduleType: scheduleType,
      scheduledDate: scheduledDate == null || scheduledDate.isEmpty
          ? null
          : scheduledDate,
      scheduledDepartureAt: scheduledDepartureAt,
      latestArrivalAt: latestArrivalAt,
      dispatchAt: dispatchAt,
      scheduleGroupKey: scheduleGroupKey == null || scheduleGroupKey.isEmpty
          ? null
          : scheduleGroupKey,
      rideType: rideType,
      seatCount: seatCount,
      seatCapacity: seatCapacity,
      passengerCount: passengerCount,
      driverToPickupMeters: driverToPickupMeters,
      pickupToDestinationMeters: pickupToDestinationMeters,
      totalMeters: totalMeters,
      routeBaseFareNaira: routeBaseFareNaira,
      driverPickupSurchargeNaira: driverPickupSurchargeNaira,
      fareNaira: fareNaira,
      fareMessage: fareMessage == null || fareMessage.isEmpty
          ? null
          : fareMessage,
      fareCalculatedAtMs: fareCalculatedAtMs,
      graceWindowEndsAtMs: graceWindowEndsAtMs,
      canCancel: canCancel,
      canChangeTime: canChangeTime,
      canKeepWaiting: canKeepWaiting,
      keepWaitingUntilMs: keepWaitingUntilMs,
      driverAssignmentFailureStartedAtMs: driverAssignmentFailureStartedAtMs,
      canRequestPrivateRide: canRequestPrivateRide,
      suggestedAlternatives: suggestedAlternatives,
      paymentStatus: paymentStatus == null || paymentStatus.isEmpty
          ? null
          : paymentStatus,
      payableAmountNaira: payableAmountNaira,
      stateVersion: stateVersion,
      remoteUpdatedAtMs: remoteUpdatedAtMs,
      searchNotifiedDriversCount: searchNotifiedDriversCount,
      searchCurrentStep: searchCurrentStep,
      searchMaxStep: searchMaxStep,
      searchRadiusMeters: searchRadiusMeters,
      searchMaxRadiusMeters: searchMaxRadiusMeters,
      searchLastNotifiedAtMs: searchLastNotifiedAtMs,
      searchLastNotifiedStep: searchLastNotifiedStep,
    );
  }

  static bool? _asNullableBool(Object? value) {
    if (value is bool) return value;
    if (value is num) return value != 0;
    final normalized = (value ?? '').toString().trim().toLowerCase();
    if (normalized == 'true') return true;
    if (normalized == 'false') return false;
    return null;
  }

  static String? _normalizeStudentStatusDetail(String? value) {
    final normalized = value?.trim().toLowerCase();
    return switch (normalized) {
      studentStatusSeatReserved ||
      studentStatusDriverAssignmentPending ||
      studentStatusAssigningDriver ||
      studentStatusDriverAssigned ||
      studentStatusPickupApproaching20m ||
      studentStatusPickupApproaching10m ||
      studentStatusGraceWindow ||
      studentStatusRideActive ||
      studentStatusRideCompleted ||
      studentStatusMatchingFailed ||
      studentStatusDriverAssignmentFailed ||
      studentStatusMissedRide ||
      studentStatusCancelled => normalized,
      _ => null,
    };
  }
}
