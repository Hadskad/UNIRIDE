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
    'driver sign-up submits a review request instead of completing a profile',
    () {
      final source = File(
        'lib/features/auth/role_selection_screen.dart',
      ).readAsStringSync();

      final riderBranchIndex = source.indexOf('if (role == AppRole.rider)');
      final submitIndex = source.indexOf(
        'await widget.authService.submitDriverAccountCreationRequest(',
      );
      final studentCompleteIndex = source.indexOf(
        'await widget.authService.completeUserProfile(',
      );

      expect(riderBranchIndex, greaterThanOrEqualTo(0));
      expect(submitIndex, greaterThan(riderBranchIndex));
      expect(studentCompleteIndex, greaterThan(submitIndex));
      expect(source, contains('Processing your Driver account creation.'));
      expect(source, contains('await widget.authService.signOut();'));
    },
  );

  test('missing profiles fail closed through the Driver request gate', () {
    final source = File('lib/app/uniride_shell.dart').readAsStringSync();

    expect(source, contains('return _ProfileSetupGate('));
    expect(source, contains('fetchDriverAccountCreationRequest('));
    expect(source, contains('Could not verify account status'));
    expect(source, contains('DriverAccountRequestStatusScreen('));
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
