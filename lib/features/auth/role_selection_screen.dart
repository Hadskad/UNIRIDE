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
  final _plateNumber = TextEditingController();
  AppRole? _role;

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
      _role = doc.role;
      if (doc.plateNumber != null) _plateNumber.text = doc.plateNumber!;
    } else {
      final displayName = widget.user.displayName?.trim();
      if (displayName != null && displayName.isNotEmpty) {
        _name.text = displayName;
      }
      final userPhone = widget.user.phoneNumber?.trim();
      if (userPhone != null && userPhone.isNotEmpty) {
        _phone.text = userPhone;
      }
    }
  }

  @override
  void dispose() {
    _name.dispose();
    _phone.dispose();
    _plateNumber.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final authedPhone = widget.user.phoneNumber?.trim();
    final phoneLocked = authedPhone != null && authedPhone.isNotEmpty;
    if (!_syncedAuthedPhone &&
        authedPhone != null &&
        authedPhone.isNotEmpty &&
        _phone.text.trim().isEmpty) {
      _syncedAuthedPhone = true;
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (!mounted) return;
        if (_phone.text.trim().isNotEmpty) return;
        _phone.text = authedPhone;
      });
    }

    return AuthScaffold(
      title: 'Finish setup',
      subtitle: 'Choose your role and confirm your details.',
      actions: [
        TextButton(
          onPressed: _saving ? null : () => widget.authService.signOut(),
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
              validator: (v) =>
                  (v == null || v.trim().isEmpty) ? 'Enter your name.' : null,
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
              validator: (v) {
                final raw = normalizeNigeriaPhoneNumber(v ?? '');
                if (raw.isEmpty) return 'Enter your phone number.';
                if (!isE164PhoneNumber(raw)) {
                  return 'Enter a valid Nigerian phone number.';
                }
                return null;
              },
            ),
            const SizedBox(height: 16),
            Text(
              'Role',
              style: Theme.of(
                context,
              ).textTheme.titleMedium?.copyWith(color: Colors.white),
            ),
            const SizedBox(height: 8),
            Row(
              children: [
                Expanded(
                  child: _RoleButton(
                    selected: _role == AppRole.student,
                    icon: Icons.school,
                    label: 'User',
                    onPressed: _saving
                        ? null
                        : () => setState(() => _role = AppRole.student),
                  ),
                ),
                const SizedBox(width: 10),
                Expanded(
                  child: _RoleButton(
                    selected: _role == AppRole.rider,
                    icon: Icons.electric_rickshaw,
                    label: 'Keke Driver',
                    onPressed: _saving
                        ? null
                        : () => setState(() => _role = AppRole.rider),
                  ),
                ),
              ],
            ),
            const SizedBox(height: 16),
            if (_role == AppRole.rider) ...[
              TextFormField(
                controller: _plateNumber,
                decoration: const InputDecoration(
                  labelText: 'Plate number',
                  hintText: 'e.g. ABC-123DE',
                  prefixIcon: Icon(Icons.confirmation_number_outlined),
                ),
                textCapitalization: TextCapitalization.characters,
                validator: (v) {
                  if (_role != AppRole.rider) return null;
                  final raw = (v ?? '').trim();
                  if (raw.isEmpty) return 'Enter your plate number.';
                  return null;
                },
              ),
              const SizedBox(height: 16),
            ],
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
    final role = _role;
    if (role == null) {
      setState(() => _error = 'Select a role to continue.');
      return;
    }

    setState(() {
      _saving = true;
      _error = null;
    });

    final name = _name.text.trim();
    final phone = (widget.user.phoneNumber?.trim().isNotEmpty ?? false)
        ? normalizeNigeriaPhoneNumber(widget.user.phoneNumber!)
        : normalizeNigeriaPhoneNumber(_phone.text);
    final plateNumber = _plateNumber.text.trim();

    try {
      if (role == AppRole.rider) {
        await widget.authService.submitDriverAccountCreationRequest(
          name: name,
          phone: phone,
          plateNumber: plateNumber,
        );

        if (!mounted) return;
        await showDialog<void>(
          context: context,
          barrierDismissible: false,
          builder: (dialogContext) => PopScope(
            canPop: false,
            child: AlertDialog(
              icon: const Icon(Icons.hourglass_top),
              title: const Text('Processing your Driver account creation.'),
              content: const Text(
                'Your request has been sent for administrator approval. You can sign in later to check its status.',
              ),
              actions: [
                FilledButton(
                  onPressed: () => Navigator.of(dialogContext).pop(),
                  child: const Text('OK'),
                ),
              ],
            ),
          ),
        );
        if (!mounted) return;
        await widget.authService.signOut();
        return;
      }

      await widget.authService.completeUserProfile(
        name: name,
        phone: phone,
        role: role,
        plateNumber: null,
      );

      if (!mounted) return;
      final controller = context.read<AppController>();
      await controller.hydrateFromRemote(
        type: UserType.student,
        profile: UserProfile(
          id: widget.user.uid,
          name: name,
          phone: phone,
          plateNumber: null,
        ),
      );
    } catch (e) {
      setState(() => _error = friendlyAuthError(e));
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }
}

class _RoleButton extends StatelessWidget {
  const _RoleButton({
    required this.selected,
    required this.icon,
    required this.label,
    required this.onPressed,
  });

  final bool selected;
  final IconData icon;
  final String label;
  final VoidCallback? onPressed;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return OutlinedButton.icon(
      onPressed: onPressed,
      style: OutlinedButton.styleFrom(
        foregroundColor: Colors.white,
        backgroundColor: selected
            ? scheme.primary.withValues(alpha: 0.25)
            : Colors.white.withValues(alpha: 0.06),
        side: BorderSide(
          color: selected
              ? Colors.white.withValues(alpha: 0.65)
              : Colors.white.withValues(alpha: 0.22),
        ),
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 14),
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14)),
      ),
      icon: Icon(icon, color: Colors.white),
      label: Text(label, style: const TextStyle(fontWeight: FontWeight.w700)),
    );
  }
}
