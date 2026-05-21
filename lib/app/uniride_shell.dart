import 'dart:async';

import 'driver_tracking_host.dart';
import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import 'package:firebase_auth/firebase_auth.dart';

import 'ride_recovery_host.dart';
import 'uniride_theme.dart';
import '../features/auth/auth_service.dart';
import '../features/auth/login_screen.dart';
import '../features/auth/role_selection_screen.dart';
import '../models/user_profile.dart';
import '../features/onboarding/profile_screen.dart';
import '../features/onboarding/user_type_screen.dart';
import '../services/ride_entitlement_service.dart';
import '../ui/manual_retry_throttle.dart';
import '../features/rider/rider_home.dart';
import '../features/student/student_home.dart';
import '../state/app_controller.dart';

class UnirideShell extends StatelessWidget {
  const UnirideShell({super.key});

  @override
  Widget build(BuildContext context) {
    final controller = context.watch<AppController>();
    final authService = context.watch<AuthService?>();

    if (authService != null) {
      return StreamBuilder<User?>(
        stream: authService.authStateChanges(),
        builder: (context, snapshot) {
          if (snapshot.connectionState == ConnectionState.waiting &&
              !snapshot.hasData) {
            return const _AuthLoading();
          }
          final user = snapshot.data;
          if (user == null) {
            WidgetsBinding.instance.addPostFrameCallback((_) {
              if (!context.mounted) return;
              unawaited(clearRideRecoveryState(context));
            });
            return LoginScreen(authService: authService);
          }

          return StreamBuilder<UserDoc?>(
            stream: authService.watchUserDoc(user.uid),
            builder: (context, userDocSnapshot) {
              if (userDocSnapshot.connectionState == ConnectionState.waiting &&
                  !userDocSnapshot.hasData) {
                return const _AuthLoading();
              }
              final userDoc = userDocSnapshot.data;
              if (userDoc == null || !userDoc.isComplete) {
                return RoleSelectionScreen(
                  authService: authService,
                  user: user,
                  existingDoc: userDoc,
                );
              }

              return _ClaimReadyGate(
                authService: authService,
                user: user,
                userDoc: userDoc,
                child: Builder(
                  builder: (context) {
                    final nextType = userDoc.role == AppRole.student
                        ? UserType.student
                        : UserType.rider;
                    if (controller.userType != nextType ||
                        controller.profile?.id != user.uid ||
                        controller.profile?.name != userDoc.name ||
                        controller.profile?.phone != userDoc.phone ||
                        controller.profile?.plateNumber !=
                            userDoc.plateNumber) {
                      WidgetsBinding.instance.addPostFrameCallback((_) {
                        controller.hydrateFromRemote(
                          type: nextType,
                          profile: UserProfile(
                            id: user.uid,
                            name: userDoc.name,
                            phone: userDoc.phone,
                            plateNumber: userDoc.plateNumber,
                          ),
                        );
                      });
                    }

                    WidgetsBinding.instance.addPostFrameCallback((_) {
                      final entitlement = context
                          .read<RideEntitlementService>();
                      if (nextType == UserType.student) {
                        unawaited(entitlement.refresh());
                      } else {
                        entitlement.clear();
                      }
                    });

                    return DriverTrackingHost(
                      child: RideRecoveryHost(
                        child: _AuthedShell(controller: controller),
                      ),
                    );
                  },
                ),
              );
            },
          );
        },
      );
    }

    WidgetsBinding.instance.addPostFrameCallback((_) {
      context.read<RideEntitlementService>().clear();
      unawaited(clearRideRecoveryState(context));
    });

    return DriverTrackingHost(
      child: RideRecoveryHost(child: _AuthedShell(controller: controller)),
    );
  }
}

class _AuthLoading extends StatelessWidget {
  const _AuthLoading();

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
                        'Loading…',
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

class _ClaimReadyGate extends StatefulWidget {
  const _ClaimReadyGate({
    required this.authService,
    required this.user,
    required this.userDoc,
    required this.child,
  });

  final AuthService authService;
  final User user;
  final UserDoc userDoc;
  final Widget child;

  @override
  State<_ClaimReadyGate> createState() => _ClaimReadyGateState();
}

class _ClaimReadyGateState extends State<_ClaimReadyGate> {
  late Future<void> _verification;
  late final ManualRetryController _claimSyncRetry = ManualRetryController();

  @override
  void initState() {
    super.initState();
    _claimSyncRetry.addListener(_handleRetryStateChanged);
    _verification = _verifyClaims();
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
      _verification = _verifyClaims();
    }
  }

  void _handleRetryStateChanged() {
    if (mounted) setState(() {});
  }

  Future<void> _verifyClaims() async {
    for (var attempt = 0; attempt < 5; attempt += 1) {
      final claimRole = await widget.authService.getClaimRole(
        forceRefresh: attempt > 0,
      );
      if (claimRole == widget.userDoc.role) {
        return;
      }
      await Future<void>.delayed(Duration(milliseconds: 250 * (attempt + 1)));
    }
    throw StateError(
      'Your account setup is still syncing. Please wait a moment and try again.',
    );
  }

  @override
  Widget build(BuildContext context) {
    return FutureBuilder<void>(
      future: _verification,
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
      final nextVerification = _verifyClaims();
      setState(() {
        _verification = nextVerification;
      });
      try {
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
    return const _AuthLoading();
  }
}

class _ClaimSyncError extends StatelessWidget {
  const _ClaimSyncError({
    required this.message,
    required this.retryLabel,
    required this.onRetry,
    required this.onSignOut,
  });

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
                        'Account setup still syncing',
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

class _AuthedShell extends StatelessWidget {
  const _AuthedShell({required this.controller});

  final AppController controller;

  @override
  Widget build(BuildContext context) {
    if (controller.userType == null) {
      return const UserTypeScreen();
    }

    if (controller.profile == null) {
      return const ProfileScreen();
    }

    switch (controller.userType!) {
      case UserType.student:
        return const StudentHome();
      case UserType.rider:
        return const RiderHome();
    }
  }
}
