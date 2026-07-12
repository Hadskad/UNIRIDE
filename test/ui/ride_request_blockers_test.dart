import 'package:flutter_test/flutter_test.dart';
import 'package:uniride/models/map_location.dart';
import 'package:uniride/services/wallet_read_model_service.dart';
import 'package:uniride/ui/ride_request_blockers.dart';

void main() {
  test('buildRideRequestBlockReasons returns every missing dependency', () {
    final wallet = WalletBalanceReadModel.fromMap(
      userId: 'student_1',
      exists: true,
      data: const {'currency': 'NGN', 'availableBalance': 80},
    );

    final reasons = buildRideRequestBlockReasons(
      wallet: wallet,
      requesting: true,
      selectedPickup: null,
      selectedDestination: null,
      scheduleEnabled: true,
      selectedScheduleDate: null,
      selectedScheduleTime: null,
    );

    expect(
      reasons,
      containsAllInOrder([
        'A ride request is already in progress.',
        'Your wallet balance is ₦80. Top up to at least ₦110 to request a ride.',
        'Select a pickup point.',
        'Select a destination.',
        'Choose a schedule day.',
        'Choose a schedule time.',
      ]),
    );
  });

  test('buildRideRequestBlockReasons ignores schedule fields when scheduling is off', () {
    final wallet = WalletBalanceReadModel.fromMap(
      userId: 'student_1',
      exists: true,
      data: const {'currency': 'NGN', 'availableBalance': 110},
    );

    final reasons = buildRideRequestBlockReasons(
      wallet: wallet,
      requesting: false,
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
      scheduleEnabled: false,
      selectedScheduleDate: null,
      selectedScheduleTime: null,
    );

    expect(reasons, isEmpty);
  });
}
