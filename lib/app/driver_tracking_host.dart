import 'dart:async';

import 'package:firebase_auth/firebase_auth.dart';
import 'package:flutter/widgets.dart';
import 'package:provider/provider.dart';

import '../features/auth/auth_service.dart';
import '../models/ride_session.dart';
import '../services/connectivity_service.dart';
import '../services/driver_location_service.dart';
import '../services/ride_session_service.dart';
import '../state/app_controller.dart';

class DriverTrackingHost extends StatefulWidget {
  const DriverTrackingHost({super.key, required this.child});

  final Widget child;

  @override
  State<DriverTrackingHost> createState() => _DriverTrackingHostState();
}

class _DriverTrackingHostState extends State<DriverTrackingHost>
    with WidgetsBindingObserver {
  StreamSubscription<User?>? _authSub;
  AppController? _controller;
  ConnectivityService? _connectivity;
  RideSessionService? _rideSessions;
  bool? _lastDriverAvailable;
  bool _reconciling = false;
  bool _reconcileRequested = false;
  bool _queuedInteractive = false;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();

    final controller = context.read<AppController>();
    if (!identical(_controller, controller)) {
      _controller?.removeListener(_handleControllerChange);
      _controller = controller;
      _lastDriverAvailable = controller.driverAvailable;
      controller.addListener(_handleControllerChange);
    }

    final connectivity = context.read<ConnectivityService>();
    if (!identical(_connectivity, connectivity)) {
      _connectivity?.removeListener(_handleConnectivityChange);
      _connectivity = connectivity;
      connectivity.addListener(_handleConnectivityChange);
    }

    final rideSessions = context.read<RideSessionService>();
    if (!identical(_rideSessions, rideSessions)) {
      _rideSessions?.removeListener(_handleRideSessionChange);
      _rideSessions = rideSessions;
      rideSessions.addListener(_handleRideSessionChange);
    }

    _authSub?.cancel();
    final auth = context.read<AuthService?>();
    if (auth != null) {
      _authSub = auth.authStateChanges().listen((_) {
        _scheduleReconcile(interactive: false);
      });
    } else {
      _authSub = null;
    }

    _scheduleReconcile(interactive: false);
  }

  @override
  Widget build(BuildContext context) => widget.child;

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) {
      unawaited(context.read<DriverLocationService>().handleAppResumed());
      _scheduleReconcile(interactive: false);
    }
  }

  void _handleControllerChange() {
    final controller = _controller;
    if (controller == null) return;
    final previous = _lastDriverAvailable;
    final current = controller.driverAvailable;
    _lastDriverAvailable = current;
    final interactive = previous != null && previous != current && current;
    _scheduleReconcile(interactive: interactive);
  }

  void _handleConnectivityChange() {
    final service = context.read<DriverLocationService>();
    if (_connectivity?.isOnline ?? false) {
      unawaited(service.retryPendingPost());
    }
    _scheduleReconcile(interactive: false);
  }

  void _handleRideSessionChange() {
    _scheduleReconcile(interactive: false);
  }

  void _scheduleReconcile({required bool interactive}) {
    if (_reconciling) {
      _reconcileRequested = true;
      _queuedInteractive = _queuedInteractive || interactive;
      return;
    }
    unawaited(_runReconcile(interactive: interactive));
  }

  Future<void> _runReconcile({required bool interactive}) async {
    if (_reconciling) {
      _reconcileRequested = true;
      _queuedInteractive = _queuedInteractive || interactive;
      return;
    }

    _reconciling = true;
    var currentInteractive = interactive;
    try {
      do {
        _reconcileRequested = false;
        final queuedInteractive = _queuedInteractive;
        _queuedInteractive = false;
        await _reconcileNow(
          interactive: currentInteractive || queuedInteractive,
        );
        currentInteractive = false;
      } while (_reconcileRequested);
    } finally {
      _reconciling = false;
    }
  }

  Future<void> _reconcileNow({required bool interactive}) async {
    if (!mounted) return;

    final controller = context.read<AppController>();
    final auth = context.read<AuthService?>();
    final rideSessions = context.read<RideSessionService>();
    final tracking = context.read<DriverLocationService>();

    final user = auth?.currentUser;
    final profile = controller.profile;
    final shouldTrack =
        controller.userType == UserType.rider &&
        controller.driverAvailable &&
        user != null &&
        profile != null &&
        user.uid == profile.id;

    final rideSession = rideSessions.current;
    final trackingMode =
        rideSession?.role == RideSessionRole.rider &&
            rideSession?.phase == RideSessionPhase.active
        ? DriverTrackingMode.activeRide
        : DriverTrackingMode.onlineIdle;

    await tracking.setTrackingMode(trackingMode);
    await tracking.syncTracking(
      driverId: shouldTrack ? profile.id : null,
      online: shouldTrack,
      interactive: interactive,
    );

    if ((_connectivity?.isOnline ?? false) && shouldTrack) {
      await tracking.retryPendingPost();
    }
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _authSub?.cancel();
    _controller?.removeListener(_handleControllerChange);
    _connectivity?.removeListener(_handleConnectivityChange);
    _rideSessions?.removeListener(_handleRideSessionChange);
    super.dispose();
  }
}
