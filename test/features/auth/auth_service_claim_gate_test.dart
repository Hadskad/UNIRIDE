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
    'phone driver sign-up completes registration and email onboarding stays student-only',
    () {
      final authSource = File(
        'lib/features/auth/auth_service.dart',
      ).readAsStringSync();
      final roleSource = File(
        'lib/features/auth/role_selection_screen.dart',
      ).readAsStringSync();

      final createUserIndex = authSource.indexOf(
        'await _auth.createUserWithEmailAndPassword(',
      );
      final registrationIndex = authSource.indexOf(
        'await widget.authService.completeDriverRegistration(',
      );
      final serviceRegistrationIndex = authSource.indexOf(
        'await completeDriverRegistration(',
        createUserIndex,
      );
      final studentCompleteIndex = roleSource.indexOf(
        'await widget.authService.completeUserProfile(',
      );

      expect(createUserIndex, greaterThanOrEqualTo(0));
      expect(serviceRegistrationIndex, greaterThan(createUserIndex));
      expect(registrationIndex, -1);
      expect(studentCompleteIndex, greaterThanOrEqualTo(0));
      expect(roleSource, isNot(contains('AppRole.rider')));
      expect(roleSource, isNot(contains('administrator approval')));
    },
  );

  test('driver phone entry defaults to account creation', () {
    final source = File(
      'lib/features/auth/driver_phone_auth_screen.dart',
    ).readAsStringSync();

    expect(source, contains('bool _signUp = true;'));
  });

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
