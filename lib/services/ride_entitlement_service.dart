import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:firebase_auth/firebase_auth.dart';
import 'package:flutter/foundation.dart';

const kRideEntitlementFreshnessWindow = Duration(seconds: 30);

typedef RideEntitlementFetcher =
    Future<Map<String, Object?>> Function(Uri endpoint);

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
    RideEntitlementFetcher? fetcher,
    DateTime Function()? clock,
    String? Function()? currentUserIdProvider,
    Duration freshnessWindow = kRideEntitlementFreshnessWindow,
  }) : _apiBaseUri = apiBaseUri,
       _auth = auth,
       _fetcher = fetcher,
       _clock = clock ?? DateTime.now,
       _currentUserIdProvider = currentUserIdProvider,
       _freshnessWindow = freshnessWindow;

  final Uri? _apiBaseUri;
  final FirebaseAuth? _auth;
  final RideEntitlementFetcher? _fetcher;
  final DateTime Function() _clock;
  final String? Function()? _currentUserIdProvider;
  final Duration _freshnessWindow;

  RideEntitlement? _entitlement;
  bool _loading = false;
  String? _error;
  DateTime? _lastSuccessfulRefreshAt;
  String? _cachedUserId;
  Future<RideEntitlement?>? _inFlightRefresh;
  bool _inFlightIsForced = false;
  String? _inFlightUserId;
  int _refreshGeneration = 0;

  RideEntitlement? get entitlement => _entitlement;
  bool get isLoading => _loading;
  String? get error => _error;
  bool get isBlocked => _entitlement?.blocked ?? false;
  bool get isConfigured => _apiBaseUri != null;

  Future<RideEntitlement?> refresh({bool force = false}) async {
    final base = _apiBaseUri;
    if (base == null) return _entitlement;

    final currentUserId = _currentUserId;
    if (_hasCachedDifferentUser(currentUserId)) {
      _discardCachedAndInFlight();
    }

    if (!force && _hasFreshEntitlement(currentUserId)) {
      return _entitlement;
    }

    final inFlight = _inFlightRefresh;
    if (inFlight != null) {
      if (_inFlightUserId != currentUserId) {
        _discardCachedAndInFlight();
      } else if (!force || _inFlightIsForced) {
        return inFlight;
      } else {
        await inFlight;
        if (_hasCachedDifferentUser(currentUserId)) {
          _discardCachedAndInFlight();
        }
      }
    }

    final nextInFlight = _inFlightRefresh;
    if (nextInFlight != null) {
      if (!force || _inFlightIsForced) {
        return nextInFlight;
      }
    }

    return _startRefresh(base, currentUserId, force: force);
  }

  Future<RideEntitlement?> _startRefresh(
    Uri base,
    String? userId, {
    required bool force,
  }) {
    final generation = _refreshGeneration;
    final request = _fetchAndStore(base, userId, generation);
    _inFlightRefresh = request;
    _inFlightIsForced = force;
    _inFlightUserId = userId;
    return request.whenComplete(() {
      if (identical(_inFlightRefresh, request)) {
        _inFlightRefresh = null;
        _inFlightIsForced = false;
        _inFlightUserId = null;
      }
    });
  }

  Future<RideEntitlement?> _fetchAndStore(
    Uri base,
    String? userId,
    int generation,
  ) async {
    _loading = true;
    _error = null;
    notifyListeners();

    try {
      final decoded = await _fetchPayload(_rideEntitlementEndpoint(base));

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
        subscriptionStatus: (decoded['subscriptionStatus'] ?? 'inactive')
            .toString(),
        billingMonthlyAmountNaira: asInt(
          decoded['billingMonthlyAmountNaira'],
          fallback: 1000,
        ),
      );

      if (generation != _refreshGeneration || userId != _currentUserId) {
        return _entitlement;
      }

      _entitlement = next;
      _cachedUserId = userId;
      _lastSuccessfulRefreshAt = _clock();
      return next;
    } on TimeoutException catch (e) {
      if (generation == _refreshGeneration) _error = '$e';
      return _entitlement;
    } on SocketException catch (e) {
      if (generation == _refreshGeneration) _error = '$e';
      return _entitlement;
    } on HttpException catch (e) {
      if (generation == _refreshGeneration) _error = '$e';
      return _entitlement;
    } on FormatException catch (e) {
      if (generation == _refreshGeneration) _error = '$e';
      return _entitlement;
    } on Exception catch (e) {
      if (generation == _refreshGeneration) _error = '$e';
      return _entitlement;
    } finally {
      if (generation == _refreshGeneration) {
        _loading = false;
        notifyListeners();
      }
    }
  }

  void clear() {
    if (_entitlement == null &&
        _error == null &&
        !_loading &&
        _lastSuccessfulRefreshAt == null &&
        _cachedUserId == null &&
        _inFlightRefresh == null) {
      return;
    }
    _discardCachedAndInFlight();
    notifyListeners();
  }

  void _discardCachedAndInFlight() {
    _refreshGeneration++;
    _clearCachedEntitlement();
    _inFlightRefresh = null;
    _inFlightIsForced = false;
    _inFlightUserId = null;
  }

  void _clearCachedEntitlement() {
    _entitlement = null;
    _error = null;
    _loading = false;
    _lastSuccessfulRefreshAt = null;
    _cachedUserId = null;
  }

  bool _hasCachedDifferentUser(String? currentUserId) {
    return _entitlement != null && _cachedUserId != currentUserId;
  }

  bool _hasFreshEntitlement(String? currentUserId) {
    final lastSuccessfulRefreshAt = _lastSuccessfulRefreshAt;
    if (_entitlement == null ||
        lastSuccessfulRefreshAt == null ||
        _cachedUserId != currentUserId) {
      return false;
    }
    return _clock().difference(lastSuccessfulRefreshAt) < _freshnessWindow;
  }

  String? get _currentUserId {
    final provider = _currentUserIdProvider;
    if (provider != null) return provider();
    return _auth?.currentUser?.uid;
  }

  Future<Map<String, Object?>> _fetchPayload(Uri endpoint) async {
    final fetcher = _fetcher;
    if (fetcher != null) return fetcher(endpoint);

    final client = HttpClient();
    try {
      final request = await client
          .getUrl(endpoint)
          .timeout(const Duration(seconds: 8));
      await _attachAuth(request);
      final response = await request.close().timeout(
        const Duration(seconds: 12),
      );
      final bodyBytes = await response.fold<List<int>>(
        <int>[],
        (acc, e) => acc..addAll(e),
      );
      if (response.statusCode < 200 || response.statusCode >= 300) {
        throw HttpException('Backend returned ${response.statusCode}.');
      }

      final decoded = jsonDecode(utf8.decode(bodyBytes, allowMalformed: true));
      if (decoded is! Map) {
        throw const FormatException('Invalid entitlement payload.');
      }
      return Map<String, Object?>.from(decoded);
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

  Uri _rideEntitlementEndpoint(Uri base) {
    final path = base.path.endsWith('/')
        ? '${base.path}ride-entitlement'
        : '${base.path}/ride-entitlement';
    return base.replace(path: path);
  }
}
