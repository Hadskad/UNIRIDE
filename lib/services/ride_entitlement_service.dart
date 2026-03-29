import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:firebase_auth/firebase_auth.dart';
import 'package:flutter/foundation.dart';

class RideEntitlement {
  const RideEntitlement({
    required this.completedRides,
    required this.freeRideLimit,
    required this.remainingFreeRides,
    required this.blocked,
    required this.paywallDisabled,
    required this.hasActiveSubscription,
    required this.subscriptionStatus,
    required this.billingMonthlyAmountNaira,
  });

  final int completedRides;
  final int freeRideLimit;
  final int remainingFreeRides;
  final bool blocked;
  final bool paywallDisabled;
  final bool hasActiveSubscription;
  final String subscriptionStatus;
  final int billingMonthlyAmountNaira;
}

class RideEntitlementService extends ChangeNotifier {
  RideEntitlementService({
    required Uri? apiBaseUri,
    FirebaseAuth? auth,
  })  : _apiBaseUri = apiBaseUri,
        _auth = auth;

  final Uri? _apiBaseUri;
  final FirebaseAuth? _auth;

  RideEntitlement? _entitlement;
  bool _loading = false;
  String? _error;

  RideEntitlement? get entitlement => _entitlement;
  bool get isLoading => _loading;
  String? get error => _error;
  bool get isBlocked => _entitlement?.blocked ?? false;
  bool get isConfigured => _apiBaseUri != null;

  Future<RideEntitlement?> refresh() async {
    final base = _apiBaseUri;
    if (base == null) return _entitlement;

    _loading = true;
    _error = null;
    notifyListeners();

    final client = HttpClient();
    try {
      final request = await client.getUrl(_rideEntitlementEndpoint(base)).timeout(const Duration(seconds: 8));
      await _attachAuth(request);
      final response = await request.close().timeout(const Duration(seconds: 12));
      final bodyBytes = await response.fold<List<int>>(<int>[], (acc, e) => acc..addAll(e));
      if (response.statusCode < 200 || response.statusCode >= 300) {
        throw HttpException('Backend returned ${response.statusCode}.');
      }

      final decoded = jsonDecode(utf8.decode(bodyBytes, allowMalformed: true));
      if (decoded is! Map) {
        throw const FormatException('Invalid entitlement payload.');
      }

      int asInt(Object? value, {int fallback = 0}) {
        if (value is int) return value;
        if (value is num) return value.toInt();
        return int.tryParse((value ?? '').toString()) ?? fallback;
      }

      final next = RideEntitlement(
        completedRides: asInt(decoded['completedRides']),
        freeRideLimit: asInt(decoded['freeRideLimit']),
        remainingFreeRides: asInt(decoded['remainingFreeRides']),
        blocked: decoded['blocked'] == true,
        paywallDisabled: decoded['paywallDisabled'] == true,
        hasActiveSubscription: decoded['hasActiveSubscription'] == true,
        subscriptionStatus: (decoded['subscriptionStatus'] ?? 'inactive').toString(),
        billingMonthlyAmountNaira: asInt(decoded['billingMonthlyAmountNaira'], fallback: 1000),
      );

      _entitlement = next;
      return next;
    } on TimeoutException catch (e) {
      _error = '$e';
      return _entitlement;
    } on SocketException catch (e) {
      _error = '$e';
      return _entitlement;
    } on HttpException catch (e) {
      _error = '$e';
      return _entitlement;
    } on FormatException catch (e) {
      _error = '$e';
      return _entitlement;
    } finally {
      _loading = false;
      notifyListeners();
      client.close(force: true);
    }
  }

  void clear() {
    if (_entitlement == null && _error == null && !_loading) return;
    _entitlement = null;
    _error = null;
    _loading = false;
    notifyListeners();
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

  Uri _rideEntitlementEndpoint(Uri base) {
    final path = base.path.endsWith('/') ? '${base.path}ride-entitlement' : '${base.path}/ride-entitlement';
    return base.replace(path: path);
  }
}
