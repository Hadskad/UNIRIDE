import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../features/auth/auth_service.dart';
import '../models/ride_offer.dart';
import '../models/ride_request.dart';
import '../models/ride_session.dart';
import '../screens/active_ride_screen.dart';
import '../screens/ride_matched_screen.dart';
import '../screens/waiting_for_driver_screen.dart';
import '../state/app_controller.dart';
import 'ride_service.dart';
import 'ride_session_service.dart';
import 'sync_service.dart';

class RideRecoveryService {
  bool _recovering = false;
  String? _startupKey;
  _RideRecoveryRequest? _pendingRecovery;
  Future<bool>? _activeRecoveryFuture;

  Future<bool> recoverStartup(BuildContext context) async {
    final controller = context.read<AppController>();
    final auth = context.read<AuthService?>();
    final userId = auth?.currentUser?.uid;
    final userType = controller.userType;
    final profile = controller.profile;
    if (userId == null || userType == null || profile == null) return false;

    final key = '$userId|${userType.name}';
    if (_startupKey == key) return false;
    _startupKey = key;
    return _recover(context);
  }

  Future<bool> recoverFromNotification(
    BuildContext context, {
    required String rideId,
  }) async {
    return _recover(context, preferredRideId: rideId, force: true);
  }

  void reset() {
    _startupKey = null;
  }

  Future<bool> _recover(
    BuildContext context, {
    String? preferredRideId,
    bool force = false,
  }) async {
    final request = _RideRecoveryRequest(
      preferredRideId: preferredRideId,
      force: force,
    );
    if (_recovering) {
      _queuePendingRecovery(request);
      return await (_activeRecoveryFuture ?? Future<bool>.value(false));
    }

    final recovery = _drainRecoveries(context, request);
    _activeRecoveryFuture = recovery;
    return recovery;
  }

  Future<bool> _drainRecoveries(
    BuildContext context,
    _RideRecoveryRequest initial,
  ) async {
    _recovering = true;
    var next = initial;
    var recoveredAny = false;
    try {
      while (context.mounted) {
        final recovered = await _recoverOnce(
          context,
          preferredRideId: next.preferredRideId,
          force: next.force,
        );
        recoveredAny = recoveredAny || recovered;
        final pending = _pendingRecovery;
        if (pending == null) break;
        _pendingRecovery = null;
        next = pending;
      }
      return recoveredAny;
    } finally {
      _recovering = false;
      _activeRecoveryFuture = null;
    }
  }

  Future<bool> _recoverOnce(
    BuildContext context, {
    String? preferredRideId,
    bool force = false,
  }) async {
    final controller = context.read<AppController>();
    final auth = context.read<AuthService?>();
    final navigator = Navigator.of(context);
    final userId = auth?.currentUser?.uid;
    if (userId == null ||
        controller.userType == null ||
        controller.profile == null) {
      return false;
    }

    _recovering = true;
    try {
      switch (controller.userType!) {
        case UserType.student:
          final recovered = await _resolveStudentRide(
            context,
            preferredRideId: preferredRideId,
          );
          if (recovered == null) return false;
          if (!context.mounted) return false;
          final route = _isStudentWaitingStatus(recovered.status)
              ? MaterialPageRoute(
                  builder: (_) =>
                      WaitingForDriverScreen(requestId: recovered.id),
                )
              : MaterialPageRoute(
                  builder: (_) => RideMatchedScreen(requestId: recovered.id),
                );
          await navigator.push(route);
          return true;
        case UserType.rider:
          final recovered = await _resolveRiderRide(
            context,
            preferredRideId: preferredRideId,
          );
          if (recovered == null) return false;
          if (!context.mounted) return false;
          await navigator.push(
            MaterialPageRoute(
              builder: (_) => ActiveRideScreen(
                offer: recovered.offer,
                studentName: recovered.studentName,
                studentPhone: recovered.studentPhone,
                scheduledTimeLabel: recovered.scheduledTimeLabel,
                fareNaira: recovered.fareNaira,
                driverToPickupMeters: recovered.driverToPickupMeters,
                routeBaseFareNaira: recovered.routeBaseFareNaira,
                driverPickupSurchargeNaira:
                    recovered.driverPickupSurchargeNaira,
                fareMessage: recovered.fareMessage,
                passengers: recovered.passengers,
              ),
            ),
          );
          return true;
      }
    } finally {
      _recovering = false;
      if (force) {
        _startupKey = '$userId|${controller.userType!.name}';
      }
    }
  }

  void _queuePendingRecovery(_RideRecoveryRequest request) {
    final current = _pendingRecovery;
    if (current != null && current.force && !request.force) return;
    _pendingRecovery = request;
  }

  Future<RideRequest?> _resolveStudentRide(
    BuildContext context, {
    String? preferredRideId,
  }) async {
    final sessions = context.read<RideSessionService>();
    final sync = context.read<SyncService>();
    final rideService = context.read<RideService>();
    final online = context.read<AppController>().isOnline;
    final session = sessions.current;
    final requestedRideId = _normalize(preferredRideId);
    final sessionRideId =
        session != null && session.role == RideSessionRole.student
        ? session.rideId.trim()
        : null;
    final rideId = requestedRideId ?? sessionRideId;

    if (rideId != null && rideId.isNotEmpty) {
      await sync.load(rideId);
    }
    await sync.syncPending();

    RideRequest? request = rideId == null || rideId.isEmpty
        ? null
        : (sync.cached(rideId) ?? await sync.load(rideId));
    if (online) {
      final snapshot = await _tryFetchCurrentStudentRide(rideService);
      if (snapshot != null) {
        request = await sync.upsertRemoteRide(snapshot);
      } else if (request == null || request.synced) {
        await sessions.clear();
        return null;
      }
    }

    if (request == null) {
      await sessions.clear();
      return null;
    }

    if (_isTerminalStatus(request.status)) {
      await sessions.clear();
      return null;
    }

    if (_isStudentWaitingStatus(request.status)) {
      await sessions.saveStudentWaiting(request.id);
    } else {
      await sessions.saveStudentMatched(request.id);
    }
    return request;
  }

  Future<RiderActiveSessionData?> _resolveRiderRide(
    BuildContext context, {
    String? preferredRideId,
  }) async {
    final sessions = context.read<RideSessionService>();
    final rideService = context.read<RideService>();
    final online = context.read<AppController>().isOnline;
    final session = sessions.current;
    final existing = session?.role == RideSessionRole.rider
        ? session?.riderActiveData
        : null;
    RideStatusSnapshot? snapshot;

    if (online) {
      snapshot = await _tryFetchCurrentDriverRide(rideService);
      if (snapshot == null) {
        await sessions.clear();
        return null;
      }
    }

    if (snapshot != null && !_isRiderActiveStatus(snapshot.status)) {
      await sessions.clear();
      return null;
    }

    RiderActiveSessionData? resolved;
    if (snapshot != null) {
      resolved = _mergeRiderSnapshot(snapshot, existing);
      if (resolved != null) {
        await sessions.saveRiderActive(
          offer: resolved.offer,
          studentName: resolved.studentName,
          studentPhone: resolved.studentPhone,
          scheduledTimeLabel: resolved.scheduledTimeLabel,
          fareNaira: resolved.fareNaira,
          driverToPickupMeters: resolved.driverToPickupMeters,
          routeBaseFareNaira: resolved.routeBaseFareNaira,
          driverPickupSurchargeNaira: resolved.driverPickupSurchargeNaira,
          fareMessage: resolved.fareMessage,
          passengers: resolved.passengers,
          stateVersion: snapshot.stateVersion,
          remoteUpdatedAtMs: snapshot.updatedAt,
        );
      }
      return resolved;
    }

    if (existing == null) {
      await sessions.clear();
      return null;
    }
    return existing;
  }

  Future<RideStatusSnapshot?> _tryFetchCurrentStudentRide(
    RideService rideService,
  ) async {
    try {
      return await rideService.fetchCurrentRide();
    } catch (_) {
      return null;
    }
  }

  Future<RideStatusSnapshot?> _tryFetchCurrentDriverRide(
    RideService rideService,
  ) async {
    try {
      return await rideService.fetchCurrentDriverRide();
    } catch (_) {
      return null;
    }
  }

  RiderActiveSessionData? _mergeRiderSnapshot(
    RideStatusSnapshot snapshot,
    RiderActiveSessionData? existing,
  ) {
    final pickupName =
        _normalize(snapshot.pickupName) ?? existing?.offer.pickupName;
    final destinationName =
        _normalize(snapshot.destinationName) ?? existing?.offer.destinationName;
    final pickupLat = snapshot.pickupLat ?? existing?.offer.pickupLat;
    final pickupLng = snapshot.pickupLng ?? existing?.offer.pickupLng;
    final destLat = snapshot.destLat ?? existing?.offer.destLat;
    final destLng = snapshot.destLng ?? existing?.offer.destLng;

    if (pickupName == null ||
        destinationName == null ||
        pickupLat == null ||
        pickupLng == null ||
        destLat == null ||
        destLng == null) {
      return existing;
    }

    final offer = RideOffer(
      id: snapshot.rideId,
      pickupName: pickupName,
      pickupLat: pickupLat,
      pickupLng: pickupLng,
      destLat: destLat,
      destLng: destLng,
      destinationName: destinationName,
      scheduledTimeLabel:
          _normalize(snapshot.scheduledTimeLabel) ??
          existing?.offer.scheduledTimeLabel,
      scheduleType:
          _normalize(snapshot.scheduleType) ??
          existing?.offer.scheduleType ??
          RideRequest.scheduleTypeOnDemand,
      scheduledDate:
          _normalize(snapshot.scheduledDate) ?? existing?.offer.scheduledDate,
      scheduledDepartureAt:
          snapshot.scheduledDepartureAt ?? existing?.offer.scheduledDepartureAt,
      latestArrivalAt:
          snapshot.latestArrivalAt ?? existing?.offer.latestArrivalAt,
      dispatchAt: snapshot.dispatchAt ?? existing?.offer.dispatchAt,
      scheduleGroupKey:
          _normalize(snapshot.scheduleGroupKey) ??
          existing?.offer.scheduleGroupKey,
      rideType:
          _normalize(snapshot.rideType) ??
          existing?.offer.rideType ??
          'private',
      seatCount: snapshot.seatCount ?? existing?.offer.seatCount ?? 1,
      passengerCount:
          snapshot.passengerCount ?? existing?.offer.passengerCount ?? 1,
      seatCapacity: snapshot.seatCapacity ?? existing?.offer.seatCapacity ?? 1,
    );
    final pendingAcceptedFare =
        snapshot.status.trim().toLowerCase() == RideRequest.statusAccepted &&
        snapshot.fareCalculatedAt == null &&
        snapshot.fareNaira == null &&
        (snapshot.fareMessage == null || snapshot.fareMessage!.trim().isEmpty);

    return RiderActiveSessionData(
      offer: offer,
      studentName: _normalize(snapshot.studentName) ?? existing?.studentName,
      studentPhone: _normalize(snapshot.studentPhone) ?? existing?.studentPhone,
      scheduledTimeLabel:
          _normalize(snapshot.scheduledTimeLabel) ??
          existing?.scheduledTimeLabel,
      stateVersion: snapshot.stateVersion ?? existing?.stateVersion,
      remoteUpdatedAtMs: snapshot.updatedAt ?? existing?.remoteUpdatedAtMs,
      fareNaira: pendingAcceptedFare
          ? null
          : (snapshot.fareNaira ?? existing?.fareNaira),
      driverToPickupMeters: pendingAcceptedFare
          ? null
          : (snapshot.driverToPickupMeters ?? existing?.driverToPickupMeters),
      routeBaseFareNaira: pendingAcceptedFare
          ? null
          : (snapshot.routeBaseFareNaira ?? existing?.routeBaseFareNaira),
      driverPickupSurchargeNaira: pendingAcceptedFare
          ? null
          : (snapshot.driverPickupSurchargeNaira ??
                existing?.driverPickupSurchargeNaira),
      fareMessage: pendingAcceptedFare
          ? null
          : (_normalize(snapshot.fareMessage) ?? existing?.fareMessage),
      passengers: snapshot.passengers.isNotEmpty
          ? snapshot.passengers
          : (existing?.passengers ?? const []),
    );
  }

  bool _isTerminalStatus(String status) {
    final normalized = status.trim().toLowerCase();
    return normalized == RideRequest.statusCompleted ||
        normalized == RideRequest.statusCancelled;
  }

  bool _isRiderActiveStatus(String status) {
    final normalized = status.trim().toLowerCase();
    return normalized == RideRequest.statusAccepted ||
        normalized == RideRequest.statusPickedUp ||
        normalized == RideRequest.statusInProgress;
  }

  bool _isStudentWaitingStatus(String status) {
    final normalized = status.trim().toLowerCase();
    return normalized == RideRequest.statusWaiting ||
        normalized == RideRequest.statusWaitingForMatch ||
        normalized == RideRequest.statusScheduledConfirmed ||
        normalized == RideRequest.statusScheduledDispatching;
  }

  String? _normalize(String? value) {
    final trimmed = value?.trim();
    if (trimmed == null || trimmed.isEmpty) return null;
    return trimmed;
  }
}

class _RideRecoveryRequest {
  const _RideRecoveryRequest({
    required this.preferredRideId,
    required this.force,
  });

  final String? preferredRideId;
  final bool force;
}
