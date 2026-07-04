import 'dart:async';

import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import 'package:firebase_auth/firebase_auth.dart';
import 'package:firebase_core/firebase_core.dart';
import 'package:cloud_firestore/cloud_firestore.dart';
import 'package:hive_ce_flutter/hive_ce_flutter.dart';

import '../services/connectivity_service.dart';
import '../services/account_service.dart';
import '../services/android_driver_tracking_bridge.dart';
import '../services/android_driver_tracking_snapshot_service.dart';
import '../features/auth/auth_service.dart';
import '../services/driver_location_service.dart';
import '../services/driver_payment_qr_service.dart';
import '../services/driver_offers_polling_service.dart';
import '../services/driver_request_service.dart';
import '../services/fcm_registration_service.dart';
import '../services/fcm_service.dart';
import '../services/firebase_services.dart';
import '../services/local_notification_service.dart';
import '../services/local_storage.dart';
import '../services/notification_settings_service.dart';
import '../services/pickup_service.dart';
import '../services/ride_service.dart';
import '../services/ride_action_service.dart';
import '../services/ride_config_service.dart';
import '../services/ride_realtime_service.dart';
import '../services/ride_recovery_service.dart';
import '../services/shared_scheduled_ride_onboarding_service.dart';
import '../services/sync_service.dart';
import '../services/ride_session_service.dart';
import '../services/student_qr_payment_service.dart';
import '../services/supabase_auth_bridge.dart';
import '../services/supabase_client_service.dart';
import '../services/upload_service.dart';
import '../services/wallet_deposit_deep_link_service.dart';
import '../services/wallet_deposit_service.dart';
import '../services/wallet_read_model_service.dart';
import '../services/wallet_withdrawal_service.dart';
import '../services/driver_offers_realtime_service.dart';
import '../state/app_controller.dart';
import '../firebase/firebase_environment.dart';
import 'uniride_theme.dart';
import 'uniride_root.dart';
import 'splash/uniride_splash_screen.dart';
import '../features/wallet/wallet_deposit_deep_link_host.dart';

class UnirideBootstrap extends StatefulWidget {
  const UnirideBootstrap({super.key});

  @override
  State<UnirideBootstrap> createState() => _UnirideBootstrapState();
}

class _UnirideBootstrapState extends State<UnirideBootstrap> {
  static const int _nativeTrackingInitMaxAttempts = 4;
  static const Duration _nativeTrackingInitBaseDelay = Duration(
    milliseconds: 600,
  );
  static const Duration _nativeTrackingInitMaxDelay = Duration(seconds: 5);

  late final Future<_Bootstrapped> _bootstrapped;
  final ValueNotifier<double> _progress = ValueNotifier<double>(0.0);
  final GlobalKey<NavigatorState> _navigatorKey = GlobalKey<NavigatorState>();
  _Bootstrapped? _resolvedBootstrapped;

  @override
  void initState() {
    super.initState();
    _bootstrapped = _bootstrap();
  }

  Future<_Bootstrapped> _bootstrap() async {
    _setProgress(0.08);
    final storage = await LocalStorage.create();
    _setProgress(0.18);
    final connectivity = ConnectivityService();
    await connectivity.start();
    _setProgress(0.28);

    await Hive.initFlutter();

    final firebase = await _initFirebase();
    _setProgress(0.38);
    final authService = firebase == null
        ? null
        : AuthService(auth: firebase.auth, firestore: firebase.firestore);
    final supabase = await SupabaseClientService.fromEnvironment();
    final supabaseAuthBridge = firebase == null
        ? null
        : SupabaseAuthBridge(auth: firebase.auth, supabase: supabase);

    final apiBase = const String.fromEnvironment('UNIRIDE_API_BASE_URL');
    final apiBaseUri = apiBase.trim().isEmpty
        ? null
        : Uri.tryParse(apiBase.trim());
    final uploadService = UploadService(
      apiBaseUri: apiBaseUri,
      auth: firebase?.auth,
    );
    final rideService = RideService(
      apiBaseUri: apiBaseUri,
      auth: firebase?.auth,
    );
    final androidDriverTrackingBridge = AndroidDriverTrackingBridge();
    final androidDriverTrackingSnapshotService =
        AndroidDriverTrackingSnapshotService(
          bridge: androidDriverTrackingBridge,
        );
    const driverLocationPostingEnabled = bool.fromEnvironment(
      'UNIRIDE_DRIVER_LOCATION_POSTING_ENABLED',
      defaultValue: false,
    );
    final driverLocationService = DriverLocationService(
      apiBaseUri: apiBaseUri,
      storage: storage,
      auth: firebase?.auth,
      androidBridge: androidDriverTrackingBridge,
      androidSnapshotService: androidDriverTrackingSnapshotService,
      driverLocationPostingEnabled: driverLocationPostingEnabled,
    );
    final driverRequestService = DriverRequestService(
      apiBaseUri: apiBaseUri,
      auth: firebase?.auth,
    );
    final rideActionService = RideActionService(
      apiBaseUri: apiBaseUri,
      auth: firebase?.auth,
    );
    final rideConfigService = RideConfigService(
      storage: storage,
      connectivity: connectivity,
      apiBaseUri: apiBaseUri,
    );
    final accountService = AccountService(
      apiBaseUri: apiBaseUri,
      auth: firebase?.auth,
    );
    final walletDepositService = WalletDepositService(
      apiBaseUri: apiBaseUri,
      auth: firebase?.auth,
    );
    final walletReadModelService = WalletReadModelService(
      auth: firebase?.auth,
      firestore: firebase?.firestore,
    );
    final walletWithdrawalService = WalletWithdrawalService(
      apiBaseUri: apiBaseUri,
      auth: firebase?.auth,
    );
    final driverPaymentQrService = DriverPaymentQrService(
      apiBaseUri: apiBaseUri,
      storage: storage,
      auth: firebase?.auth,
    );
    final studentQrPaymentService = StudentQrPaymentService(
      apiBaseUri: apiBaseUri,
      auth: firebase?.auth,
      storage: storage,
    );
    final walletDepositDeepLinkService = WalletDepositDeepLinkService(
      walletDepositService: walletDepositService,
    );
    final rideSessionService = RideSessionService(storage: storage);
    final sharedScheduledRideOnboardingService =
        SharedScheduledRideOnboardingService(storage: storage);
    final rideRecoveryService = RideRecoveryService();
    final fcmRegistrationService = FcmRegistrationService(
      apiBaseUri: apiBaseUri,
      auth: firebase?.auth,
    );
    final pickupService = PickupService(
      connectivity: connectivity,
      uploadService: uploadService,
    );
    final syncService = SyncService(
      connectivity: connectivity,
      rideService: rideService,
      sharedRideSeatCapacityProvider: () =>
          rideConfigService.sharedRideSeatCapacity,
    );
    final localNotificationService = LocalNotificationService();
    final notificationSettingsService = NotificationSettingsService();

    _setProgress(0.56);
    await Future.wait([
      pickupService.init(),
      syncService.init(),
      driverLocationService.init(),
      rideSessionService.init(),
      rideConfigService.init(),
    ]);
    _setProgress(0.72);

    final controller = AppController(
      storage: storage,
      connectivity: connectivity,
    );
    await controller.init();
    final driverOffersPollingService = DriverOffersPollingService(
      controller: controller,
      driverLocationService: driverLocationService,
      driverRequestService: driverRequestService,
      rideSessionService: rideSessionService,
    );
    final driverOffersRealtimeService = DriverOffersRealtimeService(
      supabase: supabase,
      authBridge: supabaseAuthBridge,
      controller: controller,
      rideSessionService: rideSessionService,
      fallbackPollingService: driverOffersPollingService,
      connectivity: connectivity,
    );
    final rideRealtimeService = RideRealtimeService(
      supabase: supabase,
      authBridge: supabaseAuthBridge,
      rideSessionService: rideSessionService,
      syncService: syncService,
      rideService: rideService,
      connectivity: connectivity,
    );
    _setProgress(0.92);

    final boot = _Bootstrapped(
      storage: storage,
      connectivity: connectivity,
      firebase: firebase,
      authService: authService,
      fcmService: firebase == null ? null : FcmService(),
      fcmRegistrationService: fcmRegistrationService,
      localNotificationService: localNotificationService,
      notificationSettingsService: notificationSettingsService,
      controller: controller,
      pickupService: pickupService,
      rideService: rideService,
      driverLocationService: driverLocationService,
      driverOffersPollingService: driverOffersPollingService,
      driverRequestService: driverRequestService,
      rideActionService: rideActionService,
      rideConfigService: rideConfigService,
      accountService: accountService,
      walletDepositService: walletDepositService,
      walletReadModelService: walletReadModelService,
      walletWithdrawalService: walletWithdrawalService,
      driverPaymentQrService: driverPaymentQrService,
      studentQrPaymentService: studentQrPaymentService,
      walletDepositDeepLinkService: walletDepositDeepLinkService,
      androidDriverTrackingBridge: androidDriverTrackingBridge,
      androidDriverTrackingSnapshotService:
          androidDriverTrackingSnapshotService,
      rideSessionService: rideSessionService,
      sharedScheduledRideOnboardingService:
          sharedScheduledRideOnboardingService,
      rideRecoveryService: rideRecoveryService,
      syncService: syncService,
      supabase: supabase,
      supabaseAuthBridge: supabaseAuthBridge,
      driverOffersRealtimeService: driverOffersRealtimeService,
      rideRealtimeService: rideRealtimeService,
    );
    _resolvedBootstrapped = boot;
    unawaited(_startDeferredServices(boot));
    return boot;
  }

  Future<void> _startDeferredServices(_Bootstrapped boot) async {
    unawaited(_startNativeTrackingSnapshotWithRetry(boot));

    try {
      await boot.supabaseAuthBridge?.start();
    } catch (error) {
      debugPrint(
        '[Bootstrap] deferred Supabase auth bridge start failed: $error',
      );
    }
  }

  Future<void> _startNativeTrackingSnapshotWithRetry(_Bootstrapped boot) async {
    Object? lastError;
    for (
      var attempt = 1;
      attempt <= _nativeTrackingInitMaxAttempts;
      attempt++
    ) {
      if (boot.isDisposed) return;

      try {
        await boot.androidDriverTrackingSnapshotService.init();
        return;
      } catch (error) {
        lastError = error;
        if (attempt == _nativeTrackingInitMaxAttempts) break;

        final delay = _nativeTrackingInitDelay(attempt);
        debugPrint(
          '[Bootstrap] deferred native tracking init failed '
          '(attempt $attempt/$_nativeTrackingInitMaxAttempts); '
          'retrying in ${delay.inMilliseconds}ms: $error',
        );
        await Future<void>.delayed(delay);
      }
    }

    debugPrint(
      '[Bootstrap] deferred native tracking init failed after '
      '$_nativeTrackingInitMaxAttempts attempts; using default snapshot: '
      '$lastError',
    );
  }

  Duration _nativeTrackingInitDelay(int failedAttempt) {
    final multiplier = 1 << (failedAttempt - 1);
    final milliseconds =
        _nativeTrackingInitBaseDelay.inMilliseconds * multiplier;
    return Duration(
      milliseconds: milliseconds.clamp(
        _nativeTrackingInitBaseDelay.inMilliseconds,
        _nativeTrackingInitMaxDelay.inMilliseconds,
      ),
    );
  }

  Future<FirebaseServices?> _initFirebase() async {
    try {
      if (Firebase.apps.isEmpty) {
        await initializeFirebaseForCurrentEnvironment();
      } else {
        Firebase.app();
      }
      return FirebaseServices(
        auth: FirebaseAuth.instance,
        firestore: FirebaseFirestore.instance,
      );
    } on FirebaseException catch (e) {
      if (e.code == 'duplicate-app') {
        debugPrint('[Firebase] default app already initialized; continuing.');
        return FirebaseServices(
          auth: FirebaseAuth.instance,
          firestore: FirebaseFirestore.instance,
        );
      }
      debugPrint('[Firebase] initializeApp failed: $e');
      return null;
    } catch (e) {
      debugPrint('[Firebase] initializeApp failed: $e');
      return null;
    }
  }

  @override
  Widget build(BuildContext context) {
    return FutureBuilder<_Bootstrapped>(
      future: _bootstrapped,
      builder: (context, snapshot) {
        if (!snapshot.hasData) {
          return MaterialApp(
            title: 'Uniride',
            debugShowCheckedModeBanner: false,
            theme: UnirideTheme.light(),
            home: UnirideSplashScreen(
              progressListenable: _progress,
              versionText: '',
            ),
          );
        }

        final boot = snapshot.data!;
        _setProgress(1.0);

        return MultiProvider(
          providers: [
            Provider.value(value: boot.storage),
            ChangeNotifierProvider<ConnectivityService>.value(
              value: boot.connectivity,
            ),
            ChangeNotifierProvider<AppController>.value(value: boot.controller),
            ChangeNotifierProvider<PickupService>.value(
              value: boot.pickupService,
            ),
            Provider<RideService>.value(value: boot.rideService),
            ChangeNotifierProvider<DriverLocationService>.value(
              value: boot.driverLocationService,
            ),
            ChangeNotifierProvider<DriverOffersPollingService>.value(
              value: boot.driverOffersPollingService,
            ),
            Provider<SupabaseClientService>.value(value: boot.supabase),
            ChangeNotifierProvider<DriverOffersRealtimeService>.value(
              value: boot.driverOffersRealtimeService,
            ),
            ChangeNotifierProvider<RideRealtimeService>.value(
              value: boot.rideRealtimeService,
            ),
            Provider<DriverRequestService>.value(
              value: boot.driverRequestService,
            ),
            Provider<RideActionService>.value(value: boot.rideActionService),
            ChangeNotifierProvider<RideConfigService>.value(
              value: boot.rideConfigService,
            ),
            Provider<AccountService>.value(value: boot.accountService),
            Provider<WalletDepositService>.value(
              value: boot.walletDepositService,
            ),
            Provider<WalletReadModelService>.value(
              value: boot.walletReadModelService,
            ),
            Provider<WalletWithdrawalService>.value(
              value: boot.walletWithdrawalService,
            ),
            Provider<DriverPaymentQrService>.value(
              value: boot.driverPaymentQrService,
            ),
            Provider<StudentQrPaymentService>.value(
              value: boot.studentQrPaymentService,
            ),
            ChangeNotifierProvider<WalletDepositDeepLinkService>.value(
              value: boot.walletDepositDeepLinkService,
            ),
            Provider<AndroidDriverTrackingBridge>.value(
              value: boot.androidDriverTrackingBridge,
            ),
            ChangeNotifierProvider<AndroidDriverTrackingSnapshotService>.value(
              value: boot.androidDriverTrackingSnapshotService,
            ),
            ChangeNotifierProvider<RideSessionService>.value(
              value: boot.rideSessionService,
            ),
            Provider<SharedScheduledRideOnboardingService>.value(
              value: boot.sharedScheduledRideOnboardingService,
            ),
            Provider<RideRecoveryService>.value(
              value: boot.rideRecoveryService,
            ),
            ChangeNotifierProvider<SyncService>.value(value: boot.syncService),
            Provider<FirebaseServices?>.value(value: boot.firebase),
            Provider<AuthService?>.value(value: boot.authService),
            Provider<FcmService?>.value(value: boot.fcmService),
            Provider<FcmRegistrationService>.value(
              value: boot.fcmRegistrationService,
            ),
            Provider<LocalNotificationService>.value(
              value: boot.localNotificationService,
            ),
            Provider<NotificationSettingsService>.value(
              value: boot.notificationSettingsService,
            ),
          ],
          child: MaterialApp(
            title: 'Uniride',
            debugShowCheckedModeBanner: false,
            theme: UnirideTheme.light(),
            navigatorKey: _navigatorKey,
            home: WalletDepositDeepLinkHost(
              child: UnirideRoot(
                navigatorKey: _navigatorKey,
                supabaseAuthBridge: boot.supabaseAuthBridge,
              ),
            ),
          ),
        );
      },
    );
  }

  void _setProgress(double next) {
    final clamped = next.clamp(0.0, 1.0);
    if (_progress.value == clamped) return;
    _progress.value = clamped;
  }

  @override
  void dispose() {
    _resolvedBootstrapped?.dispose();
    _progress.dispose();
    super.dispose();
  }
}

class _Bootstrapped {
  _Bootstrapped({
    required this.storage,
    required this.connectivity,
    required this.firebase,
    required this.authService,
    required this.fcmService,
    required this.fcmRegistrationService,
    required this.localNotificationService,
    required this.notificationSettingsService,
    required this.controller,
    required this.pickupService,
    required this.rideService,
    required this.driverLocationService,
    required this.driverOffersPollingService,
    required this.driverRequestService,
    required this.rideActionService,
    required this.rideConfigService,
    required this.accountService,
    required this.walletDepositService,
    required this.walletReadModelService,
    required this.walletWithdrawalService,
    required this.driverPaymentQrService,
    required this.studentQrPaymentService,
    required this.walletDepositDeepLinkService,
    required this.androidDriverTrackingBridge,
    required this.androidDriverTrackingSnapshotService,
    required this.rideSessionService,
    required this.sharedScheduledRideOnboardingService,
    required this.rideRecoveryService,
    required this.syncService,
    required this.supabase,
    required this.supabaseAuthBridge,
    required this.driverOffersRealtimeService,
    required this.rideRealtimeService,
  });

  final LocalStorage storage;
  final ConnectivityService connectivity;
  final FirebaseServices? firebase;
  final AuthService? authService;
  final FcmService? fcmService;
  final FcmRegistrationService fcmRegistrationService;
  final LocalNotificationService localNotificationService;
  final NotificationSettingsService notificationSettingsService;
  final AppController controller;
  final PickupService pickupService;
  final RideService rideService;
  final DriverLocationService driverLocationService;
  final DriverOffersPollingService driverOffersPollingService;
  final DriverRequestService driverRequestService;
  final RideActionService rideActionService;
  final RideConfigService rideConfigService;
  final AccountService accountService;
  final WalletDepositService walletDepositService;
  final WalletReadModelService walletReadModelService;
  final WalletWithdrawalService walletWithdrawalService;
  final DriverPaymentQrService driverPaymentQrService;
  final StudentQrPaymentService studentQrPaymentService;
  final WalletDepositDeepLinkService walletDepositDeepLinkService;
  final AndroidDriverTrackingBridge androidDriverTrackingBridge;
  final AndroidDriverTrackingSnapshotService
  androidDriverTrackingSnapshotService;
  final RideSessionService rideSessionService;
  final SharedScheduledRideOnboardingService
  sharedScheduledRideOnboardingService;
  final RideRecoveryService rideRecoveryService;
  final SyncService syncService;
  final SupabaseClientService supabase;
  final SupabaseAuthBridge? supabaseAuthBridge;
  final DriverOffersRealtimeService driverOffersRealtimeService;
  final RideRealtimeService rideRealtimeService;
  bool _disposed = false;

  bool get isDisposed => _disposed;

  void dispose() {
    if (_disposed) return;
    _disposed = true;
    driverOffersRealtimeService.dispose();
    rideRealtimeService.dispose();
    androidDriverTrackingSnapshotService.dispose();
    rideConfigService.dispose();
    supabaseAuthBridge?.dispose();
    unawaited(supabase.dispose());
  }
}
