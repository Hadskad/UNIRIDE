import 'package:flutter/material.dart';

import '../../app/uniride_theme.dart';
import '../settings/settings_screen.dart';
import 'rider_bottom_nav_bar.dart';

class RiderReceiveScreen extends StatelessWidget {
  const RiderReceiveScreen({super.key});

  @override
  Widget build(BuildContext context) {
    return const _RiderPlaceholderScreen(
      current: RiderNavDestination.receive,
      title: 'Receive',
    );
  }
}

class RiderWalletScreen extends StatelessWidget {
  const RiderWalletScreen({super.key});

  @override
  Widget build(BuildContext context) {
    return const _RiderPlaceholderScreen(
      current: RiderNavDestination.wallet,
      title: 'Wallet',
    );
  }
}

class _RiderPlaceholderScreen extends StatelessWidget {
  const _RiderPlaceholderScreen({required this.current, required this.title});

  final RiderNavDestination current;
  final String title;

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      extendBody: true,
      appBar: AppBar(
        backgroundColor: UnirideTheme.splashBlueTop,
        foregroundColor: Colors.white,
        title: Text(title, style: const TextStyle(fontWeight: FontWeight.w800)),
      ),
      body: const DecoratedBox(
        decoration: BoxDecoration(
          gradient: LinearGradient(
            begin: Alignment.topCenter,
            end: Alignment.bottomCenter,
            colors: [UnirideTheme.splashBlueTop, UnirideTheme.splashBlueBottom],
          ),
        ),
        child: SizedBox.expand(),
      ),
      bottomNavigationBar: RiderBottomNavBar(
        current: current,
        onDestinationSelected: (destination) =>
            _onDestinationSelected(context, destination),
      ),
    );
  }

  void _onDestinationSelected(
    BuildContext context,
    RiderNavDestination destination,
  ) {
    if (destination == current) return;

    switch (destination) {
      case RiderNavDestination.home:
        Navigator.of(context).popUntil((route) => route.isFirst);
        break;
      case RiderNavDestination.receive:
        Navigator.of(context).pushReplacement(
          MaterialPageRoute(builder: (_) => const RiderReceiveScreen()),
        );
        break;
      case RiderNavDestination.wallet:
        Navigator.of(context).pushReplacement(
          MaterialPageRoute(builder: (_) => const RiderWalletScreen()),
        );
        break;
      case RiderNavDestination.settings:
        Navigator.of(
          context,
        ).push(MaterialPageRoute(builder: (_) => const SettingsScreen()));
        break;
    }
  }
}
