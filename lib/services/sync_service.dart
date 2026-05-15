import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:path/path.dart' as p;
import 'package:sqflite/sqflite.dart';

import '../models/map_location.dart';
import '../models/ride_request.dart';
import '../ui/user_facing_messages.dart';
import 'connectivity_service.dart';
import 'ride_state_ordering.dart';
import 'ride_service.dart';
import 'student_ride_polling_policy.dart';

class SyncService extends ChangeNotifier {
  SyncService({
    required ConnectivityService connectivity,
    required RideService rideService,
  }) : _connectivity = connectivity,
       _rideService = rideService {
    _connectivity.addListener(_onConnectivityChanged);
  }

  final ConnectivityService _connectivity;
  final RideService _rideService;
  final _RideRequestsDb _db = _RideRequestsDb();
  final Map<String, RideRequest> _cache = {};
  final Map<String, DateTime> _rideFreshAt = {};
  final Map<String, _RideStatusObservation> _rideStatusObservedAt = {};

  bool _initialized = false;
  Future<void>? _activeSync;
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

  Future<void> init() async {
    if (_initialized) return;
    _initialized = true;
    await _db.open();
    await _refreshPendingCounts();
  }

  RideRequest? cached(String requestId) => _cache[requestId];

  Future<RideRequest?> load(String requestId) async {
    final item = await _db.getById(requestId);
    if (item == null) return null;
    _cache[requestId] = item;
    _rememberRideState(item);
    await _refreshPendingCounts();
    notifyListeners();
    return item;
  }

  Future<RideRequest?> upsertRemoteRide(RideStatusSnapshot snapshot) async {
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
      driverId: snapshot.driverId ?? existing?.driverId,
      driverName: snapshot.driverName ?? existing?.driverName,
      driverPhone: snapshot.driverPhone ?? existing?.driverPhone,
      vehicleInfo: snapshot.vehicleInfo ?? existing?.vehicleInfo,
      scheduledTimeLabel:
          snapshot.scheduledTimeLabel ?? existing?.scheduledTimeLabel,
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
  }) async {
    final now = DateTime.now();
    final trimmedName = studentName?.trim();
    final trimmedPhone = studentPhone?.trim();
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
      studentName: trimmedName == null || trimmedName.isEmpty
          ? null
          : trimmedName,
      studentPhone: trimmedPhone == null || trimmedPhone.isEmpty
          ? null
          : trimmedPhone,
      scheduledTimeLabel: scheduledTimeLabel?.trim().isEmpty ?? true
          ? null
          : scheduledTimeLabel?.trim(),
    );

    await _db.upsert(request);
    _cache[request.id] = request;
    _rememberRideState(request);
    await _refreshPendingCounts();
    notifyListeners();

    if (_connectivity.isOnline) {
      // Fire-and-forget; failure keeps it unsynced.
      unawaited(syncPending());
    }

    return request;
  }

  Future<void> setStatus({
    required String requestId,
    required String status,
  }) async {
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
        await _rideService.createRideRequest(r);
      } on RideServiceException catch (e) {
        if (e.isFreeRideLimitReached) {
          await _db.deleteById(r.id);
          _cache.remove(r.id);
          _forgetRideState(r.id);
          _setSyncMessage(e.message);
          hadFailure = true;
          changed = true;
          continue;
        }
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
        _setSyncMessage(e.message);
        hadFailure = true;
        continue;
      } catch (e) {
        _setSyncMessage(UserFacingMessages.forNetworkException(e));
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

  Future<RideRequest?> pollStatus(String requestId) async {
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

    final nextDriverId = revertedToWaiting
        ? null
        : ((driverId == null || driverId.isEmpty)
              ? current.driverId
              : driverId);
    final nextDriverName = revertedToWaiting
        ? null
        : ((driverName == null || driverName.isEmpty)
              ? current.driverName
              : driverName);
    final nextDriverPhone = revertedToWaiting
        ? null
        : ((driverPhone == null || driverPhone.isEmpty)
              ? current.driverPhone
              : driverPhone);
    final nextVehicleInfo = revertedToWaiting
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

  void _onConnectivityChanged() {
    if (_connectivity.isOnline) {
      unawaited(syncPending());
    } else {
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
      version: 8,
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
            driverToPickupMeters REAL,
            pickupToDestinationMeters REAL,
            totalMeters REAL,
            routeBaseFareNaira INTEGER,
            driverPickupSurchargeNaira INTEGER,
            fareNaira INTEGER,
            fareMessage TEXT,
            fareCalculatedAtMs INTEGER,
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
    'driverToPickupMeters': r.driverToPickupMeters,
    'pickupToDestinationMeters': r.pickupToDestinationMeters,
    'totalMeters': r.totalMeters,
    'routeBaseFareNaira': r.routeBaseFareNaira,
    'driverPickupSurchargeNaira': r.driverPickupSurchargeNaira,
    'fareNaira': r.fareNaira,
    'fareMessage': r.fareMessage,
    'fareCalculatedAtMs': r.fareCalculatedAtMs,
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
}
