import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../auth/auth_service.dart';
import '../../app/uniride_theme.dart';
import '../../state/app_controller.dart';
import '../../screens/request_ride_screen.dart';

class StudentHome extends StatelessWidget {
  const StudentHome({super.key});

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(
        backgroundColor: UnirideTheme.splashBlueTop,
        foregroundColor: Colors.white,
        title: const Text(
          'Uniride',
          style: TextStyle(fontWeight: FontWeight.w800),
        ),
        actions: [
          IconButton(
            tooltip: 'Sign out',
            onPressed: () async {
              final controller = context.read<AppController>();
              final auth = context.read<AuthService?>();
              await controller.reset();
              await auth?.signOut();
            },
            icon: const Icon(Icons.logout),
          ),
        ],
      ),
      body: const DecoratedBox(
        decoration: BoxDecoration(
          gradient: LinearGradient(
            begin: Alignment.topCenter,
            end: Alignment.bottomCenter,
            colors: [
              UnirideTheme.splashBlueTop,
              UnirideTheme.splashBlueBottom,
            ],
          ),
        ),
        child: RequestRideScreen(),
      ),
    );
  }
}
