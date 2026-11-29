import 'dart:async';

import 'package:firebase_auth/firebase_auth.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:provider/provider.dart';

import '../../services/connectivity_service.dart';
import 'auth_error_mapper.dart';
import 'auth_service.dart';
import 'driver_auth_flow_scaffold.dart';
import 'phone_verification_reconnect_panel.dart';
import 'phone_verification_request_coordinator.dart';

enum DriverPhoneVerificationPurpose { signup, passwordRecovery }

class DriverPhoneVerificationScreen extends StatefulWidget {
  DriverPhoneVerificationScreen.signup({
    super.key,
    required this.authService,
    required DriverSignupSession session,
    required this.signupPassword,
  }) : purpose = DriverPhoneVerificationPurpose.signup,
       signupSession = session,
       phone = session.draft.phone,
       resumePasswordCompletion = false;

  const DriverPhoneVerificationScreen.passwordRecovery({
    super.key,
    required this.authService,
    required this.phone,
  }) : purpose = DriverPhoneVerificationPurpose.passwordRecovery,
       signupSession = null,
       signupPassword = '',
       resumePasswordCompletion = false;

  const DriverPhoneVerificationScreen.passwordRecoveryCompletion({
    super.key,
    required this.authService,
    required this.phone,
  }) : purpose = DriverPhoneVerificationPurpose.passwordRecovery,
       signupSession = null,
       signupPassword = '',
       resumePasswordCompletion = true;

  final AuthService authService;
  final DriverPhoneVerificationPurpose purpose;
  final DriverSignupSession? signupSession;
  final String signupPassword;
  final String phone;
  final bool resumePasswordCompletion;

  @override
  State<DriverPhoneVerificationScreen> createState() =>
      _DriverPhoneVerificationScreenState();
}

enum _VerificationStage { sending, sendFailed, enterCode, setPassword }

class _DriverPhoneVerificationScreenState
    extends State<DriverPhoneVerificationScreen> {
  final _codeFormKey = GlobalKey<FormState>();
  final _passwordFormKey = GlobalKey<FormState>();
  final _code = TextEditingController();
  final _password = TextEditingController();
  final _confirmation = TextEditingController();

  _VerificationStage _stage = _VerificationStage.sending;
  String? _verificationId;
  int? _resendToken;
  String? _error;
  bool _finishing = false;
  bool _obscurePassword = true;
  bool _obscureConfirmation = true;
  int _secondsLeft = 60;
  Timer? _cooldown;
  late final PhoneVerificationRequestCoordinator _requestCoordinator;
  bool _requestCoordinatorReady = false;

  bool get _isSignup => widget.purpose == DriverPhoneVerificationPurpose.signup;

  @override
  void initState() {
    super.initState();
    if (widget.resumePasswordCompletion) {
      _stage = _VerificationStage.setPassword;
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
    _cooldown?.cancel();
    _code.dispose();
    _password.dispose();
    _confirmation.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final settingPassword = _stage == _VerificationStage.setPassword;
    final sendFailed = _stage == _VerificationStage.sendFailed;
    return PopScope(
      canPop: !settingPassword && !_finishing,
      child: DriverAuthFlowScaffold(
        icon: settingPassword ? Icons.password_rounded : Icons.sms_outlined,
        stepLabel: settingPassword
            ? 'FINAL STEP'
            : _isSignup
            ? 'STEP 2 OF 2'
            : 'SECURE RECOVERY',
        title: settingPassword
            ? 'Create a new password'
            : sendFailed
            ? 'Connection interrupted'
            : _stage == _VerificationStage.sending
            ? 'Sending verification code'
            : 'Verify your phone number',
        subtitle: settingPassword
            ? 'Choose a new password, then sign in again with your phone number.'
            : sendFailed
            ? 'We could not complete the verification request.'
            : 'Enter the 6-digit code sent to ${_maskedPhone(widget.phone)}.',
        onClose: settingPassword || _finishing
            ? null
            : () => Navigator.of(context).maybePop(),
        footer: Text(
          settingPassword
              ? 'For your security, password recovery ends by signing you out.'
              : 'SMS delivery can take a moment. Never share your verification code.',
        ),
        child: AnimatedSwitcher(
          duration: const Duration(milliseconds: 220),
          child: settingPassword
              ? _buildPasswordForm()
              : sendFailed
              ? PhoneVerificationReconnectPanel(
                  isOnline: _requestCoordinator.isOnline,
                  onRetry: () => _sendCode(),
                )
              : _stage == _VerificationStage.sending
              ? _buildSending()
              : _buildCodeForm(),
        ),
      ),
    );
  }

  Widget _buildSending() {
    final isOnline = _requestCoordinator.isOnline;
    return Padding(
      key: const ValueKey('sending-code'),
      padding: const EdgeInsets.symmetric(vertical: 24),
      child: Column(
        children: [
          if (isOnline)
            const CircularProgressIndicator()
          else
            const Icon(
              Icons.cloud_off_outlined,
              color: Color(0xFFC2410C),
              size: 38,
            ),
          const SizedBox(height: 16),
          Text(
            isOnline
                ? 'Contacting Firebase securely…'
                : 'Connection interrupted. Waiting briefly…',
            textAlign: TextAlign.center,
            style: const TextStyle(
              color: Color(0xFF6D7D9F),
              fontWeight: FontWeight.w700,
            ),
          ),
        ],
      ),
    );
  }

  Widget _buildCodeForm() {
    return Form(
      key: _codeFormKey,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          if (_error != null) ...[
            _InlineMessage(message: _error!, isError: true),
            const SizedBox(height: 14),
          ],
          TextFormField(
            controller: _code,
            enabled: !_finishing,
            autofocus: true,
            keyboardType: TextInputType.number,
            textInputAction: TextInputAction.done,
            autofillHints: const [AutofillHints.oneTimeCode],
            inputFormatters: [
              FilteringTextInputFormatter.digitsOnly,
              LengthLimitingTextInputFormatter(6),
            ],
            decoration: const InputDecoration(
              labelText: 'Verification code',
              hintText: '123456',
              prefixIcon: Icon(Icons.lock_clock_outlined),
            ),
            validator: (value) {
              final code = value?.trim() ?? '';
              if (!RegExp(r'^\d{6}$').hasMatch(code)) {
                return 'Enter the 6-digit code.';
              }
              return null;
            },
            onFieldSubmitted: (_) => _finishing ? null : _verifyManualCode(),
          ),
          const SizedBox(height: 18),
          FilledButton.icon(
            onPressed: _finishing ? null : _verifyManualCode,
            icon: _finishing
                ? const SizedBox(
                    width: 18,
                    height: 18,
                    child: CircularProgressIndicator(
                      strokeWidth: 2,
                      color: Colors.white,
                    ),
                  )
                : const Icon(Icons.verified_user_outlined),
            label: Text(_finishing ? 'Verifying…' : 'Verify & continue'),
          ),
          const SizedBox(height: 8),
          Row(
            children: [
              Expanded(
                child: TextButton(
                  onPressed: _finishing || _secondsLeft > 0 ? null : _resend,
                  child: Text(
                    _secondsLeft > 0
                        ? 'Resend in ${_secondsLeft}s'
                        : 'Resend code',
                  ),
                ),
              ),
            ],
          ),
        ],
      ),
    );
  }

  Widget _buildPasswordForm() {
    return Form(
      key: _passwordFormKey,
      child: AutofillGroup(
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            if (_error != null) ...[
              _InlineMessage(message: _error!, isError: true),
              const SizedBox(height: 14),
            ],
            TextFormField(
              controller: _password,
              enabled: !_finishing,
              obscureText: _obscurePassword,
              textInputAction: TextInputAction.next,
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
            const SizedBox(height: 12),
            TextFormField(
              controller: _confirmation,
              enabled: !_finishing,
              obscureText: _obscureConfirmation,
              textInputAction: TextInputAction.done,
              autofillHints: const [AutofillHints.newPassword],
              decoration: InputDecoration(
                labelText: 'Confirm new password',
                prefixIcon: const Icon(Icons.lock_reset_rounded),
                suffixIcon: IconButton(
                  tooltip: _obscureConfirmation
                      ? 'Show password'
                      : 'Hide password',
                  onPressed: () => setState(
                    () => _obscureConfirmation = !_obscureConfirmation,
                  ),
                  icon: Icon(
                    _obscureConfirmation
                        ? Icons.visibility
                        : Icons.visibility_off,
                  ),
                ),
              ),
              validator: (value) {
                final passwordError = _validatePassword(value);
                if (passwordError != null) return passwordError;
                if (value != _password.text) return 'Passwords do not match.';
                return null;
              },
              onFieldSubmitted: (_) => _finishing ? null : _savePassword(),
            ),
            const SizedBox(height: 18),
            FilledButton.icon(
              onPressed: _finishing ? null : _savePassword,
              icon: _finishing
                  ? const SizedBox(
                      width: 18,
                      height: 18,
                      child: CircularProgressIndicator(
                        strokeWidth: 2,
                        color: Colors.white,
                      ),
                    )
                  : const Icon(Icons.check_circle_outline_rounded),
              label: Text(_finishing ? 'Saving…' : 'Save new password'),
            ),
          ],
        ),
      ),
    );
  }

  Future<void> _sendCode({int? forceResendingToken}) async {
    _cooldown?.cancel();
    final generation = await _requestCoordinator.beginRequest();
    if (!mounted || generation == null) return;
    if (mounted) {
      setState(() {
        _stage = _VerificationStage.sending;
        _error = null;
        _secondsLeft = 60;
      });
    }
    try {
      await widget.authService.verifyDriverPhoneNumber(
        phone: widget.phone,
        forceResendingToken: forceResendingToken,
        verificationCompleted: (credential) {
          if (!_requestCoordinator.finishRequest(generation)) return;
          unawaited(_consumeCredential(credential));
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
          _startCooldown();
        },
        codeAutoRetrievalTimeout: (verificationId) {
          if (!mounted || !_requestCoordinator.acceptsCallback(generation)) {
            return;
          }
          setState(() {
            _verificationId = verificationId;
            if (_stage == _VerificationStage.sending) {
              _stage = _VerificationStage.enterCode;
            }
          });
        },
      );
    } catch (error) {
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

  Future<void> _verifyManualCode() async {
    if (!(_codeFormKey.currentState?.validate() ?? false)) return;
    final verificationId = _verificationId;
    if (verificationId == null || verificationId.isEmpty) {
      setState(() => _error = 'Verification expired. Resend the code.');
      return;
    }
    final credential = widget.authService.driverPhoneCredential(
      verificationId: verificationId,
      smsCode: _code.text.trim(),
    );
    _requestCoordinator.cancelRequest();
    await _consumeCredential(credential);
  }

  Future<void> _consumeCredential(PhoneAuthCredential credential) async {
    if (_finishing) return;
    setState(() {
      _finishing = true;
      _error = null;
    });
    try {
      if (_isSignup) {
        await widget.authService.linkAndCompleteDriverSignup(
          session: widget.signupSession!,
          password: widget.signupPassword,
          phoneCredential: credential,
        );
        if (mounted) Navigator.of(context).pop(true);
        return;
      }
      await widget.authService.signInForDriverPasswordRecovery(
        phone: widget.phone,
        phoneCredential: credential,
      );
      if (!mounted) return;
      setState(() {
        _stage = _VerificationStage.setPassword;
        _finishing = false;
        _code.clear();
      });
    } catch (error) {
      if (!mounted) return;
      setState(() {
        _finishing = false;
        _error = authErrorForDisplay(error);
      });
    }
  }

  Future<void> _resend() => _sendCode(forceResendingToken: _resendToken);

  void _startCooldown() {
    _cooldown?.cancel();
    setState(() => _secondsLeft = 60);
    _cooldown = Timer.periodic(const Duration(seconds: 1), (timer) {
      if (!mounted) return;
      if (_secondsLeft <= 1) {
        timer.cancel();
        setState(() => _secondsLeft = 0);
      } else {
        setState(() => _secondsLeft--);
      }
    });
  }

  Future<void> _savePassword() async {
    if (!(_passwordFormKey.currentState?.validate() ?? false)) return;
    setState(() {
      _finishing = true;
      _error = null;
    });
    try {
      await widget.authService.completeDriverPasswordRecovery(_password.text);
      if (mounted && !widget.resumePasswordCompletion) {
        Navigator.of(context).pop(true);
      }
    } catch (error, stackTrace) {
      if (!mounted) return;
      if (widget.authService.currentUser == null) {
        if (!widget.resumePasswordCompletion) {
          Navigator.of(context).pop(false);
        }
        return;
      }
      setState(() {
        _finishing = false;
        _error = authErrorForDisplay(error, stackTrace: stackTrace);
      });
    }
  }

  String? _validatePassword(String? value) {
    final password = value ?? '';
    if (password.length < 6) return 'Use at least 6 characters.';
    if (password.length > 128) return 'Use 128 characters or fewer.';
    return null;
  }
}

class _InlineMessage extends StatelessWidget {
  const _InlineMessage({required this.message, required this.isError});

  final String message;
  final bool isError;

  @override
  Widget build(BuildContext context) {
    final color = isError ? const Color(0xFFB42318) : const Color(0xFF0878E8);
    return Container(
      padding: const EdgeInsets.all(13),
      decoration: BoxDecoration(
        color: color.withValues(alpha: 0.08),
        borderRadius: BorderRadius.circular(14),
        border: Border.all(color: color.withValues(alpha: 0.24)),
      ),
      child: Row(
        children: [
          Icon(
            isError ? Icons.error_outline_rounded : Icons.info_outline_rounded,
            color: color,
          ),
          const SizedBox(width: 10),
          Expanded(
            child: Text(
              message,
              style: TextStyle(color: color, fontWeight: FontWeight.w700),
            ),
          ),
        ],
      ),
    );
  }
}

String _maskedPhone(String phone) {
  final trimmed = phone.trim();
  if (trimmed.length <= 7) return trimmed;
  return '${trimmed.substring(0, 4)} ••• ••${trimmed.substring(trimmed.length - 3)}';
}
