import 'package:flutter/material.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'auth_error_mapper.dart';
import 'auth_scaffold.dart';
import 'auth_service.dart';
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
    return AuthScaffold(
      title: _signUp
          ? 'Create ${widget.accountType.name} account'
          : 'Sign in with email',
      subtitle: _signUp
          ? 'Verify your email before completing your account.'
          : 'Enter the email and password for your account.',
      actions: [
        IconButton(
          tooltip: 'Close',
          onPressed: _busy ? null : () => Navigator.of(context).maybePop(),
          icon: const Icon(Icons.close, color: Colors.white),
        ),
      ],
      footer: Text(
        _signUp
            ? 'Your contact phone number is collected after email verification.'
            : 'Use “Forgot password?” to reset your email password if needed.',
        textAlign: TextAlign.center,
      ),
      child: AutofillGroup(
        child: Form(
          key: _formKey,
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              if (_error != null) ...[
                AuthErrorBanner(
                  message: _error!,
                  onDismiss: () => setState(() => _error = null),
                ),
                const SizedBox(height: 12),
              ],
              TextFormField(
                controller: _email,
                keyboardType: TextInputType.emailAddress,
                textInputAction: TextInputAction.next,
                autofillHints: const [AutofillHints.email],
                decoration: const InputDecoration(
                  labelText: 'Email',
                  hintText: 'name@example.com',
                  prefixIcon: Icon(Icons.email),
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
              const SizedBox(height: 12),
              TextFormField(
                controller: _password,
                obscureText: _obscurePassword,
                textInputAction: TextInputAction.done,
                autofillHints: _signUp
                    ? const [AutofillHints.newPassword]
                    : const [AutofillHints.password],
                decoration: InputDecoration(
                  labelText: 'Password',
                  hintText: 'Enter your password',
                  prefixIcon: const Icon(Icons.lock),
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
                validator: (v) {
                  final value = v ?? '';
                  if (value.isEmpty) return 'Enter your password.';
                  if (value.length < 6) return 'Use at least 6 characters.';
                  return null;
                },
                onFieldSubmitted: (_) => _busy ? null : _submit(),
                onChanged: (_) {
                  if (_error != null) setState(() => _error = null);
                },
              ),
              if (_signUp) ...[
                const SizedBox(height: 12),
                TextFormField(
                  controller: _confirmation,
                  obscureText: true,
                  decoration: const InputDecoration(
                    labelText: 'Confirm password',
                    prefixIcon: Icon(Icons.lock_outline),
                  ),
                  validator: (value) => value == _password.text
                      ? null
                      : 'Passwords do not match.',
                ),
              ],
              const SizedBox(height: 10),
              Wrap(
                spacing: 8,
                runSpacing: 6,
                alignment: WrapAlignment.spaceBetween,
                children: [
                  if (!_signUp)
                    TextButton(
                      onPressed: _busy ? null : _resetPassword,
                      child: const Text('Forgot password?'),
                    ),
                  TextButton(
                    onPressed: _busy
                        ? null
                        : () => setState(() {
                            _signUp = !_signUp;
                            _error = null;
                          }),
                    child: Text(
                      _signUp
                          ? 'Have an account? Sign in'
                          : 'Create an account',
                    ),
                  ),
                ],
              ),
              const SizedBox(height: 4),
              SizedBox(
                height: 48,
                child: FilledButton(
                  onPressed: _busy ? null : _submit,
                  child: _busy
                      ? const SizedBox(
                          width: 18,
                          height: 18,
                          child: CircularProgressIndicator(strokeWidth: 2),
                        )
                      : Text(_signUp ? 'Create account' : 'Sign in'),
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
      setState(
        () => _error = emailAuthErrorForDisplay(e, stackTrace: stackTrace),
      );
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
      setState(
        () => _error = emailAuthErrorForDisplay(e, stackTrace: stackTrace),
      );
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }
}
