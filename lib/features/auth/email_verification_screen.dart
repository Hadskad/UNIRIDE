import 'package:firebase_auth/firebase_auth.dart';
import 'package:flutter/material.dart';

import 'auth_error_mapper.dart';
import 'auth_service.dart';
import 'driver_auth_flow_scaffold.dart';
import 'error_banner.dart';
import 'spam_folder_guide.dart';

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
  bool _messageIsError = false;
  DateTime? _lastSent;

  @override
  Widget build(BuildContext context) => DriverAuthFlowScaffold(
    icon: Icons.mark_email_unread_outlined,
    stepLabel: 'EMAIL VERIFICATION',
    title: 'Verify your email',
    subtitle:
        "Open the verification link sent to ${widget.user.email ?? 'your email'}, then return here. If you don\'t see the link, check your spam folder. Or follow the 'How to find the email in Gmail' guide below.",
    onClose: _busy ? null : widget.authService.signOut,
    closeTooltip: 'Sign out',
    footer: const Text('If the email is missing, check your spam folder.'),
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (_message != null) ...[
          _messageIsError
              ? AuthErrorBanner(
                  message: _message!,
                  onDismiss: () => setState(() => _message = null),
                )
              : AuthInfoBanner(message: _message!),
          const SizedBox(height: 14),
        ],
        FilledButton.icon(
          onPressed: _busy ? null : _check,
          icon: _busy
              ? const SizedBox(
                  width: 20,
                  height: 20,
                  child: CircularProgressIndicator(
                    strokeWidth: 2.5,
                    color: Colors.white,
                  ),
                )
              : const Icon(Icons.verified_user_outlined),
          label: Text(_busy ? 'Checking…' : 'I verified my email'),
        ),
        const SizedBox(height: 12),
        OutlinedButton.icon(
          style: OutlinedButton.styleFrom(
            foregroundColor: const Color(0xFF0B4F9B),
            minimumSize: const Size.fromHeight(52),
            side: const BorderSide(color: Color(0xFFBDD3EE)),
            shape: RoundedRectangleBorder(
              borderRadius: BorderRadius.circular(17),
            ),
          ),
          onPressed: _busy ? null : _resend,
          icon: const Icon(Icons.refresh_rounded),
          label: const Text('Resend verification email'),
        ),
        const SizedBox(height: 8),
        TextButton.icon(
          onPressed: () => Navigator.of(context).push(
            MaterialPageRoute<void>(
              fullscreenDialog: true,
              builder: (_) => const SpamFolderGuidePage(),
            ),
          ),
          icon: const Icon(Icons.help_outline_rounded),
          label: const Text('How to find the email in Gmail'),
        ),
        const SizedBox(height: 8),
        TextButton(
          onPressed: _busy ? null : widget.authService.signOut,
          child: const Text('Sign out'),
        ),
      ],
    ),
  );

  Future<void> _check() async {
    setState(() {
      _busy = true;
      _message = null;
      _messageIsError = false;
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
        setState(() {
          _messageIsError = true;
          _message = emailAuthErrorForDisplay(error, stackTrace: stackTrace);
        });
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _resend() async {
    final last = _lastSent;
    if (last != null &&
        DateTime.now().difference(last) < const Duration(seconds: 60)) {
      setState(() {
        _messageIsError = false;
        _message = 'Wait a minute before requesting another email.';
      });
      return;
    }
    setState(() {
      _busy = true;
      _message = null;
      _messageIsError = false;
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
        setState(() {
          _messageIsError = true;
          _message = emailAuthErrorForDisplay(error, stackTrace: stackTrace);
        });
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }
}
