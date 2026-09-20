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
    RideSchedulingTask? refreshOptionalData,
    RideSchedulingMilestone? onMilestone,
  }) : _initializeConnectivity = initializeConnectivity,
       _initializeHive = initializeHive,
       _initializePickups = initializePickups,
       _initializeSync = initializeSync,
       _initializeRideConfig = initializeRideConfig,
       _initializeRideSession = initializeRideSession,
       _initializeSupabase = initializeSupabase,
       _startSupabaseAuthBridge = startSupabaseAuthBridge,
       _refreshOptionalData = refreshOptionalData,
       _onMilestone = onMilestone;

  final RideSchedulingTask _initializeConnectivity;
  final RideSchedulingTask _initializeHive;
  final RideSchedulingTask _initializePickups;
  final RideSchedulingTask _initializeSync;
  final RideSchedulingTask _initializeRideConfig;
  final RideSchedulingTask _initializeRideSession;
  final RideSchedulingTask _initializeSupabase;
  final RideSchedulingTask _startSupabaseAuthBridge;
  final RideSchedulingTask? _refreshOptionalData;
  final RideSchedulingMilestone? _onMilestone;

  RideSchedulingRuntimeState _state = RideSchedulingRuntimeState.idle;
  Future<void>? _preparation;
  Future<void>? _followUpPreparation;
  final Map<String, Future<void>> _steps = {};
  Completer<void>? _demand;
  Object? _lastError;
  bool _disposed = false;
  int _sessionGeneration = 0;

  RideSchedulingRuntimeState get state => _state;
  bool get isReady => _state == RideSchedulingRuntimeState.ready;
  Object? get lastError => _lastError;

  Future<void> prepare() => ensureLocalReady();

  Future<void> ensureLocalReady({RideSchedulingTask? beforeStep}) {
    if (_disposed) return Future<void>.error(StateError('Runtime disposed'));
    if (beforeStep == null && !(_demand?.isCompleted ?? true)) {
      _demand!.complete();
    }
    if (isReady) return Future<void>.value();
    final existing = _preparation;
    if (existing != null) return existing;

    late final Future<void> preparation;
    _demand = Completer<void>();
    if (beforeStep == null) _demand!.complete();
    preparation = _prepareSubmissionDependencies(beforeStep).whenComplete(() {
      if (!isReady && identical(_preparation, preparation)) {
        _preparation = null;
      }
    });
    _preparation = preparation;
    return preparation;
  }

  Future<void> ensureSubmissionReady() => prepare();

  Future<void> _prepareSubmissionDependencies(
    RideSchedulingTask? beforeStep,
  ) async {
    _setState(RideSchedulingRuntimeState.preparing);
    _lastError = null;
    _mark('ride scheduling warmup start');

    try {
      if (beforeStep == null) {
        await Future.wait<void>([
          _once('ride configuration', _initializeRideConfig),
          _once('ride request database', _initializeSync),
          ensureSessionReady(),
          _once(
            'Hive',
            _initializeHive,
          ).then((_) => _once('pickup data', _initializePickups)),
        ]);
      } else {
        for (final step in <(String, RideSchedulingTask)>[
          ('ride configuration', _initializeRideConfig),
          ('Hive', _initializeHive),
          ('pickup data', _initializePickups),
          ('ride request database', _initializeSync),
          ('ride session cache', _initializeRideSession),
        ]) {
          await Future.any<void>([beforeStep(), _demand!.future]);
          if (_disposed) throw StateError('Runtime disposed');
          await _once(step.$1, step.$2);
          await Future<void>.delayed(Duration.zero);
        }
      }
      if (_disposed) return;
      _setState(RideSchedulingRuntimeState.ready);
      _mark('ride scheduling submission ready');
    } catch (error) {
      _lastError = error;
      _setState(RideSchedulingRuntimeState.failed);
      _mark('ride scheduling warmup failed');
      rethrow;
    }
  }

  Future<void> ensureSessionReady() =>
      _once('ride session cache', _initializeRideSession);

  void resetSession() {
    _sessionGeneration++;
    _followUpPreparation = null;
    _steps.remove('ride session cache');
    _steps.remove('Supabase auth bridge');
  }

  Future<void> refreshOptionalData() async {
    await ensureLocalReady();
    await _once('connectivity', _initializeConnectivity);
    if (_disposed) return;
    await _refreshOptionalData?.call();
  }

  Future<void> ensureRealtimeReady() {
    if (_disposed) return Future<void>.error(StateError('Runtime disposed'));
    final existing = _followUpPreparation;
    if (existing != null) return existing;

    late final Future<void> preparation;
    preparation = _prepareFollowUpServicesImpl(_sessionGeneration).whenComplete(
      () {
        if (identical(_followUpPreparation, preparation)) {
          _followUpPreparation = null;
        }
      },
    );
    _followUpPreparation = preparation;
    return preparation;
  }

  Future<void> _prepareFollowUpServicesImpl(int generation) async {
    await _once('connectivity', _initializeConnectivity);
    _checkSession(generation);
    await ensureSessionReady();
    _checkSession(generation);
    await _once('Supabase', _initializeSupabase);
    _checkSession(generation);
    await _once('Supabase auth bridge', _startSupabaseAuthBridge);
    _checkSession(generation);
    _mark('ride scheduling follow-up complete');
  }

  void _checkSession(int generation) {
    if (_disposed || generation != _sessionGeneration) {
      throw StateError('Ride runtime session ended');
    }
  }

  Future<void> _run(String name, RideSchedulingTask task) async {
    if (_disposed) throw StateError('Runtime disposed');
    try {
      await task();
      _mark('$name ready');
    } catch (error) {
      debugPrint('[RideSchedulingRuntime] $name initialization failed: $error');
      rethrow;
    }
  }

  Future<void> _once(String name, RideSchedulingTask task) {
    final existing = _steps[name];
    if (existing != null) return existing;
    late final Future<void> step;
    step = _run(name, task).catchError((Object error, StackTrace stack) {
      if (identical(_steps[name], step)) _steps.remove(name);
      Error.throwWithStackTrace(error, stack);
    });
    _steps[name] = step;
    return step;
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
    if (!(_demand?.isCompleted ?? true)) _demand!.complete();
    super.dispose();
  }
}
