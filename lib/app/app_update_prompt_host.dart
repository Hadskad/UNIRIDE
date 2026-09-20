import 'dart:async';

import 'package:flutter/material.dart';
import 'package:url_launcher/url_launcher.dart';
import 'package:provider/provider.dart';

import '../services/app_update_service.dart';
import 'uniride_theme.dart';
import 'app_startup_coordinator.dart';

class AppUpdatePromptHost extends StatefulWidget {
  const AppUpdatePromptHost({
    super.key,
    required this.child,
    AppUpdateService? service,
    Duration initialDelay = const Duration(milliseconds: 800),
  }) : _service = service,
       _initialDelay = initialDelay;

  final Widget child;
  final AppUpdateService? _service;
  final Duration _initialDelay;

  @override
  State<AppUpdatePromptHost> createState() => _AppUpdatePromptHostState();
}

class _AppUpdatePromptHostState extends State<AppUpdatePromptHost> {
  late final AppUpdateService _service = widget._service ?? AppUpdateService();
  bool _hasChecked = false;
  bool _dialogVisible = false;
  AppStartupCoordinator? _startup;
  AppUpdateNotice? _pendingNotice;
  Timer? _promptRetry;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final startup = context.read<AppStartupCoordinator?>();
    if (identical(startup, _startup)) return;
    _startup?.removeListener(_queueCheck);
    _startup = startup;
    _startup?.addListener(_queueCheck);
  }

  void _queueCheck() {
    if (!mounted || _hasChecked) return;
    _startup?.enqueueOptional(
      'optional update check',
      _checkForUpdateAfterFirstPaint,
    );
  }

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      if (_startup == null) {
        unawaited(_checkForUpdateAfterFirstPaint());
      } else {
        _queueCheck();
      }
    });
  }

  Future<void> _checkForUpdateAfterFirstPaint() async {
    if (_hasChecked) return;
    _hasChecked = true;

    if (_startup == null && widget._initialDelay > Duration.zero) {
      await Future<void>.delayed(widget._initialDelay);
    }
    if (!mounted) return;

    final notice = await _service.checkForUpdate();
    if (!mounted || notice == null || _dialogVisible) return;
    _pendingNotice = notice;
    unawaited(_showPendingNotice());
  }

  Future<void> _showPendingNotice() async {
    if (!mounted || _dialogVisible) return;
    final notice = _pendingNotice;
    if (notice == null) return;
    if ((_startup != null && (!_startup!.isIdle || !_startup!.homeVisible)) ||
        ModalRoute.of(context)?.isCurrent == false ||
        MediaQuery.viewInsetsOf(context).bottom > 0) {
      _promptRetry?.cancel();
      _promptRetry = Timer(
        const Duration(milliseconds: 500),
        () => unawaited(_showPendingNotice()),
      );
      return;
    }
    _pendingNotice = null;

    _dialogVisible = true;
    await showDialog<void>(
      context: context,
      barrierDismissible: true,
      builder: (dialogContext) {
        return AlertDialog(
          title: const Text('Update DigiCamp'),
          content: Text(notice.message),
          actions: [
            TextButton(
              onPressed: () => Navigator.of(dialogContext).pop(),
              child: const Text('Later'),
            ),
            FilledButton(
              style: FilledButton.styleFrom(
                backgroundColor: UnirideTheme.splashBlueTop,
              ),
              onPressed: () {
                Navigator.of(dialogContext).pop();
                unawaited(_openStore(notice.storeUri));
              },
              child: const Text('Update'),
            ),
          ],
        );
      },
    );
    _dialogVisible = false;
  }

  Future<void> _openStore(Uri storeUri) async {
    try {
      final ok = await launchUrl(
        storeUri,
        mode: LaunchMode.externalApplication,
      );
      if (!ok && mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('Could not open the app store.')),
        );
      }
    } catch (_) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Could not open the app store.')),
      );
    }
  }

  @override
  void dispose() {
    _promptRetry?.cancel();
    _startup?.removeListener(_queueCheck);
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => widget.child;
}
