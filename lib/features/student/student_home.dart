import 'package:flutter/material.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../app/uniride_theme.dart';
import '../../screens/request_ride_screen.dart';
import '../pay-receive/pay_ride/pay_ride_screen.dart';
import '../settings/settings_screen.dart';
import '../wallet/student_wallet_screen.dart';
import 'student_bottom_nav_bar.dart';

class StudentHome extends StatelessWidget {
  const StudentHome({super.key});

  static const String _supportAssetPath = 'assets/images/support-icon.png';
  static const String _supportPhoneNumber = '2349167193299';
  static const String _supportMessage = 'Hello, my name is: , and my issue is:';

  @override
  Widget build(BuildContext context) {
    final bottomSafeInset = MediaQuery.of(context).viewPadding.bottom;
    return Scaffold(
      extendBody: true,
      backgroundColor: Colors.white,
      body: SafeArea(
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
      ),
      bottomNavigationBar: StudentBottomNavBar(
        current: StudentNavDestination.home,
        onDestinationSelected: (destination) =>
            _onDestinationSelected(context, destination),
      ),
      floatingActionButton: _SupportButton(
        onPressed: () => _openSupportChat(context),
      ),
    );
  }

  Future<void> _openSupportChat(BuildContext context) async {
    final messenger = ScaffoldMessenger.of(context);
    final uri = Uri.https('wa.me', '/$_supportPhoneNumber', {
      'text': _supportMessage,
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
