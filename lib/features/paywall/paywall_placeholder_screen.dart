import 'dart:async';

import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../app/uniride_theme.dart';
import '../../services/billing_service.dart';
import '../../services/firebase_services.dart';
import '../../services/ride_entitlement_service.dart';

class PaywallPlaceholderScreen extends StatefulWidget {
  const PaywallPlaceholderScreen({super.key});

  @override
  State<PaywallPlaceholderScreen> createState() =>
      _PaywallPlaceholderScreenState();
}

class _PaywallPlaceholderScreenState extends State<PaywallPlaceholderScreen>
    with WidgetsBindingObserver {
  bool _busy = false;
  bool _awaitingCheckoutReturn = false;
  String? _billingEmailHint;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    WidgetsBinding.instance.addPostFrameCallback((_) {
      unawaited(_primeBillingState());
    });
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed && _awaitingCheckoutReturn) {
      unawaited(_refreshEntitlementAfterCheckout());
    }
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final entitlement = context.watch<RideEntitlementService>().entitlement;
    final amountNaira = entitlement?.billingMonthlyAmountNaira ?? 1000;

    return Scaffold(
      backgroundColor: Colors.transparent,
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
          SafeArea(
            child: Center(
              child: SingleChildScrollView(
                padding: const EdgeInsets.fromLTRB(20, 24, 20, 24),
                child: ConstrainedBox(
                  constraints: const BoxConstraints(maxWidth: 420),
                  child: Container(
                    padding: const EdgeInsets.fromLTRB(22, 22, 22, 24),
                    decoration: BoxDecoration(
                      color: const Color(0xFF111318),
                      borderRadius: BorderRadius.circular(24),
                      border: Border.all(
                        color: Colors.white.withValues(alpha: 0.08),
                      ),
                      boxShadow: [
                        BoxShadow(
                          color: Colors.black.withValues(alpha: 0.28),
                          blurRadius: 24,
                          offset: const Offset(0, 14),
                        ),
                      ],
                    ),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        Text(
                          'Pro',
                          style: theme.textTheme.titleLarge?.copyWith(
                            color: Colors.white,
                            fontWeight: FontWeight.w700,
                          ),
                        ),
                        const SizedBox(height: 8),
                        RichText(
                          text: TextSpan(
                            children: [
                              TextSpan(
                                text: 'NGN ${_formatPlainAmount(amountNaira)}',
                                style: theme.textTheme.headlineMedium?.copyWith(
                                  color: Colors.white,
                                  fontWeight: FontWeight.w900,
                                ),
                              ),
                              TextSpan(
                                text: ' / month',
                                style: theme.textTheme.titleMedium?.copyWith(
                                  color: Colors.white.withValues(alpha: 0.7),
                                  fontWeight: FontWeight.w600,
                                ),
                              ),
                            ],
                          ),
                        ),
                        const SizedBox(height: 24),
                        SizedBox(
                          height: 54,
                          child: FilledButton(
                            onPressed: _busy
                                ? null
                                : () => _handleSubscribe(amountNaira),
                            style: FilledButton.styleFrom(
                              backgroundColor: Colors.white,
                              foregroundColor: Colors.black,
                              shape: RoundedRectangleBorder(
                                borderRadius: BorderRadius.circular(999),
                              ),
                              textStyle: const TextStyle(
                                fontWeight: FontWeight.w800,
                                fontSize: 16,
                              ),
                            ),
                            child: _busy
                                ? const SizedBox(
                                    width: 18,
                                    height: 18,
                                    child: CircularProgressIndicator(
                                      strokeWidth: 2.2,
                                    ),
                                  )
                                : const Text('Subscribe'),
                          ),
                        ),
                        const SizedBox(height: 22),
                        Text(
                          'To continue using Uniride, you are required to pay ${_formatPlainAmount(amountNaira)} monthly.\n'
                          '\n'
                          'For just ${_formatPlainAmount(amountNaira)} every month, you have unlimited access to the ease Uni Ride brings to you.\n'
                          '\n'
                          'Easily pay in Naira with multiple payment options!',
                          style: theme.textTheme.bodyLarge?.copyWith(
                            color: Colors.white,
                            fontWeight: FontWeight.w800,
                            height: 1.5,
                          ),
                        ),
                        const SizedBox(height: 14),
                        Text(
                          'Billing email is required at checkout.',
                          style: theme.textTheme.bodyMedium?.copyWith(
                            color: UnirideTheme.splashGold,
                            fontWeight: FontWeight.w700,
                          ),
                        ),
                      ],
                    ),
                  ),
                ),
              ),
            ),
          ),
        ],
      ),
    );
  }

  Future<void> _primeBillingState() async {
    final billing = context.read<BillingService>();
    final firebase = context.read<FirebaseServices?>();
    final fallbackEmail = firebase?.auth.currentUser?.email?.trim();

    try {
      final status = await billing.fetchStatus();
      if (!mounted) return;
      setState(() {
        _billingEmailHint =
            status.billingEmail ??
            (fallbackEmail?.isEmpty ?? true ? null : fallbackEmail);
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _billingEmailHint = fallbackEmail?.isEmpty ?? true
            ? null
            : fallbackEmail;
      });
    }
  }

  Future<void> _handleSubscribe(int amountNaira) async {
    final messenger = ScaffoldMessenger.of(context);
    final billing = context.read<BillingService>();
    final billingEmail = await _promptForBillingEmail(
      context,
      initialValue: _billingEmailHint,
    );
    if (!mounted || billingEmail == null) return;
    setState(() => _busy = true);

    try {
      final session = await billing.createSubscribeSession(
        billingEmail: billingEmail,
      );
      if (!mounted) return;

      final opened = await launchUrl(
        session.checkoutUrl,
        mode: LaunchMode.externalApplication,
      );
      if (!mounted) return;

      if (!opened) {
        messenger.showSnackBar(
          const SnackBar(
            content: Text(
              'Could not open Flutterwave checkout. Please try again.',
            ),
          ),
        );
        return;
      }

      setState(() {
        _billingEmailHint = billingEmail;
        _awaitingCheckoutReturn = true;
      });

      messenger.showSnackBar(
        SnackBar(
          content: Text(
            'Complete the NGN ${_formatPlainAmount(amountNaira)} payment, then return to Uniride.',
          ),
        ),
      );
    } on BillingServiceException catch (e) {
      if (!mounted) return;
      messenger.showSnackBar(SnackBar(content: Text(e.message)));
    } catch (_) {
      if (!mounted) return;
      messenger.showSnackBar(
        const SnackBar(
          content: Text('Could not start billing right now. Please try again.'),
        ),
      );
    } finally {
      if (mounted) {
        setState(() => _busy = false);
      }
    }
  }

  Future<void> _refreshEntitlementAfterCheckout() async {
    final navigator = Navigator.of(context);
    final entitlementService = context.read<RideEntitlementService>();
    final latest = await entitlementService.refresh(force: true);
    if (!mounted) return;

    final blocked = latest?.blocked ?? entitlementService.isBlocked;
    if (!blocked) {
      setState(() => _awaitingCheckoutReturn = false);
      if (navigator.canPop()) {
        navigator.pop();
      }
      return;
    }

    final billing = context.read<BillingService>();
    try {
      final status = await billing.fetchStatus();
      if (!mounted) return;
      if (status.hasActiveSubscription && navigator.canPop()) {
        navigator.pop();
        return;
      }
      setState(() {
        _billingEmailHint = status.billingEmail ?? _billingEmailHint;
      });
    } catch (_) {}
  }

  Future<String?> _promptForBillingEmail(
    BuildContext context, {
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
                      final parsed = _validateEmail(controller.text);
                      if (parsed == null) {
                        setDialogState(
                          () =>
                              validationError = 'Enter a valid email address.',
                        );
                        return;
                      }
                      Navigator.of(dialogContext).pop(parsed);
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
                    final parsed = _validateEmail(controller.text);
                    if (parsed == null) {
                      setDialogState(
                        () => validationError = 'Enter a valid email address.',
                      );
                      return;
                    }
                    Navigator.of(dialogContext).pop(parsed);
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
}
