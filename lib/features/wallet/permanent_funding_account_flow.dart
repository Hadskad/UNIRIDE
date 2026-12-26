import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:provider/provider.dart';
import 'package:share_plus/share_plus.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../services/local_storage.dart';
import '../../services/permanent_funding_account_service.dart';

const Color _navy = Color(0xFF071B45);
const Color _blue = Color(0xFF0878E8);
const Color _muted = Color(0xFF6D7D9F);
const Color _outline = Color(0xFFB7CAE9);
const Color _surface = Color(0xFFFAFCFF);
final Uri _privacyPolicyUri = Uri.parse(
  'https://docs.google.com/document/d/e/2PACX-1vSDqHQ9L4tjLhfTtic7kBMaIso_dNzM5Gt2VWbOsRDykMMoukALLp0CSBmTOCaLbM6918YXiAXydT_3/pub',
);

Future<void> openPermanentFundingAccountFlow(
  BuildContext context, {
  PermanentFundingAccountSnapshot? initialAccount,
}) async {
  final service = context.read<PermanentFundingAccountService>();
  final cachedAccount = initialAccount?.isUsable == true
      ? initialAccount
      : await service.readCachedAccount();
  if (!context.mounted) return;
  if (cachedAccount?.isUsable == true) {
    await Navigator.of(context).push(
      MaterialPageRoute<void>(
        builder: (_) =>
            PermanentFundingAccountDetailsScreen(snapshot: cachedAccount!),
        fullscreenDialog: true,
      ),
    );
    return;
  }

  var dialogOpen = true;
  unawaited(
    showDialog<void>(
      context: context,
      barrierDismissible: false,
      builder: (_) => const _AccountLookupDialog(),
    ).whenComplete(() => dialogOpen = false),
  );
  try {
    final account = await service.getAccount();
    if (!context.mounted) return;
    if (dialogOpen) Navigator.of(context, rootNavigator: true).pop();
    final route = account.isUsable
        ? MaterialPageRoute<void>(
            builder: (_) =>
                PermanentFundingAccountDetailsScreen(snapshot: account),
            fullscreenDialog: true,
          )
        : MaterialPageRoute<void>(
            builder: (_) =>
                ActivatePermanentFundingAccountScreen(initialSnapshot: account),
            fullscreenDialog: true,
          );
    await Navigator.of(context).push(route);
  } on PermanentFundingAccountException catch (error) {
    if (!context.mounted) return;
    if (dialogOpen) Navigator.of(context, rootNavigator: true).pop();
    ScaffoldMessenger.of(
      context,
    ).showSnackBar(SnackBar(content: Text(error.message)));
  } catch (_) {
    if (!context.mounted) return;
    if (dialogOpen) Navigator.of(context, rootNavigator: true).pop();
    ScaffoldMessenger.of(context).showSnackBar(
      const SnackBar(
        content: Text('Could not load your funding account right now.'),
      ),
    );
  }
}

class ActivatePermanentFundingAccountScreen extends StatefulWidget {
  const ActivatePermanentFundingAccountScreen({
    required this.initialSnapshot,
    super.key,
  });

  final PermanentFundingAccountSnapshot initialSnapshot;

  @override
  State<ActivatePermanentFundingAccountScreen> createState() =>
      _ActivatePermanentFundingAccountScreenState();
}

class _ActivatePermanentFundingAccountScreenState
    extends State<ActivatePermanentFundingAccountScreen>
    with WidgetsBindingObserver {
  final _formKey = GlobalKey<FormState>();
  late final TextEditingController _nameController;
  late final TextEditingController _emailController;
  final _identityController = TextEditingController();
  late PermanentFundingAccountSnapshot _snapshot;
  bool _consentAccepted = false;
  bool _submitting = false;
  String? _error;
  Timer? _pollTimer;
  Timer? _retryTimer;
  DateTime? _retryAvailableAt;
  int _pollAttempt = 0;

  PermanentFundingAccountService get _service =>
      context.read<PermanentFundingAccountService>();

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _snapshot = widget.initialSnapshot;
    _nameController = TextEditingController(text: _snapshot.prefillFullName);
    _emailController = TextEditingController(text: _snapshot.prefillEmail);
    _applySnapshotRetryDelay(_snapshot);
    if (_snapshot.status == PermanentFundingAccountStatus.pending) {
      _schedulePoll();
    }
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed &&
        _snapshot.status == PermanentFundingAccountStatus.pending) {
      unawaited(_refreshStatus());
    }
  }

  void _schedulePoll() {
    _pollTimer?.cancel();
    final serverDelay = _snapshot.nextPollAfter;
    final fallbackSeconds = switch (_pollAttempt++) {
      0 => 4,
      1 => 8,
      2 => 15,
      _ => 30,
    };
    final delay = serverDelay > Duration.zero
        ? serverDelay
        : Duration(seconds: fallbackSeconds);
    _pollTimer = Timer(delay, _refreshStatus);
  }

  void _applySnapshotRetryDelay(PermanentFundingAccountSnapshot snapshot) {
    _retryTimer?.cancel();
    final retryAfter = snapshot.retryAfter;
    if (retryAfter == null) {
      _retryAvailableAt = null;
      return;
    }
    _retryAvailableAt = DateTime.now().add(retryAfter);
    _retryTimer = Timer(retryAfter, () {
      if (!mounted) return;
      setState(() => _retryAvailableAt = null);
    });
  }

  Future<void> _refreshStatus() async {
    try {
      final snapshot = await _service.getAccount(allowLocalCache: false);
      if (!mounted) return;
      if (snapshot.isUsable) {
        await Navigator.of(context).pushReplacement(
          MaterialPageRoute<void>(
            builder: (_) =>
                PermanentFundingAccountDetailsScreen(snapshot: snapshot),
          ),
        );
        return;
      }
      _applySnapshotRetryDelay(snapshot);
      setState(() {
        _snapshot = snapshot;
        _error = null;
      });
      if (snapshot.status == PermanentFundingAccountStatus.pending) {
        if (snapshot.phase != PermanentFundingAccountPhase.manualReview) {
          _schedulePoll();
        }
      }
    } catch (_) {
      if (mounted &&
          _snapshot.status == PermanentFundingAccountStatus.pending) {
        setState(() {
          _error =
              'We could not refresh the account status. We will keep checking.';
        });
        _schedulePoll();
      }
    }
  }

  Future<void> _submit() async {
    if (_submitting || !_formKey.currentState!.validate()) return;
    final retryAvailableAt = _retryAvailableAt;
    if (retryAvailableAt != null && DateTime.now().isBefore(retryAvailableAt)) {
      final seconds = retryAvailableAt.difference(DateTime.now()).inSeconds + 1;
      setState(
        () => _error = 'Please wait $seconds seconds before trying again.',
      );
      return;
    }
    if (!_consentAccepted) {
      setState(() => _error = 'Accept the privacy notice to continue.');
      return;
    }
    FocusManager.instance.primaryFocus?.unfocus();
    final identityNumber = _identityController.text.trim();
    setState(() {
      _submitting = true;
      _error = null;
    });
    try {
      final snapshot = await _service.activate(
        clientRequestId: PermanentFundingAccountService.createClientRequestId(),
        fullName: _nameController.text,
        email: _emailController.text,
        identityType: 'nin',
        identityNumber: identityNumber,
        consentVersion: _snapshot.consentVersion,
      );
      _identityController.clear();
      if (!mounted) return;
      if (snapshot.isUsable) {
        await Navigator.of(context).pushReplacement(
          MaterialPageRoute<void>(
            builder: (_) =>
                PermanentFundingAccountDetailsScreen(snapshot: snapshot),
          ),
        );
        return;
      }
      _applySnapshotRetryDelay(snapshot);
      setState(() => _snapshot = snapshot);
      if (snapshot.status == PermanentFundingAccountStatus.pending) {
        _schedulePoll();
      }
    } on PermanentFundingAccountException catch (error) {
      if (!mounted) return;
      final retryAfter = error.retryAfter;
      if (retryAfter != null) {
        _retryAvailableAt = DateTime.now().add(retryAfter);
        _retryTimer?.cancel();
        _retryTimer = Timer(retryAfter, () {
          if (!mounted) return;
          setState(() {
            _retryAvailableAt = null;
            if (_error == error.message) _error = null;
          });
        });
      }
      setState(() => _error = error.message);
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _error = 'We could not set up your account. Please try again.';
      });
    } finally {
      _identityController.clear();
      if (mounted) setState(() => _submitting = false);
    }
  }

  Future<void> _openPrivacyPolicy() async {
    var opened = false;
    try {
      opened = await launchUrl(
        _privacyPolicyUri,
        mode: LaunchMode.externalApplication,
      );
    } catch (_) {
      opened = false;
    }
    if (!opened && mounted) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Could not open the Privacy Policy.')),
      );
    }
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _pollTimer?.cancel();
    _retryTimer?.cancel();
    _nameController.dispose();
    _emailController.dispose();
    _identityController.clear();
    _identityController.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final status = _snapshot.status;
    final showForm =
        status == PermanentFundingAccountStatus.notActivated ||
        status == PermanentFundingAccountStatus.actionRequired ||
        status == PermanentFundingAccountStatus.deactivated;
    return _FundingScaffold(
      title: 'Activate Funding Account',
      child: showForm && !_submitting
          ? _buildForm(context)
          : _buildStatus(context, status),
    );
  }

  Widget _buildForm(BuildContext context) {
    if (!_snapshot.activationEnabled &&
        _snapshot.status == PermanentFundingAccountStatus.notActivated) {
      return const _StatusPanel(
        icon: Icons.build_circle_outlined,
        title: 'Setup is temporarily unavailable',
        message:
            'Permanent funding account activation is not available right now. Your other funding options still work.',
      );
    }
    final isSafeResume =
        _snapshot.userAction == PermanentFundingUserAction.reenterIdentity;
    return Center(
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 620),
        child: Form(
          key: _formKey,
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              const _HeroIcon(icon: Icons.account_balance_rounded),
              const SizedBox(height: 20),
              Text(
                isSafeResume
                    ? 'Resume your setup safely.'
                    : 'Set up once. Transfer anytime.',
                textAlign: TextAlign.center,
                style: Theme.of(context).textTheme.headlineMedium?.copyWith(
                  color: _navy,
                  fontSize: 31,
                  height: 1.08,
                  fontWeight: FontWeight.w900,
                  letterSpacing: -0.8,
                ),
              ),
              const SizedBox(height: 12),
              Text(
                isSafeResume
                    ? 'Re-enter the same NIN. DigiCamp will continue the original request without creating a duplicate.'
                    : 'Complete a quick verification to get your permanent DigiCamp funding account.',
                textAlign: TextAlign.center,
                style: TextStyle(color: _muted, fontSize: 16, height: 1.45),
              ),
              if (_snapshot.status ==
                  PermanentFundingAccountStatus.actionRequired) ...[
                const SizedBox(height: 18),
                _InlineMessage(
                  message:
                      _snapshot.message ??
                      'Check your details and submit a new verification request.',
                  isError: true,
                ),
              ],
              const SizedBox(height: 26),
              _FormCard(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    _FundingTextField(
                      controller: _nameController,
                      label: 'Full name',
                      hint: 'First and last name',
                      icon: Icons.person_outline_rounded,
                      textCapitalization: TextCapitalization.words,
                      enabled: !_submitting && !isSafeResume,
                      validator: (value) {
                        final normalized = value?.trim().replaceAll(
                          RegExp(r'\s+'),
                          ' ',
                        );
                        if (normalized == null ||
                            normalized.split(' ').length < 2) {
                          return 'Enter your first and last name.';
                        }
                        return null;
                      },
                    ),
                    const SizedBox(height: 18),
                    _FundingTextField(
                      controller: _emailController,
                      label: 'Email address (optional)',
                      hint: 'you@example.com',
                      icon: Icons.email_outlined,
                      keyboardType: TextInputType.emailAddress,
                      enabled: !_submitting && !isSafeResume,
                      validator: (value) {
                        final email = value?.trim() ?? '';
                        if (email.isNotEmpty &&
                            !RegExp(
                              r'^[^\s@]+@[^\s@]+\.[^\s@]+$',
                            ).hasMatch(email)) {
                          return 'Enter a valid email address.';
                        }
                        return null;
                      },
                    ),
                    const SizedBox(height: 7),
                    const Text(
                      'Payment receipts will be sent to your email, if provided.',
                      style: TextStyle(
                        color: _muted,
                        fontSize: 12.5,
                        height: 1.35,
                      ),
                    ),
                    Align(
                      alignment: Alignment.centerLeft,
                      child: TextButton(
                        key: const ValueKey(
                          'permanent-funding-continue-without-email',
                        ),
                        onPressed: _submitting || isSafeResume
                            ? null
                            : () {
                                _emailController.clear();
                                FocusScope.of(context).unfocus();
                              },
                        child: const Text('Continue without email'),
                      ),
                    ),
                    const SizedBox(height: 20),
                    const Text(
                      'Verify using',
                      style: TextStyle(
                        color: _navy,
                        fontWeight: FontWeight.w800,
                        fontSize: 15,
                      ),
                    ),
                    const SizedBox(height: 10),
                    const _IdentityMethodTile(),
                    const SizedBox(height: 18),
                    _FundingTextField(
                      controller: _identityController,
                      label: 'NIN number',
                      hint: '11-digit NIN',
                      icon: Icons.verified_user_outlined,
                      keyboardType: TextInputType.number,
                      obscureText: true,
                      enableSuggestions: false,
                      autocorrect: false,
                      enabled: !_submitting,
                      maxLength: 11,
                      inputFormatters: [FilteringTextInputFormatter.digitsOnly],
                      validator: (value) =>
                          RegExp(r'^[0-9]{11}$').hasMatch(value ?? '')
                          ? null
                          : 'Enter a valid 11-digit NIN.',
                    ),
                  ],
                ),
              ),
              const SizedBox(height: 18),
              _PrivacyCard(
                accepted: _consentAccepted,
                enabled: !_submitting,
                onChanged: (value) {
                  setState(() {
                    _consentAccepted = value;
                    if (value) _error = null;
                  });
                },
                onOpenPolicy: _openPrivacyPolicy,
              ),
              if (_error != null) ...[
                const SizedBox(height: 16),
                _InlineMessage(message: _error!, isError: true),
              ],
              const SizedBox(height: 24),
              _GradientButton(
                label: isSafeResume
                    ? 'Resume Funding Account Setup'
                    : _snapshot.userAction ==
                          PermanentFundingUserAction.editDetails
                    ? 'Try Again'
                    : 'Create My Funding Account',
                busyLabel: isSafeResume
                    ? 'Resuming your setup…'
                    : 'Creating your account…',
                icon: Icons.account_balance_rounded,
                busy: _submitting,
                onPressed: _submit,
              ),
            ],
          ),
        ),
      ),
    );
  }

  Widget _buildStatus(
    BuildContext context,
    PermanentFundingAccountStatus status,
  ) {
    if (_submitting ||
        (status == PermanentFundingAccountStatus.pending &&
            _snapshot.phase !=
                PermanentFundingAccountPhase.backgroundConfirmation &&
            _snapshot.phase != PermanentFundingAccountPhase.manualReview)) {
      return _StatusPanel(
        key: ValueKey('permanent-account-generating'),
        loading: true,
        icon: Icons.account_balance_rounded,
        title: 'Setting up your account',
        message:
            _snapshot.message ??
            "We're creating your permanent funding account. You won't need to do this again.",
        footnote: _error ?? 'Checking account status…',
      );
    }
    if (status == PermanentFundingAccountStatus.pending &&
        _snapshot.phase ==
            PermanentFundingAccountPhase.backgroundConfirmation) {
      return _StatusPanel(
        key: const ValueKey('permanent-account-background-confirmation'),
        icon: Icons.schedule_rounded,
        title: 'Still confirming your account',
        message:
            _snapshot.message ??
            'We are still confirming your funding account. You can leave this screen safely.',
        footnote: 'Your identity reservation remains protected.',
        actionLabel: 'Done',
        onAction: () => Navigator.of(context).maybePop(),
      );
    }
    if (status == PermanentFundingAccountStatus.pending &&
        _snapshot.phase == PermanentFundingAccountPhase.manualReview) {
      return _StatusPanel(
        key: const ValueKey('permanent-account-manual-review'),
        icon: Icons.support_agent_rounded,
        title: 'We’re reviewing your setup',
        message:
            _snapshot.message ??
            'Flutterwave returned account details that do not match this DigiCamp reservation. Please contact DigiCamp support.',
        footnote: 'Do not submit another activation request.',
        actionLabel: 'Check again',
        onAction: _refreshStatus,
      );
    }
    return _StatusPanel(
      icon: Icons.lock_outline_rounded,
      title: 'Funding account unavailable',
      message:
          _snapshot.message ??
          'This account is unavailable. Contact DigiCamp support for recovery help.',
      actionLabel: 'Check again',
      onAction: _refreshStatus,
    );
  }
}

class _IdentityMethodTile extends StatelessWidget {
  const _IdentityMethodTile();

  @override
  Widget build(BuildContext context) {
    return Semantics(
      label: 'Verification method: National Identification Number',
      child: DecoratedBox(
        decoration: BoxDecoration(
          color: const Color(0xFFF5F9FE),
          borderRadius: BorderRadius.circular(14),
          border: Border.all(color: const Color(0xFFC9DDF4)),
        ),
        child: const Padding(
          padding: EdgeInsets.symmetric(horizontal: 14, vertical: 13),
          child: Row(
            children: [
              Icon(Icons.badge_outlined, color: _blue, size: 22),
              SizedBox(width: 11),
              Expanded(
                child: Text(
                  'National Identification Number',
                  style: TextStyle(
                    color: _navy,
                    fontSize: 14.5,
                    fontWeight: FontWeight.w700,
                  ),
                ),
              ),
              SizedBox(width: 10),
              Text(
                'NIN',
                style: TextStyle(
                  color: _blue,
                  fontSize: 14,
                  fontWeight: FontWeight.w900,
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class PermanentFundingAccountDetailsScreen extends StatefulWidget {
  const PermanentFundingAccountDetailsScreen({
    required this.snapshot,
    super.key,
  });

  final PermanentFundingAccountSnapshot snapshot;

  @override
  State<PermanentFundingAccountDetailsScreen> createState() =>
      _PermanentFundingAccountDetailsScreenState();
}

class _PermanentFundingAccountDetailsScreenState
    extends State<PermanentFundingAccountDetailsScreen> {
  bool _showTip = false;
  bool _tipChecked = false;

  PermanentFundingAccountDetails get _details => widget.snapshot.details!;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (_tipChecked) return;
    _tipChecked = true;
    final storage = context.read<LocalStorage>();
    final key = 'wallet.pfa.tip.seen:${_details.accountNumber}';
    final unseen = storage.getString(key) == null;
    if (unseen) {
      _showTip = true;
      unawaited(storage.setString(key, 'true'));
    }
  }

  String get _allDetails =>
      'DigiCamp Permanent Funding Account\n'
      'Bank: ${_details.bankName}\n'
      'Account number: ${_details.accountNumber}\n'
      'Account name: ${_details.accountName}';

  Future<void> _copy(String value, String message) async {
    await Clipboard.setData(ClipboardData(text: value));
    if (!mounted) return;
    ScaffoldMessenger.of(
      context,
    ).showSnackBar(SnackBar(content: Text(message)));
  }

  Future<void> _share(BuildContext buttonContext) async {
    final box = buttonContext.findRenderObject() as RenderBox?;
    await SharePlus.instance.share(
      ShareParams(
        text: _allDetails,
        subject: 'DigiCamp funding account details',
        sharePositionOrigin: box == null
            ? null
            : box.localToGlobal(Offset.zero) & box.size,
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    return _FundingScaffold(
      title: 'Permanent Funding Account',
      child: Center(
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 620),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              const _HeroIcon(icon: Icons.account_balance_rounded),
              const SizedBox(height: 18),
              const Text(
                'Your funding account is ready',
                textAlign: TextAlign.center,
                style: TextStyle(
                  color: _navy,
                  fontSize: 28,
                  height: 1.12,
                  fontWeight: FontWeight.w900,
                  letterSpacing: -0.6,
                ),
              ),
              const SizedBox(height: 10),
              const Text(
                'Transfer to this account from any Nigerian banking app.',
                textAlign: TextAlign.center,
                style: TextStyle(color: _muted, fontSize: 15.5, height: 1.4),
              ),
              const SizedBox(height: 25),
              _AccountDetailsCard(
                details: _details,
                onCopyNumber: () =>
                    _copy(_details.accountNumber, 'Account number copied.'),
              ),
              if (widget.snapshot.fractionalRemainderKobo > 0) ...[
                const SizedBox(height: 14),
                _InlineMessage(
                  message:
                      '${widget.snapshot.fractionalRemainderKobo} kobo is safely carried forward and will be added when it reaches ₦1.',
                ),
              ],
              const SizedBox(height: 18),
              OutlinedButton.icon(
                onPressed: () => _copy(_allDetails, 'Account details copied.'),
                icon: const Icon(Icons.copy_all_rounded),
                label: const Text('Copy All Details'),
                style: _secondaryButtonStyle(),
              ),
              const SizedBox(height: 12),
              Builder(
                builder: (buttonContext) => OutlinedButton.icon(
                  onPressed: () => _share(buttonContext),
                  icon: const Icon(Icons.ios_share_rounded),
                  label: const Text('Share Account Details'),
                  style: _secondaryButtonStyle(),
                ),
              ),
              if (_showTip) ...[
                const SizedBox(height: 20),
                _ConvenienceTip(
                  onDismiss: () => setState(() => _showTip = false),
                ),
              ],
              const SizedBox(height: 20),
              const _AutomaticUpdateNote(),
            ],
          ),
        ),
      ),
    );
  }
}

class _FundingScaffold extends StatelessWidget {
  const _FundingScaffold({required this.title, required this.child});

  final String title;
  final Widget child;

  @override
  Widget build(BuildContext context) {
    return AnnotatedRegion<SystemUiOverlayStyle>(
      value: SystemUiOverlayStyle.dark.copyWith(
        statusBarColor: Colors.transparent,
        systemNavigationBarColor: _surface,
      ),
      child: Scaffold(
        backgroundColor: _surface,
        body: Stack(
          children: [
            const Positioned.fill(child: _FundingBackdrop()),
            SafeArea(
              child: Column(
                children: [
                  _TopBar(
                    title: title,
                    onClose: () => Navigator.of(context).pop(),
                  ),
                  Expanded(
                    child: LayoutBuilder(
                      builder: (context, constraints) {
                        final horizontal = constraints.maxWidth < 380
                            ? 16.0
                            : 20.0;
                        return SingleChildScrollView(
                          keyboardDismissBehavior:
                              ScrollViewKeyboardDismissBehavior.onDrag,
                          padding: EdgeInsets.fromLTRB(
                            horizontal,
                            4,
                            horizontal,
                            36,
                          ),
                          child: child,
                        );
                      },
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

class _TopBar extends StatelessWidget {
  const _TopBar({required this.title, required this.onClose});

  final String title;
  final VoidCallback onClose;

  @override
  Widget build(BuildContext context) {
    return SizedBox(
      height: 68,
      child: Stack(
        alignment: Alignment.center,
        children: [
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: 76),
            child: FittedBox(
              fit: BoxFit.scaleDown,
              child: Text(
                title,
                maxLines: 1,
                style: const TextStyle(
                  color: _navy,
                  fontSize: 21,
                  fontWeight: FontWeight.w800,
                  letterSpacing: -0.3,
                ),
              ),
            ),
          ),
          Positioned(
            left: 18,
            child: Material(
              color: const Color(0xFFF9FBFF),
              shape: const CircleBorder(
                side: BorderSide(color: Color(0xFFDCE7F7)),
              ),
              child: IconButton(
                tooltip: 'Close',
                onPressed: onClose,
                icon: const Icon(Icons.close_rounded),
                color: _navy,
                iconSize: 28,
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
      child: Stack(
        children: [
          const ColoredBox(color: _surface),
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
    );
  }
}

class _HeroIcon extends StatelessWidget {
  const _HeroIcon({required this.icon});

  final IconData icon;

  @override
  Widget build(BuildContext context) {
    return Center(
      child: Container(
        width: 104,
        height: 104,
        decoration: BoxDecoration(
          shape: BoxShape.circle,
          gradient: const LinearGradient(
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
        child: Icon(icon, color: _blue, size: 48),
      ),
    );
  }
}

class _FormCard extends StatelessWidget {
  const _FormCard({required this.child});

  final Widget child;

  @override
  Widget build(BuildContext context) {
    return DecoratedBox(
      decoration: BoxDecoration(
        color: const Color(0xEDFFFFFF),
        borderRadius: BorderRadius.circular(22),
        border: Border.all(color: const Color(0xFFD7E4F6)),
        boxShadow: const [
          BoxShadow(
            color: Color(0x12154C8C),
            blurRadius: 22,
            offset: Offset(0, 9),
          ),
        ],
      ),
      child: Padding(padding: const EdgeInsets.all(20), child: child),
    );
  }
}

class _FundingTextField extends StatelessWidget {
  const _FundingTextField({
    required this.controller,
    required this.label,
    required this.hint,
    required this.icon,
    required this.validator,
    this.keyboardType,
    this.textCapitalization = TextCapitalization.none,
    this.obscureText = false,
    this.enableSuggestions = true,
    this.autocorrect = true,
    this.enabled = true,
    this.maxLength,
    this.inputFormatters,
  });

  final TextEditingController controller;
  final String label;
  final String hint;
  final IconData icon;
  final String? Function(String?) validator;
  final TextInputType? keyboardType;
  final TextCapitalization textCapitalization;
  final bool obscureText;
  final bool enableSuggestions;
  final bool autocorrect;
  final bool enabled;
  final int? maxLength;
  final List<TextInputFormatter>? inputFormatters;

  @override
  Widget build(BuildContext context) {
    return TextFormField(
      controller: controller,
      enabled: enabled,
      validator: validator,
      keyboardType: keyboardType,
      textCapitalization: textCapitalization,
      obscureText: obscureText,
      enableSuggestions: enableSuggestions,
      autocorrect: autocorrect,
      maxLength: maxLength,
      inputFormatters: inputFormatters,
      style: const TextStyle(color: _navy, fontWeight: FontWeight.w700),
      decoration: InputDecoration(
        labelText: label,
        hintText: hint,
        counterText: '',
        prefixIcon: Icon(icon, color: _blue),
        filled: true,
        fillColor: Colors.white,
        border: OutlineInputBorder(
          borderRadius: BorderRadius.circular(16),
          borderSide: const BorderSide(color: _outline),
        ),
        enabledBorder: OutlineInputBorder(
          borderRadius: BorderRadius.circular(16),
          borderSide: const BorderSide(color: _outline),
        ),
        focusedBorder: OutlineInputBorder(
          borderRadius: BorderRadius.circular(16),
          borderSide: const BorderSide(color: _blue, width: 1.8),
        ),
      ),
    );
  }
}

class _PrivacyCard extends StatelessWidget {
  const _PrivacyCard({
    required this.accepted,
    required this.enabled,
    required this.onChanged,
    required this.onOpenPolicy,
  });

  final bool accepted;
  final bool enabled;
  final ValueChanged<bool> onChanged;
  final VoidCallback onOpenPolicy;

  @override
  Widget build(BuildContext context) {
    return DecoratedBox(
      decoration: BoxDecoration(
        color: const Color(0xFFEAF4FF),
        borderRadius: BorderRadius.circular(17),
        border: Border.all(color: const Color(0xFFCFE3FA)),
      ),
      child: Padding(
        padding: const EdgeInsets.fromLTRB(8, 10, 14, 10),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Checkbox(
              value: accepted,
              onChanged: enabled ? (value) => onChanged(value == true) : null,
              activeColor: _blue,
            ),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  const Text(
                    'I consent to DigiCamp securely sending my NIN and contact details to Flutterwave for permanent account creation.',
                    style: TextStyle(color: _navy, height: 1.4, fontSize: 13.5),
                  ),
                  TextButton(
                    onPressed: onOpenPolicy,
                    style: TextButton.styleFrom(
                      padding: EdgeInsets.zero,
                      minimumSize: const Size(0, 40),
                    ),
                    child: const Text('Read Privacy Policy'),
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

class _GradientButton extends StatelessWidget {
  const _GradientButton({
    required this.label,
    required this.busyLabel,
    required this.icon,
    required this.busy,
    required this.onPressed,
  });

  final String label;
  final String busyLabel;
  final IconData icon;
  final bool busy;
  final VoidCallback onPressed;

  @override
  Widget build(BuildContext context) {
    return DecoratedBox(
      decoration: BoxDecoration(
        gradient: LinearGradient(
          colors: busy
              ? const [Color(0xFF9EABC0), Color(0xFF7D8BA3)]
              : const [Color(0xFF1598F5), Color(0xFF0065DC)],
        ),
        borderRadius: BorderRadius.circular(18),
        boxShadow: const [
          BoxShadow(
            color: Color(0x3D0878E8),
            blurRadius: 18,
            offset: Offset(0, 8),
          ),
        ],
      ),
      child: ElevatedButton.icon(
        onPressed: busy ? null : onPressed,
        icon: busy
            ? const SizedBox.square(
                dimension: 22,
                child: CircularProgressIndicator(
                  color: Colors.white,
                  strokeWidth: 2.5,
                ),
              )
            : Icon(icon),
        label: Text(busy ? busyLabel : label),
        style: ElevatedButton.styleFrom(
          minimumSize: const Size.fromHeight(62),
          backgroundColor: Colors.transparent,
          disabledBackgroundColor: Colors.transparent,
          shadowColor: Colors.transparent,
          foregroundColor: Colors.white,
          disabledForegroundColor: Colors.white,
          textStyle: const TextStyle(fontSize: 18, fontWeight: FontWeight.w800),
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(18),
          ),
        ),
      ),
    );
  }
}

class _StatusPanel extends StatelessWidget {
  const _StatusPanel({
    required this.icon,
    required this.title,
    required this.message,
    this.loading = false,
    this.footnote,
    this.actionLabel,
    this.onAction,
    super.key,
  });

  final IconData icon;
  final String title;
  final String message;
  final bool loading;
  final String? footnote;
  final String? actionLabel;
  final VoidCallback? onAction;

  @override
  Widget build(BuildContext context) {
    return Center(
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 540),
        child: Padding(
          padding: const EdgeInsets.fromLTRB(8, 60, 8, 20),
          child: Column(
            children: [
              if (loading)
                const SizedBox.square(
                  dimension: 88,
                  child: CircularProgressIndicator(
                    color: _blue,
                    strokeWidth: 5,
                  ),
                )
              else
                _HeroIcon(icon: icon),
              const SizedBox(height: 28),
              Text(
                title,
                textAlign: TextAlign.center,
                style: const TextStyle(
                  color: _navy,
                  fontSize: 28,
                  fontWeight: FontWeight.w900,
                ),
              ),
              const SizedBox(height: 12),
              Text(
                message,
                textAlign: TextAlign.center,
                style: const TextStyle(
                  color: _muted,
                  fontSize: 16,
                  height: 1.5,
                ),
              ),
              if (footnote != null) ...[
                const SizedBox(height: 22),
                Text(
                  footnote!,
                  style: const TextStyle(
                    color: _blue,
                    fontWeight: FontWeight.w700,
                  ),
                ),
              ],
              if (onAction != null && actionLabel != null) ...[
                const SizedBox(height: 26),
                OutlinedButton.icon(
                  onPressed: onAction,
                  icon: const Icon(Icons.refresh_rounded),
                  label: Text(actionLabel!),
                  style: _secondaryButtonStyle(),
                ),
              ],
            ],
          ),
        ),
      ),
    );
  }
}

class _AccountDetailsCard extends StatelessWidget {
  const _AccountDetailsCard({
    required this.details,
    required this.onCopyNumber,
  });

  final PermanentFundingAccountDetails details;
  final VoidCallback onCopyNumber;

  @override
  Widget build(BuildContext context) {
    return DecoratedBox(
      decoration: BoxDecoration(
        color: const Color(0xEDFFFFFF),
        borderRadius: BorderRadius.circular(24),
        border: Border.all(color: const Color(0xFFCFE0F7)),
        boxShadow: const [
          BoxShadow(
            color: Color(0x16154C8C),
            blurRadius: 24,
            offset: Offset(0, 10),
          ),
        ],
      ),
      child: Padding(
        padding: const EdgeInsets.all(22),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            const Text(
              'Account number',
              textAlign: TextAlign.center,
              style: TextStyle(color: _muted, fontWeight: FontWeight.w700),
            ),
            const SizedBox(height: 8),
            FittedBox(
              fit: BoxFit.scaleDown,
              child: SelectableText(
                details.accountNumber,
                textAlign: TextAlign.center,
                style: const TextStyle(
                  color: _navy,
                  fontSize: 39,
                  fontWeight: FontWeight.w900,
                  letterSpacing: 1.4,
                ),
              ),
            ),
            const SizedBox(height: 14),
            Center(
              child: TextButton.icon(
                onPressed: onCopyNumber,
                icon: const Icon(Icons.copy_rounded),
                label: const Text('Copy Account Number'),
              ),
            ),
            const Divider(height: 32, color: Color(0xFFDCE7F5)),
            _DetailRow(label: 'Bank name', value: details.bankName),
            const SizedBox(height: 18),
            _DetailRow(label: 'Account name', value: details.accountName),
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
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(label, style: const TextStyle(color: _muted, fontSize: 13.5)),
        const SizedBox(height: 5),
        SelectableText(
          value,
          style: const TextStyle(
            color: _navy,
            fontSize: 17,
            height: 1.25,
            fontWeight: FontWeight.w800,
          ),
        ),
      ],
    );
  }
}

class _ConvenienceTip extends StatelessWidget {
  const _ConvenienceTip({required this.onDismiss});

  final VoidCallback onDismiss;

  @override
  Widget build(BuildContext context) {
    return DecoratedBox(
      decoration: BoxDecoration(
        color: const Color(0xFFEAF4FF),
        borderRadius: BorderRadius.circular(18),
        border: Border.all(color: const Color(0xFFCFE3FA)),
      ),
      child: Padding(
        padding: const EdgeInsets.fromLTRB(16, 14, 8, 14),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            const Icon(Icons.bookmark_add_outlined, color: _blue),
            const SizedBox(width: 12),
            const Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    'Make your next deposit easier',
                    style: TextStyle(color: _navy, fontWeight: FontWeight.w800),
                  ),
                  SizedBox(height: 5),
                  Text(
                    'Save this account as a beneficiary in your banking app for easier top ups next time.',
                    style: TextStyle(color: _muted, height: 1.4),
                  ),
                ],
              ),
            ),
            IconButton(
              tooltip: 'Dismiss tip',
              onPressed: onDismiss,
              icon: const Icon(Icons.close_rounded, size: 20),
            ),
          ],
        ),
      ),
    );
  }
}

class _AutomaticUpdateNote extends StatelessWidget {
  const _AutomaticUpdateNote();

  @override
  Widget build(BuildContext context) {
    return const Row(
      mainAxisAlignment: MainAxisAlignment.center,
      children: [
        Icon(Icons.verified_user_outlined, color: _blue, size: 21),
        SizedBox(width: 8),
        Flexible(
          child: Text(
            'Your wallet updates automatically after payment verification.',
            textAlign: TextAlign.center,
            style: TextStyle(color: _muted, height: 1.35),
          ),
        ),
      ],
    );
  }
}

class _InlineMessage extends StatelessWidget {
  const _InlineMessage({required this.message, this.isError = false});

  final String message;
  final bool isError;

  @override
  Widget build(BuildContext context) {
    return DecoratedBox(
      decoration: BoxDecoration(
        color: isError ? const Color(0xFFFFEEEE) : const Color(0xFFEAF4FF),
        borderRadius: BorderRadius.circular(14),
        border: Border.all(
          color: isError ? const Color(0xFFF1B7B7) : const Color(0xFFCFE3FA),
        ),
      ),
      child: Padding(
        padding: const EdgeInsets.all(13),
        child: Text(
          message,
          style: TextStyle(
            color: isError ? const Color(0xFFA93434) : _navy,
            height: 1.4,
          ),
        ),
      ),
    );
  }
}

class _AccountLookupDialog extends StatelessWidget {
  const _AccountLookupDialog();

  @override
  Widget build(BuildContext context) {
    return const PopScope(
      canPop: false,
      child: Center(
        child: Card(
          child: Padding(
            padding: EdgeInsets.symmetric(horizontal: 28, vertical: 24),
            child: Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                CircularProgressIndicator(color: _blue),
                SizedBox(width: 18),
                Text(
                  'Checking your account…',
                  style: TextStyle(color: _navy, fontWeight: FontWeight.w700),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

ButtonStyle _secondaryButtonStyle() {
  return OutlinedButton.styleFrom(
    minimumSize: const Size.fromHeight(56),
    foregroundColor: const Color(0xFF0865D8),
    side: const BorderSide(color: Color(0xFF86B8EE), width: 1.4),
    textStyle: const TextStyle(fontWeight: FontWeight.w800, fontSize: 16),
    shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16)),
  );
}
