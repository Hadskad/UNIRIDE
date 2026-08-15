import 'dart:async';

import 'package:cloud_firestore/cloud_firestore.dart';
import 'package:cloud_functions/cloud_functions.dart';
import 'package:firebase_auth/firebase_auth.dart';
import 'package:flutter/foundation.dart';
import 'package:google_sign_in/google_sign_in.dart';

enum AppRole { student, rider }

enum DriverAccountCreationRequestStatus { pending, approved }

class DriverAccountCreationRequest {
  const DriverAccountCreationRequest({
    required this.uid,
    required this.status,
    required this.createdAt,
    required this.updatedAt,
    required this.approvedAt,
  });

  final String uid;
  final DriverAccountCreationRequestStatus status;
  final DateTime? createdAt;
  final DateTime? updatedAt;
  final DateTime? approvedAt;

  static DriverAccountCreationRequest? tryFromSnapshot(
    DocumentSnapshot<Map<String, dynamic>> snapshot,
  ) {
    return fromFirestoreData(
      uid: snapshot.id,
      exists: snapshot.exists,
      data: snapshot.data(),
    );
  }

  static DriverAccountCreationRequest? fromFirestoreData({
    required String uid,
    required bool exists,
    required Map<String, dynamic>? data,
  }) {
    if (!exists) return null;
    if (data == null) return null;
    final status = switch ((data['status'] ?? '').toString()) {
      'pending' => DriverAccountCreationRequestStatus.pending,
      'approved' => DriverAccountCreationRequestStatus.approved,
      _ => null,
    };
    if (status == null) {
      throw StateError('Driver account request status is invalid.');
    }
    DateTime? timestamp(Object? value) => switch (value) {
      Timestamp timestamp => timestamp.toDate(),
      _ => null,
    };

    return DriverAccountCreationRequest(
      uid: uid,
      status: status,
      createdAt: timestamp(data['createdAt']),
      updatedAt: timestamp(data['updatedAt']),
      approvedAt: timestamp(data['approvedAt']),
    );
  }
}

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

class PhoneOtpSession {
  const PhoneOtpSession({
    required this.phone,
    required this.verificationId,
    required this.resendToken,
    required this.autoVerified,
  });

  final String phone;
  final String verificationId;
  final int? resendToken;
  final bool autoVerified;
}

class AuthService {
  AuthService({
    required FirebaseAuth auth,
    required FirebaseFirestore firestore,
    FirebaseFunctions? functions,
  }) : _auth = auth,
       _firestore = firestore,
       _functions = functions ?? FirebaseFunctions.instance,
       _googleSignIn = GoogleSignIn.instance;

  final FirebaseAuth _auth;
  final FirebaseFirestore _firestore;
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

  Future<DriverAccountCreationRequest?> fetchDriverAccountCreationRequest(
    String uid,
  ) async {
    final snapshot = await _firestore
        .collection('driver_account_creation_requests')
        .doc(uid)
        .get(const GetOptions(source: Source.server));
    return DriverAccountCreationRequest.tryFromSnapshot(snapshot);
  }

  Stream<DriverAccountCreationRequest?> watchDriverAccountCreationRequest(
    String uid,
  ) {
    return _firestore
        .collection('driver_account_creation_requests')
        .doc(uid)
        .snapshots(includeMetadataChanges: true)
        .map(DriverAccountCreationRequest.tryFromSnapshot);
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

  Future<PhoneOtpSession> sendPhoneOtp({
    required String phone,
    int? forceResendToken,
    Duration timeout = const Duration(seconds: 60),
  }) async {
    final completer = Completer<PhoneOtpSession>();

    await _auth.verifyPhoneNumber(
      phoneNumber: phone,
      timeout: timeout,
      forceResendingToken: forceResendToken,
      verificationCompleted: (credential) async {
        try {
          await _auth.signInWithCredential(credential);
          if (!completer.isCompleted) {
            completer.complete(
              PhoneOtpSession(
                phone: phone,
                verificationId: '',
                resendToken: forceResendToken,
                autoVerified: true,
              ),
            );
          }
        } catch (e, st) {
          if (!completer.isCompleted) completer.completeError(e, st);
        }
      },
      verificationFailed: (e) {
        if (!completer.isCompleted) completer.completeError(e);
      },
      codeSent: (verificationId, resendToken) {
        if (!completer.isCompleted) {
          completer.complete(
            PhoneOtpSession(
              phone: phone,
              verificationId: verificationId,
              resendToken: resendToken,
              autoVerified: false,
            ),
          );
        }
      },
      codeAutoRetrievalTimeout: (verificationId) {
        if (!completer.isCompleted) {
          completer.complete(
            PhoneOtpSession(
              phone: phone,
              verificationId: verificationId,
              resendToken: forceResendToken,
              autoVerified: false,
            ),
          );
        }
      },
    );

    return completer.future;
  }

  Future<void> verifySmsCode({
    required String verificationId,
    required String smsCode,
  }) async {
    final credential = PhoneAuthProvider.credential(
      verificationId: verificationId,
      smsCode: smsCode,
    );
    await _auth.signInWithCredential(credential);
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

  Future<void> submitDriverAccountCreationRequest({
    required String name,
    required String phone,
    required String plateNumber,
  }) async {
    final callable = _functions.httpsCallable(
      'submitDriverAccountCreationRequest',
    );
    await callable.call(<String, Object?>{
      'name': name.trim(),
      'phone': phone.trim(),
      'plateNumber': plateNumber.trim(),
    });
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
    final supabaseRole = (result.claims?['role'] ?? '').toString();
    if (supabaseRole != 'authenticated') {
      return null;
    }

    return _appRoleFromClaimValue(result.claims?['app_role']);
  }

  Future<void> upsertUserDoc({
    required String uid,
    required String name,
    required String phone,
    required AppRole role,
    String? plateNumber,
  }) async {
    final ref = _firestore.collection('users').doc(uid);
    final now = FieldValue.serverTimestamp();
    final trimmedPlate = plateNumber?.trim();
    final plateToStore = trimmedPlate == null || trimmedPlate.isEmpty
        ? null
        : trimmedPlate;

    await _firestore.runTransaction((tx) async {
      final snap = await tx.get(ref);
      final data = snap.data();
      final hasCreatedAt = data != null && data['createdAt'] != null;

      tx.set(ref, <String, Object?>{
        'name': name.trim(),
        'phone': phone.trim(),
        'role': role.name,
        'plateNumber': role == AppRole.rider ? plateToStore : null,
        if (!hasCreatedAt) 'createdAt': now,
      }, SetOptions(merge: true));
    });
  }

  Future<void> addFcmToken({
    required String uid,
    required String token,
    required String platform,
  }) async {
    final trimmed = token.trim();
    if (trimmed.isEmpty) return;

    final ref = _firestore.collection('users').doc(uid);
    await ref.set(<String, Object?>{
      'fcmTokens': FieldValue.arrayUnion([trimmed]),
      'fcmPlatform': platform.trim(),
      'fcmUpdatedAt': FieldValue.serverTimestamp(),
    }, SetOptions(merge: true));
  }

  bool get canUsePhoneOtp {
    return !kIsWeb && defaultTargetPlatform == TargetPlatform.android;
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
