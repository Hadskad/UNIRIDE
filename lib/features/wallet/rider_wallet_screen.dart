import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../../app/uniride_theme.dart';
import '../../services/driver_wallet_startup_coordinator.dart';
import '../../services/wallet_read_model_service.dart';
import '../../services/wallet_withdrawal_service.dart';
import 'widgets/wallet_transactions_section.dart';
import 'wallet_deposit_flow.dart';
import 'wallet_withdrawal_flow.dart';

class RiderWalletScreen extends StatelessWidget {
  const RiderWalletScreen({super.key});

  @override
  Widget build(BuildContext context) {
    return const Scaffold(
      backgroundColor: Colors.white,
      body: RiderWalletContent(),
    );
  }
}

class RiderWalletContent extends StatefulWidget {
  const RiderWalletContent({super.key});

  @override
  State<RiderWalletContent> createState() => _RiderWalletContentState();
}

class _RiderWalletContentState extends State<RiderWalletContent> {
  WalletReadModelService? _walletReadModel;
  Stream<WalletBalanceReadModel>? _walletStream;
  Stream<List<WalletWithdrawalReadModel>>? _withdrawalStream;
  Stream<List<WalletTransactionReadModel>>? _transactionStream;
  DriverWalletStartupCoordinator? _startup;
  bool _withdrawalLocked = false;
  bool _checkingWithdrawalStatus = false;
  bool _withdrawalRecoveryStarted = false;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    _startup = context.read<DriverWalletStartupCoordinator?>();
    final nextWalletReadModel = context.read<WalletReadModelService>();
    if (!identical(_walletReadModel, nextWalletReadModel)) {
      _walletReadModel = nextWalletReadModel;
      if (_startup == null) {
        _walletStream = nextWalletReadModel.watchCurrentUserWallet();
        _withdrawalStream = nextWalletReadModel.watchRecentWithdrawals();
        _transactionStream = nextWalletReadModel.watchRecentWalletTransactions(
          audience: WalletTransactionAudience.driver,
        );
      }
      if (_startup == null && !_withdrawalRecoveryStarted) {
        _withdrawalRecoveryStarted = true;
        WidgetsBinding.instance.addPostFrameCallback((_) {
          if (mounted) _recoverPendingWithdrawal();
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final startup = context.watch<DriverWalletStartupCoordinator?>();
    if (startup != null) return _buildCoordinated(startup.state);

    return StreamBuilder<WalletBalanceReadModel>(
      stream: _walletStream,
      builder: (context, snapshot) {
        final wallet = snapshot.data;
        final walletAvailable =
            wallet?.state == WalletReadModelState.ready &&
            wallet?.exists == true;
        return StreamBuilder<List<WalletWithdrawalReadModel>>(
          stream: _withdrawalStream,
          builder: (context, withdrawalsSnapshot) {
            final withdrawals =
                withdrawalsSnapshot.data ?? const <WalletWithdrawalReadModel>[];
            final hasActiveWithdrawal = withdrawals.any(
              (withdrawal) => !_isTerminalWithdrawal(withdrawal),
            );
            return StreamBuilder<List<WalletTransactionReadModel>>(
              stream: _transactionStream,
              builder: (context, transactionsSnapshot) {
                final transactions =
                    transactionsSnapshot.data ??
                    const <WalletTransactionReadModel>[];
                return _RiderWalletView(
                  balanceKobo: walletAvailable
                      ? wallet!.availableBalanceKobo
                      : null,
                  balanceStatusMessage: _checkingWithdrawalStatus
                      ? 'Checking withdrawal status...'
                      : _walletStatusMessage(snapshot, wallet, withdrawals),
                  transactions: transactions,
                  onHelp: () {},
                  onTopUp: () => startWalletDepositFlow(context),
                  onWithdraw:
                      !walletAvailable ||
                          _withdrawalLocked ||
                          hasActiveWithdrawal
                      ? null
                      : _handleWithdraw,
                  withdrawalBusy: _withdrawalLocked,
                  onViewMore: _openTransactionHistory,
                );
              },
            );
          },
        );
      },
    );
  }

  Widget _buildCoordinated(DriverWalletStartupState startup) {
    final surface = startup.surface;
    final withdrawals =
        surface?.withdrawals ?? const <WalletWithdrawalReadModel>[];
    final walletAvailable =
        surface?.balance.state == WalletReadModelState.ready &&
        surface?.balance.exists == true;
    final hasActiveWithdrawal = withdrawals.any(
      (withdrawal) => !_isTerminalWithdrawal(withdrawal),
    );
    if (startup.prioritySettled && !_withdrawalRecoveryStarted) {
      _withdrawalRecoveryStarted = true;
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted) _recoverPendingWithdrawal();
      });
    }

    return _RiderWalletView(
      balanceKobo: walletAvailable
          ? surface!.balance.availableBalanceKobo
          : null,
      balanceStatusMessage: _checkingWithdrawalStatus
          ? 'Checking withdrawal status...'
          : _coordinatedWalletStatus(startup, withdrawals),
      transactions:
          surface?.transactions ?? const <WalletTransactionReadModel>[],
      transactionsLoading: surface == null && startup.walletError == null,
      transactionStatusMessage: surface == null && startup.walletError != null
          ? startup.walletError
          : null,
      onHelp: () {},
      onTopUp: () => startWalletDepositFlow(context),
      onWithdraw:
          !walletAvailable ||
              !startup.walletServerConfirmed ||
              (surface?.hasPendingWrites ?? false) ||
              _withdrawalLocked ||
              hasActiveWithdrawal
          ? null
          : _handleWithdraw,
      withdrawalBusy: _withdrawalLocked,
      onViewMore: _openTransactionHistory,
      onRetry:
          startup.walletError != null || (surface != null && !walletAvailable)
          ? () => context.read<DriverWalletStartupCoordinator>().refreshWallet()
          : null,
    );
  }

  Future<void> _handleWithdraw() async {
    if (_withdrawalLocked) return;
    setState(() {
      _withdrawalLocked = true;
      _checkingWithdrawalStatus = false;
    });

    var outcome = WalletWithdrawalFlowOutcome.none;
    try {
      outcome = await startWalletWithdrawalFlow(context);
      if (!mounted) return;
      if (outcome == WalletWithdrawalFlowOutcome.checkingStatus) {
        setState(() => _checkingWithdrawalStatus = true);
      }
      if (outcome != WalletWithdrawalFlowOutcome.none) {
        await _refreshWithdrawalHistory();
      }
    } finally {
      if (mounted) {
        setState(() {
          _withdrawalLocked = false;
          _checkingWithdrawalStatus = false;
        });
      }
    }
  }

  Future<void> _recoverPendingWithdrawal() async {
    if (_withdrawalLocked) return;
    setState(() {
      _withdrawalLocked = true;
      _checkingWithdrawalStatus = true;
    });
    try {
      final result = await context
          .read<WalletWithdrawalService>()
          .recoverPendingWithdrawal();
      if (result != null && mounted) await _refreshWithdrawalHistory();
    } on WalletWithdrawalException catch (error) {
      if (!mounted) return;
      ScaffoldMessenger.of(
        context,
      ).showSnackBar(SnackBar(content: Text(error.message)));
    } catch (_) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          content: Text('Unable to recover the pending withdrawal.'),
        ),
      );
    } finally {
      if (mounted) {
        setState(() {
          _withdrawalLocked = false;
          _checkingWithdrawalStatus = false;
        });
      }
    }
  }

  Future<void> _refreshWithdrawalHistory() async {
    final walletReadModel = _walletReadModel;
    if (walletReadModel == null) return;
    try {
      await walletReadModel.fetchRecentWithdrawalsOnce();
    } catch (_) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Unable to refresh withdrawal history.')),
      );
    }
    if (!mounted) return;
    if (_startup != null) return;
    setState(() {
      _walletStream = walletReadModel.watchCurrentUserWallet();
      _withdrawalStream = walletReadModel.watchRecentWithdrawals();
      _transactionStream = walletReadModel.watchRecentWalletTransactions(
        audience: WalletTransactionAudience.driver,
      );
    });
  }

  void _openTransactionHistory() {
    Navigator.of(context).push(
      MaterialPageRoute(
        builder: (_) => const WalletTransactionHistoryScreen(
          audience: WalletTransactionAudience.driver,
        ),
      ),
    );
  }
}

class _RiderWalletView extends StatelessWidget {
  const _RiderWalletView({
    required this.balanceKobo,
    required this.balanceStatusMessage,
    required this.transactions,
    required this.onHelp,
    required this.onTopUp,
    required this.onWithdraw,
    required this.withdrawalBusy,
    required this.onViewMore,
    this.transactionsLoading = false,
    this.transactionStatusMessage,
    this.onRetry,
  });

  final int? balanceKobo;
  final String? balanceStatusMessage;
  final List<WalletTransactionReadModel> transactions;
  final VoidCallback onHelp;
  final VoidCallback onTopUp;
  final VoidCallback? onWithdraw;
  final bool withdrawalBusy;
  final VoidCallback onViewMore;
  final bool transactionsLoading;
  final String? transactionStatusMessage;
  final VoidCallback? onRetry;

  @override
  Widget build(BuildContext context) {
    return SafeArea(
      bottom: false,
      child: ListView(
        padding: const EdgeInsets.fromLTRB(24, 18, 24, 128),
        children: [
          _RiderWalletHeader(onHelp: onHelp),
          const SizedBox(height: 42),
          _RiderBalanceCard(
            balanceKobo: balanceKobo,
            statusMessage: balanceStatusMessage,
            onTopUp: onTopUp,
            onWithdraw: onWithdraw,
            withdrawalBusy: withdrawalBusy,
            onRetry: onRetry,
          ),
          const SizedBox(height: 36),
          WalletTransactionsSection(
            transactions: transactions,
            onViewMore: onViewMore,
            isLoading: transactionsLoading,
            emptyMessage:
                transactionStatusMessage ?? 'No wallet transactions yet.',
          ),
        ],
      ),
    );
  }
}

class _RiderWalletHeader extends StatelessWidget {
  const _RiderWalletHeader({required this.onHelp});

  final VoidCallback onHelp;

  @override
  Widget build(BuildContext context) {
    return Row(
      crossAxisAlignment: CrossAxisAlignment.center,
      children: [
        Expanded(
          child: Text(
            'My Wallet',
            style: Theme.of(context).textTheme.headlineSmall?.copyWith(
              color: Colors.black,
              fontWeight: FontWeight.w900,
              fontSize: 32,
              height: 1,
            ),
          ),
        ),
      ],
    );
  }
}

class _RiderBalanceCard extends StatelessWidget {
  const _RiderBalanceCard({
    required this.balanceKobo,
    required this.statusMessage,
    required this.onTopUp,
    required this.onWithdraw,
    required this.withdrawalBusy,
    this.onRetry,
  });

  final int? balanceKobo;
  final String? statusMessage;
  final VoidCallback onTopUp;
  final VoidCallback? onWithdraw;
  final bool withdrawalBusy;
  final VoidCallback? onRetry;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.fromLTRB(24, 24, 24, 15),
      decoration: BoxDecoration(
        color: UnirideTheme.splashBlueTop,
        borderRadius: BorderRadius.circular(25),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(
            'Available Balance',
            style: Theme.of(context).textTheme.headlineSmall?.copyWith(
              color: Colors.white,
              fontSize: 21,
              fontWeight: FontWeight.w500,
            ),
          ),
          const SizedBox(height: 22),
          Row(
            children: [
              Expanded(child: _RiderWalletAmount(amountKobo: balanceKobo)),
              const SizedBox(width: 18),
            ],
          ),
          if (statusMessage != null) ...[
            const SizedBox(height: 12),
            Text(
              statusMessage!,
              style: Theme.of(context).textTheme.bodyLarge?.copyWith(
                color: Colors.white.withValues(alpha: 0.82),
                fontWeight: FontWeight.w500,
              ),
            ),
          ],
          if (onRetry != null) ...[
            const SizedBox(height: 8),
            Align(
              alignment: Alignment.centerLeft,
              child: TextButton(
                onPressed: onRetry,
                style: TextButton.styleFrom(foregroundColor: Colors.white),
                child: const Text('Retry'),
              ),
            ),
          ],
          const SizedBox(height: 34),
          Row(
            children: [
              Expanded(
                child: _RiderWalletActionButton(
                  label: 'Top Up',
                  icon: Icons.add_rounded,
                  onPressed: onTopUp,
                ),
              ),
              const SizedBox(width: 14),
              Expanded(
                child: _RiderWalletActionButton(
                  label: 'Withdrawal',
                  icon: Icons.keyboard_arrow_down_rounded,
                  onPressed: onWithdraw,
                  busy: withdrawalBusy,
                ),
              ),
            ],
          ),
        ],
      ),
    );
  }
}

class _RiderWalletAmount extends StatelessWidget {
  const _RiderWalletAmount({required this.amountKobo});

  final int? amountKobo;

  @override
  Widget build(BuildContext context) {
    final resolvedAmount = amountKobo;
    if (resolvedAmount == null) {
      return Align(
        alignment: Alignment.centerLeft,
        child: Container(
          key: const ValueKey('driver-wallet-balance-placeholder'),
          width: 180,
          height: 48,
          decoration: BoxDecoration(
            color: Colors.white.withValues(alpha: 0.22),
            borderRadius: BorderRadius.circular(6),
          ),
        ),
      );
    }
    final naira = resolvedAmount ~/ 100;
    final kobo = resolvedAmount.abs() % 100;
    final wholeAmount = _formatPlainAmount(naira);
    final decimalAmount = kobo.toString().padLeft(2, '0');

    return FittedBox(
      fit: BoxFit.scaleDown,
      alignment: Alignment.centerLeft,
      child: RichText(
        maxLines: 1,
        text: TextSpan(
          style: Theme.of(context).textTheme.displayLarge?.copyWith(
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

class _RiderWalletActionButton extends StatelessWidget {
  const _RiderWalletActionButton({
    required this.label,
    required this.icon,
    required this.onPressed,
    this.busy = false,
  });

  final String label;
  final IconData icon;
  final VoidCallback? onPressed;
  final bool busy;

  @override
  Widget build(BuildContext context) {
    return SizedBox(
      height: 56,
      child: Material(
        color: UnirideTheme.splashGold,
        borderRadius: BorderRadius.circular(16),
        child: InkWell(
          borderRadius: BorderRadius.circular(16),
          onTap: onPressed,
          child: Padding(
            padding: const EdgeInsets.symmetric(horizontal: 13),
            child: Row(
              mainAxisAlignment: MainAxisAlignment.center,
              children: [
                Container(
                  width: 22,
                  height: 22,
                  decoration: BoxDecoration(
                    color: const Color(0xFFC49A2C),
                    borderRadius: BorderRadius.circular(6),
                  ),
                  child: busy
                      ? const Padding(
                          padding: EdgeInsets.all(4),
                          child: CircularProgressIndicator(
                            strokeWidth: 2,
                            color: Colors.black,
                          ),
                        )
                      : Icon(icon, color: Colors.black, size: 18),
                ),
                const SizedBox(width: 10),
                Flexible(
                  child: FittedBox(
                    fit: BoxFit.scaleDown,
                    child: Text(
                      label,
                      maxLines: 1,
                      style: const TextStyle(
                        color: Colors.black,
                        fontSize: 22,
                        fontWeight: FontWeight.w500,
                      ),
                    ),
                  ),
                ),
              ],
            ),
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

String? _walletStatusMessage(
  AsyncSnapshot<WalletBalanceReadModel> snapshot,
  WalletBalanceReadModel? wallet,
  List<WalletWithdrawalReadModel> withdrawals,
) {
  if (snapshot.hasError) return 'Unable to load wallet balance.';
  if (!snapshot.hasData) return 'Loading wallet balance...';
  if (wallet?.state == WalletReadModelState.ready && wallet?.exists != true) {
    return 'Wallet account is unavailable. Please try again.';
  }
  final latestWithdrawal = withdrawals.isEmpty ? null : withdrawals.first;
  if (_isReviewRequiredWithdrawal(latestWithdrawal)) {
    return 'Withdrawal needs review. Your funds are being checked by support.';
  }
  if (_isProcessingWithdrawal(latestWithdrawal)) {
    return _withdrawalProcessingMessage(latestWithdrawal);
  }
  if ((wallet?.pendingWithdrawalBalanceNaira ?? 0) > 0) {
    return 'Withdrawal processing. Most bank transfers complete shortly.';
  }

  return switch (snapshot.data!.state) {
    WalletReadModelState.unavailable => 'Unable to load wallet balance.',
    WalletReadModelState.signedOut => 'Sign in to view wallet balance.',
    WalletReadModelState.ready => null,
  };
}

String? _coordinatedWalletStatus(
  DriverWalletStartupState startup,
  List<WalletWithdrawalReadModel> withdrawals,
) {
  final surface = startup.surface;
  if (surface == null) {
    return startup.walletError ?? 'Loading wallet balance...';
  }
  if (surface.balance.state != WalletReadModelState.ready ||
      !surface.balance.exists) {
    return 'Wallet account is unavailable. Please try again.';
  }
  final latestWithdrawal = withdrawals.isEmpty ? null : withdrawals.first;
  if (_isReviewRequiredWithdrawal(latestWithdrawal)) {
    return 'Withdrawal needs review. Your funds are being checked by support.';
  }
  if (_isProcessingWithdrawal(latestWithdrawal) ||
      surface.balance.pendingWithdrawalBalanceNaira > 0) {
    return _withdrawalProcessingMessage(latestWithdrawal);
  }
  if (!startup.walletServerConfirmed) {
    return startup.walletError == null
        ? 'Updating wallet...'
        : 'Offline. Showing your last confirmed wallet.';
  }
  if (surface.hasPendingWrites) return 'Updating wallet...';
  return null;
}

bool _isReviewRequiredWithdrawal(WalletWithdrawalReadModel? withdrawal) {
  final status = withdrawal?.status;
  return status == 'review_required' || status == 'dispatch_failed';
}

bool _isProcessingWithdrawal(WalletWithdrawalReadModel? withdrawal) {
  final status = withdrawal?.status;
  return status == 'processing';
}

String _withdrawalProcessingMessage(WalletWithdrawalReadModel? withdrawal) {
  final createdAt = withdrawal?.createdAt;
  if (createdAt != null &&
      DateTime.now().difference(createdAt).inMinutes >= 2) {
    return 'This is taking longer than usual. Your withdrawal is still processing; you do not need to submit another request.';
  }
  return 'Withdrawal processing. Most bank transfers complete shortly.';
}

bool _isTerminalWithdrawal(WalletWithdrawalReadModel withdrawal) {
  return switch (withdrawal.status) {
    'successful' || 'failed' || 'reversed' => true,
    _ => false,
  };
}
