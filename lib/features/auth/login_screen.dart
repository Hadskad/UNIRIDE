import 'package:flutter/material.dart';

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
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Scaffold(
      backgroundColor: const Color(0xFFF8FBFF),
      body: Stack(
        fit: StackFit.expand,
        children: [
          const AccountSelectionBackground(),
          SafeArea(
            child: LayoutBuilder(
              builder: (context, viewport) {
                final compact = viewport.maxWidth < 400;
                return Center(
                  child: SingleChildScrollView(
                    padding: EdgeInsets.symmetric(
                      horizontal: compact ? 16 : 24,
                      vertical: 24,
                    ),
                    child: ConstrainedBox(
                      constraints: const BoxConstraints(maxWidth: 680),
                      child: Column(
                        mainAxisSize: MainAxisSize.min,
                        crossAxisAlignment: CrossAxisAlignment.stretch,
                        children: [
                          const DigiCampAuthBrand(),
                          const SizedBox(height: 26),
                          Text(
                            'Choose account type',
                            textAlign: TextAlign.center,
                            style: theme.textTheme.headlineMedium?.copyWith(
                              color: const Color(0xFF061A50),
                              fontWeight: FontWeight.w900,
                              letterSpacing: -0.7,
                            ),
                          ),
                          const SizedBox(height: 8),
                          Text(
                            'Select how you want to use DigiCamp.',
                            textAlign: TextAlign.center,
                            style: theme.textTheme.titleMedium?.copyWith(
                              color: const Color(0xFF526B98),
                              fontWeight: FontWeight.w500,
                            ),
                          ),
                          const SizedBox(height: 26),
                          PhoneRoleSelectionContent(
                            selected: _role,
                            compactCards: true,
                            onSelected: (role) => setState(() => _role = role),
                          ),
                          const SizedBox(height: 28),
                          Center(
                            child: ConstrainedBox(
                              constraints: const BoxConstraints(maxWidth: 480),
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.stretch,
                                children: [
                                  FilledButton.icon(
                                    style: FilledButton.styleFrom(
                                      backgroundColor: const Color(0xFF0878E8),
                                      foregroundColor: Colors.white,
                                      minimumSize: const Size.fromHeight(56),
                                      shape: RoundedRectangleBorder(
                                        borderRadius: BorderRadius.circular(17),
                                      ),
                                      textStyle: const TextStyle(
                                        fontSize: 16,
                                        fontWeight: FontWeight.w800,
                                      ),
                                    ),
                                    onPressed: () => _openEmail(signUp: true),
                                    icon: const Icon(
                                      Icons.mail_outline_rounded,
                                    ),
                                    label: const Text(
                                      'Create account with email',
                                    ),
                                  ),
                                  const SizedBox(height: 12),
                                  OutlinedButton.icon(
                                    style: OutlinedButton.styleFrom(
                                      foregroundColor: const Color(0xFF0B4F9B),
                                      minimumSize: const Size.fromHeight(56),
                                      side: const BorderSide(
                                        color: Color(0xFFBDD3EE),
                                      ),
                                      shape: RoundedRectangleBorder(
                                        borderRadius: BorderRadius.circular(17),
                                      ),
                                      textStyle: const TextStyle(
                                        fontWeight: FontWeight.w800,
                                      ),
                                    ),
                                    onPressed: () => _openEmail(signUp: false),
                                    icon: const Icon(Icons.login_rounded),
                                    label: const Text('Sign in with email'),
                                  ),
                                  const SizedBox(height: 12),
                                  TextButton.icon(
                                    onPressed: () => Navigator.of(context).push(
                                      MaterialPageRoute<void>(
                                        builder: (_) =>
                                            PhoneRoleSelectionScreen(
                                              authService: widget.authService,
                                              initialRole: _role,
                                            ),
                                      ),
                                    ),
                                    icon: const Icon(
                                      Icons.phone_android_rounded,
                                    ),
                                    label: const Text(
                                      'Use phone instead — sign in or sign up',
                                      textAlign: TextAlign.center,
                                    ),
                                  ),
                                ],
                              ),
                            ),
                          ),
                        ],
                      ),
                    ),
                  ),
                );
              },
            ),
          ),
        ],
      ),
    );
  }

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
