import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/foundation.dart';
import 'package:supabase_flutter/supabase_flutter.dart';

import '../models/realtime/realtime_health_state.dart';
import '../models/realtime/recovery_reason.dart';
import '../models/realtime/ride_state_event.dart';
import '../models/driver_location.dart';
import '../models/ride_offer.dart';
import '../models/ride_request.dart';
import '../models/ride_session.dart';
import 'connectivity_service.dart';
import 'ride_service.dart';
import 'ride_state_ordering.dart';
import 'ride_recovery_cache_policy.dart';
import 'ride_session_service.dart';
import 'supabase_auth_bridge.dart';
import 'supabase_client_service.dart';
import 'sync_service.dart';

enum RideRealtimeSubscriptionState {
  notStarted,
  couldNotStart,
  starting,
  subscribed,
  failed,
  disconnected,
}

enum RideRealtimeRecoveryTrigger {
  coldStart,
  appResume,
  notification,
  channelError,
  timedOut,
  closed,
  networkReconnect,
  authRefresh,
  manualRefresh,
  workerLagSuspicion,
}

extension RideRealtimeSubscriptionStateX on RideRealtimeSubscriptionState {
  String get label => switch (this) {
    RideRealtimeSubscriptionState.notStarted => 'not_started',
    RideRealtimeSubscriptionState.couldNotStart => 'could_not_start',
    RideRealtimeSubscriptionState.starting => 'starting',
    RideRealtimeSubscriptionState.subscribed => 'subscribed',
    RideRealtimeSubscriptionState.failed => 'failed',
    RideRealtimeSubscriptionState.disconnected => 'disconnected',
  };
}

extension RideRealtimeRecoveryTriggerX on RideRealtimeRecoveryTrigger {
  String get label => switch (this) {
    RideRealtimeRecoveryTrigger.coldStart => 'cold_start',
    RideRealtimeRecoveryTrigger.appResume => 'app_resume',
    RideRealtimeRecoveryTrigger.notification => 'notification',
    RideRealtimeRecoveryTrigger.channelError => 'channel_error',
    RideRealtimeRecoveryTrigger.timedOut => 'timed_out',
    RideRealtimeRecoveryTrigger.closed => 'closed',
    RideRealtimeRecoveryTrigger.networkReconnect => 'network_reconnect',
    RideRealtimeRecoveryTrigger.authRefresh => 'auth_refresh',
    RideRealtimeRecoveryTrigger.manualRefresh => 'manual_refresh',
    RideRealtimeRecoveryTrigger.workerLagSuspicion => 'worker_lag_suspicion',
  };
}

class RideRealtimeService extends ChangeNotifier {
  RideRealtimeService({
    bool autoStart = true,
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
    if (autoStart) start();
  }

  bool _started = false;

  void stop() {
    if (!_started) return;
    _started = false;
    _authBridge?.removeListener(_handleDependenciesChanged);
    _rideSessionService.removeListener(_handleDependenciesChanged);
    _connectivity.removeListener(_handleConnectivityChanged);
    _cancelPendingRetry();
    _cancelStudentFallbackTimer();
    _cancelRiderActiveRecoveryTimer();
    unawaited(_teardownChannel());
  }

  void start() {
    if (_started || _disposed) return;
    _started = true;
    _lastObservedAuthRefreshGeneration =
        _authBridge?.successfulRefreshGeneration ?? 0;
    _authBridge?.addListener(_handleDependenciesChanged);
    _rideSessionService.addListener(_handleDependenciesChanged);
    _connectivity.addListener(_handleConnectivityChanged);
    unawaited(_reconcileSubscription());
    _reconcileStudentFallbackSupervisor();
    _reconcileRiderActiveRecoveryTimer();
  }

  static const Duration _retryBaseDelay = Duration(seconds: 1);
  static const Duration _retryMaxDelay = Duration(seconds: 30);
  static const Duration _retryJitterMaxDelay = Duration(seconds: 3);
  static const int _maxRetryBackoffExponent = 5;
  static const Duration _riderActiveRecoveryInterval = Duration(seconds: 30);
  static const Duration _studentFallbackPollInterval = Duration(seconds: 25);
  static const Duration _studentFallbackPollJitterMax = Duration(seconds: 10);
  static const bool _snapshotFallbackEnabled = bool.fromEnvironment(
    'UNIRIDE_RIDE_STATE_SNAPSHOT_FALLBACK_ENABLED',
    defaultValue: true,
  );

  final SupabaseClientService _supabase;
  final SupabaseAuthBridge? _authBridge;
  final RideSessionService _rideSessionService;
  final SyncService _syncService;
  final RideService _rideService;
  final ConnectivityService _connectivity;
  final math.Random _retryJitter = math.Random();

  RealtimeChannel? _channel;
  Timer? _subscribeRetryTimer;
  Timer? _riderActiveRecoveryTimer;
  Timer? _studentFallbackTimer;
  RealtimeHealthState _health = RealtimeHealthState.disconnected;
  bool _disposed = false;
  bool _hasLiveSubscription = false;
  String? _currentTopic;
  String? _activeRideId;
  DateTime? _lastEventAt;
  RecoveryReason? _lastRecoveryReason;
  RideRealtimeRecoveryTrigger? _lastRecoveryTrigger;
  RideRealtimeSubscriptionState _subscriptionState =
      RideRealtimeSubscriptionState.notStarted;
  String _subscriptionMessage = 'service_created';
  DateTime? _lastRealtimeDeliveryAt;
  String _lastRealtimeDeliveryMessage = 'no_realtime_delivery_observed';
  DateTime? _lastRealtimeFailureAt;
  String _lastRealtimeFailureMessage = 'no_realtime_failure_observed';
  String _lastSnapshotRecoveryMessage = 'snapshot_recovery_not_attempted';
  DriverLocation? _activeDriverLocation;
  bool _studentFallbackPollInFlight = false;
  String? _lastRiderExitStatus;
  final Map<String, int> _lastAppliedStateVersionByRideId = {};
  final Map<String, int> _lastAppliedUpdatedAtByRideId = {};
  final Map<String, String> _lastPassengerScopedPaymentRecoveryKeyByRideId = {};
  _RideRealtimePendingRecovery? _pendingRecovery;
  Completer<void>? _recoveryCompleter;
  int _consecutiveSubscribeFailures = 0;
  int _subscribeAttemptCounter = 0;
  int _lastObservedAuthRefreshGeneration = 0;
  bool _recovering = false;

  RealtimeHealthState get health => _health;
  String? get activeRideId => _activeRideId;
  DateTime? get lastEventAt => _lastEventAt;
  RecoveryReason? get lastRecoveryReason => _lastRecoveryReason;
  String? get lastRecoveryTrigger => _lastRecoveryTrigger?.label;
  RideRealtimeSubscriptionState get subscriptionState => _subscriptionState;
  String get subscriptionMessage => _subscriptionMessage;
  String? get currentTopic => _currentTopic;
  DateTime? get lastRealtimeDeliveryAt => _lastRealtimeDeliveryAt;
  String get lastRealtimeDeliveryMessage => _lastRealtimeDeliveryMessage;
  DateTime? get lastRealtimeFailureAt => _lastRealtimeFailureAt;
  String get lastRealtimeFailureMessage => _lastRealtimeFailureMessage;
  bool get snapshotFallbackEnabled => _snapshotFallbackEnabled;
  String get lastSnapshotRecoveryMessage => _lastSnapshotRecoveryMessage;
  DriverLocation? get activeDriverLocation => _activeDriverLocation;
  bool get studentFallbackPollingActive =>
      _studentFallbackTimer != null || _studentFallbackPollInFlight;
  String? get lastRiderExitStatus => _lastRiderExitStatus;

  Future<void> handleAppResumed() async {
    if (!_started) return;
    if (!_shouldRecoverOnAppResume) return;
    await recoverNow(reason: RecoveryReason.appResume);
  }

  Future<void> recoverNow({
    required RecoveryReason reason,
    String? rideIdOverride,
    bool resubscribe = true,
    RideRealtimeRecoveryTrigger? recoveryTrigger,
  }) async {
    if (_disposed) return;
    final request = _RideRealtimePendingRecovery(
      reason: reason,
      rideIdOverride: rideIdOverride,
      resubscribe: resubscribe,
      recoveryTrigger: recoveryTrigger,
    );
    if (_recovering) {
      _queuePendingRecovery(request);
      await _recoveryCompleter?.future;
      return;
    }

    _recovering = true;
    _recoveryCompleter = Completer<void>();
    var next = request;
    try {
      while (!_disposed) {
        await _recoverOnce(next);
        final pending = _pendingRecovery;
        if (pending == null) break;
        _pendingRecovery = null;
        next = pending;
      }
    } finally {
      _recovering = false;
      final completer = _recoveryCompleter;
      _recoveryCompleter = null;
      if (completer != null && !completer.isCompleted) {
        completer.complete();
      }
      notifyListeners();
    }
  }

  Future<void> _recoverOnce(_RideRealtimePendingRecovery request) async {
    _lastRecoveryReason = request.reason;
    _lastRecoveryTrigger =
        request.recoveryTrigger ?? _triggerForRecoveryReason(request.reason);
    final rideId = (request.rideIdOverride ?? _sessionRideId)?.trim();
    if (rideId == null || rideId.isEmpty) return;

    if (request.resubscribe) {
      await _reconcileSubscription(forceResubscribe: _shouldForceResubscribe);
    }

    if (_isSubscribedToDesiredRide &&
        !_shouldAllowSnapshotRecoveryWhileSubscribed(request.reason)) {
      _recordSnapshotRecoverySkipped(rideId, reason: 'realtime_subscribed');
      return;
    }

    if (!_connectivity.isOnline) {
      _setHealth(RealtimeHealthState.degraded);
      return;
    }

    if (!_snapshotFallbackEnabled) {
      _recordSnapshotRecoverySkipped(
        rideId,
        reason: 'snapshot_fallback_disabled',
      );
      _setHealth(
        _shouldSubscribe && !_hasLiveSubscription
            ? RealtimeHealthState.degraded
            : RealtimeHealthState.connected,
      );
      return;
    }

    _recovering = true;
    _setHealth(RealtimeHealthState.recovering);
    try {
      final session = _rideSessionService.current;
      if (_shouldRunStudentSnapshotRecovery(session, request, rideId)) {
        await _runStudentSnapshotRecovery(
          rideId: rideId,
          source: request.reason.label,
          reason: request.reason,
        );
      } else if (session?.role == RideSessionRole.rider) {
        final snapshot = await _rideService.fetchCurrentDriverRide();
        if (snapshot == null) {
          _lastRiderExitStatus = null;
          _activeDriverLocation = null;
          await _rideSessionService.clear();
          _setHealth(RealtimeHealthState.disconnected);
          return;
        }
        if (_isRiderActiveStatus(snapshot.status)) {
          if (_shouldApplyRideStateSnapshot(snapshot)) {
            _lastRiderExitStatus = null;
            await _mergeRiderSnapshot(snapshot);
            _mergeDriverLocation(snapshot.driverLocation);
          }
        } else {
          _lastRiderExitStatus = snapshot.status.trim().toLowerCase();
          _activeDriverLocation = null;
          await _rideSessionService.clear();
          _setHealth(RealtimeHealthState.disconnected);
          return;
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
    }
  }

  bool _shouldRunStudentSnapshotRecovery(
    RideSession? session,
    _RideRealtimePendingRecovery request,
    String rideId,
  ) {
    if (session?.role == RideSessionRole.student) return true;
    if (session != null) return false;

    final overrideRideId = request.rideIdOverride?.trim();
    if (overrideRideId == null || overrideRideId.isEmpty) return false;
    return overrideRideId == rideId;
  }

  Future<void> _runStudentSnapshotRecovery({
    required String rideId,
    required String source,
    required RecoveryReason reason,
  }) async {
    await _syncService.load(rideId);
    await _syncService.syncPending();
    final cached = _syncService.cached(rideId);
    final refreshedRecently = _syncService.wasRideRefreshedRecently(
      rideId,
      window: RideRecoveryCachePolicy.automaticRecoveryFreshnessWindow,
    );
    if (RideRecoveryCachePolicy.shouldUseCachedStudentSnapshot(
      reason: reason,
      hasCachedRide: cached != null,
      refreshedRecently: refreshedRecently,
    )) {
      final cachedStatus = cached?.status ?? 'unknown';
      _lastSnapshotRecoveryMessage =
          'snapshot_recovery_skipped source=$source rideId=$rideId reason=fresh_cache status=$cachedStatus windowMs=${RideRecoveryCachePolicy.automaticRecoveryFreshnessWindow.inMilliseconds}';
      notifyListeners();
      return;
    }

    RideRequest? recovered;
    final snapshot = await _rideService.fetchRideStatus(rideId: rideId);
    recovered = await _syncService.upsertRemoteRide(snapshot);
    _mergeDriverLocation(snapshot.driverLocation);
    final status = recovered?.status ?? snapshot.status;
    _lastSnapshotRecoveryMessage =
        'snapshot_recovery_succeeded source=$source rideId=$rideId status=$status';
    notifyListeners();
  }

  void _queuePendingRecovery(_RideRealtimePendingRecovery request) {
    final current = _pendingRecovery;
    if (current != null &&
        _recoveryPriority(current.reason) > _recoveryPriority(request.reason)) {
      return;
    }
    _pendingRecovery = request;
  }

  int _recoveryPriority(RecoveryReason reason) {
    return switch (reason) {
      RecoveryReason.notification => 5,
      RecoveryReason.authRefresh || RecoveryReason.reconnect => 4,
      RecoveryReason.manualRefresh || RecoveryReason.coldStart => 3,
      RecoveryReason.workerLagSuspicion || RecoveryReason.staleTimeout => 2,
      RecoveryReason.appResume => 1,
    };
  }

  bool _shouldAllowSnapshotRecoveryWhileSubscribed(RecoveryReason reason) {
    return reason == RecoveryReason.manualRefresh ||
        reason == RecoveryReason.workerLagSuspicion ||
        reason == RecoveryReason.staleTimeout ||
        reason == RecoveryReason.notification;
  }

  @override
  void dispose() {
    if (_disposed) return;
    _disposed = true;
    _authBridge?.removeListener(_handleDependenciesChanged);
    _rideSessionService.removeListener(_handleDependenciesChanged);
    _connectivity.removeListener(_handleConnectivityChanged);
    _cancelPendingRetry();
    _cancelStudentFallbackTimer();
    _cancelRiderActiveRecoveryTimer();
    unawaited(_teardownChannel());
    super.dispose();
  }

  void _handleDependenciesChanged() {
    if (!_started) return;
    if (_recoverAfterSuccessfulAuthRefreshIfNeeded()) {
      _reconcileStudentFallbackSupervisor();
      _reconcileRiderActiveRecoveryTimer();
      return;
    }
    unawaited(_reconcileSubscription());
    _reconcileStudentFallbackSupervisor();
    _reconcileRiderActiveRecoveryTimer();
  }

  bool _recoverAfterSuccessfulAuthRefreshIfNeeded() {
    final authBridge = _authBridge;
    if (authBridge == null) return false;
    final generation = authBridge.successfulRefreshGeneration;
    if (generation <= _lastObservedAuthRefreshGeneration) return false;
    _lastObservedAuthRefreshGeneration = generation;
    if (authBridge.lastSuccessfulRefreshReason != RecoveryReason.authRefresh) {
      return false;
    }
    if (!_shouldRecoverAfterAuthRefresh) return false;
    unawaited(recoverNow(reason: RecoveryReason.authRefresh));
    return true;
  }

  void _handleConnectivityChanged() {
    if (!_started) return;
    if (_connectivity.isOnline) {
      unawaited(recoverNow(reason: RecoveryReason.reconnect));
    } else {
      _setHealth(RealtimeHealthState.degraded);
    }
    _reconcileStudentFallbackSupervisor();
    _reconcileRiderActiveRecoveryTimer();
  }

  bool get _shouldSubscribe =>
      _started &&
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

  bool get _hasCurrentDesiredTopicChannel {
    final desiredTopic = _desiredTopic;
    return desiredTopic != null &&
        _channel != null &&
        _currentTopic == desiredTopic;
  }

  bool get _isSubscribedToDesiredRide {
    final desiredTopic = _desiredTopic;
    return desiredTopic != null &&
        _channel != null &&
        _currentTopic == desiredTopic &&
        _hasLiveSubscription &&
        _subscriptionState == RideRealtimeSubscriptionState.subscribed &&
        _health == RealtimeHealthState.connected;
  }

  bool get _hasStudentRideSession {
    final session = _rideSessionService.current;
    return session?.role == RideSessionRole.student &&
        (session?.rideId.trim().isNotEmpty ?? false);
  }

  bool get _shouldRunStudentFallbackSupervisor =>
      _started &&
      !_disposed &&
      _snapshotFallbackEnabled &&
      _connectivity.isOnline &&
      _hasStudentRideSession &&
      !_isSubscribedToDesiredRide;

  bool get _shouldForceResubscribe {
    if (!_hasCurrentDesiredTopicChannel) return true;
    return _health == RealtimeHealthState.disconnected ||
        _health == RealtimeHealthState.degraded ||
        _health == RealtimeHealthState.stale;
  }

  bool get _shouldRecoverOnAppResume {
    if (_disposed || !_connectivity.isOnline || _sessionRideId == null) {
      return false;
    }
    if (!_hasCurrentDesiredTopicChannel) return true;
    if (!_hasLiveSubscription) return true;
    return _health == RealtimeHealthState.disconnected ||
        _health == RealtimeHealthState.degraded ||
        _health == RealtimeHealthState.stale;
  }

  bool get _shouldRecoverAfterAuthRefresh {
    if (_disposed || !_connectivity.isOnline || _sessionRideId == null) {
      return false;
    }
    if (!_hasCurrentDesiredTopicChannel) return true;
    if (!_hasLiveSubscription) return true;
    return _health == RealtimeHealthState.disconnected ||
        _health == RealtimeHealthState.degraded ||
        _health == RealtimeHealthState.stale;
  }

  Future<void> _reconcileSubscription({bool forceResubscribe = false}) async {
    if (_disposed) return;
    final desiredTopic = _shouldSubscribe ? _desiredTopic : null;
    if (desiredTopic == null) {
      _cancelPendingRetry();
      _consecutiveSubscribeFailures = 0;
      _setSubscriptionState(
        _shouldSubscribe
            ? RideRealtimeSubscriptionState.couldNotStart
            : RideRealtimeSubscriptionState.notStarted,
        _shouldSubscribe ? _couldNotStartMessage() : _notStartedMessage(),
      );
      await _teardownChannel();
      _activeRideId = null;
      _activeDriverLocation = null;
      _setHealth(RealtimeHealthState.disconnected);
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
    await _teardownChannel();
    if (_disposed || !_shouldSubscribe || _desiredTopic != desiredTopic) return;
    if (_channel != null && _currentTopic == desiredTopic) return;
    final client = _supabase.client;
    if (client == null) {
      _setSubscriptionState(
        RideRealtimeSubscriptionState.couldNotStart,
        'supabase_client_missing',
      );
      return;
    }

    _activeRideId = _sessionRideId;
    _currentTopic = desiredTopic;
    _setHealth(RealtimeHealthState.connecting);
    final subscribeAttempt = ++_subscribeAttemptCounter;
    _setSubscriptionState(
      RideRealtimeSubscriptionState.starting,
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
            final decoded = RideStateEvent.decodeBroadcastPayload(payload);
            if (decoded == null) {
              _recordRealtimeFailure(
                'ride_state_broadcast_unrecognized payloadKeys=${_payloadKeys(payload)}',
              );
              notifyListeners();
              return;
            }
            final event = RideStateEvent.fromBroadcast(
              eventName: decoded.eventName,
              payload: decoded.payload,
            );
            if (event == null) {
              _recordRealtimeFailure(
                'ride_state_broadcast_ignored event=${decoded.eventName} payloadKeys=${_payloadKeys(decoded.payload)}',
              );
              notifyListeners();
              return;
            }
            _lastEventAt = DateTime.now();
            final snapshot = event.snapshot;
            _recordRealtimeDelivery(
              snapshot == null
                  ? 'ride_state_broadcast_received event=${decoded.eventName} rideId=${event.rideId}'
                  : 'ride_state_broadcast_received event=${decoded.eventName} rideId=${snapshot.rideId} status=${snapshot.status}',
            );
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
              _consecutiveSubscribeFailures = 0;
              _cancelPendingRetry();
              _cancelStudentFallbackTimer();
              _hasLiveSubscription = true;
              _lastEventAt = DateTime.now();
              _setHealth(RealtimeHealthState.connected);
              _setSubscriptionState(
                RideRealtimeSubscriptionState.subscribed,
                'ride realtime subscribed successfully attempt=$subscribeAttempt topic=$desiredTopic',
              );
              break;
            case RealtimeSubscribeStatus.channelError:
              _recordRealtimeFailure(
                'RealtimeSubscribeStatus.channelError attempt=$subscribeAttempt topic=$desiredTopic error=$error',
              );
              _setSubscriptionState(
                RideRealtimeSubscriptionState.failed,
                'RealtimeSubscribeStatus.channelError attempt=$subscribeAttempt topic=$desiredTopic error=$error',
              );
              _hasLiveSubscription = false;
              _setHealth(RealtimeHealthState.degraded);
              unawaited(
                _recoverAfterSubscribeFailure(
                  trigger: RideRealtimeRecoveryTrigger.channelError,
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
                RideRealtimeSubscriptionState.failed,
                'RealtimeSubscribeStatus.timedOut attempt=$subscribeAttempt topic=$desiredTopic error=$error',
              );
              _hasLiveSubscription = false;
              _setHealth(RealtimeHealthState.degraded);
              unawaited(
                _recoverAfterSubscribeFailure(
                  trigger: RideRealtimeRecoveryTrigger.timedOut,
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
                RideRealtimeSubscriptionState.disconnected,
                'RealtimeSubscribeStatus.closed attempt=$subscribeAttempt topic=$desiredTopic error=$error',
              );
              _hasLiveSubscription = false;
              _setHealth(RealtimeHealthState.disconnected);
              if (_shouldSubscribe) {
                unawaited(
                  _recoverAfterSubscribeFailure(
                    trigger: RideRealtimeRecoveryTrigger.closed,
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

  Future<void> _applyRideEvent(RideStateEvent event) async {
    if (_disposed) return;
    final session = _rideSessionService.current;
    if (session == null) {
      _recordRealtimeFailure(
        'ride_state_broadcast_ignored event=${event.eventName} rideId=${event.rideId} reason=no_active_session',
      );
      notifyListeners();
      return;
    }
    if (session.rideId != event.rideId) {
      _recordRealtimeFailure(
        'ride_state_broadcast_ignored event=${event.eventName} rideId=${event.rideId} reason=ride_mismatch currentRideId=${session.rideId}',
      );
      notifyListeners();
      return;
    }

    final driverLocation = event.driverLocation;
    if (driverLocation != null) {
      _mergeDriverLocation(driverLocation);
      _lastRealtimeDeliveryAt = DateTime.now();
      _lastRealtimeDeliveryMessage =
          'driver_location_updated rideId=${event.rideId} sampledAt=${driverLocation.sampledAtMs ?? 'unknown'}';
      notifyListeners();
      return;
    }

    final snapshot = event.snapshot;
    if (snapshot == null) return;
    if (!_shouldApplyRideStateSnapshot(snapshot)) {
      return;
    }

    if (session.role == RideSessionRole.student) {
      await _syncService.upsertRemoteRide(snapshot);
      _mergeDriverLocation(snapshot.driverLocation);
      final paymentRecoveryKey = _passengerScopedScheduledPaymentRecoveryKey(
        snapshot,
      );
      if (_shouldRecoverPassengerScopedScheduledPayment(snapshot) &&
          paymentRecoveryKey != null &&
          _lastPassengerScopedPaymentRecoveryKeyByRideId[event.rideId] !=
              paymentRecoveryKey) {
        _lastPassengerScopedPaymentRecoveryKeyByRideId[event.rideId] =
            paymentRecoveryKey;
        unawaited(
          recoverNow(
            reason: RecoveryReason.notification,
            rideIdOverride: event.rideId,
            resubscribe: false,
            recoveryTrigger: RideRealtimeRecoveryTrigger.notification,
          ),
        );
      }
    } else if (session.role == RideSessionRole.rider) {
      await _applyRiderSnapshot(snapshot);
    }
    notifyListeners();
  }

  void _mergeDriverLocation(DriverLocation? next) {
    if (next == null) return;
    final current = _activeDriverLocation;
    if (current != null &&
        _locationTimestamp(next) < _locationTimestamp(current)) {
      return;
    }
    _activeDriverLocation = next;
  }

  String _payloadKeys(Map<String, dynamic> payload) {
    final keys = payload.keys.map((key) => key.toString()).toList()..sort();
    return keys.isEmpty ? 'none' : keys.join(',');
  }

  int _locationTimestamp(DriverLocation location) {
    return location.receivedAtMs ?? location.sampledAtMs ?? 0;
  }

  bool _shouldApplyRideStateSnapshot(RideStatusSnapshot snapshot) {
    final rideId = snapshot.rideId.trim();
    if (rideId.isEmpty) return false;

    final shouldApply = RideStateOrdering.shouldApply(
      currentStateVersion:
          _lastAppliedStateVersionByRideId[rideId] ??
          (_rideSessionService.current?.rideId == rideId
              ? _rideSessionService.current?.stateVersion
              : null),
      currentUpdatedAt:
          _lastAppliedUpdatedAtByRideId[rideId] ??
          (_rideSessionService.current?.rideId == rideId
              ? _rideSessionService.current?.remoteUpdatedAtMs
              : null),
      incomingStateVersion: snapshot.stateVersion,
      incomingUpdatedAt: snapshot.updatedAt,
    );
    if (!shouldApply) return false;

    final stateVersion = snapshot.stateVersion;
    if (stateVersion != null) {
      _lastAppliedStateVersionByRideId[rideId] = stateVersion;
    }
    if (snapshot.payableAmountNaira != null) {
      _lastPassengerScopedPaymentRecoveryKeyByRideId.remove(rideId);
    }
    final updatedAt = snapshot.updatedAt;
    if (updatedAt != null) {
      _lastAppliedUpdatedAtByRideId[rideId] = updatedAt;
    }
    return true;
  }

  String? _passengerScopedScheduledPaymentRecoveryKey(
    RideStatusSnapshot snapshot,
  ) {
    if (!_shouldRecoverPassengerScopedScheduledPayment(snapshot)) return null;
    return [
      snapshot.status.trim().toLowerCase(),
      snapshot.fareCalculatedAt ?? -1,
      snapshot.updatedAt ?? -1,
    ].join(':');
  }

  bool _shouldRecoverPassengerScopedScheduledPayment(
    RideStatusSnapshot snapshot,
  ) {
    final rideType = snapshot.rideType?.trim().toLowerCase();
    final scheduleType = snapshot.scheduleType?.trim().toLowerCase();
    final status = snapshot.status.trim().toLowerCase();
    final hasFareOutcome =
        snapshot.fareCalculatedAt != null ||
        (snapshot.fareMessage?.trim().isNotEmpty ?? false);

    return rideType == RideRequest.rideTypeShared &&
        scheduleType == RideRequest.scheduleTypeScheduled &&
        status == RideRequest.statusAccepted &&
        hasFareOutcome &&
        snapshot.payableAmountNaira == null;
  }

  Future<void> _applyRiderSnapshot(RideStatusSnapshot snapshot) async {
    if (_isRiderActiveStatus(snapshot.status)) {
      _lastRiderExitStatus = null;
      await _mergeRiderSnapshot(snapshot);
      _mergeDriverLocation(snapshot.driverLocation);
      return;
    }

    _lastRiderExitStatus = snapshot.status.trim().toLowerCase();
    _activeDriverLocation = null;
    await _rideSessionService.clear();
    _setHealth(RealtimeHealthState.disconnected);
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

    await _rideSessionService.saveRiderActive(
      offer: offer,
      studentName: _normalize(snapshot.studentName) ?? existing?.studentName,
      studentPhone: _normalize(snapshot.studentPhone) ?? existing?.studentPhone,
      scheduledTimeLabel:
          _normalize(snapshot.scheduledTimeLabel) ??
          existing?.scheduledTimeLabel,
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
      stateVersion: snapshot.stateVersion,
      remoteUpdatedAtMs: snapshot.updatedAt,
    );
  }

  Future<void> _recoverAfterSubscribeFailure({
    required RideRealtimeRecoveryTrigger trigger,
    required String topic,
    required int subscribeAttempt,
    required bool refreshAuth,
  }) async {
    if (_disposed || !_shouldSubscribe || _desiredTopic != topic) return;
    _lastRecoveryTrigger = trigger;
    await recoverNow(
      reason: _recoveryReasonForTrigger(trigger),
      resubscribe: false,
      recoveryTrigger: trigger,
    );
    if (_disposed || !_shouldSubscribe || _desiredTopic != topic) return;
    _scheduleSubscribeRetry(
      topic: topic,
      subscribeAttempt: subscribeAttempt,
      refreshAuth: refreshAuth,
    );
  }

  void _scheduleSubscribeRetry({
    required String topic,
    required int subscribeAttempt,
    required bool refreshAuth,
  }) {
    if (_disposed || !_shouldSubscribe || _desiredTopic != topic) return;
    _consecutiveSubscribeFailures += 1;
    final delay = _retryDelayForFailureCount(_consecutiveSubscribeFailures);
    debugPrint(
      '[RideRealtimeService] scheduling subscribe retry attempt=$subscribeAttempt failures=$_consecutiveSubscribeFailures delayMs=${delay.inMilliseconds} topic=$topic refreshAuth=$refreshAuth',
    );
    _subscribeRetryTimer?.cancel();
    _subscribeRetryTimer = Timer(delay, () {
      _subscribeRetryTimer = null;
      if (_disposed || !_shouldSubscribe || _desiredTopic != topic) return;
      unawaited(
        _retryFailedSubscription(topic: topic, refreshAuth: refreshAuth),
      );
    });
  }

  Future<void> _retryFailedSubscription({
    required String topic,
    required bool refreshAuth,
  }) async {
    if (_disposed || !_shouldSubscribe || _desiredTopic != topic) return;
    if (refreshAuth) {
      final refreshed =
          await _authBridge?.refreshNow(
            forceRefresh: true,
            reason: RecoveryReason.authRefresh,
          ) ??
          false;
      if (!refreshed ||
          _disposed ||
          !_shouldSubscribe ||
          _desiredTopic != topic) {
        _lastRecoveryTrigger = RideRealtimeRecoveryTrigger.authRefresh;
        return;
      }
    }
    await _reconcileSubscription(forceResubscribe: true);
  }

  Duration _retryDelayForFailureCount(int failureCount) {
    final exponent = failureCount <= 1 ? 0 : failureCount - 1;
    final cappedExponent = exponent > _maxRetryBackoffExponent
        ? _maxRetryBackoffExponent
        : exponent;
    final multiplier = 1 << cappedExponent;
    final rawMs = _retryBaseDelay.inMilliseconds * multiplier;
    final cappedMs = rawMs > _retryMaxDelay.inMilliseconds
        ? _retryMaxDelay.inMilliseconds
        : rawMs;
    final jitterMs = _retryJitter.nextInt(
      _retryJitterMaxDelay.inMilliseconds + 1,
    );
    return Duration(milliseconds: cappedMs + jitterMs);
  }

  void _recordRealtimeDelivery(String message) {
    if (_disposed) return;
    _lastRealtimeDeliveryAt = DateTime.now();
    final normalized = message.trim().isEmpty
        ? 'realtime_delivery_observed'
        : message.trim();
    if (_lastRealtimeDeliveryMessage == normalized) return;
    _lastRealtimeDeliveryMessage = normalized;
  }

  void _recordRealtimeFailure(String message) {
    if (_disposed) return;
    _lastRealtimeFailureAt = DateTime.now();
    final normalized = message.trim().isEmpty
        ? 'realtime_failure_observed'
        : message.trim();
    if (_lastRealtimeFailureMessage == normalized) return;
    _lastRealtimeFailureMessage = normalized;
  }

  void _cancelPendingRetry() {
    _subscribeRetryTimer?.cancel();
    _subscribeRetryTimer = null;
  }

  void _reconcileStudentFallbackSupervisor() {
    if (!_shouldRunStudentFallbackSupervisor) {
      _cancelStudentFallbackTimer();
      return;
    }
    _scheduleStudentFallbackPoll();
  }

  void _scheduleStudentFallbackPoll({Duration? delay}) {
    if (!_shouldRunStudentFallbackSupervisor || _studentFallbackTimer != null) {
      return;
    }

    _studentFallbackTimer = Timer(delay ?? _studentFallbackPollDelay(), () {
      _studentFallbackTimer = null;
      unawaited(_runStudentFallbackSupervisorTick());
    });
  }

  Future<void> _runStudentFallbackSupervisorTick() async {
    if (!_shouldRunStudentFallbackSupervisor) return;

    final rideId = _sessionRideId;
    final desiredTopic = _desiredTopic;
    if (rideId == null || desiredTopic == null) return;

    if (_subscribeRetryTimer == null &&
        _health != RealtimeHealthState.connecting &&
        _subscriptionState != RideRealtimeSubscriptionState.starting) {
      await _reconcileSubscription(forceResubscribe: _shouldForceResubscribe);
    }

    if (!_shouldRunStudentFallbackSupervisor) return;

    if (!_studentFallbackPollInFlight) {
      _studentFallbackPollInFlight = true;
      try {
        await _runStudentSnapshotRecovery(
          rideId: rideId,
          source: 'fallback_poll',
          reason: RecoveryReason.workerLagSuspicion,
        );
      } catch (error) {
        _lastSnapshotRecoveryMessage =
            'snapshot_recovery_failed source=fallback_poll rideId=$rideId error=$error';
        debugPrint('[RideRealtimeService] $_lastSnapshotRecoveryMessage');
        notifyListeners();
        _setHealth(RealtimeHealthState.degraded);
      } finally {
        _studentFallbackPollInFlight = false;
      }
    }

    if (_shouldRunStudentFallbackSupervisor) {
      _scheduleStudentFallbackPoll();
    }
  }

  Duration _studentFallbackPollDelay() {
    final jitterMs = _retryJitter.nextInt(
      _studentFallbackPollJitterMax.inMilliseconds + 1,
    );
    return Duration(
      milliseconds: _studentFallbackPollInterval.inMilliseconds + jitterMs,
    );
  }

  void _cancelStudentFallbackTimer() {
    _studentFallbackTimer?.cancel();
    _studentFallbackTimer = null;
  }

  void _reconcileRiderActiveRecoveryTimer() {
    if (!_started) return;
    if (_disposed || !_connectivity.isOnline || !_hasRiderActiveSession) {
      _cancelRiderActiveRecoveryTimer();
      return;
    }
    if (_riderActiveRecoveryTimer != null) return;
    _riderActiveRecoveryTimer = Timer.periodic(_riderActiveRecoveryInterval, (
      _,
    ) {
      if (_disposed || !_connectivity.isOnline || !_hasRiderActiveSession) {
        _cancelRiderActiveRecoveryTimer();
        return;
      }
      unawaited(recoverNow(reason: RecoveryReason.workerLagSuspicion));
    });
  }

  void _cancelRiderActiveRecoveryTimer() {
    _riderActiveRecoveryTimer?.cancel();
    _riderActiveRecoveryTimer = null;
  }

  Future<void> _teardownChannel() async {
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

  void _setSubscriptionState(
    RideRealtimeSubscriptionState next,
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
    _reconcileStudentFallbackSupervisor();
  }

  void _recordSnapshotRecoverySkipped(String rideId, {required String reason}) {
    final trigger = _lastRecoveryTrigger?.label ?? 'unknown';
    final topic = _currentTopic ?? _desiredTopic ?? 'none';
    final message = '$reason trigger=$trigger topic=$topic rideId=$rideId';
    _lastSnapshotRecoveryMessage = message;
    debugPrint('[RideRealtimeService] $message');
    notifyListeners();
  }

  String _notStartedMessage() {
    final reasons = <String>[
      if (!_supabase.isConfigured) 'supabase_not_configured',
      if (!(_authBridge?.isReady ?? false)) 'auth_bridge_not_ready',
      if ((_authBridge?.lastError?.trim().isNotEmpty ?? false))
        'auth_bridge_error=${_authBridge!.lastError!.trim()}',
      if (!_connectivity.isOnline) 'connectivity_offline',
      if (_sessionRideId == null) 'ride_session_missing',
    ];
    if (reasons.isEmpty) return 'not_started';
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
    if (reasons.isEmpty) return 'could_not_start';
    return reasons.join(' | ');
  }

  bool _isRiderActiveStatus(String status) {
    final normalized = status.trim().toLowerCase();
    return normalized == RideRequest.statusAccepted ||
        normalized == RideRequest.statusPickedUp ||
        normalized == RideRequest.statusInProgress;
  }

  bool get _hasRiderActiveSession {
    final session = _rideSessionService.current;
    return session?.role == RideSessionRole.rider &&
        session?.phase == RideSessionPhase.active &&
        (session?.rideId.trim().isNotEmpty ?? false);
  }

  String? _normalize(String? value) {
    final trimmed = value?.trim();
    if (trimmed == null || trimmed.isEmpty) return null;
    return trimmed;
  }

  RideRealtimeRecoveryTrigger _triggerForRecoveryReason(RecoveryReason reason) {
    return switch (reason) {
      RecoveryReason.coldStart => RideRealtimeRecoveryTrigger.coldStart,
      RecoveryReason.appResume => RideRealtimeRecoveryTrigger.appResume,
      RecoveryReason.reconnect => RideRealtimeRecoveryTrigger.networkReconnect,
      RecoveryReason.notification => RideRealtimeRecoveryTrigger.notification,
      RecoveryReason.authRefresh => RideRealtimeRecoveryTrigger.authRefresh,
      RecoveryReason.manualRefresh => RideRealtimeRecoveryTrigger.manualRefresh,
      RecoveryReason.workerLagSuspicion =>
        RideRealtimeRecoveryTrigger.workerLagSuspicion,
      RecoveryReason.staleTimeout =>
        RideRealtimeRecoveryTrigger.workerLagSuspicion,
    };
  }

  RecoveryReason _recoveryReasonForTrigger(
    RideRealtimeRecoveryTrigger trigger,
  ) {
    return switch (trigger) {
      RideRealtimeRecoveryTrigger.coldStart => RecoveryReason.coldStart,
      RideRealtimeRecoveryTrigger.appResume => RecoveryReason.appResume,
      RideRealtimeRecoveryTrigger.notification => RecoveryReason.notification,
      RideRealtimeRecoveryTrigger.channelError ||
      RideRealtimeRecoveryTrigger.timedOut ||
      RideRealtimeRecoveryTrigger.closed ||
      RideRealtimeRecoveryTrigger.workerLagSuspicion =>
        RecoveryReason.workerLagSuspicion,
      RideRealtimeRecoveryTrigger.networkReconnect => RecoveryReason.reconnect,
      RideRealtimeRecoveryTrigger.authRefresh => RecoveryReason.authRefresh,
      RideRealtimeRecoveryTrigger.manualRefresh => RecoveryReason.manualRefresh,
    };
  }

  void _setHealth(RealtimeHealthState next) {
    if (_disposed) return;
    if (_health == next) return;
    _health = next;
    notifyListeners();
    _reconcileStudentFallbackSupervisor();
  }
}

class _RideRealtimePendingRecovery {
  const _RideRealtimePendingRecovery({
    required this.reason,
    required this.rideIdOverride,
    required this.resubscribe,
    required this.recoveryTrigger,
  });

  final RecoveryReason reason;
  final String? rideIdOverride;
  final bool resubscribe;
  final RideRealtimeRecoveryTrigger? recoveryTrigger;
}
