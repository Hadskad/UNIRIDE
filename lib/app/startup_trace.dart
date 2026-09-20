import 'package:flutter/widgets.dart';

class StartupTrace {
  StartupTrace._();

  static final Stopwatch _clock = Stopwatch()..start();
  static final Set<String> _seen = <String>{};
  static final Set<String> _scheduled = <String>{};

  static void mark(String label, {String? key}) {
    final eventKey = key ?? label;
    if (!_seen.add(eventKey)) return;

    event(label);
  }

  static void event(String label) {
    final elapsedMs = _clock.elapsedMilliseconds.toString().padLeft(5);
    final timestamp = DateTime.now().toIso8601String();
    debugPrint('[Startup] +${elapsedMs}ms $timestamp $label');
  }

  static void markAfterNextFrame(String label, {String? key}) {
    final eventKey = key ?? label;
    if (_seen.contains(eventKey) || !_scheduled.add(eventKey)) return;

    WidgetsBinding.instance.addPostFrameCallback((_) {
      _scheduled.remove(eventKey);
      mark(label, key: eventKey);
    });
  }
}
