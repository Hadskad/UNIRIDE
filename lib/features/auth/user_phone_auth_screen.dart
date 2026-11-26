import 'package:cloud_functions/cloud_functions.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import 'auth_error_mapper.dart';
import 'auth_service.dart';
import 'driver_auth_flow_scaffold.dart';
import 'error_banner.dart';
import 'nigeria_phone_number.dart';
import 'user_phone_verification_screen.dart';

class UserPhoneAuthScreen extends StatefulWidget {
  const UserPhoneAuthScreen({super.key, required this.authService});

  final AuthService authService;

  @override
  State<UserPhoneAuthScreen> createState() => _UserPhoneAuthScreenState();
}

class _UserPhoneAuthScreenState extends State<UserPhoneAuthScreen> {
  final _formKey = GlobalKey<FormState>();
  final _name = TextEditingController();
  final _phone = TextEditingController();
  final _password = TextEditingController();
  final _confirmPassword = TextEditingController();

  bool _signUp = true;
  bool _busy = false;
  bool _obscurePassword = true;
  bool _acceptedPhoneDisclosure = false;
  String? _error;
  String? _notice;

  @override
  void dispose() {
    _name.dispose();
    _phone.dispose();
    _password.dispose();
    _confirmPassword.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return DriverAuthFlowScaffold(
      title: _signUp ? 'Create your User account' : 'Welcome back',
      subtitle: _signUp
          ? 'Verify your phone once, then sign in with your number and password.'
          : 'Use the phone number and password for your User account.',
      icon: _signUp ? Icons.person_add_alt_1_rounded : Icons.person_rounded,
      stepLabel: _signUp ? 'User signup' : 'User sign in',
      onClose: _busy ? null : () => Navigator.of(context).pop(),
      footer: Text(
        _signUp
            ? 'Your UniRide role will be User. A phone number can belong to only one account.'
            : 'Existing email accounts should use “Sign in with email” on the previous screen.',
      ),
      child: AutofillGroup(
        child: Form(
          key: _formKey,
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              _ModeSelector(
                signUp: _signUp,
                enabled: !_busy,
                onChanged: (value) {
                  setState(() {
                    _signUp = value;
                    _error = null;
                    _notice = null;
                  });
                },
              ),
              const SizedBox(height: 18),
              if (_error != null) ...[
                AuthErrorBanner(
                  message: _error!,
                  onDismiss: () => setState(() => _error = null),
                ),
                const SizedBox(height: 14),
              ],
              if (_notice != null) ...[
                _NoticeBanner(message: _notice!),
                const SizedBox(height: 14),
              ],
              if (_signUp) ...[
                TextFormField(
                  controller: _name,
                  textInputAction: TextInputAction.next,
                  textCapitalization: TextCapitalization.words,
                  autofillHints: const [AutofillHints.name],
                  decoration: const InputDecoration(
                    labelText: 'Full name',
                    prefixIcon: Icon(Icons.badge_outlined),
                  ),
                  validator: (value) {
                    final name = value?.trim() ?? '';
                    if (name.length < 2) return 'Enter your full name.';
                    if (name.length > 120) return 'Name is too long.';
                    return null;
                  },
                ),
                const SizedBox(height: 14),
              ],
              TextFormField(
                controller: _phone,
                keyboardType: TextInputType.phone,
                textInputAction: TextInputAction.next,
                autofillHints: const [AutofillHints.telephoneNumber],
                inputFormatters: [LengthLimitingTextInputFormatter(20)],
                decoration: const InputDecoration(
                  labelText: 'Phone number',
                  hintText: '0801 234 5678',
                  prefixIcon: Icon(Icons.phone_android_rounded),
                  helperText: 'Nigerian mobile number',
                ),
                validator: (value) {
                  if (!isValidNigeriaMobilePhoneNumber(value ?? '')) {
                    return 'Enter a valid Nigerian mobile number.';
                  }
                  return null;
                },
              ),
              const SizedBox(height: 14),
              TextFormField(
                controller: _password,
                obscureText: _obscurePassword,
                textInputAction: _signUp
                    ? TextInputAction.next
                    : TextInputAction.done,
                autofillHints: _signUp
                    ? const [AutofillHints.newPassword]
                    : const [AutofillHints.password],
                decoration: InputDecoration(
                  labelText: 'Password',
                  prefixIcon: const Icon(Icons.lock_outline_rounded),
                  suffixIcon: IconButton(
                    tooltip: _obscurePassword
                        ? 'Show password'
                        : 'Hide password',
                    onPressed: () =>
                        setState(() => _obscurePassword = !_obscurePassword),
                    icon: Icon(
                      _obscurePassword
                          ? Icons.visibility
                          : Icons.visibility_off,
                    ),
                  ),
                ),
                validator: _validatePassword,
                onFieldSubmitted: (_) => _signUp || _busy ? null : _submit(),
              ),
              if (_signUp) ...[
                const SizedBox(height: 14),
                TextFormField(
                  controller: _confirmPassword,
                  obscureText: true,
                  textInputAction: TextInputAction.done,
                  autofillHints: const [AutofillHints.newPassword],
                  decoration: const InputDecoration(
                    labelText: 'Confirm password',
                    prefixIcon: Icon(Icons.lock_outline_rounded),
                  ),
                  validator: (value) {
                    final error = _validatePassword(value);
                    if (error != null) return error;
                    if (value != _password.text) {
                      return 'Passwords do not match.';
                    }
                    return null;
                  },
                  onFieldSubmitted: (_) => _busy ? null : _submit(),
                ),
                const SizedBox(height: 14),
                Container(
                  decoration: BoxDecoration(
                    color: const Color(0xFFEAF4FF),
                    borderRadius: BorderRadius.circular(16),
                    border: Border.all(color: const Color(0xFFC8DDF5)),
                  ),
                  child: CheckboxListTile(
                    value: _acceptedPhoneDisclosure,
                    enabled: !_busy,
                    controlAffinity: ListTileControlAffinity.leading,
                    contentPadding: const EdgeInsets.fromLTRB(8, 4, 12, 4),
                    title: const Text(
                      'I agree to phone verification',
                      style: TextStyle(fontWeight: FontWeight.w800),
                    ),
                    subtitle: const Text(
                      'Firebase will send and store this number for authentication, spam prevention and abuse protection.',
                    ),
                    onChanged: (value) => setState(
                      () => _acceptedPhoneDisclosure = value ?? false,
                    ),
                  ),
                ),
              ] else ...[
                Align(
                  alignment: Alignment.centerRight,
                  child: TextButton(
                    onPressed: _busy ? null : _startPasswordRecovery,
                    child: const Text('Forgot password?'),
                  ),
                ),
              ],
              const SizedBox(height: 18),
              FilledButton(
                onPressed: _busy ? null : _submit,
                child: _busy
                    ? const SizedBox(
                        width: 22,
                        height: 22,
                        child: CircularProgressIndicator(strokeWidth: 2.5),
                      )
                    : Text(_signUp ? 'Send verification code' : 'Sign in'),
              ),
            ],
          ),
        ),
      ),
    );
  }

  String? _validatePassword(String? value) {
    final password = value ?? '';
    if (password.length < 8) return 'Use at least 8 characters.';
    if (password.length > 128) return 'Use no more than 128 characters.';
    if (!RegExp(r'[A-Za-z]').hasMatch(password) ||
        !RegExp(r'\d').hasMatch(password)) {
      return 'Include at least one letter and one number.';
    }
    return null;
  }

  Future<void> _submit() async {
    if (_busy || !(_formKey.currentState?.validate() ?? false)) return;
    if (_signUp && !_acceptedPhoneDisclosure) {
      setState(
        () => _error = 'Confirm the phone verification disclosure to continue.',
      );
      return;
    }
    final phone = normalizeNigeriaPhoneNumber(_phone.text);
    setState(() {
      _busy = true;
      _error = null;
      _notice = null;
    });
    try {
      if (_signUp) {
        final session = await widget.authService.beginUserPhoneSignup(
          name: _name.text.trim(),
          phone: phone,
          password: _password.text,
        );
        if (!mounted) return;
        await Navigator.of(context).push(
          MaterialPageRoute(
            builder: (_) => UserPhoneVerificationScreen.signup(
              authService: widget.authService,
              signupSession: session,
            ),
          ),
        );
      } else {
        await widget.authService.signInUserWithPhone(
          phone: phone,
          password: _password.text,
        );
        if (mounted) Navigator.of(context).popUntil((route) => route.isFirst);
      }
    } on FirebaseFunctionsException catch (error) {
      if (!mounted) return;
      final details = error.details;
      final reason = details is Map ? details['reason']?.toString() : null;
      setState(() {
        _error = exposesRawAuthDiagnostics
            ? authErrorForDisplay(error)
            : switch (reason) {
                'USER_APP_UPDATE_REQUIRED' =>
                  'Update DigiCamp to create a User account.',
                'USER_PHONE_SIGNUP_DISABLED' =>
                  'User registration is temporarily unavailable. Existing Users can still sign in.',
                _ => friendlyAuthError(error),
              };
      });
    } catch (error, stackTrace) {
      if (!mounted) return;
      if (_signUp && widget.authService.isAliasPasswordUser()) {
        Navigator.of(context).popUntil((route) => route.isFirst);
        return;
      }
      setState(
        () => _error = authErrorForDisplay(error, stackTrace: stackTrace),
      );
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _startPasswordRecovery() async {
    if (_busy) return;
    if (!isValidNigeriaMobilePhoneNumber(_phone.text)) {
      setState(() => _error = 'Enter a valid Nigerian mobile number first.');
      return;
    }
    final phone = normalizeNigeriaPhoneNumber(_phone.text);
    setState(() {
      _busy = true;
      _error = null;
      _notice = null;
    });
    try {
      await widget.authService.prepareUserPasswordRecovery(phone);
      if (!mounted) return;
      final completed = await Navigator.of(context).push<bool>(
        MaterialPageRoute(
          builder: (_) => UserPhoneVerificationScreen.passwordRecovery(
            authService: widget.authService,
            phone: phone,
          ),
        ),
      );
      if (completed == true && mounted) {
        setState(() {
          _notice = 'Password updated. Sign in with your new password.';
          _password.clear();
        });
      } else {
        await widget.authService.clearPendingUserPasswordRecovery();
      }
    } catch (error, stackTrace) {
      if (!mounted) return;
      setState(() {
        _error = exposesRawAuthDiagnostics
            ? authErrorForDisplay(error, stackTrace: stackTrace)
            : error is FirebaseFunctionsException &&
                  error.details is Map &&
                  (error.details as Map)['reason'] ==
                      'USER_PHONE_RECOVERY_UNAVAILABLE'
            ? 'SMS recovery is unavailable for this account. Contact DigiCamp support for help.'
            : friendlyAuthError(error);
      });
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }
}

class _ModeSelector extends StatelessWidget {
  const _ModeSelector({
    required this.signUp,
    required this.enabled,
    required this.onChanged,
  });

  final bool signUp;
  final bool enabled;
  final ValueChanged<bool> onChanged;

  @override
  Widget build(BuildContext context) {
    return SegmentedButton<bool>(
      segments: const [
        ButtonSegment(value: true, label: Text('Create account')),
        ButtonSegment(value: false, label: Text('Sign in')),
      ],
      selected: {signUp},
      onSelectionChanged: enabled
          ? (selection) => onChanged(selection.first)
          : null,
      showSelectedIcon: false,
    );
  }
}

class _NoticeBanner extends StatelessWidget {
  const _NoticeBanner({required this.message});

  final String message;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color: const Color(0xFFE8F7EF),
        border: Border.all(color: const Color(0xFF9CD9B7)),
        borderRadius: BorderRadius.circular(14),
      ),
      child: Row(
        children: [
          const Icon(Icons.check_circle_outline, color: Color(0xFF147A45)),
          const SizedBox(width: 10),
          Expanded(child: Text(message)),
        ],
      ),
    );
  }
}
