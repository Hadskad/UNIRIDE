import 'dart:async';
import 'dart:ui' show ImageFilter;

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:provider/provider.dart';

import '../../app/uniride_theme.dart';
import '../../app/startup_trace.dart';
import '../../services/permanent_funding_account_service.dart';
import '../../services/wallet_read_model_service.dart';
import '../support/support_icon_button.dart';
import '../pay-receive/scan_to_pay/scan_to_pay_screen.dart';
import '../settings/settings_screen.dart';
import '../student/student_bottom_nav_bar.dart';
import 'widgets/funding_method_selection_sheet.dart';
import 'widgets/wallet_transactions_section.dart';
import 'permanent_funding_account_flow.dart';
import 'wallet_funding_flow.dart';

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
      case StudentNavDestination.scanToPay:
        Navigator.of(context).pushReplacement(
          MaterialPageRoute(
            builder: (_) => ScanToPayScreen(
              walletBuilder: (_) => const StudentWalletScreen(),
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

class _StudentWalletBodyState extends State<_StudentWalletBody>
    with WidgetsBindingObserver {
  WalletReadModelService? _walletReadModel;
  PermanentFundingAccountService? _permanentFundingService;
  Stream<WalletBalanceReadModel>? _walletStream;
  Stream<List<WalletTransactionReadModel>>? _transactionStream;
  PermanentFundingAccountSnapshot? _permanentFundingAccount;
  Set<String>? _knownTransactionIds;
  int _accountLoadGeneration = 0;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final nextWalletReadModel = context.read<WalletReadModelService>();
    if (!identical(_walletReadModel, nextWalletReadModel)) {
      _walletReadModel = nextWalletReadModel;
      _walletStream = nextWalletReadModel.watchCurrentUserWallet();
      _transactionStream = nextWalletReadModel
          .watchRecentWalletTransactions(
            audience: WalletTransactionAudience.student,
          )
          .map((transactions) {
            _handleTransactionUpdate(transactions);
            return transactions;
          });
      _knownTransactionIds = null;
    }
    PermanentFundingAccountService? nextPermanentFundingService;
    try {
      nextPermanentFundingService = context
          .read<PermanentFundingAccountService>();
    } on ProviderNotFoundException {
      // Keep the pre-existing wallet surface usable in isolated hosts/tests.
      nextPermanentFundingService = null;
    }
    if (nextPermanentFundingService == null) return;
    if (!identical(_permanentFundingService, nextPermanentFundingService)) {
      _permanentFundingService = nextPermanentFundingService;
      unawaited(_loadPermanentFundingAccount());
    }
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) {
      unawaited(_loadPermanentFundingAccount());
    }
  }

  Future<void> _loadPermanentFundingAccount() async {
    final service = _permanentFundingService;
    if (service == null) return;
    final generation = ++_accountLoadGeneration;
    final cached = await service.readCachedAccount();
    if (!mounted || generation != _accountLoadGeneration) return;
    if (cached != null) {
      setState(() => _permanentFundingAccount = cached);
    }
    if (!service.isConfigured) return;
    try {
      final account = await service.getAccount(allowLocalCache: false);
      if (!mounted || generation != _accountLoadGeneration) return;
      setState(
        () => _permanentFundingAccount = account.isUsable ? account : null,
      );
    } on PermanentFundingAccountException catch (error) {
      if (!mounted || generation != _accountLoadGeneration) return;
      if (error.statusCode == 401 || error.statusCode == 403) {
        setState(() => _permanentFundingAccount = null);
      }
      // The Top Up flow remains available when this optional shortcut cannot load.
    } catch (_) {
      // The Top Up flow remains available when this optional shortcut cannot load.
    }
  }

  void _handleTransactionUpdate(List<WalletTransactionReadModel> transactions) {
    final currentIds = transactions.map((item) => item.transactionId).toSet();
    final knownIds = _knownTransactionIds;
    _knownTransactionIds = currentIds;
    if (knownIds == null ||
        WidgetsBinding.instance.lifecycleState != AppLifecycleState.resumed ||
        !mounted) {
      return;
    }
    for (final transaction in transactions.reversed) {
      if (knownIds.contains(transaction.transactionId) ||
          transaction.source != 'permanent_funding_account' ||
          transaction.status.toLowerCase() != 'successful') {
        continue;
      }
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(
            '₦${_formatPlainAmount(transaction.amountNaira)} added successfully\n'
            'Your DigiCamp wallet has been credited.',
          ),
        ),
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
            final walletReady =
                wallet?.state == WalletReadModelState.ready &&
                wallet?.exists == true;
            final transactions =
                transactionsSnapshot.data ??
                const <WalletTransactionReadModel>[];
            return _WalletView(
              balanceKobo: walletReady ? wallet!.availableBalanceKobo : null,
              balanceStatusMessage: _walletStatusMessage(snapshot),
              transactions: transactions,
              permanentFundingAccount: _permanentFundingAccount,
              onTopUp: _openFundingMethodSelection,
              onPermanentFundingAccount: _openPermanentFundingAccount,
              onPay: _openPayWithQrFlow,
              onDetails: () {},
              onViewMore: _openTransactionHistory,
            );
          },
        );
      },
    );
  }

  Future<void> _openFundingMethodSelection() async {
    final selection = await showFundingMethodSelectionSheet(context);
    if (!mounted || selection == null) return;
    switch (selection) {
      case FundingMethodSelection.oneTimeBankTransfer:
        await startWalletFundingFlow(context);
        break;
      case FundingMethodSelection.permanentFundingAccount:
        await _openPermanentFundingAccount();
        break;
    }
  }

  Future<void> _openPermanentFundingAccount() async {
    if (_permanentFundingService == null) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          content: Text('Permanent funding is unavailable in this build.'),
        ),
      );
      return;
    }
    await openPermanentFundingAccountFlow(
      context,
      initialAccount: _permanentFundingAccount,
    );
    if (!mounted) return;
    final cached = await _permanentFundingService?.readCachedAccount();
    if (mounted && cached != null) {
      setState(() => _permanentFundingAccount = cached);
    }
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
        builder: (_) => ScanToPayScreen(
          walletBuilder: (_) => const StudentWalletScreen(),
          launchQrScannerOnOpen: true,
        ),
      ),
    );
  }
}

class _WalletView extends StatelessWidget {
  const _WalletView({
    required this.balanceKobo,
    required this.balanceStatusMessage,
    required this.transactions,
    required this.permanentFundingAccount,
    required this.onTopUp,
    required this.onPermanentFundingAccount,
    required this.onPay,
    required this.onDetails,
    required this.onViewMore,
  });

  final int? balanceKobo;
  final String? balanceStatusMessage;
  final List<WalletTransactionReadModel> transactions;
  final PermanentFundingAccountSnapshot? permanentFundingAccount;
  final VoidCallback onTopUp;
  final VoidCallback onPermanentFundingAccount;
  final VoidCallback onPay;
  final VoidCallback onDetails;
  final VoidCallback onViewMore;

  @override
  Widget build(BuildContext context) {
    return DecoratedBox(
      decoration: const BoxDecoration(
        gradient: LinearGradient(
          begin: Alignment.topLeft,
          end: Alignment.bottomRight,
          colors: [Color(0xFFFFFFFF), Color(0xFFF5F9FF)],
        ),
      ),
      child: SafeArea(
        bottom: false,
        child: LayoutBuilder(
          builder: (context, viewport) {
            final compact = viewport.maxWidth < 380;
            final horizontalPadding = compact ? 16.0 : 20.0;
            return ListView(
              key: const ValueKey('student-wallet-home-scroll-view'),
              padding: EdgeInsets.fromLTRB(
                horizontalPadding,
                compact ? 14 : 20,
                horizontalPadding,
                120,
              ),
              children: [
                Center(
                  child: ConstrainedBox(
                    constraints: const BoxConstraints(maxWidth: 720),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        const _DigiCampWalletHeader(),
                        SizedBox(height: compact ? 24 : 30),
                        _BalanceCard(
                          balanceKobo: balanceKobo,
                          statusMessage: balanceStatusMessage,
                          onTopUp: onTopUp,
                          onDetails: onDetails,
                        ),
                        if (permanentFundingAccount?.details
                            case final details?) ...[
                          const SizedBox(height: 14),
                          _PermanentFundingAccountCard(
                            details: details,
                            onTap: onPermanentFundingAccount,
                          ),
                        ],
                        SizedBox(height: compact ? 20 : 26),
                        _WalletQuickActions(onPay: onPay),
                        SizedBox(height: compact ? 24 : 30),
                        WalletTransactionsSection(
                          transactions: transactions,
                          onViewMore: onViewMore,
                          cardBorderRadius: 24,
                          horizontalPadding: compact ? 16 : 20,
                        ),
                      ],
                    ),
                  ),
                ),
              ],
            );
          },
        ),
      ),
    );
  }
}

class _DigiCampWalletHeader extends StatelessWidget {
  const _DigiCampWalletHeader();

  @override
  Widget build(BuildContext context) {
    return Row(
      key: const ValueKey('student-wallet-brand-header'),
      children: [
        Expanded(
          child: Semantics(
            image: true,
            label: 'DigiCamp',
            child: ExcludeSemantics(
              child: Row(
                children: [
                  ClipRRect(
                    borderRadius: BorderRadius.circular(10),
                    child: Image.asset(
                      'assets/images/digicamp_logo.jpeg',
                      width: 52,
                      height: 52,
                      fit: BoxFit.cover,
                      filterQuality: FilterQuality.high,
                    ),
                  ),
                  const SizedBox(width: 10),
                  Flexible(
                    child: FittedBox(
                      fit: BoxFit.scaleDown,
                      alignment: Alignment.centerLeft,
                      child: Text(
                        'DigiCamp',
                        maxLines: 1,
                        style: Theme.of(context).textTheme.headlineMedium
                            ?.copyWith(
                              color: const Color(0xFF0754B5),
                              fontWeight: FontWeight.w900,
                              letterSpacing: -0.9,
                            ),
                      ),
                    ),
                  ),
                  const SizedBox(width: 16),
                  Container(
                    width: 2,
                    height: 44,
                    decoration: BoxDecoration(
                      color: const Color(0xFFBBD3F6),
                      borderRadius: BorderRadius.circular(999),
                    ),
                  ),
                ],
              ),
            ),
          ),
        ),
        const SizedBox(width: 12),
        const SupportIconButton(key: ValueKey('student-home-support-button')),
      ],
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

class _PermanentFundingAccountCard extends StatelessWidget {
  const _PermanentFundingAccountCard({
    required this.details,
    required this.onTap,
  });

  final PermanentFundingAccountDetails details;
  final VoidCallback onTap;

  Future<void> _copyAccountNumber(BuildContext context) async {
    await Clipboard.setData(ClipboardData(text: details.accountNumber));
    if (!context.mounted) return;
    ScaffoldMessenger.of(
      context,
    ).showSnackBar(const SnackBar(content: Text('Account number copied.')));
  }

  @override
  Widget build(BuildContext context) {
    return Material(
      color: const Color(0xFFF7FBFF),
      borderRadius: BorderRadius.circular(18),
      clipBehavior: Clip.antiAlias,
      child: InkWell(
        onTap: onTap,
        child: Container(
          padding: const EdgeInsets.fromLTRB(15, 13, 10, 13),
          decoration: BoxDecoration(
            borderRadius: BorderRadius.circular(18),
            border: Border.all(color: const Color(0xFFC9DDF4)),
          ),
          child: Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Container(
                width: 42,
                height: 42,
                decoration: BoxDecoration(
                  color: const Color(0xFFDDEEFF),
                  borderRadius: BorderRadius.circular(12),
                ),
                child: const Icon(
                  Icons.account_balance_rounded,
                  color: Color(0xFF0868C9),
                  size: 23,
                ),
              ),
              const SizedBox(width: 12),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    const Text(
                      'Your Funding Account',
                      style: TextStyle(
                        color: Color(0xFF07172F),
                        fontSize: 15,
                        fontWeight: FontWeight.w800,
                      ),
                    ),
                    const SizedBox(height: 5),
                    FittedBox(
                      fit: BoxFit.scaleDown,
                      alignment: Alignment.centerLeft,
                      child: Text(
                        details.accountNumber,
                        maxLines: 1,
                        style: const TextStyle(
                          color: Color(0xFF07172F),
                          fontSize: 21,
                          fontWeight: FontWeight.w900,
                          letterSpacing: 1.1,
                        ),
                      ),
                    ),
                    const SizedBox(height: 3),
                    Text(
                      '${details.bankName} • ${details.accountName}',
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: const TextStyle(
                        color: Color(0xFF536078),
                        fontSize: 12.5,
                        height: 1.25,
                      ),
                    ),
                  ],
                ),
              ),
              IconButton(
                tooltip: 'Copy account number',
                onPressed: () => _copyAccountNumber(context),
                icon: const Icon(Icons.copy_rounded),
                color: const Color(0xFF0868C9),
                visualDensity: VisualDensity.compact,
              ),
              const Padding(
                padding: EdgeInsets.only(top: 10),
                child: Icon(
                  Icons.chevron_right_rounded,
                  color: Color(0xFF0868C9),
                ),
              ),
            ],
          ),
        ),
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

  final int? balanceKobo;
  final String? statusMessage;
  final VoidCallback onTopUp;
  final VoidCallback onDetails;

  @override
  Widget build(BuildContext context) {
    return LayoutBuilder(
      builder: (context, constraints) {
        final compact = constraints.maxWidth < 380;
        final baseHeight = (constraints.maxWidth * 0.50).clamp(190.0, 278.0);
        final cardHeight = baseHeight + (statusMessage == null ? 0 : 34);
        return Container(
          key: const ValueKey('student-wallet-balance-card'),
          height: cardHeight,
          clipBehavior: Clip.antiAlias,
          decoration: BoxDecoration(
            color: UnirideTheme.splashBlueTop,
            borderRadius: BorderRadius.circular(compact ? 22 : 28),
            boxShadow: const [
              BoxShadow(
                color: Color(0x2B004DA8),
                blurRadius: 24,
                offset: Offset(0, 12),
              ),
            ],
          ),
          child: Stack(
            fit: StackFit.expand,
            children: [
              Image.asset(
                'assets/images/DigiCamp Wallet with Naira Coins.png',
                key: const ValueKey('student-wallet-balance-artwork'),
                fit: BoxFit.cover,
                alignment: Alignment.center,
                filterQuality: FilterQuality.high,
              ),
              const DecoratedBox(
                decoration: BoxDecoration(
                  gradient: LinearGradient(
                    begin: Alignment.centerLeft,
                    end: Alignment.centerRight,
                    colors: [Color(0x52001E61), Color(0x00001E61)],
                    stops: [0, 0.62],
                  ),
                ),
              ),
              Positioned(
                left: compact ? 18 : 24,
                top: compact ? 16 : 22,
                width: constraints.maxWidth * 0.56,
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      'Available Balance',
                      style: Theme.of(context).textTheme.titleMedium?.copyWith(
                        color: Colors.white,
                        fontSize: compact ? 16 : 19,
                        fontWeight: FontWeight.w600,
                      ),
                    ),
                    SizedBox(height: compact ? 10 : 14),
                    _WalletAmount(amountKobo: balanceKobo),
                    if (statusMessage != null) ...[
                      const SizedBox(height: 7),
                      Text(
                        statusMessage!,
                        maxLines: 2,
                        overflow: TextOverflow.ellipsis,
                        style: Theme.of(context).textTheme.bodySmall?.copyWith(
                          color: Colors.white.withValues(alpha: 0.86),
                          fontWeight: FontWeight.w500,
                          height: 1.2,
                        ),
                      ),
                    ],
                  ],
                ),
              ),
              Positioned(
                left: compact ? 14 : 20,
                right: compact ? 14 : 20,
                bottom: compact ? 14 : 18,
                child: _WalletActionButton(
                  label: 'Top Up',
                  backgroundColor: UnirideTheme.splashGold,
                  foregroundColor: const Color(0xFF073A91),
                  icon: Icons.add_rounded,
                  iconBackgroundColor: const Color(0xFFFFDB55),
                  onPressed: onTopUp,
                ),
              ),
            ],
          ),
        );
      },
    );
  }
}

class _WalletAmount extends StatelessWidget {
  const _WalletAmount({required this.amountKobo});

  final int? amountKobo;

  @override
  Widget build(BuildContext context) {
    final amount = amountKobo;
    if (amount == null) {
      return FittedBox(
        fit: BoxFit.scaleDown,
        alignment: Alignment.centerLeft,
        child: Text(
          '—',
          maxLines: 1,
          style: Theme.of(context).textTheme.displayMedium?.copyWith(
            color: Colors.white,
            fontWeight: FontWeight.w900,
            height: 1,
          ),
        ),
      );
    }
    final naira = amount ~/ 100;
    final kobo = amount.abs() % 100;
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
      height: 54,
      child: Material(
        color: backgroundColor,
        borderRadius: BorderRadius.circular(999),
        elevation: 4,
        shadowColor: const Color(0x660E3A88),
        child: InkWell(
          key: const ValueKey('student-wallet-top-up-button'),
          onTap: onPressed,
          borderRadius: BorderRadius.circular(999),
          child: Row(
            mainAxisAlignment: MainAxisAlignment.center,
            children: [
              Container(
                width: 34,
                height: 34,
                decoration: BoxDecoration(
                  color: iconBackgroundColor,
                  borderRadius: BorderRadius.circular(11),
                  boxShadow: const [
                    BoxShadow(color: Color(0x22000000), blurRadius: 6),
                  ],
                ),
                child: Icon(icon, color: foregroundColor, size: 26),
              ),
              const SizedBox(width: 14),
              Text(
                label,
                maxLines: 1,
                style: TextStyle(
                  color: foregroundColor,
                  fontSize: 21,
                  fontWeight: FontWeight.w900,
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _WalletQuickActions extends StatelessWidget {
  const _WalletQuickActions({required this.onPay});

  final VoidCallback onPay;

  @override
  Widget build(BuildContext context) {
    return _WalletQuickActionCard(
      title: 'Pay',
      subtitle: 'Scan to pay quick & easy',
      onPressed: onPay,
    );
  }
}

class _WalletQuickActionCard extends StatelessWidget {
  const _WalletQuickActionCard({
    required this.title,
    required this.subtitle,
    required this.onPressed,
  });

  final String title;
  final String subtitle;
  final VoidCallback onPressed;

  @override
  Widget build(BuildContext context) {
    return LayoutBuilder(
      builder: (context, constraints) {
        final compact = constraints.maxWidth < 380;
        final cardHeight = (constraints.maxWidth / 3).clamp(148.0, 220.0);
        return Container(
          key: const ValueKey('student-wallet-pay-card'),
          height: cardHeight,
          decoration: BoxDecoration(
            borderRadius: BorderRadius.circular(compact ? 22 : 28),
            boxShadow: const [
              BoxShadow(
                color: Color(0x1F004D9E),
                blurRadius: 22,
                offset: Offset(0, 10),
              ),
            ],
          ),
          child: Material(
            color: Colors.white,
            borderRadius: BorderRadius.circular(compact ? 22 : 28),
            clipBehavior: Clip.antiAlias,
            child: InkWell(
              onTap: onPressed,
              child: Ink(
                decoration: BoxDecoration(
                  color: const Color(0xFFF7FAFF),
                  borderRadius: BorderRadius.circular(compact ? 22 : 28),
                  border: Border.all(color: const Color(0xFFCDE1FA)),
                ),
                child: Stack(
                  fit: StackFit.expand,
                  children: [
                    ImageFiltered(
                      imageFilter: ImageFilter.blur(sigmaX: 2.4, sigmaY: 2.4),
                      child: Transform.scale(
                        scale: 1.04,
                        child: Image.asset(
                          'assets/images/Pay Card Scan Waves.png',
                          key: const ValueKey('student-wallet-pay-background'),
                          fit: BoxFit.cover,
                          alignment: Alignment.center,
                          filterQuality: FilterQuality.high,
                        ),
                      ),
                    ),
                    const ColoredBox(color: Color(0x20FFFFFF)),
                    Padding(
                      padding: EdgeInsets.symmetric(
                        horizontal: compact ? 14 : 20,
                        vertical: compact ? 16 : 20,
                      ),
                      child: Row(
                        children: [
                          Container(
                            width: compact ? 66 : 80,
                            height: compact ? 66 : 80,
                            decoration: BoxDecoration(
                              color: Colors.white.withValues(alpha: 0.92),
                              borderRadius: BorderRadius.circular(
                                compact ? 18 : 22,
                              ),
                              boxShadow: const [
                                BoxShadow(
                                  color: Color(0x1A0754B5),
                                  blurRadius: 16,
                                  offset: Offset(0, 6),
                                ),
                              ],
                            ),
                            child: Icon(
                              Icons.qr_code_scanner_rounded,
                              color: const Color(0xFF0754B5),
                              size: compact ? 44 : 54,
                            ),
                          ),
                          SizedBox(width: compact ? 12 : 18),
                          Container(
                            width: 2,
                            height: compact ? 62 : 76,
                            color: const Color(0xFFBBD3F6),
                          ),
                          SizedBox(width: compact ? 12 : 18),
                          Expanded(
                            child: Column(
                              mainAxisSize: MainAxisSize.min,
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Text(
                                  title,
                                  maxLines: 1,
                                  overflow: TextOverflow.ellipsis,
                                  style: Theme.of(context)
                                      .textTheme
                                      .headlineSmall
                                      ?.copyWith(
                                        color: const Color(0xFF061542),
                                        fontSize: compact ? 25 : 30,
                                        fontWeight: FontWeight.w900,
                                        height: 1,
                                      ),
                                ),
                                const SizedBox(height: 8),
                                Text(
                                  subtitle,
                                  maxLines: 2,
                                  overflow: TextOverflow.ellipsis,
                                  style: Theme.of(context).textTheme.bodyMedium
                                      ?.copyWith(
                                        color: const Color(0xFF5F6688),
                                        fontSize: compact ? 13 : 16,
                                        fontWeight: FontWeight.w600,
                                        height: 1.2,
                                      ),
                                ),
                              ],
                            ),
                          ),
                          SizedBox(width: compact ? 8 : 14),
                          Container(
                            width: compact ? 44 : 56,
                            height: compact ? 44 : 56,
                            decoration: const BoxDecoration(
                              color: Color(0xFF0754B5),
                              shape: BoxShape.circle,
                            ),
                            child: Icon(
                              Icons.arrow_forward_rounded,
                              color: Colors.white,
                              size: compact ? 25 : 31,
                            ),
                          ),
                        ],
                      ),
                    ),
                  ],
                ),
              ),
            ),
          ),
        );
      },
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
    WalletReadModelState.missing =>
      'Wallet setup is incomplete. Please contact DigiCamp support.',
    WalletReadModelState.ready =>
      snapshot.data!.isFromCache
          ? 'Showing saved balance · reconnecting…'
          : null,
  };
}
