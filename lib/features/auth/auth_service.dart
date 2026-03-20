import 'dart:async';

import 'package:cloud_firestore/cloud_firestore.dart';
import 'package:firebase_auth/firebase_auth.dart';
import 'package:flutter/foundation.dart';
import 'package:google_sign_in/google_sign_in.dart';

enum AppRole { student, rider }

class AuthCancelled implements Exception {
  const AuthCancelled();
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
      plateNumber: plateNumber == null || plateNumber.isEmpty ? null : plateNumber,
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
  }) : _auth = auth,
       _firestore = firestore,
       _googleSignIn = GoogleSignIn.instance;

  final FirebaseAuth _auth;
  final FirebaseFirestore _firestore;
  final GoogleSignIn _googleSignIn;

  static Future<void>? _googleInitFuture;

  User? get currentUser => _auth.currentUser;

  Future<void> _ensureGoogleInitialized() {
    final existing = _googleInitFuture;
    if (existing != null) return existing;

    final initFuture = _googleSignIn.initialize();
    _googleInitFuture = initFuture;
    return initFuture;
  }

  Stream<User?> authStateChanges() => _auth.authStateChanges();

  Stream<UserDoc?> watchUserDoc(String uid) {
    return _firestore.collection('users').doc(uid).snapshots().map((doc) {
      return UserDoc.tryFromFirestore(uid: uid, data: doc.data());
    });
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
    await _auth.signOut();
    if (kIsWeb) return;
    try {
      await _ensureGoogleInitialized();
      await _googleSignIn.signOut();
    } catch (_) {}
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
    final plateToStore =
        trimmedPlate == null || trimmedPlate.isEmpty ? null : trimmedPlate;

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
}
