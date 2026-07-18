import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../../app/uniride_theme.dart';
import '../../services/wallet_read_model_service.dart';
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
  Stream<List<DriverWalletTransactionReadModel>>? _transactionStream;
  bool _withdrawalLocked = false;
  bool _checkingWithdrawalStatus = false;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final nextWalletReadModel = context.read<WalletReadModelService>();
    if (!identical(_walletReadModel, nextWalletReadModel)) {
      _walletReadModel = nextWalletReadModel;
      _walletStream = nextWalletReadModel.watchCurrentUserWallet();
      _withdrawalStream = nextWalletReadModel.watchRecentWithdrawals();
      _transactionStream = nextWalletReadModel
          .watchRecentDriverWalletTransactions();
    }
  }

  @override
  Widget build(BuildContext context) {
    return StreamBuilder<WalletBalanceReadModel>(
      stream: _walletStream,
      builder: (context, snapshot) {
        final wallet = snapshot.data;
        return StreamBuilder<List<WalletWithdrawalReadModel>>(
          stream: _withdrawalStream,
          builder: (context, withdrawalsSnapshot) {
            final withdrawals =
                withdrawalsSnapshot.data ?? const <WalletWithdrawalReadModel>[];
            return StreamBuilder<List<DriverWalletTransactionReadModel>>(
              stream: _transactionStream,
              builder: (context, transactionsSnapshot) {
                final transactions =
                    transactionsSnapshot.data ??
                    const <DriverWalletTransactionReadModel>[];
                return _RiderWalletView(
                  balanceKobo: wallet?.availableBalanceKobo ?? 0,
                  balanceStatusMessage: _checkingWithdrawalStatus
                      ? 'Checking withdrawal status...'
                      : _walletStatusMessage(snapshot, wallet, withdrawals),
                  transactions: transactions,
                  onHelp: () {},
                  onTopUp: () => startWalletDepositFlow(context),
                  onWithdraw: _withdrawalLocked ? null : _handleWithdraw,
                  withdrawalBusy: _withdrawalLocked,
                  onViewMore: () {},
                );
              },
            );
          },
        );
      },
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
    setState(() {
      _walletStream = walletReadModel.watchCurrentUserWallet();
      _withdrawalStream = walletReadModel.watchRecentWithdrawals();
      _transactionStream = walletReadModel
          .watchRecentDriverWalletTransactions();
    });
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
  });

  final int balanceKobo;
  final String? balanceStatusMessage;
  final List<DriverWalletTransactionReadModel> transactions;
  final VoidCallback onHelp;
  final VoidCallback onTopUp;
  final VoidCallback? onWithdraw;
  final bool withdrawalBusy;
  final VoidCallback onViewMore;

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
          ),
          const SizedBox(height: 36),
          _RiderTransactionsCard(
            transactions: transactions,
            onViewMore: onViewMore,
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
  });

  final int balanceKobo;
  final String? statusMessage;
  final VoidCallback onTopUp;
  final VoidCallback? onWithdraw;
  final bool withdrawalBusy;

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
              /* Expanded(
                child: _RiderWalletActionButton(
                  label: 'Withdrawal',
                  icon: Icons.keyboard_arrow_down_rounded,
                  onPressed: onWithdraw,
                  busy: withdrawalBusy,
                ),
              ),*/
            ],
          ),
        ],
      ),
    );
  }
}

class _RiderWalletAmount extends StatelessWidget {
  const _RiderWalletAmount({required this.amountKobo});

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

class _RiderTransactionsCard extends StatelessWidget {
  const _RiderTransactionsCard({
    required this.transactions,
    required this.onViewMore,
  });

  final List<DriverWalletTransactionReadModel> transactions;
  final VoidCallback onViewMore;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.fromLTRB(22, 21, 22, 22),
      decoration: BoxDecoration(
        color: Colors.white,
        borderRadius: BorderRadius.circular(25),
        border: Border.all(color: const Color(0xFFDADADA)),
        boxShadow: [
          BoxShadow(
            color: Colors.black.withValues(alpha: 0.03),
            blurRadius: 12,
            offset: const Offset(0, 4),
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
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: Theme.of(context).textTheme.headlineSmall?.copyWith(
                    color: Colors.black,
                    fontSize: 22,
                    fontWeight: FontWeight.w500,
                  ),
                ),
              ),
              TextButton(
                onPressed: onViewMore,
                style: TextButton.styleFrom(
                  foregroundColor: const Color(0xFF0A315D),
                  padding: const EdgeInsets.symmetric(horizontal: 6),
                  textStyle: const TextStyle(
                    fontSize: 22,
                    fontWeight: FontWeight.w500,
                  ),
                ),
                child: const Text('View More'),
              ),
            ],
          ),
          const SizedBox(height: 22),
          if (transactions.isEmpty)
            Padding(
              padding: const EdgeInsets.symmetric(vertical: 18),
              child: Text(
                'No wallet transactions yet.',
                style: Theme.of(context).textTheme.bodyLarge?.copyWith(
                  color: const Color(0xFF555A60),
                  fontWeight: FontWeight.w500,
                ),
              ),
            )
          else
            for (var index = 0; index < transactions.length; index += 1) ...[
              _RiderTransactionTile(transaction: transactions[index]),
              if (index < transactions.length - 1)
                const Padding(
                  padding: EdgeInsets.only(left: 78),
                  child: Divider(height: 1, color: Color(0xFFDADADA)),
                ),
            ],
        ],
      ),
    );
  }
}

class _RiderTransactionTile extends StatelessWidget {
  const _RiderTransactionTile({required this.transaction});

  final DriverWalletTransactionReadModel transaction;

  @override
  Widget build(BuildContext context) {
    final amountColor = switch (transaction.direction) {
      DriverWalletTransactionDirection.credit => const Color(0xFF128A24),
      DriverWalletTransactionDirection.debit => const Color(0xFFC51616),
    };

    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 18),
      child: Row(
        children: [
          _RiderTransactionIcon(kind: _iconForTransaction(transaction)),
          const SizedBox(width: 20),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  _titleForTransaction(transaction),
                  maxLines: 2,
                  overflow: TextOverflow.ellipsis,
                  style: Theme.of(context).textTheme.headlineSmall?.copyWith(
                    color: Colors.black,
                    fontSize: 21,
                    fontWeight: FontWeight.w600,
                    height: 1.1,
                  ),
                ),
                const SizedBox(height: 8),
                Text(
                  _subtitleForTransaction(context, transaction),
                  maxLines: 2,
                  overflow: TextOverflow.ellipsis,
                  style: Theme.of(context).textTheme.titleLarge?.copyWith(
                    color: const Color(0xFF555A60),
                    fontSize: 17,
                    fontWeight: FontWeight.w400,
                  ),
                ),
              ],
            ),
          ),
          const SizedBox(width: 12),
          Text(
            '${transaction.direction == DriverWalletTransactionDirection.credit ? '+' : '-'}\u20A6${_formatPlainAmount(transaction.amountKobo ~/ 100)}',
            style: Theme.of(context).textTheme.headlineSmall?.copyWith(
              color: amountColor,
              fontSize: 24,
              fontWeight: FontWeight.w500,
            ),
          ),
        ],
      ),
    );
  }
}

class _RiderTransactionIcon extends StatelessWidget {
  const _RiderTransactionIcon({required this.kind});

  final _RiderWalletTransactionIcon kind;

  @override
  Widget build(BuildContext context) {
    return Container(
      width: 58,
      height: 58,
      decoration: const BoxDecoration(
        color: Color(0xFFFEFEFE),
        shape: BoxShape.circle,
      ),
      child: Center(
        child: switch (kind) {
          _RiderWalletTransactionIcon.deposit => const Icon(
            Icons.file_download_outlined,
            color: Color(0xFF0A315D),
            size: 32,
          ),
          _RiderWalletTransactionIcon.withdrawal => const Icon(
            Icons.file_upload_outlined,
            color: Color(0xFF0A315D),
            size: 32,
          ),
          _RiderWalletTransactionIcon.ridePayment => const _RidePaymentIcon(),
        },
      ),
    );
  }
}

class _RidePaymentIcon extends StatelessWidget {
  const _RidePaymentIcon();

  @override
  Widget build(BuildContext context) {
    return Stack(
      alignment: Alignment.center,
      children: [
        const Icon(
          Icons.directions_car_outlined,
          color: Color(0xFF0A315D),
          size: 38,
        ),
        Positioned(
          right: 9,
          bottom: 10,
          child: Container(
            width: 20,
            height: 20,
            decoration: BoxDecoration(
              color: Colors.white,
              shape: BoxShape.circle,
              border: Border.all(color: const Color(0xFF0A315D), width: 2),
            ),
            child: const Icon(
              Icons.check_rounded,
              color: Color(0xFF0A315D),
              size: 14,
            ),
          ),
        ),
      ],
    );
  }
}

enum _RiderWalletTransactionIcon { deposit, withdrawal, ridePayment }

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

String _titleForTransaction(DriverWalletTransactionReadModel transaction) {
  return switch (transaction.type) {
    DriverWalletTransactionType.paymentReceived =>
      transaction.payerName == null || transaction.payerName!.isEmpty
          ? 'Payment received'
          : 'Payment from ${transaction.payerName}',
    DriverWalletTransactionType.withdrawal =>
      'Withdrawal ${transaction.status ?? 'Processing'}',
  };
}

String _subtitleForTransaction(
  BuildContext context,
  DriverWalletTransactionReadModel transaction,
) {
  final timeLabel = _formatTransactionTime(context, transaction.createdAt);
  return switch (transaction.type) {
    DriverWalletTransactionType.paymentReceived => _paymentReceivedSubtitle(
      transaction,
      timeLabel,
    ),
    DriverWalletTransactionType.withdrawal => _joinTransactionDetails([
      if (transaction.bankName != null && transaction.bankName!.isNotEmpty)
        '${transaction.bankName} - ****${transaction.accountNumberLast4 ?? ''}'
      else
        'Driver withdrawal',
      if (timeLabel != null) timeLabel,
    ]),
  };
}

String _paymentReceivedSubtitle(
  DriverWalletTransactionReadModel transaction,
  String? timeLabel,
) {
  final paidAmount = transaction.paidAmountNaira;
  final paidLabel = paidAmount == null || paidAmount <= 0
      ? 'From student wallet'
      : 'Paid \u20A6${_formatPlainAmount(paidAmount)}';
  return timeLabel == null ? paidLabel : '$paidLabel at $timeLabel';
}

String? _formatTransactionTime(BuildContext context, DateTime? dateTime) {
  if (dateTime == null) return null;
  final localDateTime = dateTime.toLocal();
  final time = TimeOfDay.fromDateTime(localDateTime).format(context);
  final month = _monthAbbreviation(localDateTime.month);
  final day = localDateTime.day.toString().padLeft(2, '0');
  return '$month $day, $time';
}

String _joinTransactionDetails(List<String> values) {
  final normalized = values.where((value) => value.trim().isNotEmpty).toList();
  return normalized.join(' | ');
}

_RiderWalletTransactionIcon _iconForTransaction(
  DriverWalletTransactionReadModel transaction,
) {
  return switch (transaction.type) {
    DriverWalletTransactionType.paymentReceived =>
      _RiderWalletTransactionIcon.ridePayment,
    DriverWalletTransactionType.withdrawal =>
      _RiderWalletTransactionIcon.withdrawal,
  };
}

String _monthAbbreviation(int month) {
  return switch (month) {
    1 => 'Jan',
    2 => 'Feb',
    3 => 'Mar',
    4 => 'Apr',
    5 => 'May',
    6 => 'Jun',
    7 => 'Jul',
    8 => 'Aug',
    9 => 'Sep',
    10 => 'Oct',
    11 => 'Nov',
    12 => 'Dec',
    _ => '---',
  };
}

String? _walletStatusMessage(
  AsyncSnapshot<WalletBalanceReadModel> snapshot,
  WalletBalanceReadModel? wallet,
  List<WalletWithdrawalReadModel> withdrawals,
) {
  if (snapshot.hasError) return 'Unable to load wallet balance.';
  if (!snapshot.hasData) return 'Loading wallet balance...';
  final latestWithdrawal = withdrawals.isEmpty ? null : withdrawals.first;
  if (_isReviewRequiredWithdrawal(latestWithdrawal)) {
    return 'Withdrawal needs review. Your funds are being checked by support.';
  }
  if (_isProcessingWithdrawal(latestWithdrawal)) {
    return 'Withdrawal processing. Most bank transfers complete shortly.';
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

bool _isReviewRequiredWithdrawal(WalletWithdrawalReadModel? withdrawal) {
  final status = withdrawal?.status;
  return status == 'review_required' || status == 'dispatch_failed';
}

bool _isProcessingWithdrawal(WalletWithdrawalReadModel? withdrawal) {
  final status = withdrawal?.status;
  return status == 'processing';
}
