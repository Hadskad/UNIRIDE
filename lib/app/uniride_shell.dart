import 'dart:async';

import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import 'package:firebase_auth/firebase_auth.dart';

import 'startup_trace.dart';
import 'app_startup_coordinator.dart';
import 'uniride_theme.dart';
import '../features/auth/auth_service.dart';
import '../features/auth/login_screen.dart';
import '../features/auth/driver_phone_setup_recovery_screen.dart';
import '../features/auth/driver_phone_verification_screen.dart';
import '../features/auth/user_phone_setup_recovery_screen.dart';
import '../features/auth/user_phone_verification_screen.dart';
import '../features/auth/role_selection_screen.dart';
import '../features/auth/email_profile_setup_screen.dart';
import '../features/auth/email_verification_screen.dart';
import '../models/user_profile.dart';
import '../ui/manual_retry_throttle.dart';
import '../features/rider/rider_home.dart';
import '../features/student/student_home.dart';
import '../services/driver_wallet_startup_coordinator.dart';
import '../state/app_controller.dart';

class UnirideShell extends StatelessWidget {
  const UnirideShell({super.key});

  @override
  Widget build(BuildContext context) {
    final authService = context.watch<AuthService?>();
    if (authService == null) return const _AuthUnavailable();
    return _SessionGate(authService: authService);
  }
}

class _SessionGate extends StatefulWidget {
  const _SessionGate({required this.authService});

  final AuthService authService;

  @override
  State<_SessionGate> createState() => _SessionGateState();
}

class _SessionGateState extends State<_SessionGate> {
  late Stream<AppSessionState> _sessionStream;
  bool _retrying = false;

  @override
  void initState() {
    super.initState();
    _sessionStream = widget.authService.sessionStateChanges();
  }

  @override
  void didUpdateWidget(covariant _SessionGate oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (!identical(oldWidget.authService, widget.authService)) {
      _sessionStream = widget.authService.sessionStateChanges();
    }
  }

  Future<void> _retrySession() async {
    if (_retrying) return;
    setState(() => _retrying = true);
    try {
      await widget.authService.currentUser?.getIdTokenResult(true);
    } catch (_) {
      // Re-subscribing below exposes a sanitized session error if refresh fails.
    }
    if (!mounted) return;
    setState(() {
      _retrying = false;
      _sessionStream = widget.authService.sessionStateChanges();
    });
  }

  @override
  Widget build(BuildContext context) {
    return StreamBuilder<AppSessionState>(
      stream: _sessionStream,
      builder: (context, snapshot) {
        if (!snapshot.hasData && !snapshot.hasError) {
          return const _AuthLoading(message: 'Verifying your session');
        }
        final session = snapshot.data;
        if (snapshot.hasError || session?.error != null) {
          return _ClaimSyncError(
            title: 'Could not verify your session',
            message:
                'We could not securely restore your session. Check your connection and try again.',
            retryLabel: _retrying ? 'Checking...' : 'Try again',
            onRetry: _retrying ? null : () => unawaited(_retrySession()),
            onSignOut: widget.authService.signOut,
          );
        }

        final user = session?.user;
        if (user == null) {
          return LoginScreen(authService: widget.authService);
        }

        final recoveryPhone = widget.authService
            .pendingDriverPasswordRecoveryPhone(user);
        if (recoveryPhone != null) {
          return DriverPhoneVerificationScreen.passwordRecoveryCompletion(
            authService: widget.authService,
            phone: recoveryPhone,
          );
        }
        final userRecoveryPhone = widget.authService
            .pendingUserPasswordRecoveryPhone(user);
        if (userRecoveryPhone != null) {
          return UserPhoneVerificationScreen.passwordRecoveryCompletion(
            authService: widget.authService,
            phone: userRecoveryPhone,
          );
        }

        if (session?.canReadAppData != true) {
          if (widget.authService.isPhonePasswordDriver(user)) {
            return DriverPhoneSetupRecoveryScreen(
              authService: widget.authService,
              user: user,
            );
          }
          if (widget.authService.isPhonePasswordUser(user)) {
            return UserPhoneSetupRecoveryScreen(
              authService: widget.authService,
              user: user,
            );
          }
          return const _AuthLoading(message: 'Finishing secure sign-in');
        }

        final controller = context.watch<AppController>();
        final cachedProfileState = _cachedCompleteProfileState(
          controller: controller,
          user: user,
        );
        return _ProfileGate(
          authService: widget.authService,
          user: user,
          cachedProfileState: cachedProfileState,
        );
      },
    );
  }
}

class _ProfileGate extends StatefulWidget {
  const _ProfileGate({
    required this.authService,
    required this.user,
    required this.cachedProfileState,
  });

  final AuthService authService;
  final User user;
  final UserProfileState? cachedProfileState;

  @override
  State<_ProfileGate> createState() => _ProfileGateState();
}

class _ProfileGateState extends State<_ProfileGate> {
  static const _retryDelays = <Duration>[
    Duration(milliseconds: 300),
    Duration(seconds: 1),
    Duration(seconds: 3),
  ];

  late Stream<UserProfileState> _profileStream;
  Timer? _automaticRetry;
  int _automaticRetryCount = 0;
  bool _retrying = false;

  @override
  void initState() {
    super.initState();
    _profileStream = widget.authService.watchUserProfileState(widget.user.uid);
  }

  @override
  void didUpdateWidget(covariant _ProfileGate oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (!identical(oldWidget.authService, widget.authService) ||
        oldWidget.user.uid != widget.user.uid) {
      _automaticRetry?.cancel();
      _automaticRetryCount = 0;
      _profileStream = widget.authService.watchUserProfileState(
        widget.user.uid,
      );
    }
  }

  @override
  void dispose() {
    _automaticRetry?.cancel();
    super.dispose();
  }

  bool _isRetryableProfileError(Object? error) {
    if (error is! FirebaseException) return false;
    return const {
      'aborted',
      'deadline-exceeded',
      'internal',
      'permission-denied',
      'resource-exhausted',
      'unavailable',
      'unknown',
    }.contains(error.code);
  }

  void _scheduleAutomaticRetry(Object? error) {
    if (!_isRetryableProfileError(error) ||
        _automaticRetry != null ||
        _automaticRetryCount >= _retryDelays.length) {
      return;
    }
    final delay = _retryDelays[_automaticRetryCount];
    _automaticRetryCount += 1;
    _automaticRetry = Timer(delay, () {
      _automaticRetry = null;
      unawaited(_retryProfile(automatic: true));
    });
  }

  Future<void> _retryProfile({bool automatic = false}) async {
    if (_retrying) return;
    if (mounted) setState(() => _retrying = true);
    try {
      await widget.user.getIdTokenResult(true);
    } catch (_) {
      // The recreated listener below will retain a sanitized failure state.
    }
    if (!mounted) return;
    setState(() {
      _retrying = false;
      if (!automatic) _automaticRetryCount = 0;
      _profileStream = widget.authService.watchUserProfileState(
        widget.user.uid,
      );
    });
  }

  String _profileErrorMessage(Object? error) {
    if (error is FirebaseException && error.code == 'permission-denied') {
      return 'Your secure session changed while loading your profile. We are restoring it now.';
    }
    if (error is FirebaseException &&
        const {
          'aborted',
          'deadline-exceeded',
          'internal',
          'resource-exhausted',
          'unavailable',
          'unknown',
        }.contains(error.code)) {
      return 'Your profile is temporarily unavailable. Check your connection and try again.';
    }
    return 'We could not safely read your account profile. Try again or sign out and contact support.';
  }

  @override
  Widget build(BuildContext context) {
    return StreamBuilder<UserProfileState>(
      key: ValueKey(widget.user.uid),
      stream: _profileStream,
      initialData:
          widget.cachedProfileState ?? const UserProfileState.loading(),
      builder: (context, profileSnapshot) {
        final profileState = _effectiveProfileState(
          remoteState: profileSnapshot.data,
          cachedState: widget.cachedProfileState,
        );
        if (profileState == null ||
            profileState.status == UserProfileStatus.loading) {
          return const _AuthLoading();
        }

        if (profileState.status == UserProfileStatus.error) {
          _scheduleAutomaticRetry(profileState.error);
          if (_automaticRetryCount <= _retryDelays.length &&
              _automaticRetry != null) {
            return const _AuthLoading(message: 'Restoring your profile');
          }
          return _ClaimSyncError(
            title: 'Could not load your profile',
            message: _profileErrorMessage(profileState.error),
            retryLabel: _retrying ? 'Checking...' : 'Try again',
            onRetry: _retrying ? null : () => unawaited(_retryProfile()),
            onSignOut: widget.authService.signOut,
          );
        }

        _automaticRetry?.cancel();
        _automaticRetry = null;
        _automaticRetryCount = 0;

        switch (profileState.status) {
          case UserProfileStatus.loading:
          case UserProfileStatus.error:
            return const _AuthLoading();
          case UserProfileStatus.missing:
          case UserProfileStatus.incomplete:
            if (widget.authService.isPhonePasswordDriver(widget.user)) {
              return DriverPhoneSetupRecoveryScreen(
                authService: widget.authService,
                user: widget.user,
              );
            }
            if (widget.authService.isPhonePasswordUser(widget.user)) {
              return UserPhoneSetupRecoveryScreen(
                authService: widget.authService,
                user: widget.user,
              );
            }
            if (!AuthService.isInternalPhoneAliasEmail(widget.user.email) &&
                widget.user.providerData.any(
                  (provider) => provider.providerId == 'password',
                )) {
              if (!widget.user.emailVerified) {
                return EmailVerificationScreen(
                  authService: widget.authService,
                  user: widget.user,
                );
              }
              return EmailProfileSetupScreen(
                authService: widget.authService,
                user: widget.user,
              );
            }
            return RoleSelectionScreen(
              authService: widget.authService,
              user: widget.user,
              existingDoc: profileState.doc,
            );
          case UserProfileStatus.complete:
            StartupTrace.mark(
              profileState.isFromCache
                  ? 'profile ready (cached)'
                  : 'profile ready (remote)',
              key: 'profile-ready',
            );
            final userDoc = profileState.doc;
            if (userDoc == null) return const _AuthLoading();
            final blockUntilVerified =
                _shouldBlockOnClaimVerification(
                  cachedState: widget.cachedProfileState,
                  userDoc: userDoc,
                ) ||
                (widget.authService.isPhonePasswordUser(widget.user) &&
                    !profileState.isFromCache &&
                    profileState.claimsSync?.isSynced != true);
            return _ClaimReadyGate(
              authService: widget.authService,
              user: widget.user,
              userDoc: userDoc,
              claimsSync: profileState.claimsSync,
              profileIsFromCache: profileState.isFromCache,
              blockUntilVerified: blockUntilVerified,
              child: _HydratedAuthedShell(user: widget.user, userDoc: userDoc),
            );
        }
      },
    );
  }
}

UserProfileState? _effectiveProfileState({
  required UserProfileState? remoteState,
  required UserProfileState? cachedState,
}) {
  if (remoteState == null || remoteState.status == UserProfileStatus.loading) {
    return cachedState ?? remoteState;
  }
  if (remoteState.status == UserProfileStatus.error && cachedState != null) {
    return cachedState;
  }
  return remoteState;
}

UserProfileState? _cachedCompleteProfileState({
  required AppController controller,
  required User user,
}) {
  final type = controller.userType;
  final profile = controller.profile;
  if (type == null || profile == null || profile.id != user.uid) {
    return null;
  }

  final doc = UserDoc(
    uid: user.uid,
    name: profile.name,
    phone: profile.phone,
    role: _appRoleFromUserType(type),
    createdAt: null,
    plateNumber: profile.plateNumber,
  );
  if (!doc.isComplete) return null;

  return UserProfileState(
    status: UserProfileStatus.complete,
    doc: doc,
    claimsSync: null,
    isFromCache: true,
    error: null,
  );
}

bool _shouldBlockOnClaimVerification({
  required UserProfileState? cachedState,
  required UserDoc userDoc,
}) {
  final cachedDoc = cachedState?.doc;
  if (cachedDoc == null) return true;
  return cachedDoc.uid != userDoc.uid || cachedDoc.role != userDoc.role;
}

AppRole _appRoleFromUserType(UserType type) {
  return switch (type) {
    UserType.student => AppRole.student,
    UserType.rider => AppRole.rider,
  };
}

class _AuthLoading extends StatelessWidget {
  const _AuthLoading({this.message = 'Loading...'});

  final String message;

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: Colors.transparent,
      body: Stack(
        fit: StackFit.expand,
        children: [
          const DecoratedBox(
            decoration: BoxDecoration(
              gradient: LinearGradient(
                begin: Alignment.topCenter,
                end: Alignment.bottomCenter,
                colors: [
                  UnirideTheme.splashBlueTop,
                  UnirideTheme.splashBlueBottom,
                ],
              ),
            ),
          ),
          SafeArea(
            child: Center(
              child: Padding(
                padding: const EdgeInsets.all(20),
                child: ConstrainedBox(
                  constraints: const BoxConstraints(maxWidth: 420),
                  child: Column(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Container(
                        width: 56,
                        height: 56,
                        decoration: BoxDecoration(
                          color: Colors.white.withValues(alpha: 0.12),
                          borderRadius: BorderRadius.circular(18),
                          border: Border.all(
                            color: Colors.white.withValues(alpha: 0.18),
                          ),
                        ),
                        child: const Icon(
                          Icons.electric_rickshaw,
                          color: Colors.white,
                          size: 28,
                        ),
                      ),
                      const SizedBox(height: 14),
                      Text(
                        message,
                        textAlign: TextAlign.center,
                        style: Theme.of(context).textTheme.titleLarge?.copyWith(
                          color: Colors.white,
                          fontWeight: FontWeight.w900,
                        ),
                      ),
                      const SizedBox(height: 10),
                      const SizedBox(
                        width: 34,
                        height: 34,
                        child: CircularProgressIndicator(
                          strokeWidth: 3,
                          color: UnirideTheme.splashGold,
                        ),
                      ),
                      const SizedBox(height: 12),
                      Text(
                        '',
                        textAlign: TextAlign.center,
                        style: Theme.of(context).textTheme.bodyMedium?.copyWith(
                          color: Colors.white.withValues(alpha: 0.85),
                          fontWeight: FontWeight.w600,
                        ),
                      ),
                    ],
                  ),
                ),
              ),
            ),
          ),
        ],
      ),
    );
  }
}

class _AuthUnavailable extends StatelessWidget {
  const _AuthUnavailable();

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: Colors.transparent,
      body: Stack(
        fit: StackFit.expand,
        children: [
          const DecoratedBox(
            decoration: BoxDecoration(
              gradient: LinearGradient(
                begin: Alignment.topCenter,
                end: Alignment.bottomCenter,
                colors: [
                  UnirideTheme.splashBlueTop,
                  UnirideTheme.splashBlueBottom,
                ],
              ),
            ),
          ),
          SafeArea(
            child: Center(
              child: Padding(
                padding: const EdgeInsets.all(20),
                child: ConstrainedBox(
                  constraints: const BoxConstraints(maxWidth: 420),
                  child: Column(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      const Icon(
                        Icons.lock_outline,
                        color: Colors.white,
                        size: 36,
                      ),
                      const SizedBox(height: 16),
                      Text(
                        'Sign in is unavailable',
                        textAlign: TextAlign.center,
                        style: Theme.of(context).textTheme.titleLarge?.copyWith(
                          color: Colors.white,
                          fontWeight: FontWeight.w900,
                        ),
                      ),
                      const SizedBox(height: 12),
                      Text(
                        'Authentication did not initialize. Please restart the app and try again.',
                        textAlign: TextAlign.center,
                        style: Theme.of(context).textTheme.bodyMedium?.copyWith(
                          color: Colors.white.withValues(alpha: 0.85),
                          fontWeight: FontWeight.w600,
                        ),
                      ),
                    ],
                  ),
                ),
              ),
            ),
          ),
        ],
      ),
    );
  }
}

class _ClaimReadyGate extends StatefulWidget {
  const _ClaimReadyGate({
    required this.authService,
    required this.user,
    required this.userDoc,
    required this.claimsSync,
    required this.profileIsFromCache,
    required this.blockUntilVerified,
    required this.child,
  });

  final AuthService authService;
  final User user;
  final UserDoc userDoc;
  final ClaimsSyncState? claimsSync;
  final bool profileIsFromCache;
  final bool blockUntilVerified;
  final Widget child;

  @override
  State<_ClaimReadyGate> createState() => _ClaimReadyGateState();
}

class _ClaimReadyGateState extends State<_ClaimReadyGate> {
  late final ManualRetryController _claimSyncRetry = ManualRetryController();
  Future<void>? _verification;
  String? _verificationKey;
  Object? _verificationError;

  @override
  void initState() {
    super.initState();
    _claimSyncRetry.addListener(_handleRetryStateChanged);
    _startClaimVerification();
  }

  @override
  void dispose() {
    _claimSyncRetry.dispose();
    super.dispose();
  }

  @override
  void didUpdateWidget(covariant _ClaimReadyGate oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.user.uid != widget.user.uid ||
        oldWidget.userDoc.role != widget.userDoc.role) {
      _claimSyncRetry.reset();
      _verification = null;
      _verificationKey = null;
      _verificationError = null;
      _startClaimVerification();
    }
  }

  void _handleRetryStateChanged() {
    if (mounted) setState(() {});
  }

  String get _profileKey => [
    widget.user.uid,
    widget.userDoc.role.name,
    widget.userDoc.name,
    widget.userDoc.phone,
    widget.userDoc.plateNumber ?? '',
    widget.claimsSync?.state ?? '',
    widget.profileIsFromCache.toString(),
  ].join('|');

  void _startClaimVerification({bool forceRepair = false}) {
    final key = _profileKey;
    if (!forceRepair && _verificationKey == key && _verification != null) {
      return;
    }

    final verification = _verifyClaims(forceRepair: forceRepair);
    _verificationKey = key;
    _verification = verification;
    _verificationError = null;
    unawaited(
      verification
          .then((_) {
            if (!mounted || !identical(_verification, verification)) return;
            setState(() {
              _verificationError = null;
            });
          })
          .catchError((Object error) {
            if (!mounted || !identical(_verification, verification)) return;
            setState(() {
              _verificationError = error;
            });
          }),
    );
  }

  Future<void> _verifyClaims({required bool forceRepair}) async {
    if (widget.authService.isPhonePasswordUser(widget.user) &&
        !widget.profileIsFromCache &&
        widget.claimsSync?.isSynced != true) {
      await widget.authService.syncUserClaims();
    }
    await widget.authService.ensureClaimRole(
      widget.userDoc.role,
      syncClaimsIfNeeded: true,
    );
    StartupTrace.mark('claim role verified');
    if (!forceRepair) return;
    await Future<void>.delayed(const Duration(milliseconds: 250));
  }

  @override
  Widget build(BuildContext context) {
    _startClaimVerification();
    if (!widget.blockUntilVerified) {
      return widget.child;
    }

    final verification = _verification;

    if (_verificationError != null) {
      final error = _verificationError;
      final message = error is StateError
          ? error.message
          : 'Your account role could not be verified yet.';
      return _ClaimSyncError(
        message: message,
        retryLabel: _claimSyncRetry.buttonLabel(
          'Try again',
          runningLabel: 'Checking...',
        ),
        onRetry: _claimSyncRetry.canRun
            ? () => unawaited(_retryClaimVerification())
            : null,
        onSignOut: widget.authService.signOut,
      );
    }

    if (verification == null) {
      return const _ClaimSyncLoading();
    }

    return FutureBuilder<void>(
      future: verification,
      builder: (context, snapshot) {
        if (snapshot.connectionState != ConnectionState.done) {
          return const _ClaimSyncLoading();
        }

        if (snapshot.hasError) {
          final error = snapshot.error;
          final message = error is StateError
              ? error.message
              : 'Your account role could not be verified yet.';
          return _ClaimSyncError(
            message: message,
            retryLabel: _claimSyncRetry.buttonLabel(
              'Try again',
              runningLabel: 'Checking...',
            ),
            onRetry: _claimSyncRetry.canRun
                ? () => unawaited(_retryClaimVerification())
                : null,
            onSignOut: widget.authService.signOut,
          );
        }

        return widget.child;
      },
    );
  }

  Future<void> _retryClaimVerification() async {
    await _claimSyncRetry.run(() async {
      setState(() {
        _verification = null;
        _verificationKey = null;
        _verificationError = null;
      });
      _startClaimVerification(forceRepair: true);
      final nextVerification = _verification;
      try {
        if (nextVerification == null) return false;
        await nextVerification;
        return true;
      } catch (_) {
        return false;
      }
    });
  }
}

class _ClaimSyncLoading extends StatelessWidget {
  const _ClaimSyncLoading();

  @override
  Widget build(BuildContext context) {
    return const _AuthLoading(message: 'Finishing account setup');
  }
}

class _ClaimSyncError extends StatelessWidget {
  const _ClaimSyncError({
    this.title = 'Account setup still syncing',
    required this.message,
    required this.retryLabel,
    required this.onRetry,
    required this.onSignOut,
  });

  final String title;
  final String message;
  final String retryLabel;
  final VoidCallback? onRetry;
  final Future<void> Function() onSignOut;

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: Colors.transparent,
      body: Stack(
        fit: StackFit.expand,
        children: [
          const DecoratedBox(
            decoration: BoxDecoration(
              gradient: LinearGradient(
                begin: Alignment.topCenter,
                end: Alignment.bottomCenter,
                colors: [
                  UnirideTheme.splashBlueTop,
                  UnirideTheme.splashBlueBottom,
                ],
              ),
            ),
          ),
          SafeArea(
            child: Center(
              child: Padding(
                padding: const EdgeInsets.all(20),
                child: ConstrainedBox(
                  constraints: const BoxConstraints(maxWidth: 420),
                  child: Column(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      const Icon(
                        Icons.sync_problem,
                        color: Colors.white,
                        size: 36,
                      ),
                      const SizedBox(height: 16),
                      Text(
                        title,
                        textAlign: TextAlign.center,
                        style: Theme.of(context).textTheme.titleLarge?.copyWith(
                          color: Colors.white,
                          fontWeight: FontWeight.w900,
                        ),
                      ),
                      const SizedBox(height: 12),
                      Text(
                        message,
                        textAlign: TextAlign.center,
                        style: Theme.of(context).textTheme.bodyMedium?.copyWith(
                          color: Colors.white.withValues(alpha: 0.85),
                          fontWeight: FontWeight.w600,
                        ),
                      ),
                      const SizedBox(height: 20),
                      FilledButton(onPressed: onRetry, child: Text(retryLabel)),
                      const SizedBox(height: 10),
                      TextButton(
                        onPressed: () => unawaited(onSignOut()),
                        child: const Text(
                          'Sign out',
                          style: TextStyle(color: Colors.white),
                        ),
                      ),
                    ],
                  ),
                ),
              ),
            ),
          ),
        ],
      ),
    );
  }
}

class _HydratedAuthedShell extends StatefulWidget {
  const _HydratedAuthedShell({required this.user, required this.userDoc});

  final User user;
  final UserDoc userDoc;

  @override
  State<_HydratedAuthedShell> createState() => _HydratedAuthedShellState();
}

class _HydratedAuthedShellState extends State<_HydratedAuthedShell> {
  Future<void>? _hydration;
  String? _hydrationKey;
  String? _scheduledHydrationKey;
  Object? _hydrationError;

  @override
  void initState() {
    super.initState();
    _scheduleHydrationIfNeeded();
  }

  @override
  void didUpdateWidget(covariant _HydratedAuthedShell oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.user.uid != widget.user.uid ||
        oldWidget.userDoc.role != widget.userDoc.role ||
        oldWidget.userDoc.name != widget.userDoc.name ||
        oldWidget.userDoc.phone != widget.userDoc.phone ||
        oldWidget.userDoc.plateNumber != widget.userDoc.plateNumber) {
      _scheduleHydrationIfNeeded();
    }
  }

  @override
  Widget build(BuildContext context) {
    _scheduleHydrationIfNeeded();

    final controller = context.watch<AppController>();
    final resolvedType = _userTypeFromRole(widget.userDoc.role);
    final resolvedProfile = _profileFromUserDoc(widget.user, widget.userDoc);

    final controllerIsHydrated = _controllerMatches(
      controller: controller,
      type: resolvedType,
      profile: resolvedProfile,
    );

    if (_hydrationError != null && !controllerIsHydrated) {
      return _ClaimSyncError(
        title: 'Could not prepare your account',
        message:
            'Your profile is available, but local account state could not be prepared. Please restart the app and try again.',
        retryLabel: 'Try again',
        onRetry: _retryHydration,
        onSignOut: context.read<AuthService?>()?.signOut ?? () async {},
      );
    }

    return _AuthedShell(resolvedType: resolvedType, userId: widget.user.uid);
  }

  void _scheduleHydrationIfNeeded() {
    final controller = context.read<AppController>();
    final resolvedType = _userTypeFromRole(widget.userDoc.role);
    final resolvedProfile = _profileFromUserDoc(widget.user, widget.userDoc);
    final nextKey = _hydrationCacheKey(
      user: widget.user,
      userDoc: widget.userDoc,
    );

    if (_controllerMatches(
      controller: controller,
      type: resolvedType,
      profile: resolvedProfile,
    )) {
      _hydrationKey = nextKey;
      _scheduledHydrationKey = null;
      _hydration = null;
      _hydrationError = null;
      return;
    }

    if (_hydrationKey == nextKey && _hydration != null) return;
    if (_scheduledHydrationKey == nextKey) return;

    _hydrationKey = nextKey;
    _scheduledHydrationKey = nextKey;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted || _hydrationKey != nextKey) return;
      _scheduledHydrationKey = null;
      _startHydration(
        key: nextKey,
        type: resolvedType,
        profile: resolvedProfile,
      );
    });
  }

  void _startHydration({
    required String key,
    required UserType type,
    required UserProfile profile,
  }) {
    final controller = context.read<AppController>();
    if (_controllerMatches(
      controller: controller,
      type: type,
      profile: profile,
    )) {
      setState(() {
        _hydration = null;
        _hydrationError = null;
      });
      return;
    }

    _hydrationKey = key;
    _hydrationError = null;
    final hydration = controller.hydrateFromRemote(
      type: type,
      profile: profile,
    );
    _hydration = hydration;
    setState(() {});
    unawaited(
      hydration
          .then((_) {
            if (!mounted || !identical(_hydration, hydration)) return;
            setState(() {
              _hydrationError = null;
            });
          })
          .catchError((Object error) {
            if (!mounted || !identical(_hydration, hydration)) return;
            setState(() {
              _hydrationError = error;
            });
          }),
    );
  }

  void _retryHydration() {
    setState(() {
      _hydration = null;
      _hydrationKey = null;
      _scheduledHydrationKey = null;
      _hydrationError = null;
    });
    _scheduleHydrationIfNeeded();
  }

  static UserType _userTypeFromRole(AppRole role) {
    return switch (role) {
      AppRole.student => UserType.student,
      AppRole.rider => UserType.rider,
    };
  }

  static UserProfile _profileFromUserDoc(User user, UserDoc userDoc) {
    return UserProfile(
      id: user.uid,
      name: userDoc.name,
      phone: userDoc.phone,
      plateNumber: userDoc.plateNumber,
    );
  }

  static bool _controllerMatches({
    required AppController controller,
    required UserType type,
    required UserProfile profile,
  }) {
    return controller.userType == type &&
        controller.profile?.id == profile.id &&
        controller.profile?.name == profile.name &&
        controller.profile?.phone == profile.phone &&
        controller.profile?.plateNumber == profile.plateNumber;
  }

  static String _hydrationCacheKey({
    required User user,
    required UserDoc userDoc,
  }) {
    return [
      user.uid,
      userDoc.role.name,
      userDoc.name,
      userDoc.phone,
      userDoc.plateNumber ?? '',
    ].join('|');
  }
}

class _AuthedShell extends StatelessWidget {
  const _AuthedShell({required this.resolvedType, required this.userId});

  final UserType resolvedType;
  final String userId;

  @override
  Widget build(BuildContext context) {
    switch (resolvedType) {
      case UserType.student:
        return const _StudentHomeHost();
      case UserType.rider:
        return _DriverWalletLaunchGate(userId: userId);
    }
  }
}

class _StudentHomeHost extends StatefulWidget {
  const _StudentHomeHost();

  @override
  State<_StudentHomeHost> createState() => _StudentHomeHostState();
}

class _StudentHomeHostState extends State<_StudentHomeHost> {
  bool _markedInteractive = false;
  bool _walletReset = false;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (!_walletReset) {
      _walletReset = true;
      context.read<DriverWalletStartupCoordinator?>()?.resetSession();
    }
    _markInteractive();
  }

  void _markInteractive() {
    if (_markedInteractive) return;
    _markedInteractive = true;
    StartupTrace.markAfterNextFrame(
      'first signed-in home frame (student)',
      key: 'first-home-frame',
    );
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) {
        context.read<AppStartupCoordinator?>()?.markHomeInteractive();
      }
    });
  }

  @override
  Widget build(BuildContext context) => const StudentHome();
}

class _DriverWalletLaunchGate extends StatefulWidget {
  const _DriverWalletLaunchGate({required this.userId});

  final String userId;

  @override
  State<_DriverWalletLaunchGate> createState() =>
      _DriverWalletLaunchGateState();
}

class _DriverWalletLaunchGateState extends State<_DriverWalletLaunchGate> {
  DriverWalletStartupCoordinator? _coordinator;
  bool _markedFirstFrame = false;
  bool _markedInteractive = false;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final coordinator = context.read<DriverWalletStartupCoordinator>();
    if (!identical(_coordinator, coordinator)) _coordinator = coordinator;
    coordinator.startForDriver(widget.userId);
  }

  @override
  void didUpdateWidget(covariant _DriverWalletLaunchGate oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.userId != widget.userId) {
      _markedFirstFrame = false;
      _markedInteractive = false;
      _coordinator?.startForDriver(widget.userId, force: true);
    }
  }

  void _markFirstFrame() {
    if (_markedFirstFrame) return;
    _markedFirstFrame = true;
    StartupTrace.markAfterNextFrame(
      'first signed-in home frame (rider)',
      key: 'first-home-frame',
    );
  }

  void _markInteractive() {
    if (_markedInteractive) return;
    _markedInteractive = true;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) {
        context.read<AppStartupCoordinator?>()?.markHomeInteractive();
      }
    });
  }

  @override
  Widget build(BuildContext context) {
    _markFirstFrame();
    _markInteractive();
    return const RiderHome();
  }
}
