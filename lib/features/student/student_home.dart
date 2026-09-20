import 'package:flutter/material.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../app/uniride_theme.dart';
import '../../app/app_startup_coordinator.dart';
import '../../widgets/notification_permission_prompt_gate.dart';
import 'package:provider/provider.dart';
import '../../screens/request_ride_screen.dart';
import '../pay-receive/pay_ride/pay_ride_screen.dart';
import '../settings/settings_screen.dart';
import '../wallet/student_wallet_screen.dart';
import 'student_bottom_nav_bar.dart';

class StudentHome extends StatefulWidget {
  const StudentHome({
    super.key,
    this.initialDestination = StudentNavDestination.home,
  });

  static const String _supportAssetPath = 'assets/images/support-icon.png';
  static const String _supportPhoneNumber = '2349167193299';
  static const String _supportMessage = 'Hello, my name is: , and my issue is:';

  final StudentNavDestination initialDestination;

  @override
  State<StudentHome> createState() => _StudentHomeState();
}

class _StudentHomeState extends State<StudentHome> {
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
  late StudentNavDestination _currentDestination = widget.initialDestination;
  late final Set<StudentNavDestination> _mountedDestinations = {
    widget.initialDestination,
  };

  @override
  Widget build(BuildContext context) {
    final bottomSafeInset = MediaQuery.of(context).viewPadding.bottom;
    return PopScope<void>(
      canPop: _currentDestination == StudentNavDestination.home,
      onPopInvokedWithResult: (didPop, _) {
        if (didPop || !mounted) return;

        setState(() {
          _currentDestination = StudentNavDestination.home;
        });
        _reportHomeVisibility();
      },
      child: Scaffold(
        extendBody: true,
        backgroundColor: Colors.white,
        body: IndexedStack(
          index: _currentIndex,
          children: [
            _buildDestination(
              StudentNavDestination.home,
              bottomSafeInset: bottomSafeInset,
            ),
            _buildDestination(
              StudentNavDestination.payRide,
              bottomSafeInset: bottomSafeInset,
            ),
            _buildDestination(
              StudentNavDestination.ride,
              bottomSafeInset: bottomSafeInset,
            ),
            _buildDestination(
              StudentNavDestination.settings,
              bottomSafeInset: bottomSafeInset,
            ),
          ],
        ),
        bottomNavigationBar: StudentBottomNavBar(
          current: _currentDestination,
          onDestinationSelected: _selectDestination,
        ),
        floatingActionButton: _currentDestination == StudentNavDestination.ride
            ? _SupportButton(onPressed: () => _openSupportChat(context))
            : null,
      ),
    );
  }

  int get _currentIndex {
    return switch (_currentDestination) {
      StudentNavDestination.home => 0,
      StudentNavDestination.payRide => 1,
      StudentNavDestination.ride => 2,
      StudentNavDestination.settings => 3,
    };
  }

  Widget _buildDestination(
    StudentNavDestination destination, {
    required double bottomSafeInset,
  }) {
    if (!_mountedDestinations.contains(destination)) {
      return const SizedBox.shrink();
    }

    return switch (destination) {
      StudentNavDestination.home => const StudentWalletScreen(
        showBottomNavigationBar: false,
      ),
      StudentNavDestination.payRide => PayRideScreen(
        isActive: _currentDestination == StudentNavDestination.payRide,
        showBottomNavigationBar: false,
        walletBuilder: (_) =>
            const StudentWalletScreen(showBottomNavigationBar: false),
      ),
      StudentNavDestination.ride => NotificationPermissionPromptGate(
        enabled: _currentDestination == StudentNavDestination.ride,
        prepareRide: true,
        child: _RideTab(bottomSafeInset: bottomSafeInset),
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

  Future<void> _openSupportChat(BuildContext context) async {
    final messenger = ScaffoldMessenger.of(context);
    final uri = Uri.https('wa.me', '/${StudentHome._supportPhoneNumber}', {
      'text': StudentHome._supportMessage,
    });

    try {
      final ok = await launchUrl(uri, mode: LaunchMode.externalApplication);
      if (!ok) {
        messenger.showSnackBar(
          const SnackBar(content: Text('Could not open WhatsApp support.')),
        );
      }
    } catch (_) {
      messenger.showSnackBar(
        const SnackBar(content: Text('Could not open WhatsApp support.')),
      );
    }
  }
}

class _RideTab extends StatelessWidget {
  const _RideTab({required this.bottomSafeInset});

  final double bottomSafeInset;

  @override
  Widget build(BuildContext context) {
    return SafeArea(
      bottom: false,
      child: Padding(
        padding: EdgeInsets.only(
          bottom: StudentBottomNavBar.reservedBodyHeight + bottomSafeInset,
        ),
        child: Column(
          children: const [
            _StudentHomeHeader(),
            Expanded(child: RequestRideScreen()),
          ],
        ),
      ),
    );
  }
}

class _SupportButton extends StatelessWidget {
  const _SupportButton({required this.onPressed});

  final VoidCallback onPressed;

  @override
  Widget build(BuildContext context) {
    return FloatingActionButton(
      heroTag: 'student-home-support',
      tooltip: 'Contact support',
      backgroundColor: Colors.white,
      elevation: 5,
      highlightElevation: 7,
      shape: const CircleBorder(),
      onPressed: onPressed,
      child: Padding(
        padding: const EdgeInsets.all(10),
        child: Image.asset(
          StudentHome._supportAssetPath,
          fit: BoxFit.contain,
          errorBuilder: (context, error, stackTrace) {
            return const Icon(
              Icons.support_agent_rounded,
              color: UnirideTheme.splashBlueTop,
            );
          },
        ),
      ),
    );
  }
}

class _StudentHomeHeader extends StatelessWidget {
  const _StudentHomeHeader();

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.fromLTRB(22, 18, 22, 14),
      child: Row(
        children: [
          const Expanded(
            child: Text(
              'DigiCamp',
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(
                color: UnirideTheme.splashBlueTop,
                fontSize: 31,
                fontWeight: FontWeight.w900,
                height: 1,
              ),
            ),
          ),
          // _NotificationButton(onPressed: () {}),
        ],
      ),
    );
  }
}

/*class _NotificationButton extends StatelessWidget {
  const _NotificationButton({required this.onPressed});

  final VoidCallback onPressed;

  @override
  Widget build(BuildContext context) {
    return Stack(
      clipBehavior: Clip.none,
      children: [
        Material(
          color: Colors.white,
          shape: const CircleBorder(),
          elevation: 0,
          child: InkWell(
            customBorder: const CircleBorder(),
            onTap: onPressed,
            child: Container(
              width: 46,
              height: 46,
              decoration: BoxDecoration(
                shape: BoxShape.circle,
                border: Border.all(color: const Color(0xFFE9EDF5)),
              ),
              child: const Icon(
                Icons.notifications_none_rounded,
                color: Color(0xFF111827),
                size: 24,
              ),
            ),
          ),
        ),
        Positioned(
          right: 0,
          top: 0,
          child: Container(
            width: 17,
            height: 17,
            alignment: Alignment.center,
            decoration: const BoxDecoration(
              color: Color(0xFFFF4B6A),
              shape: BoxShape.circle,
            ),
            child: const Text(
              '2',
              style: TextStyle(
                color: Colors.white,
                fontSize: 10,
                fontWeight: FontWeight.w900,
                height: 1,
              ),
            ),
          ),
        ),
      ],
    );
  }
}
*/
