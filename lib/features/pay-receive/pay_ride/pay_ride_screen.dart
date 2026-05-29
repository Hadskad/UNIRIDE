import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../../../app/uniride_theme.dart';
import '../../../services/student_qr_payment_service.dart';
import 'pay_driver_screen.dart';
import 'qr_scanner_screen.dart';
import '../../settings/settings_screen.dart';
import '../../student/student_bottom_nav_bar.dart';

class PayRideScreen extends StatelessWidget {
  const PayRideScreen({super.key, required this.walletBuilder});

  final WidgetBuilder walletBuilder;

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      extendBody: true,
      backgroundColor: Colors.white,
      body: _PayRideView(onQrCodePressed: () => _openQrScanner(context)),
      bottomNavigationBar: StudentBottomNavBar(
        current: StudentNavDestination.payRide,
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
        Navigator.of(context).popUntil((route) => route.isFirst);
        break;
      case StudentNavDestination.payRide:
        break;
      case StudentNavDestination.wallet:
        Navigator.of(
          context,
        ).pushReplacement(MaterialPageRoute(builder: walletBuilder));
        break;
      case StudentNavDestination.settings:
        Navigator.of(
          context,
        ).push(MaterialPageRoute(builder: (_) => const SettingsScreen()));
        break;
    }
  }

  Future<void> _openQrScanner(BuildContext context) async {
    final scannedValue = await Navigator.of(
      context,
    ).push<String>(MaterialPageRoute(builder: (_) => const QrScannerScreen()));
    if (!context.mounted) return;
    final value = scannedValue?.trim();
    if (value == null || value.isEmpty) return;

    final paymentService = context.read<StudentQrPaymentService>();
    late final String driverId;
    try {
      driverId = paymentService.parseDriverIdFromQrPayload(value);
    } on StudentQrPaymentException catch (error) {
      ScaffoldMessenger.of(
        context,
      ).showSnackBar(SnackBar(content: Text(error.message)));
      return;
    }

    showDialog<void>(
      context: context,
      barrierDismissible: false,
      builder: (_) => const Center(child: CircularProgressIndicator()),
    );

    try {
      final profile = await paymentService.fetchDriverProfile(driverId);
      if (!context.mounted) return;
      Navigator.of(context).pop();
      await Navigator.of(context).push<void>(
        MaterialPageRoute(
          builder: (_) => PayDriverScreen(
            driverProfile: profile,
            onTopUp: () {
              Navigator.of(
                context,
              ).pushReplacement(MaterialPageRoute(builder: walletBuilder));
            },
          ),
        ),
      );
    } on StudentQrPaymentException catch (error) {
      if (!context.mounted) return;
      Navigator.of(context).pop();
      ScaffoldMessenger.of(
        context,
      ).showSnackBar(SnackBar(content: Text(error.message)));
    } catch (_) {
      if (!context.mounted) return;
      Navigator.of(context).pop();
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Unable to load driver profile.')),
      );
    }
  }
}

class _PayRideView extends StatelessWidget {
  const _PayRideView({required this.onQrCodePressed});

  final VoidCallback onQrCodePressed;

  @override
  Widget build(BuildContext context) {
    return SafeArea(
      bottom: false,
      child: ListView(
        padding: const EdgeInsets.fromLTRB(20, 15, 20, 120),
        children: [
          const _PayRideHeader(),
          const SizedBox(height: 40),
          Text(
            'Pay for your fare',
            style: Theme.of(context).textTheme.displaySmall?.copyWith(
              color: Colors.black,
              fontWeight: FontWeight.w900,
              fontSize: 25,
              height: 1.05,
            ),
          ),
          const SizedBox(height: 10),
          Text(
            'Easily and swiftly pay your fare.',
            style: Theme.of(context).textTheme.titleLarge?.copyWith(
              color: const Color(0xFF6B7280),
              fontSize: 15,
              fontWeight: FontWeight.w500,
              height: 1.25,
            ),
          ),
          const SizedBox(height: 30),
          _PayActionCard(
            title: 'Pay with QR Code',
            icon: Icons.qr_code_scanner_rounded,
            onPressed: onQrCodePressed,
          ),
        ],
      ),
    );
  }
}

class _PayRideHeader extends StatelessWidget {
  const _PayRideHeader();

  @override
  Widget build(BuildContext context) {
    return Center(
      child: Text(
        'Pay',
        style: Theme.of(context).textTheme.headlineSmall?.copyWith(
          color: Colors.black,
          fontWeight: FontWeight.w800,
        ),
      ),
    );
  }
}

class _PayActionCard extends StatelessWidget {
  const _PayActionCard({
    required this.title,
    required this.icon,
    required this.onPressed,
  });

  final String title;
  final IconData icon;
  final VoidCallback onPressed;

  @override
  Widget build(BuildContext context) {
    return Material(
      color: UnirideTheme.splashBlueTop,
      borderRadius: BorderRadius.circular(22),
      child: InkWell(
        borderRadius: BorderRadius.circular(22),
        onTap: onPressed,
        child: Padding(
          padding: const EdgeInsets.fromLTRB(20, 23, 20, 23),
          child: Row(
            children: [
              Container(
                width: 48,
                height: 48,
                decoration: BoxDecoration(
                  color: Colors.white.withValues(alpha: 0.08),
                  borderRadius: BorderRadius.circular(14),
                ),
                child: Icon(icon, color: Colors.white, size: 28),
              ),
              const SizedBox(width: 18),
              Expanded(
                child: Text(
                  title,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: Theme.of(context).textTheme.headlineSmall?.copyWith(
                    color: Colors.white,
                    fontWeight: FontWeight.w700,
                    fontSize: 20,
                  ),
                ),
              ),
              const SizedBox(width: 14),
              const Icon(
                Icons.arrow_forward_rounded,
                color: Colors.white,
                size: 34,
              ),
            ],
          ),
        ),
      ),
    );
  }
}
