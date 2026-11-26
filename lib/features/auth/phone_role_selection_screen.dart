import 'package:flutter/material.dart';

import 'auth_service.dart';
import 'driver_auth_flow_scaffold.dart';
import 'driver_phone_auth_screen.dart';
import 'user_phone_auth_screen.dart';

class PhoneRoleSelectionScreen extends StatelessWidget {
  const PhoneRoleSelectionScreen({super.key, required this.authService});

  final AuthService authService;

  @override
  Widget build(BuildContext context) {
    return DriverAuthFlowScaffold(
      title: 'How will you use DigiCamp?',
      subtitle:
          'Choose the account type connected to your phone number. Each number can belong to one account.',
      icon: Icons.phone_android_rounded,
      stepLabel: 'Phone authentication',
      onClose: () => Navigator.of(context).pop(),
      footer: const Text(
        'Your account type cannot be changed after registration. Existing accounts should choose their current type.',
      ),
      child: PhoneRoleSelectionContent(
        onUserSelected: () =>
            _open(context, UserPhoneAuthScreen(authService: authService)),
        onDriverSelected: () =>
            _open(context, DriverPhoneAuthScreen(authService: authService)),
      ),
    );
  }

  void _open(BuildContext context, Widget screen) {
    Navigator.of(context).push(MaterialPageRoute(builder: (_) => screen));
  }
}

class PhoneRoleSelectionContent extends StatelessWidget {
  const PhoneRoleSelectionContent({
    super.key,
    required this.onUserSelected,
    required this.onDriverSelected,
  });

  final VoidCallback onUserSelected;
  final VoidCallback onDriverSelected;

  @override
  Widget build(BuildContext context) {
    return LayoutBuilder(
      builder: (context, constraints) {
        final horizontal = constraints.maxWidth >= 430;
        final cards = [
          _RoleCard(
            title: 'User',
            description: 'Top up, scan and pay Drivers from your wallet.',
            icon: Icons.person_rounded,
            onTap: onUserSelected,
          ),
          _RoleCard(
            title: 'Driver',
            description: 'Receive payments and manage Driver earnings.',
            icon: Icons.electric_rickshaw_rounded,
            onTap: onDriverSelected,
          ),
        ];
        if (horizontal) {
          return Row(
            children: [
              Expanded(child: cards[0]),
              const SizedBox(width: 12),
              Expanded(child: cards[1]),
            ],
          );
        }
        return Column(
          children: [cards[0], const SizedBox(height: 12), cards[1]],
        );
      },
    );
  }
}

class _RoleCard extends StatelessWidget {
  const _RoleCard({
    required this.title,
    required this.description,
    required this.icon,
    required this.onTap,
  });

  final String title;
  final String description;
  final IconData icon;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return Semantics(
      button: true,
      label: '$title account',
      child: InkWell(
        onTap: onTap,
        borderRadius: BorderRadius.circular(19),
        child: Ink(
          padding: const EdgeInsets.all(18),
          decoration: BoxDecoration(
            gradient: const LinearGradient(
              begin: Alignment.topLeft,
              end: Alignment.bottomRight,
              colors: [Color(0xFFF7FBFF), Color(0xFFE8F3FF)],
            ),
            borderRadius: BorderRadius.circular(19),
            border: Border.all(color: const Color(0xFFBDD7F4)),
          ),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Container(
                width: 48,
                height: 48,
                decoration: BoxDecoration(
                  color: const Color(0xFF0878E8),
                  borderRadius: BorderRadius.circular(15),
                ),
                child: Icon(icon, color: Colors.white, size: 27),
              ),
              const SizedBox(height: 15),
              Text(
                title,
                style: Theme.of(context).textTheme.titleLarge?.copyWith(
                  color: const Color(0xFF071B45),
                  fontWeight: FontWeight.w900,
                ),
              ),
              const SizedBox(height: 7),
              Text(
                description,
                style: const TextStyle(color: Color(0xFF607392), height: 1.35),
              ),
              const SizedBox(height: 13),
              const Row(
                children: [
                  Text(
                    'Continue',
                    style: TextStyle(
                      color: Color(0xFF0878E8),
                      fontWeight: FontWeight.w800,
                    ),
                  ),
                  SizedBox(width: 5),
                  Icon(
                    Icons.arrow_forward_rounded,
                    size: 18,
                    color: Color(0xFF0878E8),
                  ),
                ],
              ),
            ],
          ),
        ),
      ),
    );
  }
}
