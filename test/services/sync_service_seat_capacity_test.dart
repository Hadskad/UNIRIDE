import 'package:flutter_test/flutter_test.dart';
import 'package:uniride/models/ride_request.dart';
import 'package:uniride/services/sync_service.dart';

void main() {
  test('shared ride create seats use configured capacity', () {
    final seats = resolveRideCreateSeats(
      rideType: RideRequest.rideTypeShared,
      seatCount: 3,
      sharedRideSeatCapacity: 4,
    );

    expect(seats.seatCount, 3);
    expect(seats.seatCapacity, 4);
  });

  test('shared ride create seats clamp to configured capacity', () {
    final seats = resolveRideCreateSeats(
      rideType: RideRequest.rideTypeShared,
      seatCount: 5,
      sharedRideSeatCapacity: 2,
    );

    expect(seats.seatCount, 2);
    expect(seats.seatCapacity, 2);
  });

  test('private ride create seats remain one seat', () {
    final seats = resolveRideCreateSeats(
      rideType: RideRequest.rideTypePrivate,
      seatCount: 4,
      sharedRideSeatCapacity: 7,
    );

    expect(seats.seatCount, 1);
    expect(seats.seatCapacity, 1);
  });
}
