import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:uniride/services/student_qr_payment_service.dart';

void main() {
  test(
    'parseDriverIdFromQrPayload accepts only permanent driver QR payloads',
    () {
      final service = StudentQrPaymentService(apiBaseUri: null);

      expect(
        service.parseDriverIdFromQrPayload('uniride://pay/driver/driver_1'),
        'driver_1',
      );
      expect(
        () =>
            service.parseDriverIdFromQrPayload('https://example.com/driver_1'),
        throwsA(isA<StudentQrPaymentException>()),
      );
      expect(
        () => service.parseDriverIdFromQrPayload('uniride://pay/driver/'),
        throwsA(isA<StudentQrPaymentException>()),
      );
    },
  );

  test(
    'fetchDriverProfile reads safe backend profile with bearer token',
    () async {
      final server = await _startJsonServer((request) async {
        expect(request.method, 'GET');
        expect(request.uri.path, '/payments/driver-profile/driver_1');
        expect(
          request.headers.value(HttpHeaders.authorizationHeader),
          'Bearer token_1',
        );
        return {
          'profile': {
            'driverId': 'driver_1',
            'displayName': 'Ada Driver',
            'photoUrl': null,
            'vehicleLabel': 'Toyota Corolla',
            'plateNumberLast4': '1234',
            'canReceivePayment': true,
          },
        };
      });
      addTearDown(() => server.close(force: true));

      final service = StudentQrPaymentService(
        apiBaseUri: Uri.parse('http://127.0.0.1:${server.port}'),
        currentUidProvider: () => 'student_1',
        idTokenProvider: () async => 'token_1',
      );

      final profile = await service.fetchDriverProfile('driver_1');

      expect(profile.driverId, 'driver_1');
      expect(profile.displayName, 'Ada Driver');
      expect(profile.vehicleLabel, 'Toyota Corolla');
      expect(profile.plateNumberLast4, '1234');
    },
  );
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
