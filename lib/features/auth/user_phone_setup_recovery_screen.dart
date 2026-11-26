import 'package:firebase_auth/firebase_auth.dart';
import 'package:flutter/material.dart';

import 'auth_error_mapper.dart';
import 'auth_service.dart';
import 'driver_auth_flow_scaffold.dart';
import 'error_banner.dart';
import 'nigeria_phone_number.dart';
import 'user_phone_verification_screen.dart';

class UserPhoneSetupRecoveryScreen extends StatefulWidget {
  const UserPhoneSetupRecoveryScreen({
    super.key,
    required this.authService,
    required this.user,
  });

  final AuthService authService;
  final User user;

  @override
  State<UserPhoneSetupRecoveryScreen> createState() =>
      _UserPhoneSetupRecoveryScreenState();
}

class _UserPhoneSetupRecoveryScreenState
    extends State<UserPhoneSetupRecoveryScreen> {
  final _formKey = GlobalKey<FormState>();
  late final TextEditingController _name;
  late final TextEditingController _phone;
  bool _busy = false;
  bool _cancelling = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    final draft =
        widget.authService.readUserSignupDraft(widget.user.uid) ??
        widget.authService.readPendingUserSignupDraft();
    _name = TextEditingController(text: draft?.name ?? '');
    _phone = TextEditingController(
      text: draft?.phone ?? widget.user.phoneNumber ?? '',
    );
  }

  @override
  void dispose() {
    _name.dispose();
    _phone.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return DriverAuthFlowScaffold(
      title: 'Finish your User account',
      subtitle:
          'Your secure login was created, but profile and wallet setup still needs to finish.',
      icon: Icons.manage_accounts_rounded,
      stepLabel: 'Resume setup',
      footer: const Text(
        'Your User role, profile, claims and wallet are created together after verification.',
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
              const SizedBox(height: 16),
            ],
            Container(
              padding: const EdgeInsets.all(14),
              decoration: BoxDecoration(
                color: const Color(0xFFFFF7E2),
                borderRadius: BorderRadius.circular(15),
                border: Border.all(color: const Color(0xFFF2D58A)),
              ),
              child: const Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Icon(Icons.info_outline_rounded, color: Color(0xFF8A6200)),
                  SizedBox(width: 10),
                  Expanded(
                    child: Text(
                      'Do not create another account. Continue here to safely resume this one.',
                    ),
                  ),
                ],
              ),
            ),
            const SizedBox(height: 16),
            TextFormField(
              controller: _name,
              textCapitalization: TextCapitalization.words,
              textInputAction: TextInputAction.next,
              decoration: const InputDecoration(
                labelText: 'Full name',
                prefixIcon: Icon(Icons.badge_outlined),
              ),
              validator: (value) {
                final name = value?.trim() ?? '';
                if (name.length < 2) return 'Enter your full name.';
                if (name.length > 120) return 'Name is too long.';
                return null;
              },
            ),
            const SizedBox(height: 14),
            TextFormField(
              controller: _phone,
              keyboardType: TextInputType.phone,
              textInputAction: TextInputAction.done,
              decoration: const InputDecoration(
                labelText: 'Phone number',
                prefixIcon: Icon(Icons.phone_android_rounded),
              ),
              validator: (value) => isValidNigeriaMobilePhoneNumber(value ?? '')
                  ? null
                  : 'Enter a valid Nigerian mobile number.',
              onFieldSubmitted: (_) => _busy ? null : _resume(),
            ),
            const SizedBox(height: 20),
            FilledButton(
              onPressed: _busy || _cancelling ? null : _resume,
              child: _busy
                  ? const SizedBox(
                      width: 22,
                      height: 22,
                      child: CircularProgressIndicator(strokeWidth: 2.5),
                    )
                  : const Text('Continue setup'),
            ),
            const SizedBox(height: 10),
            TextButton(
              onPressed: _busy || _cancelling ? null : _cancel,
              child: _cancelling
                  ? const Text('Cancelling…')
                  : const Text('Cancel this incomplete account'),
            ),
          ],
        ),
      ),
    );
  }

  Future<void> _resume() async {
    if (_busy || !(_formKey.currentState?.validate() ?? false)) return;
    final phone = normalizeNigeriaPhoneNumber(_phone.text);
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final session = await widget.authService.prepareUserPhoneSignupRecovery(
        name: _name.text.trim(),
        phone: phone,
      );
      if (session == null || !mounted) return;
      if (widget.authService.hasLinkedUserPhone(phone)) {
        await widget.authService.linkAndCompleteUserSignup(session: session);
        return;
      }
      await Navigator.of(context).push(
        MaterialPageRoute(
          builder: (_) => UserPhoneVerificationScreen.signup(
            authService: widget.authService,
            signupSession: session,
          ),
        ),
      );
    } catch (error, stackTrace) {
      if (!mounted) return;
      setState(
        () => _error = authErrorForDisplay(error, stackTrace: stackTrace),
      );
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _cancel() async {
    setState(() {
      _cancelling = true;
      _error = null;
    });
    try {
      await widget.authService.cancelUnprovisionedUserSignup();
    } catch (error, stackTrace) {
      if (mounted) {
        setState(
          () => _error = authErrorForDisplay(error, stackTrace: stackTrace),
        );
      }
    } finally {
      if (mounted) setState(() => _cancelling = false);
    }
  }
}
