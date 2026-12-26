import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../../app/uniride_theme.dart';
import '../../services/connectivity_service.dart';
import '../../services/driver_wallet_startup_coordinator.dart';
import '../../services/pending_withdrawal_recovery_coordinator.dart';
import '../../services/wallet_read_model_service.dart';
import '../../services/wallet_withdrawal_service.dart';
import '../support/support_icon_button.dart';
import 'widgets/wallet_transactions_section.dart';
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

class _RiderWalletContentState extends State<RiderWalletContent>
    with WidgetsBindingObserver {
  WalletReadModelService? _walletReadModel;
  Stream<WalletBalanceReadModel>? _walletStream;
  Stream<List<WalletWithdrawalReadModel>>? _withdrawalStream;
  Stream<List<WalletTransactionReadModel>>? _transactionStream;
  DriverWalletStartupCoordinator? _startup;
  WalletWithdrawalService? _withdrawalService;
  ConnectivityService? _connectivity;
  PendingWithdrawalRecoveryCoordinator? _withdrawalRecovery;
  Object? _scheduledWithdrawalRevision;
  int _handledRecoveryOutcomeVersion = 0;
  bool _withdrawalLocked = false;
  bool _checkingWithdrawalStatus = false;
  bool _legacyRecoveryRequested = false;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    _startup = context.read<DriverWalletStartupCoordinator?>();
    final nextWithdrawalService = context.read<WalletWithdrawalService?>();
    final nextConnectivity = context.read<ConnectivityService?>();
    if (!identical(_withdrawalService, nextWithdrawalService) ||
        !identical(_connectivity, nextConnectivity)) {
      _withdrawalRecovery?.removeListener(_handleRecoveryChanged);
      _withdrawalRecovery?.dispose();
      _withdrawalService = nextWithdrawalService;
      _connectivity = nextConnectivity;
      _withdrawalRecovery = nextWithdrawalService == null
          ? null
          : (PendingWithdrawalRecoveryCoordinator(
              withdrawalService: nextWithdrawalService,
              connectivity: nextConnectivity,
            )..addListener(_handleRecoveryChanged));
      _withdrawalRecovery?.setForeground(_isAppForeground);
      _handledRecoveryOutcomeVersion = 0;
      _scheduledWithdrawalRevision = null;
      _legacyRecoveryRequested = false;
    }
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
    }
    if (_startup == null && !_legacyRecoveryRequested) {
      _legacyRecoveryRequested = true;
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted) _withdrawalRecovery?.requestRecovery();
      });
    }
  }

  bool get _isAppForeground {
    final lifecycleState = WidgetsBinding.instance.lifecycleState;
    return lifecycleState == null ||
        lifecycleState == AppLifecycleState.resumed;
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    _withdrawalRecovery?.setForeground(state == AppLifecycleState.resumed);
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _withdrawalRecovery?.removeListener(_handleRecoveryChanged);
    _withdrawalRecovery?.dispose();
    super.dispose();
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
                  balanceStatusMessage:
                      _withdrawalRecoveryStatusMessage ??
                      (_checkingWithdrawalStatus
                          ? 'Checking withdrawal status...'
                          : _walletStatusMessage(
                              snapshot,
                              wallet,
                              withdrawals,
                            )),
                  transactions: transactions,
                  onWithdraw:
                      !walletAvailable ||
                          _withdrawalLocked ||
                          (_withdrawalRecovery?.hasBlockingUncertainty ??
                              false) ||
                          hasActiveWithdrawal
                      ? null
                      : _handleWithdraw,
                  withdrawalBusy:
                      _withdrawalLocked ||
                      (_withdrawalRecovery?.isRecovering ?? false),
                  onViewMore: _openTransactionHistory,
                  onRetry: _canRetryWithdrawalRecovery
                      ? _withdrawalRecovery?.retryNow
                      : null,
                );
              },
            );
          },
        );
      },
    );
  }

  Widget _buildCoordinated(DriverWalletStartupState startup) {
    final balance = startup.balance?.value;
    final withdrawals = startup.withdrawalItems;
    final walletAvailable =
        balance?.state == WalletReadModelState.ready && balance?.exists == true;
    final hasActiveWithdrawal =
        balance?.activeWithdrawalId != null ||
        (balance?.pendingWithdrawalBalanceNaira ?? 0) > 0;
    final userId = startup.userId;
    final withdrawalRevision = startup.balance;
    if (startup.balanceServerConfirmed &&
        userId != null &&
        withdrawalRevision != null &&
        !identical(_scheduledWithdrawalRevision, withdrawalRevision)) {
      _scheduledWithdrawalRevision = withdrawalRevision;
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (!mounted) return;
        _withdrawalRecovery?.observeAuthoritativeSnapshot(
          userId: userId,
          revision: withdrawalRevision,
        );
      });
    }

    return _RiderWalletView(
      balanceKobo: walletAvailable ? balance!.availableBalanceKobo : null,
      balanceStatusMessage:
          _withdrawalRecoveryStatusMessage ??
          (_checkingWithdrawalStatus
              ? 'Checking withdrawal status...'
              : _coordinatedWalletStatus(startup, withdrawals)),
      transactions: startup.transactions,
      transactionsLoading:
          startup.activity == null && startup.activityError == null,
      transactionStatusMessage:
          startup.activity == null && startup.activityError != null
          ? startup.activityError
          : null,
      activityStatusMessage: _activityStatusMessage(startup),
      onRetryActivity: startup.activityError != null
          ? () =>
                context.read<DriverWalletStartupCoordinator>().refreshActivity()
          : null,
      onWithdraw:
          !walletAvailable ||
              !startup.balanceServerConfirmed ||
              (startup.balance?.hasPendingWrites ?? false) ||
              _withdrawalLocked ||
              (_withdrawalRecovery?.hasBlockingUncertainty ?? false) ||
              hasActiveWithdrawal
          ? null
          : _handleWithdraw,
      withdrawalBusy:
          _withdrawalLocked || (_withdrawalRecovery?.isRecovering ?? false),
      onViewMore: _openTransactionHistory,
      onRetry: _canRetryWithdrawalRecovery
          ? _withdrawalRecovery?.retryNow
          : startup.balanceError != null ||
                startup.paymentsError != null ||
                (startup.balance != null && !walletAvailable)
          ? () =>
                context.read<DriverWalletStartupCoordinator>().refreshPriority()
          : null,
    );
  }

  bool get _canRetryWithdrawalRecovery {
    final recovery = _withdrawalRecovery;
    return recovery != null &&
        !recovery.isRecovering &&
        recovery.hasBlockingUncertainty;
  }

  String? get _withdrawalRecoveryStatusMessage {
    final recovery = _withdrawalRecovery;
    if (recovery == null) return null;
    if (recovery.isRecovering) return 'Checking withdrawal status...';
    if (recovery.retryExhausted) {
      return 'Withdrawal status is still unavailable. Your request is protected; retry when connected.';
    }
    if (recovery.needsRetry) {
      return 'Waiting to recheck your pending withdrawal securely...';
    }
    if (recovery.lastError != null ||
        recovery.lastResult?.status == 'unknown') {
      return 'Unable to confirm the pending withdrawal. Your request is protected; retry before withdrawing again.';
    }
    return null;
  }

  void _handleRecoveryChanged() {
    if (!mounted) return;
    final recovery = _withdrawalRecovery;
    if (recovery == null) return;
    final hasNewOutcome =
        recovery.outcomeVersion != _handledRecoveryOutcomeVersion;
    if (hasNewOutcome) {
      _handledRecoveryOutcomeVersion = recovery.outcomeVersion;
    }
    setState(() {});
    final result = recovery.lastResult;
    if (hasNewOutcome && result != null && !result.shouldRetry) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted) _refreshWithdrawalHistory();
      });
    }
  }

  Future<void> _handleWithdraw() async {
    final recovery = _withdrawalRecovery;
    if (_withdrawalLocked || (recovery?.hasBlockingUncertainty ?? false)) {
      return;
    }
    recovery?.setSuspended(true);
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
        recovery?.requestRecovery();
      }
      if (outcome != WalletWithdrawalFlowOutcome.none) {
        await _refreshWithdrawalHistory();
      }
    } finally {
      recovery?.setSuspended(false);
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
    required this.onWithdraw,
    required this.withdrawalBusy,
    required this.onViewMore,
    this.transactionsLoading = false,
    this.transactionStatusMessage,
    this.activityStatusMessage,
    this.onRetryActivity,
    this.onRetry,
  });

  final int? balanceKobo;
  final String? balanceStatusMessage;
  final List<WalletTransactionReadModel> transactions;
  final VoidCallback? onWithdraw;
  final bool withdrawalBusy;
  final VoidCallback onViewMore;
  final bool transactionsLoading;
  final String? transactionStatusMessage;
  final String? activityStatusMessage;
  final VoidCallback? onRetryActivity;
  final VoidCallback? onRetry;

  @override
  Widget build(BuildContext context) {
    return Stack(
      fit: StackFit.expand,
      children: [
        const _RiderHomeBackground(),
        SafeArea(
          bottom: false,
          child: ListView(
            padding: const EdgeInsets.fromLTRB(24, 18, 24, 128),
            children: [
              const _RiderWalletHeader(),
              const SizedBox(height: 42),
              _RiderBalanceCard(
                balanceKobo: balanceKobo,
                statusMessage: balanceStatusMessage,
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
                statusMessage: activityStatusMessage,
                onRetry: onRetryActivity,
              ),
            ],
          ),
        ),
      ],
    );
  }
}

class _RiderHomeBackground extends StatelessWidget {
  const _RiderHomeBackground();

  @override
  Widget build(BuildContext context) {
    return const DecoratedBox(
      key: ValueKey('driver-home-background'),
      decoration: BoxDecoration(
        gradient: LinearGradient(
          begin: Alignment.topLeft,
          end: Alignment.bottomRight,
          colors: [Color(0xFFFFFFFF), Color(0xFFF5FAFF)],
        ),
      ),
      child: Stack(
        clipBehavior: Clip.none,
        children: [
          Positioned(
            width: 360,
            height: 360,
            right: -190,
            top: -175,
            child: DecoratedBox(
              decoration: BoxDecoration(
                color: Color(0x1A1AA8FF),
                shape: BoxShape.circle,
              ),
            ),
          ),
          Positioned(
            width: 420,
            height: 260,
            left: -180,
            bottom: -155,
            child: DecoratedBox(
              decoration: BoxDecoration(
                color: Color(0x141AA8FF),
                shape: BoxShape.circle,
              ),
            ),
          ),
        ],
      ),
    );
  }
}

class _RiderWalletHeader extends StatelessWidget {
  const _RiderWalletHeader();

  @override
  Widget build(BuildContext context) {
    return Row(
      key: const ValueKey('driver-home-brand-header'),
      children: [
        const SizedBox(width: 46),
        Expanded(
          child: Semantics(
            image: true,
            label: 'DigiCamp',
            child: ExcludeSemantics(
              child: Row(
                mainAxisAlignment: MainAxisAlignment.center,
                children: [
                  ClipRRect(
                    borderRadius: BorderRadius.circular(12),
                    child: Image.asset(
                      'assets/images/digicamp_logo.jpeg',
                      width: 58,
                      height: 58,
                      fit: BoxFit.cover,
                      filterQuality: FilterQuality.high,
                    ),
                  ),
                  const SizedBox(width: 10),
                  Flexible(
                    child: FittedBox(
                      fit: BoxFit.scaleDown,
                      child: Text(
                        'DigiCamp',
                        maxLines: 1,
                        style: Theme.of(context).textTheme.headlineMedium
                            ?.copyWith(
                              color: const Color(0xFF061A50),
                              fontWeight: FontWeight.w900,
                              fontStyle: FontStyle.italic,
                              letterSpacing: -0.8,
                            ),
                      ),
                    ),
                  ),
                ],
              ),
            ),
          ),
        ),
        const SupportIconButton(key: ValueKey('driver-home-support-button')),
      ],
    );
  }
}

class _RiderBalanceCard extends StatelessWidget {
  const _RiderBalanceCard({
    required this.balanceKobo,
    required this.statusMessage,
    required this.onWithdraw,
    required this.withdrawalBusy,
    this.onRetry,
  });

  final int? balanceKobo;
  final String? statusMessage;
  final VoidCallback? onWithdraw;
  final bool withdrawalBusy;
  final VoidCallback? onRetry;

  @override
  Widget build(BuildContext context) {
    return Container(
      key: const ValueKey('driver-wallet-balance-card'),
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
          _RiderWalletActionButton(
            label: 'Withdrawal',
            icon: Icons.file_download_outlined,
            onPressed: onWithdraw,
            busy: withdrawalBusy,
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
      key: const ValueKey('driver-wallet-withdrawal-button'),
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
                busy
                    ? const SizedBox.square(
                        dimension: 24,
                        child: Padding(
                          padding: EdgeInsets.all(3),
                          child: CircularProgressIndicator(
                            strokeWidth: 2,
                            color: Colors.black,
                          ),
                        ),
                      )
                    : Icon(icon, color: Colors.black, size: 28),
                const SizedBox(width: 10),
                Flexible(
                  child: FittedBox(
                    fit: BoxFit.scaleDown,
                    child: Text(
                      label,
                      maxLines: 1,
                      style: const TextStyle(
                        color: Colors.black,
                        fontSize: 20,
                        fontWeight: FontWeight.w600,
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
    WalletReadModelState.missing =>
      'Wallet setup is incomplete. Please contact DigiCamp support.',
    WalletReadModelState.ready => null,
  };
}

String? _coordinatedWalletStatus(
  DriverWalletStartupState startup,
  List<WalletWithdrawalReadModel> withdrawals,
) {
  final balanceSnapshot = startup.balance;
  if (balanceSnapshot == null) {
    return startup.balanceError ?? 'Loading wallet balance...';
  }
  final balance = balanceSnapshot.value;
  if (balance.state != WalletReadModelState.ready || !balance.exists) {
    return 'Wallet account is unavailable. Please try again.';
  }
  final latestWithdrawal = withdrawals.isEmpty ? null : withdrawals.first;
  if (_isReviewRequiredWithdrawal(latestWithdrawal)) {
    return 'Withdrawal needs review. Your funds are being checked by support.';
  }
  if (_isProcessingWithdrawal(latestWithdrawal) ||
      balance.activeWithdrawalId != null ||
      balance.pendingWithdrawalBalanceNaira > 0) {
    return _withdrawalProcessingMessage(
      latestWithdrawal,
      startedAt: balance.activeWithdrawalStartedAt,
    );
  }
  if (!startup.balanceServerConfirmed) {
    return startup.balanceError == null
        ? 'Updating wallet...'
        : 'Offline. Showing your last confirmed wallet.';
  }
  if (balanceSnapshot.hasPendingWrites) return 'Updating wallet...';
  return null;
}

String? _activityStatusMessage(DriverWalletStartupState startup) {
  if (startup.activityError != null) {
    return 'Wallet activity could not be refreshed.';
  }
  if (!startup.activityServerConfirmed) {
    return startup.activity == null
        ? 'Loading recent transactions...'
        : 'Showing previously loaded transactions.';
  }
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

String _withdrawalProcessingMessage(
  WalletWithdrawalReadModel? withdrawal, {
  DateTime? startedAt,
}) {
  final createdAt = withdrawal?.createdAt ?? startedAt;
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
