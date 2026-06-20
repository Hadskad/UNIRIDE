import 'package:flutter_test/flutter_test.dart';
import 'package:uniride/services/android_driver_tracking_bridge.dart';
import 'package:uniride/services/android_driver_tracking_snapshot_service.dart';

void main() {
  test('init remains retryable after first snapshot refresh failure', () async {
    final bridge = _FlakyAndroidDriverTrackingBridge(failuresBeforeSuccess: 1);
    final service = AndroidDriverTrackingSnapshotService(bridge: bridge);

    await expectLater(service.init(), throwsA(isA<StateError>()));

    expect(service.isInitialized, isFalse);
    expect(bridge.snapshotCalls, 1);

    await service.init();

    expect(service.isInitialized, isTrue);
    expect(bridge.snapshotCalls, 2);

    service.dispose();
  });
}

class _FlakyAndroidDriverTrackingBridge extends AndroidDriverTrackingBridge {
  _FlakyAndroidDriverTrackingBridge({required this.failuresBeforeSuccess});

  final int failuresBeforeSuccess;
  int snapshotCalls = 0;

  @override
  bool get isAvailable => true;

  @override
  Future<AndroidDriverTrackingSnapshot> getTrackingSnapshot() async {
    snapshotCalls += 1;
    if (snapshotCalls <= failuresBeforeSuccess) {
      throw StateError('native snapshot unavailable');
    }
    return const AndroidDriverTrackingSnapshot.offline();
  }

  @override
  Future<AndroidDriverTrackingDiagnosticsSnapshot>
  getTrackingDiagnostics() async {
    return const AndroidDriverTrackingDiagnosticsSnapshot.empty();
  }
}
