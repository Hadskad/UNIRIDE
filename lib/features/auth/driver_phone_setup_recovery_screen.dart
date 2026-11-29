import 'package:cloud_functions/cloud_functions.dart';
import 'package:firebase_auth/firebase_auth.dart';
import 'package:flutter/material.dart';

import 'auth_error_mapper.dart';
import 'auth_service.dart';
import 'driver_auth_flow_scaffold.dart';
import 'driver_phone_verification_screen.dart';
import 'nigeria_phone_number.dart';

class DriverPhoneSetupRecoveryScreen extends StatefulWidget {
  const DriverPhoneSetupRecoveryScreen({
    super.key,
    required this.authService,
    required this.user,
  });

  final AuthService authService;
  final User user;

  @override
  State<DriverPhoneSetupRecoveryScreen> createState() =>
      _DriverPhoneSetupRecoveryScreenState();
}

class _DriverPhoneSetupRecoveryScreenState
    extends State<DriverPhoneSetupRecoveryScreen> {
  final _formKey = GlobalKey<FormState>();
  final _name = TextEditingController();
  final _phone = TextEditingController();
  final _plate = TextEditingController();
  final _password = TextEditingController();
  bool _busy = false;
  bool _phoneLocked = false;
  bool _obscurePassword = true;
  String? _error;
  String? _plateError;

  @override
  void initState() {
    super.initState();
    final draft = widget.authService.readDriverSignupDraft(widget.user.uid);
    if (draft != null) {
      _name.text = draft.name;
      _phone.text = draft.phone;
      _plate.text = draft.plateNumber;
      _phoneLocked = true;
    } else if ((widget.user.phoneNumber ?? '').trim().isNotEmpty) {
      _phone.text = widget.user.phoneNumber!.trim();
      _phoneLocked = true;
    }
  }

  @override
  void dispose() {
    _name.dispose();
    _phone.dispose();
    _plate.dispose();
    _password.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final normalizedPhone = normalizeNigeriaPhoneNumber(_phone.text);
    final phoneVerified =
        normalizedPhone.isNotEmpty &&
        widget.authService.hasLinkedDriverPhone(
          normalizedPhone,
          widget.authService.currentUser ?? widget.user,
        );
    return DriverAuthFlowScaffold(
      icon: phoneVerified
          ? Icons.verified_user_rounded
          : Icons.manage_accounts_rounded,
      stepLabel: phoneVerified ? 'PHONE VERIFIED' : 'SETUP RECOVERY',
      title: 'Finish Driver setup',
      subtitle: phoneVerified
          ? 'Your phone is verified. Confirm the account details so we can safely finish provisioning.'
          : 'Your sign-in was created, but SMS verification and account provisioning still need to finish.',
      onClose: _busy ? null : widget.authService.signOut,
      footer: const Text(
        'Your wallet and payment profile are created together only after every verification check passes.',
      ),
      child: Form(
        key: _formKey,
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            if (_error != null) ...[
              _RecoveryNotice(message: _error!),
              const SizedBox(height: 14),
            ],
            TextFormField(
              controller: _name,
              enabled: !_busy,
              textInputAction: TextInputAction.next,
              decoration: const InputDecoration(
                labelText: 'Full name',
                prefixIcon: Icon(Icons.badge_outlined),
              ),
              validator: (value) {
                final normalized = value?.trim() ?? '';
                if (normalized.isEmpty) return 'Enter your name.';
                if (normalized.length > 120) {
                  return 'Use 120 characters or fewer.';
                }
                return null;
              },
            ),
            const SizedBox(height: 12),
            TextFormField(
              controller: _phone,
              enabled: !_busy,
              readOnly: _phoneLocked,
              keyboardType: TextInputType.phone,
              textInputAction: TextInputAction.next,
              decoration: InputDecoration(
                labelText: 'Nigerian phone number',
                hintText: '08012345678',
                prefixIcon: const Icon(Icons.phone_android_rounded),
                suffixIcon: _phoneLocked
                    ? const Icon(Icons.lock_outline_rounded, size: 19)
                    : null,
              ),
              validator: (value) {
                final normalized = normalizeNigeriaPhoneNumber(value ?? '');
                if (!isValidNigeriaMobilePhoneNumber(normalized)) {
                  return 'Enter a valid Nigerian mobile number.';
                }
                return null;
              },
            ),
            const SizedBox(height: 12),
            TextFormField(
              controller: _plate,
              enabled: !_busy,
              textCapitalization: TextCapitalization.none,
              textInputAction: TextInputAction.next,
              decoration: InputDecoration(
                labelText: 'Plate number',
                prefixIcon: const Icon(Icons.confirmation_number_outlined),
                errorText: _plateError,
              ),
              validator: (value) {
                final normalized = value?.trim() ?? '';
                if (normalized.isEmpty) return 'Enter your plate number.';
                if (normalized.length > 32) {
                  return 'Use 32 characters or fewer.';
                }
                return null;
              },
              onChanged: (_) {
                if (_plateError != null) setState(() => _plateError = null);
              },
            ),
            const SizedBox(height: 12),
            TextFormField(
              controller: _password,
              enabled: !_busy,
              obscureText: _obscurePassword,
              enableSuggestions: false,
              autocorrect: false,
              textInputAction: TextInputAction.done,
              autofillHints: const [AutofillHints.password],
              decoration: InputDecoration(
                labelText: 'Password',
                prefixIcon: const Icon(Icons.lock_outline_rounded),
                suffixIcon: IconButton(
                  tooltip: _obscurePassword ? 'Show password' : 'Hide password',
                  onPressed: _busy
                      ? null
                      : () => setState(
                          () => _obscurePassword = !_obscurePassword,
                        ),
                  icon: Icon(
                    _obscurePassword
                        ? Icons.visibility_outlined
                        : Icons.visibility_off_outlined,
                  ),
                ),
              ),
              validator: (value) {
                final password = value ?? '';
                if (password.length < 6) return 'Use at least 6 characters.';
                if (password.length > 128) {
                  return 'Use 128 characters or fewer.';
                }
                return null;
              },
              onFieldSubmitted: (_) => _busy ? null : _resume(),
            ),
            const SizedBox(height: 18),
            FilledButton.icon(
              onPressed: _busy ? null : _resume,
              icon: _busy
                  ? const SizedBox(
                      width: 18,
                      height: 18,
                      child: CircularProgressIndicator(
                        strokeWidth: 2,
                        color: Colors.white,
                      ),
                    )
                  : Icon(
                      phoneVerified
                          ? Icons.check_circle_outline_rounded
                          : Icons.sms_outlined,
                    ),
              label: Text(
                _busy
                    ? 'Checking setup…'
                    : phoneVerified
                    ? 'Finish account setup'
                    : 'Verify phone & continue',
              ),
            ),
            const SizedBox(height: 8),
            TextButton(
              onPressed: _busy ? null : _cancelSignup,
              style: TextButton.styleFrom(
                foregroundColor: const Color(0xFFB42318),
              ),
              child: const Text('Cancel this uncompleted account'),
            ),
          ],
        ),
      ),
    );
  }

  Future<void> _resume() async {
    if (!(_formKey.currentState?.validate() ?? false)) return;
    final phone = normalizeNigeriaPhoneNumber(_phone.text);
    setState(() {
      _busy = true;
      _error = null;
      _plateError = null;
    });
    try {
      final session = await widget.authService.prepareDriverPhoneSignupRecovery(
        name: _name.text.trim(),
        phone: phone,
        plateNumber: _plate.text.trim(),
        password: _password.text,
      );
      if (session == null || !mounted) return;
      if (widget.authService.hasLinkedDriverPhone(phone)) {
        await widget.authService.linkAndCompleteDriverSignup(
          session: session,
          password: _password.text,
        );
        return;
      }
      final completed = await Navigator.of(context).push<bool>(
        MaterialPageRoute(
          builder: (_) => DriverPhoneVerificationScreen.signup(
            authService: widget.authService,
            session: session,
            signupPassword: _password.text,
          ),
        ),
      );
      if (!mounted || completed == true) return;
      setState(() {
        _phoneLocked = true;
        _error = widget.authService.hasLinkedDriverPhone(phone)
            ? 'Phone verified. Review the details and tap Finish account setup again.'
            : 'Phone verification was not completed. Try again when ready.';
      });
    } on FirebaseFunctionsException catch (error) {
      if (!mounted) return;
      if (exposesRawAuthDiagnostics) {
        setState(() => _error = authErrorForDisplay(error));
        return;
      }
      final fields = error.details is Map
          ? (error.details as Map)['fields']
          : null;
      final conflicts = fields is Iterable
          ? fields.map((field) => field.toString()).toSet()
          : const <String>{};
      setState(() {
        if (conflicts.contains('plateNumber')) {
          _plateError = 'This plate number is already used by another Driver.';
        }
        _error = conflicts.contains('phone')
            ? 'This phone number belongs to another Driver account.'
            : conflicts.isEmpty
            ? 'Unable to finish Driver setup. Check the details and try again.'
            : null;
      });
      if (conflicts.isNotEmpty) _formKey.currentState?.validate();
    } catch (error, stackTrace) {
      if (mounted) {
        setState(
          () => _error = exposesRawAuthDiagnostics
              ? authErrorForDisplay(error, stackTrace: stackTrace)
              : 'Unable to finish Driver setup. Please try again.',
        );
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _cancelSignup() async {
    final confirmed = await showDialog<bool>(
      context: context,
      barrierColor: Colors.black.withValues(alpha: 0.68),
      builder: (context) => AlertDialog(
        icon: const Icon(
          Icons.person_remove_outlined,
          color: Color(0xFFB42318),
        ),
        title: const Text('Cancel account setup?'),
        content: const Text(
          'Cancellation is allowed only before any profile or financial resource has been created.',
          textAlign: TextAlign.center,
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(context).pop(false),
            child: const Text('Keep account'),
          ),
          FilledButton(
            onPressed: () => Navigator.of(context).pop(true),
            style: FilledButton.styleFrom(
              backgroundColor: const Color(0xFFB42318),
            ),
            child: const Text('Cancel account'),
          ),
        ],
      ),
    );
    if (confirmed != true || !mounted) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await widget.authService.cancelUnprovisionedDriverSignup();
    } catch (error, stackTrace) {
      if (mounted) {
        setState(() {
          _error = exposesRawAuthDiagnostics
              ? authErrorForDisplay(error, stackTrace: stackTrace)
              : 'This account can no longer be cancelled here. Use normal account deletion after setup.';
        });
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }
}

class _RecoveryNotice extends StatelessWidget {
  const _RecoveryNotice({required this.message});

  final String message;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.all(13),
      decoration: BoxDecoration(
        color: const Color(0xFFB42318).withValues(alpha: 0.08),
        borderRadius: BorderRadius.circular(14),
        border: Border.all(
          color: const Color(0xFFB42318).withValues(alpha: 0.24),
        ),
      ),
      child: Row(
        children: [
          const Icon(Icons.info_outline_rounded, color: Color(0xFFB42318)),
          const SizedBox(width: 10),
          Expanded(
            child: Text(
              message,
              style: const TextStyle(
                color: Color(0xFFB42318),
                fontWeight: FontWeight.w700,
              ),
            ),
          ),
        ],
      ),
    );
  }
}
