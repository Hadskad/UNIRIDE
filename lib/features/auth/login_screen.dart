import 'package:flutter/material.dart';

import 'auth_scaffold.dart';
import 'auth_service.dart';
import 'email_password_auth_screen.dart';
import 'phone_role_selection_screen.dart';

class LoginScreen extends StatefulWidget {
  const LoginScreen({super.key, required this.authService});

  final AuthService authService;

  @override
  State<LoginScreen> createState() => _LoginScreenState();
}

class _LoginScreenState extends State<LoginScreen> {
  PhoneAccountType _role = PhoneAccountType.user;

  @override
  Widget build(BuildContext context) => AuthScaffold(
    title: 'Welcome to DigiCamp',
    subtitle: 'Choose your account type to continue.',
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        SegmentedButton<PhoneAccountType>(
          segments: const [
            ButtonSegment(value: PhoneAccountType.user, label: Text('User')),
            ButtonSegment(
              value: PhoneAccountType.driver,
              label: Text('Driver'),
            ),
          ],
          selected: {_role},
          onSelectionChanged: (roles) => setState(() => _role = roles.first),
        ),
        const SizedBox(height: 20),
        FilledButton(
          onPressed: () => _openEmail(signUp: true),
          child: const Text('Create account with email'),
        ),
        const SizedBox(height: 10),
        OutlinedButton(
          style: OutlinedButton.styleFrom(
            foregroundColor: Colors.white,
            side: const BorderSide(color: Colors.white70),
          ),
          onPressed: () => _openEmail(signUp: false),
          child: const Text('Sign in with email'),
        ),
        const SizedBox(height: 18),
        TextButton.icon(
          onPressed: () => Navigator.of(context).push(
            MaterialPageRoute<void>(
              builder: (_) =>
                  PhoneRoleSelectionScreen(authService: widget.authService),
            ),
          ),
          icon: const Icon(Icons.phone_android_rounded),
          label: const Text('Use phone instead — sign in or sign up'),
        ),
      ],
    ),
  );

  void _openEmail({required bool signUp}) {
    Navigator.of(context).push(
      MaterialPageRoute<void>(
        builder: (_) => EmailPasswordAuthScreen(
          authService: widget.authService,
          accountType: _role,
          initiallySignUp: signUp,
        ),
      ),
    );
  }
}
