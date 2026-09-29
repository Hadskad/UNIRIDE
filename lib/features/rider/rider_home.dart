import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../../app/app_startup_coordinator.dart';
import '../../screens/driver_home_screen.dart';
import '../../services/driver_wallet_startup_coordinator.dart';
import '../../widgets/notification_permission_prompt_gate.dart';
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
  final Set<RiderNavDestination> _mountedDestinations = {
    RiderNavDestination.home,
  };

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) _reportHomeVisibility();
    });
  }

  void _reportHomeVisibility() => context
      .read<AppStartupCoordinator?>()
      ?.setHomeVisible(_currentDestination == RiderNavDestination.home);

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      extendBody: true,
      appBar: null,
      body: IndexedStack(
        index: _currentIndex,
        children: [
          _buildDestination(RiderNavDestination.home),
          _buildDestination(RiderNavDestination.receive),
          _buildDestination(RiderNavDestination.rides),
          _buildDestination(RiderNavDestination.settings),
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
      RiderNavDestination.rides => 2,
      RiderNavDestination.settings => 3,
    };
  }

  void _selectDestination(RiderNavDestination destination) {
    if (destination == _currentDestination) return;

    if (destination == RiderNavDestination.rides ||
        destination == RiderNavDestination.settings) {
      context.read<DriverWalletStartupCoordinator?>()?.releaseForUserIntent();
    }
    setState(() {
      _mountedDestinations.add(destination);
      _currentDestination = destination;
    });
    _reportHomeVisibility();
  }

  Widget _buildDestination(RiderNavDestination destination) {
    if (!_mountedDestinations.contains(destination)) {
      return const SizedBox.shrink();
    }

    return switch (destination) {
      RiderNavDestination.home => const RiderWalletContent(),
      RiderNavDestination.receive => const Padding(
        padding: EdgeInsets.only(bottom: RiderBottomNavBar.reservedBodyHeight),
        child: RiderReceivePaymentContent(),
      ),
      RiderNavDestination.rides => NotificationPermissionPromptGate(
        enabled: _currentDestination == RiderNavDestination.rides,
        prepareRide: true,
        child: const _RiderDriverHomeTab(),
      ),
      RiderNavDestination.settings => const ColoredBox(
        color: Colors.white,
        child: Padding(
          padding: EdgeInsets.only(
            bottom: RiderBottomNavBar.reservedBodyHeight,
          ),
          child: SettingsScreen(),
        ),
      ),
    };
  }
}

class _RiderDriverHomeTab extends StatelessWidget {
  const _RiderDriverHomeTab();

  @override
  Widget build(BuildContext context) {
    return const ColoredBox(
      color: Colors.white,
      child: Padding(
        padding: EdgeInsets.only(bottom: RiderBottomNavBar.reservedBodyHeight),
        child: DriverHomeScreen(),
      ),
    );
  }
}
