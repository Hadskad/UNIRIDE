import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import 'auth_error_mapper.dart';
import 'auth_scaffold.dart';
import 'auth_service.dart';
import 'error_banner.dart';

class OtpScreen extends StatefulWidget {
  const OtpScreen({
    super.key,
    required this.authService,
    required this.initialSession,
  });

  final AuthService authService;
  final PhoneOtpSession initialSession;

  @override
  State<OtpScreen> createState() => _OtpScreenState();
}

class _OtpScreenState extends State<OtpScreen> {
  final _formKey = GlobalKey<FormState>();
  final _code = TextEditingController();

  late String _verificationId;
  int? _resendToken;

  bool _verifying = false;
  bool _resending = false;
  String? _error;

  Timer? _timer;
  int _secondsLeft = 0;

  @override
  void initState() {
    super.initState();
    _verificationId = widget.initialSession.verificationId;
    _resendToken = widget.initialSession.resendToken;
    _startCooldown();
  }

  @override
  void dispose() {
    _timer?.cancel();
    _code.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return AuthScaffold(
      title: 'Verify code',
      subtitle: 'Enter the 6-digit code sent to ${_masked(widget.initialSession.phone)}.',
      footer: const Text(
        'Didn’t get a code? Check your number and try resending when available.',
        textAlign: TextAlign.center,
      ),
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
              controller: _code,
              keyboardType: TextInputType.number,
              textInputAction: TextInputAction.done,
              autofillHints: const [AutofillHints.oneTimeCode],
              decoration: const InputDecoration(
                labelText: 'SMS code',
                hintText: '123456',
                prefixIcon: Icon(Icons.lock),
              ),
              inputFormatters: [
                FilteringTextInputFormatter.digitsOnly,
                LengthLimitingTextInputFormatter(6),
              ],
              validator: (v) {
                final raw = (v ?? '').trim();
                if (raw.isEmpty) return 'Enter the SMS code.';
                if (raw.length != 6) return 'Enter the 6-digit code.';
                if (!RegExp(r'^[0-9]{6}$').hasMatch(raw)) return 'Enter digits only.';
                return null;
              },
              onFieldSubmitted: (_) => _verifying ? null : _verify(),
            ),
            const SizedBox(height: 8),
            SizedBox(
              height: 48,
              child: FilledButton(
                onPressed: _verifying ? null : _verify,
                child: _verifying
                    ? const SizedBox(
                        width: 18,
                        height: 18,
                        child: CircularProgressIndicator(strokeWidth: 2),
                      )
                    : const Text('Verify & continue'),
              ),
            ),
            const SizedBox(height: 8),
            TextButton(
              onPressed: _canResend() ? _resend : null,
              child: Text(_secondsLeft > 0 ? 'Resend in ${_secondsLeft}s' : 'Resend code'),
            ),
          ],
        ),
      ),
    );
  }

  Future<void> _verify() async {
    if (!_formKey.currentState!.validate()) return;

    setState(() {
      _verifying = true;
      _error = null;
    });

    try {
      await widget.authService.verifySmsCode(
        verificationId: _verificationId,
        smsCode: _code.text.trim(),
      );
      if (!mounted) return;
      Navigator.of(context).pop();
    } catch (e) {
      setState(() => _error = friendlyAuthError(e));
    } finally {
      if (mounted) setState(() => _verifying = false);
    }
  }

  bool _canResend() => !_resending && _secondsLeft <= 0;

  Future<void> _resend() async {
    setState(() {
      _resending = true;
      _error = null;
    });

    try {
      final session = await widget.authService.sendPhoneOtp(
        phone: widget.initialSession.phone,
        forceResendToken: _resendToken,
      );
      if (session.autoVerified) {
        if (!mounted) return;
        Navigator.of(context).pop();
        return;
      }
      setState(() {
        _verificationId = session.verificationId;
        _resendToken = session.resendToken;
      });
      _startCooldown();
    } catch (e) {
      setState(() => _error = friendlyAuthError(e));
    } finally {
      if (mounted) setState(() => _resending = false);
    }
  }

  void _startCooldown() {
    _timer?.cancel();
    setState(() => _secondsLeft = 30);
    _timer = Timer.periodic(const Duration(seconds: 1), (t) {
      if (!mounted) return;
      if (_secondsLeft <= 1) {
        t.cancel();
        setState(() => _secondsLeft = 0);
      } else {
        setState(() => _secondsLeft -= 1);
      }
    });
  }

  String _masked(String phone) {
    final trimmed = phone.trim();
    if (trimmed.length <= 5) return trimmed.isEmpty ? 'your phone' : trimmed;
    final start = trimmed.substring(0, 4);
    final end = trimmed.substring(trimmed.length - 2);
    return '$start...$end';
  }
}
