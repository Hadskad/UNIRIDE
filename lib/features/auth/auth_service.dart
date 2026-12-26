import 'dart:async';

import 'package:cloud_firestore/cloud_firestore.dart';
import 'package:cloud_functions/cloud_functions.dart';
import 'package:firebase_auth/firebase_auth.dart';
import 'package:flutter/foundation.dart';
import 'package:google_sign_in/google_sign_in.dart';
import 'package:package_info_plus/package_info_plus.dart';

import '../../services/local_storage.dart';

enum AppRole { student, rider }

class AuthCancelled implements Exception {
  const AuthCancelled();
}

class AppSessionState {
  const AppSessionState({
    required this.user,
    required this.signInProvider,
    required this.canReadAppData,
    this.error,
  });

  const AppSessionState.signedOut()
    : user = null,
      signInProvider = null,
      canReadAppData = false,
      error = null;

  final User? user;
  final String? signInProvider;
  final bool canReadAppData;
  final Object? error;
}

enum UserProfileStatus { loading, missing, incomplete, complete, error }

@visibleForTesting
bool verifiedPhoneIdentityMatches({
  required String expectedUid,
  required String? actualUid,
  required String expectedPhone,
  required String? tokenPhone,
}) {
  return actualUid == expectedUid && tokenPhone?.trim() == expectedPhone.trim();
}

class ClaimsSyncState {
  const ClaimsSyncState({
    required this.state,
    required this.errorMessage,
    required this.updatedAt,
  });

  final String? state;
  final String? errorMessage;
  final DateTime? updatedAt;

  bool get isSynced => state == 'synced';
  bool get isPending => state == 'profile_saved_claims_pending';
  bool get isFailed => state == 'failed';

  static ClaimsSyncState? tryFromFirestore(Object? value) {
    if (value is! Map) return null;
    final updatedAt = switch (value['updatedAt']) {
      Timestamp t => t.toDate(),
      _ => null,
    };

    final rawState = value['state'];
    final rawErrorMessage = value['errorMessage'];
    final state = rawState is String ? rawState.trim() : null;
    final errorMessage = rawErrorMessage is String
        ? rawErrorMessage.trim()
        : null;
    return ClaimsSyncState(
      state: state == null || state.isEmpty ? null : state,
      errorMessage: errorMessage == null || errorMessage.isEmpty
          ? null
          : errorMessage,
      updatedAt: updatedAt,
    );
  }
}

class UserProfileState {
  const UserProfileState({
    required this.status,
    required this.doc,
    required this.claimsSync,
    required this.isFromCache,
    required this.error,
  });

  const UserProfileState.loading({bool isFromCache = false})
    : this(
        status: UserProfileStatus.loading,
        doc: null,
        claimsSync: null,
        isFromCache: isFromCache,
        error: null,
      );

  const UserProfileState.error(Object error)
    : this(
        status: UserProfileStatus.error,
        doc: null,
        claimsSync: null,
        isFromCache: false,
        error: error,
      );

  final UserProfileStatus status;
  final UserDoc? doc;
  final ClaimsSyncState? claimsSync;
  final bool isFromCache;
  final Object? error;

  bool get isComplete => status == UserProfileStatus.complete && doc != null;

  static UserProfileState fromSnapshot({
    required String uid,
    required DocumentSnapshot<Map<String, dynamic>> snapshot,
  }) {
    return fromFirestoreData(
      uid: uid,
      exists: snapshot.exists,
      data: snapshot.data(),
      isFromCache: snapshot.metadata.isFromCache,
    );
  }

  static UserProfileState fromFirestoreData({
    required String uid,
    required bool exists,
    required Map<String, dynamic>? data,
    required bool isFromCache,
  }) {
    if (!exists || data == null) {
      if (isFromCache) {
        return const UserProfileState.loading(isFromCache: true);
      }

      return const UserProfileState(
        status: UserProfileStatus.missing,
        doc: null,
        claimsSync: null,
        isFromCache: false,
        error: null,
      );
    }

    final doc = UserDoc.tryFromFirestore(uid: uid, data: data);
    final claimsSync = ClaimsSyncState.tryFromFirestore(data['claimsSync']);
    if (doc == null || !doc.isComplete) {
      if (isFromCache) {
        return const UserProfileState.loading(isFromCache: true);
      }

      return UserProfileState(
        status: UserProfileStatus.incomplete,
        doc: doc,
        claimsSync: claimsSync,
        isFromCache: false,
        error: null,
      );
    }

    return UserProfileState(
      status: UserProfileStatus.complete,
      doc: doc,
      claimsSync: claimsSync,
      isFromCache: isFromCache,
      error: null,
    );
  }
}

class UserDoc {
  const UserDoc({
    required this.uid,
    required this.name,
    required this.phone,
    required this.role,
    required this.createdAt,
    required this.plateNumber,
  });

  final String uid;
  final String name;
  final String phone;
  final AppRole role;
  final DateTime? createdAt;
  final String? plateNumber;

  bool get isComplete {
    if (name.trim().isEmpty || phone.trim().isEmpty) return false;
    if (role != AppRole.rider) return true;
    return plateNumber?.trim().isNotEmpty ?? false;
  }

  static UserDoc? tryFromFirestore({
    required String uid,
    required Map<String, dynamic>? data,
  }) {
    if (data == null) return null;

    final name = (data['name'] ?? '').toString();
    final phone = (data['phone'] ?? '').toString();
    final roleRaw = (data['role'] ?? '').toString();
    final role = switch (roleRaw) {
      'student' => AppRole.student,
      'rider' => AppRole.rider,
      _ => null,
    };
    if (role == null) return null;

    final createdAt = switch (data['createdAt']) {
      Timestamp t => t.toDate(),
      _ => null,
    };

    final rawPlateNumber = data['plateNumber'];
    final plateNumber = rawPlateNumber is String ? rawPlateNumber.trim() : null;

    return UserDoc(
      uid: uid,
      name: name,
      phone: phone,
      role: role,
      createdAt: createdAt,
      plateNumber: plateNumber == null || plateNumber.isEmpty
          ? null
          : plateNumber,
    );
  }
}

class DriverPhoneAuthPreparation {
  const DriverPhoneAuthPreparation({
    required this.internalAlias,
    required this.aliasVersion,
    this.signupAttemptId,
    this.signupAttemptToken,
  });

  final String internalAlias;
  final int aliasVersion;
  final String? signupAttemptId;
  final String? signupAttemptToken;
}

class DriverSignupDraft {
  const DriverSignupDraft({
    required this.name,
    required this.phone,
    required this.plateNumber,
  });

  final String name;
  final String phone;
  final String plateNumber;

  Map<String, dynamic> toJson() => {
    'name': name,
    'phone': phone,
    'plateNumber': plateNumber,
  };

  static DriverSignupDraft? fromJson(Map<String, dynamic>? value) {
    if (value == null) return null;
    final name = (value['name'] ?? '').toString().trim();
    final phone = (value['phone'] ?? '').toString().trim();
    final plate = (value['plateNumber'] ?? '').toString().trim();
    if (name.isEmpty || phone.isEmpty || plate.isEmpty) return null;
    return DriverSignupDraft(name: name, phone: phone, plateNumber: plate);
  }
}

class DriverSignupSession {
  const DriverSignupSession({
    required this.uid,
    required this.draft,
    required this.signupAttemptId,
    required this.signupAttemptToken,
  });

  final String uid;
  final DriverSignupDraft draft;
  final String signupAttemptId;
  final String signupAttemptToken;
}

class DriverSignupStartResult {
  const DriverSignupStartResult._({this.session});

  const DriverSignupStartResult.verificationRequired(
    DriverSignupSession session,
  ) : this._(session: session);

  const DriverSignupStartResult.resumed() : this._();

  final DriverSignupSession? session;
  bool get resumedWithoutVerification => session == null;
}

class UserPhoneAuthPreparation {
  const UserPhoneAuthPreparation({
    required this.internalAlias,
    required this.aliasVersion,
    this.signupAttemptId,
    this.signupAttemptToken,
  });

  final String internalAlias;
  final int aliasVersion;
  final String? signupAttemptId;
  final String? signupAttemptToken;
}

class UserSignupDraft {
  const UserSignupDraft({required this.name, required this.phone});

  final String name;
  final String phone;

  Map<String, dynamic> toJson() => {'name': name, 'phone': phone};

  static UserSignupDraft? fromJson(Map<String, dynamic>? value) {
    if (value == null) return null;
    final name = (value['name'] ?? '').toString().trim();
    final phone = (value['phone'] ?? '').toString().trim();
    if (name.isEmpty || phone.isEmpty) return null;
    return UserSignupDraft(name: name, phone: phone);
  }
}

class UserSignupSession {
  const UserSignupSession({
    required this.uid,
    required this.draft,
    required this.signupAttemptId,
    required this.signupAttemptToken,
  });

  final String uid;
  final UserSignupDraft draft;
  final String signupAttemptId;
  final String signupAttemptToken;
}

class UserSignupStartResult {
  const UserSignupStartResult._({this.session});

  const UserSignupStartResult.verificationRequired(UserSignupSession session)
    : this._(session: session);

  const UserSignupStartResult.resumed() : this._();

  final UserSignupSession? session;
  bool get resumedWithoutVerification => session == null;
}

class _DriverPasswordRecoveryMarker {
  const _DriverPasswordRecoveryMarker({required this.phone, required this.uid});

  final String phone;
  final String? uid;

  Map<String, dynamic> toJson() => {
    'schemaVersion': 1,
    'phone': phone,
    if (uid != null) 'uid': uid,
  };

  static _DriverPasswordRecoveryMarker? fromJson(Map<String, dynamic>? value) {
    if (value == null || value['schemaVersion'] != 1) return null;
    final phone = (value['phone'] ?? '').toString().trim();
    final rawUid = (value['uid'] ?? '').toString().trim();
    if (phone.isEmpty) return null;
    return _DriverPasswordRecoveryMarker(
      phone: phone,
      uid: rawUid.isEmpty ? null : rawUid,
    );
  }
}

class _UserPasswordRecoveryMarker {
  const _UserPasswordRecoveryMarker({required this.phone, required this.uid});

  final String phone;
  final String? uid;

  Map<String, dynamic> toJson() => {
    'schemaVersion': 1,
    'phone': phone,
    if (uid != null) 'uid': uid,
  };

  static _UserPasswordRecoveryMarker? fromJson(Map<String, dynamic>? value) {
    if (value == null || value['schemaVersion'] != 1) return null;
    final phone = (value['phone'] ?? '').toString().trim();
    final rawUid = (value['uid'] ?? '').toString().trim();
    if (phone.isEmpty) return null;
    return _UserPasswordRecoveryMarker(
      phone: phone,
      uid: rawUid.isEmpty ? null : rawUid,
    );
  }
}

class AuthService {
  AuthService({
    required FirebaseAuth auth,
    required FirebaseFirestore firestore,
    LocalStorage? storage,
    FirebaseFunctions? functions,
  }) : _auth = auth,
       _firestore = firestore,
       _storage = storage,
       _functions = functions ?? FirebaseFunctions.instance,
       _googleSignIn = GoogleSignIn.instance;

  final FirebaseAuth _auth;
  final FirebaseFirestore _firestore;
  final LocalStorage? _storage;
  final FirebaseFunctions _functions;
  final GoogleSignIn _googleSignIn;
  Future<void> Function()? _beforeSignOut;
  _DriverPasswordRecoveryMarker? _volatileDriverPasswordRecovery;
  _UserPasswordRecoveryMarker? _volatileUserPasswordRecovery;

  static Future<void>? _googleInitFuture;

  User? get currentUser => _auth.currentUser;

  void setBeforeSignOut(Future<void> Function()? callback) {
    _beforeSignOut = callback;
  }

  Future<void> _ensureGoogleInitialized() {
    final existing = _googleInitFuture;
    if (existing != null) return existing;

    final initFuture = _googleSignIn.initialize();
    _googleInitFuture = initFuture;
    return initFuture;
  }

  Stream<User?> authStateChanges() => _auth.authStateChanges();

  Stream<AppSessionState> sessionStateChanges() async* {
    await for (final user in _auth.idTokenChanges()) {
      if (user == null) {
        yield const AppSessionState.signedOut();
        continue;
      }
      try {
        final tokenResult = await user.getIdTokenResult();
        final provider = tokenResult.signInProvider;
        final requiresPassword = isInternalPhoneAliasEmail(user.email);
        yield AppSessionState(
          user: user,
          signInProvider: provider,
          canReadAppData:
              !requiresPassword || provider == EmailAuthProvider.PROVIDER_ID,
        );
      } catch (error) {
        yield AppSessionState(
          user: user,
          signInProvider: null,
          canReadAppData: false,
          error: error,
        );
      }
    }
  }

  Stream<UserProfileState> watchUserProfileState(String uid) async* {
    yield const UserProfileState.loading();
    try {
      await for (final snapshot
          in _firestore
              .collection('users')
              .doc(uid)
              .snapshots(includeMetadataChanges: true)) {
        yield UserProfileState.fromSnapshot(uid: uid, snapshot: snapshot);
      }
    } catch (error) {
      final diagnostic = error is FirebaseException
          ? '${error.plugin}/${error.code}'
          : error.runtimeType.toString();
      debugPrint('[Auth] profile listener failed: $diagnostic');
      yield UserProfileState.error(error);
    }
  }

  Stream<UserDoc?> watchUserDoc(String uid) {
    return watchUserProfileState(uid).map((state) => state.doc);
  }

  Future<UserDoc?> fetchUserDoc(String uid) async {
    final doc = await _firestore.collection('users').doc(uid).get();
    return UserDoc.tryFromFirestore(uid: uid, data: doc.data());
  }

  Future<void> signInWithGoogle() async {
    if (kIsWeb) {
      await _auth.signInWithPopup(GoogleAuthProvider());
      return;
    }

    await _ensureGoogleInitialized();

    try {
      final googleUser = await _googleSignIn.authenticate();
      final idToken = googleUser.authentication.idToken;
      if (idToken == null || idToken.isEmpty) {
        throw StateError('Google sign-in failed: missing ID token.');
      }

      final credential = GoogleAuthProvider.credential(idToken: idToken);
      await _auth.signInWithCredential(credential);
    } on GoogleSignInException catch (e) {
      switch (e.code) {
        case GoogleSignInExceptionCode.canceled:
        case GoogleSignInExceptionCode.interrupted:
          throw const AuthCancelled();
        default:
          rethrow;
      }
    }
  }

  Future<void> signInWithEmailPassword({
    required String email,
    required String password,
  }) async {
    await _auth.signInWithEmailAndPassword(email: email, password: password);
  }

  Future<void> createUserWithEmailPassword({
    required String email,
    required String password,
  }) async {
    final status = await _functions.httpsCallable('emailSignupStatus').call<Map<String, dynamic>>();
    if (status.data['enabled'] != true) {
      throw StateError('Email signup is temporarily unavailable. Please try again later.');
    }
    await _auth.createUserWithEmailAndPassword(
      email: email,
      password: password,
    );
  }

  Future<void> sendPasswordResetEmail(String email) async {
    await _auth.sendPasswordResetEmail(email: email);
  }

  static final RegExp _driverAliasPattern = RegExp(
    r'^driver-v\d+-[a-z0-9_-]+@.+\.firebaseapp\.com$',
    caseSensitive: false,
  );
  static final RegExp _userAliasPattern = RegExp(
    r'^student-v\d+-[a-z0-9_-]+@.+\.firebaseapp\.com$',
    caseSensitive: false,
  );

  static bool isDriverAliasEmail(String? value) {
    final email = value?.trim() ?? '';
    return email.isNotEmpty && _driverAliasPattern.hasMatch(email);
  }

  static bool isUserAliasEmail(String? value) {
    final email = value?.trim() ?? '';
    return email.isNotEmpty && _userAliasPattern.hasMatch(email);
  }

  static bool isInternalPhoneAliasEmail(String? value) =>
      isDriverAliasEmail(value) || isUserAliasEmail(value);

  bool isAliasPasswordDriver([User? user]) {
    final candidate = user ?? _auth.currentUser;
    final email = candidate?.email?.trim() ?? '';
    return isDriverAliasEmail(email) &&
        candidate!.providerData.any(
          (provider) => provider.providerId == 'password',
        );
  }

  bool isPhonePasswordDriver([User? user]) => isAliasPasswordDriver(user);

  bool isAliasPasswordUser([User? user]) {
    final candidate = user ?? _auth.currentUser;
    final email = candidate?.email?.trim() ?? '';
    return isUserAliasEmail(email) &&
        candidate!.providerData.any(
          (provider) => provider.providerId == 'password',
        );
  }

  bool isPhonePasswordUser([User? user]) => isAliasPasswordUser(user);

  Future<User> _restoreAliasPasswordSession({
    required String expectedUid,
    required String password,
    required String accountLabel,
    required bool Function(String?) isExpectedAlias,
    required bool Function(User) isExpectedPasswordAccount,
  }) async {
    final user = _auth.currentUser;
    final email = user?.email?.trim();
    if (user == null ||
        user.uid != expectedUid ||
        email == null ||
        !isExpectedAlias(email) ||
        !isExpectedPasswordAccount(user)) {
      throw StateError('The $accountLabel signup session is no longer active.');
    }

    final credential = EmailAuthProvider.credential(
      email: email,
      password: password,
    );
    final result = await user.reauthenticateWithCredential(credential);
    final reauthenticatedUser = result.user ?? _auth.currentUser;
    if (reauthenticatedUser == null ||
        reauthenticatedUser.uid != expectedUid ||
        !isExpectedPasswordAccount(reauthenticatedUser)) {
      throw StateError('Unable to restore the $accountLabel password session.');
    }

    final tokenResult = await reauthenticatedUser.getIdTokenResult(true);
    if (tokenResult.signInProvider != EmailAuthProvider.PROVIDER_ID) {
      throw StateError('Unable to restore the $accountLabel password session.');
    }
    return reauthenticatedUser;
  }

  Future<User> _signInToCompletedAliasAccount({
    required String expectedUid,
    required String password,
    required String accountLabel,
    required bool Function(String?) isExpectedAlias,
    required bool Function(User) isExpectedPasswordAccount,
  }) async {
    final email = _auth.currentUser?.email?.trim();
    if (email == null || !isExpectedAlias(email)) {
      throw StateError('The $accountLabel signup session is no longer active.');
    }

    final result = await _auth.signInWithEmailAndPassword(
      email: email,
      password: password,
    );
    final signedInUser = result.user;
    if (signedInUser == null ||
        signedInUser.uid != expectedUid ||
        !isExpectedPasswordAccount(signedInUser)) {
      await _auth.signOut();
      throw StateError(
        'Unable to sign in to the completed $accountLabel account.',
      );
    }

    final tokenResult = await signedInUser.getIdTokenResult(true);
    if (tokenResult.signInProvider != EmailAuthProvider.PROVIDER_ID) {
      await _auth.signOut();
      throw StateError(
        'Unable to sign in to the completed $accountLabel account.',
      );
    }
    return signedInUser;
  }

  Future<User> _restoreDriverPasswordSession({
    required String expectedUid,
    required String password,
  }) => _restoreAliasPasswordSession(
    expectedUid: expectedUid,
    password: password,
    accountLabel: 'Driver',
    isExpectedAlias: isDriverAliasEmail,
    isExpectedPasswordAccount: (user) => isAliasPasswordDriver(user),
  );

  Future<User> _signInToCompletedDriverAccount({
    required String expectedUid,
    required String password,
  }) => _signInToCompletedAliasAccount(
    expectedUid: expectedUid,
    password: password,
    accountLabel: 'Driver',
    isExpectedAlias: isDriverAliasEmail,
    isExpectedPasswordAccount: (user) => isAliasPasswordDriver(user),
  );

  Future<User> _restoreUserPasswordSession({
    required String expectedUid,
    required String password,
  }) => _restoreAliasPasswordSession(
    expectedUid: expectedUid,
    password: password,
    accountLabel: 'User',
    isExpectedAlias: isUserAliasEmail,
    isExpectedPasswordAccount: (user) => isAliasPasswordUser(user),
  );

  Future<User> _signInToCompletedUserAccount({
    required String expectedUid,
    required String password,
  }) => _signInToCompletedAliasAccount(
    expectedUid: expectedUid,
    password: password,
    accountLabel: 'User',
    isExpectedAlias: isUserAliasEmail,
    isExpectedPasswordAccount: (user) => isAliasPasswordUser(user),
  );

  Future<void> _awaitCompletedAccountReady({
    required String expectedUid,
    required AppRole expectedRole,
  }) async {
    Object? lastError;
    StackTrace? lastStackTrace;
    for (var attempt = 0; attempt < 4; attempt += 1) {
      try {
        final user = _auth.currentUser;
        if (user == null || user.uid != expectedUid) {
          throw StateError('The completed account session is unavailable.');
        }

        final tokenResult = await user.getIdTokenResult(true);
        if (tokenResult.signInProvider != EmailAuthProvider.PROVIDER_ID) {
          throw StateError('The completed account session is not ready.');
        }
        if (_appRoleFromClaimValue(tokenResult.claims?['app_role']) !=
            expectedRole) {
          throw StateError('The completed account role is still syncing.');
        }

        final snapshot = await _firestore
            .collection('users')
            .doc(expectedUid)
            .get(const GetOptions(source: Source.server));
        final profileState = UserProfileState.fromSnapshot(
          uid: expectedUid,
          snapshot: snapshot,
        );
        if (!profileState.isComplete ||
            profileState.doc?.role != expectedRole ||
            profileState.claimsSync?.isSynced != true) {
          throw StateError('The completed account profile is still syncing.');
        }
        return;
      } catch (error, stackTrace) {
        lastError = error;
        lastStackTrace = stackTrace;
        if (attempt < 3) {
          await Future<void>.delayed(
            Duration(milliseconds: 250 * (1 << attempt)),
          );
        }
      }
    }

    Error.throwWithStackTrace(
      lastError ?? StateError('The completed account is not ready.'),
      lastStackTrace ?? StackTrace.current,
    );
  }

  bool hasLinkedDriverPhone(String phone, [User? user]) {
    final candidate = user ?? _auth.currentUser;
    final normalizedPhone = phone.trim();
    return candidate != null &&
        candidate.phoneNumber == normalizedPhone &&
        candidate.providerData.any(
          (provider) =>
              provider.providerId == PhoneAuthProvider.PROVIDER_ID &&
              provider.uid == normalizedPhone,
        );
  }

  bool hasLinkedUserPhone(String phone, [User? user]) {
    final candidate = user ?? _auth.currentUser;
    final normalizedPhone = phone.trim();
    return candidate != null &&
        candidate.phoneNumber == normalizedPhone &&
        candidate.providerData.any(
          (provider) =>
              provider.providerId == PhoneAuthProvider.PROVIDER_ID &&
              provider.uid == normalizedPhone,
        );
  }

  Future<void> _linkAndValidateSignupPhone({
    required User user,
    required String expectedUid,
    required String expectedPhone,
    required PhoneAuthCredential? phoneCredential,
    required bool phoneAlreadyLinked,
    required String accountLabel,
    required Future<void> Function() cancelUnprovisionedSignup,
  }) async {
    var linkedUser = user;
    if (!phoneAlreadyLinked) {
      if (phoneCredential == null) {
        throw StateError(
          'Verify the $accountLabel phone number before continuing.',
        );
      }
      try {
        final linkResult = await user.linkWithCredential(phoneCredential);
        linkedUser = linkResult.user ?? user;
      } on FirebaseAuthException catch (error) {
        if (error.code == 'credential-already-in-use') {
          try {
            await cancelUnprovisionedSignup();
          } catch (_) {
            // The backend decides whether an unprovisioned account is safe to
            // cancel. Preserve it for recovery when cancellation is fenced.
          }
          rethrow;
        }
        if (error.code != 'provider-already-linked') rethrow;
      }
    }

    await linkedUser.reload();
    final currentUser = _auth.currentUser;
    if (currentUser == null || currentUser.uid != expectedUid) {
      throw StateError(
        'The verified phone does not match this $accountLabel account.',
      );
    }

    final tokenResult = await currentUser.getIdTokenResult(true);
    final tokenPhone = tokenResult.claims?['phone_number']?.toString();
    if (!verifiedPhoneIdentityMatches(
      expectedUid: expectedUid,
      actualUid: currentUser.uid,
      expectedPhone: expectedPhone,
      tokenPhone: tokenPhone,
    )) {
      throw StateError(
        'The verified phone does not match this $accountLabel account.',
      );
    }
  }

  Future<DriverPhoneAuthPreparation> prepareDriverPhoneAuth({
    required String phone,
    required bool signUp,
  }) async {
    final packageInfo = await PackageInfo.fromPlatform();
    final buildNumber = int.tryParse(packageInfo.buildNumber.trim()) ?? 0;
    final callable = _functions.httpsCallable('prepareDriverPhoneAuth');
    final result = await callable.call<Map<String, dynamic>>({
      'phone': phone.trim(),
      'mode': signUp ? 'sign_up' : 'sign_in',
      'appBuildNumber': buildNumber,
    });
    final data = result.data;
    final alias = (data['internalAlias'] ?? '').toString().trim();
    final aliasVersion = data['aliasVersion'];
    if (alias.isEmpty || aliasVersion is! int) {
      throw StateError(
        'Driver authentication service returned an invalid response.',
      );
    }
    return DriverPhoneAuthPreparation(
      internalAlias: alias,
      aliasVersion: aliasVersion,
      signupAttemptId: (data['signupAttemptId'] as String?)?.trim(),
      signupAttemptToken: (data['signupAttemptToken'] as String?)?.trim(),
    );
  }

  Future<void> signInDriverWithPhone({
    required String phone,
    required String password,
  }) async {
    final prepared = await prepareDriverPhoneAuth(phone: phone, signUp: false);
    await _auth.signInWithEmailAndPassword(
      email: prepared.internalAlias,
      password: password,
    );
    try {
      await clearPendingDriverPasswordRecovery();
    } catch (_) {
      await _auth.signOut();
      rethrow;
    }
  }

  Future<DriverSignupStartResult> beginDriverPhoneSignup({
    required String name,
    required String phone,
    required String plateNumber,
    required String password,
  }) async {
    if (kIsWeb ||
        (defaultTargetPlatform != TargetPlatform.android &&
            defaultTargetPlatform != TargetPlatform.iOS)) {
      throw UnsupportedError(
        'Driver phone verification is available only on Android and iOS.',
      );
    }
    final draft = DriverSignupDraft(
      name: name,
      phone: phone,
      plateNumber: plateNumber,
    );
    await savePendingDriverSignupDraft(draft);
    final prepared = await prepareDriverPhoneAuth(phone: phone, signUp: true);
    final attemptId = prepared.signupAttemptId;
    final attemptToken = prepared.signupAttemptToken;
    if (attemptId == null || attemptToken == null) {
      throw StateError('Driver signup service returned an invalid response.');
    }
    final activeUser = _auth.currentUser;
    if (activeUser != null) {
      _requireMatchingDriverSignupAccount(
        user: activeUser,
        expectedAlias: prepared.internalAlias,
        phone: phone,
      );
      return _resumeDriverSignupFromEntry(draft: draft, password: password);
    }

    try {
      final credential = await _auth.createUserWithEmailAndPassword(
        email: prepared.internalAlias,
        password: password,
      );
      final uid = credential.user?.uid;
      if (uid == null) throw StateError('Driver account was not created.');
      await saveDriverSignupDraft(uid, draft);
      await clearPendingDriverSignupDraft();
      return DriverSignupStartResult.verificationRequired(
        DriverSignupSession(
          uid: uid,
          draft: draft,
          signupAttemptId: attemptId,
          signupAttemptToken: attemptToken,
        ),
      );
    } on FirebaseAuthException catch (error) {
      if (error.code != 'email-already-in-use') rethrow;
      final credential = await _auth.signInWithEmailAndPassword(
        email: prepared.internalAlias,
        password: password,
      );
      final user = credential.user;
      if (user == null) {
        throw StateError('The existing Driver account could not be opened.');
      }
      _requireMatchingDriverSignupAccount(
        user: user,
        expectedAlias: prepared.internalAlias,
        phone: phone,
      );
      return _resumeDriverSignupFromEntry(draft: draft, password: password);
    }
  }

  void _requireMatchingDriverSignupAccount({
    required User user,
    required String expectedAlias,
    required String phone,
  }) {
    if (!isAliasPasswordDriver(user) ||
        user.email?.trim().toLowerCase() !=
            expectedAlias.trim().toLowerCase()) {
      throw StateError(
        'A different account is already signed in. Sign out before creating this Driver account.',
      );
    }
    final savedDraft = readDriverSignupDraft(user.uid);
    if (savedDraft != null && savedDraft.phone.trim() != phone.trim()) {
      throw StateError(
        'This Driver account does not match the pending phone signup. Sign out and use the correct phone number.',
      );
    }
  }

  Future<DriverSignupStartResult> _resumeDriverSignupFromEntry({
    required DriverSignupDraft draft,
    required String password,
  }) async {
    final session = await prepareDriverPhoneSignupRecovery(
      name: draft.name,
      phone: draft.phone,
      plateNumber: draft.plateNumber,
      password: password,
      rejectCompletedAccount: true,
    );
    await clearPendingDriverSignupDraft();
    return session == null
        ? const DriverSignupStartResult.resumed()
        : DriverSignupStartResult.verificationRequired(session);
  }

  Future<DriverSignupSession?> prepareDriverPhoneSignupRecovery({
    required String name,
    required String phone,
    required String plateNumber,
    required String password,
    bool rejectCompletedAccount = false,
  }) async {
    final user = _auth.currentUser;
    if (user == null || !isAliasPasswordDriver(user)) {
      throw StateError('A phone-based Driver account is required.');
    }
    await _restoreDriverPasswordSession(
      expectedUid: user.uid,
      password: password,
    );
    await saveDriverSignupDraft(
      user.uid,
      DriverSignupDraft(name: name, phone: phone, plateNumber: plateNumber),
    );
    final callable = _functions.httpsCallable('resumeDriverPhoneSignup');
    final result = await callable.call<Map<String, dynamic>>({
      'phone': phone.trim(),
    });
    if (result.data['alreadyProvisioned'] == true) {
      if (rejectCompletedAccount) {
        await clearDriverSignupDraft(user.uid);
        await clearPendingDriverSignupDraft();
        await _auth.signOut();
        throw StateError(
          'This Driver account is already complete. Sign in instead.',
        );
      }
      await ensureClaimRole(AppRole.rider, syncClaimsIfNeeded: true);
      await _signInToCompletedDriverAccount(
        expectedUid: user.uid,
        password: password,
      );
      await _awaitCompletedAccountReady(
        expectedUid: user.uid,
        expectedRole: AppRole.rider,
      );
      await clearDriverSignupDraft(user.uid);
      return null;
    }
    if (result.data['registrationRetryRequired'] == true) {
      await completeDriverRegistration(
        name: name,
        phone: phone,
        plateNumber: plateNumber,
      );
      await _signInToCompletedDriverAccount(
        expectedUid: user.uid,
        password: password,
      );
      await _awaitCompletedAccountReady(
        expectedUid: user.uid,
        expectedRole: AppRole.rider,
      );
      await clearDriverSignupDraft(user.uid);
      return null;
    }
    final attemptId = (result.data['signupAttemptId'] ?? '').toString().trim();
    final attemptToken = (result.data['signupAttemptToken'] ?? '')
        .toString()
        .trim();
    if (attemptId.isEmpty || attemptToken.isEmpty) {
      throw StateError('Driver signup service returned an invalid response.');
    }
    return DriverSignupSession(
      uid: user.uid,
      draft: DriverSignupDraft(
        name: name,
        phone: phone,
        plateNumber: plateNumber,
      ),
      signupAttemptId: attemptId,
      signupAttemptToken: attemptToken,
    );
  }

  Future<void> verifyDriverPhoneNumber({
    required String phone,
    int? forceResendingToken,
    Duration timeout = const Duration(seconds: 60),
    required PhoneVerificationCompleted verificationCompleted,
    required PhoneVerificationFailed verificationFailed,
    required PhoneCodeSent codeSent,
    required PhoneCodeAutoRetrievalTimeout codeAutoRetrievalTimeout,
  }) async {
    if (kIsWeb ||
        (defaultTargetPlatform != TargetPlatform.android &&
            defaultTargetPlatform != TargetPlatform.iOS)) {
      throw UnsupportedError(
        'Driver phone verification is available only on Android and iOS.',
      );
    }
    await _auth.verifyPhoneNumber(
      phoneNumber: phone.trim(),
      timeout: timeout,
      forceResendingToken: forceResendingToken,
      verificationCompleted: verificationCompleted,
      verificationFailed: verificationFailed,
      codeSent: codeSent,
      codeAutoRetrievalTimeout: codeAutoRetrievalTimeout,
    );
  }

  PhoneAuthCredential driverPhoneCredential({
    required String verificationId,
    required String smsCode,
  }) {
    return PhoneAuthProvider.credential(
      verificationId: verificationId,
      smsCode: smsCode,
    );
  }

  Future<void> linkAndCompleteDriverSignup({
    required DriverSignupSession session,
    required String password,
    PhoneAuthCredential? phoneCredential,
  }) async {
    var user = _auth.currentUser;
    if (user == null ||
        user.uid != session.uid ||
        !isAliasPasswordDriver(user)) {
      throw StateError('The Driver signup session is no longer active.');
    }
    await _linkAndValidateSignupPhone(
      user: user,
      expectedUid: session.uid,
      expectedPhone: session.draft.phone,
      phoneCredential: phoneCredential,
      phoneAlreadyLinked: hasLinkedDriverPhone(session.draft.phone, user),
      accountLabel: 'Driver',
      cancelUnprovisionedSignup: cancelUnprovisionedDriverSignup,
    );
    await _restoreDriverPasswordSession(
      expectedUid: session.uid,
      password: password,
    );
    await completeDriverRegistration(
      name: session.draft.name,
      phone: session.draft.phone,
      plateNumber: session.draft.plateNumber,
      signupAttemptId: session.signupAttemptId,
      signupAttemptToken: session.signupAttemptToken,
    );
    await _signInToCompletedDriverAccount(
      expectedUid: session.uid,
      password: password,
    );
    await _awaitCompletedAccountReady(
      expectedUid: session.uid,
      expectedRole: AppRole.rider,
    );
    await clearDriverSignupDraft(session.uid);
    await clearPendingDriverSignupDraft();
  }

  Future<void> prepareDriverPasswordRecovery(String phone) async {
    final normalizedPhone = phone.trim();
    final callable = _functions.httpsCallable('prepareDriverPasswordRecovery');
    final result = await callable.call<Map<String, dynamic>>({
      'phone': normalizedPhone,
    });
    if (result.data['eligible'] != true) {
      throw StateError('SMS password recovery is unavailable.');
    }
    await _savePendingDriverPasswordRecovery(
      _DriverPasswordRecoveryMarker(phone: normalizedPhone, uid: null),
    );
  }

  Future<void> signInForDriverPasswordRecovery({
    required String phone,
    required PhoneAuthCredential phoneCredential,
  }) async {
    final normalizedPhone = phone.trim();
    User? signedInUser;
    var recoveryReady = false;
    try {
      final credential = await _auth.signInWithCredential(phoneCredential);
      signedInUser = credential.user;
      final user = signedInUser;
      if (user == null ||
          !isAliasPasswordDriver(user) ||
          !hasLinkedDriverPhone(normalizedPhone, user)) {
        final isPhoneOnlyUser =
            user != null &&
            user.providerData.length == 1 &&
            user.providerData.single.providerId ==
                PhoneAuthProvider.PROVIDER_ID;
        if (isPhoneOnlyUser) {
          try {
            await user.delete();
          } catch (_) {
            // A failed cleanup must not hide the recovery rejection. The
            // session is still signed out in the finally block below.
          }
        }
        throw StateError(
          'SMS password recovery is unavailable for this account.',
        );
      }

      await _savePendingDriverPasswordRecovery(
        _DriverPasswordRecoveryMarker(phone: normalizedPhone, uid: user.uid),
      );
      recoveryReady = true;
    } finally {
      if (!recoveryReady) {
        try {
          await _auth.signOut();
        } catch (_) {
          // Preserve the original verification or profile-validation error.
        }
      }
    }
  }

  Future<void> completeDriverPasswordRecovery(String newPassword) async {
    final user = _auth.currentUser;
    final recoveryPhone = user == null
        ? null
        : pendingDriverPasswordRecoveryPhone(user);
    if (user == null || recoveryPhone == null) {
      await _rejectDriverPasswordRecovery();
      throw StateError('The password recovery session has expired.');
    }

    final tokenResult = await user.getIdTokenResult(true);
    if (tokenResult.signInProvider != PhoneAuthProvider.PROVIDER_ID) {
      await _rejectDriverPasswordRecovery();
      throw StateError('The password recovery session has expired.');
    }

    try {
      await user.updatePassword(newPassword);
      await user.getIdToken(true);
    } on FirebaseAuthException catch (error) {
      if (error.code == 'requires-recent-login' ||
          error.code == 'user-token-expired' ||
          error.code == 'invalid-user-token') {
        await _rejectDriverPasswordRecovery();
      }
      rethrow;
    }

    try {
      await clearPendingDriverPasswordRecovery();
    } finally {
      await signOut();
    }
  }

  static const _pendingDriverPasswordRecoveryKey =
      'driver_password_recovery:pending';

  _DriverPasswordRecoveryMarker? _readPendingDriverPasswordRecovery() {
    final volatile = _volatileDriverPasswordRecovery;
    if (volatile != null) return volatile;
    try {
      return _DriverPasswordRecoveryMarker.fromJson(
        _storage?.getJsonMap(_pendingDriverPasswordRecoveryKey),
      );
    } catch (_) {
      return null;
    }
  }

  String? pendingDriverPasswordRecoveryPhone(User user) {
    final marker = _readPendingDriverPasswordRecovery();
    if (marker == null ||
        (marker.uid != null && marker.uid != user.uid) ||
        !isAliasPasswordDriver(user) ||
        !hasLinkedDriverPhone(marker.phone, user)) {
      return null;
    }
    return marker.phone;
  }

  Future<void> _savePendingDriverPasswordRecovery(
    _DriverPasswordRecoveryMarker marker,
  ) async {
    _volatileDriverPasswordRecovery = marker;
    try {
      await _storage?.setJsonMap(
        _pendingDriverPasswordRecoveryKey,
        marker.toJson(),
      );
    } catch (_) {
      _volatileDriverPasswordRecovery = null;
      rethrow;
    }
  }

  Future<void> clearPendingDriverPasswordRecovery() async {
    _volatileDriverPasswordRecovery = null;
    await _storage?.remove(_pendingDriverPasswordRecoveryKey);
  }

  Future<void> _rejectDriverPasswordRecovery() async {
    try {
      try {
        await clearPendingDriverPasswordRecovery();
      } catch (_) {
        // Signing out is the security boundary; stale local state is cleared
        // after the next successful password sign-in.
      }
    } finally {
      try {
        await _auth.signOut();
      } catch (_) {
        // The caller still receives a deterministic expired-session error.
      }
    }
  }

  Future<void> cancelUnprovisionedDriverSignup() async {
    final uid = _auth.currentUser?.uid;
    final callable = _functions.httpsCallable(
      'cancelUnprovisionedDriverSignup',
    );
    await callable.call<void>();
    await _auth.signOut();
    if (uid != null) await clearDriverSignupDraft(uid);
    await clearPendingDriverSignupDraft();
  }

  static const _pendingDriverSignupDraftKey = 'driver_signup_draft:pending';

  DriverSignupDraft? readPendingDriverSignupDraft() =>
      DriverSignupDraft.fromJson(
        _storage?.getJsonMap(_pendingDriverSignupDraftKey),
      );

  Future<void> savePendingDriverSignupDraft(DriverSignupDraft draft) async {
    await _storage?.setJsonMap(_pendingDriverSignupDraftKey, draft.toJson());
  }

  Future<void> clearPendingDriverSignupDraft() async {
    await _storage?.remove(_pendingDriverSignupDraftKey);
  }

  DriverSignupDraft? readDriverSignupDraft(String uid) =>
      DriverSignupDraft.fromJson(
        _storage?.getJsonMap('driver_signup_draft:$uid'),
      );

  Future<void> saveDriverSignupDraft(
    String uid,
    DriverSignupDraft draft,
  ) async {
    await _storage?.setJsonMap('driver_signup_draft:$uid', draft.toJson());
  }

  Future<void> clearDriverSignupDraft(String uid) async {
    await _storage?.remove('driver_signup_draft:$uid');
  }

  Future<UserPhoneAuthPreparation> prepareUserPhoneAuth({
    required String phone,
    required bool signUp,
  }) async {
    final packageInfo = await PackageInfo.fromPlatform();
    final buildNumber = int.tryParse(packageInfo.buildNumber.trim()) ?? 0;
    final callable = _functions.httpsCallable('prepareUserPhoneAuth');
    final result = await callable.call<Map<String, dynamic>>({
      'phone': phone.trim(),
      'mode': signUp ? 'sign_up' : 'sign_in',
      'appBuildNumber': buildNumber,
    });
    final data = result.data;
    final alias = (data['internalAlias'] ?? '').toString().trim();
    final aliasVersion = data['aliasVersion'];
    final signupAttemptId = (data['signupAttemptId'] as String?)?.trim();
    final signupAttemptToken = (data['signupAttemptToken'] as String?)?.trim();
    if (!isUserAliasEmail(alias) ||
        aliasVersion != 1 ||
        (signUp &&
            (signupAttemptId == null ||
                signupAttemptId.isEmpty ||
                signupAttemptToken == null ||
                signupAttemptToken.isEmpty))) {
      throw StateError(
        'User authentication service returned an invalid response.',
      );
    }
    return UserPhoneAuthPreparation(
      internalAlias: alias,
      aliasVersion: aliasVersion,
      signupAttemptId: signupAttemptId,
      signupAttemptToken: signupAttemptToken,
    );
  }

  Future<void> signInUserWithPhone({
    required String phone,
    required String password,
  }) async {
    final prepared = await prepareUserPhoneAuth(phone: phone, signUp: false);
    await _auth.signInWithEmailAndPassword(
      email: prepared.internalAlias,
      password: password,
    );
    try {
      await clearPendingUserPasswordRecovery();
    } catch (_) {
      await _auth.signOut();
      rethrow;
    }
  }

  Future<UserSignupStartResult> beginUserPhoneSignup({
    required String name,
    required String phone,
    required String password,
  }) async {
    if (kIsWeb ||
        (defaultTargetPlatform != TargetPlatform.android &&
            defaultTargetPlatform != TargetPlatform.iOS)) {
      throw UnsupportedError(
        'User phone verification is available only on Android and iOS.',
      );
    }
    final draft = UserSignupDraft(name: name, phone: phone);
    final prepared = await prepareUserPhoneAuth(phone: phone, signUp: true);
    final attemptId = prepared.signupAttemptId;
    final attemptToken = prepared.signupAttemptToken;
    if (attemptId == null || attemptToken == null) {
      throw StateError('User signup service returned an invalid response.');
    }
    final activeUser = _auth.currentUser;
    if (activeUser != null) {
      _requireMatchingUserSignupAccount(
        user: activeUser,
        expectedAlias: prepared.internalAlias,
        phone: phone,
      );
      await savePendingUserSignupDraft(draft);
      return _resumeUserSignupFromEntry(draft: draft, password: password);
    }

    await savePendingUserSignupDraft(draft);
    try {
      final credential = await _auth.createUserWithEmailAndPassword(
        email: prepared.internalAlias,
        password: password,
      );
      final uid = credential.user?.uid;
      if (uid == null) throw StateError('User account was not created.');
      await saveUserSignupDraft(uid, draft);
      await clearPendingUserSignupDraft();
      return UserSignupStartResult.verificationRequired(
        UserSignupSession(
          uid: uid,
          draft: draft,
          signupAttemptId: attemptId,
          signupAttemptToken: attemptToken,
        ),
      );
    } on FirebaseAuthException catch (error) {
      if (error.code != 'email-already-in-use') rethrow;
      final credential = await _auth.signInWithEmailAndPassword(
        email: prepared.internalAlias,
        password: password,
      );
      final user = credential.user;
      if (user == null) {
        throw StateError('The existing User account could not be opened.');
      }
      _requireMatchingUserSignupAccount(
        user: user,
        expectedAlias: prepared.internalAlias,
        phone: phone,
      );
      return _resumeUserSignupFromEntry(draft: draft, password: password);
    }
  }

  void _requireMatchingUserSignupAccount({
    required User user,
    required String expectedAlias,
    required String phone,
  }) {
    if (!isAliasPasswordUser(user) ||
        user.email?.trim().toLowerCase() !=
            expectedAlias.trim().toLowerCase()) {
      throw StateError(
        'A different account is already signed in. Sign out before creating this User account.',
      );
    }
    final savedDraft = readUserSignupDraft(user.uid);
    if (savedDraft != null && savedDraft.phone.trim() != phone.trim()) {
      throw StateError(
        'This User account does not match the pending phone signup. Sign out and use the correct phone number.',
      );
    }
  }

  Future<UserSignupStartResult> _resumeUserSignupFromEntry({
    required UserSignupDraft draft,
    required String password,
  }) async {
    final session = await prepareUserPhoneSignupRecovery(
      name: draft.name,
      phone: draft.phone,
      password: password,
      rejectCompletedAccount: true,
    );
    await clearPendingUserSignupDraft();
    return session == null
        ? const UserSignupStartResult.resumed()
        : UserSignupStartResult.verificationRequired(session);
  }

  Future<UserSignupSession?> prepareUserPhoneSignupRecovery({
    required String name,
    required String phone,
    required String password,
    bool rejectCompletedAccount = false,
  }) async {
    final user = _auth.currentUser;
    if (user == null || !isAliasPasswordUser(user)) {
      throw StateError('A phone-based User account is required.');
    }
    await _restoreUserPasswordSession(
      expectedUid: user.uid,
      password: password,
    );
    final draft = UserSignupDraft(name: name, phone: phone);
    await saveUserSignupDraft(user.uid, draft);
    final callable = _functions.httpsCallable('resumeUserPhoneSignup');
    final result = await callable.call<Map<String, dynamic>>({
      'phone': phone.trim(),
    });
    if (result.data['alreadyProvisioned'] == true) {
      if (rejectCompletedAccount) {
        await clearUserSignupDraft(user.uid);
        await clearPendingUserSignupDraft();
        await _auth.signOut();
        throw StateError(
          'This User account is already complete. Sign in instead.',
        );
      }
      await ensureClaimRole(AppRole.student, syncClaimsIfNeeded: true);
      await _signInToCompletedUserAccount(
        expectedUid: user.uid,
        password: password,
      );
      await _awaitCompletedAccountReady(
        expectedUid: user.uid,
        expectedRole: AppRole.student,
      );
      await clearUserSignupDraft(user.uid);
      return null;
    }
    if (result.data['registrationRetryRequired'] == true) {
      await completeUserPhoneRegistration(name: name, phone: phone);
      await _signInToCompletedUserAccount(
        expectedUid: user.uid,
        password: password,
      );
      await _awaitCompletedAccountReady(
        expectedUid: user.uid,
        expectedRole: AppRole.student,
      );
      await clearUserSignupDraft(user.uid);
      return null;
    }
    final attemptId = (result.data['signupAttemptId'] ?? '').toString().trim();
    final attemptToken = (result.data['signupAttemptToken'] ?? '')
        .toString()
        .trim();
    if (attemptId.isEmpty || attemptToken.isEmpty) {
      throw StateError('User signup service returned an invalid response.');
    }
    return UserSignupSession(
      uid: user.uid,
      draft: draft,
      signupAttemptId: attemptId,
      signupAttemptToken: attemptToken,
    );
  }

  Future<void> verifyUserPhoneNumber({
    required String phone,
    int? forceResendingToken,
    Duration timeout = const Duration(seconds: 60),
    required PhoneVerificationCompleted verificationCompleted,
    required PhoneVerificationFailed verificationFailed,
    required PhoneCodeSent codeSent,
    required PhoneCodeAutoRetrievalTimeout codeAutoRetrievalTimeout,
  }) async {
    if (kIsWeb ||
        (defaultTargetPlatform != TargetPlatform.android &&
            defaultTargetPlatform != TargetPlatform.iOS)) {
      throw UnsupportedError(
        'User phone verification is available only on Android and iOS.',
      );
    }
    await _auth.verifyPhoneNumber(
      phoneNumber: phone.trim(),
      timeout: timeout,
      forceResendingToken: forceResendingToken,
      verificationCompleted: verificationCompleted,
      verificationFailed: verificationFailed,
      codeSent: codeSent,
      codeAutoRetrievalTimeout: codeAutoRetrievalTimeout,
    );
  }

  PhoneAuthCredential userPhoneCredential({
    required String verificationId,
    required String smsCode,
  }) => PhoneAuthProvider.credential(
    verificationId: verificationId,
    smsCode: smsCode,
  );

  Future<void> linkAndCompleteUserSignup({
    required UserSignupSession session,
    required String password,
    PhoneAuthCredential? phoneCredential,
  }) async {
    var user = _auth.currentUser;
    if (user == null || user.uid != session.uid || !isAliasPasswordUser(user)) {
      throw StateError('The User signup session is no longer active.');
    }
    await _linkAndValidateSignupPhone(
      user: user,
      expectedUid: session.uid,
      expectedPhone: session.draft.phone,
      phoneCredential: phoneCredential,
      phoneAlreadyLinked: hasLinkedUserPhone(session.draft.phone, user),
      accountLabel: 'User',
      cancelUnprovisionedSignup: cancelUnprovisionedUserSignup,
    );
    await _restoreUserPasswordSession(
      expectedUid: session.uid,
      password: password,
    );
    await completeUserPhoneRegistration(
      name: session.draft.name,
      phone: session.draft.phone,
      signupAttemptId: session.signupAttemptId,
      signupAttemptToken: session.signupAttemptToken,
    );
    await _signInToCompletedUserAccount(
      expectedUid: session.uid,
      password: password,
    );
    await _awaitCompletedAccountReady(
      expectedUid: session.uid,
      expectedRole: AppRole.student,
    );
    await clearUserSignupDraft(session.uid);
    await clearPendingUserSignupDraft();
  }

  Future<void> completeUserPhoneRegistration({
    required String name,
    required String phone,
    String? signupAttemptId,
    String? signupAttemptToken,
  }) async {
    final callable = _functions.httpsCallable('completeUserPhoneRegistration');
    await callable.call<void>({
      'name': name.trim(),
      'phone': phone.trim(),
      if (signupAttemptId != null) 'signupAttemptId': signupAttemptId,
      if (signupAttemptToken != null) 'signupAttemptToken': signupAttemptToken,
    });
    await _auth.currentUser?.getIdToken(true);
  }

  Future<void> prepareUserPasswordRecovery(String phone) async {
    final normalizedPhone = phone.trim();
    final callable = _functions.httpsCallable('prepareUserPasswordRecovery');
    final result = await callable.call<Map<String, dynamic>>({
      'phone': normalizedPhone,
    });
    if (result.data['eligible'] != true) {
      throw StateError('SMS password recovery is unavailable.');
    }
    await _savePendingUserPasswordRecovery(
      _UserPasswordRecoveryMarker(phone: normalizedPhone, uid: null),
    );
  }

  Future<void> signInForUserPasswordRecovery({
    required String phone,
    required PhoneAuthCredential phoneCredential,
  }) async {
    final normalizedPhone = phone.trim();
    var recoveryReady = false;
    try {
      final credential = await _auth.signInWithCredential(phoneCredential);
      final user = credential.user;
      if (user == null ||
          !isAliasPasswordUser(user) ||
          !hasLinkedUserPhone(normalizedPhone, user)) {
        final isPhoneOnlyUser =
            user != null &&
            user.providerData.length == 1 &&
            user.providerData.single.providerId ==
                PhoneAuthProvider.PROVIDER_ID;
        if (isPhoneOnlyUser) {
          try {
            await user.delete();
          } catch (_) {}
        }
        throw StateError(
          'SMS password recovery is unavailable for this account.',
        );
      }
      await _savePendingUserPasswordRecovery(
        _UserPasswordRecoveryMarker(phone: normalizedPhone, uid: user.uid),
      );
      recoveryReady = true;
    } finally {
      if (!recoveryReady) {
        try {
          await _auth.signOut();
        } catch (_) {}
      }
    }
  }

  Future<void> completeUserPasswordRecovery(String newPassword) async {
    final user = _auth.currentUser;
    final recoveryPhone = user == null
        ? null
        : pendingUserPasswordRecoveryPhone(user);
    if (user == null || recoveryPhone == null) {
      await _rejectUserPasswordRecovery();
      throw StateError('The password recovery session has expired.');
    }
    final tokenResult = await user.getIdTokenResult(true);
    if (tokenResult.signInProvider != PhoneAuthProvider.PROVIDER_ID) {
      await _rejectUserPasswordRecovery();
      throw StateError('The password recovery session has expired.');
    }
    try {
      await user.updatePassword(newPassword);
      await user.getIdToken(true);
    } on FirebaseAuthException catch (error) {
      if (error.code == 'requires-recent-login' ||
          error.code == 'user-token-expired' ||
          error.code == 'invalid-user-token') {
        await _rejectUserPasswordRecovery();
      }
      rethrow;
    }
    try {
      await clearPendingUserPasswordRecovery();
    } finally {
      await signOut();
    }
  }

  static const _pendingUserPasswordRecoveryKey =
      'user_password_recovery:pending';

  _UserPasswordRecoveryMarker? _readPendingUserPasswordRecovery() {
    final volatile = _volatileUserPasswordRecovery;
    if (volatile != null) return volatile;
    try {
      return _UserPasswordRecoveryMarker.fromJson(
        _storage?.getJsonMap(_pendingUserPasswordRecoveryKey),
      );
    } catch (_) {
      return null;
    }
  }

  String? pendingUserPasswordRecoveryPhone(User user) {
    final marker = _readPendingUserPasswordRecovery();
    if (marker == null ||
        (marker.uid != null && marker.uid != user.uid) ||
        !isAliasPasswordUser(user) ||
        !hasLinkedUserPhone(marker.phone, user)) {
      return null;
    }
    return marker.phone;
  }

  Future<void> _savePendingUserPasswordRecovery(
    _UserPasswordRecoveryMarker marker,
  ) async {
    _volatileUserPasswordRecovery = marker;
    try {
      await _storage?.setJsonMap(
        _pendingUserPasswordRecoveryKey,
        marker.toJson(),
      );
    } catch (_) {
      _volatileUserPasswordRecovery = null;
      rethrow;
    }
  }

  Future<void> clearPendingUserPasswordRecovery() async {
    _volatileUserPasswordRecovery = null;
    await _storage?.remove(_pendingUserPasswordRecoveryKey);
  }

  Future<void> _rejectUserPasswordRecovery() async {
    try {
      try {
        await clearPendingUserPasswordRecovery();
      } catch (_) {}
    } finally {
      try {
        await _auth.signOut();
      } catch (_) {}
    }
  }

  Future<void> cancelUnprovisionedUserSignup() async {
    final uid = _auth.currentUser?.uid;
    final callable = _functions.httpsCallable('cancelUnprovisionedUserSignup');
    await callable.call<void>();
    await _auth.signOut();
    if (uid != null) await clearUserSignupDraft(uid);
    await clearPendingUserSignupDraft();
  }

  static const _pendingUserSignupDraftKey = 'user_signup_draft:pending';

  UserSignupDraft? readPendingUserSignupDraft() => UserSignupDraft.fromJson(
    _storage?.getJsonMap(_pendingUserSignupDraftKey),
  );

  Future<void> savePendingUserSignupDraft(UserSignupDraft draft) async {
    await _storage?.setJsonMap(_pendingUserSignupDraftKey, draft.toJson());
  }

  Future<void> clearPendingUserSignupDraft() async {
    await _storage?.remove(_pendingUserSignupDraftKey);
  }

  UserSignupDraft? readUserSignupDraft(String uid) =>
      UserSignupDraft.fromJson(_storage?.getJsonMap('user_signup_draft:$uid'));

  Future<void> saveUserSignupDraft(String uid, UserSignupDraft draft) async {
    await _storage?.setJsonMap('user_signup_draft:$uid', draft.toJson());
  }

  Future<void> clearUserSignupDraft(String uid) async {
    await _storage?.remove('user_signup_draft:$uid');
  }

  Future<void> changePassword({
    required String currentPassword,
    required String newPassword,
  }) async {
    final user = _auth.currentUser;
    final email = user?.email?.trim();
    if (user == null || email == null || email.isEmpty) {
      throw StateError(
        'Password authentication is unavailable for this account.',
      );
    }
    final credential = EmailAuthProvider.credential(
      email: email,
      password: currentPassword,
    );
    await user.reauthenticateWithCredential(credential);
    await user.updatePassword(newPassword);
    await user.getIdToken(true);
  }

  Future<void> signOut() async {
    try {
      await _beforeSignOut?.call();
    } catch (_) {
      // Logout must remain available even if best-effort token cleanup fails.
    }
    await _auth.signOut();
    if (kIsWeb) return;
    try {
      await _ensureGoogleInitialized();
      await _googleSignIn.signOut();
    } catch (_) {}
  }

  Future<void> completeUserProfile({
    required String name,
    required String phone,
    required AppRole role,
    String? plateNumber,
  }) async {
    final callable = _functions.httpsCallable('completeUserProfile');
    await callable.call(<String, Object?>{
      'name': name.trim(),
      'phone': phone.trim(),
      'appRole': role.name,
      'plateNumber': role == AppRole.rider ? plateNumber?.trim() : null,
    });
    await ensureClaimRole(role);
  }

  Future<void> completeDriverRegistration({
    required String name,
    required String phone,
    required String plateNumber,
    String? signupAttemptId,
    String? signupAttemptToken,
  }) async {
    final callable = _functions.httpsCallable('completeDriverRegistration');
    await callable.call(<String, Object?>{
      'name': name.trim(),
      'phone': phone.trim(),
      'plateNumber': plateNumber.trim(),
      if (signupAttemptId != null) 'signupAttemptId': signupAttemptId,
      if (signupAttemptToken != null) 'signupAttemptToken': signupAttemptToken,
    });
    await ensureClaimRole(AppRole.rider);
  }

  Future<void> completeEmailDriverRegistration({
    required String name,
    required String phone,
    required String plateNumber,
  }) async {
    final callable = _functions.httpsCallable(
      'completeEmailDriverRegistration',
    );
    await callable.call(<String, Object?>{
      'name': name.trim(),
      'phone': phone.trim(),
      'plateNumber': plateNumber.trim(),
    });
    await ensureClaimRole(AppRole.rider);
  }

  Future<void> syncUserClaims() async {
    final callable = _functions.httpsCallable('syncUserClaims');
    await callable.call<void>();
  }

  Future<void> ensureClaimRole(
    AppRole role, {
    bool syncClaimsIfNeeded = false,
    Duration timeout = const Duration(seconds: 20),
  }) async {
    final cachedRole = await getClaimRole(forceRefresh: false);
    if (cachedRole == role) return;

    if (syncClaimsIfNeeded) {
      await syncUserClaims();
    }

    final deadline = DateTime.now().add(timeout);
    var attempt = 0;
    while (DateTime.now().isBefore(deadline)) {
      final claimRole = await getClaimRole(forceRefresh: true);
      if (claimRole == role) return;

      attempt += 1;
      final delayMs = (250 * attempt).clamp(250, 1500);
      await Future<void>.delayed(Duration(milliseconds: delayMs));
    }

    throw StateError(
      'Your account role is still syncing. Please wait a moment and try again.',
    );
  }

  Future<AppRole?> getClaimRole({bool forceRefresh = false}) async {
    final currentUser = _auth.currentUser;
    if (currentUser == null) return null;

    final result = await currentUser.getIdTokenResult(forceRefresh);
    final firebaseRole = (result.claims?['role'] ?? '').toString();
    if (firebaseRole != 'authenticated') {
      return null;
    }

    return _appRoleFromClaimValue(result.claims?['app_role']);
  }

  AppRole? _appRoleFromClaimValue(Object? value) {
    final normalized = value?.toString().trim().toLowerCase();
    return switch (normalized) {
      'student' => AppRole.student,
      'rider' => AppRole.rider,
      _ => null,
    };
  }
}
