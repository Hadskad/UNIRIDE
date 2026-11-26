import 'package:firebase_auth/firebase_auth.dart';
import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../../models/user_profile.dart';
import '../../state/app_controller.dart';
import 'auth_error_mapper.dart';
import 'auth_scaffold.dart';
import 'auth_service.dart';
import 'error_banner.dart';
import 'nigeria_phone_number.dart';

/// Completes Student profiles for email/Google accounts. New Driver profiles
/// are intentionally handled only by the phone-password registration flow.
class RoleSelectionScreen extends StatefulWidget {
  const RoleSelectionScreen({
    super.key,
    required this.authService,
    required this.user,
    required this.existingDoc,
  });

  final AuthService authService;
  final User user;
  final UserDoc? existingDoc;

  @override
  State<RoleSelectionScreen> createState() => _RoleSelectionScreenState();
}

class _RoleSelectionScreenState extends State<RoleSelectionScreen> {
  final _formKey = GlobalKey<FormState>();
  final _name = TextEditingController();
  final _phone = TextEditingController();
  bool _saving = false;
  String? _error;
  bool _syncedAuthedPhone = false;

  @override
  void initState() {
    super.initState();
    final doc = widget.existingDoc;
    if (doc != null) {
      _name.text = doc.name;
      _phone.text = doc.phone;
    } else {
      _name.text = widget.user.displayName?.trim() ?? '';
      _phone.text = widget.user.phoneNumber?.trim() ?? '';
    }
  }

  @override
  void dispose() {
    _name.dispose();
    _phone.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final authedPhone = widget.user.phoneNumber?.trim();
    final phoneLocked = authedPhone != null && authedPhone.isNotEmpty;
    if (!_syncedAuthedPhone && phoneLocked && _phone.text.trim().isEmpty) {
      _syncedAuthedPhone = true;
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted && _phone.text.trim().isEmpty) _phone.text = authedPhone;
      });
    }

    return AuthScaffold(
      title: 'Finish setup',
      subtitle:
          'Confirm your details to finish setting up your Student account.',
      actions: [
        TextButton(
          onPressed: _saving ? null : widget.authService.signOut,
          child: const Text('Sign out'),
        ),
      ],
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
                labelText: 'Name',
                prefixIcon: Icon(Icons.badge),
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
              decoration: const InputDecoration(
                labelText: 'Phone number',
                hintText: '09167193299 or +2349167193299',
                prefixIcon: Icon(Icons.phone),
              ),
              keyboardType: TextInputType.phone,
              enabled: !phoneLocked,
              validator: (value) {
                final normalized = normalizeNigeriaPhoneNumber(value ?? '');
                if (!isE164PhoneNumber(normalized)) {
                  return 'Enter a valid Nigerian phone number.';
                }
                return null;
              },
              onChanged: (_) {
                if (_error != null) setState(() => _error = null);
              },
            ),
            const SizedBox(height: 16),
            SizedBox(
              height: 48,
              child: FilledButton(
                onPressed: _saving ? null : _save,
                child: _saving
                    ? const SizedBox(
                        width: 18,
                        height: 18,
                        child: CircularProgressIndicator(strokeWidth: 2),
                      )
                    : const Text('Continue'),
              ),
            ),
          ],
        ),
      ),
    );
  }

  Future<void> _save() async {
    if (!_formKey.currentState!.validate()) return;
    setState(() {
      _saving = true;
      _error = null;
    });
    final name = _name.text.trim();
    final phone = normalizeNigeriaPhoneNumber(
      widget.user.phoneNumber?.trim().isNotEmpty == true
          ? widget.user.phoneNumber!
          : _phone.text,
    );
    try {
      await widget.authService.completeUserProfile(
        name: name,
        phone: phone,
        role: AppRole.student,
      );
      if (!mounted) return;
      await context.read<AppController>().hydrateFromRemote(
        type: UserType.student,
        profile: UserProfile(id: widget.user.uid, name: name, phone: phone),
      );
    } catch (error, stackTrace) {
      if (mounted) {
        setState(
          () => _error = authErrorForDisplay(error, stackTrace: stackTrace),
        );
      }
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }
}
