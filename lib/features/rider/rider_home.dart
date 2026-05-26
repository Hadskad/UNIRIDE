import 'package:flutter/material.dart';

import '../../app/uniride_theme.dart';
import '../../screens/driver_home_screen.dart';
import '../settings/settings_screen.dart';
import 'rider_bottom_nav_bar.dart';
import 'rider_placeholder_screens.dart';

class RiderHome extends StatelessWidget {
  const RiderHome({super.key});

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      extendBody: true,
      appBar: AppBar(
        backgroundColor: UnirideTheme.splashBlueTop,
        foregroundColor: Colors.white,
        title: const Text(
          'Uniride',
          style: TextStyle(fontWeight: FontWeight.w800),
        ),
        actions: [
          IconButton(
            tooltip: 'Settings',
            onPressed: () => Navigator.of(
              context,
            ).push(MaterialPageRoute(builder: (_) => const SettingsScreen())),
            icon: const Icon(Icons.settings),
          ),
        ],
      ),
      body: const DecoratedBox(
        decoration: BoxDecoration(
          gradient: LinearGradient(
            begin: Alignment.topCenter,
            end: Alignment.bottomCenter,
            colors: [UnirideTheme.splashBlueTop, UnirideTheme.splashBlueBottom],
          ),
        ),
        child: Padding(
          padding: EdgeInsets.only(
            bottom: RiderBottomNavBar.reservedBodyHeight,
          ),
          child: DriverHomeScreen(),
        ),
      ),
      bottomNavigationBar: RiderBottomNavBar(
        current: RiderNavDestination.home,
        onDestinationSelected: (destination) =>
            _onDestinationSelected(context, destination),
      ),
    );
  }

  void _onDestinationSelected(
    BuildContext context,
    RiderNavDestination destination,
  ) {
    switch (destination) {
      case RiderNavDestination.home:
        break;
      case RiderNavDestination.receive:
        Navigator.of(
          context,
        ).push(MaterialPageRoute(builder: (_) => const RiderReceiveScreen()));
        break;
      case RiderNavDestination.wallet:
        Navigator.of(
          context,
        ).push(MaterialPageRoute(builder: (_) => const RiderWalletScreen()));
        break;
      case RiderNavDestination.settings:
        Navigator.of(
          context,
        ).push(MaterialPageRoute(builder: (_) => const SettingsScreen()));
        break;
    }
  }
}
