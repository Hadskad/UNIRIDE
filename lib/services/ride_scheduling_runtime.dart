import 'dart:async';

import 'package:flutter/foundation.dart';

typedef RideSchedulingTask = Future<void> Function();
typedef RideSchedulingMilestone = void Function(String label);

enum RideSchedulingRuntimeState { idle, preparing, ready, failed }

class RideSchedulingRuntime extends ChangeNotifier {
  RideSchedulingRuntime({
    required RideSchedulingTask initializeConnectivity,
    required RideSchedulingTask initializeHive,
    required RideSchedulingTask initializePickups,
    required RideSchedulingTask initializeSync,
    required RideSchedulingTask initializeRideConfig,
    required RideSchedulingTask initializeRideSession,
    required RideSchedulingTask initializeSupabase,
    required RideSchedulingTask startSupabaseAuthBridge,
    RideSchedulingMilestone? onMilestone,
  }) : _initializeConnectivity = initializeConnectivity,
       _initializeHive = initializeHive,
       _initializePickups = initializePickups,
       _initializeSync = initializeSync,
       _initializeRideConfig = initializeRideConfig,
       _initializeRideSession = initializeRideSession,
       _initializeSupabase = initializeSupabase,
       _startSupabaseAuthBridge = startSupabaseAuthBridge,
       _onMilestone = onMilestone;

  final RideSchedulingTask _initializeConnectivity;
  final RideSchedulingTask _initializeHive;
  final RideSchedulingTask _initializePickups;
  final RideSchedulingTask _initializeSync;
  final RideSchedulingTask _initializeRideConfig;
  final RideSchedulingTask _initializeRideSession;
  final RideSchedulingTask _initializeSupabase;
  final RideSchedulingTask _startSupabaseAuthBridge;
  final RideSchedulingMilestone? _onMilestone;

  RideSchedulingRuntimeState _state = RideSchedulingRuntimeState.idle;
  Future<void>? _preparation;
  Future<void>? _followUpPreparation;
  Object? _lastError;
  bool _disposed = false;

  RideSchedulingRuntimeState get state => _state;
  bool get isReady => _state == RideSchedulingRuntimeState.ready;
  Object? get lastError => _lastError;

  Future<void> prepare() {
    if (_disposed) return Future<void>.value();
    if (isReady) return Future<void>.value();
    final existing = _preparation;
    if (existing != null) return existing;

    late final Future<void> preparation;
    preparation = _prepareSubmissionDependencies().whenComplete(() {
      if (!isReady && identical(_preparation, preparation)) {
        _preparation = null;
      }
    });
    _preparation = preparation;
    return preparation;
  }

  Future<void> ensureSubmissionReady() => prepare();

  Future<void> _prepareSubmissionDependencies() async {
    _setState(RideSchedulingRuntimeState.preparing);
    _lastError = null;
    _mark('ride scheduling warmup start');

    final connectivity = _run('connectivity', _initializeConnectivity);
    final hive = _run('Hive', _initializeHive);
    final sync = _run('ride request database', _initializeSync);
    final session = _run('ride session cache', _initializeRideSession);
    final pickups = hive.then((_) => _run('pickup data', _initializePickups));
    final config = connectivity.then(
      (_) => _run('ride configuration', _initializeRideConfig),
    );

    try {
      await Future.wait<void>([
        connectivity,
        hive,
        sync,
        session,
        pickups,
        config,
      ]);
      _setState(RideSchedulingRuntimeState.ready);
      _mark('ride scheduling submission ready');
      unawaited(_prepareFollowUpServices());
    } catch (error) {
      _lastError = error;
      _setState(RideSchedulingRuntimeState.failed);
      _mark('ride scheduling warmup failed');
      rethrow;
    }
  }

  Future<void> _prepareFollowUpServices() {
    final existing = _followUpPreparation;
    if (existing != null) return existing;

    final preparation = _prepareFollowUpServicesImpl();
    _followUpPreparation = preparation;
    return preparation;
  }

  Future<void> _prepareFollowUpServicesImpl() async {
    final supabaseReady = await _runFollowUp('Supabase', _initializeSupabase);
    if (supabaseReady) {
      await _runFollowUp('Supabase auth bridge', _startSupabaseAuthBridge);
    }
    _mark('ride scheduling follow-up complete');
  }

  Future<void> _run(String name, RideSchedulingTask task) async {
    try {
      await task();
      _mark('$name ready');
    } catch (error) {
      debugPrint('[RideSchedulingRuntime] $name initialization failed: $error');
      rethrow;
    }
  }

  Future<bool> _runFollowUp(String name, RideSchedulingTask task) async {
    try {
      await task();
      _mark('$name ready');
      return true;
    } catch (error) {
      debugPrint('[RideSchedulingRuntime] $name initialization failed: $error');
      return false;
    }
  }

  void _setState(RideSchedulingRuntimeState next) {
    if (_disposed || _state == next) return;
    _state = next;
    notifyListeners();
  }

  void _mark(String label) {
    _onMilestone?.call(label);
  }

  @override
  void dispose() {
    _disposed = true;
    super.dispose();
  }
}
