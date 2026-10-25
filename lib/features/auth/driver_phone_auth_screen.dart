import 'package:cloud_functions/cloud_functions.dart';
import 'package:flutter/material.dart';

import 'auth_scaffold.dart';
import 'auth_service.dart';
import 'error_banner.dart';
import 'nigeria_phone_number.dart';

class DriverPhoneAuthScreen extends StatefulWidget {
  const DriverPhoneAuthScreen({super.key, required this.authService});

  final AuthService authService;

  @override
  State<DriverPhoneAuthScreen> createState() => _DriverPhoneAuthScreenState();
}

class _DriverPhoneAuthScreenState extends State<DriverPhoneAuthScreen> {
  final _formKey = GlobalKey<FormState>();
  final _name = TextEditingController();
  final _phone = TextEditingController();
  final _plate = TextEditingController();
  final _password = TextEditingController();
  final _confirmation = TextEditingController();

  bool _signUp = false;
  bool _busy = false;
  bool _obscurePassword = true;
  bool _obscureConfirmation = true;
  String? _error;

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
    return AuthScaffold(
      title: _signUp ? 'Create Driver account' : 'Driver sign in',
      subtitle: _signUp
          ? 'Create your Driver account with a Nigerian phone number and password.'
          : 'Use the phone number and password for your Driver account.',
      actions: [
        IconButton(
          tooltip: 'Close',
          onPressed: _busy ? null : () => Navigator.of(context).maybePop(),
          icon: const Icon(Icons.close, color: Colors.white),
        ),
      ],
      footer: Text(
        _signUp
            ? 'Phone verification and password recovery are not available yet. Keep your password safe.'
            : 'Forgot your password? Self-service recovery is not available yet.',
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
              if (_signUp) ...[
                TextFormField(
                  controller: _name,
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
                keyboardType: TextInputType.phone,
                textInputAction: TextInputAction.next,
                autofillHints: const [AutofillHints.telephoneNumber],
                decoration: const InputDecoration(
                  labelText: 'Nigerian phone number',
                  hintText: '08012345678 or +2348012345678',
                  prefixIcon: Icon(Icons.phone_outlined),
                ),
                validator: (value) {
                  final normalized = normalizeNigeriaPhoneNumber(value ?? '');
                  if (!isValidNigeriaMobilePhoneNumber(normalized)) {
                    return 'Enter a valid Nigerian phone number.';
                  }
                  return null;
                },
                onChanged: (_) => _clearError(),
              ),
              if (_signUp) ...[
                const SizedBox(height: 12),
                TextFormField(
                  controller: _plate,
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
                obscureText: _obscurePassword,
                textInputAction: _signUp
                    ? TextInputAction.next
                    : TextInputAction.done,
                autofillHints: _signUp
                    ? const [AutofillHints.newPassword]
                    : const [AutofillHints.password],
                decoration: InputDecoration(
                  labelText: 'Password',
                  prefixIcon: const Icon(Icons.lock_outline),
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
                validator: _validatePassword,
                onFieldSubmitted: (_) => _signUp || _busy ? null : _submit(),
                onChanged: (_) => _clearError(),
              ),
              if (_signUp) ...[
                const SizedBox(height: 12),
                TextFormField(
                  controller: _confirmation,
                  obscureText: _obscureConfirmation,
                  textInputAction: TextInputAction.done,
                  autofillHints: const [AutofillHints.newPassword],
                  decoration: InputDecoration(
                    labelText: 'Confirm password',
                    prefixIcon: const Icon(Icons.lock_outline),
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
                    if (value != _password.text) {
                      return 'Passwords do not match.';
                    }
                    return _validatePassword(value);
                  },
                  onFieldSubmitted: (_) => _busy ? null : _submit(),
                ),
              ],
              const SizedBox(height: 10),
              Align(
                alignment: Alignment.centerLeft,
                child: TextButton(
                  onPressed: _busy
                      ? null
                      : () => setState(() {
                          _signUp = !_signUp;
                          _error = null;
                        }),
                  child: Text(
                    _signUp
                        ? 'I already have a Driver account'
                        : 'Create a Driver account',
                  ),
                ),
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
                      : Text(_signUp ? 'Create Driver account' : 'Sign in'),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }

  String? _validatePassword(String? value) {
    final password = value ?? '';
    if (password.length < 6) return 'Use at least 6 characters.';
    if (password.length > 128) return 'Use 128 characters or fewer.';
    return null;
  }

  void _clearError() {
    if (_error != null) setState(() => _error = null);
  }

  Future<void> _submit() async {
    if (!_formKey.currentState!.validate()) return;
    final phone = normalizeNigeriaPhoneNumber(_phone.text);
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      if (_signUp) {
        await widget.authService.createDriverWithPhonePassword(
          name: _name.text.trim(),
          phone: phone,
          plateNumber: _plate.text.trim(),
          password: _password.text,
        );
      } else {
        await widget.authService.signInDriverWithPhone(
          phone: phone,
          password: _password.text,
        );
      }
      if (mounted) Navigator.of(context).pop();
    } on FirebaseFunctionsException catch (error) {
      if (!mounted) return;
      if (_signUp && widget.authService.isPhonePasswordDriver()) {
        // Firebase Auth creation succeeded but provisioning did not. The shell
        // owns the recoverable setup experience, including plate correction.
        Navigator.of(context).pop();
        return;
      }
      final details = error.details;
      final reason = details is Map ? details['reason']?.toString() : null;
      setState(() {
        _error = reason == 'DRIVER_APP_UPDATE_REQUIRED'
            ? 'Update UniRide to create a Driver account.'
            : reason == 'DRIVER_PHONE_SIGNUP_DISABLED'
            ? 'Driver registration is temporarily unavailable. Existing Drivers can still sign in.'
            : _genericError;
      });
    } catch (_) {
      if (!mounted) return;
      if (_signUp && widget.authService.isPhonePasswordDriver()) {
        Navigator.of(context).pop();
        return;
      }
      setState(() => _error = _genericError);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  String get _genericError => _signUp
      ? 'Unable to create or access this Driver account. If it already exists, sign in instead.'
      : 'Unable to sign in. Check your phone number and password, then try again.';
}
