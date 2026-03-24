import 'package:firebase_auth/firebase_auth.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:provider/provider.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../app/uniride_theme.dart';
import '../../features/auth/auth_service.dart';
import '../../services/firebase_services.dart';
import '../../state/app_controller.dart';

class SettingsScreen extends StatefulWidget {
  const SettingsScreen({super.key});

  @override
  State<SettingsScreen> createState() => _SettingsScreenState();
}

class _SettingsScreenState extends State<SettingsScreen> {
  static final Uri _privacyPolicyUri = Uri.parse(
    'https://docs.google.com/document/d/e/2PACX-1vSDqHQ9L4tjLhfTtic7kBMaIso_dNzM5Gt2VWbOsRDykMMoukALLp0CSBmTOCaLbM6918YXiAXydT_3/pub',
  );
  static const String _supportEmail = 'support.uniride@gmail.com';
  static const String _supportWhatsApp = '+2349167193299';

  bool _busy = false;

  @override
  Widget build(BuildContext context) {
    final controller = context.watch<AppController>();
    final firebase = context.watch<FirebaseServices?>();
    final authService = context.watch<AuthService?>();

    final firebaseUser = firebase?.auth.currentUser;
    final profile = controller.profile;
    final name = profile?.name.trim() ?? '';

    final identifier = _accountIdentifier(
      firebaseUser: firebaseUser,
      localPhone: profile?.phone,
    );

    final canChangePassword = firebaseUser != null && authService != null && _isPasswordAccount(firebaseUser);
    final rider = controller.userType == UserType.rider;

    return Scaffold(
      backgroundColor: UnirideTheme.splashBlueTop,
      appBar: AppBar(
        backgroundColor: UnirideTheme.splashBlueTop,
        foregroundColor: Colors.white,
        elevation: 0,
        surfaceTintColor: Colors.transparent,
        title: const Text('SETTINGS', style: TextStyle(fontWeight: FontWeight.w900)),
      ),
      body: SafeArea(
        top: false,
        child: Container(
          decoration: const BoxDecoration(
            color: Colors.white,
            borderRadius: BorderRadius.only(
              topLeft: Radius.circular(22),
              topRight: Radius.circular(22),
            ),
          ),
          child: ListView(
            padding: const EdgeInsets.fromLTRB(16, 18, 16, 18),
            children: [
              _SectionTitle('SECTION 1: ACCOUNT PROFILE'),
              const SizedBox(height: 10),
              _AccountCard(
                name: name.isEmpty ? '—' : name,
                identifier: identifier,
                initials: _initials(name),
              ),
              if (canChangePassword) ...[
                const SizedBox(height: 10),
                _SettingsTile(
                  icon: Icons.lock_outline,
                  title: 'Change Password',
                  trailing: const Icon(Icons.chevron_right),
                  onTap: _busy
                      ? null
                      : () => _sendPasswordReset(
                            authService: authService,
                            email: firebaseUser.email,
                          ),
                ),
              ],
              const SizedBox(height: 18),
              if (rider) ...[
                _SectionTitle('SECTION 2: RIDER & VEHICLE'),
                const SizedBox(height: 10),
                _RoleVehicleCard(
                  roleLabel: 'Role: Rider',
                  plateNumber: profile?.plateNumber,
                ),
                const SizedBox(height: 18),
              ],
              _SectionTitle('SECTION 4: GENERAL'),
              const SizedBox(height: 10),
              _SettingsTile(
                icon: Icons.shield_outlined,
                title: 'Privacy Policy',
                trailing: const Icon(Icons.chevron_right),
                onTap: _busy ? null : _openPrivacyPolicy,
              ),
              const SizedBox(height: 10),
              _SettingsTile(
                icon: Icons.help_outline,
                title: 'Support & Help',
                trailing: const Icon(Icons.chevron_right),
                onTap: _busy ? null : _openSupportHelp,
              ),
              const SizedBox(height: 22),
              SizedBox(
                height: 52,
                child: FilledButton(
                  style: FilledButton.styleFrom(
                    backgroundColor: UnirideTheme.splashBlueTop,
                    foregroundColor: Colors.white,
                    shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16)),
                    textStyle: const TextStyle(fontWeight: FontWeight.w900, letterSpacing: 0.5),
                  ),
                  onPressed: _busy ? null : () => _logout(controller, authService),
                  child: _busy
                      ? const SizedBox(
                          width: 18,
                          height: 18,
                          child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white),
                        )
                      : const Text('LOGOUT'),
                ),
              ),
              const SizedBox(height: 10),
              Text(
                'v 1.0.0',
                textAlign: TextAlign.center,
                style: Theme.of(context).textTheme.labelSmall?.copyWith(
                      color: Colors.black.withValues(alpha: 0.55),
                      fontWeight: FontWeight.w700,
                    ),
              ),
            ],
          ),
        ),
      ),
    );
  }

  Future<void> _sendPasswordReset({
    required AuthService authService,
    required String? email,
  }) async {
    final trimmed = email?.trim() ?? '';
    if (trimmed.isEmpty) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Email address not available for this account.')),
      );
      return;
    }

    setState(() => _busy = true);
    try {
      await authService.sendPasswordResetEmail(trimmed);
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Password reset email sent.')),
      );
    } catch (_) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Could not send password reset email. Please try again.')),
      );
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _logout(AppController controller, AuthService? authService) async {
    setState(() => _busy = true);
    try {
      await authService?.signOut();
      await controller.reset();
      if (!mounted) return;
      Navigator.of(context).maybePop();
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  static bool _isPasswordAccount(User user) {
    for (final info in user.providerData) {
      final id = info.providerId.trim().toLowerCase();
      if (id == 'password') return true;
    }
    return false;
  }

  static String _accountIdentifier({
    required User? firebaseUser,
    required String? localPhone,
  }) {
    final email = firebaseUser?.email?.trim();
    if (email != null && email.isNotEmpty) return email;

    final phone = firebaseUser?.phoneNumber?.trim();
    if (phone != null && phone.isNotEmpty) return phone;

    final local = localPhone?.trim();
    return (local == null || local.isEmpty) ? '—' : local;
  }

  static String _initials(String name) {
    final parts = name.trim().split(RegExp(r'\\s+')).where((p) => p.isNotEmpty).toList();
    if (parts.isEmpty) return 'U';
    if (parts.length == 1) {
      final first = parts.first;
      return first.length >= 2 ? first.substring(0, 2).toUpperCase() : first.substring(0, 1).toUpperCase();
    }
    return (parts[0][0] + parts[1][0]).toUpperCase();
  }

  Future<void> _openPrivacyPolicy() async {
    try {
      final ok = await launchUrl(
        _privacyPolicyUri,
        mode: LaunchMode.externalApplication,
      );

      if (!ok && mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('Could not open Privacy Policy. Please try again.')),
        );
      }
    } catch (_) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Could not open Privacy Policy. Please try again.')),
      );
    }
  }

  void _openSupportHelp() {
    showDialog<void>(
      context: context,
      builder: (context) {
        return AlertDialog(
          title: const Text('Contact us'),
          content: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              _CopyRow(
                label: 'Email',
                value: _supportEmail,
                onCopy: () => _copyToClipboard(_supportEmail),
              ),
              const SizedBox(height: 10),
              _CopyRow(
                label: 'WhatsApp',
                value: _supportWhatsApp,
                onCopy: () => _copyToClipboard(_supportWhatsApp),
              ),
            ],
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.of(context).pop(),
              child: const Text('Close'),
            ),
          ],
        );
      },
    );
  }

  Future<void> _copyToClipboard(String value) async {
    try {
      await Clipboard.setData(ClipboardData(text: value));
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Copied to clipboard')),
      );
    } catch (_) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Could not copy. Please try again.')),
      );
    }
  }
}

class _CopyRow extends StatelessWidget {
  const _CopyRow({
    required this.label,
    required this.value,
    required this.onCopy,
  });

  final String label;
  final String value;
  final VoidCallback onCopy;

  @override
  Widget build(BuildContext context) {
    final textStyle = Theme.of(context).textTheme.bodyMedium?.copyWith(
          fontWeight: FontWeight.w700,
        );

    return Row(
      children: [
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(label, style: Theme.of(context).textTheme.labelLarge?.copyWith(fontWeight: FontWeight.w800)),
              const SizedBox(height: 4),
              SelectableText(value, style: textStyle),
            ],
          ),
        ),
        IconButton(
          tooltip: 'Copy',
          onPressed: onCopy,
          icon: const Icon(Icons.copy),
        ),
      ],
    );
  }
}

class _SectionTitle extends StatelessWidget {
  const _SectionTitle(this.text);

  final String text;

  @override
  Widget build(BuildContext context) {
    return Text(
      text,
      style: Theme.of(context).textTheme.labelLarge?.copyWith(
            fontWeight: FontWeight.w900,
            color: Colors.black.withValues(alpha: 0.75),
          ),
    );
  }
}

class _AccountCard extends StatelessWidget {
  const _AccountCard({
    required this.initials,
    required this.name,
    required this.identifier,
  });

  final String initials;
  final String name;
  final String identifier;

  @override
  Widget build(BuildContext context) {
    return Card(
      elevation: 3,
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(18)),
      child: Padding(
        padding: const EdgeInsets.fromLTRB(14, 14, 14, 14),
        child: Row(
          children: [
            CircleAvatar(
              radius: 26,
              backgroundColor: Colors.black.withValues(alpha: 0.08),
              child: Text(
                initials,
                style: const TextStyle(fontWeight: FontWeight.w900),
              ),
            ),
            const SizedBox(width: 12),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    name,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: Theme.of(context).textTheme.titleMedium?.copyWith(fontWeight: FontWeight.w900),
                  ),
                  const SizedBox(height: 4),
                  Text(
                    identifier,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: Theme.of(context).textTheme.bodyMedium?.copyWith(
                          color: Colors.black.withValues(alpha: 0.65),
                          fontWeight: FontWeight.w600,
                        ),
                  ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _RoleVehicleCard extends StatelessWidget {
  const _RoleVehicleCard({
    required this.roleLabel,
    required this.plateNumber,
  });

  final String roleLabel;
  final String? plateNumber;

  @override
  Widget build(BuildContext context) {
    final plate = (plateNumber ?? '').trim();
    final plateText = plate.isEmpty ? '—' : plate;

    return Card(
      elevation: 3,
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(18)),
      child: Padding(
        padding: const EdgeInsets.fromLTRB(14, 14, 14, 14),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(
              roleLabel,
              style: Theme.of(context).textTheme.titleMedium?.copyWith(
                    fontWeight: FontWeight.w900,
                  ),
            ),
            const SizedBox(height: 10),
            Row(
              children: [
                const Icon(Icons.confirmation_number_outlined),
                const SizedBox(width: 10),
                Expanded(
                  child: Text(
                    plateText,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: Theme.of(context).textTheme.bodyLarge?.copyWith(
                          fontWeight: FontWeight.w800,
                        ),
                  ),
                ),
                const SizedBox(width: 10),
                Text(
                  'Not editable',
                  style: Theme.of(context).textTheme.labelSmall?.copyWith(
                        color: Colors.black.withValues(alpha: 0.55),
                        fontWeight: FontWeight.w700,
                      ),
                ),
              ],
            ),
          ],
        ),
      ),
    );
  }
}

class _SettingsTile extends StatelessWidget {
  const _SettingsTile({
    required this.icon,
    required this.title,
    required this.trailing,
    required this.onTap,
  });

  final IconData icon;
  final String title;
  final Widget trailing;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    return Material(
      color: Colors.white,
      borderRadius: BorderRadius.circular(16),
      child: InkWell(
        onTap: onTap,
        borderRadius: BorderRadius.circular(16),
        child: Container(
          padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 14),
          decoration: BoxDecoration(
            borderRadius: BorderRadius.circular(16),
            border: Border.all(color: Colors.black.withValues(alpha: 0.08)),
          ),
          child: Row(
            children: [
              Icon(icon, color: Colors.black.withValues(alpha: 0.75)),
              const SizedBox(width: 12),
              Expanded(
                child: Text(
                  title,
                  style: Theme.of(context).textTheme.bodyLarge?.copyWith(fontWeight: FontWeight.w800),
                ),
              ),
              trailing,
            ],
          ),
        ),
      ),
    );
  }
}
