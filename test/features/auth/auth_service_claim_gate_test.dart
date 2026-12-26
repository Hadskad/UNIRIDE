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

  test('phone driver sign-up links SMS credential before registration', () {
    final authSource = File(
      'lib/features/auth/auth_service.dart',
    ).readAsStringSync();
    final roleSource = File(
      'lib/features/auth/role_selection_screen.dart',
    ).readAsStringSync();

    final beginSignupIndex = authSource.indexOf(
      'Future<DriverSignupStartResult> beginDriverPhoneSignup',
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
  });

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

  test('completed User signup restores the password session in place', () {
    final source = File(
      'lib/features/auth/auth_service.dart',
    ).readAsStringSync();
    final start = source.indexOf('Future<void> linkAndCompleteUserSignup');
    final end = source.indexOf(
      'Future<void> completeUserPhoneRegistration',
      start,
    );
    final method = source.substring(start, end);

    final completeIndex = method.indexOf(
      'await completeUserPhoneRegistration(',
    );
    final restoreIndex = method.indexOf('await _restoreUserPasswordSession(');
    final signInIndex = method.indexOf('await _signInToCompletedUserAccount(');
    final readyIndex = method.indexOf('await _awaitCompletedAccountReady(');
    final clearIndex = method.indexOf('await clearUserSignupDraft(');

    expect(completeIndex, greaterThanOrEqualTo(0));
    expect(restoreIndex, greaterThanOrEqualTo(0));
    expect(completeIndex, greaterThan(restoreIndex));
    expect(signInIndex, greaterThan(completeIndex));
    expect(readyIndex, greaterThan(signInIndex));
    expect(clearIndex, greaterThan(readyIndex));
    expect(method, isNot(contains('await signOut();')));
  });

  test('public auth entry defaults to email and preserves the phone route', () {
    final loginSource = File(
      'lib/features/auth/login_screen.dart',
    ).readAsStringSync();
    final selectorSource = File(
      'lib/features/auth/phone_role_selection_screen.dart',
    ).readAsStringSync();

    expect(loginSource, contains('PhoneRoleSelectionScreen('));
    expect(loginSource, contains('EmailPasswordAuthScreen('));
    expect(loginSource, contains('Create account with email'));
    expect(loginSource, isNot(contains('signInWithGoogle')));
    expect(selectorSource, isNot(contains('SingleChildScrollView')));
  });

  test('completed User sign-in fails closed on identity or provider drift', () {
    final source = File(
      'lib/features/auth/auth_service.dart',
    ).readAsStringSync();
    final start = source.indexOf('Future<User> _signInToCompletedAliasAccount');
    final end = source.indexOf(
      'Future<User> _restoreDriverPasswordSession',
      start,
    );
    final method = source.substring(start, end);

    expect(method, contains('_auth.signInWithEmailAndPassword('));
    expect(method, contains('signedInUser.uid != expectedUid'));
    expect(method, contains('await _auth.signOut();'));
    expect(
      method,
      contains('tokenResult.signInProvider != EmailAuthProvider.PROVIDER_ID'),
    );
  });

  test('User password-session restoration verifies provider and UID', () {
    final source = File(
      'lib/features/auth/auth_service.dart',
    ).readAsStringSync();
    final start = source.indexOf('Future<User> _restoreAliasPasswordSession');
    final end = source.indexOf(
      'Future<User> _signInToCompletedAliasAccount',
      start,
    );
    final method = source.substring(start, end);

    expect(method, contains('user.uid != expectedUid'));
    expect(method, contains('EmailAuthProvider.credential('));
    expect(method, contains('reauthenticateWithCredential(credential)'));
    expect(method, contains('reauthenticatedUser.uid != expectedUid'));
    expect(
      method,
      contains('tokenResult.signInProvider != EmailAuthProvider.PROVIDER_ID'),
    );
  });

  test('completed Driver signup restores and signs in with password', () {
    final source = File(
      'lib/features/auth/auth_service.dart',
    ).readAsStringSync();
    final start = source.indexOf('Future<void> linkAndCompleteDriverSignup');
    final end = source.indexOf(
      'Future<void> prepareDriverPasswordRecovery',
      start,
    );
    final method = source.substring(start, end);

    final restoreIndex = method.indexOf('await _restoreDriverPasswordSession(');
    final completeIndex = method.indexOf('await completeDriverRegistration(');
    final signInIndex = method.indexOf(
      'await _signInToCompletedDriverAccount(',
    );
    final readyIndex = method.indexOf('await _awaitCompletedAccountReady(');
    final clearIndex = method.indexOf('await clearDriverSignupDraft(');

    expect(restoreIndex, greaterThanOrEqualTo(0));
    expect(completeIndex, greaterThan(restoreIndex));
    expect(signInIndex, greaterThan(completeIndex));
    expect(readyIndex, greaterThan(signInIndex));
    expect(clearIndex, greaterThan(readyIndex));
    expect(method, isNot(contains('await signOut();')));
  });

  test('Driver recovery requires a transient password', () {
    final service = File(
      'lib/features/auth/auth_service.dart',
    ).readAsStringSync();
    final recovery = File(
      'lib/features/auth/driver_phone_setup_recovery_screen.dart',
    ).readAsStringSync();
    final verification = File(
      'lib/features/auth/driver_phone_verification_screen.dart',
    ).readAsStringSync();

    expect(
      service,
      contains('Future<DriverSignupSession?> prepareDriverPhoneSignupRecovery'),
    );
    expect(service, contains('required String password,'));
    expect(recovery, contains("labelText: 'Password'"));
    expect(recovery, contains('password: _password.text'));
    expect(verification, contains('password: widget.signupPassword'));
  });

  test('Driver signup exits only after complete password sign-in', () {
    final entry = File(
      'lib/features/auth/driver_phone_auth_screen.dart',
    ).readAsStringSync();
    final verification = File(
      'lib/features/auth/driver_phone_verification_screen.dart',
    ).readAsStringSync();

    expect(entry, contains('if (mounted && completed == true)'));
    expect(entry, isNot(contains('widget.authService.currentUser != null')));
    expect(
      entry,
      isNot(contains('widget.authService.isAliasPasswordDriver()')),
    );
    expect(
      verification,
      isNot(
        contains('if (_isSignup && widget.authService.hasLinkedDriverPhone'),
      ),
    );
  });

  test(
    'phone signup resumes only an exact pending alias and never navigates on an arbitrary error',
    () {
      final service = File(
        'lib/features/auth/auth_service.dart',
      ).readAsStringSync();
      final driverEntry = File(
        'lib/features/auth/driver_phone_auth_screen.dart',
      ).readAsStringSync();
      final userEntry = File(
        'lib/features/auth/user_phone_auth_screen.dart',
      ).readAsStringSync();

      expect(service, contains("error.code != 'email-already-in-use'"));
      expect(service, contains('_requireMatchingDriverSignupAccount('));
      expect(service, contains('_requireMatchingUserSignupAccount('));
      expect(service, contains('savedDraft.phone.trim() != phone.trim()'));
      expect(service, contains('rejectCompletedAccount: true'));
      expect(
        service,
        contains('This Driver account is already complete. Sign in instead.'),
      );
      expect(
        service,
        contains('This User account is already complete. Sign in instead.'),
      );
      expect(
        driverEntry,
        isNot(contains('widget.authService.isAliasPasswordDriver()')),
      );
      expect(
        userEntry,
        isNot(contains('widget.authService.isAliasPasswordUser()')),
      );
      expect(
        driverEntry,
        contains('authErrorForDisplay(error, stackTrace: stackTrace)'),
      );
      expect(
        userEntry,
        contains('authErrorForDisplay(error, stackTrace: stackTrace)'),
      );
    },
  );

  test('auth shell gates profile reads on token readiness and can retry', () {
    final service = File(
      'lib/features/auth/auth_service.dart',
    ).readAsStringSync();
    final shell = File('lib/app/uniride_shell.dart').readAsStringSync();

    expect(service, contains('_auth.idTokenChanges()'));
    expect(service, contains('canReadAppData:'));
    expect(shell, contains('sessionStateChanges()'));
    expect(shell, contains("message: 'Finishing secure sign-in'"));
    expect(shell, contains('widget.authService.watchUserProfileState('));
    expect(shell, contains('unawaited(_retryProfile())'));
    expect(shell, isNot(contains('onRetry: null')));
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
