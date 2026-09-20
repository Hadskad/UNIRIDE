import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:math' as math;

import 'package:flutter/foundation.dart';
import 'package:path/path.dart' as p;
import 'package:sqflite/sqflite.dart';

import '../models/map_location.dart';
import '../models/ride_request.dart';
import '../models/scheduled_batch_alternative.dart';
import '../ui/user_facing_messages.dart';
import 'connectivity_service.dart';
import 'ride_state_ordering.dart';
import 'ride_service.dart';
import 'shared_route_busy_retry.dart';
import 'ride_config_service.dart';
import 'student_ride_polling_policy.dart';

@immutable
class RideCreateSeats {
  const RideCreateSeats({required this.seatCount, required this.seatCapacity});

  final int seatCount;
  final int seatCapacity;
}

RideCreateSeats resolveRideCreateSeats({
  required String rideType,
  required int seatCount,
  required int sharedRideSeatCapacity,
}) {
  final requestedSeats = seatCount < 1 ? 1 : seatCount;
  if (rideType != RideRequest.rideTypeShared) {
    return RideCreateSeats(seatCount: 1, seatCapacity: 1);
  }
  final capacity = sharedRideSeatCapacity < 1
      ? kDefaultSharedRideSeatCapacity
      : sharedRideSeatCapacity;
  return RideCreateSeats(
    seatCount: requestedSeats > capacity ? capacity : requestedSeats,
    seatCapacity: capacity,
  );
}

class SyncService extends ChangeNotifier {
  SyncService({
    required ConnectivityService connectivity,
    required RideService rideService,
    int Function()? sharedRideSeatCapacityProvider,
    SharedRouteBusyRetryPolicy sharedRouteBusyRetryPolicy =
        const SharedRouteBusyRetryPolicy(),
    Future<void> Function(Duration delay)? retryDelay,
    math.Random? retryRandom,
  }) : _connectivity = connectivity,
       _rideService = rideService,
       _sharedRideSeatCapacityProvider =
           sharedRideSeatCapacityProvider ??
           (() => kDefaultSharedRideSeatCapacity),
       _sharedRouteBusyRetryPolicy = sharedRouteBusyRetryPolicy,
       _retryDelay = retryDelay ?? Future<void>.delayed,
       _retryRandom = retryRandom ?? math.Random() {
    _connectivity.addListener(_onConnectivityChanged);
  }

  final ConnectivityService _connectivity;
  final RideService _rideService;
  final int Function() _sharedRideSeatCapacityProvider;
  final SharedRouteBusyRetryPolicy _sharedRouteBusyRetryPolicy;
  final Future<void> Function(Duration delay) _retryDelay;
  final math.Random _retryRandom;
  final _RideRequestsDb _db = _RideRequestsDb();
  final Map<String, RideRequest> _cache = {};
  final Map<String, DateTime> _rideFreshAt = {};
  final Map<String, _RideStatusObservation> _rideStatusObservedAt = {};

  bool _initialized = false;
  VoidCallback? onBackgroundWorkRequested;
  Future<void>? _initFuture;
  Future<void>? _activeSync;
  Timer? _pendingCreateRetryTimer;
  int _pendingNewRequests = 0;
  int _pendingStatusUpdates = 0;
  String? _lastSyncMessage;
  DateTime? _lastSyncMessageAt;

  int get pendingNewRequests => _pendingNewRequests;
  int get pendingStatusUpdates => _pendingStatusUpdates;
  String? get lastSyncMessage => _lastSyncMessage;
  DateTime? get lastSyncMessageAt => _lastSyncMessageAt;
  DateTime? lastRideRefreshAt(String requestId) => _rideFreshAt[requestId];

  bool wasRideRefreshedRecently(
    String requestId, {
    Duration window = StudentRidePollingPolicy.freshnessWindow,
  }) {
    final last = lastRideRefreshAt(requestId);
    if (last == null) return false;
    return DateTime.now().difference(last) < window;
  }

  DateTime rideStatusObservedSince(String requestId, RideRequest request) {
    final current = _rideStatusObservedAt[requestId];
    if (current != null && current.status == request.status) {
      return current.changedAt;
    }

    final fallback = StudentRidePollingPolicy.fallbackStatusChangedAt(
      request,
      DateTime.now(),
    );
    _rideStatusObservedAt[requestId] = _RideStatusObservation(
      status: request.status,
      changedAt: fallback,
    );
    return fallback;
  }

  Future<void> init() {
    final existing = _initFuture;
    if (existing != null) return existing;
    final future = _initImpl();
    _initFuture = future;
    return future.whenComplete(() {
      if (identical(_initFuture, future)) {
        _initFuture = null;
      }
    });
  }

  Future<void> _initImpl() async {
    if (_initialized) return;
    await _db.open();
    await _refreshPendingCounts();
    _initialized = true;
  }

  RideRequest? cached(String requestId) => _cache[requestId];

  Future<RideRequest?> load(String requestId) async {
    await init();
    final item = await _db.getById(requestId);
    if (item == null) return null;
    _cache[requestId] = item;
    _rememberRideState(item);
    await _refreshPendingCounts();
    notifyListeners();
    return item;
  }

  Future<RideRequest?> upsertRemoteRide(RideStatusSnapshot snapshot) async {
    await init();
    final rideId = snapshot.rideId.trim();
    if (rideId.isEmpty) return null;

    final existing = await _db.getById(rideId);
    if (existing != null &&
        !RideStateOrdering.shouldApply(
          currentStateVersion: existing.stateVersion,
          currentUpdatedAt: existing.remoteUpdatedAtMs,
          incomingStateVersion: snapshot.stateVersion,
          incomingUpdatedAt: snapshot.updatedAt,
        )) {
      _cache[rideId] = existing;
      _rememberRideState(existing);
      return existing;
    }

    final pendingAcceptedFare =
        snapshot.status.trim().toLowerCase() == RideRequest.statusAccepted &&
        snapshot.fareCalculatedAt == null &&
        snapshot.fareNaira == null &&
        (snapshot.fareMessage == null || snapshot.fareMessage!.trim().isEmpty);

    final createdAtMs = snapshot.createdAt;
    final createdAt = createdAtMs == null
        ? existing?.createdAt ?? DateTime.now()
        : DateTime.fromMillisecondsSinceEpoch(createdAtMs);
    final nextStudentStatusDetail = _resolveScheduledStudentStatusDetail(
      snapshot: snapshot,
      existing: existing,
    );
    final shouldClearDriverDetails = _shouldClearScheduledDriverDetails(
      nextStudentStatusDetail,
    );
    final nextSuggestedAlternatives =
        snapshot.suggestedAlternatives ??
        existing?.suggestedAlternatives ??
        const [];
    final nextCanCancel = _resolveScheduledCanCancel(
      snapshot: snapshot,
      existing: existing,
      studentStatusDetail: nextStudentStatusDetail,
    );
    final nextCanChangeTime = _resolveScheduledCanChangeTime(
      snapshot: snapshot,
      existing: existing,
      studentStatusDetail: nextStudentStatusDetail,
    );
    final nextCanKeepWaiting = _resolveScheduledCanKeepWaiting(
      snapshot: snapshot,
      existing: existing,
      studentStatusDetail: nextStudentStatusDetail,
    );
    final nextCanRequestPrivateRide = _resolveScheduledCanRequestPrivateRide(
      snapshot: snapshot,
      existing: existing,
      studentStatusDetail: nextStudentStatusDetail,
    );

    final next = RideRequest(
      id: rideId,
      pickupId: snapshot.pickupId ?? existing?.pickupId,
      pickupLat: snapshot.pickupLat ?? existing?.pickupLat ?? 0,
      pickupLng: snapshot.pickupLng ?? existing?.pickupLng ?? 0,
      destinationId: snapshot.destinationId ?? existing?.destinationId,
      destLat: snapshot.destLat ?? existing?.destLat ?? 0,
      destLng: snapshot.destLng ?? existing?.destLng ?? 0,
      pickupName: snapshot.pickupName ?? existing?.pickupName ?? 'Pickup',
      destinationName:
          snapshot.destinationName ??
          existing?.destinationName ??
          'Destination',
      createdAt: createdAt,
      status: snapshot.status,
      synced: true,
      statusSynced: true,
      studentName: snapshot.studentName ?? existing?.studentName,
      studentPhone: snapshot.studentPhone ?? existing?.studentPhone,
      driverId: shouldClearDriverDetails
          ? null
          : (snapshot.driverId ?? existing?.driverId),
      driverName: shouldClearDriverDetails
          ? null
          : (snapshot.driverName ?? existing?.driverName),
      driverPhone: shouldClearDriverDetails
          ? null
          : (snapshot.driverPhone ?? existing?.driverPhone),
      vehicleInfo: shouldClearDriverDetails
          ? null
          : (snapshot.vehicleInfo ?? existing?.vehicleInfo),
      scheduledTimeLabel:
          snapshot.scheduledTimeLabel ?? existing?.scheduledTimeLabel,
      matchingStatus: snapshot.matchingStatus ?? existing?.matchingStatus,
      studentStatusDetail: nextStudentStatusDetail,
      scheduleType:
          snapshot.scheduleType ??
          existing?.scheduleType ??
          RideRequest.scheduleTypeOnDemand,
      scheduledDate: snapshot.scheduledDate ?? existing?.scheduledDate,
      scheduledDepartureAt:
          snapshot.scheduledDepartureAt ?? existing?.scheduledDepartureAt,
      latestArrivalAt: snapshot.latestArrivalAt ?? existing?.latestArrivalAt,
      dispatchAt: snapshot.dispatchAt ?? existing?.dispatchAt,
      scheduleGroupKey: snapshot.scheduleGroupKey ?? existing?.scheduleGroupKey,
      rideType:
          snapshot.rideType ??
          existing?.rideType ??
          RideRequest.rideTypePrivate,
      seatCount: snapshot.seatCount ?? existing?.seatCount ?? 1,
      seatCapacity: snapshot.seatCapacity ?? existing?.seatCapacity ?? 1,
      passengerCount: snapshot.passengerCount ?? existing?.passengerCount ?? 1,
      driverToPickupMeters: pendingAcceptedFare
          ? null
          : (snapshot.driverToPickupMeters ?? existing?.driverToPickupMeters),
      pickupToDestinationMeters: pendingAcceptedFare
          ? null
          : (snapshot.pickupToDestinationMeters ??
                existing?.pickupToDestinationMeters),
      totalMeters: pendingAcceptedFare
          ? null
          : (snapshot.totalMeters ?? existing?.totalMeters),
      routeBaseFareNaira: pendingAcceptedFare
          ? null
          : (snapshot.routeBaseFareNaira ?? existing?.routeBaseFareNaira),
      driverPickupSurchargeNaira: pendingAcceptedFare
          ? null
          : (snapshot.driverPickupSurchargeNaira ??
                existing?.driverPickupSurchargeNaira),
      fareNaira: pendingAcceptedFare
          ? null
          : (snapshot.fareNaira ?? existing?.fareNaira),
      fareMessage: pendingAcceptedFare
          ? null
          : (snapshot.fareMessage ?? existing?.fareMessage),
      fareCalculatedAtMs: pendingAcceptedFare
          ? null
          : (snapshot.fareCalculatedAt ?? existing?.fareCalculatedAtMs),
      graceWindowEndsAtMs:
          snapshot.graceWindowEndsAt ?? existing?.graceWindowEndsAtMs,
      canCancel: nextCanCancel,
      canChangeTime: nextCanChangeTime,
      canKeepWaiting: nextCanKeepWaiting,
      keepWaitingUntilMs:
          snapshot.keepWaitingUntil ?? existing?.keepWaitingUntilMs,
      driverAssignmentFailureStartedAtMs:
          snapshot.driverAssignmentFailureStartedAt ??
          existing?.driverAssignmentFailureStartedAtMs,
      canRequestPrivateRide: nextCanRequestPrivateRide,
      suggestedAlternatives: nextSuggestedAlternatives,
      paymentStatus: snapshot.paymentStatus ?? existing?.paymentStatus,
      payableAmountNaira:
          snapshot.payableAmountNaira ?? existing?.payableAmountNaira,
      stateVersion: snapshot.stateVersion ?? existing?.stateVersion,
      remoteUpdatedAtMs: snapshot.updatedAt ?? existing?.remoteUpdatedAtMs,
      searchNotifiedDriversCount:
          snapshot.searchNotifiedDriversCount ??
          existing?.searchNotifiedDriversCount,
      searchCurrentStep:
          snapshot.searchCurrentStep ?? existing?.searchCurrentStep,
      searchMaxStep: snapshot.searchMaxStep ?? existing?.searchMaxStep,
      searchRadiusMeters:
          snapshot.searchRadiusMeters ?? existing?.searchRadiusMeters,
      searchMaxRadiusMeters:
          snapshot.searchMaxRadiusMeters ?? existing?.searchMaxRadiusMeters,
      searchLastNotifiedAtMs:
          snapshot.searchLastNotifiedAt ?? existing?.searchLastNotifiedAtMs,
      searchLastNotifiedStep:
          snapshot.searchLastNotifiedStep ?? existing?.searchLastNotifiedStep,
    );

    await _db.upsert(next);
    _cache[rideId] = next;
    _rememberRideState(next, previous: existing, markFresh: true);
    _clearSyncMessage(notify: false);
    await _refreshPendingCounts();
    notifyListeners();
    return next;
  }

  Future<RideRequest> createRideRequest({
    required MapLocation pickup,
    required MapLocation destination,
    String? studentName,
    String? studentPhone,
    String? scheduledTimeLabel,
    String scheduleType = RideRequest.scheduleTypeOnDemand,
    String? scheduledDate,
    int? scheduledDepartureAt,
    int? latestArrivalAt,
    int? dispatchAt,
    String? scheduleGroupKey,
    String rideType = RideRequest.rideTypePrivate,
    int seatCount = 1,
  }) async {
    await init();
    final now = DateTime.now();
    final trimmedName = studentName?.trim();
    final trimmedPhone = studentPhone?.trim();
    final seats = resolveRideCreateSeats(
      rideType: rideType,
      seatCount: seatCount,
      sharedRideSeatCapacity: _sharedRideSeatCapacityProvider(),
    );
    final request = RideRequest(
      id: now.microsecondsSinceEpoch.toString(),
      pickupId: pickup.id,
      pickupLat: pickup.latitude,
      pickupLng: pickup.longitude,
      destinationId: destination.id,
      destLat: destination.latitude,
      destLng: destination.longitude,
      pickupName: pickup.name,
      destinationName: destination.name,
      createdAt: now,
      status: RideRequest.statusWaiting,
      synced: false,
      statusSynced: true,
      rideType: rideType,
      seatCount: seats.seatCount,
      seatCapacity: seats.seatCapacity,
      passengerCount: 1,
      studentName: trimmedName == null || trimmedName.isEmpty
          ? null
          : trimmedName,
      studentPhone: trimmedPhone == null || trimmedPhone.isEmpty
          ? null
          : trimmedPhone,
      scheduledTimeLabel: scheduledTimeLabel?.trim().isEmpty ?? true
          ? null
          : scheduledTimeLabel?.trim(),
      studentStatusDetail: scheduleType == RideRequest.scheduleTypeScheduled
          ? RideRequest.studentStatusSeatReserved
          : null,
      scheduleType: scheduleType,
      scheduledDate: scheduledDate?.trim().isEmpty ?? true
          ? null
          : scheduledDate?.trim(),
      scheduledDepartureAt: scheduledDepartureAt,
      latestArrivalAt: latestArrivalAt,
      dispatchAt: dispatchAt,
      canCancel: scheduleType == RideRequest.scheduleTypeScheduled
          ? true
          : null,
      scheduleGroupKey: scheduleGroupKey?.trim().isEmpty ?? true
          ? null
          : scheduleGroupKey?.trim(),
    );

    await _db.upsert(request);
    _cache[request.id] = request;
    _rememberRideState(request);
    await _refreshPendingCounts();
    notifyListeners();

    if (_connectivity.isOnline) {
      try {
        final snapshot = await _sendCreateRideRequest(request);
        final remote = await upsertRemoteRide(snapshot);
        if (snapshot.rideId != request.id) {
          await _db.deleteById(request.id);
          _cache.remove(request.id);
          _forgetRideState(request.id);
          await _refreshPendingCounts();
        }
        return remote ?? request.copyWith(synced: true);
      } on RideServiceException catch (e) {
        if (e.isSharedRouteBusy) {
          _setSyncMessage(UserFacingMessages.sharedRideMatchingBusy);
          _schedulePendingCreateRetry();
        } else if (e.isInvalidSharedSeatCount) {
          await _db.deleteById(request.id);
          _cache.remove(request.id);
          _forgetRideState(request.id);
          await _refreshPendingCounts();
          _setSyncMessage(e.message);
          rethrow;
        } else if (e.isScheduledBatchFull) {
          await _db.deleteById(request.id);
          _cache.remove(request.id);
          _forgetRideState(request.id);
          await _refreshPendingCounts();
          _setSyncMessage(e.message);
          rethrow;
        } else if (_shouldDiscardFailedCreate(request)) {
          await _db.deleteById(request.id);
          _cache.remove(request.id);
          _forgetRideState(request.id);
          await _refreshPendingCounts();
          _setSyncMessage(e.message);
          rethrow;
        } else {
          _setSyncMessage(e.message);
        }
      } catch (e) {
        if (_shouldDiscardFailedCreate(request) &&
            !_isRetryableCreateFailure(e)) {
          await _db.deleteById(request.id);
          _cache.remove(request.id);
          _forgetRideState(request.id);
          await _refreshPendingCounts();
          _setSyncMessage(UserFacingMessages.forNetworkException(e));
          rethrow;
        }
        if (_shouldRecoverScheduledCreate(request) &&
            _isRetryableCreateFailure(e)) {
          final recovered = await _recoverScheduledCreateAfterRetryableFailure(
            request,
          );
          if (recovered != null) return recovered;
          _schedulePendingCreateRetry();
        }
        _setSyncMessage(UserFacingMessages.forNetworkException(e));
      }
    }

    return request;
  }

  Future<void> setStatus({
    required String requestId,
    required String status,
  }) async {
    await init();
    final current = await _db.getById(requestId);
    if (current == null) return;
    final next = current.copyWith(status: status, statusSynced: false);
    await _db.upsert(next);
    _cache[requestId] = next;
    _rememberRideState(next, previous: current);
    await _refreshPendingCounts();
    notifyListeners();

    if (_connectivity.isOnline) {
      unawaited(syncPending());
    }
  }

  Future<void> syncPending() async {
    await init();
    if (!_connectivity.isOnline) return;
    final inFlight = _activeSync;
    if (inFlight != null) {
      await inFlight;
      return;
    }

    final future = _runSyncPending();
    _activeSync = future;
    try {
      await future;
    } finally {
      if (identical(_activeSync, future)) {
        _activeSync = null;
      }
    }
  }

  Future<void> _runSyncPending() async {
    final pending = await _db.unsynced();
    var changed = false;
    var hadFailure = false;
    for (final r in pending) {
      if (r.status == RideRequest.statusCancelled) continue;
      try {
        final snapshot = await _sendCreateRideRequest(r);
        final remote = await upsertRemoteRide(snapshot);
        if (snapshot.rideId != r.id) {
          await _db.deleteById(r.id);
          _cache.remove(r.id);
          _forgetRideState(r.id);
          changed = true;
          continue;
        }
        if (remote != null) {
          changed = true;
          continue;
        }
      } on RideServiceException catch (e) {
        if (e.isActiveRideExists) {
          await _db.deleteById(r.id);
          _cache.remove(r.id);
          _forgetRideState(r.id);
          if (e.existingRide != null) {
            await upsertRemoteRide(e.existingRide!);
          }
          _setSyncMessage(e.message);
          hadFailure = true;
          changed = true;
          continue;
        }
        if (e.isSharedRouteBusy) {
          _setSyncMessage(UserFacingMessages.sharedRideMatchingBusy);
          _schedulePendingCreateRetry();
          hadFailure = true;
          continue;
        }
        if (e.isInvalidSharedSeatCount) {
          await _db.deleteById(r.id);
          _cache.remove(r.id);
          _forgetRideState(r.id);
          _setSyncMessage(e.message);
          hadFailure = true;
          changed = true;
          continue;
        }
        if (e.isScheduledBatchFull || _shouldDiscardFailedCreate(r)) {
          await _db.deleteById(r.id);
          _cache.remove(r.id);
          _forgetRideState(r.id);
          _setSyncMessage(e.message);
          hadFailure = true;
          changed = true;
          continue;
        }
        _setSyncMessage(e.message);
        hadFailure = true;
        continue;
      } catch (e) {
        _setSyncMessage(UserFacingMessages.forNetworkException(e));
        if (_shouldRecoverScheduledCreate(r) && _isRetryableCreateFailure(e)) {
          final recovered = await _recoverScheduledCreateAfterRetryableFailure(
            r,
          );
          if (recovered != null) {
            if (recovered.id != r.id) {
              await _db.deleteById(r.id);
              _cache.remove(r.id);
              _forgetRideState(r.id);
            }
            changed = true;
            continue;
          }
          _schedulePendingCreateRetry();
        }
        if (_shouldDiscardFailedCreate(r) && !_isRetryableCreateFailure(e)) {
          await _db.deleteById(r.id);
          _cache.remove(r.id);
          _forgetRideState(r.id);
          hadFailure = true;
          changed = true;
          continue;
        }
        hadFailure = true;
        continue;
      }
      final updated = r.copyWith(synced: true);
      await _db.upsert(updated);
      _cache[r.id] = updated;
      _rememberRideState(updated, previous: r);
      changed = true;
    }

    final pendingStatus = await _db.pendingStatusUpdates();
    for (final r in pendingStatus) {
      if (!r.synced) continue;
      if (_shouldSkipGenericSharedCancelStatusSync(r)) {
        final updated = r.copyWith(statusSynced: true);
        await _db.upsert(updated);
        _cache[r.id] = updated;
        _rememberRideState(updated, previous: r);
        changed = true;
        continue;
      }
      try {
        await _rideService.updateRideStatus(rideId: r.id, status: r.status);
      } catch (e) {
        _setSyncMessage(UserFacingMessages.forNetworkException(e));
        hadFailure = true;
        continue;
      }
      final updated = r.copyWith(statusSynced: true);
      await _db.upsert(updated);
      _cache[r.id] = updated;
      _rememberRideState(updated, previous: r);
      changed = true;
    }

    if (changed && !hadFailure) {
      _clearSyncMessage(notify: false);
    }
    await _refreshPendingCounts();
    if (changed) notifyListeners();
  }

  bool _shouldSkipGenericSharedCancelStatusSync(RideRequest request) {
    return request.status == RideRequest.statusCancelled &&
        request.rideType == RideRequest.rideTypeShared &&
        request.scheduleType == RideRequest.scheduleTypeScheduled;
  }

  Future<RideStatusSnapshot> _sendCreateRideRequest(RideRequest request) async {
    return retrySharedRouteBusy(
      operation: () => _rideService.createRideRequest(request),
      policy: _sharedRouteBusyRetryPolicy,
      delay: _retryDelay,
      random: _retryRandom,
    );
  }

  bool _shouldDiscardFailedCreate(RideRequest request) {
    return request.rideType == RideRequest.rideTypeShared ||
        request.scheduleType == RideRequest.scheduleTypeScheduled;
  }

  bool _shouldRecoverScheduledCreate(RideRequest request) {
    return request.scheduleType == RideRequest.scheduleTypeScheduled;
  }

  bool _isRetryableCreateFailure(Object error) {
    return error is TimeoutException ||
        error is SocketException ||
        error is HttpException;
  }

  Future<RideRequest?> _recoverScheduledCreateAfterRetryableFailure(
    RideRequest request,
  ) async {
    final byId = await _tryRecoverScheduledCreateById(request);
    if (byId != null) return byId;

    final latest = await _tryFetchCurrentOrLatestScheduledRide();
    if (latest == null || !_matchesScheduledCreateRequest(request, latest)) {
      return null;
    }

    final recovered = await upsertRemoteRide(latest);
    if (recovered != null && recovered.id != request.id) {
      await _db.deleteById(request.id);
      _cache.remove(request.id);
      _forgetRideState(request.id);
      await _refreshPendingCounts();
    }
    return recovered;
  }

  Future<RideRequest?> _tryRecoverScheduledCreateById(
    RideRequest request,
  ) async {
    try {
      final snapshot = await _rideService.fetchRideStatus(rideId: request.id);
      if (!_matchesScheduledCreateRequest(request, snapshot)) return null;
      return upsertRemoteRide(snapshot);
    } on RideServiceException catch (e) {
      if (e.statusCode == 404) return null;
      return null;
    } catch (_) {
      return null;
    }
  }

  Future<RideStatusSnapshot?> _tryFetchCurrentOrLatestScheduledRide() async {
    try {
      return await _rideService.fetchCurrentOrLatestScheduledRide();
    } catch (_) {
      return null;
    }
  }

  bool _matchesScheduledCreateRequest(
    RideRequest request,
    RideStatusSnapshot snapshot,
  ) {
    if (snapshot.scheduleType != null &&
        snapshot.scheduleType != RideRequest.scheduleTypeScheduled) {
      return false;
    }
    if (request.scheduledDepartureAt != null &&
        snapshot.scheduledDepartureAt != null &&
        request.scheduledDepartureAt != snapshot.scheduledDepartureAt) {
      return false;
    }
    if (!_sameNonEmptyValue(request.scheduledDate, snapshot.scheduledDate)) {
      return false;
    }
    if (!_sameNonEmptyValue(
      request.scheduledTimeLabel,
      snapshot.scheduledTimeLabel,
    )) {
      return false;
    }
    if (!_sameNonEmptyValue(request.pickupId, snapshot.pickupId)) {
      return false;
    }
    if (!_sameNonEmptyValue(request.destinationId, snapshot.destinationId)) {
      return false;
    }
    if (snapshot.rideType != null && snapshot.rideType != request.rideType) {
      return false;
    }
    return true;
  }

  bool _sameNonEmptyValue(String? requestValue, String? snapshotValue) {
    final expected = requestValue?.trim();
    final actual = snapshotValue?.trim();
    if (expected == null ||
        expected.isEmpty ||
        actual == null ||
        actual.isEmpty) {
      return true;
    }
    return expected == actual;
  }

  void _schedulePendingCreateRetry() {
    if (!_connectivity.isOnline || _pendingCreateRetryTimer != null) return;
    final delay = _pendingCreateRetryDelay();
    _pendingCreateRetryTimer = Timer(delay, () {
      _pendingCreateRetryTimer = null;
      if (_connectivity.isOnline) {
        unawaited(syncPending());
      }
    });
  }

  Duration _pendingCreateRetryDelay() {
    final ranges = _sharedRouteBusyRetryPolicy.delayRanges;
    if (ranges.isEmpty) return const Duration(seconds: 5);
    return ranges.last.choose(_retryRandom);
  }

  void _cancelPendingCreateRetry() {
    _pendingCreateRetryTimer?.cancel();
    _pendingCreateRetryTimer = null;
  }

  Future<RideRequest?> pollStatus(String requestId) async {
    await init();
    if (!_connectivity.isOnline) {
      return _cache[requestId] ?? await load(requestId);
    }

    RideStatusSnapshot snapshot;
    try {
      snapshot = await _rideService.fetchRideStatus(rideId: requestId);
    } catch (e) {
      _setSyncMessage(UserFacingMessages.forNetworkException(e));
      return _cache[requestId] ?? await load(requestId);
    }

    _clearSyncMessage();

    final current = await _db.getById(requestId);
    if (current == null) return null;

    final next = _mergeSnapshot(current, snapshot);
    if (identical(next, current)) {
      _rememberRideState(current, markFresh: true);
      return current;
    }
    await _db.upsert(next);
    _cache[requestId] = next;
    _rememberRideState(next, previous: current, markFresh: true);
    await _refreshPendingCounts();
    notifyListeners();
    return next;
  }

  RideRequest _mergeSnapshot(RideRequest current, RideStatusSnapshot snapshot) {
    if (!RideStateOrdering.shouldApply(
      currentStateVersion: current.stateVersion,
      currentUpdatedAt: current.remoteUpdatedAtMs,
      incomingStateVersion: snapshot.stateVersion,
      incomingUpdatedAt: snapshot.updatedAt,
    )) {
      return current;
    }

    final studentName = snapshot.studentName?.trim();
    final studentPhone = snapshot.studentPhone?.trim();
    final driverId = snapshot.driverId?.trim();
    final driverName = snapshot.driverName?.trim();
    final driverPhone = snapshot.driverPhone?.trim();
    final vehicleInfo = snapshot.vehicleInfo?.trim();
    final scheduledTimeLabel = snapshot.scheduledTimeLabel?.trim();
    final matchingStatus = snapshot.matchingStatus?.trim();
    final studentStatusDetail = _resolveScheduledStudentStatusDetail(
      snapshot: snapshot,
      existing: current,
    );
    final shouldClearDriverDetails = _shouldClearScheduledDriverDetails(
      studentStatusDetail,
    );
    final scheduleType = snapshot.scheduleType?.trim();
    final scheduledDate = snapshot.scheduledDate?.trim();
    final scheduleGroupKey = snapshot.scheduleGroupKey?.trim();

    final shouldUpdateStatus =
        current.statusSynced || current.status == snapshot.status;

    final nextStatus = shouldUpdateStatus ? snapshot.status : current.status;
    final nextStatusSynced = shouldUpdateStatus ? true : current.statusSynced;

    final revertedToWaiting =
        shouldUpdateStatus && snapshot.status == RideRequest.statusWaiting;
    final pendingAcceptedFare =
        nextStatus == RideRequest.statusAccepted &&
        snapshot.fareCalculatedAt == null &&
        snapshot.fareNaira == null &&
        (snapshot.fareMessage == null || snapshot.fareMessage!.trim().isEmpty);

    final nextDriverId = shouldClearDriverDetails
        ? null
        : revertedToWaiting
        ? null
        : ((driverId == null || driverId.isEmpty)
              ? current.driverId
              : driverId);
    final nextDriverName = shouldClearDriverDetails
        ? null
        : revertedToWaiting
        ? null
        : ((driverName == null || driverName.isEmpty)
              ? current.driverName
              : driverName);
    final nextDriverPhone = shouldClearDriverDetails
        ? null
        : revertedToWaiting
        ? null
        : ((driverPhone == null || driverPhone.isEmpty)
              ? current.driverPhone
              : driverPhone);
    final nextVehicleInfo = shouldClearDriverDetails
        ? null
        : revertedToWaiting
        ? null
        : ((vehicleInfo == null || vehicleInfo.isEmpty)
              ? current.vehicleInfo
              : vehicleInfo);

    final nextStudentName = (studentName == null || studentName.isEmpty)
        ? current.studentName
        : studentName;
    final nextStudentPhone = (studentPhone == null || studentPhone.isEmpty)
        ? current.studentPhone
        : studentPhone;
    final nextScheduledTimeLabel =
        (scheduledTimeLabel == null || scheduledTimeLabel.isEmpty)
        ? current.scheduledTimeLabel
        : scheduledTimeLabel;
    final nextMatchingStatus =
        (matchingStatus == null || matchingStatus.isEmpty)
        ? current.matchingStatus
        : matchingStatus;
    final nextStudentStatusDetail =
        studentStatusDetail ?? current.studentStatusDetail;
    final nextScheduleType = scheduleType == RideRequest.scheduleTypeScheduled
        ? RideRequest.scheduleTypeScheduled
        : current.scheduleType;
    final nextScheduledDate = (scheduledDate == null || scheduledDate.isEmpty)
        ? current.scheduledDate
        : scheduledDate;
    final nextScheduledDepartureAt =
        snapshot.scheduledDepartureAt ?? current.scheduledDepartureAt;
    final nextLatestArrivalAt =
        snapshot.latestArrivalAt ?? current.latestArrivalAt;
    final nextDispatchAt = snapshot.dispatchAt ?? current.dispatchAt;
    final nextScheduleGroupKey =
        (scheduleGroupKey == null || scheduleGroupKey.isEmpty)
        ? current.scheduleGroupKey
        : scheduleGroupKey;
    final nextRideType = snapshot.rideType ?? current.rideType;
    final nextSeatCount = snapshot.seatCount ?? current.seatCount;
    final nextSeatCapacity = snapshot.seatCapacity ?? current.seatCapacity;
    final nextPassengerCount =
        snapshot.passengerCount ?? current.passengerCount;

    final clearFareFields = revertedToWaiting || pendingAcceptedFare;
    final nextDriverToPickupMeters = clearFareFields
        ? null
        : (snapshot.driverToPickupMeters ?? current.driverToPickupMeters);
    final nextPickupToDestinationMeters = clearFareFields
        ? null
        : (snapshot.pickupToDestinationMeters ??
              current.pickupToDestinationMeters);
    final nextTotalMeters = clearFareFields
        ? null
        : (snapshot.totalMeters ?? current.totalMeters);
    final nextRouteBaseFareNaira = clearFareFields
        ? null
        : (snapshot.routeBaseFareNaira ?? current.routeBaseFareNaira);
    final nextDriverPickupSurchargeNaira = clearFareFields
        ? null
        : (snapshot.driverPickupSurchargeNaira ??
              current.driverPickupSurchargeNaira);
    final nextFareNaira = clearFareFields
        ? null
        : (snapshot.fareNaira ?? current.fareNaira);
    final nextFareMessage = clearFareFields
        ? null
        : (snapshot.fareMessage ?? current.fareMessage);
    final nextFareCalculatedAtMs = clearFareFields
        ? null
        : (snapshot.fareCalculatedAt ?? current.fareCalculatedAtMs);
    final nextGraceWindowEndsAtMs =
        snapshot.graceWindowEndsAt ?? current.graceWindowEndsAtMs;
    final nextKeepWaitingUntilMs =
        snapshot.keepWaitingUntil ?? current.keepWaitingUntilMs;
    final nextDriverAssignmentFailureStartedAtMs =
        snapshot.driverAssignmentFailureStartedAt ??
        current.driverAssignmentFailureStartedAtMs;
    final nextCanCancel = _resolveScheduledCanCancel(
      snapshot: snapshot,
      existing: current,
      studentStatusDetail: nextStudentStatusDetail,
    );
    final nextCanChangeTime = _resolveScheduledCanChangeTime(
      snapshot: snapshot,
      existing: current,
      studentStatusDetail: nextStudentStatusDetail,
      dispatchAt: nextDispatchAt,
    );
    final nextCanKeepWaiting = _resolveScheduledCanKeepWaiting(
      snapshot: snapshot,
      existing: current,
      studentStatusDetail: nextStudentStatusDetail,
      keepWaitingUntil: nextKeepWaitingUntilMs,
      driverAssignmentFailureStartedAt: nextDriverAssignmentFailureStartedAtMs,
    );
    final nextCanRequestPrivateRide = _resolveScheduledCanRequestPrivateRide(
      snapshot: snapshot,
      existing: current,
      studentStatusDetail: nextStudentStatusDetail,
    );
    final nextSuggestedAlternatives =
        snapshot.suggestedAlternatives ?? current.suggestedAlternatives;
    final nextPaymentStatus = snapshot.paymentStatus ?? current.paymentStatus;
    final nextPayableAmountNaira =
        snapshot.payableAmountNaira ?? current.payableAmountNaira;
    final nextSearchNotifiedDriversCount =
        snapshot.searchNotifiedDriversCount ??
        current.searchNotifiedDriversCount;
    final nextSearchCurrentStep =
        snapshot.searchCurrentStep ?? current.searchCurrentStep;
    final nextSearchMaxStep = snapshot.searchMaxStep ?? current.searchMaxStep;
    final nextSearchRadiusMeters =
        snapshot.searchRadiusMeters ?? current.searchRadiusMeters;
    final nextSearchMaxRadiusMeters =
        snapshot.searchMaxRadiusMeters ?? current.searchMaxRadiusMeters;
    final nextSearchLastNotifiedAtMs =
        snapshot.searchLastNotifiedAt ?? current.searchLastNotifiedAtMs;
    final nextSearchLastNotifiedStep =
        snapshot.searchLastNotifiedStep ?? current.searchLastNotifiedStep;
    final nextStateVersion = snapshot.stateVersion ?? current.stateVersion;
    final nextRemoteUpdatedAtMs =
        snapshot.updatedAt ?? current.remoteUpdatedAtMs;

    final unchanged =
        current.status == nextStatus &&
        current.statusSynced == nextStatusSynced &&
        current.studentName == nextStudentName &&
        current.studentPhone == nextStudentPhone &&
        current.scheduledTimeLabel == nextScheduledTimeLabel &&
        current.matchingStatus == nextMatchingStatus &&
        current.studentStatusDetail == nextStudentStatusDetail &&
        current.scheduleType == nextScheduleType &&
        current.scheduledDate == nextScheduledDate &&
        current.scheduledDepartureAt == nextScheduledDepartureAt &&
        current.latestArrivalAt == nextLatestArrivalAt &&
        current.dispatchAt == nextDispatchAt &&
        current.scheduleGroupKey == nextScheduleGroupKey &&
        current.rideType == nextRideType &&
        current.seatCount == nextSeatCount &&
        current.seatCapacity == nextSeatCapacity &&
        current.passengerCount == nextPassengerCount &&
        current.driverId == nextDriverId &&
        current.driverName == nextDriverName &&
        current.driverPhone == nextDriverPhone &&
        current.vehicleInfo == nextVehicleInfo &&
        current.driverToPickupMeters == nextDriverToPickupMeters &&
        current.pickupToDestinationMeters == nextPickupToDestinationMeters &&
        current.totalMeters == nextTotalMeters &&
        current.routeBaseFareNaira == nextRouteBaseFareNaira &&
        current.driverPickupSurchargeNaira == nextDriverPickupSurchargeNaira &&
        current.fareNaira == nextFareNaira &&
        current.fareMessage == nextFareMessage &&
        current.fareCalculatedAtMs == nextFareCalculatedAtMs &&
        current.graceWindowEndsAtMs == nextGraceWindowEndsAtMs &&
        current.canCancel == nextCanCancel &&
        current.canChangeTime == nextCanChangeTime &&
        current.canKeepWaiting == nextCanKeepWaiting &&
        current.keepWaitingUntilMs == nextKeepWaitingUntilMs &&
        current.driverAssignmentFailureStartedAtMs ==
            nextDriverAssignmentFailureStartedAtMs &&
        current.canRequestPrivateRide == nextCanRequestPrivateRide &&
        _suggestedAlternativesEqual(
          current.suggestedAlternatives,
          nextSuggestedAlternatives,
        ) &&
        current.paymentStatus == nextPaymentStatus &&
        current.payableAmountNaira == nextPayableAmountNaira &&
        current.searchNotifiedDriversCount == nextSearchNotifiedDriversCount &&
        current.searchCurrentStep == nextSearchCurrentStep &&
        current.searchMaxStep == nextSearchMaxStep &&
        current.searchRadiusMeters == nextSearchRadiusMeters &&
        current.searchMaxRadiusMeters == nextSearchMaxRadiusMeters &&
        current.searchLastNotifiedAtMs == nextSearchLastNotifiedAtMs &&
        current.searchLastNotifiedStep == nextSearchLastNotifiedStep &&
        current.stateVersion == nextStateVersion &&
        current.remoteUpdatedAtMs == nextRemoteUpdatedAtMs;

    if (unchanged) return current;

    return current.copyWith(
      status: shouldUpdateStatus ? snapshot.status : current.status,
      statusSynced: shouldUpdateStatus ? true : current.statusSynced,
      studentName: nextStudentName,
      studentPhone: nextStudentPhone,
      scheduledTimeLabel: nextScheduledTimeLabel,
      matchingStatus: nextMatchingStatus,
      studentStatusDetail: nextStudentStatusDetail,
      scheduleType: nextScheduleType,
      scheduledDate: nextScheduledDate,
      scheduledDepartureAt: nextScheduledDepartureAt,
      latestArrivalAt: nextLatestArrivalAt,
      dispatchAt: nextDispatchAt,
      scheduleGroupKey: nextScheduleGroupKey,
      rideType: nextRideType,
      seatCount: nextSeatCount,
      seatCapacity: nextSeatCapacity,
      passengerCount: nextPassengerCount,
      driverId: nextDriverId,
      driverName: nextDriverName,
      driverPhone: nextDriverPhone,
      vehicleInfo: nextVehicleInfo,
      driverToPickupMeters: nextDriverToPickupMeters,
      pickupToDestinationMeters: nextPickupToDestinationMeters,
      totalMeters: nextTotalMeters,
      routeBaseFareNaira: nextRouteBaseFareNaira,
      driverPickupSurchargeNaira: nextDriverPickupSurchargeNaira,
      fareNaira: nextFareNaira,
      fareMessage: nextFareMessage,
      fareCalculatedAtMs: nextFareCalculatedAtMs,
      graceWindowEndsAtMs: nextGraceWindowEndsAtMs,
      canCancel: nextCanCancel,
      canChangeTime: nextCanChangeTime,
      canKeepWaiting: nextCanKeepWaiting,
      keepWaitingUntilMs: nextKeepWaitingUntilMs,
      driverAssignmentFailureStartedAtMs:
          nextDriverAssignmentFailureStartedAtMs,
      canRequestPrivateRide: nextCanRequestPrivateRide,
      suggestedAlternatives: nextSuggestedAlternatives,
      paymentStatus: nextPaymentStatus,
      payableAmountNaira: nextPayableAmountNaira,
      stateVersion: nextStateVersion,
      remoteUpdatedAtMs: nextRemoteUpdatedAtMs,
      searchNotifiedDriversCount: nextSearchNotifiedDriversCount,
      searchCurrentStep: nextSearchCurrentStep,
      searchMaxStep: nextSearchMaxStep,
      searchRadiusMeters: nextSearchRadiusMeters,
      searchMaxRadiusMeters: nextSearchMaxRadiusMeters,
      searchLastNotifiedAtMs: nextSearchLastNotifiedAtMs,
      searchLastNotifiedStep: nextSearchLastNotifiedStep,
    );
  }

  String? _resolveScheduledStudentStatusDetail({
    required RideStatusSnapshot snapshot,
    RideRequest? existing,
  }) {
    final status = _snapshotStatus(snapshot, existing);
    final explicit = snapshot.studentStatusDetail?.trim().toLowerCase();
    if (_isScheduledStudentStatusDetailCompatible(status, explicit)) {
      return explicit;
    }

    final scheduleType = snapshot.scheduleType ?? existing?.scheduleType;
    final isScheduled = scheduleType == RideRequest.scheduleTypeScheduled;
    if (!isScheduled) {
      return existing?.studentStatusDetail;
    }

    final matchingStatus = snapshot.matchingStatus?.trim().toLowerCase();
    final derivedFromMatching = switch (matchingStatus) {
      RideRequest.statusWaitingForMatch =>
        RideRequest.studentStatusSeatReserved,
      RideRequest.statusScheduledConfirmed =>
        RideRequest.studentStatusDriverAssignmentPending,
      RideRequest.statusScheduledDispatching ||
      RideRequest.statusWaiting => RideRequest.studentStatusAssigningDriver,
      _ => null,
    };
    if (derivedFromMatching != null) {
      return derivedFromMatching;
    }

    return switch (status) {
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
      _ => existing?.studentStatusDetail,
    };
  }

  bool _isScheduledStudentStatusDetailCompatible(
    String status,
    String? detail,
  ) {
    if (detail == null || detail.isEmpty) return false;
    return switch (status) {
      RideRequest.statusWaitingForMatch =>
        detail == RideRequest.studentStatusSeatReserved ||
            detail == RideRequest.studentStatusMatchingFailed,
      RideRequest.statusScheduledConfirmed =>
        detail == RideRequest.studentStatusDriverAssignmentPending,
      RideRequest.statusScheduledDispatching || RideRequest.statusWaiting =>
        detail == RideRequest.studentStatusAssigningDriver ||
            detail == RideRequest.studentStatusDriverAssignmentFailed,
      RideRequest.statusAccepted || RideRequest.statusArriving =>
        detail == RideRequest.studentStatusDriverAssigned ||
            detail == RideRequest.studentStatusPickupApproaching20m ||
            detail == RideRequest.studentStatusPickupApproaching10m ||
            detail == RideRequest.studentStatusGraceWindow,
      RideRequest.statusPickedUp || RideRequest.statusInProgress =>
        detail == RideRequest.studentStatusRideActive,
      RideRequest.statusCompleted =>
        detail == RideRequest.studentStatusRideCompleted,
      RideRequest.statusCancelled =>
        detail == RideRequest.studentStatusCancelled,
      RideRequest.statusMissed => detail == RideRequest.studentStatusMissedRide,
      _ => false,
    };
  }

  bool? _resolveScheduledCanCancel({
    required RideStatusSnapshot snapshot,
    required RideRequest? existing,
    required String? studentStatusDetail,
  }) {
    if (snapshot.canCancel != null) return snapshot.canCancel;
    if (!_isScheduledSnapshot(snapshot, existing)) return existing?.canCancel;
    final status = _snapshotStatus(snapshot, existing);
    if (_isScheduledStartedOrTerminalStatus(status)) return false;
    if (_isScheduledCancelBlockingDetail(studentStatusDetail)) return false;
    return _isScheduledCancellableStatus(status);
  }

  bool? _resolveScheduledCanChangeTime({
    required RideStatusSnapshot snapshot,
    required RideRequest? existing,
    required String? studentStatusDetail,
    int? dispatchAt,
  }) {
    if (snapshot.canChangeTime != null) return snapshot.canChangeTime;
    if (!_isScheduledSnapshot(snapshot, existing)) {
      return existing?.canChangeTime;
    }
    final status = _snapshotStatus(snapshot, existing);
    if (_isScheduledFailureDetail(studentStatusDetail)) {
      return _isScheduledCancellableStatus(status);
    }
    final resolvedDispatchAt =
        dispatchAt ?? snapshot.dispatchAt ?? existing?.dispatchAt;
    if (resolvedDispatchAt == null) return false;
    return (status == RideRequest.statusWaitingForMatch ||
            status == RideRequest.statusScheduledConfirmed) &&
        DateTime.now().millisecondsSinceEpoch < resolvedDispatchAt;
  }

  bool? _resolveScheduledCanKeepWaiting({
    required RideStatusSnapshot snapshot,
    required RideRequest? existing,
    required String? studentStatusDetail,
    int? keepWaitingUntil,
    int? driverAssignmentFailureStartedAt,
  }) {
    if (snapshot.canKeepWaiting != null) return snapshot.canKeepWaiting;
    if (!_isScheduledSnapshot(snapshot, existing)) {
      return existing?.canKeepWaiting;
    }
    if (studentStatusDetail !=
        RideRequest.studentStatusDriverAssignmentFailed) {
      return false;
    }
    final status = _snapshotStatus(snapshot, existing);
    if (!_isScheduledCancellableStatus(status)) return false;
    final failureStartedAt =
        driverAssignmentFailureStartedAt ??
        snapshot.driverAssignmentFailureStartedAt ??
        existing?.driverAssignmentFailureStartedAtMs;
    final waitingUntil =
        keepWaitingUntil ??
        snapshot.keepWaitingUntil ??
        existing?.keepWaitingUntilMs;
    if (failureStartedAt == null || waitingUntil == null) return false;
    final now = DateTime.now().millisecondsSinceEpoch;
    return now >= failureStartedAt && now < waitingUntil;
  }

  bool? _resolveScheduledCanRequestPrivateRide({
    required RideStatusSnapshot snapshot,
    required RideRequest? existing,
    required String? studentStatusDetail,
  }) {
    if (snapshot.canRequestPrivateRide != null) {
      return snapshot.canRequestPrivateRide;
    }
    if (!_isScheduledSnapshot(snapshot, existing)) {
      return existing?.canRequestPrivateRide;
    }
    return _isScheduledCancellableStatus(_snapshotStatus(snapshot, existing)) &&
        _isScheduledFailureDetail(studentStatusDetail);
  }

  bool _isScheduledSnapshot(
    RideStatusSnapshot snapshot,
    RideRequest? existing,
  ) {
    return (snapshot.scheduleType ?? existing?.scheduleType) ==
        RideRequest.scheduleTypeScheduled;
  }

  String _snapshotStatus(RideStatusSnapshot snapshot, RideRequest? existing) {
    final status = snapshot.status.trim().toLowerCase();
    if (status.isNotEmpty) return status;
    return existing?.status.trim().toLowerCase() ?? '';
  }

  bool _isScheduledCancellableStatus(String status) {
    return status == RideRequest.statusWaitingForMatch ||
        status == RideRequest.statusScheduledConfirmed ||
        status == RideRequest.statusScheduledDispatching ||
        status == RideRequest.statusWaiting ||
        status == RideRequest.statusAccepted ||
        status == RideRequest.statusArriving;
  }

  bool _isScheduledStartedOrTerminalStatus(String status) {
    return status == RideRequest.statusPickedUp ||
        status == RideRequest.statusInProgress ||
        status == RideRequest.statusCompleted ||
        status == RideRequest.statusCancelled ||
        status == RideRequest.statusMissed;
  }

  bool _isScheduledCancelBlockingDetail(String? detail) {
    return detail == RideRequest.studentStatusGraceWindow ||
        detail == RideRequest.studentStatusRideActive ||
        detail == RideRequest.studentStatusRideCompleted ||
        detail == RideRequest.studentStatusCancelled ||
        detail == RideRequest.studentStatusMissedRide;
  }

  bool _isScheduledFailureDetail(String? detail) {
    return detail == RideRequest.studentStatusMatchingFailed ||
        detail == RideRequest.studentStatusDriverAssignmentFailed;
  }

  bool _shouldClearScheduledDriverDetails(String? studentStatusDetail) {
    return studentStatusDetail == RideRequest.studentStatusSeatReserved ||
        studentStatusDetail ==
            RideRequest.studentStatusDriverAssignmentPending ||
        studentStatusDetail == RideRequest.studentStatusAssigningDriver ||
        studentStatusDetail == RideRequest.studentStatusMatchingFailed ||
        studentStatusDetail == RideRequest.studentStatusDriverAssignmentFailed;
  }

  bool _suggestedAlternativesEqual(
    List<ScheduledBatchAlternative> left,
    List<ScheduledBatchAlternative> right,
  ) {
    if (identical(left, right)) return true;
    if (left.length != right.length) return false;
    return jsonEncode(left.map((item) => item.toJson()).toList()) ==
        jsonEncode(right.map((item) => item.toJson()).toList());
  }

  void _onConnectivityChanged() {
    if (_connectivity.isOnline) {
      onBackgroundWorkRequested?.call();
    } else {
      _cancelPendingCreateRetry();
      if (_pendingNewRequests > 0 || _pendingStatusUpdates > 0) {
        _setSyncMessage(UserFacingMessages.syncPending);
      }
    }
  }

  Future<void> _refreshPendingCounts() async {
    final nextNew = await _db.countUnsynced();
    final nextStatus = await _db.countPendingStatusUpdates();
    final changed =
        nextNew != _pendingNewRequests || nextStatus != _pendingStatusUpdates;
    _pendingNewRequests = nextNew;
    _pendingStatusUpdates = nextStatus;
    if (_pendingNewRequests == 0) {
      _cancelPendingCreateRetry();
    }
    if (changed) notifyListeners();
  }

  void _setSyncMessage(String message) {
    _lastSyncMessage = message;
    _lastSyncMessageAt = DateTime.now();
    notifyListeners();
  }

  void _clearSyncMessage({bool notify = true}) {
    if (_lastSyncMessage == null && _lastSyncMessageAt == null) return;
    _lastSyncMessage = null;
    _lastSyncMessageAt = null;
    if (notify) notifyListeners();
  }

  void _rememberRideState(
    RideRequest request, {
    RideRequest? previous,
    bool markFresh = false,
  }) {
    final now = DateTime.now();
    if (markFresh) {
      _rideFreshAt[request.id] = now;
    }

    final current = _rideStatusObservedAt[request.id];
    final changedAt = switch ((previous, current)) {
      (final previous?, _) when previous.status != request.status => now,
      (_, final current?) when current.status == request.status =>
        current.changedAt,
      _ => StudentRidePollingPolicy.fallbackStatusChangedAt(request, now),
    };

    _rideStatusObservedAt[request.id] = _RideStatusObservation(
      status: request.status,
      changedAt: changedAt,
    );
  }

  void _forgetRideState(String requestId) {
    _rideFreshAt.remove(requestId);
    _rideStatusObservedAt.remove(requestId);
  }

  @override
  void dispose() {
    _connectivity.removeListener(_onConnectivityChanged);
    _cancelPendingCreateRetry();
    unawaited(_db.close());
    super.dispose();
  }
}

class _RideStatusObservation {
  const _RideStatusObservation({required this.status, required this.changedAt});

  final String status;
  final DateTime changedAt;
}

class _RideRequestsDb {
  Database? _db;

  Future<void> open() async {
    if (_db != null) return;
    final dbRoot = await getDatabasesPath();
    final dbPath = p.join(dbRoot, 'uniride.db');
    _db = await openDatabase(
      dbPath,
      version: 13,
      onCreate: (db, _) async {
        await db.execute('''
          CREATE TABLE ride_requests (
            id TEXT PRIMARY KEY,
            pickupId TEXT,
            pickupLat REAL NOT NULL,
            pickupLng REAL NOT NULL,
            destinationId TEXT,
            destLat REAL NOT NULL,
            destLng REAL NOT NULL,
            pickupName TEXT NOT NULL,
            destinationName TEXT NOT NULL,
            createdAtMs INTEGER NOT NULL,
            status TEXT NOT NULL,
            synced INTEGER NOT NULL,
            statusSynced INTEGER NOT NULL,
            studentName TEXT,
            studentPhone TEXT,
            driverId TEXT,
            driverName TEXT,
            driverPhone TEXT,
            vehicleInfo TEXT,
            scheduledTimeLabel TEXT,
            matchingStatus TEXT,
            studentStatusDetail TEXT,
            scheduleType TEXT NOT NULL DEFAULT 'on_demand',
            scheduledDate TEXT,
            scheduledDepartureAt INTEGER,
            latestArrivalAt INTEGER,
            dispatchAt INTEGER,
            scheduleGroupKey TEXT,
            rideType TEXT NOT NULL DEFAULT 'private',
            seatCount INTEGER NOT NULL DEFAULT 1,
            seatCapacity INTEGER NOT NULL DEFAULT 1,
            passengerCount INTEGER NOT NULL DEFAULT 1,
            driverToPickupMeters REAL,
            pickupToDestinationMeters REAL,
            totalMeters REAL,
            routeBaseFareNaira INTEGER,
            driverPickupSurchargeNaira INTEGER,
            fareNaira INTEGER,
            fareMessage TEXT,
            fareCalculatedAtMs INTEGER,
            graceWindowEndsAtMs INTEGER,
            canCancel INTEGER,
            canChangeTime INTEGER,
            canKeepWaiting INTEGER,
            keepWaitingUntilMs INTEGER,
            driverAssignmentFailureStartedAtMs INTEGER,
            canRequestPrivateRide INTEGER,
            suggestedAlternativesJson TEXT,
            paymentStatus TEXT,
            payableAmountNaira INTEGER,
            searchNotifiedDriversCount INTEGER,
            searchCurrentStep INTEGER,
            searchMaxStep INTEGER,
            searchRadiusMeters REAL,
            searchMaxRadiusMeters REAL,
            searchLastNotifiedAtMs INTEGER,
            searchLastNotifiedStep INTEGER,
            stateVersion INTEGER,
            remoteUpdatedAtMs INTEGER
          )
        ''');
      },
      onUpgrade: (db, oldVersion, newVersion) async {
        if (oldVersion < 2) {
          await db.execute(
            'ALTER TABLE ride_requests ADD COLUMN statusSynced INTEGER NOT NULL DEFAULT 1',
          );
          await db.execute(
            'ALTER TABLE ride_requests ADD COLUMN driverId TEXT',
          );
          await db.execute(
            'ALTER TABLE ride_requests ADD COLUMN driverName TEXT',
          );
          await db.execute(
            'ALTER TABLE ride_requests ADD COLUMN driverPhone TEXT',
          );
          await db.execute(
            'ALTER TABLE ride_requests ADD COLUMN vehicleInfo TEXT',
          );
        }
        if (oldVersion < 3) {
          await db.execute(
            'ALTER TABLE ride_requests ADD COLUMN studentName TEXT',
          );
          await db.execute(
            'ALTER TABLE ride_requests ADD COLUMN studentPhone TEXT',
          );
        }
        if (oldVersion < 4) {
          await db.execute(
            'ALTER TABLE ride_requests ADD COLUMN driverToPickupMeters REAL',
          );
          await db.execute(
            'ALTER TABLE ride_requests ADD COLUMN pickupToDestinationMeters REAL',
          );
          await db.execute(
            'ALTER TABLE ride_requests ADD COLUMN totalMeters REAL',
          );
          await db.execute(
            'ALTER TABLE ride_requests ADD COLUMN fareNaira INTEGER',
          );
          await db.execute(
            'ALTER TABLE ride_requests ADD COLUMN fareCalculatedAtMs INTEGER',
          );
        }
        if (oldVersion < 5) {
          await db.execute(
            'ALTER TABLE ride_requests ADD COLUMN scheduledTimeLabel TEXT',
          );
        }
        if (oldVersion < 6) {
          await db.execute(
            'ALTER TABLE ride_requests ADD COLUMN pickupId TEXT',
          );
          await db.execute(
            'ALTER TABLE ride_requests ADD COLUMN destinationId TEXT',
          );
          await db.execute(
            'ALTER TABLE ride_requests ADD COLUMN routeBaseFareNaira INTEGER',
          );
          await db.execute(
            'ALTER TABLE ride_requests ADD COLUMN driverPickupSurchargeNaira INTEGER',
          );
          await db.execute(
            'ALTER TABLE ride_requests ADD COLUMN fareMessage TEXT',
          );
        }
        if (oldVersion < 7) {
          await db.execute(
            'ALTER TABLE ride_requests ADD COLUMN searchNotifiedDriversCount INTEGER',
          );
          await db.execute(
            'ALTER TABLE ride_requests ADD COLUMN searchCurrentStep INTEGER',
          );
          await db.execute(
            'ALTER TABLE ride_requests ADD COLUMN searchMaxStep INTEGER',
          );
          await db.execute(
            'ALTER TABLE ride_requests ADD COLUMN searchRadiusMeters REAL',
          );
          await db.execute(
            'ALTER TABLE ride_requests ADD COLUMN searchMaxRadiusMeters REAL',
          );
          await db.execute(
            'ALTER TABLE ride_requests ADD COLUMN searchLastNotifiedAtMs INTEGER',
          );
          await db.execute(
            'ALTER TABLE ride_requests ADD COLUMN searchLastNotifiedStep INTEGER',
          );
        }
        if (oldVersion < 8) {
          await db.execute(
            'ALTER TABLE ride_requests ADD COLUMN stateVersion INTEGER',
          );
          await db.execute(
            'ALTER TABLE ride_requests ADD COLUMN remoteUpdatedAtMs INTEGER',
          );
        }
        if (oldVersion < 9) {
          await db.execute(
            "ALTER TABLE ride_requests ADD COLUMN rideType TEXT NOT NULL DEFAULT 'private'",
          );
          await db.execute(
            'ALTER TABLE ride_requests ADD COLUMN seatCount INTEGER NOT NULL DEFAULT 1',
          );
          await db.execute(
            'ALTER TABLE ride_requests ADD COLUMN seatCapacity INTEGER NOT NULL DEFAULT 1',
          );
          await db.execute(
            'ALTER TABLE ride_requests ADD COLUMN passengerCount INTEGER NOT NULL DEFAULT 1',
          );
        }
        if (oldVersion < 10) {
          await db.execute(
            "ALTER TABLE ride_requests ADD COLUMN scheduleType TEXT NOT NULL DEFAULT 'on_demand'",
          );
          await db.execute(
            'ALTER TABLE ride_requests ADD COLUMN scheduledDate TEXT',
          );
          await db.execute(
            'ALTER TABLE ride_requests ADD COLUMN scheduledDepartureAt INTEGER',
          );
          await db.execute(
            'ALTER TABLE ride_requests ADD COLUMN latestArrivalAt INTEGER',
          );
          await db.execute(
            'ALTER TABLE ride_requests ADD COLUMN dispatchAt INTEGER',
          );
          await db.execute(
            'ALTER TABLE ride_requests ADD COLUMN scheduleGroupKey TEXT',
          );
        }
        if (oldVersion < 11) {
          await db.execute(
            'ALTER TABLE ride_requests ADD COLUMN matchingStatus TEXT',
          );
        }
        if (oldVersion < 12) {
          await db.execute(
            'ALTER TABLE ride_requests ADD COLUMN studentStatusDetail TEXT',
          );
          await db.execute(
            'ALTER TABLE ride_requests ADD COLUMN graceWindowEndsAtMs INTEGER',
          );
          await db.execute(
            'ALTER TABLE ride_requests ADD COLUMN canCancel INTEGER',
          );
          await db.execute(
            'ALTER TABLE ride_requests ADD COLUMN canChangeTime INTEGER',
          );
          await db.execute(
            'ALTER TABLE ride_requests ADD COLUMN canRequestPrivateRide INTEGER',
          );
          await db.execute(
            'ALTER TABLE ride_requests ADD COLUMN suggestedAlternativesJson TEXT',
          );
          await db.execute(
            'ALTER TABLE ride_requests ADD COLUMN paymentStatus TEXT',
          );
          await db.execute(
            'ALTER TABLE ride_requests ADD COLUMN payableAmountNaira INTEGER',
          );
        }
        if (oldVersion < 13) {
          await db.execute(
            'ALTER TABLE ride_requests ADD COLUMN canKeepWaiting INTEGER',
          );
          await db.execute(
            'ALTER TABLE ride_requests ADD COLUMN keepWaitingUntilMs INTEGER',
          );
          await db.execute(
            'ALTER TABLE ride_requests ADD COLUMN driverAssignmentFailureStartedAtMs INTEGER',
          );
        }
      },
    );
  }

  Future<void> close() async {
    final db = _db;
    _db = null;
    await db?.close();
  }

  Future<void> upsert(RideRequest request) async {
    final db = _requireDb();
    await db.insert(
      'ride_requests',
      _toRow(request),
      conflictAlgorithm: ConflictAlgorithm.replace,
    );
  }

  Future<RideRequest?> getById(String id) async {
    final db = _requireDb();
    final rows = await db.query(
      'ride_requests',
      where: 'id = ?',
      whereArgs: [id],
      limit: 1,
    );
    if (rows.isEmpty) return null;
    return _fromRow(rows.first);
  }

  Future<void> deleteById(String id) async {
    final db = _requireDb();
    await db.delete('ride_requests', where: 'id = ?', whereArgs: [id]);
  }

  Future<List<RideRequest>> unsynced() async {
    final db = _requireDb();
    final rows = await db.query(
      'ride_requests',
      where: 'synced = ?',
      whereArgs: [0],
      orderBy: 'createdAtMs DESC',
    );
    return rows.map(_fromRow).toList();
  }

  Future<List<RideRequest>> pendingStatusUpdates() async {
    final db = _requireDb();
    final rows = await db.query(
      'ride_requests',
      where: 'synced = ? AND statusSynced = ?',
      whereArgs: [1, 0],
      orderBy: 'createdAtMs DESC',
    );
    return rows.map(_fromRow).toList();
  }

  Future<int> countUnsynced() async {
    final db = _requireDb();
    final rows = await db.rawQuery(
      'SELECT COUNT(*) AS c FROM ride_requests WHERE synced = 0',
    );
    return Sqflite.firstIntValue(rows) ?? 0;
  }

  Future<int> countPendingStatusUpdates() async {
    final db = _requireDb();
    final rows = await db.rawQuery(
      'SELECT COUNT(*) AS c FROM ride_requests WHERE synced = 1 AND statusSynced = 0',
    );
    return Sqflite.firstIntValue(rows) ?? 0;
  }

  Database _requireDb() {
    final db = _db;
    if (db == null) {
      throw StateError(
        'Ride requests database not initialized. Call SyncService.init() first.',
      );
    }
    return db;
  }

  Map<String, Object?> _toRow(RideRequest r) => {
    'id': r.id,
    'pickupId': r.pickupId,
    'pickupLat': r.pickupLat,
    'pickupLng': r.pickupLng,
    'destinationId': r.destinationId,
    'destLat': r.destLat,
    'destLng': r.destLng,
    'pickupName': r.pickupName,
    'destinationName': r.destinationName,
    'createdAtMs': r.createdAt.millisecondsSinceEpoch,
    'status': r.status,
    'synced': r.synced ? 1 : 0,
    'statusSynced': r.statusSynced ? 1 : 0,
    'studentName': r.studentName,
    'studentPhone': r.studentPhone,
    'driverId': r.driverId,
    'driverName': r.driverName,
    'driverPhone': r.driverPhone,
    'vehicleInfo': r.vehicleInfo,
    'scheduledTimeLabel': r.scheduledTimeLabel,
    'matchingStatus': r.matchingStatus,
    'studentStatusDetail': r.studentStatusDetail,
    'scheduleType': r.scheduleType,
    'scheduledDate': r.scheduledDate,
    'scheduledDepartureAt': r.scheduledDepartureAt,
    'latestArrivalAt': r.latestArrivalAt,
    'dispatchAt': r.dispatchAt,
    'scheduleGroupKey': r.scheduleGroupKey,
    'rideType': r.rideType,
    'seatCount': r.seatCount,
    'seatCapacity': r.seatCapacity,
    'passengerCount': r.passengerCount,
    'driverToPickupMeters': r.driverToPickupMeters,
    'pickupToDestinationMeters': r.pickupToDestinationMeters,
    'totalMeters': r.totalMeters,
    'routeBaseFareNaira': r.routeBaseFareNaira,
    'driverPickupSurchargeNaira': r.driverPickupSurchargeNaira,
    'fareNaira': r.fareNaira,
    'fareMessage': r.fareMessage,
    'fareCalculatedAtMs': r.fareCalculatedAtMs,
    'graceWindowEndsAtMs': r.graceWindowEndsAtMs,
    'canCancel': _boolToSql(r.canCancel),
    'canChangeTime': _boolToSql(r.canChangeTime),
    'canKeepWaiting': _boolToSql(r.canKeepWaiting),
    'keepWaitingUntilMs': r.keepWaitingUntilMs,
    'driverAssignmentFailureStartedAtMs': r.driverAssignmentFailureStartedAtMs,
    'canRequestPrivateRide': _boolToSql(r.canRequestPrivateRide),
    'suggestedAlternativesJson': _encodeSuggestedAlternatives(
      r.suggestedAlternatives,
    ),
    'paymentStatus': r.paymentStatus,
    'payableAmountNaira': r.payableAmountNaira,
    'stateVersion': r.stateVersion,
    'remoteUpdatedAtMs': r.remoteUpdatedAtMs,
    'searchNotifiedDriversCount': r.searchNotifiedDriversCount,
    'searchCurrentStep': r.searchCurrentStep,
    'searchMaxStep': r.searchMaxStep,
    'searchRadiusMeters': r.searchRadiusMeters,
    'searchMaxRadiusMeters': r.searchMaxRadiusMeters,
    'searchLastNotifiedAtMs': r.searchLastNotifiedAtMs,
    'searchLastNotifiedStep': r.searchLastNotifiedStep,
  };

  RideRequest _fromRow(Map<String, Object?> row) {
    return RideRequest(
      id: (row['id'] ?? '').toString(),
      pickupId: (row['pickupId'] as String?)?.trim(),
      pickupLat: (row['pickupLat'] as num?)?.toDouble() ?? 0,
      pickupLng: (row['pickupLng'] as num?)?.toDouble() ?? 0,
      destinationId: (row['destinationId'] as String?)?.trim(),
      destLat: (row['destLat'] as num?)?.toDouble() ?? 0,
      destLng: (row['destLng'] as num?)?.toDouble() ?? 0,
      pickupName: (row['pickupName'] ?? '').toString(),
      destinationName: (row['destinationName'] ?? '').toString(),
      createdAt: DateTime.fromMillisecondsSinceEpoch(
        (row['createdAtMs'] as num?)?.toInt() ?? 0,
      ),
      status: (row['status'] ?? '').toString(),
      synced: (row['synced'] as num?)?.toInt() == 1,
      statusSynced: (row['statusSynced'] as num?)?.toInt() == 1,
      studentName: (row['studentName'] as String?)?.trim(),
      studentPhone: (row['studentPhone'] as String?)?.trim(),
      driverId: (row['driverId'] as String?)?.trim(),
      driverName: (row['driverName'] as String?)?.trim(),
      driverPhone: (row['driverPhone'] as String?)?.trim(),
      vehicleInfo: (row['vehicleInfo'] as String?)?.trim(),
      scheduledTimeLabel: (row['scheduledTimeLabel'] as String?)?.trim(),
      matchingStatus: (row['matchingStatus'] as String?)?.trim(),
      studentStatusDetail: (row['studentStatusDetail'] as String?)?.trim(),
      scheduleType:
          (row['scheduleType'] as String?)?.trim() ??
          RideRequest.scheduleTypeOnDemand,
      scheduledDate: (row['scheduledDate'] as String?)?.trim(),
      scheduledDepartureAt: (row['scheduledDepartureAt'] as num?)?.toInt(),
      latestArrivalAt: (row['latestArrivalAt'] as num?)?.toInt(),
      dispatchAt: (row['dispatchAt'] as num?)?.toInt(),
      scheduleGroupKey: (row['scheduleGroupKey'] as String?)?.trim(),
      rideType: (row['rideType'] ?? RideRequest.rideTypePrivate).toString(),
      seatCount: (row['seatCount'] as num?)?.toInt() ?? 1,
      seatCapacity: (row['seatCapacity'] as num?)?.toInt() ?? 1,
      passengerCount: (row['passengerCount'] as num?)?.toInt() ?? 1,
      driverToPickupMeters: (row['driverToPickupMeters'] as num?)?.toDouble(),
      pickupToDestinationMeters: (row['pickupToDestinationMeters'] as num?)
          ?.toDouble(),
      totalMeters: (row['totalMeters'] as num?)?.toDouble(),
      routeBaseFareNaira: (row['routeBaseFareNaira'] as num?)?.toInt(),
      driverPickupSurchargeNaira: (row['driverPickupSurchargeNaira'] as num?)
          ?.toInt(),
      fareNaira: (row['fareNaira'] as num?)?.toInt(),
      fareMessage: (row['fareMessage'] as String?)?.trim(),
      fareCalculatedAtMs: (row['fareCalculatedAtMs'] as num?)?.toInt(),
      graceWindowEndsAtMs: (row['graceWindowEndsAtMs'] as num?)?.toInt(),
      canCancel: _sqlToBool(row['canCancel']),
      canChangeTime: _sqlToBool(row['canChangeTime']),
      canKeepWaiting: _sqlToBool(row['canKeepWaiting']),
      keepWaitingUntilMs: (row['keepWaitingUntilMs'] as num?)?.toInt(),
      driverAssignmentFailureStartedAtMs:
          (row['driverAssignmentFailureStartedAtMs'] as num?)?.toInt(),
      canRequestPrivateRide: _sqlToBool(row['canRequestPrivateRide']),
      suggestedAlternatives: _decodeSuggestedAlternatives(
        row['suggestedAlternativesJson'],
      ),
      paymentStatus: (row['paymentStatus'] as String?)?.trim(),
      payableAmountNaira: (row['payableAmountNaira'] as num?)?.toInt(),
      stateVersion: (row['stateVersion'] as num?)?.toInt(),
      remoteUpdatedAtMs: (row['remoteUpdatedAtMs'] as num?)?.toInt(),
      searchNotifiedDriversCount: (row['searchNotifiedDriversCount'] as num?)
          ?.toInt(),
      searchCurrentStep: (row['searchCurrentStep'] as num?)?.toInt(),
      searchMaxStep: (row['searchMaxStep'] as num?)?.toInt(),
      searchRadiusMeters: (row['searchRadiusMeters'] as num?)?.toDouble(),
      searchMaxRadiusMeters: (row['searchMaxRadiusMeters'] as num?)?.toDouble(),
      searchLastNotifiedAtMs: (row['searchLastNotifiedAtMs'] as num?)?.toInt(),
      searchLastNotifiedStep: (row['searchLastNotifiedStep'] as num?)?.toInt(),
    );
  }

  static int? _boolToSql(bool? value) {
    if (value == null) return null;
    return value ? 1 : 0;
  }

  static bool? _sqlToBool(Object? value) {
    if (value is bool) return value;
    if (value is num) return value.toInt() != 0;
    return null;
  }

  static String? _encodeSuggestedAlternatives(
    List<ScheduledBatchAlternative> alternatives,
  ) {
    if (alternatives.isEmpty) return null;
    return jsonEncode(
      alternatives.map((alternative) => alternative.toJson()).toList(),
    );
  }

  static List<ScheduledBatchAlternative> _decodeSuggestedAlternatives(
    Object? raw,
  ) {
    final encoded = (raw ?? '').toString().trim();
    if (encoded.isEmpty) return const <ScheduledBatchAlternative>[];
    try {
      final decoded = jsonDecode(encoded);
      if (decoded is! List) {
        return const <ScheduledBatchAlternative>[];
      }
      return decoded
          .map(ScheduledBatchAlternative.fromJson)
          .whereType<ScheduledBatchAlternative>()
          .toList(growable: false);
    } catch (_) {
      return const <ScheduledBatchAlternative>[];
    }
  }
}
