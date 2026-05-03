import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:supabase_flutter/supabase_flutter.dart';

import '../models/realtime/driver_offer_event.dart';
import '../models/realtime/realtime_health_state.dart';
import '../models/realtime/recovery_reason.dart';
import '../models/ride_offer.dart';
import '../models/ride_session.dart';
import '../state/app_controller.dart';
import 'connectivity_service.dart';
import 'driver_offers_polling_service.dart';
import 'ride_session_service.dart';
import 'supabase_auth_bridge.dart';
import 'supabase_client_service.dart';

class DriverOffersRealtimeService extends ChangeNotifier {
  DriverOffersRealtimeService({
    required SupabaseClientService supabase,
    required SupabaseAuthBridge? authBridge,
    required AppController controller,
    required RideSessionService rideSessionService,
    required DriverOffersPollingService fallbackPollingService,
    required ConnectivityService connectivity,
  }) : _supabase = supabase,
       _authBridge = authBridge,
       _controller = controller,
       _rideSessionService = rideSessionService,
       _fallbackPollingService = fallbackPollingService,
       _connectivity = connectivity {
    _authBridge?.addListener(_handleDependenciesChanged);
    _controller.addListener(_handleDependenciesChanged);
    _rideSessionService.addListener(_handleDependenciesChanged);
    _connectivity.addListener(_handleConnectivityChanged);
    unawaited(_reconcileSubscription());
  }

  static const Duration _staleAfter = Duration(seconds: 25);

  final SupabaseClientService _supabase;
  final SupabaseAuthBridge? _authBridge;
  final AppController _controller;
  final RideSessionService _rideSessionService;
  final DriverOffersPollingService _fallbackPollingService;
  final ConnectivityService _connectivity;

  RealtimeChannel? _channel;
  Timer? _staleTimer;
  final Map<String, RideOffer> _shadowOffersByRideId = {};
  RealtimeHealthState _health = RealtimeHealthState.disconnected;
  String? _currentTopic;
  DateTime? _lastEventAt;
  RecoveryReason? _lastRecoveryReason;

  List<RideOffer> get shadowOffers =>
      _shadowOffersByRideId.values.toList(growable: false);
  RealtimeHealthState get health => _health;
  DateTime? get lastEventAt => _lastEventAt;
  RecoveryReason? get lastRecoveryReason => _lastRecoveryReason;

  Future<void> handleAppResumed() async {
    await recoverNow(reason: RecoveryReason.appResume);
  }

  Future<void> recoverNow({
    required RecoveryReason reason,
    bool resubscribe = true,
  }) async {
    _lastRecoveryReason = reason;
    if (resubscribe) {
      await _reconcileSubscription(forceResubscribe: true);
    }
    _fallbackPollingService.refreshNow(resetBackoff: true);
    notifyListeners();
  }

  @override
  void dispose() {
    _authBridge?.removeListener(_handleDependenciesChanged);
    _controller.removeListener(_handleDependenciesChanged);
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

  bool get _hasActiveRide {
    final current = _rideSessionService.current;
    return current?.role == RideSessionRole.rider &&
        current?.phase == RideSessionPhase.active;
  }

  bool get _shouldSubscribe =>
      _supabase.isConfigured &&
      (_authBridge?.isReady ?? false) &&
      _connectivity.isOnline &&
      _controller.userType == UserType.rider &&
      _controller.driverAvailable &&
      !_hasActiveRide;

  String? get _desiredTopic {
    final uid = _authBridge?.currentUid?.trim();
    if (uid == null || uid.isEmpty) return null;
    return 'driver:$uid:offers';
  }

  Future<void> _reconcileSubscription({bool forceResubscribe = false}) async {
    final desiredTopic = _shouldSubscribe ? _desiredTopic : null;
    if (desiredTopic == null) {
      await _teardownChannel(clearShadow: false);
      _setHealth(RealtimeHealthState.disconnected);
      return;
    }

    if (!forceResubscribe &&
        _channel != null &&
        _currentTopic == desiredTopic &&
        _health != RealtimeHealthState.degraded &&
        _health != RealtimeHealthState.stale) {
      return;
    }

    await _teardownChannel(clearShadow: false);
    final client = _supabase.client;
    if (client == null) return;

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
            final eventName = (payload['event'] ?? '').toString().trim();
            final payloadMap = payload['payload'] is Map
                ? Map<String, dynamic>.from(payload['payload'] as Map)
                : <String, dynamic>{};
            final event = DriverOfferEvent.fromBroadcast(
              eventName: eventName,
              payload: payloadMap,
            );
            if (event == null) return;
            _lastEventAt = DateTime.now();
            _restartStaleTimer();
            switch (event.type) {
              case DriverOfferEventType.created:
                final offer = event.offer;
                if (offer != null) {
                  _shadowOffersByRideId[event.rideId] = offer;
                }
                break;
              case DriverOfferEventType.withdrawn:
              case DriverOfferEventType.acceptedElsewhere:
                _shadowOffersByRideId.remove(event.rideId);
                break;
            }
            notifyListeners();
          },
        )
        .subscribe((status, [error]) {
          debugPrint(
            '[DriverOffersRealtimeService] subscribe status=$status topic=$desiredTopic error=$error',
          );
          switch (status) {
            case RealtimeSubscribeStatus.subscribed:
              _lastEventAt = DateTime.now();
              _restartStaleTimer();
              _setHealth(RealtimeHealthState.connected);
              break;
            case RealtimeSubscribeStatus.channelError:
            case RealtimeSubscribeStatus.timedOut:
              _setHealth(RealtimeHealthState.degraded);
              _fallbackPollingService.refreshNow(resetBackoff: true);
              break;
            case RealtimeSubscribeStatus.closed:
              _setHealth(RealtimeHealthState.disconnected);
              break;
          }
        });
  }

  void _restartStaleTimer() {
    _staleTimer?.cancel();
    _staleTimer = Timer(_staleAfter, () {
      _setHealth(RealtimeHealthState.stale);
      _fallbackPollingService.refreshNow(resetBackoff: true);
    });
  }

  Future<void> _teardownChannel({bool clearShadow = false}) async {
    _staleTimer?.cancel();
    _staleTimer = null;
    final client = _supabase.client;
    final channel = _channel;
    _channel = null;
    _currentTopic = null;
    if (clearShadow) {
      _shadowOffersByRideId.clear();
    }
    if (client != null && channel != null) {
      try {
        await client.removeChannel(channel);
      } catch (_) {}
    }
  }

  void _setHealth(RealtimeHealthState next) {
    if (_health == next) return;
    _health = next;
    notifyListeners();
  }
}
