import 'dart:async';

import 'package:flutter/widgets.dart';
import 'package:provider/provider.dart';

import '../features/auth/auth_service.dart';
import '../services/ride_recovery_service.dart';
import '../services/ride_session_service.dart';
import '../state/app_controller.dart';

class RideRecoveryHost extends StatefulWidget {
  const RideRecoveryHost({
    super.key,
    required this.child,
  });

  final Widget child;

  @override
  State<RideRecoveryHost> createState() => _RideRecoveryHostState();
}

class _RideRecoveryHostState extends State<RideRecoveryHost> {
  String? _scheduledKey;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    _scheduleRecoveryIfReady();
  }

  @override
  Widget build(BuildContext context) => widget.child;

  void _scheduleRecoveryIfReady() {
    final auth = context.read<AuthService?>();
    final controller = context.read<AppController>();
    final userId = auth?.currentUser?.uid;
    final userType = controller.userType;
    final profile = controller.profile;

    if (userId == null || userType == null || profile == null) return;
    final key = '$userId|${userType.name}';
    if (_scheduledKey == key) return;
    _scheduledKey = key;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      unawaited(context.read<RideRecoveryService>().recoverStartup(context));
    });
  }
}

Future<void> clearRideRecoveryState(BuildContext context) async {
  context.read<RideRecoveryService>().reset();
  await context.read<RideSessionService>().clear();
}
