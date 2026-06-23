import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:uniride/services/ride_service.dart';

void main() {
  test('fetchRideStatus exposes structured backend errors', () async {
    final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    addTearDown(() async => server.close(force: true));

    server.listen((request) async {
      expect(request.method, 'GET');
      expect(request.uri.path, '/ride-status/ride-404');
      request.response.statusCode = HttpStatus.notFound;
      request.response.headers.contentType = ContentType.json;
      request.response.write(
        jsonEncode({'error': 'Ride not found.', 'code': 'RIDE_NOT_FOUND'}),
      );
      await request.response.close();
    });

    final service = RideService(
      apiBaseUri: Uri.parse('http://127.0.0.1:${server.port}'),
    );

    await expectLater(
      service.fetchRideStatus(rideId: 'ride-404'),
      throwsA(
        isA<RideServiceException>()
            .having((e) => e.statusCode, 'statusCode', 404)
            .having((e) => e.code, 'code', 'RIDE_NOT_FOUND')
            .having((e) => e.message, 'message', 'Ride not found.'),
      ),
    );
  });

  test(
    'fetchRideStatus keeps plain-text success responses for back-compat',
    () async {
      final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
      addTearDown(() async => server.close(force: true));

      server.listen((request) async {
        expect(request.method, 'GET');
        expect(request.uri.path, '/ride-status/ride-plain');
        request.response.statusCode = HttpStatus.ok;
        request.response.headers.contentType = ContentType.text;
        request.response.write('waiting');
        await request.response.close();
      });

      final service = RideService(
        apiBaseUri: Uri.parse('http://127.0.0.1:${server.port}'),
      );

      final snapshot = await service.fetchRideStatus(rideId: 'ride-plain');

      expect(snapshot.rideId, 'ride-plain');
      expect(snapshot.status, 'waiting');
    },
  );

  test(
    'fetchCurrentOrLatestScheduledRide hits the scheduled recovery endpoint',
    () async {
      final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
      addTearDown(() async => server.close(force: true));

      server.listen((request) async {
        expect(request.method, 'GET');
        expect(request.uri.path, '/rides/current-or-latest-scheduled');
        request.response.statusCode = HttpStatus.ok;
        request.response.headers.contentType = ContentType.json;
        request.response.write(
          jsonEncode({
            'ride': {
              'rideId': 'scheduled-terminal',
              'status': 'cancelled',
              'pickupLat': 11.0,
              'pickupLng': 12.0,
              'pickupName': 'Pickup',
              'destLat': 13.0,
              'destLng': 14.0,
              'destinationName': 'Destination',
              'scheduleType': 'scheduled',
              'studentStatusDetail': 'driver_assignment_failed',
              'canCancel': true,
              'canChangeTime': true,
              'canKeepWaiting': true,
              'keepWaitingUntil': 1780546800000,
              'driverAssignmentFailureStartedAt': 1780546200000,
              'canRequestPrivateRide': true,
              'createdAt': DateTime(2026, 6, 1).millisecondsSinceEpoch,
            },
          }),
        );
        await request.response.close();
      });

      final service = RideService(
        apiBaseUri: Uri.parse('http://127.0.0.1:${server.port}'),
      );

      final snapshot = await service.fetchCurrentOrLatestScheduledRide();

      expect(snapshot, isNotNull);
      expect(snapshot!.rideId, 'scheduled-terminal');
      expect(snapshot.status, 'cancelled');
      expect(snapshot.scheduleType, 'scheduled');
      expect(snapshot.studentStatusDetail, 'driver_assignment_failed');
      expect(snapshot.canCancel, isTrue);
      expect(snapshot.canChangeTime, isTrue);
      expect(snapshot.canKeepWaiting, isTrue);
      expect(snapshot.keepWaitingUntil, 1780546800000);
      expect(snapshot.driverAssignmentFailureStartedAt, 1780546200000);
      expect(snapshot.canRequestPrivateRide, isTrue);
    },
  );

  test('fetchRideStatus parses scheduled failure contract fields', () async {
    final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    addTearDown(() async => server.close(force: true));

    server.listen((request) async {
      expect(request.method, 'GET');
      expect(request.uri.path, '/ride-status/ride-failure');
      request.response.statusCode = HttpStatus.ok;
      request.response.headers.contentType = ContentType.json;
      request.response.write(
        jsonEncode({
          'rideId': 'ride-failure',
          'status': 'waiting',
          'pickupLat': 11.0,
          'pickupLng': 12.0,
          'pickupName': 'Pickup',
          'destLat': 13.0,
          'destLng': 14.0,
          'destinationName': 'Destination',
          'scheduleType': 'scheduled',
          'studentStatusDetail': 'driver_assignment_failed',
          'canChangeTime': true,
          'canKeepWaiting': true,
          'keepWaitingUntil': 1780546800000,
          'driverAssignmentFailureStartedAt': 1780546200000,
          'canRequestPrivateRide': true,
        }),
      );
      await request.response.close();
    });

    final service = RideService(
      apiBaseUri: Uri.parse('http://127.0.0.1:${server.port}'),
    );

    final snapshot = await service.fetchRideStatus(rideId: 'ride-failure');

    expect(snapshot.rideId, 'ride-failure');
    expect(snapshot.studentStatusDetail, 'driver_assignment_failed');
    expect(snapshot.canChangeTime, isTrue);
    expect(snapshot.canKeepWaiting, isTrue);
    expect(snapshot.keepWaitingUntil, 1780546800000);
    expect(snapshot.driverAssignmentFailureStartedAt, 1780546200000);
    expect(snapshot.canRequestPrivateRide, isTrue);
  });
}
