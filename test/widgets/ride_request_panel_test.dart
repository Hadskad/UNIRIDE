import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:uniride/models/map_location.dart';
import 'package:uniride/widgets/ride_request_panel.dart';

void main() {
  testWidgets('shared seat dropdown uses configured capacity', (tester) async {
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: RideRequestPanel(
            selectedPickup: const MapLocation(
              id: 'gate_5',
              name: 'Gate 5',
              latitude: 11,
              longitude: 13,
            ),
            selectedDestination: const MapLocation(
              id: 'complex',
              name: 'Complex',
              latitude: 12,
              longitude: 14,
            ),
            destinationOptions: const [
              MapLocation(
                id: 'complex',
                name: 'Complex',
                latitude: 12,
                longitude: 14,
              ),
            ],
            scheduleEnabled: false,
            scheduleOptions: const ['8:30 AM'],
            selectedScheduleTime: null,
            sharedRide: true,
            seatCount: 1,
            sharedSeatCapacity: 3,
            onChangePickup: () {},
            onSharedRideChanged: (_) {},
            onSeatCountChanged: (_) {},
            onScheduleEnabledChanged: (_) {},
            onScheduleTimeChanged: (_) {},
            onSelectedDestination: (_) {},
            onRequestRide: () {},
          ),
        ),
      ),
    );

    await tester.tap(find.byType(DropdownButtonFormField<int>).first);
    await tester.pumpAndSettle();

    expect(find.text('1 seat'), findsWidgets);
    expect(find.text('2 seats'), findsOneWidget);
    expect(find.text('3 seats'), findsOneWidget);
    expect(find.text('4 seats'), findsNothing);
  });

  testWidgets('shared seat dropdown clamps selected value to capacity', (
    tester,
  ) async {
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: RideRequestPanel(
            selectedPickup: null,
            selectedDestination: null,
            destinationOptions: const [],
            scheduleEnabled: false,
            scheduleOptions: const ['8:30 AM'],
            selectedScheduleTime: null,
            sharedRide: true,
            seatCount: 5,
            sharedSeatCapacity: 2,
            onChangePickup: () {},
            onSharedRideChanged: (_) {},
            onSeatCountChanged: (_) {},
            onScheduleEnabledChanged: (_) {},
            onScheduleTimeChanged: (_) {},
            onSelectedDestination: (_) {},
            onRequestRide: () {},
          ),
        ),
      ),
    );

    expect(find.text('2 seats'), findsOneWidget);
  });

  testWidgets('shared ride hides schedule controls', (tester) async {
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: RideRequestPanel(
            selectedPickup: null,
            selectedDestination: null,
            destinationOptions: const [],
            scheduleEnabled: true,
            scheduleOptions: const ['8:30 AM'],
            selectedScheduleTime: '8:30 AM',
            sharedRide: true,
            seatCount: 1,
            sharedSeatCapacity: 3,
            onChangePickup: () {},
            onSharedRideChanged: (_) {},
            onSeatCountChanged: (_) {},
            onScheduleEnabledChanged: (_) {},
            onScheduleTimeChanged: (_) {},
            onSelectedDestination: (_) {},
            onRequestRide: () {},
          ),
        ),
      ),
    );

    expect(find.text('Schedule Ride'), findsNothing);
    expect(find.byType(Switch), findsNothing);
    expect(find.text('8:30 AM'), findsNothing);
  });
}
