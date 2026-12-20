import 'package:firebase_auth/firebase_auth.dart';
import 'package:flutter/material.dart';

import 'auth_error_mapper.dart';
import 'auth_scaffold.dart';
import 'auth_service.dart';

class EmailVerificationScreen extends StatefulWidget {
  const EmailVerificationScreen({
    super.key,
    required this.authService,
    required this.user,
  });

  final AuthService authService;
  final User user;

  @override
  State<EmailVerificationScreen> createState() =>
      _EmailVerificationScreenState();
}

class _EmailVerificationScreenState extends State<EmailVerificationScreen> {
  bool _busy = false;
  String? _message;
  DateTime? _lastSent;

  @override
  Widget build(BuildContext context) => AuthScaffold(
    title: 'Verify your email',
    subtitle:
        'Open the verification link sent to ${widget.user.email ?? 'your email'}, then return here.',
    actions: [
      TextButton(
        onPressed: _busy ? null : widget.authService.signOut,
        child: const Text('Sign out'),
      ),
    ],
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (_message != null) ...[
          Container(
            padding: const EdgeInsets.all(12),
            decoration: BoxDecoration(
              color: Colors.white.withValues(alpha: 0.12),
              borderRadius: BorderRadius.circular(12),
            ),
            child: Text(_message!, style: const TextStyle(color: Colors.white)),
          ),
          const SizedBox(height: 12),
        ],
        FilledButton(
          onPressed: _busy ? null : _check,
          child: Text(_busy ? 'Checking…' : 'I verified my email'),
        ),
        const SizedBox(height: 10),
        TextButton(
          onPressed: _busy ? null : _resend,
          child: const Text('Resend verification email'),
        ),
      ],
    ),
  );

  Future<void> _check() async {
    setState(() {
      _busy = true;
      _message = null;
    });
    try {
      await widget.user.reload();
      final user = widget.authService.currentUser;
      await user?.getIdTokenResult(true);
      if (mounted && user?.emailVerified != true) {
        setState(
          () => _message =
              'Email is not verified yet. Check your inbox and try again.',
        );
      }
    } catch (error, stackTrace) {
      if (mounted) {
        setState(
          () => _message = emailAuthErrorForDisplay(
            error,
            stackTrace: stackTrace,
          ),
        );
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _resend() async {
    final last = _lastSent;
    if (last != null &&
        DateTime.now().difference(last) < const Duration(seconds: 60)) {
      setState(
        () => _message = 'Wait a minute before requesting another email.',
      );
      return;
    }
    setState(() {
      _busy = true;
      _message = null;
    });
    try {
      await widget.user.sendEmailVerification();
      _lastSent = DateTime.now();
      if (mounted) {
        setState(
          () =>
              _message = 'Verification email sent. Check your spam folder too.',
        );
      }
    } catch (error, stackTrace) {
      if (mounted) {
        setState(
          () => _message = emailAuthErrorForDisplay(
            error,
            stackTrace: stackTrace,
          ),
        );
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }
}
