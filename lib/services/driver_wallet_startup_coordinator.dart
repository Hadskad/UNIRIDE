import 'dart:async';

import 'package:flutter/foundation.dart';

import 'driver_payment_qr_service.dart';
import 'local_storage.dart';
import 'wallet_read_model_service.dart';

enum DriverWalletStartupPhase {
  idle,
  resolvingCache,
  loadingRemote,
  ready,
  error,
}

enum DriverWalletGateReleaseReason { ready, timeout, userIntent, sessionReset }

@immutable
class DriverWalletStartupState {
  const DriverWalletStartupState({
    required this.phase,
    required this.userId,
    required this.surface,
    required this.qrResult,
    required this.cacheLookupComplete,
    required this.walletServerConfirmed,
    required this.qrServerConfirmed,
    required this.qrRefreshing,
    required this.lastServerConfirmedAt,
    required this.walletError,
    required this.qrError,
    required this.gateReleased,
    required this.gateReleaseReason,
  });

  factory DriverWalletStartupState.idle() {
    return const DriverWalletStartupState(
      phase: DriverWalletStartupPhase.idle,
      userId: null,
      surface: null,
      qrResult: null,
      cacheLookupComplete: false,
      walletServerConfirmed: false,
      qrServerConfirmed: false,
      qrRefreshing: false,
      lastServerConfirmedAt: null,
      walletError: null,
      qrError: null,
      gateReleased: false,
      gateReleaseReason: null,
    );
  }

  final DriverWalletStartupPhase phase;
  final String? userId;
  final DriverWalletSurfaceSnapshot? surface;
  final DriverPaymentQrLookupResult? qrResult;
  final bool cacheLookupComplete;
  final bool walletServerConfirmed;
  final bool qrServerConfirmed;
  final bool qrRefreshing;
  final DateTime? lastServerConfirmedAt;
  final String? walletError;
  final String? qrError;
  final bool gateReleased;
  final DriverWalletGateReleaseReason? gateReleaseReason;

  bool get hasUsableWallet => surface != null;
  bool get hasQrState => qrResult != null;
  bool get walletSettled => hasUsableWallet || walletError != null;
  bool get qrSettled => hasQrState || qrError != null;
  bool get prioritySettled => walletSettled && qrSettled;
  bool get isShowingCachedWallet => hasUsableWallet && !walletServerConfirmed;

  DriverWalletStartupState copyWith({
    DriverWalletStartupPhase? phase,
    Object? userId = _unset,
    Object? surface = _unset,
    Object? qrResult = _unset,
    bool? cacheLookupComplete,
    bool? walletServerConfirmed,
    bool? qrServerConfirmed,
    bool? qrRefreshing,
    Object? lastServerConfirmedAt = _unset,
    Object? walletError = _unset,
    Object? qrError = _unset,
    bool? gateReleased,
    Object? gateReleaseReason = _unset,
  }) {
    return DriverWalletStartupState(
      phase: phase ?? this.phase,
      userId: identical(userId, _unset) ? this.userId : userId as String?,
      surface: identical(surface, _unset)
          ? this.surface
          : surface as DriverWalletSurfaceSnapshot?,
      qrResult: identical(qrResult, _unset)
          ? this.qrResult
          : qrResult as DriverPaymentQrLookupResult?,
      cacheLookupComplete: cacheLookupComplete ?? this.cacheLookupComplete,
      walletServerConfirmed:
          walletServerConfirmed ?? this.walletServerConfirmed,
      qrServerConfirmed: qrServerConfirmed ?? this.qrServerConfirmed,
      qrRefreshing: qrRefreshing ?? this.qrRefreshing,
      lastServerConfirmedAt: identical(lastServerConfirmedAt, _unset)
          ? this.lastServerConfirmedAt
          : lastServerConfirmedAt as DateTime?,
      walletError: identical(walletError, _unset)
          ? this.walletError
          : walletError as String?,
      qrError: identical(qrError, _unset) ? this.qrError : qrError as String?,
      gateReleased: gateReleased ?? this.gateReleased,
      gateReleaseReason: identical(gateReleaseReason, _unset)
          ? this.gateReleaseReason
          : gateReleaseReason as DriverWalletGateReleaseReason?,
    );
  }
}

class DriverWalletStartupCoordinator extends ChangeNotifier {
  DriverWalletStartupCoordinator({
    required WalletReadModelService walletReadModel,
    required DriverPaymentQrService qrService,
    required LocalStorage storage,
    this.cacheLookupTimeout = const Duration(milliseconds: 750),
    this.gateTimeout = const Duration(seconds: 5),
    DateTime Function()? now,
    this.onMilestone,
  }) : _walletReadModel = walletReadModel,
       _qrService = qrService,
       _storage = storage,
       _now = now ?? DateTime.now;

  static const _cacheMarkerPrefix = 'driver_wallet_surface_sync_v1';
  static const _cacheMarkerVersion = 1;

  final WalletReadModelService _walletReadModel;
  final DriverPaymentQrService _qrService;
  final LocalStorage _storage;
  final DateTime Function() _now;
  final Duration cacheLookupTimeout;
  final Duration gateTimeout;
  final void Function(String)? onMilestone;

  DriverWalletStartupState _state = DriverWalletStartupState.idle();
  DriverWalletStartupState get state => _state;

  StreamSubscription<DriverWalletSurfaceSnapshot>? _walletSubscription;
  final List<Completer<DriverWalletGateReleaseReason>> _gateWaiters = [];
  Timer? _cacheTimer;
  Timer? _gateTimer;
  int _generation = 0;
  int? _qrLoadGeneration;
  bool _walletInitialResolved = false;
  bool _qrCacheResolved = false;
  bool _trustedCacheMarker = false;
  bool _pendingUserIntent = false;
  bool _disposed = false;

  void startForDriver(String uid, {bool force = false}) {
    final normalizedUid = uid.trim();
    if (_disposed || normalizedUid.isEmpty) return;
    if (!force &&
        _state.userId == normalizedUid &&
        _state.phase != DriverWalletStartupPhase.idle) {
      return;
    }

    _beginSession(normalizedUid);
  }

  void retry() {
    refreshWallet();
    refreshQr();
  }

  Future<DriverWalletGateReleaseReason> waitUntilPriorityReleased() {
    final reason = _state.gateReleaseReason;
    if (_state.gateReleased && reason != null) return Future.value(reason);
    final waiter = Completer<DriverWalletGateReleaseReason>();
    _gateWaiters.add(waiter);
    return waiter.future;
  }

  void releaseForUserIntent() {
    if (_disposed) return;
    if (_state.userId == null ||
        _state.phase == DriverWalletStartupPhase.idle) {
      _pendingUserIntent = true;
      return;
    }
    _completeCacheLookup();
    _releaseGate(DriverWalletGateReleaseReason.userIntent);
  }

  void refreshQr() {
    final uid = _state.userId;
    if (_disposed ||
        uid == null ||
        _state.qrRefreshing ||
        _qrLoadGeneration == _generation) {
      return;
    }
    unawaited(_loadQr(_generation, uid));
  }

  void refreshWallet() {
    final uid = _state.userId;
    if (_disposed || uid == null) return;
    unawaited(_walletSubscription?.cancel());
    _walletSubscription = null;
    _setState(
      _state.copyWith(
        walletError: null,
        phase: DriverWalletStartupPhase.loadingRemote,
      ),
    );
    _subscribeWallet(_generation, uid);
  }

  void recordGeneratedQr(DriverPaymentQr qr) {
    if (_disposed || qr.driverId != _state.userId) return;
    _setState(
      _state.copyWith(
        qrResult: DriverPaymentQrLookupResult.available(qr),
        qrServerConfirmed: true,
        qrRefreshing: false,
        qrError: null,
      ),
    );
    _maybeReleaseGate();
  }

  void recordQrResult(
    DriverPaymentQrLookupResult result, {
    required String expectedUserId,
  }) {
    if (_disposed || _state.userId != expectedUserId) return;
    _setState(
      _state.copyWith(
        qrResult: result,
        qrServerConfirmed: true,
        qrRefreshing: false,
        qrError: null,
      ),
    );
    _maybeReleaseGate();
  }

  void resetSession() {
    if (_disposed && _state.phase == DriverWalletStartupPhase.idle) return;
    if (_state.phase == DriverWalletStartupPhase.idle &&
        _walletSubscription == null &&
        _cacheTimer == null &&
        _gateTimer == null) {
      _pendingUserIntent = false;
      return;
    }
    _generation++;
    _walletSubscription?.cancel();
    _walletSubscription = null;
    _cacheTimer?.cancel();
    _gateTimer?.cancel();
    _cacheTimer = null;
    _gateTimer = null;
    _walletInitialResolved = false;
    _qrCacheResolved = false;
    _trustedCacheMarker = false;
    _pendingUserIntent = false;
    _qrLoadGeneration = null;
    _completeWaiters(DriverWalletGateReleaseReason.sessionReset);
    _setState(DriverWalletStartupState.idle());
  }

  void _beginSession(String uid) {
    final releaseForPendingUserIntent = _pendingUserIntent;
    resetSession();
    _generation++;
    final generation = _generation;
    final marker = _readCacheMarker(uid);
    final parsedConfirmedAt = DateTime.tryParse(
      (marker?['confirmedAt'] ?? '').toString(),
    );
    _trustedCacheMarker =
        marker?['version'] == _cacheMarkerVersion && parsedConfirmedAt != null;
    if (marker != null && !_trustedCacheMarker) {
      unawaited(_removeCacheMarker(_cacheMarkerKey(uid)));
    }
    final lastConfirmedAt = _trustedCacheMarker ? parsedConfirmedAt : null;

    _setState(
      DriverWalletStartupState.idle().copyWith(
        phase: DriverWalletStartupPhase.resolvingCache,
        userId: uid,
        lastServerConfirmedAt: lastConfirmedAt,
      ),
    );
    onMilestone?.call('driver wallet priority start');

    _cacheTimer = Timer(cacheLookupTimeout, () {
      if (!_isCurrent(generation)) return;
      _completeCacheLookup();
    });
    _gateTimer = Timer(gateTimeout, () {
      if (!_isCurrent(generation)) return;
      _completeCacheLookup();
      _releaseGate(DriverWalletGateReleaseReason.timeout);
    });

    _subscribeWallet(generation, uid);
    unawaited(_loadQr(generation, uid));
    if (releaseForPendingUserIntent) {
      _completeCacheLookup();
      _releaseGate(DriverWalletGateReleaseReason.userIntent);
    }
  }

  void _subscribeWallet(int generation, String uid) {
    try {
      _walletSubscription = _walletReadModel.watchCurrentDriverSurface().listen(
        (snapshot) => _handleWalletSnapshot(generation, uid, snapshot),
        onError: (Object error, StackTrace stackTrace) {
          _handleWalletError(generation, error);
        },
      );
    } catch (error) {
      _handleWalletError(generation, error);
    }
  }

  void _handleWalletSnapshot(
    int generation,
    String uid,
    DriverWalletSurfaceSnapshot snapshot,
  ) {
    if (!_isCurrent(generation)) return;
    _walletInitialResolved = true;

    if (snapshot.userId != uid) {
      _setState(
        _state.copyWith(
          walletError: 'Wallet session is unavailable.',
          phase: DriverWalletStartupPhase.error,
        ),
      );
      _finishCacheLookupIfResolved();
      _maybeReleaseGate();
      return;
    }

    final serverConfirmed = snapshot.isServerConfirmed;
    final trustedCachedSnapshot =
        !serverConfirmed &&
        _trustedCacheMarker &&
        snapshot.balance.exists &&
        snapshot.balance.state == WalletReadModelState.ready;
    if (serverConfirmed || trustedCachedSnapshot) {
      _setState(
        _state.copyWith(
          surface: snapshot,
          walletServerConfirmed: serverConfirmed,
          walletError: null,
          phase: serverConfirmed
              ? DriverWalletStartupPhase.ready
              : DriverWalletStartupPhase.loadingRemote,
        ),
      );
    }

    if (serverConfirmed) {
      final confirmedAt = _now().toUtc();
      _trustedCacheMarker = true;
      _setState(
        _state.copyWith(
          lastServerConfirmedAt: confirmedAt,
          walletServerConfirmed: true,
        ),
      );
      unawaited(_writeCacheMarker(uid, confirmedAt));
      onMilestone?.call('driver wallet server confirmed');
    } else if (trustedCachedSnapshot) {
      onMilestone?.call('driver wallet cache ready');
    }

    _finishCacheLookupIfResolved();
    _maybeReleaseGate();
  }

  void _handleWalletError(int generation, Object error) {
    if (!_isCurrent(generation)) return;
    _walletInitialResolved = true;
    _setState(
      _state.copyWith(
        walletError: 'Unable to refresh wallet data.',
        walletServerConfirmed: false,
        phase: _state.hasUsableWallet
            ? DriverWalletStartupPhase.loadingRemote
            : DriverWalletStartupPhase.error,
      ),
    );
    _finishCacheLookupIfResolved();
    _maybeReleaseGate();
  }

  Future<void> _loadQr(int generation, String uid) async {
    if (!_isCurrent(generation) || _qrLoadGeneration == generation) return;
    _qrLoadGeneration = generation;
    try {
      try {
        final cached = await _qrService.readCachedForCurrentDriver();
        if (!_isCurrent(generation)) return;
        if (cached != null && cached.driverId == uid && cached.canDisplayQr) {
          _setState(
            _state.copyWith(
              qrResult: DriverPaymentQrLookupResult.available(cached),
              qrError: null,
            ),
          );
          onMilestone?.call('driver QR cache ready');
        }
      } catch (_) {
        // A malformed or unavailable local QR must not block remote recovery.
      } finally {
        if (_isCurrent(generation)) {
          _qrCacheResolved = true;
          _finishCacheLookupIfResolved();
          _maybeReleaseGate();
        }
      }

      if (!_isCurrent(generation)) return;
      _setState(_state.copyWith(qrRefreshing: true, qrError: null));
      try {
        final result = await _qrService.refreshForCurrentDriver();
        if (!_isCurrent(generation)) return;
        _setState(
          _state.copyWith(
            qrResult: result,
            qrServerConfirmed: true,
            qrRefreshing: false,
            qrError: null,
          ),
        );
        onMilestone?.call('driver QR server confirmed');
      } on DriverPaymentQrServiceException catch (error) {
        if (!_isCurrent(generation)) return;
        _setState(_state.copyWith(qrRefreshing: false, qrError: error.message));
      } catch (_) {
        if (!_isCurrent(generation)) return;
        _setState(
          _state.copyWith(
            qrRefreshing: false,
            qrError: 'Unable to refresh driver QR code.',
          ),
        );
      }
      _maybeReleaseGate();
    } finally {
      if (_qrLoadGeneration == generation) _qrLoadGeneration = null;
    }
  }

  void _finishCacheLookupIfResolved() {
    if (_walletInitialResolved && _qrCacheResolved) _completeCacheLookup();
  }

  void _completeCacheLookup() {
    if (_state.cacheLookupComplete) return;
    _cacheTimer?.cancel();
    _cacheTimer = null;
    _setState(_state.copyWith(cacheLookupComplete: true));
    onMilestone?.call('driver wallet cache lookup complete');
  }

  void _maybeReleaseGate() {
    if (_state.prioritySettled) {
      _releaseGate(DriverWalletGateReleaseReason.ready);
    }
  }

  void _releaseGate(DriverWalletGateReleaseReason reason) {
    if (_state.gateReleased) return;
    _gateTimer?.cancel();
    _gateTimer = null;
    _setState(
      _state.copyWith(
        gateReleased: true,
        gateReleaseReason: reason,
        phase: _state.prioritySettled
            ? DriverWalletStartupPhase.ready
            : _state.phase,
      ),
    );
    onMilestone?.call('driver wallet priority released (${reason.name})');
    _completeWaiters(reason);
  }

  bool _isCurrent(int generation) => !_disposed && generation == _generation;

  void _completeWaiters(DriverWalletGateReleaseReason reason) {
    final waiters = List<Completer<DriverWalletGateReleaseReason>>.of(
      _gateWaiters,
    );
    _gateWaiters.clear();
    for (final waiter in waiters) {
      if (!waiter.isCompleted) waiter.complete(reason);
    }
  }

  void _setState(DriverWalletStartupState next) {
    if (_disposed) return;
    _state = next;
    notifyListeners();
  }

  String _cacheMarkerKey(String uid) => '$_cacheMarkerPrefix.$uid';

  Map<String, dynamic>? _readCacheMarker(String uid) {
    final key = _cacheMarkerKey(uid);
    try {
      return _storage.getJsonMap(key);
    } catch (_) {
      unawaited(_removeCacheMarker(key));
      return null;
    }
  }

  Future<void> _writeCacheMarker(String uid, DateTime confirmedAt) async {
    try {
      await _storage.setJsonMap(_cacheMarkerKey(uid), {
        'version': _cacheMarkerVersion,
        'confirmedAt': confirmedAt.toIso8601String(),
      });
    } catch (_) {
      // Cache metadata is an optimization and must never fail app startup.
    }
  }

  Future<void> _removeCacheMarker(String key) async {
    try {
      await _storage.remove(key);
    } catch (_) {
      // A corrupt optional marker can be ignored if storage cleanup fails.
    }
  }

  @override
  void dispose() {
    if (_disposed) return;
    _disposed = true;
    _generation++;
    _walletSubscription?.cancel();
    _walletSubscription = null;
    _cacheTimer?.cancel();
    _gateTimer?.cancel();
    _cacheTimer = null;
    _gateTimer = null;
    _qrLoadGeneration = null;
    _completeWaiters(DriverWalletGateReleaseReason.sessionReset);
    super.dispose();
  }
}

const Object _unset = Object();
