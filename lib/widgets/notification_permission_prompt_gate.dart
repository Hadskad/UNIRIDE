import 'dart:async';

import 'package:firebase_messaging/firebase_messaging.dart';
import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../services/fcm_service.dart';
import '../services/notification_permission_coordinator.dart';
import '../services/ride_scheduling_runtime.dart';
import '../app/app_startup_coordinator.dart';

class NotificationPermissionPromptGate extends StatefulWidget {
  const NotificationPermissionPromptGate({
    super.key,
    required this.child,
    this.enabled = true,
    this.prepareRide = false,
  });

  final Widget child;
  final bool enabled;
  final bool prepareRide;

  @override
  State<NotificationPermissionPromptGate> createState() =>
      _NotificationPermissionPromptGateState();
}

class _NotificationPermissionPromptGateState
    extends State<NotificationPermissionPromptGate> {
  static bool _shownThisSession = false;

  bool _promptInFlight = false;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      unawaited(_showPromptIfNeeded());
    });
  }

  @override
  Widget build(BuildContext context) {
    return widget.child;
  }

  @override
  void didUpdateWidget(covariant NotificationPermissionPromptGate oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (widget.enabled && !oldWidget.enabled) {
      WidgetsBinding.instance.addPostFrameCallback(
        (_) => unawaited(_showPromptIfNeeded()),
      );
    }
  }

  Future<void> _showPromptIfNeeded() async {
    if (_shownThisSession || _promptInFlight || !mounted || !widget.enabled) {
      return;
    }

    final fcm = context.read<FcmService?>();
    if (fcm == null) return;

    final coordinator = context.read<NotificationPermissionCoordinator>();
    final startup = context.read<AppStartupCoordinator?>();
    final runtime = widget.prepareRide
        ? context.read<RideSchedulingRuntime?>()
        : null;
    _promptInFlight = true;
    try {
      await runtime?.ensureLocalReady();
      await startup?.waitForIdle();
      if (!mounted || !widget.enabled) return;
      await fcm.refreshPermissionState();
      if (!mounted ||
          !widget.enabled ||
          startup?.paymentActive == true ||
          ModalRoute.of(context)?.isCurrent == false ||
          MediaQuery.viewInsetsOf(context).bottom > 0) {
        return;
      }

      final permissionStatus = fcm.diagnostics.permissionStatus;
      if (!coordinator.shouldExplainPermission(
        permissionStatus: permissionStatus,
      )) {
        return;
      }

      _shownThisSession = true;
      final status = _notificationAuthorizationStatus(permissionStatus);
      final denied = status == AuthorizationStatus.denied;
      final shouldEnable = await showDialog<bool>(
        context: context,
        barrierDismissible: false,
        builder: (context) => _NotificationPermissionDialog(denied: denied),
      );
      if (!mounted || shouldEnable != true) return;

      if (denied) {
        await coordinator.openAppNotificationSettings();
      } else {
        await fcm.requestNotificationPermission();
        await fcm.refreshState();
        await fcm.refreshToken();
      }
    } catch (_) {
      // Permission education is optional; the ride form remains usable.
    } finally {
      _promptInFlight = false;
    }
  }

  AuthorizationStatus? _notificationAuthorizationStatus(String rawStatus) {
    for (final status in AuthorizationStatus.values) {
      if (status.name == rawStatus) return status;
    }
    return null;
  }
}

class _NotificationPermissionDialog extends StatelessWidget {
  const _NotificationPermissionDialog({required this.denied});

  final bool denied;

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      icon: const Icon(Icons.notifications_active_outlined),
      title: const Text('Stay updated on your rides'),
      content: Text(
        denied
            ? 'DigiCamp notifications are currently off. Enable them in Settings to receive ride requests, driver matches, payment updates, and scheduled ride reminders.'
            : 'DigiCamp can send ride requests, driver matches, payment updates, and scheduled ride reminders.',
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.of(context).pop(false),
          child: const Text('Not Now'),
        ),
        FilledButton(
          onPressed: () => Navigator.of(context).pop(true),
          child: Text(denied ? 'Open Settings' : 'Enable Notifications'),
        ),
      ],
    );
  }
}
