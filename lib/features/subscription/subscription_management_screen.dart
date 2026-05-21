import 'dart:async';

import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../app/uniride_theme.dart';
import '../../services/billing_service.dart';
import '../../services/ride_entitlement_service.dart';
import '../../ui/manual_retry_throttle.dart';

class SubscriptionManagementScreen extends StatefulWidget {
  const SubscriptionManagementScreen({super.key});

  @override
  State<SubscriptionManagementScreen> createState() =>
      _SubscriptionManagementScreenState();
}

class _SubscriptionManagementScreenState
    extends State<SubscriptionManagementScreen>
    with WidgetsBindingObserver {
  BillingStatus? _status;
  bool _loading = true;
  bool _busy = false;
  String? _error;
  bool _awaitingCheckoutReturn = false;
  late final ManualRetryController _loadStatusRetry = ManualRetryController();
  late final ManualRetryController _refreshStatusRetry =
      ManualRetryController();
  late final ManualRetryController _subscriptionRetry = ManualRetryController();

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _loadStatusRetry.addListener(_handleRetryStateChanged);
    _refreshStatusRetry.addListener(_handleRetryStateChanged);
    _subscriptionRetry.addListener(_handleRetryStateChanged);
    WidgetsBinding.instance.addPostFrameCallback((_) {
      unawaited(_loadStatus());
    });
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _loadStatusRetry.dispose();
    _refreshStatusRetry.dispose();
    _subscriptionRetry.dispose();
    super.dispose();
  }

  void _handleRetryStateChanged() {
    if (mounted) setState(() {});
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed && _awaitingCheckoutReturn) {
      unawaited(_refreshFromReturn());
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: Colors.transparent,
      appBar: AppBar(
        backgroundColor: UnirideTheme.splashBlueTop,
        foregroundColor: Colors.white,
        elevation: 0,
        surfaceTintColor: Colors.transparent,
        title: const Text(
          'SUBSCRIPTION',
          style: TextStyle(fontWeight: FontWeight.w900),
        ),
      ),
      body: Stack(
        fit: StackFit.expand,
        children: [
          const DecoratedBox(
            decoration: BoxDecoration(
              gradient: LinearGradient(
                begin: Alignment.topCenter,
                end: Alignment.bottomCenter,
                colors: [
                  UnirideTheme.splashBlueTop,
                  UnirideTheme.splashBlueBottom,
                ],
              ),
            ),
          ),
          SafeArea(top: false, child: _buildBody(context)),
        ],
      ),
    );
  }

  Widget _buildBody(BuildContext context) {
    if (_loading) {
      return const Center(
        child: CircularProgressIndicator(color: UnirideTheme.splashGold),
      );
    }

    if (_error != null) {
      return Center(
        child: Padding(
          padding: const EdgeInsets.all(20),
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 420),
            child: Card(
              shape: RoundedRectangleBorder(
                borderRadius: BorderRadius.circular(20),
              ),
              child: Padding(
                padding: const EdgeInsets.all(20),
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    const Icon(Icons.error_outline, size: 40),
                    const SizedBox(height: 12),
                    Text(
                      _error!,
                      textAlign: TextAlign.center,
                      style: Theme.of(context).textTheme.bodyLarge?.copyWith(
                        fontWeight: FontWeight.w700,
                      ),
                    ),
                    const SizedBox(height: 16),
                    FilledButton(
                      onPressed: _busy || !_loadStatusRetry.canRun
                          ? null
                          : () => unawaited(_runLoadStatusRetry()),
                      child: Text(_loadStatusRetry.buttonLabel('Retry')),
                    ),
                  ],
                ),
              ),
            ),
          ),
        ),
      );
    }

    final status =
        _status ??
        const BillingStatus(
          status: 'inactive',
          billingEmail: null,
          hasActiveSubscription: false,
          hasSubscriptionAccess: false,
          currentPeriodEnd: null,
          startedAt: null,
          cancelledAt: null,
          amountNaira: 1000,
        );

    final primaryLabel = _primaryActionFor(status);
    final retrySubscription = _isRetrySubscription(status);

    return ListView(
      padding: const EdgeInsets.fromLTRB(16, 18, 16, 20),
      children: [
        _PlanCard(status: status),
        const SizedBox(height: 14),
        _DetailsCard(status: status),
        const SizedBox(height: 14),
        _ActionCard(
          status: status,
          busy: _busy,
          onPrimaryPressed:
              primaryLabel == null ||
                  (retrySubscription && !_subscriptionRetry.canRun)
              ? null
              : () => _runPrimaryAction(status),
          onRefreshPressed: _busy || !_refreshStatusRetry.canRun
              ? null
              : () => unawaited(_runRefreshStatusRetry()),
          primaryLabel: retrySubscription
              ? _subscriptionRetry.buttonLabel(primaryLabel!)
              : primaryLabel,
          refreshLabel: _refreshStatusRetry.buttonLabel('Refresh Status'),
          primaryTone: _primaryToneFor(status),
        ),
      ],
    );
  }

  String? _primaryActionFor(BillingStatus status) {
    final normalized = status.status.trim().toLowerCase();
    if (normalized == 'active') return 'Cancel Subscription';
    if (normalized == 'pending') return null;
    if (normalized == 'cancelled' && status.hasSubscriptionAccess) return null;
    if (normalized == 'past_due') return 'Retry Subscription';
    if (normalized == 'cancelled' || normalized == 'inactive')
      return 'Subscribe';
    return 'Subscribe';
  }

  bool _isRetrySubscription(BillingStatus status) {
    return status.status.trim().toLowerCase() == 'past_due';
  }

  _PrimaryTone _primaryToneFor(BillingStatus status) {
    final normalized = status.status.trim().toLowerCase();
    if (normalized == 'active') return _PrimaryTone.destructive;
    return _PrimaryTone.primary;
  }

  Future<bool> _loadStatus() async {
    final billing = context.read<BillingService>();
    setState(() {
      _loading = true;
      _error = null;
    });

    try {
      final status = await billing.fetchStatus();
      if (!mounted) return false;
      setState(() {
        _status = status;
      });
      return true;
    } on BillingServiceException catch (e) {
      if (!mounted) return false;
      setState(() => _error = e.message);
      return false;
    } catch (_) {
      if (!mounted) return false;
      setState(() => _error = 'Could not load subscription details right now.');
      return false;
    } finally {
      if (mounted) {
        setState(() => _loading = false);
      }
    }
  }

  Future<void> _runLoadStatusRetry() async {
    await _loadStatusRetry.run(_loadStatus);
  }

  Future<void> _runRefreshStatusRetry() async {
    await _refreshStatusRetry.run(_refreshStatus);
  }

  Future<bool> _refreshStatus() async {
    final messenger = ScaffoldMessenger.of(context);
    final billing = context.read<BillingService>();
    setState(() => _busy = true);
    try {
      final status = await billing.refreshSubscription();
      if (!mounted) return false;
      await context.read<RideEntitlementService>().refresh(force: true);
      if (!mounted) return false;
      setState(() {
        _status = status;
        _error = null;
      });
      messenger.showSnackBar(
        const SnackBar(content: Text('Subscription status refreshed.')),
      );
      return true;
    } on BillingServiceException catch (e) {
      if (!mounted) return false;
      messenger.showSnackBar(SnackBar(content: Text(e.message)));
      return false;
    } catch (_) {
      if (!mounted) return false;
      messenger.showSnackBar(
        const SnackBar(
          content: Text('Could not refresh subscription right now.'),
        ),
      );
      return false;
    } finally {
      if (mounted) {
        setState(() => _busy = false);
      }
    }
  }

  Future<void> _runPrimaryAction(BillingStatus status) async {
    final normalized = status.status.trim().toLowerCase();
    if (normalized == 'active') {
      await _cancelSubscription();
      return;
    }
    if (_isRetrySubscription(status)) {
      await _subscriptionRetry.run(
        () => _startSubscribeFlow(
          status.amountNaira,
          initialEmail: status.billingEmail,
        ),
      );
      return;
    }
    await _startSubscribeFlow(
      status.amountNaira,
      initialEmail: status.billingEmail,
    );
  }

  Future<void> _cancelSubscription() async {
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (context) {
        return AlertDialog(
          title: const Text('Cancel renewal?'),
          content: const Text(
            'This stops future monthly renewal charges. Your current access remains active until the end of the paid period.',
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.of(context).pop(false),
              child: const Text('Keep subscription'),
            ),
            FilledButton(
              onPressed: () => Navigator.of(context).pop(true),
              child: const Text('Cancel renewal'),
            ),
          ],
        );
      },
    );

    if (confirmed != true || !mounted) return;

    final messenger = ScaffoldMessenger.of(context);
    final billing = context.read<BillingService>();
    setState(() => _busy = true);
    try {
      final status = await billing.cancelSubscription();
      if (!mounted) return;
      await context.read<RideEntitlementService>().refresh(force: true);
      if (!mounted) return;
      setState(() => _status = status);
      messenger.showSnackBar(
        const SnackBar(content: Text('Subscription renewal cancelled.')),
      );
    } on BillingServiceException catch (e) {
      if (!mounted) return;
      messenger.showSnackBar(SnackBar(content: Text(e.message)));
    } catch (_) {
      if (!mounted) return;
      messenger.showSnackBar(
        const SnackBar(
          content: Text('Could not cancel subscription right now.'),
        ),
      );
    } finally {
      if (mounted) {
        setState(() => _busy = false);
      }
    }
  }

  Future<bool> _startSubscribeFlow(
    int amountNaira, {
    String? initialEmail,
  }) async {
    final messenger = ScaffoldMessenger.of(context);
    final billing = context.read<BillingService>();
    final billingEmail = await _promptForBillingEmail(
      initialValue: initialEmail,
    );
    if (billingEmail == null || !mounted) return true;

    setState(() => _busy = true);
    try {
      final session = await billing.createSubscribeSession(
        billingEmail: billingEmail,
      );
      if (!mounted) return false;
      final opened = await launchUrl(
        session.checkoutUrl,
        mode: LaunchMode.externalApplication,
      );
      if (!mounted) return false;

      if (!opened) {
        messenger.showSnackBar(
          const SnackBar(
            content: Text(
              'Could not open Flutterwave checkout. Please try again.',
            ),
          ),
        );
        return false;
      }

      setState(() => _awaitingCheckoutReturn = true);
      messenger.showSnackBar(
        SnackBar(
          content: Text(
            'Complete the NGN ${_formatPlainAmount(amountNaira)} payment, then return to Uniride.',
          ),
        ),
      );
      return true;
    } on BillingServiceException catch (e) {
      if (!mounted) return false;
      messenger.showSnackBar(SnackBar(content: Text(e.message)));
      return false;
    } catch (_) {
      if (!mounted) return false;
      messenger.showSnackBar(
        const SnackBar(
          content: Text('Could not start billing right now. Please try again.'),
        ),
      );
      return false;
    } finally {
      if (mounted) {
        setState(() => _busy = false);
      }
    }
  }

  Future<void> _refreshFromReturn() async {
    final billing = context.read<BillingService>();
    final messenger = ScaffoldMessenger.of(context);
    setState(() => _awaitingCheckoutReturn = false);
    try {
      final status = await billing.refreshSubscription();
      if (!mounted) return;
      await context.read<RideEntitlementService>().refresh(force: true);
      if (!mounted) return;
      setState(() => _status = status);
      if (status.hasSubscriptionAccess) {
        messenger.showSnackBar(
          const SnackBar(content: Text('Subscription access updated.')),
        );
      }
    } catch (_) {}
  }

  Future<String?> _promptForBillingEmail({
    required String? initialValue,
  }) async {
    final controller = TextEditingController(text: initialValue ?? '');
    String? validationError;

    final result = await showDialog<String>(
      context: context,
      builder: (dialogContext) {
        return StatefulBuilder(
          builder: (context, setDialogState) {
            return AlertDialog(
              title: const Text('Billing Email'),
              content: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  const Text(
                    'Enter the email you want to use for your Flutterwave subscription.',
                  ),
                  const SizedBox(height: 12),
                  TextField(
                    controller: controller,
                    keyboardType: TextInputType.emailAddress,
                    autofocus: true,
                    decoration: InputDecoration(
                      hintText: 'name@example.com',
                      errorText: validationError,
                    ),
                    onSubmitted: (_) {
                      final next = _validateEmail(controller.text);
                      if (next == null) {
                        setDialogState(
                          () =>
                              validationError = 'Enter a valid email address.',
                        );
                        return;
                      }
                      Navigator.of(dialogContext).pop(next);
                    },
                  ),
                ],
              ),
              actions: [
                TextButton(
                  onPressed: () => Navigator.of(dialogContext).pop(),
                  child: const Text('Cancel'),
                ),
                FilledButton(
                  onPressed: () {
                    final next = _validateEmail(controller.text);
                    if (next == null) {
                      setDialogState(
                        () => validationError = 'Enter a valid email address.',
                      );
                      return;
                    }
                    Navigator.of(dialogContext).pop(next);
                  },
                  child: const Text('Continue'),
                ),
              ],
            );
          },
        );
      },
    );

    controller.dispose();
    return result;
  }

  String? _validateEmail(String value) {
    final email = value.trim().toLowerCase();
    if (email.isEmpty) return null;
    final pattern = RegExp(r'^[^\s@]+@[^\s@]+\.[^\s@]+$');
    return pattern.hasMatch(email) ? email : null;
  }

  static String _formatPlainAmount(int amountNaira) {
    final digits = amountNaira.abs().toString();
    final buffer = StringBuffer();
    for (var i = 0; i < digits.length; i++) {
      final indexFromRight = digits.length - i;
      buffer.write(digits[i]);
      if (indexFromRight > 1 && indexFromRight % 3 == 1) {
        buffer.write(',');
      }
    }
    final value = buffer.toString();
    return amountNaira < 0 ? '-$value' : value;
  }

  static String _formatEpochMs(BuildContext context, int? epochMs) {
    if (epochMs == null || epochMs <= 0) return '—';
    final date = DateTime.fromMillisecondsSinceEpoch(epochMs);
    final time = TimeOfDay.fromDateTime(date).format(context);
    final yyyy = date.year.toString().padLeft(4, '0');
    final mm = date.month.toString().padLeft(2, '0');
    final dd = date.day.toString().padLeft(2, '0');
    return '$yyyy-$mm-$dd • $time';
  }
}

class _PlanCard extends StatelessWidget {
  const _PlanCard({required this.status});

  final BillingStatus status;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final badge = _statusPresentation(status);

    return Card(
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(22)),
      child: Padding(
        padding: const EdgeInsets.all(18),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                Expanded(
                  child: Text(
                    'Uniride Pro',
                    style: theme.textTheme.titleLarge?.copyWith(
                      fontWeight: FontWeight.w900,
                    ),
                  ),
                ),
                Container(
                  padding: const EdgeInsets.symmetric(
                    horizontal: 12,
                    vertical: 8,
                  ),
                  decoration: BoxDecoration(
                    color: badge.background,
                    borderRadius: BorderRadius.circular(999),
                  ),
                  child: Text(
                    badge.label,
                    style: theme.textTheme.labelLarge?.copyWith(
                      color: badge.foreground,
                      fontWeight: FontWeight.w900,
                    ),
                  ),
                ),
              ],
            ),
            const SizedBox(height: 10),
            Text(
              'NGN ${_SubscriptionManagementScreenState._formatPlainAmount(status.amountNaira)} / month',
              style: theme.textTheme.headlineSmall?.copyWith(
                fontWeight: FontWeight.w900,
              ),
            ),
            const SizedBox(height: 8),
            Text(
              badge.description,
              style: theme.textTheme.bodyMedium?.copyWith(
                color: Colors.black.withValues(alpha: 0.7),
                fontWeight: FontWeight.w700,
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _DetailsCard extends StatelessWidget {
  const _DetailsCard({required this.status});

  final BillingStatus status;

  @override
  Widget build(BuildContext context) {
    final renewsLabel = status.status.trim().toLowerCase() == 'cancelled'
        ? 'Access until'
        : 'Renews on';

    return Card(
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(22)),
      child: Padding(
        padding: const EdgeInsets.all(18),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(
              'Details',
              style: Theme.of(
                context,
              ).textTheme.titleMedium?.copyWith(fontWeight: FontWeight.w900),
            ),
            const SizedBox(height: 14),
            _DetailRow(
              label: 'Billing email',
              value: status.billingEmail?.trim().isNotEmpty == true
                  ? status.billingEmail!
                  : '—',
            ),
            const SizedBox(height: 10),
            _DetailRow(
              label: 'Started on',
              value: _SubscriptionManagementScreenState._formatEpochMs(
                context,
                status.startedAt,
              ),
            ),
            const SizedBox(height: 10),
            _DetailRow(
              label: renewsLabel,
              value: _SubscriptionManagementScreenState._formatEpochMs(
                context,
                status.currentPeriodEnd,
              ),
            ),
            if (status.cancelledAt != null) ...[
              const SizedBox(height: 10),
              _DetailRow(
                label: 'Cancelled on',
                value: _SubscriptionManagementScreenState._formatEpochMs(
                  context,
                  status.cancelledAt,
                ),
              ),
            ],
          ],
        ),
      ),
    );
  }
}

class _ActionCard extends StatelessWidget {
  const _ActionCard({
    required this.status,
    required this.busy,
    required this.onPrimaryPressed,
    required this.onRefreshPressed,
    required this.primaryLabel,
    required this.refreshLabel,
    required this.primaryTone,
  });

  final BillingStatus status;
  final bool busy;
  final VoidCallback? onPrimaryPressed;
  final VoidCallback? onRefreshPressed;
  final String? primaryLabel;
  final String refreshLabel;
  final _PrimaryTone primaryTone;

  @override
  Widget build(BuildContext context) {
    final message = _statusPresentation(status).actionMessage;

    return Card(
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(22)),
      child: Padding(
        padding: const EdgeInsets.all(18),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(
              'Actions',
              style: Theme.of(
                context,
              ).textTheme.titleMedium?.copyWith(fontWeight: FontWeight.w900),
            ),
            const SizedBox(height: 10),
            Text(
              message,
              style: Theme.of(context).textTheme.bodyMedium?.copyWith(
                fontWeight: FontWeight.w700,
                color: Colors.black.withValues(alpha: 0.72),
              ),
            ),
            const SizedBox(height: 16),
            if (primaryLabel != null)
              SizedBox(
                height: 52,
                child: FilledButton(
                  onPressed: busy ? null : onPrimaryPressed,
                  style: FilledButton.styleFrom(
                    backgroundColor: primaryTone == _PrimaryTone.destructive
                        ? const Color(0xFFD32F2F)
                        : UnirideTheme.splashBlueTop,
                    foregroundColor: Colors.white,
                    shape: RoundedRectangleBorder(
                      borderRadius: BorderRadius.circular(16),
                    ),
                    textStyle: const TextStyle(fontWeight: FontWeight.w900),
                  ),
                  child: busy
                      ? const SizedBox(
                          width: 18,
                          height: 18,
                          child: CircularProgressIndicator(
                            strokeWidth: 2,
                            color: Colors.white,
                          ),
                        )
                      : Text(primaryLabel!),
                ),
              ),
            if (primaryLabel != null) const SizedBox(height: 10),
            SizedBox(
              height: 48,
              child: OutlinedButton(
                onPressed: busy ? null : onRefreshPressed,
                style: OutlinedButton.styleFrom(
                  foregroundColor: UnirideTheme.splashBlueTop,
                  side: const BorderSide(color: UnirideTheme.splashBlueTop),
                  shape: RoundedRectangleBorder(
                    borderRadius: BorderRadius.circular(16),
                  ),
                  textStyle: const TextStyle(fontWeight: FontWeight.w900),
                ),
                child: Text(refreshLabel),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _DetailRow extends StatelessWidget {
  const _DetailRow({required this.label, required this.value});

  final String label;
  final String value;

  @override
  Widget build(BuildContext context) {
    return Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        SizedBox(
          width: 110,
          child: Text(
            label,
            style: Theme.of(context).textTheme.bodyMedium?.copyWith(
              color: Colors.black.withValues(alpha: 0.65),
              fontWeight: FontWeight.w800,
            ),
          ),
        ),
        const SizedBox(width: 10),
        Expanded(
          child: Text(
            value,
            style: Theme.of(
              context,
            ).textTheme.bodyMedium?.copyWith(fontWeight: FontWeight.w800),
          ),
        ),
      ],
    );
  }
}

enum _PrimaryTone { primary, destructive }

class _StatusPresentation {
  const _StatusPresentation({
    required this.label,
    required this.description,
    required this.actionMessage,
    required this.background,
    required this.foreground,
  });

  final String label;
  final String description;
  final String actionMessage;
  final Color background;
  final Color foreground;
}

_StatusPresentation _statusPresentation(BillingStatus status) {
  final normalized = status.status.trim().toLowerCase();
  if (normalized == 'active') {
    return const _StatusPresentation(
      label: 'Active',
      description: 'Your subscription is active and recurring monthly.',
      actionMessage:
          'You can cancel renewal at any time. Your current paid access remains available until the end of the period.',
      background: Color(0xFFE8F5E9),
      foreground: Color(0xFF1B5E20),
    );
  }
  if (normalized == 'pending') {
    return const _StatusPresentation(
      label: 'Pending',
      description: 'Your payment is still being verified.',
      actionMessage: 'Use refresh after completing payment on Flutterwave.',
      background: Color(0xFFFFF8E1),
      foreground: Color(0xFF8D6E00),
    );
  }
  if (normalized == 'past_due') {
    return const _StatusPresentation(
      label: 'Past Due',
      description: 'Your latest renewal payment did not succeed.',
      actionMessage:
          'Retry the subscription payment to restore recurring access.',
      background: Color(0xFFFFF3E0),
      foreground: Color(0xFFB26A00),
    );
  }
  if (normalized == 'cancelled' && status.hasSubscriptionAccess) {
    return const _StatusPresentation(
      label: 'Cancelled',
      description:
          'Renewal is cancelled, but your current access remains active until the paid period ends.',
      actionMessage:
          'No further charges will occur unless you subscribe again after access ends.',
      background: Color(0xFFE3F2FD),
      foreground: Color(0xFF0D47A1),
    );
  }
  if (normalized == 'cancelled') {
    return const _StatusPresentation(
      label: 'Cancelled',
      description: 'Your subscription is cancelled and no longer active.',
      actionMessage: 'Subscribe again to restore unlimited access.',
      background: Color(0xFFF3E5F5),
      foreground: Color(0xFF6A1B9A),
    );
  }
  return const _StatusPresentation(
    label: 'Inactive',
    description: 'You do not have an active subscription.',
    actionMessage:
        'Subscribe to restore unlimited access once your free rides are exhausted.',
    background: Color(0xFFECEFF1),
    foreground: Color(0xFF37474F),
  );
}
