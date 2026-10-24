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
    'driver sign-up completes registration and enters the rider experience',
    () {
      final source = File(
        'lib/features/auth/role_selection_screen.dart',
      ).readAsStringSync();

      final riderBranchIndex = source.indexOf('if (role == AppRole.rider)');
      final registrationIndex = source.indexOf(
        'await widget.authService.completeDriverRegistration(',
      );
      final studentCompleteIndex = source.indexOf(
        'await widget.authService.completeUserProfile(',
      );

      expect(riderBranchIndex, greaterThanOrEqualTo(0));
      expect(registrationIndex, greaterThan(riderBranchIndex));
      expect(studentCompleteIndex, greaterThan(registrationIndex));
      expect(source, contains('type: UserType.rider,'));
      expect(source, isNot(contains('administrator approval')));
    },
  );

  test('missing profiles go directly to role selection', () {
    final source = File('lib/app/uniride_shell.dart').readAsStringSync();

    expect(source, contains('return RoleSelectionScreen('));
    expect(source, isNot(contains('fetchDriverAccountCreationRequest(')));
    expect(source, isNot(contains('DriverAccountRequestStatusScreen(')));
  });

  test(
    'driver shell reaches rider home through the claim verification gate',
    () {
      final source = File('lib/app/uniride_shell.dart').readAsStringSync();
      final riderHomeSource = File(
        'lib/features/rider/rider_home.dart',
      ).readAsStringSync();

      expect(source, contains('await widget.authService.ensureClaimRole('));
      expect(source, contains('syncClaimsIfNeeded: true,'));
      expect(
        source,
        contains('return _DriverWalletLaunchGate(userId: userId);'),
      );
      expect(
        riderHomeSource,
        contains('RiderNavDestination.receive => const Padding('),
      );
      expect(riderHomeSource, isNot(contains('RiderNavDestination.rides')));
    },
  );
}
