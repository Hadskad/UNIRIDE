import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import 'package:qr_flutter/qr_flutter.dart';

import '../../../app/uniride_theme.dart';
import '../../../services/driver_payment_qr_service.dart';
import '../../../services/driver_wallet_startup_coordinator.dart';
import '../../../services/wallet_read_model_service.dart';

class RiderReceivePaymentScreen extends StatelessWidget {
  const RiderReceivePaymentScreen({super.key});

  @override
  Widget build(BuildContext context) {
    return const Scaffold(
      backgroundColor: Colors.white,
      body: RiderReceivePaymentContent(),
    );
  }
}

class RiderReceivePaymentContent extends StatefulWidget {
  const RiderReceivePaymentContent({super.key, this.onGenerateQrCode});

  final VoidCallback? onGenerateQrCode;

  @override
  State<RiderReceivePaymentContent> createState() =>
      _RiderReceivePaymentContentState();
}

class _RiderReceivePaymentContentState
    extends State<RiderReceivePaymentContent> {
  DriverPaymentQrService? _service;
  WalletReadModelService? _walletReadModel;
  DriverWalletStartupCoordinator? _startup;
  Stream<List<QrPaymentReadModel>>? _receivedPaymentsStream;
  DriverPaymentQr? _qr;
  _DriverQrViewState _state = _DriverQrViewState.loading;
  String? _errorMessage;
  String? _disabledMessage;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    _startup = context.read<DriverWalletStartupCoordinator?>();
    final nextService = context.read<DriverPaymentQrService>();
    if (!identical(_service, nextService)) {
      _service = nextService;
      if (_startup == null) _loadQr();
    }

    final nextWalletReadModel = context.read<WalletReadModelService>();
    if (_startup == null && !identical(_walletReadModel, nextWalletReadModel)) {
      _walletReadModel = nextWalletReadModel;
      _receivedPaymentsStream = nextWalletReadModel
          .watchRecentReceivedQrPayments();
    }
  }

  Future<void> _loadQr() async {
    final startup = _startup;
    if (startup != null) {
      startup.refreshQrForUserIntent();
      return;
    }
    final service = _service;
    if (service == null) return;

    setState(() {
      _state = _DriverQrViewState.loading;
      _errorMessage = null;
      _disabledMessage = null;
    });

    try {
      final result = await service.lookupForCurrentDriver();
      if (!mounted) return;
      setState(() {
        _qr = result.profile;
        switch (result.status) {
          case DriverPaymentQrAvailabilityStatus.available:
            _state = _DriverQrViewState.ready;
          case DriverPaymentQrAvailabilityStatus.missing:
            _state = _DriverQrViewState.missing;
          case DriverPaymentQrAvailabilityStatus.disabled:
            _state = _DriverQrViewState.disabled;
            _disabledMessage =
                result.message ??
                'Receiving payments is currently unavailable.';
        }
      });
    } on DriverPaymentQrServiceException catch (error) {
      if (!mounted) return;
      setState(() {
        _state = _DriverQrViewState.error;
        _errorMessage = error.message;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _state = _DriverQrViewState.error;
        _errorMessage = 'Unable to load driver QR code.';
      });
    }
  }

  Future<void> _generateQr() async {
    final service = _service;
    if (service == null || _state == _DriverQrViewState.generating) return;
    final startupUserId = _startup?.state.userId;

    widget.onGenerateQrCode?.call();
    setState(() {
      _state = _DriverQrViewState.generating;
      _errorMessage = null;
      _disabledMessage = null;
    });

    try {
      final qr = await service.generateForCurrentDriver();
      if (!mounted) return;
      _startup?.recordGeneratedQr(qr);
      setState(() {
        _qr = qr;
        _state = _DriverQrViewState.ready;
      });
    } on DriverPaymentQrServiceException catch (error) {
      if (!mounted) return;
      setState(() {
        if (error.code == DriverPaymentQrService.disabledCode) {
          final startup = _startup;
          if (startup != null && startupUserId != null) {
            startup.recordQrResult(
              DriverPaymentQrLookupResult.disabled(message: error.message),
              expectedUserId: startupUserId,
            );
          }
          _state = _DriverQrViewState.disabled;
          _disabledMessage = error.message;
        } else {
          _state = _DriverQrViewState.missing;
          _errorMessage = error.message;
        }
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _state = _DriverQrViewState.missing;
        _errorMessage = 'Unable to generate driver QR code.';
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    return SafeArea(
      bottom: false,
      child: Column(
        children: [
          const SizedBox(height: 22),
          const Padding(
            padding: EdgeInsets.symmetric(horizontal: 32),
            child: _ReceivePaymentHeader(),
          ),
          Expanded(
            child: AnimatedSwitcher(
              duration: const Duration(milliseconds: 180),
              child: _buildBody(context),
            ),
          ),
        ],
      ),
    );
  }

  Widget _buildBody(BuildContext context) {
    final startup = context.watch<DriverWalletStartupCoordinator?>();
    if (startup != null) return _buildCoordinatedBody(startup.state);

    switch (_state) {
      case _DriverQrViewState.loading:
        return const _CenteredStatus(
          key: ValueKey('loading'),
          child: CircularProgressIndicator(strokeWidth: 3),
        );
      case _DriverQrViewState.ready:
        return _QrReadyView(
          key: const ValueKey('ready'),
          qr: _qr!,
          paymentsStream: _receivedPaymentsStream,
        );
      case _DriverQrViewState.error:
        return _ErrorView(
          key: const ValueKey('error'),
          message: _errorMessage ?? 'Unable to load driver QR code.',
          onRetry: _loadQr,
        );
      case _DriverQrViewState.disabled:
        return _DisabledView(
          key: const ValueKey('disabled'),
          message:
              _disabledMessage ??
              'Receiving payments is currently unavailable.',
        );
      case _DriverQrViewState.missing:
      case _DriverQrViewState.generating:
        return _GenerateQrView(
          key: const ValueKey('generate'),
          errorMessage: _errorMessage,
          isLoading: _state == _DriverQrViewState.generating,
          onGenerateQrCode: _generateQr,
        );
    }
  }

  Widget _buildCoordinatedBody(DriverWalletStartupState startup) {
    final result = startup.qrResult;
    if (result == null) {
      if (startup.qrError != null) {
        return _ErrorView(
          key: const ValueKey('error'),
          message: startup.qrError!,
          onRetry: _loadQr,
        );
      }
      return const _CenteredStatus(
        key: ValueKey('loading'),
        child: CircularProgressIndicator(strokeWidth: 3),
      );
    }

    switch (result.status) {
      case DriverPaymentQrAvailabilityStatus.available:
        return _QrReadyView(
          key: const ValueKey('ready'),
          qr: result.profile!,
          payments: startup.paymentReceipts,
          paymentsLoading:
              startup.receivedPayments == null && startup.paymentsError == null,
          paymentsServerConfirmed: startup.paymentsServerConfirmed,
          paymentsError: startup.paymentsError,
          verificationMessage: startup.qrServerConfirmed
              ? null
              : startup.qrError ?? 'Updating payment QR...',
          onRetryVerification:
              !startup.qrServerConfirmed && startup.qrError != null
              ? _loadQr
              : null,
        );
      case DriverPaymentQrAvailabilityStatus.missing:
        return _GenerateQrView(
          key: const ValueKey('generate'),
          errorMessage: _errorMessage,
          isLoading: _state == _DriverQrViewState.generating,
          onGenerateQrCode: _generateQr,
        );
      case DriverPaymentQrAvailabilityStatus.disabled:
        return _DisabledView(
          key: const ValueKey('disabled'),
          message:
              result.message ?? 'Receiving payments is currently unavailable.',
        );
    }
  }
}

enum _DriverQrViewState { loading, ready, missing, generating, disabled, error }

class _ReceivePaymentHeader extends StatelessWidget {
  const _ReceivePaymentHeader();

  @override
  Widget build(BuildContext context) {
    return SizedBox(
      height: 64,
      child: Center(
        child: Text(
          'Receive Payment',
          maxLines: 1,
          overflow: TextOverflow.ellipsis,
          textAlign: TextAlign.center,
          style: Theme.of(context).textTheme.headlineSmall?.copyWith(
            color: Colors.black,
            fontSize: 28,
            fontWeight: FontWeight.w900,
            height: 1,
          ),
        ),
      ),
    );
  }
}

class _QrReadyView extends StatelessWidget {
  const _QrReadyView({
    super.key,
    required this.qr,
    this.paymentsStream,
    this.payments,
    this.paymentsLoading = false,
    this.paymentsServerConfirmed,
    this.paymentsError,
    this.verificationMessage,
    this.onRetryVerification,
  });

  final DriverPaymentQr qr;
  final Stream<List<QrPaymentReadModel>>? paymentsStream;
  final List<QrPaymentReadModel>? payments;
  final bool paymentsLoading;
  final bool? paymentsServerConfirmed;
  final String? paymentsError;
  final String? verificationMessage;
  final VoidCallback? onRetryVerification;

  @override
  Widget build(BuildContext context) {
    return SingleChildScrollView(
      padding: const EdgeInsets.fromLTRB(28, 30, 28, 40),
      child: Column(
        children: [
          _DriverQrCard(qr: qr),
          if (verificationMessage != null) ...[
            const SizedBox(height: 10),
            Text(
              verificationMessage!,
              textAlign: TextAlign.center,
              style: Theme.of(context).textTheme.bodySmall?.copyWith(
                color: const Color(0xFF555A60),
                fontWeight: FontWeight.w600,
              ),
            ),
            if (onRetryVerification != null)
              TextButton(
                onPressed: onRetryVerification,
                child: const Text('Try Again'),
              ),
          ],
          if (qr.paymentCode != null) ...[
            const SizedBox(height: 16),
            _PaymentCodePanel(paymentCode: qr.paymentCode!),
          ],
          const SizedBox(height: 20),
          Text(
            qr.displayName,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            textAlign: TextAlign.center,
            style: Theme.of(context).textTheme.titleLarge?.copyWith(
              color: Colors.black,
              fontWeight: FontWeight.w900,
            ),
          ),
          const SizedBox(height: 8),
          _DriverProfileMeta(qr: qr),
          const SizedBox(height: 28),
          _RecentQrPayments(
            stream: paymentsStream,
            payments: payments,
            isLoading: paymentsLoading,
            isServerConfirmed: paymentsServerConfirmed,
            errorMessage: paymentsError,
          ),
        ],
      ),
    );
  }
}

class _RecentQrPayments extends StatelessWidget {
  const _RecentQrPayments({
    this.stream,
    this.payments,
    this.isLoading = false,
    this.isServerConfirmed,
    this.errorMessage,
  });

  final Stream<List<QrPaymentReadModel>>? stream;
  final List<QrPaymentReadModel>? payments;
  final bool isLoading;
  final bool? isServerConfirmed;
  final String? errorMessage;

  @override
  Widget build(BuildContext context) {
    final resolvedPayments = payments;
    if (resolvedPayments != null) {
      return _RecentQrPaymentsList(
        payments: resolvedPayments,
        isLoading: isLoading,
        isServerConfirmed: isServerConfirmed,
        errorMessage: errorMessage,
      );
    }
    final paymentsStream = stream;
    if (paymentsStream == null) return const SizedBox.shrink();

    return StreamBuilder<List<QrPaymentReadModel>>(
      stream: paymentsStream,
      builder: (context, snapshot) {
        return _RecentQrPaymentsList(
          payments: snapshot.data ?? const <QrPaymentReadModel>[],
          isLoading:
              snapshot.connectionState == ConnectionState.waiting &&
              !snapshot.hasData,
        );
      },
    );
  }
}

class _RecentQrPaymentsList extends StatelessWidget {
  const _RecentQrPaymentsList({
    required this.payments,
    this.isLoading = false,
    this.isServerConfirmed,
    this.errorMessage,
  });

  final List<QrPaymentReadModel> payments;
  final bool isLoading;
  final bool? isServerConfirmed;
  final String? errorMessage;

  @override
  Widget build(BuildContext context) {
    final freshnessMessage = _paymentFreshnessMessage(
      hasPayments: payments.isNotEmpty,
      isLoading: isLoading,
      isServerConfirmed: isServerConfirmed,
      errorMessage: errorMessage,
    );
    if (payments.isEmpty && freshnessMessage == null) {
      return const SizedBox.shrink();
    }
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Text(
          'Recent payments',
          style: Theme.of(context).textTheme.titleMedium?.copyWith(
            color: Colors.black,
            fontWeight: FontWeight.w900,
          ),
        ),
        if (freshnessMessage != null) ...[
          const SizedBox(height: 10),
          _PaymentFreshnessBanner(
            message: freshnessMessage,
            hasError: errorMessage != null,
          ),
        ],
        if (payments.isEmpty && isServerConfirmed == true) ...[
          const SizedBox(height: 10),
          Text(
            'No recent payments yet.',
            style: Theme.of(context).textTheme.bodyMedium?.copyWith(
              color: const Color(0xFF64748B),
              fontWeight: FontWeight.w600,
            ),
          ),
        ],
        const SizedBox(height: 10),
        for (final payment in payments)
          Padding(
            key: ValueKey('received-payment-${payment.txId}'),
            padding: const EdgeInsets.only(bottom: 8),
            child: DecoratedBox(
              decoration: BoxDecoration(
                color: const Color(0xFFF8FAFC),
                borderRadius: BorderRadius.circular(8),
                border: Border.all(color: const Color(0xFFE2E8F0)),
              ),
              child: ListTile(
                dense: true,
                contentPadding: const EdgeInsets.symmetric(
                  horizontal: 14,
                  vertical: 8,
                ),
                title: Text(
                  _paymentTitle(payment),
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: Theme.of(context).textTheme.bodyMedium?.copyWith(
                    color: Colors.black,
                    fontWeight: FontWeight.w900,
                  ),
                ),
                subtitle: Text(
                  _paymentDetails(context, payment),
                  key: ValueKey('received-payment-details-${payment.txId}'),
                  maxLines: 2,
                  overflow: TextOverflow.ellipsis,
                ),
                trailing: Column(
                  mainAxisSize: MainAxisSize.min,
                  crossAxisAlignment: CrossAxisAlignment.end,
                  children: [
                    Text(
                      _formatNaira(payment.amountNaira),
                      style: Theme.of(context).textTheme.titleMedium?.copyWith(
                        color: UnirideTheme.splashBlueTop,
                        fontWeight: FontWeight.w900,
                      ),
                    ),
                    if (isServerConfirmed != null) ...[
                      const SizedBox(height: 3),
                      _PaymentFreshnessLabel(
                        isConfirmed: isServerConfirmed == true,
                      ),
                    ],
                  ],
                ),
              ),
            ),
          ),
      ],
    );
  }
}

class _PaymentFreshnessBanner extends StatelessWidget {
  const _PaymentFreshnessBanner({
    required this.message,
    required this.hasError,
  });

  final String message;
  final bool hasError;

  @override
  Widget build(BuildContext context) {
    return Semantics(
      liveRegion: true,
      child: DecoratedBox(
        decoration: BoxDecoration(
          color: hasError ? const Color(0xFFFEF3F2) : const Color(0xFFFFFAEB),
          borderRadius: BorderRadius.circular(8),
          border: Border.all(
            color: hasError ? const Color(0xFFFECACA) : const Color(0xFFFDE68A),
          ),
        ),
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
          child: Row(
            children: [
              Icon(
                hasError ? Icons.cloud_off_outlined : Icons.sync_rounded,
                size: 18,
                color: hasError
                    ? const Color(0xFFB42318)
                    : const Color(0xFF92400E),
              ),
              const SizedBox(width: 8),
              Expanded(
                child: Text(
                  message,
                  style: Theme.of(context).textTheme.bodySmall?.copyWith(
                    color: hasError
                        ? const Color(0xFFB42318)
                        : const Color(0xFF92400E),
                    fontWeight: FontWeight.w700,
                  ),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _PaymentFreshnessLabel extends StatelessWidget {
  const _PaymentFreshnessLabel({required this.isConfirmed});

  final bool isConfirmed;

  @override
  Widget build(BuildContext context) {
    return Text(
      isConfirmed ? 'Confirmed' : 'Previously loaded',
      style: Theme.of(context).textTheme.labelSmall?.copyWith(
        color: isConfirmed ? const Color(0xFF067647) : const Color(0xFF64748B),
        fontWeight: FontWeight.w800,
      ),
    );
  }
}

class _DriverQrCard extends StatelessWidget {
  const _DriverQrCard({required this.qr});

  final DriverPaymentQr qr;

  @override
  Widget build(BuildContext context) {
    return Container(
      width: double.infinity,
      constraints: const BoxConstraints(maxWidth: 330),
      padding: const EdgeInsets.all(18),
      decoration: BoxDecoration(
        color: Colors.white,
        borderRadius: BorderRadius.circular(8),
        border: Border.all(color: const Color(0xFFE2E8F0)),
        boxShadow: const [
          BoxShadow(
            color: Color(0x14000000),
            offset: Offset(0, 12),
            blurRadius: 28,
          ),
        ],
      ),
      child: AspectRatio(
        aspectRatio: 1,
        child: DecoratedBox(
          decoration: BoxDecoration(
            color: Colors.white,
            borderRadius: BorderRadius.circular(4),
          ),
          child: QrImageView(
            data: qr.qrPayload,
            version: QrVersions.auto,
            errorCorrectionLevel: QrErrorCorrectLevel.M,
            backgroundColor: Colors.white,
            errorStateBuilder: (context, error) => const Center(
              child: Padding(
                padding: EdgeInsets.all(16),
                child: Text(
                  'Unable to display this payment QR code.',
                  textAlign: TextAlign.center,
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class _DriverProfileMeta extends StatelessWidget {
  const _DriverProfileMeta({required this.qr});

  final DriverPaymentQr qr;

  @override
  Widget build(BuildContext context) {
    final items = <String>[
      if (qr.vehicleLabel != null) qr.vehicleLabel!,
      if (qr.plateNumberLast4 != null) 'Plate ending ${qr.plateNumberLast4}',
    ];
    if (items.isEmpty) return const SizedBox.shrink();

    return Text(
      items.join('  |  '),
      maxLines: 2,
      overflow: TextOverflow.ellipsis,
      textAlign: TextAlign.center,
      style: Theme.of(context).textTheme.bodyMedium?.copyWith(
        color: const Color(0xFF475569),
        fontWeight: FontWeight.w700,
      ),
    );
  }
}

class _PaymentCodePanel extends StatelessWidget {
  const _PaymentCodePanel({required this.paymentCode});

  final String paymentCode;

  @override
  Widget build(BuildContext context) {
    return DecoratedBox(
      decoration: BoxDecoration(
        color: const Color(0xFFF8FAFC),
        borderRadius: BorderRadius.circular(8),
        border: Border.all(color: const Color(0xFFE2E8F0)),
      ),
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
        child: Column(
          children: [
            Text(
              'Payment code',
              style: Theme.of(context).textTheme.labelLarge?.copyWith(
                color: const Color(0xFF475569),
                fontWeight: FontWeight.w700,
              ),
            ),
            const SizedBox(height: 6),
            Text(
              paymentCode,
              style: Theme.of(context).textTheme.headlineSmall?.copyWith(
                color: Colors.black,
                fontWeight: FontWeight.w900,
                letterSpacing: 0,
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _GenerateQrView extends StatelessWidget {
  const _GenerateQrView({
    super.key,
    required this.errorMessage,
    required this.isLoading,
    required this.onGenerateQrCode,
  });

  final String? errorMessage;
  final bool isLoading;
  final VoidCallback onGenerateQrCode;

  @override
  Widget build(BuildContext context) {
    return _CenteredStatus(
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 36),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            if (errorMessage != null) ...[
              Text(
                errorMessage!,
                textAlign: TextAlign.center,
                style: Theme.of(context).textTheme.bodyMedium?.copyWith(
                  color: const Color(0xFFB42318),
                  fontWeight: FontWeight.w700,
                ),
              ),
              const SizedBox(height: 18),
            ],
            _GenerateQrCodeButton(
              isLoading: isLoading,
              onPressed: isLoading ? null : onGenerateQrCode,
            ),
          ],
        ),
      ),
    );
  }
}

class _ErrorView extends StatelessWidget {
  const _ErrorView({super.key, required this.message, required this.onRetry});

  final String message;
  final VoidCallback onRetry;

  @override
  Widget build(BuildContext context) {
    return _CenteredStatus(
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 36),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Text(
              message,
              textAlign: TextAlign.center,
              style: Theme.of(context).textTheme.bodyMedium?.copyWith(
                color: const Color(0xFFB42318),
                fontWeight: FontWeight.w700,
              ),
            ),
            const SizedBox(height: 18),
            SizedBox(
              width: double.infinity,
              height: 54,
              child: OutlinedButton(
                onPressed: onRetry,
                child: const Text('Try Again'),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _DisabledView extends StatelessWidget {
  const _DisabledView({super.key, required this.message});

  final String message;

  @override
  Widget build(BuildContext context) {
    return _CenteredStatus(
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 36),
        child: Text(
          message,
          textAlign: TextAlign.center,
          style: Theme.of(context).textTheme.bodyLarge?.copyWith(
            color: const Color(0xFF475569),
            fontWeight: FontWeight.w800,
          ),
        ),
      ),
    );
  }
}

class _CenteredStatus extends StatelessWidget {
  const _CenteredStatus({super.key, required this.child});

  final Widget child;

  @override
  Widget build(BuildContext context) {
    return Center(child: child);
  }
}

class _GenerateQrCodeButton extends StatelessWidget {
  const _GenerateQrCodeButton({
    required this.isLoading,
    required this.onPressed,
  });

  final bool isLoading;
  final VoidCallback? onPressed;

  @override
  Widget build(BuildContext context) {
    return SizedBox(
      width: double.infinity,
      height: 76,
      child: FilledButton(
        onPressed: onPressed,
        style: FilledButton.styleFrom(
          backgroundColor: UnirideTheme.splashBlueTop,
          foregroundColor: Colors.white,
          disabledBackgroundColor: UnirideTheme.splashBlueTop.withValues(
            alpha: 0.62,
          ),
          disabledForegroundColor: Colors.white,
          elevation: 0,
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(17),
          ),
          textStyle: const TextStyle(fontSize: 30, fontWeight: FontWeight.w900),
        ),
        child: isLoading
            ? const SizedBox(
                width: 28,
                height: 28,
                child: CircularProgressIndicator(
                  strokeWidth: 3,
                  color: Colors.white,
                ),
              )
            : const FittedBox(
                fit: BoxFit.scaleDown,
                child: Text('Generate QR Code', maxLines: 1),
              ),
      ),
    );
  }
}

String? _paymentFreshnessMessage({
  required bool hasPayments,
  required bool isLoading,
  required bool? isServerConfirmed,
  required String? errorMessage,
}) {
  if (isServerConfirmed == true) return null;
  if (errorMessage != null) {
    return hasPayments
        ? 'Unable to check for new payments. Showing previously loaded payments.'
        : 'Unable to check for new payments.';
  }
  if (isLoading || isServerConfirmed == false) {
    return 'Checking for new payments…';
  }
  return null;
}

String _paymentTitle(QrPaymentReadModel payment) {
  final payerName = payment.fromUserName?.trim();
  return payerName == null || payerName.isEmpty
      ? 'Payment received'
      : 'Payment from $payerName';
}

String _paymentDetails(BuildContext context, QrPaymentReadModel payment) {
  final details = <String>[];
  final createdAt = payment.createdAt;
  if (createdAt != null) {
    final localDateTime = createdAt.toLocal();
    final localizations = MaterialLocalizations.of(context);
    final date = localizations.formatMediumDate(localDateTime);
    final time = localizations.formatTimeOfDay(
      TimeOfDay.fromDateTime(localDateTime),
    );
    details.add('$date, $time');
  }
  details.add('Ref ${_shortPaymentReference(payment.txId)}');
  return details.join(' • ');
}

String _shortPaymentReference(String transactionId) {
  final normalized = transactionId.trim();
  if (normalized.length <= 12) return normalized.toUpperCase();
  return normalized.substring(normalized.length - 8).toUpperCase();
}

String _formatNaira(int amount) {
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
