import 'dart:async';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:uniride/models/ride_request.dart';
import 'package:uniride/services/connectivity_service.dart';
import 'package:uniride/services/local_storage.dart';
import 'package:uniride/services/ride_recovery_service.dart';
import 'package:uniride/services/ride_service.dart';
import 'package:uniride/services/ride_session_service.dart';
import 'package:uniride/services/sync_service.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  late RideSessionService sessions;
  late TestRideService rideService;
  late TestSyncService sync;

  setUp(() async {
    SharedPreferences.setMockInitialValues({});
    sessions = RideSessionService(storage: await LocalStorage.create());
    await sessions.init();
    rideService = TestRideService();
    sync = TestSyncService(rideService: rideService);
  });

  test(
    'startup recovery uses ride-status for a known session ride id',
    () async {
      await sessions.saveStudentScheduledStatus('ride-1');
      rideService.statusResponses['ride-1'] = _snapshot(
        rideId: 'ride-1',
        status: RideRequest.statusCompleted,
        scheduleType: RideRequest.scheduleTypeScheduled,
      );

      final resolver = StudentRideRecoveryResolver(
        sessions: sessions,
        sync: sync,
        rideService: rideService,
        online: true,
      );

      final request = await resolver.resolve();

      expect(request, isNotNull);
      expect(request!.id, 'ride-1');
      expect(request.status, RideRequest.statusCompleted);
      expect(rideService.fetchRideStatusCalls, ['ride-1']);
      expect(rideService.fetchCurrentOrLatestScheduledRideCalls, 0);
      expect(sessions.current?.rideId, 'ride-1');
      expect(sessions.current?.phase.name, 'scheduledStatus');
      expect(sessions.current?.studentStatus, RideRequest.statusCompleted);
      expect(sessions.hasRecoverableStudentRide, isFalse);
    },
  );

  test(
    'startup recovery falls back to current-or-latest-scheduled ride when no ride id is known',
    () async {
      rideService.currentOrLatestScheduledRideSnapshot = _snapshot(
        rideId: 'ride-2',
        status: RideRequest.statusWaiting,
      );

      final resolver = StudentRideRecoveryResolver(
        sessions: sessions,
        sync: sync,
        rideService: rideService,
        online: true,
      );

      final request = await resolver.resolve();

      expect(request, isNotNull);
      expect(request!.id, 'ride-2');
      expect(rideService.fetchRideStatusCalls, isEmpty);
      expect(rideService.fetchCurrentOrLatestScheduledRideCalls, 1);
      expect(sessions.current?.rideId, 'ride-2');
      expect(sessions.current?.phase.name, 'waiting');
      expect(sessions.current?.studentStatus, RideRequest.statusWaiting);
      expect(sessions.hasRecoverableStudentRide, isTrue);
    },
  );

  test(
    'notification recovery uses ride-status for the preferred ride id',
    () async {
      rideService.statusResponses['ride-3'] = _snapshot(
        rideId: 'ride-3',
        status: RideRequest.statusAccepted,
      );

      final resolver = StudentRideRecoveryResolver(
        sessions: sessions,
        sync: sync,
        rideService: rideService,
        online: true,
      );

      final request = await resolver.resolve(preferredRideId: 'ride-3');

      expect(request, isNotNull);
      expect(request!.id, 'ride-3');
      expect(rideService.fetchRideStatusCalls, ['ride-3']);
      expect(rideService.fetchCurrentOrLatestScheduledRideCalls, 0);
    },
  );

  test(
    'scheduled failure recovery preserves authoritative action fields from ride-status',
    () async {
      await sessions.saveStudentScheduledStatus('ride-failure');
      rideService.statusResponses['ride-failure'] = _snapshot(
        rideId: 'ride-failure',
        status: RideRequest.statusWaiting,
        scheduleType: RideRequest.scheduleTypeScheduled,
        rideType: RideRequest.rideTypeShared,
        studentStatusDetail: RideRequest.studentStatusDriverAssignmentFailed,
        canCancel: true,
        canKeepWaiting: true,
        keepWaitingUntil: 1780546800000,
        canRequestPrivateRide: true,
      );

      final resolver = StudentRideRecoveryResolver(
        sessions: sessions,
        sync: sync,
        rideService: rideService,
        online: true,
      );

      final request = await resolver.resolve();

      expect(request, isNotNull);
      expect(request!.id, 'ride-failure');
      expect(
        request.studentStatusDetail,
        RideRequest.studentStatusDriverAssignmentFailed,
      );
      expect(request.canCancel, isTrue);
      expect(request.canKeepWaiting, isTrue);
      expect(request.keepWaitingUntilMs, 1780546800000);
      expect(request.canRequestPrivateRide, isTrue);
      expect(sessions.current?.phase.name, 'scheduledStatus');
    },
  );

  test(
    'notification recovery preserves an unrelated stored session on definitive miss',
    () async {
      await sessions.saveStudentWaiting('session-ride');
      rideService.statusResponses['notification-ride'] =
          const RideServiceException(
            message: 'Ride not found.',
            statusCode: 404,
          );

      final resolver = StudentRideRecoveryResolver(
        sessions: sessions,
        sync: sync,
        rideService: rideService,
        online: true,
      );

      final request = await resolver.resolve(
        preferredRideId: 'notification-ride',
      );

      expect(request, isNull);
      expect(rideService.fetchRideStatusCalls, ['notification-ride']);
      expect(rideService.fetchCurrentOrLatestScheduledRideCalls, 0);
      expect(sessions.current?.rideId, 'session-ride');
      expect(sessions.current?.phase.name, 'waiting');
      expect(sessions.hasRecoverableStudentRide, isTrue);
    },
  );

  test(
    'startup recovery falls back to current-or-latest-scheduled ride after a definitive miss on the stored session ride',
    () async {
      await sessions.saveStudentWaiting('stale-ride');
      rideService.statusResponses['stale-ride'] = const RideServiceException(
        message: 'Ride not found.',
        statusCode: 404,
      );
      rideService.currentOrLatestScheduledRideSnapshot = _snapshot(
        rideId: 'fresh-ride',
        status: RideRequest.statusWaiting,
      );

      final resolver = StudentRideRecoveryResolver(
        sessions: sessions,
        sync: sync,
        rideService: rideService,
        online: true,
      );

      final request = await resolver.resolve();

      expect(request, isNotNull);
      expect(request!.id, 'fresh-ride');
      expect(rideService.fetchRideStatusCalls, ['stale-ride']);
      expect(rideService.fetchCurrentOrLatestScheduledRideCalls, 1);
      expect(sessions.current?.rideId, 'fresh-ride');
      expect(sessions.current?.phase.name, 'waiting');
      expect(sessions.current?.studentStatus, RideRequest.statusWaiting);
      expect(sessions.hasRecoverableStudentRide, isTrue);
    },
  );

  test(
    'transient known-ride failures keep the stored session and cached ride',
    () async {
      const cachedRideId = 'cached-ride';
      await sessions.saveStudentWaiting(cachedRideId);
      sync.seed(_request(id: cachedRideId, status: RideRequest.statusWaiting));
      rideService.statusResponses[cachedRideId] = TimeoutException('timeout');

      final resolver = StudentRideRecoveryResolver(
        sessions: sessions,
        sync: sync,
        rideService: rideService,
        online: true,
      );

      final request = await resolver.resolve();

      expect(request, isNotNull);
      expect(request!.id, cachedRideId);
      expect(rideService.fetchRideStatusCalls, [cachedRideId]);
      expect(rideService.fetchCurrentOrLatestScheduledRideCalls, 0);
      expect(sessions.current?.rideId, cachedRideId);
      expect(sessions.current?.phase.name, 'waiting');
      expect(sessions.hasRecoverableStudentRide, isTrue);
    },
  );
}

RideStatusSnapshot _snapshot({
  required String rideId,
  required String status,
  String scheduleType = RideRequest.scheduleTypeOnDemand,
  String rideType = RideRequest.rideTypePrivate,
  String? studentStatusDetail,
  bool? canCancel,
  bool? canKeepWaiting,
  int? keepWaitingUntil,
  bool? canRequestPrivateRide,
}) {
  return RideStatusSnapshot(
    rideId: rideId,
    status: status,
    pickupLat: 11.0,
    pickupLng: 12.0,
    pickupName: 'Pickup',
    destLat: 13.0,
    destLng: 14.0,
    destinationName: 'Destination',
    createdAt: DateTime(2026, 6, 1).millisecondsSinceEpoch,
    scheduleType: scheduleType,
    rideType: rideType,
    studentStatusDetail: studentStatusDetail,
    canCancel: canCancel,
    canKeepWaiting: canKeepWaiting,
    keepWaitingUntil: keepWaitingUntil,
    canRequestPrivateRide: canRequestPrivateRide,
    seatCount: 1,
    seatCapacity: 1,
    passengerCount: 1,
  );
}

RideRequest _request({
  required String id,
  required String status,
  String scheduleType = RideRequest.scheduleTypeOnDemand,
  String rideType = RideRequest.rideTypePrivate,
}) {
  return RideRequest(
    id: id,
    pickupLat: 11.0,
    pickupLng: 12.0,
    destLat: 13.0,
    destLng: 14.0,
    pickupName: 'Pickup',
    destinationName: 'Destination',
    createdAt: DateTime(2026, 6, 1),
    status: status,
    synced: true,
    statusSynced: true,
    scheduleType: scheduleType,
    rideType: rideType,
  );
}

class TestRideService extends RideService {
  TestRideService() : super(apiBaseUri: null);

  final Map<String, Object> statusResponses = <String, Object>{};
  final List<String> fetchRideStatusCalls = <String>[];
  int fetchCurrentOrLatestScheduledRideCalls = 0;
  RideStatusSnapshot? currentOrLatestScheduledRideSnapshot;
  Object? currentOrLatestScheduledRideError;

  @override
  Future<RideStatusSnapshot?> fetchCurrentOrLatestScheduledRide() async {
    fetchCurrentOrLatestScheduledRideCalls += 1;
    final error = currentOrLatestScheduledRideError;
    if (error != null) {
      throw error;
    }
    return currentOrLatestScheduledRideSnapshot;
  }

  @override
  Future<RideStatusSnapshot> fetchRideStatus({required String rideId}) async {
    fetchRideStatusCalls.add(rideId);
    final response = statusResponses[rideId];
    if (response is RideStatusSnapshot) {
      return response;
    }
    if (response != null) {
      throw response;
    }
    throw StateError('No status response registered for $rideId.');
  }
}

class TestSyncService extends SyncService {
  TestSyncService({required RideService rideService})
    : super(connectivity: TestConnectivityService(), rideService: rideService);

  final Map<String, RideRequest> _rides = <String, RideRequest>{};

  void seed(RideRequest request) {
    _rides[request.id] = request;
  }

  @override
  RideRequest? cached(String requestId) => _rides[requestId];

  @override
  Future<RideRequest?> load(String requestId) async => _rides[requestId];

  @override
  Future<void> syncPending() async {}

  @override
  Future<RideRequest?> upsertRemoteRide(RideStatusSnapshot snapshot) async {
    final existing = _rides[snapshot.rideId];
    final request = RideRequest(
      id: snapshot.rideId,
      pickupLat: snapshot.pickupLat ?? existing?.pickupLat ?? 0,
      pickupLng: snapshot.pickupLng ?? existing?.pickupLng ?? 0,
      destLat: snapshot.destLat ?? existing?.destLat ?? 0,
      destLng: snapshot.destLng ?? existing?.destLng ?? 0,
      pickupName: snapshot.pickupName ?? existing?.pickupName ?? 'Pickup',
      destinationName:
          snapshot.destinationName ??
          existing?.destinationName ??
          'Destination',
      createdAt: snapshot.createdAt == null
          ? existing?.createdAt ?? DateTime(2026, 6, 1)
          : DateTime.fromMillisecondsSinceEpoch(snapshot.createdAt!),
      status: snapshot.status,
      synced: true,
      statusSynced: true,
      scheduleType:
          snapshot.scheduleType ??
          existing?.scheduleType ??
          RideRequest.scheduleTypeOnDemand,
      studentStatusDetail:
          snapshot.studentStatusDetail ?? existing?.studentStatusDetail,
      scheduledDate: snapshot.scheduledDate ?? existing?.scheduledDate,
      scheduledDepartureAt:
          snapshot.scheduledDepartureAt ?? existing?.scheduledDepartureAt,
      latestArrivalAt: snapshot.latestArrivalAt ?? existing?.latestArrivalAt,
      dispatchAt: snapshot.dispatchAt ?? existing?.dispatchAt,
      rideType:
          snapshot.rideType ??
          existing?.rideType ??
          RideRequest.rideTypePrivate,
      canCancel: snapshot.canCancel ?? existing?.canCancel,
      canKeepWaiting: snapshot.canKeepWaiting ?? existing?.canKeepWaiting,
      keepWaitingUntilMs:
          snapshot.keepWaitingUntil ?? existing?.keepWaitingUntilMs,
      canRequestPrivateRide:
          snapshot.canRequestPrivateRide ?? existing?.canRequestPrivateRide,
      seatCount: snapshot.seatCount ?? existing?.seatCount ?? 1,
      seatCapacity: snapshot.seatCapacity ?? existing?.seatCapacity ?? 1,
      passengerCount: snapshot.passengerCount ?? existing?.passengerCount ?? 1,
    );
    _rides[request.id] = request;
    return request;
  }
}

class TestConnectivityService extends ConnectivityService {
  @override
  bool get isOnline => true;
}
