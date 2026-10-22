import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../../app/app_startup_coordinator.dart';
import '../pay-receive/scan_to_pay/scan_to_pay_screen.dart';
import '../settings/settings_screen.dart';
import '../wallet/student_wallet_screen.dart';
import 'student_bottom_nav_bar.dart';

class StudentHome extends StatefulWidget {
  const StudentHome({
    super.key,
    this.initialDestination = StudentNavDestination.home,
  });

  final StudentNavDestination initialDestination;

  @override
  State<StudentHome> createState() => _StudentHomeState();
}

class _StudentHomeState extends State<StudentHome> {
  late StudentNavDestination _currentDestination = widget.initialDestination;
  late final Set<StudentNavDestination> _mountedDestinations = {
    widget.initialDestination,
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
      ?.setHomeVisible(_currentDestination == StudentNavDestination.home);

  @override
  Widget build(BuildContext context) {
    return PopScope<void>(
      canPop: _currentDestination == StudentNavDestination.home,
      onPopInvokedWithResult: (didPop, _) {
        if (didPop || !mounted) return;
        setState(() => _currentDestination = StudentNavDestination.home);
        _reportHomeVisibility();
      },
      child: Scaffold(
        extendBody: true,
        backgroundColor: Colors.white,
        body: IndexedStack(
          index: _currentIndex,
          children: [
            _buildDestination(StudentNavDestination.home),
            _buildDestination(StudentNavDestination.scanToPay),
            _buildDestination(StudentNavDestination.settings),
          ],
        ),
        bottomNavigationBar: StudentBottomNavBar(
          current: _currentDestination,
          onDestinationSelected: _selectDestination,
        ),
      ),
    );
  }

  int get _currentIndex => switch (_currentDestination) {
    StudentNavDestination.home => 0,
    StudentNavDestination.scanToPay => 1,
    StudentNavDestination.settings => 2,
  };

  Widget _buildDestination(StudentNavDestination destination) {
    if (!_mountedDestinations.contains(destination)) {
      return const SizedBox.shrink();
    }
    return switch (destination) {
      StudentNavDestination.home => const StudentWalletScreen(
        showBottomNavigationBar: false,
      ),
      StudentNavDestination.scanToPay => ScanToPayScreen(
        isActive: _currentDestination == StudentNavDestination.scanToPay,
        showBottomNavigationBar: false,
        walletBuilder: (_) =>
            const StudentWalletScreen(showBottomNavigationBar: false),
      ),
      StudentNavDestination.settings => const ColoredBox(
        color: Colors.white,
        child: Padding(
          padding: EdgeInsets.only(
            bottom: StudentBottomNavBar.reservedBodyHeight,
          ),
          child: SettingsScreen(),
        ),
      ),
    };
  }

  void _selectDestination(StudentNavDestination destination) {
    if (destination == _currentDestination) return;
    setState(() {
      _mountedDestinations.add(destination);
      _currentDestination = destination;
    });
    _reportHomeVisibility();
  }
}
