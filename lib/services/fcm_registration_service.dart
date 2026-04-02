import 'dart:convert';
import 'dart:io';

import 'package:firebase_auth/firebase_auth.dart';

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
    FirebaseAuth? auth,
  })  : _apiBaseUri = apiBaseUri,
        _auth = auth;

  final Uri? _apiBaseUri;
  final FirebaseAuth? _auth;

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

    final endpoint = _fcmTokensEndpoint(base);
    final client = HttpClient();
    try {
      final request = await client.postUrl(endpoint).timeout(const Duration(seconds: 8));
      request.headers.contentType = ContentType.json;
      await _attachAuth(request);
      request.add(utf8.encode(jsonEncode({
        'token': trimmedToken,
        'platform': platform.trim(),
      })));

      final response = await request.close().timeout(const Duration(seconds: 12));
      final body = await utf8.decoder.bind(response).join();
      final statusCode = response.statusCode;
      if (statusCode >= 200 && statusCode < 300) {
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
    final path = base.path.endsWith('/') ? '${base.path}fcm-tokens' : '${base.path}/fcm-tokens';
    return base.replace(path: path);
  }
}
