import 'dart:async';

import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import 'package:firebase_auth/firebase_auth.dart';
import 'package:firebase_core/firebase_core.dart';
import 'package:cloud_firestore/cloud_firestore.dart';
import 'package:hive_ce_flutter/hive_ce_flutter.dart';

import '../services/connectivity_service.dart';
import '../services/account_service.dart';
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
import '../services/notification_permission_coordinator.dart';
import '../services/notification_settings_service.dart';
import '../services/pickup_service.dart';
import '../services/ride_service.dart';
import '../services/ride_action_service.dart';
import '../services/ride_config_service.dart';
import '../services/ride_realtime_service.dart';
import '../services/ride_recovery_service.dart';
import '../features/onboarding/onboarding_screen.dart';
import '../services/onboarding_service.dart';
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
import 'app_update_prompt_host.dart';
import 'startup_trace.dart';

class UnirideBootstrap extends StatefulWidget {
  const UnirideBootstrap({super.key});

  @override
  State<UnirideBootstrap> createState() => _UnirideBootstrapState();
}

class _UnirideBootstrapState extends State<UnirideBootstrap> {
  late final Future<_Bootstrapped> _bootstrapped;
  final ValueNotifier<double> _progress = ValueNotifier<double>(0.0);
  final GlobalKey<NavigatorState> _navigatorKey = GlobalKey<NavigatorState>();
  _Bootstrapped? _resolvedBootstrapped;

  @override
  void initState() {
    super.initState();
    StartupTrace.mark('bootstrap widget initState');
    _bootstrapped = _bootstrap();
  }

  Future<_Bootstrapped> _bootstrap() async {
    StartupTrace.mark('bootstrap start');
    _setProgress(0.08);
    final storage = await LocalStorage.create();
    StartupTrace.mark('local storage ready');
    final localNotificationService = LocalNotificationService();
    await localNotificationService.init();
    StartupTrace.mark('local notifications ready');
    _setProgress(0.18);
    final connectivity = ConnectivityService();
    _setProgress(0.24);

    final firebase = await _initFirebase();
    StartupTrace.mark(
      firebase == null ? 'Firebase unavailable' : 'Firebase ready',
      key: 'firebase-ready',
    );
    _setProgress(0.38);
    final authService = firebase == null
        ? null
        : AuthService(auth: firebase.auth, firestore: firebase.firestore);
    final supabase = SupabaseClientService.fromEnvironment();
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
    final driverLocationService = DriverLocationService(
      apiBaseUri: apiBaseUri,
      storage: storage,
      auth: firebase?.auth,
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
      storage: storage,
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
    final onboardingService = OnboardingService(storage: storage);
    final sharedScheduledRideOnboardingService =
        SharedScheduledRideOnboardingService(storage: storage);
    final rideRecoveryService = RideRecoveryService();
    final fcmRegistrationService = FcmRegistrationService(
      apiBaseUri: apiBaseUri,
      storage: storage,
      auth: firebase?.auth,
    );
    final fcmService = firebase == null ? null : FcmService();
    authService?.setBeforeSignOut(() async {
      await fcmService?.refreshToken();
      final token = fcmService?.currentToken?.trim();
      if (token == null || token.isEmpty) return;
      await fcmRegistrationService.unregisterToken(token: token);
    });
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
    final notificationSettingsService = NotificationSettingsService();
    final notificationPermissionCoordinator = NotificationPermissionCoordinator(
      notificationSettings: notificationSettingsService,
    );

    _setProgress(0.56);
    await rideSessionService.init();
    StartupTrace.mark('ride session cache ready');
    _setProgress(0.64);

    final controller = AppController(
      storage: storage,
      connectivity: connectivity,
    );
    await controller.init();
    StartupTrace.mark('app controller cache ready');
    _setProgress(0.76);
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
      fcmService: fcmService,
      fcmRegistrationService: fcmRegistrationService,
      localNotificationService: localNotificationService,
      notificationPermissionCoordinator: notificationPermissionCoordinator,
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
      rideSessionService: rideSessionService,
      onboardingService: onboardingService,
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
    StartupTrace.mark('bootstrap complete');
    unawaited(_startDeferredServices(boot));
    return boot;
  }

  Future<void> _startDeferredServices(_Bootstrapped boot) async {
    StartupTrace.mark('deferred services start');
    try {
      await boot.connectivity.start();
      StartupTrace.mark('connectivity ready');
    } catch (error) {
      debugPrint('[Bootstrap] deferred connectivity start failed: $error');
    }

    try {
      await Hive.initFlutter();
      StartupTrace.mark('Hive ready');
    } catch (error) {
      debugPrint('[Bootstrap] deferred Hive init failed: $error');
    }

    try {
      await Future.wait([
        boot.pickupService.init(),
        boot.syncService.init(),
        boot.rideConfigService.init(),
      ]);
      StartupTrace.mark('deferred local services ready');
    } catch (error) {
      debugPrint('[Bootstrap] deferred local service init failed: $error');
    }

    try {
      await boot.supabase.ensureInitialized();
      StartupTrace.mark('Supabase ready');
    } catch (error) {
      debugPrint('[Bootstrap] deferred Supabase init failed: $error');
    }

    try {
      await boot.supabaseAuthBridge?.start();
      StartupTrace.mark('Supabase auth bridge ready');
    } catch (error) {
      debugPrint(
        '[Bootstrap] deferred Supabase auth bridge start failed: $error',
      );
    }
    StartupTrace.mark('deferred services complete');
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
            title: 'DigiCamp',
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
            ChangeNotifierProvider<RideSessionService>.value(
              value: boot.rideSessionService,
            ),
            Provider<OnboardingService>.value(value: boot.onboardingService),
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
            Provider<NotificationPermissionCoordinator>.value(
              value: boot.notificationPermissionCoordinator,
            ),
            Provider<NotificationSettingsService>.value(
              value: boot.notificationSettingsService,
            ),
          ],
          child: MaterialApp(
            title: 'DigiCamp',
            debugShowCheckedModeBanner: false,
            theme: UnirideTheme.light(),
            navigatorKey: _navigatorKey,
            home: AppUpdatePromptHost(
              child: boot.onboardingService.hasCompleted
                  ? WalletDepositDeepLinkHost(
                      child: UnirideRoot(
                        navigatorKey: _navigatorKey,
                        supabaseAuthBridge: boot.supabaseAuthBridge,
                      ),
                    )
                  : OnboardingScreen(
                      onboardingService: boot.onboardingService,
                      onFinished: () async {
                        if (!mounted) return;
                        setState(() {});
                      },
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
    required this.notificationPermissionCoordinator,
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
    required this.rideSessionService,
    required this.onboardingService,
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
  final NotificationPermissionCoordinator notificationPermissionCoordinator;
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
  final RideSessionService rideSessionService;
  final OnboardingService onboardingService;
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
    rideConfigService.dispose();
    supabaseAuthBridge?.dispose();
    unawaited(supabase.dispose());
  }
}
