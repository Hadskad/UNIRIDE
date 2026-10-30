import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:provider/provider.dart';

import '../../services/connectivity_service.dart';
import '../../services/wallet_funding_service.dart';
import 'wallet_deposit_flow.dart';

const int kMinNativeFundingNaira = 110;
const int kMaxNativeFundingNaira = 20000;

Future<void> startWalletFundingFlow(
  BuildContext context, {
  WalletFundingService? service,
}) {
  return Navigator.of(context).push<void>(
    MaterialPageRoute(
      builder: (_) => WalletFundingScreen(service: service),
      fullscreenDialog: true,
    ),
  );
}

class WalletFundingScreen extends StatefulWidget {
  const WalletFundingScreen({super.key, this.service});

  final WalletFundingService? service;

  @override
  State<WalletFundingScreen> createState() => _WalletFundingScreenState();
}

class _WalletFundingScreenState extends State<WalletFundingScreen>
    with WidgetsBindingObserver {
  final _amountController = TextEditingController();
  final _amountFormKey = GlobalKey<FormState>();
  WalletFundingService? _service;
  ConnectivityService? _connectivity;
  FundingIntent? _intent;
  Timer? _refreshTimer;
  bool _busy = false;
  bool _initialRecoveryComplete = false;
  bool _verificationRequested = false;
  String? _error;
  DateTime? _lastCheckedAt;
  int _pollAttempt = 0;
  bool _lastKnownOnline = true;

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
  }

  void _handleConnectivityChanged() {
    final online = _connectivity?.isOnline ?? false;
    final reconnected = online && !_lastKnownOnline;
    _lastKnownOnline = online;
    if (!reconnected || !mounted) return;
    final intent = _intent;
    if (intent != null && !intent.isTerminal) {
      unawaited(_refresh(scheduleVerification: false));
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
      unawaited(_refresh(scheduleVerification: false));
    }
  }

  Future<void> _recover() async {
    final service = _service;
    if (service == null) return;
    final cached = service.readCachedIntent();
    final draftAmount = service.readPendingInitiationAmount();
    if (!mounted) return;
    if (cached != null) {
      _setIntent(cached, checkedAt: cached.cachedAt);
    } else if (draftAmount != null) {
      _amountController.text = draftAmount.toString();
      await _initiate(draftAmount, recovering: true);
    }

    if (!mounted) return;
    setState(() => _initialRecoveryComplete = true);
    if (!(_connectivity?.isOnline ?? false)) return;
    try {
      final unresolved = await service.listUnresolved();
      if (!mounted) return;
      if (unresolved.isNotEmpty && (_intent == null || !_intent!.isTerminal)) {
        _setIntent(unresolved.first, checkedAt: DateTime.now());
      } else if (_intent != null && !_intent!.isTerminal) {
        await _refresh(scheduleVerification: false);
      }
    } catch (_) {
      // Cached instructions remain usable while status recovery is offline.
    }
  }

  Future<void> _submitAmount() async {
    if (!_amountFormKey.currentState!.validate()) return;
    final amount = int.parse(_amountController.text.replaceAll(',', '').trim());
    await _initiate(amount);
  }

  Future<void> _initiate(int amount, {bool recovering = false}) async {
    if (_busy) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final intent = await _service!.initiateBankTransfer(amountNaira: amount);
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
    if (!(_connectivity?.isOnline ?? false)) return;
    final intent = _intent;
    if (intent == null) {
      final amount = _service?.readPendingInitiationAmount();
      if (amount != null) await _initiate(amount, recovering: true);
      return;
    }
    if (intent.isTerminal) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final next = scheduleVerification
          ? await _service!.checkIntent(intent.intentId)
          : await _service!.getIntent(intent.intentId);
      if (!mounted) return;
      _setIntent(next, checkedAt: DateTime.now());
      if (scheduleVerification) {
        setState(() => _verificationRequested = true);
      }
    } on WalletFundingException catch (error) {
      if (!mounted) return;
      setState(() => _error = error.message);
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _error =
            'Status could not be refreshed. Your transfer request is still safe.';
      });
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  void _setIntent(FundingIntent intent, {DateTime? checkedAt}) {
    if (!mounted) return;
    setState(() {
      _intent = intent;
      _lastCheckedAt = checkedAt?.toLocal();
      _error = null;
      if (intent.status != FundingStatus.awaitingPayment) {
        _verificationRequested = intent.status == FundingStatus.verifying;
      }
    });
    _scheduleRefresh(intent);
  }

  void _scheduleRefresh(FundingIntent intent) {
    _refreshTimer?.cancel();
    if (intent.isTerminal || intent.status == FundingStatus.failed) return;
    if (intent.status == FundingStatus.expiredInstructions) return;
    final seconds = switch (_pollAttempt++) {
      0 => 5,
      1 => 10,
      2 => 20,
      _ => 30,
    };
    _refreshTimer = Timer(Duration(seconds: seconds), () {
      if (!mounted || !context.read<ConnectivityService>().isOnline) return;
      unawaited(_refresh(scheduleVerification: false));
    });
  }

  Future<void> _startAnother() async {
    _refreshTimer?.cancel();
    await _service?.dismissCachedIntent();
    if (!mounted) return;
    setState(() {
      _intent = null;
      _error = null;
      _verificationRequested = false;
      _pollAttempt = 0;
      _amountController.clear();
    });
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _connectivity?.removeListener(_handleConnectivityChanged);
    _refreshTimer?.cancel();
    _amountController.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final online = context.watch<ConnectivityService>().isOnline;
    return Scaffold(
      appBar: AppBar(
        title: const Text('Fund wallet'),
        actions: [
          IconButton(
            tooltip: 'Close',
            onPressed: () => Navigator.of(context).pop(),
            icon: const Icon(Icons.close_rounded),
          ),
        ],
      ),
      body: SafeArea(
        child: ListView(
          padding: const EdgeInsets.fromLTRB(20, 16, 20, 32),
          children: [
            if (!online) const _OfflineBanner(),
            if (!_initialRecoveryComplete && _intent == null) ...[
              const SizedBox(height: 100),
              const Center(child: CircularProgressIndicator()),
            ] else if (_intent == null)
              _AmountStep(
                controller: _amountController,
                formKey: _amountFormKey,
                busy: _busy,
                error: _error,
                onSubmit: _submitAmount,
                onPreset: (amount) {
                  _amountController.text = amount.toString();
                  setState(() => _error = null);
                },
                onRecover: _service?.readPendingInitiationAmount() == null
                    ? null
                    : () => _initiate(
                        _service!.readPendingInitiationAmount()!,
                        recovering: true,
                      ),
                onOtherMethods: () => startWalletDepositFlow(context),
              )
            else
              _IntentStep(
                intent: _intent!,
                busy: _busy,
                error: _error,
                online: online,
                verificationRequested: _verificationRequested,
                lastCheckedAt: _lastCheckedAt,
                onRefresh: () => _refresh(scheduleVerification: false),
                onTransferred: () => _refresh(scheduleVerification: true),
                onStartAnother: _startAnother,
                onOtherMethods: () => startWalletDepositFlow(context),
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
        Text(
          'How much do you want to add?',
          style: Theme.of(
            context,
          ).textTheme.headlineSmall?.copyWith(fontWeight: FontWeight.w800),
        ),
        const SizedBox(height: 8),
        Text(
          'We’ll create a one-time Nigerian bank account for this exact amount.',
          style: Theme.of(
            context,
          ).textTheme.bodyLarge?.copyWith(color: Colors.black54),
        ),
        const SizedBox(height: 28),
        Form(
          key: formKey,
          child: TextFormField(
            controller: controller,
            autofocus: true,
            enabled: !busy,
            keyboardType: TextInputType.number,
            inputFormatters: [FilteringTextInputFormatter.digitsOnly],
            textInputAction: TextInputAction.done,
            onFieldSubmitted: (_) => onSubmit(),
            decoration: const InputDecoration(
              prefixText: '₦ ',
              labelText: 'Amount',
              helperText: 'Minimum ₦110 · Maximum ₦20,000',
              border: OutlineInputBorder(),
            ),
            validator: (value) {
              final amount = int.tryParse((value ?? '').replaceAll(',', ''));
              if (amount == null) return 'Enter a whole-naira amount.';
              if (amount < kMinNativeFundingNaira ||
                  amount > kMaxNativeFundingNaira) {
                return 'Enter an amount from ₦110 to ₦20,000.';
              }
              return null;
            },
          ),
        ),
        const SizedBox(height: 16),
        Wrap(
          spacing: 8,
          runSpacing: 8,
          children: [500, 1000, 2000, 5000]
              .map(
                (amount) => ActionChip(
                  label: Text('₦${_formatNaira(amount)}'),
                  onPressed: busy ? null : () => onPreset(amount),
                ),
              )
              .toList(growable: false),
        ),
        if (error != null) ...[
          const SizedBox(height: 18),
          _InlineMessage(message: error!, isError: true),
        ],
        const SizedBox(height: 24),
        FilledButton.icon(
          onPressed: busy ? null : onSubmit,
          icon: busy
              ? const SizedBox.square(
                  dimension: 18,
                  child: CircularProgressIndicator(strokeWidth: 2),
                )
              : const Icon(Icons.account_balance_rounded),
          label: Text(busy ? 'Creating account…' : 'Get bank details'),
        ),
        if (onRecover != null)
          TextButton(
            onPressed: busy ? null : onRecover,
            child: const Text('Recover request'),
          ),
        const SizedBox(height: 12),
        TextButton(
          onPressed: busy ? null : onOtherMethods,
          child: const Text('Other payment methods'),
        ),
      ],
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
    required this.lastCheckedAt,
    required this.onRefresh,
    required this.onTransferred,
    required this.onStartAnother,
    required this.onOtherMethods,
  });

  final FundingIntent intent;
  final bool busy;
  final String? error;
  final bool online;
  final bool verificationRequested;
  final DateTime? lastCheckedAt;
  final VoidCallback onRefresh;
  final VoidCallback onTransferred;
  final VoidCallback onStartAnother;
  final VoidCallback onOtherMethods;

  @override
  Widget build(BuildContext context) {
    final instructions = intent.instructions;
    final usable = intent.hasUsableInstructions;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        _StatusHeader(
          intent: intent,
          verificationRequested: verificationRequested,
        ),
        if (instructions != null) ...[
          const SizedBox(height: 22),
          _InstructionCard(intent: intent, instructions: instructions),
        ],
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
          FilledButton(
            onPressed: busy || !online ? null : onTransferred,
            child: Text(busy ? 'Checking transfer…' : 'I’ve made the transfer'),
          )
        else if (!intent.isTerminal &&
            intent.status != FundingStatus.expiredInstructions)
          FilledButton.tonal(
            onPressed: busy || !online ? null : onRefresh,
            child: Text(busy ? 'Checking…' : 'Refresh status'),
          ),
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

class _StatusHeader extends StatelessWidget {
  const _StatusHeader({
    required this.intent,
    required this.verificationRequested,
  });

  final FundingIntent intent;
  final bool verificationRequested;

  @override
  Widget build(BuildContext context) {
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
        'Use the exact amount shown. The account is valid only for this top-up.',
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
      FundingStatus.reviewRequired => (
        Icons.support_agent_rounded,
        Colors.orange.shade800,
        'Top-up needs review',
        intent.reviewReason ??
            'The server did not provide a specific review reason. Your request has not been lost.',
      ),
    };
    return Column(
      children: [
        Icon(icon, size: 58, color: color),
        const SizedBox(height: 12),
        Text(
          title,
          textAlign: TextAlign.center,
          style: Theme.of(
            context,
          ).textTheme.headlineSmall?.copyWith(fontWeight: FontWeight.w800),
        ),
        const SizedBox(height: 8),
        Text(
          message,
          textAlign: TextAlign.center,
          style: Theme.of(
            context,
          ).textTheme.bodyLarge?.copyWith(color: Colors.black54),
        ),
        if (intent.status == FundingStatus.reviewRequired) ...[
          const SizedBox(height: 10),
          Text(
            'Diagnostic: ${intent.initiationState} • ${intent.intentId}',
            textAlign: TextAlign.center,
            style: Theme.of(context).textTheme.bodySmall?.copyWith(
              color: Colors.black54,
              fontFamily: 'monospace',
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
    return Card(
      color: expired ? Colors.grey.shade100 : null,
      child: Padding(
        padding: const EdgeInsets.all(18),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            _DetailRow(label: 'Bank', value: instructions.bankName),
            const Divider(height: 28),
            _DetailRow(
              label: 'Account number',
              value: instructions.accountNumber,
              copyValue: expired ? null : instructions.accountNumber,
            ),
            const Divider(height: 28),
            _DetailRow(
              label: 'Exact amount',
              value: '₦${_formatNaira(payableAmount)}',
              copyValue: expired ? null : '$payableAmount',
            ),
            if (payableAmountDiffers) ...[
              const Divider(height: 28),
              _DetailRow(
                label: 'Wallet top-up',
                value: '₦${_formatNaira(intent.requestedAmountNaira)}',
              ),
            ],
            if (intent.expiresAt != null) ...[
              const Divider(height: 28),
              _DetailRow(
                label: 'Valid until',
                value: _formatDateTime(intent.expiresAt!.toLocal()),
              ),
            ],
            if (!expired) ...[
              const SizedBox(height: 16),
              _InlineMessage(
                message: payableAmountDiffers
                    ? 'Send one transfer of the exact amount shown. Your wallet top-up is ₦${_formatNaira(intent.requestedAmountNaira)}; Flutterwave set the transfer total.'
                    : 'Send one transfer of the exact amount. A different amount may need manual review.',
                isError: false,
              ),
            ],
          ],
        ),
      ),
    );
  }
}

class _DetailRow extends StatelessWidget {
  const _DetailRow({required this.label, required this.value, this.copyValue});

  final String label;
  final String value;
  final String? copyValue;

  @override
  Widget build(BuildContext context) {
    return Row(
      crossAxisAlignment: CrossAxisAlignment.center,
      children: [
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(label, style: Theme.of(context).textTheme.bodySmall),
              const SizedBox(height: 3),
              SelectableText(
                value,
                style: Theme.of(
                  context,
                ).textTheme.titleLarge?.copyWith(fontWeight: FontWeight.w800),
              ),
            ],
          ),
        ),
        if (copyValue != null)
          IconButton(
            tooltip: 'Copy $label',
            onPressed: () async {
              await Clipboard.setData(ClipboardData(text: copyValue!));
              if (!context.mounted) return;
              ScaffoldMessenger.of(context).showSnackBar(
                SnackBar(
                  content: Text('$label copied'),
                  behavior: SnackBarBehavior.floating,
                ),
              );
            },
            icon: const Icon(Icons.copy_rounded),
          ),
      ],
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

String _formatDateTime(DateTime value) {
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
  return '${months[value.month - 1]} ${value.day}, ${_formatClock(value)}';
}
