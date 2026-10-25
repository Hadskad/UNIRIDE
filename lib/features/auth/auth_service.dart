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

enum UserProfileStatus { loading, missing, incomplete, complete, error }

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

    final state = (value['state'] as String?)?.trim();
    final errorMessage = (value['errorMessage'] as String?)?.trim();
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

    final plateNumber = (data['plateNumber'] as String?)?.trim();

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

  static bool isDriverAliasEmail(String? value) {
    final email = value?.trim() ?? '';
    return email.isNotEmpty && _driverAliasPattern.hasMatch(email);
  }

  bool isPhonePasswordDriver([User? user]) {
    final candidate = user ?? _auth.currentUser;
    final email = candidate?.email?.trim() ?? '';
    return isDriverAliasEmail(email) &&
        candidate!.providerData.any(
          (provider) => provider.providerId == 'password',
        );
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
  }

  Future<void> createDriverWithPhonePassword({
    required String name,
    required String phone,
    required String plateNumber,
    required String password,
  }) async {
    final prepared = await prepareDriverPhoneAuth(phone: phone, signUp: true);
    final attemptId = prepared.signupAttemptId;
    final attemptToken = prepared.signupAttemptToken;
    if (attemptId == null || attemptToken == null) {
      throw StateError('Driver signup service returned an invalid response.');
    }
    final credential = await _auth.createUserWithEmailAndPassword(
      email: prepared.internalAlias,
      password: password,
    );
    final uid = credential.user?.uid;
    if (uid == null) throw StateError('Driver account was not created.');
    await saveDriverSignupDraft(
      uid,
      DriverSignupDraft(name: name, phone: phone, plateNumber: plateNumber),
    );
    await completeDriverRegistration(
      name: name,
      phone: phone,
      plateNumber: plateNumber,
      signupAttemptId: attemptId,
      signupAttemptToken: attemptToken,
    );
    await clearDriverSignupDraft(uid);
  }

  Future<void> resumeDriverPhoneSignup({
    required String name,
    required String phone,
    required String plateNumber,
  }) async {
    final user = _auth.currentUser;
    if (user == null || !isPhonePasswordDriver(user)) {
      throw StateError('A phone-based Driver account is required.');
    }
    await saveDriverSignupDraft(
      user.uid,
      DriverSignupDraft(name: name, phone: phone, plateNumber: plateNumber),
    );
    final callable = _functions.httpsCallable('resumeDriverPhoneSignup');
    final result = await callable.call<Map<String, dynamic>>({
      'phone': phone.trim(),
    });
    if (result.data['alreadyProvisioned'] == true) {
      await ensureClaimRole(AppRole.rider, syncClaimsIfNeeded: true);
      await clearDriverSignupDraft(user.uid);
      return;
    }
    if (result.data['registrationRetryRequired'] == true) {
      await completeDriverRegistration(
        name: name,
        phone: phone,
        plateNumber: plateNumber,
      );
      await clearDriverSignupDraft(user.uid);
      return;
    }
    final attemptId = (result.data['signupAttemptId'] ?? '').toString().trim();
    final attemptToken = (result.data['signupAttemptToken'] ?? '')
        .toString()
        .trim();
    if (attemptId.isEmpty || attemptToken.isEmpty) {
      throw StateError('Driver signup service returned an invalid response.');
    }
    await completeDriverRegistration(
      name: name,
      phone: phone,
      plateNumber: plateNumber,
      signupAttemptId: attemptId,
      signupAttemptToken: attemptToken,
    );
    await clearDriverSignupDraft(user.uid);
  }

  Future<void> cancelUnprovisionedDriverSignup() async {
    final callable = _functions.httpsCallable(
      'cancelUnprovisionedDriverSignup',
    );
    await callable.call<void>();
    await _auth.signOut();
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
