import 'package:flutter/material.dart';

import 'auth_error_mapper.dart';
import 'auth_scaffold.dart';
import 'auth_service.dart';
import 'email_password_auth_screen.dart';
import 'error_banner.dart';
import 'otp_screen.dart';

class LoginScreen extends StatefulWidget {
  const LoginScreen({
    super.key,
    required this.authService,
  });

  final AuthService authService;

  @override
  State<LoginScreen> createState() => _LoginScreenState();
}

class _LoginScreenState extends State<LoginScreen> {
  final _phone = TextEditingController();
  bool _busy = false;
  String? _error;

  static final RegExp _e164 = RegExp(r'^\+[1-9]\d{7,14}$');

  @override
  void dispose() {
    _phone.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final canUsePhone = widget.authService.canUsePhoneOtp;

    return AuthScaffold(
      title: 'Login',
      subtitle: 'Choose a sign-in method to continue.',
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
          SizedBox(
            height: 48,
            child: FilledButton.icon(
              onPressed: _busy ? null : _signInWithGoogle,
              icon: const Icon(Icons.g_mobiledata),
              label: Text(_busy ? 'Please wait...' : 'Continue with Google'),
            ),
          ),
          const SizedBox(height: 12),
          SizedBox(
            height: 48,
            child: FilledButton.icon(
              onPressed: _busy
                  ? null
                  : () => Navigator.of(context).push(
                        MaterialPageRoute(
                          builder: (_) => EmailPasswordAuthScreen(authService: widget.authService),
                        ),
                      ),
              icon: const Icon(Icons.email),
              label: const Text('Continue with Email'),
            ),
          ),
          if (canUsePhone) ...[
            const SizedBox(height: 18),
            Text(
              'Phone OTP (Android)',
              style: Theme.of(context).textTheme.titleMedium,
            ),
            const SizedBox(height: 8),
            TextField(
              controller: _phone,
              keyboardType: TextInputType.phone,
              decoration: const InputDecoration(
                labelText: 'Phone number',
                hintText: '+2348012345678',
                prefixIcon: Icon(Icons.phone_android),
              ),
            ),
            const SizedBox(height: 12),
            ValueListenableBuilder<TextEditingValue>(
              valueListenable: _phone,
              builder: (context, value, _) {
                final normalized = _normalizePhone(value.text);
                final canSend = !_busy && _e164.hasMatch(normalized);
                return SizedBox(
                  height: 48,
                  child: FilledButton(
                    onPressed: canSend ? _sendOtp : null,
                    child: Text(_busy ? 'Sending...' : 'Send code'),
                  ),
                );
              },
            ),
          ],
          const SizedBox(height: 8),
          Text(
            canUsePhone ? 'Phone sign-in is enabled on Android only.' : 'Phone sign-in is Android-only in this app.',
            textAlign: TextAlign.center,
          ),
        ],
      ),
    );
  }

  Future<void> _signInWithGoogle() async {
    setState(() {
      _busy = true;
      _error = null;
    });

    try {
      await widget.authService.signInWithGoogle();
    } on AuthCancelled {
      // user closed the account picker; treat as no-op
    } catch (e) {
      setState(() => _error = friendlyAuthError(e));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _sendOtp() async {
    final phone = _normalizePhone(_phone.text);
    if (!_e164.hasMatch(phone)) {
      setState(() => _error = 'Enter a valid phone number in international format (e.g. +234...).');
      return;
    }

    setState(() {
      _busy = true;
      _error = null;
    });

    try {
      final session = await widget.authService.sendPhoneOtp(phone: phone);
      if (session.autoVerified) return;
      if (widget.authService.currentUser != null) return;
      if (!mounted) return;
      await Navigator.of(context).push(
        MaterialPageRoute(
          builder: (_) => OtpScreen(
            authService: widget.authService,
            initialSession: session,
          ),
        ),
      );
    } catch (e) {
      setState(() => _error = friendlyAuthError(e));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  static String _normalizePhone(String input) {
    return input
        .trim()
        .replaceAll(RegExp(r'[\s\-\(\)\.]'), '');
  }
}
