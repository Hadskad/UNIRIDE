import 'dart:convert';
import 'dart:io';

import 'package:firebase_auth/firebase_auth.dart';

class FcmRegistrationService {
  FcmRegistrationService({
    required Uri? apiBaseUri,
    FirebaseAuth? auth,
  })  : _apiBaseUri = apiBaseUri,
        _auth = auth;

  final Uri? _apiBaseUri;
  final FirebaseAuth? _auth;

  bool get isConfigured => _apiBaseUri != null;

  Future<bool> registerToken({
    required String token,
    required String platform,
  }) async {
    final base = _apiBaseUri;
    if (base == null) return false;

    final trimmedToken = token.trim();
    if (trimmedToken.isEmpty) return false;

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
      await response.drain<void>();
      return response.statusCode >= 200 && response.statusCode < 300;
    } catch (_) {
      return false;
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

