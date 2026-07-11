import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../../services/wallet_deposit_deep_link_service.dart';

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
    messenger.showSnackBar(
      SnackBar(
        behavior: SnackBarBehavior.floating,
        content: Row(
          children: [
            if (event.state == WalletDepositDeepLinkState.confirming) ...[
              const SizedBox(
                width: 18,
                height: 18,
                child: CircularProgressIndicator(
                  strokeWidth: 2,
                  color: Colors.white,
                ),
              ),
              const SizedBox(width: 12),
            ],
            Expanded(child: Text(event.message)),
          ],
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) => widget.child;
}
