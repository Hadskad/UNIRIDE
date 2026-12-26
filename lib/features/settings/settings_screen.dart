import 'dart:async';

import 'package:firebase_auth/firebase_auth.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:provider/provider.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../app/uniride_theme.dart';
import '../../features/auth/auth_service.dart';
import '../../features/wallet/widgets/wallet_pin_dialog.dart';
import '../../services/account_service.dart';
import '../../services/fcm_service.dart';
import '../../services/firebase_services.dart';
import '../../services/student_qr_payment_service.dart';
import '../../services/support_contacts.dart';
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
  static final Uri _termsOfService = Uri.parse(
    'https://docs.google.com/document/d/e/2PACX-1vTD7cUEciQkaNy-lfg9dU7Oc0eXYm5EKfRf-tS4ljAUvrhE8hECrv2j-Ib5TmW-xCf32B3xoCsmZIsL/pub',
  );
  static const bool _showTechnicalNotificationDetails =
      !kReleaseMode ||
      String.fromEnvironment('APP_ENV') == 'staging' ||
      String.fromEnvironment('APP_ENV') == 'development';

  bool _busy = false;
  StudentQrPaymentService? _walletPinService;
  bool _walletPinStatusLoading = true;
  bool _walletPinBusy = false;
  bool? _walletPinSet;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final walletPinService = context.read<StudentQrPaymentService>();
    if (!identical(_walletPinService, walletPinService)) {
      _walletPinService = walletPinService;
      unawaited(_refreshWalletPinStatus());
    }
  }

  @override
  Widget build(BuildContext context) {
    final controller = context.watch<AppController>();
    final firebase = context.watch<FirebaseServices?>();
    final authService = context.watch<AuthService?>();
    final accountService = context.watch<AccountService>();
    final fcm = context.read<FcmService?>();

    final firebaseUser = firebase?.auth.currentUser;
    final profile = controller.profile;
    final name = profile?.name.trim() ?? '';

    final identifier = _accountIdentifier(
      firebaseUser: firebaseUser,
      localPhone: profile?.phone,
    );

    final canChangePassword =
        firebaseUser != null &&
        authService != null &&
        _isPasswordAccount(firebaseUser);

    return AnnotatedRegion<SystemUiOverlayStyle>(
      value: SystemUiOverlayStyle.light,
      child: Scaffold(
        backgroundColor: UnirideTheme.splashBlueTop,
        body: Column(
          children: [
            const _SettingsHeader(),
            Expanded(
              child: Container(
                key: const ValueKey('settings-content-sheet'),
                decoration: const BoxDecoration(
                  gradient: LinearGradient(
                    begin: Alignment.topLeft,
                    end: Alignment.bottomRight,
                    colors: [Color(0xFFFFFFFF), Color(0xFFF5F8FF)],
                  ),
                  borderRadius: BorderRadius.only(
                    topLeft: Radius.circular(30),
                    topRight: Radius.circular(30),
                  ),
                ),
                child: ListView(
                  padding: const EdgeInsets.fromLTRB(20, 24, 20, 28),
                  children: [
                    const _SectionTitle('ACCOUNT'),
                    const SizedBox(height: 14),
                    _AccountCard(
                      name: name.isEmpty ? '—' : name,
                      identifier: identifier,
                      initials: _initials(name),
                    ),
                    if (canChangePassword) ...[
                      const SizedBox(height: 14),
                      _SettingsTile(
                        icon: Icons.lock_outline_rounded,
                        title: 'Change Password',
                        onTap: _busy
                            ? null
                            : () =>
                                  authService.isPhonePasswordDriver(
                                        firebaseUser,
                                      ) ||
                                      authService.isPhonePasswordUser(
                                        firebaseUser,
                                      )
                                  ? _changePhoneAccountPassword(authService)
                                  : _sendPasswordReset(
                                      authService: authService,
                                      email: firebaseUser.email,
                                    ),
                      ),
                    ],
                    const SizedBox(height: 10),
                    _SettingsTile(
                      icon: Icons.more_horiz_rounded,
                      title: _walletPinTileTitle,
                      trailing: _walletPinStatusLoading || _walletPinBusy
                          ? const SizedBox.square(
                              dimension: 20,
                              child: CircularProgressIndicator(strokeWidth: 2),
                            )
                          : null,
                      onTap: _busy || _walletPinStatusLoading || _walletPinBusy
                          ? null
                          : _handleWalletPinTileTap,
                    ),
                    const SizedBox(height: 28),
                   /* const _SectionTitle('PREFERENCES'),
                    const SizedBox(height: 14),
                    if (fcm != null)
                      ValueListenableBuilder<FcmDiagnostics>(
                        valueListenable: fcm.diagnosticsListenable,
                        builder: (context, diagnostics, _) {
                          return _SettingsTile(
                            icon: Icons.notifications_none_rounded,
                            title: 'Notifications',
                            subtitle: 'Payment alerts and important updates',
                            trailing: _NotificationStatus(
                              enabled:
                                  _diagnosticSummary(diagnostics) == 'Ready',
                            ),
                            onTap: _busy
                                ? null
                                : () => _openNotificationDiagnostics(fcm),
                          );
                        },
                      )
                    else
                      const _SettingsTile(
                        icon: Icons.notifications_none_rounded,
                        title: 'Notifications',
                        subtitle: 'Payment alerts and important updates',
                        trailing: _NotificationStatus(enabled: false),
                        onTap: null,
                      ),*/
                    const SizedBox(height: 28),
                    const _SectionTitle('SUPPORT & LEGAL'),
                    const SizedBox(height: 14),
                    _SettingsTile(
                      icon: Icons.shield_outlined,
                      title: 'Privacy Policy',
                      onTap: _busy ? null : _openPrivacyPolicy,
                    ),
                    const SizedBox(height: 10),
                    _SettingsTile(
                      icon: Icons.description_outlined,
                      title: 'Terms of Service',
                      onTap: _busy ? null : _openTermsOfService,
                    ),
                    const SizedBox(height: 10),
                    _SettingsTile(
                      icon: Icons.chat_bubble_outline_rounded,
                      title: 'Help & Support',
                      onTap: _busy ? null : _openSupportHelp,
                    ),
                    const SizedBox(height: 24),
                    _SettingsActionTile(
                      key: const ValueKey('settings-log-out'),
                      icon: Icons.logout_rounded,
                      title: 'Log Out',
                      busy: _busy,
                      onTap: _busy
                          ? null
                          : () => _confirmLogout(
                              controller: controller,
                              authService: authService,
                            ),
                    ),
                    const SizedBox(height: 10),
                    _SettingsActionTile(
                      key: const ValueKey('settings-delete-account'),
                      icon: Icons.delete_outline_rounded,
                      title: 'Delete Account',
                      onTap: _busy
                          ? null
                          : () => _confirmDeleteAccount(
                              controller: controller,
                              authService: authService,
                              accountService: accountService,
                            ),
                    ),
                    const SizedBox(height: 16),
                    Text(
                      'v 1.0.7',
                      textAlign: TextAlign.center,
                      style: Theme.of(context).textTheme.labelSmall?.copyWith(
                        color: const Color(0xFF5D6A89),
                        fontWeight: FontWeight.w700,
                      ),
                    ),
                  ],
                ),
              ),
            ),
          ],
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
        const SnackBar(
          content: Text('Email address not available for this account.'),
        ),
      );
      return;
    }

    setState(() => _busy = true);
    try {
      await authService.sendPasswordResetEmail(trimmed);
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          content: Text(
            'Password reset email sent, check your spam folder if you don\'t see the email.',
          ),
        ),
      );
    } catch (_) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          content: Text(
            'Could not send password reset email. Please try again.',
          ),
        ),
      );
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _changePhoneAccountPassword(AuthService authService) async {
    final passwords = await showDialog<({String current, String next})>(
      context: context,
      builder: (_) => const _ChangePasswordDialog(),
    );
    if (passwords == null || !mounted) return;
    setState(() => _busy = true);
    try {
      await authService.changePassword(
        currentPassword: passwords.current,
        newPassword: passwords.next,
      );
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Password changed successfully.')),
      );
    } catch (_) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          content: Text(
            'Could not change password. Check your current password and try again.',
          ),
        ),
      );
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  String get _walletPinTileTitle {
    final pinSet = _walletPinSet;
    if (pinSet == null) return 'Wallet PIN';
    return pinSet ? 'Change Wallet PIN' : 'Set Wallet PIN';
  }

  Future<void> _refreshWalletPinStatus({bool showError = false}) async {
    final service = _walletPinService;
    if (service == null) return;
    if (mounted) {
      setState(() {
        _walletPinStatusLoading = true;
      });
    }

    try {
      final pinSet = await service.isWalletPinSet();
      if (!mounted) return;
      setState(() {
        _walletPinSet = pinSet;
        _walletPinStatusLoading = false;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _walletPinStatusLoading = false;
      });
      if (showError) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(
            content: Text(
              'Unable to load wallet PIN status. Please try again.',
            ),
          ),
        );
      }
    }
  }

  Future<void> _handleWalletPinTileTap() async {
    if (_walletPinBusy) return;
    if (_walletPinSet == null) {
      await _refreshWalletPinStatus(showError: true);
      if (!mounted || _walletPinSet == null) return;
    }

    final isSetup = _walletPinSet != true;
    final result = await showDialog<WalletPinDialogResult>(
      context: context,
      barrierDismissible: false,
      builder: (context) {
        return WalletPinDialog(
          mode: isSetup
              ? WalletPinDialogMode.setup
              : WalletPinDialogMode.change,
          title: isSetup ? 'Set Wallet PIN' : 'Change Wallet PIN',
          actionLabel: isSetup ? 'Set PIN' : 'Save PIN',
          message: isSetup
              ? 'Use this PIN to approve wallet payments and withdrawals.'
              : 'Update the PIN used to approve wallet payments and withdrawals.',
        );
      },
    );
    if (result == null || !mounted) return;

    setState(() => _walletPinBusy = true);
    try {
      final service = _walletPinService;
      if (service == null) {
        throw const StudentQrPaymentException(
          'Wallet PIN service is unavailable.',
        );
      }

      if (isSetup) {
        await service.setupWalletPin(result.newPin!);
      } else {
        await service.changeWalletPin(
          currentPin: result.currentPin!,
          newPin: result.newPin!,
        );
      }

      await _refreshWalletPinStatus();
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(
            isSetup
                ? 'Wallet PIN set successfully.'
                : 'Wallet PIN changed successfully.',
          ),
        ),
      );
    } on StudentQrPaymentException catch (error) {
      if (!mounted) return;
      if (error.code == 'WALLET_PIN_NOT_SET' ||
          error.code == 'WALLET_PIN_ALREADY_SET') {
        await _refreshWalletPinStatus();
      }
      if (!mounted) return;
      ScaffoldMessenger.of(
        context,
      ).showSnackBar(SnackBar(content: Text(error.message)));
    } catch (_) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          content: Text('Unable to update wallet PIN. Please try again.'),
        ),
      );
    } finally {
      if (mounted) {
        setState(() => _walletPinBusy = false);
      }
    }
  }

  Future<void> _logout(
    AppController controller,
    AuthService? authService,
  ) async {
    setState(() => _busy = true);
    try {
      await authService?.signOut();
      await controller.reset();
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _confirmLogout({
    required AppController controller,
    required AuthService? authService,
  }) async {
    final confirmed = await showDialog<bool>(
      context: context,
      barrierDismissible: false,
      builder: (_) => const _LogoutConfirmDialog(),
    );

    if (confirmed != true) return;

    await _logout(controller, authService);
  }

  Future<void> _confirmDeleteAccount({
    required AppController controller,
    required AuthService? authService,
    required AccountService accountService,
  }) async {
    final confirmed = await showDialog<bool>(
      context: context,
      barrierDismissible: false,
      builder: (_) => const _DeleteAccountDialog(),
    );

    if (confirmed != true) return;

    setState(() => _busy = true);
    try {
      await accountService.deleteAccount();
      await _finishAccountDeletion(controller, authService);
    } on AccountServiceException catch (e) {
      if (!mounted) return;
      if (e.code == 'FRACTIONAL_REMAINDER_CONSENT_REQUIRED' &&
          (e.amountKobo ?? 0) > 0) {
        final forfeit = await showDialog<bool>(
          context: context,
          barrierDismissible: false,
          builder: (dialogContext) => AlertDialog(
            title: const Text('Forfeit fractional balance?'),
            content: Text(
              'Your funding account has ${e.amountKobo} kobo carried forward. '
              'Deleting your account will permanently forfeit this amount. '
              'This cannot be reversed.',
            ),
            actions: [
              TextButton(
                onPressed: () => Navigator.of(dialogContext).pop(false),
                child: const Text('Keep my account'),
              ),
              FilledButton(
                style: FilledButton.styleFrom(
                  backgroundColor: const Color(0xFFD32F2F),
                  foregroundColor: Colors.white,
                ),
                onPressed: () => Navigator.of(dialogContext).pop(true),
                child: const Text('Forfeit and delete'),
              ),
            ],
          ),
        );
        if (forfeit == true) {
          try {
            await accountService.deleteAccount(
              forfeitFractionalRemainder: true,
              forfeitureConsentVersion:
                  e.consentVersion ?? 'pfa-remainder-forfeiture-v1',
            );
            await _finishAccountDeletion(controller, authService);
          } on AccountServiceException catch (retryError) {
            if (!mounted) return;
            ScaffoldMessenger.of(
              context,
            ).showSnackBar(SnackBar(content: Text(retryError.message)));
          }
        }
        return;
      }
      ScaffoldMessenger.of(
        context,
      ).showSnackBar(SnackBar(content: Text(e.message)));
    } catch (_) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          content: Text(
            'Could not delete account right now. Please try again.',
          ),
        ),
      );
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _finishAccountDeletion(
    AppController controller,
    AuthService? authService,
  ) async {
    await authService?.signOut();
    await controller.reset();
    if (!mounted) return;
    Navigator.of(context).popUntil((route) => route.isFirst);
    ScaffoldMessenger.of(context).showSnackBar(
      const SnackBar(content: Text('Account deleted successfully.')),
    );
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
    if (email != null &&
        email.isNotEmpty &&
        !AuthService.isInternalPhoneAliasEmail(email)) {
      return email;
    }

    final phone = firebaseUser?.phoneNumber?.trim();
    if (phone != null && phone.isNotEmpty) return phone;

    final local = localPhone?.trim();
    return (local == null || local.isEmpty) ? '—' : local;
  }

  static String _initials(String name) {
    final parts = name
        .trim()
        .split(RegExp(r'\\s+'))
        .where((p) => p.isNotEmpty)
        .toList();
    if (parts.isEmpty) return 'U';
    if (parts.length == 1) {
      final first = parts.first;
      return first.length >= 2
          ? first.substring(0, 2).toUpperCase()
          : first.substring(0, 1).toUpperCase();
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
          const SnackBar(
            content: Text('Could not open Privacy Policy. Please try again.'),
          ),
        );
      }
    } catch (_) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          content: Text('Could not open Privacy Policy. Please try again.'),
        ),
      );
    }
  }

  Future<void> _openTermsOfService() async {
    try {
      final ok = await launchUrl(
        _termsOfService,
        mode: LaunchMode.externalApplication,
      );

      if (!ok && mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(
            content: Text('Could not open Terms Of Service. Please try again.'),
          ),
        );
      }
    } catch (_) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          content: Text('Could not open Terms Of Service. Please try again.'),
        ),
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
                value: kDigiCampSupportEmail,
                onCopy: () => _copyToClipboard(kDigiCampSupportEmail),
              ),
              const SizedBox(height: 10),
              _CopyRow(
                label: 'WhatsApp',
                value: kDigiCampSupportWhatsApp,
                onCopy: () => _copyToClipboard(kDigiCampSupportWhatsApp),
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
      ScaffoldMessenger.of(
        context,
      ).showSnackBar(const SnackBar(content: Text('Copied to clipboard')));
    } catch (_) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Could not copy. Please try again.')),
      );
    }
  }

  String _diagnosticSummary(FcmDiagnostics diagnostics) {
    final token = (diagnostics.fcmToken ?? '').trim();
    if (diagnostics.permissionStatus == 'denied') return 'Permission denied';
    if (diagnostics.permissionStatus == 'request_failed') {
      return 'Permission issue';
    }
    if (diagnostics.platform == 'ios' &&
        diagnostics.apnsStatus != 'available') {
      return 'Waiting for APNs';
    }
    if (token.isEmpty) return 'Pending';
    if (diagnostics.lastBackendRegistrationStatus == 'failed') {
      return 'Backend issue';
    }
    if (diagnostics.lastBackendRegistrationStatus == 'success' ||
        diagnostics.lastBackendRegistrationStatus == 'not_configured') {
      return 'Ready';
    }
    return 'Pending';
  }

  String _notificationBlockerText(FcmDiagnostics diagnostics) {
    final token = (diagnostics.fcmToken ?? '').trim();
    if (diagnostics.permissionStatus == 'denied') {
      return 'Notifications are turned off for this app.';
    }
    if (diagnostics.permissionStatus == 'request_failed') {
      return 'The app could not complete the notification permission check.';
    }
    if (diagnostics.platform == 'ios' && diagnostics.apnsStatus == 'failed') {
      return 'Apple push setup is not ready on this device yet.';
    }
    if (diagnostics.platform == 'ios' &&
        diagnostics.apnsStatus != 'available') {
      return 'Apple push setup is still pending on this device.';
    }
    if (token.isEmpty) {
      return 'The device notification token is not ready yet.';
    }
    if (diagnostics.lastBackendRegistrationStatus == 'failed') {
      return 'The app could not finish notification registration.';
    }
    if (diagnostics.lastBackendRegistrationStatus == 'pending') {
      return 'Notification registration is still in progress.';
    }
    return 'Notifications look healthy on this device.';
  }

  String _notificationNextStepText(FcmDiagnostics diagnostics) {
    final token = (diagnostics.fcmToken ?? '').trim();
    if (diagnostics.permissionStatus == 'denied') {
      return 'Open app notification settings and allow notifications.';
    }
    if (diagnostics.permissionStatus == 'request_failed') {
      return 'Close and reopen the app, then allow notifications if prompted.';
    }
    if (diagnostics.platform == 'ios' &&
        diagnostics.apnsStatus != 'available') {
      return 'Keep the app open briefly, then check notification settings again.';
    }
    if (token.isEmpty) {
      return 'Keep the device online and reopen the app after a few seconds.';
    }
    if (diagnostics.lastBackendRegistrationStatus == 'failed') {
      return 'Stay signed in and online. The app will retry automatically.';
    }
    if (diagnostics.lastBackendRegistrationStatus == 'pending') {
      return 'No action needed right now. The app is still completing setup.';
    }
    return 'No action needed.';
  }

  String _permissionStageValue(FcmDiagnostics diagnostics) {
    return switch (diagnostics.permissionStatus) {
      'authorized' || 'provisional' => 'Ready',
      'denied' => 'Needs action',
      'request_failed' => 'Issue',
      _ => 'Pending',
    };
  }

  String _deviceTokenStageValue(FcmDiagnostics diagnostics) {
    final token = (diagnostics.fcmToken ?? '').trim();
    if (token.isNotEmpty) return 'Ready';
    if (diagnostics.permissionStatus == 'denied') return 'Blocked';
    return 'Pending';
  }

  String _registrationStageValue(FcmDiagnostics diagnostics) {
    return switch (diagnostics.lastBackendRegistrationStatus) {
      'success' || 'not_configured' => 'Ready',
      'failed' => 'Issue',
      'pending' => 'Retrying',
      _ => 'Pending',
    };
  }

  String _platformStageValue(FcmDiagnostics diagnostics) {
    if (diagnostics.platform != 'ios') return 'Ready';
    return switch (diagnostics.apnsStatus) {
      'available' => 'Ready',
      'failed' => 'Issue',
      _ => 'Pending',
    };
  }

  Widget _buildNotificationStage({
    required BuildContext context,
    required String label,
    required String value,
  }) {
    final color = switch (value) {
      'Ready' => const Color(0xFF2E7D32),
      'Needs action' || 'Issue' || 'Blocked' => const Color(0xFFD32F2F),
      _ => const Color(0xFFF57C00),
    };
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
      decoration: BoxDecoration(
        color: color.withValues(alpha: 0.08),
        borderRadius: BorderRadius.circular(14),
      ),
      child: Row(
        children: [
          Expanded(
            child: Text(
              label,
              style: Theme.of(
                context,
              ).textTheme.bodyMedium?.copyWith(fontWeight: FontWeight.w800),
            ),
          ),
          Text(
            value,
            style: Theme.of(context).textTheme.labelLarge?.copyWith(
              color: color,
              fontWeight: FontWeight.w900,
            ),
          ),
        ],
      ),
    );
  }

  Widget _buildTechnicalNotificationDetails(
    BuildContext context,
    FcmDiagnostics diagnostics,
  ) {
    final fcmToken = diagnostics.fcmToken?.trim() ?? '';
    final apnsToken = diagnostics.apnsToken?.trim() ?? '';
    return ExpansionTile(
      tilePadding: EdgeInsets.zero,
      childrenPadding: EdgeInsets.zero,
      title: Text(
        'Technical details',
        style: Theme.of(
          context,
        ).textTheme.titleSmall?.copyWith(fontWeight: FontWeight.w900),
      ),
      subtitle: const Text('Debug-only notification internals'),
      children: [
        _DiagnosticRow(label: 'Platform', value: diagnostics.platform),
        _DiagnosticRow(
          label: 'Initialized',
          value: diagnostics.initialized ? 'yes' : 'no',
        ),
        _DiagnosticRow(
          label: 'Permission',
          value: diagnostics.permissionStatus,
        ),
        _DiagnosticRow(label: 'APNs', value: diagnostics.apnsStatus),
        _DiagnosticRow(
          label: 'Initial message',
          value: diagnostics.hasInitialMessage ? 'available' : 'none',
        ),
        _DiagnosticRow(
          label: 'Backend sync',
          value: diagnostics.lastBackendRegistrationStatus,
          detail: diagnostics.lastBackendRegistrationDetail,
        ),
        if (diagnostics.lastRegistrationUid != null &&
            diagnostics.lastRegistrationUid!.trim().isNotEmpty)
          _DiagnosticRow(
            label: 'Last UID',
            value: diagnostics.lastRegistrationUid!,
          ),
        if (diagnostics.lastForegroundMessage != null)
          _DiagnosticRow(
            label: 'Last foreground',
            value: diagnostics.lastForegroundMessage!,
          ),
        if (diagnostics.lastOpenedMessage != null)
          _DiagnosticRow(
            label: 'Last opened',
            value: diagnostics.lastOpenedMessage!,
          ),
        const SizedBox(height: 12),
        Text(
          'FCM token',
          style: Theme.of(
            context,
          ).textTheme.labelLarge?.copyWith(fontWeight: FontWeight.w900),
        ),
        const SizedBox(height: 4),
        SelectableText(
          fcmToken.isEmpty ? 'Not available yet.' : fcmToken,
          style: Theme.of(context).textTheme.bodySmall,
        ),
        if (fcmToken.isNotEmpty)
          Align(
            alignment: Alignment.centerLeft,
            child: TextButton.icon(
              onPressed: () => _copyToClipboard(fcmToken),
              icon: const Icon(Icons.copy, size: 18),
              label: const Text('Copy FCM token'),
            ),
          ),
        if (diagnostics.platform == 'ios') ...[
          const SizedBox(height: 8),
          Text(
            'APNs token',
            style: Theme.of(
              context,
            ).textTheme.labelLarge?.copyWith(fontWeight: FontWeight.w900),
          ),
          const SizedBox(height: 4),
          SelectableText(
            apnsToken.isEmpty ? 'Not available yet.' : apnsToken,
            style: Theme.of(context).textTheme.bodySmall,
          ),
        ],
      ],
    );
  }

  Color _diagnosticSummaryColor(FcmDiagnostics diagnostics) {
    final summary = _diagnosticSummary(diagnostics);
    return switch (summary) {
      'Ready' => const Color(0xFF2E7D32),
      'Pending' || 'Waiting for APNs' => const Color(0xFFF57C00),
      _ => const Color(0xFFD32F2F),
    };
  }

  Future<void> _openNotificationDiagnostics(FcmService fcm) async {
    await showDialog<void>(
      context: context,
      builder: (dialogContext) {
        return AlertDialog(
          title: const Text('Notification diagnostics'),
          content: SizedBox(
            width: 420,
            child: ValueListenableBuilder<FcmDiagnostics>(
              valueListenable: fcm.diagnosticsListenable,
              builder: (context, diagnostics, _) {
                return SingleChildScrollView(
                  child: Column(
                    mainAxisSize: MainAxisSize.min,
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        _diagnosticSummary(diagnostics),
                        style: Theme.of(context).textTheme.titleLarge?.copyWith(
                          fontWeight: FontWeight.w900,
                          color: _diagnosticSummaryColor(diagnostics),
                        ),
                      ),
                      const SizedBox(height: 8),
                      Text(
                        _notificationBlockerText(diagnostics),
                        style: Theme.of(context).textTheme.bodyMedium?.copyWith(
                          fontWeight: FontWeight.w700,
                        ),
                      ),
                      const SizedBox(height: 12),
                      Text(
                        'Next step',
                        style: Theme.of(context).textTheme.labelLarge?.copyWith(
                          fontWeight: FontWeight.w900,
                        ),
                      ),
                      const SizedBox(height: 4),
                      Text(
                        _notificationNextStepText(diagnostics),
                        style: Theme.of(context).textTheme.bodyMedium?.copyWith(
                          color: Colors.black.withValues(alpha: 0.72),
                          fontWeight: FontWeight.w600,
                        ),
                      ),
                      const SizedBox(height: 16),
                      _buildNotificationStage(
                        context: context,
                        label: 'Permissions',
                        value: _permissionStageValue(diagnostics),
                      ),
                      const SizedBox(height: 8),
                      _buildNotificationStage(
                        context: context,
                        label: 'Device token',
                        value: _deviceTokenStageValue(diagnostics),
                      ),
                      const SizedBox(height: 8),
                      _buildNotificationStage(
                        context: context,
                        label: 'Delivery registration',
                        value: _registrationStageValue(diagnostics),
                      ),
                      if (diagnostics.platform == 'ios') ...[
                        const SizedBox(height: 8),
                        _buildNotificationStage(
                          context: context,
                          label: 'Apple push setup',
                          value: _platformStageValue(diagnostics),
                        ),
                      ],
                      if (_showTechnicalNotificationDetails) ...[
                        const SizedBox(height: 16),
                        _buildTechnicalNotificationDetails(
                          context,
                          diagnostics,
                        ),
                      ],
                      const SizedBox(height: 8),
                    ],
                  ),
                );
              },
            ),
          ),
          actions: [
            TextButton(
              onPressed: () => unawaited(fcm.refreshState()),
              child: const Text('Refresh'),
            ),
            TextButton(
              onPressed: () => Navigator.of(dialogContext).pop(),
              child: const Text('Close'),
            ),
          ],
        );
      },
    );
  }
}

class _DeleteAccountDialog extends StatefulWidget {
  const _DeleteAccountDialog();

  @override
  State<_DeleteAccountDialog> createState() => _DeleteAccountDialogState();
}

class _ChangePasswordDialog extends StatefulWidget {
  const _ChangePasswordDialog();

  @override
  State<_ChangePasswordDialog> createState() => _ChangePasswordDialogState();
}

class _ChangePasswordDialogState extends State<_ChangePasswordDialog> {
  final _formKey = GlobalKey<FormState>();
  final _current = TextEditingController();
  final _next = TextEditingController();
  final _confirmation = TextEditingController();

  @override
  void dispose() {
    _current.dispose();
    _next.dispose();
    _confirmation.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      title: const Text('Change password'),
      content: Form(
        key: _formKey,
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            TextFormField(
              controller: _current,
              obscureText: true,
              autofillHints: const [AutofillHints.password],
              decoration: const InputDecoration(labelText: 'Current password'),
              validator: (value) =>
                  (value ?? '').isEmpty ? 'Enter your current password.' : null,
            ),
            const SizedBox(height: 12),
            TextFormField(
              controller: _next,
              obscureText: true,
              autofillHints: const [AutofillHints.newPassword],
              decoration: const InputDecoration(labelText: 'New password'),
              validator: _validateNewPassword,
            ),
            const SizedBox(height: 12),
            TextFormField(
              controller: _confirmation,
              obscureText: true,
              autofillHints: const [AutofillHints.newPassword],
              decoration: const InputDecoration(
                labelText: 'Confirm new password',
              ),
              validator: (value) {
                if (value != _next.text) return 'Passwords do not match.';
                return _validateNewPassword(value);
              },
            ),
          ],
        ),
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.of(context).pop(),
          child: const Text('Cancel'),
        ),
        FilledButton(
          onPressed: () {
            if (!_formKey.currentState!.validate()) return;
            Navigator.of(
              context,
            ).pop((current: _current.text, next: _next.text));
          },
          child: const Text('Change password'),
        ),
      ],
    );
  }

  String? _validateNewPassword(String? value) {
    final password = value ?? '';
    if (password.length < 6) return 'Use at least 6 characters.';
    if (password.length > 128) return 'Use 128 characters or fewer.';
    return null;
  }
}

class _LogoutConfirmDialog extends StatelessWidget {
  const _LogoutConfirmDialog();

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      title: const Text('Log out?'),
      content: const Text(
        'You will be signed out of this account on this device.',
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.of(context).pop(false),
          child: const Text('Cancel'),
        ),
        FilledButton(
          onPressed: () => Navigator.of(context).pop(true),
          child: const Text('Log out'),
        ),
      ],
    );
  }
}

class _DeleteAccountDialogState extends State<_DeleteAccountDialog> {
  late final TextEditingController _confirmationController;
  String? _validationError;

  @override
  void initState() {
    super.initState();
    _confirmationController = TextEditingController();
  }

  @override
  void dispose() {
    _confirmationController.dispose();
    super.dispose();
  }

  void _submit() {
    final matches =
        _confirmationController.text.trim().toUpperCase() == 'DELETE';
    if (!matches) {
      setState(() {
        _validationError = 'Type DELETE exactly to continue.';
      });
      return;
    }

    FocusScope.of(context).unfocus();
    Navigator.of(context).pop(true);
  }

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      title: const Text('Delete account?'),
      content: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          const Text(
            'This permanently removes your account access. Your profile and reusable account data will be deleted, while financial records required for audit are retained. This action cannot be undone.',
          ),
          const SizedBox(height: 12),
          const Text(
            'Type DELETE to confirm.',
            style: TextStyle(fontWeight: FontWeight.w800),
          ),
          const SizedBox(height: 10),
          TextField(
            controller: _confirmationController,
            autofocus: true,
            decoration: InputDecoration(
              hintText: 'DELETE',
              errorText: _validationError,
            ),
            onChanged: (_) {
              if (_validationError == null) return;
              setState(() => _validationError = null);
            },
            onSubmitted: (_) => _submit(),
          ),
        ],
      ),
      actions: [
        TextButton(
          onPressed: () {
            FocusScope.of(context).unfocus();
            Navigator.of(context).pop(false);
          },
          child: const Text('Cancel'),
        ),
        FilledButton(
          style: FilledButton.styleFrom(
            backgroundColor: const Color(0xFFD32F2F),
            foregroundColor: Colors.white,
          ),
          onPressed: _submit,
          child: const Text('Delete account'),
        ),
      ],
    );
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
    final textStyle = Theme.of(
      context,
    ).textTheme.bodyMedium?.copyWith(fontWeight: FontWeight.w700);

    return Row(
      children: [
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(
                label,
                style: Theme.of(
                  context,
                ).textTheme.labelLarge?.copyWith(fontWeight: FontWeight.w800),
              ),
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

class _SettingsHeader extends StatelessWidget {
  const _SettingsHeader();

  @override
  Widget build(BuildContext context) {
    return SizedBox(
      key: const ValueKey('settings-header'),
      height: 168,
      child: Stack(
        fit: StackFit.expand,
        clipBehavior: Clip.hardEdge,
        children: [
          const DecoratedBox(
            decoration: BoxDecoration(
              gradient: LinearGradient(
                begin: Alignment.topLeft,
                end: Alignment.bottomRight,
                colors: [Color(0xFF0875D1), Color(0xFF064EA9)],
              ),
            ),
          ),
          Positioned(
            width: 260,
            height: 260,
            right: -95,
            top: -145,
            child: DecoratedBox(
              decoration: BoxDecoration(
                color: Colors.white.withValues(alpha: 0.08),
                shape: BoxShape.circle,
              ),
            ),
          ),
          SafeArea(
            bottom: false,
            child: Padding(
              padding: const EdgeInsets.fromLTRB(24, 18, 24, 26),
              child: Align(
                alignment: Alignment.bottomLeft,
                child: Text(
                  'Settings',
                  style: Theme.of(context).textTheme.displaySmall?.copyWith(
                    color: Colors.white,
                    fontWeight: FontWeight.w800,
                    letterSpacing: -0.8,
                    height: 1,
                  ),
                ),
              ),
            ),
          ),
        ],
      ),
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
        fontSize: 16,
        fontWeight: FontWeight.w800,
        color: const Color(0xFF566483),
        letterSpacing: 0.1,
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
    return Semantics(
      container: true,
      label: '$name, $identifier',
      child: Container(
        key: const ValueKey('settings-account-card'),
        constraints: const BoxConstraints(minHeight: 92),
        padding: const EdgeInsets.symmetric(horizontal: 18, vertical: 16),
        decoration: BoxDecoration(
          color: const Color(0xFFEFF6FF),
          borderRadius: BorderRadius.circular(18),
          border: Border.all(color: const Color(0xFFD4E3F7)),
          boxShadow: const [
            BoxShadow(
              color: Color(0x14004EAA),
              blurRadius: 18,
              offset: Offset(0, 8),
            ),
          ],
        ),
        child: Row(
          children: [
            Container(
              width: 58,
              height: 58,
              alignment: Alignment.center,
              decoration: BoxDecoration(
                color: const Color(0xFFD9E9FF),
                borderRadius: BorderRadius.circular(17),
              ),
              child: Text(
                initials,
                style: const TextStyle(
                  color: Color(0xFF0759B5),
                  fontSize: 22,
                  fontWeight: FontWeight.w500,
                ),
              ),
            ),
            const SizedBox(width: 16),
            Expanded(
              child: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    name,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: Theme.of(context).textTheme.titleMedium?.copyWith(
                      color: const Color(0xFF07133F),
                      fontSize: 20,
                      fontWeight: FontWeight.w800,
                    ),
                  ),
                  const SizedBox(height: 4),
                  Text(
                    identifier,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: Theme.of(context).textTheme.bodyMedium?.copyWith(
                      color: const Color(0xFF566483),
                      fontSize: 16,
                      fontWeight: FontWeight.w500,
                    ),
                  ),
                ],
              ),
            ),
            const SizedBox(width: 8),
            const ExcludeSemantics(
              child: Icon(
                Icons.chevron_right_rounded,
                color: Color(0xFF69748E),
                size: 28,
              ),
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
    required this.onTap,
    this.subtitle,
    this.trailing,
  });

  final IconData icon;
  final String title;
  final String? subtitle;
  final Widget? trailing;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    return Material(
      color: Colors.white,
      borderRadius: BorderRadius.circular(18),
      child: InkWell(
        onTap: onTap,
        borderRadius: BorderRadius.circular(18),
        child: Container(
          constraints: const BoxConstraints(minHeight: 68),
          padding: const EdgeInsets.symmetric(horizontal: 18, vertical: 14),
          decoration: BoxDecoration(
            borderRadius: BorderRadius.circular(18),
            border: Border.all(color: const Color(0xFFDCE5F2)),
            boxShadow: const [
              BoxShadow(
                color: Color(0x0F061A50),
                blurRadius: 14,
                offset: Offset(0, 6),
              ),
            ],
          ),
          child: Row(
            children: [
              Icon(icon, color: const Color(0xFF075DBB), size: 27),
              const SizedBox(width: 18),
              Expanded(
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      title,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: Theme.of(context).textTheme.titleMedium?.copyWith(
                        color: const Color(0xFF07133F),
                        fontWeight: FontWeight.w800,
                      ),
                    ),
                    if (subtitle != null) ...[
                      const SizedBox(height: 2),
                      Text(
                        subtitle!,
                        maxLines: 2,
                        overflow: TextOverflow.ellipsis,
                        style: Theme.of(context).textTheme.bodySmall?.copyWith(
                          color: const Color(0xFF566483),
                          fontSize: 13,
                          fontWeight: FontWeight.w500,
                          height: 1.2,
                        ),
                      ),
                    ],
                  ],
                ),
              ),
              const SizedBox(width: 10),
              trailing ??
                  const Icon(
                    Icons.chevron_right_rounded,
                    color: Color(0xFF69748E),
                    size: 28,
                  ),
            ],
          ),
        ),
      ),
    );
  }
}

class _NotificationStatus extends StatelessWidget {
  const _NotificationStatus({required this.enabled});

  final bool enabled;

  @override
  Widget build(BuildContext context) {
    return Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        Semantics(
          label: enabled
              ? 'Notifications are ready'
              : 'Notifications need attention',
          child: ExcludeSemantics(
            child: AnimatedContainer(
              duration: const Duration(milliseconds: 180),
              width: 48,
              height: 28,
              padding: const EdgeInsets.all(3),
              alignment: enabled ? Alignment.centerRight : Alignment.centerLeft,
              decoration: BoxDecoration(
                color: enabled
                    ? const Color(0xFF0875E1)
                    : const Color(0xFFBCC6D8),
                borderRadius: BorderRadius.circular(999),
              ),
              child: const DecoratedBox(
                decoration: BoxDecoration(
                  color: Colors.white,
                  shape: BoxShape.circle,
                  boxShadow: [
                    BoxShadow(color: Color(0x33000000), blurRadius: 4),
                  ],
                ),
                child: SizedBox.square(dimension: 22),
              ),
            ),
          ),
        ),
        const SizedBox(width: 8),
        const Icon(
          Icons.chevron_right_rounded,
          color: Color(0xFF69748E),
          size: 28,
        ),
      ],
    );
  }
}

class _SettingsActionTile extends StatelessWidget {
  const _SettingsActionTile({
    super.key,
    required this.icon,
    required this.title,
    required this.onTap,
    this.busy = false,
  });

  final IconData icon;
  final String title;
  final VoidCallback? onTap;
  final bool busy;

  @override
  Widget build(BuildContext context) {
    return Material(
      color: const Color(0xFFFFE9EC),
      borderRadius: BorderRadius.circular(18),
      child: InkWell(
        onTap: onTap,
        borderRadius: BorderRadius.circular(18),
        child: Container(
          constraints: const BoxConstraints(minHeight: 64),
          padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 14),
          child: Row(
            children: [
              if (busy)
                const SizedBox.square(
                  dimension: 26,
                  child: CircularProgressIndicator(
                    strokeWidth: 2.5,
                    color: Color(0xFFE31225),
                  ),
                )
              else
                Icon(icon, color: const Color(0xFFE31225), size: 29),
              const SizedBox(width: 20),
              Expanded(
                child: Text(
                  title,
                  style: Theme.of(context).textTheme.titleMedium?.copyWith(
                    color: const Color(0xFFE31225),
                    fontWeight: FontWeight.w800,
                  ),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _DiagnosticRow extends StatelessWidget {
  const _DiagnosticRow({required this.label, required this.value, this.detail});

  final String label;
  final String value;
  final String? detail;

  @override
  Widget build(BuildContext context) {
    final bodyStyle = Theme.of(
      context,
    ).textTheme.bodyMedium?.copyWith(fontWeight: FontWeight.w700);
    final detailText = detail?.trim() ?? '';

    return Padding(
      padding: const EdgeInsets.only(bottom: 10),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            label,
            style: Theme.of(
              context,
            ).textTheme.labelLarge?.copyWith(fontWeight: FontWeight.w900),
          ),
          const SizedBox(height: 2),
          SelectableText(value, style: bodyStyle),
          if (detailText.isNotEmpty) ...[
            const SizedBox(height: 2),
            Text(
              detailText,
              style: Theme.of(context).textTheme.bodySmall?.copyWith(
                color: Colors.black.withValues(alpha: 0.68),
                fontWeight: FontWeight.w600,
              ),
            ),
          ],
        ],
      ),
    );
  }
}
