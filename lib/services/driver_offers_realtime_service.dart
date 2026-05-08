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

enum DriverOffersFallbackActivationReason {
  coldStart,
  manualRefresh,
  channelError,
  timedOut,
  closed,
  networkReconnect,
  notificationTap,
  authRefresh,
  sequenceGap,
}

extension DriverOffersFallbackActivationReasonX
    on DriverOffersFallbackActivationReason {
  String get label => switch (this) {
    DriverOffersFallbackActivationReason.coldStart => 'cold_start',
    DriverOffersFallbackActivationReason.manualRefresh => 'manual_refresh',
    DriverOffersFallbackActivationReason.channelError => 'channel_error',
    DriverOffersFallbackActivationReason.timedOut => 'timed_out',
    DriverOffersFallbackActivationReason.closed => 'closed',
    DriverOffersFallbackActivationReason.networkReconnect =>
      'network_reconnect',
    DriverOffersFallbackActivationReason.notificationTap => 'notification_tap',
    DriverOffersFallbackActivationReason.authRefresh => 'auth_refresh',
    DriverOffersFallbackActivationReason.sequenceGap => 'sequence_gap',
  };
}

enum DriverOfferDeliverySource { realtime, fcm, snapshot }

extension DriverOfferDeliverySourceX on DriverOfferDeliverySource {
  String get label => switch (this) {
    DriverOfferDeliverySource.realtime => 'realtime',
    DriverOfferDeliverySource.fcm => 'fcm',
    DriverOfferDeliverySource.snapshot => 'snapshot',
  };
}

@immutable
class DriverOfferDeliveryMetadata {
  const DriverOfferDeliveryMetadata({
    required this.offerKey,
    required this.rideId,
    required this.offerId,
    required this.arrivedBy,
    required this.firstSeenAt,
    required this.lastUpdatedAt,
    this.eventId,
    this.driverId,
    this.createdAt,
    this.confirmedBySnapshotAt,
  });

  final String offerKey;
  final String rideId;
  final String offerId;
  final DriverOfferDeliverySource arrivedBy;
  final DateTime firstSeenAt;
  final DateTime lastUpdatedAt;
  final String? eventId;
  final String? driverId;
  final DateTime? createdAt;
  final DateTime? confirmedBySnapshotAt;

  DriverOfferDeliveryMetadata copyWith({
    DriverOfferDeliverySource? arrivedBy,
    DateTime? lastUpdatedAt,
    Object? eventId = _metadataUnset,
    Object? driverId = _metadataUnset,
    Object? createdAt = _metadataUnset,
    Object? confirmedBySnapshotAt = _metadataUnset,
  }) {
    return DriverOfferDeliveryMetadata(
      offerKey: offerKey,
      rideId: rideId,
      offerId: offerId,
      arrivedBy: arrivedBy ?? this.arrivedBy,
      firstSeenAt: firstSeenAt,
      lastUpdatedAt: lastUpdatedAt ?? this.lastUpdatedAt,
      eventId: identical(eventId, _metadataUnset)
          ? this.eventId
          : eventId as String?,
      driverId: identical(driverId, _metadataUnset)
          ? this.driverId
          : driverId as String?,
      createdAt: identical(createdAt, _metadataUnset)
          ? this.createdAt
          : createdAt as DateTime?,
      confirmedBySnapshotAt: identical(confirmedBySnapshotAt, _metadataUnset)
          ? this.confirmedBySnapshotAt
          : confirmedBySnapshotAt as DateTime?,
    );
  }
}

const Object _metadataUnset = Object();

class DriverOffersRealtimeService extends ChangeNotifier {
  static const bool _fallbackPollingEnabled = bool.fromEnvironment(
    'UNIRIDE_DRIVER_OFFERS_POLLING_FALLBACK_ENABLED',
    defaultValue: true,
  );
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
    _fallbackPollingService.addListener(_handleFallbackChanged);
    unawaited(_queueReconcile());
  }

  final SupabaseClientService _supabase;
  final SupabaseAuthBridge? _authBridge;
  final AppController _controller;
  final RideSessionService _rideSessionService;
  final DriverOffersPollingService _fallbackPollingService;
  final ConnectivityService _connectivity;

  RealtimeChannel? _channel;
  Timer? _subscribeRetryTimer;
  final Map<String, RideOffer> _shadowOffersByRideId = {};
  final Map<String, DriverOfferDeliveryMetadata> _deliveryMetadataByOfferKey =
      {};
  final Set<String> _processedDeliveryEventIds = {};
  final Set<String> _realtimeRemovedRideIds = {};
  RealtimeHealthState _health = RealtimeHealthState.disconnected;
  bool _disposed = false;
  bool _reconcilePending = false;
  bool _forceResubscribePending = false;
  bool _homeVisible = false;
  bool _sheetVisible = false;
  bool _fallbackHomeAttached = false;
  bool _fallbackSheetAttached = false;
  bool _initialFallbackSnapshotAttempted = false;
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
  DateTime? _lastFallbackActivationAt;
  String _lastFallbackActivationReason = 'no_fallback_activation_observed';
  int _consecutiveSubscribeFailures = 0;
  int _subscribeAttemptCounter = 0;

  List<RideOffer> get shadowOffers =>
      _shadowOffersByRideId.values.toList(growable: false);
  List<DriverOfferDeliveryMetadata> get deliveryMetadata =>
      _deliveryMetadataByOfferKey.values.toList(growable: false);
  List<RideOffer> get offers {
    if (!_shouldExposeOffers) return const [];
    final merged = <String, RideOffer>{};
    for (final offer in _shadowOffersByRideId.values) {
      if (_realtimeRemovedRideIds.contains(offer.id)) continue;
      merged[offer.id] = offer;
    }
    if (_fallbackPollingEnabled) {
      for (final offer in _fallbackPollingService.offers) {
        if (_realtimeRemovedRideIds.contains(offer.id)) continue;
        merged.putIfAbsent(offer.id, () => offer);
      }
    }
    return merged.values.toList(growable: false);
  }

  bool get loading =>
      _fallbackPollingEnabled &&
      offers.isEmpty &&
      _fallbackPollingService.loading;
  String? get error => _fallbackPollingEnabled && offers.isEmpty
      ? _fallbackPollingService.error
      : null;
  bool get fallbackPollingEnabled => _fallbackPollingEnabled;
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
  DateTime? get lastFallbackActivationAt => _lastFallbackActivationAt;
  String get lastFallbackActivationReason => _lastFallbackActivationReason;
  DateTime? get lastPollingDeliveryAt => _fallbackPollingEnabled
      ? _fallbackPollingService.lastPollingDeliveryAt
      : null;
  String get lastPollingDeliveryMessage => _fallbackPollingEnabled
      ? _fallbackPollingService.lastPollingDeliveryMessage
      : 'polling_fallback_disabled';

  bool shouldShowForegroundFcmOfferNotification({
    required String rideId,
    String? offerId,
    String? eventId,
    String? driverId,
    DateTime? createdAt,
  }) {
    final normalizedRideId = rideId.trim();
    if (normalizedRideId.isEmpty) return false;
    final normalizedOfferId = _normalizeOfferId(
      rideId: normalizedRideId,
      offerId: offerId,
    );
    final normalizedEventId = _normalizeEventId(
      eventId: eventId,
      offerId: normalizedOfferId,
    );
    final offerKey = _offerKey(
      rideId: normalizedRideId,
      offerId: normalizedOfferId,
      driverId: driverId,
    );
    final alreadySeen =
        _deliveryMetadataByOfferKey.containsKey(offerKey) ||
        _shadowOffersByRideId.containsKey(normalizedRideId) ||
        (normalizedEventId != null &&
            _processedDeliveryEventIds.contains(normalizedEventId));
    if (alreadySeen) return false;

    _recordOfferDelivery(
      source: DriverOfferDeliverySource.fcm,
      rideId: normalizedRideId,
      offerId: normalizedOfferId,
      eventId: normalizedEventId,
      driverId: driverId,
      createdAt: createdAt,
    );
    return true;
  }

  void recordFcmOfferOpened({
    required String rideId,
    String? offerId,
    String? eventId,
    String? driverId,
    DateTime? createdAt,
  }) {
    final normalizedRideId = rideId.trim();
    if (normalizedRideId.isEmpty) return;
    final normalizedOfferId = _normalizeOfferId(
      rideId: normalizedRideId,
      offerId: offerId,
    );
    _recordOfferDelivery(
      source: DriverOfferDeliverySource.fcm,
      rideId: normalizedRideId,
      offerId: normalizedOfferId,
      eventId: _normalizeEventId(eventId: eventId, offerId: normalizedOfferId),
      driverId: driverId,
      createdAt: createdAt,
    );
  }

  void attachHomeView() {
    if (_homeVisible) return;
    _homeVisible = true;
    _reconcileFallbackAttachment();
    unawaited(_refreshInitialFallbackSnapshotIfNeeded());
    notifyListeners();
  }

  void detachHomeView() {
    if (!_homeVisible) return;
    _homeVisible = false;
    _reconcileFallbackAttachment();
    notifyListeners();
  }

  void attachSheetView() {
    if (_sheetVisible) return;
    _sheetVisible = true;
    _reconcileFallbackAttachment();
    unawaited(_refreshInitialFallbackSnapshotIfNeeded());
    notifyListeners();
  }

  void detachSheetView() {
    if (!_sheetVisible) return;
    _sheetVisible = false;
    _reconcileFallbackAttachment();
    notifyListeners();
  }

  Future<void> handleAppResumed() async {
    await recoverNow(reason: RecoveryReason.appResume);
  }

  Future<void> recoverNow({
    required RecoveryReason reason,
    bool resubscribe = true,
  }) async {
    _lastRecoveryReason = reason;
    final forceResubscribe = resubscribe && _shouldForceRecoveryResubscribe;
    if (resubscribe) {
      await _queueReconcile(forceResubscribe: forceResubscribe);
    }
    _reconcileFallbackAttachment();
    final fallbackReason = _fallbackReasonForRecovery(
      reason,
      forceResubscribe: forceResubscribe,
    );
    if (fallbackReason != null) {
      await _refreshFallbackSnapshotNow(
        reason: fallbackReason,
        resetBackoff: true,
        allowWhenRealtimeHealthy: true,
      );
    }
    notifyListeners();
  }

  Future<void> refreshNow({bool resetBackoff = true}) async {
    _reconcileFallbackAttachment();
    await _refreshFallbackSnapshotNow(
      reason: DriverOffersFallbackActivationReason.manualRefresh,
      resetBackoff: resetBackoff,
      allowWhenRealtimeHealthy: true,
    );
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
    _fallbackPollingService.removeListener(_handleFallbackChanged);
    _detachFallbackPolling();
    _cancelPendingRetry();
    unawaited(_teardownChannel());
    super.dispose();
  }

  void _handleDependenciesChanged() {
    unawaited(_queueReconcile());
  }

  void _handleFallbackChanged() {
    if (_disposed) return;
    _recordSnapshotDeliveries();
    notifyListeners();
  }

  void _handleConnectivityChanged() {
    if (_connectivity.isOnline) {
      unawaited(recoverNow(reason: RecoveryReason.reconnect));
    } else {
      _setHealth(RealtimeHealthState.degraded);
      _reconcileFallbackAttachment();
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

  bool get _hasVisibleConsumer => _homeVisible || _sheetVisible;

  bool get _shouldRunFallbackPolling =>
      _fallbackPollingEnabled &&
      _hasVisibleConsumer &&
      (!_shouldSubscribe ||
          _health == RealtimeHealthState.degraded ||
          _health == RealtimeHealthState.disconnected);

  bool get _shouldExposeOffers =>
      _controller.userType == UserType.rider &&
      _controller.driverAvailable &&
      !_hasActiveRide;

  bool get _hasCurrentDesiredTopicChannel {
    final desiredTopic = _desiredTopic;
    return desiredTopic != null &&
        _channel != null &&
        _currentTopic == desiredTopic;
  }

  bool get _shouldForceRecoveryResubscribe {
    if (!_hasCurrentDesiredTopicChannel) return true;
    return _health == RealtimeHealthState.disconnected ||
        _health == RealtimeHealthState.degraded ||
        _health == RealtimeHealthState.stale;
  }

  bool get _isRealtimeHealthy =>
      _hasCurrentDesiredTopicChannel &&
      (_health == RealtimeHealthState.connected ||
          _health == RealtimeHealthState.connecting);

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
    _forceResubscribePending = _forceResubscribePending || forceResubscribe;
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
      await _teardownChannel(clearShadow: true);
      _setHealth(RealtimeHealthState.disconnected);
      _reconcileFallbackAttachment();
      return;
    }

    if (!forceResubscribe &&
        _channel != null &&
        _currentTopic == desiredTopic &&
        (_health == RealtimeHealthState.connected ||
            _health == RealtimeHealthState.connecting)) {
      return;
    }

    _cancelPendingRetry();
    await _teardownChannel(clearShadow: _currentTopic != desiredTopic);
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
            switch (event.type) {
              case DriverOfferEventType.created:
                _realtimeRemovedRideIds.remove(event.rideId);
                final offer = event.offer;
                if (offer != null) {
                  _shadowOffersByRideId[event.rideId] = offer;
                }
                _recordOfferDelivery(
                  source: DriverOfferDeliverySource.realtime,
                  rideId: event.rideId,
                  offerId: event.offerId,
                  eventId: event.eventId,
                  driverId: event.driverId,
                  createdAt: event.createdAt,
                );
                break;
              case DriverOfferEventType.withdrawn:
              case DriverOfferEventType.acceptedElsewhere:
                _shadowOffersByRideId.remove(event.rideId);
                _realtimeRemovedRideIds.add(event.rideId);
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
              _reconcileFallbackAttachment();
              _refreshFallbackNow(
                reason: DriverOffersFallbackActivationReason.channelError,
                resetBackoff: true,
              );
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
              _reconcileFallbackAttachment();
              _refreshFallbackNow(
                reason: DriverOffersFallbackActivationReason.timedOut,
                resetBackoff: true,
              );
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
              _reconcileFallbackAttachment();
              _refreshFallbackNow(
                reason: DriverOffersFallbackActivationReason.closed,
                resetBackoff: true,
              );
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
        _retryFailedSubscription(topic: topic, refreshAuth: refreshAuth),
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
        _refreshFallbackNow(
          reason: DriverOffersFallbackActivationReason.authRefresh,
          resetBackoff: true,
        );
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

  Future<void> _teardownChannel({bool clearShadow = false}) async {
    final client = _supabase.client;
    final channel = _channel;
    _channel = null;
    _currentTopic = null;
    if (clearShadow) {
      _shadowOffersByRideId.clear();
      _realtimeRemovedRideIds.clear();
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
    _reconcileFallbackAttachment();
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

  void _reconcileFallbackAttachment() {
    if (_disposed) return;
    if (!_fallbackPollingEnabled) {
      _detachFallbackPolling();
      return;
    }
    if (_shouldRunFallbackPolling) {
      if (_homeVisible && !_fallbackHomeAttached) {
        _fallbackPollingService.attachHomeView();
        _fallbackHomeAttached = true;
      } else if (!_homeVisible && _fallbackHomeAttached) {
        _fallbackPollingService.detachHomeView();
        _fallbackHomeAttached = false;
      }

      if (_sheetVisible && !_fallbackSheetAttached) {
        _fallbackPollingService.attachSheetView();
        _fallbackSheetAttached = true;
      } else if (!_sheetVisible && _fallbackSheetAttached) {
        _fallbackPollingService.detachSheetView();
        _fallbackSheetAttached = false;
      }
      return;
    }

    _detachFallbackPolling();
  }

  void _detachFallbackPolling() {
    if (_fallbackHomeAttached) {
      _fallbackPollingService.detachHomeView();
      _fallbackHomeAttached = false;
    }
    if (_fallbackSheetAttached) {
      _fallbackPollingService.detachSheetView();
      _fallbackSheetAttached = false;
    }
  }

  Future<void> _refreshInitialFallbackSnapshotIfNeeded() {
    if (_initialFallbackSnapshotAttempted) {
      return Future<void>.value();
    }
    _initialFallbackSnapshotAttempted = true;
    return _refreshFallbackSnapshotNow(
      reason: DriverOffersFallbackActivationReason.coldStart,
      resetBackoff: true,
      allowWhenRealtimeHealthy: true,
    );
  }

  void _refreshFallbackNow({
    required DriverOffersFallbackActivationReason reason,
    bool resetBackoff = true,
  }) {
    if (_disposed || !_fallbackPollingEnabled) return;
    _recordFallbackActivation(reason);
    _fallbackPollingService.refreshNow(resetBackoff: resetBackoff);
  }

  Future<void> _refreshFallbackSnapshotNow({
    required DriverOffersFallbackActivationReason reason,
    bool resetBackoff = true,
    bool allowWhenRealtimeHealthy = false,
  }) async {
    if (_disposed || !_fallbackPollingEnabled) return Future<void>.value();
    if (!allowWhenRealtimeHealthy && _isRealtimeHealthy) {
      return Future<void>.value();
    }
    _recordFallbackActivation(reason);
    await _fallbackPollingService.refreshSnapshotNow(
      resetBackoff: resetBackoff,
    );
    _recordSnapshotDeliveries();
  }

  DriverOffersFallbackActivationReason? _fallbackReasonForRecovery(
    RecoveryReason reason, {
    required bool forceResubscribe,
  }) {
    return switch (reason) {
      RecoveryReason.coldStart =>
        DriverOffersFallbackActivationReason.coldStart,
      RecoveryReason.reconnect =>
        DriverOffersFallbackActivationReason.networkReconnect,
      RecoveryReason.notification =>
        DriverOffersFallbackActivationReason.notificationTap,
      RecoveryReason.authRefresh =>
        DriverOffersFallbackActivationReason.authRefresh,
      RecoveryReason.manualRefresh =>
        DriverOffersFallbackActivationReason.manualRefresh,
      RecoveryReason.workerLagSuspicion =>
        DriverOffersFallbackActivationReason.sequenceGap,
      RecoveryReason.staleTimeout =>
        DriverOffersFallbackActivationReason.sequenceGap,
      RecoveryReason.appResume =>
        forceResubscribe
            ? DriverOffersFallbackActivationReason.sequenceGap
            : null,
    };
  }

  void _recordFallbackActivation(DriverOffersFallbackActivationReason reason) {
    if (_disposed) return;
    _lastFallbackActivationAt = DateTime.now();
    _lastFallbackActivationReason = reason.label;
    debugPrint(
      '[DriverOffersRealtimeService] fallback activation reason=${reason.label} health=$_health topic=$_currentTopic',
    );
  }

  void _recordSnapshotDeliveries() {
    if (!_fallbackPollingEnabled || !_shouldExposeOffers) return;
    for (final offer in _fallbackPollingService.offers) {
      _recordOfferDelivery(
        source: DriverOfferDeliverySource.snapshot,
        rideId: offer.id,
        offerId: offer.id,
      );
    }
  }

  void _recordOfferDelivery({
    required DriverOfferDeliverySource source,
    required String rideId,
    required String offerId,
    String? eventId,
    String? driverId,
    DateTime? createdAt,
  }) {
    if (_disposed) return;
    final normalizedRideId = rideId.trim();
    if (normalizedRideId.isEmpty) return;
    final normalizedOfferId = _normalizeOfferId(
      rideId: normalizedRideId,
      offerId: offerId,
    );
    final normalizedDriverId = _optionalTrim(driverId);
    final normalizedEventId = _normalizeEventId(
      eventId: eventId,
      offerId: normalizedOfferId,
    );
    final offerKey = _offerKey(
      rideId: normalizedRideId,
      offerId: normalizedOfferId,
      driverId: normalizedDriverId,
    );
    if (normalizedEventId != null) {
      _processedDeliveryEventIds.add(normalizedEventId);
    }

    final now = DateTime.now();
    final existing = _deliveryMetadataByOfferKey[offerKey];
    if (existing == null) {
      _deliveryMetadataByOfferKey[offerKey] = DriverOfferDeliveryMetadata(
        offerKey: offerKey,
        rideId: normalizedRideId,
        offerId: normalizedOfferId,
        arrivedBy: source,
        firstSeenAt: now,
        lastUpdatedAt: now,
        eventId: normalizedEventId,
        driverId: normalizedDriverId,
        createdAt: createdAt,
        confirmedBySnapshotAt: source == DriverOfferDeliverySource.snapshot
            ? now
            : null,
      );
      return;
    }

    _deliveryMetadataByOfferKey[offerKey] = existing.copyWith(
      lastUpdatedAt: now,
      eventId: normalizedEventId ?? existing.eventId,
      driverId: normalizedDriverId ?? existing.driverId,
      createdAt: createdAt ?? existing.createdAt,
      confirmedBySnapshotAt: source == DriverOfferDeliverySource.snapshot
          ? now
          : existing.confirmedBySnapshotAt,
    );
  }

  String _normalizeOfferId({required String rideId, String? offerId}) {
    final normalizedOfferId = _optionalTrim(offerId);
    return normalizedOfferId ?? rideId;
  }

  String? _normalizeEventId({String? eventId, required String offerId}) {
    final normalized = _optionalTrim(eventId);
    return normalized ?? 'offer.created:$offerId';
  }

  String _offerKey({
    required String rideId,
    required String offerId,
    String? driverId,
  }) {
    final normalizedDriverId = _optionalTrim(driverId);
    if (normalizedDriverId != null) {
      return '$offerId|$normalizedDriverId';
    }
    return offerId.isNotEmpty ? offerId : rideId;
  }

  String? _optionalTrim(String? value) {
    final trimmed = (value ?? '').trim();
    return trimmed.isEmpty ? null : trimmed;
  }
}
