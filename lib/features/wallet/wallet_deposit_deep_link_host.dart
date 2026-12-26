import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../../services/wallet_deposit_deep_link_service.dart';
import 'widgets/wallet_deposit_status_snackbar.dart';

class WalletDepositDeepLinkHost extends StatefulWidget {
  const WalletDepositDeepLinkHost({super.key, required this.child});

  final Widget child;

  @override
  State<WalletDepositDeepLinkHost> createState() =>
      _WalletDepositDeepLinkHostState();
}

class _WalletDepositDeepLinkHostState extends State<WalletDepositDeepLinkHost> {
  WalletDepositDeepLinkService? _service;
  WalletDepositDeepLinkEvent? _shownEvent;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final nextService = context.read<WalletDepositDeepLinkService>();
    if (_service == nextService) return;

    _service?.removeListener(_onEventChanged);
    _service = nextService;
    _service?.addListener(_onEventChanged);
    _service?.start();
  }

  @override
  void dispose() {
    _service?.removeListener(_onEventChanged);
    super.dispose();
  }

  void _onEventChanged() {
    final event = _service?.latestEvent;
    if (event == null || identical(event, _shownEvent) || !mounted) return;
    _shownEvent = event;

    final messenger = ScaffoldMessenger.of(context);
    messenger.hideCurrentSnackBar();
    final (title, tone) = switch (event.state) {
      WalletDepositDeepLinkState.confirming => (
        'Confirming payment',
        WalletDepositStatusTone.progress,
      ),
      WalletDepositDeepLinkState.pending => (
        'Payment pending',
        WalletDepositStatusTone.info,
      ),
      WalletDepositDeepLinkState.reviewRequired => (
        'Deposit needs review',
        WalletDepositStatusTone.warning,
      ),
      WalletDepositDeepLinkState.failed => (
        'Deposit not completed',
        WalletDepositStatusTone.error,
      ),
      WalletDepositDeepLinkState.funded => (
        'Wallet funded',
        WalletDepositStatusTone.success,
      ),
    };
    messenger.showSnackBar(
      buildWalletDepositStatusSnackBar(
        title: title,
        message: event.message,
        tone: tone,
      ),
    );
  }

  @override
  Widget build(BuildContext context) => widget.child;
}
