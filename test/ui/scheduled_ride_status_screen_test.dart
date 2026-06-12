import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:uniride/models/ride_request.dart';
import 'package:uniride/models/scheduled_batch_alternative.dart';
import 'package:uniride/screens/scheduled_ride_status_screen.dart';

void main() {
  testWidgets(
    'seat reserved state shows summary and lifecycle copy without backend labels',
    (tester) async {
      final request = _buildRequest(
        studentStatusDetail: RideRequest.studentStatusSeatReserved,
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
              callingDriver: false,
              cancellingRide: false,
              requestingPrivateRide: false,
              openingPayment: false,
              onCancel: () async {},
            ),
          ),
        ),
      );

      expect(find.text('Ride summary'), findsOneWidget);
      expect(find.text('Your seat has been reserved'), findsOneWidget);
      expect(
        find.text('Your seat is reserved for the scheduled shared ride.'),
        findsOneWidget,
      );
      expect(
        find.text("We'll notify you if anything changes about your ride."),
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
    'driver assigned state shows driver card, fare card, and pay action',
    (tester) async {
      final request = _buildRequest(
        studentStatusDetail: RideRequest.studentStatusDriverAssigned,
        driverId: 'driver-1',
        driverName: 'Abubakar',
        driverPhone: '08012345678',
        vehicleInfo: 'Tricycle',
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
              callingDriver: false,
              cancellingRide: false,
              requestingPrivateRide: false,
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
      expect(find.text('Call Driver'), findsOneWidget);
      expect(find.text('Pay'), findsOneWidget);
      expect(find.text('Plate Number'), findsOneWidget);
      expect(find.text('Not available'), findsWidgets);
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
              callingDriver: false,
              cancellingRide: false,
              requestingPrivateRide: false,
              openingPayment: false,
              onCallDriver: () async {},
              onPay: () async {},
            ),
          ),
        ),
      );

      expect(find.text('Departure time reached'), findsOneWidget);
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
            callingDriver: false,
            cancellingRide: false,
            requestingPrivateRide: false,
            openingPayment: false,
          ),
        ),
      ),
    );

    expect(find.text('Matching failed'), findsOneWidget);
    expect(find.text('What to do next'), findsOneWidget);
    expect(find.text('Other available times'), findsOneWidget);
    expect(find.text('Instructions'), findsOneWidget);
    expect(find.text('6:20 AM'), findsAtLeastNWidgets(1));
    expect(
      find.text(
        'Choose one of the times below if you want to move this booking.',
      ),
      findsOneWidget,
    );
    expect(
      find.textContaining('Contact support with ride ID ride-1'),
      findsOneWidget,
    );
    expect(find.text('Request Private Ride'), findsOneWidget);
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
              callingDriver: false,
              cancellingRide: false,
              requestingPrivateRide: false,
              openingPayment: false,
            ),
          ),
        ),
      );

      expect(find.text('Driver assignment failed'), findsOneWidget);
      expect(
        find.textContaining('Driver search is still running until 6:10 AM.'),
        findsWidgets,
      );
      expect(
        find.text('Wait until 6:10 AM while we keep searching for a driver.'),
        findsOneWidget,
      );
      expect(find.text('6:40 AM'), findsAtLeastNWidgets(1));
      expect(find.text('Request Private Ride'), findsOneWidget);
      expect(find.text('Keep Waiting 10 More Minutes'), findsOneWidget);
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
            callingDriver: false,
            cancellingRide: false,
            requestingPrivateRide: false,
            openingPayment: false,
          ),
        ),
      ),
    );

    expect(find.text('Request Private Ride'), findsOneWidget);
    expect(find.text('Keep Waiting 10 More Minutes'), findsNothing);
    expect(find.text('Cancel Ride'), findsOneWidget);
  });
}

RideRequest _buildRequest({
  required String studentStatusDetail,
  String status = RideRequest.statusWaiting,
  String? driverId,
  String? driverName,
  String? driverPhone,
  String? vehicleInfo,
  String? paymentStatus,
  int? payableAmountNaira,
  bool? canCancel,
  bool? canChangeTime,
  bool? canKeepWaiting,
  bool? canRequestPrivateRide,
  int? graceWindowEndsAtMs,
  int? keepWaitingUntilMs,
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
    seatCount: 1,
    seatCapacity: 4,
    passengerCount: 1,
    studentStatusDetail: studentStatusDetail,
    driverId: driverId,
    driverName: driverName,
    driverPhone: driverPhone,
    vehicleInfo: vehicleInfo,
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
