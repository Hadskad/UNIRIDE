import 'package:cloud_functions/cloud_functions.dart';
import 'package:firebase_auth/firebase_auth.dart';
import 'package:flutter/material.dart';

import 'auth_scaffold.dart';
import 'auth_service.dart';
import 'error_banner.dart';
import 'nigeria_phone_number.dart';

class DriverPhoneSetupRecoveryScreen extends StatefulWidget {
  const DriverPhoneSetupRecoveryScreen({
    super.key,
    required this.authService,
    required this.user,
  });

  final AuthService authService;
  final User user;

  @override
  State<DriverPhoneSetupRecoveryScreen> createState() =>
      _DriverPhoneSetupRecoveryScreenState();
}

class _DriverPhoneSetupRecoveryScreenState
    extends State<DriverPhoneSetupRecoveryScreen> {
  final _formKey = GlobalKey<FormState>();
  final _name = TextEditingController();
  final _phone = TextEditingController();
  final _plate = TextEditingController();
  bool _busy = false;
  String? _error;
  String? _plateError;

  @override
  void initState() {
    super.initState();
    final draft = widget.authService.readDriverSignupDraft(widget.user.uid);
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
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return AuthScaffold(
      title: 'Finish Driver setup',
      subtitle:
          'Your sign-in was created, but account setup still needs to finish safely.',
      actions: [
        TextButton(
          onPressed: _busy ? null : widget.authService.signOut,
          child: const Text('Sign out'),
        ),
      ],
      footer: const Text(
        'Use the same phone number used to create this account.',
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
              controller: _name,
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
            TextFormField(
              controller: _phone,
              keyboardType: TextInputType.phone,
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
            ),
            const SizedBox(height: 12),
            TextFormField(
              controller: _plate,
              textCapitalization: TextCapitalization.none,
              decoration: InputDecoration(
                labelText: 'Plate number',
                prefixIcon: const Icon(Icons.confirmation_number_outlined),
                errorText: _plateError,
              ),
              validator: (value) {
                final normalized = value?.trim() ?? '';
                if (normalized.isEmpty) return 'Enter your plate number.';
                if (normalized.length > 32) {
                  return 'Use 32 characters or fewer.';
                }
                return null;
              },
              onChanged: (_) {
                if (_plateError != null) setState(() => _plateError = null);
              },
            ),
            const SizedBox(height: 16),
            SizedBox(
              height: 48,
              child: FilledButton(
                onPressed: _busy ? null : _resume,
                child: _busy
                    ? const SizedBox(
                        width: 18,
                        height: 18,
                        child: CircularProgressIndicator(strokeWidth: 2),
                      )
                    : const Text('Finish setup'),
              ),
            ),
            const SizedBox(height: 8),
            TextButton(
              onPressed: _busy ? null : _cancelSignup,
              child: const Text('Cancel this uncompleted account'),
            ),
          ],
        ),
      ),
    );
  }

  Future<void> _resume() async {
    if (!_formKey.currentState!.validate()) return;
    setState(() {
      _busy = true;
      _error = null;
      _plateError = null;
    });
    try {
      await widget.authService.resumeDriverPhoneSignup(
        name: _name.text.trim(),
        phone: normalizeNigeriaPhoneNumber(_phone.text),
        plateNumber: _plate.text.trim(),
      );
    } on FirebaseFunctionsException catch (error) {
      if (!mounted) return;
      final fields = error.details is Map
          ? (error.details as Map)['fields']
          : null;
      final conflicts = fields is Iterable
          ? fields.map((field) => field.toString()).toSet()
          : const <String>{};
      setState(() {
        if (conflicts.contains('plateNumber')) {
          _plateError = 'This plate number is already used by another Driver.';
        }
        _error = conflicts.contains('phone')
            ? 'This phone number belongs to another Driver account. Sign in to that account.'
            : conflicts.isEmpty
            ? 'Unable to finish Driver setup. Check the details and try again.'
            : null;
      });
      if (conflicts.isNotEmpty) _formKey.currentState?.validate();
    } catch (_) {
      if (mounted) {
        setState(
          () => _error = 'Unable to finish Driver setup. Please try again.',
        );
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _cancelSignup() async {
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: const Text('Cancel account setup?'),
        content: const Text(
          'This is available only before profile or financial resources have been created.',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(context).pop(false),
            child: const Text('Keep account'),
          ),
          FilledButton(
            onPressed: () => Navigator.of(context).pop(true),
            child: const Text('Cancel account'),
          ),
        ],
      ),
    );
    if (confirmed != true || !mounted) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await widget.authService.cancelUnprovisionedDriverSignup();
    } catch (_) {
      if (mounted) {
        setState(() {
          _error =
              'This account can no longer be cancelled here. Use normal account deletion after setup.';
        });
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }
}
