import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:uniride/models/map_location.dart';
import 'package:uniride/ui/schedule_options.dart';
import 'package:uniride/widgets/ride_request_panel.dart';

void main() {
  testWidgets('shared seat dropdown uses configured capacity', (tester) async {
    await tester.pumpWidget(
      _buildPanelApp(
        child: RideRequestPanel(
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
          scheduleTimeOptions: const [],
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
      _buildPanelApp(
        child: RideRequestPanel(
          selectedPickup: null,
          selectedDestination: null,
          destinationOptions: const [],
          scheduleEnabled: false,
          scheduleDateOptions: buildScheduleDateOptions(
            nowUtc: DateTime.utc(2026, 6, 3, 8),
          ),
          selectedScheduleDate: null,
          scheduleTimeOptions: const [],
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
    );

    expect(find.text('2 seats'), findsOneWidget);
  });

  testWidgets('shared option appears before private option', (tester) async {
    await tester.pumpWidget(
      _buildPanelApp(
        child: RideRequestPanel(
          selectedPickup: null,
          selectedDestination: null,
          destinationOptions: const [],
          scheduleEnabled: false,
          scheduleDateOptions: buildScheduleDateOptions(
            nowUtc: DateTime.utc(2026, 6, 3, 8),
          ),
          selectedScheduleDate: null,
          scheduleTimeOptions: const [],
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
    );

    final sharedCenter = tester.getCenter(find.text('Shared'));
    final privateCenter = tester.getCenter(find.text('Private'));

    expect(sharedCenter.dx, lessThan(privateCenter.dx));
  });

  testWidgets('shared ride keeps schedule controls visible', (tester) async {
    await tester.pumpWidget(
      _buildPanelApp(
        child: RideRequestPanel(
          selectedPickup: null,
          selectedDestination: null,
          destinationOptions: const [],
          scheduleEnabled: true,
          scheduleDateOptions: buildScheduleDateOptions(
            nowUtc: DateTime.utc(2026, 6, 3, 8),
          ),
          selectedScheduleDate: '2026-06-03',
          scheduleTimeOptions: _sampleTimeOptions(),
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
    );

    expect(find.text('Schedule ride'), findsOneWidget);
    expect(find.byType(Switch), findsOneWidget);
    expect(find.text('Today'), findsOneWidget);
    expect(find.text('8:30 AM'), findsOneWidget);
  });

  testWidgets('uses supplied schedule label and helper text', (tester) async {
    await tester.pumpWidget(
      _buildPanelApp(
        child: RideRequestPanel(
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
          scheduleTimeOptions: _sampleTimeOptions(),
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
    );

    expect(find.text('Schedule 8:30 AM Ride'), findsOneWidget);
    expect(
      find.text('Selected 8:30 AM. Tap Schedule Ride to book this time.'),
      findsOneWidget,
    );
    expect(find.text('Request Ride'), findsNothing);
  });

  testWidgets('time sheet selects available schedule option', (tester) async {
    String? selectedTime = '8:30 AM';

    await tester.pumpWidget(
      _buildPanelApp(
        child: StatefulBuilder(
          builder: (context, setState) {
            return RideRequestPanel(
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
              scheduleDateOptions: const [
                ScheduleDateOption(label: 'Today', value: '2026-06-03'),
              ],
              selectedScheduleDate: '2026-06-03',
              scheduleTimeOptions: _sampleTimeOptions(),
              selectedScheduleTime: selectedTime,
              sharedRide: true,
              seatCount: 1,
              sharedSeatCapacity: 3,
              onChangePickup: () {},
              onSharedRideChanged: (_) {},
              onSeatCountChanged: (_) {},
              onScheduleEnabledChanged: (_) {},
              onScheduleDateChanged: (_) {},
              onScheduleTimeChanged: (value) {
                setState(() => selectedTime = value);
              },
              onSelectedDestination: (_) {},
              onRequestRide: () {},
            );
          },
        ),
      ),
    );

    await tester.tap(find.byKey(const ValueKey('schedule-time-picker-field')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('9:00 AM').last);
    await tester.pumpAndSettle();

    expect(find.text('9:00 AM'), findsOneWidget);
  });

  testWidgets('tapping unavailable schedule option shows explanation', (
    tester,
  ) async {
    await tester.pumpWidget(
      _buildPanelApp(
        child: RideRequestPanel(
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
          scheduleDateOptions: const [
            ScheduleDateOption(label: 'Today', value: '2026-06-03'),
          ],
          selectedScheduleDate: '2026-06-03',
          scheduleTimeOptions: _sampleTimeOptions(),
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
    );

    await tester.tap(find.byKey(const ValueKey('schedule-time-picker-field')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('8:40 AM').last);
    await tester.pumpAndSettle();

    expect(find.text('Time unavailable'), findsOneWidget);
    expect(
      find.text(
        'Shared rides close 1 hour before pickup. For trips this soon, request a private ride instead.',
      ),
      findsOneWidget,
    );
  });

  testWidgets(
    'request button stays enabled for a previously selected stale schedule time',
    (tester) async {
      await tester.pumpWidget(
        _buildPanelApp(
          child: RideRequestPanel(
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
            scheduleDateOptions: const [
              ScheduleDateOption(label: 'Today', value: '2026-06-03'),
            ],
            selectedScheduleDate: '2026-06-03',
            scheduleTimeOptions: _sampleTimeOptions(),
            selectedScheduleTime: '8:40 AM',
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
      );

      final button = tester.widget<FilledButton>(
        find.byType(FilledButton).last,
      );
      expect(button.onPressed, isNotNull);
      expect(find.text('8:40 AM'), findsOneWidget);
    },
  );

  testWidgets(
    'request button stays disabled when no visible schedule day is selected',
    (tester) async {
      await tester.pumpWidget(
        _buildPanelApp(
          child: RideRequestPanel(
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
            scheduleDateOptions: const [
              ScheduleDateOption(label: 'Tomorrow', value: '2026-06-04'),
            ],
            selectedScheduleDate: null,
            scheduleTimeOptions: const [],
            selectedScheduleTime: '8:40 AM',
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
      );

      final button = tester.widget<FilledButton>(
        find.byType(FilledButton).last,
      );
      expect(button.onPressed, isNull);
    },
  );
  testWidgets(
    'tapping a disabled request button shows the blocker dialog',
    (tester) async {
      bool showedDialog = false;

      await tester.pumpWidget(
        _buildPanelApp(
          child: RideRequestPanel(
            selectedPickup: null,
            selectedDestination: null,
            destinationOptions: const [],
            scheduleEnabled: true,
            scheduleDateOptions: const [
              ScheduleDateOption(label: 'Tomorrow', value: '2026-06-04'),
            ],
            selectedScheduleDate: null,
            scheduleTimeOptions: const [],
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
            onRequestRide: null,
            onRequestRideBlocked: () {
              showedDialog = true;
              showDialog<void>(
                context: tester.element(find.byType(RideRequestPanel)),
                builder: (context) {
                  return const AlertDialog(
                    title: Text('Cannot request ride'),
                    content: Text('Select a pickup point.'),
                  );
                },
              );
            },
          ),
        ),
      );

      await tester.tap(find.byKey(const ValueKey('request-ride-blocked-overlay')));
      await tester.pumpAndSettle();

      expect(showedDialog, isTrue);
      expect(find.text('Cannot request ride'), findsOneWidget);
      expect(find.text('Select a pickup point.'), findsOneWidget);
    },
  );

}

Widget _buildPanelApp({required Widget child}) {
  return MaterialApp(home: Scaffold(body: child));
}

List<ScheduleTimeOption> _sampleTimeOptions() {
  return [
    _buildOption('8:30 AM', ScheduleTimeAvailability.available),
    _buildOption(
      '8:40 AM',
      ScheduleTimeAvailability.sharedCutoffPassed,
      unavailableMessage:
          'Shared rides close 1 hour before pickup. For trips this soon, request a private ride instead.',
    ),
    _buildOption('9:00 AM', ScheduleTimeAvailability.available),
  ];
}

ScheduleTimeOption _buildOption(
  String timeLabel,
  ScheduleTimeAvailability availability, {
  String? unavailableMessage,
}) {
  return ScheduleTimeOption(
    timeLabel: timeLabel,
    schedule: ScheduledRideSchedule(
      scheduledDate: '2026-06-03',
      scheduledTimeLabel: timeLabel,
      scheduledDepartureAt: DateTime.utc(2026, 6, 3, 7).millisecondsSinceEpoch,
      latestArrivalAt: DateTime.utc(2026, 6, 3, 7, 40).millisecondsSinceEpoch,
      dispatchAt: DateTime.utc(2026, 6, 3, 6).millisecondsSinceEpoch,
    ),
    availability: availability,
    unavailableMessage: unavailableMessage,
  );
}

