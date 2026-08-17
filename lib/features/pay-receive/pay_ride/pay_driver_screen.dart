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
const Duration _quotePrefetchDebounce = Duration(milliseconds: 450);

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
  Future<void>? _pinStatusRefresh;
  bool? _pinSet;
  bool _pinStatusVerified = false;
  bool _paying = false;
  bool _preparingPayment = false;
  bool _recoveringPayment = false;
  bool _pendingPaymentBlocksNewPayment = false;
  Timer? _quotePrefetchTimer;
  Future<QrPaymentQuote>? _quoteRequest;
  int? _quoteRequestAmount;
  String? _quoteRequestDriverId;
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
      _pinSet = nextPaymentService.readCachedWalletPinSet();
      _pinStatusVerified = false;
      _pinStatusRefresh = _loadPinStatus(nextPaymentService);
      unawaited(_recoverPendingPayment());
      _scheduleQuotePrefetch();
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
      _quotePrefetchTimer?.cancel();
      _quote = null;
      _errorMessage = null;
      unawaited(_recoverPendingPayment());
      _scheduleQuotePrefetch();
    }
  }

  @override
  void dispose() {
    _quotePrefetchTimer?.cancel();
    _amountController
      ..removeListener(_handleAmountChanged)
      ..dispose();
    super.dispose();
  }

  Future<void> _loadPinStatus(StudentQrPaymentService service) async {
    try {
      final pinSet = await service.isWalletPinSet();
      if (!mounted || !identical(_paymentService, service)) return;
      setState(() {
        _pinSet = pinSet;
        _pinStatusVerified = true;
      });
    } catch (_) {
      if (identical(_paymentService, service)) {
        _pinStatusRefresh = null;
      }
    }
  }

  void _handleAmountChanged() {
    if (!mounted) return;
    final amount = _readAmount();
    setState(() {
      if (_quote?.amountNaira != amount) _quote = null;
      _errorMessage = null;
    });
    _scheduleQuotePrefetch();
  }

  void _scheduleQuotePrefetch() {
    _quotePrefetchTimer?.cancel();
    final amount = _readAmount();
    if (_paymentService == null || !_isAmountWithinLimits(amount)) return;
    _quotePrefetchTimer = Timer(_quotePrefetchDebounce, () {
      if (!mounted || _readAmount() != amount) return;
      unawaited(_quoteForPaymentIntent(amount!, surfaceErrors: false));
    });
  }

  Future<QrPaymentQuote?> _quoteForPaymentIntent(
    int amount, {
    required bool surfaceErrors,
  }) async {
    final cachedQuote = _usableQuoteFor(amount);
    if (cachedQuote != null) return cachedQuote;
    final service = _paymentService;
    if (service == null || !_isAmountWithinLimits(amount)) return null;
    final driverId = widget.driverProfile.driverId;
    final existingRequest = _quoteRequest;
    final Future<QrPaymentQuote> request;
    if (existingRequest != null &&
        _quoteRequestAmount == amount &&
        _quoteRequestDriverId == driverId) {
      request = existingRequest;
    } else {
      request = service.fetchPayDriverQuote(
        driverId: driverId,
        amountNaira: amount,
      );
      _quoteRequest = request;
      _quoteRequestAmount = amount;
      _quoteRequestDriverId = driverId;
    }

    try {
      final quote = await request;
      if (!mounted) return null;
      if (_readAmount() != amount ||
          widget.driverProfile.driverId != driverId) {
        return null;
      }
      setState(() => _quote = quote);
      return quote;
    } on StudentQrPaymentException catch (error) {
      if (surfaceErrors && mounted && _readAmount() == amount) {
        setState(() => _errorMessage = error.message);
      }
      return null;
    } catch (_) {
      if (surfaceErrors && mounted && _readAmount() == amount) {
        setState(() {
          _errorMessage = 'Unable to load payment pricing.';
        });
      }
      return null;
    } finally {
      if (identical(_quoteRequest, request)) {
        _quoteRequest = null;
        _quoteRequestAmount = null;
        _quoteRequestDriverId = null;
      }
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
    if (service == null || _paying || _preparingPayment) return;

    final amount = _readAmount();
    final validationError = _amountValidationError(amount, wallet, null);
    if (validationError != null || amount == null) {
      setState(() => _errorMessage = validationError);
      return;
    }
    final paymentAmount = amount;
    _quotePrefetchTimer?.cancel();
    setState(() {
      _preparingPayment = true;
      _errorMessage = null;
    });

    try {
      if (_pinSet != true && !_pinStatusVerified) {
        _pinStatusRefresh ??= _loadPinStatus(service);
        await _pinStatusRefresh;
        if (!mounted) return;
      }
      if (_pinSet == null) {
        setState(() {
          _errorMessage =
              'Unable to verify wallet PIN status. Check your connection and try again.';
        });
        return;
      }
      if (_pinSet == false) {
        setState(() => _preparingPayment = false);
        final setupPin = await _promptForPin(
          title: 'Set Wallet PIN',
          actionLabel: 'Set PIN',
        );
        if (setupPin == null) return;
        setState(() => _preparingPayment = true);
        await service.setupWalletPin(setupPin);
        if (!mounted) return;
        setState(() {
          _pinSet = true;
          _pinStatusVerified = true;
        });
      }

      final paymentQuote = await _quoteForPaymentIntent(
        paymentAmount,
        surfaceErrors: true,
      );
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

      setState(() => _preparingPayment = false);
      final confirmedPin = await _promptForPin(
        title: 'Confirm Payment',
        actionLabel: 'Pay Now',
        message:
            'Payment: ${formatNaira(paymentAmount)}\n'
            'Service charge: ${formatNaira(paymentQuote.serviceChargeAmountNaira)}\n'
            'Total wallet debit: ${formatNaira(paymentQuote.walletDebitAmountNaira)}\n\n'
      );
      if (confirmedPin == null) return;

      setState(() {
        _preparingPayment = false;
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
        _preparingPayment = false;
        _paying = false;
        _errorMessage = error.message;
      });
    } on StudentQrPaymentException catch (error) {
      if (!mounted) return;
      setState(() {
        _preparingPayment = false;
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
        _preparingPayment = false;
        _paying = false;
        _errorMessage = 'Unable to pay driver.';
      });
    } finally {
      if (mounted && _preparingPayment) {
        setState(() => _preparingPayment = false);
      }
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
                  widget.driverProfile.displayName,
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
          final wallet = snapshot.data;
          final amount = _readAmount();
          final amountError = _amountValidationError(amount, wallet, null);
          final canPay =
              !_paying &&
              !_preparingPayment &&
              !_recoveringPayment &&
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
              const SizedBox(height: 28),
              SizedBox(
                height: 58,
                child: FilledButton(
                  onPressed: canPay ? () => unawaited(_pay(wallet)) : null,
                  style: FilledButton.styleFrom(
                    backgroundColor: UnirideTheme.splashBlueTop,
                    foregroundColor: Colors.white,
                  ),
                  child: _paying || _preparingPayment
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
