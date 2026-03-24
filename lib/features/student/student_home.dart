import 'package:flutter/material.dart';

import '../../app/uniride_theme.dart';
import '../../screens/request_ride_screen.dart';
import '../settings/settings_screen.dart';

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
            tooltip: 'Settings',
            onPressed: () => Navigator.of(context).push(
              MaterialPageRoute(builder: (_) => const SettingsScreen()),
            ),
            icon: const Icon(Icons.settings),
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
