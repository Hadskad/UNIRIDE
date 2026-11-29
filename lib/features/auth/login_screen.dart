import 'package:flutter/material.dart';

import 'auth_service.dart';
import 'phone_role_selection_screen.dart';

/// Public authentication entry point.
///
/// Account type is selected before entering either phone-auth flow. Legacy
/// providers remain available to existing authenticated sessions, but are not
/// exposed as login or signup choices here.
class LoginScreen extends StatelessWidget {
  const LoginScreen({super.key, required this.authService});

  final AuthService authService;

  @override
  Widget build(BuildContext context) {
    return PhoneRoleSelectionScreen(authService: authService);
  }
}
