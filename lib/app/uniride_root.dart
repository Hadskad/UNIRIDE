import 'dart:async';

import 'package:firebase_messaging/firebase_messaging.dart';
import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../features/auth/auth_service.dart';
import '../screens/driver_home_screen.dart';
import '../services/connectivity_service.dart';
import '../services/fcm_registration_service.dart';
import '../services/fcm_service.dart';
import '../services/driver_offers_realtime_service.dart';
import '../services/local_notification_service.dart';
import '../services/pickup_service.dart';
import '../services/ride_realtime_service.dart';
import '../services/ride_recovery_service.dart';
import '../services/student_qr_payment_service.dart';
import '../services/supabase_auth_bridge.dart';
import '../models/realtime/recovery_reason.dart';
import '../state/app_controller.dart';
import 'startup_trace.dart';
import 'uniride_shell.dart';

class UnirideRoot extends StatefulWidget {
  const UnirideRoot({
    super.key,
    required this.navigatorKey,
    required this.supabaseAuthBridge,
  });

  final GlobalKey<NavigatorState> navigatorKey;
  final SupabaseAuthBridge? supabaseAuthBridge;

  @override
  State<UnirideRoot> createState() => _UnirideRootState();
}

class _UnirideRootState extends State<UnirideRoot> with WidgetsBindingObserver {
  StreamSubscription<String>? _tokenSub;
  StreamSubscription<RemoteMessage>? _foregroundSub;
  StreamSubscription<RemoteMessage>? _openedSub;
  StreamSubscription<NotificationRoutePayload>? _localNotificationTapSub;
  StreamSubscription? _authSub;
  ConnectivityService? _connectivity;
  DriverOffersRealtimeService? _driverOffersRealtime;
  StudentQrPaymentService? _studentQrPaymentService;
  AppLifecycleState _lifecycleState = AppLifecycleState.resumed;

  String? _latestFcmToken;
  String? _lastFirestoreSyncKey;
  String? _lastBackendSyncKey;
  bool _registeringToken = false;
  Timer? _registrationRetryTimer;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    WidgetsBinding.instance.addPostFrameCallback((_) {
      unawaited(_initFcm());
    });
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final driverOffers = context.read<DriverOffersRealtimeService>();
    if (!identical(_driverOffersRealtime, driverOffers)) {
      _driverOffersRealtime?.removeListener(_handleDriverOfferAlertsChanged);
      _driverOffersRealtime = driverOffers;
      _driverOffersRealtime?.addListener(_handleDriverOfferAlertsChanged);
    }
    _studentQrPaymentService = context.read<StudentQrPaymentService>();
  }

  Future<void> _initFcm() async {
    StartupTrace.mark('FCM init start');
    final fcm = context.read<FcmService?>();
    if (fcm == null) {
      StartupTrace.mark('FCM skipped', key: 'fcm-ready');
      return;
    }
    final auth = context.read<AuthService?>();
    final connectivity = context.read<ConnectivityService>();
    final localNotifications = context.read<LocalNotificationService>();
    final pickupService = context.read<PickupService>();

    // The Android channels are normally initialized during bootstrap. Keep this
    // idempotent guard here so alternate/test bootstraps cannot initialize FCM
    // before the high-urgency channel exists.
    await localNotifications.init();
    StartupTrace.mark('local notifications ready');
    await fcm.init();
    StartupTrace.mark('FCM ready', key: 'fcm-ready');
    if (!mounted) return;

    _latestFcmToken = fcm.currentToken?.trim();

    _tokenSub?.cancel();
    _tokenSub = fcm.tokenStream.listen((token) {
      _latestFcmToken = token.trim();
      unawaited(_registerTokenIfPossible());
    });

    _foregroundSub?.cancel();
    _foregroundSub = fcm.foregroundMessages.listen(_onForegroundMessage);

    _openedSub?.cancel();
    _openedSub = fcm.openedAppMessages.listen(_onOpenedFromNotification);

    _localNotificationTapSub?.cancel();
    _localNotificationTapSub = localNotifications.tapStream.listen(
      _onLocalNotificationTapped,
    );

    final initial = fcm.takeInitialMessage();
    if (initial != null) {
      _onOpenedFromNotification(initial);
    }

    final localLaunchPayload = localNotifications.takeLaunchPayload();
    if (localLaunchPayload != null) {
      _onLocalNotificationTapped(localLaunchPayload);
    }

    _authSub?.cancel();
    if (auth != null) {
      _authSub = auth.authStateChanges().listen((user) {
        if (user == null) {
          _resetRegistrationCache(fcm);
          return;
        }
        unawaited(_refreshTokenAndRegister());
        unawaited(_recoverPendingQrPaymentQuietly());
        unawaited(pickupService.syncManagedHubs());
      });
    }

    _connectivity?.removeListener(_handleConnectivityChange);
    _connectivity = connectivity;
    _connectivity?.addListener(_handleConnectivityChange);

    unawaited(_registerTokenIfPossible());
    StartupTrace.mark('FCM listeners ready');
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    _lifecycleState = state;
    if (state == AppLifecycleState.resumed) {
      unawaited(_refreshTokenAndRegister());
      unawaited(context.read<DriverOffersRealtimeService>().handleAppResumed());
      unawaited(context.read<RideRealtimeService>().handleAppResumed());
      unawaited(_recoverPendingQrPaymentQuietly());
    }
  }

  Future<void> _recoverPendingQrPaymentQuietly() async {
    final service = _studentQrPaymentService;
    if (service == null) return;
    try {
      final recovery = await service.recoverPendingQrPayment();
      if (!mounted || recovery == null || !recovery.isSuccessful) return;
      final messenger = ScaffoldMessenger.maybeOf(context);
      messenger?.showSnackBar(
        const SnackBar(content: Text('A previous QR payment was confirmed.')),
      );
    } catch (_) {
      // Payment recovery is opportunistic; the Pay Driver screen can retry safely.
    }
  }

  void _onForegroundMessage(RemoteMessage message) {
    final data = message.data;
    final rideId = (data['rideId'] ?? '').toString().trim();
    final type = (data['type'] ?? '').toString().trim();

    if (rideId.isNotEmpty && type.isNotEmpty && type != 'new_ride_request') {
      _refreshRideStatus(rideId);
    }

    if (type == 'ride_accepted') {
      return;
    }

    if (type == 'new_ride_request') {
      final navContext = widget.navigatorKey.currentContext;
      if (navContext != null) {
        final shouldShow = navContext
            .read<DriverOffersRealtimeService>()
            .shouldShowForegroundFcmOfferNotification(
              rideId: rideId,
              offerId: _optionalMessageData(message, 'offerId'),
              eventId: _optionalMessageData(message, 'eventId'),
              driverId: _optionalMessageData(message, 'driverId'),
              createdAt: _parseMessageDateTime(message, 'createdAt'),
            );
        if (!shouldShow) return;
        unawaited(
          navContext.read<DriverOffersRealtimeService>().recoverNow(
            reason: RecoveryReason.notification,
            resubscribe: false,
          ),
        );
      }
      unawaited(_showDriverRideRequestNotification(message));
      return;
    }

    if (type == 'scheduled_ride_status') {
      unawaited(_showScheduledRideStatusNotification(message));
      return;
    }

    if (type == 'student_daily_campaign') {
      unawaited(_showStudentCampaignNotification(message));
      return;
    }

    final notification = message.notification;
    final title = notification?.title?.trim();
    final body = notification?.body?.trim();
    if ((title == null || title.isEmpty) && (body == null || body.isEmpty)) {
      return;
    }

    final context = widget.navigatorKey.currentContext;
    if (context == null) return;

    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(
        content: Text(
          [
            if (title != null && title.isNotEmpty) title,
            if (body != null && body.isNotEmpty) body,
          ].join('\n'),
        ),
      ),
    );
  }

  Future<void> _showDriverRideRequestNotification(RemoteMessage message) async {
    final navContext = widget.navigatorKey.currentContext;
    if (navContext == null) return;

    final controller = navContext.read<AppController>();
    if (controller.userType != UserType.rider) return;

    final localNotifications = navContext.read<LocalNotificationService>();
    final messenger = ScaffoldMessenger.maybeOf(navContext);
    final shown = await localNotifications
        .showForegroundRideRequestNotification(message);
    if (shown) return;

    final notification = message.notification;
    final title = notification?.title?.trim();
    final body = notification?.body?.trim();
    if ((title == null || title.isEmpty) && (body == null || body.isEmpty)) {
      return;
    }

    if (!mounted || messenger == null) return;

    messenger.showSnackBar(
      SnackBar(
        content: Text(
          [
            if (title != null && title.isNotEmpty) title,
            if (body != null && body.isNotEmpty) body,
          ].join('\n'),
        ),
      ),
    );
  }

  Future<void> _showScheduledRideStatusNotification(
    RemoteMessage message,
  ) async {
    final navContext = widget.navigatorKey.currentContext;
    if (navContext == null) return;

    final localNotifications = navContext.read<LocalNotificationService>();
    final messenger = ScaffoldMessenger.maybeOf(navContext);
    final shown = await localNotifications
        .showForegroundScheduledRideNotification(message);
    if (shown) return;

    final notification = message.notification;
    final title = notification?.title?.trim();
    final body = notification?.body?.trim();
    if ((title == null || title.isEmpty) && (body == null || body.isEmpty)) {
      return;
    }

    if (!mounted || messenger == null) return;

    messenger.showSnackBar(
      SnackBar(
        content: Text(
          [
            if (title != null && title.isNotEmpty) title,
            if (body != null && body.isNotEmpty) body,
          ].join('\n'),
        ),
      ),
    );
  }

  Future<void> _showStudentCampaignNotification(RemoteMessage message) async {
    final navContext = widget.navigatorKey.currentContext;
    if (navContext == null) return;

    final controller = navContext.read<AppController>();
    if (controller.userType != UserType.student) return;

    final localNotifications = navContext.read<LocalNotificationService>();
    final messenger = ScaffoldMessenger.maybeOf(navContext);
    final shown = await localNotifications
        .showForegroundStudentCampaignNotification(message);
    if (shown) return;

    final notification = message.notification;
    final title = notification?.title?.trim();
    final body = notification?.body?.trim();
    if ((title == null || title.isEmpty) && (body == null || body.isEmpty)) {
      return;
    }

    if (!mounted || messenger == null) return;

    messenger.showSnackBar(
      SnackBar(
        content: Text(
          [
            if (title != null && title.isNotEmpty) title,
            if (body != null && body.isNotEmpty) body,
          ].join('\n'),
        ),
      ),
    );
  }

  void _handleDriverOfferAlertsChanged() {
    final alerts = _driverOffersRealtime?.takePendingForegroundAlerts();
    if (alerts == null || alerts.isEmpty) return;
    for (final alert in alerts) {
      unawaited(_showRealtimeRideRequestAlert(alert));
    }
  }

  Future<void> _showRealtimeRideRequestAlert(
    DriverOfferForegroundAlert alert,
  ) async {
    if (_lifecycleState != AppLifecycleState.resumed) return;

    final navContext = widget.navigatorKey.currentContext;
    if (navContext == null) return;

    final controller = navContext.read<AppController>();
    if (controller.userType != UserType.rider) return;

    final localNotifications = navContext.read<LocalNotificationService>();
    final messenger = ScaffoldMessenger.maybeOf(navContext);
    final payload = NotificationRoutePayload(
      rideId: alert.rideId,
      type: 'new_ride_request',
      offerId: alert.offerId,
      driverId: alert.driverId,
      eventId: alert.eventId,
      notificationIdentity: alert.notificationIdentity,
      createdAt: alert.createdAt?.millisecondsSinceEpoch.toString(),
    );
    final shown = await _tryShowRealtimeRideRequestNotification(
      localNotifications: localNotifications,
      payload: payload,
      alert: alert,
    );
    if (shown) return;

    if (!mounted || messenger == null) return;
    messenger.showSnackBar(
      SnackBar(content: Text('${alert.title}\n${alert.body}')),
    );
  }

  Future<bool> _tryShowRealtimeRideRequestNotification({
    required LocalNotificationService localNotifications,
    required NotificationRoutePayload payload,
    required DriverOfferForegroundAlert alert,
  }) async {
    try {
      return await localNotifications.showForegroundRideRequestAlert(
        payload: payload,
        title: alert.title,
        body: alert.body,
      );
    } catch (error) {
      debugPrint(
        '[UnirideRoot] realtime ride request foreground alert failed: $error',
      );
      return false;
    }
  }

  void _onOpenedFromNotification(RemoteMessage message) {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      final payload = NotificationRoutePayload(
        rideId: (message.data['rideId'] ?? '').toString().trim(),
        type: (message.data['type'] ?? '').toString().trim(),
        offerId: _optionalMessageData(message, 'offerId'),
        driverId: _optionalMessageData(message, 'driverId'),
        eventId: _optionalMessageData(message, 'eventId'),
        notificationIdentity: _optionalMessageData(
          message,
          'notificationIdentity',
        ),
        createdAt: _optionalMessageData(message, 'createdAt'),
      );
      unawaited(_routeFromNotificationPayload(payload));
    });
  }

  void _onLocalNotificationTapped(NotificationRoutePayload payload) {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      unawaited(_routeFromNotificationPayload(payload));
    });
  }

  Future<void> _routeFromNotificationPayload(
    NotificationRoutePayload payload,
  ) async {
    final rideId = payload.rideId.trim();
    final type = payload.type.trim();
    if (rideId.isEmpty || type.isEmpty) return;

    final navContext = widget.navigatorKey.currentContext;
    if (navContext == null) return;

    final controller = navContext.read<AppController>();

    if (type == 'new_ride_request' && controller.userType == UserType.rider) {
      final driverOffers = navContext.read<DriverOffersRealtimeService>();
      driverOffers.recordFcmOfferOpened(
        rideId: rideId,
        offerId: payload.offerId,
        eventId: payload.eventId,
        driverId: payload.driverId,
        notificationIdentity: payload.notificationIdentity,
        createdAt: _parsePayloadDateTime(payload.createdAt),
      );
      driverOffers.markNotificationTapRecoveryPending();
      if (!mounted) return;
      final latestContext = widget.navigatorKey.currentContext;
      if (latestContext == null) return;
      if (!latestContext.mounted) return;
      await showDriverRequestsBottomSheet(latestContext);
      return;
    }

    await navContext.read<RideRecoveryService>().recoverFromNotification(
      navContext,
      rideId: rideId,
    );
    if (!mounted) return;
    final latestContext = widget.navigatorKey.currentContext;
    if (latestContext == null) return;
    if (!latestContext.mounted) return;
    await latestContext.read<RideRealtimeService>().recoverNow(
      reason: RecoveryReason.notification,
      rideIdOverride: rideId,
    );
  }

  void _handleConnectivityChange() {
    final connectivity = _connectivity;
    if (!mounted || connectivity == null || !connectivity.isOnline) return;
    unawaited(_refreshTokenAndRegister());
  }

  void _refreshRideStatus(String rideId) {
    final navContext = widget.navigatorKey.currentContext;
    if (navContext == null) return;
    unawaited(
      navContext.read<RideRealtimeService>().recoverNow(
        reason: RecoveryReason.notification,
        rideIdOverride: rideId,
      ),
    );
  }

  String? _optionalMessageData(RemoteMessage message, String key) {
    final trimmed = (message.data[key] ?? '').toString().trim();
    return trimmed.isEmpty ? null : trimmed;
  }

  DateTime? _parseMessageDateTime(RemoteMessage message, String key) {
    return _parsePayloadDateTime(_optionalMessageData(message, key));
  }

  DateTime? _parsePayloadDateTime(String? rawValue) {
    final raw = (rawValue ?? '').trim();
    if (raw.isEmpty) return null;
    final epochMs = int.tryParse(raw);
    if (epochMs != null) {
      return DateTime.fromMillisecondsSinceEpoch(epochMs);
    }
    return DateTime.tryParse(raw);
  }

  Future<void> _refreshTokenAndRegister() async {
    final fcm = context.read<FcmService?>();
    if (fcm == null) return;

    await fcm.refreshToken();
    if (!mounted) return;

    final currentToken = fcm.currentToken?.trim();
    if (currentToken != null && currentToken.isNotEmpty) {
      _latestFcmToken = currentToken;
    }
    final authBridge = widget.supabaseAuthBridge;
    if (authBridge != null) {
      await authBridge.refreshNow(
        forceRefresh: true,
        reason: RecoveryReason.authRefresh,
      );
    }
    await _registerTokenIfPossible();
  }

  void _resetRegistrationCache(FcmService fcm) {
    _lastFirestoreSyncKey = null;
    _lastBackendSyncKey = null;
    fcm.clearRegistrationDiagnostics();
    _registrationRetryTimer?.cancel();
    _registrationRetryTimer = null;
  }

  Future<void> _registerTokenIfPossible() async {
    if (_registeringToken) return;

    final fcm = context.read<FcmService?>();
    final token = (_latestFcmToken ?? fcm?.currentToken)?.trim();
    if (token == null || token.isEmpty) return;

    final auth = context.read<AuthService?>();
    final user = auth?.currentUser;
    if (auth == null || user == null) return;

    final platform = fcm?.platformLabel() ?? 'unknown';
    final registration = context.read<FcmRegistrationService>();
    final syncKey = '${user.uid}|$platform|$token';

    _registeringToken = true;
    try {
      if (_lastFirestoreSyncKey != syncKey && fcm != null) {
        _lastFirestoreSyncKey = syncKey;
        fcm.recordFirestoreRegistration(
          success: true,
          uid: user.uid,
          detail:
              'Skipped client Firestore mirror. Backend token registration is authoritative.',
        );
      }

      if (!registration.isConfigured) {
        fcm?.recordBackendRegistration(
          configured: false,
          uid: user.uid,
          detail: 'UNIRIDE_API_BASE_URL is not configured.',
        );
        return;
      }

      if (_lastBackendSyncKey == syncKey || fcm == null) return;

      fcm.markBackendRegistrationPending(configured: true, uid: user.uid);
      final result = await registration.registerToken(
        token: token,
        platform: platform,
      );
      if (result.ok) {
        _lastBackendSyncKey = syncKey;
        _registrationRetryTimer?.cancel();
        _registrationRetryTimer = null;
      } else {
        _registrationRetryTimer?.cancel();
        _registrationRetryTimer = Timer(const Duration(seconds: 30), () {
          if (!mounted) return;
          unawaited(_refreshTokenAndRegister());
        });
      }
      fcm.recordBackendRegistration(
        configured: true,
        success: result.ok,
        uid: user.uid,
        detail: result.detail,
      );
    } finally {
      _registeringToken = false;
    }
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _connectivity?.removeListener(_handleConnectivityChange);
    _driverOffersRealtime?.removeListener(_handleDriverOfferAlertsChanged);
    _tokenSub?.cancel();
    _foregroundSub?.cancel();
    _openedSub?.cancel();
    _localNotificationTapSub?.cancel();
    _authSub?.cancel();
    _registrationRetryTimer?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return const UnirideShell();
  }
}
