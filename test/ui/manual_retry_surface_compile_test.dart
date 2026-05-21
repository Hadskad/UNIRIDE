import 'package:flutter_test/flutter_test.dart';
import 'package:uniride/app/uniride_shell.dart';
import 'package:uniride/features/subscription/subscription_management_screen.dart';
import 'package:uniride/map/offline_map_view.dart';
import 'package:uniride/screens/active_ride_screen.dart';
import 'package:uniride/screens/driver_requests_list.dart';
import 'package:uniride/screens/ride_matched_screen.dart';
import 'package:uniride/screens/waiting_for_driver_screen.dart';

void main() {
  test('manual retry surfaces compile', () {
    expect(UnirideShell, isNotNull);
    expect(SubscriptionManagementScreen, isNotNull);
    expect(OfflineMapView, isNotNull);
    expect(ActiveRideScreen, isNotNull);
    expect(DriverRequestsList, isNotNull);
    expect(RideMatchedScreen, isNotNull);
    expect(WaitingForDriverScreen, isNotNull);
  });
}
