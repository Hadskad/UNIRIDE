import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:uniride/services/google_code_scanner_service.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  const channel = MethodChannel('com.neurax.uniride/google_code_scanner');
  const gateway = MethodChannelGoogleCodeScannerGateway(channel: channel);

  tearDown(() async {
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(channel, null);
  });

  test('scanQrCode returns a trimmed payload', () async {
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(channel, (call) async {
          expect(call.method, 'scanQrCode');
          return '  uniride://pay/code/a1b2c  ';
        });

    expect(await gateway.scanQrCode(), 'uniride://pay/code/a1b2c');
  });

  test('prepareScanner waits for native module readiness', () async {
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(channel, (call) async {
          expect(call.method, 'prepareScanner');
          return true;
        });

    await expectLater(gateway.prepareScanner(), completes);
  });

  test('prepareScanner rejects an unavailable module', () async {
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(channel, (call) async => false);

    await expectLater(
      gateway.prepareScanner(),
      throwsA(
        isA<GoogleCodeScannerException>().having(
          (error) => error.kind,
          'kind',
          GoogleCodeScannerFailureKind.moduleUnavailable,
        ),
      ),
    );
  });

  test(
    'scanQrCode returns null when the native scanner is cancelled',
    () async {
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          .setMockMethodCallHandler(channel, (call) async => null);

      expect(await gateway.scanQrCode(), isNull);
    },
  );

  test('scanQrCode rejects an empty native result', () async {
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(channel, (call) async => '  ');

    await expectLater(
      gateway.scanQrCode(),
      throwsA(
        isA<GoogleCodeScannerException>().having(
          (error) => error.kind,
          'kind',
          GoogleCodeScannerFailureKind.emptyResult,
        ),
      ),
    );
  });

  test('native error codes map to typed scanner failures', () async {
    const cases = <String, GoogleCodeScannerFailureKind>{
      'play_services_unavailable':
          GoogleCodeScannerFailureKind.playServicesUnavailable,
      'play_services_update_required':
          GoogleCodeScannerFailureKind.playServicesUpdateRequired,
      'scanner_module_unavailable':
          GoogleCodeScannerFailureKind.moduleUnavailable,
      'scanner_permission_denied':
          GoogleCodeScannerFailureKind.permissionDenied,
      'scanner_pipeline_failure': GoogleCodeScannerFailureKind.pipelineFailure,
      'scanner_busy': GoogleCodeScannerFailureKind.busy,
      'scanner_unsupported': GoogleCodeScannerFailureKind.unsupported,
      'scanner_empty_result': GoogleCodeScannerFailureKind.emptyResult,
      'unexpected': GoogleCodeScannerFailureKind.unknown,
    };

    for (final entry in cases.entries) {
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          .setMockMethodCallHandler(
            channel,
            (call) async => throw PlatformException(
              code: entry.key,
              details: const <String, Object?>{'resolvable': true},
            ),
          );

      await expectLater(
        gateway.scanQrCode(),
        throwsA(
          isA<GoogleCodeScannerException>()
              .having((error) => error.kind, 'kind', entry.value)
              .having(
                (error) => error.canResolvePlayServices,
                'canResolvePlayServices',
                isTrue,
              ),
        ),
      );
    }
  });

  test('makePlayServicesAvailable delegates to the native bridge', () async {
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(channel, (call) async {
          expect(call.method, 'makePlayServicesAvailable');
          return true;
        });

    expect(await gateway.makePlayServicesAvailable(), isTrue);
  });
}
