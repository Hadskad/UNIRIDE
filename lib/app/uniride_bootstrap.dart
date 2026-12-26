import 'dart:async';

import 'package:cloud_firestore/cloud_firestore.dart';
import 'package:firebase_auth/firebase_auth.dart';
import 'package:firebase_app_check/firebase_app_check.dart';
import 'package:firebase_remote_config/firebase_remote_config.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../features/auth/auth_service.dart';
import '../features/onboarding/onboarding_screen.dart';
import '../features/wallet/wallet_deposit_deep_link_host.dart';
import '../firebase/firebase_environment.dart';
import '../services/account_service.dart';
import '../services/app_update_service.dart';
import '../services/connectivity_service.dart';
import '../services/driver_payment_qr_service.dart';
import '../services/driver_wallet_startup_coordinator.dart';
import '../services/fcm_registration_service.dart';
import '../services/fcm_service.dart';
import '../services/firebase_services.dart';
import '../services/local_notification_service.dart';
import '../services/local_storage.dart';
import '../services/notification_permission_coordinator.dart';
import '../services/notification_settings_service.dart';
import '../services/onboarding_service.dart';
import '../services/student_qr_payment_service.dart';
import '../services/wallet_deposit_deep_link_service.dart';
import '../services/wallet_deposit_service.dart';
import '../services/wallet_funding_service.dart';
import '../services/permanent_funding_account_service.dart';
import '../services/wallet_read_model_service.dart';
import '../services/wallet_withdrawal_service.dart';
import '../state/app_controller.dart';
import 'app_startup_coordinator.dart';
import 'app_update_prompt_host.dart';
import 'splash/uniride_splash_screen.dart';
import 'startup_trace.dart';
import 'uniride_root.dart';
import 'uniride_theme.dart';

class UnirideBootstrap extends StatefulWidget {
  const UnirideBootstrap({super.key});

  @override
  State<UnirideBootstrap> createState() => _UnirideBootstrapState();
}

class _UnirideBootstrapState extends State<UnirideBootstrap> {
  late final Future<_Bootstrapped> _bootstrapped;
  final ValueNotifier<double> _progress = ValueNotifier<double>(0);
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
    final storageFuture = LocalStorage.create();
    final firebaseFuture = _initFirebase();
    final storage = await storageFuture;
    final startup = AppStartupCoordinator(onMilestone: StartupTrace.event);
    final connectivity = ConnectivityService();
    final localNotifications = LocalNotificationService();
    _setProgress(0.3);

    final firebase = await firebaseFuture;
    StartupTrace.mark(
      firebase == null ? 'Firebase unavailable' : 'Firebase ready',
      key: 'firebase-ready',
    );
    final authService = firebase == null
        ? null
        : AuthService(
            auth: firebase.auth,
            firestore: firebase.firestore,
            storage: storage,
          );
    final apiBase = const String.fromEnvironment('UNIRIDE_API_BASE_URL');
    final apiBaseUri = apiBase.trim().isEmpty
        ? null
        : Uri.tryParse(apiBase.trim());
    final accountService = AccountService(
      apiBaseUri: apiBaseUri,
      auth: firebase?.auth,
    );
    final walletDepositService = WalletDepositService(
      apiBaseUri: apiBaseUri,
      auth: firebase?.auth,
    );
    final walletFundingService = WalletFundingService(
      apiBaseUri: apiBaseUri,
      auth: firebase?.auth,
      storage: storage,
    );
    final permanentFundingAccountService = PermanentFundingAccountService(
      apiBaseUri: apiBaseUri,
      auth: firebase?.auth,
      storage: storage,
    );
    final walletReadModelService = WalletReadModelService(
      auth: firebase?.auth,
      firestore: firebase?.firestore,
      unifiedDriverActivityEnabled: firebase == null
          ? false
          : await _resolveUnifiedDriverActivityFlag(),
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
    final onboardingService = OnboardingService(storage: storage);
    final fcmRegistrationService = FcmRegistrationService(
      apiBaseUri: apiBaseUri,
      storage: storage,
      auth: firebase?.auth,
    );
    final fcmService = firebase == null ? null : FcmService();
    authService?.setBeforeSignOut(() async {
      try {
        final token = fcmService?.currentToken?.trim();
        if (token != null && token.isNotEmpty) {
          await fcmRegistrationService.unregisterToken(token: token);
        }
      } finally {
        await walletFundingService.clearCurrentUserCache();
        await permanentFundingAccountService.clearCurrentUserCache();
      }
    });
    final notificationSettingsService = NotificationSettingsService();
    final notificationPermissionCoordinator = NotificationPermissionCoordinator(
      notificationSettings: notificationSettingsService,
    );
    final controller = AppController(
      storage: storage,
      connectivity: connectivity,
    );
    await controller.init();
    final driverWalletStartupCoordinator = DriverWalletStartupCoordinator(
      walletReadModel: walletReadModelService,
      qrService: driverPaymentQrService,
      storage: storage,
      onMilestone: StartupTrace.mark,
    );
    final cachedDriverUid = firebase?.auth.currentUser?.uid;
    if (controller.userType == UserType.rider &&
        cachedDriverUid != null &&
        controller.profile?.id == cachedDriverUid) {
      driverWalletStartupCoordinator.startForDriver(cachedDriverUid);
    }

    final boot = _Bootstrapped(
      startup: startup,
      storage: storage,
      connectivity: connectivity,
      firebase: firebase,
      authService: authService,
      fcmService: fcmService,
      fcmRegistrationService: fcmRegistrationService,
      localNotificationService: localNotifications,
      notificationPermissionCoordinator: notificationPermissionCoordinator,
      notificationSettingsService: notificationSettingsService,
      controller: controller,
      accountService: accountService,
      appUpdateService: AppUpdateService(),
      walletDepositService: walletDepositService,
      walletFundingService: walletFundingService,
      permanentFundingAccountService: permanentFundingAccountService,
      walletReadModelService: walletReadModelService,
      walletWithdrawalService: walletWithdrawalService,
      driverPaymentQrService: driverPaymentQrService,
      driverWalletStartupCoordinator: driverWalletStartupCoordinator,
      studentQrPaymentService: studentQrPaymentService,
      walletDepositDeepLinkService: walletDepositDeepLinkService,
      onboardingService: onboardingService,
    );
    _resolvedBootstrapped = boot;
    _setProgress(1);
    StartupTrace.mark('bootstrap complete');
    return boot;
  }

  Future<bool> _resolveUnifiedDriverActivityFlag() async {
    try {
      final remoteConfig = FirebaseRemoteConfig.instance;
      await remoteConfig.setDefaults(const {
        'unified_driver_wallet_activity_enabled': true,
      });
      final enabled = remoteConfig.getBool(
        'unified_driver_wallet_activity_enabled',
      );
      unawaited(_refreshWalletRemoteConfig(remoteConfig));
      return enabled;
    } catch (_) {
      return false;
    }
  }

  Future<void> _refreshWalletRemoteConfig(
    FirebaseRemoteConfig remoteConfig,
  ) async {
    try {
      await remoteConfig.setConfigSettings(
        RemoteConfigSettings(
          fetchTimeout: const Duration(seconds: 5),
          minimumFetchInterval: const Duration(hours: 1),
        ),
      );
      await remoteConfig.fetchAndActivate();
    } catch (_) {
      // Keep the activated or default value when refresh is unavailable.
    }
  }

  Future<FirebaseServices?> _initFirebase() async {
    try {
      await initializeFirebaseForCurrentEnvironment();
      await _activateAppCheckMonitoring();
      return FirebaseServices(
        auth: FirebaseAuth.instance,
        firestore: FirebaseFirestore.instance,
      );
    } on FirebaseException catch (error) {
      if (error.code == 'duplicate-app') {
        return FirebaseServices(
          auth: FirebaseAuth.instance,
          firestore: FirebaseFirestore.instance,
        );
      }
      debugPrint('[Firebase] initializeApp failed: $error');
      return null;
    } catch (error) {
      debugPrint('[Firebase] initializeApp failed: $error');
      return null;
    }
  }

  Future<void> _activateAppCheckMonitoring() async {
    if (kIsWeb) return;
    try {
      await FirebaseAppCheck.instance.activate(
        providerAndroid: kReleaseMode
            ? const AndroidPlayIntegrityProvider()
            : const AndroidDebugProvider(),
        providerApple: kReleaseMode
            ? const AppleAppAttestWithDeviceCheckFallbackProvider()
            : const AppleDebugProvider(),
      );
      await FirebaseAppCheck.instance.setTokenAutoRefreshEnabled(true);
    } catch (error) {
      // App Check is intentionally monitor-only during this rollout. Firebase
      // Auth and Functions remain available while registration is observed.
      debugPrint(
        '[Firebase] App Check monitoring initialization failed: $error',
      );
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
        return MultiProvider(
          providers: [
            ChangeNotifierProvider<AppStartupCoordinator>.value(
              value: boot.startup,
            ),
            Provider<LocalStorage>.value(value: boot.storage),
            ChangeNotifierProvider<ConnectivityService>.value(
              value: boot.connectivity,
            ),
            ChangeNotifierProvider<AppController>.value(value: boot.controller),
            Provider<AccountService>.value(value: boot.accountService),
            Provider<AppUpdateService>.value(value: boot.appUpdateService),
            Provider<WalletDepositService>.value(
              value: boot.walletDepositService,
            ),
            Provider<WalletFundingService>.value(
              value: boot.walletFundingService,
            ),
            Provider<PermanentFundingAccountService>.value(
              value: boot.permanentFundingAccountService,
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
            ChangeNotifierProvider<DriverWalletStartupCoordinator>.value(
              value: boot.driverWalletStartupCoordinator,
            ),
            Provider<StudentQrPaymentService>.value(
              value: boot.studentQrPaymentService,
            ),
            ChangeNotifierProvider<WalletDepositDeepLinkService>.value(
              value: boot.walletDepositDeepLinkService,
            ),
            Provider<OnboardingService>.value(value: boot.onboardingService),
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
            builder: (context, child) => Listener(
              onPointerDown: (_) => boot.startup.pointerDown(),
              onPointerUp: (_) => boot.startup.pointerUp(),
              onPointerCancel: (_) => boot.startup.pointerUp(),
              child: child!,
            ),
            home: AppUpdatePromptHost(
              child: boot.onboardingService.hasCompleted
                  ? const WalletDepositDeepLinkHost(child: UnirideRoot())
                  : OnboardingScreen(
                      onboardingService: boot.onboardingService,
                      onFinished: () async {
                        if (mounted) setState(() {});
                      },
                    ),
            ),
          ),
        );
      },
    );
  }

  void _setProgress(double value) {
    final clamped = value.clamp(0.0, 1.0);
    if (_progress.value != clamped) _progress.value = clamped;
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
    required this.startup,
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
    required this.accountService,
    required this.appUpdateService,
    required this.walletDepositService,
    required this.walletFundingService,
    required this.permanentFundingAccountService,
    required this.walletReadModelService,
    required this.walletWithdrawalService,
    required this.driverPaymentQrService,
    required this.driverWalletStartupCoordinator,
    required this.studentQrPaymentService,
    required this.walletDepositDeepLinkService,
    required this.onboardingService,
  });

  final AppStartupCoordinator startup;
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
  final AccountService accountService;
  final AppUpdateService appUpdateService;
  final WalletDepositService walletDepositService;
  final WalletFundingService walletFundingService;
  final PermanentFundingAccountService permanentFundingAccountService;
  final WalletReadModelService walletReadModelService;
  final WalletWithdrawalService walletWithdrawalService;
  final DriverPaymentQrService driverPaymentQrService;
  final DriverWalletStartupCoordinator driverWalletStartupCoordinator;
  final StudentQrPaymentService studentQrPaymentService;
  final WalletDepositDeepLinkService walletDepositDeepLinkService;
  final OnboardingService onboardingService;
  bool _disposed = false;

  void dispose() {
    if (_disposed) return;
    _disposed = true;
    startup.dispose();
    driverWalletStartupCoordinator.dispose();
    studentQrPaymentService.dispose();
    walletFundingService.dispose();
    permanentFundingAccountService.dispose();
    controller.dispose();
    connectivity.dispose();
    unawaited(fcmService?.dispose());
    unawaited(localNotificationService.dispose());
  }
}
