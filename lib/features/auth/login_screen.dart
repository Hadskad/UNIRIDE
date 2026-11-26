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
  @override
  Widget build(BuildContext context) {
    return AuthScaffold(
      title: 'Login/Sign Up',
      subtitle: 'Choose a sign-in method to continue.',
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          SizedBox(
            height: 48,
            child: FilledButton.icon(
              onPressed: () => Navigator.of(context).push(
                MaterialPageRoute(
                  builder: (_) =>
                      PhoneRoleSelectionScreen(authService: widget.authService),
                ),
              ),
              icon: const Icon(Icons.phone_android),
              label: const Text('Continue with Phone'),
            ),
          ),
          const SizedBox(height: 12),
          SizedBox(
            height: 48,
            child: FilledButton.icon(
              onPressed: () => Navigator.of(context).push(
                MaterialPageRoute(
                  builder: (_) =>
                      EmailPasswordAuthScreen(authService: widget.authService),
                ),
              ),
              icon: const Icon(Icons.email),
              label: const Text('Sign in to an existing email account'),
            ),
          ),
        ],
      ),
    );
  }
}
