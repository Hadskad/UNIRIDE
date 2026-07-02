import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../../app/uniride_theme.dart';
import '../../services/wallet_read_model_service.dart';
import '../pay-receive/pay_ride/pay_ride_screen.dart';
import '../settings/settings_screen.dart';
import '../student/student_bottom_nav_bar.dart';
import 'wallet_deposit_flow.dart';

class StudentWalletScreen extends StatelessWidget {
  const StudentWalletScreen({super.key});

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      extendBody: true,
      backgroundColor: Colors.white,
      body: const _StudentWalletBody(),
      bottomNavigationBar: StudentBottomNavBar(
        current: StudentNavDestination.wallet,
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
        Navigator.of(context).pushReplacement(
          MaterialPageRoute(
            builder: (_) => PayRideScreen(
              walletBuilder: (_) => const StudentWalletScreen(),
            ),
          ),
        );
        break;
      case StudentNavDestination.wallet:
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

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final nextWalletReadModel = context.read<WalletReadModelService>();
    if (!identical(_walletReadModel, nextWalletReadModel)) {
      _walletReadModel = nextWalletReadModel;
      _walletStream = nextWalletReadModel.watchCurrentUserWallet();
    }
  }

  @override
  Widget build(BuildContext context) {
    return StreamBuilder<WalletBalanceReadModel>(
      stream: _walletStream,
      builder: (context, snapshot) {
        final wallet = snapshot.data;
        return _WalletView(
          balanceKobo: wallet?.availableBalanceKobo ?? 0,
          balanceStatusMessage: _walletStatusMessage(snapshot),
          transactions: const <_WalletTransactionUiModel>[],
          onHelp: () {},
          onTopUp: () => startWalletDepositFlow(context),
          onDetails: () {},
          onViewMore: () {},
        );
      },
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
    required this.onDetails,
    required this.onViewMore,
  });

  final int balanceKobo;
  final String? balanceStatusMessage;
  final List<_WalletTransactionUiModel> transactions;
  final VoidCallback onHelp;
  final VoidCallback onTopUp;
  final VoidCallback onDetails;
  final VoidCallback onViewMore;

  @override
  Widget build(BuildContext context) {
    return SafeArea(
      bottom: false,
      child: ListView(
        padding: const EdgeInsets.fromLTRB(20, 17, 20, 120),
        children: [
          _WalletHeader(onHelp: onHelp),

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
          const SizedBox(height: 30),
          _TransactionsCard(transactions: transactions, onViewMore: onViewMore),
        ],
      ),
    );
  }
}

class _WalletHeader extends StatelessWidget {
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
}

class _CircleIconButton extends StatelessWidget {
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
}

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
              const SizedBox(width: 25),
              Container(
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
              ),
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

class _TransactionsCard extends StatelessWidget {
  const _TransactionsCard({
    required this.transactions,
    required this.onViewMore,
  });

  final List<_WalletTransactionUiModel> transactions;
  final VoidCallback onViewMore;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.fromLTRB(18, 19, 18, 20),
      decoration: BoxDecoration(
        color: Colors.white,
        borderRadius: BorderRadius.circular(20),
        border: Border.all(color: const Color(0xFFDADADA)),
        boxShadow: [
          BoxShadow(
            color: Colors.black.withValues(alpha: 0.03),
            blurRadius: 10,
            offset: const Offset(0, 3),
          ),
        ],
      ),
      child: Column(
        children: [
          Row(
            children: [
              Expanded(
                child: Text(
                  'Wallet Transactions',
                  style: Theme.of(context).textTheme.titleMedium?.copyWith(
                    color: Colors.black,
                    fontWeight: FontWeight.w500,
                  ),
                ),
              ),
              TextButton(
                onPressed: onViewMore,
                style: TextButton.styleFrom(
                  foregroundColor: const Color(0xFF0A1E2A),
                  padding: const EdgeInsets.symmetric(horizontal: 8),
                  textStyle: const TextStyle(
                    fontSize: 19,
                    fontWeight: FontWeight.w500,
                  ),
                ),
                child: const Text('View More'),
              ),
            ],
          ),
          const SizedBox(height: 11),
          if (transactions.isEmpty)
            Padding(
              padding: const EdgeInsets.symmetric(vertical: 18),
              child: Text(
                'This section is coming soon...',
                style: Theme.of(context).textTheme.bodyLarge?.copyWith(
                  color: const Color(0xFF4B5563),
                  fontWeight: FontWeight.w500,
                ),
              ),
            )
          else
            for (var index = 0; index < transactions.length; index += 1) ...[
              _TransactionTile(transaction: transactions[index]),
              if (index < transactions.length - 1)
                const Padding(
                  padding: EdgeInsets.only(left: 77),
                  child: Divider(height: 1, color: Color(0xFFE3E3E3)),
                ),
            ],
        ],
      ),
    );
  }
}

class _TransactionTile extends StatelessWidget {
  const _TransactionTile({required this.transaction});

  final _WalletTransactionUiModel transaction;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 14),
      child: Row(
        children: [
          Container(
            width: 59,
            height: 59,
            decoration: const BoxDecoration(
              color: Color(0xFFFEFEFE),
              shape: BoxShape.circle,
            ),
            child: Icon(
              transaction.icon,
              color: const Color(0xFF0A1E2A),
              size: 29,
            ),
          ),
          const SizedBox(width: 19),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  transaction.title,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: Theme.of(context).textTheme.titleMedium?.copyWith(
                    color: Colors.black,
                    fontWeight: FontWeight.w500,
                  ),
                ),
                const SizedBox(height: 6),
                Text(
                  transaction.subtitle,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: Theme.of(context).textTheme.bodyMedium?.copyWith(
                    color: const Color(0xFF4B5563),
                    fontWeight: FontWeight.w400,
                  ),
                ),
              ],
            ),
          ),
          const SizedBox(width: 16),
          Text(
            '\u20A6${_formatPlainAmount(transaction.amountKobo ~/ 100)}',
            style: Theme.of(context).textTheme.titleLarge?.copyWith(
              color: Colors.black,
              fontWeight: FontWeight.w500,
            ),
          ),
        ],
      ),
    );
  }
}

class _WalletTransactionUiModel {
  const _WalletTransactionUiModel({
    required this.title,
    required this.subtitle,
    required this.amountKobo,
    required this.icon,
  });

  final String title;
  final String subtitle;
  final int amountKobo;
  final IconData icon;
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
