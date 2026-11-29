import 'package:cloud_functions/cloud_functions.dart';
import 'package:flutter/material.dart';
import 'package:url_launcher/url_launcher.dart';

import 'auth_error_mapper.dart';
import 'auth_mode_selector.dart';
import 'auth_service.dart';
import 'driver_auth_flow_scaffold.dart';
import 'driver_phone_verification_screen.dart';
import 'nigeria_phone_number.dart';
import 'phone_number_confirmation_dialog.dart';

class DriverPhoneAuthScreen extends StatefulWidget {
  const DriverPhoneAuthScreen({super.key, required this.authService});

  final AuthService authService;

  @override
  State<DriverPhoneAuthScreen> createState() => _DriverPhoneAuthScreenState();
}

class _DriverPhoneAuthScreenState extends State<DriverPhoneAuthScreen> {
  static final Uri _privacyPolicyUri = Uri.parse(
    'https://docs.google.com/document/d/e/2PACX-1vSDqHQ9L4tjLhfTtic7kBMaIso_dNzM5Gt2VWbOsRDykMMoukALLp0CSBmTOCaLbM6918YXiAXydT_3/pub',
  );
  static final Uri _termsUri = Uri.parse(
    'https://docs.google.com/document/d/e/2PACX-1vTD7cUEciQkaNy-lfg9dU7Oc0eXYm5EKfRf-tS4ljAUvrhE8hECrv2j-Ib5TmW-xCf32B3xoCsmZIsL/pub',
  );

  final _formKey = GlobalKey<FormState>();
  final _name = TextEditingController();
  final _phone = TextEditingController();
  final _plate = TextEditingController();
  final _password = TextEditingController();
  final _confirmation = TextEditingController();

  bool _signUp = true;
  bool _busy = false;
  bool _obscurePassword = true;
  bool _obscureConfirmation = true;
  String? _error;
  String? _notice;

  @override
  void initState() {
    super.initState();
    final draft = widget.authService.readPendingDriverSignupDraft();
    if (draft != null) {
      _name.text = draft.name;
      _phone.text = draft.phone;
      _plate.text = draft.plateNumber;
    }
  }

  @override
  void dispose() {
    _name.dispose();
    _phone.dispose();
    _plate.dispose();
    _password.dispose();
    _confirmation.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return DriverAuthFlowScaffold(
      icon: _signUp ? Icons.person_add_alt_1_rounded : Icons.login_rounded,
      stepLabel: _signUp ? 'STEP 1 OF 2' : 'DRIVER ACCESS',
      title: _signUp ? 'Create Driver account' : 'Welcome back, Driver',
      subtitle: _signUp
          ? 'Add your details, then verify your Nigerian phone number by SMS.'
          : 'Sign in with the phone number and password for your Driver account.',
      onClose: _busy ? null : () => Navigator.of(context).maybePop(),
      footer: Text(
        _signUp
            ? ''
            : '',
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
                  _notice = null;
                }),
              ),
              const SizedBox(height: 18),
              if (_error != null) ...[
                _InlineNotice(message: _error!, isError: true),
                const SizedBox(height: 14),
              ],
              if (_notice != null) ...[
                _InlineNotice(message: _notice!, isError: false),
                const SizedBox(height: 14),
              ],
              if (_signUp) ...[
                TextFormField(
                  controller: _name,
                  enabled: !_busy,
                  textInputAction: TextInputAction.next,
                  autofillHints: const [AutofillHints.name],
                  decoration: const InputDecoration(
                    labelText: 'Full name',
                    prefixIcon: Icon(Icons.badge_outlined),
                  ),
                  validator: (value) {
                    final normalized = value?.trim() ?? '';
                    if (normalized.isEmpty) return 'Enter your name.';
                    if (normalized.length > 120) {
                      return 'Use 120 characters or fewer.';
                    }
                    return null;
                  },
                ),
                const SizedBox(height: 12),
              ],
              TextFormField(
                controller: _phone,
                enabled: !_busy,
                keyboardType: TextInputType.phone,
                textInputAction: TextInputAction.next,
                autofillHints: const [AutofillHints.telephoneNumber],
                decoration: const InputDecoration(
                  labelText: 'Nigerian phone number',
                  hintText: '08012345678',
                  prefixIcon: Icon(Icons.phone_android_rounded),
                ),
                validator: _validatePhone,
                onChanged: (_) => _clearMessages(),
              ),
              if (_signUp) ...[
                const SizedBox(height: 12),
                TextFormField(
                  controller: _plate,
                  enabled: !_busy,
                  textCapitalization: TextCapitalization.none,
                  textInputAction: TextInputAction.next,
                  decoration: const InputDecoration(
                    labelText: 'Plate number',
                    hintText: 'e.g. ABC-123DE',
                    prefixIcon: Icon(Icons.confirmation_number_outlined),
                  ),
                  validator: (value) {
                    final normalized = value?.trim() ?? '';
                    if (normalized.isEmpty) return 'Enter your plate number.';
                    if (normalized.length > 32) {
                      return 'Use 32 characters or fewer.';
                    }
                    return null;
                  },
                ),
              ],
              const SizedBox(height: 12),
              TextFormField(
                controller: _password,
                enabled: !_busy,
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
                validator: _validatePassword,
                onFieldSubmitted: (_) => _signUp || _busy ? null : _submit(),
                onChanged: (_) => _clearMessages(),
              ),
              if (_signUp) ...[
                const SizedBox(height: 12),
                TextFormField(
                  controller: _confirmation,
                  enabled: !_busy,
                  obscureText: _obscureConfirmation,
                  textInputAction: TextInputAction.done,
                  autofillHints: const [AutofillHints.newPassword],
                  decoration: InputDecoration(
                    labelText: 'Confirm password',
                    prefixIcon: const Icon(Icons.lock_reset_rounded),
                    suffixIcon: IconButton(
                      tooltip: _obscureConfirmation
                          ? 'Show password'
                          : 'Hide password',
                      onPressed: _busy
                          ? null
                          : () => setState(
                              () =>
                                  _obscureConfirmation = !_obscureConfirmation,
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
                    if (value != _password.text) {
                      return 'Passwords do not match.';
                    }
                    return null;
                  },
                  onFieldSubmitted: (_) => _busy ? null : _submit(),
                ),
                const SizedBox(height: 16),
                _buildConsentNotice(),
              ] else ...[
                Align(
                  alignment: Alignment.centerRight,
                  child: TextButton(
                    onPressed: _busy ? null : _startPasswordRecovery,
                    child: const Text('Forgot password?'),
                  ),
                ),
              ],
              const SizedBox(height: 16),
              FilledButton.icon(
                onPressed: _busy ? null : _submit,
                icon: _busy
                    ? const SizedBox(
                        width: 18,
                        height: 18,
                        child: CircularProgressIndicator(
                          strokeWidth: 2,
                          color: Colors.white,
                        ),
                      )
                    : Icon(
                        _signUp
                            ? Icons.sms_outlined
                            : Icons.arrow_forward_rounded,
                      ),
                label: Text(
                  _busy
                      ? 'Please wait…'
                      : _signUp
                      ? 'Review & send code'
                      : 'Sign in',
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }

  Widget _buildConsentNotice() {
    return Container(
      padding: const EdgeInsets.all(13),
      decoration: BoxDecoration(
        color: const Color(0xFFEAF4FF),
        borderRadius: BorderRadius.circular(14),
        border: Border.all(color: const Color(0xFFC9DDF4)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          const Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Icon(Icons.shield_outlined, color: Color(0xFF0878E8), size: 20),
              SizedBox(width: 9),
              Expanded(
                child: Text(
                  'By continuing, you agree that your phone number will be sent to and stored by Google for SMS verification and abuse prevention.',
                  style: TextStyle(
                    color: Color(0xFF395477),
                    height: 1.35,
                    fontSize: 12.5,
                    fontWeight: FontWeight.w600,
                  ),
                ),
              ),
            ],
          ),
          const SizedBox(height: 5),
          Wrap(
            spacing: 2,
            children: [
              TextButton(
                onPressed: () => _openLegalLink(_privacyPolicyUri),
                child: const Text('Privacy Policy'),
              ),
              TextButton(
                onPressed: () => _openLegalLink(_termsUri),
                child: const Text('Terms of Service'),
              ),
            ],
          ),
        ],
      ),
    );
  }

  String? _validatePhone(String? value) {
    final normalized = normalizeNigeriaPhoneNumber(value ?? '');
    if (!isValidNigeriaMobilePhoneNumber(normalized)) {
      return 'Enter a valid Nigerian mobile number.';
    }
    return null;
  }

  String? _validatePassword(String? value) {
    final password = value ?? '';
    if (password.length < 6) return 'Use at least 6 characters.';
    if (password.length > 128) return 'Use 128 characters or fewer.';
    return null;
  }

  void _clearMessages() {
    if (_error != null || _notice != null) {
      setState(() {
        _error = null;
        _notice = null;
      });
    }
  }

  Future<void> _submit() async {
    if (!(_formKey.currentState?.validate() ?? false)) return;
    final phone = normalizeNigeriaPhoneNumber(_phone.text);
    if (_signUp &&
        !await showPhoneNumberConfirmationDialog(
          context: context,
          phoneNumber: phone,
        )) {
      return;
    }
    if (!mounted) return;
    setState(() {
      _busy = true;
      _error = null;
      _notice = null;
    });
    try {
      if (_signUp) {
        final result = await widget.authService.beginDriverPhoneSignup(
          name: _name.text.trim(),
          phone: phone,
          plateNumber: _plate.text.trim(),
          password: _password.text,
        );
        if (!mounted) return;
        final session = result.session;
        if (session == null) {
          Navigator.of(context).popUntil((route) => route.isFirst);
          return;
        }
        final completed = await Navigator.of(context).push<bool>(
          MaterialPageRoute(
            builder: (_) => DriverPhoneVerificationScreen.signup(
              authService: widget.authService,
              session: session,
              signupPassword: _password.text,
            ),
          ),
        );
        if (mounted && completed == true) {
          Navigator.of(context).pop();
        }
      } else {
        await widget.authService.signInDriverWithPhone(
          phone: phone,
          password: _password.text,
        );
        if (mounted) Navigator.of(context).pop();
      }
    } on FirebaseFunctionsException catch (error) {
      if (!mounted) return;
      final details = error.details;
      final reason = details is Map ? details['reason']?.toString() : null;
      setState(() {
        _error = exposesRawAuthDiagnostics
            ? authErrorForDisplay(error)
            : switch (reason) {
                'DRIVER_APP_UPDATE_REQUIRED' =>
                  'Update DigiCamp to create a Driver account.',
                'DRIVER_PHONE_SIGNUP_DISABLED' =>
                  'Driver registration is temporarily unavailable. Existing Drivers can still sign in.',
                _ => friendlyAuthError(error),
              };
      });
    } catch (error, stackTrace) {
      if (!mounted) return;
      setState(
        () => _error = authErrorForDisplay(error, stackTrace: stackTrace),
      );
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _startPasswordRecovery() async {
    if (_validatePhone(_phone.text) != null) {
      _formKey.currentState?.validate();
      return;
    }
    final phone = normalizeNigeriaPhoneNumber(_phone.text);
    setState(() {
      _busy = true;
      _error = null;
      _notice = null;
    });
    try {
      await widget.authService.prepareDriverPasswordRecovery(phone);
      if (!mounted) return;
      final completed = await Navigator.of(context).push<bool>(
        MaterialPageRoute(
          builder: (_) => DriverPhoneVerificationScreen.passwordRecovery(
            authService: widget.authService,
            phone: phone,
          ),
        ),
      );
      if (completed != true) {
        await widget.authService.clearPendingDriverPasswordRecovery();
        return;
      }
      if (!mounted) return;
      setState(() {
        _notice = 'Password updated. Sign in with your new password.';
        _password.clear();
      });
    } catch (error, stackTrace) {
      if (!mounted) return;
      setState(() {
        _error = exposesRawAuthDiagnostics
            ? authErrorForDisplay(error, stackTrace: stackTrace)
            : error is FirebaseFunctionsException &&
                  error.details is Map &&
                  (error.details as Map)['reason'] ==
                      'DRIVER_PHONE_RECOVERY_UNAVAILABLE'
            ? 'SMS recovery is unavailable for this account. Contact DigiCamp support for help.'
            : friendlyAuthError(error);
      });
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _openLegalLink(Uri uri) async {
    try {
      final opened = await launchUrl(uri, mode: LaunchMode.externalApplication);
      if (!opened && mounted) {
        setState(() => _error = 'Could not open that page. Please try again.');
      }
    } catch (_) {
      if (mounted) {
        setState(() => _error = 'Could not open that page. Please try again.');
      }
    }
  }
}

class _InlineNotice extends StatelessWidget {
  const _InlineNotice({required this.message, required this.isError});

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
            isError
                ? Icons.error_outline_rounded
                : Icons.check_circle_outline_rounded,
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
