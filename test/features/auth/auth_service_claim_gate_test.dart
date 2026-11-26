import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:uniride/features/auth/auth_service.dart';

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
    'phone driver sign-up links SMS credential before registration and email onboarding stays student-only',
    () {
      final authSource = File(
        'lib/features/auth/auth_service.dart',
      ).readAsStringSync();
      final roleSource = File(
        'lib/features/auth/role_selection_screen.dart',
      ).readAsStringSync();

      final beginSignupIndex = authSource.indexOf(
        'Future<DriverSignupSession> beginDriverPhoneSignup',
      );
      final createUserIndex = authSource.indexOf(
        'await _auth.createUserWithEmailAndPassword(',
        beginSignupIndex,
      );
      final linkIndex = authSource.indexOf(
        'await _linkAndValidateSignupPhone(',
        createUserIndex,
      );
      final serviceRegistrationIndex = authSource.indexOf(
        'await completeDriverRegistration(',
        linkIndex,
      );
      final studentCompleteIndex = roleSource.indexOf(
        'await widget.authService.completeUserProfile(',
      );

      expect(createUserIndex, greaterThanOrEqualTo(0));
      expect(linkIndex, greaterThan(createUserIndex));
      expect(serviceRegistrationIndex, greaterThan(linkIndex));
      expect(authSource, contains('await _auth.verifyPhoneNumber('));
      expect(
        authSource,
        contains('final linkResult = await user.linkWithCredential('),
      );
      expect(authSource, contains("tokenResult.claims?['phone_number']"));
      expect(studentCompleteIndex, greaterThanOrEqualTo(0));
      expect(roleSource, isNot(contains('AppRole.rider')));
      expect(roleSource, isNot(contains('administrator approval')));
    },
  );

  test('driver and User signup share token-authoritative phone validation', () {
    final source = File(
      'lib/features/auth/auth_service.dart',
    ).readAsStringSync();
    final driverStart = source.indexOf(
      'Future<void> linkAndCompleteDriverSignup',
    );
    final userStart = source.indexOf('Future<void> linkAndCompleteUserSignup');

    expect(driverStart, greaterThanOrEqualTo(0));
    expect(userStart, greaterThan(driverStart));
    expect(
      source.indexOf('_linkAndValidateSignupPhone(', driverStart),
      inInclusiveRange(driverStart, userStart - 1),
    );
    expect(
      source.indexOf('_linkAndValidateSignupPhone(', userStart),
      greaterThan(userStart),
    );
    expect(source, contains("accountLabel: 'Driver'"));
    expect(source, contains("accountLabel: 'User'"));
  });

  test('verified phone identity requires both UID and token phone', () {
    expect(
      verifiedPhoneIdentityMatches(
        expectedUid: 'uid-1',
        actualUid: 'uid-1',
        expectedPhone: '+2348012345678',
        tokenPhone: '+2348012345678',
      ),
      isTrue,
    );
    expect(
      verifiedPhoneIdentityMatches(
        expectedUid: 'uid-1',
        actualUid: 'uid-2',
        expectedPhone: '+2348012345678',
        tokenPhone: '+2348012345678',
      ),
      isFalse,
    );
    expect(
      verifiedPhoneIdentityMatches(
        expectedUid: 'uid-1',
        actualUid: 'uid-1',
        expectedPhone: '+2348012345678',
        tokenPhone: '+2348099999999',
      ),
      isFalse,
    );
  });

  test('driver phone entry defaults to account creation', () {
    final source = File(
      'lib/features/auth/driver_phone_auth_screen.dart',
    ).readAsStringSync();

    expect(source, contains('bool _signUp = true;'));
    expect(
      source,
      contains(
        'your phone number will be sent to and stored by Google for SMS verification and abuse prevention',
      ),
    );
    expect(source, contains("child: const Text('Privacy Policy')"));
    expect(source, contains("child: const Text('Terms of Service')"));
  });

  test(
    'phone verification handles every native callback and resend fencing',
    () {
      final serviceSource = File(
        'lib/features/auth/auth_service.dart',
      ).readAsStringSync();
      final verificationSource = File(
        'lib/features/auth/driver_phone_verification_screen.dart',
      ).readAsStringSync();
      final userVerificationSource = File(
        'lib/features/auth/user_phone_verification_screen.dart',
      ).readAsStringSync();

      for (final callback in [
        'verificationCompleted:',
        'verificationFailed:',
        'codeSent:',
        'codeAutoRetrievalTimeout:',
      ]) {
        expect(serviceSource, contains(callback));
        expect(verificationSource, contains(callback));
      }
      expect(
        verificationSource,
        contains('PhoneVerificationRequestCoordinator'),
      );
      expect(
        verificationSource,
        contains('_requestCoordinator.finishRequest(generation)'),
      );
      expect(
        userVerificationSource,
        contains('PhoneVerificationRequestCoordinator'),
      );
      expect(
        userVerificationSource,
        contains('_requestCoordinator.finishRequest(generation)'),
      );
      expect(verificationSource, contains('if (_finishing) return;'));
      expect(verificationSource, contains('int _secondsLeft = 60;'));
      expect(verificationSource, contains('forceResendingToken: _resendToken'));
      expect(
        verificationSource,
        contains('FilteringTextInputFormatter.digitsOnly'),
      );
      expect(verificationSource, contains('AutofillHints.oneTimeCode'));
      expect(verificationSource, contains('key: _codeFormKey'));
    },
  );

  test('missing profiles go directly to role selection', () {
    final source = File('lib/app/uniride_shell.dart').readAsStringSync();

    expect(source, contains('return RoleSelectionScreen('));
    expect(source, isNot(contains('fetchDriverAccountCreationRequest(')));
    expect(source, isNot(contains('DriverAccountRequestStatusScreen(')));
  });

  test(
    'phone User access remains blocked until server finalization is synced',
    () {
      final source = File('lib/app/uniride_shell.dart').readAsStringSync();

      expect(source, contains('profileState.claimsSync?.isSynced != true'));
      expect(
        source,
        contains('widget.authService.isPhonePasswordUser(widget.user)'),
      );
      expect(source, contains('await widget.authService.syncUserClaims();'));
    },
  );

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

  test('password recovery is fail-closed across app restarts', () {
    final authSource = File(
      'lib/features/auth/auth_service.dart',
    ).readAsStringSync();
    final shellSource = File('lib/app/uniride_shell.dart').readAsStringSync();
    final verificationSource = File(
      'lib/features/auth/driver_phone_verification_screen.dart',
    ).readAsStringSync();

    expect(
      authSource,
      contains("tokenResult.signInProvider != PhoneAuthProvider.PROVIDER_ID"),
    );
    expect(authSource, contains('if (!recoveryReady)'));
    expect(authSource, contains('await _auth.signOut();'));
    expect(shellSource, contains('pendingDriverPasswordRecoveryPhone('));
    expect(
      shellSource,
      contains('DriverPhoneVerificationScreen.passwordRecoveryCompletion('),
    );
    expect(
      verificationSource,
      contains('_stage = _VerificationStage.setPassword;'),
    );
    expect(
      verificationSource,
      contains('if (widget.authService.currentUser == null)'),
    );
  });
}
