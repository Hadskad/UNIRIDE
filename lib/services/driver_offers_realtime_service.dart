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

enum DriverOffersRealtimeSubscriptionState {
  notStarted,
  couldNotStart,
  starting,
  subscribed,
  failed,
  disconnected,
}

class DriverOffersRealtimeService extends ChangeNotifier {
  static const Duration _staleAfter = Duration(seconds: 25);
  static const Duration _retryBaseDelay = Duration(seconds: 1);
  static const Duration _retryMaxDelay = Duration(seconds: 8);
  static const int _maxAutomaticSubscribeRetries = 4;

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
    unawaited(_queueReconcile());
  }

  final SupabaseClientService _supabase;
  final SupabaseAuthBridge? _authBridge;
  final AppController _controller;
  final RideSessionService _rideSessionService;
  final DriverOffersPollingService _fallbackPollingService;
  final ConnectivityService _connectivity;

  RealtimeChannel? _channel;
  Timer? _staleTimer;
  Timer? _subscribeRetryTimer;
  final Map<String, RideOffer> _shadowOffersByRideId = {};
  RealtimeHealthState _health = RealtimeHealthState.disconnected;
  bool _disposed = false;
  bool _reconcilePending = false;
  bool _forceResubscribePending = false;
  Future<void>? _reconcileDrainFuture;
  String? _currentTopic;
  DateTime? _lastEventAt;
  RecoveryReason? _lastRecoveryReason;
  DriverOffersRealtimeSubscriptionState _subscriptionState =
      DriverOffersRealtimeSubscriptionState.notStarted;
  String _subscriptionMessage = 'service_created';
  DateTime? _lastRealtimeDeliveryAt;
  String _lastRealtimeDeliveryMessage = 'no_realtime_delivery_observed';
  DateTime? _lastRealtimeFailureAt;
  String _lastRealtimeFailureMessage = 'no_realtime_failure_observed';
  int _consecutiveSubscribeFailures = 0;
  int _subscribeAttemptCounter = 0;

  List<RideOffer> get shadowOffers =>
      _shadowOffersByRideId.values.toList(growable: false);
  RealtimeHealthState get health => _health;
  DateTime? get lastEventAt => _lastEventAt;
  RecoveryReason? get lastRecoveryReason => _lastRecoveryReason;
  DriverOffersRealtimeSubscriptionState get subscriptionState =>
      _subscriptionState;
  String get subscriptionMessage => _subscriptionMessage;
  String? get currentTopic => _currentTopic;
  DateTime? get lastRealtimeDeliveryAt => _lastRealtimeDeliveryAt;
  String get lastRealtimeDeliveryMessage => _lastRealtimeDeliveryMessage;
  DateTime? get lastRealtimeFailureAt => _lastRealtimeFailureAt;
  String get lastRealtimeFailureMessage => _lastRealtimeFailureMessage;

  Future<void> handleAppResumed() async {
    await recoverNow(reason: RecoveryReason.appResume);
  }

  Future<void> recoverNow({
    required RecoveryReason reason,
    bool resubscribe = true,
  }) async {
    _lastRecoveryReason = reason;
    if (resubscribe) {
      await _queueReconcile(forceResubscribe: true);
    }
    _fallbackPollingService.refreshNow(resetBackoff: true);
    notifyListeners();
  }

  @override
  void dispose() {
    if (_disposed) return;
    _disposed = true;
    _authBridge?.removeListener(_handleDependenciesChanged);
    _controller.removeListener(_handleDependenciesChanged);
    _rideSessionService.removeListener(_handleDependenciesChanged);
    _connectivity.removeListener(_handleConnectivityChanged);
    _cancelPendingRetry();
    _staleTimer?.cancel();
    unawaited(_teardownChannel());
    super.dispose();
  }

  void _handleDependenciesChanged() {
    unawaited(_queueReconcile());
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

  Future<void> _queueReconcile({bool forceResubscribe = false}) {
    if (_disposed) {
      return Future<void>.value();
    }
    _reconcilePending = true;
    _forceResubscribePending =
        _forceResubscribePending || forceResubscribe;
    final existing = _reconcileDrainFuture;
    if (existing != null) {
      return existing;
    }
    final drainFuture = _drainReconcileQueue();
    _reconcileDrainFuture = drainFuture.whenComplete(() {
      _reconcileDrainFuture = null;
    });
    return _reconcileDrainFuture!;
  }

  Future<void> _drainReconcileQueue() async {
    while (!_disposed && _reconcilePending) {
      final forceResubscribe = _forceResubscribePending;
      _reconcilePending = false;
      _forceResubscribePending = false;
      await _performReconcile(forceResubscribe: forceResubscribe);
    }
  }

  Future<void> _performReconcile({bool forceResubscribe = false}) async {
    if (_disposed) return;
    final desiredTopic = _shouldSubscribe ? _desiredTopic : null;
    if (desiredTopic == null) {
      _cancelPendingRetry();
      _consecutiveSubscribeFailures = 0;
      _setSubscriptionState(
        _shouldSubscribe
            ? DriverOffersRealtimeSubscriptionState.couldNotStart
            : DriverOffersRealtimeSubscriptionState.notStarted,
        _shouldSubscribe ? _couldNotStartMessage() : _notStartedMessage(),
      );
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

    _cancelPendingRetry();
    await _teardownChannel(clearShadow: false);
    final client = _supabase.client;
    if (client == null) {
      _cancelPendingRetry();
      _consecutiveSubscribeFailures = 0;
      _setSubscriptionState(
        DriverOffersRealtimeSubscriptionState.couldNotStart,
        'supabase_client_missing',
      );
      return;
    }

    _currentTopic = desiredTopic;
    _setHealth(RealtimeHealthState.connecting);
    final subscribeAttempt = ++_subscribeAttemptCounter;
    _setSubscriptionState(
      DriverOffersRealtimeSubscriptionState.starting,
      'subscribe_requested attempt=$subscribeAttempt timeoutMs=${_supabase.realtimeTimeout.inMilliseconds} topic=$desiredTopic',
    );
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
            _recordRealtimeDelivery(
              'driver_offers_broadcast_received event=$eventName rideId=${event.rideId} offerId=${event.offerId}',
            );
            debugPrint(
              '[DriverOffersRealtimeService] driver offers broadcast received event=$eventName rideId=${event.rideId} offerId=${event.offerId}',
            );
            notifyListeners();
          },
        )
        .subscribe((status, [error]) {
          if (_disposed || !identical(_channel, channel)) return;
          debugPrint(
            '[DriverOffersRealtimeService] subscribe status=$status topic=$desiredTopic error=$error',
          );
          switch (status) {
            case RealtimeSubscribeStatus.subscribed:
              _consecutiveSubscribeFailures = 0;
              _cancelPendingRetry();
              _lastEventAt = DateTime.now();
              _restartStaleTimer();
              _setHealth(RealtimeHealthState.connected);
              _setSubscriptionState(
                DriverOffersRealtimeSubscriptionState.subscribed,
                'driver offers realtime subscribed successfully attempt=$subscribeAttempt topic=$desiredTopic',
              );
              debugPrint(
                '[DriverOffersRealtimeService] driver offers realtime subscribed successfully attempt=$subscribeAttempt topic=$desiredTopic',
              );
              break;
            case RealtimeSubscribeStatus.channelError:
              _recordRealtimeFailure(
                'RealtimeSubscribeStatus.channelError attempt=$subscribeAttempt topic=$desiredTopic error=$error',
              );
              _setSubscriptionState(
                DriverOffersRealtimeSubscriptionState.failed,
                'RealtimeSubscribeStatus.channelError attempt=$subscribeAttempt topic=$desiredTopic error=$error',
              );
              _setHealth(RealtimeHealthState.degraded);
              _fallbackPollingService.refreshNow(resetBackoff: true);
              unawaited(
                _handleSubscribeFailure(
                  topic: desiredTopic,
                  subscribeAttempt: subscribeAttempt,
                  refreshAuth: true,
                ),
              );
              break;
            case RealtimeSubscribeStatus.timedOut:
              _recordRealtimeFailure(
                'RealtimeSubscribeStatus.timedOut attempt=$subscribeAttempt topic=$desiredTopic error=$error',
              );
              _setSubscriptionState(
                DriverOffersRealtimeSubscriptionState.failed,
                'RealtimeSubscribeStatus.timedOut attempt=$subscribeAttempt topic=$desiredTopic error=$error',
              );
              _setHealth(RealtimeHealthState.degraded);
              _fallbackPollingService.refreshNow(resetBackoff: true);
              unawaited(
                _handleSubscribeFailure(
                  topic: desiredTopic,
                  subscribeAttempt: subscribeAttempt,
                  refreshAuth: true,
                ),
              );
              break;
            case RealtimeSubscribeStatus.closed:
              _recordRealtimeFailure(
                'RealtimeSubscribeStatus.closed attempt=$subscribeAttempt topic=$desiredTopic error=$error',
              );
              _setSubscriptionState(
                DriverOffersRealtimeSubscriptionState.disconnected,
                'RealtimeSubscribeStatus.closed attempt=$subscribeAttempt topic=$desiredTopic error=$error',
              );
              _setHealth(RealtimeHealthState.disconnected);
              if (_shouldSubscribe) {
                unawaited(
                  _handleSubscribeFailure(
                    topic: desiredTopic,
                    subscribeAttempt: subscribeAttempt,
                    refreshAuth: false,
                  ),
                );
              }
              break;
          }
        });
  }

  Future<void> _handleSubscribeFailure({
    required String topic,
    required int subscribeAttempt,
    required bool refreshAuth,
  }) async {
    if (_disposed || !_shouldSubscribe || _desiredTopic != topic) {
      return;
    }
    _consecutiveSubscribeFailures += 1;
    if (_consecutiveSubscribeFailures > _maxAutomaticSubscribeRetries) {
      debugPrint(
        '[DriverOffersRealtimeService] subscribe retry budget exhausted topic=$topic failures=$_consecutiveSubscribeFailures',
      );
      return;
    }

    final delay = _retryDelayForFailureCount(_consecutiveSubscribeFailures);
    debugPrint(
      '[DriverOffersRealtimeService] scheduling subscribe retry attempt=$subscribeAttempt failures=$_consecutiveSubscribeFailures delayMs=${delay.inMilliseconds} topic=$topic refreshAuth=$refreshAuth',
    );
    _subscribeRetryTimer?.cancel();
    _subscribeRetryTimer = Timer(delay, () {
      if (_disposed || !_shouldSubscribe || _desiredTopic != topic) {
        return;
      }
      unawaited(
        _retryFailedSubscription(
          topic: topic,
          refreshAuth: refreshAuth,
        ),
      );
    });
  }

  Future<void> _retryFailedSubscription({
    required String topic,
    required bool refreshAuth,
  }) async {
    if (_disposed || !_shouldSubscribe || _desiredTopic != topic) {
      return;
    }
    if (refreshAuth) {
      await _authBridge?.refreshNow(forceRefresh: true);
      if (_disposed || !_shouldSubscribe || _desiredTopic != topic) {
        return;
      }
    }
    await _queueReconcile(forceResubscribe: true);
  }

  Duration _retryDelayForFailureCount(int failureCount) {
    final exponent = failureCount <= 1 ? 0 : failureCount - 1;
    final multiplier = 1 << exponent;
    final rawMs = _retryBaseDelay.inMilliseconds * multiplier;
    final cappedMs = rawMs > _retryMaxDelay.inMilliseconds
        ? _retryMaxDelay.inMilliseconds
        : rawMs;
    return Duration(milliseconds: cappedMs);
  }

  void _recordRealtimeDelivery(String message) {
    if (_disposed) return;
    _lastRealtimeDeliveryAt = DateTime.now();
    final normalized = message.trim().isEmpty
        ? 'realtime_delivery_observed'
        : message.trim();
    if (_lastRealtimeDeliveryMessage == normalized) {
      return;
    }
    _lastRealtimeDeliveryMessage = normalized;
  }

  void _recordRealtimeFailure(String message) {
    if (_disposed) return;
    _lastRealtimeFailureAt = DateTime.now();
    final normalized = message.trim().isEmpty
        ? 'realtime_failure_observed'
        : message.trim();
    if (_lastRealtimeFailureMessage == normalized) {
      return;
    }
    _lastRealtimeFailureMessage = normalized;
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

  void _cancelPendingRetry() {
    _subscribeRetryTimer?.cancel();
    _subscribeRetryTimer = null;
  }

  void _setHealth(RealtimeHealthState next) {
    if (_disposed) return;
    if (_health == next) return;
    _health = next;
    notifyListeners();
  }

  void _setSubscriptionState(
    DriverOffersRealtimeSubscriptionState next,
    String message,
  ) {
    if (_disposed) return;
    final normalized = message.trim().isEmpty ? 'no_message' : message.trim();
    if (_subscriptionState == next && _subscriptionMessage == normalized) {
      return;
    }
    _subscriptionState = next;
    _subscriptionMessage = normalized;
    notifyListeners();
  }

  String _notStartedMessage() {
    final reasons = <String>[
      if (!_supabase.isConfigured) 'supabase_not_configured',
      if (!(_authBridge?.isReady ?? false)) 'auth_bridge_not_ready',
      if ((_authBridge?.lastError?.trim().isNotEmpty ?? false))
        'auth_bridge_error=${_authBridge!.lastError!.trim()}',
      if (!_connectivity.isOnline) 'connectivity_offline',
      if (_controller.userType != UserType.rider)
        'user_type=${_controller.userType?.name ?? 'null'}',
      if (!_controller.driverAvailable) 'driver_available=false',
      if (_hasActiveRide) 'active_ride_present',
    ];
    if (reasons.isEmpty) {
      return 'not_started';
    }
    return reasons.join(' | ');
  }

  String _couldNotStartMessage() {
    final uid = _authBridge?.currentUid?.trim();
    final reasons = <String>[
      if (uid == null || uid.isEmpty) 'current_uid_missing',
      if (_desiredTopic == null) 'desired_topic_missing',
      if ((_authBridge?.lastError?.trim().isNotEmpty ?? false))
        'auth_bridge_error=${_authBridge!.lastError!.trim()}',
    ];
    if (reasons.isEmpty) {
      return 'could_not_start';
    }
    return reasons.join(' | ');
  }
}
