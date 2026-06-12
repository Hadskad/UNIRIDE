import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:uniride/screens/ride_matched_screen.dart';
import 'package:uniride/screens/scheduled_ride_status_screen.dart';
import 'package:uniride/screens/waiting_for_driver_screen.dart';
import 'package:uniride/services/ride_recovery_service.dart';

void main() {
  test('scheduled ride student flow files compile', () {
    expect(const ScheduledRideStatusScreen(requestId: 'ride_1'), isA<Widget>());
    expect(const WaitingForDriverScreen(requestId: 'ride_1'), isA<Widget>());
    expect(const RideMatchedScreen(requestId: 'ride_1'), isA<Widget>());
    expect(RideRecoveryService(), isA<RideRecoveryService>());
  });
}
