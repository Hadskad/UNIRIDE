import 'dart:async';

import 'package:firebase_messaging/firebase_messaging.dart';
import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../features/auth/auth_service.dart';
import '../screens/waiting_for_driver_screen.dart';
import '../screens/driver_home_screen.dart';
import '../services/fcm_registration_service.dart';
import '../services/fcm_service.dart';
import '../services/sync_service.dart';
import '../state/app_controller.dart';
import 'uniride_shell.dart';

class UnirideRoot extends StatefulWidget {
  const UnirideRoot({
    super.key,
    required this.navigatorKey,
  });

  final GlobalKey<NavigatorState> navigatorKey;

  @override
  State<UnirideRoot> createState() => _UnirideRootState();
}

class _UnirideRootState extends State<UnirideRoot> {
  StreamSubscription<String>? _tokenSub;
  StreamSubscription<RemoteMessage>? _foregroundSub;
  StreamSubscription<RemoteMessage>? _openedSub;
  StreamSubscription? _authSub;

  String? _latestFcmToken;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      unawaited(_initFcm());
    });
  }

  Future<void> _initFcm() async {
    final fcm = context.read<FcmService?>();
    if (fcm == null) return;
    final auth = context.read<AuthService?>();

    await fcm.init();
    if (!mounted) return;

    _tokenSub?.cancel();
    _tokenSub = fcm.tokenStream.listen((token) {
      _latestFcmToken = token;
      unawaited(_registerTokenIfPossible());
    });

    _foregroundSub?.cancel();
    _foregroundSub = fcm.foregroundMessages.listen(_onForegroundMessage);

    _openedSub?.cancel();
    _openedSub = fcm.openedAppMessages.listen(_onOpenedFromNotification);

    final initial = fcm.takeInitialMessage();
    if (initial != null) {
      _onOpenedFromNotification(initial);
    }

    _authSub?.cancel();
    if (auth != null) {
      _authSub = auth.authStateChanges().listen((_) {
        unawaited(_registerTokenIfPossible());
      });
    }

    unawaited(_registerTokenIfPossible());
  }

  void _onForegroundMessage(RemoteMessage message) {
    final data = message.data;
    final rideId = (data['rideId'] ?? '').toString().trim();
    final type = (data['type'] ?? '').toString().trim();

    if (rideId.isNotEmpty && type.isNotEmpty && type != 'new_ride_request') {
      _refreshRideStatus(rideId);
    }

    final notification = message.notification;
    final title = notification?.title?.trim();
    final body = notification?.body?.trim();
    if ((title == null || title.isEmpty) && (body == null || body.isEmpty)) return;

    final context = widget.navigatorKey.currentContext;
    if (context == null) return;

    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(
        content: Text([if (title != null && title.isNotEmpty) title, if (body != null && body.isNotEmpty) body].join('\n')),
      ),
    );
  }

  void _onOpenedFromNotification(RemoteMessage message) {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      final data = message.data;
      final rideId = (data['rideId'] ?? '').toString().trim();
      final type = (data['type'] ?? '').toString().trim();

      if (rideId.isEmpty || type.isEmpty) return;

      final navContext = widget.navigatorKey.currentContext;
      if (navContext == null) return;

      final controller = navContext.read<AppController>();

      if (type == 'new_ride_request' && controller.userType == UserType.rider) {
        unawaited(showDriverRequestsBottomSheet(navContext));
        return;
      }

      _refreshRideStatus(rideId);

      // For MVP: all student-related notifications open the request status flow.
      widget.navigatorKey.currentState?.push(
        MaterialPageRoute(
          builder: (_) => WaitingForDriverScreen(requestId: rideId),
        ),
      );
    });
  }

  void _refreshRideStatus(String rideId) {
    final navContext = widget.navigatorKey.currentContext;
    if (navContext == null) return;
    final sync = navContext.read<SyncService>();
    unawaited(sync.load(rideId));
    unawaited(sync.syncPending());
    unawaited(sync.pollStatus(rideId));
  }

  Future<void> _registerTokenIfPossible() async {
    final token = _latestFcmToken?.trim();
    if (token == null || token.isEmpty) return;

    final auth = context.read<AuthService?>();
    final user = auth?.currentUser;
    if (auth == null || user == null) return;

    final platform = context.read<FcmService?>()?.platformLabel() ?? 'unknown';
    final registration = context.read<FcmRegistrationService>();

    try {
      await auth.addFcmToken(
        uid: user.uid,
        token: token,
        platform: platform,
      );
    } catch (_) {
      // Firestore token saving should not block the app.
    }

    if (registration.isConfigured) {
      unawaited(registration.registerToken(token: token, platform: platform));
    }
  }

  @override
  void dispose() {
    _tokenSub?.cancel();
    _foregroundSub?.cancel();
    _openedSub?.cancel();
    _authSub?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return const UnirideShell();
  }
}
