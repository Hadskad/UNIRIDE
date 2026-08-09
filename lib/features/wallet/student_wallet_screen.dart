import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../../app/uniride_theme.dart';
import '../../app/startup_trace.dart';
import '../../services/wallet_read_model_service.dart';
import '../pay-receive/pay_ride/pay_ride_screen.dart';
import '../settings/settings_screen.dart';
import '../student/student_bottom_nav_bar.dart';
import '../student/student_home.dart';
import 'widgets/wallet_transactions_section.dart';
import 'wallet_deposit_flow.dart';

class StudentWalletScreen extends StatelessWidget {
  const StudentWalletScreen({super.key, this.showBottomNavigationBar = true});

  final bool showBottomNavigationBar;

  @override
  Widget build(BuildContext context) {
    StartupTrace.markAfterNextFrame(
      'wallet home frame',
      key: 'wallet-home-frame',
    );
    return Scaffold(
      extendBody: true,
      backgroundColor: Colors.white,
      body: const _StudentWalletBody(),
      bottomNavigationBar: showBottomNavigationBar
          ? StudentBottomNavBar(
              current: StudentNavDestination.home,
              onDestinationSelected: (destination) =>
                  _onDestinationSelected(context, destination),
            )
          : null,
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
        Navigator.of(context).pushReplacement(
          MaterialPageRoute(
            builder: (_) => PayRideScreen(
              walletBuilder: (_) => const StudentWalletScreen(),
            ),
          ),
        );
        break;
      case StudentNavDestination.ride:
        Navigator.of(context).pushReplacement(
          MaterialPageRoute(
            builder: (_) => const StudentHome(
              initialDestination: StudentNavDestination.ride,
            ),
          ),
        );
        break;
      case StudentNavDestination.settings:
        Navigator.of(
          context,
        ).push(MaterialPageRoute(builder: (_) => const SettingsScreen()));
        break;
    }
  }
}

class _StudentWalletBody extends StatefulWidget {
  const _StudentWalletBody();

  @override
  State<_StudentWalletBody> createState() => _StudentWalletBodyState();
}

class _StudentWalletBodyState extends State<_StudentWalletBody> {
  WalletReadModelService? _walletReadModel;
  Stream<WalletBalanceReadModel>? _walletStream;
  Stream<List<WalletTransactionReadModel>>? _transactionStream;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final nextWalletReadModel = context.read<WalletReadModelService>();
    if (!identical(_walletReadModel, nextWalletReadModel)) {
      _walletReadModel = nextWalletReadModel;
      _walletStream = nextWalletReadModel.watchCurrentUserWallet();
      _transactionStream = nextWalletReadModel.watchRecentWalletTransactions(
        audience: WalletTransactionAudience.student,
      );
    }
  }

  @override
  Widget build(BuildContext context) {
    return StreamBuilder<WalletBalanceReadModel>(
      stream: _walletStream,
      builder: (context, snapshot) {
        final shouldListenForTransactions =
            snapshot.hasData &&
            snapshot.data!.state == WalletReadModelState.ready;
        return StreamBuilder<List<WalletTransactionReadModel>>(
          stream: shouldListenForTransactions ? _transactionStream : null,
          builder: (context, transactionsSnapshot) {
            final wallet = snapshot.data;
            final transactions =
                transactionsSnapshot.data ??
                const <WalletTransactionReadModel>[];
            return _WalletView(
              balanceKobo: wallet?.availableBalanceKobo ?? 0,
              balanceStatusMessage: _walletStatusMessage(snapshot),
              transactions: transactions,
              onHelp: () {},
              onTopUp: () => startWalletDepositFlow(context),
              onPay: _openPayWithQrFlow,
              onScheduleRide: _openRideScreen,
              onDetails: () {},
              onViewMore: _openTransactionHistory,
            );
          },
        );
      },
    );
  }

  void _openTransactionHistory() {
    Navigator.of(context).push(
      MaterialPageRoute(
        builder: (_) => const WalletTransactionHistoryScreen(
          audience: WalletTransactionAudience.student,
        ),
      ),
    );
  }

  void _openPayWithQrFlow() {
    Navigator.of(context).push(
      MaterialPageRoute(
        builder: (_) => PayRideScreen(
          walletBuilder: (_) => const StudentWalletScreen(),
          launchQrScannerOnOpen: true,
        ),
      ),
    );
  }

  void _openRideScreen() {
    Navigator.of(context).pushReplacement(
      MaterialPageRoute(
        builder: (_) =>
            const StudentHome(initialDestination: StudentNavDestination.ride),
      ),
    );
  }
}

class _WalletView extends StatelessWidget {
  const _WalletView({
    required this.balanceKobo,
    required this.balanceStatusMessage,
    required this.transactions,
    required this.onHelp,
    required this.onTopUp,
    required this.onPay,
    required this.onScheduleRide,
    required this.onDetails,
    required this.onViewMore,
  });

  final int balanceKobo;
  final String? balanceStatusMessage;
  final List<WalletTransactionReadModel> transactions;
  final VoidCallback onHelp;
  final VoidCallback onTopUp;
  final VoidCallback onPay;
  final VoidCallback onScheduleRide;
  final VoidCallback onDetails;
  final VoidCallback onViewMore;

  @override
  Widget build(BuildContext context) {
    return SafeArea(
      bottom: false,
      child: ListView(
        padding: const EdgeInsets.fromLTRB(20, 17, 20, 120),
        children: [
          Text(
            'My Wallet',
            style: Theme.of(context).textTheme.headlineSmall?.copyWith(
              color: Colors.black,
              fontWeight: FontWeight.w900,
              fontSize: 22,
              height: 1.1,
            ),
          ),
          const SizedBox(height: 22),
          _BalanceCard(
            balanceKobo: balanceKobo,
            statusMessage: balanceStatusMessage,
            onTopUp: onTopUp,
            onDetails: onDetails,
          ),
          const SizedBox(height: 26),
          _WalletQuickActions(onPay: onPay, onScheduleRide: onScheduleRide),
          const SizedBox(height: 30),
          WalletTransactionsSection(
            transactions: transactions,
            onViewMore: onViewMore,
            cardBorderRadius: 20,
            horizontalPadding: 18,
          ),
        ],
      ),
    );
  }
}

/*class _WalletHeader extends StatelessWidget {
  const _WalletHeader({required this.onHelp});

  final VoidCallback onHelp;

  @override
  Widget build(BuildContext context) {
    return Row(
      mainAxisAlignment: MainAxisAlignment.end,
      children: [
        _CircleIconButton(
          tooltip: 'Help',
          icon: Icons.help_outline_rounded,
          onPressed: onHelp,
        ),
      ],
    );
  }
}*/

/*class _CircleIconButton extends StatelessWidget {
  const _CircleIconButton({
    required this.tooltip,
    required this.icon,
    required this.onPressed,
  });

  final String tooltip;
  final IconData icon;
  final VoidCallback onPressed;

  @override
  Widget build(BuildContext context) {
    return Material(
      color: const Color(0xFFF7F7F7),
      shape: const CircleBorder(),
      child: IconButton(
        tooltip: tooltip,
        onPressed: onPressed,
        icon: Icon(icon),
        color: const Color(0xFF111827),
        iconSize: 29,
        padding: const EdgeInsets.all(14),
        constraints: const BoxConstraints.tightFor(width: 59, height: 59),
      ),
    );
  }
}*/

class _BalanceCard extends StatelessWidget {
  const _BalanceCard({
    required this.balanceKobo,
    required this.statusMessage,
    required this.onTopUp,
    required this.onDetails,
  });

  final int balanceKobo;
  final String? statusMessage;
  final VoidCallback onTopUp;
  final VoidCallback onDetails;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.fromLTRB(15, 8, 15, 15),
      decoration: BoxDecoration(
        color: UnirideTheme.splashBlueTop,
        borderRadius: BorderRadius.circular(25),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(
            'Available Balance',
            style: Theme.of(context).textTheme.titleMedium?.copyWith(
              color: Colors.white,
              fontWeight: FontWeight.w500,
            ),
          ),
          const SizedBox(height: 19),
          Row(
            crossAxisAlignment: CrossAxisAlignment.center,
            children: [
              Expanded(child: _WalletAmount(amountKobo: balanceKobo)),
              const SizedBox(width: 15),
              /*Container(
                width: 52,
                height: 52,
                decoration: const BoxDecoration(
                  color: Colors.white,
                  shape: BoxShape.circle,
                ),
                child: const Icon(
                  Icons.visibility_off_outlined,
                  color: Colors.black,
                  size: 25,
                ),
              ),*/
            ],
          ),
          if (statusMessage != null) ...[
            const SizedBox(height: 10),
            Text(
              statusMessage!,
              style: Theme.of(context).textTheme.bodyMedium?.copyWith(
                color: Colors.white.withValues(alpha: 0.82),
                fontWeight: FontWeight.w500,
              ),
            ),
          ],
          const SizedBox(height: 20),
          Row(
            children: [
              Expanded(
                child: _WalletActionButton(
                  label: 'Top Up',
                  backgroundColor: UnirideTheme.splashGold,
                  foregroundColor: Colors.black,
                  icon: Icons.add_rounded,
                  iconBackgroundColor: const Color(0xFFC49A2C),
                  onPressed: onTopUp,
                ),
              ),
              const SizedBox(width: 14),
              /* Expanded(
                child: _WalletActionButton(
                  label: 'Details',
                  backgroundColor: Colors.white,
                  foregroundColor: Colors.black,
                  icon: Icons.keyboard_arrow_down_rounded,
                  iconBackgroundColor: const Color(0xFFB4B4B4),
                  onPressed: onDetails,
                ),
              ),*/
            ],
          ),
        ],
      ),
    );
  }
}

class _WalletAmount extends StatelessWidget {
  const _WalletAmount({required this.amountKobo});

  final int amountKobo;

  @override
  Widget build(BuildContext context) {
    final naira = amountKobo ~/ 100;
    final kobo = amountKobo.abs() % 100;
    final wholeAmount = _formatPlainAmount(naira);
    final decimalAmount = kobo.toString().padLeft(2, '0');

    return FittedBox(
      fit: BoxFit.scaleDown,
      alignment: Alignment.centerLeft,
      child: RichText(
        maxLines: 1,
        text: TextSpan(
          style: Theme.of(context).textTheme.displayMedium?.copyWith(
            color: Colors.white,
            fontWeight: FontWeight.w900,
            height: 1,
          ),
          children: [
            TextSpan(text: '\u20A6$wholeAmount'),
            TextSpan(
              text: '.$decimalAmount',
              style: TextStyle(color: Colors.white.withValues(alpha: 0.68)),
            ),
          ],
        ),
      ),
    );
  }
}

class _WalletActionButton extends StatelessWidget {
  const _WalletActionButton({
    required this.label,
    required this.backgroundColor,
    required this.foregroundColor,
    required this.icon,
    required this.iconBackgroundColor,
    required this.onPressed,
  });

  final String label;
  final Color backgroundColor;
  final Color foregroundColor;
  final IconData icon;
  final Color iconBackgroundColor;
  final VoidCallback onPressed;

  @override
  Widget build(BuildContext context) {
    return SizedBox(
      height: 40,
      child: FilledButton.icon(
        onPressed: onPressed,
        style: FilledButton.styleFrom(
          backgroundColor: backgroundColor,
          foregroundColor: foregroundColor,
          elevation: 0,
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(14),
          ),
          padding: const EdgeInsets.symmetric(horizontal: 10),
          textStyle: const TextStyle(fontSize: 21, fontWeight: FontWeight.w500),
        ),
        icon: Container(
          width: 20,
          height: 20,
          decoration: BoxDecoration(
            color: iconBackgroundColor,
            borderRadius: BorderRadius.circular(5),
          ),
          child: Icon(icon, color: Colors.black, size: 17),
        ),
        label: Text(label, maxLines: 1, overflow: TextOverflow.ellipsis),
      ),
    );
  }
}

class _WalletQuickActions extends StatelessWidget {
  const _WalletQuickActions({
    required this.onPay,
    required this.onScheduleRide,
  });

  final VoidCallback onPay;
  final VoidCallback onScheduleRide;

  @override
  Widget build(BuildContext context) {
    return Row(
      children: [
        Expanded(
          child: _WalletQuickActionCard(
            title: 'Pay',
            subtitle: 'Scan to pay quick & easy',
            icon: Icons.qr_code_scanner_rounded,
            accentColor: UnirideTheme.splashBlueTop,
            accentAlignment: Alignment.bottomLeft,
            onPressed: onPay,
          ),
        ),
        const SizedBox(width: 14),
        Expanded(
          child: _WalletQuickActionCard(
            title: 'Ride',
            subtitle: 'Schedule your lecture ride ahead',
            icon: Icons.calendar_month_rounded,
            accentColor: UnirideTheme.splashGold,
            accentAlignment: Alignment.bottomLeft,
            leadingBadgeIcon: Icons.directions_car_filled_rounded,
            onPressed: onScheduleRide,
          ),
        ),
      ],
    );
  }
}

class _WalletQuickActionCard extends StatelessWidget {
  const _WalletQuickActionCard({
    required this.title,
    required this.subtitle,
    required this.icon,
    required this.accentColor,
    required this.accentAlignment,
    required this.onPressed,
    this.leadingBadgeIcon,
  });

  final String title;
  final String subtitle;
  final IconData icon;
  final Color accentColor;
  final Alignment accentAlignment;
  final VoidCallback onPressed;
  final IconData? leadingBadgeIcon;

  @override
  Widget build(BuildContext context) {
    return Material(
      color: Colors.white,
      borderRadius: BorderRadius.circular(24),
      elevation: 4,
      shadowColor: Colors.black.withValues(alpha: 0.08),
      child: InkWell(
        borderRadius: BorderRadius.circular(24),
        onTap: onPressed,
        child: Container(
          height: 218,
          padding: const EdgeInsets.fromLTRB(16, 16, 16, 16),
          decoration: BoxDecoration(
            borderRadius: BorderRadius.circular(24),
            border: Border.all(color: const Color(0xFFE8EEF7)),
            gradient: const LinearGradient(
              begin: Alignment.topCenter,
              end: Alignment.bottomCenter,
              colors: [Colors.white, Color(0xFFFBFDFF)],
            ),
          ),
          child: Stack(
            clipBehavior: Clip.none,
            children: [
              Positioned(
                left: -16,
                bottom: -16,
                child: Container(
                  width: 58,
                  height: 58,
                  decoration: BoxDecoration(
                    color: accentColor,
                    borderRadius: BorderRadius.circular(40),
                  ),
                ),
              ),
              Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Container(
                    width: 56,
                    height: 56,
                    decoration: BoxDecoration(
                      color: const Color(0xFFF3F7FF),
                      shape: BoxShape.circle,
                    ),
                    child: leadingBadgeIcon == null
                        ? Icon(
                            icon,
                            color: UnirideTheme.splashBlueTop,
                            size: 30,
                          )
                        : Stack(
                            alignment: Alignment.center,
                            children: [
                              Icon(
                                leadingBadgeIcon,
                                color: UnirideTheme.splashBlueTop,
                                size: 23,
                              ),
                              Positioned(
                                right: 10,
                                top: 12,
                                child: Icon(
                                  icon,
                                  color: UnirideTheme.splashBlueTop,
                                  size: 14,
                                ),
                              ),
                            ],
                          ),
                  ),
                  const Spacer(),
                  Text(
                    title,
                    style: Theme.of(context).textTheme.titleLarge?.copyWith(
                      color: const Color(0xFF101828),
                      fontWeight: FontWeight.w800,
                    ),
                  ),
                  const SizedBox(height: 4),
                  Text(
                    subtitle,
                    maxLines: 2,
                    overflow: TextOverflow.ellipsis,
                    style: Theme.of(context).textTheme.bodyMedium?.copyWith(
                      color: const Color(0xFF667085),
                      fontWeight: FontWeight.w500,
                      height: 1.25,
                    ),
                  ),
                  const SizedBox(height: 20),
                  Align(
                    alignment: Alignment.centerRight,
                    child: Container(
                      width: 36,
                      height: 36,
                      decoration: const BoxDecoration(
                        color: UnirideTheme.splashBlueTop,
                        shape: BoxShape.circle,
                      ),
                      child: const Icon(
                        Icons.arrow_forward_rounded,
                        color: Colors.white,
                        size: 21,
                      ),
                    ),
                  ),
                ],
              ),
            ],
          ),
        ),
      ),
    );
  }
}

String _formatPlainAmount(int amount) {
  final negative = amount < 0;
  final digits = amount.abs().toString();
  final buffer = StringBuffer();

  for (var i = 0; i < digits.length; i += 1) {
    final indexFromRight = digits.length - i;
    buffer.write(digits[i]);
    if (indexFromRight > 1 && indexFromRight % 3 == 1) {
      buffer.write(',');
    }
  }

  final value = buffer.toString();
  return negative ? '-$value' : value;
}

String? _walletStatusMessage(AsyncSnapshot<WalletBalanceReadModel> snapshot) {
  if (snapshot.hasError) return 'Unable to load wallet balance.';
  if (!snapshot.hasData) return 'Loading wallet balance...';

  return switch (snapshot.data!.state) {
    WalletReadModelState.unavailable => 'Unable to load wallet balance.',
    WalletReadModelState.signedOut => 'Sign in to view wallet balance.',
    WalletReadModelState.ready => null,
  };
}
