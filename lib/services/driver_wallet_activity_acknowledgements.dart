import 'dart:async';
import 'dart:collection';

import 'local_storage.dart';
import 'wallet_read_model_service.dart';

class DriverWalletUnreadEvaluation {
  const DriverWalletUnreadEvaluation({
    required this.transactions,
    required this.baselinedNow,
  });

  final List<WalletTransactionReadModel> transactions;
  final bool baselinedNow;
}

class DriverWalletActivityAcknowledgements {
  DriverWalletActivityAcknowledgements({
    required LocalStorage storage,
    this.maximumAcknowledgedIds = 200,
  }) : _storage = storage;

  static const _schemaVersion = 1;
  static const _keyPrefix = 'driver_wallet_activity_ack_v1';

  final LocalStorage _storage;
  final int maximumAcknowledgedIds;
  final Map<String, _AcknowledgementState> _states = {};
  final Map<String, Timer> _retryTimers = {};
  final Map<String, int> _retryAttempts = {};
  final Set<String> _persistingUsers = {};
  bool _disposed = false;

  DriverWalletUnreadEvaluation evaluate({
    required String userId,
    required List<WalletTransactionReadModel> transactions,
    required bool isServerConfirmed,
  }) {
    final uid = userId.trim();
    if (_disposed || uid.isEmpty) {
      return const DriverWalletUnreadEvaluation(
        transactions: [],
        baselinedNow: false,
      );
    }
    final state = _states.putIfAbsent(uid, () => _read(uid));
    final ids = transactions
        .map((item) => item.transactionId.trim())
        .where((id) => id.isNotEmpty)
        .toList(growable: false);

    if (!state.baselineEstablished) {
      if (!isServerConfirmed) {
        return const DriverWalletUnreadEvaluation(
          transactions: [],
          baselinedNow: false,
        );
      }
      state.baselineEstablished = true;
      _remember(state, ids);
      _persist(uid, state);
      return const DriverWalletUnreadEvaluation(
        transactions: [],
        baselinedNow: true,
      );
    }

    return DriverWalletUnreadEvaluation(
      transactions: List.unmodifiable(
        transactions.where(
          (item) => !state.acknowledgedIds.contains(item.transactionId),
        ),
      ),
      baselinedNow: false,
    );
  }

  void acknowledge(
    String userId,
    Iterable<WalletTransactionReadModel> transactions,
  ) {
    final uid = userId.trim();
    if (_disposed || uid.isEmpty) return;
    final state = _states.putIfAbsent(uid, () => _read(uid));
    state.baselineEstablished = true;
    _remember(state, transactions.map((item) => item.transactionId.trim()));
    _persist(uid, state);
  }

  _AcknowledgementState _read(String uid) {
    try {
      final data = _storage.getJsonMap('$_keyPrefix.$uid');
      if (data?['version'] != _schemaVersion ||
          data?['baselineEstablished'] is! bool) {
        return _AcknowledgementState();
      }
      final rawIds = data?['acknowledgedIds'];
      final ids = rawIds is List
          ? rawIds
                .map((value) => value.toString().trim())
                .where((value) => value.isNotEmpty)
                .take(maximumAcknowledgedIds)
          : const Iterable<String>.empty();
      return _AcknowledgementState(
        baselineEstablished: data?['baselineEstablished'] == true,
        acknowledgedIds: ids,
      );
    } catch (_) {
      return _AcknowledgementState();
    }
  }

  void _remember(_AcknowledgementState state, Iterable<String> ids) {
    for (final id in ids) {
      if (id.isEmpty) continue;
      state.acknowledgedIds.remove(id);
      state.acknowledgedIds.add(id);
    }
    while (state.acknowledgedIds.length > maximumAcknowledgedIds) {
      state.acknowledgedIds.remove(state.acknowledgedIds.first);
    }
  }

  void _persist(String uid, _AcknowledgementState state) {
    state.revision += 1;
    _startPersist(uid);
  }

  void _startPersist(String uid) {
    if (_disposed || !_persistingUsers.add(uid)) return;
    _retryTimers.remove(uid)?.cancel();
    unawaited(_drainPersist(uid));
  }

  Future<void> _drainPersist(String uid) async {
    var failed = false;
    try {
      while (!_disposed) {
        final state = _states[uid];
        if (state == null || state.persistedRevision >= state.revision) return;
        final targetRevision = state.revision;
        final saved = await _storage.setJsonMapChecked('$_keyPrefix.$uid', {
          'version': _schemaVersion,
          'baselineEstablished': state.baselineEstablished,
          'acknowledgedIds': state.acknowledgedIds.toList(growable: false),
        });
        if (!saved) throw StateError('Acknowledgement persistence failed.');
        state.persistedRevision = targetRevision;
        _retryAttempts.remove(uid);
        _retryTimers.remove(uid)?.cancel();
      }
    } catch (_) {
      failed = true;
      _scheduleRetry(uid);
    } finally {
      _persistingUsers.remove(uid);
      final state = _states[uid];
      if (!failed &&
          !_disposed &&
          state != null &&
          state.persistedRevision < state.revision) {
        _startPersist(uid);
      }
    }
  }

  void _scheduleRetry(String uid) {
    if (_disposed || _retryTimers[uid]?.isActive == true) return;
    final attempt = (_retryAttempts[uid] ?? 0) + 1;
    _retryAttempts[uid] = attempt;
    final exponent = (attempt - 1).clamp(0, 6).toInt();
    final seconds = 1 << exponent;
    _retryTimers[uid] = Timer(Duration(seconds: seconds), () {
      if (_states.containsKey(uid)) _startPersist(uid);
    });
  }

  void dispose() {
    _disposed = true;
    for (final timer in _retryTimers.values) {
      timer.cancel();
    }
    _retryTimers.clear();
    _persistingUsers.clear();
    _states.clear();
  }
}

class _AcknowledgementState {
  _AcknowledgementState({
    this.baselineEstablished = false,
    Iterable<String> acknowledgedIds = const [],
  }) : acknowledgedIds = LinkedHashSet<String>.from(acknowledgedIds);

  bool baselineEstablished;
  final LinkedHashSet<String> acknowledgedIds;
  int revision = 0;
  int persistedRevision = 0;
}
