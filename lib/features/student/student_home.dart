import 'package:flutter/material.dart';

import '../../app/uniride_theme.dart';
import '../../screens/request_ride_screen.dart';
import '../pay_ride/pay_ride_screen.dart';
import '../settings/settings_screen.dart';
import '../wallet/student_wallet_screen.dart';
import 'student_bottom_nav_bar.dart';

class StudentHome extends StatelessWidget {
  const StudentHome({super.key});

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
            bottom: StudentBottomNavBar.reservedBodyHeight,
          ),
          child: RequestRideScreen(),
        ),
      ),
      bottomNavigationBar: StudentBottomNavBar(
        current: StudentNavDestination.home,
        onDestinationSelected: (destination) =>
            _onDestinationSelected(context, destination),
      ),
    );
  }

  void _onDestinationSelected(
    BuildContext context,
    StudentNavDestination destination,
  ) {
    switch (destination) {
      case StudentNavDestination.home:
        break;
      case StudentNavDestination.payRide:
        Navigator.of(context).push(
          MaterialPageRoute(
            builder: (_) => PayRideScreen(
              walletBuilder: (_) => const StudentWalletScreen(),
            ),
          ),
        );
        break;
      case StudentNavDestination.wallet:
        Navigator.of(
          context,
        ).push(MaterialPageRoute(builder: (_) => const StudentWalletScreen()));
        break;
      case StudentNavDestination.settings:
        Navigator.of(
          context,
        ).push(MaterialPageRoute(builder: (_) => const SettingsScreen()));
        break;
    }
  }
}
