import 'package:flutter/foundation.dart';

import '../models/ride_offer.dart';
import '../models/ride_passenger.dart';
import '../models/ride_request.dart';
import '../models/ride_session.dart';
import 'local_storage.dart';

class RideSessionService extends ChangeNotifier {
  RideSessionService({required LocalStorage storage}) : _storage = storage;

  static const _keyRideSession = 'ride.currentSession';

  final LocalStorage _storage;

  RideSession? _current;

  RideSession? get current => _current;

  bool get hasRecoverableStudentRide {
    final session = _current;
    if (session == null || session.role != RideSessionRole.student) {
      return false;
    }

    final status = session.studentStatus?.trim().toLowerCase();
    if (status != null && status.isNotEmpty) {
      return status != RideRequest.statusCompleted &&
          status != RideRequest.statusCancelled &&
          status != RideRequest.statusMissed;
    }

    return session.phase == RideSessionPhase.waiting ||
        session.phase == RideSessionPhase.matched;
  }

  Future<void> init() async {
    final json = _storage.getJsonMap(_keyRideSession);
    _current = json == null ? null : RideSession.fromJson(json);
    notifyListeners();
  }

  Future<void> saveStudentWaiting(String rideId, {String? status}) {
    return _save(
      RideSession(
        rideId: rideId,
        role: RideSessionRole.student,
        phase: RideSessionPhase.waiting,
        updatedAtMs: DateTime.now().millisecondsSinceEpoch,
        studentStatus: _normalize(status),
      ),
    );
  }

  Future<void> saveStudentMatched(String rideId, {String? status}) {
    return _save(
      RideSession(
        rideId: rideId,
        role: RideSessionRole.student,
        phase: RideSessionPhase.matched,
        updatedAtMs: DateTime.now().millisecondsSinceEpoch,
        studentStatus: _normalize(status),
      ),
    );
  }

  Future<void> saveStudentScheduledStatus(String rideId, {String? status}) {
    return _save(
      RideSession(
        rideId: rideId,
        role: RideSessionRole.student,
        phase: RideSessionPhase.scheduledStatus,
        updatedAtMs: DateTime.now().millisecondsSinceEpoch,
        studentStatus: _normalize(status),
      ),
    );
  }

  Future<void> saveRiderActive({
    required RideOffer offer,
    String? studentName,
    String? studentPhone,
    String? scheduledTimeLabel,
    int? stateVersion,
    int? remoteUpdatedAtMs,
    int? fareNaira,
    double? driverToPickupMeters,
    int? routeBaseFareNaira,
    int? driverPickupSurchargeNaira,
    String? fareMessage,
    List<RidePassenger> passengers = const [],
  }) {
    final existing = _current?.rideId == offer.id ? _current : null;
    final nextStateVersion = stateVersion ?? existing?.stateVersion;
    final nextRemoteUpdatedAtMs =
        remoteUpdatedAtMs ?? existing?.remoteUpdatedAtMs;

    return _save(
      RideSession(
        rideId: offer.id,
        role: RideSessionRole.rider,
        phase: RideSessionPhase.active,
        updatedAtMs: DateTime.now().millisecondsSinceEpoch,
        stateVersion: nextStateVersion,
        remoteUpdatedAtMs: nextRemoteUpdatedAtMs,
        riderActiveData: RiderActiveSessionData(
          offer: offer,
          studentName: _normalize(studentName),
          studentPhone: _normalize(studentPhone),
          scheduledTimeLabel:
              _normalize(scheduledTimeLabel) ?? offer.scheduledTimeLabel,
          stateVersion: nextStateVersion,
          remoteUpdatedAtMs: nextRemoteUpdatedAtMs,
          fareNaira: fareNaira,
          driverToPickupMeters: driverToPickupMeters,
          routeBaseFareNaira: routeBaseFareNaira,
          driverPickupSurchargeNaira: driverPickupSurchargeNaira,
          fareMessage: _normalize(fareMessage),
          passengers: passengers,
        ),
      ),
    );
  }

  Future<void> clear() async {
    if (_current == null) return;
    _current = null;
    await _storage.remove(_keyRideSession);
    notifyListeners();
  }

  Future<void> _save(RideSession session) async {
    _current = session;
    await _storage.setJsonMap(_keyRideSession, session.toJson());
    notifyListeners();
  }

  static String? _normalize(String? value) {
    final trimmed = value?.trim();
    if (trimmed == null || trimmed.isEmpty) return null;
    return trimmed;
  }
}
