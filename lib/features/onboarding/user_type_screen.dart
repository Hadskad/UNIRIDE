import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../../state/app_controller.dart';

class UserTypeScreen extends StatelessWidget {
  const UserTypeScreen({super.key});

  @override
  Widget build(BuildContext context) {
    final controller = context.read<AppController>();

    return Scaffold(
      appBar: AppBar(title: const Text('Uniride')),
      body: SafeArea(
        child: ListView(
          padding: const EdgeInsets.all(16),
          children: [
            const SizedBox(height: 8),
            Text(
              'Choose your role',
              style: Theme.of(context).textTheme.headlineSmall,
            ),
            const SizedBox(height: 8),
            const Text('You can change this later in Settings.'),
            const SizedBox(height: 24),
            FilledButton.icon(
              onPressed: () => controller.setUserType(UserType.student),
              icon: const Icon(Icons.school),
              label: const Text('I Need a Keke'),
            ),
            const SizedBox(height: 12),
            FilledButton.icon(
              onPressed: () => controller.setUserType(UserType.rider),
              icon: const Icon(Icons.electric_rickshaw),
              label: const Text('I Drive a Keke'),
            ),
            const SizedBox(height: 24),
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
      isOnline ? 'Online: requests will send immediately.' : 'Offline: requests will be queued.',
      textAlign: TextAlign.center,
      style: TextStyle(color: Theme.of(context).colorScheme.secondary),
    );
  }
}
