import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:uniride/models/ride_request.dart';
import 'package:uniride/models/scheduled_batch_alternative.dart';
import 'package:uniride/screens/scheduled_ride_status_screen.dart';
import 'package:uniride/ui/formatters.dart';

void main() {
  testWidgets(
    'seat reserved state shows calm matching copy and live seat progress',
    (tester) async {
      final request = _buildRequest(
        studentStatusDetail: RideRequest.studentStatusSeatReserved,
        canCancel: true,
        seatCount: 2,
        seatCapacity: 5,
        passengerCount: 1,
      );
      final viewState = ScheduledRideViewState.fromRequest(request);

      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: ScheduledRideStatusContent(
              request: request,
              viewState: viewState,
              isOnline: true,
              refreshInFlight: false,
              authoritativeRefreshCompleted: true,
              callingDriver: false,
              cancellingRide: false,
              openingPayment: false,
              onCancel: () async {},
            ),
          ),
        ),
      );

      expect(find.text('Shared Ride summary'), findsOneWidget);
      expect(find.text('Building your shared ride'), findsOneWidget);
      expect(
        find.text(
          "We're matching students going your route at this time. Your seat is reserved.",
        ),
        findsOneWidget,
      );
      expect(
        find.text(
          'Driver assignment will start once the shared ride is grouped.',
        ),
        findsOneWidget,
      );
      expect(find.text('Ride progress'), findsOneWidget);
      expect(find.text('Matching riders'), findsOneWidget);
      expect(find.text('Shared ride seats'), findsOneWidget);
      expect(find.text('2 of 5 seats reserved'), findsOneWidget);
      expect(
        find.text('Waiting for more students to complete this shared ride.'),
        findsOneWidget,
      );
      expect(find.text('Driver details'), findsNothing);
      expect(find.text('Fare and payment'), findsNothing);
      expect(find.text('Recovery options'), findsNothing);
      expect(find.text('waiting_for_match'), findsNothing);
      expect(find.text('scheduled_dispatching'), findsNothing);
    },
  );

  testWidgets(
    'seat progress uses seats and shows grouped copy when the ride is full',
    (tester) async {
      final request = _buildRequest(
        studentStatusDetail: RideRequest.studentStatusDriverAssignmentPending,
        seatCount: 5,
        seatCapacity: 5,
        passengerCount: 2,
      );
      final viewState = ScheduledRideViewState.fromRequest(request);

      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: ScheduledRideStatusContent(
              request: request,
              viewState: viewState,
              isOnline: true,
              refreshInFlight: false,
              authoritativeRefreshCompleted: true,
              callingDriver: false,
              cancellingRide: false,
              openingPayment: false,
            ),
          ),
        ),
      );

      expect(find.text('Driver assignment pending'), findsAtLeastNWidgets(1));
      expect(find.text('Shared ride seats'), findsOneWidget);
      expect(find.text('5 of 5 seats reserved'), findsOneWidget);
      expect(find.text('2 of 5 seats reserved'), findsNothing);
      expect(
        find.text('Your shared ride is grouped. Driver assignment is next.'),
        findsOneWidget,
      );
      expect(find.text('waiting_for_match'), findsNothing);
    },
  );

  testWidgets(
    'driver assigned state shows driver card, fare card, and pay action',
    (tester) async {
      final request = _buildRequest(
        studentStatusDetail: RideRequest.studentStatusDriverAssigned,
        driverId: 'driver-1',
        driverName: 'Abubakar',
        driverPhone: '08012345678',
        vehicleInfo: 'Tricycle',
        fareNaira: 6000,
        paymentStatus: 'pending',
        payableAmountNaira: 2400,
        canCancel: true,
      );
      final viewState = ScheduledRideViewState.fromRequest(request);

      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: ScheduledRideStatusContent(
              request: request,
              viewState: viewState,
              isOnline: true,
              refreshInFlight: false,
              authoritativeRefreshCompleted: true,
              callingDriver: false,
              cancellingRide: false,
              openingPayment: false,
              onCallDriver: () async {},
              onPay: () async {},
              onCancel: () async {},
            ),
          ),
        ),
      );

      expect(find.text('Driver details'), findsOneWidget);
      expect(find.text('Fare and payment'), findsOneWidget);
      expect(find.text('Ride progress'), findsOneWidget);
      expect(find.text('Driver assigned'), findsOneWidget);
      expect(find.text('Call Driver'), findsOneWidget);
      expect(find.text('Pay'), findsOneWidget);
      expect(find.text('Fare'), findsOneWidget);
      expect(find.text(formatNaira(2400)), findsOneWidget);
      expect(find.text(formatNaira(6000)), findsNothing);
      expect(find.text('Tricycle ID'), findsOneWidget);
      expect(find.text('Tricycle'), findsOneWidget);
      expect(find.text('Plate Number'), findsNothing);
      expect(
        find.text(
          'Identify your driver with the above Tricycle ID when you get to your pickup point by checking the front of the tricycle.',
        ),
        findsOneWidget,
      );
    },
  );

  testWidgets(
    'fare card mirrors active ride fare states without showing a breakdown',
    (tester) async {
      Future<void> pumpFor(RideRequest request) async {
        final viewState = ScheduledRideViewState.fromRequest(request);
        await tester.pumpWidget(
          MaterialApp(
            home: Scaffold(
              body: ScheduledRideStatusContent(
                request: request,
                viewState: viewState,
                isOnline: true,
                refreshInFlight: false,
                authoritativeRefreshCompleted: true,
                callingDriver: false,
                cancellingRide: false,
                openingPayment: false,
                onPay: () async {},
              ),
            ),
          ),
        );
      }

      await pumpFor(
        _buildRequest(
          studentStatusDetail: RideRequest.studentStatusDriverAssigned,
          driverId: 'driver-1',
          fareNaira: 2600,
          payableAmountNaira: 1800,
        ),
      );

      expect(find.text(formatNaira(1800)), findsOneWidget);
      expect(find.text(formatNaira(2600)), findsNothing);
      expect(find.text('Calculating fare...'), findsNothing);
      expect(find.text('Please call driver for pricing'), findsNothing);
      expect(find.textContaining('Route fare:'), findsNothing);
      expect(find.textContaining('Driver pickup charge:'), findsNothing);

      await pumpFor(
        _buildRequest(
          studentStatusDetail: RideRequest.studentStatusDriverAssigned,
          driverId: 'driver-1',
          fareNaira: 2600,
        ),
      );

      expect(find.text('Calculating fare...'), findsOneWidget);
      expect(find.text(formatNaira(2600)), findsNothing);
      expect(find.text('Please call driver for pricing'), findsNothing);

      await pumpFor(
        _buildRequest(
          studentStatusDetail: RideRequest.studentStatusDriverAssigned,
          driverId: 'driver-1',
          fareMessage: 'Manual pricing required.',
        ),
      );

      expect(find.text('Please call driver for pricing'), findsOneWidget);
      expect(find.text('Manual pricing required.'), findsOneWidget);
      expect(find.text('Calculating fare...'), findsNothing);

      await pumpFor(
        _buildRequest(
          studentStatusDetail: RideRequest.studentStatusDriverAssigned,
          driverId: 'driver-1',
        ),
      );

      expect(find.text('Calculating fare...'), findsOneWidget);
      expect(find.text('Please call driver for pricing'), findsNothing);
    },
  );

  testWidgets(
    'grace window state shows countdown card only for grace lifecycle',
    (tester) async {
      final request = _buildRequest(
        studentStatusDetail: RideRequest.studentStatusGraceWindow,
        driverId: 'driver-1',
        driverName: 'Abubakar',
        driverPhone: '08012345678',
        vehicleInfo: 'Tricycle',
        paymentStatus: 'pending',
        payableAmountNaira: 2400,
        graceWindowEndsAtMs: DateTime.now()
            .add(const Duration(minutes: 5))
            .millisecondsSinceEpoch,
      );
      final viewState = ScheduledRideViewState.fromRequest(request);

      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: ScheduledRideStatusContent(
              request: request,
              viewState: viewState,
              isOnline: true,
              refreshInFlight: false,
              authoritativeRefreshCompleted: true,
              callingDriver: false,
              cancellingRide: false,
              openingPayment: false,
              onCallDriver: () async {},
              onPay: () async {},
            ),
          ),
        ),
      );

      expect(find.text('Departure time reached'), findsAtLeastNWidgets(1));
      expect(find.text('Ride progress'), findsOneWidget);
      expect(find.text('Pickup'), findsAtLeastNWidgets(1));
      expect(find.text('Grace time left'), findsOneWidget);
      expect(find.textContaining(':'), findsWidgets);
      expect(find.text('Recovery options'), findsNothing);
    },
  );

  testWidgets('matching failed state shows recovery options and alternatives', (
    tester,
  ) async {
    final request = _buildRequest(
      studentStatusDetail: RideRequest.studentStatusMatchingFailed,
      canCancel: true,
      canRequestPrivateRide: true,
      canChangeTime: true,
      suggestedAlternatives: const [
        ScheduledBatchAlternative(
          scheduledDate: '2026-06-07',
          scheduledTimeLabel: '6:20 AM',
          scheduledDepartureAt: 1780809600000,
          availableSeats: 2,
        ),
      ],
    );
    final viewState = ScheduledRideViewState.fromRequest(request);

    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: ScheduledRideStatusContent(
            request: request,
            viewState: viewState,
            isOnline: true,
            refreshInFlight: false,
            authoritativeRefreshCompleted: true,
            callingDriver: false,
            cancellingRide: false,
            openingPayment: false,
          ),
        ),
      ),
    );

    expect(find.text('We could not match this ride'), findsOneWidget);
    expect(find.text('Matching issue'), findsOneWidget);
    expect(find.text('What to do next'), findsOneWidget);
    expect(find.text('Other available times'), findsOneWidget);
    expect(find.text('Next steps'), findsOneWidget);
    expect(find.text('6:20 AM'), findsAtLeastNWidgets(1));
    expect(
      find.text(
        'To use another time, cancel this ride and schedule one of the available times below.',
      ),
      findsOneWidget,
    );
    expect(
      find.text(
        'To ride at this pickup time, cancel this shared ride and book a private scheduled ride.',
      ),
      findsOneWidget,
    );
    expect(find.text('Request Private Ride'), findsNothing);
    expect(find.text('Cancel Ride'), findsOneWidget);
    expect(find.text('Call Driver'), findsNothing);
    expect(find.text('Fare and payment'), findsNothing);
  });

  testWidgets(
    'driver assignment failed state shows wait instructions and recovery actions',
    (tester) async {
      final request = _buildRequest(
        studentStatusDetail: RideRequest.studentStatusDriverAssignmentFailed,
        canCancel: true,
        canKeepWaiting: true,
        canRequestPrivateRide: true,
        keepWaitingUntilMs: DateTime(2026, 6, 7, 6, 10).millisecondsSinceEpoch,
        suggestedAlternatives: const [
          ScheduledBatchAlternative(
            scheduledDate: '2026-06-07',
            scheduledTimeLabel: '6:40 AM',
            scheduledDepartureAt: 1780810800000,
            availableSeats: 1,
          ),
        ],
      );
      final viewState = ScheduledRideViewState.fromRequest(request);

      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: ScheduledRideStatusContent(
              request: request,
              viewState: viewState,
              isOnline: true,
              refreshInFlight: false,
              authoritativeRefreshCompleted: true,
              callingDriver: false,
              cancellingRide: false,
              openingPayment: false,
            ),
          ),
        ),
      );

      expect(find.text('No driver found yet'), findsOneWidget);
      expect(find.text('Driver issue'), findsOneWidget);
      expect(
        find.textContaining('We are still searching for a driver until'),
        findsOneWidget,
      );
      expect(
        find.text(
          'You can keep this screen open while we continue checking for updates.',
        ),
        findsOneWidget,
      );
      expect(find.text('6:40 AM'), findsAtLeastNWidgets(1));
      expect(find.text('Request Private Ride'), findsNothing);
      expect(find.text('Keep Waiting 10 More Minutes'), findsNothing);
      expect(find.text('Cancel Ride'), findsOneWidget);
    },
  );

  testWidgets('driver assignment failed hides keep waiting after the window', (
    tester,
  ) async {
    final request = _buildRequest(
      studentStatusDetail: RideRequest.studentStatusDriverAssignmentFailed,
      canCancel: true,
      canKeepWaiting: false,
      canRequestPrivateRide: true,
    );
    final viewState = ScheduledRideViewState.fromRequest(request);

    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: ScheduledRideStatusContent(
            request: request,
            viewState: viewState,
            isOnline: true,
            refreshInFlight: false,
            authoritativeRefreshCompleted: true,
            callingDriver: false,
            cancellingRide: false,
            openingPayment: false,
          ),
        ),
      ),
    );

    expect(find.text('No driver found yet'), findsOneWidget);
    expect(find.text('Request Private Ride'), findsNothing);
    expect(find.text('Keep Waiting 10 More Minutes'), findsNothing);
    expect(find.text('Cancel Ride'), findsOneWidget);
  });

  testWidgets(
    'actionable scheduled states show loading before the first authoritative refresh completes',
    (tester) async {
      final request = _buildRequest(
        studentStatusDetail: RideRequest.studentStatusDriverAssignmentFailed,
        canCancel: null,
      );
      final viewState = ScheduledRideViewState.fromRequest(request);

      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: ScheduledRideStatusContent(
              request: request,
              viewState: viewState,
              isOnline: true,
              refreshInFlight: true,
              authoritativeRefreshCompleted: false,
              callingDriver: false,
              cancellingRide: false,
              openingPayment: false,
            ),
          ),
        ),
      );

      expect(
        find.text(
          'Checking your latest ride options. This usually takes a moment.',
        ),
        findsOneWidget,
      );
      expect(find.text('Refresh status'), findsNothing);
      expect(find.text('Cancel Ride'), findsNothing);
      expect(find.byType(CircularProgressIndicator), findsOneWidget);
    },
  );

  testWidgets(
    'actionable scheduled states fall back to refresh after recovery if no action is available',
    (tester) async {
      final request = _buildRequest(
        studentStatusDetail: RideRequest.studentStatusDriverAssignmentFailed,
        canCancel: false,
      );
      final viewState = ScheduledRideViewState.fromRequest(request);

      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: ScheduledRideStatusContent(
              request: request,
              viewState: viewState,
              isOnline: true,
              refreshInFlight: false,
              authoritativeRefreshCompleted: true,
              callingDriver: false,
              cancellingRide: false,
              openingPayment: false,
              onRefresh: () async {},
            ),
          ),
        ),
      );

      expect(
        find.text(
          'We do not have a ride action available right now. Refresh to check for the latest update.',
        ),
        findsOneWidget,
      );
      expect(find.text('Refresh status'), findsOneWidget);
      expect(find.text('Cancel Ride'), findsNothing);
    },
  );

  testWidgets('terminal states provide clear closure copy', (tester) async {
    for (final entry in const [
      (
        detail: RideRequest.studentStatusRideCompleted,
        title: 'Ride completed',
        message: 'Review your fare and payment status below.',
      ),
      (
        detail: RideRequest.studentStatusMissedRide,
        title: 'Ride missed',
        message: 'Book another ride if you still need to travel.',
      ),
      (
        detail: RideRequest.studentStatusCancelled,
        title: 'Ride cancelled',
        message: "Book another ride whenever you're ready.",
      ),
    ]) {
      final request = _buildRequest(
        studentStatusDetail: entry.detail,
        status: entry.detail == RideRequest.studentStatusRideCompleted
            ? RideRequest.statusCompleted
            : entry.detail == RideRequest.studentStatusMissedRide
            ? RideRequest.statusMissed
            : RideRequest.statusCancelled,
      );
      final viewState = ScheduledRideViewState.fromRequest(request);

      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: ScheduledRideStatusContent(
              request: request,
              viewState: viewState,
              isOnline: true,
              refreshInFlight: false,
              authoritativeRefreshCompleted: true,
              callingDriver: false,
              cancellingRide: false,
              openingPayment: false,
            ),
          ),
        ),
      );

      expect(find.text(entry.title), findsAtLeastNWidgets(1));
      expect(find.textContaining(entry.message), findsOneWidget);
      expect(find.text('Schedule Confirmed'), findsNothing);
    }
  });

  test('scheduled lifecycle states expose deterministic action specs', () {
    void expectActions({
      required RideRequest request,
      required List<ScheduledRideActionType> types,
    }) {
      final viewState = ScheduledRideViewState.fromRequest(request);
      expect(viewState.actions.map((action) => action.type), types);
    }

    for (final detail in const [
      RideRequest.studentStatusSeatReserved,
      RideRequest.studentStatusDriverAssignmentPending,
      RideRequest.studentStatusAssigningDriver,
      RideRequest.studentStatusDriverAssigned,
      RideRequest.studentStatusPickupApproaching20m,
      RideRequest.studentStatusPickupApproaching10m,
      RideRequest.studentStatusMatchingFailed,
      RideRequest.studentStatusDriverAssignmentFailed,
    ]) {
      expectActions(
        request: _buildRequest(studentStatusDetail: detail, canCancel: true),
        types: const [ScheduledRideActionType.cancelRide],
      );
    }

    expectActions(
      request: _buildRequest(
        studentStatusDetail: RideRequest.studentStatusDriverAssignmentFailed,
        canCancel: null,
      ),
      types: const [],
    );
    expectActions(
      request: _buildRequest(
        studentStatusDetail: RideRequest.studentStatusDriverAssignmentFailed,
        canCancel: false,
      ),
      types: const [],
    );

    for (final entry in const [
      (
        detail: RideRequest.studentStatusGraceWindow,
        status: RideRequest.statusAccepted,
      ),
      (
        detail: RideRequest.studentStatusRideActive,
        status: RideRequest.statusPickedUp,
      ),
    ]) {
      expectActions(
        request: _buildRequest(
          studentStatusDetail: entry.detail,
          status: entry.status,
          canCancel: false,
        ),
        types: const [ScheduledRideActionType.refreshStatus],
      );
    }

    for (final entry in const [
      (
        detail: RideRequest.studentStatusRideCompleted,
        status: RideRequest.statusCompleted,
      ),
      (
        detail: RideRequest.studentStatusMissedRide,
        status: RideRequest.statusMissed,
      ),
      (
        detail: RideRequest.studentStatusCancelled,
        status: RideRequest.statusCancelled,
      ),
    ]) {
      expectActions(
        request: _buildRequest(
          studentStatusDetail: entry.detail,
          status: entry.status,
          canCancel: false,
        ),
        types: const [ScheduledRideActionType.done],
      );
    }
  });

  test('reminder view copy uses configured lead minutes', () {
    final early = ScheduledRideViewState.fromRequest(
      _buildRequest(
        studentStatusDetail: RideRequest.studentStatusPickupApproaching20m,
      ),
      pickupReminderLeadMinutes: 30,
    );
    final finalReminder = ScheduledRideViewState.fromRequest(
      _buildRequest(
        studentStatusDetail: RideRequest.studentStatusPickupApproaching10m,
      ),
      finalReminderLeadMinutes: 5,
    );

    expect(early.lifecycle.statusLabel, '30 minutes to pickup');
    expect(finalReminder.screenTitle, 'Pickup in 5 minutes');
    expect(finalReminder.lifecycle.statusLabel, '5 minutes to pickup');

    final oneMinute = ScheduledRideViewState.fromRequest(
      _buildRequest(
        studentStatusDetail: RideRequest.studentStatusPickupApproaching10m,
      ),
      finalReminderLeadMinutes: 1,
    );
    expect(oneMinute.screenTitle, 'Pickup in 1 minute');
    expect(oneMinute.lifecycle.statusLabel, '1 minute to pickup');
  });
}

RideRequest _buildRequest({
  required String studentStatusDetail,
  String status = RideRequest.statusWaiting,
  String? driverId,
  String? driverName,
  String? driverPhone,
  String? vehicleInfo,
  int? fareNaira,
  String? fareMessage,
  String? paymentStatus,
  int? payableAmountNaira,
  bool? canCancel,
  bool? canChangeTime,
  bool? canKeepWaiting,
  bool? canRequestPrivateRide,
  int? graceWindowEndsAtMs,
  int? keepWaitingUntilMs,
  int seatCount = 1,
  int seatCapacity = 4,
  int passengerCount = 1,
  List<ScheduledBatchAlternative> suggestedAlternatives = const [],
}) {
  return RideRequest(
    id: 'ride-1',
    pickupLat: 11,
    pickupLng: 12,
    destLat: 13,
    destLng: 14,
    pickupName: 'Hostel Area',
    destinationName: 'Faculty of Science',
    createdAt: DateTime(2026, 6, 6),
    status: status,
    synced: true,
    statusSynced: true,
    scheduleType: RideRequest.scheduleTypeScheduled,
    scheduledDate: '2026-06-07',
    scheduledTimeLabel: '6:20 AM',
    scheduledDepartureAt: 1780809600000,
    latestArrivalAt: 1780810800000,
    dispatchAt: 1780806000000,
    rideType: RideRequest.rideTypeShared,
    seatCount: seatCount,
    seatCapacity: seatCapacity,
    passengerCount: passengerCount,
    studentStatusDetail: studentStatusDetail,
    driverId: driverId,
    driverName: driverName,
    driverPhone: driverPhone,
    vehicleInfo: vehicleInfo,
    fareNaira: fareNaira,
    fareMessage: fareMessage,
    paymentStatus: paymentStatus,
    payableAmountNaira: payableAmountNaira,
    canCancel: canCancel,
    canChangeTime: canChangeTime,
    canKeepWaiting: canKeepWaiting,
    canRequestPrivateRide: canRequestPrivateRide,
    graceWindowEndsAtMs: graceWindowEndsAtMs,
    keepWaitingUntilMs: keepWaitingUntilMs,
    suggestedAlternatives: suggestedAlternatives,
  );
}
