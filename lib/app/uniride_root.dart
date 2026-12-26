import 'dart:async';

import 'package:firebase_messaging/firebase_messaging.dart';
import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../features/auth/auth_service.dart';
import '../features/wallet/funding_intent_detail_sheet.dart';
import '../services/connectivity_service.dart';
import '../services/driver_wallet_startup_coordinator.dart';
import '../services/fcm_registration_service.dart';
import '../services/fcm_service.dart';
import '../services/funding_resolution_notification.dart';
import '../services/local_notification_service.dart';
import '../services/student_qr_payment_service.dart';
import '../state/app_controller.dart';
import 'app_startup_coordinator.dart';
import 'startup_trace.dart';
import 'uniride_shell.dart';

class UnirideRoot extends StatefulWidget {
  const UnirideRoot({super.key});

  @override
  State<UnirideRoot> createState() => _UnirideRootState();
}

class _UnirideRootState extends State<UnirideRoot> with WidgetsBindingObserver {
  StreamSubscription<String>? _tokenSub;
  StreamSubscription<RemoteMessage>? _foregroundSub;
  StreamSubscription<RemoteMessage>? _openedNotificationSub;
  StreamSubscription<Map<String, dynamic>>? _localNotificationSub;
  StreamSubscription? _authSub;
  StreamSubscription<QrPaymentRecoveryResult>? _qrRecoverySub;
  ConnectivityService? _connectivity;
  DriverWalletStartupCoordinator? _driverWalletStartup;
  StudentQrPaymentService? _studentQrPaymentService;
  AppStartupCoordinator? _startup;

  String? _latestFcmToken;
  String? _lastBackendSyncKey;
  bool _authBound = false;
  bool _notificationsInitialized = false;
  bool _notificationsInitializing = false;
  bool _registeringToken = false;
  bool _refreshingRegistration = false;
  bool _foreground = true;
  int? _homeGeneration;
  Timer? _registrationRetryTimer;
  FundingResolutionNotification? _pendingFundingNotification;
  final Set<String> _openedFundingNotifications = <String>{};
  bool _openingFundingNotification = false;
  String? _notificationSessionUid;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    _studentQrPaymentService = context.read<StudentQrPaymentService>();
    _driverWalletStartup = context.read<DriverWalletStartupCoordinator>();
    if (_authBound) return;
    _authBound = true;
    _startup = context.read<AppStartupCoordinator?>();
    _startup?.addListener(_handleStartupChanged);
    final auth = context.read<AuthService?>();
    _notificationSessionUid = auth?.currentUser?.uid;
    _startup?.setSession(auth?.currentUser?.uid);
    _authSub = auth?.authStateChanges().listen((user) {
      if (!mounted) return;
      if (_notificationSessionUid != user?.uid) {
        _notificationSessionUid = user?.uid;
        _pendingFundingNotification = null;
        _openedFundingNotifications.clear();
      }
      final previousGeneration = _startup?.generation;
      _startup?.setSession(user?.uid);
      if (user == null ||
          (_driverWalletStartup?.state.userId != null &&
              _driverWalletStartup?.state.userId != user.uid)) {
        _driverWalletStartup?.resetSession();
      }
      if (previousGeneration != _startup?.generation) {
        _resetRegistrationState();
        _studentQrPaymentService?.setAutomaticRecoveryAvailable(false);
      }
      if (user != null) _queueTokenRegistration();
    });
    _connectivity = context.read<ConnectivityService>();
    _connectivity?.addListener(_handleConnectivityChange);
    _qrRecoverySub = _studentQrPaymentService?.recoveryUpdates.listen((result) {
      if (!mounted || !_foreground || !result.isSuccessful) return;
      ScaffoldMessenger.maybeOf(context)?.showSnackBar(
        const SnackBar(content: Text('A previous QR payment was confirmed.')),
      );
    });
  }

  void _handleStartupChanged() {
    final startup = _startup;
    if (!mounted || startup == null || !startup.hasHome) return;
    if (_homeGeneration == startup.generation) return;
    _homeGeneration = startup.generation;
    unawaited(_startPostPriorityServices(startup));
    _tryOpenFundingNotification();
  }

  Future<void> _startPostPriorityServices(AppStartupCoordinator startup) async {
    final controller = context.read<AppController>();
    final generation = startup.generation;
    if (controller.userType == UserType.rider) {
      final walletStartup = _driverWalletStartup;
      if (walletStartup != null && !walletStartup.state.gateReleased) {
        await walletStartup.waitUntilPriorityReleased();
        if (!mounted || !startup.isCurrent(generation)) return;
      }
    }
    StartupTrace.mark('post-wallet startup released');
    await _runQuietly('connectivity', () async {
      await _connectivity?.start();
      if (!mounted || !startup.isCurrent(generation)) return;
      if (_connectivity?.isOnline == true) _refreshDriverQrIfNeeded();
    });
    if (!mounted || !startup.isCurrent(generation)) return;

    _updateQrRecoveryAvailability();
    startup.enqueueOptional(
      'notification registration',
      _initializeNotificationsIfAllowed,
      delay: startup.idleDelay,
    );
  }

  Future<void> _runQuietly(
    String task,
    Future<void> Function() operation,
  ) async {
    try {
      await operation();
    } catch (error) {
      debugPrint('[Startup] $task failed: ${error.runtimeType}');
    }
  }

  Future<void> _initializeNotificationsIfAllowed() async {
    if (!mounted) return;
    if (_notificationsInitialized) {
      _queueTokenRegistration();
      return;
    }
    if (_notificationsInitializing) return;
    final fcm = context.read<FcmService?>();
    if (fcm == null) return;
    _notificationsInitializing = true;
    try {
      await fcm.startListening();
      if (!mounted) return;
      final localNotifications = context.read<LocalNotificationService>();
      await localNotifications.init();
      if (!mounted) return;
      _tokenSub = fcm.tokenStream.listen((token) {
        _latestFcmToken = token.trim();
        _queueTokenRegistration();
      });
      _foregroundSub = fcm.foregroundMessages.listen((message) {
        unawaited(
          _runQuietly('foreground notification', () async {
            await context
                .read<LocalNotificationService>()
                .showForegroundNotification(message);
          }),
        );
      });
      _openedNotificationSub = fcm.openedAppMessages.listen((message) {
        _queueFundingNotification(message.data);
      });
      _localNotificationSub = localNotifications.selectedPayloads.listen(
        _queueFundingNotification,
      );
      final initialLocalPayload = localNotifications.takeInitialPayload();
      if (initialLocalPayload != null) {
        _queueFundingNotification(initialLocalPayload);
      }
      final initialMessage = fcm.takeInitialMessage();
      if (initialMessage != null) {
        _queueFundingNotification(initialMessage.data);
      }
      _notificationsInitialized = true;

      await fcm.refreshPermissionState();
      if (!mounted || !_notificationPermissionAllowsRegistration(fcm)) return;
      await fcm.refreshToken();
      _latestFcmToken = fcm.currentToken?.trim();
      await _registerTokenIfPossible();
    } finally {
      _notificationsInitializing = false;
    }
  }

  void _queueFundingNotification(Map<String, dynamic> data) {
    final notification = FundingResolutionNotification.tryParse(data);
    if (!mounted || notification == null) return;
    if (_openedFundingNotifications.contains(notification.deduplicationKey)) {
      return;
    }
    _pendingFundingNotification = notification;
    _tryOpenFundingNotification();
  }

  void _tryOpenFundingNotification() {
    final notification = _pendingFundingNotification;
    final startup = _startup;
    if (!mounted ||
        notification == null ||
        _openingFundingNotification ||
        startup == null ||
        !startup.hasHome ||
        context.read<AppController>().userType != UserType.student ||
        context.read<AuthService?>()?.currentUser == null) {
      return;
    }
    _pendingFundingNotification = null;
    _openingFundingNotification = true;
    _openedFundingNotifications.add(notification.deduplicationKey);
    WidgetsBinding.instance.addPostFrameCallback((_) async {
      try {
        if (!mounted) return;
        await showFundingIntentDetailSheet(
          context,
          intentId: notification.intentId,
        );
      } finally {
        _openingFundingNotification = false;
        if (mounted) _tryOpenFundingNotification();
      }
    });
  }

  bool _notificationPermissionAllowsRegistration(FcmService fcm) {
    final status = fcm.diagnostics.permissionStatus;
    return status == AuthorizationStatus.authorized.name ||
        status == AuthorizationStatus.provisional.name;
  }

  void _queueTokenRegistration() {
    scheduleMicrotask(() {
      if (mounted) unawaited(_refreshTokenAndRegister());
    });
  }

  Future<void> _refreshTokenAndRegister() async {
    if (!mounted || _refreshingRegistration) return;
    final fcm = context.read<FcmService?>();
    if (fcm == null || !_notificationsInitialized) return;
    _refreshingRegistration = true;
    try {
      await fcm.refreshPermissionState();
      if (!mounted || !_notificationPermissionAllowsRegistration(fcm)) return;
      if ((fcm.currentToken ?? '').trim().isEmpty) await fcm.refreshToken();
      if (!mounted) return;
      _latestFcmToken = fcm.currentToken?.trim();
      await _registerTokenIfPossible();
    } finally {
      _refreshingRegistration = false;
    }
  }

  Future<void> _registerTokenIfPossible() async {
    if (_registeringToken || _connectivity?.isOnline == false) return;
    final fcm = context.read<FcmService?>();
    final token = (_latestFcmToken ?? fcm?.currentToken)?.trim();
    if (token == null || token.isEmpty || fcm == null) return;
    final auth = context.read<AuthService?>();
    final user = auth?.currentUser;
    if (user == null) return;
    final platform = fcm.platformLabel();
    final syncKey = '${user.uid}|$platform|$token';
    if (_lastBackendSyncKey == syncKey) return;
    final registration = context.read<FcmRegistrationService>();
    if (!registration.isConfigured) {
      fcm.recordBackendRegistration(
        configured: false,
        uid: user.uid,
        detail: 'UNIRIDE_API_BASE_URL is not configured.',
      );
      return;
    }

    _registeringToken = true;
    try {
      fcm.markBackendRegistrationPending(configured: true, uid: user.uid);
      final result = await registration.registerToken(
        token: token,
        platform: platform,
      );
      if (!mounted || auth?.currentUser?.uid != user.uid) return;
      if (result.ok) {
        _lastBackendSyncKey = syncKey;
        _registrationRetryTimer?.cancel();
        _registrationRetryTimer = null;
      } else {
        _scheduleRegistrationRetry();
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

  void _scheduleRegistrationRetry() {
    _registrationRetryTimer?.cancel();
    _registrationRetryTimer = Timer(const Duration(seconds: 30), () {
      if (mounted) _queueTokenRegistration();
    });
  }

  void _resetRegistrationState() {
    _latestFcmToken = null;
    _lastBackendSyncKey = null;
    _registrationRetryTimer?.cancel();
    _registrationRetryTimer = null;
    context.read<FcmService?>()?.clearRegistrationDiagnostics();
  }

  void _handleConnectivityChange() {
    _updateQrRecoveryAvailability();
    if (_connectivity?.isOnline != true) return;
    _refreshDriverQrIfNeeded();
    _queueTokenRegistration();
  }

  void _refreshDriverQrIfNeeded() {
    final walletStartup = _driverWalletStartup;
    if (!mounted ||
        context.read<AppController>().userType != UserType.rider ||
        walletStartup == null ||
        walletStartup.state.userId == null ||
        walletStartup.state.qrServerConfirmed ||
        walletStartup.state.qrRefreshing) {
      return;
    }
    walletStartup.refreshQr();
  }

  void _updateQrRecoveryAvailability() {
    if (!mounted) return;
    _studentQrPaymentService?.setAutomaticRecoveryAvailable(
      _foreground &&
          _startup?.hasHome == true &&
          _connectivity?.isOnline != false &&
          context.read<AppController>().userType == UserType.student,
    );
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    _foreground = state == AppLifecycleState.resumed;
    _startup?.setForeground(_foreground);
    _updateQrRecoveryAvailability();
    if (!_foreground || !mounted) return;
    _refreshDriverQrIfNeeded();
    _queueTokenRegistration();
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _startup?.removeListener(_handleStartupChanged);
    _connectivity?.removeListener(_handleConnectivityChange);
    _tokenSub?.cancel();
    _foregroundSub?.cancel();
    _openedNotificationSub?.cancel();
    _localNotificationSub?.cancel();
    _authSub?.cancel();
    _qrRecoverySub?.cancel();
    _studentQrPaymentService?.setAutomaticRecoveryAvailable(false);
    _registrationRetryTimer?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => const UnirideShell();
}
