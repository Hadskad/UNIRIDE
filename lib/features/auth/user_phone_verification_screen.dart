import 'dart:async';

import 'package:firebase_auth/firebase_auth.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:provider/provider.dart';

import '../../services/connectivity_service.dart';
import 'auth_error_mapper.dart';
import 'auth_service.dart';
import 'driver_auth_flow_scaffold.dart';
import 'error_banner.dart';
import 'phone_verification_reconnect_panel.dart';
import 'phone_verification_request_coordinator.dart';

enum UserPhoneVerificationPurpose { signup, passwordRecovery }

class UserPhoneVerificationScreen extends StatefulWidget {
  UserPhoneVerificationScreen.signup({
    super.key,
    required this.authService,
    required UserSignupSession signupSession,
    required this.signupPassword,
  }) : purpose = UserPhoneVerificationPurpose.signup,
       session = signupSession,
       phone = signupSession.draft.phone,
       resumePasswordCompletion = false;

  const UserPhoneVerificationScreen.passwordRecovery({
    super.key,
    required this.authService,
    required this.phone,
  }) : purpose = UserPhoneVerificationPurpose.passwordRecovery,
       session = null,
       signupPassword = '',
       resumePasswordCompletion = false;

  const UserPhoneVerificationScreen.passwordRecoveryCompletion({
    super.key,
    required this.authService,
    required this.phone,
  }) : purpose = UserPhoneVerificationPurpose.passwordRecovery,
       session = null,
       signupPassword = '',
       resumePasswordCompletion = true;

  final AuthService authService;
  final UserSignupSession? session;
  final String signupPassword;
  final String phone;
  final UserPhoneVerificationPurpose purpose;
  final bool resumePasswordCompletion;

  @override
  State<UserPhoneVerificationScreen> createState() =>
      _UserPhoneVerificationScreenState();
}

enum _VerificationStage {
  sending,
  sendFailed,
  enterCode,
  newPassword,
  completing,
}

class _UserPhoneVerificationScreenState
    extends State<UserPhoneVerificationScreen> {
  final _codeController = TextEditingController();
  final _passwordController = TextEditingController();
  final _confirmController = TextEditingController();
  final _passwordFormKey = GlobalKey<FormState>();

  _VerificationStage _stage = _VerificationStage.sending;
  String? _verificationId;
  int? _resendToken;
  String? _error;
  Timer? _timer;
  int _secondsLeft = 0;
  bool _finishing = false;
  bool _obscurePassword = true;
  late final PhoneVerificationRequestCoordinator _requestCoordinator;
  bool _requestCoordinatorReady = false;

  bool get _isSignup => widget.purpose == UserPhoneVerificationPurpose.signup;

  @override
  void initState() {
    super.initState();
    if (widget.resumePasswordCompletion) {
      _stage = _VerificationStage.newPassword;
    } else {
      WidgetsBinding.instance.addPostFrameCallback((_) => _sendCode());
    }
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (_requestCoordinatorReady) return;
    _requestCoordinator = PhoneVerificationRequestCoordinator(
      connectivity: context.read<ConnectivityService>(),
    )..addListener(_handleRequestStateChanged);
    _requestCoordinatorReady = true;
  }

  @override
  void dispose() {
    if (_requestCoordinatorReady) {
      _requestCoordinator.removeListener(_handleRequestStateChanged);
      _requestCoordinator.dispose();
    }
    _timer?.cancel();
    _codeController.dispose();
    _passwordController.dispose();
    _confirmController.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final enteringPassword = _stage == _VerificationStage.newPassword;
    final sendFailed = _stage == _VerificationStage.sendFailed;
    return DriverAuthFlowScaffold(
      title: enteringPassword
          ? 'Create a new password'
          : sendFailed
          ? 'Connection interrupted'
          : 'Verify your number',
      subtitle: enteringPassword
          ? 'Choose the password you will use with ${widget.phone}.'
          : sendFailed
          ? 'We could not complete the verification request.'
          : 'Enter the 6-digit code sent to ${widget.phone}.',
      icon: enteringPassword ? Icons.lock_reset_rounded : Icons.sms_rounded,
      stepLabel: enteringPassword ? 'Final step' : 'Secure verification',
      onClose: _finishing
          ? null
          : () async {
              if (_isSignup) {
                await _cancelSignupAndClose();
              } else if (mounted) {
                Navigator.of(context).pop(false);
              }
            },
      footer: const Text(
        'Never share your verification code or password with anyone.',
      ),
      child: AnimatedSwitcher(
        duration: const Duration(milliseconds: 220),
        child: enteringPassword
            ? _buildPasswordForm()
            : sendFailed
            ? PhoneVerificationReconnectPanel(
                isOnline: _requestCoordinator.isOnline,
                onRetry: () => _sendCode(),
              )
            : _buildCodeForm(),
      ),
    );
  }

  Widget _buildCodeForm() {
    final waiting = _stage == _VerificationStage.sending;
    return Column(
      key: const ValueKey('user-code'),
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (_error != null) ...[
          AuthErrorBanner(
            message: _error!,
            onDismiss: () => setState(() => _error = null),
          ),
          const SizedBox(height: 16),
        ],
        if (waiting && !_requestCoordinator.isOnline) ...[
          Container(
            padding: const EdgeInsets.all(12),
            decoration: BoxDecoration(
              color: const Color(0xFFFFF7ED),
              borderRadius: BorderRadius.circular(14),
              border: Border.all(color: const Color(0xFFFED7AA)),
            ),
            child: const Row(
              children: [
                Icon(Icons.cloud_off_outlined, color: Color(0xFFC2410C)),
                SizedBox(width: 10),
                Expanded(
                  child: Text(
                    'Connection interrupted. Waiting briefly to reconnect…',
                    style: TextStyle(
                      color: Color(0xFF9A3412),
                      fontWeight: FontWeight.w700,
                    ),
                  ),
                ),
              ],
            ),
          ),
          const SizedBox(height: 16),
        ],
        TextFormField(
          controller: _codeController,
          enabled: !waiting && !_finishing,
          autofocus: !waiting,
          keyboardType: TextInputType.number,
          textInputAction: TextInputAction.done,
          autofillHints: const [AutofillHints.oneTimeCode],
          inputFormatters: [
            FilteringTextInputFormatter.digitsOnly,
            LengthLimitingTextInputFormatter(6),
          ],
          textAlign: TextAlign.center,
          style: const TextStyle(
            fontSize: 25,
            fontWeight: FontWeight.w800,
            letterSpacing: 8,
          ),
          decoration: InputDecoration(
            labelText: waiting ? 'Requesting code…' : 'Verification code',
            prefixIcon: const Icon(Icons.password_rounded),
          ),
          onChanged: (value) {
            if (value.length == 6 && !_finishing) _submitCode();
          },
          onFieldSubmitted: (_) => _submitCode(),
        ),
        const SizedBox(height: 18),
        FilledButton(
          onPressed: waiting || _finishing ? null : _submitCode,
          child: _finishing || waiting
              ? const SizedBox(
                  width: 22,
                  height: 22,
                  child: CircularProgressIndicator(strokeWidth: 2.5),
                )
              : const Text('Verify and continue'),
        ),
        const SizedBox(height: 10),
        TextButton(
          onPressed: _secondsLeft == 0 && !_finishing ? _resendCode : null,
          child: Text(
            _secondsLeft > 0
                ? 'Resend code in ${_secondsLeft}s'
                : 'Resend code',
          ),
        ),
      ],
    );
  }

  Widget _buildPasswordForm() {
    return Form(
      key: _passwordFormKey,
      child: Column(
        key: const ValueKey('user-new-password'),
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          if (_error != null) ...[
            AuthErrorBanner(
              message: _error!,
              onDismiss: () => setState(() => _error = null),
            ),
            const SizedBox(height: 16),
          ],
          TextFormField(
            controller: _passwordController,
            obscureText: _obscurePassword,
            autofillHints: const [AutofillHints.newPassword],
            decoration: InputDecoration(
              labelText: 'New password',
              prefixIcon: const Icon(Icons.lock_outline_rounded),
              suffixIcon: IconButton(
                tooltip: _obscurePassword ? 'Show password' : 'Hide password',
                onPressed: () =>
                    setState(() => _obscurePassword = !_obscurePassword),
                icon: Icon(
                  _obscurePassword ? Icons.visibility : Icons.visibility_off,
                ),
              ),
            ),
            validator: _validatePassword,
          ),
          const SizedBox(height: 14),
          TextFormField(
            controller: _confirmController,
            obscureText: true,
            autofillHints: const [AutofillHints.newPassword],
            decoration: const InputDecoration(
              labelText: 'Confirm new password',
              prefixIcon: Icon(Icons.lock_outline_rounded),
            ),
            validator: (value) {
              final error = _validatePassword(value);
              if (error != null) return error;
              if (value != _passwordController.text) {
                return 'Passwords do not match.';
              }
              return null;
            },
            onFieldSubmitted: (_) => _completePasswordRecovery(),
          ),
          const SizedBox(height: 18),
          FilledButton(
            onPressed: _finishing ? null : _completePasswordRecovery,
            child: _finishing
                ? const SizedBox(
                    width: 22,
                    height: 22,
                    child: CircularProgressIndicator(strokeWidth: 2.5),
                  )
                : const Text('Save new password'),
          ),
        ],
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

  Future<void> _sendCode({int? forceResendingToken}) async {
    _timer?.cancel();
    final generation = await _requestCoordinator.beginRequest();
    if (!mounted || generation == null) return;
    if (mounted) {
      setState(() {
        _stage = _VerificationStage.sending;
        _error = null;
      });
    }
    try {
      await widget.authService.verifyUserPhoneNumber(
        phone: widget.phone,
        forceResendingToken: forceResendingToken,
        verificationCompleted: (credential) {
          if (!mounted || !_requestCoordinator.finishRequest(generation)) {
            return;
          }
          unawaited(_finishWithCredential(credential));
        },
        verificationFailed: (error) {
          if (!mounted) return;
          if (_isRetryableNetworkError(error)) {
            _requestCoordinator.requireRetry(
              generation,
              reason: _requestCoordinator.isOnline
                  ? PhoneVerificationRetryReason.networkFailure
                  : PhoneVerificationRetryReason.offline,
            );
            return;
          }
          if (!_requestCoordinator.finishRequest(generation)) return;
          setState(() {
            _stage = _VerificationStage.enterCode;
            _error = authErrorForDisplay(error);
            _secondsLeft = 0;
          });
        },
        codeSent: (verificationId, resendToken) {
          if (!mounted || !_requestCoordinator.markCodeSent(generation)) {
            return;
          }
          setState(() {
            _verificationId = verificationId;
            _resendToken = resendToken;
            _stage = _VerificationStage.enterCode;
            _error = null;
          });
          _startCountdown();
        },
        codeAutoRetrievalTimeout: (verificationId) {
          if (!mounted || !_requestCoordinator.acceptsCallback(generation)) {
            return;
          }
          _verificationId = verificationId;
        },
      );
    } catch (error, stackTrace) {
      if (!mounted) return;
      if (_isRetryableNetworkError(error)) {
        _requestCoordinator.requireRetry(
          generation,
          reason: _requestCoordinator.isOnline
              ? PhoneVerificationRetryReason.networkFailure
              : PhoneVerificationRetryReason.offline,
        );
        return;
      }
      if (!_requestCoordinator.finishRequest(generation)) return;
      setState(() {
        _stage = _VerificationStage.enterCode;
        _error = authErrorForDisplay(error, stackTrace: stackTrace);
        _secondsLeft = 0;
      });
    }
  }

  void _handleRequestStateChanged() {
    if (!mounted) return;
    setState(() {
      if (_requestCoordinator.phase ==
          PhoneVerificationRequestPhase.retryRequired) {
        _stage = _VerificationStage.sendFailed;
        _error = null;
        _secondsLeft = 0;
      }
    });
  }

  bool _isRetryableNetworkError(Object error) {
    return !_requestCoordinator.isOnline ||
        (error is FirebaseAuthException &&
            error.code == 'network-request-failed');
  }

  void _startCountdown() {
    _timer?.cancel();
    setState(() => _secondsLeft = 45);
    _timer = Timer.periodic(const Duration(seconds: 1), (timer) {
      if (!mounted || _secondsLeft <= 1) {
        timer.cancel();
        if (mounted) setState(() => _secondsLeft = 0);
        return;
      }
      setState(() => _secondsLeft -= 1);
    });
  }

  void _resendCode() {
    _codeController.clear();
    _sendCode(forceResendingToken: _resendToken);
  }

  Future<void> _submitCode() async {
    if (_finishing) return;
    final verificationId = _verificationId;
    final code = _codeController.text.trim();
    if (verificationId == null || code.length != 6) {
      setState(() => _error = 'Enter the complete 6-digit code.');
      return;
    }
    final credential = widget.authService.userPhoneCredential(
      verificationId: verificationId,
      smsCode: code,
    );
    _requestCoordinator.cancelRequest();
    await _finishWithCredential(credential);
  }

  Future<void> _finishWithCredential(PhoneAuthCredential credential) async {
    if (_finishing) return;
    setState(() {
      _finishing = true;
      _stage = _VerificationStage.completing;
      _error = null;
    });
    try {
      if (_isSignup) {
        await widget.authService.linkAndCompleteUserSignup(
          session: widget.session!,
          password: widget.signupPassword,
          phoneCredential: credential,
        );
        if (mounted) {
          ScaffoldMessenger.of(context).showSnackBar(
            const SnackBar(content: Text('Account created successfully.')),
          );
          Navigator.of(context).popUntil((route) => route.isFirst);
        }
      } else {
        await widget.authService.signInForUserPasswordRecovery(
          phone: widget.phone,
          phoneCredential: credential,
        );
        if (mounted) {
          setState(() {
            _finishing = false;
            _stage = _VerificationStage.newPassword;
          });
        }
      }
    } catch (error, stackTrace) {
      if (!mounted) return;
      setState(() {
        _finishing = false;
        _stage = _VerificationStage.enterCode;
        _error = authErrorForDisplay(error, stackTrace: stackTrace);
      });
    }
  }

  Future<void> _completePasswordRecovery() async {
    if (_finishing || !(_passwordFormKey.currentState?.validate() ?? false)) {
      return;
    }
    setState(() {
      _finishing = true;
      _error = null;
    });
    try {
      await widget.authService.completeUserPasswordRecovery(
        _passwordController.text,
      );
      if (!mounted) return;
      if (widget.resumePasswordCompletion) {
        Navigator.of(context).popUntil((route) => route.isFirst);
      } else {
        Navigator.of(context).pop(true);
      }
    } catch (error, stackTrace) {
      if (!mounted) return;
      setState(() {
        _finishing = false;
        _error = authErrorForDisplay(error, stackTrace: stackTrace);
      });
    }
  }

  Future<void> _cancelSignupAndClose() async {
    if (_finishing) return;
    _requestCoordinator.cancelRequest();
    _timer?.cancel();
    setState(() => _finishing = true);
    try {
      await widget.authService.cancelUnprovisionedUserSignup();
      if (mounted) Navigator.of(context).popUntil((route) => route.isFirst);
    } catch (error, stackTrace) {
      if (!mounted) return;
      setState(() {
        _finishing = false;
        _error = authErrorForDisplay(error, stackTrace: stackTrace);
      });
    }
  }
}
