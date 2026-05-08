import 'dart:async';

import 'package:firebase_auth/firebase_auth.dart';
import 'package:flutter/foundation.dart';

import '../models/realtime/recovery_reason.dart';
import 'supabase_client_service.dart';

class SupabaseAuthBridge extends ChangeNotifier {
  SupabaseAuthBridge({
    required FirebaseAuth auth,
    required SupabaseClientService supabase,
  }) : _auth = auth,
       _supabase = supabase;

  final FirebaseAuth _auth;
  final SupabaseClientService _supabase;

  StreamSubscription<User?>? _idTokenSub;
  bool _started = false;
  bool _ready = false;
  bool _refreshing = false;
  bool _disposed = false;
  String? _currentUid;
  DateTime? _tokenExpiresAt;
  DateTime? _lastSuccessfulRefreshAt;
  RecoveryReason? _lastSuccessfulRefreshReason;
  int _successfulRefreshGeneration = 0;
  String? _lastError;

  bool get isReady => _supabase.isConfigured && _ready && _currentUid != null;
  bool get isConfigured => _supabase.isConfigured;
  String? get currentUid => _currentUid;
  DateTime? get tokenExpiresAt => _tokenExpiresAt;
  DateTime? get lastSuccessfulRefreshAt => _lastSuccessfulRefreshAt;
  RecoveryReason? get lastSuccessfulRefreshReason =>
      _lastSuccessfulRefreshReason;
  int get successfulRefreshGeneration => _successfulRefreshGeneration;
  String? get lastError => _lastError;

  Future<void> start() async {
    if (_started || _disposed) return;
    _started = true;
    _idTokenSub = _auth.idTokenChanges().listen((user) {
      unawaited(_handleFirebaseUserChanged(user));
    });
    await _handleFirebaseUserChanged(_auth.currentUser);
  }

  Future<bool> refreshNow({
    bool forceRefresh = true,
    RecoveryReason reason = RecoveryReason.authRefresh,
  }) async {
    if (_refreshing || _disposed) return false;
    final user = _auth.currentUser;
    if (!_supabase.isConfigured || user == null) return false;

    _refreshing = true;
    try {
      final result = await user.getIdTokenResult(forceRefresh);
      final token = result.token;
      if (token == null || token.trim().isEmpty) {
        _setFailure('Firebase ID token was empty during ${reason.label}.');
        return false;
      }
      await _supabase.client!.realtime.setAuth(token);
      _currentUid = user.uid;
      _tokenExpiresAt = result.expirationTime;
      _lastSuccessfulRefreshAt = DateTime.now();
      _lastSuccessfulRefreshReason = reason;
      _successfulRefreshGeneration += 1;
      _lastError = null;
      _ready = true;
      _notifyIfAlive();
      return true;
    } catch (error) {
      _setFailure('Supabase auth bridge refresh failed: $error');
      return false;
    } finally {
      _refreshing = false;
    }
  }

  Future<void> handleSignedOut() async {
    _currentUid = null;
    _tokenExpiresAt = null;
    _lastError = null;
    _ready = false;
    try {
      await _supabase.client?.realtime.setAuth(null);
      await _supabase.client?.realtime.disconnect();
    } catch (_) {}
    _notifyIfAlive();
  }

  Future<void> _handleFirebaseUserChanged(User? user) async {
    if (_disposed) return;
    if (!_supabase.isConfigured) {
      _currentUid = user?.uid;
      _ready = false;
      _lastError = null;
      _notifyIfAlive();
      return;
    }

    if (user == null) {
      await handleSignedOut();
      return;
    }

    await refreshNow(forceRefresh: false, reason: RecoveryReason.coldStart);
  }

  void _setFailure(String message) {
    _lastError = message;
    _ready = false;
    _notifyIfAlive();
    debugPrint('[SupabaseAuthBridge] $message');
  }

  void _notifyIfAlive() {
    if (_disposed) return;
    notifyListeners();
  }

  @override
  void dispose() {
    if (_disposed) return;
    _disposed = true;
    final sub = _idTokenSub;
    _idTokenSub = null;
    if (sub != null) {
      unawaited(sub.cancel());
    }
    if (_supabase.isConfigured) {
      unawaited(_supabase.client?.realtime.setAuth(null));
      unawaited(_supabase.client?.realtime.disconnect());
    }
    super.dispose();
  }
}
