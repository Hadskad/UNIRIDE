import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../auth/auth_service.dart';
import '../auth/auth_scaffold.dart';
import '../../services/firebase_services.dart';
import '../../state/app_controller.dart';

class ProfileScreen extends StatefulWidget {
  const ProfileScreen({super.key});

  @override
  State<ProfileScreen> createState() => _ProfileScreenState();
}

class _ProfileScreenState extends State<ProfileScreen> {
  final _formKey = GlobalKey<FormState>();
  final _name = TextEditingController();
  final _phone = TextEditingController();
  final _plateNumber = TextEditingController();
  bool _saving = false;

  @override
  void dispose() {
    _name.dispose();
    _phone.dispose();
    _plateNumber.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final controller = context.watch<AppController>();
    final firebase = context.watch<FirebaseServices?>();
    final firebaseUser = firebase?.auth.currentUser;
    final authedPhone = firebaseUser?.phoneNumber?.trim();
    final lockedPhone =
        (authedPhone != null && authedPhone.isNotEmpty) ? authedPhone : null;
    final phoneLocked = lockedPhone != null;
    final existing = controller.profile;
    if (existing != null && _name.text.isEmpty && _phone.text.isEmpty) {
      _name.text = existing.name;
      _phone.text = existing.phone;
      if (existing.plateNumber != null && _plateNumber.text.isEmpty) {
        _plateNumber.text = existing.plateNumber!;
      }
    }
    if (lockedPhone != null && _phone.text.trim().isEmpty) {
      _phone.text = lockedPhone;
    }

    return AuthScaffold(
      title: 'Create your profile',
      subtitle: 'This helps riders and students identify each other quickly.',
      actions: [
        TextButton(
          onPressed: _saving
              ? null
              : () async {
                  final auth = context.read<AuthService?>();
                  await controller.reset();
                  await auth?.signOut();
                },
          style: TextButton.styleFrom(foregroundColor: Colors.white),
          child: Text(firebaseUser == null ? 'Start over' : 'Sign out'),
        ),
      ],
      child: Form(
        key: _formKey,
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            TextFormField(
              controller: _name,
              textInputAction: TextInputAction.next,
              autofillHints: const [AutofillHints.name],
              decoration: const InputDecoration(
                labelText: 'Name',
                hintText: 'e.g. Aisha',
                prefixIcon: Icon(Icons.person_outline),
              ),
              validator: (v) => (v == null || v.trim().isEmpty) ? 'Enter your name.' : null,
            ),
            const SizedBox(height: 12),
            if (controller.userType == UserType.rider) ...[
              TextFormField(
                controller: _plateNumber,
                textInputAction: TextInputAction.next,
                textCapitalization: TextCapitalization.characters,
                decoration: const InputDecoration(
                  labelText: 'Plate number',
                  hintText: 'e.g. ABC-123DE',
                  prefixIcon: Icon(Icons.confirmation_number_outlined),
                ),
                validator: (v) {
                  if (controller.userType != UserType.rider) return null;
                  final raw = (v ?? '').trim();
                  if (raw.isEmpty) return 'Enter your plate number.';
                  return null;
                },
              ),
              const SizedBox(height: 12),
            ],
            const SizedBox(height: 2),
            TextFormField(
              controller: _phone,
              keyboardType: TextInputType.phone,
              autofillHints: const [AutofillHints.telephoneNumber],
              enabled: !phoneLocked,
              decoration: InputDecoration(
                labelText: 'Phone number',
                hintText: '+2348012345678',
                prefixIcon: const Icon(Icons.phone_android),
                helperText: phoneLocked ? 'Using verified number from sign-in.' : 'Include country code (e.g. +234...).',
              ),
              validator: (v) {
                final raw = (v ?? '').trim();
                if (raw.length < 8) return 'Enter a valid phone number.';
                return null;
              },
            ),
            const SizedBox(height: 14),
            SizedBox(
              height: 48,
              child: FilledButton(
                onPressed: _saving
                    ? null
                    : () async {
                         if (!_formKey.currentState!.validate()) return;
                         setState(() => _saving = true);
                         try {
                         final phoneToSave = lockedPhone ?? _phone.text;
                          await controller.saveProfile(
                            id: firebaseUser?.uid,
                            name: _name.text,
                            phone: phoneToSave,
                            plateNumber: controller.userType == UserType.rider ? _plateNumber.text : null,
                          );
                        } finally {
                          if (mounted) setState(() => _saving = false);
                        }
                      },
                child: _saving
                    ? const SizedBox(
                        width: 18,
                        height: 18,
                        child: CircularProgressIndicator(strokeWidth: 2),
                      )
                    : const Text('Continue'),
              ),
            ),
            const SizedBox(height: 10),
            const _ConnectivityHint(),
          ],
        ),
      ),
    );
  }
}

class _ConnectivityHint extends StatelessWidget {
  const _ConnectivityHint();

  @override
  Widget build(BuildContext context) {
    final isOnline = context.select((AppController c) => c.isOnline);
    return Text(
      isOnline ? 'Online' : 'Offline mode enabled',
      textAlign: TextAlign.center,
      style: TextStyle(color: Theme.of(context).colorScheme.secondary),
    );
  }
}
