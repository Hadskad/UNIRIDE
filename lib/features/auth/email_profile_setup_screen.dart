import 'package:firebase_auth/firebase_auth.dart';
import 'package:flutter/material.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'auth_error_mapper.dart';
import 'auth_service.dart';
import 'driver_auth_flow_scaffold.dart';
import 'error_banner.dart';
import 'nigeria_phone_number.dart';
import 'phone_role_selection_screen.dart';

class EmailProfileSetupScreen extends StatefulWidget {
  const EmailProfileSetupScreen({
    super.key,
    required this.authService,
    required this.user,
  });

  final AuthService authService;
  final User user;

  @override
  State<EmailProfileSetupScreen> createState() =>
      _EmailProfileSetupScreenState();
}

class _EmailProfileSetupScreenState extends State<EmailProfileSetupScreen> {
  final _formKey = GlobalKey<FormState>();
  final _name = TextEditingController();
  final _phone = TextEditingController();
  final _plate = TextEditingController();
  PhoneAccountType _role = PhoneAccountType.user;
  bool _loaded = false;
  bool _busy = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    _name.text = widget.user.displayName?.trim() ?? '';
    _loadRole();
  }

  Future<void> _loadRole() async {
    String? saved;
    try {
      final preferences = await SharedPreferences.getInstance();
      saved = preferences.getString('email_signup_role:${widget.user.uid}');
    } catch (_) {
      // Role selection remains available when local preferences cannot load.
    }
    if (mounted) {
      setState(() {
        _role = saved == 'driver'
            ? PhoneAccountType.driver
            : PhoneAccountType.user;
        _loaded = true;
      });
    }
  }

  @override
  void dispose() {
    _name.dispose();
    _phone.dispose();
    _plate.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => DriverAuthFlowScaffold(
    icon: _role == PhoneAccountType.driver
        ? Icons.electric_rickshaw_rounded
        : Icons.person_add_alt_1_rounded,
    stepLabel: 'FINISH EMAIL SETUP',
    title: 'Finish account setup',
    subtitle:
        'Your email is verified. Add your details to activate your account.',
    onClose: _busy ? null : widget.authService.signOut,
    closeTooltip: 'Sign out',
    footer: const Text(
      'Your wallet and role are created only after account setup succeeds.',
    ),
    child: !_loaded
        ? const Center(child: CircularProgressIndicator())
        : Form(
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
                Text(
                  'Account type',
                  style: Theme.of(context).textTheme.titleSmall?.copyWith(
                    color: const Color(0xFF071B45),
                    fontWeight: FontWeight.w800,
                  ),
                ),
                const SizedBox(height: 10),
                AccountTypeToggle(
                  selected: _role,
                  enabled: !_busy,
                  onSelected: (role) => setState(() => _role = role),
                ),
                const SizedBox(height: 14),
                TextFormField(
                  controller: _name,
                  enabled: !_busy,
                  textInputAction: TextInputAction.next,
                  textCapitalization: TextCapitalization.words,
                  autofillHints: const [AutofillHints.name],
                  decoration: const InputDecoration(
                    labelText: 'Full name',
                    prefixIcon: Icon(Icons.badge_outlined),
                  ),
                  validator: (value) {
                    final name = value?.trim() ?? '';
                    return name.isEmpty || name.length > 120
                        ? 'Enter your full name (up to 120 characters).'
                        : null;
                  },
                ),
                const SizedBox(height: 12),
                TextFormField(
                  controller: _phone,
                  enabled: !_busy,
                  keyboardType: TextInputType.phone,
                  textInputAction: TextInputAction.next,
                  autofillHints: const [AutofillHints.telephoneNumber],
                  decoration: const InputDecoration(
                    labelText: 'Contact phone number',
                    hintText: '0801 234 5678',
                    prefixIcon: Icon(Icons.phone_android_rounded),
                    helperText: 'This number is not SMS verified.',
                  ),
                  validator: (value) =>
                      isValidNigeriaMobilePhoneNumber(value ?? '')
                      ? null
                      : 'Enter a valid Nigerian mobile number.',
                ),
                if (_role == PhoneAccountType.driver) ...[
                  const SizedBox(height: 12),
                  TextFormField(
                    controller: _plate,
                    enabled: !_busy,
                    textInputAction: TextInputAction.done,
                    decoration: const InputDecoration(
                      labelText: 'Vehicle plate number',
                      hintText: 'e.g. ABC-123DE',
                      prefixIcon: Icon(Icons.confirmation_number_outlined),
                    ),
                    validator: (value) {
                      final plate = value?.trim() ?? '';
                      return plate.isEmpty || plate.length > 32
                          ? 'Enter a plate number (up to 32 characters).'
                          : null;
                    },
                  ),
                ],
                const SizedBox(height: 12),
                const AuthInfoBanner(
                  message:
                      'This number is reserved for your account but is not SMS verified. Changes require support. Already have a phone account? Sign in to that account instead.',
                ),
                const SizedBox(height: 18),
                FilledButton.icon(
                  onPressed: _busy ? null : _submit,
                  icon: _busy
                      ? const SizedBox(
                          width: 20,
                          height: 20,
                          child: CircularProgressIndicator(
                            strokeWidth: 2.5,
                            color: Colors.white,
                          ),
                        )
                      : const Icon(Icons.check_circle_outline_rounded),
                  label: Text(_busy ? 'Finishing…' : 'Finish setup'),
                ),
                const SizedBox(height: 8),
                TextButton(
                  onPressed: _busy ? null : widget.authService.signOut,
                  child: const Text('Sign out'),
                ),
              ],
            ),
          ),
  );

  Future<void> _submit() async {
    if (!(_formKey.currentState?.validate() ?? false)) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final phone = normalizeNigeriaPhoneNumber(_phone.text);
      if (_role == PhoneAccountType.driver) {
        await widget.authService.completeEmailDriverRegistration(
          name: _name.text.trim(),
          phone: phone,
          plateNumber: _plate.text.trim(),
        );
      } else {
        await widget.authService.completeUserProfile(
          name: _name.text.trim(),
          phone: phone,
          role: AppRole.student,
        );
      }
      try {
        final preferences = await SharedPreferences.getInstance();
        await preferences.remove('email_signup_role:${widget.user.uid}');
      } catch (_) {
        // The completed server profile is authoritative.
      }
    } catch (error, stackTrace) {
      if (mounted) {
        setState(
          () =>
              _error = emailAuthErrorForDisplay(error, stackTrace: stackTrace),
        );
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }
}
