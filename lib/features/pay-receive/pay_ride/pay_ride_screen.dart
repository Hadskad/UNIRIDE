import 'dart:async';

import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../../../app/uniride_theme.dart';
import '../../../services/student_qr_payment_service.dart';
import 'pay_driver_screen.dart';
import 'qr_scanner_screen.dart';
import '../../settings/settings_screen.dart';
import '../../student/student_bottom_nav_bar.dart';
import '../../student/student_home.dart';

class PayRideScreen extends StatefulWidget {
  const PayRideScreen({
    super.key,
    required this.walletBuilder,
    this.initialDriverId,
    this.initialAmountNaira,
    this.popOnPaymentFlowExit = false,
    this.showBottomNavigationBar = true,
    this.launchQrScannerOnOpen = false,
  });

  final WidgetBuilder walletBuilder;
  final String? initialDriverId;
  final int? initialAmountNaira;
  final bool popOnPaymentFlowExit;
  final bool showBottomNavigationBar;
  final bool launchQrScannerOnOpen;

  @override
  State<PayRideScreen> createState() => _PayRideScreenState();
}

class _PayRideScreenState extends State<PayRideScreen> {
  bool _resolvingDriverPayment = false;
  bool _attemptedInitialDriverStart = false;
  String? _entryErrorMessage;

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
      body: _PayRideView(
        resolvingDriverPayment: _resolvingDriverPayment,
        entryErrorMessage: _entryErrorMessage,
        canRetryAssignedDriver: _hasInitialDriverId,
        onRetryAssignedDriver: _hasInitialDriverId
            ? () => unawaited(_openPaymentForAssignedDriver())
            : null,
        onQrCodePressed: _resolvingDriverPayment
            ? null
            : () => unawaited(_openQrScanner()),
        onPaymentCodePressed: _resolvingDriverPayment
            ? null
            : () => unawaited(_openManualPaymentCodeEntry()),
      ),
      bottomNavigationBar: widget.showBottomNavigationBar
          ? StudentBottomNavBar(
              current: StudentNavDestination.payRide,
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
      case StudentNavDestination.payRide:
        break;
      case StudentNavDestination.ride:
        Navigator.of(context).pushReplacement(
          MaterialPageRoute(
            builder: (_) => const StudentHome(
              initialDestination: StudentNavDestination.ride,
            ),
          ),
        );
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
    final entry = await Navigator.of(
      context,
    ).push<String>(MaterialPageRoute(builder: (_) => const QrScannerScreen()));
    if (!mounted) return;
    final value = entry?.trim();
    if (value == null || value.isEmpty) return;

    await _openPaymentForEntry(value);
  }

  Future<void> _openManualPaymentCodeEntry() async {
    final entry = await _showManualPaymentCodeSheet();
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
    setState(() {
      _resolvingDriverPayment = true;
      _entryErrorMessage = null;
    });

    try {
      final profile = await paymentService.resolveDriverProfileEntry(
        normalizedEntry,
      );
      if (!mounted) return;

      await _openPaymentWithProfile(profile);
    } on StudentQrPaymentException catch (error) {
      if (!mounted) return;
      setState(() {
        _resolvingDriverPayment = false;
        _entryErrorMessage = error.message;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _resolvingDriverPayment = false;
        _entryErrorMessage = 'Unable to load driver profile.';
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

      await _openPaymentWithProfile(
        profile,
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
            ? 'Unable to load the assigned driver payment details. Try again or use the driver QR code or payment code instead.'
            : 'Unable to load driver profile.';
      });
    }
  }

  Future<void> _openPaymentWithProfile(
    DriverPaymentProfile profile, {
    int? initialAmountNaira,
  }) async {
    setState(() => _resolvingDriverPayment = false);
    await Navigator.of(context).push<void>(
      MaterialPageRoute(
        builder: (_) => PayDriverScreen(
          driverProfile: profile,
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
        return 'Couldn\'t get the assigned driver payment details. Try again or use the driver QR code or payment code instead.';
      default:
        return 'Unable to load the assigned driver payment details. Try again or use the driver QR code or payment code instead.';
    }
  }
}

class _PayRideView extends StatelessWidget {
  const _PayRideView({
    required this.resolvingDriverPayment,
    required this.entryErrorMessage,
    required this.canRetryAssignedDriver,
    required this.onRetryAssignedDriver,
    required this.onQrCodePressed,
    required this.onPaymentCodePressed,
  });

  final bool resolvingDriverPayment;
  final String? entryErrorMessage;
  final bool canRetryAssignedDriver;
  final VoidCallback? onRetryAssignedDriver;
  final VoidCallback? onQrCodePressed;
  final VoidCallback? onPaymentCodePressed;

  @override
  Widget build(BuildContext context) {
    return SafeArea(
      bottom: false,
      child: ListView(
        padding: const EdgeInsets.fromLTRB(20, 15, 20, 120),
        children: [
          const _PayRideHeader(),
          const SizedBox(height: 40),
          Text(
            'Pay for your fare',
            style: Theme.of(context).textTheme.displaySmall?.copyWith(
              color: Colors.black,
              fontWeight: FontWeight.w900,
              fontSize: 25,
              height: 1.05,
            ),
          ),
          const SizedBox(height: 10),
          Text(
            'Easily and swiftly pay your fare.',
            style: Theme.of(context).textTheme.titleLarge?.copyWith(
              color: const Color(0xFF6B7280),
              fontSize: 15,
              fontWeight: FontWeight.w500,
              height: 1.25,
            ),
          ),
          if (resolvingDriverPayment) ...[
            const SizedBox(height: 24),
            const _PaymentLoadCard(),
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
          const SizedBox(height: 30),
          _PayActionCard(
            title: 'Pay with QR Code',
            icon: Icons.qr_code_scanner_rounded,
            onPressed: onQrCodePressed,
          ),
          const SizedBox(height: 14),
          _PayActionCard(
            title: 'Enter Payment Code',
            icon: Icons.keyboard_rounded,
            backgroundColor: const Color(0xFFF8FAFC),
            foregroundColor: const Color(0xFF0F172A),
            onPressed: onPaymentCodePressed,
          ),
        ],
      ),
    );
  }
}

class _PayRideHeader extends StatelessWidget {
  const _PayRideHeader();

  @override
  Widget build(BuildContext context) {
    return Center(
      child: Text(
        'Pay',
        style: Theme.of(context).textTheme.headlineSmall?.copyWith(
          color: Colors.black,
          fontWeight: FontWeight.w800,
        ),
      ),
    );
  }
}

class _PaymentLoadCard extends StatelessWidget {
  const _PaymentLoadCard();

  @override
  Widget build(BuildContext context) {
    return DecoratedBox(
      decoration: BoxDecoration(
        color: const Color(0xFFF8FAFC),
        borderRadius: BorderRadius.circular(22),
        border: Border.all(color: const Color(0xFFE2E8F0)),
      ),
      child: const Padding(
        padding: EdgeInsets.fromLTRB(18, 16, 18, 16),
        child: Row(
          children: [
            SizedBox(
              width: 22,
              height: 22,
              child: CircularProgressIndicator(strokeWidth: 2.6),
            ),
            SizedBox(width: 14),
            Expanded(
              child: Text(
                'Loading assigned driver payment details...',
                style: TextStyle(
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
  const _PayActionCard({
    required this.title,
    required this.icon,
    required this.onPressed,
    this.backgroundColor = UnirideTheme.splashBlueTop,
    this.foregroundColor = Colors.white,
  });

  final String title;
  final IconData icon;
  final VoidCallback? onPressed;
  final Color backgroundColor;
  final Color foregroundColor;

  @override
  Widget build(BuildContext context) {
    final enabled = onPressed != null;
    return Opacity(
      opacity: enabled ? 1 : 0.7,
      child: Material(
        color: backgroundColor,
        borderRadius: BorderRadius.circular(22),
        child: InkWell(
          borderRadius: BorderRadius.circular(22),
          onTap: onPressed,
          child: Padding(
            padding: const EdgeInsets.fromLTRB(20, 23, 20, 23),
            child: Row(
              children: [
                Container(
                  width: 48,
                  height: 48,
                  decoration: BoxDecoration(
                    color: foregroundColor.withValues(alpha: 0.08),
                    borderRadius: BorderRadius.circular(14),
                  ),
                  child: Icon(icon, color: foregroundColor, size: 28),
                ),
                const SizedBox(width: 18),
                Expanded(
                  child: Text(
                    title,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: Theme.of(context).textTheme.headlineSmall?.copyWith(
                      color: foregroundColor,
                      fontWeight: FontWeight.w700,
                      fontSize: 20,
                    ),
                  ),
                ),
                const SizedBox(width: 14),
                Icon(
                  Icons.arrow_forward_rounded,
                  color: foregroundColor,
                  size: 34,
                ),
              ],
            ),
          ),
        ),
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
