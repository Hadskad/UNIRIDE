import '../models/map_location.dart';
import '../services/wallet_read_model_service.dart';
import 'ride_request_wallet_gate.dart';

List<String> buildRideRequestBlockReasons({
  required WalletBalanceReadModel wallet,
  required bool requesting,
  required MapLocation? selectedPickup,
  required MapLocation? selectedDestination,
  required bool scheduleEnabled,
  required String? selectedScheduleDate,
  required String? selectedScheduleTime,
}) {
  final reasons = <String>[];

  if (requesting) {
    reasons.add('A ride request is already in progress.');
  }

  final walletBlockMessage = rideRequestWalletBlockMessage(wallet);
  if (walletBlockMessage != null) {
    reasons.add(walletBlockMessage);
  }

  if (selectedPickup == null) {
    reasons.add('Select a pickup point.');
  }

  if (selectedDestination == null) {
    reasons.add('Select a destination.');
  }

  if (scheduleEnabled) {
    if (selectedScheduleDate == null || selectedScheduleDate.trim().isEmpty) {
      reasons.add('Choose a schedule day.');
    }
    if (selectedScheduleTime == null || selectedScheduleTime.trim().isEmpty) {
      reasons.add('Choose a schedule time.');
    }
  }

  return reasons;
}
