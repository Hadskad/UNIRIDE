import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/widgets.dart';
import 'package:latlong2/latlong.dart';

import '../models/ride_offer.dart';
import '../models/ride_session.dart';
import '../state/app_controller.dart';
import '../ui/user_facing_messages.dart';
import 'driver_location_service.dart';
import 'driver_offers_polling_policy.dart';
import 'driver_request_service.dart';
import 'ride_session_service.dart';

class DriverOffersPollingService extends ChangeNotifier
    with WidgetsBindingObserver {
  DriverOffersPollingService({
    required AppController controller,
    required DriverLocationService driverLocationService,
    required DriverRequestService driverRequestService,
    required RideSessionService rideSessionService,
  }) : _controller = controller,
       _driverLocationService = driverLocationService,
       _driverRequestService = driverRequestService,
       _rideSessionService = rideSessionService {
    WidgetsBinding.instance.addObserver(this);
    _lastDriverAvailable = _controller.driverAvailable;
    _lastOnline = _controller.isOnline;
    _lastHasActiveRide = _hasActiveRide;

    _controller.addListener(_handleControllerChanged);
    _driverLocationService.addListener(_handleLocationChanged);
    _rideSessionService.addListener(_handleRideSessionChanged);
  }

  final AppController _controller;
  final DriverLocationService _driverLocationService;
  final DriverRequestService _driverRequestService;
  final RideSessionService _rideSessionService;
  final Distance _distance = const Distance();
  final math.Random _pollJitter = math.Random();

  Timer? _pollTimer;
  List<RideOffer> _offers = const [];
  bool _loading = false;
  String? _error;
  bool _homeVisible = false;
  bool _sheetVisible = false;
  bool _refreshInFlight = false;
  Future<void>? _refreshInFlightFuture;
  bool _activeRefreshSchedulesNext = false;
  bool _refreshQueued = false;
  bool _queuedResetBackoff = false;
  bool _queuedRequireVisibleConsumer = true;
  bool _queuedScheduleNext = false;
  int _emptyResponseStreak = 0;
  double? _lastFetchLat;
  double? _lastFetchLng;
  bool _lastDriverAvailable = true;
  bool _lastOnline = true;
  bool _lastHasActiveRide = false;
  DateTime? _lastPollingDeliveryAt;
  String _lastPollingDeliveryMessage = 'no_polling_delivery_observed';

  List<RideOffer> get offers => _offers;
  bool get loading => _loading;
  String? get error => _error;
  int get emptyResponseStreak => _emptyResponseStreak;
  bool get sheetVisible => _sheetVisible;
  DateTime? get lastPollingDeliveryAt => _lastPollingDeliveryAt;
  String get lastPollingDeliveryMessage => _lastPollingDeliveryMessage;

  void attachHomeView() {
    if (_homeVisible) return;
    _homeVisible = true;
    unawaited(
      _triggerImmediateRefresh(resetBackoff: true, showLoading: !_hasData),
    );
  }

  void detachHomeView() {
    if (!_homeVisible) return;
    _homeVisible = false;
    _reconcilePolling();
  }

  void attachSheetView() {
    if (_sheetVisible) return;
    _sheetVisible = true;
    unawaited(
      _triggerImmediateRefresh(resetBackoff: true, showLoading: !_hasData),
    );
  }

  void detachSheetView() {
    if (!_sheetVisible) return;
    _sheetVisible = false;
    _reconcilePolling();
  }

  Future<void> refreshNow({bool resetBackoff = true}) async {
    await _triggerImmediateRefresh(
      resetBackoff: resetBackoff,
      showLoading: true,
    );
  }

  Future<void> refreshSnapshotNow({
    bool resetBackoff = true,
    bool showLoading = true,
  }) async {
    await _triggerImmediateRefresh(
      resetBackoff: resetBackoff,
      showLoading: showLoading,
      requireVisibleConsumer: false,
      scheduleNext: false,
    );
  }

  Future<bool> refreshSnapshotWhenReady({
    bool resetBackoff = true,
    bool showLoading = true,
    Duration timeout = const Duration(seconds: 15),
    Duration retryDelay = const Duration(milliseconds: 500),
  }) async {
    final deadline = DateTime.now().add(timeout);
    var loadingSet = false;

    while (!_canFetchSnapshot(requireVisibleConsumer: false)) {
      if (DateTime.now().isAfter(deadline)) {
        if (loadingSet && _loading) {
          _loading = false;
          notifyListeners();
        }
        return false;
      }

      if (showLoading && !_loading) {
        _loading = true;
        _error = null;
        loadingSet = true;
        notifyListeners();
      }

      await Future<void>.delayed(retryDelay);
    }

    await refreshSnapshotNow(
      resetBackoff: resetBackoff,
      showLoading: showLoading,
    );
    return true;
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (_isLifecycleActive(state)) {
      unawaited(
        _triggerImmediateRefresh(resetBackoff: true, showLoading: !_hasData),
      );
      return;
    }

    _cancelScheduledPoll();
  }

  void _handleControllerChanged() {
    final becameAvailable =
        !_lastDriverAvailable && _controller.driverAvailable;
    final cameOnline = !_lastOnline && _controller.isOnline;
    _lastDriverAvailable = _controller.driverAvailable;
    _lastOnline = _controller.isOnline;

    if (becameAvailable || cameOnline) {
      unawaited(
        _triggerImmediateRefresh(resetBackoff: true, showLoading: !_hasData),
      );
      return;
    }

    _reconcilePolling();
  }

  void _handleRideSessionChanged() {
    final hasActiveRide = _hasActiveRide;
    final endedActiveRide = _lastHasActiveRide && !hasActiveRide;
    _lastHasActiveRide = hasActiveRide;

    if (endedActiveRide) {
      unawaited(
        _triggerImmediateRefresh(resetBackoff: true, showLoading: !_hasData),
      );
      return;
    }

    _reconcilePolling();
  }

  void _handleLocationChanged() {
    if (!_isLifecycleActive()) {
      _cancelScheduledPoll();
      return;
    }

    final location = _driverLocationService.location;
    if (!_shouldPoll) {
      _reconcilePolling();
      return;
    }
    if (location == null) {
      _reconcilePolling();
      return;
    }

    final lastFetchLat = _lastFetchLat;
    final lastFetchLng = _lastFetchLng;
    if (lastFetchLat == null || lastFetchLng == null) {
      unawaited(
        _triggerImmediateRefresh(resetBackoff: true, showLoading: !_hasData),
      );
      return;
    }

    final movedMeters = _distance.as(
      LengthUnit.Meter,
      LatLng(lastFetchLat, lastFetchLng),
      LatLng(location.lat, location.lng),
    );
    if (movedMeters < DriverOffersPollingPolicy.movementRefreshMeters) {
      return;
    }

    unawaited(_triggerImmediateRefresh(resetBackoff: true, showLoading: false));
  }

  void _reconcilePolling() {
    if (!_isLifecycleActive()) {
      _cancelScheduledPoll();
      return;
    }

    if (!_hasVisibleConsumer) {
      _cancelScheduledPoll();
      return;
    }

    if (!_shouldPoll) {
      _cancelScheduledPoll();
      _clearOffersState();
      return;
    }

    if (_refreshInFlight) return;
    if (_pollTimer != null) return;
    _scheduleNextPoll();
  }

  Future<void> _triggerImmediateRefresh({
    required bool resetBackoff,
    required bool showLoading,
    bool requireVisibleConsumer = true,
    bool scheduleNext = true,
  }) {
    if (!_canFetchSnapshot(requireVisibleConsumer: requireVisibleConsumer)) {
      _cancelScheduledPoll();
      _clearOffersState();
      return Future<void>.value();
    }

    if (resetBackoff) {
      _emptyResponseStreak = 0;
    }

    _cancelScheduledPoll();
    if (_refreshInFlight) {
      _refreshQueued = true;
      _queuedResetBackoff = _queuedResetBackoff || resetBackoff;
      _queuedRequireVisibleConsumer =
          _queuedRequireVisibleConsumer && requireVisibleConsumer;
      _queuedScheduleNext =
          _queuedScheduleNext || scheduleNext || _activeRefreshSchedulesNext;
      return _refreshInFlightFuture ?? Future<void>.value();
    }
    final future = _fetchOffers(
      showLoading: showLoading,
      requireVisibleConsumer: requireVisibleConsumer,
      scheduleNext: scheduleNext,
    );
    _refreshInFlightFuture = future;
    unawaited(
      future.whenComplete(() {
        if (identical(_refreshInFlightFuture, future)) {
          _refreshInFlightFuture = null;
        }
      }),
    );
    return future;
  }

  Future<void> _fetchOffers({
    required bool showLoading,
    bool requireVisibleConsumer = true,
    bool scheduleNext = true,
  }) async {
    if (!_canFetchSnapshot(requireVisibleConsumer: requireVisibleConsumer)) {
      _activeRefreshSchedulesNext = false;
      _clearOffersState();
      return;
    }

    final location = _driverLocationService.location;
    if (location == null) {
      _activeRefreshSchedulesNext = false;
      _clearOffersState();
      return;
    }

    _refreshInFlight = true;
    _activeRefreshSchedulesNext = scheduleNext;
    _lastFetchLat = location.lat;
    _lastFetchLng = location.lng;
    if (showLoading && !_loading) {
      _loading = true;
      notifyListeners();
    }

    try {
      final previousOffers = _offers;
      final nextOffers = await _driverRequestService.fetchAvailableRides(
        lat: location.lat,
        lng: location.lng,
      );
      final offersChanged = !_sameOffers(previousOffers, nextOffers);
      _offers = nextOffers;
      _error = null;
      _loading = false;
      _emptyResponseStreak = nextOffers.isEmpty ? _emptyResponseStreak + 1 : 0;
      if (offersChanged) {
        _recordPollingDelivery(
          'polling_refresh_succeeded offers=${nextOffers.length}',
        );
      }
      notifyListeners();
    } catch (e) {
      _offers = const [];
      _error = UserFacingMessages.forNetworkException(e);
      _loading = false;
      notifyListeners();
    } finally {
      _refreshInFlight = false;
    }

    if (_refreshQueued) {
      final resetBackoff = _queuedResetBackoff;
      final requireVisibleConsumer = _queuedRequireVisibleConsumer;
      final shouldScheduleNext = _queuedScheduleNext;
      _refreshQueued = false;
      _queuedResetBackoff = false;
      _queuedRequireVisibleConsumer = true;
      _queuedScheduleNext = false;
      if (resetBackoff) {
        _emptyResponseStreak = 0;
      }
      if (_canFetchSnapshot(requireVisibleConsumer: requireVisibleConsumer)) {
        unawaited(
          _fetchOffers(
            showLoading: false,
            requireVisibleConsumer: requireVisibleConsumer,
            scheduleNext: shouldScheduleNext,
          ),
        );
        return;
      }
    }

    if (scheduleNext) {
      _scheduleNextPoll();
    } else {
      _cancelScheduledPoll();
    }
    _activeRefreshSchedulesNext = false;
  }

  void _scheduleNextPoll() {
    _cancelScheduledPoll();
    if (!_shouldPoll) return;

    final baseDelay = DriverOffersPollingPolicy.nextDelayForEmptyStreak(
      _emptyResponseStreak,
    );
    final jitterMs = _pollJitter.nextInt(
      DriverOffersPollingPolicy.maxJitter.inMilliseconds + 1,
    );
    final delay = baseDelay + Duration(milliseconds: jitterMs);
    _pollTimer = Timer(delay, () {
      _pollTimer = null;
      if (!_shouldPoll) {
        _clearOffersState();
        return;
      }
      unawaited(_fetchOffers(showLoading: false));
    });
  }

  void _cancelScheduledPoll() {
    _pollTimer?.cancel();
    _pollTimer = null;
  }

  void _clearOffersState() {
    final changed = _offers.isNotEmpty || _loading || _error != null;
    _offers = const [];
    _loading = false;
    _error = null;
    if (changed) {
      notifyListeners();
    }
  }

  bool get _hasActiveRide {
    final current = _rideSessionService.current;
    return current?.role == RideSessionRole.rider &&
        current?.phase == RideSessionPhase.active;
  }

  bool get _hasData => _offers.isNotEmpty || _error != null;

  bool get _hasVisibleConsumer => _sheetVisible || _homeVisible;

  bool get _shouldPoll {
    return _hasVisibleConsumer &&
        _canFetchSnapshot(requireVisibleConsumer: false);
  }

  bool _canFetchSnapshot({required bool requireVisibleConsumer}) {
    return (!requireVisibleConsumer || _hasVisibleConsumer) &&
        _isLifecycleActive() &&
        _controller.driverAvailable &&
        _controller.isOnline &&
        !_hasActiveRide &&
        _driverRequestService.isConfigured &&
        _driverLocationService.location != null;
  }

  bool _isLifecycleActive([AppLifecycleState? state]) {
    final current = state ?? WidgetsBinding.instance.lifecycleState;
    return current == null || current == AppLifecycleState.resumed;
  }

  bool _sameOffers(List<RideOffer> previous, List<RideOffer> next) {
    if (identical(previous, next)) return true;
    if (previous.length != next.length) return false;
    for (var index = 0; index < previous.length; index += 1) {
      final left = previous[index];
      final right = next[index];
      if (left.id != right.id ||
          left.pickupName != right.pickupName ||
          left.pickupLat != right.pickupLat ||
          left.pickupLng != right.pickupLng ||
          left.destLat != right.destLat ||
          left.destLng != right.destLng ||
          left.destinationName != right.destinationName ||
          left.scheduledTimeLabel != right.scheduledTimeLabel ||
          left.scheduleType != right.scheduleType ||
          left.scheduledDate != right.scheduledDate ||
          left.scheduledDepartureAt != right.scheduledDepartureAt ||
          left.latestArrivalAt != right.latestArrivalAt ||
          left.dispatchAt != right.dispatchAt ||
          left.scheduleGroupKey != right.scheduleGroupKey) {
        return false;
      }
    }
    return true;
  }

  void _recordPollingDelivery(String message) {
    final normalized = message.trim().isEmpty
        ? 'polling_delivery_observed'
        : message.trim();
    if (_lastPollingDeliveryMessage == normalized) {
      _lastPollingDeliveryAt = DateTime.now();
      return;
    }
    _lastPollingDeliveryAt = DateTime.now();
    _lastPollingDeliveryMessage = normalized;
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _cancelScheduledPoll();
    _controller.removeListener(_handleControllerChanged);
    _driverLocationService.removeListener(_handleLocationChanged);
    _rideSessionService.removeListener(_handleRideSessionChanged);
    super.dispose();
  }
}
