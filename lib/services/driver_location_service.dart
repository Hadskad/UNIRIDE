import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:ui' show Color;

import 'package:firebase_auth/firebase_auth.dart';
import 'package:flutter/foundation.dart';
import 'package:geolocator/geolocator.dart';
import 'package:latlong2/latlong.dart';

import '../models/driver_location.dart';
import 'android_driver_tracking_bridge.dart';
import 'android_driver_tracking_snapshot_service.dart';
import 'local_storage.dart';
import '../ui/user_facing_messages.dart';

enum DriverTrackingMode { onlineIdle, activeRide }

enum DriverLocationPermissionState {
  unknown,
  servicesDisabled,
  denied,
  deniedForever,
  whileInUse,
  always,
}

enum DriverLocationPostingState {
  idle,
  posting,
  discoverable,
  networkError,
  authError,
  serverError,
  unavailable,
}

enum DriverTrackingSummaryTone { inactive, progress, live, warning, error }

class DriverTrackingSummary {
  const DriverTrackingSummary({
    required this.headline,
    required this.detail,
    required this.tone,
    this.showBackgroundNotice = false,
  });

  final String headline;
  final String detail;
  final DriverTrackingSummaryTone tone;
  final bool showBackgroundNotice;
}

class DriverLocationService extends ChangeNotifier {
  DriverLocationService({
    required Uri? apiBaseUri,
    required LocalStorage storage,
    FirebaseAuth? auth,
    AndroidDriverTrackingBridge? androidBridge,
    AndroidDriverTrackingSnapshotService? androidSnapshotService,
    bool driverLocationPostingEnabled = true,
  }) : _apiBaseUri = apiBaseUri,
       _storage = storage,
       _auth = auth,
       _androidBridge = androidBridge,
       _androidSnapshotService = androidSnapshotService,
       _driverLocationPostingEnabled = driverLocationPostingEnabled;

  static const _pendingPostKey = 'driver.location.pendingPost';
  static const _uiWarningThresholdMs = 45 * 1000;
  static const _matchingCutoffMs = 90 * 1000;
  static const _recoveryFollowUpDelay = Duration(seconds: 5);
  static const _onlineIdleKeepAliveCheckInterval = Duration(seconds: 15);
  static const _activeRideKeepAliveCheckInterval = Duration(seconds: 5);
  static const _onlineIdleKeepAlivePostAgeMs = 30 * 1000;
  static const _activeRideKeepAlivePostAgeMs = 5 * 1000;

  final Uri? _apiBaseUri;
  final LocalStorage _storage;
  final FirebaseAuth? _auth;
  final AndroidDriverTrackingBridge? _androidBridge;
  final AndroidDriverTrackingSnapshotService? _androidSnapshotService;
  final bool _driverLocationPostingEnabled;

  DriverLocation? _location;
  DriverLocation? _lastAckedLocation;
  DriverLocation? _pendingPost;
  StreamSubscription<Position>? _positionSub;
  StreamSubscription<ServiceStatus>? _serviceStatusSub;
  Timer? _retryTimer;
  Timer? _recoveryTimer;
  Timer? _freshnessTimer;
  Timer? _keepAliveTimer;
  bool _postInFlight = false;
  bool _running = false;
  bool _onlineDesired = false;
  bool _backgroundTrackingRequested = false;
  String? _driverId;
  String? _permissionMessage;
  String? _postingMessage;
  DriverTrackingMode _trackingMode = DriverTrackingMode.onlineIdle;
  DriverLocationPermissionState _permissionState =
      DriverLocationPermissionState.unknown;
  DriverLocationPostingState _postingState = DriverLocationPostingState.idle;
  int? _lastFixAtMs;
  int? _lastPostAttemptAtMs;
  int? _lastSuccessfulPostAtMs;
  int _consecutiveFailureCount = 0;
  int? _streamGeneration;
  bool _nativeSnapshotListenerAttached = false;

  DriverLocation? get location => _location;
  DriverLocation? get lastAckedLocation => _lastAckedLocation;
  bool get isRunning => _running;
  bool get isConfigured => _apiBaseUri != null;
  bool get isPostingEnabled => _driverLocationPostingEnabled;
  bool get usesNativeAndroidTracking => _useNativeAndroidTracking;
  DriverTrackingMode get trackingMode => _trackingMode;
  DriverLocationPermissionState get permissionState => _permissionState;
  DriverLocationPostingState get postingState => _postingState;
  int? get lastFixAtMs => _lastFixAtMs;
  int? get lastPostAttemptAtMs => _lastPostAttemptAtMs;
  int? get lastSuccessfulPostAtMs => _lastSuccessfulPostAtMs;
  int get consecutiveFailureCount => _consecutiveFailureCount;
  bool get isDiscoverable =>
      _driverLocationPostingEnabled &&
      _onlineDesired &&
      _lastAckedLocation?.available == true &&
      _isAckFreshForMatching;
  bool get hasStaleLocationWarning =>
      _driverLocationPostingEnabled &&
      _onlineDesired &&
      _lastAckedLocation?.available == true &&
      _ackAgeMs != null &&
      _ackAgeMs! > _uiWarningThresholdMs &&
      _ackAgeMs! <= _matchingCutoffMs;
  bool get requiresBackgroundUpgrade =>
      !kIsWeb &&
      defaultTargetPlatform == TargetPlatform.android &&
      _onlineDesired &&
      _backgroundTrackingRequested &&
      _permissionState == DriverLocationPermissionState.whileInUse;
  LatLng? get userPoint {
    final current = _location;
    if (current == null) return null;
    return LatLng(current.lat, current.lng);
  }

  double? get userAccuracyMeters => _location?.accuracyMeters;
  int? get lastAckReceivedAtMs => _lastSuccessfulPostAtMs;

  DriverTrackingSummary get driverSummary {
    final showBackgroundNotice =
        _onlineDesired &&
        !kIsWeb &&
        defaultTargetPlatform == TargetPlatform.android &&
        _permissionState == DriverLocationPermissionState.always;

    if (!_onlineDesired) {
      return const DriverTrackingSummary(
        headline: 'Driver mode is offline',
        detail: 'Turn ONLINE to start sharing your live location with riders.',
        tone: DriverTrackingSummaryTone.inactive,
      );
    }

    if (requiresBackgroundUpgrade) {
      return const DriverTrackingSummary(
        headline: 'Background sharing is limited',
        detail: UserFacingMessages.locationBackgroundLimited,
        tone: DriverTrackingSummaryTone.warning,
      );
    }

    final permission = _permissionMessage?.trim();
    if (permission != null && permission.isNotEmpty) {
      return DriverTrackingSummary(
        headline: 'Location access is required',
        detail: permission,
        tone: DriverTrackingSummaryTone.error,
      );
    }

    final posting = _postingMessage?.trim();
    if (_postingState == DriverLocationPostingState.authError &&
        posting != null &&
        posting.isNotEmpty) {
      return DriverTrackingSummary(
        headline: 'Live location is paused',
        detail: posting,
        tone: DriverTrackingSummaryTone.error,
      );
    }

    if (_ackAgeMs != null && _ackAgeMs! > _matchingCutoffMs) {
      return DriverTrackingSummary(
        headline: 'Riders cannot see you right now',
        detail:
            'Live location expired after 90 seconds without a fresh server acknowledgement.',
        tone: DriverTrackingSummaryTone.error,
      );
    }

    if (posting != null &&
        posting.isNotEmpty &&
        (_postingState == DriverLocationPostingState.networkError ||
            _postingState == DriverLocationPostingState.serverError)) {
      return DriverTrackingSummary(
        headline: hasStaleLocationWarning
            ? 'Live location is delayed'
            : 'Live location is retrying',
        detail: posting,
        tone: hasStaleLocationWarning
            ? DriverTrackingSummaryTone.warning
            : DriverTrackingSummaryTone.progress,
        showBackgroundNotice: showBackgroundNotice,
      );
    }

    final freshnessWarning = freshnessWarningMessage;
    if (freshnessWarning != null) {
      return DriverTrackingSummary(
        headline: 'Live location is delayed',
        detail: freshnessWarning,
        tone: DriverTrackingSummaryTone.warning,
        showBackgroundNotice: showBackgroundNotice,
      );
    }

    if (isDiscoverable) {
      return DriverTrackingSummary(
        headline: 'Live and visible to riders',
        detail:
            'Your server-backed location sharing is active and riders can discover you now.',
        tone: DriverTrackingSummaryTone.live,
        showBackgroundNotice: showBackgroundNotice,
      );
    }

    if (_location != null) {
      return DriverTrackingSummary(
        headline: 'Connecting live location sharing',
        detail:
            'GPS is ready. Waiting for the server to confirm that riders can see you.',
        tone: DriverTrackingSummaryTone.progress,
        showBackgroundNotice: showBackgroundNotice,
      );
    }

    return DriverTrackingSummary(
      headline: 'Getting your live location',
      detail: 'Stay ONLINE until Uniride gets your first location fix.',
      tone: DriverTrackingSummaryTone.progress,
      showBackgroundNotice: showBackgroundNotice,
    );
  }

  bool get _isAckFreshForMatching =>
      _ackAgeMs != null && _ackAgeMs! <= _matchingCutoffMs;

  int? get _ackAgeMs {
    final lastAck = _lastSuccessfulPostAtMs;
    if (lastAck == null) return null;
    return DateTime.now().millisecondsSinceEpoch - lastAck;
  }

  bool get _useNativeAndroidTracking {
    final bridge = _androidBridge;
    return _driverLocationPostingEnabled &&
        bridge != null &&
        bridge.isAvailable;
  }

  String? get error {
    final permission = _permissionMessage?.trim();
    if (permission != null && permission.isNotEmpty) return permission;
    final posting = _postingMessage?.trim();
    if (posting != null && posting.isNotEmpty) return posting;
    final freshnessWarning = freshnessWarningMessage;
    if (freshnessWarning != null) return freshnessWarning;
    return null;
  }

  String? get mapErrorMessage {
    final permission = _permissionMessage?.trim();
    if (permission != null && permission.isNotEmpty) return permission;
    if (_location == null &&
        _postingState == DriverLocationPostingState.unavailable) {
      final posting = _postingMessage?.trim();
      if (posting != null && posting.isNotEmpty) return posting;
    }
    return null;
  }

  String? get freshnessWarningMessage {
    if (!_driverLocationPostingEnabled) return null;
    final ackAgeMs = _ackAgeMs;
    if (!_onlineDesired || ackAgeMs == null) return null;
    if (ackAgeMs > _matchingCutoffMs) {
      return 'Live location expired. Riders cannot see you until posting resumes.';
    }
    if (ackAgeMs > _uiWarningThresholdMs) {
      return 'Live location is delayed. Riders may stop seeing you soon.';
    }
    return null;
  }

  Future<void> init() async {
    final raw = _storage.getJsonMap(_pendingPostKey);
    if (raw == null) return;
    try {
      _pendingPost = DriverLocation.fromJson(raw);
    } catch (_) {
      await _storage.remove(_pendingPostKey);
      _pendingPost = null;
    }

    if (!_driverLocationPostingEnabled) {
      await _clearPendingPostingWork();
    }

    if (_useNativeAndroidTracking) {
      _attachNativeSnapshotListener();
      _applyNativeSnapshot(_androidSnapshotService?.snapshot);
    }
  }

  Future<void> syncTracking({
    required String? driverId,
    required bool online,
    required bool interactive,
  }) async {
    _onlineDesired = online;
    _backgroundTrackingRequested = online;

    final normalizedDriverId = driverId?.trim();
    _driverId = normalizedDriverId == null || normalizedDriverId.isEmpty
        ? null
        : normalizedDriverId;

    final pending = _pendingPost;
    if (_driverId != null &&
        pending != null &&
        pending.driverId.trim() != _driverId!.trim()) {
      _pendingPost = null;
      await _clearPersistedPendingPost();
    }

    if (_useNativeAndroidTracking) {
      await _syncNativeTracking(
        driverId: _driverId,
        online: online,
        interactive: interactive,
      );
      return;
    }

    if (!online || _driverId == null) {
      await _stopTracking(reportOffline: true);
      return;
    }

    await _ensureServiceStatusStream();
    final allowed = await _ensureLocationPermission(interactive: interactive);
    if (!allowed) {
      await _cancelPositionStream();
      _running = false;
      notifyListeners();
      return;
    }

    _running = true;
    _permissionMessage = requiresBackgroundUpgrade
        ? UserFacingMessages.locationBackgroundLimited
        : null;

    if (!_driverLocationPostingEnabled) {
      await _clearPendingPostingWork();
      await _startOrRestartPositionStreamIfNeeded();
      _ensureFreshnessTimer();
      notifyListeners();
      return;
    }
    await _startOrRestartPositionStreamIfNeeded();
    _ensureFreshnessTimer();
    _ensureKeepAliveTimer();
    await _recoverDiscoverability();
    notifyListeners();
  }

  Future<void> setTrackingMode(DriverTrackingMode mode) async {
    if (_trackingMode == mode) return;
    _trackingMode = mode;
    if (_useNativeAndroidTracking) {
      await _androidBridge?.setTrackingMode(_wireMode(mode));
      await _androidSnapshotService?.refreshSnapshot();
      notifyListeners();
      return;
    }
    if (_running) {
      await _startOrRestartPositionStreamIfNeeded(forceRestart: true);
      if (_driverLocationPostingEnabled) {
        _restartKeepAliveTimer();
      } else {
        await _clearPendingPostingWork();
      }
    }
    notifyListeners();
  }

  Future<void> handleAppResumed() async {
    if (_useNativeAndroidTracking) {
      await _androidSnapshotService?.refreshSnapshot();
      _applyNativeSnapshot(_androidSnapshotService?.snapshot);
      notifyListeners();
      return;
    }
    if (!_onlineDesired || _driverId == null) return;
    await _ensureServiceStatusStream();
    final allowed = await _ensureLocationPermission(interactive: false);
    if (!allowed) {
      await _cancelPositionStream();
      _running = false;
      _keepAliveTimer?.cancel();
      _keepAliveTimer = null;
      notifyListeners();
      return;
    }
    if (!_driverLocationPostingEnabled) {
      await _clearPendingPostingWork();
      await _startOrRestartPositionStreamIfNeeded();
      notifyListeners();
      return;
    }
    await _startOrRestartPositionStreamIfNeeded();
    _ensureKeepAliveTimer();
    await _recoverDiscoverability();
  }

  Future<void> retryPendingPost() async {
    if (!_driverLocationPostingEnabled) {
      await _clearPendingPostingWork();
      notifyListeners();
      return;
    }
    if (_useNativeAndroidTracking) {
      await _androidSnapshotService?.refreshSnapshot();
      _applyNativeSnapshot(_androidSnapshotService?.snapshot);
      notifyListeners();
      return;
    }
    final pending = await _candidateForRecoveryPost();
    if (pending == null) return;
    _retryTimer?.cancel();
    _retryTimer = null;
    await _postLocation(pending, force: true);
  }

  Future<void> stop() {
    if (_useNativeAndroidTracking) {
      return _stopNativeTracking(reportOffline: false);
    }
    return _stopTracking(reportOffline: false);
  }

  Future<void> _ensureServiceStatusStream() async {
    if (_serviceStatusSub != null) return;
    _serviceStatusSub = Geolocator.getServiceStatusStream().listen((status) {
      if (status == ServiceStatus.disabled) {
        _permissionState = DriverLocationPermissionState.servicesDisabled;
        _permissionMessage =
            'Location services are off. Turn on location to use driver mode.';
        unawaited(_cancelPositionStream());
        _running = false;
        _keepAliveTimer?.cancel();
        _keepAliveTimer = null;
        notifyListeners();
        return;
      }

      if (_onlineDesired && _driverId != null) {
        unawaited(handleAppResumed());
      }
    });
  }

  Future<void> _startOrRestartPositionStreamIfNeeded({
    bool forceRestart = false,
  }) async {
    final generation = _trackingMode.index;
    if (!forceRestart &&
        _positionSub != null &&
        _streamGeneration == generation) {
      return;
    }

    await _cancelPositionStream();
    _streamGeneration = generation;
    _positionSub =
        Geolocator.getPositionStream(
          locationSettings: _streamLocationSettings(),
        ).listen(
          (position) => unawaited(_handlePosition(position)),
          onError: (Object error) {
            _running = false;
            _permissionMessage = _mapPositionError(error);
            notifyListeners();
          },
        );
  }

  Future<void> _handlePosition(Position position) async {
    final driverId = _driverId;
    if (!_onlineDesired || driverId == null) return;

    final next = _driverLocationFromPosition(
      position,
      driverId: driverId,
      available: true,
    );

    _location = next;
    _lastFixAtMs = next.sampledAtMs;
    _running = true;
    _ensureFreshnessTimer();
    if (!requiresBackgroundUpgrade) {
      _permissionMessage = null;
    }
    notifyListeners();

    await _postLocation(next);
  }

  Future<bool> _ensureLocationPermission({required bool interactive}) async {
    final serviceEnabled = await Geolocator.isLocationServiceEnabled();
    if (!serviceEnabled) {
      _permissionState = DriverLocationPermissionState.servicesDisabled;
      _permissionMessage = UserFacingMessages.locationServicesDisabled;
      return false;
    }

    var permission = await Geolocator.checkPermission();
    if (permission == LocationPermission.denied && interactive) {
      permission = await Geolocator.requestPermission();
    }

    switch (permission) {
      case LocationPermission.denied:
        _permissionState = DriverLocationPermissionState.denied;
        _permissionMessage = UserFacingMessages.locationPermissionDenied;
        return false;
      case LocationPermission.deniedForever:
        _permissionState = DriverLocationPermissionState.deniedForever;
        _permissionMessage =
            'Location permission is blocked. Enable it in Settings to use driver mode.';
        return false;
      case LocationPermission.always:
        _permissionState = DriverLocationPermissionState.always;
        _permissionMessage = null;
        return true;
      case LocationPermission.whileInUse:
        _permissionState = DriverLocationPermissionState.whileInUse;
        _permissionMessage = requiresBackgroundUpgrade
            ? UserFacingMessages.locationBackgroundLimited
            : null;
        return true;
      case LocationPermission.unableToDetermine:
        _permissionState = DriverLocationPermissionState.denied;
        _permissionMessage =
            'Could not determine location permission. Please try again.';
        return false;
    }
  }

  Future<void> _postLocation(
    DriverLocation location, {
    bool force = false,
  }) async {
    if (!_driverLocationPostingEnabled) {
      return;
    }

    final base = _apiBaseUri;
    if (base == null) {
      _postingState = DriverLocationPostingState.unavailable;
      _postingMessage = 'Driver networking is not configured on this build.';
      notifyListeners();
      return;
    }

    if (!force && (!_onlineDesired || location.available != true)) {
      return;
    }

    if (_postInFlight) {
      _pendingPost = location;
      unawaited(_persistPendingPost(location));
      return;
    }

    _retryTimer?.cancel();
    _retryTimer = null;
    _postInFlight = true;
    _pendingPost = null;
    _postingState = DriverLocationPostingState.posting;
    _postingMessage = null;
    _lastPostAttemptAtMs = DateTime.now().millisecondsSinceEpoch;
    notifyListeners();

    final endpoint = _driverLocationEndpoint(base);
    final client = HttpClient();
    try {
      final request = await client
          .postUrl(endpoint)
          .timeout(const Duration(seconds: 8));
      request.headers.contentType = ContentType.json;
      await _attachAuth(request);
      request.add(utf8.encode(jsonEncode(location.toJson())));

      final response = await request.close().timeout(
        const Duration(seconds: 12),
      );
      final bodyBytes = await response.fold<List<int>>(
        <int>[],
        (acc, e) => acc..addAll(e),
      );
      final body = utf8.decode(bodyBytes, allowMalformed: true);

      if (response.statusCode < 200 || response.statusCode >= 300) {
        _pendingPost = location;
        unawaited(_persistPendingPost(location));
        _handlePostFailure(statusCode: response.statusCode, responseBody: body);
        return;
      }

      final ack = _DriverLocationAck.tryParse(body, fallbackLocation: location);
      if (ack == null) {
        _pendingPost = location;
        unawaited(_persistPendingPost(location));
        _handlePostFailure(statusCode: response.statusCode, responseBody: body);
        return;
      }

      _lastSuccessfulPostAtMs = ack.effectiveReceivedAtMs;
      _lastAckedLocation = ack.effectiveLocation;
      _consecutiveFailureCount = 0;
      _postingState = ack.effectiveLocation.available == true
          ? DriverLocationPostingState.discoverable
          : DriverLocationPostingState.idle;
      _postingMessage = null;
      _recoveryTimer?.cancel();
      _recoveryTimer = null;
      await _clearPersistedPendingPost();
      notifyListeners();
    } on SocketException {
      _pendingPost = location;
      unawaited(_persistPendingPost(location));
      _handleTransientPostFailure(UserFacingMessages.locationPostingDelayed);
    } on TimeoutException {
      _pendingPost = location;
      unawaited(_persistPendingPost(location));
      _handleTransientPostFailure(UserFacingMessages.locationPostingDelayed);
    } catch (_) {
      _pendingPost = location;
      unawaited(_persistPendingPost(location));
      _handleTransientPostFailure(
        'Could not update your live location right now. We will keep retrying.',
      );
    } finally {
      _postInFlight = false;
      client.close(force: true);
    }

    final next = _pendingPost;
    if (next != null && next != location) {
      unawaited(_postLocation(next, force: true));
    }
  }

  void _handlePostFailure({
    required int statusCode,
    required String responseBody,
  }) {
    _consecutiveFailureCount += 1;
    if (statusCode == 401 || statusCode == 403) {
      _postingState = DriverLocationPostingState.authError;
      _postingMessage = UserFacingMessages.locationAuthExpired;
    } else {
      _postingState = DriverLocationPostingState.serverError;
      _postingMessage =
          'Live driver location was rejected by the server. Riders may not see you yet.';
    }
    _scheduleRetry();
    notifyListeners();
  }

  void _handleTransientPostFailure(String message) {
    _consecutiveFailureCount += 1;
    _postingState = DriverLocationPostingState.networkError;
    _postingMessage = message;
    _scheduleRetry();
    notifyListeners();
  }

  void _scheduleRetry() {
    if (_retryTimer != null || _pendingPost == null || !_onlineDesired) {
      return;
    }

    final exponent = _consecutiveFailureCount.clamp(1, 5);
    final seconds = switch (exponent) {
      1 => 3,
      2 => 6,
      3 => 12,
      4 => 24,
      _ => 45,
    };
    _retryTimer = Timer(Duration(seconds: seconds), () {
      _retryTimer = null;
      unawaited(retryPendingPost());
    });
  }

  String _mapPositionError(Object error) {
    if (error is LocationServiceDisabledException) {
      _permissionState = DriverLocationPermissionState.servicesDisabled;
      return UserFacingMessages.locationServicesDisabled;
    }
    final message = error.toString().toLowerCase();
    if (message.contains('permission')) {
      if (message.contains('forever')) {
        _permissionState = DriverLocationPermissionState.deniedForever;
        return 'Location permission is blocked. Enable it in Settings to use driver mode.';
      }
      _permissionState = DriverLocationPermissionState.denied;
      return UserFacingMessages.locationPermissionDenied;
    }
    return 'Could not get your location. Please enable location and try again.';
  }

  LocationSettings _streamLocationSettings() {
    final activeRide = _trackingMode == DriverTrackingMode.activeRide;
    final accuracy = activeRide ? LocationAccuracy.best : LocationAccuracy.high;
    final distanceFilter = activeRide ? 1 : 15;

    return switch (defaultTargetPlatform) {
      TargetPlatform.android => AndroidSettings(
        accuracy: accuracy,
        distanceFilter: distanceFilter,
        intervalDuration: Duration(seconds: activeRide ? 5 : 12),
        foregroundNotificationConfig: const ForegroundNotificationConfig(
          notificationTitle: 'Driver location sharing is active',
          notificationText:
              'Uniride is updating your location while you are online.',
          notificationChannelName: 'Driver location sharing',
          enableWakeLock: true,
          setOngoing: true,
          color: Color(0xFF0B4F9B),
        ),
      ),
      TargetPlatform.iOS => AppleSettings(
        accuracy: accuracy,
        distanceFilter: distanceFilter,
        pauseLocationUpdatesAutomatically: false,
      ),
      _ => LocationSettings(accuracy: accuracy, distanceFilter: distanceFilter),
    };
  }

  Future<void> _attachAuth(HttpClientRequest request) async {
    final auth = _auth;
    if (auth == null) return;
    final user = auth.currentUser;
    if (user == null) return;
    try {
      final token = await user.getIdToken();
      request.headers.set(HttpHeaders.authorizationHeader, 'Bearer $token');
    } catch (_) {}
  }

  Uri _driverLocationEndpoint(Uri base) {
    final path = base.path.endsWith('/')
        ? '${base.path}driver-location'
        : '${base.path}/driver-location';
    return base.replace(path: path);
  }

  Future<void> _cancelPositionStream() async {
    await _positionSub?.cancel();
    _positionSub = null;
    _streamGeneration = null;
  }

  Future<void> _stopTracking({required bool reportOffline}) async {
    final current = _location;
    final driverId = _driverId;

    _onlineDesired = false;
    _backgroundTrackingRequested = false;
    _retryTimer?.cancel();
    _retryTimer = null;
    _recoveryTimer?.cancel();
    _recoveryTimer = null;
    _freshnessTimer?.cancel();
    _freshnessTimer = null;
    _keepAliveTimer?.cancel();
    _keepAliveTimer = null;
    _pendingPost = null;
    await _cancelPositionStream();
    _running = false;

    if (reportOffline &&
        current != null &&
        driverId != null &&
        _apiBaseUri != null) {
      final offlineSnapshot = current.copyWith(
        driverId: driverId,
        available: false,
        sampledAtMs: DateTime.now().millisecondsSinceEpoch,
      );
      await _postLocation(offlineSnapshot, force: true);
    }

    await _clearPersistedPendingPost();
    _postingState = DriverLocationPostingState.idle;
    _postingMessage = null;
    _permissionMessage = null;
    notifyListeners();
  }

  Future<void> _syncNativeTracking({
    required String? driverId,
    required bool online,
    required bool interactive,
  }) async {
    _attachNativeSnapshotListener();

    if (!online || driverId == null) {
      await _stopNativeTracking(reportOffline: true);
      return;
    }

    final allowed = await _ensureLocationPermission(interactive: interactive);
    if (!allowed) {
      _running = false;
      _applyNativeSnapshot(_androidSnapshotService?.snapshot);
      notifyListeners();
      return;
    }

    _running = true;
    _permissionMessage = requiresBackgroundUpgrade
        ? UserFacingMessages.locationBackgroundLimited
        : null;
    _ensureFreshnessTimer();

    final authContext = <String, Object?>{
      if (_apiBaseUri != null) 'apiBaseUrl': _apiBaseUri.toString(),
    };
    await _androidBridge?.startTracking(
      driverId: driverId,
      mode: _wireMode(_trackingMode),
      authContext: authContext,
    );
    await _androidSnapshotService?.refreshSnapshot();
    _applyNativeSnapshot(_androidSnapshotService?.snapshot);
    notifyListeners();
  }

  Future<void> _stopNativeTracking({required bool reportOffline}) async {
    _onlineDesired = false;
    _backgroundTrackingRequested = false;
    _retryTimer?.cancel();
    _retryTimer = null;
    _recoveryTimer?.cancel();
    _recoveryTimer = null;
    _freshnessTimer?.cancel();
    _freshnessTimer = null;
    _keepAliveTimer?.cancel();
    _keepAliveTimer = null;
    _pendingPost = null;
    _running = false;

    await _androidBridge?.stopTracking();
    await _androidSnapshotService?.refreshSnapshot();

    await _clearPersistedPendingPost();
    _postingState = DriverLocationPostingState.idle;
    _postingMessage = null;
    _permissionMessage = null;
    _location = null;
    _lastAckedLocation = null;
    _lastFixAtMs = null;
    _lastPostAttemptAtMs = null;
    _lastSuccessfulPostAtMs = null;
    _consecutiveFailureCount = 0;
    notifyListeners();
  }

  void _attachNativeSnapshotListener() {
    if (_nativeSnapshotListenerAttached) return;
    final snapshotService = _androidSnapshotService;
    if (snapshotService == null) return;
    snapshotService.addListener(_handleNativeSnapshotChanged);
    _nativeSnapshotListenerAttached = true;
  }

  void _handleNativeSnapshotChanged() {
    _applyNativeSnapshot(_androidSnapshotService?.snapshot);
    notifyListeners();
  }

  void _applyNativeSnapshot(AndroidDriverTrackingSnapshot? snapshot) {
    if (!_useNativeAndroidTracking) return;
    final next = snapshot ?? const AndroidDriverTrackingSnapshot.offline();

    _onlineDesired = next.driverOnline;
    _backgroundTrackingRequested = next.driverOnline;
    _driverId = next.driverId;
    _running = next.serviceRunning && next.driverOnline;
    _lastFixAtMs = next.lastSampledAtMs;
    _lastPostAttemptAtMs = next.lastPostAttemptAtMs;
    _lastSuccessfulPostAtMs = next.lastAckAtMs;
    _consecutiveFailureCount = next.failureCount;

    if (next.lastKnownLat != null &&
        next.lastKnownLng != null &&
        next.driverId != null) {
      _location = DriverLocation(
        driverId: next.driverId!,
        lat: next.lastKnownLat!,
        lng: next.lastKnownLng!,
        available: next.driverOnline,
        sampledAtMs: next.lastSampledAtMs,
      );
    } else if (!next.driverOnline) {
      _location = null;
    }

    if (next.lastAckAtMs != null &&
        next.lastKnownLat != null &&
        next.lastKnownLng != null &&
        next.driverId != null) {
      _lastAckedLocation = DriverLocation(
        driverId: next.driverId!,
        lat: next.lastKnownLat!,
        lng: next.lastKnownLng!,
        available: next.driverOnline,
        sampledAtMs: next.lastSampledAtMs,
        receivedAtMs: next.lastAckAtMs,
      );
    } else if (!next.driverOnline) {
      _lastAckedLocation = null;
    }

    if (next.pendingPayloadJson == null) {
      _pendingPost = null;
    } else {
      try {
        _pendingPost = DriverLocation.fromJson(
          jsonDecode(next.pendingPayloadJson!) as Map<String, dynamic>,
        );
      } catch (_) {
        _pendingPost = null;
      }
    }

    switch (next.status) {
      case 'permissionDenied':
        _permissionState = DriverLocationPermissionState.denied;
        _permissionMessage = UserFacingMessages.locationPermissionDenied;
        _postingState = DriverLocationPostingState.idle;
        _postingMessage = null;
      case 'servicesOff':
        _permissionState = DriverLocationPermissionState.servicesDisabled;
        _permissionMessage = UserFacingMessages.locationServicesDisabled;
        _postingState = DriverLocationPostingState.idle;
        _postingMessage = null;
      case 'foregroundOnly':
        _permissionState = DriverLocationPermissionState.whileInUse;
        _permissionMessage = UserFacingMessages.locationBackgroundLimited;
        _postingState = DriverLocationPostingState.idle;
        _postingMessage = null;
      case 'authFailed':
        _permissionState = DriverLocationPermissionState.always;
        _permissionMessage = null;
        _postingState = DriverLocationPostingState.authError;
        _postingMessage = UserFacingMessages.locationAuthExpired;
      case 'delayed':
        _permissionState = DriverLocationPermissionState.always;
        _permissionMessage = null;
        _postingState = DriverLocationPostingState.networkError;
        _postingMessage = UserFacingMessages.locationPostingDelayed;
      case 'discoverable':
        _permissionState = DriverLocationPermissionState.always;
        _permissionMessage = null;
        _postingState = DriverLocationPostingState.discoverable;
        _postingMessage = null;
      case 'locating':
        _permissionState = DriverLocationPermissionState.always;
        _permissionMessage = null;
        _postingState = DriverLocationPostingState.posting;
        _postingMessage = null;
      default:
        if (!next.driverOnline) {
          _permissionState = DriverLocationPermissionState.unknown;
          _permissionMessage = null;
          _postingState = DriverLocationPostingState.idle;
          _postingMessage = null;
        }
    }
  }

  String _wireMode(DriverTrackingMode mode) {
    return switch (mode) {
      DriverTrackingMode.onlineIdle => 'onlineIdle',
      DriverTrackingMode.activeRide => 'activeRide',
    };
  }

  @override
  void dispose() {
    _retryTimer?.cancel();
    _recoveryTimer?.cancel();
    _freshnessTimer?.cancel();
    _keepAliveTimer?.cancel();
    if (_nativeSnapshotListenerAttached) {
      _androidSnapshotService?.removeListener(_handleNativeSnapshotChanged);
      _nativeSnapshotListenerAttached = false;
    }
    unawaited(_positionSub?.cancel());
    unawaited(_serviceStatusSub?.cancel());
    super.dispose();
  }

  void _ensureFreshnessTimer() {
    if (_freshnessTimer != null) return;
    _freshnessTimer = Timer.periodic(const Duration(seconds: 5), (_) {
      if (!_onlineDesired) return;
      notifyListeners();
    });
  }

  void _ensureKeepAliveTimer() {
    if (_keepAliveTimer != null) return;
    _keepAliveTimer = Timer.periodic(_keepAliveCheckInterval, (_) {
      unawaited(_maybeSendKeepAlive());
    });
  }

  void _restartKeepAliveTimer() {
    _keepAliveTimer?.cancel();
    _keepAliveTimer = null;
    if (_onlineDesired && _driverId != null) {
      _ensureKeepAliveTimer();
    }
  }

  Future<void> _persistPendingPost(DriverLocation location) async {
    await _storage.setJsonMap(_pendingPostKey, location.toStorageJson());
  }

  Future<void> _clearPersistedPendingPost() async {
    await _storage.remove(_pendingPostKey);
  }

  Future<void> _clearPendingPostingWork() async {
    _retryTimer?.cancel();
    _retryTimer = null;
    _recoveryTimer?.cancel();
    _recoveryTimer = null;
    _keepAliveTimer?.cancel();
    _keepAliveTimer = null;
    _pendingPost = null;
    _lastAckedLocation = null;
    _lastPostAttemptAtMs = null;
    _lastSuccessfulPostAtMs = null;
    _consecutiveFailureCount = 0;
    _postingState = DriverLocationPostingState.idle;
    _postingMessage = null;
    await _clearPersistedPendingPost();
  }

  Future<void> _recoverDiscoverability() async {
    if (!_onlineDesired || _driverId == null) return;
    await retryPendingPost();
    _scheduleRecoveryFollowUp();
  }

  void _scheduleRecoveryFollowUp() {
    if (!_onlineDesired || isDiscoverable || _recoveryTimer != null) {
      return;
    }
    _recoveryTimer = Timer(_recoveryFollowUpDelay, () {
      _recoveryTimer = null;
      if (!_onlineDesired || isDiscoverable) return;
      unawaited(retryPendingPost());
    });
  }

  Future<DriverLocation?> _candidateForRecoveryPost() async {
    final pending = _pendingPost;
    if (pending != null) return pending;

    final current = _location;
    if (current != null) return current;

    return _tryLoadPlatformLastKnownLocation();
  }

  Future<void> _maybeSendKeepAlive() async {
    if (!_onlineDesired || _driverId == null) return;
    if (_postInFlight || _retryTimer != null || _pendingPost != null) return;
    if (_postingState == DriverLocationPostingState.authError) return;
    if (_permissionState == DriverLocationPermissionState.denied ||
        _permissionState == DriverLocationPermissionState.deniedForever ||
        _permissionState == DriverLocationPermissionState.servicesDisabled) {
      return;
    }

    final nowMs = DateTime.now().millisecondsSinceEpoch;
    final lastPostedAt = _lastSuccessfulPostAtMs ?? _lastPostAttemptAtMs;
    if (lastPostedAt != null && nowMs - lastPostedAt < _keepAlivePostAgeMs) {
      return;
    }

    final candidate = await _candidateForKeepAlive();
    if (candidate == null) return;

    final keepalive = candidate.copyWith(
      available: true,
      isKeepalive: true,
      heartbeatAtMs: nowMs,
    );
    await _postLocation(keepalive, force: true);
  }

  int get _keepAlivePostAgeMs => _trackingMode == DriverTrackingMode.activeRide
      ? _activeRideKeepAlivePostAgeMs
      : _onlineIdleKeepAlivePostAgeMs;

  Duration get _keepAliveCheckInterval =>
      _trackingMode == DriverTrackingMode.activeRide
      ? _activeRideKeepAliveCheckInterval
      : _onlineIdleKeepAliveCheckInterval;

  Future<DriverLocation?> _candidateForKeepAlive() async {
    final current = _location;
    if (current != null) return current;

    final acked = _lastAckedLocation;
    if (acked != null) return acked;

    return _tryLoadPlatformLastKnownLocation();
  }

  Future<DriverLocation?> _tryLoadPlatformLastKnownLocation() async {
    final driverId = _driverId;
    if (!_onlineDesired || driverId == null || kIsWeb) return null;

    try {
      final position = await Geolocator.getLastKnownPosition();
      if (position == null) return null;

      final next = _driverLocationFromPosition(
        position,
        driverId: driverId,
        available: true,
      );
      _location = next;
      _lastFixAtMs = next.sampledAtMs;
      _running = true;
      if (!requiresBackgroundUpgrade) {
        _permissionMessage = null;
      }
      notifyListeners();
      return next;
    } catch (_) {
      return null;
    }
  }

  DriverLocation _driverLocationFromPosition(
    Position position, {
    required String driverId,
    required bool available,
  }) {
    final sampledAtMs = position.timestamp.millisecondsSinceEpoch;
    return DriverLocation(
      driverId: driverId,
      lat: position.latitude,
      lng: position.longitude,
      available: available,
      sampledAtMs: sampledAtMs,
      accuracyMeters: position.accuracy.isFinite ? position.accuracy : null,
      isKeepalive: false,
    );
  }
}

class _DriverLocationAck {
  const _DriverLocationAck({
    required this.effectiveLocation,
    required this.effectiveReceivedAtMs,
  });

  final DriverLocation effectiveLocation;
  final int effectiveReceivedAtMs;

  static _DriverLocationAck? tryParse(
    String rawBody, {
    required DriverLocation fallbackLocation,
  }) {
    try {
      final decoded = jsonDecode(rawBody);
      if (decoded is! Map) return null;
      final map = decoded.cast<Object?, Object?>();

      int? asInt(Object? value) {
        if (value is int) return value;
        if (value is num) return value.toInt();
        return int.tryParse((value ?? '').toString());
      }

      double? asDouble(Object? value) {
        if (value is num) return value.toDouble();
        return double.tryParse((value ?? '').toString());
      }

      final driverId = (map['driverId'] ?? fallbackLocation.driverId)
          .toString()
          .trim();
      final effectiveReceivedAtMs =
          asInt(map['effectiveReceivedAt']) ?? asInt(map['receivedAt']);
      final effectiveSampledAtMs =
          asInt(map['effectiveSampledAtMs']) ??
          asInt(map['sampledAtMs']) ??
          fallbackLocation.sampledAtMs;
      final effectiveLat =
          asDouble(map['effectiveLat']) ??
          asDouble(map['lat']) ??
          fallbackLocation.lat;
      final effectiveLng =
          asDouble(map['effectiveLng']) ??
          asDouble(map['lng']) ??
          fallbackLocation.lng;
      final effectiveAvailable =
          switch (map['effectiveAvailable']) {
            bool value => value,
            String value => value.trim().toLowerCase() == 'true',
            num value => value != 0,
            _ => switch (map['available']) {
              bool value => value,
              String value => value.trim().toLowerCase() == 'true',
              num value => value != 0,
              _ => fallbackLocation.available,
            },
          } ??
          fallbackLocation.available;
      final effectiveIsKeepalive =
          switch (map['effectiveIsKeepalive']) {
            bool value => value,
            String value => value.trim().toLowerCase() == 'true',
            num value => value != 0,
            _ => switch (map['isKeepalive']) {
              bool value => value,
              String value => value.trim().toLowerCase() == 'true',
              num value => value != 0,
              _ => fallbackLocation.isKeepalive,
            },
          } ??
          fallbackLocation.isKeepalive;
      final effectiveHeartbeatAtMs =
          asInt(map['effectiveHeartbeatAtMs']) ??
          asInt(map['heartbeatAtMs']) ??
          fallbackLocation.heartbeatAtMs;

      if (driverId.isEmpty || effectiveReceivedAtMs == null) {
        return null;
      }

      return _DriverLocationAck(
        effectiveLocation: DriverLocation(
          driverId: driverId,
          lat: effectiveLat,
          lng: effectiveLng,
          available: effectiveAvailable,
          sampledAtMs: effectiveSampledAtMs,
          receivedAtMs: effectiveReceivedAtMs,
          isKeepalive: effectiveIsKeepalive,
          heartbeatAtMs: effectiveHeartbeatAtMs,
        ),
        effectiveReceivedAtMs: effectiveReceivedAtMs,
      );
    } catch (_) {
      return null;
    }
  }
}
