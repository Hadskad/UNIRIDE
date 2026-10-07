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

enum _DriverWalletSourceKind { balance, activity }

@immutable
class DriverWalletStartupState {
  const DriverWalletStartupState({
    required this.phase,
    required this.userId,
    required this.balance,
    required this.activity,
    required this.qrResult,
    required this.qrServerConfirmed,
    required this.qrRefreshing,
    required this.lastServerConfirmedAt,
    required this.balanceError,
    required this.activityError,
    required this.qrError,
    required this.activityVisible,
    required this.activitySubscribed,
    required this.gateReleased,
    required this.gateReleaseReason,
  });

  factory DriverWalletStartupState.idle() => const DriverWalletStartupState(
    phase: DriverWalletStartupPhase.idle,
    userId: null,
    balance: null,
    activity: null,
    qrResult: null,
    qrServerConfirmed: false,
    qrRefreshing: false,
    lastServerConfirmedAt: null,
    balanceError: null,
    activityError: null,
    qrError: null,
    activityVisible: false,
    activitySubscribed: false,
    gateReleased: false,
    gateReleaseReason: null,
  );

  final DriverWalletStartupPhase phase;
  final String? userId;
  final DriverWalletSourceSnapshot<WalletBalanceReadModel>? balance;
  final DriverWalletSourceSnapshot<DriverWalletActivityReadModel>? activity;
  final DriverPaymentQrLookupResult? qrResult;
  final bool qrServerConfirmed;
  final bool qrRefreshing;
  final DateTime? lastServerConfirmedAt;
  final String? balanceError;
  final String? activityError;
  final String? qrError;
  final bool activityVisible;
  final bool activitySubscribed;
  final bool gateReleased;
  final DriverWalletGateReleaseReason? gateReleaseReason;

  bool get cacheLookupComplete => userId != null;
  bool get hasQrState => qrResult != null;
  bool get hasUsableWallet => balance != null || activity != null;
  bool get balanceServerConfirmed => balance?.isServerConfirmed == true;
  bool get activityServerConfirmed => activity?.isServerConfirmed == true;
  bool get paymentsServerConfirmed => activityServerConfirmed;
  bool get depositsServerConfirmed => activityServerConfirmed;
  bool get withdrawalsServerConfirmed => activityServerConfirmed;
  bool get walletServerConfirmed =>
      balanceServerConfirmed && activityServerConfirmed;
  bool get prioritySettled =>
      (balance != null || balanceError != null) &&
      (activity != null || activityError != null);
  bool get isShowingCachedWallet => hasUsableWallet && !walletServerConfirmed;
  String? get walletError => balanceError ?? activityError;
  String? get paymentsError => activityError;
  String? get depositsError => activityError;
  String? get withdrawalsError => activityError;
  bool get depositsCurrent => activity != null;
  bool get withdrawalsCurrent => activity != null;

  List<WalletTransactionReadModel> get transactions =>
      activity?.value.transactions ?? const [];
  List<WalletWithdrawalReadModel> get withdrawalItems =>
      activity?.value.withdrawals ?? const [];
  List<QrPaymentReadModel> get paymentReceipts =>
      activity?.value.receipts ?? const [];

  DriverWalletSourceSnapshot<DriverReceivedPaymentsReadModel>?
  get receivedPayments {
    final snapshot = activity;
    if (snapshot == null) return null;
    return DriverWalletSourceSnapshot<DriverReceivedPaymentsReadModel>(
      userId: snapshot.userId,
      value: DriverReceivedPaymentsReadModel(
        transactions: List.unmodifiable(
          snapshot.value.transactions.where(
            (item) => item.kind == WalletTransactionKind.qrPaymentReceived,
          ),
        ),
        receipts: snapshot.value.receipts,
      ),
      freshness: snapshot.freshness,
      hasPendingWrites: snapshot.hasPendingWrites,
    );
  }

  DriverWalletSourceSnapshot<List<WalletTransactionReadModel>>? get deposits {
    final snapshot = activity;
    if (snapshot == null) return null;
    return DriverWalletSourceSnapshot<List<WalletTransactionReadModel>>(
      userId: snapshot.userId,
      value: List.unmodifiable(
        snapshot.value.transactions.where(
          (item) => item.kind == WalletTransactionKind.deposit,
        ),
      ),
      freshness: snapshot.freshness,
      hasPendingWrites: snapshot.hasPendingWrites,
    );
  }

  DriverWalletSourceSnapshot<DriverWithdrawalsReadModel>? get withdrawals {
    final snapshot = activity;
    if (snapshot == null) return null;
    return DriverWalletSourceSnapshot<DriverWithdrawalsReadModel>(
      userId: snapshot.userId,
      value: DriverWithdrawalsReadModel(
        transactions: List.unmodifiable(
          snapshot.value.transactions.where(
            (item) => item.kind == WalletTransactionKind.withdrawal,
          ),
        ),
        withdrawals: snapshot.value.withdrawals,
      ),
      freshness: snapshot.freshness,
      hasPendingWrites: snapshot.hasPendingWrites,
    );
  }

  bool get hasPendingWrites =>
      (balance?.hasPendingWrites ?? false) ||
      (activity?.hasPendingWrites ?? false);

  DriverWalletSurfaceSnapshot? get surface {
    if (!hasUsableWallet) return null;
    final resolvedUserId = userId;
    return DriverWalletSurfaceSnapshot(
      userId: resolvedUserId,
      balance:
          balance?.value ??
          (resolvedUserId == null
              ? WalletBalanceReadModel.unavailable()
              : WalletBalanceReadModel.fromMap(
                  userId: resolvedUserId,
                  exists: false,
                )),
      transactions: transactions,
      withdrawals: withdrawalItems,
      receivedPayments: paymentReceipts,
      freshness: walletServerConfirmed
          ? DriverWalletSurfaceFreshness.serverConfirmed
          : DriverWalletSurfaceFreshness.cached,
      hasPendingWrites: hasPendingWrites,
    );
  }

  DriverWalletStartupState copyWith({
    DriverWalletStartupPhase? phase,
    Object? userId = _unset,
    Object? balance = _unset,
    Object? activity = _unset,
    Object? qrResult = _unset,
    bool? qrServerConfirmed,
    bool? qrRefreshing,
    Object? lastServerConfirmedAt = _unset,
    Object? balanceError = _unset,
    Object? activityError = _unset,
    Object? qrError = _unset,
    bool? activityVisible,
    bool? activitySubscribed,
    bool? gateReleased,
    Object? gateReleaseReason = _unset,
  }) => DriverWalletStartupState(
    phase: phase ?? this.phase,
    userId: identical(userId, _unset) ? this.userId : userId as String?,
    balance: identical(balance, _unset)
        ? this.balance
        : balance as DriverWalletSourceSnapshot<WalletBalanceReadModel>?,
    activity: identical(activity, _unset)
        ? this.activity
        : activity
              as DriverWalletSourceSnapshot<DriverWalletActivityReadModel>?,
    qrResult: identical(qrResult, _unset)
        ? this.qrResult
        : qrResult as DriverPaymentQrLookupResult?,
    qrServerConfirmed: qrServerConfirmed ?? this.qrServerConfirmed,
    qrRefreshing: qrRefreshing ?? this.qrRefreshing,
    lastServerConfirmedAt: identical(lastServerConfirmedAt, _unset)
        ? this.lastServerConfirmedAt
        : lastServerConfirmedAt as DateTime?,
    balanceError: identical(balanceError, _unset)
        ? this.balanceError
        : balanceError as String?,
    activityError: identical(activityError, _unset)
        ? this.activityError
        : activityError as String?,
    qrError: identical(qrError, _unset) ? this.qrError : qrError as String?,
    activityVisible: activityVisible ?? this.activityVisible,
    activitySubscribed: activitySubscribed ?? this.activitySubscribed,
    gateReleased: gateReleased ?? this.gateReleased,
    gateReleaseReason: identical(gateReleaseReason, _unset)
        ? this.gateReleaseReason
        : gateReleaseReason as DriverWalletGateReleaseReason?,
  );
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

  static const _legacyCacheMarkerPrefix = 'driver_wallet_surface_sync_v1';
  static const _legacyCacheMarkerVersion = 1;
  static const _sourceCacheMarkerPrefix = 'driver_wallet_source_sync_v2';
  static const _sourceCacheMarkerVersion = 2;

  final WalletReadModelService _walletReadModel;
  final DriverPaymentQrService _qrService;
  final LocalStorage _storage;
  final DateTime Function() _now;
  final Duration cacheLookupTimeout;
  final Duration gateTimeout;
  final void Function(String)? onMilestone;

  DriverWalletStartupState _state = DriverWalletStartupState.idle();
  DriverWalletStartupState get state => _state;

  StreamSubscription<DriverWalletSourceSnapshot<WalletBalanceReadModel>>?
  _balanceSubscription;
  StreamSubscription<DriverWalletSourceSnapshot<DriverWalletActivityReadModel>>?
  _activitySubscription;
  final List<Completer<DriverWalletGateReleaseReason>> _gateWaiters = [];
  final Set<_DriverWalletSourceKind> _trustedSources = {};
  final Set<_DriverWalletSourceKind> _writtenMarkerSources = {};
  Timer? _gateTimer;
  Future<void> _listenerMutation = Future<void>.value();
  int _generation = 0;
  int _listenerEpoch = 0;
  int? _qrRefreshGeneration;
  bool _automaticQrRefreshAttempted = false;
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

  void setWalletVisible(bool visible) {
    if (_disposed || _state.activityVisible == visible) return;
    _setState(_state.copyWith(activityVisible: visible));
  }

  void retry() {
    refreshPriority();
    refreshQrForUserIntent();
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
    _releaseGate(DriverWalletGateReleaseReason.userIntent);
  }

  void refreshQr() {
    if (_state.balanceServerConfirmed) _startQrRefresh();
  }

  void refreshQrForUserIntent() {
    if (!_state.qrServerConfirmed) _startQrRefresh();
  }

  void refreshPriority() => _queueListenerReplacement();
  void refreshActivity() => _queueListenerReplacement();
  void refreshWallet() => refreshPriority();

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
  }

  void resetSession() {
    if (_disposed) return;
    _generation += 1;
    _listenerEpoch += 1;
    _gateTimer?.cancel();
    _gateTimer = null;
    _trustedSources.clear();
    _writtenMarkerSources.clear();
    _pendingUserIntent = false;
    _qrRefreshGeneration = null;
    _automaticQrRefreshAttempted = false;
    _completeWaiters(DriverWalletGateReleaseReason.sessionReset);
    final balance = _balanceSubscription;
    final activity = _activitySubscription;
    _balanceSubscription = null;
    _activitySubscription = null;
    _listenerMutation = _listenerMutation.then((_) async {
      await Future.wait<void>([
        if (balance != null) balance.cancel(),
        if (activity != null) activity.cancel(),
      ]);
    });
    _setState(DriverWalletStartupState.idle());
  }

  void _beginSession(String uid) {
    final releaseForPendingUserIntent = _pendingUserIntent;
    final activityVisible = _state.activityVisible;
    resetSession();
    _generation += 1;
    final generation = _generation;
    final lastConfirmedAt = _loadTrustedSources(uid);
    _setState(
      DriverWalletStartupState.idle().copyWith(
        phase: DriverWalletStartupPhase.resolvingCache,
        userId: uid,
        lastServerConfirmedAt: lastConfirmedAt,
        activityVisible: activityVisible,
      ),
    );
    onMilestone?.call('driver wallet priority start');
    _gateTimer = Timer(gateTimeout, () {
      if (_isCurrent(generation)) {
        _releaseGate(DriverWalletGateReleaseReason.timeout);
      }
    });
    _queueListenerReplacement();
    unawaited(_loadCachedQr(generation, uid));
    if (releaseForPendingUserIntent) {
      _releaseGate(DriverWalletGateReleaseReason.userIntent);
    }
  }

  void _queueListenerReplacement() {
    final generation = _generation;
    final uid = _state.userId;
    if (_disposed || uid == null) return;
    final epoch = ++_listenerEpoch;
    _listenerMutation = _listenerMutation
        .then((_) async {
          if (!_isCurrent(generation) || epoch != _listenerEpoch) return;
          final oldBalance = _balanceSubscription;
          final oldActivity = _activitySubscription;
          _balanceSubscription = null;
          _activitySubscription = null;
          await Future.wait<void>([
            if (oldBalance != null) oldBalance.cancel(),
            if (oldActivity != null) oldActivity.cancel(),
          ]);
          if (!_isCurrent(generation) || epoch != _listenerEpoch) return;
          _setState(
            _state.copyWith(
              balance: _state.balance?.asCached(),
              activity: _state.activity?.asCached(),
              balanceError: null,
              activityError: null,
              activitySubscribed: true,
              phase: DriverWalletStartupPhase.loadingRemote,
            ),
          );
          _subscribeBalance(generation, epoch, uid);
          _subscribeActivity(generation, epoch, uid);
        })
        .catchError((Object _) {
          if (_isCurrent(generation)) _handleActivityError(generation, epoch);
        });
  }

  void _subscribeBalance(int generation, int epoch, String uid) {
    try {
      _balanceSubscription = _walletReadModel
          .watchDriverBalance(uid)
          .listen(
            (snapshot) => _handleBalance(generation, epoch, uid, snapshot),
            onError: (Object _, StackTrace __) =>
                _handleBalanceError(generation, epoch),
          );
    } catch (_) {
      _handleBalanceError(generation, epoch);
    }
  }

  void _subscribeActivity(int generation, int epoch, String uid) {
    try {
      _activitySubscription = _walletReadModel
          .watchDriverActivity(uid, limit: 6)
          .listen(
            (snapshot) => _handleActivity(generation, epoch, uid, snapshot),
            onError: (Object _, StackTrace __) =>
                _handleActivityError(generation, epoch),
          );
      onMilestone?.call('driver wallet activity subscribed');
    } catch (_) {
      _handleActivityError(generation, epoch);
    }
  }

  void _handleBalance(
    int generation,
    int epoch,
    String uid,
    DriverWalletSourceSnapshot<WalletBalanceReadModel> snapshot,
  ) {
    if (!_isCurrentListener(generation, epoch, uid, snapshot.userId)) return;
    if (!_acceptSnapshot(_DriverWalletSourceKind.balance, snapshot)) return;
    _setState(
      _state.copyWith(
        balance: snapshot,
        balanceError: null,
        phase: DriverWalletStartupPhase.loadingRemote,
      ),
    );
    _recordSourceMilestone(_DriverWalletSourceKind.balance, snapshot);
    _afterPriorityUpdate();
  }

  void _handleActivity(
    int generation,
    int epoch,
    String uid,
    DriverWalletSourceSnapshot<DriverWalletActivityReadModel> snapshot,
  ) {
    if (!_isCurrentListener(generation, epoch, uid, snapshot.userId)) return;
    if (!_acceptSnapshot(_DriverWalletSourceKind.activity, snapshot)) return;
    _setState(
      _state.copyWith(
        activity: snapshot,
        activityError: null,
        activitySubscribed: true,
        phase: DriverWalletStartupPhase.loadingRemote,
      ),
    );
    _recordSourceMilestone(_DriverWalletSourceKind.activity, snapshot);
    _afterPriorityUpdate();
  }

  void _handleBalanceError(int generation, int epoch) {
    if (!_isCurrentListener(generation, epoch)) return;
    _setState(
      _state.copyWith(
        balance: _state.balance?.asCached(),
        balanceError: 'Unable to refresh wallet balance.',
        phase: _state.hasUsableWallet
            ? DriverWalletStartupPhase.loadingRemote
            : DriverWalletStartupPhase.error,
      ),
    );
    _afterPriorityUpdate();
  }

  void _handleActivityError(int generation, int epoch) {
    if (!_isCurrentListener(generation, epoch)) return;
    _setState(
      _state.copyWith(
        activity: _state.activity?.asCached(),
        activityError: 'Unable to refresh wallet activity.',
        activitySubscribed: true,
        phase: _state.hasUsableWallet
            ? DriverWalletStartupPhase.loadingRemote
            : DriverWalletStartupPhase.error,
      ),
    );
    _afterPriorityUpdate();
  }

  void _afterPriorityUpdate() {
    if (_state.walletServerConfirmed) {
      final confirmedAt = _now().toUtc();
      _setState(
        _state.copyWith(
          phase: DriverWalletStartupPhase.ready,
          lastServerConfirmedAt: confirmedAt,
        ),
      );
      _releaseGate(DriverWalletGateReleaseReason.ready);
      if (!_automaticQrRefreshAttempted && !_state.qrServerConfirmed) {
        _automaticQrRefreshAttempted = true;
        _startQrRefresh();
      }
    }
  }

  bool _acceptSnapshot<T>(
    _DriverWalletSourceKind kind,
    DriverWalletSourceSnapshot<T> snapshot,
  ) {
    if (snapshot.isServerConfirmed) {
      _trustedSources.add(kind);
      if (_writtenMarkerSources.add(kind)) {
        unawaited(_writeSourceMarker(snapshot.userId, kind, _now().toUtc()));
      }
      return true;
    }
    return _trustedSources.contains(kind);
  }

  void _recordSourceMilestone<T>(
    _DriverWalletSourceKind kind,
    DriverWalletSourceSnapshot<T> snapshot,
  ) {
    final freshness = snapshot.isServerConfirmed
        ? 'server confirmed'
        : 'cache ready';
    onMilestone?.call('driver wallet ${kind.name} $freshness');
  }

  Future<void> _loadCachedQr(int generation, String uid) async {
    try {
      final cached = await _qrService.readCachedForDriver(uid);
      if (!_isCurrent(generation) || _state.qrServerConfirmed) return;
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
      // Optional QR cache corruption must not block Home.
    }
  }

  void _startQrRefresh() {
    final uid = _state.userId;
    if (_disposed ||
        uid == null ||
        _state.qrRefreshing ||
        _qrRefreshGeneration == _generation) {
      return;
    }
    unawaited(_refreshQr(_generation, uid));
  }

  Future<void> _refreshQr(int generation, String uid) async {
    _qrRefreshGeneration = generation;
    _setState(_state.copyWith(qrRefreshing: true, qrError: null));
    try {
      final result = await _qrService.refreshForCurrentDriver();
      if (!_isCurrent(generation) || _state.userId != uid) return;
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
    } finally {
      if (_qrRefreshGeneration == generation) _qrRefreshGeneration = null;
    }
  }

  DateTime? _loadTrustedSources(String uid) {
    DateTime? latest;
    final legacy = _readMarker(_legacyMarkerKey(uid));
    final legacyConfirmedAt = DateTime.tryParse(
      (legacy?['confirmedAt'] ?? '').toString(),
    );
    if (legacy?['version'] == _legacyCacheMarkerVersion &&
        legacyConfirmedAt != null) {
      _trustedSources.addAll(_DriverWalletSourceKind.values);
      latest = legacyConfirmedAt;
    } else if (legacy != null) {
      unawaited(_removeMarker(_legacyMarkerKey(uid)));
    }

    for (final source in _DriverWalletSourceKind.values) {
      final marker = _readMarker(_sourceMarkerKey(uid, source.name));
      final confirmedAt = DateTime.tryParse(
        (marker?['confirmedAt'] ?? '').toString(),
      );
      if (marker?['version'] == _sourceCacheMarkerVersion &&
          confirmedAt != null) {
        _trustedSources.add(source);
        _writtenMarkerSources.add(source);
        if (latest == null || confirmedAt.isAfter(latest)) latest = confirmedAt;
      }
    }

    if (!_trustedSources.contains(_DriverWalletSourceKind.activity)) {
      final oldConfirmed = ['payments', 'deposits', 'withdrawals']
          .map((name) => _readMarker(_sourceMarkerKey(uid, name)))
          .map(
            (marker) => marker?['version'] == _sourceCacheMarkerVersion
                ? DateTime.tryParse((marker?['confirmedAt'] ?? '').toString())
                : null,
          )
          .toList(growable: false);
      if (oldConfirmed.every((value) => value != null)) {
        _trustedSources.add(_DriverWalletSourceKind.activity);
        for (final value in oldConfirmed.whereType<DateTime>()) {
          if (latest == null || value.isAfter(latest)) latest = value;
        }
      }
    }
    return latest;
  }

  Map<String, dynamic>? _readMarker(String key) {
    try {
      return _storage.getJsonMap(key);
    } catch (_) {
      unawaited(_removeMarker(key));
      return null;
    }
  }

  Future<void> _writeSourceMarker(
    String uid,
    _DriverWalletSourceKind source,
    DateTime confirmedAt,
  ) async {
    try {
      await _storage.setJsonMap(_sourceMarkerKey(uid, source.name), {
        'version': _sourceCacheMarkerVersion,
        'confirmedAt': confirmedAt.toIso8601String(),
      });
    } catch (_) {
      // Trust metadata is an optimization and must never fail startup.
    }
  }

  Future<void> _removeMarker(String key) async {
    try {
      await _storage.remove(key);
    } catch (_) {
      // Corrupt optional metadata can be ignored.
    }
  }

  String _legacyMarkerKey(String uid) => '$_legacyCacheMarkerPrefix.$uid';
  String _sourceMarkerKey(String uid, String source) =>
      '$_sourceCacheMarkerPrefix.$uid.$source';

  void _releaseGate(DriverWalletGateReleaseReason reason) {
    if (_state.gateReleased) return;
    _gateTimer?.cancel();
    _gateTimer = null;
    _setState(_state.copyWith(gateReleased: true, gateReleaseReason: reason));
    onMilestone?.call('driver wallet priority released (${reason.name})');
    _completeWaiters(reason);
  }

  bool _isCurrent(int generation) => !_disposed && generation == _generation;
  bool _isCurrentListener(
    int generation,
    int epoch, [
    String? uid,
    String? snapshotUid,
  ]) =>
      _isCurrent(generation) &&
      epoch == _listenerEpoch &&
      (uid == null || (uid == snapshotUid && _state.userId == uid));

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

  @override
  void dispose() {
    if (_disposed) return;
    resetSession();
    _disposed = true;
    super.dispose();
  }
}

const Object _unset = Object();
