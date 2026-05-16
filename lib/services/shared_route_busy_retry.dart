import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/foundation.dart';

import 'ride_service.dart';

@immutable
class SharedRouteBusyRetryDelayRange {
  const SharedRouteBusyRetryDelayRange({required this.min, required this.max});

  final Duration min;
  final Duration max;

  Duration choose(math.Random random) {
    final jitterMs = max.inMilliseconds - min.inMilliseconds;
    if (jitterMs < 0) {
      throw ArgumentError.value(
        max,
        'max',
        'must be greater than or equal to min',
      );
    }
    if (jitterMs <= 0) return min;
    return min + Duration(milliseconds: random.nextInt(jitterMs + 1));
  }
}

@immutable
class SharedRouteBusyRetryPolicy {
  const SharedRouteBusyRetryPolicy({
    this.delayRanges = defaultDelayRanges,
    this.maxElapsed = const Duration(seconds: 12),
  });

  static const defaultDelayRanges = <SharedRouteBusyRetryDelayRange>[
    SharedRouteBusyRetryDelayRange(
      min: Duration(milliseconds: 400),
      max: Duration(milliseconds: 800),
    ),
    SharedRouteBusyRetryDelayRange(
      min: Duration(milliseconds: 900),
      max: Duration(milliseconds: 1500),
    ),
    SharedRouteBusyRetryDelayRange(
      min: Duration(milliseconds: 1800),
      max: Duration(milliseconds: 3000),
    ),
    SharedRouteBusyRetryDelayRange(
      min: Duration(milliseconds: 3500),
      max: Duration(milliseconds: 5000),
    ),
  ];

  final List<SharedRouteBusyRetryDelayRange> delayRanges;
  final Duration maxElapsed;

  int get maxAttempts => delayRanges.length + 1;
}

Future<T> retrySharedRouteBusy<T>({
  required Future<T> Function() operation,
  SharedRouteBusyRetryPolicy policy = const SharedRouteBusyRetryPolicy(),
  Future<void> Function(Duration delay)? delay,
  math.Random? random,
  DateTime Function()? now,
}) async {
  final wait = delay ?? Future<void>.delayed;
  final jitter = random ?? math.Random();
  final clock = now ?? DateTime.now;
  final startedAt = clock();

  for (var attempt = 0; attempt < policy.maxAttempts; attempt += 1) {
    try {
      return await operation();
    } on RideServiceException catch (e) {
      if (!e.isSharedRouteBusy || attempt >= policy.delayRanges.length) {
        rethrow;
      }

      final retryDelay = policy.delayRanges[attempt].choose(jitter);
      if (clock().difference(startedAt) + retryDelay > policy.maxElapsed) {
        rethrow;
      }
      await wait(retryDelay);
    }
  }

  throw StateError('Shared route retry policy has no attempts configured.');
}
