import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:supabase_flutter/supabase_flutter.dart';

import '../models/realtime/realtime_health_state.dart';
import '../models/realtime/recovery_reason.dart';
import '../models/realtime/ride_state_event.dart';
import '../models/ride_offer.dart';
import '../models/ride_request.dart';
import '../models/ride_session.dart';
import 'connectivity_service.dart';
import 'ride_service.dart';
import 'ride_session_service.dart';
import 'supabase_auth_bridge.dart';
import 'supabase_client_service.dart';
import 'sync_service.dart';

class RideRealtimeService extends ChangeNotifier {
  RideRealtimeService({
    required SupabaseClientService supabase,
    required SupabaseAuthBridge? authBridge,
    required RideSessionService rideSessionService,
    required SyncService syncService,
    required RideService rideService,
    required ConnectivityService connectivity,
  }) : _supabase = supabase,
       _authBridge = authBridge,
       _rideSessionService = rideSessionService,
       _syncService = syncService,
       _rideService = rideService,
       _connectivity = connectivity {
    _authBridge?.addListener(_handleDependenciesChanged);
    _rideSessionService.addListener(_handleDependenciesChanged);
    _connectivity.addListener(_handleConnectivityChanged);
    unawaited(_reconcileSubscription());
  }

  static const Duration _staleAfter = Duration(seconds: 30);

  final SupabaseClientService _supabase;
  final SupabaseAuthBridge? _authBridge;
  final RideSessionService _rideSessionService;
  final SyncService _syncService;
  final RideService _rideService;
  final ConnectivityService _connectivity;

  RealtimeChannel? _channel;
  Timer? _staleTimer;
  RealtimeHealthState _health = RealtimeHealthState.disconnected;
  bool _disposed = false;
  bool _hasLiveSubscription = false;
  String? _currentTopic;
  String? _activeRideId;
  DateTime? _lastEventAt;
  RecoveryReason? _lastRecoveryReason;
  bool _recovering = false;

  RealtimeHealthState get health => _health;
  String? get activeRideId => _activeRideId;
  DateTime? get lastEventAt => _lastEventAt;
  RecoveryReason? get lastRecoveryReason => _lastRecoveryReason;

  Future<void> handleAppResumed() async {
    await recoverNow(reason: RecoveryReason.appResume);
  }

  Future<void> recoverNow({
    required RecoveryReason reason,
    String? rideIdOverride,
    bool resubscribe = true,
  }) async {
    if (_recovering || _disposed) return;
    _lastRecoveryReason = reason;
    final rideId = (rideIdOverride ?? _sessionRideId)?.trim();
    if (rideId == null || rideId.isEmpty) return;

    if (resubscribe) {
      await _reconcileSubscription(forceResubscribe: true);
    }

    if (!_connectivity.isOnline) {
      _setHealth(RealtimeHealthState.degraded);
      return;
    }

    _recovering = true;
    _setHealth(RealtimeHealthState.recovering);
    try {
      final session = _rideSessionService.current;
      if (session?.role == RideSessionRole.student) {
        await _syncService.load(rideId);
        await _syncService.syncPending();
        await _syncService.pollStatus(rideId);
      } else if (session?.role == RideSessionRole.rider) {
        final snapshot = await _rideService.fetchCurrentDriverRide();
        if (snapshot == null) {
          await _rideSessionService.clear();
          _setHealth(RealtimeHealthState.disconnected);
          return;
        }
        if (_isRiderActiveStatus(snapshot.status)) {
          await _mergeRiderSnapshot(snapshot);
        } else {
          await _rideSessionService.clear();
        }
      }
      _setHealth(
        _shouldSubscribe && !_hasLiveSubscription
            ? RealtimeHealthState.degraded
            : RealtimeHealthState.connected,
      );
    } catch (error) {
      debugPrint('[RideRealtimeService] recovery failed: $error');
      _setHealth(RealtimeHealthState.degraded);
    } finally {
      _recovering = false;
      notifyListeners();
    }
  }

  @override
  void dispose() {
    if (_disposed) return;
    _disposed = true;
    _authBridge?.removeListener(_handleDependenciesChanged);
    _rideSessionService.removeListener(_handleDependenciesChanged);
    _connectivity.removeListener(_handleConnectivityChanged);
    _staleTimer?.cancel();
    unawaited(_teardownChannel());
    super.dispose();
  }

  void _handleDependenciesChanged() {
    unawaited(_reconcileSubscription());
  }

  void _handleConnectivityChanged() {
    if (_connectivity.isOnline) {
      unawaited(recoverNow(reason: RecoveryReason.reconnect));
    } else {
      _setHealth(RealtimeHealthState.degraded);
    }
  }

  bool get _shouldSubscribe =>
      _supabase.isConfigured &&
      (_authBridge?.isReady ?? false) &&
      _connectivity.isOnline &&
      _sessionRideId != null;

  String? get _sessionRideId {
    final rideId = _rideSessionService.current?.rideId.trim();
    if (rideId == null || rideId.isEmpty) return null;
    return rideId;
  }

  String? get _desiredTopic {
    final rideId = _sessionRideId;
    if (rideId == null) return null;
    return 'ride:$rideId:state';
  }

  Future<void> _reconcileSubscription({bool forceResubscribe = false}) async {
    if (_disposed) return;
    final desiredTopic = _shouldSubscribe ? _desiredTopic : null;
    if (desiredTopic == null) {
      await _teardownChannel();
      _activeRideId = null;
      _setHealth(RealtimeHealthState.disconnected);
      return;
    }

    if (!forceResubscribe &&
        _channel != null &&
        _currentTopic == desiredTopic &&
        _health != RealtimeHealthState.stale &&
        _health != RealtimeHealthState.degraded) {
      return;
    }

    await _teardownChannel();
    final client = _supabase.client;
    if (client == null) return;

    _activeRideId = _sessionRideId;
    _currentTopic = desiredTopic;
    _setHealth(RealtimeHealthState.connecting);

    final channel = client.channel(
      desiredTopic,
      opts: const RealtimeChannelConfig(private: true),
    );
    _channel = channel;

    channel
        .onBroadcast(
          event: '*',
          callback: (payload) {
            if (_disposed || !identical(_channel, channel)) return;
            final eventName = (payload['event'] ?? '').toString().trim();
            final payloadMap = payload['payload'] is Map
                ? Map<String, dynamic>.from(payload['payload'] as Map)
                : <String, dynamic>{};
            final event = RideStateEvent.fromBroadcast(
              eventName: eventName,
              payload: payloadMap,
            );
            if (event == null) return;
            _lastEventAt = DateTime.now();
            _restartStaleTimer();
            unawaited(_applyRideEvent(event));
          },
        )
        .subscribe((status, [error]) {
          if (_disposed || !identical(_channel, channel)) return;
          debugPrint(
            '[RideRealtimeService] subscribe status=$status topic=$desiredTopic error=$error',
          );
          switch (status) {
            case RealtimeSubscribeStatus.subscribed:
              _hasLiveSubscription = true;
              _lastEventAt = DateTime.now();
              _restartStaleTimer();
              _setHealth(RealtimeHealthState.connected);
              break;
            case RealtimeSubscribeStatus.channelError:
            case RealtimeSubscribeStatus.timedOut:
              _hasLiveSubscription = false;
              _setHealth(RealtimeHealthState.degraded);
              unawaited(
                recoverNow(
                  reason: RecoveryReason.staleTimeout,
                  resubscribe: false,
                ),
              );
              break;
            case RealtimeSubscribeStatus.closed:
              _hasLiveSubscription = false;
              _setHealth(RealtimeHealthState.disconnected);
              break;
          }
        });
  }

  Future<void> _applyRideEvent(RideStateEvent event) async {
    if (_disposed) return;
    final session = _rideSessionService.current;
    if (session == null || session.rideId != event.snapshot.rideId) return;

    if (session.role == RideSessionRole.student) {
      await _syncService.upsertRemoteRide(event.snapshot);
    } else if (session.role == RideSessionRole.rider) {
      await _mergeRiderSnapshot(event.snapshot);
    }
    notifyListeners();
  }

  Future<void> _mergeRiderSnapshot(RideStatusSnapshot snapshot) async {
    final existing = _rideSessionService.current?.riderActiveData;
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
      return;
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
    );

    await _rideSessionService.saveRiderActive(
      offer: offer,
      studentName: _normalize(snapshot.studentName) ?? existing?.studentName,
      studentPhone: _normalize(snapshot.studentPhone) ?? existing?.studentPhone,
      scheduledTimeLabel:
          _normalize(snapshot.scheduledTimeLabel) ?? existing?.scheduledTimeLabel,
      fareNaira: snapshot.fareNaira ?? existing?.fareNaira,
      driverToPickupMeters:
          snapshot.driverToPickupMeters ?? existing?.driverToPickupMeters,
      routeBaseFareNaira:
          snapshot.routeBaseFareNaira ?? existing?.routeBaseFareNaira,
      driverPickupSurchargeNaira:
          snapshot.driverPickupSurchargeNaira ??
          existing?.driverPickupSurchargeNaira,
      fareMessage: _normalize(snapshot.fareMessage) ?? existing?.fareMessage,
    );
  }

  void _restartStaleTimer() {
    _staleTimer?.cancel();
    _staleTimer = Timer(_staleAfter, () {
      _setHealth(RealtimeHealthState.stale);
      unawaited(
        recoverNow(reason: RecoveryReason.staleTimeout, resubscribe: false),
      );
    });
  }

  Future<void> _teardownChannel() async {
    _staleTimer?.cancel();
    _staleTimer = null;
    _hasLiveSubscription = false;
    final client = _supabase.client;
    final channel = _channel;
    _channel = null;
    _currentTopic = null;
    if (client != null && channel != null) {
      try {
        await client.removeChannel(channel);
      } catch (_) {}
    }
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

  void _setHealth(RealtimeHealthState next) {
    if (_disposed) return;
    if (_health == next) return;
    _health = next;
    notifyListeners();
  }
}
