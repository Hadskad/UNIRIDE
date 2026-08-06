import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

void main() {
  test(
    'completeUserProfile waits for refreshed role claims before returning',
    () {
      final source = File(
        'lib/features/auth/auth_service.dart',
      ).readAsStringSync();

      expect(source, contains('await ensureClaimRole(role);'));
      expect(source, contains('Future<void> ensureClaimRole('));
    },
  );

  test(
    'driver sign-up hydrates cached rider state only after profile completion returns',
    () {
      final source = File(
        'lib/features/auth/role_selection_screen.dart',
      ).readAsStringSync();

      final completeIndex = source.indexOf(
        'await widget.authService.completeUserProfile(',
      );
      final hydrateIndex = source.indexOf(
        'await controller.hydrateFromRemote(',
      );

      expect(completeIndex, greaterThanOrEqualTo(0));
      expect(hydrateIndex, greaterThan(completeIndex));
    },
  );

  test(
    'driver shell reaches rider home through the claim verification gate',
    () {
      final source = File('lib/app/uniride_shell.dart').readAsStringSync();

      expect(source, contains('await widget.authService.ensureClaimRole('));
      expect(source, contains('syncClaimsIfNeeded: true,'));
      expect(
        source,
        contains(
          'return const NotificationPermissionPromptGate(child: RiderHome());',
        ),
      );
    },
  );
}
