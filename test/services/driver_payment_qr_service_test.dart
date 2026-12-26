import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:uniride/services/driver_payment_qr_service.dart';
import 'package:uniride/services/local_storage.dart';

void main() {
  test(
    'lookup ignores a disabled cached QR profile and refreshes backend',
    () async {
      SharedPreferences.setMockInitialValues({});
      final storage = await LocalStorage.create();
      await storage.setJsonMap('driver_payment_qr_profile_v1.driver_1', {
        'driverId': 'driver_1',
        'qrPayload': 'uniride://pay/code/a1b2c',
        'displayName': 'Ada Driver',
        'paymentCode': 'a1b2c',
        'isActive': false,
        'canReceivePayment': false,
      });

      var backendHits = 0;
      final server = await _startJsonServer((request) async {
        backendHits += 1;
        expect(request.method, 'GET');
        expect(request.uri.path, '/payments/driver-qr/me');
        expect(
          request.headers.value(HttpHeaders.authorizationHeader),
          'Bearer token_1',
        );
        return {
          'profile': _profileJson(isActive: true, canReceivePayment: true),
        };
      });
      addTearDown(() => server.close(force: true));

      final service = DriverPaymentQrService(
        apiBaseUri: Uri.parse('http://127.0.0.1:${server.port}'),
        storage: storage,
        currentUidProvider: () => 'driver_1',
        idTokenProvider: () async => 'token_1',
      );

      final result = await service.lookupForCurrentDriver();
      final cached = await service.readCachedForCurrentDriver();

      expect(result.status, DriverPaymentQrAvailabilityStatus.available);
      expect(result.profile?.canDisplayQr, true);
      expect(backendHits, 1);
      expect(cached?.canDisplayQr, true);
    },
  );

  test(
    'lookup reports disabled backend QR profiles without caching them',
    () async {
      SharedPreferences.setMockInitialValues({});
      final storage = await LocalStorage.create();
      final server = await _startJsonServer((request) async {
        expect(request.method, 'GET');
        expect(request.uri.path, '/payments/driver-qr/me');
        return {
          'profile': _profileJson(isActive: false, canReceivePayment: false),
        };
      });
      addTearDown(() => server.close(force: true));

      final service = DriverPaymentQrService(
        apiBaseUri: Uri.parse('http://127.0.0.1:${server.port}'),
        storage: storage,
        currentUidProvider: () => 'driver_1',
        idTokenProvider: () async => 'token_1',
      );

      final result = await service.lookupForCurrentDriver();
      final cached = await service.readCachedForCurrentDriver();

      expect(result.status, DriverPaymentQrAvailabilityStatus.disabled);
      expect(result.profile?.canDisplayQr, false);
      expect(cached, isNull);
    },
  );

  test(
    'refresh bypasses a valid cache and stores the backend profile',
    () async {
      SharedPreferences.setMockInitialValues({});
      final storage = await LocalStorage.create();
      await storage.setJsonMap('driver_payment_qr_profile_v1.driver_1', {
        ..._profileJson(isActive: true, canReceivePayment: true),
        'displayName': 'Cached Driver',
      });
      var backendHits = 0;
      final server = await _startJsonServer((request) async {
        backendHits++;
        return {
          'profile': {
            ..._profileJson(isActive: true, canReceivePayment: true),
            'displayName': 'Fresh Driver',
          },
        };
      });
      addTearDown(() => server.close(force: true));
      final service = DriverPaymentQrService(
        apiBaseUri: Uri.parse('http://127.0.0.1:${server.port}'),
        storage: storage,
        currentUidProvider: () => 'driver_1',
        idTokenProvider: () async => 'token_1',
      );

      final result = await service.refreshForCurrentDriver();
      final cached = await service.readCachedForCurrentDriver();

      expect(backendHits, 1);
      expect(result.profile?.displayName, 'Fresh Driver');
      expect(cached?.displayName, 'Fresh Driver');
    },
  );
}

Map<String, Object?> _profileJson({
  required bool isActive,
  required bool canReceivePayment,
}) {
  return {
    'driverId': 'driver_1',
    'qrPayload': 'uniride://pay/code/a1b2c',
    'displayName': 'Ada Driver',
    'paymentCode': 'a1b2c',
    'vehicleLabel': 'Toyota Corolla',
    'plateNumberLast4': '1234',
    'photoUrl': null,
    'isActive': isActive,
    'canReceivePayment': canReceivePayment,
  };
}

Future<HttpServer> _startJsonServer(
  Future<Map<String, Object?>> Function(HttpRequest request) handler,
) async {
  final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
  server.listen((request) async {
    final responseBody = await handler(request);
    request.response.headers.contentType = ContentType.json;
    request.response.write(jsonEncode(responseBody));
    await request.response.close();
  });
  return server;
}
