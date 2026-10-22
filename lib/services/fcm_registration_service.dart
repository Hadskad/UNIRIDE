import 'dart:convert';
import 'dart:io';

import 'package:firebase_auth/firebase_auth.dart';

import 'local_storage.dart';

class FcmRegistrationResult {
  const FcmRegistrationResult({
    required this.ok,
    required this.detail,
    this.statusCode,
  });

  final bool ok;
  final String detail;
  final int? statusCode;
}

class FcmRegistrationService {
  FcmRegistrationService({
    required Uri? apiBaseUri,
    required LocalStorage storage,
    FirebaseAuth? auth,
  }) : _apiBaseUri = apiBaseUri,
       _storage = storage,
       _auth = auth;

  final Uri? _apiBaseUri;
  final LocalStorage _storage;
  final FirebaseAuth? _auth;
  static const String _pendingRegistrationKey =
      'notifications.fcm_registration_pending_v1';
  static const String _registeredTokenKeyPrefix =
      'notifications.fcm_registered_token_v2.';

  bool get isConfigured => _apiBaseUri != null;

  Future<FcmRegistrationResult> registerToken({
    required String token,
    required String platform,
  }) async {
    final base = _apiBaseUri;
    if (base == null) {
      return const FcmRegistrationResult(
        ok: false,
        detail: 'UNIRIDE_API_BASE_URL is not configured.',
      );
    }

    final trimmedToken = token.trim();
    if (trimmedToken.isEmpty) {
      return const FcmRegistrationResult(
        ok: false,
        detail: 'FCM token is empty.',
      );
    }
    await _storage.setString(_pendingRegistrationKey, 'true');
    final uid = _auth?.currentUser?.uid;
    final previousToken = uid == null
        ? null
        : _storage.getString('$_registeredTokenKeyPrefix$uid');

    final endpoint = _fcmTokensEndpoint(base);
    final client = HttpClient();
    try {
      final request = await client
          .postUrl(endpoint)
          .timeout(const Duration(seconds: 8));
      request.headers.contentType = ContentType.json;
      await _attachAuth(request);
      request.add(
        utf8.encode(
          jsonEncode({
            'token': trimmedToken,
            'platform': platform.trim(),
            if (previousToken != null &&
                previousToken.trim().isNotEmpty &&
                previousToken.trim() != trimmedToken)
              'previousToken': previousToken.trim(),
          }),
        ),
      );

      final response = await request.close().timeout(
        const Duration(seconds: 12),
      );
      final body = await utf8.decoder.bind(response).join();
      final statusCode = response.statusCode;
      if (statusCode >= 200 && statusCode < 300) {
        await _storage.remove(_pendingRegistrationKey);
        if (uid != null) {
          await _storage.setString(
            '$_registeredTokenKeyPrefix$uid',
            trimmedToken,
          );
        }
        return FcmRegistrationResult(
          ok: true,
          detail: 'Backend token registration succeeded.',
          statusCode: statusCode,
        );
      }

      final trimmedBody = body.trim();
      final detail = trimmedBody.isEmpty
          ? 'Backend token registration failed with HTTP $statusCode.'
          : 'Backend token registration failed with HTTP $statusCode: $trimmedBody';
      return FcmRegistrationResult(
        ok: false,
        detail: detail,
        statusCode: statusCode,
      );
    } catch (e) {
      return FcmRegistrationResult(
        ok: false,
        detail: 'Backend token registration request failed: $e',
      );
    } finally {
      client.close(force: true);
    }
  }

  bool get hasPendingRegistration =>
      _storage.getString(_pendingRegistrationKey) == 'true';

  Future<FcmRegistrationResult> unregisterToken({required String token}) async {
    final base = _apiBaseUri;
    final trimmedToken = token.trim();
    if (base == null || trimmedToken.isEmpty) {
      return const FcmRegistrationResult(
        ok: false,
        detail: 'Token unregister is not configured.',
      );
    }
    final client = HttpClient();
    try {
      final request = await client
          .deleteUrl(_fcmTokensEndpoint(base))
          .timeout(const Duration(seconds: 8));
      request.headers.contentType = ContentType.json;
      await _attachAuth(request);
      request.add(
        utf8.encode(jsonEncode(<String, String>{'token': trimmedToken})),
      );
      final response = await request.close().timeout(
        const Duration(seconds: 12),
      );
      await response.drain<void>();
      if (response.statusCode >= 200 && response.statusCode < 300) {
        final uid = _auth?.currentUser?.uid;
        if (uid != null &&
            _storage.getString('$_registeredTokenKeyPrefix$uid') ==
                trimmedToken) {
          await _storage.remove('$_registeredTokenKeyPrefix$uid');
        }
        return FcmRegistrationResult(
          ok: true,
          detail: 'Backend token unregister succeeded.',
          statusCode: response.statusCode,
        );
      }
      return FcmRegistrationResult(
        ok: false,
        detail:
            'Backend token unregister failed with HTTP ${response.statusCode}.',
        statusCode: response.statusCode,
      );
    } catch (error) {
      return FcmRegistrationResult(
        ok: false,
        detail: 'Backend token unregister request failed: $error',
      );
    } finally {
      client.close(force: true);
    }
  }

  Future<void> _attachAuth(HttpClientRequest request) async {
    final auth = _auth;
    if (auth == null) return;
    final user = auth.currentUser;
    if (user == null) return;
    try {
      final token = await user.getIdToken();
      request.headers.set(HttpHeaders.authorizationHeader, 'Bearer $token');
    } catch (_) {}
  }

  Uri _fcmTokensEndpoint(Uri base) {
    final path = base.path.endsWith('/')
        ? '${base.path}fcm-tokens'
        : '${base.path}/fcm-tokens';
    return base.replace(path: path);
  }
}
