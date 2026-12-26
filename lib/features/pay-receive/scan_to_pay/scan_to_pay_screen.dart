import 'dart:async';
import 'dart:ui' show ImageFilter;

import 'package:flutter/material.dart';
import 'package:flutter/foundation.dart';
import 'package:provider/provider.dart';

import '../../../app/app_startup_coordinator.dart';
import '../../../app/startup_trace.dart';
import '../../../services/student_qr_payment_service.dart';
import '../../../services/google_code_scanner_service.dart';
import 'pay_driver_screen.dart';
import 'qr_scanner_screen.dart';
import '../../settings/settings_screen.dart';
import '../../student/student_bottom_nav_bar.dart';

class ScanToPayScreen extends StatefulWidget {
  const ScanToPayScreen({
    super.key,
    required this.walletBuilder,
    this.initialDriverId,
    this.initialAmountNaira,
    this.popOnPaymentFlowExit = false,
    this.showBottomNavigationBar = true,
    this.launchQrScannerOnOpen = false,
    this.googleCodeScannerGateway,
    this.isActive = true,
  });

  final WidgetBuilder walletBuilder;
  final String? initialDriverId;
  final int? initialAmountNaira;
  final bool popOnPaymentFlowExit;
  final bool showBottomNavigationBar;
  final bool launchQrScannerOnOpen;
  final GoogleCodeScannerGateway? googleCodeScannerGateway;
  final bool isActive;

  @override
  State<ScanToPayScreen> createState() => _ScanToPayScreenState();
}

class _ScanToPayScreenState extends State<ScanToPayScreen> {
  VoidCallback? _releasePaymentActivity;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    _updatePaymentActivity();
  }

  @override
  void didUpdateWidget(covariant ScanToPayScreen oldWidget) {
    super.didUpdateWidget(oldWidget);
    _updatePaymentActivity();
  }

  void _updatePaymentActivity() {
    if (widget.isActive) {
      _releasePaymentActivity ??= context
          .read<AppStartupCoordinator?>()
          ?.acquirePaymentActivity();
    } else {
      _releasePaymentActivity?.call();
      _releasePaymentActivity = null;
    }
  }

  @override
  void dispose() {
    _releasePaymentActivity?.call();
    super.dispose();
  }

  bool _resolvingDriverPayment = false;
  bool _attemptedInitialDriverStart = false;
  bool _scanLaunchInProgress = false;
  String? _scannerPreparationMessage;
  String? _entryErrorMessage;

  GoogleCodeScannerGateway get _googleCodeScannerGateway =>
      widget.googleCodeScannerGateway ??
      const MethodChannelGoogleCodeScannerGateway();

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      if (widget.launchQrScannerOnOpen) {
        unawaited(_openQrScanner());
      }
      unawaited(_tryInitialDriverPaymentStart());
    });
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      extendBody: true,
      backgroundColor: Colors.white,
      body: _ScanToPayView(
        resolvingDriverPayment: _resolvingDriverPayment,
        scannerPreparationMessage: _scannerPreparationMessage,
        entryErrorMessage: _entryErrorMessage,
        canRetryAssignedDriver: _hasInitialDriverId,
        onRetryAssignedDriver: _hasInitialDriverId && !_scanLaunchInProgress
            ? () => unawaited(_openPaymentForAssignedDriver())
            : null,
        onQrCodePressed: _resolvingDriverPayment || _scanLaunchInProgress
            ? null
            : () => unawaited(_openQrScanner()),
      ),
      bottomNavigationBar: widget.showBottomNavigationBar
          ? StudentBottomNavBar(
              current: StudentNavDestination.scanToPay,
              onDestinationSelected: (destination) =>
                  _onDestinationSelected(context, destination),
            )
          : null,
    );
  }

  bool get _hasInitialDriverId {
    final driverId = widget.initialDriverId?.trim();
    return driverId != null && driverId.isNotEmpty;
  }

  void _onDestinationSelected(
    BuildContext context,
    StudentNavDestination destination,
  ) {
    switch (destination) {
      case StudentNavDestination.home:
        Navigator.of(
          context,
        ).pushReplacement(MaterialPageRoute(builder: widget.walletBuilder));
        break;
      case StudentNavDestination.scanToPay:
        break;
      case StudentNavDestination.settings:
        Navigator.of(
          context,
        ).push(MaterialPageRoute(builder: (_) => const SettingsScreen()));
        break;
    }
  }

  Future<void> _tryInitialDriverPaymentStart() async {
    if (_attemptedInitialDriverStart || !_hasInitialDriverId) return;
    _attemptedInitialDriverStart = true;
    await _openPaymentForAssignedDriver();
  }

  Future<void> _openPaymentForAssignedDriver() async {
    final driverId = widget.initialDriverId?.trim();
    if (driverId == null || driverId.isEmpty) return;
    await _openPaymentForDriverId(
      driverId,
      initialAmountNaira: widget.initialAmountNaira,
      assignedDriverShortcut: true,
    );
  }

  Future<void> _openQrScanner() async {
    if (_scanLaunchInProgress || _resolvingDriverPayment) return;
    StartupTrace.event('Pay scanner requested');
    setState(() => _scanLaunchInProgress = true);

    try {
      if (_usesGoogleCodeScanner) {
        await _openGoogleQrScanner();
      } else {
        await _openCustomQrScannerAndContinue();
      }
    } finally {
      if (mounted) {
        setState(() => _scanLaunchInProgress = false);
      }
    }
  }

  bool get _usesGoogleCodeScanner =>
      !kIsWeb && defaultTargetPlatform == TargetPlatform.android;

  Future<void> _openGoogleQrScanner({
    bool allowRepair = true,
    bool allowModuleRetry = true,
  }) async {
    try {
      _setScannerPreparationMessage('Preparing Google scanner...');
      await _googleCodeScannerGateway.prepareScanner();
      StartupTrace.event('Google scanner module ready');
      if (!mounted) return;
      _setScannerPreparationMessage(null);
      final entry = await _googleCodeScannerGateway.scanQrCode();
      await _continueWithScannedEntry(entry);
    } on GoogleCodeScannerException catch (error) {
      _setScannerPreparationMessage(null);
      await _handleGoogleScannerFailure(
        error,
        allowRepair: allowRepair,
        allowModuleRetry: allowModuleRetry,
      );
    } catch (_) {
      _setScannerPreparationMessage(null);
      await _handleGoogleScannerFailure(
        _unknownGoogleScannerFailure,
        allowRepair: false,
        allowModuleRetry: false,
      );
    } finally {
      _setScannerPreparationMessage(null);
    }
  }

  void _setScannerPreparationMessage(String? message) {
    if (!mounted || _scannerPreparationMessage == message) return;
    setState(() => _scannerPreparationMessage = message);
  }

  Future<void> _handleGoogleScannerFailure(
    GoogleCodeScannerException error, {
    required bool allowRepair,
    required bool allowModuleRetry,
  }) async {
    if (!mounted) return;
    final choice = await showModalBottomSheet<_GoogleScannerFallbackChoice>(
      context: context,
      isScrollControlled: true,
      backgroundColor: Colors.white,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(24)),
      ),
      builder: (context) => _GoogleScannerFallbackSheet(
        failureKind: error.kind,
        canRepairPlayServices: allowRepair && error.canResolvePlayServices,
        canRetryGoogleScanner:
            allowModuleRetry &&
            error.kind == GoogleCodeScannerFailureKind.moduleUnavailable,
      ),
    );
    if (!mounted || choice == null) return;

    switch (choice) {
      case _GoogleScannerFallbackChoice.repairPlayServices:
        await _repairPlayServicesAndRetry();
        return;
      case _GoogleScannerFallbackChoice.retryGoogleScanner:
        await _retryGoogleScannerOnce();
        return;
      case _GoogleScannerFallbackChoice.customScanner:
        await _openCustomQrScannerAndContinue();
        return;
      case _GoogleScannerFallbackChoice.manualEntry:
        final entry = await _showManualPaymentCodeSheet();
        await _continueWithScannedEntry(entry);
        return;
    }
  }

  Future<void> _repairPlayServicesAndRetry() async {
    var repaired = false;
    try {
      repaired = await _googleCodeScannerGateway.makePlayServicesAvailable();
    } on GoogleCodeScannerException {
      repaired = false;
    } catch (_) {
      repaired = false;
    }
    if (!mounted) return;

    if (repaired) {
      await _openGoogleQrScanner(allowRepair: false, allowModuleRetry: true);
      return;
    }

    await _handleGoogleScannerFailure(
      const GoogleCodeScannerException(
        kind: GoogleCodeScannerFailureKind.playServicesUnavailable,
        code: 'play_services_unavailable',
        canResolvePlayServices: false,
      ),
      allowRepair: false,
      allowModuleRetry: false,
    );
  }

  Future<void> _retryGoogleScannerOnce() async {
    await _openGoogleQrScanner(allowRepair: true, allowModuleRetry: false);
  }

  Future<void> _openCustomQrScannerAndContinue() async {
    if (!mounted) return;
    final entry = await Navigator.of(
      context,
    ).push<String>(MaterialPageRoute(builder: (_) => const QrScannerScreen()));
    await _continueWithScannedEntry(entry);
  }

  Future<void> _continueWithScannedEntry(String? entry) async {
    if (!mounted) return;
    final value = entry?.trim();
    if (value == null || value.isEmpty) return;
    await _openPaymentForEntry(value);
  }

  Future<String?> _showManualPaymentCodeSheet() {
    return showModalBottomSheet<String>(
      context: context,
      isScrollControlled: true,
      backgroundColor: Colors.white,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(24)),
      ),
      builder: (context) => const _ManualPaymentCodeEntrySheet(),
    );
  }

  Future<void> _openPaymentForEntry(String entry) async {
    final normalizedEntry = entry.trim();
    if (_resolvingDriverPayment || normalizedEntry.isEmpty) return;

    final paymentService = context.read<StudentQrPaymentService>();
    try {
      final recipient = paymentService.parsePaymentRecipientEntry(
        normalizedEntry,
      );
      if (!mounted) return;

      setState(() => _entryErrorMessage = null);
      await _openPayment(recipient: recipient);
    } on StudentQrPaymentException catch (error) {
      if (!mounted) return;
      setState(() {
        _entryErrorMessage = error.message;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _entryErrorMessage = 'Invalid driver QR or payment code.';
      });
    }
  }

  Future<void> _openPaymentForDriverId(
    String driverId, {
    int? initialAmountNaira,
    bool assignedDriverShortcut = false,
  }) async {
    final normalizedDriverId = driverId.trim();
    if (_resolvingDriverPayment || normalizedDriverId.isEmpty) return;

    final paymentService = context.read<StudentQrPaymentService>();
    setState(() {
      _resolvingDriverPayment = true;
      _entryErrorMessage = null;
    });

    try {
      final profile = await paymentService.fetchDriverProfile(
        normalizedDriverId,
      );
      if (!mounted) return;

      await _openPayment(
        recipient: QrPaymentRecipient.driverId(profile.driverId),
        previewProfile: profile,
        initialAmountNaira: initialAmountNaira,
      );
    } on StudentQrPaymentException catch (error) {
      if (!mounted) return;
      setState(() {
        _resolvingDriverPayment = false;
        _entryErrorMessage = _entryErrorMessageFor(
          error,
          assignedDriverShortcut: assignedDriverShortcut,
        );
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _resolvingDriverPayment = false;
        _entryErrorMessage = assignedDriverShortcut
            ? 'Unable to load the assigned driver payment details. Try again or scan the driver QR code instead.'
            : 'Unable to load driver profile.';
      });
    }
  }

  Future<void> _openPayment({
    required QrPaymentRecipient recipient,
    DriverPaymentProfile? previewProfile,
    int? initialAmountNaira,
  }) async {
    if (_resolvingDriverPayment) {
      setState(() => _resolvingDriverPayment = false);
    }
    await Navigator.of(context).push<void>(
      MaterialPageRoute(
        builder: (_) => PayDriverScreen(
          recipient: recipient,
          previewProfile: previewProfile,
          initialAmountNaira: initialAmountNaira,
          onTopUp: () {
            Navigator.of(
              context,
            ).pushReplacement(MaterialPageRoute(builder: widget.walletBuilder));
          },
        ),
      ),
    );
    if (!mounted) return;

    if (widget.popOnPaymentFlowExit) {
      Navigator.of(context).pop();
    }
  }

  String _entryErrorMessageFor(
    StudentQrPaymentException error, {
    required bool assignedDriverShortcut,
  }) {
    if (!assignedDriverShortcut) {
      return error.message;
    }

    switch (error.code) {
      case 'DRIVER_PROFILE_NOT_FOUND':
      case 'DRIVER_PAYMENT_DISABLED':
        return 'Couldn\'t get the assigned driver payment details. Try again or scan the driver QR code instead.';
      default:
        return 'Unable to load the assigned driver payment details. Try again or scan the driver QR code instead.';
    }
  }
}

class _ScanToPayView extends StatelessWidget {
  const _ScanToPayView({
    required this.resolvingDriverPayment,
    required this.scannerPreparationMessage,
    required this.entryErrorMessage,
    required this.canRetryAssignedDriver,
    required this.onRetryAssignedDriver,
    required this.onQrCodePressed,
  });

  final bool resolvingDriverPayment;
  final String? scannerPreparationMessage;
  final String? entryErrorMessage;
  final bool canRetryAssignedDriver;
  final VoidCallback? onRetryAssignedDriver;
  final VoidCallback? onQrCodePressed;

  @override
  Widget build(BuildContext context) {
    return DecoratedBox(
      decoration: const BoxDecoration(
        gradient: LinearGradient(
          begin: Alignment.topLeft,
          end: Alignment.bottomRight,
          colors: [Color(0xFFFFFFFF), Color(0xFFF3F8FF)],
        ),
      ),
      child: SafeArea(
        bottom: false,
        child: LayoutBuilder(
          builder: (context, viewport) {
            final compact = viewport.maxWidth < 380;
            final horizontalPadding = compact ? 16.0 : 20.0;
            return ListView(
              key: const ValueKey('scan-to-pay-scroll-view'),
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
                        const _ScanToPayHeader(),
                        SizedBox(height: compact ? 30 : 38),
                        Text(
                          'Scan to pay',
                          style: Theme.of(context).textTheme.displaySmall
                              ?.copyWith(
                                color: const Color(0xFF061542),
                                fontWeight: FontWeight.w900,
                                fontSize: compact ? 27 : 32,
                                height: 1.05,
                                letterSpacing: -0.7,
                              ),
                        ),
                        const SizedBox(height: 10),
                        Text(
                          'Scan a driver’s DigiCamp QR code to pay quickly and securely.',
                          style: Theme.of(context).textTheme.titleLarge
                              ?.copyWith(
                                color: const Color(0xFF5F6688),
                                fontSize: compact ? 14 : 16,
                                fontWeight: FontWeight.w500,
                                height: 1.4,
                              ),
                        ),
                        if (resolvingDriverPayment) ...[
                          const SizedBox(height: 24),
                          const _PaymentLoadCard(),
                        ],
                        if (scannerPreparationMessage != null) ...[
                          const SizedBox(height: 24),
                          _PaymentLoadCard(message: scannerPreparationMessage!),
                        ],
                        if (entryErrorMessage != null) ...[
                          const SizedBox(height: 24),
                          _PaymentErrorCard(
                            message: entryErrorMessage!,
                            onRetryAssignedDriver: canRetryAssignedDriver
                                ? onRetryAssignedDriver
                                : null,
                          ),
                        ],
                        SizedBox(height: compact ? 26 : 32),
                        _PayActionCard(onPressed: onQrCodePressed),
                        const SizedBox(height: 18),
                        const _ScannerTipCard(),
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

class _ScanToPayHeader extends StatelessWidget {
  const _ScanToPayHeader();

  @override
  Widget build(BuildContext context) {
    return Row(
      key: const ValueKey('scan-to-pay-brand-header'),
      children: [
        ClipRRect(
          borderRadius: BorderRadius.circular(9),
          child: Image.asset(
            'assets/images/digicamp_logo.jpeg',
            width: 46,
            height: 46,
            fit: BoxFit.cover,
            filterQuality: FilterQuality.high,
          ),
        ),
        const SizedBox(width: 9),
        Flexible(
          child: FittedBox(
            fit: BoxFit.scaleDown,
            alignment: Alignment.centerLeft,
            child: Text(
              'DigiCamp',
              maxLines: 1,
              style: Theme.of(context).textTheme.headlineSmall?.copyWith(
                color: const Color(0xFF0754B5),
                fontWeight: FontWeight.w900,
                letterSpacing: -0.7,
              ),
            ),
          ),
        ),
        const SizedBox(width: 14),
        Container(
          width: 2,
          height: 38,
          decoration: BoxDecoration(
            color: const Color(0xFFBBD3F6),
            borderRadius: BorderRadius.circular(999),
          ),
        ),
        const SizedBox(width: 14),
        Flexible(
          child: Text(
            'Scan to Pay',
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: Theme.of(context).textTheme.titleMedium?.copyWith(
              color: const Color(0xFF061542),
              fontWeight: FontWeight.w800,
            ),
          ),
        ),
      ],
    );
  }
}

class _PaymentLoadCard extends StatelessWidget {
  const _PaymentLoadCard({this.message = 'Loading driver payment details...'});

  final String message;

  @override
  Widget build(BuildContext context) {
    return DecoratedBox(
      decoration: BoxDecoration(
        color: const Color(0xFFF8FAFC),
        borderRadius: BorderRadius.circular(22),
        border: Border.all(color: const Color(0xFFE2E8F0)),
      ),
      child: Padding(
        padding: const EdgeInsets.fromLTRB(18, 16, 18, 16),
        child: Row(
          children: [
            const SizedBox(
              width: 22,
              height: 22,
              child: CircularProgressIndicator(strokeWidth: 2.6),
            ),
            const SizedBox(width: 14),
            Expanded(
              child: Text(
                message,
                style: const TextStyle(
                  color: Color(0xFF0F172A),
                  fontSize: 14,
                  fontWeight: FontWeight.w700,
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _PaymentErrorCard extends StatelessWidget {
  const _PaymentErrorCard({
    required this.message,
    required this.onRetryAssignedDriver,
  });

  final String message;
  final VoidCallback? onRetryAssignedDriver;

  @override
  Widget build(BuildContext context) {
    return DecoratedBox(
      decoration: BoxDecoration(
        color: const Color(0xFFFFF7ED),
        borderRadius: BorderRadius.circular(22),
        border: Border.all(color: const Color(0xFFF59E0B)),
      ),
      child: Padding(
        padding: const EdgeInsets.fromLTRB(18, 16, 18, 16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              message,
              style: Theme.of(context).textTheme.bodyMedium?.copyWith(
                color: const Color(0xFF8A4B08),
                fontWeight: FontWeight.w700,
                height: 1.35,
              ),
            ),
            if (onRetryAssignedDriver != null) ...[
              const SizedBox(height: 12),
              OutlinedButton(
                onPressed: onRetryAssignedDriver,
                child: const Text('Try Assigned Driver Again'),
              ),
            ],
          ],
        ),
      ),
    );
  }
}

class _PayActionCard extends StatelessWidget {
  const _PayActionCard({required this.onPressed});

  final VoidCallback? onPressed;

  @override
  Widget build(BuildContext context) {
    final enabled = onPressed != null;
    return LayoutBuilder(
      builder: (context, constraints) {
        final compact = constraints.maxWidth < 380;
        final cardHeight = (constraints.maxWidth * 0.44).clamp(158.0, 230.0);
        final radius = compact ? 22.0 : 28.0;
        return Opacity(
          opacity: enabled ? 1 : 0.68,
          child: Container(
            key: const ValueKey('scan-to-pay-qr-action'),
            height: cardHeight,
            decoration: BoxDecoration(
              borderRadius: BorderRadius.circular(radius),
              boxShadow: const [
                BoxShadow(
                  color: Color(0x22004D9E),
                  blurRadius: 24,
                  offset: Offset(0, 12),
                ),
              ],
            ),
            child: Material(
              color: const Color(0xFFF7FAFF),
              borderRadius: BorderRadius.circular(radius),
              clipBehavior: Clip.antiAlias,
              child: InkWell(
                onTap: onPressed,
                child: Ink(
                  decoration: BoxDecoration(
                    borderRadius: BorderRadius.circular(radius),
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
                            fit: BoxFit.cover,
                            alignment: Alignment.center,
                            filterQuality: FilterQuality.high,
                          ),
                        ),
                      ),
                      const ColoredBox(color: Color(0x2AFFFFFF)),
                      Padding(
                        padding: EdgeInsets.symmetric(
                          horizontal: compact ? 14 : 22,
                          vertical: compact ? 18 : 22,
                        ),
                        child: Row(
                          children: [
                            Container(
                              width: compact ? 68 : 82,
                              height: compact ? 68 : 82,
                              decoration: BoxDecoration(
                                color: Colors.white.withValues(alpha: 0.94),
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
                            SizedBox(width: compact ? 13 : 20),
                            Expanded(
                              child: Column(
                                mainAxisSize: MainAxisSize.min,
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  Text(
                                    'Pay with QR Code',
                                    maxLines: 2,
                                    overflow: TextOverflow.ellipsis,
                                    style: Theme.of(context)
                                        .textTheme
                                        .headlineSmall
                                        ?.copyWith(
                                          color: const Color(0xFF061542),
                                          fontWeight: FontWeight.w900,
                                          fontSize: compact ? 20 : 25,
                                          height: 1.08,
                                        ),
                                  ),
                                  const SizedBox(height: 7),
                                  Text(
                                    'Open the secure scanner',
                                    maxLines: 2,
                                    overflow: TextOverflow.ellipsis,
                                    style: Theme.of(context)
                                        .textTheme
                                        .bodyMedium
                                        ?.copyWith(
                                          color: const Color(0xFF5F6688),
                                          fontSize: compact ? 12.5 : 15,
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
          ),
        );
      },
    );
  }
}

class _ScannerTipCard extends StatelessWidget {
  const _ScannerTipCard();

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.fromLTRB(16, 14, 16, 14),
      decoration: BoxDecoration(
        color: const Color(0xFFF7FBFF),
        borderRadius: BorderRadius.circular(18),
        border: Border.all(color: const Color(0xFFD8E8FA)),
      ),
      child: Row(
        children: [
          Container(
            width: 38,
            height: 38,
            decoration: BoxDecoration(
              color: const Color(0xFFE4F1FF),
              borderRadius: BorderRadius.circular(12),
            ),
            child: const Icon(
              Icons.center_focus_strong_rounded,
              color: Color(0xFF0754B5),
              size: 22,
            ),
          ),
          const SizedBox(width: 12),
          Expanded(
            child: Text(
              'Keep the entire driver QR code inside the scanner frame.',
              style: Theme.of(context).textTheme.bodyMedium?.copyWith(
                color: const Color(0xFF46536F),
                fontWeight: FontWeight.w600,
                height: 1.3,
              ),
            ),
          ),
        ],
      ),
    );
  }
}

class _ManualPaymentCodeEntrySheet extends StatefulWidget {
  const _ManualPaymentCodeEntrySheet();

  @override
  State<_ManualPaymentCodeEntrySheet> createState() =>
      _ManualPaymentCodeEntrySheetState();
}

class _ManualPaymentCodeEntrySheetState
    extends State<_ManualPaymentCodeEntrySheet> {
  late final TextEditingController _controller = TextEditingController();
  String? _errorText;

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  void _submit() {
    final normalized = _controller.text.trim().toLowerCase();
    if (!RegExp(r'^[a-z0-9]{5}$').hasMatch(normalized)) {
      setState(() {
        _errorText = 'Enter a valid 5-character payment code.';
      });
      return;
    }
    Navigator.of(context).pop(normalized);
  }

  @override
  Widget build(BuildContext context) {
    final bottomInset = MediaQuery.of(context).viewInsets.bottom;
    return Padding(
      padding: EdgeInsets.fromLTRB(20, 20, 20, 20 + bottomInset),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            'Enter payment code',
            style: Theme.of(context).textTheme.titleLarge?.copyWith(
              color: Colors.black,
              fontWeight: FontWeight.w900,
            ),
          ),
          const SizedBox(height: 8),
          Text(
            'Type the 5-character code shown below the driver QR.',
            style: Theme.of(context).textTheme.bodyMedium?.copyWith(
              color: const Color(0xFF475569),
              fontWeight: FontWeight.w600,
            ),
          ),
          const SizedBox(height: 18),
          TextField(
            controller: _controller,
            autofocus: true,
            textCapitalization: TextCapitalization.none,
            autocorrect: false,
            enableSuggestions: false,
            maxLength: 5,
            textInputAction: TextInputAction.done,
            onSubmitted: (_) => _submit(),
            decoration: InputDecoration(
              labelText: 'Payment code',
              hintText: 'a1b2c',
              errorText: _errorText,
              counterText: '',
            ),
          ),
          const SizedBox(height: 14),
          SizedBox(
            width: double.infinity,
            child: FilledButton(
              onPressed: _submit,
              style: FilledButton.styleFrom(
                minimumSize: const Size.fromHeight(52),
                shape: RoundedRectangleBorder(
                  borderRadius: BorderRadius.circular(14),
                ),
              ),
              child: const Text('Continue'),
            ),
          ),
        ],
      ),
    );
  }
}

const _unknownGoogleScannerFailure = GoogleCodeScannerException(
  kind: GoogleCodeScannerFailureKind.unknown,
  code: 'scanner_unknown',
  canResolvePlayServices: false,
);

enum _GoogleScannerFallbackChoice {
  repairPlayServices,
  retryGoogleScanner,
  customScanner,
  manualEntry,
}

class _GoogleScannerFallbackSheet extends StatelessWidget {
  const _GoogleScannerFallbackSheet({
    required this.failureKind,
    required this.canRepairPlayServices,
    required this.canRetryGoogleScanner,
  });

  final GoogleCodeScannerFailureKind failureKind;
  final bool canRepairPlayServices;
  final bool canRetryGoogleScanner;

  @override
  Widget build(BuildContext context) {
    final bottomInset = MediaQuery.of(context).viewInsets.bottom;
    return SafeArea(
      top: false,
      child: Padding(
        padding: EdgeInsets.fromLTRB(20, 20, 20, 20 + bottomInset),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                Expanded(
                  child: Text(
                    'Google scanner unavailable',
                    style: Theme.of(context).textTheme.titleLarge?.copyWith(
                      color: Colors.black,
                      fontWeight: FontWeight.w900,
                    ),
                  ),
                ),
                IconButton(
                  tooltip: 'Close',
                  onPressed: () => Navigator.of(context).pop(),
                  icon: const Icon(Icons.close_rounded),
                ),
              ],
            ),
            const SizedBox(height: 8),
            Text(
              _message,
              style: Theme.of(context).textTheme.bodyMedium?.copyWith(
                color: const Color(0xFF475569),
                fontWeight: FontWeight.w600,
                height: 1.35,
              ),
            ),
            const SizedBox(height: 20),
            if (canRepairPlayServices) ...[
              SizedBox(
                width: double.infinity,
                child: FilledButton.icon(
                  onPressed: () => Navigator.of(
                    context,
                  ).pop(_GoogleScannerFallbackChoice.repairPlayServices),
                  icon: const Icon(Icons.system_update_alt_rounded),
                  label: const Text('Update Google Play services'),
                ),
              ),
              const SizedBox(height: 10),
            ],
            if (canRetryGoogleScanner) ...[
              SizedBox(
                width: double.infinity,
                child: FilledButton.icon(
                  onPressed: () => Navigator.of(
                    context,
                  ).pop(_GoogleScannerFallbackChoice.retryGoogleScanner),
                  icon: const Icon(Icons.refresh_rounded),
                  label: const Text('Try Google scanner again'),
                ),
              ),
              const SizedBox(height: 10),
            ],
            SizedBox(
              width: double.infinity,
              child: OutlinedButton.icon(
                onPressed: () => Navigator.of(
                  context,
                ).pop(_GoogleScannerFallbackChoice.customScanner),
                icon: const Icon(Icons.qr_code_scanner_rounded),
                label: const Text('Use DigiCamp scanner'),
              ),
            ),
            const SizedBox(height: 10),
            SizedBox(
              width: double.infinity,
              child: TextButton.icon(
                onPressed: () => Navigator.of(
                  context,
                ).pop(_GoogleScannerFallbackChoice.manualEntry),
                icon: const Icon(Icons.keyboard_rounded),
                label: const Text('Enter payment code'),
              ),
            ),
          ],
        ),
      ),
    );
  }

  String get _message {
    return switch (failureKind) {
      GoogleCodeScannerFailureKind.playServicesUnavailable ||
      GoogleCodeScannerFailureKind.playServicesUpdateRequired =>
        'Google Play services must be installed, enabled, and up to date to use the Google scanner.',
      GoogleCodeScannerFailureKind.moduleUnavailable =>
        'The Google scanner may still be downloading. Keep this device online, wait a moment, then try again or continue without it.',
      GoogleCodeScannerFailureKind.permissionDenied =>
        'Google Play services could not access the camera. You can use DigiCamp\'s scanner instead.',
      GoogleCodeScannerFailureKind.unsupported =>
        'This device does not support Google Code Scanner. You can continue with another method.',
      GoogleCodeScannerFailureKind.busy =>
        'Another scanner task is still active. Close it or continue with another method.',
      GoogleCodeScannerFailureKind.pipelineFailure ||
      GoogleCodeScannerFailureKind.emptyResult ||
      GoogleCodeScannerFailureKind.unknown =>
        'Google Code Scanner could not complete the scan. You can continue with another method.',
    };
  }
}
