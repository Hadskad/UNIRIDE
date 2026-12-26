import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:firebase_auth/firebase_auth.dart';

class AccountServiceException implements Exception {
  const AccountServiceException(
    this.message, {
    this.code,
    this.amountKobo,
    this.consentVersion,
  });

  final String message;
  final String? code;
  final int? amountKobo;
  final String? consentVersion;

  @override
  String toString() => message;
}

class AccountService {
  AccountService({required Uri? apiBaseUri, FirebaseAuth? auth})
    : _apiBaseUri = apiBaseUri,
      _auth = auth;

  final Uri? _apiBaseUri;
  final FirebaseAuth? _auth;

  Future<void> deleteAccount({
    bool forfeitFractionalRemainder = false,
    String? forfeitureConsentVersion,
  }) async {
    final base = _apiBaseUri;
    if (base == null) {
      throw StateError('AccountService is not configured.');
    }

    final client = HttpClient();
    try {
      final request = await client
          .postUrl(_endpoint(base))
          .timeout(const Duration(seconds: 8));
      request.headers.contentType = ContentType.json;
      await _attachAuth(request);
      request.add(
        utf8.encode(
          jsonEncode({
            'forfeitFractionalRemainder': forfeitFractionalRemainder,
            if (forfeitureConsentVersion != null)
              'forfeitureConsentVersion': forfeitureConsentVersion,
          }),
        ),
      );

      final response = await request.close().timeout(
        const Duration(seconds: 15),
      );
      final bodyBytes = await response.fold<List<int>>(
        <int>[],
        (acc, e) => acc..addAll(e),
      );
      if (response.statusCode < 200 || response.statusCode >= 300) {
        throw _parseException(response.statusCode, bodyBytes);
      }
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

  AccountServiceException _parseException(int statusCode, List<int> bodyBytes) {
    try {
      final decoded = jsonDecode(utf8.decode(bodyBytes, allowMalformed: true));
      if (decoded is Map && decoded['error'] != null) {
        final rawAmount = decoded['amountKobo'];
        return AccountServiceException(
          decoded['error'].toString(),
          code: decoded['code']?.toString(),
          amountKobo: rawAmount is num
              ? rawAmount.toInt()
              : int.tryParse('$rawAmount'),
          consentVersion: decoded['consentVersion']?.toString(),
        );
      }
    } catch (_) {}
    return AccountServiceException('Request failed with status $statusCode.');
  }

  Uri _endpoint(Uri base) {
    final path = base.path.endsWith('/')
        ? '${base.path}account/delete'
        : '${base.path}/account/delete';
    return base.replace(path: path);
  }
}
