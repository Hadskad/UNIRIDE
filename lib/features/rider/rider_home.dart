import 'package:flutter/material.dart';

import '../../app/uniride_theme.dart';
import '../../screens/driver_home_screen.dart';
import '../pay-receive/receive_payment/rider_receive_payment_screen.dart';
import '../settings/settings_screen.dart';
import '../wallet/rider_wallet_screen.dart';
import 'rider_bottom_nav_bar.dart';

class RiderHome extends StatefulWidget {
  const RiderHome({super.key});

  @override
  State<RiderHome> createState() => _RiderHomeState();
}

class _RiderHomeState extends State<RiderHome> {
  RiderNavDestination _currentDestination = RiderNavDestination.home;

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      extendBody: true,
      appBar: _currentDestination == RiderNavDestination.home
          ? AppBar(
              backgroundColor: UnirideTheme.splashBlueTop,
              foregroundColor: Colors.white,
              title: const Text(
                'Uniride',
                style: TextStyle(fontWeight: FontWeight.w800),
              ),
              actions: [
                IconButton(
                  tooltip: 'Settings',
                  onPressed: () =>
                      _selectDestination(RiderNavDestination.settings),
                  icon: const Icon(Icons.settings),
                ),
              ],
            )
          : null,
      body: IndexedStack(
        index: _currentIndex,
        children: const [
          _RiderDriverHomeTab(),
          Padding(
            padding: EdgeInsets.only(
              bottom: RiderBottomNavBar.reservedBodyHeight,
            ),
            child: RiderReceivePaymentContent(),
          ),
          RiderWalletContent(),
          Padding(
            padding: EdgeInsets.only(
              bottom: RiderBottomNavBar.reservedBodyHeight,
            ),
            child: SettingsScreen(),
          ),
        ],
      ),
      bottomNavigationBar: RiderBottomNavBar(
        current: _currentDestination,
        onDestinationSelected: _selectDestination,
      ),
    );
  }

  int get _currentIndex {
    return switch (_currentDestination) {
      RiderNavDestination.home => 0,
      RiderNavDestination.receive => 1,
      RiderNavDestination.wallet => 2,
      RiderNavDestination.settings => 3,
    };
  }

  void _selectDestination(RiderNavDestination destination) {
    if (destination == _currentDestination) return;

    setState(() {
      _currentDestination = destination;
    });
  }
}

class _RiderDriverHomeTab extends StatelessWidget {
  const _RiderDriverHomeTab();

  @override
  Widget build(BuildContext context) {
    return const DecoratedBox(
      decoration: BoxDecoration(
        gradient: LinearGradient(
          begin: Alignment.topCenter,
          end: Alignment.bottomCenter,
          colors: [UnirideTheme.splashBlueTop, UnirideTheme.splashBlueBottom],
        ),
      ),
      child: Padding(
        padding: EdgeInsets.only(bottom: RiderBottomNavBar.reservedBodyHeight),
        child: DriverHomeScreen(),
      ),
    );
  }
}
