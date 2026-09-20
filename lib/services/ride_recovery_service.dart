import 'dart:async';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../features/auth/auth_service.dart';
import '../models/ride_offer.dart';
import '../models/ride_request.dart';
import '../models/ride_session.dart';
import '../screens/active_ride_screen.dart';
import '../screens/ride_matched_screen.dart';
import '../screens/scheduled_ride_status_screen.dart';
import '../screens/waiting_for_driver_screen.dart';
import '../state/app_controller.dart';
import 'ride_service.dart';
import 'ride_session_service.dart';
import 'ride_scheduling_runtime.dart';
import '../app/app_startup_coordinator.dart';
import 'student_ride_flow.dart';
import 'sync_service.dart';

class RideRecoveryService {
  bool _recovering = false;
  String? _startupKey;
  _RideRecoveryRequest? _pendingRecovery;
  Future<bool>? _activeRecoveryFuture;

  Future<bool> probeCurrentUser(
    BuildContext context, {
    String? preferredRideId,
    bool force = false,
  }) async {
    return _recover(
      context,
      preferredRideId: preferredRideId,
      force: force,
      navigate: false,
    );
  }

  Future<bool> recoverCurrentUser(
    BuildContext context, {
    String? preferredRideId,
    bool force = false,
    bool replaceCurrentRoute = true,
  }) async {
    return _recover(
      context,
      preferredRideId: preferredRideId,
      force: force,
      navigate: true,
      replaceCurrentRoute: replaceCurrentRoute,
    );
  }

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
    return probeCurrentUser(context);
  }

  Future<bool> recoverFromNotification(
    BuildContext context, {
    required String rideId,
  }) async {
    return recoverCurrentUser(
      context,
      preferredRideId: rideId,
      force: true,
      replaceCurrentRoute: true,
    );
  }

  void reset() {
    _startupKey = null;
  }

  Future<bool> _recover(
    BuildContext context, {
    String? preferredRideId,
    bool force = false,
    required bool navigate,
    bool replaceCurrentRoute = true,
  }) async {
    final request = _RideRecoveryRequest(
      preferredRideId: preferredRideId,
      force: force,
      navigate: navigate,
      replaceCurrentRoute: replaceCurrentRoute,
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
          navigate: next.navigate,
          replaceCurrentRoute: next.replaceCurrentRoute,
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
    required bool navigate,
    required bool replaceCurrentRoute,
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
      await context.read<RideSchedulingRuntime?>()?.ensureLocalReady();
      if (!context.mounted || auth?.currentUser?.uid != userId) return false;
      switch (controller.userType!) {
        case UserType.student:
          final recovered = await _resolveStudentRide(
            context,
            preferredRideId: preferredRideId,
          );
          if (recovered == null) return false;
          if (!context.mounted || auth?.currentUser?.uid != userId) {
            return false;
          }
          if (!navigate) return true;
          if (!context.mounted ||
              context.read<AppStartupCoordinator?>()?.paymentActive == true) {
            return false;
          }
          await _pushRecoveredStudentRide(
            navigator,
            recovered,
            replace: replaceCurrentRoute,
          );
          return true;
        case UserType.rider:
          final recovered = await _resolveRiderRide(
            context,
            preferredRideId: preferredRideId,
          );
          if (recovered == null) return false;
          if (!context.mounted || auth?.currentUser?.uid != userId) {
            return false;
          }
          if (!navigate) return true;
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
    if (current != null && current.priority > request.priority) return;
    _pendingRecovery = request;
  }

  Future<void> _pushRecoveredStudentRide(
    NavigatorState navigator,
    RideRequest request, {
    required bool replace,
  }) async {
    final route = _buildStudentRideRoute(request);
    if (replace) {
      await navigator.pushReplacement(route);
      return;
    }
    await navigator.push(route);
  }

  MaterialPageRoute<void> _buildStudentRideRoute(RideRequest request) {
    final surface = resolveStudentRideSurface(request);
    return MaterialPageRoute<void>(
      settings: RouteSettings(
        name: 'student-ride-surface:${surface.name}:${request.id}',
      ),
      builder: (_) => switch (surface) {
        StudentRideSurface.scheduledStatus => ScheduledRideStatusScreen(
          requestId: request.id,
        ),
        StudentRideSurface.waiting => WaitingForDriverScreen(
          requestId: request.id,
        ),
        StudentRideSurface.matched => RideMatchedScreen(requestId: request.id),
      },
    );
  }

  Future<RideRequest?> _resolveStudentRide(
    BuildContext context, {
    String? preferredRideId,
  }) async {
    final resolver = StudentRideRecoveryResolver(
      sessions: context.read<RideSessionService>(),
      sync: context.read<SyncService>(),
      rideService: context.read<RideService>(),
      online: context.read<AppController>().isOnline,
    );
    return resolver.resolve(preferredRideId: preferredRideId);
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

  bool _isRiderActiveStatus(String status) {
    final normalized = status.trim().toLowerCase();
    return normalized == RideRequest.statusAccepted ||
        normalized == RideRequest.statusPickedUp ||
        normalized == RideRequest.statusInProgress;
  }

  String? _normalize(String? value) {
    final trimmed = value?.trim();
    if (trimmed == null || trimmed.isEmpty) return null;
    return trimmed;
  }
}

@visibleForTesting
class StudentRideRecoveryResolver {
  StudentRideRecoveryResolver({
    required RideSessionService sessions,
    required SyncService sync,
    required RideService rideService,
    required bool online,
  }) : _sessions = sessions,
       _sync = sync,
       _rideService = rideService,
       _online = online;

  final RideSessionService _sessions;
  final SyncService _sync;
  final RideService _rideService;
  final bool _online;

  Future<RideRequest?> resolve({String? preferredRideId}) async {
    final session = _sessions.current;
    final requestedRideId = _normalize(preferredRideId);
    final sessionRideId =
        session != null && session.role == RideSessionRole.student
        ? _normalize(session.rideId)
        : null;
    final lookupRideId = requestedRideId ?? sessionRideId;
    final preserveExistingSession =
        requestedRideId != null &&
        sessionRideId != null &&
        requestedRideId != sessionRideId;
    var preserveSessionOnNullResult =
        lookupRideId != null || preserveExistingSession;

    RideRequest? request = await _loadCachedRide(lookupRideId);
    await _sync.syncPending();

    if (_online) {
      if (lookupRideId != null) {
        final knownRideResult = await _fetchKnownRide(lookupRideId);
        switch (knownRideResult.kind) {
          case _KnownRideFetchKind.success:
            request = await _sync.upsertRemoteRide(knownRideResult.snapshot!);
            break;
          case _KnownRideFetchKind.definitiveMiss:
            final shouldClearCurrentSession =
                sessionRideId != null && sessionRideId == lookupRideId;
            if (shouldClearCurrentSession) {
              await _sessions.clear();
              preserveSessionOnNullResult = false;
            }
            if (requestedRideId != null) {
              return null;
            }
            final fallbackSnapshot = await _tryFetchCurrentStudentRide();
            request = fallbackSnapshot == null
                ? null
                : await _sync.upsertRemoteRide(fallbackSnapshot);
            if (request == null) {
              preserveSessionOnNullResult = false;
            }
            break;
          case _KnownRideFetchKind.transientFailure:
            break;
        }
      } else {
        final fallbackSnapshot = await _tryFetchCurrentStudentRide();
        request = fallbackSnapshot == null
            ? null
            : await _sync.upsertRemoteRide(fallbackSnapshot);
      }
    }

    if (request == null) {
      if (!preserveSessionOnNullResult) {
        await _sessions.clear();
      }
      return null;
    }

    if (!request.isScheduled && isStudentTerminalStatus(request.status)) {
      await _sessions.clear();
      return null;
    }

    await _persistStudentSession(request);
    return request;
  }

  Future<RideRequest?> _loadCachedRide(String? rideId) async {
    if (rideId == null) return null;
    await _sync.load(rideId);
    return _sync.cached(rideId) ?? await _sync.load(rideId);
  }

  Future<RideStatusSnapshot?> _tryFetchCurrentStudentRide() async {
    try {
      return await _rideService.fetchCurrentOrLatestScheduledRide();
    } catch (_) {
      return null;
    }
  }

  Future<_KnownRideFetchResult> _fetchKnownRide(String rideId) async {
    try {
      final snapshot = await _rideService.fetchRideStatus(rideId: rideId);
      return _KnownRideFetchResult.success(snapshot);
    } on RideServiceException catch (error) {
      if (_isDefinitiveKnownRideMiss(error.statusCode)) {
        return const _KnownRideFetchResult.definitiveMiss();
      }
      return const _KnownRideFetchResult.transientFailure();
    } on TimeoutException {
      return const _KnownRideFetchResult.transientFailure();
    } on SocketException {
      return const _KnownRideFetchResult.transientFailure();
    } on HttpException {
      return const _KnownRideFetchResult.transientFailure();
    } on FormatException {
      return const _KnownRideFetchResult.transientFailure();
    } catch (_) {
      return const _KnownRideFetchResult.transientFailure();
    }
  }

  Future<void> _persistStudentSession(RideRequest request) async {
    if (shouldUseScheduledRideStatusScreen(request)) {
      await _sessions.saveStudentScheduledStatus(
        request.id,
        status: request.status,
      );
      return;
    }
    if (isLegacyStudentWaitingStatus(request.status)) {
      await _sessions.saveStudentWaiting(request.id, status: request.status);
      return;
    }
    await _sessions.saveStudentMatched(request.id, status: request.status);
  }

  static bool _isDefinitiveKnownRideMiss(int? statusCode) {
    return statusCode == 401 || statusCode == 403 || statusCode == 404;
  }

  static String? _normalize(String? value) {
    final trimmed = value?.trim();
    if (trimmed == null || trimmed.isEmpty) return null;
    return trimmed;
  }
}

class _RideRecoveryRequest {
  const _RideRecoveryRequest({
    required this.preferredRideId,
    required this.force,
    required this.navigate,
    required this.replaceCurrentRoute,
  });

  final String? preferredRideId;
  final bool force;
  final bool navigate;
  final bool replaceCurrentRoute;

  int get priority => (force ? 2 : 0) + (navigate ? 1 : 0);
}

enum _KnownRideFetchKind { success, definitiveMiss, transientFailure }

class _KnownRideFetchResult {
  const _KnownRideFetchResult._(this.kind, this.snapshot);

  const _KnownRideFetchResult.success(RideStatusSnapshot snapshot)
    : this._(_KnownRideFetchKind.success, snapshot);

  const _KnownRideFetchResult.definitiveMiss()
    : this._(_KnownRideFetchKind.definitiveMiss, null);

  const _KnownRideFetchResult.transientFailure()
    : this._(_KnownRideFetchKind.transientFailure, null);

  final _KnownRideFetchKind kind;
  final RideStatusSnapshot? snapshot;
}
