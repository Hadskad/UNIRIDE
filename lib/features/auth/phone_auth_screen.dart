import 'package:firebase_auth/firebase_auth.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import 'auth_scaffold.dart';

class PhoneAuthScreen extends StatefulWidget {
  const PhoneAuthScreen({
    super.key,
    required this.auth,
  });

  final FirebaseAuth auth;

  @override
  State<PhoneAuthScreen> createState() => _PhoneAuthScreenState();
}

class _PhoneAuthScreenState extends State<PhoneAuthScreen> {
  final _formKey = GlobalKey<FormState>();
  final _phone = TextEditingController();
  final _code = TextEditingController();

  static final RegExp _e164 = RegExp(r'^\+[1-9]\d{7,14}$');

  String? _verificationId;
  bool _sending = false;
  bool _verifying = false;
  String? _error;
  int _resendSecondsLeft = 0;
  DateTime? _lastSendAt;
  late final _ResendTicker _ticker;

  @override
  void dispose() {
    _ticker.dispose();
    _phone.dispose();
    _code.dispose();
    super.dispose();
  }

  @override
  void initState() {
    super.initState();
    _ticker = _ResendTicker(_onTick)..start();
  }

  @override
  Widget build(BuildContext context) {
    final stage = _verificationId == null ? _Stage.enterPhone : _Stage.enterCode;

    return AuthScaffold(
      title: stage == _Stage.enterPhone ? 'Login' : 'Verify your number',
      subtitle: stage == _Stage.enterPhone
          ? 'Enter your phone number to receive a one-time code.'
          : 'Enter the 6-digit code sent to ${_maskedPhone()}.',
      footer: const Text(
        'Didn’t get a code? Check your number and try resending when available.',
        textAlign: TextAlign.center,
      ),
      child: AutofillGroup(
        child: Form(
          key: _formKey,
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              if (_error != null) ...[
                _ErrorBanner(
                  message: _error!,
                  onDismiss: () => setState(() => _error = null),
                ),
                const SizedBox(height: 12),
              ],
              if (stage == _Stage.enterPhone) ...[
                TextFormField(
                  controller: _phone,
                  keyboardType: TextInputType.phone,
                  textInputAction: TextInputAction.done,
                  autofillHints: const [AutofillHints.telephoneNumber],
                  decoration: const InputDecoration(
                    labelText: 'Phone number',
                    hintText: '+2348012345678',
                    prefixIcon: Icon(Icons.phone_android),
                  ),
                  validator: (v) {
                    final raw = _normalizePhone(v ?? '');
                    if (raw.isEmpty) return 'Enter your phone number.';
                    if (!_e164.hasMatch(raw)) return 'Use international format (e.g. +234...).';
                    return null;
                  },
                  onFieldSubmitted: (_) => _sending ? null : _sendCode(),
                ),
                const SizedBox(height: 14),
                SizedBox(
                  height: 48,
                  child: FilledButton(
                    onPressed: _sending ? null : _sendCode,
                    child: _sending
                        ? const SizedBox(
                            width: 18,
                            height: 18,
                            child: CircularProgressIndicator(strokeWidth: 2),
                          )
                        : const Text('Send code'),
                  ),
                ),
              ] else ...[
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
                  onFieldSubmitted: (_) => _verifying ? null : _verifyCode(),
                ),
                const SizedBox(height: 8),
                SizedBox(
                  height: 48,
                  child: FilledButton(
                    onPressed: _verifying ? null : _verifyCode,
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
                Wrap(
                  spacing: 8,
                  runSpacing: 6,
                  alignment: WrapAlignment.spaceBetween,
                  children: [
                    TextButton(
                      onPressed: _canResend() ? _resend : null,
                      child: Text(
                        _resendSecondsLeft > 0 ? 'Resend in ${_resendSecondsLeft}s' : 'Resend code',
                      ),
                    ),
                    TextButton(
                      onPressed: () => setState(() {
                        _verificationId = null;
                        _code.clear();
                        _error = null;
                      }),
                      child: const Text('Change number'),
                    ),
                  ],
                ),
              ],
            ],
          ),
        ),
      ),
    );
  }

  Future<void> _sendCode() async {
    if (!_formKey.currentState!.validate()) return;
    final phone = _normalizePhone(_phone.text);
    if (!_canResend()) return;

    setState(() {
      _sending = true;
      _error = null;
    });

    try {
      _lastSendAt = DateTime.now();
      _resendSecondsLeft = 30;
      await widget.auth.verifyPhoneNumber(
        phoneNumber: phone,
        verificationCompleted: (credential) async {
          try {
            await widget.auth.signInWithCredential(credential);
          } catch (e) {
            if (!mounted) return;
            setState(() => _error = 'Auto-verification failed. Please enter the code manually.');
          }
        },
        verificationFailed: (e) {
          if (!mounted) return;
          setState(() => _error = e.message ?? e.code);
        },
        codeSent: (verificationId, resendToken) {
          if (!mounted) return;
          setState(() {
            _verificationId = verificationId;
          });
        },
        codeAutoRetrievalTimeout: (verificationId) {
          if (!mounted) return;
          setState(() {
            _verificationId = verificationId;
          });
        },
      );
    } catch (e) {
      setState(() => _error = 'Could not send the code. Please try again.');
    } finally {
      if (mounted) {
        setState(() => _sending = false);
      }
    }
  }

  Future<void> _resend() async {
    await _sendCode();
  }

  Future<void> _verifyCode() async {
    if (!_formKey.currentState!.validate()) return;
    final verificationId = _verificationId;
    if (verificationId == null) return;
    final smsCode = _code.text.trim();

    setState(() {
      _verifying = true;
      _error = null;
    });

    try {
      final credential = PhoneAuthProvider.credential(
        verificationId: verificationId,
        smsCode: smsCode,
      );
      await widget.auth.signInWithCredential(credential);
    } on FirebaseAuthException catch (e) {
      setState(() => _error = e.message ?? e.code);
    } catch (e) {
      setState(() => _error = 'Could not verify the code. Please try again.');
    } finally {
      if (mounted) {
        setState(() => _verifying = false);
      }
    }
  }

  bool _canResend() {
    if (_sending) return false;
    if (_verificationId == null) return true;
    return _resendSecondsLeft <= 0;
  }

  void _onTick(Duration elapsed) {
    final lastSendAt = _lastSendAt;
    if (lastSendAt == null) return;
    if (!mounted) return;

    final secondsSinceSend = DateTime.now().difference(lastSendAt).inSeconds;
    final next = (30 - secondsSinceSend).clamp(0, 30);
    if (next == _resendSecondsLeft) return;
    setState(() => _resendSecondsLeft = next);
  }

  String _maskedPhone() {
    final phone = _normalizePhone(_phone.text);
    if (phone.length <= 5) return phone.isEmpty ? 'your phone' : phone;
    final start = phone.substring(0, 4);
    final end = phone.substring(phone.length - 2);
    return '$start...$end';
  }

  static String _normalizePhone(String input) {
    return input.trim().replaceAll(RegExp(r'[\s\-\(\)\.]'), '');
  }
}

enum _Stage { enterPhone, enterCode }

class _ErrorBanner extends StatelessWidget {
  const _ErrorBanner({
    required this.message,
    required this.onDismiss,
  });

  final String message;
  final VoidCallback onDismiss;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        color: Colors.white.withValues(alpha: 0.14),
        borderRadius: BorderRadius.circular(14),
        border: Border.all(color: Colors.white.withValues(alpha: 0.18)),
      ),
      child: Row(
        children: [
          const Icon(Icons.error_outline, color: Colors.white),
          const SizedBox(width: 10),
          Expanded(
            child: Text(
              message,
              style: const TextStyle(color: Colors.white),
            ),
          ),
          IconButton(
            tooltip: 'Dismiss',
            onPressed: onDismiss,
            icon: const Icon(Icons.close, color: Colors.white),
          ),
        ],
      ),
    );
  }
}

class _ResendTicker {
  _ResendTicker(this.onTick);

  final void Function(Duration elapsed) onTick;
  late final Stopwatch _watch = Stopwatch();
  bool _running = false;

  void start() {
    if (_running) return;
    _running = true;
    _watch.start();
    _schedule();
  }

  void _schedule() async {
    while (_running) {
      await Future<void>.delayed(const Duration(milliseconds: 250));
      if (!_running) return;
      onTick(_watch.elapsed);
    }
  }

  void dispose() {
    _running = false;
    _watch.stop();
  }
}
