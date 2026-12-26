import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:provider/provider.dart';

import '../../services/connectivity_service.dart';
import '../../services/wallet_funding_service.dart';
import '../../services/wallet_read_model_service.dart';
import 'wallet_deposit_flow.dart';

const int kMinNativeFundingNaira = 110;
const int kMaxNativeFundingNaira = 20000;
const String _fundingAccountName = 'NeuraX Tech';
const Color _fundingNavy = Color(0xFF071B45);
const Color _fundingBlue = Color(0xFF0878E8);
const Color _fundingMuted = Color(0xFF6D7D9F);
const Color _fundingOutline = Color(0xFFB7CAE9);
const Color _fundingSurface = Color(0xFFFAFCFF);

Duration _boundedRetryAfter(Duration value) =>
    Duration(milliseconds: value.inMilliseconds.clamp(1000, 60000));

Duration _transientRetryDelay({required int attempt, required String seed}) {
  final normalizedAttempt = attempt.clamp(1, 7);
  final exponentialMs = (2000 * (1 << (normalizedAttempt - 1))).clamp(
    2000,
    60000,
  );
  var hash = 17;
  for (final codeUnit in seed.codeUnits) {
    hash = 0x7fffffff & (hash * 31 + codeUnit);
  }
  hash = 0x7fffffff & (hash + normalizedAttempt * 1103515245);
  final jitter = 0.8 + (hash / 0x7fffffff) * 0.4;
  return Duration(
    milliseconds: (exponentialMs * jitter).round().clamp(2000, 60000),
  );
}

Future<void> startWalletFundingFlow(
  BuildContext context, {
  WalletFundingService? service,
  WalletReadModelService? walletReadModel,
}) {
  final resolvedReadModel =
      walletReadModel ?? context.read<WalletReadModelService>();
  return Navigator.of(context).push<void>(
    MaterialPageRoute(
      builder: (_) => WalletFundingScreen(
        service: service,
        walletReadModel: resolvedReadModel,
      ),
      fullscreenDialog: true,
    ),
  );
}

class WalletFundingScreen extends StatefulWidget {
  const WalletFundingScreen({super.key, this.service, this.walletReadModel});

  final WalletFundingService? service;
  final WalletReadModelService? walletReadModel;

  @override
  State<WalletFundingScreen> createState() => _WalletFundingScreenState();
}

class _WalletFundingScreenState extends State<WalletFundingScreen>
    with WidgetsBindingObserver {
  final _amountController = TextEditingController();
  final _amountFormKey = GlobalKey<FormState>();
  final _contentScrollController = ScrollController();
  WalletFundingService? _service;
  WalletReadModelService? _walletReadModel;
  ConnectivityService? _connectivity;
  FundingIntent? _intent;
  Timer? _refreshTimer;
  Timer? _manualCheckCooldownTimer;
  StreamSubscription<List<WalletTransactionReadModel>>? _activitySubscription;
  bool _busy = false;
  bool _initialRecoveryComplete = false;
  bool _verificationRequested = false;
  String? _error;
  DateTime? _lastCheckedAt;
  int _pollAttempt = 0;
  int _consecutiveRefreshFailures = 0;
  int _manualCheckCooldownSeconds = 0;
  bool _matchingActivityRefreshPending = false;
  bool _lastKnownOnline = true;
  String? _contactEmail;
  bool _contactEmailDecisionMade = false;
  bool _contactEmailPromptOpen = false;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final connectivity = context.read<ConnectivityService>();
    if (!identical(connectivity, _connectivity)) {
      _connectivity?.removeListener(_handleConnectivityChanged);
      _connectivity = connectivity;
      _lastKnownOnline = connectivity.isOnline;
      connectivity.addListener(_handleConnectivityChanged);
    }
    final service = widget.service ?? context.read<WalletFundingService>();
    if (!identical(service, _service)) {
      _service = service;
      unawaited(_recover());
    }
    final walletReadModel = widget.walletReadModel;
    if (walletReadModel != null &&
        !identical(walletReadModel, _walletReadModel)) {
      _walletReadModel = walletReadModel;
      unawaited(_activitySubscription?.cancel());
      _activitySubscription = walletReadModel
          .watchRecentWalletTransactions(
            audience: WalletTransactionAudience.student,
            limit: 20,
          )
          .listen(_handleWalletActivity);
    }
  }

  void _handleWalletActivity(List<WalletTransactionReadModel> transactions) {
    final intent = _intent;
    if (!mounted || intent == null || intent.isTerminal) return;
    final matchingCredit = transactions.any(
      (transaction) =>
          transaction.fundingIntentId == intent.intentId &&
          transaction.kind == WalletTransactionKind.deposit &&
          transaction.status.toLowerCase() == 'successful',
    );
    if (!matchingCredit) return;
    if (_busy) {
      _matchingActivityRefreshPending = true;
      return;
    }
    _matchingActivityRefreshPending = false;
    unawaited(_refresh(scheduleVerification: false));
  }

  void _handleConnectivityChanged() {
    final online = _connectivity?.isOnline ?? false;
    final reconnected = online && !_lastKnownOnline;
    _lastKnownOnline = online;
    if (!reconnected || !mounted) return;
    final intent = _intent;
    if (intent != null && !intent.isTerminal) {
      _refreshTimer?.cancel();
      unawaited(_refresh(scheduleVerification: false));
      return;
    }
    if (intent != null) {
      unawaited(_recover());
      return;
    }
    final pendingAmount = _service?.readPendingInitiationAmount();
    if (intent == null && pendingAmount != null) {
      unawaited(_initiate(pendingAmount, recovering: true));
    }
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) {
      final intent = _intent;
      if (intent?.isTerminal == true ||
          intent?.status == FundingStatus.expiredInstructions) {
        unawaited(_recover());
      } else {
        unawaited(_refresh(scheduleVerification: false));
      }
    }
  }

  Future<void> _recover() async {
    final service = _service;
    if (service == null) return;
    var cached = service.readCachedIntent();
    final draftAmount = service.readPendingInitiationAmount();
    if (!mounted) return;
    if (cached != null &&
        (cached.status == FundingStatus.reviewRequired ||
            cached.status == FundingStatus.expiredInstructions) &&
        !cached.attentionEligible) {
      await service.dismissCachedIntent();
      cached = null;
    }
    if (cached != null) {
      if (service.hasPendingTransferConfirmation(cached.intentId)) {
        _verificationRequested = true;
      }
      _setIntent(cached, checkedAt: cached.cachedAt);
    } else if (draftAmount != null) {
      _amountController.text = draftAmount.toString();
      await _initiate(draftAmount, recovering: true);
    }

    if (!mounted) return;
    setState(() => _initialRecoveryComplete = true);
    if (!(_connectivity?.isOnline ?? false)) return;
    if (_intent != null &&
        service.hasPendingTransferConfirmation(_intent!.intentId)) {
      await _refresh(scheduleVerification: false);
      return;
    }
    try {
      final recovery = await service.getRecovery();
      if (!mounted) return;
      if (recovery.activeIntent != null) {
        _setIntent(recovery.activeIntent!, checkedAt: DateTime.now());
      } else if (_intent?.status == FundingStatus.credited ||
          _intent?.status == FundingStatus.failed) {
        // Preserve a just-completed result until its explicit CTA clears it.
      } else if (recovery.attentionIntent != null) {
        _setIntent(recovery.attentionIntent!, checkedAt: DateTime.now());
      } else if (_intent?.status == FundingStatus.reviewRequired ||
          _intent?.status == FundingStatus.expiredInstructions) {
        await service.dismissCachedIntent();
        if (!mounted) return;
        setState(() => _intent = null);
      } else if (_intent != null && !_intent!.isTerminal) {
        await _refresh(scheduleVerification: false);
      }
    } catch (_) {
      // Cached instructions remain usable while status recovery is offline.
    }
  }

  Future<void> _submitAmount() async {
    if (!_amountFormKey.currentState!.validate()) return;
    FocusManager.instance.primaryFocus?.unfocus();
    final amount = int.parse(_amountController.text.replaceAll(',', '').trim());
    await _initiate(amount);
  }

  Future<void> _initiate(int amount, {bool recovering = false}) async {
    if (_busy) return;
    if (_service!.requiresContactEmail && !_contactEmailDecisionMade) {
      if (_contactEmailPromptOpen) return;
      _contactEmailPromptOpen = true;
      try {
        // Recovery may start from didChangeDependencies. Yield once so route
        // insertion never happens while this screen is being built.
        await Future<void>.delayed(Duration.zero);
        if (!mounted) return;
        final contactEmail = await requestWalletReceiptEmail(context);
        if (!mounted || contactEmail == null) return;
        _contactEmail = contactEmail.trim().isEmpty
            ? null
            : contactEmail.trim();
        _contactEmailDecisionMade = true;
      } finally {
        _contactEmailPromptOpen = false;
      }
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final intent = await _service!.initiateBankTransfer(
        amountNaira: amount,
        contactEmail: _contactEmail,
      );
      if (!mounted) return;
      _setIntent(intent, checkedAt: DateTime.now());
    } on WalletFundingException catch (error) {
      if (!mounted) return;
      setState(() {
        _error = error.outcomeUnknown
            ? '${error.message} Use “Recover request” when connected.'
            : error.message;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _error = recovering
            ? 'We could not recover this request yet. Your retry is protected from duplicates.'
            : 'Unable to start bank-transfer funding. Try again when connected.';
      });
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _refresh({required bool scheduleVerification}) async {
    if (_busy) return;
    if (scheduleVerification && _manualCheckCooldownSeconds > 0) return;
    final intent = _intent;
    if (intent == null) {
      final amount = _service?.readPendingInitiationAmount();
      if (amount != null) await _initiate(amount, recovering: true);
      return;
    }
    if (intent.isTerminal) return;

    if (scheduleVerification) {
      try {
        await _service!.queueTransferConfirmation(intent);
      } on WalletFundingException catch (error) {
        if (mounted) setState(() => _error = error.message);
        return;
      } catch (_) {
        if (mounted) {
          setState(() {
            _error =
                'We could not safely save your confirmation. Please try again.';
          });
        }
        return;
      }
      if (!mounted) return;
      setState(() {
        _verificationRequested = true;
        _pollAttempt = 0;
        _consecutiveRefreshFailures = 0;
      });
      _startManualCheckCooldown();
    }

    final submitQueuedConfirmation = _service!.hasPendingTransferConfirmation(
      intent.intentId,
    );
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final next = submitQueuedConfirmation
          ? await _service!.checkIntent(intent.intentId)
          : await _service!.getIntent(intent.intentId);
      if (!mounted) return;
      if (submitQueuedConfirmation) {
        await _service!.clearPendingTransferConfirmation(intent.intentId);
      }
      if (!mounted) return;
      _consecutiveRefreshFailures = 0;
      final retryAfter = submitQueuedConfirmation
          ? _service!.lastServerRetryAfter
          : null;
      if (submitQueuedConfirmation) {
        _startManualCheckCooldown(retryAfter);
      }
      _setIntent(next, checkedAt: DateTime.now(), nextRefreshAfter: retryAfter);
    } on WalletFundingException catch (error) {
      if (!mounted) return;
      final confirmationSaved = _service!.hasPendingTransferConfirmation(
        intent.intentId,
      );
      setState(() {
        _error = confirmationSaved
            ? 'Your confirmation is saved. ${error.message}'
            : error.message;
      });
      if (error.retryable || error.transportFailure) {
        _consecutiveRefreshFailures += 1;
        _scheduleRefresh(
          intent,
          transientFailure: true,
          nextRefreshAfter: error.retryAfter,
        );
      }
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _error =
            'Status could not be refreshed. Your transfer request is still safe.';
      });
      _consecutiveRefreshFailures += 1;
      _scheduleRefresh(intent, transientFailure: true);
    } finally {
      if (mounted) {
        setState(() => _busy = false);
        if (_matchingActivityRefreshPending) {
          _matchingActivityRefreshPending = false;
          scheduleMicrotask(() {
            if (mounted) unawaited(_refresh(scheduleVerification: false));
          });
        }
      }
    }
  }

  void _startManualCheckCooldown([Duration? retryAfter]) {
    _manualCheckCooldownTimer?.cancel();
    final seconds = (retryAfter ?? const Duration(seconds: 5)).inMilliseconds;
    final roundedSeconds = (seconds / 1000).ceil().clamp(1, 60);
    if (mounted) {
      setState(() => _manualCheckCooldownSeconds = roundedSeconds);
    }
    _manualCheckCooldownTimer = Timer.periodic(const Duration(seconds: 1), (
      timer,
    ) {
      if (!mounted) {
        timer.cancel();
        return;
      }
      if (_manualCheckCooldownSeconds <= 1) {
        timer.cancel();
        setState(() => _manualCheckCooldownSeconds = 0);
        return;
      }
      setState(() => _manualCheckCooldownSeconds -= 1);
    });
  }

  void _setIntent(
    FundingIntent intent, {
    DateTime? checkedAt,
    Duration? nextRefreshAfter,
  }) {
    if (!mounted) return;
    final previous = _intent;
    final contentChanged =
        previous?.intentId != intent.intentId ||
        previous?.status != intent.status;
    setState(() {
      _intent = intent;
      _lastCheckedAt = checkedAt?.toLocal();
      _error = null;
      if (intent.status != FundingStatus.awaitingPayment) {
        _verificationRequested = intent.status == FundingStatus.verifying;
      }
      if (intent.isTerminal) {
        _manualCheckCooldownSeconds = 0;
      }
    });
    if (intent.isTerminal) _manualCheckCooldownTimer?.cancel();
    if (contentChanged) _resetContentScroll();
    _scheduleRefresh(intent, nextRefreshAfter: nextRefreshAfter);
  }

  void _resetContentScroll() {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted || !_contentScrollController.hasClients) return;
      _contentScrollController.jumpTo(0);
    });
  }

  void _scheduleRefresh(
    FundingIntent intent, {
    Duration? nextRefreshAfter,
    bool transientFailure = false,
  }) {
    _refreshTimer?.cancel();
    if (intent.isTerminal || intent.status == FundingStatus.failed) return;
    if (intent.status == FundingStatus.expiredInstructions) return;
    final delay = nextRefreshAfter != null
        ? _boundedRetryAfter(nextRefreshAfter)
        : transientFailure
        ? _transientRetryDelay(
            attempt: _consecutiveRefreshFailures,
            seed: intent.intentId,
          )
        : Duration(
            seconds: _verificationRequested
                ? switch (_pollAttempt++) {
                    0 => 2,
                    1 => 3,
                    2 => 5,
                    _ => 10,
                  }
                : switch (_pollAttempt++) {
                    0 => 5,
                    1 => 10,
                    2 => 20,
                    _ => 30,
                  },
          );
    _refreshTimer = Timer(delay, () {
      if (!mounted) return;
      unawaited(_refresh(scheduleVerification: false));
    });
  }

  Future<bool> _acknowledgeCurrent(String action) async {
    final intent = _intent;
    final service = _service;
    if (intent == null || service == null) return true;
    final requiresAcknowledgement =
        intent.status == FundingStatus.reviewRequired ||
        intent.status == FundingStatus.expiredInstructions;
    if (!requiresAcknowledgement || !intent.attentionEligible) return true;
    if (!(_connectivity?.isOnline ?? false)) {
      setState(() {
        _error = 'Connect to the internet so we can save your choice safely.';
      });
      return false;
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await service.acknowledgeIntent(intent.intentId, action: action);
      return true;
    } on WalletFundingException catch (error) {
      if (mounted) setState(() => _error = error.message);
      return false;
    } catch (_) {
      if (mounted) {
        setState(() {
          _error =
              "We couldn't save your choice. Check your connection and try again.";
        });
      }
      return false;
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _startAnother() async {
    _refreshTimer?.cancel();
    if (!await _acknowledgeCurrent('START_ANOTHER')) return;
    await _service?.dismissCachedIntent();
    if (!mounted) return;
    setState(() {
      _intent = null;
      _error = null;
      _verificationRequested = false;
      _pollAttempt = 0;
      _consecutiveRefreshFailures = 0;
      _manualCheckCooldownSeconds = 0;
      _amountController.clear();
    });
    _manualCheckCooldownTimer?.cancel();
    _resetContentScroll();
  }

  Future<void> _useOtherMethods() async {
    if (!await _acknowledgeCurrent('OTHER_PAYMENT_METHOD')) return;
    await _service?.dismissCachedIntent();
    if (!mounted) return;
    await startWalletDepositFlow(context);
  }

  Future<void> _backToWallet() async {
    await _service?.dismissCachedIntent();
    if (mounted) Navigator.of(context).pop();
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _connectivity?.removeListener(_handleConnectivityChanged);
    _refreshTimer?.cancel();
    _manualCheckCooldownTimer?.cancel();
    unawaited(_activitySubscription?.cancel());
    _contentScrollController.dispose();
    _amountController.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final online = context.watch<ConnectivityService>().isOnline;
    final intentStatus = _intent?.status;
    final showingBankDetails =
        _intent?.instructions != null &&
        (intentStatus == FundingStatus.awaitingPayment ||
            intentStatus == FundingStatus.verifying ||
            intentStatus == FundingStatus.expiredInstructions);
    final topBarTitle = intentStatus == FundingStatus.credited
        ? 'Fund Wallet'
        : showingBankDetails
        ? 'Bank details'
        : 'Fund wallet';
    return AnnotatedRegion<SystemUiOverlayStyle>(
      value: SystemUiOverlayStyle.dark.copyWith(
        statusBarColor: Colors.transparent,
        systemNavigationBarColor: _fundingSurface,
        systemNavigationBarIconBrightness: Brightness.dark,
      ),
      child: Scaffold(
        backgroundColor: _fundingSurface,
        body: Stack(
          children: [
            const Positioned.fill(child: _FundingBackdrop()),
            SafeArea(
              child: Column(
                children: [
                  _FundingTopBar(
                    title: topBarTitle,
                    onClose: () => Navigator.of(context).pop(),
                  ),
                  Expanded(
                    child: ListView(
                      controller: _contentScrollController,
                      keyboardDismissBehavior:
                          ScrollViewKeyboardDismissBehavior.onDrag,
                      padding: const EdgeInsets.fromLTRB(20, 4, 20, 32),
                      children: [
                        if (!online) const _OfflineBanner(),
                        if (!_initialRecoveryComplete && _intent == null) ...[
                          const _FundingRecoveryLoading(),
                        ] else if (_intent == null)
                          KeyedSubtree(
                            key: const ValueKey('funding-amount-step'),
                            child: _AmountStep(
                              controller: _amountController,
                              formKey: _amountFormKey,
                              busy: _busy,
                              error: _error,
                              onSubmit: _submitAmount,
                              onPreset: (amount) {
                                _amountController.text = amount.toString();
                                _amountFormKey.currentState?.validate();
                                setState(() => _error = null);
                              },
                              onRecover:
                                  _service?.readPendingInitiationAmount() ==
                                      null
                                  ? null
                                  : () => _initiate(
                                      _service!.readPendingInitiationAmount()!,
                                      recovering: true,
                                    ),
                              onOtherMethods: () =>
                                  startWalletDepositFlow(context),
                            ),
                          )
                        else
                          KeyedSubtree(
                            key: ValueKey(
                              '${_intent!.intentId}:${_intent!.status.name}',
                            ),
                            child: _IntentStep(
                              intent: _intent!,
                              busy: _busy,
                              error: _error,
                              online: online,
                              verificationRequested: _verificationRequested,
                              manualCheckCooldownSeconds:
                                  _manualCheckCooldownSeconds,
                              lastCheckedAt: _lastCheckedAt,
                              onRefresh: () =>
                                  _refresh(scheduleVerification: false),
                              onTransferred: () =>
                                  _refresh(scheduleVerification: true),
                              onStartAnother: _startAnother,
                              onOtherMethods: _useOtherMethods,
                              onBackToWallet: _backToWallet,
                            ),
                          ),
                      ],
                    ),
                  ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _FundingTopBar extends StatelessWidget {
  const _FundingTopBar({required this.title, required this.onClose});

  final String title;
  final VoidCallback onClose;

  @override
  Widget build(BuildContext context) {
    return SizedBox(
      width: double.infinity,
      height: 68,
      child: Stack(
        alignment: Alignment.center,
        children: [
          Text(
            title,
            style: Theme.of(context).textTheme.titleLarge?.copyWith(
              color: _fundingNavy,
              fontWeight: FontWeight.w800,
              letterSpacing: -0.3,
            ),
          ),
          Positioned(
            left: 18,
            child: DecoratedBox(
              decoration: BoxDecoration(
                color: const Color(0xFFF9FBFF),
                shape: BoxShape.circle,
                border: Border.all(color: const Color(0xFFDCE7F7)),
                boxShadow: const [
                  BoxShadow(
                    color: Color(0x140A3975),
                    blurRadius: 16,
                    offset: Offset(0, 5),
                  ),
                ],
              ),
              child: IconButton(
                tooltip: 'Close',
                onPressed: onClose,
                icon: const Icon(Icons.close_rounded),
                color: _fundingNavy,
                iconSize: 30,
                constraints: const BoxConstraints.tightFor(
                  width: 50,
                  height: 50,
                ),
              ),
            ),
          ),
        ],
      ),
    );
  }
}

class _FundingBackdrop extends StatelessWidget {
  const _FundingBackdrop();

  @override
  Widget build(BuildContext context) {
    return IgnorePointer(
      child: ClipRect(
        child: Stack(
          children: [
            const ColoredBox(color: _fundingSurface),
            Positioned(
              top: -180,
              right: -145,
              child: Container(
                width: 350,
                height: 350,
                decoration: const BoxDecoration(
                  shape: BoxShape.circle,
                  gradient: RadialGradient(
                    colors: [Color(0xFFD9E9FF), Color(0xFFF1F6FF)],
                  ),
                ),
              ),
            ),
            Positioned(
              bottom: -210,
              left: -170,
              child: Container(
                width: 390,
                height: 390,
                decoration: const BoxDecoration(
                  shape: BoxShape.circle,
                  gradient: RadialGradient(
                    colors: [Color(0xFFDCEBFF), Color(0xFFF5F8FF)],
                  ),
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _FundingRecoveryLoading extends StatelessWidget {
  const _FundingRecoveryLoading();

  @override
  Widget build(BuildContext context) {
    return Semantics(
      container: true,
      liveRegion: true,
      label: 'Checking for an existing wallet top-up',
      child: Padding(
        key: const ValueKey('funding-recovery-loading'),
        padding: const EdgeInsets.fromLTRB(12, 72, 12, 24),
        child: Column(
          children: [
            Container(
              width: 112,
              height: 112,
              padding: const EdgeInsets.all(27),
              decoration: BoxDecoration(
                shape: BoxShape.circle,
                gradient: const LinearGradient(
                  begin: Alignment.topLeft,
                  end: Alignment.bottomRight,
                  colors: [Color(0xFFE7F3FF), Color(0xFFD4E8FF)],
                ),
                border: Border.all(color: const Color(0xFFC9E0FA)),
                boxShadow: const [
                  BoxShadow(
                    color: Color(0x260878E8),
                    blurRadius: 28,
                    offset: Offset(0, 12),
                  ),
                ],
              ),
              child: const CircularProgressIndicator(
                color: _fundingBlue,
                strokeWidth: 4,
                strokeCap: StrokeCap.round,
              ),
            ),
            const SizedBox(height: 28),
            Text(
              'Checking your top-up',
              textAlign: TextAlign.center,
              style: Theme.of(context).textTheme.headlineSmall?.copyWith(
                color: _fundingNavy,
                fontWeight: FontWeight.w900,
                letterSpacing: -0.4,
              ),
            ),
            const SizedBox(height: 10),
            Text(
              'We’re securely restoring any active bank-transfer details.',
              textAlign: TextAlign.center,
              style: Theme.of(context).textTheme.bodyLarge?.copyWith(
                color: _fundingMuted,
                height: 1.45,
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _AmountStep extends StatelessWidget {
  const _AmountStep({
    required this.controller,
    required this.formKey,
    required this.busy,
    required this.error,
    required this.onSubmit,
    required this.onPreset,
    required this.onRecover,
    required this.onOtherMethods,
  });

  final TextEditingController controller;
  final GlobalKey<FormState> formKey;
  final bool busy;
  final String? error;
  final VoidCallback onSubmit;
  final ValueChanged<int> onPreset;
  final VoidCallback? onRecover;
  final VoidCallback onOtherMethods;

  @override
  Widget build(BuildContext context) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Center(
          child: Image.asset(
            'assets/images/Blue Wallet with Rising Naira Coin.png',
            key: const ValueKey('funding-wallet-hero'),
            width: 178,
            height: 142,
            cacheWidth: 600,
            fit: BoxFit.contain,
            semanticLabel: 'Blue wallet with rising naira coin',
          ),
        ),
        const SizedBox(height: 6),
        Text(
          'How much do you want to add?',
          textAlign: TextAlign.center,
          style: Theme.of(context).textTheme.headlineMedium?.copyWith(
            color: _fundingNavy,
            fontSize: 31,
            height: 1.08,
            fontWeight: FontWeight.w900,
            letterSpacing: -0.8,
          ),
        ),
        const SizedBox(height: 14),
        Text(
          'We’ll create a one-time Nigerian bank account for this exact amount.',
          textAlign: TextAlign.center,
          style: Theme.of(
            context,
          ).textTheme.bodyLarge?.copyWith(color: _fundingMuted, height: 1.45),
        ),
        const SizedBox(height: 28),
        Form(
          key: formKey,
          child: _AmountInput(
            controller: controller,
            enabled: !busy,
            onSubmit: onSubmit,
          ),
        ),
        const SizedBox(height: 24),
        _FundingPresets(
          controller: controller,
          enabled: !busy,
          onSelected: onPreset,
        ),
        if (error != null) ...[
          const SizedBox(height: 18),
          _InlineMessage(message: error!, isError: true),
        ],
        const SizedBox(height: 28),
        _FundingGradientButton(
          enabled: !busy,
          onPressed: onSubmit,
          busy: busy,
          icon: Icons.account_balance_rounded,
          label: 'Get bank details',
          busyLabel: 'Creating account…',
          height: 62,
          borderRadius: 18,
          fontSize: 20,
          iconSize: 27,
        ),
        if (onRecover != null)
          TextButton(
            onPressed: busy ? null : onRecover,
            child: const Text('Recover request'),
          ),
        const SizedBox(height: 14),
        TextButton(
          onPressed: busy ? null : onOtherMethods,
          style: TextButton.styleFrom(
            foregroundColor: const Color(0xFF0865CF),
            textStyle: const TextStyle(
              fontSize: 17,
              fontWeight: FontWeight.w700,
            ),
          ),
          child: const FittedBox(
            fit: BoxFit.scaleDown,
            child: Row(
              mainAxisAlignment: MainAxisAlignment.center,
              mainAxisSize: MainAxisSize.min,
              children: [
                Text('Other payment methods'),
                SizedBox(width: 5),
                Icon(Icons.chevron_right_rounded, size: 26),
              ],
            ),
          ),
        ),
      ],
    );
  }
}

class _AmountInput extends StatefulWidget {
  const _AmountInput({
    required this.controller,
    required this.enabled,
    required this.onSubmit,
  });

  final TextEditingController controller;
  final bool enabled;
  final VoidCallback onSubmit;

  @override
  State<_AmountInput> createState() => _AmountInputState();
}

class _AmountInputState extends State<_AmountInput> {
  final FocusNode _focusNode = FocusNode();

  @override
  void initState() {
    super.initState();
    _focusNode.addListener(_handleFocusChanged);
  }

  void _handleFocusChanged() => setState(() {});

  @override
  void dispose() {
    _focusNode.removeListener(_handleFocusChanged);
    _focusNode.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return FormField<String>(
      validator: (_) {
        final amount = int.tryParse(
          widget.controller.text.replaceAll(',', '').trim(),
        );
        if (amount == null) return 'Enter a whole-naira amount.';
        if (amount < kMinNativeFundingNaira ||
            amount > kMaxNativeFundingNaira) {
          return 'Enter an amount from ₦110 to ₦20,000.';
        }
        return null;
      },
      builder: (field) {
        final borderColor = field.hasError
            ? Theme.of(context).colorScheme.error
            : _focusNode.hasFocus
            ? _fundingBlue
            : _fundingOutline;
        return Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            AnimatedContainer(
              duration: const Duration(milliseconds: 160),
              height: 92,
              padding: const EdgeInsets.fromLTRB(18, 12, 18, 10),
              decoration: BoxDecoration(
                color: const Color(0xBFFFFFFF),
                borderRadius: BorderRadius.circular(13),
                border: Border.all(
                  color: borderColor,
                  width: _focusNode.hasFocus || field.hasError ? 1.7 : 1.1,
                ),
                boxShadow: const [
                  BoxShadow(
                    color: Color(0x0A164984),
                    blurRadius: 18,
                    offset: Offset(0, 6),
                  ),
                ],
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  const Text(
                    'Amount',
                    style: TextStyle(
                      color: _fundingMuted,
                      fontSize: 15,
                      fontWeight: FontWeight.w600,
                    ),
                  ),
                  Expanded(
                    child: Row(
                      children: [
                        const Text(
                          '₦',
                          style: TextStyle(
                            color: _fundingNavy,
                            fontSize: 31,
                            fontWeight: FontWeight.w900,
                          ),
                        ),
                        const SizedBox(width: 14),
                        Container(
                          width: 1,
                          height: 32,
                          color: const Color(0xFFD0DAE9),
                        ),
                        const SizedBox(width: 14),
                        Expanded(
                          child: TextField(
                            controller: widget.controller,
                            focusNode: _focusNode,
                            enabled: widget.enabled,
                            keyboardType: TextInputType.number,
                            inputFormatters: [
                              FilteringTextInputFormatter.digitsOnly,
                            ],
                            textInputAction: TextInputAction.done,
                            onChanged: (value) {
                              field.didChange(value);
                              if (field.hasError) field.validate();
                            },
                            onSubmitted: (_) => widget.onSubmit(),
                            style: const TextStyle(
                              color: _fundingNavy,
                              fontSize: 30,
                              fontWeight: FontWeight.w700,
                            ),
                            decoration: const InputDecoration(
                              isDense: true,
                              border: InputBorder.none,
                              enabledBorder: InputBorder.none,
                              focusedBorder: InputBorder.none,
                              disabledBorder: InputBorder.none,
                              contentPadding: EdgeInsets.zero,
                              hintText: '0',
                              hintStyle: TextStyle(
                                color: Color(0xFFB2BDCF),
                                fontSize: 30,
                                fontWeight: FontWeight.w500,
                              ),
                            ),
                          ),
                        ),
                      ],
                    ),
                  ),
                ],
              ),
            ),
            if (field.errorText != null) ...[
              const SizedBox(height: 7),
              Padding(
                padding: const EdgeInsets.symmetric(horizontal: 12),
                child: Text(
                  field.errorText!,
                  style: TextStyle(
                    color: Theme.of(context).colorScheme.error,
                    fontSize: 12,
                  ),
                ),
              ),
            ],
          ],
        );
      },
    );
  }
}

class _FundingPresets extends StatelessWidget {
  const _FundingPresets({
    required this.controller,
    required this.enabled,
    required this.onSelected,
  });

  final TextEditingController controller;
  final bool enabled;
  final ValueChanged<int> onSelected;

  @override
  Widget build(BuildContext context) {
    const amounts = [500, 1000, 2000, 5000];
    return ValueListenableBuilder<TextEditingValue>(
      valueListenable: controller,
      builder: (context, value, _) {
        final currentAmount = int.tryParse(value.text);
        return LayoutBuilder(
          builder: (context, constraints) {
            const spacing = 10.0;
            final itemWidth = (constraints.maxWidth - (spacing * 2)) / 3;
            return Wrap(
              spacing: spacing,
              runSpacing: 10,
              children: amounts
                  .map((amount) {
                    final selected = currentAmount == amount;
                    return SizedBox(
                      width: itemWidth,
                      height: 58,
                      child: OutlinedButton(
                        onPressed: enabled ? () => onSelected(amount) : null,
                        style: OutlinedButton.styleFrom(
                          foregroundColor: _fundingNavy,
                          backgroundColor: selected
                              ? const Color(0xFFE8F3FF)
                              : const Color(0x99FFFFFF),
                          side: BorderSide(
                            color: selected
                                ? _fundingBlue
                                : const Color(0xFFC8D9F2),
                            width: selected ? 1.5 : 1,
                          ),
                          shape: RoundedRectangleBorder(
                            borderRadius: BorderRadius.circular(12),
                          ),
                          padding: const EdgeInsets.symmetric(horizontal: 4),
                          textStyle: const TextStyle(
                            fontSize: 17,
                            fontWeight: FontWeight.w800,
                          ),
                        ),
                        child: Text('₦${_formatNaira(amount)}'),
                      ),
                    );
                  })
                  .toList(growable: false),
            );
          },
        );
      },
    );
  }
}

class _FundingGradientButton extends StatelessWidget {
  const _FundingGradientButton({
    required this.enabled,
    required this.onPressed,
    required this.busy,
    required this.icon,
    required this.label,
    required this.busyLabel,
    this.height = 58,
    this.borderRadius = 15,
    this.fontSize = 16,
    this.iconSize = 22,
  });

  final bool enabled;
  final VoidCallback onPressed;
  final bool busy;
  final IconData icon;
  final String label;
  final String busyLabel;
  final double height;
  final double borderRadius;
  final double fontSize;
  final double iconSize;

  @override
  Widget build(BuildContext context) {
    return DecoratedBox(
      decoration: BoxDecoration(
        gradient: enabled
            ? const LinearGradient(
                colors: [Color(0xFF1598F5), Color(0xFF0065DC)],
              )
            : const LinearGradient(
                colors: [Color(0xFF9EABC0), Color(0xFF7D8BA3)],
              ),
        borderRadius: BorderRadius.circular(borderRadius),
        boxShadow: enabled
            ? const [
                BoxShadow(
                  color: Color(0x3D0878E8),
                  blurRadius: 20,
                  offset: Offset(0, 8),
                ),
              ]
            : null,
      ),
      child: ConstrainedBox(
        constraints: BoxConstraints(minHeight: height),
        child: FilledButton(
          onPressed: enabled ? onPressed : null,
          style: FilledButton.styleFrom(
            backgroundColor: Colors.transparent,
            disabledBackgroundColor: Colors.transparent,
            shadowColor: Colors.transparent,
            minimumSize: Size.fromHeight(height),
            padding: const EdgeInsets.symmetric(horizontal: 18, vertical: 14),
            shape: RoundedRectangleBorder(
              borderRadius: BorderRadius.circular(borderRadius),
            ),
            textStyle: TextStyle(
              fontSize: fontSize,
              fontWeight: FontWeight.w800,
            ),
          ),
          child: Row(
            mainAxisAlignment: MainAxisAlignment.center,
            children: [
              if (busy)
                const SizedBox.square(
                  dimension: 20,
                  child: CircularProgressIndicator(
                    color: Colors.white,
                    strokeWidth: 2.2,
                  ),
                )
              else
                Icon(icon, size: iconSize),
              const SizedBox(width: 12),
              Flexible(
                child: Text(
                  busy ? busyLabel : label,
                  maxLines: 2,
                  textAlign: TextAlign.center,
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _IntentStep extends StatelessWidget {
  const _IntentStep({
    required this.intent,
    required this.busy,
    required this.error,
    required this.online,
    required this.verificationRequested,
    required this.manualCheckCooldownSeconds,
    required this.lastCheckedAt,
    required this.onRefresh,
    required this.onTransferred,
    required this.onStartAnother,
    required this.onOtherMethods,
    required this.onBackToWallet,
  });

  final FundingIntent intent;
  final bool busy;
  final String? error;
  final bool online;
  final bool verificationRequested;
  final int manualCheckCooldownSeconds;
  final DateTime? lastCheckedAt;
  final VoidCallback onRefresh;
  final VoidCallback onTransferred;
  final VoidCallback onStartAnother;
  final VoidCallback onOtherMethods;
  final VoidCallback onBackToWallet;

  @override
  Widget build(BuildContext context) {
    if (intent.status == FundingStatus.credited) {
      return _FundedSuccessStep(
        intent: intent,
        busy: busy,
        onBackToWallet: onBackToWallet,
        onFundAgain: onStartAnother,
      );
    }
    final instructions = intent.instructions;
    final showsActiveBankDetails =
        instructions != null &&
        (intent.status == FundingStatus.awaitingPayment ||
            intent.status == FundingStatus.verifying);
    if (!showsActiveBankDetails) {
      return _FundingStateStep(
        intent: intent,
        busy: busy,
        error: error,
        online: online,
        lastCheckedAt: lastCheckedAt,
        onRefresh: onRefresh,
        onStartAnother: onStartAnother,
        onOtherMethods: onOtherMethods,
      );
    }
    final usable = intent.hasUsableInstructions;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        _StatusHeader(
          intent: intent,
          verificationRequested: verificationRequested,
        ),
        const SizedBox(height: 22),
        _InstructionCard(intent: intent, instructions: instructions),
        if (lastCheckedAt != null) ...[
          const SizedBox(height: 10),
          Text(
            'Last checked ${_formatClock(lastCheckedAt!)}${online ? '' : ' · offline'}',
            textAlign: TextAlign.center,
            style: Theme.of(
              context,
            ).textTheme.bodySmall?.copyWith(color: Colors.black54),
          ),
        ],
        if (error != null) ...[
          const SizedBox(height: 16),
          _InlineMessage(message: error!, isError: true),
        ],
        const SizedBox(height: 24),
        if (usable)
          _FundingGradientButton(
            enabled: !busy && manualCheckCooldownSeconds == 0,
            onPressed: onTransferred,
            busy: busy,
            icon: Icons.account_balance_rounded,
            label: manualCheckCooldownSeconds > 0
                ? 'Check again in ${manualCheckCooldownSeconds}s'
                : 'I’ve made this transfer',
            busyLabel: 'Checking transfer…',
          )
        else if (!intent.isTerminal &&
            intent.status != FundingStatus.expiredInstructions)
          FilledButton.tonal(
            onPressed: busy || !online ? null : onRefresh,
            child: Text(busy ? 'Checking…' : 'Refresh status'),
          ),
        if (usable) ...[
          const SizedBox(height: 12),
          TextButton(
            onPressed: busy || manualCheckCooldownSeconds > 0
                ? null
                : onTransferred,
            style: TextButton.styleFrom(
              foregroundColor: const Color(0xFF0865CF),
              textStyle: const TextStyle(
                fontSize: 16,
                fontWeight: FontWeight.w800,
              ),
            ),
            child: FittedBox(
              fit: BoxFit.scaleDown,
              child: Row(
                mainAxisAlignment: MainAxisAlignment.center,
                mainAxisSize: MainAxisSize.min,
                children: [
                  Text(
                    manualCheckCooldownSeconds > 0
                        ? 'Refresh available in ${manualCheckCooldownSeconds}s'
                        : 'Refresh payment status',
                  ),
                  const SizedBox(width: 4),
                  const Icon(Icons.chevron_right_rounded, size: 25),
                ],
              ),
            ),
          ),
        ],
        if (intent.isTerminal ||
            intent.status == FundingStatus.expiredInstructions) ...[
          FilledButton(
            onPressed: busy ? null : onStartAnother,
            child: const Text('Start another top-up'),
          ),
          const SizedBox(height: 8),
          TextButton(
            onPressed: busy ? null : onOtherMethods,
            child: const Text('Other payment methods'),
          ),
        ],
        const SizedBox(height: 10),
        TextButton(
          onPressed: () => Navigator.of(context).pop(),
          child: const Text('Close for now'),
        ),
      ],
    );
  }
}

class _FundingStateStep extends StatelessWidget {
  const _FundingStateStep({
    required this.intent,
    required this.busy,
    required this.error,
    required this.online,
    required this.lastCheckedAt,
    required this.onRefresh,
    required this.onStartAnother,
    required this.onOtherMethods,
  });

  final FundingIntent intent;
  final bool busy;
  final String? error;
  final bool online;
  final DateTime? lastCheckedAt;
  final VoidCallback onRefresh;
  final VoidCallback onStartAnother;
  final VoidCallback onOtherMethods;

  @override
  Widget build(BuildContext context) {
    final preInstructionReview =
        intent.status == FundingStatus.reviewRequired &&
        intent.reviewStage == 'PRE_INSTRUCTIONS';
    final isReview = intent.status == FundingStatus.reviewRequired;
    final canRefresh =
        intent.status == FundingStatus.initiating ||
        intent.status == FundingStatus.verifying ||
        intent.status == FundingStatus.awaitingPayment;
    final (icon, accent, paleAccent, title, message) = switch (intent.status) {
      FundingStatus.initiating when intent.initiationState == 'UNKNOWN' => (
        Icons.account_balance_rounded,
        const Color(0xFF0878E8),
        const Color(0xFFE1F0FF),
        'Checking bank details',
        'We’re checking whether your bank details were created. Don’t make a transfer until account details appear.',
      ),
      FundingStatus.initiating => (
        Icons.account_balance_rounded,
        const Color(0xFF0878E8),
        const Color(0xFFE1F0FF),
        'Preparing bank details',
        'We’re securely creating your one-time bank details.',
      ),
      FundingStatus.awaitingPayment => (
        Icons.account_balance_rounded,
        const Color(0xFF0878E8),
        const Color(0xFFE1F0FF),
        'Preparing bank details',
        'Your one-time account is not ready to display yet. Refresh when you’re connected.',
      ),
      FundingStatus.verifying => (
        Icons.hourglass_top_rounded,
        const Color(0xFF0878E8),
        const Color(0xFFE1F0FF),
        'Checking your transfer',
        'We’re waiting for secure confirmation. Your wallet will update automatically when the transfer is verified.',
      ),
      FundingStatus.failed => (
        Icons.close_rounded,
        const Color(0xFFD84A4A),
        const Color(0xFFFFE8E8),
        'Top-up not completed',
        intent.failureReason ??
            'The transfer was not confirmed, and your wallet was not credited. You can safely try again.',
      ),
      FundingStatus.expiredInstructions => (
        Icons.timer_off_rounded,
        const Color(0xFFE27A16),
        const Color(0xFFFFEEDB),
        'Bank details expired',
        'For your safety, don’t transfer to the old account. Start another top-up to get fresh bank details.',
      ),
      FundingStatus.reviewRequired when preInstructionReview => (
        Icons.support_agent_rounded,
        const Color(0xFFE27A16),
        const Color(0xFFFFEEDB),
        'Couldn’t create transfer details',
        intent.reviewMessage ??
            'We couldn’t prepare transfer details for this request. No account details were shown. You can start another top-up.',
      ),
      FundingStatus.reviewRequired => (
        Icons.support_agent_rounded,
        const Color(0xFFE27A16),
        const Color(0xFFFFEEDB),
        'Top-up needs review',
        intent.reviewMessage ??
            'We couldn’t automatically confirm this top-up. Your wallet has not been credited yet.',
      ),
      FundingStatus.credited => (
        Icons.check_rounded,
        const Color(0xFF0878E8),
        const Color(0xFFE1F0FF),
        'Wallet funded',
        'Your wallet has been funded.',
      ),
    };

    return Semantics(
      container: true,
      liveRegion: canRefresh,
      child: Column(
        key: const ValueKey('funding-state-step'),
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          const SizedBox(height: 22),
          Center(
            child: _FundingStateArtwork(
              icon: icon,
              accent: accent,
              paleAccent: paleAccent,
              active: canRefresh,
            ),
          ),
          const SizedBox(height: 28),
          Text(
            title,
            textAlign: TextAlign.center,
            style: Theme.of(context).textTheme.headlineMedium?.copyWith(
              color: _fundingNavy,
              fontSize: 30,
              height: 1.08,
              fontWeight: FontWeight.w900,
              letterSpacing: -0.7,
            ),
          ),
          const SizedBox(height: 13),
          Text(
            message,
            textAlign: TextAlign.center,
            style: Theme.of(
              context,
            ).textTheme.bodyLarge?.copyWith(color: _fundingMuted, height: 1.48),
          ),
          if (isReview) ...[
            const SizedBox(height: 24),
            _FundingReviewCard(intent: intent),
          ],
          if (lastCheckedAt != null) ...[
            const SizedBox(height: 18),
            Container(
              width: double.infinity,
              padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 9),
              decoration: BoxDecoration(
                color: const Color(0xBFFFFFFF),
                borderRadius: BorderRadius.circular(16),
                border: Border.all(color: const Color(0xFFD7E4F6)),
              ),
              child: Row(
                children: [
                  const Icon(
                    Icons.schedule_rounded,
                    size: 17,
                    color: _fundingMuted,
                  ),
                  const SizedBox(width: 7),
                  Expanded(
                    child: Text(
                      'Last checked ${_formatClock(lastCheckedAt!)}${online ? '' : ' · offline'}',
                      textAlign: TextAlign.center,
                      style: const TextStyle(
                        color: _fundingMuted,
                        fontSize: 13,
                        fontWeight: FontWeight.w600,
                      ),
                    ),
                  ),
                ],
              ),
            ),
          ],
          if (error != null) ...[
            const SizedBox(height: 18),
            _InlineMessage(message: error!, isError: true),
          ],
          const SizedBox(height: 30),
          if (canRefresh)
            _FundingGradientButton(
              enabled: !busy && online,
              onPressed: onRefresh,
              busy: busy,
              icon: Icons.refresh_rounded,
              label: 'Refresh status',
              busyLabel: 'Checking status…',
              height: 62,
              borderRadius: 18,
              fontSize: 18,
              iconSize: 25,
            )
          else
            _FundingGradientButton(
              enabled: !busy,
              onPressed: onStartAnother,
              busy: busy,
              icon: Icons.add_rounded,
              label: 'Start another top-up',
              busyLabel: 'Saving your choice…',
              height: 62,
              borderRadius: 18,
              fontSize: 18,
              iconSize: 28,
            ),
          if (!canRefresh) ...[
            const SizedBox(height: 14),
            _FundingOutlineButton(
              enabled: !busy,
              onPressed: onOtherMethods,
              icon: Icons.grid_view_rounded,
              label: 'Other payment methods',
            ),
          ],
          const SizedBox(height: 12),
          TextButton(
            onPressed: busy ? null : () => Navigator.of(context).pop(),
            style: TextButton.styleFrom(
              foregroundColor: _fundingNavy,
              minimumSize: const Size.fromHeight(48),
              textStyle: const TextStyle(
                fontSize: 16,
                fontWeight: FontWeight.w700,
              ),
            ),
            child: const Text('Close for now'),
          ),
        ],
      ),
    );
  }
}

class _FundingStateArtwork extends StatelessWidget {
  const _FundingStateArtwork({
    required this.icon,
    required this.accent,
    required this.paleAccent,
    required this.active,
  });

  final IconData icon;
  final Color accent;
  final Color paleAccent;
  final bool active;

  @override
  Widget build(BuildContext context) {
    return Container(
      key: const ValueKey('funding-state-artwork'),
      width: 132,
      height: 132,
      padding: const EdgeInsets.all(10),
      decoration: BoxDecoration(
        shape: BoxShape.circle,
        color: Colors.white.withValues(alpha: 0.72),
        border: Border.all(color: paleAccent, width: 2),
        boxShadow: [
          BoxShadow(
            color: accent.withValues(alpha: 0.18),
            blurRadius: 32,
            offset: const Offset(0, 13),
          ),
        ],
      ),
      child: Container(
        decoration: BoxDecoration(
          shape: BoxShape.circle,
          gradient: LinearGradient(
            begin: Alignment.topLeft,
            end: Alignment.bottomRight,
            colors: [Colors.white, paleAccent],
          ),
        ),
        child: Stack(
          alignment: Alignment.center,
          children: [
            Icon(icon, size: 54, color: accent),
            if (active)
              Positioned(
                right: 18,
                bottom: 18,
                child: Container(
                  width: 20,
                  height: 20,
                  decoration: BoxDecoration(
                    color: _fundingBlue,
                    shape: BoxShape.circle,
                    border: Border.all(color: Colors.white, width: 3),
                  ),
                ),
              ),
          ],
        ),
      ),
    );
  }
}

class _FundingReviewCard extends StatelessWidget {
  const _FundingReviewCard({required this.intent});

  final FundingIntent intent;

  @override
  Widget build(BuildContext context) {
    return Container(
      key: const ValueKey('funding-review-card'),
      width: double.infinity,
      padding: const EdgeInsets.fromLTRB(18, 17, 12, 14),
      decoration: BoxDecoration(
        color: const Color(0xEFFFFFFF),
        borderRadius: BorderRadius.circular(20),
        border: Border.all(color: const Color(0xFFD5E3F5)),
        boxShadow: const [
          BoxShadow(
            color: Color(0x12154C8C),
            blurRadius: 22,
            offset: Offset(0, 9),
          ),
        ],
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          const Row(
            children: [
              Icon(Icons.shield_outlined, color: Color(0xFF0878E8), size: 22),
              SizedBox(width: 9),
              Expanded(
                child: Text(
                  'Support details',
                  maxLines: 2,
                  style: TextStyle(
                    color: _fundingNavy,
                    fontSize: 16,
                    fontWeight: FontWeight.w900,
                  ),
                ),
              ),
            ],
          ),
          const SizedBox(height: 14),
          Text(
            'Review code: ${intent.reviewCode ?? 'FUNDING_REVIEW'}',
            style: const TextStyle(
              color: _fundingMuted,
              fontSize: 14,
              height: 1.35,
              fontWeight: FontWeight.w700,
            ),
          ),
          if (intent.supportReference != null) ...[
            const SizedBox(height: 12),
            Row(
              crossAxisAlignment: CrossAxisAlignment.center,
              children: [
                Expanded(
                  child: SelectableText(
                    'Reference: ${intent.supportReference}',
                    style: const TextStyle(
                      color: _fundingNavy,
                      fontFamily: 'monospace',
                      fontSize: 13,
                      height: 1.35,
                      fontWeight: FontWeight.w700,
                    ),
                  ),
                ),
                IconButton(
                  tooltip: 'Copy support reference',
                  onPressed: () async {
                    await Clipboard.setData(
                      ClipboardData(text: intent.supportReference!),
                    );
                    if (!context.mounted) return;
                    ScaffoldMessenger.of(context).showSnackBar(
                      const SnackBar(
                        content: Text('Support reference copied'),
                        behavior: SnackBarBehavior.floating,
                      ),
                    );
                  },
                  icon: const Icon(Icons.copy_rounded),
                  color: const Color(0xFF0878E8),
                ),
              ],
            ),
          ],
        ],
      ),
    );
  }
}

class _FundingOutlineButton extends StatelessWidget {
  const _FundingOutlineButton({
    required this.enabled,
    required this.onPressed,
    required this.icon,
    required this.label,
  });

  final bool enabled;
  final VoidCallback onPressed;
  final IconData icon;
  final String label;

  @override
  Widget build(BuildContext context) {
    return ConstrainedBox(
      constraints: const BoxConstraints(minHeight: 58),
      child: OutlinedButton(
        onPressed: enabled ? onPressed : null,
        style: OutlinedButton.styleFrom(
          foregroundColor: const Color(0xFF0865D8),
          side: const BorderSide(color: Color(0xFF86B8EE), width: 1.4),
          minimumSize: const Size.fromHeight(58),
          padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 13),
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(18),
          ),
          textStyle: const TextStyle(fontSize: 16, fontWeight: FontWeight.w800),
        ),
        child: Row(
          mainAxisAlignment: MainAxisAlignment.center,
          children: [
            Icon(icon, size: 22),
            const SizedBox(width: 10),
            Flexible(
              child: Text(label, maxLines: 2, textAlign: TextAlign.center),
            ),
          ],
        ),
      ),
    );
  }
}

class _FundedSuccessStep extends StatelessWidget {
  const _FundedSuccessStep({
    required this.intent,
    required this.busy,
    required this.onBackToWallet,
    required this.onFundAgain,
  });

  final FundingIntent intent;
  final bool busy;
  final VoidCallback onBackToWallet;
  final VoidCallback onFundAgain;

  @override
  Widget build(BuildContext context) {
    final creditedAmount =
        intent.creditedAmountNaira ?? intent.requestedAmountNaira;
    final creditedAt =
        intent.creditedAt?.toLocal() ?? intent.updatedAt?.toLocal();
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Center(
          child: Image.asset(
            'assets/images/Glossy Blue Wallet with Naira Coin.png',
            key: const ValueKey('funding-success-hero'),
            width: 150,
            height: 150,
            cacheWidth: 600,
            fit: BoxFit.contain,
            semanticLabel: 'Glossy blue funded wallet with naira coin',
          ),
        ),
        const SizedBox(height: 4),
        Text(
          'Wallet Funded!',
          textAlign: TextAlign.center,
          style: Theme.of(context).textTheme.headlineLarge?.copyWith(
            color: _fundingNavy,
            fontSize: 36,
            height: 1.05,
            fontWeight: FontWeight.w900,
            letterSpacing: -1,
          ),
        ),
        const SizedBox(height: 12),
        Text(
          creditedAmount == 0 && (intent.remainderAfterKobo ?? 0) > 0
              ? 'Your transfer is confirmed. ${intent.remainderAfterKobo} kobo is carried forward toward your next ₦1.'
              : '₦${_formatNaira(creditedAmount)} has been added to your DigiCamp Wallet.',
          textAlign: TextAlign.center,
          style: Theme.of(context).textTheme.titleMedium?.copyWith(
            color: _fundingMuted,
            height: 1.4,
            fontWeight: FontWeight.w500,
          ),
        ),
        const SizedBox(height: 28),
        Container(
          padding: const EdgeInsets.symmetric(horizontal: 18, vertical: 8),
          decoration: BoxDecoration(
            color: const Color(0xBFFFFFFF),
            borderRadius: BorderRadius.circular(22),
            border: Border.all(color: const Color(0xFFCFE0F7)),
            boxShadow: const [
              BoxShadow(
                color: Color(0x12154C8C),
                blurRadius: 22,
                offset: Offset(0, 9),
              ),
            ],
          ),
          child: Column(
            children: [
              _SuccessDetailRow(
                icon: Icons.account_balance_wallet_outlined,
                label: 'Amount Added',
                value: '₦${_formatNaira(creditedAmount)}',
              ),
              if (intent.grossAmountKobo case final int received) ...[
                const _BankDetailDivider(),
                _SuccessDetailRow(
                  icon: Icons.payments_outlined,
                  label: 'Received',
                  value:
                      '₦${_formatNaira(received ~/ 100)}.${(received % 100).toString().padLeft(2, '0')}',
                ),
              ],
              if (intent.remainderAfterKobo case final int carried) ...[
                const _BankDetailDivider(),
                _SuccessDetailRow(
                  icon: Icons.savings_outlined,
                  label: 'Carried forward',
                  value: '$carried kobo',
                ),
              ],
              const _BankDetailDivider(),
              const _SuccessDetailRow(
                icon: Icons.account_balance_rounded,
                label: 'Funding Method',
                value: 'Bank Transfer',
              ),
              const _BankDetailDivider(),
              _SuccessDetailRow(
                icon: Icons.calendar_month_rounded,
                label: 'Date & Time',
                value: creditedAt == null
                    ? 'Not available'
                    : _formatFundingDateTime(creditedAt),
              ),
            ],
          ),
        ),
        const SizedBox(height: 30),
        _FundingGradientButton(
          enabled: !busy,
          onPressed: onBackToWallet,
          busy: busy,
          icon: Icons.account_balance_wallet_outlined,
          label: 'Back to Wallet',
          busyLabel: 'Back to Wallet',
          height: 62,
          borderRadius: 18,
          fontSize: 19,
          iconSize: 26,
        ),
        const SizedBox(height: 16),
        ConstrainedBox(
          constraints: const BoxConstraints(minHeight: 58),
          child: OutlinedButton(
            onPressed: busy ? null : onFundAgain,
            style: OutlinedButton.styleFrom(
              foregroundColor: const Color(0xFF0865D8),
              side: const BorderSide(color: Color(0xFF0865D8), width: 1.5),
              minimumSize: const Size.fromHeight(58),
              padding: const EdgeInsets.symmetric(horizontal: 18, vertical: 12),
              shape: RoundedRectangleBorder(
                borderRadius: BorderRadius.circular(18),
              ),
              textStyle: const TextStyle(
                fontSize: 18,
                fontWeight: FontWeight.w800,
              ),
            ),
            child: const Row(
              mainAxisAlignment: MainAxisAlignment.center,
              children: [
                Icon(Icons.add_rounded, size: 30),
                SizedBox(width: 10),
                Flexible(
                  child: Text(
                    'Fund Again',
                    maxLines: 2,
                    textAlign: TextAlign.center,
                  ),
                ),
              ],
            ),
          ),
        ),
      ],
    );
  }
}

class _SuccessDetailRow extends StatelessWidget {
  const _SuccessDetailRow({
    required this.icon,
    required this.label,
    required this.value,
  });

  final IconData icon;
  final String label;
  final String value;

  @override
  Widget build(BuildContext context) {
    return ConstrainedBox(
      constraints: const BoxConstraints(minHeight: 78),
      child: Row(
        children: [
          Container(
            width: 48,
            height: 48,
            decoration: BoxDecoration(
              color: const Color(0xFFEAF4FF),
              borderRadius: BorderRadius.circular(13),
            ),
            child: Icon(icon, color: const Color(0xFF0865D8), size: 27),
          ),
          const SizedBox(width: 16),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              mainAxisAlignment: MainAxisAlignment.center,
              children: [
                Text(
                  label,
                  style: const TextStyle(
                    color: _fundingMuted,
                    fontSize: 14,
                    fontWeight: FontWeight.w600,
                  ),
                ),
                const SizedBox(height: 2),
                Text(
                  value,
                  maxLines: 2,
                  overflow: TextOverflow.ellipsis,
                  style: const TextStyle(
                    color: _fundingNavy,
                    fontSize: 20,
                    fontWeight: FontWeight.w900,
                  ),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

class _StatusHeader extends StatelessWidget {
  const _StatusHeader({
    required this.intent,
    required this.verificationRequested,
  });

  final FundingIntent intent;
  final bool verificationRequested;

  @override
  Widget build(BuildContext context) {
    final payableAmount =
        intent.payableAmountNaira ?? intent.requestedAmountNaira;
    final showsBankArtwork = intent.status == FundingStatus.awaitingPayment;
    final (icon, color, title, message) = switch (intent.status) {
      FundingStatus.awaitingPayment when verificationRequested => (
        Icons.hourglass_top_rounded,
        Colors.orange.shade800,
        'Transfer being checked',
        'You can close this screen. We’ll credit your wallet only after Flutterwave confirms the transfer.',
      ),
      FundingStatus.awaitingPayment => (
        Icons.account_balance_rounded,
        Colors.blue.shade800,
        'Transfer to this account',
        'Send exactly ₦${_formatNaira(payableAmount)} to this one-time Nigerian bank account. Your wallet will be funded automatically once payment is received.',
      ),
      FundingStatus.initiating => (
        Icons.sync_rounded,
        Colors.orange.shade800,
        'Recovering bank details',
        'We’re safely checking whether Flutterwave created this request. Do not start a duplicate transfer.',
      ),
      FundingStatus.verifying => (
        Icons.hourglass_top_rounded,
        Colors.orange.shade800,
        'Transfer being verified',
        'Your wallet will update automatically after provider confirmation.',
      ),
      FundingStatus.credited => (
        Icons.check_circle_rounded,
        Colors.green.shade700,
        'Wallet funded',
        '₦${_formatNaira(intent.creditedAmountNaira ?? intent.requestedAmountNaira)} was added to your wallet.',
      ),
      FundingStatus.failed => (
        Icons.cancel_rounded,
        Colors.red.shade700,
        'Top-up not completed',
        intent.failureReason ??
            'Flutterwave did not confirm a successful transfer.',
      ),
      FundingStatus.expiredInstructions => (
        Icons.timer_off_rounded,
        Colors.orange.shade800,
        'Bank details expired',
        'Do not transfer to this account. Start a new top-up for fresh bank details.',
      ),
      FundingStatus.reviewRequired
          when intent.reviewStage == 'PRE_INSTRUCTIONS' =>
        (
          Icons.sync_problem_rounded,
          Colors.orange.shade800,
          'Couldn’t create transfer details',
          intent.reviewMessage ??
              'We couldn’t prepare transfer details for this request. No account details were shown. You can start another top-up.',
        ),
      FundingStatus.reviewRequired => (
        Icons.support_agent_rounded,
        Colors.orange.shade800,
        'Top-up needs review',
        intent.reviewMessage ??
            'We couldn’t automatically confirm this top-up. Your wallet has not been credited yet.',
      ),
    };
    return Column(
      children: [
        if (showsBankArtwork)
          Image.asset(
            'assets/images/Glossy Blue Bank Transfer Icon.png',
            key: const ValueKey('funding-bank-transfer-hero'),
            width: 190,
            height: 148,
            cacheWidth: 600,
            fit: BoxFit.contain,
            semanticLabel: 'Glossy blue bank transfer icon',
          )
        else
          Icon(icon, size: 58, color: color),
        SizedBox(height: showsBankArtwork ? 4 : 12),
        Text(
          title,
          textAlign: TextAlign.center,
          style: Theme.of(context).textTheme.headlineMedium?.copyWith(
            color: _fundingNavy,
            fontSize: showsBankArtwork ? 30 : null,
            height: 1.08,
            fontWeight: FontWeight.w900,
            letterSpacing: showsBankArtwork ? -0.7 : null,
          ),
        ),
        const SizedBox(height: 10),
        Text(
          message,
          textAlign: TextAlign.center,
          style: Theme.of(
            context,
          ).textTheme.bodyLarge?.copyWith(color: _fundingMuted, height: 1.42),
        ),
        if (intent.status == FundingStatus.reviewRequired) ...[
          const SizedBox(height: 14),
          Container(
            width: double.infinity,
            padding: const EdgeInsets.all(14),
            decoration: BoxDecoration(
              color: const Color(0xFFEAF4FF),
              borderRadius: BorderRadius.circular(14),
              border: Border.all(color: const Color(0xFFCFE3FA)),
            ),
            child: Column(
              children: [
                Text(
                  'Review code: ${intent.reviewCode ?? 'FUNDING_REVIEW'}',
                  textAlign: TextAlign.center,
                  style: Theme.of(context).textTheme.bodyMedium?.copyWith(
                    color: _fundingNavy,
                    fontWeight: FontWeight.w800,
                  ),
                ),
                if (intent.supportReference != null) ...[
                  const SizedBox(height: 8),
                  SelectableText(
                    'Reference: ${intent.supportReference}',
                    textAlign: TextAlign.center,
                    style: Theme.of(context).textTheme.bodySmall?.copyWith(
                      color: _fundingMuted,
                      fontFamily: 'monospace',
                    ),
                  ),
                  TextButton.icon(
                    onPressed: () async {
                      await Clipboard.setData(
                        ClipboardData(text: intent.supportReference!),
                      );
                      if (!context.mounted) return;
                      ScaffoldMessenger.of(context).showSnackBar(
                        const SnackBar(
                          content: Text('Support reference copied'),
                          behavior: SnackBarBehavior.floating,
                        ),
                      );
                    },
                    icon: const Icon(Icons.copy_rounded, size: 18),
                    label: const Text('Copy reference'),
                  ),
                ],
              ],
            ),
          ),
        ],
      ],
    );
  }
}

class _InstructionCard extends StatelessWidget {
  const _InstructionCard({required this.intent, required this.instructions});

  final FundingIntent intent;
  final FundingInstructions instructions;

  @override
  Widget build(BuildContext context) {
    final expired = !intent.hasUsableInstructions;
    final payableAmount =
        intent.payableAmountNaira ?? intent.requestedAmountNaira;
    final payableAmountDiffers = payableAmount != intent.requestedAmountNaira;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Container(
          padding: const EdgeInsets.symmetric(horizontal: 18, vertical: 8),
          decoration: BoxDecoration(
            color: expired ? const Color(0xFFF1F4F8) : const Color(0xEDFFFFFF),
            borderRadius: BorderRadius.circular(22),
            border: Border.all(color: const Color(0xFFE8EFF9)),
            boxShadow: const [
              BoxShadow(
                color: Color(0x16154C8C),
                blurRadius: 24,
                offset: Offset(0, 10),
              ),
            ],
          ),
          child: Column(
            children: [
              _BankDetailRow(
                label: 'Amount',
                value: '₦${_formatNaira(payableAmount)}',
                copyValue: expired ? null : '$payableAmount',
                valueFontSize: 22,
              ),
              const _BankDetailDivider(),
              _BankDetailRow(label: 'Bank', value: instructions.bankName),
              const _BankDetailDivider(),
              _BankDetailRow(
                label: 'Account number',
                value: instructions.accountNumber,
                copyValue: expired ? null : instructions.accountNumber,
                highlightValue: true,
                valueFontSize: 25,
              ),
              const _BankDetailDivider(),
              const _BankDetailRow(
                label: 'Account name',
                value: _fundingAccountName,
                valueFontSize: 18,
              ),
              if (instructions.note != null) ...[
                const _BankDetailDivider(),
                _BankDetailRow(
                  label: 'Transfer note',
                  value: instructions.note!,
                  valueFontSize: 16,
                ),
              ],
              if (payableAmountDiffers) ...[
                const _BankDetailDivider(),
                _BankDetailRow(
                  label: 'Wallet top-up',
                  value: '₦${_formatNaira(intent.requestedAmountNaira)}',
                ),
              ],
              if (intent.expiresAt != null) ...[
                const _BankDetailDivider(),
                _BankDetailRow(
                  label: 'Valid for',
                  valueWidget: _ExpiryCountdown(
                    expiresAt: intent.expiresAt!,
                    expired: expired,
                  ),
                ),
              ],
            ],
          ),
        ),
        if (!expired) ...[
          const SizedBox(height: 20),
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 16),
            decoration: BoxDecoration(
              color: const Color(0xFFDDEEFF),
              borderRadius: BorderRadius.circular(17),
            ),
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.center,
              children: [
                const Icon(
                  Icons.info_rounded,
                  color: Color(0xFF0878E8),
                  size: 30,
                ),
                const SizedBox(width: 12),
                Container(
                  width: 1.5,
                  height: 48,
                  color: const Color(0xFF9BC6F7),
                ),
                const SizedBox(width: 14),
                Expanded(
                  child: Text.rich(
                    TextSpan(
                      style: const TextStyle(
                        color: _fundingNavy,
                        fontSize: 15,
                        height: 1.35,
                      ),
                      children: [
                        const TextSpan(
                          text: 'Important: ',
                          style: TextStyle(fontWeight: FontWeight.w900),
                        ),
                        TextSpan(
                          text: payableAmountDiffers
                              ? 'transfer exactly ₦${_formatNaira(payableAmount)}. Your wallet top-up is ₦${_formatNaira(intent.requestedAmountNaira)}.'
                              : 'transfer the exact amount so we can match and confirm your payment quickly.',
                        ),
                      ],
                    ),
                  ),
                ),
              ],
            ),
          ),
        ],
      ],
    );
  }
}

class _BankDetailRow extends StatelessWidget {
  const _BankDetailRow({
    required this.label,
    this.value,
    this.valueWidget,
    this.copyValue,
    this.highlightValue = false,
    this.valueFontSize = 19,
  }) : assert(value != null || valueWidget != null);

  final String label;
  final String? value;
  final Widget? valueWidget;
  final String? copyValue;
  final bool highlightValue;
  final double valueFontSize;

  @override
  Widget build(BuildContext context) {
    final valueContent =
        valueWidget ??
        Text(
          value!,
          maxLines: label == 'Transfer note' ? 3 : 1,
          overflow: TextOverflow.ellipsis,
          textAlign: TextAlign.right,
          style: TextStyle(
            color: _fundingNavy,
            fontSize: valueFontSize,
            fontWeight: FontWeight.w800,
          ),
        );
    return ConstrainedBox(
      constraints: const BoxConstraints(minHeight: 64),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.center,
        children: [
          Expanded(
            flex: 4,
            child: Text(
              label,
              style: const TextStyle(
                color: _fundingMuted,
                fontSize: 15,
                fontWeight: FontWeight.w600,
              ),
            ),
          ),
          const SizedBox(width: 10),
          Expanded(
            flex: 6,
            child: Align(
              alignment: Alignment.centerRight,
              child: highlightValue
                  ? Container(
                      width: double.infinity,
                      padding: const EdgeInsets.symmetric(
                        horizontal: 10,
                        vertical: 9,
                      ),
                      decoration: BoxDecoration(
                        color: const Color(0xFFDDEEFF),
                        borderRadius: BorderRadius.circular(11),
                      ),
                      child: FittedBox(
                        fit: BoxFit.scaleDown,
                        alignment: Alignment.centerRight,
                        child: valueContent,
                      ),
                    )
                  : valueContent,
            ),
          ),
          if (copyValue != null) ...[
            const SizedBox(width: 8),
            _CopyDetailButton(label: label, value: copyValue!),
          ],
        ],
      ),
    );
  }
}

class _BankDetailDivider extends StatelessWidget {
  const _BankDetailDivider();

  @override
  Widget build(BuildContext context) {
    return const Divider(height: 1, color: Color(0xFFDCE7F5));
  }
}

class _CopyDetailButton extends StatelessWidget {
  const _CopyDetailButton({required this.label, required this.value});

  final String label;
  final String value;

  @override
  Widget build(BuildContext context) {
    return Container(
      width: 44,
      height: 44,
      decoration: BoxDecoration(
        color: const Color(0xFFEAF4FF),
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: const Color(0xFFCFE3FA)),
        boxShadow: const [
          BoxShadow(
            color: Color(0x14065FC9),
            blurRadius: 10,
            offset: Offset(0, 4),
          ),
        ],
      ),
      child: IconButton(
        tooltip: 'Copy $label',
        padding: EdgeInsets.zero,
        onPressed: () async {
          await Clipboard.setData(ClipboardData(text: value));
          if (!context.mounted) return;
          ScaffoldMessenger.of(context).showSnackBar(
            SnackBar(
              content: Text('$label copied'),
              behavior: SnackBarBehavior.floating,
            ),
          );
        },
        icon: const Icon(
          Icons.copy_rounded,
          color: Color(0xFF086DE0),
          size: 23,
        ),
      ),
    );
  }
}

class _ExpiryCountdown extends StatefulWidget {
  const _ExpiryCountdown({required this.expiresAt, required this.expired});

  final DateTime expiresAt;
  final bool expired;

  @override
  State<_ExpiryCountdown> createState() => _ExpiryCountdownState();
}

class _ExpiryCountdownState extends State<_ExpiryCountdown> {
  Timer? _timer;

  @override
  void initState() {
    super.initState();
    _startTimer();
  }

  @override
  void didUpdateWidget(covariant _ExpiryCountdown oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.expiresAt != widget.expiresAt ||
        oldWidget.expired != widget.expired) {
      _startTimer();
    }
  }

  void _startTimer() {
    _timer?.cancel();
    if (widget.expired || !widget.expiresAt.isAfter(DateTime.now())) return;
    _timer = Timer.periodic(const Duration(seconds: 1), (_) {
      if (!mounted) return;
      if (!widget.expiresAt.isAfter(DateTime.now())) {
        _timer?.cancel();
      }
      setState(() {});
    });
  }

  @override
  void dispose() {
    _timer?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final remaining = widget.expired
        ? Duration.zero
        : widget.expiresAt.difference(DateTime.now());
    final safeRemaining = remaining.isNegative ? Duration.zero : remaining;
    final hours = safeRemaining.inHours;
    final minutes = safeRemaining.inMinutes.remainder(60);
    final seconds = safeRemaining.inSeconds.remainder(60);
    final value = hours > 0
        ? '$hours:${minutes.toString().padLeft(2, '0')}:${seconds.toString().padLeft(2, '0')}'
        : '${minutes.toString().padLeft(2, '0')}:${seconds.toString().padLeft(2, '0')}';
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
      decoration: BoxDecoration(
        color: const Color(0xFFDDEEFF),
        borderRadius: BorderRadius.circular(10),
      ),
      child: Text(
        value,
        textAlign: TextAlign.right,
        style: const TextStyle(
          color: Color(0xFF0865D8),
          fontSize: 20,
          fontWeight: FontWeight.w900,
        ),
      ),
    );
  }
}

class _OfflineBanner extends StatelessWidget {
  const _OfflineBanner();

  @override
  Widget build(BuildContext context) {
    return const Padding(
      padding: EdgeInsets.only(bottom: 16),
      child: _InlineMessage(
        message:
            'You’re offline. Saved bank details remain visible, but status checks will resume when connected.',
        isError: false,
      ),
    );
  }
}

class _InlineMessage extends StatelessWidget {
  const _InlineMessage({required this.message, required this.isError});

  final String message;
  final bool isError;

  @override
  Widget build(BuildContext context) {
    final color = isError ? Colors.red.shade700 : Colors.blue.shade800;
    return Container(
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        color: color.withValues(alpha: 0.08),
        borderRadius: BorderRadius.circular(12),
      ),
      child: Text(message, style: TextStyle(color: color)),
    );
  }
}

String _formatNaira(int amount) {
  final digits = amount.abs().toString();
  final buffer = StringBuffer();
  for (var i = 0; i < digits.length; i += 1) {
    if (i > 0 && (digits.length - i) % 3 == 0) buffer.write(',');
    buffer.write(digits[i]);
  }
  return amount < 0 ? '-$buffer' : buffer.toString();
}

String _formatClock(DateTime value) {
  final hour = value.hour == 0
      ? 12
      : (value.hour > 12 ? value.hour - 12 : value.hour);
  final minute = value.minute.toString().padLeft(2, '0');
  return '$hour:$minute ${value.hour >= 12 ? 'PM' : 'AM'}';
}

String _formatFundingDateTime(DateTime value, {DateTime? now}) {
  const months = [
    'Jan',
    'Feb',
    'Mar',
    'Apr',
    'May',
    'Jun',
    'Jul',
    'Aug',
    'Sep',
    'Oct',
    'Nov',
    'Dec',
  ];
  final current = now ?? DateTime.now();
  final valueDate = DateTime(value.year, value.month, value.day);
  final currentDate = DateTime(current.year, current.month, current.day);
  final dayLabel = valueDate == currentDate
      ? 'Today'
      : valueDate == currentDate.subtract(const Duration(days: 1))
      ? 'Yesterday'
      : '${months[value.month - 1]} ${value.day}, ${value.year}';
  return '$dayLabel, ${_formatClock(value)}';
}
