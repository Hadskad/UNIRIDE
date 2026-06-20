import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:uniride/models/map_location.dart';
import 'package:uniride/ui/schedule_options.dart';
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
            scheduleDateOptions: buildScheduleDateOptions(
              nowUtc: DateTime.utc(2026, 6, 3, 8),
            ),
            selectedScheduleDate: null,
            scheduleOptions: const ['8:30 AM'],
            selectedScheduleTime: null,
            sharedRide: true,
            seatCount: 1,
            sharedSeatCapacity: 3,
            onChangePickup: () {},
            onSharedRideChanged: (_) {},
            onSeatCountChanged: (_) {},
            onScheduleEnabledChanged: (_) {},
            onScheduleDateChanged: (_) {},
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
            scheduleDateOptions: buildScheduleDateOptions(
              nowUtc: DateTime.utc(2026, 6, 3, 8),
            ),
            selectedScheduleDate: null,
            scheduleOptions: const ['8:30 AM'],
            selectedScheduleTime: null,
            sharedRide: true,
            seatCount: 5,
            sharedSeatCapacity: 2,
            onChangePickup: () {},
            onSharedRideChanged: (_) {},
            onSeatCountChanged: (_) {},
            onScheduleEnabledChanged: (_) {},
            onScheduleDateChanged: (_) {},
            onScheduleTimeChanged: (_) {},
            onSelectedDestination: (_) {},
            onRequestRide: () {},
          ),
        ),
      ),
    );

    expect(find.text('2 seats'), findsOneWidget);
  });

  testWidgets('shared option appears before private option', (tester) async {
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: RideRequestPanel(
            selectedPickup: null,
            selectedDestination: null,
            destinationOptions: const [],
            scheduleEnabled: false,
            scheduleDateOptions: buildScheduleDateOptions(
              nowUtc: DateTime.utc(2026, 6, 3, 8),
            ),
            selectedScheduleDate: null,
            scheduleOptions: const ['8:30 AM'],
            selectedScheduleTime: null,
            sharedRide: false,
            seatCount: 1,
            sharedSeatCapacity: 3,
            onChangePickup: () {},
            onSharedRideChanged: (_) {},
            onSeatCountChanged: (_) {},
            onScheduleEnabledChanged: (_) {},
            onScheduleDateChanged: (_) {},
            onScheduleTimeChanged: (_) {},
            onSelectedDestination: (_) {},
            onRequestRide: () {},
          ),
        ),
      ),
    );

    final sharedCenter = tester.getCenter(find.text('Shared'));
    final privateCenter = tester.getCenter(find.text('Private'));

    expect(sharedCenter.dx, lessThan(privateCenter.dx));
  });

  testWidgets('shared ride keeps schedule controls visible', (tester) async {
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: RideRequestPanel(
            selectedPickup: null,
            selectedDestination: null,
            destinationOptions: const [],
            scheduleEnabled: true,
            scheduleDateOptions: buildScheduleDateOptions(
              nowUtc: DateTime.utc(2026, 6, 3, 8),
            ),
            selectedScheduleDate: '2026-06-03',
            scheduleOptions: const ['8:30 AM'],
            selectedScheduleTime: '8:30 AM',
            sharedRide: true,
            seatCount: 1,
            sharedSeatCapacity: 3,
            onChangePickup: () {},
            onSharedRideChanged: (_) {},
            onSeatCountChanged: (_) {},
            onScheduleEnabledChanged: (_) {},
            onScheduleDateChanged: (_) {},
            onScheduleTimeChanged: (_) {},
            onSelectedDestination: (_) {},
            onRequestRide: () {},
          ),
        ),
      ),
    );

    expect(find.text('Schedule ride'), findsOneWidget);
    expect(find.byType(Switch), findsOneWidget);
    expect(find.text('Today'), findsOneWidget);
    expect(find.text('8:30 AM'), findsOneWidget);
  });

  testWidgets('uses supplied schedule label and helper text', (tester) async {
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
            destinationOptions: const [],
            scheduleEnabled: true,
            scheduleDateOptions: buildScheduleDateOptions(
              nowUtc: DateTime.utc(2026, 6, 3, 8),
            ),
            selectedScheduleDate: '2026-06-03',
            scheduleOptions: const ['8:30 AM'],
            selectedScheduleTime: '8:30 AM',
            sharedRide: true,
            seatCount: 1,
            sharedSeatCapacity: 3,
            onChangePickup: () {},
            onSharedRideChanged: (_) {},
            onSeatCountChanged: (_) {},
            onScheduleEnabledChanged: (_) {},
            onScheduleDateChanged: (_) {},
            onScheduleTimeChanged: (_) {},
            onSelectedDestination: (_) {},
            onRequestRide: () {},
            requestButtonLabel: 'Schedule 8:30 AM Ride',
            requestButtonHelperText:
                'Selected 8:30 AM. Tap Schedule Ride to book this time.',
          ),
        ),
      ),
    );

    expect(find.text('Schedule 8:30 AM Ride'), findsOneWidget);
    expect(
      find.text('Selected 8:30 AM. Tap Schedule Ride to book this time.'),
      findsOneWidget,
    );
    expect(find.text('Request Ride'), findsNothing);
  });

  testWidgets('schedule dropdowns follow updated parent selection', (
    tester,
  ) async {
    String? selectedDate = '2026-06-03';
    String? selectedTime = '7:20 AM';
    List<String> scheduleOptions = const ['7:20 AM', '7:40 AM'];

    await tester.pumpWidget(
      MaterialApp(
        home: StatefulBuilder(
          builder: (context, setState) {
            return Scaffold(
              body: RideRequestPanel(
                selectedPickup: null,
                selectedDestination: null,
                destinationOptions: const [],
                scheduleEnabled: true,
                scheduleDateOptions: const [
                  ScheduleDateOption(label: 'Today', value: '2026-06-03'),
                  ScheduleDateOption(label: 'Tomorrow', value: '2026-06-04'),
                ],
                selectedScheduleDate: selectedDate,
                scheduleOptions: scheduleOptions,
                selectedScheduleTime: selectedTime,
                sharedRide: true,
                seatCount: 1,
                sharedSeatCapacity: 3,
                onChangePickup: () {},
                onSharedRideChanged: (_) {},
                onSeatCountChanged: (_) {},
                onScheduleEnabledChanged: (_) {},
                onScheduleDateChanged: (value) {
                  setState(() {
                    selectedDate = value;
                    scheduleOptions = const ['6:00 AM', '6:20 AM'];
                    selectedTime = '6:00 AM';
                  });
                },
                onScheduleTimeChanged: (value) {
                  setState(() => selectedTime = value);
                },
                onSelectedDestination: (_) {},
                onRequestRide: () {},
              ),
            );
          },
        ),
      ),
    );

    await tester.tap(find.text('Today'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Tomorrow').last);
    await tester.pumpAndSettle();

    expect(find.text('Tomorrow'), findsOneWidget);
    expect(find.text('6:00 AM'), findsOneWidget);
    expect(find.text('7:20 AM'), findsNothing);
  });
}
