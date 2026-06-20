import 'package:flutter/widgets.dart';
import 'package:provider/provider.dart';

import '../services/ride_recovery_service.dart';
import '../services/ride_session_service.dart';

Future<void> clearRideRecoveryState(BuildContext context) async {
  context.read<RideRecoveryService>().reset();
  await context.read<RideSessionService>().clear();
}
