import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:firebase_auth/firebase_auth.dart';

class BillingStatus {
  const BillingStatus({
    required this.status,
    required this.billingEmail,
    required this.hasActiveSubscription,
    required this.hasSubscriptionAccess,
    required this.currentPeriodEnd,
    required this.startedAt,
    required this.cancelledAt,
    required this.amountNaira,
  });

  final String status;
  final String? billingEmail;
  final bool hasActiveSubscription;
  final bool hasSubscriptionAccess;
  final int? currentPeriodEnd;
  final int? startedAt;
  final int? cancelledAt;
  final int amountNaira;
}

class CheckoutSession {
  const CheckoutSession({
    required this.checkoutUrl,
    required this.txRef,
    required this.amountNaira,
  });

  final Uri checkoutUrl;
  final String txRef;
  final int amountNaira;
}

class BillingServiceException implements Exception {
  const BillingServiceException(this.message);

  final String message;

  @override
  String toString() => message;
}

class BillingService {
  BillingService({
    required Uri? apiBaseUri,
    FirebaseAuth? auth,
  })  : _apiBaseUri = apiBaseUri,
        _auth = auth;

  final Uri? _apiBaseUri;
  final FirebaseAuth? _auth;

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

  Future<BillingStatus> fetchStatus() async {
    final base = _apiBaseUri;
    if (base == null) {
      throw StateError('BillingService is not configured.');
    }

    final client = HttpClient();
    try {
      final request = await client.getUrl(_endpoint(base, 'billing/status')).timeout(const Duration(seconds: 8));
      await _attachAuth(request);
      final response = await request.close().timeout(const Duration(seconds: 12));
      final bodyBytes = await response.fold<List<int>>(<int>[], (acc, e) => acc..addAll(e));
      final decoded = _decodeJson(response.statusCode, bodyBytes);

      return _billingStatusFromDecoded(decoded);
    } finally {
      client.close(force: true);
    }
  }

  Future<CheckoutSession> createSubscribeSession({
    required String billingEmail,
  }) async {
    final base = _apiBaseUri;
    if (base == null) {
      throw StateError('BillingService is not configured.');
    }

    final client = HttpClient();
    try {
      final request = await client.postUrl(_endpoint(base, 'billing/subscribe-session')).timeout(const Duration(seconds: 8));
      request.headers.contentType = ContentType.json;
      await _attachAuth(request);
      request.add(utf8.encode(jsonEncode({
        'billingEmail': billingEmail,
      })));
      final response = await request.close().timeout(const Duration(seconds: 12));
      final bodyBytes = await response.fold<List<int>>(<int>[], (acc, e) => acc..addAll(e));
      final decoded = _decodeJson(response.statusCode, bodyBytes);
      final checkoutUrl = Uri.tryParse((decoded['checkoutUrl'] ?? '').toString().trim());
      if (checkoutUrl == null) {
        throw const BillingServiceException('Checkout URL is missing.');
      }
      return CheckoutSession(
        checkoutUrl: checkoutUrl,
        txRef: (decoded['txRef'] ?? '').toString(),
        amountNaira: int.tryParse((decoded['amountNaira'] ?? '1000').toString()) ?? 1000,
      );
    } finally {
      client.close(force: true);
    }
  }

  Map _decodeJson(int statusCode, List<int> bodyBytes) {
    final text = utf8.decode(bodyBytes, allowMalformed: true);
    dynamic decoded;
    try {
      decoded = text.trim().isEmpty ? <String, dynamic>{} : jsonDecode(text);
    } catch (_) {
      throw BillingServiceException('Invalid billing response from the server.');
    }
    if (statusCode < 200 || statusCode >= 300) {
      if (decoded is Map && decoded['error'] != null) {
        throw BillingServiceException(decoded['error'].toString());
      }
      throw BillingServiceException('Billing request failed with status $statusCode.');
    }
    if (decoded is! Map) {
      throw BillingServiceException('Invalid billing response from the server.');
    }
    return decoded;
  }

  Future<BillingStatus> cancelSubscription() async {
    final base = _apiBaseUri;
    if (base == null) {
      throw StateError('BillingService is not configured.');
    }

    final client = HttpClient();
    try {
      final request = await client.postUrl(_endpoint(base, 'billing/cancel')).timeout(const Duration(seconds: 8));
      request.headers.contentType = ContentType.json;
      await _attachAuth(request);
      request.add(utf8.encode('{}'));
      final response = await request.close().timeout(const Duration(seconds: 12));
      final bodyBytes = await response.fold<List<int>>(<int>[], (acc, e) => acc..addAll(e));
      final decoded = _decodeJson(response.statusCode, bodyBytes);
      return _billingStatusFromDecoded(decoded);
    } finally {
      client.close(force: true);
    }
  }

  Future<BillingStatus> refreshSubscription() async {
    final base = _apiBaseUri;
    if (base == null) {
      throw StateError('BillingService is not configured.');
    }

    final client = HttpClient();
    try {
      final request = await client.postUrl(_endpoint(base, 'billing/refresh')).timeout(const Duration(seconds: 8));
      request.headers.contentType = ContentType.json;
      await _attachAuth(request);
      request.add(utf8.encode('{}'));
      final response = await request.close().timeout(const Duration(seconds: 12));
      final bodyBytes = await response.fold<List<int>>(<int>[], (acc, e) => acc..addAll(e));
      final decoded = _decodeJson(response.statusCode, bodyBytes);
      return _billingStatusFromDecoded(decoded);
    } finally {
      client.close(force: true);
    }
  }

  BillingStatus _billingStatusFromDecoded(Map decoded) {
    int asInt(Object? value, {int? fallback}) {
      if (value is int) return value;
      if (value is num) return value.toInt();
      return int.tryParse((value ?? '').toString()) ?? (fallback ?? 0);
    }

    return BillingStatus(
      status: (decoded['status'] ?? 'inactive').toString(),
      billingEmail: (decoded['billingEmail'] as String?)?.trim(),
      hasActiveSubscription: decoded['hasActiveSubscription'] == true,
      hasSubscriptionAccess: decoded['hasSubscriptionAccess'] == true,
      currentPeriodEnd: decoded['currentPeriodEnd'] == null ? null : asInt(decoded['currentPeriodEnd']),
      startedAt: decoded['startedAt'] == null ? null : asInt(decoded['startedAt']),
      cancelledAt: decoded['cancelledAt'] == null ? null : asInt(decoded['cancelledAt']),
      amountNaira: asInt(decoded['amountNaira'], fallback: 1000),
    );
  }

  Uri _endpoint(Uri base, String pathSegment) {
    final path = base.path.endsWith('/') ? '${base.path}$pathSegment' : '${base.path}/$pathSegment';
    return base.replace(path: path);
  }
}
