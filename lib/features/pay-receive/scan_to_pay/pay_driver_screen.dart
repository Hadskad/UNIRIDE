import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:provider/provider.dart';

import '../../../app/uniride_theme.dart';
import '../../../app/app_startup_coordinator.dart';
import '../../wallet/widgets/wallet_pin_dialog.dart';
import '../../../services/student_qr_payment_service.dart';
import '../../../services/wallet_read_model_service.dart';

const int kMinQrPaymentNaira = 50;
const int kMaxQrPaymentNaira = 5000;

class PayDriverScreen extends StatefulWidget {
  PayDriverScreen({
    super.key,
    required this.recipient,
    this.previewProfile,
    this.onTopUp,
    this.initialAmountNaira,
  }) : assert(
         previewProfile == null ||
             (recipient.type == QrPaymentRecipientType.driverId &&
                 recipient.value == previewProfile.driverId),
         'A preview profile must match a driver-id recipient.',
       );

  final QrPaymentRecipient recipient;
  final DriverPaymentProfile? previewProfile;
  final VoidCallback? onTopUp;
  final int? initialAmountNaira;

  @override
  State<PayDriverScreen> createState() => _PayDriverScreenState();
}

class _PayDriverScreenState extends State<PayDriverScreen> {
  VoidCallback? _releasePaymentActivity;
  final TextEditingController _amountController = TextEditingController();

  StudentQrPaymentService? _paymentService;
  WalletReadModelService? _walletService;
  Stream<WalletBalanceReadModel>? _walletStream;
  bool? _pinSet;
  bool _paying = false;
  bool _preparingPayment = false;
  bool _recoveringPayment = false;
  bool _cancellingPayment = false;
  bool _showingRecoveredReceipt = false;
  PendingQrPaymentAttempt? _pendingAttempt;
  QrPaymentRecoveryResult? _deferredRecovery;
  StreamSubscription<QrPaymentRecoveryResult>? _recoverySub;
  String? _errorMessage;

  @override
  void initState() {
    super.initState();
    final initialAmount = widget.initialAmountNaira;
    if (initialAmount != null && initialAmount > 0) {
      _amountController.text = initialAmount.toString();
    }
    _amountController.addListener(_handleAmountChanged);
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    _releasePaymentActivity ??= context
        .read<AppStartupCoordinator?>()
        ?.acquirePaymentActivity();
    final nextPaymentService = context.read<StudentQrPaymentService>();
    if (!identical(_paymentService, nextPaymentService)) {
      _paymentService = nextPaymentService;
      _pinSet = nextPaymentService.readCachedWalletPinSet();
      _recoverySub?.cancel();
      _recoverySub = nextPaymentService.recoveryUpdates.listen((result) {
        if (!mounted || _cancellingPayment) return;
        if (_paying || _preparingPayment) {
          _deferredRecovery = result;
          return;
        }
        unawaited(_showRecovery(result));
      });
      unawaited(_recoverPendingPayment());
    }

    final nextWalletService = context.read<WalletReadModelService>();
    if (!identical(_walletService, nextWalletService)) {
      _walletService = nextWalletService;
      _walletStream = nextWalletService.watchCurrentUserWallet();
    }
  }

  @override
  void didUpdateWidget(covariant PayDriverScreen oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (!oldWidget.recipient.matches(widget.recipient)) {
      _errorMessage = null;
      unawaited(_recoverPendingPayment());
    }
  }

  @override
  void dispose() {
    _recoverySub?.cancel();
    _releasePaymentActivity?.call();
    _amountController
      ..removeListener(_handleAmountChanged)
      ..dispose();
    super.dispose();
  }

  void _handleAmountChanged() {
    if (!mounted) return;
    setState(() {
      _errorMessage = null;
    });
  }

  Future<void> _recoverPendingPayment() async {
    final service = _paymentService;
    if (service == null || _recoveringPayment) return;
    setState(() => _recoveringPayment = true);
    try {
      final recovery = await service.recoverPendingQrPayment(
        recipient: widget.recipient,
      );
      if (!mounted || !identical(service, _paymentService)) return;
      if (recovery != null) await _showRecovery(recovery);
    } finally {
      if (mounted) setState(() => _recoveringPayment = false);
    }
  }

  Future<void> _showRecovery(QrPaymentRecoveryResult result) async {
    final sameRecipient = result.attempt.recipient.matches(widget.recipient);
    if (!mounted || !sameRecipient) return;
    setState(() {
      _pendingAttempt = result.isSuccessful || result.isNotCompleted
          ? null
          : result.attempt;
      if (result.isNotCompleted) {
        _errorMessage = qrPaymentRecoveryMessage(result.reasonCode);
      } else if (result.isSuccessful) {
        _errorMessage = null;
      }
    });
    if (_pendingAttempt != null && _amountController.text.trim().isEmpty) {
      _amountController.text = result.attempt.amountNaira.toString();
    }
    if (result.isSuccessful && !_showingRecoveredReceipt) {
      _showingRecoveredReceipt = true;
      await _showSuccess(result.payment!);
      if (mounted) Navigator.of(context).pop();
    }
  }

  Future<void> _cancelPendingPayment(PendingQrPaymentAttempt attempt) async {
    final service = _paymentService;
    if (service == null || _cancellingPayment) return;
    setState(() => _cancellingPayment = true);
    try {
      final result = await service.cancelPendingQrPayment(
        attempt.clientRequestId,
      );
      if (!mounted) return;
      if (result == null) {
        setState(() {
          _pendingAttempt = null;
          _errorMessage =
              'This payment has already been resolved. Check your wallet activity.';
        });
      } else {
        await _showRecovery(result);
      }
    } on StudentQrPaymentException catch (error) {
      if (mounted) setState(() => _errorMessage = error.message);
    } finally {
      if (mounted) setState(() => _cancellingPayment = false);
    }
  }

  Future<void> _pay(WalletBalanceReadModel? wallet) async {
    final service = _paymentService;
    if (service == null || _paying || _preparingPayment) return;

    final amount = _readAmount();
    final validationError = _amountValidationError(amount, wallet);
    if (validationError != null || amount == null) {
      setState(() => _errorMessage = validationError);
      return;
    }
    final paymentAmount = amount;
    final retryRequestId = _pendingAttempt?.clientRequestId;
    setState(() {
      _preparingPayment = true;
      _errorMessage = null;
    });

    try {
      final setupCompleted = await _setupWalletPinIfNeeded(service);
      if (!mounted || !setupCompleted) return;

      final totalWalletDebit = paymentAmount + kQrPaymentServiceChargeNaira;

      final confirmedPin = await _promptForPin(
        title: 'Confirm Payment',
        actionLabel: 'Pay Now',
        message:
            'Payment: ${formatNaira(paymentAmount)}\n'
            'Service charge: ${formatNaira(kQrPaymentServiceChargeNaira)}\n'
            'Total wallet debit: ${formatNaira(totalWalletDebit)}',
      );
      if (confirmedPin == null || !mounted) return;
      final deferred = _deferredRecovery;
      if (deferred != null &&
          (deferred.isSuccessful || deferred.isNotCompleted)) {
        return;
      }

      setState(() {
        _preparingPayment = false;
        _paying = true;
        _errorMessage = null;
      });

      final result = await service.payDriverWithRecovery(
        recipient: widget.recipient,
        amountNaira: paymentAmount,
        pin: confirmedPin,
        retryRequestId: retryRequestId,
      );
      if (!mounted) return;
      _deferredRecovery = null;
      await _showSuccess(result);
      if (mounted) Navigator.of(context).pop();
    } on QrPaymentStatusUnknownException catch (error) {
      if (!mounted) return;
      setState(() {
        _preparingPayment = false;
        _paying = false;
        _errorMessage = error.message;
      });
      unawaited(_recoverPendingPayment());
    } on StudentQrPaymentException catch (error) {
      if (!mounted) return;
      if (error.code == 'WALLET_PIN_NOT_SET') {
        await _handleMissingWalletPin(service);
        return;
      }
      setState(() {
        _preparingPayment = false;
        _paying = false;
        _errorMessage = error.message;
        if (error.code == 'QR_PAYMENT_ALREADY_RESOLVED') _pendingAttempt = null;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _preparingPayment = false;
        _paying = false;
        _errorMessage = 'Unable to pay driver.';
      });
    } finally {
      if (mounted) {
        if (_preparingPayment) setState(() => _preparingPayment = false);
        final deferred = _deferredRecovery;
        _deferredRecovery = null;
        if (deferred != null && !_paying) await _showRecovery(deferred);
      }
    }
  }

  Future<bool> _setupWalletPinIfNeeded(StudentQrPaymentService service) async {
    if (_pinSet != false) return true;

    setState(() => _preparingPayment = true);
    final setupPin = await _promptForPin(
      title: 'Set Wallet PIN',
      actionLabel: 'Set PIN',
    );
    if (setupPin == null || !mounted) return false;
    await service.setupWalletPin(setupPin);
    if (!mounted) return false;
    setState(() => _pinSet = true);
    return true;
  }

  Future<void> _handleMissingWalletPin(StudentQrPaymentService service) async {
    setState(() {
      _pinSet = false;
      _preparingPayment = false;
      _paying = false;
      _errorMessage = null;
    });

    try {
      final setupCompleted = await _setupWalletPinIfNeeded(service);
      if (!mounted || !setupCompleted) return;
      setState(() {
        _errorMessage = 'Wallet PIN set. Tap Pay Now to confirm payment.';
      });
    } on StudentQrPaymentException catch (setupError) {
      if (!mounted) return;
      setState(() {
        _preparingPayment = false;
        _paying = false;
        _errorMessage = setupError.message;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _preparingPayment = false;
        _paying = false;
        _errorMessage = 'Unable to set wallet PIN.';
      });
    }
  }

  Future<String?> _promptForPin({
    required String title,
    required String actionLabel,
    String? message,
  }) async {
    final result = await showDialog<WalletPinDialogResult>(
      context: context,
      barrierDismissible: false,
      builder: (context) {
        return WalletPinDialog(
          mode: WalletPinDialogMode.confirm,
          title: title,
          actionLabel: actionLabel,
          message: message,
        );
      },
    );
    return result?.pin;
  }

  Future<void> _showSuccess(QrPaymentResult result) {
    return showDialog<void>(
      barrierDismissible: false,
      context: context,
      builder: (context) {
        return Dialog(
          insetPadding: const EdgeInsets.symmetric(
            horizontal: 16,
            vertical: 24,
          ),
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(28),
          ),
          child: Container(
            width: double.infinity,
            padding: const EdgeInsets.fromLTRB(24, 40, 24, 24),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                const Icon(
                  Icons.check_circle_rounded,
                  size: 72,
                  color: Colors.green,
                ),

                const SizedBox(height: 24),

                const Text(
                  'Payment Successful',
                  textAlign: TextAlign.center,
                  style: TextStyle(fontSize: 24, fontWeight: FontWeight.w700),
                ),

                const SizedBox(height: 32),

                Text(
                  formatNaira(result.amountNaira),
                  textAlign: TextAlign.center,
                  style: const TextStyle(
                    fontSize: 42,
                    fontWeight: FontWeight.w800,
                  ),
                ),

                const SizedBox(height: 12),

                Text(
                  result.driverDisplayName,
                  textAlign: TextAlign.center,
                  style: const TextStyle(
                    fontSize: 35,
                    fontWeight: FontWeight.w700,
                  ),
                ),

                const SizedBox(height: 40),

                SizedBox(
                  width: double.infinity,
                  height: 54,
                  child: FilledButton(
                    onPressed: () => Navigator.of(context).pop(),
                    style: FilledButton.styleFrom(
                      shape: RoundedRectangleBorder(
                        borderRadius: BorderRadius.circular(16),
                      ),
                    ),
                    child: const Text(
                      'Done',
                      style: TextStyle(
                        fontSize: 17,
                        fontWeight: FontWeight.w600,
                      ),
                    ),
                  ),
                ),
              ],
            ),
          ),
        );
      },
    );
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: Colors.white,
      appBar: AppBar(
        backgroundColor: Colors.white,
        foregroundColor: Colors.black,
        elevation: 0,
        title: const Text('Pay Driver'),
      ),
      body: StreamBuilder<WalletBalanceReadModel>(
        stream: _walletStream,
        builder: (context, snapshot) {
          final wallet = snapshot.hasError ? null : snapshot.data;
          final hasBalance = _hasBalance(wallet);
          final amount = _readAmount();
          final amountError = _amountValidationError(amount, wallet);
          final pending = _pendingAttempt;
          final canRetry =
              pending != null &&
              pending.recipient.matches(widget.recipient) &&
              pending.amountNaira == amount;
          final canPay =
              !_paying &&
              !_preparingPayment &&
              !_recoveringPayment &&
              !_cancellingPayment &&
              (pending == null || canRetry) &&
              (widget.previewProfile?.canReceivePayment ?? true) &&
              wallet?.state != WalletReadModelState.signedOut &&
              amount != null &&
              amountError == null;

          return ListView(
            padding: const EdgeInsets.fromLTRB(20, 18, 20, 32),
            children: [
              _DriverPaymentHeader(profile: widget.previewProfile),
              const SizedBox(height: 24),
              Text(
                wallet?.isFromCache == true && hasBalance
                    ? 'Last known wallet balance'
                    : 'Wallet balance',
                style: Theme.of(context).textTheme.labelLarge?.copyWith(
                  color: const Color(0xFF64748B),
                  fontWeight: FontWeight.w800,
                ),
              ),
              const SizedBox(height: 6),
              Text(
                hasBalance
                    ? formatNaira(wallet!.availableBalanceNaira)
                    : 'Unavailable',
                style: Theme.of(context).textTheme.headlineSmall?.copyWith(
                  color: Colors.black,
                  fontWeight: FontWeight.w900,
                ),
              ),
              if (!hasBalance || wallet!.isFromCache)
                const Text('Your balance will be checked when you pay.'),
              const SizedBox(height: 24),
              TextField(
                controller: _amountController,
                enabled: !_preparingPayment && !_paying,
                keyboardType: TextInputType.number,
                inputFormatters: [FilteringTextInputFormatter.digitsOnly],
                decoration: InputDecoration(
                  labelText: 'Amount',
                  prefixText: '₦ ',
                  errorText: amount == null ? null : amountError,
                  border: const OutlineInputBorder(),
                ),
              ),
              const SizedBox(height: 12),
              Text(
                'Minimum ${formatNaira(kMinQrPaymentNaira)}. Maximum ${formatNaira(kMaxQrPaymentNaira)}.',
                style: Theme.of(context).textTheme.bodySmall?.copyWith(
                  color: const Color(0xFF64748B),
                  fontWeight: FontWeight.w700,
                ),
              ),
              if (_errorMessage != null) ...[
                const SizedBox(height: 18),
                Text(
                  _errorMessage!,
                  style: Theme.of(context).textTheme.bodyMedium?.copyWith(
                    color: const Color(0xFFB42318),
                    fontWeight: FontWeight.w800,
                  ),
                ),
              ],
              if (pending != null) ...[
                const SizedBox(height: 18),
                Text(
                  'A previous payment of ${formatNaira(pending.amountNaira)} is still being checked.',
                ),
                TextButton(
                  onPressed: _cancellingPayment || _paying || _preparingPayment
                      ? null
                      : () => unawaited(_cancelPendingPayment(pending)),
                  child: const Text('Cancel if unpaid'),
                ),
              ],
              const SizedBox(height: 28),
              SizedBox(
                height: 58,
                child: FilledButton(
                  onPressed: canPay ? () => unawaited(_pay(wallet)) : null,
                  style: FilledButton.styleFrom(
                    backgroundColor: UnirideTheme.splashBlueTop,
                    foregroundColor: Colors.white,
                  ),
                  child: _paying
                      ? const SizedBox(
                          width: 24,
                          height: 24,
                          child: CircularProgressIndicator(
                            strokeWidth: 3,
                            color: Colors.white,
                          ),
                        )
                      : Text(canRetry ? 'Retry Payment' : 'Pay Now'),
                ),
              ),
              if (widget.onTopUp != null) ...[
                const SizedBox(height: 12),
                OutlinedButton(
                  onPressed: widget.onTopUp,
                  child: const Text('Top Up Wallet'),
                ),
              ],
            ],
          );
        },
      ),
    );
  }

  int? _readAmount() {
    final raw = _amountController.text.trim();
    if (raw.isEmpty) return null;
    return int.tryParse(raw);
  }

  String? _amountValidationError(int? amount, WalletBalanceReadModel? wallet) {
    if (amount == null) return null;
    if (amount < kMinQrPaymentNaira) {
      return 'Minimum payment is ${formatNaira(kMinQrPaymentNaira)}.';
    }
    if (amount > kMaxQrPaymentNaira) {
      return 'Maximum payment is ${formatNaira(kMaxQrPaymentNaira)}.';
    }
    if (!_hasBalance(wallet) || wallet!.isFromCache) return null;
    final balance = wallet.availableBalanceNaira;
    final requiredBalance = amount + kQrPaymentServiceChargeNaira;
    if (requiredBalance > balance) {
      return 'Insufficient balance to cover service charge. The total debit is '
          '${formatNaira(requiredBalance)}, including a '
          '${formatNaira(kQrPaymentServiceChargeNaira)} service charge.';
    }
    return null;
  }

  bool _hasBalance(WalletBalanceReadModel? wallet) =>
      wallet?.state == WalletReadModelState.ready &&
      wallet!.hasAvailableBalance;
}

class _DriverPaymentHeader extends StatelessWidget {
  const _DriverPaymentHeader({this.profile});

  final DriverPaymentProfile? profile;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.all(18),
      decoration: BoxDecoration(
        color: const Color(0xFFF8FAFC),
        borderRadius: BorderRadius.circular(8),
        border: Border.all(color: const Color(0xFFE2E8F0)),
      ),
      child: Row(
        children: [
          CircleAvatar(
            radius: 28,
            backgroundColor: UnirideTheme.splashBlueTop.withValues(alpha: 0.1),
            backgroundImage: profile?.photoUrl == null
                ? null
                : NetworkImage(profile!.photoUrl!),
            child: profile?.photoUrl == null
                ? profile == null
                      ? const Icon(
                          Icons.person_rounded,
                          color: UnirideTheme.splashBlueTop,
                        )
                      : Text(
                          profile!.displayName.characters.first.toUpperCase(),
                          style: const TextStyle(
                            color: UnirideTheme.splashBlueTop,
                            fontWeight: FontWeight.w900,
                          ),
                        )
                : null,
          ),
          const SizedBox(width: 14),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  'Proceed with Payment',
                  // profile.displayName,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: Theme.of(context).textTheme.titleLarge?.copyWith(
                    color: Colors.black,
                    fontWeight: FontWeight.w900,
                  ),
                ),
                const SizedBox(height: 5),
                Text(
                  "Show the Driver the payment success message after payment.",
                  maxLines: 2,
                  overflow: TextOverflow.ellipsis,
                  style: Theme.of(context).textTheme.bodyMedium?.copyWith(
                    color: const Color(0xFF475569),
                    fontWeight: FontWeight.w700,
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

String formatNaira(int amount) {
  final raw = amount.toString();
  final buffer = StringBuffer();
  for (var i = 0; i < raw.length; i += 1) {
    final fromEnd = raw.length - i;
    buffer.write(raw[i]);
    if (fromEnd > 1 && fromEnd % 3 == 1) {
      buffer.write(',');
    }
  }
  return '₦$buffer';
}
