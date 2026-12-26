import 'package:flutter/material.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'auth_error_mapper.dart';
import 'auth_mode_selector.dart';
import 'auth_service.dart';
import 'driver_auth_flow_scaffold.dart';
import 'error_banner.dart';
import 'phone_role_selection_screen.dart';

class EmailPasswordAuthScreen extends StatefulWidget {
  const EmailPasswordAuthScreen({
    super.key,
    required this.authService,
    required this.accountType,
    required this.initiallySignUp,
  });

  final AuthService authService;
  final PhoneAccountType accountType;
  final bool initiallySignUp;

  @override
  State<EmailPasswordAuthScreen> createState() =>
      _EmailPasswordAuthScreenState();
}

class _EmailPasswordAuthScreenState extends State<EmailPasswordAuthScreen> {
  final _formKey = GlobalKey<FormState>();
  final _email = TextEditingController();
  final _password = TextEditingController();
  final _confirmation = TextEditingController();

  late bool _signUp = widget.initiallySignUp;
  bool _busy = false;
  String? _error;
  bool _obscurePassword = true;

  @override
  void dispose() {
    _email.dispose();
    _password.dispose();
    _confirmation.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final roleLabel = widget.accountType == PhoneAccountType.user
        ? 'User'
        : 'Driver';
    return DriverAuthFlowScaffold(
      icon: _signUp ? Icons.person_add_alt_1_rounded : Icons.login_rounded,
      stepLabel: _signUp ? '$roleLabel EMAIL SIGNUP' : 'EMAIL ACCESS',
      title: _signUp ? 'Create $roleLabel account' : 'Welcome back, $roleLabel',
      subtitle: _signUp
          ? 'Create your account with email, then verify your address to finish setup.'
          : 'Use the email address and password for your account.',
      onClose: _busy ? null : () => Navigator.of(context).maybePop(),
      footer: Text(
        _signUp
            ? 'Your contact phone number is collected after email verification. Already have a phone account? Return and use phone sign-in.'
            : 'Use “Forgot password?” to reset your email password.',
      ),
      child: AutofillGroup(
        child: Form(
          key: _formKey,
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              AuthModeSelector(
                signUp: _signUp,
                enabled: !_busy,
                onChanged: (value) => setState(() {
                  _signUp = value;
                  _error = null;
                }),
              ),
              const SizedBox(height: 18),
              if (_error != null) ...[
                AuthErrorBanner(
                  message: _error!,
                  onDismiss: () => setState(() => _error = null),
                ),
                const SizedBox(height: 14),
              ],
              TextFormField(
                controller: _email,
                enabled: !_busy,
                keyboardType: TextInputType.emailAddress,
                textInputAction: TextInputAction.next,
                autofillHints: const [AutofillHints.email],
                decoration: const InputDecoration(
                  labelText: 'Email address',
                  hintText: 'name@example.com',
                  prefixIcon: Icon(Icons.mail_outline_rounded),
                ),
                validator: (v) {
                  final raw = (v ?? '').trim();
                  if (raw.isEmpty) return 'Enter your email.';
                  if (!raw.contains('@') ||
                      raw.startsWith('@') ||
                      raw.endsWith('@')) {
                    return 'Enter a valid email.';
                  }
                  return null;
                },
                onChanged: (_) {
                  if (_error != null) setState(() => _error = null);
                },
              ),
              const SizedBox(height: 14),
              TextFormField(
                controller: _password,
                enabled: !_busy,
                obscureText: _obscurePassword,
                enableSuggestions: false,
                autocorrect: false,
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
                    onPressed: _busy
                        ? null
                        : () => setState(
                            () => _obscurePassword = !_obscurePassword,
                          ),
                    icon: Icon(
                      _obscurePassword
                          ? Icons.visibility
                          : Icons.visibility_off,
                    ),
                  ),
                ),
                validator: (v) {
                  final value = v ?? '';
                  if (value.isEmpty) return 'Enter your password.';
                  if (value.length < 6) return 'Use at least 6 characters.';
                  return null;
                },
                onFieldSubmitted: (_) => _signUp || _busy ? null : _submit(),
                onChanged: (_) {
                  if (_error != null) setState(() => _error = null);
                },
              ),
              if (_signUp) ...[
                const SizedBox(height: 14),
                TextFormField(
                  controller: _confirmation,
                  enabled: !_busy,
                  obscureText: true,
                  enableSuggestions: false,
                  autocorrect: false,
                  textInputAction: TextInputAction.done,
                  autofillHints: const [AutofillHints.newPassword],
                  decoration: const InputDecoration(
                    labelText: 'Confirm password',
                    prefixIcon: Icon(Icons.lock_outline_rounded),
                  ),
                  validator: (value) => value == _password.text
                      ? null
                      : 'Passwords do not match.',
                  onFieldSubmitted: (_) => _busy ? null : _submit(),
                ),
              ] else ...[
                Align(
                  alignment: Alignment.centerRight,
                  child: TextButton(
                    onPressed: _busy ? null : _resetPassword,
                    child: const Text('Forgot password?'),
                  ),
                ),
              ],
              const SizedBox(height: 18),
              FilledButton.icon(
                onPressed: _busy ? null : _submit,
                icon: _busy
                    ? const SizedBox(
                        width: 20,
                        height: 20,
                        child: CircularProgressIndicator(
                          strokeWidth: 2.5,
                          color: Colors.white,
                        ),
                      )
                    : Icon(
                        _signUp
                            ? Icons.mail_outline_rounded
                            : Icons.login_rounded,
                      ),
                label: Text(
                  _busy
                      ? 'Please wait…'
                      : _signUp
                      ? 'Create account'
                      : 'Sign in',
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }

  Future<void> _submit() async {
    if (!_formKey.currentState!.validate()) return;
    final email = _email.text.trim();
    final password = _password.text;

    setState(() {
      _busy = true;
      _error = null;
    });

    try {
      if (_signUp) {
        await widget.authService.createUserWithEmailPassword(
          email: email,
          password: password,
        );
        final user = widget.authService.currentUser;
        if (user == null) {
          throw StateError('Account creation did not complete.');
        }
        try {
          final preferences = await SharedPreferences.getInstance();
          await preferences.setString(
            'email_signup_role:${user.uid}',
            widget.accountType.name,
          );
        } catch (_) {
          // The account remains recoverable; setup asks for the role again.
        }
        try {
          await user.sendEmailVerification();
        } catch (_) {
          // The verification screen offers a retry after account creation.
        }
      } else {
        await widget.authService.signInWithEmailPassword(
          email: email,
          password: password,
        );
      }

      if (mounted) Navigator.of(context).pop();
    } catch (e, stackTrace) {
      if (mounted) {
        setState(
          () => _error = emailAuthErrorForDisplay(e, stackTrace: stackTrace),
        );
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _resetPassword() async {
    final email = _email.text.trim();
    if (email.isEmpty) {
      setState(() => _error = 'Enter your email first to reset your password.');
      return;
    }

    setState(() {
      _busy = true;
      _error = null;
    });

    try {
      await widget.authService.sendPasswordResetEmail(email);
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          content: Text(
            'Password reset email sent, check your spam folder if you don\'t see the email.',
          ),
        ),
      );
    } catch (e, stackTrace) {
      if (mounted) {
        setState(
          () => _error = emailAuthErrorForDisplay(e, stackTrace: stackTrace),
        );
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }
}
