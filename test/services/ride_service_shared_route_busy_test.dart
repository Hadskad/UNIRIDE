import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:uniride/models/ride_request.dart';
import 'package:uniride/services/ride_service.dart';

void main() {
  test(
    'createRideRequest exposes SHARED_ROUTE_BUSY as a retryable exception',
    () async {
      final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
      addTearDown(() async => server.close(force: true));

      server.listen((request) async {
        expect(request.method, 'POST');
        expect(request.uri.path, '/ride-requests');
        request.response.statusCode = HttpStatus.serviceUnavailable;
        request.response.headers.contentType = ContentType.json;
        request.response.write(
          jsonEncode({
            'error':
                'Shared ride matching is busy for this route. Please retry shortly.',
            'code': 'SHARED_ROUTE_BUSY',
          }),
        );
        await request.response.close();
      });

      final service = RideService(
        apiBaseUri: Uri.parse('http://127.0.0.1:${server.port}'),
      );

      final request = RideRequest(
        id: 'ride-1',
        pickupId: 'gate_5',
        pickupLat: 11.855,
        pickupLng: 13.152,
        destinationId: 'complex',
        destLat: 11.86,
        destLng: 13.16,
        pickupName: 'Gate 5',
        destinationName: 'Complex',
        createdAt: DateTime(2026, 5, 16),
        status: RideRequest.statusWaiting,
        synced: false,
        statusSynced: true,
        rideType: RideRequest.rideTypeShared,
        seatCount: 1,
        seatCapacity: 5,
        passengerCount: 1,
      );

      await expectLater(
        service.createRideRequest(request),
        throwsA(
          isA<RideServiceException>()
              .having((e) => e.statusCode, 'statusCode', 503)
              .having((e) => e.code, 'code', 'SHARED_ROUTE_BUSY')
              .having((e) => e.isSharedRouteBusy, 'isSharedRouteBusy', isTrue),
        ),
      );
    },
  );

  test(
    'createRideRequest exposes scheduled batch alternatives when full',
    () async {
      final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
      addTearDown(() async => server.close(force: true));

      server.listen((request) async {
        expect(request.method, 'POST');
        expect(request.uri.path, '/ride-requests');
        request.response.statusCode = HttpStatus.conflict;
        request.response.headers.contentType = ContentType.json;
        request.response.write(
          jsonEncode({
            'error': 'This scheduled shared ride batch is full.',
            'code': 'SCHEDULED_BATCH_FULL',
            'batchCapacity': 10,
            'bookedSeats': 10,
            'requestedSeats': 1,
            'alternatives': [
              {
                'scheduledDate': '2026-06-04',
                'scheduledTimeLabel': '6:20 AM',
                'scheduledDepartureAt': 1780549200000,
                'latestArrivalAt': 1780551600000,
                'dispatchAt': 1780548300000,
                'batchCapacity': 10,
                'bookedSeats': 6,
                'availableSeats': 4,
              },
            ],
          }),
        );
        await request.response.close();
      });

      final service = RideService(
        apiBaseUri: Uri.parse('http://127.0.0.1:${server.port}'),
      );

      final request = RideRequest(
        id: 'ride-1',
        pickupId: 'gate_5',
        pickupLat: 11.855,
        pickupLng: 13.152,
        destinationId: 'complex',
        destLat: 11.86,
        destLng: 13.16,
        pickupName: 'Gate 5',
        destinationName: 'Complex',
        createdAt: DateTime(2026, 6, 4),
        status: RideRequest.statusWaiting,
        synced: false,
        statusSynced: true,
        scheduledTimeLabel: '6:00 AM',
        scheduleType: RideRequest.scheduleTypeScheduled,
        scheduledDate: '2026-06-04',
        scheduledDepartureAt: 1780548000000,
        latestArrivalAt: 1780550400000,
        dispatchAt: 1780547100000,
        rideType: RideRequest.rideTypeShared,
        seatCount: 1,
        seatCapacity: 5,
        passengerCount: 1,
      );

      await expectLater(
        service.createRideRequest(request),
        throwsA(
          isA<RideServiceException>()
              .having((e) => e.statusCode, 'statusCode', 409)
              .having((e) => e.code, 'code', 'SCHEDULED_BATCH_FULL')
              .having(
                (e) => e.isScheduledBatchFull,
                'isScheduledBatchFull',
                isTrue,
              )
              .having(
                (e) => e.scheduledBatchAlternatives.single.scheduledTimeLabel,
                'alternative scheduledTimeLabel',
                '6:20 AM',
              )
              .having(
                (e) => e.scheduledBatchAlternatives.single.availableSeats,
                'alternative availableSeats',
                4,
              ),
        ),
      );
    },
  );
}
