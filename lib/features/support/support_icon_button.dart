import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../services/support_contacts.dart';
import '../../state/app_controller.dart';

typedef SupportUriLauncher = Future<bool> Function(Uri uri);

class SupportIconButton extends StatelessWidget {
  const SupportIconButton({super.key, this.userName, this.launcher});

  final String? userName;
  final SupportUriLauncher? launcher;

  @override
  Widget build(BuildContext context) {
    final profileName = context.watch<AppController?>()?.profile?.name;
    return Material(
      color: const Color(0xFFEAF4FF),
      shape: const CircleBorder(),
      child: IconButton(
        tooltip: 'Contact support on WhatsApp',
        onPressed: () => _openSupport(context, userName ?? profileName),
        icon: const Icon(Icons.support_agent_rounded),
        color: const Color(0xFF0754B5),
        iconSize: 25,
        padding: const EdgeInsets.all(10),
        constraints: const BoxConstraints.tightFor(width: 46, height: 46),
      ),
    );
  }

  Future<void> _openSupport(BuildContext context, String? name) async {
    final uri = digiCampSupportWhatsAppUri(
      message: digiCampSupportIssueMessage(name),
    );
    try {
      final opened = launcher != null
          ? await launcher!(uri)
          : await launchUrl(uri, mode: LaunchMode.externalApplication);
      if (opened || !context.mounted) return;
    } catch (_) {
      if (!context.mounted) return;
    }
    ScaffoldMessenger.of(context).showSnackBar(
      const SnackBar(
        content: Text('Could not open WhatsApp. Please try again.'),
      ),
    );
  }
}
