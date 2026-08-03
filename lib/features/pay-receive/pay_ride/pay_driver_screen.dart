import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:provider/provider.dart';

import '../../../app/uniride_theme.dart';
import '../../wallet/widgets/wallet_pin_dialog.dart';
import '../../../services/student_qr_payment_service.dart';
import '../../../services/wallet_read_model_service.dart';

const int kMinQrPaymentNaira = 50;
const int kMaxQrPaymentNaira = 5000;
const Duration _minimumQuoteValidity = Duration(minutes: 1);

class PayDriverScreen extends StatefulWidget {
  const PayDriverScreen({
    super.key,
    required this.driverProfile,
    this.onTopUp,
    this.initialAmountNaira,
  });

  final DriverPaymentProfile driverProfile;
  final VoidCallback? onTopUp;
  final int? initialAmountNaira;

  @override
  State<PayDriverScreen> createState() => _PayDriverScreenState();
}

class _PayDriverScreenState extends State<PayDriverScreen> {
  final TextEditingController _amountController = TextEditingController();

  StudentQrPaymentService? _paymentService;
  WalletReadModelService? _walletService;
  Stream<WalletBalanceReadModel>? _walletStream;
  bool _loadingPinStatus = true;
  bool _pinSet = false;
  bool _paying = false;
  bool _recoveringPayment = false;
  bool _pendingPaymentBlocksNewPayment = false;
  bool _loadingQuote = false;
  QrPaymentQuote? _quote;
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
    final nextPaymentService = context.read<StudentQrPaymentService>();
    if (!identical(_paymentService, nextPaymentService)) {
      _paymentService = nextPaymentService;
      unawaited(_loadPinStatus());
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
    if (oldWidget.driverProfile.driverId != widget.driverProfile.driverId) {
      _quote = null;
      _errorMessage = null;
      unawaited(_recoverPendingPayment());
    }
  }

  @override
  void dispose() {
    _amountController
      ..removeListener(_handleAmountChanged)
      ..dispose();
    super.dispose();
  }

  Future<void> _loadPinStatus() async {
    final service = _paymentService;
    if (service == null) return;
    setState(() {
      _loadingPinStatus = true;
      _errorMessage = null;
    });

    try {
      final pinSet = await service.isWalletPinSet();
      if (!mounted) return;
      setState(() {
        _pinSet = pinSet;
        _loadingPinStatus = false;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _loadingPinStatus = false;
        _errorMessage = 'Unable to load wallet PIN status.';
      });
    }
  }

  void _handleAmountChanged() {
    if (!mounted) return;
    final amount = _readAmount();
    setState(() {
      if (_quote?.amountNaira != amount) _quote = null;
      _errorMessage = null;
    });
  }

  Future<QrPaymentQuote?> _quoteForPaymentIntent(int amount) async {
    final cachedQuote = _usableQuoteFor(amount);
    if (cachedQuote != null) return cachedQuote;
    final service = _paymentService;
    if (service == null || !_isAmountWithinLimits(amount)) return null;
    setState(() {
      _loadingQuote = true;
      _errorMessage = null;
    });
    try {
      final quote = await service.fetchPayDriverQuote(
        driverId: widget.driverProfile.driverId,
        amountNaira: amount,
      );
      if (!mounted) return null;
      if (_readAmount() != amount) {
        setState(() => _loadingQuote = false);
        return null;
      }
      setState(() {
        _quote = quote;
        _loadingQuote = false;
      });
      return quote;
    } on StudentQrPaymentException catch (error) {
      if (!mounted) return null;
      setState(() {
        _loadingQuote = false;
        _errorMessage = error.message;
      });
      return null;
    } catch (_) {
      if (!mounted) return null;
      setState(() {
        _loadingQuote = false;
        _errorMessage = 'Unable to load payment pricing.';
      });
      return null;
    }
  }

  Future<void> _recoverPendingPayment() async {
    final service = _paymentService;
    if (service == null || _recoveringPayment) return;
    setState(() => _recoveringPayment = true);
    try {
      final recovery = await service.recoverPendingQrPayment(
        driverId: widget.driverProfile.driverId,
      );
      if (!mounted) return;
      if (recovery == null) {
        setState(() {
          _recoveringPayment = false;
          _pendingPaymentBlocksNewPayment = false;
        });
        return;
      }

      final sameDriver =
          recovery.attempt.driverId == widget.driverProfile.driverId;
      if (sameDriver && _amountController.text.trim().isEmpty) {
        _amountController.text = recovery.attempt.amountNaira.toString();
      }

      if (recovery.isSuccessful && recovery.payment != null) {
        setState(() {
          _recoveringPayment = false;
          _errorMessage = null;
        });
        await _showSuccess(recovery.payment!);
        if (mounted) Navigator.of(context).pop();
        return;
      }

      if (recovery.isNotFound) {
        setState(() {
          _recoveringPayment = false;
          _pendingPaymentBlocksNewPayment = false;
          _errorMessage = sameDriver
              ? 'Previous payment was not completed. You can try again.'
              : null;
        });
        return;
      }

      setState(() {
        _recoveringPayment = false;
        _pendingPaymentBlocksNewPayment = !sameDriver;
        _errorMessage = sameDriver
            ? 'A previous payment is still being checked. Retry from this screen to safely reuse the same payment request.'
            : 'A previous QR payment is still being checked. Finish that payment before starting another.';
      });
    } catch (_) {
      if (!mounted) return;
      setState(() => _recoveringPayment = false);
    }
  }

  Future<void> _pay(WalletBalanceReadModel? wallet) async {
    final service = _paymentService;
    if (service == null || _paying || _loadingQuote) return;

    final amount = _readAmount();
    final validationError = _amountValidationError(amount, wallet, null);
    if (validationError != null || amount == null) {
      setState(() => _errorMessage = validationError);
      return;
    }
    final paymentAmount = amount;

    try {
      if (!_pinSet) {
        final setupPin = await _promptForPin(
          title: 'Set Wallet PIN',
          actionLabel: 'Set PIN',
        );
        if (setupPin == null) return;
        await service.setupWalletPin(setupPin);
        if (!mounted) return;
        setState(() => _pinSet = true);
      }

      final paymentQuote = await _quoteForPaymentIntent(paymentAmount);
      if (!mounted || paymentQuote == null) return;
      final quotedValidationError = _amountValidationError(
        paymentAmount,
        wallet,
        paymentQuote,
      );
      if (quotedValidationError != null) {
        setState(() => _errorMessage = quotedValidationError);
        return;
      }

      final confirmedPin = await _promptForPin(
        title: 'Confirm Payment',
        actionLabel: 'Pay Now',
        message:
            'Payment: ${formatNaira(paymentAmount)}\n'
            'Service charge: ${formatNaira(paymentQuote.serviceChargeAmountNaira)}\n'
            'Total wallet debit: ${formatNaira(paymentQuote.walletDebitAmountNaira)}\n\n'
            'Pay ${widget.driverProfile.displayName}?',
      );
      if (confirmedPin == null) return;

      setState(() {
        _paying = true;
        _errorMessage = null;
      });

      final result = await service.payDriverWithRecovery(
        driverId: widget.driverProfile.driverId,
        amountNaira: paymentAmount,
        pin: confirmedPin,
        quote: paymentQuote,
      );
      if (!mounted) return;
      await _showSuccess(result);
      if (mounted) Navigator.of(context).pop();
    } on QrPaymentStatusUnknownException catch (error) {
      if (!mounted) return;
      setState(() {
        _paying = false;
        _errorMessage = error.message;
      });
    } on StudentQrPaymentException catch (error) {
      if (!mounted) return;
      setState(() {
        _paying = false;
        _errorMessage = error.message;
        if (const {
          'INVALID_PRICING_QUOTE',
          'PRICING_QUOTE_CONFLICT',
          'PRICING_QUOTE_EXPIRED',
        }.contains(error.code)) {
          _quote = null;
        }
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _paying = false;
        _errorMessage = 'Unable to pay driver.';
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
      context: context,
      builder: (context) {
        return AlertDialog(
          title: const Text('Payment successful'),
          content: Text(
            '${formatNaira(result.amountNaira)} paid to ${widget.driverProfile.displayName}. ',
          ),
          actions: [
            FilledButton(
              onPressed: () => Navigator.of(context).pop(),
              child: const Text('Done'),
            ),
          ],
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
          final wallet = snapshot.data;
          final amount = _readAmount();
          final amountError = _amountValidationError(amount, wallet, null);
          final canPay =
              !_loadingPinStatus &&
              !_paying &&
              !_recoveringPayment &&
              !_loadingQuote &&
              !_pendingPaymentBlocksNewPayment &&
              widget.driverProfile.canReceivePayment &&
              amount != null &&
              amountError == null;

          return ListView(
            padding: const EdgeInsets.fromLTRB(20, 18, 20, 32),
            children: [
              _DriverPaymentHeader(profile: widget.driverProfile),
              const SizedBox(height: 24),
              Text(
                'Wallet balance',
                style: Theme.of(context).textTheme.labelLarge?.copyWith(
                  color: const Color(0xFF64748B),
                  fontWeight: FontWeight.w800,
                ),
              ),
              const SizedBox(height: 6),
              Text(
                formatNaira(wallet?.availableBalanceNaira ?? 0),
                style: Theme.of(context).textTheme.headlineSmall?.copyWith(
                  color: Colors.black,
                  fontWeight: FontWeight.w900,
                ),
              ),
              const SizedBox(height: 24),
              TextField(
                controller: _amountController,
                enabled: !_loadingQuote && !_paying,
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
              const SizedBox(height: 28),
              SizedBox(
                height: 58,
                child: FilledButton(
                  onPressed: canPay ? () => unawaited(_pay(wallet)) : null,
                  style: FilledButton.styleFrom(
                    backgroundColor: UnirideTheme.splashBlueTop,
                    foregroundColor: Colors.white,
                  ),
                  child: _paying || _loadingQuote
                      ? const SizedBox(
                          width: 24,
                          height: 24,
                          child: CircularProgressIndicator(
                            strokeWidth: 3,
                            color: Colors.white,
                          ),
                        )
                      : const Text('Pay Now'),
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

  bool _isAmountWithinLimits(int? amount) {
    return amount != null &&
        amount >= kMinQrPaymentNaira &&
        amount <= kMaxQrPaymentNaira;
  }

  QrPaymentQuote? _usableQuoteFor(int? amount) {
    final quote = _quote;
    if (amount == null || quote == null || quote.amountNaira != amount) {
      return null;
    }
    final minimumExpiry =
        DateTime.now().millisecondsSinceEpoch +
        _minimumQuoteValidity.inMilliseconds;
    return quote.expiresAtMs > minimumExpiry ? quote : null;
  }

  String? _amountValidationError(
    int? amount,
    WalletBalanceReadModel? wallet,
    QrPaymentQuote? quote,
  ) {
    if (amount == null) return null;
    if (amount < kMinQrPaymentNaira) {
      return 'Minimum payment is ${formatNaira(kMinQrPaymentNaira)}.';
    }
    if (amount > kMaxQrPaymentNaira) {
      return 'Maximum payment is ${formatNaira(kMaxQrPaymentNaira)}.';
    }
    final balance = wallet?.availableBalanceNaira ?? 0;
    final requiredBalance = quote?.walletDebitAmountNaira ?? amount;
    if (requiredBalance > balance) {
      if (quote != null) {
        return 'Insufficient wallet balance. The total debit is '
            '${formatNaira(quote.walletDebitAmountNaira)}, including a '
            '${formatNaira(quote.serviceChargeAmountNaira)} service charge.';
      }
      return 'Insufficient wallet balance.';
    }
    return null;
  }
}

class _DriverPaymentHeader extends StatelessWidget {
  const _DriverPaymentHeader({required this.profile});

  final DriverPaymentProfile profile;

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
            backgroundImage: profile.photoUrl == null
                ? null
                : NetworkImage(profile.photoUrl!),
            child: profile.photoUrl == null
                ? Text(
                    profile.displayName.characters.first.toUpperCase(),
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
                  profile.displayName,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: Theme.of(context).textTheme.titleLarge?.copyWith(
                    color: Colors.black,
                    fontWeight: FontWeight.w900,
                  ),
                ),
                const SizedBox(height: 5),
                Text(
                  _profileSubtitle(profile),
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

  String _profileSubtitle(DriverPaymentProfile profile) {
    final parts = <String>[
      if (profile.vehicleLabel != null) profile.vehicleLabel!,
      if (profile.plateNumberLast4 != null)
        'Plate ****${profile.plateNumberLast4}',
    ];
    return parts.isEmpty ? 'Driver payment profile' : parts.join(' | ');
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
